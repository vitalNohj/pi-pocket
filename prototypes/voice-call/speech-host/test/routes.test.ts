import assert from "node:assert/strict";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { wavHeader } from "../audio.ts";
import { ASR_ID, download, fixtureHost, speak, start, TTS_ID, until } from "./helpers.ts";

const pcm = Buffer.from([0, 128, 0, 0, 255, 127]);

const deleteModel = (url: string, id: string) =>
    fetch(`${url}/v1/speech/models/${id}`, { method: "DELETE" });
const health = async (url: string) => (await fetch(`${url}/health`)).json();
const list = async (url: string) => (await fetch(`${url}/v1/models`)).json();

async function error(response: Response, status: number, code: string): Promise<void> {
    assert.equal(response.status, status);
    assert.equal((await response.json()).error.code, code);
}

test("loopback health, catalog, verified download, re-open, and delete", async (t) => {
    const { url, dataDir, catalog, workerUrl, close } = await fixtureHost(t);
    const status = await health(url);

    assert.match(url, /^http:\/\/127\.0\.0\.1:/);
    assert.equal(status.ok, true);
    assert.match(status.version, /^\d+\.\d+\.\d+$/);
    assert.deepEqual(
        status.engines.map((engine: { device: string }) => engine.device),
        ["cpu", "cpu"],
    );
    assert.deepEqual(status.loadedModels, []);
    assert.deepEqual(await list(url), { object: "list", data: [] });
    assert.equal((await (await fetch(`${url}/v1/speech/catalog`)).json()).data[0].installed, false);
    await error(await speak(url, "Hello."), 409, "model_not_installed");

    const events = await download(url, TTS_ID);

    assert.equal(events[0].name, "progress");
    assert.equal(events[0].data.bytes, 0);
    assert.equal(events.at(-2)?.data.bytes, catalog[0].assets[0].size);
    assert.deepEqual(events.at(-1), { name: "done", data: { id: TTS_ID, installed: true } });
    assert.equal((await (await fetch(`${url}/v1/speech/catalog`)).json()).data[0].installed, true);
    assert.deepEqual(await list(url), {
        object: "list",
        data: [{ id: TTS_ID, object: "model", created: 0, owned_by: "local" }],
    });
    assert.deepEqual((await health(url)).loadedModels, [], "download does not load a model");
    assert.deepEqual(await download(url, TTS_ID), [events.at(-1)], "repeat download is a no-op");
    await close();

    const restarted = await start(t, { dataDir, catalog, workerUrl });
    const { url: resumed } = restarted;

    assert.equal((await list(resumed)).data[0].id, TTS_ID);
    assert.equal((await deleteModel(resumed, TTS_ID)).status, 200);
    assert.equal((await deleteModel(resumed, TTS_ID)).status, 200, "deleting twice is a no-op");
    assert.deepEqual((await list(resumed)).data, []);
    assert.deepEqual(await readdir(join(dataDir, "speech", "models")), []);
    await error(await fetch(`${resumed}/missing`), 404, "not_found");
    await error(await deleteModel(resumed, "missing"), 404, "model_not_found");
    await error(
        await fetch(`${resumed}/health`, { headers: { origin: "https://example.org" } }),
        403,
        "local_only",
    );
});

test("a bad checksum produces an SSE error and keeps no model files", async (t) => {
    const { url, dataDir } = await fixtureHost(t);
    const events = await download(url, "bad-checksum");

    assert.equal(events.at(-1)?.name, "error");
    assert.equal(events.at(-1)?.data.error?.code, "checksum_mismatch");
    assert.deepEqual((await list(url)).data, []);
    assert.deepEqual(await readdir(join(dataDir, "speech", "models")), []);
});

