// PROTOTYPE. Phonon-2 (Fermion Research; a 164 MB five-value quantization of Parakeet TDT 0.6B v3, English) through
// Phonon-2 Web, a Rust/WebAssembly runtime (src/vendor/phonon-2-web, single-threaded build). Not ONNX. On WebGPU the
// encoder runs on the GPU and the decoder on the CPU. Same messages as stt-worker.js. Only the newest request runs.
import init, { Phonon } from "./vendor/phonon-2-web/phonon_wasm.js";
import { markModelUsed } from "./model-store.js";
import { modelBytes } from "./onnx-loop.js";

const now = () => performance.timeOrigin + performance.now();
let modelId;
let phonon = null;
let pending = null;
let running = false;

async function load({ model, device }) {
    const t0 = now();
    await markModelUsed(model);
    modelId = model;
    // build.mjs copies the WASM file next to this worker.
    await init({ module_or_path: new URL("phonon_wasm_bg.wasm", import.meta.url) });
    const url = `https://huggingface.co/${model}/resolve/main/phonon-2.bps.tar.zst`;
    const bytes = await modelBytes(model, url, (p) => postMessage({ ...p, type: "progress" }));
    phonon = Phonon.load(bytes, null, null);
    let backend = "cpu";
    if (device === "webgpu") {
        try {
            await phonon.enableGpu();
            backend = "webgpu";
        } catch (error) {
            console.warn("Phonon-2 on WebGPU failed; using the CPU:", error);
        }
    }
    // Warm up, so the first real turn does not pay for shader or kernel setup.
    await phonon.transcribe(new Float32Array(16000));
    postMessage({ type: "ready", ms: Math.round(now() - t0), model, device: backend === "webgpu" ? "webgpu" : "wasm", dtype: "5-value" });
}

async function next() {
    if (running || !pending) return;
    running = true;
    const { id, audio } = pending;
    pending = null;
    const t0 = now();
    try {
        void markModelUsed(modelId);
        const out = JSON.parse(await phonon.transcribe(audio));
        postMessage({ type: "text", id, text: (out.text ?? "").trim(), ms: Math.round(now() - t0), at: now() });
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
