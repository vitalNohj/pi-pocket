// Run with the installed Node and desktop speech assets, not a copy from the checkout.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export async function checkModelStorage(folder, SpeechModels, ModelCache) {
    const file = (name, text, size = Buffer.byteLength(text)) => ({
        name,
        url: `https://huggingface.co/pi-pocket-test/${name}`,
        size,
        sha256: createHash("sha256").update(text).digest("hex"),
        text,
    });
    const first = { id: "first", files: [file("first.onnx", "first-model")] };
    const second = {
        id: "second",
        files: [file("second.onnx", "second-model"), file("tokens.txt", "test-tokens")],
    };
    // Use real streaming validation with a tiny prefix, not a gigabyte allocation or network fetch.
    const large = { id: "large", files: [file("large.onnx", "prefix", 700_000_001)] };
    const MODELS = [first, second, large];
    const modelSize = ({ files }) => files.reduce((sum, pin) => sum + pin.size, 0);
    const calls = [];
    const started = Promise.withResolvers();
    let mode;
    let free = 10_000_000_000;
    const extension = {
        modelById: (id) => MODELS.find((entry) => entry.id === id),
        modelSize,
        ModelCache: class extends ModelCache {
            constructor(root, options) {
                super(root, {
                    ...options,
                    fetcher: async (url, { signal, credentials, redirect }) => {
                        assert.equal(credentials, "omit");
                        assert.equal(redirect, "manual");
                        signal.throwIfAborted();
                        calls.push(url.href);
                        const pin = MODELS.flatMap((model) => model.files).find(
                            (entry) => entry.url === url.href,
                        );

                        assert(pin, "Only catalogue URLs can be requested.");
                        const text =
                            pin.name === "tokens.txt" && mode === "hash"
                                ? "x".repeat(pin.size)
                                : pin.text +
                                  (pin.name === "tokens.txt" && mode === "oversize" ? "!" : "");

                        return new Response(
                            new ReadableStream({
                                start(stream) {
                                    stream.enqueue(Buffer.from(text.slice(0, 2)));

                                    if (pin.name === "tokens.txt" && mode === "cancel") {
                                        signal.addEventListener(
                                            "abort",
                                            () => stream.error(signal.reason),
                                            { once: true },
                                        );
                                        started.resolve();
                                    } else {
                                        stream.enqueue(Buffer.from(text.slice(2)));
                                        stream.close();
                                    }
                                },
                            }),
                        );
                    },
                });
            }
        },
    };
    const disk = async () => ({ bavail: free, bsize: 1 });
    const store = new SpeechModels(folder, extension, { disk });
    const entries = async () => (await readdir(store.root)).sort();
    const bookmark = join(store.root, "selected");
    const progress = [];
    const install = (model, signal) =>
        store.install(
            model.id,
            AbortSignal.any([AbortSignal.timeout(10_000), ...(signal ? [signal] : [])]),
            (done, total) => progress.push([done, total]),
        );

    await store.open();
    assert.equal(store.selected, null);
    assert.deepEqual(await entries(), []);
    free = modelSize(large); // This fits without the required headroom.
    await assert.rejects(install(large), { code: "dictation-model-space" });
    assert.deepEqual(calls, [], "Free space is checked before requesting files.");
    assert.deepEqual(await entries(), []);

    free = 10_000_000_000;
    await assert.rejects(install(large), /SHA-256 check/);
    assert.deepEqual(
        calls,
        [large.files[0].url],
        "The store can stage a pin above the engine limit.",
    );
    assert.deepEqual(progress, [[0, modelSize(large)]]);
    assert.deepEqual(await entries(), []);

    await install(first);
    assert.equal(store.selected, first.id);
    assert.equal(await readFile(bookmark, "utf8"), first.id);

    for (const [failure, message] of [
        ["hash", /SHA-256 check/],
        ["oversize", /larger than expected/],
    ]) {
        mode = failure;
        await assert.rejects(install(second), message);
        assert.equal(store.selected, first.id);
        assert.deepEqual(await entries(), [first.id, "selected"]);
    }

    mode = "cancel";
    const abort = new AbortController();
    const canceled = assert.rejects(install(second, abort.signal));

    await Promise.race([started.promise, canceled]);
    abort.abort();
    await canceled;
    assert.equal(store.selected, first.id);
    assert.deepEqual(await entries(), [first.id, "selected"]);

    mode = null;
    progress.length = 0;
    await install(second);
    assert.deepEqual(progress, [
        [0, modelSize(second)],
        [second.files[0].size, modelSize(second)],
        [modelSize(second), modelSize(second)],
    ]);
    assert.deepEqual(store.installed, [first.id, second.id]);
    assert.equal(store.selected, first.id, "A download does not change a working selection.");

    const pin = second.files[0];
    const pinPath = join(store.folder(second.id), pin.sha256);

    await writeFile(pinPath, "x".repeat(pin.size));
    await assert.rejects(store.select(second.id), /missing or damaged/);
    assert.equal(await readFile(bookmark, "utf8"), first.id);
    await writeFile(pinPath, pin.text);

    const backup = join(store.root, "selection-backup");

    await rename(bookmark, backup);
    await mkdir(bookmark);
    await assert.rejects(store.select(second.id));
    await assert.rejects(store.remove(first.id));
    assert.equal(store.selected, first.id);
    assert.deepEqual(store.installed, [first.id, second.id]);
    await rm(bookmark, { recursive: true });
    await rename(backup, bookmark);
    assert.deepEqual(
        await entries(),
        [first.id, second.id, "selected"],
        "Failed commits left no partial slots.",
    );

    await store.select(second.id);
    const reopened = new SpeechModels(folder, extension, { disk });

    await reopened.open();
    assert.equal(reopened.selected, second.id);
    await reopened.remove(second.id);
    assert.equal(reopened.selected, first.id);
    assert.equal(await readFile(bookmark, "utf8"), first.id);
    await reopened.remove(first.id);
    assert.equal(reopened.selected, null);
    assert.equal(await readFile(bookmark, "utf8"), "");
    assert.deepEqual(reopened.installed, []);
    assert.deepEqual(await entries(), ["selected"], "Removing the last model frees its files.");
}

