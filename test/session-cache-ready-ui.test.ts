// A tab keeps requested views after leaving, and reads pins and pointed-to sessions without joining their rooms.
import {
    cleanUp,
    context,
    newSession,
    openApp,
    owner,
    root,
    scriptedModel,
    until,
} from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { after, test } from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { type ConversationId, UserEntry } from "@earendil-works/pi-durable";
import type { App } from "./helpers.ts";
import { Browsers } from "../src/server/browser.ts";
import { findBrowser } from "../src/server/browser/discovery.ts";
import { createHandler } from "../src/server/http.ts";
import type { Client } from "../src/server/room.ts";

const real = {
    skip: findBrowser() === undefined ? "no Chromium-based browser on this machine" : false,
    timeout: 60_000,
} as const;

after(cleanUp);

function latch() {
    const { promise, resolve } = Promise.withResolvers<void>();

    return { wait: promise, release: resolve };
}

async function browser(app: App, saveData = false) {
    const handler = createHandler({
        app,
        listen: { host: "127.0.0.1", port: 0 },
        restart: () => {},
    });
    const appSource = readFileSync(join(import.meta.dirname, "../web/app.js"), "utf8");
    const requests: URL[] = [];
    const aborted: string[] = [];
    const server = createServer(async (request, response) => {
        const url = new URL(request.url ?? "/", "http://test.local");

        requests.push(url);
        response.once("close", () => {
            if (!response.writableFinished) {
                aborted.push(url.pathname);
            }
        });

        if (url.pathname === "/app.js") {
            // Headless Chromium keeps its last page visible. Exercise the actual visibility listener on demand.
            response.writeHead(200, {
                "content-type": "text/javascript",
                "cache-control": "no-store",
            });
            response.end(
                `
                globalThis.cacheTest = { hidden: sessionStorage.getItem('cache-test-hidden') === '1' };
                Object.defineProperty(document, 'visibilityState', { get: () => cacheTest.hidden ? 'hidden' : 'visible' });
                if (${saveData}) {
                    // The store imports before this module body, so keep the EventTarget it subscribed to.
                    cacheTest.connection = navigator.connection;
                    Object.defineProperties(cacheTest.connection, {
                        saveData: { value: true, writable: true },
                        type: { value: undefined, writable: true },
                        effectiveType: { value: '4g', writable: true },
                    });
                }
            ` + appSource,
            );

            return;
        }

        await handler(request, response);
    });
    const browsers = new Browsers({
        dataDir: mkdtempSync(join(root, "cache-ready-ui-")),
        load: async () => undefined,
        save: () => {},
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const page = await browsers.open(1);
    const inPage = async <T>(script: string) => JSON.parse(await page.evaluate(script)) as T;
    const ready = () =>
        until(
            () =>
                inPage<boolean>(`
        const { state } = (await import('/store.js')).store;
        return JSON.stringify(state.me != null && state.sessionsLoaded && state.connection === 'open' && state.streamId != null);
    `),
            "signed in with a session list",
        );
    const open = (id: ConversationId | null) =>
        inPage(`
        (await import('/store.js')).navigate(${String(id)});
        return 'null';
    `);
    const point = (id: ConversationId, pointerType: string, ...events: string[]) =>
        inPage(`
        const button = document.querySelector('[data-id="${id}"] [data-part="session-button"]');
        for (const type of ${JSON.stringify(events)}) {
            if (type === 'click') button.click();
            else button.dispatchEvent(new PointerEvent(type, {
                pointerId: 1, pointerType: ${JSON.stringify(pointerType)}, isPrimary: true,
                button: 0, buttons: type === 'pointerdown' ? 1 : 0, bubbles: true,
            }));
        }
        return 'null';
    `);
    const saved = (id: ConversationId) =>
        inPage<boolean>(`
        return JSON.stringify((await (await import('/session-cache.js')).list()).some((entry) => entry.id === ${Number(id)}));
    `);
    const shown = (words: string) =>
        inPage<boolean>(`
        return JSON.stringify([...document.querySelectorAll('[data-part="prompt-row"]')].some((row) => row.textContent.includes(${JSON.stringify(words)}) && row.getClientRects().length > 0));
    `);

    const shot = async (name: string) => {
        const dir = process.env.PI_POCKET_CACHE_READY_SHOTS;

        if (dir !== undefined) {
            mkdirSync(dir, { recursive: true });
            writeFileSync(
                join(dir, `${name}.jpg`),
                Buffer.from((await page.screenshot()).data, "base64"),
            );
        }
    };

    const close = async () => {
        await browsers.closeAll({ final: true });
        server.closeAllConnections();
        server.close();
        await app.close();
    };

    return { base, page, inPage, ready, requests, aborted, open, point, saved, shown, shot, close };
}

async function append(app: App, id: ConversationId, texts: string[]) {
    await app.harness.commit(async (tx) => {
        for (const text of texts) {
            await tx.appendEntry(UserEntry, id, {
                model: [{ role: "user", content: text, timestamp: Date.now() }],
            });
        }
    }, context);
}

test(
    "a sweep does not read, and leaving a hovered row aborts its unfinished read",
    real,
    async () => {
        const app = await openApp(scriptedModel());
        const tab = await browser(app);
        const id = await newSession(app);
        const path = `/api/c/${id}/first-view`;
        const first = latch();
        const firstView = app.firstView.bind(app);

        app.firstView = async (...args) => {
            await first.wait;

            return firstView(...args);
        };

        try {
            await append(app, id, ["The hovered session's first row"]);
            await tab.page.navigate(
                `${tab.base}/login?token=${encodeURIComponent(app.config.ownerToken)}`,
            );
            await tab.ready();
            await tab.point(id, "mouse", "pointerenter", "pointerleave");
            await pause(120);
            assert.equal(tab.requests.filter((url) => url.pathname === path).length, 0);

            await tab.point(id, "mouse", "pointerenter");
            await until(
                () => tab.requests.some((url) => url.pathname === path),
                "hover read at the server",
            );
            await tab.point(id, "mouse", "pointerleave");
            await until(() => tab.aborted.includes(path), "hover read canceled before headers");
            assert.equal(app.openRoom(id), undefined);
            assert.equal(await tab.saved(id), false);
            assert.equal(await tab.shown("The hovered session's first row"), false);
        } finally {
            first.release();
            await tab.close();
        }
    },
);

test(
    "a tap takes the first view already on its way and switches the room with have",
    real,
    async () => {
        const app = await openApp(scriptedModel());
        const tab = await browser(app);
        const current = await newSession(app);
        const target = await newSession(app);
        const words = "The session I will tap";
        const first = latch();
        const roomOpen = latch();
        const firstView = app.firstView.bind(app);
        const room = app.room.bind(app);
        const switchTo = app.switchTo.bind(app);
        const switches: Client["have"][] = [];
        const path = `/api/c/${target}/first-view`;

        app.firstView = async (...args) => {
            await first.wait;

            return firstView(...args);
        };

        app.room = async (id) => {
            if (id === target) {
                await roomOpen.wait;
            }

            return room(id);
        };

        app.switchTo = (...args) => {
            if (args[2] === target) {
                switches.push(args[3]);
            }

            return switchTo(...args);
        };

        try {
            await append(app, current, ["The session I am still reading"]);
            await append(app, target, [words]);
            await tab.page.navigate(
                `${tab.base}/login?token=${encodeURIComponent(app.config.ownerToken)}`,
            );
            await tab.ready();
            await tab.open(current);
            await until(() => tab.shown("The session I am still reading"), "current transcript");
            await tab.inPage(`
            const { store, setUnread } = await import('/store.js');
            setUnread(${target}, true);
            globalThis.placeBeforePress = store.state.transcriptPlace;
            return 'null';
        `);
            await until(
                () => tab.requests.some((url) => url.pathname === path),
                "idle read for the unread session",
            );
            await tab.point(target, "touch", "pointerdown");
            assert.equal(app.openRoom(target), undefined, "the read does not join the room");
            assert.equal(await tab.shown(words), false);
            assert.equal(
                await tab.inPage<boolean>(`
                const { store, isUnread } = await import('/store.js');
                return JSON.stringify(location.pathname === '/s/${current}' &&
                    store.state.conversationId === ${current} && isUnread(${target}) &&
                    store.state.transcriptPlace === placeBeforePress);
            `),
                true,
                "the press does not navigate, mark read, or change the reading place",
            );

            // Touch can leave the row before Chrome delivers its click.
            await tab.point(target, "touch", "pointerup", "pointerleave", "click");
            assert.equal(switches.length, 0, "the click has not asked for a second transcript");
            first.release();
            await until(
                () => tab.shown(words),
                "the taken first view is drawn while its room is held",
            );
            await until(() => switches.length === 1, "live room switch");
            assert.ok(
                switches[0]?.count,
                "the room goes on from the preview, not from an empty transcript",
            );
            assert.equal(tab.requests.filter((url) => url.pathname === path).length, 1);
            assert.ok(!tab.aborted.includes(path));
        } finally {
            first.release();
            roomOpen.release();
            await tab.close();
        }
    },
);

test("an open aborts a stalled first-view read before using the normal room", real, async () => {
    const app = await openApp(scriptedModel());
    const tab = await browser(app);
    const id = await newSession(app);
    const path = `/api/c/${id}/first-view`;
    const first = latch();
    const firstView = app.firstView.bind(app);

    app.firstView = async (...args) => {
        await first.wait;

        return firstView(...args);
    };

    try {
        const words = "The ordinary switch still opens this session";

        await append(app, id, [words]);
        await tab.page.navigate(
            `${tab.base}/login?token=${encodeURIComponent(app.config.ownerToken)}`,
        );
        await tab.ready();
        await tab.point(id, "touch", "pointerdown");
        await until(() => tab.requests.some((url) => url.pathname === path), "first view stalled");
        await tab.point(id, "touch", "pointerup", "click");
        await until(() => tab.aborted.includes(path), "stalled read aborted");
        await until(() => tab.shown(words), "the normal room opens the session");
        assert.equal(tab.requests.filter((url) => url.pathname === path).length, 1);
    } finally {
        first.release();
        await tab.close();
    }
});

test("pointer reads skip hidden tabs, limited links, and linked computers", real, async () => {
    const app = await openApp(scriptedModel());
    const tab = await browser(app);
    const id = await newSession(app);
    const path = `/api/c/${id}/first-view`;

    try {
        await tab.page.navigate(
            `${tab.base}/login?token=${encodeURIComponent(app.config.ownerToken)}`,
        );
        await tab.ready();
        await tab.inPage(`cacheTest.hidden = true; return 'null';`);
        await tab.point(id, "mouse", "pointerdown");
        await pause(120);
        assert.ok(!tab.requests.some((url) => url.pathname === path), "hidden");

        await tab.inPage(`
            cacheTest.hidden = false;
            globalThis.previewConnection = { saveData: true, effectiveType: '4g' };
            Object.defineProperty(navigator, 'connection', { value: previewConnection });
            return 'null';
        `);
        await tab.point(id, "mouse", "pointerdown");
        await pause(120);
        assert.ok(!tab.requests.some((url) => url.pathname === path), "save-data");

        await tab.inPage(
            `Object.assign(previewConnection, { saveData: false, effectiveType: '3g' }); return 'null';`,
        );
        await tab.point(id, "mouse", "pointerdown");
        await pause(120);
        assert.ok(!tab.requests.some((url) => url.pathname === path), "slow link");

        await tab.inPage(
            `Object.assign(previewConnection, { effectiveType: '4g', type: 'cellular' }); return 'null';`,
        );
        await tab.point(id, "mouse", "pointerdown");
        await pause(120);
        assert.ok(!tab.requests.some((url) => url.pathname === path), "cellular link");

        await tab.inPage(`
            delete previewConnection.type;
            const { store } = await import('/store.js');
            store.set({ sessions: store.state.sessions.map(session => ({ ...session, runner: 'remote' })) });
            return 'null';
        `);
        await tab.point(id, "mouse", "pointerdown");
        await pause(120);
        assert.ok(!tab.requests.some((url) => url.pathname === path), "runner session");
    } finally {
        await tab.close();
    }
});

for (const transport of ["stream", "poll"]) {
    test(
        `an abandoned first view is kept and only its changes come on return (${transport})`,
        real,
        async () => {
            const app = await openApp(scriptedModel());
            const tab = await browser(app);
            const first = latch();
            const leaving = latch();
            const returning = latch();
            const id = await newSession(app);
            const words = "Last row of the long session";
            const change = "A row appended after the tab left";
            const switches: Client["have"][] = [];
            const room = app.room.bind(app);
            const switchTo = app.switchTo.bind(app);
            const views: { entries: { text?: string }[]; orderFrom?: number }[] = [];
            const attach = app.attach.bind(app);
            let opens = 0;

            app.room = async (asked) => {
                const opening = room(asked);

                if (asked === id) {
                    opens++;
                    await (opens === 1 ? first.wait : returning.wait);
                }

                return opening;
            };

            app.switchTo = (...args) => {
                if (transport === "stream" && args[2] === undefined) {
                    // The tab navigated, but the server has not yet handled its switch away.
                    void leaving.wait.then(() => switchTo(...args));

                    return true;
                }

                if (args[2] === id) {
                    switches.push(args[3]);
                }

                return switchTo(...args);
            };

            app.attach = (client) => {
                const send = client.send;

                client.send = (event, data) => {
                    const view = data as (typeof views)[number] & {
                        full?: boolean;
                        conversation?: { id: number };
                    };

                    if (event === "view" && view.full && view.conversation?.id === Number(id)) {
                        views.push(view);
                    }

                    send(event, data);
                };

                return attach(client);
            };

            try {
                const host =
                    transport === "poll"
                        ? tab.base.replace("127.0.0.1", "pocket.localhost")
                        : tab.base;

                await append(app, id, [
                    ...Array.from({ length: 260 }, (_, n) => `Long session row ${n}`),
                    words,
                ]);
                await tab.page.navigate(
                    `${host}/login?token=${encodeURIComponent(app.config.ownerToken)}`,
                );
                await tab.ready();

                if (transport === "poll") {
                    await tab.inPage(
                        `localStorage.setItem('pocket.transport', 'poll'); return 'null';`,
                    );
                    await tab.page.navigate(`${host}/?transport=poll`);
                    await tab.ready();
                    await until(
                        () => tab.requests.some((url) => url.pathname === "/api/poll"),
                        "long polling",
                    );
                }

                await tab.open(id);
                await until(() => opens === 1, "first requested view is held");
                await tab.open(null);
                const serverLeft = () =>
                    [...app.clients].every((client) => client.conversationId !== id);

                if (transport === "poll") {
                    await until(serverLeft, "the tab left on the server");
                }

                await tab.inPage(`
                globalThis.leftWasShown = false;
                new MutationObserver(() => {
                    if (location.pathname === '/' && document.querySelector('[data-part="transcript"]')?.textContent.includes(${JSON.stringify(words)})) {
                        leftWasShown = true;
                    }
                }).observe(document.body, { childList: true, subtree: true, characterData: true });
                return 'null';
            `);

                if (transport === "poll") {
                    await tab.open(id);
                    // Return even before the first view. It must wait for that request, not open another cold view.
                    assert.equal(opens, 1);
                }

                first.release();
                await until(() => tab.saved(id), "the left session is saved on the device");
                assert.equal(await tab.inPage(`return JSON.stringify(leftWasShown);`), false);
                const before = transport === "stream" ? 1 : 0;

                assert.equal(
                    views.length,
                    before,
                    "only the stream receives its old view as a regular event",
                );

                if (transport === "stream") {
                    leaving.release();
                    await until(serverLeft, "the tab left on the server");
                    assert.equal(await tab.shown(words), false);
                    await tab.shot("abandoned-off-screen");
                    await tab.open(id);
                }

                await until(() => tab.shown(words), "cached rows while the return's reply is held");
                await until(() => opens === 2, "the return uses its cached view");
                assert.deepEqual(
                    switches.map((have) => have !== undefined),
                    [false, true],
                );
                assert.equal(views.length, before, "no reply to the return yet");
                await tab.shot(`return-before-delta-${transport}`);
                await append(app, id, [change]);
                const warm = await app.openRoom(id)!;
                const owner = app.config.users.find((user) => user.role === "owner")!;

                await until(
                    () => warm.firstView(owner, switches[1])?.entries.length === 1,
                    "the warm room has the change",
                );
                returning.release();
                await until(() => tab.shown(change), "the new row follows the cached rows");
                assert.equal(views[before]?.orderFrom, switches[1]?.count);
                assert.deepEqual(
                    views[before]?.entries.map((entry) => entry.text),
                    [change],
                );
                await tab.shot(`return-after-delta-${transport}`);
            } finally {
                first.release();
                leaving.release();
                returning.release();
                await tab.close();
            }
        },
    );
}

test(
    "idle first views follow priority, with one request at a time and a bounded pass",
    real,
    async () => {
        const app = await openApp(scriptedModel());
        const tab = await browser(app);
        const firstView = app.firstView.bind(app);
        const hold = latch();
        const open = latch();
        const asked: ConversationId[] = [];
        let childId: ConversationId | undefined;

        app.firstView = async (user, id, have) => {
            asked.push(id);

            if (asked.length === 1) {
                await hold.wait;
            }

            const reply = await firstView(user, id, have);

            // This simulated child is in the parent view's subagent list, not the workspace list.
            if (id === childId) {
                return {
                    ...reply,
                    view: {
                        ...reply.view,
                        conversation: { ...reply.view.conversation, kind: "subagent" },
                    },
                };
            }

            return reply;
        };

        try {
            const fixtures = await Promise.all(Array.from({ length: 14 }, () => newSession(app)));
            const [shown, child, linked, unread, finished, archived, denied, ...running] = fixtures;

            childId = child;
            const guest = app.config.addUser(
                "Idle reader",
                "viewer",
                fixtures.filter((id) => id !== denied).map(String),
            );

            await append(app, unread!, [
                ...Array.from({ length: 59 }, (_, index) => `Earlier row ${index}`),
                "A reply ready to open",
            ]);
            await tab.page.navigate(`${tab.base}/login?token=${encodeURIComponent(guest.token)}`);
            await tab.ready();
            await tab.open(shown!);
            await until(
                () =>
                    tab.inPage<boolean>(`
                const { viewSynced } = await import('/store.js');
                return JSON.stringify(viewSynced(${Number(shown)}));
            `),
                "the parent view is synced",
            );
            // Supply the hints together, without starting any work; the reads still use real routes and access checks.
            const list = app.sessions.bind(app);
            const finishedAt = Date.now();
            let runningAt: number | undefined;

            app.sessions = (user) =>
                list(user)
                    .filter(({ id }) => id !== Number(child))
                    .map((session) => ({
                        ...session,
                        ...(session.id === Number(linked)
                            ? { linkedFrom: { id: Number(shown) } }
                            : {}),
                        ...(session.id === Number(finished) ? { endedAt: finishedAt } : {}),
                        ...(session.id === Number(archived) ? { archived: true } : {}),
                        ...(running.some((id) => Number(id) === session.id)
                            ? { busy: true, updatedAt: runningAt ?? session.updatedAt }
                            : {}),
                    }));
            const order = await tab.inPage<number[]>(`
            const { store, setUnread } = await import('/store.js');
            // The app's own files fill the page's list of requests: empty it for the reads counted below.
            performance.clearResourceTimings();
            const sessions = ${JSON.stringify(app.sessions(guest.user))};
            store.set({ sessions, view: { ...store.state.view, subagents: [{ conversationId: ${Number(child)} }] } });
            for (const id of ${JSON.stringify([shown, unread, archived, denied])}) setUnread(id, true);
            return JSON.stringify(sessions.map(({id}) => id));
        `);

            await until(() => asked.length > 0, "the first idle read");
            assert.deepEqual(asked, [child]);
            await new Promise((resolve) => setTimeout(resolve, 180));
            assert.equal(asked.length, 1, "the next read waits for the first");
            hold.release();
            await until(() => asked.length >= 8, "one complete idle pass");
            assert.deepEqual(asked.slice(0, 4), [child, linked, unread, finished]);
            assert.ok(asked.slice(4).every((id) => running.includes(id)));
            await new Promise((resolve) => setTimeout(resolve, 180));
            assert.equal(asked.length, 8);
            assert.deepEqual(
                await tab.inPage(`
            const { store } = await import('/store.js');
            return JSON.stringify({ order:store.state.sessions.map(({id}) => id), unread:store.state.unread });
        `),
                { order, unread: [shown, unread, archived, denied] },
            );
            assert.ok(asked.every((id) => app.openRoom(id) === undefined));
            assert.deepEqual(
                [...app.clients].map((client) => client.conversationId),
                [shown],
            );
            assert.equal(await tab.saved(unread!), false, "a speculative view stays in tab memory");
            await until(
                () =>
                    tab.inPage<boolean>(`
                    const reads = performance.getEntriesByType('resource').filter(({ name, responseStatus }) =>
                        new URL(name).pathname.endsWith('/first-view') && responseStatus === 200,
                    );
                    return JSON.stringify(reads.length === 8);
                `),
                "the first eight replies complete",
            );
            // Do not start a pass during the short stop in the unread session: cancelled reads can be retried.
            await tab.inPage(`
                cacheTest.hidden = true;
                document.dispatchEvent(new Event('visibilitychange'));
                return 'null';
            `);
            const room = app.room.bind(app);

            app.room = async (id) => {
                if (id === unread) {
                    await open.wait;
                }

                return room(id);
            };

            const firstPaint = await tab.inPage(`
                (await import('/store.js')).navigate(${unread});
                await new Promise(resolve => requestAnimationFrame(resolve));
                const transcript = document.querySelector('.pane .transcript');
                return JSON.stringify({
                    tail: transcript?.textContent.includes('A reply ready to open'),
                    deferred: transcript?.querySelector('.near-gap') != null,
                    prefix: transcript?.textContent.includes('Earlier row 0'),
                });
            `);

            assert.deepEqual(firstPaint, { tail: true, deferred: true, prefix: false });
            await until(
                () => tab.shown("Earlier row 0"),
                "the rest of the kept transcript fills after the first paint",
            );
            open.release();
            await until(
                () =>
                    tab.inPage<boolean>(`
                return JSON.stringify((await import('/store.js')).viewSynced(${Number(unread)}));
            `),
                "the opened reply is synced",
            );
            runningAt = Date.now();
            await tab.inPage(`
                const { store, navigate } = await import('/store.js');
                store.set({ sessions: ${JSON.stringify(app.sessions(guest.user))} });
                navigate(null);
                cacheTest.hidden = false;
                document.dispatchEvent(new Event('visibilitychange'));
                return 'null';
            `);
            await until(
                () => running.every((id) => asked.includes(id)),
                "the remaining running sessions",
            );
            assert.equal(new Set(asked).size, asked.length, `Sessions read: ${asked.join(", ")}`);
        } finally {
            hold.release();
            open.release();
            await tab.close();
        }
    },
);

test("a session row preempts a guess, and more reads wait for the open to draw", real, async () => {
    const app = await openApp(scriptedModel());
    const tab = await browser(app);
    const firstView = app.firstView.bind(app);
    const room = app.room.bind(app);
    const opening = latch();
    const opened = latch();
    const previews = latch();
    const hoverGuess = await newSession(app);
    const pressGuess = await newSession(app);
    const intent = await newSession(app);
    const destination = await newSession(app);
    const next = await newSession(app);
    const words = "The open has priority";
    const route = (id: ConversationId) => `/api/c/${id}/first-view`;
    const saw = (urls: URL[], id: ConversationId) =>
        urls.some(({ pathname }) => pathname === route(id));

    app.firstView = async (user, id, have) => {
        if (id === hoverGuess || id === pressGuess) {
            await previews.wait;
        }

        return firstView(user, id, have);
    };

    app.room = async (id) => {
        if (id === destination) {
            opened.release();
            await opening.wait;
        }

        return room(id);
    };

    try {
        await append(app, destination, [words]);
        await tab.page.navigate(
            `${tab.base}/login?token=${encodeURIComponent(app.config.ownerToken)}`,
        );
        await tab.ready();
        const hint = (id: ConversationId, old: ConversationId | null = null) =>
            tab.inPage(`
            const { setUnread } = await import('/store.js');
            if (${old !== null}) setUnread(${old}, false);
            setUnread(${id}, true);
            return 'null';
        `);

        await hint(hoverGuess);
        await until(() => saw(tab.requests, hoverGuess), "a guess is in flight");
        await tab.point(intent, "mouse", "pointerenter");
        await until(() => tab.aborted.includes(route(hoverGuess)), "hover cancels the other read");
        await hint(pressGuess, hoverGuess);
        await until(() => saw(tab.requests, pressGuess), "reading resumes without a click");
        await tab.point(intent, "touch", "pointerdown");
        await until(
            () => tab.aborted.includes(route(pressGuess)),
            "the press cancels the guess before opening",
        );
        await tab.inPage(`
            const { navigate, setUnread } = await import('/store.js');
            const fetchNow = window.fetch;
            window.fetch = (path, init) => {
                if (path === '${route(next)}') {
                    cacheTest.drewBeforeRead = [...document.querySelectorAll('.pane [data-part="prompt-row"]')].some(row =>
                        row.textContent.includes('${words}') && row.getClientRects().length > 0);
                }
                return fetchNow(path, init);
            };
            setUnread(${pressGuess}, false);
            setUnread(${next}, true);
            navigate(${destination});
            return 'null';
        `);
        await opened.wait;
        await new Promise((resolve) => setTimeout(resolve, 360));
        assert.equal(saw(tab.requests, next), false, "no new guess during the foreground switch");
        opening.release();
        await until(() => tab.shown(words), "the foreground transcript");
        await until(() => saw(tab.requests, next), "the next pass after the transcript drew");
        assert.equal(await tab.inPage(`return JSON.stringify(cacheTest.drewBeforeRead);`), true);
    } finally {
        opening.release();
        previews.release();
        await tab.close();
    }
});

test("idle reads respect Save-Data, the cellular budget, and a hidden page", real, async () => {
    const app = await openApp(scriptedModel());
    const tab = await browser(app, true);
    const firstView = app.firstView.bind(app);
    const hold = latch();
    const asked: ConversationId[] = [];

    app.firstView = async (user, id, have) => {
        asked.push(id);

        if (asked.length === 1) {
            await hold.wait;
        }

        return firstView(user, id, have);
    };

    try {
        const local = await Promise.all([newSession(app), newSession(app), newSession(app)]);
        const remote = await newSession(app);
        const list = app.sessions.bind(app);
        const chatAt = Date.now();
        const withChat = new Set([...local, remote].map(Number));

        // The list's runner and chat facts are enough to test the selection; no remote computer is needed.
        app.sessions = (user) =>
            list(user).map((session) =>
                withChat.has(session.id)
                    ? {
                          ...session,
                          chatAt,
                          chatBy: "someone else",
                          ...(session.id === Number(remote) ? { runner: "runner-fixture" } : {}),
                      }
                    : session,
            );
        await tab.page.navigate(
            `${tab.base}/login?token=${encodeURIComponent(app.config.ownerToken)}`,
        );
        await tab.ready();
        await new Promise((resolve) => setTimeout(resolve, 180));
        assert.deepEqual(asked, [], "Save-Data disables speculative reads");
        await tab.inPage(`
            Object.assign(cacheTest.connection, { saveData: false, type: 'cellular', effectiveType: '4g' });
            cacheTest.connection.dispatchEvent(new Event('change'));
            return 'null';
        `);
        await until(() => asked.length === 1, "the first cellular read");
        await tab.inPage(`
            cacheTest.hidden = true;
            document.dispatchEvent(new Event('visibilitychange'));
            return 'null';
        `);
        await until(
            () => tab.aborted.includes(`/api/c/${asked[0]}/first-view`),
            "the hidden tab cancels its outstanding request",
        );
        hold.release();
        await new Promise((resolve) => setTimeout(resolve, 180));
        assert.equal(asked.length, 1, "no new request while hidden");
        await tab.inPage(`
            cacheTest.hidden = false;
            document.dispatchEvent(new Event('visibilitychange'));
            return 'null';
        `);
        await until(() => asked.length === 2, "the remaining cellular read");
        await new Promise((resolve) => setTimeout(resolve, 180));
        assert.equal(asked.length, 2);
        assert.ok(
            asked.every((id) => local.includes(id)),
            "cellular reads stay on this server",
        );
    } finally {
        hold.release();
        await tab.close();
    }
});

test("synced pins are read ahead on hello and when another device changes them", real, async () => {
    const app = await openApp(scriptedModel());
    const tab = await browser(app);
    const me = owner(app);

    try {
        const [one, two] = await Promise.all([newSession(app), newSession(app)]);
        const three = await newSession(app);

        await Promise.all([
            append(app, one, ["A synced pin"]),
            append(app, two, ["Another synced pin"]),
        ]);
        await append(app, three, ["A pin from another device"]);
        await app.pinnedSessions.set(me, { pinned: [one, two] });
        await tab.page.navigate(
            `${tab.base}/login?token=${encodeURIComponent(app.config.ownerToken)}`,
        );
        await tab.ready();
        await tab.inPage(`
            localStorage.setItem('pocket.pinned.synced', ${JSON.stringify(me.id)});
            return 'null';
        `);
        await tab.page.navigate(tab.base);
        await tab.ready();
        await until(
            async () => (await Promise.all([tab.saved(one), tab.saved(two)])).every(Boolean),
            "both pins from hello saved on the device",
        );
        assert.ok(!(await tab.saved(three)));

        await app.pinnedSessions.set(me, { pinned: [one, three] });
        await until(() => tab.saved(three), "the new synced pin saved on the device");
        assert.ok([one, two, three].every((id) => app.openRoom(id) === undefined));
    } finally {
        await tab.close();
    }
});

test(
    "three visible pins read ahead two at a time, then resume with have and stop on sign-out",
    real,
    async () => {
        const app = await openApp(scriptedModel());
        const tab = await browser(app);
        const screen = latch();
        const firstView = app.firstView.bind(app);

        type Ask = ReturnType<typeof latch> & {
            id: ConversationId;
            have: Client["have"];
            result?: Awaited<ReturnType<App["firstView"]>>;
        };
        const asked: Ask[] = [];
        let active = 0;
        let most = 0;

        app.firstView = async (user, id, have) => {
            const ask: Ask = { id, have, ...latch() };

            asked.push(ask);
            most = Math.max(most, ++active);

            try {
                await ask.wait;

                return (ask.result = await firstView(user, id, have));
            } finally {
                active--;
            }
        };

        try {
            const [one, two] = await Promise.all([newSession(app), newSession(app)]);
            const [three, denied] = await Promise.all([newSession(app), newSession(app)]);
            const shown = await newSession(app);
            const pins = [one, two, three];
            const guest = app.config.addUser("Pin reader", "viewer", [shown, ...pins].map(String));
            const room = app.room.bind(app);
            let screenAsked = false;

            await Promise.all([
                append(app, shown, ["Foreground before pinned sessions"]),
                append(app, two, ["A pinned row saved on this device"]),
            ]);
            await Promise.all([append(app, one, ["First pin"]), append(app, three, ["Third pin"])]);

            app.room = async (id) => {
                if (id === shown) {
                    screenAsked = true;
                    await screen.wait;
                }

                return room(id);
            };

            await tab.page.navigate(`${tab.base}/login?token=${encodeURIComponent(guest.token)}`);
            await tab.ready();
            await tab.inPage(`
            sessionStorage.setItem('cache-test-hidden', '1');
            localStorage.setItem('pocket.pinned', ${JSON.stringify(JSON.stringify([one, denied, two, three]))});
            return 'null';
        `);
            await tab.page.navigate(`${tab.base}/s/${shown}`);
            await tab.ready();
            await until(() => screenAsked, "foreground request at the server");
            const visible = () =>
                tab.inPage(`
            cacheTest.hidden = false;
            document.dispatchEvent(new Event('visibilitychange'));
            return 'null';
        `);

            await visible();
            // Every pin read is blocked until the foreground draw, so no allowed pin-read barrier exists here.
            await new Promise((resolve) => setTimeout(resolve, 180));
            assert.equal(asked.length, 0, "pins do not go first, even with the list ready");
            await tab.inPage(`
            cacheTest.hidden = true;
            document.dispatchEvent(new Event('visibilitychange'));
            return 'null';
        `);
            screen.release();
            await until(() => tab.shown("Foreground before pinned sessions"), "foreground rows");
            // Making the tab visible permits pin reads, so no allowed pin-read barrier exists while it is hidden.
            await new Promise((resolve) => setTimeout(resolve, 180));
            assert.equal(asked.length, 0, "hidden tabs do not start pin reads");
            await visible();
            await until(() => asked.length === 2, "first two pin reads");
            assert.deepEqual(
                asked.map(({ id, have }) => [id, have]),
                [
                    [one, undefined],
                    [two, undefined],
                ],
            );
            asked[0]!.release();
            await until(() => asked.length === 3, "third pin takes a free slot");
            assert.equal(asked[2]!.id, three);
            asked[1]!.release();
            asked[2]!.release();
            await until(
                async () => (await Promise.all(pins.map(tab.saved))).every(Boolean),
                "all three pins on the device",
            );
            assert.equal(most, 2);
            assert.ok(!tab.requests.some((url) => url.pathname === `/api/c/${denied}/first-view`));
            assert.ok(
                pins.every((id) => app.openRoom(id) === undefined),
                "read ahead creates no rooms or presence",
            );
            assert.deepEqual(
                [...app.clients].map((client) => client.conversationId),
                [shown],
            );
            await tab.shot("pins-ready");

            // Reload with the same pins; the requests should each name their base instead of downloading the transcript.
            await append(app, one, ["One new pinned row"]);
            await tab.inPage(`sessionStorage.removeItem('cache-test-hidden'); return 'null';`);
            await tab.page.navigate(`${tab.base}/s/${shown}`);
            await until(() => asked.length === 5, "two pin refreshes");
            assert.deepEqual(
                asked.slice(3).map(({ id }) => id),
                [one, two],
            );
            assert.ok(asked.slice(3).every(({ have }) => have !== undefined));
            asked[3]!.release();
            await until(() => asked.length === 6, "third pin refresh");
            assert.ok(asked[5]!.have);
            const refreshed = asked[3]!.result?.view;

            assert.ok(refreshed !== undefined && "orderFrom" in refreshed);
            assert.equal(refreshed.orderFrom, asked[3]!.have?.count);
            assert.equal(refreshed.entries.length, 1);
            await until(
                () =>
                    tab.inPage<boolean>(`
            const saved = await (await import('/session-cache.js')).read(${Number(one)}, false);
            return JSON.stringify([...saved.record.view.entries.values()].some((entry) => entry.text === 'One new pinned row'));
        `),
                "the refreshed pin is written back",
            );

            // Sign out with two reads still pending and the service worker unable to answer. Neither may hold
            // the sign-out open. Even if the server responses finish, nothing saves again.
            await tab.inPage(`
                ServiceWorkerContainer.prototype.getRegistration = () => new Promise(() => {});
                void (await import('/store.js')).signOut();

                return 'null';
            `);
            // Wait for the new app to start before importing its store. Importing during HTML parsing can fail
            // before the new document has an import map, leaving the app unable to load that module later.
            await until(
                () =>
                    tab
                        .inPage<boolean>(
                            `
            return JSON.stringify(location.pathname === '/' && globalThis.cacheTest !== undefined &&
                (await import('/store.js')).store.state.me === null);
        `,
                        )
                        .catch(() => false),
                "signed out",
            );
            asked[4]!.release();
            asked[5]!.release();
            await until(() => active === 0, "the outstanding server answers finished");
            assert.deepEqual(
                await tab.inPage(
                    `return JSON.stringify(await (await import('/session-cache.js')).list());`,
                ),
                [],
            );
            assert.equal(asked.length, 6);
            assert.equal(most, 2);
        } finally {
            screen.release();

            for (const ask of asked) {
                ask.release();
            }

            await tab.close();
        }
    },
);
