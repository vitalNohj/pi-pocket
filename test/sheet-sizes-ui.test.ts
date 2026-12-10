// Sheet sizes (`Sheet`'s `size`, `style.css` "Sheet sizes"): every sheet is the standard size, 860 by 720 px on a
// desktop and 92% of a phone's height, or a dialog's, 440 px wide and as tall as what it holds. A sheet whose content
// needs more keeps its own wider size. Show raw (`RawSheet`) shows the whole text as Pi received it, in the standard
// sheet.
import {
    type App,
    cleanUp,
    context,
    newSession,
    openApp,
    owner,
    root,
    say,
    scriptedModel,
    until,
    work,
} from "./helpers.ts";
import type { ConversationId } from "@earendil-works/pi-durable";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { Browsers } from "../src/server/browser.ts";
import { findBrowser } from "../src/server/browser/discovery.ts";
import type { BrowserPage } from "../src/server/browser/page.ts";
import { createHandler } from "../src/server/http.ts";
import { requestFor } from "../src/server/requests.ts";
import { FINAL, fence, LABEL } from "./agent-envelopes.ts";

const real = {
    skip: findBrowser() === undefined ? "no Chromium-based browser on this machine" : false,
} as const;
const DESKTOP = { width: 1440, height: 900, scale: 1, mobile: false };
const PHONE = { width: 390, height: 844, scale: 2, mobile: true };
// A linked session's final answer of more than 200 lines, its spaces kept, as the server sends it.
// The linked session's own first answer is a linked card too: the report is the last one.
const ANSWER = [
    "Verdict: PASS for 5510f8cb. Blockers 0.",
    "",
    ...Array.from(
        { length: 240 },
        (_, index) => `- Point ${String(index + 1)}:\tPASS.    (spaces kept)`,
    ),
    "",
    "The last line of the report.",
].join("\n");

let app: App;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base = "";
let session: ConversationId;
let raw = "";

const inPage = async <T>(script: string): Promise<T> =>
    JSON.parse(await page.evaluate(script)) as T;

const see = (script: string, what: string) =>
    until(async () => (await inPage<boolean>(script)) === true, what);

type Box = { width: number; height: number; size: string | null; sideways: boolean };

/** The open sheet's box, its `data-size`, and whether anything in it runs wider than it. */
const sheetBox = () =>
    inPage<Box>(`
        const sheet = document.querySelector(".sheet");
        const box = sheet.getBoundingClientRect();
        const body = sheet.querySelector(".sheet-body");

        return JSON.stringify({
            width: Math.round(box.width),
            height: Math.round(box.height),
            size: sheet.dataset.size ?? null,
            sideways: body.scrollWidth > body.clientWidth + 1,
        });
    `);

/** Open `sheet` in the session, at `viewport`, once its `ready` part shows; its animation done. */
async function open(
    viewport: typeof DESKTOP,
    sheet: Record<string, unknown>,
    ready: string,
): Promise<Box> {
    await page.setViewport(viewport);
    await page.navigate(`${base}/s/${String(session)}`);
    await see(
        `return JSON.stringify(document.querySelector(".composer textarea") !== null)`,
        "the session",
    );
    await page.evaluate(
        `(await import("/store.js")).openSheet(${JSON.stringify(sheet)}); return "true"`,
    );
    await see(
        `return JSON.stringify(document.querySelector(${JSON.stringify(ready)}) !== null)`,
        ready,
    );
    await page.evaluate(
        `await Promise.all(document.getAnimations().map((each) => each.finished.catch(() => {}))); return "true"`,
    );

    return sheetBox();
}

before(async () => {
    if (real.skip) {
        return;
    }

    app = await openApp(scriptedModel());
    server = createServer(
        createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }),
    );
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    browsers = new Browsers({
        dataDir: mkdtempSync(join(root, "sheet-sizes-ui-")),
        load: async () => undefined,
        save: () => {},
    });
    page = await browsers.open(1);
    await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
    await see(
        `return JSON.stringify((await import("/store.js")).store.state.me?.role === "owner")`,
        "signed in",
    );

    writeFileSync(
        join(work, "NOTES.md"),
        ["# Notes", "", ...Array.from({ length: 80 }, (_, index) => `Line ${String(index)}.`)].join(
            "\n",
        ),
    );
    session = await newSession(app);
    await say(app, session, "hello");

    const started = await app.linkedSessions.start(
        session,
        { title: "Review", message: "a task" },
        "start-review",
    );

    await until(() => !app.isBusy(started.session), "the linked session's first turn");
    const address = (await app.linkedSessions.list(session))[0]!.address;
    const mine = (text: string) =>
        text.replaceAll("session-50678d19-1f94-4826-9728-1d6bc782966a", address);

    raw = `[via linked session ${address}] ${mine(FINAL)}${fence(ANSWER)}${LABEL("Completed")}`;
    const conversation = await app.conversation(session);

    await app.harness.commit(
        (tx) =>
            conversation.admit(tx, {
                type: "input",
                content: raw,
                whenBusy: "followUp",
                requestId: requestFor(owner(app).id, "raw-report"),
            } as never),
        context,
    );
    await until(() => !app.isBusy(session), "Pi's turn on the report");
});

