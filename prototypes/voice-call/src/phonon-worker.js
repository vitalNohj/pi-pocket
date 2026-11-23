// PROTOTYPE. Stream Phonon 31M audio with the same messages as the Kokoro worker.
import { PhononTTS } from "phonon-tts";
import { TTS_ENGINES } from "./tts-engines.js";

const wasm = "https://cdn.jsdelivr.net/npm/phonon-tts@0.7.1/wasm";
const model = "https://huggingface.co/gradium/phonon-31m-en/resolve/92741c5b07d085ff840e26fea8ce43110b87852f";
const catalog = "https://huggingface.co/gradium/phonon-voices/resolve/0ee17205f254b5abc43b266c8a0f215565c352f7/voices";
const { defaultVoice, voices } = TTS_ENGINES.phonon;
const voiceIds = voices.map(([id]) => id);
const dtype = "q8";

let tts = null;
let loading = false;
let generation = 0;
let active = null;
let running = false;
const queue = [];

// The package needs a same-origin worker URL. Do not require a separate bundle or node_modules.
const runtimeUrl = new URL(import.meta.url);
if (runtimeUrl.searchParams.has("phonon-runtime")) {
    await import("phonon-tts/worker.js");
} else {
    runtimeUrl.searchParams.set("phonon-runtime", "1");
    self.onmessage = handleMessage;
}

async function load(device) {
    const start = performance.now();
    const files = new Set();
    const instance = await PhononTTS.load({
        lang: "en",
        quant: dtype,
        device: device === "webgpu" ? "webgpu" : "cpu",
        threads: 1,
        workerUrl: runtimeUrl,
        wasmUrl: wasm + "/phonon_tts_bg.wasm",
        simdWasmUrl: wasm + "/phonon_tts_simd_bg.wasm",
        model: {
            weights: { q8: model + "/model.q8.gguf" },
            tokenizer: model + "/tokenizer.json",
            config: model + "/config.json",
            defaultVoice,
            voices: Object.fromEntries(voiceIds.map((id) => [
                id,
                id === defaultVoice ? model + "/default-voice.safetensors" : catalog + "/" + id + ".safetensors",
            ])),
        },
        voices: voiceIds,
        onProgress: ({ file, loaded, total }) => {
            files.add(file);
            postMessage({ type: "progress", status: "progress", file, loaded, total });
        },
    });

    for (const file of files) {
        postMessage({ type: "progress", status: "done", file });
    }

    try {
        await instance.synth("Hi.");
    } catch (error) {
        instance.dispose();
        throw error;
    }

    tts = instance;
    postMessage({
        type: "ready",
        ms: Math.round(performance.now() - start),
        device: tts.device === "cpu" ? "wasm" : tts.device,
        dtype,
        voices: voiceIds,
    });
}

async function next() {
    if (!tts || running) {
        return;
    }

    running = true;
    while (queue.length) {
        const { id, gen, text, voice = defaultVoice } = queue.shift();
        if (gen < generation) {
            continue;
        }

        try {
            if (!voiceIds.includes(voice)) {
                throw new Error("Unknown Phonon voice: " + voice);
            }

            let start = performance.now();
            // Phonon 0.7.1 does not take a speed setting per phrase.
            const stream = tts.stream(text, { voice });
            active = { gen, stream };
            for await (const audio of stream) {
                if (gen < generation) {
                    break;
                }

                const end = performance.now();
                postMessage({
                    type: "audio", id, gen, text, audio, rate: stream.sampleRate,
                    ms: Math.round(end - start), at: performance.timeOrigin + end,
                }, [audio.buffer]);
                start = end;
            }
            await stream.done;
        } catch (error) {
            if (gen >= generation) {
                postMessage({ type: "error", id, message: String(error?.stack ?? error) });
            }
        } finally {
            active = null;
        }
    }
    running = false;
}

async function handleMessage({ data: msg }) {
    if (msg.type === "cancel") {
        generation = Math.max(generation, msg.gen);
        queue.length = 0;
        if (active && active.gen < generation) {
            active.stream.cancel();
        }
    } else if (msg.type === "say") {
        queue.push(msg);
        void next();
    } else if (msg.type === "load" && !tts && !loading) {
        loading = true;
        try {
            await load(msg.device);
            void next();
        } catch (error) {
            queue.length = 0;
            postMessage({ type: "error", message: String(error?.stack ?? error) });
        } finally {
            loading = false;
        }
    }
}
