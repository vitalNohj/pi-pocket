// src/tts-engines.js
var namedVoices = (names) => names.map((name) => [name, name]);
var kittenVoices = namedVoices(["Bella", "Jasper", "Luna", "Bruno", "Rosie", "Hugo", "Kiki", "Leo"]);
var englishVoice = [["default", "Default (English)"]];
var kokoroVoices = [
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
].map((id) => [id, id[3].toUpperCase() + id.slice(4)]);
var qwenVoices = [
  ["ryan", "Ryan (English, male)"],
  ["aiden", "Aiden (English, male)"],
  ["vivian", "Vivian (Chinese, female)"],
  ["serena", "Serena (Chinese, female)"],
  ["uncle_fu", "Uncle Fu (Chinese, male)"],
  ["dylan", "Dylan (Beijing, male)"],
  ["eric", "Eric (Sichuan, male)"],
  ["ono_anna", "Ono Anna (Japanese, female)"],
  ["sohee", "Sohee (Korean, female)"]
];
var TTS_ENGINES = {
  supertonic: {
    voices: namedVoices(["F1", "F2", "F3", "F4", "F5", "M1", "M2", "M3", "M4", "M5"]),
    defaultVoice: "F1"
  },
  "kitten-nano": { voices: kittenVoices, defaultVoice: "Bella" },
  "kitten-mini": { voices: kittenVoices, defaultVoice: "Bella" },
  "kitten-micro": { voices: kittenVoices, defaultVoice: "Bella" },
  "supertonic-1": {
    voices: namedVoices(["F1", "F2", "F3", "F4", "F5", "M1", "M2", "M3", "M4", "M5"]),
    defaultVoice: "F1"
  },
  mms: { voices: englishVoice, defaultVoice: "default" },
  speecht5: { voices: englishVoice, defaultVoice: "default" },
  // The same Kokoro voices; these engines only fix the precision.
  "kokoro-fp32": { voices: kokoroVoices, defaultVoice: "af_heart" },
  "kokoro-fp16": { voices: kokoroVoices, defaultVoice: "af_heart" },
  "supertonic-3": {
    voices: namedVoices(["F1", "F2", "F3", "F4", "F5", "M1", "M2", "M3", "M4", "M5"]),
    defaultVoice: "F1"
  },
  // Chatterbox clones a voice from a short recording. "default" is the model's own reference recording.
  chatterbox: { voices: [["default", "Default (reference voice)"]], defaultVoice: "default" },
  "chatterbox-turbo": { voices: [["default", "Default (reference voice)"]], defaultVoice: "default" },
  // OuteTTS 0.2's built-in English speakers (outetts 0.2.0).
  outetts: {
    voices: [
      ["female_1", "Female 1"],
      ["female_2", "Female 2"],
      ["male_1", "Male 1"],
      ["male_2", "Male 2"],
      ["male_3", "Male 3"],
      ["male_4", "Male 4"]
    ],
    defaultVoice: "female_1"
  },
  // Orpheus 3B 0.1 (fine-tuned)'s eight English voices, in the model card's order of quality.
  orpheus: {
    voices: ["tara", "leah", "jess", "leo", "dan", "mia", "zac", "zoe"].map((id) => [id, id[0].toUpperCase() + id.slice(1)]),
    defaultVoice: "tara"
  },
  // Kyutai Pocket TTS: the English stock voice that pocket-tts-fast ships as an embedding.
  "pocket-tts": { voices: [["alba", "Alba"]], defaultVoice: "alba" },
  // MOSS-TTS-Nano's built-in voices (prompt audio codes in the WebGPU build's moss.json).
  "moss-tts-nano": {
    voices: [
      ["Ava", "Ava (English, female)"],
      ["Bella", "Bella (English, female)"],
      ["Adam", "Adam (English, male)"],
      ["Nathan", "Nathan (English, male)"],
      ["Junhao", "Junhao (Chinese, male)"],
      ["Zhiming", "Zhiming (Chinese, male)"],
      ["Weiguo", "Weiguo (Chinese, male)"],
      ["Xiaoyu", "Xiaoyu (Chinese, female)"],
      ["Yuewen", "Yuewen (Chinese, female)"],
      ["Lingyu", "Lingyu (Chinese, female)"]
    ],
    defaultVoice: "Ava"
  },
  "qwen3-tts-1.7b": { voices: qwenVoices, defaultVoice: "ryan" },
  "qwen3-tts-0.6b": { voices: qwenVoices, defaultVoice: "ryan" },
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
      ["en_GB-alba-medium", "Alba (UK)"],
      // The larger "high" voices (114–137 MB each).
      ["en_US-lessac-high", "Lessac (US, high)"],
      ["en_US-libritts-high", "LibriTTS (US, high)"],
      ["en_US-ljspeech-high", "LJSpeech (US, high)"],
      ["en_GB-cori-high", "Cori (UK, high)"]
    ],
    defaultVoice: "en_US-hfc_female-medium",
    download: "~63\u2013137 MB per voice"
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
  kokoroFp32Voice: TTS_ENGINES["kokoro-fp32"].defaultVoice,
  kokoroFp16Voice: TTS_ENGINES["kokoro-fp16"].defaultVoice,
  supertonic3Voice: TTS_ENGINES["supertonic-3"].defaultVoice,
  chatterboxVoice: TTS_ENGINES.chatterbox.defaultVoice,
  chatterboxTurboVoice: TTS_ENGINES["chatterbox-turbo"].defaultVoice,
  outeTtsVoice: TTS_ENGINES.outetts.defaultVoice,
  orpheusVoice: TTS_ENGINES.orpheus.defaultVoice,
  pocketTtsVoice: TTS_ENGINES["pocket-tts"].defaultVoice,
  mossTtsVoice: TTS_ENGINES["moss-tts-nano"].defaultVoice,
  qwen3Tts17Voice: TTS_ENGINES["qwen3-tts-1.7b"].defaultVoice,
  qwen3Tts06Voice: TTS_ENGINES["qwen3-tts-0.6b"].defaultVoice,
  kittenMicroVoice: TTS_ENGINES["kitten-micro"].defaultVoice,
  supertonic1Voice: TTS_ENGINES["supertonic-1"].defaultVoice,
  speed: 1,
  firstCut: "comma",
  talkerModel: "claude-haiku-5-5",
  // "none" measured 0.8 s to the first word on Haiku 5.5 through codex-lb, against 1.8 s at its default.
  talkerThinking: "none",
  // Task handling: how the call's work is shared out. Sent to the server when a call starts; it holds for that call.
  // See TASK_SETTINGS for each one, and TASK_PRESETS.
  routing: "code",
  together: true,
  queue: false,
  sideCap: 3,
  split: false,
  mergeCheck: true,
  sideUpdates: "final",
  sideStart: "full",
  sideModel: "",
  maxTokens: 300,
  historyTurns: 20,
  bargeIn: true,
  nudge: 15,
  showTimings: false,
  saveTimings: true
});
var q4 = { encoder_model: "q4", decoder_model_merged: "q4" };
var fp32q4 = { webgpu: { encoder_model: "fp32", decoder_model_merged: "q4" }, wasm: "q8" };
var liteWhisper = { webgpu: { encoder_model: "fp32", decoder_model_merged: "q4" }, wasm: { encoder_model: "fp16", decoder_model_merged: "q4" } };
var llmQ4 = { audio_encoder: "q4", embed_tokens: "q4", decoder_model_merged: "q4" };
var STT = {
  dictation: {
    label: "Dictation (Google in Chrome \xB7 on this computer in the desktop app)",
    short: "Dictation",
    dictation: true,
    size: "No download"
  },
  "parakeet-v2": {
    label: "Parakeet TDT 0.6B v2 (English)",
    short: "Parakeet",
    model: "parakeet-tdt-0.6b-v2",
    worker: "parakeet",
    size: "0.66 GB on CPU \xB7 1.25 GB on GPU"
  },
  "parakeet-v3": {
    label: "Parakeet TDT 0.6B v3 (25 languages)",
    short: "Parakeet v3",
    model: "parakeet-tdt-0.6b-v3",
    worker: "parakeet",
    size: "0.67 GB on CPU \xB7 1.26 GB on GPU"
  },
  "parakeet-ctc-0.6b": {
    label: "Parakeet CTC 0.6B (English)",
    short: "Parakeet CTC",
    model: "onnx-community/parakeet-ctc-0.6b-ONNX",
    dtype: { webgpu: "fp32", wasm: "q8" },
    size: "612 MB on CPU \xB7 2.44 GB on GPU"
  },
  "moonshine-tiny": { label: "Moonshine tiny (English)", short: "Moonshine tiny", model: "onnx-community/moonshine-tiny-ONNX", size: "28 MB on CPU \xB7 109 MB on GPU" },
  "moonshine-base": { label: "Moonshine base (English)", short: "Moonshine", model: "onnx-community/moonshine-base-ONNX", size: "63 MB on CPU \xB7 247 MB on GPU" },
  "moonshine-streaming-small": {
    label: "Moonshine v2 streaming small (English)",
    short: "Moonshine v2 small",
    model: "Workmind/moonshine-streaming-small-ONNX",
    dtype: { webgpu: q4, wasm: "q8" },
    size: "166 MB on CPU \xB7 181 MB on GPU"
  },
  // Moonshine v2 streaming, five-graph exports (int8 on the CPU, fp32 on the GPU), run by their own worker.
  "moonshine-streaming-tiny-5g": {
    label: "Moonshine v2 streaming tiny (English)",
    short: "Moonshine v2 tiny",
    model: "Masterx/moonshine-streaming-tiny-ONNX",
    worker: "moonshine-streaming",
    size: "76 MB on CPU \xB7 135 MB on GPU"
  },
  "moonshine-streaming-small-5g": {
    label: "Moonshine v2 streaming small, five-graph build (English)",
    short: "Moonshine v2 small (5g)",
    model: "Masterx/moonshine-streaming-small-ONNX",
    worker: "moonshine-streaming",
    size: "207 MB on CPU \xB7 495 MB on GPU"
  },
  "moonshine-streaming-medium": {
    label: "Moonshine v2 streaming medium (English)",
    short: "Moonshine v2 medium",
    model: "Masterx/moonshine-streaming-medium-ONNX",
    worker: "moonshine-streaming",
    size: "357 MB on CPU \xB7 982 MB on GPU"
  },
  "whisper-tiny.en": { label: "Whisper tiny.en", short: "Whisper tiny", model: "onnx-community/whisper-tiny.en", size: "41 MB on CPU \xB7 152 MB on GPU" },
  "whisper-base.en": { label: "Whisper base.en", short: "Whisper base", model: "onnx-community/whisper-base.en", size: "77 MB on CPU \xB7 291 MB on GPU" },
  "whisper-small.en": { label: "Whisper small.en", short: "Whisper small", model: "onnx-community/whisper-small.en", dtype: fp32q4, size: "249 MB on CPU \xB7 586 MB on GPU" },
  "whisper-small": {
    label: "Whisper small (multilingual)",
    short: "Whisper small (multi)",
    model: "onnx-community/whisper-small",
    dtype: fp32q4,
    size: "249 MB on CPU \xB7 586 MB on GPU"
  },
  "distil-small.en": { label: "Distil-Whisper distil-small.en", short: "Distil small.en", model: "onnx-community/distil-small.en", dtype: fp32q4, size: "172 MB on CPU \xB7 538 MB on GPU" },
  "distil-medium.en": {
    label: "Distil-Whisper distil-medium.en",
    short: "Distil medium.en",
    model: "distil-whisper/distil-medium.en",
    // This repo has only fp32 and q8.
    dtype: { webgpu: "fp32", wasm: "q8" },
    size: "402 MB on CPU \xB7 1.58 GB on GPU"
  },
  "whisper-medium.en": {
    label: "Whisper medium.en",
    short: "Whisper medium.en",
    // The Xenova/whisper-medium.en encoder fails on WASM (q8 and q4). This build of the same model works.
    model: "onnx-community/whisper-medium.en_timestamped",
    dtype: fp32q4,
    size: "986 MB on CPU \xB7 1.70 GB on GPU"
  },
  "whisper-medium": {
    label: "Whisper medium (multilingual)",
    short: "Whisper medium",
    model: "onnx-community/whisper-medium-ONNX",
    dtype: fp32q4,
    size: "986 MB on CPU \xB7 1.70 GB on GPU"
  },
  "distil-large-v3": {
    label: "Distil-Whisper distil-large-v3",
    short: "Distil large-v3",
    model: "distil-whisper/distil-large-v3",
    // This repo has only fp32 and q8.
    dtype: { webgpu: "fp32", wasm: "q8" },
    size: "767 MB on CPU \xB7 3.03 GB on GPU"
  },
  "distil-large-v3.5": {
    label: "Distil-Whisper distil-large-v3.5",
    short: "Distil large-v3.5",
    model: "onnx-community/distil-large-v3.5-ONNX",
    dtype: { webgpu: q4, wasm: q4 },
    size: "726 MB"
  },
  "whisper-large-v3-turbo": {
    label: "Whisper large-v3-turbo",
    short: "Whisper turbo",
    model: "onnx-community/whisper-large-v3-turbo",
    dtype: { webgpu: q4, wasm: q4 },
    size: "759 MB"
  },
  "lite-whisper-large-v3-turbo-acc": {
    label: "Lite-Whisper large-v3-turbo-acc",
    short: "Lite-Whisper turbo-acc",
    model: "onnx-community/lite-whisper-large-v3-turbo-acc-ONNX",
    dtype: liteWhisper,
    size: "1.18 GB on CPU \xB7 2.02 GB on GPU"
  },
  "lite-whisper-large-v3-turbo": {
    label: "Lite-Whisper large-v3-turbo",
    short: "Lite-Whisper turbo",
    model: "onnx-community/lite-whisper-large-v3-turbo-ONNX",
    dtype: liteWhisper,
    size: "1.09 GB on CPU \xB7 1.84 GB on GPU"
  },
  "lite-whisper-large-v3-turbo-fast": {
    label: "Lite-Whisper large-v3-turbo-fast",
    short: "Lite-Whisper turbo-fast",
    model: "onnx-community/lite-whisper-large-v3-turbo-fast-ONNX",
    dtype: liteWhisper,
    size: "965 MB on CPU \xB7 1.60 GB on GPU"
  },
  "whisper-large-v2": {
    label: "Whisper large-v2",
    short: "Whisper large-v2",
    model: "onnx-community/whisper-large-v2-ONNX",
    dtype: { webgpu: q4, wasm: q4 },
    size: "1.22 GB"
  },
  "whisper-large-v3": {
    label: "Whisper large-v3",
    short: "Whisper large-v3",
    model: "onnx-community/whisper-large-v3-ONNX",
    dtype: { webgpu: q4, wasm: q4 },
    size: "1.22 GB"
  },
  "lite-whisper-large-v3-acc": {
    label: "Lite-Whisper large-v3-acc (GPU only)",
    short: "Lite-Whisper v3-acc",
    model: "onnx-community/lite-whisper-large-v3-acc-ONNX",
    dtype: liteWhisper,
    size: "1.66 GB on CPU \xB7 2.52 GB on GPU"
  },
  "lite-whisper-large-v3": {
    label: "Lite-Whisper large-v3 (GPU only)",
    short: "Lite-Whisper v3",
    model: "onnx-community/lite-whisper-large-v3-ONNX",
    dtype: liteWhisper,
    size: "1.56 GB on CPU \xB7 2.31 GB on GPU"
  },
  "lite-whisper-large-v3-fast": {
    label: "Lite-Whisper large-v3-fast",
    short: "Lite-Whisper v3-fast",
    model: "onnx-community/lite-whisper-large-v3-fast-ONNX",
    dtype: liteWhisper,
    size: "1.42 GB on CPU \xB7 2.04 GB on GPU"
  },
  "wav2vec2-base-960h": {
    label: "wav2vec 2.0 base 960h (English, no punctuation)",
    short: "wav2vec2 base",
    model: "onnx-community/wav2vec2-base-960h-ONNX",
    size: "95 MB on CPU \xB7 378 MB on GPU"
  },
  "wav2vec2-large-xlsr-english": {
    label: "wav2vec 2.0 large XLSR-53 English (no punctuation)",
    short: "wav2vec2 large",
    model: "onnx-community/wav2vec2-large-xlsr-english-ONNX",
    size: "317 MB on CPU \xB7 1.26 GB on GPU"
  },
  "hubert-large-ls960-ft": {
    label: "HuBERT large LS960 (English, no punctuation)",
    short: "HuBERT large",
    model: "Xenova/hubert-large-ls960-ft",
    size: "319 MB on CPU \xB7 1.26 GB on GPU"
  },
  "wav2vec2-bert-cv16-en": {
    label: "Wav2Vec2-BERT CV16 English (no punctuation)",
    short: "Wav2Vec2-BERT",
    model: "Xenova/wav2vec2-bert-CV16-en",
    size: "611 MB on CPU \xB7 2.42 GB on GPU"
  },
  "phonon-2": {
    label: "Phonon-2 (Parakeet TDT 0.6B v3, five-value quantization, English)",
    short: "Phonon-2",
    model: "FermionResearch/Phonon-2",
    worker: "phonon2",
    size: "164 MB"
  },
  // Fine-tunes and other languages (Transformers.js). `language`: the Whisper language token, where the model's
  // generation_config.json does not name it, as a Whisper language code.
  "whisper-tiny": {
    label: "Whisper tiny (multilingual)",
    short: "Whisper tiny (multi)",
    model: "onnx-community/whisper-tiny",
    size: "41 MB on CPU \xB7 151 MB on GPU"
  },
  "whisper-base": {
    label: "Whisper base (multilingual)",
    short: "Whisper base (multi)",
    model: "onnx-community/whisper-base",
    size: "77 MB on CPU \xB7 291 MB on GPU"
  },
  "whisper-large-v1": {
    label: "Whisper large (v1, GPU only)",
    short: "Whisper large v1",
    model: "Xenova/whisper-large",
    // Only fp32 and q8 exist; the q8 encoder fails on WASM (as Xenova/whisper-medium.en does).
    dtype: { webgpu: "fp32", wasm: "q8" },
    size: "6.18 GB"
  },
  "unispeech-sat-base-100h": {
    label: "UniSpeech-SAT base 100h LibriSpeech (English, no punctuation)",
    short: "UniSpeech-SAT",
    model: "Xenova/unispeech-sat-base-100h-libri-ft",
    size: "95 MB on CPU \xB7 378 MB on GPU"
  },
  "mms-1b-all": {
    label: "MMS 1B all (English adapter, no punctuation)",
    short: "MMS 1B",
    model: "onnx-community/mms-1b-all-ONNX",
    size: "970 MB on CPU \xB7 3.86 GB on GPU"
  },
  "moonshine-tiny-ar": {
    label: "Moonshine tiny Arabic",
    short: "Moonshine tiny ar",
    model: "onnx-community/moonshine-tiny-ar-ONNX",
    worker: "stt4",
    size: "28 MB on CPU \xB7 109 MB on GPU"
  },
  "moonshine-tiny-fr": {
    label: "Moonshine tiny French",
    short: "Moonshine tiny fr",
    model: "onnx-community/moonshine-tiny-fr-ONNX",
    size: "28 MB on CPU \xB7 109 MB on GPU"
  },
  "moonshine-tiny-ko": {
    label: "Moonshine tiny Korean",
    short: "Moonshine tiny ko",
    model: "onnx-community/moonshine-tiny-ko-ONNX",
    worker: "stt4",
    size: "28 MB on CPU \xB7 109 MB on GPU"
  },
  "moonshine-base-ja": {
    label: "Moonshine base Japanese",
    short: "Moonshine base ja",
    model: "onnx-community/moonshine-base-ja-ONNX",
    worker: "stt4",
    size: "63 MB on CPU \xB7 247 MB on GPU"
  },
  "moonshine-base-ko": {
    label: "Moonshine base Korean",
    short: "Moonshine base ko",
    model: "onnx-community/moonshine-base-ko-ONNX",
    worker: "stt4",
    size: "63 MB on CPU \xB7 247 MB on GPU"
  },
  "moonshine-base-zh": {
    label: "Moonshine base Mandarin Chinese",
    short: "Moonshine base zh",
    model: "onnx-community/moonshine-base-zh-ONNX",
    worker: "stt4",
    size: "63 MB on CPU \xB7 247 MB on GPU"
  },
  "nb-whisper-base": {
    label: "NB-Whisper base (Norwegian)",
    short: "NB-Whisper base",
    model: "onnx-community/nb-whisper-base-ONNX",
    dtype: { webgpu: "fp32", wasm: "q4" },
    size: "142 MB on CPU \xB7 291 MB on GPU"
  },
  "nb-whisper-small": {
    label: "NB-Whisper small (Norwegian)",
    short: "NB-Whisper small",
    model: "onnx-community/nb-whisper-small-ONNX",
    dtype: { webgpu: { encoder_model: "fp32", decoder_model_merged: "q4" }, wasm: "q4" },
    size: "299 MB on CPU \xB7 586 MB on GPU"
  },
  "whisper-small-cv11-german": {
    label: "Whisper small CV11 German",
    short: "Whisper small de",
    model: "onnx-community/whisper-small-cv11-german-ONNX",
    dtype: { webgpu: { encoder_model: "fp32", decoder_model_merged: "q4" }, wasm: "q4" },
    language: "de",
    size: "324 MB on CPU \xB7 610 MB on GPU"
  },
  "whisper-tiny-fa": {
    label: "Whisper tiny Persian",
    short: "Whisper tiny fa",
    model: "onnx-community/whisper-tiny-fa-ONNX",
    dtype: { webgpu: "fp32", wasm: "q4" },
    size: "108 MB on CPU \xB7 231 MB on GPU"
  },
  "whisper-small-fa": {
    label: "Whisper small Persian",
    short: "Whisper small fa",
    model: "onnx-community/whisper-small-fa-ONNX",
    dtype: { webgpu: { encoder_model: "fp32", decoder_model_merged: "q4" }, wasm: "q4" },
    size: "324 MB on CPU \xB7 610 MB on GPU"
  },
  "whisper-large-fa-v1": {
    label: "Whisper large Persian v1",
    short: "Whisper large fa",
    model: "onnx-community/whisper-large-fa-v1-ONNX",
    dtype: { webgpu: q4, wasm: q4 },
    size: "800 MB"
  },
  "whisper-tiny-sundanese": {
    label: "Whisper tiny Sundanese",
    short: "Whisper tiny su",
    model: "onnx-community/whisper-tiny-sundanese-ONNX",
    dtype: { webgpu: "fp32", wasm: "q4" },
    size: "108 MB on CPU \xB7 231 MB on GPU"
  },
  "whisper-kannada-base": {
    label: "Whisper base Kannada",
    short: "Whisper base kn",
    model: "onnx-community/whisper-kannada-base-ONNX",
    dtype: { webgpu: "fp32", wasm: "q4" },
    language: "kn",
    size: "159 MB on CPU \xB7 397 MB on GPU"
  },
  "whisper-large-v3-turbo-russian": {
    label: "Whisper large-v3-turbo Russian",
    short: "Whisper turbo ru",
    model: "onnx-community/whisper-large-v3-turbo-russian-ONNX",
    dtype: { webgpu: q4, wasm: q4 },
    language: "ru",
    size: "800 MB"
  },
  "whisper-hindi2hinglish-apex": {
    label: "Whisper Hindi2Hinglish Apex (Hindi to Hinglish)",
    short: "Hindi2Hinglish",
    model: "onnx-community/Whisper-Hindi2Hinglish-Apex-ONNX",
    dtype: { webgpu: q4, wasm: q4 },
    language: "hi",
    size: "800 MB"
  },
  "wav2vec2-large-xlsr-53-russian": {
    label: "wav2vec 2.0 large XLSR-53 Russian (no punctuation)",
    short: "wav2vec2 ru",
    model: "onnx-community/wav2vec2-large-xlsr-53-russian-ONNX",
    size: "317 MB on CPU \xB7 1.26 GB on GPU"
  },
  "wav2vec2-base-10k-voxpopuli-pl": {
    label: "wav2vec 2.0 base 10k VoxPopuli Polish (no punctuation)",
    short: "wav2vec2 pl",
    model: "onnx-community/wav2vec2-base-10k-voxpopuli-ft-pl-ONNX",
    size: "95 MB on CPU \xB7 378 MB on GPU"
  },
  "granite-speech-5.0-2b": {
    label: "Granite Speech 5.0 2B (GPU only)",
    short: "Granite 5.0",
    model: "ibm-granite/granite-speech-5.0-2b-ONNX",
    worker: "stt4",
    dtype: { webgpu: { audio_encoder: "q4", embed_tokens: "q4f16", decoder_model_merged: "q4f16" }, wasm: { audio_encoder: "q4", embed_tokens: "q4f16", decoder_model_merged: "q4f16" } },
    size: "1.73 GB"
  },
  "vibevoice-asr-bitnet": {
    label: "VibeVoice-ASR 7B, BitNet port (GPU only)",
    short: "VibeVoice-ASR",
    model: "multimodalart/VibeVoice-ASR-BitNet-ONNX",
    worker: "stt4",
    dtype: {
      webgpu: { audio_encoder: "q4f16", embed_tokens: "q4f16", decoder_model_merged: "q4f16" },
      // On WASM it loads, but a turn runs out of WASM memory (std::bad_alloc).
      wasm: { audio_encoder: "q4", embed_tokens: "q4", decoder_model_merged: "q4" }
    },
    size: "1.90 GB"
  },
  // asrjs (@asrjs/speech-recognition): `model` is the asrjs model id; `dtype` gives the encoder and decoder files.
  "parakeet-realtime-eou-120m": {
    label: "Parakeet Realtime EOU 120M v1 (English, end-of-utterance)",
    short: "Parakeet EOU",
    model: "parakeet-realtime-eou-120m-v1",
    worker: "asrjs",
    // The int8 encoder repeats words ("can you can you"); fp16 does not.
    dtype: { webgpu: { encoder: "fp16", decoder: "int8" }, wasm: { encoder: "fp16", decoder: "int8" } },
    size: "235 MB"
  },
  "canary-180m-flash": {
    label: "Canary 180M Flash (English, German, French, Spanish)",
    short: "Canary 180M",
    model: "nvidia/canary-180m-flash",
    worker: "asrjs",
    dtype: { webgpu: { encoder: "fp16", decoder: "fp16" }, wasm: { encoder: "int8", decoder: "int8" } },
    size: "212 MB on CPU \xB7 389 MB on GPU"
  },
  medasr: {
    label: "Google MedASR 105M (medical English, no punctuation)",
    short: "MedASR",
    model: "google/medasr",
    worker: "asrjs",
    size: "424 MB"
  },
  "qwen3-asr-0.6b": {
    label: "Qwen3-ASR 0.6B (52 languages)",
    short: "Qwen3-ASR",
    model: "Qwen/Qwen3-ASR-0.6B-hf",
    worker: "asrjs",
    size: "2.27 GB"
  },
  "nemotron-3.5-asr-streaming": {
    label: "Nemotron 3.5 ASR Streaming 0.6B INT4 (48 languages)",
    short: "Nemotron 3.5",
    // The onnx-community INT4 build: asrjs's own repo has no tokenizer.json.
    model: "nemotron-3.5-asr-streaming-0.6b@onnx-community/nemotron-3.5-asr-streaming-0.6b-onnx-int4",
    worker: "asrjs",
    size: "790 MB"
  },
  "granite-4.0-1b-speech": {
    label: "Granite Speech 4.0 1B (GPU only)",
    short: "Granite 4.0",
    model: "onnx-community/granite-4.0-1b-speech-ONNX",
    worker: "stt4",
    dtype: { webgpu: llmQ4, wasm: llmQ4 },
    size: "1.84 GB"
  },
  "granite-speech-4.1-2b": {
    label: "Granite Speech 4.1 2B (GPU only)",
    short: "Granite 4.1",
    model: "onnx-community/granite-speech-4.1-2b-ONNX",
    worker: "stt4",
    dtype: { webgpu: llmQ4, wasm: llmQ4 },
    size: "1.84 GB"
  },
  "cohere-transcribe": {
    label: "Cohere Transcribe 03-2026 (2B)",
    short: "Cohere Transcribe",
    model: "onnx-community/cohere-transcribe-03-2026-ONNX",
    worker: "stt4",
    // On WASM the q4 decoder needs GatherBlockQuantized, which WASM does not have. The fp16 decoder works.
    dtype: { webgpu: q4, wasm: { encoder_model: "q4", decoder_model_merged: "fp16" } },
    size: "2.35 GB on CPU \xB7 2.13 GB on GPU"
  },
  "voxtral-mini-3b": {
    label: "Voxtral Mini 3B 2507 (GPU only)",
    short: "Voxtral 3B",
    model: "onnx-community/Voxtral-Mini-3B-2507-ONNX",
    worker: "stt4",
    dtype: { webgpu: llmQ4, wasm: llmQ4 },
    size: "3.02 GB"
  },
  "voxtral-mini-4b-realtime": {
    label: "Voxtral Mini 4B Realtime 2602 (GPU only)",
    short: "Voxtral Realtime",
    model: "onnx-community/Voxtral-Mini-4B-Realtime-2602-ONNX",
    worker: "stt4",
    dtype: { webgpu: llmQ4, wasm: llmQ4 },
    size: "3.19 GB"
  }
};
var TTS = {
  kokoro: { label: "Kokoro 82M", short: "Kokoro", worker: "tts", size: "~90\u2013330 MB", firstAudioMs: 516 },
  phonon: { label: "Phonon 31M \xB7 streams", short: "Phonon", worker: "phonon", size: "~65 MB", streams: true, firstAudioMs: 5 },
  piper: { label: "Piper \xB7 light (CPU only)", short: "Piper", worker: "piper", size: "~63\u2013121 MB per voice", cpuOnly: true },
  supertonic: { label: "Supertonic 2", short: "Supertonic 2", worker: "supertonic", size: "~263 MB", firstAudioMs: 1913 },
  "kitten-nano": { label: "Kitten TTS Nano", short: "Kitten Nano", worker: "kitten-nano", size: "~60 MB", firstAudioMs: 2744 },
  // CPU only: on an RTX 3080 Ti (WebGPU) these made audio of NaN samples, which plays as silence.
  "kitten-mini": { label: "Kitten TTS Mini (CPU only)", short: "Kitten Mini", worker: "kitten-mini", size: "~82 MB", cpuOnly: true },
  "kitten-micro": { label: "Kitten TTS Micro 0.8 (40M, CPU only)", short: "Kitten Micro", worker: "kitten-micro", size: "~45 MB", cpuOnly: true },
  "supertonic-1": { label: "Supertonic 1 (66M, English)", short: "Supertonic 1", worker: "supertonic1", size: "~263 MB", firstAudioMs: 423 },
  mms: { label: "MMS English (non-commercial)", short: "MMS English", worker: "mms", size: "~39 MB WASM \xB7 ~146 MB WebGPU", firstAudioMs: 1808 },
  // CPU only: on WebGPU its MatMul fails ("Can't use matmul on the given tensors").
  speecht5: { label: "SpeechT5 (CPU only)", short: "SpeechT5", worker: "speecht5", size: "~215 MB", cpuOnly: true },
  "kokoro-fp32": { label: "Kokoro 82M v1.0 fp32", short: "Kokoro fp32", worker: "kokoro-fp32", size: "326 MB", firstAudioMs: 1019 },
  // CPU only: on WebGPU fp16 Kokoro made NaN samples (silence). On a GPU, Kokoro and Kokoro fp32 work.
  "kokoro-fp16": { label: "Kokoro 82M v1.0 fp16 (CPU only)", short: "Kokoro fp16", worker: "kokoro-fp16", size: "163 MB", cpuOnly: true },
  "supertonic-3": { label: "Supertonic 3 (31 languages)", short: "Supertonic 3", worker: "supertonic3", size: "~207 MB WASM \xB7 ~200 MB WebGPU", firstAudioMs: 2752 },
  "pocket-tts": { label: "Kyutai Pocket TTS 100M (CPU only)", short: "Pocket TTS", worker: "pocket-tts", size: "~400 MB", cpuOnly: true },
  "chatterbox-turbo": { label: "Chatterbox Turbo 350M", short: "Chatterbox Turbo", worker: "chatterbox-turbo", size: "~540 MB WebGPU \xB7 ~850 MB WASM", firstAudioMs: 3577 },
  chatterbox: { label: "Chatterbox 0.5B", short: "Chatterbox", worker: "chatterbox", size: "~1.5 GB WASM \xB7 ~2.2 GB WebGPU", firstAudioMs: 21952 },
  outetts: { label: "OuteTTS 0.2 500M (non-commercial)", short: "OuteTTS", worker: "outetts", size: "~1.1 GB WASM \xB7 ~1.3 GB WebGPU", firstAudioMs: 7182 },
  orpheus: { label: "Orpheus 3B 0.1 (Llama 3.2 licence, WebGPU only)", short: "Orpheus 3B", worker: "orpheus", size: "~2.2 GB", gpuOnly: true, firstAudioMs: 6171 },
  "moss-tts-nano": { label: "MOSS-TTS-Nano 100M \xB7 streams", short: "MOSS-TTS-Nano", worker: "moss-tts", size: "~550 MB WASM \xB7 ~180 MB WebGPU", streams: true, firstAudioMs: 1151 },
  "qwen3-tts-1.7b": { label: "Qwen3-TTS 1.7B CustomVoice q4 (9 voices, WebGPU only)", short: "Qwen3-TTS 1.7B", worker: "qwen3-tts-1b7", size: "~1.45 GB", gpuOnly: true, firstAudioMs: 69561 },
  "qwen3-tts-0.6b": { label: "Qwen3-TTS 0.6B CustomVoice q4 (9 voices, WebGPU only)", short: "Qwen3-TTS 0.6B", worker: "qwen3-tts-0b6", size: "~690 MB", gpuOnly: true, firstAudioMs: 164736 },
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
  model: "The talker picks",
  ask: "The code decides, and asks you when unsure"
};
var TASK_SETTINGS = {
  routing: {
    label: "Where a task goes",
    choices: ROUTING,
    notes: {
      code: "Rules: the main session when it is idle or the task is part of its work, else a side task.",
      model: "The talker sees the main session and each side task's work, and picks. Like a dispatcher.",
      ask: "Rules, but when a request is close to open work and not clearly part of it, Pi asks you one short question first."
    }
  },
  together: {
    label: "Keep related work together",
    note: "A follow-up goes to the session already doing that work, on the same branch (Conductor's one workspace per change). Test 1: 50 of 50 follow-ups placed right."
  },
  queue: {
    label: "When all side tasks are busy",
    choices: { false: "The least busy one takes it now", true: "One shared queue: the first free one takes it" },
    notes: {
      false: "The task waits behind the side task with the least work.",
      true: "Like a work queue: no task waits behind a long one. Test 3: 41% shorter waits at the 95th percentile."
    }
  },
  sideCap: {
    label: "Side tasks at once",
    choices: { 0: "None: everything in the main session", 1: "1", 2: "2", 3: "3", 4: "4", 6: "6" },
    note: "More is not always faster: parallel agents use more tokens and can be slower on coupled work. Test 3 found 4 best with the shared queue."
  },
  split: {
    label: "Split big requests",
    note: "A request with clearly independent parts runs as parallel side tasks; then the main session joins their branches (CAID, Co-Coder). Off by default: splitting coupled work makes it slower."
  },
  mergeCheck: {
    label: "Merge and test before \u201Cready\u201D",
    note: "A side task counts as ready only when its branch merges with main and the tests pass (a merge queue). Test 2: 13 of 13."
  },
  sideUpdates: {
    label: "Updates from side tasks",
    choices: { final: "The final answer only", milestones: "Started, needs approval, stopped, and done" },
    notes: {
      final: "Quiet: you hear a side task only when it finishes.",
      milestones: "Like LiveKit's async tool updates: you also hear when one starts, waits for approval, or fails."
    }
  },
  sideStart: {
    label: "A side task starts with",
    choices: {
      full: "Full history (knows everything)",
      summary: "A summary (cheaper, knows less detail)",
      fresh: "Only the task (cheapest; its own model)",
      handoff: "A short handoff: goal, decisions, files, checks"
    },
    notes: {
      full: "A fork of the main session. Its prompt cache is shared, so it is cheap to start.",
      summary: "A fork, compacted to a summary before the task goes in.",
      fresh: "A new session with only the task. It may miss a decision made earlier.",
      handoff: "A new session with a short brief from this call (Claude Code subagents, Agentless). Cheaper than full history."
    }
  }
};
var TASK_PRESETS = {
  current: {
    label: "Default",
    note: "Rules decide, related work stays together, up to 3 side tasks, merge check on.",
    values: { routing: "code", together: true, queue: false, sideCap: 3, split: false, mergeCheck: true, sideUpdates: "final", sideStart: "full" }
  },
  research: {
    label: "Research best",
    note: "What the tests and the research point to.",
    values: { routing: "code", together: true, queue: true, sideCap: 4, split: false, mergeCheck: true, sideUpdates: "milestones", sideStart: "full" }
  },
  fastest: {
    label: "Fastest",
    note: "Starts work soonest; checks less.",
    values: { routing: "code", together: true, queue: true, sideCap: 4, split: true, mergeCheck: false, sideUpdates: "final", sideStart: "fresh" }
  },
  careful: {
    label: "One at a time",
    note: "Everything in the main session, in order. Nothing runs side by side.",
    values: { routing: "code", together: true, queue: false, sideCap: 0, split: false, mergeCheck: true, sideUpdates: "final", sideStart: "full" }
  }
};
var TASK_KEYS = Object.keys(TASK_PRESETS.current.values);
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
  speecht5: "speechT5Voice",
  "kokoro-fp32": "kokoroFp32Voice",
  "kokoro-fp16": "kokoroFp16Voice",
  "supertonic-3": "supertonic3Voice",
  chatterbox: "chatterboxVoice",
  "chatterbox-turbo": "chatterboxTurboVoice",
  outetts: "outeTtsVoice",
  orpheus: "orpheusVoice",
  "pocket-tts": "pocketTtsVoice",
  "kitten-micro": "kittenMicroVoice",
  "supertonic-1": "supertonic1Voice",
  "moss-tts-nano": "mossTtsVoice",
  "qwen3-tts-1.7b": "qwen3Tts17Voice",
  "qwen3-tts-0.6b": "qwen3Tts06Voice"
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
  routing: Object.keys(ROUTING),
  sideCap: Object.keys(TASK_SETTINGS.sideCap.choices).map(Number),
  sideUpdates: Object.keys(TASK_SETTINGS.sideUpdates.choices),
  sideStart: Object.keys(TASK_SETTINGS.sideStart.choices)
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
  "kitten-micro": "KittenML/kitten-tts-micro-0.8",
  "supertonic-1": "onnx-community/Supertonic-TTS-ONNX",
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
var plainFetch = globalThis.fetch.bind(globalThis);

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
  ["onnx-community/snac_24khz-ONNX", "orpheus"]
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
