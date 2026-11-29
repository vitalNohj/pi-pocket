import { Worker } from "node:worker_threads";

// The bundled engine-worker.js enforces this limit before it loads the WASM model.
// A model that fits on disk is not necessarily usable by this engine.
const WASM_MODEL_LIMIT = 700_000_000;

export function engineModelLimitation(bytes) {
    return bytes > WASM_MODEL_LIMIT
        ? "This model exceeds the bundled speech engine's memory limit."
        : null;
}

export class SpeechEngine {
    #root;
    #worker;
    #key;
    #request;
    #next = 0;
    #idle;
    #disposing;
    #generation = 0;

    constructor(root) {
        this.#root = root.href;
    }

    async warm(selected, folder, words) {
        clearTimeout(this.#idle);
        const key = JSON.stringify([selected, words]);

        if (this.#key === key) {
            return;
        }

        const disposal = this.drop();
        const generation = this.#generation;

        await disposal;

        if (generation !== this.#generation) {
            throw new Error("Dictation canceled.");
        }

        const worker = new Worker(new URL("./worker.mjs", import.meta.url), {
            execArgv: ["--experimental-vm-modules", "--disable-warning=ExperimentalWarning"],
            stdout: true,
            stderr: true,
            workerData: { root: this.#root, selected, folder, words },
        });

        this.#worker = worker;
        worker.stdout.resume();
        worker.stderr.resume();
        worker.on("message", ({ id, text, error }) => {
            if (worker === this.#worker && id === this.#request?.id) {
                this.#settle(error, text);
            }
        });

        const failed = () => {
            if (worker === this.#worker) {
                this.drop("The offline speech engine stopped. Try a smaller model.");
            }
        };

        worker.on("error", failed);
        worker.on("exit", failed);
        await this.#call({ type: "load" });

        if (worker !== this.#worker) {
            throw new Error("Dictation canceled.");
        }

        this.#key = key;
    }

    #settle(error, value) {
        const request = this.#request;

        this.#request = null;
        clearTimeout(request?.timer);

        if (error) {
            request?.reject(new Error(error));
        } else {
            request?.resolve(value);
        }
    }

    #call(data, transfer = []) {
        return new Promise((resolve, reject) => {
            if (this.#request || !this.#worker) {
                reject(new Error("The speech engine is not ready."));

                return;
            }

            const id = ++this.#next;
            const timer = setTimeout(
                () => this.drop("The speech model took too long. Try a smaller model."),
                60_000,
            ).unref();

            this.#request = { id, timer, resolve, reject };

            try {
                this.#worker.postMessage({ id, ...data }, transfer);
            } catch {
                this.drop("The speech engine could not accept audio.");
            }
        });
    }

    decode(samples) {
        return this.#call({ type: "decode", samples }, [samples.buffer]);
    }

    idle() {
        clearTimeout(this.#idle);
        this.#idle = setTimeout(() => this.drop(), 10 * 60_000).unref();
    }

    drop(message = "Dictation canceled.") {
        clearTimeout(this.#idle);
        const worker = this.#worker;

        this.#worker = this.#key = null;
        this.#generation++;
        this.#settle(message);

        if (worker) {
            this.#disposing = worker.terminate().catch(() => {});
        }

        return this.#disposing;
    }
}
