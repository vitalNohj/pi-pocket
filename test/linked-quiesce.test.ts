// A lead stops a linked session for good and proves it (`linked-sessions.ts` `quiesce`, `quiescence`, `lift`): the
// fence holds on every path that would start work, the stops reach its run, queue, schedules and background commands,
// the read says what is left now, a repeat does nothing new, and a session beside it is untouched. Also the start's
// assignment and `find` (`LinkedSessionsApi.start` `assignment`, `find`, `assignment`).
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
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import type { ConversationId } from "@earendil-works/pi-durable";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai/providers/faux";
import { BackgroundDoc, ScheduleDoc, TurnsDoc } from "../src/server/docs.ts";
import { FENCED } from "../src/server/errors.ts";
import type { LinkedSessionsApi } from "../src/server/host.ts";

let app: App;
let data: string;

const model = () =>
    scriptedModel(async (request, options) => {
        const { text } = lastText(request as never);

        if (text.includes("LONG_TASK")) {
            await sleep(30_000, undefined, { signal: options?.signal });
        }

        return fauxAssistantMessage([fauxText(`echo: ${text}`)]);
    });

before(async () => {
    data = join(root, "quiesce-data");
    app = await openApp(model(), data);
    app.background.timing.grace = 300;
});
after(async () => {
    await app?.close();
    cleanUp();
});

/** What a drop-in module in `file` gets. */
const api = (file = "helper-runner.ts"): LinkedSessionsApi =>
    app.linkedSessions.forExtension(() => false, file, true);

/** A session where Pi works for the owner, with a linked session that answered its first message. */
async function team(message = "a task") {
    const lead = await newSession(app);

    await say(app, lead, "hello");
    const started = await api().start(lead, { title: "Helper", message }, crypto.randomUUID());

    return { lead, ...started };
}

const fenced = { status: 409, message: FENCED };

async function schedules(id: ConversationId) {
    return Object.values((await app.harness.snapshot(ScheduleDoc, id, context))?.items ?? {});
}

async function jobs(id: ConversationId) {
    return Object.values((await app.harness.snapshot(BackgroundDoc, id, context))?.items ?? {});
}

test("quiesce fences, cancels both kinds of schedule, stops a background command and the run, and reads quiet", async () => {
    const { lead, session, address } = await team("LONG_TASK");
    const person = owner(app);

    await until(() => app.isBusy(session), "the helper's run");
    await app.commands.schedule(session, person, { when: "every 20m ping", zone: "UTC" });
    await app.commands.schedule(session, person, { when: "in 10m once", zone: "UTC" });
    const job = await app.background.start(session, {
        command: "exec tail -f /dev/null",
        notify: true,
        requestedBy: person.id,
        quietMinutes: 0,
    });
    const before = await api().quiescence!(lead, { to: address });

    assert.equal(before.fenced, false);
    assert.equal(before.busy, true);
    assert.deepEqual(before.schedules, { oneShot: 1, repeating: 1 });
    assert.deepEqual(before.background, { running: 1 });
    assert.equal(before.quiet, false);

    const after = await api().quiesce!(lead, { to: address }, "quiesce");

    assert.deepEqual(after, {
        fenced: true,
        archived: true,
        busy: false,
        queued: 0,
        schedules: { oneShot: 0, repeating: 0 },
        background: { running: 0 },
        computer: { remote: false, online: true },
        tasks: 0,
        stopOwed: false,
        quiet: true,
    });
    assert.deepEqual(await schedules(session), []);
    assert.equal((await jobs(session)).find((each) => each.id === job.id)?.status, "stopped");
    assert.equal(app.sessionMeta(session)?.linkedFence?.by, person.id);
    // The read says the same later: nothing fires, nothing comes back.
    await sleep(300);
    assert.equal((await api().quiescence!(lead, { to: address })).quiet, true);
});

