// The model picker over the message box's model chip, in a real Chromium: on a wide screen it is as wide as its
// content (a long provider name, its usage, every thinking level, long model names), and no wider than the screen.
import { cleanUp, home, root, work } from "./helpers.ts";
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
const DESKTOP = { width: 1280, height: 800, scale: 1, mobile: false };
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
};

/** The picker's width, whether it is on the screen, and which of its words are cut short or run into each other. */
const layout = () =>
    ev<Layout>(`
    const menu = document.querySelector(".model-menu");
    const box = menu.getBoundingClientRect();
    const words = [
        ...menu.querySelectorAll(".model-usage > *, .model-usage-what > *"),
        ...menu.querySelectorAll(".model-levels button"),
        ...menu.querySelectorAll(".pop-menu-row .pop-menu-row-name, .pop-menu-row .pop-menu-row-sub"),
    ];
    const clipped = words
        .filter((el) => el.scrollWidth > el.clientWidth)
        .map((el) => el.innerText.trim() || el.className);
    const [name, what, all] = [...menu.querySelectorAll(".model-usage > *")].map((el) => el.getBoundingClientRect());
    const overlaps = [];

    if (name.right + 4 > what.left) overlaps.push("name and usage");
    if (what.right + 4 > all.left) overlaps.push("usage and All providers");

    return {
        width: Math.round(box.width),
        inside: box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight,
        clipped,
        overlaps,
        levels: [...menu.querySelectorAll(".model-levels button")].map((el) => el.innerText.trim()),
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
    "on a wide screen the picker is as wide as its content: no word is cut short, and it stays on the screen",
    real,
    async () => {
        await openPicker(DESKTOP);

        await shoot("desktop-dark.jpg");

        const opened = await layout();

        assert.deepEqual(opened.levels, [
            "off",
            "minimal",
            "low",
            "medium",
            "high",
            "xhigh",
            "max",
        ]);
        assert.deepEqual(opened.clipped, [], "no word cut short");
        assert.deepEqual(opened.overlaps, [], "the usage row's parts keep apart");
        assert.equal(opened.inside, true, "on the screen");
        assert.ok(opened.width >= 330, `at least 330px wide, not ${opened.width}`);

        // Typing a search shows fewer models; the width stays.
        await page.press("G");
        await page.press("r");
        await page.press("o");
        await wait(
            `return document.querySelectorAll(".pop-menu-list .pop-menu-row").length === 1`,
            "one match",
        );
        assert.equal((await layout()).width, opened.width, "the same width while searching");
        await page.press("z");
        await wait(`return document.querySelector(".model-empty")`, "no match");
        assert.equal((await layout()).width, opened.width, "the same width with no match");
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
            assert.deepEqual((await layout()).clipped, []);
            await closePicker();
        }
    },
);

test("in a window too narrow for its content the picker stays on the screen", real, async () => {
    for (const width of [720, 420]) {
        await openPicker({ width, height: 800, scale: 1, mobile: false });

        const narrow = await layout();

        assert.equal(narrow.inside, true, `on the screen at ${width}px`);
        assert.ok(narrow.width <= width - 16, `at most ${width - 16}px wide, not ${narrow.width}`);

        if (width >= 700) {
            // As wide as the screen allows, and only the longest name, too long for it, is cut short.
            assert.equal(narrow.width, width - 16);
            assert.deepEqual(narrow.clipped, [MODELS[8]]);
        }

        // Below 700px the picker has the phone's layout, which this change leaves as it was.
        if (width >= 700) {
            assert.deepEqual(narrow.overlaps, [], `the usage row's parts keep apart at ${width}px`);
        }

        await closePicker();
    }
});

test("on a phone the picker keeps the width it had", real, async () => {
    await openPicker(VIEWPORTS.mobile);
    await shoot("phone-390.jpg");

    const phone = await layout();

    assert.equal(phone.inside, true);
    assert.equal(
        phone.width,
        Math.min(420, VIEWPORTS.mobile.width - 16),
        "the width popAnchor gives",
    );
    await closePicker();
});
