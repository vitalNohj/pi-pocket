// PROTOTYPE: one set of defaults for the panel, sheet, and workers.
import { TTS_ENGINES } from "./tts-engines.js";
export const DEFAULTS = Object.freeze({
    threshold: 0.6,
    startFrames: 6,
    stopFrames: 6,
    smartTurn: true,
    turnProbability: 0.5,
    fallbackMs: 3000,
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
    saveTimings: true,
});

export const FRAME_MS = 32;
export const SAMPLE_TEXT = "Hi, I'm here. What should we work on?";

// Speech to text. `dtype`: what to download on each device (Transformers.js), when not the worker's default
// (fp32 on WebGPU, q8 on WASM). `dictation`: the browser's own speech recognition, not a model in the page.
// `worker`: a worker other than stt-worker.js (`<worker>-worker.js`), with the same messages.
export const STT = {
    dictation: {
        label: "Dictation (Google in Chrome · on this computer in the desktop app)",
        short: "Dictation",
        dictation: true,
        size: "No download",
    },
    "parakeet-v2": {
        label: "Parakeet TDT 0.6B v2 · English, very accurate",
        short: "Parakeet",
        model: "parakeet-tdt-0.6b-v2",
        worker: "parakeet",
        size: "~0.7 GB on CPU · ~1.3 GB on GPU",
    },
    "parakeet-v3": {
        label: "Parakeet TDT 0.6B v3 · 25 languages",
        short: "Parakeet v3",
        model: "parakeet-tdt-0.6b-v3",
        worker: "parakeet",
        size: "~0.7 GB on CPU · ~1.3 GB on GPU",
    },
    "moonshine-tiny": { label: "Moonshine tiny · fastest", short: "Moonshine tiny", model: "onnx-community/moonshine-tiny-ONNX", size: "~110 MB" },
    "moonshine-base": { label: "Moonshine base · fast", short: "Moonshine", model: "onnx-community/moonshine-base-ONNX", size: "~250 MB" },
    "whisper-tiny.en": { label: "Whisper tiny.en", short: "Whisper tiny", model: "onnx-community/whisper-tiny.en", size: "~150 MB" },
    "whisper-base.en": { label: "Whisper base.en", short: "Whisper base", model: "onnx-community/whisper-base.en", size: "~290 MB" },
    "whisper-small.en": {
        label: "Whisper small.en · more accurate",
        short: "Whisper small",
        model: "onnx-community/whisper-small.en",
        dtype: { webgpu: { encoder_model: "fp32", decoder_model_merged: "q4" }, wasm: "q8" },
        size: "~590 MB",
    },
    "whisper-large-v3-turbo": {
        label: "Whisper large v3 turbo · best, needs a GPU",
        short: "Whisper turbo",
        model: "onnx-community/whisper-large-v3-turbo",
        dtype: { webgpu: { encoder_model: "q4", decoder_model_merged: "q4" }, wasm: { encoder_model: "q4", decoder_model_merged: "q4" } },
        size: "~760 MB",
    },
};

