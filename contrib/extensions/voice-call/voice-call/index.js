// Voice Call's browser module: a phone button by the message box opens the call's panel. In the panel the person
// picks how the call hears and speaks, the owner sets up the engines that download, and Start call begins a call in
// the session that the tab shows. The call hears the person, asks the talker (`talk` on the server) for an answer,
// speaks it, and sends to Pi, as the person, what the talker marks with SEND or STOP.
import { HEARING, SPEAKING } from "./engines.js";

export const pocketApi = 1;

/** The person's choices in this browser. */
const CHOICES = "voice-call:choices";
/** The most lines of the call that the talker reads. */
const HISTORY = 40;

const readChoices = () => {
    try {
        return {
            hear: "browser",
            speak: "browser",
            voice: "",
            ...JSON.parse(localStorage[CHOICES] ?? "{}"),
        };
    } catch {
        return { hear: "browser", speak: "browser", voice: "" };
    }
};

/** A whole sentence at the start of `text`, and the rest; or null while the sentence goes on. */
function firstSentence(text) {
    const match = /^[\s\S]*?[.!?](?=\s|$)|^[^\n]*\n/.exec(text);

    return match === null ? null : [match[0], text.slice(match[0].length)];
}

/** The words of the talker's answer to say aloud, and what it asks to do: `{ say, send, stop }`. */
export function readAnswer(text) {
    const say = [];
    let send = null;
    let stop = false;

    for (const line of text.split("\n")) {
        const trimmed = line.trim();
        const sent = /^SEND:\s*(.+)$/i.exec(trimmed);

        if (sent !== null) {
            send = sent[1].trim();
        } else if (/^STOP\.?$/i.test(trimmed)) {
            stop = true;
        } else if (!trimmed.startsWith("[error]")) {
            say.push(line);
        }
    }

    return { say: say.join("\n").trim(), send, stop };
}

/** The start of a line that asks to act (`SEND:` or `STOP`): the call says nothing after it. */
const CONTROL = /^\s*(SEND:|STOP\b)/i;

