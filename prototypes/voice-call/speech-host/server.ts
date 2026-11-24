import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { join } from "node:path";
import { MIMEType } from "node:util";
import { sentences, SPEECH_RATE, validateRawPcm, wavHeader } from "./audio.ts";
import { CATALOG, DEFAULT_ASR, modelBytes, type LocalModel } from "./catalog.ts";
import { LocalEngine, type Work } from "./engine.ts";
import { errorBody, errorMessage, HttpError } from "./errors.ts";
import { ModelStore } from "./model-store.ts";
import { SHERPA_EXECUTION_PROVIDER } from "./provider.ts";
import { proxyAudio, readUpstreams } from "./upstream.ts";
import pkg from "./package.json" with { type: "json" };

const LOOPBACK = "127.0.0.1";
const JSON_LIMIT = 64 * 1024;
const AUDIO_LIMIT = 25 * 1024 * 1024;

function invalid(message: string): HttpError {
    return new HttpError(400, "invalid_request", message);
}

function missingModel(model: string): HttpError {
    return new HttpError(404, "model_not_found", `Unknown model: ${model}`);
}

function methodModel(model: LocalModel, task: LocalModel["task"]): void {
    if (model.task !== task) {
        throw invalid(`${model.id} does not support ${task}`);
    }
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
    response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
    response.end(JSON.stringify(body));
}

function mime(request: IncomingMessage): MIMEType {
    try {
        return new MIMEType(request.headers["content-type"] ?? "");
    } catch {
        throw new HttpError(415, "unsupported_content_type", "Supply a supported Content-Type");
    }
}

async function readBody(request: IncomingMessage, limit: number): Promise<Buffer<ArrayBuffer>> {
    const tooLarge = () =>
        new HttpError(413, "body_too_large", `Request body exceeds ${limit} bytes`);

    if (Number(request.headers["content-length"]) > limit) {
        throw tooLarge();
    }

    const chunks: Buffer[] = [];
    let length = 0;

    for await (const chunk of request.iterator({
        destroyOnReturn: false,
    }) as AsyncIterable<Buffer>) {
        length += chunk.length;

        if (length > limit) {
            throw tooLarge();
        }

        chunks.push(chunk);
    }

    return Buffer.concat(chunks, length);
}

function jsonObject(body: Buffer): Record<string, unknown> {
    let value: unknown;

    try {
        value = JSON.parse(body.toString("utf8"));
    } catch {
        throw invalid("Invalid JSON body");
    }

    if (!value || typeof value !== "object" || Array.isArray(value)) {
        throw invalid("Expected a JSON object");
    }

    return value as Record<string, unknown>;
}

function modelId(value: unknown): string {
    if (typeof value !== "string" || !value.trim()) {
        throw invalid("Supply a model id");
    }

    return value;
}

async function form(request: IncomingMessage, body: Buffer<ArrayBuffer>): Promise<FormData> {
    try {
        return await new Response(body, {
            headers: { "content-type": request.headers["content-type"]! },
        }).formData();
    } catch {
        throw invalid("Invalid multipart form data");
    }
}

async function writeChunk(
    response: ServerResponse,
    chunk: Uint8Array,
    signal: AbortSignal,
): Promise<void> {
    signal.throwIfAborted();

    if (!response.write(chunk)) {
        await once(response, "drain", { signal });
    }
}