// Text to speech. `worker`: the Web Worker that runs it (`<worker>-worker.js`); `system`: the browser's own speech.
export const TTS = {
    kokoro: { label: "Kokoro 82M", short: "Kokoro", worker: "tts", size: "~90–330 MB" },
    phonon: { label: "Phonon 31M · streams", short: "Phonon", worker: "phonon", size: "~65 MB", streams: true },
    piper: { label: "Piper · light", short: "Piper", worker: "piper", size: "~63–121 MB per voice" },
    supertonic: { label: "Supertonic 2", short: "Supertonic 2", worker: "supertonic", size: "~263 MB" },
    "kitten-nano": { label: "Kitten TTS Nano", short: "Kitten Nano", worker: "kitten-nano", size: "~60 MB" },
    "kitten-mini": { label: "Kitten TTS Mini", short: "Kitten Mini", worker: "kitten-mini", size: "~82 MB" },
    mms: { label: "MMS English (non-commercial)", short: "MMS English", worker: "mms", size: "~39 MB WASM · ~146 MB WebGPU" },
    speecht5: { label: "SpeechT5", short: "SpeechT5", worker: "speecht5", size: "~215 MB WASM · ~680 MB WebGPU" },
    system: {
        label: "System voices (Google voices in Chrome · the computer's in the desktop app)",
        short: "System voice",
        system: true,
        size: "No download",
    },
};
export const DEVICES = { webgpu: "WebGPU", wasm: "WASM" };
export const CUTS = { comma: "At a comma after 24 characters", sentence: "At the end of a sentence" };
export const NUDGES = { 0: "Off", 8: "8 s", 15: "15 s", 30: "30 s" };
export const TOKEN_LIMITS = [150, 300, 600];
/** The talker's thinking, sent as the provider's `reasoning_effort`; "default" sends none and lets the model choose. */
export const THINKING = { none: "Off (fastest)", minimal: "Minimal", low: "Low", medium: "Medium", default: "Model's default" };
export const ROUTING = {
    code: "The code decides",
    model: "The talker picks",
};
export const HISTORY_LIMITS = [20, 40];

// Kokoro 1.2.1's tts.voices list. A person can pick a voice without loading the model first.
export const VOICES = [
    "af_heart", "af_alloy", "af_aoede", "af_bella", "af_jessica", "af_kore", "af_nicole", "af_nova",
    "af_river", "af_sarah", "af_sky", "am_adam", "am_echo", "am_eric", "am_fenrir", "am_liam",
    "am_michael", "am_onyx", "am_puck", "am_santa", "bf_alice", "bf_emma", "bf_isabella", "bf_lily",
    "bm_daniel", "bm_fable", "bm_george", "bm_lewis",
];

export const RANGES = {
    threshold: [0.3, 0.9, 0.05],
    startFrames: [2, 16, 1],
    stopFrames: [2, 25, 1],
    turnProbability: [0.3, 0.9, 0.05],
    fallbackMs: [1000, 6000, 250],
    silenceMs: [200, 2000, 100],
    speed: [0.8, 1.4, 0.05],
};

/** The setting that holds the voice of each engine, and the voice it names now. */
export const VOICE_KEY = {
    kokoro: "voice", phonon: "phononVoice", piper: "piperVoice", system: "systemVoice",
    supertonic: "supertonicVoice", "kitten-nano": "kittenNanoVoice", "kitten-mini": "kittenMiniVoice",
    mms: "mmsVoice", speecht5: "speechT5Voice",
};

const CHOICES = {
    sttModel: Object.keys(STT),
    sttDevice: Object.keys(DEVICES),
    ttsDevice: Object.keys(DEVICES),
    ttsEngine: Object.keys(TTS),
    voice: VOICES,
    ...Object.fromEntries(Object.entries(TTS_ENGINES).map(([engine, { voices }]) => [
        VOICE_KEY[engine], voices.map(([id]) => id),
    ])),
    firstCut: Object.keys(CUTS),
    nudge: Object.keys(NUDGES).map(Number),
    maxTokens: TOKEN_LIMITS,
    historyTurns: HISTORY_LIMITS,
    talkerThinking: Object.keys(THINKING),
    routing: Object.keys(ROUTING),
};

export function mergePrefs(saved) {
    const settings = { ...DEFAULTS };
    for (const key of Object.keys(settings)) {
        const value = saved?.[key];
        if (Object.hasOwn(RANGES, key)) {
            const [min, max, step] = RANGES[key];
            if (typeof value === "number" && value >= min && value <= max) {
                settings[key] = Number((min + Math.round((value - min) / step) * step).toFixed(2));
            }
        } else if (Object.hasOwn(CHOICES, key)) {
            if (CHOICES[key].includes(value)) settings[key] = value;
        } else if (typeof value === "boolean" || typeof value === "string") {
            if (typeof value === typeof DEFAULTS[key] && (typeof value !== "string" || value.trim() || DEFAULTS[key] === "")) {
                settings[key] = value;
            }
        }
    }
    return settings;
}

