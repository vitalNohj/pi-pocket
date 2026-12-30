// Running now: what is at work in each session, from the task graph, as each person may see it.
import {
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
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { LiveDoc, type ConversationId, type TaskId } from "@earendil-works/pi-durable";
import { SubagentsDoc, SurfacesDoc } from "../src/server/docs.ts";
import { runningBoard, runningNow } from "../src/server/running.ts";

/** Asked to wait, the model runs a slow command; then it answers. */
const route: FauxResponseStep = (request) => {
    const { role, text } = lastText(request as never);

    if (role === "toolResult") {
        return fauxAssistantMessage([fauxText("done waiting")]);
    }

    if (text.endsWith("wait a bit")) {
        return fauxAssistantMessage([fauxToolCall("bash", { command: "sleep 1.5" })], {
            stopReason: "toolUse",
        });
    }

    return fauxAssistantMessage([fauxText(`echo: ${text}`)]);
};

let app: App;

before(async () => {
    app = await openApp(scriptedModel(route));
});

after(async () => {
    await app?.close();
    cleanUp();
});

test("running now lists a session's run and its tool call, scheduled messages, and only what each person may see", async () => {
    const busy = await newSession(app);
    const quiet = await newSession(app);

    const scheduled = await app.commands.schedule(quiet, owner(app), {
        when: "in 2h look again",
        zone: "UTC",
    });
    const { submissionId } = await app.commands.submit(busy, owner(app), {
        text: "wait a bit",
        requestId: "r1",
    });

    await until(
        async () =>
            (await runningNow(app, owner(app))).some((each) =>
                each.tasks.some((task) => task.label === "running bash"),
            ),
        "the tool call to show",
    );

    const running = await runningNow(app, owner(app));
    const later = running.find((each) => each.id === Number(quiet))!;

    assert.equal(later.tasks[0]?.scheduleId, scheduled.id);

    const scoped = app.config.addUser("Sam", "guest", [String(quiet)]).user;

    assert.deepEqual(
        (await runningNow(app, scoped)).map((each) => each.id),
        [Number(quiet)],
    );

    await (await app.harness.submission(submissionId, context))!.wait(context);
    assert.equal(
        (await runningNow(app, owner(app))).some((each) => each.id === Number(busy)),
        false,
        "a finished run is gone",
    );
    await app.commands.cancelSchedule(quiet, owner(app), scheduled.id);
});

test("the running board lists every schedule a person may see, with its next times, when each task was first seen, and the message a run works on", async () => {
    const busy = await newSession(app);
    const quiet = await newSession(app);
    const hidden = await newSession(app);

    const repeat = await app.commands.schedule(quiet, owner(app), {
        when: "every 2h check the queue",
        zone: "UTC",
    });
    const once = await app.commands.schedule(hidden, owner(app), {
        when: "in 3h look again",
        zone: "UTC",
    });

    await app.commands.submit(busy, owner(app), { text: "wait a bit", requestId: "r2" });
    await until(
        async () =>
            (await runningBoard(app, owner(app))).sessions.some((each) =>
                each.tasks.some((task) => task.label === "running bash"),
            ),
        "the tool call to show on the board",
    );

    const board = await runningBoard(app, owner(app));
    const every = board.schedules.find((each) => each.id === repeat.id)!;
    const single = board.schedules.find((each) => each.id === once.id)!;

    assert.equal(every.session, Number(quiet));
    assert.equal(every.repeat, "every 2 hours");
    assert.ok(every.upcoming.length > 1, "a repeat's next times");
    assert.equal(every.upcoming[0], every.next);
    assert.equal(every.upcoming[1]! - every.upcoming[0]!, 2 * 60 * 60_000);
    assert.deepEqual(single.upcoming, [single.next]);
    assert.equal(single.repeat, undefined);
    assert.ok(
        board.schedules.every((each, i, all) => i === 0 || all[i - 1]!.next <= each.next),
        "soonest first",
    );

    const working = board.sessions.find((each) => each.id === Number(busy))!;

    assert.equal(typeof working.spent, "number");
    assert.ok(working.tasks.every((task) => typeof task.since === "number"));
    assert.equal(working.prompt?.text, "wait a bit", "the message its run works on");

    const scoped = app.config.addUser("Kim", "guest", [String(quiet)]).user;
    const theirs = await runningBoard(app, scoped);

    assert.deepEqual(
        theirs.schedules.map((each) => each.id),
        [repeat.id],
        "only the schedules of sessions they may see",
    );
    assert.equal(
        theirs.sessions.some((each) => each.id === Number(busy)),
        false,
    );

    await app.commands.cancelSchedule(quiet, owner(app), repeat.id);
    await app.commands.cancelSchedule(hidden, owner(app), once.id);
});

function boardWithRuns(rootActive: boolean, onPromptRead = () => {}) {
    const root = 9001 as unknown as ConversationId;
    const child = 9002 as unknown as ConversationId;
    const current = new Map([[child, 21]]);
    const generation = (id: number, conversationId: ConversationId) => ({
        id,
        kind: "pi.generation",
        conversationId,
        state: { status: "running" },
    });
    const tasks = {
        ...(rootActive ? { 11: generation(11, root) } : {}),
        21: generation(21, child),
        22: { ...generation(22, child), kind: "pi.tool", owner: 21 },
    };

    if (rootActive) {
        current.set(root, 11);
    }

    const fixture = {
        canSee: () => true,
        conversationTitle: async () => "Fixture",
        rootOf: () => root,
        isBusy: (id: ConversationId) => current.has(id),
        runTask: (id: ConversationId) => current.get(id),
        resumes: { waits: () => false },
        subagentInfo: (id: ConversationId) =>
            id === child ? { name: "fixture-child" } : undefined,
        sessions: () => [],
        sessionMeta: () => undefined,
        sessionCatalogue: () => ({}),
        approvals: { all: () => [] },
        spend: { spentBySession: () => new Map() },
        harness: {
            watchTaskGraph: async () => ({ value: { tasks }, stop: async () => {} }),
            conversation: async () => ({
                entries: async () => {
                    onPromptRead();

                    return { items: [] };
                },
            }),
            snapshot: async (_doc: unknown, id: ConversationId) => ({
                run: current.has(id) ? { taskId: current.get(id) } : undefined,
            }),
        },
    } as unknown as App;

    return { fixture, root, child, current };
}

test("the Running board does not attach a replacement run to older work", async () => {
    const { fixture, root, current } = boardWithRuns(true, () => current.set(root, 12));
    const { sessions } = await runningBoard(fixture, owner(app));

    assert.ok(sessions[0]?.tasks.some((task) => task.id === 11));
    assert.equal(sessions[0]?.runId, undefined);
});

test("a subagent-only Running row offers Stop for the run in that subagent", async () => {
    const { fixture, child } = boardWithRuns(false);
    const { sessions } = await runningBoard(fixture, owner(app));
    const row = sessions[0]!;

    assert.equal(row.busy, true);
    assert.equal(row.runId, undefined, "the root has no run to stop");
    assert.deepEqual(
        row.tasks.map(({ id, conversationId, runId }) => ({ id, conversationId, runId })),
        [
            { id: 21, conversationId: Number(child), runId: 21 },
            { id: 22, conversationId: Number(child), runId: 21 },
        ],
    );
});

/** A model that holds a run asked to HOLD until it is stopped, and answers anything else at once. */
const holding = () =>
    scriptedModel((request, options) =>
        lastText(request as never).text.includes("HOLD")
            ? new Promise((resolve) => {
                  options?.signal?.addEventListener("abort", () =>
                      resolve(fauxAssistantMessage([fauxText("cut")], { stopReason: "aborted" })),
                  );
              })
            : fauxAssistantMessage([fauxText("Done.")]),
    );

test("a confirmed Stop discards its queued subagent report, while a stale Stop leaves it alone", async () => {
    const on = await openApp(holding(), join(root, "board-queued-report"));

    try {
        const id = await newSession(on);
        const person = owner(on);

        await on.commands.submit(id, person, { text: "HOLD until stopped", requestId: "hold" });
        await until(() => on.isBusy(id), "the run at work");
        const run = (await on.harness.snapshot(LiveDoc, id, context))!.run!.taskId;
        const request = "fixture:subagent-report";
        const conversation = await on.conversation(id);
        const submitted = await conversation.submit(
            { type: "input", whenBusy: "followUp", content: "Fixture report", requestId: request },
            context,
        );

        await on.harness.commit(async (tx) => {
            (await tx.doc(SubagentsDoc, id)).sending = { request, reports: [] };
        }, context);
        const stale = (Number(run) + 1) as unknown as TaskId;
        const batch = () => on.harness.snapshot(SubagentsDoc, id, context);

        assert.equal(
            (await on.commands.abort(id, person, { by: "person", task: stale })).stale,
            true,
        );
        assert.deepEqual((await batch())?.sending, { request, reports: [] });
        assert.deepEqual(await on.commands.abort(id, person, { by: "person", task: run }), {
            withdrawn: 1,
        });
        assert.equal((await batch())?.sending?.discarded, true);
        assert.equal((await submitted.wait(context)).status, "unanswered");
    } finally {
        await on.close();
    }
});

const listed = (on: App, id: ConversationId) =>
    on.sessions().find((each) => each.id === Number(id));

test("a worker shows under its lead on the board, with its run's start, which a restart keeps", async () => {
    const dataDir = join(root, "team-board-data");
    const model = holding();
    const first = await openApp(model, dataDir);
    let lead: ConversationId;
    let worker: ConversationId;
    let started: number;

    try {
        lead = await newSession(first);
        await say(first, lead, "Lead it");
        ({ session: worker } = await first.linkedSessions.start(
            lead,
            { title: "Hold the line", message: "HOLD until stopped" },
            "board-worker",
        ));
        await until(() => first.isBusy(worker), "the worker at work");
        // Read from its first entry a moment after the run starts: the time a restart reads back.
        await until(async () => {
            const at = listed(first, worker)?.runAt;

            await new Promise((resolve) => setTimeout(resolve, 100));

            return at !== undefined && listed(first, worker)?.runAt === at;
        }, "its run's start");
        started = listed(first, worker)!.runAt!;
        assert.ok(Math.abs(Date.now() - started) < 60_000);

        const board = await runningBoard(first, owner(first));
        const entry = board.sessions.find((each) => each.id === Number(worker))!;

        assert.equal(entry.lead, Number(lead));
        assert.equal(entry.runAt, started);
        assert.equal(listed(first, lead)?.runAt, undefined, "an idle lead has no run");
    } finally {
        await first.close();
    }

    const again = await openApp(model, dataDir);

    try {
        await until(() => again.isBusy(worker!), "the run again after the restart");
        assert.equal(listed(again, worker!)?.runAt, started!);
        await again.commands.abort(worker!, owner(again));
        await until(() => !again.isBusy(worker!), "the stop");
        assert.equal(listed(again, worker!)?.runAt, undefined);
        assert.equal(listed(again, worker!)?.stopped?.by, "person");
        assert.equal(listed(again, worker!)?.stopped?.who, owner(again).name);
    } finally {
        await again.close();
    }
});

test("a card Pi waits on makes its session wait, with the card's title, until it is answered; queued messages count", async () => {
    const id = await newSession(app);
    const now = Date.now();
    const card = {
        v: 1,
        id: "s1",
        title: "Publish 0.33.0",
        status: "open",
        who: "owner",
        by: owner(app).id,
        taskId: "1",
        callId: "c1",
        createdAt: now,
        updatedAt: now,
        rev: 1,
        pv: 1,
        root: "r",
        components: { r: { type: "Text", text: "Publish it?" } },
        data: {},
        wait: { taskId: "1", key: "s1.1", gen: 1 },
    };

    await app.harness.commit(async (tx) => {
        (await tx.doc(SurfacesDoc, id)).items.s1 = card as never;
    }, context);
    await until(() => listed(app, id)?.waiting === true, "the session to wait");
    assert.deepEqual(listed(app, id)?.card, {
        title: "Publish 0.33.0",
        at: now,
        conversationId: Number(id),
    });

    await app.harness.commit(async (tx) => {
        (await tx.doc(SurfacesDoc, id)).items.s1!.status = "done";
    }, context);
    await until(() => listed(app, id)?.waiting === false, "the wait to end");
    assert.equal(listed(app, id)?.card, undefined);

    // A message sent while a run goes waits in its queue: the list counts it.
    await app.commands.submit(id, owner(app), { text: "wait a bit", requestId: "q1" });
    await until(() => app.isBusy(id), "the run");
    await app.commands.submit(id, owner(app), {
        text: "then this",
        requestId: "q2",
        mode: "followUp",
    });
    await until(() => listed(app, id)?.queued === 1, "the queued message");
    await until(
        () => !app.isBusy(id) && listed(app, id)?.queued === undefined,
        "the queue to empty",
    );
});

/** Heavy tasks take turns with util-linux's flock only (`takesTurns`). */
const turns =
    spawnSync("flock", ["-n", "-E", "75", "/dev/null", "true"]).status === 0
        ? false
        : "no util-linux flock on this machine";

test(
    "a heavy job that waits for its turn shows queued on the board, with whose turn it waits for",
    { skip: turns },
    async () => {
        const holder = await newSession(app);
        const waiting = await newSession(app);
        const start = (id: ConversationId, command: string) =>
            app.background.start(id, {
                requestedBy: owner(app).id,
                command,
                heavy: true,
                notify: false,
            });
        const first = await start(holder, "exec tail -f /dev/null");
        const second = await start(waiting, "echo waited");

        try {
            assert.equal(second.queued, true);
            await until(async () => {
                const board = await runningBoard(app, owner(app));
                const task = (id: ConversationId) =>
                    board.sessions
                        .find((each) => each.id === Number(id))
                        ?.tasks.find((each) => each.kind === "pocket.background");

                return (
                    task(holder)?.heavy === true &&
                    task(holder)?.status === "running" &&
                    task(waiting)?.status === "queued" &&
                    task(waiting)?.heavy === true &&
                    typeof task(waiting)?.waitsFor?.title === "string"
                );
            }, "the queued job on the board");
        } finally {
            await app.background.stop(waiting, second.id);
            await app.background.stop(holder, first.id);
        }
    },
);
