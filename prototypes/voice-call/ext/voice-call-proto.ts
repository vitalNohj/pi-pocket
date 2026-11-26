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
import { join, relative } from "node:path";
import { promisify } from "node:util";
import { defineExtension, GenerationTask, hook, ToolTask } from "@earendil-works/pi-durable";
import type { Host, Web } from "./_pocket.d.ts";

const PROVIDER = "codex-lb";

/** A side task's brief when it shares the main session's folder (no git there). As sharedFolder in src/forks.js. */
function sharedFolderBrief(message: string): string {
    return message
        .replace("You work in your own git worktree. ", "You share the folder with the main session (no git here): touch only the files your task needs. ")
        .replace("commit it on your branch. Do not merge it.", "leave it there.")
        .replace(" Say the branch is ready to merge only when you committed a change.", "");
}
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

type ToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };
type Message =
    | { role: "system" | "user"; content: string }
    | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
    | { role: "tool"; tool_call_id: string; content: string };

// ---------- the talker's tools ----------
// The talker is the session's voice. It reaches the session only through these tools: with no tool call, nothing the
// person says goes to the session. The code, not the model, does each action.

const fn = (name: string, description: string, properties: Record<string, unknown> = {}, required: string[] = []) => ({
    type: "function" as const,
    function: { name, description, parameters: { type: "object", properties, required, additionalProperties: false } },
});
const desc = (description: string) => ({ type: "string", description });

export const TALKER_TOOLS = [
    // Look: no change to the session.
    fn("session_status", "What the session's agent is doing now: working or idle, for how long, its last steps, and what waits in the queue. Use when the user asks how it is going."),
    fn("recent_updates", "The session's last final answer in full, and its last steps. Use when the user asks what exactly the agent said or did."),
    fn("changes", "The files changed in the session's folder (git status and a short diff summary). Use when the user asks what changed."),
    fn("read", "Read a file in the session's folder, or list a folder. For a quick look at the code; a deep question goes to ask.",
        {
            path: desc("The path, relative to the session's folder."),
            from_line: { type: "integer", description: "The first line to read (1 when not given). At most 200 lines come back." },
        }, ["path"]),
    fn("search", "Search the session's folder for text (a regular expression). Gives file, line, and the line. For finding where something is.",
        {
            pattern: desc("What to find: plain words or an extended regular expression."),
            path: desc("A sub-folder or file to search in, relative to the session's folder. The whole folder when not given."),
        }, ["pattern"]),
    // Do: the code picks where the work runs (the main session, or a fork beside it). The talker only says what.
    fn("do_task", "Get work done. The default for any request. The main session takes its current work or starts work when idle. Other work can run beside it or wait in a queue.",
        {
            task: desc("The task, complete and clear, in the user's words where possible. Join a request said over several turns."),
            part_of_current_work: { type: "boolean", description: "True when it changes, corrects, or adds to the work going on now (\"use Kokoro instead\", \"also add a test for it\"). False for a separate task." },
        }, ["task", "part_of_current_work"]),
    fn("ask", "A question about the work, the code, or the world. It is answered beside the main session, which is not interrupted; the answer comes back to you.",
        {
            question: desc("The question, complete and clear."),
            about: { type: "string", enum: ["work", "code", "web"], description: "work: why or how the session did something; code: find something in the code; web: look it up online." },
        }, ["question", "about"]),
    fn("stop", "Stop work. Never in the same turn the user first asks: first say what you will stop and ask; call it only when the user's last words are a clear yes to that question.",
        {
            which: { type: "string", enum: ["main", "forks", "all"], description: "main: the main session; forks: the side tasks; all: both." },
            confirmed: { type: "boolean", description: "True only when the user's last words are a clear yes to your question to stop." },
        }, ["which", "confirmed"]),
    fn("note", "Keep something for the main session that must not interrupt it: a by-the-way, a preference, a later idea. Notes go to it together when it finishes its current work, or when the call ends.",
        { note: desc("The note.") }, ["note"]),
    // Call and screen.
    fn("show", "Open something on the user's screen, when it is better seen than heard.",
        { what: { type: "string", enum: ["session", "changes", "files"], description: "session: the session's conversation; changes: its diff; files: its files." } }, ["what"]),
    fn("end_call", "End the call. Only when the user clearly ends the call (\"bye\", \"that's all, hang up\"), not for a thank you or a pause. Say a short goodbye with it."),
];

// The same tools when the talker picks where work goes (the routing setting "model"): do_task names a place. The list
// of places comes in the user's turn, as [work]. The tool result says if a new side task must wait.
export const TALKER_TOOLS_PICK = TALKER_TOOLS.map((tool) => tool.function.name !== "do_task" ? tool : fn("do_task",
    "Get work done. The default for any request. You pick where it goes, from the [work] list in the user's turn.",
    {
        task: desc("The task, complete and clear, in the user's words where possible. Join a request said over several turns."),
        where: desc("main_now: into the main session's current work, at its next step (it changes or adds to that work). " +
            "main_next: the main session, after its current work (at once when it is idle). " +
            "new_side_task: separate work, in a side task beside the main session. " +
            "side:<id>: an open side task from [work], for work that belongs with it."),
    }, ["task", "where"]));
const TOOL_NAMES = new Set(TALKER_TOOLS.map((each) => each.function.name));

/** The longest a read or search answer may be: the talker reads it every turn after. */
const LOOK_LIMIT = 6000;

/** A path inside the session's folder, or null when it leaves it (`..`, an absolute path elsewhere, a link out). */
async function inside(root: string, path: string): Promise<string | null> {
    const { realpath } = await import("node:fs/promises");
    const { resolve, sep } = await import("node:path");
    try {
        const top = await realpath(root);
        const real = await realpath(resolve(top, path || "."));
        return real === top || real.startsWith(top + sep) ? real : null;
    } catch {
        return null;
    }
}

