// `ConversationWebRequest.streamModel`: one streamed model call from a conversation route, for the person who asked,
// on the source's model or one the owner allows, with the checks and the spend of a message of theirs.
import {
    addPerson,
    answerRequests,
    type App,
    approveSession,
    cleanUp,
    context,
    lastText,
    newSession,
    openApp,
    owner,
    recordCost,
    root,
    scriptedModel,
    until,
} from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { type ConversationId, UsageDoc } from "@earendil-works/pi-durable";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai/providers/faux";
import { TurnsDoc } from "../src/server/docs.ts";
import type { FolderRequestView } from "../src/server/folder-requests.ts";
import { createHandler } from "../src/server/http.ts";
import type { ModelStreamResult } from "../src/server/host.ts";

let app: App;
let server: Server;
let base = "";
/** What the model was asked last: its system prompt and the newest message. */
let asked: { system?: string; text: string; messages: number } | undefined;
const kept = globalThis as unknown as { keptStream?: (request: unknown) => Promise<unknown> };
/** A call that asks "hold" waits for this to open: it runs as long as a test needs. */
let opened: Promise<void> = Promise.resolve();

let open = () => {};

before(async () => {
    const data = join(root, "data");
    const extensions = join(data, "extensions");

    mkdirSync(extensions, { recursive: true });
    writeFileSync(
        join(extensions, "talk.ts"),
        `/** Talk test routes. */
export default (_host, web) => {
    web.conversationRoute("POST", "say/:source", async (req) => {
        const stream = await req.streamModel(req.body);
        const pieces = [];

        for await (const piece of stream) {
            pieces.push(piece);
        }

        return { model: stream.model, pieces, done: await stream.done };
    }, { conversation: "source", access: "steer" });
    web.conversationRoute("POST", "streamed/:source", async (req) => {
        const stream = await req.streamModel(req.body);
        const encoder = new TextEncoder();

        return new Response(new ReadableStream({
            async start(controller) {
                for await (const piece of stream) {
                    controller.enqueue(encoder.encode(piece));
                }

                controller.close();
            },
        }), { headers: { "content-type": "text/plain" } });
    }, { conversation: "source", access: "steer" });
    web.conversationRoute("POST", "keep/:source", async (req) => {
        globalThis.keptStream = (body) => req.streamModel(body);

        return {};
    }, { conversation: "source", access: "steer" });
};
`,
    );
    app = await openApp(
        scriptedModel(async (request) => {
            const last = lastText(request as never);
            // The system prompt comes as a system message first (Pi AI's transcript context).
            const system = request.messages.find(
                (message) => (message.role as string) === "system",
            ) as { content: string | { text?: string }[] } | undefined;
            const others = request.messages.filter(
                (message) => (message.role as string) !== "system",
            );

            asked = {
                ...(system === undefined
                    ? {}
                    : {
                          system:
                              typeof system.content === "string"
                                  ? system.content
                                  : system.content.map((part) => part.text ?? "").join(""),
                      }),
                text: last.text,
                messages: others.length,
            };

            if (last.text === "fail") {
                return fauxAssistantMessage([], {
                    stopReason: "error",
                    errorMessage: "upstream refused key sk-secret-123",
                });
            }

            if (last.text === "hold") {
                await opened;

                return fauxAssistantMessage([fauxText("Held.")]);
            }

            return fauxAssistantMessage([fauxText(`You said ${last.text}. That is all.`)]);
        }),
        data,
    );
    await app.setExtensionEnabled(owner(app), "talk.ts", true);
    server = createServer(
        createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }),
    );
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/x/talk`;
});

after(async () => {
    server?.closeAllConnections();
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    await app?.close();
    cleanUp();
    delete kept.keptStream;
});

async function say(
    id: ConversationId,
    body: unknown,
    token = app.config.ownerToken,
    path = "say",
): Promise<{ status: number; data: Record<string, unknown> & { error?: string } }> {
    const response = await fetch(`${base}/${path}/${id}`, {
        method: "POST",
        headers: {
            authorization: `Bearer ${token}`,
            "x-pocket": "1",
            "content-type": "application/json",
        },
        body: JSON.stringify(body),
    });

    return { status: response.status, data: (await response.json()) as never };
}

const hello = { messages: [{ role: "user", text: "hello" }] };

test("streams the source's model's answer, counts its cost, and leaves the transcript alone", async () => {
    const id = await newSession(app);
    const before = (await app.harness.conversation(id, context))!;
    const entries = (await before.entries({}, 100, undefined, context)).items.length;
    const { status, data } = await say(id, {
        system: "Speak briefly.",
        messages: [
            { role: "user", text: "first" },
            { role: "assistant", text: "an answer" },
            { role: "user", text: "hello" },
        ],
    });

    assert.equal(status, 200, JSON.stringify(data));
    assert.equal(data.model, "faux/faux-1");
    assert.equal((data.pieces as string[]).join(""), "You said hello. That is all.");
    assert.deepEqual(data.done, {
        text: "You said hello. That is all.",
        model: "faux/faux-1",
        stopReason: "stop",
    } satisfies ModelStreamResult);
    assert.deepEqual(asked, { system: "Speak briefly.", text: "hello", messages: 3 });

    const usage = await app.harness.snapshot(UsageDoc, id, context);

    assert.ok(usage?.models["faux/faux-1"] !== undefined, "the call's usage is the session's");
    assert.equal(
        (await before.entries({}, 100, undefined, context)).items.length,
        entries,
        "nothing goes into the transcript",
    );
});

test("a Response streams the text after the handler returned", async () => {
    const id = await newSession(app);
    const response = await fetch(`${base}/streamed/${id}`, {
        method: "POST",
        headers: {
            authorization: `Bearer ${app.config.ownerToken}`,
            "x-pocket": "1",
            "content-type": "application/json",
        },
        body: JSON.stringify(hello),
    });

    assert.equal(response.status, 200);
    assert.equal(await response.text(), "You said hello. That is all.");
});

test("a provider's error comes back with hidden values hidden", async () => {
    const id = await newSession(app);
    const remove = app.hidden.add({ value: "sk-secret-123", label: "KEY" });

    try {
        const { status, data } = await say(id, { messages: [{ role: "user", text: "fail" }] });

        assert.equal(status, 200, JSON.stringify(data));

        const done = data.done as ModelStreamResult;

        assert.equal(done.stopReason, "error");
        assert.ok(!JSON.stringify(data).includes("sk-secret-123"), JSON.stringify(data));
        assert.match(done.error!, /upstream refused key \[KEY\]/);
    } finally {
        remove();
    }
});

test("hidden values never reach the model", async () => {
    const id = await newSession(app);
    const remove = app.hidden.add({ value: "sk-secret-123", label: "KEY" });

    try {
        const { status } = await say(id, {
            system: "The key is sk-secret-123.",
            messages: [{ role: "user", text: "use sk-secret-123" }],
        });

        assert.equal(status, 200);
        assert.ok(!asked!.text.includes("sk-secret-123"), asked!.text);
        assert.ok(!String(asked!.system).includes("sk-secret-123"), String(asked!.system));
    } finally {
        remove();
    }
});

test("only the source's model or one on the owner's list", async (t) => {
    const id = await newSession(app);

    t.after(() => app.setSubagentModels(owner(app), []));

    const other = await say(id, { ...hello, model: "faux/faux-2" });

    assert.equal(other.status, 403);
    assert.match(other.data.error!, /not allowed here/);

    await app.setSubagentModels(owner(app), ["faux/faux-2"]);
    const listed = await say(id, { ...hello, model: "faux/faux-2" });

    assert.equal(listed.status, 200, JSON.stringify(listed.data));
    assert.equal(listed.data.model, "faux/faux-2");

    const unknown = await say(id, { ...hello, model: "faux/none" });

    assert.equal(unknown.status, 403);
});

test("bad requests are refused before any model call", async () => {
    const id = await newSession(app);

    asked = undefined;

    for (const body of [
        {},
        { messages: [] },
        { messages: [{ role: "assistant", text: "last" }] },
        { messages: [{ role: "system", text: "x" }] },
        { messages: [{ role: "user", text: 1 }] },
        { ...hello, maxTokens: 0 },
        { ...hello, maxTokens: 9000 },
        { ...hello, thinking: "loud" },
        { messages: [{ role: "user", text: "x".repeat(200_001) }] },
    ]) {
        const { status } = await say(id, body);

        assert.equal(status, 400, JSON.stringify(body).slice(0, 80));
    }

    assert.equal(asked, undefined);
});

test("refuses a viewer, a person without the wheel, and a spent session", async (t) => {
    const id = await newSession(app);
    const viewer = await addPerson(app, "Viewer", "viewer");

    t.after(() => app.config.removeUser(viewer.user.id));
    // A `steer` route is not there for a viewer at all.
    assert.equal((await say(id, hello, viewer.token)).status, 404);

    await recordCost(app, id, 0.02);
    await until(() => app.spend.sessionSpent(id) >= 0.02, "the spend");
    await app.spend.setSessionBudget(owner(app), id, 0.01);
    const spent = await say(id, hello);

    assert.equal(spent.status, 409);
    assert.match(spent.data.error!, /spend limit/);
    await app.spend.setSessionBudget(owner(app), id, null);

    const driver = await addPerson(app, "Driver", "guest");

    t.after(() => app.config.removeUser(driver.user.id));
    await app.harness.commit(async (tx) => {
        Object.assign(await tx.doc(TurnsDoc, id), { on: true, driver: driver.user.id, asks: [] });
    }, context);
    const wheel = await say(id, hello);

    assert.equal(wheel.status, 409);
    assert.match(wheel.data.error!, /wheel/);
});

test("one call at a time for a person and for a session, so calls side by side cannot pass a spend limit together", async (t) => {
    const id = await newSession(app);

    opened = new Promise((resolve) => (open = resolve));
    t.after(() => open());

    const first = fetch(`${base}/streamed/${id}`, {
        method: "POST",
        headers: {
            authorization: `Bearer ${app.config.ownerToken}`,
            "x-pocket": "1",
            "content-type": "application/json",
        },
        body: JSON.stringify({ messages: [{ role: "user", text: "hold" }] }),
    });
    const started = await first;

    assert.equal(started.status, 200);

    const second = await say(id, hello);

    assert.equal(second.status, 429);
    assert.match(second.data.error!, /one call at a time/);

    // The person's own limit covers every session: a call of theirs in another session waits too.
    const other = await newSession(app);

    assert.equal((await say(other, hello)).status, 429, "the person's limit holds across sessions");

    // And a session's limit covers every person: another person in the same session waits.
    const member = await addPerson(app, "Member", "guest");

    try {
        await app.commands.shareSession(id, owner(app), [member.user.id]);
        approveSession(app, id, member.user);

        const theirs = await say(id, hello, member.token);

        assert.equal(theirs.status, 429, JSON.stringify(theirs.data));
    } finally {
        app.config.removeUser(member.user.id);
    }

    // The first call is held until now: everything above ran while it held its slots.
    open();
    assert.equal(await started.text(), "Held.");
    await until(async () => (await say(id, hello)).status === 200, "a call after the first ended");
    assert.equal((await say(other, hello)).status, 200);
});

test("a call kept after its request ended is refused", async () => {
    const id = await newSession(app);
    const { status } = await say(id, {}, app.config.ownerToken, "keep");

    assert.equal(status, 200);
    await assert.rejects(kept.keptStream!(hello), /ended/);
});

test("a session whose approval ended asks for a renewal first, and makes no call when it is refused", async (t) => {
    const id = await newSession(app);
    const guest = await addPerson(app, "Guest", "guest");
    const denied: FolderRequestView[] = [];
    const stopAnswering = answerRequests(app, () => false, denied);

    t.after(() => {
        stopAnswering();
        app.config.removeUser(guest.user.id);
    });
    // Not "never", which the test helpers allow at once: the owner is asked, and says no.
    app.config.updateUser(guest.user.id, { approvalDays: 7 });
    await app.commands.shareSession(id, owner(app), [guest.user.id]);
    approveSession(app, id, guest.user);
    app.folderApprovals.revoke(String(id), true);
    assert.equal(app.policy.steer(guest.user, String(id)), "locked");
    asked = undefined;
    const { status, data } = await say(id, hello, guest.token);

    assert.equal(status, 403, JSON.stringify(data));
    assert.deepEqual(
        denied.map(({ kind, session }) => ({ kind, session })),
        [{ kind: "renew", session: String(id) }],
    );
    assert.equal(asked, undefined, "no model call");
});
