// Exercise the installed controller, native PCM capture, pill, OS clipboard and a separate editor.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import {
    cp,
    mkdir,
    mkdtemp,
    readFile,
    readdir,
    rename,
    rm,
    stat,
    writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";

const [exe, driver, artifacts, model] = process.argv.slice(2).map((value) => resolve(value));

assert(
    exe && driver && artifacts && model,
    "Pass the installed app, UI driver, artifacts and speech cache.",
);
const windows = process.platform === "win32";
const exec = promisify(execFile);
const state = await mkdtemp(join(tmpdir(), "pocket-dictation-anywhere-"));
const prefsFile = join(state, "desktop.json");
const data = join(state, "server-data");
const pcm = join(state, "speech.pcm");
const editorAction = join(state, "editor-action.txt");
const settingsTitle = "Desktop Settings — Pi Pocket";
const editorTitle = "Offline dictation test editor";
const pillTitle = "Pi Pocket Dictation";
// The first spoken phrase is stable in the live preview. Later partial text can change at Stop.
const spoken = "my fellow Americans";
const recognized = new RegExp(spoken, "i");
const sentinel = "Clipboard before dictation";
const userCopy = "Newer copy by the user";
const env = {
    ...process.env,
    PI_POCKET_DESKTOP_STATE: state,
    PI_POCKET_DIR: data,
    PI_POCKET_DICTATION_ANYWHERE_PCM: pcm,
    PI_POCKET_TEST_STATUS_MENU: "1",
};
let app;
let editor;

async function until(description, check, timeout = 35_000) {
    const deadline = Date.now() + timeout;

    do {
        if (await check()) {
            return;
        }

        await sleep(200);
    } while (Date.now() < deadline);

    throw new Error(`Timed out: ${description}`);
}

function input(...args) {
    return exec(driver, args.map(String), { windowsHide: true, timeout: 35_000 });
}

const prefs = async () => JSON.parse(await readFile(prefsFile, "utf8")).preferences.dictation;

async function requestEditor(action) {
    await writeFile(`${editorAction}.next`, action);
    await rename(`${editorAction}.next`, editorAction);
    await until(
        "the macOS fixture editor handled its window request",
        async () => !(await stat(editorAction).catch(() => null)),
        5000,
    );
}

async function settings(op, ...args) {
    if (
        !windows &&
        editor &&
        ["press-button", "toggle-check", "escape", "choose-option"].includes(op)
    ) {
        // macOS 14 and later can require the foreground app to allow activation.
        await requestEditor(String(app));
    }

    return input(app, op, settingsTitle, ...args);
}

async function field(name) {
    if (!windows) {
        await requestEditor("raise");
        await statusAction(`activate-editor:${editor.pid}`);
        await input(editor.pid, "activate-fixture-editor", editorTitle);
    }

    return input(editor.pid, "focus-field", editorTitle, name);
}

const fieldValue = async (name) =>
    (await input(editor.pid, "read-field", editorTitle, name)).stdout;
const clipboard = async () => (await input("clipboard-get")).stdout;
const menuModel = async () =>
    JSON.parse(await readFile(join(state, "status-menu-model.json"), "utf8").catch(() => "{}"));

async function menu(action, title, screenshot = "-") {
    if (windows) {
        const { stderr } = await input(app, "dictation-tray", "-", "-", title, screenshot, "-");

        process.stdout.write(stderr);

        return;
    }

    await until(`${title} is enabled in the native π menu`, async () =>
        (await menuModel()).tray?.some((row) => row.title === title && row.enabled),
    );
    await statusAction(action);
}

async function statusAction(action) {
    const request = join(state, "status-menu-action.txt");

    await writeFile(`${request}.next`, action);
    await rename(`${request}.next`, request);
    await until(
        `the installed macOS fixture handled ${action}`,
        async () => !(await stat(request).catch(() => null)),
    );
}

function toggle(stop = false) {
    return windows ? input("dictation-tap") : menu("dictate", stop ? "Stop Dictation" : "Dictate");
}

async function settingsLoads() {
    const log = await readFile(join(state, "webview2.log"), "utf8").catch(() => "");

    return log.split("The bundled Desktop Settings page loaded.").length - 1;
}

async function start() {
    const before = windows ? await settingsLoads() : 0;

    if (windows) {
        app = Number((await exec(driver, ["launch", exe], { env, timeout: 15_000 })).stdout.trim());
    } else {
        const child = spawn(exe, { env, stdio: ["ignore", "ignore", "inherit"] });

        await new Promise((done, error) => {
            child.once("spawn", done);
            child.once("error", error);
        });
        app = child.pid;
    }

    try {
        if (windows) {
            await until(
                "the bundled Settings page loaded",
                async () => (await settingsLoads()) > before,
                65_000,
            );
        }

        await settings("find");
        await settings(windows ? "press" : "press-button", "Dictation");
        await settings("expect-text", "Enable Dictate anywhere");
    } catch (error) {
        await settings("shot", join(artifacts, "anywhere-settings-navigation-failed.png")).catch(
            () => {},
        );

        throw error;
    }
}

