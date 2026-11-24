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
    // Tell: each one maps to one action of the session.
    fn("queue_task", "Give the session new work, or a question only it can answer. It runs after its current work. This is the default for any request.",
        { task: desc("The request, complete and clear, in the user's words where possible. Join a request said in several turns.") }, ["task"]),
    fn("steer", "Change the work the session does now, at its next step. Only when the user changes or corrects the current work (\"use Kokoro instead\", \"skip the tests\").",
        { change: desc("The change, complete and clear.") }, ["change"]),
    fn("stop_work", "Stop the session's current run and drop its queue. Only after the user clearly said to stop and confirmed it."),
    fn("note", "Keep something for the session that must not interrupt it: a by-the-way, a preference, a later idea. Notes go to the session together when it finishes its current work, or when the call ends.",
        { note: desc("The note.") }, ["note"]),
    // Helpers: the session is not interrupted; the answer comes back to the call.
    fn("research", "A helper looks something up on the web and in documentation, and reports back to the call. The session is not interrupted.",
        { question: desc("What to find out, complete and clear.") }, ["question"]),
    fn("scout", "A helper reads the session's code, read-only, and reports back to the call (\"where do we handle the bubble drag?\"). The session is not interrupted.",
        { question: desc("What to find in the code.") }, ["question"]),
    fn("ask_session", "A read-only copy of the session, which knows all it knows, answers a question about its work (\"why did you pick Supertonic?\"). The session is not interrupted.",
        { question: desc("The question.") }, ["question"]),
    // Call and screen.
    fn("show", "Open something on the user's screen, when it is better seen than heard.",
        { what: { type: "string", enum: ["session", "changes", "files"], description: "session: the session's conversation; changes: its diff; files: its files." } }, ["what"]),
    fn("end_call", "End the call, after the user says goodbye and you said a short goodbye."),
];
const TOOL_NAMES = new Set(TALKER_TOOLS.map((each) => each.function.name));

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

export default function createVoiceCallProto(host: Host, web: Web) {
    web.client("voice-call-proto");

    // ---------- the link to the session: who is in a call with which session ----------

    /** Session id -> the people in a call with it, and how to stop their approval watch. */
    const calls = new Map<number, Map<string, () => void>>();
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
            if (calls.has(session)) recentOf(session).busySince = Date.now();
            tell(session, { kind: "started" });
        }),
    );
    web.onDispose(
        host.on("run.ended", ({ conversationId, session, outcome, failure }) => {
            if (conversationId !== session) return;
            if (calls.has(session)) recentOf(session).busySince = null;
            tell(session, { kind: "ended", outcome, text: failure ?? "" });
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
        const { id, model, messages, max_tokens, thinking, sentAt, tools: withTools } = body as {
            id?: unknown;
            model?: unknown;
            messages?: unknown;
            max_tokens?: unknown;
            thinking?: unknown;
            sentAt?: unknown;
            tools?: unknown;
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
                ...(withTools === true ? { tools: TALKER_TOOLS } : {}),
            }),
        });

        if (!upstream.ok || upstream.body === null) {
            throw web.error(502, `The talker answered ${upstream.status}: ${(await upstream.text()).slice(0, 300)}`);
        }

        const tHeaders = Date.now();
        let tFirst = 0;
        let text = "";
        const calls: { id: string; name: string; args: string }[] = [];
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
                    const choice = (
                        JSON.parse(line.slice(5)) as {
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

        return { text, server, toolCalls };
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
            case "queue_task": {
                const task = str("task");
                if (!task) return { result: "No task given." };
                return { result: r.busySince === null ? "Sent. The agent starts on it now." : "Queued. It runs after the current work.", send: { text: `🎙️ ${task}`, mode: "followUp" } };
            }
            case "steer": {
                const change = str("change");
                if (!change) return { result: "No change given." };
                return { result: "Sent to the current work.", send: { text: `🎙️ ${change}`, mode: "steer" } };
            }
            case "stop_work":
                return { result: r.busySince === null ? "The agent was idle: nothing to stop." : "Stopped.", abort: r.busySince !== null };
            case "research":
            case "scout":
            case "ask_session": {
                const question = str("question");
                if (!question) return { result: "No question given." };
                return { result: "Started. The answer comes back to the call when it is ready.", helper: { kind: name, question } };
            }
            case "show":
                return { result: "Shown on the user's screen.", show: str("what") || "session" };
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
    // ---------- helpers: research, scout, ask_session ----------

    /** Helper session id -> the call's session and the helper's kind. Its final answer goes to the call, not the session. */
    const helpers = new Map<number, { session: number; kind: string }>();
    const HELPER_BRIEF: Record<string, (q: string) => string> = {
        research: (q) => `You are a research helper for a person on a voice call. Find out: ${q}\n\nUse web search and official docs. ` +
            "Answer in at most 150 words of plain prose, main point first, no tables or code: a voice reads it aloud.",
        scout: (q) => `You are a read-only code scout for a person on a voice call. Do not change any file, and run only commands ` +
            `that read. Look in the code in this folder and answer: ${q}\n\nAnswer in at most 150 words of plain prose, main ` +
            "point first. Name files only when needed: a voice reads it aloud.",
    };

    web.conversationRoute("POST", "helper/:id", async (request) => {
        const session = Number(request.conversation.id);
        const kind = String(request.body.kind ?? "");
        const question = String(request.body.question ?? "").trim();
        if (!question) throw web.error(400, "No question");
        const brief = HELPER_BRIEF[kind];
        if (brief === undefined) throw web.error(400, `No helper ${kind}`);
        const started = await request.linkedSessions.start(
            { title: `Voice ${kind}: ${clip(question, 50)}`, message: brief(question), report: "none" },
            `voice-${kind}-${randomUUID()}`,
        );
        helpers.set(Number(started.session), { session, kind });
        return { helper: started.session };
    }, { conversation: "id" });

    // ask_session runs in a fork the page makes (it has the person's sign-in); this records it as the call's helper.
    web.route("POST", "helper-track", async (request) => {
        const session = Number(request.body.session);
        const helper = Number(request.body.helper);
        const visible = request.sessions();
        if (!visible.some((each) => each.id === session) || !visible.some((each) => each.id === helper)) {
            throw web.error(404, "No such session");
        }
        helpers.set(helper, { session, kind: "ask_session" });
        return {};
    });

    web.route("POST", "notes", async (request) => {
        // At the call's end: the notes not sent yet, for the page to send.
        return { text: takeNotes(Number(request.body.session)) };
    });

    // Each answer and tool result of a session in a call goes to the talker. Only the session itself, not its subagents.
    const inCall = (id: unknown) => calls.has(Number(id));

    /** A helper's final answer: to the call it works for, once. */
    function helperAnswer(conversationId: unknown, message: { content: { type: string }[] }) {
        const helper = helpers.get(Number(conversationId));
        if (helper === undefined) return;
        if (message.content.some((part) => part.type === "toolCall")) return;
        const text = message.content
            .filter((part) => part.type === "text")
            .map((part) => (part as unknown as { text: string }).text)
            .join("\n")
            .trim();
        if (text === "") return;
        helpers.delete(Number(conversationId));
        tell(helper.session, { kind: "helper", tool: helper.kind, text: clip(text, 3000) });
    }

    return defineExtension({
        name: "voice-call-proto",
        hooks: [
            hook(GenerationTask, {
                afterResponse: (message, api) => {
                    helperAnswer(api.conversationId, message as unknown as { content: { type: string }[] });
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
