// PROTOTYPE. Speech-to-text through @asrjs/speech-recognition 0.3 (installed as `asrjs`; ONNX Runtime Web 1.29, see
// build.mjs): NeMo models (Parakeet Realtime EOU, Nemotron streaming, Canary), MedASR, Omnilingual, and others that
// Transformers.js cannot load. `model` is the asrjs model id; `dtype` is { encoder, decoder } per device.
// Same messages as stt-worker.js. Only the newest request runs. asrjs keeps its downloads in its own browser cache.
import { buildSpeechModelLoadOptions, loadSpeechModel } from "asrjs";
import { markModelUsed } from "./model-store.js";

const fetchNetwork = globalThis.fetch.bind(globalThis);
const now = () => performance.timeOrigin + performance.now();
let modelId;
let handle = null;
let pending = null;
// Nemotron's default prompt is language detection; the call is in English (prompt 0).
let transcribeOptions = {};
let running = false;

async function hasWebGpu() {
    try {
        return Boolean(await navigator.gpu?.requestAdapter());
    } catch {
        return false;
    }
}

async function load({ model, device, dtype: dtypes }) {
    const t0 = now();
    await markModelUsed(model);
    modelId = model;
    if (device === "webgpu" && !(await hasWebGpu())) device = "wasm";
    const quant = dtypes?.[device] ?? {};
    // "<asrjs id>@<repo>" loads that asrjs model from another Hub repo with the same layout.
    const [asrjsId, repo] = model.split("@");
    // The whole load request (preset, Hub source, backends, quantization) for this model id. On WebGPU the encoder
    // runs on the GPU; asrjs puts each decoder where its model supports it.
    const request = buildSpeechModelLoadOptions({
        modelId: asrjsId,
        backend: device === "webgpu" ? "webgpu-hybrid" : "wasm",
        encoderBackend: device === "webgpu" ? "webgpu" : "wasm",
        ...(quant.encoder && { encoderQuant: quant.encoder }),
        ...(quant.decoder && { decoderQuant: quant.decoder }),
        cpuThreads: 1,
    });
    const source = request.options?.source ?? {};
    if (repo) Object.assign(source, { repoId: repo, revision: "main" });
    // asrjs 0.3 Nemotron asks for tokenizer.json, but reads the cached file (a blob: URL) as vocab.txt, one token on
    // each line. Give it the repo's vocab.txt.
    if (asrjsId.startsWith("nemotron") && source.repoId) {
        const asked = `https://huggingface.co/${source.repoId}/resolve/${source.revision ?? "main"}/tokenizer.json`;
        globalThis.fetch = (url, init) => fetchNetwork(String(url) === asked ? asked.replace(/tokenizer\.json$/, "vocab.txt") : url, init);
    }
    // asrjs's Nemotron preset forces a WebGPU encoder; on WASM, ask for WASM.
    if (device === "wasm" && source.kind) Object.assign(source, { encoderBackend: "wasm", decoderBackend: "wasm" });
    handle = await loadSpeechModel({
        ...request,
        // The page shows one "Loading models" figure: send what Transformers.js sends.
        onProgress: ({ file, loaded, total }) => {
            if (file && total) postMessage({ type: "progress", status: "progress", file, loaded, total });
        },
    });
    transcribeOptions = asrjsId.startsWith("nemotron") ? { promptId: 0 } : {};
    // Warm up, so the first real turn does not pay for shader or kernel setup.
    await handle.transcribeMonoPcm(new Float32Array(16000), 16000, transcribeOptions);
    const dtype = `${source.encoderQuant ?? "default"}/${source.decoderQuant ?? "default"}`;
    postMessage({ type: "ready", ms: Math.round(now() - t0), model, device, dtype });
}

// Streaming models (Parakeet EOU, Nemotron) read ahead of the frame they write; without silence after the turn they
// can drop its last word. Half a second of silence changes nothing for the other models.
function withTail(audio) {
    const padded = new Float32Array(audio.length + 8000);
    padded.set(audio);
    return padded;
}

async function next() {
    if (running || !pending) return;
    running = true;
    const { id, audio } = pending;
    pending = null;
    const t0 = now();
    try {
        void markModelUsed(modelId);
        const out = await handle.transcribeMonoPcm(withTail(audio), 16000, transcribeOptions);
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
