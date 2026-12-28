/**
 * Messages to Pi that go out later, or on repeat. Each schedule is a durable task that sleeps until its time, sends
 * its message, and for a repeat goes back to sleep until the next time. A restart while it sleeps continues the
 * sleep, and one that comes after the time sends at once. Each sending has its own request id, so a restart in the
 * middle of one never sends twice. A schedule goes out only while its person may still steer the session and no
 * spend limit is reached; otherwise it is cancelled, with a line in the chat saying why. A repeat whose last message
 * still waits in the session's queue sends no other: that time is skipped, counted on the schedule, and said in the
 * chat, so messages do not pile up behind a session that cannot answer. One in PiP's conversation
 * waits while PiP is turned off, and goes out once it is back. The schedules extension
 * (`extensions/schedules.ts`) installs the task and gives Pi a tool to schedule its own follow-ups; while it is off,
 * nothing goes out. A module can shape what an agentic schedule sends (`shapeMessage`): its result is kept in the
 * task's state for that sending, so a restart sends the same text, once.
 */
import { randomUUID } from "node:crypto";
import type { Context } from "@earendil-works/chord/context";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import type {
    AssistantMessage,
    Context as ModelContext,
    ModelThinkingLevel,
} from "@earendil-works/pi-ai";
import { estimateMessageTokens } from "@earendil-works/pi-ai/utils/estimate";
import {
    AgentDoc,
    type CompactionResult,
    type CompactionSettings,
    type ConversationId,
    configure,
    defineTask,
    LiveDoc,
    type ModelRef,
    ProviderDoc,
    type Task,
    type TaskId,
    type TaskRuntime,
    type Tx,
} from "@earendil-works/pi-durable";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import type { PocketApp } from "./app.ts";
import { addActivity } from "./collab.ts";
import { ChatDoc, type ChatMessage, type Schedule, ScheduleDoc, SessionsDoc } from "./docs.ts";
import { describe, HttpError } from "./errors.ts";
import { FROM_PREFIX } from "./entry-format.ts";
import { noWait } from "./limit-gate.ts";
import { snippet } from "./projection.ts";
import { ownRequest, requestFor } from "./requests.ts";
import { afterStops } from "./resend.ts";
import { checkMoment, nextRepeat, outsideWindow, parseWhen, type Repeat } from "./when.ts";

const context = BACKGROUND_CONTEXT;

/** How a scheduled message starts, so Pi (and people reading along) know it was set up earlier. */
export const SCHEDULED_PREFIX = "[scheduled] ";
/** The extension that runs schedules; while it is off, none go out and none can be set up. */
export const SCHEDULES_EXTENSION = "pocket-schedules";

/** What bounds scheduled messages; the schedules extension sets them from the owner's settings. */
export type ScheduleLimits = {
    /** How many schedules a session can have. */
    perSession: number;
    /** The longest message, in characters. */
    chars: number;
    /** The shortest time between two sendings of a repeat, in minutes: a runaway loop of model calls costs money. */
    repeatMinutes: number;
    /** How far ahead a one-time message may go, in days. */
    aheadDays: number;
};

export const DEFAULT_SCHEDULE_LIMITS: Readonly<ScheduleLimits> = {
    perSession: 50,
    chars: 4000,
    repeatMinutes: 10,
    aheadDays: 366,
};

/** The longest message a shaper may send, in characters: more is cut. */
export const SHAPED_CHARS = 12_000;

/** What a shaper's session reading takes: as PiP's `session_read`, and `before` to page back through older entries. */
export type SessionReadOptions = {
    entries?: number;
    answerFrom?: number;
    before?: number;
    /**
     * The longest text, with hidden values taken out: the oldest entries go first, and the paging note reads from the
     * oldest one kept; then the start of the newest entry, never its end or the note.
     */
    maxChars?: number;
};

/**
 * One sending of an agentic schedule, as a shaper (`shapeMessage`) gets it: all of it bound to the schedule's own
 * session, and to whoever pays there.
 */
export interface ScheduleShapeRun {
    readonly conversationId: ConversationId;
    readonly schedule: Readonly<Schedule>;
    /** Which sending this is: 1 for the first. */
    readonly run: number;
    /** What this schedule sent last time, when a shaper wrote it; undefined on its first sending. */
    readonly lastSent?: string;
    /** Aborted when the schedule is cancelled or the server closes. */
    readonly signal: AbortSignal;
    /** The session's folder, and where its files and commands are (`env`): its own machine's. */
    readonly cwd: string;
    readonly env: ExecutionEnv;
    /** The session's model and thinking level now. */
    readonly model?: ModelRef;
    readonly thinkingLevel?: ModelThinkingLevel;
    /** What `save` kept for this sending, also across a restart; undefined before. */
    checkpoint(): JsonValue | undefined;
    /** Keep `value` for this sending, durably; the next sending starts without it. */
    save(value: JsonValue): Promise<void>;
    /** The session's transcript, newest last, as PiP's `session_read` gives it; hidden values taken out. */
    readSession(options?: SessionReadOptions): Promise<string>;
    /** One model request, without a wait for a limit; its cost counts against the session and its payer. */
    complete(
        model: ModelRef,
        request: ModelContext,
        options?: { reasoning?: ModelThinkingLevel; maxTokens?: number; signal?: AbortSignal },
    ): Promise<AssistantMessage>;
    /**
     * Why no more work may start now, or undefined: its person can no longer steer the session (or is paused), its
     * worktree was released, or a spend limit holds it. `readSession` and `complete` refuse then too. A shaper asks it
     * before each step that reads the session's files, and before it passes what it read on.
     */
    heldBack(): string | undefined;
    /** `text` with the values hidden in the session taken out. */
    redact(text: string): string;
}

/**
 * What a shaper gives: the message to send (`text`, cut at `SHAPED_CHARS`), or why it could not write one (`failure`, one
 * line): then the schedule's whole instruction goes out after that line. `note` says to people how it was written.
 */
export type ScheduleShape = ({ text: string } | { failure: string }) & { note?: string };

/** The longest failure line a shaper gives, in characters: more is cut, and never the instruction after it. */
const FAILURE_CHARS = 500;

/**
 * Shapes what an agentic schedule sends, just before it goes out. Undefined sends the schedule's own message. The
 * schedule goes out either way: a shaper that throws sends its own message too.
 */
export type ScheduleShaper = (run: ScheduleShapeRun) => Promise<ScheduleShape | undefined>;