after(async () => {
    await browsers?.closeAll({ final: true });
    server?.closeAllConnections();
    server?.close();
    await app?.close();
    cleanUp();
});

test(
    "on a desktop the file viewer is the standard sheet, 860 by 720 px; on a phone 92% of its height",
    real,
    async () => {
        const file = { type: "file", id: join(work, "NOTES.md") };

        assert.deepEqual(await open(DESKTOP, file, ".sheet .markdown h1, .sheet h1"), {
            width: 860,
            height: 720,
            size: "standard",
            sideways: false,
        });

        const phone = await open(PHONE, file, ".sheet .markdown h1, .sheet h1");

        assert.equal(phone.width, 390);
        assert.equal(phone.height, Math.round(844 * 0.92));
        assert.equal(phone.sideways, false);
    },
);

test(
    "a dialog is 440 px wide on a desktop and as tall as what it holds, on a phone too",
    real,
    async () => {
        const rename = { type: "rename" };
        const desktop = await open(DESKTOP, rename, '[data-sheet="rename"] input');

        assert.equal(desktop.width, 440);
        assert.equal(desktop.size, "dialog");
        assert.ok(
            desktop.height < 400,
            `as tall as its field and button: ${String(desktop.height)}`,
        );
        assert.equal(desktop.sideways, false);

        const phone = await open(PHONE, rename, '[data-sheet="rename"] input');

        assert.equal(phone.width, 390);
        assert.ok(phone.height < 400, `a short sheet at the bottom: ${String(phone.height)}`);
    },
);

test(
    "a sheet whose content needs more stays as wide as before: Access, Providers, Extensions",
    real,
    async () => {
        // 0.31.2's widths at 1440 px; the standard size is the least, never a cap.
        for (const [sheet, ready, width] of [
            [{ type: "access" }, '[data-sheet="access"] .pages-split', 1040],
            [{ type: "providers" }, '[data-sheet="providers"] .providers-layout', 1280],
            [{ type: "extensions" }, '[data-sheet="extensions"] .sheet-body', 1040],
        ] as const) {
            const box = await open(DESKTOP, sheet, ready);

            assert.equal(box.width, width, `${sheet.type}: ${JSON.stringify(box)}`);
            assert.equal(box.sideways, false, sheet.type);
        }
    },
);

test("Providers saves Responses as the API format of a new endpoint", real, async () => {
    await open(PHONE, { type: "providers" }, '[data-sheet="providers"] .providers-layout');
    await see(
        `const add = [...document.querySelectorAll(".provider-item button")].find((button) => button.textContent.trim() === "Add");
         if (add === undefined) return "false";
         add.click();
         return "true";`,
        "the Add endpoint button",
    );
    await see(
        `return JSON.stringify(document.querySelector("#custom-endpoint-api")?.value === "openai-completions")`,
        "the default Chat Completions format",
    );
    await page.evaluate(`
        const form = document.querySelector(".custom-endpoint-form");
        const fill = (selector, value) => {
            const input = form.querySelector(selector);
            input.value = value;
            input.dispatchEvent(new Event("input", { bubbles: true }));
        };
        fill('input[maxlength="80"]', "Format Gateway");
        fill('input[type="url"]', "http://127.0.0.1:1/v1");
        form.querySelector('input[type="checkbox"]').click();
        const format = form.querySelector("#custom-endpoint-api");
        format.value = "openai-responses";
        format.dispatchEvent(new Event("change", { bubbles: true }));
        return "true";
    `);
    await see(
        `const save = document.querySelector(".custom-endpoint-buttons .primary");
         if (save === null || save.disabled) return "false";
         save.click();
         return "true";`,
        "the endpoint Save button",
    );
    const id = "format-gateway";

    await until(
        () => app.customProviders.list().some((each) => each.id === id),
        "the saved endpoint",
    );
    assert.equal(
        app.customProviders.list().find((each) => each.id === id)?.api,
        "openai-responses",
    );
    await see(
        `const edit = [...document.querySelectorAll(".provider-item button")].find((button) => button.textContent.trim() === "Edit");
         if (edit === undefined) return "false";
         edit.click();
         return "true";`,
        "the Edit endpoint button",
    );
    await see(
        `return JSON.stringify(document.querySelector("#custom-endpoint-api")?.value === "openai-responses")`,
        "the saved Responses format",
    );
    await app.customProviders.remove(id);
});

