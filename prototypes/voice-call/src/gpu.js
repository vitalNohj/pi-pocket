// PROTOTYPE. What the worker's WebGPU adapter can do, for engines that pick a precision by it.

/** True when the GPU can run 16-bit float shaders (shader-f16): fp16 and q4f16 models need it. */
export async function gpuHasF16() {
    try {
        return Boolean((await navigator.gpu?.requestAdapter())?.features.has("shader-f16"));
    } catch {
        return false;
    }
}

/** Says why the GPU failed before a worker falls back to the CPU, so the call's log shows it. */
export function noteFallback(report, engine, error) {
    report({ status: "note", message: `${engine} on the GPU failed (${String(error?.message ?? error).slice(0, 200)}); using the CPU.` });
}
