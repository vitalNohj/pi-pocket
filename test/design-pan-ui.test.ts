// A design zoomed in past the room, in a real Chromium: every edge of the page can be reached, also with a trackpad's
// sideways swipe over a page that scrolls up and down (the swipe went to the page and was lost), and in Preview the page
// pans with Space and a drag, a drag with the middle button, or a drag on the canvas round it, while a tap on the page's
// own link still works. The other modes do not pan.
import { type App, cleanUp, openApp, owner, root, scriptedModel, until, work } from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { ConversationId } from "@earendil-works/pi-durable";
import { Chromium } from "../src/server/browser/cdp.ts";
import { findBrowser } from "../src/server/browser/discovery.ts";
import { BrowserPage } from "../src/server/browser/page.ts";
import { VIEWPORTS } from "../src/server/browser/viewport.ts";
import { createHandler } from "../src/server/http.ts";
import { SCROLL_MAX } from "../src/server/http/artifact-inspect.ts";
import { publishDesign } from "./design-fixtures.ts";

const executable = findBrowser();
const real = {
    skip: executable === undefined ? "no Chromium-based browser on this machine" : false,
} as const;
const SLOW = 30_000;

/** Taller than the frame, so the page scrolls up and down itself; a link that stays at one place in the frame. */
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>Barrel</title>
<style>body{margin:0;font:20px system-ui;background:#222;color:#eee}h1{margin:0;padding:12px 16px;background:#c33}
.col{height:2400px;border-left:40px solid #36c}#go{position:fixed;left:60px;top:200px;width:200px;height:60px;background:#fff;color:#000}</style></head>
<body><h1>Barrel (Blender render)</h1><div class="col"></div><a id="go" href="#went">Go</a>
<script>window.went = 0; document.getElementById("go").addEventListener("click", () => { window.went += 1; });
addEventListener("message", (event) => { if (event.data && event.data.type === "went" && typeof event.data.id === "string") parent.postMessage({ id: event.data.id, went }, "*"); });</script>
</body></html>`;

let app: App;
let server: Server;
let chromium: Chromium;
let page: BrowserPage;
let session: string;
let conversation: ConversationId;

const run = async <T>(script: string) => JSON.parse(await page.evaluate(script)) as T;
const send = (method: string, params: Record<string, unknown>) =>
    chromium.connection.send(method, params, session);
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Box = {
    left: number;
    top: number;
    max: number;
    maxTop: number;
    box: { left: number; right: number; top: number; bottom: number };
    stage: { left: number; right: number; top: number; bottom: number; scale: number };
    pan: string | null;
    layer: boolean;
};

/** Where the canvas is scrolled to, and where the stage and the scroll box are on the screen. */
const canvas = () =>
    run<Box>(`
        const scroll = document.querySelector(".dsn-canvas .dsn-scroll");
        const box = scroll.getBoundingClientRect();
        const stage = document.querySelector(".dsn-stage").getBoundingClientRect();
        return JSON.stringify({
            left: scroll.scrollLeft,
            top: scroll.scrollTop,
            max: scroll.scrollWidth - scroll.clientWidth,
            maxTop: scroll.scrollHeight - scroll.clientHeight,
            box: { left: box.left, right: box.left + scroll.clientWidth, top: box.top, bottom: box.top + scroll.clientHeight },
            stage: { left: stage.left, right: stage.right, top: stage.top, bottom: stage.bottom, scale: stage.width / 1920 },
            pan: document.querySelector(".dsn-canvas").dataset.pan ?? null,
            layer: Boolean(document.querySelector(".dsn-pan")),
        });
    `);

/** How many times the page's link was clicked, asked of the page itself. */
const went = () =>
    run<number>(`
        const frame = document.querySelector(".dsn-canvas .dsn-frame");
        const id = String(Math.random());
        const answer = new Promise((resolve) => {
            addEventListener("message", function hear(event) {
                if (event.source === frame.contentWindow && event.data && event.data.id === id) {
                    removeEventListener("message", hear);
                    resolve(event.data.went);
                }
            });
        });
        frame.contentWindow.postMessage({ type: "went", id }, "*");
        return JSON.stringify(await answer);
    `);

/**
 * Scroll the canvas there, once the browser's own smooth scroll (Space's, in the other modes) is over, and wait until a
 * frame was drawn there: input is aimed at what the screen shows, which can lag behind under load.
 */
const scrollTo = (left: number, top: number) =>
    run(`
        const scroll = document.querySelector(".dsn-canvas .dsn-scroll");
        const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
        const still = async () => {
            for (let last = "", same = 0; same < 3; ) {
                await frame();
                const now = scroll.scrollLeft + "," + scroll.scrollTop;
                same = now === last ? same + 1 : 0;
                last = now;
            }
        };
        await still();
        scroll.scrollTo(${left}, ${top});
        await still();
        return "null";
    `);

const mouse = (
    type: "mouseMoved" | "mousePressed" | "mouseReleased",
    x: number,
    y: number,
    button: "none" | "left" | "middle" = "none",
) =>
    send("Input.dispatchMouseEvent", {
        type,
        x,
        y,
        button,
        buttons: type === "mouseReleased" || button === "none" ? 0 : button === "middle" ? 4 : 1,
        clickCount: type === "mouseMoved" ? 0 : 1,
    });

/** Press `button` at `from`, move in steps to `to`, and let go. */
async function drag(
    from: [number, number],
    to: [number, number],
    button: "left" | "middle",
): Promise<void> {
    await mouse("mouseMoved", ...from);
    await mouse("mousePressed", ...from, button);

    for (let step = 1; step <= 5; step++) {
        await mouse(
            "mouseMoved",
            Math.round(from[0] + ((to[0] - from[0]) * step) / 5),
            Math.round(from[1] + ((to[1] - from[1]) * step) / 5),
            button,
        );
        await pause(30);
    }

    await pause(100);
    await mouse("mouseReleased", ...to, button);
    await pause(100);
}

const space = (type: "keyDown" | "keyUp") =>
    send("Input.dispatchKeyEvent", {
        type,
        key: " ",
        code: "Space",
        windowsVirtualKeyCode: 32,
        ...(type === "keyDown" ? { text: " " } : {}),
    });

/** A point on the page, at its own pixels, on the screen. */
const onPage = (at: Box, x: number, y: number): [number, number] => [
    Math.round(at.stage.left + x * at.stage.scale),
    Math.round(at.stage.top + y * at.stage.scale),
];

before(async () => {
    if (executable === undefined) {
        return;
    }

    app = await openApp(scriptedModel());
    app.config.lastModel ??= { provider: "faux", modelId: "faux-1", thinkingLevel: "off" };
    ({ id: conversation } = await app.commands.createSession(owner(app), { cwd: work }));
    await publishDesign(app, conversation, { id: "barrel", title: "Barrel", content: PAGE });
    server = createServer(
        createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }),
    );
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

    chromium = await Chromium.launch(executable, mkdtempSync(join(root, "design-pan-ui-")), [
        "--renderer-process-limit=2",
    ]);

    const { targetId } = await chromium.connection.send("Target.createTarget", {
        url: "about:blank",
    });

    ({ sessionId: session } = await chromium.connection.send("Target.attachToTarget", {
        targetId,
        flatten: true,
    }));
    page = new BrowserPage({
        conversationId: 1,
        connection: chromium.connection,
        session,
        target: targetId,
        context: "",
        userAgent: chromium.userAgent,
        viewport: VIEWPORTS.desktop,
        changed: () => {},
        saved: () => {},
    });
    await page.init();
    await page.setViewport({ width: 1440, height: 900, scale: 1, mobile: false });
    await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
    await page.navigate(`${base}/s/${conversation}`);
    await until(
        () =>
            run<boolean>(
                `return JSON.stringify(document.readyState === "complete" && Boolean(document.querySelector('[data-nav="tools"]')))`,
            ).catch(() => false),
        "the session",
        SLOW,
    );

    // The Design panel, at 200%: the page is far bigger than the room both ways.
    await run(`document.querySelector('[data-nav="tools"]').click(); return "null";`);
    await until(
        () =>
            run<boolean>(
                `return JSON.stringify(Boolean(document.querySelector('.nav-menu .rail-ext[title="Design"]')))`,
            ),
        "the Design tool",
        SLOW,
    );
    await run(
        `document.querySelector('.nav-menu .rail-ext[title="Design"]').click(); return "null";`,
    );
    await until(
        () =>
            run<boolean>(
                `return JSON.stringify(document.querySelector(".dsn-picker-title")?.textContent === "Barrel" && Boolean(document.querySelector(".dsn-frame.loaded")))`,
            ),
        "the design",
        SLOW,
    );
    await until(
        async () => {
            await run(
                `document.querySelector('.dsn-zoom button[title="Zoom in"]').click(); return "null";`,
            );

            return run<boolean>(
                `return JSON.stringify(document.querySelector(".dsn-zoom-value").textContent.trim() === "200%")`,
            );
        },
        "200%",
        SLOW,
    );
});

after(async () => {
    chromium?.kill();
    await chromium?.exited;
    server?.closeAllConnections();
    server?.close();
    await app?.close();
    cleanUp();
});

test("at 200%, a sideways swipe over a page that scrolls reaches both edges", real, async () => {
    const start = await canvas();

    assert.ok(start.max > 1000, `the page is far wider than the room (${start.max})`);

    // A trackpad's swipe is never quite level: a little up or down goes with it, which the page can take.
    const swipe = async (dx: number) => {
        const at = await canvas();
        const [x, y] = [
            Math.round((at.box.left + at.box.right) / 2),
            Math.round((at.box.top + at.box.bottom) / 2),
        ];

        await mouse("mouseMoved", x, y);
        await send("Input.dispatchMouseEvent", {
            type: "mouseWheel",
            x,
            y,
            deltaX: dx,
            deltaY: 4,
        });
    };

    await scrollTo(Math.round(start.max / 2), 0);
    await until(
        async () => {
            await swipe(-600);
            await pause(120);

            return (await canvas()).left === 0;
        },
        "the left edge",
        SLOW,
    );

    const left = await canvas();

    assert.ok(
        left.stage.left >= left.box.left,
        `the page's left edge shows (${left.stage.left} ≥ ${left.box.left})`,
    );

    await until(
        async () => {
            await swipe(600);
            await pause(120);
            const at = await canvas();

            return at.left >= at.max - 1;
        },
        "the right edge",
        SLOW,
    );

    const right = await canvas();

    assert.ok(
        right.stage.right <= right.box.right,
        `the page's right edge shows (${right.stage.right} ≤ ${right.box.right})`,
    );

    // The scroll bars reach both edges too.
    await scrollTo(0, 0);
    assert.equal((await canvas()).left, 0);
    await scrollTo(1e6, 1e6);

    const corner = await canvas();

    assert.equal(corner.left, corner.max);
    assert.equal(corner.top, corner.maxTop);
    assert.ok(corner.stage.bottom <= corner.box.bottom, "the page's bottom edge shows");
});

