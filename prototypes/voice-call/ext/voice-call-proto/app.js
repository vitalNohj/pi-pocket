// src/page-html.js
var tab = (id, label, path, extra = "") => `<button type="button" role="tab" class="vcp-tab" id="tab-${id}" data-tab="${id}" aria-controls="pane-${id}" aria-selected="false" tabindex="-1" title="${label}"><svg viewBox="0 0 24 24" aria-hidden="true">${path}</svg><span>${label}</span>${extra}</button>`;
var PAGE_HTML = `
<div class="vcp-top">
    <div class="vcp-tablist" role="tablist" aria-label="Call views">
        ${tab("talk", "Talk", '<path d="M5 4h4l2 5-2.5 1.5a11 11 0 005 5L15 13l5 2v4a2 2 0 01-2 2A16 16 0 013 6a2 2 0 012-2z"/>')}
        ${tab("transcript", "Transcript", '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>')}
        ${tab(
  "work",
  "Work",
  '<circle cx="6" cy="18" r="2.5"/><circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="8" r="2.5"/><path d="M6 8.5v7M18 10.5c0 4-4 5-9.5 6.5"/>',
  '<span class="vcp-count" id="workCount" hidden></span>'
)}
        ${tab("timings", "Timings", '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>')}
    </div>
    <div class="vcp-tools">
        <button type="button" class="vcp-icon" id="minimize" aria-label="Minimize to a bubble" title="Minimize to a bubble">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7"/></svg>
        </button>
        <button type="button" class="vcp-icon vcp-gear" id="settings" aria-label="Voice call settings" title="Voice call settings">
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3"/>
                <path d="M19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00-.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.8.3H9a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001.1 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8V9a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z"/>
            </svg>
        </button>
    </div>
</div>
<section class="vcp-pane vcp-talk" id="pane-talk" role="tabpanel" aria-labelledby="tab-talk">
    <button type="button" class="vcp-needs" id="needsBanner" hidden>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l10 18H2z"/><path d="M12 10v4M12 17v.5"/></svg>
        <span id="needsText"></span><span class="vcp-needs-go">See work</span>
    </button>
    <div class="vcp-hero">
        <div class="vcp-orb" id="orb" aria-hidden="true"></div>
        <div class="vcp-hero-text">
            <div class="vcp-phase" id="phase" role="status">Ready to call</div>
            <p class="vcp-engines"><span id="engineText"></span>
                <button type="button" class="vcp-link" id="engines" title="Change engines" aria-label="Change engines">Change</button></p>
        </div>
        <div class="vcp-controls">
            <button type="button" class="button primary vcp-start" id="start">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4h4l2 5-2.5 1.5a11 11 0 005 5L15 13l5 2v4a2 2 0 01-2 2A16 16 0 013 6a2 2 0 012-2z"/></svg>Start call</button>
            <button type="button" class="vcp-round" id="mute" aria-label="Mute" aria-pressed="false" title="Mute" hidden>
                <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/>
                    <path d="M5 11a7 7 0 0014 0M12 18v3"/><path class="vcp-mic-slash" d="M3 3l18 18"/>
                </svg>
            </button>
            <button type="button" class="vcp-round vcp-end" id="end" aria-label="End call" title="End call" hidden>
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 14c5-5 13-5 18 0l-2 3-4-1.5v-3a10 10 0 00-6 0v3L5 17z"/></svg>
            </button>
        </div>
        <p class="error-box" id="callError" role="alert" hidden></p>
        <section class="vcp-last" id="lastCall" aria-label="Last call" hidden>
            <header><span id="lastHead"></span><button type="button" class="vcp-link" data-go="transcript">Transcript</button></header>
            <p class="vcp-last-you" id="lastYou"></p>
            <p class="vcp-last-pi" id="lastPi"></p>
        </section>
    </div>
    <div class="vcp-captions" id="captions" role="region" aria-label="Live captions" tabindex="0">
        <p class="vcp-cap vcp-cap-you" id="capYou" hidden><span class="vcp-who">You</span><span id="capYouText"></span></p>
        <p class="vcp-cap vcp-cap-pi" id="capPi" hidden><span class="vcp-who">Pi</span><span class="vcp-said" id="capSaid"></span><span class="vcp-tosay" id="capRest"></span></p>
    </div>
</section>
<section class="vcp-pane" id="pane-transcript" role="tabpanel" aria-labelledby="tab-transcript" hidden>
    <div id="chat" class="vcp-chat" role="region" aria-label="Call transcript" tabindex="0" hidden></div>
    <p class="vcp-empty">What you and Pi say in a call shows here.</p>
</section>
<section class="vcp-pane" id="pane-work" role="tabpanel" aria-labelledby="tab-work" hidden>
    <div class="vcp-board">
        <p class="vcp-board-head" id="boardHead">Side tasks show here during a call.</p>
        <div class="vcp-lanes" id="lanes"></div>
        <section class="vcp-worklog-box" aria-labelledby="workLogTitle">
            <h3 id="workLogTitle">The session's own work</h3>
            <div class="vcp-worklog" id="workLog" role="log" aria-labelledby="workLogTitle"></div>
            <p class="vcp-empty">What the session's agent does during a call shows here.</p>
        </section>
    </div>
</section>
<section class="vcp-pane" id="pane-timings" role="tabpanel" aria-labelledby="tab-timings" hidden>
    <div class="vcp-tm">
        <div class="vcp-big"><strong id="bigMs" hidden></strong><span id="bigNote">Timings show after your first turn.</span></div>
        <ol class="vcp-fall" id="fall" aria-label="Steps of the last turn"></ol>
        <details class="vcp-diagnostics" id="diagnostics">
            <summary>Table, log, and what the talker got</summary>
            <div class="vcp-diagnostic-body">
                <table id="timings"><tr><td class="muted">Timings show after your first turn.</td></tr></table>
                <div id="summary"></div>
                <div class="vcp-diag-row">
                    <span class="muted">Speech probability: <span id="prob">0.00</span></span>
                    <button type="button" class="button vcp-quiet" id="clear">Clear history</button>
                </div>
                <details class="vcp-prompt">
                    <summary>What the talker got (last turn)</summary>
                    <pre class="vcp-prompt-head" id="promptHead">Shows after the first reply.</pre>
                    <pre class="vcp-prompt-body" id="prompt"></pre>
                </details>
                <div class="vcp-log" id="log" role="region" aria-label="Call log" tabindex="0"></div>
            </div>
        </details>
    </div>
</section>`;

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
var FRAME_MS = 32;
var SAMPLE_TEXT = "Hi, I'm here. What should we work on?";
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
var taskPreset = (s) => Object.keys(TASK_PRESETS).find((id) => TASK_KEYS.every((key) => s[key] === TASK_PRESETS[id].values[key])) ?? null;
var callConfig = (s) => ({
  routing: s.routing,
  together: s.together,
  queue: s.queue,
  cap: s.sideCap,
  split: s.split,
  mergeCheck: s.mergeCheck,
  updates: s.sideUpdates,
  start: s.sideStart,
  model: s.sideModel
});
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
var RANGES = {
  threshold: [0.3, 0.9, 0.05],
  startFrames: [2, 16, 1],
  stopFrames: [2, 25, 1],
  turnProbability: [0.3, 0.9, 0.05],
  fallbackMs: [1e3, 6e3, 250],
  silenceMs: [200, 2e3, 100],
  speed: [0.8, 1.4, 0.05]
};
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
function mergePrefs(saved) {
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
var voiceLabel = (id) => id[3].toUpperCase() + id.slice(4);
var voiceFor = (settings) => settings[VOICE_KEY[settings.ttsEngine]];
var talkerLabel = (id) => id === DEFAULTS.talkerModel ? "Haiku 5.5" : id;
var resolveTalker = (id, models) => models.includes(id) ? id : models[0] ?? id;
var menuHint = ({ settings }) => `This browser \xB7 ${STT[settings.sttModel].short} \xB7 ${TTS[settings.ttsEngine].short}`;
function engineChip(settings, models, actual = {}) {
  const usesDevice = (part) => part === "stt" ? !STT[settings.sttModel].dictation : !TTS[settings.ttsEngine].system;
  const devices = [...new Set(["stt", "tts"].filter(usesDevice).map((part) => DEVICES[actual[part] ?? settings[`${part}Device`]]))];
  return [
    "This browser",
    devices.join(" + "),
    STT[settings.sttModel].short,
    TTS[settings.ttsEngine].short,
    talkerLabel(resolveTalker(settings.talkerModel, models))
  ].filter(Boolean).join(" \xB7 ");
}
function createPrefs({ get, put, models, onError } = {}) {
  let data = { settings: DEFAULTS, models: [], sample: null, prefsError: "", modelsError: "" };
  const listeners = /* @__PURE__ */ new Set();
  let read, modelRead, saveTimer, queued;
  let revision = 0;
  let dirty = false;
  let writer = Promise.resolve();
  function publish(patch) {
    data = { ...data, ...patch };
    for (const listener of listeners) listener(data);
  }
  function refresh() {
    if (!get || dirty) return Promise.resolve();
    if (read) return read;
    const started = revision;
    read = Promise.resolve().then(get).then((saved) => {
      if (started === revision) publish({ settings: mergePrefs(saved), prefsError: "" });
    }, (error) => {
      if (started === revision) publish({ prefsError: `Cannot read settings: ${error.message}` });
    }).finally(() => {
      read = null;
    });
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
    }).finally(() => {
      modelRead = null;
    });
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
    setSample: (sample) => publish({ sample })
  };
}

