// PROTOTYPE. Voice choices shared by the workers and the settings sheet.
const namedVoices = (names) => names.map((name) => [name, name]);
const kittenVoices = namedVoices(["Bella", "Jasper", "Luna", "Bruno", "Rosie", "Hugo", "Kiki", "Leo"]);
const englishVoice = [["default", "Default (English)"]];
// Kokoro 1.0's voices (kokoro-js 1.2.1). The label is the name after the accent and gender prefix, as in the sheet.
const kokoroVoices = [
    "af_heart", "af_alloy", "af_aoede", "af_bella", "af_jessica", "af_kore", "af_nicole", "af_nova",
    "af_river", "af_sarah", "af_sky", "am_adam", "am_echo", "am_eric", "am_fenrir", "am_liam",
    "am_michael", "am_onyx", "am_puck", "am_santa", "bf_alice", "bf_emma", "bf_isabella", "bf_lily",
    "bm_daniel", "bm_fable", "bm_george", "bm_lewis",
].map((id) => [id, id[3].toUpperCase() + id.slice(4)]);

// Qwen3-TTS CustomVoice's 9 speakers, with the model card's native language of each. All of them speak English here.
const qwenVoices = [
    ["ryan", "Ryan (English, male)"], ["aiden", "Aiden (English, male)"], ["vivian", "Vivian (Chinese, female)"],
    ["serena", "Serena (Chinese, female)"], ["uncle_fu", "Uncle Fu (Chinese, male)"], ["dylan", "Dylan (Beijing, male)"],
    ["eric", "Eric (Sichuan, male)"], ["ono_anna", "Ono Anna (Japanese, female)"], ["sohee", "Sohee (Korean, female)"],
];

export const TTS_ENGINES = {
    supertonic: {
        voices: namedVoices(["F1", "F2", "F3", "F4", "F5", "M1", "M2", "M3", "M4", "M5"]),
        defaultVoice: "F1",
    },
    "kitten-nano": { voices: kittenVoices, defaultVoice: "Bella" },
    "kitten-mini": { voices: kittenVoices, defaultVoice: "Bella" },
    "kitten-micro": { voices: kittenVoices, defaultVoice: "Bella" },
    "supertonic-1": {
        voices: namedVoices(["F1", "F2", "F3", "F4", "F5", "M1", "M2", "M3", "M4", "M5"]),
        defaultVoice: "F1",
    },
    mms: { voices: englishVoice, defaultVoice: "default" },
    speecht5: { voices: englishVoice, defaultVoice: "default" },
    // The same Kokoro voices; these engines only fix the precision.
    "kokoro-fp32": { voices: kokoroVoices, defaultVoice: "af_heart" },
    "kokoro-fp16": { voices: kokoroVoices, defaultVoice: "af_heart" },
    "supertonic-3": {
        voices: namedVoices(["F1", "F2", "F3", "F4", "F5", "M1", "M2", "M3", "M4", "M5"]),
        defaultVoice: "F1",
    },
    // Chatterbox clones a voice from a short recording. "default" is the model's own reference recording.
    chatterbox: { voices: [["default", "Default (reference voice)"]], defaultVoice: "default" },
    "chatterbox-turbo": { voices: [["default", "Default (reference voice)"]], defaultVoice: "default" },
    // OuteTTS 0.2's built-in English speakers (outetts 0.2.0).
    outetts: {
        voices: [
            ["female_1", "Female 1"], ["female_2", "Female 2"],
            ["male_1", "Male 1"], ["male_2", "Male 2"], ["male_3", "Male 3"], ["male_4", "Male 4"],
        ],
        defaultVoice: "female_1",
    },
    // Orpheus 3B 0.1 (fine-tuned)'s eight English voices, in the model card's order of quality.
    orpheus: {
        voices: ["tara", "leah", "jess", "leo", "dan", "mia", "zac", "zoe"].map((id) => [id, id[0].toUpperCase() + id.slice(1)]),
        defaultVoice: "tara",
    },
    // Kyutai Pocket TTS: the English stock voice that pocket-tts-fast ships as an embedding.
    "pocket-tts": { voices: [["alba", "Alba"]], defaultVoice: "alba" },
    // MOSS-TTS-Nano's built-in voices (prompt audio codes in the WebGPU build's moss.json).
    "moss-tts-nano": {
        voices: [
            ["Ava", "Ava (English, female)"], ["Bella", "Bella (English, female)"],
            ["Adam", "Adam (English, male)"], ["Nathan", "Nathan (English, male)"],
            ["Junhao", "Junhao (Chinese, male)"], ["Zhiming", "Zhiming (Chinese, male)"], ["Weiguo", "Weiguo (Chinese, male)"],
            ["Xiaoyu", "Xiaoyu (Chinese, female)"], ["Yuewen", "Yuewen (Chinese, female)"], ["Lingyu", "Lingyu (Chinese, female)"],
        ],
        defaultVoice: "Ava",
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
            ["X6NceqF285Gr04gb", "Alfie (UK)"],
        ],
        defaultVoice: "default",
        download: "~65 MB",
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
            ["en_GB-cori-high", "Cori (UK, high)"],
        ],
        defaultVoice: "en_US-hfc_female-medium",
        download: "~63–137 MB per voice",
    },
};
