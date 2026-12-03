// PROTOTYPE, throwaway: the browser module of voice-call-proto. A "Voice call" panel in the session: its button is in
// the session's top bar (and a tile in the places on a phone), as the design puts the call button on each session.
// The call belongs to the tab, not to the panel: closing or minimizing the panel, or opening another session, keeps it
// running, and a floating bubble shows it. The bubble can be dragged to any edge; a tap goes back to the call's session.
import { callConfig, createOrb, createPrefs, createSettingsSheet, menuHint, mount, startFork, takeOldForkSettings } from "./app.js";

export const pocketApi = 1;

/** A phone handset, as a 24×24 stroked path. */
const PHONE =
    "M5 4h4l2 5-2.5 1.5a11 11 0 005 5L15 13l5 2v4a2 2 0 01-2 2A16 16 0 013 6a2 2 0 012-2";

const base = new URL(".", import.meta.url).href;

// The pill's words for what the call does now, and its clock (m:ss, or h:mm:ss).
const PHASE_WORDS = {
    loading: "Connecting", listening: "Listening", user: "You're talking", thinking: "Thinking",
    speaking: "Speaking", muted: "Muted",
};
const clock = (ms) => {
    const s = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(s / 3600);
    const mm = String(Math.floor((s % 3600) / 60)).padStart(h ? 2 : 1, "0");
    return `${h ? `${h}:` : ""}${mm}:${String(s % 60).padStart(2, "0")}`;
};
const WIDTH_KEY = "x.voice-call-proto.width";
const BUBBLE_KEY = "x.voice-call-proto.bubble";
// PROTOTYPE HACK: Pi Pocket gives extensions no place for its chat column, top bar or message box, so the capsule finds
// them by their theme-surface `data-part` names (docs/extensions/reference/theme-surface.md) and measures them. When one
// is not found, the capsule centres on the window and docks 12 px from its top or bottom.
const BUBBLE_ANCHORS = {
    pane: '[data-part~="pane"]',
    column: '[data-part~="transcript"]',
    topbar: '[data-part~="topbar"]',
    messageBox: '[data-part~="message-box"]',
    composer: '[data-part~="composer"]',
};

