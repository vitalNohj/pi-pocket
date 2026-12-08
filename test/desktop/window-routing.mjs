// Use real links, native input and the system browser with the installed app and a disposable profile.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { mkdtemp, mkdir, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { fixture } from "./fixture.mjs";

const windows = process.platform === "win32";
const [exe, input, out] = process.argv.slice(2).map((arg) => resolve(arg));
const exec = promisify(execFile);
const state = await mkdtemp(join(tmpdir(), "pocket-window-routing-"));
const env = { ...process.env, PI_POCKET_DESKTOP_STATE: state, PI_POCKET_DIR: join(state, "data") };
const appTitle = "Pi Pocket";
const settingsTitle = "Desktop Settings — Pi Pocket";
const prefix = "/pocket";
const list = "Routing fixture · session list";
const first = "Routing fixture · session four";
const second = "Routing fixture · session seventeen";
const report = "Routing fixture · server page";
const longHistoryEntries = 5;
const routes = new Map([
    [prefix, list],
    [`${prefix}/`, list],
    [`${prefix}/s/4`, first],
    [`${prefix}/s/17`, second],
    ["/s/4", "Routing fixture · outside base path"],
    [`${prefix}/report`, report],
    ["/outside", "Routing fixture · external site"],
]);
const events = [];
const windowStates = [];
let nextDocument = 0;
let pid;
let external;

function route(req, res) {
    const url = new URL(req.url, "http://fixture.invalid");

    if (url.pathname === "/fixture-view") {
        events.push(Object.fromEntries(url.searchParams));
        res.writeHead(204).end();

        return true;
    }

    const title = routes.get(url.pathname);

    if (!title) {
        return false;
    }

    const document = ++nextDocument;
    const cookie = (req.headers.cookie ?? "").includes("routing=fixture");
    // Give each native click room to land even if the loading strip disappears during input.
    const links = `
        <nav>
            <a href="${prefix}/s/4">Session four link</a>
            <a href="${prefix}/s/17">Session seventeen link</a>
            <a href="${prefix}/report" target="_blank" rel="noopener">Server report link</a>
            <a href="/s/4" target="_blank" rel="noopener">Outside base path link</a>
            ${external ? `<a href="${external.address}">External site link</a>` : ""}
        </nav>
    `;

    if (title === list) {
        res.setHeader("Set-Cookie", "routing=fixture; Path=/pocket; HttpOnly; SameSite=Lax");
    }

    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" })
        .end(`<!doctype html><title>Window routing fixture</title>
        <style>
            body { background:#eef3ff; color:#18263b; font:20px system-ui; padding:55px; }
            nav { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr));
                gap:12px; max-width:660px; margin-block:20px; }
            a { display:flex; align-items:center; min-height:68px; padding-inline:16px;
                background:white; border-radius:6px; }
            button { font:inherit; }
        </style>
        <h1>${title}</h1>
        ${title === first || title === list ? links : ""}
        <button>Measure view</button>
        ${windows && title === first ? '<button id="long-history">Populate long history</button>' : ""}
        <script>
            function measure(kind, detail = {}) {
                const embedded = Boolean(window.chrome?.webview || window.webkit?.messageHandlers?.pocket);
                const data = new URLSearchParams({kind, title: ${JSON.stringify(title)},
                    document: ${document}, view: embedded ? 'app' : 'browser', cookie: ${cookie},
                    history: history.length, width: innerWidth, height: innerHeight, ...detail});
                fetch('/fixture-view?' + data, {keepalive: kind === 'link'});
            }
            addEventListener('pageshow', () => measure('show'));
            addEventListener('resize', () => measure('resize'));
            document.querySelector('button').onclick = () => measure('measure');
            document.getElementById('long-history')?.addEventListener('click', () => {
                const before = history.length;
                let urlChars = 0;
                for (let index = 0; index < ${longHistoryEntries}; index++) {
                    // Fragments enlarge the browser snapshot without making more HTTP requests.
                    history.pushState(history.state, '', '#' + index + '-' + 'x'.repeat(16 * 1024));
                    urlChars += location.href.length;
                }
                measure('long-history', {added: history.length - before, urlChars});
            });
            document.querySelector('nav')?.addEventListener('click', event => {
                const link = event.target.closest('a');
                if (link && event.isTrusted) measure('link', {label: link.textContent,
                    command: event.metaKey, control: event.ctrlKey, shift: event.shiftKey});
            });
        </script>`);

    return true;
}

external = await fixture({ prefix: "/outside", route });
const remote = await fixture({ prefix, route });

async function until(description, condition, ms = 25_000) {
    const end = Date.now() + ms;

    while (Date.now() < end) {
        const result = await condition();

        if (result) {
            return result;
        }

        await delay(200);
    }

    throw new Error(`Timed out: ${description}`);
}

