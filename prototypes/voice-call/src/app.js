// PROTOTYPE, throwaway (drop-in extension voice-call-proto). A voice call that runs on this device: mic -> Silero VAD -> Smart Turn -> STT -> talker
// (streamed from the server's model provider) -> Kokoro -> speakers. Talking over it stops the voice at once.

// Inside Pi Pocket: `mount(root, io)` draws the page into `root`. `io.talk` streams the talker through the
// extension's route; `io.base` is the folder that serves the workers.
import { PAGE_HTML } from "./page-html.js";
import { createTabs, engineSentence, fallHtml, needsText, renderBoard, showLastCall, splitHeard } from "./call-panel.js";
import { DEFAULTS, SAMPLE_TEXT, STT, TTS, createPrefs, engineChip, resolveTalker, voiceFor } from "./prefs.js";
import { createDictationStt, dictationAvailable } from "./dictation-stt.js";
import { createSystemSpeaker } from "./system-tts.js";
import { createOrb } from "./orb.js";
import { deviceInfo, isPhone, phoneEngines } from "./device-profile.js";
import { cleanupModelCache } from "./model-cache.js";

export { createPrefs, menuHint } from "./prefs.js";
export { createSettingsSheet } from "./settings.js";
export { createOrb } from "./orb.js";
export { startFork, takeOldForkSettings } from "./forks.js";
export { callConfig } from "./prefs.js";

const now = () => performance.timeOrigin + performance.now();
/** iPhone and iPad (also iPad as "Macintosh" with touch): one audio session, so recognition and the system voice clash. */
const sharesAudioSession = /iPhone|iPad|iPod/.test(navigator.userAgent)
    || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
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

// With a session behind the call: the talker is its voice, and the session ("the agent") does the work. The talker
// reaches the session only through its tools: what the user says goes nowhere unless a tool sends it.
const SYSTEM_LINKED = `You are the voice of Pi, a coding agent, in a live voice call. The user called from a Pi session. That
session's agent does the real work: it reads the code, runs commands, and changes files. You are its voice.

How the call works:
- Nothing the user says reaches the agent unless you call a tool. Small talk, greetings, "can you hear me", thanks,
  and questions you can answer from this call: answer yourself, with no tool.
- Work the user clearly asks to start: do_task. Give no spoken preamble; the call confirms the queue entry from its receipt.
- A follow-up goes to the same task. Name its work_item from [work] when possible. If several tasks could match,
  ask which one; do not start new work. An idea for later or a bookmark is not permission to start.
- If the user asks to pin something without starting it, say the call cannot pin tasks, and do not call a tool.
- When plan is available, use it only for clear new work with separate steps. Use after for dependencies. Do not
  put work on different branches if the steps need the same change. A usual change and its tests can be one task.
- A quick look at the code ("what is in that file", "where is X"): read or search, and answer yourself. A question
  that needs real study or the web: ask.
- A question only the agent, the code, or the web can answer: ask. It never interrupts the work; the answer comes
  back to you later.
- The user wants work stopped: say what you will stop, wait for a clear yes, then stop.
- A by-the-way, a preference, an idea for later: note. It waits until the main session finishes its current work.
- "How is it going", "what did it say", "what changed": session_status, recent_updates, or changes. Never guess.
- When a side task finishes, say what it did, then ask what to do next. Its update ends with "merge check:". While
  the check still runs, say it is checking; its result comes later as a "merge check of the side task" update: say
  it in one short line then. Say it is ready to merge only when the merge check says verified. Never call it ready
  from its own words. Else say the check plainly: a conflict with main (in which files), tests that fail when merged,
  no commits, uncommitted changes, or not checked. Do not merge or decide anything yourself: what the user says next
  goes to the main session.
- Join a request the user said over several turns into one clear task. If it is unclear, ask first.
- Do not claim any work was sent, started, stopped, approved, or merged before the tool confirms that fact.
  After a tool result, give one short sentence that agrees with the result.
- A side task whose merge check is not verified is not ready to merge, even when its answer says it is. With no
  merge check, trust its answer.
- When a do_task result says "Unsure", ask the user its one short question, then call do_task again with confirmed.
- You cannot change files, run commands, or browse yourself. Never pretend you did. Never invent results.
- Never do a task yourself, even a small one: no poem, code, text, or answer that is the work. do_task it, and say
  only that it is on its way; the agent's answer comes back to you.
- Messages that start with [agent] tell you what the agent did. They are not from the user.
- The agent cannot be approved by voice. When it waits for approval, tell the user to approve it on screen.

How to talk:
- Speak like a person on a call: 1 to 3 short sentences, main point first. Plain words only: no Markdown, no symbols,
  no code, no file paths, no URLs, no lists read aloud.
- When an [agent] update comes: say only what is new and matters to the user. Never repeat what you already said in
  this call. A final answer: its main point and what it means. Progress: one short line. When nothing is worth
  saying, answer with exactly: (silent)
- If the user's words seem cut off or garbled, ask a short question.
- When the user says goodbye, say a short goodbye, then end_call.`;

