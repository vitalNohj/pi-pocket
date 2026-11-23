/**
 * PROTOTYPE, throwaway: a voice call page (mic, Silero VAD, Smart Turn, speech-to-text, a fast talker model, Kokoro voice) to test how fast a voice call feels.
 *
 * The speech models run in the browser (downloaded from Hugging Face and jsDelivr). This server part records timings
 * and streams the talker's reply from the codex-lb provider in ~/.pi/agent/models.json, so the key stays on the server.
 * Source: /home/nohj/pi-pocket-voice/prototypes/voice-call (branch feat/voice-calls).
 */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFile, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { defineExtension, GenerationTask, hook, ToolTask } from "@earendil-works/pi-durable";
import type { Host, Web } from "./_pocket.d.ts";

const PROVIDER = "codex-lb";
const CACHE_DIR = "/home/nohj/.cache/voice-call-proto";
const PREFS_DIR = join(CACHE_DIR, "prefs");
const PREFS_LIMIT = 20 * 1024;
const run = promisify(execFile);

interface Provider {
    baseUrl: string;
    key: string;
    models: string[];
}

/** The provider as Pi has it: its address, its key (a `!command` runs), and its models. */
async function provider(): Promise<Provider> {
    const config = JSON.parse(await readFile(join(homedir(), ".pi/agent/models.json"), "utf8")) as {
        providers: Record<string, { baseUrl: string; apiKey: string; models: { id: string }[] }>;
    };
    const found = config.providers[PROVIDER];

    if (found === undefined) {
        throw new Error(`No provider ${PROVIDER} in ~/.pi/agent/models.json`);
    }

    let key = found.apiKey;

    if (key.startsWith("!")) {
        key = (await run("/bin/bash", ["-c", key.slice(1)])).stdout.trim();
    }

    return { baseUrl: found.baseUrl, key, models: found.models.map((each) => each.id) };
}

/** The provider, read once a minute at most: its key comes from a command that can be slow. */
let providerCache: { at: number; value: Promise<Provider> } | null = null;

function cachedProvider(): Promise<Provider> {
    if (providerCache === null || Date.now() - providerCache.at > 60_000) {
        const value = provider();

        providerCache = { at: Date.now(), value };
        value.catch(() => {
            providerCache = null;
        });
    }

    return providerCache.value;
}

type Message = { role: "system" | "user" | "assistant"; content: string };

/** A short line for a tool call: its name and its main argument. */
function callLine(name: string, args: unknown): string {
    const a = (args ?? {}) as Record<string, unknown>;
    const main = [a.command, a.path, a.query, a.url, a.name, a.action, a.code]
        .find((value) => typeof value === "string" && value !== "") as string | undefined;
    const text = main ?? JSON.stringify(a);

    return `${name}: ${text.replace(/\s+/g, " ").slice(0, 160)}`;
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);

