// PROTOTYPE. Speech to text through the browser's own speech recognition, the one Pi Pocket's dictation uses: Google's
// in Chrome, the computer's own (sherpa-onnx) in the desktop app, which stands one in. It listens for the whole call;
// the call's voice detection still decides when a turn ends, and then takes the words heard since the last turn.

const now = () => performance.timeOrigin + performance.now();
const Recognizer = () => globalThis.SpeechRecognition ?? globalThis.webkitSpeechRecognition;

export const dictationAvailable = () => typeof Recognizer() === "function";

/** How long a turn's end waits for the recognizer to settle the last words, at most. */
const SETTLE_MS = 700;

/**
 * The recognizer's errors in Pi Pocket's own words, as its mic says them (web/voice.js ERRORS): the same messages for
 * the same problem. An extension cannot import that module, so they are copied here; keep them the same.
 */
export const DICTATION_ERRORS = {
    "not-allowed": "The microphone is blocked. Allow it for this site in the browser's settings.",
    "service-not-allowed": "This browser does not allow dictation here.",
    "no-speech": "No speech heard. Tap the mic and try again.",
    "audio-capture": "No microphone found.",
    network: "Dictation needs the network: the browser recognises speech on its own servers.",
    "language-not-supported": "This browser cannot recognise your language.",
};

/** Errors that a restart cannot fix: the call stops listening and says why, once. */
const FATAL = new Set(["not-allowed", "service-not-allowed", "audio-capture", "language-not-supported"]);

/**
 * Errors that are fatal only before dictation ever worked in this call. Safari on iOS reports "audio-capture" ("No
 * microphone found") for a moment when its own voice takes the audio session: that is not a missing microphone, so the
 * call starts dictation again, quietly, and says so only if it keeps failing.
 */
const TRANSIENT_AFTER_START = new Set(["audio-capture"]);
const MAX_QUIET_RETRIES = 6;

/**
 * `onError(message, fatal)`: a problem to tell the person, in Pi Pocket's words. Fatal: dictation stopped for the call.
 * The language is the browser's, as Pi Pocket's mic uses.
 */
export function createDictationStt({ onLog, onError }) {
    let recognition = null;
    let stopped = false;
    let finals = []; // settled phrases, not yet given to a turn
    let interim = "";
    let lastResultAt = 0;
    let waiters = [];
    let restarts = 0;
    let failed = false;
    let saidNetwork = false;
    let worked = false; // dictation started and heard audio once in this call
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
            // Silence and a stop are normal in a call: the call waits for the person, as on a phone call.
            if (event.error === "no-speech" || event.error === "aborted") return;
            if (TRANSIENT_AFTER_START.has(event.error) && worked && quietRetries < MAX_QUIET_RETRIES) {
                quietRetries++;
                onLog?.(`Dictation: ${event.error} after it worked; starting it again (${quietRetries})`, event.error);
                return;
            }
            const fatal = FATAL.has(event.error);
            if (fatal) failed = true;
            // A network error comes back while it lasts: said once, until words come again.
            if (event.error === "network" && saidNetwork) return;
            if (event.error === "network") saidNetwork = true;
            onError?.(DICTATION_ERRORS[event.error] ?? `Dictation stopped: ${event.error}.`, fatal);
        };
        // Chrome ends a continuous recognition after a while, or after silence: start it again for the rest of the call.
        // Not after an error a restart cannot fix: that would loop.
        rec.onend = () => {
            if (stopped || failed || paused || recognition !== rec) return;
            restarts++;
            const wait = quietRetries ? 300 * quietRetries : restarts > 20 ? 1000 : 50;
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

    /**
     * The words of the turn that just ended. Waits a moment for words still being recognized, then takes the settled
     * ones and what is still interim, and starts the next turn empty.
     */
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

    /** Words heard while Pi spoke or the person was muted do not belong to the next turn. */
    function drop() {
        finals = [];
        interim = "";
    }

    /**
     * Stops listening for a while, keeping the words so far: Safari on iOS cannot recognise and speak at once, so the
     * call pauses dictation while Pi's system voice talks, and resumes it when Pi stops or is talked over.
     */
    function pause() {
        if (paused || stopped || failed) return;
        paused = true;
        try {
            recognition?.stop();
        } catch {}
    }

    function resume() {
        if (!paused || stopped || failed) return;
        paused = false;
        const rec = recognition;
        try {
            rec?.start();
        } catch {
            // Still ending: start once it has ended.
            if (rec) {
                const again = rec.onend;
                rec.onend = () => {
                    rec.onend = again;
                    if (!paused && !stopped && recognition === rec) {
                        try { rec.start(); } catch {}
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
        } catch {}
        recognition = null;
    }

    return { start, takeTurn, drop, stop, pause, resume };
}