test("WAV speech, multipart WAV and raw PCM transcription, and invalid requests", async (t) => {
    const { url } = await fixtureHost(t);

    assert.equal((await download(url, TTS_ID)).at(-1)?.name, "done");
    assert.equal((await download(url, ASR_ID)).at(-1)?.name, "done");
    const speech = await speak(url, "First. Second.", {
        response_format: "wav",
        voice: "default",
        speed: 1.2,
    });
    const wave = Buffer.from(await speech.arrayBuffer());

    assert.equal(speech.status, 200);
    assert.equal(speech.headers.get("content-type"), "audio/wav");
    assert.deepEqual(wave, Buffer.concat([wavHeader(2 * pcm.length), pcm, pcm]));

    const transcriptions = `${url}/v1/audio/transcriptions`;
    const body = new FormData();

    body.set("model", ASR_ID);
    body.set("language", "en");
    body.set("file", new Blob([wave], { type: "audio/wav" }), "clip.wav");
    const upload = await fetch(transcriptions, { method: "POST", body });

    assert.equal(upload.status, 200);
    assert.deepEqual(await upload.json(), { text: "From wav." });

    const raw = await fetch(`${transcriptions}?model=${ASR_ID}`, {
        method: "POST",
        headers: { "content-type": "audio/pcm; rate=16000" },
        body: pcm,
    });

    assert.equal(raw.status, 200);
    assert.deepEqual(await raw.json(), { text: "From pcm." });
    assert.deepEqual((await health(url)).loadedModels, [TTS_ID, ASR_ID]);
    await error(await speak(url, "Hello.", { voice: "99" }), 400, "invalid_request");
    await error(await speak(url, "Hello.", { model: ASR_ID }), 400, "invalid_request");
    await error(await speak(url, "Hello.", { speed: 0 }), 400, "invalid_request");
    await error(await speak(url, "Hello.", { response_format: "opus" }), 400, "invalid_request");
    await error(
        await fetch(transcriptions, {
            method: "POST",
            headers: { "content-type": "audio/pcm;rate=24000" },
            body: pcm,
        }),
        415,
        "unsupported_content_type",
    );
    await error(
        await fetch(transcriptions, {
            method: "POST",
            headers: { "content-type": "audio/pcm;rate=16000" },
            body: Buffer.of(1),
        }),
        400,
        "invalid_audio",
    );
    body.set("file", new Blob(["not a WAV"], { type: "audio/mpeg" }), "clip.mp3");
    await error(await fetch(transcriptions, { method: "POST", body }), 400, "invalid_audio");
    assert.equal((await deleteModel(url, TTS_ID)).status, 200);
    assert.deepEqual((await health(url)).loadedModels, [ASR_ID]);
});

test(
    "PCM streams before the next sentence finishes; disconnect cancels queued and active speech",
    { timeout: 10_000 },
    async (t) => {
        const { url, dataDir } = await fixtureHost(t);

        assert.equal((await download(url, TTS_ID)).at(-1)?.name, "done");
        const directory = join(dataDir, "speech", "models", TTS_ID);
        const calls = () => readFile(join(directory, "calls"), "utf8");
        const response = await speak(url, "First. Hold. Never.");
        const reader = response.body!.getReader();

        assert.equal(response.status, 200);
        assert.equal(response.headers.get("content-type"), "audio/pcm; rate=24000");
        assert.equal(response.headers.get("transfer-encoding"), "chunked");
        assert.deepEqual((await reader.read()).value, new Uint8Array(pcm));
        await until(async () => (await calls()).includes("Hold.\n") || undefined);

        const abort = new AbortController();
        const cancelled = assert.rejects(speak(url, "Skip.", {}, abort.signal), {
            name: "AbortError",
        });
        const next = speak(url, "Next.");

        await sleep(100);
        await error(await deleteModel(url, TTS_ID), 409, "model_busy");
        assert.doesNotMatch(await calls(), /Never\.|Skip\.|Next\./);
        abort.abort();
        await cancelled;
        await reader.cancel();
        // Allow the HTTP socket close to notify the engine before releasing the native call.
        await sleep(75);
        await writeFile(join(directory, "release"), "");
        const done = await next;

        assert.equal(done.status, 200);
        assert.deepEqual(Buffer.from(await done.arrayBuffer()), pcm);
        assert.match(await calls(), /Next\./);
        assert.doesNotMatch(await calls(), /Never\.|Skip\./);
    },
);

test("idle expiry unloads the worker; the next request creates a new worker", async (t) => {
    const { url, dataDir } = await fixtureHost(t, { idleMs: 150 });

    assert.equal((await download(url, TTS_ID)).at(-1)?.name, "done");
    const play = async () =>
        assert.deepEqual(Buffer.from(await (await speak(url, "Hello.")).arrayBuffer()), pcm);

    await play();
    assert.deepEqual((await health(url)).loadedModels, [TTS_ID]);
    await until(async () => (await health(url)).loadedModels.length === 0 || undefined);
    assert.equal((await list(url)).data[0].id, TTS_ID, "unload keeps the install");
    await play();
    assert.deepEqual((await health(url)).loadedModels, [TTS_ID]);

    const calls = await readFile(join(dataDir, "speech", "models", TTS_ID, "calls"), "utf8");
    const loads = calls.match(/^load \d+$/gm);

    assert.equal(loads?.length, 2);
    assert.notEqual(loads?.[0], loads?.[1]);
});
