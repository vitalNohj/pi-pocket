// Session and draft ownership on the device, through reloads and sign-out.
import { cleanUp, newSession, openApp, owner, root, say, scriptedModel, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { after, test } from "node:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { Browsers } from "../src/server/browser.ts";
import { findBrowser } from "../src/server/browser/discovery.ts";
import { createHandler } from "../src/server/http.ts";

const real = {
    skip: findBrowser() === undefined ? "no Chromium-based browser on this machine" : false,
} as const;

after(cleanUp);

test("a cached question restores its unsent answer once the person is known", real, async () => {
    const questions = [
        {
            header: "Map",
            question: "Which map?",
            options: [{ label: "Roads" }, { label: "Transit" }],
        },
    ];
    const app = await openApp(
        scriptedModel(() =>
            fauxAssistantMessage([fauxToolCall("ask", { questions })], { stopReason: "toolUse" }),
        ),
    );
    const handle = createHandler({
        app,
        listen: { host: "127.0.0.1", port: 0 },
        restart: () => {},
    });
    const identity = Promise.withResolvers<void>();
    let hold = false;
    const server = createServer(async (request, response) => {
        if (hold && request.url === "/api/me") {
            await identity.promise;
        }

        await handle(request, response);
    });
    const browsers = new Browsers({
        dataDir: mkdtempSync(join(root, "question-ui-")),
        load: async () => undefined,
        save: () => {},
    });

    try {
        const id = await newSession(app);

        await app.commands.submit(id, owner(app), { text: "Ask me", requestId: "ask-draft" });
        await until(() => app.approvals.forConversation(id).length === 1, "the question");
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
        const page = await browsers.open(1);

        await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
        await page.navigate(`${base}/s/${id}`);
        assert.ok(await page.waitFor({ selector: ".ask-other" }));
        await page.evaluate(`
            const other = document.querySelector(".ask-other");

            other.focus();
            other.value = "Bike lanes";
            other.dispatchEvent(new InputEvent("input", { bubbles: true }));
            (await import("/view-cache.js")).saveShown();
        `);
        await page.press("Tab");
        // A save the device refused (the first open of the device's storage can take longer than its limit on a slow
        // machine) is tried again, as the page does after a few quiet seconds.
        await until(
            async () =>
                (await page.evaluate(`
                    const { readDevice, saveShown } = await import("/view-cache.js");
                    const kept = !!(await readDevice(${id}))?.record.view.approvals.length;

                    if (!kept) {
                        saveShown();
                    }

                    return String(kept);
                `)) === "true",
            "the question on the device",
        );

        hold = true;
        await page.reload();
        assert.ok(await page.waitFor({ selector: "form.ask" }));
        assert.equal(
            await page.evaluate(`return String(!!document.querySelector("form.ask :enabled"))`),
            "false",
            "no answer or action before the person is known",
        );
        identity.resolve();
        await until(
            async () =>
                (await page.evaluate(`
                    const { viewSynced } = await import("/store.js");

                    return String(viewSynced(${id}) &&
                        document.querySelector(".ask-other")?.value === "Bike lanes" &&
                        !document.querySelector("form.ask [type=submit]").disabled);
                `)) === "true",
            "the unsent answer in the live card",
        );
        assert.equal(app.approvals.forConversation(id).length, 1);
    } finally {
        identity.resolve();
        await browsers.closeAll({ final: true });
        server.closeAllConnections();
        server.close();
        await app.close();
    }
});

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

test(
    "session rows, Home and launcher distinguish local drafts without exposing the text",
    real,
    async () => {
        const app = await openApp(scriptedModel(), join(root, "drafts"));
        const server = createServer(
            createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }),
        );
        const browsers = new Browsers({
            dataDir: mkdtempSync(join(root, "drafts-ui-")),
            load: async () => undefined,
            save: () => {},
        });

        try {
            const first = await newSession(app);
            const second = await newSession(app);
            const named = await newSession(app);

            await app.commands.updateSession(named, owner(app), { title: "New session" });
            await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
            const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
            const page = await browsers.open(1);
            const labels = async (scope: string) =>
                JSON.parse(
                    await page.evaluate(`
                        const scope = document.querySelector(${JSON.stringify(scope)});

                        if (!scope || scope.textContent.includes("Nightjar")) {
                            return "[]";
                        }

                        const hints = scope.querySelectorAll(".session-draft:not(:empty)");

                        return JSON.stringify([...hints].map(e => e.textContent).sort());
                    `),
                ) as string[];

            await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
            await page.navigate(`${base}/s/${first}`);
            assert.ok(await page.waitFor({ selector: ".composer textarea" }));
            await page.type({ selector: ".composer textarea" }, "Nightjar");
            await until(
                async () => (await labels(".sidebar"))?.[0] === "Draft · 1 word",
                "a draft",
            );
            await page.evaluate(`
                const { drafts } = await import("/store.js");

                drafts.set(${second}, "Nightjar at dusk");
                drafts.set(${named}, "Nightjar at dawn");
            `);
            await page.reload();
            const expected = ["Draft", "Draft · 1 word", "Draft · 3 words"];

            await until(
                async () => (await labels(".sidebar"))?.length === 3,
                "restored draft labels",
            );
            assert.deepEqual(await labels(".sidebar"), expected);
            await page.press(process.platform === "darwin" ? "Meta+k" : "Control+k");
            await until(
                async () => (await labels(".launcher"))?.length === 3,
                "launcher draft labels",
            );
            assert.deepEqual(await labels(".launcher"), expected);
            await page.press("Escape");
            await page.type({ selector: ".composer textarea" }, "");
            await until(async () => (await labels(".sidebar"))?.length === 2, "a cleared draft");
            assert.deepEqual(await labels(".sidebar"), ["Draft", "Draft · 3 words"]);

            // Same folder, title, word count and length: only a deliberate peek tells them apart.
            await page.type({ selector: ".composer textarea" }, "Nightjar at dawn");
            await until(async () => (await labels(".sidebar")).length === 3, "the matching drafts");
            const { x, y } = await page.locate({
                selector: `.sidebar [data-id="${second}"] button.session`,
            });
            const preview = () =>
                page.evaluate(`return document.querySelector('.session-menu')?.textContent ?? ''`);

            await page.input([{ type: "click", button: "right", x, y }]);
            await until(async () => (await preview()).includes("Peek at draft"), "the draft menu");
            assert.doesNotMatch(await preview(), /Nightjar/);
            await page.press("ArrowDown");
            await page.press("Enter");
            assert.match(await preview(), /Nightjar at dusk/);
            assert.doesNotMatch(await preview(), /Nightjar at dawn/);
            assert.deepEqual(await labels(".sidebar"), [
                "Draft",
                "Draft · 3 words",
                "Draft · 3 words",
            ]);
            assert.equal(
                await page.evaluate(`
                    const { drafts, store } = await import("/store.js");

                    drafts.set(${second}, "Nightjar at noon");

                    return String(!document.body.textContent.includes("Nightjar at dusk") &&
                        !document.body.textContent.includes("Nightjar at noon") &&
                        store.state.conversationId === ${first});
                `),
                "true",
                "a change clears the peek immediately without opening either session",
            );
            await until(
                async () => (await preview()).includes("Peek at draft"),
                "a new deliberate peek",
            );
            await page.evaluate(`
                [...document.querySelectorAll(".session-menu button")]
                    .find((button) => button.textContent.includes("Peek at draft")).click();
            `);
            assert.match(await preview(), /Nightjar at noon/);
            assert.doesNotMatch(await preview(), /Nightjar at dusk/);
            assert.ok(app.sessions(owner(app)).every((s) => !s.title?.includes("Nightjar")));

            await page.navigate(`${base}/`);
            await until(async () => (await labels(".splash")).length === 3, "Home draft labels");
            assert.deepEqual(await labels(".splash"), [
                "Draft",
                "Draft · 3 words",
                "Draft · 3 words",
            ]);
        } finally {
            await browsers.closeAll({ final: true });
            server.closeAllConnections();
            server.close();
            await app.close();
        }
    },
);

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
