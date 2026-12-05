// The Artifact viewer's head in a real Chromium: the session's artifacts in a picker like Design's (variations together, a
// search, the one shown marked, Esc and the scrim, focus back on the button), another one opened at its newest version,
// Tab kept inside it (also when a live update takes the focused control away), focus back on Artifacts when it
// closes, its search in view in a long list,
// the title in the middle of the viewer on a solid card (also on a see-through window, light or dark), a long title cut
// short with its whole name kept, the phone's two rows, and the picker with Design turned off. With VIEWER_SHOTS set to
// a folder, it saves pictures of the head there.
import { type App, cleanUp, openApp, owner, root, scriptedModel, until, work } from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ConversationId, TaskId } from "@earendil-works/pi-durable";
import { Browsers } from "../src/server/browser.ts";
import { findBrowser } from "../src/server/browser/discovery.ts";
import type { BrowserPage } from "../src/server/browser/page.ts";
import { type ArtifactMeta, ArtifactBodyDoc, ArtifactsDoc } from "../src/server/docs.ts";
import { createHandler } from "../src/server/http.ts";

const chromium = findBrowser();
const real = {
    skip: chromium === undefined ? "no Chromium-based browser on this machine" : false,
} as const;
const SHOTS = process.env.VIEWER_SHOTS;
const SLOW = 30_000;
const LONG =
    "A quarterly revenue dashboard for the northern region with every product line, forecast, and note from finance";

let app: App;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base = "";
let session: ConversationId;
let calls = 0;

/** Write a version straight into the session's artifacts, as `publish` leaves it. */
async function publish(
    id: string,
    title: string,
    type: ArtifactMeta["type"],
    content: string,
    group?: string,
) {
    calls += 1;

    await app.harness.commit(async (tx) => {
        const doc = await tx.doc(ArtifactsDoc, session);
        const current = Object.hasOwn(doc.items, id) ? doc.items[id] : undefined;
        const next = (current?.versions.at(-1)?.version ?? 0) + 1;
        const record = {
            version: next,
            taskId: (8000 + calls) as unknown as TaskId,
            callId: `head-${calls}`,
            size: Buffer.byteLength(content),
            createdAt: Date.now() - (60 - calls) * 60_000,
        };

        if (current === undefined) {
            doc.items[id] = {
                title,
                type,
                versions: [record],
                ...(group === undefined ? {} : { group }),
            } as ArtifactMeta;
        } else {
            current.versions.push(record);
        }

        const body = await tx.doc(ArtifactBodyDoc, session, `${id}@${next}`, { content });

        body.content = content;
    }, BACKGROUND_CONTEXT);
}

const htmlPage = (words: string) =>
    `<!doctype html><html><body style="margin:0;font:16px sans-serif"><h1>${words}</h1></body></html>`;

const evaluate = async <T>(script: string) => JSON.parse(await page.evaluate(script)) as T;

async function waitFor<T>(what: string, script: string): Promise<T> {
    let found: T | null = null;

    await until(
        async () => {
            const value = await evaluate<T | null | false>(script);

            found = value === false ? null : value;

            return found !== null;
        },
        what,
        SLOW,
    );

    return found as T;
}

/** Wait until the viewer holds still (it scales in), so a tap lands where the box says. */
const settled = () =>
    evaluate(`
        const place = () => JSON.stringify(document.querySelector(".viewer-head")?.getBoundingClientRect());
        let held = 0;
        let last = place();
        while (held < 5) {
            await new Promise((resolve) => requestAnimationFrame(resolve));
            const now = place();
            held = now === last ? held + 1 : 0;
            last = now;
        }
        return "null";
    `);

/**
 * A real tap (a pointer press and lift in the middle of the element), not a DOM click. After the last change of layer:
 * the app lets go of a tap that lands just after something moved under it (`tooSoon` in `web/back.js`).
 */
