// Voice Call's voice, in a worker: Kokoro 82M or Kitten TTS nano turns text into sound at 24 kHz, on this device.
// The text-to-phoneme steps follow kokoro-js 1.2.1 and kitten-tts-js 0.1.2 (both Apache-2.0; see NOTICE).
import { loadPack, loadPhonemizer, loadRuntime } from "./runtime.js";

const RATE = 24000;
/** Punctuation that the engines keep as it is, between the parts that eSpeak turns into phonemes. */
const PUNCTUATION = ';:,.!?¡¿—…"«»“”(){}[]';
const PUNCTUATION_RUN = new RegExp(
    `(\\s*[${PUNCTUATION.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}]+\\s*)+`,
    "g",
);

let engine;
let phonemize;
let ort;
/** Kokoro: the model and tokenizer from Transformers.js, and each voice's styles. */
let kokoro;
/** Kitten: the ONNX session, its voices from `voices.npz`, and each voice's speed. */
let kitten;

const tell = (message, transfer) => postMessage(message, transfer ?? []);

/** Text and punctuation, in order: `{ punct, text }`. */
function splitPunctuation(text) {
    const parts = [];
    let at = 0;

    for (const match of text.matchAll(PUNCTUATION_RUN)) {
        if (at < match.index) {
            parts.push({ punct: false, text: text.slice(at, match.index) });
        }

        parts.push({ punct: true, text: match[0] });
        at = match.index + match[0].length;
    }

    if (at < text.length) {
        parts.push({ punct: false, text: text.slice(at) });
    }

    return parts;
}

/** Phonemes for `text` in eSpeak's `language`, with the punctuation kept. */
async function phonemes(text, language) {
    const parts = await Promise.all(
        splitPunctuation(text).map(async (part) =>
            part.punct ? part.text : (await phonemize(part.text, language)).join(" "),
        ),
    );

    return parts.join("");
}

// ─── Kokoro ─────────────────────────────────────────────────────────────────────

/** Kokoro's own clean-up of text before eSpeak: quotes, titles, and numbers that read well. */
function kokoroText(text) {
    return text
        .replace(/[‘’]/g, "'")
        .replace(/[“”«»]/g, '"')
        .replace(/[^\S \n]/g, " ")
        .replace(/ {2,}/g, " ")
        .replace(/\bD[Rr]\.(?= [A-Z])/g, "Doctor")
        .replace(/\b(?:Mr\.|MR\.(?= [A-Z]))/g, "Mister")
        .replace(/\b(?:Ms\.|MS\.(?= [A-Z]))/g, "Miss")
        .replace(/\b(?:Mrs\.|MRS\.(?= [A-Z]))/g, "Mrs")
        .replace(/\betc\.(?! [A-Z])/gi, "etc")
        .replace(/\b(y)eah?\b/gi, "$1e'a")
        .replace(/(?<=\d),(?=\d)/g, "")
        .replace(/(?<=\d)-(?=\d)/g, " to ")
        .trim();
}

