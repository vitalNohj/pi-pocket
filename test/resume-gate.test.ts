// After a restart, the runs it cut off go on a few at a time (`resume-gate.ts`): each once and in its order, a session that
// a person writes to first, and none held up by a session that waits itself.
import { linkInProcess } from "../src/server/runner-link/secure-link.ts";
import {
    type App,
    cleanUp,
    context,
    fakeTab,
    lastText,
    loadTools,
    newSession,
    openApp,
    owner,
    root,
    say,
    scriptedModel,
    until,
} from "./helpers.ts";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { after, test } from "node:test";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { type ConversationId, InboxDoc, LiveDoc, type TaskId } from "@earendil-works/pi-durable";
import { Runner } from "../packages/runner/src/runner.ts";
import { SubagentsDoc } from "../src/server/docs.ts";
import { createHandler } from "../src/server/http.ts";
import type { LimitTuning } from "../src/server/limit-gate.ts";
import type { ResumeTuning } from "../src/server/resume-gate.ts";
import { runningBoard, runningNow } from "../src/server/running.ts";

/** How many runs go on at once when nothing else is set. */
const AT_ONCE = 4;
/** Longer than any test: no turn ends by its time, unless a test is about that. */
const LONG = { turnMs: 600_000 };
const apps: App[] = [];

after(async () => {
    for (const app of apps) {
        await app.close();
    }

    cleanUp();
});

type Request = { messages: readonly { role: string; content: unknown }[] };
type Model = ReturnType<typeof scriptedModel>;

/** The newest message that is not Pi's own: which job a request is for. */
const jobOf = (request: Request) =>
    lastText({ messages: request.messages.filter((message) => message.role === "user") }).text;
const summarizes = (request: Request) =>
    request.messages.some(
        (message) => message.role === "system" && /summariz/i.test(JSON.stringify(message.content)),
    );
const answerTo = (job: string) => fauxAssistantMessage([fauxText(`answer to ${job}`)]);
const command = (line: string) =>
    fauxAssistantMessage([fauxToolCall("bash", { command: line })], { stopReason: "toolUse" });
/** Long enough for a request that should not go out to show itself. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 400));
const send = (app: App, id: ConversationId, text: string, via?: string) =>
    app.commands.submit(id, owner(app), { text, requestId: crypto.randomUUID() }, via);
const live = (app: App, id: ConversationId) => app.harness.snapshot(LiveDoc, id, context);
const listed = (app: App, id: ConversationId) =>
    app.sessions(owner(app)).find((each) => each.id === Number(id))!;

async function open(
    model: Model,
    dataDir: string,
    resume?: Partial<ResumeTuning>,
    limits?: Partial<LimitTuning>,
): Promise<App> {
    const app = await openApp(model, dataDir, undefined, limits, { resume });

    apps.push(app);

    return app;
}

/** No answer comes: the request ends as its run is stopped, or as the app closes. */
const unanswered = (options: { signal?: AbortSignal } | undefined) =>
    new Promise<never>((_, reject) => {
        const signal = options!.signal!;

        signal.throwIfAborted();
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });

/**
 * An app in `root/name` with a session for each job, every run cut off as soon as the app stops: it waits for the model,
 * or, for a job that names a command, for that command.
 */
async function atWork(name: string, jobs: readonly string[]) {
    const asked = new Set<string>();
    const app = await open(
        scriptedModel((request, options) => {
            const job = jobOf(request as never);

            asked.add(job);

            return job.includes("command") ? command("sleep 600") : unanswered(options);
        }),
        join(root, name),
    );
    const ids: ConversationId[] = [];

    for (const job of jobs) {
        const id = await newSession(app);

        await send(app, id, job);
        ids.push(id);
    }

    await until(() => asked.size === jobs.length, "every run to ask the model");

    for (const [n, job] of jobs.entries()) {
        if (job.includes("command")) {
            await until(
                async () => (await live(app, ids[n]!))?.tools?.[0]?.status === "running",
                "the command to run",
            );
        }
    }

    return { app, ids };
}

/**
 * A model that answers a job when the test says so; a message behind a job is answered at once. `open` has the jobs whose
 * request waits, the oldest first, `asked` every request for a job, and `most` how many waited at the same time.
 */
function stepping() {
    const open = new Map<string, () => void>();
    const asked: string[] = [];
    const steps = {
        open,
        asked,
        most: 0,
        /** Answer the job, or the one that waits longest. */
        answer(job = [...open.keys()][0]) {
            if (job !== undefined) {
                open.get(job)?.();
            }
        },
        model: scriptedModel((request, options) => {
            const job = summarizes(request as never) ? "job summary" : jobOf(request as never);

            if (!job.startsWith("job")) {
                return answerTo(job);
            }

            asked.push(job);

            return new Promise<AssistantMessage>((resolve, reject) => {
                const signal = options!.signal!;

                open.set(job, () => {
                    open.delete(job);
                    resolve(answerTo(job));
                });
                steps.most = Math.max(steps.most, open.size);
                signal.addEventListener("abort", () => {
                    open.delete(job);
                    reject(signal.reason);
                });
            });
        }),
    };

    return steps;
}