export default function createVoiceCallProto(host: Host, web: Web) {
    web.client("voice-call-proto");

    // ---------- the link to the session: who is in a call with which session ----------

    /** Session id -> the people in a call with it, and how to stop their approval watch. */
    const calls = new Map<number, Map<string, () => void>>();

    function stopCall(session: number, userId: string) {
        const people = calls.get(session);
        people?.get(userId)?.();
        people?.delete(userId);
        if (people?.size === 0) calls.delete(session);
    }

    /** What the session's agent did, to the tabs of each person in a call with it. Small: the talker reads it. */
    function tell(session: number, update: Record<string, unknown>) {
        const people = calls.get(session);
        if (people === undefined) return;
        for (const userId of people.keys()) {
            web.send("thinker", { session, at: Date.now(), ...update }, { to: userId });
        }
    }

    web.route("POST", "call", async (request) => {
        const session = Number(request.body.session);
        const active = request.body.active === true;
        const userId = request.user.id;

        if (!active) {
            stopCall(session, userId);
            return { active: false };
        }

        if (!request.sessions().some((each) => each.id === session)) {
            throw web.error(404, "No such session");
        }

        stopCall(session, userId);
        let stopApprovals = () => {};
        try {
            const source = session as unknown as Parameters<typeof host.pendingApprovals.list>[0];
            const offCreated = host.pendingApprovals.on(source, "created", (approval) => {
                tell(session, { kind: "approval", tool: approval.tool, text: approval.summary });
            });
            const offResolved = host.pendingApprovals.on(source, "resolved", (approval) => {
                tell(session, { kind: "approved", tool: approval.tool, outcome: approval.outcome });
            });
            stopApprovals = () => {
                offCreated();
                offResolved();
            };
        } catch {
            // No approval events here (an older server, or nobody Pi works for yet): the call goes on without them.
        }

        let people = calls.get(session);
        if (people === undefined) calls.set(session, (people = new Map()));
        people.set(userId, stopApprovals);

        return { active: true };
    });

    web.onDispose(() => {
        for (const [session, people] of calls) {
            for (const userId of [...people.keys()]) stopCall(session, userId);
        }
    });

    web.onDispose(
        host.on("run.started", ({ conversationId, session }) => {
            if (conversationId === session) tell(session, { kind: "started" });
        }),
    );
    web.onDispose(
        host.on("run.ended", ({ conversationId, session, outcome, failure }) => {
            if (conversationId === session) tell(session, { kind: "ended", outcome, text: failure ?? "" });
        }),
    );

    web.route("GET", "models", async () => (await provider()).models);

    function prefsPath(id: string): string {
        if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) {
            throw web.error(400, "Invalid person ID");
        }

        return join(PREFS_DIR, `${id}.json`);
    }

    web.route("GET", "prefs", async ({ user }) => {
        const path = prefsPath(user.id);

        try {
            return JSON.parse(await readFile(path, "utf8"));
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") {
                return {};
            }

            throw error;
        }
    });

    web.route("PUT", "prefs", async ({ body, user }) => {
        const path = prefsPath(user.id);

        if (body === null || typeof body !== "object" || Array.isArray(body)) {
            throw web.error(400, "Settings must be a JSON object");
        }

        const json = JSON.stringify(body);

        if (Buffer.byteLength(json) > PREFS_LIMIT) {
            throw web.error(413, "Settings body is more than 20 KB");
        }

        await mkdir(PREFS_DIR, { recursive: true, mode: 0o700 });
        const temp = join(PREFS_DIR, `.${user.id}.${randomUUID()}.tmp`);

        try {
            await writeFile(temp, json, { flag: "wx", mode: 0o600 });
            await rename(temp, path);
        } catch (error) {
            await rm(temp, { force: true }).catch(() => {});
            throw error;
        }
    });

    web.route("POST", "timings", async ({ body, user }) => {
        if (JSON.stringify(body).length > 20 * 1024) {
            throw web.error(413, "Timings body is more than 20 KB");
        }

        const line = JSON.stringify({ at: new Date().toISOString(), user: user.name ?? user.id, ...body });

        await mkdir(CACHE_DIR, { recursive: true });
        await appendFile(join(CACHE_DIR, "runs.jsonl"), line + "\n");
    });

    // Streams one talker reply. The words go to the asking person's tabs as `delta` events, a few at a time; the
    // route answers with the whole text when it is done, so the page can add any words whose event came late.
    web.route("POST", "talk", async ({ body, user, signal }) => {
        const handlerAt = Date.now();
        const { id, model, messages, max_tokens, thinking, sentAt } = body as {
            id?: unknown;
            model?: unknown;
            messages?: unknown;
            max_tokens?: unknown;
            thinking?: unknown;
            sentAt?: unknown;
        };
        const effort = typeof thinking === "string" && ["none", "minimal", "low", "medium", "high"].includes(thinking)
            ? thinking
            : undefined;

        if (typeof id !== "string" || typeof model !== "string" || !Array.isArray(messages)) {
            throw web.error(400, "id, model, and messages are needed");
        }

        const t0 = Date.now();
        const p = await cachedProvider();
        const tProvider = Date.now();
        const sent = messages as Message[];
        const system = sent[0]?.role === "system" ? sent[0] : null;
        const history = (system ? sent.slice(1) : sent).slice(-40);
        const upstream = await fetch(`${p.baseUrl}/chat/completions`, {
            method: "POST",
            signal,
            headers: { authorization: `Bearer ${p.key}`, "content-type": "application/json" },
            body: JSON.stringify({
                model,
                messages: system ? [system, ...history] : history,
                stream: true,
                max_tokens: typeof max_tokens === "number" ? Math.min(max_tokens, 1000) : 300,
                ...(effort === undefined ? {} : { reasoning_effort: effort }),
            }),
        });

        if (!upstream.ok || upstream.body === null) {
            throw web.error(502, `The talker answered ${upstream.status}: ${(await upstream.text()).slice(0, 300)}`);
        }

        const tHeaders = Date.now();
        let tFirst = 0;
        let text = "";
        let unsent = "";
        let buffer = "";
        let last = 0;
        const flush = () => {
            if (unsent !== "") {
                if (tFirst === 0) {
                    tFirst = Date.now();
                }

                web.send("delta", { id, text: unsent }, { to: user.id });
                unsent = "";
            }

            last = Date.now();
        };
        const decoder = new TextDecoder();

        for await (const chunk of upstream.body as unknown as AsyncIterable<Uint8Array>) {
            buffer += decoder.decode(chunk, { stream: true });

            let newline: number;

            while ((newline = buffer.indexOf("\n")) >= 0) {
                const line = buffer.slice(0, newline).trim();

                buffer = buffer.slice(newline + 1);

                if (!line.startsWith("data:") || line === "data: [DONE]") {
                    continue;
                }

                try {
                    const delta = (
                        JSON.parse(line.slice(5)) as { choices?: { delta?: { content?: string } }[] }
                    ).choices?.[0]?.delta?.content;

                    if (delta) {
                        text += delta;
                        unsent += delta;
                    }
                } catch {
                    // A line that is not JSON: skip it.
                }
            }

            // The first words go at once; after that, at most one event each 40 ms.
            if (unsent !== "" && (last === 0 || Date.now() - last >= 40)) {
                flush();
            }
        }

        flush();

        // Where the time went on the server: reading the provider, the provider's answer, its first words, the end.
        // `reached`: from the page's send to this handler, by the two clocks (so only roughly): time in the browser,
        // the network, the proxy, and Pi Pocket's own checks before the handler runs.
        const server = {
            reached: typeof sentAt === "number" ? handlerAt - sentAt : null,
            provider: tProvider - t0,
            headers: tHeaders - t0,
            firstDelta: tFirst ? tFirst - t0 : null,
            done: Date.now() - t0,
            effort: effort ?? "default",
        };

        return { text, server };
    });

    // Each answer and tool result of a session in a call goes to the talker. Only the session itself, not its subagents.
    const inCall = (id: unknown) => calls.has(Number(id));

    return defineExtension({
        name: "voice-call-proto",
        hooks: [
            hook(GenerationTask, {
                afterResponse: (message, api) => {
                    if (!inCall(api.conversationId)) return;
                    const session = Number(api.conversationId);
                    const toolCalls = message.content.filter((part) => part.type === "toolCall");
                    for (const part of message.content) {
                        if (part.type === "thinking" && !part.redacted && part.thinking.trim() !== "") {
                            tell(session, { kind: "thinking", text: clip(part.thinking.trim(), 700) });
                        }
                    }
                    const text = message.content
                        .filter((part) => part.type === "text")
                        .map((part) => (part as { text: string }).text)
                        .join("\n")
                        .trim();
                    if (text !== "") {
                        // No tool calls: the final answer of this run. Else words it said on the way.
                        tell(session, { kind: toolCalls.length === 0 ? "answer" : "note", text: clip(text, toolCalls.length === 0 ? 4000 : 700) });
                    }
                    for (const call of toolCalls) {
                        const each = call as { name: string; arguments: unknown };
                        tell(session, { kind: "tool", text: callLine(each.name, each.arguments) });
                    }
                    if (message.stopReason === "error") {
                        tell(session, { kind: "error", text: clip(String(message.errorMessage ?? ""), 300) });
                    }
                },
            }),
            hook(ToolTask, {
                afterTool: (call, result, api) => {
                    if (call.parent !== undefined || !inCall(api.conversationId)) return undefined;
                    const text = (result.output ?? [])
                        .map((part) => (part.type === "text" ? part.text : ""))
                        .join("\n")
                        .trim();
                    tell(Number(api.conversationId), {
                        kind: "result",
                        tool: call.name,
                        error: result.isError === true,
                        text: clip(text, 400),
                    });
                    return undefined;
                },
            }),
        ],
    });
}
