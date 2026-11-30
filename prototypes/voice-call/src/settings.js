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

// The index of the one page: the parts of a call, then Setup.
const PARTS = [
    ["listening", "Listening", "mic"], ["voice", "Voice", "speaker"], ["talker", "Talker", "chat"],
    ["tasks", "Task handling", "tasks"], ["where", "Where speech runs", "host"],
];
const SETUP = [["hosts", "Hosts", "host"], ["models", "Models", "box"], ["keys", "API keys", "key"], ["timings", "Timings", "clock"]];
const PAUSES = [[1500, "Answer fast"], [3000, "Balanced"], [5000, "Wait for me"]];
const ICONS = {
    back: "M15 6l-6 6 6 6",
    close: "M6 6l12 12M18 6L6 18",
    next: "M9 6l6 6-6 6",
    down: "M6 9l6 6 6-6",
    play: "M7 5v14l12-7z",
    stop: "M7 7h10v10H7z",
    check: "M5 12.5l4.5 4.5L19 7.5",
    info: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0zM12 11v5m0-8h.01",
    search: "M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM20 20l-4.8-4.8",
    mic: "M12 4a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V7a3 3 0 0 0-3-3zM6 11a6 6 0 0 0 12 0M12 17v3",
    speaker: "M5 10v4h3l4 4V6L8 10zM16 9a4 4 0 0 1 0 6M18.5 6.5a7.5 7.5 0 0 1 0 11",
    chat: "M5 5h14v10H9l-4 4z",
    tasks: "M5 6h3M5 12h3M5 18h3M11 6h8M11 12h8M11 18h8",
    host: "M4 5h16v10H4zM9 19h6M12 15v4",
    box: "M4 8l8-4 8 4v8l-8 4-8-4zM4 8l8 4 8-4M12 12v8",
    key: "M14 10a4 4 0 1 0-1 2.6L20 20M17 17l2-2",
    clock: "M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16zM12 8v4l3 2",
    wrench: "M14.5 6.5a4 4 0 0 0 5 5L13 18a2.1 2.1 0 0 1-3-3l6.5-6.5zM4 20l5-5",
};
/** Time to first audio on Monolith's GPU, as a short text. */
const firstAudio = (n) => n < 1000 ? `${n} ms` : n < 10000 ? `${(n / 1000).toFixed(1)} s` : `${Math.round(n / 1000)} s`;
const ms = (n) => `${n} ms`;
const decimal = (n) => n.toFixed(2);
const speed = (n) => `${decimal(n)}×`;
const modelSize = (n) => n >= 1e9 ? `${(n / 1e9).toFixed(2)} GB` : `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)} MB`;

