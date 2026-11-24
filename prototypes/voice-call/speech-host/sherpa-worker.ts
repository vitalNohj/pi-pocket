import { createRequire } from "node:module";
import { join } from "node:path";
import { parentPort } from "node:worker_threads";
import {
    decodePcm,
    decodeWav,
    encodePcm,
    resample,
    SPEECH_RATE,
    TRANSCRIPTION_RATE,
} from "./audio.ts";
import type { Output, Reply, Work } from "./engine.ts";
import { errorMessage, HttpError } from "./errors.ts";
import { checkLayout } from "./model-store.ts";
import { SHERPA_EXECUTION_PROVIDER } from "./provider.ts";

type Wave = { samples: Float32Array; sampleRate: number };
type AsrStream = { acceptWaveform: (wave: Wave) => void };
type Recognizer = {
    createStream: () => AsrStream;
    decode: (stream: AsrStream) => void;
    getResult: (stream: AsrStream) => { text: string };
};
type Tts = {
    numSpeakers: number;
    generate: (request: { text: string; sid: number; speed: number }) => Wave;
};
type Sherpa = {
    OfflineTts: new (config: object) => Tts;
    OfflineRecognizer: new (config: object) => Recognizer;
};

const require = createRequire(import.meta.url);
const port = parentPort;

if (!port) {
    throw new Error("Start this module in a worker thread");
}

let tts: Tts | undefined;
let asr: Recognizer | undefined;

async function work(command: Work): Promise<Output> {
    if (command.kind === "load") {
        const { model, directory } = command;

        await checkLayout(model, directory);
        const start = performance.now();
        const sherpa: Sherpa = require("sherpa-onnx-node");
        const path = (name: string) => join(directory, name);
        // One inference thread per lane, at most two lanes.
        const common = { numThreads: 1, provider: SHERPA_EXECUTION_PROVIDER, debug: false };

        if (model.family === "parakeet") {
            asr = new sherpa.OfflineRecognizer({
                featConfig: { sampleRate: TRANSCRIPTION_RATE, featureDim: 80 },
                modelConfig: {
                    transducer: {
                        encoder: path("encoder.int8.onnx"),
                        decoder: path("decoder.int8.onnx"),
                        joiner: path("joiner.int8.onnx"),
                    },
                    tokens: path("tokens.txt"),
                    modelType: "nemo_transducer",
                    ...common,
                },
            });
        } else {
            const files = {
                tokens: path("tokens.txt"),
                voices: path("voices.bin"),
                dataDir: path("espeak-ng-data"),
            };
            const config =
                model.family === "kitten"
                    ? { kitten: { model: path("model.int8.onnx"), ...files } }
                    : {
                          kokoro: {
                              model: path("model.onnx"),
                              ...files,
                              lexicon: [path("lexicon-us-en.txt"), path("lexicon-zh.txt")].join(
                                  ",",
                              ),
                          },
                      };

            tts = new sherpa.OfflineTts({
                model: { ...config, ...common },
                maxNumSentences: 1,
                ...(model.family === "kokoro"
                    ? {
                          ruleFsts: [
                              path("phone-zh.fst"),
                              path("date-zh.fst"),
                              path("number-zh.fst"),
                          ].join(","),
                      }
                    : {}),
            });
        }

        return { kind: "load", loadMs: performance.now() - start, numSpeakers: tts?.numSpeakers };
    }

    if (command.kind === "speech" && tts) {
        const { text, sid, speed } = command;
        const audio = tts.generate({ text, sid, speed });
        const pcm = encodePcm(resample(audio.samples, audio.sampleRate, SPEECH_RATE));

        return { kind: "speech", pcm };
    }

    if (command.kind === "transcription" && asr) {
        const { samples, sampleRate } =
            command.format === "wav"
                ? decodeWav(command.bytes)
                : { samples: decodePcm(command.bytes), sampleRate: TRANSCRIPTION_RATE };
        const stream = asr.createStream();

        stream.acceptWaveform({
            samples: resample(samples, sampleRate, TRANSCRIPTION_RATE),
            sampleRate: TRANSCRIPTION_RATE,
        });
        asr.decode(stream);

        return { kind: "transcription", text: asr.getResult(stream).text };
    }

    throw new Error("Load a model for this task first");
}

port.on("message", async (command: Work) => {
    try {
        const output = await work(command);
        const reply: Reply = { output };
        const transfer = output.kind === "speech" ? [output.pcm.buffer as ArrayBuffer] : [];

        port.postMessage(reply, transfer);
    } catch (error) {
        const http =
            error instanceof HttpError
                ? error
                : new HttpError(500, "engine_error", errorMessage(error));
        const reply: Reply = {
            error: { status: http.status, code: http.code, message: http.message },
        };

        port.postMessage(reply);
    }
});