// src/call-panel.js
var TAB_KEY = "x.voice-call-proto.tab";
var TABS = ["talk", "transcript", "work", "timings"];
var esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
var ICONS = {
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  spin: '<path d="M21 12a9 9 0 1 1-9-9"/>',
  shield: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="M12 8v5M12 16v.5"/>',
  merge: '<circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="12" r="2"/><path d="M6 7v10M6 9c0 3 4 3 10 3"/>',
  check: '<circle cx="12" cy="12" r="9"/><path d="M8 12l3 3 5-6"/>',
  alert: '<path d="M12 3l10 18H2z"/><path d="M12 10v4M12 17v.5"/>',
  x: '<circle cx="12" cy="12" r="9"/><path d="M9 9l6 6M15 9l-6 6"/>',
  stop: '<circle cx="12" cy="12" r="9"/><rect x="9" y="9" width="6" height="6" rx="1"/>',
  idle: '<circle cx="12" cy="12" r="9"/><path d="M8 12h8"/>',
  answer: '<path d="M4 5h16v11H9l-5 4z"/>',
  open: '<path d="M14 4h6v6M20 4l-9 9"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>'
};
var icon = (name) => `<svg viewBox="0 0 24 24" aria-hidden="true"${name === "spin" ? ' class="vcp-spin"' : ""}>${ICONS[name]}</svg>`;
function engineSentence(settings, models) {
  const stt = STT[settings.sttModel];
  const tts = TTS[settings.ttsEngine];
  const hears = stt?.dictation ? "the browser's dictation" : stt?.short ?? settings.sttModel;
  const voice = tts?.system ? "a system voice" : `the ${tts?.short ?? settings.ttsEngine} voice`;
  const local = !stt?.dictation && !tts?.system;
  return `Pi hears you with ${hears} and answers with ${talkerLabel(resolveTalker(settings.talkerModel, models))} in ${voice}${local ? ", all in this browser" : ""}.`;
}
function createTabs(root, onSelect) {
  const list = root.querySelector('[role="tablist"]');
  const tab2 = (name) => root.querySelector(`#tab-${name}`);
  let current = "talk";
  try {
    const saved = sessionStorage.getItem(TAB_KEY);
    if (TABS.includes(saved)) current = saved;
  } catch {
  }
  function select(name, { focus = false } = {}) {
    current = name;
    for (const each of TABS) {
      const on = each === name;
      tab2(each).setAttribute("aria-selected", String(on));
      tab2(each).tabIndex = on ? 0 : -1;
      root.querySelector(`#pane-${each}`).hidden = !on;
    }
    try {
      sessionStorage.setItem(TAB_KEY, name);
    } catch {
    }
    if (focus) tab2(name).focus();
    onSelect?.(name);
  }
  list.addEventListener("click", (event) => {
    const button = event.target.closest('[role="tab"]');
    if (button) select(button.dataset.tab);
  });
  list.addEventListener("keydown", (event) => {
    const at = TABS.indexOf(current);
    const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: TABS.length - 1 }[event.key];
    if (to === void 0) return;
    event.preventDefault();
    select(TABS[(to + TABS.length) % TABS.length], { focus: true });
  });
  select(current);
  return { select, get current() {
    return current;
  } };
}
var STATES = {
  starting: { word: "Starting", tone: "accent", icon: "spin", now: 0 },
  queued: { word: "Queued", tone: "muted", icon: "clock", now: -1 },
  working: { word: "Working", tone: "accent", icon: "spin", now: 0 },
  "needs-approval": { word: "Needs approval", tone: "warn", icon: "shield", now: 0, need: "needs approval", open: "Open to approve" },
  checking: { word: "Checking", tone: "accent", icon: "merge", now: 2 },
  ready: { word: "Ready to merge", tone: "ok", icon: "check", now: 3 },
  conflict: { word: "Conflict", tone: "err", icon: "alert", now: 2, need: "has a conflict with main", open: "Open to fix" },
  "tests-failed": { word: "Tests fail", tone: "err", icon: "x", now: 2, need: "fails its tests", open: "Open to fix" },
  "not-merged": { word: "Not merged", tone: "warn", icon: "merge", now: 2, open: "Open to check" },
  answered: { word: "Answered", tone: "ok", icon: "answer", now: 1 },
  stopped: { word: "Stopped", tone: "warn", icon: "stop", now: 0, need: "stopped", open: "Open to see why" },
  idle: { word: "Idle", tone: "muted", icon: "idle", now: 0 }
};
var STEPS = ["Started", "Answered", "Merge check", "Ready"];
var BADGE = /* @__PURE__ */ new Set(["needs-approval", "conflict", "tests-failed", "stopped"]);
var LANES = [
  { id: "you", title: "Needs you" },
  { id: "working", title: "Working" },
  { id: "ready", title: "Ready to merge" },
  { id: "done", title: "Done or idle" }
];
function laneOf(side) {
  if (BADGE.has(side.state) || side.state === "not-merged") return "you";
  if (side.state === "ready" || side.state === "answered" && !side.merge) return "ready";
  if (side.state === "idle") return "done";
  return "working";
}
function steps(state, answered) {
  const s = STATES[state] ?? STATES.idle;
  const now4 = state === "idle" && answered ? 1 : s.now;
  const reached = STEPS.slice(0, now4 + 1).join(", ") || "none yet";
  return `<ol class="vcp-steps" aria-label="Steps reached: ${reached}">${STEPS.map((step, i) => `<li class="${i < now4 ? "done" : i === now4 ? "now" : ""}"><span>${step}</span></li>`).join("")}</ol>`;
}
var sentence = (text) => /[.!?)]$/.test(text) ? text : `${text}.`;
function why(side) {
  const answer = side.answer ? sentence(`Answered: ${side.answer}`) : "";
  const merge = side.merge?.text ? sentence(`Merge check: ${side.merge.text}`) : "";
  switch (side.state) {
    case "needs-approval": {
      const what = `${side.approval?.tool ?? ""} ${side.approval?.text ?? ""}`.trim();
      return `Waits for approval${what ? `: <code class="vcp-mono">${esc(what)}</code>` : "."}`;
    }
    case "working":
      return `Working on it.${side.queued ? ` ${side.queued} more ${side.queued === 1 ? "task waits" : "tasks wait"} for it.` : ""}`;
    case "checking":
      return `${esc(answer)} Checking the merge with main and running the tests.`.trim();
    case "stopped":
      return esc(`Stopped (${side.stop?.outcome ?? "stopped"}${side.stop?.text ? `: ${side.stop.text}` : ""}).`);
    default:
      return esc([answer, merge].filter(Boolean).join(" ")) || (side.state === "idle" ? "Nothing to do now." : "");
  }
}
function sideCard(side) {
  const s = STATES[side.state] ?? STATES.idle;
  const you = laneOf(side) === "you";
  const items = side.items ?? [];
  const item = items.find((each) => each.id === side.workItem) ?? items.at(-1);
  const files = ["conflict", "tests-failed"].includes(side.state) && side.merge?.files?.length ? `<span>Files</span>${side.merge.files.map((file) => `<code class="vcp-mono">${esc(file)}</code>`).join("")}` : "";
  const asks = (item?.asks ?? []).map((ask) => `<span>Follow-up: \u201C${esc(ask)}\u201D</span>`).join("");
  const earlier = items.filter((each) => each !== item).map((each) => `<span>Earlier: <code class="vcp-mono">${esc(each.id)}</code> ${esc(each.goal)}</span>`).join("");
  const meta = files || asks || earlier ? `<div class="vcp-meta">${files}${asks}${earlier}</div>` : "";
  const text = why(side);
  return `<article class="vcp-card tone-${s.tone}${you ? " you" : ""}" aria-label="Side task ${esc(side.id)}: ${esc(s.word)}">
        <div class="vcp-card-top">
            <span class="vcp-card-id" aria-hidden="true">${esc(side.id)}</span>
            <h4>${esc(side.title || "Side task")}<small>Side task ${esc(side.id)}${side.workItem ? ` \xB7 work item <code class="vcp-mono">${esc(side.workItem)}</code>` : ""}</small></h4>
            <span class="vcp-state">${icon(s.icon)}${esc(s.word)}</span>
        </div>
        ${steps(side.state, Boolean(side.answer))}
        ${text ? `<p class="vcp-why">${text}</p>` : ""}
        ${meta}
        <button type="button" class="button vcp-open${you ? " primary" : ""}" data-open="${esc(side.id)}">${icon("open")}${esc(s.open ?? "Open session")}<span class="vcp-sr"> (side task ${esc(side.id)})</span></button>
    </article>`;
}
function waitCard(task, state) {
  const s = STATES[state];
  return `<article class="vcp-card tone-${s.tone}" aria-label="${esc(s.word)}: ${esc(task.text)}">
        <div class="vcp-card-top">
            <span class="vcp-card-id" aria-hidden="true">\u2026</span>
            <h4>${esc(task.text)}<small>${state === "starting" ? "A new side task starts" : "Waits for a free side task"}${task.workItem ? ` \xB7 work item <code class="vcp-mono">${esc(task.workItem)}</code>` : ""}</small></h4>
            <span class="vcp-state">${icon(s.icon)}${esc(s.word)}</span>
        </div>
        ${steps(state, false)}
    </article>`;
}
function renderBoard(root, board) {
  const sides = Array.isArray(board?.sides) ? board.sides : [];
  const starting = Array.isArray(board?.starting) ? board.starting : [];
  const queued = Array.isArray(board?.queued) ? board.queued : [];
  const focused = root.ownerDocument.activeElement?.closest?.("[data-open]")?.dataset.open;
  const head = root.querySelector("#boardHead");
  const lanes = root.querySelector("#lanes");
  if (!board) {
    head.textContent = "Side tasks show here during a call.";
    lanes.innerHTML = "";
    return [];
  }
  const cap = Number(board.cap) || 0;
  head.textContent = `${board.active ?? 0} of ${cap} side tasks working${queued.length ? ` \xB7 ${queued.length} waiting` : ""}`;
  if (!sides.length && !starting.length && !queued.length) {
    lanes.innerHTML = '<p class="vcp-lane-empty">No side tasks in this call. When you ask for work while the main session is busy, it shows here as a card.</p>';
    return [];
  }
  const cards = { you: [], working: [], ready: [], done: [] };
  for (const side of sides) cards[laneOf(side)].push(sideCard(side));
  for (const task of starting) cards.working.push(waitCard(task, "starting"));
  for (const task of queued) cards.working.push(waitCard(task, "queued"));
  lanes.innerHTML = LANES.filter((lane) => cards[lane.id].length).map((lane) => `
        <section class="vcp-lane" aria-labelledby="lane-${lane.id}">
            <h3 id="lane-${lane.id}">${lane.title} <span class="vcp-n">${cards[lane.id].length}</span></h3>
            <div class="vcp-cards">${cards[lane.id].join("")}</div>
        </section>`).join("");
  if (focused !== void 0) lanes.querySelector(`[data-open="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
  return sides.filter((side) => BADGE.has(side.state));
}
function needsText(needs) {
  if (!needs.length) return "";
  const first = needs[0];
  const more = needs.length - 1;
  return `<b>Side task ${esc(first.id)} ${esc(STATES[first.state]?.need ?? "needs you")}</b>${more ? ` and ${more} more need${more === 1 ? "s" : ""} you` : ""}`;
}
function splitHeard(text, count) {
  if (count <= 0) return ["", text];
  const parts = text.split(/(\s+)/);
  let words = 0;
  let i = 0;
  for (; i < parts.length && words < count; i++) if (parts[i].trim()) words++;
  return [parts.slice(0, i).join(""), parts.slice(i).join("")];
}
function showLastCall(root, startedAt) {
  const chat = root.querySelector("#chat");
  const card = root.querySelector("#lastCall");
  const you = [...chat.querySelectorAll(".msg.user")];
  const pi = [...chat.querySelectorAll(".msg.assistant:not(.nudge)")].filter((each) => each.textContent !== "\u2026");
  if (!you.length && !pi.length) {
    card.hidden = true;
    return;
  }
  const at = startedAt ? new Date(startedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
  root.querySelector("#lastHead").textContent = ["Last call", at, `${you.length} ${you.length === 1 ? "turn" : "turns"}`].filter(Boolean).join(" \xB7 ");
  root.querySelector("#lastYou").textContent = you.length ? `You: ${you.at(-1).textContent}` : "";
  root.querySelector("#lastPi").textContent = pi.length ? `Pi: ${pi.at(-1).textContent}` : "";
  root.querySelector("#lastYou").hidden = !you.length;
  root.querySelector("#lastPi").hidden = !pi.length;
  card.hidden = false;
}
function fallHtml(steps2) {
  const most = Math.max(1, ...steps2.map(([, ms2]) => ms2 ?? 0));
  let before = 0;
  return steps2.map(([label, ms2, note]) => {
    const has = ms2 !== null && ms2 !== void 0;
    const from = 100 * before / most;
    const width = has ? 100 * Math.max(0, ms2 - before) / most : 0;
    if (has) before = Math.max(before, ms2);
    return `<li><span>${esc(label)}${note ? ` \xB7 <span class="vcp-note">${esc(note)}</span>` : ""}</span>
            <span class="vcp-ms">${has ? `${Math.round(ms2)} ms` : "\u2014"}</span>
            <span class="vcp-bar" aria-hidden="true">${has ? `<i style="--from:${from.toFixed(1)}%;--w:${width.toFixed(1)}%"></i>` : ""}</span></li>`;
  }).join("");
}

// src/dictation-stt.js
var now = () => performance.timeOrigin + performance.now();
var Recognizer = () => globalThis.SpeechRecognition ?? globalThis.webkitSpeechRecognition;
var dictationAvailable = () => typeof Recognizer() === "function";
var SETTLE_MS = 700;
var DICTATION_ERRORS = {
  "not-allowed": "The microphone is blocked. Allow it for this site in the browser's settings.",
  "service-not-allowed": "This browser does not allow dictation here.",
  "no-speech": "No speech heard. Tap the mic and try again.",
  "audio-capture": "No microphone found.",
  network: "Dictation needs the network: the browser recognises speech on its own servers.",
  "language-not-supported": "This browser cannot recognise your language."
};
var FATAL = /* @__PURE__ */ new Set(["not-allowed", "service-not-allowed", "audio-capture", "language-not-supported"]);
var TRANSIENT_AFTER_START = /* @__PURE__ */ new Set(["audio-capture"]);
var MAX_QUIET_RETRIES = 6;
function createDictationStt({ onLog, onError }) {
  let recognition = null;
  let stopped = false;
  let finals = [];
  let interim = "";
  let lastResultAt = 0;
  let waiters = [];
  let restarts = 0;
  let failed = false;
  let saidNetwork = false;
  let worked = false;
  let quietRetries = 0;
  let paused = false;
  function start() {
    const Rec = Recognizer();
    if (!Rec) throw new Error("This browser has no speech recognition.");
    const rec = new Rec();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = navigator.language || "en-US";
    rec.onaudiostart = () => {
      worked = true;
      quietRetries = 0;
    };
    rec.onresult = (event) => {
      lastResultAt = now();
      saidNetwork = false;
      worked = true;
      quietRetries = 0;
      interim = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        const text = result[0]?.transcript ?? "";
        if (result.isFinal) finals.push(text.trim());
        else interim += text;
      }
      interim = interim.trim();
      if (!interim) settle();
    };
    rec.onerror = (event) => {
      if (event.error === "no-speech" || event.error === "aborted") return;
      if (TRANSIENT_AFTER_START.has(event.error) && worked && quietRetries < MAX_QUIET_RETRIES) {
        quietRetries++;
        onLog?.(`Dictation: ${event.error} after it worked; starting it again (${quietRetries})`, event.error);
        return;
      }
      const fatal = FATAL.has(event.error);
      if (fatal) failed = true;
      if (event.error === "network" && saidNetwork) return;
      if (event.error === "network") saidNetwork = true;
      onError?.(DICTATION_ERRORS[event.error] ?? `Dictation stopped: ${event.error}.`, fatal);
    };
    rec.onend = () => {
      if (stopped || failed || paused || recognition !== rec) return;
      restarts++;
      const wait = quietRetries ? 300 * quietRetries : restarts > 20 ? 1e3 : 50;
      setTimeout(() => {
        if (!stopped && !paused && recognition === rec) {
          try {
            rec.start();
          } catch (error) {
            onError?.(`Dictation could not restart: ${error.message}`);
          }
        }
      }, wait);
    };
    recognition = rec;
    try {
      rec.start();
    } catch (error) {
      throw new Error(`Dictation did not start: ${error.message ?? error}`);
    }
    onLog?.(`Dictation listening (${rec.lang})`);
  }
  function settle() {
    const ready = waiters;
    waiters = [];
    for (const resolve of ready) resolve();
  }
  async function takeTurn() {
    const t0 = now();
    if (interim || now() - lastResultAt < 150) {
      await new Promise((resolve) => {
        waiters.push(resolve);
        setTimeout(resolve, SETTLE_MS);
      });
    }
    const text = [...finals, interim].filter(Boolean).join(" ").trim();
    finals = [];
    interim = "";
    return { text, ms: Math.round(now() - t0) };
  }
  function drop() {
    finals = [];
    interim = "";
  }
  function pause() {
    if (paused || stopped || failed) return;
    paused = true;
    try {
      recognition?.stop();
    } catch {
    }
  }
  function resume() {
    if (!paused || stopped || failed) return;
    paused = false;
    const rec = recognition;
    try {
      rec?.start();
    } catch {
      if (rec) {
        const again = rec.onend;
        rec.onend = () => {
          rec.onend = again;
          if (!paused && !stopped && recognition === rec) {
            try {
              rec.start();
            } catch {
            }
          }
        };
      }
    }
  }
  function stop() {
    stopped = true;
    settle();
    try {
      recognition?.abort();
    } catch {
    }
    recognition = null;
  }
  return { start, takeTurn, drop, stop, pause, resume };
}

// src/system-tts.js
var now2 = () => performance.timeOrigin + performance.now();
function systemVoices(timeout = 1500) {
  const synth = globalThis.speechSynthesis;
  if (!synth) return Promise.resolve([]);
  const list = synth.getVoices();
  if (list.length) return Promise.resolve(list);
  return new Promise((resolve) => {
    const done = () => {
      synth.removeEventListener("voiceschanged", done);
      clearTimeout(timer);
      resolve(synth.getVoices());
    };
    const timer = setTimeout(done, timeout);
    synth.addEventListener("voiceschanged", done);
  });
}
var phraseLimit = (text, rate) => 4e3 + text.length / (12 * (rate || 1)) * 1e3;
function createSystemSpeaker(onMessage) {
  const synth = globalThis.speechSynthesis;
  let generation = 0;
  const queue = [];
  let current = null;
  let voices = [];
  let watchdog = 0;
  function next() {
    if (current || !queue.length) return;
    const job = queue.shift();
    if (job.gen < generation) return next();
    const utterance = new SpeechSynthesisUtterance(job.text);
    const voice = voices.find((v) => v.name === job.voice) ?? voices.find((v) => v.default) ?? null;
    if (voice) {
      utterance.voice = voice;
      utterance.lang = voice.lang;
    }
    utterance.rate = job.speed ?? 1;
    const t0 = now2();
    let started = false;
    let quietPolls = 0;
    const mine = () => current === utterance && job.gen >= generation;
    utterance.onstart = () => {
      started = true;
      if (mine()) onMessage({ type: "system-start", id: job.id, gen: job.gen, text: job.text, ms: Math.round(now2() - t0), at: now2() });
    };
    utterance.onboundary = (event) => {
      if (mine()) onMessage({ type: "system-boundary", id: job.id, gen: job.gen, charIndex: event.charIndex });
    };
    const end = (event, why2) => {
      if (current !== utterance) return;
      current = null;
      clearInterval(watchdog);
      if (why2) onMessage({ type: "system-stuck", id: job.id, gen: job.gen, why: why2, ms: Math.round(now2() - t0) });
      if (job.gen >= generation) {
        onMessage({ type: "system-end", id: job.id, gen: job.gen, idle: queue.length === 0, error: event?.error ?? why2 });
      }
      next();
    };
    utterance.onend = (event) => end(event);
    utterance.onerror = (event) => end(event);
    current = utterance;
    synth.speak(utterance);
    const limit = phraseLimit(job.text, job.speed);
    clearInterval(watchdog);
    watchdog = setInterval(() => {
      if (current !== utterance) return clearInterval(watchdog);
      const elapsed = now2() - t0;
      if (started || elapsed > 1500) {
        quietPolls = synth.speaking || synth.pending ? 0 : quietPolls + 1;
        if (quietPolls >= 2) return end(void 0, started ? "no end event" : "never started");
      }
      if (elapsed > limit) {
        synth.cancel();
        end(void 0, "too long");
      }
    }, 250);
  }
  return {
    async postMessage(msg) {
      if (msg.type === "load") {
        const t0 = now2();
        if (!synth) {
          onMessage({ type: "error", message: "This browser has no speech voices (speechSynthesis)." });
          return;
        }
        voices = await systemVoices();
        if (!voices.length) {
          onMessage({ type: "error", message: "This browser lists no speech voices." });
          return;
        }
        onMessage({ type: "ready", ms: Math.round(now2() - t0), device: "system", dtype: "-", voices: voices.map((v) => v.name) });
      } else if (msg.type === "say") {
        queue.push(msg);
        next();
      } else if (msg.type === "cancel") {
        generation = msg.gen;
        queue.length = 0;
        if (current) {
          current = null;
          clearInterval(watchdog);
          synth.cancel();
        }
      }
    },
    terminate() {
      generation = Infinity;
      queue.length = 0;
      clearInterval(watchdog);
      if (current) {
        current = null;
        synth?.cancel();
      }
    }
  };
}

// src/orb.js
var PHASES = {
  // speed: flow speed. energy: flow turbulence. swirl: rotation speed. vortex: inner twist. shimmer: loading arc.
  // bright, sat: brightness and saturation. glow: outer glow. breath: breathing. gain: level response. wobble: edge wobble.
  off: { speed: 0.1, energy: 0.32, swirl: 0.04, vortex: 0, shimmer: 0, bright: 0.55, sat: 0.55, glow: 0.22, breath: 0.25, gain: 0, wobble: 0 },
  loading: { speed: 0.4, energy: 0.42, swirl: 0.25, vortex: 0.6, shimmer: 1, bright: 0.78, sat: 0.9, glow: 0.38, breath: 0, gain: 0, wobble: 0 },
  listening: { speed: 0.3, energy: 0.48, swirl: 0.08, vortex: 0.3, shimmer: 0, bright: 0.95, sat: 1, glow: 0.55, breath: 1, gain: 0.25, wobble: 0.3 },
  user: { speed: 0.5, energy: 0.52, swirl: 0.12, vortex: 0.3, shimmer: 0, bright: 1, sat: 1.05, glow: 0.6, breath: 0.2, gain: 1, wobble: 1 },
  thinking: { speed: 0.75, energy: 0.72, swirl: 0.9, vortex: 3.2, shimmer: 0.25, bright: 0.9, sat: 1, glow: 0.48, breath: 0, gain: 0, wobble: 0 },
  speaking: { speed: 0.45, energy: 0.55, swirl: 0.14, vortex: 0.5, shimmer: 0, bright: 1.02, sat: 1.05, glow: 0.62, breath: 0, gain: 0.85, wobble: 0.45 },
  muted: { speed: 0.025, energy: 0.3, swirl: 0, vortex: 0, shimmer: 0, bright: 0.6, sat: 0.08, glow: 0.12, breath: 0, gain: 0, wobble: 0 }
};
var KEYS = Object.keys(PHASES.off);
var BLEND_TAU = 0.13;
var LEVEL_ATTACK = 0.045;
var LEVEL_RELEASE = 0.2;
var SPHERE = 0.7;
var VERT = `attribute vec2 aPos; void main() { gl_Position = vec4(aPos, 0.0, 1.0); }`;
var FRAG = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform vec2 uRes;
uniform float uPx;      // one device pixel in uv units
uniform float uT;       // flow time
uniform float uRot;     // swirl angle
uniform float uVortex;
uniform float uSpin;    // loading arc angle
uniform float uShimmer;
uniform float uRadius;
uniform float uEnergy;
uniform float uBright;
uniform float uSat;
uniform float uGlow;
uniform float uWobble;
uniform float uWobT;
uniform float uDetail;
uniform float uDrive;
uniform vec3 uA;  // accent
uniform vec3 uB;  // cool hue
uniform vec3 uC;  // deep, dark cool

mat2 rot(float a) { float c = cos(a), s = sin(a); return mat2(c, s, -s, c); }

// A cheap fluid field: the point is pushed along sine waves of itself, a few times.
vec2 flow(vec2 p, float t, float e) {
    p += e * vec2(sin(p.y * 1.7 + t * 0.9 + 1.3), cos(p.x * 1.5 - t * 0.7 + 2.1));
    p += e * 0.5 * vec2(sin(p.y * 2.9 - t * 1.1 + 4.0), cos(p.x * 3.1 + t * 0.8 + 0.4));
    p += e * 0.25 * vec2(sin(p.y * 5.3 + t * 1.3 + 2.6), cos(p.x * 4.7 - t * 1.2 + 5.1));
    return p;
}

void main() {
    vec2 uv = (gl_FragCoord.xy - 0.5 * uRes) / (0.5 * min(uRes.x, uRes.y));
    float len = length(uv);
    float ang = atan(uv.y, uv.x);

    // Edge wobble: low sine harmonics around the rim, so the sphere stays round but feels alive.
    float w = sin(3.0 * ang + uWobT * 1.7) * 0.5 + sin(5.0 * ang - uWobT * 2.3) * 0.3 + sin(2.0 * ang + uWobT * 1.1 + 1.0) * 0.2;
    float r = uRadius * (1.0 + uWobble * w);
    float d = len / r;

    // Light arc for "loading": it turns around the sphere.
    float arc = pow(0.5 + 0.5 * cos(ang - uSpin), 8.0) * uShimmer;

    vec3 glowCol = mix(uA, uB, 0.35);
    vec4 outc = vec4(0.0);

    if (d < 1.0) {
        float z = sqrt(max(0.0, 1.0 - d * d));
        vec3 n = vec3(uv / r, z);

        // Two layers seen through the glass, at two depths: they move apart a little (parallax), which reads as depth.
        float tw = uRot + uVortex * (1.0 - d * d);
        // The offsets keep the flow's fixed point away from the centre, so the twist shows no pinch there.
        vec2 q1 = rot(tw) * (n.xy / (z + 0.55)) * (1.45 * uDetail) + vec2(0.9, -0.6);
        vec2 q2 = rot(-tw * 0.6 + 1.7) * (n.xy / (z + 1.1)) * (2.3 * uDetail);
        vec2 p1 = flow(q1, uT, uEnergy);
        vec2 p2 = flow(q2 + 3.7, uT * 0.8 + 11.0, uEnergy * 0.9);

        float s1 = sin(p1.x * 1.3 + p1.y * 0.9);
        float s2 = sin(length(p2) * 1.6 - uT * 0.5);
        float f3 = 0.5 + 0.5 * cos(p1.y * 1.1 - p2.x * 0.7);
        // Soft clouds and thin bright ribbons (where the wave crosses zero) in each layer.
        float cloudA = smoothstep(-0.2, 1.0, s1);
        float cloudB = smoothstep(-0.1, 1.0, s2);
        float ribA = exp(-abs(s1) * 5.0);
        float ribB = exp(-abs(s2) * 7.0);

        vec3 L = normalize(vec3(-0.45, 0.6, 0.7));
        float diff = 0.5 + 0.5 * dot(n, L);

        // Dark glass body; all colour is light inside it, added, then tone-mapped so bright parts glow, not clip.
        // The warm layer sits in front of the cool one, so the two colours do not add up to white.
        vec3 col = mix(uC, uA * 0.16, cloudA) * (0.5 + 0.7 * diff);
        col += uB * (cloudB * 0.5 + ribB * 0.45) * (0.55 + 0.45 * z) * (1.0 - 0.85 * cloudA);
        col += uA * (cloudA * (0.5 + 0.4 * f3) + ribA * (0.4 + 0.5 * uDrive)) * (0.6 + 0.4 * diff);
        // Hot cores where the layers meet.
        col += mix(uA, vec3(1.0), 0.35) * ribA * ribB * (0.5 + 1.1 * uDrive);
        // Inner light, stronger at the centre, follows the level.
        col += uA * (0.06 + 0.55 * uDrive) * z * z * z;

        // Fresnel rim: a light edge, warm at the top, cool at the bottom.
        float fres = pow(1.0 - z, 2.5);
        vec3 rimCol = mix(mix(uB, vec3(1.0), 0.3), mix(uA, vec3(1.0), 0.4), 0.5 + 0.5 * n.y);
        col += rimCol * fres * 0.75;
        col += mix(rimCol, vec3(1.0), 0.3) * arc * fres * 2.2;

        // Soft specular highlight.
        vec3 h = normalize(L + vec3(0.0, 0.0, 1.0));
        float spec = pow(max(0.0, dot(n, h)), 40.0);
        col += vec3(1.0) * spec * 0.3;

        col = vec3(1.0) - exp(-col * 1.1 * uBright);
        float lum = dot(col, vec3(0.299, 0.587, 0.114));
        col = clamp(mix(vec3(lum), col, uSat * 1.35), 0.0, 1.0);

        float aa = clamp((1.0 - d) * r / (1.5 * uPx), 0.0, 1.0);
        outc = vec4(col * aa, aa);
    }

    // Outer glow: soft falloff, fades out before the canvas edge so no square shows.
    float edge = max(0.0, len - r);
    float g = uGlow * (exp(-edge * 7.0) * 0.75 + exp(-edge * 22.0) * 0.6) * (1.0 + 3.5 * arc);
    g *= 1.0 - smoothstep(0.82, 1.0, len);
    vec3 gc = mix(vec3(dot(glowCol, vec3(0.299, 0.587, 0.114))), glowCol, uSat);
    float ga = clamp(g, 0.0, 1.0);
    // Premultiplied with a low alpha, the glow mostly adds light: it shines on dark themes and does not
    // put a dirty halo on light ones.
    outc += vec4(gc * ga, ga * 0.4) * (1.0 - outc.a);
    gl_FragColor = outc;
}`;
var probe;
function parseColor(text, el) {
  text = text.trim();
  if (!text) return null;
  probe ??= document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (probe) {
    probe.fillStyle = "#010203";
    probe.fillStyle = text;
    if (probe.fillStyle !== "#010203" || /^#0*10203$/i.test(text)) {
      probe.clearRect(0, 0, 1, 1);
      probe.fillRect(0, 0, 1, 1);
      const [r, g, b] = probe.getImageData(0, 0, 1, 1).data;
      return [r / 255, g / 255, b / 255];
    }
  }
  const span = document.createElement("span");
  span.style.cssText = `display:none;color:${text}`;
  el.append(span);
  const m = getComputedStyle(span).color.match(/[\d.]+/g);
  span.remove();
  return m && m.length >= 3 ? m.slice(0, 3).map((v) => Number(v) / 255) : null;
}
function rgbToHsl([r, g, b]) {
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min, s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}
function hslToRgb(h, s, l) {
  h = (h % 360 + 360) % 360;
  const k = (n) => (n + h / 30) % 12, a = s * Math.min(l, 1 - l);
  const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
  return [f(0), f(8), f(4)];
}
function palette(accent) {
  const [h, s] = rgbToHsl(accent);
  const coolHue = h >= 160 && h <= 300 ? h + 45 : 222;
  const coolSat = Math.min(0.85, Math.max(0.5, s * 0.9));
  return {
    a: accent,
    b: hslToRgb(coolHue, coolSat, 0.55),
    c: hslToRgb(coolHue + 12, Math.min(0.7, coolSat), 0.13)
  };
}
function createOrb(container) {
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const target = { ...PHASES.off };
  const live = { ...PHASES.off };
  const clock = { t: Math.random() * 50, rot: 0, spin: 0, breath: 0, wob: 0 };
  let phase = "off";
  let levelIn = 0, level = 0;
  let visible = true, destroyed = false, raf = 0, last = 0, lastColorCheck = -1e9, accentText = null;
  let colors = palette([0.88, 0.64, 0.35]);
  let cssW = 0, cssH = 0;
  const canvas = document.createElement("canvas");
  canvas.setAttribute("aria-hidden", "true");
  canvas.style.cssText = "display:block;width:100%;height:100%";
  container.append(canvas);
  const attrs = { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, powerPreference: "low-power" };
  let gl = canvas.getContext("webgl", attrs) || canvas.getContext("experimental-webgl", attrs);
  let prog = null, u = {}, fallback = null;
  if (!gl || !initGl()) startFallback();
  function initGl() {
    const shader = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) {
        console.error("orb shader:", gl.getShaderInfoLog(s));
        return null;
      }
      return s;
    };
    const vs = shader(gl.VERTEX_SHADER, VERT), fs = shader(gl.FRAGMENT_SHADER, FRAG);
    if (!vs || !fs) return false;
    prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.bindAttribLocation(prog, 0, "aPos");
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS) && !gl.isContextLost()) {
      console.error("orb program:", gl.getProgramInfoLog(prog));
      return false;
    }
    gl.useProgram(prog);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    for (const name of [
      "uRes",
      "uPx",
      "uT",
      "uRot",
      "uVortex",
      "uSpin",
      "uShimmer",
      "uRadius",
      "uEnergy",
      "uBright",
      "uSat",
      "uGlow",
      "uWobble",
      "uWobT",
      "uDetail",
      "uDrive",
      "uA",
      "uB",
      "uC"
    ]) u[name] = gl.getUniformLocation(prog, name);
    gl.disable(gl.BLEND);
    gl.clearColor(0, 0, 0, 0);
    return true;
  }
  function onLost(e) {
    e.preventDefault();
    stop();
  }
  function onRestored() {
    if (!destroyed && initGl()) kick();
  }
  canvas.addEventListener("webglcontextlost", onLost);
  canvas.addEventListener("webglcontextrestored", onRestored);
  const ro = new ResizeObserver((entries) => {
    const box = entries[entries.length - 1].contentRect;
    cssW = box.width;
    cssH = box.height;
    resize();
    kick();
  });
  ro.observe(container);
  function resize() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(1, Math.round(cssW * dpr)), h = Math.max(1, Math.round(cssH * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
  }
  const io = new IntersectionObserver((entries) => {
    visible = entries[entries.length - 1].isIntersecting;
    visible ? kick() : stop();
  });
  io.observe(container);
  const onVisibility = () => document.visibilityState === "visible" ? kick() : stop();
  document.addEventListener("visibilitychange", onVisibility);
  const onMotion = () => kick();
  reduced.addEventListener?.("change", onMotion);
  function readAccent(now4) {
    if (now4 - lastColorCheck < 1e3) return;
    lastColorCheck = now4;
    const text = getComputedStyle(container).getPropertyValue("--accent").trim();
    if (text === accentText) return;
    accentText = text;
    const rgb = parseColor(text, container);
    if (rgb) colors = palette(rgb);
    if (fallback) paintFallback();
  }
  function kick() {
    if (raf || destroyed || !visible || document.visibilityState === "hidden") return;
    last = 0;
    raf = requestAnimationFrame(frame);
  }
  function stop() {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  }
  function frame(now4) {
    raf = 0;
    if (destroyed) return;
    const calm = reduced.matches;
    if (calm && last && now4 - last < 125) {
      raf = requestAnimationFrame(frame);
      return;
    }
    const dt = last ? Math.min(0.1, (now4 - last) / 1e3) : 1 / 60;
    last = now4;
    readAccent(now4);
    step(dt, calm);
    if (fallback) paintFallback();
    else draw(calm);
    raf = requestAnimationFrame(frame);
  }
  function step(dt, calm) {
    const k = 1 - Math.exp(-dt / BLEND_TAU);
    for (const key of KEYS) live[key] += (target[key] - live[key]) * k;
    const tau = levelIn > level ? LEVEL_ATTACK : LEVEL_RELEASE;
    level += (levelIn - level) * (1 - Math.exp(-dt / tau));
    const motion = calm ? 0.12 : 1;
    const drive = Math.pow(level, 0.8) * live.gain;
    clock.t += dt * (live.speed + drive * 1.1) * motion;
    clock.rot += dt * live.swirl * motion;
    clock.spin += dt * 3.2 * live.shimmer * motion;
    clock.breath += dt * (Math.PI * 2 / 3.6) * motion;
    clock.wob += dt * (1 + drive * 3) * motion;
  }
  function draw(calm) {
    if (!prog || gl.isContextLost() || !cssW || !cssH) return;
    const W = canvas.width, H = canvas.height;
    gl.viewport(0, 0, W, H);
    const drive = Math.pow(level, 0.8) * live.gain;
    const breath = calm ? 0 : live.breath * Math.sin(clock.breath);
    const grow = calm ? 0 : drive * 0.12;
    const size = Math.min(cssW, cssH);
    gl.uniform2f(u.uRes, W, H);
    gl.uniform1f(u.uPx, 2 / Math.min(W, H));
    gl.uniform1f(u.uT, clock.t);
    gl.uniform1f(u.uRot, clock.rot);
    gl.uniform1f(u.uVortex, live.vortex);
    gl.uniform1f(u.uSpin, clock.spin);
    gl.uniform1f(u.uShimmer, live.shimmer);
    gl.uniform1f(u.uRadius, SPHERE * (1 + breath * 0.035 + grow));
    gl.uniform1f(u.uEnergy, live.energy + drive * 0.22);
    gl.uniform1f(u.uBright, live.bright + drive * 0.22 + breath * 0.04);
    gl.uniform1f(u.uSat, live.sat);
    gl.uniform1f(u.uGlow, live.glow * (1 + breath * 0.25) + drive * 0.45);
    gl.uniform1f(u.uWobble, calm ? 0 : live.wobble * (6e-3 + drive * 0.032));
    gl.uniform1f(u.uWobT, clock.wob);
    gl.uniform1f(u.uDetail, 0.65 + 0.35 * Math.min(1, Math.max(0, (size - 40) / 120)));
    gl.uniform1f(u.uDrive, drive);
    gl.uniform3fv(u.uA, colors.a);
    gl.uniform3fv(u.uB, colors.b);
    gl.uniform3fv(u.uC, colors.c);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  function startFallback() {
    gl = null;
    canvas.remove();
    fallback = document.createElement("div");
    fallback.setAttribute("aria-hidden", "true");
    fallback.style.cssText = "width:100%;height:100%;border-radius:50%;will-change:transform,opacity,filter";
    container.append(fallback);
    paintFallback();
  }
  function paintFallback() {
    const css = (rgb, a = 1) => `rgba(${rgb.map((v) => Math.round(v * 255)).join(",")},${a})`;
    const drive = Math.pow(level, 0.8) * live.gain;
    const calm = reduced.matches;
    const breath = calm ? 0 : live.breath * Math.sin(clock.breath);
    const a1 = clock.rot * 2 + clock.spin + clock.t * 0.8, a2 = -clock.rot * 1.5 + clock.t * 0.6 + 2.4;
    const at = (a, r) => `${(50 + r * Math.cos(a)).toFixed(1)}% ${(50 + r * Math.sin(a)).toFixed(1)}%`;
    fallback.style.background = `radial-gradient(circle at 36% 30%, ${css([1, 1, 1], 0.45)}, transparent 20%),radial-gradient(circle at ${at(a1, 20)}, ${css(colors.a)}, transparent 62%),radial-gradient(circle at ${at(a2, 24)}, ${css(colors.b)}, transparent 58%),radial-gradient(circle at 50% 50%, ${css(colors.c)}, ${css(colors.c)})`;
    fallback.style.boxShadow = `inset 0 -10px 24px ${css(colors.c, 0.75)}, 0 0 ${Math.round(8 + 30 * (live.glow + drive * 0.5))}px ${css(colors.a, 0.45)}`;
    fallback.style.transform = `scale(${0.8 * (1 + breath * 0.035 + (calm ? 0 : drive * 0.12))})`;
    fallback.style.filter = `saturate(${live.sat}) brightness(${live.bright + drive * 0.2})`;
  }
  return {
    set({ phase: next, level: lvl } = {}) {
      if (next !== void 0 && next !== phase && Object.hasOwn(PHASES, next)) {
        phase = next;
        Object.assign(target, PHASES[next]);
      }
      if (lvl !== void 0) levelIn = Math.min(1, Math.max(0, Number(lvl) || 0));
      kick();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      stop();
      ro.disconnect();
      io.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      reduced.removeEventListener?.("change", onMotion);
      canvas.removeEventListener("webglcontextlost", onLost);
      canvas.removeEventListener("webglcontextrestored", onRestored);
      if (gl) gl.getExtension("WEBGL_lose_context")?.loseContext();
      gl = null;
      canvas.remove();
      fallback?.remove();
    }
  };
}

// src/device-profile.js
function isPhone() {
  if (navigator.userAgentData?.mobile) return true;
  return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) || navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1;
}
function deviceInfo() {
  return {
    phone: isPhone(),
    deviceMemory: navigator.deviceMemory ?? null,
    cores: navigator.hardwareConcurrency ?? null
  };
}
var PHONE_STT = ["moonshine-tiny", "dictation", "whisper-tiny.en"];
var PHONE_TTS = ["system", "kitten-nano", "kitten-mini", "piper", "mms", "kokoro"];
function phoneEngines(settings, { STT: STT2, TTS: TTS2, dictationAvailable: dictationAvailable2, systemVoicesAvailable }) {
  if (!isPhone()) return { sttModel: settings.sttModel, ttsEngine: settings.ttsEngine, swapped: [] };
  const swapped = [];
  let { sttModel, ttsEngine } = settings;
  if (!PHONE_STT.includes(sttModel)) {
    const next = PHONE_STT.find((id) => STT2[id] && (id !== "dictation" || dictationAvailable2()));
    swapped.push(`${STT2[sttModel]?.short ?? sttModel} \u2192 ${STT2[next].short}`);
    sttModel = next;
  }
  if (!PHONE_TTS.includes(ttsEngine)) {
    const next = PHONE_TTS.find((id) => TTS2[id] && (id !== "system" || systemVoicesAvailable()));
    swapped.push(`${TTS2[ttsEngine]?.short ?? ttsEngine} \u2192 ${TTS2[next].short}`);
    ttsEngine = next;
  }
  return { sttModel, ttsEngine, swapped };
}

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
  const now4 = Date.now();
  if (!firstSeen && now4 - (touched.get(id) ?? 0) < 3e4) return;
  try {
    const db = await openTimes();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      const store = tx.objectStore(STORE);
      const read = store.get(id);
      read.onsuccess = () => {
        if ((!firstSeen || read.result === void 0) && (read.result ?? 0) < now4) store.put(now4, id);
      };
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
    });
    if (!firstSeen) touched.set(id, now4);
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

