// PROTOTYPE. English MMS (VITS) in Transformers.js 3.
import { env, pipeline } from "@huggingface/transformers";
import { TTS_REPOS, transformersProgress, useTransformersCache } from "./model-store.js";
import { rawSpeech, serveTts } from "./tts-queue.js";

env.backends.onnx.wasm.wasmPaths = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/";
env.backends.onnx.wasm.numThreads = 1;
const id = "mms";
const model = TTS_REPOS[id];
useTransformersCache(env, id, [model]);

serveTts(id, async ({ device }, report) => {
    const dtype = device === "webgpu" ? "fp32" : "q8";
    const tts = await pipeline("text-to-speech", model, { device, dtype, progress_callback: await transformersProgress(report) });
    return {
        dtype,
        voices: ["default"],
        say: async (text, _voice, speed) => rawSpeech(await tts(text), speed),
    };
});
