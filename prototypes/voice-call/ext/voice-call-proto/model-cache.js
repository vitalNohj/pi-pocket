// src/tts-engines.js
var namedVoices = (names) => names.map((name) => [name, name]);
var kittenVoices = namedVoices(["Bella", "Jasper", "Luna", "Bruno", "Rosie", "Hugo", "Kiki", "Leo"]);
var englishVoice = [["default", "Default (English)"]];
var TTS_ENGINES = {
  supertonic: {
    voices: namedVoices(["F1", "F2", "F3", "F4", "F5", "M1", "M2", "M3", "M4", "M5"]),
    defaultVoice: "F1"
  },
  "kitten-nano": { voices: kittenVoices, defaultVoice: "Bella" },
  "kitten-mini": { voices: kittenVoices, defaultVoice: "Bella" },
  mms: { voices: englishVoice, defaultVoice: "default" },
  speecht5: { voices: englishVoice, defaultVoice: "default" },
  phonon: {
    label: "Phonon 31M",
    short: "Phonon",
    voices: [
      ["default", "Default (English)"],
      ["NbpkqMVS3CJeq2j8", "Zoey (US)"],
      ["LMDIYE0Oa377Qh6Z", "Easton (US)"],
      ["GgfEkEJtxZR7gnpy", "Freya (UK)"],
      ["X6NceqF285Gr04gb", "Alfie (UK)"]
    ],
    defaultVoice: "default",
    download: "~65 MB"
  },
  piper: {
    label: "Piper",
    short: "Piper",
    voices: [
      ["en_US-hfc_female-medium", "HFC Female (US)"],
      ["en_US-lessac-medium", "Lessac (US)"],
      ["en_US-ryan-high", "Ryan (US, high)"],
      ["en_GB-alba-medium", "Alba (UK)"]
    ],
    defaultVoice: "en_US-hfc_female-medium",
    download: "~63\u2013121 MB per voice"
  }
};

