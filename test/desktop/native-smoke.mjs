// Run the installed app, not a copy of the Settings page. Input and screenshots come from the OS.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { cp, mkdtemp, mkdir, open, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { serverAddress } from "../../packaging/desktop/controller/connection/probe.mjs";
import { windowThemeKey } from "../../packaging/desktop/controller/preferences.mjs";
import { testBridge } from "./bridge-smoke.mjs";
import { fixture } from "./fixture.mjs";

const windows = process.platform === "win32";
const [exe, input, out, speechCache] = process.argv.slice(2).map((arg) => resolve(arg));
const settingsTitle = "Desktop Settings — Pi Pocket";
const stateFolder = await mkdtemp(join(tmpdir(), "pocket-desktop-smoke-"));
const data = join(stateFolder, "server-data");
const settings = join(stateFolder, "desktop.json");
const environment = {
    ...process.env,
    PI_POCKET_DESKTOP_STATE: stateFolder,
    PI_POCKET_DIR: data,
    PI_POCKET_TEST_STATUS_MENU: "1",
};
const exec = promisify(execFile);
let app;
let remote;

async function start() {
    if (windows) {
        const { stdout } = await exec(input, ["launch", exe], {
            env: environment,
            timeout: 15_000,
        });
        const pid = Number(stdout.trim());

        assert(
            Number.isSafeInteger(pid) && pid > 0,
            "the desktop launched as a Windows application",
        );

        return pid;
    }

    const child = spawn(exe, { env: environment, stdio: ["ignore", "ignore", "inherit"] });

    await new Promise((resolve, reject) => {
        child.once("spawn", resolve);
        child.once("error", reject);
    });

    return child.pid;
}

function exited(pid) {
    try {
        process.kill(pid, 0);

        return false;
    } catch (error) {
        if (error.code !== "ESRCH") {
            throw error;
        }

        return true;
    }
}

async function until(description, condition, timeout = 30_000) {
    const end = Date.now() + timeout;

    while (Date.now() < end) {
        if (await condition()) {
            return;
        }

        await sleep(400);
    }

    throw new Error(`Timed out: ${description}`);
}

const prefs = async () => JSON.parse(await readFile(settings, "utf8")).preferences;
// Settings controls by their accessible names. On macOS, click-button stays in the Settings window,
// so a status menu item or menu bar title with the same name does not match.
const settingsButton = (label) => gui(windows ? "press" : "click-button", settingsTitle, label);

async function gui(command, title, ...args) {
    const parameters = [String(app), command, title, ...args.map(String)];

    try {
        return await exec(input, parameters, { timeout: 30_000, windowsHide: true });
    } catch (error) {
        console.error(`Desktop input ${command} failed (app exited: ${exited(app)}).`);

        if (error.stderr) {
            console.error(error.stderr.trim());
        }

        throw error;
    }
}

async function shot(title, name) {
    const file = join(out, `${name}.png`);

    await gui("shot", title, file);
    assert((await stat(file)).size > 4000, `${name} contains a window screenshot`);
}

const quit = () => exec(exe, ["--quit"], { env: environment, timeout: 15_000 });
const webViewLog = () => readFile(join(stateFolder, "webview2.log"), "utf8").catch(() => "");

async function waitForSettings(opened) {
    if (windows) {
        await until(
            "Windows Settings loaded the bundled page",
            async () =>
                (await webViewLog()).split("The bundled Desktop Settings page loaded.").length >
                opened,
            65_000,
        );
    } else {
        await sleep(2500);
    }

    await gui("find", settingsTitle);
}

async function noLocalServer() {
    assert.deepEqual(
        await readdir(data).catch((error) =>
            error.code === "ENOENT" ? [] : Promise.reject(error),
        ),
        [],
        "Home and remote mode did not start a local server or create server data",
    );
}

async function stopApp() {
    await quit();
    await until("Quit ended the app", () => exited(app));
    app = undefined;
}

const pressSettings = (label) => gui(windows ? "press" : "click-button", settingsTitle, label);

const clipboardText = async () => {
    const { stdout } = windows
        ? await exec("pwsh", ["-NoProfile", "-NonInteractive", "-Command", "Get-Clipboard -Raw"])
        : await exec("/usr/bin/pbpaste");

    return windows ? stdout.replace(/\r?\n$/, "") : stdout;
};

