// PROTOTYPE. Silero VAD on every 32 ms frame, and Smart Turn v3.2 when speech stops: Pipecat's turn logic, in JS.
import * as ort from "onnxruntime-web/webgpu";
import { WhisperFeatureExtractor } from "@huggingface/transformers";
import { DEFAULTS, FRAME_MS } from "./prefs.js";
import { fetchModelFile, markModelUsed } from "./model-store.js";

ort.env.wasm.wasmPaths = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/";

const RATE = 16000;
const FRAME = 512; // 32 ms
const PREROLL_MS = 700; // audio kept from before speech started (Pipecat: 500 ms + start delay)
const now = () => performance.timeOrigin + performance.now();
let settings = DEFAULTS;

let silero = null;
let sileroState = null;
let sileroContext = new Float32Array(64);
let smart = null;
let smartOnGpu = false;
let features = null;

// Speech state.
let speaking = false;
let run = 0; // consecutive frames that disagree with the stable state
let turnOpen = false;
let turn = []; // frames of the open turn, preroll included
let preroll = []; // recent frames while no turn is open
let quietMs = 0; // quiet since the last stop, while the turn is open and Smart Turn said "not done"
let waiting = false; // a stop happened and the turn is still open
let lastSpeechAt = 0;
let busy = false; // a frame is being processed (frames queue up behind it)
const queue = [];
let inputEpoch = 0;
let level = 0;
let lastLevelPost = 0;

function concat(frames) {
    const out = new Float32Array(frames.length * FRAME);
    frames.forEach((f, i) => out.set(f, i * FRAME));
    return out;
}

async function load({ device }) {
    const t0 = now();
    await markModelUsed("silero");
    const vadFile = await fetchModelFile("silero", "https://cdn.jsdelivr.net/npm/@ricky0123/vad-web@0.0.31/dist/silero_vad_v6.onnx");
    if (!vadFile.ok) throw new Error(`Cannot load Silero: HTTP ${vadFile.status}`);
    const vadSession = await ort.InferenceSession.create(await vadFile.arrayBuffer(), { executionProviders: ["wasm"] });
    sileroState = new ort.Tensor("float32", new Float32Array(2 * 128), [2, 1, 128]);
    if (!settings.smartTurn) {
        silero = vadSession;
        postMessage({ type: "ready", ms: Math.round(now() - t0), threads: ort.env.wasm.numThreads, smartTurnProvider: "off" });
        return;
    }
    // The CPU build is int8: WebGPU cannot run its int32 DequantizeLinear. The GPU build is fp32 (32 MB).
    const smartUrl = (kind) => `https://huggingface.co/pipecat-ai/smart-turn-v3/resolve/main/smart-turn-v3.2-${kind}.onnx`;
    await markModelUsed("smart-turn");
    const createSmart = async (executionProviders) => {
        const url = smartUrl(executionProviders[0] === "webgpu" ? "gpu" : "cpu");
        const response = await fetchModelFile("smart-turn", url);
        if (!response.ok) throw new Error(`Cannot load Smart Turn: HTTP ${response.status}`);
        return ort.InferenceSession.create(await response.arrayBuffer(), { executionProviders, graphOptimizationLevel: "all" });
    };
    let smartTurnProvider = "wasm";
    if (device === "webgpu") {
        try {
            smart = await createSmart(["webgpu"]);
            // Run it once now: a kernel the GPU cannot run fails here, not in the first turn.
            await smart.run({ input_features: new ort.Tensor("float32", new Float32Array(80 * 800), [1, 80, 800]) });
            // ORT can drop WebGPU when it fails to initialize and create a WASM session instead.
            if (ort.env.webgpu.adapter) {
                smartTurnProvider = "webgpu";
                smartOnGpu = true;
            }
            else postMessage({ type: "log", message: "Smart Turn WebGPU is not available in this worker: using WASM" });
        } catch (error) {
            smart = null;
            postMessage({ type: "log", message: `Smart Turn WebGPU load failed: using WASM (${error?.message ?? error})` });
        }
    }
    smart ??= await createSmart(["wasm"]);
    features = new WhisperFeatureExtractor({
        feature_size: 80,
        sampling_rate: RATE,
        hop_length: 160,
        n_fft: 400,
        chunk_length: 8,
        n_samples: 8 * RATE,
        nb_max_frames: 800,
        padding_value: 0,
    });
    // Start processing frames after both sessions are ready in the shared runtime.
    silero = vadSession;
    postMessage({ type: "ready", ms: Math.round(now() - t0), threads: ort.env.wasm.numThreads, smartTurnProvider });
}

async function vad(frame, epoch) {
    const input = new Float32Array(64 + FRAME);
    input.set(sileroContext, 0);
    input.set(frame, 64);
    sileroContext = frame.slice(-64);
    const out = await silero.run({
        input: new ort.Tensor("float32", input, [1, input.length]),
        state: sileroState,
        sr: new ort.Tensor("int64", BigInt64Array.from([16000n]), [1]),
    });
    if (inputEpoch !== epoch) return;
    sileroState = out.stateN;
    return out.output.data[0];
}

