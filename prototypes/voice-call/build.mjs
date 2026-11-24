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
await build({
    entryPoints: ["src/supertonic-worker.js"],
    outdir: out,
    bundle: true,
    format: "esm",
    platform: "browser",
    target: "es2022",
    conditions: ["onnxruntime-web-use-extern-wasm"],
    alias: { "@huggingface/transformers": "transformers4", "onnxruntime-web": "onnxruntime-web-tjs4" },
    logLevel: "info",
});
for (const size of ["nano", "mini"]) {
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
copyFileSync("src/capture-worklet.js", `${out}/capture-worklet.js`);
