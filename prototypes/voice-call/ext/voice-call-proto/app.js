// src/page-html.js
var PAGE_HTML = `
<button type="button" class="vcp-icon vcp-gear" id="settings" aria-label="Voice call settings" title="Voice call settings">
    <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3"/>
        <path d="M19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00-.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.8.3H9a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001.1 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8V9a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z"/>
    </svg>
</button>
<div class="vcp-hero">
    <div class="vcp-orb" id="orb" aria-hidden="true"></div>
    <div class="vcp-phase" id="phase" role="status">Ready to call</div>
    <button type="button" class="vcp-engine-chip" id="engines" title="Change engines">
        <span class="vcp-dot" aria-hidden="true"></span><span id="engineText"></span>
    </button>
    <div class="vcp-controls">
        <button type="button" class="button primary vcp-start" id="start">Start call</button>
        <button type="button" class="vcp-round" id="mute" aria-label="Mute" aria-pressed="false" title="Mute" hidden>
            <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/>
                <path d="M5 11a7 7 0 0014 0M12 18v3"/><path class="vcp-mic-slash" d="M3 3l18 18"/>
            </svg>
        </button>
        <button type="button" class="vcp-round vcp-end" id="end" aria-label="End call" title="End call" hidden>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 14c5-5 13-5 18 0l-2 3-4-1.5v-3a10 10 0 00-6 0v3L5 17z"/></svg>
        </button>
    </div>
    <p class="error-box" id="callError" role="alert" hidden></p>
</div>
<div id="chat" class="vcp-chat" role="region" aria-label="Call transcript" tabindex="0" hidden></div>
<details class="vcp-diagnostics" id="diagnostics">
    <summary>Diagnostics</summary>
    <div class="vcp-diagnostic-body">
        <table id="timings"><tr><td class="muted">Timings show after your first turn.</td></tr></table>
        <div id="summary"></div>
        <button type="button" class="button vcp-quiet" id="clear">Clear history</button>
        <div class="muted">Speech probability: <span id="prob">0.00</span></div>
        <div class="vcp-log" id="log" role="region" aria-label="Call log" tabindex="0"></div>
    </div>
</details>`;

