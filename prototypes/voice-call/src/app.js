// PROTOTYPE, throwaway (drop-in extension voice-call-proto). A voice call that runs on this device: mic -> Silero VAD -> Smart Turn -> STT -> talker
// (streamed from the server's model provider) -> Kokoro -> speakers. Talking over it stops the voice at once.

// Inside Pi Pocket: `mount(root, io)` draws the page into `root`. `io.talk` streams the talker through the
// extension's route; `io.base` is the folder that serves the workers.
import { PAGE_HTML } from "./page-html.js";
import { DEFAULTS, SAMPLE_TEXT, STT, TTS, createPrefs, engineChip, resolveTalker, voiceFor } from "./prefs.js";
import { createDictationStt, dictationAvailable } from "./dictation-stt.js";
import { createSystemSpeaker } from "./system-tts.js";
import { createOrb } from "./orb.js";

export { createPrefs, menuHint } from "./prefs.js";
export { createSettingsSheet } from "./settings.js";
export { createOrb } from "./orb.js";

const now = () => performance.timeOrigin + performance.now();
const PHASE_LABELS = {
    off: "Ready to call", loading: "Loading models…", listening: "Listening", user: "You're talking",
    thinking: "Thinking", speaking: "Speaking", muted: "Muted",
};
const EMPTY_TIMINGS = '<tr><td class="muted">Timings show after your first turn.</td></tr>';

const SYSTEM = `You are the voice of Pi, a coding agent, in a live voice call. Speak like a person on a call.
- Answer at once, in 1 to 3 short sentences. Say the main point first.
- Never read code, file paths, URLs, tables, or lists aloud. Describe them in plain words.
- Plain text only: no Markdown, no emoji, no symbols.
- If the user's words seem cut off or garbled, ask a short question instead of guessing.
- When the user says goodbye, say a short goodbye.`;

// With a session behind the call: the talker is its voice, and the session ("the agent") does the work.
const SYSTEM_LINKED = `You are the voice of Pi, a coding agent, in a live voice call. The user called from a Pi session. That
session's agent does the real work: it reads the code, runs commands, and changes files. You are its voice.

How the call works:
- Each thing the user says goes to the agent as a message, at once and word for word. You do not need to pass it on.
- You cannot do work, read files, or browse. Never pretend you did. Never invent results.
- Messages that start with [agent] tell you what the agent did: its thinking, its tool calls and results, and its answers.
  They are not from the user.

How to talk:
- Speak like a person on a call: 1 to 3 short sentences, main point first. Plain words only: no Markdown, no symbols,
  no code, no file paths, no URLs, no lists read aloud.
- When the user asks for work, or asks something only the agent can know: say in a few words that the agent is on it.
  Do not answer it yourself.
- For small talk, or what you already know from this call, answer yourself.
- When an [agent] update comes: say what matters to the user, in plain words. Say a final answer's main point and
  what it means. For progress, a short line ("It's running the tests now."). When nothing in the update is worth
  saying, answer with exactly: (silent)
- When the agent waits for approval, tell the user that it needs approval on screen.
- If the user's words seem cut off or garbled, ask a short question.`;

/** An update from the session's agent, as one line for the talker. */
function agentLine(update) {
    const text = update.text ?? "";
    switch (update.kind) {
        case "started": return "started working";
        case "thinking": return `thinking: ${text}`;
        case "note": return `said: ${text}`;
        case "tool": return `ran ${text}`;
        case "result": return `${update.tool} ${update.error ? "failed" : "finished"}${text ? `: ${text}` : ""}`;
        case "answer": return `final answer: ${text}`;
        case "approval": return `waits for approval: ${update.tool} ${text}`.trim();
        case "approved": return `approval ${update.outcome}`;
        case "ended": return update.outcome === "done" ? "finished working" : `stopped (${update.outcome}${text ? `: ${text}` : ""})`;
        case "error": return `error: ${text}`;
        default: return text;
    }
}

function freshState(gen = 0) {
    return {
            phase: "off", // off, loading, listening, user, thinking, speaking
            history: [], // { role, content } of the call, only what was heard
            turnId: 0,
            gen, // reply generation: a newer one cancels older audio and text
            sttId: 0,
            sttFor: null, // { id, kind: "spec" | "final", turnId }
            specText: null, // speculative transcript of the audio at the VAD stop
            specAudioLen: 0,
            abort: null,
            playing: [], // { source, start, end }: each buffer queued or playing
            playedLog: [], // { id, start, end, text }: each phrase, over all its buffers (a streamed one has several)
            playEnd: 0,
            spokenText: "", // what has started playing in this reply
            replyText: "", // what the talker wrote in this reply
            timings: null,
            replyTimings: null, // this reply's timings, even if the user starts a new turn
            carry: "", // words of a turn that was cut off before Pi said anything; they go in front of the next turn
            carryId: null,
            agentQueue: [], // the session agent's updates the talker has not read yet
            agentBusy: false,
            agentSeen: false, // the session's agent sent something in this call
    };
}

