// Voice Call's ears, in a worker: Silero VAD on each 32 ms frame of the microphone, Smart Turn v3.2 when speech
// stops (has the person finished?), then Moonshine or Whisper for the words. All of it runs on this device.
import { loadPack, loadRuntime } from "./runtime.js";

const RATE = 16000;
const FRAME = 512;
const FRAME_MS = 32;
/** Audio kept from before speech starts, so that its first sound is not lost. */
const PREROLL_MS = 700;
const SETTINGS = {
    threshold: 0.6,
    startFrames: 6,
    stopFrames: 6,
    turnProbability: 0.5,
    fallbackMs: 3000,
};

let ort;
let silero;
let sileroState;
let sileroContext = new Float32Array(64);
let smart;
let features;
let hear;
let hearing;

let speaking = false;
let run = 0;
let turnOpen = false;
let turn = [];
let preroll = [];
let quietMs = 0;
let waiting = false;
let busy = false;
const queue = [];
let epoch = 0;
let level = 0;
let lastLevel = 0;

const tell = (message, transfer) => postMessage(message, transfer ?? []);

function concat(frames) {
    const out = new Float32Array(frames.length * FRAME);

    frames.forEach((frame, i) => out.set(frame, i * FRAME));

    return out;
}

async function load({ module, engine }) {
    const progress = (file, bytes) => tell({ type: "progress", file, bytes });
    const runtime = await loadRuntime(module, progress);

    ort = runtime.ort;

    const vad = await loadPack(module, "vad", progress);

    silero = await ort.InferenceSession.create(
        new Uint8Array(await vad.get("silero_vad_v6.onnx").arrayBuffer()),
        { executionProviders: ["wasm"] },
    );
    sileroState = new ort.Tensor("float32", new Float32Array(2 * 128), [2, 1, 128]);
    smart = await ort.InferenceSession.create(
        new Uint8Array(await vad.get("smart-turn-v3.2-cpu.onnx").arrayBuffer()),
        { executionProviders: ["wasm"], graphOptimizationLevel: "all" },
    );
    features = new runtime.transformers.WhisperFeatureExtractor({
        feature_size: 80,
        sampling_rate: RATE,
        hop_length: 160,
        n_fft: 400,
        chunk_length: 8,
        n_samples: 8 * RATE,
        nb_max_frames: 800,
        padding_value: 0,
    });
    await loadPack(module, engine, progress);
    hearing = engine;
    hear = await runtime.transformers.pipeline("automatic-speech-recognition", `local/${engine}`, {
        dtype: "q8",
        // With an ONNX Runtime from outside, Transformers.js knows no device by name: "auto" leaves it to ONNX Runtime.
        device: "auto",
    });
    tell({ type: "ready" });
}

async function vad(frame, at) {
    const input = new Float32Array(64 + FRAME);

    input.set(sileroContext, 0);
    input.set(frame, 64);
    sileroContext = frame.slice(-64);

    const out = await silero.run({
        input: new ort.Tensor("float32", input, [1, input.length]),
        state: sileroState,
        sr: new ort.Tensor("int64", BigInt64Array.from([16000n]), [1]),
    });

    if (at !== epoch) {
        return 0;
    }

    sileroState = out.stateN;

    return out.output.data[0];
}

/** Smart Turn v3.2: the last 8 s, padded with silence before, normalised, as Whisper's log-mel [1, 80, 800]. */
async function finished(audio) {
    const n = 8 * RATE;
    const x = new Float32Array(n);

    if (audio.length >= n) {
        x.set(audio.subarray(audio.length - n));
    } else {
        x.set(audio, n - audio.length);
    }

    let mean = 0;

    for (let i = 0; i < n; i++) {
        mean += x[i];
    }

    mean /= n;

    let variance = 0;

    for (let i = 0; i < n; i++) {
        variance += (x[i] - mean) ** 2;
    }

    const sd = Math.sqrt(variance / n + 1e-7);

    for (let i = 0; i < n; i++) {
        x[i] = (x[i] - mean) / sd;
    }

    const { input_features } = await features(x);
    const out = await smart.run({
        input_features: new ort.Tensor("float32", input_features.data, [1, 80, 800]),
    });

    return out[smart.outputNames[0]].data[0];
}