async function quit() {
    if (!app) {
        return;
    }

    await exec(exe, ["--quit"], { env, timeout: 15_000 });
    await until("the installed app quit", () => {
        try {
            process.kill(app, 0);

            return false;
        } catch (error) {
            if (error.code !== "ESRCH") {
                throw error;
            }

            return true;
        }
    });
    app = undefined;
}

async function listening() {
    await input(app, "peek-text", pillTitle, "●  Listening");
    await input(editor.pid, "foreground", editorTitle);

    if (!windows) {
        await until(
            "the status item reports recording",
            async () => (await menuModel()).microphoneOn === true,
        );
    }
}

async function wordsHeard() {
    try {
        await input(app, "peek-words", pillTitle, spoken);
    } catch (error) {
        await picture("anywhere-transcript-failed").catch(() => {});

        throw error;
    }
}

async function learnWindowsKey(vk, key, name) {
    await settings("press", "Learn key…");
    await settings("expect-text", "Cancel learning");
    await settings("dictation-keys", 35, vk);
    await settings("expect-text", "Learn key…");
    await settings("expect-text", `Dictation key: ${name}`);
    assert.equal((await prefs()).key, key);
}

async function useLearnedWindowsKeys() {
    const us = "00000409";
    const recorded = await settings("dictation-layout", us);
    const targetLayout = await input(editor.pid, "dictation-layout", editorTitle, us);

    console.log(`Settings: ${recorded.stdout.trim()}`);
    console.log(`Separate editor: ${targetLayout.stdout.trim()}`);

    for (const [vk, key, name] of [
        [163, "ControlRight", "Right Ctrl"],
        [165, "AltRight", "Right Alt"],
        [93, "ContextMenu", "Menu (Apps)"],
    ]) {
        await learnWindowsKey(vk, key, name);

        if (key === "ContextMenu") {
            // Learning the active global key must not let the dictation hook take it first.
            await learnWindowsKey(vk, key, name);
            await input(app, "wait-closed", pillTitle);
        }

        const target = "Other field";
        const text = await fieldValue(target);
        const tapKey = () => input(editor.pid, "dictation-keys", editorTitle, 35, vk);

        await field(target);
        await input("clipboard-set", sentinel);
        await tapKey();
        await listening();
        await wordsHeard();
        await tapKey();
        await input(app, "peek-text", pillTitle, "Dictation copied.");
        assert.match(await clipboard(), recognized);
        assert.equal(await fieldValue(target), text);
        await input(app, "wait-closed", pillTitle);
        console.log(`${name} started and stopped native offline dictation in the separate editor.`);
    }

    await learnWindowsKey(120, "F9", "F9");
}

async function picture(name) {
    const path = join(artifacts, `${name}.png`);

    await input(app, "shot-without-focus", pillTitle, path);
    const png = await readFile(path);

    // A mostly solid pill can compress to less than 2 KB. Check the PNG dimensions instead.
    assert(
        png.subarray(12, 16).toString() === "IHDR" &&
            png.readUInt32BE(16) >= 400 &&
            png.readUInt32BE(20) >= 80,
        "The OS captured the full dictation pill.",
    );
}