/** Kokoro's phonemes: eSpeak's, with its fixes. Voices `a…` are American English, `b…` British. */
async function kokoroPhonemes(text, voice) {
    const american = voice.startsWith("a");
    let out = (await phonemes(kokoroText(text), american ? "en-us" : "en"))
        .replace(/kəkˈoːɹoʊ/g, "kˈoʊkəɹoʊ")
        .replace(/kəkˈɔːɹəʊ/g, "kˈəʊkəɹəʊ")
        .replace(/ʲ/g, "j")
        .replace(/r/g, "ɹ")
        .replace(/x/g, "k")
        .replace(/ɬ/g, "l")
        .replace(/(?<=[a-zɹː])(?=hˈʌndɹɪd)/g, " ")
        .replace(/ z(?=[;:,.!?¡¿—…"«»“” ]|$)/g, "z");

    if (american) {
        out = out.replace(/(?<=nˈaɪn)ti(?!ː)/g, "di");
    }

    return out.trim();
}

async function kokoroSay(text, voice, speed) {
    const { model, tokenizer, voices, Tensor } = kokoro;
    const styles = voices.get(voice);

    if (styles === undefined) {
        throw new Error(`Kokoro has no voice "${voice}" here.`);
    }

    const phonemes = await kokoroPhonemes(text, voice);
    const max = 512; // The pinned Kokoro tokenizer's model limit, including its boundary tokens.
    const full = tokenizer(phonemes, { truncation: false }).input_ids;
    const complete = full.dims.at(-1) <= max;
    const input_ids = complete
        ? full
        : tokenizer(phonemes, { truncation: true, max_length: max }).input_ids;
    const offset = 256 * Math.min(Math.max(input_ids.dims.at(-1) - 2, 0), 509);
    const { waveform } = await model({
        input_ids,
        style: new Tensor("float32", styles.slice(offset, offset + 256), [1, 256]),
        speed: new Tensor("float32", [speed], [1]),
    });

    return { audio: waveform.data, complete };
}

// ─── Kitten ─────────────────────────────────────────────────────────────────────

/** Kitten's symbols, as KittenTTS has them: a phoneme's id is its place (the last place, for one that repeats). */
const KITTEN_SYMBOLS = [
    "$",
    ...';:,.!?¡¿—…"«»"" ',
    ..."ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz",
    ..."ɑɐɒæɓʙβɔɕçɗɖðʤəɘɚɛɜɝɞɟʄɡɠɢʛɦɧħɥʜɨɪʝɭɬɫɮʟɱɯɰŋɳɲɴøɵɸθœɶʘɹɺɾɻʀʁɽʂʃʈʧʉʊʋⱱʌɣɤʍχʎʏʑʐʒʔʡʕʢǀǁǂǃˈˌːˑʼʴʰʱʲʷˠˤ˞↓↑→↗↘'̩'ᵻ",
];
const KITTEN_IDS = new Map(KITTEN_SYMBOLS.map((symbol, id) => [symbol, id]));

/** The `.npy` arrays in a `.npz` file (a zip whose files are stored, not compressed), by name. */
function readNpz(buffer) {
    const view = new DataView(buffer);
    let end = buffer.byteLength - 22;

    while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) {
        end--;
    }

    if (end < 0) {
        throw new Error("voices.npz is not a zip file");
    }

    const arrays = new Map();
    let at = view.getUint32(end + 16, true);

    for (let n = view.getUint16(end + 10, true); n > 0; n--) {
        if (view.getUint32(at, true) !== 0x02014b50) {
            throw new Error("voices.npz has a bad entry");
        }

        const method = view.getUint16(at + 10, true);
        const size = view.getUint32(at + 20, true);
        const nameLength = view.getUint16(at + 28, true);
        const local = view.getUint32(at + 42, true);
        const name = new TextDecoder().decode(new Uint8Array(buffer, at + 46, nameLength));

        at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);

        if (method !== 0) {
            throw new Error(`voices.npz: ${name} is compressed`);
        }

        const data =
            local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);

        arrays.set(name.replace(/\.npy$/, ""), readNpy(buffer.slice(data, data + size)));
    }

    return arrays;
}

/** One `.npy` array of little-endian float32. */
function readNpy(buffer) {
    const bytes = new Uint8Array(buffer);
    const version = bytes[6];
    const headerLength =
        version >= 2
            ? new DataView(buffer).getUint32(8, true)
            : new DataView(buffer).getUint16(8, true);
    const start = version >= 2 ? 12 : 10;
    const header = new TextDecoder().decode(bytes.slice(start, start + headerLength));
    const shape = header
        .match(/'shape'\s*:\s*\(([^)]*)\)/)?.[1]
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean)
        .map(Number);

    if (!/'descr'\s*:\s*'<f4'/.test(header) || shape === undefined) {
        throw new Error("voices.npz holds an array that is not float32");
    }

    return { data: new Float32Array(buffer.slice(start + headerLength)), shape };
}

