// Use the installed app, bridge and composer. Use a stand-in for key timing and the real capture bridge for macOS Escape.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { cp, mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { installedModules } from "./fixture.mjs";

const windows = process.platform === "win32";
const exec = promisify(execFile);
const [exe, input, out, speechCache] = process.argv.slice(2).map((arg) => resolve(arg));
const settings = "Desktop Settings — Pi Pocket";
const page = "Pi Pocket";
const profile = await mkdtemp(join(tmpdir(), "pocket-dictation-keys-"));
const settingsFile = join(profile, "desktop.json");
const saved = () => readFile(settingsFile, "utf8");
const prefs = async () => JSON.parse(await saved()).preferences.dictation ?? {};
const env = {
    ...process.env,
    PI_POCKET_DESKTOP_STATE: profile,
    PI_POCKET_DIR: join(profile, "server-data"),
    PI_POCKET_DICTATION_SMOKE_PCM: fileURLToPath(
        new URL("../fixtures/dictation-jfk.pcm", import.meta.url),
    ),
};
const keys = windows
    ? {
          left: 162,
          right: 163,
          shift: 161,
          f9: 120,
          alt: 164,
          otherAlt: 165,
          menu: 93,
          q: 81,
          f10: 121,
          enter: 13,
          v: 86,
          c: 67,
          esc: 27,
      }
    : { left: 59, right: 62, shift: 60, f9: 101, alt: 58, otherAlt: 61, v: 9, c: 8, esc: 53 };
const combination = "ControlRight+ShiftRight+F9";
const label = windows ? "Right Ctrl + Right Shift + F9" : "Right Control + Right Shift + F9";
const defaultCode = windows ? keys.right : keys.otherAlt;
const otherCode = windows ? keys.left : keys.alt;
const events = [];
const [script, voice] = await Promise.all([
    readFile(new URL("./dictation-keys-page.js", import.meta.url)),
    readFile(join(installedModules(), "pi-pocket", "web", "voice.js")),
]);
const routes = {
    "/": [
        "text/html",
        `<!doctype html><meta charset="utf-8"><title>Pi Pocket</title>
        <script type="importmap">{"imports":{"preact/hooks":"/hooks.js"}}</script>
        <body style="font:18px system-ui;padding:3rem">
        <h1>Dictation key test</h1><p id="listening" role="status">Not listening</p>
        <p><textarea id="draft" aria-label="Draft" spellcheck="false">Example draft</textarea></p>
        <p><button id="open-pip">Open PiP</button> <button id="settings">Dictation settings</button></p>
        <textarea id="pip" aria-label="PiP draft" spellcheck="false" hidden></textarea>
        ${windows ? "" : '<p id="native-escape">Press Space in the PiP draft to start native capture.</p>'}
        <p id="focus-status">No draft focused</p>
        <script type="module" src="/test.js"></script></body>`,
    ],
    "/test.js": ["text/javascript", script],
    "/voice.js": ["text/javascript", voice],
    "/hooks.js": [
        "text/javascript",
        `export const useEffect = (run) => run(), useRef = (current) => ({ current }),
        useState = (value) => [value, () => {}];`,
    ],
    "/store.js": [
        "text/javascript",
        `const listeners = [];
        export const notify = () => {};
        export const store = { state: { me: { id: 'fixture' }, conversationId: 1, pipOpen: false },
            subscribe: (fn) => listeners.push(fn) };
        export function showPip() { store.state.pipOpen = true; listeners.forEach((fn) => fn(store.state)); }`,
    ],
    "/ui.js": ["text/javascript", "export const html = () => null, Icon = () => null;"],
    "/api/pocket/info": ["application/json", JSON.stringify({ name: "pi-pocket", bridge: 1 })],
};
const host = createServer(({ method, url }, reply) => {
    if (
        method === "POST" &&
        /^\/trace\/native-start\?stage=(keydown|posted|rejected)&ms=\d{1,8}&activation=[01]&focused=[01]&trusted=[01]$/.test(
            url,
        )
    ) {
        console.log(`dictation keys fixture at ${Date.now()}: ${url}`);
        reply.writeHead(204).end();
    } else if (
        method === "POST" &&
        /^\/signal\/(ready|ordinary-chord|hold|release|toggle|(Draft|PiP)-(start|stop|abort)|native-(start|abort|error))$/.test(
            url,
        )
    ) {
        events.push(url.slice(8));
        reply.writeHead(204).end();
    } else if (Object.hasOwn(routes, url)) {
        const [type, body] = routes[url];

        reply.writeHead(200, { "Content-Type": type }).end(body);
    } else {
        reply.writeHead(404).end();
    }
});
let app;
let lastWindow = page;

