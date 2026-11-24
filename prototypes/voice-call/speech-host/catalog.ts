export type Asset = { name: string; url: string; size: number; sha256: string };
export type Task = "speech" | "transcription";

export type LocalModel = {
    id: string;
    name: string;
    languages: string;
    task: Task;
    family: "parakeet" | "kokoro" | "kitten";
    assets: readonly Asset[];
    // A verified tar.bz2 contains one directory, named archiveRoot.
    archiveRoot?: string;
    requiredFiles: readonly string[];
};

// Parakeet IDs, revisions, file sizes, and SHA-256 values from
// pi-pocket-gui/src/main/dictation/dictation-catalog.ts (the GUI dictation catalog).
function parakeet(
    version: "v2" | "v3",
    revision: string,
    languages: string,
    files: readonly [name: string, size: number, sha256: string][],
): LocalModel {
    const repo = `sherpa-onnx-nemo-parakeet-tdt-0.6b-${version}-int8`;

    return {
        id: `parakeet-tdt-0.6b-${version}`,
        name: `Parakeet TDT 0.6B ${version} int8`,
        task: "transcription",
        family: "parakeet",
        languages,
        requiredFiles: files.map(([name]) => name),
        assets: files.map(([name, size, sha256]) => ({
            name,
            size,
            sha256,
            url: `https://huggingface.co/csukuangfj/${repo}/resolve/${revision}/${name}`,
        })),
    };
}

function releaseAsset(root: string, size: number, sha256: string): Asset {
    const name = `${root}.tar.bz2`;

    return {
        name,
        size,
        sha256,
        url: `https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/${name}`,
    };
}

const KOKORO = "kokoro-multi-lang-v1_0";
const KITTEN = "kitten-nano-en-v0_8-int8";

export const CATALOG: readonly LocalModel[] = [
    parakeet("v2", "1ab9323565ddb038682214b292f588070a538ce2", "English", [
        [
            "encoder.int8.onnx",
            652_184_296,
            "a32b12d17bbbc309d0686fbbcc2987b5e9b8333a7da83fa6b089f0a2acd651ab",
        ],
        [
            "decoder.int8.onnx",
            7_257_753,
            "b6bb64963457237b900e496ee9994b59294526439fbcc1fecf705b31a15c6b4e",
        ],
        [
            "joiner.int8.onnx",
            1_739_080,
            "7946164367946e7f9f29a122407c3252b680dbae9a51343eb2488d057c3c43d2",
        ],
        ["tokens.txt", 9384, "ec182b70dd42113aff6c5372c75cac58c952443eb22322f57bbd7f53977d497d"],
    ]),
    parakeet(
        "v3",
        "2bda32ec70b097a55adaa07d9a7173915b43cc78",
        "25 European languages (auto-detected)",
        [
            [
                "encoder.int8.onnx",
                652_184_281,
                "acfc2b4456377e15d04f0243af540b7fe7c992f8d898d751cf134c3a55fd2247",
            ],
            [
                "decoder.int8.onnx",
                11_845_275,
                "179e50c43d1a9de79c8a24149a2f9bac6eb5981823f2a2ed88d655b24248db4e",
            ],
            [
                "joiner.int8.onnx",
                6_355_277,
                "3164c13fc2821009440d20fcb5fdc78bff28b4db2f8d0f0b329101719c0948b3",
            ],
            [
                "tokens.txt",
                93_939,
                "d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d",
            ],
        ],
    ),
    {
        id: KOKORO,
        name: "Kokoro multi-lang v1.0",
        task: "speech",
        family: "kokoro",
        languages: "English and Mandarin Chinese",
        archiveRoot: KOKORO,
        // https://api.github.com/repos/k2-fsa/sherpa-onnx/releases/assets/677610079
        assets: [
            releaseAsset(
                KOKORO,
                349_886_476,
                "60703707bc05ccd48d60e1eb723f38b07d6e474795a0b6a588d7220400e0f7a4",
            ),
        ],
        requiredFiles: [
            "model.onnx",
            "voices.bin",
            "tokens.txt",
            "espeak-ng-data/phontab",
            "lexicon-us-en.txt",
            "lexicon-zh.txt",
            "phone-zh.fst",
            "date-zh.fst",
            "number-zh.fst",
        ],
    },
    {
        id: KITTEN,
        name: "Kitten TTS Nano English v0.8 int8",
        task: "speech",
        family: "kitten",
        languages: "English",
        archiveRoot: KITTEN,
        // https://api.github.com/repos/k2-fsa/sherpa-onnx/releases/assets/418191784
        assets: [
            releaseAsset(
                KITTEN,
                31_220_690,
                "6fa5be852612ce761094ba74ee6123b4fc4acfefa79bf64dc63acae4a83af2fd",
            ),
        ],
        requiredFiles: ["model.int8.onnx", "voices.bin", "tokens.txt", "espeak-ng-data/phontab"],
    },
];

export const DEFAULT_ASR = CATALOG[0].id;

export function modelBytes(model: LocalModel): number {
    return model.assets.reduce((total, asset) => total + asset.size, 0);
}
