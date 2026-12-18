// Session-row actions in a dedicated headless browser, with isolated app data and a scripted model.
import {
    type App,
    cleanUp,
    newSession,
    openApp,
    owner,
    root,
    scriptedModel,
    until,
} from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ConversationId } from "@earendil-works/pi-durable";
import { Browsers } from "../src/server/browser.ts";
import { findBrowser } from "../src/server/browser/discovery.ts";
import type { BrowserPage } from "../src/server/browser/page.ts";
import { type Viewport, VIEWPORTS } from "../src/server/browser/viewport.ts";
import { ChatDoc, SessionsDoc } from "../src/server/docs.ts";
import { createHandler } from "../src/server/http.ts";

const chromium = findBrowser();
const real = {
    skip: chromium === undefined ? "no Chromium-based browser on this machine" : false,
} as const;
const DESKTOP = { width: 1440, height: 900, scale: 1, mobile: false };

let app: App;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base = "";
let active: ConversationId;
let folderSessions: ConversationId[];
const longFolder = "a-directory-with-a-name-long-enough-to-ellipsis-in-the-session-sidebar";

let list = ".sidebar";
const row = (id: ConversationId) => `${list} .session-row[data-id="${id}"]`;

async function inPage<T>(script: string): Promise<T> {
    return JSON.parse(await page.evaluate(script)) as T;
}

async function selectTab(name: "Priority" | "Recent" | "Folders" | "Archived"): Promise<void> {
    const tabName = (tab: string) => `
        const nameOf = (tab) => ({ priority: "Priority", recent: "Recent", folders: "Folders", archived: "Archived" })[tab.getAttribute("data-tab")];
    `;
    const index = await inPage<number>(`
        ${tabName(name)}
        const tabs = [...document.querySelectorAll(${JSON.stringify(`${list} .session-tabs [role="tab"]`)})];
        return JSON.stringify(tabs.findIndex((tab) => nameOf(tab) === ${JSON.stringify(name)}));
    `);

    assert.ok(index >= 0, `${name} tab exists in the current list`);
    await page.click({ selector: `${list} .session-tabs [role="tab"]:nth-of-type(${index + 1})` });
    await until(
        async () =>
            await inPage<boolean>(`
                ${tabName(name)}
                const tab = document.querySelector(${JSON.stringify(`${list} .session-tabs [aria-selected="true"]`)});
                return JSON.stringify(tab !== null && nameOf(tab) === ${JSON.stringify(name)});
            `),
        `${name} tab selected`,
    );
}

async function openAtViewport(viewport: Viewport): Promise<void> {
    const current = page?.viewport;

    if (
        current?.width === viewport.width &&
        current.height === viewport.height &&
        current.scale === viewport.scale &&
        current.mobile === viewport.mobile
    ) {
        return;
    }

    // Reapplying touch settings can remove the desktop mouse from headless Chromium's launch settings.
    // Start each viewport in a new browser context instead of changing a loaded page's device.
    await browsers.close(1);
    page = await browsers.open(1, { viewport });
    await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
}

async function fresh(viewport = DESKTOP): Promise<void> {
    const { mobile } = viewport;

    list = mobile ? ".home-list" : ".sidebar";
    await openAtViewport(viewport);
    await page.navigate(`${base}/`);
    await until(
        async () =>
            await inPage<boolean>(
                `return JSON.stringify(document.querySelector(${JSON.stringify(row(active))}) !== null)`,
            ),
        "the session list",
        20_000,
    );
    await selectTab("Recent");
    await page.hover({ x: 1, y: 1 });
    assert.equal(
        await inPage<boolean>(`return JSON.stringify(matchMedia("(hover: hover)").matches)`),
        !mobile,
        "a mouse on the desktop, touch on the phone",
    );
}

before(async () => {
    if (chromium === undefined) {
        return;
    }

    app = await openApp(scriptedModel());
    active = await newSession(app);
    const cwd = join(root, longFolder);

    mkdirSync(cwd);
    folderSessions = [await newSession(app, cwd)];
    server = createServer(
        createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }),
    );
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    browsers = new Browsers({
        dataDir: mkdtempSync(join(root, "session-row-ui-")),
        load: async () => undefined,
        save: () => {},
        // Headless Chromium without a mouse says (hover: none). Give the desktop a mouse even on that machine.
        // The phone's touch emulation still makes it (hover: none).
        args: [
            "--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4",
        ],
    });
});

after(async () => {
    await browsers?.closeAll({ final: true });
    server?.closeAllConnections();
    server?.close();
    await app?.close();
    cleanUp();
});

type Touched = {
    sheet: string | null;
    path: string;
    layers: number;
    pinned: number[];
};

const touched = () =>
    inPage<Touched>(`
        const { store } = await import("/store.js");

        return JSON.stringify({
            sheet: store.state.sheet?.type ?? null,
            path: location.pathname,
            layers: history.state?.pocket?.layers ?? 0,
            pinned: store.state.pinned,
        });
    `);

/** Wait until what a finger left is as `expected` says, in the fields it names. */
async function settled(expected: Partial<Touched>, what: string): Promise<Touched> {
    let last: Touched | undefined;

    try {
        await until(async () => {
            last = await touched();

            return Object.entries(expected).every(([key, value]) =>
                Array.isArray(value)
                    ? JSON.stringify(last![key as keyof Touched]) === JSON.stringify(value)
                    : last![key as keyof Touched] === value,
            );
        }, what);
    } catch {
        assert.fail(`${what}: ${JSON.stringify(last)}`);
    }

    return last!;
}

/**
 * A finger on a row: down, held `ms` (moving `dy` on the way), and lifted, with the click a lift makes where it lifts,
 * on whatever is there by then.
 */
const finger = (id: ConversationId, { ms, dy = 0 }: { ms: number; dy?: number }) =>
    inPage(`
        const button = document.querySelector(${JSON.stringify(`${row(id)} > .session`)});
        const box = button.getBoundingClientRect();
        const x = box.x + box.width / 2;
        const y = box.y + box.height / 2;
        const fire = (type, at = y) =>
            button.dispatchEvent(
                new PointerEvent(type, {
                    bubbles: true,
                    cancelable: true,
                    pointerId: 7,
                    pointerType: "touch",
                    isPrimary: true,
                    button: type === "pointermove" ? -1 : 0,
                    clientX: x,
                    clientY: at,
                }),
            );
        const wait = (time) => new Promise((resolve) => setTimeout(resolve, time));

        fire("pointerdown");
        await wait(Math.min(250, ${ms} / 2));

        if (${dy} !== 0) {
            fire("pointermove", y + ${dy});
        }

        await wait(${ms} - Math.min(250, ${ms} / 2));
        fire("pointerup", y + ${dy});
        for (const type of ["mousedown", "mouseup", "click"]) {
            document
                .elementFromPoint(x, y + ${dy})
                .dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, detail: 1, clientX: x, clientY: y + ${dy} }));
        }

        return JSON.stringify({ });
    `);