async function tap(selector: string, text?: string) {
    await new Promise((resolve) => setTimeout(resolve, 320));
    const box = await evaluate<{ x: number; y: number } | null>(`
        const element = [...document.querySelectorAll(${JSON.stringify(selector)})].find(
            (each) => ${text === undefined ? "true" : `each.textContent.includes(${JSON.stringify(text)})`},
        );
        const box = element?.getBoundingClientRect();
        return JSON.stringify(box ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : null);
    `);

    assert.ok(box, `${selector} ${text ?? ""} on the page`);
    await page.click({ x: Math.round(box.x), y: Math.round(box.y) });
}

async function openViewer(id: string, version?: number) {
    await evaluate(`
        const { openSheet, closeSheet } = await import("/store.js");
        closeSheet();
        await new Promise((resolve) => setTimeout(resolve, 260));
        openSheet({ type: "viewer", id: ${JSON.stringify(id)}${version === undefined ? "" : `, version: ${version}`} });
        return "null";
    `);
    await waitFor(
        "the viewer",
        `return JSON.stringify(Boolean(document.querySelector(".viewer-bar[data-layout]")))`,
    );
    await settled();
}

/** Open the picker with a tap, and wait until it has finished coming in (a bottom sheet rises). */
async function openPicker() {
    await tap(".viewer-picker");
    await waitFor(
        "the picker",
        `return JSON.stringify(Boolean(document.querySelector(".viewer-pick .viewer-pick-list")))`,
    );
    await evaluate(
        `await Promise.all(document.querySelector(".viewer-pick").getAnimations().map((each) => each.finished)); return "null";`,
    );
}

const frameSrc = () =>
    evaluate<string>(
        `return JSON.stringify(document.querySelector(".viewer iframe")?.getAttribute("src") ?? "")`,
    );

/** Where the title's card is, against the viewer's middle; and the layout the head chose. */
const head = () =>
    evaluate<{
        layout: string;
        offset: number;
        titleTop: number;
        closeTop: number;
        tools: { left: number; right: number; top: number }[];
        width: number;
        cut: boolean;
        name: string;
        tip: string;
        frame: string;
    }>(`
        const viewer = document.querySelector(".viewer").getBoundingClientRect();
        const card = document.querySelector(".viewer-title");
        const title = card.getBoundingClientRect();
        const strong = card.querySelector("strong");
        return JSON.stringify({
            layout: document.querySelector(".viewer-bar").dataset.layout,
            offset: Math.abs(title.left + title.width / 2 - (viewer.left + viewer.width / 2)),
            titleTop: title.top,
            closeTop: document.querySelector(".viewer-close").getBoundingClientRect().top,
            tools: [...document.querySelectorAll(".viewer-picker, .viewer-tools > *, .viewer-close")].map((each) => {
                const box = each.getBoundingClientRect();
                return { left: box.left, right: box.right, top: box.top + box.height / 2 };
            }),
            width: viewer.width,
            cut: strong.scrollWidth > strong.clientWidth,
            name: strong.textContent,
            tip: card.getAttribute("title"),
            frame: document.querySelector(".viewer iframe")?.getAttribute("title") ?? "",
        });
    `);

/** The alpha of an element's background color, 0 to 1. */
const alpha = (selector: string) =>
    evaluate<number>(`
        const color = getComputedStyle(document.querySelector(${JSON.stringify(selector)})).backgroundColor;
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 1;
        const paint = canvas.getContext("2d");
        paint.fillStyle = color;
        paint.fillRect(0, 0, 1, 1);
        return JSON.stringify(paint.getImageData(0, 0, 1, 1).data[3] / 255);
    `);

async function shot(name: string) {
    if (SHOTS === undefined) {
        return;
    }

    mkdirSync(SHOTS, { recursive: true });

    const taken = await page.screenshot({ format: "png" });

    writeFileSync(
        join(SHOTS, `${name}.png`),
        taken.file?.bytes ?? Buffer.from(taken.data, "base64"),
    );
}