const gui = (op, title, ...args) => {
    lastWindow = title;

    return exec(input, [String(app), op, title, ...args.map(String)], {
        timeout: 30_000,
        windowsHide: true,
    }).then((result) => {
        if (
            !windows &&
            ["dictation-keys", "dictation-space"].includes(op) &&
            result.stdout.trim()
        ) {
            console.log(result.stdout.trim());
        }

        return result;
    });
};

const click = (title, button) => gui(windows ? "press" : "press-button", title, button);
const shown = (title, text) => gui("expect-text", title, text);
const chord = (title, duration, ...codes) =>
    gui("dictation-keys", title, duration, codes.join(","));
const tap = (...codes) => chord(page, 35, ...codes);

const learn = async () => {
    await gui(windows ? "press" : "click-button", settings, "Learn key…");
    await shown(settings, "Cancel learning");
};

const edit = () => click(page, "Dictation settings");
const back = () => click(settings, "Back to Pi Pocket");

async function focus(target = "Draft") {
    await gui("focus-field", page, target);

    if (!windows) {
        // The Accessibility focus request can finish before WebKit gives the field DOM focus.
        await shown(page, `${target} focused`);
    }
}

async function until(description, predicate) {
    const end = performance.now() + 20_000;

    while (performance.now() < end) {
        if (await predicate()) {
            return;
        }

        await sleep(75);
    }

    throw new Error(`Timed out: ${description}`);
}

function running(pid) {
    try {
        process.kill(pid, 0);

        return true;
    } catch (error) {
        if (error.code !== "ESRCH") {
            throw error;
        }

        return false;
    }
}

async function start() {
    const ready = events.filter((name) => name === "ready").length;

    if (windows) {
        const { stdout } = await exec(input, ["launch", exe], { env, timeout: 15_000 });

        app = Number(stdout.trim());
        assert(Number.isSafeInteger(app) && app > 0);
    } else {
        const child = spawn(exe, { env, stdio: ["ignore", "ignore", "inherit"] });

        app = await new Promise((resolve, reject) => {
            child.once("spawn", () => resolve(child.pid));
            child.once("error", reject);
        });
    }

    await until(
        "the installed bridge attached to the fixture",
        () => events.filter((name) => name === "ready").length > ready,
    );
}

async function stop() {
    await exec(exe, ["--quit"], { env, timeout: 15_000 });
    await until("the fixture app quit", () => !running(app));
    app = undefined;
}

async function expect(description, operation, ...expected) {
    const offset = events.length;

    await operation();
    await until(description, () => events.length - offset >= expected.length).catch(() => {
        assert.deepEqual(events.slice(offset), expected, description);
    });
    await sleep(200);
    assert.deepEqual(events.slice(offset), expected, description);
}

async function chooseNextMode(label, value) {
    if (windows) {
        await gui("focus-choice", settings, "Key behavior");
        await gui("chooseNext", settings);
    } else {
        await gui("choose-option", settings, "Key behavior", label);
    }

    await until(`${label} was saved`, async () => (await prefs()).keyMode === value);
}

async function screenshot(title, name) {
    const path = join(out, `dictation-keys-${name}.png`);

    await gui("shot", title, path);
    assert((await stat(path)).size > 4000);
}

async function layout(title, id) {
    const { stdout } = await gui("dictation-layout", title, id);

    console.log(stdout.trim());
}

async function learnedKey(key, name, ...codes) {
    await learn();
    await chord(settings, 35, ...codes);
    await shown(settings, `Dictation key: ${name}`);
    assert.equal((await prefs()).key, key);
}

async function keyboardMenu(name, label, ...codes) {
    // WebView2 opens a native menu, which is not necessarily observable as a DOM event.
    // The keyboard menu selects the first row (Desktop Settings). Activate it without a click.
    await expect(`${name} opens the menu and does not dictate`, () => tap(...codes));
    await screenshot(page, name);
    await tap(keys.enter);
    await shown(settings, `Dictation key: ${label}`);
    await back();
    await focus();
}