export const voiceLabel = (id) => id[3].toUpperCase() + id.slice(4);

export const voiceFor = (settings) => settings[VOICE_KEY[settings.ttsEngine]];
export const talkerLabel = (id) => id === DEFAULTS.talkerModel ? "Haiku 5.5" : id;
export const resolveTalker = (id, models) => models.includes(id) ? id : (models[0] ?? id);
export const menuHint = ({ settings }) => `This browser · ${STT[settings.sttModel].short} · ${TTS[settings.ttsEngine].short}`;

export function engineChip(settings, models, actual = {}) {
    // The device shows only for the parts that run a model in the page.
    const usesDevice = (part) => part === "stt" ? !STT[settings.sttModel].dictation : !TTS[settings.ttsEngine].system;
    const devices = [...new Set(["stt", "tts"].filter(usesDevice)
        .map((part) => DEVICES[actual[part] ?? settings[`${part}Device`]]))];
    return [
        "This browser", devices.join(" + "), STT[settings.sttModel].short, TTS[settings.ttsEngine].short,
        talkerLabel(resolveTalker(settings.talkerModel, models)),
    ].filter(Boolean).join(" · ");
}

export function createPrefs({ get, put, models, onError } = {}) {
    let data = { settings: DEFAULTS, models: [], sample: null, prefsError: "", modelsError: "" };
    const listeners = new Set();
    let read, modelRead, saveTimer, queued;
    let revision = 0;
    let dirty = false;
    let writer = Promise.resolve();

    function publish(patch) {
        data = { ...data, ...patch };
        for (const listener of listeners) listener(data);
    }

    // A refresh (also done at Start) must not replace edits made during the read or a pending save.
    function refresh() {
        if (!get || dirty) return Promise.resolve();
        if (read) return read;
        const started = revision;
        read = Promise.resolve().then(get).then((saved) => {
            if (started === revision) publish({ settings: mergePrefs(saved), prefsError: "" });
        }, (error) => {
            if (started === revision) publish({ prefsError: `Cannot read settings: ${error.message}` });
        }).finally(() => { read = null; });
        return read;
    }

    function loadModels() {
        if (!models || data.models.length) return Promise.resolve();
        if (modelRead) return modelRead;
        modelRead = Promise.resolve().then(models).then((items) => {
            const list = Array.isArray(items) ? [...new Set(items.filter((id) => typeof id === "string" && id.trim()))] : [];
            publish({ models: list, modelsError: list.length ? "" : "No talker models are available." });
        }, (error) => {
            publish({ modelsError: `Cannot read talker models: ${error.message}` });
        }).finally(() => { modelRead = null; });
        return modelRead;
    }

    function save(settings) {
        const edited = ++revision;
        publish({ settings });
        if (!put) return;
        dirty = true;
        queued = { settings, edited };
        clearTimeout(saveTimer);
        saveTimer = setTimeout(flush, 160);
    }

    function flush() {
        clearTimeout(saveTimer);
        if (!queued) return writer;
        const { settings, edited } = queued;
        queued = null;
        // Write in order so an older PUT cannot replace a newer edit. Coalesce slider moves.
        writer = writer.then(async () => {
            if (edited !== revision) return;
            try {
                await put(settings);
                if (edited === revision) {
                    dirty = false;
                    if (data.prefsError) publish({ prefsError: "" });
                }
            } catch (error) {
                if (edited === revision) {
                    const prefsError = `Cannot save settings: ${error.message}`;
                    publish({ prefsError });
                    onError?.(prefsError);
                }
            }
        });
        return writer;
    }

    return {
        get: () => data,
        subscribe(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        refresh,
        loadModels,
        flush,
        set: (patch) => save(mergePrefs({ ...data.settings, ...patch })),
        reset: () => save({ ...DEFAULTS }),
        setSample: (sample) => publish({ sample }),
    };
}