async function kittenSay(text, voice, speed) {
    const styles = kitten.voices.get(voice);

    if (styles === undefined) {
        throw new Error(`Kitten has no voice "${voice}" here.`);
    }

    const said = (await phonemes(text, "en-us")).replace(/_/g, "").replace(/\n/g, " ").trim();
    const tokens = said.match(/[\p{L}\p{M}\p{N}_]+|[^\p{L}\p{M}\p{N}_\s]/gu) ?? [];
    const ids = [0];

    for (const symbol of tokens.join(" ")) {
        const id = KITTEN_IDS.get(symbol);

        if (id !== undefined) {
            ids.push(id);
        }
    }

    ids.push(10, 0);

    const [count, size] = styles.shape;
    const row = Math.min(ids.length, count - 1);
    const out = await kitten.session.run({
        input_ids: new ort.Tensor("int64", BigInt64Array.from(ids.map(BigInt)), [1, ids.length]),
        style: new ort.Tensor("float32", styles.data.slice(row * size, (row + 1) * size), [
            1,
            size,
        ]),
        speed: new ort.Tensor("float32", [speed * (kitten.speeds[voice] ?? 1)], [1]),
    });
    const audio = out[kitten.session.outputNames[0]].data;

    // KittenTTS cuts the last 5,000 samples: the model ends each piece with noise.
    return audio.slice(0, Math.max(0, audio.length - 5000));
}

// ─── The worker ─────────────────────────────────────────────────────────────────

async function load({ module, engine: which }) {
    const progress = (file, bytes) => tell({ type: "progress", file, bytes });
    const runtime = await loadRuntime(module, progress);

    ort = runtime.ort;
    phonemize = (await loadPhonemizer(module, progress)).phonemize;

    const files = await loadPack(module, which, progress);

    if (which === "kokoro") {
        const { StyleTextToSpeech2Model, AutoTokenizer, Tensor } = runtime.transformers;
        const voices = new Map();

        for (const [path, blob] of files) {
            if (path.startsWith("voices/")) {
                voices.set(
                    path.slice(7).replace(/\.bin$/, ""),
                    new Float32Array(await blob.arrayBuffer()),
                );
            }
        }

        kokoro = {
            model: await StyleTextToSpeech2Model.from_pretrained("local/kokoro", {
                dtype: "q8",
                // With an ONNX Runtime from outside, Transformers.js knows no device by name: "auto" leaves it to ONNX Runtime.
                device: "auto",
            }),
            tokenizer: await AutoTokenizer.from_pretrained("local/kokoro"),
            voices,
            Tensor,
        };
    } else {
        const config = JSON.parse(await files.get("config.json").text());

        kitten = {
            session: await ort.InferenceSession.create(
                new Uint8Array(await files.get("kitten_tts_nano_v0_8.onnx").arrayBuffer()),
                { executionProviders: ["wasm"] },
            ),
            voices: readNpz(await files.get("voices.npz").arrayBuffer()),
            speeds: config.speed_priors ?? {},
        };
    }

    engine = which;
    tell({ type: "ready" });
}

onmessage = async (event) => {
    const message = event.data;

    try {
        if (message.type === "load") {
            await load(message);
        } else if (message.type === "say") {
            const speed = message.speed ?? 1;
            const { audio, complete } =
                engine === "kokoro"
                    ? await kokoroSay(message.text, message.voice, speed)
                    : {
                          audio: await kittenSay(message.text, message.voice, speed),
                          complete: true,
                      };
            const copy = new Float32Array(audio);

            tell({ type: "audio", id: message.id, rate: RATE, audio: copy, complete }, [
                copy.buffer,
            ]);
        }
    } catch (error) {
        // Without its engine the voice cannot speak at all: the call ends.
        tell({
            type: "error",
            id: message.id,
            message: String(error?.message ?? error),
            ...(message.type === "load" ? { fatal: true } : {}),
        });
    }
};