/** Tap one of the open sheet's items by its label. */
async function choose(label: string): Promise<void> {
    await page.evaluate(`
        [...document.querySelectorAll(".sheet-host:not(.leaving) .list-item")]
            .find((each) => each.firstElementChild.textContent.trim() === ${JSON.stringify(label)})
            .click();
    `);
}

test(
    "touch screens: a finger held on a row opens its actions, a tap still opens it, and a scroll is not a press",
    real,
    async () => {
        await fresh(VIEWPORTS.mobile);

        // Past the opening tap guard: the lift's mousedown must not close the sheet before its click is caught.
        await finger(active, { ms: 1000 });
        const lifted = await touched();

        assert.deepEqual(
            { sheet: lifted.sheet, path: lifted.path },
            { sheet: "session", path: "/" },
            "still open after the lift",
        );
        await settled({ sheet: "session", path: "/", layers: 1 }, "one layer after the lift");
        await choose("Pin to the top");
        await settled({ sheet: null, pinned: [Number(active)] }, "pinned, and the sheet closed");
        await finger(active, { ms: 600 });
        await settled({ sheet: "session" }, "the pinned row offers Unpin");
        await choose("Unpin from the top");
        await settled({ sheet: null, pinned: [] }, "unpinned");

        // A finger that moves is scrolling or dragging: no press, no actions.
        await finger(active, { ms: 600, dy: 30 });
        const moved = await touched();

        assert.deepEqual(
            { sheet: moved.sheet, path: moved.path },
            { sheet: null, path: "/" },
            "no actions after a scroll",
        );

        // A quick tap opens the session, as it always has.
        await finger(active, { ms: 80 });
        await settled({ sheet: null, path: `/s/${active}` }, "the session, opened by a tap");
    },
);

// A selection starting on the sheet's own text, as Android's long press starts one.
const selectionStart = `
    const word = document.querySelector(".sheet-host:not(.leaving) .sheet-head h2");
    const start = () => {
        const each = new Event("selectstart", { bubbles: true, cancelable: true });
        word.dispatchEvent(each);
        return each.defaultPrevented;
    };
`;

/**
 * A finger held on a row, and what the page there lets be selected meanwhile: the actions sheet rises under the
 * finger, and its own text is what Android's long press would otherwise take. Back is the sheet text's `user-select`
 * and whether its `selectstart` is stopped, while the finger is held and again after the lift.
 */
async function heldSelection(id: ConversationId) {
    const held = await inPage<{ held: string; stopped: boolean }>(`
        const button = document.querySelector(${JSON.stringify(`${row(id)} > .session`)});
        const box = button.getBoundingClientRect();
        const at = {
            pointerId: 7,
            pointerType: "touch",
            isPrimary: true,
            button: 0,
            clientX: box.x + box.width / 2,
            clientY: box.y + box.height / 2,
        };
        const fire = (type) =>
            button.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, ...at }));
        fire("pointerdown");
        await new Promise((resolve) => setTimeout(resolve, 600));
        ${selectionStart}
        const held = { held: getComputedStyle(word).userSelect, stopped: start() };
        fire("pointerup");
        return JSON.stringify(held);
    `);
    let lifted: { after: string; free: boolean } | undefined;

    await until(async () => {
        lifted = await inPage<{ after: string; free: boolean }>(`
            ${selectionStart}
            return JSON.stringify({ after: getComputedStyle(word).userSelect, free: !start() });
        `);

        return lifted.after !== "none" && lifted.free;
    }, "the text is selectable after the lift");

    return { ...held, ...lifted! };
}

test(
    "a finger held on a row selects nothing, and the lift gives selection back",
    real,
    async () => {
        await fresh(VIEWPORTS.mobile);

        const { held, stopped, after, free } = await heldSelection(active);

        assert.equal(held, "none", "the held finger leaves the page nothing to select");
        assert.equal(stopped, true, "and stops a selection the sheet's own text would start");
        assert.notEqual(after, "none", "the lift does not leave the page unselectable");
        assert.equal(free, true, "the sheet's text is selectable again");
    },
);

/** What this browser marked unread, and which rows show it (a dot, or the status in words). */
const marks = () =>
    inPage<{ stored: number[]; dots: number[] }>(`
        const rows = [...document.querySelectorAll(${JSON.stringify(`${list} .session-row`)})];

        return JSON.stringify({
            stored: JSON.parse(localStorage.getItem("pocket.unread") ?? "[]"),
            // 0.35 says it in the row's status ("Unread", "New chat") instead of a dot when the status has room.
            dots: rows.filter((each) => each.querySelector(".unread-dot") || /^(Unread|New chat)$/.test(each.querySelector(".session-status")?.textContent.trim() ?? "")).map((each) => Number(each.dataset.id)),
        });
    `);

async function marked(ids: ConversationId[], what: string): Promise<void> {
    const want = JSON.stringify({
        stored: ids.map(Number),
        dots: ids.map(Number),
    });
    let last = "";

    try {
        await until(async () => (last = JSON.stringify(await marks())) === want, what);
    } catch {
        assert.fail(`${what}: ${last}`);
    }
}

test(
    "a session with only new chat offers Mark read in its menu, and that reads it",
    real,
    async () => {
        const id = await newSession(app);

        await fresh();
        await until(
            async () =>
                await inPage<boolean>(
                    `return JSON.stringify(document.querySelector(${JSON.stringify(row(id))}) !== null)`,
                ),
            "the new session in the list",
        );
        await app.harness.commit(async (tx) => {
            (await tx.doc(ChatDoc, id)).messages.push({
                id: "row-chat-1",
                userId: "someone-else",
                name: "Someone",
                text: "A note for later.",
                at: Date.now(),
            });
        }, BACKGROUND_CONTEXT);

        const bold = () =>
            inPage<boolean>(
                `return JSON.stringify(document.querySelector(${JSON.stringify(`${row(id)} > .session`)})?.classList.contains("unread") ?? false)`,
            );

        await until(bold, "new chat makes the row unread");
        const { shown } = await menuOpens(id, "the menu");

        assert.ok(shown.items.includes("Mark read"), JSON.stringify(shown.items));
        assert.ok(!shown.items.includes("Mark unread"), JSON.stringify(shown.items));
        await menuChoose("Mark read");
        await until(async () => !(await bold()), "Mark read reads the chat");
    },
);

