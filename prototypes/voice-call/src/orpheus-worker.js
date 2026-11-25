// PROTOTYPE. Orpheus 3B 0.1 (Canopy Labs, Llama 3.2 3B that writes SNAC codes) in Transformers.js 4.
// The prompt and the code layout follow the reference orpheus_tts package.
import { AutoModelForCausalLM, AutoTokenizer, env, SnacDecoderModel, Tensor } from "@huggingface/transformers";
import { transformersProgress, useTransformersCache } from "./model-store.js";
import { serveTts } from "./tts-queue.js";

const wasmBase = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.0-dev.20260914-8d85527a0/dist/ort-wasm-simd-threaded.asyncify";
Object.assign(env.backends.onnx.wasm, { numThreads: 1, wasmPaths: { mjs: wasmBase + ".mjs", wasm: wasmBase + ".wasm" } });
const id = "orpheus";
const repo = "onnx-community/orpheus-3b-0.1-ft-ONNX";
const snacRepo = "onnx-community/snac_24khz-ONNX";
// WebGPU only. The q4 build uses GatherBlockQuantized, which ONNX Runtime Web's WASM build does not have,
// and the q8 (4.4 GB) and fp16 (6.6 GB) builds do not fit in WASM's 4 GB memory.
const DTYPES = { webgpu: "q4f16" };
const VOICES = ["tara", "leah", "jess", "leo", "dan", "mia", "zac", "zoe"];
// Special tokens: start of human, end of text, end of human, start of AI, start of speech; end of speech; first code.
const START_HUMAN = 128259n;
const PROMPT_END = [128009n, 128260n, 128261n, 128257n];
const END_SPEECH = 128258;
const FIRST_CODE = 128266n;
const CODEBOOK = 4096;
useTransformersCache(env, id, [repo, snacRepo]);

/** SNAC's three code layers from Orpheus's frames of 7 codes (1 coarse, 2 middle, 4 fine). */
function snacCodes(tokens) {
    const codes = [];
    for (const token of tokens) if (token >= FIRST_CODE) codes.push(Number(token - FIRST_CODE));
    const frames = Math.floor(codes.length / 7);
    const layers = [[], [], []];
    const order = [0, 1, 2, 2, 1, 2, 2];
    for (let f = 0; f < frames; f++) {
        const frame = codes.slice(7 * f, 7 * f + 7).map((code, i) => code - i * CODEBOOK);
        // A code out of its codebook's range means a broken frame: stop there, as the reference decoder does.
        if (frame.some((code) => code < 0 || code >= CODEBOOK)) break;
        frame.forEach((code, i) => layers[order[i]].push(BigInt(code)));
    }
    return layers;
}

serveTts(id, async ({ device }, report) => {
    if (device !== "webgpu") throw new Error("Orpheus 3B needs WebGPU. This browser or device has no WebGPU.");
    const progress_callback = await transformersProgress(report);
    const tokenizer = await AutoTokenizer.from_pretrained(repo, { progress_callback });
    const model = await AutoModelForCausalLM.from_pretrained(repo, { device, dtype: DTYPES[device], progress_callback });
    const snac = await SnacDecoderModel.from_pretrained(snacRepo, { device, dtype: "fp32", progress_callback });
    return {
        device,
        dtype: DTYPES[device],
        voices: VOICES,
        say: async (text, voice = "tara", speed = 1) => {
            if (!VOICES.includes(voice)) throw new Error(`Unknown Orpheus voice: ${voice}`);
            const { input_ids } = tokenizer(`${voice}: ${text}`);
            const ids = [START_HUMAN, ...input_ids.data, ...PROMPT_END];
            const prompt = new Tensor("int64", BigInt64Array.from(ids), [1, ids.length]);
            const output = await model.generate({
                input_ids: prompt,
                attention_mask: new Tensor("int64", new BigInt64Array(ids.length).fill(1n), [1, ids.length]),
                // 7 codes per 85 ms frame: 2000 tokens is about 24 s of speech.
                max_new_tokens: 2000,
                do_sample: true,
                temperature: 0.6,
                top_p: 0.8,
                repetition_penalty: 1.1,
                eos_token_id: END_SPEECH,
            });
            const layers = snacCodes(output.data.slice(ids.length));
            if (!layers[0].length) throw new Error("Orpheus made no speech codes for this text.");
            const feeds = Object.fromEntries(layers.map((layer, i) => [`audio_codes.${i}`, new Tensor("int64", BigInt64Array.from(layer), [1, layer.length])]));
            const { audio_values } = await snac(feeds);
            return { audio: new Float32Array(audio_values.data), rate: Math.round(24_000 * speed) };
        },
    };
});
