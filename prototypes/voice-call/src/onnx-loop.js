// PROTOTYPE. Helpers for TTS workers that run their own generation loop on ONNX Runtime Web.
import { fetchModelFile, markModelUsed } from "./model-store.js";

/** Reads a protobuf varint at `at`; returns [value, next offset]. Values here stay below 2^53. */
function varint(bytes, at) {
    let value = 0;
    let scale = 1;
    for (;;) {
        const byte = bytes[at++];
        value += (byte & 0x7f) * scale;
        if (byte < 0x80) return [value, at];
        scale *= 128;
    }
}

/** Calls `visit(field, wire, value, start, end)` for each field of one protobuf message in bytes[start, end). */
function fields(bytes, start, end, visit) {
    let at = start;
    while (at < end) {
        let key;
        [key, at] = varint(bytes, at);
        const field = Math.floor(key / 8);
        const wire = key & 7;
        if (wire === 0) {
            let value;
            [value, at] = varint(bytes, at);
            visit(field, wire, value);
        } else if (wire === 1) {
            at += 8;
        } else if (wire === 5) {
            at += 4;
        } else if (wire === 2) {
            let length;
            [length, at] = varint(bytes, at);
            visit(field, wire, null, at, at + length);
            at += length;
        } else {
            throw new Error(`Unsupported protobuf wire type ${wire}`);
        }
    }
}

/** The initializers of an ONNX model with inline data: name -> { type, dims, data (a view into `bytes`) }. */
export function onnxInitializers(bytes) {
    const tensors = new Map();
    const text = new TextDecoder();
    fields(bytes, 0, bytes.length, (field, _wire, _value, start, end) => {
        if (field !== 7) return; // ModelProto.graph
        fields(bytes, start, end, (graphField, _w, _v, tStart, tEnd) => {
            if (graphField !== 5) return; // GraphProto.initializer
            const tensor = { dims: [], type: 0, name: "", data: null };
            fields(bytes, tStart, tEnd, (f, wire, value, s, e) => {
                if (f === 1 && wire === 0) tensor.dims.push(value);
                else if (f === 1 && wire === 2) {
                    for (let at = s; at < e;) {
                        let dim;
                        [dim, at] = varint(bytes, at);
                        tensor.dims.push(dim);
                    }
                } else if (f === 2) tensor.type = value;
                else if (f === 8) tensor.name = text.decode(bytes.subarray(s, e));
                else if (f === 9) tensor.data = bytes.subarray(s, e);
            });
            tensors.set(tensor.name, tensor);
        });
    });
    return tensors;
}

/**
 * A 4-bit block-quantized embedding table, as the `GatherBlockQuantized` op reads it with no zero points (int4 values,
 * or uint4 values with zero point 8; one float32 scale per block of 32 along the row). ONNX Runtime Web's WASM engine
 * does not have that op, and a lookup of a few rows is cheap, so the lookup runs here on every device.
 */
export class Q4Table {
    constructor(values, scales, blockSize = 32) {
        // ONNX TensorProto types: 21 UINT4, 22 INT4, 1 FLOAT.
        if (![21, 22].includes(values?.type) || scales?.type !== 1) throw new Error("Q4Table: expected 4-bit values and float32 scales");
        [this.rows, this.width] = values.dims;
        this.blockSize = blockSize;
        this.values = values.data;
        // A nibble's value: int4 is two's complement, uint4 has zero point 8.
        this.nibble = Float32Array.from({ length: 16 }, (_, n) => values.type === 22 ? (n < 8 ? n : n - 16) : n - 8);
        // The scales may be unaligned inside the file: copy them once.
        this.scales = new Float32Array(scales.data.slice().buffer);
    }

    /** Adds row `row` into `out` at `offset`. */
    addRow(row, out, offset = 0) {
        const { width, blockSize, values, scales, nibble } = this;
        if (!(row >= 0 && row < this.rows)) throw new Error(`Q4Table: row ${row} is out of range`);
        const base = row * width / 2;
        const scaleBase = row * width / blockSize;
        for (let i = 0; i < width; i += 2) {
            const byte = values[base + i / 2];
            const scale = scales[scaleBase + Math.floor(i / blockSize)];
            out[offset + i] += nibble[byte & 15] * scale;
            out[offset + i + 1] += nibble[byte >> 4] * scale;
        }
        return out;
    }

    /** The rows of `ids` as one [ids.length, width] float32 array. */
    rowsOf(ids) {
        const out = new Float32Array(ids.length * this.width);
        ids.forEach((row, i) => this.addRow(row, out, i * this.width));
        return out;
    }
}

/**
 * One id from `logits`, as Hugging Face's generate samples: repetition penalty over `seen`, `banned` ids removed,
 * then temperature, top-k and top-p.
 */