export function mount(root, io) {
    const $ = (id) => root.querySelector(`#${id}`);
    const prefs = io.prefs ?? createPrefs({ models: io.models });
    let state = freshState();
    let settings = DEFAULTS;
    let talker = settings.talkerModel;
    let ctx, stream, capture, vadWorker, sttWorker, ttsWorker, dictation, outGain, analyser;
    let orb = null;
    let levelTimer;
    let micLevel = 0;
    let callInfo = null;
    let ready = {};
    let devices = {};
    let muted = false;
    let inputEpoch = 0;
    let loadLabel = PHASE_LABELS.loading;
    let nudgeTimer;
    let sampleId = 0;
    let sampleSource;
    let unmounted = false;
    const loads = new Map();
    const playedTimers = new Set();
    const replyRequests = new Set();

    // ---------- UI ----------

    function log(text, cls = "") {
        const line = document.createElement("div");
        line.className = `line ${cls}`;
        const t = new Date();
        line.textContent = `${t.toLocaleTimeString([], { hour12: false })}.${String(t.getMilliseconds()).padStart(3, "0")}  ${text}`;
        $("log").prepend(line);
        while ($("log").children.length > 300) $("log").lastChild.remove();
    }

    function showPhase() {
        const { phase } = state;
        const visible = muted ? "muted" : phase;
        const label = visible === "loading" ? loadLabel : PHASE_LABELS[visible];
        if ($("phase").textContent !== label) $("phase").textContent = label;
        root.dataset.phase = visible;
        $("start").hidden = phase !== "off";
        $("end").hidden = phase === "off";
        $("mute").hidden = phase === "off" || phase === "loading";
        $("mute").setAttribute("aria-pressed", String(muted));
        $("mute").title = muted ? "Unmute" : "Mute";
        orb?.set({ phase: visible, level: 0 });
        io.onState?.(callState());
    }

    /** What the bubble and the panel button show of the call. */
    function callState() {
        return { phase: state.phase, muted, active: state.phase !== "off", conversation: io.callConversation?.() ?? null };
    }

    /** About 30 times a second while a call runs: the orb follows the person's voice, or Pi's. */
    function levelTick() {
        let level = 0;
        if (state.phase === "user" && !muted) level = micLevel;
        else if (analyser && (state.playing.length || state.phase === "speaking")) {
            const data = new Float32Array(analyser.fftSize);
            analyser.getFloatTimeDomainData(data);
            let sum = 0;
            for (const x of data) sum += x * x;
            level = Math.min(1, Math.sqrt(sum / data.length) * 5);
        } else if (state.systemSpeaking) level = 0.35 + 0.25 * Math.sin(performance.now() / 140);
        const phase = muted ? "muted" : state.phase;
        orb?.set({ phase, level });
        io.onLevel?.(phase, level);
    }

    function setPhase(phase) {
        state.phase = phase;
        showPhase();
    }

    function showEngines() {
        const next = prefs.get();
        const text = state.phase === "off"
            ? engineChip(next.settings, next.models)
            : engineChip({ ...settings, talkerModel: talker }, [], devices);
        $("engineText").textContent = text;
    }

    function say(role, text) {
        const div = document.createElement("div");
        div.className = `msg ${role}`;
        div.textContent = text;
        const chat = $("chat");
        chat.hidden = false;
        chat.append(div);
        chat.scrollTop = chat.scrollHeight;
        return div;
    }

    function row(label, ms, note = "") {
        return `<tr><td>${label}</td><td class="num">${ms === null || ms === undefined ? "—" : Math.round(ms)}</td><td>${note}</td></tr>`;
    }

    function showTimings() {
        const t = state.timings;
        if (!t) return;
        const base = t.speechEnd;
        const rel = (x) => (x ? x - base : null);
        $("timings").innerHTML = `
            <tr><th>Step (ms after you stopped)</th><th class="num">ms</th><th></th></tr>
            ${row("VAD saw the stop", rel(t.vadStop))}
            ${row("Turn ended", rel(t.turnEnd), t.turnReason ?? "")}
            ${row("Transcript ready", rel(t.text), t.sttMs ? `STT took ${t.sttMs} ms${t.specUsed ? ", speculative" : ""}` : "")}
            ${row("Talker's first word", rel(t.firstToken), t.ttft ? `model ${Math.round(t.ttft)} ms` : "")}
            ${row("First phrase sent to voice", rel(t.firstPhrase))}
            ${row("First audio made", rel(t.firstAudio), t.ttsMs ? `Kokoro took ${t.ttsMs} ms` : "")}
            ${row("<b>You heard it</b>", rel(t.played))}
        `;
        if (t.played) {
            const total = Math.round(t.played - base);
            $("summary").textContent = `This turn: ${total} ms.`;
            try {
                const history = JSON.parse(localStorage.getItem("x.voice-call-proto.runs") ?? "[]");
                history.unshift({ total, at: Date.now(), stt: STT[settings.sttModel].model, smart: settings.smartTurn });
                const recent = history.slice(0, 20);
                localStorage.setItem("x.voice-call-proto.runs", JSON.stringify(recent));
                const totals = recent.map((h) => h.total).sort((a, b) => a - b);
                const p50 = totals[Math.floor(totals.length / 2)];
                $("summary").textContent += ` Median of the last ${totals.length}: ${p50} ms.`;
            } catch {}
        }
    }

    async function report(data) {
        if (!settings.saveTimings) return;
        try {
            await io.report?.({
                ...callInfo,
                sttModel: ready.stt?.model,
                sttDevice: ready.stt?.device,
                ttsDevice: ready.tts?.device,
                vadThreads: ready.vad?.threads,
                smartTurnProvider: ready.vad?.smartTurnProvider,
                ...data,
            });
        } catch {}
    }

    function reportTurn(t) {
        const rel = (at) => at == null ? null : Math.round(at - t.speechEnd);
        report({
            kind: "turn",
            speechEnd: 0,
            vadStop: rel(t.vadStop),
            turnEnd: rel(t.turnEnd),
            text: rel(t.text),
            firstToken: rel(t.firstToken),
            firstPhrase: rel(t.firstPhrase),
            firstAudio: rel(t.firstAudio),
            played: rel(t.played),
            sttMs: t.sttMs ?? null,
            ttsMs: t.ttsMs ?? null,
            ttft: t.ttft == null ? null : Math.round(t.ttft),
            talkerModel: t.talkerModel,
            smartTurnMs: t.smartTurnMs ?? null,
            smartTurnP: t.smartTurnP ?? null,
            specUsed: !!t.specUsed,
            replyLength: t.replyLength,
            transcriptLength: t.transcriptLength,
        });
    }

    // ---------- audio out ----------

    function stopAudio() {
        const heard = heardText();
        for (const p of state.playing) {
            if (ctx && ctx.currentTime < p.start) p.stoppedBeforeStart = true;
            try {
                p.source.stop();
            } catch {}
        }
        state.playing = [];
        state.playEnd = 0;
        return heard;
    }

    /** The text of the phrases that started playing; the one playing now counts up to the part played, by time. */
    function heardText() {
        if (state.systemSpoken !== undefined) return state.systemSpoken.trim();
        if (!ctx) return state.spokenText;
        const t = ctx.currentTime;
        let text = "";
        for (const p of state.playedLog ?? []) {
            if (t >= p.end) text += p.text + " ";
            else if (t > p.start) {
                const words = p.text.split(/\s+/);
                const n = Math.floor((words.length * (t - p.start)) / (p.end - p.start));
                text += words.slice(0, n).join(" ") + (n < words.length ? "…" : "");
            }
        }
        return text.trim();
    }

    function audioSource(audio, rate) {
        const buffer = ctx.createBuffer(1, audio.length, rate);
        buffer.copyToChannel(audio, 0);
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.playbackRate.value = 1;
        source.connect(outGain ?? ctx.destination);
        return source;
    }

    // A sample uses the loaded voice, but is not a reply and is never counted in turn timings or history.
    function stopSample() {
        sampleId++;
        if (sampleSource) {
            try { sampleSource.stop(); } catch {}
            sampleSource = null;
        }
    }

    function playSample() {
        if (!ttsWorker || !ready.tts) return;
        stopSample();
        requestSpeech(SAMPLE_TEXT, state.gen, `sample-${sampleId}`);
    }

    function play(audio, rate, text, gen, id) {
        if (gen !== state.gen) return;
        const source = audioSource(audio, rate);
        const start = Math.max(ctx.currentTime + 0.01, state.playEnd);
        const end = start + source.buffer.duration;
        source.start(start);
        state.playEnd = end;
        const item = { source, start, end };
        state.playing.push(item);
        // A streamed phrase comes in several buffers: one entry of the log spans them all.
        const last = state.playedLog.at(-1);
        if (last && last.id === id && last.gen === gen) last.end = end;
        else state.playedLog.push({ id, gen, start, end, text });
        const t = state.replyTimings;
        if (t && !t.played) {
            const callCtx = ctx;
            const delay = (start - ctx.currentTime) * 1000;
            t.played = now() + delay;
            const timer = setTimeout(() => {
                playedTimers.delete(timer);
                if (ctx !== callCtx) return;
                if (!item.stoppedBeforeStart) reportTurn(t);
                showTimings();
            }, Math.max(0, delay) + 5);
            playedTimers.add(timer);
        }
        if (state.phase !== "user") setPhase("speaking");
        source.onended = () => {
            state.playing = state.playing.filter((p) => p !== item);
            if (gen === state.gen && state.playing.length === 0 && state.replyDone) {
                finishReply();
            }
        };
    }

    // The browser's or the system's voice: no audio comes back, only when each phrase starts and ends.
    function onSystemSpeech(msg) {
        if (msg.gen !== state.gen) return;
        if (typeof msg.id === "string") return; // a sample
        if (msg.type === "system-start") {
            state.systemPhrase = msg.text;
            state.systemSpeaking = true;
            const t = state.replyTimings;
            if (t && !t.firstAudio) {
                t.firstAudio = t.played = msg.at;
                t.ttsMs = msg.ms;
                reportTurn(t);
                showTimings();
            }
            if (state.phase !== "user") setPhase("speaking");
        } else if (msg.type === "system-boundary") {
            state.systemHeard = state.systemPhrase.slice(0, msg.charIndex);
        } else if (msg.type === "system-end") {
            state.systemSpoken = `${state.systemSpoken ?? ""} ${state.systemPhrase ?? ""}`;
            state.systemPhrase = state.systemHeard = "";
            if (msg.idle) {
                state.systemSpeaking = false;
                if (state.replyDone) finishReply();
            }
        }
    }

    function finishReply() {
        if (state.replyFinished) return;
        state.replyFinished = true;
        state.history.push({ role: "assistant", content: state.replyText });
        state.lastSpokeAt = now();
        if (state.phase !== "user") setPhase("listening");
        // Updates that came while Pi spoke: say them now.
        setTimeout(() => maybeRelay(false), 400);
    }

    // ---------- the session behind the call ----------

    const linked = () => Boolean(io.link && io.callConversation?.());
    const URGENT = new Set(["answer", "approval", "error"]);
    let relayTimer;

    /** An update from the session's agent: show it, keep it for the talker, and say it when it matters. */
    function onAgent(update) {
        if (state.phase === "off" || state.phase === "loading" || update.session !== io.callConversation?.()) return;
        state.agentSeen = true;
        if (update.kind === "started") state.agentBusy = true;
        if (update.kind === "ended") state.agentBusy = false;
        const line = agentLine(update);
        state.agentQueue.push(line);
        const div = say(`agent ${update.kind}`, line.length > 240 ? `${line.slice(0, 240)}…` : line);
        div.title = line;
        const urgent = URGENT.has(update.kind) || (update.kind === "ended" && update.outcome !== "done");
        if (urgent) {
            // A short wait, so the updates that come with it go in the same reply.
            clearTimeout(relayTimer);
            relayTimer = setTimeout(() => maybeRelay(true), 600);
        }
    }

    /** Has the talker say the agent's updates, when nobody talks and Pi says nothing. Progress: at most every 20 s. */
    function maybeRelay(urgent) {
        if (urgent) log(`Relay asked: ${state.agentQueue.length} updates, phase ${state.phase}, tts ${Boolean(ttsWorker)}`, "dim");
        if (!state.agentQueue.length || state.phase !== "listening" || !ttsWorker) return;
        const hasUrgent = state.agentQueue.some((line) => /^(final answer|waits for approval|error|stopped)/.test(line));
        const quietFor = now() - (state.lastSpokeAt ?? 0);
        if (!urgent && !hasUrgent && quietFor < 20_000) return;
        const lines = state.agentQueue.splice(0);
        reply(`[agent]\n${lines.join("\n")}`, { relay: true });
    }

    /** The agent's updates the talker has not read, in front of what the user just said. */
    function withAgentUpdates(text) {
        if (!state.agentQueue.length) return text;
        const lines = state.agentQueue.splice(0);
        return `[agent]\n${lines.join("\n")}\n\n[user] ${text}`;
    }

    // ---------- the talker ----------

    function phrases(text, final) {
        // Cut at sentence ends; the first phrase also at a comma once it has a few words, to start speaking sooner.
        const out = [];
        let rest = text;
        for (;;) {
            const cutEarly = settings.firstCut === "comma" && !out.length && state.firstPhraseSent === false;
            const m = rest.match(/^(.+?[.!?…])(\s+|$)/s) ?? (cutEarly ? rest.match(/^(.{24,}?[,;:—])(\s+)/s) : null);
            if (!m || (!final && m[2] === "")) break;
            out.push(m[1].trim());
            rest = rest.slice(m[0].length);
        }
        if (final && rest.trim()) {
            out.push(rest.trim());
            rest = "";
        }
        return { out, rest };
    }

    async function reply(userText, { relay = false } = {}) {
        stopSample();
        const gen = ++state.gen;
        ttsWorker.postMessage({ type: "cancel", gen });
        state.history.push({ role: "user", content: relay ? userText : withAgentUpdates(userText) });
        state.relaying = relay;
        state.replyText = "";
        state.spokenText = "";
        state.playedLog = [];
        state.systemSpoken = settings.ttsEngine === "system" ? "" : undefined;
        state.replyDone = false;
        state.replyFinished = false;
        state.firstPhraseSent = false;
        setPhase("thinking");
        const bubble = say("assistant", "…");
        state.replyBubble = bubble;
        // A relay can be "(silent)": hold its words until they cannot be that.
        const SILENT = "(silent)";
        const maybeSilent = () => relay && SILENT.startsWith(state.replyText.trim().toLowerCase());

        const ac = new AbortController();
        replyRequests.add(ac);
        state.abort = ac;
        const model = talker;
        const callCtx = ctx;
        const t = state.timings;
        state.replyTimings = t;
        if (t) {
            t.talkerModel = model;
            t.transcriptLength = userText.length;
        }
        const t0 = now();
        let pending = "";
        let id = 0;
        try {
            const system = linked() ? SYSTEM_LINKED : SYSTEM;
            const sentMessages = [{ role: "system", content: system }, ...state.history.slice(-settings.historyTurns)];
            const talked = await io.talk(
                { model, max_tokens: settings.maxTokens, messages: sentMessages, thinking: settings.talkerThinking },
                ac.signal,
                (delta) => {
                    if (!delta || gen !== state.gen) return;
                    if (t && !t.firstToken) {
                        t.firstToken = now();
                        t.ttft = now() - t0;
                    }
                    state.replyText += delta;
                    if (t) t.replyLength = state.replyText.length;
                    pending += delta;
                    if (maybeSilent()) return;
                    const chat = $("chat");
                    const atEnd = chat.scrollHeight - chat.scrollTop - chat.clientHeight < 8;
                    bubble.textContent = state.replyText;
                    if (atEnd) chat.scrollTop = chat.scrollHeight;
                    const { out, rest } = phrases(pending, false);
                    pending = rest;
                    for (const text of out) sendPhrase(text, gen, id++);
                },
            );
            if (ctx !== callCtx) return;
            // Where the talker's time went: on the server (provider read, provider answer, first words) and in the page.
            if (talked) {
                const firstOnPage = t?.ttft == null ? null : Math.round(t.ttft);
                log(`Talker: server first words ${talked.server?.firstDelta ?? "—"} ms (provider answered ${talked.server?.headers} ms), page first words ${firstOnPage ?? "—"} ms, whole reply ${talked.roundTrip} ms`, "dim");
                report({ kind: "talker", model, ...talked, firstOnPage, messages: sentMessages.length, chars: JSON.stringify(sentMessages).length });
            }
            if (gen !== state.gen) return;
            if (relay && state.replyText.trim().toLowerCase().startsWith(SILENT)) {
                // Nothing worth saying: no voice, no bubble.
                bubble.remove();
                pending = "";
            }
            const { out } = phrases(pending, true);
            for (const text of out) sendPhrase(text, gen, id++);
            state.replyDone = true;
            if (id === 0 || (state.systemSpoken !== undefined && !state.systemSpeaking && state.playing.length === 0 && !state.queuedSystem)) finishReply();
        } catch (error) {
            if (ctx === callCtx && error.name !== "AbortError" && !ac.signal.aborted) {
                log(String(error), "err");
                bubble.textContent = `(error) ${error.message}`;
            }
        } finally {
            replyRequests.delete(ac);
        }
    }

    function sendPhrase(text, gen, id) {
        const clean = text.replace(/[*_`#>]/g, "").trim();
        if (!clean) return;
        const t = state.replyTimings;
        if (t && !t.firstPhrase) t.firstPhrase = now();
        state.firstPhraseSent = true;
        requestSpeech(clean, gen, id);
    }

    function requestSpeech(text, gen, id) {
        // Voice and speed are live (for the engine the call started with). Already scheduled audio is not replayed.
        const live = prefs.get().settings;
        const voice = voiceFor({ ...live, ttsEngine: settings.ttsEngine });
        ttsWorker.postMessage({ type: "say", text, gen, id, voice, speed: live.speed });
    }

    /** The user talks over Pi: stop the voice now, keep in history only what was heard. */
    function interrupt() {
        if (state.phase !== "speaking" && state.phase !== "thinking") return;
        const t0 = now();
        if (state.systemSpoken !== undefined && state.systemHeard) state.systemSpoken += ` ${state.systemHeard}…`;
        const heard = stopAudio();
        state.abort?.abort();
        const gen = ++state.gen;
        ttsWorker.postMessage({ type: "cancel", gen });
        if (!heard && state.relaying) {
            // An update the user talked over before Pi said it: the talker read it; it can come up again.
            state.replyBubble?.remove();
            state.replyFinished = true;
            state.history.push({ role: "assistant", content: "[interrupted before speaking]" });
        } else if (!heard && state.history.at(-1)?.role === "user") {
            // Nothing was heard yet: the user only paused. Join the last words to the next ones, as one turn.
            state.carry = `${state.history.pop().content} ${state.carry}`.trim();
            // Its messages go: the joined words show again, as one, when the turn ends.
            state.userBubble?.remove();
            state.replyBubble?.remove();
            state.replyFinished = true;
            log(`Joined to the next words: "${state.carry}"`, "warn");
        } else if (!state.replyFinished && state.replyText) {
            state.replyFinished = true;
            state.history.push({ role: "assistant", content: heard ? `${heard} [interrupted by the user]` : "[interrupted before speaking]" });
            log(`Interrupted after: "${heard || "nothing"}" (${Math.round(now() - t0)} ms to stop)`, "warn");
        }
    }

    // ---------- turn handling ----------

    function onVad(msg) {
        if (msg.type === "log") return log(msg.message, "warn");
        if (msg.inputEpoch !== undefined && (muted || msg.inputEpoch !== inputEpoch)) return;
        // Until every model is ready, show the level only; speech in that time is not part of the call.
        if (state.phase === "loading" && msg.type !== "ready" && msg.type !== "level" && msg.type !== "error") return;
        switch (msg.type) {
            case "ready":
                ready.vad = msg;
                log(`VAD + Smart Turn ready in ${msg.ms} ms (${msg.threads} WASM threads; Smart Turn: ${msg.smartTurnProvider})`);
                checkReady();
                break;
            case "level":
                micLevel = Math.min(1, msg.level * 4);
                $("prob").textContent = msg.p.toFixed(2);
                break;
            case "speech-start":
                stopSample();
                if (prefs.get().settings.bargeIn && (state.phase === "speaking" || state.phase === "thinking")) {
                    interrupt();
                }
                // A transcript still on its way belongs with these new words.
                if (state.sttFor?.kind === "final") state.carryId = state.sttFor.id;
                setPhase("user");
                state.turnId++;
                state.specText = null;
                break;
            case "vad-stop": {
                state.timings = { speechEnd: msg.speechEndAt, vadStop: msg.at };
                log(`VAD stop (${(msg.audio.length / 16000).toFixed(1)} s of audio)`);
                // Speculative STT: start now, so the text is often ready when Smart Turn says the turn is over.
                if (settings.startEarly && sttWorker) {
                    state.specAudioLen = msg.audio.length;
                    state.specText = null;
                    const id = ++state.sttId;
                    state.sttFor = { id, kind: "spec", turnId: state.turnId, len: msg.audio.length };
                    sttWorker.postMessage({ type: "transcribe", id, audio: msg.audio }, [msg.audio.buffer]);
                }
                break;
            }
            case "turn-incomplete":
                if (state.timings) {
                    state.timings.smartTurnMs = msg.ms;
                    state.timings.smartTurnP = msg.p;
                }
                log(`Smart Turn: not finished (p=${msg.p.toFixed(2)}, ${msg.ms} ms). Waiting…`, "dim");
                setPhase("user");
                break;
            case "turn-end": {
                const t = state.timings ?? { speechEnd: msg.speechEndAt };
                t.turnEnd = msg.at;
                t.turnReason = msg.reason === "smart-turn" ? `Smart Turn p=${msg.p.toFixed(2)} in ${msg.ms} ms` : msg.reason;
                if (msg.reason === "smart-turn") {
                    t.smartTurnMs = msg.ms;
                    t.smartTurnP = msg.p;
                }
                state.timings = t;
                log(`Turn over: ${t.turnReason}`);
                setPhase("thinking");
                // Dictation heard the words as they were said: take them.
                if (dictation) {
                    const id = ++state.sttId;
                    state.sttFor = { id, kind: "final", turnId: state.turnId, len: msg.audio.length };
                    dictation.takeTurn().then(({ text, ms }) => {
                        if (state.sttFor?.id !== id) return;
                        log(`Dictation (${ms} ms to settle): "${text}"`, "dim");
                        userTurn(text, ms);
                    });
                    break;
                }
                // If the speculative transcript covers this same audio, use it; else transcribe again.
                if (state.sttFor?.kind === "spec" && Math.abs(state.sttFor.len - msg.audio.length) < 16000 * 0.3) {
                    state.sttFor.kind = "final";
                    t.specUsed = true;
                    if (state.specText !== null) userTurn(state.specText, state.specMs);
                } else {
                    const id = ++state.sttId;
                    state.sttFor = { id, kind: "final", turnId: state.turnId, len: msg.audio.length };
                    sttWorker.postMessage({ type: "transcribe", id, audio: msg.audio }, [msg.audio.buffer]);
                }
                break;
            }
            case "error":
                workerError("VAD", msg.message);
                break;
        }
    }

    function onStt(msg) {
        if (msg.type === "progress") return progress("stt", msg);
        if (msg.type === "ready") {
            ready.stt = msg;
            log(`STT ready: ${msg.model} on ${msg.device} (${msg.dtype}) in ${msg.ms} ms`);
            return checkReady();
        }
        if (msg.type === "error") return workerError("STT", msg.message);
        if (msg.type === "text" && msg.id === state.carryId) {
            state.carry = `${state.carry} ${msg.text}`.trim();
            state.carryId = null;
            log(`STT (${msg.ms} ms), kept for the next turn: "${msg.text}"`, "dim");
            return;
        }
        if (msg.type !== "text" || msg.id !== state.sttFor?.id) return;
        log(`STT (${msg.ms} ms): "${msg.text}"`, "dim");
        if (state.sttFor.kind === "spec") {
            state.specText = msg.text;
            state.specMs = msg.ms;
        } else userTurn(msg.text, msg.ms);
    }

    function userTurn(text, ms) {
        state.sttFor = null;
        if (state.timings) {
            state.timings.text = now();
            state.timings.sttMs = ms;
        }
        const clean = `${state.carry ?? ""} ${text.replace(/^\[.*?\]$/, "")}`.trim();
        state.carry = "";
        if (!clean || /^(\.|you|thank you\.?)$/i.test(clean)) {
            log("Empty or noise transcript: ignored", "dim");
            setPhase("listening");
            return;
        }
        state.userBubble = say("user", clean);
        // With a session behind the call, the words go to it at once, as they are: it does the work.
        if (linked()) {
            io.link.send(io.callConversation(), clean).catch((error) => log(`Could not send to the session: ${error.message}`, "err"));
        }
        reply(clean);
    }

    function onTts(msg) {
        if (msg.type === "progress") return progress("tts", msg);
        if (msg.type === "ready") {
            ready.tts = msg;
            log(`${TTS[settings.ttsEngine].short} ready on ${msg.device} (${msg.dtype}) in ${msg.ms} ms`);
            return checkReady();
        }
        if (msg.type === "error") return workerError("TTS", msg.message);
        if (msg.type.startsWith("system-")) return onSystemSpeech(msg);
        if (msg.type === "audio") {
            if (typeof msg.id === "string") {
                if (msg.id === `sample-${sampleId}` && msg.gen === state.gen) {
                    const source = audioSource(msg.audio, msg.rate);
                    sampleSource = source;
                    source.onended = () => {
                        if (sampleSource === source) sampleSource = null;
                    };
                    source.start(Math.max(ctx.currentTime + 0.01, state.playEnd));
                }
                return;
            }
            const t = state.replyTimings;
            if (t && !t.firstAudio && msg.gen === state.gen) {
                t.firstAudio = msg.at;
                t.ttsMs = msg.ms;
            }
            log(`${TTS[settings.ttsEngine].short}: ${msg.ms} ms for ${(msg.audio.length / msg.rate).toFixed(2)} s of speech`, "dim");
            play(msg.audio, msg.rate, msg.text, msg.gen, msg.id);
        }
    }

    function progress(kind, p) {
        if (state.phase !== "loading") return;
        const file = `${kind}:${p.name ?? ""}:${p.file}`;
        if (p.status === "progress" && p.total && Number.isFinite(p.loaded)) {
            loads.set(file, { loaded: p.loaded, total: p.total });
        } else if (p.status === "done" && loads.has(file)) {
            loads.get(file).loaded = loads.get(file).total;
        } else return;
        const parts = [...loads.values()];
        const done = parts.reduce((sum, part) => sum + part.loaded, 0);
        const total = parts.reduce((sum, part) => sum + part.total, 0);
        loadLabel = `Loading models · ${(done / 1e6).toFixed(0)} / ${(total / 1e6).toFixed(0)} MB`;
        showPhase();
    }

    function checkReady() {
        if (state.phase === "loading" && ready.vad && ready.stt && ready.tts) {
            setPhase("listening");
            prefs.setSample(playSample);
            log("Ready. Talk.", "ok");
            report({ kind: "load", vadMs: ready.vad.ms, sttMs: ready.stt.ms, ttsMs: ready.tts.ms });
            startNudge();
        }
    }

    // ---------- nudges (fixed text, no model) ----------

    let lastHeard = now();
    let nudged = 0;
    function startNudge() {
        lastHeard = now();
        clearInterval(nudgeTimer);
        nudgeTimer = setInterval(() => {
            if (state.phase === "user") nudged = 0; // only the user's voice resets the nudges
            if (state.phase === "listening") maybeRelay(false);
            // No nudges while the session's agent works: it is not quiet.
            if (muted || state.phase !== "listening" || state.agentBusy) {
                lastHeard = now();
                return;
            }
            const quiet = now() - lastHeard;
            const first = settings.nudge * 1000;
            if (first > 0 && nudged === 0 && quiet > first) {
                nudged = 1;
                speakFixed("I'm here whenever you're ready.");
            } else if (first > 0 && nudged === 1 && quiet > 60_000) {
                nudged = 2;
                speakFixed("Are you still there? I can't hear you.");
            }
        }, 500);
    }

    function speakFixed(text) {
        stopSample();
        const gen = ++state.gen;
        state.playedLog = [];
        state.systemSpoken = settings.ttsEngine === "system" ? "" : undefined;
        state.replyText = text;
        state.replyDone = true;
        state.replyFinished = false;
        state.timings = state.replyTimings = null;
        say("assistant nudge", text);
        ttsWorker.postMessage({ type: "cancel", gen });
        requestSpeech(text, gen, 0);
    }

    // ---------- start ----------

    async function start() {
        if (state.phase !== "off" || unmounted) return;
        const attempt = state;
        const heldFocus = document.activeElement === $("start");
        $("callError").hidden = true;
        $("chat").replaceChildren();
        $("chat").hidden = true;
        $("timings").innerHTML = EMPTY_TIMINGS;
        $("summary").textContent = "";
        setPhase("loading");
        if (heldFocus) $("end").focus({ preventScroll: true });

        try {
            // Create the audio context in the click, before waiting for the settings or permission.
            const callCtx = new AudioContext({ sampleRate: 16000 });
            ctx = callCtx;
            // Pi's voice goes through an analyser, so the orb moves with it.
            outGain = callCtx.createGain();
            analyser = callCtx.createAnalyser();
            analyser.fftSize = 512;
            outGain.connect(analyser);
            analyser.connect(callCtx.destination);
            clearInterval(levelTimer);
            levelTimer = setInterval(levelTick, 33);
            await Promise.all([prefs.refresh(), prefs.loadModels()]);
            if (state !== attempt) return;
            const next = prefs.get();
            settings = next.settings;
            talker = resolveTalker(settings.talkerModel, next.models);
            if (next.prefsError) log(next.prefsError, "warn");
            if (next.modelsError) log(next.modelsError, "warn");
            $("diagnostics").open = settings.showTimings;
            showEngines();

            let adapter = null;
            const wantsGpu = settings.sttDevice === "webgpu" || settings.ttsDevice === "webgpu";
            if (wantsGpu && navigator.gpu) {
                try { adapter = await navigator.gpu.requestAdapter(); } catch {}
            }
            if (state !== attempt) return;
            const device = (wanted) => wanted === "webgpu" && adapter ? "webgpu" : "wasm";
            devices = { stt: device(settings.sttDevice), tts: device(settings.ttsDevice) };
            showEngines();
            if (wantsGpu && !adapter) log("WebGPU is not available here: using WASM", "warn");
            log(`Cross-origin isolated: ${crossOriginIsolated} (WASM threads ${crossOriginIsolated ? "on" : "off"})`);
            const info = adapter?.info;
            callInfo = {
                device: settings.sttDevice,
                crossOriginIsolated,
                hardwareConcurrency: navigator.hardwareConcurrency,
                userAgent: navigator.userAgent,
                webgpuAdapter: info ? { vendor: info.vendor, architecture: info.architecture, device: info.device, description: info.description } : null,
            };

            const mic = await navigator.mediaDevices.getUserMedia({
                audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
            });
            if (state !== attempt) {
                mic.getTracks().forEach((track) => track.stop());
                return;
            }
            stream = mic;
            await callCtx.audioWorklet.addModule(`${io.base}capture-worklet.js`);
            if (state !== attempt) return;
            const src = callCtx.createMediaStreamSource(mic);
            capture = new AudioWorkletNode(callCtx, "capture");
            src.connect(capture);

            function worker(name, onMessage) {
                const w = new Worker(`${io.base}${name}-worker.js`, { type: "module" });
                w.onmessage = (event) => { if (state === attempt) onMessage(event.data); };
                w.onerror = (event) => { if (state === attempt) workerError(name, event.message); };
                return w;
            }
            vadWorker = worker("vad", onVad);
            const sttSpec = STT[settings.sttModel];
            if (sttSpec.dictation) {
                if (!dictationAvailable()) throw new Error("This browser has no dictation. Pick a speech-to-text model.");
                dictation = createDictationStt({ onLog: (m) => log(m, "dim"), onError: (m) => log(m, "warn") });
                dictation.start();
                ready.stt = { ms: 0, model: "dictation", device: "browser", dtype: "-" };
            } else {
                sttWorker = worker(sttSpec.worker ?? "stt", onStt);
            }
            const ttsSpec = TTS[settings.ttsEngine];
            if (ttsSpec.system) {
                ttsWorker = createSystemSpeaker((data) => { if (state === attempt) onTts(data); });
            } else {
                ttsWorker = worker(ttsSpec.worker, onTts);
            }

            const channel = new MessageChannel();
            capture.port.postMessage({ port: channel.port1 }, [channel.port1]);
            vadWorker.postMessage({ type: "port", port: channel.port2 }, [channel.port2]);
            const { smartTurn, threshold, startFrames, stopFrames, turnProbability, fallbackMs, silenceMs } = settings;
            vadWorker.postMessage({
                type: "settings",
                settings: { smartTurn, threshold, startFrames, stopFrames, turnProbability, fallbackMs, silenceMs },
            });
            vadWorker.postMessage({ type: "load", device: device(settings.sttDevice) });
            sttWorker?.postMessage({ type: "load", model: sttSpec.model, dtype: sttSpec.dtype, device: devices.stt });
            ttsWorker.postMessage({ type: "load", device: devices.tts });
        } catch (error) {
            if (state === attempt) failStart(error.message);
        }
    }

    function failStart(message) {
        log(`Start failed: ${message}`, "err");
        endCall();
        $("callError").textContent = `Start failed: ${message}`;
        $("callError").hidden = false;
    }

    function workerError(worker, message) {
        if (state.phase === "loading") failStart(`${worker}: ${message}`);
        else log(`${worker}: ${message}`, "err");
    }

    function toggleMute() {
        muted = !muted;
        capture.port.postMessage({ muted, inputEpoch: ++inputEpoch });
        micLevel = 0;
        $("prob").textContent = "0.00";
        if (muted) dictation?.drop();
        // A partial turn cannot cross a mute. Replies already in progress can finish.
        if (muted && state.phase === "user") {
            if (state.sttFor?.kind === "spec") state.sttFor = null;
            state.specText = null;
            state.timings = null;
            state.phase = state.playing.length ? "speaking" : "listening";
        }
        showPhase();
    }

    /** End and unmount both stop the mic, audio, requests, workers, and timers. */
    function endCall() {
        const heldFocus = document.activeElement === $("end") || document.activeElement === $("mute");
        for (const request of replyRequests) request.abort();
        replyRequests.clear();
        stopSample();
        stopAudio();
        state = freshState(state.gen + 1);
        clearInterval(nudgeTimer);
        for (const timer of playedTimers) clearTimeout(timer);
        playedTimers.clear();
        stream?.getTracks().forEach((track) => track.stop());
        for (const worker of [vadWorker, sttWorker, ttsWorker]) worker?.terminate();
        dictation?.stop();
        clearInterval(levelTimer);
        if (ctx && ctx.state !== "closed") ctx.close().catch(() => {});
        ctx = stream = capture = vadWorker = sttWorker = ttsWorker = dictation = outGain = analyser = null;
        micLevel = 0;
        ready = devices = {};
        callInfo = null;
        muted = false;
        inputEpoch = nudged = 0;
        loads.clear();
        loadLabel = PHASE_LABELS.loading;
        $("prob").textContent = "0.00";
        if (prefs.get().sample === playSample) prefs.setSample(null);
        showPhase();
        showEngines();
        if (heldFocus && !unmounted) $("start").focus({ preventScroll: true });
    }

    root.innerHTML = PAGE_HTML;
    root.classList.add("vcp", "vcp-call");
    orb = createOrb($("orb"));
    $("minimize").onclick = () => io.minimize?.();
    $("settings").onclick = $("engines").onclick = io.openSettings ?? null;
    $("start").onclick = () => {
        io.onStart?.();
        start();
    };
    $("end").onclick = endCall;
    $("mute").onclick = toggleMute;
    $("clear").onclick = () => {
        try { localStorage.removeItem("x.voice-call-proto.runs"); } catch {}
        $("summary").textContent = "";
    };

    let showByDefault;
    const syncPrefs = ({ settings: next }) => {
        showEngines();
        if (state.phase === "off" && showByDefault !== next.showTimings) {
            $("diagnostics").open = next.showTimings;
            showByDefault = next.showTimings;
        }
    };
    syncPrefs(prefs.get());
    showPhase();
    const unsubscribe = prefs.subscribe(syncPrefs);
    prefs.refresh();
    prefs.loadModels();
    if (!window.isSecureContext) log("This page needs https for the microphone.", "err");
    log(`WebGPU here: ${"gpu" in navigator ? "yes" : "no"}. Cross-origin isolated: ${crossOriginIsolated}.`, "dim");

    function destroy() {
        if (unmounted) return;
        unmounted = true;
        unsubscribe();
        endCall();
        orb?.destroy();
        orb = null;
        root.replaceChildren();
    }

    return {
        destroy,
        end: endCall,
        toggleMute: () => { if (capture) toggleMute(); },
        state: callState,
        /** An update from the session's agent (the extension's `thinker` event). */
        agent: onAgent,
        /** The panel shows again: scroll the transcript to its end. */
        shown() {
            const chat = $("chat");
            chat.scrollTop = chat.scrollHeight;
        },
    };
}