export default function setup(pocket) {
    const { html, useEffect, useRef } = pocket;

    pocket.style("look.css");
    const prefs = createPrefs({
        get: () => pocket.api("prefs"),
        put: (body) => pocket.api("prefs", body, { method: "PUT" }),
        models: () => pocket.api("models"),
        onError: (message) => pocket.notify("error", message),
    });
    pocket.sheet({ id: "settings", title: "Voice calls", component: createSettingsSheet(pocket, prefs), wide: true });
    const menu = pocket.menu({ id: "settings", label: "Voice calls", hint: menuHint(prefs.get()), sheet: "settings" });
    const stopMenu = prefs.subscribe((data) => menu.update({ hint: menuHint(data) }));
    prefs.refresh().then(() => {
        // The fork setting this browser kept before it joined the voice call settings: moved there once.
        const old = takeOldForkSettings();
        if (old) prefs.set(old);
    }).catch(() => {});

    let n = 0;

    /** Streams one talker reply: words come as `delta` events while the route runs; its answer has the whole text. */
    async function talk(payload, signal, onDelta) {
        const id = `${Date.now()}-${++n}`;
        let got = "";
        let firstEvent = null;
        const t0 = performance.now();
        const stop = pocket.on("delta", (event) => {
            if (event?.id === id && !signal.aborted) {
                firstEvent ??= Math.round(performance.now() - t0);
                got += event.text;
                onDelta(event.text);
            }
        });

        try {
            const { text, server, toolCalls, usage, sent, work } = await pocket.api("talk", { ...payload, id, sentAt: Date.now() }, { signal });
            const answered = Math.round(performance.now() - t0);

            // Words whose event was dropped or late.
            if (!signal.aborted && text.length > got.length && text.startsWith(got)) {
                onDelta(text.slice(got.length));
            }

            // firstEvent: when the first words reached this page through the app's event stream (null: none did, and
            // the words came only with the route's answer at `answered`).
            return { server, roundTrip: answered, answered, firstEvent, gotByEvent: got.length, total: text.length, toolCalls: toolCalls ?? [], usage, sent, work };
        } finally {
            stop();
        }
    }

    // ---------- the call, kept for the tab ----------

    // Where the call's page waits while no panel shows it: in the page, out of sight, so it keeps running.
    const holder = document.createElement("div");
    holder.className = "vcp-holder";
    holder.hidden = true;
    document.body.append(holder);

    const callRoot = document.createElement("div");
    holder.append(callRoot);
    let panelShown = false;
    let callConversation = null;
    let callKey = null;
    let linkReady = null;
    let latest = { phase: "off", muted: false, active: false };

    // The bubble first: the call tells it its state as soon as it mounts.
    // openTask(update): the card's Open button opens the side task's session.
    const bubble = createBubble({ openTask: (update) => { if (update?.fork) pocket.openConversation(update.fork); } });
    // The session behind the call: the talker's tools reach it, with this person's own sign-in and checks; its agent's
    // work comes back as `thinker` events, which the talker says.
    const core = async (path, body) => {
        const res = await fetch(path, {
            method: "POST",
            headers: { "content-type": "application/json", "X-Pocket": "1" },
            body: JSON.stringify(body),
        });
        if (!res.ok) {
            const error = new Error(`${res.status} ${(await res.text()).slice(0, 200)}`);
            error.status = res.status;
            throw error;
        }
        return res.json();
    };

    // The server reserves a worker. Only one tab of the person who asked can claim the send.
    async function dispatchTask({ id }) {
        let claimed = false;
        let submitted = false;
        const submit = (path, body, marker) => {
            submitted = true;
            return core(path, { ...body, text: marker + body.text, requestId: id });
        };
        try {
            const { session, action, marker } = await pocket.api("task-claim", { id });
            if (!action) return;
            claimed = true;
            if (action.fork) {
                await startFork({
                    core: (path, body) => path.endsWith("/submit") ? submit(path, body, marker) : core(path, body),
                    api: (path, body) => {
                        if (path.startsWith("fresh/")) submitted = true; // This route both starts and submits.
                        return pocket.api(path, { ...body, dispatchId: id });
                    },
                    session,
                    ...action.fork,
                });
            } else if (action.send) {
                await submit(`/api/c/${action.sendTo}/submit`, action.send, marker);
            }
        } catch (error) {
            // A dropped response does not tell us if the message was filed. Wait for its marker; never retry the send.
            const rejected = [400, 401, 403, 404, 409, 410, 422, 429].includes(error.status);
            if (claimed && (!submitted || rejected)) await pocket.api("task-failed", { id }).catch(() => {});
            pocket.notify("error", `Voice task: ${error.message}`);
        }
    }
    const stopTaskReady = pocket.on("task-ready", dispatchTask);
    const recoverTasks = () => pocket.api("task-ready").then(({ ids }) => {
        for (const id of ids) void dispatchTask({ id });
    }).catch(() => {});
    window.addEventListener("online", recoverTasks);
    document.addEventListener("visibilitychange", recoverTasks);
    void recoverTasks();

    const link = {
        /** A message in the session: `followUp` waits for its current work, `steer` goes in at its next step. */
        send: (session, text, mode = "followUp") =>
            core(`/api/c/${session}/submit`, { text, mode, requestId: `voice-${crypto.randomUUID()}` }),
        abort: (session) => core(`/api/c/${session}/abort`, {}),
        tool: async (session, name, args, request) => {
            const key = callKey;
            await linkReady;
            if (session !== callConversation || key !== callKey || !key) throw new Error("This voice call is no longer active.");
            const result = await pocket.api("tool", { ...request, session, name, args, key });
            // Also try the claims directly in case the event stream was reconnecting.
            for (const id of result.taskIds ?? (result.taskId ? [result.taskId] : [])) void dispatchTask({ id });
            return result;
        },
        /** A fork beside the main session: a side task or a question. Its answer comes back to the call. */
        fork: (session, spec) => startFork({ core, api: (path, body) => pocket.api(path, body), session, ...spec }),
        // The app's own Changes and Files panels are not open to extensions: the talker tells the user to tap them.
        show(session) {
            if (session !== pocket.conversationId()) pocket.openConversation(session);
            pocket.closePanel();
        },
        /** A question's fork is done: archive it, so it leaves the session list. */
        archive: async (session) => {
            const res = await fetch(`/api/sessions/${session}`, {
                method: "POST",
                headers: { "content-type": "application/json", "X-Pocket": "1" },
                body: JSON.stringify({ archived: true }),
            });
            if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 200)}`);
        },
    };
    /** At the call's end, the notes not sent yet go to the session. */
    async function flushNotes(session) {
        try {
            const { text } = await pocket.api("notes", { session });
            if (text) await link.send(session, text, "followUp");
        } catch (error) {
            pocket.notify("error", `Voice call notes: ${error.message}`);
        }
    }
    const setLinked = async (session, active, key) => {
        try {
            // Whether the session works now: a run that began before the call shows in the session list.
            let busy = false;
            if (active) {
                const res = await fetch("/api/sessions", { headers: { "X-Pocket": "1" } });
                const list = res.ok ? await res.json() : [];
                busy = (list.sessions ?? list).find?.((each) => each.id === session)?.busy === true;
                if (callConversation !== session || callKey !== key) return;
            }
            // Settings hold for one call. The session's accepted work remains after unlinking.
            await pocket.api("call", { session, active, busy, key, ...(active ? { config: callConfig(prefs.get().settings) } : {}) });
            if (active && callKey !== key) await pocket.api("call", { session, key, active: false });
        } catch (error) {
            pocket.notify("error", `Voice call: ${error.message}`);
        }
    };
    function unlinkOnPageHide() {
        if (callConversation === null || !callKey) return;
        void fetch("/api/x/voice-call-proto/call", {
            method: "POST", keepalive: true, headers: { "content-type": "application/json", "X-Pocket": "1" },
            body: JSON.stringify({ session: callConversation, key: callKey, active: false }),
        }).catch(() => {});
    }
    window.addEventListener("pagehide", unlinkOnPageHide);
    // A side task's answer or merge result opens the capsule's card while the panel is closed (the capsule shows only then).
    const stopThinker = pocket.on("thinker", (update) => {
        if (!call.agent(update)) return;
        if (update.deliveryId && callKey) void pocket.api("result-seen", { id: update.deliveryId, key: callKey }).catch(() => {});
        if ((update.kind === "helper" || update.kind === "merge") && update.fork) bubble.task(update);
    });
    // The call's task board (the Work tab): read once when the call starts or the panel shows; then each change
    // comes as a "tasks" event.
    const isCallSession = (session) => callConversation !== null && String(session) === String(callConversation);
    const stopTasks = pocket.on("tasks", (board) => {
        if (isCallSession(board?.session)) call.tasks(board);
    });
    async function readTasks() {
        const session = callConversation;
        if (session === null) return;
        try {
            const board = await pocket.api(`tasks?session=${encodeURIComponent(session)}`);
            if (isCallSession(session)) call.tasks(board);
        } catch {
            // No board for this session (not in a call on the server yet): the next "tasks" event brings it.
        }
    }

    const call = mount(callRoot, {
        base,
        talk,
        warm: () => pocket.api("warm", {}),
        prefs,
        link,
        openSettings: () => pocket.openSheet("settings"),
        // keepalive: a start stage is sent even when the tab dies just after (a phone killing it for memory).
        report: (data, { keepalive = false } = {}) => keepalive
            ? fetch("/api/x/voice-call-proto/timings", {
                method: "POST",
                keepalive: true,
                headers: { "content-type": "application/json", "X-Pocket": "1" },
                body: JSON.stringify(data),
            })
            : pocket.api("timings", data),
        callConversation: () => callConversation,
        onStart: () => {
            callConversation = pocket.conversationId();
            if (callConversation !== null) {
                callKey = crypto.randomUUID();
                linkReady = setLinked(callConversation, true, callKey);
                void linkReady.then(readTasks);
            }
        },
        /** A side task's Open button: its session, through the app's own navigation. */
        openSession: (id) => pocket.openConversation(id),
        minimize: () => pocket.closePanel(),
        onState: (next) => {
            latest = next;
            if (!next.active && callConversation !== null) {
                const ended = callConversation;
                const key = callKey;
                callConversation = callKey = null;
                void setLinked(ended, false, key).then(() => flushNotes(ended));
            }
            bubble.update();
        },
        onLevel: (phase, level) => bubble.level(phase, level),
    });


    // ---------- the floating bubble ----------

    function backToCall() {
        if (callConversation !== null && callConversation !== pocket.conversationId()) {
            pocket.openConversation(callConversation);
        }
        pocket.openPanel("call");
    }

    /** The title of a session, from the session list; null when it cannot be read. */
    async function sessionTitle(id) {
        try {
            const res = await fetch("/api/sessions", { headers: { "X-Pocket": "1" } });
            if (!res.ok) return null;
            const list = await res.json();
            return (list.sessions ?? list).find?.((each) => each.id === id)?.title ?? null;
        } catch {
            return null;
        }
    }

    // The capsule (design option 3): the call goes on while the panel is closed or another session is open. It sits
    // centred over the chat column, docked under the top bar or above the message box, and says which session the call
    // is with, what happens now, and for how long. A tap on the orb or the name goes back to that session's call; a drag
    // up or down moves it to the other dock. `task(update)` opens it into a card for a side task's news for a while.
    function createBubble({ openTask = () => {} } = {}) {
        const GAP = 12;
        const TASK_MS = 6000;
        const ICON = {
            mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0014 0M12 18v3"/>',
            micOff: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0014 0M12 18v3M3 3l18 18"/>',
            wave: '<path d="M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4"/>',
            dots: '<path d="M6 12h.01M12 12h.01M18 12h.01"/>',
            speaker: '<path d="M4 9v6h4l5 4V5L8 9z"/><path d="M16.5 8.5a5 5 0 010 7M19 6a8.5 8.5 0 010 12"/>',
            check: '<path d="M5 12.5l4.5 4.5L19 7"/>',
            alert: '<path d="M12 7v6M12 17h.01"/>',
            clock: '<circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/>',
        };
        const svg = (name, cls = "") => `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true">${ICON[name]}</svg>`;
        // An icon with each phase's words, so a phase never shows by color alone.
        const PHASE_ICON = { loading: "dots", listening: "mic", user: "wave", thinking: "dots", speaking: "speaker", muted: "micOff" };
        // The merge check's states (ext/merge-gate.ts MergeState, and "checking" while it runs).
        const MERGE_WORDS = {
            checking: "running", verified: "verified", "no-changes": "no changes", uncommitted: "uncommitted changes",
            conflict: "conflict with main", "tests-failed": "tests failed", unknown: "no result",
        };
        const MARK = { ok: "check", warn: "alert", wait: "clock" };
        const esc = (text) => String(text).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
        const reduced = matchMedia("(prefers-reduced-motion: reduce)");
        const vw = () => document.documentElement.clientWidth || innerWidth;
        const vh = () => document.documentElement.clientHeight || innerHeight;

        const el = document.createElement("div");
        el.className = "vcp-bubble";
        el.hidden = true;
        el.setAttribute("role", "region");
        el.setAttribute("aria-label", "Voice call");
        el.innerHTML = `
            <div class="vcp-bubble-row">
                <button type="button" class="vcp-bubble-main" aria-label="Back to the call" title="Back to the call · drag up or down to move">
                    <span class="vcp-bubble-canvas">${svg("micOff", "vcp-bubble-orb-mute")}</span>
                    <span class="vcp-bubble-text">
                        <span class="vcp-bubble-title">Voice call</span>
                        <span class="vcp-bubble-status"><span class="vcp-bubble-phase"></span><span aria-hidden="true">·</span><span class="vcp-bubble-time">0:00</span></span>
                    </span>
                </button>
                <button type="button" class="vcp-bubble-btn vcp-bubble-more" data-act="more" aria-label="More" aria-expanded="false" title="More">${svg("dots")}</button>
                <button type="button" class="vcp-bubble-btn" data-act="mute" aria-label="Mute" aria-pressed="false" title="Mute">
                    <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0014 0M12 18v3"/><path class="vcp-mic-slash" d="M3 3l18 18"/></svg>
                </button>
                <button type="button" class="vcp-bubble-btn vcp-bubble-end" data-act="end" aria-label="End call" title="End call">
                    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 14c5-5 13-5 18 0l-2 3-4-1.5v-3a10 10 0 00-6 0v3L5 17z"/></svg>
                </button>
            </div>
            <div class="vcp-bubble-card" inert>
                <div class="vcp-bubble-card-in"><div class="vcp-bubble-card-body">
                    <section class="vcp-bubble-task" aria-label="Side task" hidden>
                        <div class="vcp-bubble-task-head">
                            <span class="vcp-bubble-mark"></span>
                            <span class="vcp-bubble-task-words"><b class="vcp-bubble-task-title"></b><span class="vcp-bubble-task-text"></span></span>
                        </div>
                        <p class="vcp-bubble-merge" hidden></p>
                        <p class="vcp-bubble-files" hidden></p>
                    </section>
                    <p class="vcp-bubble-none" hidden>No side task news in this call yet.</p>
                    <div class="vcp-bubble-acts">
                        <button type="button" class="vcp-bubble-pill primary" data-act="open">Open</button>
                        <button type="button" class="vcp-bubble-pill" data-act="move">Move to the bottom</button>
                        <button type="button" class="vcp-bubble-pill" data-act="settings">Settings</button>
                        <button type="button" class="vcp-bubble-pill" data-act="close">Close</button>
                    </div>
                </div></div>
            </div>
            <span class="vcp-bubble-say" role="status"></span>`;
        document.body.append(el);
        const $b = (selector) => el.querySelector(selector);
        const act = (name) => el.querySelector(`[data-act="${name}"]`);
        const main = $b(".vcp-bubble-main");
        const more = act("more");
        const cardEl = $b(".vcp-bubble-card");
        const orbBox = $b(".vcp-bubble-canvas");
        const titleEl = $b(".vcp-bubble-title");
        const phaseEl = $b(".vcp-bubble-phase");
        const timeEl = $b(".vcp-bubble-time");
        // The two places it can dock, shown while it is dragged.
        const guides = ["top", "bottom"].map((which) => {
            const guide = document.createElement("div");
            guide.className = "vcp-bubble-guide";
            guide.dataset.edge = which;
            guide.hidden = true;
            guide.setAttribute("aria-hidden", "true");
            document.body.append(guide);
            return guide;
        });
        let orb = null;
        let edge = readEdge();
        let startedAt = 0;
        let ticker = 0;
        let card = null; // what the card shows: { mode: "task" | "more", update }
        let pinned = false;
        let closeTimer = 0;
        let lastTask = null;
        let drag = null;
        let glide = null;
        let watched = [];
        let frame = 0;

        const tick = () => {
            timeEl.textContent = clock(Date.now() - startedAt);
            // A session switch replaces the chat column: look for it again.
            schedule();
        };
        async function showTitle() {
            const id = callConversation;
            if (id === null) return;
            const title = await sessionTitle(id);
            if (id !== callConversation) return;
            titleEl.textContent = title || "Voice call";
            main.setAttribute("aria-label", `Back to the call with ${title || "the session"}`);
        }

        function readEdge() {
            try {
                // An old saved place ({ side, y }, from the bubble on a side edge) reads as the top dock.
                return JSON.parse(localStorage.getItem(BUBBLE_KEY))?.edge === "bottom" ? "bottom" : "top";
            } catch {
                return "top";
            }
        }
        const save = () => {
            try { localStorage.setItem(BUBBLE_KEY, JSON.stringify({ edge })); } catch {}
        };

        // ---- where it goes: measured from the app's chat column, top bar and message box (BUBBLE_ANCHORS) ----

        const observer = new ResizeObserver(() => schedule());
        function schedule() {
            if (frame) return;
            frame = requestAnimationFrame(() => {
                frame = 0;
                if (!el.hidden && !drag) placeIt();
            });
        }
        /** The column, the top bar and the message box as they show now; null for each one that is not found. */
        function measure() {
            const rect = (node) => {
                const r = node?.getBoundingClientRect();
                return r && r.width > 0 && r.height > 0 ? r : null;
            };
            const column = document.querySelector(BUBBLE_ANCHORS.column);
            // The top bar and the message box of the same window as the column, when there is one.
            const scope = column?.closest(BUBBLE_ANCHORS.pane) ?? document;
            const topbar = scope.querySelector(BUBBLE_ANCHORS.topbar);
            const box = scope.querySelector(BUBBLE_ANCHORS.messageBox) ?? scope.querySelector(BUBBLE_ANCHORS.composer);
            const nodes = [column, topbar, box].filter(Boolean);
            if (nodes.length !== watched.length || nodes.some((node, i) => node !== watched[i])) {
                observer.disconnect();
                for (const node of nodes) observer.observe(node);
                watched = nodes;
            }
            return { column: rect(column), topbar: rect(topbar), box: rect(box) };
        }
        /** The capsule's width and left side, and its two docks: the top of the top one, the bottom of the bottom one. */
        function docks() {
            const { column, topbar, box } = measure();
            const W = vw();
            const H = vh();
            const from = column?.left ?? 0;
            const room = column?.width ?? W;
            const width = Math.round(Math.min(400, Math.max(260, room - 2 * GAP), W - 2 * GAP));
            const left = Math.round(Math.min(W - GAP - width, Math.max(GAP, from + (room - width) / 2)));
            const top = Math.round(topbar ? topbar.bottom + GAP : GAP);
            const bottom = Math.round(Math.max(top + 56, box ? box.top - GAP : H - GAP));
            return { width, left, top, bottom };
        }
        function placeIt() {
            const d = docks();
            el.dataset.edge = edge;
            el.style.width = `${d.width}px`;
            el.style.left = `${d.left}px`;
            // The bottom dock holds its bottom side, so the card opens upward there.
            el.style.top = edge === "top" ? `${d.top}px` : "auto";
            el.style.bottom = edge === "bottom" ? `${vh() - d.bottom}px` : "auto";
            return d;
        }
        /** Glide from where it was (`before`, a rect) to where it is now. */
        function settle(before) {
            glide?.cancel();
            if (reduced.matches) return;
            const dy = before.top - el.getBoundingClientRect().top;
            if (Math.abs(dy) < 1) return;
            glide = el.animate([{ transform: `translateY(${dy}px)` }, { transform: "none" }], {
                duration: Math.round(Math.min(400, Math.max(200, Math.abs(dy) * 0.5))),
                easing: "cubic-bezier(.2,.9,.25,1.1)",
            });
        }
        function showGuides(on) {
            const d = on ? docks() : null;
            const h = Math.round($b(".vcp-bubble-row").getBoundingClientRect().height + 2);
            for (const guide of guides) {
                guide.classList.toggle("show", on);
                guide.hidden = !on;
                if (!on) continue;
                guide.style.width = `${d.width}px`;
                guide.style.height = `${h}px`;
                guide.style.left = `${d.left}px`;
                guide.style.top = `${guide.dataset.edge === "top" ? d.top : d.bottom - h}px`;
            }
        }

        // ---- drag up or down; on release it glides to the nearer dock. A press with no movement is a tap. ----

        main.addEventListener("pointerdown", (event) => {
            if (event.button !== 0) return;
            drag = { x: event.clientX, y: event.clientY, top: el.getBoundingClientRect().top, moved: false, id: event.pointerId };
            main.setPointerCapture(event.pointerId);
        });
        main.addEventListener("pointermove", (event) => {
            if (!drag || event.pointerId !== drag.id) return;
            const dy = event.clientY - drag.y;
            if (!drag.moved) {
                if (Math.hypot(event.clientX - drag.x, dy) < 6) return;
                drag.moved = true;
                glide?.cancel();
                el.classList.add("dragging");
                showGuides(true);
            }
            el.style.bottom = "auto";
            el.style.top = `${Math.round(Math.min(vh() - el.offsetHeight, Math.max(0, drag.top + dy)))}px`;
        });
        const release = (event) => {
            if (!drag || event.pointerId !== drag.id) return;
            const { moved } = drag;
            drag = null;
            if (!moved) {
                if (event.type === "pointerup") backToCall();
                return;
            }
            el.classList.remove("dragging");
            showGuides(false);
            const before = el.getBoundingClientRect();
            const d = docks();
            const mid = before.top + before.height / 2;
            const half = before.height / 2;
            edge = Math.abs(mid - (d.top + half)) <= Math.abs(mid - (d.bottom - half)) ? "top" : "bottom";
            save();
            placeIt();
            settle(before);
        };
        main.addEventListener("pointerup", release);
        main.addEventListener("pointercancel", release);
        // The keyboard: Enter or Space. A pointer's tap is handled at its release.
        main.addEventListener("click", (event) => { if (event.detail === 0) backToCall(); });

        // ---- the card: a side task's news, or the "more" actions ----

        /** A side task's news in words: the card's title, its text, and a tone for its mark (ok, warn, or wait). */
        function describe(update) {
            const tool = String(update.tool ?? "");
            const number = /^side task (\d+)/.exec(tool)?.[1];
            const goal = /"([^"]*)"/.exec(tool)?.[1] ?? "";
            const name = number ? `Side task ${number}` : tool.startsWith("side task") ? "Side task" : null;
            const merge = update.merge;
            const tone = !merge || merge.state === "verified" ? "ok" : merge.state === "checking" ? "wait" : "warn";
            const title = update.kind === "merge"
                ? `${name ?? "Side task"}: merge check ${MERGE_WORDS[merge?.state] ?? "done"}`
                : name ? `${name} finished` : `The answer to your ${tool && tool !== "question" ? `${tool} ` : ""}question`;
            // A merge update's text is the merge check's sentence, which the merge line shows.
            const text = update.kind === "merge" ? goal : String(update.text ?? "");
            return { title, text, tone };
        }
        function fillCard() {
            const update = card.update;
            const task = $b(".vcp-bubble-task");
            task.hidden = !update;
            $b(".vcp-bubble-none").hidden = Boolean(update) || card.mode !== "more";
            if (update) {
                const { title, text, tone } = describe(update);
                const mark = $b(".vcp-bubble-mark");
                mark.dataset.tone = tone;
                mark.innerHTML = svg(MARK[tone]);
                $b(".vcp-bubble-task-title").textContent = title;
                $b(".vcp-bubble-task-text").textContent = text;
                $b(".vcp-bubble-task-text").hidden = !text;
                task.setAttribute("aria-label", title);
                const merge = update.merge;
                const mergeEl = $b(".vcp-bubble-merge");
                mergeEl.hidden = !merge;
                if (merge) {
                    const mergeTone = merge.state === "verified" ? "ok" : merge.state === "checking" ? "wait" : "warn";
                    mergeEl.dataset.tone = mergeTone;
                    const sentence = merge.text && merge.text !== text ? ` · ${esc(merge.text)}` : "";
                    mergeEl.innerHTML = `${svg(MARK[mergeTone])}<b>Merge check: ${esc(MERGE_WORDS[merge.state] ?? merge.state)}</b>${sentence}`;
                }
                const files = Array.isArray(merge?.files) ? merge.files : [];
                const filesEl = $b(".vcp-bubble-files");
                filesEl.hidden = files.length === 0;
                filesEl.textContent = `${files.length} file${files.length === 1 ? "" : "s"}: ${files.slice(0, 3).join(", ")}${files.length > 3 ? ", …" : ""}`;
            }
            act("open").hidden = !update;
            act("move").hidden = card.mode !== "more";
            act("move").textContent = edge === "top" ? "Move to the bottom" : "Move to the top";
            act("settings").hidden = card.mode !== "more";
        }
        function openCard(next, pin) {
            card = next;
            pinned = pin;
            fillCard();
            cardEl.inert = false;
            cardEl.classList.add("open");
            cardEl.classList.toggle("pinned", pinned);
            more.setAttribute("aria-expanded", String(next.mode === "more"));
            clearTimeout(closeTimer);
            if (!pinned) closeTimer = setTimeout(closeCard, TASK_MS);
        }
        /** A tap on the card (or focus in it) keeps it open until the user closes it. */
        function pin() {
            if (!card || pinned) return;
            pinned = true;
            clearTimeout(closeTimer);
            cardEl.classList.add("pinned");
        }
        function closeCard() {
            clearTimeout(closeTimer);
            if (!card) return;
            const hadFocus = cardEl.contains(document.activeElement);
            card = null;
            pinned = false;
            cardEl.classList.remove("open", "pinned");
            cardEl.inert = true;
            more.setAttribute("aria-expanded", "false");
            if (hadFocus) more.focus();
        }
        cardEl.addEventListener("pointerdown", pin);
        cardEl.addEventListener("focusin", pin);
        // A mouse over the card holds it open; it closes a while after the mouse leaves.
        el.addEventListener("pointerenter", (event) => {
            if (event.pointerType === "mouse" && card && !pinned) clearTimeout(closeTimer);
        });
        el.addEventListener("pointerleave", (event) => {
            if (event.pointerType !== "mouse" || !card || pinned) return;
            clearTimeout(closeTimer);
            closeTimer = setTimeout(closeCard, TASK_MS / 2);
        });
        el.addEventListener("keydown", (event) => {
            if (event.key === "Escape" && card) {
                event.preventDefault();
                closeCard();
            }
        });

        // More opens the actions, with the latest side task's news; on a task's card it adds the actions to it.
        more.onclick = () => (card?.mode === "more" ? closeCard() : openCard({ mode: "more", update: card?.update ?? lastTask }, true));
        act("open").onclick = () => {
            const update = card?.update;
            closeCard();
            if (update) openTask(update);
        };
        act("move").onclick = () => {
            const before = el.getBoundingClientRect();
            edge = edge === "top" ? "bottom" : "top";
            save();
            closeCard();
            placeIt();
            settle(before);
        };
        act("settings").onclick = () => {
            closeCard();
            pocket.openSheet("settings");
        };
        act("close").onclick = closeCard;
        act("mute").onclick = () => call.toggleMute();
        act("end").onclick = () => call.end();
        addEventListener("resize", schedule);
        visualViewport?.addEventListener("resize", schedule);

        const api = {
            update() {
                const show = latest.active && !panelShown;
                if (latest.active && !startedAt) startedAt = Date.now();
                if (!latest.active) {
                    startedAt = 0;
                    lastTask = null;
                }
                const muteButton = act("mute");
                muteButton.setAttribute("aria-pressed", String(latest.muted));
                muteButton.setAttribute("aria-label", latest.muted ? "Unmute" : "Mute");
                muteButton.title = latest.muted ? "Unmute" : "Mute";
                const phase = latest.muted ? "muted" : latest.phase;
                el.dataset.phase = phase;
                phaseEl.innerHTML = `${svg(PHASE_ICON[phase] ?? "dots")}${esc(PHASE_WORDS[phase] ?? "In a call")}`;
                if (show && el.hidden) {
                    el.hidden = false;
                    orb ??= createOrb(orbBox);
                    tick();
                    clearInterval(ticker);
                    ticker = setInterval(tick, 1000);
                    // The session may have been renamed since: read its title each time the capsule shows.
                    void showTitle();
                    placeIt();
                    el.classList.remove("leaving");
                    el.classList.add("entering");
                    setTimeout(() => el.classList.remove("entering"), 300);
                } else if (!show && !el.hidden && !el.classList.contains("leaving")) {
                    closeCard();
                    drag = null;
                    el.classList.remove("dragging");
                    showGuides(false);
                    glide?.cancel();
                    el.classList.add("leaving");
                    setTimeout(() => {
                        if (el.classList.contains("leaving")) {
                            el.hidden = true;
                            el.classList.remove("leaving");
                            clearInterval(ticker);
                            orb?.destroy();
                            orb = null;
                        }
                    }, 200);
                }
            },
            level(phase, level) {
                if (!el.hidden) orb?.set({ phase, level });
            },
            /**
             * A side task's moment: `{ kind: "helper" | "merge", tool, text, merge: { state, text, files } }`. The capsule
             * opens into a card for a while; a tap on it keeps it open. A card the user keeps gets the new news.
             */
            task(update) {
                if (!update) return;
                lastTask = update;
                $b(".vcp-bubble-say").textContent = describe(update).title;
                if (el.hidden) return;
                if (card && pinned) {
                    card = { ...card, update };
                    fillCard();
                    return;
                }
                openCard({ mode: "task", update }, false);
            },
            destroy() {
                removeEventListener("resize", schedule);
                visualViewport?.removeEventListener("resize", schedule);
                observer.disconnect();
                cancelAnimationFrame(frame);
                clearInterval(ticker);
                clearTimeout(closeTimer);
                orb?.destroy();
                for (const guide of guides) guide.remove();
                el.remove();
            },
        };
        // For a test page: `document.querySelector(".vcp-bubble").vcpBubble.task(update)`.
        el.vcpBubble = api;
        return api;
    }

    // ---------- the panel ----------

    function VoiceCall() {
        const element = useRef(null);

        useEffect(() => {
            const host = element.current;
            host.append(callRoot);
            panelShown = true;
            bubble.update();
            call.shown();
            void readTasks();

            // Wider or narrower: drag the panel's left edge. Kept for the tab's device.
            const panel = host.closest(".ext-panel");
            const saved = Number(localStorage.getItem(WIDTH_KEY));
            if (panel && saved > 0) panel.style.setProperty("--ext-panel-w", `${saved}px`);
            const edge = document.createElement("div");
            edge.className = "vcp-resize";
            edge.title = "Drag to resize · double-click for the usual width";
            edge.setAttribute("role", "separator");
            edge.setAttribute("aria-orientation", "vertical");
            panel?.append(edge);
            const setWidth = (px) => {
                if (px === null) {
                    panel.style.removeProperty("--ext-panel-w");
                    localStorage.removeItem(WIDTH_KEY);
                } else {
                    panel.style.setProperty("--ext-panel-w", `${px}px`);
                    localStorage.setItem(WIDTH_KEY, String(px));
                }
            };
            edge.onpointerdown = (event) => {
                if (event.button !== 0) return;
                event.preventDefault();
                const right = panel.getBoundingClientRect().right;
                edge.setPointerCapture(event.pointerId);
                panel.classList.add("vcp-resizing");
                const pane = panel.parentElement.querySelector(":scope > .pane");
                const most = panel.getBoundingClientRect().width + (pane?.getBoundingClientRect().width ?? 0) - 440;
                const move = (each) => setWidth(Math.round(Math.min(most, Math.max(340, right - each.clientX))));
                const up = () => {
                    edge.removeEventListener("pointermove", move);
                    panel.classList.remove("vcp-resizing");
                };
                edge.addEventListener("pointermove", move);
                edge.addEventListener("pointerup", up, { once: true });
                edge.addEventListener("pointercancel", up, { once: true });
            };
            edge.ondblclick = () => setWidth(null);

            return () => {
                edge.remove();
                holder.append(callRoot);
                panelShown = false;
                bubble.update();
            };
        }, []);

        return html`<div ref=${element} class="vcp-host" data-no-swipe></div>`;
    }

    // First in the top bar, before Subagents and Files: the call is the session's main action.
    const panel = pocket.panel({ id: "call", title: "Voice call", component: VoiceCall, iconPath: PHONE, wide: true });
    // The listed items take the places they had, in this order: the call goes before them all.
    pocket.arrange?.("topbar", {
        order: ["ext:voice-call-proto:call", "core:subagents", "core:changes", "core:peeks", "core:files", "core:browser"],
    });
    pocket.launcher({
        id: "call",
        label: "Voice call (prototype)",
        detail: "Talk with a fast model, to test how a voice call feels",
        iconPath: PHONE,
        keywords: ["voice", "call", "talk", "speech"],
        panel: "call",
    });
    void panel;

    return () => {
        stopThinker();
        stopTasks();
        stopTaskReady();
        window.removeEventListener("online", recoverTasks);
        document.removeEventListener("visibilitychange", recoverTasks);
        stopMenu();
        call.destroy();
        bubble.destroy();
        holder.remove();
    };
}