function gui(operation, title, ...args) {
    return exec(input, [String(pid), operation, title, ...args], {
        timeout: 30_000,
        windowsHide: true,
    });
}

async function logWindowState(operation, label) {
    const { stdout } = await gui(operation, appTitle, label);
    const state = stdout.trim();

    windowStates.push(state);
    console.log(state);
}

const front = (label, title = appTitle) => gui("front-text", title, label);
const press = (label, title = appTitle) => gui(windows ? "press" : "front-press", title, label);
const count = async (title = appTitle) => Number((await gui("count", title)).stdout.trim());
const windowsShown = (total, title = appTitle) =>
    until(`${total} visible ${title} windows`, async () => (await count(title)) === total);
const shown = (title, view = "app", after = 0) =>
    until(`${title} loaded in ${view}`, () =>
        events.slice(after).find((e) => e.kind === "show" && e.title === title && e.view === view),
    );

async function shot(name, title = appTitle, fullScreenContent) {
    const path = join(out, `${name}.png`);

    if (!windows && fullScreenContent) {
        await gui("shot-full-screen", title, fullScreenContent, path);
    } else {
        await gui("shot", title, path);
    }

    assert((await stat(path)).size > 4000, `${name} contains an installed-app screenshot`);
}

async function measure(title) {
    const start = events.length;

    await press("Measure view");

    return until(`${title} reported its viewport and history`, () =>
        events.slice(start).find((event) => event.kind === "measure" && event.title === title),
    );
}

async function start(links) {
    await writeFile(
        join(state, "desktop.json"),
        JSON.stringify({
            schemaVersion: 1,
            windowPreferencesVersion: 1,
            preferences: {
                home: { mode: "remote", remoteAddress: remote.address, healthInterval: 0 },
                window: { links, titleBar: "system", showMenuBar: true },
            },
        }),
    );

    if (windows) {
        const { stdout } = await exec(input, ["launch", exe], { env, timeout: 15_000 });

        return Number(stdout.trim());
    }

    const child = spawn(exe, { env, stdio: "ignore" });

    await new Promise((done, reject) => {
        child.once("spawn", done);
        child.once("error", reject);
    });

    return child.pid;
}

async function quit() {
    await exec(exe, ["--quit"], { env, timeout: 15_000 });
    await until("the fixture app quit", () => {
        try {
            process.kill(pid, 0);

            return false;
        } catch (error) {
            if (error.code !== "ESRCH") {
                throw error;
            }

            return true;
        }
    });
    pid = undefined;
}

async function settingsHistory() {
    const anchor = await measure(first);

    await gui("settings", appTitle);
    await press("Window", settingsTitle);
    await front("How the app opens, closes, and handles links.", settingsTitle);
    await gui(
        windows ? "mouse-back" : "back",
        settingsTitle,
        "How the app opens, closes, and handles links.",
    );
    await front(first);
    await windowsShown(0, settingsTitle);
    const restored = await measure(first);

    assert.equal(restored.document, anchor.document, "Back did not load the server page again");
    assert.equal(restored.history, anchor.history, "Settings did not change the web history");

    await gui(windows ? "mouse-back" : "back", appTitle, first);
    await front(list);
    await gui(windows ? "mouse-forward" : "forward", appTitle, list);
    await front(first);
    await gui(windows ? "mouse-forward" : "forward", appTitle, first);
    await front("How the app opens, closes, and handles links.", settingsTitle);
    await shot("settings-forward-kept-section", settingsTitle);
    await gui("back", settingsTitle);
    await front(first);
    await windowsShown(0, settingsTitle);

    // Clicking the same URL after Back creates a new history entry, not the old anchor.
    await gui("back", appTitle);
    await front(list);
    await press("Session four link");
    await front(first);
    await gui("forward", appTitle);
    await delay(700);
    await front(first);
    assert.equal(
        await count(settingsTitle),
        0,
        "a new entry at the same URL did not inherit Settings",
    );
}

async function longSettingsHistory() {
    const start = events.length;

    await press("Populate long history");
    const seeded = await until("the page populated large browser history", () =>
        events.slice(start).find((event) => event.kind === "long-history" && event.title === first),
    );

    assert.equal(Number(seeded.added), longHistoryEntries);
    assert(
        Number(seeded.urlChars) > 65_536,
        "browser history exceeded the controller packet limit",
    );

    await gui("settings", appTitle);
    await press("Window", settingsTitle);
    await front("How the app opens, closes, and handles links.", settingsTitle);
    await gui("back", settingsTitle);
    await front(first);
    await gui("forward", appTitle);
    await front("How the app opens, closes, and handles links.", settingsTitle);
    await gui("back", settingsTitle);
    await front(first);
    await windowsShown(0, settingsTitle);
    console.log(
        "Settings Forward restored the Window section with more than 65,536 URL characters in history.",
    );
}

