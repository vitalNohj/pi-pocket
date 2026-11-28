// Tests the shipped logging paths with an installed test build and a disposable launcher child.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { DIAGNOSTICS_LIMIT } from "../../packaging/desktop/controller/diagnostics/log.mjs";

const exec = promisify(execFile);
const windows = process.platform === "win32";
const [exe, input, out] = process.argv.slice(2).map((arg) => resolve(arg));
const state = await mkdtemp(join(tmpdir(), "pocket-diagnostics-"));
const settings = "Desktop Settings — Pi Pocket";
const diagnostics = join(state, "diagnostics.log");
const launcherLog = join(state, "launcher.log");
const launcherLimit = 2 * 1024 * 1024;
const data = join(state, "data");
const env = {
    ...process.env,
    PI_POCKET_DESKTOP_STATE: state,
    PI_POCKET_DIR: data,
    PI_POCKET_DIAGNOSTICS_SMOKE: "1",
    NODE_OPTIONS: `--import=${new URL("./launcher-log-fixture.mjs", import.meta.url).href}`,
};
let pid;

const read = (file) => readFile(file, "utf8").catch(() => "");
const gui = (op, ...args) => exec(input, [String(pid), op, settings, ...args], { timeout: 30_000 });
const mark = (name) => writeFile(join(state, name), "");

async function until(description, seen, ms = 20_000) {
    const end = Date.now() + ms;

    while (Date.now() < end) {
        if (await seen()) {
            return;
        }

        await delay(150);
    }

    throw new Error(`Timed out: ${description}`);
}

function alive(id) {
    try {
        process.kill(id, 0);

        return true;
    } catch (error) {
        if (error.code !== "ESRCH") {
            throw error;
        }

        return false;
    }
}

async function start() {
    if (windows) {
        return Number((await exec(input, ["launch", exe], { env, timeout: 15_000 })).stdout.trim());
    }

    const child = spawn(exe, { env, stdio: "ignore" });

    await new Promise((done, reject) => {
        child.once("spawn", done);
        child.once("error", reject);
    });

    return child.pid;
}

async function nearFull(file, limit) {
    const seed = Buffer.alloc(limit - 1, 65);

    seed[seed.length - 1] = 10;
    await writeFile(file, seed);
}

async function shot(name) {
    const file = join(out, `${name}.png`);

    await gui("shot", file);
    assert((await stat(file)).size > 4000, `${name} shows the installed app`);
}

try {
    await mkdir(out, { recursive: true });
    pid = await start();
    assert(Number.isSafeInteger(pid) && pid > 0);
    await gui("expect-text", "Another server");
    await until("diagnostics started", async () =>
        (await read(diagnostics)).includes("controller.start: ok"),
    );
    await nearFull(diagnostics, DIAGNOSTICS_LIMIT);
    await delay(1000); // Let the open Settings window supply a heartbeat before pausing it.
    await mark("pause-heartbeat");
    await until("the controller detected a missing UI heartbeat", async () =>
        (await read(diagnostics)).includes("ui.stalled: settings.open"),
    );
    // The only pause is in the reporting timer. The Settings view and installed app are still responsive.
    await gui("expect-text", "Another server");
    await shot("settings-heartbeat-paused");
    assert.equal(await stat(data).catch(() => null), null, "the watchdog did not start a server");
    assert.equal((await stat(join(state, "diagnostics.old.log"))).size, DIAGNOSTICS_LIMIT - 1);
    await rm(join(state, "pause-heartbeat"));
    await until("a fresh beat recovered the same incident", async () =>
        (await read(diagnostics)).includes("ui.recovered: settings.open"),
    );
    assert.deepEqual((await read(diagnostics)).match(/ui\.(stalled|recovered): settings\.open/g), [
        "ui.stalled: settings.open",
        "ui.recovered: settings.open",
    ]);
    console.log(
        "The installed app recorded one stall and one recovery with the last named action while Home stayed open. Diagnostics rotated before 1 MiB.",
    );

    await gui("press", "Start Pi Pocket");
    const started = join(state, "fixture-launcher");

    await until("the owned launcher started", async () => /^\d+$/.test(await read(started)));
    const launcherPid = Number(await read(started));

    await nearFull(launcherLog, launcherLimit);
    await mark("flush-output");
    await until("safe output reached the current launcher log", async () => {
        const log = await read(launcherLog);

        return log.includes("Server: retrying.") && log.includes("Server: startup-failed.");
    });
    assert(alive(launcherPid), "rotation did not need an app or launcher restart");
    assert.equal((await stat(join(state, "launcher.old.log"))).size, launcherLimit - 1);
    assert((await stat(launcherLog)).size < launcherLimit);
    assert(
        !(await read(launcherLog)).includes("synthetic-private-data"),
        "child output was not copied",
    );
    await until("safe launcher status was recorded in diagnostics", async () =>
        (await read(diagnostics)).includes("server.lifecycle: retrying"),
    );
    await mark("exit-launcher");
    await until("the controller recorded failed local startup", async () =>
        (await read(diagnostics)).includes("local.start: failed"),
    );
    await gui("expect-text", "Pi Pocket could not start");
    await shot("local-start-failed");
    const log = await read(diagnostics);

    assert(
        !(log.includes(state) || log.includes("synthetic-private-data")),
        "diagnostics contain only named events",
    );
    assert((await stat(diagnostics)).size < DIAGNOSTICS_LIMIT);
    await writeFile(join(out, "diagnostics.txt"), log);
    await gui("press", "Show server log");
    const selected = join(state, "opened-file");

    await until("Show server log handed a file to the OS", async () => !!(await read(selected)));
    assert.equal(
        await realpath(await read(selected)),
        await realpath(launcherLog),
        "Show server log selected launcher.log",
    );
    console.log(
        "The running launcher rotated its 2 MiB log with tiny fixture output. Startup failure was recorded and Show server log selected launcher.log.",
    );
} finally {
    if (pid && alive(pid)) {
        await mark("flush-output");
        await mark("exit-launcher");
        await exec(exe, ["--quit"], { env, timeout: 15_000 }).catch(() => {});
        await until("app cleanup", () => !alive(pid), 10_000).catch(() => process.kill(pid));
    }
}