export function createSettingsSheet(pocket, prefs) {
    const { html, useState, useEffect, useLayoutEffect, useRef, Switch } = pocket;
    const preview = createSamplePlayer();
    const icon = (name) => html`<svg aria-hidden="true" viewBox="0 0 24 24"><path d=${ICONS[name]} /></svg>`;
    // Inside a Setup section (h4), a group title is an h5.
    const heading = (label) => html`<h5 class="vcp-label">${label}</h5>`;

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
    const TTS_GROUPS = ["Built in", "Small and fast", "Large models, best on a GPU"];

    // The facts the model pickers show, from each entry's label: its name, languages, "GPU only" or "CPU only", and the rest.
    const LANGUAGE = /English|languages|multilingual|Arabic|French|Korean|Japanese|Mandarin|Chinese|Norwegian|German|Persian|Sundanese|Kannada|Russian|Hindi|Polish|Spanish/;
    function facts(entry) {
        let name = entry.label;
        let extras = [];
        const inside = name.match(/^(.*?)\s*\((.*)\)\s*$/);
        if (inside) [name, extras] = [inside[1], inside[2].split(/,\s*/)];
        if (name.includes(" · ")) {
            const [first, ...rest] = name.split(" · ");
            name = first;
            extras.push(...rest);
        }
        const runs = entry.gpuOnly || /\bGPU only\b/.test(entry.label) ? "GPU only"
            : entry.cpuOnly || /\bCPU only\b/.test(entry.label) ? "CPU only" : "";
        const languages = [];
        const other = [];
        for (const extra of extras) {
            if (/^(Web)?GPU only$|^CPU only$/.test(extra)) continue;
            (LANGUAGE.test(extra) ? languages : other).push(extra);
        }
        if (!languages.length) {
            const named = name.match(ONE_LANGUAGE);
            if (named) languages.push(named[1]);
            else if (/\.en\b|English/.test(name)) languages.push("English");
        }
        return { name, runs, languages: languages.join(", "), other };
    }
    const modelItems = (models, group, groups) => Object.entries(models).map(([id, entry]) => {
        const item = { id, entry, group: group(id, entry), facts: facts(entry) };
        item.search = `${entry.label} ${entry.short} ${entry.size} ${item.group} ${item.facts.languages} ${item.facts.runs}`.toLowerCase();
        return item;
    }).sort((a, b) => groups.indexOf(a.group) - groups.indexOf(b.group));
    const STT_ITEMS = modelItems(STT, sttGroup, STT_GROUPS);
    const TTS_ITEMS = modelItems(TTS, ttsGroup, TTS_GROUPS);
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
        const [sampleView, setSampleView] = useState({ key: "", status: "idle", message: "" });
        const [cached, setCached] = useState(null);
        const [storageError, setStorageError] = useState("");
        const [removing, setRemoving] = useState(null);
        // The parts whose "More for" settings show, the notes ("i") that show, the section in view, and the open picker.
        const [more, setMore] = useState(() => new Set());
        const [tips, setTips] = useState(() => new Set());
        const [active, setActive] = useState(PARTS[0][0]);
        const [picker, setPicker] = useState(null);
        const [query, setQuery] = useState("");
        const cleanup = useRef(null);
        const [runners, setRunners] = useState(runnerList);
        useEffect(() => loadRunners(setRunners), []);
        const [sysVoices, setSysVoices] = useState([]);
        useEffect(() => { systemVoices().then((list) => setSysVoices(list.map((v) => [v.name, `${v.name} · ${v.lang}${v.localService ? "" : " · online"}`]))); }, []);
        const root = useRef(null);
        const body = useRef(null);
        const index = useRef(null);
        const search = useRef(null);
        const openers = useRef({});
        const lastPicker = useRef(null);
        const jumping = useRef(false); // false, or the scroll position a tap in the index goes to
        const scrollEnd = useRef(0);
        const live = useRef({});
        live.current = { picker, tips };
        const { settings: s, models: talkers, sample, prefsError, modelsError } = data;
        const set = (key, value) => prefs.set({ [key]: value });
        const talker = resolveTalker(s.talkerModel, talkers);

        useEffect(() => {
            const unsubscribe = prefs.subscribe(setData);
            setData(prefs.get());
            let showing = true;
            cleanup.current = prefs.refresh().then(() => cleanupModelCache(prefs.get().settings)).catch((error) => {
                console.warn("Cannot clean the voice model cache:", error);
            });
            // Setup > Models lists this browser's cached models, after the cleanup.
            Promise.resolve(cleanup.current).then(listCachedModels).then((result) => {
                if (showing) setCached(result);
            }, (error) => {
                if (showing) setStorageError(`Cannot read cached models: ${error.message}`);
            });
            prefs.loadModels();
            return () => {
                showing = false;
                clearTimeout(scrollEnd.current);
                unsubscribe();
                preview.stop();
                prefs.flush();
            };
        }, []);

        useEffect(() => {
            if (sample) preview.dispose();
        }, [sample]);

        // Escape closes the picker, else the open notes, before the app's sheet sees it.
        useEffect(() => {
            function escape(event) {
                const sheet = root.current?.closest('[role="dialog"]') ?? root.current;
                if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
                    !sheet?.contains(document.activeElement)) return;
                if (live.current.picker) setPicker(null);
                else if (live.current.tips.size) setTips(new Set());
                else return;
                event.stopPropagation();
                event.preventDefault();
            }
            window.addEventListener("keydown", escape, true);
            return () => window.removeEventListener("keydown", escape, true);
        }, []);

        // The picker takes the focus to its search; when it closes, the focus goes back to the button that opened it.
        useLayoutEffect(() => {
            if (picker) search.current?.focus({ preventScroll: true });
            else if (lastPicker.current) openers.current[lastPicker.current]?.focus({ preventScroll: true });
            lastPicker.current = picker;
        }, [picker]);

        // On a phone, the index scrolls sideways: keep the marked section in view.
        useEffect(() => {
            const nav = index.current;
            const link = nav?.querySelector('[aria-current="location"]');
            if (!link || nav.scrollWidth <= nav.clientWidth) return;
            const left = link.offsetLeft - (nav.clientWidth - link.offsetWidth) / 2;
            nav.scrollTo({ left, behavior: reduceMotion() ? "auto" : "smooth" });
        }, [active]);

        const ORDER = [...PARTS, ...SETUP].map(([id]) => id);
        const reduceMotion = () => globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
        /** Mark the last section whose top has passed the top of the page; at the end of the page, the last one. */
        function spy() {
            const box = body.current;
            if (!box) return;
            // While a tap in the index scrolls, keep the tapped section marked, also where the page cannot scroll that far.
            if (jumping.current !== false) {
                if (Math.abs(box.scrollTop - jumping.current) > 1) return;
                jumping.current = false;
                return;
            }
            let current = ORDER[0];
            if (box.scrollTop + box.clientHeight >= box.scrollHeight - 2) current = ORDER.at(-1);
            else {
                const line = box.getBoundingClientRect().top + 96;
                for (const id of ORDER) {
                    const section = box.querySelector(`#vcp-p-${id}`);
                    if (section && section.getBoundingClientRect().top <= line) current = id;
                }
            }
            setActive(current);
        }
        /** A tap in the index scrolls to the section and moves the focus to its heading. */
        function jump(event, id) {
            event.preventDefault();
            const box = body.current;
            const section = box?.querySelector(`#vcp-p-${id}`);
            if (!section) return;
            const top = Math.max(0, Math.min(section.offsetTop - 16, box.scrollHeight - box.clientHeight));
            setActive(id);
            clearTimeout(scrollEnd.current);
            if (Math.abs(box.scrollTop - top) > 1) {
                jumping.current = top;
                // A smooth scroll can stop short (a user's touch): then the next scroll marks the section in view.
                scrollEnd.current = setTimeout(() => { jumping.current = false; }, 1000);
            }
            box.scrollTo({ top, behavior: reduceMotion() ? "auto" : "smooth" });
            section.querySelector(":is(h3, h4)")?.focus({ preventScroll: true });
        }

        const flip = (setter, id) => setter((list) => {
            const next = new Set(list);
            if (!next.delete(id)) next.add(id);
            return next;
        });
        /** A toggletip: the "i" button next to a label shows its note below. */
        const tipButton = (id, label) => html`<button type="button" class="vcp-tip" aria-label=${`About ${label}`}
            aria-expanded=${tips.has(id) ? "true" : "false"} aria-controls=${`vcp-tip-${id}`}
            onClick=${() => flip(setTips, id)}>${icon("info")}</button>`;
        const tipNote = (id, text) => html`<p class="vcp-hint vcp-tip-note" id=${`vcp-tip-${id}`} role="status">
            ${tips.has(id) ? text : ""}</p>`;
        const labelTip = (id, label) => html`<div class="vcp-tip-row">
            <span class="vcp-field-label">${label}</span>${tipButton(id, label)}
        </div>`;
        /** A field whose note is behind "i". The control has its own aria-label. */
        const tipField = (id, label, control, text) => html`<div class="vcp-field">
            ${labelTip(id, label)}${control}${tipNote(id, text)}
        </div>`;
        const tipRow = (id, title, sub, control, text) => html`<div class="vcp-row">
            <div class="vcp-row-text">
                <div class="vcp-title">${title}</div>
                ${sub && html`<div class="vcp-sub">${sub}</div>`}
                ${tipNote(id, text)}
            </div>
            ${tipButton(id, title)}${control}
        </div>`;
        /** The advanced settings of a part, folded in place under it. */
        const fold = (id, label, sub, content) => html`
            <button type="button" class="vcp-more" aria-expanded=${more.has(id) ? "true" : "false"}
                aria-controls=${`vcp-more-${id}`} onClick=${() => flip(setMore, id)}>
                ${icon("down")}<span class="vcp-more-label">${label}</span><span class="vcp-more-sub">${sub}</span>
            </button>
            <div class="vcp-more-body" id=${`vcp-more-${id}`} hidden=${!more.has(id)}>${more.has(id) && content}</div>`;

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
        const sttItems = STT_ITEMS.filter(({ id, entry }) => !entry.dictation || dictationAvailable() || s.sttModel === id);
        const onPage = (part) => part === "stt" ? !STT[s.sttModel].dictation : !TTS[s.ttsEngine].system;
        const model = pick("Talker model", talker, (talkers.length ? talkers : [talker]).map((id) => [id, talkerLabel(id)]),
            (id) => set("talkerModel", id), !talkers.length);
        const pauseNote = s.smartTurn
            ? `Smart Turn decides if you are done. If it is not sure, Pi waits up to ${s.fallbackMs / 1000} s.`
            : `Smart Turn is off. Pi waits for ${ms(s.silenceMs)} of quiet.`;
        const modelError = modelsError && html`<p class="vcp-inline-error" role="status">${modelsError}</p>`;

        // The samples: "Play sample" for the chosen engine, and one per engine in the voice picker. Both play what
        // "Play sample" plays: in a call, the call's own voice; else this browser's preview of that engine.
        const sampleBusy = (key) => sampleView.key === key && (sampleView.status === "loading" || sampleView.status === "playing");
        function playSample(key, engine) {
            if (sample && engine === s.ttsEngine) return sample();
            void preview.play({ ...s, ttsEngine: engine }, (status, message) => setSampleView({ key, status, message }));
        }
        function sampleRow() {
            const { status, message } = sampleView.key === "main" ? sampleView : { status: "idle", message: "" };
            const busy = !sample && sampleBusy("main");
            const label = !busy ? "Play sample" : status === "playing" ? "Playing" : `Loading…${message ? ` ${message}` : ""}`;
            return [
                row("Hear a sample", `“${SAMPLE_TEXT}”`, html`
                    <button type="button" class="button" disabled=${busy} onClick=${() => playSample("main", s.ttsEngine)}>
                        ${!busy && icon("play")}<span aria-live="polite">${label}</span></button>`),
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

        // ---------- The model pickers ----------
        const PICKERS = {
            stt: { title: "Speech to text", noun: "models", one: "model", key: "sttModel", items: () => sttItems },
            tts: { title: "Voice engine", noun: "engines", one: "engine", key: "ttsEngine", items: () => TTS_ITEMS },
        };
        const metaOf = (kind, { entry, facts: f }) => [
            f.languages, entry.size, f.runs, kind === "tts" && entry.firstAudioMs !== undefined && `first audio ${firstAudio(entry.firstAudioMs)} on Monolith's GPU`,
        ].filter(Boolean).join(" · ");
        /** The button that shows the chosen model and opens its picker. */
        function pickerButton(kind) {
            const spec = PICKERS[kind];
            const item = spec.items().find(({ id }) => id === s[spec.key]);
            return html`<button type="button" class="vcp-pickbtn" aria-haspopup="dialog"
                aria-expanded=${picker === kind ? "true" : "false"} aria-labelledby=${`vcp-l-${kind} vcp-n-${kind}`}
                aria-describedby=${`vcp-d-${kind}`} ref=${(el) => { openers.current[kind] = el; }}
                onClick=${() => { setQuery(""); setPicker(kind); }}>
                <span class="vcp-pickbtn-text">
                    <span class="vcp-pickbtn-name" id=${`vcp-n-${kind}`}>${item.facts.name}</span>
                    <span class="vcp-pickbtn-meta" id=${`vcp-d-${kind}`}>${[...item.facts.other, metaOf(kind, item)].filter(Boolean).join(" · ")}</span>
                </span>
                <span class="vcp-pickbtn-count">${spec.items().length} ${spec.noun}</span>${icon("next")}
            </button>`;
        }
        function modelRow(kind, item) {
            const { id, entry, facts: f } = item;
            const chosen = s[PICKERS[kind].key] === id;
            const playing = sampleBusy(`eng:${id}`);
            return html`<tr key=${id} class=${chosen ? "vcp-chosen" : ""}>
                <td class="vcp-m-name">
                    <button type="button" class="vcp-m-pick" aria-pressed=${chosen ? "true" : "false"}
                        onClick=${() => set(PICKERS[kind].key, id)}>
                        <span class="vcp-m-mark" aria-hidden="true">${chosen && icon("check")}</span>
                        <span class="vcp-m-title">${f.name}</span>
                    </button>
                    ${f.other.length > 0 && html`<span class="vcp-m-meta">${f.other.join(" · ")}</span>`}
                    <span class="vcp-m-meta vcp-m-narrow">${[f.languages, entry.size, f.runs].filter(Boolean).join(" · ")}</span>
                </td>
                <td class="vcp-m-size">${entry.size}</td>
                <td class="vcp-m-lang">${f.languages || "—"}</td>
                <td class="vcp-m-runs">${f.runs || (entry.dictation || entry.system ? "Built in" : "CPU or GPU")}</td>
                ${kind === "tts" && html`
                    <td class="vcp-m-first">${entry.firstAudioMs !== undefined && firstAudio(entry.firstAudioMs)}</td>
                    <td class="vcp-m-play">
                        <button type="button" class=${`vcp-icon${playing ? " vcp-on" : ""}`}
                            aria-label=${playing ? `Stop the sample of ${entry.short}` : `Play a sample of ${entry.short}`}
                            onClick=${() => (playing ? preview.stop() : playSample(`eng:${id}`, id))}>${icon(playing ? "stop" : "play")}</button>
                    </td>`}
            </tr>`;
        }
        function trap(event) {
            if (event.key !== "Tab") return;
            const items = [...event.currentTarget.querySelectorAll("button:not(:disabled), input:not(:disabled)")];
            const edge = event.shiftKey ? items[0] : items.at(-1);
            if (document.activeElement !== edge) return;
            event.preventDefault();
            (event.shiftKey ? items.at(-1) : items[0]).focus();
        }
        function pickerSheet(kind) {
            const spec = PICKERS[kind];
            const all = spec.items();
            const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
            const found = all.filter((item) => words.every((word) => item.search.includes(word)));
            const groups = new Map();
            for (const item of found) {
                if (!groups.has(item.group)) groups.set(item.group, []);
                groups.get(item.group).push(item);
            }
            const columns = kind === "tts" ? 6 : 4;
            const status = sampleView.key.startsWith("eng:") && sampleView.status !== "idle" && sampleView;
            const statusText = status && `${TTS[status.key.slice(4)]?.short}: ${status.status === "loading"
                ? `loading…${status.message ? ` ${status.message}` : ""}` : status.status === "playing" ? "playing" : status.message}`;
            return html`<div class="vcp-picker-layer">
                <div class="vcp-scrim" aria-hidden="true" onClick=${() => setPicker(null)}></div>
                <section class="vcp-picker" role="dialog" aria-modal="true" aria-labelledby="vcp-picker-title" onKeyDown=${trap}>
                    <div class="vcp-grab" aria-hidden="true"></div>
                    <header class="vcp-picker-head">
                        <h3 id="vcp-picker-title">${spec.title}</h3>
                        <button type="button" class="button vcp-primary" onClick=${() => setPicker(null)}>Done</button>
                    </header>
                    <div class="vcp-picker-tools">
                        <label class="vcp-search">${icon("search")}
                            <input type="search" ref=${search} value=${query} placeholder=${`Search ${all.length} ${spec.noun}`}
                                aria-label=${`Search ${spec.noun}`} aria-describedby="vcp-picker-count" autocomplete="off"
                                onInput=${(event) => setQuery(event.currentTarget.value)} />
                        </label>
                        <p class="vcp-hint" id="vcp-picker-count" aria-live="polite">
                            ${words.length ? `${found.length} of ${all.length} ${spec.noun}` : `${all.length} ${spec.noun}`}</p>
                    </div>
                    <div class="vcp-picker-list">
                        ${found.length ? html`<table class=${`vcp-models vcp-models-${kind}`}>
                            <caption class="vcp-visually-hidden">${spec.title}: choose one</caption>
                            <thead><tr>
                                <th scope="col">${kind === "stt" ? "Model" : "Engine"}</th>
                                <th scope="col" class="vcp-m-size">Download</th>
                                <th scope="col" class="vcp-m-lang">Languages</th>
                                <th scope="col" class="vcp-m-runs">Runs on</th>
                                ${kind === "tts" && html`<th scope="col" class="vcp-m-first">First audio</th>
                                    <th scope="col" class="vcp-m-play"><span class="vcp-visually-hidden">Sample</span></th>`}
                            </tr></thead>
                            ${[...groups].map(([group, list]) => html`<tbody key=${group}>
                                <tr class="vcp-m-group"><th scope="colgroup" colSpan=${columns}>${group} <span>${list.length}</span></th></tr>
                                ${list.map((item) => modelRow(kind, item))}
                            </tbody>`)}
                        </table>` : html`<div class="vcp-empty">
                            <p class="vcp-title">No ${spec.one} matches “${query.trim()}”</p>
                            <button type="button" class="button" onClick=${() => { setQuery(""); search.current?.focus(); }}>Clear the search</button>
                        </div>`}
                    </div>
                    <footer class="vcp-picker-foot">
                        ${kind === "tts" ? [
                            html`<p class="vcp-hint">First audio: measured once on Monolith's GPU (RTX 3080 Ti, WebGPU). A phone is slower. No time: not measured on the GPU.</p>`,
                            html`<p class="vcp-hint">A sample of an engine that is not on this device downloads it first.</p>`,
                            html`<p class=${`vcp-hint${status?.status === "error" ? " vcp-inline-error" : ""}`} role="status">${statusText}</p>`,
                        ] : html`<p class="vcp-hint">${STT[s.sttModel].dictation
                            ? "Pi Pocket's dictation: Google in Chrome, this computer's own model in the desktop app."
                            : "Runs in this browser. Moonshine is fastest. Parakeet and the larger Whisper models are more accurate and need a GPU."}</p>`}
                    </footer>
                </section>
            </div>`;
        }

        /** Task handling: how a call shares out its work. A preset sets every choice; each choice has its note behind "i". */
        function taskHandling() {
            const T = TASK_SETTINGS;
            const preset = taskPreset(s);
            const choice = (key, toValue = (v) => v) => {
                const { label, choices, notes } = T[key];
                return stack(tipField(key, label, pick(label, String(s[key]), Object.entries(choices), (v) => set(key, toValue(v))),
                    notes[String(s[key])]));
            };
            const flag = (key) => tipRow(key, T[key].label, "", toggle(key, T[key].label), T[key].note);
            const noSide = s.sideCap === 0;
            return card(
                stack(
                    html`<div class="vcp-title">Preset</div>`,
                    segments("Preset", "vcp-task-preset", Object.entries(TASK_PRESETS).map(([id, p]) => [id, p.label]), preset,
                        (id) => prefs.set({ ...TASK_PRESETS[id].values })),
                    hint(preset ? TASK_PRESETS[preset].note : "Custom: your own mix. A preset sets every choice below."),
                ),
                choice("routing"),
                flag("together"),
                stack(tipField("sideCap", T.sideCap.label,
                    pick(T.sideCap.label, String(s.sideCap), Object.entries(T.sideCap.choices), (v) => set("sideCap", Number(v))),
                    T.sideCap.note)),
                !noSide && choice("queue", (v) => v === "true"),
                !noSide && flag("split"),
                !noSide && flag("mergeCheck"),
                !noSide && choice("sideUpdates"),
                !noSide && choice("sideStart"),
                !noSide && (s.sideStart === "fresh" || s.sideStart === "handoff") && stack(field("Model of a new side session",
                    pick("Model of a new side session", s.sideModel, [["", "The main session's model"], ...talkers.map((id) => [id, talkerLabel(id)])],
                        (id) => set("sideModel", id)))),
                stack(hint("A call reads these when it starts. Ending the call resets its side tasks, queue, and work items; the side sessions stay in your list with their branches.")),
            );
        }

        const partHead = (id, title, name, runs, level = 3) => html`<div class="vcp-part-head">
            ${icon(name)}
            ${level === 3
                ? html`<h3 id=${`vcp-h-${id}`} tabIndex="-1">${title}</h3>`
                : html`<h4 id=${`vcp-h-${id}`} tabIndex="-1">${title}</h4>`}
            ${runs && html`<span class="vcp-runs"><span class="vcp-dot" aria-hidden="true"></span>${runs}</span>`}
        </div>`;
        const part = (id, title, name, runs, ...content) => html`<section class="vcp-part" id=${`vcp-p-${id}`}
            aria-labelledby=${`vcp-h-${id}`}>${partHead(id, title, name, runs)}${content}</section>`;

        function page() {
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
                part("listening", "Listening", "mic", "This browser", card(
                    stack(html`<div class="vcp-field">
                        <div class="vcp-tip-row"><span class="vcp-field-label" id="vcp-l-stt">Speech to text</span>
                            ${tipButton("stt", "Speech to text")}</div>
                        ${pickerButton("stt")}
                        ${tipNote("stt", STT[s.sttModel].dictation
                            ? "Pi Pocket's dictation: Google in Chrome, this computer's own model in the desktop app."
                            : "Runs in this browser. Moonshine is fastest. Parakeet and the larger Whisper models are more accurate and need a GPU.")}
                    </div>`),
                    stack(html`<div class="vcp-tip-row"><span class="vcp-title">When you pause</span>${tipButton("pause", "When you pause")}</div>`,
                        segments("When you pause", "vcp-pause", PAUSES, s.fallbackMs, (n) => set("fallbackMs", n)),
                        tipNote("pause", pauseNote)),
                    row("Talking over Pi stops it", "Pi keeps only the words you heard",
                        toggle("bargeIn", "Talking over Pi stops it")),
                    fold("listening", "More for listening", "Voice detection · turn end · device · start early", [
                        stack(
                            html`<div class="vcp-more-title">Voice detection</div>`,
                            field("Speech threshold", slide("threshold", "Speech threshold", decimal)),
                            grid(
                                field("Speech starts after", slide("startFrames", "Speech starts after", ms, FRAME_MS)),
                                field("Speech stops after", slide("stopFrames", "Speech stops after", ms, FRAME_MS)),
                            ),
                        ),
                        row("Smart Turn", "Use Smart Turn to decide when you are done", toggle("smartTurn", "Smart Turn")),
                        stack(
                            html`<div class="vcp-more-title">Turn end</div>`,
                            field("Done when sure above", slide("turnProbability", "Done when sure above", decimal)),
                            grid(
                                field("If not sure, end anyway after", slide("fallbackMs", "If not sure, end anyway after", ms)),
                                field("Silence timer (without Smart Turn)", slide("silenceMs", "Silence timer", ms)),
                            ),
                        ),
                        stack(field("Speech to text device", select("sttDevice", "Speech to text device", Object.entries(DEVICES)))),
                        row("Start early", "When you pause, transcribe and start the reply before the turn ends", toggle("startEarly", "Start early")),
                    ]),
                )),
                part("voice", "Voice", "speaker", "This browser", card(
                    stack(
                        html`<div class="vcp-field"><span class="vcp-field-label" id="vcp-l-tts">Engine</span>${pickerButton("tts")}</div>`,
                        field("Voice", voice),
                    ),
                    stack(html`<div class="vcp-title">Speed</div>`, slide("speed", "Speed", speed)),
                    sampleRow(),
                    fold("voice", "More for the voice", "Device · first phrase cut", stack(grid(
                        field("Device", select("ttsDevice", "Voice device", Object.entries(DEVICES))),
                        field("First phrase cut", select("firstCut", "First phrase cut", Object.entries(CUTS))),
                    ))),
                )),
                part("talker", "Talker", "chat", "Server · codex-lb", card(
                    stack(
                        field("Model", model),
                        modelError,
                        tipField("thinking", "Thinking", select("talkerThinking", "Talker thinking", Object.entries(THINKING)),
                            "The fast model that speaks for the session. Off is fastest; the session keeps its own model and does the hard work."),
                    ),
                    stack(tipField("nudge", "Check in when it is quiet", select("nudge", "Check in when it is quiet", Object.entries(NUDGES)),
                        "A short fixed line, no model: “I'm here whenever you're ready.”")),
                    fold("talker", "More for the talker", "Longest answer · turns of history", stack(grid(
                        field("Longest answer", select("maxTokens", "Longest answer", TOKEN_LIMITS.map((n) => [n, `${n} tokens`]))),
                        field("Turns of history it reads", select("historyTurns", "Turns of history it reads", HISTORY_LIMITS.map((n) => [n, `Last ${n}`]))),
                    ))),
                )),
                part("tasks", "Task handling", "tasks", "", taskHandling()),
                part("where", "Where speech runs", "host", "", card(
                    where(runners),
                    html`<div class="vcp-hint vcp-where-hint">Only this browser works now. The server and runners need the speech host: coming.</div>`,
                    row("Use this computer's engines", html`Before any other host.
                        ${badge("Desktop app, later", "later")}`,
                        switchFor("Use this computer's engines", false, undefined, true)),
                )),
                html`<section class="vcp-part vcp-setup" id="vcp-p-setup" aria-labelledby="vcp-h-setup">
                    ${partHead("setup", "Setup", "wrench", "")}
                    ${SETUP.map(([id, title, name]) => html`<section key=${id} class="vcp-part vcp-setup-part" id=${`vcp-p-${id}`}
                        aria-labelledby=${`vcp-h-${id}`}>
                        ${partHead(id, title, name, "", 4)}
                        <div class="vcp-setup-body">${({ hosts: () => hosts(runners), models, keys, timings })[id]()}</div>
                    </section>`)}
                </section>`,
            ];
        }

        const indexLink = ([id, title, name]) => html`<a key=${id} href=${`#vcp-p-${id}`}
            aria-current=${active === id ? "location" : undefined} onClick=${(event) => jump(event, id)}>${icon(name)}${title}</a>`;

        return html`<div class="vcp-settings" ref=${root}>
            <div class="vcp-settings-main" inert=${picker ? true : undefined}>
                <header class="vcp-sheet-head">
                    <button type="button" class="vcp-icon" aria-label="Back" onClick=${close}>${icon("back")}</button>
                    <h2>Voice calls</h2>
                    <button type="button" class="vcp-icon" aria-label="Close" onClick=${close}>${icon("close")}</button>
                </header>
                <div class="vcp-layout">
                    <nav class="vcp-index" aria-label="Sections" ref=${index}>
                        <span class="vcp-index-label">Call</span>
                        ${PARTS.map(indexLink)}
                        <span class="vcp-index-sep" aria-hidden="true"></span>
                        <span class="vcp-index-label">Setup</span>
                        ${SETUP.map(indexLink)}
                    </nav>
                    <div class="vcp-sheet-body" ref=${body} onScroll=${spy}>
                        ${prefsError && html`<p class="vcp-inline-error" role="status">${prefsError}</p>`}
                        ${page()}
                    </div>
                </div>
                <footer class="vcp-sheet-foot">
                    <span>Changes apply to your next call</span>
                    <button type="button" class="button vcp-quiet" onClick=${prefs.reset}>Reset to defaults</button>
                </footer>
            </div>
            ${picker && pickerSheet(picker)}
        </div>`;
    };
}
