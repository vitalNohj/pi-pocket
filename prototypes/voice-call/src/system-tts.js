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

export function createSystemSpeaker(onMessage) {
    const synth = globalThis.speechSynthesis;
    let generation = 0;
    const queue = [];
    let current = null;
    let voices = [];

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
        const mine = () => current === utterance && job.gen >= generation;
        utterance.onstart = () => {
            if (mine()) onMessage({ type: "system-start", id: job.id, gen: job.gen, text: job.text, ms: Math.round(now() - t0), at: now() });
        };
        utterance.onboundary = (event) => {
            if (mine()) onMessage({ type: "system-boundary", id: job.id, gen: job.gen, charIndex: event.charIndex });
        };
        const end = (event) => {
            if (current !== utterance) return;
            current = null;
            if (job.gen >= generation) {
                onMessage({ type: "system-end", id: job.id, gen: job.gen, idle: queue.length === 0, error: event?.error });
            }
            next();
        };
        utterance.onend = end;
        utterance.onerror = end;
        current = utterance;
        synth.speak(utterance);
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
                    synth.cancel();
                }
            }
        },
        terminate() {
            generation = Infinity;
            queue.length = 0;
            if (current) {
                current = null;
                synth?.cancel();
            }
        },
    };
}
