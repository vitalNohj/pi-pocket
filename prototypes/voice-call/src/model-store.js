// PROTOTYPE. Shared by the page and workers. Keep usage in IndexedDB so a call does not need a page listener.
const DB_NAME = "x.voice-call-proto.models";
const STORE = "last-used";
const CACHE_PREFIX = "voice-call-proto-model/";
export const modelFileCache = (id) => CACHE_PREFIX + id;
export const modelIdFromCache = (name) => name.startsWith(CACHE_PREFIX) ? name.slice(CACHE_PREFIX.length) : null;

export const TTS_REPOS = {
    kokoro: "onnx-community/Kokoro-82M-v1.0-ONNX",
    supertonic: "onnx-community/Supertonic-TTS-2-ONNX",
    "kitten-nano": "KittenML/kitten-tts-nano-0.8",
    "kitten-mini": "KittenML/kitten-tts-mini-0.8",
    "kitten-micro": "KittenML/kitten-tts-micro-0.8",
    "supertonic-1": "onnx-community/Supertonic-TTS-ONNX",
    mms: "Xenova/mms-tts-eng",
    speecht5: "Xenova/speecht5_tts",
};
export const SPEECHT5_VOCODER = "Xenova/speecht5_hifigan";
export const PARAKEET_REPOS = {
    "parakeet-tdt-0.6b-v2": "ysdede/parakeet-tdt-0.6b-v2-onnx",
    "parakeet-tdt-0.6b-v3": "ysdede/parakeet-tdt-0.6b-v3-onnx",
};

let dbRequest;
function openTimes() {
    dbRequest ??= new Promise((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, 1);
        request.onupgradeneeded = () => request.result.createObjectStore(STORE);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => resolve(request.result);
    });
    return dbRequest;
}

const touched = new Map();
export async function markModelUsed(id, firstSeen = false) {
    const now = Date.now();
    if (!firstSeen && now - (touched.get(id) ?? 0) < 30_000) return;
    try {
        const db = await openTimes();
        await new Promise((resolve, reject) => {
            const tx = db.transaction(STORE, "readwrite");
            const store = tx.objectStore(STORE);
            const read = store.get(id);
            read.onsuccess = () => {
                if ((!firstSeen || read.result === undefined) && (read.result ?? 0) < now) store.put(now, id);
            };
            tx.oncomplete = resolve;
            tx.onabort = () => reject(tx.error);
        });
        if (!firstSeen) touched.set(id, now);
    } catch (error) {
        console.warn("Cannot record model use:", error);
    }
}

export async function lastModelUse(id) {
    const db = await openTimes();
    return new Promise((resolve, reject) => {
        const request = db.transaction(STORE).objectStore(STORE).get(id);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

const networkFetch = globalThis.fetch.bind(globalThis);

// A loader such as Kitten may cache its own files, but not expose download progress.
export function watchDownload(response, file, report) {
    if (!report || !response.ok || !response.body) return response;
    const total = Number(response.headers.get("content-length")) || 0;
    let loaded = 0;
    const body = response.body.pipeThrough(new TransformStream({
        transform(chunk, controller) {
            loaded += chunk.byteLength;
            report({ status: "progress", file, loaded, total });
            controller.enqueue(chunk);
        },
        flush() {
            report({ status: "done", file, loaded, total: total || loaded });
        },
    }));
    return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}

// Model files the libraries do not cache themselves. Keys are the stable URLs before any signed redirect.
export async function fetchModelFile(id, url, { report, init, missing = false } = {}) {
    let cache;
    try {
        cache = await globalThis.caches?.open(modelFileCache(id));
        const saved = await cache?.match(url);
        if (saved) return saved;
    } catch (error) {
        console.warn("Cannot read model cache:", error);
    }
    let response = await networkFetch(url, init);
    response = watchDownload(response, url, report);
    if (cache && response.status === (missing ? 404 : 200)) {
        try {
            // These are auxiliary files, not the large weights handled by the libraries' caches.
            await cache.put(url, response.clone());
        } catch (error) {
            console.warn("Cannot write model cache:", error);
        }
    }
    return response;
}

export async function transformersProgress(report) {
    let keys;
    try {
        const cache = await globalThis.caches?.open("transformers-cache");
        keys = new Set((await cache?.keys() ?? []).map((key) => key.url));
    } catch {
        return report;
    }
    // Transformers.js emits byte progress for cached reads too. Do not show these as downloads.
    return (p) => {
        if (!keys.has(`https://huggingface.co/${p.name}/resolve/main/${p.file}`)) report(p);
    };
}

export function useTransformersCache(env, id, repos = [id]) {
    env.allowLocalModels = false;
    env.useBrowserCache = typeof globalThis.caches !== "undefined";
    const paths = repos.map((repo) => `https://huggingface.co/${repo}/resolve/main/`);
    const fetchOptional = (url, init) => {
        const path = paths.find((prefix) => String(url).startsWith(prefix));
        const optional = path && /^(preprocessor_config|generation_config)\.json$/.test(String(url).slice(path.length));
        return optional ? fetchModelFile(id, String(url), { init, missing: true }) : networkFetch(url, init);
    };
    // 3.x uses the global fetch, 4.x has its own configurable fetch.
    if (typeof env.fetch === "function") env.fetch = fetchOptional;
    else globalThis.fetch = fetchOptional;
}