/** Start the app again after a clean stop, or on what a crash at this moment leaves in its folder. */
async function restart(
    app: App,
    how: "stop" | "crash",
    model: Model,
    resume?: Partial<ResumeTuning>,
    limits?: Partial<LimitTuning>,
): Promise<App> {
    let dataDir = app.dataDir;

    if (how === "crash") {
        dataDir = `${app.dataDir}-crashed`;
        cpSync(app.dataDir, dataDir, { recursive: true });
        rmSync(join(dataDir, "harness.lock"));
    }

    await app.close();

    return open(model, dataDir, resume, limits);
}

/** Who said what in a session, oldest first, without tool calls and their results. */
async function said(app: App, id: ConversationId): Promise<string[]> {
    const view = await (await app.harness.conversation(id, context))!.context(context);

    return view.messages.flatMap((message) => {
        if (message.role !== "user" && message.role !== "assistant") {
            return [];
        }

        const { role, text } = lastText({ messages: [message] } as never);

        return text === "" ? [] : [`${role}: ${text}`];
    });
}

/** Every answer in a session's transcript, oldest first, also one that was cut off: the model does not get that one. */
async function answers(app: App, id: ConversationId) {
    const page = await (
        await app.conversation(id)
    ).entries({ order: "ascending" }, 64, undefined, context);

    return page.items.flatMap((entry) =>
        (entry.model ?? []).flatMap((message) =>
            message.role === "assistant"
                ? [{ ended: message.stopReason, text: lastText({ messages: [message] }).text }]
                : [],
        ),
    );
}

async function toolResults(app: App, id: ConversationId): Promise<number> {
    const view = await (await app.harness.conversation(id, context))!.context(context);

    return view.messages.filter((message) => message.role === "toolResult").length;
}

for (const how of ["stop", "crash"] as const) {
    test(`after a ${how}, many runs that were cut off go on a few at a time, each once and in its order`, async () => {
        // Every third run is in a command as the server stops: its next request waits too.
        const jobs = Array.from({ length: 14 }, (_, n) =>
            n % 3 === 0 ? `job ${n} in a command` : `job ${n}`,
        );
        const { app: before, ids } = await atWork(`many-${how}`, jobs);

        // A message behind each run: its place is after that run's answer.
        for (const [n, id] of ids.entries()) {
            await send(before, id, `then ${n}`);
        }

        const steps = stepping();
        const app = await restart(before, how, steps.model);

        await until(() => steps.open.size >= AT_ONCE, "the first runs to go on", 20_000);
        await settle();
        assert.equal(steps.open.size, AT_ONCE, "the other runs wait for their turn");
        // A crash makes a request that was on its way a failed attempt: its run comes here after the delay of a retry.
        await until(
            () => ids.filter((id) => listed(app, id).resuming).length === jobs.length - AT_ONCE,
            "every other run to wait",
            20_000,
        );
        await settle();
        assert.equal(steps.open.size, AT_ONCE, "they still wait for their turn");

        const sessions = ids.map((id) => listed(app, id));

        assert.ok(
            sessions.every((each) => each.busy && !each.failed && each.stopped === undefined),
            "a run that waits is at work, not stopped or failed",
        );

        await until(
            () => {
                steps.answer();

                return ids.every((id) => !app.isBusy(id));
            },
            "every run to end",
            30_000,
        );
        assert.equal(steps.most, AT_ONCE);
        assert.deepEqual(steps.asked.toSorted(), jobs.toSorted(), "each run asks once");

        for (const [n, id] of ids.entries()) {
            assert.deepEqual(await said(app, id), [
                `user: ${jobs[n]}`,
                `assistant: answer to ${jobs[n]}`,
                `user: then ${n}`,
                `assistant: answer to then ${n}`,
            ]);
            assert.equal(await toolResults(app, id), n % 3 === 0 ? 1 : 0);
            assert.equal(listed(app, id).resuming, undefined);
        }
    });

    test(`a second ${how} while runs wait for their turn loses and repeats nothing`, async () => {
        const jobs = ["job a", "job b", "job c", "job d", "job e", "job f"];
        const { app: before, ids } = await atWork(`twice-${how}`, jobs);
        const first = stepping();
        const between = await restart(before, how, first.model, { ...LONG, atOnce: 2 });

        await until(() => first.open.size === 2, "the first two runs", 20_000);

        // One run ends, and the next takes its turn: the server stops with one done, two asked, and three that wait.
        const done = [...first.open.keys()][0]!;

        first.answer(done);
        await until(() => !between.isBusy(ids[jobs.indexOf(done)]!), "the first answer");
        await until(() => first.open.size === 2, "the third run");
        await settle();

        const waited = jobs.filter((job) => !first.asked.includes(job));
        const attempts = async (app: App) =>
            Promise.all(
                waited.map(
                    async (job) =>
                        (await live(app, ids[jobs.indexOf(job)]!))?.generation?.attempt ?? 1,
                ),
            );
        const tried = await attempts(between);

        assert.equal(waited.length, 3);

        const second = stepping();
        const app = await restart(between, how, second.model, { ...LONG, atOnce: 2 });

        await until(() => second.open.size === 2, "the first two of the rest", 20_000);
        await settle();
        assert.equal(second.open.size, 2);
        assert.deepEqual(await attempts(app), tried, "a run that only waits uses up no retry");
        await until(
            () => {
                second.answer();

                return ids.every((id) => !app.isBusy(id));
            },
            "every run to end",
            30_000,
        );
        assert.deepEqual(
            second.asked.toSorted(),
            jobs.filter((job) => job !== done),
            "each unfinished run asks once more, the finished one never",
        );

        for (const [n, id] of ids.entries()) {
            assert.deepEqual(await said(app, id), [
                `user: ${jobs[n]}`,
                `assistant: answer to ${jobs[n]}`,
            ]);
        }
    });
}

