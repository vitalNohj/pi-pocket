// PROTOTYPE. MOSS-TTS-Nano 100M (OpenMOSS, Apache 2.0) on ONNX Runtime Web: 48 kHz audio in 80 ms frames, streamed.
// The loop follows the publisher's onnx_tts_runtime.py at its defaults ("fixed" sampling, streaming codec decode).
// Not ported: its text normalizer (WeTextProcessing), so numbers and symbols are read as the tokenizer splits them.
import * as ort from "onnxruntime-web/webgpu";
import { Tokenizer } from "@huggingface/tokenizers";
import { createSession, hasWebGpu, lastRow, modelBytes, serveStreamingTts } from "./onnx-loop.js";

const wasmBase = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.0-dev.20260914-8d85527a0/dist/ort-wasm-simd-threaded.asyncify";
Object.assign(ort.env.wasm, { numThreads: 1, wasmPaths: { mjs: wasmBase + ".mjs", wasm: wasmBase + ".wasm" } });
const id = "moss-tts-nano";
// The WebGPU build: 4-bit global model (its embedding lookups use GatherBlockQuantized, which the WASM engine lacks),
// and the sampler and codec that the build runs on the CPU. The WASM engine takes the publisher's float32 global model.
const WEB = "https://huggingface.co/danyalmalik/MOSS-TTS-Nano-100M-ONNX-WebGPU/resolve/main/";
const ORIGINAL = "https://huggingface.co/OpenMOSS-Team/MOSS-TTS-Nano-100M-ONNX/resolve/main/";
const GLOBAL = {
    webgpu: { base: WEB + "onnx/", prefill: "moss_tts_prefill_q4.onnx", decode: "moss_tts_decode_step_q4.onnx", data: "moss_tts_global_shared_q4.data" },
    wasm: { base: ORIGINAL, prefill: "moss_tts_prefill.onnx", decode: "moss_tts_decode_step.onnx", data: "moss_tts_global_shared.data" },
};
const SENTENCE_END = new Set(".!?。！？；;");
const CLOSING = new Set("\"'”’)]}）】》」』");
const MAX_CHUNK_TOKENS = 75;

/** The publisher's sentence split: at end punctuation (with closing quotes), then sentences merged up to the budget. */
function chunks(text, count) {
    let prepared = text.normalize("NFKC").replace(/\s+/g, " ").trim();
    if (!prepared) return [];
    const cjk = /[\u4e00-\u9fff\u3400-\u4dbf\u3040-\u30ff\uac00-\ud7af]/.test(prepared);
    if (cjk && !SENTENCE_END.has(prepared.at(-1))) prepared += "。";
    if (!cjk) {
        prepared = prepared[0].toUpperCase() + prepared.slice(1);
        if (/[\p{L}\p{N}]$/u.test(prepared)) prepared += ".";
        // The publisher's runtime pads text of fewer than 5 words with 8 spaces.
        if (prepared.split(" ").length < 5) prepared = " ".repeat(8) + prepared;
    }
    const sentences = [];
    let current = "";
    for (let i = 0; i < prepared.length; i++) {
        current += prepared[i];
        if (!SENTENCE_END.has(prepared[i])) continue;
        while (CLOSING.has(prepared[i + 1])) current += prepared[++i];
        if (current.trim()) sentences.push(current.trim());
        current = "";
    }
    if (current.trim()) sentences.push(current.trim());
    const out = [];
    for (const sentence of sentences) {
        const joined = out.length ? out.at(-1) + (cjk ? "" : " ") + sentence : "";
        if (joined && count(joined) <= MAX_CHUNK_TOKENS) out[out.length - 1] = joined;
        else out.push(sentence);
    }
    return out;
}

