// PROTOTYPE. Speech-to-text models that need Transformers.js 4 (see build.mjs): Cohere Transcribe, Granite Speech,
// Voxtral, and the VibeVoice-ASR BitNet port. Same messages as stt-worker.js. Only the newest request runs.
import {
    AutoConfig,
    AutoProcessor,
    AutoTokenizer,
    GraniteSpeechForConditionalGeneration,
    Tensor,
    UltravoxModel,
    VoxtralForConditionalGeneration,
    VoxtralRealtimeForConditionalGeneration,
    env,
    pipeline,
} from "@huggingface/transformers";
import { markModelUsed, transformersProgress, useTransformersCache } from "./model-store.js";
import { STT } from "./prefs.js";

const wasmBase = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.0-dev.20260914-8d85527a0/dist/ort-wasm-simd-threaded.asyncify";
env.backends.onnx.wasm.wasmPaths = { mjs: wasmBase + ".mjs", wasm: wasmBase + ".wasm" };

const now = () => performance.timeOrigin + performance.now();
let modelId;
/** @type {(audio: Float32Array, maxTokens: number) => Promise<string>} */
let transcribe = null;
let pending = null;
let running = false;

// Decode only the new tokens, not the prompt.
const decode = (processor, ids, promptIds) =>
    processor.batch_decode(ids.slice(null, [promptIds.dims.at(-1), null]), { skip_special_tokens: true })[0].trim();

/** A 16 kHz turn as VibeVoice wants it: 24 kHz (linear), RMS at -25 dBFS, padded to whole 3200-sample frames. */
function vibeVoiceAudio(turn) {
    const length = Math.floor((turn.length * 3) / 2);
    const out = new Float32Array(Math.ceil(length / 3200) * 3200);
    let sum = 0;
    for (let i = 0; i < length; i++) {
        const x = (i * 2) / 3;
        const j = Math.floor(x);
        out[i] = turn[j] * (1 - (x - j)) + (turn[j + 1] ?? 0) * (x - j);
        sum += out[i] * out[i];
    }
    const rms = Math.sqrt(sum / Math.max(length, 1));
    if (rms >= 1e-6) {
        const scale = 10 ** (-25 / 20) / (rms + 1e-6);
        for (let i = 0; i < length; i++) out[i] *= scale;
    }
    return out;
}

/** VibeVoice writes "assistant" and then a JSON list of segments with "Content"; join the contents. */
function vibeVoiceText(reply) {
    const body = reply.replace(/^\s*assistant\s*/, "").trim();
    try {
        const segments = JSON.parse(body);
        if (Array.isArray(segments)) return segments.map((s) => s.Content ?? s.content ?? s.text ?? "").join(" ").trim();
    } catch {
        // Not JSON (for example cut by the token limit): take the "Content" values that are complete.
    }
    const parts = [...body.matchAll(/"Content"\s*:\s*"((?:[^"\\]|\\.)*)"/g)].map((m) => JSON.parse(`"${m[1]}"`));
    return parts.length ? parts.join(" ").trim() : body;
}

