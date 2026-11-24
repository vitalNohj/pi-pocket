// PROTOTYPE. Kokoro-82M in the browser (kokoro-js). Speaks one phrase at a time; a cancel drops older phrases.
import { KokoroTTS } from "kokoro-js";
import { env } from "@huggingface/transformers";
import { markModelUsed, TTS_REPOS, transformersProgress, useTransformersCache } from "./model-store.js";

env.backends.onnx.wasm.wasmPaths = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/";
useTransformersCache(env, "kokoro", [TTS_REPOS.kokoro]);

const now = () => performance.timeOrigin + performance.now();
let tts = null;
let generation = 0;
const queue = [];
let running = false;

async function load({ device, light }) {
    const t0 = now();
    await markModelUsed("kokoro");
    // `light` (a phone): fp16 on the GPU, half of fp32's 326 MB, so the tab is not killed for memory.
    let dtype = device === "webgpu" ? (light ? "fp16" : "fp32") : "q8";
    const progress_callback = await transformersProgress((p) => postMessage({ ...p, type: "progress" }));
    try {
        tts = await KokoroTTS.from_pretrained(TTS_REPOS.kokoro, { dtype, device, progress_callback });
    } catch (error) {
        if (device !== "webgpu") throw error;
        // A phone's WebGPU can fail on this model: the CPU, at q8 (~90 MB), still works.
        device = "wasm";
        dtype = "q8";
        tts = await KokoroTTS.from_pretrained(TTS_REPOS.kokoro, { dtype, device, progress_callback });
    }
    await tts.generate("Hi.", { voice: "af_heart" });
    postMessage({ type: "ready", ms: Math.round(now() - t0), device, dtype, voices: Object.keys(tts.voices) });
}

async function next() {
    if (running) return;
    running = true;
    while (queue.length) {
        const job = queue.shift();
        if (job.gen < generation) continue;
        const t0 = now();
        try {
            void markModelUsed("kokoro");
            const out = await tts.generate(job.text, { voice: job.voice, speed: job.speed });
            if (job.gen < generation) continue; // cancelled while it was made
            const audio = out.audio;
            postMessage(
                { type: "audio", id: job.id, gen: job.gen, text: job.text, audio, rate: out.sampling_rate, ms: Math.round(now() - t0), at: now() },
                [audio.buffer],
            );
        } catch (error) {
            postMessage({ type: "error", id: job.id, message: String(error?.stack ?? error) });
        }
    }
    running = false;
}

onmessage = async (event) => {
    const msg = event.data;
    if (msg.type === "load") {
        try {
            await load(msg);
        } catch (error) {
            postMessage({ type: "error", message: String(error?.stack ?? error) });
        }
    } else if (msg.type === "say") {
        queue.push(msg);
        next();
    } else if (msg.type === "cancel") {
        generation = msg.gen;
        queue.length = 0;
    }
};