test(
    "in Preview, Space and a drag, a middle drag, or a drag round the page pans it; a tap on its link still works",
    real,
    async () => {
        await scrollTo(600, 300);

        let at = await canvas();

        assert.equal(at.pan, "ready", "Preview, and the page is bigger than the room");

        const middle: [number, number] = [
            Math.round((at.box.left + at.box.right) / 2),
            Math.round((at.box.top + at.box.bottom) / 2),
        ];

        // A tap on the page's own link: the page has it, and the canvas stays.
        await scrollTo(0, 0);
        at = await canvas();

        const link = onPage(at, 160, 230);

        await mouse("mouseMoved", ...link);
        await mouse("mousePressed", ...link, "left");
        await mouse("mouseReleased", ...link, "left");
        await until(async () => (await went()) === 1, "the link", SLOW);
        assert.equal((await canvas()).left, 0, "a tap does not pan");

        // The middle button, over the frame: the page under it does not get the drag.
        await scrollTo(600, 300);
        await drag(middle, [middle[0] - 120, middle[1] - 80], "middle");
        at = await canvas();
        assert.ok(at.left > 650 && at.top > 330, `a middle drag pans (${at.left}, ${at.top})`);
        assert.equal(at.layer, false, "no layer once the drag is over");

        // Space held, from the page (the tap gave it the keys): a layer over the frame takes the drag.
        await scrollTo(600, 300);
        await space("keyDown");
        await until(async () => (await canvas()).layer, "the layer while Space is held", SLOW);
        await drag(middle, [middle[0] - 120, middle[1] - 80], "left");
        at = await canvas();
        assert.ok(at.left >= 710 && at.top >= 370, `Space and a drag pans (${at.left}, ${at.top})`);
        await space("keyUp");
        await until(async () => !(await canvas()).layer, "no layer once Space is up", SLOW);

        // Space held, from the app itself.
        await run(`document.activeElement?.blur(); window.focus(); return "null";`);
        await scrollTo(600, 300);
        await mouse("mouseMoved", ...middle);
        await space("keyDown");
        await until(async () => (await canvas()).layer, "the layer from the app's Space", SLOW);
        await drag(middle, [middle[0] + 100, middle[1] + 50], "left");
        await space("keyUp");
        at = await canvas();
        assert.ok(at.left <= 510 && at.top <= 260, `Space in the app pans (${at.left}, ${at.top})`);

        // A plain drag on the canvas round the page, left of it.
        await scrollTo(0, 0);
        at = await canvas();
        await drag(
            [Math.round(at.box.left + 8), Math.round(at.box.top + 300)],
            [Math.round(at.box.left + 8) - 60, Math.round(at.box.top + 300) - 40],
            "left",
        );
        at = await canvas();
        assert.ok(
            at.left >= 55 && at.top >= 35,
            `a drag round the page pans (${at.left}, ${at.top})`,
        );

        // None of it clicked the link.
        assert.equal(await went(), 1);
    },
);

