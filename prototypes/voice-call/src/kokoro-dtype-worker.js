// PROTOTYPE. Kokoro-82M v1.0 at one fixed precision. build.mjs builds this file twice: KOKORO_DTYPE is "fp32" or "fp16".
// The "kokoro" engine (tts-worker.js) picks the precision for the device; these engines let a person compare them.
import { KokoroTTS } from "kokoro-js";
import { env } from "@huggingface/transformers";
import { transformersProgress, useTransformersCache } from "./model-store.js";
import { serveTts } from "./tts-queue.js";

env.backends.onnx.wasm.wasmPaths = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/";
env.backends.onnx.wasm.numThreads = 1;
const id = `kokoro-${KOKORO_DTYPE}`;
const repo = "onnx-community/Kokoro-82M-v1.0-ONNX";
useTransformersCache(env, id, [repo]);

serveTts(id, async ({ device }, report) => {
    const progress_callback = await transformersProgress(report);
    const open = () => KokoroTTS.from_pretrained(repo, { dtype: KOKORO_DTYPE, device, progress_callback });
    let tts;
    try {
        tts = await open();
    } catch (error) {
        if (device !== "webgpu") throw error;
        device = "wasm";
        tts = await open();
    }
    return {
        device,
        dtype: KOKORO_DTYPE,
        voices: Object.keys(tts.voices),
        say: async (text, voice = "af_heart", speed = 1) => {
            const out = await tts.generate(text, { voice, speed });
            return { audio: out.audio, rate: out.sampling_rate };
        },
    };
});
