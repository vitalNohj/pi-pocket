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
    let latest = { phase: "off", muted: false, active: false };

    // The bubble first: the call tells it its state as soon as it mounts.
    const bubble = createBubble();
    // The session behind the call: the talker's tools reach it, with this person's own sign-in and checks; its agent's
    // work comes back as `thinker` events, which the talker says.
    const core = async (path, body) => {
        const res = await fetch(path, {
            method: "POST",
            headers: { "content-type": "application/json", "X-Pocket": "1" },
            body: JSON.stringify(body),
        });
        if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 200)}`);
        return res.json();
    };

    // The server reserves a worker. Only one tab of the person who asked can claim the send.
    async function dispatchTask({ id }) {
        try {
            const { session, action } = await pocket.api("task-claim", { id });
            if (action?.fork) {
                await startFork({
                    core: (path, body) => core(path, path.endsWith("/submit") ? { ...body, requestId: id } : body),
                    api: (path, body) => pocket.api(path, { ...body, dispatchId: id }),
                    session,
                    ...action.fork,
                });
            } else if (action?.send) {
                await core(`/api/c/${action.sendTo}/submit`, { ...action.send, requestId: id });
            }
        } catch (error) {
            await pocket.api("task-failed", { id }).catch(() => {});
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
        tool: async (session, name, args) => {
            const result = await pocket.api("tool", { session, name, args });
            // Also try the claim directly in case the event arrived before this tab was ready.
            if (result.taskId) void dispatchTask({ id: result.taskId });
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
    const setLinked = async (session, active) => {
        try {
            // Whether the session works now: a run that began before the call shows in the session list.
            let busy = false;
            if (active) {
                const res = await fetch("/api/sessions", { headers: { "X-Pocket": "1" } });
                const list = res.ok ? await res.json() : [];
                busy = (list.sessions ?? list).find?.((each) => each.id === session)?.busy === true;
            }
            // The Task handling settings hold for the whole call: the server keeps them until the call ends.
            await pocket.api("call", { session, active, busy, ...(active ? { config: callConfig(prefs.get().settings) } : {}) });
        } catch (error) {
            pocket.notify("error", `Voice call: ${error.message}`);
        }
    };
    const stopThinker = pocket.on("thinker", (update) => call.agent(update));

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
            if (callConversation !== null) setLinked(callConversation, true);
        },
        minimize: () => pocket.closePanel(),
        onState: (next) => {
            latest = next;
            if (!next.active && callConversation !== null) {
                // Notes first: unlinking forgets them on the server.
                const ended = callConversation;
                flushNotes(ended).finally(() => setLinked(ended, false));
                callConversation = null;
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

    // The pill: the call goes on while the panel is closed or another session is open. It says which session the
    // call is with, what happens now, and for how long; a tap goes back to that session's call.
    function createBubble() {
        const el = document.createElement("div");
        el.className = "vcp-bubble";
        el.hidden = true;
        el.setAttribute("role", "region");
        el.setAttribute("aria-label", "Voice call");
        el.innerHTML = `
            <button type="button" class="vcp-bubble-orb" aria-label="Back to the call" title="Back to the call">
                <span class="vcp-bubble-canvas"></span>
                <span class="vcp-bubble-text">
                    <span class="vcp-bubble-title">Voice call</span>
                    <span class="vcp-bubble-status"><span class="vcp-bubble-phase"></span> · <span class="vcp-bubble-time">0:00</span></span>
                </span>
            </button>
            <div class="vcp-bubble-actions">
                <button type="button" class="vcp-bubble-btn" data-act="mute" aria-label="Mute" aria-pressed="false" title="Mute">
                    <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0014 0M12 18v3"/><path class="vcp-mic-slash" d="M3 3l18 18"/></svg>
                </button>
                <button type="button" class="vcp-bubble-btn vcp-bubble-end" data-act="end" aria-label="End call" title="End call">
                    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 14c5-5 13-5 18 0l-2 3-4-1.5v-3a10 10 0 00-6 0v3L5 17z"/></svg>
                </button>
            </div>`;
        document.body.append(el);
        const orbBox = el.querySelector(".vcp-bubble-canvas");
        const titleEl = el.querySelector(".vcp-bubble-title");
        const phaseEl = el.querySelector(".vcp-bubble-phase");
        const timeEl = el.querySelector(".vcp-bubble-time");
        let orb = null;
        let place = readPlace();
        let startedAt = 0;
        let ticker = 0;

        const tick = () => { timeEl.textContent = clock(Date.now() - startedAt); };
        async function showTitle() {
            const id = callConversation;
            if (id === null) return;
            const title = await sessionTitle(id);
            if (id !== callConversation) return;
            titleEl.textContent = title || "Voice call";
            el.querySelector(".vcp-bubble-orb").setAttribute("aria-label", `Back to the call with ${title || "the session"}`);
            el.querySelector(".vcp-bubble-orb").title = `Back to the call with ${title || "the session"}`;
            placeIt(false);
        }

        function readPlace() {
            try {
                const saved = JSON.parse(localStorage.getItem(BUBBLE_KEY));
                if (saved && (saved.side === "left" || saved.side === "right") && saved.y >= 0 && saved.y <= 1) return saved;
            } catch {}
            return { side: "right", y: 0.78 };
        }

        function placeIt(animate) {
            const h = el.offsetHeight || 64;
            const top = Math.round(Math.min(innerHeight - h - 12, Math.max(12, place.y * innerHeight - h / 2)));
            el.classList.toggle("animate", animate);
            el.dataset.side = place.side;
            el.style.top = `${top}px`;
            el.style.left = place.side === "left" ? "12px" : "auto";
            el.style.right = place.side === "right" ? "12px" : "auto";
            el.style.transform = "";
        }

        // Drag anywhere; on release it glides to the nearer side edge. A press with no movement is a tap.
        let drag = null;
        el.querySelector(".vcp-bubble-orb").addEventListener("pointerdown", (event) => {
            if (event.button !== 0) return;
            const rect = el.getBoundingClientRect();
            drag = { x: event.clientX, y: event.clientY, rect, moved: false, id: event.pointerId };
            event.currentTarget.setPointerCapture(event.pointerId);
        });
        el.querySelector(".vcp-bubble-orb").addEventListener("pointermove", (event) => {
            if (!drag || event.pointerId !== drag.id) return;
            const dx = event.clientX - drag.x;
            const dy = event.clientY - drag.y;
            if (!drag.moved && Math.hypot(dx, dy) < 6) return;
            drag.moved = true;
            el.classList.add("dragging");
            el.classList.remove("animate");
            el.style.left = `${drag.rect.left + dx}px`;
            el.style.right = "auto";
            el.style.top = `${drag.rect.top + dy}px`;
        });
        const release = (event) => {
            if (!drag || event.pointerId !== drag.id) return;
            const wasDrag = drag.moved;
            drag = null;
            el.classList.remove("dragging");
            if (!wasDrag) {
                backToCall();
                return;
            }
            const rect = el.getBoundingClientRect();
            const centerX = rect.left + rect.width / 2;
            place = { side: centerX < innerWidth / 2 ? "left" : "right", y: (rect.top + rect.height / 2) / innerHeight };
            try { localStorage.setItem(BUBBLE_KEY, JSON.stringify(place)); } catch {}
            // Glide from where it was let go to the edge.
            const from = rect.left;
            placeIt(false);
            const to = el.getBoundingClientRect().left;
            el.animate([{ transform: `translateX(${from - to}px)` }, { transform: "translateX(0)" }],
                { duration: 380, easing: "cubic-bezier(.2,.9,.25,1.15)" });
        };
        el.querySelector(".vcp-bubble-orb").addEventListener("pointerup", release);
        el.querySelector(".vcp-bubble-orb").addEventListener("pointercancel", release);
        el.querySelector('[data-act="mute"]').onclick = () => call.toggleMute();
        el.querySelector('[data-act="end"]').onclick = () => call.end();
        const onResize = () => { if (!el.hidden) placeIt(false); };
        addEventListener("resize", onResize);

        return {
            update() {
                const show = latest.active && !panelShown;
                if (latest.active && !startedAt) startedAt = Date.now();
                if (!latest.active) startedAt = 0;
                const muteButton = el.querySelector('[data-act="mute"]');
                muteButton.setAttribute("aria-pressed", String(latest.muted));
                muteButton.setAttribute("aria-label", latest.muted ? "Unmute" : "Mute");
                muteButton.title = latest.muted ? "Unmute" : "Mute";
                const phase = latest.muted ? "muted" : latest.phase;
                el.dataset.phase = phase;
                phaseEl.textContent = PHASE_WORDS[phase] ?? "In a call";
                if (show && el.hidden) {
                    el.hidden = false;
                    orb ??= createOrb(orbBox);
                    tick();
                    clearInterval(ticker);
                    ticker = setInterval(tick, 1000);
                    // The session may have been renamed since: read its title each time the pill shows.
                    void showTitle();
                    placeIt(false);
                    el.classList.remove("leaving");
                    el.classList.add("entering");
                    setTimeout(() => el.classList.remove("entering"), 450);
                } else if (!show && !el.hidden && !el.classList.contains("leaving")) {
                    el.classList.add("leaving");
                    setTimeout(() => {
                        if (el.classList.contains("leaving")) {
                            el.hidden = true;
                            el.classList.remove("leaving");
                            clearInterval(ticker);
                            orb?.destroy();
                            orb = null;
                        }
                    }, 220);
                }
            },
            level(phase, level) {
                if (!el.hidden) orb?.set({ phase, level });
            },
            destroy() {
                removeEventListener("resize", onResize);
                clearInterval(ticker);
                orb?.destroy();
                el.remove();
            },
        };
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
        stopTaskReady();
        window.removeEventListener("online", recoverTasks);
        document.removeEventListener("visibilitychange", recoverTasks);
        stopMenu();
        call.destroy();
        bubble.destroy();
        holder.remove();
    };
}
