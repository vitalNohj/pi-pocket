// PROTOTYPE: content of Pi Pocket's Voice calls sheet. The app supplies the dialog and the switches.
import {
    CUTS, DEVICES, FRAME_MS, HISTORY_LIMITS, NUDGES, RANGES, SAMPLE_TEXT, STT, TASK_PRESETS, TASK_SETTINGS, THINKING,
    TOKEN_LIMITS, TTS, VOICES, VOICE_KEY, resolveTalker, talkerLabel, taskPreset, voiceLabel,
} from "./prefs.js";
import { TTS_ENGINES } from "./tts-engines.js";
import { systemVoices } from "./system-tts.js";
import { createSamplePlayer } from "./sample.js";
import { cleanupModelCache, listCachedModels, removeCachedModel } from "./model-cache.js";
import { dictationAvailable } from "./dictation-stt.js";

const TABS = [
    ["parts", "Parts"], ["hosts", "Hosts"], ["models", "Models"], ["keys", "API keys"], ["timings", "Timings"],
];
const PAUSES = [[1500, "Answer fast"], [3000, "Balanced"], [5000, "Wait for me"]];
const ICONS = {
    back: "M15 6l-6 6 6 6",
    close: "M6 6l12 12M18 6L6 18",
    next: "M9 6l6 6-6 6",
    play: "M7 5v14l12-7z",
    info: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0zM12 11v5m0-8h.01",
};
const ms = (n) => `${n} ms`;
const decimal = (n) => n.toFixed(2);
const speed = (n) => `${decimal(n)}×`;
const modelSize = (n) => n >= 1e9 ? `${(n / 1e9).toFixed(2)} GB` : `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)} MB`;

