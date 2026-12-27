// What the call's workers share: the pinned files of a pack, from this module's own route, and the speech runtime
// made from them (ONNX Runtime Web and Transformers.js). Nothing here goes to another host: the server downloaded
// and checked these files when the owner set the engine up.

/** Where Transformers.js thinks the models are. `fetch` in the worker answers it from the files that came. */
const MODELS = "https://voice-call.invalid/local/";

/** Files that came, by `<pack>/resolve/main/<path>`, for Transformers.js. */
const served = new Map();

const realFetch = globalThis.fetch.bind(globalThis);

globalThis.fetch = async (input, init) => {
    const url = String(input?.url ?? input);

    if (!url.startsWith(MODELS)) {
        return realFetch(input, init);
    }

    const blob = served.get(url.slice(MODELS.length));

    return blob === undefined
        ? new Response(null, { status: 404 })
        : new Response(blob, { headers: { "content-length": String(blob.size) } });
};

/** The pinned packs, from the module's own `manifest.json`. */
let manifest;

async function packs() {
    manifest ??= await (await realFetch(new URL("./manifest.json", import.meta.url))).json();

    return manifest.packs;
}

/** A cache of the files in this browser, by their SHA-256, so that a call does not fetch them again. */
async function openCache() {
    try {
        return await caches.open("voice-call");
    } catch {
        return undefined;
    }
}

/** The SHA-256 of `blob`, in hex. */
async function sha256(blob) {
    const digest = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());

    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * The files of `pack`, by their path in it. Each one comes from the browser's cache, or from the module's route,
 * and is checked against its pinned SHA-256 each time, wherever it came from: a cached copy that does not match is
 * dropped and fetched again. `progress` hears the bytes that came.
 */
export async function loadPack(module, pack, progress = () => {}) {
    const files = (await packs())[pack]?.files;

    if (files === undefined) {
        throw new Error(`There is no engine pack "${pack}".`);
    }

    const cache = await openCache();
    const out = new Map();

    for (const [index, file] of files.entries()) {
        const key = `${location.origin}/voice-call-cache/${file.sha256}`;
        let blob = await (await cache?.match(key))?.blob();

        if (blob !== undefined && (await sha256(blob)) !== file.sha256) {
            await cache?.delete(key).catch(() => {});
            blob = undefined;
        }

        if (blob === undefined) {
            const response = await realFetch(`/api/x/${module}/file/${pack}/${index}`, {
                headers: { "X-Pocket": "1" },
            });

            if (!response.ok) {
                const answer = await response.json().catch(() => ({}));

                throw new Error(
                    answer.error ?? `${file.path}: the server answered ${response.status}`,
                );
            }

            blob = await response.blob();

            if ((await sha256(blob)) !== file.sha256) {
                throw new Error(`${file.path} does not match its pinned SHA-256`);
            }

            await cache?.put(key, new Response(blob)).catch(() => {});
        }

        progress(file.path, blob.size);
        out.set(file.path, blob);
        served.set(`${pack}/resolve/main/${file.path}`, blob);
    }

    return out;
}

/** A module's text as an address that `import()` takes, for code that came as a file. */
export const codeUrl = (blob) => URL.createObjectURL(new Blob([blob], { type: "text/javascript" }));

let runtime;

/**
 * ONNX Runtime Web and Transformers.js, from the runtime pack: one thread, on the CPU (WebAssembly). Transformers.js
 * uses this ONNX Runtime, and loads its models through `MODELS`, never from Hugging Face.
 */
export function loadRuntime(module, progress) {
    runtime ??= (async () => {
        const files = await loadPack(module, "runtime", progress);
        const ort = await import(codeUrl(files.get("ort.wasm.min.mjs")));

        ort.env.wasm.numThreads = 1;
        ort.env.wasm.proxy = false;
        // Both as addresses: the glue finds the .wasm beside itself, and an address of a blob is no base for that.
        ort.env.wasm.wasmPaths = {
            mjs: codeUrl(files.get("ort-wasm-simd-threaded.mjs")),
            wasm: URL.createObjectURL(
                new Blob([files.get("ort-wasm-simd-threaded.wasm")], { type: "application/wasm" }),
            ),
        };
        globalThis[Symbol.for("onnxruntime")] = ort;

        const transformers = await import(codeUrl(files.get("transformers.min.js")));

        transformers.env.allowLocalModels = false;
        transformers.env.allowRemoteModels = true;
        transformers.env.useBrowserCache = false;
        transformers.env.remoteHost = MODELS.replace(/local\/$/, "");

        return { ort, transformers, files };
    })();

    return runtime;
}

/** The phonemizer (eSpeak NG), from the runtime pack, for the engines that speak. */
let phonemizer;

export function loadPhonemizer(module, progress) {
    phonemizer ??= (async () => {
        const { files } = await loadRuntime(module, progress);

        return import(codeUrl(files.get("phonemizer.js")));
    })();

    return phonemizer;
}
