// PROTOTYPE. Speech to text through the browser's own speech recognition, the one Pi Pocket's dictation uses: Google's
// in Chrome, the computer's own (sherpa-onnx) in the desktop app, which stands one in. It listens for the whole call;
// the call's voice detection still decides when a turn ends, and then takes the words heard since the last turn.

const now = () => performance.timeOrigin + performance.now();
const Recognizer = () => globalThis.SpeechRecognition ?? globalThis.webkitSpeechRecognition;

export const dictationAvailable = () => typeof Recognizer() === "function";

/** How long a turn's end waits for the recognizer to settle the last words, at most. */
const SETTLE_MS = 700;

export function createDictationStt({ onLog, onError }) {
    let recognition = null;
    let stopped = false;
    let finals = []; // settled phrases, not yet given to a turn
    let interim = "";
    let lastResultAt = 0;
    let waiters = [];
    let restarts = 0;

    function start() {
        const Rec = Recognizer();
        if (!Rec) throw new Error("This browser has no speech recognition.");
        const rec = new Rec();
        rec.continuous = true;
        rec.interimResults = true;
        rec.lang = navigator.language || "en-US";
        rec.onresult = (event) => {
            lastResultAt = now();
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
            // Silence and a stop are normal in a call; anything else is said once.
            if (event.error === "no-speech" || event.error === "aborted") return;
            onError?.(`Dictation: ${event.error}`);
        };
        // Chrome ends a continuous recognition after a while, or after silence: start it again for the rest of the call.
        rec.onend = () => {
            if (stopped || recognition !== rec) return;
            restarts++;
            setTimeout(() => {
                if (!stopped && recognition === rec) {
                    try {
                        rec.start();
                    } catch (error) {
                        onError?.(`Dictation could not restart: ${error.message}`);
                    }
                }
            }, restarts > 20 ? 1000 : 50);
        };
        recognition = rec;
        rec.start();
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

    function stop() {
        stopped = true;
        settle();
        try {
            recognition?.abort();
        } catch {}
        recognition = null;
    }

    return { start, takeTurn, drop, stop };
}
