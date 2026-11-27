// PROTOTYPE. A settings preview has its own audio context and at most one warm TTS engine.
import { SAMPLE_TEXT, TTS, voiceFor } from "./prefs.js";
import { createSystemSpeaker } from "./system-tts.js";

export function createSamplePlayer({ base = new URL(".", import.meta.url), idleMs = 60_000 } = {}) {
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
        void job.context?.close().catch(() => {});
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
        const label = percent === undefined ? "" : `${percent}%`;
        if (job.label !== label && !job.playing) {
            job.label = label;
            job.update("loading", label);
        }
    }

    function timeout(job) {
        clearTimeout(job.timeout);
        job.timeout = setTimeout(() => finish(job, "error", "No response from the voice engine. Try again."), 120_000);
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
        if (msg.id !== undefined && msg.id !== job.id) return;
        timeout(job);
        if (msg.type === "error") {
            finish(job, "error", msg.message);
        } else if (msg.type === "progress" && msg.file && !job.playing) {
            const key = `${msg.name ?? ""}:${msg.file}`;
            if (msg.total > 0 && Number.isFinite(msg.loaded)) {
                job.files.set(key, [msg.loaded, msg.total]);
            } else if (msg.status === "done" && job.files.has(key)) {
                const total = job.files.get(key)[1];
                job.files.set(key, [total, total]);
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
        const job = { id: ++id, voice: voiceFor(settings), speed: settings.speed, update, sources: new Set(), files: new Map(), end: 0 };
        current = job;
        loading(job);
        timeout(job);
        try {
            // Unlock audio in the click handler, before a model download or GPU probe suspends this function.
            // The voice's own limits win over the Device setting, as in a call.
            let device = spec.cpuOnly ? "wasm" : spec.gpuOnly ? "webgpu" : settings.ttsDevice;
            if (!spec.system) {
                const Context = globalThis.AudioContext ?? globalThis.webkitAudioContext;
                if (!Context) throw new Error("This browser does not have Web Audio.");
                job.context = new Context();
                await job.context.resume();
                if (job !== current) return;
                if (device === "webgpu") {
                    let adapter;
                    try { adapter = await navigator.gpu?.requestAdapter(); } catch {}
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

    return { play, stop, dispose() { stop(); dropSpeaker(); } };
}
