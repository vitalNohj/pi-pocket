/**
 * The resume gate: after a restart, the runs that the last process left unfinished go on a few at a time. The next model
 * request of each one reads its whole history into memory. Together, many long sessions can need more memory than the
 * process may have, and the server stops again. Only these first requests are spread out: once each run had its turn, all
 * of them can be at work together.
 *
 * What waits is the first model request since the restart of each conversation with an unfinished run or compaction,
 * before Pi Durable reads its history. `reader` puts that wait around the two built-in tasks that ask a model
 * (`pi.generation`, `pi.compaction`), in the registry the Harness reads. Tools do not wait: they need little memory, and
 * one can wait for another session.
 *
 * A turn ends when the answer begins, when the request ends or waits for its provider's limit (`limit-gate.ts`), when
 * nothing is left to go on, or after `turnMs`. So a slow session holds up the others only for a while, and sessions that
 * wait for each other all go on. A session that a person writes to goes at once.
 *
 * Nothing here is stored. A run waits where a stop of the server costs it nothing, not even one of its retries: the next
 * process finds it there, and it waits again.
 */
import {
    type AnyTask,
    CompactionTask,
    type ConversationId,
    GenerationTask,
    type LiveState,
    type RegistryReader,
    type RegistrySnapshot,
} from "@earendil-works/pi-durable";
import type { RunnerLink } from "./runners.ts";

export type ResumeTuning = {
    /** How many conversations have a turn at the same time. */
    atOnce: number;
    /** How long a turn lasts at most, in milliseconds. */
    turnMs: number;
};

const DEFAULT_TUNING: ResumeTuning = { atOnce: 4, turnMs: 30_000 };

type GateDeps = {
    /** The session a conversation belongs to: itself, or the one its subagent chain started from. */
    rootOf: (id: ConversationId) => ConversationId;
    /** The computer a conversation runs on; undefined for this server. */
    computer: (id: ConversationId) => Pick<RunnerLink, "awaited" | "whenOnline"> | undefined;
    /** A conversation began to wait here, or waits no more. */
    changed: (id: ConversationId) => void;
    tuning?: Partial<ResumeTuning>;
};

type Waiter = {
    id: ConversationId;
    /** Whether it can take a turn now: its computer is online. While it is not, `#next` runs again once it is. */
    ready: () => boolean;
    go: () => void;
};

type Turn = {
    timer: NodeJS.Timeout;
    /** Its request is on its way: an answer in the live document is a new one, not what a stop left there. */
    asked: boolean;
};

export class ResumeGate {
    readonly #deps: GateDeps;
    readonly #tuning: ResumeTuning;
    /** The conversations with unfinished work that had no turn since the restart. */
    readonly #held = new Set<ConversationId>();
    /** What waits here now, in the order it came: a conversation's run and its compaction can both wait. */
    #line: Waiter[] = [];
    readonly #turns = new Map<ConversationId, Turn>();
    /** The conversations a person wrote to while others were held. */
    readonly #first = new Set<ConversationId>();
    /** The built-in tasks that wait here, by name. One object each: Pi Durable compares them. */
    readonly #tasks: ReadonlyMap<string, AnyTask>;
    #closed = false;

    constructor(deps: GateDeps) {
        this.#deps = deps;
        this.#tuning = { ...DEFAULT_TUNING, ...deps.tuning };
        this.#tasks = new Map<string, AnyTask>(
            [this.#generation(), this.#compaction()].map((task) => [task.definition.name, task]),
        );
    }

    /** `registry` as the Harness reads it: the tasks that ask a model wait for their turn. */
    reader(registry: RegistryReader): RegistryReader {
        let from: RegistrySnapshot | undefined;
        let gated: RegistrySnapshot | undefined;

        return {
            subscribe: (listener) => registry.subscribe(listener),
            snapshot: () => {
                const snapshot = registry.snapshot();

                if (gated === undefined || snapshot !== from) {
                    from = snapshot;
                    gated = {
                        installed: () => snapshot.installed(),
                        extension: (name) => snapshot.extension(name),
                        tools: () => snapshot.tools(),
                        sections: () => snapshot.sections(),
                        tasks: () =>
                            snapshot
                                .tasks()
                                .map((task) => this.#tasks.get(task.definition.name) ?? task),
                        task: (name) => this.#tasks.get(name) ?? snapshot.task(name),
                    };
                }

                return gated;
            },
        };
    }

    /** These conversations have work that the last process left unfinished: each waits for a turn before it goes on. */
    hold(ids: Iterable<ConversationId>): void {
        for (const id of ids) {
            this.#held.add(id);
        }
    }

    /** Whether conversation `id` waits here now. */
    waits(id: ConversationId): boolean {
        return this.#line.some((each) => each.id === id);
    }

    /** A person wrote to conversation `id`: it goes on at once, and its subagents are the next in line. */
    first(id: ConversationId): void {
        if (this.#held.size > 0) {
            this.#first.add(id);
            this.#next();
        }
    }

    /** The live document of conversation `id` changed: its answer may have begun, or its work may have ended. */
    liveChanged(id: ConversationId, live: LiveState | null): void {
        if (live?.run === undefined && (live?.compactions?.length ?? 0) === 0) {
            this.#held.delete(id);
            this.#end(id);
        } else if (live?.generation?.message !== undefined && this.#turns.get(id)?.asked === true) {
            this.#end(id);
        }
    }

    /** The request of conversation `id` waits for its provider's limit, which can take hours: the next one goes. */
    limited(id: ConversationId): void {
        this.#end(id);
    }

    /** The server stops: nothing that waits goes on. Its run's signal ends each wait, as the Harness closes. */
    close(): void {
        this.#closed = true;

        for (const { timer } of this.#turns.values()) {
            clearTimeout(timer);
        }
    }

    #generation(): typeof GenerationTask {
        const { definition } = GenerationTask;
        const { prepare, request } = definition.phases;

        return {
            definition: {
                ...definition,
                initial: () => notFromHook(definition.name),
                phases: {
                    ...definition.phases,
                    prepare: async (task, runtime, context) => {
                        await this.#turn(runtime.conversationId, runtime.signal, true);
                        await prepare(task, runtime, context);
                    },
                    request: async (task, runtime, context) => {
                        const id = runtime.conversationId;

                        // A clean stop left it here, and Pi Durable would send the request again. It waits in `prepare`
                        // instead: a crash during a wait here would count as a failed attempt. One that a crash left
                        // here is a failed attempt already, which comes to `prepare` by itself.
                        if (this.#held.has(id) && task.restarts === undefined) {
                            const { attempt, compacted } = task.state.checkpoint;
                            const kept = compacted === undefined ? {} : { compacted };

                            await runtime.commit(
                                () => ({
                                    status: "running",
                                    checkpoint: { phase: "prepare", attempt, ...kept },
                                }),
                                context,
                            );

                            return;
                        }

                        const turn = this.#turns.get(id);

                        if (turn !== undefined) {
                            turn.asked = true;
                        }

                        try {
                            await request(task, runtime, context);
                        } finally {
                            this.#end(id);
                        }
                    },
                },
            },
        };
    }