// src/sample.js
function createSamplePlayer({ base = new URL(".", import.meta.url), idleMs = 6e4 } = {}) {
  let current, speaker, idle;
  let id = 0;
  function dropSpeaker() {
    clearTimeout(idle);
    const old = speaker;
    speaker = null;
    old?.port.terminate();
  }
  function finish(job, status, message = "") {
    if (job !== current) return;
    current = null;
    clearTimeout(job.timeout);
    for (const source of job.sources) source.stop();
    void job.context?.close().catch(() => {
    });
    if (speaker?.system || !speaker?.ready || status === "error") dropSpeaker();
    else idle = setTimeout(dropSpeaker, idleMs);
    job.update(status, message);
  }
  function stop() {
    if (current) {
      speaker?.port.postMessage({ type: "cancel", gen: current.id + 1 });
      finish(current, "idle");
    }
  }
  function loading(job, percent) {
    const label = percent === void 0 ? "" : `${percent}%`;
    if (job.label !== label && !job.playing) {
      job.label = label;
      job.update("loading", label);
    }
  }
  function timeout(job) {
    clearTimeout(job.timeout);
    job.timeout = setTimeout(() => finish(job, "error", "No response from the voice engine. Try again."), 12e4);
  }
  function say(job, port) {
    port.postMessage({ type: "say", text: SAMPLE_TEXT, id: job.id, gen: job.id, voice: job.voice, speed: job.speed });
  }
  function done(job) {
    job.done = true;
    if (!job.sources.size) finish(job, "idle");
  }
  function receive(from, msg) {
    if (speaker !== from) return;
    const job = current;
    if (msg.type === "ready") from.ready = true;
    if (!job) {
      if (msg.type === "error") dropSpeaker();
      return;
    }
    if (msg.id !== void 0 && msg.id !== job.id) return;
    timeout(job);
    if (msg.type === "error") {
      finish(job, "error", msg.message);
    } else if (msg.type === "progress" && msg.file && !job.playing) {
      const key = `${msg.name ?? ""}:${msg.file}`;
      if (msg.total > 0 && Number.isFinite(msg.loaded)) {
        job.files.set(key, [msg.loaded, msg.total]);
      } else if (msg.status === "done" && job.files.has(key)) {
        const total2 = job.files.get(key)[1];
        job.files.set(key, [total2, total2]);
      }
      let loaded = 0, total = 0;
      for (const part of job.files.values()) {
        loaded += part[0];
        total += part[1];
      }
      if (total) loading(job, Math.min(100, Math.floor(100 * loaded / total)));
    } else if (msg.type === "ready") {
      loading(job);
      say(job, from.port);
    } else if (msg.type === "system-start") {
      job.playing = true;
      job.update("playing", "");
    } else if (msg.type === "system-end") {
      if (msg.error) finish(job, "error", `System voice: ${msg.error}`);
      else done(job);
    } else if (msg.type === "audio" && msg.audio.length) {
      try {
        const { context } = job;
        const buffer = context.createBuffer(1, msg.audio.length, msg.rate);
        buffer.copyToChannel(msg.audio, 0);
        const source = context.createBufferSource();
        source.buffer = buffer;
        source.connect(context.destination);
        source.onended = () => {
          source.disconnect();
          job.sources.delete(source);
          if (job.done && !job.sources.size) finish(job, "idle");
        };
        const start = Math.max(context.currentTime + 0.01, job.end);
        source.start(start);
        job.sources.add(source);
        job.end = start + buffer.duration;
        if (!job.playing) {
          job.playing = true;
          job.update("playing", "");
        }
        if (!from.streaming) done(job);
      } catch (error) {
        finish(job, "error", error.message);
      }
    } else if (msg.type === "audio-done") {
      done(job);
    } else if (msg.type === "audio" && !from.streaming) {
      finish(job, "error", "The voice engine returned no audio.");
    }
  }
  async function play(settings, update) {
    stop();
    clearTimeout(idle);
    const engine = settings.ttsEngine;
    const spec = TTS[engine];
    const job = { id: ++id, voice: voiceFor(settings), speed: settings.speed, update, sources: /* @__PURE__ */ new Set(), files: /* @__PURE__ */ new Map(), end: 0 };
    current = job;
    loading(job);
    timeout(job);
    try {
      let device = spec.cpuOnly ? "wasm" : spec.gpuOnly ? "webgpu" : settings.ttsDevice;
      if (!spec.system) {
        const Context = globalThis.AudioContext ?? globalThis.webkitAudioContext;
        if (!Context) throw new Error("This browser does not have Web Audio.");
        job.context = new Context();
        await job.context.resume();
        if (job !== current) return;
        if (device === "webgpu") {
          let adapter;
          try {
            adapter = await navigator.gpu?.requestAdapter();
          } catch {
          }
          if (!adapter && spec.gpuOnly) throw new Error(`${spec.short} needs WebGPU, and this browser or device has none.`);
          if (!adapter) device = "wasm";
        }
      }
      if (job !== current) return;
      const key = `${engine}:${device}`;
      if (speaker?.key !== key) {
        dropSpeaker();
        const from = { key, system: spec.system, streaming: Boolean(spec.streams) };
        if (spec.system) {
          from.port = createSystemSpeaker((msg) => receive(from, msg));
        } else {
          from.port = new Worker(new URL(`${spec.worker}-worker.js`, base), { type: "module" });
          from.port.onmessage = ({ data }) => receive(from, data);
          from.port.onerror = (event) => receive(from, { type: "error", message: event.message || "Cannot start the voice worker." });
        }
        speaker = from;
        await from.port.postMessage({ type: "load", device, voice: job.voice });
      } else if (speaker.ready) {
        say(job, speaker.port);
      }
    } catch (error) {
      finish(job, "error", error.message);
    }
  }
  return { play, stop, dispose() {
    stop();
    dropSpeaker();
  } };
}

