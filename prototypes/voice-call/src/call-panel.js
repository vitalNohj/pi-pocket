// PROTOTYPE: the call panel's views. Tabs (Talk, Transcript, Work, Timings), the Work tab's task board, the live
// captions, the Timings bar chart, and the engines in plain words. app.js owns the call; this file only draws.
import { STT, TTS, resolveTalker, talkerLabel } from "./prefs.js";

const TAB_KEY = "x.voice-call-proto.tab";
export const TABS = ["talk", "transcript", "work", "timings"];

const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const ICONS = {
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    spin: '<path d="M21 12a9 9 0 1 1-9-9"/>',
    shield: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="M12 8v5M12 16v.5"/>',
    merge: '<circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="12" r="2"/><path d="M6 7v10M6 9c0 3 4 3 10 3"/>',
    check: '<circle cx="12" cy="12" r="9"/><path d="M8 12l3 3 5-6"/>',
    alert: '<path d="M12 3l10 18H2z"/><path d="M12 10v4M12 17v.5"/>',
    x: '<circle cx="12" cy="12" r="9"/><path d="M9 9l6 6M15 9l-6 6"/>',
    stop: '<circle cx="12" cy="12" r="9"/><rect x="9" y="9" width="6" height="6" rx="1"/>',
    idle: '<circle cx="12" cy="12" r="9"/><path d="M8 12h8"/>',
    answer: '<path d="M4 5h16v11H9l-5 4z"/>',
    open: '<path d="M14 4h6v6M20 4l-9 9"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
};
const icon = (name) => `<svg viewBox="0 0 24 24" aria-hidden="true"${name === "spin" ? ' class="vcp-spin"' : ""}>${ICONS[name]}</svg>`;

/** The engines of the next call, in plain words, for the Talk tab before a call. */
export function engineSentence(settings, models) {
    const stt = STT[settings.sttModel];
    const tts = TTS[settings.ttsEngine];
    const hears = stt?.dictation ? "the browser's dictation" : stt?.short ?? settings.sttModel;
    const voice = tts?.system ? "a system voice" : `the ${tts?.short ?? settings.ttsEngine} voice`;
    const local = !stt?.dictation && !tts?.system;
    return `Pi hears you with ${hears} and answers with ${talkerLabel(resolveTalker(settings.talkerModel, models))} in ${voice}${local ? ", all in this browser" : ""}.`;
}

/** A real tablist: click, arrow keys, Home and End. The chosen tab is kept for the browser tab (sessionStorage). */
export function createTabs(root, onSelect) {
    const list = root.querySelector('[role="tablist"]');
    const tab = (name) => root.querySelector(`#tab-${name}`);
    let current = "talk";
    try {
        const saved = sessionStorage.getItem(TAB_KEY);
        if (TABS.includes(saved)) current = saved;
    } catch {}
    function select(name, { focus = false } = {}) {
        current = name;
        for (const each of TABS) {
            const on = each === name;
            tab(each).setAttribute("aria-selected", String(on));
            tab(each).tabIndex = on ? 0 : -1;
            root.querySelector(`#pane-${each}`).hidden = !on;
        }
        try { sessionStorage.setItem(TAB_KEY, name); } catch {}
        if (focus) tab(name).focus();
        onSelect?.(name);
    }
    list.addEventListener("click", (event) => {
        const button = event.target.closest('[role="tab"]');
        if (button) select(button.dataset.tab);
    });
    list.addEventListener("keydown", (event) => {
        const at = TABS.indexOf(current);
        const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: TABS.length - 1 }[event.key];
        if (to === undefined) return;
        event.preventDefault();
        select(TABS[(to + TABS.length) % TABS.length], { focus: true });
    });
    select(current);
    return { select, get current() { return current; } };
}

// ---------- the Work tab: the task board ----------

const STATES = {
    starting: { word: "Starting", tone: "accent", icon: "spin", now: 0 },
    queued: { word: "Queued", tone: "muted", icon: "clock", now: -1 },
    working: { word: "Working", tone: "accent", icon: "spin", now: 0 },
    "needs-approval": { word: "Needs approval", tone: "warn", icon: "shield", now: 0, need: "needs approval", open: "Open to approve" },
    checking: { word: "Checking", tone: "accent", icon: "merge", now: 2 },
    ready: { word: "Ready to merge", tone: "ok", icon: "check", now: 3 },
    conflict: { word: "Conflict", tone: "err", icon: "alert", now: 2, need: "has a conflict with main", open: "Open to fix" },
    "tests-failed": { word: "Tests fail", tone: "err", icon: "x", now: 2, need: "fails its tests", open: "Open to fix" },
    "not-merged": { word: "Not merged", tone: "warn", icon: "merge", now: 2, open: "Open to check" },
    answered: { word: "Answered", tone: "ok", icon: "answer", now: 1 },
    stopped: { word: "Stopped", tone: "warn", icon: "stop", now: 0, need: "stopped", open: "Open to see why" },
    idle: { word: "Idle", tone: "muted", icon: "idle", now: 0 },
};
const STEPS = ["Started", "Answered", "Merge check", "Ready"];
/** The states the Work tab's badge counts: the person must act. */
const BADGE = new Set(["needs-approval", "conflict", "tests-failed", "stopped"]);
const LANES = [
    { id: "you", title: "Needs you" },
    { id: "working", title: "Working" },
    { id: "ready", title: "Ready to merge" },
    { id: "done", title: "Done or idle" },
];