test("Stop ends a run that waits for its turn at once, with no request, and the others keep their places", async () => {
    const jobs = ["job a", "job b", "job c"];
    const { app: before, ids } = await atWork("stopped", jobs);
    const steps = stepping();
    const app = await restart(before, "stop", steps.model, { ...LONG, atOnce: 1 });

    await until(() => steps.open.size === 1, "the first run");
    await settle();

    const [going] = steps.open.keys();
    const [stopped, next] = jobs.filter((job) => job !== going) as [string, string];
    const id = ids[jobs.indexOf(stopped)]!;

    assert.equal(listed(app, id).resuming, true);
    await app.commands.abort(id, owner(app));
    await until(() => !app.isBusy(id), "the stopped run to end", 2000);
    assert.equal(listed(app, id).resuming, undefined);
    assert.equal(listed(app, ids[jobs.indexOf(next)]!).resuming, true, "the other one waits on");

    // The stopped session is free: a new message there does not wait for the run that has the only turn.
    await send(app, id, "job new");
    await until(() => steps.open.has("job new"), "the new message");
    assert.ok(steps.open.has(going!));
    steps.answer("job new");
    steps.answer(going);
    await until(() => steps.open.has(next), "the next run's turn");
    steps.answer(next);
    await until(() => ids.every((each) => !app.isBusy(each)), "every run to end");
    assert.deepEqual(steps.asked.toSorted(), [going!, next, "job new"].toSorted());
    assert.deepEqual(await said(app, id), [
        `user: ${stopped}`,
        "user: job new",
        "assistant: answer to job new",
    ]);
});

test("a session that a person writes to goes on first, and an agent's message changes nothing", async () => {
    const jobs = ["job a", "job b", "job c", "job d"];
    const { app: before, ids } = await atWork("first", jobs);
    const steps = stepping();
    const app = await restart(before, "stop", steps.model, { ...LONG, atOnce: 1 });

    await until(() => steps.open.size === 1, "the first run");
    await settle();

    const [going] = steps.open.keys();
    const waiting = jobs.filter((job) => job !== going);
    const [other, , last] = waiting as [string, string, string];

    await send(app, ids[jobs.indexOf(other)]!, "then, from an agent", "PiP");
    await settle();
    assert.deepEqual([...steps.open.keys()], [going], "a message sent for a person waits in line");

    // It goes at once, beside the run that has the turn: a person looks at it.
    await send(app, ids[jobs.indexOf(last)]!, "then, from a person");
    await until(() => steps.open.has(last), "the session a person wrote to");
    assert.deepEqual([...steps.open.keys()], [going, last]);
    await until(
        () => {
            steps.answer();

            return ids.every((id) => !app.isBusy(id));
        },
        "every run to end",
        20_000,
    );
    // Its own run first, then the message: the order in the session is kept.
    assert.deepEqual(await said(app, ids[jobs.indexOf(last)]!), [
        `user: ${last}`,
        `assistant: answer to ${last}`,
        "user: then, from a person",
        "assistant: answer to then, from a person",
    ]);
    assert.deepEqual(steps.asked.toSorted(), jobs);
});

test("a message that a tab sends again after the restart is no new one: its session waits in line", async () => {
    const jobs = ["job a", "job b", "job c"];
    const { app: before, ids } = await atWork("again", jobs);

    const sendBehind = async (app: App) => {
        for (const [n, id] of ids.entries()) {
            await app.commands.submit(id, owner(app), {
                text: `then ${n}`,
                requestId: `then-${n}`,
            });
        }
    };

    await sendBehind(before);

    const steps = stepping();
    const app = await restart(before, "stop", steps.model, { ...LONG, atOnce: 1 });

    await until(() => steps.open.size === 1, "the first run");
    await settle();

    const [going] = steps.open.keys();

    // The server saved these before it stopped, but the tabs did not hear of it.
    await sendBehind(app);
    await settle();
    assert.deepEqual([...steps.open.keys()], [going], "the others wait for their turn");
    await until(
        () => {
            steps.answer();

            return ids.every((id) => !app.isBusy(id));
        },
        "every run to end",
        20_000,
    );

    for (const [n, id] of ids.entries()) {
        assert.deepEqual(await said(app, id), [
            `user: ${jobs[n]}`,
            `assistant: answer to ${jobs[n]}`,
            `user: then ${n}`,
            `assistant: answer to then ${n}`,
        ]);
    }
});

