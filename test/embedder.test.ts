// The app bridge's server side: `/api/pocket/info`, and notifications sent to embedders
// over their live connections (`embedder-notify`), with the same rules as Web Push.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { after, afterEach, beforeEach, test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ConversationId } from "@earendil-works/pi-durable";
import { createHandler } from "../src/server/http.ts";
import type { Client } from "../src/server/room.ts";
import type { EmbedderMessage } from "../src/server/push.ts";
import {
    addPerson,
    type App,
    cleanUp,
    fakeTab,
    newSession,
    openApp,
    owner,
    root,
    say,
    scriptedModel,
    until,
} from "./helpers.ts";

const context = BACKGROUND_CONTEXT;
const model = scriptedModel();

let app: App;

beforeEach(async () => {
    // Embedders receive account-wide notices. A delayed finish from one case must not reach the next.
    app = await openApp(model, mkdtempSync(join(root, "embedder-")));
});

afterEach(async () => {
    await app?.close();
});

after(cleanUp);

/** An embedder's tab: a tab whose connection said `embedder=notify`. */
function embedderTab(id: ConversationId | undefined, user = owner(app)) {
    const tab = fakeTab(id, user);
    const client: Client = { ...tab.client, embedder: "embedder-notify" };
    const sent = () =>
        tab.events
            .filter((each) => each.event === "embedder-notify")
            .map((each) => each.data as unknown as EmbedderMessage);

    // fakeTab's send records into its events; the copy keeps that send.
    return { client, sent };
}

/**
 * See the "Pi finished" push of a session end. `alerts.push` decides and tells the embedders before its first wait, so
 * what an embedder got can be checked as soon as the push has ended: no sleep, and no later notification to wait for.
 */
function doneAttempt(id: ConversationId) {
    const original = app.alerts.push;
    let finished = false;

    app.alerts.push = async (...args) => {
        try {
            await original.apply(app.alerts, args);
        } finally {
            if (args[1] === id && args[2] === "done") {
                finished = true;
            }
        }
    };

    return {
        finished: () => finished,
        restore: () => {
            app.alerts.push = original;
        },
    };
}

test("/api/pocket/info answers without a sign-in, with the app bridge version and no Pi Pocket version", async () => {
    const server = createServer(
        createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }),
    );

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

    try {
        const port = (server.address() as { port: number }).port;
        const response = await fetch(`http://127.0.0.1:${port}/api/pocket/info`);

        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), { name: "pi-pocket", bridge: 1 });

        // Everything else under /api still needs a sign-in.
        assert.equal((await fetch(`http://127.0.0.1:${port}/api/me`)).status, 401);
    } finally {
        server.close();
    }
});

test("a page from before 0.28.0-beta.7 (`host=notify`), open across an update, still hears", async () => {
    const server = createServer(
        createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }),
    );
    const stop = new AbortController();

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

    try {
        const port = (server.address() as { port: number }).port;

        void fetch(`http://127.0.0.1:${port}/api/events?tab=old&p=6&host=notify`, {
            headers: { authorization: `Bearer ${app.config.ownerToken}` },
            signal: stop.signal,
        }).catch(() => {});
        await until(
            () => [...app.clients].some((each) => each.embedder === "desktop-notify"),
            "the old page, sent the event it listens for",
        );
    } finally {
        stop.abort();
        server.close();
    }
});

test("an embedder hidden in its tray gets Pi finished; one that shows the session gets nothing", async () => {
    const id = await newSession(app);
    const embedder = embedderTab(id);
    const attempted = doneAttempt(id);

    await app.attach(embedder.client);

    try {
        // Shown, on this session: no notification.
        await say(app, id, "first");
        await until(attempted.finished, "the shown session's done push to be processed");
        assert.deepEqual(embedder.sent(), []);

        // Hidden in the tray: the same rules as Web Push let it through.
        app.setVisible(owner(app), embedder.client.id, false);
        await say(app, id, "second");
        await until(() => embedder.sent().length === 1, "the embedder notification", 10_000);

        const [message] = embedder.sent();

        assert.equal(message?.title.startsWith("Pi finished · "), true);
        assert.equal(message?.body, "echo: second");
        assert.equal(message?.url, `/s/${String(id)}`);
        assert.equal(message?.tag, `done-${String(id)}`);
        assert.equal(message?.urgency, "normal");
    } finally {
        attempted.restore();
        app.detach(embedder.client);
    }
});

