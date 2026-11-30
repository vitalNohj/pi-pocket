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
import { checkFork, mergeSentence, type MergeCheck } from "./merge-gate.ts";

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
            work_item: desc("Only when you know it: the id of the open work item this task continues (w1, w2, ...), from an earlier do_task result. Leave it out for new work or when unsure: the code then finds the work item itself."),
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
        work_item: desc("Only when you know it: the id of the open work item from [work] this task continues (w1, w2, ...). It then goes where that work item is, whatever where says."),
    }, ["task", "where"]));
const TOOL_NAMES = new Set(TALKER_TOOLS.map((each) => each.function.name));

/**
 * The talker's tools for a call's Task handling settings: only do_task changes. The list is the same for the whole call,
 * so the provider's cache keeps the start of each request.
 */
function doTaskTool(c: CallConfig) {
    const props: Record<string, unknown> = {
        task: desc("The task, complete and clear, in the user's words where possible. Join a request said over several turns."),
    };
    const required = ["task"];
    if (c.routing === "model") {
        props.where = desc("main_now: into the main session's current work, at its next step (it changes or adds to that work). " +
            "main_next: the main session, after its current work (at once when it is idle). " +
            "new_side_task: separate work, in a side task beside the main session. " +
            "side:<id>: an open side task from [work], for work that belongs with it.");
        required.push("where");
    } else {
        props.part_of_current_work = { type: "boolean", description: "True when it changes, corrects, or adds to the work going on now (\"use Kokoro instead\", \"also add a test for it\"). False for a separate task." };
        required.push("part_of_current_work");
    }
    if (c.together) {
        props.work_item = desc(c.routing === "model"
            ? "Only when you know it: the id of the open work item from [work] this task continues (w1, w2, ...). It then goes where that work item is, whatever where says."
            : "Only when you know it: the id of the open work item this task continues (w1, w2, ...), from an earlier do_task result. Leave it out for new work or when unsure: the code then finds the work item itself.");
    }
    if (c.routing === "ask") {
        props.confirmed = desc("Only after a do_task result said it is unsure and you asked the user: their answer, as that result names it (item:<id> to add it to that work, or new for separate work).");
    }
    if (c.split) {
        props.parts = {
            type: "array", items: { type: "string" }, maxItems: 4,
            description: "Only when the request has 2 to 4 clearly independent parts (different files; no part needs another's result): each part, complete. They run side by side, then the main session joins them. Leave it out otherwise.",
        };
    }
    return fn("do_task", c.routing === "model"
        ? "Get work done. The default for any request. You pick where it goes, from the [work] list in the user's turn."
        : "Get work done. The default for any request. The main session takes its current work or starts work when idle. Other work can run beside it or wait in a queue.",
    props, required);
}
const toolCache = new Map<string, typeof TALKER_TOOLS>();
function toolsFor(c: CallConfig) {
    const key = `${c.routing}|${c.together}|${c.split}`;
    let tools = toolCache.get(key);
    if (!tools) toolCache.set(key, (tools = TALKER_TOOLS.map((tool) => (tool.function.name === "do_task" ? doTaskTool(c) : tool))));
    return tools;
}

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

// ---------- work items: related requests stay on one branch ----------
// A work item is one piece of work the user asked for, with its follow-ups: one goal, one session, one branch. A side
// task (fork) holds one or more work items; so does the main session. A new request that belongs to an open work item
// goes to that item's session, not to whichever session is free. The code decides this (routeTask), from the words.

/**
 * One work item. `keywords`: the significant tokens of its goal and its follow-ups (see affinityTokens); `at`: when the
 * user last spoke about it (its first request, or a follow-up that went to it).
 */
export interface WorkItem {
    id: string;
    goal: string;
    keywords: string[];
    at: number;
    /** The follow-ups that joined it, newest last (for a side task's handoff). */
    asks?: string[];
}

/**
 * At this weighted Jaccard score or more (and with a shared anchor, see jaccard), a new request goes to the work item.
 * Tuned on test-harness/affinity-cases.json (node affinity-test.mjs --sweep): it started at 0.35, which kept only 28 of
 * 50 follow-ups, because a spoken follow-up repeats 1 or 2 words of a goal of 4 to 6. With the anchor rule, 0.10 and
 * 0.15 place all 50 follow-ups and all 26 new items; 0.20 loses 1 follow-up, 0.25 loses 2. Final value: 0.15.
 */
export const AFFINITY_THRESHOLD = 0.15;
/** "Ask when unsure": from this score up to the threshold, the code asks the user instead of guessing. */
export const ASK_LOW = 0.05;

// Words that say nothing about which work a request belongs to: grammar, request verbs, fillers of speech, numbers.
const STOP = new Set(("a an the this that these those it its it's them they their there here i me my we our us you your " +
    "he she his her and or but so if then than also too just only again now later please ok okay yes no not uh um " +
    "er erm hmm well like really very maybe actually basically right sure thanks thank " +
    "is are was were be been being am do does did done doing have has had can could would should will shall may might " +
    "must let let's lets want wants need needs go going get got make made add added change changed update fix fixed use " +
    "put set try see look check move keep give take show tell say said know think write written wrote " +
    "to of in on at for from with without by about into onto over under as up down out off all any some more most " +
    "less much many one two other another same new thing things stuff way bit little part what which who how why " +
    "when where while each every both either instead don't doesn't isn't can't won't per " +
    "three four five six seven eight nine ten twenty thirty fifty hundred").split(" "));
// Words of a coding request that name a kind of thing, not which one: they count half.
const GENERIC = new Set(("test unit api pag fil button form function cod component modul script endpoint tabl list field " +
    "bug error featur app screen view class method valu data text link sett").split(" "));
// Words that point back at work already talked about.
const REFERS = new Set("it that them those same".split(" "));
// Letter names, as a transcript writes a spelled word: "see ess vee" is csv.
const LETTERS: Record<string, string> = { ay: "a", bee: "b", see: "c", cee: "c", dee: "d", ee: "e", eff: "f", gee: "g", aitch: "h",
    jay: "j", kay: "k", el: "l", ell: "l", em: "m", en: "n", pee: "p", cue: "q", ar: "r", ess: "s", tee: "t", vee: "v", ex: "x", zee: "z", zed: "z" };

/** A word's simple stem: strip -ing, -ed, -ies (to -y), -es (after s, x, z, ch, sh), -s, then a last -e. tests, testing: test. */
export function stem(word: string): string {
    let w = word;
    for (const [end, rule, add] of [["ing", /..ing$/, ""], ["ed", /..[^e]ed$/, ""], ["ies", /..ies$/, "y"], ["es", /(s|x|z|ch|sh)es$/, ""], ["s", /[^su]s$/, ""]] as const) {
        if (w.length - end.length >= 3 && rule.test(w)) {
            w = w.slice(0, -end.length) + add;
            break;
        }
    }
    return w.length > 3 && w.endsWith("e") ? w.slice(0, -1) : w;
}

