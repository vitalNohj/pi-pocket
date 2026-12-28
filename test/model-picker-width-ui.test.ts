// The model picker over the message box's model chip, in a real Chromium: 310px wide on a wide screen and the width
// `popAnchor` gives on a phone, with a long provider name, its usage, every thinking level, and long model names, none
// of them cut short or running into another.
import { cleanUp, home, oldProfile, root, work } from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { Browsers } from "../src/server/browser.ts";
import { findBrowser } from "../src/server/browser/discovery.ts";
import type { BrowserPage } from "../src/server/browser/page.ts";
import { VIEWPORTS } from "../src/server/browser/viewport.ts";
import { createHandler } from "../src/server/http.ts";

const { PocketApp } = await import("../src/server/app.ts");
const real = {
    skip: findBrowser() === undefined ? "no Chromium-based browser on this machine" : false,
} as const;
const DESKTOP = { width: 1440, height: 900, scale: 1, mobile: false };
const PROVIDER = "Codex LB (1M context) through the office gateway";
const MODELS = [
    "Claude Opus 5.5 (1M context) extended preview",
    "Claude Fable 5.2 (1M ctx)",
    "GPT-6.2-Sol (872K ctx)",
    "GPT-6.2-Astra (872K ctx)",
    "GPT-6.1-Terra (872K ctx)",
    "Gemini 4 Pro (2M ctx)",
    "Gemini 4 Flash (1M ctx)",
    "Grok 5 (256K ctx)",
    "Kimi K3 (512K ctx) through the gateway's long-context pool, with tool use, vision, and audio input and output",
];
let app: Awaited<ReturnType<typeof PocketApp.open>>;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base = "";
let sessionId = "";
const shots = process.env.MODEL_PICKER_SHOTS;

const ev = async <T>(script: string): Promise<T> => {
    const text = await page.evaluate(`return JSON.stringify((() => { ${script} })()) ?? "null"`);

    return JSON.parse(text) as T;
};

const wait = async (script: string, what: string, ms = 20_000) => {
    const end = Date.now() + ms;

    while (Date.now() < end) {
        if (await ev<unknown>(script).catch(() => undefined)) {
            return;
        }

        await new Promise((resolve) => setTimeout(resolve, 50));
    }

    assert.fail(`timed out: ${what}`);
};

/** The picker animates in for a moment. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 600));

const shoot = async (name: string) => {
    if (shots) {
        writeFileSync(join(shots, name), Buffer.from((await page.screenshot()).data, "base64"));
    }
};

/** Opens the picker from the model chip, at `viewport`. */
async function openPicker(viewport: typeof DESKTOP) {
    await page.setViewport(viewport);
    await page.navigate(`${base}/s/${sessionId}`);
    await wait(`return document.querySelector(".model-chip")`, "the model chip");
    await page.click({ selector: ".model-chip" });
    await wait(`return document.querySelector(".model-menu .model-usage")`, "the picker");
    await settle();
}

async function closePicker() {
    await page.press("Escape");
    await wait(`return !document.querySelector(".model-menu")`, "closed");
}

type Layout = {
    width: number;
    inside: boolean;
    clipped: string[];
    overlaps: string[];
    levels: string[];
    nameTitle: string | null;
};

/**
 * The picker's width, whether it is on the screen, which of its words are cut short (the provider's name may be: its
 * title has it whole), and which parts of the usage row run into each other.
 */
const layout = () =>
    ev<Layout>(`
    const menu = document.querySelector(".model-menu");
    const box = menu.getBoundingClientRect();
    const row = menu.querySelector(".model-usage");
    const words = [
        row,
        row.querySelector(".model-usage-all"),
        ...row.querySelectorAll(".model-usage-what, .model-usage-what > *"),
        ...menu.querySelectorAll(".model-levels button"),
        ...menu.querySelectorAll(".pop-menu-row .pop-menu-row-name, .pop-menu-row .pop-menu-row-sub"),
    ];
    const clipped = words
        .filter((el) => el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight + 1)
        .map((el) => el.innerText.trim() || el.className);
    const rect = (selector) => row.querySelector(selector).getBoundingClientRect();
    const [name, what, all] = [".model-usage-name", ".model-usage-what", ".model-usage-all"].map(rect);
    const meet = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
    const overlaps = [];

    if (meet(name, all)) overlaps.push("name and All providers");
    if (meet(what, all)) overlaps.push("usage and All providers");
    if (meet(name, what)) overlaps.push("name and usage");

    return {
        width: Math.round(box.width),
        inside: box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight,
        clipped,
        overlaps,
        levels: [...menu.querySelectorAll(".model-levels button")].map((el) => el.innerText.trim()),
        nameTitle: row.querySelector(".model-usage-name").getAttribute("title"),
    };
`);

