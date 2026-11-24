import assert from "node:assert/strict";
import test from "node:test";
import { decodePcm, decodeWav, encodePcm, resample, sentences, wavHeader } from "../audio.ts";

test("24 kHz PCM encodes signed little-endian mono; WAV records the exact size", () => {
    const bytes = encodePcm(Float32Array.of(-2, -0.5, 0, 0.5, 2));
    const wave = Buffer.concat([wavHeader(bytes.length), bytes]);

    assert.deepEqual([...bytes], [0, 128, 0, 192, 0, 0, 0, 64, 255, 127]);
    assert.equal(wave.readUInt32LE(4), wave.length - 8);
    assert.equal(wave.readUInt16LE(22), 1);
    assert.equal(wave.readUInt32LE(40), bytes.length);
    assert.deepEqual(decodeWav(wave), { samples: decodePcm(bytes), sampleRate: 24_000 });
    assert.throws(() => decodeWav(wave.subarray(0, -1)), /Truncated WAV/);
});

test("rate conversion preserves duration; sentence detection handles multiple scripts", () => {
    assert.deepEqual(
        [...resample(Float32Array.of(0, 1, 0), 16_000, 24_000)],
        [0, Math.fround(2 / 3), Math.fround(2 / 3), 0, 0],
    );
    assert.deepEqual([...resample(Float32Array.of(0, 1, 0, 1), 48_000, 24_000)], [0.5, 0.5]);
    assert.deepEqual(sentences("  First sentence. Second sentence!你好。 再见。  "), [
        "First sentence.",
        "Second sentence!",
        "你好。",
        "再见。",
    ]);
});