export function sampleLogits(logits, { temperature = 1, topK = 0, topP = 1, penalty = 1, seen, banned } = {}) {
    const scores = Float32Array.from(logits);
    if (penalty !== 1 && seen) for (const id of seen) scores[id] = scores[id] > 0 ? scores[id] / penalty : scores[id] * penalty;
    if (banned) for (const id of banned) scores[id] = -Infinity;
    let order = [];
    for (let id = 0; id < scores.length; id++) if (scores[id] > -Infinity) order.push(id);
    order.sort((a, b) => scores[b] - scores[a]);
    if (!temperature) return order[0];
    if (topK > 0) order = order.slice(0, topK);
    const max = scores[order[0]];
    let weights = order.map((id) => Math.exp((scores[id] - max) / temperature));
    let total = weights.reduce((a, b) => a + b, 0);
    if (topP < 1) {
        let sum = 0;
        const keep = weights.findIndex((w) => (sum += w / total) >= topP) + 1;
        order = order.slice(0, keep);
        weights = weights.slice(0, keep);
        total = weights.reduce((a, b) => a + b, 0);
    }
    let pick = Math.random() * total;
    for (let i = 0; i < order.length; i++) if ((pick -= weights[i]) <= 0) return order[i];
    return order[order.length - 1];
}

/** A model file's bytes, from the worker's Cache API store or the network (with download progress). */
export async function modelBytes(id, url, report) {
    const response = await fetchModelFile(id, url, { report });
    if (!response.ok) throw new Error(`${url.split("/").slice(-2).join("/")}: HTTP ${response.status}`);
    return new Uint8Array(await response.arrayBuffer());
}

/** An ONNX Runtime session. `externalData` is [{ path, data }]; `gpuOutputs` stay on the GPU (WebGPU only). */
export function createSession(ort, bytes, device, { externalData = [], gpuOutputs = [] } = {}) {
    const options = { executionProviders: [device], externalData, graphOptimizationLevel: "all" };
    if (device === "webgpu" && gpuOutputs.length) {
        options.preferredOutputLocation = Object.fromEntries(gpuOutputs.map((name) => [name, "gpu-buffer"]));
    }
    return ort.InferenceSession.create(bytes, options);
}

/** The last row of a [1, rows, width] tensor, copied. */
export function lastRow(tensor) {
    const width = tensor.dims.at(-1);
    return tensor.data.slice(tensor.data.length - width);
}

/** Frees the GPU buffers of old cache tensors that the next run does not use. */
export function disposeGpu(tensors, keep = []) {
    const kept = new Set(keep);
    for (const tensor of tensors) if (tensor?.location === "gpu-buffer" && !kept.has(tensor)) tensor.dispose();
}

/**
 * Serves a TTS engine that streams: `engine.say(text, voice, speed, emit, stopped)` calls `emit(Float32Array, rate)`
 * for each piece of audio and checks `stopped()` between steps. The messages are those of tts-queue.js plus
 * `audio-done` after the last piece.
 */
export function serveStreamingTts(modelId, load) {
    let engine, loading, running;
    let generation = 0;
    const queue = [];
    const now = () => performance.timeOrigin + performance.now();

    async function next() {
        if (!engine || running) return;
        running = true;
        while (queue.length) {
            const { id, gen, text, voice, speed = 1 } = queue.shift();
            if (gen < generation) continue;
            let start = now();
            try {
                void markModelUsed(modelId);
                await engine.say(text, voice, speed, (audio, rate) => {
                    if (gen < generation) return;
                    const at = now();
                    postMessage({ type: "audio", id, gen, text, audio, rate, ms: Math.round(at - start), at }, [audio.buffer]);
                    start = at;
                }, () => gen < generation);
                if (gen >= generation) postMessage({ type: "audio-done", id, gen });
            } catch (error) {
                if (gen >= generation) postMessage({ type: "error", id, message: String(error?.message ?? error) });
            }
        }
        running = false;
    }

    self.onmessage = async ({ data: msg }) => {
        if (msg.type === "load" && !engine && !loading) {
            loading = true;
            const start = now();
            try {
                await markModelUsed(modelId);
                engine = await load(msg, (p) => postMessage({ ...p, type: "progress" }));
                const { voices, dtype, device = msg.device } = engine;
                postMessage({ type: "ready", ms: Math.round(now() - start), device, dtype, voices });
                void next();
            } catch (error) {
                queue.length = 0;
                postMessage({ type: "error", message: String(error?.message ?? error) });
            } finally {
                loading = false;
            }
        } else if (msg.type === "say") {
            queue.push(msg);
            void next();
        } else if (msg.type === "cancel") {
            generation = Math.max(generation, msg.gen);
            queue.length = 0;
        }
    };
}

/** True when the browser can give this worker a WebGPU adapter. */
export async function hasWebGpu() {
    try {
        return Boolean(await navigator.gpu?.requestAdapter());
    } catch {
        return false;
    }
}