// src/settings.js
var PARTS = [
  ["listening", "Listening", "mic"],
  ["voice", "Voice", "speaker"],
  ["talker", "Talker", "chat"],
  ["tasks", "Task handling", "tasks"],
  ["where", "Where speech runs", "host"]
];
var SETUP = [["hosts", "Hosts", "host"], ["models", "Models", "box"], ["keys", "API keys", "key"], ["timings", "Timings", "clock"]];
var PAUSES = [[1500, "Answer fast"], [3e3, "Balanced"], [5e3, "Wait for me"]];
var ICONS2 = {
  back: "M15 6l-6 6 6 6",
  close: "M6 6l12 12M18 6L6 18",
  next: "M9 6l6 6-6 6",
  down: "M6 9l6 6 6-6",
  play: "M7 5v14l12-7z",
  stop: "M7 7h10v10H7z",
  check: "M5 12.5l4.5 4.5L19 7.5",
  info: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0zM12 11v5m0-8h.01",
  search: "M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM20 20l-4.8-4.8",
  mic: "M12 4a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V7a3 3 0 0 0-3-3zM6 11a6 6 0 0 0 12 0M12 17v3",
  speaker: "M5 10v4h3l4 4V6L8 10zM16 9a4 4 0 0 1 0 6M18.5 6.5a7.5 7.5 0 0 1 0 11",
  chat: "M5 5h14v10H9l-4 4z",
  tasks: "M5 6h3M5 12h3M5 18h3M11 6h8M11 12h8M11 18h8",
  host: "M4 5h16v10H4zM9 19h6M12 15v4",
  box: "M4 8l8-4 8 4v8l-8 4-8-4zM4 8l8 4 8-4M12 12v8",
  key: "M14 10a4 4 0 1 0-1 2.6L20 20M17 17l2-2",
  clock: "M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16zM12 8v4l3 2",
  wrench: "M14.5 6.5a4 4 0 0 0 5 5L13 18a2.1 2.1 0 0 1-3-3l6.5-6.5zM4 20l5-5"
};
var firstAudio = (n) => n < 1e3 ? `${n} ms` : n < 1e4 ? `${(n / 1e3).toFixed(1)} s` : `${Math.round(n / 1e3)} s`;
var ms = (n) => `${n} ms`;
var decimal = (n) => n.toFixed(2);
var speed = (n) => `${decimal(n)}\xD7`;
var modelSize = (n) => n >= 1e9 ? `${(n / 1e9).toFixed(2)} GB` : `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)} MB`;
function createSettingsSheet(pocket, prefs) {
  const { html, useState, useEffect, useLayoutEffect, useRef, Switch } = pocket;
  const preview = createSamplePlayer();
  const icon2 = (name) => html`<svg aria-hidden="true" viewBox="0 0 24 24"><path d=${ICONS2[name]} /></svg>`;
  const heading = (label) => html`<h5 class="vcp-label">${label}</h5>`;
  const STT_GROUPS = [
    "Built in",
    "Parakeet and Canary",
    "Moonshine",
    "Whisper",
    "Large models, GPU",
    "No punctuation",
    "Other languages"
  ];
  const ONE_LANGUAGE = /\b(Arabic|French|Korean|Japanese|Mandarin|Chinese|Norwegian|German|Persian|Sundanese|Kannada|Russian|Hindi|Polish)\b/;
  function sttGroup(id, stt) {
    if (stt.dictation) return "Built in";
    if (/^(Parakeet|Phonon-2|Canary|Nemotron)/.test(stt.label)) return "Parakeet and Canary";
    if (ONE_LANGUAGE.test(stt.label) || stt.language) return "Other languages";
    if (/no punctuation/.test(stt.label)) return "No punctuation";
    if (/^Moonshine/.test(stt.label)) return "Moonshine";
    if (/Whisper/.test(stt.label)) return "Whisper";
    return "Large models, GPU";
  }
  function ttsGroup(id, tts) {
    if (tts.system) return "Built in";
    if (/GB/.test(tts.size) || /WebGPU only/.test(tts.label)) return "Large models, best on a GPU";
    return "Small and fast";
  }
  const TTS_GROUPS = ["Built in", "Small and fast", "Large models, best on a GPU"];
  const LANGUAGE = /English|languages|multilingual|Arabic|French|Korean|Japanese|Mandarin|Chinese|Norwegian|German|Persian|Sundanese|Kannada|Russian|Hindi|Polish|Spanish/;
  function facts(entry) {
    let name = entry.label;
    let extras = [];
    const inside = name.match(/^(.*?)\s*\((.*)\)\s*$/);
    if (inside) [name, extras] = [inside[1], inside[2].split(/,\s*/)];
    if (name.includes(" \xB7 ")) {
      const [first, ...rest] = name.split(" \xB7 ");
      name = first;
      extras.push(...rest);
    }
    const runs = entry.gpuOnly || /\bGPU only\b/.test(entry.label) ? "GPU only" : entry.cpuOnly || /\bCPU only\b/.test(entry.label) ? "CPU only" : "";
    const languages = [];
    const other = [];
    for (const extra of extras) {
      if (/^(Web)?GPU only$|^CPU only$/.test(extra)) continue;
      (LANGUAGE.test(extra) ? languages : other).push(extra);
    }
    if (!languages.length) {
      const named = name.match(ONE_LANGUAGE);
      if (named) languages.push(named[1]);
      else if (/\.en\b|English/.test(name)) languages.push("English");
    }
    return { name, runs, languages: languages.join(", "), other };
  }
  const modelItems = (models, group, groups) => Object.entries(models).map(([id, entry]) => {
    const item = { id, entry, group: group(id, entry), facts: facts(entry) };
    item.search = `${entry.label} ${entry.short} ${entry.size} ${item.group} ${item.facts.languages} ${item.facts.runs}`.toLowerCase();
    return item;
  }).sort((a, b) => groups.indexOf(a.group) - groups.indexOf(b.group));
  const STT_ITEMS = modelItems(STT, sttGroup, STT_GROUPS);
  const TTS_ITEMS = modelItems(TTS, ttsGroup, TTS_GROUPS);
  const section = (label, ...content) => html`<section class="vcp-section">${heading(label)}${content}</section>`;
  const hint = (text) => html`<div class="vcp-hint">${text}</div>`;
  const badge = (label, tone = "") => html`<span class=${`vcp-badge ${tone}`}>${label}</span>`;
  const card = (...rows) => html`<div class="vcp-card">${rows}</div>`;
  const stack = (...fields) => html`<div class="vcp-stack">${fields}</div>`;
  const grid = (...fields) => html`<div class="vcp-grid">${fields}</div>`;
  const field = (label, control) => html`<label class="vcp-field"><span>${label}</span>${control}</label>`;
  const rowText = (title, sub) => html`<div class="vcp-row-text">
        <div class="vcp-title">${title}</div>
        ${sub && html`<div class="vcp-sub">${sub}</div>`}
    </div>`;
  const row = (title, sub, control, dot) => html`<div class="vcp-row">
        ${dot && html`<span class=${`vcp-dot ${dot}`} aria-hidden="true"></span>`}
        ${rowText(title, sub)}${control}
    </div>`;
  const cell = (kind, engine, host) => html`<div class="vcp-cell">
        <div class="vcp-sub">${kind}</div>
        <div>${engine}</div>
        <div class="vcp-cell-host vcp-sub"><span class="vcp-dot" aria-hidden="true"></span>${host}</div>
    </div>`;
  const note = (text) => html`<p class="vcp-note">${icon2("info")}${text}</p>`;
  const switchFor = (label, on, onChange, disabled = false) => html`
        <span class="vcp-switch-target">
            <${Switch} on=${on} label=${label} onChange=${onChange} disabled=${disabled} />
        </span>`;
  const option = ([id, name]) => html`<option key=${id} value=${id}>${name}</option>`;
  const options = (choices) => {
    if (!choices.some((choice) => choice[2])) return choices.map(option);
    const groups = /* @__PURE__ */ new Map();
    for (const choice of choices) {
      const group = choice[2] ?? "";
      if (!groups.has(group)) groups.set(group, []);
      groups.get(group).push(choice);
    }
    return [...groups].map(([group, list]) => group ? html`<optgroup key=${group} label=${group}>${list.map(option)}</optgroup>` : list.map(option));
  };
  const pick = (label, value, choices, change, disabled = false) => html`
        <select class="vcp-pick" aria-label=${label} value=${value} disabled=${disabled}
            title=${choices.find(([id]) => String(id) === String(value))?.[1]}
            onChange=${(event) => change?.(event.currentTarget.value)}>
            ${options(choices)}
        </select>`;
  const range = (label, value, [min, max, step], change, show, disabled = false) => html`
        <div class="vcp-range">
            <input type="range" min=${min} max=${max} step=${step} value=${value} aria-label=${label}
                aria-valuetext=${show(value)} data-no-swipe disabled=${disabled}
                onInput=${(event) => change?.(Number(event.currentTarget.value))} />
            <output aria-hidden="true">${show(value)}</output>
        </div>`;
  const segments = (label, name, choices, value, change) => html`
        <div class=${`vcp-segments ${name}`} role="radiogroup" aria-label=${label}>
            ${choices.map(([id, text, disabled = false]) => html`<label key=${id}>
                <input type="radio" name=${name} value=${id} checked=${id === value} disabled=${disabled}
                    onChange=${() => change?.(id)} />
                <span>${text}</span>
            </label>`)}
        </div>`;
  const unavailableButton = (label) => html`<button type="button" class="button" disabled>${label}</button>`;
  const OS = { windows: "Windows", macos: "macOS", linux: "Linux" };
  const GPU_PATH = { windows: "DirectML", macos: "CoreML", linux: "CUDA" };
  const runnerSub = (runner) => [
    "Runner",
    OS[runner.os] ?? runner.os,
    GPU_PATH[runner.os],
    runner.online ? runner.away ? "away" : "online" : "offline"
  ].filter(Boolean).join(" \xB7 ");
  const runnerDot = (runner) => runner.online && !runner.away ? "" : "off";
  let runnerList = [];
  let runnersLoaded = null;
  function loadRunners(update) {
    runnersLoaded ??= fetch("/api/runners", { credentials: "same-origin" }).then((res) => res.ok ? res.json() : []).then((list) => runnerList = Array.isArray(list) ? list : []).catch(() => runnerList = []);
    runnersLoaded.then(() => update?.(runnerList));
  }
  const where = (runners) => html`<div class="vcp-where-list" role="radiogroup" aria-label="Where speech runs">
        ${[
    { id: "auto", title: "Auto", sub: "The best one online, then this browser", disabled: true },
    { id: "browser", title: "This browser", sub: "On this device: works everywhere, slower on a phone" },
    { id: "server", title: "Pi Pocket server", sub: "opti-nohj \xB7 no GPU", disabled: true, dot: "off" },
    ...runners.map((r) => ({ id: `runner:${r.id}`, title: r.name, sub: runnerSub(r), disabled: true, dot: runnerDot(r) })),
    { id: "cloud", title: "Cloud", sub: "Needs an API key", disabled: true, dot: "off" }
  ].map((o) => html`<label key=${o.id} class=${`vcp-where-row${o.disabled ? " disabled" : ""}`}>
            <input type="radio" name="vcp-where" value=${o.id} checked=${o.id === "browser"} disabled=${o.disabled} />
            ${o.dot !== void 0 && html`<span class=${`vcp-dot ${o.dot}`} aria-hidden="true"></span>`}
            ${rowText(o.title, o.sub)}
        </label>`)}
    </div>`;
  function hosts(runners) {
    const hostSwitch = (host, on = false) => switchFor(`${host} serves calls`, on, void 0, true);
    return [
      note("Coming with the speech host."),
      html`<p>The machines that can run speech for calls. ${badge("Owner", "owner")}</p>`,
      section("Hosts", card(
        row("This browser", "Local speech engines", badge("Always"), ""),
        row("Pi Pocket server", "opti-nohj \xB7 no GPU \xB7 6 cores", hostSwitch("Pi Pocket server"), "off"),
        ...runners.map((r) => row(r.name, runnerSub(r), hostSwitch(r.name), runnerDot(r)))
      )),
      section("Default host for Auto", card(stack(
        pick("Default host", "browser", [
          ["browser", "This browser only"],
          ...runners.map((r) => [`runner:${r.id}`, `${r.name}, then this browser`])
        ], void 0, true),
        field("Calls at the same time on one host", range("Calls at the same time", 4, [1, 8, 1], void 0, String, true))
      )))
    ];
  }
  function keys() {
    return [
      note("Coming with the speech host."),
      html`<p>Cloud voices and speech to text. Keys stay on the server. ${badge("Owner", "owner")}</p>`,
      section("Services", card(
        ...[
          ["Cartesia", "Voice \xB7 fast first audio"],
          ["ElevenLabs", "Voice"],
          ["Deepgram", "Speech to text, with turn end"],
          ["OpenAI", "Voice, speech to text"],
          ["Google Cloud", "Voice (Chirp 3 HD), speech to text"]
        ].map(([title, sub]) => row(title, sub, unavailableButton("Add key")))
      )),
      section("When a local engine fails", card(
        row(
          "Ask before a call uses the cloud",
          "When the next engine in the list is in the cloud",
          switchFor("Ask before using the cloud", true, void 0, true)
        )
      ))
    ];
  }
  return function Settings({ close }) {
    const [data, setData] = useState(prefs.get);
    const [sampleView, setSampleView] = useState({ key: "", status: "idle", message: "" });
    const [cached, setCached] = useState(null);
    const [storageError, setStorageError] = useState("");
    const [removing, setRemoving] = useState(null);
    const [more, setMore] = useState(() => /* @__PURE__ */ new Set());
    const [tips, setTips] = useState(() => /* @__PURE__ */ new Set());
    const [active, setActive] = useState(PARTS[0][0]);
    const [picker, setPicker] = useState(null);
    const [query, setQuery] = useState("");
    const cleanup = useRef(null);
    const [runners, setRunners] = useState(runnerList);
    useEffect(() => loadRunners(setRunners), []);
    const [sysVoices, setSysVoices] = useState([]);
    useEffect(() => {
      systemVoices().then((list) => setSysVoices(list.map((v) => [v.name, `${v.name} \xB7 ${v.lang}${v.localService ? "" : " \xB7 online"}`])));
    }, []);
    const root = useRef(null);
    const body = useRef(null);
    const index = useRef(null);
    const search = useRef(null);
    const openers = useRef({});
    const lastPicker = useRef(null);
    const jumping = useRef(false);
    const scrollEnd = useRef(0);
    const live = useRef({});
    live.current = { picker, tips };
    const { settings: s, models: talkers, sample, prefsError, modelsError } = data;
    const set = (key, value) => prefs.set({ [key]: value });
    const talker = resolveTalker(s.talkerModel, talkers);
    useEffect(() => {
      const unsubscribe = prefs.subscribe(setData);
      setData(prefs.get());
      let showing = true;
      cleanup.current = prefs.refresh().then(() => cleanupModelCache(prefs.get().settings)).catch((error) => {
        console.warn("Cannot clean the voice model cache:", error);
      });
      Promise.resolve(cleanup.current).then(listCachedModels).then((result) => {
        if (showing) setCached(result);
      }, (error) => {
        if (showing) setStorageError(`Cannot read cached models: ${error.message}`);
      });
      prefs.loadModels();
      return () => {
        showing = false;
        clearTimeout(scrollEnd.current);
        unsubscribe();
        preview.stop();
        prefs.flush();
      };
    }, []);
    useEffect(() => {
      if (sample) preview.dispose();
    }, [sample]);
    useEffect(() => {
      function escape(event) {
        const sheet = root.current?.closest('[role="dialog"]') ?? root.current;
        if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.keyCode === 229 || !sheet?.contains(document.activeElement)) return;
        if (live.current.picker) setPicker(null);
        else if (live.current.tips.size) setTips(/* @__PURE__ */ new Set());
        else return;
        event.stopPropagation();
        event.preventDefault();
      }
      window.addEventListener("keydown", escape, true);
      return () => window.removeEventListener("keydown", escape, true);
    }, []);
    useLayoutEffect(() => {
      if (picker) search.current?.focus({ preventScroll: true });
      else if (lastPicker.current) openers.current[lastPicker.current]?.focus({ preventScroll: true });
      lastPicker.current = picker;
    }, [picker]);
    useEffect(() => {
      const nav = index.current;
      const link = nav?.querySelector('[aria-current="location"]');
      if (!link || nav.scrollWidth <= nav.clientWidth) return;
      const left = link.offsetLeft - (nav.clientWidth - link.offsetWidth) / 2;
      nav.scrollTo({ left, behavior: reduceMotion() ? "auto" : "smooth" });
    }, [active]);
    const ORDER = [...PARTS, ...SETUP].map(([id]) => id);
    const reduceMotion = () => globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    function spy() {
      const box = body.current;
      if (!box) return;
      if (jumping.current !== false) {
        if (Math.abs(box.scrollTop - jumping.current) > 1) return;
        jumping.current = false;
        return;
      }
      let current = ORDER[0];
      if (box.scrollTop + box.clientHeight >= box.scrollHeight - 2) current = ORDER.at(-1);
      else {
        const line = box.getBoundingClientRect().top + 96;
        for (const id of ORDER) {
          const section2 = box.querySelector(`#vcp-p-${id}`);
          if (section2 && section2.getBoundingClientRect().top <= line) current = id;
        }
      }
      setActive(current);
    }
    function jump(event, id) {
      event.preventDefault();
      const box = body.current;
      const section2 = box?.querySelector(`#vcp-p-${id}`);
      if (!section2) return;
      const top = Math.max(0, Math.min(section2.offsetTop - 16, box.scrollHeight - box.clientHeight));
      setActive(id);
      clearTimeout(scrollEnd.current);
      if (Math.abs(box.scrollTop - top) > 1) {
        jumping.current = top;
        scrollEnd.current = setTimeout(() => {
          jumping.current = false;
        }, 1e3);
      }
      box.scrollTo({ top, behavior: reduceMotion() ? "auto" : "smooth" });
      section2.querySelector(":is(h3, h4)")?.focus({ preventScroll: true });
    }
    const flip = (setter, id) => setter((list) => {
      const next = new Set(list);
      if (!next.delete(id)) next.add(id);
      return next;
    });
    const tipButton = (id, label) => html`<button type="button" class="vcp-tip" aria-label=${`About ${label}`}
            aria-expanded=${tips.has(id) ? "true" : "false"} aria-controls=${`vcp-tip-${id}`}
            onClick=${() => flip(setTips, id)}>${icon2("info")}</button>`;
    const tipNote = (id, text) => html`<p class="vcp-hint vcp-tip-note" id=${`vcp-tip-${id}`} role="status">
            ${tips.has(id) ? text : ""}</p>`;
    const labelTip = (id, label) => html`<div class="vcp-tip-row">
            <span class="vcp-field-label">${label}</span>${tipButton(id, label)}
        </div>`;
    const tipField = (id, label, control, text) => html`<div class="vcp-field">
            ${labelTip(id, label)}${control}${tipNote(id, text)}
        </div>`;
    const tipRow = (id, title, sub, control, text) => html`<div class="vcp-row">
            <div class="vcp-row-text">
                <div class="vcp-title">${title}</div>
                ${sub && html`<div class="vcp-sub">${sub}</div>`}
                ${tipNote(id, text)}
            </div>
            ${tipButton(id, title)}${control}
        </div>`;
    const fold = (id, label, sub, content) => html`
            <button type="button" class="vcp-more" aria-expanded=${more.has(id) ? "true" : "false"}
                aria-controls=${`vcp-more-${id}`} onClick=${() => flip(setMore, id)}>
                ${icon2("down")}<span class="vcp-more-label">${label}</span><span class="vcp-more-sub">${sub}</span>
            </button>
            <div class="vcp-more-body" id=${`vcp-more-${id}`} hidden=${!more.has(id)}>${more.has(id) && content}</div>`;
    const select = (key, label, choices) => pick(
      label,
      s[key],
      choices,
      (value) => set(key, typeof s[key] === "number" ? Number(value) : value)
    );
    const toggle = (key, label) => switchFor(label, s[key], () => set(key, !s[key]));
    const slide = (key, label, show, units = 1) => range(
      label,
      s[key] * units,
      RANGES[key].map((n) => n * units),
      (value) => set(key, value / units),
      show
    );
    const voiceChoices = {
      kokoro: VOICES.map((id) => [id, voiceLabel(id)]),
      system: [["", "The default voice"], ...sysVoices]
    }[s.ttsEngine] ?? TTS_ENGINES[s.ttsEngine].voices;
    const voice = select(VOICE_KEY[s.ttsEngine], "Voice", voiceChoices);
    const sttItems = STT_ITEMS.filter(({ id, entry }) => !entry.dictation || dictationAvailable() || s.sttModel === id);
    const onPage = (part2) => part2 === "stt" ? !STT[s.sttModel].dictation : !TTS[s.ttsEngine].system;
    const model = pick(
      "Talker model",
      talker,
      (talkers.length ? talkers : [talker]).map((id) => [id, talkerLabel(id)]),
      (id) => set("talkerModel", id),
      !talkers.length
    );
    const pauseNote = s.smartTurn ? `Smart Turn decides if you are done. If it is not sure, Pi waits up to ${s.fallbackMs / 1e3} s.` : `Smart Turn is off. Pi waits for ${ms(s.silenceMs)} of quiet.`;
    const modelError = modelsError && html`<p class="vcp-inline-error" role="status">${modelsError}</p>`;
    const sampleBusy = (key) => sampleView.key === key && (sampleView.status === "loading" || sampleView.status === "playing");
    function playSample(key, engine) {
      if (sample && engine === s.ttsEngine) return sample();
      void preview.play({ ...s, ttsEngine: engine }, (status, message) => setSampleView({ key, status, message }));
    }
    function sampleRow() {
      const { status, message } = sampleView.key === "main" ? sampleView : { status: "idle", message: "" };
      const busy = !sample && sampleBusy("main");
      const label = !busy ? "Play sample" : status === "playing" ? "Playing" : `Loading\u2026${message ? ` ${message}` : ""}`;
      return [
        row("Hear a sample", `\u201C${SAMPLE_TEXT}\u201D`, html`
                    <button type="button" class="button" disabled=${busy} onClick=${() => playSample("main", s.ttsEngine)}>
                        ${!busy && icon2("play")}<span aria-live="polite">${label}</span></button>`),
        !sample && status === "error" && html`<p class="vcp-inline-error" role="status">${message}</p>`
      ];
    }
    async function removeModel(id) {
      setRemoving(id);
      setStorageError("");
      try {
        await removeCachedModel(id);
        setCached(await listCachedModels());
      } catch (error) {
        setStorageError(`Cannot remove the model: ${error.message}`);
      } finally {
        setRemoving(null);
      }
    }
    function models() {
      return [
        html`<p>Models download when you first use them. This browser removes models you have not used for 24 hours, except the selected models.</p>`,
        cached?.limited && note("Some browser storage is unavailable. A model may need to download again."),
        storageError && html`<p class="vcp-inline-error" role="status">${storageError}</p>`,
        section("This browser", card(
          !cached && !storageError && hint("Checking cached models\u2026"),
          cached && !cached.items.length && hint("There are no cached models."),
          ...(cached?.items ?? []).map(({ id, label, bytes }) => row(label, modelSize(bytes), html`
                        <button type="button" class="button" aria-label=${`Remove ${label}`} disabled=${removing !== null}
                            onClick=${() => void removeModel(id)}>${removing === id ? "Removing\u2026" : "Remove"}</button>`))
        ))
      ];
    }
    function timings() {
      return [
        html`<p>See the time from when you stop talking to when you hear Pi.</p>`,
        section("Timings", card(
          row(
            "Save turn timings",
            "Times and engine names only, never audio or words",
            toggle("saveTimings", "Save turn timings")
          ),
          row("Show timings in the call", "Open Diagnostics by default", toggle("showTimings", "Show timings in the call"))
        ))
      ];
    }
    const PICKERS = {
      stt: { title: "Speech to text", noun: "models", one: "model", key: "sttModel", items: () => sttItems },
      tts: { title: "Voice engine", noun: "engines", one: "engine", key: "ttsEngine", items: () => TTS_ITEMS }
    };
    const metaOf = (kind, { entry, facts: f }) => [
      f.languages,
      entry.size,
      f.runs,
      kind === "tts" && entry.firstAudioMs !== void 0 && `first audio ${firstAudio(entry.firstAudioMs)} on Monolith's GPU`
    ].filter(Boolean).join(" \xB7 ");
    function pickerButton(kind) {
      const spec = PICKERS[kind];
      const item = spec.items().find(({ id }) => id === s[spec.key]);
      return html`<button type="button" class="vcp-pickbtn" aria-haspopup="dialog"
                aria-expanded=${picker === kind ? "true" : "false"} aria-labelledby=${`vcp-l-${kind} vcp-n-${kind}`}
                aria-describedby=${`vcp-d-${kind}`} ref=${(el) => {
        openers.current[kind] = el;
      }}
                onClick=${() => {
        setQuery("");
        setPicker(kind);
      }}>
                <span class="vcp-pickbtn-text">
                    <span class="vcp-pickbtn-name" id=${`vcp-n-${kind}`}>${item.facts.name}</span>
                    <span class="vcp-pickbtn-meta" id=${`vcp-d-${kind}`}>${[...item.facts.other, metaOf(kind, item)].filter(Boolean).join(" \xB7 ")}</span>
                </span>
                <span class="vcp-pickbtn-count">${spec.items().length} ${spec.noun}</span>${icon2("next")}
            </button>`;
    }
    function modelRow(kind, item) {
      const { id, entry, facts: f } = item;
      const chosen = s[PICKERS[kind].key] === id;
      const playing = sampleBusy(`eng:${id}`);
      return html`<tr key=${id} class=${chosen ? "vcp-chosen" : ""}>
                <td class="vcp-m-name">
                    <button type="button" class="vcp-m-pick" aria-pressed=${chosen ? "true" : "false"}
                        onClick=${() => set(PICKERS[kind].key, id)}>
                        <span class="vcp-m-mark" aria-hidden="true">${chosen && icon2("check")}</span>
                        <span class="vcp-m-title">${f.name}</span>
                    </button>
                    ${f.other.length > 0 && html`<span class="vcp-m-meta">${f.other.join(" \xB7 ")}</span>`}
                    <span class="vcp-m-meta vcp-m-narrow">${[f.languages, entry.size, f.runs].filter(Boolean).join(" \xB7 ")}</span>
                </td>
                <td class="vcp-m-size">${entry.size}</td>
                <td class="vcp-m-lang">${f.languages || "\u2014"}</td>
                <td class="vcp-m-runs">${f.runs || (entry.dictation || entry.system ? "Built in" : "CPU or GPU")}</td>
                ${kind === "tts" && html`
                    <td class="vcp-m-first">${entry.firstAudioMs !== void 0 && firstAudio(entry.firstAudioMs)}</td>
                    <td class="vcp-m-play">
                        <button type="button" class=${`vcp-icon${playing ? " vcp-on" : ""}`}
                            aria-label=${playing ? `Stop the sample of ${entry.short}` : `Play a sample of ${entry.short}`}
                            onClick=${() => playing ? preview.stop() : playSample(`eng:${id}`, id)}>${icon2(playing ? "stop" : "play")}</button>
                    </td>`}
            </tr>`;
    }
    function trap(event) {
      if (event.key !== "Tab") return;
      const items = [...event.currentTarget.querySelectorAll("button:not(:disabled), input:not(:disabled)")];
      const edge = event.shiftKey ? items[0] : items.at(-1);
      if (document.activeElement !== edge) return;
      event.preventDefault();
      (event.shiftKey ? items.at(-1) : items[0]).focus();
    }
    function pickerSheet(kind) {
      const spec = PICKERS[kind];
      const all = spec.items();
      const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
      const found = all.filter((item) => words.every((word) => item.search.includes(word)));
      const groups = /* @__PURE__ */ new Map();
      for (const item of found) {
        if (!groups.has(item.group)) groups.set(item.group, []);
        groups.get(item.group).push(item);
      }
      const columns = kind === "tts" ? 6 : 4;
      const status = sampleView.key.startsWith("eng:") && sampleView.status !== "idle" && sampleView;
      const statusText = status && `${TTS[status.key.slice(4)]?.short}: ${status.status === "loading" ? `loading\u2026${status.message ? ` ${status.message}` : ""}` : status.status === "playing" ? "playing" : status.message}`;
      return html`<div class="vcp-picker-layer">
                <div class="vcp-scrim" aria-hidden="true" onClick=${() => setPicker(null)}></div>
                <section class="vcp-picker" role="dialog" aria-modal="true" aria-labelledby="vcp-picker-title" onKeyDown=${trap}>
                    <div class="vcp-grab" aria-hidden="true"></div>
                    <header class="vcp-picker-head">
                        <h3 id="vcp-picker-title">${spec.title}</h3>
                        <button type="button" class="button vcp-primary" onClick=${() => setPicker(null)}>Done</button>
                    </header>
                    <div class="vcp-picker-tools">
                        <label class="vcp-search">${icon2("search")}
                            <input type="search" ref=${search} value=${query} placeholder=${`Search ${all.length} ${spec.noun}`}
                                aria-label=${`Search ${spec.noun}`} aria-describedby="vcp-picker-count" autocomplete="off"
                                onInput=${(event) => setQuery(event.currentTarget.value)} />
                        </label>
                        <p class="vcp-hint" id="vcp-picker-count" aria-live="polite">
                            ${words.length ? `${found.length} of ${all.length} ${spec.noun}` : `${all.length} ${spec.noun}`}</p>
                    </div>
                    <div class="vcp-picker-list">
                        ${found.length ? html`<table class=${`vcp-models vcp-models-${kind}`}>
                            <caption class="vcp-visually-hidden">${spec.title}: choose one</caption>
                            <thead><tr>
                                <th scope="col">${kind === "stt" ? "Model" : "Engine"}</th>
                                <th scope="col" class="vcp-m-size">Download</th>
                                <th scope="col" class="vcp-m-lang">Languages</th>
                                <th scope="col" class="vcp-m-runs">Runs on</th>
                                ${kind === "tts" && html`<th scope="col" class="vcp-m-first">First audio</th>
                                    <th scope="col" class="vcp-m-play"><span class="vcp-visually-hidden">Sample</span></th>`}
                            </tr></thead>
                            ${[...groups].map(([group, list]) => html`<tbody key=${group}>
                                <tr class="vcp-m-group"><th scope="colgroup" colSpan=${columns}>${group} <span>${list.length}</span></th></tr>
                                ${list.map((item) => modelRow(kind, item))}
                            </tbody>`)}
                        </table>` : html`<div class="vcp-empty">
                            <p class="vcp-title">No ${spec.one} matches “${query.trim()}”</p>
                            <button type="button" class="button" onClick=${() => {
        setQuery("");
        search.current?.focus();
      }}>Clear the search</button>
                        </div>`}
                    </div>
                    <footer class="vcp-picker-foot">
                        ${kind === "tts" ? [
        html`<p class="vcp-hint">First audio: measured once on Monolith's GPU (RTX 3080 Ti, WebGPU). A phone is slower. No time: not measured on the GPU.</p>`,
        html`<p class="vcp-hint">A sample of an engine that is not on this device downloads it first.</p>`,
        html`<p class=${`vcp-hint${status?.status === "error" ? " vcp-inline-error" : ""}`} role="status">${statusText}</p>`
      ] : html`<p class="vcp-hint">${STT[s.sttModel].dictation ? "Pi Pocket's dictation: Google in Chrome, this computer's own model in the desktop app." : "Runs in this browser. Moonshine is fastest. Parakeet and the larger Whisper models are more accurate and need a GPU."}</p>`}
                    </footer>
                </section>
            </div>`;
    }
    function taskHandling() {
      const T = TASK_SETTINGS;
      const preset = taskPreset(s);
      const choice = (key, toValue = (v) => v) => {
        const { label, choices, notes } = T[key];
        return stack(tipField(
          key,
          label,
          pick(label, String(s[key]), Object.entries(choices), (v) => set(key, toValue(v))),
          notes[String(s[key])]
        ));
      };
      const flag = (key) => tipRow(key, T[key].label, "", toggle(key, T[key].label), T[key].note);
      const noSide = s.sideCap === 0;
      return card(
        stack(
          html`<div class="vcp-title">Preset</div>`,
          segments(
            "Preset",
            "vcp-task-preset",
            Object.entries(TASK_PRESETS).map(([id, p]) => [id, p.label]),
            preset,
            (id) => prefs.set({ ...TASK_PRESETS[id].values })
          ),
          hint(preset ? TASK_PRESETS[preset].note : "Custom: your own mix. A preset sets every choice below.")
        ),
        choice("routing"),
        flag("together"),
        stack(tipField(
          "sideCap",
          T.sideCap.label,
          pick(T.sideCap.label, String(s.sideCap), Object.entries(T.sideCap.choices), (v) => set("sideCap", Number(v))),
          T.sideCap.note
        )),
        !noSide && choice("queue", (v) => v === "true"),
        !noSide && flag("split"),
        !noSide && flag("mergeCheck"),
        !noSide && choice("sideUpdates"),
        !noSide && choice("sideStart"),
        !noSide && (s.sideStart === "fresh" || s.sideStart === "handoff") && stack(field(
          "Model of a new side session",
          pick(
            "Model of a new side session",
            s.sideModel,
            [["", "The main session's model"], ...talkers.map((id) => [id, talkerLabel(id)])],
            (id) => set("sideModel", id)
          )
        )),
        stack(hint("A call reads these when it starts. Ending the call resets its side tasks, queue, and work items; the side sessions stay in your list with their branches."))
      );
    }
    const partHead = (id, title, name, runs, level = 3) => html`<div class="vcp-part-head">
            ${icon2(name)}
            ${level === 3 ? html`<h3 id=${`vcp-h-${id}`} tabIndex="-1">${title}</h3>` : html`<h4 id=${`vcp-h-${id}`} tabIndex="-1">${title}</h4>`}
            ${runs && html`<span class="vcp-runs"><span class="vcp-dot" aria-hidden="true"></span>${runs}</span>`}
        </div>`;
    const part = (id, title, name, runs, ...content) => html`<section class="vcp-part" id=${`vcp-p-${id}`}
            aria-labelledby=${`vcp-h-${id}`}>${partHead(id, title, name, runs)}${content}</section>`;
    function page() {
      return [
        html`<p class="vcp-intro">Talk with Pi in a session: your words go to the session, and a fast model
                    speaks for it. A new call uses these settings.</p>`,
        card(
          row("Your next call", "What each part will use on this device", badge("This browser")),
          html`<div class="vcp-engines">
                        ${cell("Listening", s.smartTurn ? "Silero + Smart Turn" : "Silero + silence timer", "This browser")}
                        ${cell("Speech to text", STT[s.sttModel].short, onPage("stt") ? `This browser \xB7 ${DEVICES[s.sttDevice]}` : "The browser's dictation")}
                        ${cell("Voice", `${TTS[s.ttsEngine].short}`, onPage("tts") ? `This browser \xB7 ${DEVICES[s.ttsDevice]}` : "The browser's voices")}
                        ${cell("Talker", talkerLabel(talker), "Server \xB7 codex-lb")}
                    </div>`
        ),
        part("listening", "Listening", "mic", "This browser", card(
          stack(html`<div class="vcp-field">
                        <div class="vcp-tip-row"><span class="vcp-field-label" id="vcp-l-stt">Speech to text</span>
                            ${tipButton("stt", "Speech to text")}</div>
                        ${pickerButton("stt")}
                        ${tipNote("stt", STT[s.sttModel].dictation ? "Pi Pocket's dictation: Google in Chrome, this computer's own model in the desktop app." : "Runs in this browser. Moonshine is fastest. Parakeet and the larger Whisper models are more accurate and need a GPU.")}
                    </div>`),
          stack(
            html`<div class="vcp-tip-row"><span class="vcp-title">When you pause</span>${tipButton("pause", "When you pause")}</div>`,
            segments("When you pause", "vcp-pause", PAUSES, s.fallbackMs, (n) => set("fallbackMs", n)),
            tipNote("pause", pauseNote)
          ),
          row(
            "Talking over Pi stops it",
            "Pi keeps only the words you heard",
            toggle("bargeIn", "Talking over Pi stops it")
          ),
          fold("listening", "More for listening", "Voice detection \xB7 turn end \xB7 device \xB7 start early", [
            stack(
              html`<div class="vcp-more-title">Voice detection</div>`,
              field("Speech threshold", slide("threshold", "Speech threshold", decimal)),
              grid(
                field("Speech starts after", slide("startFrames", "Speech starts after", ms, FRAME_MS)),
                field("Speech stops after", slide("stopFrames", "Speech stops after", ms, FRAME_MS))
              )
            ),
            row("Smart Turn", "Use Smart Turn to decide when you are done", toggle("smartTurn", "Smart Turn")),
            stack(
              html`<div class="vcp-more-title">Turn end</div>`,
              field("Done when sure above", slide("turnProbability", "Done when sure above", decimal)),
              grid(
                field("If not sure, end anyway after", slide("fallbackMs", "If not sure, end anyway after", ms)),
                field("Silence timer (without Smart Turn)", slide("silenceMs", "Silence timer", ms))
              )
            ),
            stack(field("Speech to text device", select("sttDevice", "Speech to text device", Object.entries(DEVICES)))),
            row("Start early", "When you pause, transcribe and start the reply before the turn ends", toggle("startEarly", "Start early"))
          ])
        )),
        part("voice", "Voice", "speaker", "This browser", card(
          stack(
            html`<div class="vcp-field"><span class="vcp-field-label" id="vcp-l-tts">Engine</span>${pickerButton("tts")}</div>`,
            field("Voice", voice)
          ),
          stack(html`<div class="vcp-title">Speed</div>`, slide("speed", "Speed", speed)),
          sampleRow(),
          fold("voice", "More for the voice", "Device \xB7 first phrase cut", stack(grid(
            field("Device", select("ttsDevice", "Voice device", Object.entries(DEVICES))),
            field("First phrase cut", select("firstCut", "First phrase cut", Object.entries(CUTS)))
          )))
        )),
        part("talker", "Talker", "chat", "Server \xB7 codex-lb", card(
          stack(
            field("Model", model),
            modelError,
            tipField(
              "thinking",
              "Thinking",
              select("talkerThinking", "Talker thinking", Object.entries(THINKING)),
              "The fast model that speaks for the session. Off is fastest; the session keeps its own model and does the hard work."
            )
          ),
          stack(tipField(
            "nudge",
            "Check in when it is quiet",
            select("nudge", "Check in when it is quiet", Object.entries(NUDGES)),
            "A short fixed line, no model: \u201CI'm here whenever you're ready.\u201D"
          )),
          fold("talker", "More for the talker", "Longest answer \xB7 turns of history", stack(grid(
            field("Longest answer", select("maxTokens", "Longest answer", TOKEN_LIMITS.map((n) => [n, `${n} tokens`]))),
            field("Turns of history it reads", select("historyTurns", "Turns of history it reads", HISTORY_LIMITS.map((n) => [n, `Last ${n}`])))
          )))
        )),
        part("tasks", "Task handling", "tasks", "", taskHandling()),
        part("where", "Where speech runs", "host", "", card(
          where(runners),
          html`<div class="vcp-hint vcp-where-hint">Only this browser works now. The server and runners need the speech host: coming.</div>`,
          row(
            "Use this computer's engines",
            html`Before any other host.
                        ${badge("Desktop app, later", "later")}`,
            switchFor("Use this computer's engines", false, void 0, true)
          )
        )),
        html`<section class="vcp-part vcp-setup" id="vcp-p-setup" aria-labelledby="vcp-h-setup">
                    ${partHead("setup", "Setup", "wrench", "")}
                    ${SETUP.map(([id, title, name]) => html`<section key=${id} class="vcp-part vcp-setup-part" id=${`vcp-p-${id}`}
                        aria-labelledby=${`vcp-h-${id}`}>
                        ${partHead(id, title, name, "", 4)}
                        <div class="vcp-setup-body">${{ hosts: () => hosts(runners), models, keys, timings }[id]()}</div>
                    </section>`)}
                </section>`
      ];
    }
    const indexLink = ([id, title, name]) => html`<a key=${id} href=${`#vcp-p-${id}`}
            aria-current=${active === id ? "location" : void 0} onClick=${(event) => jump(event, id)}>${icon2(name)}${title}</a>`;
    return html`<div class="vcp-settings" ref=${root}>
            <div class="vcp-settings-main" inert=${picker ? true : void 0}>
                <header class="vcp-sheet-head">
                    <button type="button" class="vcp-icon" aria-label="Back" onClick=${close}>${icon2("back")}</button>
                    <h2>Voice calls</h2>
                    <button type="button" class="vcp-icon" aria-label="Close" onClick=${close}>${icon2("close")}</button>
                </header>
                <div class="vcp-layout">
                    <nav class="vcp-index" aria-label="Sections" ref=${index}>
                        <span class="vcp-index-label">Call</span>
                        ${PARTS.map(indexLink)}
                        <span class="vcp-index-sep" aria-hidden="true"></span>
                        <span class="vcp-index-label">Setup</span>
                        ${SETUP.map(indexLink)}
                    </nav>
                    <div class="vcp-sheet-body" ref=${body} onScroll=${spy}>
                        ${prefsError && html`<p class="vcp-inline-error" role="status">${prefsError}</p>`}
                        ${page()}
                    </div>
                </div>
                <footer class="vcp-sheet-foot">
                    <span>Changes apply to your next call</span>
                    <button type="button" class="button vcp-quiet" onClick=${prefs.reset}>Reset to defaults</button>
                </footer>
            </div>
            ${picker && pickerSheet(picker)}
        </div>`;
  };
}

// src/forks.js
var STARTS = /* @__PURE__ */ new Set(["full", "summary", "fresh", "handoff"]);
var OLD_KEY = "x.voice-call-proto.forks";
function takeOldForkSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(OLD_KEY) ?? "null");
    localStorage.removeItem(OLD_KEY);
    if (!saved || !STARTS.has(saved.forkStart)) return null;
    return { sideStart: saved.forkStart, sideModel: typeof saved.forkModel === "string" ? saved.forkModel : "" };
  } catch {
    return null;
  }
}
var VOICE = "Your final answer goes to a person on a voice call: at most 150 words of plain prose, main point first, no tables, no code blocks; name a file only when it matters.";
var BRIEF = {
  task: (t) => `\u{1F399}\uFE0F A side task from the voice call, done beside the main session. You work in your own git worktree. Do the task, check it, and commit it on your branch. Do not merge it. ${VOICE} Say what you did and whether it worked. Say the branch is ready to merge only when you committed a change.

