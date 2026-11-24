// PROTOTYPE. Speech-to-text in the browser with NVIDIA Parakeet TDT 0.6B through parakeet.js (ONNX Runtime Web 1.24;
// the build points its `onnxruntime-web` at that version). Same messages as stt-worker.js. Only the newest request runs.
// On WebGPU the encoder runs on the GPU (fp16 when the GPU has shader-f16, else fp32; int8 has no GPU kernels) and the
// small decoder on WASM; on WASM both are int8. parakeet.js keeps the downloads in IndexedDB.
import { fromHub, getModelConfig } from "parakeet.js";
import { fetchModelFile, markModelUsed } from "./model-store.js";

const fetchNetwork = globalThis.fetch.bind(globalThis);
let modelId;

const now = () => performance.timeOrigin + performance.now();
let model = null;
let pending = null;
let running = false;

async function hasF16() {
    try {
        const adapter = await navigator.gpu?.requestAdapter();
        return Boolean(adapter?.features.has("shader-f16"));
    } catch {
        return false;
    }
}

async function load({ model: key, device }) {
    const t0 = now();
    await markModelUsed(key);
    modelId = key;
    // The library keeps its weights in IndexedDB, but its Hub file listing lived only in the worker.
    const repo = getModelConfig(key)?.repoId ?? key;
    const api = `https://huggingface.co/api/models/${repo}`;
    globalThis.fetch = (url, init) => typeof url === "string" &&
        (url.startsWith(api + "/tree/") || url.startsWith(api + "?"))
        ? fetchModelFile(key, url, { init }) : fetchNetwork(url, init);
    const gpu = device === "webgpu";
    const encoderQuant = gpu ? ((await hasF16()) ? "fp16" : "fp32") : "int8";
    model = await fromHub(key, {
        backend: gpu ? "webgpu-hybrid" : "wasm",
        encoderQuant,
        decoderQuant: "int8",
        preprocessorBackend: "js",
        cpuThreads: 1,
        // The page shows one "Loading models" figure: send what Transformers.js sends.
        progress: ({ loaded, total, file }) => postMessage({ type: "progress", status: "progress", file, loaded, total }),
    });
    // Warm up, so the first real turn does not pay for shader or kernel setup.
    await model.transcribe(new Float32Array(16000), 16000);
    postMessage({ type: "ready", ms: Math.round(now() - t0), model: key, device, dtype: `${encoderQuant}/int8` });
}

async function next() {
    if (running || !pending) return;
    running = true;
    const { id, audio } = pending;
    pending = null;
    const t0 = now();
    try {
        void markModelUsed(modelId);
        const out = await model.transcribe(audio, 16000);
        postMessage({ type: "text", id, text: (out.utterance_text ?? "").trim(), ms: Math.round(now() - t0), at: now() });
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