before(async () => {
    if (chromium === undefined) {
        return;
    }

    app = await openApp(scriptedModel());
    app.config.lastModel ??= { provider: "faux", modelId: "faux-1", thinkingLevel: "off" };
    ({ id: session } = await app.commands.createSession(owner(app), { cwd: work }));
    // Eight the viewer shows, so the picker has its search: three versions of one, two of another, a group of three.
    await publish("pricing", "Pricing table", "html", htmlPage("Pricing"));
    await publish("landing", "Coffee landing page", "html", htmlPage("Fresh coffee v1"));
    await publish("landing", "Coffee landing page", "html", htmlPage("Fresh coffee v2"));
    await publish("landing", "Coffee landing page", "html", htmlPage("Fresh coffee v3"));

    for (const letter of ["a", "b", "c"]) {
        await publish(
            `hero-${letter}`,
            `Hero ${letter.toUpperCase()}`,
            "html",
            htmlPage(letter),
            "hero",
        );
    }

    await publish("notes", "Release notes", "markdown", "# Notes\n\nFirst.");
    await publish("notes", "Release notes", "markdown", "# Notes\n\nSecond.");
    await publish(
        "badge",
        "Badge",
        "svg",
        `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><circle cx="20" cy="20" r="18" fill="teal"/></svg>`,
    );
    await publish("dashboard", LONG, "html", htmlPage("Dashboard"));

    server = createServer(
        createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }),
    );
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    browsers = new Browsers({
        dataDir: mkdtempSync(join(root, "viewer-head-ui-")),
        load: async () => undefined,
        save: () => {},
    });
    page = await browsers.open(1);
    await page.setViewport({ width: 1440, height: 900, scale: 1, mobile: false });
    await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
    await page.navigate(`${base}/s/${session}`);
    await waitFor(
        "the session",
        `const { store } = await import("/store.js");
        return JSON.stringify(store.state.view.conversation?.id === ${session} && store.state.view.artifacts.length === 8);`,
    );
});

after(async () => {
    await browsers?.closeAll({ final: true });
    server?.closeAllConnections();
    server?.close();
    await app?.close();
    cleanUp();
});

test(
    "on a wide screen the head is one row: the picker, the title in the middle on a card, the buttons",
    real,
    async () => {
        await openViewer("landing", 2);

        const shape = await head();

        assert.equal(shape.layout, "row");
        assert.ok(shape.offset <= 1.5, `the title is centered (off by ${shape.offset}px)`);
        const middles = shape.tools.map((each) => each.top);

        assert.ok(
            Math.max(...middles) - Math.min(...middles) < 4,
            `one row: ${middles.join(", ")}`,
        );
        assert.equal(await alpha(".viewer-title"), 1);
        // Every button the viewer had is still there.
        const labels = await evaluate<string[]>(
            `return JSON.stringify([...document.querySelectorAll(".viewer-head button, .viewer-head a, .viewer-head select")].map((each) => each.getAttribute("aria-label") ?? each.textContent.trim()))`,
        );

        for (const name of [
            "Version",
            "Reload",
            "Open in Design",
            "Share",
            "Open tab",
            "Delete this artifact",
            "Close",
        ]) {
            assert.ok(
                labels.some((each) => each.includes(name)),
                `${name} in ${labels.join(", ")}`,
            );
        }

        assert.match(
            await evaluate<string>(
                `return JSON.stringify(document.querySelector(".viewer-title").textContent)`,
            ),
            /version 2.*latest is v3/s,
        );
        await shot("wide-dark");
    },
);