/** Only the message shapes the talker may send, so a page cannot send the provider anything else. */
function cleanMessages(list: unknown[]): Message[] {
    const out: Message[] = [];
    for (const raw of list) {
        const m = raw as Record<string, unknown>;
        if ((m.role === "system" || m.role === "user") && typeof m.content === "string") {
            out.push({ role: m.role, content: m.content });
        } else if (m.role === "assistant") {
            const calls = Array.isArray(m.tool_calls)
                ? (m.tool_calls as ToolCall[])
                    .filter((c) => typeof c?.id === "string" && TOOL_NAMES.has(c.function?.name) && typeof c.function?.arguments === "string")
                    .map((c) => ({ id: c.id, type: "function" as const, function: { name: c.function.name, arguments: c.function.arguments } }))
                : [];
            out.push({ role: "assistant", content: typeof m.content === "string" ? m.content : null, ...(calls.length ? { tool_calls: calls } : {}) });
        } else if (m.role === "tool" && typeof m.tool_call_id === "string" && typeof m.content === "string") {
            out.push({ role: "tool", tool_call_id: m.tool_call_id, content: m.content.slice(0, 8000) });
        }
    }
    return out;
}

/** A short line for a tool call: its name and its main argument. */
function callLine(name: string, args: unknown): string {
    const a = (args ?? {}) as Record<string, unknown>;
    const main = [a.command, a.path, a.query, a.url, a.name, a.action, a.code]
        .find((value) => typeof value === "string" && value !== "") as string | undefined;
    const text = main ?? JSON.stringify(a);

    return `${name}: ${text.replace(/\s+/g, " ").slice(0, 160)}`;
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);

function limit(name: string, fallback: number): number {
    const raw = process.env[name]?.trim();
    return raw && /^\d+$/.test(raw) && Number.isSafeInteger(Number(raw)) ? Number(raw) : fallback;
}

const FORK_CAP = limit("VCP_FORK_CAP", 3);
const VCP_MAX_SIDE_SESSIONS = limit("VCP_MAX_SIDE_SESSIONS", FORK_CAP);
const SHARED_QUEUE = process.env.VCP_QUEUE === "1";

type WorkerKey = number | string; // A new fork uses its task ID until the tab makes the session.
type TaskAction =
    | { fork: { task: string; kind: "task" } }
    | { sendTo: number; send: { text: string; mode: "followUp" | "steer" } };
type TaskDecision = { result?: string; fork?: { task: string; kind: string }; sendTo?: number; send?: { text: string; mode: "followUp" | "steer" } };
type VoiceTask = {
    id: string;
    order: number;
    main: number;
    by: string;
    text: string;
    askedAt: number;
    startedAt: number | null;
    target?: WorkerKey;
    action?: TaskAction;
    claimed?: boolean;
    deadline?: ReturnType<typeof setTimeout>;
};

