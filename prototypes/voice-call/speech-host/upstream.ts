import { readFile } from "node:fs/promises";
import {
    request as httpRequest,
    type IncomingHttpHeaders,
    type IncomingMessage,
    type ServerResponse,
} from "node:http";
import { request as httpsRequest } from "node:https";
import { pipeline } from "node:stream/promises";
import { errorMessage, HttpError } from "./errors.ts";

export type Upstream = { id: string; baseUrl: string; apiKeyEnv?: string };

export async function readUpstreams(
    file: string,
    optional: boolean,
    reservedIds: readonly string[],
): Promise<Upstream[]> {
    let text: string;

    try {
        text = await readFile(file, "utf8");
    } catch (error) {
        if (optional && (error as NodeJS.ErrnoException).code === "ENOENT") {
            return [];
        }

        throw error;
    }

    const value = JSON.parse(text) as { upstream?: unknown } | null;

    if (!value || !Array.isArray(value.upstream)) {
        throw new Error(`${file}: expected an upstream array`);
    }

    const ids = new Set(reservedIds);

    return value.upstream.map((entry: Partial<Upstream> | null, index) => {
        const where = `${file}: upstream[${index}]`;

        if (!entry || typeof entry.id !== "string" || !entry.id.trim() || ids.has(entry.id)) {
            throw new Error(`${where} must have a unique model id`);
        }

        const url = typeof entry.baseUrl === "string" ? URL.parse(entry.baseUrl) : null;

        if (
            !url ||
            !["http:", "https:"].includes(url.protocol) ||
            url.username ||
            url.password ||
            url.search ||
            url.hash
        ) {
            throw new Error(
                `${where} must have an HTTP(S) baseUrl without credentials, query or fragment`,
            );
        }

        if (
            entry.apiKeyEnv !== undefined &&
            (typeof entry.apiKeyEnv !== "string" ||
                !/^[A-Za-z_][A-Za-z_0-9]*$/.test(entry.apiKeyEnv))
        ) {
            throw new Error(`${where}: apiKeyEnv must be an environment variable name`);
        }

        ids.add(entry.id);

        return { id: entry.id, baseUrl: url.href, apiKeyEnv: entry.apiKeyEnv };
    });
}

function endToEnd(headers: IncomingHttpHeaders): IncomingHttpHeaders {
    const omit = new Set([
        "connection",
        "keep-alive",
        "proxy-connection",
        "proxy-authenticate",
        "proxy-authorization",
        "te",
        "trailer",
        "transfer-encoding",
        "upgrade",
        ...(headers.connection
            ?.toLowerCase()
            .split(",")
            .map((name) => name.trim()) ?? []),
    ]);

    return Object.fromEntries(Object.entries(headers).filter(([name]) => !omit.has(name)));
}

export async function proxyAudio(
    upstream: Upstream,
    path: "/audio/speech" | "/audio/transcriptions",
    search: string,
    request: IncomingMessage,
    response: ServerResponse,
    body: Buffer,
    signal: AbortSignal,
): Promise<void> {
    const url = new URL(upstream.baseUrl);
    const headers = endToEnd(request.headers);

    url.pathname = url.pathname.replace(/\/+$/, "") + path;
    url.search = search;
    delete headers.host;
    delete headers.expect; // Node already accepted and read the request body.
    headers["content-length"] = String(body.length);

    if (upstream.apiKeyEnv) {
        const key = process.env[upstream.apiKeyEnv];

        if (!key) {
            throw new HttpError(
                502,
                "upstream_not_configured",
                `Set ${upstream.apiKeyEnv} for ${upstream.id}`,
            );
        }

        headers.authorization = `Bearer ${key}`;
    }

    const send = url.protocol === "https:" ? httpsRequest : httpRequest;
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(120_000)]);
    let reply: IncomingMessage;

    try {
        reply = await new Promise<IncomingMessage>((resolve, reject) => {
            const outgoing = send(url, { method: "POST", headers, signal: deadline }, resolve);

            outgoing.on("error", reject);
            outgoing.end(body);
        });
    } catch (error) {
        throw new HttpError(502, "upstream_failed", `${upstream.id}: ${errorMessage(error)}`);
    }

    // Preserve the response status and wire bytes. Do not decode gzip or buffer the response.
    response.writeHead(reply.statusCode ?? 502, endToEnd(reply.headers));
    await pipeline(reply, response, { signal: deadline });
}
