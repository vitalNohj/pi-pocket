import {
    addPerson,
    type App,
    cleanUp,
    lastText,
    loadTools,
    modelTexts,
    newSession,
    openApp,
    owner,
    root,
    say,
    scriptedModel,
    until,
    work,
} from "./helpers.ts";
import { clickNavigation } from "./navigation-click.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    utimesSync,
    writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { ConversationId } from "@earendil-works/pi-durable";
import { THIS_SERVER } from "../src/server/access.ts";
import { Browsers } from "../src/server/browser.ts";
import { BrowserError, Chromium } from "../src/server/browser/cdp.ts";
import { findBrowser } from "../src/server/browser/discovery.ts";
import type { BrowserPage } from "../src/server/browser/page.ts";
import { VIEWPORTS } from "../src/server/browser/viewport.ts";
import { createHandler } from "../src/server/http.ts";

const chromium = findBrowser();
const real = {
    skip: chromium === undefined ? "no Chromium-based browser on this machine" : false,
} as const;
const viewportFixture = join(work, "viewport.html");

/** Script a few special requests; echo the rest. */
const route: FauxResponseStep = (request) => {
    const { role, text } = lastText(request as never);
    const browser = /^use the test browser: (.+)$/.exec(text);

    if (role === "user" && browser) {
        return fauxAssistantMessage([fauxToolCall("browser", JSON.parse(browser[1]!))], {
            stopReason: "toolUse",
        });
    }

    if (text === "stream-500") {
        return fauxAssistantMessage([
            fauxText(`StreamBegin. ${"Inspect the batch of records. ".repeat(3200)}`),
        ]);
    }

    if (text === "fail please") {
        return fauxAssistantMessage([], {
            stopReason: "error",
            errorMessage: "Scripted request failed.",
        });
    }

    if (text.startsWith("remember ")) {
        return fauxAssistantMessage(
            [fauxToolCall("memory", { action: "add", text: text.slice(9), scope: "project" })],
            { stopReason: "toolUse" },
        );
    }

    if (text.startsWith("relesson ")) {
        const [, id = "", ...rest] = text.split(" ");

        return fauxAssistantMessage(
            [fauxToolCall("memory", { action: "update", id, text: rest.join(" ") })],
            { stopReason: "toolUse" },
        );
    }

    if (text === "ask me") {
        const options = [
            { label: "Postgres", description: "One server" },
            { label: "SQLite", description: "A file" },
        ];
        const questions = [{ header: "Database", question: "Which database?", options }];

        return fauxAssistantMessage([fauxToolCall("ask", { questions })], {
            stopReason: "toolUse",
        });
    }

    return text === "risky please"
        ? fauxAssistantMessage([fauxToolCall("bash", { command: "true" })], {
              stopReason: "toolUse",
          })
        : fauxAssistantMessage([fauxText(`echo: ${text}`)]);
};

let app: App;
let server: Server;
/** The polls the server got (`GET /api/poll`). */
let polls = 0;
let browsers: Browsers;
let page: BrowserPage;
let base = "";
let first: ConversationId;

/** Run a script in the page and read back the JSON it returns. */
async function inPage<T>(script: string): Promise<T> {
    return JSON.parse(await page.evaluate(script)) as T;
}

/** Launch a separate Chromium profile and attach one tab over the DevTools pipe. */
async function separateTab(profile: string, scheme: "dark" | "light" = "dark") {
    const chrome = await Chromium.launch(chromium!, join(root, profile), []);
    const cdp = chrome.connection;
    const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
    const send = (method: string, params: Record<string, unknown> = {}) =>
        cdp.send(method, params, sessionId);

    const run = async (expression: string) => {
        const { result, exceptionDetails } = await send("Runtime.evaluate", {
            expression,
            returnByValue: true,
            awaitPromise: true,
        });

        assert.equal(exceptionDetails, undefined, JSON.stringify(exceptionDetails));

        return result.value;
    };

    const poll = async (expression: string) => {
        try {
            return await run(expression);
        } catch {
            return undefined;
        }
    };

    const emulate = (value: "dark" | "light") =>
        send("Emulation.setEmulatedMedia", {
            features: [{ name: "prefers-color-scheme", value }],
        });

    await send("Page.enable");
    await send("Runtime.enable");
    await emulate(scheme);

    return { chrome, cdp, sessionId, send, run, poll, emulate };
}

/** Sign a separate tab in and wait until the server's themes are listed. */
async function openTabApp(tab: Awaited<ReturnType<typeof separateTab>>, themeId: string) {
    await tab.send("Page.navigate", {
        url: `${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`,
    });
    await until(
        async () => {
            const state = await tab.poll(
                `JSON.stringify({
                href: location.href,
                ready: document.readyState,
                map: Boolean(document.querySelector('script[type="importmap"]')),
            })`,
            );

            if (state === undefined) {
                return false;
            }

            const page = JSON.parse(state);

            return page.href.startsWith(base) && page.ready !== "loading";
        },
        "the separate tab's app page",
        20_000,
    );
    await until(
        async () =>
            (await tab.poll(`(async () => {
                const { store } = await import("/store.js");

                return Boolean(
                    store.state.me &&
                    Array.isArray(store.state.themeList) &&
                    store.state.themeList.some((each) => each.id === ${JSON.stringify(themeId)}) &&
                    document.querySelector(".home-list .session-row")
                );
            })()`)) === true,
        `the app with ${themeId}`,
        20_000,
    );
}

type Where = {
    path: string;
    layers: number;
    sheet: string | null;
    section: string | null;
    files: boolean;
    file: string | null;
};

/** Where the app is: its address, how many layers its history entry stands for, and what is open (a menu's section too). */
const where = () =>
    inPage<Where>(`
        const { store } = await import("/store.js");

        return JSON.stringify({
            path: location.pathname,
            layers: history.state?.pocket?.layers ?? 0,
            sheet: store.state.sheet?.type ?? null,
            section: store.state.sheet?.section ?? null,
            files: document.querySelector(".files-tile:not(.leaving)") !== null,
            file: document.querySelector(".ft-view:not(.leaving) .ft-view-name")?.textContent ?? null,
        });
    `);

/** Wait until the app is where `expected` says, in the fields it names. */
async function reach(expected: Partial<Where>, what: string): Promise<void> {
    let last: Where | undefined;

    try {
        await until(async () => {
            last = await where();

            return Object.entries(expected).every(
                ([key, value]) => last![key as keyof Where] === value,
            );
        }, what);
    } catch {
        assert.fail(`${what}: the app is at ${JSON.stringify(last)}`);
    }
}

/** Back, as a phone's back gesture or button does it. */
const back = () => page.evaluate(`history.back()`);

const tap = async (selector: string) => {
    await until(
        async () =>
            (await inPage<boolean>(
                `return JSON.stringify(document.querySelector(${JSON.stringify(selector)}) !== null)`,
            )) === true,
        selector,
    );
    await page.evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
};

const row = (id: ConversationId) => `.home-list .session-row[data-id="${id}"] .session`;

/** Open the Files tile from the menu's tiles, where the top bar keeps it while it is closed. */
async function openFiles(): Promise<void> {
    await tap('.topbar [aria-label="Menu"]');
    await reach({ sheet: "menu" }, "the menu");
    await tap('.place[data-place="files"]');
}

/** The session list, freshly loaded at phone size with no panel open: each test starts from here. */
async function fresh(): Promise<void> {
    await page.setViewport(VIEWPORTS.mobile);
    await page.evaluate(`
        for (const key of Object.keys(sessionStorage)) {
            if (/^pocket\.(files|browser)/.test(key)) {
                sessionStorage.removeItem(key);
            }
        }
    `);
    await page.evaluate(`(await import("/store.js")).closeSheet()`);
    await until(async () => (await where()).layers === 0, "the layers closed", 10_000);
    await page.navigate(`${base}/`);
    await until(
        async () =>
            (await inPage<boolean>(
                `return JSON.stringify(document.querySelector(${JSON.stringify(row(first))}) !== null)`,
            )) === true,
        "the session list",
        20_000,
    );
}

/** Go to a session from inside the app, as a peek tile or a subagent's link does. */
const goTo = (id: ConversationId) =>
    page.evaluate(`(await import("/store.js")).navigate(${Number(id)})`);