test("renaming an endpoint keeps an API format changed after the form opened", real, async () => {
    const { id } = await app.customProviders.create({
        name: "Concurrent Gateway",
        baseUrl: "http://127.0.0.1:1/v1",
        noKey: true,
    });

    try {
        await open(PHONE, { type: "providers" }, '[data-sheet="providers"] .providers-layout');
        await see(
            `const edit = [...document.querySelectorAll(".provider-item button")].find((button) => button.textContent.trim() === "Edit");
             if (edit === undefined) return "false";
             edit.click();
             return "true";`,
            "the Edit endpoint button",
        );
        await see(
            `return JSON.stringify(document.querySelector("#custom-endpoint-api")?.value === "openai-completions")`,
            "the initial Chat Completions format",
        );
        await app.customProviders.update(id, { api: "openai-responses" });
        await page.evaluate(`
            const name = document.querySelector('.custom-endpoint-form input[maxlength="80"]');
            name.value = "Renamed Gateway";
            name.dispatchEvent(new Event("input", { bubbles: true }));
            return "true";
        `);
        await see(
            `const save = document.querySelector(".custom-endpoint-form .primary");
             if (save === null || save.disabled) return "false";
             save.click();
             return "true";`,
            "the enabled Save button",
        );

        await until(
            () =>
                app.customProviders
                    .list()
                    .some((each) => each.id === id && each.name === "Renamed Gateway"),
            "the renamed endpoint",
        );
        assert.equal(
            app.customProviders.list().find((each) => each.id === id)?.api,
            "openai-responses",
        );
    } finally {
        await app.customProviders.remove(id);
    }
});

test(
    "every sheet of the app opens with nothing wider than it, on a desktop and a phone",
    real,
    async () => {
        const sheets = [
            "appearance",
            "shortcuts",
            "artifacts",
            "keep-warm",
            "invite",
            "access",
            "rename",
            "worktree",
            "trust",
            "spend",
            "background",
            "schedules",
            "hooks",
            "memory",
            "find",
            "reset",
            "instructions",
            "compact",
        ];

        for (const viewport of [DESKTOP, PHONE]) {
            for (const type of sheets) {
                const box = await open(viewport, { type }, `[data-sheet="${type}"] .sheet-body`);

                assert.equal(box.sideways, false, `${type} at ${String(viewport.width)} px`);
                assert.ok(box.width <= viewport.width, `${type} fits the screen`);

                if (viewport === DESKTOP) {
                    assert.ok(
                        box.size === "dialog" ? box.width === 440 : box.width >= 860,
                        `${type}: ${JSON.stringify(box)}`,
                    );
                }
            }
        }
    },
);

