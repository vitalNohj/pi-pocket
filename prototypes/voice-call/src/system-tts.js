// PROTOTYPE. The browser's or the system's own voices (speechSynthesis), in the shape of a TTS worker: the call posts
// it the same messages. Chrome has Google's online voices; the desktop app (Electron) has the computer's own voices.
// It cannot hand back audio, so instead of "audio" it says when each phrase starts, how far it got, and when it ends.

const now = () => performance.timeOrigin + performance.now();

/** The voices there are, waiting a moment for them: Chrome lists them only after `voiceschanged`. */
export function systemVoices(timeout = 1500) {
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

/** How long a phrase may take before the watchdog ends it: Safari on iOS sometimes never fires its end. */
const phraseLimit = (text, rate) => 4000 + (text.length / (12 * (rate || 1))) * 1000;

export function createSystemSpeaker(onMessage) {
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
        const t0 = now();
        let started = false;
        let quietPolls = 0;
        const mine = () => current === utterance && job.gen >= generation;
        utterance.onstart = () => {
            started = true;
            if (mine()) onMessage({ type: "system-start", id: job.id, gen: job.gen, text: job.text, ms: Math.round(now() - t0), at: now() });
        };
        utterance.onboundary = (event) => {
            if (mine()) onMessage({ type: "system-boundary", id: job.id, gen: job.gen, charIndex: event.charIndex });
        };
        const end = (event, why) => {
            if (current !== utterance) return;
            current = null;
            clearInterval(watchdog);
            if (why) onMessage({ type: "system-stuck", id: job.id, gen: job.gen, why, ms: Math.round(now() - t0) });
            if (job.gen >= generation) {
                onMessage({ type: "system-end", id: job.id, gen: job.gen, idle: queue.length === 0, error: event?.error ?? why });
            }
            next();
        };
        utterance.onend = (event) => end(event);
        utterance.onerror = (event) => end(event);
        current = utterance;
        synth.speak(utterance);
        // Safari (iOS above all) can drop a phrase's start or end event, which left the call on "Speaking" for good.
        // The browser's own state says when it stopped talking: two quiet checks in a row end the phrase. A phrase
        // that never starts, or runs far past its length, ends too.
        const limit = phraseLimit(job.text, job.speed);
        clearInterval(watchdog);
        watchdog = setInterval(() => {
            if (current !== utterance) return clearInterval(watchdog);
            const elapsed = now() - t0;
            if (started || elapsed > 1500) {
                quietPolls = synth.speaking || synth.pending ? 0 : quietPolls + 1;
                if (quietPolls >= 2) return end(undefined, started ? "no end event" : "never started");
            }
            if (elapsed > limit) {
                synth.cancel();
                end(undefined, "too long");
            }
        }, 250);
    }

    return {
        async postMessage(msg) {
            if (msg.type === "load") {
                const t0 = now();
                if (!synth) {
                    onMessage({ type: "error", message: "This browser has no speech voices (speechSynthesis)." });
                    return;
                }
                voices = await systemVoices();
                if (!voices.length) {
                    onMessage({ type: "error", message: "This browser lists no speech voices." });
                    return;
                }
                onMessage({ type: "ready", ms: Math.round(now() - t0), device: "system", dtype: "-", voices: voices.map((v) => v.name) });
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
        },
    };
}