/** A file path or identifier: "/" or "." inside, camelCase, or snake_case. It counts double. */
const isIdent = (token: string) => /[A-Za-z0-9][./][A-Za-z0-9]/.test(token) || /[a-z][A-Z]/.test(token) || /[A-Za-z0-9]_[A-Za-z0-9]/.test(token);
/** An identifier's key: lowercase, and a path by its file name, so "Chart.tsx" meets "src/components/Chart.tsx". */
const identKey = (token: string) => token.toLowerCase().split("/").filter(Boolean).pop() ?? token.toLowerCase();
// A place phrase starts with one of these and a determiner or an identifier: "to the settings page", "in src/app.js".
const PLACE = new Set("to in on into inside within at from under onto".split(" "));
const DETERMINER = new Set("the a an my our your its this that these those each every all".split(" "));
// A place phrase ends at a comma or full stop, or before one of these words.
const CLAUSE = new Set("so and that which when while but then because if".split(" "));

/** Where a token is said: in the request's own words, in a place phrase after them, or in a place phrase before them. */
export type Role = "said" | "place" | "front";

/**
 * Token marks, as kept in a work item's keywords: "#key" an identifier (weight 2); "^key" a name, a word with a
 * capital first letter inside a sentence, as "Prettier" (weight 2); else a word (weight 1; 0.5 for a generic word).
 * The end mark gives its role: "~" said only in place phrases ("to the settings page"), "@" only in a place phrase
 * that starts the sentence, before a comma ("In the dropdown menu, ..."); none: said in the request's own words.
 */
export function parseToken(token: string): { key: string; weight: number; role: Role } {
    const role: Role = token.endsWith("~") ? "place" : token.endsWith("@") ? "front" : "said";
    const bare = role === "said" ? token : token.slice(0, -1);
    const name = bare.startsWith("^");
    const key = name ? bare.slice(1) : bare;
    return { key, weight: key.startsWith("#") || name ? 2 : GENERIC.has(key) ? 0.5 : 1, role };
}

/**
 * The significant tokens of a request, in the order said, as kept in a work item's keywords: each identifier (its key,
 * with "#": it counts double), and each word lowercase and stemmed, without stop words. An identifier also gives the
 * words of its name (a path: of its file name, without the extension), so "the fetch user function" still meets
 * fetchUser. Letter names spelled out ("see ess vee") make one word. A token said only in a place phrase ("to the
 * settings page", "In src/app.js, ...") has the place mark: two requests that share only their place are about
 * different things there.
 */
