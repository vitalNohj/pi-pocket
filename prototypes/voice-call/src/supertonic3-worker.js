// PROTOTYPE. Supertonic 3 (Supertone, 31 languages, 44.1 kHz) in Transformers.js 4 (see build.mjs).
import { env, pipeline } from "@huggingface/transformers";
import { fetchModelFile, transformersProgress, useTransformersCache } from "./model-store.js";
import { serveTts } from "./tts-queue.js";
import { gpuHasF16, noteFallback } from "./gpu.js";

const wasmBase = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.0-dev.20260914-8d85527a0/dist/ort-wasm-simd-threaded.asyncify";
Object.assign(env.backends.onnx.wasm, { numThreads: 1, wasmPaths: { mjs: wasmBase + ".mjs", wasm: wasmBase + ".wasm" } });
const id = "supertonic-3";
const repo = "open-world-group/Supertonic-3-ONNX";
useTransformersCache(env, id, [repo]);
const voices = ["F1", "F2", "F3", "F4", "F5", "M1", "M2", "M3", "M4", "M5"];
// The model card: on WASM, fp16 is upcast at load and uses more memory. A q8 denoiser with the fp32 encoder and
// vocoder has the same word error rate as fp32. Do not quantize the vocoder.
const DTYPES = {
    webgpu: "fp16",
    wasm: { text_encoder: "fp32", latent_denoiser: "q8", voice_decoder: "fp32" },
};

serveTts(id, async ({ device }, report) => {
    const progress_callback = await transformersProgress(report);
    // fp16 needs shader-f16; without it the GPU takes fp32.
    if (device === "webgpu" && !(await gpuHasF16())) DTYPES.webgpu = "fp32";
    const open = () => pipeline("text-to-speech", repo, { device, dtype: DTYPES[device], progress_callback });
    let tts;
    try {
        tts = await open();
    } catch (error) {
        if (device !== "webgpu") throw error;
        noteFallback(report, "Supertonic 3", error);
        device = "wasm";
        tts = await open();
    }
    const embeddings = new Map();
    return {
        device,
        dtype: device === "webgpu" ? DTYPES.webgpu : "fp32 + q8 denoiser",
        voices,
        say: async (text, voice = "F1", speed = 1) => {
            if (!voices.includes(voice)) throw new Error(`Unknown Supertonic 3 voice: ${voice}`);
            if (!embeddings.has(voice)) {
                const file = await fetchModelFile(id, `https://huggingface.co/${repo}/resolve/main/voices/${voice}.bin`, { report });
                if (!file.ok) throw new Error(`Supertonic 3 voice: HTTP ${file.status}`);
                embeddings.set(voice, new Float32Array(await file.arrayBuffer()));
            }
            const out = await tts(`<en>${text}</en>`, { speaker_embeddings: embeddings.get(voice), num_inference_steps: 5, speed });
            return { audio: out.audio, rate: out.sampling_rate };
        },
    };
});
