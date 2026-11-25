// PROTOTYPE. Cache inspection and removal for this browser origin, not for the server or other users.
import { DEFAULTS, STT, TTS, voiceFor } from "./prefs.js";
import { TTS_ENGINES } from "./tts-engines.js";
import { lastModelUse, markModelUsed, modelIdFromCache, PARAKEET_REPOS, SPEECHT5_VOCODER, TTS_REPOS } from "./model-store.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const PARAKEET_DB = "parakeet-cache-db";
const PARAKEET_STORE = "file-store";
const labels = new Map([
    ...Object.values(STT).filter((entry) => entry.model).map((entry) => [entry.model, entry.short]),
    ...Object.entries(TTS).filter(([id, entry]) => !entry.system && id !== "piper").map(([id, entry]) => [id, entry.short]),
    ...TTS_ENGINES.piper.voices.map(([id, label]) => [`piper:${id}`, `Piper · ${label}`]),
    ["silero", "Silero VAD"], ["smart-turn", "Smart Turn"],
]);
const transformersRepos = new Map([
    ...Object.values(STT).filter((entry) => entry.model && entry.worker !== "parakeet").map(({ model }) => [model, model]),
    ...Object.entries(TTS_REPOS).filter(([id]) => !id.startsWith("kitten-")).map(([id, repo]) => [repo, id]),
    [SPEECHT5_VOCODER, "speecht5"],
    // The larger voices: each repo belongs to one engine. Kokoro's fp32 and fp16 builds share the Kokoro repo, so
    // their files show as Kokoro; Chatterbox Turbo's voice sample comes from the Chatterbox repo, so it shows there.
    ["open-world-group/Supertonic-3-ONNX", "supertonic-3"],
    ["onnx-community/chatterbox-ONNX", "chatterbox"],
    ["ResembleAI/chatterbox-turbo-ONNX", "chatterbox-turbo"],
    ["spacekaren/chatterbox-turbo-webgpu", "chatterbox-turbo"],
    ["onnx-community/OuteTTS-0.2-500M", "outetts"],
    ["onnx-community/WavTokenizer-large-speech-75token_decode", "outetts"],
    ["onnx-community/orpheus-3b-0.1-ft-ONNX", "orpheus"],
    ["onnx-community/snac_24khz-ONNX", "orpheus"],
]);

function cacheModel(cacheName, url) {
    const own = modelIdFromCache(cacheName);
    if (own) return own;
    const { hostname, pathname } = new URL(url);
    const resolve = pathname.indexOf("/resolve/");
    const repo = hostname === "huggingface.co" && resolve > 0 ? pathname.slice(1, resolve) : "";
    if (cacheName === "transformers-cache") return transformersRepos.get(repo);
    if (cacheName === "kokoro-voices" && repo === TTS_REPOS.kokoro) return "kokoro";
    if (cacheName === "phonon-tts-v1" && ["gradium/phonon-31m-en", "gradium/phonon-voices"].includes(repo)) return "phonon";
    if (cacheName === "kitten-tts") {
        return ["kitten-nano", "kitten-mini", "kitten-micro"].find((id) => pathname.startsWith(`/${TTS_REPOS[id].replace("/", "__")}__`));
    }
}

