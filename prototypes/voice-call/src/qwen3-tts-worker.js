// PROTOTYPE. Qwen3-TTS 12 Hz CustomVoice (Alibaba Qwen, Apache 2.0) on ONNX Runtime Web: 9 built-in voices, 24 kHz.
// build.mjs builds this file twice: QWEN_SIZE is "1.7B" or "0.6B". The prompt and the loop follow the reference
// qwen_tts package (generate_custom_voice at its defaults, non-streaming text input) and the ONNX build's README.
import * as ort from "onnxruntime-web/webgpu";
import { Tokenizer } from "@huggingface/tokenizers";
import { createSession, disposeGpu, hasWebGpu, lastRow, modelBytes, onnxInitializers, Q4Table, sampleLogits } from "./onnx-loop.js";
import { serveTts } from "./tts-queue.js";

const wasmBase = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.0-dev.20260914-8d85527a0/dist/ort-wasm-simd-threaded.asyncify";
Object.assign(ort.env.wasm, { numThreads: 1, wasmPaths: { mjs: wasmBase + ".mjs", wasm: wasmBase + ".wasm" } });
const id = `qwen3-tts-${QWEN_SIZE.toLowerCase()}`;
const BASE = `https://huggingface.co/danyalmalik/Qwen3-TTS-12Hz-${QWEN_SIZE}-CustomVoice-ONNX-WebGPU/resolve/main/`;
const CODEC = "https://huggingface.co/danyalmalik/Qwen3-TTS-Tokenizer-12Hz-ONNX-WebGPU/resolve/main/tok_decoder_q4.onnx";
const VOICES = ["ryan", "aiden", "vivian", "serena", "uncle_fu", "dylan", "eric", "ono_anna", "sohee"];
const CODE_GROUPS = 16;
const CODEBOOK = 2048;
// 8192 new frames is the reference limit; 1500 frames (2 minutes) is enough for one phrase.
const MAX_FRAMES = 1500;

/** The tensors of a genai-built decoder, from cached bytes and its external data file. */
async function openDecoder(get, folder, device, layers) {
    const [graph, data] = await Promise.all([get(`${BASE}${folder}/model.onnx`), get(`${BASE}${folder}/model.onnx.data`)]);
    // On WebGPU the cache stays on the GPU between steps; only the logits and the hidden state come back.
    const gpuOutputs = Array.from({ length: layers }, (_, i) => [`present.${i}.key`, `present.${i}.value`]).flat();
    return createSession(ort, graph, device, { externalData: [{ path: "model.onnx.data", data }], gpuOutputs });
}

/** One run of a genai decoder with its cache: `past` is the previous run's outputs (or null for an empty cache). */
async function step(session, embeds, width, past, layers) {
    const length = embeds.length / width;
    const total = (past ? past["present.0.key"].dims[2] : 0) + length;
    const feeds = {
        inputs_embeds: new ort.Tensor("float32", embeds, [1, length, width]),
        attention_mask: new ort.Tensor("int64", new BigInt64Array(total).fill(1n), [1, total]),
    };
    for (let i = 0; i < layers; i++) {
        for (const kind of ["key", "value"]) {
            feeds[`past_key_values.${i}.${kind}`] = past?.[`present.${i}.${kind}`]
                ?? new ort.Tensor("float32", new Float32Array(0), [1, session.kvHeads, 0, session.headSize]);
        }
    }
    const out = await session.run(feeds);
    if (past) disposeGpu(Object.values(past));
    return out;
}