const speechCount = (suffix) =>
    remote.requests.filter(({ path }) => path.endsWith(`/speech-${suffix}`)).length;

async function openDictationSettings() {
    await gui("settings", "Pi Pocket");
    await settingsButton("Dictation");
    await gui("expect-text", settingsTitle, "Dictate anywhere");
    // Recent dictations is the last group of the section. Its heading is not a control: pressing it
    // scrolls it into view and focuses the page without changing a setting. A reopened Settings page
    // can keep its scroll, so a fixed point could land on a switch row.
    await gui("press", settingsTitle, "Recent dictations");
    await gui("page-down", settingsTitle); // Show the whole list in the screenshots.
    await gui("page-down", settingsTitle);
    await gui("expect-text", settingsTitle, "Recent dictations");
}

async function speechTake({ interrupt = false, focusedKey = false } = {}) {
    const expected = interrupt ? "canceled" : "pass";
    const before = speechCount(expected);
    const errors = speechCount("error") + speechCount("mismatch") + speechCount("start-threw");
    const seenBefore = remote.requests.length;

    if (focusedKey) {
        await gui("focus-field", "Pi Pocket", "Draft");
        await gui("dictation-space", "Pi Pocket", "Draft"); // The driver verifies focus before Space.
    } else {
        // A first click on an empty part of the fixture page makes its window key, so the button's click below
        // carries user activation: an arm64 runner once delivered the only click to a window that was not key.
        await gui("click", "Pi Pocket", 600, 100);
        await gui("click", "Pi Pocket", interrupt ? 460 : 172, 199);
    }

    try {
        await until(
            "the installed capture sent its scoped result",
            () =>
                speechCount(expected) > before ||
                speechCount("error") + speechCount("mismatch") + speechCount("start-threw") >
                    errors,
            110_000,
        );
    } finally {
        const stages = remote.requests
            .slice(seenBefore)
            .map(({ path }) => path.match(/\/speech-([a-z-]+)$/)?.[1])
            .filter(Boolean);

        console.log(`Dictation fixture stages: ${stages.join(", ") || "none"}.`);
    }

    assert(
        speechCount(expected) > before,
        "The installed app must recognize the PCM fixture offline.",
    );
}

async function copyFromSettings(index) {
    const label = `Copy dictation ${index}`;
    const before = await clipboardText();
    let copied;

    await pressSettings(label);
    await until(`the OS clipboard changed after ${label}`, async () => {
        copied = await clipboardText();

        return copied.length > 0 && copied !== before;
    });

    return copied;
}

async function useDarkFixtureTheme() {
    // The controller reads this cache at start. The fixture page never publishes its own palette.
    const palette = {
        background: "#1a1e28",
        panel: "#242a37",
        text: "#eff2fa",
        accent: "#a6b6ff",
        dark: true,
    };
    const key = windowThemeKey("remote", serverAddress(remote.address));

    await writeFile(
        join(stateFolder, "window-themes.json"),
        JSON.stringify({ version: 1, entries: [[key, palette]] }),
    );
}

async function expectSettingsTheme(name, dark) {
    // The empty left gutter of the Settings sidebar has no text or controls.
    const { stdout } = await exec(input, ["image-color", join(out, `${name}.png`), "12", "150"]);
    const rgb = stdout.trim().split(/\s+/).map(Number);

    assert(
        rgb.length === 3 && rgb.every((value) => (dark ? value < 85 : value > 170)),
        `Expected ${dark ? "dark" : "light"} Settings in ${name}; sampled ${rgb}`,
    );
}

