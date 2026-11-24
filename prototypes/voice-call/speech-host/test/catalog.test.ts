import assert from "node:assert/strict";
import test from "node:test";
import { CATALOG, modelBytes } from "../catalog.ts";

test("catalog asset digests are complete SHA-256 strings", () => {
    for (const { assets } of CATALOG) {
        for (const { sha256 } of assets) {
            assert.match(sha256, /^[0-9a-f]{64}$/);
        }
    }
});

test("Parakeet catalog uses the GUI dictation pins and checksums", () => {
    const expected = [
        {
            id: "parakeet-tdt-0.6b-v2",
            revision: "1ab9323565ddb038682214b292f588070a538ce2",
            lengths: [652184296, 7257753, 1739080, 9384],
            digests: [
                "a32b12d17bbbc309d0686fbbcc2987b5e9b8333a7da83fa6b089f0a2acd651ab",
                "b6bb64963457237b900e496ee9994b59294526439fbcc1fecf705b31a15c6b4e",
                "7946164367946e7f9f29a122407c3252b680dbae9a51343eb2488d057c3c43d2",
                "ec182b70dd42113aff6c5372c75cac58c952443eb22322f57bbd7f53977d497d",
            ],
        },
        {
            id: "parakeet-tdt-0.6b-v3",
            revision: "2bda32ec70b097a55adaa07d9a7173915b43cc78",
            lengths: [652184281, 11845275, 6355277, 93939],
            digests: [
                "acfc2b4456377e15d04f0243af540b7fe7c992f8d898d751cf134c3a55fd2247",
                "179e50c43d1a9de79c8a24149a2f9bac6eb5981823f2a2ed88d655b24248db4e",
                "3164c13fc2821009440d20fcb5fdc78bff28b4db2f8d0f0b329101719c0948b3",
                "d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d",
            ],
        },
    ];

    assert.deepEqual(
        CATALOG.filter(({ family }) => family === "parakeet").map((model) => ({
            id: model.id,
            revision: new URL(model.assets[0].url).pathname.split("/").at(-2),
            lengths: model.assets.map(({ size }) => size),
            digests: model.assets.map(({ sha256 }) => sha256),
        })),
        expected,
    );
});

test("synthesis catalog uses both official sherpa-onnx release asset digests", () => {
    const expected = [
        [
            "kokoro-multi-lang-v1_0",
            349886476,
            "60703707bc05ccd48d60e1eb723f38b07d6e474795a0b6a588d7220400e0f7a4",
        ],
        [
            "kitten-nano-en-v0_8-int8",
            31220690,
            "6fa5be852612ce761094ba74ee6123b4fc4acfefa79bf64dc63acae4a83af2fd",
        ],
    ];
    const archives = CATALOG.filter(({ task }) => task === "speech");

    assert.deepEqual(
        archives.map((model) => [model.archiveRoot, modelBytes(model), model.assets[0].sha256]),
        expected,
    );

    for (const model of archives) {
        assert.equal(model.assets.length, 1);
        assert.equal(
            model.assets[0].url,
            "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/" +
                model.archiveRoot +
                ".tar.bz2",
        );
    }
});
