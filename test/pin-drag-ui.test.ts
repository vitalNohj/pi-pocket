// Dragging pinned sessions into place in a real Chromium (`web/pin-drag.js`): a pinned sidebar row with a mouse, a tab
// of Appearance's Tabs strip (an unpinned one dropped right after the pins is pinned there; one dropped among the
// unpinned changes nothing), a finger resting on a pinned row of a phone's list, then dragging it, and, with pins
// synced, another browser of the same person showing the new order with no reload.
import { type App, cleanUp, newSession, openApp, root, scriptedModel, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { Browsers } from "../src/server/browser.ts";
import { findBrowser } from "../src/server/browser/discovery.ts";
import type { BrowserPage } from "../src/server/browser/page.ts";
import { type Viewport, VIEWPORTS } from "../src/server/browser/viewport.ts";
import { createHandler } from "../src/server/http.ts";

const chromium = findBrowser();
const real = {
    skip: chromium === undefined ? "no Chromium-based browser on this machine" : false,
} as const;
const DESKTOP = { width: 1280, height: 900, scale: 1, mobile: false };

let app: App;
let server: Server;
let browsers: Browsers;
let base = "";
/** Oldest first: the newest comes first among the unpinned. */
let ids: number[] = [];

async function inPage<T>(page: BrowserPage, script: string): Promise<T> {
    return JSON.parse(await page.evaluate(script)) as T;
}

/** A browser context of its own (its own storage), signed in as the owner, at `viewport`. */
async function opened(slot: number, viewport: Viewport): Promise<BrowserPage> {
    await browsers.close(slot);
    const page = await browsers.open(slot, { viewport });

    await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);

    return page;
}

/** Load `path` and wait until the sessions show in `list` (`.sidebar`, `.home-list`, or `.tabstrip`). */
async function load(page: BrowserPage, path: string, list: string): Promise<void> {
    await page.navigate(`${base}${path}`);
    await until(
        async () =>
            await inPage<boolean>(
                page,
                `return JSON.stringify(document.querySelectorAll(${JSON.stringify(`${list} [data-id]`)}).length >= ${ids.length})`,
            ),
        `the sessions in ${list}`,
        20_000,
    );
}

/** Set this browser's pins, as pinning them one by one would. */
const pinsSet = (page: BrowserPage, pins: number[]) =>
    page.evaluate(`
        const { store } = await import("/store.js");
        const { togglePin, isPinned } = await import("/theme.js");

        for (const id of [...store.state.pinned]) togglePin(id);
        for (const id of ${JSON.stringify(pins)}) if (!isPinned(id)) togglePin(id);

        return "true";
    `);

const pinned = (page: BrowserPage) =>
    inPage<number[]>(page, `return JSON.stringify((await import("/store.js")).store.state.pinned)`);

/** The ids of the elements `selector` finds, in order on the screen. */
const shown = (page: BrowserPage, selector: string) =>
    inPage<number[]>(
        page,
        `return JSON.stringify([...document.querySelectorAll(${JSON.stringify(selector)})].map((each) => Number(each.dataset.id)))`,
    );

async function becomes<T>(read: () => Promise<T>, expected: T, what: string): Promise<void> {
    let last: T | undefined;

    try {
        await until(async () => {
            last = await read();

            return JSON.stringify(last) === JSON.stringify(expected);
        }, what);
    } catch {
        assert.fail(`${what}: ${JSON.stringify(last)}, not ${JSON.stringify(expected)}`);
    }
}

type Box = { left: number; top: number; width: number; height: number };

const boxOf = (page: BrowserPage, selector: string) =>
    inPage<Box>(
        page,
        `
        const element = document.querySelector(${JSON.stringify(selector)});
        element.scrollIntoView({ block: "nearest", inline: "nearest" });
        const { left, top, width, height } = element.getBoundingClientRect();

        return JSON.stringify({ left, top, width, height });
    `,
    );

const middle = (box: Box) => ({ x: box.left + box.width / 2, y: box.top + box.height / 2 });

/** A real mouse: press at `from`, move there in steps, then let go (or press Escape first, with `escape`). */
async function mouseDrag(
    page: BrowserPage,
    from: { x: number; y: number },
    to: { x: number; y: number },
    { escape = false } = {},
): Promise<void> {
    const steps = 6;

    await page.input([
        { type: "mouse", action: "move", ...from },
        { type: "mouse", action: "down", ...from },
        ...Array.from({ length: steps }, (_, at) => ({
            type: "mouse",
            action: "move",
            pressed: true,
            x: from.x + ((to.x - from.x) * (at + 1)) / steps,
            y: from.y + ((to.y - from.y) * (at + 1)) / steps,
        })),
    ]);

    if (escape) {
        await page.input([{ type: "key", key: "Escape" }]);
    }

    await page.input([{ type: "mouse", action: "up", ...to }]);
}