export default function createVoiceCallProto(host: Host, web: Web) {
    web.client("voice-call-proto");

    // ---------- the link to the session: who is in a call with which session ----------

    /** Session id -> the people in a call with it, and how to stop their approval watch. */
    const calls = new Map<number, Map<string, () => void>>();
    /** Every session's run start, from when the extension loads, so a call knows a run that began before it. */
    const runsSince = new Map<number, number>();
    /** Notes kept for each session during a call; they go to it when its run ends, or when the call ends. */
    const notes = new Map<number, string[]>();
    /** The session's recent steps, for session_status and recent_updates: kept while a call is linked. */
    const recent = new Map<number, { busySince: number | null; steps: string[]; answer: string }>();
    const recentOf = (session: number) => {
        let entry = recent.get(session);
        if (entry === undefined) recent.set(session, (entry = { busySince: null, steps: [], answer: "" }));
        return entry;
    };

    function stopCall(session: number, userId: string) {
        const people = calls.get(session);
        people?.get(userId)?.();
        people?.delete(userId);
        if (people?.size === 0) {
            calls.delete(session);
            recent.delete(session);
        }
    }

    /** What the session's agent did, to the tabs of each person in a call with it. Small: the talker reads it. */
    function tell(session: number, update: Record<string, unknown>) {
        const people = calls.get(session);
        if (people === undefined) return;
        // Kept for session_status and recent_updates.
        const r = recentOf(session);
        const line = `${update.kind}${typeof update.tool === "string" ? ` ${update.tool}` : ""}: ${clip(String(update.text ?? ""), 200)}`;
        // A run that was going when the call started shows itself by its next step.
        if (r.busySince === null && ["thinking", "tool", "result", "note"].includes(String(update.kind))) r.busySince = Date.now();
        if (update.kind === "answer") r.answer = String(update.text ?? "");
        else if (update.kind !== "thinking" && update.kind !== "notes") r.steps = [...r.steps.slice(-29), line];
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
        // A run that began before the call: the page reads the session list's `busy` and sends it.
        recentOf(session).busySince = runsSince.get(session) ?? (request.body.busy === true ? Date.now() : null);

        return { active: true };
    });

    web.onDispose(() => {
        for (const [session, people] of calls) {
            for (const userId of [...people.keys()]) stopCall(session, userId);
        }
    });

    web.onDispose(
        host.on("run.started", ({ conversationId, session }) => {
            if (conversationId !== session) return;
            const at = Date.now();
            runsSince.set(session, at);
            if (calls.has(session)) recentOf(session).busySince = at;
            for (const task of tasks.values()) {
                if (task.target === session && task.claimed) startTask(task, at);
            }
            tell(session, { kind: "started" });
        }),
    );
    web.onDispose(
        host.on("run.ended", ({ conversationId, session, outcome, failure }) => {
            if (conversationId !== session) return;
            const at = Date.now();
            const since = runsSince.get(session);
            runsSince.delete(session);
            if (calls.has(session)) recentOf(session).busySince = null;
            tell(session, { kind: "ended", outcome, text: failure ?? "" });
            // Fresh startup can submit before it returns the new session ID.
            if (since !== undefined && freshStarting > 0) freshEnds.set(session, { since, at, outcome });
            for (const task of tasks.values()) {
                if (task.target === session && task.startedAt !== null) finishTask(task, outcome, at);
            }
            const fork = forks.get(session);
            const retiringMain = retiringForks.get(session);
            retiringForks.delete(session);
            if (fork) fork.given = countGiven(session);
            pump(fork?.session ?? retiringMain ?? session, session);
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

    // Opens the connection to the talker's provider before a reply needs it: the page calls it when the user starts or
    // pauses talking. Node keeps an idle connection only a few seconds, so a reply after a pause would pay a new TLS
    // handshake. At most one at a time, and once in 2 s.
    let warming: Promise<unknown> | null = null;
    let warmedAt = 0;
    web.route("POST", "warm", async () => {
        if (warming === null && Date.now() - warmedAt > 2000) {
            warmedAt = Date.now();
            warming = cachedProvider()
                .then(async (p) => {
                    const res = await fetch(`${p.baseUrl}/models`, {
                        headers: { authorization: `Bearer ${p.key}` },
                        signal: AbortSignal.timeout(5000),
                    });
                    await res.arrayBuffer();
                })
                .catch(() => {})
                .finally(() => {
                    warming = null;
                });
        }
        return {};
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
        const { id, model, messages, max_tokens, thinking, sentAt, tools: withTools, routing, session: callSession } = body as {
            session?: unknown;
            id?: unknown;
            model?: unknown;
            messages?: unknown;
            max_tokens?: unknown;
            thinking?: unknown;
            sentAt?: unknown;
            tools?: unknown;
            routing?: unknown;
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
        const sent = cleanMessages(messages);
        const system = sent[0]?.role === "system" ? sent[0] : null;
        let history = (system ? sent.slice(1) : sent).slice(-40);
        // A cut must not start inside a tool exchange: drop leading tool results whose call was cut off.
        while (history[0]?.role === "tool") history = history.slice(1);
        // The talker picks where work goes: the places go at the end of the user's turn, never in the system prompt, so
        // the cached start stays the same. The page keeps the turn as sent, so the next request starts the same way.
        let work: string | null = null;
        if (withTools === true && routing === "model" && typeof callSession === "number") {
            const last = history[history.length - 1];
            if (last?.role === "user" && !last.content.includes("\n[work]\n")) {
                work = workList(callSession);
                history = [...history.slice(0, -1), { role: "user", content: `${last.content}\n\n${work}` }];
            }
        }
        // The tool list is the same for a whole call (the routing setting is read when the call starts), so the cached
        // start of the request (system prompt, tools) stays the same from turn to turn.
        const tools = withTools === true ? (routing === "model" ? TALKER_TOOLS_PICK : TALKER_TOOLS) : undefined;
        const upstreamBody = {
            model,
            messages: system ? [system, ...history] : history,
            stream: true,
            // The last chunk carries the token counts, with how many came from the provider's cache.
            stream_options: { include_usage: true },
            max_tokens: typeof max_tokens === "number" ? Math.min(max_tokens, 1000) : 300,
            ...(effort === undefined ? {} : { reasoning_effort: effort }),
            ...(tools ? { tools } : {}),
        };
        const upstream = await fetch(`${p.baseUrl}/chat/completions`, {
            method: "POST",
            signal,
            headers: { authorization: `Bearer ${p.key}`, "content-type": "application/json" },
            body: JSON.stringify(upstreamBody),
        });

        if (!upstream.ok || upstream.body === null) {
            throw web.error(502, `The talker answered ${upstream.status}: ${(await upstream.text()).slice(0, 300)}`);
        }

        const tHeaders = Date.now();
        let tFirst = 0;
        let text = "";
        const calls: { id: string; name: string; args: string }[] = [];
        let usage: { prompt: number; cached: number; output: number } | null = null;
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
                    const parsed = JSON.parse(line.slice(5)) as {
                        usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } };
                    };
                    if (parsed.usage) {
                        usage = {
                            prompt: parsed.usage.prompt_tokens ?? 0,
                            cached: parsed.usage.prompt_tokens_details?.cached_tokens ?? 0,
                            output: parsed.usage.completion_tokens ?? 0,
                        };
                    }
                    const choice = (
                        parsed as {
                            choices?: {
                                delta?: {
                                    content?: string;
                                    tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string } }[];
                                };
                            }[];
                        }
                    ).choices?.[0]?.delta;
                    const delta = choice?.content;

                    if (delta) {
                        text += delta;
                        unsent += delta;
                    }

                    for (const part of choice?.tool_calls ?? []) {
                        const at = part.index ?? calls.length;
                        const call = (calls[at] ??= { id: "", name: "", args: "" });
                        if (part.id) call.id = part.id;
                        if (part.function?.name) call.name += part.function.name;
                        if (part.function?.arguments) call.args += part.function.arguments;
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

        const toolCalls = calls
            .filter((call) => call !== undefined && TOOL_NAMES.has(call.name))
            .map((call, index) => ({ id: call.id || `call_${Date.now()}_${index}`, name: call.name, args: call.args || "{}" }));

        // What went to the provider, as it went (the key is in a header, not here): Diagnostics shows it.
        const sentRequest = {
            ...upstreamBody,
            tools: tools?.map((tool) => tool.function.name),
            toolsChars: tools ? JSON.stringify(tools).length : 0,
        };
        return { text, server, toolCalls, usage, sent: sentRequest, ...(work ? { work } : {}) };
    });

    // ---------- the tools, run for the page ----------

    // The page does each send, stop, and helper start itself, with the person's own sign-in and checks; this route
    // decides what the tool means and answers the look tools.

    /** Notes waiting for a session, as one message; empties the list. */
    function takeNotes(session: number): string | null {
        const list = notes.get(session);
        if (list === undefined || list.length === 0) return null;
        notes.delete(session);
        return `🎙️ Notes from the voice call (no reply needed unless one asks for something):\n${list.map((n) => `- ${n}`).join("\n")}`;
    }

    /** Answers the read and search tools, inside the session's folder only. */
    async function look(name: string, cwd: string | undefined, args: Record<string, unknown>): Promise<string> {
        if (!cwd) return "The session has no folder.";
        const path = typeof args.path === "string" ? args.path.trim() : "";
        const where = await inside(cwd, path);
        if (where === null) {
            return path ? `No such file or folder in the session's folder: ${path}` : "The session's folder is not on this server (it can be on a runner).";
        }
        const { stat, readdir } = await import("node:fs/promises");
        if (name === "read") {
            const info = await stat(where);
            if (info.isDirectory()) {
                const entries = await readdir(where, { withFileTypes: true });
                const list = entries.filter((e) => e.name !== ".git").slice(0, 200)
                    .map((e) => (e.isDirectory() ? `${e.name}/` : e.name)).sort();
                return clip(`${path || "."}: ${entries.length} entries\n${list.join("\n")}`, LOOK_LIMIT);
            }
            if (info.size > 2_000_000) return `${path}: ${info.size} bytes, too large to read by voice.`;
            const text = await readFile(where, "utf8");
            if (text.includes("\u0000")) return `${path}: a binary file.`;
            const lines = text.split("\n");
            const from = Math.max(1, Math.floor(Number(args.from_line) || 1));
            const part = lines.slice(from - 1, from - 1 + 200);
            const shown = part.map((line, i) => `${from + i}: ${line}`).join("\n");
            return clip(`${path} (${lines.length} lines; ${from} to ${from + part.length - 1})\n${shown}`, LOOK_LIMIT);
        }
        // search: git grep in a repository (it skips ignored files), else grep. Arguments, never a shell.
        const pattern = typeof args.pattern === "string" ? args.pattern : "";
        if (!pattern.trim()) return "No pattern given.";
        const { relative: rel } = await import("node:path");
        const root = (await inside(cwd, "")) as string;
        const target = rel(root, where) || ".";
        const out = await run("git", ["-C", root, "grep", "-n", "-I", "-E", "--max-count=5", "-e", pattern, "--", target], { timeout: 5000, maxBuffer: 4_000_000 })
            .catch((error: { code?: number; stdout?: string }) => {
                if (error.code === 1) return { stdout: "" };
                return run("grep", ["-r", "-n", "-I", "-E", "--max-count=5", "--exclude-dir=.git", "--exclude-dir=node_modules", "-e", pattern, "--", target], { cwd: root, timeout: 5000, maxBuffer: 4_000_000 })
                    .catch((inner: { code?: number }) => ({ stdout: inner.code === 1 ? "" : "The search failed." }));
            });
        const found = out.stdout.trim().split("\n").filter(Boolean);
        if (!found.length) return `Nothing matches ${pattern}.`;
        return clip(`${found.length >= 80 ? "At least " : ""}${found.length} matching lines:\n${found.slice(0, 80).map((l) => clip(l, 200)).join("\n")}`, LOOK_LIMIT);
    }

    /** The side-task sessions of a main session: the pool that new separate work is spread over. */
    const sideTasks = (session: number) => [...forks.entries()].filter(([, f]) => f.session === session && f.kind === "task");

    /** The control chooses a worker now. The other arm leaves overflow in the common FIFO. */
    function toLeastBusy(task: VoiceTask): string {
        const open = sideTasks(task.main);
        const candidates: { key: WorkerKey; load: number; order: number }[] = open.map(([id, fork]) => ({
            key: id,
            load: 2 * fork.given + Number(isBusy(id)),
            order: forkOrder.get(id) ?? id,
        }));
        for (const [key, held] of reservations) {
            if (typeof key === "string" && held.main === task.main) {
                candidates.push({ key, load: 2 * countGiven(key) + 1, order: held.order });
            }
        }
        if (!SHARED_QUEUE && candidates.length) {
            candidates.sort((a, b) => a.load - b.load || a.order - b.order);
            task.target = candidates[0].key;
            const fork = typeof task.target === "number" ? forks.get(task.target) : undefined;
            if (fork) fork.given += 1;
        }
        enqueue(task);
        if (task.action) return `Side task ${task.target} was free: it starts on the task now.`;
        return typeof task.target === "number"
            ? `Queued for side task ${task.target}, the least busy one.`
            : "Queued for a side task. Its result comes back to you.";
    }

    /** The places work can go now, for the talker that picks (routing "model"): the main session and the open side tasks. */
    function workList(session: number): string {
        const r = recentOf(session);
        const minutes = (since: number) => Math.max(0, Math.round((Date.now() - since) / 60_000));
        const lines = [
            `main: ${r.busySince === null ? "idle" : `working for ${minutes(r.busySince)} min${r.steps.length ? `, last step: ${clip(r.steps[r.steps.length - 1], 120)}` : ""}`}`,
            ...sideTasks(session).map(([id, f]) => `side:${id}: ${runsSince.has(id) ? "working" : "idle"}, last task: ${clip(f.task, 120)}${f.given > 1 ? ` (${f.given - 1} more queued)` : ""}`),
        ];
        return `[work]\n${lines.join("\n")}\n[/work]`;
    }

    /** Where do_task sends the work when the talker picks it (routing "model"). The talker never meets a limit. */
    function picked(session: number, task: string, where: string): TaskDecision {
        const busy = isBusy(session);
        const open = sideTasks(session);
        if (where === "main_now") {
            return busy
                ? { result: "Sent into the main session's current work.", send: { text: `🎙️ ${task}`, mode: "steer" } }
                : { result: "The main session is idle: it starts on it now.", send: { text: `🎙️ ${task}`, mode: "followUp" } };
        }
        if (where === "main_next") {
            return { result: busy ? "Queued for the main session, after its current work." : "The main session starts on it now.", send: { text: `🎙️ ${task}`, mode: "followUp" } };
        }
        if (where.startsWith("side:")) {
            const id = Number(where.slice(5));
            const fork = open.find(([each]) => each === id);
            if (!fork) return { result: `There is no open side task ${where.slice(5)}: it may have finished. Not sent; ask the user where it should go.` };
            const running = runsSince.has(id);
            return {
                result: running ? `Sent into side task ${id}'s current work.` : `Side task ${id} starts on it now.`,
                sendTo: id,
                send: { text: `🎙️ ${task}`, mode: running ? "steer" : "followUp" },
            };
        }
        // new_side_task, and anything else: admission is the same in both routing modes.
        return { fork: { task, kind: "task" } };
    }

    web.route("POST", "tool", async (request) => {
        const session = Number(request.body.session);
        const name = String(request.body.name ?? "");
        let args: Record<string, unknown> = {};
        try {
            args = JSON.parse(String(request.body.args ?? "{}")) as Record<string, unknown>;
        } catch {
            return { result: "The tool arguments were not valid JSON." };
        }
        if (!request.sessions().some((each) => each.id === session)) throw web.error(404, "No such session");
        const r = recentOf(session);
        const str = (key: string) => (typeof args[key] === "string" ? (args[key] as string).trim() : "");

        switch (name) {
            case "session_status": {
                const busy = r.busySince !== null;
                const minutes = busy ? Math.round((Date.now() - (r.busySince as number)) / 60_000) : 0;
                return {
                    result: [
                        busy ? `The agent is working, for ${minutes < 1 ? "less than a minute" : `${minutes} min`}.` : "The agent is idle.",
                        r.steps.length ? `Last steps:\n${r.steps.slice(-6).join("\n")}` : "No steps seen during this call.",
                        (notes.get(session)?.length ?? 0) ? `${notes.get(session)!.length} notes wait for when it finishes.` : "",
                    ].filter(Boolean).join("\n"),
                };
            }
            case "recent_updates":
                return {
                    result: [r.answer ? `Last final answer:\n${clip(r.answer, 4000)}` : "No final answer during this call yet.",
                        r.steps.length ? `Last steps:\n${r.steps.slice(-12).join("\n")}` : ""].filter(Boolean).join("\n\n"),
                };
            case "changes": {
                const cwd = request.sessions().find((each) => each.id === session)?.cwd;
                if (!cwd) return { result: "The session has no folder." };
                try {
                    const status = (await run("git", ["-C", cwd, "status", "--short"], { timeout: 5000 })).stdout.trim();
                    const stat = (await run("git", ["-C", cwd, "diff", "--shortstat"], { timeout: 5000 })).stdout.trim();
                    return { result: status ? `Changed files:\n${clip(status, 2000)}\n${stat}` : "No uncommitted changes." };
                } catch {
                    return { result: "The session's folder is not a git repository here (it can be on a runner)." };
                }
            }
            case "note": {
                const note = str("note");
                if (!note) return { result: "Empty note: nothing kept." };
                const list = notes.get(session) ?? [];
                list.push(note);
                notes.set(session, list);
                // An idle session gets it at once: there is no work to interrupt.
                if (r.busySince === null) return { result: "Kept. The agent is idle: the page sends it now.", send: { text: takeNotes(session), mode: "followUp" } };
                return { result: "Kept. It goes to the agent when it finishes its current work." };
            }
            case "read":
            case "search": {
                const cwd = request.sessions().find((each) => each.id === session)?.cwd;
                try {
                    return { result: await look(name, cwd, args) };
                } catch (error) {
                    return { result: `Could not ${name}: ${error instanceof Error ? error.message : String(error)}` };
                }
            }
            case "do_task": {
                const task = str("task");
                if (!task) return { result: "No task given." };
                const plan = FORK_CAP === 0 || VCP_MAX_SIDE_SESSIONS === 0
                    ? picked(session, task, "main_next")
                    : typeof args.where === "string"
                      ? picked(session, task, args.where.trim())
                      : !isBusy(session)
                        ? picked(session, task, "main_next")
                        : args.part_of_current_work === true
                          ? picked(session, task, "main_now")
                          : { fork: { task, kind: "task" } };
                return admitTask(session, request.user.id, task, plan);
            }
            case "ask": {
                const question = str("question");
                if (!question) return { result: "No question given." };
                const about = str("about") || "work";
                return { result: "Asked. The answer comes back to you when it is ready.", fork: { task: question, kind: about === "web" ? "research" : about === "code" ? "scout" : "ask" } };
            }
            case "stop": {
                // A stop needs the user's clear yes, which the page checks: it only lets this run in a turn that answers
                // the talker's own question (see stopConfirmed in app.js).
                if (args.confirmed !== true) {
                    return { result: "Not stopped: ask the user first and wait for a clear yes, then call stop again with confirmed true." };
                }
                const which = str("which") || "main";
                const mine = [...forks.entries()].filter(([, f]) => f.session === session).map(([id]) => id);
                const stopMain = which !== "forks" && isRunning(session);
                const stopForks = which !== "main" ? mine : [];
                let cancelled = 0;
                for (const task of tasks.values()) {
                    if (task.main !== session || task.startedAt !== null) continue;
                    if (task.target === session ? which !== "forks" : which !== "main") {
                        finishTask(task, "cancelled");
                        cancelled++;
                    }
                }
                for (const id of stopForks) forgetFork(id, false);
                const parts = [stopMain ? "the main session" : "", stopForks.length ? `${stopForks.length} side tasks` : "", cancelled ? `${cancelled} waiting tasks` : ""].filter(Boolean);
                return { result: parts.length ? `Stopped ${parts.join(" and ")}.` : "Nothing was working.", abort: stopMain, abortForks: stopForks };
            }
            case "show": {
                const what = str("what") || "session";
                // Extensions cannot open the app's own Changes and Files panels: say so, do not pretend.
                if (what !== "session") {
                    return { result: `The session is on screen. Pi cannot open its ${what === "changes" ? "Changes" : "Files"} panel itself: tell the user to tap ${what === "changes" ? "Changes" : "Files"} at the top.`, show: "session" };
                }
                return { result: "The session is on screen.", show: "session" };
            }
            case "end_call":
                return { result: "The call ends after your goodbye.", end: true };
            default:
                return { result: `No tool named ${name}.` };
        }
    });

    // Notes go to the session when its run ends. The page sends them (it has the person's sign-in); this says when.
    web.onDispose(
        host.on("run.ended", ({ conversationId, session }) => {
            if (conversationId !== session || !calls.has(session)) return;
            const message = takeNotes(session);
            if (message !== null) tell(session, { kind: "notes", text: message });
        }),
    );
    // ---------- forks: side tasks and questions beside the main session ----------
    // The page makes each fork with the person's sign-in (POST /api/c/:id/fork), then records it here. A fork's final
    // answer goes to the call, not to the main session. How it starts (full history, a summary, or fresh) is a setting.

    /**
     * Fork session id -> the main session it works beside, its kind, its last task, and how many tasks it was given since
     * it was last idle (for spreading work). A task's fork stays in the pool after its answer and takes more tasks; a
     * question's fork leaves when it answers.
     */
    const forks = new Map<number, { session: number; kind: string; task: string; given: number }>();

    // ---------- task admission (separate from the proxy that relays answers) ----------
    const tasks = new Map<string, VoiceTask>();
    const waiting = new Map<number, VoiceTask[]>();
    const reservations = new Map<WorkerKey, VoiceTask>();
    const forkOrder = new Map<number, number>();
    // An archived or stopped fork holds capacity until its run actually stops.
    const retiringForks = new Map<number, number>();
    let nextOrder = 0;
    let logWrites = Promise.resolve();
    let freshStarting = 0;
    const freshEnds = new Map<number, { since: number; at: number; outcome: string }>();

    function logTask(task: VoiceTask, event: string, endedAt: number | null = null, outcome: string | null = null) {
        const row = JSON.stringify({
            event, id: task.id, main: task.main, session: typeof task.target === "number" ? task.target : null,
            cap: FORK_CAP, arm: SHARED_QUEUE ? "fifo" : "least",
            askedAt: task.askedAt, startedAt: task.startedAt, endedAt, outcome,
        });
        // Keep complete lines in order. Do not log the task text.
        logWrites = logWrites.then(() => appendFile(join(host.dataDir, "vcp-tasks.jsonl"), row + "\n", { mode: 0o600 }))
            .catch((error) => console.error("voice-call-proto: task log write failed", error));
    }

    function startTask(task: VoiceTask, at: number) {
        if (task.startedAt !== null) return;
        clearTimeout(task.deadline);
        task.startedAt = at;
        logTask(task, "started");
    }

    function finishTask(task: VoiceTask, outcome: string, at = Date.now()) {
        clearTimeout(task.deadline);
        tasks.delete(task.id);
        if (task.target !== undefined && reservations.get(task.target) === task) reservations.delete(task.target);
        const queue = waiting.get(task.main);
        if (queue?.includes(task)) {
            queue.splice(queue.indexOf(task), 1);
            if (!queue.length) waiting.delete(task.main);
        }
        logTask(task, "ended", at, outcome);
    }

    const countGiven = (key: WorkerKey) => [...tasks.values()].filter((task) => task.target === key).length;
    const isRunning = (id: number) => runsSince.has(id) || recent.get(id)?.busySince != null;
    const isBusy = (id: number) => isRunning(id) || reservations.has(id);
    const startingForks = (main: number) => [...reservations].filter(([key, task]) => typeof key === "string" && task.main === main).length;

    function pool(main: number) {
        const open = sideTasks(main);
        const starting = startingForks(main);
        const retiring = [...retiringForks.values()].filter((session) => session === main).length;
        return { open, saved: open.length + starting, active: open.filter(([id]) => isBusy(id)).length + starting + retiring };
    }

    function reserve(task: VoiceTask, action: TaskAction) {
        task.target = "fork" in action ? task.id : action.sendTo;
        task.action = action;
        if ("fork" in action || action.send.mode === "followUp") reservations.set(task.target, task);
        if (typeof task.target === "number") {
            const fork = forks.get(task.target);
            if (fork) {
                fork.given = countGiven(task.target);
                fork.task = clip(task.text, 200);
            }
        }
        // The tab sends with the original person's sign-in. Do not send as the worker's last requester.
        web.send("task-ready", { id: task.id }, { to: task.by });
    }

    function pump(main: number, freed?: number) {
        const queue = waiting.get(main);
        if (!queue) return;
        for (const task of [...queue]) {
            const target = task.target;
            if (typeof target === "string" || (target !== undefined && isBusy(target))) continue;
            let id = target;
            if (target !== main) {
                const { open, saved, active } = pool(main);
                if (active >= FORK_CAP) continue;
                if (id === undefined) {
                    const idle = open.filter(([side]) => !isBusy(side));
                    if (SHARED_QUEUE || saved >= VCP_MAX_SIDE_SESSIONS) {
                        id = idle.find(([side]) => side === freed)?.[0] ?? idle[0]?.[0];
                    }
                    if (id === undefined && saved >= VCP_MAX_SIDE_SESSIONS) continue;
                }
            }
            queue.splice(queue.indexOf(task), 1);
            reserve(task, id === undefined
                ? { fork: { task: task.text, kind: "task" } }
                : { sendTo: id, send: { text: `🎙️ ${task.text}`, mode: "followUp" } });
        }
        if (!queue.length) waiting.delete(main);
    }

    function enqueue(task: VoiceTask) {
        let queue = waiting.get(task.main);
        if (!queue) waiting.set(task.main, (queue = []));
        queue.push(task);
        pump(task.main);
    }

    function admitTask(main: number, by: string, text: string, plan: TaskDecision) {
        if (!plan.send && !plan.fork) return plan;
        const task: VoiceTask = {
            id: `vcp-${randomUUID()}`, order: ++nextOrder, main, by, text,
            askedAt: Date.now(), startedAt: null,
        };
        tasks.set(task.id, task);
        logTask(task, "asked");
        let result: string;
        if (plan.send) {
            task.target = plan.sendTo ?? main;
            const fork = forks.get(task.target);
            if (fork) fork.given += 1;
            if (plan.send.mode === "steer") {
                reserve(task, { sendTo: task.target, send: plan.send });
            } else {
                enqueue(task);
            }
            result = task.action ? plan.result ?? "The task starts now." : `Queued for ${task.target === main ? "the main session" : `side task ${task.target}`}.`;
        } else {
            const { active, saved } = pool(main);
            if (active >= FORK_CAP || saved >= VCP_MAX_SIDE_SESSIONS) {
                result = toLeastBusy(task);
            } else {
                enqueue(task);
                result = task.action ? "A side task starts beside the main session." : "Queued for a side task.";
            }
        }
        return { result, taskId: task.id };
    }

    function failedDispatch(task: VoiceTask) {
        const target = task.target;
        finishTask(task, "dispatch_failed");
        // A fork that never opened has no session to which the control can send its assigned jobs.
        if (typeof target === "string") {
            for (const next of waiting.get(task.main) ?? []) {
                if (next.target === target) next.target = undefined;
            }
        } else if (target !== undefined) {
            const fork = forks.get(target);
            if (fork) fork.given = countGiven(target);
        }
        tell(task.main, { kind: "error", text: "A voice task could not start." });
        pump(task.main);
    }

    web.route("GET", "task-ready", (request) => ({ ids: [...tasks.values()]
        .filter((task) => task.by === request.user.id && task.action && !task.claimed).map((task) => task.id) }));

    web.route("POST", "task-claim", (request) => {
        const task = tasks.get(String(request.body.id));
        if (!task?.action || task.claimed || task.by !== request.user.id) return {};
        const visible = request.sessions();
        if ([task.main, task.target].some((id) => typeof id === "number" && !visible.some((row) => row.id === id && !row.archived))) {
            failedDispatch(task);
            return {};
        }
        task.claimed = true;
        task.deadline = setTimeout(() => failedDispatch(task), 180_000);
        // A steer joins an existing run; it does not get a separate run.started event.
        if ("send" in task.action && task.action.send.mode === "steer" && runsSince.has(task.action.sendTo)) {
            startTask(task, Date.now());
        }
        return { session: task.main, action: task.action };
    });

    web.route("POST", "task-failed", (request) => {
        const task = tasks.get(String(request.body.id));
        if (task?.claimed && task.by === request.user.id) failedDispatch(task);
        return {};
    });

    function pendingFork(id: unknown, session: number, by: string): VoiceTask | undefined {
        if (id === undefined) return undefined;
        const task = tasks.get(String(id));
        if (!task?.claimed || task.main !== session || task.by !== by || reservations.get(task.id) !== task) {
            throw web.error(409, "This voice task has no pending fork.");
        }
        return task;
    }

    function bindFork(task: VoiceTask, fork: number) {
        reservations.delete(task.id);
        task.target = fork;
        reservations.set(fork, task);
        forkOrder.set(fork, task.order);
        for (const next of waiting.get(task.main) ?? []) {
            if (next.target === task.id) next.target = fork;
        }
        forks.get(fork)!.given = countGiven(fork);
        const since = runsSince.get(fork);
        const ended = freshEnds.get(fork);
        freshEnds.delete(fork);
        if (since !== undefined) startTask(task, since);
        else if (ended) {
            startTask(task, ended.since);
            finishTask(task, ended.outcome, ended.at);
            forks.get(fork)!.given = countGiven(fork);
            pump(task.main, fork);
        }
    }

    function forgetFork(id: number, refill: boolean, removed = false) {
        const fork = forks.get(id);
        const main = fork?.session ?? retiringForks.get(id);
        const keepSlot = !removed && main !== undefined && runsSince.has(id) && (fork?.kind === "task" || retiringForks.has(id));
        if (keepSlot) retiringForks.set(id, main);
        else retiringForks.delete(id);
        forks.delete(id);
        forkOrder.delete(id);
        for (const task of tasks.values()) {
            if (task.target === id && (!keepSlot || task.startedAt === null)) finishTask(task, "cancelled");
        }
        if (main !== undefined && refill) pump(main);
    }

    function retireSession(session: number, removed: boolean) {
        for (const task of tasks.values()) {
            if (task.main === session) finishTask(task, "cancelled");
        }
        forgetFork(session, true, removed);
    }

    web.onDispose(() => {
        for (const task of tasks.values()) finishTask(task, "cancelled");
        return logWrites;
    });
    web.onDispose(host.on("session.archived", ({ conversationId, archived }) => {
        if (archived) retireSession(conversationId, false);
    }));
    web.onDispose(host.on("session.removed", ({ conversationId }) => retireSession(conversationId, true)));

    web.route("POST", "fork-track", async (request) => {
        const session = Number(request.body.session);
        const fork = Number(request.body.fork);
        const visible = request.sessions();
        if (!visible.some((each) => each.id === session) || !visible.some((each) => each.id === fork)) {
            throw web.error(404, "No such session");
        }
        const task = pendingFork(request.body.dispatchId, session, request.user.id);
        const kind = String(request.body.kind ?? "task");
        if (task && (kind !== "task" || forks.has(fork) || fork === session)) throw web.error(409, "Invalid voice task fork.");
        if (!task && kind === "task" && !forks.has(fork) && pool(session).saved >= VCP_MAX_SIDE_SESSIONS) {
            throw web.error(409, "The side-session pool is full.");
        }
        forks.set(fork, { session, kind, task: clip(String(request.body.task ?? ""), 200), given: 1 });
        if (task) bindFork(task, fork);
        return {};
    });

    // A fresh side task: a new session linked to the main one, in its folder, with the model from the settings.
    web.conversationRoute("POST", "fresh/:id", async (request) => {
        const session = Number(request.conversation.id);
        const message = String(request.body.message ?? "").trim();
        if (!message) throw web.error(400, "No message");
        const task = pendingFork(request.body.dispatchId, session, request.user.id);
        const kind = String(request.body.kind ?? "task");
        if (task && kind !== "task") throw web.error(409, "Invalid voice task fork.");
        if (!task && kind === "task" && pool(session).saved >= VCP_MAX_SIDE_SESSIONS) {
            throw web.error(409, "The side-session pool is full.");
        }
        // The settings list the talker's models, which are codex-lb's: a session names them with their provider.
        const asked = typeof request.body.model === "string" ? request.body.model.trim() : "";
        const model = asked ? (asked.includes("/") ? asked : `${PROVIDER}/${asked}`) : undefined;
        // A task gets its own git worktree, as a fork does: a new branch from the main session's HEAD, beside the
        // app's own worktrees. No git (or a session on a runner): it shares the folder, and its brief says so.
        let cwd: string | undefined;
        let how = "same folder";
        let brief = message;
        if (request.body.worktree === true) {
            const from = host.cwdOf(request.conversation.id);
            const name = `voice-${Date.now().toString(36)}`;
            const place = join(host.dataDir, "worktrees", name);
            try {
                const top = (await run("git", ["-C", from, "rev-parse", "--show-toplevel"], { timeout: 5000 })).stdout.trim();
                await run("git", ["-C", top, "worktree", "add", "-b", `pocket/${name}`, place], { timeout: 30_000 });
                const inside = relative(top, from);
                cwd = inside ? join(place, inside) : place;
                how = "worktree";
            } catch {
                brief = sharedFolderBrief(message);
            }
        }
        // `plan`: a question, read-only. A linked session must start with its message, and start cannot set plan mode:
        // the page turns plan mode on as soon as this answers. Plan mode checks each tool call, and the model takes
        // longer than that to make its first one; the brief says read-only too.
        const plan = request.body.plan === true;
        if (task) {
            pendingFork(request.body.dispatchId, session, request.user.id);
            freshStarting++;
        }
        try {
            const started = await request.linkedSessions.start(
                {
                    title: String(request.body.title ?? "Voice task").slice(0, 80),
                    message: plan ? `${brief}\n\nRead only: change no file, run nothing that changes anything.` : brief,
                    model,
                    report: "none",
                    ...(cwd ? { cwd } : {}),
                },
                task?.id ?? `voice-fresh-${randomUUID()}`,
            );
            const id = Number(started.session);
            forks.set(id, { session, kind, task: clip(message, 200), given: 1 });
            if (task && tasks.has(task.id)) bindFork(task, id);
            return { session: started.session, how };
        } finally {
            if (task && --freshStarting === 0) freshEnds.clear();
        }
    }, { conversation: "id" });

    web.route("GET", "forks", async (request) => {
        const session = Number(request.query.get("session"));
        return [...forks.entries()].filter(([, f]) => f.session === session).map(([id, f]) => ({ id, ...f }));
    });

    web.route("POST", "notes", async (request) => {
        // At the call's end: the notes not sent yet, for the page to send.
        return { text: takeNotes(Number(request.body.session)) };
    });

    // Each answer and tool result of a session in a call goes to the talker. Only the session itself, not its subagents.
    const inCall = (id: unknown) => calls.has(Number(id));

    /** A fork's final answer: to the call it works for. A question's fork is done then; a task's fork stays for more. */
    function forkAnswer(conversationId: unknown, message: { content: { type: string }[] }) {
        const fork = forks.get(Number(conversationId));
        if (fork === undefined) return;
        if (message.content.some((part) => part.type === "toolCall")) return;
        const text = message.content
            .filter((part) => part.type === "text")
            .map((part) => (part as unknown as { text: string }).text)
            .join("\n")
            .trim();
        if (text === "") return;
        // A question's fork is done: the page archives it, so it leaves the session list. A task's fork stays, with its
        // branch, in the pool: it can take more tasks, and its next answers come to the call too.
        if (fork.kind !== "task") forks.delete(Number(conversationId));
        tell(fork.session, {
            kind: "helper",
            tool: fork.kind === "task" ? `side task "${clip(fork.task, 60)}"` : fork.kind,
            text: clip(text, 3000),
            fork: Number(conversationId),
            archive: fork.kind !== "task",
        });
    }

    return defineExtension({
        name: "voice-call-proto",
        hooks: [
            hook(GenerationTask, {
                afterResponse: (message, api) => {
                    forkAnswer(api.conversationId, message as unknown as { content: { type: string }[] });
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
