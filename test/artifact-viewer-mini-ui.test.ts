// The artifact viewer minimized, in a real Chromium: Minimize shrinks the same viewer and frame to a preview in the
// corner under the top bar, with no controls of its own and nothing in it to tap, the conversation and its message box
// free; the preview is one button (a tap, or Tab and Enter) that shows the viewer again at the same version, with the
// same frame. Close still closes it; back and Esc leave the preview alone; another session, or deleting the artifact,
// drops it; and on a phone it is small and clear of the message box. With MINI_SHOTS set to a folder, it saves pictures.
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
const SHOTS = process.env.MINI_SHOTS;
const SLOW = 30_000;

let app: App;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base = "";
let session: ConversationId;
let other: ConversationId;
let calls = 0;

/** Write a version straight into a session's artifacts, as `publish` leaves it. */
async function publish(
    into: ConversationId,
    id: string,
    title: string,
    type: ArtifactMeta["type"],
    content: string,
) {
    calls += 1;

    await app.harness.commit(async (tx) => {
        const doc = await tx.doc(ArtifactsDoc, into);
        const current = Object.hasOwn(doc.items, id) ? doc.items[id] : undefined;
        const next = (current?.versions.at(-1)?.version ?? 0) + 1;
        const record = {
            version: next,
            taskId: (7000 + calls) as unknown as TaskId,
            callId: `mini-${calls}`,
            size: Buffer.byteLength(content),
            createdAt: Date.now() - (60 - calls) * 60_000,
        };

        if (current === undefined) {
            doc.items[id] = { title, type, versions: [record] } as ArtifactMeta;
        } else {
            current.versions.push(record);
        }

        const body = await tx.doc(ArtifactBodyDoc, into, `${id}@${next}`, { content });

        body.content = content;
    }, BACKGROUND_CONTEXT);
}

/** A tall page with a link, a colored top, and words that say which version it is. */
const tallPage = (words: string) =>
    `<!doctype html><html><body style="margin:0;font:18px sans-serif">
<div style="height:220px;background:linear-gradient(135deg,#3b82f6,#a855f7);color:#fff;padding:24px"><h1>${words}</h1></div>
<p><a id="away" href="https://example.com/">A link</a></p>
${Array.from({ length: 60 }, (_, at) => `<p>Line ${at + 1} of ${words}</p>`).join("")}
</body></html>`;

const evaluate = async <T>(script: string) => JSON.parse(await page.evaluate(script)) as T;

async function waitFor(what: string, script: string) {
    await until(async () => (await evaluate<boolean>(script)) === true, what, SLOW);
}

/** A person's next tap comes after what moved has settled (`tooSoon` in `web/back.js` lets a quicker one go). */
const pause = (ms = 320) => new Promise((resolve) => setTimeout(resolve, ms));

/** A real tap in the middle of the element. */
async function tap(selector: string) {
    await pause();
    const box = await evaluate<{ x: number; y: number } | null>(`
        const box = document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect();
        return JSON.stringify(box ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : null);
    `);

    assert.ok(box, `${selector} on the page`);
    await page.click({ x: Math.round(box.x), y: Math.round(box.y) });
}

const state = () =>
    evaluate<{
        sheet: { type: string; id: string; version?: number } | null;
        mini: { sheet: { id: string; version?: number }; conversationId: number } | null;
    }>(`
        const { store } = await import("/store.js");
        return JSON.stringify({ sheet: store.state.sheet, mini: store.state.viewerMini });
    `);

/** What the viewer shows: whether it is minimized, its frame (marked, so the same one is known again), the version. */
const viewer = () =>
    evaluate<{
        minimized: boolean;
        inert: boolean;
        frames: number;
        mark: string | null;
        src: string | null;
        version: string | null;
        preview: { x: number; y: number; width: number; height: number } | null;
        controls: number;
    }>(`
        const host = document.querySelector(".viewer-host");
        const frames = document.querySelectorAll(".viewer iframe");
        const preview = document.querySelector(".viewer-mini")?.getBoundingClientRect();
        // What a tap on the preview can reach: its one button, nothing of the viewer under it.
        const controls = [...document.querySelectorAll(".viewer-host button, .viewer-host a, .viewer-host select")]
            .filter((each) => !each.closest("[inert]")).length;
        return JSON.stringify({
            minimized: Boolean(host?.classList.contains("minimized")),
            inert: Boolean(document.querySelector(".viewer")?.inert),
            frames: frames.length,
            mark: frames[0]?.dataset.mark ?? null,
            src: frames[0]?.getAttribute("src") ?? null,
            version: document.querySelector(".viewer-title .muted")?.textContent.trim() ?? null,
            preview: preview ? { x: preview.x, y: preview.y, width: preview.width, height: preview.height } : null,
            controls,
        });
    `);