test("Comment and Edit text do not pan: there a tap picks", real, async () => {
    for (const tab of ["Comment", "Edit text"]) {
        await run(`
            [...document.querySelectorAll(".dsn-tab")].find((each) => each.textContent.includes(${JSON.stringify(tab)})).click();
            return "null";
        `);
        await until(async () => (await canvas()).pan === null, `${tab}: no pan`, SLOW);
        await scrollTo(600, 300);

        const at = await canvas();
        const middle: [number, number] = [
            Math.round((at.box.left + at.box.right) / 2),
            Math.round((at.box.top + at.box.bottom) / 2),
        ];

        await mouse("mouseMoved", ...middle);
        await space("keyDown");
        await pause(150);
        assert.equal((await canvas()).layer, false, `${tab}: Space shows no layer`);
        await space("keyUp");
        // Space is the browser's own there: it may scroll a page down. Start the drag from a known place.
        await scrollTo(600, 300);

        const before = await canvas();

        await drag(middle, [middle[0] - 120, middle[1] - 80], "middle");

        const after = await canvas();

        assert.deepEqual(
            [after.left, after.top],
            [before.left, before.top],
            `${tab}: a middle drag does not pan`,
        );
    }

    await run(`
        [...document.querySelectorAll(".dsn-tab")].find((each) => each.textContent.includes("Preview")).click();
        return "null";
    `);
    await until(async () => (await canvas()).pan === "ready", "Preview pans again", SLOW);
});