export function createSettingsSheet(pocket, prefs) {
    const { html, useState, useEffect, useLayoutEffect, useRef, Switch } = pocket;
    const preview = createSamplePlayer();
    const icon = (name) => html`<svg aria-hidden="true" viewBox="0 0 24 24"><path d=${ICONS[name]} /></svg>`;
    const heading = (label) => html`<h3 class="vcp-label">${label}</h3>`;

    // Groups for the long model lists, in the order they show. A model trained for one language other than English
    // goes under "Other languages", whatever its family.
    const STT_GROUPS = ["Built in", "Parakeet and Canary", "Moonshine", "Whisper", "Large models, GPU",
        "No punctuation", "Other languages"];
    const ONE_LANGUAGE = /\b(Arabic|French|Korean|Japanese|Mandarin|Chinese|Norwegian|German|Persian|Sundanese|Kannada|Russian|Hindi|Polish)\b/;
    function sttGroup(id, stt) {
        if (stt.dictation) return "Built in";
        if (/^(Parakeet|Phonon-2|Canary|Nemotron)/.test(stt.label)) return "Parakeet and Canary";
        if (ONE_LANGUAGE.test(stt.label) || stt.language) return "Other languages";
        if (/no punctuation/.test(stt.label)) return "No punctuation";
        if (/^Moonshine/.test(stt.label)) return "Moonshine";
        if (/Whisper/.test(stt.label)) return "Whisper";
        return "Large models, GPU";
    }
    function ttsGroup(id, tts) {
        if (tts.system) return "Built in";
        if (/GB/.test(tts.size) || /WebGPU only/.test(tts.label)) return "Large models, best on a GPU";
        return "Small and fast";
    }
    /** A titled group. On a wide sheet, groups sit in two columns; anything else spans both. */
    const section = (label, ...content) => html`<section class="vcp-section">${heading(label)}${content}</section>`;
    const hint = (text) => html`<div class="vcp-hint">${text}</div>`;
    const badge = (label, tone = "") => html`<span class=${`vcp-badge ${tone}`}>${label}</span>`;
    const card = (...rows) => html`<div class="vcp-card">${rows}</div>`;
    const stack = (...fields) => html`<div class="vcp-stack">${fields}</div>`;
    const grid = (...fields) => html`<div class="vcp-grid">${fields}</div>`;
    const field = (label, control) => html`<label class="vcp-field"><span>${label}</span>${control}</label>`;
    const rowText = (title, sub) => html`<div class="vcp-row-text">
        <div class="vcp-title">${title}</div>
        ${sub && html`<div class="vcp-sub">${sub}</div>`}
    </div>`;
    const row = (title, sub, control, dot) => html`<div class="vcp-row">
        ${dot && html`<span class=${`vcp-dot ${dot}`} aria-hidden="true"></span>`}
        ${rowText(title, sub)}${control}
    </div>`;
    const cell = (kind, engine, host) => html`<div class="vcp-cell">
        <div class="vcp-sub">${kind}</div>
        <div>${engine}</div>
        <div class="vcp-cell-host vcp-sub"><span class="vcp-dot" aria-hidden="true"></span>${host}</div>
    </div>`;
    const note = (text) => html`<p class="vcp-note">${icon("info")}${text}</p>`;
    const switchFor = (label, on, onChange, disabled = false) => html`
        <span class="vcp-switch-target">
            <${Switch} on=${on} label=${label} onChange=${onChange} disabled=${disabled} />
        </span>`;
    // A choice is [id, name] or [id, name, group]; choices with a group show under it, in the order the groups come.
    const option = ([id, name]) => html`<option key=${id} value=${id}>${name}</option>`;
    const options = (choices) => {
        if (!choices.some((choice) => choice[2])) return choices.map(option);
        const groups = new Map();
        for (const choice of choices) {
            const group = choice[2] ?? "";
            if (!groups.has(group)) groups.set(group, []);
            groups.get(group).push(choice);
        }
        return [...groups].map(([group, list]) => group
            ? html`<optgroup key=${group} label=${group}>${list.map(option)}</optgroup>`
            : list.map(option));
    };
    const pick = (label, value, choices, change, disabled = false) => html`
        <select class="vcp-pick" aria-label=${label} value=${value} disabled=${disabled}
            title=${choices.find(([id]) => String(id) === String(value))?.[1]}
            onChange=${(event) => change?.(event.currentTarget.value)}>
            ${options(choices)}
        </select>`;
    const range = (label, value, [min, max, step], change, show, disabled = false) => html`
        <div class="vcp-range">
            <input type="range" min=${min} max=${max} step=${step} value=${value} aria-label=${label}
                aria-valuetext=${show(value)} data-no-swipe disabled=${disabled}
                onInput=${(event) => change?.(Number(event.currentTarget.value))} />
            <output aria-hidden="true">${show(value)}</output>
        </div>`;
    const segments = (label, name, choices, value, change) => html`
        <div class=${`vcp-segments ${name}`} role="radiogroup" aria-label=${label}>
            ${choices.map(([id, text, disabled = false]) => html`<label key=${id}>
                <input type="radio" name=${name} value=${id} checked=${id === value} disabled=${disabled}
                    onChange=${() => change?.(id)} />
                <span>${text}</span>
            </label>`)}
        </div>`;
    const unavailableButton = (label) => html`<button type="button" class="button" disabled>${label}</button>`;

    // The machines speech can run on: this browser, the Pi Pocket server, and each runner linked to it.
    const OS = { windows: "Windows", macos: "macOS", linux: "Linux" };
    const GPU_PATH = { windows: "DirectML", macos: "CoreML", linux: "CUDA" };
    const runnerSub = (runner) => [
        "Runner", OS[runner.os] ?? runner.os, GPU_PATH[runner.os],
        runner.online ? (runner.away ? "away" : "online") : "offline",
    ].filter(Boolean).join(" · ");
    const runnerDot = (runner) => (runner.online && !runner.away ? "" : "off");
    let runnerList = [];
    let runnersLoaded = null;
    function loadRunners(update) {
        runnersLoaded ??= fetch("/api/runners", { credentials: "same-origin" })
            .then((res) => (res.ok ? res.json() : []))
            .then((list) => (runnerList = Array.isArray(list) ? list : []))
            .catch(() => (runnerList = []));
        runnersLoaded.then(() => update?.(runnerList));
    }
    /** A list of radio rows, one per place speech can run; only the browser works until the speech host exists. */
    const where = (runners) => html`<div class="vcp-where-list" role="radiogroup" aria-label="Where speech runs">
        ${[
            { id: "auto", title: "Auto", sub: "The best one online, then this browser", disabled: true },
            { id: "browser", title: "This browser", sub: "On this device: works everywhere, slower on a phone" },
            { id: "server", title: "Pi Pocket server", sub: "opti-nohj · no GPU", disabled: true, dot: "off" },
            ...runners.map((r) => ({ id: `runner:${r.id}`, title: r.name, sub: runnerSub(r), disabled: true, dot: runnerDot(r) })),
            { id: "cloud", title: "Cloud", sub: "Needs an API key", disabled: true, dot: "off" },
        ].map((o) => html`<label key=${o.id} class=${`vcp-where-row${o.disabled ? " disabled" : ""}`}>
            <input type="radio" name="vcp-where" value=${o.id} checked=${o.id === "browser"} disabled=${o.disabled} />
            ${o.dot !== undefined && html`<span class=${`vcp-dot ${o.dot}`} aria-hidden="true"></span>`}
            ${rowText(o.title, o.sub)}
        </label>`)}
    </div>`;

    function hosts(runners) {
        const hostSwitch = (host, on = false) => switchFor(`${host} serves calls`, on, undefined, true);
        return [
            note("Coming with the speech host."),
            html`<p>The machines that can run speech for calls. ${badge("Owner", "owner")}</p>`,
            section("Hosts", card(
                row("This browser", "Local speech engines", badge("Always"), ""),
                row("Pi Pocket server", "opti-nohj · no GPU · 6 cores", hostSwitch("Pi Pocket server"), "off"),
                ...runners.map((r) => row(r.name, runnerSub(r), hostSwitch(r.name), runnerDot(r))),
            )),
            section("Default host for Auto", card(stack(
                pick("Default host", "browser", [
                    ["browser", "This browser only"],
                    ...runners.map((r) => [`runner:${r.id}`, `${r.name}, then this browser`]),
                ], undefined, true),
                field("Calls at the same time on one host", range("Calls at the same time", 4, [1, 8, 1], undefined, String, true)),
            ))),
        ];
    }

    function keys() {
        return [
            note("Coming with the speech host."),
            html`<p>Cloud voices and speech to text. Keys stay on the server. ${badge("Owner", "owner")}</p>`,
            section("Services", card(
                ...[
                    ["Cartesia", "Voice · fast first audio"], ["ElevenLabs", "Voice"],
                    ["Deepgram", "Speech to text, with turn end"], ["OpenAI", "Voice, speech to text"],
                    ["Google Cloud", "Voice (Chirp 3 HD), speech to text"],
                ].map(([title, sub]) => row(title, sub, unavailableButton("Add key"))),
            )),
            section("When a local engine fails", card(
                row("Ask before a call uses the cloud", "When the next engine in the list is in the cloud",
                    switchFor("Ask before using the cloud", true, undefined, true)),
            )),
        ];
    }

    return function Settings({ close }) {
        const [data, setData] = useState(prefs.get);
        const [advanced, setAdvanced] = useState(false);
        const [tab, setTab] = useState("parts");
        const [sampleView, setSampleView] = useState({ status: "idle", message: "" });
        const [cached, setCached] = useState(null);
        const [storageError, setStorageError] = useState("");
        const [removing, setRemoving] = useState(null);
        const cleanup = useRef(null);
        const [runners, setRunners] = useState(runnerList);
        useEffect(() => loadRunners(setRunners), []);
        const [sysVoices, setSysVoices] = useState([]);
        useEffect(() => { systemVoices().then((list) => setSysVoices(list.map((v) => [v.name, `${v.name} · ${v.lang}${v.localService ? "" : " · online"}`]))); }, []);
        const body = useRef(null);
        const back = useRef(null);
        const next = useRef(null);
        const mainScroll = useRef(null);
        const { settings: s, models: talkers, sample, prefsError, modelsError } = data;
        const set = (key, value) => prefs.set({ [key]: value });
        const talker = resolveTalker(s.talkerModel, talkers);

        useEffect(() => {
            const unsubscribe = prefs.subscribe(setData);
            setData(prefs.get());
            cleanup.current = prefs.refresh().then(() => cleanupModelCache(prefs.get().settings)).catch((error) => {
                console.warn("Cannot clean the voice model cache:", error);
            });
            prefs.loadModels();
            return () => {
                unsubscribe();
                preview.stop();
                prefs.flush();
            };
        }, []);

        useEffect(() => {
            if (sample) preview.dispose();
        }, [sample]);

        useEffect(() => {
            if (!advanced || tab !== "models") return;
            let showing = true;
            setCached(null);
            setStorageError("");
            Promise.resolve(cleanup.current).then(listCachedModels).then((result) => {
                if (showing) setCached(result);
            }, (error) => {
                if (showing) setStorageError(`Cannot read cached models: ${error.message}`);
            });
            return () => { showing = false; };
        }, [advanced, tab]);

        useLayoutEffect(() => {
            if (advanced) {
                back.current?.focus({ preventScroll: true });
            } else if (mainScroll.current !== null) {
                body.current.scrollTop = mainScroll.current;
                next.current?.focus({ preventScroll: true });
            }
        }, [advanced]);

        useLayoutEffect(() => {
            if (advanced) body.current.scrollTop = 0;
        }, [advanced, tab]);

        useEffect(() => {
            if (!advanced) return;
            function escape(event) {
                const sheet = body.current?.closest('[role="dialog"]');
                if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
                    !sheet?.contains(document.activeElement)) return;
                event.stopPropagation();
                event.preventDefault();
                setAdvanced(false);
            }
            window.addEventListener("keydown", escape, true);
            return () => window.removeEventListener("keydown", escape, true);
        }, [advanced]);

        const select = (key, label, choices) => pick(label, s[key], choices,
            (value) => set(key, typeof s[key] === "number" ? Number(value) : value));
        const toggle = (key, label) => switchFor(label, s[key], () => set(key, !s[key]));
        const slide = (key, label, show, units = 1) => range(
            label, s[key] * units, RANGES[key].map((n) => n * units), (value) => set(key, value / units), show,
        );
        // The voice choice follows the engine: each engine keeps its own voice.
        const voiceChoices = {
            kokoro: VOICES.map((id) => [id, voiceLabel(id)]),
            system: [["", "The default voice"], ...sysVoices],
        }[s.ttsEngine] ?? TTS_ENGINES[s.ttsEngine].voices;
        const voice = select(VOICE_KEY[s.ttsEngine], "Voice", voiceChoices);
        const TTS_GROUPS = ["Built in", "Small and fast", "Large models, best on a GPU"];
        const engine = select("ttsEngine", "Voice engine",
            Object.entries(TTS).map(([id, t]) => [id, `${t.label} · ${t.size}`, ttsGroup(id, t)])
                .sort((a, b) => TTS_GROUPS.indexOf(a[2]) - TTS_GROUPS.indexOf(b[2])));
        const sttChoices = Object.entries(STT)
            .filter(([id, stt]) => !stt.dictation || dictationAvailable() || s.sttModel === id)
            .map(([id, stt]) => [id, `${stt.label} · ${stt.size}`, sttGroup(id, stt)])
            .sort((a, b) => STT_GROUPS.indexOf(a[2]) - STT_GROUPS.indexOf(b[2]));
        const sttPick = select("sttModel", "Speech to text", sttChoices);
        const onPage = (part) => part === "stt" ? !STT[s.sttModel].dictation : !TTS[s.ttsEngine].system;
        const model = pick("Talker model", talker, (talkers.length ? talkers : [talker]).map((id) => [id, talkerLabel(id)]),
            (id) => set("talkerModel", id), !talkers.length);
        const pauseNote = s.smartTurn
            ? `Smart Turn decides if you are done. If it is not sure, Pi waits up to ${s.fallbackMs / 1000} s.`
            : `Smart Turn is off. Pi waits for ${ms(s.silenceMs)} of quiet.`;
        const modelError = modelsError && html`<p class="vcp-inline-error" role="status">${modelsError}</p>`;

        function sampleRow() {
            const { status, message } = sampleView;
            const busy = !sample && (status === "loading" || status === "playing");
            const label = !busy ? "Play sample" : status === "playing" ? "Playing" : `Loading…${message ? ` ${message}` : ""}`;
            return [
                row("Hear a sample", `“${SAMPLE_TEXT}”`, html`
                    <button type="button" class="button" disabled=${busy} onClick=${() => {
                        if (sample) sample();
                        else void preview.play(s, (status, message) => setSampleView({ status, message }));
                    }}>${!busy && icon("play")}<span aria-live="polite">${label}</span></button>`),
                !sample && status === "error" && html`<p class="vcp-inline-error" role="status">${message}</p>`,
            ];
        }

        async function removeModel(id) {
            setRemoving(id);
            setStorageError("");
            try {
                await removeCachedModel(id);
                setCached(await listCachedModels());
            } catch (error) {
                setStorageError(`Cannot remove the model: ${error.message}`);
            } finally {
                setRemoving(null);
            }
        }

        function models() {
            return [
                html`<p>Models download when you first use them. This browser removes models you have not used for 24 hours, except the selected models.</p>`,
                cached?.limited && note("Some browser storage is unavailable. A model may need to download again."),
                storageError && html`<p class="vcp-inline-error" role="status">${storageError}</p>`,
                section("This browser", card(
                    !cached && !storageError && hint("Checking cached models…"),
                    cached && !cached.items.length && hint("There are no cached models."),
                    ...(cached?.items ?? []).map(({ id, label, bytes }) => row(label, modelSize(bytes), html`
                        <button type="button" class="button" aria-label=${`Remove ${label}`} disabled=${removing !== null}
                            onClick=${() => void removeModel(id)}>${removing === id ? "Removing…" : "Remove"}</button>`)),
                )),
            ];
        }

        /** Task handling: how a call shares out its work. Each choice with its note; presets set them all at once. */
        function taskHandling() {
            const T = TASK_SETTINGS;
            const preset = taskPreset(s);
            const choice = (key, toValue = (v) => v) => {
                const { label, choices, notes } = T[key];
                return stack(
                    field(label, pick(label, String(s[key]), Object.entries(choices), (v) => set(key, toValue(v)))),
                    hint(notes[String(s[key])]),
                );
            };
            const flag = (key) => row(T[key].label, T[key].note, toggle(key, T[key].label));
            const noSide = s.sideCap === 0;
            return section("Task handling", card(
                stack(
                    html`<div class="vcp-title">Preset</div>`,
                    segments("Preset", "vcp-task-preset", Object.entries(TASK_PRESETS).map(([id, p]) => [id, p.label]), preset,
                        (id) => prefs.set({ ...TASK_PRESETS[id].values })),
                    hint(preset ? TASK_PRESETS[preset].note : "Custom: your own mix. A preset sets every choice below."),
                ),
                choice("routing"),
                flag("together"),
                stack(
                    field(T.sideCap.label, pick(T.sideCap.label, String(s.sideCap), Object.entries(T.sideCap.choices), (v) => set("sideCap", Number(v)))),
                    hint(T.sideCap.note),
                ),
                !noSide && choice("queue", (v) => v === "true"),
                !noSide && flag("split"),
                !noSide && flag("mergeCheck"),
                !noSide && choice("sideUpdates"),
                !noSide && choice("sideStart"),
                !noSide && (s.sideStart === "fresh" || s.sideStart === "handoff") && field("Model of a new side session",
                    pick("Model of a new side session", s.sideModel, [["", "The main session's model"], ...talkers.map((id) => [id, talkerLabel(id)])],
                        (id) => set("sideModel", id))),
                hint("A call reads these when it starts. Ending the call resets its side tasks, queue, and work items; the side sessions stay in your list with their branches."),
            ));
        }

        function main() {
            return [
                html`<p class="vcp-intro">Talk with Pi in a session: your words go to the session, and a fast model
                    speaks for it. A new call uses these settings.</p>`,
                card(
                    row("Your next call", "What each part will use on this device", badge("This browser")),
                    html`<div class="vcp-engines">
                        ${cell("Listening", s.smartTurn ? "Silero + Smart Turn" : "Silero + silence timer", "This browser")}
                        ${cell("Speech to text", STT[s.sttModel].short, onPage("stt") ? `This browser · ${DEVICES[s.sttDevice]}` : "The browser's dictation")}
                        ${cell("Voice", `${TTS[s.ttsEngine].short}`, onPage("tts") ? `This browser · ${DEVICES[s.ttsDevice]}` : "The browser's voices")}
                        ${cell("Talker", talkerLabel(talker), "Server · codex-lb")}
                    </div>`,
                ),
                section("Listening", card(
                    stack(
                        field("Speech to text", sttPick),
                        hint(STT[s.sttModel].dictation
                            ? "Pi Pocket's dictation: Google in Chrome, this computer's own model in the desktop app."
                            : "Runs in this browser. Moonshine is fastest. Parakeet and the larger Whisper models are more accurate and need a GPU."),
                    ),
                    stack(html`<div class="vcp-title">When you pause</div>`,
                        segments("When you pause", "vcp-pause", PAUSES, s.fallbackMs, (n) => set("fallbackMs", n)),
                        hint(pauseNote)),
                    row("Talking over Pi stops it", "Pi keeps only the words you heard",
                        toggle("bargeIn", "Talking over Pi stops it")),
                )),
                section("Voice", card(
                    stack(field("Engine", engine), field("Voice", voice)),
                    stack(html`<div class="vcp-title">Speed</div>`, slide("speed", "Speed", speed)),
                    sampleRow(),
                )),
                section("Talker", card(
                    stack(
                        field("Model", model),
                        modelError,
                        field("Thinking", select("talkerThinking", "Talker thinking", Object.entries(THINKING))),
                        hint("The fast model that speaks for the session. Off is fastest; the session keeps its own model and does the hard work."),
                    ),
                    stack(
                        field("Check in when it is quiet", select("nudge", "Check in when it is quiet", Object.entries(NUDGES))),
                        hint("A short fixed line, no model: “I'm here whenever you're ready.”"),
                    ),
                )),
                taskHandling(),
                section("Where speech runs", card(
                    where(runners),
                    html`<div class="vcp-hint vcp-where-hint">Only this browser works now. The server and runners need the speech host: coming.</div>`,
                    row("Use this computer's engines", html`Before any other host.
                        ${badge("Desktop app, later", "later")}`,
                        switchFor("Use this computer's engines", false, undefined, true)),
                )),
                html`<div class="vcp-card vcp-advanced-row">
                    <button type="button" class="vcp-row" ref=${next} onClick=${() => {
                        mainScroll.current = body.current.scrollTop;
                        setAdvanced(true);
                    }}>
                        ${rowText("Advanced", "Engines, models, and options for each part · hosts · API keys · timings")}
                        ${icon("next")}
                    </button>
                </div>`,
            ];
        }

        function parts() {
            return [
                note("Listening, speech to text, and voice run in this browser. The talker runs on the server."),
                section("Voice detection", card(stack(
                    field("Speech threshold", slide("threshold", "Speech threshold", decimal)),
                    grid(
                        field("Speech starts after", slide("startFrames", "Speech starts after", ms, FRAME_MS)),
                        field("Speech stops after", slide("stopFrames", "Speech stops after", ms, FRAME_MS)),
                    ),
                ))),
                section("Turn end", card(
                    row("Smart Turn", "Use Smart Turn to decide when you are done", toggle("smartTurn", "Smart Turn")),
                    stack(
                        field("Done when sure above", slide("turnProbability", "Done when sure above", decimal)),
                        grid(
                            field("If not sure, end anyway after", slide("fallbackMs", "If not sure, end anyway after", ms)),
                            field("Silence timer (without Smart Turn)", slide("silenceMs", "Silence timer", ms)),
                        ),
                    ),
                )),
                section("Speech to text", card(
                    stack(grid(
                        field("Model", sttPick),
                        field("Device", select("sttDevice", "Speech to text device", Object.entries(DEVICES))),
                    )),
                    row("Start early", "When you pause, transcribe and start the reply before the turn ends", toggle("startEarly", "Start early")),
                )),
                section("Voice (text to speech)", card(stack(
                    field("Engine", engine),
                    grid(field("Device", select("ttsDevice", "Voice device", Object.entries(DEVICES))), field("Voice", voice)),
                    field("Speed", slide("speed", "Speed", speed)),
                    field("First phrase cut", select("firstCut", "First phrase cut", Object.entries(CUTS))),
                ), sampleRow())),
                section("Talker", card(stack(
                    field("Model", model), modelError,
                    field("Thinking", select("talkerThinking", "Talker thinking", Object.entries(THINKING))),
                    grid(
                        field("Longest answer", select("maxTokens", "Longest answer", TOKEN_LIMITS.map((n) => [n, `${n} tokens`]))),
                        field("Turns of history it reads", select("historyTurns", "Turns of history it reads", HISTORY_LIMITS.map((n) => [n, `Last ${n}`]))),
                    ),
                ))),
            ];
        }

        function timings() {
            return [
                html`<p>See the time from when you stop talking to when you hear Pi.</p>`,
                section("Timings", card(
                    row("Save turn timings", "Times and engine names only, never audio or words",
                        toggle("saveTimings", "Save turn timings")),
                    row("Show timings in the call", "Open Diagnostics by default", toggle("showTimings", "Show timings in the call")),
                )),
            ];
        }

        function tabKey(event) {
            const index = TABS.findIndex(([id]) => id === tab);
            const target = { ArrowRight: (index + 1) % TABS.length, ArrowLeft: (index + TABS.length - 1) % TABS.length,
                Home: 0, End: TABS.length - 1 }[event.key];
            if (target === undefined) return;
            event.preventDefault();
            setTab(TABS[target][0]);
            event.currentTarget.querySelectorAll('[role="tab"]')[target].focus();
        }

        return html`<div class="vcp-settings" data-view=${advanced ? "advanced" : "main"}>
            <header class="vcp-sheet-head">
                <button type="button" class="vcp-icon" aria-label=${advanced ? "Back to Voice calls" : "Back"}
                    ref=${back} onClick=${advanced ? () => setAdvanced(false) : close}>${icon("back")}</button>
                <h2>${advanced ? "Advanced" : "Voice calls"}</h2>
                <button type="button" class="vcp-icon" aria-label="Close" onClick=${close}>${icon("close")}</button>
            </header>
            ${advanced && html`<div class="vcp-tabs" role="tablist" aria-label="Advanced sections" onKeyDown=${tabKey}>
                ${TABS.map(([id, label]) => html`<button type="button" role="tab" id=${`vcp-tab-${id}`} key=${id}
                    aria-selected=${id === tab ? "true" : "false"} aria-controls="vcp-tab-content"
                    tabIndex=${id === tab ? 0 : -1} onClick=${() => setTab(id)}>${label}</button>`)}
            </div>`}
            <div class="vcp-sheet-body" id=${advanced ? "vcp-tab-content" : undefined} ref=${body}
                role=${advanced ? "tabpanel" : undefined} aria-labelledby=${advanced ? `vcp-tab-${tab}` : undefined}>
                ${prefsError && html`<p class="vcp-inline-error" role="status">${prefsError}</p>`}
                ${advanced ? ({ parts, hosts: () => hosts(runners), models, keys, timings })[tab]() : main()}
            </div>
            ${advanced && html`<footer class="vcp-sheet-foot">
                <span>Changes apply to your next call</span>
                <button type="button" class="button vcp-quiet" onClick=${prefs.reset}>Reset to defaults</button>
            </footer>`}
        </div>`;
    };
}
