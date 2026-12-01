// Run the installed native app with a disposable, verified loopback page and profile.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const windows = process.platform === "win32";
const [exe, driver, evidence] = process.argv.slice(2).map((arg) => resolve(arg));
const state = await mkdtemp(join(tmpdir(), "pocket-theme-menus-"));
const preferences = join(state, "desktop.json");
const cache = join(state, "window-themes.json");
const env = { ...process.env, PI_POCKET_DESKTOP_STATE: state, PI_POCKET_DIR: join(state, "data") };
const exec = promisify(execFile);
const options = { env, timeout: 30_000, windowsHide: true };
const settings = "Desktop Settings — Pi Pocket";
const page = "Pi Pocket";
const paste = "native theme menu paste worked";
const palettes = {
    Light: {
        background: "#ebdfcf",
        panel: "#fff4e6",
        text: "#2b2139",
        accent: "#723d13",
        dark: false,
    },
    Dark: {
        background: "#27153f",
        panel: "#39244d",
        text: "#fff4e6",
        accent: "#ffc47f",
        dark: true,
    },
    "High contrast": {
        background: "#000000",
        panel: "#14102f",
        text: "#ffffff",
        accent: "#ffff00",
        dark: true,
    },
};
let app;
let online = true;
let pages = 0;
let pasted = false;
const server = createServer((request, response) => {
    if (!online) {
        response.writeHead(503).end();
    } else if (request.url === "/api/pocket/info") {
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ name: "pi-pocket", bridge: 1 }));
    } else if (request.url === "/pasted") {
        pasted = true;
        response.writeHead(204).end();
    } else if (request.url === "/untrusted-frame") {
        response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        response.end('<textarea aria-label="Untrusted framed composer">Frame draft</textarea>');
    } else if (request.url === "/") {
        pages++;
        response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        response.end(`<!doctype html>
            <title>Pi Pocket theme fixture</title>
            <style>
                body {margin:0; background:var(--desk);color:var(--text);font:18px system-ui}
                header {height:60px; display:grid; place-items:center; background:var(--panel); -webkit-user-select:none; user-select:none}
                main {padding:20px 40px}
                button {font:inherit; padding:8px 12px}
                textarea {display:block; margin-top:20px; width:370px; height:35px; font:inherit; text-align:center}
                iframe {display:block; margin-top:12px; width:370px; height:72px; background:white}
            </style>
            <header>Theme fixture drag area</header>
            <main>
                <h1>Pi Pocket theme fixture</h1>
                <p>Ordinary page text</p>
                ${Object.keys(palettes)
                    .map((name) => `<button>${name}</button>`)
                    .join(" ")}
                <textarea aria-label="Theme fixture composer" spellcheck="true">mispell</textarea>
                ${windows ? '<iframe src="/untrusted-frame" sandbox title="Untrusted editor"></iframe>' : ""}
            </main>
            <script>
                const palettes = ${JSON.stringify(palettes)};
                function theme(name) {
                    const {background, panel, text, accent, dark} = palettes[name];
                    const style = document.documentElement.style;
                    for (const [key, value] of Object.entries({'--desk':background, '--panel':panel, '--text':text, '--accent':accent})) {
                        style.setProperty(key, value);
                    }
                    style.colorScheme = dark ? 'dark' : 'light';
                }
                theme('Light');
                const header = document.querySelector('header');
                for (const button of document.querySelectorAll('button')) {
                    button.onclick = () => theme(button.textContent);
                }
                document.querySelector('textarea').addEventListener('input', (event) => {
                    if (event.target.value.includes(${JSON.stringify(paste)})) fetch('/pasted', {method:'POST'});
                });
                window.addEventListener('load', () => {
                    window.__piPocketWindow?.ready((event) => header.contains(event.target));
                });
            </script>`);
    } else {
        response.writeHead(404).end();
    }
});