test("a session marked unread shows it until it is opened", real, async () => {
    const [one] = folderSessions as [ConversationId];

    await fresh();
    await menuOpens(one, "the menu");
    await menuChoose("Mark unread");
    await marked([one], "marked: stored, a dot, and a bold title");
    await menuOpens(one, "the menu again");
    await menuChoose("Mark read");
    await marked([], "read again from the menu");

    // A tap on the row opens it.
    await menuOpens(one, "the menu once more");
    await menuChoose("Mark unread");
    await marked([one], "marked again");
    await page.evaluate(
        `document.querySelector(${JSON.stringify(`${row(one)} > .session`)}).click()`,
    );
    await until(async () => (await touched()).path === `/s/${one}`, "opened");
    await marked([], "opening it read it");
});

const rightClick = (id: ConversationId, keys: { shiftKey?: boolean; ctrlKey?: boolean } = {}) =>
    inPage<{ stopped: boolean; x: number; y: number }>(`
        const button = document.querySelector(${JSON.stringify(`${row(id)} > .session`)});
        const box = button.getBoundingClientRect();
        const x = Math.round(box.x + 40);
        const y = Math.round(box.y + box.height / 2);
        const event = new MouseEvent("contextmenu", {
            bubbles: true,
            cancelable: true,
            button: 2,
            clientX: x,
            clientY: y,
            ...${JSON.stringify(keys)},
        });

        button.dispatchEvent(event);

        return JSON.stringify({ stopped: event.defaultPrevented, x, y });
    `);

const menuShown = () =>
    inPage<{ items: string[]; left: number; top: number } | null>(`
        const menu = document.querySelector('.sheet-host:not(.leaving) [data-part="session-menu"]');

        if (!menu) {
            return JSON.stringify(null);
        }

        // Where it was put, not where its opening animation has it now.
        return JSON.stringify({
            items: [...menu.querySelectorAll('[role="menuitem"] > :first-child')].map((each) => each.textContent.trim()),
            left: Math.round(parseFloat(menu.style.left)),
            top: Math.round(parseFloat(menu.style.top)),
        });
    `);

const menuChoose = (label: string) =>
    page.evaluate(`
        [...document.querySelectorAll('.sheet-host:not(.leaving) [data-part="session-menu"] [role="menuitem"]')]
            .find((each) => each.firstElementChild.textContent.trim() === ${JSON.stringify(label)})
            .click();
    `);

async function menuOpens(id: ConversationId, what: string) {
    const at = await rightClick(id);

    assert.equal(at.stopped, true, `${what}: the browser's own menu stays shut`);
    let shown: Awaited<ReturnType<typeof menuShown>> = null;

    await until(async () => (shown = await menuShown()) !== null, what);

    return { at, shown: shown! };
}

test(
    "a right-click on a row opens its actions at the pointer, and only a plain one does",
    real,
    async () => {
        const [other] = folderSessions as [ConversationId];

        await fresh();

        const { at, shown } = await menuOpens(active, "the menu");

        assert.deepEqual([shown.left, shown.top], [at.x, at.y], "its corner at the pointer");

        for (const label of [
            "Open in new tab",
            "Copy link",
            "Rename",
            "Fork…",
            "Share",
            "Invite someone",
            "Select",
            "Archive",
        ]) {
            assert.ok(shown.items.includes(label), `it offers ${label}: ${shown.items.join(", ")}`);
        }

        await page.press("Escape");
        await settled({ sheet: null, path: "/" }, "Esc closes it, and nothing opened");

        assert.equal(
            (await rightClick(active, { shiftKey: true })).stopped,
            false,
            "Shift+right-click",
        );
        assert.equal(
            (await rightClick(active, { ctrlKey: true })).stopped,
            true,
            "Ctrl+right-click",
        );
        assert.equal((await touched()).sheet, null, "neither opens the menu");

        await menuOpens(active, "the menu again");
        await menuChoose("Select");
        await settled({ sheet: null }, "selected, and the menu closed");
        await until(
            async () =>
                (await inPage<number>(
                    `return JSON.stringify(document.querySelectorAll(${JSON.stringify(`${list} .session-row.selected`)}).length)`,
                )) === 1,
            "one row selected",
        );
        assert.ok(
            (await menuOpens(other, "the menu, while selecting")).shown.items.includes(
                "Deselect all",
            ),
        );
        await menuChoose("Deselect all");
        await until(
            async () =>
                (await inPage<number>(
                    `return JSON.stringify(document.querySelectorAll(${JSON.stringify(`${list} .session-row.selected`)}).length)`,
                )) === 0,
            "nothing selected",
        );
        assert.ok((await menuOpens(active, "the menu, after")).shown.items.includes("Select"));
        await page.press("Escape");
        await settled({ sheet: null }, "closed");
    },
);

test(
    "pinned sessions keep the order they were pinned in, and Move pin to top changes it",
    real,
    async () => {
        const [other] = folderSessions as [ConversationId];
        const pinnedRows = () =>
            inPage<number[]>(`
            const group = [...document.querySelectorAll(${JSON.stringify(`${list} .session-row`)})];
            const { store } = await import("/store.js");
            const pins = new Set(store.state.pinned);

            return JSON.stringify(group.map((each) => Number(each.dataset.id)).filter((id) => pins.has(id)));
        `);

        await fresh();
        // `other` is pinned first, though `active` is the newer: pins are in the order they were pinned in.
        await page.evaluate(`
        const { togglePin } = await import("/theme.js");
        togglePin(${Number(other)});
        togglePin(${Number(active)});
    `);
        await settled({ pinned: [Number(other), Number(active)] }, "both pinned");
        await until(
            async () =>
                JSON.stringify(await pinnedRows()) ===
                JSON.stringify([Number(other), Number(active)]),
            "the Pinned group in pin order",
        );

        assert.ok(
            !(await menuOpens(other, "the first pin's menu")).shown.items.includes(
                "Move pin to top",
            ),
        );
        await page.press("Escape");
        await settled({ sheet: null }, "closed");
        await menuOpens(active, "the last pin's menu");
        await menuChoose("Move pin to top");
        await settled({ sheet: null, pinned: [Number(active), Number(other)] }, "moved to the top");
        await until(
            async () =>
                JSON.stringify(await pinnedRows()) ===
                JSON.stringify([Number(active), Number(other)]),
            "the Pinned group follows",
        );

        await page.evaluate(`
        const { togglePin } = await import("/theme.js");
        togglePin(${Number(other)});
        togglePin(${Number(active)});
    `);
        await settled({ pinned: [] }, "unpinned again");
    },
);

