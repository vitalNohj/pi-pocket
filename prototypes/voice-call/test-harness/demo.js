// Use the built drop-in entry point. It imports app.js and mounts the real panel with this stub Pocket.
import { h, render } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import htm from "htm";
import setup from "../ext/voice-call-proto/index.js";

const html = htm.bind(h);
const $ = (id) => document.getElementById(id);
const reports = [];
const turns = [];
const toolRequests = [];
const acknowledged = [];
let nextTask;
let saved = {};
let panelSpec, sheetSpec;
let eventListener;
const listeners = new Map();
let board = null;
let opener;

function Switch({ on, disabled, label, onChange }) {
    return html`<button type="button" role="switch" aria-checked=${String(on)} aria-label=${label}
        class=${`switch ${on ? "on" : ""}`} disabled=${disabled} onClick=${onChange}><span></span></button>`;
}

function close() {
    render(null, $("demo-sheet"));
    $("demo").inert = false;
    opener?.focus();
}

const pocket = {
    html, useEffect, useLayoutEffect, useRef, useState, Switch,
    style(path) {
        const style = document.createElement("style");
        style.textContent = `@import url("/ext/voice-call-proto/${path}") layer(pocket);`;
        document.head.append(style);
    },
    panel: (spec) => { panelSpec = spec; },
    sheet: (spec) => { sheetSpec = spec; },
    launcher() {},
    arrange() {},
    // One session, "demo": the call belongs to it.
    conversationId: () => "demo",
    openConversation() {},
    openPanel() { panelOpen = true; showPanel(); },
    closePanel() { panelOpen = false; showPanel(); },
    notify(level, message) { console[level](message); },
    menu(spec) {
        function open() {
            toggleMenu(false);
            $("menu-toggle").focus();
            pocket.openSheet(spec.sheet);
        }
        function draw() {
            render(html`<button type="button" class="list-item" onClick=${open}>
                <span>${spec.label}</span><span class="muted small">${spec.hint}</span>
            </button>`, $("demo-menu"));
        }
        draw();
        return { update(patch) { Object.assign(spec, patch); draw(); } };
    },
    openSheet(id) {
        if (id !== sheetSpec.id) throw new Error("Unknown sheet");
        opener = document.activeElement;
        $("demo").inert = true;
        const scrimPress = (event) => { if (event.target === event.currentTarget) close(); };
        render(html`<div class="overlay" onMouseDown=${scrimPress}>
            <section class=${`sheet ${sheetSpec.wide ? "wide" : ""}`} role="dialog" aria-modal="true"
                aria-label=${sheetSpec.title} tabIndex="-1">
                <header class="sheet-head"><h2>${sheetSpec.title}</h2><button onClick=${close}>Close</button></header>
                <div class="sheet-body"><${sheetSpec.component} close=${close} pocket=${pocket} /></div>
            </section>
        </div>`, $("demo-sheet"));
        $("demo-sheet").querySelector("[role=dialog]").focus();
    },
    // "delta" carries the talker's words. Other events (thinker, tasks) come only from voiceHarness.emit().
    on(type, listener) {
        if (type !== "delta") {
            listeners.set(type, listener);
            return () => listeners.delete(type);
        }
        eventListener = listener;
        return () => { eventListener = null; };
    },
    async api(path, body, { method } = {}) {
        if (path === "prefs" && method === "PUT") saved = structuredClone(body);
        if (path === "prefs") return structuredClone(saved);
        if (path === "models") return ["claude-haiku-5-5", "grok-4-7-build-fast", "gpt-6-luna"];
        if (path === "timings") reports.push(body);
        if (path === "talk") {
            turns.push(body);
            if (nextTask && body.tools) {
                const task = nextTask;
                nextTask = null;
                return { text: "", toolCalls: [{ name: "do_task", args: JSON.stringify({ task }) }] };
            }
            const text = "I am here. What should we work on?";
            eventListener?.({ id: body.id, text });
            return { text, server: { firstDelta: 10, headers: 5 } };
        }
        if (path === "tool") {
            toolRequests.push(body);
            return { result: "Queued as w1.", receipt: "I queued that as a side task." };
        }
        if (path === "result-seen") acknowledged.push(body.id);
        if (path === "task-ready") return { ids: [] };
        if (path.startsWith("tasks?")) return board ?? {};
        if (path === "notes") return { text: "" };
        if (path === "call") return { active: Boolean(body?.active) };
        return {};
    },
};

function toggleMenu(open) {
    $("demo-menu").hidden = !open;
    $("menu-toggle").setAttribute("aria-expanded", String(open));
}

let panelOpen = true;
function showPanel() {
    $("panel").closest("section").hidden = !panelOpen;
    render(panelOpen ? h(panelSpec.component, { pocket }) : null, $("panel"));
}

// Do not open a microphone in the preview. The automated check replaces this guard with a media stub.
if (!window.voiceMediaStub) {
    navigator.mediaDevices.getUserMedia = async () => { throw new Error("No microphone in this preview."); };
}
setup(pocket);
showPanel();
$("panel-toggle").onclick = () => { panelOpen = !panelOpen; showPanel(); };
$("menu-toggle").onclick = () => toggleMenu($("demo-menu").hidden);
window.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !event.defaultPrevented && $("demo-sheet").firstElementChild) close();
});
window.voiceHarness = {
    reports, turns, toolRequests, acknowledged, get saved() { return saved; },
    set nextTask(task) { nextTask = task; },
    /** A server event, as Pocket sends it ("thinker", "tasks"). */
    emit: (type, data) => listeners.get(type)?.(data),
    /** What GET tasks answers. */
    set board(next) { board = next; },
};
