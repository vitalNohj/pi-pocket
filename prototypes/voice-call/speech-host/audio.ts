import { HttpError } from "./errors.ts";

export const SPEECH_RATE = 24_000;
export const TRANSCRIPTION_RATE = 16_000;
export const MAX_AUDIO_SECONDS = 120;
const segmenter = new Intl.Segmenter(undefined, { granularity: "sentence" });

export function sentences(input: string): string[] {
    return Array.from(segmenter.segment(input), ({ segment }) => segment.trim()).filter(Boolean);
}

export function resample(samples: Float32Array, from: number, to: number): Float32Array {
    if (from === to || samples.length === 0) {
        return samples;
    }

    const output = new Float32Array(Math.max(1, Math.round((samples.length * to) / from)));
    const step = from / to;

    for (let i = 0; i < output.length; i++) {
        const at = i * step;
        const left = Math.floor(at);
        const fraction = at - left;

        if (step > 1) {
            // Average the covered input samples when downsampling to attenuate aliasing.
            const end = Math.min(at + step, samples.length);
            let sum = 0;

            for (let j = left; j < end; j++) {
                sum += samples[j] * (Math.min(j + 1, end) - Math.max(j, at));
            }

            output[i] = sum / (end - at);
        } else {
            const a = samples[left];
            const b = samples[Math.min(left + 1, samples.length - 1)];

            output[i] = a + fraction * (b - a);
        }
    }

    return output;
}

export function encodePcm(samples: Float32Array): Uint8Array<ArrayBuffer> {
    const bytes = new Uint8Array(samples.length * 2);
    const view = new DataView(bytes.buffer);

    for (let i = 0; i < samples.length; i++) {
        const value = Math.max(-1, Math.min(samples[i], 1));

        view.setInt16(i * 2, Math.round(value * (value < 0 ? 32768 : 32767)), true);
    }

    return bytes;
}

function invalidAudio(message: string): HttpError {
    return new HttpError(400, "invalid_audio", message);
}

function checkDuration(frames: number, rate: number): void {
    if (!frames || frames > rate * MAX_AUDIO_SECONDS) {
        throw invalidAudio(`Input audio must be nonempty and at most ${MAX_AUDIO_SECONDS} seconds`);
    }
}

export function validateRawPcm(bytes: Uint8Array): void {
    if (bytes.byteLength % 2 !== 0) {
        throw invalidAudio("PCM must contain complete 16-bit samples");
    }

    checkDuration(bytes.byteLength / 2, TRANSCRIPTION_RATE);
}

export function decodePcm(bytes: Uint8Array): Float32Array {
    const input = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const output = new Float32Array(bytes.byteLength / 2);

    for (let i = 0; i < output.length; i++) {
        output[i] = input.getInt16(i * 2, true) / 32768;
    }

    return output;
}

export function wavHeader(dataBytes: number, rate = SPEECH_RATE): Buffer {
    const header = Buffer.alloc(44);

    header.write("RIFF", 0);
    header.writeUInt32LE(36 + dataBytes, 4);
    header.write("WAVEfmt ", 8);
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20); // PCM
    header.writeUInt16LE(1, 22); // mono
    header.writeUInt32LE(rate, 24);
    header.writeUInt32LE(rate * 2, 28);
    header.writeUInt16LE(2, 32);
    header.writeUInt16LE(16, 34);
    header.write("data", 36);
    header.writeUInt32LE(dataBytes, 40);

    return header;
}

export function decodeWav(bytes: Uint8Array): { samples: Float32Array; sampleRate: number } {
    const input = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);

    if (
        input.length < 12 ||
        input.toString("ascii", 0, 4) !== "RIFF" ||
        input.toString("ascii", 8, 12) !== "WAVE"
    ) {
        throw invalidAudio("Local transcription accepts PCM WAV or raw 16 kHz PCM");
    }

    const end = input.readUInt32LE(4) + 8;
    let fmt: Buffer | undefined;
    let data: Buffer | undefined;

    if (end < 12 || end > input.length) {
        throw invalidAudio("Truncated WAV file");
    }

    for (let offset = 12; offset + 8 <= end;) {
        const type = input.toString("ascii", offset, offset + 4);
        const size = input.readUInt32LE(offset + 4);
        const start = offset + 8;

        if (start + size > end) {
            throw invalidAudio("Truncated WAV chunk");
        }

        if (type === "fmt " && !fmt) {
            fmt = input.subarray(start, start + size);
        } else if (type === "data" && !data) {
            data = input.subarray(start, start + size);
        }

        offset = start + size + (size % 2);
    }

    if (!fmt || fmt.length < 16 || !data) {
        throw invalidAudio("WAV must contain format and audio data chunks");
    }

    const format = fmt.readUInt16LE(0);
    const channels = fmt.readUInt16LE(2);
    const sampleRate = fmt.readUInt32LE(4);
    const frameBytes = fmt.readUInt16LE(12);
    const bits = fmt.readUInt16LE(14);
    const pcm = format === 1 && [8, 16, 24, 32].includes(bits);
    const float = format === 3 && bits === 32;

    if (
        (!pcm && !float) ||
        channels < 1 ||
        channels > 8 ||
        sampleRate < 8000 ||
        sampleRate > 192_000 ||
        frameBytes !== (channels * bits) / 8 ||
        data.length % frameBytes !== 0
    ) {
        throw invalidAudio("Unsupported WAV format. Use uncompressed PCM or 32-bit float WAV");
    }

    checkDuration(data.length / frameBytes, sampleRate);
    const samples = new Float32Array(data.length / frameBytes);
    const sampleBytes = bits / 8;

    for (let i = 0; i < samples.length; i++) {
        let sum = 0;

        for (let channel = 0; channel < channels; channel++) {
            const offset = i * frameBytes + channel * sampleBytes;
            const value = float
                ? data.readFloatLE(offset)
                : bits === 8
                  ? (data.readUInt8(offset) - 128) / 128
                  : data.readIntLE(offset, sampleBytes) / 2 ** (bits - 1);

            sum += Number.isFinite(value) ? Math.max(-1, Math.min(1, value)) : 0;
        }

        samples[i] = sum / channels;
    }

    return { samples, sampleRate };
}