/**
 * A script for `inPage`: a row's title's weight, its color and the text color as sRGB bytes, and its contrast with the
 * ground under it (the backgrounds of the row and what holds it, laid over one another).
 */
function linkedTitleLook(selector: string): string {
    return `
        const canvas = document.createElement("canvas");
        const context = canvas.getContext("2d", { willReadFrequently: true });
        canvas.width = canvas.height = 1;
        const bytes = (color) => {
            context.clearRect(0, 0, 1, 1);
            context.fillStyle = "#000";
            context.fillStyle = color;
            context.fillRect(0, 0, 1, 1);

            return [...context.getImageData(0, 0, 1, 1).data];
        };
        const title = document.querySelector(${JSON.stringify(selector)} + " .session-title");
        const probe = document.createElement("span");
        probe.style.color = "var(--text)";
        title.append(probe);
        const text = bytes(getComputedStyle(probe).color).slice(0, 3);
        probe.remove();
        const color = bytes(getComputedStyle(title).color).slice(0, 3);
        const layers = [];
        for (let at = title; at; at = at.parentElement) {
            const layer = bytes(getComputedStyle(at).backgroundColor);
            if (layer[3] > 0) {
                layers.push(layer);
            }
            if (layer[3] === 255) {
                break;
            }
        }
        let ground = [0, 0, 0];
        for (const [r, g, b, a] of layers.reverse()) {
            ground = [r, g, b].map((each, index) => each * (a / 255) + ground[index] * (1 - a / 255));
        }
        const lum = (rgb) => {
            const [r, g, b] = rgb.map((each) => {
                const c = each / 255;

                return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
            });

            return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        const [hi, lo] = [lum(color), lum(ground)].sort((a, b) => b - a);

        return JSON.stringify({
            weight: getComputedStyle(title).fontWeight,
            color,
            text,
            ratio: (hi + 0.05) / (lo + 0.05),
        });
    `;
}

test(
    "linked sessions start collapsed, expand and collapse inline with connectors, and reset collapsed on reload",
    real,
    async () => {
        const parent = await newSession(app);
        const kids = [await newSession(app), await newSession(app)];

        // Started by the parent, as a linked session is (`team`).
        await app.harness.commit(async (tx) => {
            const sessions = (await tx.doc(SessionsDoc)).items;

            for (const kid of kids) {
                sessions[String(kid)]!.linkedFrom = { id: Number(parent) };
            }
        }, BACKGROUND_CONTEXT);

        await fresh();
        assert.equal(
            await inPage<boolean>(
                `return JSON.stringify(!document.querySelector(${JSON.stringify(row(kids[0]!))}))`,
            ),
            true,
            "children start collapsed on load",
        );
        assert.equal(
            await inPage<string | null>(
                `return JSON.stringify(document.querySelector(${JSON.stringify(row(parent) + " .session-fold")}).getAttribute("aria-expanded"))`,
            ),
            "false",
        );

        // Clicking the count button expands linked children inline with connector lines.
        await page.click({ selector: row(parent) + " .session-fold" });
        await page.waitFor({ selector: row(kids[0]!) });
        await page.waitFor({ selector: row(kids[1]!) });
        const connectors = await inPage<{ expanded: string | null; branches: number }>(
            `return JSON.stringify({
                expanded: document.querySelector(${JSON.stringify(row(parent) + " .session-fold")}).getAttribute("aria-expanded"),
                branches: document.querySelectorAll(${JSON.stringify(`${row(kids[0]!)} .session-branches, ${row(kids[1]!)} .session-branches`)}).length,
            })`,
        );

        assert.equal(connectors.expanded, "true");
        assert.equal(connectors.branches, 2, "each expanded child draws its connector line");

        // Their titles read bold in the text color, in dark and light colors, at 4.5:1 or more on the list's ground.
        for (const colors of ["pocket-neutral", "pocket-neutral-light"]) {
            await page.evaluate(
                `(await import("/theme.js")).setPrefs({ theme: ${JSON.stringify(colors)} })`,
            );
            await until(
                async () =>
                    (await inPage<string>(
                        `return JSON.stringify(document.documentElement.dataset.colors ?? "")`,
                    )) === colors,
                `${colors} colors`,
            );
            type Look = { weight: string; color: number[]; text: number[]; ratio: number };
            let look: Look | undefined;

            // The title's color eases to the new one (`transition`): read it once it got there.
            await until(async () => {
                look = await inPage<Look>(linkedTitleLook(row(kids[0]!)));

                return JSON.stringify(look.color) === JSON.stringify(look.text);
            }, `${colors}: the title's color settled`).catch(() => {});
            const seen = look!;

            assert.equal(seen.weight, "600", `${colors}: a linked title is bold`);
            assert.deepEqual(
                seen.color,
                seen.text,
                `${colors}: a linked title is in the text color`,
            );
            assert.ok(
                seen.ratio >= 4.5,
                `${colors}: ${seen.ratio.toFixed(2)}:1 on the list's ground`,
            );
        }

        await page.evaluate(`(await import("/theme.js")).setPrefs({ theme: "pocket-neutral" })`);

        // Clicking again collapses them cleanly.
        await page.click({ selector: row(parent) + " .session-fold" });
        await until(
            () =>
                inPage<boolean>(
                    `return JSON.stringify(!document.querySelector(${JSON.stringify(row(kids[0]!))}))`,
                ),
            "children collapsed again",
        );

        // Expand, then reload: starts collapsed cleanly again.
        await page.click({ selector: row(parent) + " .session-fold" });
        await page.waitFor({ selector: row(kids[0]!) });
        await fresh();
        assert.equal(
            await inPage<boolean>(
                `return JSON.stringify(!document.querySelector(${JSON.stringify(row(kids[0]!))}))`,
            ),
            true,
            "starts collapsed cleanly after reload",
        );
    },
);