test("linked sessions that wait for each other all go on, with one turn between them", async () => {
    const dataDir = join(root, "linked");
    const pairs = [1, 2, 3];
    const asked = new Set<string>();
    const named = (text: string) => /\b(?:lead|worker) \d\b/.exec(text)?.[0];
    const before = await open(
        scriptedModel((request, options) => {
            const job = named(jobOf(request as never));

            if (job === undefined) {
                return fauxAssistantMessage([fauxText("hello")]);
            }

            asked.add(job);

            return unanswered(options);
        }),
        dataDir,
    );
    const leads: ConversationId[] = [];
    const workers: ConversationId[] = [];

    for (const n of pairs) {
        const lead = await newSession(before);

        await say(before, lead, "hello");
        workers.push(
            (await before.linkedSessions.start(lead, { message: `worker ${n}` }, `start-${n}`))
                .session,
        );
        await send(before, lead, `lead ${n}`);
        leads.push(lead);
    }

    await until(() => asked.size === 2 * pairs.length, "every run to ask the model");

    // A lead's command ends once its worker went on, and the worker's once the lead did after that.
    const file = (name: string) => `'${join(root, `went-on-${name}`)}'`;
    const waitFor = (name: string) => `until [ -e ${file(name)} ]; do sleep 0.05; done`;
    const app = await restart(
        before,
        "stop",
        scriptedModel((request) => {
            const messages = (request as Request).messages;
            const job = named(jobOf(request as never));
            const results = messages.length - 1 - messages.findLastIndex((m) => m.role === "user");
            const n = job?.split(" ")[1];

            if (job === undefined || /finished its run/.test(jobOf(request as never))) {
                return fauxAssistantMessage([fauxText("noted")]);
            }

            // Each round is a call and its result.
            if (job.startsWith("worker")) {
                return results === 0
                    ? command(`touch ${file(`worker-${n}`)}; ${waitFor(`lead-${n}`)}`)
                    : answerTo(job);
            }

            return results === 0
                ? command(waitFor(`worker-${n}`))
                : results <= 2
                  ? command(`touch ${file(`lead-${n}`)}`)
                  : answerTo(job);
        }),
        { ...LONG, atOnce: 1 },
    );
    const reports = async (lead: ConversationId) =>
        (await said(app, lead)).filter((text) => /finished its run/.test(text)).length;

    await until(
        async () =>
            [...leads, ...workers].every((id) => !app.isBusy(id)) &&
            (await Promise.all(leads.map(reports))).every((count) => count === 1),
        "every lead and worker to end",
        30_000,
    );

    for (const [index, n] of pairs.entries()) {
        assert.equal(await toolResults(app, leads[index]!), 2);
        assert.equal(await toolResults(app, workers[index]!), 1);
        assert.equal(
            (await said(app, workers[index]!)).filter((text) => text.startsWith("assistant:"))
                .length,
            1,
            `worker ${n} answers once`,
        );
    }
});

test("a run whose answer does not come holds up the others only for its turn's time", async () => {
    const jobs = ["job a", "job b", "job c", "job d"];
    const { app: before, ids } = await atWork("stuck", jobs);
    const steps = stepping();
    const app = await restart(before, "stop", steps.model, { atOnce: 1, turnMs: 300 });

    await until(() => steps.open.size === jobs.length, "every run's turn");
    assert.deepEqual(steps.asked.toSorted(), jobs);
    assert.ok(ids.every((id) => app.isBusy(id) && listed(app, id).resuming === undefined));
});

test("a compaction that was cut off waits for its turn too", async () => {
    const steps = stepping();
    let held = false;
    const before = await open(
        scriptedModel((request, options) => {
            if (summarizes(request as never)) {
                held = true;

                return unanswered(options);
            }

            return jobOf(request as never) === "job a"
                ? unanswered(options)
                : fauxAssistantMessage([fauxText("ok")]);
        }),
        join(root, "compaction"),
    );
    const run = await newSession(before);
    const id = await newSession(before);

    before.settings.getCompactionSettings = () =>
        ({ enabled: true, reserveTokens: 16384, keepRecentTokens: 50 }) as never;
    await say(before, id, "first message ".repeat(100));
    await say(before, id, "second message ".repeat(100));
    await before.commands.compact(id, owner(before), undefined);
    await until(() => held, "the compaction to ask the model");
    await send(before, run, "job a");
    await until(async () => (await live(before, run))?.generation !== undefined, "the run");

    const app = await restart(before, "stop", steps.model, { ...LONG, atOnce: 1 });

    await until(() => steps.open.size === 1, "the first turn");
    await settle();
    assert.equal(steps.open.size, 1, "one turn for both");
    steps.answer();
    await until(() => steps.open.size === 1, "the other turn");
    steps.answer();
    await until(
        async () => !app.isBusy(run) && (await live(app, id))?.compactions === undefined,
        "both to end",
    );
    assert.deepEqual(steps.asked.toSorted(), ["job a", "job summary"]);

    const view = await (await app.harness.conversation(id, context))!.context(context);

    assert.match(JSON.stringify(view.messages), /answer to job summary/);
    assert.deepEqual(await said(app, run), ["user: job a", "assistant: answer to job a"]);
});