/** Smart Turn v3.2: the last 8 s, zero-padded on the left, normalised, Whisper log-mel [1, 80, 800]. */
async function smartTurn(audio) {
    const t0 = now();
    const n = 8 * RATE;
    const x = new Float32Array(n);
    if (audio.length >= n) x.set(audio.subarray(audio.length - n));
    else x.set(audio, n - audio.length);
    let mean = 0;
    for (let i = 0; i < n; i++) mean += x[i];
    mean /= n;
    let variance = 0;
    for (let i = 0; i < n; i++) variance += (x[i] - mean) ** 2;
    variance /= n;
    const sd = Math.sqrt(variance + 1e-7);
    for (let i = 0; i < n; i++) x[i] = (x[i] - mean) / sd;
    const { input_features } = await features(x);
    const input = { input_features: new ort.Tensor("float32", input_features.data, [1, 80, 800]) };
    let out;
    try {
        out = await smart.run(input);
    } catch (error) {
        // A GPU failure mid-call: move Smart Turn to the CPU for the rest of the call, and run this turn again there.
        if (smartOnGpu) {
            smartOnGpu = false;
            postMessage({ type: "log", message: `Smart Turn failed on WebGPU, moving to WASM: ${error?.message ?? error}` });
            smart = await ort.InferenceSession.create("https://huggingface.co/pipecat-ai/smart-turn-v3/resolve/main/smart-turn-v3.2-cpu.onnx", { executionProviders: ["wasm"], graphOptimizationLevel: "all" });
            out = await smart.run(input);
        } else throw error;
    }
    const p = out[smart.outputNames[0]].data[0];
    return { p, ms: Math.round(now() - t0) };
}

function endTurn(reason, extra = {}) {
    const audio = concat(turn);
    turnOpen = false;
    waiting = false;
    turn = [];
    quietMs = 0;
    postMessage({ type: "turn-end", inputEpoch, reason, audio, speechEndAt: lastSpeechAt, at: now(), ...extra }, [audio.buffer]);
}

async function onStop() {
    waiting = true;
    quietMs = 0;
    const audio = concat(turn);
    // Speculative STT starts now, while Smart Turn decides.
    postMessage({ type: "vad-stop", inputEpoch, audio, speechEndAt: lastSpeechAt, at: now() }, [audio.buffer]);
    if (!settings.smartTurn) return;
    const { p, ms } = await smartTurn(concat(turn.slice(-Math.ceil((8 * RATE) / FRAME))));
    if (!waiting) return; // speech came back meanwhile
    if (p > settings.turnProbability) endTurn("smart-turn", { p, ms });
    else postMessage({ type: "turn-incomplete", inputEpoch, p, ms, at: now() });
}

async function process(frame) {
    const epoch = inputEpoch;
    let sum = 0;
    for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i];
    level = Math.max(Math.sqrt(sum / frame.length), level * 0.85);

    const p = await vad(frame, epoch);
    if (epoch !== inputEpoch) return;
    const isSpeech = p >= settings.threshold;

    if (turnOpen) turn.push(frame);
    else {
        preroll.push(frame);
        const keep = Math.ceil(PREROLL_MS / FRAME_MS) + settings.startFrames;
        if (preroll.length > keep) preroll.shift();
    }

    if (isSpeech === speaking) run = 0;
    else run++;

    if (!speaking && run >= settings.startFrames) {
        speaking = true;
        run = 0;
        if (!turnOpen) {
            turnOpen = true;
            turn = preroll;
            preroll = [];
        }
        waiting = false;
        quietMs = 0;
        postMessage({ type: "speech-start", inputEpoch, at: now() });
    } else if (speaking && run >= settings.stopFrames) {
        speaking = false;
        run = 0;
        lastSpeechAt = now() - settings.stopFrames * FRAME_MS;
        await onStop();
        if (epoch !== inputEpoch) return;
    } else if (!speaking && turnOpen && waiting) {
        quietMs += FRAME_MS;
        const limit = settings.smartTurn ? settings.fallbackMs : settings.silenceMs;
        if (quietMs >= limit) endTurn(settings.smartTurn ? "fallback" : "silence");
    }
    if (speaking) lastSpeechAt = now();

    const t = now();
    if (t - lastLevelPost > 60) {
        lastLevelPost = t;
        postMessage({ type: "level", inputEpoch, level, p, speaking });
    }
}

async function drain() {
    if (busy) return;
    busy = true;
    try {
        while (queue.length) await process(queue.shift());
    } catch (error) {
        postMessage({ type: "error", message: String(error?.stack ?? error) });
    }
    busy = false;
}

onmessage = async (event) => {
    const msg = event.data;
    if (msg.type === "load") {
        try {
            await load(msg);
        } catch (error) {
            postMessage({ type: "error", message: String(error?.stack ?? error) });
        }
    } else if (msg.type === "settings") {
        settings = { ...settings, ...msg.settings };
    } else if (msg.type === "port") {
        msg.port.onmessage = (e) => {
            if (typeof e.data?.inputEpoch === "number") {
                resetInput(e.data.inputEpoch);
                return;
            }
            if (!silero) return;
            queue.push(e.data);
            if (queue.length > 60) queue.splice(0, queue.length - 60); // never fall more than ~2 s behind
            drain();
        };
    }
};

function resetInput(epoch) {
    // Discard frames and partial turns from before the gate changed. The current inference may still finish.
    inputEpoch = epoch;
    queue.length = 0;
    speaking = turnOpen = waiting = false;
    run = quietMs = lastSpeechAt = level = lastLevelPost = 0;
    turn = [];
    preroll = [];
    sileroState = new ort.Tensor("float32", new Float32Array(2 * 128), [2, 1, 128]);
    sileroContext = new Float32Array(64);
}