// src/prefs.js
var DEFAULTS = Object.freeze({
  threshold: 0.6,
  startFrames: 6,
  stopFrames: 6,
  smartTurn: true,
  turnProbability: 0.5,
  fallbackMs: 3e3,
  silenceMs: 800,
  sttModel: "moonshine-base",
  sttDevice: "webgpu",
  startEarly: true,
  ttsDevice: "webgpu",
  ttsEngine: "kokoro",
  voice: "af_heart",
  // The voice of the browser's or the system's speech (speechSynthesis), by name; "" is its default voice.
  systemVoice: "",
  phononVoice: TTS_ENGINES.phonon.defaultVoice,
  piperVoice: TTS_ENGINES.piper.defaultVoice,
  supertonicVoice: TTS_ENGINES.supertonic.defaultVoice,
  kittenNanoVoice: TTS_ENGINES["kitten-nano"].defaultVoice,
  kittenMiniVoice: TTS_ENGINES["kitten-mini"].defaultVoice,
  mmsVoice: TTS_ENGINES.mms.defaultVoice,
  speechT5Voice: TTS_ENGINES.speecht5.defaultVoice,
  speed: 1,
  firstCut: "comma",
  talkerModel: "claude-haiku-5-5",
  // "none" measured 0.8 s to the first word on Haiku 5.5 through codex-lb, against 1.8 s at its default.
  talkerThinking: "none",
  // Who decides where a task goes: "code" (the talker says only whether it is part of the current work) or "model"
  // (the talker sees the main session and the open side tasks, and picks). Two ways, to compare on real calls.
  routing: "code",
  maxTokens: 300,
  historyTurns: 20,
  bargeIn: true,
  nudge: 15,
  showTimings: false,
  saveTimings: true
});
var STT = {
  dictation: {
    label: "Dictation (Google in Chrome \xB7 on this computer in the desktop app)",
    short: "Dictation",
    dictation: true,
    size: "No download"
  },
  "parakeet-v2": {
    label: "Parakeet TDT 0.6B v2 \xB7 English, very accurate",
    short: "Parakeet",
    model: "parakeet-tdt-0.6b-v2",
    worker: "parakeet",
    size: "~0.7 GB on CPU \xB7 ~1.3 GB on GPU"
  },
  "parakeet-v3": {
    label: "Parakeet TDT 0.6B v3 \xB7 25 languages",
    short: "Parakeet v3",
    model: "parakeet-tdt-0.6b-v3",
    worker: "parakeet",
    size: "~0.7 GB on CPU \xB7 ~1.3 GB on GPU"
  },
  "moonshine-tiny": { label: "Moonshine tiny \xB7 fastest", short: "Moonshine tiny", model: "onnx-community/moonshine-tiny-ONNX", size: "~110 MB" },
  "moonshine-base": { label: "Moonshine base \xB7 fast", short: "Moonshine", model: "onnx-community/moonshine-base-ONNX", size: "~250 MB" },
  "whisper-tiny.en": { label: "Whisper tiny.en", short: "Whisper tiny", model: "onnx-community/whisper-tiny.en", size: "~150 MB" },
  "whisper-base.en": { label: "Whisper base.en", short: "Whisper base", model: "onnx-community/whisper-base.en", size: "~290 MB" },
  "whisper-small.en": {
    label: "Whisper small.en \xB7 more accurate",
    short: "Whisper small",
    model: "onnx-community/whisper-small.en",
    dtype: { webgpu: { encoder_model: "fp32", decoder_model_merged: "q4" }, wasm: "q8" },
    size: "~590 MB"
  },
  "whisper-large-v3-turbo": {
    label: "Whisper large v3 turbo \xB7 best, needs a GPU",
    short: "Whisper turbo",
    model: "onnx-community/whisper-large-v3-turbo",
    dtype: { webgpu: { encoder_model: "q4", decoder_model_merged: "q4" }, wasm: { encoder_model: "q4", decoder_model_merged: "q4" } },
    size: "~760 MB"
  }
};
var TTS = {
  kokoro: { label: "Kokoro 82M", short: "Kokoro", worker: "tts", size: "~90\u2013330 MB" },
  phonon: { label: "Phonon 31M \xB7 streams", short: "Phonon", worker: "phonon", size: "~65 MB", streams: true },
  piper: { label: "Piper \xB7 light", short: "Piper", worker: "piper", size: "~63\u2013121 MB per voice" },
  supertonic: { label: "Supertonic 2", short: "Supertonic 2", worker: "supertonic", size: "~263 MB" },
  "kitten-nano": { label: "Kitten TTS Nano", short: "Kitten Nano", worker: "kitten-nano", size: "~60 MB" },
  "kitten-mini": { label: "Kitten TTS Mini", short: "Kitten Mini", worker: "kitten-mini", size: "~82 MB" },
  mms: { label: "MMS English (non-commercial)", short: "MMS English", worker: "mms", size: "~39 MB WASM \xB7 ~146 MB WebGPU" },
  speecht5: { label: "SpeechT5", short: "SpeechT5", worker: "speecht5", size: "~215 MB WASM \xB7 ~680 MB WebGPU" },
  system: {
    label: "System voices (Google voices in Chrome \xB7 the computer's in the desktop app)",
    short: "System voice",
    system: true,
    size: "No download"
  }
};
var DEVICES = { webgpu: "WebGPU", wasm: "WASM" };
var CUTS = { comma: "At a comma after 24 characters", sentence: "At the end of a sentence" };
var NUDGES = { 0: "Off", 8: "8 s", 15: "15 s", 30: "30 s" };
var TOKEN_LIMITS = [150, 300, 600];
var THINKING = { none: "Off (fastest)", minimal: "Minimal", low: "Low", medium: "Medium", default: "Model's default" };
var ROUTING = {
  code: "The code decides",
  model: "The talker picks"
};
var HISTORY_LIMITS = [20, 40];
var VOICES = [
  "af_heart",
  "af_alloy",
  "af_aoede",
  "af_bella",
  "af_jessica",
  "af_kore",
  "af_nicole",
  "af_nova",
  "af_river",
  "af_sarah",
  "af_sky",
  "am_adam",
  "am_echo",
  "am_eric",
  "am_fenrir",
  "am_liam",
  "am_michael",
  "am_onyx",
  "am_puck",
  "am_santa",
  "bf_alice",
  "bf_emma",
  "bf_isabella",
  "bf_lily",
  "bm_daniel",
  "bm_fable",
  "bm_george",
  "bm_lewis"
];
var VOICE_KEY = {
  kokoro: "voice",
  phonon: "phononVoice",
  piper: "piperVoice",
  system: "systemVoice",
  supertonic: "supertonicVoice",
  "kitten-nano": "kittenNanoVoice",
  "kitten-mini": "kittenMiniVoice",
  mms: "mmsVoice",
  speecht5: "speechT5Voice"
};
var CHOICES = {
  sttModel: Object.keys(STT),
  sttDevice: Object.keys(DEVICES),
  ttsDevice: Object.keys(DEVICES),
  ttsEngine: Object.keys(TTS),
  voice: VOICES,
  ...Object.fromEntries(Object.entries(TTS_ENGINES).map(([engine, { voices }]) => [
    VOICE_KEY[engine],
    voices.map(([id]) => id)
  ])),
  firstCut: Object.keys(CUTS),
  nudge: Object.keys(NUDGES).map(Number),
  maxTokens: TOKEN_LIMITS,
  historyTurns: HISTORY_LIMITS,
  talkerThinking: Object.keys(THINKING),
  routing: Object.keys(ROUTING)
};
var voiceFor = (settings) => settings[VOICE_KEY[settings.ttsEngine]];