serveStreamingTts(id, async ({ device }, report) => {
    if (device === "webgpu" && !(await hasWebGpu())) device = "wasm";
    const get = (url) => modelBytes(id, url, report);
    const [meta, tokenizerJson] = await Promise.all([
        get(WEB + "moss.json").then((bytes) => JSON.parse(new TextDecoder().decode(bytes))),
        get(WEB + "tokenizer.json").then((bytes) => JSON.parse(new TextDecoder().decode(bytes))),
    ]);
    const tokenizer = new Tokenizer(tokenizerJson, {});
    const encode = (text) => tokenizer.encode(text, { add_special_tokens: false }).ids;
    const cpu = async (file) => createSession(ort, await get(WEB + "onnx/" + file), "wasm");
    const openGlobal = async (target) => {
        const spec = GLOBAL[target];
        const [prefill, decode, data] = await Promise.all([get(spec.base + spec.prefill), get(spec.base + spec.decode), get(spec.base + spec.data)]);
        const externalData = [{ path: spec.data, data }];
        return [await createSession(ort, prefill, target, { externalData }), await createSession(ort, decode, target, { externalData })];
    };
    let prefill, decode;
    try {
        [prefill, decode] = await openGlobal(device);
    } catch (error) {
        if (device !== "webgpu") throw error;
        console.warn("MOSS-TTS-Nano: WebGPU failed, using WASM:", error);
        device = "wasm";
        [prefill, decode] = await openGlobal(device);
    }
    const sampler = await cpu("moss_tts_local_fixed_sampled_frame_cpu.onnx");
    const codec = await cpu("moss_audio_tokenizer_decode_step_cpu.onnx");

    const { tts, templates, generation, codec: codecMeta, voices } = meta;
    const nVq = tts.n_vq;
    const codebook = tts.audio_codebook_sizes[0];
    const rate = codecMeta.sample_rate;
    const row = (first, codes = []) => [first, ...Array.from({ length: nVq }, (_, i) => codes[i] ?? tts.audio_pad_token_id)];
    const int32 = (data, dims) => new ort.Tensor("int32", Int32Array.from(data), dims);

    /** The codec's streaming decoder state, all zero (positions -1), as at the start of a chunk. */
    function codecState() {
        const state = {};
        for (const spec of codecMeta.transformer_offsets) state[spec.input_name] = int32([0], spec.shape);
        for (const spec of codecMeta.attention_caches) {
            const size = spec.cache_shape.reduce((a, b) => a * b, 1);
            state[spec.offset_input_name] = int32([0], spec.offset_shape);
            state[spec.cached_keys_input_name] = new ort.Tensor("float32", new Float32Array(size), spec.cache_shape);
            state[spec.cached_values_input_name] = new ort.Tensor("float32", new Float32Array(size), spec.cache_shape);
            state[spec.cached_positions_input_name] = int32(new Int32Array(spec.positions_shape[1]).fill(-1), spec.positions_shape);
        }
        return state;
    }

    /** Decodes frames with the streaming codec; returns mono audio (the mean of its two channels). */
    async function decodeFrames(state, frames) {
        const out = await codec.run({
            audio_codes: int32(frames.flat(), [1, frames.length, nVq]),
            audio_code_lengths: int32([frames.length], [1]),
            ...state,
        });
        for (const spec of codecMeta.transformer_offsets) state[spec.input_name] = out[spec.output_name];
        for (const spec of codecMeta.attention_caches) {
            state[spec.offset_input_name] = out[spec.offset_output_name];
            state[spec.cached_keys_input_name] = out[spec.cached_keys_output_name];
            state[spec.cached_values_input_name] = out[spec.cached_values_output_name];
            state[spec.cached_positions_input_name] = out[spec.cached_positions_output_name];
        }
        const length = Number(out.audio_lengths.data[0]);
        const [, channels, stride] = out.audio.dims;
        const mono = new Float32Array(length);
        for (let c = 0; c < channels; c++) for (let i = 0; i < length; i++) mono[i] += out.audio.data[c * stride + i] / channels;
        return mono;
    }

    async function speakChunk(text, voiceCodes, emit, stopped) {
        const rows = [
            ...[...templates.user_prompt_prefix_token_ids, tts.audio_start_token_id].map((t) => row(t)),
            ...voiceCodes.map((codes) => row(tts.audio_user_slot_token_id, codes)),
            ...[tts.audio_end_token_id, ...templates.user_prompt_after_reference_token_ids, ...encode(text),
                ...templates.assistant_prompt_prefix_token_ids, tts.audio_start_token_id].map((t) => row(t)),
        ];
        let out = await prefill.run({
            input_ids: int32(rows.flat(), [1, rows.length, nVq + 1]),
            attention_mask: int32(new Int32Array(rows.length).fill(1), [1, rows.length]),
        });
        let pastLength = rows.length;
        const seen = new Int32Array(nVq * codebook);
        const state = codecState();
        const pending = [];
        let emitted = 0;
        let firstAt = 0;
        const flush = async (force) => {
            if (!pending.length) return;
            // As the publisher's player: decode more frames per call once enough audio is ahead of playback.
            const lead = firstAt ? emitted / rate - (performance.now() - firstAt) / 1000 : 0;
            const budget = !firstAt || lead < 0.2 ? 1 : lead < 0.55 ? 2 : lead < 1.1 ? 4 : 8;
            if (!force && pending.length < budget) return;
            const audio = await decodeFrames(state, pending.splice(0, force ? pending.length : budget));
            if (!audio.length) return;
            firstAt ||= performance.now();
            emitted += audio.length;
            emit(audio);
        };
        for (let step = 0; step < generation.max_new_frames && !stopped(); step++) {
            const hidden = lastRow(out.global_hidden);
            const random = () => Math.min(0.99999994, Math.random());
            const sampled = await sampler.run({
                global_hidden: new ort.Tensor("float32", hidden, [1, hidden.length]),
                repetition_seen_mask: new ort.Tensor("int32", seen, [1, nVq, codebook]),
                assistant_random_u: new ort.Tensor("float32", Float32Array.of(random()), [1]),
                audio_random_u: new ort.Tensor("float32", Float32Array.from({ length: nVq }, random), [1, nVq]),
            });
            if (!Number(sampled.should_continue.data[0])) break;
            const frame = Array.from(sampled.frame_token_ids.data, Number);
            frame.forEach((code, channel) => { if (code >= 0 && code < codebook) seen[channel * codebook + code] = 1; });
            pending.push(frame);
            const feeds = {
                input_ids: int32(row(tts.audio_assistant_slot_token_id, frame), [1, 1, nVq + 1]),
                past_valid_lengths: int32([pastLength], [1]),
            };
            for (const name of decode.inputNames) {
                if (name.startsWith("past_key_") || name.startsWith("past_value_")) feeds[name] = out[name.replace("past_", "present_")];
            }
            out = await decode.run(feeds);
            pastLength += 1;
            await flush(false);
        }
        if (!stopped()) await flush(true);
    }

    return {
        device,
        dtype: device === "webgpu" ? "q4 (sampler and codec on CPU)" : "fp32 (sampler and codec q4 on CPU)",
        voices: Object.keys(voices),
        say: async (text, voice = "Ava", speed = 1, emit, stopped) => {
            const preset = voices[voice];
            if (!preset) throw new Error(`Unknown MOSS-TTS-Nano voice: ${voice}`);
            const pieces = chunks(text, (t) => encode(t).length);
            for (const [i, piece] of pieces.entries()) {
                if (stopped()) return;
                await speakChunk(piece, preset.codes, (audio) => emit(audio, Math.round(rate * speed)), stopped);
                if (i < pieces.length - 1) {
                    const pause = piece.split(/\s+/).length <= 4 ? 0.4 : 0.24;
                    emit(new Float32Array(Math.round(rate * pause)), Math.round(rate * speed));
                }
            }
        },
    };
});
