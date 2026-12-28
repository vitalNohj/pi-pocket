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

/**
 * A whole sentence at the start of `text`, and the rest; or null while the sentence goes on. A stop must have a space
 * after it, so "3." at the end of what came so far waits for the rest of "3.5".
 */
function firstSentence(text) {
    const match = /^[\s\S]*?[.!?](?=\s)|^[^\n]*\n/.exec(text);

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
        } else {
            say.push(line);
        }
    }

    // A stop is the whole of what it asks: a SEND beside it is dropped, so a run does not start again just after the
    // person asked Pi to stop.
    return { say: say.join("\n").trim(), send: stop ? null : send, stop };
}

/** What starts the line, last in the talker's answer, in which the server says how the model call ended. */
const END = "\n\u001e";

/**
 * The talker's words, and how its call ended: `stop` when the model finished its answer, else `length`, `aborted`, or
 * `error`, with the error's words. An answer that has no such line yet, or that was cut off, did not end well.
 */
export function splitEnd(text) {
    const at = text.indexOf(END);

    if (at === -1) {
        return { words: text, ended: null, error: "" };
    }

    const [ended, ...error] = text.slice(at + END.length).split(" ");

    return { words: text.slice(0, at), ended, error: error.join(" ") };
}

/**
 * The person's yes, or no, to an action the call asks them to confirm: their own words, matched here, never by a model.
 * The whole reply must be one of these, after case and punctuation are dropped: a plain yes, or the words of that very
 * action. "Stop it" never confirms a send, nor "send it" a stop, and a yes with anything more ("yes, but") is not one.
 */
const PLAIN_YES = [
    "yes",
    "yes please",
    "yeah",
    "yep",
    "yup",
    "ok",
    "okay",
    "sure",
    "go ahead",
    "do it",
    "confirm",
];
const ACTION_YES = {
    send: ["send", "send it", "yes send", "yes send it", "send it please"],
    stop: ["stop", "stop it", "stop pi", "yes stop", "yes stop it", "yes stop pi"],
};

/** Replies that are each, whole, a no to the action that waits. */
const PLAIN_NO = [
    "no",
    "nope",
    "cancel",
    "cancel it",
    "cancel that",
    "dont",
    "do not",
    "dont send",
    "dont send it",
    "do not send it",
    "dont stop",
    "dont stop it",
    "dont stop pi",
    "do not stop it",
    "never mind",
    "nevermind",
    "forget it",
    "not now",
    "leave it",
];

/** What may follow a plain "no" and still leave it only a no: a closing, not a request. */
const CLOSINGS = ["thanks", "thank you", "thats all", "that is all", "thats it", "not that"];

/** The words of a reply, for the lists above: lower case, letters, digits, and single spaces. */
const normal = (text) =>
    text
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s]/gu, "")
        .replace(/\s+/g, " ")
        .trim();

/** Whether `text` says yes to an action of `kind` (`send` or `stop`). */
export const isYes = (text, kind) => {
    const words = normal(text);

    return PLAIN_YES.includes(words) || (ACTION_YES[kind] ?? []).includes(words);
};

const ENDINGS = [...PLAIN_NO, ...CLOSINGS];

/**
 * Whether `text` is only a no: it starts with a refusal, and the rest is refusals and closings in any order ("No, no
 * thanks", "Cancel, that is all"). Every way to split it is tried, so "cancel that is all" is "cancel" and "that is
 * all"; each word position is looked at once, so a long reply costs no more than its length. A no ends there: it drops
 * the action and asks the talker nothing, so it costs no model call and brings no other action. A no with anything else
 * in it ("No, stop Pi") is not only a no: it drops the action and goes on as the person's next turn.
 */