function openParakeetDb() {
    if (!globalThis.indexedDB) return Promise.resolve(null);
    return new Promise((resolve, reject) => {
        let absent = false;
        const request = indexedDB.open(PARAKEET_DB);
        request.onupgradeneeded = () => {
            absent = true;
            request.transaction.abort(); // Inspection must not create an empty Parakeet database.
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => absent ? resolve(null) : reject(request.error);
    });
}

async function parakeetFiles(add) {
    const db = await openParakeetDb();
    if (!db) return;
    try {
        if (!db.objectStoreNames.contains(PARAKEET_STORE)) return;
        await new Promise((resolve, reject) => {
            const tx = db.transaction(PARAKEET_STORE);
            const request = tx.objectStore(PARAKEET_STORE).openCursor();
            tx.oncomplete = resolve;
            tx.onabort = () => reject(tx.error);
            request.onsuccess = () => {
                const cursor = request.result;
                if (!cursor) return;
                const { key, value } = cursor;
                const id = Object.keys(PARAKEET_REPOS).find((id) => String(key).startsWith(`hf-${PARAKEET_REPOS[id]}-`));
                if (id) add(id, value?.size ?? 0, () => removeParakeetFile(key));
                cursor.continue();
            };
        });
    } finally {
        db.close();
    }
}

async function removeParakeetFile(key) {
    const db = await openParakeetDb();
    if (!db) return;
    try {
        await new Promise((resolve, reject) => {
            const tx = db.transaction(PARAKEET_STORE, "readwrite");
            tx.objectStore(PARAKEET_STORE).delete(key);
            tx.oncomplete = resolve;
            tx.onabort = () => reject(tx.error);
        });
    } finally {
        db.close();
    }
}

async function piperFiles(add, measure) {
    const root = await globalThis.navigator?.storage?.getDirectory?.();
    if (!root) return;
    let dir;
    try {
        dir = await root.getDirectoryHandle("piper");
    } catch (error) {
        if (error.name === "NotFoundError") return;
        throw error;
    }
    for await (const [name, file] of dir.entries()) {
        const match = /^(.+)\.onnx(?:\.json)?$/.exec(name);
        const id = match && `piper:${match[1]}`;
        if (file.kind !== "file" || !labels.has(id)) continue;
        add(id, measure ? (await file.getFile()).size : 0, () => dir.removeEntry(name).catch((error) => {
            if (error.name !== "NotFoundError") throw error;
        }));
    }
}

async function storedModels(measure = false, only) {
    const models = new Map();
    const add = (id, bytes, remove) => {
        if (!labels.has(id) || (only && id !== only)) return;
        if (!models.has(id)) models.set(id, { id, label: labels.get(id), bytes: 0, files: [] });
        const model = models.get(id);
        model.bytes += bytes;
        model.files.push(remove);
    };
    const warnings = [];
    // Keep the stores independent. A denied backend must not hide files from the other backends.
    const inspect = async (operation) => {
        try { await operation(); } catch (error) { warnings.push(error); }
    };
    await inspect(async () => {
        if (!globalThis.caches) return;
        for (const name of await caches.keys()) {
            if (!modelIdFromCache(name) && !["transformers-cache", "kokoro-voices", "phonon-tts-v1", "kitten-tts"].includes(name)) continue;
            const cache = await caches.open(name);
            for (const key of await cache.keys()) {
                const id = cacheModel(name, key.url);
                if (!labels.has(id) || (only && id !== only)) continue;
                let bytes = 0;
                if (measure) {
                    const response = await cache.match(key);
                    if (!response) continue;
                    if (response.ok) {
                        // Most loaders preserve the file size. Kitten writes a Response with no length header.
                        bytes = Number(response.headers.get("content-length")) || (await response.blob()).size;
                    }
                }
                add(id, bytes, () => cache.delete(key));
            }
        }
    });
    await Promise.all([inspect(() => parakeetFiles(add)), inspect(() => piperFiles(add, measure))]);
    return { models, warnings };
}

export async function listCachedModels() {
    const { models, warnings } = await storedModels(true);
    const items = Array.from(models.values(), ({ files, ...item }) => item);
    return { items: items.filter(({ bytes }) => bytes > 0).sort((a, b) => a.label.localeCompare(b.label)), limited: warnings.length > 0 || !globalThis.caches };
}

export async function removeCachedModel(id) {
    const { models, warnings } = await storedModels(false, id);
    for (const remove of models.get(id)?.files ?? []) await remove();
    if (!models.has(id) && warnings.length) throw warnings[0];
}

/** Delete files for models not used in the last 24 hours. Call in the page with the current settings. */
export async function cleanupModelCache(settings = DEFAULTS) {
    const selected = { ...DEFAULTS, ...settings };
    const keep = new Set([
        STT[selected.sttModel]?.model,
        selected.ttsEngine === "piper" ? `piper:${voiceFor(selected)}` : selected.ttsEngine,
        "silero", selected.smartTurn ? "smart-turn" : null,
    ]);
    const { models } = await storedModels();
    const cutoff = Date.now() - DAY_MS;
    for (const [id, { files }] of models) {
        // Unknown ages are from older builds. Give them one day from first discovery, not a surprise deletion.
        try {
            const used = await lastModelUse(id);
            if (used === undefined) await markModelUsed(id, true);
            else if (used < cutoff && !keep.has(id)) {
                for (const remove of files) await remove();
            }
        } catch (error) {
            console.warn(`Cannot clean the model cache for ${id}:`, error);
        }
    }
}
