// PROTOTYPE. OuteTTS 0.2 500M (Qwen2.5 0.5B that writes WavTokenizer codes) in Transformers.js 3.
// The outetts package's own loader reports no download progress, so this worker puts its parts together.
import { AutoModelForCausalLM, AutoTokenizer, env, PreTrainedModel } from "@huggingface/transformers";
import { HFModelConfig, InterfaceHF } from "outetts/outetts.js/version/v1/interface.js";
import { PromptProcessor } from "outetts/outetts.js/version/v1/prompt_processor.js";
import { AudioCodec } from "outetts/outetts.js/version/v1/audio_codec.js";
import { HFModel } from "outetts/outetts.js/version/v1/model.js";
import { transformersProgress, useTransformersCache } from "./model-store.js";
import { serveTts } from "./tts-queue.js";

env.backends.onnx.wasm.wasmPaths = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/";
env.backends.onnx.wasm.numThreads = 1;
const id = "outetts";
const repo = "onnx-community/OuteTTS-0.2-500M";
const codecRepo = "onnx-community/WavTokenizer-large-speech-75token_decode";
const LANGUAGES = ["en", "ja", "ko", "zh"];
// q8 makes near-silent audio on WASM (wrong audio codes); q4 keeps the codes right.
const DTYPES = { webgpu: "fp16", wasm: "q4" };
import { gpuHasF16, noteFallback } from "./gpu.js";
useTransformersCache(env, id, [repo, codecRepo]);

serveTts(id, async ({ device }, report) => {
    const progress_callback = await transformersProgress(report);
    // fp16 needs shader-f16; without it the GPU takes q4 (q8 makes near-silent audio, see above).
    if (device === "webgpu" && !(await gpuHasF16())) DTYPES.webgpu = "q4";
    const tokenizer = await AutoTokenizer.from_pretrained(repo, { progress_callback });
    const open = () => AutoModelForCausalLM.from_pretrained(repo, { device, dtype: DTYPES[device], progress_callback });
    let model;
    try {
        model = await open();
    } catch (error) {
        if (device !== "webgpu") throw error;
        noteFallback(report, "OuteTTS", error);
        device = "wasm";
        model = await open();
    }
    // WavTokenizer does not run on WebGPU (onnxruntime issue 22994). fp32 on the CPU keeps the codec's quality.
    const codec = await PreTrainedModel.from_pretrained(codecRepo, { dtype: "fp32", progress_callback });
    const tts = new InterfaceHF({
        config: new HFModelConfig({ model_path: repo, language: "en", languages: LANGUAGES, device, dtype: DTYPES[device] }),
        audio_codec: new AudioCodec(codec),
        prompt_processor: new PromptProcessor(tokenizer, LANGUAGES),
        model: new HFModel(model),
    });
    return {
        device,
        dtype: DTYPES[device],
        voices: ["female_1", "female_2", "male_1", "male_2", "male_3", "male_4"],
        say: async (text, voice = "female_1", speed = 1) => {
            const speaker = tts.load_default_speaker(voice);
            const out = await tts.generate({ text, speaker, temperature: 0.1, repetition_penalty: 1.1, max_length: 4096 });
            if (!out.audio) throw new Error("OuteTTS made no audio codes for this text.");
            return { audio: new Float32Array(out.audio.data), rate: Math.round(out.sr * speed) };
        },
    };
});