function laneOf(side) {
    if (BADGE.has(side.state) || side.state === "not-merged") return "you";
    if (side.state === "ready" || (side.state === "answered" && !side.merge)) return "ready";
    if (side.state === "idle") return "done";
    return "working";
}

function steps(state, answered) {
    const s = STATES[state] ?? STATES.idle;
    const now = state === "idle" && answered ? 1 : s.now;
    const reached = STEPS.slice(0, now + 1).join(", ") || "none yet";
    return `<ol class="vcp-steps" aria-label="Steps reached: ${reached}">${STEPS.map((step, i) =>
        `<li class="${i < now ? "done" : i === now ? "now" : ""}"><span>${step}</span></li>`).join("")}</ol>`;
}

const sentence = (text) => /[.!?)]$/.test(text) ? text : `${text}.`;

function why(side) {
    const answer = side.answer ? sentence(`Answered: ${side.answer}`) : "";
    const merge = side.merge?.text ? sentence(`Merge check: ${side.merge.text}`) : "";
    switch (side.state) {
        case "needs-approval": {
            const what = `${side.approval?.tool ?? ""} ${side.approval?.text ?? ""}`.trim();
            return `Waits for approval${what ? `: <code class="vcp-mono">${esc(what)}</code>` : "."}`;
        }
        case "working":
            return `Working on it.${side.queued ? ` ${side.queued} more ${side.queued === 1 ? "task waits" : "tasks wait"} for it.` : ""}`;
        case "checking": return `${esc(answer)} Checking the merge with main and running the tests.`.trim();
        case "stopped": return esc(`Stopped (${side.stop?.outcome ?? "stopped"}${side.stop?.text ? `: ${side.stop.text}` : ""}).`);
        default: return esc([answer, merge].filter(Boolean).join(" ")) || (side.state === "idle" ? "Nothing to do now." : "");
    }
}

function sideCard(side) {
    const s = STATES[side.state] ?? STATES.idle;
    const you = laneOf(side) === "you";
    const items = side.items ?? [];
    const item = items.find((each) => each.id === side.workItem) ?? items.at(-1);
    const files = ["conflict", "tests-failed"].includes(side.state) && side.merge?.files?.length
        ? `<span>Files</span>${side.merge.files.map((file) => `<code class="vcp-mono">${esc(file)}</code>`).join("")}` : "";
    const asks = (item?.asks ?? []).map((ask) => `<span>Follow-up: “${esc(ask)}”</span>`).join("");
    const earlier = items.filter((each) => each !== item)
        .map((each) => `<span>Earlier: <code class="vcp-mono">${esc(each.id)}</code> ${esc(each.goal)}</span>`).join("");
    const meta = files || asks || earlier ? `<div class="vcp-meta">${files}${asks}${earlier}</div>` : "";
    const text = why(side);
    return `<article class="vcp-card tone-${s.tone}${you ? " you" : ""}" aria-label="Side task ${esc(side.id)}: ${esc(s.word)}">
        <div class="vcp-card-top">
            <span class="vcp-card-id" aria-hidden="true">${esc(side.id)}</span>
            <h4>${esc(side.title || "Side task")}<small>Side task ${esc(side.id)}${side.workItem ? ` · work item <code class="vcp-mono">${esc(side.workItem)}</code>` : ""}</small></h4>
            <span class="vcp-state">${icon(s.icon)}${esc(s.word)}</span>
        </div>
        ${steps(side.state, Boolean(side.answer))}
        ${text ? `<p class="vcp-why">${text}</p>` : ""}
        ${meta}
        <button type="button" class="button vcp-open${you ? " primary" : ""}" data-open="${esc(side.id)}">${icon("open")}${esc(s.open ?? "Open session")}<span class="vcp-sr"> (side task ${esc(side.id)})</span></button>
    </article>`;
}

/** A task that has no session yet: it starts a side task now, or waits for a free one. No Open button. */
function waitCard(task, state) {
    const s = STATES[state];
    return `<article class="vcp-card tone-${s.tone}" aria-label="${esc(s.word)}: ${esc(task.text)}">
        <div class="vcp-card-top">
            <span class="vcp-card-id" aria-hidden="true">…</span>
            <h4>${esc(task.text)}<small>${state === "starting" ? "A new side task starts" : "Waits for a free side task"}${task.workItem ? ` · work item <code class="vcp-mono">${esc(task.workItem)}</code>` : ""}</small></h4>
            <span class="vcp-state">${icon(s.icon)}${esc(s.word)}</span>
        </div>
        ${steps(state, false)}
    </article>`;
}