test(
    "the picker lists the session's artifacts like Design's and opens another at its newest version",
    real,
    async () => {
        await openViewer("landing", 1);
        assert.match(await frameSrc(), /\/landing\/1$/);
        await openPicker();
        await shot("wide-picker");

        const listed = await evaluate<{
            rows: string[];
            current: string | null;
            expanded: string | null;
        }>(`
        return JSON.stringify({
            rows: [...document.querySelectorAll(".viewer-pick-list > li")].map((each) =>
                each.classList.contains("viewer-pick-head") ? "# " + each.textContent.trim() : each.querySelector("strong").textContent),
            current: document.querySelector('.viewer-pick-item[aria-current="true"] strong')?.textContent ?? null,
            expanded: document.querySelector(".viewer-picker").getAttribute("aria-expanded"),
        });
    `);

        // Newest first, the group under its name where its newest member comes; no design system, nothing that is not an artifact.
        assert.deepEqual(listed.rows, [
            LONG,
            "Badge",
            "Release notes",
            "# hero",
            "Hero C",
            "Hero B",
            "Hero A",
            "Coffee landing page",
            "Pricing table",
        ]);
        assert.equal(listed.current, "Coffee landing page");
        assert.equal(listed.expanded, "true");
        // Above seven, a search; a keyboard types there first.
        assert.equal(
            await evaluate<boolean>(
                `return JSON.stringify(document.activeElement?.classList.contains("viewer-pick-search"))`,
            ),
            true,
        );
        await page.type(undefined, "notes");
        await waitFor(
            "one match",
            `return JSON.stringify(document.querySelectorAll(".viewer-pick-item").length === 1 || false)`,
        );
        // Down goes to the row, Enter opens it.
        await page.press("ArrowDown");
        assert.equal(
            await evaluate<string>(
                `return JSON.stringify(document.activeElement?.querySelector("strong")?.textContent ?? "")`,
            ),
            "Release notes",
        );
        await page.press("Enter");
        await waitFor(
            "Release notes open",
            `return JSON.stringify(document.querySelector(".viewer-title strong")?.textContent === "Release notes" && !document.querySelector(".viewer-pick"))`,
        );
        // Its newest version (2), not the version the other one showed (1).
        assert.match(await frameSrc(), /\/notes\/2\?/);
        assert.equal(
            await evaluate<string>(
                `const { store } = await import("/store.js"); return JSON.stringify(store.state.sheet.version ?? "latest")`,
            ),
            "latest",
        );
        // Focus is back on the picker's button, in the viewer now shown.
        assert.equal(
            await evaluate<boolean>(
                `return JSON.stringify(document.activeElement?.classList.contains("viewer-picker"))`,
            ),
            true,
        );

        // A tap on a row opens that one, at its newest: back to the landing page, at 3.
        await openPicker();
        await tap(".viewer-pick-item", "Coffee landing page");
        await waitFor(
            "the landing page",
            `return JSON.stringify(document.querySelector(".viewer-title strong")?.textContent === "Coffee landing page")`,
        );
        assert.match(await frameSrc(), /\/landing\/3$/);

        // Esc closes the picker, not the viewer, and focus goes back to its button.
        await openPicker();
        await page.press("Escape");
        await waitFor(
            "the picker closed",
            `return JSON.stringify(!document.querySelector(".viewer-pick"))`,
        );
        assert.equal(
            await evaluate<boolean>(
                `return JSON.stringify(Boolean(document.querySelector(".viewer")))`,
            ),
            true,
        );
        assert.equal(
            await evaluate<boolean>(
                `return JSON.stringify(document.activeElement?.classList.contains("viewer-picker"))`,
            ),
            true,
        );
        // The scrim closes it too.
        await openPicker();
        await page.click({ x: 1300, y: 800 });
        await waitFor(
            "the picker closed",
            `return JSON.stringify(!document.querySelector(".viewer-pick"))`,
        );
        assert.equal(
            await evaluate<boolean>(
                `return JSON.stringify(Boolean(document.querySelector(".viewer")))`,
            ),
            true,
        );
    },
);

test("a long title is cut short in the middle, with its whole name kept", real, async () => {
    await page.setViewport({ width: 1024, height: 768, scale: 1, mobile: false });
    await openViewer("dashboard");

    const shape = await head();

    assert.ok(shape.offset <= 1.5, `the title is centered (off by ${shape.offset}px)`);
    assert.equal(shape.cut, true);
    assert.equal(shape.name, LONG);
    assert.equal(shape.tip, LONG);
    assert.equal(shape.frame, LONG);
    await shot("long-title");
    await page.setViewport({ width: 1440, height: 900, scale: 1, mobile: false });
});