// Added to the linked prompt when the talker picks where work goes (the routing setting "model"). The same for the
// whole call, so the provider's cache keeps the start of each request.
const ROUTING_RULES = `

Where work goes (you pick it):
- Each user turn ends with a [work] list: the main session and the open side tasks, with what each is doing.
- do_task's where: main_now when the task changes or adds to the main session's current work; side:<id> when it
  belongs with that side task's work; main_next when it should follow the main session's current work; new_side_task
  for separate work that should not wait. Pick by what the work is; where it then runs, the result says.
- Under each place, [work] lists its work items (w1, w2, ...): one piece of work and its follow-ups. When the task
  continues one of them, give its id as work_item: the task then goes to that work item's session. When unsure, leave
  work_item out: the code finds the work item from the words.`;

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
        case "helper": {
            const head = `${update.tool.startsWith("side task") ? `the ${update.tool} finished` : `the answer to your ${update.tool} question came`}: ${text}`;
            // A side task's merge check, from the server: the only word on whether it is ready. It comes pending
            // ("checking") with the answer; its result follows as a "merge" update.
            if (!update.merge) return head;
            if (update.merge.state === "checking") return `${head}\nmerge check: still running (not ready to merge yet; its result follows)`;
            return `${head}\nmerge check: ${update.merge.text}${update.merge.state === "verified" ? " (ready to merge)" : " (not ready to merge)"}`;
        }
        case "merge":
            return `merge check of the ${update.tool}: ${text}${update.merge?.state === "verified" ? " (ready to merge)" : " (not ready to merge)"}`;
        case "error": return `error: ${text}`;
        // A side task's milestone (the "Updates from side tasks" setting), or a split joining its parts.
        case "side": return text;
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
            pendingSpeech: new Set(), // ids of this reply's phrases sent to the voice and not back yet
            early: null, // a talker reply started on the words of a pause, before the turn ended (startEarlyReply)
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
            lastUserRaw: "", // the user's own words of the last turn, without the agent's updates in front
            lastAgentLines: [], // the agent's updates put in front of the last turn
            said: [], // the word sets of the sentences said in this call, so a relay does not say them again
            replyTools: null, // { spoken, runs }: tool calls of the reply that plays now
            endAfterReply: false,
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
    let tabs = null;
    let callStartedAt = 0;
    // The Talk tab's captions: the user's last words and Pi's last reply (each a transcript line).
    let capYouEl = null;
    let capPiEl = null;
    let capKey = "";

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
        showCaptions();
    }

    /** Talk tab in a call: Pi's last reply large, the words already played bright and the rest dim; the user's words above. */
    function showCaptions() {
        if (state.phase === "off" || $("pane-talk").hidden) return;
        const you = capYouEl?.isConnected ? capYouEl.textContent : "";
        const reply = capPiEl?.isConnected ? capPiEl.textContent : "";
        const heard = reply && reply !== "…" ? heardText().replace(/…/g, "").split(/\s+/).filter(Boolean).length : 0;
        const [said, rest] = splitHeard(reply, heard);
        const key = `${you}\u0000${said.length}\u0000${reply}`;
        if (key === capKey) return;
        capKey = key;
        $("capYou").hidden = !you;
        $("capYouText").textContent = you;
        $("capPi").hidden = !reply;
        $("capSaid").textContent = said;
        $("capRest").textContent = rest;
    }

    function resetCaptions() {
        capYouEl = capPiEl = null;
        capKey = "";
        $("capYou").hidden = $("capPi").hidden = true;
    }

    function setPhase(phase) {
        state.phase = phase;
        showPhase();
    }

    function showEngines() {
        const next = prefs.get();
        // Before a call: the engines in plain words. In a call: the short chip line of what runs.
        const text = state.phase === "off"
            ? engineSentence(next.settings, next.models)
            : engineChip({ ...settings, talkerModel: talker }, [], devices);
        $("engineText").textContent = text;
    }

    function say(role, text) {
        const div = document.createElement("div");
        div.className = `msg ${role}`;
        div.textContent = text;
        // The session agent's lines go to the Work tab's log, newest last; the transcript keeps only the talk.
        if (role.startsWith("agent")) {
            const work = $("workLog");
            const atEnd = work.scrollHeight - work.scrollTop - work.clientHeight < 8;
            work.append(div);
            while (work.children.length > 300) work.firstChild.remove();
            if (atEnd) work.scrollTop = work.scrollHeight;
            return div;
        }
        if (role === "user") capYouEl = div;
        else if (role.startsWith("assistant")) capPiEl = div;
        const chat = $("chat");
        chat.hidden = false;
        chat.append(div);
        chat.scrollTop = chat.scrollHeight;
        return div;
    }

    function row(label, ms, note = "") {
        return `<tr><td>${label}</td><td class="num">${ms === null || ms === undefined ? "—" : Math.round(ms)}</td><td>${note}</td></tr>`;
    }

    /**
     * The exact request the talker got this turn, and how much of it the provider had cached. Kept as the last one, and
     * the first of the call, to see what changes at the start (a change there costs the cache).
     */
    let firstPrompt = null;
    function showPrompt(sent, usage, work) {
        if (!sent) return;
        const system = sent.messages?.[0]?.role === "system" ? sent.messages[0].content : "";
        firstPrompt ??= { system, tools: sent.tools?.join(",") ?? "" };
        const sameStart = firstPrompt.system === system && firstPrompt.tools === (sent.tools?.join(",") ?? "");
        const chars = JSON.stringify(sent.messages).length;
        const box = $("prompt");
        if (!box) return;
        const head = [
            `Model ${sent.model} · thinking ${sent.reasoning_effort ?? "default"} · ${sent.messages.length} messages · ${chars} chars`,
            `System prompt ${system.length} chars · tools ${sent.tools?.length ?? 0} (${sent.toolsChars} chars)`,
            usage ? `Tokens: ${usage.prompt} in, ${usage.cached} cached (${usage.prompt ? Math.round((100 * usage.cached) / usage.prompt) : 0}%), ${usage.output} out`
                : "Tokens: the provider sent no usage",
            sameStart ? "Start of the request: the same as the call's first (cache-safe)" : "Start of the request CHANGED since the call's first: the cache restarts",
            work ? "[work] list added at the end of the user turn" : "",
        ].filter(Boolean).join("\n");
        $("promptHead").textContent = head;
        box.textContent = JSON.stringify({ ...sent, toolsChars: undefined }, null, 2);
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
        // The same steps as bars: each from the step before to its own time.
        $("fall").innerHTML = fallHtml([
            ["VAD saw the stop", rel(t.vadStop)],
            ["Turn ended", rel(t.turnEnd), t.turnReason ?? ""],
            ["Transcript ready", rel(t.text), t.sttMs ? `STT took ${t.sttMs} ms${t.specUsed ? ", speculative" : ""}` : ""],
            ["Talker's first word", rel(t.firstToken), t.ttft ? `model ${Math.round(t.ttft)} ms` : ""],
            ["First phrase sent to voice", rel(t.firstPhrase)],
            ["First audio made", rel(t.firstAudio), t.ttsMs ? `${TTS[settings.ttsEngine]?.short ?? "Voice"} took ${t.ttsMs} ms` : ""],
            ["You heard it", rel(t.played)],
        ]);
        if (t.played) {
            const total = Math.round(t.played - base);
            $("summary").textContent = `This turn: ${total} ms.`;
            $("bigMs").hidden = false;
            $("bigMs").textContent = `${(total / 1000).toFixed(2)} s`;
            $("bigNote").textContent = "from your last word to Pi's voice.";
            try {
                const history = JSON.parse(localStorage.getItem("x.voice-call-proto.runs") ?? "[]");
                history.unshift({ total, at: Date.now(), stt: STT[settings.sttModel].model, smart: settings.smartTurn });
                const recent = history.slice(0, 20);
                localStorage.setItem("x.voice-call-proto.runs", JSON.stringify(recent));
                const totals = recent.map((h) => h.total).sort((a, b) => a - b);
                const p50 = totals[Math.floor(totals.length / 2)];
                $("summary").textContent += ` Median of the last ${totals.length}: ${p50} ms.`;
                $("bigNote").textContent += ` Median of the last ${totals.length}: ${(p50 / 1000).toFixed(2)} s.`;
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
            if (gen === state.gen) maybeFinishReply();
        };
    }

    /**
     * The reply is over when its words are all made, every phrase sent to the voice came back, and nothing plays. A
     * phrase still being made must hold it: else the reply ends between two phrases, and the next one leaves the call
     * "speaking" for good.
     */
    function maybeFinishReply() {
        if (!state.replyDone || state.playing.length || state.pendingSpeech.size) return;
        if (!state.replyFinished) finishReply();
        else if (state.phase === "speaking") setPhase("listening");
    }

    // The browser's or the system's voice: no audio comes back, only when each phrase starts and ends.
    function onSystemSpeech(msg) {
        if (msg.type === "system-stuck") {
            log(`System voice: a phrase ended by the watchdog (${msg.why}, ${msg.ms} ms)`, "warn");
            stage("system-voice stuck", { why: msg.why, ms: msg.ms });
        }
        if (msg.gen !== state.gen) return;
        if (typeof msg.id === "string") return; // a sample
        if (msg.type === "system-start") {
            // Safari on iOS cannot recognise speech while its own voice talks: it drops the voice's end event and says
            // "No microphone found". Dictation rests while Pi speaks; talking over Pi still works (the call's own mic).
            if (sharesAudioSession) dictation?.pause();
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
                dictation?.resume();
                if (state.replyDone) finishReply();
            }
        }
    }

    function finishReply() {
        if (state.replyFinished) return;
        state.replyFinished = true;
        dictation?.resume();
        state.history.push({ role: "assistant", content: state.replyText || "(no words)" });
        state.lastSpokeAt = now();
        if (state.phase !== "user") setPhase("listening");
        const tools = state.replyTools;
        state.replyTools = null;
        if (tools && tools.turn === state.turnId) {
            void afterTools(tools.spoken, tools.runs ?? Promise.all(tools.calls.map(runTool)));
            return;
        }
        if (state.endAfterReply) endSoon();
        // Updates that came while Pi spoke: say them now.
        setTimeout(() => maybeRelay(false), 400);
    }

    // ---------- the session behind the call ----------

    const linked = () => Boolean(io.link && io.callConversation?.());
    const URGENT = new Set(["answer", "approval", "error", "helper"]);
    let relayTimer;

    /** An update from the session's agent: show it, keep it for the talker, and say it when it matters. */
    function onAgent(update) {
        if (!update || state.phase === "off" || state.phase === "loading" || update.session !== io.callConversation?.()) return false;
        // The notes kept during the call: the session finished its work, so they go to it now. Not for the talker.
        if (update.kind === "notes") {
            io.link.send(update.session, update.text, "followUp")
                .then(() => log("Notes sent to the session", "dim"))
                .catch((error) => log(`Could not send the notes: ${error.message}`, "err"));
            return true;
        }
        state.agentSeen = true;
        // A question's fork answered: it leaves the session list.
        if (update.kind === "helper" && update.archive && update.fork) {
            io.link.archive?.(update.fork).catch((error) => log(`Could not archive fork ${update.fork}: ${error.message}`, "warn"));
        }
        if (update.kind === "started") state.agentBusy = true;
        if (update.kind === "ended") state.agentBusy = false;
        const line = agentLine(update);
        state.agentQueue.push(line);
        const div = say(`agent ${update.kind}`, line.length > 240 ? `${line.slice(0, 240)}…` : line);
        div.title = line;
        const urgent = URGENT.has(update.kind) || update.urgent === true || (update.kind === "ended" && update.outcome !== "done");
        if (urgent) {
            // A short wait, so the updates that come with it go in the same reply.
            clearTimeout(relayTimer);
            relayTimer = setTimeout(() => maybeRelay(true), 600);
        }
        return true;
    }

    /** Has the talker say the agent's updates, when nobody talks and Pi says nothing. Progress: at most every 20 s. */
    function maybeRelay(urgent) {
        if (urgent) log(`Relay asked: ${state.agentQueue.length} updates, phase ${state.phase}, tts ${Boolean(ttsWorker)}`, "dim");
        if (!state.agentQueue.length || state.phase !== "listening" || !ttsWorker || state.toolsPending) return;
        const hasUrgent = state.agentQueue.some((line) => /^(final answer|waits for approval|error|stopped|the answer to your|the side task|side task \d+ (waits|stopped)|all \d+ parts)/.test(line));
        const quietFor = now() - (state.lastSpokeAt ?? 0);
        if (!urgent && !hasUrgent && quietFor < 20_000) return;
        const lines = state.agentQueue.splice(0);
        reply(`[agent]\n${lines.join("\n")}`, { relay: true });
    }

    /** The agent's updates the talker has not read, in front of what the user just said. Keeps them, in case the turn
     *  is joined to the next one: then they go back in the queue, and only the user's words are carried. */
    function withAgentUpdates(text) {
        state.lastUserRaw = text;
        state.lastAgentLines = state.agentQueue.splice(0);
        return userContent(text, state.lastAgentLines);
    }

    /** The user's turn as the talker reads it: the agent's updates that came meanwhile, then the user's words. */
    function userContent(text, agentLines = state.agentQueue) {
        if (!agentLines.length) return text;
        return `[agent]\n${agentLines.join("\n")}\n\n[user] ${text}`;
    }

    /** What a reply sends to the talker, after its user turn is in `history`. */
    function talkBody(history, isAfterTools = false) {
        const system = linked() ? SYSTEM_LINKED + (settings.routing === "model" ? ROUTING_RULES : "") : SYSTEM;
        return {
            model: talker,
            max_tokens: settings.maxTokens,
            messages: [{ role: "system", content: system }, ...history.slice(-settings.historyTurns)],
            thinking: settings.talkerThinking,
            // Tools only with a session behind the call, and not right after tools ran: no loops.
            tools: linked() && !isAfterTools,
            routing: settings.routing,
            session: io.callConversation?.() ?? null,
        };
    }

    /**
     * The server added the [work] list to the last user turn: keep that turn as it was sent, so the next request starts
     * with the same text and the provider's cache still holds it.
     */
    function keepWork(sentMessages, work) {
        if (!work) return;
        const sentTurn = sentMessages[sentMessages.length - 1];
        for (let i = state.history.length - 1; i >= 0; i--) {
            if (state.history[i].role === "user" && state.history[i].content === sentTurn?.content) {
                state.history[i] = { ...state.history[i], content: `${sentTurn.content}\n\n${work}` };
                return;
            }
        }
    }

    // ---------- an early reply ----------

    // When the words of a pause are known before Smart Turn says the turn is over, the talker starts on them at once.
    // Its words wait, unheard, until the turn ends on that same audio; then the reply takes them, and it is often
    // already done. If the user goes on talking, or the turn is other words, it is dropped (nothing ran: tools only
    // run once a reply is heard).
    function startEarlyReply(text) {
        dropEarlyReply();
        const clean = `${state.carry ?? ""} ${text.replace(/^\[.*?\]$/, "")}`.trim();
        if (!clean || isNoise(clean) || !ttsWorker) return;
        const body = talkBody([...state.history, { role: "user", content: userContent(clean) }]);
        const ac = new AbortController();
        replyRequests.add(ac);
        const early = { clean, key: JSON.stringify(body), ac, deltas: [], listener: null, at: now(), firstAt: null };
        early.done = io.talk(body, ac.signal, (delta) => {
            early.firstAt ??= now();
            early.deltas.push(delta);
            early.listener?.(delta);
        }).finally(() => replyRequests.delete(ac));
        early.done.catch(() => {});
        state.early = early;
        log(`Early reply started on: "${clean}"`, "dim");
    }

    function dropEarlyReply() {
        if (!state.early) return;
        state.early.ac.abort();
        state.early = null;
    }

    /** The early reply, if it was made for exactly this request; it is taken once. */
    function takeEarlyReply(body) {
        const early = state.early;
        state.early = null;
        if (!early) return null;
        if (early.key === JSON.stringify(body)) return early;
        early.ac.abort();
        return null;
    }

    const isNoise = (text) => /^(\.|you|thank you\.?)$/i.test(text);

    // The connection to the talker's provider closes after a few idle seconds; a new one costs a TLS handshake on the
    // reply's path. When the user starts or pauses talking, the server opens it again (at most once in 3 s).
    let lastWarm = 0;
    function warmTalker() {
        if (!io.warm || now() - lastWarm < 3000) return;
        lastWarm = now();
        io.warm().catch(() => {});
    }

    // ---------- the talker's tools ----------

    const LOOK = new Set(["session_status", "recent_updates", "changes", "read", "search"]);

    /** Runs one tool call: the extension says what it means; the page does the action with the person's sign-in. */
    async function runTool(call) {
        const session = io.callConversation?.();
        let args = {};
        try { args = JSON.parse(call.args || "{}"); } catch {}
        // A stop needs a clear yes to the talker's own question, whatever the model says.
        if (call.name === "stop" && !stopConfirmed()) {
            log("stop held: the user did not confirm it", "warn");
            return { name: call.name, ok: false, text: "Not stopped. Ask the user what to stop and wait for a clear yes; call stop only in the turn after that yes." };
        }
        say("agent tool", `${call.name}${args.task ?? args.change ?? args.note ?? args.question ?? args.what ? `: ${args.task ?? args.change ?? args.note ?? args.question ?? args.what}` : ""}`);
        try {
            const done = await io.link.tool(session, call.name, call.args, {
                requestId: `vcp-${crypto.randomUUID()}`,
                transcript: state.lastUserRaw,
            });
            // sendTo: an open side task the talker picked; else the main session.
            if (done.send?.text) await io.link.send(done.sendTo ?? session, done.send.text, done.send.mode);
            if (done.abort) await io.link.abort(session);
            for (const fork of done.abortForks ?? []) await io.link.abort(fork).catch(() => {});
            if (done.fork) {
                const made = await io.link.fork(session, done.fork);
                log(`Fork ${made.id} (${made.how}) for: ${done.fork.task}`, "dim");
            }
            if (done.show) io.link.show(session, done.show);
            if (done.end) state.endAfterReply = true;
            return { name: call.name, ok: true, text: done.result ?? "No result.", receipt: done.receipt };
        } catch (error) {
            return { name: call.name, ok: false, text: `failed: ${error.message}` };
        }
    }

    /** True when the user's last words are a yes to the talker's question before them about stopping. */
    function stopConfirmed() {
        const turns = state.history.filter((m) => m.role === "user" || m.role === "assistant");
        const lastUser = turns.findLastIndex((m) => m.role === "user" && !m.content.startsWith("[tool results]"));
        if (lastUser < 1) return false;
        const asked = turns[lastUser - 1];
        const said = turns[lastUser].content.replace(/^\[agent\][\s\S]*?\[user\] /, "");
        return asked.role === "assistant" && /\bstop/i.test(asked.content) && /\?/.test(asked.content)
            && /\b(yes|yeah|yep|yup|sure|do it|go ahead|confirm(ed)?|ok(ay)?|please do|stop (it|them|both|all))\b/i.test(said)
            && !/\b(no|don't|do not|wait|not yet|cancel)\b/i.test(said);
    }

    /** After the tools: the talker says the outcome when it said nothing yet, a look tool answered, or a tool failed. */
    async function afterTools(spoken, runs) {
        const callCtx = ctx;
        const gen = state.gen;
        const turn = state;
        turn.toolsPending = runs;
        const results = await runs.finally(() => { if (turn.toolsPending === runs) turn.toolsPending = null; });
        if (ctx !== callCtx) return;
        const lines = results.map((r) => `${r.name}: ${r.text}`);
        if (state.gen !== gen || state.phase !== "listening") {
            // New speech can interrupt the confirmation, but the accepted work must remain part of the call's context.
            for (const [index, result] of results.entries()) {
                if (result.receipt) state.agentQueue.push(`voice work receipt: ${lines[index]}`);
            }
            return;
        }
        if (results.length === 1 && results[0].receipt) {
            log(`Tools: ${lines[0]}`, "dim");
            void reply(`[tool results]\n${lines[0]}`, { relay: true, afterTools: true, receipt: results[0].receipt });
            return;
        }
        log(`Tools: ${lines.join(" | ")}`, "dim");
        state.history.push({ role: "user", content: `[tool results]\n${lines.join("\n")}` });
        // Words up front ("I'll start that.") are said before the code decides where the work goes: when the result says
        // something else (queued, not started; a panel to tap), the talker says it.
        const SAY = /queued|Not started|Not stopped|Not sent|Unsure|Split into|tap |cannot|instead/i;
        const needsWords = !spoken.trim() || results.some((r) => !r.ok || LOOK.has(r.name) || SAY.test(r.text));
        if (needsWords && state.phase !== "off") {
            state.history.pop();
            reply(`[tool results]\n${lines.join("\n")}`, { relay: true, afterTools: true });
        } else {
            state.history.push({ role: "assistant", content: "(ok)" });
            if (state.endAfterReply) endSoon();
        }
    }

    function endSoon() {
        state.endAfterReply = false;
        setTimeout(() => { if (state.phase === "listening") endCall(); }, 600);
    }

    // ---------- repeats: a relay does not say again what this call already said ----------

    const words = (text) => text.toLowerCase().match(/[a-z0-9']{3,}/g) ?? [];
    /** True when most of a sentence's words were in one sentence already said in this call. */
    function alreadySaid(sentence) {
        const own = new Set(words(sentence));
        if (own.size < 5) return false;
        return state.said.some((before) => {
            let shared = 0;
            for (const w of own) if (before.has(w)) shared++;
            return shared / own.size >= 0.7;
        });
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

    async function reply(userText, { relay = false, afterTools: isAfterTools = false, receipt } = {}) {
        stopSample();
        const gen = ++state.gen;
        const turn = state.turnId;
        ttsWorker.postMessage({ type: "cancel", gen });
        state.history.push({ role: "user", content: relay ? userText : withAgentUpdates(userText) });
        state.relaying = relay;
        state.skipRepeated = relay && !receipt;
        state.replyTools = null;
        state.replyText = "";
        state.spokenText = "";
        state.playedLog = [];
        state.systemSpoken = settings.ttsEngine === "system" ? "" : undefined;
        state.replyDone = false;
        state.pendingSpeech = new Set();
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
            // A relay (the agent's updates, or tool results) only speaks: no tools, so it never starts work again.
            const body = talkBody(state.history, isAfterTools || relay);
            const sentMessages = body.messages;
            const early = relay || isAfterTools ? null : takeEarlyReply(body);
            // A tool turn can contain a model preamble followed by a request to start work. Hold the preamble until
            // we know the result is only speech, or is a different tool. A work request is confirmed by real facts.
            let draft = "";
            const preview = (delta) => {
                if (body.tools) draft += delta;
                else onDelta(delta);
            };
            if (early) {
                // The early reply is this one: its request stops with this reply now.
                replyRequests.add(early.ac);
                ac.signal.addEventListener("abort", () => early.ac.abort(), { once: true });
                if (t) {
                    t.early = true;
                    t.earlyLeadMs = Math.round(t0 - early.at);
                }
                log(`Early reply used: started ${Math.round(t0 - early.at)} ms before the turn ended${early.firstAt ? `, first words ${Math.round(early.firstAt - early.at)} ms after its start` : ""}`, "ok");
            }
            const onDelta = (delta) => {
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
            };
            let talked;
            if (receipt) {
                onDelta(receipt);
            } else if (early) {
                for (const delta of early.deltas) preview(delta);
                early.listener = preview;
                try {
                    talked = await early.done;
                } finally {
                    replyRequests.delete(early.ac);
                }
                if (ac.signal.aborted) return;
            } else {
                talked = await io.talk(body, ac.signal, preview);
            }
            if (ctx !== callCtx || gen !== state.gen || ac.signal.aborted) return;
            const work = talked?.toolCalls?.some((tool) => tool.name === "do_task");
            if (work && turn !== state.turnId) {
                // A newer utterance may be a correction, even when audio barge-in is disabled.
                bubble.remove();
            } else if (work && talked.toolCalls.length !== 1) {
                // Filing more than one mutation from a single model answer would permit a half-filed plan.
                talked.toolCalls = [];
                onDelta("Could you confirm which task to start first?");
            } else if (!work && draft) {
                onDelta(draft);
            } else if (work) {
                bubble.remove();
            }
            // Where the talker's time went: on the server (provider read, provider answer, first words) and in the page.
            if (talked) {
                const firstOnPage = t?.ttft == null ? null : Math.round(t.ttft);
                log(`Talker: server first words ${talked.server?.firstDelta ?? "—"} ms (provider answered ${talked.server?.headers} ms), page first words ${firstOnPage ?? "—"} ms, whole reply ${talked.roundTrip} ms`, "dim");
                keepWork(sentMessages, talked.work);
                const { sent, ...rest } = talked;
                report({ kind: "talker", model, ...rest, firstOnPage, messages: sentMessages.length, chars: JSON.stringify(sentMessages).length });
                showPrompt(sent, talked.usage, talked.work);
            }
            if (gen !== state.gen) return;
            if (relay && state.replyText.trim().toLowerCase().startsWith(SILENT)) {
                // Nothing worth saying: no voice, no bubble.
                bubble.remove();
                pending = "";
            }
            const { out } = phrases(pending, true);
            for (const text of out) sendPhrase(text, gen, id++);
            // Only this committed turn can run tools. A speculative or interrupted turn cannot get to this point.
            // For other tools with a spoken preamble, dispatch waits until the preamble ends.
            if (talked?.toolCalls?.length && linked() && turn === state.turnId) {
                const early = talked.toolCalls.every((call) => LOOK.has(call.name));
                state.replyTools = { turn, spoken: state.replyText, calls: talked.toolCalls, runs: early ? Promise.all(talked.toolCalls.map(runTool)) : null };
            }
            state.replyDone = true;
            if (id === 0 || (state.systemSpoken !== undefined && !state.systemSpeaking && state.playing.length === 0 && !state.queuedSystem)) finishReply();
            else if (state.systemSpoken === undefined) maybeFinishReply();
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
        if (state.skipRepeated && alreadySaid(clean)) {
            log(`Already said, skipped: "${clean}"`, "dim");
            return;
        }
        state.said = [...state.said.slice(-40), new Set(words(clean))];
        const t = state.replyTimings;
        if (t && !t.firstPhrase) t.firstPhrase = now();
        state.firstPhraseSent = true;
        requestSpeech(clean, gen, id);
    }

    function requestSpeech(text, gen, id) {
        state.pendingSpeech.add(id);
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
        state.systemSpeaking = false;
        dictation?.resume();
        if (!heard && state.relaying) {
            // An update the user talked over before Pi said it: the talker read it; it can come up again.
            state.replyBubble?.remove();
            state.replyFinished = true;
            state.history.push({ role: "assistant", content: "[interrupted before speaking]" });
        } else if (!heard && state.history.at(-1)?.role === "user") {
            // Nothing was heard yet: the user only paused. Join the last words to the next ones, as one turn. Only the
            // user's own words carry; the agent's updates read with them go back to the queue. Tools the reply asked
            // for do not run: the joined turn decides again.
            state.history.pop();
            state.carry = `${state.lastUserRaw} ${state.carry}`.trim();
            state.agentQueue.unshift(...state.lastAgentLines);
            state.lastAgentLines = [];
            state.replyTools = null;
            // Its messages go: the joined words show again, as one, when the turn ends.
            state.userBubble?.remove();
            state.replyBubble?.remove();
            state.replyFinished = true;
            log(`Joined to the next words: "${state.carry}"`, "warn");
        } else if (!state.replyFinished && state.replyText) {
            state.replyFinished = true;
            const dropped = state.replyTools?.calls.filter((call) => !LOOK.has(call.name)).map((call) => call.name) ?? [];
            state.replyTools = null;
            const note = dropped.length ? ` [tool calls not done, the user talked over them: ${dropped.join(", ")}]` : "";
            state.history.push({ role: "assistant", content: `${heard ? `${heard} [interrupted by the user]` : "[interrupted before speaking]"}${note}` });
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
                // The user goes on: an early reply on the words before is for a turn that did not end.
                dropEarlyReply();
                warmTalker();
                setPhase("user");
                state.turnId++;
                state.specText = null;
                break;
            case "vad-stop": {
                state.timings = { speechEnd: msg.speechEndAt, vadStop: msg.at };
                log(`VAD stop (${(msg.audio.length / 16000).toFixed(1)} s of audio)`);
                warmTalker();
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
                    dropEarlyReply();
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
            // The turn may not be over: start the talker on these words now, unheard until it is.
            if (state.phase === "user") startEarlyReply(msg.text);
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
        if (!clean || isNoise(clean)) {
            dropEarlyReply();
            log("Empty or noise transcript: ignored", "dim");
            setPhase("listening");
            return;
        }
        state.userBubble = say("user", clean);
        // Only a completed user turn can file work. The call speaks after the queue returns a receipt.
        reply(clean);
    }

    function onTts(msg) {
        if (msg.type === "progress") return progress("tts", msg);
        if (msg.type === "ready") {
            ready.tts = msg;
            log(`${TTS[settings.ttsEngine].short} ready on ${msg.device} (${msg.dtype}) in ${msg.ms} ms`);
            return checkReady();
        }
        if (msg.type === "error") {
            // A phrase that failed is not waited for.
            if (msg.id !== undefined && msg.gen === state.gen && state.pendingSpeech.delete(msg.id)) {
                log(`TTS: ${msg.message}`, "err");
                return maybeFinishReply();
            }
            return workerError("TTS", msg.message);
        }
        // A streamed phrase (Phonon) comes in several pieces, then audio-done.
        if (msg.type === "audio-done") {
            if (msg.gen === state.gen) state.pendingSpeech.delete(msg.id);
            return maybeFinishReply();
        }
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
            if (msg.gen === state.gen && !TTS[settings.ttsEngine].streams) state.pendingSpeech.delete(msg.id);
        }
    }

    function progress(kind, p) {
        if (p.status === "note") return log(p.message, "warn");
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
        state.pendingSpeech = new Set();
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
        $("workLog").replaceChildren();
        renderBoard(root, null);
        $("lastCall").hidden = true;
        resetCaptions();
        callStartedAt = Date.now();
        $("timings").innerHTML = EMPTY_TIMINGS;
        $("fall").replaceChildren();
        $("bigMs").hidden = true;
        $("bigNote").textContent = "Timings show after your first turn.";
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
            // On a phone, heavy models crash the tab (it reloads to a white page): use light ones there.
            const light = phoneEngines(settings, {
                STT, TTS, dictationAvailable,
                systemVoicesAvailable: () => "speechSynthesis" in globalThis,
            });
            if (light.swapped.length) {
                settings = { ...settings, sttModel: light.sttModel, ttsEngine: light.ttsEngine };
                log(`On a phone: lighter engines for this call (${light.swapped.join(", ")})`, "warn");
            }
            stage("settings", { sttModel: settings.sttModel, ttsEngine: settings.ttsEngine, swapped: light.swapped });
            // Models not used for 24 hours leave the cache; the ones this call uses stay.
            void cleanupModelCache(settings).catch(() => {});
            if (next.prefsError) log(next.prefsError, "warn");
            if (next.modelsError) log(next.modelsError, "warn");
            $("diagnostics").open = settings.showTimings;
            showEngines();

            let adapter = null;
            const voiceSpec = TTS[settings.ttsEngine];
            // The voice's own limits win over the Device setting: a CPU-only voice runs on WASM; a GPU-only one asks for
            // WebGPU whatever the setting says, and the call stops with a clear message where there is none.
            const ttsWanted = voiceSpec.cpuOnly ? "wasm" : voiceSpec.gpuOnly ? "webgpu" : settings.ttsDevice;
            const wantsGpu = settings.sttDevice === "webgpu" || ttsWanted === "webgpu";
            if (wantsGpu && navigator.gpu) {
                try { adapter = await navigator.gpu.requestAdapter(); } catch {}
            }
            if (state !== attempt) return;
            const device = (wanted) => wanted === "webgpu" && adapter ? "webgpu" : "wasm";
            devices = { stt: device(settings.sttDevice), tts: device(ttsWanted) };
            if (voiceSpec.gpuOnly && devices.tts !== "webgpu") {
                throw new Error(`${voiceSpec.short} needs WebGPU, and this browser or device has none. Pick another voice.`);
            }
            showEngines();
            if (wantsGpu && !adapter) log("WebGPU is not available here: using WASM", "warn");
            log(`Cross-origin isolated: ${crossOriginIsolated} (WASM threads ${crossOriginIsolated ? "on" : "off"})`);
            const info = adapter?.info;
            callInfo = {
                ...deviceInfo(),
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
                dictation = createDictationStt({
                    onLog: (m, error) => {
                        log(m, "dim");
                        if (error) stage("dictation recovered", { error });
                    },
                    // In Pi Pocket's own words. Fatal (the mic is blocked, no microphone): the call cannot hear, so it
                    // says so on screen, not only in the log.
                    onError: (m, fatal) => {
                        log(m, fatal ? "err" : "warn");
                        if (fatal) showCallError(m);
                    },
                });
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
            const loads = [
                ["vad", () => vadWorker.postMessage({ type: "load", device: device(settings.sttDevice) })],
                ["stt", () => sttWorker?.postMessage({ type: "load", model: sttSpec.model, dtype: sttSpec.dtype, device: devices.stt })],
                ["tts", () => ttsWorker.postMessage({ type: "load", device: devices.tts, light: isPhone() })],
            ];
            if (!isPhone()) {
                for (const [name, load] of loads) { stage(`load ${name}`); load(); }
            } else {
                // One model at a time: three loading at once is the peak that kills a phone's tab.
                for (const [name, load] of loads) {
                    if (ready[name]) continue;
                    stage(`load ${name}`);
                    load();
                    await until(() => ready[name] || state !== attempt);
                    if (state !== attempt) return;
                }
            }
        } catch (error) {
            if (state === attempt) failStart(error.message);
        }
    }

    /**
     * The stage a call start reached, sent to the server before the stage begins (keepalive, so it is sent even if
     * the tab dies in it): after a crash on a phone, the last stage there says what killed it.
     */
    function stage(name, extra = {}) {
        try {
            io.report?.({ kind: "stage", stage: name, ...deviceInfo(), userAgent: navigator.userAgent, ...extra }, { keepalive: true });
        } catch {}
    }

    /** Waits until `done()` is true, checking every 100 ms. */
    function until(done) {
        return new Promise((resolve) => {
            const check = () => (done() ? resolve() : setTimeout(check, 100));
            check();
        });
    }

    /** A problem during the call the person must see: the call goes on, but cannot hear them until they fix it. */
    function showCallError(message) {
        $("callError").textContent = message;
        $("callError").hidden = false;
    }

    function failStart(message) {
        stage("failed", { message });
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
        resetCaptions();
        showLastCall(root, callStartedAt);
        showPhase();
        showEngines();
        showTasks(null);
        if ($("lanes").children.length) $("boardHead").textContent = "At hang-up. Work continues in this session.";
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
        if (!$("bigMs").hidden) $("bigNote").textContent = "from your last word to Pi's voice.";
    };
    // Talk, Transcript, Work, Timings. A tab that shows scrolls its list to the end.
    tabs = createTabs(root, (name) => {
        const list = name === "transcript" ? $("chat") : name === "work" ? $("workLog") : null;
        if (list) list.scrollTop = list.scrollHeight;
        if (name === "talk") {
            capKey = "";
            showCaptions();
        }
    });
    root.addEventListener("click", (event) => {
        const go = event.target.closest("[data-go]");
        if (go) tabs.select(go.dataset.go, { focus: true });
        const open = event.target.closest("[data-open]");
        if (open) io.openSession?.(Number(open.dataset.open));
    });
    $("needsBanner").onclick = () => tabs.select("work", { focus: true });

    /** The server's task board of the call's session (GET tasks, and each "tasks" event). */
    function showTasks(board) {
        const valid = board && Array.isArray(board.sides) ? board : null;
        // Outside a call the board is not live: no banner and no badge; the Work tab keeps the last board's cards.
        const needs = state.phase !== "off" ? renderBoard(root, valid) : [];
        const count = $("workCount");
        count.hidden = !needs.length;
        count.innerHTML = needs.length ? `${needs.length}<span class="vcp-sr"> need you</span>` : "";
        $("needsBanner").hidden = !needs.length;
        $("needsText").innerHTML = needsText(needs);
    }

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
        /** The call's task board, from the server: the Work tab, its badge, and the Talk tab's banner. */
        tasks: showTasks,
        /** The panel shows again: scroll the transcript and the work log to their ends. */
        shown() {
            for (const list of [$("chat"), $("workLog")]) list.scrollTop = list.scrollHeight;
        },
    };
}
