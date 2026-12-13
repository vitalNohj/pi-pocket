import {
    addPerson,
    type App,
    cleanUp,
    context,
    lastText,
    modelTexts,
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
import type { User } from "../src/server/config.ts";
import {
    LinkedSessionCallsDoc,
    LinkedSessionPeersDoc,
    LinkedSessionReportsDoc,
} from "../src/server/docs.ts";
import { HttpError } from "../src/server/errors.ts";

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

async function promptAs(id: ConversationId, user: User, text: string): Promise<void> {
    const { submissionId } = await app.commands.submit(id, user, {
        text,
        requestId: crypto.randomUUID(),
    });

    await (await app.harness.submission(submissionId, context))!.wait(context);
}

async function reports(id: ConversationId): Promise<string[]> {
    return (await modelTexts(app, id)).filter(
        (text) => text.startsWith('"') && /Linked session \S+ finished its run/.test(text),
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

test("Undo in the worker keeps the lead's existing address for it", async () => {
    const id = await lead();
    const worker = await start(id);

    await until(() => !app.isBusy(worker.session), "the first run to finish");
    await say(app, worker.session, "Undo this message in the worker");
    const replacement = await undo(worker.session);

    assert.equal(app.sessionMeta(worker.session)?.archived, true);
    assert.equal(app.sessionMeta(replacement)?.linkedFrom?.id, id);
    await exercise(id, replacement, worker.address);
});

test("Undo retries the owed report at the new lead and recovers it once after a restart", async (t) => {
    const a = await lead();
    const { session } = await start(a, "Worker with reports", "all");

    await until(async () => (await reports(a)).length === 1, "the first report");
    await until(() => !app.isBusy(a), "the lead to finish");
    // A legacy delivery has only its submission to the old lead, under the requester at that time.
    await app.harness.commit(async (tx) => {
        (await tx.doc(LinkedSessionReportsDoc, session)).sent = [];
    }, context);
    const { user: guest } = await addPerson(app, "Next requester", "guest");

    await say(app, a, "Undo this, not the first report");

    const check = app.spend.check.bind(app.spend);
    const attempts = new Set<ConversationId>();
    const notices = t.mock.method(app, "notice");

    t.mock.method(app.spend, "check", (user: User, id: ConversationId) => {
        if (id === a || app.sessionMeta(id)?.forkedFrom?.id === Number(a)) {
            attempts.add(id);

            throw new HttpError(409, "Test: the lead cannot take the report yet.");
        }

        return check(user, id);
    });

    await promptAs(session, guest, "This result must follow the lead");
    assert.equal(app.attribution.requesterOf(session), guest.id);
    await until(
        () =>
            notices.mock.calls.some(
                ({ arguments: [, text] }) =>
                    typeof text === "string" && text.includes("its report waits"),
            ),
        "the second report to be owed",
    );
    const b = await undo(a);

    await until(() => attempts.has(b), "the owed report to retry at the new lead");
    assert.equal((await reports(b)).length, 1, "only the inherited report is present so far");
    await app.close();
    app = await openApp(model(), data);
    await until(async () => (await reports(b)).length >= 2, "the owed report after recovery");
    const delivered = await reports(b);

    assert.equal(delivered.length, 2);
    assert.ok(delivered[1]!.includes("This result must follow the lead"));
});

test("adoption delivers reports owed before archive and runs that finish while archived", async (t) => {
    const a = await lead();
    const b = await lead();
    const worker = await start(a, "Worker with reports", "all");

    await until(async () => (await reports(a)).length === 1, "the initial report");
    await until(() => !app.isBusy(a), "the first lead to finish");
    const check = app.spend.check.bind(app.spend);
    const notices = t.mock.method(app, "notice");

    t.mock.method(app.spend, "check", (user: User, id: ConversationId) => {
        if (id === a) {
            throw new HttpError(409, "Test: the lead cannot take the report yet.");
        }

        return check(user, id);
    });
    await say(app, worker.session, "Owed before archive");
    await until(
        () =>
            notices.mock.calls.some(
                ({ arguments: [, text] }) =>
                    typeof text === "string" && text.includes("its report waits"),
            ),
        "the first undelivered report to wait",
    );
    await app.commands.updateSession(a, owner(app), { archived: true });
    // A limit change retries the owed reports while the old lead is archived.
    await app.spend.setSessionBudget(owner(app), a, null);
    await say(app, worker.session, "Finished while archived");
    assert.equal((await reports(a)).length, 1);

    await app.linkedSessions.adopt(b, { from: a, address: worker.address }, "receive reports");
    await until(async () => (await reports(b)).length >= 2, "both undelivered reports");
    assert.deepEqual(
        (await reports(b)).map(
            (text) => /Owed before archive|Finished while archived/.exec(text)?.[0],
        ),
        ["Owed before archive", "Finished while archived"],
    );
});

test("adoption waits for the old lead's claimed stop to finish", async (t) => {
    const a = await lead();
    const b = await lead();
    const worker = await start(a);
    const linked = app.linkedSessions;

    await until(() => !app.isBusy(worker.session), "the first run to finish");
    await linked.send(a, { to: worker.address, message: "Long task" }, "long task before move");
    await until(() => app.isBusy(worker.session), "the old run to start");
    await app.commands.updateSession(a, owner(app), { archived: true });
    const afterClaim = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const abort = app.commands.abort.bind(app.commands);

    t.mock.method(app.commands, "abort", async (...args: Parameters<typeof abort>) => {
        if (args[0] === worker.session && args[2]?.by === "lead") {
            afterClaim.resolve();
            await finish.promise;
        }

        return abort(...args);
    });

    const stopping = linked.stop(a, { to: worker.address }, "old lead's stop");
    const request = { from: a, address: worker.address };

    try {
        await Promise.race([
            afterClaim.promise,
            stopping.then(() => assert.fail("stop finished too early")),
        ]);
        await assert.rejects(
            linked.adopt(b, request, "adopt after stop"),
            /Wait for the linked stop/,
        );
    } finally {
        finish.resolve();
    }

    assert.equal((await stopping).busy, true);
    await linked.adopt(b, request, "adopt after stop");
    await exercise(b, worker.session, worker.address);
});

test("retrying a linked stop only stops the jobs it first claimed", async (t) => {
    const a = await lead();
    const worker = await start(a);
    const linked = app.linkedSessions;
    const request = { to: worker.address };
    const startJob = () =>
        app.background.start(worker.session, {
            command: "exec tail -f /dev/null",
            notify: false,
            requestedBy: owner(app).id,
            quietMinutes: 0,
        });

    await until(() => !app.isBusy(worker.session), "the worker to finish");
    const first = await startJob();
    const stop = app.background.stop.bind(app.background);

    t.mock.method(
        app.background,
        "stop",
        async () => {
            throw new Error("Test: stopping the first job failed.");
        },
        { times: 1 },
    );

    try {
        await assert.rejects(
            linked.stop(a, request, "retry stop"),
            /stopping the first job failed/,
        );
        const later = await startJob();

        try {
            const result = await linked.stop(a, request, "retry stop");

            assert.deepEqual(
                result.jobs.map((job) => job.id),
                [first.id],
            );
            assert.equal(
                (await app.background.list(worker.session)).find((job) => job.id === later.id)
                    ?.status,
                "running",
            );
        } finally {
            await stop(worker.session, later.id);
        }
    } finally {
        await stop(worker.session, first.id);
    }
});

for (const newer of [false, true]) {
    test(`a linked stop replays after a lost abort reply, ${newer ? "with" : "without"} a newer run`, async (t) => {
        const a = await lead();
        const worker = await start(a);
        const linked = app.linkedSessions;
        const request = { to: worker.address };
        const abort = app.commands.abort.bind(app.commands);

        await until(() => !app.isBusy(worker.session), "the worker to finish the first run");
        await linked.send(a, { ...request, message: "Long task" }, "task to stop");
        await until(() => app.isBusy(worker.session), "the run to start");
        await linked.send(
            a,
            { ...request, message: "An order that waits", steer: false },
            "queued order",
        );
        t.mock.method(
            app.commands,
            "abort",
            async (...args: Parameters<typeof abort>) => {
                await abort(...args);

                throw new Error("Test: lost the stop reply after the abort.");
            },
            { times: 1 },
        );

        await assert.rejects(linked.stop(a, request, "lost stop"), /lost the stop reply/);
        await until(() => !app.isBusy(worker.session), "the stopped run to end");
        await app.close();
        app = await openApp(model(), data);

        if (newer) {
            await app.linkedSessions.send(
                a,
                { ...request, message: "Long task after restart" },
                "newer task",
            );
            await until(() => app.isBusy(worker.session), "the newer run to start");
        }

        assert.deepEqual(await app.linkedSessions.stop(a, request, "lost stop"), {
            busy: true,
            withdrawn: 1,
            jobs: [],
        });
        assert.equal(app.isBusy(worker.session), newer);

        if (newer) {
            await app.commands.abort(worker.session, owner(app));
        }
    });
}

test("a full receipt ledger keeps the claim for an in-flight linked stop", async (t) => {
    const a = await lead();
    const worker = await start(a);
    const linked = app.linkedSessions;
    const abort = app.commands.abort.bind(app.commands);
    const atAbort = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();

    await until(() => !app.isBusy(worker.session), "the worker to finish");
    await linked.send(a, { to: worker.address, message: "Long task" }, "task to stop");
    await until(() => app.isBusy(worker.session), "the run to start");
    await app.harness.commit(async (tx) => {
        const calls = await tx.doc(LinkedSessionCallsDoc, a);
        const at = app.now() + 60_000;

        // The next stop fills the ledger and is the oldest entry at the next insert.
        calls.items = Object.fromEntries(
            Array.from({ length: 999 }, (_, i) => [`saved:${i}`, { at }]),
        );
    }, context);
    t.mock.method(app.commands, "abort", async (...args: Parameters<typeof abort>) => {
        atAbort.resolve();
        await finish.promise;

        return abort(...args);
    });
    const stopping = linked.stop(a, { to: worker.address }, "stop with a full ledger");

    try {
        await Promise.race([
            atAbort.promise,
            stopping.then(() => assert.fail("stop finished early")),
        ]);
        await linked.reports(a, { take: true }, "new receipt");
    } finally {
        finish.resolve();
    }

    assert.deepEqual(await stopping, { busy: true, withdrawn: 0, jobs: [] });
    await until(() => !app.isBusy(worker.session), "the run to stop");
});

test("a linked stop fails if its run changes before the abort", async (t) => {
    const a = await lead();
    const worker = await start(a);
    const linked = app.linkedSessions;
    const request = { to: worker.address };
    const abort = app.commands.abort.bind(app.commands);
    const atAbort = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();

    await until(() => !app.isBusy(worker.session), "the worker to finish");
    await linked.send(a, { ...request, message: "Long task A" }, "task A");
    await until(() => app.isBusy(worker.session), "the first long run to start");
    t.mock.method(app.commands, "abort", async (...args: Parameters<typeof abort>) => {
        atAbort.resolve();
        await finish.promise;

        return abort(...args);
    });
    const stopping = linked.stop(a, request, "stop task A");
    const failure = assert.rejects(stopping, { status: 409, message: /run changed/ });

    try {
        await Promise.race([atAbort.promise, stopping]);
        await abort(worker.session, owner(app));
        await until(() => !app.isBusy(worker.session), "the first long run to end");
        await linked.send(a, { ...request, message: "Long task B" }, "task B");
        await until(() => app.isBusy(worker.session), "the second long run to start");
    } finally {
        finish.resolve();
    }

    await failure;
    await assert.rejects(linked.stop(a, request, "stop task A"), { status: 409 });
    assert.ok(app.isBusy(worker.session));
    await abort(worker.session, owner(app));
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

    // Access to both leads is not access to the worker or its reports from after the archive.
    const { user: reader } = await addPerson(app, "Both leads only", "viewer", [
        String(a),
        String(shared),
    ]);

    assert.ok(app.canSee(reader, a) && app.canSee(reader, shared));
    assert.equal(app.canSee(reader, worker.session), false);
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

test("adoption by session id finds the saved address of a direct worker", async () => {
    const from = await lead();
    const to = await lead();
    const anotherLead = await lead();
    const worker = await start(from);
    const otherWorker = await start(from, "Other worker");
    const adopt = app.linkedSessions.forExtension(() => false).adopt!;
    const request = { from, session: worker.session };
    const alias = `session-${crypto.randomUUID()}`;

    await app.harness.commit(async (tx) => {
        (await tx.doc(LinkedSessionPeersDoc, from)).peers[alias] = Number(worker.session);
    }, context);
    await app.commands.updateSession(from, owner(app), { archived: true });
    await app.commands.updateSession(anotherLead, owner(app), { archived: true });
    await assert.rejects(adopt(to, { ...request, from: anotherLead }, "wrong lead"), {
        status: 404,
    });
    await assert.rejects(
        // @ts-expect-error Test a call from JavaScript that gives both selectors.
        adopt(to, { ...request, address: worker.address }, "two selectors"),
        { status: 400 },
    );
    await assert.rejects(
        // @ts-expect-error Test a call from JavaScript that gives neither selector.
        adopt(to, { from }, "no selector"),
        { status: 400 },
    );
    const result = await adopt(to, request, "adopt by id");

    assert.deepEqual(result, { session: worker.session, address: alias });
    assert.deepEqual(await adopt(to, request, "adopt by id"), result);
    assert.deepEqual(await adopt(to, { from, address: worker.address }, "adopt by id"), result);
    assert.deepEqual(await adopt(to, { from, address: alias }, "adopt by id"), result);
    // Undo can retarget an address. An exact retry must still return the saved adoption, not use the new target.
    await app.harness.commit(async (tx) => {
        (await tx.doc(LinkedSessionPeersDoc, from)).peers[alias] = Number(otherWorker.session);
    }, context);
    assert.deepEqual(await adopt(to, { from, address: alias }, "adopt by id"), result);
    await assert.rejects(adopt(to, { from, session: otherWorker.session }, "adopt by id"), {
        status: 409,
    });
    // The old address is still recorded at the old lead. It no longer names a worker of that lead.
    await assert.rejects(adopt(to, request, "no longer its worker"), { status: 404 });
    await exercise(to, worker.session, result.address);
});

test("batch adoption moves all direct workers or none and replays in request order", async () => {
    const from = await lead();
    const to = await lead();
    const first = await start(from, "First worker");
    const second = await start(from, "Second worker");
    const linked = app.linkedSessions.forExtension(() => false);
    const adopt = linked.adopt!;
    const workers = [{ session: second.session }, { address: first.address }];
    const request = { from, workers };
    const moves: AppEvents["session.reparented"][] = [];
    const person = owner(app);

    app.events.on("session.reparented", (event) => moves.push(event));
    await app.commands.updateSession(from, person, { archived: true });
    await app.commands.updateSession(from, person, { archived: false });
    await assert.rejects(adopt(to, request, "batch"), { status: 409 });
    assert.equal(await adopt(to, { from, replayOnly: true }, "batch"), null);
    assert.equal(await adopt(to, { ...request, replayOnly: true }, "batch"), null);
    assert.deepEqual(await linked.list(to), []);
    assert.deepEqual(moves, []);

    await app.commands.updateSession(from, person, { archived: true });
    await assert.rejects(
        // @ts-expect-error A forwarded form value must not turn a read into a move.
        adopt(to, { ...request, replayOnly: "true" }, "batch"),
        { status: 400 },
    );
    await assert.rejects(adopt(to, { from, workers: [workers[0]!, { session: to }] }, "batch"), {
        status: 404,
    });
    assert.equal(app.sessionMeta(first.session)?.linkedFrom?.id, Number(from));
    assert.equal(app.sessionMeta(second.session)?.linkedFrom?.id, Number(from));
    assert.deepEqual(await linked.list(to), []);
    assert.deepEqual(moves, []);

    assert.deepEqual(await adopt(to, { from, workers: [] }, "empty batch"), []);
    assert.deepEqual(await adopt(to, { from, workers: [] }, "empty batch"), []);
    assert.deepEqual(await adopt(to, { from, replayOnly: true }, "empty batch"), []);
    await assert.rejects(adopt(to, request, "empty batch"), { status: 409 });
    assert.deepEqual(await linked.list(to), []);
    assert.deepEqual(moves, []);

    const result = await adopt(to, request, "batch");

    assert.deepEqual(
        result,
        [second, first].map(({ session, address }) => ({ session, address })),
    );
    assert.equal(app.sessionMeta(first.session)?.linkedFrom?.id, Number(to));
    assert.equal(app.sessionMeta(second.session)?.linkedFrom?.id, Number(to));
    assert.equal(moves.length, 2);
    assert.deepEqual(await adopt(to, request, "batch"), result);
    await assert.rejects(adopt(to, { from, workers: [...workers].reverse() }, "batch"), {
        status: 409,
    });
    await app.commands.updateSession(from, person, { archived: false });
    assert.deepEqual(await adopt(to, request, "batch"), result);
    assert.deepEqual(await adopt(to, { ...request, replayOnly: true }, "batch"), result);
    assert.equal(moves.length, 2, "replaying either way moves nothing");

    await app.close();
    app = await openApp(model(), data);
    assert.deepEqual(
        await app.linkedSessions.adopt(to, { from, replayOnly: true }, "batch"),
        result,
    );
});

test("batch adoption refuses a blocked computer on the old lead", async (t) => {
    const from = await lead();
    const to = await lead();
    const worker = await start(from);
    const steeringUser = app.steeringUser.bind(app);

    await app.commands.updateSession(from, owner(app), { archived: true });
    // The old lead is visible, but its computer no longer lets the owner steer it.
    t.mock.method(app, "steeringUser", (id: ConversationId, personId: string | undefined) =>
        id === from ? undefined : steeringUser(id, personId),
    );
    await assert.rejects(
        app.linkedSessions.adopt(
            to,
            { from, workers: [{ session: worker.session }] },
            "blocked lead",
        ),
        {
            status: 403,
        },
    );
    assert.equal(app.sessionMeta(worker.session)?.linkedFrom?.id, Number(from));
});

test("Undo does not give a guest access to a worker, and a guest who sees both teams cannot adopt", async () => {
    const a = await lead();
    const worker = await start(a);
    const { user: scoped } = await addPerson(app, "Lead only", "guest", [String(a)]);
    const linked = app.linkedSessions.forExtension(() => false);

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
    await assert.rejects(
        linked.adopt!(c, { from: b, session: worker.session }, "guest adopt by id"),
        {
            status: 403,
        },
    );
    await assert.rejects(
        linked.adopt!(c, { from: b, workers: [{ session: worker.session }] }, "guest batch"),
        {
            status: 403,
        },
    );
    await assert.rejects(linked.adopt!(c, { from: b, replayOnly: true }, "guest lookup"), {
        status: 403,
    });
    assert.equal(app.sessionMeta(worker.session)?.linkedFrom?.id, Number(b));
});