test(
    "an expanded linked family draws its lines: a rail down from the parent and a rounded elbow into each child, with one child and with two",
    real,
    async () => {
        const families: [ConversationId, ConversationId[]][] = [];

        for (const count of [1, 2]) {
            const parent = await newSession(app);
            const kids: ConversationId[] = [];

            for (let i = 0; i < count; i++) {
                kids.push(await newSession(app));
            }

            families.push([parent, kids]);
        }

        await app.harness.commit(async (tx) => {
            const sessions = (await tx.doc(SessionsDoc)).items;

            for (const [parent, kids] of families) {
                for (const kid of kids) {
                    sessions[String(kid)]!.linkedFrom = { id: Number(parent) };
                }
            }
        }, BACKGROUND_CONTEXT);

        for (const mobile of [false, true]) {
            await fresh(mobile ? VIEWPORTS.mobile : DESKTOP);

            for (const [parent, kids] of families) {
                await page.click({ selector: row(parent) + " .session-fold" });

                for (const kid of kids) {
                    await page.waitFor({ selector: row(kid) });
                }

                const lines = await inPage<
                    {
                        elbows: number;
                        corner: { width: number; height: number; left: number; bottom: number };
                        rail: boolean;
                        top: number;
                    }[]
                >(`
                    return JSON.stringify(${JSON.stringify(kids.map(row))}.map((selector) => {
                        const elbows = document.querySelectorAll(selector + " .session-branches > .elbow");
                        const elbow = elbows[0];
                        const corner = getComputedStyle(elbow, "::after");
                        const rail = getComputedStyle(elbow, "::before");

                        return {
                            elbows: elbows.length,
                            corner: {
                                width: parseFloat(corner.width),
                                height: parseFloat(corner.height),
                                left: parseFloat(corner.borderLeftWidth),
                                bottom: parseFloat(corner.borderBottomWidth),
                            },
                            rail: rail.display !== "none" && parseFloat(rail.borderLeftWidth) >= 1,
                            top: document.querySelector(selector).getBoundingClientRect().top,
                        };
                    }).sort((a, b) => a.top - b.top));
                `);
                const where = `${mobile ? "phone" : "desktop"}, ${kids.length} linked`;

                for (const [index, line] of lines.entries()) {
                    assert.equal(line.elbows, 1, `${where}: one elbow on each child`);
                    assert.ok(
                        line.corner.width > 0 && line.corner.height > 0,
                        `${where}: the elbow has a size: ${JSON.stringify(line.corner)}`,
                    );
                    assert.ok(
                        line.corner.left >= 1 && line.corner.bottom >= 1,
                        `${where}: the elbow turns down and across in a visible line: ${JSON.stringify(line.corner)}`,
                    );
                    // In the list's order: a child with a sibling under it keeps the rail running on to it; the last one stops at its elbow.
                    assert.equal(
                        line.rail,
                        index < lines.length - 1,
                        `${where}: the rail on child ${index}`,
                    );
                }

                await page.click({ selector: row(parent) + " .session-fold" });
            }
        }

        for (const [parent, kids] of families) {
            for (const id of [parent, ...kids]) {
                await app.commands.updateSession(id, owner(app), { archived: true });
            }
        }
    },
);

