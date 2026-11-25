// PROTOTYPE. Kyutai Pocket TTS (100M, English) through pocket-tts-fast's engine on ONNX Runtime Web (WASM only).
// The package's own worker loads ONNX Runtime from a CDN module; this worker gives the engine the bundled runtime.
import * as ort from "onnxruntime-web";
import { createWebHost, ENGLISH, PocketTTSEngine, PRECISION_STEMS } from "pocket-tts-fast";
import alba from "pocket-tts-fast/voices/alba-casual.en.emb.npy";
import { serveTts } from "./tts-queue.js";

ort.env.wasm.wasmPaths = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/";
ort.env.wasm.numThreads = 1;
const id = "pocket-tts";
// fp32 (~400 MB) is the reference quality; the package's int8 builds are smaller and faster.
const precision = "fp32";

serveTts(id, async (_msg, report) => {
    const host = createWebHost({
        ort,
        manifest: ENGLISH,
        cache: true,
        onProgress: ({ label, loaded, total, fromCache }) => {
            if (!fromCache) report({ status: loaded >= total ? "done" : "progress", name: ENGLISH.repo, file: label, loaded, total });
        },
    });
    const voice = ENGLISH.voices[0];
    const readAsset = host.readAsset;
    host.readAsset = (file, label) => file === voice.file ? Promise.resolve(alba.slice()) : readAsset(file, label);
    const engine = await PocketTTSEngine.load(host, { quantizedStems: PRECISION_STEMS[precision], dynamicCache: "patch" });
    await engine.loadEmbeddingAsset(voice.file, "alba");
    return {
        device: "wasm",
        dtype: precision,
        voices: ["alba"],
        say: async (text, _voice, speed = 1) => {
            const chunks = [];
            await engine.generate(text, "alba", { onChunk: (pcm) => chunks.push(pcm) });
            const audio = new Float32Array(chunks.reduce((n, pcm) => n + pcm.length, 0));
            let at = 0;
            for (const pcm of chunks) {
                audio.set(pcm, at);
                at += pcm.length;
            }
            return { audio, rate: Math.round(engine.sampleRate * speed) };
        },
    };
});