test(
    "a pan's moves and Space do not crowd out each other or the page's reports at the bridge",
    real,
    async () => {
        const heard = await run<Record<string, number>>(`
        const { messageBudget, LIMITS } = await import("/artifact-bridge.js");
        const budget = messageBudget();
        const count = { scroll: 0, down: 0, up: 0, size: 0, later: 0 };

        // One second: a Space down, 240 moves (a 240 Hz screen), 70 more downs, Space up, and a report.
        budget.hear({ type: "pocket-space", down: true }, 0) && (count.down += 1);
        for (let at = 0; at < 240; at++) budget.hear({ type: "pocket-scroll", dx: 1, dy: 0 }, at) && (count.scroll += 1);
        for (let at = 0; at < 70; at++) budget.hear({ type: "pocket-space", down: true }, 500) && (count.down += 1);
        budget.hear({ type: "pocket-space", down: false }, 600) && (count.up += 1);
        budget.hear({ type: "pocket-size", height: 321 }, 700) && (count.size += 1);
        // The reports keep their own budget of 60: the 61st in a second is not heard; the next second hears again.
        for (let at = 0; at < 60; at++) budget.hear({ type: "pocket-size", height: at }, 800);
        budget.hear({ type: "pocket-size", height: 1 }, 1702) && (count.later += 1);

        return JSON.stringify({ ...count, limit: LIMITS.scroll });
    `);

        // The page splits a big move at the bridge's limit, which it is built with.
        assert.deepEqual(heard, {
            scroll: 240,
            down: 60,
            up: 1,
            size: 1,
            later: 1,
            limit: SCROLL_MAX,
        });
    },
);