serveTts(id, async ({ device }, report) => {
    // The talker's GroupQueryAttention nodes take Q/K norm weights, which ONNX Runtime runs only on WebGPU (and CUDA).
    if (device !== "webgpu" || !(await hasWebGpu())) {
        throw new Error("Qwen3-TTS needs WebGPU: its talker does not run on the WASM engine. Choose WebGPU on a computer with a GPU.");
    }
    const get = (url) => modelBytes(id, url, report);
    const json = async (url) => JSON.parse(new TextDecoder().decode(await get(url)));
    const [config, tokenizerJson, textBytes, codecBytes] = await Promise.all([
        json(BASE + "config.json"), json(BASE + "tokenizer.json"), get(BASE + "text_embed_q4.onnx"), get(BASE + "codec_embed_q4.onnx"),
    ]);
    const talkerConfig = config.talker_config;
    const width = talkerConfig.hidden_size;
    const cpWidth = talkerConfig.code_predictor_config.hidden_size;
    const talkerLayers = talkerConfig.num_hidden_layers;
    const cpLayers = talkerConfig.code_predictor_config.num_hidden_layers;
    const tokenizer = new Tokenizer(tokenizerJson, {});
    // The embedding lookups are 4-bit GatherBlockQuantized graphs; read their tables here (see Q4Table).
    const textTensors = onnxInitializers(textBytes);
    const textTable = new Q4Table(textTensors.get("embeds_table_Q4"), textTensors.get("embeds_table_scales"));
    const codecTensors = onnxInitializers(codecBytes);
    const codecTable = new Q4Table(codecTensors.get("embeds_table_Q4"), codecTensors.get("embeds_table_scales"));
    // 1.7B: the code predictor is narrower than the talker and has its own projected table. 0.6B: one width, one table.
    const cpTable = codecTensors.has("cp_embeds_table_Q4")
        ? new Q4Table(codecTensors.get("cp_embeds_table_Q4"), codecTensors.get("cp_embeds_table_scales"))
        : codecTable;

    const open = async (target) => {
        const sessions = {
            talker: await openDecoder(get, "talker", target, talkerLayers),
            // The README: the code predictor is an 8-bit CPU build (its float16 build overflows).
            predictor: await openDecoder(get, "code_predictor", "wasm", cpLayers),
            project: width === cpWidth ? null : await createSession(ort, await get(BASE + "cp_project_q4.onnx"), "wasm"),
            codec: await createSession(ort, await get(CODEC), target),
        };
        sessions.talker.kvHeads = talkerConfig.num_key_value_heads;
        sessions.talker.headSize = talkerConfig.head_dim;
        sessions.predictor.kvHeads = talkerConfig.code_predictor_config.num_key_value_heads;
        sessions.predictor.headSize = talkerConfig.code_predictor_config.head_dim ?? talkerConfig.head_dim;
        return sessions;
    };
    const { talker, predictor, project, codec } = await open(device);

    const text = (ids) => textTable.rowsOf(ids);
    const codecRow = (row) => codecTable.rowsOf([row]);
    const ttsBos = text([config.tts_bos_token_id]);
    const ttsEos = text([config.tts_eos_token_id]);
    const ttsPad = text([config.tts_pad_token_id]);
    const add = (a, b) => a.map((x, i) => x + b[i]);
    const concat = (rows) => {
        const out = new Float32Array(rows.reduce((n, r) => n + r.length, 0));
        let at = 0;
        for (const r of rows) {
            out.set(r, at);
            at += r.length;
        }
        return out;
    };

    /** The talker's prompt: role, codec prefix (language, speaker), all text over codec pad, then codec bos. */
    function prompt(phrase, voice) {
        const ids = tokenizer.encode(`<|im_start|>assistant\n${phrase}<|im_end|>\n<|im_start|>assistant\n`, { add_special_tokens: false }).ids;
        const role = ids.slice(0, 3);
        const words = ids.slice(3, -5);
        const codecPrefix = [
            talkerConfig.codec_think_id, talkerConfig.codec_think_bos_id, talkerConfig.codec_language_id.english,
            talkerConfig.codec_think_eos_id, talkerConfig.spk_id[voice], talkerConfig.codec_pad_id,
        ];
        const rows = [text(role)];
        codecPrefix.forEach((code, i) => rows.push(add(codecRow(code), i < codecPrefix.length - 1 ? ttsPad : ttsBos)));
        const pad = codecRow(talkerConfig.codec_pad_id);
        for (const word of words) rows.push(add(text([word]), pad));
        rows.push(add(ttsEos, pad));
        rows.push(add(ttsPad, codecRow(talkerConfig.codec_bos_id)));
        return concat(rows);
    }

    /** Codes 1-15 of one frame from the code predictor, with a fresh cache. */
    async function restOfFrame(hidden, code0) {
        let first = hidden;
        if (project) {
            const out = await project.run({ hidden: new ort.Tensor("float32", hidden, [1, 1, width]) });
            first = out.cp_hidden.data;
        }
        let input = concat([first, cpTable.rowsOf([code0])]);
        let out = null;
        const codes = [];
        for (let j = 1; j < CODE_GROUPS; j++) {
            out = await step(predictor, input, cpWidth, out, cpLayers);
            // The 15 heads are stacked in the last axis: head j - 1 predicts code j.
            const logits = lastRow(out.logits).subarray((j - 1) * CODEBOOK, j * CODEBOOK);
            const code = sampleLogits(logits, { temperature: 0.9, topK: 50 });
            codes.push(code);
            input = cpTable.rowsOf([3072 + (j - 1) * CODEBOOK + code]);
        }
        return codes;
    }

    return {
        device,
        dtype: "q4 talker (code predictor q8 on CPU)",
        voices: VOICES,
        say: async (phrase, voice = "ryan", speed = 1) => {
            if (!VOICES.includes(voice)) throw new Error(`Unknown Qwen3-TTS voice: ${voice}`);
            let out = await step(talker, prompt(phrase, voice), width, null, talkerLayers);
            const frames = [];
            const seen = new Set();
            // Codec ids 2048-3071 are control codes; only the stop code may follow, and not in the first 2 frames.
            const control = Array.from({ length: 1024 }, (_, i) => 2048 + i).filter((code) => code !== talkerConfig.codec_eos_token_id);
            const noStop = [...control, talkerConfig.codec_eos_token_id];
            for (let f = 0; f < MAX_FRAMES; f++) {
                const code0 = sampleLogits(lastRow(out.logits), {
                    temperature: 0.9, topK: 50, penalty: 1.05, seen, banned: f < 2 ? noStop : control,
                });
                if (code0 === talkerConfig.codec_eos_token_id) break;
                seen.add(code0);
                const hidden = lastRow(out.hidden_states);
                const frame = [code0, ...await restOfFrame(hidden, code0)];
                frames.push(frame);
                // The next input: the 16 codes' embeddings at the talker's width, plus the text pad.
                const next = Float32Array.from(ttsPad);
                codecTable.addRow(code0, next);
                frame.slice(1).forEach((code, j) => codecTable.addRow(3072 + j * CODEBOOK + code, next));
                out = await step(talker, next, width, out, talkerLayers);
            }
            disposeGpu(Object.values(out));
            if (!frames.length) throw new Error("Qwen3-TTS made no speech for this text.");
            const codes = new BigInt64Array(CODE_GROUPS * frames.length);
            frames.forEach((frame, t) => frame.forEach((code, q) => { codes[q * frames.length + t] = BigInt(code); }));
            const { audio } = await codec.run({ codes: new ort.Tensor("int64", codes, [1, CODE_GROUPS, frames.length]) });
            const samples = audio.location === "gpu-buffer" ? await audio.getData(true) : audio.data;
            return { audio: Float32Array.from(samples), rate: Math.round(24_000 * speed) };
        },
    };
});