// src/prefs.js
var DEFAULTS = Object.freeze({
  threshold: 0.6,
  startFrames: 6,
  stopFrames: 6,
  smartTurn: true,
  turnProbability: 0.5,
  fallbackMs: 3e3,
  silenceMs: 800,
  sttModel: "moonshine-base",
  sttDevice: "webgpu",
  startEarly: true,
  ttsDevice: "webgpu",
  voice: "af_heart",
  speed: 1,
  firstCut: "comma",
  talkerModel: "claude-haiku-5-5",
  // "none" measured 0.8 s to the first word on Haiku 5.5 through codex-lb, against 1.8 s at its default.
  talkerThinking: "none",
  maxTokens: 300,
  historyTurns: 20,
  bargeIn: true,
  nudge: 15,
  showTimings: false,
  saveTimings: true
});
var FRAME_MS = 32;
var SAMPLE_TEXT = "Hi, I'm here. What should we work on?";
var STT = {
  "moonshine-base": { label: "Moonshine base", short: "Moonshine", model: "onnx-community/moonshine-base-ONNX" },
  "moonshine-tiny": { label: "Moonshine tiny", short: "Moonshine tiny", model: "onnx-community/moonshine-tiny-ONNX" },
  "whisper-base.en": { label: "Whisper base.en", short: "Whisper", model: "onnx-community/whisper-base.en" }
};
var DEVICES = { webgpu: "WebGPU", wasm: "WASM" };
var CUTS = { comma: "At a comma after 24 characters", sentence: "At the end of a sentence" };
var NUDGES = { 0: "Off", 8: "8 s", 15: "15 s", 30: "30 s" };
var TOKEN_LIMITS = [150, 300, 600];
var THINKING = { none: "Off (fastest)", minimal: "Minimal", low: "Low", medium: "Medium", default: "Model's default" };
var HISTORY_LIMITS = [20, 40];
var VOICES = [
  "af_heart",
  "af_alloy",
  "af_aoede",
  "af_bella",
  "af_jessica",
  "af_kore",
  "af_nicole",
  "af_nova",
  "af_river",
  "af_sarah",
  "af_sky",
  "am_adam",
  "am_echo",
  "am_eric",
  "am_fenrir",
  "am_liam",
  "am_michael",
  "am_onyx",
  "am_puck",
  "am_santa",
  "bf_alice",
  "bf_emma",
  "bf_isabella",
  "bf_lily",
  "bm_daniel",
  "bm_fable",
  "bm_george",
  "bm_lewis"
];
var RANGES = {
  threshold: [0.3, 0.9, 0.05],
  startFrames: [2, 16, 1],
  stopFrames: [2, 25, 1],
  turnProbability: [0.3, 0.9, 0.05],
  fallbackMs: [1e3, 6e3, 250],
  silenceMs: [200, 2e3, 100],
  speed: [0.8, 1.4, 0.05]
};
var CHOICES = {
  sttModel: Object.keys(STT),
  sttDevice: Object.keys(DEVICES),
  ttsDevice: Object.keys(DEVICES),
  voice: VOICES,
  firstCut: Object.keys(CUTS),
  nudge: Object.keys(NUDGES).map(Number),
  maxTokens: TOKEN_LIMITS,
  historyTurns: HISTORY_LIMITS,
  talkerThinking: Object.keys(THINKING)
};
function mergePrefs(saved) {
  const settings = { ...DEFAULTS };
  for (const key of Object.keys(settings)) {
    const value = saved?.[key];
    if (Object.hasOwn(RANGES, key)) {
      const [min, max, step] = RANGES[key];
      if (typeof value === "number" && value >= min && value <= max) {
        settings[key] = Number((min + Math.round((value - min) / step) * step).toFixed(2));
      }
    } else if (Object.hasOwn(CHOICES, key)) {
      if (CHOICES[key].includes(value)) settings[key] = value;
    } else if (typeof value === "boolean" || typeof value === "string") {
      if (typeof value === typeof DEFAULTS[key] && (typeof value !== "string" || value.trim())) {
        settings[key] = value;
      }
    }
  }
  return settings;
}
var voiceLabel = (id) => id[3].toUpperCase() + id.slice(4);
var talkerLabel = (id) => id === DEFAULTS.talkerModel ? "Haiku 5.5" : id;
var resolveTalker = (id, models) => models.includes(id) ? id : models[0] ?? id;
var menuHint = ({ settings }) => `This browser \xB7 ${STT[settings.sttModel].short} \xB7 Kokoro`;
function engineChip(settings, models, actual = {}) {
  const stt = DEVICES[actual.stt ?? settings.sttDevice];
  const tts = DEVICES[actual.tts ?? settings.ttsDevice];
  const device = stt === tts ? stt : `${stt} STT / ${tts} voice`;
  return [
    "This browser",
    device,
    STT[settings.sttModel].short,
    "Kokoro",
    talkerLabel(resolveTalker(settings.talkerModel, models))
  ].join(" \xB7 ");
}
function createPrefs({ get, put, models, onError } = {}) {
  let data = { settings: DEFAULTS, models: [], sample: null, prefsError: "", modelsError: "" };
  const listeners = /* @__PURE__ */ new Set();
  let read, modelRead, saveTimer, queued;
  let revision = 0;
  let dirty = false;
  let writer = Promise.resolve();
  function publish(patch) {
    data = { ...data, ...patch };
    for (const listener of listeners) listener(data);
  }
  function refresh() {
    if (!get || dirty) return Promise.resolve();
    if (read) return read;
    const started = revision;
    read = Promise.resolve().then(get).then((saved) => {
      if (started === revision) publish({ settings: mergePrefs(saved), prefsError: "" });
    }, (error) => {
      if (started === revision) publish({ prefsError: `Cannot read settings: ${error.message}` });
    }).finally(() => {
      read = null;
    });
    return read;
  }
  function loadModels() {
    if (!models || data.models.length) return Promise.resolve();
    if (modelRead) return modelRead;
    modelRead = Promise.resolve().then(models).then((items) => {
      const list = Array.isArray(items) ? [...new Set(items.filter((id) => typeof id === "string" && id.trim()))] : [];
      publish({ models: list, modelsError: list.length ? "" : "No talker models are available." });
    }, (error) => {
      publish({ modelsError: `Cannot read talker models: ${error.message}` });
    }).finally(() => {
      modelRead = null;
    });
    return modelRead;
  }
  function save(settings) {
    const edited = ++revision;
    publish({ settings });
    if (!put) return;
    dirty = true;
    queued = { settings, edited };
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flush, 160);
  }
  function flush() {
    clearTimeout(saveTimer);
    if (!queued) return writer;
    const { settings, edited } = queued;
    queued = null;
    writer = writer.then(async () => {
      if (edited !== revision) return;
      try {
        await put(settings);
        if (edited === revision) {
          dirty = false;
          if (data.prefsError) publish({ prefsError: "" });
        }
      } catch (error) {
        if (edited === revision) {
          const prefsError = `Cannot save settings: ${error.message}`;
          publish({ prefsError });
          onError?.(prefsError);
        }
      }
    });
    return writer;
  }
  return {
    get: () => data,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    refresh,
    loadModels,
    flush,
    set: (patch) => save(mergePrefs({ ...data.settings, ...patch })),
    reset: () => save({ ...DEFAULTS }),
    setSample: (sample) => publish({ sample })
  };
}

