// PROTOTYPE. Speech-to-text in the browser through Transformers.js 3: Moonshine, Whisper (also distil and Lite-Whisper),
// wav2vec2, HuBERT, and Parakeet CTC. Only the newest request runs.
import { pipeline, env } from "@huggingface/transformers";
import { markModelUsed, transformersProgress, useTransformersCache } from "./model-store.js";
import { STT } from "./prefs.js";

env.backends.onnx.wasm.wasmPaths = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/";
let modelId;

const now = () => performance.timeOrigin + performance.now();
let asr = null;
let pending = null;
let running = false;

// Moonshine streaming reads audio in 5 ms frames (80 samples) and fails on a part frame. A few samples of silence
// at the end change nothing for the other models.
function wholeFrames(audio) {
    const extra = audio.length % 80;
    if (!extra) return audio;
    const padded = new Float32Array(audio.length + 80 - extra);
    padded.set(audio);
    return padded;
}

// Some Whisper repos (Lite-Whisper, some fine-tunes) ship a short generation_config.json, without the language, task,
// and no-timestamps tokens. Without them the prompt is only <|startoftranscript|>: Lite-Whisper writes dots, and the
// pipeline refuses a language. Take the tokens from the tokenizer.
function completeWhisperPrompt(asr, code) {
    const gen = asr.model.generation_config;
    if (!/whisper/.test(asr.model.config.model_type) || !gen || gen.lang_to_id) return;
    const [lang, transcribe, translate, noTimestamps] = asr.tokenizer.model.convert_tokens_to_ids(
        [`<|${code}|>`, "<|transcribe|>", "<|translate|>", "<|notimestamps|>"],
    );
    Object.assign(gen, {
        is_multilingual: true,
        lang_to_id: { [`<|${code}|>`]: lang },
        task_to_id: { transcribe, translate },
        no_timestamps_token_id: noTimestamps,
    });
}

// The language of a Whisper fine-tune whose generation_config.json does not name it: `language` in its STT entry, a
// Whisper language code ("de"). Without it, Transformers.js 3 takes English.
let language;

async function load({ model, device, dtype: dtypes }) {
    const t0 = now();
    language = Object.values(STT).find((entry) => entry.model === model)?.language;
    await markModelUsed(model);
    modelId = model;
    useTransformersCache(env, model);
    // A model can name its own precision for each device (a big Whisper is q4 on the GPU); else fp32 on WebGPU, q8 on WASM.
    const dtype = dtypes?.[device] ?? (device === "webgpu" ? "fp32" : "q8");
    asr = await pipeline("automatic-speech-recognition", model, {
        device,
        dtype,
        progress_callback: await transformersProgress((p) => postMessage({ ...p, type: "progress" })),
    });
    completeWhisperPrompt(asr, language ?? "en");
    // Warm up, so the first real turn does not pay for shader or kernel setup.
    await asr(new Float32Array(16000), language ? { language } : {});
    postMessage({ type: "ready", ms: Math.round(now() - t0), model, device, dtype: typeof dtype === "string" ? dtype : Object.values(dtype).join("/") });
}

async function next() {
    if (running || !pending) return;
    running = true;
    const { id, audio } = pending;
    pending = null;
    const t0 = now();
    try {
        void markModelUsed(modelId);
        const out = await asr(wholeFrames(audio), { max_new_tokens: 128, ...(language && { language }) });
        postMessage({ type: "text", id, text: out.text.trim(), ms: Math.round(now() - t0), at: now() });
    } catch (error) {
        postMessage({ type: "error", id, message: String(error?.stack ?? error) });
    }
    running = false;
    next();
}

onmessage = async (event) => {
    const msg = event.data;
    if (msg.type === "load") {
        try {
            await load(msg);
        } catch (error) {
            postMessage({ type: "error", message: String(error?.stack ?? error) });
        }
    } else if (msg.type === "transcribe") {
        pending = { id: msg.id, audio: msg.audio };
        next();
    }
};