/** What a shaper wrote for one sending, as `#sendNow` sends it. */
type Shaped = { content: string; text: string; note: string };

/**
 * How the commit that sends treats a repeat's window: `check` it, as for any sending; a writer `started` inside it, so
 * its end does not stop this sending; or it `closed` before the writer could start, so this time sends nothing.
 */
type SendWindow = "check" | "started" | "closed";

/**
 * `last`: given by an edit or a pause that handed the schedule to this task, the request id of the message it sent last
 * (while it has sent `runs` in all), so the check for a message that still waits finds that one too.
 */
type ScheduleInput = { scheduleId: string; last?: { runs: number; request: string } };
/**
 * `restore`: the conversation's own compaction settings from before, null for none. `send` keeps a shaper's checkpoint
 * for the sending `run` (the schedule's `runs` then).
 */
type ScheduleState =
    | { phase: "wait" }
    | { phase: "send"; compacted?: true; run?: number; shaped?: JsonValue }
    | {
          phase: "compact";
          restore: CompactionSettings | null;
          compaction?: TaskId<CompactionResult>;
      };
type Runtime = TaskRuntime<ScheduleInput, ScheduleState, null, object>;

/** The schedule as stored now; undefined once it was cancelled. */
async function stored(
    runtime: Runtime,
    scheduleId: string,
    context: Context,
): Promise<Schedule | undefined> {
    const schedule = (await runtime.snapshot(ScheduleDoc, runtime.conversationId, context))?.items[
        scheduleId
    ];

    // An edit gives the schedule a new task: the one it replaced finds it no longer its own, and ends.
    return ownedBy(schedule, runtime) ? schedule : undefined;
}

/** Whether `runtime`'s task is the one that sends `schedule` now: an edit hands it to a new task. */
const ownedBy = (schedule: Schedule | undefined, runtime: Runtime): schedule is Schedule =>
    schedule !== undefined && String(schedule.taskId) === String(runtime.taskId);

/** A schedule by the id someone gave: only one of its own, never an object's built-in (`__proto__`, `constructor`). */
const own = (items: Record<string, Schedule>, id: string): Schedule | undefined =>
    Object.hasOwn(items, id) ? items[id] : undefined;

/** How long a paused schedule's task sleeps before it looks again: it keeps a live task, so the board still finds it. */
const PAUSED_RECHECK_MS = 30 * 24 * 60 * 60_000;

const finished = { status: "terminal", outcome: { status: "completed", result: null } } as const;

/** Who the chat names for a skipped time: no person did it. */
const SCHEDULER = { id: "pi", name: "Schedules" };

/**
 * Say in the chat that a schedule skipped a time. Times are 10 minutes apart at least, so a session that cannot take
 * its messages for hours would get a line for each: while nothing else is said, the last line counts them instead.
 */
function sayWhatWasSkipped(chat: { messages: ChatMessage[] }, text: string, now: number): void {
    const what = `skipped “${snippet(text, 60)}”`;
    const why = "its last message still waits in the queue.";
    const last = chat.messages.at(-1);
    const times = /^skipped “.*” (\d+) times:/s.exec(last?.text ?? "");

    if (
        last?.kind === "event" &&
        last.userId === SCHEDULER.id &&
        last.name === SCHEDULER.name &&
        last.text.startsWith(`${what}`) &&
        last.text.endsWith(why)
    ) {
        const count = (times === null ? 1 : Number(times[1])) + 1;

        last.text = `${what} ${count} times: ${why}`;
        last.at = now;

        return;
    }

    addActivity(chat, SCHEDULER, `${what}: ${why}`, now);
}

/**
 * The request id of a schedule's sending number `run`. Sent as the person who set it up, so it shows as theirs. Pi's own
 * are sent as Pi's, but as the work of whom Pi worked for when it set them up.
 */
function sendingRequest(schedule: Schedule, run: number): string {
    const sending = `${String(schedule.taskId)}-${run}`;

    return schedule.by !== undefined
        ? ownRequest(schedule.by, `schedule-${sending}`)
        : schedule.requestedBy !== undefined
          ? requestFor(schedule.requestedBy, `schedule-${sending}`)
          : `schedule:${sending}`;
}

/** The request id of the message a schedule sent last, from the task that sends it now; undefined before the first. */
function lastSending(schedule: Schedule, input: ScheduleInput | undefined): string | undefined {
    if (input?.last !== undefined && input.last.runs === schedule.runs) {
        return input.last.request;
    }

    return schedule.runs > 0 ? sendingRequest(schedule, schedule.runs - 1) : undefined;
}

export type ScheduleRequest = {
    /** When it goes out (`in 30m`, `every weekday 8:00`, …), followed by the message unless `text` is given. */
    when: string;
    /**
     * When it goes out, as data instead of `when` (the Schedules sheet's editor): `next` for one that goes out once,
     * `every` for a repeat, with `next` as its first time for one every so many minutes. Needs `text`.
     */
    at?: { next?: number; every?: Repeat };
    text?: string;
    /** The time zone its clock times mean; the server's when absent. */
    zone?: string;
    /** Who sets it up; absent for Pi. */
    by?: { id: string; name: string };
    /** When Pi sets it up: whom Pi works for. */
    requestedBy?: string;
    /** The same key sets up the same schedule once: a tool call replayed after a restart finds the one it made. */
    key?: string;
    compactBefore?: boolean;
    /** The text is an instruction to a shaper, which writes each message (`shapeMessage`). */
    agentic?: boolean;
};

export class Schedules {
    readonly #app: PocketApp;
    /** How long a schedule of PiP's waits before it looks again whether PiP is back. */
    holdMs = 60_000;
    /** The limits in force; the schedules extension changes them when the owner does. */
    readonly limits: ScheduleLimits = { ...DEFAULT_SCHEDULE_LIMITS };
    /** The durable task behind each schedule; the schedules extension installs it. */
    readonly task: Task<ScheduleInput, ScheduleState, null, object>;
    /** The shapers registered, newest last: the newest shapes. */
    readonly #shapers: ScheduleShaper[] = [];