// src/settings.js
var TABS = [
  ["parts", "Parts"],
  ["hosts", "Hosts"],
  ["models", "Models"],
  ["keys", "API keys"],
  ["timings", "Timings"]
];
var PAUSES = [[1500, "Answer fast"], [3e3, "Balanced"], [5e3, "Wait for me"]];
var ICONS = {
  back: "M15 6l-6 6 6 6",
  close: "M6 6l12 12M18 6L6 18",
  next: "M9 6l6 6-6 6",
  play: "M7 5v14l12-7z",
  info: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0zM12 11v5m0-8h.01"
};
var ms = (n) => `${n} ms`;
var decimal = (n) => n.toFixed(2);
var speed = (n) => `${decimal(n)}\xD7`;
function createSettingsSheet(pocket, prefs) {
  const { html, useState, useEffect, useLayoutEffect, useRef, Switch } = pocket;
  const icon = (name) => html`<svg aria-hidden="true" viewBox="0 0 24 24"><path d=${ICONS[name]} /></svg>`;
  const heading = (label) => html`<h3 class="vcp-label">${label}</h3>`;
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
  const pick = (label, value, choices, change, disabled = false) => html`
        <select class="vcp-pick" aria-label=${label} value=${value} disabled=${disabled}
            title=${choices.find(([id]) => String(id) === String(value))?.[1]}
            onChange=${(event) => change?.(event.currentTarget.value)}>
            ${choices.map(([id, name]) => html`<option key=${id} value=${id}>${name}</option>`)}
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
  const OS = { windows: "Windows", macos: "macOS", linux: "Linux" };
  const GPU_PATH = { windows: "DirectML", macos: "CoreML", linux: "CUDA" };
  const runnerSub = (runner) => [
    "Runner",
    OS[runner.os] ?? runner.os,
    GPU_PATH[runner.os],
    runner.online ? runner.away ? "away" : "online" : "offline"
  ].filter(Boolean).join(" \xB7 ");
  const runnerDot = (runner) => runner.online && !runner.away ? "" : "off";
  let runnerList = [];
  let runnersLoaded = null;
  function loadRunners(update) {
    runnersLoaded ??= fetch("/api/runners", { credentials: "same-origin" }).then((res) => res.ok ? res.json() : []).then((list) => runnerList = Array.isArray(list) ? list : []).catch(() => runnerList = []);
    runnersLoaded.then(() => update?.(runnerList));
  }
  const where = (runners) => html`<div class="vcp-where-list" role="radiogroup" aria-label="Where speech runs">
        ${[
    { id: "auto", title: "Auto", sub: "The best one online, then this browser", disabled: true },
    { id: "browser", title: "This browser", sub: "On this device: works everywhere, slower on a phone" },
    { id: "server", title: "Pi Pocket server", sub: "opti-nohj \xB7 no GPU", disabled: true, dot: "off" },
    ...runners.map((r) => ({ id: `runner:${r.id}`, title: r.name, sub: runnerSub(r), disabled: true, dot: runnerDot(r) })),
    { id: "cloud", title: "Cloud", sub: "Needs an API key", disabled: true, dot: "off" }
  ].map((o) => html`<label key=${o.id} class=${`vcp-where-row${o.disabled ? " disabled" : ""}`}>
            <input type="radio" name="vcp-where" value=${o.id} checked=${o.id === "browser"} disabled=${o.disabled} />
            ${o.dot !== void 0 && html`<span class=${`vcp-dot ${o.dot}`} aria-hidden="true"></span>`}
            ${rowText(o.title, o.sub)}
        </label>`)}
    </div>`;
  function hosts(runners) {
    const hostSwitch = (host, on = false) => switchFor(`${host} serves calls`, on, void 0, true);
    return [
      note("Coming with the speech host."),
      html`<p>The machines that can run speech for calls. ${badge("Owner", "owner")}</p>`,
      card(
        row("This browser", "Local speech engines", badge("Always"), ""),
        row("Pi Pocket server", "opti-nohj \xB7 no GPU \xB7 6 cores", hostSwitch("Pi Pocket server"), "off"),
        ...runners.map((r) => row(r.name, runnerSub(r), hostSwitch(r.name), runnerDot(r)))
      ),
      heading("Default host for Auto"),
      card(stack(
        pick("Default host", "browser", [
          ["browser", "This browser only"],
          ...runners.map((r) => [`runner:${r.id}`, `${r.name}, then this browser`])
        ], void 0, true),
        field("Calls at the same time on one host", range("Calls at the same time", 4, [1, 8, 1], void 0, String, true))
      ))
    ];
  }
  function models() {
    return [
      note("Coming with the speech host."),
      html`<p>Models download on the host that runs them, the first time a call needs them.</p>`,
      heading("This browser"),
      card(
        row("Kokoro-82M", "Voice \xB7 fp32 \xB7 326 MB", unavailableButton("Remove")),
        row("Moonshine base", "Speech to text \xB7 fp32 \xB7 245 MB", unavailableButton("Remove")),
        row("Smart Turn v3.2 + Silero v6", "Listening \xB7 10 MB", unavailableButton("Remove"))
      ),
      heading(html`Monolith ${badge("Needs server work", "later")}`),
      card(
        row("Parakeet TDT v3", "Speech to text \xB7 int8 \xB7 640 MB", unavailableButton("Download")),
        row("Kokoro-82M", "Voice \xB7 int8 \xB7 132 MB", unavailableButton("Download"))
      )
    ];
  }
  function keys() {
    return [
      note("Coming with the speech host."),
      html`<p>Cloud voices and speech to text. Keys stay on the server. ${badge("Owner", "owner")}</p>`,
      card(
        ...[
          ["Cartesia", "Voice \xB7 fast first audio"],
          ["ElevenLabs", "Voice"],
          ["Deepgram", "Speech to text, with turn end"],
          ["OpenAI", "Voice, speech to text"],
          ["Google Cloud", "Voice (Chirp 3 HD), speech to text"]
        ].map(([title, sub]) => row(title, sub, unavailableButton("Add key")))
      ),
      row(
        "Ask before a call uses the cloud",
        "When a local engine fails and the next one is in the cloud",
        switchFor("Ask before using the cloud", true, void 0, true)
      )
    ];
  }
  return function Settings({ close }) {
    const [data, setData] = useState(prefs.get);
    const [advanced, setAdvanced] = useState(false);
    const [tab, setTab] = useState("parts");
    const [runners, setRunners] = useState(runnerList);
    useEffect(() => loadRunners(setRunners), []);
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
      prefs.refresh();
      prefs.loadModels();
      return () => {
        unsubscribe();
        prefs.flush();
      };
    }, []);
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
        if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.keyCode === 229 || !sheet?.contains(document.activeElement)) return;
        event.stopPropagation();
        event.preventDefault();
        setAdvanced(false);
      }
      window.addEventListener("keydown", escape, true);
      return () => window.removeEventListener("keydown", escape, true);
    }, [advanced]);
    const select = (key, label, choices) => pick(
      label,
      s[key],
      choices,
      (value) => set(key, typeof s[key] === "number" ? Number(value) : value)
    );
    const toggle = (key, label) => switchFor(label, s[key], () => set(key, !s[key]));
    const slide = (key, label, show, units = 1) => range(
      label,
      s[key] * units,
      RANGES[key].map((n) => n * units),
      (value) => set(key, value / units),
      show
    );
    const voice = select("voice", "Voice", VOICES.map((id) => [id, voiceLabel(id)]));
    const model = pick(
      "Talker model",
      talker,
      (talkers.length ? talkers : [talker]).map((id) => [id, talkerLabel(id)]),
      (id) => set("talkerModel", id),
      !talkers.length
    );
    const pauseNote = s.smartTurn ? `Smart Turn decides if you are done. If it is not sure, Pi waits up to ${s.fallbackMs / 1e3} s.` : `Smart Turn is off. Pi waits for ${ms(s.silenceMs)} of quiet.`;
    const modelError = modelsError && html`<p class="vcp-inline-error" role="status">${modelsError}</p>`;
    function main() {
      return [
        html`<p>Talk with Pi in a session. A fast model answers you. A new call uses these settings.</p>`,
        card(
          row("Your next call", "What each part will use on this device", badge("This browser")),
          html`<div class="vcp-engines">
                        ${cell("Listening", s.smartTurn ? "Silero + Smart Turn" : "Silero + silence timer", "This browser")}
                        ${cell("Speech to text", STT[s.sttModel].label, `This browser \xB7 ${DEVICES[s.sttDevice]}`)}
                        ${cell("Voice", `Kokoro \xB7 ${voiceLabel(s.voice)}`, `This browser \xB7 ${DEVICES[s.ttsDevice]}`)}
                        ${cell("Talker", talkerLabel(talker), "Server \xB7 codex-lb")}
                    </div>`
        ),
        heading("Where speech runs"),
        card(
          where(runners),
          html`<div class="vcp-hint vcp-where-hint">Only this browser works now. The server and runners need the speech host: coming.</div>`,
          row(
            "Use this computer's engines",
            html`Run speech on this computer, before any other host.
                        ${badge("Desktop app, later", "later")}`,
            switchFor("Use this computer's engines", false, void 0, true)
          )
        ),
        heading("Voice"),
        card(
          row("Kokoro voice", "Runs in this browser", voice),
          stack(html`<div class="vcp-title">Speed</div>`, slide("speed", "Speed", speed)),
          row("Hear a sample", `\u201C${SAMPLE_TEXT}\u201D`, html`
                        <button type="button" class="button" onClick=${sample} disabled=${!sample}>
                            ${icon("play")}Play sample
                        </button>`)
        ),
        heading("Conversation"),
        card(
          row("Talker", "The fast model that answers you. The session keeps its own model.", model),
          modelError,
          row(
            "Talker thinking",
            "Off is fastest: the talker answers at once, the session does the hard work.",
            select("talkerThinking", "Talker thinking", Object.entries(THINKING))
          ),
          stack(
            html`<div class="vcp-title">When you pause</div>`,
            segments("When you pause", "vcp-pause", PAUSES, s.fallbackMs, (n) => set("fallbackMs", n)),
            html`<div class="vcp-hint">${pauseNote}</div>`
          ),
          row(
            "Talking over Pi stops it",
            "Pi keeps only the words you heard",
            toggle("bargeIn", "Talking over Pi stops it")
          ),
          row(
            "Check in when it is quiet",
            "A short line, no model: \u201CI'm here whenever you're ready.\u201D",
            select("nudge", "Check in when it is quiet", Object.entries(NUDGES))
          )
        ),
        html`<div class="vcp-card vcp-advanced-row">
                    <button type="button" class="vcp-row" ref=${next} onClick=${() => {
          mainScroll.current = body.current.scrollTop;
          setAdvanced(true);
        }}>
                        ${rowText("Advanced", "Engines, models, and options for each part \xB7 hosts \xB7 API keys \xB7 timings")}
                        ${icon("next")}
                    </button>
                </div>`
      ];
    }
    function parts() {
      return [
        note("Listening, speech to text, and voice run in this browser. The talker runs on the server."),
        heading("Voice detection"),
        card(stack(
          field("Speech threshold", slide("threshold", "Speech threshold", decimal)),
          grid(
            field("Speech starts after", slide("startFrames", "Speech starts after", ms, FRAME_MS)),
            field("Speech stops after", slide("stopFrames", "Speech stops after", ms, FRAME_MS))
          )
        )),
        heading("Turn end"),
        card(
          row("Smart Turn", "Use Smart Turn to decide when you are done", toggle("smartTurn", "Smart Turn")),
          stack(
            field("Done when sure above", slide("turnProbability", "Done when sure above", decimal)),
            grid(
              field("If not sure, end anyway after", slide("fallbackMs", "If not sure, end anyway after", ms)),
              field("Silence timer (without Smart Turn)", slide("silenceMs", "Silence timer", ms))
            )
          )
        ),
        heading("Speech to text"),
        card(
          stack(grid(
            field("Model", select("sttModel", "Speech to text model", Object.entries(STT).map(([id, stt]) => [id, stt.label]))),
            field("Device", select("sttDevice", "Speech to text device", Object.entries(DEVICES)))
          )),
          row("Start early", "Transcribe when you pause, before the turn ends", toggle("startEarly", "Start early"))
        ),
        heading("Voice (text to speech)"),
        card(stack(
          grid(field("Device", select("ttsDevice", "Voice device", Object.entries(DEVICES))), field("Voice", voice)),
          field("Speed", slide("speed", "Speed", speed)),
          field("First phrase cut", select("firstCut", "First phrase cut", Object.entries(CUTS)))
        )),
        heading("Talker"),
        card(stack(
          field("Model", model),
          modelError,
          field("Thinking", select("talkerThinking", "Talker thinking", Object.entries(THINKING))),
          grid(
            field("Longest answer", select("maxTokens", "Longest answer", TOKEN_LIMITS.map((n) => [n, `${n} tokens`]))),
            field("Turns of history it reads", select("historyTurns", "Turns of history it reads", HISTORY_LIMITS.map((n) => [n, `Last ${n}`])))
          )
        ))
      ];
    }
    function timings() {
      return [
        html`<p>See the time from when you stop talking to when you hear Pi.</p>`,
        card(
          row(
            "Save turn timings",
            "Times and engine names only, never audio or words",
            toggle("saveTimings", "Save turn timings")
          ),
          row("Show timings in the call", "Open Diagnostics by default", toggle("showTimings", "Show timings in the call"))
        )
      ];
    }
    function tabKey(event) {
      const index = TABS.findIndex(([id]) => id === tab);
      const target = {
        ArrowRight: (index + 1) % TABS.length,
        ArrowLeft: (index + TABS.length - 1) % TABS.length,
        Home: 0,
        End: TABS.length - 1
      }[event.key];
      if (target === void 0) return;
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
            <div class="vcp-sheet-body" id=${advanced ? "vcp-tab-content" : void 0} ref=${body}
                role=${advanced ? "tabpanel" : void 0} aria-labelledby=${advanced ? `vcp-tab-${tab}` : void 0}>
                ${prefsError && html`<p class="vcp-inline-error" role="status">${prefsError}</p>`}
                ${advanced ? { parts, hosts: () => hosts(runners), models, keys, timings }[tab]() : main()}
            </div>
            ${advanced && html`<footer class="vcp-sheet-foot">
                <span>Changes apply to your next call</span>
                <button type="button" class="button vcp-quiet" onClick=${prefs.reset}>Reset to defaults</button>
            </footer>`}
        </div>`;
  };
}

