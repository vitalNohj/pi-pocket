// The call's speech engines: what each one is, which pack of `manifest.json` it needs (none for the browser's own),
// and its voices. The person picks one engine that hears and one that speaks, in this browser.

/** Engines that hear speech: they turn the person's words into text. */
export const HEARING = [
    {
        id: "browser",
        label: "Browser dictation",
        note: "No download. The browser sends the audio to its own speech service (Chrome sends it to Google).",
    },
    {
        id: "moonshine",
        pack: "moonshine",
        label: "Moonshine base",
        note: "Runs on this device. English. MIT licence.",
    },
    {
        id: "whisper",
        pack: "whisper",
        label: "Whisper base.en",
        note: "Runs on this device. English. MIT licence.",
    },
];

/** Engines that speak: they turn the talker's words into sound. */
export const SPEAKING = [
    {
        id: "browser",
        label: "Browser voices",
        note: "No download. The voices of this device's system.",
        voices: [],
    },
    {
        id: "kitten",
        pack: "kitten",
        label: "Kitten TTS nano",
        note: "Runs on this device. English. Apache-2.0 licence.",
        voices: [
            ["expr-voice-5-m", "Leo"],
            ["expr-voice-5-f", "Kiki"],
            ["expr-voice-2-f", "Bella"],
            ["expr-voice-2-m", "Jasper"],
            ["expr-voice-3-f", "Luna"],
            ["expr-voice-3-m", "Bruno"],
            ["expr-voice-4-f", "Rosie"],
            ["expr-voice-4-m", "Hugo"],
        ],
    },
    {
        id: "kokoro",
        pack: "kokoro",
        label: "Kokoro 82M",
        note: "Runs on this device. English. Apache-2.0 licence.",
        voices: [
            ["af_heart", "Heart (American)"],
            ["af_bella", "Bella (American)"],
            ["am_michael", "Michael (American)"],
            ["bf_emma", "Emma (British)"],
            ["bm_george", "George (British)"],
        ],
    },
];