before(async () => {
    if (chromium === undefined) {
        return;
    }

    app = await openApp(scriptedModel());

    for (let index = 0; index < 5; index++) {
        ids.push(Number(await newSession(app)));
    }

    server = createServer(
        createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }),
    );
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    browsers = new Browsers({
        dataDir: mkdtempSync(join(root, "pin-drag-ui-")),
        load: async () => undefined,
        save: () => {},
    });
});

after(async () => {
    await browsers?.closeAll({ final: true });
    server?.closeAllConnections();
    server?.close();
    await app?.close();
    cleanUp();
});

const ROWS = ".sidebar .session-row[data-pin]";
const row = (list: string, id: number) => `${list} .session-row[data-pin][data-id="${id}"]`;

test("a pinned sidebar row drags to another place among the pins", real, async () => {
    const [first, second, third] = ids as [number, number, number];
    const page = await opened(1, DESKTOP);

    await load(page, "/", ".sidebar");
    await pinsSet(page, [first, second, third]);
    await becomes(() => shown(page, ROWS), [first, second, third], "three pinned rows");

    // The third above the first: it leads.
    const top = await boxOf(page, row(".sidebar", first));

    await mouseDrag(page, middle(await boxOf(page, row(".sidebar", third))), {
        x: top.left + top.width / 2,
        y: top.top + 3,
    });
    await becomes(() => pinned(page), [third, first, second], "the pins after the drag");
    await becomes(() => shown(page, ROWS), [third, first, second], "the rows after the drag");
    assert.equal(
        await inPage<string>(page, `return JSON.stringify(location.pathname)`),
        "/",
        "the drag's lift opened nothing",
    );
    assert.match(
        await inPage<string>(
            page,
            `return JSON.stringify(document.querySelector(".pin-drag-sr")?.textContent ?? "")`,
        ),
        /^Moved .+ to place 1 of 3 pinned\.$/,
        "a screen reader hears the new place",
    );

    // Escape lets go of a drag: nothing moves.
    const last = await boxOf(page, row(".sidebar", second));

    await mouseDrag(
        page,
        middle(await boxOf(page, row(".sidebar", third))),
        { x: last.left + last.width / 2, y: last.top + last.height - 2 },
        { escape: true },
    );
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.deepEqual(await pinned(page), [third, first, second], "Escape cancels");

    // Alt+Shift+→ on the focused row moves it a place down, and the focus stays on it.
    await page.evaluate(
        `document.querySelector(${JSON.stringify(`${row(".sidebar", third)} > .session`)}).focus(); return "true";`,
    );
    await page.press("Alt+Shift+ArrowRight");
    await becomes(() => pinned(page), [first, third, second], "the pins after Alt+Shift+→");
    await becomes(
        () =>
            inPage<number>(
                page,
                `return JSON.stringify(Number(document.activeElement.closest(".session-row")?.dataset.id))`,
            ),
        third,
        "the moved row keeps the focus",
    );

    // Unpinned rows do not drag.
    assert.equal(
        await inPage<boolean>(
            page,
            `return JSON.stringify(document.querySelector('.sidebar .session-row[data-id="${ids[4]}"]').hasAttribute("data-pin"))`,
        ),
        false,
    );
});

