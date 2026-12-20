/**
 * Messages to Pi that go out later, or on repeat. Each schedule is a durable task that sleeps until its time, sends
 * its message, and for a repeat goes back to sleep until the next time. A restart while it sleeps continues the
 * sleep, and one that comes after the time sends at once. Each sending has its own request id, so a restart in the
 * middle of one never sends twice. A schedule goes out only while its person may still steer the session and no
 * spend limit is reached; otherwise it is cancelled, with a line in the chat saying why. One in PiP's conversation
 * waits while PiP is turned off, and goes out once it is back. The schedules extension
 * (`extensions/schedules.ts`) installs the task and gives Pi a tool to schedule its own follow-ups; while it is off,
 * nothing goes out. A module can shape what an agentic schedule sends (`shapeMessage`): its result is kept in the
 * task's state for that sending, so a restart sends the same text, once.
 */
import { randomUUID } from "node:crypto";
import type { Context, JsonValue } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type {
    AssistantMessage,
    Context as ModelContext,
    ModelThinkingLevel,
} from "@earendil-works/pi-ai";
import {
    type ConversationId,
    defineTask,
    type ModelRef,
    ProviderDoc,
    type Task,
    type TaskRuntime,
} from "@earendil-works/pi-durable";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import type { PocketApp } from "./app.ts";
import { addActivity } from "./collab.ts";
import { ChatDoc, type Schedule, ScheduleDoc } from "./docs.ts";
import { describe, HttpError } from "./errors.ts";
import { FROM_PREFIX } from "./entry-format.ts";
import { noWait } from "./limit-gate.ts";
import { snippet } from "./projection.ts";
import { ownRequest, requestFor } from "./requests.ts";
import { nextRepeat, parseWhen } from "./when.ts";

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
export type SessionReadOptions = { entries?: number; answerFrom?: number; before?: number };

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
    /** Why no more model work may start now (a spend limit), or undefined. */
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

type ScheduleInput = { scheduleId: string };
/** `send` keeps a shaper's checkpoint for the sending `run` (the schedule's `runs` then). */
type ScheduleState = { phase: "wait" } | { phase: "send"; run?: number; shaped?: JsonValue };
type Runtime = TaskRuntime<ScheduleInput, ScheduleState, null, object>;

/** The schedule as stored now; undefined once it was cancelled. */
async function stored(
    runtime: Runtime,
    scheduleId: string,
    context: Context,
): Promise<Schedule | undefined> {
    return (await runtime.snapshot(ScheduleDoc, runtime.conversationId, context))?.items[
        scheduleId
    ];
}

const finished = { status: "terminal", outcome: { status: "completed", result: null } } as const;

