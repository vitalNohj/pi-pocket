// PROTOTYPE. Kokoro-82M in the browser (kokoro-js). Speaks one phrase at a time; a cancel drops older phrases.
import { KokoroTTS } from "kokoro-js";
import { env } from "@huggingface/transformers";

env.backends.onnx.wasm.wasmPaths = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/";
env.allowLocalModels = false;

const now = () => performance.timeOrigin + performance.now();
let tts = null;
let generation = 0;
const queue = [];
let running = false;

async function load({ device }) {
    const t0 = now();
    const dtype = device === "webgpu" ? "fp32" : "q8";
    tts = await KokoroTTS.from_pretrained("onnx-community/Kokoro-82M-v1.0-ONNX", {
        dtype,
        device,
        progress_callback: (p) => postMessage({ type: "progress", ...p }),
    });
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
