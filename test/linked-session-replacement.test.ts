import {
    addPerson,
    type App,
    cleanUp,
    context,
    lastText,
    newSession,
    openApp,
    owner,
    root,
    say,
    scriptedModel,
    until,
} from "./helpers.ts";
import assert from "node:assert/strict";
import { join } from "node:path";
import { after, afterEach, beforeEach, test } from "node:test";
import { setTimeout } from "node:timers/promises";
import type { ConversationId } from "@earendil-works/pi-durable";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai/providers/faux";
import type { AppEvents } from "../src/server/app-events.ts";

let app: App;
let data: string;

const model = () =>
    scriptedModel(async (request, options) => {
        const { text } = lastText(request);

        if (text.includes("Long task")) {
            await setTimeout(30_000, undefined, { signal: options?.signal });
        }

        return fauxAssistantMessage([fauxText(`echo: ${text}`)]);
    });

beforeEach(async () => {
    data = join(root, crypto.randomUUID());
    app = await openApp(model(), data);
});
afterEach(async () => {
    await app.close();
});
after(cleanUp);

async function lead(): Promise<ConversationId> {
    const id = await newSession(app);

    await say(app, id, "First message");

    return id;
}

async function undo(id: ConversationId): Promise<ConversationId> {
    const page = await (
        await app.conversation(id)
    ).entries({ order: "descending" }, 64, undefined, context);
    const entryId = Number(page.items.find((entry) => entry.kind === "pi.user")!.id);

    return (await app.commands.undo(id, owner(app), { entryId })).id;
}

function start(id: ConversationId, title = "Worker", report: "all" | "none" = "none") {
    return app.linkedSessions.start(
        id,
        { title, message: "Initial work", report },
        crypto.randomUUID(),
    );
}

async function exercise(id: ConversationId, worker: ConversationId, address: string) {
    const linked = app.linkedSessions.forExtension(() => false);

    assert.ok((await linked.list(id)).some((each) => each.address === address));
    await until(() => !app.isBusy(worker), "the first run to finish");
    await linked.send(id, { to: address, message: "Long task" }, "send work");
    await until(() => app.isBusy(worker), "the next run to start");
    assert.equal((await linked.stop(id, { to: address }, "stop work")).busy, true);
    await until(() => !app.isBusy(worker), "the next run to stop");
    assert.equal((await linked.archive(id, { to: address }, "archive worker")).archived, true);
    assert.equal(app.sessionMeta(worker)?.archived, true);
}

test("Undo moves the linked team to the replacement, including through a second Undo and a restart", async () => {
    const a = await lead();
    const { session, address } = await start(a);
    const replacements: AppEvents["session.replaced"][] = [];
    const stored: { archived?: boolean; lead?: number }[] = [];
    const events: string[] = [];

    app.events.on("session.replaced", (event) => {
        replacements.push(event);
        stored.push({
            archived: app.sessionMeta(event.from as ConversationId)?.archived,
            lead: app.sessionMeta(session)?.linkedFrom?.id,
        });
        events.push("replaced");
    });
    app.events.on("session.archived", () => events.push("archived"));
    await say(app, a, "Take this back");
    const b = await undo(a);

    assert.deepEqual(replacements, [{ from: a, to: b, by: owner(app).id }]);
    assert.deepEqual(stored, [{ archived: true, lead: b }]);
    assert.deepEqual(events, ["replaced", "archived"]);
    assert.deepEqual(await app.linkedSessions.list(a), []);
    await say(app, b, "Continue in the replacement");
    assert.deepEqual(
        (await app.linkedSessions.list(b)).map((row) => row.address),
        [address],
    );

    const second = await start(b, "Second worker");

    await say(app, b, "Take this back too");
    const c = await undo(b);

    assert.deepEqual(replacements, [
        { from: a, to: b, by: owner(app).id },
        { from: b, to: c, by: owner(app).id },
    ]);
    assert.equal(app.sessionMeta(session)?.linkedFrom?.report, "none");
    await app.close();
    app = await openApp(model(), data);
    await say(app, c, "Continue after the restart");
    assert.deepEqual(
        (await app.linkedSessions.list(c)).map((row) => row.address).sort(),
        [address, second.address].sort(),
    );
    await exercise(c, session, address);
});

