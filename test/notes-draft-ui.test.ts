// The Notes tab keeps an unsaved edit and its first revision through a closed panel and a reload.
import {
    type App,
    addPerson,
    cleanUp,
    loopback,
    newSession,
    openApp,
    owner,
    root,
    scriptedModel,
    until,
} from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { ConversationId } from "@earendil-works/pi-durable";
import { Browsers } from "../src/server/browser.ts";
import { findBrowser } from "../src/server/browser/discovery.ts";
import type { BrowserPage } from "../src/server/browser/page.ts";
import { createHandler } from "../src/server/http.ts";

const chromium = findBrowser();
const real = {
    skip: chromium === undefined ? "no Chromium-based browser on this machine" : false,
};
let app: App;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base = "";

const inPage = async <T>(script: string): Promise<T> =>
    JSON.parse(await page.evaluate(script)) as T;
const sees = (expression: string) =>
    until(
        () => inPage<boolean>(`return JSON.stringify(${expression})`).catch(() => false),
        expression,
        20_000,
    );
const store = `(await import("/store.js"))`;
const box = `document.querySelector("textarea.notes")`;
const notes = () =>
    inPage<[string, boolean]>(`return JSON.stringify([
        ${box}.value,
        document.body.textContent.includes("Use theirs"),
    ])`);
const press = (label: string) =>
    page.evaluate(`[...document.querySelectorAll(".people-content button")]
        .find((button) => button.textContent.trim() === ${JSON.stringify(label)}).click()`);

async function openNotes(id: ConversationId, reload = false): Promise<void> {
    if (reload) {
        await page.navigate(`${base}/s/${id}`);
    } else {
        await page.evaluate(`${store}.navigate(${Number(id)})`);
    }

    await sees(`document.readyState === "complete" && ${store}.store.state.notes !== null`);
    await page.evaluate(`${store}.openSheet({ type: "chat", tab: "notes" })`);
    await sees(`${box} !== null`);
}

async function edit(text: string): Promise<void> {
    await page.evaluate(`${box}.value = ${JSON.stringify(text)};
        ${box}.dispatchEvent(new Event("input", { bubbles: true }))`);
    await sees(`document.body.textContent.includes("unsaved changes")`);
}

before(async () => {
    if (chromium === undefined) {
        return;
    }

    app = await openApp(scriptedModel());
    server = createServer(
        createHandler({ app, listen: { host: loopback, port: 0 }, restart: () => {} }),
    );
    // A listen that fails ends the hook, rather than leave it waiting.
    await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, loopback, resolve);
    });
    base = `http://${loopback}:${(server.address() as { port: number }).port}`;
    browsers = new Browsers({
        dataDir: mkdtempSync(join(root, "notes-draft-browser-")),
        load: async () => undefined,
        save: () => {},
    });
    page = await browsers.open(1);
    await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
    await sees(`document.readyState === "complete" && ${store}.store.state.me?.id !== undefined`);
});

after(async () => {
    await browsers?.closeAll({ final: true });
    server?.closeAllConnections();
    server?.close();
    await app?.close();
    cleanUp();
});

test(
    "who steers pins and writes the notes; a viewer reads them, with no Pin and no Save",
    real,
    async () => {
        const id = await newSession(app);
        const viewer = await addPerson(app, "Notes viewer", "viewer");
        const message = await app.collab.postChat(id, owner(app), {
            text: "A line to pin",
            requestId: "notes-ui-pin",
        });

        await app.commands.shareSession(id, owner(app), [viewer.user.id]);
        await app.collab.saveNotes(id, owner(app), "The plan", 0);

        const looks = (on: BrowserPage) =>
            on.evaluate(`return JSON.stringify({
            readOnly: document.querySelector("textarea.notes").readOnly,
            save: [...document.querySelectorAll(".people-content button")].some((b) => b.textContent.trim() === "Save"),
        })`);

        const pins = async (on: BrowserPage) => {
            await on.evaluate(`(await import("/store.js")).openSheet({ type: "chat" })`);
            await until(
                async () =>
                    JSON.parse(
                        await on.evaluate(
                            `return JSON.stringify(document.body.textContent.includes(${JSON.stringify(message.text)}))`,
                        ),
                    ) as boolean,
                "the chat line",
                20_000,
            );
            // A line's actions show once it is tapped.
            await on.evaluate(
                `document.querySelector('[data-chat="${message.id}"] .chat-text').click()`,
            );
            await until(
                async () =>
                    JSON.parse(
                        await on.evaluate(
                            `return JSON.stringify(document.querySelector('[data-chat="${message.id}"] .chat-actions') !== null)`,
                        ),
                    ) as boolean,
                "the line's actions",
                20_000,
            );

            return JSON.parse(
                await on.evaluate(
                    `return JSON.stringify([...document.querySelectorAll(".chat-actions button")].some((b) => b.textContent.trim() === "Pin"))`,
                ),
            ) as boolean;
        };

        // Allowed: the owner can write the notes and pin the line.
        await openNotes(id);
        assert.deepEqual(JSON.parse(await looks(page)), { readOnly: false, save: true });
        assert.equal(await pins(page), true);
        await page.evaluate(`${store}.closeSheet()`);

        // Refused: the viewer reads the notes, and has neither Save nor Pin.
        const theirs = new Browsers({
            dataDir: mkdtempSync(join(root, "notes-viewer-browser-")),
            load: async () => undefined,
            save: () => {},
        });

        try {
            const seen = await theirs.open(1);

            await seen.navigate(`${base}/login?token=${encodeURIComponent(viewer.token)}`);
            await seen.navigate(`${base}/s/${id}`);
            await until(
                async () =>
                    JSON.parse(
                        await seen.evaluate(
                            `const { store } = await import("/store.js"); return JSON.stringify(store.state.view.conversation?.id === ${Number(id)} && store.state.notes !== null)`,
                        ),
                    ) as boolean,
                "the viewer's session",
                20_000,
            );
            await seen.evaluate(`${store}.openSheet({ type: "chat", tab: "notes" })`);
            await until(
                async () =>
                    JSON.parse(
                        await seen.evaluate(`return JSON.stringify(${box}?.value === "The plan")`),
                    ) as boolean,
                "the viewer's notes",
                20_000,
            );
            assert.deepEqual(JSON.parse(await looks(seen)), { readOnly: true, save: false });
            assert.equal(await pins(seen), false);
        } finally {
            await theirs.closeAll({ final: true });
        }
    },
);

test("an unsaved notes edit outlives the panel and a reload, then asks first", real, async () => {
    const id = await newSession(app);
    const other = await newSession(app);

    await app.collab.saveNotes(id, owner(app), "Saved", 0);
    await openNotes(id);
    await edit("Mine");
    await page.evaluate(`${store}.closeSheet()`);
    await openNotes(other);
    assert.deepEqual(await notes(), ["", false]);
    await app.collab.saveNotes(id, owner(app), "Theirs", 1);
    await openNotes(id, true);
    assert.deepEqual(await notes(), ["Mine", true]);
    await press("Keep mine");
    await sees(`${store}.store.state.notes.text === "Mine"`);
    await edit("Cancel this");
    await press("Cancel");
    await openNotes(id, true);
    assert.deepEqual(await notes(), ["Mine", false]);
});
