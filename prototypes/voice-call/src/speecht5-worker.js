// PROTOTYPE. SpeechT5 with the documented English reference embedding.
import { AutoModel, env, pipeline } from "@huggingface/transformers";
import { fetchModelFile, SPEECHT5_VOCODER, TTS_REPOS, transformersProgress, useTransformersCache } from "./model-store.js";
import { rawSpeech, serveTts } from "./tts-queue.js";

env.backends.onnx.wasm.wasmPaths = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/";
env.backends.onnx.wasm.numThreads = 1;
const id = "speecht5";
const model = TTS_REPOS[id];
useTransformersCache(env, id, [model, SPEECHT5_VOCODER]);

const voiceUrl = "https://huggingface.co/datasets/Xenova/transformers.js-docs/resolve/main/speaker_embeddings.bin";

serveTts(id, async ({ device }, report) => {
    const dtype = device === "webgpu" ? "fp32" : "q8";
    const progress_callback = await transformersProgress(report);
    const tts = await pipeline("text-to-speech", model, { device, dtype, progress_callback });
    tts.vocoder = await AutoModel.from_pretrained(SPEECHT5_VOCODER, { device, dtype: "fp32", progress_callback });
    const res = await fetchModelFile(id, voiceUrl, { report });
    if (!res.ok) throw new Error(`SpeechT5 voice: HTTP ${res.status}`);
    const speaker_embeddings = new Float32Array(await res.arrayBuffer());
    return {
        dtype,
        voices: ["default"],
        say: async (text, _voice, speed) => rawSpeech(await tts(text, { speaker_embeddings }), speed),
    };
});