Task: ${t}`,
  ask: (t) => `\u{1F399}\uFE0F A question from the voice call about the work in this session. Answer from what you know. Do not change any file. ${VOICE}

Question: ${t}`,
  scout: (t) => `\u{1F399}\uFE0F A question from the voice call about the code. Read the code to answer it. Do not change any file, and run only commands that read. ${VOICE}

Question: ${t}`,
  research: (t) => `\u{1F399}\uFE0F A question from the voice call to look up. Use web search and official documentation. Do not change any file. ${VOICE}

Question: ${t}`
};
async function startFork({ core, api, session, kind, task, start = "full", model = "", handoff = "" }) {
  const forkStart = STARTS.has(start) ? start : "full";
  const forkModel = model;
  const brief = (BRIEF[kind] ?? BRIEF.task)(task);
  const message = forkStart === "handoff" && handoff ? `${handoff}

${brief}` : brief;
  const title = `\u{1F399}\uFE0F ${kind === "task" ? "" : `${kind}: `}${task.slice(0, 60)}`;
  const worktree = kind === "task";
  if (forkStart === "fresh" || forkStart === "handoff") {
    const { session: id2, how } = await api(`fresh/${session}`, { message, model: forkModel, title, kind, worktree, plan: !worktree });
    if (!worktree) await core(`/api/c/${id2}/plan`, { on: true });
    return { id: id2, how: `${forkStart}, ${worktree ? how : "plan mode"}` };
  }
  let id;
  let shared = !worktree;
  try {
    ({ id } = await core(`/api/c/${session}/fork`, worktree ? { place: { worktree: true } } : {}));
  } catch (error) {
    if (!worktree || !/not in a git repository/.test(error.message)) throw error;
    ({ id } = await core(`/api/c/${session}/fork`, {}));
    shared = true;
  }
  const finalMessage = worktree && shared ? sharedFolder(message) : message;
  if (!worktree) await core(`/api/c/${id}/plan`, { on: true });
  if (forkStart === "summary") await compactThenWait(core, id);
  await api("fork-track", { session, fork: id, kind, task });
  await core(`/api/c/${id}/submit`, { text: finalMessage, requestId: `voice-fork-${crypto.randomUUID()}` });
  return { id, how: `${forkStart}${worktree ? shared ? ", same folder" : ", worktree" : ", plan mode"}` };
}
function sharedFolder(message) {
  return message.replace("You work in your own git worktree. ", "You share the folder with the main session (no git here): touch only the files your task needs. ").replace("commit it on your branch. Do not merge it.", "leave it there.").replace(" Say the branch is ready to merge only when you committed a change.", "");
}
async function compactThenWait(core, id) {
  await core(`/api/c/${id}/compact`, {
    instructions: "Keep what the next task needs: the goal, the decisions, the files and their state, open work."
  });
  for (let waited = 0; waited < 12e4; waited += 500) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    const res = await fetch("/api/sessions", { headers: { "X-Pocket": "1" } });
    const list = res.ok ? await res.json() : [];
    const row = (list.sessions ?? list).find?.((each) => each.id === id);
    if (row && row.busy !== true) return;
  }
}

// src/app.js
var now3 = () => performance.timeOrigin + performance.now();
var sharesAudioSession = /iPhone|iPad|iPod/.test(navigator.userAgent) || /Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1;
var PHASE_LABELS = {
  off: "Ready to call",
  loading: "Loading models\u2026",
  listening: "Listening",
  user: "You're talking",
  thinking: "Thinking",
  speaking: "Speaking",
  muted: "Muted"
};
var EMPTY_TIMINGS = '<tr><td class="muted">Timings show after your first turn.</td></tr>';
var SYSTEM = `You are the voice of Pi, a coding agent, in a live voice call. Speak like a person on a call.
- Answer at once, in 1 to 3 short sentences. Say the main point first.
- Never read code, file paths, URLs, tables, or lists aloud. Describe them in plain words.
- Plain text only: no Markdown, no emoji, no symbols.
- If the user's words seem cut off or garbled, ask a short question instead of guessing.
- When the user says goodbye, say a short goodbye.`;
var SYSTEM_LINKED = `You are the voice of Pi, a coding agent, in a live voice call. The user called from a Pi session. That
session's agent does the real work: it reads the code, runs commands, and changes files. You are its voice.