function sendEvent(response: ServerResponse, event: string, data: unknown): void {
    if (!response.headersSent) {
        response.writeHead(200, {
            "content-type": "text/event-stream; charset=utf-8",
            "cache-control": "no-cache",
            "x-accel-buffering": "no",
        });
    }

    response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function publicError(error: unknown): HttpError {
    return error instanceof HttpError
        ? error
        : new HttpError(500, "host_error", errorMessage(error));
}

export type HostOptions = {
    dataDir: string;
    port?: number;
    idleMs?: number;
    configFile?: string;
    // Test the real HTTP and scheduling layers without loading a native model.
    workerUrl?: URL;
    catalog?: readonly LocalModel[];
};

export async function startSpeechHost(options: HostOptions) {
    const catalog = options.catalog ?? CATALOG;
    const models = new Map(catalog.map((model) => [model.id, model]));
    const store = new ModelStore(options.dataDir);
    const [upstreamList] = await Promise.all([
        readUpstreams(
            options.configFile ?? join(options.dataDir, "speech", "speech-host.json"),
            !options.configFile,
            [...models.keys()],
        ),
        store.scan(catalog),
    ]);
    const upstream = new Map(upstreamList.map((entry) => [entry.id, entry]));
    const idleMs = options.idleMs ?? 600_000;
    const local = {
        speech: new LocalEngine(idleMs, options.workerUrl),
        transcription: new LocalEngine(idleMs, options.workerUrl),
    };

    async function route(request: IncomingMessage, response: ServerResponse, signal: AbortSignal) {
        const host = request.headers.host ?? "";

        if (
            !/^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(host) ||
            (request.headers.origin && request.headers.origin !== `http://${host}`)
        ) {
            throw new HttpError(
                403,
                "local_only",
                "Use the loopback address and do not send a cross-origin request",
            );
        }

        const url = new URL(request.url ?? "/", `http://${LOOPBACK}`);
        const path = url.pathname;
        const method = request.method;

        if (method === "GET" && path === "/health") {
            const loaded = [local.speech.loadedModel, local.transcription.loadedModel];
            const engines = ["sherpa-tts", "sherpa-asr"].map((id, index) => ({
                id,
                type: "sherpa-onnx-node",
                device: SHERPA_EXECUTION_PROVIDER,
                loadedModels: loaded[index] ? [loaded[index]] : [],
            }));

            return sendJson(response, 200, {
                ok: true,
                version: pkg.version,
                engines: [
                    ...engines,
                    ...upstreamList.map(({ id }) => ({
                        id,
                        type: "upstream",
                        device: "remote",
                        loadedModels: [],
                    })),
                ],
                loadedModels: loaded.flatMap((model) => (model ? [model.id] : [])),
            });
        }

        if (method === "GET" && path === "/v1/models") {
            const ids = [
                ...catalog.filter(({ id }) => store.has(id)).map(({ id }) => id),
                ...upstream.keys(),
            ];

            return sendJson(response, 200, {
                object: "list",
                data: ids.map((id) => ({
                    id,
                    object: "model",
                    created: 0,
                    owned_by: upstream.has(id) ? "upstream" : "local",
                })),
            });
        }

        if (method === "GET" && path === "/v1/speech/catalog") {
            return sendJson(response, 200, {
                data: [
                    ...catalog.map((model) => ({
                        id: model.id,
                        name: model.name,
                        family: model.family,
                        languages: model.languages,
                        task: model.task,
                        assets: model.assets,
                        type: "sherpa-onnx-node",
                        device: SHERPA_EXECUTION_PROVIDER,
                        installed: store.has(model.id),
                        downloadable: true,
                        bytes: modelBytes(model),
                    })),
                    ...upstreamList.map(({ id }) => ({
                        id,
                        type: "upstream",
                        device: "remote",
                        installed: true,
                        downloadable: false,
                    })),
                ],
            });
        }

        const management = /^\/v1\/speech\/models\/([^/]+)(\/download)?$/.exec(path);

        if (
            management &&
            ((method === "POST" && management[2]) || (method === "DELETE" && !management[2]))
        ) {
            let id: string;

            try {
                id = decodeURIComponent(management[1]);
            } catch {
                throw invalid("Invalid model id in path");
            }

            const model = models.get(id);

            if (!model) {
                if (upstream.has(id)) {
                    throw invalid("Upstream models are managed by their provider");
                }

                throw missingModel(id);
            }

            if (method === "DELETE") {
                await store.remove(model, () => local[model.task].unload(id));

                return sendJson(response, 200, { id, object: "model", deleted: true });
            }

            try {
                await store.install(model, signal, (progress) =>
                    sendEvent(response, "progress", progress),
                );
                signal.throwIfAborted();
                sendEvent(response, "done", { id, installed: true });
            } catch (error) {
                if (!response.headersSent || signal.aborted) {
                    throw error;
                }

                sendEvent(response, "error", errorBody(publicError(error)));
            }

            return response.end();
        }

        if (method === "POST" && path === "/v1/audio/speech") {
            if (mime(request).essence !== "application/json") {
                throw new HttpError(
                    415,
                    "unsupported_content_type",
                    "Speech expects application/json",
                );
            }

            const body = await readBody(request, JSON_LIMIT);
            const payload = jsonObject(body);
            const id = modelId(payload.model);
            const remote = upstream.get(id);

            if (remote) {
                return proxyAudio(
                    remote,
                    "/audio/speech",
                    url.search,
                    request,
                    response,
                    body,
                    signal,
                );
            }

            const model = models.get(id);

            if (!model) {
                throw missingModel(id);
            }

            methodModel(model, "speech");
            const { input, voice, speed = 1, response_format: format = "pcm" } = payload;

            if (typeof input !== "string" || !input.trim() || input.length > 4096) {
                throw invalid("input must have 1 to 4096 characters");
            }

            if (typeof voice !== "string" || (voice !== "default" && !/^\d{1,3}$/.test(voice))) {
                throw invalid('voice must be "default" or a string with a numeric speaker id');
            }

            if (typeof speed !== "number" || !(speed >= 0.25 && speed <= 4)) {
                throw invalid("speed must be a number from 0.25 to 4");
            }

            if (format !== "pcm" && format !== "wav") {
                throw invalid('response_format must be "pcm" or "wav" for local speech');
            }

            const sid = voice === "default" ? 0 : Number(voice);
            const directory = store.directory(id);

            return local.speech.run(model, directory, signal, async (call, loaded) => {
                if (sid >= (loaded.numSpeakers ?? 0)) {
                    throw invalid(
                        `This voice must be in the range 0 to ${(loaded.numSpeakers ?? 1) - 1}`,
                    );
                }

                const wav: Uint8Array[] = [];
                let size = 0;

                for (const text of sentences(input)) {
                    const answer = await call({ kind: "speech", text, sid, speed });

                    if (answer.kind !== "speech") {
                        throw new Error("Invalid speech worker reply");
                    }

                    const pcm = answer.pcm;

                    if (!pcm.length) {
                        continue;
                    }

                    if (format === "wav") {
                        wav.push(pcm);
                        size += pcm.byteLength;
                    } else {
                        if (!response.headersSent) {
                            response.writeHead(200, {
                                "content-type": `audio/pcm; rate=${SPEECH_RATE}`,
                            });
                        }

                        await writeChunk(response, pcm, signal);
                    }
                }

                if (format === "wav" && size > 0) {
                    response.writeHead(200, {
                        "content-type": "audio/wav",
                        "content-length": size + 44,
                    });
                    await writeChunk(response, wavHeader(size), signal);

                    for (const pcm of wav) {
                        await writeChunk(response, pcm, signal);
                    }
                }

                if (!response.headersSent) {
                    throw invalid("No speech could be synthesized from input");
                }

                response.end();
            });
        }

        if (method === "POST" && path === "/v1/audio/transcriptions") {
            const contentType = mime(request);
            const raw = contentType.essence === "audio/pcm";

            if (!raw && contentType.essence !== "multipart/form-data") {
                throw new HttpError(
                    415,
                    "unsupported_content_type",
                    "Use multipart/form-data or audio/pcm;rate=16000",
                );
            }

            const body = await readBody(request, AUDIO_LIMIT);
            const fields = raw ? undefined : await form(request, body);
            const id = modelId(
                raw ? (url.searchParams.get("model") ?? DEFAULT_ASR) : fields?.get("model"),
            );
            const remote = upstream.get(id);

            if (remote) {
                return proxyAudio(
                    remote,
                    "/audio/transcriptions",
                    url.search,
                    request,
                    response,
                    body,
                    signal,
                );
            }

            const model = models.get(id);

            if (!model) {
                throw missingModel(id);
            }

            methodModel(model, "transcription");
            const language = raw ? url.searchParams.get("language") : fields?.get("language");

            if (
                language != null &&
                (typeof language !== "string" || !/^[a-z]{2}$/i.test(language))
            ) {
                throw invalid("language must be an ISO 639-1 code");
            }

            let work: Work;

            if (raw) {
                if (contentType.params.get("rate") !== "16000") {
                    throw new HttpError(
                        415,
                        "unsupported_content_type",
                        "Raw PCM must use rate=16000",
                    );
                }

                validateRawPcm(body);
                work = { kind: "transcription", format: "pcm", bytes: body };
            } else {
                const file = fields?.get("file");

                if (!(file instanceof Blob) || !file.size) {
                    throw invalid("Supply a nonempty audio file");
                }

                work = {
                    kind: "transcription",
                    format: "wav",
                    bytes: new Uint8Array(await file.arrayBuffer()),
                };
            }

            const directory = store.directory(id);

            return local.transcription.run(model, directory, signal, async (call) => {
                const answer = await call(work);

                if (answer.kind !== "transcription") {
                    throw new Error("Invalid transcription worker reply");
                }

                sendJson(response, 200, { text: answer.text });
            });
        }

        throw new HttpError(404, "not_found", "No such speech host route");
    }

    const requests = new Set<Promise<unknown>>();
    const server = createServer((request, response) => {
        const controller = new AbortController();
        const { signal } = controller;

        response.once("close", () => {
            if (!response.writableFinished) {
                controller.abort();
            }
        });
        request.once("error", () => controller.abort());
        const task = route(request, response, signal)
            .catch((error) => {
                if (signal.aborted) {
                    return;
                }

                if (response.headersSent) {
                    response.destroy();
                } else {
                    const http = publicError(error);

                    if (!request.complete) {
                        // Do not keep uploading a rejected body on a reused connection.
                        response.setHeader("connection", "close");
                    }

                    sendJson(response, http.status, errorBody(http));
                }
            })
            .finally(() => {
                requests.delete(task);
            });

        requests.add(task);
    });

    server.listen({ host: LOOPBACK, port: options.port ?? 7843 });
    await once(server, "listening");
    const address = server.address();

    if (!address || typeof address === "string") {
        throw new Error("Speech host did not bind to a TCP port");
    }

    let closing: Promise<void> | undefined;

    return {
        url: `http://${LOOPBACK}:${address.port}`,
        close() {
            return (closing ??= (async () => {
                const closed = new Promise<void>((resolve, reject) => {
                    server.close((error) => (error ? reject(error) : resolve()));
                });

                server.closeAllConnections();
                await Promise.all([closed, local.speech.close(), local.transcription.close()]);
                await Promise.allSettled(requests);
            })());
        },
    };
}
