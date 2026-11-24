// PROTOTYPE. Both Kitten models use the same worker code; build.mjs selects the model.
import { KittenTTS } from "kitten-tts-js";
import { TTS_REPOS, watchDownload } from "./model-store.js";
import { setKittenDevice } from "./kitten-ort.js";
import { serveTts } from "./tts-queue.js";

const id = `kitten-${KITTEN_SIZE}`;
const model = TTS_REPOS[id];
serveTts(id, async ({ device }, report) => {
    setKittenDevice(device);
    const fetchOriginal = globalThis.fetch;
    // Kitten uses its own Cache API store. Meter only its network reads, not its cached reads.
    const prefix = `https://huggingface.co/${model}/resolve/main/`;
    globalThis.fetch = async (url, init) => {
        const response = await fetchOriginal(url, init);
        return String(url).startsWith(prefix) ? watchDownload(response, String(url).slice(prefix.length), report) : response;
    };
    let tts;
    try {
        tts = await KittenTTS.from_pretrained(model);
    } finally {
        globalThis.fetch = fetchOriginal;
    }
    return {
        dtype: "ONNX",
        voices: tts.list_voices(),
        say: async (text, voice = "Bella", speed = 1) => ({ audio: (await tts.generate(text, { voice, speed })).data, rate: tts.sampleRate }),
    };
});