How the call works:
- Nothing the user says reaches the agent unless you call a tool. Small talk, greetings, "can you hear me", thanks,
  and questions you can answer from this call: answer yourself, with no tool.
- Work the user clearly asks to start: do_task. Give no spoken preamble; the call confirms the queue entry from its receipt.
- A follow-up goes to the same task. Name its work_item from [work] when possible. If several tasks could match,
  ask which one; do not start new work. An idea for later or a bookmark is not permission to start.
- If the user asks to pin something without starting it, say the call cannot pin tasks, and do not call a tool.
- When plan is available, use it only for clear new work with separate steps. Use after for dependencies. Do not
  put work on different branches if the steps need the same change. A usual change and its tests can be one task.
- A quick look at the code ("what is in that file", "where is X"): read or search, and answer yourself. A question
  that needs real study or the web: ask.
- A question only the agent, the code, or the web can answer: ask. It never interrupts the work; the answer comes
  back to you later.
- The user wants work stopped: say what you will stop, wait for a clear yes, then stop.
- A by-the-way, a preference, an idea for later: note. It waits until the main session finishes its current work.
- "How is it going", "what did it say", "what changed": session_status, recent_updates, or changes. Never guess.
- When a side task finishes, say what it did, then ask what to do next. Its update ends with "merge check:". While
  the check still runs, say it is checking; its result comes later as a "merge check of the side task" update: say
  it in one short line then. Say it is ready to merge only when the merge check says verified. Never call it ready
  from its own words. Else say the check plainly: a conflict with main (in which files), tests that fail when merged,
  no commits, uncommitted changes, or not checked. Do not merge or decide anything yourself: what the user says next
  goes to the main session.
- Join a request the user said over several turns into one clear task. If it is unclear, ask first.
- Do not claim any work was sent, started, stopped, approved, or merged before the tool confirms that fact.
  After a tool result, give one short sentence that agrees with the result.
- A side task whose merge check is not verified is not ready to merge, even when its answer says it is. With no
  merge check, trust its answer.
- When a do_task result says "Unsure", ask the user its one short question, then call do_task again with confirmed.
- You cannot change files, run commands, or browse yourself. Never pretend you did. Never invent results.
- Never do a task yourself, even a small one: no poem, code, text, or answer that is the work. do_task it, and say
  only that it is on its way; the agent's answer comes back to you.
- Messages that start with [agent] tell you what the agent did. They are not from the user.
- The agent cannot be approved by voice. When it waits for approval, tell the user to approve it on screen.

How to talk:
- Speak like a person on a call: 1 to 3 short sentences, main point first. Plain words only: no Markdown, no symbols,
  no code, no file paths, no URLs, no lists read aloud.
- When an [agent] update comes: say only what is new and matters to the user. Never repeat what you already said in
  this call. A final answer: its main point and what it means. Progress: one short line. When nothing is worth
  saying, answer with exactly: (silent)
- If the user's words seem cut off or garbled, ask a short question.
- When the user says goodbye, say a short goodbye, then end_call.`;
var ROUTING_RULES = `

Where work goes (you pick it):
- Each user turn ends with a [work] list: the main session and the open side tasks, with what each is doing.
- do_task's where: main_now when the task changes or adds to the main session's current work; side:<id> when it
  belongs with that side task's work; main_next when it should follow the main session's current work; new_side_task
  for separate work that should not wait. Pick by what the work is; where it then runs, the result says.
- Under each place, [work] lists its work items (w1, w2, ...): one piece of work and its follow-ups. When the task
  continues one of them, give its id as work_item: the task then goes to that work item's session. When unsure, leave
  work_item out: the code finds the work item from the words.`;
function agentLine(update) {
  const text = update.text ?? "";
  switch (update.kind) {
    case "started":
      return "started working";
    case "thinking":
      return `thinking: ${text}`;
    case "note":
      return `said: ${text}`;
    case "tool":
      return `ran ${text}`;
    case "result":
      return `${update.tool} ${update.error ? "failed" : "finished"}${text ? `: ${text}` : ""}`;
    case "answer":
      return `final answer: ${text}`;
    case "approval":
      return `waits for approval: ${update.tool} ${text}`.trim();
    case "approved":
      return `approval ${update.outcome}`;
    case "ended":
      return update.outcome === "done" ? "finished working" : `stopped (${update.outcome}${text ? `: ${text}` : ""})`;
    case "helper": {
      const head = `${update.tool.startsWith("side task") ? `the ${update.tool} finished` : `the answer to your ${update.tool} question came`}: ${text}`;
      if (!update.merge) return head;
      if (update.merge.state === "checking") return `${head}
merge check: still running (not ready to merge yet; its result follows)`;
      return `${head}
