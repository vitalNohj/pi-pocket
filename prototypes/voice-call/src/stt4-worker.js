// PROTOTYPE. Speech-to-text models that need Transformers.js 4 (see build.mjs): Cohere Transcribe, Granite Speech,
// and Voxtral. Same messages as stt-worker.js. Only the newest request runs.
import {
    AutoConfig,
    AutoProcessor,
    GraniteSpeechForConditionalGeneration,
    VoxtralForConditionalGeneration,
    VoxtralRealtimeForConditionalGeneration,
    env,
    pipeline,
} from "@huggingface/transformers";
import { markModelUsed, transformersProgress, useTransformersCache } from "./model-store.js";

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
    // Cohere Transcribe, Parakeet CTC, and the other models of the speech-recognition pipeline.
    async pipeline(model, options) {
        const asr = await pipeline("automatic-speech-recognition", model, options);
        return async (audio, maxTokens) => (await asr(audio, { max_new_tokens: maxTokens })).text.trim();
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
    transcribe = await (loaders[model_type] ?? loaders.pipeline)(model, { device, dtype, progress_callback });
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
