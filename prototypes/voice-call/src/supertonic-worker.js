// PROTOTYPE. Supertonic 2 requires Transformers.js 4 (see build.mjs).
import { env, pipeline } from "@huggingface/transformers";
import { fetchModelFile, TTS_REPOS, transformersProgress, useTransformersCache } from "./model-store.js";
import { rawSpeech, serveTts } from "./tts-queue.js";

const wasmBase = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.0-dev.20260914-8d85527a0/dist/ort-wasm-simd-threaded.asyncify";
Object.assign(env.backends.onnx.wasm, { numThreads: 1, wasmPaths: { mjs: wasmBase + ".mjs", wasm: wasmBase + ".wasm" } });
const id = "supertonic";
const model = TTS_REPOS[id];
useTransformersCache(env, id, [model]);
const voices = ["F1", "F2", "F3", "F4", "F5", "M1", "M2", "M3", "M4", "M5"];

serveTts(id, async ({ device }, report) => {
    const dtype = "fp32";
    const tts = await pipeline("text-to-speech", model, { device, dtype, progress_callback: await transformersProgress(report) });
    const embeddings = new Map();
    return {
        dtype,
        voices,
        say: async (text, voice = "F1", speed = 1) => {
            if (!voices.includes(voice)) throw new Error(`Unknown Supertonic voice: ${voice}`);
            if (!embeddings.has(voice)) {
                const url = `https://huggingface.co/${model}/resolve/main/voices/${voice}.bin`;
                const file = await fetchModelFile(id, url, { report });
                if (!file.ok) throw new Error(`Supertonic voice: HTTP ${file.status}`);
                embeddings.set(voice, new Float32Array(await file.arrayBuffer()));
            }
            return rawSpeech(await tts(`<en>${text}</en>`, { speaker_embeddings: embeddings.get(voice), num_inference_steps: 5, speed }));
        },
    };
});
