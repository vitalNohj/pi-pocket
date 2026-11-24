// PROTOTYPE. Speech-to-text in the browser: Moonshine or Whisper through Transformers.js. Only the newest request runs.
import { pipeline, env } from "@huggingface/transformers";
import { markModelUsed, transformersProgress, useTransformersCache } from "./model-store.js";

env.backends.onnx.wasm.wasmPaths = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/";
let modelId;

const now = () => performance.timeOrigin + performance.now();
let asr = null;
let pending = null;
let running = false;

async function load({ model, device, dtype: dtypes }) {
    const t0 = now();
    await markModelUsed(model);
    modelId = model;
    useTransformersCache(env, model);
    // A model can name its own precision for each device (a big Whisper is q4 on the GPU); else fp32 on WebGPU, q8 on WASM.
    const dtype = dtypes?.[device] ?? (device === "webgpu" ? "fp32" : "q8");
    asr = await pipeline("automatic-speech-recognition", model, {
        device,
        dtype,
        progress_callback: await transformersProgress((p) => postMessage({ ...p, type: "progress" })),
    });
    // Warm up, so the first real turn does not pay for shader or kernel setup.
    await asr(new Float32Array(16000));
    postMessage({ type: "ready", ms: Math.round(now() - t0), model, device, dtype: typeof dtype === "string" ? dtype : Object.values(dtype).join("/") });
}

async function next() {
    if (running || !pending) return;
    running = true;
    const { id, audio } = pending;
    pending = null;
    const t0 = now();
    try {
        void markModelUsed(modelId);
        const out = await asr(audio, { max_new_tokens: 128 });
        postMessage({ type: "text", id, text: out.text.trim(), ms: Math.round(now() - t0), at: now() });
    } catch (error) {
        postMessage({ type: "error", id, message: String(error?.stack ?? error) });
    }
    running = false;
    next();
}

onmessage = async (event) => {
    const msg = event.data;
    if (msg.type === "load") {
        try {
            await load(msg);
        } catch (error) {
            postMessage({ type: "error", message: String(error?.stack ?? error) });
        }
    } else if (msg.type === "transcribe") {
        pending = { id: msg.id, audio: msg.audio };
        next();
    }
};
