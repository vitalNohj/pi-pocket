import { Worker } from "node:worker_threads";
import type { LocalModel } from "./catalog.ts";
import { HttpError } from "./errors.ts";

export type Work =
    | { kind: "load"; model: LocalModel; directory: string }
    | { kind: "speech"; text: string; sid: number; speed: number }
    | { kind: "transcription"; format: "pcm" | "wav"; bytes: Uint8Array };

type Loaded = { kind: "load"; loadMs: number; numSpeakers?: number };
export type Output =
    Loaded | { kind: "speech"; pcm: Uint8Array } | { kind: "transcription"; text: string };
export type Reply =
    { output: Output } | { error: { status: number; code: string; message: string } };

class WorkerLink {
    readonly #worker: Worker;
    #pending?: { resolve: (result: Output) => void; reject: (error: unknown) => void };
    #failure?: Error;

    constructor(url: URL) {
        this.#worker = new Worker(url);
        this.#worker.on("message", (reply: Reply) => {
            const pending = this.#pending;

            this.#pending = undefined;

            if ("error" in reply) {
                const { status, code, message } = reply.error;

                pending?.reject(new HttpError(status, code, message));
            } else {
                pending?.resolve(reply.output);
            }
        });
        this.#worker.on("error", (error) => this.#fail(error));
        this.#worker.on("exit", (code) =>
            this.#fail(new Error(`Speech worker exited with code ${code}`)),
        );
    }

    get failed(): boolean {
        return Boolean(this.#failure);
    }

    call(work: Work): Promise<Output> {
        return new Promise((resolve, reject) => {
            if (this.#failure) {
                throw this.#failure;
            }

            if (this.#pending) {
                throw new Error("Speech worker is busy");
            }

            this.#pending = { resolve, reject };

            try {
                this.#worker.postMessage(work);
            } catch (error) {
                this.#pending = undefined;
                throw error;
            }
        });
    }

    async terminate(): Promise<void> {
        await this.#worker.terminate();
    }

    #fail(error: Error): void {
        this.#failure = error;
        this.#pending?.reject(error);
        this.#pending = undefined;
    }
}

type Job = { id: string; start: () => Promise<void>; fail: (error: unknown) => void };
type Call = (work: Work) => Promise<Output>;

// One lane for local TTS and one for local ASR. Each owns a worker and queues jobs
// in order. TTS serializes the whole request, including all its sentences.
export class LocalEngine {
    readonly #idleMs: number;
    readonly #url: URL;
    readonly #queue: Job[] = [];
    #active?: Job;
    #worker?: WorkerLink;
    #loaded?: { id: string; details: Loaded };
    #retiring?: Promise<void>;
    #timer?: NodeJS.Timeout;
    #closed = false;

    constructor(idleMs: number, url = new URL("./sherpa-worker.ts", import.meta.url)) {
        this.#idleMs = idleMs;
        this.#url = url;
    }

    get loadedModel() {
        if (this.#loaded && !this.#worker?.failed) {
            const { id, details } = this.#loaded;

            return { id, loadMs: details.loadMs };
        }
    }

    run<T>(
        model: LocalModel,
        directory: string,
        signal: AbortSignal,
        use: (call: Call, model: Loaded) => Promise<T>,
    ): Promise<T> {
        return new Promise((resolve, reject) => {
            signal.throwIfAborted();

            if (this.#closed) {
                throw new Error("Speech engine is closed");
            }

            const cancel = () => {
                const position = this.#queue.indexOf(job);

                if (position !== -1) {
                    this.#queue.splice(position, 1);
                }

                job.fail(signal.reason);
            };
            const job: Job = {
                id: model.id,
                start: async () => {
                    try {
                        signal.throwIfAborted();
                        const { worker, loaded } = await this.#load(model, directory, signal);

                        signal.throwIfAborted();
                        resolve(
                            await use(async (work) => {
                                signal.throwIfAborted();
                                const reply = await worker.call(work);

                                // Native calls cannot be interrupted mid-inference. Keep the lane
                                // assigned until the call returns, then drop any cancelled result.
                                signal.throwIfAborted();

                                return reply;
                            }, loaded),
                        );
                    } catch (error) {
                        reject(error);
                    } finally {
                        signal.removeEventListener("abort", cancel);
                    }
                },
                fail: (error) => {
                    signal.removeEventListener("abort", cancel);
                    reject(error);
                },
            };

            signal.addEventListener("abort", cancel, { once: true });
            this.#queue.push(job);
            this.#advance();
        });
    }

    async unload(id: string): Promise<void> {
        if (this.#active?.id === id || this.#queue.some((job) => job.id === id)) {
            throw new HttpError(409, "model_busy", `${id} has work in progress`);
        }

        if (this.#loaded?.id === id) {
            await this.#retire();
        } else {
            // Idle timeout or a model switch may already be retiring this worker.
            await this.#retiring;
        }
    }

    async close(): Promise<void> {
        this.#closed = true;

        for (const job of this.#queue.splice(0)) {
            job.fail(new Error("Speech engine is closed"));
        }

        await this.#retire();
    }

    #advance(): void {
        if (this.#active || this.#closed) {
            return;
        }

        clearTimeout(this.#timer);
        const job = this.#queue.shift();

        if (!job) {
            if (this.#worker) {
                this.#timer = setTimeout(() => {
                    void this.#retire();
                }, this.#idleMs);
                this.#timer.unref();
            }

            return;
        }

        this.#active = job;
        void job.start().finally(() => {
            this.#active = undefined;
            this.#advance();
        });
    }

    async #load(model: LocalModel, directory: string, signal: AbortSignal) {
        if (this.#worker && !this.#worker.failed && this.#loaded?.id === model.id) {
            return { worker: this.#worker, loaded: this.#loaded.details };
        }

        await this.#retire();
        signal.throwIfAborted();

        if (this.#closed) {
            throw new Error("Speech engine is closed");
        }

        const worker = new WorkerLink(this.#url);

        this.#worker = worker;

        try {
            const loaded = await worker.call({ kind: "load", model, directory });

            if (loaded.kind !== "load") {
                throw new Error("Invalid speech worker load reply");
            }

            this.#loaded = { id: model.id, details: loaded };

            return { worker, loaded };
        } catch (error) {
            await this.#retire();
            throw error;
        }
    }

    async #retire(): Promise<void> {
        clearTimeout(this.#timer);

        if (this.#worker) {
            // The npm addon has no explicit model disposal API. Ending its worker
            // releases the native handles, and we wait before starting another.
            this.#retiring = this.#worker.terminate();
            this.#worker = undefined;
            this.#loaded = undefined;
        }

        await this.#retiring;
    }
}
