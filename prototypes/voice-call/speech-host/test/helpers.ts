import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type RequestListener } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { CATALOG, type LocalModel } from "../catalog.ts";
import { startSpeechHost, type HostOptions } from "../server.ts";

export const ASR_ID = CATALOG[0].id;
export const TTS_ID = CATALOG.find((model) => model.family === "kitten")!.id;
const asset = Buffer.from("verified test model bytes");
export const modelSha256 = createHash("sha256").update(asset).digest("hex");

export async function scratch(t: TestContext): Promise<string> {
    const dataDir = await mkdtemp(join(tmpdir(), "speech-host-test-"));

    t.after(() => rm(dataDir, { recursive: true, force: true }));

    return dataDir;
}

export async function serve(t: TestContext, handler: RequestListener): Promise<string> {
    const server = createServer(handler);

    await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    t.after(
        () =>
            new Promise<void>((resolve) => {
                server.close(() => resolve());
                server.closeAllConnections();
            }),
    );
    const address = server.address();

    assert(address && typeof address !== "string");

    return `http://127.0.0.1:${address.port}`;
}

export async function fixtureCatalog(t: TestContext): Promise<readonly LocalModel[]> {
    const origin = await serve(t, (request, response) =>
        response.end(request.url === "/bad" ? Buffer.alloc(asset.length) : asset),
    );

    return (
        [
            { id: TTS_ID, task: "speech", family: "kitten" },
            { id: ASR_ID, task: "transcription", family: "parakeet" },
            { id: "bad-checksum", task: "speech", family: "kitten" },
        ] as const
    ).map(({ id, task, family }) => ({
        id,
        task,
        family,
        name: id,
        languages: "English",
        requiredFiles: ["model.bin"],
        assets: [
            {
                name: "model.bin",
                url: origin + (id === "bad-checksum" ? "/bad" : "/good"),
                size: asset.length,
                sha256: modelSha256,
            },
        ],
    }));
}

export async function start(t: TestContext, options: HostOptions) {
    const host = await startSpeechHost({ port: 0, ...options });

    t.after(host.close);

    return host;
}

export async function fixtureHost(t: TestContext, options: Partial<HostOptions> = {}) {
    const [dataDir, catalog] = await Promise.all([scratch(t), fixtureCatalog(t)]);
    const workerUrl = new URL("./fixture-worker.ts", import.meta.url);
    const host = await start(t, { dataDir, catalog, workerUrl, ...options });

    return { ...host, dataDir, catalog, workerUrl };
}

export type Event = {
    name: string;
    data: {
        id?: string;
        stage?: string;
        error?: { code: string; message: string };
        bytes?: number;
    };
};

export async function download(url: string, id: string): Promise<Event[]> {
    const response = await fetch(`${url}/v1/speech/models/${id}/download`, { method: "POST" });

    assert.equal(response.status, 200, response.ok ? undefined : await response.text());
    assert.match(response.headers.get("content-type") ?? "", /^text\/event-stream/);

    return (await response.text())
        .trim()
        .split("\n\n")
        .map((event) => {
            const [name, data] = event.split("\n");

            return {
                name: name.slice("event: ".length),
                data: JSON.parse(data.slice("data: ".length)),
            };
        });
}

export function speak(
    url: string,
    input: string,
    options: Record<string, unknown> = {},
    signal?: AbortSignal,
) {
    return fetch(`${url}/v1/audio/speech`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: TTS_ID, input, voice: "0", ...options }),
        signal,
    });
}

export async function until<T>(
    predicate: () => Promise<T | undefined>,
    timeout = 3000,
): Promise<T> {
    const end = performance.now() + timeout;

    do {
        const value = await predicate();

        if (value !== undefined) {
            return value;
        }

        await sleep(15);
    } while (performance.now() < end);

    throw new Error("Timed out waiting for the test condition");
}