    constructor(app: PocketApp) {
        this.#app = app;
        this.task = defineTask<ScheduleInput, ScheduleState, null>({
            name: "pocket.schedule",
            version: 1,
            initial: () => ({ phase: "wait" }),
            phases: {
                wait: async (task, runtime, context) => {
                    const schedule = await stored(runtime, task.input.scheduleId, context);

                    if (schedule === undefined) {
                        return runtime.commit(() => finished, context);
                    }

                    // Paused: it waits for a resume, which hands it to a new task; this one only looks again now and then.
                    if (schedule.paused !== undefined) {
                        return runtime.sleepUntil(
                            runtime.now() + PAUSED_RECHECK_MS,
                            { phase: "wait" },
                            context,
                        );
                    }

                    return runtime.sleepUntil(schedule.next, { phase: "send" }, context);
                },
                send: (task, runtime, context) =>
                    this.#send(task.input, task.state.checkpoint, runtime, context),
                compact: (task, runtime, context) =>
                    this.#compact(task.input.scheduleId, task.state.checkpoint, runtime, context),
            },
            abort: (task, runtime, context) =>
                runtime.commit(async (tx) => {
                    const doc = await tx.doc(ScheduleDoc, runtime.conversationId);
                    const checkpoint = (task.state as { checkpoint?: ScheduleState }).checkpoint;

                    // Stopped while it compacted: the conversation gets its own settings back.
                    if (checkpoint?.phase === "compact") {
                        await configure(tx, runtime.conversationId, {
                            compaction: checkpoint.restore,
                        });
                        delete doc.items[task.input.scheduleId]?.compacting;
                    }

                    // Replaced by an edit: the schedule is the new task's, and stays.
                    if (ownedBy(doc.items[task.input.scheduleId], runtime)) {
                        delete doc.items[task.input.scheduleId];
                    }

                    return { status: "terminal", outcome: { status: "aborted" } };
                }, context),
        });
    }

    /**
     * Shape the message of agentic schedules: `shaper` writes each one as it goes out. Returns how to stop. With none,
     * an agentic schedule sends its own text, as any other does.
     */
    shapeMessage(shaper: ScheduleShaper): () => void {
        this.#shapers.push(shaper);

        return () => {
            const at = this.#shapers.lastIndexOf(shaper);

            if (at >= 0) {
                this.#shapers.splice(at, 1);
            }
        };
    }