async function windowsSingles() {
    const us = "00000409";
    const german = "00000407";

    await layout(settings, us);

    for (const [vk, key, name, other] of [
        [keys.f9, "F9", "F9"],
        [keys.right, "ControlRight", "Right Ctrl", keys.left],
        [keys.otherAlt, "AltRight", "Right Alt", keys.alt],
        [keys.menu, "ContextMenu", "Menu (Apps)"],
    ]) {
        await learnedKey(key, name, vk);
        await back();
        await focus();

        if (other) {
            await expect(`the left side is not ${name}`, () => tap(other));
        }

        if (key === "F9") {
            await keyboardMenu("unbound-apps-menu", name, keys.menu);
        }

        if (key === "ContextMenu") {
            await keyboardMenu("shift-f10-menu", name, keys.shift, keys.f10);
        }

        await expect(`${name} starts from the saved key`, () => tap(vk), "Draft-start", "toggle");
        await expect(`${name} stops from the saved key`, () => tap(vk), "Draft-stop", "toggle");

        if (key === "ContextMenu") {
            await expect(
                "Menu repeats do not interrupt a hold; key-up stops it",
                () => gui("dictation-keys", page, 700, vk, "repeat"),
                "Draft-start",
                "hold",
                "Draft-stop",
                "release",
            );
        }

        if (key === "AltRight") {
            // Keep the US binding saved while changing layout. The same scan must type @, not dictate.
            await layout(page, german);
            await focus();
            const { stdout: before } = await gui("read-field", page, "Draft");

            await expect("AltGr alone does not trigger the saved US key", () => tap(vk));
            await expect("AltGr hold does not trigger the saved US key", () =>
                chord(page, 700, vk),
            );
            await expect("AltGr+Q does not dictate", () => tap(vk, keys.q));
            const { stdout: after } = await gui("read-field", page, "Draft");

            assert.equal(after.replace("@", ""), before);
            assert(after.includes("@"), "the genuine AltGr chord typed its character");
        }

        await edit();
        await shown(settings, `Dictation key: ${name}`);

        if (key === "AltRight") {
            await layout(settings, german);
            const previous = await saved();

            await learn();
            await chord(settings, 35, vk);
            await shown(
                settings,
                "This keyboard layout uses AltGr to type. Choose a different key.",
            );
            assert.equal(await saved(), previous);

            await learn();
            // The physical key left of 1 is a dead circumflex key on the German layout.
            await chord(settings, 35, "scan:41");
            await shown(settings, "A key used for composing text cannot be the dictation key.");
            assert.equal(await saved(), previous);
            await layout(settings, us);
        }

        console.log(`Installed Windows Settings saved, restored and used ${name}.`);
    }

    const previous = await saved();

    await learn();
    await click(settings, "Cancel learning");
    await shown(settings, "Dictation key: Menu (Apps)");
    assert.equal(await saved(), previous);

    await learn();
    await chord(settings, 35, keys.left, keys.menu);
    await shown(settings, "Use the Menu (Apps) key without modifiers.");
    assert.equal(await saved(), previous);
    await back();
    await focus();
    await expect(
        "Cancel leaves the Menu key active",
        () => tap(keys.menu),
        "Draft-start",
        "toggle",
    );
    await expect("Menu stops after Cancel", () => tap(keys.menu), "Draft-stop", "toggle");
    await edit();
}

