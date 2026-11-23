// PROTOTYPE. Voice choices shared by the workers and the settings sheet.
export const TTS_ENGINES = {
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
        ],
        defaultVoice: "en_US-hfc_female-medium",
        download: "~63–121 MB per voice",
    },
};
