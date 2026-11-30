// Signing out leaves none of the person's sessions on the device (`web/store.js`, `web/session-cache.js`).
import { cleanUp, newSession, openApp, root, say, scriptedModel, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { after, test } from "node:test";
import { Browsers } from "../src/server/browser.ts";
import { findBrowser } from "../src/server/browser/discovery.ts";
import { createHandler } from "../src/server/http.ts";

const real = {
    skip: findBrowser() === undefined ? "no Chromium-based browser on this machine" : false,
} as const;

after(cleanUp);

test("a session left just before signing out is not saved on the device after", real, async () => {
    const app = await openApp(scriptedModel());
    const server = createServer(
        createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }),
    );
    const browsers = new Browsers({
        dataDir: mkdtempSync(join(root, "signout-ui-")),
        load: async () => undefined,
        save: () => {},
    });

    try {
        const [first, second] = [await newSession(app), await newSession(app)];

        await say(app, first, "session words");
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
        const page = await browsers.open(1);
        const inPage = async <T>(script: string) => JSON.parse(await page.evaluate(script)) as T;

        await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
        await page.navigate(`${base}/s/${first}`);
        await until(
            async () =>
                await inPage<boolean>(`
                    const { store, viewSynced } = await import("/store.js");
                    return JSON.stringify(viewSynced(${Number(first)}) &&
                        ![...store.state.view.entries.values()].some((entry) => entry.partial) &&
                        document.body.textContent.includes("session words"));
                `),
            "the complete session view",
        );
        // Leave with a save queued. Let that save run after the local clear, but before logout returns.
        const scheduled = await inPage<boolean>(`
            const { navigate, signOut } = await import("/store.js");
            const fetched = fetch;
            const timer = setTimeout;
            const check = window.signOutCheck = { logoutWaiting: false };
            const held = new Promise((resolve) => { check.release = resolve; });

            globalThis.fetch = async (url, options) => {
                if (String(url).endsWith("/logout")) {
                    check.logoutWaiting = true;
                    await held;
                }
                return fetched(url, options);
            };
            try {
                globalThis.setTimeout = (callback, delay, ...args) => {
                    // keepView schedules the cache save during this synchronous switch.
                    if (delay !== 500) return timer(callback, delay, ...args);
                    check.save = () => callback(...args);
                    return 0;
                };
                navigate(${Number(second)});
            } finally {
                globalThis.setTimeout = timer;
            }
            void signOut();
            return JSON.stringify(typeof check.save === "function");
        `);

        assert.equal(scheduled, true, "leaving the first session queued a save");
        await until(
            () => inPage<boolean>(`return JSON.stringify(window.signOutCheck.logoutWaiting)`),
            "logout to wait after the local clear",
        );
        const whileHeld = await inPage<unknown[]>(`
            const disk = await import("/session-cache.js");
            window.signOutCheck.save();
            return JSON.stringify(await disk.list());
        `);

        assert.deepEqual(whileHeld, [], "the queued save leaves nothing while logout is held");
        await inPage(`window.signOutCheck.release(); return "null"`);
        await until(
            async () =>
                inPage<boolean>(`return JSON.stringify(document.readyState === "complete" &&
                    new URL(performance.getEntriesByType("navigation")[0].name).pathname === "/" &&
                    (await import("/store.js")).store.state.me === null)`).catch(() => false),
            "signed out",
        );

        const kept = await inPage<unknown[]>(
            `return JSON.stringify(await (await import("/session-cache.js")).list())`,
        );

        assert.deepEqual(kept, []);
    } finally {
        await browsers.closeAll({ final: true });
        server.closeAllConnections();
        server.close();
        await app.close();
    }
});

test("files attached to a draft are this person's, and go with their sign-out", real, async () => {
    const app = await openApp(scriptedModel());
    const server = createServer(
        createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }),
    );
    const browsers = new Browsers({
        dataDir: mkdtempSync(join(root, "signout-ui-")),
        load: async () => undefined,
        save: () => {},
    });

    try {
        const id = await newSession(app);

        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
        const page = await browsers.open(1);
        const inPage = async <T>(script: string) => JSON.parse(await page.evaluate(script)) as T;
        const kept = () =>
            inPage<string[]>(
                `return JSON.stringify(Object.keys(localStorage).filter((key) => /^pocket\\.person\\..*:attached\\./.test(key)))`,
            );

        await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
        await page.navigate(`${base}/s/${id}`);
        await until(
            async () =>
                await inPage<boolean>(
                    `return JSON.stringify(document.querySelector(".composer input[type=file]") !== null)`,
                ),
            "the message box",
        );
        await inPage(`
            const data = new DataTransfer();

            data.items.add(new File(["attached notes"], "notes.txt", { type: "text/plain" }));
            const picker = document.querySelector(".composer input[type=file]");

            picker.files = data.files;
            picker.dispatchEvent(new Event("change", { bubbles: true }));

            return "null";
        `);
        await until(async () => (await kept()).length === 1, "the file kept with the draft");
        // Under the person's own id, so another one signed in on this browser does not get it.
        assert.deepEqual(await kept(), [`pocket.person.${app.config.users[0]!.id}:attached.${id}`]);

        await inPage(`void (await import("/store.js")).signOut(); return "null"`);
        await until(
            async () =>
                inPage<boolean>(`return JSON.stringify(document.readyState === "complete" &&
                    new URL(performance.getEntriesByType("navigation")[0].name).pathname === "/" &&
                    (await import("/store.js")).store.state.me === null)`).catch(() => false),
            "signed out",
        );
        assert.deepEqual(await kept(), []);
    } finally {
        await browsers.closeAll({ final: true });
        server.closeAllConnections();
        server.close();
        await app.close();
    }
});