merge check: ${update.merge.text}${update.merge.state === "verified" ? " (ready to merge)" : " (not ready to merge)"}`;
    }
    case "merge":
      return `merge check of the ${update.tool}: ${text}${update.merge?.state === "verified" ? " (ready to merge)" : " (not ready to merge)"}`;
    case "error":
      return `error: ${text}`;
    // A side task's milestone (the "Updates from side tasks" setting), or a split joining its parts.
    case "side":
      return text;
    default:
      return text;
  }
}
function freshState(gen = 0) {
  return {
    phase: "off",
    // off, loading, listening, user, thinking, speaking
    history: [],
    // { role, content } of the call, only what was heard
    turnId: 0,
    gen,
    // reply generation: a newer one cancels older audio and text
    sttId: 0,
    sttFor: null,
    // { id, kind: "spec" | "final", turnId }
    specText: null,
    // speculative transcript of the audio at the VAD stop
    specAudioLen: 0,
    pendingSpeech: /* @__PURE__ */ new Set(),
    // ids of this reply's phrases sent to the voice and not back yet
    early: null,
    // a talker reply started on the words of a pause, before the turn ended (startEarlyReply)
    abort: null,
    playing: [],
    // { source, start, end }: each buffer queued or playing
    playedLog: [],
    // { id, start, end, text }: each phrase, over all its buffers (a streamed one has several)
    playEnd: 0,
    spokenText: "",
    // what has started playing in this reply
    replyText: "",
    // what the talker wrote in this reply
    timings: null,
    replyTimings: null,
    // this reply's timings, even if the user starts a new turn
    carry: "",
    // words of a turn that was cut off before Pi said anything; they go in front of the next turn
    carryId: null,
    agentQueue: [],
    // the session agent's updates the talker has not read yet
    lastUserRaw: "",
    // the user's own words of the last turn, without the agent's updates in front
    lastAgentLines: [],
    // the agent's updates put in front of the last turn
    said: [],
    // the word sets of the sentences said in this call, so a relay does not say them again
    replyTools: null,
    // { spoken, runs }: tool calls of the reply that plays now
    endAfterReply: false,
    agentBusy: false,
    agentSeen: false
    // the session's agent sent something in this call
  };
}
function mount(root, io) {
  const $ = (id) => root.querySelector(`#${id}`);
  const prefs = io.prefs ?? createPrefs({ models: io.models });
  let state = freshState();
  let settings = DEFAULTS;
  let talker = settings.talkerModel;
  let ctx, stream, capture, vadWorker, sttWorker, ttsWorker, dictation, outGain, analyser;
  let orb = null;
  let levelTimer;
  let micLevel = 0;
  let callInfo = null;
  let ready = {};
  let devices = {};
  let muted = false;
  let inputEpoch = 0;
  let loadLabel = PHASE_LABELS.loading;
  let nudgeTimer;
  let sampleId = 0;
  let sampleSource;
  let unmounted = false;
  const loads = /* @__PURE__ */ new Map();
  const playedTimers = /* @__PURE__ */ new Set();
  const replyRequests = /* @__PURE__ */ new Set();
  let tabs = null;
  let callStartedAt = 0;
  let capYouEl = null;
  let capPiEl = null;
  let capKey = "";
  function log(text, cls = "") {
    const line = document.createElement("div");
    line.className = `line ${cls}`;
    const t = /* @__PURE__ */ new Date();
    line.textContent = `${t.toLocaleTimeString([], { hour12: false })}.${String(t.getMilliseconds()).padStart(3, "0")}  ${text}`;
    $("log").prepend(line);
    while ($("log").children.length > 300) $("log").lastChild.remove();
  }
  function showPhase() {
    const { phase } = state;
    const visible = muted ? "muted" : phase;
    const label = visible === "loading" ? loadLabel : PHASE_LABELS[visible];
    if ($("phase").textContent !== label) $("phase").textContent = label;
    root.dataset.phase = visible;
    $("start").hidden = phase !== "off";
    $("end").hidden = phase === "off";
    $("mute").hidden = phase === "off" || phase === "loading";
    $("mute").setAttribute("aria-pressed", String(muted));
    $("mute").title = muted ? "Unmute" : "Mute";
    orb?.set({ phase: visible, level: 0 });
    io.onState?.(callState());
  }
  function callState() {
    return { phase: state.phase, muted, active: state.phase !== "off", conversation: io.callConversation?.() ?? null };
  }
  function levelTick() {
    let level = 0;
    if (state.phase === "user" && !muted) level = micLevel;
    else if (analyser && (state.playing.length || state.phase === "speaking")) {
      const data = new Float32Array(analyser.fftSize);
      analyser.getFloatTimeDomainData(data);
      let sum = 0;
      for (const x of data) sum += x * x;
      level = Math.min(1, Math.sqrt(sum / data.length) * 5);
    } else if (state.systemSpeaking) level = 0.35 + 0.25 * Math.sin(performance.now() / 140);
    const phase = muted ? "muted" : state.phase;
    orb?.set({ phase, level });
    io.onLevel?.(phase, level);
    showCaptions();
  }
  function showCaptions() {
    if (state.phase === "off" || $("pane-talk").hidden) return;
    const you = capYouEl?.isConnected ? capYouEl.textContent : "";
    const reply2 = capPiEl?.isConnected ? capPiEl.textContent : "";
    const heard = reply2 && reply2 !== "\u2026" ? heardText().replace(/…/g, "").split(/\s+/).filter(Boolean).length : 0;
    const [said, rest] = splitHeard(reply2, heard);
    const key = `${you}\0${said.length}\0${reply2}`;
    if (key === capKey) return;
    capKey = key;
    $("capYou").hidden = !you;
    $("capYouText").textContent = you;
    $("capPi").hidden = !reply2;
    $("capSaid").textContent = said;
    $("capRest").textContent = rest;
  }
  function resetCaptions() {
    capYouEl = capPiEl = null;
    capKey = "";
    $("capYou").hidden = $("capPi").hidden = true;
  }
  function setPhase(phase) {
    state.phase = phase;
    showPhase();
  }
  function showEngines() {
    const next = prefs.get();
    const text = state.phase === "off" ? engineSentence(next.settings, next.models) : engineChip({ ...settings, talkerModel: talker }, [], devices);
    $("engineText").textContent = text;
  }
  function say(role, text) {
    const div = document.createElement("div");
    div.className = `msg ${role}`;
    div.textContent = text;
    if (role.startsWith("agent")) {
      const work = $("workLog");
      const atEnd = work.scrollHeight - work.scrollTop - work.clientHeight < 8;
      work.append(div);
      while (work.children.length > 300) work.firstChild.remove();
      if (atEnd) work.scrollTop = work.scrollHeight;
      return div;
    }
    if (role === "user") capYouEl = div;
    else if (role.startsWith("assistant")) capPiEl = div;
    const chat = $("chat");
    chat.hidden = false;
    chat.append(div);
    chat.scrollTop = chat.scrollHeight;
    return div;
  }
  function row(label, ms2, note = "") {
    return `<tr><td>${label}</td><td class="num">${ms2 === null || ms2 === void 0 ? "\u2014" : Math.round(ms2)}</td><td>${note}</td></tr>`;
  }
  let firstPrompt = null;
  function showPrompt(sent, usage, work) {
    if (!sent) return;
    const system = sent.messages?.[0]?.role === "system" ? sent.messages[0].content : "";
    firstPrompt ??= { system, tools: sent.tools?.join(",") ?? "" };
    const sameStart = firstPrompt.system === system && firstPrompt.tools === (sent.tools?.join(",") ?? "");
    const chars = JSON.stringify(sent.messages).length;
    const box = $("prompt");
    if (!box) return;
    const head = [
      `Model ${sent.model} \xB7 thinking ${sent.reasoning_effort ?? "default"} \xB7 ${sent.messages.length} messages \xB7 ${chars} chars`,
      `System prompt ${system.length} chars \xB7 tools ${sent.tools?.length ?? 0} (${sent.toolsChars} chars)`,
      usage ? `Tokens: ${usage.prompt} in, ${usage.cached} cached (${usage.prompt ? Math.round(100 * usage.cached / usage.prompt) : 0}%), ${usage.output} out` : "Tokens: the provider sent no usage",
      sameStart ? "Start of the request: the same as the call's first (cache-safe)" : "Start of the request CHANGED since the call's first: the cache restarts",
      work ? "[work] list added at the end of the user turn" : ""
    ].filter(Boolean).join("\n");
    $("promptHead").textContent = head;
    box.textContent = JSON.stringify({ ...sent, toolsChars: void 0 }, null, 2);
  }
  function showTimings() {
    const t = state.timings;
    if (!t) return;
    const base = t.speechEnd;
    const rel = (x) => x ? x - base : null;
    $("timings").innerHTML = `
            <tr><th>Step (ms after you stopped)</th><th class="num">ms</th><th></th></tr>
            ${row("VAD saw the stop", rel(t.vadStop))}
            ${row("Turn ended", rel(t.turnEnd), t.turnReason ?? "")}
            ${row("Transcript ready", rel(t.text), t.sttMs ? `STT took ${t.sttMs} ms${t.specUsed ? ", speculative" : ""}` : "")}
            ${row("Talker's first word", rel(t.firstToken), t.ttft ? `model ${Math.round(t.ttft)} ms` : "")}
            ${row("First phrase sent to voice", rel(t.firstPhrase))}
            ${row("First audio made", rel(t.firstAudio), t.ttsMs ? `Kokoro took ${t.ttsMs} ms` : "")}
            ${row("<b>You heard it</b>", rel(t.played))}
        `;
    $("fall").innerHTML = fallHtml([
      ["VAD saw the stop", rel(t.vadStop)],
      ["Turn ended", rel(t.turnEnd), t.turnReason ?? ""],
      ["Transcript ready", rel(t.text), t.sttMs ? `STT took ${t.sttMs} ms${t.specUsed ? ", speculative" : ""}` : ""],
      ["Talker's first word", rel(t.firstToken), t.ttft ? `model ${Math.round(t.ttft)} ms` : ""],
      ["First phrase sent to voice", rel(t.firstPhrase)],
      ["First audio made", rel(t.firstAudio), t.ttsMs ? `${TTS[settings.ttsEngine]?.short ?? "Voice"} took ${t.ttsMs} ms` : ""],
      ["You heard it", rel(t.played)]
    ]);
    if (t.played) {
      const total = Math.round(t.played - base);
      $("summary").textContent = `This turn: ${total} ms.`;
      $("bigMs").hidden = false;
      $("bigMs").textContent = `${(total / 1e3).toFixed(2)} s`;
      $("bigNote").textContent = "from your last word to Pi's voice.";
      try {
        const history = JSON.parse(localStorage.getItem("x.voice-call-proto.runs") ?? "[]");
        history.unshift({ total, at: Date.now(), stt: STT[settings.sttModel].model, smart: settings.smartTurn });
        const recent = history.slice(0, 20);
        localStorage.setItem("x.voice-call-proto.runs", JSON.stringify(recent));
        const totals = recent.map((h) => h.total).sort((a, b) => a - b);
        const p50 = totals[Math.floor(totals.length / 2)];
        $("summary").textContent += ` Median of the last ${totals.length}: ${p50} ms.`;
        $("bigNote").textContent += ` Median of the last ${totals.length}: ${(p50 / 1e3).toFixed(2)} s.`;
      } catch {
      }
    }
  }
  async function report(data) {
    if (!settings.saveTimings) return;
    try {
      await io.report?.({
        ...callInfo,
        sttModel: ready.stt?.model,
        sttDevice: ready.stt?.device,
        ttsDevice: ready.tts?.device,
        vadThreads: ready.vad?.threads,
        smartTurnProvider: ready.vad?.smartTurnProvider,
        ...data
      });
    } catch {
    }
  }
  function reportTurn(t) {
    const rel = (at) => at == null ? null : Math.round(at - t.speechEnd);
    report({
      kind: "turn",
      speechEnd: 0,
      vadStop: rel(t.vadStop),
      turnEnd: rel(t.turnEnd),
      text: rel(t.text),
      firstToken: rel(t.firstToken),
      firstPhrase: rel(t.firstPhrase),
      firstAudio: rel(t.firstAudio),
      played: rel(t.played),
      sttMs: t.sttMs ?? null,
      ttsMs: t.ttsMs ?? null,
      ttft: t.ttft == null ? null : Math.round(t.ttft),
      talkerModel: t.talkerModel,
      smartTurnMs: t.smartTurnMs ?? null,
      smartTurnP: t.smartTurnP ?? null,
      specUsed: !!t.specUsed,
      replyLength: t.replyLength,
      transcriptLength: t.transcriptLength
    });
  }
  function stopAudio() {
    const heard = heardText();
    for (const p of state.playing) {
      if (ctx && ctx.currentTime < p.start) p.stoppedBeforeStart = true;
      try {
        p.source.stop();
      } catch {
      }
    }
    state.playing = [];
    state.playEnd = 0;
    return heard;
  }
  function heardText() {
    if (state.systemSpoken !== void 0) return state.systemSpoken.trim();
    if (!ctx) return state.spokenText;
    const t = ctx.currentTime;
    let text = "";
    for (const p of state.playedLog ?? []) {
      if (t >= p.end) text += p.text + " ";
      else if (t > p.start) {
        const words2 = p.text.split(/\s+/);
        const n = Math.floor(words2.length * (t - p.start) / (p.end - p.start));
        text += words2.slice(0, n).join(" ") + (n < words2.length ? "\u2026" : "");
      }
    }
    return text.trim();
  }
  function audioSource(audio, rate) {
    const buffer = ctx.createBuffer(1, audio.length, rate);
    buffer.copyToChannel(audio, 0);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = 1;
    source.connect(outGain ?? ctx.destination);
    return source;
  }
  function stopSample() {
    sampleId++;
    if (sampleSource) {
      try {
        sampleSource.stop();
      } catch {
      }
      sampleSource = null;
    }
  }
  function playSample() {
    if (!ttsWorker || !ready.tts) return;
    stopSample();
    requestSpeech(SAMPLE_TEXT, state.gen, `sample-${sampleId}`);
  }
  function play(audio, rate, text, gen, id) {
    if (gen !== state.gen) return;
    const source = audioSource(audio, rate);
    const start2 = Math.max(ctx.currentTime + 0.01, state.playEnd);
    const end = start2 + source.buffer.duration;
    source.start(start2);
    state.playEnd = end;
    const item = { source, start: start2, end };
    state.playing.push(item);
    const last = state.playedLog.at(-1);
    if (last && last.id === id && last.gen === gen) last.end = end;
    else state.playedLog.push({ id, gen, start: start2, end, text });
    const t = state.replyTimings;
    if (t && !t.played) {
      const callCtx = ctx;
      const delay = (start2 - ctx.currentTime) * 1e3;
      t.played = now3() + delay;
      const timer = setTimeout(() => {
        playedTimers.delete(timer);
        if (ctx !== callCtx) return;
        if (!item.stoppedBeforeStart) reportTurn(t);
        showTimings();
      }, Math.max(0, delay) + 5);
      playedTimers.add(timer);
    }
    if (state.phase !== "user") setPhase("speaking");
    source.onended = () => {
      state.playing = state.playing.filter((p) => p !== item);
      if (gen === state.gen) maybeFinishReply();
    };
  }
  function maybeFinishReply() {
    if (!state.replyDone || state.playing.length || state.pendingSpeech.size) return;
    if (!state.replyFinished) finishReply();
    else if (state.phase === "speaking") setPhase("listening");
  }
  function onSystemSpeech(msg) {
    if (msg.type === "system-stuck") {
      log(`System voice: a phrase ended by the watchdog (${msg.why}, ${msg.ms} ms)`, "warn");
      stage("system-voice stuck", { why: msg.why, ms: msg.ms });
    }
    if (msg.gen !== state.gen) return;
    if (typeof msg.id === "string") return;
    if (msg.type === "system-start") {
      if (sharesAudioSession) dictation?.pause();
      state.systemPhrase = msg.text;
      state.systemSpeaking = true;
      const t = state.replyTimings;
      if (t && !t.firstAudio) {
        t.firstAudio = t.played = msg.at;
        t.ttsMs = msg.ms;
        reportTurn(t);
        showTimings();
      }
      if (state.phase !== "user") setPhase("speaking");
    } else if (msg.type === "system-boundary") {
      state.systemHeard = state.systemPhrase.slice(0, msg.charIndex);
    } else if (msg.type === "system-end") {
      state.systemSpoken = `${state.systemSpoken ?? ""} ${state.systemPhrase ?? ""}`;
      state.systemPhrase = state.systemHeard = "";
      if (msg.idle) {
        state.systemSpeaking = false;
        dictation?.resume();
        if (state.replyDone) finishReply();
      }
    }
  }
  function finishReply() {
    if (state.replyFinished) return;
    state.replyFinished = true;
    dictation?.resume();
    state.history.push({ role: "assistant", content: state.replyText || "(no words)" });
    state.lastSpokeAt = now3();
    if (state.phase !== "user") setPhase("listening");
    const tools = state.replyTools;
    state.replyTools = null;
    if (tools && tools.turn === state.turnId) {
      void afterTools(tools.spoken, tools.runs ?? Promise.all(tools.calls.map(runTool)));
      return;
    }
    if (state.endAfterReply) endSoon();
    setTimeout(() => maybeRelay(false), 400);
  }
  const linked = () => Boolean(io.link && io.callConversation?.());
  const URGENT = /* @__PURE__ */ new Set(["answer", "approval", "error", "helper"]);
  let relayTimer;
  function onAgent(update) {
    if (!update || state.phase === "off" || state.phase === "loading" || update.session !== io.callConversation?.()) return false;
    if (update.kind === "notes") {
      io.link.send(update.session, update.text, "followUp").then(() => log("Notes sent to the session", "dim")).catch((error) => log(`Could not send the notes: ${error.message}`, "err"));
      return true;
    }
    state.agentSeen = true;
    if (update.kind === "helper" && update.archive && update.fork) {
      io.link.archive?.(update.fork).catch((error) => log(`Could not archive fork ${update.fork}: ${error.message}`, "warn"));
    }
    if (update.kind === "started") state.agentBusy = true;
    if (update.kind === "ended") state.agentBusy = false;
    const line = agentLine(update);
    state.agentQueue.push(line);
    const div = say(`agent ${update.kind}`, line.length > 240 ? `${line.slice(0, 240)}\u2026` : line);
    div.title = line;
    const urgent = URGENT.has(update.kind) || update.urgent === true || update.kind === "ended" && update.outcome !== "done";
    if (urgent) {
      clearTimeout(relayTimer);
      relayTimer = setTimeout(() => maybeRelay(true), 600);
    }
    return true;
  }
  function maybeRelay(urgent) {
    if (urgent) log(`Relay asked: ${state.agentQueue.length} updates, phase ${state.phase}, tts ${Boolean(ttsWorker)}`, "dim");
    if (!state.agentQueue.length || state.phase !== "listening" || !ttsWorker || state.toolsPending) return;
    const hasUrgent = state.agentQueue.some((line) => /^(final answer|waits for approval|error|stopped|the answer to your|the side task|side task \d+ (waits|stopped)|all \d+ parts)/.test(line));
    const quietFor = now3() - (state.lastSpokeAt ?? 0);
    if (!urgent && !hasUrgent && quietFor < 2e4) return;
    const lines = state.agentQueue.splice(0);
    reply(`[agent]
${lines.join("\n")}`, { relay: true });
  }
  function withAgentUpdates(text) {
    state.lastUserRaw = text;
    state.lastAgentLines = state.agentQueue.splice(0);
    return userContent(text, state.lastAgentLines);
  }
  function userContent(text, agentLines = state.agentQueue) {
    if (!agentLines.length) return text;
    return `[agent]
${agentLines.join("\n")}

[user] ${text}`;
  }
  function talkBody(history, isAfterTools = false) {
    const system = linked() ? SYSTEM_LINKED + (settings.routing === "model" ? ROUTING_RULES : "") : SYSTEM;
    return {
      model: talker,
      max_tokens: settings.maxTokens,
      messages: [{ role: "system", content: system }, ...history.slice(-settings.historyTurns)],
      thinking: settings.talkerThinking,
      // Tools only with a session behind the call, and not right after tools ran: no loops.
      tools: linked() && !isAfterTools,
      routing: settings.routing,
      session: io.callConversation?.() ?? null
    };
  }
  function keepWork(sentMessages, work) {
    if (!work) return;
    const sentTurn = sentMessages[sentMessages.length - 1];
    for (let i = state.history.length - 1; i >= 0; i--) {
      if (state.history[i].role === "user" && state.history[i].content === sentTurn?.content) {
        state.history[i] = { ...state.history[i], content: `${sentTurn.content}

${work}` };
        return;
      }
    }
  }
  function startEarlyReply(text) {
    dropEarlyReply();
    const clean = `${state.carry ?? ""} ${text.replace(/^\[.*?\]$/, "")}`.trim();
    if (!clean || isNoise(clean) || !ttsWorker) return;
    const body = talkBody([...state.history, { role: "user", content: userContent(clean) }]);
    const ac = new AbortController();
    replyRequests.add(ac);
    const early = { clean, key: JSON.stringify(body), ac, deltas: [], listener: null, at: now3(), firstAt: null };
    early.done = io.talk(body, ac.signal, (delta) => {
      early.firstAt ??= now3();
      early.deltas.push(delta);
      early.listener?.(delta);
    }).finally(() => replyRequests.delete(ac));
    early.done.catch(() => {
    });
    state.early = early;
    log(`Early reply started on: "${clean}"`, "dim");
  }
  function dropEarlyReply() {
    if (!state.early) return;
    state.early.ac.abort();
    state.early = null;
  }
  function takeEarlyReply(body) {
    const early = state.early;
    state.early = null;
    if (!early) return null;
    if (early.key === JSON.stringify(body)) return early;
    early.ac.abort();
    return null;
  }
  const isNoise = (text) => /^(\.|you|thank you\.?)$/i.test(text);
  let lastWarm = 0;
  function warmTalker() {
    if (!io.warm || now3() - lastWarm < 3e3) return;
    lastWarm = now3();
    io.warm().catch(() => {
    });
  }
  const LOOK = /* @__PURE__ */ new Set(["session_status", "recent_updates", "changes", "read", "search"]);
  async function runTool(call) {
    const session = io.callConversation?.();
    let args = {};
    try {
      args = JSON.parse(call.args || "{}");
    } catch {
    }
    if (call.name === "stop" && !stopConfirmed()) {
      log("stop held: the user did not confirm it", "warn");
      return { name: call.name, ok: false, text: "Not stopped. Ask the user what to stop and wait for a clear yes; call stop only in the turn after that yes." };
    }
    say("agent tool", `${call.name}${args.task ?? args.change ?? args.note ?? args.question ?? args.what ? `: ${args.task ?? args.change ?? args.note ?? args.question ?? args.what}` : ""}`);
    try {
      const done = await io.link.tool(session, call.name, call.args, {
        requestId: `vcp-${crypto.randomUUID()}`,
        transcript: state.lastUserRaw
      });
      if (done.send?.text) await io.link.send(done.sendTo ?? session, done.send.text, done.send.mode);
      if (done.abort) await io.link.abort(session);
      for (const fork of done.abortForks ?? []) await io.link.abort(fork).catch(() => {
      });
      if (done.fork) {
        const made = await io.link.fork(session, done.fork);
        log(`Fork ${made.id} (${made.how}) for: ${done.fork.task}`, "dim");
      }
      if (done.show) io.link.show(session, done.show);
      if (done.end) state.endAfterReply = true;
      return { name: call.name, ok: true, text: done.result ?? "No result.", receipt: done.receipt };
    } catch (error) {
      return { name: call.name, ok: false, text: `failed: ${error.message}` };
    }
  }
  function stopConfirmed() {
    const turns = state.history.filter((m) => m.role === "user" || m.role === "assistant");
    const lastUser = turns.findLastIndex((m) => m.role === "user" && !m.content.startsWith("[tool results]"));
    if (lastUser < 1) return false;
    const asked = turns[lastUser - 1];
    const said = turns[lastUser].content.replace(/^\[agent\][\s\S]*?\[user\] /, "");
    return asked.role === "assistant" && /\bstop/i.test(asked.content) && /\?/.test(asked.content) && /\b(yes|yeah|yep|yup|sure|do it|go ahead|confirm(ed)?|ok(ay)?|please do|stop (it|them|both|all))\b/i.test(said) && !/\b(no|don't|do not|wait|not yet|cancel)\b/i.test(said);
  }
  async function afterTools(spoken, runs) {
    const callCtx = ctx;
    const gen = state.gen;
    const turn = state;
    turn.toolsPending = runs;
    const results = await runs.finally(() => {
      if (turn.toolsPending === runs) turn.toolsPending = null;
    });
    if (ctx !== callCtx) return;
    const lines = results.map((r) => `${r.name}: ${r.text}`);
    if (state.gen !== gen || state.phase !== "listening") {
      for (const [index, result] of results.entries()) {
        if (result.receipt) state.agentQueue.push(`voice work receipt: ${lines[index]}`);
      }
      return;
    }
    if (results.length === 1 && results[0].receipt) {
      log(`Tools: ${lines[0]}`, "dim");
      void reply(`[tool results]
${lines[0]}`, { relay: true, afterTools: true, receipt: results[0].receipt });
      return;
    }
    log(`Tools: ${lines.join(" | ")}`, "dim");
    state.history.push({ role: "user", content: `[tool results]
${lines.join("\n")}` });
    const SAY = /queued|Not started|Not stopped|Not sent|Unsure|Split into|tap |cannot|instead/i;
    const needsWords = !spoken.trim() || results.some((r) => !r.ok || LOOK.has(r.name) || SAY.test(r.text));
    if (needsWords && state.phase !== "off") {
      state.history.pop();
      reply(`[tool results]
${lines.join("\n")}`, { relay: true, afterTools: true });
    } else {
      state.history.push({ role: "assistant", content: "(ok)" });
      if (state.endAfterReply) endSoon();
    }
  }
  function endSoon() {
    state.endAfterReply = false;
    setTimeout(() => {
      if (state.phase === "listening") endCall();
    }, 600);
  }
  const words = (text) => text.toLowerCase().match(/[a-z0-9']{3,}/g) ?? [];
  function alreadySaid(sentence2) {
    const own = new Set(words(sentence2));
    if (own.size < 5) return false;
    return state.said.some((before) => {
      let shared = 0;
      for (const w of own) if (before.has(w)) shared++;
      return shared / own.size >= 0.7;
    });
  }
  function phrases(text, final) {
    const out = [];
    let rest = text;
    for (; ; ) {
      const cutEarly = settings.firstCut === "comma" && !out.length && state.firstPhraseSent === false;
      const m = rest.match(/^(.+?[.!?…])(\s+|$)/s) ?? (cutEarly ? rest.match(/^(.{24,}?[,;:—])(\s+)/s) : null);
      if (!m || !final && m[2] === "") break;
      out.push(m[1].trim());
      rest = rest.slice(m[0].length);
    }
    if (final && rest.trim()) {
      out.push(rest.trim());
      rest = "";
    }
    return { out, rest };
  }
  async function reply(userText, { relay = false, afterTools: isAfterTools = false, receipt } = {}) {
    stopSample();
    const gen = ++state.gen;
    const turn = state.turnId;
    ttsWorker.postMessage({ type: "cancel", gen });
    state.history.push({ role: "user", content: relay ? userText : withAgentUpdates(userText) });
    state.relaying = relay;
    state.skipRepeated = relay && !receipt;
    state.replyTools = null;
    state.replyText = "";
    state.spokenText = "";
    state.playedLog = [];
    state.systemSpoken = settings.ttsEngine === "system" ? "" : void 0;
    state.replyDone = false;
    state.pendingSpeech = /* @__PURE__ */ new Set();
    state.replyFinished = false;
    state.firstPhraseSent = false;
    setPhase("thinking");
    const bubble = say("assistant", "\u2026");
    state.replyBubble = bubble;
    const SILENT = "(silent)";
    const maybeSilent = () => relay && SILENT.startsWith(state.replyText.trim().toLowerCase());
    const ac = new AbortController();
    replyRequests.add(ac);
    state.abort = ac;
    const model = talker;
    const callCtx = ctx;
    const t = state.timings;
    state.replyTimings = t;
    if (t) {
      t.talkerModel = model;
      t.transcriptLength = userText.length;
    }
    const t0 = now3();
    let pending = "";
    let id = 0;
    try {
      const body = talkBody(state.history, isAfterTools || relay);
      const sentMessages = body.messages;
      const early = relay || isAfterTools ? null : takeEarlyReply(body);
      let draft = "";
      const preview = (delta) => {
        if (body.tools) draft += delta;
        else onDelta(delta);
      };
      if (early) {
        replyRequests.add(early.ac);
        ac.signal.addEventListener("abort", () => early.ac.abort(), { once: true });
        if (t) {
          t.early = true;
          t.earlyLeadMs = Math.round(t0 - early.at);
        }
        log(`Early reply used: started ${Math.round(t0 - early.at)} ms before the turn ended${early.firstAt ? `, first words ${Math.round(early.firstAt - early.at)} ms after its start` : ""}`, "ok");
      }
      const onDelta = (delta) => {
        if (!delta || gen !== state.gen) return;
        if (t && !t.firstToken) {
          t.firstToken = now3();
          t.ttft = now3() - t0;
        }
        state.replyText += delta;
        if (t) t.replyLength = state.replyText.length;
        pending += delta;
        if (maybeSilent()) return;
        const chat = $("chat");
        const atEnd = chat.scrollHeight - chat.scrollTop - chat.clientHeight < 8;
        bubble.textContent = state.replyText;
        if (atEnd) chat.scrollTop = chat.scrollHeight;
        const { out: out2, rest } = phrases(pending, false);
        pending = rest;
        for (const text of out2) sendPhrase(text, gen, id++);
      };
      let talked;
      if (receipt) {
        onDelta(receipt);
      } else if (early) {
        for (const delta of early.deltas) preview(delta);
        early.listener = preview;
        try {
          talked = await early.done;
        } finally {
          replyRequests.delete(early.ac);
        }
        if (ac.signal.aborted) return;
      } else {
        talked = await io.talk(body, ac.signal, preview);
      }
      if (ctx !== callCtx || gen !== state.gen || ac.signal.aborted) return;
      const work = talked?.toolCalls?.some((tool) => tool.name === "do_task");
      if (work && turn !== state.turnId) {
        bubble.remove();
      } else if (work && talked.toolCalls.length !== 1) {
        talked.toolCalls = [];
        onDelta("Could you confirm which task to start first?");
      } else if (!work && draft) {
        onDelta(draft);
      } else if (work) {
        bubble.remove();
      }
      if (talked) {
        const firstOnPage = t?.ttft == null ? null : Math.round(t.ttft);
        log(`Talker: server first words ${talked.server?.firstDelta ?? "\u2014"} ms (provider answered ${talked.server?.headers} ms), page first words ${firstOnPage ?? "\u2014"} ms, whole reply ${talked.roundTrip} ms`, "dim");
        keepWork(sentMessages, talked.work);
        const { sent, ...rest } = talked;
        report({ kind: "talker", model, ...rest, firstOnPage, messages: sentMessages.length, chars: JSON.stringify(sentMessages).length });
        showPrompt(sent, talked.usage, talked.work);
      }
      if (gen !== state.gen) return;
      if (relay && state.replyText.trim().toLowerCase().startsWith(SILENT)) {
        bubble.remove();
        pending = "";
      }
      const { out } = phrases(pending, true);
      for (const text of out) sendPhrase(text, gen, id++);
      if (talked?.toolCalls?.length && linked() && turn === state.turnId) {
        const early2 = talked.toolCalls.every((call) => LOOK.has(call.name));
        state.replyTools = { turn, spoken: state.replyText, calls: talked.toolCalls, runs: early2 ? Promise.all(talked.toolCalls.map(runTool)) : null };
      }
      state.replyDone = true;
      if (id === 0 || state.systemSpoken !== void 0 && !state.systemSpeaking && state.playing.length === 0 && !state.queuedSystem) finishReply();
      else if (state.systemSpoken === void 0) maybeFinishReply();
    } catch (error) {
      if (ctx === callCtx && error.name !== "AbortError" && !ac.signal.aborted) {
        log(String(error), "err");
        bubble.textContent = `(error) ${error.message}`;
      }
    } finally {
      replyRequests.delete(ac);
    }
  }
  function sendPhrase(text, gen, id) {
    const clean = text.replace(/[*_`#>]/g, "").trim();
    if (!clean) return;
    if (state.skipRepeated && alreadySaid(clean)) {
      log(`Already said, skipped: "${clean}"`, "dim");
      return;
    }
    state.said = [...state.said.slice(-40), new Set(words(clean))];
    const t = state.replyTimings;
    if (t && !t.firstPhrase) t.firstPhrase = now3();
    state.firstPhraseSent = true;
    requestSpeech(clean, gen, id);
  }
  function requestSpeech(text, gen, id) {
    state.pendingSpeech.add(id);
    const live = prefs.get().settings;
    const voice = voiceFor({ ...live, ttsEngine: settings.ttsEngine });
    ttsWorker.postMessage({ type: "say", text, gen, id, voice, speed: live.speed });
  }
  function interrupt() {
    if (state.phase !== "speaking" && state.phase !== "thinking") return;
    const t0 = now3();
    if (state.systemSpoken !== void 0 && state.systemHeard) state.systemSpoken += ` ${state.systemHeard}\u2026`;
    const heard = stopAudio();
    state.abort?.abort();
    const gen = ++state.gen;
    ttsWorker.postMessage({ type: "cancel", gen });
    state.systemSpeaking = false;
    dictation?.resume();
    if (!heard && state.relaying) {
      state.replyBubble?.remove();
      state.replyFinished = true;
      state.history.push({ role: "assistant", content: "[interrupted before speaking]" });
    } else if (!heard && state.history.at(-1)?.role === "user") {
      state.history.pop();
      state.carry = `${state.lastUserRaw} ${state.carry}`.trim();
      state.agentQueue.unshift(...state.lastAgentLines);
      state.lastAgentLines = [];
      state.replyTools = null;
      state.userBubble?.remove();
      state.replyBubble?.remove();
      state.replyFinished = true;
      log(`Joined to the next words: "${state.carry}"`, "warn");
    } else if (!state.replyFinished && state.replyText) {
      state.replyFinished = true;
      const dropped = state.replyTools?.calls.filter((call) => !LOOK.has(call.name)).map((call) => call.name) ?? [];
      state.replyTools = null;
      const note = dropped.length ? ` [tool calls not done, the user talked over them: ${dropped.join(", ")}]` : "";
      state.history.push({ role: "assistant", content: `${heard ? `${heard} [interrupted by the user]` : "[interrupted before speaking]"}${note}` });
      log(`Interrupted after: "${heard || "nothing"}" (${Math.round(now3() - t0)} ms to stop)`, "warn");
    }
  }
  function onVad(msg) {
    if (msg.type === "log") return log(msg.message, "warn");
    if (msg.inputEpoch !== void 0 && (muted || msg.inputEpoch !== inputEpoch)) return;
    if (state.phase === "loading" && msg.type !== "ready" && msg.type !== "level" && msg.type !== "error") return;
    switch (msg.type) {
      case "ready":
        ready.vad = msg;
        log(`VAD + Smart Turn ready in ${msg.ms} ms (${msg.threads} WASM threads; Smart Turn: ${msg.smartTurnProvider})`);
        checkReady();
        break;
      case "level":
        micLevel = Math.min(1, msg.level * 4);
        $("prob").textContent = msg.p.toFixed(2);
        break;
      case "speech-start":
        stopSample();
        if (prefs.get().settings.bargeIn && (state.phase === "speaking" || state.phase === "thinking")) {
          interrupt();
        }
        if (state.sttFor?.kind === "final") state.carryId = state.sttFor.id;
        dropEarlyReply();
        warmTalker();
        setPhase("user");
        state.turnId++;
        state.specText = null;
        break;
      case "vad-stop": {
        state.timings = { speechEnd: msg.speechEndAt, vadStop: msg.at };
        log(`VAD stop (${(msg.audio.length / 16e3).toFixed(1)} s of audio)`);
        warmTalker();
        if (settings.startEarly && sttWorker) {
          state.specAudioLen = msg.audio.length;
          state.specText = null;
          const id = ++state.sttId;
          state.sttFor = { id, kind: "spec", turnId: state.turnId, len: msg.audio.length };
          sttWorker.postMessage({ type: "transcribe", id, audio: msg.audio }, [msg.audio.buffer]);
        }
        break;
      }
      case "turn-incomplete":
        if (state.timings) {
          state.timings.smartTurnMs = msg.ms;
          state.timings.smartTurnP = msg.p;
        }
        log(`Smart Turn: not finished (p=${msg.p.toFixed(2)}, ${msg.ms} ms). Waiting\u2026`, "dim");
        setPhase("user");
        break;
      case "turn-end": {
        const t = state.timings ?? { speechEnd: msg.speechEndAt };
        t.turnEnd = msg.at;
        t.turnReason = msg.reason === "smart-turn" ? `Smart Turn p=${msg.p.toFixed(2)} in ${msg.ms} ms` : msg.reason;
        if (msg.reason === "smart-turn") {
          t.smartTurnMs = msg.ms;
          t.smartTurnP = msg.p;
        }
        state.timings = t;
        log(`Turn over: ${t.turnReason}`);
        setPhase("thinking");
        if (dictation) {
          const id = ++state.sttId;
          state.sttFor = { id, kind: "final", turnId: state.turnId, len: msg.audio.length };
          dictation.takeTurn().then(({ text, ms: ms2 }) => {
            if (state.sttFor?.id !== id) return;
            log(`Dictation (${ms2} ms to settle): "${text}"`, "dim");
            userTurn(text, ms2);
          });
          break;
        }
        if (state.sttFor?.kind === "spec" && Math.abs(state.sttFor.len - msg.audio.length) < 16e3 * 0.3) {
          state.sttFor.kind = "final";
          t.specUsed = true;
          if (state.specText !== null) userTurn(state.specText, state.specMs);
        } else {
          dropEarlyReply();
          const id = ++state.sttId;
          state.sttFor = { id, kind: "final", turnId: state.turnId, len: msg.audio.length };
          sttWorker.postMessage({ type: "transcribe", id, audio: msg.audio }, [msg.audio.buffer]);
        }
        break;
      }
      case "error":
        workerError("VAD", msg.message);
        break;
    }
  }
  function onStt(msg) {
    if (msg.type === "progress") return progress("stt", msg);
    if (msg.type === "ready") {
      ready.stt = msg;
      log(`STT ready: ${msg.model} on ${msg.device} (${msg.dtype}) in ${msg.ms} ms`);
      return checkReady();
    }
    if (msg.type === "error") return workerError("STT", msg.message);
    if (msg.type === "text" && msg.id === state.carryId) {
      state.carry = `${state.carry} ${msg.text}`.trim();
      state.carryId = null;
      log(`STT (${msg.ms} ms), kept for the next turn: "${msg.text}"`, "dim");
      return;
    }
    if (msg.type !== "text" || msg.id !== state.sttFor?.id) return;
    log(`STT (${msg.ms} ms): "${msg.text}"`, "dim");
    if (state.sttFor.kind === "spec") {
      state.specText = msg.text;
      state.specMs = msg.ms;
      if (state.phase === "user") startEarlyReply(msg.text);
    } else userTurn(msg.text, msg.ms);
  }
  function userTurn(text, ms2) {
    state.sttFor = null;
    if (state.timings) {
      state.timings.text = now3();
      state.timings.sttMs = ms2;
    }
    const clean = `${state.carry ?? ""} ${text.replace(/^\[.*?\]$/, "")}`.trim();
    state.carry = "";
    if (!clean || isNoise(clean)) {
      dropEarlyReply();
      log("Empty or noise transcript: ignored", "dim");
      setPhase("listening");
      return;
    }
    state.userBubble = say("user", clean);
    reply(clean);
  }
  function onTts(msg) {
    if (msg.type === "progress") return progress("tts", msg);
    if (msg.type === "ready") {
      ready.tts = msg;
      log(`${TTS[settings.ttsEngine].short} ready on ${msg.device} (${msg.dtype}) in ${msg.ms} ms`);
      return checkReady();
    }
    if (msg.type === "error") {
      if (msg.id !== void 0 && msg.gen === state.gen && state.pendingSpeech.delete(msg.id)) {
        log(`TTS: ${msg.message}`, "err");
        return maybeFinishReply();
      }
      return workerError("TTS", msg.message);
    }
    if (msg.type === "audio-done") {
      if (msg.gen === state.gen) state.pendingSpeech.delete(msg.id);
      return maybeFinishReply();
    }
    if (msg.type.startsWith("system-")) return onSystemSpeech(msg);
    if (msg.type === "audio") {
      if (typeof msg.id === "string") {
        if (msg.id === `sample-${sampleId}` && msg.gen === state.gen) {
          const source = audioSource(msg.audio, msg.rate);
          sampleSource = source;
          source.onended = () => {
            if (sampleSource === source) sampleSource = null;
          };
          source.start(Math.max(ctx.currentTime + 0.01, state.playEnd));
        }
        return;
      }
      const t = state.replyTimings;
      if (t && !t.firstAudio && msg.gen === state.gen) {
        t.firstAudio = msg.at;
        t.ttsMs = msg.ms;
      }
      log(`${TTS[settings.ttsEngine].short}: ${msg.ms} ms for ${(msg.audio.length / msg.rate).toFixed(2)} s of speech`, "dim");
      play(msg.audio, msg.rate, msg.text, msg.gen, msg.id);
      if (msg.gen === state.gen && !TTS[settings.ttsEngine].streams) state.pendingSpeech.delete(msg.id);
    }
  }
  function progress(kind, p) {
    if (p.status === "note") return log(p.message, "warn");
    if (state.phase !== "loading") return;
    const file = `${kind}:${p.name ?? ""}:${p.file}`;
    if (p.status === "progress" && p.total && Number.isFinite(p.loaded)) {
      loads.set(file, { loaded: p.loaded, total: p.total });
    } else if (p.status === "done" && loads.has(file)) {
      loads.get(file).loaded = loads.get(file).total;
    } else return;
    const parts = [...loads.values()];
    const done = parts.reduce((sum, part) => sum + part.loaded, 0);
    const total = parts.reduce((sum, part) => sum + part.total, 0);
    loadLabel = `Loading models \xB7 ${(done / 1e6).toFixed(0)} / ${(total / 1e6).toFixed(0)} MB`;
    showPhase();
  }
  function checkReady() {
    if (state.phase === "loading" && ready.vad && ready.stt && ready.tts) {
      setPhase("listening");
      prefs.setSample(playSample);
      log("Ready. Talk.", "ok");
      report({ kind: "load", vadMs: ready.vad.ms, sttMs: ready.stt.ms, ttsMs: ready.tts.ms });
      startNudge();
    }
  }
  let lastHeard = now3();
  let nudged = 0;
  function startNudge() {
    lastHeard = now3();
    clearInterval(nudgeTimer);
    nudgeTimer = setInterval(() => {
      if (state.phase === "user") nudged = 0;
      if (state.phase === "listening") maybeRelay(false);
      if (muted || state.phase !== "listening" || state.agentBusy) {
        lastHeard = now3();
        return;
      }
      const quiet = now3() - lastHeard;
      const first = settings.nudge * 1e3;
      if (first > 0 && nudged === 0 && quiet > first) {
        nudged = 1;
        speakFixed("I'm here whenever you're ready.");
      } else if (first > 0 && nudged === 1 && quiet > 6e4) {
        nudged = 2;
        speakFixed("Are you still there? I can't hear you.");
      }
    }, 500);
  }
  function speakFixed(text) {
    stopSample();
    const gen = ++state.gen;
    state.playedLog = [];
    state.systemSpoken = settings.ttsEngine === "system" ? "" : void 0;
    state.replyText = text;
    state.replyDone = true;
    state.replyFinished = false;
    state.pendingSpeech = /* @__PURE__ */ new Set();
    state.timings = state.replyTimings = null;
    say("assistant nudge", text);
    ttsWorker.postMessage({ type: "cancel", gen });
    requestSpeech(text, gen, 0);
  }
  async function start() {
    if (state.phase !== "off" || unmounted) return;
    const attempt = state;
    const heldFocus = document.activeElement === $("start");
    $("callError").hidden = true;
    $("chat").replaceChildren();
    $("chat").hidden = true;
    $("workLog").replaceChildren();
    renderBoard(root, null);
    $("lastCall").hidden = true;
    resetCaptions();
    callStartedAt = Date.now();
    $("timings").innerHTML = EMPTY_TIMINGS;
    $("fall").replaceChildren();
    $("bigMs").hidden = true;
    $("bigNote").textContent = "Timings show after your first turn.";
    $("summary").textContent = "";
    setPhase("loading");
    if (heldFocus) $("end").focus({ preventScroll: true });
    try {
      let worker2 = function(name, onMessage) {
        const w = new Worker(`${io.base}${name}-worker.js`, { type: "module" });
        w.onmessage = (event) => {
          if (state === attempt) onMessage(event.data);
        };
        w.onerror = (event) => {
          if (state === attempt) workerError(name, event.message);
        };
        return w;
      };
      var worker = worker2;
      const callCtx = new AudioContext({ sampleRate: 16e3 });
      ctx = callCtx;
      outGain = callCtx.createGain();
      analyser = callCtx.createAnalyser();
      analyser.fftSize = 512;
      outGain.connect(analyser);
      analyser.connect(callCtx.destination);
      clearInterval(levelTimer);
      levelTimer = setInterval(levelTick, 33);
      await Promise.all([prefs.refresh(), prefs.loadModels()]);
      if (state !== attempt) return;
      const next = prefs.get();
      settings = next.settings;
      talker = resolveTalker(settings.talkerModel, next.models);
      const light = phoneEngines(settings, {
        STT,
        TTS,
        dictationAvailable,
        systemVoicesAvailable: () => "speechSynthesis" in globalThis
      });
      if (light.swapped.length) {
        settings = { ...settings, sttModel: light.sttModel, ttsEngine: light.ttsEngine };
        log(`On a phone: lighter engines for this call (${light.swapped.join(", ")})`, "warn");
      }
      stage("settings", { sttModel: settings.sttModel, ttsEngine: settings.ttsEngine, swapped: light.swapped });
      void cleanupModelCache(settings).catch(() => {
      });
      if (next.prefsError) log(next.prefsError, "warn");
      if (next.modelsError) log(next.modelsError, "warn");
      $("diagnostics").open = settings.showTimings;
      showEngines();
      let adapter = null;
      const voiceSpec = TTS[settings.ttsEngine];
      const ttsWanted = voiceSpec.cpuOnly ? "wasm" : voiceSpec.gpuOnly ? "webgpu" : settings.ttsDevice;
      const wantsGpu = settings.sttDevice === "webgpu" || ttsWanted === "webgpu";
      if (wantsGpu && navigator.gpu) {
        try {
          adapter = await navigator.gpu.requestAdapter();
        } catch {
        }
      }
      if (state !== attempt) return;
      const device = (wanted) => wanted === "webgpu" && adapter ? "webgpu" : "wasm";
      devices = { stt: device(settings.sttDevice), tts: device(ttsWanted) };
      if (voiceSpec.gpuOnly && devices.tts !== "webgpu") {
        throw new Error(`${voiceSpec.short} needs WebGPU, and this browser or device has none. Pick another voice.`);
      }
      showEngines();
      if (wantsGpu && !adapter) log("WebGPU is not available here: using WASM", "warn");
      log(`Cross-origin isolated: ${crossOriginIsolated} (WASM threads ${crossOriginIsolated ? "on" : "off"})`);
      const info = adapter?.info;
      callInfo = {
        ...deviceInfo(),
        device: settings.sttDevice,
        crossOriginIsolated,
        hardwareConcurrency: navigator.hardwareConcurrency,
        userAgent: navigator.userAgent,
        webgpuAdapter: info ? { vendor: info.vendor, architecture: info.architecture, device: info.device, description: info.description } : null
      };
      const mic = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true }
      });
      if (state !== attempt) {
        mic.getTracks().forEach((track) => track.stop());
        return;
      }
      stream = mic;
      await callCtx.audioWorklet.addModule(`${io.base}capture-worklet.js`);
      if (state !== attempt) return;
      const src = callCtx.createMediaStreamSource(mic);
      capture = new AudioWorkletNode(callCtx, "capture");
      src.connect(capture);
      vadWorker = worker2("vad", onVad);
      const sttSpec = STT[settings.sttModel];
      if (sttSpec.dictation) {
        if (!dictationAvailable()) throw new Error("This browser has no dictation. Pick a speech-to-text model.");
        dictation = createDictationStt({
          onLog: (m, error) => {
            log(m, "dim");
            if (error) stage("dictation recovered", { error });
          },
          // In Pi Pocket's own words. Fatal (the mic is blocked, no microphone): the call cannot hear, so it
          // says so on screen, not only in the log.
          onError: (m, fatal) => {
            log(m, fatal ? "err" : "warn");
            if (fatal) showCallError(m);
          }
        });
        dictation.start();
        ready.stt = { ms: 0, model: "dictation", device: "browser", dtype: "-" };
      } else {
        sttWorker = worker2(sttSpec.worker ?? "stt", onStt);
      }
      const ttsSpec = TTS[settings.ttsEngine];
      if (ttsSpec.system) {
        ttsWorker = createSystemSpeaker((data) => {
          if (state === attempt) onTts(data);
        });
      } else {
        ttsWorker = worker2(ttsSpec.worker, onTts);
      }
      const channel = new MessageChannel();
      capture.port.postMessage({ port: channel.port1 }, [channel.port1]);
      vadWorker.postMessage({ type: "port", port: channel.port2 }, [channel.port2]);
      const { smartTurn, threshold, startFrames, stopFrames, turnProbability, fallbackMs, silenceMs } = settings;
      vadWorker.postMessage({
        type: "settings",
        settings: { smartTurn, threshold, startFrames, stopFrames, turnProbability, fallbackMs, silenceMs }
      });
      const loads2 = [
        ["vad", () => vadWorker.postMessage({ type: "load", device: device(settings.sttDevice) })],
        ["stt", () => sttWorker?.postMessage({ type: "load", model: sttSpec.model, dtype: sttSpec.dtype, device: devices.stt })],
        ["tts", () => ttsWorker.postMessage({ type: "load", device: devices.tts, light: isPhone() })]
      ];
      if (!isPhone()) {
        for (const [name, load] of loads2) {
          stage(`load ${name}`);
          load();
        }
      } else {
        for (const [name, load] of loads2) {
          if (ready[name]) continue;
          stage(`load ${name}`);
          load();
          await until(() => ready[name] || state !== attempt);
          if (state !== attempt) return;
        }
      }
    } catch (error) {
      if (state === attempt) failStart(error.message);
    }
  }
  function stage(name, extra = {}) {
    try {
      io.report?.({ kind: "stage", stage: name, ...deviceInfo(), userAgent: navigator.userAgent, ...extra }, { keepalive: true });
    } catch {
    }
  }
  function until(done) {
    return new Promise((resolve) => {
      const check = () => done() ? resolve() : setTimeout(check, 100);
      check();
    });
  }
  function showCallError(message) {
    $("callError").textContent = message;
    $("callError").hidden = false;
  }
  function failStart(message) {
    stage("failed", { message });
    log(`Start failed: ${message}`, "err");
    endCall();
    $("callError").textContent = `Start failed: ${message}`;
    $("callError").hidden = false;
  }
  function workerError(worker, message) {
    if (state.phase === "loading") failStart(`${worker}: ${message}`);
    else log(`${worker}: ${message}`, "err");
  }
  function toggleMute() {
    muted = !muted;
    capture.port.postMessage({ muted, inputEpoch: ++inputEpoch });
    micLevel = 0;
    $("prob").textContent = "0.00";
    if (muted) dictation?.drop();
    if (muted && state.phase === "user") {
      if (state.sttFor?.kind === "spec") state.sttFor = null;
      state.specText = null;
      state.timings = null;
      state.phase = state.playing.length ? "speaking" : "listening";
    }
    showPhase();
  }
  function endCall() {
    const heldFocus = document.activeElement === $("end") || document.activeElement === $("mute");
    for (const request of replyRequests) request.abort();
    replyRequests.clear();
    stopSample();
    stopAudio();
    state = freshState(state.gen + 1);
    clearInterval(nudgeTimer);
    for (const timer of playedTimers) clearTimeout(timer);
    playedTimers.clear();
    stream?.getTracks().forEach((track) => track.stop());
    for (const worker of [vadWorker, sttWorker, ttsWorker]) worker?.terminate();
    dictation?.stop();
    clearInterval(levelTimer);
    if (ctx && ctx.state !== "closed") ctx.close().catch(() => {
    });
    ctx = stream = capture = vadWorker = sttWorker = ttsWorker = dictation = outGain = analyser = null;
    micLevel = 0;
    ready = devices = {};
    callInfo = null;
    muted = false;
    inputEpoch = nudged = 0;
    loads.clear();
    loadLabel = PHASE_LABELS.loading;
    $("prob").textContent = "0.00";
    if (prefs.get().sample === playSample) prefs.setSample(null);
    resetCaptions();
    showLastCall(root, callStartedAt);
    showPhase();
    showEngines();
    showTasks(null);
    if ($("lanes").children.length) $("boardHead").textContent = "At hang-up. Work continues in this session.";
    if (heldFocus && !unmounted) $("start").focus({ preventScroll: true });
  }
  root.innerHTML = PAGE_HTML;
  root.classList.add("vcp", "vcp-call");
  orb = createOrb($("orb"));
  $("minimize").onclick = () => io.minimize?.();
  $("settings").onclick = $("engines").onclick = io.openSettings ?? null;
  $("start").onclick = () => {
    io.onStart?.();
    start();
  };
  $("end").onclick = endCall;
  $("mute").onclick = toggleMute;
  $("clear").onclick = () => {
    try {
      localStorage.removeItem("x.voice-call-proto.runs");
    } catch {
    }
    $("summary").textContent = "";
    if (!$("bigMs").hidden) $("bigNote").textContent = "from your last word to Pi's voice.";
  };
  tabs = createTabs(root, (name) => {
    const list = name === "transcript" ? $("chat") : name === "work" ? $("workLog") : null;
    if (list) list.scrollTop = list.scrollHeight;
    if (name === "talk") {
      capKey = "";
      showCaptions();
    }
  });
  root.addEventListener("click", (event) => {
    const go = event.target.closest("[data-go]");
    if (go) tabs.select(go.dataset.go, { focus: true });
    const open = event.target.closest("[data-open]");
    if (open) io.openSession?.(Number(open.dataset.open));
  });
  $("needsBanner").onclick = () => tabs.select("work", { focus: true });
  function showTasks(board) {
    const valid = board && Array.isArray(board.sides) ? board : null;
    const needs = state.phase !== "off" ? renderBoard(root, valid) : [];
    const count = $("workCount");
    count.hidden = !needs.length;
    count.innerHTML = needs.length ? `${needs.length}<span class="vcp-sr"> need you</span>` : "";
    $("needsBanner").hidden = !needs.length;
    $("needsText").innerHTML = needsText(needs);
  }
  let showByDefault;
  const syncPrefs = ({ settings: next }) => {
    showEngines();
    if (state.phase === "off" && showByDefault !== next.showTimings) {
      $("diagnostics").open = next.showTimings;
      showByDefault = next.showTimings;
    }
  };
  syncPrefs(prefs.get());
  showPhase();
  const unsubscribe = prefs.subscribe(syncPrefs);
  prefs.refresh();
  prefs.loadModels();
  if (!window.isSecureContext) log("This page needs https for the microphone.", "err");
  log(`WebGPU here: ${"gpu" in navigator ? "yes" : "no"}. Cross-origin isolated: ${crossOriginIsolated}.`, "dim");
  function destroy() {
    if (unmounted) return;
    unmounted = true;
    unsubscribe();
    endCall();
    orb?.destroy();
    orb = null;
    root.replaceChildren();
  }
  return {
    destroy,
    end: endCall,
    toggleMute: () => {
      if (capture) toggleMute();
    },
    state: callState,
    /** An update from the session's agent (the extension's `thinker` event). */
    agent: onAgent,
    /** The call's task board, from the server: the Work tab, its badge, and the Talk tab's banner. */
    tasks: showTasks,
    /** The panel shows again: scroll the transcript and the work log to their ends. */
    shown() {
      for (const list of [$("chat"), $("workLog")]) list.scrollTop = list.scrollHeight;
    }
  };
}
export {
  callConfig,
  createOrb,
  createPrefs,
  createSettingsSheet,
  menuHint,
  mount,
  startFork,
  takeOldForkSettings
};