test("a tab sees that a run waits to continue, until its turn comes", async () => {
    const jobs = ["job a", "job b"];
    const { app: before, ids } = await atWork("seen", jobs);
    const steps = stepping();
    const app = await restart(before, "stop", steps.model, { ...LONG, atOnce: 1 });

    await until(() => steps.open.size === 1, "the first run");
    await settle();

    const [going] = steps.open.keys();
    const id = ids[jobs.findIndex((job) => job !== going)]!;
    const tab = fakeTab(id, owner(app));
    const shown = () => tab.field("live") as { busy: boolean; resuming?: true };

    await app.attach(tab.client);
    await until(() => tab.field("live") !== undefined, "the view");
    assert.deepEqual([shown().busy, shown().resuming], [true, true]);
    assert.deepEqual((await app.room(id)).peek()?.lines.at(-1), {
        kind: "event",
        text: "Waiting to continue",
    });
    assert.equal(app.waitsOutside(id), true, "its wait is no stall");
    steps.answer(going);
    await until(() => shown().resuming === undefined, "the wait to end");
    assert.equal(shown().busy, true);
    assert.equal(app.waitsOutside(id), false);
    steps.answer();
    await until(() => !app.isBusy(id), "the answer");
});

test("Running now says that a run waits to continue, not that it writes an answer", async () => {
    const jobs = ["job a", "job b"];
    const { app: before, ids } = await atWork("board", jobs);
    const steps = stepping();
    const app = await restart(before, "stop", steps.model, { ...LONG, atOnce: 1 });

    await until(() => steps.open.size === 1, "the first run");
    await settle();

    const [going] = steps.open.keys();
    const tasks = async (id: ConversationId) =>
        (await runningNow(app, owner(app)))
            .find((each) => each.id === Number(id))!
            .tasks.map(({ label, status }) => ({ label, status }));

    for (const [n, job] of jobs.entries()) {
        assert.deepEqual(
            await tasks(ids[n]!),
            job === going
                ? [{ label: "writing an answer", status: "running" }]
                : [{ label: "waiting to continue", status: "waiting" }],
        );
    }

    await until(
        () => {
            steps.answer();

            return ids.every((id) => !app.isBusy(id));
        },
        "every run to end",
        20_000,
    );
});

test("a queued message that its sender moves to Steer puts its session first", async () => {
    const jobs = ["job a", "job b", "job c"];
    const { app: before, ids } = await atWork("moved", jobs);

    for (const id of ids) {
        await send(before, id, "then");
    }

    const steps = stepping();
    const app = await restart(before, "stop", steps.model, { ...LONG, atOnce: 1 });

    await until(() => steps.open.size === 1, "the first run");
    await settle();

    const [going] = steps.open.keys();
    const last = jobs.filter((job) => job !== going)[1]!;
    const id = ids[jobs.indexOf(last)]!;
    const queued = async () => (await app.harness.snapshot(InboxDoc, id, context))!.items[0]!;
    const move = async (mode: string) =>
        app.commands.moveQueued(id, owner(app), Number((await queued()).id), mode);

    // To the queue, it only waits longer.
    await move("followUp");
    await settle();
    assert.deepEqual([...steps.open.keys()], [going]);
    await move("steer");
    await until(() => steps.open.has(last), "the session whose message moved");
    assert.deepEqual([...steps.open.keys()], [going, last]);
    await until(
        () => {
            steps.answer();

            return ids.every((each) => !app.isBusy(each));
        },
        "every run to end",
        20_000,
    );
    assert.deepEqual(await said(app, id), [
        `user: ${last}`,
        `assistant: answer to ${last}`,
        "user: then",
        "assistant: answer to then",
    ]);
});