try {
    await mkdir(out, { recursive: true });

    if (!windows) {
        // The installed speech smoke already fetched these pinned files. Use the same PCM fixture, not the microphone.
        const cache = join(profile, "speech-models-v1");

        await mkdir(cache);
        await cp(speechCache, join(cache, "whisper-tiny"), { recursive: true });
    }

    await new Promise((ready) => host.listen(0, "127.0.0.1", ready));
    await writeFile(
        settingsFile,
        JSON.stringify({
            schemaVersion: 1,
            windowPreferencesVersion: 2,
            preferences: {
                home: { mode: "remote", remoteAddress: `http://127.0.0.1:${host.address().port}/` },
                dictation: {
                    key: "default",
                    keyMode: "both",
                    ...(windows ? {} : { model: "whisper-tiny" }),
                },
            },
        }),
    );

    await start();
    await focus();
    await expect("the other side is not the default binding", () => tap(otherCode));
    await expect(
        "the default modifier does not take an ordinary chord",
        () => tap(defaultCode, keys.c),
        "ordinary-chord",
    );
    await expect("tap starts dictation", () => tap(defaultCode), "Draft-start", "toggle");

    if (windows) {
        await expect("Esc cancels the focused composer", () => tap(keys.esc), "Draft-abort");
    } else {
        await expect("tap stops dictation", () => tap(defaultCode), "Draft-stop", "toggle");
    }

    await edit();
    await shown(settings, `Dictation key: Default (${windows ? "Right Ctrl" : "Right Option"})`);

    if (windows) {
        await windowsSingles();
    }

    await learn();
    await chord(settings, 35, keys.right, keys.shift, keys.f9);
    await until(
        "the exact sided combination was saved",
        async () => (await prefs()).key === combination,
    );
    await shown(settings, `Dictation key: ${label}`);
    await screenshot(settings, "learned");
    const learned = await saved();

    await learn();
    await chord(settings, 35, keys.alt, keys.v);
    await shown(settings, "Pi Pocket already uses Alt+V for dictation. Choose a different key.");
    assert.equal(await saved(), learned, "a conflicting shortcut leaves the old file intact");
    await screenshot(settings, "conflict");
    await learn();
    await chord(settings, 35, keys.esc);
    await shown(settings, "Learn key…");
    assert.equal(await saved(), learned, "Esc leaves the old file intact");
    await expect("the binding does not start dictation in Settings", () =>
        chord(settings, 35, keys.right, keys.shift, keys.f9),
    );

    await stop();
    await start();
    await focus();
    await expect("the left Ctrl does not match a learned right Ctrl", () =>
        tap(keys.left, keys.shift, keys.f9),
    );

    if (!windows) {
        // The unbound chord goes to macOS. Restore the composer focus before testing the bound chord.
        await focus();
    }

    const combo = [keys.right, keys.shift, keys.f9];

    await expect(
        "the installed app uses the learned key after relaunch",
        () => tap(...combo),
        "Draft-start",
        "toggle",
    );
    await expect("a second tap stops", () => tap(...combo), "Draft-stop", "toggle");
    await expect(
        "both mode supports hold and release",
        () => chord(page, 700, ...combo),
        "Draft-start",
        "hold",
        "Draft-stop",
        "release",
    );

    await click(page, "Open PiP");
    await focus();
    await expect("the main draft does not take PiP's key", () => tap(...combo));
    await focus("PiP draft");
    await expect(
        "the learned key starts PiP when it is open and focused",
        () => tap(...combo),
        "PiP-start",
        "toggle",
    );
    await shown(page, "PiP listening");
    await screenshot(page, "pip");
    await expect("the learned key also stops PiP", () => tap(...combo), "PiP-stop", "toggle");

    await edit();
    await chooseNextMode("Hold", "hold");
    await back();
    await focus("PiP draft");
    await expect("Hold mode ignores short taps", () => tap(...combo));
    await expect(
        "Hold mode starts and releases",
        () => chord(page, 700, ...combo),
        "PiP-start",
        "hold",
        "PiP-stop",
        "release",
    );
    await edit();
    await chooseNextMode("Tap", "tap");
    await back();
    await focus("PiP draft");
    await expect(
        "Tap mode toggles on release even after a long press",
        () => chord(page, 700, ...combo),
        "PiP-start",
        "toggle",
    );
    await expect("Tap mode stops on the next tap", () => tap(...combo), "PiP-stop", "toggle");

    await edit();
    await click(settings, "None");
    await shown(settings, "Dictation key: None");
    await back();
    await focus("PiP draft");
    await expect("None disables the learned key", () => tap(...combo));
    await expect("None also disables the default", () => tap(defaultCode));
    await edit();
    await click(settings, "Default");
    await until("Default was restored", async () => (await prefs()).key === "default");
    await back();
    await focus("PiP draft");
    await expect(
        "Default restores the correct side",
        () => tap(defaultCode),
        "PiP-start",
        "toggle",
    );

    if (windows) {
        await expect("Esc cancels after restoring Default", () => tap(keys.esc), "PiP-abort");
    } else {
        await expect(
            "tap stops after restoring Default",
            () => tap(defaultCode),
            "PiP-stop",
            "toggle",
        );
        await expect(
            "the installed capture bridge starts in PiP",
            () => gui("dictation-space", page, "PiP draft"),
            "native-start",
        );
        await expect(
            "Esc aborts the installed capture bridge",
            () => tap(keys.esc),
            "native-abort",
        );
    }

    console.log(
        `Installed dictation keys passed (${process.platform}, ${process.arch}): learning, conflict, relaunch, sides, scope, Hold/Tap/Both, Escape and PiP.`,
    );
} catch (error) {
    if (app && running(app)) {
        await screenshot(lastWindow, "failure").catch(() => {});
    }

    throw error;
} finally {
    if (app && running(app)) {
        await stop().catch(() => process.kill(app));
    }

    if (host.listening) {
        await new Promise((closed) => host.close(closed));
    }

    await rm(profile, { force: true, recursive: true }).catch(() => {});
}
