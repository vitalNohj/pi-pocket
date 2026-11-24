// PROTOTYPE, throwaway. Phones: a mobile browser kills a tab that holds too much memory, and the page then reloads
// (a white page, or "could not connect" while it comes back). A call loads several models at once, so on a phone the
// heavy ones are swapped for light ones, and every stage is reported to the server, so a crash leaves a trace.

/** True on a phone or tablet browser. */
export function isPhone() {
    if (navigator.userAgentData?.mobile) return true;
    return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)
        // iPadOS reports itself as a Mac with touch.
        || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

/** What this device can hold, in a few words for the log and the report. */
export function deviceInfo() {
    return {
        phone: isPhone(),
        deviceMemory: navigator.deviceMemory ?? null,
        cores: navigator.hardwareConcurrency ?? null,
    };
}

// Light enough for a phone: what each heavy engine becomes there. Dictation and system voices download nothing.
// Moonshine tiny comes before dictation: on Android, dictation and the call's own mic can fight over the microphone.
const PHONE_STT = ["moonshine-tiny", "dictation", "whisper-tiny.en"];
const PHONE_TTS = ["system", "kitten-nano", "kitten-mini", "piper", "mms", "kokoro"];

/**
 * The engines a call uses on this device. On a phone, an engine not on the light lists is swapped for the first
 * light one this browser can use; `swapped` says what changed, to show it. Kokoro stays, but at q8 (see tts-worker).
 */
export function phoneEngines(settings, { STT, TTS, dictationAvailable, systemVoicesAvailable }) {
    if (!isPhone()) return { sttModel: settings.sttModel, ttsEngine: settings.ttsEngine, swapped: [] };
    const swapped = [];
    let { sttModel, ttsEngine } = settings;
    if (!PHONE_STT.includes(sttModel)) {
        const next = PHONE_STT.find((id) => STT[id] && (id !== "dictation" || dictationAvailable()));
        swapped.push(`${STT[sttModel]?.short ?? sttModel} → ${STT[next].short}`);
        sttModel = next;
    }
    if (!PHONE_TTS.includes(ttsEngine)) {
        const next = PHONE_TTS.find((id) => TTS[id] && (id !== "system" || systemVoicesAvailable()));
        swapped.push(`${TTS[ttsEngine]?.short ?? ttsEngine} → ${TTS[next].short}`);
        ttsEngine = next;
    }
    return { sttModel, ttsEngine, swapped };
}