    /** Send a schedule's message, unless it may not go out anymore; then wait for the next time, or finish. */
    async #send(
        input: ScheduleInput,
        state: ScheduleState,
        runtime: Runtime,
        context: Context,
    ): Promise<void> {
        const compacted = state.phase === "send" && state.compacted === true;
        const id = input.scheduleId;
        const conversationId = runtime.conversationId;
        const schedule = await stored(runtime, id, context);
        const conversation = await runtime.conversation(conversationId, context);

        if (schedule === undefined || conversation === undefined) {
            return runtime.commit(() => finished, context);
        }

        // A shaper started on this sending before a restart: it kept something for it (`save`), and it only starts in
        // the window. The window's end since then does not cost the sending, when a shaper runs for it again (`ran`);
        // with none now, the commit that sends checks the window, as for any sending.
        const shapingStarted =
            schedule.agentic === true &&
            state.phase === "send" &&
            state.run === schedule.runs &&
            state.shaped !== undefined;

        // Due in its window but late past its end (the server was down, or PiP held it): it waits for the next run.
        if (
            !shapingStarted &&
            schedule.every !== undefined &&
            outsideWindow(schedule.every, runtime.now(), schedule.zone)
        ) {
            return runtime.commit(async (tx) => {
                const item = (await tx.doc(ScheduleDoc, conversationId)).items[id];

                if (!ownedBy(item, runtime)) {
                    return finished;
                }

                if (item.paused === undefined && item.every !== undefined) {
                    item.next = nextRepeat(item.every, runtime.now(), item.zone);
                }

                return { status: "running", checkpoint: { phase: "wait" } } as const;
            }, context);
        }

        const userId = schedule.by ?? schedule.requestedBy;

        // Wait while PiP is off, the session's tasks are paused, or its person needs to link an authenticator again.
        // Its `runs` stays, so a sending this replaces keeps its request id.
        if (
            this.#waitsForPip(conversationId) ||
            !this.#app.tasksMayRun(conversationId) ||
            (userId !== undefined && this.#app.pausedPerson(userId))
        ) {
            return runtime.commit(async (tx) => {
                const item = (await tx.doc(ScheduleDoc, conversationId)).items[id];

                if (!ownedBy(item, runtime)) {
                    return finished;
                }

                item.next = runtime.now() + this.holdMs;

                return { status: "running", checkpoint: { phase: "wait" } } as const;
            }, context);
        }

        const requestId = sendingRequest(schedule, schedule.runs);
        const stopped = this.#stopped(conversationId, schedule);
        const last = lastSending(schedule, input);
        // Its last message, not yet in the transcript: the session has not taken it, so another would only wait too.
        // Only a repeat skips: one edited to go out once sends its one message, and never skips without end.
        const waiting =
            stopped === undefined &&
            schedule.every !== undefined &&
            last !== undefined &&
            (await this.#queued(runtime, last, context)) &&
            // Run again after a crash, this phase may find its own message sent already: that one counts as sent.
            !(await this.#queued(runtime, requestId, context, true));

        if (waiting) {
            return this.#skip(id, runtime, context);
        }

        if (
            !compacted &&
            schedule.compactBefore === true &&
            stopped === undefined &&
            last !== undefined &&
            (await this.#startCompaction(id, last, runtime, context))
        ) {
            return;
        }

        // A shaper can take minutes: the commit that sends reads the schedule again, and asks again whether it may go.
        const shaping =
            stopped === undefined && schedule.agentic === true
                ? await this.#shape(schedule, state, runtime, context)
                : { ran: false };

        const shaped = shaping.shaped;
        // `closed`: the window closed before its writer could start, so this time sends nothing, also when the clock
        // reads inside the window again by the commit; the commit still asks first whether it may go on at all.
        const window: SendWindow =
            shaping.closed === true ? "closed" : shaping.ran ? "started" : "check";

        // Sent in the commit that reads the schedule again, so an edit or cancel either comes first, and nothing goes
        // out, or after, and the message went out as it was. The request id makes a run again after a crash send once.
        // A Stop under way would withdraw a message that goes in now, and a one-shot would be gone: it waits for the
        // Stop, and then reads the schedule again. A sending its shaper took past the window's end still goes: the
        // window was open when it started (checked above), and the writer's minutes do not cost it its sending.
        await afterStops(
            () =>
                this.#sendNow(
                    id,
                    requestId,
                    conversation,
                    runtime,
                    context,
                    shaped,
                    window,
                    schedule.next,
                ),
            context,
        );
    }

    /** The commit that sends a schedule's message, or finds why it may not go now. */
    async #sendNow(
        id: string,
        requestId: string,
        conversation: NonNullable<Awaited<ReturnType<Runtime["conversation"]>>>,
        runtime: Runtime,
        context: Context,
        shaped?: Shaped,
        window: SendWindow = "check",
        /** When this time was due: a time a closed window rejected never comes again. */
        due?: number,
    ): Promise<void> {
        const conversationId = runtime.conversationId;

        await runtime.commit(async (tx) => {
            const doc = await tx.doc(ScheduleDoc, conversationId);
            const item = doc.items[id];

            if (!ownedBy(item, runtime)) {
                return finished;
            }

            if (item.paused !== undefined) {
                return { status: "running", checkpoint: { phase: "wait" } };
            }

            // The time after which the next one comes: past a time a closed window rejected, also when the clock was set
            // back meanwhile, so it never comes back.
            const after =
                window === "closed" ? Math.max(runtime.now(), due ?? item.next) : runtime.now();
            // A wait that passes: after a closed window, until the next time after the rejected one, which `#send` holds
            // again while the wait lasts; else for a while, as `#send` waits.
            const hold = () =>
                window === "closed" && item.every !== undefined
                    ? nextRepeat(item.every, after, item.zone)
                    : runtime.now() + this.holdMs;

            // Asked again here: PiP can be turned off while this sending waited for a Stop or a compaction.
            if (this.#waitsForPip(conversationId)) {
                item.next = hold();

                return { status: "running", checkpoint: { phase: "wait" } };
            }

            const userId = item.by ?? item.requestedBy;

            // A writer can take minutes: its person may have to link an authenticator again meanwhile. That passes, so
            // the schedule waits, as `#send` has it wait, and is not cancelled.
            if (item.agentic === true && userId !== undefined && this.#app.pausedPerson(userId)) {
                item.next = hold();

                return { status: "running", checkpoint: { phase: "wait" } };
            }

            const refusal = this.#stopped(conversationId, item);

            if (refusal === undefined) {
                // A queue lookup or commit wait can pass the window's end after the first check.
                if (
                    item.every !== undefined &&
                    (window === "closed" ||
                        (window === "check" && outsideWindow(item.every, runtime.now(), item.zone)))
                ) {
                    item.next = nextRepeat(item.every, after, item.zone);

                    return { status: "running", checkpoint: { phase: "wait" } };
                }

                const root = this.#app.rootOf(conversationId);
                const sessions = await tx.doc(SessionsDoc);
                const meta = sessions.items[String(root)];

                if (meta?.worktreeReleased !== undefined) {
                    const userId = item.by ?? item.requestedBy;
                    const who = (userId === undefined
                        ? undefined
                        : this.#app.config.userById(userId)) ?? {
                        id: "pi",
                        name: "Pi",
                    };

                    delete doc.items[id];
                    addActivity(
                        await tx.doc(ChatDoc, conversationId),
                        who,
                        `scheduled “${snippet(item.text, 60)}”, which was cancelled: the worker's worktree was released after completion.`,
                        runtime.now(),
                    );

                    return finished;
                }

                if (meta?.worktreeReleaseHandoff !== undefined) {
                    delete meta.worktreeReleaseHandoff;
                }

                this.#app.sessionCleanup.autoWorktreeCleanup.cancelCompletionRelease(
                    conversationId,
                );
                await this.#app.commands.gate(tx, conversationId);
                await conversation.admit(tx, {
                    type: "input",
                    content: shaped?.content ?? item.content,
                    whenBusy: "followUp",
                    requestId,
                });
                doc.delivered = true;
            } else if (refusal.transient && item.every !== undefined) {
                // A repeating schedule survives a transient spend limit: skip this occurrence and keep waiting.
                item.skipped = (item.skipped ?? 0) + 1;
                item.next = nextRepeat(item.every, after, item.zone);
                addActivity(
                    await tx.doc(ChatDoc, conversationId),
                    refusal.who,
                    `scheduled “${snippet(item.text, 60)}”, which was skipped: ${refusal.why}.`,
                    runtime.now(),
                );

                return { status: "running", checkpoint: { phase: "wait" } };
            } else {
                delete doc.items[id];
                addActivity(
                    await tx.doc(ChatDoc, conversationId),
                    refusal.who,
                    `scheduled “${snippet(item.text, 60)}”, which was cancelled: ${refusal.why}.`,
                    runtime.now(),
                );

                return finished;
            }

            if (shaped !== undefined) {
                addActivity(
                    await tx.doc(ChatDoc, conversationId),
                    { id: "pi", name: "Pi" },
                    `sent the agentic schedule “${snippet(item.text, 60)}”: ${shaped.note}`,
                    runtime.now(),
                );
                item.lastSent = shaped.text;
                item.lastNote = shaped.note;
            }

            if (item.every === undefined) {
                delete doc.items[id];

                return finished;
            }

            item.runs += 1;
            item.next = nextRepeat(item.every, runtime.now(), item.zone);

            return { status: "running", checkpoint: { phase: "wait" } };
        }, context);
    }

    /**
     * Pi Durable keeps the newest `keepRecentTokens`, so until the compaction is done that setting is the estimate of
     * the last message and all after it, for its model too (a model's setting beats a conversation's). False when the
     * session is busy or compacting (the cut would move meanwhile), or when nothing comes before.
     */
    async #startCompaction(
        id: string,
        last: string,
        runtime: Runtime,
        context: Context,
    ): Promise<boolean> {
        const app = this.#app;
        const conversationId = runtime.conversationId;

        const live = await runtime.snapshot(LiveDoc, conversationId, context);

        // A run resumed after a restart is in the live document before the app counts it busy.
        if (
            app.isBusy(conversationId) ||
            live?.run !== undefined ||
            (live?.compactions?.length ?? 0) > 0
        ) {
            app.log(
                `Schedule ${id} in session ${String(conversationId)} sends without compacting first: the session is busy.`,
            );

            return false;
        }

        const record = await app.harness.commit(
            (tx) => tx.submissionByRequest(conversationId, last),
            context,
        );
        const view = await runtime.context(conversationId, context);
        const from = view.entries.findIndex((entry) => entry.id === record?.entry);
        const ref = (await runtime.agent(context)).model;

        // Not in the context anymore, or nothing before it to compact.
        if (from <= (view.head === undefined ? 0 : 1) || ref === undefined) {
            return false;
        }

        let keep = 0;

        for (const messages of view.contributions.slice(from)) {
            for (const message of messages) {
                keep += estimateMessageTokens(message);
            }
        }

        if (keep === 0) {
            return false;
        }

        const model = `${ref.provider}/${ref.modelId}`;
        let moved = false;

        await runtime.commit(async (tx) => {
            const items = (await tx.doc(ScheduleDoc, conversationId)).items;
            const item = items[id];

            if (!ownedBy(item, runtime)) {
                return finished;
            }

            moved = true;

            // Another schedule of this session compacts now: its settings are not the conversation's own, so this one
            // sends without compacting, as for a busy session.
            if (
                this.#stopped(conversationId, item) !== undefined ||
                Object.values(items).some((each) => each.compacting === true)
            ) {
                return { status: "running", checkpoint: { phase: "send", compacted: true } };
            }

            item.compacting = true;
            const own = (await tx.doc(AgentDoc, conversationId)).compaction;
            const restore =
                own === undefined ? null : (JSON.parse(JSON.stringify(own)) as CompactionSettings);

            await configure(tx, conversationId, {
                compaction: {
                    ...restore,
                    keepRecentTokens: keep,
                    modelOverrides: {
                        ...restore?.modelOverrides,
                        [model]: { ...restore?.modelOverrides?.[model], keepRecentTokens: keep },
                    },
                },
            });

            return { status: "running", checkpoint: { phase: "compact", restore } };
        }, context);

        return moved;
    }

    /**
     * A compaction that fails or finds nothing to compact sends all the same. A restart before its task is in the
     * checkpoint starts another: it finds nothing to compact once the first is placed, or is stale.
     */
    async #compact(
        id: string,
        state: Extract<ScheduleState, { phase: "compact" }>,
        runtime: Runtime,
        context: Context,
    ): Promise<void> {
        const app = this.#app;
        const conversationId = runtime.conversationId;

        if (state.compaction === undefined) {
            let compaction: TaskId<CompactionResult> | undefined;

            try {
                const conversation = await app.conversation(conversationId);
                const item = await stored(runtime, id, context);

                if (item !== undefined && this.#stopped(conversationId, item) === undefined) {
                    compaction = await conversation.compact(undefined, context);
                }
            } catch (error) {
                app.log(
                    `A schedule in session ${String(conversationId)} did not compact before sending: ${describe(error)}`,
                );
            }

            if (compaction !== undefined) {
                return runtime.commit(
                    () => ({ status: "running", checkpoint: { ...state, compaction } }),
                    context,
                );
            }
        } else {
            try {
                const { outcome } = (await runtime.waitForTask(state.compaction, context)).state;
                const submissionId =
                    outcome.status === "completed" ? outcome.result.submissionId : undefined;

                // The summary goes in once the conversation is idle: the message goes after it.
                if (submissionId !== undefined) {
                    await (await app.harness.submission(submissionId, context))?.wait(context);
                }
            } catch (error) {
                // Ended by a stop or a restart: the next run of this phase, or the abort, restores the settings.
                if (runtime.signal.aborted) {
                    throw error;
                }

                app.log(
                    `A schedule in session ${String(conversationId)} did not wait for its compaction: ${describe(error)}`,
                );
            }
        }

        return runtime.commit(async (tx) => {
            await configure(tx, conversationId, { compaction: state.restore });
            delete (await tx.doc(ScheduleDoc, conversationId)).items[id]?.compacting;

            return { status: "running", checkpoint: { phase: "send", compacted: true } };
        }, context);
    }

    /**
     * Whether the message sent with `requestId` waits in the conversation's queue, not yet taken into a run. `any`: whether
     * it was sent at all, in any state.
     */
    async #queued(
        runtime: Runtime,
        requestId: string,
        context: Context,
        any = false,
    ): Promise<boolean> {
        const conversationId = runtime.conversationId;
        const record = await this.#app.harness.commit(
            (tx) => tx.submissionByRequest(conversationId, requestId),
            context,
        );

        return record !== undefined && (any || record.status === "queued");
    }

    /**
     * Skip this time of a repeat whose last message still waits in the queue: count it on the schedule, say so in the
     * chat (one line, updated while the skips go on), and wait for the next time. `runs` stays, so the message that
     * waits keeps its request id and the next check finds it.
     */
    async #skip(id: string, runtime: Runtime, context: Context): Promise<void> {
        const conversationId = runtime.conversationId;

        await runtime.commit(async (tx) => {
            const doc = await tx.doc(ScheduleDoc, conversationId);
            const item = doc.items[id];

            if (!ownedBy(item, runtime)) {
                return finished;
            }

            const now = runtime.now();

            item.skipped = (item.skipped ?? 0) + 1;
            item.skippedAt = now;
            // A one-time message has no next time; it never has a message of its own waiting either.
            item.next = item.every === undefined ? now : nextRepeat(item.every, now, item.zone);
            sayWhatWasSkipped(await tx.doc(ChatDoc, conversationId), item.text, now);

            return { status: "running", checkpoint: { phase: "wait" } };
        }, context);
        this.#app.log(
            `Schedule ${id} in session ${String(conversationId)} skipped a time: its last message still waits in the queue.`,
        );
    }

    /**
     * What an agentic schedule sends this time, from the newest shaper: kept in the task's state, so the same sending
     * after a restart finds what the shaper saved. `shaped` undefined sends the schedule's own message: with no shaper,
     * or one that gives nothing or fails. `ran`: a shaper ran, and the sending started in its window. `closed`: the
     * window closed before a shaper could start, so this time sends nothing.
     */
    async #shape(
        schedule: Schedule,
        state: ScheduleState,
        runtime: Runtime,
        context: Context,
    ): Promise<{ shaped?: Shaped; ran: boolean; closed?: true }> {
        const shaper = this.#shapers.at(-1);

        if (shaper === undefined) {
            return { ran: false };
        }

        const app = this.#app;
        const id = runtime.conversationId;
        const payer = schedule.by ?? schedule.requestedBy ?? app.spend.payer(id);
        const agent = await app.agentState(id);
        const providerSession = (await runtime.snapshot(ProviderDoc, id, context))?.sessionId;
        let kept = state.phase === "send" && state.run === schedule.runs ? state.shaped : undefined;
        // Why this sending may not go on now, asked again at each step: its person can no longer steer here, or is
        // paused, or the worktree was released, or a spend limit holds it.
        const stoppedNow = () => this.#stopped(id, schedule)?.why;

        const live = () => {
            const person = app.steeringUser(id, payer);

            if (person === undefined) {
                throw new HttpError(403, "The schedule requester can no longer steer here.");
            }

            app.requireLiveApproval(id, person);
        };

        const refuseWhenStopped = () => {
            const why = stoppedNow();

            if (why !== undefined) {
                throw new Error(`This schedule may not go on: ${why}.`);
            }
        };

        const run: ScheduleShapeRun = {
            conversationId: id,
            schedule,
            run: schedule.runs + 1,
            ...(schedule.lastSent === undefined ? {} : { lastSent: schedule.lastSent }),
            signal: runtime.signal,
            cwd: app.cwdOf(id),
            env: app.envFor(id),
            ...(agent?.model === undefined ? {} : { model: agent.model }),
            ...(agent?.thinkingLevel === undefined ? {} : { thinkingLevel: agent.thinkingLevel }),
            checkpoint: () => kept,
            save: async (value) => {
                await runtime.commit(
                    () => ({
                        status: "running",
                        // A compaction before this sending is done: a restart does not start another.
                        checkpoint: {
                            phase: "send",
                            ...(state.phase === "send" && state.compacted === true
                                ? { compacted: true }
                                : {}),
                            run: schedule.runs,
                            shaped: value,
                        },
                    }),
                    context,
                );
                kept = value;
            },
            readSession: async (options) => {
                refuseWhenStopped();
                live();

                // Redacted inside, so a bound (`maxChars`) holds for the text as it leaves.
                return await app.pip.readSession(id, {
                    ...options,
                    pages: true,
                    redact: (text) => app.hidden.replace(text, id),
                });
            },
            complete: async (ref, request, options) => {
                // Nothing goes to a provider once the schedule may not go on: what the writer read stays here.
                refuseWhenStopped();
                const model = app.models.getModel(ref.provider, ref.modelId);

                if (model === undefined) {
                    throw new Error(`${ref.provider}/${ref.modelId} is not a known model.`);
                }

                live();
                const reply = await app.models.completeSimple(
                    model,
                    request,
                    noWait({
                        signal: options?.signal ?? runtime.signal,
                        ...(options?.reasoning === undefined || options.reasoning === "off"
                            ? {}
                            : { reasoning: options.reasoning }),
                        ...(options?.maxTokens === undefined
                            ? {}
                            : { maxTokens: options.maxTokens }),
                        ...(providerSession === undefined ? {} : { sessionId: providerSession }),
                    }),
                );

                await app.spend.recordModelUsage(id, payer, reply);

                return reply;
            },
            heldBack: () => {
                try {
                    live();
                } catch (error) {
                    if (error instanceof HttpError) {
                        return error.message;
                    }

                    throw error;
                }

                return stoppedNow() ?? app.spend.heldBack(id, payer);
            },
            redact: (text) => app.hidden.replace(text, id),
        };
        let shape: ScheduleShape | undefined;

        // Asked again just before it starts, after what was awaited since the first check: a writer starts only in the
        // window, so its checkpoint can stand for that after a restart. Past the window's end, none starts, and this
        // time sends nothing (`closed`).
        if (
            kept === undefined &&
            schedule.every !== undefined &&
            outsideWindow(schedule.every, runtime.now(), schedule.zone)
        ) {
            return { ran: false, closed: true };
        }

        try {
            live();
        } catch {
            // The plain schedule still follows the separate rule for when its tasks may run.
            return { ran: false };
        }

        try {
            shape = await shaper(run);
        } catch (error) {
            // Cancelled meanwhile: the task ends with it, and sends nothing.
            if (runtime.signal.aborted) {
                throw error;
            }

            app.log(`schedule ${schedule.id}: its shaper failed: ${describe(error)}`);

            return { ran: true };
        }

        const failure =
            shape !== undefined && "failure" in shape
                ? snippet(shape.failure, FAILURE_CHARS)
                : undefined;
        // A failure sends the whole instruction, as the schedule has it: only the line before it is cut.
        const text =
            failure !== undefined
                ? `(${failure} The schedule's instruction follows as it is.)\n${schedule.text}`
                : shape !== undefined && "text" in shape
                  ? shape.text.trim().slice(0, SHAPED_CHARS)
                  : "";

        if (text === "") {
            return { ran: true };
        }

        const by = schedule.by === undefined ? undefined : app.config.userById(schedule.by);
        const content =
            by === undefined
                ? `${SCHEDULED_PREFIX}${text}`
                : app.commands.messageText(by, `${SCHEDULED_PREFIX}${text}`);

        return {
            ran: true,
            shaped: {
                content,
                text,
                note: snippet(shape?.note ?? "a module wrote the message", 300),
            },
        };
    }

    /** Whether a conversation is a PiP whose person cannot have it now (its extension is off). */
    #waitsForPip(conversationId: ConversationId): boolean {
        const app = this.#app;
        const userId = app.sessionMeta(conversationId)?.pip;

        if (userId === undefined) {
            return false;
        }

        const person = app.config.userById(userId);

        return person === undefined || !app.pip.available(person);
    }

    /**
     * Why a schedule may not go out now, and who set it up: the person it is for is paused or can no longer steer
     * here, or a spend limit is reached. Undefined when it may go out.
     */
    #stopped(
        conversationId: ConversationId,
        schedule: Schedule,
    ): { who: { id: string; name: string }; why: string; transient?: true } | undefined {
        const app = this.#app;
        const pi = { id: "pi", name: "Pi" };
        const userId = schedule.by ?? schedule.requestedBy;

        if (userId === undefined) {
            return { who: pi, why: "no requester is known" };
        }

        const person = app.config.userById(userId);
        // Someone removed since is named as the message names them.
        const named = person ?? {
            id: userId,
            name: FROM_PREFIX.exec(schedule.content)?.[1] ?? "Someone",
        };
        const who = schedule.by === undefined ? pi : named;

        if (app.pausedPerson(userId)) {
            return { who, why: "they link an authenticator first" };
        }

        if (app.steeringUser(conversationId, userId) === undefined) {
            return {
                who,
                why: `${schedule.by === undefined ? named.name : "they"} can no longer steer here`,
            };
        }

        if (app.releasedWorktreeMessage(conversationId) !== undefined) {
            return {
                who,
                why: "the worker's worktree was released after completion",
            };
        }

        const why = app.spend.heldBack(conversationId, userId);

        return why === undefined ? undefined : { who, why, transient: true };
    }

    /** Why a schedule would not go out now, were it its time. */
    held(conversationId: ConversationId, schedule: Schedule): string | undefined {
        return this.#stopped(conversationId, schedule)?.why;
    }

    /** Whether schedules run now: their extension is on. */
    get running(): boolean {
        return this.#app.loader.extensionNames().includes(SCHEDULES_EXTENSION);
    }

    /**
     * Set up a message to Pi. Throws an HttpError a person can act on when the time or the message will not do.
     * `saving`: the context of its save: a person's carries their check (`app.ts` `admission`), and a tool call's own,
     * stopped, saves no schedule.
     */
    async add(
        conversationId: ConversationId,
        request: ScheduleRequest,
        saving: Context = context,
    ): Promise<Schedule> {
        const app = this.#app;

        if (!this.running) {
            throw new HttpError(409, "Schedules are turned off in Extensions.");
        }

        // A subagent's would show in no session's list.
        if (app.sessionMeta(conversationId) === undefined) {
            throw new HttpError(400, "Only sessions can have scheduled messages.");
        }

        app.requireWorktreeNotReleased(conversationId);

        // Its writer reads the session it is in: PiP's own conversation is not one to read.
        if (request.agentic === true && app.sessionMeta(conversationId)?.pip !== undefined) {
            throw new HttpError(400, "Only sessions can have agentic schedules.");
        }

        const limits = this.limits;
        const zone = request.zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
        let parsed: ReturnType<typeof parseWhen>;

        try {
            parsed =
                request.at === undefined
                    ? parseWhen(request.when, app.now(), zone, {
                          repeatMinutes: limits.repeatMinutes,
                          aheadMs: limits.aheadDays * 24 * 60 * 60_000,
                      })
                    : { ...this.#timeOf(request.at, zone), rest: "" };
        } catch (error) {
            throw new HttpError(400, describe(error));
        }

        if (request.text !== undefined && parsed.rest !== "") {
            throw new HttpError(
                400,
                `“${parsed.rest}” is not part of a time. ${request.when.trim()}?`,
            );
        }

        const text = (request.text ?? parsed.rest).trim();

        if (text === "") {
            throw new HttpError(400, "Say what Pi should get, after when.");
        }

        if (text.length > limits.chars) {
            throw new HttpError(
                413,
                `Scheduled messages are limited to ${limits.chars} characters.`,
            );
        }

        const by = request.by;
        const content =
            by === undefined
                ? `${SCHEDULED_PREFIX}${text}`
                : app.commands.messageText(by, `${SCHEDULED_PREFIX}${text}`);

        return app.harness.commit(async (tx) => {
            await app.requireUnfenced(tx, conversationId);
            const doc = await tx.doc(ScheduleDoc, conversationId);

            if (app.steeringUser(conversationId, by?.id ?? request.requestedBy) === undefined) {
                throw new HttpError(403, "A schedule needs someone who can steer here.");
            }

            const same =
                request.key === undefined
                    ? undefined
                    : Object.values(doc.items).find((item) => item.key === request.key);

            if (same !== undefined) {
                return JSON.parse(JSON.stringify(same)) as Schedule;
            }

            if (Object.keys(doc.items).length >= limits.perSession) {
                throw new HttpError(
                    409,
                    `A session can have ${limits.perSession} scheduled messages at most.`,
                );
            }

            let id = randomUUID().slice(0, 6);

            while (Object.hasOwn(doc.items, id)) {
                id = randomUUID().slice(0, 6);
            }

            const taskId = await tx.createTask(
                this.task,
                { scheduleId: id },
                { ownership: { kind: "conversation" }, background: true, conversationId },
            );
            const schedule: Schedule = {
                id,
                text,
                content,
                next: parsed.next,
                ...(parsed.every === undefined ? {} : { every: parsed.every }),
                ...(request.agentic === true ? { agentic: true } : {}),
                zone,
                ...(by === undefined ? {} : { by: by.id }),
                ...(by !== undefined || request.requestedBy === undefined
                    ? {}
                    : { requestedBy: request.requestedBy }),
                createdAt: app.now(),
                runs: 0,
                taskId,
                ...(request.key === undefined ? {} : { key: request.key }),
                ...(request.compactBefore === true ? { compactBefore: true } : {}),
            };

            doc.items[id] = schedule;

            return schedule;
        }, saving);
    }

    /**
     * Change a schedule: what Pi gets, and when (a moment for one that goes out once, a repeat, or a repeat with its first
     * time). It goes out as the work of `by`, who changed it last. Its task sleeps until the old time, so a new task takes
     * it over, and the old one, aborted, finds the schedule no longer its own. Throws an HttpError a person can act on.
     */
    async update(
        conversationId: ConversationId,
        scheduleId: string,
        change: {
            text: string;
            next?: number;
            every?: Repeat;
            zone?: string;
            /** The version the change was made from (its `revision`): one edited since is refused. */
            version?: string;
            by: { id: string; name: string };
            compactBefore?: boolean;
        },
        /** The context of its save; a person's carries their check (`app.ts` `admission`). */
        saving: Context = context,
    ): Promise<Schedule> {
        const app = this.#app;

        if (!this.running) {
            throw new HttpError(409, "Schedules are turned off in Extensions.");
        }

        const limits = this.limits;
        const text = change.text.trim();

        if (text === "") {
            throw new HttpError(400, "Say what Pi should get.");
        }

        if (text.length > limits.chars) {
            throw new HttpError(
                413,
                `Scheduled messages are limited to ${limits.chars} characters.`,
            );
        }

        const content = app.commands.messageText(change.by, `${SCHEDULED_PREFIX}${text}`);
        let replaced: Schedule["taskId"] | undefined;

        const updated = await app.harness.commit(async (tx) => {
            await app.requireUnfenced(tx, conversationId);
            const doc = await tx.doc(ScheduleDoc, conversationId);
            const item = own(doc.items, scheduleId);

            if (item === undefined) {
                throw new HttpError(404, "No such scheduled message");
            }

            if (change.version !== undefined && change.version !== String(item.revision ?? 0)) {
                throw new HttpError(409, "Someone changed this schedule while you edited it.");
            }

            const zone = change.zone ?? item.zone;
            let next: number;

            try {
                next = this.#timeOf(change, zone).next;
            } catch (error) {
                throw new HttpError(400, describe(error));
            }

            replaced = item.taskId;
            item.taskId = await this.#handOff(tx, conversationId, item);
            item.revision = (item.revision ?? 0) + 1;
            item.text = text;
            item.content = content;
            item.next = next;
            item.zone = zone;
            item.by = change.by.id;
            delete item.requestedBy;

            if (change.every === undefined) {
                delete item.every;
            } else {
                item.every = change.every;
            }

            if (change.compactBefore === true) {
                item.compactBefore = true;
            } else if (change.compactBefore === false) {
                delete item.compactBefore;
            }

            return JSON.parse(JSON.stringify(item)) as Schedule;
        }, saving);

        // The old task finds the schedule no longer its own and ends.
        if (replaced !== undefined) {
            await app.harness.abortTask(replaced, context).catch(() => undefined);
        }

        return updated;
    }

    /**
     * A new task for a schedule an edit or a pause changes, before it changes who it is by: the new task keeps the
     * request id of the message the old one sent last, so a message that still waits is found.
     */
    async #handOff(
        tx: Tx,
        conversationId: ConversationId,
        item: Schedule,
    ): Promise<Schedule["taskId"]> {
        const old = (await tx.task(item.taskId))?.input as ScheduleInput | undefined;
        const request = lastSending(item, old);

        return tx.createTask(
            this.task,
            {
                scheduleId: item.id,
                ...(request === undefined ? {} : { last: { runs: item.runs, request } }),
            },
            { ownership: { kind: "conversation" }, background: true, conversationId },
        );
    }

    /**
     * When a schedule given as data goes out first: `next` for one that goes out once, or for a repeat every so many
     * minutes without a window when given; else the repeat's next time. Throws with a short explanation when `next`
     * will not do.
     */
    #timeOf(at: { next?: number; every?: Repeat }, zone: string): { next: number; every?: Repeat } {
        const now = this.#app.now();
        const aheadMs = this.limits.aheadDays * 24 * 60 * 60_000;

        if (at.every === undefined) {
            return { next: checkMoment(at.next, now, { aheadMs }) };
        }

        const next =
            at.next !== undefined && "minutes" in at.every && at.every.window === undefined
                ? checkMoment(at.next, now, { aheadMs })
                : nextRepeat(at.every, now, zone);

        return { next, every: at.every };
    }

    /**
     * Pause a schedule, or resume it. Paused, it sends nothing and keeps its place. Resumed, a repeat goes on from its
     * next time still to come; one that goes out once and whose time passed while paused goes out now. Either way a
     * new task takes it over, as for an edit, so a sending under way when it was paused is the last. Returns it, and
     * whether this call changed it: decided in the commit, so of two at once only the one that changed it says so.
     * Throws a 404 for no such schedule.
     */
    async pause(
        conversationId: ConversationId,
        scheduleId: string,
        paused: boolean,
        by: { id: string },
        /** The context of its save; a person's carries their check (`app.ts` `admission`). */
        saving: Context = context,
    ): Promise<{ schedule: Schedule; changed: boolean }> {
        const app = this.#app;

        if (!this.running) {
            throw new HttpError(409, "Schedules are turned off in Extensions.");
        }

        let replaced: Schedule["taskId"] | undefined;

        const schedule = await app.harness.commit(async (tx) => {
            // Pausing stops work, so a fenced session may; resuming would start it again.
            if (!paused) {
                await app.requireUnfenced(tx, conversationId);
            }

            const doc = await tx.doc(ScheduleDoc, conversationId);
            const item = own(doc.items, scheduleId);

            if (item === undefined) {
                throw new HttpError(404, "No such scheduled message");
            }

            if ((item.paused !== undefined) === paused) {
                return JSON.parse(JSON.stringify(item)) as Schedule;
            }

            replaced = item.taskId;
            item.taskId = await this.#handOff(tx, conversationId, item);

            if (paused) {
                item.paused = { at: app.now(), by: by.id };
            } else {
                delete item.paused;

                if (item.every !== undefined && item.next <= app.now()) {
                    item.next = nextRepeat(item.every, app.now(), item.zone);
                }
            }

            return JSON.parse(JSON.stringify(item)) as Schedule;
        }, saving);

        if (replaced !== undefined) {
            await app.harness.abortTask(replaced, context).catch(() => undefined);
        }

        return { schedule, changed: replaced !== undefined };
    }

    /** Stop a schedule: it sends nothing more. Returns it; undefined when there is no such schedule. */
    async cancel(
        conversationId: ConversationId,
        scheduleId: string,
    ): Promise<Schedule | undefined> {
        // Removed and read in one commit, so an edit that hands it to a new task in between cannot leave that task
        // behind: the task stopped is the one it had when it was removed. The task, finding it gone, sends nothing more.
        const schedule = await this.#app.harness.commit(async (tx) => {
            const doc = await tx.doc(ScheduleDoc, conversationId);
            const item = own(doc.items, scheduleId);

            if (item === undefined) {
                return undefined;
            }

            delete doc.items[scheduleId];

            return JSON.parse(JSON.stringify(item)) as Schedule;
        }, context);

        if (schedule !== undefined) {
            await this.#app.harness.abortTask(schedule.taskId, context).catch(() => undefined);
        }

        return schedule;
    }

    /** A conversation's schedules, soonest first. */
    async list(conversationId: ConversationId): Promise<Schedule[]> {
        const items = Object.values(
            (await this.#app.harness.snapshot(ScheduleDoc, conversationId, context))?.items ?? {},
        );

        return items.sort((a, b) => a.next - b.next);
    }

    /**
     * Whether `[scheduled]` guidance is relevant to `conversationId`: O(1) scoped check of `ScheduleDoc`
     * for active schedules or a prior scheduled delivery (preserving one-shot delivery across restarts
     * without scanning conversation history on every prompt render).
     */
    async relevant(conversationId: ConversationId): Promise<boolean> {
        const doc = await this.#app.harness.snapshot(ScheduleDoc, conversationId, context);

        return doc !== undefined && (doc.delivered === true || Object.keys(doc.items).length > 0);
    }
}