    /** A compaction runs on this server alone, so it does not wait for its session's computer. */
    #compaction(): typeof CompactionTask {
        const { definition } = CompactionTask;
        const { select, summarize } = definition.phases;

        return {
            definition: {
                ...definition,
                initial: () => notFromHook(definition.name),
                phases: {
                    ...definition.phases,
                    select: async (task, runtime, context) => {
                        await this.#turn(runtime.conversationId, runtime.signal, false);
                        await select(task, runtime, context);
                    },
                    summarize: async (task, runtime, context) => {
                        await this.#turn(runtime.conversationId, runtime.signal, false);

                        try {
                            await summarize(task, runtime, context);
                        } finally {
                            this.#end(runtime.conversationId);
                        }
                    },
                },
            },
        };
    }

    /**
     * Wait for the turn of conversation `id`, unless it had one or needs none. With `onComputer`, it takes no turn while
     * its computer is offline: else it would read its history, and keep it in memory until then. A Stop ends the wait.
     */
    async #turn(id: ConversationId, signal: AbortSignal, onComputer: boolean): Promise<void> {
        if (!this.#held.has(id)) {
            return;
        }

        signal.throwIfAborted();
        await new Promise<void>((resolve, reject) => {
            let offline = false;

            // Also when its computer was removed or blocked: the run goes on, and says so itself.
            const back = () => {
                offline = false;
                this.#next();
            };

            const stopped = () => {
                this.#line = this.#line.filter((each) => each !== waiter);
                this.#deps.changed(id);
                reject(signal.reason);
            };

            const waiter: Waiter = {
                id,
                // Asked each time: its computer can be offline again before a turn is free.
                ready: () => {
                    const computer = onComputer && !offline ? this.#deps.computer(id) : undefined;

                    if (computer?.awaited === true) {
                        offline = true;
                        computer.whenOnline(signal).then(back, back);
                    }

                    return !offline;
                },
                go: () => {
                    signal.removeEventListener("abort", stopped);
                    resolve();
                },
            };

            signal.addEventListener("abort", stopped, { once: true });
            this.#line.push(waiter);
            this.#deps.changed(id);
            this.#next();
        });
    }

    /** Give the turns that can be given now: to what a person wrote to at once, to the others while one is free. */
    #next(): void {
        while (!this.#closed) {
            const ready = this.#line.filter((each) => each.ready());
            const next =
                ready.find((each) => this.#first.has(each.id)) ??
                (this.#turns.size < this.#tuning.atOnce
                    ? (ready.find((each) => this.#first.has(this.#deps.rootOf(each.id))) ??
                      ready[0])
                    : undefined);

            if (next === undefined) {
                return;
            }

            this.#start(next.id);
        }
    }

    #start(id: ConversationId): void {
        // Its run can still wait for its computer as its compaction goes: that one takes a turn of its own later.
        const going = this.#line.filter((each) => each.id === id && each.ready());

        this.#held.delete(id);
        this.#line = this.#line.filter((each) => !going.includes(each));
        clearTimeout(this.#turns.get(id)?.timer);
        this.#turns.set(id, {
            timer: setTimeout(() => this.#end(id), this.#tuning.turnMs).unref(),
            asked: false,
        });

        for (const each of going) {
            each.go();
        }

        this.#deps.changed(id);
    }

    #end(id: ConversationId): void {
        const turn = this.#turns.get(id);

        if (turn !== undefined) {
            clearTimeout(turn.timer);
            this.#turns.delete(id);
            this.#next();
        }
    }
}

/**
 * Pi Durable refuses a hook that starts a built-in task, which it knows by its object. The ones here are others, and it
 * asks them for their first checkpoint only then: it makes its own tasks from the originals.
 */
function notFromHook(name: string): never {
    throw new Error(`A hook cannot start the built-in task ${name}`);
}