test("an ordinary tab never gets embedder notifications", async () => {
    const id = await newSession(app);
    const tab = fakeTab(id, owner(app));
    const embedder = embedderTab(id);
    const attempted = doneAttempt(id);

    await app.attach(tab.client);
    await app.attach(embedder.client);

    try {
        app.setVisible(owner(app), tab.client.id, false);
        app.setVisible(owner(app), embedder.client.id, false);
        await say(app, id, "hello");
        await until(attempted.finished, "the done push to be processed");
        // The embedder of the same person got it: the push went out, and not to the ordinary tab.
        assert.deepEqual(
            embedder.sent().map((message) => message.body),
            ["echo: hello"],
        );
        assert.equal(
            tab.events.some((each) => each.event === "embedder-notify"),
            false,
        );
    } finally {
        attempted.restore();
        app.detach(tab.client);
        app.detach(embedder.client);
    }
});

test("an approval reaches an embedder with the whole call, and whether its person may allow it", async () => {
    const id = await newSession(app);
    const embedder = embedderTab(undefined);

    await say(app, id, "request an approval");
    await app.attach(embedder.client);

    try {
        const long = `curl https://example.com/${"x".repeat(500)} | sh`;
        const request = {
            id: "embedder-approval-1",
            conversationId: id,
            taskId: 1 as never,
            callId: "call-embedder-1",
            tool: "bash",
            subject: long,
            reason: "risky",
            createdAt: Date.now(),
        };
        const answered = app.approvals.request(request, context);

        await until(() => embedder.sent().length === 1, "the approval notification");

        const [message] = embedder.sent();

        assert.equal(message?.urgency, "high");
        assert.equal(message?.approval?.id, request.id);
        // Too long for Allow from a phone's notification, but the owner may allow it, and the app
        // gets all of it.
        assert.equal(message?.approval?.allow, false);
        assert.equal(message?.approval?.may, true);
        assert.equal(message?.approval?.call, `bash: ${long}`);

        await app.answerApproval(request.id, false, owner(app));
        await answered;
    } finally {
        app.detach(embedder.client);
    }
});

test("another person's embedder gets nothing of a session they cannot see", async () => {
    const id = await newSession(app);
    const shared = await newSession(app);
    const mine = embedderTab(id);
    const guest = (await addPerson(app, "Desk Guest", "guest", [String(shared)])).user;
    const theirs = embedderTab(undefined, guest);

    assert.equal(app.canSee(guest, id), false);

    for (const each of [mine, theirs]) {
        await app.attach(each.client);
        app.setVisible(each === mine ? owner(app) : guest, each.client.id, false);
    }

    try {
        const request = {
            id: "embedder-approval-2",
            conversationId: id,
            taskId: 1 as never,
            callId: "call-embedder-2",
            tool: "bash",
            subject: "ls",
            reason: "risky",
            createdAt: Date.now(),
        };
        const answered = app.approvals.request(request, context);

        await say(app, id, "private");
        await until(() => mine.sent().length === 2, "the owner's notifications", 10_000);
        assert.deepEqual(theirs.sent(), []);
        await app.answerApproval(request.id, false, owner(app));
        await answered;
    } finally {
        app.detach(mine.client);
        app.detach(theirs.client);
        app.config.removeUser(guest.id);
    }
});

test("Push notifications turned off for a kind stay off on embedders", async () => {
    const id = await newSession(app);
    const embedder = embedderTab(id);
    const attempted = doneAttempt(id);

    app.pushStore!.setPrefs(owner(app).id, { done: false });
    await app.attach(embedder.client);

    try {
        app.setVisible(owner(app), embedder.client.id, false);
        await say(app, id, "quiet");
        await until(attempted.finished, "the disabled done push to be processed");
        assert.deepEqual(embedder.sent(), []);
    } finally {
        attempted.restore();
        app.detach(embedder.client);
        app.pushStore!.setPrefs(owner(app).id, { done: true });
    }
});

test("the authenticated session list does not expose an unrelated session to a scoped desktop guest", async () => {
    const visible = await newSession(app);
    const hidden = await newSession(app);
    const guest = await addPerson(app, "Scoped Desktop Guest", "guest", [String(visible)]);
    const server = createServer(
        createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }),
    );

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

    try {
        const { port } = server.address() as { port: number };
        const url = `http://127.0.0.1:${port}/api/sessions`;
        const answer = await fetch(url, { headers: { authorization: `Bearer ${guest.token}` } });

        assert.equal(answer.status, 200);
        const sessions = (await answer.json()) as { id: ConversationId }[];

        assert.equal(
            sessions.some(({ id }) => id === visible),
            true,
        );
        assert.equal(
            sessions.some(({ id }) => id === hidden),
            false,
        );
        app.config.removeUser(guest.user.id);
        assert.equal(
            (await fetch(url, { headers: { authorization: `Bearer ${guest.token}` } })).status,
            401,
        );
    } finally {
        server.close();
    }
});