/**
 * Draws the board into the Work tab. Keeps the focus on the same Open button. Returns what the badge and the Talk
 * tab's banner need: the side tasks that need the person, in board order.
 */
export function renderBoard(root, board) {
    const sides = Array.isArray(board?.sides) ? board.sides : [];
    const starting = Array.isArray(board?.starting) ? board.starting : [];
    const queued = Array.isArray(board?.queued) ? board.queued : [];
    const focused = root.ownerDocument.activeElement?.closest?.("[data-open]")?.dataset.open;
    const head = root.querySelector("#boardHead");
    const lanes = root.querySelector("#lanes");
    if (!board) {
        head.textContent = "Side tasks show here during a call.";
        lanes.innerHTML = "";
        return [];
    }
    const cap = Number(board.cap) || 0;
    head.textContent = `${board.active ?? 0} of ${cap} side tasks working${queued.length ? ` · ${queued.length} waiting` : ""}`;
    if (!sides.length && !starting.length && !queued.length) {
        lanes.innerHTML = '<p class="vcp-lane-empty">No side tasks in this call. When you ask for work while the main session is busy, it shows here as a card.</p>';
        return [];
    }
    const cards = { you: [], working: [], ready: [], done: [] };
    for (const side of sides) cards[laneOf(side)].push(sideCard(side));
    for (const task of starting) cards.working.push(waitCard(task, "starting"));
    for (const task of queued) cards.working.push(waitCard(task, "queued"));
    lanes.innerHTML = LANES.filter((lane) => cards[lane.id].length).map((lane) => `
        <section class="vcp-lane" aria-labelledby="lane-${lane.id}">
            <h3 id="lane-${lane.id}">${lane.title} <span class="vcp-n">${cards[lane.id].length}</span></h3>
            <div class="vcp-cards">${cards[lane.id].join("")}</div>
        </section>`).join("");
    if (focused !== undefined) lanes.querySelector(`[data-open="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
    return sides.filter((side) => BADGE.has(side.state));
}

/** The Talk tab's banner text for the side tasks that need the person. */
export function needsText(needs) {
    if (!needs.length) return "";
    const first = needs[0];
    const more = needs.length - 1;
    return `<b>Side task ${esc(first.id)} ${esc(STATES[first.state]?.need ?? "needs you")}</b>${more ? ` and ${more} more need${more === 1 ? "s" : ""} you` : ""}`;
}

// ---------- Talk: live captions ----------

/** Splits a reply after its first `count` words: the words already heard, and the rest. */
export function splitHeard(text, count) {
    if (count <= 0) return ["", text];
    const parts = text.split(/(\s+)/);
    let words = 0;
    let i = 0;
    for (; i < parts.length && words < count; i++) if (parts[i].trim()) words++;
    return [parts.slice(0, i).join(""), parts.slice(i).join("")];
}

// ---------- Talk: the last call ----------

/** Fills the "Last call" card from the transcript; hides it when nobody said anything. */
export function showLastCall(root, startedAt) {
    const chat = root.querySelector("#chat");
    const card = root.querySelector("#lastCall");
    const you = [...chat.querySelectorAll(".msg.user")];
    const pi = [...chat.querySelectorAll(".msg.assistant:not(.nudge)")].filter((each) => each.textContent !== "…");
    if (!you.length && !pi.length) {
        card.hidden = true;
        return;
    }
    const at = startedAt ? new Date(startedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
    root.querySelector("#lastHead").textContent = ["Last call", at, `${you.length} ${you.length === 1 ? "turn" : "turns"}`].filter(Boolean).join(" · ");
    root.querySelector("#lastYou").textContent = you.length ? `You: ${you.at(-1).textContent}` : "";
    root.querySelector("#lastPi").textContent = pi.length ? `Pi: ${pi.at(-1).textContent}` : "";
    root.querySelector("#lastYou").hidden = !you.length;
    root.querySelector("#lastPi").hidden = !pi.length;
    card.hidden = false;
}

// ---------- Timings: the steps of the last turn as bars ----------

/** steps: [label, ms after the person stopped (or null), note]. Each bar spans from the step before to this one. */
export function fallHtml(steps) {
    const most = Math.max(1, ...steps.map(([, ms]) => ms ?? 0));
    let before = 0;
    return steps.map(([label, ms, note]) => {
        const has = ms !== null && ms !== undefined;
        const from = (100 * before) / most;
        const width = has ? (100 * Math.max(0, ms - before)) / most : 0;
        if (has) before = Math.max(before, ms);
        return `<li><span>${esc(label)}${note ? ` · <span class="vcp-note">${esc(note)}</span>` : ""}</span>
            <span class="vcp-ms">${has ? `${Math.round(ms)} ms` : "—"}</span>
            <span class="vcp-bar" aria-hidden="true">${has ? `<i style="--from:${from.toFixed(1)}%;--w:${width.toFixed(1)}%"></i>` : ""}</span></li>`;
    }).join("");
}