test(
    "in Tabs mode a tab drags among the pins, and an unpinned one dropped after them is pinned",
    real,
    async () => {
        const [first, second, third, fourth, fifth] = ids as [
            number,
            number,
            number,
            number,
            number,
        ];
        const page = await opened(1, DESKTOP);

        await load(page, "/", ".sidebar");
        await pinsSet(page, [first, second]);
        await page.evaluate(`
        const { setPrefs } = await import("/theme.js");

        setPrefs({ sessionTabs: true });

        return "true";
    `);
        await load(page, `/s/${first}`, ".tabstrip");

        const TABS = ".tabstrip .tabstrip-tab";
        const tab = (id: number) => `.tabstrip .tabstrip-tab[data-id="${id}"]`;

        // Pins first, then the rest by recency, newest first.
        await becomes(() => shown(page, TABS), [first, second, fifth, fourth, third], "the strip");

        // The second pinned tab before the first.
        const lead = await boxOf(page, tab(first));

        await mouseDrag(page, middle(await boxOf(page, tab(second))), {
            x: lead.left + 3,
            y: lead.top + lead.height / 2,
        });
        await becomes(() => pinned(page), [second, first], "the pins after the drag");
        await becomes(
            () => shown(page, TABS),
            [second, first, fifth, fourth, third],
            "the strip after",
        );
        assert.equal(
            await inPage<string>(page, `return JSON.stringify(location.pathname)`),
            `/s/${first}`,
            "the lift opened no tab",
        );

        // Let go of just under the strip, over the first tab's front half: outside the strip, so nowhere.
        const under = await boxOf(page, tab(second));
        const stripBox = await boxOf(page, ".tabstrip");

        await mouseDrag(page, middle(await boxOf(page, tab(first))), {
            x: under.left + 3,
            y: stripBox.top + stripBox.height + 8,
        });
        await new Promise((resolve) => setTimeout(resolve, 200));
        assert.deepEqual(await pinned(page), [second, first], "a drop under the strip");

        // An unpinned tab dropped among the unpinned: nothing changes.
        const fifthBox = await boxOf(page, tab(fifth));

        await mouseDrag(page, middle(await boxOf(page, tab(third))), {
            x: fifthBox.left + fifthBox.width - 3,
            y: fifthBox.top + fifthBox.height / 2,
        });
        await new Promise((resolve) => setTimeout(resolve, 200));
        assert.deepEqual(await pinned(page), [second, first], "a drop among the unpinned");

        // Dropped right after the last pin: pinned there.
        const pinEnd = await boxOf(page, tab(first));

        await mouseDrag(page, middle(await boxOf(page, tab(third))), {
            x: pinEnd.left + pinEnd.width - 3,
            y: pinEnd.top + pinEnd.height / 2,
        });
        await becomes(() => pinned(page), [second, first, third], "the unpinned tab, pinned");
        await becomes(
            () => shown(page, TABS),
            [second, first, third, fifth, fourth],
            "its new place",
        );
        assert.equal(
            await inPage<string>(
                page,
                `return JSON.stringify(document.querySelector(${JSON.stringify(tab(third))}).title)`,
            ),
            "New session (Alt+3)",
            "Alt+1…9 follows the new order",
        );

        // Alt+Shift+← with no tab focused moves the open one a place.
        await page.evaluate(`document.activeElement?.blur(); return "true";`);
        await page.press("Alt+Shift+ArrowLeft");
        await becomes(() => pinned(page), [first, second, third], "the open tab, a place left");

        // Another control has the focus: the keys are its own, and the open tab stays.
        await page.evaluate(
            `document.querySelector(".sidebar .session-row:not([data-pin]) > .session").focus(); return "true";`,
        );
        await page.press("Alt+Shift+ArrowRight");
        await new Promise((resolve) => setTimeout(resolve, 200));
        assert.deepEqual(await pinned(page), [first, second, third], "a focused unpinned row");

        // The strip leaves the screen mid-drag (home, on a phone-sized step): the drag ends with it, nothing moves.
        const from = middle(await boxOf(page, tab(third)));

        await page.input([
            { type: "mouse", action: "move", ...from },
            { type: "mouse", action: "down", ...from },
            { type: "mouse", action: "move", pressed: true, x: from.x - 30, y: from.y },
        ]);
        assert.equal(
            await inPage<boolean>(
                page,
                `return JSON.stringify(document.documentElement.classList.contains("pin-dragging"))`,
            ),
            true,
            "dragging",
        );
        await page.evaluate(`
            const { navigate } = await import("/store.js");

            navigate(null);

            return "true";
        `);
        await until(
            async () =>
                !(await inPage<boolean>(
                    page,
                    `return JSON.stringify(!!document.querySelector(".tabstrip"))`,
                )),
            "the strip gone",
        );
        await page.input([
            { type: "mouse", action: "move", pressed: true, x: from.x - 60, y: from.y },
            { type: "mouse", action: "up", x: from.x - 60, y: from.y },
        ]);
        assert.deepEqual(
            await inPage<{ dragging: boolean; marker: boolean }>(
                page,
                `return JSON.stringify({ dragging: document.documentElement.classList.contains("pin-dragging"), marker: !!document.querySelector(".pin-drop-marker") })`,
            ),
            { dragging: false, marker: false },
            "nothing of the drag is left",
        );
        assert.deepEqual(await pinned(page), [first, second, third], "the drop went nowhere");

        await page.evaluate(`
        const { setPrefs } = await import("/theme.js");

        setPrefs({ sessionTabs: false });

        return "true";
    `);
    },
);