test("what a person sends with a widget puts its session first, and a retry of it does not", async () => {
    const jobs = ["job a", "job b", "job c"];
    const { app: before, ids } = await atWork("widget", jobs);
    const { thing } = await before.things.create(owner(before), { name: "Board", html: "ok" });
    const press = (app: App, id: ConversationId, what: string) =>
        app.things.send(owner(app), thing.id, {
            conversationId: id,
            version: 1,
            requestId: `${what}-${id}`,
            value: what,
        });

    for (const id of ids) {
        await press(before, id, "old");
    }

    const steps = stepping();
    const app = await restart(before, "stop", steps.model, { ...LONG, atOnce: 1 });

    await until(() => steps.open.size === 1, "the first run");
    await settle();

    const [going] = steps.open.keys();
    const last = jobs.filter((job) => job !== going)[1]!;
    const id = ids[jobs.indexOf(last)]!;

    // The server saved these before it stopped, but the pages did not hear of it.
    for (const each of ids) {
        await press(app, each, "old");
    }

    await settle();
    assert.deepEqual([...steps.open.keys()], [going], "the others wait for their turn");
    await press(app, id, "new");
    await until(() => steps.open.has(last), "the session a person sent to");
    assert.deepEqual([...steps.open.keys()], [going, last]);
    await until(
        () => {
            steps.answer();

            return ids.every((each) => !app.isBusy(each));
        },
        "every run to end",
        20_000,
    );
    assert.deepEqual(
        (await said(app, id))
            .filter((each) => each.startsWith("user: "))
            .map((each) => each.replace(/<[^>]*>/g, "")),
        [`user: ${last}`, 'user: "old"', 'user: "new"'],
    );
});

test("a widget with live data hears that a run waits, until its turn comes", async () => {
    const jobs = ["job a", "job b"];
    const { app: before, ids } = await atWork("live-data", jobs);
    const steps = stepping();
    const app = await restart(before, "stop", steps.model, { ...LONG, atOnce: 1 });

    await until(() => steps.open.size === 1, "the first run");
    await settle();

    const [going] = steps.open.keys();
    const id = ids[jobs.findIndex((job) => job !== going)]!;
    const me = owner(app);
    const { thing } = await app.things.create(me, {
        name: "Board",
        html: `<!doctype html><meta name="pocket-live" content="1">`,
    });
    const wish = { version: 1, topics: ["agents" as const] };
    const tab = fakeTab(undefined, me);

    type Told = { set?: { agents?: { id: number; state: string; needsAttention: boolean }[] } };

    /** What the widget heard last of a session. */
    const heard = (of: ConversationId) =>
        tab.events
            .filter(({ event, data }) => event === "widget" && data.event === "live")
            .flatMap(({ data }) => (data.data as Told).set?.agents ?? [])
            .findLast((row) => row.id === Number(of));

    await app.widgetLive.allow(me, thing.id, wish);
    await app.attach(tab.client);
    app.setWidgets(me, tab.client.connection, [thing.id], 1, [], {
        [thing.id]: { ...wish, page: 1 },
    });
    await until(() => heard(id) !== undefined, "the widget's first rows");
    assert.deepEqual(
        ids.map((each) => heard(each)?.state),
        jobs.map((job) => (job === going ? "working" : "waiting")),
    );
    assert.equal(heard(id)!.needsAttention, false, "it waits for no person");
    steps.answer(going);
    await until(() => heard(id)!.state === "working", "the widget to hear of its turn");
    await until(() => steps.open.size === 1, "its request");
    steps.answer();
    await until(() => heard(id)!.state === "idle", "the widget to hear of its end");
});

test("Stop in Running now ends a run that waits for its turn, with no request", async () => {
    const jobs = ["job a", "job b"];
    const { app: before, ids } = await atWork("board-stop", jobs);
    const steps = stepping();
    const app = await restart(before, "stop", steps.model, { ...LONG, atOnce: 1 });

    await until(() => steps.open.size === 1, "the first run");
    await settle();

    const [going] = steps.open.keys();
    const id = ids[jobs.findIndex((job) => job !== going)]!;
    const { runId } = (await runningBoard(app, owner(app))).sessions.find(
        (each) => each.id === Number(id),
    )!;

    assert.notEqual(runId, undefined, "its row has a Stop");
    await app.commands.abort(id, owner(app), {
        by: "person",
        task: runId as unknown as TaskId,
    });
    await until(() => !app.isBusy(id), "the stopped run to end", 2000);
    steps.answer(going);
    await until(() => ids.every((each) => !app.isBusy(each)), "the other run to end");
    assert.deepEqual(steps.asked, [going]);
});