export default function setup(pocket) {
    const { html, useEffect, useState, Icon } = pocket;
    const module = pocket.module;
    /** The open call, or null. Other parts of the module read it and the panel shows it. */
    let call = null;
    const listeners = new Set();
    const changed = () => listeners.forEach((listener) => listener());

    /** One call: the microphone, the engines, the talker, and the grant to act as the person. */
    function startCall(choices) {
        const conversationId = pocket.conversationId();

        if (conversationId === null) {
            pocket.notify(
                "warning",
                "Open a session first: a call talks to the session that the tab shows.",
            );

            return;
        }

        // The tap on Start call opens the grant: without one the call cannot send as the person.
        const granted = pocket.session.grant({
            label: "Voice call: sending as you",
            onEnd: (why) => {
                if (call?.grant === granted) {
                    end(why === "left" ? "You left the session: the call ended." : null);
                }
            },
        });

        if (!granted.ok) {
            pocket.notify("error", granted.reason);

            return;
        }

        const state = {
            conversationId,
            grant: granted,
            phase: "starting",
            heard: "",
            said: "",
            note: "",
            working: false,
            history: [],
            pending: [],
            busy: false,
            ended: false,
            stopTalk: null,
            cleanups: [],
        };

        call = state;
        changed();

        const set = (patch) => {
            if (call === state) {
                Object.assign(state, patch);
                changed();
            }
        };

        function end(reason) {
            if (state.ended) {
                return;
            }

            state.ended = true;
            state.stopTalk?.abort();
            state.cleanups.reverse().forEach((cleanup) => {
                try {
                    cleanup();
                } catch {
                    // A part that is already gone.
                }
            });
            state.grant.end();

            if (call === state) {
                call = null;
                changed();
            }

            if (reason) {
                pocket.notify("info", reason);
            }
        }

        state.end = end;

        // ── Speaking ──
        const speaker = makeSpeaker(choices, (error) => set({ note: error }));

        state.cleanups.push(() => speaker.close());

        // ── Hearing ──
        const hearer = makeHearer(choices, {
            heard: (text) => {
                if (text !== "") {
                    turn({ role: "user", text });
                }
            },
            speech: () => {
                // The person speaks over the call: it stops talking.
                speaker.cancel();
                state.stopTalk?.abort();
            },
            phase: (phase) => set({ phase }),
            error: (message) => set({ note: message }),
        });

        state.cleanups.push(() => hearer.close());

        // ── Pi ──
        state.cleanups.push(
            pocket.on("run", (data) => {
                if (data?.conversationId === conversationId) {
                    set({ working: data.working === true });
                }
            }),
            pocket.on("pi", (data) => {
                if (data?.conversationId !== conversationId || !data.final || data.text === "") {
                    return;
                }

                turn({ role: "user", text: `[Pi] ${data.text}` });
            }),
        );

        /** One line of the call: the talker answers it, then the call says the answer and does what it asks. */
        function turn(line) {
            state.pending.push(line);
            void drain();
        }

        async function drain() {
            if (state.busy || state.ended) {
                return;
            }

            state.busy = true;

            try {
                while (state.pending.length > 0 && !state.ended) {
                    const line = state.pending.shift();

                    state.history.push(line);
                    set(line.text.startsWith("[Pi]") ? {} : { heard: line.text });
                    await answer();
                }
            } finally {
                state.busy = false;
            }
        }

        async function answer() {
            const stop = new AbortController();

            state.stopTalk = stop;
            set({ phase: "thinking", said: "" });
            hearer.mute(true);

            let text = "";
            let spoken = 0;

            try {
                const response = await fetch(`/api/x/${module}/talk/${conversationId}`, {
                    method: "POST",
                    headers: { "X-Pocket": "1", "content-type": "application/json" },
                    body: JSON.stringify({
                        messages: state.history.slice(-HISTORY),
                        working: state.working,
                    }),
                    signal: stop.signal,
                });

                if (!response.ok) {
                    const reply = await response.json().catch(() => ({}));

                    throw new Error(reply.error ?? `The talker answered ${response.status}`);
                }

                const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();

                set({ phase: "speaking" });

                for (;;) {
                    const { value, done } = await reader.read();

                    if (done) {
                        break;
                    }

                    text += value;

                    // Say each whole sentence as it comes, until a line that asks to act.
                    for (let sentence = firstSentence(text.slice(spoken)); ;) {
                        if (sentence === null || CONTROL.test(sentence[0])) {
                            break;
                        }

                        spoken += sentence[0].length;

                        if (sentence[0].trim() !== "") {
                            speaker.say(sentence[0].trim());
                            set({ said: text.slice(0, spoken).trim() });
                        }

                        sentence = firstSentence(text.slice(spoken));
                    }
                }

                const { say, send, stop: stopRun } = readAnswer(text);
                const rest = readAnswer(text.slice(spoken)).say;
                const failed = /\n\[error\] (.*)$/.exec(text);

                if (rest !== "") {
                    speaker.say(rest);
                }

                set({
                    said: say,
                    ...(failed === null ? {} : { note: `The talker failed: ${failed[1]}` }),
                });
                state.history.push({ role: "assistant", text: text.trim() || "(silence)" });

                if (stopRun) {
                    const result = await pocket.session.stop();

                    set({ note: result.ok ? "Pi stopped." : result.reason });
                }

                if (send !== null) {
                    const result = await pocket.session.send(send, {
                        mode: state.working ? "steer" : "followUp",
                    });

                    set({ note: result.ok ? `Sent to Pi: ${send}` : result.reason });
                }

                await speaker.done();
            } catch (error) {
                if (!stop.signal.aborted) {
                    set({ note: error.message });
                }
            } finally {
                state.stopTalk = null;
                hearer.mute(false);
                set({ phase: "listening" });
            }
        }

        hearer.start().catch((error) => {
            set({ note: error.message });
            end(null);
        });

        return state;
    }

    // ── Speakers: the browser's voices, or an engine in a worker ──

    function makeSpeaker(choices, fail) {
        if (choices.speak === "browser") {
            let left = 0;

            let settle = () => {};

            return {
                say(text) {
                    const utterance = new SpeechSynthesisUtterance(text);

                    left++;

                    utterance.onend = utterance.onerror = () => {
                        left--;

                        if (left === 0) {
                            settle();
                        }
                    };

                    speechSynthesis.speak(utterance);
                },
                done: () =>
                    left === 0 ? Promise.resolve() : new Promise((resolve) => (settle = resolve)),
                cancel() {
                    speechSynthesis.cancel();
                },
                close() {
                    speechSynthesis.cancel();
                    settle();
                },
            };
        }

        const engine = SPEAKING.find((each) => each.id === choices.speak);
        const voice = choices.voice || engine.voices[0][0];
        const worker = new Worker(new URL("./speak-worker.js", import.meta.url), {
            type: "module",
        });
        const audio = new AudioContext({ sampleRate: 24000 });
        const ready = new Promise((resolve) => {
            worker.addEventListener("message", function once(event) {
                if (event.data.type === "ready" || event.data.type === "error") {
                    worker.removeEventListener("message", once);
                    resolve();
                }
            });
        });
        /** The pieces asked for and not played yet, in order. */
        const waiting = new Map();
        let next = 0;
        let played = 0;
        let playAt = 0;

        let settle = () => {};

        const sources = new Set();

        const check = () => {
            if (played === next && sources.size === 0) {
                settle();
            }
        };

        worker.onmessage = (event) => {
            const message = event.data;

            if (message.type === "error") {
                fail(`The voice failed: ${message.message}`);
            }

            if (message.id === undefined || !waiting.has(message.id)) {
                return;
            }

            waiting.get(message.id).resolve(message.type === "audio" ? message : null);
        };

        worker.postMessage({ type: "load", module, engine: engine.id });

        let chain = Promise.resolve();

        return {
            say(text) {
                const id = next++;
                const piece = new Promise((resolve) => waiting.set(id, { resolve }));

                void ready.then(() => worker.postMessage({ type: "say", id, text, voice }));
                chain = chain.then(async () => {
                    const message = await piece;

                    waiting.delete(id);
                    played++;

                    if (message === null) {
                        check();

                        return;
                    }

                    const buffer = audio.createBuffer(1, message.audio.length, message.rate);

                    buffer.copyToChannel(message.audio, 0);

                    const source = audio.createBufferSource();

                    source.buffer = buffer;
                    source.connect(audio.destination);
                    playAt = Math.max(playAt, audio.currentTime);
                    source.start(playAt);
                    playAt += buffer.duration;
                    sources.add(source);

                    source.onended = () => {
                        sources.delete(source);
                        check();
                    };
                });
            },
            done: () =>
                played === next && sources.size === 0
                    ? Promise.resolve()
                    : new Promise((resolve) => (settle = resolve)),
            cancel() {
                for (const source of sources) {
                    source.stop();
                }

                sources.clear();
                waiting.forEach(({ resolve }) => resolve(null));
                playAt = 0;
            },
            close() {
                this.cancel();
                worker.terminate();
                void audio.close();
                settle();
            },
        };
    }

    // ── Hearers: the browser's dictation, or the microphone and an engine in a worker ──

    function makeHearer(choices, on) {
        if (choices.hear === "browser") {
            const Recognizer = globalThis.SpeechRecognition ?? globalThis.webkitSpeechRecognition;
            let recognizer = null;
            let muted = false;
            let closed = false;

            const begin = () => {
                if (closed || muted || recognizer !== null) {
                    return;
                }

                recognizer = new Recognizer();
                recognizer.continuous = true;
                recognizer.interimResults = true;
                recognizer.lang = navigator.language || "en-US";

                recognizer.onresult = (event) => {
                    for (let i = event.resultIndex; i < event.results.length; i++) {
                        const result = event.results[i];

                        if (result.isFinal) {
                            on.heard(result[0].transcript.trim());
                        } else {
                            on.speech();
                        }
                    }
                };

                recognizer.onerror = (event) => {
                    if (event.error === "not-allowed" || event.error === "service-not-allowed") {
                        on.error("The browser refused the microphone or its dictation.");
                        closed = true;
                    }
                };

                recognizer.onend = () => {
                    recognizer = null;
                    // The browser ends dictation after a pause: go on listening.
                    setTimeout(begin, 200);
                };

                recognizer.start();
                on.phase("listening");
            };

            return {
                async start() {
                    if (Recognizer === undefined) {
                        throw new Error(
                            "This browser has no dictation. Pick an engine that runs here.",
                        );
                    }

                    begin();
                },
                mute(value) {
                    muted = value;

                    if (muted) {
                        recognizer?.abort();
                    } else {
                        begin();
                    }
                },
                close() {
                    closed = true;
                    recognizer?.abort();
                },
            };
        }

        const worker = new Worker(new URL("./listen-worker.js", import.meta.url), {
            type: "module",
        });
        let stream = null;
        let context = null;
        let node = null;
        let epoch = 0;

        worker.onmessage = (event) => {
            const message = event.data;

            if (message.type === "ready") {
                on.phase("listening");
            } else if (message.type === "progress") {
                on.phase("loading");
            } else if (message.type === "speech") {
                on.speech();
            } else if (message.type === "heard") {
                on.heard(message.text);
            } else if (message.type === "error") {
                on.error(`Hearing failed: ${message.message}`);
            }
        };

        return {
            async start() {
                worker.postMessage({ type: "load", module, engine: choices.hear });
                stream = await navigator.mediaDevices.getUserMedia({
                    audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 },
                });
                context = new AudioContext({ sampleRate: 16000 });
                await context.audioWorklet.addModule(new URL("./capture.js", import.meta.url));
                node = new AudioWorkletNode(context, "voice-call-capture");

                const channel = new MessageChannel();

                worker.postMessage({ type: "port", port: channel.port2 }, [channel.port2]);
                node.port.postMessage({ port: channel.port1 }, [channel.port1]);
                context.createMediaStreamSource(stream).connect(node);
            },
            mute(value) {
                epoch++;
                node?.port.postMessage({ muted: value, epoch });
            },
            close() {
                stream?.getTracks().forEach((track) => track.stop());
                void context?.close();
                worker.terminate();
            },
        };
    }

    // ── The panel ──

    function useCall() {
        const [, render] = useState(0);

        useEffect(() => {
            const listener = () => render((n) => n + 1);

            listeners.add(listener);

            return () => listeners.delete(listener);
        }, []);

        return call;
    }

    function Engines({ status, choices, choose }) {
        const owner = pocket.me()?.role === "owner";
        const packs = status?.packs ?? {};

        const setUp = async (pack) => {
            try {
                await pocket.api("setup", { pack });
            } catch (error) {
                pocket.notify("error", error.message);
            }
        };

        const remove = async (pack) => {
            try {
                await pocket.api("remove", { pack });
            } catch (error) {
                pocket.notify("error", error.message);
            }
        };

        const row = (kind, engine) => {
            const pack = engine.pack === undefined ? undefined : packs[engine.pack];
            const needed = engine.pack === undefined ? [] : [...(pack?.needs ?? []), engine.pack];
            const missing = needed.filter((id) => !packs[id]?.ready);
            const bytes = missing.reduce((sum, id) => sum + (packs[id]?.bytes ?? 0), 0);
            const installing = needed.includes(status?.installing?.pack);
            const ready = missing.length === 0;

            return html`<label class="voice-call-engine">
                <input
                    type="radio"
                    name=${kind}
                    checked=${choices[kind] === engine.id}
                    disabled=${!ready}
                    onChange=${() => choose({ [kind]: engine.id, ...(kind === "speak" ? { voice: "" } : {}) })}
                />
                <span class="grow">
                    <span>${engine.label}</span>
                    <span class="muted small">
                        ${engine.note}
                        ${
                            !ready
                                ? ` Needs a download of ${Math.ceil(bytes / 1e6)} MB on the server.`
                                : ""
                        }
                    </span>
                </span>
                ${
                    installing
                        ? html`<span class="muted small">
                              ${Math.round((status.installing.done ?? 0) / 1e6)} of
                              ${Math.round((status.installing.total ?? 0) / 1e6)} MB
                          </span>`
                        : !ready && owner
                          ? html`<button
                                class="button small"
                                disabled=${status?.installing !== null}
                                onClick=${() => setUp(engine.pack)}
                            >
                                Set up
                            </button>`
                          : ready && owner && engine.pack !== undefined
                            ? html`<button
                                  class="button small ghost"
                                  title="Remove its files from the server"
                                  onClick=${() => remove(engine.pack)}
                              >
                                  <${Icon} name="trash" />
                              </button>`
                            : null
                }
            </label>`;
        };

        const speak = SPEAKING.find((engine) => engine.id === choices.speak);

        return html`<div class="voice-call-engines">
            <h4>Hear with</h4>
            ${HEARING.map((engine) => row("hear", engine))}
            <h4>Speak with</h4>
            ${SPEAKING.map((engine) => row("speak", engine))}
            ${
                speak?.voices.length > 0
                    ? html`<label class="setting">
                          <span class="grow small">Voice</span>
                          <select
                              value=${choices.voice || speak.voices[0][0]}
                              onChange=${(event) => choose({ voice: event.target.value })}
                          >
                              ${speak.voices.map(([id, label]) => html`<option value=${id}>${label}</option>`)}
                          </select>
                      </label>`
                    : null
            }
            ${status?.failure ? html`<div class="error-box">${status.failure}</div>` : null}
        </div>`;
    }

    function CallPanel() {
        const current = useCall();
        const [status, setStatus] = useState(null);
        const [choices, setChoices] = useState(readChoices);

        useEffect(() => {
            pocket.api("status").then(setStatus, (error) => pocket.notify("error", error.message));

            return pocket.on("status", setStatus);
        }, []);

        const choose = (patch) => {
            const next = { ...choices, ...patch };

            localStorage[CHOICES] = JSON.stringify(next);
            setChoices(next);
        };

        // A choice whose engine is gone from the server falls back to the browser's own.
        const usable = (list, id) => {
            const engine = list.find((each) => each.id === id);

            return (
                engine !== undefined &&
                (engine.pack === undefined ||
                    [...(status?.packs?.[engine.pack]?.needs ?? []), engine.pack].every(
                        (pack) => status?.packs?.[pack]?.ready,
                    ))
            );
        };

        const picked = {
            ...choices,
            hear: usable(HEARING, choices.hear) ? choices.hear : "browser",
            speak: usable(SPEAKING, choices.speak) ? choices.speak : "browser",
        };

        if (current !== null) {
            return html`<div class="voice-call">
                <div class="voice-call-phase">
                    ${current.phase}${current.working ? " · Pi works" : ""}
                </div>
                ${current.heard ? html`<p><span class="muted">You:</span> ${current.heard}</p>` : null}
                ${current.said ? html`<p><span class="muted">Call:</span> ${current.said}</p>` : null}
                ${current.note ? html`<p class="muted small">${current.note}</p>` : null}
                <button class="button danger" onClick=${() => current.end(null)}>
                    <${Icon} name="stop" /> End call
                </button>
            </div>`;
        }

        return html`<div class="voice-call">
            <p class="muted small">
                A call talks with you about the session that this tab shows. A talker model answers
                aloud, and sends to Pi, as your own message, what you ask it to.
            </p>
            <button
                class="button primary"
                disabled=${status === null}
                onClick=${() => startCall(picked)}
            >
                <${Icon} name="phone" /> Start call
            </button>
            <${Engines} status=${status} choices=${picked} choose=${choose} />
        </div>`;
    }

    pocket.style("style.css");
    pocket.panel({ id: "call", title: "Voice call", icon: "phone", component: CallPanel });
    pocket.composerButton({ id: "call", title: "Voice call", icon: "phone", panel: "call" });
    pocket.onDispose(() => call?.end(null));
}