async function openViewer(id: string, version?: number) {
    await evaluate(`
        const { openSheet } = await import("/store.js");
        openSheet({ type: "viewer", id: ${JSON.stringify(id)}${version === undefined ? "" : `, version: ${version}`} });
        return "null";
    `);
    await waitFor(
        "the viewer",
        `return JSON.stringify(Boolean(document.querySelector(".viewer:not(.mini) .viewer-bar[data-layout]")))`,
    );
    await evaluate(
        `document.querySelector(".viewer iframe").dataset.mark = "first"; return "null";`,
    );
}

async function minimize() {
    await tap(".viewer-minimize");
    await waitFor(
        "the preview",
        `return JSON.stringify(Boolean(document.querySelector(".viewer-host.minimized .viewer-mini")))`,
    );
}

async function restore() {
    await tap(".viewer-mini");
    await waitFor(
        "the viewer again",
        `return JSON.stringify(Boolean(document.querySelector(".viewer-host:not(.minimized) .viewer:not(.mini)")) && !document.querySelector(".viewer-mini"))`,
    );
}

/** The viewer's Back and Forward bar: which of its buttons work, or `none` when it is not there. */
const navigation = () =>
    evaluate<string>(
        `return JSON.stringify(Array.from(document.querySelectorAll(".viewer-history button"), (button) => !button.disabled).join() || "none")`,
    );

async function closeAll() {
    await evaluate(`
        const { store } = await import("/store.js");
        store.set({ sheet: null, viewerMini: null });
        return "null";
    `);
    await waitFor("no viewer", `return JSON.stringify(!document.querySelector(".viewer"))`);
}

const boxText = () =>
    evaluate<string>(
        `return JSON.stringify(document.querySelector(".composer textarea")?.value ?? "")`,
    );