async function modifiedSession(links) {
    const after = events.length;

    await gui(
        "modified",
        appTitle,
        "Session seventeen link",
        links === "app" ? "shift" : "primary",
    );
    const view = await shown(second, "app", after);

    assert.equal(view.cookie, "true", "the extra session has the same sign-in cookie");
    await front(second);
    await windowsShown(2);
    assert(
        !events.slice(after).some((event) => event.title === second && event.view === "browser"),
    );
    await shot(`${links}-modified-session`);

    if (links === "app") {
        const baseline = await measure(second);
        const reloadAt = events.length;

        await gui("reload", appTitle);
        const reloaded = await shown(second, "app", reloadAt);

        assert.notEqual(
            reloaded.document,
            baseline.document,
            "Reload requested the active session",
        );
        assert(
            !events.slice(reloadAt).some((event) => event.kind === "show" && event.title === first),
            "Reload did not load the original session again",
        );
        await front(second);
        await gui("zoom-out", appTitle);
        const zoomed = await measure(second);

        assert(Number(zoomed.width) > Number(baseline.width), "Zoom changed the active extra view");
        const fullScreenAt = events.length;

        await gui("full-screen", appTitle);
        let enlarged = await until("Full Screen enlarged the active extra view", () =>
            events
                .slice(fullScreenAt)
                .find(
                    (event) =>
                        event.kind === "resize" &&
                        event.title === second &&
                        Number(event.height) > Number(zoomed.height),
                ),
        );

        if (!windows) {
            await logWindowState("wait-full-screen", second);
            const settled = await measure(second);

            assert(
                Number(settled.height) > Number(zoomed.height),
                "the active view stayed enlarged",
            );
            // The first resize can be an intermediate size that the view returns to after leaving Full Screen.
            enlarged = settled;
        }

        await shot("app-active-full-screen", appTitle, second);
        const restoreAt = events.length;

        await gui("full-screen", appTitle);
        await until("the active extra view left Full Screen", () =>
            events
                .slice(restoreAt)
                .find(
                    (event) =>
                        event.kind === "resize" &&
                        event.title === second &&
                        Number(event.height) < Number(enlarged.height),
                ),
        );

        if (windows) {
            await front(second);
        }
    }

    if (!windows && links === "app") {
        await logWindowState("close-after-full-screen", second);
    } else {
        await gui("close", appTitle);
    }

    await windowsShown(1);
    await front(first);
}

async function openFirstSession(links) {
    const initial = events.length;

    pid = await start(links);
    assert(Number.isSafeInteger(pid) && pid > 0);
    await shown(list, "app", initial);
    await front(list);
    await press("Session four link");
    await front(first);
    assert.equal(await count(), 1, "a plain session link stayed in its own view");
}

try {
    await mkdir(out, { recursive: true });

    for (const links of ["app", "browser"]) {
        await openFirstSession(links);

        if (links === "app") {
            await settingsHistory();

            if (windows) {
                await longSettingsHistory();
            }
        }

        await modifiedSession(links);

        // New Window is an app action, not a page pop-out, even in System browser mode.
        await gui("new-window", appTitle);
        await windowsShown(2);
        await front(list);
        await gui("close", appTitle);
        await windowsShown(1);
        await front(first);

        const atReport = events.length;

        await press("Server report link");
        await shown(report, links, atReport);

        if (links === "app") {
            await windowsShown(2);
            await front(report);
            await shot("app-server-page");
            await gui("close", appTitle);
            await windowsShown(1);
            const atExternal = events.length;

            await press("External site link");
            await shown("Routing fixture · external site", "browser", atExternal);
        }

        assert.equal(await count(), 1, "external routing did not create a native window");
        await quit();
        console.log(`Installed link routing and window actions passed in ${links} mode.`);
    }

    // Each browser launch gets its own app run. Do not steal focus from the system browser.
    await openFirstSession("browser");
    const atLookalike = events.length;

    await press("Outside base path link");
    await shown("Routing fixture · outside base path", "browser", atLookalike);
    assert.equal(await count(), 1, "a session-shaped link outside the base path stayed external");
    await quit();
} catch (error) {
    if (pid) {
        const title = (await count(settingsTitle).catch(() => 0)) ? settingsTitle : appTitle;

        await shot("routing-failure", title).catch(() => {});
    }

    const recent = events.slice(-20);

    // The matrix can still be queued on another architecture while this job's artifact is ready.
    await writeFile(
        join(out, "routing-failure.txt"),
        `${error.stack ?? error}\n${windowStates.join("\n")}\n${JSON.stringify(recent, null, 2)}\n`,
    ).catch(() => {});
    console.error("Fixture view events:", recent);

    throw error;
} finally {
    try {
        if (pid) {
            await quit();
        }
    } finally {
        await Promise.all([external.close(), remote.close()]);
    }
}