test("a fenced session refuses a new start from every path, and the fence holds across a restart until lifted", async () => {
    const { lead, session, address } = await team();
    const person = owner(app);

    await until(() => !app.isBusy(session), "the first answer");
    assert.equal((await api().quiesce!(lead, { to: address, archive: false }, "q")).quiet, true);
    assert.equal(app.sessionMeta(session)?.archived, undefined);

    // A person's message, a schedule from the Schedules sheet, Running now, the lead's send, and a continue.
    await assert.rejects(
        app.commands.submit(session, person, { text: "more", requestId: crypto.randomUUID() }),
        fenced,
    );
    await assert.rejects(
        app.commands.schedule(session, person, { when: "in 5m later", zone: "UTC" }),
        fenced,
    );
    await assert.rejects(
        app.background.start(session, { command: "true", requestedBy: person.id }),
        fenced,
    );
    await assert.rejects(
        api().send(lead, { to: address, message: "more work" }, crypto.randomUUID()),
        fenced,
    );
    await assert.rejects(app.commands.continueTurn(session, person, crypto.randomUUID()));
    assert.deepEqual(await schedules(session), []);
    assert.deepEqual(await jobs(session), []);

    // Bringing it back from the archive does not lift the fence; a restart keeps it.
    await app.commands.updateSession(session, person, { archived: false });
    await app.close();
    app = await openApp(model(), data);
    app.background.timing.grace = 300;
    assert.equal((await api().quiescence!(lead, { to: address })).fenced, true);
    await assert.rejects(
        app.commands.submit(session, owner(app), { text: "x", requestId: crypto.randomUUID() }),
        fenced,
    );

    const lifted = await api().lift!(lead, { to: address }, "lift");

    assert.equal(lifted.fenced, false);
    assert.equal(lifted.quiet, false, "quiet is only for a fenced session");
    await say(app, session, "back at work");
    // The same key lifts nothing again, and a quiesce key cannot be used for something else.
    assert.equal((await api().lift!(lead, { to: address }, "lift")).fenced, false);
    await assert.rejects(api().lift!(lead, { to: address }, "q"), /something else/);
});

test("a pending Interrupt is a task the read counts, and quiet waits until the stop ended it", async () => {
    const { lead, session, address } = await team("LONG_TASK");

    await until(() => app.isBusy(session), "the helper's run");
    // A person's Interrupt: a durable hand-over that holds its message until the run ends, outside the inbox.
    await app.commands.submit(session, owner(app), {
        text: "LONG_TASK instead",
        requestId: crypto.randomUUID(),
        mode: "interrupt",
    });
    const before = await api().quiescence!(lead, { to: address });

    assert.ok(before.tasks > 0, "the run and the hand-over are tasks");
    assert.equal(before.quiet, false);

    const after = await api().quiesce!(lead, { to: address, archive: false }, "quiesce");

    assert.equal(after.quiet, true);
    assert.equal(after.tasks, 0);
    assert.equal(after.busy, false);
    // The Interrupt's message did not start a run behind the fence.
    await sleep(300);
    assert.equal(app.isBusy(session), false);
});

test("a failed stop of what an ended command left keeps the stop owed, and lift refused, until it lands", async () => {
    const { lead, session, address } = await team();
    const person = owner(app);
    const job = await app.background.start(session, {
        command: "true",
        notify: false,
        requestedBy: person.id,
    });

    await until(
        async () => (await jobs(session)).every((each) => each.status !== "running"),
        "the command ended",
    );
    // What an ended command left running, as the records keep it.
    await app.commit(async (tx) => {
        (await tx.doc(BackgroundDoc, session)).items[job.id]!.left = [999_999_999];
    }, context);

    const stop = app.background.stop.bind(app.background);
    let fails = true;

    app.background.stop = async (...args: Parameters<typeof stop>) => {
        if (args[1] === job.id) {
            if (fails) {
                throw new Error("the computer did not answer");
            }

            await app.commit(async (tx) => {
                delete (await tx.doc(BackgroundDoc, session)).items[job.id]!.left;
            }, context);

            return undefined as never;
        }

        return stop(...args);
    };

    try {
        const owed = await api().quiesce!(
            lead,
            { to: address, archive: false, timeoutMs: 500 },
            "quiesce",
        );

        assert.equal(owed.quiet, false);
        await until(() => app.sessionMeta(session)?.linkedFence?.stopping === true, "owed");
        assert.equal((await api().quiescence!(lead, { to: address })).stopOwed, true);
        await assert.rejects(api().lift!(lead, { to: address }, "lift"), { status: 409 });

        // The same key again stops what is left: this time it lands.
        fails = false;
        const quiet = await api().quiesce!(lead, { to: address, archive: false }, "quiesce");

        assert.equal(quiet.quiet, true);
        assert.equal(app.sessionMeta(session)?.linkedFence?.stopping, undefined);
        assert.equal((await api().lift!(lead, { to: address }, "lift")).fenced, false);
    } finally {
        app.background.stop = stop;
    }
});