before(async () => {
    if (chromium === undefined) {
        return;
    }

    writeFileSync(join(work, "README.md"), "# Hello\n\nA file to read.\n");
    const dataThemes = join(root, "data", "themes");

    mkdirSync(join(dataThemes, "duo"), { recursive: true });
    writeFileSync(
        join(dataThemes, "duo", "colors.toml"),
        'background = "#222233"\nforeground = "#e6e6ff"\n',
    );
    writeFileSync(
        join(dataThemes, "duo", "colors-light.toml"),
        'background = "#ddeeff"\nforeground = "#112233"\n',
    );
    mkdirSync(join(dataThemes, "tinted"), { recursive: true });
    writeFileSync(
        join(dataThemes, "tinted", "theme.json"),
        JSON.stringify({ themeApi: 1, name: "Tinted" }),
    );
    writeFileSync(join(dataThemes, "tinted", "theme.css"), ":root { --bg: #abcdef; }\n");
    mkdirSync(join(dataThemes, "empty"), { recursive: true });
    writeFileSync(
        join(dataThemes, "empty", "theme.json"),
        JSON.stringify({ themeApi: 1, name: "Empty" }),
    );
    writeFileSync(join(dataThemes, "empty", "theme.css"), ":root { --bg: ; }\n");
    mkdirSync(join(dataThemes, "slow"), { recursive: true });
    writeFileSync(
        join(dataThemes, "slow", "theme.json"),
        JSON.stringify({ themeApi: 1, name: "Slow" }),
    );
    writeFileSync(join(dataThemes, "slow", "theme.css"), ":root { --bg: #a1b2c3; }\n");
    mkdirSync(join(dataThemes, "slowb"), { recursive: true });
    writeFileSync(
        join(dataThemes, "slowb", "theme.json"),
        JSON.stringify({ themeApi: 1, name: "Slow B" }),
    );
    writeFileSync(join(dataThemes, "slowb", "theme.css"), ":root { --bg: #b2c3d4; }\n");
    mkdirSync(join(dataThemes, "paired-css"), { recursive: true });
    writeFileSync(
        join(dataThemes, "paired-css", "theme.json"),
        JSON.stringify({ themeApi: 1, name: "Paired CSS" }),
    );
    writeFileSync(
        join(dataThemes, "paired-css", "colors.toml"),
        'background = "#222233"\nforeground = "#e6e6ff"\n',
    );
    writeFileSync(
        join(dataThemes, "paired-css", "colors-light.toml"),
        'background = "#ddeeff"\nforeground = "#112233"\n',
    );
    writeFileSync(
        join(dataThemes, "paired-css", "theme.css"),
        [
            ':root[data-mode="dark"] { --bg: #123456; }',
            ':root[data-mode="light"] { --bg: #654321; }',
            "",
        ].join("\n"),
    );

    for (const id of ["duoa", "duob"]) {
        mkdirSync(join(dataThemes, id), { recursive: true });
        writeFileSync(
            join(dataThemes, id, "colors.toml"),
            'background = "#222233"\nforeground = "#e6e6ff"\n',
        );
        writeFileSync(
            join(dataThemes, id, "colors-light.toml"),
            'background = "#ddeeff"\nforeground = "#112233"\n',
        );
    }

    mkdirSync(join(dataThemes, "pairid"), { recursive: true });
    writeFileSync(
        join(dataThemes, "pairid", "theme.json"),
        JSON.stringify({ themeApi: 1, name: "Pair by id" }),
    );
    writeFileSync(
        join(dataThemes, "pairid", "theme.css"),
        ':root[data-colors="duoa"][data-mode="dark"] { --bg: #123456; }\n',
    );
    writeFileSync(
        viewportFixture,
        '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Viewport test</title><h1>Viewport test</h1>',
    );
    app = await openApp(scriptedModel(route));
    const handle = createHandler({
        app,
        listen: { host: "127.0.0.1", port: 0 },
        restart: () => {},
    });

    server = createServer((request, response) => {
        if (request.url?.startsWith("/api/poll?")) {
            polls++;
        }

        return handle(request, response);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    browsers = new Browsers({
        dataDir: mkdtempSync(join(root, "mobile-ui-")),
        load: async () => undefined,
        save: () => {},
    });
    first = await newSession(app);
    page = await browsers.open(1);
    await page.setViewport(VIEWPORTS.mobile);
    await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
    await until(
        async () =>
            (await inPage<boolean>(
                `return JSON.stringify(document.querySelector(${JSON.stringify(row(first))}) !== null)`,
            )) === true,
        "the session list",
        20_000,
    );
});

after(async () => {
    await browsers?.closeAll({ final: true });
    server?.closeAllConnections();
    server?.close();
    await app?.close();
    cleanUp();
});

const browserBar = ".browser:not(.leaving) .browser-bar";
const viewportModes = ["Fit", "Desktop", "Tablet", "Phone"] as const;

type ViewportMode = (typeof viewportModes)[number];
type Size = { width: number; height: number };

const browserButton = (name: string) => `${browserBar} button[aria-label="${name}"]`;
const stageSize = () =>
    inPage<Size>(`
        const stage = document.querySelector(".browser-stage");
        return JSON.stringify({ width: stage.clientWidth, height: stage.clientHeight });
    `);

const contentSize = async (id: ConversationId) => {
    const content = app.browsers.page(Number(id));

    return (
        content &&
        (JSON.parse(
            await content.evaluate("JSON.stringify({ width: innerWidth, height: innerHeight })"),
        ) as Size)
    );
};

async function expectBrowserSize(id: ConversationId, expected: Size, what: string) {
    let actual: Size | undefined;

    try {
        await until(
            async () => {
                actual = await contentSize(id);

                return actual?.width === expected.width && actual.height === expected.height;
            },
            what,
            5000,
        );
    } catch (error) {
        assert.fail(
            `${what}: expected ${JSON.stringify(expected)}, measured ${JSON.stringify(actual)}\n${error}`,
        );
    }
}

async function viewportSession(viewport: (typeof VIEWPORTS)["mobile"]) {
    await page.setViewport(viewport);
    const id = await newSession(app);

    await page.navigate(`${base}/s/${id}`);
    await until(
        () =>
            inPage<boolean>(
                `return JSON.stringify((await import("/store.js")).store.state.view.conversation?.id === ${Number(id)})`,
            ),
        "the viewport test's session",
    );

    return id;
}

async function openBrowserPanel() {
    await page.press("Alt+b");
    assert.ok(await page.waitFor({ selector: `${browserBar} input[aria-label="Address"]` }));
}

async function expectViewportControls(selected: ViewportMode) {
    const buttons = `${browserBar} [role="group"][aria-label="Viewport size"] button`;

    await until(
        () =>
            inPage<boolean>(
                `return JSON.stringify(Boolean(document.querySelector('${buttons}[aria-label="${selected}"][aria-pressed="true"]:not(:disabled)')))`,
            ),
        `${selected} selected`,
        5000,
    );
    const controls = await inPage(`
        return JSON.stringify(Array.from(document.querySelectorAll('${buttons}'), (button) => [
            button.getAttribute("aria-label"), button.getAttribute("aria-pressed"),
            button.disabled, button.textContent.trim(), button.classList.contains("on"),
        ]));
    `);

    assert.deepEqual(
        controls,
        viewportModes.map((name) => [
            name,
            String(name === selected),
            false,
            "",
            name === selected,
        ]),
    );
}

async function expectBrowserToolbar() {
    // The address and title can arrive while the toolbar still shows Stop loading.
    assert.ok(
        await page.waitFor({ selector: browserButton("Reload") }),
        "the page finished loading",
    );
    const layout = await inPage<{
        addressWidth: number;
        controls: string[];
        blocked: string[];
        fits: boolean;
    }>(`
        const bar = document.querySelector('${browserBar}');
        const bounds = bar.getBoundingClientRect();
        const address = bar.querySelector("input");
        const buttons = Array.from(bar.querySelectorAll("button")).filter((button) => button.offsetWidth);
        const blocked = [address, ...buttons.filter((button) => !button.disabled)].flatMap((control) => {
            const box = control.getBoundingClientRect();
            const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
            const usable = box.width >= 24 && box.height >= 24 && box.left >= bounds.left && box.right <= bounds.right
                && box.top >= bounds.top && box.bottom <= bounds.bottom && control.contains(hit);
            return usable ? [] : [control.getAttribute("aria-label")];
        });
        return JSON.stringify({ addressWidth: address.clientWidth,
            controls: buttons.map((button) => button.getAttribute("aria-label")),
            blocked, fits: bar.scrollWidth === bar.clientWidth });
    `);

    assert.ok(
        layout.fits && layout.addressWidth >= 80 && !layout.blocked.length,
        JSON.stringify(layout),
    );

    // Beside the conversation it closes with ×; over it (a phone), Done takes the person back.
    const leave = layout.controls.includes("Close the browser")
        ? "Close the browser"
        : "Done: back to the conversation";

    for (const name of ["Page back", "Reload", "Console", leave, ...viewportModes]) {
        assert.ok(layout.controls.includes(name), `the ${name} button is visible`);
    }
}

test(
    "Browser viewport: a fresh phone fits the stage and the presets are direct choices",
    real,
    async () => {
        const id = await viewportSession(VIEWPORTS.mobile);

        try {
            await openBrowserPanel();
            const input = `${browserBar} input[aria-label="Address"]`;

            await page.type({ selector: input }, viewportFixture);
            await page.press("Enter");
            await until(
                () => app.browsers.page(Number(id))?.title === "Viewport test",
                "the local test page",
            );
            await expectBrowserSize(id, await stageSize(), "fresh phone Fit");
            await expectViewportControls("Fit");
            await expectBrowserToolbar();

            // Fit can measure exactly the Phone preset. It is still Fit, not a fixed size.
            const insetHeight = VIEWPORTS.mobile.height - (await stageSize()).height;

            await page.setViewport({
                ...VIEWPORTS.mobile,
                height: VIEWPORTS.mobile.height + insetHeight,
            });
            await expectBrowserSize(id, { width: 390, height: 844 }, "Fit happens to match Phone");
            await expectViewportControls("Fit");
            await page.setViewport(VIEWPORTS.mobile);
            await expectBrowserSize(id, await stageSize(), "Fit follows a height-only change");

            for (const [name, preset] of [
                ["Desktop", VIEWPORTS.desktop],
                ["Tablet", VIEWPORTS.tablet],
                ["Phone", VIEWPORTS.mobile],
            ] as const) {
                await page.click({ selector: browserButton(name) });
                await expectViewportControls(name);
                await expectBrowserSize(id, { width: preset.width, height: preset.height }, name);

                const smaller = { ...VIEWPORTS.mobile, width: 360, height: 760 };

                await page.setViewport(smaller);
                await until(
                    async () => (await stageSize()).width === smaller.width,
                    "the narrower stage",
                );
                // A mistaken Fit update would arrive after the stage's resize debounce.
                await new Promise((resolve) => setTimeout(resolve, 450));
                assert.deepEqual(await contentSize(id), {
                    width: preset.width,
                    height: preset.height,
                });

                // Tab from the address to Fit and activate it without using a pointer.
                await page.evaluate(`document.querySelector('${input}').focus()`);
                await page.press("Tab");
                assert.equal(
                    await inPage(
                        `return JSON.stringify(document.activeElement.getAttribute("aria-label"))`,
                    ),
                    "Fit",
                );
                await page.press("Space");
                await expectViewportControls("Fit");
                await expectBrowserSize(id, await stageSize(), `Fit from ${name}`);

                const before = await stageSize();

                await page.setViewport(VIEWPORTS.mobile);
                const after = await stageSize();

                assert.notEqual(after.width, before.width);
                assert.notEqual(after.height, before.height);
                await expectBrowserSize(id, after, "Fit after both stage dimensions changed");
            }

            // On a phone, Done closes the browser (no ×).
            await page.click({ selector: browserButton("Done: back to the conversation") });
            await until(
                () =>
                    inPage<boolean>(
                        `return JSON.stringify(!document.querySelector('${browserBar}'))`,
                    ),
                "the Browser panel closed",
            );
        } finally {
            await page.navigate(`${base}/`);
        }
    },
);

test("Browser viewport: Fit uses the minimum for a short or narrow stage", real, async () => {
    const id = await viewportSession({ ...VIEWPORTS.mobile, height: 300 });

    try {
        await openBrowserPanel();
        await page.type({ selector: `${browserBar} input[aria-label="Address"]` }, viewportFixture);
        await page.press("Enter");
        await until(
            () => app.browsers.page(Number(id))?.title === "Viewport test",
            "the local test page",
        );
        const short = await stageSize();

        assert.ok(short.height > 0 && short.height < 240, JSON.stringify(short));
        await expectViewportControls("Fit");
        await expectBrowserSize(
            id,
            { width: short.width, height: 240 },
            "initial Fit on a short stage",
        );

        await page.setViewport({ ...VIEWPORTS.mobile, width: 230 });
        await until(async () => (await stageSize()).width === 230, "the narrow stage");
        const fitted = { width: 240, height: (await stageSize()).height };

        await expectBrowserSize(id, fitted, "Fit after narrowing the stage");
        await page.click({ selector: browserButton("Phone") });
        await expectViewportControls("Phone");
        await expectBrowserSize(id, { width: 390, height: 844 }, "Phone on the narrow stage");
        await page.click({ selector: browserButton("Fit") });
        await expectViewportControls("Fit");
        await expectBrowserSize(id, fitted, "selecting Fit on the narrow stage");

        await page.setViewport({ ...VIEWPORTS.mobile, height: 48 });
        await until(async () => (await stageSize()).height === 0, "the collapsed stage");
        // The stage's ResizeObserver waits before it applies a measurement.
        await new Promise((resolve) => setTimeout(resolve, 450));
        assert.deepEqual(await contentSize(id), fitted, "a zero-height stage does not set a size");
        await page.setViewport(VIEWPORTS.mobile);
        await expectBrowserSize(id, await stageSize(), "Fit resumes on a visible stage");
    } finally {
        await page.navigate(`${base}/`);
    }
});

test("Browser viewport: a wide panel fits a page Pi opened with no size", real, async () => {
    const id = await viewportSession({ ...VIEWPORTS.desktop, width: 1200, height: 790 });

    try {
        await loadTools(app, id, "browser");
        await say(
            app,
            id,
            `use the test browser: ${JSON.stringify({ action: "navigate", url: viewportFixture })}`,
        );
        await expectBrowserSize(
            id,
            { width: 1920, height: 1080 },
            "the standalone tool's fallback size",
        );
        assert.equal(
            await inPage(`return JSON.stringify(document.querySelector('${browserBar}') === null)`),
            true,
        );

        await openBrowserPanel();
        await expectBrowserSize(id, await stageSize(), "Fit on attachment to Pi's page");
        await expectViewportControls("Fit");
        await expectBrowserToolbar();
        await page.click({ selector: browserButton("Desktop") });
        await expectViewportControls("Desktop");
        await page.click({ selector: browserButton("Close the browser") });
        await until(
            () =>
                inPage<boolean>(`return JSON.stringify(!document.querySelector('${browserBar}'))`),
            "the Browser panel closed",
        );
        await openBrowserPanel();
        await expectBrowserSize(
            id,
            { width: 1920, height: 1080 },
            "Desktop after reopening the panel",
        );
        await expectViewportControls("Desktop");
    } finally {
        await page.navigate(`${base}/`);
    }
});

test("Browser viewport: attaching preserves explicit sizes from Pi", real, async () => {
    const id = await viewportSession(VIEWPORTS.mobile);
    const call = (args: Record<string, string>) =>
        say(app, id, `use the test browser: ${JSON.stringify(args)}`);

    try {
        await loadTools(app, id, "browser");
        await call({ action: "navigate", url: viewportFixture });
        await call({ action: "viewport", viewport: "desktop" });
        // The backend closes an idle page. The next panel open still restores Pi's explicit size.
        await app.browsers.close(Number(id));
        await openBrowserPanel();
        await expectViewportControls("Desktop");
        await expectBrowserSize(id, { width: 1920, height: 1080 }, "Pi's explicit Desktop");

        await page.click({ selector: browserButton("Fit") });
        const fitted = await stageSize();

        await expectBrowserSize(id, fitted, "Fit instead of Pi's Desktop");
        // Even a custom size that equals the current Fit size is an explicit choice.
        await call({ action: "viewport", viewport: `${fitted.width}x${fitted.height}` });
        await page.setViewport({ ...VIEWPORTS.mobile, width: 410, height: 790 });
        await until(async () => (await stageSize()).width === 410, "the wider stage");
        await new Promise((resolve) => setTimeout(resolve, 450));
        assert.deepEqual(await contentSize(id), fitted);
    } finally {
        await page.navigate(`${base}/`);
    }
});

test("the served SVG icon decodes as an image", real, async () => {
    const [width, height] = await inPage<[number, number]>(`
        const image = new Image();

        image.src = "/icon.svg";
        await image.decode();

        return JSON.stringify([image.naturalWidth, image.naturalHeight]);
    `);

    assert.ok(width > 0 && height > 0, "the icon has image dimensions");
});

test("Home keeps New in place while sessions arrive", real, async () => {
    await fresh();
    await page.setViewport(VIEWPORTS.desktop);
    assert.ok(await page.waitFor({ selector: ".splash-recent" }));
    const positions = await inPage<number[][]>(`
        const { store } = await import("/store.js");
        const { sessions } = store.state;
        const at = async (rows, loaded) => {
            store.set({ sessions: rows, sessionsLoaded: loaded });
            await new Promise(requestAnimationFrame);
            const bar = document.querySelector(".splash-actions");
            return [bar.offsetLeft, bar.offsetTop];
        };
        return JSON.stringify([await at([], false), await at([], true), await at(sessions, true)]);
    `);

    assert.deepEqual(positions[0], positions[1]);
    assert.deepEqual(positions[1], positions[2]);
});

test("a sheet enters once per opening, not on a new level or Back", real, async () => {
    // Read the CSS names even if a slow browser has already finished the animations.
    const entrance = () =>
        inPage<string[]>(`
            const sheet = document.querySelector('.sheet-host .sheet');
            const scrim = sheet.closest('.overlay');

            return JSON.stringify([getComputedStyle(scrim).animationName, getComputedStyle(sheet).animationName]);
        `);

    await fresh();
    await tap(row(first));
    await reach({ path: `/s/${first}` }, "the session");
    await tap('.topbar [aria-label="Menu"]');
    await reach({ sheet: "menu", layers: 1 }, "the menu");
    const initial = await entrance();

    assert.ok(initial.every((name) => name !== "none"));
    await clickNavigation(page, { row: "Appearance" });
    await reach({ sheet: "appearance", layers: 2 }, "Appearance over the menu");
    assert.deepEqual(await entrance(), ["none", "none"]);
    await back();
    await reach({ sheet: "menu", layers: 1 }, "back to the menu");
    assert.deepEqual(await entrance(), ["none", "none"]);
    assert.equal(
        await page.evaluate("return document.activeElement.textContent.trim()"),
        "Appearance",
    );

    await page.evaluate(`
        const { closeSheet, openSheet } = await import('/store.js');

        closeSheet();
        openSheet({ type: 'menu' });
    `);
    assert.deepEqual(await entrance(), initial);
    await back();
    await reach({ sheet: null, layers: 0, path: `/s/${first}` }, "back to the conversation");
});

test(
    "Pocket Models fits a phone and pairs the cards under Assistant on desktop",
    real,
    async () => {
        await fresh();
        await page.setViewport({ ...VIEWPORTS.mobile, width: 320 });
        await page.evaluate(`(await import("/store.js")).openSheet({ type: "models" })`);
        assert.ok(await page.waitFor({ selector: ".models-go" }));

        const layout = () =>
            inPage<{ rows: number[]; fits: boolean; full: boolean }>(`
                await document.fonts.ready;
                const body = document.querySelector(".models-sheet .sheet-body");
                const hero = body.querySelector(".models-hero");
                const cards = [...body.querySelectorAll(".models-card")];
                const fields = [body, ...body.querySelectorAll("dd")];

                return JSON.stringify({
                    rows: cards.map(card => card.offsetTop),
                    fits: fields.every(el => el.scrollWidth <= el.clientWidth),
                    full: hero.offsetWidth === body.querySelector(".models-cards").offsetWidth,
                });
            `);
        const phone = await layout();

        assert.ok(phone.fits && phone.full);
        assert.equal(new Set(phone.rows).size, 4);
        await page.setViewport(VIEWPORTS.desktop);
        const desktop = await layout();

        assert.ok(desktop.fits && desktop.full);
        const [hush, voice, pulse, guard] = desktop.rows;

        assert.equal(hush, voice);
        assert.equal(pulse, guard);
        assert.ok(hush! < pulse!);
        await page.evaluate(`(await import("/store.js")).closeSheet()`);
        await page.setViewport(VIEWPORTS.mobile);
    },
);

test("back closes the open file, then the Files tile, then leaves the session", real, async () => {
    await fresh();
    await tap(row(first));
    await reach({ path: `/s/${first}` }, "the session");
    await openFiles();
    await reach({ files: true, layers: 1 }, "the Files tile");
    await tap('.ft-row[data-path$="/README.md"]');
    await reach({ file: "README.md", layers: 2 }, "the file, over the tree");

    await back();
    await reach({ files: true, file: null, layers: 1 }, "back to the tree");
    await back();
    await reach({ files: false, layers: 0, path: `/s/${first}` }, "back to the conversation");
    await back();
    await reach({ path: "/" }, "back to the list");
});

test("Escape from a short file search returns to the same part of the tree", real, async () => {
    const dir = mkdtempSync(join(work, "survey-"));

    for (let i = 0; i < 48; i++) {
        writeFileSync(join(dir, `station-${i}.ts`), "");
    }

    const id = await newSession(app, dir);
    const last = '.ft-row[data-path$="/station-47.ts"]';
    const offset = `return document.querySelector(".ft-tree").scrollTop`;

    await fresh();
    await tap(row(id));
    await reach({ path: `/s/${id}` }, "the survey");
    await openFiles();
    assert.ok(await page.waitFor({ selector: last }));
    await page.evaluate('document.querySelector(".ft-tree").scrollTop = 420');
    assert.equal(await page.evaluate(offset), "420");
    await page.type({ selector: ".ft-filter" }, "station-23");
    assert.ok(await page.waitFor({ selector: ".ft-row.match" }));
    assert.equal(await page.evaluate(offset), "0");
    await page.press("Escape");
    assert.ok(await page.waitFor({ selector: last }));
    assert.equal(await page.evaluate(offset), "420");
    await back();
    await reach({ files: false, layers: 0 }, "back to the survey");
});

test("clearing a Changes filter restores the file and its reading offset", real, async () => {
    const cwd = mkdtempSync(join(work, "review-"));

    execFileSync("git", ["init", "-q"], { cwd });

    for (const name of ["first", "second", "third"]) {
        writeFileSync(join(cwd, `${name}.txt`), "Station notes\n".repeat(42));
    }

    const id = await newSession(app, cwd);
    const second = '.dr-file[data-path="second.txt"]';
    const read = `
        const file = document.querySelector('${second}');
        const box = file.closest('.files-body');
    `;
    const offset = `return Math.round(file.getBoundingClientRect().top - box.getBoundingClientRect().top)`;

    await fresh();
    await tap(row(id));
    await reach({ path: `/s/${id}` }, "the review session");
    await page.evaluate(`(await import("/files-panel.js")).setFilesOpen(true, "changes")`);
    assert.ok(await page.waitFor({ selector: `${second} .dv-row` }));
    const before = await page.evaluate(`
        ${read}
        file.scrollIntoView({ block: 'start', behavior: 'instant' });
        box.scrollBy(0, 140);
        await new Promise(requestAnimationFrame);
        ${offset}
    `);

    assert.ok(Number(before) < 0, `start ${before}`);
    await page.type({ selector: ".dr-filter" }, "absent");
    assert.ok(await page.waitFor({ selector: ".dr [role=status]" }));
    await page.press("Escape");
    assert.ok(await page.waitFor({ selector: second }));
    assert.equal(await page.evaluate(read + offset), before);
    await back();
    await reach({ files: false, layers: 0 }, "back to the session");
});

test("Changes can read hidden lines after a temporary file read error", real, async () => {
    const cwd = mkdtempSync(join(work, "retry-lines-"));
    const path = join(cwd, "route.txt");
    const contents = Array.from({ length: 30 }, (_, index) => `Station ${index + 1}`);

    execFileSync("git", ["init", "-q"], { cwd });
    writeFileSync(path, `${contents.join("\n")}\n`);
    execFileSync("git", ["add", "route.txt"], { cwd });
    execFileSync(
        "git",
        ["-c", "user.email=test@example.invalid", "-c", "user.name=Test", "commit", "-qm", "route"],
        { cwd },
    );
    contents[14] = "Moved station";
    writeFileSync(path, `${contents.join("\n")}\n`);
    const id = await newSession(app, cwd);

    await fresh();
    await goTo(id);
    await reach({ path: `/s/${id}` }, "the review session");
    await page.evaluate(`
        const read = window.fetch;
        let failed = false;
        window.fetch = (input, init) => {
            if (!failed && input === "/api/c/${id}/view?path=route.txt") {
                failed = true;
                return Promise.resolve(Response.json({ error: "Temporary file error" }, { status: 503 }));
            }
            return read(input, init);
        };
        (await import("/files-panel.js")).setFilesOpen(true, "changes");
    `);

    const gap = '[data-path="route.txt"] .dv-gap:first-of-type button';

    try {
        await tap(gap);
        assert.ok(await page.waitFor({ selector: gap }), "the gap still lets the reader retry");
        await tap(gap);
        assert.ok(await page.waitFor({ selector: '[data-path="route.txt"] .dv-go[data-n="2"]' }));
    } finally {
        await page.navigate(`${base}/`);
    }
});

test("Background log resumes after a temporary output error", real, async () => {
    const id = await newSession(app);

    await fresh();
    await goTo(id);
    await reach({ path: `/s/${id}` }, "the job session");
    await page.evaluate(`
        const read = window.fetch;
        const item = { id: 19, taskId: 7, command: "read stations", status: "running", startedAt: Date.now() };
        let reads = 0;
        window.fetch = (input, init) => {
            if (input === "/api/c/${id}/background") {
                return Promise.resolve(Response.json({ tasks: [item] }));
            }
            if (typeof input === "string" && input.startsWith("/api/c/${id}/background/19/output?")) {
                reads++;
                return Promise.resolve(reads === 1
                    ? Response.json({ error: "Temporary output error" }, { status: 503 })
                    : Response.json({ item: { ...item, status: "exited", code: 0, endedAt: Date.now() },
                        text: "Station list recovered", to: 22, skipped: 0 }));
            }
            return read(input, init);
        };
        (await import("/store.js")).openSheet({
            type: "background", job: { id: 7, conversationId: ${id} },
        });
    `);

    try {
        assert.ok(await page.waitFor({ text: "Temporary output error" }));
        assert.ok(await page.waitFor({ text: "Station list recovered" }));
        assert.doesNotMatch(
            await page.evaluate("return document.body.textContent"),
            /Temporary output error/,
        );
    } finally {
        await page.navigate(`${base}/`);
    }
});

test("Changes keeps the reading line on wrap, split and rotation", real, async () => {
    const cwd = mkdtempSync(join(work, "reflow-"));
    const text = "Follow the path from the dry dock to the old ferry landing. ".repeat(3);

    execFileSync("git", ["init", "-q"], { cwd });
    writeFileSync(
        join(cwd, "harbor.md"),
        Array.from({ length: 100 }, (_, i) => `${i}. ${text}\n`).join(""),
    );

    const id = await newSession(app, cwd);
    const read = `
        const file = document.querySelector('.dr-file');
        const box = file.closest('.files-body');
        const line = file.querySelector('.dv-go[data-n="60"]');
        const offset = () => Math.round(line.closest('tr').getBoundingClientRect().top -
            box.getBoundingClientRect().top - file.querySelector('.dv-head').offsetHeight);
        const settle = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    `;

    const check = async () => {
        const top = Number(await page.evaluate(`${read} await settle(); return offset()`));

        assert.ok(Math.abs(top - 3) <= 2, `line 60 at ${top}`);
    };

    await fresh();
    await goTo(id);
    await reach({ path: `/s/${id}` }, "the review session");
    await page.evaluate(`(await import("/files-panel.js")).setFilesOpen(true, "changes")`);
    assert.ok(await page.waitFor({ selector: '.dr .dv-go[data-n="60"]' }));
    await page.evaluate(`${read}
        await document.fonts.ready;
        await settle();
        box.scrollTop += offset() - 3;
        line.focus({ preventScroll: true });
        await settle();
    `);
    await page.press("w");
    await check();
    await page.press("w");
    await page.press("s");
    assert.ok(await page.waitFor({ selector: ".dr .dv-table.split" }));
    assert.equal(await page.evaluate("return document.activeElement.dataset.n"), "60");
    await check();
    await page.press("s");
    await page.press("s");
    await page.setViewport({ ...VIEWPORTS.mobile, width: 844, height: 390 });
    await check();
    await page.type({ selector: ".dr-filter" }, "absent");
    assert.ok(await page.waitFor({ selector: ".dr [role=status]" }));
    await page.setViewport(VIEWPORTS.mobile);
    await page.press("Escape");
    assert.ok(await page.waitFor({ selector: '.dr .dv-go[data-n="60"]' }));
    await check();
    await back();
    await reach({ files: false, layers: 0 }, "back to the session");
});

test(
    "500-file Changes paints diffs while streaming and restores deep filter offsets",
    real,
    async () => {
        const cwd = mkdtempSync(join(work, "stream500-"));
        const note = (tag: string) => `${tag}\n`.repeat(40);
        const git = (...args: string[]) => execFileSync("git", args, { cwd });

        git("init", "-q");
        writeFileSync(join(cwd, "a-note.txt"), note("SEED_LINE"));
        git("add", "a-note.txt");
        git("-c", "user.name=T", "-c", "user.email=t@example.invalid", "commit", "-qm", "init");
        writeFileSync(join(cwd, "a-note.txt"), note("LIVE_DIFF_V1"));

        for (let i = 0; i < 500; i++) {
            writeFileSync(join(cwd, `filler${String(i).padStart(3, "0")}.txt`), `Filler ${i}\n`);
        }

        const id = await newSession(app, cwd);

        const bounded = <T>(label: string, script: string) => {
            let timer: ReturnType<typeof setTimeout> | undefined;

            return Promise.race([
                inPage<T>(script),
                new Promise<never>((_, rej) => {
                    timer = setTimeout(() => rej(new Error(`stalled: ${label}`)), 4000);
                }),
            ]).finally(() => clearTimeout(timer));
        };

        const readState = (label: string) =>
            bounded<{ diff: string; busy: boolean; text: string }>(
                label,
                `
                const { store } = await import("/store.js");
                return JSON.stringify({
                    diff: document.querySelector('.dr-file[data-path="a-note.txt"] .dv-row.add')?.textContent ?? "",
                    busy: store.state.view.live?.busy === true,
                    text: document.querySelector(".transcript")?.innerText ?? "",
                });
            `,
            );
        const noteTop = (label: string) =>
            bounded<number>(
                label,
                `
                await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
                const el = document.querySelector('.dr-file[data-path="a-note.txt"]');
                return JSON.stringify(Math.round(el.getBoundingClientRect().top - el.closest(".files-body").getBoundingClientRect().top));
            `,
            );

        await fresh();
        await goTo(id);
        await reach({ path: `/s/${id}` }, "the 500-file session");
        assert.ok(await page.waitFor({ selector: ".changes-button" }));

        let closed = false;

        try {
            await app.commands.submit(id, owner(app), {
                text: "stream-500",
                requestId: crypto.randomUUID(),
            });
            await until(
                async () => (await readState("stream")).text.includes("StreamBegin."),
                "stream",
                5000,
            );
            await tap(".changes-button");
            let snap = { diff: "", busy: false, text: "" };

            await until(
                async () => (snap = await readState("live diff")).diff.includes("LIVE_DIFF_V1"),
                "live diff",
                5000,
            );
            assert.equal(snap.busy, true, "diff must paint before stream completes");
            await until(
                async () => (await readState("advances")).text.length > snap.text.length,
                "advances",
                4000,
            );
            await page.evaluate(`
                const el = document.querySelector('.dr-file[data-path="a-note.txt"]');
                el.scrollIntoView({ block: "start", behavior: "instant" });
                el.closest(".files-body").scrollBy(0, 240);
            `);
            const beforeTop = await noteTop("before filter");

            assert.ok(beforeTop < -180, `deep scroll ${beforeTop}`);
            await page.type({ selector: ".dr-filter" }, "absent");
            assert.ok(await page.waitFor({ selector: ".dr [role=status]" }));
            await page.press("Escape");
            assert.ok(await page.waitFor({ selector: '.dr-file[data-path="a-note.txt"]' }));
            assert.ok(
                Math.abs((await noteTop("after filter")) - beforeTop) <= 2,
                "deep filter restore",
            );
            writeFileSync(join(cwd, "a-note.txt"), note("LIVE_DIFF_V2"));
            await tap('.dr-actions [aria-label="Refresh"]');
            await until(
                async () => (await readState("refresh")).diff.includes("LIVE_DIFF_V2"),
                "refresh",
                5000,
            );
            await back();
            await reach({ files: false, layers: 0 }, "back from 500-file Changes");
            closed = true;
        } finally {
            await app.commands.abort(id, owner(app)).catch(() => undefined);

            if (!closed) {
                await page
                    .evaluate(`(await import("/files-panel.js")).setFilesOpen(false)`)
                    .catch(() => undefined);
            }
        }
    },
);

test(
    "Changes updates the wide tree when a viewed file changes or matches again",
    real,
    async (t) => {
        const cwd = mkdtempSync(join(work, "viewed-tree-"));

        const write = (name: string, edition: number) => {
            const path = join(cwd, name);

            writeFileSync(path, `edition ${edition} of note\n`);
            utimesSync(path, 1_700_000_000, 1_700_000_000);
        };

        execFileSync("git", ["init", "-q"], { cwd });
        write("apple.txt", 1);
        write("berry.txt", 1);

        const id = await newSession(app, cwd);

        type FileState = {
            seen: boolean;
            tail: string;
            checked: boolean;
            stale: boolean;
            folded: boolean;
            text: string;
        };

        const flags = ({ seen, tail, checked, stale, folded }: FileState) => ({
            seen,
            tail,
            checked,
            stale,
            folded,
        });
        const snapshot = () =>
            inPage<{ summary: string; apple: FileState; berry: FileState }>(`
                const read = (name) => {
                    const card = document.querySelector(\`.dr-file[data-path="\${name}"]\`);
                    const row = document.querySelector(\`.dr.wide .dr-row[title="\${name}"]\`);

                    return {
                        seen: row?.classList.contains("seen") ?? false,
                        tail: row?.querySelector(".dr-tail")?.textContent ?? "",
                        checked: card?.querySelector(".dv-viewed input")?.checked ?? false,
                        stale: card?.querySelector(".dv-chip.warn") !== null,
                        folded: card?.querySelector(".dv.folded") !== null,
                        text: card?.querySelector(".dv-table")?.textContent ?? "",
                    };
                };

                return JSON.stringify({
                    summary: document.querySelector(".dr-viewed")?.textContent ?? "",
                    apple: read("apple.txt"),
                    berry: read("berry.txt"),
                });
            `);

        await fresh();
        await page.setViewport(VIEWPORTS.tablet);
        await goTo(id);
        await reach({ path: `/s/${id}` }, "the viewed-tree session");
        let closed = false;

        t.after(async () => {
            if (!closed) {
                await page
                    .evaluate(`(await import("/files-panel.js")).setFilesOpen(false)`)
                    .catch(() => undefined);
            }
        });
        await page.evaluate(`(await import("/files-panel.js")).setFilesOpen(true, "changes")`);
        assert.ok(await page.waitFor({ selector: '.dr.wide .dr-row[title="apple.txt"]' }));
        assert.ok(await page.waitFor({ selector: '.dr-file[data-path="berry.txt"] .dv-row' }));

        await tap('.dr-file[data-path="apple.txt"] .dv-viewed');
        await tap('.dr-file[data-path="berry.txt"] .dv-viewed');
        await until(
            async () => (await snapshot()).summary === "2 of 2 viewed",
            "both files marked viewed",
        );

        let state = await snapshot();

        assert.equal(state.apple.seen, true);
        assert.equal(state.berry.seen, true);

        // Replace apple.txt with equal-size text and the same mtime, then Refresh (no new entry).
        write("apple.txt", 2);
        await tap('.dr-actions [aria-label="Refresh"]');
        await until(
            async () => (await snapshot()).apple.text.includes("edition 2"),
            "apple.txt reloaded with edition 2",
        );
        state = await snapshot();
        assert.equal(state.summary, "1 of 2 viewed");
        assert.deepEqual(
            flags(state.apple),
            { seen: false, tail: "+1", checked: false, stale: true, folded: false },
            "changed file clears its tree checkmark and reopens as changed",
        );
        assert.equal(state.berry.seen, true);

        write("apple.txt", 1);
        write("berry.txt", 2);
        await tap('.dr-actions [aria-label="Refresh"]');
        await until(async () => {
            const next = await snapshot();

            return next.berry.text.includes("edition 2") && next.apple.folded && next.apple.seen;
        }, "swapped editions reloaded");
        state = await snapshot();
        assert.equal(state.summary, "1 of 2 viewed", "totals stay equal across the swap");
        assert.deepEqual(
            flags(state.apple),
            { seen: true, tail: "", checked: true, stale: false, folded: true },
            "reverted file regains its tree checkmark from the preserved mark",
        );
        assert.deepEqual(
            flags(state.berry),
            { seen: false, tail: "+1", checked: false, stale: true, folded: false },
            "newly stale file clears its tree checkmark even when totals stay equal",
        );

        writeFileSync(join(cwd, "apple.txt"), "edition 1 of note\nsecond line\n");
        // Changes looks again on its own after tool results, when the page shows again, and every 30 s
        // (`changes-live.js`), not after every entry: the page showing again is the quickest of these.
        await page.evaluate(`document.dispatchEvent(new Event("visibilitychange"))`);
        await until(async () => {
            const { apple } = await snapshot();

            return apple.text.includes("second line") && apple.tail === "+2";
        }, "apple.txt and its tree count reloaded automatically");
        state = await snapshot();
        assert.equal(state.summary, "0 of 2 viewed");
        assert.deepEqual(
            flags(state.apple),
            { seen: false, tail: "+2", checked: false, stale: true, folded: false },
            "automatic update clears the tree checkmark and shows the updated line count",
        );
        await back();
        await reach({ files: false, layers: 0 }, "back from viewed-tree Changes");
        closed = true;
    },
);

test(
    "a file that changed after it was viewed stays open and marked changed while its next diff loads",
    real,
    async (t) => {
        const cwd = mkdtempSync(join(work, "viewed-loading-"));
        const path = join(cwd, "apple.txt");

        execFileSync("git", ["init", "-q"], { cwd });
        writeFileSync(path, "first\n");

        const id = await newSession(app, cwd);

        const card = () =>
            inPage<{ checked: boolean; changed: boolean; folded: boolean; seen: boolean }>(`
                const file = document.querySelector('.dr-file[data-path="apple.txt"]');

                return JSON.stringify({
                    checked: file.querySelector(".dv-viewed input").checked,
                    changed: file.querySelector(".dv-chip.warn") !== null,
                    folded: file.querySelector(".dv.folded") !== null,
                    seen: document.querySelector('.dr-row[title="apple.txt"]').classList.contains("seen"),
                });
            `);
        const changed = { checked: false, changed: true, folded: false, seen: false };
        const viewed = { checked: true, changed: false, folded: true, seen: true };

        await fresh();
        await page.setViewport(VIEWPORTS.tablet);
        await goTo(id);
        await reach({ path: `/s/${id}` }, "the session");
        t.after(() =>
            page
                .evaluate(
                    `
                    window.letDiffsGo?.();
                    (await import("/files-panel.js")).setFilesOpen(false);
                `,
                )
                .catch(() => undefined),
        );
        await page.evaluate(`(await import("/files-panel.js")).setFilesOpen(true, "changes")`);
        assert.ok(await page.waitFor({ selector: '.dr-file[data-path="apple.txt"] .dv-row' }));
        await tap('.dr-file[data-path="apple.txt"] .dv-viewed');
        await until(async () => (await card()).checked, "the file marked viewed");

        writeFileSync(path, "first\nsecond\n");
        await tap('.dr-actions [aria-label="Refresh"]');
        await until(async () => (await card()).changed, "the file marked changed");
        assert.deepEqual(await card(), changed);

        // Hold every diff from here on.
        await page.evaluate(`
            const real = window.fetch;
            const gate = new Promise((resolve) => (window.letDiffsGo = resolve));

            window.diffsHeld = 0;
            window.fetch = async (...args) => {
                if (String(args[0]).includes("/changes/diff")) {
                    window.diffsHeld++;
                    await gate;
                }

                return real(...args);
            };
        `);
        writeFileSync(path, "first\nsecond\nthird\n");

        const diffsHeld = () => inPage<number>(`return JSON.stringify(window.diffsHeld)`);
        const before = await diffsHeld();

        await tap('.dr-actions [aria-label="Refresh"]');
        // The card says that it is reading a moment before it asks for the diff: wait for the request itself.
        await until(async () => (await diffsHeld()) > before, "the next diff to be on its way");
        assert.ok(
            await page.waitFor({
                selector: '.dr-file[data-path="apple.txt"] :is(.dv-wait, .dv.folded)',
            }),
        );
        assert.deepEqual(await card(), changed, "while the next diff loads");

        // Viewed again before that diff arrives: as of the one to come.
        await tap('.dr-file[data-path="apple.txt"] .dv-viewed');
        await until(async () => (await card()).checked, "the file marked viewed again");
        assert.deepEqual(await card(), viewed, "marked before its diff arrived");
        await page.evaluate(`window.letDiffsGo()`);
        await until(
            () =>
                inPage<boolean>(`
                    const { personStorage } = await import("/person-storage.js");

                    return JSON.stringify(
                        JSON.parse(personStorage.get("viewed.${id}"))["apple.txt"] !== "?",
                    );
                `),
            "the mark names the diff that arrived",
        );
        assert.deepEqual(await card(), viewed, "after the diff arrived");
        await back();
        await reach({ files: false, layers: 0 }, "back from Changes");
    },
);

function focusedField() {
    return inPage(`
        const box = document.activeElement;

        return JSON.stringify([box.value, box.selectionStart, box.selectionEnd]);
    `);
}

function waitPanePopin() {
    return page.evaluate(`
        await new Promise(requestAnimationFrame);
        const pane = document.querySelector(".pane");
        const popins = (pane?.getAnimations() ?? []).filter((each) => each.animationName === "popin");

        await Promise.allSettled(popins.map((each) => each.finished));
    `);
}

/** On a Mac, Option+E in a text field types an accent, as the app means it to: it does not leave or return to a draft. */
const altInText = {
    skip:
        real.skip || (process.platform === "darwin" ? "Option+E types an accent on a Mac" : false),
} as const;

test("Alt+E sends typing to Go to file and returns to the selected draft", altInText, async () => {
    const id = await newSession(app);
    const draft = "Compare these steps";

    await fresh();
    await tap(row(id));
    await reach({ path: `/s/${id}` }, "the session");
    await page.setViewport(VIEWPORTS.desktop);
    assert.ok(await page.waitFor({ selector: ".composer textarea" }));
    await waitPanePopin();
    await page.type({ selector: ".composer textarea" }, draft);
    await page.evaluate(`document.activeElement.setSelectionRange(8, 13)`);
    await page.press("Alt+E");
    await reach({ files: true, layers: 0 }, "the Files dock");
    await page.type(undefined, "read", { append: true });
    assert.equal(await page.evaluate(`return document.activeElement.value`), "read");
    assert.ok(await page.waitFor({ selector: '.ft-row.match[title="README.md"]' }));
    await page.press("Alt+E");
    await reach({ files: false }, "back to the draft");
    assert.deepEqual(await focusedField(), [draft, 8, 13]);
});

test(
    "resizing Files keeps typing in its filter until Alt+E returns to the draft",
    altInText,
    async () => {
        const id = await newSession(app);
        const resize = (width: number) => page.setViewport({ ...VIEWPORTS.desktop, width });

        await fresh();
        await tap(row(id));
        await resize(1099);
        assert.ok(await page.waitFor({ selector: ".composer textarea" }));
        await waitPanePopin();
        await page.type({ selector: ".composer textarea" }, "Keep this draft");
        await page.evaluate(`document.activeElement.setSelectionRange(5, 9)`);
        await page.press("Alt+E");
        await reach({ files: true, layers: 1 }, "Files over the draft");
        await page.type(undefined, "fe", { append: true });
        await page.press("ArrowLeft");
        await resize(1100);
        await reach({ files: true, layers: 0 }, "Files beside the draft");
        await page.type(undefined, "i", { append: true });
        assert.deepEqual(await focusedField(), ["fie", 2, 2]);
        await resize(1099);
        await reach({ files: true, layers: 1 }, "Files over the draft again");
        await page.type(undefined, "l", { append: true });
        assert.deepEqual(await focusedField(), ["file", 3, 3]);
        await page.press("Alt+E");
        await reach({ files: false, layers: 0 }, "the selected draft");
        assert.deepEqual(await focusedField(), ["Keep this draft", 5, 9]);
    },
);

// The desktop menu is always a dropdown over the session (#88): it is never docked beside it, at any width.
test("the menu does not stay as a closing modal when Files replaces it", real, async () => {
    await fresh();
    await tap(row(first));
    await reach({ path: `/s/${first}` }, "the session");
    await page.setViewport({ ...VIEWPORTS.desktop, width: 1200 });
    await tap('.topbar [aria-label="Menu"]');

    assert.ok(
        await page.waitFor({
            selector: '.sheet-host[data-navigation="over"] .sheet[role="dialog"]',
        }),
    );
    // Files opens at once; the menu over the session leaves as a sheet does, and then is gone.
    const replaced = await inPage(`
        document.querySelector('.sheet-host [data-place="files"]').click();
        await new Promise(requestAnimationFrame);

        return JSON.stringify(!!document.querySelector('.files-tile') &&
            !document.querySelector('.sheet-host:not(.leaving)'));
    `);

    assert.equal(replaced, true);
    await until(
        async () =>
            (await inPage<boolean>(
                `return JSON.stringify(!document.querySelector('.sheet-host'))`,
            )) === true,
        "the menu gone",
    );
    await page.evaluate(`(await import("/files-panel.js")).setFilesOpen(false)`);
});

test(
    "a quick click on another session row wins, and a double tap opens one session",
    real,
    async () => {
        const second = await newSession(app);
        const side = (id: ConversationId) => `aside.sidebar .session-row[data-id="${id}"] .session`;

        await fresh();
        await page.setViewport(VIEWPORTS.desktop);
        assert.ok(await page.waitFor({ selector: side(second) }));

        // The app's entrance moves the list, and a press on what moves is held: wait until it stands still.
        await page.evaluate(`
            await Promise.allSettled(
                document
                    .getAnimations()
                    .filter((each) => Number.isFinite(each.effect.getComputedTiming().endTime))
                    .map((each) => each.finished),
            );
        `);

        // Well inside the 280 ms in which a tap that lands on something that just moved is let go.
        await page.click({ selector: side(first) });
        await page.click({ selector: side(second) });
        await reach({ path: `/s/${second}` }, "the row clicked last");

        // A double tap stays one: its second press is held, beside the list and where the session slid in.
        for (const [viewport, selector] of [
            [VIEWPORTS.desktop, side(first)],
            [VIEWPORTS.mobile, row(first)],
        ] as const) {
            await fresh();
            await page.setViewport(viewport);
            assert.ok(await page.waitFor({ selector }));
            await page.evaluate(`
            window.__held = [];
            addEventListener("click", (event) => __held.push(event.defaultPrevented), true);
        `);
            await page.click({ selector }, { count: 2 });
            await reach({ path: `/s/${first}`, sheet: null, files: false }, "the tapped session");
            assert.deepEqual(await inPage(`return JSON.stringify(window.__held)`), [false, true]);
        }
    },
);

test(
    "a session opened while a closed sheet's history entry comes off stays open",
    real,
    async () => {
        const second = await newSession(app);

        await fresh();
        await tap(row(first));
        await reach({ path: `/s/${first}` }, "the session");
        await tap('.topbar [aria-label="Menu"]');
        await reach({ sheet: "menu", layers: 1 }, "the menu");

        // The next session is chosen after the step back is asked for, and before its popstate arrives.
        const shown = await inPage<{ path: string; id: number; view: number | null }>(`
            const { closeSheet, navigate, store } = await import("/store.js");

            await new Promise((resolve) => {
                history.go = (delta) => {
                    delete history.go;
                    history.go(delta);
                    navigate(${Number(second)});
                    resolve();
                };
                closeSheet();
            });

            while (location.pathname !== "/s/${second}") {
                await new Promise((resolve) => setTimeout(resolve, 20));
            }

            await new Promise((resolve) => setTimeout(resolve, 1500));

            return JSON.stringify({
                path: location.pathname,
                id: store.state.conversationId,
                view: store.state.view.conversation?.id ?? null,
            });
        `);

        assert.deepEqual(shown, { path: `/s/${second}`, id: Number(second), view: Number(second) });
    },
);

test("a swipe reversed at lift leaves Files open", real, async () => {
    await fresh();
    await tap(row(first));
    await reach({ path: `/s/${first}` }, "the session");
    await openFiles();
    await reach({ files: true, layers: 1 }, "the Files tile");
    const state = await inPage(`
        const target = document.querySelector(".files-tile");
        const fire = (type, clientX) => {
            const finger = new Touch({ target, identifier: 1, clientX, clientY: 310 });

            target.dispatchEvent(new TouchEvent(type, {
                bubbles: true,
                changedTouches: [finger],
                touches: type === "touchend" ? [] : [finger],
            }));
        };

        fire("touchstart", 70);
        fire("touchmove", 190);
        const moved = target.style.translate !== "";

        // The browser can send the last position only with touchend.
        fire("touchend", 83);
        await new Promise(requestAnimationFrame);

        return JSON.stringify([moved, target.style.translate, target.isConnected && !target.inert]);
    `);

    assert.deepEqual(state, [true, "", true]);
    await back();
    await reach({ files: false, layers: 0 }, "the conversation");
});

test("the Files dock releases its space and reverses in place", real, async () => {
    await fresh();
    await tap(row(first));
    await reach({ path: `/s/${first}` }, "the session");
    await page.setViewport({ ...VIEWPORTS.desktop, width: 1100, height: 560 });
    assert.ok(await page.waitFor({ selector: ".composer textarea" }));
    const checks = await inPage(`
        const { setFilesOpen } = await import("/files-panel.js");
        const { setPrefs, prefs } = await import("/theme.js");
        const { motion } = prefs();
        const frame = () => new Promise(requestAnimationFrame);
        const pane = document.querySelector(".pane");
        const wide = pane.offsetWidth;

        try {
            setPrefs({ motion: "full" });
            setFilesOpen(true, "files");
            await frame();
            await frame();
            const dock = document.querySelector(".files-tile");
            const tree = dock.querySelector(".ft-pane");
            const width = dock.offsetWidth;
            const fits = pane.offsetWidth >= 320 && dock.offsetLeft + width <= innerWidth;

            setFilesOpen(false);
            await frame();
            const floats = dock.isConnected && dock.inert && dock.offsetWidth === width;
            const released = pane.offsetWidth === wide;

            setFilesOpen(true);
            await frame();
            const reversed = tree.isConnected && !dock.inert && pane.offsetWidth < wide;

            setPrefs({ motion: "reduced" });
            setFilesOpen(false);
            await frame();

            return JSON.stringify({ fits, floats, released, reversed, gone: !dock.isConnected });
        } finally {
            setFilesOpen(false);
            setPrefs({ motion });
        }
    `);

    assert.deepEqual(checks, {
        fits: true,
        floats: true,
        released: true,
        reversed: true,
        gone: true,
    });
});

test("Files keeps the reading line in a paragraph taller than the screen", real, async () => {
    const id = await newSession(app);

    await say(app, id, "Describe the coast.");
    await fresh();
    await page.setViewport({ ...VIEWPORTS.desktop, width: 1460, height: 760 });
    await goTo(id);
    assert.ok(await page.waitFor({ selector: ".reply .md p" }));
    const positions = await inPage<number[]>(`
        const { setFilesOpen } = await import("/files-panel.js");
        const frame = () => new Promise(requestAnimationFrame);
        const pane = document.querySelector(".scroller");
        const paragraph = pane.querySelector(".reply .md p");
        const text = "A headland of pale sandstone separates the beaches. ".repeat(120);
        paragraph.textContent = text + text;
        const word = document.createRange();
        word.setStart(paragraph.firstChild, text.length);
        word.collapse(true);
        const line = () => Math.round(word.getBoundingClientRect().top - pane.getBoundingClientRect().top);
        await document.fonts.ready;
        // Measured at rest: the pane's entrance scales it, which moves the line with no scroll.
        await Promise.all(
            document
                .getAnimations()
                .filter((each) => each.effect?.getComputedTiming().endTime !== Infinity)
                .map((each) => each.finished.catch(() => {})),
        );
        await frame();
        await frame();
        pane.scrollTop += line() - 4;
        await frame();
        await frame();
        const before = line();
        setFilesOpen(true, "files");
        await frame();
        await frame();
        const during = line();
        setFilesOpen(false);
        await frame();
        await frame();
        return JSON.stringify([before, during, line()]);
    `);

    assert.ok(
        positions.every((y) => Math.abs(y - 4) <= 25),
        positions.join(", "),
    );
});

test("Mention returns from the file and tree to the visible draft", real, async () => {
    const id = await newSession(app);

    await fresh();
    await tap(row(id));
    await reach({ path: `/s/${id}` }, "the session");
    assert.ok(await page.waitFor({ selector: ".composer textarea" }));
    await page.type({ selector: ".composer textarea" }, "Read the opening of ");
    await openFiles();
    await tap('.ft-row[data-path$="/README.md"]');
    await reach({ file: "README.md", layers: 2 }, "the file over the tree");
    await tap('.file-tools [title="Mention it in the message box"]');
    await reach({ path: `/s/${id}`, files: false, layers: 0 }, "back to the conversation");
    await until(
        () =>
            inPage<boolean>(`
                const box = document.querySelector(".composer textarea");
                const r = box.getBoundingClientRect();

                return JSON.stringify(document.activeElement === box &&
                    document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === box &&
                    box.value === "Read the opening of @README.md " &&
                    box.selectionStart === box.value.length && box.selectionEnd === box.value.length);
            `),
        "one mention in the visible message box, with the caret after it",
    );
    await back();
    await reach({ path: "/" }, "back to the list");
});

test("Assistant opens with the focused setup action in view on a short phone", real, async () => {
    await fresh();

    try {
        await page.setViewport({ ...VIEWPORTS.mobile, width: 568, height: 320 });
        await tap('[data-assistant-trigger="rail"]');
        assert.ok(await page.waitFor({ selector: ".assistant-overlay.is-open" }));
        const visible = await inPage<boolean>(`
            const action = document.querySelector(".assistant-notice button");
            const rect = action.getBoundingClientRect();
            const x = rect.left + rect.width / 2;

            return JSON.stringify(document.activeElement === action &&
                action.contains(document.elementFromPoint(x, rect.top + 2)) &&
                action.contains(document.elementFromPoint(x, rect.bottom - 2)));
        `);

        assert.ok(visible, "the setup action has focus and is visible from top to bottom");
    } finally {
        await page.evaluate(`(await import("/assistant-mode.js")).closeAssistant()`);
        await fresh();
    }
});

test(
    "Places navigation: the desktop menu is a dropdown over the session that keeps the chat's width and its draft",
    real,
    async () => {
        await fresh();
        await page.setViewport({ ...VIEWPORTS.desktop, width: 1440, height: 900 });
        await goTo(first);
        const box = ".pane .composer textarea";
        const menu = '.topbar [aria-label="Menu"]';
        const paneWidth = () =>
            inPage<number>(
                `return JSON.stringify(document.querySelector(".pane").getBoundingClientRect().width)`,
            );

        assert.ok(await page.waitFor({ selector: box }));
        await page.type({ selector: box }, "Navigation draft");
        // The sidebar's width eases in after a resize: measure once the pane holds still.
        let closed = 0;

        await until(async () => {
            const last = closed;

            closed = await paneWidth();
            await new Promise((resolve) => setTimeout(resolve, 100));

            return closed === last && closed === (await paneWidth());
        }, "the pane's width settled");
        const button = await inPage<{ width: number; height: number; label: string }>(`
            const button = document.querySelector('${menu}');
            const rect = button.getBoundingClientRect();
            return JSON.stringify({ width: Math.round(rect.width), height: Math.round(rect.height), label: button.innerText.trim() });
        `);

        // A square icon, the size of the top bar's other buttons (34 px in Pocket's look).
        const others = await inPage<number[]>(`
            const other = document.querySelector('.topbar button[aria-label="Files"]').getBoundingClientRect();
            return JSON.stringify([Math.round(other.width), Math.round(other.height)]);
        `);

        assert.deepEqual(
            button,
            { width: others[0], height: others[1], label: "" },
            "the menu button is an icon",
        );
        await page.click({ selector: menu });
        await reach({ sheet: "menu" }, "the session menu");
        const layout = await inPage<{
            nav: string[];
            quick: string[];
            menu: { left: number; top: number; width: number; right: number };
            button: { bottom: number; right: number };
            modal: boolean;
        }>(`
            const tile = document.querySelector('.place[data-place="files"]');
            const panel = tile.closest('.sheet');
            // It pops in from 98% of its size: measured once it is whole.
            await Promise.all(panel.getAnimations().map((each) => each.finished.catch(() => {})));
            const area = panel.getBoundingClientRect();
            const button = document.querySelector('${menu}').getBoundingClientRect();
            return JSON.stringify({
                nav: [...document.querySelectorAll('.desktop-rail [data-nav]')].map(el => el.dataset.nav),
                quick: [...panel.querySelectorAll('.place')].map(el => el.dataset.place),
                menu: { left: area.left, top: area.top, width: area.width, right: area.right },
                button: { bottom: button.bottom, right: button.right },
                modal: panel.matches('[role="dialog"][aria-modal="true"]'),
            });
        `);

        assert.deepEqual(layout.nav, ["sessions", "activity", "tools", "account"]);
        assert.deepEqual(layout.quick, [
            "files",
            "changes",
            "browser",
            "artifacts",
            "find",
            "peeks",
        ]);
        assert.equal(Math.round(layout.menu.width), 360, "a 360 px dropdown");
        assert.equal(
            Math.round(layout.menu.top),
            Math.round(layout.button.bottom + 6),
            "under its button",
        );
        assert.equal(
            Math.round(layout.menu.right),
            Math.round(layout.button.right),
            "lined up with it",
        );
        assert.ok(layout.modal);
        assert.equal(await paneWidth(), closed, "the open menu takes no width from the chat");
        await clickNavigation(page, { selector: ".nav-menu .menu-all" });
        assert.ok(await page.waitFor({ selector: '.place[data-place="branch"]' }));
        await page.press("Escape");
        await reach({ sheet: "menu" }, "one step back to the session menu");
        await until(
            () =>
                inPage<boolean>(
                    `return JSON.stringify(document.activeElement.innerText.trim() === 'All places')`,
                ),
            "focus returns to All places",
        );
        await page.press("Escape");
        await reach({ sheet: null }, "the conversation");
        await until(
            () =>
                inPage<boolean>(`return JSON.stringify(document.activeElement.matches('${menu}'))`),
            "focus returns to Menu",
        );
        assert.equal(
            await inPage(`return JSON.stringify(document.querySelector('${box}').value)`),
            "Navigation draft",
        );

        // A click outside the dropdown, on the conversation, closes it, and the button has the focus again. The menu
        // first finishes closing: a click that lands on a layer as it moves is let go (`back.js`, 280 ms).
        await until(
            () => inPage<boolean>(`return JSON.stringify(!document.querySelector(".sheet-host"))`),
            "the menu closed",
        );
        await new Promise((resolve) => setTimeout(resolve, 300));
        await page.click({ selector: menu });
        await reach({ sheet: "menu" }, "the session menu again");
        await new Promise((resolve) => setTimeout(resolve, 300));
        await page.click({ x: 700, y: 450 });
        await reach({ sheet: null }, "the conversation after a click outside");
        await until(
            () =>
                inPage<boolean>(`return JSON.stringify(document.activeElement.matches('${menu}'))`),
            "focus returns to Menu after a click outside",
        );
        assert.equal(await paneWidth(), closed);
        await page.type({ selector: box }, "");
    },
);

test(
    "Places navigation: a 390x844 phone has the bottom rail on the list and a full-height session with its menu",
    real,
    async () => {
        // Keep the list and menu's phone layout to the pixel. Inside a session the rail has no space of its own.
        await fresh();
        await page.setViewport({ ...VIEWPORTS.mobile, width: 390, height: 844 });
        // Measured at rest: once the fonts are in, and a row that just arrived has risen into its place (a pulse that never
        // ends is not waited for).
        const boxes = (selector: string) =>
            inPage<number[][]>(`
                await document.fonts.ready;
                await Promise.all(
                    document
                        .getAnimations()
                        .filter((each) => each.effect?.getComputedTiming().endTime !== Infinity)
                        .map((each) => each.finished.catch(() => {})),
                );
                return JSON.stringify([...document.querySelectorAll(${JSON.stringify(selector)})]
                    .filter((el) => el.getClientRects().length)
                    .map((el) => {
                        const rect = el.getBoundingClientRect();
                        return [rect.x, rect.y, rect.width, rect.height].map(Math.round);
                    }));
            `);

        // 0.37's phone list: the pins' strip (65 px), then the head, search, and tabs, and 48 px rows. The rail lies along
        // the bottom edge, with 48 px places.
        assert.deepEqual(
            (await boxes(".home-list .session-row > .session"))[0],
            [12, 275, 366, 48],
        );
        assert.deepEqual(await boxes(".mobile-rail .rail-place"), [
            [6, 794, 74, 48],
            [82, 794, 74, 48],
            [158, 794, 74, 48],
            [234, 794, 74, 48],
            [310, 794, 74, 48],
        ]);
        await goTo(first);
        await reach({ path: `/s/${first}` }, "the session");
        assert.ok(await page.waitFor({ selector: '.topbar [aria-label="Menu"]' }));
        assert.deepEqual(await boxes('.topbar [aria-label="Menu"]'), [[342, 2, 44, 44]]);
        assert.equal(
            await inPage<string>(
                `return JSON.stringify(document.querySelector('.topbar [aria-label="Menu"]').innerText.trim())`,
            ),
            "",
        );
        assert.deepEqual(await boxes(".mobile-rail"), []);
        assert.deepEqual(await boxes(".pane"), [[0, 0, 390, 844]]);
        await tap('.topbar [aria-label="Menu"]');
        await reach({ sheet: "menu" }, "the menu");
        // A bottom sheet over the whole width, once it has risen.
        await until(
            async () => JSON.stringify(await boxes(".sheet-host .sheet")) === "[[0,118,390,726]]",
            "the menu's bottom sheet in place",
        );
        assert.deepEqual(await boxes(".mobile-rail"), []);
        assert.deepEqual(await boxes(".pane"), [[0, 0, 390, 844]]);
        await page.evaluate(`(await import("/store.js")).closeSheet()`);
    },
);

/** Reload this tab in safe mode, which loads no theme, so the app's own stylesheets show as they are. */
async function withoutTheme(t: { after: (hook: () => Promise<void>) => void }): Promise<void> {
    t.after(async () => {
        await page.evaluate(`sessionStorage.removeItem("pocket.noext")`);
    });
    await page.evaluate(`sessionStorage.setItem("pocket.noext", "1")`);
    await page.navigate(`${base}/`);
    await until(
        async () =>
            (await inPage<boolean>(
                `return JSON.stringify(document.querySelector("#pocket-theme") === null && document.querySelector(${JSON.stringify(row(first))}) !== null)`,
            )) === true,
        "the session list without a theme",
        20_000,
    );
}

test(
    "Places navigation: with no theme, rail and menu keep their scale at every density",
    real,
    async (t) => {
        await fresh();
        await withoutTheme(t);
        await page.setViewport({ ...VIEWPORTS.desktop, width: 1920, height: 1080 });
        await goTo(first);
        await reach({ path: `/s/${first}` }, "the session");
        assert.ok(await page.waitFor({ selector: ".pane .composer textarea" }));
        await clickNavigation(page, { selector: '.topbar [aria-label="Menu"]' });
        await reach({ sheet: "menu" }, "the menu");

        try {
            // The desktop rail's buttons are as compact as 0.30's 36 px ones, and at least 32 px at every density; the
            // menu's rows keep their 44 px scale.
            for (const [density, height, menuRow] of [
                ["comfortable", "36px", 44],
                ["compact", "34.2px", 40.4],
                ["tight", "32.7px", 37.4],
            ] as const) {
                await page.evaluate(`
                    (await import("/theme.js")).setPrefs({ density: ${JSON.stringify(density)} });
                `);
                const measured = await inPage<{ density: string; minimum: string }>(`
                    const style = getComputedStyle(document.querySelector(".desktop-rail .rail-place"));
                    return JSON.stringify({
                        density: document.documentElement.dataset.density,
                        minimum: style.minHeight,
                    });
                `);

                assert.equal(measured.minimum, height, `${density} rail rows`);
                assert.equal(measured.density, density);
                const scale = await inPage<{
                    rail: number;
                    drawer: number;
                    brand: number;
                    row: number;
                    title: number;
                    label: number;
                }>(`
                    const box = (selector) => document.querySelector(selector).getBoundingClientRect();
                    const style = (selector) => getComputedStyle(document.querySelector(selector));
                    return JSON.stringify({
                        rail: parseFloat(style(".desktop-rail").width),
                        drawer: parseFloat(style(".nav-menu").width),
                        brand: parseFloat(style(".rail-brand").width),
                        row: parseFloat(style(".nav-menu .menu-row").minHeight),
                        title: parseFloat(style(".nav-menu h2").fontSize),
                        label: parseFloat(style(".rail-label").fontSize),
                    });
                `);

                assert.ok(Math.abs(scale.rail - 56) < 0.1);
                assert.ok(Math.abs(scale.drawer - 360) < 0.1, "the session menu's dropdown");
                assert.ok(Math.abs(scale.brand - 32) < 0.1);
                assert.equal(scale.row, menuRow);
                assert.equal(scale.title, 16);
                assert.equal(scale.label, 10);
            }
        } finally {
            await page.evaluate(
                `(await import("/theme.js")).setPrefs({ density: "comfortable" });`,
            );
        }

        // The phone's bottom bar is on the lists, not in a session.
        await page.evaluate(`(await import("/store.js")).navigate(null)`);
        await reach({ path: "/" }, "the session list");
        await page.setViewport({ ...VIEWPORTS.mobile, width: 844, height: 390 });
        assert.ok(await page.waitFor({ selector: ".mobile-rail .rail-place" }));
        const landscape = await inPage<{ visible: number; height: number }>(`
            const buttons = [...document.querySelectorAll(".mobile-rail .rail-place")]
                .filter((el) => el.getClientRects().length);
            return JSON.stringify({
                visible: buttons.length,
                height: Math.min(...buttons.map((el) => el.getBoundingClientRect().height)),
            });
        `);

        assert.equal(landscape.visible, 5, "all destinations remain available on a short screen");
        assert.ok(landscape.height >= 44);

        // Back in the session, with its menu: its places are measured next.
        await goTo(first);
        await reach({ path: `/s/${first}` }, "the session again");
        await page.evaluate(`(await import("/store.js")).openSheet({ type: "menu" })`);
        await reach({ sheet: "menu" }, "the menu again");
        await page.evaluate(`(await import("/theme.js")).setPrefs({ density: "tight" });`);
        await page.setViewport({ ...VIEWPORTS.tablet, width: 1024, height: 768 });
        assert.ok(await page.waitFor({ selector: ".desktop-rail .rail-brand" }));
        assert.ok(await page.waitFor({ selector: ".nav-menu .menu-row" }));
        const touch = await inPage<{ brand: number; nav: number; row: number; tile: number }>(`
            const height = (selector) =>
                parseFloat(getComputedStyle(document.querySelector(selector)).minHeight);
            return JSON.stringify({
                brand: parseFloat(getComputedStyle(document.querySelector(".rail-brand")).height),
                nav: height(".desktop-rail .rail-place"),
                row: height(".nav-menu .menu-row"),
                tile: height(".nav-menu .place"),
            });
        `);

        assert.equal(touch.brand, 44);
        assert.equal(touch.nav, 44);
        assert.equal(touch.row, 44);
        assert.equal(touch.tile, 44);
        const targetHeight = (selector: string) =>
            inPage<number>(
                `return JSON.stringify(document.querySelector(${JSON.stringify(selector)}).offsetHeight)`,
            );

        // Read layout size, not a rectangle scaled by the sheet's entrance animation.
        for (const width of [390, 1024]) {
            await page.setViewport({ ...VIEWPORTS.tablet, width, height: 844 });

            for (const density of ["compact", "tight"]) {
                await page.evaluate(
                    `(await import('/theme.js')).setPrefs({density:${JSON.stringify(density)}})`,
                );
                assert.ok((await targetHeight(".nav-menu .menu-all")) >= 44, "All places");
                assert.ok(
                    (await targetHeight(".nav-menu .sheet-head > .icon-button")) >= 44,
                    "Close",
                );
                await page.evaluate("(await import('/store.js')).openSheet({type:'tools'})");
                assert.ok(await page.waitFor({ selector: ".grouped-menu .tool-place-row .place" }));
                assert.ok(
                    (await targetHeight(".grouped-menu .tool-place-row .place")) >= 44,
                    "Tools",
                );
                await page.evaluate("(await import('/store.js')).openSheet({type:'menu'})");
                assert.ok(await page.waitFor({ selector: ".nav-menu .menu-all" }));
            }
        }

        await clickNavigation(page, { row: "App settings" });
        await reach({ sheet: "menu" }, "App settings");
        await clickNavigation(page, {
            selector: ".nav-menu .menu-group .list-item:first-of-type",
        });
        await reach({ sheet: "appearance" }, "Appearance");
        const sheetControls = await inPage<{ back: number; close: number }>(`
            const size = (selector) => {
                const style = getComputedStyle(document.querySelector(selector));
                return Math.min(parseFloat(style.width), parseFloat(style.height));
            };
            return JSON.stringify({
                back: size(".sheet-back"),
                close: size(".sheet-head > .icon-button"),
            });
        `);

        assert.equal(sheetControls.back, 44);
        assert.equal(sheetControls.close, 44);
    },
);

test(
    "Places navigation: Pocket's own look has a 56 px side rail of 44 px buttons, and 44 px buttons on a phone",
    real,
    async () => {
        await fresh();
        await until(
            async () =>
                (await inPage<boolean>(
                    `return JSON.stringify(document.getElementById("pocket-theme")?.dataset.urls?.includes("/themes/pocket/") === true)`,
                )) === true,
            "Pocket's look is on the page",
        );
        await page.evaluate(`(await import("/theme.js")).setPrefs({ density: "comfortable" });`);
        await page.setViewport({ ...VIEWPORTS.desktop, width: 1920, height: 1080 });
        await goTo(first);
        assert.ok(await page.waitFor({ selector: ".desktop-rail .rail-place" }));
        const side = await inPage<{ rail: number; button: number; brand: number }>(`
            const style = (selector) => getComputedStyle(document.querySelector(selector));
            return JSON.stringify({
                rail: parseFloat(style(".desktop-rail").width),
                button: parseFloat(style(".desktop-rail .rail-place").minHeight),
                brand: parseFloat(style(".rail-brand").height),
            });
        `);

        assert.equal(side.rail, 56);
        assert.equal(side.button, 44);
        assert.ok(side.brand >= 32);
        // The phone's bottom bar is on the lists, not in a session.
        await page.evaluate(`(await import("/store.js")).navigate(null)`);
        await reach({ path: "/" }, "the session list");

        for (const [width, height] of [
            [390, 844],
            [844, 390],
        ] as const) {
            await page.setViewport({ ...VIEWPORTS.mobile, width, height });
            assert.ok(await page.waitFor({ selector: ".mobile-rail .rail-place" }));
            const phone = await inPage<number[]>(`
                return JSON.stringify([...document.querySelectorAll(".mobile-rail .rail-place")]
                    .filter((el) => el.getClientRects().length)
                    .map((el) => el.getBoundingClientRect().height));
            `);

            assert.equal(phone.length, 5, `${width}x${height}: every destination shows`);
            assert.ok(
                phone.every((each) => each >= 44),
                `${width}x${height}: ${JSON.stringify(phone)} are touch targets`,
            );
        }
    },
);

test(
    "Places navigation: the phone's bottom bar opens a modal over the list, and Back closes only it",
    real,
    async () => {
        await fresh();
        const rail = ".mobile-rail";
        const buttons = await inPage<{ name: string; x: number; y: number; height: number }[]>(`
        return JSON.stringify([...document.querySelectorAll('${rail} [data-nav]')]
            .filter(el => el.getClientRects().length).map(el => {
                const rect = el.getBoundingClientRect();
                return { name: el.dataset.nav, x: rect.x, y: rect.y, height: rect.height };
            }));
    `);

        assert.deepEqual(
            buttons.map(({ name }) => name),
            ["sessions", "activity", "tools", "account"],
        );
        assert.ok(
            buttons.every(
                (b, i) =>
                    b.height >= 40 && b.y === buttons[0]!.y && (!i || b.x > buttons[i - 1]!.x),
            ),
        );

        // The rail floats a few pixels over the bottom edge (Pocket's look).
        const railBottom = await inPage<number>(
            `return JSON.stringify(document.querySelector('${rail}').getBoundingClientRect().bottom)`,
        );

        assert.ok(
            railBottom >= VIEWPORTS.mobile.height - 12 &&
                buttons[0]!.y + buttons[0]!.height <= railBottom,
            "the rail is at the bottom edge",
        );

        for (const id of ["activity", "tools", "account"]) {
            const opener = `${rail} [data-nav="${id}"]`;

            await page.click({ selector: opener });
            await reach({ sheet: id, path: "/" }, `the ${id} drawer`);
            assert.ok(await page.waitFor({ selector: '[role="dialog"][aria-modal="true"]' }));
            await page.press("Tab");
            assert.ok(
                await inPage<boolean>(
                    `return JSON.stringify(!!document.activeElement.closest('[role="dialog"]'))`,
                ),
                "Tab stays in the dialog",
            );
            await back();
            await reach({ sheet: null, layers: 0, path: "/" }, "Back closes only the drawer");
        }

        await page.click({ selector: `${rail} [data-nav="sessions"]` });
        await reach({ path: "/" }, "the session list");
        assert.ok(await page.waitFor({ selector: row(first) }));
    },
);

/** Whether the phone's bottom bar shows. */
const railShown = () =>
    inPage<boolean>(`return JSON.stringify(!!document.querySelector(".mobile-rail"))`);

test(
    "on a phone a session has the whole screen: no bottom bar, and the top bar's back arrow brings it back",
    real,
    async () => {
        await fresh();
        assert.equal(await railShown(), true, "the list has the bottom bar");

        // Opened from the list.
        await tap(row(first));
        await reach({ path: `/s/${first}` }, "the conversation");
        assert.ok(await page.waitFor({ selector: ".composer-wrap .composer" }));
        await until(async () => !(await railShown()), "the bottom bar gone");
        assert.equal(
            await inPage<number>(
                `return JSON.stringify(Math.round(innerHeight - document.querySelector(".composer-wrap").getBoundingClientRect().bottom))`,
            ),
            0,
            "the message box reaches the bottom of the screen",
        );
        await tap(".topbar .topbar-back");
        await reach({ path: "/" }, "the session list");
        await until(railShown, "the bottom bar back");

        // Opened from Activity: Back still leads to the list.
        await page.evaluate(`(await import("/store.js")).openSheet({ type: "activity" })`);
        await reach({ sheet: "activity" }, "Activity");
        await page.evaluate(`(await import("/store.js")).navigate(${Number(first)})`);
        await reach({ path: `/s/${first}`, sheet: null }, "the conversation from Activity");
        await until(async () => !(await railShown()), "no bottom bar");
        await tap(".topbar .topbar-back");
        await reach({ path: "/" }, "the session list from Activity's session");
        await until(railShown, "the bottom bar back after Activity");

        // A subagents board in the session's place has the whole screen too.
        await goTo(first);
        await reach({ path: `/s/${first}` }, "the conversation again");
        await page.evaluate(`(await import("/store.js")).openSheet({ type: "running" })`);
        assert.ok(await page.waitFor({ selector: ".running-board" }));
        assert.equal(await railShown(), false, "no bottom bar over a board in a session");

        // A fresh load straight into the session's address: no bar, and Back reaches the list.
        await page.navigate(`${base}/s/${first}`);
        assert.ok(await page.waitFor({ selector: ".composer-wrap .composer" }));
        assert.equal(await railShown(), false, "no bottom bar on a direct load");
        await tap(".topbar .topbar-back");
        await reach({ path: "/" }, "the session list from a direct load");
        assert.ok(await page.waitFor({ selector: row(first) }));
        await until(railShown, "the bottom bar on the list after a direct load");

        // A wide screen keeps its rail beside the session.
        await page.setViewport({ ...VIEWPORTS.desktop, width: 1280, height: 800 });
        await goTo(first);
        assert.ok(await page.waitFor({ selector: ".desktop-rail [data-nav]" }));
        assert.equal(await railShown(), false, "no bottom bar on a desktop");
    },
);

for (const size of ["desktop", "mobile"] as const) {
    test(
        `Places navigation: Escape from Appearance restores App settings on ${size}`,
        real,
        async () => {
            await fresh();
            await page.setViewport(VIEWPORTS[size]);
            await page.evaluate(`(await import('/store.js')).openSheet({ type: 'appearance' })`);
            await reach({ sheet: "appearance", layers: 1 }, "standalone Appearance");
            await page.press("Escape");
            await reach({ sheet: null, layers: 0 }, "Escape closes standalone Appearance");

            await clickNavigation(page, { selector: '[data-nav="account"]' });
            await clickNavigation(page, { label: "App settings" });
            assert.ok(await page.waitFor({ selector: '.nav-menu[aria-label="App settings"]' }));
            await clickNavigation(page, {
                selector: ".nav-menu .menu-group .list-item:first-of-type",
            });
            await reach({ sheet: "appearance", layers: 3 }, "Appearance from Account");
            await page.press("Escape");
            await reach({ sheet: "menu", layers: 2 }, "Back to App settings");
            await until(
                () =>
                    inPage<boolean>(`const button = document.activeElement;
            return JSON.stringify(!!button.closest('.nav-menu[aria-label="App settings"]') &&
                button.matches('button') && button.firstElementChild?.textContent === 'Appearance');`),
                "the Appearance row regains focus",
            );
        },
    );
}

test(
    "Places navigation: a scoped viewer sees Find but no file tools or owner controls",
    real,
    async () => {
        const viewer = app.config.addUser("Navigation reader", "viewer", [String(first)]);
        const guests = new Browsers({
            dataDir: mkdtempSync(join(root, "places-viewer-")),
            load: async () => undefined,
            save: () => {},
        });

        try {
            const guest = await guests.open(1);
            const places = async () =>
                JSON.parse(
                    await guest.evaluate(
                        `return JSON.stringify([...document.querySelectorAll('.nav-menu .place')].map(el => el.dataset.place))`,
                    ),
                ) as string[];

            await guest.setViewport(VIEWPORTS.mobile);
            await guest.navigate(`${base}/login?token=${encodeURIComponent(viewer.token)}`);
            await guest.navigate(`${base}/s/${first}`);
            assert.ok(await guest.waitFor({ selector: '.topbar [aria-label="Menu"]' }));
            await guest.click({ selector: '.topbar [aria-label="Menu"]' });
            assert.ok(await guest.waitFor({ selector: '.nav-menu .place[data-place="find"]' }));
            assert.deepEqual(await places(), ["browser", "artifacts", "find", "peeks"]);
            await clickNavigation(guest, { selector: ".nav-menu .menu-all" });
            assert.ok(
                await guest.waitFor({ selector: '.nav-menu .place[data-place="artifacts"]' }),
            );

            for (const id of ["files", "changes", "pip"]) {
                assert.ok(!(await places()).includes(id), `no ${id} for the viewer`);
            }

            await guest.press("Escape");
            await clickNavigation(guest, { label: "App settings" });
            assert.ok(await guest.waitFor({ selector: '.nav-menu[aria-label="App settings"]' }));
            const settings = await guest.evaluate(
                `return document.querySelector('.nav-menu').innerText`,
            );

            assert.match(settings, /Appearance/);
            assert.doesNotMatch(settings, /Providers|Restart server|Refresh models/);
        } finally {
            await guests.closeAll({ final: true });
            app.config.removeUser(viewer.user.id);
        }
    },
);

test("local Markdown file links use the viewer", real, async () => {
    writeFileSync(join(work, "web.env"), "PORT=3000\n");

    const linked = await newSession(app);

    await say(
        app,
        linked,
        [
            "[web.env](web.env)",
            "[Website](https://example.com/web.env)",
            "[Unsafe](javascript:alert%281%29)",
            '<a href="https://example.com" data-path="web.env">Forged</a>',
        ].join("\n\n"),
    );
    await fresh();
    await goTo(linked);
    await reach({ path: `/s/${linked}` }, "the reply with file links");
    await until(
        async () =>
            (await inPage<boolean>(
                `return JSON.stringify(document.querySelector('.reply .md a[data-path="web.env"]') !== null)`,
            )) === true,
        "the rendered links",
    );
    const links = await inPage<
        Record<string, { path: string | null; target: string | null; href: string | null }>
    >(`
        return JSON.stringify(Object.fromEntries(
            [...document.querySelectorAll(".reply .md a")].map((link) => [link.textContent, {
                path: link.getAttribute("data-path"),
                target: link.getAttribute("target"),
                href: link.getAttribute("href"),
            }]),
        ));
    `);

    assert.equal(links["web.env"]?.path, "web.env");
    assert.equal(links["web.env"]?.target, null, "local links stay in the app");

    for (const label of ["Website", "Unsafe", "Forged"]) {
        assert.equal(links[label]?.path, null, `${label} stays outside the file viewer`);
    }

    assert.equal(links.Unsafe?.href, null, "unsafe schemes are still stripped");
    await page.evaluate(`document.querySelector('.reply .md a[data-path="web.env"]').focus()`);
    await page.press("Enter");
    await reach({ sheet: "file", layers: 1 }, "the file opened by keyboard");
    await until(
        async () =>
            (await inPage<boolean>(
                `return JSON.stringify(document.querySelector(".file-viewer")?.textContent.includes("PORT=3000") === true)`,
            )) === true,
        "the environment file contents",
    );
});

test("failed replies show the stored message time", real, async () => {
    const id = await newSession(app);

    await say(app, id, "fail please");
    await fresh();
    await goTo(id);
    await until(
        () =>
            inPage<boolean>(`
                // 0.35: a heading, then the provider's words.
                const error = document.querySelector(".reply .error-box > strong + div");
                return JSON.stringify(error?.textContent === "Scripted request failed.");
            `),
        "the failed reply",
    );

    const times = await inPage<{ shown: string[]; expected: string }>(`
        const { store } = await import("/store.js");
        const { fromServer } = await import("/seen.js");
        const entry = [...store.state.view.entries.values()].find(entry => entry.stopReason === "error");
        const row = document.querySelector(".reply .error-box + .answer-actions");

        return JSON.stringify({
            shown: [...(row?.querySelectorAll("time") ?? [])].map(time => time.dateTime),
            expected: new Date(fromServer(entry.at)).toISOString(),
        });
    `);

    assert.deepEqual(times.shown, [times.expected], "the error shows its stored message time");
});

test("completed replies show stored message times across providers", real, async () => {
    await fresh();
    await goTo(first);
    await until(
        () =>
            inPage<boolean>(`
                return JSON.stringify((await import("/store.js")).store.state.view.conversation?.id === ${first});
            `),
        "the session view",
    );
    const expected = await inPage<{ text: string; dateTime: string; title: string }[]>(`
        const { store } = await import("/store.js");
        const { fromServer } = await import("/seen.js");
        const today = new Date().setHours(10, 30, 0, 0);
        const earlier = new Date(2020, 0, 2, 10, 30).getTime();
        const entries = [
            { id: 900101, kind: "assistant", provider: "anthropic", stopReason: "stop", at: today,
                blocks: [{ type: "text", text: "Today's answer." }] },
            { id: 900102, kind: "assistant", provider: "openai", stopReason: "stop", at: earlier,
                blocks: [{ type: "text", text: "An older answer." }] },
            { id: 900103, kind: "assistant", provider: "google", stopReason: "stop",
                blocks: [{ type: "text", text: "An answer without a timestamp." }] },
            { id: 900104, kind: "assistant", provider: "anthropic", stopReason: "toolUse", at: today,
                blocks: [{ type: "text", text: "An intermediate step." }] },
            { id: 900105, kind: "assistant", provider: "custom", stopReason: "stop", at: today,
                blocks: [
                    { type: "text", text: "Before thinking." },
                    { type: "thinking", text: "Thinking." },
                    { type: "text", text: "After thinking." },
                ] },
        ];

        store.set({ view: { ...store.state.view,
            entries: new Map(entries.map(entry => [entry.id, entry])),
            order: entries.map(entry => entry.id),
        } });

        return JSON.stringify([today, earlier, today].map((at, index) => {
            const date = new Date(fromServer(at));
            const time = date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

            return {
                text: index === 1
                    ? date.toLocaleDateString([], { month: "short", day: "numeric" }) + " " + time
                    : time,
                dateTime: date.toISOString(),
                title: date.toLocaleString(),
            };
        }));
    `);

    for (const viewport of [VIEWPORTS.mobile, VIEWPORTS.desktop]) {
        await page.setViewport(viewport);
        await until(
            () =>
                inPage<boolean>(`
                    return JSON.stringify(document.querySelectorAll(".reply").length === 6);
                `),
            "completed and intermediate replies rendered",
        );
        const shown = await inPage<typeof expected>(`
            return JSON.stringify([...document.querySelectorAll(".reply time")].map(time => ({
                text: time.textContent,
                dateTime: time.dateTime,
                title: time.title,
            })));
        `);

        assert.deepEqual(shown, expected, "one timestamp per completed answer with a stored time");
        assert.equal(
            await inPage<boolean>(`
                return JSON.stringify([...document.querySelectorAll(".reply time")].every(time => {
                    const bounds = time.getBoundingClientRect();

                    return bounds.width > 0 && bounds.right <= innerWidth && getComputedStyle(time).opacity === "1";
                }));
            `),
            true,
            "timestamps remain visible without hovering and fit the viewport",
        );
    }

    await page.evaluate(`(await import("/store.js")).openSheet({ type: "appearance" })`);
    await until(
        () =>
            inPage<boolean>(`
                return JSON.stringify(document.querySelector('.slot-layout[data-slot="reply"]') !== null);
            `),
        "reply layout controls",
    );

    try {
        assert.equal(
            await inPage<boolean>(`
                return JSON.stringify(document.querySelector('[aria-label="Show Message time"]') !== null);
            `),
            true,
            "message time is a configurable reply-slot item",
        );
        await tap('[aria-label="Show Message time"]');
        await until(
            () =>
                inPage<boolean>(`
                    return JSON.stringify(document.querySelectorAll(".reply time").length === 0);
                `),
            "message times hidden without hiding the reply actions",
        );
        assert.equal(
            await inPage<boolean>(`
                return JSON.stringify(document.querySelector(".reply .reaction-host") !== null);
            `),
            true,
        );
        await tap('[aria-label="Show Message time"]');
        await until(
            () =>
                inPage<boolean>(`
                    return JSON.stringify(document.querySelectorAll(".reply time").length === 3);
                `),
            "message times restored",
        );
        await tap('[aria-label="Move Message time later"]');
        await until(
            () =>
                inPage<boolean>(`
                    const actions = document.querySelector(".answer-actions");

                    return JSON.stringify(actions.firstElementChild.matches(".reaction-host") &&
                        actions.children[1].tagName === "TIME" &&
                        actions.lastElementChild.textContent.trim() === "More");
                `),
            "message time moved after React, with More still last",
        );
    } finally {
        await page.evaluate(`
            (await import("/slots.js")).resetSlot("reply");
            (await import("/store.js")).closeSheet();
        `);
    }
});

test(
    "on a phone, an invite lasts as long as chosen, and the one it replaces ends",
    real,
    async () => {
        const lifetime = '.sheet [aria-label="Invite expires in"]';
        const choices = JSON.stringify(`${lifetime} button`);
        const code = () =>
            inPage<string | null>(
                `return JSON.stringify(document.querySelector(".invite-code-value")?.textContent.replace(/\\s/g, "") ?? null)`,
            );
        const status = async (invite: string | null) =>
            (await fetch(`${base}/join/${invite}`)).status;

        await fresh();
        await page.evaluate(`(await import("/store.js")).openSheet({ type: "invite" })`);
        await until(async () => (await code()) !== null, "the first invite");
        const first = await code();

        const pick = (label: string) =>
            page.evaluate(
                `[...document.querySelectorAll(${choices})].find((each) => each.textContent.trim() === ${JSON.stringify(label)}).click()`,
            );

        await pick("1 week");
        await until(async () => ![null, first].includes(await code()), "the week's invite");
        const week = await code();

        assert.equal(await status(week), 200);
        await until(async () => (await status(first)) === 410, "the 15 minutes' invite, ended");

        // The sheet invites someone new only: it has no box that signs in a device of the owner's (that is in People).
        assert.equal(
            await inPage<number>(
                `return JSON.stringify(document.querySelectorAll('.sheet input[type="checkbox"]').length)`,
            ),
            0,
        );

        // A month is the longest. Its button fits the phone's row beside the others, and the sheet says how long.
        assert.deepEqual(
            await inPage<string[]>(
                `return JSON.stringify([...document.querySelectorAll(${choices})].map((each) => each.textContent.trim()))`,
            ),
            ["15 min", "1 hour", "1 day", "1 week", "1 month"],
        );
        await pick("1 month");
        await until(async () => ![null, week].includes(await code()), "the month's invite");
        const month = await code();

        assert.equal(await status(month), 200);
        await until(async () => (await status(week)) === 410, "the week's invite, ended");
        assert.deepEqual(
            await inPage<{ said: boolean; rows: number; fits: boolean }>(`
                const last = [...document.querySelectorAll(${choices})];
                const sheet = document.querySelector(".sheet").getBoundingClientRect();
                const boxes = last.map((each) => each.getBoundingClientRect());

                return JSON.stringify({
                    said: document.querySelector(".sheet").textContent.includes("It works once and expires in a month."),
                    rows: new Set(boxes.map((each) => Math.round(each.top))).size,
                    fits: boxes.every((each) => each.left >= sheet.left && each.right <= sheet.right),
                });
            `),
            { said: true, rows: 1, fits: true },
        );

        await pick("1 day");
        await until(async () => ![null, month].includes(await code()), "the day's invite");
        const day = await code();

        await until(async () => (await status(month)) === 410, "the month's invite, ended");
        await pick("1 week");
        await until(async () => ![null, day].includes(await code()), "a week's invite again");
        const week2 = await code();

        // Every invite starts as a viewer: the sheet offers no choice of what they can do.
        assert.deepEqual(
            await inPage<string[]>(
                `return JSON.stringify([...document.querySelectorAll(".sheet .segmented button")].map((each) => each.textContent.trim()).filter((label) => label === "Steer" || label === "View only"))`,
            ),
            [],
        );

        // Not for a frame does the sheet show an invite made for other settings: 1 hour shows no invite for a week.
        await page.evaluate(`
            window.frames = [];
            const watch = () => {
                const on = document.querySelector(${JSON.stringify(`${lifetime} .on`)})?.textContent.trim() ?? "";
                const code = document.querySelector(".invite-code-value")?.textContent.replace(/\\s/g, "");

                window.frames.push([on, code ?? null]);

                if (window.frames.length < 60) {
                    requestAnimationFrame(watch);
                }
            };

            requestAnimationFrame(watch);
            [...document.querySelectorAll(${choices})].find((each) => each.textContent.trim() === "1 hour").click();
        `);
        await until(async () => ![null, week2].includes(await code()), "the hour's invite");
        const frames = await inPage<[string, string | null][]>(
            `return JSON.stringify(window.frames)`,
        );

        assert.ok(
            !frames.some(([on, shown]) => on === "1 hour" && shown === week2),
            "no frame shows the week's invite under 1 hour",
        );
        const hour = await code();

        // New invite makes another and leaves the one before working; closing leaves the last one working.
        await tap(".sheet .button.wide:last-of-type");
        await until(async () => ![null, hour].includes(await code()), "another invite");
        const another = await code();

        assert.equal(await status(hour), 200, "the one before New invite still works");
        await back();
        await reach({ sheet: null, layers: 0 }, "closed");
        assert.equal(await status(another), 200, "the last one shown still works");
    },
);

/** A compacted view can keep recent entries whose ids also occur before its summary. */
async function compactedView(): Promise<void> {
    await fresh();
    await goTo(first);
    await until(
        async () =>
            await inPage<boolean>(`
                return JSON.stringify((await import("/store.js")).store.state.view.conversation?.id === ${first});
            `),
        "the session view",
    );
    await page.evaluate(`
        const { store, actions } = await import("/store.js");
        const retained = { id: 900001, kind: "user", text: "retained message", images: 0, at: Date.now() };
        const summary = { id: 900002, kind: "compaction", summary: "Earlier messages" };

        window.earlierEntries = [retained];
        actions.history = async () => window.earlierEntries;
        store.set({ view: { ...store.state.view,
            entries: new Map([[summary.id, summary], [retained.id, retained]]),
            order: [summary.id, retained.id],
        } });
    `);
    await until(
        async () =>
            await inPage<boolean>(`
                return JSON.stringify([...document.querySelectorAll(".transcript button")]
                    .some(each => each.textContent === "Show earlier messages"));
            `),
        "earlier history available",
    );
}

test("a long open group draws its newest steps, and shows the rest when asked", real, async () => {
    await fresh();
    await goTo(first);
    await until(
        async () =>
            await inPage<boolean>(`
                return JSON.stringify((await import("/store.js")).store.state.view.conversation?.id === ${first});
            `),
        "the session view",
    );
    // A person's message, then a run of Pi's alone: 30 answers that each call a tool, and a result for each.
    await page.evaluate(`
        const { store } = await import("/store.js");
        const entries = [{ id: 910000, kind: "user", text: "go", images: 0, at: Date.now() }];

        for (let n = 1; n <= 30; n++) {
            entries.push({ id: 910000 + n * 2, kind: "assistant", stopReason: "toolUse", at: Date.now(),
                blocks: [{ type: "toolCall", id: "call" + n, name: "bash", args: { command: "echo " + n } }] });
            entries.push({ id: 910001 + n * 2, kind: "toolResult", callId: "call" + n, text: String(n), at: Date.now() });
        }

        store.set({ view: { ...store.state.view,
            entries: new Map(entries.map((entry) => [entry.id, entry])),
            order: entries.map((entry) => entry.id),
        } });
    `);
    const timeline = () =>
        inPage<{ steps: number; earlier: string | null }>(`
            const timeline = document.querySelector(".transcript .activity.open .timeline");

            return JSON.stringify({
                steps: timeline?.querySelectorAll(":scope > :not(.timeline-earlier)").length ?? 0,
                earlier: timeline?.querySelector(".timeline-earlier")?.textContent.trim() ?? null,
            });
        `);

    await until(async () => (await timeline()).steps > 0, "the open group");
    assert.deepEqual(await timeline(), { steps: 24, earlier: "Show 6 earlier steps" });
    await tap(".transcript .timeline-earlier");
    await until(async () => (await timeline()).steps === 30, "all 30 steps");
    assert.equal((await timeline()).earlier, null);
});

test("Keep activity folded opens and folds groups already on screen", real, async () => {
    await fresh();
    await goTo(first);
    await until(
        async () =>
            await inPage<boolean>(`
                return JSON.stringify((await import("/store.js")).store.state.view.conversation?.id === ${first});
            `),
        "the session view",
    );
    // The newest turn: a person's message, then one call of Pi's and its result.
    await page.evaluate(`
        const { store } = await import("/store.js");
        const entries = [
            { id: 920000, kind: "user", text: "go", images: 0, at: Date.now() },
            { id: 920001, kind: "assistant", stopReason: "toolUse", at: Date.now(),
                blocks: [{ type: "toolCall", id: "fold1", name: "bash", args: { command: "echo 1" } }] },
            { id: 920002, kind: "toolResult", callId: "fold1", text: "1", at: Date.now() },
        ];

        store.set({ view: { ...store.state.view,
            entries: new Map(entries.map((entry) => [entry.id, entry])),
            order: entries.map((entry) => entry.id),
        } });
    `);
    const groupOpen = () =>
        inPage<boolean | null>(`
            const group = document.querySelector(".transcript .activity");

            return JSON.stringify(group === null ? null : group.classList.contains("open"));
        `);
    const fold = (on: boolean) =>
        page.evaluate(`(async () => {
            (await import("/theme.js")).setPrefs({ foldActivity: ${on} });
        })()`);

    await until(async () => (await groupOpen()) === true, "the group, open by default");

    try {
        // Without a redraw, the group keeps the state it was drawn with until a reload.
        await fold(true);
        await until(
            async () => (await groupOpen()) === false,
            "the group folds with the switch on",
        );
        await fold(false);
        await until(
            async () => (await groupOpen()) === true,
            "the group opens with the switch off",
        );
    } finally {
        await fold(false);
    }
});

test("an open activity group draws a thought step", real, async () => {
    await fresh();
    await goTo(first);
    await until(
        async () =>
            await inPage<boolean>(`
                return JSON.stringify((await import("/store.js")).store.state.view.conversation?.id === ${first});
            `),
        "the session view",
    );
    await page.evaluate(`
        const { store } = await import("/store.js");
        const blocks = [{ type: "thinking", text: "Hmm." },
            { type: "toolCall", id: "think1", name: "bash", args: { command: "echo 1" } }];
        const entries = [{ id: 930000, kind: "user", text: "go", images: 0, at: Date.now() },
            { id: 930001, kind: "assistant", stopReason: "toolUse", at: Date.now(), blocks },
            { id: 930002, kind: "toolResult", callId: "think1", text: "1", at: Date.now() }];

        store.set({ view: { ...store.state.view,
            entries: new Map(entries.map((entry) => [entry.id, entry])),
            order: entries.map((entry) => entry.id),
        } });
    `);
    await until(
        async () =>
            await inPage<boolean>(
                `return JSON.stringify(!!document.querySelector('.activity.open [data-part="thinking"]'))`,
            ),
        "the thought step in the open group",
    );
});

test(
    "a folded group keeps a lesson that waits in sight, as a card or a badge, until it is decided",
    real,
    async () => {
        // A real run: the model calls the memory tool, and the server stores and sends the call and its result.
        const id = await newSession(app);

        await fresh();
        await goTo(id);
        await app.commands.submit(id, owner(app), {
            text: "remember Folded lesson that waits.",
            requestId: "fold-lesson-1",
        });
        await until(
            async () => (await modelTexts(app, id)).join().includes("echo:"),
            "the run that saved the lesson",
            20_000,
        );
        // A later turn: the group is no longer the newest, so it folds.
        await app.commands.submit(id, owner(app), { text: "again", requestId: "fold-lesson-2" });
        await until(
            async () => (await modelTexts(app, id)).join().includes("echo: again"),
            "the later turn",
            20_000,
        );

        const lesson = (await app.memory.view(id, owner(app))).lessons.find(
            (each) => each.text === "Folded lesson that waits.",
        )!;

        assert.equal(lesson.pending, true);

        const shown = () =>
            inPage<{ open: boolean; cards: string[]; badge: string | null }>(`
            const group = document.querySelector(".activity");

            return JSON.stringify({
                open: group?.classList.contains("open") ?? false,
                cards: [...document.querySelectorAll(".activity > .activity-lessons .lesson-text")]
                    .map((each) => each.textContent),
                badge: document.querySelector(".activity-head .activity-lessons-badge")?.textContent.trim() ?? null,
            });
        `);
        const setLook = (value: string) =>
            page.evaluate(`(async () => {
            (await import("/theme.js")).setPrefs({ foldedLessons: "${value}" });
        })()`);

        try {
            await until(async () => {
                const now = await shown();

                return !now.open && now.cards.join() === "Folded lesson that waits.";
            }, "the folded group, with the lesson's card under its line");
            await setLook("badge");
            await until(async () => {
                const now = await shown();

                return now.cards.length === 0 && now.badge === "1 lesson waits";
            }, "the badge on the line instead of the card");
            // Opened, the card shows at its step alone.
            await tap(".activity-head");
            await until(async () => {
                const now = await shown();

                return now.open && now.badge === null && now.cards.length === 0;
            }, "the open group, without the badge");
            await tap(".activity-head");
            await setLook("card");
            await until(async () => (await shown()).cards.length === 1, "the card again");
            // Decided elsewhere: the server's word takes it away, with no polling.
            await app.memory.change(
                id,
                work,
                { userId: owner(app).id, byPi: false, name: "Owner" },
                lesson.id,
                "approve",
                { text: lesson.text },
            );
            await until(async () => {
                const now = await shown();

                return now.cards.length === 0 && now.badge === null;
            }, "no card once the lesson is approved");
        } finally {
            await setLook("card");
            // The tests after this one count the project's lessons.
            await app.memory
                .change(
                    id,
                    work,
                    { userId: owner(app).id, byPi: false, name: "Owner" },
                    lesson.id,
                    "remove",
                )
                .catch(() => undefined);
        }
    },
);

test(
    "a lesson named by two calls shows at the newest by default, and at both with newestOnly off",
    real,
    async () => {
        const id = await newSession(app);

        // Each turn ends with Pi's words: after a memory call, the echo of its result.
        const turn = async (text: string, requestId: string, ends: string) => {
            await app.commands.submit(id, owner(app), { text, requestId });
            await until(
                async () => (await modelTexts(app, id)).join().includes(ends),
                `the turn "${text}"`,
                20_000,
            );
        };

        await fresh();
        await goTo(id);
        await turn("remember Twice named lesson.", "twice-1", "echo: Saved [");

        const lesson = (await app.memory.view(id, owner(app))).lessons.find(
            (each) => each.text === "Twice named lesson.",
        )!;

        // Pi changes it while it waits: the same lesson, a second call.
        await turn(
            `relesson ${lesson.id} Twice named lesson, changed.`,
            "twice-2",
            "echo: Updated [",
        );
        await turn("again", "twice-3", "echo: again");

        const cards = () =>
            inPage<number>(
                `return JSON.stringify(document.querySelectorAll(".activity .lesson-call.waiting").length)`,
            );
        const newestOnly = (on: boolean) =>
            page.evaluate(`(async () => {
                (await import("/transcript.js")).LESSON_CARDS.newestOnly = ${on};
                const { store } = await import("/store.js");

                store.set({ memoryRev: (store.state.memoryRev ?? 0) + 1 });
            })()`);

        try {
            // By default (on since the live trial), the newest call alone shows the card.
            await until(async () => (await cards()) === 1, "one card, at the newest call");
            assert.equal(
                await inPage<string>(`
                    const groups = [...document.querySelectorAll(".activity")];

                    return JSON.stringify(groups.findIndex((each) => each.querySelector(".lesson-call.waiting")) === groups.length - 1 ? "newest" : "older");
                `),
                "newest",
            );
            await newestOnly(false);
            await until(async () => (await cards()) === 2, "a card under each folded group");
        } finally {
            await newestOnly(true);
            await app.memory
                .change(
                    id,
                    work,
                    { userId: owner(app).id, byPi: false, name: "Owner" },
                    lesson.id,
                    "remove",
                )
                .catch(() => undefined);
        }
    },
);

test("earlier history does not repeat a message kept after compaction", real, async () => {
    await compactedView();
    await page.evaluate(`
        [...document.querySelectorAll(".transcript button")]
            .find(each => each.textContent === "Show earlier messages").click();
    `);
    await until(
        async () =>
            await inPage<boolean>(
                `return JSON.stringify(document.querySelector(".history") !== null)`,
            ),
        "earlier history shown",
    );
    assert.equal(
        await inPage<number>(
            `return JSON.stringify(document.querySelectorAll("#entry-900001").length)`,
        ),
        1,
    );
});

test("a late earlier-history response stays out of another conversation", real, async () => {
    const other = await newSession(app);

    await compactedView();
    await page.evaluate(`
        (await import("/store.js")).actions.history = () => new Promise(resolve => window.finishHistory = resolve);
        [...document.querySelectorAll(".transcript button")]
            .find(each => each.textContent === "Show earlier messages").click();
    `);
    await goTo(other);
    await reach({ path: `/s/${other}` }, "the other conversation");
    await page.evaluate(`
        window.finishHistory(window.earlierEntries);
        await new Promise(resolve => requestAnimationFrame(resolve));
    `);
    assert.equal(
        await inPage<unknown>(
            `return JSON.stringify((await import("/store.js")).store.state.history)`,
        ),
        null,
    );
});

/** PiP closed and forgotten in this tab, so the tests after start without it. */
async function noPip(): Promise<void> {
    await page.evaluate(`
        (await import("/pip.js")).closePip();
        sessionStorage.removeItem("pocket.pip");
        (await import("/person-storage.js")).personStorage.set("pip.draft", null);
    `);
    await until(
        async () =>
            (await inPage<boolean>(
                `return JSON.stringify(document.querySelector(".pip-panel") === null)`,
            )) === true,
        "PiP's panel, gone",
    );
}

test(
    "/pip with words that cannot be sent leaves them in PiP's box, after its draft",
    real,
    async () => {
        await fresh();
        await page.setViewport(VIEWPORTS.desktop);
        await page.evaluate(`
        (await import("/person-storage.js")).personStorage.set("pip.draft", "a draft");
        // Not tried again here: as after its 90 seconds, the words are given back.
        (await import("/outbox.js")).sendLimits.waits = [1e6];
        const fetched = window.fetch;
        window.fetch = (url, init) =>
            String(url).endsWith("/submit") ? Promise.reject(new TypeError("offline")) : fetched(url, init);
        // Awaited: a promise the script leaves behind can be collected before it settles, which fails the call.
        await (await import("/pip.js")).askPip("hello pip");
    `);
        await until(
            async () =>
                (await inPage<string | null>(
                    `return JSON.stringify(document.querySelector(".pip-composer textarea")?.value ?? null)`,
                )) === "a draft\n\nhello pip",
            "the words, back in PiP's box after the draft",
        );
        await noPip();
    },
);

test(
    "a streamed update draws only the answer's last block, and not the session list",
    real,
    async () => {
        await fresh();
        // Wide, where the sidebar's list shows beside the session: a phone in a session draws no list at all.
        await page.setViewport(VIEWPORTS.desktop);
        await goTo(first);
        await reach({ path: `/s/${first}` }, "the session");
        await until(
            async () =>
                (await inPage<boolean>(
                    `return JSON.stringify((await import("/store.js")).store.state.view.conversation?.id === ${Number(first)})`,
                )) === true,
            "its view",
        );
        const drawn = await inPage<{
            kept: boolean;
            text: string;
            quiet: number;
            same: number;
            listed: string[];
            image: string | null;
        }>(`
        const { h, options, render } = await import("preact");
        const { Markdown } = await import("/ui.js");
        const { store } = await import("/store.js");
        const { browserModuleState } = await import("/extension-ui.js");
        const settle = () => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)));
        const box = document.createElement("div");

        // Extensions' browser modules load after the list shows, and each one that finishes draws every row again
        // (extensionsRev): not what this measures. Under load that comes late, so wait for them first.
        while (store.state.server.ui.some((each) => {
            const status = browserModuleState(each.module)?.status;

            return status !== "ready" && status !== "failed";
        })) {
            await new Promise((resolve) => setTimeout(resolve, 20));
        }

        await settle();
        await settle();
        render(h(Markdown, { text: "First block.\\n\\n![x](a.png)\\n\\nSecond", cache: false }), box);
        const first = box.querySelector("p");

        render(h(Markdown, { text: "First block.\\n\\n![x](a.png)\\n\\nSecond, longer", cache: false }), box);
        let rows = [];
        const diffed = options.diffed;
        const now = Date.now;
        const at = now();

        let quiet = 0;
        let same = 0;
        let listed = [];

        // The row's time-ago label must not change between draws. Start from rows drawn at this time.
        Date.now = () => at;

        try {
            store.set((state) => ({ extensionsRev: state.extensionsRev + 1 }));
            await Promise.resolve();
            options.diffed = (vnode) => {
                if (vnode.type?.name === "SessionRow") {
                    rows.push(vnode.props.session.title ?? "");
                }

                diffed?.(vnode);
            };

            // app.js draws at the next microtask. Waiting for a frame and timer also counts draws from the live
            // connection and the minute clock, which are not changes to the view under test.
            store.set((state) => ({ view: { ...state.view } }));
            await Promise.resolve();
            quiet = rows.length;

            // The same sessions in a new list: no row has anything new to show.
            store.set((state) => ({ sessions: [...state.sessions] }));
            await Promise.resolve();
            same = rows.length - quiet;

            rows = [];
            // One session renamed: its row, and no other.
            store.set((state) => ({
                sessions: state.sessions.map((session) =>
                    session.id === ${Number(first)} ? { ...session, title: "Renamed here" } : session,
                ),
            }));
            await Promise.resolve();
            listed = rows;
        } finally {
            options.diffed = diffed;
            Date.now = now;
        }

        return JSON.stringify({ kept: box.querySelector("p") === first, text: box.textContent, quiet, same, listed, image: box.querySelector("img")?.getAttribute("src") ?? null });
    `);

        assert.ok(drawn.kept, "the first block stays as it was drawn");
        assert.match(drawn.text, /Second, longer/, "the last block grows");
        assert.match(drawn.image ?? "", /^\/api\//, "an image path points at the server");
        assert.equal(drawn.quiet, 0, "a new view leaves the session list alone");
        assert.equal(drawn.same, 0, "the same sessions again draw no row");
        assert.deepEqual(drawn.listed, ["Renamed here"], "a changed session draws its row alone");
    },
);

test("a reconnect that brings the same data keeps it, and draws no session row", real, async () => {
    await fresh();

    const after = await inPage<{ same: string[]; rows: number }>(`
        const { options } = await import("preact");
        const { connect, store } = await import("/store.js");
        const settle = () => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)));
        const { browserModuleState } = await import("/extension-ui.js");
        // Extensions' browser modules load after the list shows, and each one that finishes draws every row again
        // (extensionsRev). A module goes on after that too: the Updates module asks the server for its status and
        // updates its menu entry whenever the answer comes, which under load is any time. That is theirs, not the
        // reconnect's, so the count below ignores a draw whose only new prop is extensionsRev.
        const loading = () => store.state.server.ui.some((each) => {
            const status = browserModuleState(each.module)?.status;

            return status !== "ready" && status !== "failed";
        });

        while (loading()) {
            await new Promise((resolve) => setTimeout(resolve, 20));
        }

        await settle();
        await settle();

        // Every row's props as they are now: draw them all once with a new extensionsRev, and keep what each row got.
        const baseline = new Map();
        const early = options.diffed;

        options.diffed = (vnode) => {
            if (vnode.type?.name === "SessionRow") {
                baseline.set(vnode.props.session.id, { ...vnode.props });
            }

            early?.(vnode);
        };
        store.set((state) => ({ extensionsRev: state.extensionsRev + 1 }));
        await settle();
        await settle();
        options.diffed = early;

        if (baseline.size === 0) {
            throw new Error("no session row drew for the baseline");
        }

        const keys = ["me", "models", "guard", "server", "themeList", "folderFavorites", "sessions"];
        const before = Object.fromEntries(keys.map((key) => [key, store.state[key]]));
        const stream = store.state.streamId;
        const Source = window.EventSource;
        let rows = 0;
        let received;
        const listed = new Promise((resolve) => (received = resolve));
        const diffed = options.diffed;

        options.diffed = (vnode) => {
            if (vnode.type?.name === "SessionRow") {
                const was = baseline.get(vnode.props.session.id);
                const props = Object.keys(vnode.props);

                // A draw counts unless extensionsRev is new and every other prop is the one it had.
                rows +=
                    was !== undefined &&
                    vnode.props.extensionsRev !== was.extensionsRev &&
                    props.every((key) => key === "extensionsRev" || vnode.props[key] === was[key])
                        ? 0
                        : 1;
            }

            diffed?.(vnode);
        };
        // The reconnect's own list must arrive before identity and draws are checked.
        window.EventSource = class extends Source {
            constructor(url) {
                super(url);
                this.addEventListener("sessions", received, { once: true });
            }
        };

        try {
            connect();
            await listed;
            await settle();
        } finally {
            window.EventSource = Source;
            options.diffed = diffed;
        }

        if (store.state.streamId === stream) {
            throw new Error("the reconnect did not receive a new stream");
        }

        return JSON.stringify({ same: keys.filter((key) => store.state[key] !== before[key]), rows });
    `);

    assert.deepEqual(after.same, [], "every equal value keeps its identity");
    assert.equal(after.rows, 0, "no session row draws again");
});

test("back to the list slides it in whole, and its rows do not rise in again", real, async () => {
    await fresh();
    await tap(row(first));
    await reach({ path: `/s/${first}` }, "the session");
    await page.evaluate(`
        window.listRoutes = [];
        window.listRouteObserver = new MutationObserver((records) => {
            window.listRoutes.push(...records.flatMap((record) =>
                [record.target.dataset.route, record.oldValue]));
        });
        window.listRouteObserver.observe(document.documentElement, {
            attributes: true, subtree: true, attributeFilter: ["data-route"], attributeOldValue: true,
        });
    `);
    await back();
    await reach({ path: "/" }, "back to the list");

    const shown = await inPage<{ rows: number; animating: number; slide: boolean }>(`
        await new Promise((resolve) => requestAnimationFrame(resolve));
        const rows = [...document.querySelectorAll(".home-list .session-row")];

        window.listRouteObserver.disconnect();

        return JSON.stringify({
            rows: rows.length,
            animating: rows.filter((each) => each.classList.contains("arriving") || each.getAnimations().length).length,
            slide: window.listRoutes.includes("back"),
        });
    `);

    assert.ok(shown.rows > 0, "the list shows its rows");
    assert.equal(shown.animating, 0, "no row rises in again");
    assert.ok(shown.slide, "the list slides in from the left");
});

test(
    "a session opened before shows again at once, and the server sends only what is new",
    real,
    async () => {
        const other = await newSession(app);

        await say(app, first, "kept here");
        await fresh();
        await tap(row(first));
        await reach({ path: `/s/${first}` }, "the session");
        const shownFirst = async () =>
            (await inPage<boolean>(
                `return JSON.stringify((document.querySelector('[data-part="transcript"]')?.textContent ?? "").includes("kept here"))`,
            )) === true;

        await until(shownFirst, "its message");
        // Whole, as a tab keeps it: its light entries came whole after the first view.
        await until(
            async () =>
                (await inPage<boolean>(`
                const { store } = await import("/store.js");

                return JSON.stringify(store.state.connection === "open" && ![...store.state.view.entries.values()].some((each) => each.partial));
            `)) === true,
            "its whole entries",
        );
        await goTo(other);
        await reach({ path: `/s/${other}` }, "another session");
        await say(app, first, "new while away");

        // The tab's connection, watched: it opens again, on the session shown, and stays open for the switch back.
        await inPage<boolean>(`
        const { connect, store } = await import("/store.js");
        const Source = window.EventSource;

        window.__views = [];
        window.__sources = 0;
        window.EventSource = class extends Source {
            constructor(url) {
                super(url);
                window.__sources++;
                this.addEventListener("view", (event) => {
                    const data = JSON.parse(event.data);

                    window.__views.push({ id: data.conversation.id, order: data.order?.length ?? -1,
                        orderFrom: data.orderFrom ?? null, entries: data.entries.map((each) => each.text ?? each.kind) });
                });
            }
        };
        connect();
        window.EventSource = Source;

        return "true";
    `);
        await until(
            async () =>
                (await inPage<boolean>(`
                const { store } = await import("/store.js");

                return JSON.stringify(store.state.connection === "open" && window.__views.length > 0);
            `)) === true,
            "connected again",
        );

        // Back: the kept session shows in the same frame as the switch, before the server is asked; then what came while
        // away arrives, and nothing else of the session, on the connection the tab has.
        const back = await inPage<{
            drawn: boolean;
            sources: number;
            switches: string[];
            views: { order: number; orderFrom: number | null; entries: string[] }[];
        }>(`
        const { navigate, store } = await import("/store.js");
        const send = window.fetch;
        const switches = [];

        window.__views.length = 0;
        window.fetch = (url, init) => {
            if (String(url).endsWith("/api/switch")) {
                switches.push(String(init.body));
            }

            return send(url, init);
        };

        try {
            navigate(${Number(first)});
            // What the switch put in the store, before any event came: the kept session, or none yet.
            const drawn = window.__views.length === 0 && store.state.view.conversation?.id === ${Number(first)} &&
                [...store.state.view.entries.values()].some((each) => each.text === "kept here");
            const until = Date.now() + 5000;
            const views = () => window.__views.filter((each) => each.id === ${Number(first)});

            while (!views().some((each) => each.entries.includes("new while away")) && Date.now() < until) {
                await new Promise((resolve) => setTimeout(resolve, 50));
            }

            return JSON.stringify({ drawn, sources: window.__sources, switches, views: views() });
        } finally {
            window.fetch = send;
        }
    `);

        assert.ok(back.drawn, "the kept session shows before the server answers");
        assert.equal(back.sources, 1, "no new connection");
        assert.equal(back.switches.length, 1, "one switch");
        assert.match(
            JSON.parse(back.switches[0]!).have,
            /^\d+\.\d+\.[0-9a-z]+\.[0-9a-f]{16}$/,
            "the tab says what it kept",
        );
        assert.ok(back.views[0]!.orderFrom! > 0, "the view goes on from what the tab kept");
        assert.deepEqual(
            back.views.flatMap((each) => each.entries),
            ["new while away", "assistant"],
            "only what came while away",
        );
        await until(
            async () =>
                (await inPage<boolean>(
                    `return JSON.stringify((document.querySelector('[data-part="transcript"]')?.textContent ?? "").includes("new while away"))`,
                )) === true,
            "the new message, shown",
        );
    },
);

test("a switch sent while the polling session starts again goes to the new one", real, async () => {
    // A name that is not local, so the tab polls (`pollHere`); Chromium sends it to this computer.
    const host = base.replace("127.0.0.1", "pocket.localhost");
    const polling = await browsers.open(2);
    const inPolling = async <T>(script: string): Promise<T> =>
        JSON.parse(await polling.evaluate(script)) as T;

    try {
        await polling.navigate(`${host}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
        await until(
            async () =>
                (await inPolling<boolean>(`
                const { store } = await import("/store.js");

                return JSON.stringify(store.state.sessionsLoaded === true);
            `)) === true,
            "the signed-in page",
            20_000,
        );
        await polling.evaluate(`localStorage.setItem("pocket.transport", "poll:" + Date.now())`);
        // Counted by the server: a page's own list of requests is full once the app has loaded its files.
        polls = 0;
        await polling.navigate(`${host}/s/${first}`);
        await until(
            async () =>
                polls > 0 &&
                (await inPolling<boolean>(`
                const { store } = await import("/store.js");

                return JSON.stringify(store.state.connection === "open" &&
                    store.state.view.conversation?.id === ${Number(first)});
            `)) === true,
            "the session, polled",
            20_000,
        );
        // The next poll finds its session gone, and its answer waits until the tab has switched. That switch fails.
        await polling.evaluate(`
            const send = window.fetch;

            window.__switches = [];
            window.__release = {};
            window.__asked = new Promise((resolve) => { window.__release.asked = resolve; });
            window.fetch = async (url, init) => {
                const path = String(url);

                const again = path.startsWith("/api/poll?") && path.includes("&session=");

                if (again && window.__release.poll === undefined) {
                    const answer = send(path.replace(/&session=[^&]*&ack=\\d+/, ""), init);

                    await new Promise((resolve) => {
                        window.__release.poll = resolve;
                        window.__release.asked();
                    });

                    return answer;
                }

                const switches = path.endsWith("/api/switch") &&
                    window.__switches.push(JSON.parse(init.body).c);

                if (switches === 1) {
                    await new Promise((resolve) => { window.__release.switch = resolve; });

                    return new Response("{}", { status: 409 });
                }

                return send(url, init);
            };
            "armed";
        `);
        // A new session in the list ends the poll on its way, so the next one goes out.
        const other = await newSession(app);
        const shown = await inPolling<{ id: number | null; switches: number[] }>(`
            const { navigate, store } = await import("/store.js");
            const streamId = store.state.streamId;

            await window.__asked;
            navigate(${Number(other)});

            while (window.__release.switch === undefined) {
                await new Promise((resolve) => setTimeout(resolve, 20));
            }

            window.__release.poll();

            while (store.state.streamId === streamId) {
                await new Promise((resolve) => setTimeout(resolve, 20));
            }

            window.__release.switch();
            const until = Date.now() + 3000;

            while (store.state.view.conversation?.id !== ${Number(other)} && Date.now() < until) {
                await new Promise((resolve) => setTimeout(resolve, 50));
            }

            return JSON.stringify({
                id: store.state.view.conversation?.id ?? null,
                switches: window.__switches,
            });
        `);

        assert.equal(shown.id, Number(other), "the session switched to shows");
        assert.deepEqual(
            shown.switches,
            [other, other],
            "the switch goes again, on the new session",
        );
    } finally {
        await browsers.close(2);
    }
});

test(
    "a session kept on the device shows after a reload, and the server sends only what is new; another person's, or none when the server says so",
    real,
    async () => {
        const session = await newSession(app);
        const attach = app.attach.bind(app);
        const attached: { id: number | null; have: string | null }[] = [];
        const onDevice = () =>
            inPage<number[]>(`
            const { list } = await import("/session-cache.js");

            return JSON.stringify((await list()).map((each) => each.id));
        `);
        const shown = (text: string) =>
            until(
                async () =>
                    (await inPage<boolean>(
                        `return JSON.stringify((document.querySelector('[data-part="transcript"]')?.textContent ?? "").includes(${JSON.stringify(text)}))`,
                    )) === true,
                text,
            );

        /** Reload the page on the session, and what its first connection said it had, once a view came. */
        const reload = async () => {
            attached.length = 0;
            await page.reload();
            await until(() => attached.length > 0, "a connection after the reload");

            return attached[0]!;
        };

        app.attach = (client) => {
            attached.push({
                id: client.conversationId === undefined ? null : Number(client.conversationId),
                have:
                    client.have === undefined
                        ? null
                        : `${client.have.from}.${client.have.count}.${client.have.key}.${client.have.build}`,
            });

            return attach(client);
        };

        try {
            await say(app, session, "kept on the device");
            await fresh();
            await goTo(session);
            await reach({ path: `/s/${session}` }, "the session");
            await shown("kept on the device");
            // Saved a few seconds after it settles.
            await until(
                async () => (await onDevice()).includes(Number(session)),
                "saved on the device",
                15_000,
            );
            await say(app, session, "new since the reload");

            // A reload: the tab's memory is gone, so what it says it has came from the device.
            const again = await reload();

            assert.equal(again.id, Number(session), "the connection names the session");
            assert.match(
                again.have ?? "",
                new RegExp(`\\.${app.build}$`),
                "the tab says what the device kept",
            );
            await shown("new since the reload");

            // Another person's (here: the record says so): not shown, and not named to the server.
            await inPage<boolean>(`
            const disk = await import("/session-cache.js");
            const found = await disk.read(${Number(session)});

            await disk.save(${Number(session)}, found.record, { ...found.info, owner: "someone else" }, 1e9);

            return "true";
        `);
            assert.equal((await reload()).have, null, "another person's is not used");

            // The server keeps sessions out of devices: what was kept goes, and nothing is saved.
            process.env.PI_POCKET_SESSION_CACHE = "off";
            await reload();
            await shown("new since the reload");
            await until(async () => (await onDevice()).length === 0, "nothing on the device");
            await new Promise((resolve) => setTimeout(resolve, 4000));
            assert.deepEqual(await onDevice(), [], "nothing saved");
            assert.equal((await reload()).have, null, "nothing named");
        } finally {
            delete process.env.PI_POCKET_SESSION_CACHE;
            app.attach = attach;
        }
    },
);

test(
    "what came while away slides in: at the bottom it glides up, scrolled up the reader stays put, and Wait for updates holds the session until it comes",
    real,
    async (t) => {
        const session = await newSession(app);
        const other = await newSession(app);
        const long = (n: number) => `${"words to make the row a few lines long ".repeat(6)}${n}`;

        for (let n = 1; n <= 8; n++) {
            await say(app, session, long(n));
        }

        await fresh();
        // Exercise room catch-up, not idle read-ahead. If a guess refreshes the kept view while away, the new rows
        // are already in the first draw and correctly do not animate in.
        await page.evaluate(`
            Object.defineProperty(navigator.connection, "saveData", { value: true, configurable: true });
            navigator.connection.dispatchEvent(new Event("change"));
        `);
        t.after(async () => {
            await page.evaluate(`
                delete navigator.connection.saveData;
                navigator.connection.dispatchEvent(new Event("change"));
            `);
        });
        await goTo(session);

        /** The session shown, whole, connected, and settled where `place` puts the reader. */
        const settle = async (place: "bottom" | "up") => {
            await until(
                async () =>
                    (await inPage<boolean>(`
                    const { store } = await import("/store.js");

                    return JSON.stringify(store.state.connection === "open" && store.state.view.conversation?.id === ${Number(session)} &&
                        ![...store.state.view.entries.values()].some((each) => each.partial));
                `)) === true,
                "the session, whole",
            );
            await new Promise((resolve) => setTimeout(resolve, 600));
            await page.evaluate(`
                const scroller = document.querySelector(".pane > .scroller");

                scroller.scrollTop = ${place === "bottom" ? "scroller.scrollHeight" : "scroller.scrollHeight - scroller.clientHeight - 600"};
                scroller.dispatchEvent(new Event("scroll"));
            `);
            await new Promise((resolve) => setTimeout(resolve, 300));
        };

        /** Away to `other` while 2 messages come to the session, then back, watched frame by frame for 1.2 s. */
        const awayAndBack = async (n: number) => {
            const listed = () =>
                inPage<string>(`
                const { store } = await import("/store.js");
                const each = store.state.sessions.find((one) => one.id === ${Number(session)});

                return JSON.stringify(JSON.stringify([each?.updatedAt, each?.endedAt, each?.busy]));
            `);
            const before = await listed();

            await goTo(other);
            await reach({ path: `/s/${other}` }, "the other session");
            await say(app, session, long(n));
            await say(app, session, long(n + 1));
            // The list the tab has says it changed, and that Pi is done there.
            await until(async () => {
                const now = await listed();

                return now !== before && JSON.parse(now)[2] !== true;
            }, "the list, changed");

            return inPage<{
                frames: { gap: number; first: number | null; boot: boolean; shift: number }[];
                enter: number;
                came: boolean;
                held: boolean;
            }>(`
                const { navigate, store } = await import("/store.js");
                const frames = [];
                let watched = null;

                navigate(${Number(session)});
                // As the switch drew: held behind the loading screen, or the kept session shown.
                const held = store.state.holding === ${Number(session)};

                // Long enough for the glide (at most 1 s) after what came arrives.
                const end = performance.now() + 2200;

                while (performance.now() < end) {
                    await new Promise((resolve) => requestAnimationFrame(resolve));
                    const scroller = document.querySelector(".pane > .scroller");
                    const column = scroller?.querySelector('[data-part="transcript"]');
                    const rows = column ? [...column.querySelectorAll(".user-row")] : [];
                    // The first row in view, as the reader sees it: its place on screen, frame to frame.
                    watched ??= rows.find((row) => row.getBoundingClientRect().bottom > scroller.getBoundingClientRect().top + 2) ?? null;
                    const transform = column ? getComputedStyle(column).transform : "none";

                    frames.push({
                        gap: scroller ? Math.round(scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight) : -1,
                        first: watched?.isConnected ? Math.round(watched.getBoundingClientRect().top) : null,
                        boot: document.querySelector('[data-part="boot"]') !== null,
                        shift: transform === "none" ? 0 : Math.round(new DOMMatrixReadOnly(transform).m42),
                    });
                }

                const text = document.querySelector('[data-part="transcript"]')?.textContent ?? "";

                return JSON.stringify({
                    frames,
                    // Someone else's message enters; one this person sent enters as sent (0.35).
                    enter: document.querySelectorAll('[data-part="transcript"] .user-row:is(.enter, .sent)').length,
                    came: text.includes(${JSON.stringify(long(n + 1))}),
                    held,
                });
            `);
        };

        // At the bottom: the new rows rise in, and the column glides up to them, ending at the bottom.
        await settle("bottom");
        const atBottom = await awayAndBack(9);

        assert.ok(atBottom.came, "what came while away shows");
        assert.ok(atBottom.enter >= 2, `the new rows animate in (${atBottom.enter})`);
        assert.ok(
            atBottom.frames.some((frame) => frame.shift > 0),
            "the column glides up into place",
        );
        assert.ok(!atBottom.frames.some((frame) => frame.boot), "no loading screen");
        assert.ok(Math.abs(atBottom.frames.at(-1)!.gap) < 2, "at the bottom once it has glided");

        // Scrolled up: the new rows animate in below, the row in view does not move, and there is no glide.
        await settle("up");
        const scrolledUp = await awayAndBack(11);
        const tops = scrolledUp.frames.map((frame) => frame.first).filter((top) => top !== null);

        assert.ok(scrolledUp.came, "what came while away is there");
        assert.ok(scrolledUp.enter >= 2, `the new rows animate in (${scrolledUp.enter})`);
        assert.ok(
            !scrolledUp.frames.some((frame) => frame.shift !== 0),
            "no glide when scrolled up",
        );
        assert.ok(
            Math.max(...tops) - Math.min(...tops) < 2,
            `the row in view stays put (${Math.min(...tops)}..${Math.max(...tops)})`,
        );
        assert.ok(
            scrolledUp.frames.at(-1)!.gap > 300,
            "still where the reader was, not at the bottom",
        );

        // Wait for updates: the loading screen until what came arrives, then the session, whole, with nothing gliding.
        await page.evaluate(`(await import("/theme.js")).setPrefs({ waitForUpdates: true })`);

        try {
            await settle("bottom");
            const waited = await awayAndBack(13);

            // The server here answers within a frame, so the loading screen may not be drawn at all.
            assert.ok(waited.held, "held for its updates as the switch drew");
            assert.ok(!atBottom.held && !scrolledUp.held, "not held without the setting");
            assert.ok(
                waited.frames.every((frame) => !frame.boot) || waited.frames.at(-1)!.boot === false,
                "then the session",
            );
            assert.ok(waited.came, "with what came while away");
            assert.ok(
                !waited.frames.some((frame) => frame.shift !== 0),
                "nothing glides: it shows whole",
            );
        } finally {
            await page.evaluate(`(await import("/theme.js")).setPrefs({ waitForUpdates: false })`);
        }
    },
);
test("a delayed Chat send clears only the draft it sent", real, async () => {
    await fresh();
    await tap(row(first));
    await reach({ path: `/s/${first}` }, "the session");
    await tap(".topbar .people-button");
    assert.ok(await page.waitFor({ selector: ".chat-compose textarea" }));
    const results = await inPage<string[][]>(`
        const { actions, drafts, store } = await import("/store.js");
        const chat = actions.chat;
        const box = document.querySelector(".chat-compose textarea");
        const button = document.querySelector(".chat-compose .send");
        const tick = () => new Promise(requestAnimationFrame);
        const edit = async (value) => {
            box.value = value;
            box.dispatchEvent(new InputEvent("input", { bubbles: true }));
            await tick();
        };
        const results = [];

        try {
            for (const replacement of ["next", "sent", null]) {
                let finish;

                actions.chat = () => new Promise((resolve) => { finish = resolve; });
                await edit("sent");
                button.click();
                await tick();

                if (replacement !== null) {
                    await edit("");
                    await edit(replacement);
                }

                finish({ ok: true });
                await tick();
                results.push([box.value, drafts.get("chat-" + store.state.conversationId)]);
            }
        } finally {
            actions.chat = chat;
        }

        return JSON.stringify(results);
    `);

    assert.deepEqual(results, [
        ["next", "next"],
        ["sent", "sent"],
        ["", ""],
    ]);
});

test(
    "a Chat notification focuses the docked Chat, an ordinary visit focuses Pi",
    real,
    async () => {
        await fresh();
        await page.setViewport(VIEWPORTS.desktop);
        const session = `${base}/s/${first}`;
        const focused = (selector: string) =>
            inPage<boolean>(`return JSON.stringify(document.activeElement.matches("${selector}"))`);

        await page.navigate(`${session}?chat=1`);
        await until(() => focused(".chat-compose textarea"), "focus in Chat");
        assert.equal(
            await page.evaluate("return location.pathname + location.search"),
            `/s/${first}`,
        );

        await page.navigate(session);
        await until(() => focused(".composer textarea"), "focus in Pi's box");
        assert.ok(await page.waitFor({ selector: ".people .chat-compose" }));
        await tap(".people-head button");
        await fresh();
    },
);

test("Chat keeps the active mention and the field visible in a short sheet", real, async () => {
    await fresh();
    await page.setViewport({ width: 568, height: 320, scale: 1, mobile: true });
    await tap(row(first));
    await reach({ path: `/s/${first}` }, "the session");
    await tap(".topbar .people-button");
    assert.ok(await page.waitFor({ selector: ".chat-compose textarea" }));
    await page.evaluate(`
        const { store } = await import("/store.js");
        const names = ["Jo", "Kay", "Lia", "Max", "Noor"];
        const users = names.map(name => ({ name, id: name, role: "guest" }));

        store.set({ users: [store.state.me, ...users] });
        await new Promise(requestAnimationFrame);
        const box = document.querySelector(".chat-compose textarea");

        box.focus();
        box.value = "@";
        box.dispatchEvent(new InputEvent("input", { bubbles: true }));
    `);
    await page.press("ArrowUp");
    await until(
        () =>
            inPage<boolean>(`
                const box = document.activeElement;
                const option = document.getElementById(box.getAttribute("aria-activedescendant"));
                const visible = (element) => {
                    const r = element.getBoundingClientRect();

                    return [2, r.height - 2].every(y =>
                        element.contains(document.elementFromPoint(r.x + r.width / 2, r.top + y)));
                };

                return JSON.stringify(!!option && option.textContent.includes("Noor") &&
                    visible(option) && visible(box) && visible(document.querySelector(".chat-compose .send")));
            `),
        "the last mention, Chat field and Send button",
    );
    await page.press("Enter");
    assert.equal(await page.evaluate("return document.activeElement.value"), "@Noor ");
    await fresh();
});

test("a session no longer shared is not kept, whatever the tab hears first", real, async () => {
    const other = await newSession(app);
    const theirs = await newSession(app);
    const guest = app.config.addUser("Ivy", "guest", [String(theirs), String(other)]);
    const owners = page;
    const guests = new Browsers({
        dataDir: mkdtempSync(join(root, "mobile-ui-guest-")),
        load: async () => undefined,
        save: () => {},
    });

    await say(app, theirs, "shared for now");

    try {
        page = await guests.open(1);
        await page.setViewport(VIEWPORTS.mobile);
        await page.navigate(`${base}/login?token=${encodeURIComponent(guest.token)}`);
        await until(
            async () =>
                (await inPage<boolean>(`
                    const { store } = await import("/store.js");

                    return JSON.stringify(store.state.me?.id === ${JSON.stringify(guest.user.id)} &&
                        store.state.sessions.some((each) => each.id === ${Number(theirs)}));
                `)) === true,
            "the guest's list",
            20_000,
        );
        await goTo(theirs);
        await until(
            async () =>
                (await inPage<boolean>(`
                    const { store } = await import("/store.js");
                    const { view, connection } = store.state;

                    return JSON.stringify(connection === "open" && view.conversation?.id === ${Number(theirs)} &&
                        view.entries.size > 0 && ![...view.entries.values()].some((each) => each.partial));
                `)) === true,
            "the shared session, whole",
        );
        await goTo(other);
        await reach({ path: `/s/${other}` }, "another session");

        await inPage<boolean>(`
            const { connect } = await import("/store.js");
            const Source = window.EventSource;

            window.__lost = 0;
            window.EventSource = class extends Source {
                constructor(url) {
                    super(url);
                    this.addEventListener("missing", (event) => {
                        window.__lost++;
                        event.stopImmediatePropagation();
                    });
                }
            };
            connect();
            window.EventSource = Source;

            return "true";
        `);
        await until(
            async () =>
                (await inPage<boolean>(`
                    const { store } = await import("/store.js");

                    return JSON.stringify(store.state.connection === "open" && store.state.view.conversation?.id === ${Number(other)});
                `)) === true,
            "connected again",
        );

        const shownAgain = await inPage<boolean>(`
            const { navigate, store } = await import("/store.js");

            navigate(${Number(theirs)});

            return JSON.stringify(store.state.view.conversation?.id === ${Number(theirs)});
        `);

        assert.ok(shownAgain, "kept while it is shared");
        await until(
            async () =>
                (await inPage<boolean>(`
                    const { store } = await import("/store.js");

                    return JSON.stringify(store.state.view.conversation?.id === ${Number(theirs)} &&
                        ![...store.state.view.entries.values()].some((each) => each.partial));
                `)) === true,
            "the session, from the server",
        );

        // The owner stops sharing it: the tab hears its new rights and list, not that the session is missing. Wherever
        // it goes then, nothing of the session is kept.
        app.accessChanges.setAccess(owner(app), guest.user.id, { sessions: [String(other)] });
        await until(
            async () =>
                (await inPage<boolean>(`
                    const { store } = await import("/store.js");

                    return JSON.stringify(window.__lost > 0 && !store.state.sessions.some((each) => each.id === ${Number(theirs)}));
                `)) === true,
            "the list without it",
        );
        const keptAfter = await inPage<boolean>(`
            const { navigate, store } = await import("/store.js");

            navigate(${Number(other)});
            navigate(${Number(theirs)});

            return JSON.stringify(store.state.view.entries.size > 0);
        `);

        assert.ok(!keptAfter, "not kept once it is no longer shared");
    } finally {
        await guests.closeAll({ final: true });
        page = owners;
        app.config.removeUser(guest.user.id);
    }
});

test("finishing streamed Markdown keeps a selection across unchanged blocks", real, async () => {
    await fresh();
    await goTo(first);
    const kept = await inPage<boolean[]>(`
        const { h, render } = await import("preact");
        const { Markdown } = await import("/ui.js");
        const box = document.body.appendChild(document.createElement("div"));
        const selection = getSelection();
        const draw = (text, cache, conversationId = 1) =>
            render(h(Markdown, { text, cache, conversationId }), box);
        const text = "Take the **ridge**.\\n\\nUse the *boardwalk*.\\n\\nReturn by";
        const results = [];
        for (const backwards of [false, true]) {
            draw(text, false);
            const start = box.querySelector("strong").firstChild;
            const end = box.querySelector("em").firstChild;
            const [anchor, focus] = backwards ? [end, start] : [start, end];
            selection.setBaseAndExtent(anchor, 1, focus, 3);
            const selected = selection.toString();
            draw(text + " noon.", true);
            results.push(selected.length > 0 && selection.toString() === selected &&
                selection.anchorNode === anchor && selection.focusNode === focus &&
                box.textContent.includes("noon."));
        }
        draw("See [map][link].", false);
        selection.selectAllChildren(box.querySelector("p"));
        draw("See [map][link].\\n\\n[link]: https://example.org/", true);
        results.push(box.querySelector("a")?.textContent === "map");
        draw(text, false);
        selection.selectAllChildren(box.querySelector("strong"));
        draw(text, true, 2);
        results.push(selection.isCollapsed && !box.querySelector(".md-part"));
        render(null, box);
        box.remove();
        return JSON.stringify(results);
    `);

    assert.deepEqual(kept, [true, true, true, true]);
});

test("the sanitizer still takes out what is unsafe, every time", real, async () => {
    await fresh();
    await goTo(first);
    await until(
        () =>
            inPage<boolean>(
                `return JSON.stringify((await import("/store.js")).store.state.view.conversation?.id === ${Number(first)})`,
            ),
        "the session's view",
    );

    const unsafe = [
        "<script>window.hit = 1</script>",
        '<img src="x" onerror="window.hit = 2">',
        '<a href=" JaVaScRiPt:window.hit = 3">a</a>',
        '<div data-part="approval" class="sheet" style="position:fixed" id="app">b</div>',
        "![shot](file:///tmp/shot.png)",
    ].join("\n\n");
    const drawn = await inPage<{ first: string; second: string }>(`
        const { h, render } = await import("preact");
        const { Markdown } = await import("/ui.js");
        const draw = () => {
            const box = document.createElement("div");

            render(h(Markdown, { text: ${JSON.stringify(unsafe)}, cache: false }), box);

            return box.innerHTML;
        };
        return JSON.stringify({ first: draw(), second: draw() });
    `);

    assert.equal(drawn.second, drawn.first, "the same result each time");

    for (const gone of ["<script", "onerror", "JaVaScRiPt", "data-part=", "position:fixed"]) {
        assert.ok(!drawn.first.includes(gone), `${gone} is taken out`);
    }

    assert.match(drawn.first, /<img[^>]+src="\/api\/c\/\d+\/file\?path=%2Ftmp%2Fshot\.png"/);
    assert.equal(await inPage<unknown>(`return JSON.stringify(window.hit ?? null)`), null);
});

// Issue #140: the circle that says how a call went keeps its own size while it waits for an approval.
test("a call's mark keeps its circle while it waits for an approval", real, async () => {
    // Lancet Guard is off by default; turn it on, asking about every call.
    await app.setExtensionEnabled(owner(app), "guard.ts", true);
    app.guard.judge = async (_tool, args) =>
        ({
            subject: String(args.command),
            decision: { action: "ask", reason: "risky", source: "test", terminate: false },
        }) as never;

    const one = await newSession(app);

    await fresh();
    await goTo(one);
    await app.commands.submit(one, owner(app), { text: "risky please", requestId: "mark-140" });

    const mark = () =>
        inPage<Record<string, string> | null>(`
            const mark = document.querySelector('[data-part~="tool-call"][data-state="waiting"] [data-part~="step-mark"]');
            const shape = mark && getComputedStyle(mark);

            const size = getComputedStyle(document.documentElement).getPropertyValue("--step-mark-size").trim();

            return JSON.stringify(shape && { width: shape.width, height: shape.height,
                padding: shape.paddingTop, border: shape.borderTopWidth, size });
        `);

    // The approval card repeats the command, so its step arrives folded under "Pending command": open it.
    await until(
        async () =>
            (await mark()) !== null ||
            (await inPage<boolean>(`
                const head = document.querySelector('[data-part="activity-head"][aria-expanded="false"]');
                head?.click();
                return JSON.stringify(false);
            `)),
        "the call waiting",
        20_000,
    );
    const shape = await mark();

    // The circle is the size the look gives every step mark (19px in the app's own, 20px in Pocket's).
    assert.match(shape!.size!, /^\d+px$/);
    assert.deepEqual(shape, {
        width: shape!.size,
        height: shape!.size,
        padding: "0px",
        border: "0px",
        size: shape!.size,
    });

    // With approvals that need someone else, the owner still allows their own call here: the server tells the page that
    // they are in charge of this computer (`conversation.inCharge`), and the card goes by that, not by their role.
    await app.setApprovalRule(owner(app), "others");

    try {
        const card = () =>
            inPage<{ rule: string; inCharge: boolean; buttons: string[]; note: boolean } | null>(`
                const { store } = await import("/store.js");
                const card = document.querySelector('[data-part="approval"]');

                return JSON.stringify(card && {
                    rule: store.state.server?.approvalRule ?? "",
                    inCharge: store.state.view.conversation?.inCharge === true,
                    buttons: [...card.querySelectorAll(".approval-actions button")].map((each) => each.textContent.trim()),
                    note: /Someone else has to allow this/.test(card.textContent),
                });
            `);

        await until(async () => (await card())?.rule === "others", "the rule in the page", 20_000);
        assert.deepEqual(await card(), {
            rule: "others",
            inCharge: true,
            buttons: ["Deny", "Allow"],
            note: false,
        });
    } finally {
        await app.setApprovalRule(owner(app), "anyone");
    }
});

test(
    "a guest's `!` command Lancet Guard asks about waits on a card: its person cancels or denies it, and only the owner allows it",
    real,
    async () => {
        // As in the test before: the guard is on, and asks about everything.
        await app.setExtensionEnabled(owner(app), "guard.ts", true);
        app.guard.judge = async (_tool, args) =>
            ({
                subject: String(args.command),
                decision: { action: "ask", reason: "risky", source: "test", terminate: false },
            }) as never;

        const id = await newSession(app);
        const { user: guest, token } = await addPerson(app, "Tess", "guest");
        const ran = join(work, "typed.txt");
        // A browser of her own: a login link in one signed in as someone else asks before it switches.
        const theirs = new Browsers({
            dataDir: mkdtempSync(join(root, "mobile-ui-guest-")),
            load: async () => undefined,
            save: () => {},
        });

        type Shown = {
            card: { title: string; buttons: string[]; note: boolean } | null;
            waiting: string[] | null;
            entries: string[];
        };
        const shown = `
            const card = document.querySelector('[data-part="approval"]');
            const waiting = document.querySelector(".shell-row.pending");

            return JSON.stringify({
                card: card && {
                    title: card.querySelector(".approval-ask").textContent.trim(),
                    buttons: [...card.querySelectorAll(".approval-actions button")].map((each) => each.textContent.trim()),
                    note: /Only whoever is in charge of this server can allow your command\. You can deny it\./.test(card.textContent),
                },
                waiting: waiting && [waiting.querySelector(".muted").textContent.trim(), waiting.querySelector("button").textContent.trim()],
                entries: [...document.querySelectorAll(".shell-row:not(.pending)")].map((each) => each.querySelector(".shell-head .muted").textContent.trim()),
            });
        `;

        try {
            const tess = await theirs.open(1);
            const hers = async (): Promise<Shown> =>
                JSON.parse(await tess.evaluate(shown).catch(() => "{}")) as Shown;

            const run = async (command: string) => {
                await tess.evaluate(`
                    const box = document.querySelector(".composer-wrap .composer textarea");

                    box.value = ${JSON.stringify(command)};
                    box.dispatchEvent(new Event("input", { bubbles: true }));
                `);
                await until(
                    async () =>
                        (await tess.evaluate(
                            `return JSON.stringify(document.querySelector('[data-part="send-button"]')?.dataset.state === "ready")`,
                        )) === "true",
                    "her Send button",
                    20_000,
                );
                await tess.evaluate(`document.querySelector('[data-part="send-button"]').click()`);
                await until(async () => (await hers()).card != null, "her card", 20_000);
            };

            await tess.setViewport(VIEWPORTS.mobile);
            await tess.navigate(`${base}/login?token=${encodeURIComponent(token)}`);
            await tess.navigate(`${base}/s/${String(id)}`);
            await until(
                async () =>
                    (await tess
                        .evaluate(
                            `return JSON.stringify(document.querySelector(".composer-wrap .composer textarea") !== null)`,
                        )
                        .catch(() => "false")) === "true",
                "her message box",
                20_000,
            );

            // Her own command waits: she can cancel or deny it, and cannot allow it.
            await run(`!echo typed >> ${ran}`);
            assert.deepEqual(await hers(), {
                card: {
                    title: "Lancet Guard asks before your command",
                    buttons: ["Deny"],
                    note: true,
                },
                waiting: ["waiting for approval", "Cancel"],
                entries: [],
            });
            assert.equal(existsSync(ran), false, "it has not run");

            // The owner, who is in charge of this server, allows it.
            await fresh();
            await goTo(id);
            await until(
                async () => (await inPage<Shown>(shown).catch(() => undefined))?.card != null,
                "the owner's card",
                20_000,
            );
            assert.deepEqual(await inPage<Shown>(shown), {
                card: {
                    title: "Lancet Guard asks before Tess's command",
                    buttons: ["Deny", "Allow"],
                    note: false,
                },
                waiting: null,
                entries: [],
            });
            await page.evaluate(
                `document.querySelector('[data-part="approval"] .approval-actions .primary').click()`,
            );
            await until(() => existsSync(ran), "the command to run");
            await until(async () => (await hers()).entries?.length === 1, "her entry", 20_000);
            assert.deepEqual(await hers(), { card: null, waiting: null, entries: ["Tess"] });
            assert.equal(readFileSync(ran, "utf8"), "typed\n");

            // One she cancels from its row never ran, and its card goes.
            await run(`!echo again >> ${ran}`);
            await tess.evaluate(`document.querySelector(".shell-row.pending button").click()`);
            await until(async () => (await hers()).entries?.length === 2, "the cancelled", 20_000);
            await until(async () => (await hers()).card === null, "her card to go", 20_000);
            assert.deepEqual(await hers(), {
                card: null,
                waiting: null,
                entries: ["Tess", "Tess · stopped · not shown to Pi"],
            });
            assert.equal(readFileSync(ran, "utf8"), "typed\n", "the cancelled one did not run");

            // With Allow their own calls on for her here, she allows her own: the guard still asks first.
            app.accessChanges.setRight(owner(app), {
                computer: THIS_SERVER,
                person: guest.id,
                right: "allows",
                on: true,
            });
            await run(`!echo mine >> ${ran}`);
            await until(
                async () => (await hers()).card?.buttons.length === 2,
                "her Allow button",
                20_000,
            );
            assert.deepEqual((await hers()).card, {
                title: "Lancet Guard asks before your command",
                buttons: ["Deny", "Allow"],
                note: false,
            });
            assert.equal(readFileSync(ran, "utf8"), "typed\n", "it waits for her answer");
            await tess.evaluate(
                `document.querySelector('[data-part="approval"] .approval-actions .primary').click()`,
            );
            await until(() => readFileSync(ran, "utf8") === "typed\nmine\n", "her command to run");
            await until(async () => (await hers()).entries?.length === 3, "its entry", 20_000);
        } finally {
            await theirs.closeAll({ final: true });
            app.config.removeUser(guest.id);
        }
    },
);

test("Pi's question shows its answers as buttons a thumb can tap", real, async () => {
    // The test before fakes a guard that asks about every call.
    await app.setExtensionEnabled(owner(app), "guard.ts", false);
    const id = await newSession(app);
    const heights = `return JSON.stringify([...document.querySelectorAll("button.ask-option")].map((b) => b.offsetHeight))`;

    await fresh();
    await goTo(id);
    await app.commands.submit(id, owner(app), { text: "ask me", requestId: "ask-ui" });
    await until(async () => (await inPage<number[]>(heights)).length === 2, "the answers", 20_000);
    assert.ok((await inPage<number[]>(heights)).every((height) => height >= 44));
    await page.evaluate(`document.querySelectorAll("button.ask-option")[1].click()`);
    await page.evaluate(`document.querySelector(".approval.ask button[type=submit]").click()`);
    await until(
        async () => (await modelTexts(app, id)).join().includes("Database: SQLite"),
        "the answer",
    );
});

// Issue #131: a phone on its side with a notch. Another Chromium fakes the safe-area insets on its own page.
test(
    "with a notch, the rail, the top bar, and the message box clear it; with none, nothing moves",
    real,
    async (t) => {
        const WIDTH = 844;
        const NOTCH = 47;
        const chrome = await Chromium.launch(chromium!, mkdtempSync(join(root, "insets-")), []);

        t.after(() => chrome.kill());

        /** A signed-in page on its side with `inset` pixels at each side; `run` evaluates a function body in it. */
        async function visit(inset: number) {
            const { connection } = chrome;
            const { targetId } = await connection.send("Target.createTarget", {
                url: "about:blank",
            });
            const { sessionId } = await connection.send("Target.attachToTarget", {
                targetId,
                flatten: true,
            });
            const send = (method: string, params: Record<string, unknown> = {}) =>
                connection.send(method, params, sessionId);

            const run = async <T>(body: string): Promise<T> => {
                const answer = await send("Runtime.evaluate", {
                    expression: `(async () => { ${body} })().then((value) => JSON.stringify(value ?? null))`,
                    awaitPromise: true,
                    returnByValue: true,
                });

                return JSON.parse(answer.result.value as string) as T;
            };

            await send("Emulation.setDeviceMetricsOverride", {
                width: WIDTH,
                height: 390,
                deviceScaleFactor: 2,
                mobile: true,
            });
            await send("Emulation.setSafeAreaInsetsOverride", {
                insets: { top: 0, left: inset, bottom: 0, right: inset },
            });
            await send("Page.navigate", {
                url: `${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`,
            });
            await until(
                () =>
                    run<boolean>(`return !!document.querySelector(".mobile-rail")`).catch(
                        () => false,
                    ),
                "the session list",
                20_000,
            );

            return run;
        }

        /** Where the visible elements that match `selector` start and end across the screen. */
        const edges = (run: Awaited<ReturnType<typeof visit>>, selector: string) =>
            run<{ left: number; right: number }[]>(`
            return [...document.querySelectorAll(${JSON.stringify(selector)})]
                .map((element) => element.getBoundingClientRect())
                .filter((box) => box.width > 0 && box.height > 0)
                .map((box) => ({ left: Math.round(box.left), right: Math.round(box.right) }));
        `);

        /** Open the session from the list, and wait for its bar, thread, and message box to rest. */
        const enter = async (run: Awaited<ReturnType<typeof visit>>) => {
            await run(`(await import("/store.js")).navigate(${Number(first)})`);
            await until(
                () =>
                    run<boolean>(`
                    return [".topbar", ".pane > .scroller", ".composer-wrap .composer"].every((each) => document.querySelector(each))
                        && document.getAnimations().every((each) => each.effect?.getComputedTiming().iterations === Infinity);
                `),
                "the conversation",
            );
        };

        try {
            const notched = await visit(NOTCH);

            /** Every element that matches is past the notch on both sides, and there is at least one. */
            const clear = async (selector: string) => {
                const found = await edges(notched, selector);

                assert.ok(found.length > 0, `${selector} shows`);
                assert.ok(
                    found.every((edge) => edge.left >= NOTCH && edge.right <= WIDTH - NOTCH),
                    `${selector} is in the notch: ${JSON.stringify(found)}`,
                );
            };

            await clear(".mobile-rail [data-nav]");
            await enter(notched);
            await clear(".topbar button");
            await clear(".composer-wrap .composer");

            const plain = await visit(0);

            assert.deepEqual(await edges(plain, ".mobile-rail"), [{ left: 0, right: WIDTH }]);
            await enter(plain);
            assert.deepEqual(
                await plain<string[]>(`
                const pad = (selector) => getComputedStyle(document.querySelector(selector)).paddingLeft;

                return [pad(".topbar"), pad(".pane > .scroller")];
            `),
                ["0px", "0px"],
            );
        } catch (error) {
            if (error instanceof BrowserError) {
                t.skip("this Chromium cannot fake safe-area insets");

                return;
            }

            throw error;
        }
    },
);

// iOS 26 and 27 lay a blurring veil over the top of a Home Screen web app, above the page, that fades out about 100px
// down; nothing in the page turns it off (a fixed strip at the top edge only tints it). On an upright phone's Home
// Screen app the bars keep their text 24px past the status bar, out of the veil, and the conversation starts under
// the bar; a Safari tab, a phone on its side, and a wide screen keep the status bar's room alone. Chromium fakes the
// status bar's inset; WebKit, through Playwright, cannot, and checks the same with none.

/** Evaluate a function body in the page and read back what it returns. */
type Run = <T>(body: string) => Promise<T>;

/**
 * Draw the next pages without shadows. WebKit here has no GPU: the first time it draws a kind of shadow, it compiles
 * shaders on the CPU, and the page draws no frame until that is done. On a busy machine this took over 10 s, and the
 * transitions that the test waits for stood still. No check here reads a shadow, and none of them moves the text.
 */
const NO_SHADOWS = `{
    const sheet = new CSSStyleSheet();

    sheet.replaceSync("*, *::before, *::after { box-shadow: none !important; }");
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
}`;

/** Make the next pages a Home Screen app, as iOS does: before any of the page's own scripts. */
const HOME_SCREEN = `Object.defineProperty(Navigator.prototype, "standalone", { get: () => true, configurable: true });`;

type Top = {
    mark: string | null;
    pad: number;
    title: number;
    blurred: string[];
    hit: boolean;
    alpha: number;
    under: boolean;
};

/** Where the text of the bar `selector` starts, and what lies on it or under it. */
const top = (run: Run, selector: string, title: string) =>
    run<Top>(`
        const bar = document.querySelector(${JSON.stringify(selector)});
        const text = bar.querySelector(${JSON.stringify(title)});
        const box = text.getBoundingClientRect();
        const blurred = [];

        for (let each = text; each; each = each.parentElement) {
            const style = getComputedStyle(each);

            if (style.filter !== "none" || style.backdropFilter !== "none") {
                blurred.push(each.className);
            }
        }

        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        let ground = bar;

        while (ground.parentElement && getComputedStyle(ground).backgroundColor === "rgba(0, 0, 0, 0)") {
            ground = ground.parentElement;
        }

        const color = getComputedStyle(ground).backgroundColor.match(/[\\d.]+/g).map(Number);
        const scroller = document.querySelector(".pane > .scroller");

        return {
            mark: document.documentElement.dataset.homeScreen ?? null,
            pad: parseFloat(getComputedStyle(bar).paddingTop),
            title: box.top,
            blurred,
            hit: bar.contains(hit),
            alpha: color.length === 4 ? color[3] : 1,
            under: !scroller || scroller.getBoundingClientRect().top >= bar.getBoundingClientRect().bottom - 1,
        };
    `);

/** Whether the page still draws, for a failure message: motion that never ends can be a page that draws no frames. */
const drawing = (run: Run) =>
    run<string>(`
        const clocks = () => "page " + Math.round(performance.now()) + " ms, motion " +
            Math.round(document.timeline.currentTime) + " ms";
        const before = clocks();
        const frame = await Promise.race([
            new Promise((resolve) => requestAnimationFrame(() => resolve("a frame came"))),
            new Promise((resolve) => setTimeout(() => resolve("no frame in 2 s"), 2000)),
        ]);

        return [frame, document.visibilityState, before + " -> " + clocks(),
            document.getAnimations().length + " animations left"].join("; ");
    `).catch((error: unknown) => `the page does not answer: ${String(error)}`);

/** The session list, then the conversation, in each theme: the bars start their text `room` px down. */
async function checkTops(
    run: Run,
    inset: number,
    room: number,
    homeScreen: boolean,
): Promise<void> {
    try {
        for (const theme of ["pocket-neutral", "pocket-neutral-light"]) {
            const where = `${homeScreen ? "Home Screen app" : "Safari tab"}, ${theme}`;

            await run(`(await import("/theme.js")).setPrefs({ theme: ${JSON.stringify(theme)} })`);
            await run(`(await import("/store.js")).navigate(null)`);
            await until(
                () => run<boolean>(`return !!document.querySelector(".home-list .sessions-head")`),
                "the session list",
            );

            const list = await top(run, ".home-list > .sessions", ".sessions-name");

            assert.equal(list.mark, homeScreen ? "ios" : null, `${where}: the page's mark`);
            // The pins' strip is over the list, so the room is the strip's.
            assert.equal(
                await run<number>(
                    `return parseFloat(getComputedStyle(document.querySelector(".home-list > .drawer-pins")).paddingTop)`,
                ),
                inset + room + 10,
                `${where}: the strip's room at the top`,
            );
            assert.equal(list.pad, 12, `${where}: the list's room under the strip`);
            assert.ok(list.title >= inset + room, `${where}: the list's name is at ${list.title}`);

            await run(`(await import("/store.js")).navigate(${Number(first)})`);
            // What is still missing, for the failure message: the title, a rail that should be gone, or running motion.
            let waiting = "";

            await until(async () => {
                waiting = await run<string>(`
                    const motion = document.getAnimations()
                        .filter((each) => each.effect?.getComputedTiming().iterations !== Infinity)
                        .map((each) => [each.animationName ?? each.transitionProperty ?? "script", each.playState,
                            each.effect?.target?.className?.toString().slice(0, 40)].join(" "));

                    return [
                        document.querySelector(".topbar .title-main") ? "" : "no title",
                        document.querySelector(".mobile-rail") ? "a mobile rail" : "",
                        ...motion,
                    ].filter(Boolean).join("; ");
                `);

                return waiting === "";
            }, "the conversation").catch(async () => {
                assert.fail(
                    `${where}: the conversation did not settle: ${waiting} (${await drawing(run)})`,
                );
            });

            const session = await top(run, ".topbar", ".title-main");

            assert.equal(session.pad, inset + room, `${where}: the top bar's room at the top`);
            assert.ok(session.title >= inset + room, `${where}: the title is at ${session.title}`);
            assert.deepEqual(session.blurred, [], `${where}: nothing blurs the title`);
            assert.ok(session.hit, `${where}: nothing lies over the title`);
            assert.equal(
                session.alpha,
                1,
                `${where}: the bar is solid, so the veil over it is even`,
            );
            assert.ok(session.under, `${where}: the conversation starts under the bar`);
        }
    } finally {
        await run(`(await import("/theme.js")).setPrefs({ theme: "pocket-neutral" })`).catch(
            () => undefined,
        );
    }
}

test(
    "on an upright phone's Home Screen app the bars' text starts 24px past the status bar (Chromium)",
    real,
    async (t) => {
        const TOP = 47;
        const chrome = await Chromium.launch(chromium!, mkdtempSync(join(root, "top-edge-")), []);

        t.after(() => chrome.kill());

        /** A signed-in phone page with a status bar `TOP` px tall, a Home Screen app or not. */
        async function visit(homeScreen: boolean) {
            const { connection } = chrome;
            const { targetId } = await connection.send("Target.createTarget", {
                url: "about:blank",
            });
            const { sessionId } = await connection.send("Target.attachToTarget", {
                targetId,
                flatten: true,
            });
            const send = (method: string, params: Record<string, unknown> = {}) =>
                connection.send(method, params, sessionId);

            const run: Run = async <T>(body: string): Promise<T> => {
                const answer = await send("Runtime.evaluate", {
                    expression: `(async () => { ${body} })().then((value) => JSON.stringify(value ?? null))`,
                    awaitPromise: true,
                    returnByValue: true,
                });

                return JSON.parse(answer.result.value as string) as T;
            };

            await send("Page.enable");

            if (homeScreen) {
                await send("Page.addScriptToEvaluateOnNewDocument", { source: HOME_SCREEN });
            }

            await send("Emulation.setDeviceMetricsOverride", {
                width: 390,
                height: 844,
                deviceScaleFactor: 3,
                mobile: true,
            });
            await send("Emulation.setSafeAreaInsetsOverride", {
                insets: { top: TOP, left: 0, bottom: 34, right: 0 },
            });
            await send("Page.navigate", {
                url: `${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`,
            });
            await until(
                () =>
                    run<boolean>(`return !!document.querySelector(".mobile-rail")`).catch(
                        () => false,
                    ),
                "the session list",
                20_000,
            );

            return { run, send };
        }

        try {
            const installed = await visit(true);

            await checkTops(installed.run, TOP, 24, true);

            // On its side the phone draws no veil: the bar keeps only the status bar's room.
            await installed.send("Emulation.setSafeAreaInsetsOverride", {
                insets: { top: 0, left: TOP, bottom: 21, right: TOP },
            });
            await installed.send("Emulation.setDeviceMetricsOverride", {
                width: 844,
                height: 390,
                deviceScaleFactor: 3,
                mobile: true,
            });
            await until(
                async () => (await top(installed.run, ".topbar", ".title-main")).pad === 0,
                "the top bar on its side",
            );

            await checkTops((await visit(false)).run, TOP, 0, false);
        } catch (error) {
            if (error instanceof BrowserError) {
                t.skip("this Chromium cannot fake safe-area insets");

                return;
            }

            throw error;
        }
    },
);

test(
    "on an upright phone's Home Screen app the bars' text starts 24px past the status bar (WebKit)",
    real,
    async (t) => {
        const { webkit } = await import("playwright-core");
        const browser = await webkit.launch().catch((error: unknown) => String(error));

        if (typeof browser === "string") {
            t.skip(
                `no WebKit browser here (npx playwright-core install webkit): ${browser.split("\n")[0]}`,
            );

            return;
        }

        t.after(() => browser.close());

        for (const homeScreen of [true, false]) {
            const context = await browser.newContext({
                viewport: { width: 390, height: 844 },
                deviceScaleFactor: 3,
            });

            await context.addInitScript(NO_SHADOWS);

            if (homeScreen) {
                await context.addInitScript(HOME_SCREEN);
            }

            const page = await context.newPage();
            const run: Run = async <T>(body: string): Promise<T> =>
                JSON.parse(
                    await page.evaluate(
                        `(async () => { ${body} })().then((value) => JSON.stringify(value ?? null))`,
                    ),
                ) as T;

            await page.goto(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
            await until(
                () =>
                    run<boolean>(`return !!document.querySelector(".mobile-rail")`).catch(
                        () => false,
                    ),
                "the session list",
                20_000,
            );
            // WebKit here has no status bar: env(safe-area-inset-top) is 0, and the room is the 24px alone.
            await checkTops(run, 0, homeScreen ? 24 : 0, homeScreen);
            await context.close();
        }
    },
);

// Issue #432: on a phone with a home indicator, the mobile rail already holds the bottom safe area; the home list
// above it must not reserve it a second time. A session has no rail: its message box holds the safe area itself.
test(
    "with a bottom safe-area inset, the mobile rail absorbs it on the list, and a session's message box holds it",
    real,
    async (t) => {
        const BOTTOM = 34;
        const chrome = await Chromium.launch(
            chromium!,
            mkdtempSync(join(root, "bottom-inset-")),
            [],
        );

        t.after(() => chrome.kill());

        async function measure(bottom: number) {
            const { connection } = chrome;
            const { targetId } = await connection.send("Target.createTarget", {
                url: "about:blank",
            });
            const { sessionId } = await connection.send("Target.attachToTarget", {
                targetId,
                flatten: true,
            });
            const send = (method: string, params: Record<string, unknown> = {}) =>
                connection.send(method, params, sessionId);

            const run = async <T>(body: string): Promise<T> => {
                const answer = await send("Runtime.evaluate", {
                    expression: `(async () => { ${body} })().then((value) => JSON.stringify(value ?? null))`,
                    awaitPromise: true,
                    returnByValue: true,
                });

                return JSON.parse(answer.result.value as string) as T;
            };

            await send("Emulation.setDeviceMetricsOverride", {
                width: 390,
                height: 844,
                deviceScaleFactor: 2,
                mobile: true,
            });
            await send("Emulation.setSafeAreaInsetsOverride", {
                insets: { top: 0, left: 0, bottom, right: 0 },
            });
            await send("Page.navigate", {
                url: `${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`,
            });
            await until(
                () =>
                    run<boolean>(
                        `return !!document.querySelector(".mobile-rail") && !!document.querySelector(".home-list > .sessions")`,
                    ).catch(() => false),
                "the home list with mobile rail",
                20_000,
            );

            const homeSessionsPad = await run<number>(
                `return parseFloat(getComputedStyle(document.querySelector(".home-list > .sessions")).paddingBottom);`,
            );

            // The floating rail keeps its gap over the bottom edge, or the inset where that is more.
            const railPad = await run<number>(
                `return Math.round(innerHeight - document.querySelector(".mobile-rail").getBoundingClientRect().bottom);`,
            );

            await run(`(await import("/store.js")).navigate(${Number(first)})`);
            await until(
                () =>
                    run<boolean>(`
                        return !!document.querySelector(".composer-wrap .composer") && !document.querySelector(".mobile-rail")
                            && document.getAnimations().every((each) => each.effect?.getComputedTiming().iterations === Infinity);
                    `),
                "the conversation without the mobile rail",
            );

            const conv = await run<{ composerPad: number; gap: number }>(`
                const wrap = document.querySelector(".composer-wrap");

                return {
                    composerPad: parseFloat(getComputedStyle(wrap).paddingBottom),
                    gap: Math.round(innerHeight - wrap.getBoundingClientRect().bottom),
                };
            `);

            return { homeSessionsPad, railPad, ...conv };
        }

        try {
            const plain = await measure(0);
            const inset = await measure(BOTTOM);

            assert.equal(inset.railPad, BOTTOM, "mobile rail absorbs the bottom safe-area inset");
            assert.equal(
                inset.composerPad,
                plain.composerPad + BOTTOM,
                "with no rail under it, the message box holds the bottom safe-area inset once",
            );
            assert.equal(
                inset.homeSessionsPad,
                plain.homeSessionsPad,
                "home session list does not reserve a second bottom safe-area inset",
            );
            assert.equal(inset.gap, 0, "the message box reaches the bottom of the screen");
            assert.equal(plain.gap, 0, "the message box reaches the bottom of the screen");
        } catch (error) {
            if (error instanceof BrowserError) {
                t.skip("this Chromium cannot fake safe-area insets");

                return;
            }

            throw error;
        }
    },
);

test(
    "Refresh in Changes reads the diffs on screen again, even when the file list is the same",
    real,
    async () => {
        await fresh();

        const requests = await inPage<{ before: number; after: number }>(`
        const { store } = await import("/store.js");
        const { DiffReview } = await import("/diff.js");
        const { h, render } = await import("preact");
        const box = document.createElement("div");
        const fetched = window.fetch;
        let diffs = 0;

        window.fetch = async (url, ...args) => {
            if (String(url).endsWith("/changes")) {
                return new Response(JSON.stringify({ repo: { root: "/tmp", head: "abc" }, more: 0, piOnly: [],
                    files: [{ path: "a.txt", kind: "modified", version: "5:1", added: 1, removed: 1 }] }));
            }

            if (String(url).includes("/changes/diff?")) {
                diffs++;

                return new Response("diff --git a/a.txt b/a.txt\\n--- a/a.txt\\n+++ b/a.txt\\n@@ -1 +1 @@\\n-old\\n+new\\n");
            }

            return fetched(url, ...args);
        };
        /** Wait until \`done\` holds: at most 10 s. */
        const until = async (done, what) => {
            for (const end = Date.now() + 10_000; !done(); ) {
                if (Date.now() > end) {
                    throw new Error("Timed out waiting for " + what);
                }

                await new Promise((resolve) => setTimeout(resolve, 20));
            }
        };

        // In the app, the review scrolls in the Files tile's body (or a sheet's), which it reads its position from.
        box.className = "files-body";
        document.body.append(box);
        render(h(DiffReview, { active: false }), box);
        store.subscribe(() => render(h(DiffReview, { active: false }), box));
        // Changes are read for a session whose view is there, as in the app.
        (await import("/store.js")).navigate(${Number(first)});
        await until(() => box.querySelector('[aria-label="Refresh"]') !== null && diffs > 0, "the diff on screen");
        await new Promise((resolve) => setTimeout(resolve, 300));

        const before = diffs;

        box.querySelector('[aria-label="Refresh"]').click();
        await until(() => diffs > before, "the diff read again");
        await new Promise((resolve) => setTimeout(resolve, 300));
        window.fetch = fetched;

        return JSON.stringify({ before, after: diffs });
    `);

        assert.equal(requests.before, 1);
        assert.equal(requests.after, 2, "Refresh asks for the diff again");
    },
);

test("a sent HEIC photo shows the JPEG the model got", real, async () => {
    const id = await newSession(app);

    await app.commands.configure(id, owner(app), {
        model: { provider: "faux", modelId: "faux-vision" },
    });
    const photo = readFileSync(new URL("./fixtures/photo.heic", import.meta.url));
    const path = join(app.workspace.uploadDirectory(id), "photo.heic");
    const file = { path, name: "photo.heic", mime: "image/heic", size: photo.length };

    writeFileSync(path, photo);
    await say(app, id, "look at this", [file]);

    await fresh();
    await goTo(id);
    await until(
        async () =>
            (await inPage<string>(
                `return JSON.stringify(document.querySelector(".thumbs .thumb img")?.alt ?? "")`,
            )) === "photo.heic",
        "the HEIC photo's thumbnail",
    );
    const thumbnail = await inPage<{ path: string; width: number }>(`
        const image = document.querySelector(".thumbs .thumb img");

        await image.decode();

        return JSON.stringify({ path: new URL(image.src).pathname, width: image.naturalWidth });
    `);

    assert.match(thumbnail.path, /\/image\/\d+\/0$/, "the image stored in the message");
    assert.ok(thumbnail.width > 0);
});

test(
    "browser theme-color and color-scheme stay synced across CSS overrides, previews, and reloads",
    real,
    async () => {
        await fresh();

        const savedCache = await inPage<string | null>(
            `return JSON.stringify(localStorage.getItem("pocket.themeCache"))`,
        );

        try {
            const result = await inPage<{
                before: string;
                beforeMode: string;
                coldFallback: string;
                override: string;
                cachedOverride: string;
                firstPaintColor: string;
                firstPaintMode: string;
                previewColor: string;
                previewMode: string;
                previewCacheUnchanged: boolean;
                afterPreviewNullColor: string;
                afterPreviewNullMode: string;
                restored: string;
                restoredMode: string;
            }>(`
            const { apply, preview } = await import("/theme.js");
            const tint = () => document.querySelector('meta[name="theme-color"]').content;
            const scheme = () => document.querySelector('meta[name="color-scheme"]').content;

            apply();

            const before = tint();
            const beforeMode = scheme();
            const style = document.createElement("style");

            style.id = "test-theme-override";
            document.head.append(style);

            try {
                document.querySelector('meta[name="theme-color"]').setAttribute("content", "#000000");
                style.textContent = "@layer theme { :root { --bg: ; } }";
                apply();

                const coldFallback = tint();

                style.textContent = "@layer theme { :root { --bg: #123456; } }";
                document.dispatchEvent(new Event("pocket:theme"));

                const override = tint();
                const cached = JSON.parse(localStorage.getItem("pocket.themeCache"));
                const cachedOverride = cached.color;

                localStorage.setItem(
                    "pocket.themeCache",
                    JSON.stringify({
                        ...cached,
                        attrs: { ...cached.attrs, mode: "light" },
                        color: "#123456",
                    }),
                );

                const html = (await (await fetch("/")).text()).replace(
                    '<script type="module" src="/app.js"></script>',
                    "",
                );
                const frame = document.createElement("iframe");

                frame.hidden = true;

                let firstPaintColor = "";
                let firstPaintMode = "";

                try {
                    await new Promise((resolve, reject) => {
                        frame.onload = resolve;
                        frame.onerror = reject;
                        frame.srcdoc = html;
                        document.body.append(frame);
                    });
                    firstPaintColor =
                        frame.contentDocument.querySelector('meta[name="theme-color"]').content;
                    firstPaintMode =
                        frame.contentDocument.querySelector('meta[name="color-scheme"]').content;
                } finally {
                    frame.remove();
                }

                style.remove();
                apply();

                const cacheBeforePreview = localStorage.getItem("pocket.themeCache");

                preview("catppuccin-latte");
                document.dispatchEvent(new Event("pocket:theme"));

                const previewColor = tint();
                const previewMode = scheme();
                const previewCacheUnchanged =
                    localStorage.getItem("pocket.themeCache") === cacheBeforePreview;

                preview(null);

                const afterPreviewNullColor = tint();
                const afterPreviewNullMode = scheme();

                apply();

                return JSON.stringify({
                    before,
                    beforeMode,
                    coldFallback,
                    override,
                    cachedOverride,
                    firstPaintColor,
                    firstPaintMode,
                    previewColor,
                    previewMode,
                    previewCacheUnchanged,
                    afterPreviewNullColor,
                    afterPreviewNullMode,
                    restored: tint(),
                    restoredMode: scheme(),
                });
            } finally {
                style.remove();
                preview(null);
                apply();
            }
        `);

            assert.equal(result.coldFallback, result.before);
            assert.equal(result.override, "#123456");
            assert.equal(result.cachedOverride, "#123456");
            assert.equal(result.firstPaintColor, "#123456");
            assert.equal(result.firstPaintMode, "light");
            assert.equal(result.previewColor, "#eff1f5");
            assert.equal(result.previewMode, "light");
            assert.equal(result.previewCacheUnchanged, true);
            assert.equal(result.afterPreviewNullColor, result.before);
            assert.equal(result.afterPreviewNullMode, result.beforeMode);
            assert.equal(result.restored, result.before);
            assert.equal(result.restoredMode, result.beforeMode);

            await page.evaluate(`
            const cached = JSON.parse(localStorage.getItem("pocket.themeCache"));

            localStorage.setItem(
                "pocket.themeCache",
                JSON.stringify({ ...cached, color: "#123456" }),
            );
        `);
            await page.navigate(`${base}/?noext=1`);
            await until(
                async () =>
                    (await inPage<boolean>(
                        `return JSON.stringify(document.querySelector(${JSON.stringify(row(first))}) !== null)`,
                    )) === true,
                "the session list in safe mode",
                20_000,
            );

            const safeReload = await inPage<{ color: string; cachedColor: string; mode: string }>(`
            return JSON.stringify({
                color: document.querySelector('meta[name="theme-color"]').content,
                cachedColor: JSON.parse(localStorage.getItem("pocket.themeCache")).color,
                mode: document.querySelector('meta[name="color-scheme"]').content,
            });
        `);

            assert.equal(safeReload.color, result.before);
            assert.equal(safeReload.cachedColor, result.before);
            assert.equal(safeReload.mode, result.beforeMode);
        } finally {
            await page.evaluate(`
            sessionStorage.removeItem("pocket.noext");
            document.getElementById("test-theme-override")?.remove();
            document.documentElement.style.removeProperty("--bg");

            const saved = ${JSON.stringify(savedCache)};

            if (saved === null) {
                localStorage.removeItem("pocket.themeCache");
            } else {
                localStorage.setItem("pocket.themeCache", saved);
            }
        `);
            await fresh();
            await page.evaluate(`
            const { apply, preview } = await import("/theme.js");

            preview(null);
            apply();
        `);
        }
    },
);

test(
    "a paired palette keeps the system's half when apply runs before themes are listed",
    real,
    async () => {
        const chrome = await Chromium.launch(chromium!, join(root, "theme-pair-browser"), []);

        try {
            const cdp = chrome.connection;
            const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
            const { sessionId } = await cdp.send("Target.attachToTarget", {
                targetId,
                flatten: true,
            });
            const send = (method: string, params: Record<string, unknown> = {}) =>
                cdp.send(method, params, sessionId);

            await send("Page.enable");
            await send("Runtime.enable");

            const run = async (expression: string) => {
                const { result, exceptionDetails } = await send("Runtime.evaluate", {
                    expression,
                    returnByValue: true,
                    awaitPromise: true,
                });

                assert.equal(exceptionDetails, undefined, JSON.stringify(exceptionDetails));

                return result.value;
            };

            await send("Emulation.setEmulatedMedia", {
                features: [{ name: "prefers-color-scheme", value: "dark" }],
            });

            const poll = async (expression: string) => {
                try {
                    return await run(expression);
                } catch {
                    return undefined;
                }
            };

            await send("Page.navigate", {
                url: `${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`,
            });
            await until(
                async () => {
                    const state = await poll(
                        `JSON.stringify({
                        href: location.href,
                        ready: document.readyState,
                        map: Boolean(document.querySelector('script[type="importmap"]')),
                    })`,
                    );

                    if (state === undefined) {
                        return false;
                    }

                    const page = JSON.parse(state);

                    return page.href.startsWith(base) && page.ready !== "loading";
                },
                "the app page",
                20_000,
            );
            await until(
                async () =>
                    (await poll(`(async () => {
                        const { store } = await import("/store.js");

                        return Boolean(
                            store.state.me &&
                            Array.isArray(store.state.themeList) &&
                            store.state.themeList.some((each) => each.id === "duo") &&
                            document.querySelector(".home-list .session-row")
                        );
                    })()`)) === true,
                "the app with the paired theme",
                20_000,
            );
            const darkCache = JSON.parse(
                await run(`(async () => {
                    const { apply, setPrefs } = await import("/theme.js");

                    setPrefs({ theme: "duo" });
                    apply();

                    return localStorage.getItem("pocket.themeCache");
                })()`),
            );

            assert.equal(darkCache.attrs.mode, "dark");
            assert.equal(darkCache.color, "#222233");
            assert.equal(darkCache.pair?.dark?.color, "#222233");
            assert.equal(darkCache.pair?.light?.color, "#ddeeff");

            // Close the app, switch the system to light, and load it again.
            await send("Page.navigate", { url: "about:blank" });
            await until(
                async () => (await poll(`location.href === "about:blank"`)) === true,
                "the app to close",
                10_000,
            );
            await send("Emulation.setEmulatedMedia", {
                features: [{ name: "prefers-color-scheme", value: "light" }],
            });
            await send("Page.addScriptToEvaluateOnNewDocument", {
                source: `
                    window.__themeStates = [];
                    const record = () => {
                        const root = document.documentElement;

                        if (!root) {
                            return;
                        }

                        window.__themeStates.push({
                            mode: root.dataset.mode ?? null,
                            scheme:
                                document.querySelector('meta[name="color-scheme"]')?.content ?? null,
                            tint:
                                document.querySelector('meta[name="theme-color"]')?.content ?? null,
                            bg: getComputedStyle(root).getPropertyValue("--bg").trim(),
                        });
                    };

                    new MutationObserver(record).observe(document, {
                        attributes: true,
                        attributeFilter: ["data-mode", "content"],
                        subtree: true,
                    });
                `,
            });
            await send("Page.navigate", { url: `${base}/` });
            await until(
                async () =>
                    (await poll(`Boolean(
                        location.origin === ${JSON.stringify(base)} &&
                        document.querySelector('script[type="importmap"]') &&
                        document.querySelector(".home-list .session-row")
                    )`)) === true,
                "the reopened app page",
                20_000,
            );
            await until(
                async () =>
                    (await poll(`(async () => {
                        const { store } = await import("/store.js");
                        const root = document.documentElement;

                        return Boolean(
                            store.state.me &&
                            Array.isArray(store.state.themeList) &&
                            document.querySelector(".home-list .session-row") &&
                            root.dataset.mode === "light" &&
                            getComputedStyle(root).getPropertyValue("--bg").trim() === "#ddeeff"
                        );
                    })()`)) === true,
                "the app reopened in light mode",
                20_000,
            );
            const result = JSON.parse(
                await run(`JSON.stringify({
                    states: window.__themeStates,
                    mode: document.documentElement.dataset.mode,
                    scheme: document.querySelector('meta[name="color-scheme"]').content,
                    tint: document.querySelector('meta[name="theme-color"]').content,
                    bg: getComputedStyle(document.documentElement).getPropertyValue("--bg").trim(),
                    cache: JSON.parse(localStorage.getItem("pocket.themeCache")),
                })`),
            );

            assert.deepEqual(
                result.states.filter((each: { mode: string | null }) => each.mode === "dark"),
                [],
                "early apply must not restore the cached dark mode over the light first paint",
            );
            assert.equal(result.mode, "light");
            assert.equal(result.scheme, "light");
            assert.equal(result.tint, "#ddeeff");
            assert.equal(result.bg, "#ddeeff");
            assert.equal(result.cache.attrs.mode, "light");
            assert.equal(result.cache.color, "#ddeeff");

            const flip = JSON.parse(
                await run(`(async () => {
                    const { store } = await import("/store.js");
                    const { apply } = await import("/theme.js");
                    const root = document.documentElement;
                    const meta = document.querySelector('meta[name="theme-color"]');

                    store.set({ themeList: undefined });
                    apply();

                    const cache = JSON.parse(localStorage.getItem("pocket.themeCache"));
                    const dark = cache.pair.dark.palette;

                    localStorage.setItem(
                        "pocket.themeCache",
                        JSON.stringify({ ...cache, palette: dark, color: "#222233" }),
                    );

                    const style = document.createElement("style");

                    style.id = "test-pair-empty-bg";
                    style.textContent = "@layer theme { :root { --bg: ; } }";
                    document.head.append(style);
                    meta.setAttribute("content", "#000000");
                    document.dispatchEvent(new Event("pocket:theme"));
                    const fallbackTint = meta.content;

                    style.remove();

                    return JSON.stringify({
                        fallbackTint,
                        cachedFallback: JSON.parse(localStorage.getItem("pocket.themeCache"))
                            .color,
                    });
                })()`),
            );

            assert.equal(flip.fallbackTint, "#ddeeff");
            assert.equal(flip.cachedFallback, "#ddeeff");

            await send("Emulation.setEmulatedMedia", {
                features: [{ name: "prefers-color-scheme", value: "dark" }],
            });
            const flipped = JSON.parse(
                await run(`(async () => {
                    const { apply } = await import("/theme.js");
                    const root = document.documentElement;

                    apply();
                    await new Promise(requestAnimationFrame);

                    return JSON.stringify({
                        mode: root.dataset.mode,
                        bg: getComputedStyle(root).getPropertyValue("--bg").trim(),
                        tint: document.querySelector('meta[name="theme-color"]').content,
                    });
                })()`),
            );

            assert.equal(flipped.mode, "dark");
            assert.equal(flipped.bg, "#222233");
            assert.equal(flipped.tint, "#222233");
        } finally {
            chrome.kill();
            await chrome.exited;
        }
    },
);

test(
    "canceling a preview after a theme stylesheet loads caches the resolved background",
    real,
    async () => {
        await fresh();
        const saved = await inPage<{
            cache: string | null;
            appearance: string | null;
            chosen: string | null;
        }>(`
            return JSON.stringify({
                cache: localStorage.getItem("pocket.themeCache"),
                appearance: localStorage.getItem("pocket.appearance"),
                chosen: localStorage.getItem("pocket.themeChosen"),
            });
        `);

        try {
            const result = await inPage<{
                before: string;
                previewCache: string;
                previewMeta: string;
                resolved: string;
                settledCache: string;
                afterMeta: string;
                cached: string;
            }>(`
                const { apply, prefs, preview, setPrefs } = await import("/theme.js");
                const root = document.documentElement;
                const meta = document.querySelector('meta[name="theme-color"]');
                const resolved = () => getComputedStyle(root).getPropertyValue("--bg").trim().toLowerCase();

                preview(null);

                if (prefs().look !== "pocket") {
                    let switched = false;
                    const onPocket = () => {
                        switched = true;
                    };

                    document.addEventListener("pocket:theme", onPocket);
                    setPrefs({ look: "pocket" });
                    await new Promise((resolve) => {
                        const started = performance.now();
                        const check = () => {
                            if (switched || performance.now() - started > 5000) {
                                resolve();
                            } else {
                                setTimeout(check, 20);
                            }
                        };

                        check();
                    });
                    document.removeEventListener("pocket:theme", onPocket);
                }

                apply();
                const before = JSON.parse(localStorage.getItem("pocket.themeCache")).color;
                let settled = false;
                const onTheme = () => {
                    if (resolved() === "#abcdef") {
                        settled = true;
                    }
                };

                document.addEventListener("pocket:theme", onTheme);

                try {
                    setPrefs({ look: "tinted" });
                    preview("catppuccin-latte");
                    const previewCache = JSON.parse(
                        localStorage.getItem("pocket.themeCache"),
                    ).color;
                    const previewMeta = meta.content;

                    await new Promise((resolve) => {
                        const started = performance.now();
                        const check = () => {
                            if (settled || performance.now() - started > 5000) {
                                resolve();
                            } else {
                                setTimeout(check, 20);
                            }
                        };

                        check();
                    });
                    const resolvedNow = resolved();
                    const settledCache = JSON.parse(
                        localStorage.getItem("pocket.themeCache"),
                    ).color;

                    preview(null);

                    return JSON.stringify({
                        before,
                        previewCache,
                        previewMeta,
                        resolved: resolvedNow,
                        settledCache,
                        afterMeta: meta.content,
                        cached: JSON.parse(localStorage.getItem("pocket.themeCache")).color,
                    });
                } finally {
                    document.removeEventListener("pocket:theme", onTheme);
                    preview(null);
                    setPrefs({ look: "pocket" });
                    apply();
                }
            `);

            assert.equal(result.resolved, "#abcdef");
            assert.equal(result.previewMeta, "#eff1f5");
            assert.equal(result.previewCache, result.before);
            assert.equal(result.settledCache, result.before);
            assert.equal(result.afterMeta.toLowerCase(), "#abcdef");
            assert.equal(result.cached.toLowerCase(), "#abcdef");
        } finally {
            await page.evaluate(`
                const saved = ${JSON.stringify(saved)};
                const { apply, preview } = await import("/theme.js");

                for (const [key, value] of [
                    ["pocket.themeCache", saved.cache],
                    ["pocket.appearance", saved.appearance],
                    ["pocket.themeChosen", saved.chosen],
                ]) {
                    if (value === null) {
                        localStorage.removeItem(key);
                    } else {
                        localStorage.setItem(key, value);
                    }
                }

                preview(null);
                apply();
            `);
        }
    },
);

test(
    "a pocket:theme event with an empty --bg falls back to the current palette background",
    real,
    async () => {
        await fresh();
        const result = await inPage<{ before: string; expected: string; tint: string }>(`
            const { apply, paletteOf, preview, themeVars } = await import("/theme.js");
            const root = document.documentElement;
            const meta = document.querySelector('meta[name="theme-color"]');
            const style = document.createElement("style");

            preview(null);
            apply();
            const expected = themeVars(paletteOf())["--o-bg"];
            const before = meta.content;
            style.id = "test-empty-bg";

            document.head.append(style);

            try {
                style.textContent = "@layer theme { :root { --bg: ; } }";
                meta.setAttribute("content", "#000000");
                document.dispatchEvent(new Event("pocket:theme"));

                return JSON.stringify({ before, expected, tint: meta.content });
            } finally {
                style.remove();
                apply();
            }
        `);

        assert.equal(result.expected, result.before);
        assert.equal(result.tint, result.expected);
    },
);

test(
    "two tabs do not overwrite each other's cached palette color after a preview",
    real,
    async () => {
        const chrome = await Chromium.launch(chromium!, join(root, "theme-tabs-browser"), []);

        try {
            const cdp = chrome.connection;

            const openTab = async () => {
                const { targetId } = await cdp.send("Target.createTarget", {
                    url: "about:blank",
                });
                const { sessionId } = await cdp.send("Target.attachToTarget", {
                    targetId,
                    flatten: true,
                });
                const send = (method: string, params: Record<string, unknown> = {}) =>
                    cdp.send(method, params, sessionId);

                const run = async (expression: string) => {
                    const { result, exceptionDetails } = await send("Runtime.evaluate", {
                        expression,
                        returnByValue: true,
                        awaitPromise: true,
                    });

                    assert.equal(exceptionDetails, undefined, JSON.stringify(exceptionDetails));

                    return result.value;
                };

                const poll = async (expression: string) => {
                    try {
                        return await run(expression);
                    } catch {
                        return undefined;
                    }
                };

                await send("Page.enable");
                await send("Runtime.enable");
                await send("Emulation.setEmulatedMedia", {
                    features: [{ name: "prefers-color-scheme", value: "dark" }],
                });

                return { send, run, poll };
            };

            const ready = `(async () => {
                const { store } = await import("/store.js");

                return Boolean(
                    store.state.me &&
                    Array.isArray(store.state.themeList) &&
                    store.state.themeList.some((each) => each.id === "tinted") &&
                    document.querySelector(".home-list .session-row")
                );
            })()`;

            const first = await openTab();

            await first.send("Page.navigate", {
                url: `${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`,
            });
            await until(
                async () => {
                    const state = await first.poll(
                        `JSON.stringify({
                        href: location.href,
                        ready: document.readyState,
                        map: Boolean(document.querySelector('script[type="importmap"]')),
                    })`,
                    );

                    if (state === undefined) {
                        return false;
                    }

                    const page = JSON.parse(state);

                    return page.href.startsWith(base) && page.ready !== "loading";
                },
                "the first tab's app page",
                20_000,
            );
            await until(async () => (await first.poll(ready)) === true, "the first tab", 20_000);

            const second = await openTab();

            await second.send("Page.navigate", { url: `${base}/` });
            await until(
                async () => {
                    const page = await second.poll(
                        `Boolean(document.querySelector('script[type="importmap"]'))`,
                    );

                    return page === true;
                },
                "the second tab's app page",
                20_000,
            );
            await until(async () => (await second.poll(ready)) === true, "the second tab", 20_000);

            const chosen = JSON.parse(
                await second.run(`(async () => {
                    const { prefs, setPrefs } = await import("/theme.js");

                    setPrefs({ theme: "catppuccin-latte" });

                    return JSON.stringify({
                        theme: prefs().theme,
                        cache: JSON.parse(localStorage.getItem("pocket.themeCache")),
                    });
                })()`),
            );

            assert.equal(chosen.theme, "catppuccin-latte");
            assert.equal(chosen.cache.attrs.colors, "catppuccin-latte");
            assert.equal(chosen.cache.color, "#eff1f5");

            const afterCancel = JSON.parse(
                await first.run(`(async () => {
                    const { prefs, preview } = await import("/theme.js");
                    const meta = document.querySelector('meta[name="theme-color"]');

                    preview("tokyo-night");
                    const previewColor = meta.content;
                    preview(null);

                    const cache = JSON.parse(localStorage.getItem("pocket.themeCache"));

                    return JSON.stringify({
                        theme: prefs().theme,
                        previewColor,
                        meta: meta.content,
                        color: cache.color,
                        colors: cache.attrs.colors,
                        paletteBg: cache.palette["--o-bg"],
                    });
                })()`),
            );

            assert.equal(afterCancel.theme, "pocket-neutral");
            assert.equal(afterCancel.previewColor, "#1a1b26");
            assert.equal(afterCancel.meta, "#14161b");
            assert.equal(afterCancel.colors, "catppuccin-latte");
            assert.equal(afterCancel.paletteBg, "#eff1f5");
            assert.equal(afterCancel.color, "#eff1f5");

            const firstPaint = JSON.parse(
                await second.run(`(async () => {
                    const html = (await (await fetch("/")).text()).replace(
                        '<script type="module" src="/app.js"></script>',
                        "",
                    );
                    const frame = document.createElement("iframe");

                    frame.hidden = true;

                    try {
                        await new Promise((resolve, reject) => {
                            frame.onload = resolve;
                            frame.onerror = reject;
                            frame.srcdoc = html;
                            document.body.append(frame);
                        });

                        return JSON.stringify({
                            color: frame.contentDocument.querySelector(
                                'meta[name="theme-color"]',
                            ).content,
                            mode: frame.contentDocument.querySelector(
                                'meta[name="color-scheme"]',
                            ).content,
                        });
                    } finally {
                        frame.remove();
                    }
                })()`),
            );

            assert.equal(firstPaint.color, "#eff1f5");
            assert.equal(firstPaint.mode, "light");
        } finally {
            chrome.kill();
            await chrome.exited;
        }
    },
);

test(
    "canceling a preview while the next theme stylesheet loads keeps the fallback cache",
    real,
    async () => {
        await fresh();
        const saved = await inPage<{
            cache: string | null;
            appearance: string | null;
            chosen: string | null;
        }>(`
            return JSON.stringify({
                cache: localStorage.getItem("pocket.themeCache"),
                appearance: localStorage.getItem("pocket.appearance"),
                chosen: localStorage.getItem("pocket.themeChosen"),
            });
        `);

        try {
            const result = await inPage<{
                before: string;
                tintedResolved: string;
                afterCancel: string;
                settledResolved: string;
                meta: string;
                cached: string;
                look: string;
            }>(`
                const { apply, prefs, preview, setPrefs } = await import("/theme.js");
                const root = document.documentElement;
                const meta = document.querySelector('meta[name="theme-color"]');
                const resolved = () =>
                    getComputedStyle(root).getPropertyValue("--bg").trim().toLowerCase();
                const cacheColor = () =>
                    JSON.parse(localStorage.getItem("pocket.themeCache")).color;
                const waitForTheme = (match) =>
                    new Promise((resolve) => {
                        const timer = setTimeout(done, 5000);
                        const on = () => {
                            const current = document.getElementById("pocket-theme");

                            if ((current?.textContent ?? "").includes(match)) {
                                done();
                            }
                        };
                        function done() {
                            clearTimeout(timer);
                            document.removeEventListener("pocket:theme", on);
                            resolve();
                        }
                        document.addEventListener("pocket:theme", on);
                    });

                preview(null);

                if (prefs().look !== "pocket") {
                    const back = waitForTheme("/themes/pocket/");

                    setPrefs({ look: "pocket" });
                    await back;
                }

                let ready = waitForTheme("/themes/tinted/");

                setPrefs({ look: "tinted" });
                await ready;
                apply();

                const before = cacheColor();
                const tintedResolved = resolved();

                const settled = waitForTheme("/themes/empty/");

                setPrefs({ look: "empty" });
                preview("tokyo-night");
                preview(null);

                const afterCancel = cacheColor();

                await settled;
                await new Promise((resolve) => setTimeout(resolve, 0));

                return JSON.stringify({
                    before,
                    tintedResolved,
                    afterCancel,
                    settledResolved: resolved(),
                    meta: meta.content,
                    cached: cacheColor(),
                    look: prefs().look,
                });
            `);

            assert.equal(result.before, "#abcdef");
            assert.equal(result.tintedResolved, "#abcdef");
            assert.equal(result.look, "empty");
            assert.equal(result.afterCancel, "#14161b");
            assert.equal(result.settledResolved, "");
            assert.equal(result.meta, "#14161b");
            assert.equal(result.cached, "#14161b");
        } finally {
            await page.evaluate(`
                const { apply, preview, setPrefs } = await import("/theme.js");

                preview(null);

                if ((await import("/theme.js")).prefs().look !== "pocket") {
                    setPrefs({ look: "pocket" });
                }

                apply();
            `);
            await page.evaluate(`
                const saved = ${JSON.stringify(saved)};

                for (const [key, value] of [
                    ["pocket.themeCache", saved.cache],
                    ["pocket.appearance", saved.appearance],
                    ["pocket.themeChosen", saved.chosen],
                ]) {
                    if (value === null) {
                        localStorage.removeItem(key);
                    } else {
                        localStorage.setItem(key, value);
                    }
                }
            `);
        }
    },
);

test(
    "theme cache with the same palette and look names but changed values or CSS is not overwritten",
    real,
    async () => {
        await fresh();
        const saved = await inPage<string | null>(
            `return JSON.stringify(localStorage.getItem("pocket.themeCache"))`,
        );

        try {
            const result = await inPage<{
                paletteColor: string;
                paletteBg: string;
                cssColor: string;
                cssUrl: string;
            }>(`
                const { apply, paletteOf, preview, themeVars } = await import("/theme.js");
                const raw = (() => {
                    preview(null);
                    apply();

                    return JSON.parse(localStorage.getItem("pocket.themeCache"));
                })();
                const active = themeVars(paletteOf());
                const otherPalette = { ...raw.palette, "--o-bg": "#112233" };

                localStorage.setItem(
                    "pocket.themeCache",
                    JSON.stringify({ ...raw, palette: otherPalette, color: "#112233" }),
                );
                preview("tokyo-night");
                preview(null);

                const afterPalette = JSON.parse(localStorage.getItem("pocket.themeCache"));
                const otherCss = ["/themes/tinted/AAAAAAAAAAAA/theme.css"];

                localStorage.setItem(
                    "pocket.themeCache",
                    JSON.stringify({
                        ...raw,
                        palette: active,
                        css: otherCss,
                        color: "#445566",
                    }),
                );
                preview("tokyo-night");
                preview(null);

                const afterCss = JSON.parse(localStorage.getItem("pocket.themeCache"));
                preview(null);
                apply();

                return JSON.stringify({
                    paletteColor: afterPalette.color,
                    paletteBg: afterPalette.palette["--o-bg"],
                    cssColor: afterCss.color,
                    cssUrl: afterCss.css[0],
                });
            `);

            assert.equal(result.paletteColor, "#112233");
            assert.equal(result.paletteBg, "#112233");
            assert.equal(result.cssColor, "#445566");
            assert.equal(result.cssUrl, "/themes/tinted/AAAAAAAAAAAA/theme.css");
        } finally {
            await page.evaluate(`
                const saved = ${JSON.stringify(saved)};
                const { apply, preview } = await import("/theme.js");

                if (saved === null) {
                    localStorage.removeItem("pocket.themeCache");
                } else {
                    localStorage.setItem("pocket.themeCache", saved);
                }

                preview(null);
                apply();
            `);
        }
    },
);

test(
    "a late theme stylesheet load updates meta and cache after the load timeout",
    real,
    async () => {
        const tab = await separateTab("theme-slow-browser", "dark");

        try {
            const paused: string[] = [];

            tab.cdp.listen(tab.sessionId, (method, params) => {
                if (
                    method === "Fetch.requestPaused" &&
                    String(params.request?.url ?? "").includes("/themes/slow/")
                ) {
                    paused.push(String(params.request.url));
                    setTimeout(() => {
                        void tab.cdp
                            .send(
                                "Fetch.continueRequest",
                                { requestId: params.requestId },
                                tab.sessionId,
                            )
                            .catch(() => {});
                    }, 5200);
                }
            });
            await tab.send("Fetch.enable", {
                patterns: [{ urlPattern: "*themes/slow*", requestStage: "Request" }],
            });
            await openTabApp(tab, "slow");
            await tab.run(`(() => {
                window.__themeEvents = [];
                const root = document.documentElement;
                const meta = document.querySelector('meta[name="theme-color"]');

                document.addEventListener("pocket:theme", () => {
                    window.__themeEvents.push({
                        at: performance.now(),
                        resolved: getComputedStyle(root).getPropertyValue("--bg").trim(),
                        meta: meta.content,
                        cache: JSON.parse(localStorage.getItem("pocket.themeCache")).color,
                    });
                });

                return "ok";
            })()`);
            await tab.run(`(async () => {
                const { setPrefs } = await import("/theme.js");

                window.__slowSet = performance.now();
                setPrefs({ look: "slow" });

                return "ok";
            })()`);
            await until(
                async () =>
                    (await tab.poll(`Boolean(
                        window.__themeEvents?.length >= 1 &&
                        performance.now() >= window.__slowSet + 3900
                    )`)) === true,
                "the stylesheet load timeout",
                10_000,
            );
            const timedOut = JSON.parse(
                await tab.run(`JSON.stringify({
                    events: window.__themeEvents.length,
                    paused: ${JSON.stringify(paused)},
                    resolved: window.__themeEvents[0]?.resolved ?? null,
                    meta: document.querySelector('meta[name="theme-color"]').content,
                    cache: JSON.parse(localStorage.getItem("pocket.themeCache")).color,
                })`),
            );

            assert.equal(timedOut.events, 1);
            assert.equal(timedOut.resolved, "#14161b");
            assert.equal(timedOut.meta, "#14161b");
            assert.equal(timedOut.cache, "#14161b");

            await new Promise((resolve) => setTimeout(resolve, 3000));

            const loaded = JSON.parse(
                await tab.run(`JSON.stringify({
                    events: window.__themeEvents.length,
                    paused: ${JSON.stringify(paused)},
                    resolved: window.__themeEvents[1]?.resolved ?? null,
                    meta: document.querySelector('meta[name="theme-color"]').content,
                    cache: JSON.parse(localStorage.getItem("pocket.themeCache")).color,
                })`),
            );

            assert.ok(loaded.paused.length > 0);
            assert.equal(loaded.events, 2);
            assert.equal(loaded.resolved, "#a1b2c3");
            assert.equal(loaded.meta, "#a1b2c3");
            assert.equal(loaded.cache, "#a1b2c3");

            await tab.run(`(async () => {
                const { setPrefs } = await import("/theme.js");

                setPrefs({ look: "tinted" });

                return "ok";
            })()`);
            await until(
                async () =>
                    (await tab.poll(
                        `window.__themeEvents.length >= 3 &&
                        document.querySelector('meta[name="theme-color"]').content === "#abcdef"`,
                    )) === true,
                "the fast stylesheet load",
                5_000,
            );
            await new Promise((resolve) => setTimeout(resolve, 300));
            assert.equal(
                JSON.parse(await tab.run(`JSON.stringify(window.__themeEvents.length)`)),
                3,
            );
        } finally {
            tab.chrome.kill();
            await tab.chrome.exited;
        }
    },
);

test(
    "apply keeps the inactive pair half's resolved override when switching modes",
    real,
    async () => {
        const tab = await separateTab("theme-pair-override-browser", "dark");

        try {
            await openTabApp(tab, "paired-css");
            await tab.run(`(async () => {
                const { setPrefs } = await import("/theme.js");

                setPrefs({ look: "paired-css", theme: "paired-css" });

                return "ok";
            })()`);
            await until(
                async () =>
                    (await tab.poll(`(async () => {
                        const root = document.documentElement;
                        const cache = JSON.parse(
                            localStorage.getItem("pocket.themeCache") || "null",
                        );

                        return Boolean(
                            cache?.pair?.dark?.color === "#123456" &&
                            cache.attrs?.theme === "paired-css" &&
                            cache.attrs?.colors === "paired-css" &&
                            getComputedStyle(root).getPropertyValue("--bg").trim() ===
                                "#123456" &&
                            document.querySelectorAll("style[data-urls]").length <= 1
                        );
                    })()`)) === true,
                "the paired theme's dark override",
                20_000,
            );
            await tab.emulate("light");
            const light = JSON.parse(
                await tab.run(`(async () => {
                    const { apply } = await import("/theme.js");
                    const root = document.documentElement;

                    apply();
                    await new Promise(requestAnimationFrame);

                    const cache = JSON.parse(localStorage.getItem("pocket.themeCache"));

                    return JSON.stringify({
                        mode: root.dataset.mode,
                        bg: getComputedStyle(root).getPropertyValue("--bg").trim(),
                        tint: document.querySelector('meta[name="theme-color"]').content,
                        darkColor: cache.pair?.dark?.color ?? null,
                        lightColor: cache.pair?.light?.color ?? null,
                    });
                })()`),
            );

            assert.equal(light.mode, "light");
            assert.equal(light.bg, "#654321");
            assert.equal(light.tint, "#654321");
            assert.equal(light.lightColor, "#654321");
            assert.equal(light.darkColor, "#123456");

            await tab.send("Page.navigate", { url: "about:blank" });
            await until(
                async () => (await tab.poll(`location.href === "about:blank"`)) === true,
                "the app to close",
                10_000,
            );
            await tab.emulate("dark");
            await tab.send("Page.addScriptToEvaluateOnNewDocument", {
                source: `
                    window.__themeStates = [];
                    const record = () => {
                        const root = document.documentElement;

                        if (!root) {
                            return;
                        }

                        window.__themeStates.push({
                            mode: root.dataset.mode ?? null,
                            tint:
                                document.querySelector('meta[name="theme-color"]')?.content ?? null,
                            bg: getComputedStyle(root).getPropertyValue("--bg").trim(),
                        });
                    };

                    new MutationObserver(record).observe(document, {
                        attributes: true,
                        attributeFilter: ["data-mode", "content"],
                        subtree: true,
                    });
                `,
            });
            await tab.send("Page.navigate", { url: `${base}/` });
            await until(
                async () =>
                    (await tab.poll(`Boolean(
                        location.origin === ${JSON.stringify(base)} &&
                        document.querySelector('script[type="importmap"]') &&
                        document.readyState !== "loading"
                    )`)) === true,
                "the reopened app page",
                20_000,
            );
            await until(
                async () =>
                    (await tab.poll(`(async () => {
                        const { store } = await import("/store.js");

                        return Boolean(
                            store.state.me &&
                            Array.isArray(store.state.themeList) &&
                            document.querySelector(".home-list .session-row") &&
                            window.__themeStates.length > 0
                        );
                    })()`)) === true,
                "the app reopened in dark mode",
                20_000,
            );
            const reopened = JSON.parse(
                await tab.run(`JSON.stringify({
                    first: window.__themeStates[0] ?? null,
                    mode: document.documentElement.dataset.mode,
                    cache: JSON.parse(localStorage.getItem("pocket.themeCache")),
                })`),
            );

            assert.equal(reopened.first?.mode, "dark");
            assert.equal(reopened.first?.tint, "#123456");
            assert.equal(reopened.mode, "dark");
            assert.equal(reopened.cache.pair.dark.color, "#123456");
            assert.equal(reopened.cache.pair.light.color, "#654321");
        } finally {
            tab.chrome.kill();
            await tab.chrome.exited;
        }
    },
);

test(
    "switching to an identically valued paired palette rebuilds the inactive half",
    real,
    async () => {
        const tab = await separateTab("theme-pair-id-browser", "dark");

        try {
            await openTabApp(tab, "duoa");
            await tab.run(`(async () => {
                const { setPrefs } = await import("/theme.js");

                setPrefs({ look: "pairid", theme: "duoa" });

                return "ok";
            })()`);
            await until(
                async () =>
                    (await tab.poll(`(async () => {
                        const root = document.documentElement;
                        const cache = JSON.parse(
                            localStorage.getItem("pocket.themeCache") || "null",
                        );

                        return Boolean(
                            cache?.pair?.dark?.color === "#123456" &&
                            cache.attrs?.theme === "pairid" &&
                            cache.attrs?.colors === "duoa" &&
                            getComputedStyle(root).getPropertyValue("--bg").trim() ===
                                "#123456" &&
                            document.querySelectorAll("style[data-urls]").length <= 1
                        );
                    })()`)) === true,
                "the first paired palette's dark override",
                20_000,
            );
            await tab.emulate("light");
            const afterLight = JSON.parse(
                await tab.run(`(async () => {
                    const { apply } = await import("/theme.js");
                    const root = document.documentElement;

                    apply();
                    await new Promise(requestAnimationFrame);

                    const cache = JSON.parse(localStorage.getItem("pocket.themeCache"));

                    return JSON.stringify({
                        mode: root.dataset.mode,
                        colors: cache.attrs?.colors,
                        darkColor: cache.pair?.dark?.color ?? null,
                    });
                })()`),
            );

            assert.equal(afterLight.mode, "light");
            assert.equal(afterLight.colors, "duoa");
            assert.equal(afterLight.darkColor, "#123456");

            const switched = JSON.parse(
                await tab.run(`(async () => {
                    const { setPrefs } = await import("/theme.js");
                    const root = document.documentElement;

                    setPrefs({ theme: "duob" });
                    await new Promise(requestAnimationFrame);

                    const cache = JSON.parse(localStorage.getItem("pocket.themeCache"));

                    return JSON.stringify({
                        mode: root.dataset.mode,
                        colors: cache.attrs?.colors,
                        darkColor: cache.pair?.dark?.color ?? null,
                        lightColor: cache.pair?.light?.color ?? null,
                        bg: getComputedStyle(root).getPropertyValue("--bg").trim(),
                    });
                })()`),
            );

            assert.equal(switched.mode, "light");
            assert.equal(switched.colors, "duob");
            assert.equal(switched.darkColor, "#222233");
            assert.equal(switched.lightColor, "#ddeeff");
            assert.equal(switched.bg, "#ddeeff");

            await tab.send("Page.navigate", { url: "about:blank" });
            await until(
                async () => (await tab.poll(`location.href === "about:blank"`)) === true,
                "the app to close",
                10_000,
            );
            await tab.emulate("dark");
            await tab.send("Page.addScriptToEvaluateOnNewDocument", {
                source: `
                    window.__themeStates = [];
                    const record = () => {
                        const root = document.documentElement;

                        if (!root) {
                            return;
                        }

                        window.__themeStates.push({
                            mode: root.dataset.mode ?? null,
                            tint:
                                document.querySelector('meta[name="theme-color"]')?.content ?? null,
                            bg: getComputedStyle(root).getPropertyValue("--bg").trim(),
                        });
                    };

                    new MutationObserver(record).observe(document, {
                        attributes: true,
                        attributeFilter: ["data-mode", "content"],
                        subtree: true,
                    });
                `,
            });
            await tab.send("Page.navigate", { url: `${base}/` });
            await until(
                async () =>
                    (await tab.poll(`Boolean(
                        location.origin === ${JSON.stringify(base)} &&
                        document.querySelector('script[type="importmap"]') &&
                        document.readyState !== "loading"
                    )`)) === true,
                "the reopened app page",
                20_000,
            );
            await until(
                async () =>
                    (await tab.poll(`(async () => {
                        const { store } = await import("/store.js");

                        return Boolean(
                            store.state.me &&
                            Array.isArray(store.state.themeList) &&
                            document.querySelector(".home-list .session-row") &&
                            window.__themeStates.length > 0
                        );
                    })()`)) === true,
                "the app reopened in dark mode",
                20_000,
            );
            const reopened = JSON.parse(
                await tab.run(`JSON.stringify({
                    first: window.__themeStates[0] ?? null,
                    mode: document.documentElement.dataset.mode,
                    cache: JSON.parse(localStorage.getItem("pocket.themeCache")),
                })`),
            );

            assert.equal(reopened.first?.mode, "dark");
            assert.equal(reopened.first?.tint, "#222233");
            assert.equal(reopened.mode, "dark");
            assert.equal(reopened.cache.pair.dark.color, "#222233");
        } finally {
            tab.chrome.kill();
            await tab.chrome.exited;
        }
    },
);

test(
    "a superseded late stylesheet load does not remove it or dispatch a premature theme event",
    real,
    async () => {
        const tab = await separateTab("theme-superseded-browser", "dark");

        try {
            await openTabApp(tab, "slow");
            const paused = new Map<string, string>();

            tab.cdp.listen(tab.sessionId, (method, params) => {
                if (method !== "Fetch.requestPaused") {
                    return;
                }

                const url = String(params.request?.url ?? "");
                const name = url.includes("/themes/slowb/")
                    ? "slowb"
                    : url.includes("/themes/slow/")
                      ? "slow"
                      : null;

                if (name !== null) {
                    paused.set(name, String(params.requestId));
                } else {
                    void tab.cdp
                        .send(
                            "Fetch.continueRequest",
                            { requestId: params.requestId },
                            tab.sessionId,
                        )
                        .catch(() => {});
                }
            });
            await tab.send("Fetch.enable", {
                patterns: [{ urlPattern: "*themes/slow*", requestStage: "Request" }],
            });
            await tab.run(`(() => {
                window.__themeEvents = [];
                const root = document.documentElement;
                const meta = document.querySelector('meta[name="theme-color"]');

                document.addEventListener("pocket:theme", () => {
                    window.__themeEvents.push({
                        resolved: getComputedStyle(root).getPropertyValue("--bg").trim(),
                        meta: meta.content,
                    });
                });

                return "ok";
            })()`);
            await tab.run(`(async () => {
                const { setPrefs } = await import("/theme.js");

                setPrefs({ look: "slow" });

                return "ok";
            })()`);
            await until(async () => paused.has("slow"), "the first stylesheet request", 5_000);
            await until(
                async () => (await tab.poll(`Boolean(window.__themeEvents?.length >= 1)`)) === true,
                "the first stylesheet timeout",
                10_000,
            );
            assert.equal(
                JSON.parse(
                    await tab.run(`JSON.stringify({
                        events: window.__themeEvents.length,
                        resolved: window.__themeEvents[0].resolved,
                    })`),
                ).resolved,
                "#14161b",
            );
            await tab.run(`(() => {
                window.__aLoaded = false;
                document
                    .getElementById("pocket-theme")
                    .addEventListener("load", () => {
                        window.__aLoaded = true;
                    }, { once: true });

                return "ok";
            })()`);
            await tab.run(`(async () => {
                const { setPrefs } = await import("/theme.js");

                setPrefs({ look: "slowb" });

                return "ok";
            })()`);
            await until(async () => paused.has("slowb"), "the second stylesheet request", 5_000);
            await tab.run(`(() => {
                window.__bLoaded = false;
                document
                    .getElementById("pocket-theme")
                    .addEventListener("load", () => {
                        window.__bLoaded = true;
                    }, { once: true });

                return "ok";
            })()`);
            await tab.cdp.send(
                "Fetch.continueRequest",
                { requestId: paused.get("slow")! },
                tab.sessionId,
            );
            await until(
                async () => (await tab.poll(`window.__aLoaded === true`)) === true,
                "the late load of the first stylesheet",
                5_000,
            );
            await new Promise((resolve) => setTimeout(resolve, 100));
            const intermediate = JSON.parse(
                await tab.run(`JSON.stringify({
                    events: window.__themeEvents.length,
                    styles: document.querySelectorAll("style[data-urls]").length,
                    meta: document.querySelector('meta[name="theme-color"]').content,
                    resolved: getComputedStyle(document.documentElement)
                        .getPropertyValue("--bg")
                        .trim(),
                })`),
            );

            assert.equal(intermediate.events, 1);
            assert.equal(intermediate.styles, 2);
            assert.equal(intermediate.meta, "#14161b");
            assert.equal(intermediate.resolved, "#a1b2c3");

            await tab.cdp.send(
                "Fetch.continueRequest",
                { requestId: paused.get("slowb")! },
                tab.sessionId,
            );
            await until(
                async () =>
                    (await tab.poll(`Boolean(
                        window.__bLoaded === true &&
                        window.__themeEvents.length === 2 &&
                        document.querySelector('meta[name="theme-color"]').content ===
                            "#b2c3d4"
                    )`)) === true,
                "the second stylesheet load",
                5_000,
            );
            const loaded = JSON.parse(
                await tab.run(`JSON.stringify({
                    events: window.__themeEvents.length,
                    styles: document.querySelectorAll("style[data-urls]").length,
                    meta: document.querySelector('meta[name="theme-color"]').content,
                    cache: JSON.parse(localStorage.getItem("pocket.themeCache")).color,
                })`),
            );

            assert.equal(loaded.events, 2);
            assert.equal(loaded.styles, 1);
            assert.equal(loaded.meta, "#b2c3d4");
            assert.equal(loaded.cache, "#b2c3d4");
        } finally {
            tab.chrome.kill();
            await tab.chrome.exited;
        }
    },
);

test(
    "with forced colors, the top bar's active button has the system's Highlight",
    real,
    async () => {
        const tab = await separateTab("forced-colors");

        try {
            await tab.send("Emulation.setDeviceMetricsOverride", {
                width: 1440,
                height: 900,
                deviceScaleFactor: 1,
                mobile: false,
            });
            await tab.send("Page.navigate", {
                url: `${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`,
            });
            await until(
                async () =>
                    (await tab.poll(`Boolean(document.querySelector(".session-row"))`)) === true,
                "the signed-in app",
                20_000,
            );
            await tab.send("Emulation.setEmulatedMedia", {
                features: [{ name: "forced-colors", value: "active" }],
            });
            await tab.send("Page.navigate", { url: `${base}/s/${first}` });
            await until(
                async () =>
                    (await tab.poll(
                        `Boolean(document.querySelector('.topbar [aria-label="Menu"]'))`,
                    )) === true,
                "the top bar",
                20_000,
            );
            await tab.run(`document.querySelector('.topbar [aria-label="Menu"]').click()`);
            await until(
                async () =>
                    (await tab.poll(`(() => {
                    const probe = document.createElement("i");

                    probe.style.cssText =
                        "forced-color-adjust: none; background: Highlight; color: HighlightText";
                    document.body.append(probe);
                    const [wanted, shown] = [
                        probe,
                        document.querySelector('.topbar [aria-label="Menu"][aria-expanded="true"]'),
                    ].map((each) => {
                        const { backgroundColor, color } = getComputedStyle(each);

                        return backgroundColor + color;
                    });

                    probe.remove();

                    return matchMedia("(forced-colors: active)").matches && shown === wanted;
                })()`)) === true,
                "Highlight on the open Menu's button",
                10_000,
            );
        } finally {
            tab.chrome.kill();
            await tab.chrome.exited;
        }
    },
);
