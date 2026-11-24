import assert from "node:assert/strict";
import { resolve } from "node:path";
import test, { type TestContext } from "node:test";
import {
    decodePcm,
    encodePcm,
    resample,
    SPEECH_RATE,
    TRANSCRIPTION_RATE,
    wavHeader,
} from "../audio.ts";
import { CATALOG } from "../catalog.ts";
import { ASR_ID, download, scratch, speak, start, TTS_ID } from "./helpers.ts";

const SENTENCE = "This is a test of the speech host.";
const normalize = (text: string) =>
    text
        .toLowerCase()
        .replace(/[^a-z0-9 ]/g, "")
        .trim();
const ms = (value: number) => value.toFixed(0) + " ms";

async function install(t: TestContext, url: string, id: string): Promise<boolean> {
    const events = await download(url, id);
    const final = events.at(-1);

    if (final?.name === "error" && final.data.error?.code === "download_failed") {
        t.skip(`${id} download failed: ${final.data.error.message}`);
        return false;
    }

    assert.equal(final?.name, "done", JSON.stringify(final));

    return true;
}

async function modelHost(t: TestContext) {
    const cache = process.env.SPEECH_HOST_TEST_DATA;
    const dataDir = cache ? resolve(cache) : await scratch(t);

    return start(t, { dataDir });
}

async function firstAudio(url: string, options: Record<string, unknown> = {}) {
    const startMs = performance.now();
    const response = await speak(url, SENTENCE, { speed: 1.1, response_format: "pcm", ...options });

    assert.equal(response.status, 200, response.ok ? undefined : await response.text());
    assert.equal(response.headers.get("content-type"), "audio/pcm; rate=24000");
    const reader = response.body!.getReader();
    const first = await reader.read();
    const firstMs = performance.now() - startMs;

    assert(first.value?.byteLength, "host must send audio");
    const chunks = [first.value];

    for (;;) {
        const { value, done } = await reader.read();

        if (done) {
            break;
        }

        chunks.push(value);
    }

    return { pcm: Buffer.concat(chunks), firstMs };
}

function threeSeconds(pcm: Uint8Array): Uint8Array<ArrayBuffer> {
    const speech = resample(decodePcm(pcm), SPEECH_RATE, TRANSCRIPTION_RATE);
    const signal = new Float32Array(3 * TRANSCRIPTION_RATE);

    assert(
        speech.length <= signal.length,
        `Test speech lasts ${speech.length / TRANSCRIPTION_RATE} s; expected at most 3 s`,
    );
    signal.set(speech);

    return encodePcm(signal);
}

async function transcribe(url: string, id: string, pcm: Uint8Array<ArrayBuffer>) {
    const startMs = performance.now();
    const response = await fetch(`${url}/v1/audio/transcriptions?model=${id}`, {
        method: "POST",
        headers: { "content-type": "audio/pcm;rate=16000" },
        body: pcm,
    });

    assert.equal(response.status, 200, response.ok ? undefined : await response.text());
    const { text } = (await response.json()) as { text: string };

    assert.equal(normalize(text), normalize(SENTENCE), `Unexpected transcript: ${text}`);

    return { text, timeMs: performance.now() - startMs };
}

test(
    "real Kitten Nano speech and Parakeet v2 transcription on CPU",
    { timeout: 24 * 60_000 },
    async (t) => {
        const { url } = await modelHost(t);

        if (!(await install(t, url, TTS_ID)) || !(await install(t, url, ASR_ID))) {
            return;
        }

        const coldSpeech = await firstAudio(url);
        const warmSpeech = await firstAudio(url);
        const pcm = threeSeconds(coldSpeech.pcm);
        const coldAsr = await transcribe(url, ASR_ID, pcm);
        const warmAsr = await transcribe(url, ASR_ID, pcm);
        const health = await (await fetch(`${url}/health`)).json();
        const [tts, asr] = health.engines;

        t.diagnostic(
            `Kitten native load: ${ms(tts.loadedModels[0].loadMs)}; HTTP first PCM cold/warm: ${ms(coldSpeech.firstMs)}/${ms(warmSpeech.firstMs)}`,
        );
        t.diagnostic(
            `Parakeet v2 native load: ${ms(asr.loadedModels[0].loadMs)}; HTTP transcription of 3.00 s cold/warm: ${ms(coldAsr.timeMs)}/${ms(warmAsr.timeMs)}; text: ${warmAsr.text}`,
        );

        const multipart = new FormData();
        const wave = Buffer.concat([wavHeader(coldSpeech.pcm.length), coldSpeech.pcm]);

        multipart.set("file", new Blob([wave], { type: "audio/wav" }), "test.wav");
        multipart.set("model", ASR_ID);
        multipart.set("language", "en");
        const upload = await fetch(`${url}/v1/audio/transcriptions`, {
            method: "POST",
            body: multipart,
        });

        assert.equal(upload.status, 200);
        assert.equal(normalize((await upload.json()).text), normalize(SENTENCE));
    },
);

test(
    "real Kokoro speech and Parakeet v3 transcription on CPU",
    {
        timeout: 24 * 60_000,
        skip:
            process.env.SPEECH_HOST_TEST_EXTRA_MODELS !== "1" &&
            "Set SPEECH_HOST_TEST_EXTRA_MODELS=1 to download and test Kokoro and Parakeet v3",
    },
    async (t) => {
        const { url } = await modelHost(t);
        const tts = CATALOG.find((model) => model.family === "kokoro")!.id;
        const asr = CATALOG[1].id;

        if (!(await install(t, url, tts)) || !(await install(t, url, asr))) {
            return;
        }

        const speech = await firstAudio(url, { model: tts });
        const transcript = await transcribe(url, asr, threeSeconds(speech.pcm));
        const mandarin = await firstAudio(url, {
            model: tts,
            input: "你好，今天是个好日子。",
            voice: "49",
        });

        assert(
            mandarin.pcm.some((byte) => byte !== 0),
            "Kokoro must produce nonzero Mandarin audio",
        );
        t.diagnostic(`Kokoro and Parakeet v3 round trip: ${transcript.text}`);
    },
);