test("an ended command whose group still runs is not quiet until its stop ends the group", async () => {
    const { lead, session, address } = await team();
    const job = await app.background.start(session, {
        command: "exec tail -f /dev/null",
        notify: false,
        requestedBy: owner(app).id,
        quietMinutes: 0,
    });

    // Alive, and not a zombie waiting to be reaped: `ps` reads the same on Linux and macOS.
    const alive = (pid: number) => {
        try {
            const state = execFileSync("ps", ["-o", "stat=", "-p", String(pid)], {
                encoding: "utf8",
            });

            return state.trim() !== "" && !state.trim().startsWith("Z");
        } catch {
            return false;
        }
    };

    // Its record says it ended (a restart, a stop cut off), and no process left its group: `left` is empty.
    await app.commit(async (tx) => {
        const item = (await tx.doc(BackgroundDoc, session)).items[job.id]!;

        item.status = "exited";
        delete item.left;
    }, context);
    assert.equal(alive(job.pid), true);
    assert.deepEqual((await api().quiescence!(lead, { to: address })).background, { running: 1 });

    const quiet = await api().quiesce!(lead, { to: address, archive: false }, "quiesce");

    assert.equal(quiet.quiet, true);
    assert.deepEqual(quiet.background, { running: 0 });
    assert.equal(alive(job.pid), false);
});

test("a queued message is dropped, and one that would arrive while the fence holds is refused", async () => {
    const { lead, session, address } = await team("LONG_TASK");

    await until(() => app.isBusy(session), "the helper's run");
    await api().send(lead, { to: address, message: "queued", steer: false }, "queued");
    assert.equal((await api().quiescence!(lead, { to: address })).queued, 1);

    const quiet = await api().quiesce!(lead, { to: address }, "quiesce");

    assert.equal(quiet.queued, 0);
    assert.equal(quiet.quiet, true);
    await assert.rejects(
        api().send(lead, { to: address, message: "late" }, crypto.randomUUID()),
        fenced,
    );
});

test("the same key twice acts once, and a retry after a lost reply ends in the same state", async () => {
    const { lead, session, address } = await team();
    const person = owner(app);

    await until(() => !app.isBusy(session), "the first answer");
    const first = await api().quiesce!(lead, { to: address }, "once");
    const at = app.sessionMeta(session)?.linkedFence?.at;

    // Someone brings it back from the archive: the repeat archives nothing again, and fences nothing anew.
    await app.commands.updateSession(session, person, { archived: false });
    const again = await api().quiesce!(lead, { to: address }, "once");

    assert.equal(app.sessionMeta(session)?.linkedFence?.at, at);
    assert.equal(again.archived, false);
    assert.deepEqual({ ...again, archived: true }, first);
    // Another call's key is another call: it archives again.
    assert.equal((await api().quiesce!(lead, { to: address }, "twice")).archived, true);
    // After a lift and a new fence, the first call's key only reads: it owes no stops for a fence it did not make.
    await api().lift!(lead, { to: address }, "lift-once");
    await api().quiesce!(lead, { to: address }, "thrice");

    const fence = app.sessionMeta(session)?.linkedFence;
    let resumed = false;
    const abort = app.commands.abort.bind(app.commands);

    app.commands.abort = async (...args) => {
        resumed = true;

        return abort(...args);
    };

    try {
        assert.equal((await api().quiesce!(lead, { to: address }, "once")).fenced, true);
    } finally {
        app.commands.abort = abort;
    }

    assert.deepEqual(app.sessionMeta(session)?.linkedFence, fence);
    assert.equal(resumed, false);
    // A key that already archived cannot fence.
    await app.linkedSessions.archive(lead, { to: address }, "archive-key");
    await assert.rejects(api().quiesce!(lead, { to: address }, "archive-key"), /something else/);
});

test("a session beside it, in the same folder and with the same lead, is untouched", async () => {
    const { lead, session, address } = await team();
    const beside = await api().start(
        lead,
        { title: "Beside", message: "LONG_TASK" },
        crypto.randomUUID(),
    );
    const person = owner(app);

    await until(() => app.isBusy(beside.session), "the other helper's run");
    await app.commands.schedule(beside.session, person, { when: "every 20m ping", zone: "UTC" });
    const job = await app.background.start(beside.session, {
        command: "exec tail -f /dev/null",
        notify: false,
        requestedBy: person.id,
    });

    assert.equal(app.cwdOf(session), app.cwdOf(beside.session));
    assert.equal((await api().quiesce!(lead, { to: address }, "quiesce")).quiet, true);
    const other = await api().quiescence!(lead, { to: beside.address });

    assert.equal(other.fenced, false);
    assert.equal(other.busy, true);
    assert.deepEqual(other.schedules, { oneShot: 0, repeating: 1 });
    assert.deepEqual(other.background, { running: 1 });
    assert.equal(app.sessionMeta(beside.session)?.archived, undefined);
    await app.background.stop(beside.session, job.id);
    await api().quiesce!(lead, { to: beside.address }, "beside");
});