try {
    await mkdir(artifacts, { recursive: true });
    const models = join(state, "speech-models-v1");

    await mkdir(models);
    await cp(model, join(models, "whisper-tiny"), { recursive: true });
    await writeFile(join(models, "selected"), "whisper-tiny");
    const speech = await readFile(new URL("../fixtures/dictation-jfk.pcm", import.meta.url));

    // Enough trailing silence to show live words and test Stop before the fixture reaches EOF.
    await writeFile(pcm, Buffer.concat([speech, Buffer.alloc(32_000 * 12)]));
    await writeFile(
        prefsFile,
        JSON.stringify({ schemaVersion: 1, preferences: { dictation: { key: "F9" } } }),
    );

    await start();
    assert.equal((await prefs()).anywhere ?? false, false);
    editor = spawn(driver, ["dictation-editor", ...(windows ? [] : [editorAction])], {
        stdio: ["ignore", "ignore", "inherit"],
    });
    await field("Original field");
    await input("clipboard-set", sentinel);

    if (windows) {
        await toggle();
        await sleep(700);
        await input(app, "wait-closed", pillTitle);
    } else {
        await until("Dictate is unavailable before opt-in", async () =>
            (await menuModel()).tray?.some((row) => row.title === "Dictate" && !row.enabled),
        );
    }

    assert.equal(await clipboard(), sentinel);
    await settings("toggle-check", "Enable Dictate anywhere");
    await until(
        "Dictate anywhere opt-in became persistent",
        async () => (await prefs()).anywhere === true,
    );
    assert.equal((await prefs()).sound ?? true, true);
    const settingsProof = join(artifacts, "anywhere-settings.png");

    await settings("shot", settingsProof);

    const firstValue = await fieldValue("Original field");
    const canInsert = windows
        ? (await input("standard-user")).stdout === "yes"
        : (await menuModel()).pastePermission === true;

    await field("Original field");
    await toggle();
    await listening();
    await picture("anywhere-listening");
    await wordsHeard();
    await picture("anywhere-live-words");
    await toggle(true);

    if (canInsert) {
        await until("the transcript was inserted into the original editor", async () =>
            recognized.test(await fieldValue("Original field")),
        );
        assert.equal(await clipboard(), sentinel, "Insertion never changes the clipboard.");
    } else {
        // An elevated Windows editor or an app without macOS Accessibility only gets safe copy.
        const reason = windows ? "the target is elevated" : "Accessibility is not granted";

        await input(app, "peek-text", pillTitle, "Dictation copied.");
        await until(`words copied safely because ${reason}`, async () =>
            recognized.test(await clipboard()),
        );
        assert.equal(await fieldValue("Original field"), firstValue);
    }

    assert.equal(await fieldValue("Other field"), "Unchanged");

    await field("Original field");
    await toggle();
    await listening();
    await field("Other field");
    await input("clipboard-set", userCopy);
    await wordsHeard();
    await toggle(true);

    try {
        await input(app, "peek-text", pillTitle, "Clipboard unchanged.");
    } finally {
        assert.equal(
            await fieldValue("Other field"),
            "Unchanged",
            "The new field must not change.",
        );
        assert.equal(
            (await clipboard()) === userCopy,
            true,
            "The newer copy must stay on the clipboard.",
        );
    }

    await menu("copyDictation", "Copy Last Dictation", join(artifacts, "anywhere-copy-menu.png"));
    assert.match(await clipboard(), recognized);

    await field("Original field");
    await input("clipboard-set", sentinel);
    await toggle();
    await listening();

    if (windows) {
        await input("escape");
    } else {
        await settings("escape");
    } // A local Esc works even if the hosted app cannot listen globally.

    await input(app, "wait-closed", pillTitle);
    assert.equal(await clipboard(), sentinel);
    assert.equal(await fieldValue("Other field"), "Unchanged");

    // The second choice in the destination selector is Copy only. Do not alter the editor's field.
    if (windows) {
        await settings("focus-choice", "Words go");
        await settings("chooseNext");
    } else {
        // Escape also closes Settings. Reopen it through the native menu before editing.
        await menu("settings", "Desktop Settings…");
        await settings("press-button", "Dictation");
        await settings("choose-option", "Words go", "Copy only");
    }

    await until("Copy only became persistent", async () => (await prefs()).destination === "copy");
    const original = await fieldValue("Original field");

    await field("Original field");
    await input("clipboard-set", sentinel);
    await menu("dictate", "Dictate", join(artifacts, "anywhere-dictate-menu.png"));
    await wordsHeard();
    await toggle(true);
    await input(app, "peek-text", pillTitle, "Dictation copied.");
    await until("explicit Copy only put the words on the clipboard", async () =>
        recognized.test(await clipboard()),
    );
    assert.equal(await fieldValue("Original field"), original);

    if (windows) {
        await useLearnedWindowsKeys();
    }

    await quit();

    // Block the test input device before the installed app requests any audio. Do not change shared OS privacy settings.
    env.PI_POCKET_DICTATION_ANYWHERE_MIC = "blocked";
    await start();
    await settings(
        "expect-text",
        "Microphone access is off. Allow Pi Pocket to use the microphone in System Settings.",
    );
    await field("Original field");
    await input("clipboard-set", sentinel);
    await toggle();
    await input(app, "peek-text", pillTitle, "Microphone unavailable.");
    await picture("anywhere-microphone-blocked");
    assert.equal(await clipboard(), sentinel);
    assert.equal(await fieldValue("Original field"), original);
    assert.deepEqual(
        await readdir(data).catch((error) => {
            if (error.code === "ENOENT") {
                return [];
            }

            throw error;
        }),
        [],
        "The feature needs no running server or server data.",
    );
    assert(
        !recognized.test(await readFile(prefsFile, "utf8")),
        "Preferences contain no transcript.",
    );
    console.log(
        "Installed Dictate anywhere: opt-in, native indicator, live text, target guard, copy, Escape and microphone denial passed.",
    );
} catch (error) {
    await writeFile(
        join(artifacts, "fixture-error.log"),
        [error.stack, error.stderr].filter(Boolean).join("\n"),
    ).catch(() => {});

    throw error;
} finally {
    if (app) {
        await quit().catch(() => {});
    }

    if (editor) {
        editor.kill();
    }

    await rm(state, { recursive: true, force: true, maxRetries: 3, retryDelay: 300 });
}
