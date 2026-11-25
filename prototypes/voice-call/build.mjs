// PROTOTYPE, throwaway. Bundles the page and its workers into the drop-in's browser folder, ext/voice-call-proto/.
import { build } from "esbuild";
import { copyFileSync, mkdirSync } from "node:fs";

const out = "ext/voice-call-proto";
mkdirSync(out, { recursive: true });
await build({
    entryPoints: [
        "src/app.js",
        "src/model-cache.js",
        "src/vad-worker.js",
        "src/stt-worker.js",
        "src/tts-worker.js",
        "src/phonon-worker.js",
        "src/piper-worker.js",
        "src/mms-worker.js",
        "src/speecht5-worker.js",
        // Phonon-2 Web (Rust/WASM, not ONNX); its .wasm file is copied below.
        "src/phonon2-worker.js",
    ],
    outdir: out,
    bundle: true,
    format: "esm",
    platform: "browser",
    target: "es2022",
    // ONNX Runtime loads its WASM and glue from jsDelivr at run time, instead of a copy inlined in each bundle.
    conditions: ["onnxruntime-web-use-extern-wasm"],
    logLevel: "info",
});
// Parakeet needs ONNX Runtime Web 1.24 (installed as `onnxruntime-web-124`); the rest stays on 1.22.
await build({
    entryPoints: ["src/parakeet-worker.js"],
    outdir: out,
    bundle: true,
    format: "esm",
    platform: "browser",
    target: "es2022",
    conditions: ["onnxruntime-web-use-extern-wasm"],
    alias: { "onnxruntime-web": "onnxruntime-web-124" },
    logLevel: "info",
});
// Use the v4 browser build and its own ONNX Runtime. Existing workers stay on Transformers.js 3.
// Moonshine streaming runs its own loop on the same ONNX Runtime.
await build({
    entryPoints: ["src/stt4-worker.js", "src/moonshine-streaming-worker.js"],
    outdir: out,
    bundle: true,
    format: "esm",
    platform: "browser",
    target: "es2022",
    conditions: ["onnxruntime-web-use-extern-wasm"],
    alias: { "@huggingface/transformers": "transformers4", "onnxruntime-web": "onnxruntime-web-tjs4" },
    logLevel: "info",
});
// asrjs needs ONNX Runtime Web 1.29 (installed as `onnxruntime-web-129`); the package overrides pin the rest to 1.22.
await build({
    entryPoints: ["src/asrjs-worker.js"],
    outdir: out,
    bundle: true,
    format: "esm",
    platform: "browser",
    target: "es2022",
    conditions: ["onnxruntime-web-use-extern-wasm"],
    alias: { "onnxruntime-web": "onnxruntime-web-129" },
    // asrjs has Node-only branches (onnxruntime-node, node: modules) that the browser never takes.
    external: ["onnxruntime-node", "node:*"],
    logLevel: "info",
});
for (const size of ["nano", "mini", "micro"]) {
    await build({
        entryPoints: { [`kitten-${size}-worker`]: "src/kitten-worker.js" },
        outdir: out,
        bundle: true,
        format: "esm",
        platform: "browser",
        target: "es2022",
        conditions: ["onnxruntime-web-use-extern-wasm"],
        define: { KITTEN_SIZE: JSON.stringify(size), "process.versions.node": "undefined" },
        // The browser never takes Kitten's Node file-system branches. The fs package is an empty shim.
        alias: { "onnxruntime-node": "./src/kitten-ort.js", os: "fs" },
        logLevel: "info",
    });
}
// Larger TTS models. Each engine is its own worker file, so `TTS[engine].worker` names it.
const tts3 = { alias: {} };
const tts4 = { alias: { "@huggingface/transformers": "transformers4", "onnxruntime-web": "onnxruntime-web-tjs4" } };
const ttsWorkers = [
    ["kokoro-fp32-worker", "src/kokoro-dtype-worker.js", tts3, { KOKORO_DTYPE: '"fp32"' }],
    ["kokoro-fp16-worker", "src/kokoro-dtype-worker.js", tts3, { KOKORO_DTYPE: '"fp16"' }],
    ["outetts-worker", "src/outetts-worker.js", tts3],
    ["pocket-tts-worker", "src/pocket-tts-worker.js", tts3],
    ["supertonic3-worker", "src/supertonic3-worker.js", tts4],
    ["supertonic-worker", "src/supertonic-worker.js", tts4, { SUPERTONIC_ID: '"supertonic"' }],
    ["supertonic1-worker", "src/supertonic-worker.js", tts4, { SUPERTONIC_ID: '"supertonic-1"' }],
    ["chatterbox-worker", "src/chatterbox-worker.js", tts4, { CHATTERBOX_TURBO: "false" }],
    ["chatterbox-turbo-worker", "src/chatterbox-worker.js", tts4, { CHATTERBOX_TURBO: "true" }],
    ["orpheus-worker", "src/orpheus-worker.js", tts4],
    // Own generation loops on ONNX Runtime Web (the Transformers.js 4 build, for its GroupQueryAttention support).
    ["moss-tts-worker", "src/moss-tts-worker.js", tts4],
    ["qwen3-tts-1b7-worker", "src/qwen3-tts-worker.js", tts4, { QWEN_SIZE: '"1.7B"' }],
    ["qwen3-tts-0b6-worker", "src/qwen3-tts-worker.js", tts4, { QWEN_SIZE: '"0.6B"' }],
];
for (const [name, entry, { alias }, define = {}] of ttsWorkers) {
    await build({
        entryPoints: { [name]: entry },
        outdir: out,
        bundle: true,
        format: "esm",
        platform: "browser",
        target: "es2022",
        conditions: ["onnxruntime-web-use-extern-wasm"],
        define,
        alias,
        // Pocket TTS's stock voice embedding (0.5 MB) is bundled as bytes.
        loader: { ".npy": "binary" },
        logLevel: "info",
    });
}
copyFileSync("src/capture-worklet.js", `${out}/capture-worklet.js`);
copyFileSync("src/vendor/phonon-2-web/phonon_wasm_bg.wasm", `${out}/phonon_wasm_bg.wasm`);