async function endTurn() {
    const audio = concat(turn);
    const at = epoch;

    turnOpen = false;
    waiting = false;
    turn = [];
    quietMs = 0;
    tell({ type: "thinking" });

    const text = await words(audio);

    if (at === epoch) {
        tell({ type: "heard", text, epoch: at });
    }
}

/** The words in audio at 16 kHz. Moonshine takes audio in steps of 80 samples: pad it with silence. */
async function words(audio) {
    let input = audio;

    if (hearing === "moonshine" && audio.length % 80 !== 0) {
        input = new Float32Array(audio.length + 80 - (audio.length % 80));
        input.set(audio);
    }

    const result = await hear(input, { max_new_tokens: 128 });

    return String(result?.text ?? "").trim();
}

async function onStop() {
    waiting = true;
    quietMs = 0;

    const p = await finished(concat(turn.slice(-Math.ceil((8 * RATE) / FRAME))));

    if (waiting && p > SETTINGS.turnProbability) {
        await endTurn();
    }
}

async function step(frame) {
    const at = epoch;
    let sum = 0;

    for (let i = 0; i < frame.length; i++) {
        sum += frame[i] * frame[i];
    }

    level = Math.max(Math.sqrt(sum / frame.length), level * 0.85);

    const p = await vad(frame, at);

    if (at !== epoch) {
        return;
    }

    const isSpeech = p >= SETTINGS.threshold;

    if (turnOpen) {
        turn.push(frame);
    } else {
        preroll.push(frame);

        if (preroll.length > Math.ceil(PREROLL_MS / FRAME_MS) + SETTINGS.startFrames) {
            preroll.shift();
        }
    }

    run = isSpeech === speaking ? 0 : run + 1;

    if (!speaking && run >= SETTINGS.startFrames) {
        speaking = true;
        run = 0;

        if (!turnOpen) {
            turnOpen = true;
            turn = preroll;
            preroll = [];
        }

        waiting = false;
        tell({ type: "speech" });
    } else if (speaking && run >= SETTINGS.stopFrames) {
        speaking = false;
        run = 0;
        await onStop();
    } else if (!speaking && turnOpen && waiting) {
        quietMs += FRAME_MS;

        if (quietMs >= SETTINGS.fallbackMs) {
            await endTurn();
        }
    }

    if (Date.now() - lastLevel > 60) {
        lastLevel = Date.now();
        tell({ type: "level", level, speaking });
    }
}

async function drain() {
    if (busy) {
        return;
    }

    busy = true;

    try {
        while (queue.length > 0) {
            await step(queue.shift());
        }
    } catch (error) {
        tell({ type: "error", message: String(error?.message ?? error) });
    } finally {
        busy = false;
    }
}

function reset(next) {
    epoch = next;
    queue.length = 0;
    speaking = turnOpen = waiting = false;
    run = quietMs = level = 0;
    turn = [];
    preroll = [];
    sileroContext = new Float32Array(64);

    if (ort !== undefined) {
        sileroState = new ort.Tensor("float32", new Float32Array(2 * 128), [2, 1, 128]);
    }
}

onmessage = async (event) => {
    const message = event.data;

    if (message.type === "load") {
        try {
            await load(message);
        } catch (error) {
            // Without its engine the call cannot hear: the call ends, and lets go of the microphone.
            tell({ type: "error", message: String(error?.message ?? error), fatal: true });
        }
    } else if (message.type === "port") {
        message.port.onmessage = (frameEvent) => {
            if (typeof frameEvent.data?.epoch === "number") {
                reset(frameEvent.data.epoch);

                return;
            }

            if (silero === undefined || hear === undefined) {
                return;
            }

            queue.push(frameEvent.data);

            // Never more than about 2 s behind.
            if (queue.length > 60) {
                queue.splice(0, queue.length - 60);
            }

            void drain();
        };
    } else if (message.type === "test") {
        // For a check without a microphone: words from audio at 16 kHz.
        try {
            tell({ type: "heard", text: await words(message.audio), test: true });
        } catch (error) {
            tell({ type: "error", message: String(error?.message ?? error) });
        }
    }
};