test(
    "Show raw shows the whole report as Pi received it, every line, in the standard sheet",
    real,
    async () => {
        await page.setViewport(DESKTOP);
        await page.navigate(`${base}/s/${String(session)}`);
        await see(
            `return JSON.stringify(document.querySelector(".acard[data-kind=linked] .acard-raw") !== null)`,
            "the report's card",
        );
        await page.evaluate(
            `[...document.querySelectorAll(".acard[data-kind=linked] .acard-raw")].at(-1).click(); return "true"`,
        );
        await see(
            `return JSON.stringify(document.querySelector(".raw-text") !== null)`,
            "Show raw",
        );
        await page.evaluate(
            `await Promise.all(document.getAnimations().map((each) => each.finished.catch(() => {}))); return "true"`,
        );

        const shown = await inPage<{
            text: string;
            size: string;
            title: string;
            clamped: boolean;
            last: boolean;
        }>(`
        const box = document.querySelector(".raw-text");
        const style = getComputedStyle(box);

        box.scrollTop = box.scrollHeight;
        await new Promise((resolve) => requestAnimationFrame(resolve));
        // The last line is in the box's view once it scrolled to its end.
        const range = document.createRange();
        const text = box.firstChild;

        range.setStart(text, text.length - 1);
        range.setEnd(text, text.length);
        const end = range.getBoundingClientRect();
        const frame = box.getBoundingClientRect();

        return JSON.stringify({
            text: box.textContent,
            size: document.querySelector(".raw-size").textContent,
            title: document.querySelector(".sheet-head h2").textContent,
            clamped: style.webkitLineClamp !== "none" || style.whiteSpace !== "pre-wrap",
            last: end.bottom <= frame.bottom + 1 && end.top >= frame.top - 1,
        });
    `);

        assert.equal(shown.title, "As Pi received it");
        assert.equal(shown.text, raw, "byte for byte, marker, envelope, and tags too");
        assert.match(shown.text, /<linked-session-message>/);
        assert.match(shown.text, /The last line of the report\.\n<\/linked-session-message>/);
        assert.equal(shown.clamped, false);
        assert.equal(shown.last, true, "the last line is reached by scrolling");
        assert.equal(
            shown.size,
            `${raw.length.toLocaleString("en-US")} characters · ${String(raw.split("\n").length)} lines`,
        );

        const box = await sheetBox();

        assert.deepEqual(box, { width: 860, height: 720, size: "standard", sideways: false });
    },
);

test(
    "Show raw on a clipped message waits for its whole text, then shows that, never the clipped one",
    real,
    async () => {
        await page.setViewport(DESKTOP);
        await page.navigate(`${base}/s/${String(session)}`);
        await see(
            `return JSON.stringify(document.querySelector(".acard[data-kind=linked] .acard-raw") !== null)`,
            "the report's card",
        );
        // As the live view clips a long presented input: its text cut, and the whole one from the server, when asked.
        await page.evaluate(`
        const { actions, store } = await import("/store.js");
        const entry = [...store.state.view.entries.values()].find((each) => each.text === ${JSON.stringify(raw)});
        const whole = entry.text;

        entry.text = whole.slice(0, 400);
        entry.presentation = { entryKind: "x.test.report", label: "Report", clipped: whole.length };
        window.release = null;
        window.asked = 0;
        actions.fullEntry = () => {
            window.asked++;

            return new Promise((resolve, reject) => {
                window.release = () => resolve({ ...entry, text: whole });
                window.fail = () => reject(new Error("offline"));
            });
        };
        store.set({ sheet: { type: "message", entryId: entry.id } });

        return "true";
    `);
        await see(`return JSON.stringify(window.asked === 1)`, "the whole text asked for");

        const waiting = await inPage<{ loader: boolean; text: boolean; copy: boolean }>(`
        return JSON.stringify({
            loader: document.querySelector('[data-sheet="message"] .loader') !== null,
            text: document.querySelector(".raw-text") !== null,
            copy: [...document.querySelectorAll(".copy-minor")].some((each) => each.textContent.includes("Copy")),
        });
    `);

        assert.deepEqual(waiting, { loader: true, text: false, copy: false });
        // The first answer fails: the sheet says so, with Try again, and still shows no clipped text.
        await page.evaluate(`window.fail(); return "true"`);
        await see(
            `return JSON.stringify(document.querySelector('[data-part="raw-failed"] button') !== null)`,
            "the failure and Try again",
        );
        assert.deepEqual(
            await inPage<{ loader: boolean; text: boolean; copy: boolean }>(`
                return JSON.stringify({
                    loader: document.querySelector('[data-sheet="message"] .loader') !== null,
                    text: document.querySelector(".raw-text") !== null,
                    copy: [...document.querySelectorAll(".copy-minor")].some((each) => each.textContent.includes("Copy")),
                });
            `),
            { loader: false, text: false, copy: false },
        );
        await page.click({ selector: '[data-part="raw-failed"] button' });
        await see(`return JSON.stringify(window.asked === 2)`, "asked once more");
        await page.evaluate(`window.release(); return "true"`);
        await see(
            `return JSON.stringify(document.querySelector(".raw-text") !== null)`,
            "the whole text",
        );
        assert.equal(
            await inPage<string>(
                `return JSON.stringify(document.querySelector(".raw-text").textContent)`,
            ),
            raw,
        );
    },
);