test("plain archive keeps the team until the owner adopts a worker explicitly", async () => {
    const a = await lead();
    const b = await lead();
    const worker = await start(a);
    const other = await start(a, "Other worker");
    const linked = app.linkedSessions.forExtension(() => false);
    const replacements: AppEvents["session.replaced"][] = [];
    const moves: AppEvents["session.reparented"][] = [];

    app.events.on("session.replaced", (event) => replacements.push(event));
    app.events.on("session.reparented", (event) => moves.push(event));
    const request = { from: a, address: worker.address };
    const adopt = linked.adopt!;

    await assert.rejects(adopt(other.session, request, "not a lead"), { status: 409 });
    await assert.rejects(adopt(b, request, "live lead"), { status: 409 });
    await app.commands.updateSession(a, owner(app), { archived: true });
    assert.deepEqual(replacements, []);
    assert.deepEqual(moves, []);
    assert.deepEqual(await linked.list(b), []);
    assert.equal((await linked.list(a)).length, 2);
    await assert.rejects(adopt(other.session, request, "worker cannot adopt"), { status: 409 });
    const shared = await lead();

    await addPerson(app, "Destination only", "viewer", [String(shared)]);
    await assert.rejects(adopt(shared, request, "keep the worker private"), { status: 403 });
    const result = await adopt(b, request, "adopt worker");

    assert.deepEqual(result, { session: worker.session, address: worker.address });
    assert.deepEqual(await adopt(b, request, "adopt worker"), result);
    assert.deepEqual(moves, [
        { conversationId: worker.session, from: a, to: b, by: owner(app).id },
    ]);
    assert.deepEqual(replacements, []);
    assert.deepEqual(
        (await linked.list(a)).map((row) => row.address),
        [other.address],
    );
    await assert.rejects(linked.stop(a, { to: worker.address }, "no longer the lead"), {
        status: 404,
    });
    await exercise(b, worker.session, worker.address);
});

test("Undo does not give a guest access to a worker, and a guest who sees both teams cannot adopt", async () => {
    const a = await lead();
    const worker = await start(a);
    const { user: scoped } = await addPerson(app, "Lead only", "guest", [String(a)]);
    const linked = app.linkedSessions.forExtension(() => false);

    const promptAs = async (id: ConversationId, user: typeof scoped, text: string) => {
        const { submissionId } = await app.commands.submit(id, user, {
            text,
            requestId: crypto.randomUUID(),
        });

        await (await app.harness.submission(submissionId, context))!.wait(context);
    };

    await promptAs(a, scoped, "Work for me");
    assert.deepEqual(await linked.list(a), []);
    await say(app, a, "Take this back");
    await until(() => !app.isBusy(a), "the lead to finish");
    const b = await undo(a);

    await promptAs(b, scoped, "Work for me here too");
    assert.deepEqual(await linked.list(b), []);
    await assert.rejects(
        linked.send(b, { to: worker.address, message: "Hidden worker" }, "guest send"),
        { status: 404 },
    );
    await assert.rejects(linked.stop(b, { to: worker.address }, "guest stop"), { status: 404 });
    await assert.rejects(linked.archive(b, { to: worker.address }, "guest archive"), {
        status: 404,
    });

    const c = await lead();
    const { user: guest } = await addPerson(app, "Guest", "guest");

    await app.commands.updateSession(b, owner(app), { archived: true });
    await promptAs(c, guest, "Try to adopt");
    assert.ok(app.steeringUser(worker.session, guest.id));
    await assert.rejects(linked.adopt!(c, { from: b, address: worker.address }, "guest adopt"), {
        status: 403,
    });
    assert.equal(app.sessionMeta(worker.session)?.linkedFrom?.id, Number(b));
});