test("on a see-through window, light or dark, the title keeps a solid card", real, async () => {
    // What the desktop app's See-through does (`tintRules` in its window script): the grounds let the desktop through.
    const tint = (on: boolean) =>
        evaluate(`
            window.__tint ??= new CSSStyleSheet();
            window.__tint.replaceSync(\`
                :root { --pocket-glass-bg: var(--bg); }
                html { background: transparent; }
                body { background: transparent; --bg: color-mix(in srgb, var(--pocket-glass-bg) 55%, transparent); }
                .layout { background-color: transparent; }\`);
            document.adoptedStyleSheets = ${on} ? [...document.adoptedStyleSheets.filter((each) => each !== window.__tint), window.__tint] : document.adoptedStyleSheets.filter((each) => each !== window.__tint);
            return "null";
        `);
    const theme = (id: string) =>
        evaluate(
            `(await import("/theme.js")).setPrefs({ theme: ${JSON.stringify(id)} }); return "null";`,
        );

    await openViewer("landing");

    for (const colors of ["pocket-neutral-light", "pocket-neutral"]) {
        await theme(colors);
        await tint(true);
        await settled();
        assert.ok((await alpha(".viewer")) < 1, `${colors}: the viewer's ground is see-through`);
        assert.equal(await alpha(".viewer-title"), 1, `${colors}: the title's card is solid`);
        assert.equal(await alpha(".viewer-picker"), 1, `${colors}: the picker is solid`);
        await shot(`see-through-${colors}`);
        await tint(false);
    }
});

test(
    "on a phone the buttons take a second row, and the picker is a bottom sheet a tap closes",
    real,
    async () => {
        await page.setViewport({ width: 390, height: 844, scale: 2, mobile: true });
        await waitFor("a phone's width", `return JSON.stringify(innerWidth === 390)`);
        await openViewer("landing", 2);

        const shape = await head();

        assert.equal(shape.layout, "stack");
        assert.ok(shape.offset <= 1.5, `the title is centered (off by ${shape.offset}px)`);
        assert.ok(Math.abs(shape.titleTop - shape.closeTop) < 12, "the title is beside Close");

        for (const each of shape.tools) {
            assert.ok(
                each.left >= 0 && each.right <= 390,
                `a button inside the screen: ${JSON.stringify(each)}`,
            );
        }

        // Two rows (a select and a button differ by a few pixels in height): the picker and Close above, the rest below.
        assert.deepEqual(
            [...new Set(shape.tools.map((each) => (each.top < 45 ? "first" : "second")))].sort(),
            ["first", "second"],
        );
        // Each icon-only button keeps its name.
        assert.deepEqual(
            await evaluate<string[]>(
                `return JSON.stringify([...document.querySelectorAll(".viewer-tool")].map((each) => each.textContent.trim()))`,
            ),
            ["Open in Design", "Share", "Open tab"],
        );
        await shot("phone");

        await tap(".viewer-picker");
        await waitFor(
            "the picker as a bottom sheet",
            `return JSON.stringify(document.querySelector(".viewer-pick")?.dataset.sheet === "true")`,
        );
        await settled();
        await shot("phone-picker");
        // On a touch screen, no keyboard pops up: the artifact shown has focus, not the search.
        assert.equal(
            await evaluate<boolean>(
                `return JSON.stringify(document.activeElement?.getAttribute("aria-current") === "true")`,
            ),
            true,
        );
        await page.click({ x: 195, y: 40 });
        await waitFor(
            "the picker closed",
            `return JSON.stringify(!document.querySelector(".viewer-pick"))`,
        );
        await openPicker();
        await tap(".viewer-pick-item", "Badge");
        await waitFor(
            "the badge",
            `return JSON.stringify(document.querySelector(".viewer-title strong")?.textContent === "Badge")`,
        );
        assert.match(await frameSrc(), /\/badge\/1$/);
        await page.setViewport({ width: 1440, height: 900, scale: 1, mobile: false });
    },
);