export type ScheduleRequest = {
    /** When it goes out (`in 30m`, `every weekday 8:00`, …), followed by the message unless `text` is given. */
    when: string;
    text?: string;
    /** The time zone its clock times mean; the server's when absent. */
    zone?: string;
    /** Who sets it up; absent for Pi. */
    by?: { id: string; name: string };
    /** When Pi sets it up: whom Pi works for. */
    requestedBy?: string;
    /** The same key sets up the same schedule once: a tool call replayed after a restart finds the one it made. */
    key?: string;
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

                    return runtime.sleepUntil(schedule.next, { phase: "send" }, context);
                },
                send: (task, runtime, context) =>
                    this.#send(task.input.scheduleId, task.state.checkpoint, runtime, context),
            },
            abort: (task, runtime, context) =>
                runtime.commit(async (tx) => {
                    delete (await tx.doc(ScheduleDoc, runtime.conversationId)).items[
                        task.input.scheduleId
                    ];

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
        id: string,
        state: ScheduleState,
        runtime: Runtime,
        context: Context,
    ): Promise<void> {
        const conversationId = runtime.conversationId;
        const schedule = await stored(runtime, id, context);
        const conversation = await runtime.conversation(conversationId, context);

        if (schedule === undefined || conversation === undefined) {
            return runtime.commit(() => finished, context);
        }

        // PiP's conversation while PiP is off would run without PiP's rules: its schedule waits, and goes out once PiP
        // is back. Its `runs` stays, so a sending this replaces keeps its request id.
        if (this.#waitsForPip(conversationId)) {
            return runtime.commit(async (tx) => {
                const item = (await tx.doc(ScheduleDoc, conversationId)).items[id];

                if (item === undefined) {
                    return finished;
                }

                item.next = runtime.now() + this.holdMs;

                return { status: "running", checkpoint: { phase: "wait" } } as const;
            }, context);
        }

        // Sent as the person who set it up, so it shows as theirs. Pi's own are sent as Pi's, but as the work of whom Pi
        // worked for when it set them up.
        const sending = `${String(schedule.taskId)}-${schedule.runs}`;
        const requestId =
            schedule.by !== undefined
                ? ownRequest(schedule.by, `schedule-${sending}`)
                : schedule.requestedBy !== undefined
                  ? requestFor(schedule.requestedBy, `schedule-${sending}`)
                  : `schedule:${sending}`;
        let stopped = this.#stopped(conversationId, schedule);
        const shaping = stopped === undefined && schedule.agentic === true;
        const shaped = shaping ? await this.#shape(schedule, state, runtime, context) : undefined;

        // A shaper can take minutes, whatever it gives in the end: whether the schedule may go out is asked again, as
        // it is now, just before it does.
        if (shaping) {
            const now = await stored(runtime, id, context);

            if (now === undefined) {
                return runtime.commit(() => finished, context);
            }

            stopped = this.#stopped(conversationId, now);
        }

        if (stopped === undefined) {
            await conversation.submit(
                {
                    type: "input",
                    content: shaped?.content ?? schedule.content,
                    whenBusy: "followUp",
                    requestId,
                },
                context,
            );
        }

        await runtime.commit(async (tx) => {
            const doc = await tx.doc(ScheduleDoc, conversationId);
            const item = doc.items[id];

            if (item === undefined) {
                return finished;
            }

            // Run again after a crash, this phase may find a limit that the message it sent already crossed: the message
            // went out all the same, and the schedule goes on to its next time, where it is checked again.
            if (
                stopped !== undefined &&
                (await tx.submissionByRequest(conversationId, requestId)) === undefined
            ) {
                delete doc.items[id];
                addActivity(
                    await tx.doc(ChatDoc, conversationId),
                    stopped.who,
                    `scheduled “${snippet(item.text, 60)}”, which was cancelled: ${stopped.why}.`,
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
     * What an agentic schedule sends this time, from the newest shaper: kept in the task's state, so the same sending
     * after a restart finds what the shaper saved. Undefined, to send the schedule's own message, with no shaper or one
     * that gives nothing or fails.
     */
    async #shape(
        schedule: Schedule,
        state: ScheduleState,
        runtime: Runtime,
        context: Context,
    ): Promise<{ content: string; text: string; note: string } | undefined> {
        const shaper = this.#shapers.at(-1);

        if (shaper === undefined) {
            return undefined;
        }

        const app = this.#app;
        const id = runtime.conversationId;
        const payer = schedule.by ?? schedule.requestedBy ?? app.spend.payer(id);
        const agent = await app.agentState(id);
        const providerSession = (await runtime.snapshot(ProviderDoc, id, context))?.sessionId;
        let kept = state.phase === "send" && state.run === schedule.runs ? state.shaped : undefined;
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
                        checkpoint: { phase: "send", run: schedule.runs, shaped: value },
                    }),
                    context,
                );
                kept = value;
            },
            readSession: async (options) => {
                // As its person: they must still steer here, as `#stopped` found before the shaper ran.
                const steerer = schedule.by ?? schedule.requestedBy;
                const who = steerer === undefined ? undefined : app.config.userById(steerer);

                if (
                    steerer !== undefined &&
                    (who === undefined || who.role === "viewer" || !app.canSee(who, id))
                ) {
                    throw new Error("The person of this schedule can no longer steer the session.");
                }

                return app.hidden.replace(
                    await app.pip.readSession(id, { ...options, pages: true }),
                    id,
                );
            },
            complete: async (ref, request, options) => {
                const model = app.models.getModel(ref.provider, ref.modelId);

                if (model === undefined) {
                    throw new Error(`${ref.provider}/${ref.modelId} is not a known model.`);
                }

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
            heldBack: () => app.spend.heldBack(id, payer),
            redact: (text) => app.hidden.replace(text, id),
        };
        let shape: ScheduleShape | undefined;

        try {
            shape = await shaper(run);
        } catch (error) {
            // Cancelled meanwhile: the task ends with it, and sends nothing.
            if (runtime.signal.aborted) {
                throw error;
            }

            app.log(`schedule ${schedule.id}: its shaper failed: ${describe(error)}`);

            return undefined;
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
            return undefined;
        }

        const by = schedule.by === undefined ? undefined : app.config.userById(schedule.by);
        const content =
            by === undefined
                ? `${SCHEDULED_PREFIX}${text}`
                : app.commands.messageText(by, `${SCHEDULED_PREFIX}${text}`);

        return { content, text, note: snippet(shape?.note ?? "a module wrote the message", 300) };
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
     * Why a schedule may not go out anymore, and who set it up: the person it is for can no longer steer here, or a
     * spend limit is reached. Undefined when it may go out.
     */
    #stopped(
        conversationId: ConversationId,
        schedule: Schedule,
    ): { who: { id: string; name: string }; why: string } | undefined {
        const app = this.#app;
        const pi = { id: "pi", name: "Pi" };
        const userId = schedule.by ?? schedule.requestedBy;

        if (userId === undefined) {
            const why = app.spend.heldBack(conversationId);

            return why === undefined ? undefined : { who: pi, why };
        }

        const person = app.config.userById(userId);
        // Someone removed since is named as the message names them.
        const named = person ?? {
            id: userId,
            name: FROM_PREFIX.exec(schedule.content)?.[1] ?? "Someone",
        };
        const who = schedule.by === undefined ? pi : named;

        if (
            person === undefined ||
            person.role === "viewer" ||
            !app.canSee(person, conversationId)
        ) {
            return {
                who,
                why: `${schedule.by === undefined ? named.name : "they"} can no longer steer here`,
            };
        }

        const why = app.spend.heldBack(conversationId, person.id);

        return why === undefined ? undefined : { who, why };
    }

    /** Whether schedules run now: their extension is on. */
    get running(): boolean {
        return this.#app.loader.extensionNames().includes(SCHEDULES_EXTENSION);
    }

    /** Set up a message to Pi. Throws an HttpError a person can act on when the time or the message will not do. */
    async add(conversationId: ConversationId, request: ScheduleRequest): Promise<Schedule> {
        const app = this.#app;

        if (!this.running) {
            throw new HttpError(409, "Schedules are turned off in Extensions.");
        }

        // A subagent's would show in no session's list.
        if (app.sessionMeta(conversationId) === undefined) {
            throw new HttpError(400, "Only sessions can have scheduled messages.");
        }

        // Its writer reads the session it is in: PiP's own conversation is not one to read.
        if (request.agentic === true && app.sessionMeta(conversationId)?.pip !== undefined) {
            throw new HttpError(400, "Only sessions can have agentic schedules.");
        }

        const limits = this.limits;
        const zone = request.zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
        let parsed: ReturnType<typeof parseWhen>;

        try {
            parsed = parseWhen(request.when, app.now(), zone, {
                repeatMinutes: limits.repeatMinutes,
                aheadMs: limits.aheadDays * 24 * 60 * 60_000,
            });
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
            const doc = await tx.doc(ScheduleDoc, conversationId);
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
                zone,
                ...(by === undefined ? {} : { by: by.id }),
                ...(by !== undefined || request.requestedBy === undefined
                    ? {}
                    : { requestedBy: request.requestedBy }),
                createdAt: app.now(),
                runs: 0,
                taskId,
                ...(request.key === undefined ? {} : { key: request.key }),
                ...(request.agentic === true ? { agentic: true } : {}),
            };

            doc.items[id] = schedule;

            return schedule;
        }, context);
    }

    /** Stop a schedule: it sends nothing more. Returns it; undefined when there is no such schedule. */
    async cancel(
        conversationId: ConversationId,
        scheduleId: string,
    ): Promise<Schedule | undefined> {
        const schedule = (await this.list(conversationId)).find((item) => item.id === scheduleId);

        if (schedule === undefined) {
            return undefined;
        }

        // The task's abort removes the schedule; one already gone (or never run) is removed here.
        await this.#app.harness.abortTask(schedule.taskId, context).catch(() => undefined);
        await this.#app.harness.commit(async (tx) => {
            delete (await tx.doc(ScheduleDoc, conversationId)).items[scheduleId];
        }, context);

        return schedule;
    }

    /** A conversation's schedules, soonest first. */
    async list(conversationId: ConversationId): Promise<Schedule[]> {
        const items = Object.values(
            (await this.#app.harness.snapshot(ScheduleDoc, conversationId, context))?.items ?? {},
        );

        return items.sort((a, b) => a.next - b.next);
    }
}
