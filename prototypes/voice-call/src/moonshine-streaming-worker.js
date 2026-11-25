// PROTOTYPE. Moonshine v2 streaming (tiny, small, medium) from the five-graph ONNX exports (frontend, encoder, adapter,
// cross K/V, decoder with K/V cache), on ONNX Runtime Web. Transformers.js cannot load this layout. A turn is complete
// audio, so the worker encodes it in one pass and decodes greedily. Same messages as stt-worker.js.
import * as ort from "onnxruntime-web/webgpu";
import { Tokenizer } from "@huggingface/tokenizers";
import { createSession, hasWebGpu, modelBytes } from "./onnx-loop.js";
import { markModelUsed } from "./model-store.js";

const wasmBase = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.0-dev.20260914-8d85527a0/dist/ort-wasm-simd-threaded.asyncify";
Object.assign(ort.env.wasm, { wasmPaths: { mjs: wasmBase + ".mjs", wasm: wasmBase + ".wasm" } });

const RATE = 16000;
// The frontend takes whole 40 ms blocks. The adapter has 4096 positions (82 s), so a long turn goes in 60 s parts.
const BLOCK = 640;
const PART = 60 * RATE;
// Moonshine's own limit: about 6.5 tokens for each second of speech.
const TOKENS_PER_SECOND = 6.5;

const now = () => performance.timeOrigin + performance.now();
let modelId;
let engine = null;
let pending = null;
let running = false;

async function load({ model, device, dtype: dtypes }) {
    const t0 = now();
    await markModelUsed(model);
    modelId = model;
    if (device === "webgpu" && !(await hasWebGpu())) device = "wasm";
    const dtype = dtypes?.[device] ?? (device === "webgpu" ? "fp32" : "int8");
    const base = `https://huggingface.co/${model}/resolve/main/`;
    const report = (p) => postMessage({ ...p, type: "progress" });
    const get = (file) => modelBytes(model, base + file, report);
    const json = async (file) => JSON.parse(new TextDecoder().decode(await get(file)));
    const [config, tokenizerJson] = await Promise.all([json("streaming_config.json"), json("tokenizer.json")]);
    const tokenizer = new Tokenizer(tokenizerJson, {});
    // The frontend is published in fp32 only.
    const file = (name) => name === "frontend" || dtype === "fp32" ? `${name}.onnx` : `${name}_${dtype}.onnx`;
    const names = ["frontend", "encoder", "adapter", "cross_kv", "decoder_kv"];
    const bytes = await Promise.all(names.map((name) => get(file(name))));
    const open = (target) => Promise.all(bytes.map((b) => createSession(ort, b, target)));
    let sessions;
    try {
        sessions = await open(device);
    } catch (error) {
        // The model card says that its encoder does not run on every GPU back end. Use the CPU then.
        if (device !== "webgpu") throw error;
        console.warn("Moonshine streaming on WebGPU failed; using WASM:", error);
        device = "wasm";
        sessions = await open(device);
    }
    engine = { config, tokenizer, device, ...Object.fromEntries(names.map((name, i) => [name, sessions[i]])) };
    // Warm up, so the first real turn does not pay for kernel setup.
    await transcribe(new Float32Array(RATE), 4);
    postMessage({ type: "ready", ms: Math.round(now() - t0), model, device, dtype });
}

const tensor = (type, data, dims) => new ort.Tensor(type, data, dims);
const int64 = (n) => tensor("int64", BigInt64Array.from([BigInt(n)]), [1]);

/** One part of at most 60 s: encode it, then decode greedily with the self-attention K/V cache. */
async function transcribePart(audio, maxTokens) {
    const { config, frontend, encoder, adapter, cross_kv, decoder_kv } = engine;
    const { frontend_state_shapes: shapes, depth, nheads, head_dim, bos_id, eos_id } = config;
    // Whole blocks, with 80 ms of silence after the speech so the last frames come out of the convolutions.
    const length = (Math.ceil(audio.length / BLOCK) + 2) * BLOCK;
    const padded = new Float32Array(length);
    padded.set(audio);
    const zeros = (dims) => tensor("float32", new Float32Array(dims.reduce((a, b) => a * b, 1)), dims);
    const { features } = await frontend.run({
        audio_chunk: tensor("float32", padded, [1, length]),
        sample_buffer: zeros(shapes.sample_buffer),
        sample_len: int64(0),
        conv1_buffer: zeros(shapes.conv1_buffer),
        conv2_buffer: zeros(shapes.conv2_buffer),
        frame_count: int64(0),
    });
    const { encoded } = await encoder.run({ features });
    const { memory } = await adapter.run({ encoded, pos_offset: int64(0) });
    const { k_cross, v_cross } = await cross_kv.run({ memory });
    const empty = () => tensor("float32", new Float32Array(0), [depth, 1, nheads, 0, head_dim]);
    let kSelf = empty();
    let vSelf = empty();
    let token = bos_id;
    const ids = [];
    const limit = Math.min(maxTokens, Math.ceil((audio.length / RATE) * TOKENS_PER_SECOND) + 10);
    while (ids.length < limit) {
        const out = await decoder_kv.run({
            token: tensor("int64", BigInt64Array.from([BigInt(token)]), [1, 1]),
            k_self: kSelf,
            v_self: vSelf,
            out_k_cross: k_cross,
            out_v_cross: v_cross,
        });
        const logits = out.logits.data;
        let best = 0;
        for (let i = 1; i < logits.length; i++) if (logits[i] > logits[best]) best = i;
        if (best === eos_id) break;
        ids.push(best);
        token = best;
        kSelf = out.out_k_self;
        vSelf = out.out_v_self;
    }
    // Silence can give no tokens, and the tokenizer does not accept an empty list.
    return ids.length ? engine.tokenizer.decode(ids, { skip_special_tokens: true }).trim() : "";
}

async function transcribe(audio, maxTokens) {
    const texts = [];
    for (let start = 0; start < audio.length; start += PART) {
        texts.push(await transcribePart(audio.subarray(start, start + PART), maxTokens));
    }
    return texts.filter(Boolean).join(" ");
}

async function next() {
    if (running || !pending) return;
    running = true;
    const { id, audio } = pending;
    pending = null;
    const t0 = now();
    try {
        void markModelUsed(modelId);
        const text = await transcribe(audio, 256);
        postMessage({ type: "text", id, text, ms: Math.round(now() - t0), at: now() });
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