test("Tab and Shift+Tab stay inside the open picker, also with no rows", real, async () => {
    await openViewer("landing");
    await openPicker();

    const inside = () =>
        evaluate<{ inside: boolean; what: string }>(`
            const active = document.activeElement;
            return JSON.stringify({
                inside: Boolean(active?.closest(".viewer-pick")),
                what: active?.querySelector?.("strong")?.textContent ?? active?.className ?? "",
            });
        `);
    const stops = await evaluate<number>(
        `return JSON.stringify(document.querySelectorAll(".viewer-pick .viewer-pick-search, .viewer-pick .viewer-pick-item").length)`,
    );

    // Round the whole card and past its end: from the last row, Tab comes back to the search.
    for (let step = 0; step < stops + 2; step += 1) {
        await page.press("Tab");

        const now = await inside();

        assert.ok(now.inside, `Tab ${step + 1} left the picker for ${now.what}`);
    }

    // Shift+Tab from the search goes to the last row, not to the head's buttons.
    await evaluate(`document.querySelector(".viewer-pick-search").focus(); return "null";`);
    await page.press("Shift+Tab");
    assert.deepEqual(await inside(), { inside: true, what: "Pricing table" });

    // A search with no match leaves only the search field: Tab stays in the card.
    await evaluate(`document.querySelector(".viewer-pick-search").focus(); return "null";`);
    await page.type(undefined, "zzz");
    await waitFor(
        "no rows",
        `return JSON.stringify(document.querySelectorAll(".viewer-pick-item").length === 0 || false)`,
    );
    await page.press("Tab");
    assert.equal((await inside()).inside, true);
    await page.press("Shift+Tab");
    assert.equal((await inside()).inside, true);
    await page.press("Escape");
    await waitFor(
        "the picker closed",
        `return JSON.stringify(!document.querySelector(".viewer-pick"))`,
    );
});

test(
    "dismissing the picker gives focus to Artifacts, even when the click did not focus it",
    real,
    async () => {
        await openViewer("landing");
        // As in Safari: a click that leaves focus where it was (a DOM click moves no focus), here on Reload.
        await evaluate(`
        document.querySelector('.viewer-tools [aria-label="Reload"]').focus();
        document.querySelector(".viewer-picker").click();
        return "null";
    `);
        await waitFor(
            "the picker",
            `return JSON.stringify(Boolean(document.querySelector(".viewer-pick .viewer-pick-list")))`,
        );
        await page.press("Escape");
        await waitFor(
            "the picker closed",
            `return JSON.stringify(!document.querySelector(".viewer-pick"))`,
        );
        assert.equal(
            await evaluate<boolean>(
                `return JSON.stringify(document.activeElement?.classList.contains("viewer-picker"))`,
            ),
            true,
        );
    },
);

test(
    "a long list opens with its focused search field in view, the artifact shown far down it",
    real,
    async () => {
        await page.setViewport({ width: 1024, height: 480, scale: 1, mobile: false });
        // The oldest artifact: the last row of a list taller than the card.
        await openViewer("pricing");
        await openPicker();

        const view = await evaluate<{
            focused: boolean;
            scrolls: boolean;
            top: number;
            searchTop: number;
            cardTop: number;
        }>(`
        const card = document.querySelector(".viewer-pick");
        const search = document.querySelector(".viewer-pick-search");
        return JSON.stringify({
            focused: document.activeElement === search,
            scrolls: card.scrollHeight > card.clientHeight,
            top: card.scrollTop,
            searchTop: search.getBoundingClientRect().top,
            cardTop: card.getBoundingClientRect().top,
        });
    `);

        assert.equal(view.scrolls, true, "the list is taller than the card");
        assert.equal(view.focused, true);
        assert.equal(view.top, 0);
        assert.ok(view.searchTop >= view.cardTop, "the search field is in view");
        await page.press("Escape");
        await waitFor(
            "the picker closed",
            `return JSON.stringify(!document.querySelector(".viewer-pick"))`,
        );
        await page.setViewport({ width: 1440, height: 900, scale: 1, mobile: false });
    },
);