// src/model-store.js
var DB_NAME = "x.voice-call-proto.models";
var STORE = "last-used";
var CACHE_PREFIX = "voice-call-proto-model/";
var modelIdFromCache = (name) => name.startsWith(CACHE_PREFIX) ? name.slice(CACHE_PREFIX.length) : null;
var TTS_REPOS = {
  kokoro: "onnx-community/Kokoro-82M-v1.0-ONNX",
  supertonic: "onnx-community/Supertonic-TTS-2-ONNX",
  "kitten-nano": "KittenML/kitten-tts-nano-0.8",
  "kitten-mini": "KittenML/kitten-tts-mini-0.8",
  mms: "Xenova/mms-tts-eng",
  speecht5: "Xenova/speecht5_tts"
};
var SPEECHT5_VOCODER = "Xenova/speecht5_hifigan";
var PARAKEET_REPOS = {
  "parakeet-tdt-0.6b-v2": "ysdede/parakeet-tdt-0.6b-v2-onnx",
  "parakeet-tdt-0.6b-v3": "ysdede/parakeet-tdt-0.6b-v3-onnx"
};
var dbRequest;
function openTimes() {
  dbRequest ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
  return dbRequest;
}
var touched = /* @__PURE__ */ new Map();
async function markModelUsed(id, firstSeen = false) {
  const now = Date.now();
  if (!firstSeen && now - (touched.get(id) ?? 0) < 3e4) return;
  try {
    const db = await openTimes();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      const store = tx.objectStore(STORE);
      const read = store.get(id);
      read.onsuccess = () => {
        if ((!firstSeen || read.result === void 0) && (read.result ?? 0) < now) store.put(now, id);
      };
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
    });
    if (!firstSeen) touched.set(id, now);
  } catch (error) {
    console.warn("Cannot record model use:", error);
  }
}
async function lastModelUse(id) {
  const db = await openTimes();
  return new Promise((resolve, reject) => {
    const request = db.transaction(STORE).objectStore(STORE).get(id);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
var networkFetch = globalThis.fetch.bind(globalThis);

// src/model-cache.js
var DAY_MS = 24 * 60 * 60 * 1e3;
var PARAKEET_DB = "parakeet-cache-db";
var PARAKEET_STORE = "file-store";
var labels = new Map([
  ...Object.values(STT).filter((entry) => entry.model).map((entry) => [entry.model, entry.short]),
  ...Object.entries(TTS).filter(([id, entry]) => !entry.system && id !== "piper").map(([id, entry]) => [id, entry.short]),
  ...TTS_ENGINES.piper.voices.map(([id, label]) => [`piper:${id}`, `Piper \xB7 ${label}`]),
  ["silero", "Silero VAD"],
  ["smart-turn", "Smart Turn"]
]);
var transformersRepos = new Map([
  ...Object.values(STT).filter((entry) => entry.model && !entry.worker).map(({ model }) => [model, model]),
  ...Object.entries(TTS_REPOS).filter(([id]) => !id.startsWith("kitten-")).map(([id, repo]) => [repo, id]),
  [SPEECHT5_VOCODER, "speecht5"]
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
    return ["kitten-nano", "kitten-mini"].find((id) => pathname.startsWith(`/${TTS_REPOS[id].replace("/", "__")}__`));
  }
}
function openParakeetDb() {
  if (!globalThis.indexedDB) return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    let absent = false;
    const request = indexedDB.open(PARAKEET_DB);
    request.onupgradeneeded = () => {
      absent = true;
      request.transaction.abort();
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
        const id = Object.keys(PARAKEET_REPOS).find((id2) => String(key).startsWith(`hf-${PARAKEET_REPOS[id2]}-`));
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
  const models = /* @__PURE__ */ new Map();
  const add = (id, bytes, remove) => {
    if (!labels.has(id) || only && id !== only) return;
    if (!models.has(id)) models.set(id, { id, label: labels.get(id), bytes: 0, files: [] });
    const model = models.get(id);
    model.bytes += bytes;
    model.files.push(remove);
  };
  const warnings = [];
  const inspect = async (operation) => {
    try {
      await operation();
    } catch (error) {
      warnings.push(error);
    }
  };
  await inspect(async () => {
    if (!globalThis.caches) return;
    for (const name of await caches.keys()) {
      if (!modelIdFromCache(name) && !["transformers-cache", "kokoro-voices", "phonon-tts-v1", "kitten-tts"].includes(name)) continue;
      const cache = await caches.open(name);
      for (const key of await cache.keys()) {
        const id = cacheModel(name, key.url);
        if (!labels.has(id) || only && id !== only) continue;
        let bytes = 0;
        if (measure) {
          const response = await cache.match(key);
          if (!response) continue;
          if (response.ok) {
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
async function listCachedModels() {
  const { models, warnings } = await storedModels(true);
  const items = Array.from(models.values(), ({ files, ...item }) => item);
  return { items: items.filter(({ bytes }) => bytes > 0).sort((a, b) => a.label.localeCompare(b.label)), limited: warnings.length > 0 || !globalThis.caches };
}
async function removeCachedModel(id) {
  const { models, warnings } = await storedModels(false, id);
  for (const remove of models.get(id)?.files ?? []) await remove();
  if (!models.has(id) && warnings.length) throw warnings[0];
}
async function cleanupModelCache(settings = DEFAULTS) {
  const selected = { ...DEFAULTS, ...settings };
  const keep = /* @__PURE__ */ new Set([
    STT[selected.sttModel]?.model,
    selected.ttsEngine === "piper" ? `piper:${voiceFor(selected)}` : selected.ttsEngine,
    "silero",
    selected.smartTurn ? "smart-turn" : null
  ]);
  const { models } = await storedModels();
  const cutoff = Date.now() - DAY_MS;
  for (const [id, { files }] of models) {
    try {
      const used = await lastModelUse(id);
      if (used === void 0) await markModelUsed(id, true);
      else if (used < cutoff && !keep.has(id)) {
        for (const remove of files) await remove();
      }
    } catch (error) {
      console.warn(`Cannot clean the model cache for ${id}:`, error);
    }
  }
}
export {
  cleanupModelCache,
  listCachedModels,
  removeCachedModel
};