test("a run that was in the middle of its answer keeps that part, and its turn lasts until the new answer", async () => {
    const jobs = ["job a", "job b"];
    const long = "word ".repeat(40_000);
    const before = await open(
        scriptedModel(() => fauxAssistantMessage([fauxText(long)])),
        join(root, "partial"),
    );
    const ids: ConversationId[] = [];

    for (const job of jobs) {
        const id = await newSession(before);

        await send(before, id, job);
        ids.push(id);
    }

    const partial = async (app: App, id: ConversationId) =>
        JSON.stringify((await live(app, id))?.generation?.message?.content ?? "").length;

    for (const id of ids) {
        await until(async () => (await partial(before, id)) > 100, "a part of the answer");
    }

    const steps = stepping();
    const app = await restart(before, "stop", steps.model, { ...LONG, atOnce: 1 });

    await until(() => steps.open.size === 1, "the first run");
    await settle();
    assert.equal(steps.open.size, 1, "the part of an answer from before the stop ends no turn");

    const [going] = steps.open.keys();
    const waiting = ids[jobs.findIndex((job) => job !== going)]!;

    assert.ok((await partial(app, waiting)) > 100, "the part stays in view as its run waits");
    await until(
        () => {
            steps.answer();

            return ids.every((id) => !app.isBusy(id));
        },
        "every run to end",
        20_000,
    );
    assert.deepEqual(steps.asked.toSorted(), jobs);

    for (const [n, id] of ids.entries()) {
        const [part, answer, ...more] = await answers(app, id);

        assert.equal(part!.ended, "aborted");
        assert.match(part!.text, /^word word/);
        assert.deepEqual(answer, { ended: "stop", text: `answer to ${jobs[n]}` });
        assert.deepEqual(more, []);
        assert.deepEqual(await said(app, id), [
            `user: ${jobs[n]}`,
            `assistant: answer to ${jobs[n]}`,
        ]);
    }
});

test("a request that waits for its provider's limit gives its turn to the next run", async () => {
    const jobs = ["job a", "job b", "job c"];
    const { app: before, ids } = await atWork("limited", jobs);
    const asked: string[] = [];
    let limited = true;
    const app = await restart(
        before,
        "stop",
        scriptedModel((request) => {
            const job = jobOf(request as never);

            asked.push(job);

            // Each on its own: this error holds only the request that got it.
            if (limited) {
                throw new Error("529 overloaded_error");
            }

            return answerTo(job);
        }),
        { ...LONG, atOnce: 1 },
        { minWaitMs: 50, backoffMs: [60_000], manualGapMs: 0 },
    );

    await until(
        () => ids.every((id) => app.limits.waitFor(Number(id)) !== undefined),
        "every run to wait for the limit",
    );
    assert.ok(ids.every((id) => !app.resumes.waits(id)));
    limited = false;

    for (const id of ids) {
        await app.commands.retryLimit(id, owner(app));
    }

    await until(() => ids.every((id) => !app.isBusy(id)), "every run to end", 30_000);

    for (const [n, id] of ids.entries()) {
        assert.deepEqual(await said(app, id), [
            `user: ${jobs[n]}`,
            `assistant: answer to ${jobs[n]}`,
        ]);
    }
});

test("PiP goes on at once after a restart, whatever waits", async () => {
    const asked: string[] = [];
    const before = await open(
        scriptedModel((request, options) => {
            asked.push(jobOf(request as never));

            return unanswered(options);
        }),
        join(root, "pip"),
    );
    const pip = await before.pip.ensure(owner(before));

    await before.commands.configure(pip, owner(before), {
        model: { provider: "faux", modelId: "faux-1" },
        thinkingLevel: "off",
    });

    const id = await newSession(before);
    const other = await newSession(before);

    await send(before, id, "job a");
    await send(before, other, "job b");
    await send(before, pip, "job for PiP");
    await until(() => asked.length === 3, "every run to ask the model");

    const steps = stepping();
    const app = await restart(before, "stop", steps.model, { ...LONG, atOnce: 1 });

    await until(() => steps.open.size === 2, "PiP and the first run");
    await settle();
    assert.equal(steps.open.size, 2);
    assert.ok(steps.open.has("job for PiP"));
    await until(
        () => {
            steps.answer();

            return [pip, id, other].every((each) => !app.isBusy(each));
        },
        "every run to end",
        20_000,
    );
    assert.deepEqual(steps.asked.toSorted(), ["job a", "job b", "job for PiP"]);
});