async function shot(name: string) {
    if (SHOTS === undefined) {
        return;
    }

    mkdirSync(SHOTS, { recursive: true });
    await pause(450);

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
    ({ id: other } = await app.commands.createSession(owner(app), { cwd: work }));
    await publish(session, "plan", "Launch plan", "html", tallPage("Plan version 1"));
    await publish(session, "plan", "Launch plan", "html", tallPage("Plan version 2"));
    await publish(session, "scratch", "Scratch page", "html", tallPage("Scratch"));
    await publish(other, "elsewhere", "Another session's page", "html", tallPage("Elsewhere"));
    // The same id in another session: a viewer for it there is another viewer.
    await publish(other, "plan", "Their plan", "html", tallPage("Their plan"));

    server = createServer(
        createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }),
    );
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    browsers = new Browsers({
        dataDir: mkdtempSync(join(root, "viewer-mini-ui-")),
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
        return JSON.stringify(store.state.view.conversation?.id === ${session} && store.state.view.artifacts.length === 2 && Boolean(document.querySelector(".composer textarea")));`,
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
    "Minimize keeps the same viewer and frame in a corner preview, and a tap shows it again at the same version",
    real,
    async () => {
        await closeAll();
        // An older version, so showing it again at the newest would be seen.
        await openViewer("plan", 1);
        await shot("desktop-1-viewer-open");
        const open = await viewer();

        assert.equal(open.version, "html · version 1 · latest is v2");
        assert.match(open.src ?? "", /\/plan\/1$/);
        await minimize();
        await shot("desktop-2-minimized");

        const small = await viewer();

        assert.equal(small.minimized, true);
        assert.equal(small.inert, true, "the viewer under the preview takes nothing");
        assert.equal(small.frames, 1, "one frame, no second one for the preview");
        assert.equal(small.mark, "first", "the same frame");
        assert.equal(small.controls, 1, "only the preview's own button");
        assert.ok(small.preview, "a preview");
        assert.ok(small.preview.width <= 200 && small.preview.height <= 250, "it is small");
        assert.ok(small.preview.x + small.preview.width <= 1440 && small.preview.y > 0);
        assert.deepEqual((await state()).sheet, null, "no sheet open");

        // No scrim, and the message box takes the keys.
        await tap(".composer textarea");
        await page.type(undefined, "draft words", { append: true });
        assert.equal(await boxText(), "draft words");
        assert.equal(
            await evaluate<boolean>(
                `return JSON.stringify(document.activeElement?.matches(".composer textarea"))`,
            ),
            true,
        );

        // Esc leaves the preview as it is.
        await page.press("Escape");
        await pause();
        assert.equal((await viewer()).minimized, true);
        await shot("desktop-3-typing-beside-preview");

        await restore();

        const again = await viewer();

        assert.equal(again.mark, "first", "the same frame again, not a new load");
        assert.match(again.src ?? "", /\/plan\/1$/);
        assert.equal(again.version, "html · version 1 · latest is v2");
        assert.equal(again.inert, false);
        assert.equal(await boxText(), "draft words", "the draft stays");
        assert.equal(
            await evaluate<boolean>(
                `return JSON.stringify(document.activeElement?.classList.contains("viewer-minimize"))`,
            ),
            true,
            "focus on Minimize, in the viewer",
        );

        // Again and again: still the same frame and version.
        for (let round = 0; round < 3; round += 1) {
            await minimize();
            await restore();
        }

        assert.equal((await viewer()).mark, "first");
        assert.match((await viewer()).src ?? "", /\/plan\/1$/);
        assert.equal(await boxText(), "draft words");

        // Close closes it: no preview after it.
        await tap(".viewer-close");
        await waitFor("closed", `return JSON.stringify(!document.querySelector(".viewer"))`);
        assert.deepEqual(await state(), { sheet: null, mini: null });
        await evaluate(`
            const box = document.querySelector(".composer textarea");
            box.value = "";
            box.dispatchEvent(new Event("input", { bubbles: true }));
            return "null";
        `);
    },
);

test("the preview takes Tab and Enter, and a tap on it never reaches the page", real, async () => {
    await closeAll();
    await openViewer("plan");
    await minimize();
    // Over the preview, where the page has its link: the tap lands on the button, not the frame.
    const hit = await evaluate<string>(`
        const box = document.querySelector(".viewer-mini").getBoundingClientRect();
        return JSON.stringify(document.elementFromPoint(box.x + 20, box.y + 30)?.className ?? "");
    `);

    assert.equal(hit, "viewer-mini");
    await evaluate(`document.querySelector(".viewer-mini").focus(); return "null";`);
    assert.equal(
        await evaluate<boolean>(
            `return JSON.stringify(document.activeElement?.classList.contains("viewer-mini"))`,
        ),
        true,
    );
    await page.press("Enter");
    await waitFor(
        "the viewer again",
        `return JSON.stringify(Boolean(document.querySelector(".viewer:not(.mini)")) && !document.querySelector(".viewer-mini"))`,
    );
    assert.equal((await viewer()).mark, "first");
});

test(
    "opening another artifact replaces the preview; the same one shows it again",
    real,
    async () => {
        await closeAll();
        await openViewer("plan", 1);
        await minimize();
        // A link to the same artifact, from the transcript: a new opening, with a history of its own (`artifact-history.js`),
        // in place of the preview: one viewer and one frame, full screen.
        await evaluate(
            `(await import("/store.js")).openSheet({ type: "viewer", id: "plan", version: 1 }); return "null";`,
        );
        await waitFor(
            "shown",
            `return JSON.stringify(Boolean(document.querySelector(".viewer:not(.mini)")) && !document.querySelector(".viewer-mini"))`,
        );
        assert.match((await viewer()).src ?? "", /\/plan\/1$/);
        assert.equal((await viewer()).frames, 1);
        await minimize();
        await evaluate(
            `(await import("/store.js")).openSheet({ type: "viewer", id: "scratch" }); return "null";`,
        );
        await waitFor(
            "the other artifact",
            `return JSON.stringify(document.querySelector(".viewer:not(.mini) .viewer-title strong")?.textContent === "Scratch page")`,
        );

        const now = await viewer();

        assert.equal(now.frames, 1);
        assert.equal(now.minimized, false);
        assert.deepEqual((await state()).mini, null);
    },
);

test(
    "a link to a version shows that version, after another was picked in the viewer",
    real,
    async () => {
        await closeAll();
        await openViewer("plan", 1);
        // The person picks v2 in the viewer's own list, then minimizes it.
        await evaluate(`
        window.planLoads = 0;
        document.addEventListener("load", (event) => {
            if (event.target.matches?.(".viewer iframe") && /\\/plan\\/2$/.test(event.target.getAttribute("src"))) {
                window.planLoads += 1;
            }
        }, true);
        const select = document.querySelector(".viewer select");
        select.value = "2";
        select.dispatchEvent(new Event("change", { bubbles: true }));
        return "null";
    `);
        await waitFor(
            "version 2",
            `return JSON.stringify(/\\/plan\\/2$/.test(document.querySelector(".viewer iframe")?.getAttribute("src") ?? ""))`,
        );
        await evaluate(
            `document.querySelector(".viewer iframe").dataset.mark = "v2"; return "null";`,
        );
        // Read the bar once v2 has loaded, not before: its load can come before or after the page's bridge says hello,
        // and the history settles what it shows then (`loaded` in `artifact-history.js`).
        await waitFor("version 2 loaded", `return JSON.stringify(window.planLoads > 0)`);
        await evaluate(
            `await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))); return "null";`,
        );
        const before = await navigation();

        await minimize();
        // The preview's own button: still v2, the same frame.
        await restore();
        assert.match((await viewer()).src ?? "", /\/plan\/2$/);
        assert.equal((await viewer()).mark, "v2");
        // Its Back and Forward bar came back as it was: the history belongs to the sheet, which the preview kept.
        assert.equal(await navigation(), before);
        await minimize();
        // A link to v1 (a card's Open): v1, not the v2 picked before.
        await evaluate(
            `(await import("/store.js")).openSheet({ type: "viewer", id: "plan", version: 1 }); return "null";`,
        );
        await waitFor(
            "version 1",
            `return JSON.stringify(Boolean(document.querySelector(".viewer:not(.mini)")) && /\\/plan\\/1$/.test(document.querySelector(".viewer iframe")?.getAttribute("src") ?? ""))`,
        );
        assert.equal((await viewer()).version, "html · version 1 · latest is v2");
        assert.equal((await viewer()).frames, 1);
        await minimize();
        // A link with no version: the newest.
        await evaluate(
            `(await import("/store.js")).openSheet({ type: "viewer", id: "plan" }); return "null";`,
        );
        await waitFor(
            "the newest",
            `return JSON.stringify(/\\/plan\\/2$/.test(document.querySelector(".viewer iframe")?.getAttribute("src") ?? ""))`,
        );
    },
);

test("another session, or the artifact deleted, drops the preview", real, async () => {
    await closeAll();
    await openViewer("scratch");
    await minimize();
    await evaluate(`(await import("/store.js")).navigate(${other}); return "null";`);
    await waitFor(
        "the other session",
        `const { store } = await import("/store.js"); return JSON.stringify(store.state.view.conversation?.id === ${other})`,
    );
    await waitFor("no preview", `return JSON.stringify(!document.querySelector(".viewer"))`);
    assert.deepEqual(await state(), { sheet: null, mini: null });
    // Back in the first session it does not come back.
    await evaluate(`(await import("/store.js")).navigate(${session}); return "null";`);
    await waitFor(
        "the first session",
        `const { store } = await import("/store.js"); return JSON.stringify(store.state.view.conversation?.id === ${session} && store.state.view.artifacts.length === 2)`,
    );
    await pause(500);
    assert.equal(
        await evaluate<boolean>(
            `return JSON.stringify(Boolean(document.querySelector(".viewer")))`,
        ),
        false,
    );

    await openViewer("scratch");
    await minimize();
    await evaluate(`
        const { api } = await import("/store.js");
        await api("c/${session}/artifacts/scratch", undefined, { method: "DELETE" });
        return "null";
    `);
    await waitFor(
        "no preview after deleting",
        `return JSON.stringify(!document.querySelector(".viewer"))`,
    );
    assert.deepEqual(await state(), { sheet: null, mini: null });
});

test("the same artifact id in another session gets a viewer of its own", real, async () => {
    await closeAll();
    // Seen once, so the tab has its view at hand and shows it at once, with no empty step between.
    await evaluate(`(await import("/store.js")).navigate(${other}); return "null";`);
    await waitFor(
        "the other session",
        `const { store } = await import("/store.js"); return JSON.stringify(store.state.view.conversation?.id === ${other} && store.state.view.artifacts.length === 2)`,
    );
    await evaluate(`(await import("/store.js")).navigate(${session}); return "null";`);
    await waitFor(
        "the first session",
        `const { store } = await import("/store.js"); return JSON.stringify(store.state.view.conversation?.id === ${session} && store.state.view.artifacts.some((each) => each.id === "plan"))`,
    );
    await openViewer("plan");
    await evaluate(`document.querySelector(".viewer").dataset.mark = "here"; return "null";`);
    // As `pocket.openConversation(id, { artifact })` does: another session, with its viewer open.
    await evaluate(`
        const { navigate } = await import("/store.js");
        navigate(${other}, { sheet: { type: "viewer", id: "plan" } });
        return "null";
    `);
    await waitFor(
        "their plan",
        `const { store } = await import("/store.js");
        return JSON.stringify(store.state.view.conversation?.id === ${other} && document.querySelector(".viewer-title strong")?.textContent === "Their plan")`,
    );

    const there = await evaluate<{ mark: string | null; src: string | null }>(`
        return JSON.stringify({
            mark: document.querySelector(".viewer")?.dataset.mark ?? null,
            src: document.querySelector(".viewer iframe")?.getAttribute("src") ?? null,
        });
    `);

    assert.equal(there.mark, null, "a new viewer, with a bridge for this session");
    assert.match(there.src ?? "", new RegExp(`^/a/${other}/plan/`));
    await closeAll();
    await evaluate(`(await import("/store.js")).navigate(${session}); return "null";`);
    await waitFor(
        "the first session",
        `const { store } = await import("/store.js"); return JSON.stringify(store.state.view.conversation?.id === ${session} && store.state.view.artifacts.length >= 1)`,
    );
});

test(
    "on a phone the preview is small, under the top bar, and clear of the message box",
    real,
    async () => {
        await closeAll();
        await page.setViewport({ width: 390, height: 844, scale: 2, mobile: true });

        try {
            await waitFor(
                "the phone layout",
                `return JSON.stringify(document.documentElement.clientWidth === 390 && Boolean(document.querySelector(".composer textarea")))`,
            );
            await openViewer("plan");
            await shot("phone-1-viewer-open");
            await minimize();
            await shot("phone-2-minimized");

            const shape = await evaluate<{
                preview: {
                    top: number;
                    bottom: number;
                    left: number;
                    right: number;
                    width: number;
                };
                topbar: number;
                box: number;
            }>(`
            const box = (selector) => document.querySelector(selector).getBoundingClientRect();
            return JSON.stringify({
                preview: box(".viewer-mini"),
                topbar: box(".topbar").bottom,
                box: box('[data-part="composer"]').top,
            });
        `);

            assert.ok(shape.preview.width <= 130, `small on a phone (${shape.preview.width}px)`);
            assert.ok(shape.preview.top >= shape.topbar, "under the top bar");
            assert.ok(shape.preview.bottom < shape.box, "clear of the message box");
            assert.ok(shape.preview.right <= 390);
            await restore();
            assert.equal((await viewer()).mark, "first");
            await shot("phone-3-restored");
        } finally {
            await page.setViewport({ width: 1440, height: 900, scale: 1, mobile: false });
        }
    },
);
