// A stopped browser must not leave its pipes open or its singleton socket folder on disk.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
    chmodSync,
    lstatSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    rmSync,
    symlinkSync,
    unlinkSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { Chromium } from "../src/server/browser/cdp.ts";

const CDP = new URL("../src/server/browser/cdp.ts", import.meta.url);
const root = mkdtempSync(join(tmpdir(), "pocket-browser-exit-"));
const fake = join(root, "fake.mjs");
const executable = join(root, "fake-browser");
const shellBrowser = {
    skip: process.platform === "win32" ? "the fake browser is a shell script" : false,
};
/** The processes the fake browsers left, to stop when the tests end. */
const strays: number[] = [];

after(() => {
    for (const pid of strays) {
        try {
            process.kill(pid, "SIGKILL");
        } catch {
            // It ended by itself.
        }
    }

    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

/**
 * A browser that answers the two calls a launch makes, and starts a process of its own that outlives it with the
 * browser's error output open, as a crash handler can.
 */
const FAKE = `
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { Socket } from "node:net";

const input = new Socket({ fd: 3 });
const output = new Socket({ fd: 4 });
if (process.env.STRAY_PID_FILE !== undefined) {
    const stray = spawn("sleep", ["120"], { detached: true, stdio: ["ignore", "ignore", "inherit"] });

    stray.unref();
    writeFileSync(process.env.STRAY_PID_FILE, String(stray.pid));
}

let kept = "";

input.setEncoding("utf8");
input.on("data", (chunk) => {
    kept += chunk;

    for (let end = kept.indexOf("\\0"); end !== -1; end = kept.indexOf("\\0")) {
        const message = JSON.parse(kept.slice(0, end));

        kept = kept.slice(end + 1);

        if (message.method === "Browser.getVersion" && process.argv.includes("--fail-version")) {
            output.write(JSON.stringify({ id: message.id, error: { message: "No version." } }) + "\\0");
            continue;
        }

        output.write(
            JSON.stringify({
                id: message.id,
                result:
                    message.method === "Browser.getVersion"
                        ? { product: "Chrome/1.0.0.0", userAgent: "Fake" }
                        : {},
            }) + "\\0",
        );
    }
});
process.on("SIGTERM", () => process.exit(0));
`;

before(() => {
    writeFileSync(fake, FAKE);
    writeFileSync(executable, `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`);
    chmodSync(executable, 0o755);
});

/** What a server does with a browser it is done with, and then nothing more: it must end by itself. */
const HELPER = `
const { Chromium } = await import(process.argv[2]);
const browser = await Chromium.launch(process.argv[3], process.argv[4], []);

browser.kill();
await browser.exited;
console.log("stopped");
`;

const alive = (pid: number): boolean => {
    try {
        process.kill(pid, 0);

        return true;
    } catch {
        return false;
    }
};

test(
    "a process that outlives the browser with its error output open does not keep the server from ending",
    shellBrowser,
    async () => {
        const helper = join(root, "helper.mjs");
        const pidFile = join(root, "stray.pid");

        writeFileSync(helper, HELPER);
        const proc = spawn(
            process.execPath,
            [
                "--disable-warning=ExperimentalWarning",
                helper,
                CDP.href,
                executable,
                join(root, "profile"),
            ],
            { env: { ...process.env, STRAY_PID_FILE: pidFile }, stdio: ["ignore", "pipe", "pipe"] },
        );
        let output = "";

        proc.stdout.on("data", (chunk) => (output += String(chunk)));
        proc.stderr.on("data", (chunk) => (output += String(chunk)));
        const ended = await new Promise<number | string | null>((done) => {
            const timer = setTimeout(() => {
                proc.kill("SIGKILL");
                done("still running 10 seconds after the browser stopped");
            }, 10_000);

            proc.once("exit", (code) => {
                clearTimeout(timer);
                done(code);
            });
        });
        const stray = Number(readFileSync(pidFile, "utf8"));

        strays.push(stray);
        assert.match(output, /stopped/, output);
        // The process the browser left is still there, with the pipe open: the server ended all the same.
        assert.equal(alive(stray), true, "the stray process outlives the browser");
        assert.equal(ended, 0, output);
    },
);

function launchWithSocket(profile: string, target: string, extra: readonly string[] = []) {
    mkdirSync(profile);
    symlinkSync(target, join(profile, "SingletonSocket"));

    return Chromium.launch(executable, profile, extra);
}

test(
    "killing the browser leaves no new Chromium singleton folder in temp",
    shellBrowser,
    async () => {
        const temporary = mkdtempSync(join(root, "tmp-"));
        const before = readdirSync(temporary);
        const folder = mkdtempSync(join(temporary, "org.chromium.Chromium."));
        const socket = join(folder, "SingletonSocket");

        writeFileSync(socket, "a socket stand-in");
        symlinkSync("cookie", join(folder, "SingletonCookie"));
        const browser = await launchWithSocket(join(root, "profile-singleton"), socket);

        try {
            assert.ok(
                lstatSync(socket).isFile(),
                "the singleton folder exists until the browser stops",
            );
        } finally {
            browser.kill();
            await browser.exited;
        }

        assert.deepEqual(readdirSync(temporary), before, "Chromium's singleton folder leaked");
    },
);

test(
    "browser exit removes the singleton folder even if the profile link is gone",
    shellBrowser,
    async () => {
        const temporary = mkdtempSync(join(root, "tmp-"));
        const folder = mkdtempSync(join(temporary, "org.chromium.Chromium."));
        const socket = join(folder, "SingletonSocket");
        const profile = join(root, "profile-unlinked");

        writeFileSync(socket, "a socket stand-in");
        const browser = await launchWithSocket(profile, socket);

        try {
            unlinkSync(join(profile, "SingletonSocket"));
        } finally {
            browser.kill();
            await browser.exited;
        }

        assert.deepEqual(readdirSync(temporary), [], "the remembered singleton folder leaked");
    },
);

test(
    "a failed launch removes the singleton folder before the caller can remove the profile",
    shellBrowser,
    async () => {
        const temporary = mkdtempSync(join(root, "tmp-"));
        const folder = mkdtempSync(join(temporary, "org.chromium.Chromium."));
        const socket = join(folder, "SingletonSocket");

        writeFileSync(socket, "");
        await assert.rejects(
            launchWithSocket(join(root, "profile-failed"), socket, ["--fail-version"]),
            {
                message: "No version.",
            },
        );
        assert.deepEqual(readdirSync(temporary), []);
    },
);

test(
    "browser exit leaves a linked folder and a folder with unrelated files alone",
    shellBrowser,
    async () => {
        const temporary = mkdtempSync(join(root, "tmp-"));
        const linked = join(temporary, "org.chromium.Chromium.linked");
        const destination = join(temporary, "destination");
        const other = mkdtempSync(join(temporary, "org.chromium.Chromium."));

        mkdirSync(destination);
        symlinkSync(destination, linked, "dir");
        writeFileSync(join(destination, "SingletonSocket"), "linked socket");
        writeFileSync(join(other, "SingletonSocket"), "another socket");
        writeFileSync(join(other, "notes.txt"), "not the browser's");

        for (const [name, socket] of [
            // A redundant slash must not turn the directory link into an apparently real directory.
            ["linked", `${linked}//SingletonSocket`],
            ["other", join(other, "SingletonSocket")],
        ] as const) {
            const browser = await launchWithSocket(join(root, `profile-${name}`), socket);

            browser.kill();
            await browser.exited;
        }

        assert.ok(lstatSync(linked).isSymbolicLink());
        assert.equal(readFileSync(join(destination, "SingletonSocket"), "utf8"), "linked socket");
        assert.equal(readFileSync(join(other, "SingletonSocket"), "utf8"), "another socket");
        assert.equal(readFileSync(join(other, "notes.txt"), "utf8"), "not the browser's");
    },
);