test(
    "marks are drawn in their computer's shape, in each state and the folder's color",
    real,
    async () => {
        await fresh();

        const [other] = folderSessions as [ConversationId];
        const cases = [
            { shape: "seen", state: "idle" },
            { shape: "fresh", state: "done", unread: true },
            { shape: "working", state: "working", busy: true },
            { shape: "waiting", state: "waiting", waiting: true },
            { shape: "limited", state: "limited", limited: Date.now() + 60_000 },
            { shape: "failed", state: "failed", failed: true, unread: true },
            { shape: "failed seen", state: "failed", failed: true },
        ];
        /** The sessions as the list has them: `active` on a linked computer, `other` on this server, in one folder. */
        const show = (each: Record<string, unknown>, computerShape?: string) =>
            page.evaluate(`
            const { store } = await import("/store.js");
            const ids = [${Number(active)}, ${Number(other)}];
            const each = ${JSON.stringify(each)};
            store.set({
                unread: each.unread ? ids : [],
                sessions: store.state.sessions.map((session) => ids.includes(session.id) ? {
                    ...session,
                    cwd: "/project/shared",
                    runner: session.id === ${Number(active)} ? "test-computer" : undefined,
                    computerShape: session.id === ${Number(active)} ? ${JSON.stringify(computerShape)} : undefined,
                    busy: false,
                    waiting: false,
                    limited: undefined,
                    failed: false,
                    finishedAt: undefined,
                    subagents: {},
                    ...each,
                } : session),
            });
        `);

        type Drawn = {
            state: string;
            className: string;
            shape: string;
            color: string;
            dimensions: string[];
            box: number[];
            mask: string;
            opacity: string;
            fill: string;
        };
        const drawn = (id: ConversationId) =>
            inPage<Drawn>(`
            const row = document.querySelector(${JSON.stringify(row(id))});
            const mark = row.querySelector(".state-mark");
            const style = getComputedStyle(mark);
            return JSON.stringify({
                state: row.dataset.state,
                className: mark.className,
                shape: mark.dataset.computerShape,
                color: mark.style.getPropertyValue("--folder"),
                dimensions: [style.width, style.height],
                // What it takes in the row: 8px whatever its shape, so names line up.
                box: [
                    parseFloat(style.width) + parseFloat(style.marginLeft) + parseFloat(style.marginRight),
                    parseFloat(style.height) + parseFloat(style.marginTop) + parseFloat(style.marginBottom),
                ],
                mask: style.maskImage || style.webkitMaskImage,
                opacity: style.opacity,
                fill: style.backgroundColor,
            });
        `);
        const forms = new Map<string, string>();

        for (const each of cases) {
            await show(each);
            await until(
                async () =>
                    (await inPage<string>(`
                    return JSON.stringify(document.querySelector(${JSON.stringify(`${row(active)} .state-mark`)})?.className);
                `)) === `state-mark remote ${each.shape}`,
                `the linked computer's ${each.shape} mark`,
            );

            const remote = await drawn(active);
            const local = await drawn(other);

            assert.equal(remote.state, each.state, "data-state does not depend on the computer");
            assert.equal(local.className, `state-mark ${each.shape}`);
            // Each kind of computer has its own shape until someone chooses another.
            assert.equal(remote.shape, "triangle");
            assert.equal(local.shape, "circle");
            // Each shape at its own size, on whole pixels, in the same room.
            assert.deepEqual(remote.dimensions, ["12px", "11px"]);
            assert.deepEqual(local.dimensions, ["10px", "10px"]);
            assert.deepEqual(remote.box, [8, 8]);
            assert.deepEqual(local.box, [8, 8]);
            // The form is a mask over the folder's color: a hole in it shows the row behind.
            assert.match(remote.mask, /^url\("data:image\/svg\+xml,/);
            assert.notEqual(remote.mask, local.mask, "each shape has its own masks");
            assert.notEqual(remote.fill, "rgba(0, 0, 0, 0)");
            assert.equal(remote.opacity, each.shape.endsWith("seen") ? "0.55" : "1");
            assert.notEqual(remote.color, local.color);
            forms.set(each.shape, remote.mask);
        }

        // Six forms for seven states: a failed session that was read keeps its cross, and only dims.
        assert.equal(forms.get("failed seen"), forms.get("failed"));
        assert.equal(new Set(forms.values()).size, 6);

        // A computer someone chose a shape for: the session says it, and the mark follows. A shape this page does not
        // know (a newer server's) is drawn as the default of its kind.
        for (const [said, shape, dimensions] of [
            ["star", "star", ["12px", "11px"]],
            ["pill", "pill", ["12px", "7px"]],
            ["tesseract", "triangle", ["12px", "11px"]],
        ] as const) {
            await show({ shape: "fresh", state: "done", unread: true }, said);
            await until(async () => (await drawn(active)).shape === shape, `the ${said} mark`);

            const chosen = await drawn(active);

            assert.deepEqual(chosen.dimensions, dimensions);
            assert.deepEqual(chosen.box, [8, 8]);
            assert.equal(chosen.className, "state-mark remote fresh");
            assert.equal(
                (await drawn(other)).shape,
                "circle",
                "another computer's sessions keep theirs",
            );
        }

        const colors = await inPage<{ actual: string[]; expected: string[] }>(`
        const { folderColor } = await import("/avatar.js");
        const palette = ["blue", "green", "magenta", "cyan", "orange", "fg-bright"];
        const inputs = [
            ["/one/shared", undefined], ["/two/shared/", undefined],
            ["/one/shared", "test-computer"], ["/two/shared/", "test-computer"],
            ["/one/shared", "another-computer"], ["/one/shared", undefined],
            [undefined, undefined], [undefined, "test-computer"],
        ];
        const expected = inputs.map(([path, runner]) => {
            const name = (path ?? "").replace(/\\/+$/, "").split("/").pop();
            let hash = 0;
            for (const char of runner ? runner + ":" + name : name) {
                hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
            }
            return "var(--o-" + palette[hash % palette.length] + ")";
        });
        return JSON.stringify({ actual: inputs.map(([path, runner]) => folderColor(path, runner)), expected });
    `);

        assert.deepEqual(colors.actual, colors.expected, "the cache keeps computers separate");

        const tile = await inPage<{
            className: string;
            shape: string;
            dimensions: string[];
            animation: string[];
            quarters: string[];
            reduced: string;
            still: string;
        }>(`
        const { h, render } = await import("preact");
        const { AgentTile } = await import("/agent-tile.js");
        const host = document.body.appendChild(document.createElement("div"));
        const motion = document.documentElement.dataset.motion;
        document.documentElement.dataset.motion = "full";
        try {
            render(h(AgentTile, {
                agent: { conversationId: 99999, name: "Runner agent", state: "working" },
                runner: "test-computer", shape: "hexagon", folder: "var(--o-blue)", onActivate: () => {},
            }), host);
            const mark = host.querySelector(".state-mark");
            const style = getComputedStyle(mark);
            const animation = mark.getAnimations({ subtree: true })[0];
            animation.pause();
            const quarters = [0, 500, 900, 1300].map((time) => {
                animation.currentTime = time;
                return getComputedStyle(mark, "::before").clipPath;
            });
            const result = {
                className: mark.className,
                shape: mark.dataset.computerShape,
                dimensions: [style.width, style.height],
                animation: [
                    getComputedStyle(mark, "::before").animationName,
                    getComputedStyle(mark, "::before").animationDuration,
                    getComputedStyle(mark, "::before").animationTimingFunction,
                ],
                quarters,
            };
            document.documentElement.dataset.motion = "reduced";
            return JSON.stringify({
                ...result,
                reduced: getComputedStyle(mark, "::before").animationName,
                still: getComputedStyle(mark, "::before").clipPath,
            });
        } finally {
            render(null, host);
            host.remove();
            if (motion === undefined) {
                delete document.documentElement.dataset.motion;
            } else {
                document.documentElement.dataset.motion = motion;
            }
        }
    `);

        assert.equal(tile.className, "state-mark remote working");
        assert.equal(tile.shape, "hexagon", "a subagent's tile has its session's computer's shape");
        // The same size as in the list: a larger one would not sit on whole pixels.
        assert.deepEqual(tile.dimensions, ["10px", "11px"]);
        assert.deepEqual(tile.animation, ["state-quarter", "1.6s", "steps(1)"]);
        // The lit quarter steps round the shape's center: top left, top right, bottom right, bottom left.
        // A browser writes a zero inset as 0px or as 0%, by how it came to it: the same edge.
        const insets = (clip: string) => clip.replace(/(?<![\d.])0(px|%)/g, "0");

        assert.deepEqual(tile.quarters.map(insets), [
            "inset(0 50% 50% 0)",
            "inset(0 0 50% 50%)",
            "inset(50% 0 0 50%)",
            "inset(50% 50% 0 0)",
        ]);
        assert.equal(tile.reduced, "none");
        assert.equal(
            insets(tile.still),
            "inset(0 50% 50% 0)",
            "reduced motion holds the top left quarter lit",
        );
        await fresh();
    },
);

test(
    "dragging the sidebar's edge changes nothing on the page's root until it ends",
    real,
    async () => {
        await fresh();
        const edge = await inPage<{ x: number; y: number; to: number; width: number }>(`
        const box = document.querySelector(".sidebar .resize-handle").getBoundingClientRect();
        const sidebar = document.querySelector(".sidebar").getBoundingClientRect();
        window.rootChanges = 0;
        new MutationObserver((records) => (window.rootChanges += records.length)).observe(
            document.documentElement, { attributeFilter: ["style", "class"] });
        return JSON.stringify({ x: box.left + 4, y: box.top + box.height / 2,
            to: Math.round(box.left + 64 - sidebar.left), width: Math.round(sidebar.width) });
    `);
        const at = (dx: number) => ({ x: edge.x + dx, y: edge.y });
        const sidebar = () =>
            inPage<{ changes: number; width: number; root: string }>(`return JSON.stringify({
            changes: window.rootChanges,
            width: Math.round(document.querySelector(".sidebar").getBoundingClientRect().width),
            root: document.documentElement.style.getPropertyValue("--sidebar-w"),
        })`);

        // A variable or class on the root would restyle every element, every row, at each move.
        await page.input([
            { type: "mouse", action: "down", ...at(0) },
            ...[20, 40, 60].map((dx) => ({
                type: "mouse",
                action: "move",
                ...at(dx),
                pressed: true,
            })),
        ]);
        assert.deepEqual(await sidebar(), { changes: 0, width: edge.to, root: `${edge.width}px` });
        await page.input([{ type: "mouse", action: "up", ...at(60) }]);
        assert.equal((await sidebar()).root, `${edge.to}px`, "the root takes the width once");
        // Let go outside the page: the next move, with no button down, ends the drag.
        const now = await inPage<{ x: number; y: number }>(`
            const box = document.querySelector(".sidebar .resize-handle").getBoundingClientRect();
            return JSON.stringify({ x: box.left + 4, y: box.top + box.height / 2 });
        `);
        const veiled = () =>
            inPage<boolean>(`return String(!!document.querySelector(".resize-veil"))`);

        await page.input([
            { type: "mouse", action: "down", ...now },
            { type: "mouse", action: "move", x: now.x - 30, y: now.y, pressed: true },
        ]);
        assert.equal(await veiled(), true, "dragging");
        await page.input([{ type: "mouse", action: "move", x: now.x - 40, y: now.y }]);
        assert.equal(await veiled(), false, "the drag ended");
        await inPage(`(await import("/theme.js")).setPrefs({ sidebarWidth: 312 }); return "null"`);
    },
);

test(
    "each tab keeps its own scroll: another tab opens where it was, and coming back finds the first",
    real,
    async () => {
        for (let count = 0; count < 30; count++) {
            await newSession(app);
        }

        // A short window: a screenful is a few rows, and the list scrolls past them.
        await fresh({ ...DESKTOP, height: 420 });
        const scrolled = (to = "") =>
            inPage<number>(
                `const list = document.querySelector(".sidebar .session-items"); ${to} return JSON.stringify(list.scrollTop)`,
            );

        await until(
            async () => (await scrolled("list.scrollTop = 600;")) === 600,
            "the list scrolled",
        );
        await selectTab("Folders");
        assert.equal(await scrolled(), 0, "Folders opens at its own top");
        await selectTab("Recent");
        assert.equal(await scrolled(), 600, "Recent comes back where it was");
    },
);

/** The labels of the open sheet's items, the sheet a long press opens. */
const sheetItems = () =>
    inPage<string[]>(`
        return JSON.stringify([...document.querySelectorAll(".sheet-host:not(.leaving) .list-item")]
            .map((each) => each.firstElementChild.textContent.trim()));
    `);

test(
    "rows draw no hover buttons at any pointer; the menu, a long press, and Shift+F10 give the actions",
    real,
    async () => {
        const buttons = () =>
            inPage<{ extra: number; rows: number }>(`
                const rows = [...document.querySelectorAll(${JSON.stringify(`${list} .session-row[data-id]`)})];

                return JSON.stringify({
                    rows: rows.length,
                    extra: document.querySelectorAll(
                        ".session-actions, .session-act, .session-ext-act, [data-part='session-read']",
                    ).length + rows.filter((each) => each.querySelectorAll("button:not(.session-fold)").length !== 1).length,
                });
            `);
        const wanted = ["Pin to the top", "Mark unread", "Archive"];

        // A mouse over the row, on the desktop.
        await fresh();
        await page.hover({ selector: row(active) });
        await until(
            () =>
                inPage<boolean>(
                    `return Boolean(document.querySelector(${JSON.stringify(row(active) + ":hover")}))`,
                ),
            "the pointer is over the row",
        );
        assert.deepEqual(
            { ...(await buttons()), rows: 0 },
            { extra: 0, rows: 0 },
            "a hovered row has its one button",
        );

        // Shift+F10 on a focused row: the menu, under the row, with every action.
        await page.evaluate(
            `document.querySelector(${JSON.stringify(`${row(active)} > .session`)}).focus()`,
        );
        await page.press("Shift+F10");
        let shown: Awaited<ReturnType<typeof menuShown>> = null;

        await until(async () => (shown = await menuShown()) !== null, "the menu from the keyboard");

        for (const label of wanted) {
            assert.ok(shown!.items.includes(label), `Shift+F10 offers ${label}: ${shown!.items}`);
        }

        // At the row's lower edge: below it, or above it when the menu does not fit under.
        const at = await inPage<{ edge: number; height: number; left: number }>(`
            const box = document.querySelector(${JSON.stringify(`${row(active)} > .session`)}).getBoundingClientRect();
            const menu = document.querySelector('[data-part="session-menu"]');

            return JSON.stringify({
                edge: Math.round(box.bottom),
                height: menu.offsetHeight,
                left: Math.round(box.left),
            });
        `);

        assert.ok(
            shown!.top === at.edge || shown!.top + at.height === at.edge,
            `at the row's lower edge: ${JSON.stringify({ ...at, top: shown!.top })}`,
        );
        assert.ok(shown!.left >= at.left, "at its left");
        await page.press("Escape");
        await settled({ sheet: null }, "closed");

        // A touch screen: the same row with no buttons, and the actions in the long press's sheet.
        await fresh(VIEWPORTS.mobile);
        assert.equal((await buttons()).extra, 0, "no buttons on a phone's rows");
        await until(
            () =>
                inPage<boolean>(
                    `return JSON.stringify(document.querySelector(${JSON.stringify(`${row(active)} > .session`)}) !== null)`,
                ),
            "the row, drawn",
        );
        // In view: a finger lands on what is at its point.
        await page.evaluate(
            `document.querySelector(${JSON.stringify(`${row(active)} > .session`)}).scrollIntoView({ block: "center" })`,
        );
        await finger(active, { ms: 1000 });
        await settled({ sheet: "session" }, "the long press's sheet");
        const items = await sheetItems();

        for (const label of wanted) {
            assert.ok(items.includes(label), `a long press offers ${label}: ${items}`);
        }

        await page.press("Escape");
        await settled({ sheet: null }, "closed");
    },
);

test(
    "a parent's count sits on the row's one line at every density, desktop and phone, and opens the family",
    real,
    async () => {
        const parent = await newSession(app);
        const lone = await newSession(app);
        const kids = 1234;

        await app.harness.commit(async (tx) => {
            const sessions = (await tx.doc(SessionsDoc)).items;
            const at = Date.now();

            sessions[String(parent)]!.title = "Parent of many";

            for (let at_ = 0; at_ < kids; at_++) {
                sessions[String(500000 + at_)] = {
                    title: `Linked ${at_}`,
                    cwd: "/linked",
                    createdAt: at,
                    updatedAt: at - 1000 - at_,
                    linkedFrom: { id: Number(parent) },
                };
            }
        }, BACKGROUND_CONTEXT);

        for (const mobile of [false, true]) {
            for (const density of ["comfortable", "compact", "tight"]) {
                await fresh(mobile ? VIEWPORTS.mobile : DESKTOP);
                await page.evaluate(
                    `(await import("/theme.js")).setPrefs({ density: ${JSON.stringify(density)} })`,
                );
                await until(
                    async () =>
                        (await inPage<string>(
                            `return JSON.stringify(document.documentElement.dataset.density ?? "")`,
                        )) === density,
                    `${density} density`,
                );
                const what = `${mobile ? "390×844" : "desktop"}, ${density}`;
                const report = await inPage<{
                    count: string;
                    label: string | null;
                    inside: boolean;
                    height: number;
                    plain: number;
                    second: boolean;
                    words: boolean;
                    hit: number;
                    wide: number;
                    ring: string;
                }>(`
                    const row = document.querySelector(${JSON.stringify(row(parent))});
                    const plain = document.querySelector(${JSON.stringify(row(lone))});
                    const button = row.querySelector(".session-fold");
                    const label = button.querySelector(".family-browse-label");
                    const line = row.querySelector(":scope > .session").getBoundingClientRect();
                    const box = label.getBoundingClientRect();

                    return JSON.stringify({
                        count: button.textContent.trim(),
                        label: button.getAttribute("aria-label"),
                        inside: box.width > 0 && box.top >= line.top && box.bottom <= line.bottom &&
                            box.right <= line.right,
                        height: row.offsetHeight,
                        plain: plain.offsetHeight,
                        second: row.querySelector(".session-title.with-context, .session-hit") !== null,
                        words: /linked/i.test(row.textContent),
                        hit: Math.min(button.offsetWidth, button.offsetHeight),
                        wide: button.offsetWidth,
                        ring: getComputedStyle(label).outlineStyle,
                    });
                `);

                assert.equal(report.count, "1,234", `${what}: the count shows`);
                assert.equal(report.label, "Expand 1234 linked sessions", what);
                assert.ok(report.inside, `${what}: the count is inside the row's own line`);
                assert.equal(report.height, report.plain, `${what}: one line, as a plain row is`);
                assert.equal(report.second, false, `${what}: no second line`);
                assert.equal(report.words, false, `${what}: no "linked" words in the row`);
                assert.ok(report.wide >= 44, `${what}: 44px wide`);

                if (mobile) {
                    // 0.35's touch floor: the count is as tall as the row's line, at least 40px ("Keep a full tap").
                    assert.ok(report.hit >= 40, `${what}: a 40px hit area for a finger`);
                }

                if (density === "tight" && !mobile) {
                    assert.equal(report.ring, "none", "no ring until it has the keyboard focus");
                }
            }
        }

        // A tap expands every child inline (0.35: no "+N more" row; the family's index has its own button).
        await fresh();
        await page.click({ selector: `${row(parent)} .session-fold` });
        await until(
            async () =>
                (await inPage<number>(
                    `return JSON.stringify(document.querySelectorAll(${JSON.stringify(`${list} [data-linked-depth="1"]`)}).length)`,
                )) === kids,
            "every child shows",
        );
        assert.equal(
            await inPage<boolean>(
                `return JSON.stringify(document.querySelector(${JSON.stringify(`${list} .family-more`)}) === null)`,
            ),
            true,
            "no more row",
        );
        await page.evaluate(`(await import("/theme.js")).setPrefs({ density: "comfortable" })`);
    },
);

test(
    "the desktop sidebar opens 312 px wide with one-line 36 px rows, also where 0.31 saved its 432, and a width dragged to still wins",
    real,
    async () => {
        const long = await newSession(app);

        await app.commands.updateSession(long, owner(app), {
            title: "A session title long enough to need two lines in the sidebar, which rows no longer take",
        });
        await openAtViewport(DESKTOP);
        await page.navigate(`${base}/`);
        // A browser that changed any setting on 0.31 saved that version's usual width, 432, with it.
        await page.evaluate(`
            localStorage.setItem("pocket.appearance", JSON.stringify({ sidebarWidth: 432 }));
            localStorage.setItem("pocket.softTiles", "1");
            localStorage.removeItem("pocket.narrowSidebar");
        `);
        await fresh();
        // Not a width anyone chose: it is dropped, and today's usual width shows (saved only on a resize).
        assert.equal(
            await inPage<boolean>(
                `return JSON.stringify("sidebarWidth" in JSON.parse(localStorage.getItem("pocket.appearance")))`,
            ),
            false,
            "0.31's usual width moves to today's",
        );
        await page.evaluate(`(await import("/theme.js")).setPrefs({ density: "comfortable" })`);
        const measure = () =>
            inPage<{ sidebar: number; rail: number; rows: number[]; lines: number }>(`
                const rows = [...document.querySelectorAll(${JSON.stringify(`${list} .session-row:not(.with-chips, .needs-you)`)})];
                const title = document.querySelector(${JSON.stringify(`${row(long)} .session-title`)});

                return JSON.stringify({
                    sidebar: Math.round(document.querySelector(".sidebar").getBoundingClientRect().width),
                    rail: Math.round(document.querySelector(".desktop-rail").getBoundingClientRect().width),
                    rows: [...new Set(rows.map((each) => Math.round(each.querySelector(":scope > .session").getBoundingClientRect().height)))],
                    lines: Math.round(title.getBoundingClientRect().height / parseFloat(getComputedStyle(title).lineHeight)),
                });
            `);
        let shown = await measure();

        // The sidebar's width eases in: wait until it is there.
        await until(async () => (shown = await measure()).sidebar === 312, "a 312 px sidebar");
        assert.deepEqual(shown, { sidebar: 312, rail: 56, rows: [36], lines: 1 });

        await page.evaluate(`(await import("/theme.js")).setPrefs({ sidebarWidth: 400 })`);
        await until(async () => (shown = await measure()).sidebar === 400, "the saved width");
        assert.deepEqual(shown.rows, [36], "rows keep one line in a wider sidebar too");
        // The move is made once: a width chosen after it stays, also 432.
        await page.evaluate(`(await import("/theme.js")).setPrefs({ sidebarWidth: 432 })`);
        await fresh();
        await until(async () => (shown = await measure()).sidebar === 432, "a chosen 432 kept");
        await page.evaluate(`(await import("/theme.js")).setPrefs({ sidebarWidth: 312 })`);
        await app.commands.updateSession(long, owner(app), { archived: true });
    },
);
