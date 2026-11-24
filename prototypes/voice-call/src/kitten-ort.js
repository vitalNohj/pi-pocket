// PROTOTYPE. kitten-tts-js 0.1.2 still tries onnxruntime-node in its browser export.
// Only the Kitten build resolves that import here. No native Node code reaches the worker.
import * as ort from "onnxruntime-web/webgpu";

let device;
export function setKittenDevice(value) {
    device = value;
    ort.env.wasm.wasmPaths = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/";
    ort.env.wasm.numThreads = 1;
}
export const { env, Tensor } = ort;
export const InferenceSession = {
    create: (buffer, options) => ort.InferenceSession.create(buffer, {
        ...options,
        executionProviders: device === "webgpu" ? ["webgpu", "wasm"] : ["wasm"],
    }),
};