async function wait(description, check, timeout = 20_000) {
    const deadline = Date.now() + timeout;

    do {
        if (await check()) {
            return;
        }

        await sleep(250);
    } while (Date.now() < deadline);

    assert.fail(`The installed app did not ${description}.`);
}

async function start() {
    if (windows) {
        const { stdout } = await exec(driver, ["launch", exe], options);

        app = Number(stdout.trim());
        assert(Number.isSafeInteger(app) && app > 0);
    } else {
        const child = spawn(exe, { env, stdio: ["ignore", "ignore", "inherit"] });

        await new Promise((ok, fail) => child.once("spawn", ok).once("error", fail));
        app = child.pid;
    }
}

async function stop() {
    if (!app) {
        return;
    }

    await exec(exe, ["--quit"], options);
    await wait("quit", () => {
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

async function gui(command, title, ...args) {
    try {
        // The Mac context driver waits for the popup and then recognizes its commands.
        const timeout = !windows && command === "context" ? 50_000 : options.timeout;

        return await exec(driver, [String(app), command, title, ...args], { ...options, timeout });
    } catch (error) {
        console.error(`${command} ${title}: ${error.stderr || error.message}`);

        throw error;
    }
}

const photo = (name) => join(evidence, `${name}.png`);
const shot = (title, name) => gui("shot", title, photo(name));
const ocr = fileURLToPath(new URL("./windows-menu-ocr.ps1", import.meta.url));

async function context(target, command, name, clipboard, excludedCommand) {
    const proof = photo(name);
    const clip = clipboard ? [clipboard] : [];

    if (!windows) {
        const { stderr } = await gui(
            "context",
            page,
            target,
            command.replace(/…$/, ""),
            proof,
            ...clip,
        );

        process.stderr.write(stderr);

        return;
    }

    const menu = await gui("context", page, target, proof, ...clip);
    const [left, top, anchorX, anchorY] = menu.stdout.trim().split(/\s+/).map(Number);

    try {
        const { stdout } = await exec(
            "powershell.exe",
            [
                "-NoProfile",
                "-NonInteractive",
                "-File",
                ocr,
                proof,
                command,
                String(anchorX),
                String(anchorY),
                ...(excludedCommand ? [excludedCommand] : []),
            ],
            options,
        );
        const [x, y] = stdout.trim().split(/\s+/).map(Number);

        assert([left, top, x, y].every(Number.isInteger), "Expected a native menu row");
        await exec(driver, ["screen-click", String(left + x), String(top + y)], options);
    } catch (error) {
        await exec(driver, ["escape"], options).catch(() => {});

        throw error;
    }
}

const loadCache = () =>
    readFile(cache, "utf8")
        .then(JSON.parse)
        .catch(() => ({}));
const saved = async () => JSON.parse(await readFile(preferences, "utf8"));

async function expectPalette(name) {
    const expected = palettes[name];

    await wait(`remember the ${name} palette`, async () => {
        const last = (await loadCache()).entries?.at(-1)?.[1];

        return last && Object.entries(expected).every(([key, color]) => last[key] === color);
    });
}

async function expectDarkSettings(name) {
    await shot(settings, name);
    // The empty left gutter in the shipped sidebar has no text or controls at this point.
    const { stdout } = await exec(driver, ["image-color", photo(name), "12", "150"], options);
    const rgb = stdout.trim().split(/\s+/).map(Number);

    assert(
        rgb.length === 3 && rgb.every((value) => value < 85),
        `Expected dark Settings; sampled ${rgb}`,
    );
}

const sections = [
    "Home",
    "Runner",
    "Updates",
    "Dictation",
    "Window",
    "Appearance",
    "Notifications",
    "Server",
];

// Every Desktop Settings section in the remembered light or dark palette, for the visual review.
async function gallery(mode) {
    await gui("settings", page);
    await gui("find", settings);

    for (const section of sections) {
        await gui(windows ? "press" : "click-button", settings, section);
        await sleep(400);
        await shot(settings, `settings-${mode}-${section.toLowerCase()}`);
    }

    await gui("press", settings, "Home");
    await gui("press", settings, "Back to Pi Pocket");
}

try {
    await mkdir(evidence, { recursive: true });
    await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
    const address = `http://127.0.0.1:${server.address().port}`;

    await writeFile(
        preferences,
        JSON.stringify({
            schemaVersion: 1,
            windowPreferencesVersion: 2,
            preferences: {
                home: { mode: "remote", remoteAddress: address, healthInterval: 0 },
                appearance: { trayStyle: "pocket" },
            },
        }),
    );
    await start();
    await expectPalette("Light");
    await shot(page, "theme-light");
    await gallery("light");
    // Back restores and focuses a page that was minimized while Settings was open. (A minimized
    // page keeps a "Pi Pocket" taskbar button, which the tray driver would find before the icon.)
    await gui("settings", page);
    await gui("expect-text", settings, "Connected · Another server");
    await gui("minimize", page);
    await shot(settings, "back-minimized-page");
    await gui("press", settings, "Back to Pi Pocket");
    await gui("expect-front", page);
    await shot(page, "back-minimized-restored");
    await gui("press", page, "Dark");
    await expectPalette("Dark");
    await shot(page, "theme-dark");
    await gallery("dark");
    await context("Theme fixture composer", "Paste", "composer-context", paste);
    await wait("paste from the native composer menu", () => pasted);

    if (windows) {
        await context("Theme fixture composer", "Desktop Settings…", "composer-settings-context");
        await gui("expect-text", settings, "Connected · Another server");
        await gui("press", settings, "Back to Pi Pocket");
        await context(
            "Untrusted framed composer",
            "Paste",
            "untrusted-frame-context",
            paste,
            "Desktop Settings…",
        );
    }

    await context(
        windows ? "Ordinary page text" : "Theme fixture drag area",
        "Desktop Settings…",
        "page-context",
    );
    await gui("expect-text", settings, "Connected · Another server");
    await expectDarkSettings("settings-from-context");
    await gui("press", settings, "Back to Pi Pocket");
    await gui("press", page, "High contrast");
    await expectPalette("High contrast");
    await shot(page, "theme-high-contrast");
    await stop();

    online = false;
    const loaded = pages;

    await start();
    await gui("expect-text", settings, "No server open");
    await expectDarkSettings("settings-restarted-offline");
    // With no page to return to, Back keeps Settings in front and says why.
    await gui("press", settings, "Back to Pi Pocket");
    await gui("expect-front", settings);
    await gui("expect-text", settings, "Start Pi Pocket or connect to a server first.");
    await shot(settings, "back-without-server");
    assert.equal(pages, loaded, "offline Settings used the cache without a page load");

    if (windows) {
        // Otherwise "Pi Pocket" also matches the Settings window's taskbar button.
        await gui("close-to-tray", settings);
        await gui("tray-shot", "Desktop Settings…", photo("tray-offline-pocket"));
        await gui("expect-text", settings, "No server open");
        await gui("press", settings, "Appearance");
        await gui("choose-tray-style", settings);
        await wait(
            "switch to the Windows tray style",
            async () => (await saved()).preferences.appearance.trayStyle === "system",
        );
        await gui("close-to-tray", settings);
        await gui("tray-shot", "Desktop Settings…", photo("tray-offline-windows"));
        await gui("expect-text", settings, "No server open");
    } else {
        await gui("tray-shot", "Desktop Settings…", photo("status-menu-offline"));
    }

    online = true;
    await gui("press", settings, "Home");
    await gui("press", settings, "Retry now");
    await expectPalette("Light");
    assert(pages > loaded, "the live theme replaced the cached palette after reconnect");
    await shot(page, "theme-reconnected");
    console.log(
        "Installed light, dark and high contrast themes; native page and composer menus; offline Settings, tray, and reconnection passed.",
    );
} finally {
    await stop().catch((error) => console.error(error.message));
    await new Promise((done) => server.close(done));
    await rm(state, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 });
}