// src/app.js
var now = () => performance.timeOrigin + performance.now();
var PHASE_LABELS = {
  off: "Ready to call",
  loading: "Loading models\u2026",
  listening: "Listening",
  user: "You're talking",
  thinking: "Thinking",
  speaking: "Speaking",
  muted: "Muted"
};
var EMPTY_TIMINGS = '<tr><td class="muted">Timings show after your first turn.</td></tr>';
var SYSTEM = `You are the voice of Pi, a coding agent, in a live voice call. Speak like a person on a call.
- Answer at once, in 1 to 3 short sentences. Say the main point first.
- Never read code, file paths, URLs, tables, or lists aloud. Describe them in plain words.
- Plain text only: no Markdown, no emoji, no symbols.
- If the user's words seem cut off or garbled, ask a short question instead of guessing.
- When the user says goodbye, say a short goodbye.`;
function freshState(gen = 0) {
  return {
    phase: "off",
    // off, loading, listening, user, thinking, speaking
    history: [],
    // { role, content } of the call, only what was heard
    turnId: 0,
    gen,
    // reply generation: a newer one cancels older audio and text
    sttId: 0,
    sttFor: null,
    // { id, kind: "spec" | "final", turnId }
    specText: null,
    // speculative transcript of the audio at the VAD stop
    specAudioLen: 0,
    abort: null,
    playing: [],
    // { source, start, end, text }
    playEnd: 0,
    spokenText: "",
    // what has started playing in this reply
    replyText: "",
    // what the talker wrote in this reply
    timings: null,
    replyTimings: null,
    // this reply's timings, even if the user starts a new turn
    carry: "",
    // words of a turn that was cut off before Pi said anything; they go in front of the next turn
    carryId: null
  };
}
function mount(root, io) {
  const $ = (id) => root.querySelector(`#${id}`);
  const prefs = io.prefs ?? createPrefs({ models: io.models });
  let state = freshState();
  let settings = DEFAULTS;
  let talker = settings.talkerModel;
  let ctx, stream, capture, vadWorker, sttWorker, ttsWorker;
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
  const loads = /* @__PURE__ */ new Map();
  const playedTimers = /* @__PURE__ */ new Set();
  const replyRequests = /* @__PURE__ */ new Set();
  function log(text, cls = "") {
    const line = document.createElement("div");
    line.className = `line ${cls}`;
    const t = /* @__PURE__ */ new Date();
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
  }
  function setPhase(phase) {
    state.phase = phase;
    showPhase();
  }
  function showEngines() {
    const next = prefs.get();
    const text = state.phase === "off" ? engineChip(next.settings, next.models) : engineChip({ ...settings, talkerModel: talker }, [], devices);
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
  function row(label, ms2, note = "") {
    return `<tr><td>${label}</td><td class="num">${ms2 === null || ms2 === void 0 ? "\u2014" : Math.round(ms2)}</td><td>${note}</td></tr>`;
  }
  function showTimings() {
    const t = state.timings;
    if (!t) return;
    const base = t.speechEnd;
    const rel = (x) => x ? x - base : null;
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
      } catch {
      }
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
        ...data
      });
    } catch {
    }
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
      transcriptLength: t.transcriptLength
    });
  }
  function stopAudio() {
    const heard = heardText();
    for (const p of state.playing) {
      if (ctx && ctx.currentTime < p.start) p.stoppedBeforeStart = true;
      try {
        p.source.stop();
      } catch {
      }
    }
    state.playing = [];
    state.playEnd = 0;
    return heard;
  }
  function heardText() {
    if (!ctx) return state.spokenText;
    const t = ctx.currentTime;
    let text = "";
    for (const p of state.playedLog ?? []) {
      if (t >= p.end) text += p.text + " ";
      else if (t > p.start) {
        const words = p.text.split(/\s+/);
        const n = Math.floor(words.length * (t - p.start) / (p.end - p.start));
        text += words.slice(0, n).join(" ") + (n < words.length ? "\u2026" : "");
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
    source.connect(ctx.destination);
    return source;
  }
  function stopSample() {
    sampleId++;
    if (sampleSource) {
      try {
        sampleSource.stop();
      } catch {
      }
      sampleSource = null;
    }
  }
  function playSample() {
    if (!ttsWorker || !ready.tts) return;
    stopSample();
    requestSpeech(SAMPLE_TEXT, state.gen, `sample-${sampleId}`);
  }
  function play(audio, rate, text, gen) {
    if (gen !== state.gen) return;
    const source = audioSource(audio, rate);
    const start2 = Math.max(ctx.currentTime + 0.01, state.playEnd);
    const end = start2 + source.buffer.duration;
    source.start(start2);
    state.playEnd = end;
    const item = { source, start: start2, end, text };
    state.playing.push(item);
    state.playedLog.push(item);
    const t = state.replyTimings;
    if (t && !t.played) {
      const callCtx = ctx;
      const delay = (start2 - ctx.currentTime) * 1e3;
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
  function finishReply() {
    if (state.replyFinished) return;
    state.replyFinished = true;
    state.history.push({ role: "assistant", content: state.replyText });
    if (state.phase !== "user") setPhase("listening");
  }
  function phrases(text, final) {
    const out = [];
    let rest = text;
    for (; ; ) {
      const cutEarly = settings.firstCut === "comma" && !out.length && state.firstPhraseSent === false;
      const m = rest.match(/^(.+?[.!?…])(\s+|$)/s) ?? (cutEarly ? rest.match(/^(.{24,}?[,;:—])(\s+)/s) : null);
      if (!m || !final && m[2] === "") break;
      out.push(m[1].trim());
      rest = rest.slice(m[0].length);
    }
    if (final && rest.trim()) {
      out.push(rest.trim());
      rest = "";
    }
    return { out, rest };
  }
  async function reply(userText) {
    stopSample();
    const gen = ++state.gen;
    ttsWorker.postMessage({ type: "cancel", gen });
    state.history.push({ role: "user", content: userText });
    state.replyText = "";
    state.spokenText = "";
    state.playedLog = [];
    state.replyDone = false;
    state.replyFinished = false;
    state.firstPhraseSent = false;
    setPhase("thinking");
    const bubble = say("assistant", "\u2026");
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
      const sentMessages = [{ role: "system", content: SYSTEM }, ...state.history.slice(-settings.historyTurns)];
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
          const chat = $("chat");
          const atEnd = chat.scrollHeight - chat.scrollTop - chat.clientHeight < 8;
          bubble.textContent = state.replyText;
          if (atEnd) chat.scrollTop = chat.scrollHeight;
          pending += delta;
          const { out: out2, rest } = phrases(pending, false);
          pending = rest;
          for (const text of out2) sendPhrase(text, gen, id++);
        }
      );
      if (ctx !== callCtx) return;
      if (talked) {
        const firstOnPage = t?.ttft == null ? null : Math.round(t.ttft);
        log(`Talker: server first words ${talked.server?.firstDelta ?? "\u2014"} ms (provider answered ${talked.server?.headers} ms), page first words ${firstOnPage ?? "\u2014"} ms, whole reply ${talked.roundTrip} ms`, "dim");
        report({ kind: "talker", model, ...talked, firstOnPage, messages: sentMessages.length, chars: JSON.stringify(sentMessages).length });
      }
      if (gen !== state.gen) return;
      const { out } = phrases(pending, true);
      for (const text of out) sendPhrase(text, gen, id++);
      state.replyDone = true;
      if (id === 0) finishReply();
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
    const { voice, speed: speed2 } = prefs.get().settings;
    ttsWorker.postMessage({ type: "say", text, gen, id, voice, speed: speed2 });
  }
  function interrupt() {
    if (state.phase !== "speaking" && state.phase !== "thinking") return;
    const t0 = now();
    const heard = stopAudio();
    state.abort?.abort();
    const gen = ++state.gen;
    ttsWorker.postMessage({ type: "cancel", gen });
    if (!heard && state.history.at(-1)?.role === "user") {
      state.carry = `${state.history.pop().content} ${state.carry}`.trim();
      state.replyFinished = true;
      log(`Joined to the next words: "${state.carry}"`, "warn");
    } else if (!state.replyFinished && state.replyText) {
      state.replyFinished = true;
      state.history.push({ role: "assistant", content: heard ? `${heard} [interrupted by the user]` : "[interrupted before speaking]" });
      log(`Interrupted after: "${heard || "nothing"}" (${Math.round(now() - t0)} ms to stop)`, "warn");
    }
  }
  function onVad(msg) {
    if (msg.type === "log") return log(msg.message, "warn");
    if (msg.inputEpoch !== void 0 && (muted || msg.inputEpoch !== inputEpoch)) return;
    if (state.phase === "loading" && msg.type !== "ready" && msg.type !== "level" && msg.type !== "error") return;
    switch (msg.type) {
      case "ready":
        ready.vad = msg;
        log(`VAD + Smart Turn ready in ${msg.ms} ms (${msg.threads} WASM threads; Smart Turn: ${msg.smartTurnProvider})`);
        checkReady();
        break;
      case "level":
        $("orb").style.setProperty("--vcp-level", String(1 + Math.min(1, msg.level * 4) * 0.14));
        $("prob").textContent = msg.p.toFixed(2);
        break;
      case "speech-start":
        stopSample();
        if (prefs.get().settings.bargeIn && (state.phase === "speaking" || state.phase === "thinking")) {
          interrupt();
        }
        if (state.sttFor?.kind === "final") state.carryId = state.sttFor.id;
        setPhase("user");
        state.turnId++;
        state.specText = null;
        break;
      case "vad-stop": {
        state.timings = { speechEnd: msg.speechEndAt, vadStop: msg.at };
        log(`VAD stop (${(msg.audio.length / 16e3).toFixed(1)} s of audio)`);
        if (settings.startEarly) {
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
        log(`Smart Turn: not finished (p=${msg.p.toFixed(2)}, ${msg.ms} ms). Waiting\u2026`, "dim");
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
        if (state.sttFor?.kind === "spec" && Math.abs(state.sttFor.len - msg.audio.length) < 16e3 * 0.3) {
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
  function userTurn(text, ms2) {
    state.sttFor = null;
    if (state.timings) {
      state.timings.text = now();
      state.timings.sttMs = ms2;
    }
    const clean = `${state.carry ?? ""} ${text.replace(/^\[.*?\]$/, "")}`.trim();
    state.carry = "";
    if (!clean || /^(\.|you|thank you\.?)$/i.test(clean)) {
      log("Empty or noise transcript: ignored", "dim");
      setPhase("listening");
      return;
    }
    say("user", clean);
    reply(clean);
  }
  function onTts(msg) {
    if (msg.type === "progress") return progress("tts", msg);
    if (msg.type === "ready") {
      ready.tts = msg;
      log(`Kokoro ready on ${msg.device} (${msg.dtype}) in ${msg.ms} ms`);
      return checkReady();
    }
    if (msg.type === "error") return workerError("TTS", msg.message);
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
      log(`Kokoro: ${msg.ms} ms for ${(msg.audio.length / msg.rate).toFixed(1)} s of speech`, "dim");
      play(msg.audio, msg.rate, msg.text, msg.gen);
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
    loadLabel = `Loading models \xB7 ${(done / 1e6).toFixed(0)} / ${(total / 1e6).toFixed(0)} MB`;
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
  let lastHeard = now();
  let nudged = 0;
  function startNudge() {
    lastHeard = now();
    clearInterval(nudgeTimer);
    nudgeTimer = setInterval(() => {
      if (state.phase === "user") nudged = 0;
      if (muted || state.phase !== "listening") {
        lastHeard = now();
        return;
      }
      const quiet = now() - lastHeard;
      const first = settings.nudge * 1e3;
      if (first > 0 && nudged === 0 && quiet > first) {
        nudged = 1;
        speakFixed("I'm here whenever you're ready.");
      } else if (first > 0 && nudged === 1 && quiet > 6e4) {
        nudged = 2;
        speakFixed("Are you still there? I can't hear you.");
      }
    }, 500);
  }
  function speakFixed(text) {
    stopSample();
    const gen = ++state.gen;
    state.playedLog = [];
    state.replyText = text;
    state.replyDone = true;
    state.replyFinished = false;
    state.timings = state.replyTimings = null;
    say("assistant nudge", text);
    ttsWorker.postMessage({ type: "cancel", gen });
    requestSpeech(text, gen, 0);
  }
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
      let worker2 = function(name, onMessage) {
        const w = new Worker(`${io.base}${name}-worker.js`, { type: "module" });
        w.onmessage = (event) => {
          if (state === attempt) onMessage(event.data);
        };
        w.onerror = (event) => {
          if (state === attempt) workerError(name, event.message);
        };
        return w;
      };
      var worker = worker2;
      const callCtx = new AudioContext({ sampleRate: 16e3 });
      ctx = callCtx;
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
        try {
          adapter = await navigator.gpu.requestAdapter();
        } catch {
        }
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
        webgpuAdapter: info ? { vendor: info.vendor, architecture: info.architecture, device: info.device, description: info.description } : null
      };
      const mic = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true }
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
      vadWorker = worker2("vad", onVad);
      sttWorker = worker2("stt", onStt);
      ttsWorker = worker2("tts", onTts);
      const channel = new MessageChannel();
      capture.port.postMessage({ port: channel.port1 }, [channel.port1]);
      vadWorker.postMessage({ type: "port", port: channel.port2 }, [channel.port2]);
      const { smartTurn, threshold, startFrames, stopFrames, turnProbability, fallbackMs, silenceMs } = settings;
      vadWorker.postMessage({
        type: "settings",
        settings: { smartTurn, threshold, startFrames, stopFrames, turnProbability, fallbackMs, silenceMs }
      });
      vadWorker.postMessage({ type: "load", device: devices.stt });
      sttWorker.postMessage({ type: "load", model: STT[settings.sttModel].model, device: devices.stt });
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
    $("orb").style.removeProperty("--vcp-level");
    $("prob").textContent = "0.00";
    if (muted && state.phase === "user") {
      if (state.sttFor?.kind === "spec") state.sttFor = null;
      state.specText = null;
      state.timings = null;
      state.phase = state.playing.length ? "speaking" : "listening";
    }
    showPhase();
  }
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
    if (ctx && ctx.state !== "closed") ctx.close().catch(() => {
    });
    ctx = stream = capture = vadWorker = sttWorker = ttsWorker = null;
    ready = devices = {};
    callInfo = null;
    muted = false;
    inputEpoch = nudged = 0;
    loads.clear();
    loadLabel = PHASE_LABELS.loading;
    $("orb").style.removeProperty("--vcp-level");
    $("prob").textContent = "0.00";
    if (prefs.get().sample === playSample) prefs.setSample(null);
    showPhase();
    showEngines();
    if (heldFocus && !unmounted) $("start").focus({ preventScroll: true });
  }
  root.innerHTML = PAGE_HTML;
  root.classList.add("vcp", "vcp-call");
  $("settings").onclick = $("engines").onclick = io.openSettings ?? null;
  $("start").onclick = start;
  $("end").onclick = endCall;
  $("mute").onclick = toggleMute;
  $("clear").onclick = () => {
    try {
      localStorage.removeItem("x.voice-call-proto.runs");
    } catch {
    }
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
  return () => {
    if (unmounted) return;
    unmounted = true;
    unsubscribe();
    endCall();
    root.replaceChildren();
  };
}
export {
  createPrefs,
  createSettingsSheet,
  menuHint,
  mount
};