export const isNo = (text) => {
    const words = normal(text).split(" ");
    /** Each phrase as its words. */
    const phrases = (list) => list.map((phrase) => phrase.split(" "));
    const refusals = phrases(PLAIN_NO);
    const endings = phrases(ENDINGS);
    const fits = (phrase, at) => phrase.every((word, i) => words[at + i] === word);
    /** ends[at]: the words from `at` on are refusals and closings, whole. Filled from the end. */
    const ends = new Array(words.length + 1).fill(false);

    ends[words.length] = true;

    for (let at = words.length - 1; at >= 0; at--) {
        ends[at] = endings.some((phrase) => fits(phrase, at) && ends[at + phrase.length]);
    }

    return words[0] !== "" && refusals.some((phrase) => fits(phrase, 0) && ends[phrase.length]);
};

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
            /** Whether Pi works now: null until the call hears a run start or end. */
            working: null,
            runId: undefined,
            /** The hearer's own state, which shows between answers. */
            hearing: "starting",
            history: [],
            pending: [],
            busy: false,
            ended: false,
            stopTalk: null,
            /** Pi's words are in the talker's context: from then on, each action waits for the person's yes. */
            heardPi: false,
            /** An action the talker asked for that waits for the person's yes: `{ kind: "send", text }` or `{ kind: "stop" }`. */
            proposal: null,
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

        /** What the hearer tells the call. */
        const hearing = {
            // Only words heard while the call listens: once an answer starts, the rest of a batch of results (browser
            // dictation can give several at once) is not the person's next request.
            heard: (text) => {
                if (text === "" || state.busy || state.pending.length > 0) {
                    return;
                }

                // An action waits for the person: a yes does it, a no drops it, anything else drops it too and is a
                // new turn.
                const proposal = state.proposal;

                if (proposal !== null) {
                    // A spoken yes counts only once the call has said the whole action aloud. Before that, the action
                    // stays on the panel, where a tap on its button confirms it.
                    if (isYes(text, proposal.kind) && !proposal.readBack) {
                        set({
                            heard: text,
                            note: "The call did not finish saying it: tap the button to confirm.",
                        });

                        return;
                    }

                    set({ proposal: null, heard: text });

                    if (isYes(text, proposal.kind)) {
                        void act(proposal);

                        return;
                    }

                    if (isNo(text)) {
                        set({ note: "Nothing was sent to Pi." });

                        return;
                    }

                    // Anything else drops the action, and is the person's next turn ("stop it" while a send waits
                    // asks the talker for a stop, which waits for its own yes).
                    set({ note: "Nothing was sent to Pi." });
                }

                turn({ role: "user", text, from: "person" });
            },
            // The call does not listen while it thinks or speaks (half duplex): speech is only heard between answers,
            // and the Interrupt button cuts an answer short.
            speech: () => {},
            // The hearer's own state (loading, listening) shows only between answers: while the call thinks or speaks,
            // its phase stays, and so does the Interrupt button. The answer's end shows what the hearer said last.
            phase: (phase) => {
                state.hearing = phase;

                if (state.phase !== "thinking" && state.phase !== "speaking") {
                    set({ phase });
                }
            },
            error: (message) => set({ note: message }),
            // The engine could not load: the call ends, with the microphone and the grant.
            fatal: (message) => end(`${message}. The call ended.`),
        };

        // ── Speaking and hearing ──
        // A browser can refuse a worker or an audio context at once: then the call ends here, with its grant, and what
        // was made before is let go.
        let speaker;
        let hearer;

        try {
            speaker = makeSpeaker(choices, {
                error: (error) => set({ note: error }),
                // The voice could not load: the call ends, and lets go of the microphone and the grant.
                fatal: (error) => end(`${error}. The call ended.`),
            });
            state.cleanups.push(() => speaker.close());
            hearer = makeHearer(choices, hearing);
            state.cleanups.push(() => hearer.close());
        } catch (error) {
            end(`The call could not start: ${error?.message ?? error}`);

            return null;
        }

        // The person's Interrupt button: the call stops thinking and speaking now, and does nothing it was about to.
        // Lines that wait (Pi's news) are not answered: the talker reads them with the next line.
        // An action that waits stays on the panel: its spoken yes counts only if its readback was heard in full.
        state.interrupt = () => {
            state.heardPi ||= state.pending.some((line) => line.from === "pi");
            state.history.push(...state.pending.map(({ role, text }) => ({ role, text })));
            state.pending.length = 0;
            state.stopTalk?.abort();
            speaker.cancel();
        };

        // ── Pi ──
        let sawRunEvent = false;

        state.cleanups.push(
            pocket.on("run", (data) => {
                if (data?.conversationId === conversationId) {
                    sawRunEvent = true;
                    set({
                        working: data.working === true,
                        runId: data.working === true ? data.runId : undefined,
                    });

                    // A stop that waits was for the run that went on then: a run that ends, or another that starts,
                    // is not the one the person was asked about.
                    if (state.proposal?.kind === "stop") {
                        set({ proposal: null, note: "Pi's run changed: ask again to stop it." });
                    }
                }
            }),
            pocket.on("pi", (data) => {
                if (data?.conversationId !== conversationId || !data.final || data.text === "") {
                    return;
                }

                // Pi's words are news for the talker to tell, never the person's request: a turn from Pi cannot act.
                turn({ role: "user", text: `[Pi] ${data.text}`, from: "pi" });
            }),
        );

        // A call can open after a run starts. A run event received during this read takes precedence.
        void pocket.api(`run/${conversationId}`).then(
            ({ runId }) => {
                if (!sawRunEvent) {
                    set({ working: runId !== null, runId: runId ?? undefined });
                }
            },
            () => {},
        );

        /**
         * One line of the call: the talker answers it, then the call says the answer. Only an answer to the person's own
         * words may act (send or stop) as them.
         */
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

                    state.heardPi ||= line.from === "pi";
                    state.history.push({ role: line.role, text: line.text });
                    set(line.from === "person" ? { heard: line.text } : {});
                    await answer(line.from === "person");
                }
            } finally {
                state.busy = false;
            }
        }

        /** Do what the talker asked, as the person: send their message, or stop the run. */
        async function act(action) {
            if (state.ended) {
                return;
            }

            if (action.kind === "stop") {
                if (action.runId === undefined || action.runId !== state.runId) {
                    set({ note: "Pi's run changed: ask again to stop it." });

                    return;
                }

                const result = await pocket.session.stop({ runId: action.runId });

                set({ note: result.ok ? "Pi stopped." : result.reason });

                return;
            }

            const result = await pocket.session.send(action.text, {
                // Steer: it joins a run that goes on now, and starts one when Pi is idle. The call may have started in
                // the middle of a run, which it did not hear begin.
                mode: "steer",
            });

            set({ note: result.ok ? `Sent to Pi: ${action.text}` : result.reason });
        }

        state.confirm = () => {
            const proposal = state.proposal;

            if (proposal !== null) {
                set({ proposal: null });
                void act(proposal);
            }
        };

        state.cancel = () => set({ proposal: null, note: "Nothing was sent to Pi." });

        async function answer(mayAct) {
            const stop = new AbortController();
            const runId = state.runId;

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

                    const { words } = splitEnd(text);

                    // Say each whole sentence as it comes, until a line that asks to act.
                    for (let sentence = firstSentence(words.slice(spoken)); ;) {
                        if (sentence === null || CONTROL.test(sentence[0])) {
                            break;
                        }

                        spoken += sentence[0].length;

                        if (sentence[0].trim() !== "") {
                            speaker.say(sentence[0].trim());
                            set({ said: words.slice(0, spoken).trim() });
                        }

                        sentence = firstSentence(words.slice(spoken));
                    }
                }

                const { words, ended, error } = splitEnd(text);
                const { say, send, stop: stopRun } = readAnswer(words);
                const rest = readAnswer(words.slice(spoken)).say;

                if (rest !== "" && !stop.signal.aborted) {
                    speaker.say(rest);
                }

                set({ said: say });
                state.history.push({ role: "assistant", text: words.trim() || "(silence)" });

                // It acts only on a whole answer to the person's own words: never on Pi's news, an answer that failed
                // or was cut off (a SEND line may hold half a request), or one the person interrupted.
                const acts = send !== null || stopRun;

                if (ended !== "stop" || stop.signal.aborted) {
                    set({
                        note: stop.signal.aborted
                            ? "Interrupted."
                            : ended === "error"
                              ? `The talker failed: ${error || "no answer"}`
                              : ended === "length"
                                ? "The talker's answer was too long and was cut off."
                                : "The talker's answer did not end.",
                    });

                    if (acts) {
                        set({ note: `${state.note} Nothing was sent to Pi.` });
                    }
                } else if (!mayAct) {
                    if (acts) {
                        set({ note: "The call does not act on Pi's news: say it to send it." });
                    }
                } else if (acts) {
                    // `readAnswer` drops a SEND beside a STOP.
                    const action = stopRun ? { kind: "stop", runId } : { kind: "send", text: send };

                    if (stopRun && (runId === undefined || runId !== state.runId)) {
                        set({
                            note: "Pi's run is unknown or changed: use the session's Stop button or ask again.",
                        });
                    } else if (state.heardPi) {
                        // Pi's words, which come from outside the person, are in what the talker read: they could
                        // have led it to this. The call says the exact action, and the person says yes or taps.
                        const proposal = { ...action, readBack: false };

                        set({ proposal, note: "" });
                        // A spoken yes counts only after this was said in full: if the voice fails or is cut, only
                        // the panel's button can confirm it.
                        void speaker
                            .say(
                                proposal.kind === "stop"
                                    ? "Should I stop Pi? Say yes, or tap Stop."
                                    : `Should I send this to Pi: ${proposal.text}? Say yes, or tap Send.`,
                            )
                            .then((played) => {
                                proposal.readBack = played;
                            });
                    } else {
                        await act(action);
                    }
                }

                await speaker.done();
            } catch (error) {
                if (!stop.signal.aborted) {
                    set({ note: error.message });
                }

                // What it queued to say before the failure stops now: the call listens again only in silence, so it
                // never hears its own words as the person's.
                speaker.cancel();
            } finally {
                state.stopTalk = null;
                hearer.mute(false);
                set({ phase: state.hearing });
            }
        }

        hearer.start().catch((error) => {
            set({ note: error.message });
            end(null);
        });

        return state;
    }

    // ── Speakers: the browser's voices, or an engine in a worker ──

    function makeSpeaker(choices, on) {
        if (choices.speak === "browser") {
            let left = 0;

            let settle = () => {};

            return {
                /** Say `text`; true once it was said in full, false when it failed or was cut. */
                say(text) {
                    const utterance = new SpeechSynthesisUtterance(text);

                    left++;

                    return new Promise((resolve) => {
                        const finish = (played) => {
                            left--;
                            resolve(played);

                            if (left === 0) {
                                settle();
                            }
                        };

                        utterance.onend = () => finish(true);
                        utterance.onerror = () => finish(false);
                        speechSynthesis.speak(utterance);
                    });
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
        let audio;

        try {
            audio = new AudioContext({ sampleRate: 24000 });
        } catch (error) {
            // Nothing else holds the worker yet.
            worker.terminate();

            throw error;
        }

        let loaded = () => {};

        const ready = new Promise((resolve) => (loaded = resolve));
        /** The pieces asked for and not played yet, in order. */
        const waiting = new Map();
        let next = 0;
        let played = 0;
        let playAt = 0;
        /** Pieces asked for before this one were cancelled: they never play, though their sound came already. */
        let cutoff = 0;

        let settle = () => {};

        const sources = new Set();

        const check = () => {
            if (played === next && sources.size === 0) {
                settle();
            }
        };

        /** The voice cannot speak: every piece asked for settles silent, and the call hears why. */
        const broken = (why) => {
            loaded();
            waiting.forEach(({ resolve }) => resolve(null));
            on.fatal(`The voice failed: ${why}`);
        };

        worker.onmessage = (event) => {
            const message = event.data;

            if (message.type === "ready") {
                loaded();
            } else if (message.type === "error" && message.fatal) {
                broken(message.message);

                return;
            } else if (message.type === "error") {
                on.error(`The voice failed: ${message.message}`);
            }

            if (message.id === undefined || !waiting.has(message.id)) {
                return;
            }

            waiting.get(message.id).resolve(message.type === "audio" ? message : null);
        };

        // The worker's script itself could not load or run: no message comes, only this.
        worker.onerror = (event) => {
            event.preventDefault();
            broken(event.message || "its worker could not start");
        };

        worker.postMessage({ type: "load", module, engine: engine.id });

        let chain = Promise.resolve();

        return {
            /** Say `text`; true once it was played in full, false when it failed or was cut. */
            say(text) {
                const id = next++;
                const piece = new Promise((resolve) => waiting.set(id, { resolve }));

                let heard = () => {};

                const result = new Promise((resolve) => (heard = resolve));

                void ready.then(() => worker.postMessage({ type: "say", id, text, voice }));
                chain = chain.then(async () => {
                    const message = await piece;

                    waiting.delete(id);
                    played++;

                    if (message === null || id < cutoff) {
                        heard(false);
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
                        // `cancel` stops it before its end: then it was not heard in full.
                        heard(sources.has(source) && id >= cutoff && message.complete === true);
                        sources.delete(source);
                        check();
                    };
                });

                return result;
            },
            done: () =>
                played === next && sources.size === 0
                    ? Promise.resolve()
                    : new Promise((resolve) => (settle = resolve)),
            cancel() {
                cutoff = next;

                for (const source of sources) {
                    source.stop();
                }

                sources.clear();
                waiting.forEach(({ resolve }) => resolve(null));
                playAt = 0;
                check();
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

                // The final pieces of one event are one thing the person said ("Run the tests", "but only the unit
                // tests"): the call hears them together, as one turn.
                recognizer.onresult = (event) => {
                    const said = [];

                    for (let i = event.resultIndex; i < event.results.length; i++) {
                        const result = event.results[i];

                        if (result.isFinal) {
                            said.push(result[0].transcript.trim());
                        } else {
                            on.speech();
                        }
                    }

                    if (said.length > 0) {
                        on.heard(said.filter((text) => text !== "").join(" "));
                    }
                };

                recognizer.onerror = (event) => {
                    if (event.error === "not-allowed" || event.error === "service-not-allowed") {
                        // The call cannot hear: it ends, with its grant. The person can start again from the panel.
                        closed = true;
                        on.fatal("The browser refused the microphone or its dictation");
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
        /** Whether the call thinks or speaks now: kept for a capture that starts later, which starts muted then. */
        let muted = false;
        /** The call ended: a start still at work (the browser may still ask for the microphone) lets go of it all. */
        let closed = false;

        const release = () => {
            stream?.getTracks().forEach((track) => track.stop());
            void context?.close();
        };

        worker.onmessage = (event) => {
            const message = event.data;

            if (message.type === "ready") {
                on.phase("listening");
            } else if (message.type === "progress") {
                on.phase("loading");
            } else if (message.type === "speech") {
                on.speech();
            } else if (message.type === "heard" && !muted && message.epoch === epoch) {
                on.heard(message.text);
            } else if (message.type === "error") {
                (message.fatal ? on.fatal : on.error)(`Hearing failed: ${message.message}`);
            }
        };

        // The worker's script itself could not load or run: no message comes, only this. The call cannot hear.
        worker.onerror = (event) => {
            event.preventDefault();
            on.fatal(`Hearing failed: ${event.message || "its worker could not start"}`);
        };

        return {
            async start() {
                worker.postMessage({ type: "load", module, engine: choices.hear });
                stream = await navigator.mediaDevices.getUserMedia({
                    audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 },
                });

                if (closed) {
                    release();

                    return;
                }

                context = new AudioContext({ sampleRate: 16000 });
                await context.audioWorklet.addModule(new URL("./capture.js", import.meta.url));

                if (closed) {
                    release();

                    return;
                }

                // It starts muted when the call already thinks or speaks: a mute asked before it was there holds.
                node = new AudioWorkletNode(context, "voice-call-capture", {
                    processorOptions: { muted },
                });

                const channel = new MessageChannel();

                worker.postMessage({ type: "port", port: channel.port2 }, [channel.port2]);
                node.port.postMessage({ port: channel.port1 }, [channel.port1]);
                node.port.postMessage({ muted, epoch });
                context.createMediaStreamSource(stream).connect(node);
            },
            mute(value) {
                muted = value;
                epoch++;
                node?.port.postMessage({ muted: value, epoch });
            },
            close() {
                closed = true;
                release();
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

        // An engine whose files are not on the server: the person must pick another one. The call never moves to the
        // browser's own on its own, as browser dictation can send the audio away.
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

        const missing = [
            ...(usable(HEARING, choices.hear) ? [] : [HEARING.find((e) => e.id === choices.hear)]),
            ...(usable(SPEAKING, choices.speak)
                ? []
                : [SPEAKING.find((e) => e.id === choices.speak)]),
        ].map((engine) => engine?.label ?? "An engine");

        if (current !== null) {
            return html`<div class="voice-call">
                <div class="voice-call-phase">
                    ${current.phase}${current.working ? " · Pi works" : ""}
                </div>
                ${current.heard ? html`<p><span class="muted">You:</span> ${current.heard}</p>` : null}
                ${current.said ? html`<p><span class="muted">Call:</span> ${current.said}</p>` : null}
                ${current.note ? html`<p class="muted small">${current.note}</p>` : null}
                ${
                    current.proposal
                        ? html`<div class="voice-call-proposal">
                              <p>
                                  ${
                                      current.proposal.kind === "stop"
                                          ? "Stop Pi?"
                                          : `Send to Pi: ${current.proposal.text}`
                                  }
                              </p>
                              <div class="voice-call-actions">
                                  <button class="button primary" onClick=${() => current.confirm()}>
                                      ${current.proposal.kind === "stop" ? "Stop" : "Send"}
                                  </button>
                                  <button class="button" onClick=${() => current.cancel()}>
                                      Cancel
                                  </button>
                              </div>
                          </div>`
                        : null
                }
                <div class="voice-call-actions">
                    <button
                        class="button"
                        disabled=${current.phase !== "thinking" && current.phase !== "speaking"}
                        onClick=${() => current.interrupt()}
                    >
                        Interrupt
                    </button>
                    <button class="button danger" onClick=${() => current.end(null)}>
                        <${Icon} name="stop" /> End call
                    </button>
                </div>
            </div>`;
        }

        return html`<div class="voice-call">
            <p class="muted small">
                A call talks with you about the session that this tab shows. A talker model answers
                aloud, and sends to Pi, as your own message, what you ask it to.
            </p>
            <button
                class="button primary"
                disabled=${status === null || missing.length > 0}
                onClick=${() => startCall(choices)}
            >
                <${Icon} name="phone" /> Start call
            </button>
            ${
                status !== null && missing.length > 0
                    ? html`<p class="error-box small">
                          ${`${missing.join(" and ")} is not set up on the server: pick another engine below.`}
                      </p>`
                    : null
            }
            <${Engines} status=${status} choices=${choices} choose=${choose} />
        </div>`;
    }

    pocket.style("style.css");
    pocket.panel({ id: "call", title: "Voice call", icon: "phone", component: CallPanel });
    pocket.composerButton({ id: "call", title: "Voice call", icon: "phone", panel: "call" });
    pocket.onDispose(() => call?.end(null));
}