async function testRecentDictations() {
    const saved = await readFile(settings);

    await until("the fixture attached the native dictation capability", () => speechCount("ready"));
    await speechTake();
    await speechTake({ interrupt: true });
    await openDictationSettings();
    const completed = await copyFromSettings(2);
    const interrupted = await copyFromSettings(1);

    assert(/ask what you can do for your country/i.test(completed));
    assert.notEqual(completed, interrupted, "The two buttons copy different recordings.");
    await shot(settingsTitle, "dictation-recent-results");
    await expectSettingsTheme("dictation-recent-results", false);
    await gui("close", settingsTitle);

    const menu = join(out, "dictation-menu.png");
    const afterPress = join(out, "dictation-menu-after-press.png");
    const receipt = join(stateFolder, "dictation-copy-last-action.txt");
    let menuAnswer;

    // The clipboard must change from the canceled take, not already contain the completed one.
    assert.equal(await clipboardText(), interrupted);

    if (!windows) {
        await assert.rejects(readFile(receipt), { code: "ENOENT" });
    }

    const menuStarted = performance.now();
    const menuElapsed = () => Math.round(performance.now() - menuStarted);

    await gui(
        "dictation-menu",
        "Pi Pocket",
        menu,
        "Copy Last Dictation",
        ...(windows ? [] : [afterPress]),
    );
    assert((await stat(menu)).size > 4000, "the native menu screenshot is not empty");

    if (!windows) {
        assert((await stat(afterPress)).size > 4000, "the post-action screenshot is not empty");

        const readReceipt = async () => {
            const line = await readFile(receipt, "utf8").catch((error) => {
                if (error.code === "ENOENT") {
                    return "";
                }

                throw error;
            });

            return line.split("\n");
        };

        let acknowledgment;

        await until(
            "the Mac native menu handler acknowledged Copy Last Dictation",
            async () => {
                [acknowledgment] = await readReceipt();

                return Boolean(acknowledgment);
            },
            5_000,
        );
        assert.match(acknowledgment, /^dictation\.copyLast\t\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
        console.log(`Native menu acknowledgment: ${acknowledgment}`);
        await until(
            "the controller answered Copy Last Dictation",
            async () => {
                [, menuAnswer] = await readReceipt();

                return Boolean(menuAnswer);
            },
            5_000,
        ).catch(() => console.error("Native menu controller answer: no reply in 5 seconds."));

        if (menuAnswer) {
            assert.match(menuAnswer, /^dictation\.copyLast\t(?:ok|error\t[^\t\r\n]+)$/);
            console.log(
                `Native menu controller answer: ${menuAnswer} (${menuElapsed()} ms from menu driver start)`,
            );
        }
    }

    let copied;

    try {
        await until(
            "native Copy Last Dictation replaced the canceled take with the last completed take",
            async () => {
                copied = await clipboardText();

                return copied === completed;
            },
            5_000,
        );
    } catch (error) {
        const observed =
            copied === interrupted ? "the canceled take" : copied ? "other text" : "no text";

        console.error(`Copy Last clipboard check: still contains ${observed}.`);

        throw error;
    }

    assert.notEqual(copied, interrupted, "Copy Last Dictation must not copy the canceled take.");
    console.log(
        `Native clipboard matched the last completed take, not the canceled take (${menuElapsed()} ms from menu driver start).`,
    );

    if (!windows) {
        assert.equal(menuAnswer, "dictation.copyLast\tok");
        // AXPress can leave the menu tracking. Dismiss it only after the reply and clipboard checks.
        await gui("escape", "Pi Pocket");
    }

    await openDictationSettings();
    await pressSettings("Clear recent dictations");
    await gui("expect-text", settingsTitle, "No recent dictations.");
    await shot(settingsTitle, "dictation-recent-cleared");

    if (windows) {
        await gui("close", settingsTitle);
    } else {
        // Restore the Pocket window as key before capture. Closing Settings alone can leave no key window.
        await gui("press-button", settingsTitle, "Back to Pi Pocket");
    }

    await speechTake({ focusedKey: !windows }); // Leave a nonempty list for the restart check.
    await openDictationSettings();
    await gui("expect-text", settingsTitle, "Copy dictation 1");
    await gui("close", settingsTitle);
    assert.deepEqual(await readFile(settings), saved, "The history did not change desktop.json.");

    for (const name of ["diagnostics.log", "diagnostics.old.log", "launcher.log", "webview2.log"]) {
        const log = await readFile(join(stateFolder, name), "utf8").catch((error) => {
            if (error.code === "ENOENT") {
                return "";
            }

            throw error;
        });

        assert(
            !log.includes(completed) && !log.includes(interrupted),
            `${name} contains no fixture words.`,
        );
    }

    console.log(
        "Installed dictation: recognized a completed and canceled take, copied each, used native Copy Last, and cleared history without writing words to prefs or logs.",
    );
}

async function testServerSetupHelp() {
    const press = (label) => gui(windows ? "press" : "click-button", settingsTitle, label);
    const shown = (label) => gui("expect-text", settingsTitle, label);
    const draft = "https://pocket.example.invalid/test";
    const before = await prefs();

    await settingsButton("Another server");

    // Put a disposable address in the form and in the OS clipboard before Copy.
    if (windows) {
        await gui("paste", settingsTitle, draft, "Server address");
    } else {
        await gui("focus-field", settingsTitle, "Server address");
        await gui("type", settingsTitle, draft);
    }

    await gui("expect-field", settingsTitle, draft);
    await press("Get the Server");
    await press("Copy setup steps");
    await shown("Setup steps copied.");

    const { stdout } = windows
        ? await exec("pwsh", ["-NoProfile", "-NonInteractive", "-Command", "Get-Clipboard -Raw"])
        : await exec("/usr/bin/pbpaste");
    const copied = stdout.trim();

    assert(
        copied.includes(
            "https://github.com/vitalNohj/pi-pocket/actions/workflows/desktop-builds.yml",
        ) &&
            copied.includes("Windows Setup") &&
            copied.includes("macOS package"),
        "the OS clipboard contains the fork's installer steps",
    );
    assert(
        copied.includes("WebView2 Runtime") &&
            copied.includes("private HTTPS") &&
            copied.includes("Check, then Connect") &&
            copied.includes("Update Pi Pocket"),
        "the OS clipboard contains the prerequisite, connection and server update steps",
    );
    assert(!copied.includes(draft), "the guide does not copy the address draft");
    await shot(settingsTitle, "home-server-setup-help");
    await press("Get the Server"); // A second press closes the steps.
    await shown("No server open");
    await gui("focus-field", settingsTitle, "Server address");
    await gui("expect-field", settingsTitle, draft);
    assert.deepEqual(
        await prefs(),
        before,
        "opening, copying and closing help did not save preferences",
    );
    await noLocalServer();
    await shot(settingsTitle, "home-server-setup-return");
    console.log(
        "Home: Copied the fork's server setup steps with no server running and returned to the unchanged address draft.",
    );
}

async function testStartupRetry() {
    const requests = (server, path) =>
        server.requests.filter((request) => request.path === `/pocket/${path}`).length;
    const probes = (server = remote) => requests(server, "api/pocket/info");
    const pages = (server = remote) => requests(server, "page-only");
    const connect = (label) => gui("press", settingsTitle, label);
    const shown = (label) => gui("expect-text", settingsTitle, label);
    const pageTitle = "Pi Pocket";

    // Keep the address that the installed UI saved. Set short intervals in the disposable
    // profile while the app is stopped, so we can test several real relaunches in CI.
    async function launchSaved(server, mode, home = {}) {
        const file = JSON.parse(await readFile(settings, "utf8"));

        assert.equal(file.preferences.home.mode, "remote");
        assert.equal(file.preferences.home.remoteAddress, server.address);
        Object.assign(file.preferences.home, {
            connectAtStartup: true,
            healthInterval: 1,
            failureThreshold: 1,
            maxBackoff: 2,
            ...home,
        });
        await writeFile(settings, JSON.stringify(file));
        server.setMode(mode);
        const before = { probes: probes(server), pages: pages(server) };

        app = await start();

        return before;
    }

    const auto = await launchSaved(remote, "down", { maxBackoff: 8 });
    const times = [];

    for (let n = 1; n <= 4; n++) {
        await until(
            `startup probe ${n} reached the unavailable server`,
            () => probes() >= auto.probes + n,
        );
        times.push(performance.now());
    }

    // Observations use 400 ms polling and include scheduler latency. The shared test
    // checks the exact schedule and cap with a controlled clock.
    assert(times[3] - times[2] >= 2500, "consecutive startup failures increased the retry delay");
    assert.equal(pages(), auto.pages);
    await shown("Retry now");
    await shot(settingsTitle, "startup-retry-waiting");
    remote.setMode("sso");
    await shown("Open webpage anyway");
    assert.equal(pages(), auto.pages, "startup retry did not open the HTML-only sign-in page");
    await shot(settingsTitle, "startup-retry-preview-not-opened");
    remote.setMode("pocket");
    await until(
        "the saved server opened automatically after it recovered",
        () => pages() > auto.pages,
    );
    assert.equal((await prefs()).home.remoteAddress, remote.address);
    await shot(pageTitle, "startup-retry-connected");
    console.log(
        "Saved startup backed off, did not open an HTML-only page, and recovered without editing the address.",
    );

    // The server can reconnect without making a healthy session view reload.
    const connected = pages();

    remote.setMode("down");
    await until("the active page reported connection loss", async () =>
        (await readFile(join(stateFolder, "diagnostics.log"), "utf8")).includes(
            "home.health: not-pocket",
        ),
    );
    await gui("expect-text", pageTitle, "Pi Pocket fixture server");
    assert.equal(pages(), connected, "probing left the existing page intact");
    await gui("settings", pageTitle);
    await shown("Reconnecting · Another server");
    remote.setMode("pocket");
    await shown("Connected · Another server");
    assert.equal(pages(), connected, "reconnecting also left the healthy page intact");
    await stopApp();

    const zero = await launchSaved(remote, "down", { healthInterval: 0 });

    await shown("Retry now");
    remote.setMode("pocket");
    await sleep(2500);
    assert.equal(probes(), zero.probes + 1, "interval 0 allowed only the initial probe");
    assert.equal(pages(), zero.pages);
    await connect("Retry now");
    await until(
        "Retry now opened the saved address without waiting for the timer",
        () => pages() > zero.pages,
    );
    await shot(pageTitle, "startup-retry-now");
    await stopApp();

    const disabled = await launchSaved(remote, "pocket", { connectAtStartup: false });

    await shown("Connect");
    await sleep(2500);
    assert.equal(
        probes(),
        disabled.probes,
        "Connect at startup off suppressed even the initial probe",
    );
    assert.equal(pages(), disabled.pages);
    await connect("Connect");
    await until("explicit Connect worked with auto-connect off", () => pages() > disabled.pages);
    await stopApp();

    const other = await fixture();

    try {
        const switching = await launchSaved(remote, "down");

        await until(
            "startup retry was active before switching servers",
            () => probes() >= switching.probes + 2,
        );
        await shown("Retry now");
        await gui(windows ? "press" : "focus-field", settingsTitle, "Server address");
        await gui("selectAll", settingsTitle);
        await gui("type", settingsTitle, other.address);
        await gui("expect-field", settingsTitle, other.address);
        await connect("Connect");
        await until(
            "the new server replaced the pending startup connection",
            () => pages(other) > 0,
        );
        const switched = probes();

        remote.setMode("pocket");
        await sleep(2500);
        assert.equal(probes(), switched, "changing servers canceled the old startup retry");
        assert.equal(pages(), switching.pages, "the old server did not replace the new page");
        await stopApp();

        await launchSaved(other, "down");
        await shown("Retry now");
        await stopApp();
        const stopped = probes(other);

        other.setMode("pocket");
        await sleep(2500);
        assert.equal(probes(other), stopped, "Quit canceled the saved-server retry");
    } finally {
        await other.close();
    }

    await noLocalServer();
    console.log(
        "The installed app passed active recovery, interval 0, Retry now, startup opt-out, server change, and Quit.",
    );
}

async function testOwnedLauncherRecovery() {
    const page = "Pi Pocket";
    const press = (label) => gui("press", settingsTitle, label);
    const expect = (label) => gui("expect-text", settingsTitle, label);
    const file = join(data, "launcher-running.json");
    const install = windows
        ? dirname(exe)
        : join(homedir(), "Library/Application Support/Pi Pocket");
    const log = windows
        ? join(install, "launcher.log")
        : join(homedir(), "Library/Logs/Pi Pocket/launcher.log");
    const signIn = windows
        ? "The WebView2 window's /api/me answered 200."
        : "The window is signed in.";
    const launches = new Map();
    let currentLaunch;
    const signIns = async () => (await readFile(log, "utf8")).split(signIn).length - 1;

    const record = async () => {
        const readyFile = await open(file, "r").catch((error) => {
            if (error.code !== "ENOENT") {
                throw error;
            }

            return null;
        });

        if (readyFile === null) {
            return null;
        }

        try {
            const { ino, mtimeNs } = await readyFile.stat({ bigint: true });
            const saved = JSON.parse(await readyFile.readFile("utf8"));

            // The launcher replaces the file on readiness. Windows can recycle a PID
            // before the next launch, so identify the publication, not just the PID.
            return { ...saved, generation: `${ino}:${mtimeNs}` };
        } finally {
            await readyFile.close();
        }
    };

    async function ready() {
        let running;

        try {
            await until(
                "a new desktop launcher published a ready record",
                async () => {
                    running = await record();

                    return (
                        running?.desktop &&
                        Number.isInteger(running.pid) &&
                        running.pid > 0 &&
                        !launches.has(running.generation) &&
                        !exited(running.pid)
                    );
                },
                90_000,
            );
        } catch (error) {
            console.error(
                `Ready file: ${running ? "present" : "missing"}; previously seen publication: ${launches.has(running?.generation)}.`,
            );

            throw error;
        }

        assert(running.pid !== app);
        assert.equal(new URL(running.url).hostname, "127.0.0.1");

        if ([...launches.values()].includes(running.pid)) {
            console.log("A later launcher reused an earlier PID and published a new ready file.");
        }

        launches.set(running.generation, running.pid);
        currentLaunch = running;

        return running.pid;
    }

    async function crash(pid) {
        const running = await record();

        assert(
            currentLaunch?.pid === pid &&
                running?.pid === pid &&
                running.generation === currentLaunch.generation,
            "only terminate this fixture's current launcher",
        );
        process.kill(pid, "SIGKILL");
        await until("the fixture's launcher exited", () => exited(pid));
    }

    function pageStep(data) {
        const step = remote.step(data);

        return until(`the remote page handled step ${step}`, () =>
            remote.requests.some(({ path }) => path === `/pocket/step-${step}`),
        );
    }

    async function openHome() {
        await gui("settings", page);
        await press("Home");
    }

    const saved = JSON.parse(await readFile(settings, "utf8"));

    Object.assign(saved.preferences.home, { mode: null, healthInterval: 0 });
    await writeFile(settings, JSON.stringify(saved));
    environment.PI_POCKET_ACCESS = "local";
    app = await start();
    await expect("Not running");
    await shot(settingsTitle, "launcher-ready-to-start");

    await settingsButton("Start Pi Pocket");

    let pid = await ready();

    await until("the first local window signed in once", async () => (await signIns()) >= 1);
    await shot(page, "launcher-initial-sign-in");
    await crash(pid);
    pid = await ready();
    await until("the recovered local window signed in once", async () => (await signIns()) >= 2);
    await shot(page, "launcher-recovered");
    assert.equal(await signIns(), 2);
    console.log("The owned launcher recovered and opened one newly signed-in local window.");

    for (let retry = 2; retry <= 5; retry++) {
        await crash(pid);
        pid = await ready();
    }

    await crash(pid);
    await expect("Pi Pocket could not start");
    await gui("expect-prefix", settingsTitle, "The local launcher stopped unexpectedly");
    await expect("Show server log");
    await expect("Start Pi Pocket");
    await shot(settingsTitle, "launcher-retry-cap");
    assert.equal(launches.size, 6, "one initial launch and five retries");
    await sleep(35_000); // Longer than the final retry interval of 32 seconds.
    assert.equal(
        (await record())?.generation ?? currentLaunch.generation,
        currentLaunch.generation,
        "no extra launcher after the cap",
    );
    console.log(
        "The installed app stopped after five retries and left the Home controls available.",
    );

    const capSignIns = await signIns();

    await press("Start Pi Pocket");
    pid = await ready();
    await until(
        "manual Start opened a newly signed-in local window",
        async () => (await signIns()) > capSignIns,
    );
    await openHome();
    await press("Another server");
    await gui(windows ? "press" : "focus-field", settingsTitle, "Server address");
    await gui("selectAll", settingsTitle);
    await gui("type", settingsTitle, remote.address);
    await gui("expect-field", settingsTitle, remote.address);
    const pages = () => remote.requests.filter(({ path }) => path === "/pocket/page-only").length;
    const before = pages();

    await press("Connect");
    await until("the remote page loaded", () => pages() > before);
    assert.equal((await prefs()).home.mode, "remote");
    const current = pages();
    const localSignIns = await signIns();

    await openHome();
    await press("This computer");
    await expect("Running on this computer");
    await crash(pid);
    pid = await ready();
    await expect("Running on this computer");
    await shot(settingsTitle, "launcher-recovered-in-background");
    await press("Stop");
    await press("Continue");
    await expect("Not running");
    await until("Stop ended the owned launcher", () => exited(pid));
    await pageStep({ badge: 0 });
    await sleep(3000);
    assert.equal(await record(), null, "Stop did not start a new launcher");
    assert.equal(pages(), current, "owned recovery and Stop did not navigate the remote page");
    assert.equal(await signIns(), localSignIns, "background recovery did not sign in a local view");
    console.log(
        "The remote page handled events after launcher recovery and Stop without reloading.",
    );

    await press("Start Pi Pocket");
    pid = await ready();
    await until(
        "the local window signed in before Quit",
        async () => (await signIns()) > localSignIns,
    );
    await stopApp();
    await until("Quit ended the owned launcher", () => exited(pid));
    await sleep(3000);
    assert.equal(await record(), null, "Quit did not start a new launcher");

    // This process has its own stdin lifeline; the desktop has no ownership of it.
    const borrowed = spawn(
        join(install, windows ? "node/node.exe" : "node/bin/node"),
        [
            join(
                install,
                windows ? "app/node_modules/pi-pocket" : "app/lib/node_modules/pi-pocket",
                "bin/pi-pocket.js",
            ),
            "--desktop",
            "--data",
            data,
        ],
        { env: environment, stdio: ["pipe", "ignore", "inherit"], windowsHide: true },
    );

    try {
        assert.equal(await ready(), borrowed.pid);
        Object.assign(saved.preferences.home, { mode: null });
        await writeFile(settings, JSON.stringify(saved));
        app = await start();
        await expect("Already running (console or other launcher)");

        // The Mac accessibility tree also has a status menu item called Open Pi Pocket.
        await settingsButton("Open Pi Pocket");

        await until(
            "the borrowed server was selected",
            async () => (await prefs()).home.mode === "local",
        );
        await shot(page, "launcher-borrowed");
        await crash(borrowed.pid);
        await sleep(3000);
        assert.equal(
            (await record())?.pid ?? borrowed.pid,
            borrowed.pid,
            "borrowed exit did not start a launcher",
        );
        await stopApp();
    } finally {
        borrowed.stdin.end();
    }

    console.log(
        "Owned launcher recovery stopped after five retries, kept the remote page, and did not restart after Stop, Quit, or a borrowed exit.",
    );
}

try {
    await mkdir(out, { recursive: true });

    if (speechCache) {
        // The installer’s offline engine smoke downloaded these pinned files. The native pipe rechecks them.
        const models = join(stateFolder, "speech-models-v1");

        await mkdir(models);
        await cp(speechCache, join(models, "whisper-tiny"), { recursive: true });
        await writeFile(join(models, "selected"), "whisper-tiny");
        environment.PI_POCKET_DICTATION_SMOKE_PCM = fileURLToPath(
            new URL("../fixtures/dictation-jfk.pcm", import.meta.url),
        );
    }

    app = await start();
    await until("a fresh desktop settings file", () => stat(settings).catch(() => null));
    await waitForSettings(1);
    assert.equal((await prefs()).home.mode, null);
    assert.equal((await prefs()).window.titleBar, "seamless");
    await noLocalServer();
    await shot(settingsTitle, "home-fresh-install");
    await testServerSetupHelp();
    remote = await fixture({ dictation: Boolean(speechCache) });

    if (speechCache) {
        await settingsButton("Dictation");
        await shot(settingsTitle, "dictation-settings");
        assert.notDeepEqual(
            await readFile(join(out, "dictation-settings.png")),
            await readFile(join(out, "home-fresh-install.png")),
            "the Dictation screenshot is not another Home screenshot",
        );
    }

    await settingsButton("Window");
    await shot(settingsTitle, "desktop-settings");
    await gui("toggle-check", settingsTitle, "Close to tray");
    await until(
        "Window preference saved",
        async () => (await prefs()).window.closeToTray === false,
    );
    await gui("close", settingsTitle);
    const second = await start();

    await until("second launch raised the first process", () => exited(second));
    await waitForSettings(2);
    await settingsButton("Window");
    await gui("toggle-check", settingsTitle, "Close to tray");
    await until(
        "saved preference restored when the window reopened",
        async () => (await prefs()).window.closeToTray === true,
    );
    console.log(
        "Settings opened offline, saved a Window preference, and restored it when reopened.",
    );

    await settingsButton("Home");
    await settingsButton("Another server");
    await shot(settingsTitle, "home-another-server");

    try {
        await gui("focus-field", settingsTitle, "Server address");
        await gui("selectAll", settingsTitle);
        await gui("type", settingsTitle, remote.address);
        console.log("Home: Typed the fixture server address.");
        await gui("expect-field", settingsTitle, remote.address);
        console.log("Home: Read the exact fixture address from the focused field.");
        await settingsButton("Check");
        console.log("Home: Clicked Check.");
        await until("Check used the base-path identity endpoint", () =>
            remote.requests.some(({ path }) => path === "/pocket/api/pocket/info"),
        );
        console.log("Home: The fixture received /pocket/api/pocket/info.");
    } catch (error) {
        await shot(settingsTitle, "home-check-failed").catch(() => {});

        throw error;
    }

    assert.equal((await prefs()).home.mode, null);
    assert(!remote.requests.some(({ path }) => path === "/pocket"));
    await settingsButton("Connect");
    await until(
        "Another server connection saved",
        async () => (await prefs()).home.remoteAddress === remote.address,
    );
    assert.equal((await prefs()).home.mode, "remote");
    await until("the fixture loaded in the app and reported only the page bridge", () =>
        remote.requests.some(({ path }) => path === "/pocket/page-only"),
    );
    assert(
        !remote.requests.some(({ authenticated }) => authenticated),
        "remote views do not send local owner credentials",
    );
    await noLocalServer();
    await shot("Pi Pocket", "home-connected-fixture");

    console.log(
        "Check did not connect. Connect used the base path. The fixture had no Desktop Settings API or local credentials.",
    );

    await testBridge({ remote, gui, until, prefs, waitForSettings, shot, out, stateFolder });
    await stopApp();

    if (speechCache) {
        // Use a fresh page for the history smoke, not the session sheet or tray state from testBridge.
        remote.step({});
        const beforeDictation = speechCount("ready");

        app = await start();
        await until(
            "the dictation fixture loaded again",
            () => speechCount("ready") > beforeDictation,
        );
        await testRecentDictations();
        const beforeRestart = speechCount("ready");

        await stopApp();
        // The restart run also proves the list in the dark Settings theme.
        await useDarkFixtureTheme();
        app = await start();
        await until(
            "the restarted app reconnected to the fixture",
            () => speechCount("ready") > beforeRestart,
        );
        await openDictationSettings();
        await gui("expect-text", settingsTitle, "No recent dictations.");
        await shot(settingsTitle, "dictation-recent-restarted");
        await expectSettingsTheme("dictation-recent-restarted", true);
        console.log("Installed dictation: quitting with a nonempty list forgot every entry.");

        if (windows) {
            await gui("close", settingsTitle);
        } else {
            // As above: make the Pocket window key again before the focused-key take.
            await gui("press-button", settingsTitle, "Back to Pi Pocket");
        }

        await speechTake({ focusedKey: !windows });
        await openDictationSettings();
        await gui("expect-text", settingsTitle, "Copy dictation 1");
        await shot(settingsTitle, "dictation-recent-dark");
        await expectSettingsTheme("dictation-recent-dark", true);
        await stopApp();
        // Later checks start from the default palette again.
        await rm(join(stateFolder, "window-themes.json"), { force: true });
        console.log(
            "Installed dictation: the dark Settings theme showed the empty and nonempty list.",
        );
    }

    await testStartupRetry();

    try {
        await testOwnedLauncherRecovery();
    } catch (error) {
        if (app && !exited(app)) {
            await shot(settingsTitle, "launcher-failed-home").catch(() => {});
        }

        throw error;
    }

    console.log("The installed app passed the offline Settings and remote Home smoke test.");
} finally {
    if (app && !exited(app)) {
        await quit().catch(() => {});
        await until("app cleanup", () => exited(app), 10_000).catch(() => process.kill(app));
    }

    await remote?.close();

    if (windows) {
        console.log(await webViewLog());
    }
}