test("with Design turned off, the picker still opens ordinary artifacts", real, async () => {
    await app.setExtensionEnabled(owner(app), "design.ts", false);
    await page.reload();
    await waitFor(
        "the session",
        `const { store } = await import("/store.js");
        return JSON.stringify(store.state.view.conversation?.id === ${session} && store.state.view.artifacts.length === 8);`,
    );
    await openViewer("notes");
    assert.equal(
        await evaluate<boolean>(
            `return JSON.stringify([...document.querySelectorAll(".viewer-head button")].some((each) => each.textContent.includes("Open in Design")))`,
        ),
        false,
    );
    await openPicker();
    await tap(".viewer-pick-item", "Hero B");
    await waitFor(
        "Hero B",
        `return JSON.stringify(document.querySelector(".viewer-title strong")?.textContent === "Hero B")`,
    );
    assert.match(await frameSrc(), /\/hero-b\/1$/);
});

test(
    "a live update that removes the focused control puts focus back in the picker, and leaves a surviving one alone",
    real,
    async () => {
        await page.setViewport({ width: 1440, height: 900, scale: 1, mobile: false });
        await publish("extra", "Extra page", "html", htmlPage("Extra"));

        const count = (n: number) =>
            waitFor(
                `${n} artifacts`,
                `const { store } = await import("/store.js"); return JSON.stringify(store.state.view.artifacts.length === ${n})`,
            );
        const remove = (id: string) =>
            evaluate(`
                const { api } = await import("/store.js");
                await api("c/${session}/artifacts/${id}", undefined, { method: "DELETE" });
                return "null";
            `);
        const active = () =>
            evaluate<{ inside: boolean; what: string }>(`
                const element = document.activeElement;
                return JSON.stringify({
                    inside: Boolean(element?.closest(".viewer-pick")),
                    what: element?.closest(".viewer-pick")
                        ? (element.querySelector("strong")?.textContent ?? element.className)
                        : (element?.className || element?.tagName || "nothing"),
                });
            `);

        await count(9);
        await openViewer("notes");
        await openPicker();

        // A row that survives the update keeps the focus.
        await evaluate(`
            [...document.querySelectorAll(".viewer-pick-item")].find((each) => each.textContent.includes("Release notes")).focus();
            return "null";
        `);
        await remove("extra");
        await count(8);
        await waitFor(
            "the list without it",
            `return JSON.stringify(![...document.querySelectorAll(".viewer-pick-item")].some((each) => each.textContent.includes("Extra page")))`,
        );
        assert.deepEqual(await active(), { inside: true, what: "Release notes" });

        // The search, focused, goes as the count drops below eight: focus comes back into the card, not to the page.
        await evaluate(`document.querySelector(".viewer-pick-search").focus(); return "null";`);
        await remove("dashboard");
        await count(7);
        await waitFor(
            "the search gone",
            `return JSON.stringify(!document.querySelector(".viewer-pick-search"))`,
        );
        const after = await active();

        assert.equal(after.inside, true, `focus on ${after.what}`);

        const rows = await evaluate<number>(
            `return JSON.stringify(document.querySelectorAll(".viewer-pick-item").length)`,
        );

        assert.equal(rows, 7);

        for (let step = 0; step < rows + 1; step += 1) {
            await page.press("Tab");

            const now = await active();

            assert.ok(now.inside, `Tab ${step + 1} left the picker for ${now.what}`);
        }

        for (let step = 0; step < rows + 1; step += 1) {
            await page.press("Shift+Tab");

            const now = await active();

            assert.ok(now.inside, `Shift+Tab ${step + 1} left the picker for ${now.what}`);
        }

        // Esc still closes it, and focus goes back to Artifacts.
        await page.press("Escape");
        await waitFor(
            "the picker closed",
            `return JSON.stringify(!document.querySelector(".viewer-pick"))`,
        );
        assert.equal(
            await evaluate<boolean>(
                `return JSON.stringify(document.activeElement?.classList.contains("viewer-picker"))`,
            ),
            true,
        );
    },
);