test(
    "on a phone, a finger resting on a pinned row drags it; a quick swipe still scrolls",
    real,
    async () => {
        const [first, second, third] = ids as [number, number, number];
        const page = await opened(1, VIEWPORTS.mobile);
        const LIST = ".home-list";

        await load(page, "/", LIST);
        await pinsSet(page, [first, second, third]);
        await becomes(
            () => shown(page, `${LIST} .session-row[data-pin]`),
            [first, second, third],
            "three pinned rows",
        );

        /**
         * A finger on `id`'s row: down, resting `ms`, moved to `y` in steps, and lifted; a finger that rested also makes the
         * click a lift makes (a scroll makes none).
         */
        const finger = (id: number, ms: number, y: number) =>
            page.evaluate(`
            const button = document.querySelector(${JSON.stringify(`${row(LIST, id)} > .session`)});
            const box = button.getBoundingClientRect();
            const x = box.x + box.width / 2;
            const from = box.y + box.height / 2;
            const fire = (type, at) =>
                button.dispatchEvent(
                    new PointerEvent(type, {
                        bubbles: true,
                        cancelable: true,
                        pointerId: 9,
                        pointerType: "touch",
                        isPrimary: true,
                        button: type === "pointermove" ? -1 : 0,
                        clientX: x,
                        clientY: at,
                    }),
                );
            const wait = (time) => new Promise((resolve) => setTimeout(resolve, time));

            fire("pointerdown", from);
            await wait(${ms});

            for (let step = 1; step <= 6; step++) {
                fire("pointermove", from + ((${y} - from) * step) / 6);
                await wait(16);
            }

            fire("pointerup", ${y});

            if (${ms} >= 300) document
                .elementFromPoint(x, ${y})
                ?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1, clientX: x, clientY: ${y} }));

            return "true";
        `);

        // Moved at once: a scroll, not a drag.
        const top = await boxOf(page, row(LIST, first));

        await finger(third, 30, top.top + 3);
        await new Promise((resolve) => setTimeout(resolve, 200));
        assert.deepEqual(await pinned(page), [first, second, third], "a quick swipe moves no pin");

        // Rested, then moved: the third leads.
        await finger(third, 400, top.top + 3);
        await becomes(
            () => pinned(page),
            [third, first, second],
            "the pins after the finger's drag",
        );
        await becomes(
            () =>
                inPage<{ path: string; sheet: string | null }>(
                    page,
                    `return JSON.stringify({ path: location.pathname, sheet: (await import("/store.js")).store.state.sheet?.type ?? null })`,
                ),
            { path: "/", sheet: null },
            "nothing opened",
        );
    },
);

test("with pins synced, another browser shows the new order", real, async () => {
    const [first, second, third] = ids as [number, number, number];
    const a = await opened(1, DESKTOP);
    const b = await opened(2, DESKTOP);
    // Turning sync on needs who is signed in, which comes after the list: try until it takes.
    const sync = (page: BrowserPage) =>
        until(
            async () =>
                await inPage<boolean>(
                    page,
                    `
                    const { store } = await import("/store.js");
                    const { syncPins } = await import("/theme.js");

                    syncPins(true);

                    return JSON.stringify(store.state.pinSyncFor !== null && store.state.pinSyncFor !== undefined);
                `,
                ),
            "pin sync on",
        );

    await load(a, "/", ".sidebar");
    await load(b, "/", ".sidebar");
    await pinsSet(a, [first, second, third]);
    await sync(a);
    await until(
        async () =>
            JSON.stringify(
                await (
                    await fetch(`${base}/api/pinned-sessions`, {
                        headers: {
                            authorization: `Bearer ${app.config.ownerToken}`,
                            "X-Pocket": "1",
                        },
                    })
                ).json(),
            ) === JSON.stringify({ pinned: [first, second, third] }),
        "A's pins on the server",
    );
    await sync(b);
    await becomes(() => shown(b, ROWS), [first, second, third], "B shows the synced pins");

    const top = await boxOf(a, row(".sidebar", first));

    await mouseDrag(a, middle(await boxOf(a, row(".sidebar", third))), {
        x: top.left + top.width / 2,
        y: top.top + 3,
    });
    await becomes(() => shown(a, ROWS), [third, first, second], "A after the drag");
    await becomes(() => shown(b, ROWS), [third, first, second], "B, with no reload");
});