async function main() {
    const [manifest, scratch] = process.argv.slice(2);
    const assets =
        process.platform === "win32"
            ? join(process.env.APP, "desktop-assets")
            : join(process.env.BUNDLE, "Contents", "Resources", "desktop-assets");

    assert(manifest && scratch, "Pass the installed package.json and a temporary model folder.");
    const dictation = pathToFileURL(join(assets, "controller", "dictation") + "/");
    const root = new URL("runtime/", dictation);
    const [{ SpeechModels }, { SpeechEngine, engineModelLimitation }, { loadExtension }] =
        await Promise.all(
            ["models", "engine", "extension"].map(
                (name) => import(new URL(`${name}.mjs`, dictation)),
            ),
        );
    const { MODELS, modelById, modelSize, ModelCache } = await loadExtension(root);
    const profile = await mkdtemp(join(dirname(scratch), "dictation-store-"));

    try {
        await checkModelStorage(profile, SpeechModels, ModelCache);
        assert.deepEqual(
            MODELS.filter((model) => engineModelLimitation(modelSize(model))).map(({ id }) => id),
            ["whisper-large-v3-turbo", "whisper-large-v3", "whisper-distil-large-v3.5"],
        );
        console.log(
            "Installed model store passed: streamed pins, disk headroom, cancellation, selection, two models and final removal. Three larger catalogue pins remain gated by the bundled engine.",
        );
    } finally {
        await rm(profile, { recursive: true, force: true });
    }

    const model = modelById("whisper-tiny");
    const cache = new ModelCache(scratch);

    for (const pin of model.files) {
        await cache.withFile(pin, AbortSignal.timeout(180_000), async () => {});
    }

    const speech = await readFile(new URL("../fixtures/dictation-jfk.pcm", import.meta.url));
    const samples = Float32Array.from(
        { length: speech.length / 2 },
        (_, i) => speech.readInt16LE(i * 2) / 32768,
    );
    const engine = new SpeechEngine(root);

    try {
        await engine.warm(model.id, scratch, []);
        const text = await engine.decode(samples);

        assert.match(
            text,
            /ask not what your country can do for you/i,
            "The installed offline worker must recognize the fixture.",
        );
    } finally {
        await engine.drop();
    }

    console.log(`Installed offline speech worker passed (${process.platform}, ${process.arch}).`);

    // Six distinct takes, including interrupted capture and decode failure, in the packaged controller.
    const checks = spawnSync(
        process.execPath,
        [
            "--test",
            "--test-concurrency=2",
            "--test-timeout=9000",
            fileURLToPath(new URL("./dictation.test.mjs", import.meta.url)),
        ],
        {
            env: { ...process.env, PI_POCKET_TEST_DICTATION_ASSETS: assets },
            stdio: "inherit",
            timeout: 30_000,
        },
    );

    assert.equal(
        checks.status,
        0,
        "The installed controller must pass the recent dictation checks.",
    );
}

if (import.meta.main) {
    await main();
}