before(async () => {
    if (real.skip) {
        return;
    }

    const wide = fauxProvider({
        provider: "codex-lb-1m",
        models: MODELS.map((name, index) => ({ id: `model-${index}`, name, reasoning: true })),
    });

    // Every thinking level, xhigh and max included.
    for (const model of wide.models) {
        Object.assign(model, { thinkingLevelMap: { xhigh: "xhigh", max: "max" } });
    }

    // The walkthrough of a new profile would cover the app.
    await oldProfile(join(root, "data"));
    app = await PocketApp.open({
        dataDir: join(root, "data"),
        defaultCwd: work,
        supervised: false,
        log: () => {},
        configureModels: (models) => {
            models.registerNativeProvider({ ...wide.provider, name: PROVIDER } as never);
        },
        home,
    });
    server = createServer(
        createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }),
    );
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

    const me = app.config.users.find((user) => user.role === "owner")!;

    app.config.updateUser(me.id, { setupDismissed: true });
    const { id } = await app.commands.createSession(me, { cwd: work });

    await app.commands.configure(id, me, {
        model: { provider: "codex-lb-1m", modelId: "model-0" },
        thinkingLevel: "high",
    });
    sessionId = String(id);
    // A weekly window, as Codex reports one: "7d 12% used".
    app.usage.record(
        "codex-lb-1m",
        {
            status: 200,
            headers: {
                "x-codex-secondary-used-percent": "12",
                "x-codex-secondary-window-minutes": "10080",
                "x-codex-secondary-reset-after-seconds": String(4 * 24 * 3600),
            },
        },
        Date.now(),
    );
    browsers = new Browsers({
        dataDir: mkdtempSync(join(root, "model-picker-ui-")),
        load: async () => undefined,
        save: () => {},
    });
    page = await browsers.open(1);
    await page.setViewport(DESKTOP);
    await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
});

after(async () => {
    await browsers?.closeAll({ final: true });
    server?.closeAllConnections();
    server?.close();
    await app?.close();
    cleanUp();
});

test(
    "the model chip shows a flame when Keep warm is on and flickers while warming",
    real,
    async () => {
        await page.navigate(`${base}/s/${sessionId}`);
        await wait(
            `return document.querySelector(".model-chip .model-spark path")`,
            "the model chip",
        );

        for (const [choice, warm, icon, classes] of [
            ["default", false, "flame", "icon model-spark warm"],
            ["default", true, "flame", "icon model-spark warm warming"],
            [0, false, "sparkle", "icon model-spark"],
        ] as const) {
            await page.evaluate(`
            const { store } = await import("/store.js");
            const { server, view } = store.state;
            store.set({
                server: { ...server, keepWarm: { ...server?.keepWarm, hours: 0.5 } },
                view: {
                    ...view,
                    conversation: {
                        ...view.conversation,
                        keepWarm: { choice: ${JSON.stringify(choice)}, status: { warm: ${warm} } },
                    },
                },
            });
        `);
            const path = await page.evaluate(
                `return (await import("/ui.js")).iconPath(${JSON.stringify(icon)})`,
            );

            assert.ok(path, `${icon} has an SVG path`);
            await wait(
                `const svg = document.querySelector(".model-chip .model-spark");
             return svg?.querySelector("path")?.getAttribute("d") === ${JSON.stringify(path)} &&
                svg.getAttribute("class").trim() === ${JSON.stringify(classes)};`,
                `${icon} with classes ${classes}`,
                2_000,
            );
        }
    },
);

/** What every width shares: every level whole, nothing cut short, nothing running into anything, on the screen. */
function assertWhole(seen: Layout, where: string) {
    assert.deepEqual(seen.levels, ["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
    assert.deepEqual(seen.clipped, [], `no word cut short (${where})`);
    assert.deepEqual(seen.overlaps, [], `the usage row's parts keep apart (${where})`);
    assert.equal(seen.inside, true, `on the screen (${where})`);
    assert.equal(seen.nameTitle, PROVIDER, "the provider's whole name in its title");
}

test(
    "on a wide screen the picker is 310px wide, and nothing in it is cut short",
    real,
    async () => {
        await openPicker(DESKTOP);
        await shoot("desktop-dark.jpg");

        const opened = await layout();

        assertWhole(opened, "desktop");
        assert.equal(opened.width, 310);

        // A long model name wraps to a second line; the check stays beside its first.
        assert.equal(
            await ev<boolean>(`
        const row = document.querySelector(".pop-menu-row.current");
        const name = row.querySelector(".pop-menu-row-name");
        const check = row.querySelector(":scope > .icon").getBoundingClientRect();
        const line = parseFloat(getComputedStyle(name).lineHeight);

        return name.getBoundingClientRect().height > line * 1.5 &&
            check.top < name.getBoundingClientRect().top + line;
    `),
            true,
            "the long name wraps, the check by its first line",
        );

        // Typing a search changes nothing of the width.
        await page.press("G");
        await page.press("r");
        await page.press("o");
        await wait(
            `return document.querySelectorAll(".pop-menu-list .pop-menu-row").length === 1`,
            "one match",
        );
        assert.equal((await layout()).width, 310, "the same width while searching");
        await closePicker();

        if (shots) {
            await ev<void>(
                `import("/theme.js").then((theme) => theme.setPrefs({ theme: "pocket-neutral-light" }))`,
            );
            await openPicker(DESKTOP);
            await shoot("desktop-light.jpg");
            await ev<void>(
                `import("/theme.js").then((theme) => theme.setPrefs({ theme: "pocket-neutral" }))`,
            );
            assertWhole(await layout(), "desktop, light");
            await closePicker();
        }
    },
);

test("near the right edge the picker moves left to stay on the screen", real, async () => {
    await openPicker({ width: 720, height: 800, scale: 1, mobile: false });

    const narrow = await layout();

    assertWhole(narrow, "720px");
    assert.equal(narrow.width, 310);
    await closePicker();
});

test(
    "on a phone the picker keeps the width it had, and nothing in it is cut short",
    real,
    async () => {
        await openPicker(VIEWPORTS.mobile);
        await shoot("phone-390.jpg");

        const phone = await layout();

        assertWhole(phone, "phone");
        assert.equal(
            phone.width,
            Math.min(420, VIEWPORTS.mobile.width - 16),
            "the width popAnchor gives",
        );
        await closePicker();
    },
);
