// PROTOTYPE. Piper 1.0.5 generates one WAV per phrase. Send its samples as mono Float32 PCM.
// The browser library keeps each voice's ONNX and config in the origin-private file system.
import { INFERENCE_PROGRESS_URL, PATH_MAP, TtsSession, WASM_BASE } from "@mintplex-labs/piper-tts-web";
import { TTS_ENGINES } from "./tts-engines.js";
import { markModelUsed } from "./model-store.js";

const { defaultVoice, voices } = TTS_ENGINES.piper;
const voiceIds = voices.map(([id]) => id);
const runtimeUrl = new URL(import.meta.url);
const isRuntime = runtimeUrl.searchParams.has("piper-runtime");

let session = null;
let runtime = null;
let runtimeVoice = null;
let ready = false;
let loading = false;
let running = false;
let generation = 0;
const queue = [];
const errorMessage = (error) => String(error?.stack ?? error);

if (isRuntime) {
    self.onmessage = runPiper;
    // The package's async phonemizer can reject without settling predict().
    self.onunhandledrejection = (event) => {
        event.preventDefault();
        postMessage({ type: "error", message: errorMessage(event.reason) });
    };
} else {
    runtimeUrl.searchParams.set("piper-runtime", "1");
    self.onmessage = handleMessage;
}

async function runPiper({ data: { text, voice } }) {
    try {
        // TtsSession reads OPFS first and waits for new writes before it returns.
        await markModelUsed(`piper:${voice}`);
        if (!session) {
            session = await TtsSession.create({
                voiceId: voice,
                wasmPaths: {
                    onnxWasm: "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/",
                    piperData: WASM_BASE + ".data",
                    piperWasm: WASM_BASE + ".wasm",
                },
                progress: ({ url, loaded, total }) => {
                    if (url !== INFERENCE_PROGRESS_URL) {
                        const file = url.split("/").at(-1);
                        postMessage({ type: "progress", status: "progress", file, loaded, total });
                    }
                },
            });
            const file = PATH_MAP[voice].split("/").at(-1);
            postMessage({ type: "progress", status: "done", file });
        }

        // Piper 1.0.5 sets length_scale from the voice config, not from the request.
        const wav = await session.predict(text);
        const view = new DataView(await wav.arrayBuffer());
        // Piper writes a fixed 44-byte WAV header with 16-bit mono PCM after it.
        const rate = view.getUint32(24, true);
        const audio = new Float32Array(view.getUint32(40, true) / 2);
        for (let i = 0; i < audio.length; i++) {
            audio[i] = view.getInt16(44 + 2 * i, true) / 32768;
        }
        postMessage({ type: "pcm", audio, rate }, [audio.buffer]);
    } catch (error) {
        postMessage({ type: "error", message: errorMessage(error) });
    }
}

function predict(text, voice) {
    // Piper caches a singleton session and does not replace its model on a voice change.
    // Replace the runtime to release the old model. Keep the message queue outside it so
    // cancel can arrive while WASM runs. ONNX Runtime uses 1 thread without isolation.
    if (!runtime || runtimeVoice !== voice) {
        runtime?.terminate();
        runtime = new Worker(runtimeUrl, { type: "module" });
        runtimeVoice = voice;
    }

    const worker = runtime;
    return new Promise((resolve, reject) => {
        const fail = (message) => {
            worker.terminate();
            runtime = null;
            reject(new Error(message));
        };

        worker.onerror = (event) => {
            event.preventDefault();
            fail(event.message || "Piper runtime could not start.");
        };
        worker.onmessage = ({ data }) => {
            if (data.type === "progress") {
                postMessage(data);
            } else if (data.type === "error") {
                fail(data.message);
            } else if (data.type === "pcm") {
                resolve(data);
            }
        };
        worker.postMessage({ text, voice });
    });
}

async function next() {
    if (!ready || running) {
        return;
    }

    running = true;
    while (queue.length) {
        const { id, gen, text, voice = defaultVoice, speed = 1 } = queue.shift();
        if (gen < generation) {
            continue;
        }

        const start = performance.now();
        try {
            if (!voiceIds.includes(voice)) {
                throw new Error("Unknown Piper voice: " + voice);
            }

            const { audio, rate } = await predict(text, voice);
            if (gen < generation) {
                continue;
            }

            const end = performance.now();
            postMessage({
                type: "audio", id, gen, text, audio, rate: Math.round(rate * speed),
                ms: Math.round(end - start), at: performance.timeOrigin + end,
            }, [audio.buffer]);
        } catch (error) {
            if (gen >= generation) {
                postMessage({ type: "error", id, message: errorMessage(error) });
            }
        }
    }
    running = false;
}

async function handleMessage({ data: msg }) {
    if (msg.type === "cancel") {
        generation = Math.max(generation, msg.gen);
        queue.length = 0;
    } else if (msg.type === "say") {
        queue.push(msg);
        void next();
    } else if (msg.type === "load" && !ready && !loading) {
        const start = performance.now();
        loading = true;
        try {
            await predict("Hi.", voiceIds.includes(msg.voice) ? msg.voice : defaultVoice);
            ready = true;
            postMessage({
                type: "ready", ms: Math.round(performance.now() - start),
                device: "wasm", dtype: "fp32", voices: voiceIds,
            });
            void next();
        } catch (error) {
            queue.length = 0;
            postMessage({ type: "error", message: errorMessage(error) });
        } finally {
            loading = false;
        }
    }
}
