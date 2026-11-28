// PROTOTYPE. Workers speak one phrase at a time. A cancel drops queued and stale audio.
import { markModelUsed } from "./model-store.js";

export function serveTts(modelId, load) {
    let engine, loading, running;
    let generation = 0;
    const queue = [];
    const now = () => performance.timeOrigin + performance.now();
    const error = (err, id) => postMessage({ type: "error", id, message: String(err?.message ?? err) });
    const progress = (p) => postMessage({ ...p, type: "progress" });

    async function next() {
        if (!engine || running) return;
        running = true;
        while (queue.length) {
            const { id, gen, text, voice, speed } = queue.shift();
            if (gen < generation) continue;
            const start = now();
            try {
                void markModelUsed(modelId);
                const { audio, rate } = await engine.say(text, voice, speed);
                if (gen < generation) continue;
                // Broken audio (NaN samples) plays as silence: say so, rather than a call that goes quiet.
                if (hasNaN(audio)) throw new Error(`The voice made broken audio on ${engine.device ?? "this device"}. Pick another voice, or set its device to CPU.`);
                const at = now();
                postMessage({ type: "audio", id, gen, text, audio, rate, ms: Math.round(at - start), at }, [audio.buffer]);
            } catch (err) {
                if (gen >= generation) error(err, id);
            }
        }
        running = false;
    }

    self.onmessage = async ({ data: msg }) => {
        if (msg.type === "load" && !engine && !loading) {
            loading = true;
            const start = now();
            try {
                await markModelUsed(modelId);
                engine = await load(msg, progress);
                const { voices, dtype, device = msg.device } = engine;
                postMessage({ type: "ready", ms: Math.round(now() - start), device, dtype, voices });
                void next();
            } catch (err) {
                queue.length = 0;
                error(err);
            } finally {
                loading = false;
            }
        } else if (msg.type === "say") {
            queue.push(msg);
            void next();
        } else if (msg.type === "cancel") {
            generation = Math.max(generation, msg.gen);
            queue.length = 0;
        }
    };
}

function hasNaN(audio) {
    for (let i = 0; i < audio.length; i += 97) if (Number.isNaN(audio[i])) return true;
    return false;
}

// For models with no speed control, change PCM playback rate (this also changes pitch).
export function rawSpeech(out, speed = 1) {
    return { audio: out.audio, rate: Math.round(out.sampling_rate * speed) };
}