// One loader for each kind of model, by `model_type` in the model's config.json.
const loaders = {
    // An audio encoder in front of a language model. The prompt is the one on the model card.
    async granite_speech(model, options) {
        const processor = await AutoProcessor.from_pretrained(model, options);
        const llm = await GraniteSpeechForConditionalGeneration.from_pretrained(model, options);
        const prompt = processor.apply_chat_template(
            [{ role: "user", content: "<|audio|>can you transcribe the speech into a written format?" }],
            { add_generation_prompt: true, tokenize: false },
        );
        return async (audio, maxTokens) => {
            const inputs = await processor(prompt, audio);
            return decode(processor, await llm.generate({ ...inputs, max_new_tokens: maxTokens }), inputs.input_ids);
        };
    },
    async voxtral(model, options) {
        const processor = await AutoProcessor.from_pretrained(model, options);
        const llm = await VoxtralForConditionalGeneration.from_pretrained(model, options);
        const prompt = processor.apply_chat_template(
            [{ role: "user", content: [{ type: "audio" }, { type: "text", text: "lang:en [TRANSCRIBE]" }] }],
            { tokenize: false },
        );
        return async (audio, maxTokens) => {
            const inputs = await processor(prompt, audio);
            return decode(processor, await llm.generate({ ...inputs, max_new_tokens: maxTokens }), inputs.input_ids);
        };
    },
    // A streaming model. A turn is complete audio, so feed it as one stream, with silence after it so that the model
    // hears the last words (its delay is a few tokens). The model stops when the stream ends.
    async voxtral_realtime(model, options) {
        const processor = await AutoProcessor.from_pretrained(model, options);
        const llm = await VoxtralRealtimeForConditionalGeneration.from_pretrained(model, options);
        const { hop_length, n_fft } = processor.feature_extractor.config;
        return async (turn, maxTokens) => {
            const pad = processor.num_right_pad_tokens * processor.raw_audio_length_per_tok;
            const audio = new Float32Array(Math.max(turn.length + pad, processor.num_samples_first_audio_chunk));
            audio.set(turn);
            const first = await processor(audio.subarray(0, processor.num_samples_first_audio_chunk), { is_streaming: true, is_first_audio_chunk: true });
            async function* features() {
                yield first.input_features;
                let frame = processor.num_mel_frames_first_audio_chunk;
                let start = frame * hop_length - Math.floor(n_fft / 2);
                while (start + processor.num_samples_per_audio_chunk <= audio.length) {
                    const chunk = audio.subarray(start, start + processor.num_samples_per_audio_chunk);
                    yield (await processor(chunk, { is_streaming: true, is_first_audio_chunk: false })).input_features;
                    frame += processor.audio_length_per_tok;
                    start = frame * hop_length - Math.floor(n_fft / 2);
                }
            }
            const ids = await llm.generate({ input_ids: first.input_ids, input_features: features(), max_new_tokens: maxTokens });
            return decode(processor, ids, first.input_ids);
        };
    },
    // VibeVoice-ASR (7B, BitNet port) in the Ultravox layout. The prompt and the audio handling follow the port's own
    // worker (huggingface.co/spaces/multimodalart/vibevoice-asr-bitnet-web): 24 kHz audio, RMS-normalized, padded to
    // whole 3200-sample frames, one speech token for each frame. It writes a JSON list of segments.
    async vibevoice(model, options) {
        const tokenizer = await AutoTokenizer.from_pretrained(model, options);
        const llm = await UltravoxModel.from_pretrained(model, options);
        const [IM_START, IM_END, SPEECH_START, SPEECH_END, SPEECH_PAD] = [151644n, 151645n, 151646n, 151647n, 151648n];
        const text = (t) => tokenizer.encode(t, { add_special_tokens: false }).map(BigInt);
        const system = "You are a helpful assistant that transcribes audio input into text output in JSON format.";
        return async (turn, maxTokens) => {
            const audio = vibeVoiceAudio(turn);
            const frames = audio.length / 3200;
            const seconds = (turn.length / 16000).toFixed(2);
            const ids = BigInt64Array.from([
                IM_START, ...text(`system\n${system}`), IM_END, ...text("\n"),
                IM_START, ...text("user\n"), SPEECH_START, ...Array(frames).fill(SPEECH_PAD), SPEECH_END,
                ...text(`\nThis is a ${seconds} seconds audio, please transcribe it.`), IM_END, ...text("\n"),
            ]);
            const input_ids = new Tensor("int64", ids, [1, ids.length]);
            const attention_mask = new Tensor("int64", ids.slice().fill(1n), [1, ids.length]);
            const out = await llm.generate({
                input_ids, attention_mask, audio_values: new Tensor("float32", audio, [1, audio.length]),
                max_new_tokens: maxTokens * 2, do_sample: false,
            });
            const reply = tokenizer.decode(out.slice(null, [ids.length, null]).tolist()[0], { skip_special_tokens: true });
            return vibeVoiceText(reply);
        };
    },
    // Cohere Transcribe, Parakeet CTC, and the other models of the speech-recognition pipeline.
    async pipeline(model, options) {
        const asr = await pipeline("automatic-speech-recognition", model, options);
        // A Whisper fine-tune can name its language in its STT entry (see prefs.js).
        const language = Object.values(STT).find((entry) => entry.model === model)?.language;
        return async (audio, maxTokens) => (await asr(audio, { max_new_tokens: maxTokens, ...(language && { language }) })).text.trim();
    },
};

async function load({ model, device, dtype: dtypes }) {
    const t0 = now();
    await markModelUsed(model);
    modelId = model;
    useTransformersCache(env, model);
    const dtype = dtypes?.[device] ?? (device === "webgpu" ? "fp32" : "q8");
    const progress_callback = await transformersProgress((p) => postMessage({ ...p, type: "progress" }));
    const { model_type } = await AutoConfig.from_pretrained(model, { progress_callback });
    // VibeVoice's config says only "ultravox", so it is picked by name.
    const kind = /vibevoice/i.test(model) ? "vibevoice" : model_type;
    transcribe = await (loaders[kind] ?? loaders.pipeline)(model, { device, dtype, progress_callback });
    // Warm up, so the first real turn does not pay for shader or kernel setup. A few tokens are enough.
    await transcribe(new Float32Array(16000), 4);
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
        const text = await transcribe(audio, 256);
        postMessage({ type: "text", id, text, ms: Math.round(now() - t0), at: now() });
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