test("who could not archive the session cannot quiesce it, and only its lead may", async () => {
    const { lead, session, address } = await team();
    const sibling = await api().start(lead, { title: "Sibling", message: "a task" }, "sibling");

    await until(() => !app.isBusy(session), "the first answer");

    // The checks of archive: plan mode in the lead refuses it, as archive is refused.
    await app.commands.setPlan(lead, owner(app), true);
    await assert.rejects(
        app.linkedSessions.archive(lead, { to: address }, crypto.randomUUID()),
        /plan mode/,
    );
    await assert.rejects(api().quiesce!(lead, { to: address }, crypto.randomUUID()), /plan mode/);
    await app.commands.setPlan(lead, owner(app), false);

    // Someone else holds the wheel in the helper: archive and quiesce both wait for the turn.
    const driver = (await addPerson(app, "Quiesce driver", "guest")).user;

    await app.harness.commit(async (tx) => {
        Object.assign(await tx.doc(TurnsDoc, session), { on: true, driver: driver.id, asks: [] });
    }, context);
    await assert.rejects(api().quiesce!(lead, { to: address }, crypto.randomUUID()), /driving/);
    await app.harness.commit(async (tx) => {
        Object.assign(await tx.doc(TurnsDoc, session), { on: false, driver: undefined, asks: [] });
    }, context);

    // Not the helper itself, nor a sibling.
    const peers = await app.linkedSessions.list(session);
    const toLead = peers.find((each) => each.title === app.sessionMeta(lead)?.title)!;
    const toSibling = peers.find((each) => each.address !== toLead.address)!;

    await assert.rejects(
        api().quiesce!(session, { to: toLead.address }, crypto.randomUUID()),
        /Only the current lead/,
    );
    await assert.rejects(
        api().quiesce!(session, { to: toSibling.address }, crypto.randomUUID()),
        /Only the current lead/,
    );
    assert.equal(app.sessionMeta(lead)?.linkedFence, undefined);
    assert.equal(app.sessionMeta(sibling.session)?.linkedFence, undefined);
    assert.equal(app.sessionMeta(session)?.linkedFence, undefined);
    await assert.rejects(
        api().quiesce!(lead, { to: address, timeoutMs: 90_000 }, crypto.randomUUID()),
        /timeoutMs/,
    );
});

test("a start's assignment is saved with the helper, read only by its extension, and find gives it back by key", async () => {
    const lead = await newSession(app);

    await say(app, lead, "hello");
    const assignment = { role: "reviewer", tools: ["read"] };
    const started = await api("roles.ts").start(
        lead,
        { title: "Reviewer", message: "review", assignment },
        "reviewer",
    );

    assert.deepEqual(api("roles.ts").assignment!(started.session), assignment);
    assert.equal(api("other.ts").assignment!(started.session), undefined);
    assert.deepEqual(app.sessionMeta(started.session)?.linkedAssignment, {
        by: "roles.ts",
        value: assignment,
    });

    // Plan mode keeps a start replay from sending, but never find from reading.
    await app.commands.setPlan(lead, owner(app), true);
    assert.deepEqual(await api().find!(lead, "reviewer"), {
        session: started.session,
        address: started.address,
    });
    assert.equal(await api().find!(lead, "no such key"), undefined);
    await app.commands.setPlan(lead, owner(app), false);

    await assert.rejects(
        api().start(lead, { message: "big", assignment: "x".repeat(5000) }, "too big"),
        { status: 413 },
    );
    assert.equal(await api().find!(lead, "too big"), undefined);
    // The assignment stays across a restart.
    await app.close();
    app = await openApp(model(), data);
    app.background.timing.grace = 300;
    assert.deepEqual(api("roles.ts").assignment!(started.session), assignment);
});

test("a helper's assignment is in place the moment it is seen, and two started at once are never confused", async () => {
    const lead = await newSession(app);

    await say(app, lead, "hello");
    // Read the first moment a session exists anywhere: before any input can reach it.
    const seen = new Map<number, unknown>();
    const off = app.events.on("session.created", (event) => {
        seen.set(
            event.conversationId,
            api("roles.ts").assignment!(event.conversationId as unknown as ConversationId),
        );
    });

    try {
        const [one, two] = await Promise.all([
            api("roles.ts").start(
                lead,
                { title: "Helper", message: "go", assignment: { n: 1 } },
                "helper-one",
            ),
            api("roles.ts").start(
                lead,
                { title: "Helper", message: "go", assignment: { n: 2 } },
                "helper-two",
            ),
        ]);

        assert.notEqual(one.session, two.session);
        assert.deepEqual(seen.get(Number(one.session)), { n: 1 });
        assert.deepEqual(seen.get(Number(two.session)), { n: 2 });
        assert.deepEqual(await api().find!(lead, "helper-one"), {
            session: one.session,
            address: one.address,
        });
        assert.deepEqual(await api().find!(lead, "helper-two"), {
            session: two.session,
            address: two.address,
        });
    } finally {
        off();
    }
});