test(
    "in a short, scrolled picker, the row that takes focus from a removed search scrolls into the card",
    real,
    async () => {
        await page.setViewport({ width: 1024, height: 420, scale: 1, mobile: false });

        // Whatever the earlier tests left: this one needs nine, eight, and then seven, where the search goes. It takes out
        // what is more than seven, oldest first, and fills up to seven with pages of its own.
        const present = await evaluate<string[]>(
            `const { store } = await import("/store.js"); return JSON.stringify([...store.state.view.artifacts].sort((a, b) => a.versions.at(-1).createdAt - b.versions.at(-1).createdAt).map((each) => each.id))`,
        );

        for (const id of present
            .filter((each) => each !== "notes")
            .slice(0, Math.max(0, present.length - 7))) {
            await evaluate(`
                const { api } = await import("/store.js");
                await api("c/${session}/artifacts/${id}", undefined, { method: "DELETE" });
                return "null";
            `);
        }

        for (let index = present.length; index < 7; index += 1) {
            await publish(`fill-${index}`, `Filler ${index}`, "html", htmlPage(`Filler ${index}`));
        }

        await publish("short-a", "Short A", "html", htmlPage("A"));
        await publish("short-b", "Short B", "html", htmlPage("B"));

        const count = (n: number) =>
            waitFor(
                `${n} artifacts`,
                `const { store } = await import("/store.js"); return JSON.stringify(store.state.view.artifacts.length === ${n})`,
            );
        const remove = (id: string) =>
            evaluate(`
                const { api } = await import("/store.js");
                await api("c/${session}/artifacts/${id}", undefined, { method: "DELETE" });
                return "null";
            `);
        const state = () =>
            evaluate<{
                active: string;
                inside: boolean;
                visible: boolean;
                scrollTop: number;
                page: number;
                viewer: number;
            }>(`
                const card = document.querySelector(".viewer-pick");
                const element = document.activeElement;
                const box = card.getBoundingClientRect();
                const at = element.getBoundingClientRect();
                return JSON.stringify({
                    active: element.closest(".viewer-pick") ? (element.querySelector("strong")?.textContent ?? element.className) : element.tagName,
                    inside: Boolean(element.closest(".viewer-pick")),
                    visible: at.top >= box.top - 0.5 && at.bottom <= box.bottom + 0.5,
                    scrollTop: card.scrollTop,
                    page: document.scrollingElement.scrollTop,
                    viewer: document.querySelector(".viewer").scrollTop,
                });
            `);

        await count(9);
        await openViewer("notes");
        await openPicker();
        assert.ok(
            await evaluate<boolean>(
                `const card = document.querySelector(".viewer-pick"); return JSON.stringify(card.scrollHeight > card.clientHeight * 1.5)`,
            ),
            "the picker is short and scrolls",
        );

        // A focused row that survives an update keeps its focus and the card's scroll.
        await evaluate(`
            const card = document.querySelector(".viewer-pick");
            [...card.querySelectorAll(".viewer-pick-item")].find((each) => each.textContent.includes("Release notes")).focus();
            card.scrollTop = 40;
            return "null";
        `);
        await remove("short-a");
        await count(8);
        await waitFor(
            "the list without it",
            `return JSON.stringify(![...document.querySelectorAll(".viewer-pick-item")].some((each) => each.textContent.includes("Short A")))`,
        );

        const kept = await state();

        assert.equal(kept.active, "Release notes");
        assert.equal(kept.scrollTop, 40);

        // The search has focus while the card is scrolled to its end, away from the rows at its top.
        await evaluate(`
            const card = document.querySelector(".viewer-pick");
            card.querySelector(".viewer-pick-search").focus({ preventScroll: true });
            card.scrollTop = card.scrollHeight;
            return "null";
        `);
        await remove("short-b");
        await count(7);
        await waitFor(
            "the search gone",
            `return JSON.stringify(!document.querySelector(".viewer-pick-search"))`,
        );

        const after = await state();

        assert.equal(after.inside, true, `focus on ${after.active}`);
        assert.equal(after.visible, true, `${after.active} shows in the card`);
        assert.equal(after.page, 0);
        assert.equal(after.viewer, 0);
        await page.press("Escape");
        await waitFor(
            "the picker closed",
            `return JSON.stringify(!document.querySelector(".viewer-pick"))`,
        );
        await page.setViewport({ width: 1440, height: 900, scale: 1, mobile: false });
    },
);