test("the subagents of a session that a person writes to are next, and their rows say that they wait", async () => {
    const names = ["ant", "bee"];
    const asked = new Set<string>();
    const agentOf = (request: Request) =>
        /You are the subagent \\?"([^"\\]+)/.exec(JSON.stringify(request.messages))?.[1];
    const before = await open(
        scriptedModel((request, options) => {
            const agent = agentOf(request as never);
            const { role, text } = lastText(request as never);

            if (agent === undefined && text === "spawn") {
                return fauxAssistantMessage(
                    names.map((name) =>
                        fauxToolCall("subagent", { action: "spawn", name, message: `job ${name}` }),
                    ),
                    { stopReason: "toolUse" },
                );
            }

            if (agent === undefined && (role === "toolResult" || !text.startsWith("job"))) {
                return fauxAssistantMessage([fauxText("noted")]);
            }

            asked.add(jobOf(request as never));

            return unanswered(options);
        }),
        join(root, "subagents"),
    );
    const others = ["job x", "job y"];
    const ids: ConversationId[] = [];

    // The others ask first: without a person's message, they stand before the subagents in the line.
    for (const job of others) {
        const id = await newSession(before);

        await send(before, id, job);
        ids.push(id);
    }

    await until(() => asked.size === others.length, "the other sessions to ask the model");

    const lead = await newSession(before);

    await loadTools(before, lead, "subagent");
    await say(before, lead, "spawn");
    await until(() => asked.size === others.length + names.length, "the subagents to ask");

    const steps = stepping();
    const app = await restart(before, "stop", steps.model, { ...LONG, atOnce: 1 });

    await until(() => steps.open.size === 1, "the first run");
    await settle();

    const [going] = steps.open.keys();
    const agents = (await app.harness.snapshot(SubagentsDoc, lead, context))!.agents;
    const tab = fakeTab(lead, owner(app));
    const rows = () =>
        Object.fromEntries(
            (tab.field("subagents") as { name: string; resuming?: true }[]).map((each) => [
                `job ${each.name}`,
                each.resuming === true,
            ]),
        );

    await app.attach(tab.client);
    await until(() => tab.field("subagents") !== undefined, "the subagents bar");
    assert.deepEqual(
        rows(),
        Object.fromEntries(names.map((name) => [`job ${name}`, `job ${name}` !== going])),
    );
    await send(app, lead, "how is it going?");
    await settle();
    assert.deepEqual([...steps.open.keys()], [going], "they are next, not above the limit");
    await until(
        () => {
            steps.answer();

            return (
                ids.every((id) => !app.isBusy(id)) &&
                names.every((name) => !app.isBusy(agents[name]!.conversationId))
            );
        },
        "every run to end",
        20_000,
    );

    const order = steps.asked.filter((job) => job !== going);
    const theirs = names.map((name) => `job ${name}`).filter((job) => job !== going);

    assert.deepEqual(order.slice(0, theirs.length).toSorted(), theirs, "before the other sessions");
    assert.deepEqual(
        steps.asked.toSorted(),
        [...theirs, ...others, going!].toSorted().filter((job, n, all) => all.indexOf(job) === n),
    );
});

test("a session on a computer that is offline takes no turn until that computer is back", async () => {
    const there = join(root, "computer");
    const sockets = new Set<Duplex>();
    let app: App;
    let refuse = false;

    mkdirSync(there);

    const server = createServer();

    const serve = () => {
        server.removeAllListeners("request");
        server.on(
            "request",
            createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }),
        );
    };

    server.on("upgrade", (request, socket, head) => {
        sockets.add(socket);

        if (refuse || !app.runners.upgrade(request, socket, head)) {
            socket.destroy();
        }
    });

    const asked = new Set<string>();

    app = await open(
        scriptedModel((request, options) => {
            asked.add(jobOf(request as never));

            return unanswered(options);
        }),
        join(root, "offline"),
    );
    serve();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

    const linked = linkInProcess(
        (request) => app.runners.redeem(request),
        app.runners.makeCode("Away computer", owner(app).id).code,
    );
    const runner = new Runner({
        link: { server: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, ...linked },
        version: "test",
        cwd: there,
        retryMs: [100],
    });

    try {
        runner.start();
        await app.runners.link(linked.id).whenOnline();

        const { id: away } = await app.commands.createSession(owner(app), {
            cwd: there,
            runner: linked.id,
        });

        await app.commands.configure(away, owner(app), {
            model: { provider: "faux", modelId: "faux-1" },
            thinkingLevel: "off",
        });

        const here = [await newSession(app), await newSession(app)];

        await send(app, away, "job away");
        await until(() => asked.size === 1, "the run on the computer");
        await send(app, here[0]!, "job a");
        await send(app, here[1]!, "job b");
        await until(() => asked.size === 3, "every run to ask the model");

        refuse = true;

        const steps = stepping();

        app = await restart(app, "stop", steps.model, { ...LONG, atOnce: 1 });
        serve();

        // The one turn goes to the others, one after the other.
        await until(() => steps.open.size === 1, "a run on this server");

        // The computer is back while no turn is free, and offline again before one is.
        refuse = false;
        await app.runners.link(linked.id).whenOnline();
        await settle();
        assert.equal(listed(app, away).resuming, true, "it waits for a free turn");
        refuse = true;
        sockets.forEach((socket) => socket.destroy());
        await until(() => !app.runners.link(linked.id).online, "the computer to be offline");
        steps.answer();
        await until(() => steps.open.size === 1, "the other run on this server");
        steps.answer();
        await until(() => here.every((id) => !app.isBusy(id)), "the runs on this server to end");
        await settle();
        assert.deepEqual(steps.asked.toSorted(), ["job a", "job b"]);
        assert.equal(listed(app, away).resuming, true);
        assert.equal(app.isBusy(away), true);

        refuse = false;
        await until(() => steps.open.has("job away"), "the run on the computer to go on", 20_000);
        assert.equal(listed(app, away).resuming, undefined);
        steps.answer();
        await until(() => !app.isBusy(away), "its answer");
        assert.deepEqual(await said(app, away), [
            "user: job away",
            "assistant: answer to job away",
        ]);
    } finally {
        refuse = false;
        await runner.stop();
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
    }
});
