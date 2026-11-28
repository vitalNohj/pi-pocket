// PROTOTYPE. Chatterbox (Resemble AI) in Transformers.js 4. build.mjs builds this file twice: CHATTERBOX_TURBO
// selects Chatterbox Turbo 350M (GPT-2 backbone) or the original Chatterbox 0.5B (Llama backbone).
import { AutoProcessor, ChatterboxModel, env, Tensor } from "@huggingface/transformers";
import { fetchModelFile, transformersProgress, useTransformersCache } from "./model-store.js";
import { serveTts } from "./tts-queue.js";
import { gpuHasF16, noteFallback } from "./gpu.js";

const wasmBase = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.0-dev.20260914-8d85527a0/dist/ort-wasm-simd-threaded.asyncify";
Object.assign(env.backends.onnx.wasm, { numThreads: 1, wasmPaths: { mjs: wasmBase + ".mjs", wasm: wasmBase + ".wasm" } });

const id = CHATTERBOX_TURBO ? "chatterbox-turbo" : "chatterbox";
const RATE = 24_000;
// Turbo: Resemble AI's own build on both. The "int32" WebGPU copies (spacekaren/chatterbox-turbo-webgpu,
// ttslab/chatterbox-turbo-webgpu) are broken: ONNX Runtime 1.30 and 1.31 refuse every part of them ("Type (tensor(int64))
// of output arg (/Slice_output_0) … does not match expected type (tensor(int32))"), as Jon saw at Start.
const REPOS = CHATTERBOX_TURBO
    ? { webgpu: "ResembleAI/chatterbox-turbo-ONNX", wasm: "ResembleAI/chatterbox-turbo-ONNX" }
    : { webgpu: "onnx-community/chatterbox-ONNX", wasm: "onnx-community/chatterbox-ONNX" };
const parts = (dtype, languageModel = dtype) => ({
    embed_tokens: dtype, speech_encoder: dtype, language_model: languageModel, conditional_decoder: dtype,
});
// The original repo has only fp32 for every part but the language model. Turbo's q4 and q8 parts use the
// GatherBlockQuantized op, which ONNX Runtime Web's WASM build does not have: WASM takes its fp16 parts.
// On WebGPU, q4f16 (about 540 MB) needs a GPU with shader-f16 (most desktop GPUs, Monolith's too); without it, q4.
const DTYPES = CHATTERBOX_TURBO
    ? { webgpu: parts("q4f16"), wasm: parts("fp16") }
    : // The original's language model: q4f16 (305 MB) on WebGPU. Its fp16 file (1.04 GB) failed to download on
      // Monolith's RTX 3080 Ti ("network error"), as the 2 GB fp32 one did here.
      { webgpu: parts("fp32", "q4f16"), wasm: parts("fp32", "q4") };
// Chatterbox clones the voice of a reference recording. Only the original repo has one; both models use it.
const REFERENCE = "https://huggingface.co/onnx-community/chatterbox-ONNX/resolve/main/default_voice.wav";
useTransformersCache(env, id, [...new Set([...Object.values(REPOS), "onnx-community/chatterbox-ONNX"])]);

/** Mono samples of a 16-bit PCM or 32-bit float WAV file, at 24 kHz. */
function readWav(buffer) {
    const view = new DataView(buffer);
    let format, channels, rate, bits, data;
    for (let at = 12; at + 8 <= view.byteLength; ) {
        const tag = String.fromCharCode(...new Uint8Array(buffer, at, 4));
        const size = view.getUint32(at + 4, true);
        if (tag === "fmt ") {
            format = view.getUint16(at + 8, true);
            channels = view.getUint16(at + 10, true);
            rate = view.getUint32(at + 12, true);
            bits = view.getUint16(at + 22, true);
        } else if (tag === "data") {
            data = [at + 8, Math.min(size, view.byteLength - at - 8)];
        }
        at += 8 + size + (size & 1);
    }
    if (!data || !channels || !((format === 1 && bits === 16) || (format === 3 && bits === 32))) {
        throw new Error("The reference voice is not a 16-bit or float WAV file.");
    }
    const step = channels * bits / 8;
    const count = Math.floor(data[1] / step);
    const samples = new Float32Array(count);
    for (let i = 0; i < count; i++) {
        const at = data[0] + i * step;
        samples[i] = format === 3 ? view.getFloat32(at, true) : view.getInt16(at, true) / 32768;
    }
    if (rate === RATE) return samples;
    const out = new Float32Array(Math.round(count * RATE / rate));
    for (let i = 0; i < out.length; i++) {
        const x = i * rate / RATE;
        const j = Math.floor(x);
        out[i] = samples[j] + ((samples[j + 1] ?? samples[j]) - samples[j]) * (x - j);
    }
    return out;
}

serveTts(id, async ({ device, testRepo, testDtype }, report) => {
    const progress_callback = await transformersProgress(report);
    // testRepo and testDtype: only the model check sends them, to try other builds.
    if (testRepo) REPOS[device] = testRepo;
    if (testDtype) DTYPES[device] = typeof testDtype === "object" ? testDtype : parts(testDtype);
    // Without shader-f16: Turbo takes q4; the original takes its q4 language model (354 MB), as on WASM. Its fp32 one is
    // a single 2 GB file, which the browser's download fails on ("network error").
    else if (device === "webgpu" && !(await gpuHasF16())) DTYPES.webgpu = CHATTERBOX_TURBO ? parts("q4") : parts("fp32", "q4");
    const open = async () => {
        const repo = REPOS[device];
        const processor = await AutoProcessor.from_pretrained(repo, { progress_callback });
        const model = await ChatterboxModel.from_pretrained(repo, { device, dtype: DTYPES[device], progress_callback });
        return { processor, model };
    };
    let loaded;
    try {
        loaded = await open();
    } catch (error) {
        if (device !== "webgpu") throw error;
        // Say why, so a GPU failure is not hidden behind a slow CPU voice.
        noteFallback(report, "Chatterbox", error);
        device = "wasm";
        loaded = await open();
    }
    const { processor, model } = loaded;
    const file = await fetchModelFile(id, REFERENCE, { report });
    if (!file.ok) throw new Error(`Chatterbox reference voice: HTTP ${file.status}`);
    const reference = readWav(await file.arrayBuffer());
    const voice = await model.encode_speech(new Tensor("float32", reference, [1, reference.length]));
    return {
        device,
        dtype: DTYPES[device].language_model,
        voices: ["default"],
        say: async (text, _voice, speed = 1) => {
            const inputs = await processor(text);
            // About 25 speech tokens per second: 1000 tokens is 40 s, more than one phrase needs.
            const waveform = await model.generate({ ...inputs, ...voice, exaggeration: 0.5, max_new_tokens: 1000 });
            return { audio: new Float32Array(waveform.data), rate: Math.round(RATE * speed) };
        },
    };
});
