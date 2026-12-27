import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BrowserError, browserTmpdir, Chromium } from "../src/server/browser/cdp.ts";
import { findBrowser } from "../src/server/browser/discovery.ts";

test("browser temp paths use the platform's socket limit in bytes", () => {
    const path = (length: number) => "/".padEnd(length, "x");
    const usable = (folder: string) => folder === "/tmp";

    assert.equal(browserTmpdir(path(62), "linux", usable), undefined);
    assert.equal(browserTmpdir(path(63), "linux", usable), "/tmp");
    assert.equal(browserTmpdir(path(58), "darwin", usable), undefined);
    assert.equal(browserTmpdir(path(59), "darwin", usable), "/tmp");
    assert.equal(browserTmpdir(path(80), "win32", usable), undefined);
    assert.equal(
        browserTmpdir(path(80), "linux", () => false),
        undefined,
    );
    assert.equal(browserTmpdir("/" + "é".repeat(31), "linux", usable), "/tmp");
});

const executable = findBrowser();

test(
    "Chromium starts with a TMPDIR of 80 characters or more",
    { skip: executable === undefined ? "no Chromium-based browser on this machine" : false },
    async (t) => {
        const root = mkdtempSync(join(tmpdir(), "browser-tmpdir-"));
        // At least 80, past every platform's socket limit; more where the test's own temporary folder is already long.
        const folder = join(root, "tmp-").padEnd(80, "x");
        const previous = process.env.TMPDIR;

        t.after(() => rmSync(root, { recursive: true, force: true }));
        assert.ok(folder.length >= 80, `${folder.length} characters`);
        mkdirSync(folder);

        try {
            process.env.TMPDIR = folder;
            const browser = await Chromium.launch(executable!, join(root, "profile"), []);

            try {
                const version = await browser.connection.send("Browser.getVersion");

                assert.equal(typeof version.product, "string");
                assert.equal(process.env.TMPDIR, folder);
            } finally {
                browser.kill();
                await browser.exited;
            }

            assert.deepEqual(
                readdirSync(folder).filter((name) => name.startsWith("org.chromium.Chromium.")),
                [],
            );
        } finally {
            if (previous === undefined) {
                delete process.env.TMPDIR;
            } else {
                process.env.TMPDIR = previous;
            }
        }
    },
);

test(
    "Chromium reports its startup exit code and stderr",
    { skip: process.platform === "win32" ? "the fake browser is a shell script" : false },
    async (t) => {
        const root = mkdtempSync(join(tmpdir(), "browser-tmpdir-"));
        const script = join(root, "early-exit");

        t.after(() => rmSync(root, { recursive: true, force: true }));
        writeFileSync(script, "#!/bin/sh\nprintf '%s\\n' 'boom line' >&2\nexit 3\n", {
            mode: 0o700,
        });
        await assert.rejects(
            Chromium.launch(script, join(root, "profile"), []),
            (error: unknown) => {
                assert.ok(error instanceof BrowserError);
                assert.match(error.message, /exited as it started \(code 3\)/);
                assert.match(error.message, /boom line/);

                return true;
            },
        );
    },
);

test(
    "Chromium's own fatal line is the reason, not the stack trace after it",
    { skip: process.platform === "win32" ? "the fake browser is a shell script" : false },
    async (t) => {
        const root = mkdtempSync(join(tmpdir(), "browser-tmpdir-"));
        const script = join(root, "aborts");
        const said =
            "[1:1:1130/095518.475376:FATAL:chrome/browser/process_singleton_posix.cc:313] Socket path too long: /x/SingletonSocket.";

        t.after(() => rmSync(root, { recursive: true, force: true }));
        // As Chromium does: a line of another error, its fatal line, a stack trace longer than the lines kept, an abort.
        writeFileSync(
            script,
            [
                "#!/bin/sh",
                "echo '[1:1:ERROR:dbus/object_proxy.cc:572] Failed to call method' >&2",
                `echo '${said}' >&2`,
                'i=0; while [ $i -lt 40 ]; do echo "#$i 0x000000000000 frame of the stack trace" >&2; i=$((i+1)); done',
                "echo '[end of stack trace]' >&2",
                "kill -ABRT $$",
                "",
            ].join("\n"),
            { mode: 0o700 },
        );
        await assert.rejects(
            Chromium.launch(script, join(root, "profile"), []),
            (error: unknown) => {
                assert.ok(error instanceof BrowserError);
                assert.equal(error.message, `The browser exited as it started (SIGABRT).\n${said}`);

                return true;
            },
        );
    },
);