export function affinityTokens(text: string): string[] {
    const roles = new Map<string, { role: Role; name: boolean }>();
    // A token said in more than one role keeps the strongest: said, then front, then place.
    const rank = { said: 0, front: 1, place: 2 } as const;
    const add = (key: string, role: Role, name = false) => {
        const was = roles.get(key);
        roles.set(key, { role: was === undefined || rank[role] < rank[was.role] ? role : was.role, name: (was?.name ?? false) || name });
    };
    const addWord = (raw: string, place: Role, name = false) => {
        const word = raw.toLowerCase().replace(/'s$/, "").replace(/'/g, "");
        if (word.length < 2 || STOP.has(word) || /^\d+$/.test(word)) return;
        add(stem(word), place, name);
    };
    for (const sentence of text.split(/(?<=[.!?])\s+/)) {
        const tokens: string[] = sentence.match(/[A-Za-z0-9_$][\w$./'-]*[\w$]|[A-Za-z0-9]|,/g) ?? [];
        let place: Role = "said";
        for (let i = 0; i < tokens.length; i++) {
            const token = tokens[i];
            const lower = token.toLowerCase();
            if (token === "," || CLAUSE.has(lower)) {
                place = "said";
                continue;
            }
            if (PLACE.has(lower)) {
                const next = tokens[i + 1] ?? "";
                if (DETERMINER.has(next.toLowerCase()) || isIdent(next)) {
                    // Before the request's own words, up to a comma: "In the payment service, keep ...".
                    const front = tokens.slice(0, i).every((each) => STOP.has(each.toLowerCase())) && tokens.includes(",", i);
                    place = front ? "front" : "place";
                }
                continue;
            }
            // Two or more letter names in a row: the word they spell.
            let end = i;
            while (end < tokens.length && LETTERS[tokens[end].toLowerCase()] !== undefined) end++;
            if (end - i >= 2) {
                addWord(tokens.slice(i, end).map((each) => LETTERS[each.toLowerCase()]).join(""), place);
                i = end - 1;
                continue;
            }
            if (isIdent(token)) {
                add(`#${identKey(token).replace(/[.,]+$/, "")}`, place);
                const name = token.includes("/") || /\.[A-Za-z]{1,4}$/.test(token) ? identKey(token).replace(/\.[A-Za-z0-9]{1,4}$/, "") : token;
                for (const part of name.replace(/([a-z])([A-Z])/g, "$1 $2").split(/[^A-Za-z0-9']+/)) addWord(part, place);
                continue;
            }
            // A capital first letter, not first in the sentence, and not all capitals: a name.
            const isName = i > 0 && /^[A-Z][a-z]+$/.test(token);
            for (const part of token.split(/[^A-Za-z0-9']+/)) addWord(part, place, isName);
        }
    }
    return [...roles].map(([key, { role, name }]) => `${name ? "^" : ""}${key}${role === "place" ? "~" : role === "front" ? "@" : ""}`);
}

/** Tokens with their weights and roles, by key. A work item's keywords can have one key in two roles: said wins. */
export function weigh(tokens: Iterable<string>): Map<string, { weight: number; role: Role }> {
    const out = new Map<string, { weight: number; role: Role }>();
    for (const token of tokens) {
        const { key, weight, role } = parseToken(token);
        const was = out.get(key);
        out.set(key, was === undefined ? { weight, role } : { weight: Math.max(was.weight, weight), role: was.role === "said" || role === "said" ? "said" : was.role === "front" || role === "front" ? "front" : "place" });
    }
    return out;
}

/**
 * Weighted Jaccard: the shared weight over the weight of all tokens of both. 0 when they share no anchor, one of:
 * - a specific token (an identifier, a name, or a word that is not generic) said in both requests' own words;
 * - shared tokens of weight 1.5 or more, said in one and a place in the other: the new request works at the thing the
 *   item is about ("Add a contact form", then "Add a captcha to the contact form");
 * - shared tokens of weight 1.5 or more, a place that starts one ("In the dropdown menu, ...") and a place in the other.
 * So two requests about different things at the same place ("to the settings page" twice, "In src/app.js, ..." twice,
 * "in the upload dialog" twice), or of the same kind ("tests for the login API", "tests for the billing API"), do not
 * match.
 */
export function jaccard(a: Map<string, { weight: number; role: Role }>, b: Map<string, { weight: number; role: Role }>): number {
    let shared = 0;
    let all = 0;
    let anchor = false;
    let crossed = 0;
    for (const [key, one] of a) {
        const other = b.get(key);
        if (other === undefined) {
            all += one.weight;
            continue;
        }
        shared += Math.min(one.weight, other.weight);
        all += Math.max(one.weight, other.weight);
        const weight = parseToken(key).weight;
        if (one.role === "said" && other.role === "said") anchor ||= weight >= 1;
        else if (one.role !== other.role) crossed += weight;
    }
    for (const [key, one] of b) if (!a.has(key)) all += one.weight;
    return all === 0 || !(anchor || crossed >= 1.5) ? 0 : shared / all;
}

/** True when the two words differ by at most one letter (added, dropped, or changed). */
function oneOff(a: string, b: string): boolean {
    if (Math.abs(a.length - b.length) > 1) return false;
    let i = 0;
    while (i < a.length && a[i] === b[i]) i++;
    if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1);
    return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}

/**
 * A transcript's words, put in the item's spelling where speech recognition got them a little wrong: a word of 5
 * letters or more that differs from one of the item's by one letter ("parcer": parser), and two words said apart that
 * make one of the item's ("web hook", "and point": webhook, endpoint). Marks stay as they were.
 */
function align(text: string, task: string[], item: string[]): string[] {
    const keys = new Set(item.map((token) => parseToken(token).key).filter((key) => !key.startsWith("#")));
    const out = new Map(task.map((token) => [parseToken(token).key, token]));
    const words = text.toLowerCase().match(/[a-z0-9']+/g) ?? [];
    for (let i = 0; i + 1 < words.length; i++) {
        const joined = stem(words[i] + words[i + 1]);
        const match = keys.has(joined) ? joined : joined.length >= 7 ? [...keys].find((each) => oneOff(each, joined)) : undefined;
        if (match === undefined || out.has(match)) continue;
        const parts = [stem(words[i]), stem(words[i + 1])].map((key) => out.get(key)).filter((each) => each !== undefined);
        if (parts.length === 0) continue;
        out.set(match, parts[0]!.replace(parseToken(parts[0]!).key, match));
        for (const key of [stem(words[i]), stem(words[i + 1])]) out.delete(key);
    }
    return [...out].map(([key, token]) => {
        if (keys.has(key) || key.startsWith("#") || key.length < 5) return token;
        const match = [...keys].find((each) => each.length >= 5 && oneOff(each, key));
        return match === undefined ? token : token.replace(key, match);
    });
}

/**
 * How well a new request matches a work item: the best of its score against the item's first goal and against all its
 * keywords (goal and follow-ups), so an item with many follow-ups is not harder to match than a new one.
 */
export function affinityScore(text: string, item: WorkItem): number {
    const task = affinityTokens(text);
    return Math.max(...[affinityTokens(item.goal), item.keywords].map((side) => jaccard(weigh(align(text, task, side)), weigh(side))));
}

/**
 * A follow-up that only points back ("also add a test for that", "do the same for it", "make it blue"): a word that
 * refers back, at most 3 other significant words, and no file or identifier. It goes to the work item spoken about last.
 */
export function refersBack(text: string): boolean {
    const words = text.toLowerCase().match(/[a-z']+/g) ?? [];
    const tokens = affinityTokens(text);
    return words.some((word) => REFERS.has(word)) && tokens.length <= 3 && !tokens.some((token) => parseToken(token).weight >= 2);
}

function limit(name: string, fallback: number): number {
    const raw = process.env[name]?.trim();
    return raw && /^\d+$/.test(raw) && Number.isSafeInteger(Number(raw)) ? Number(raw) : fallback;
}

const FORK_CAP = limit("VCP_FORK_CAP", 3);
const VCP_MAX_SIDE_SESSIONS = limit("VCP_MAX_SIDE_SESSIONS", FORK_CAP);
const SHARED_QUEUE = process.env.VCP_QUEUE === "1";

// ---------- task handling: the settings of one call ----------
// The page sends the person's Task handling settings when a call starts (POST call); they hold for that call, and the
// call's end forgets them with the rest of its state. Without a call (the tests), the environment's values hold.

export type CallConfig = {
    /** code: the code decides; model: the talker picks; ask: the code decides, and asks the user when it is unsure. */
    routing: "code" | "model" | "ask";
    /** A follow-up goes to the work item it continues (affinity), not to whichever session is free. */
    together: boolean;
    /** All side tasks busy: false gives a task to the least busy one now; true keeps one queue for the first free one. */
    queue: boolean;
    /** Side tasks working at once (0: all work goes to the main session), and side sessions kept. */
    cap: number;
    maxSide: number;
    /** A request with independent parts: one side task for each part, then the main session joins their branches. */
    split: boolean;
    /** A side task is ready only when its branch merges with main and the tests pass. */
    mergeCheck: boolean;
    /** final: a side task's final answer only; milestones: also when it starts, waits for approval, or stops. */
    updates: "final" | "milestones";
    /** How a side task starts, and the model of a fresh or handoff one ("": the main session's). */
    start: "full" | "summary" | "fresh" | "handoff";
    model: string;
};
export const SIDE_CAPS = [0, 1, 2, 3, 4, 6];
const ENV_CONFIG: CallConfig = {
    routing: "code", together: true, queue: SHARED_QUEUE, cap: FORK_CAP, maxSide: VCP_MAX_SIDE_SESSIONS,
    split: false, mergeCheck: true, updates: "final", start: "full", model: "",
};

/** The settings a page sent, checked one by one; anything unknown keeps the environment's value. */
export function parseConfig(raw: unknown): CallConfig {
    const r = (raw ?? {}) as Record<string, unknown>;
    const one = <T extends string>(value: unknown, choices: readonly T[], fallback: T): T =>
        choices.includes(value as T) ? (value as T) : fallback;
    const flag = (value: unknown, fallback: boolean) => (typeof value === "boolean" ? value : fallback);
    const given = typeof r.cap === "number" && SIDE_CAPS.includes(r.cap);
    const cap = given ? (r.cap as number) : ENV_CONFIG.cap;
    return {
        routing: one(r.routing, ["code", "model", "ask"], ENV_CONFIG.routing),
        together: flag(r.together, ENV_CONFIG.together),
        queue: flag(r.queue, ENV_CONFIG.queue),
        cap,
        maxSide: given ? cap : ENV_CONFIG.maxSide,
        split: flag(r.split, ENV_CONFIG.split),
        mergeCheck: flag(r.mergeCheck, ENV_CONFIG.mergeCheck),
        updates: one(r.updates, ["final", "milestones"], ENV_CONFIG.updates),
        start: one(r.start, ["full", "summary", "fresh", "handoff"], ENV_CONFIG.start),
        model: typeof r.model === "string" ? r.model.trim().slice(0, 200) : ENV_CONFIG.model,
    };
}

type WorkerKey = number | string; // A new fork uses its task ID until the tab makes the session.
/** How the tab starts a fork: from the call's settings (start, model), and a short handoff for a "handoff" start. */
type ForkSpec = { task: string; kind: string; start: CallConfig["start"]; model: string; handoff?: string };
type TaskAction =
    | { fork: ForkSpec }
    | { sendTo: number; send: { text: string; mode: "followUp" | "steer" } };
/**
 * Where a task goes, before admission (admitTask) decides when it starts. `item`: the work item it starts or continues;
 * `note`: says which, first in the talker's tool result. `sendTo` can be a fork still being made (its task id).
 */
type TaskDecision = {
    result?: string;
    fork?: ForkSpec;
    sendTo?: WorkerKey;
    send?: { text: string; mode: "followUp" | "steer" };
    item?: WorkItem;
    note?: string;
};
type VoiceTask = {
    id: string;
    order: number;
    main: number;
    by: string;
    text: string;
    askedAt: number;
    startedAt: number | null;
    target?: WorkerKey;
    /** The work item this task starts or continues (see routeTask). */
    item?: WorkItem;
    action?: TaskAction;
    claimed?: boolean;
    deadline?: ReturnType<typeof setTimeout>;
};

export default function createVoiceCallProto(host: Host, web: Web) {
    web.client("voice-call-proto");

    // ---------- the link to the session: who is in a call with which session ----------

    /** Session id -> the people in a call with it, and how to stop their approval watch. */
    const calls = new Map<number, Map<string, () => void>>();
    /** Main session id -> the Task handling settings of its call, sent by the page when the call starts. */
    const configs = new Map<number, CallConfig>();
    const cfg = (main: number): CallConfig => configs.get(main) ?? ENV_CONFIG;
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
            resetCall(session);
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
        boardChanged(session);
    }

    // ---------- the task board: a live list of the call's side tasks, for the page's Work tab and the capsule ----------

    /** Side task id -> what the board shows besides the pool: a pending approval, the last answer, a stop. */
    const sideApproval = new Map<number, { tool: string; text: string }>();
    const sideAnswer = new Map<number, { text: string; at: number }>();
    const sideStop = new Map<number, { outcome: string; text: string; at: number }>();
    /** Side tasks whose merge check runs now. */
    const checking = new Set<number>();
    const boardTimers = new Map<number, ReturnType<typeof setTimeout>>();

    type BoardState = "queued" | "working" | "needs-approval" | "checking" | "ready" | "conflict" | "tests-failed"
        | "not-merged" | "answered" | "stopped" | "idle";

    /** The board of a main session: each side task with its state, the tasks still waiting, and the pool's use. */
    function boardOf(main: number) {
        const sides = sideTasks(main).map(([id, f]) => {
            const item = currentOf(f.items);
            const gate = gates.get(id);
            const approval = sideApproval.get(id);
            const stop = sideStop.get(id);
            const answer = sideAnswer.get(id);
            const merge = gate?.check.state;
            let state: BoardState = "idle";
            if (approval) state = "needs-approval";
            else if (isRunning(id)) state = "working";
            else if (checking.has(id)) state = "checking";
            else if (merge === "verified") state = "ready";
            else if (merge === "conflict" || merge === "tests-failed") state = merge;
            else if (merge === "uncommitted" || merge === "no-changes" || merge === "unknown") state = "not-merged";
            else if (stop && (!answer || stop.at > answer.at)) state = "stopped";
            else if (answer) state = "answered";
            else if (reservations.has(id)) state = "working";
            return {
                id,
                state,
                title: item?.goal ?? f.task,
                workItem: item?.id ?? null,
                items: f.items.map((each) => ({ id: each.id, goal: each.goal, asks: each.asks ?? [] })),
                approval: approval ?? null,
                answer: answer ? clip(answer.text, 400) : null,
                merge: gate ? { state: gate.check.state, text: mergeSentence(gate.check), files: gate.check.files.slice(0, 10) } : null,
                stop: stop ?? null,
                queued: (waiting.get(main) ?? []).filter((task) => task.target === id).length,
            };
        });
        // A task that waits for a side task not made yet, or for the first free one.
        const queued = (waiting.get(main) ?? [])
            .filter((task) => typeof task.target !== "number")
            .map((task) => ({ id: task.id, text: clip(task.text, 160), workItem: task.item?.id ?? null, at: task.askedAt }));
        const starting = [...reservations]
            .filter(([key, task]) => typeof key === "string" && task.main === main)
            .map(([, task]) => ({ id: task.id, text: clip(task.text, 160), workItem: task.item?.id ?? null, at: task.askedAt }));
        const { active } = pool(main);
        return { session: main, at: Date.now(), cap: cfg(main).cap, active, sides, starting, queued };
    }

    /** Sends the board to everyone in the call, at most every 150 ms (one change often comes with several). */
    function boardChanged(main: number | undefined) {
        if (main === undefined) return;
        const owner = forks.get(main)?.session ?? main;
        if (!calls.has(owner) || boardTimers.has(owner)) return;
        boardTimers.set(owner, setTimeout(() => {
            boardTimers.delete(owner);
            const people = calls.get(owner);
            if (!people) return;
            const board = boardOf(owner);
            for (const userId of people.keys()) web.send("tasks", board, { to: userId });
        }, 150));
    }
    web.onDispose(() => {
        for (const timer of boardTimers.values()) clearTimeout(timer);
    });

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

        // The same person linking again (a reconnect) keeps the call: only their old approval watch stops. A reset
        // comes only when the last person leaves.
        calls.get(session)?.get(userId)?.();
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
        // The first person's settings hold for the whole call; a second person joins that call as it is.
        if (people.size === 0) configs.set(session, parseConfig(request.body.config));
        people.set(userId, stopApprovals);
        // A run that began before the call: the page reads the session list's `busy` and sends it.
        recentOf(session).busySince = runsSince.get(session) ?? (request.body.busy === true ? Date.now() : null);
        boardChanged(session);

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
            sideStop.delete(session);
            tell(session, { kind: "started" });
            boardChanged(session);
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
            if (fork?.kind === "task" && outcome !== "done") sideStop.set(session, { outcome, text: clip(failure ?? "", 200), at });
            pump(fork?.session ?? retiringMain ?? session, session);
            boardChanged(fork?.session ?? retiringMain ?? session);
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
        const callCfg = typeof callSession === "number" && configs.has(callSession)
            ? configs.get(callSession)!
            : { ...ENV_CONFIG, routing: routing === "model" ? "model" as const : "code" as const };
        if (withTools === true && callCfg.routing === "model" && typeof callSession === "number") {
            const last = history[history.length - 1];
            if (last?.role === "user" && !last.content.includes("\n[work]\n")) {
                work = workList(callSession);
                history = [...history.slice(0, -1), { role: "user", content: `${last.content}\n\n${work}` }];
            }
        }
        // The tool list is the same for a whole call (the routing setting is read when the call starts), so the cached
        // start of the request (system prompt, tools) stays the same from turn to turn.
        const tools = withTools === true ? toolsFor(callCfg) : undefined;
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

    // ---------- work items: where a task goes ----------
    // routeTask and the to* functions decide WHERE a task goes (which work item, which session); admitTask (below)
    // decides WHEN it starts (the cap and the queue). A work item travels with its task through the queue, so a
    // follow-up finds it while the task waits.

    /** Main session id -> its work items (the main session's own work, as told in this call), oldest first. */
    const mainItems = new Map<number, WorkItem[]>();
    /** Main session id -> the number of the last work item id given (w1, w2, ...), so an id is never used twice in it. */
    const itemCount = new Map<number, number>();
    // `at` grows strictly, so "the most recent" has one answer even for two tasks in the same millisecond.
    let lastAt = 0;
    const nextAt = () => (lastAt = Math.max(Date.now(), lastAt + 1));

    /** A new work item of a main session, for a task. Not yet in any list. */
    function newItem(session: number, task: string): WorkItem {
        const n = (itemCount.get(session) ?? 0) + 1;
        itemCount.set(session, n);
        return { id: `w${n}`, goal: clip(task, 300), keywords: affinityTokens(task), at: nextAt() };
    }

    /** A follow-up joins a work item: its words join the item's keywords, and the item is the one spoken about last. */
    function touch(item: WorkItem, task: string) {
        item.keywords = [...new Set([...item.keywords, ...affinityTokens(task)])].slice(-80);
        item.asks = [...(item.asks ?? []), clip(task, 200)].slice(-6);
        item.at = nextAt();
    }

    function addMainItem(session: number, item: WorkItem) {
        const list = mainItems.get(session) ?? [];
        list.push(item);
        mainItems.set(session, list.slice(-20));
    }

    /** A task's work item joins the side task it was given to, once that session is known. */
    function attachItem(task: VoiceTask) {
        if (!task.item || typeof task.target !== "number" || task.target === task.main) return;
        const fork = forks.get(task.target);
        if (fork && !fork.items.includes(task.item)) fork.items.push(task.item);
    }

    /** The work item a session works on now (or last): the one given to it last. */
    const currentOf = (items: WorkItem[]) => items.reduce<WorkItem | null>((best, each) => (best === null || each.at > best.at ? each : best), null);

    /**
     * Where a work item is: the main session; a side task (its session id, or its task id while the page makes it);
     * or still waiting in the queue for a free side task.
     */
    type Place = { where: "main"; items: WorkItem[] } | { where: "fork"; key: WorkerKey; items: WorkItem[] } | { where: "queued"; task: VoiceTask };

    /** Every open work item of a main session, with its place: the main session's, its side tasks', and queued ones. */
    function openItems(session: number): { item: WorkItem; place: Place }[] {
        const out: { item: WorkItem; place: Place }[] = [];
        const seen = new Set<WorkItem>();
        const own = mainItems.get(session) ?? [];
        for (const item of own) out.push({ item, place: { where: "main", items: own } }), seen.add(item);
        for (const [id, fork] of sideTasks(session)) {
            for (const item of fork.items) if (!seen.has(item)) out.push({ item, place: { where: "fork", key: id, items: fork.items } }), seen.add(item);
        }
        for (const task of tasks.values()) {
            const item = task.item;
            if (task.main !== session || !item || seen.has(item)) continue;
            seen.add(item);
            if (typeof task.target === "string") out.push({ item, place: { where: "fork", key: task.target, items: [item] } });
            else if (task.target === undefined && task.startedAt === null) out.push({ item, place: { where: "queued", task } });
        }
        return out;
    }

    /**
     * The open work item a new task belongs to, decided in code from the words, before picked() and admission:
     * 1. `hints.workItem`, when the talker names an open work item;
     * 2. the best affinity score, at AFFINITY_THRESHOLD or more (shared significant words and identifiers);
     * 3. a follow-up that only points back ("also add a test for that"): the work item the user spoke about last.
     * Null: no open work item takes it, so the usual rules place it as new work.
     */
    function routeTask(session: number, task: string, hints: { workItem?: string }): { item: WorkItem; place: Place; why: string } | null {
        const open = openItems(session);
        if (open.length === 0) return null;
        if (hints.workItem) {
            const named = open.find((each) => each.item.id === hints.workItem);
            if (named) return { ...named, why: "named" };
        }
        let best: { item: WorkItem; place: Place; score: number } | null = null;
        for (const each of open) {
            const score = affinityScore(task, each.item);
            if (best === null || score > best.score || (score === best.score && each.item.at > best.item.at)) best = { ...each, score };
        }
        if (best !== null && best.score >= AFFINITY_THRESHOLD) return { item: best.item, place: best.place, why: `score ${best.score.toFixed(2)}` };
        if (refersBack(task)) {
            const last = open.reduce((a, b) => (b.item.at > a.item.at ? b : a));
            return { ...last, why: "refers back" };
        }
        return null;
    }

    /**
     * For "ask when unsure": the open work item a task is close to but not clearly part of (a score just under the
     * threshold). Null: the code is sure either way.
     */
    function nearMiss(session: number, task: string): { item: WorkItem; place: Place } | null {
        let best: { item: WorkItem; place: Place; score: number } | null = null;
        for (const each of openItems(session)) {
            const score = affinityScore(task, each.item);
            if (best === null || score > best.score) best = { ...each, score };
        }
        return best !== null && best.score >= ASK_LOW && best.score < AFFINITY_THRESHOLD ? best : null;
    }

    /**
     * Sends a task to the work item it belongs to: into its session's current work at the next step (steer) when that
     * session works on this item now; else after its current work, or at once when it is idle (followUp). A task still
     * waiting in the queue takes the follow-up into its own words, so one session does both.
     */
    function toItem(session: number, task: string, item: WorkItem, place: Place): TaskDecision {
        touch(item, task);
        const send = (mode: "steer" | "followUp") => ({ text: `🎙️ ${task}`, mode });
        if (place.where === "queued") {
            place.task.text = `${place.task.text}\n\nAlso: ${task}`;
            if (place.task.action && "fork" in place.task.action) place.task.action.fork.task = place.task.text;
            return { result: `Added to work item ${item.id}, which waits for a free side task: one session does both.` };
        }
        const current = currentOf(place.items) === item;
        if (place.where === "main") {
            const mode = isRunning(session) && current ? "steer" : "followUp";
            return { send: send(mode), item, note: `Added to work item ${item.id} in the main session.`, result: mode === "steer" ? "It goes into its current work at its next step." : undefined };
        }
        const running = typeof place.key === "number" && runsSince.has(place.key);
        const mode = running && current ? "steer" : "followUp";
        return { sendTo: place.key, send: send(mode), item, note: `Added to work item ${item.id}, in its side task.`, result: mode === "steer" ? "It goes into its current work at its next step. The result comes back to you." : undefined };
    }

    /** New work in the main session: a new work item there. */
    function toMain(session: number, task: string, mode: "steer" | "followUp", result: string): TaskDecision {
        const item = newItem(session, task);
        addMainItem(session, item);
        return { result, send: { text: `🎙️ ${task}`, mode }, item, note: `New work item ${item.id}.` };
    }

    /** New work for a side task: admission makes a new session while the pool has room, else gives it to one. */
    function toNewFork(session: number, task: string): TaskDecision {
        const item = newItem(session, task);
        return { fork: forkSpec(session, task, "task"), item, note: `New work item ${item.id}.` };
    }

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
        if (!cfg(task.main).queue && candidates.length) {
            candidates.sort((a, b) => a.load - b.load || a.order - b.order);
            task.target = candidates[0].key;
            const fork = typeof task.target === "number" ? forks.get(task.target) : undefined;
            if (fork) fork.given += 1;
            attachItem(task);
        }
        enqueue(task);
        if (task.action) return `Side task ${task.target} was free: it starts on the task now.`;
        return typeof task.target === "number"
            ? `Queued for side task ${task.target}, the least busy one.`
            : "Queued for the first side task that is free. Its result comes back to you.";
    }

    /** The places work can go now, each with its work items (id and goal), so the talker can name one. */
    function workList(session: number): string {
        const r = recentOf(session);
        const minutes = (since: number) => Math.max(0, Math.round((Date.now() - since) / 60_000));
        const items = (list: WorkItem[]) => {
            const current = currentOf(list);
            return [...list].sort((a, b) => b.at - a.at).slice(0, 6)
                .map((each) => `  ${each.id}: ${clip(each.goal, 100)}${each === current ? " (current)" : ""}`);
        };
        const lines = [
            `main: ${r.busySince === null ? "idle" : `working for ${minutes(r.busySince)} min${r.steps.length ? `, last step: ${clip(r.steps[r.steps.length - 1], 120)}` : ""}`}`,
            ...items(mainItems.get(session) ?? []),
            ...sideTasks(session).flatMap(([id, f]) => [
                `side:${id}: ${runsSince.has(id) ? "working" : "idle"}${f.given > 1 ? ` (${f.given - 1} more queued)` : ""}`,
                ...items(f.items),
            ]),
        ];
        return `[work]\n${lines.join("\n")}\n[/work]`;
    }

    /** Where do_task sends the work when the talker picks it (routing "model") and no open work item took it. */
    function picked(session: number, task: string, where: string): TaskDecision {
        const busy = isRunning(session);
        const open = sideTasks(session);
        if (where === "main_now") {
            const current = currentOf(mainItems.get(session) ?? []);
            if (busy && current) return toItem(session, task, current, { where: "main", items: mainItems.get(session)! });
            return busy
                ? toMain(session, task, "steer", "Sent into the main session's current work.")
                : toMain(session, task, "followUp", "The main session is idle: it starts on it now.");
        }
        if (where === "main_next") {
            return toMain(session, task, "followUp", busy ? "Queued for the main session, after its current work." : "The main session starts on it now.");
        }
        if (where.startsWith("side:")) {
            const id = Number(where.slice(5));
            const fork = open.find(([each]) => each === id);
            if (!fork) return { result: `There is no open side task ${where.slice(5)}: it may have finished. Not sent; ask the user where it should go.` };
            // The talker picked this side task: the task continues its current work item.
            const current = currentOf(fork[1].items);
            if (current) return toItem(session, task, current, { where: "fork", key: id, items: fork[1].items });
            const item = newItem(session, task);
            fork[1].items.push(item);
            return toItem(session, task, item, { where: "fork", key: id, items: fork[1].items });
        }
        // new_side_task, and anything else: admission is the same in both routing modes.
        return toNewFork(session, task);
    }

    // ---------- how a side task starts: a short handoff ----------

    /**
     * A short handoff for a fresh side task (the "handoff" start): the goal, what was decided, the files, and how to check
     * it, from what this call saw of the main session. Much shorter than its history; it may miss a decision.
     */
    function handoffFor(main: number, task: string, item?: WorkItem): string {
        const r = recentOf(main);
        const files = [...new Set(r.steps.flatMap((step) => step.match(/[\w./-]+\.[a-z]{1,5}\b/gi) ?? []))].slice(-12);
        const asks = (item?.asks ?? []).filter((ask) => ask !== task);
        const lines = [
            "Handoff from the main session (a short summary, not its whole history):",
            `- Goal: ${clip(item?.goal ?? task, 300)}`,
            ...(asks.length ? [`- Follow-ups said in the call: ${asks.map((ask) => clip(ask, 120)).join(" | ")}`] : []),
            ...(r.answer ? [`- The main session's last answer (decisions and state): ${clip(r.answer.replace(/\s+/g, " "), 900)}`] : []),
            ...(files.length ? [`- Files it worked with: ${files.join(", ")}`] : []),
            "- Checks: run the project's tests for what you change, and say what you ran.",
            "If something you need is missing here, read the code or ask in your answer; do not guess.",
        ];
        return lines.join("\n");
    }

    /** The fork the tab makes for a task or a question, as the call's settings say. */
    function forkSpec(main: number, task: string, kind: string, item?: WorkItem): ForkSpec {
        const c = cfg(main);
        return { task, kind, start: c.start, model: c.model, ...(c.start === "handoff" ? { handoff: handoffFor(main, task, item) } : {}) };
    }

    // ---------- split: independent parts side by side, then one session joins them ----------

    /** A split request: its parts' work items, which have answered, and the main session that joins them. */
    type Split = { id: string; main: number; by: string; task: string; parts: { item: WorkItem; fork?: number; answer?: string }[] };
    const splits = new Map<string, Split>();
    let splitCount = 0;

    function splitTask(main: number, by: string, task: string, parts: string[]) {
        const split: Split = { id: `s${++splitCount}`, main, by, task, parts: [] };
        const results: string[] = [];
        for (const part of parts) {
            const item = newItem(main, part);
            split.parts.push({ item });
            const done = admitTask(main, by, part, { fork: forkSpec(main, part, "task", item), item, note: `Part ${item.id}.` });
            results.push(done.result ?? "");
        }
        splits.set(split.id, split);
        return {
            result: `Split into ${parts.length} parts that run side by side (${split.parts.map((p) => p.item.id).join(", ")}); ` +
                `the main session joins their branches when all are done. ${results.filter(Boolean).join(" ")}`,
            workItem: split.parts.map((p) => p.item.id).join(","),
        };
    }

    /** A side task answered: when it was a part of a split and all parts have answered, the main session joins them. */
    async function splitPartDone(fork: number, item: WorkItem | null, text: string) {
        if (!item) return;
        for (const split of splits.values()) {
            const part = split.parts.find((each) => each.item === item);
            if (!part || part.answer !== undefined) continue;
            part.fork = fork;
            part.answer = clip(text, 600);
            if (split.parts.some((each) => each.answer === undefined)) return;
            splits.delete(split.id);
            const branches = await Promise.all(split.parts.map(async (each) => {
                const cwd = each.fork === undefined ? "" : cwdOf(each.fork);
                const branch = cwd ? (await run("git", ["-C", cwd, "rev-parse", "--abbrev-ref", "HEAD"], { timeout: 5000 }).catch(() => ({ stdout: "" }))).stdout.trim() : "";
                return `- ${each.item.id} "${clip(each.item.goal, 100)}": ${branch ? `branch ${branch}` : "no branch (same folder)"}${cwd ? ` in ${cwd}` : ""}. Its answer: ${each.answer}`;
            }));
            const join = `🎙️ The voice call split this request into parts that ran side by side, each on its own branch: "${clip(split.task, 300)}"\n` +
                `${branches.join("\n")}\nMerge these branches into this branch, fix any conflict, run the tests, and say in short what the whole change does and whether it works.`;
            tell(split.main, { kind: "side", text: `all ${split.parts.length} parts are done; the main session joins them now` });
            admitTask(split.main, split.by, join, { send: { text: join, mode: "followUp" }, note: "Joining the parts." });
            return;
        }
    }

    // ---------- updates from side tasks: milestones ----------

    /** Fork id -> how to stop its approval watch (milestones only). */
    const forkWatch = new Map<number, () => void>();

    /**
     * A side task's waits for approval: always on the board; with milestones also said in the call. Milestones also say
     * its start and a stop that is not done.
     */
    function watchFork(fork: number) {
        const f = forks.get(fork);
        if (!f || f.kind !== "task" || forkWatch.has(fork)) return;
        try {
            const source = fork as unknown as Parameters<typeof host.pendingApprovals.list>[0];
            const offCreated = host.pendingApprovals.on(source, "created", (approval) => {
                const now = forks.get(fork);
                if (!now) return;
                sideApproval.set(fork, { tool: approval.tool, text: clip(approval.summary, 160) });
                if (cfg(now.session).updates === "milestones") {
                    tell(now.session, { kind: "side", urgent: true, text: `side task ${fork} waits for approval: ${approval.tool} ${clip(approval.summary, 120)}. Approve it on screen.` });
                } else boardChanged(now.session);
            });
            const offResolved = host.pendingApprovals.on(source, "resolved", () => {
                sideApproval.delete(fork);
                boardChanged(forks.get(fork)?.session);
            });
            forkWatch.set(fork, () => {
                offCreated();
                offResolved();
            });
        } catch {
            forkWatch.set(fork, () => {});
        }
    }
    function unwatchFork(fork: number) {
        forkWatch.get(fork)?.();
        forkWatch.delete(fork);
        sideApproval.delete(fork);
        sideAnswer.delete(fork);
        sideStop.delete(fork);
        checking.delete(fork);
    }
    web.onDispose(() => {
        for (const fork of [...forkWatch.keys()]) unwatchFork(fork);
    });
    web.onDispose(host.on("run.started", ({ conversationId, session }) => {
        const f = forks.get(session);
        if (conversationId !== session || !f || f.kind !== "task" || cfg(f.session).updates !== "milestones") return;
        tell(f.session, { kind: "side", text: `side task ${session} started: ${clip(currentOf(f.items)?.goal ?? f.task, 80)}` });
    }));
    web.onDispose(host.on("run.ended", ({ conversationId, session, outcome, failure }) => {
        const f = forks.get(session);
        if (conversationId !== session || !f || f.kind !== "task" || cfg(f.session).updates !== "milestones" || outcome === "done") return;
        tell(f.session, { kind: "side", urgent: true, text: `side task ${session} stopped (${outcome}${failure ? `: ${clip(failure, 120)}` : ""})` });
    }));

    // ---------- the end of a call: everything resets ----------

    /**
     * The call of a main session ended (its last person left): its settings, side-task pool, task ids, queue, work items,
     * splits, and merge checks are forgotten, so the next call starts clean. The side-task sessions stay in the session
     * list with their branches: no work is lost; they only leave the pool. A task already running goes on, unseen.
     */
    function resetCall(main: number) {
        configs.delete(main);
        for (const task of [...tasks.values()]) if (task.main === main) finishTask(task, "call_ended");
        waiting.delete(main);
        for (const [key, task] of [...reservations]) if (task.main === main) reservations.delete(key);
        for (const [id, f] of [...forks]) {
            if (f.session !== main) continue;
            forks.delete(id);
            forkOrder.delete(id);
            gates.delete(id);
            unwatchFork(id);
        }
        for (const [id, owner] of [...retiringForks]) if (owner === main) retiringForks.delete(id);
        for (const [id, split] of [...splits]) if (split.main === main) splits.delete(id);
        mainItems.delete(main);
        itemCount.delete(main);
        gateQueue.delete(main);
        clearTimeout(boardTimers.get(main));
        boardTimers.delete(main);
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
                const c = cfg(session);
                // Split: independent parts run side by side; the main session joins them when all are done.
                const parts = c.split && c.cap > 0 && Array.isArray(args.parts)
                    ? args.parts.filter((part): part is string => typeof part === "string" && part.trim() !== "").map((part) => part.trim()).slice(0, 4)
                    : [];
                if (parts.length >= 2) return splitTask(session, request.user.id, task, parts);
                // First: an open work item this task continues (named by the talker or the user, or found from the
                // words) gets it, in that item's session, whatever is free. Else the routing rules place it as new
                // work. Then admission (admitTask) decides when it starts: at once, or in the queue.
                const confirmed = c.routing === "ask" ? str("confirmed") : "";
                let related: { item: WorkItem; place: Place } | null = null;
                if (c.together && confirmed.startsWith("item:")) {
                    related = openItems(session).find((each) => each.item.id === confirmed.slice(5)) ?? null;
                } else if (c.together && confirmed !== "new") {
                    related = routeTask(session, task, { workItem: str("work_item") || undefined });
                    if (!related && c.routing === "ask") {
                        const near = nearMiss(session, task);
                        if (near) {
                            return {
                                result: `Unsure: this may continue work item ${near.item.id} (\"${clip(near.item.goal, 80)}\"), or be separate work. Not sent yet. ` +
                                    `Ask the user one short question: is it part of that work, or separate? Then call do_task again with confirmed \"item:${near.item.id}\" or \"new\".`,
                            };
                        }
                    }
                }
                let plan: TaskDecision;
                if (related) plan = toItem(session, task, related.item, related.place);
                else if (c.cap === 0) plan = picked(session, task, "main_next");
                else if (typeof args.where === "string") plan = picked(session, task, args.where.trim());
                else if (!isRunning(session)) plan = picked(session, task, "main_next");
                else if (args.part_of_current_work === true && confirmed !== "new") plan = picked(session, task, "main_now");
                else plan = toNewFork(session, task);
                return admitTask(session, request.user.id, task, plan);
            }
            case "ask": {
                const question = str("question");
                if (!question) return { result: "No question given." };
                const about = str("about") || "work";
                return { result: "Asked. The answer comes back to you when it is ready.", fork: forkSpec(session, question, about === "web" ? "research" : about === "code" ? "scout" : "ask") };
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
     * Fork session id -> the main session it works beside, its kind, how many tasks it was given since it was last idle
     * (for spreading work), and its work items (the work it holds, with their follow-ups; the current one is the one
     * given last). A task's fork stays in the pool after its answer and takes more tasks; a question's fork leaves when
     * it answers.
     */
    const forks = new Map<number, { session: number; kind: string; task: string; given: number; items: WorkItem[] }>();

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
            cap: cfg(task.main).cap, arm: cfg(task.main).queue ? "fifo" : "least",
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
        boardChanged(task.main);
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
            attachItem(task);
        }
        // The tab sends with the original person's sign-in. Do not send as the worker's last requester.
        web.send("task-ready", { id: task.id }, { to: task.by });
        boardChanged(task.main);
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
                const { cap, maxSide, queue: shared } = cfg(main);
                if (active >= cap) continue;
                if (id === undefined) {
                    const idle = open.filter(([side]) => !isBusy(side));
                    if (shared || saved >= maxSide) {
                        id = idle.find(([side]) => side === freed)?.[0] ?? idle[0]?.[0];
                    }
                    if (id === undefined && saved >= maxSide) continue;
                }
            }
            queue.splice(queue.indexOf(task), 1);
            reserve(task, id === undefined
                ? { fork: forkSpec(main, task.text, "task", task.item) }
                : { sendTo: id, send: { text: `🎙️ ${task.text}`, mode: "followUp" } });
        }
        if (!queue.length) waiting.delete(main);
    }

    function enqueue(task: VoiceTask) {
        let queue = waiting.get(task.main);
        if (!queue) waiting.set(task.main, (queue = []));
        queue.push(task);
        pump(task.main);
        boardChanged(task.main);
    }

    function admitTask(main: number, by: string, text: string, plan: TaskDecision) {
        // No send and no fork: the follow-up joined a task that still waits (see toItem), or there is nothing to do.
        if (!plan.send && !plan.fork) return { result: plan.result, workItem: plan.item?.id };
        const task: VoiceTask = {
            id: `vcp-${randomUUID()}`, order: ++nextOrder, main, by, text,
            askedAt: Date.now(), startedAt: null, item: plan.item,
        };
        tasks.set(task.id, task);
        logTask(task, "asked");
        let result: string;
        if (plan.send) {
            task.target = plan.sendTo ?? main;
            const fork = typeof task.target === "number" ? forks.get(task.target) : undefined;
            if (fork) fork.given += 1;
            attachItem(task);
            // A steer goes to a running session. A fork the page still makes (a task id) waits in the queue, and
            // bindFork gives it the session once there is one.
            if (plan.send.mode === "steer" && typeof task.target === "number") {
                reserve(task, { sendTo: task.target, send: plan.send });
            } else {
                enqueue(task);
            }
            result = task.action ? plan.result ?? "The task starts now." : `Queued for ${task.target === main ? "the main session" : `side task ${task.target}`}.`;
        } else {
            const { active, saved } = pool(main);
            if (active >= cfg(main).cap || saved >= cfg(main).maxSide) {
                result = toLeastBusy(task);
            } else {
                enqueue(task);
                result = task.action ? "A side task starts beside the main session." : "Queued for a side task.";
            }
        }
        // `queuedFor`: the side task a waiting task is given to (least busy), so the page and the tests know its place.
        return {
            result: [plan.note, result].filter(Boolean).join(" "), taskId: task.id, workItem: plan.item?.id,
            ...(!task.action && typeof task.target === "number" ? { queuedFor: task.target } : {}),
        };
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
        attachItem(task);
        boardChanged(task.main);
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
        unwatchFork(id);
        for (const task of tasks.values()) {
            if (task.target === id && (!keepSlot || task.startedAt === null)) finishTask(task, "cancelled");
        }
        if (main !== undefined && refill) pump(main);
        boardChanged(main);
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
        if (!task && kind === "task" && !forks.has(fork) && pool(session).saved >= cfg(session).maxSide) {
            throw web.error(409, "The side-session pool is full.");
        }
        forks.set(fork, { session, kind, task: clip(String(request.body.task ?? ""), 200), given: 1, items: [] });
        if (task) bindFork(task, fork);
        watchFork(fork);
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
        if (!task && kind === "task" && pool(session).saved >= cfg(session).maxSide) {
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
            forks.set(id, { session, kind, task: clip(message, 200), given: 1, items: [] });
            if (task && tasks.has(task.id)) bindFork(task, id);
            watchFork(id);
            return { session: started.session, how };
        } finally {
            if (task && --freshStarting === 0) freshEnds.clear();
        }
    }, { conversation: "id" });

    // The board now, for a page that opens during a call (later changes come as "tasks" events).
    web.route("GET", "tasks", async (request) => {
        const session = Number(request.query.get("session"));
        if (!request.sessions().some((each) => each.id === session)) throw web.error(404, "No such session");
        return boardOf(session);
    });

    web.route("GET", "forks", async (request) => {
        const session = Number(request.query.get("session"));
        return [...forks.entries()].filter(([, f]) => f.session === session).map(([id, f]) => ({ id, ...f, task: currentOf(f.items)?.goal ?? "" }));
    });

    web.route("POST", "notes", async (request) => {
        // At the call's end: the notes not sent yet, for the page to send.
        return { text: takeNotes(Number(request.body.session)) };
    });

    // Each answer and tool result of a session in a call goes to the talker. Only the session itself, not its subagents.
    const inCall = (id: unknown) => calls.has(Number(id));

    // ---------- the merge gate: a side task is "ready" only when its branch merges with main and the tests pass ----------

    /** Each side task's last merge check, by fork id: the verified ones join the combined check of the next ones. */
    const gates = new Map<number, { at: number; check: MergeCheck }>();
    /** One check at a time for each main session, so each one sees the side tasks verified before it, in order. */
    const gateQueue = new Map<number, Promise<unknown>>();
    const cwdOf = (id: number) => host.cwdOf(id as unknown as Parameters<typeof host.cwdOf>[0]);

    function gateFork(session: number, fork: number): Promise<{ check: MergeCheck; ms: number }> {
        const turn = (gateQueue.get(session) ?? Promise.resolve()).then(async () => {
            const others = [...gates.entries()]
                .filter(([id, g]) => id !== fork && g.check.state === "verified" && forks.get(id)?.session === session)
                .sort(([, a], [, b]) => a.at - b.at)
                .map(([, g]) => g.check.head);
            const started = Date.now();
            const check = await checkFork(cwdOf(session), cwdOf(fork), { others });
            gates.set(fork, { at: Date.now(), check });
            return { check, ms: Date.now() - started };
        });
        gateQueue.set(session, turn.catch(() => {}));
        return turn;
    }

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
        const update = {
            kind: "helper",
            // The work item the answer is about: the one the side task was given last.
            tool: fork.kind === "task" ? `side task ${conversationId}, work item ${currentOf(fork.items)?.id ?? "?"} "${clip(currentOf(fork.items)?.goal ?? "", 60)}"` : fork.kind,
            text: clip(text, 3000),
            fork: Number(conversationId),
            archive: fork.kind !== "task",
        };
        if (fork.kind !== "task") return tell(fork.session, update);
        sideAnswer.set(Number(conversationId), { text, at: Date.now() });
        sideStop.delete(Number(conversationId));
        gates.delete(Number(conversationId));
        void splitPartDone(Number(conversationId), currentOf(fork.items), text);
        // Merge check off: the side task's own word is the answer, as before.
        if (!cfg(fork.session).mergeCheck) return tell(fork.session, update);
        checking.add(Number(conversationId));
        // A task's answer goes to the call at once, with the merge check pending; the check's result follows when it is
        // done (a real test suite can take minutes). The talker may call the work ready only when the check says verified.
        tell(fork.session, { ...update, merge: { state: "checking", text: "checking the merge with main and running the tests" } });
        void gateFork(fork.session, Number(conversationId)).finally(() => {
            checking.delete(Number(conversationId));
            boardChanged(fork.session);
        }).then(
            ({ check, ms }) => tell(fork.session, {
                kind: "merge",
                tool: update.tool,
                fork: update.fork,
                text: mergeSentence(check),
                merge: {
                    state: check.state,
                    text: mergeSentence(check),
                    base: check.base,
                    head: check.head,
                    files: check.files.slice(0, 20),
                    detail: clip(check.detail, 1500),
                    ms,
                },
            }),
        );
    }

    web.route("GET", "merge-check", async (request) => {
        const fork = Number(request.query.get("fork"));
        const tracked = forks.get(fork);
        if (tracked === undefined || !request.sessions().some((each) => each.id === tracked.session)) throw web.error(404, "No such side task");
        const gate = gates.get(fork);
        return gate ? { at: gate.at, ...gate.check, text: mergeSentence(gate.check) } : null;
    });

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
