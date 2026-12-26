// A person's message on its way, for both message boxes (the session's and PiP's): the request id it goes with, the
// send itself, tried again by itself while the server does not take it, and "Sending…" in the status line from Send
// until the message shows in its conversation's view.
import { personStorage } from "./person-storage.js";
import { api, notify, store, uid } from "./store.js";
import { fingerprint } from "./text-hash.js";

// ─── Request ids ────────────────────────────────────────────────────────

/** The request id kept under `key` (a box's), `{ what, requestId, … }`, or null. */
export function keptRequest(key) {
    try {
        const kept = JSON.parse(personStorage.get(key) ?? "null");

        return typeof kept?.requestId === "string" ? kept : null;
    } catch {
        // A damaged value is no request id: a new one replaces it.
        return null;
    }
}

/**
 * The request id of `message` (what goes: its kind, words, files, and quote), kept under `key` in the person's storage
 * until the send went (`forgetRequest`), or the person changes the words. Sent again before, after a lost answer or a
 * reload, it goes with the same id, and the server gives back its first send instead of a second; a refusal stored
 * nothing, so the same id goes as new. `more` is kept with a new id, for the box to know its message by.
 */
export function requestFor(key, message, more = {}) {
    const what = fingerprint(JSON.stringify(message));
    const kept = keptRequest(key);

    if (kept?.what === what) {
        return kept.requestId;
    }

    const requestId = uid();

    personStorage.set(key, JSON.stringify({ ...more, what, requestId }));

    return requestId;
}

/** Forget the request id kept under `key`: only `requestId`'s, when given (a newer one stays). */
export function forgetRequest(key, requestId) {
    if (requestId === undefined ? keptRequest(key) : keptRequest(key)?.requestId === requestId) {
        personStorage.set(key, null);
    }
}

// ─── Sending ────────────────────────────────────────────────────────────

/**
 * How long a send goes on, in milliseconds. Tests shorten them.
 *
 * - `total`: from Send until it gives up and the box has its words back, to change or send again.
 * - `answer`: how long one try waits for the server's answer before the next goes, on a new connection. An Interrupt
 *   waits for the run to stop, and a message with images for those to be made ready, which can take a while.
 * - `waits`: the wait before each next try; the last one repeats.
 * - `shown`: how long a message the server took waits for its view before the line lets go: a view that stopped
 *   following (a connection lost just then) would hold it for good.
 */
export const sendLimits = {
    total: 90_000,
    answer: 30_000,
    waits: [1000, 2000, 4000, 8000],
    shown: 15_000,
};

/** How many of a view's newest rows are looked through for the message. */
const NEWEST = 40;
/** Each conversation's messages on their way, oldest first, by the conversation's id. */
const sends = new Map();

/** The view of conversation `id` in this tab: the session's place, or PiP's panel. */
function viewOf(id, state = store.state) {
    if (state.view.conversation?.id === id) {
        return state.view;
    }

    return state.pipView?.conversation?.id === id ? state.pipView : undefined;
}

/**
 * The message the server answered `took` for shows in `view`: waiting in its queue, as the row that names its
 * submission, or, when the answer says which entry it is, once the view has that entry. Only that message: entry ids
 * are not in a view's order (another session's rows, and what is written before a message, take ids too), so a newer
 * row says nothing about this one.
 */
function shown(view, took) {
    if ((view.inbox ?? []).some((item) => item.id === took.submissionId)) {
        return true;
    }

    if (took.entry !== undefined && view.entries.has(took.entry)) {
        return true;
    }

    return view.order
        .slice(-NEWEST)
        .some((id) => view.entries.get(id)?.submission === took.submissionId);
}

function drop(id, send) {
    const list = sends.get(id);

    if (!list?.includes(send)) {
        return;
    }

    clearTimeout(send.timer);

    if (list.length === 1) {
        sends.delete(id);
    } else {
        list.splice(list.indexOf(send), 1);
    }

    store.set({});
}

store.subscribe((state) => {
    for (const [id, list] of sends) {
        const view = viewOf(id, state);

        for (const send of view ? [...list] : []) {
            if (send.took !== undefined && shown(view, send.took)) {
                drop(id, send);
            }
        }
    }
});

/**
 * The oldest message on its way from conversation `id`, `{ started, error }`, or undefined. `error` says why its last
 * try did not go, while the next one waits or runs.
 */
export const sendStatus = (id) => sends.get(id)?.[0];

/** Whether the message sent to `id` as `requestId` is still on its way to the server: the person can cancel it. */
export const sendGoing = (id, requestId) =>
    sends
        .get(id)
        ?.some(
            (send) =>
                send.requestId === requestId &&
                send.took === undefined &&
                !send.stop.signal.aborted,
        ) ?? false;

/** Cancel the message sent to `id` as `requestId`, unless the server answered for it already (`submitMessage`). */
export function cancelSend(id, requestId) {
    for (const send of sends.get(id) ?? []) {
        if (send.requestId === requestId && send.took === undefined) {
            send.stop.abort();
        }
    }
}

/**
 * Whether a try that failed with `error` goes again: the server did not answer (no status, or 0, as `api` names a
 * connection that failed), or it says to come back.
 */
const again = (error) =>
    error?.status === undefined ||
    error.status === 0 ||
    error.status === 408 ||
    error.status === 429 ||
    (error.status >= 500 && error.status !== 501);

/** Wait `ms`, or less when the browser says the network is back, or the person cancelled the send (`stop`). */
const pause = (ms, stop) =>
    new Promise((resolve) => {
        const done = () => {
            clearTimeout(timer);
            removeEventListener("online", done);
            stop.removeEventListener("abort", done);
            resolve();
        };

        const timer = setTimeout(done, ms);

        addEventListener("online", done);
        stop.addEventListener("abort", done);
    });

/**
 * One try: the server's answer, or an error. One that hears nothing for `sendLimits.answer` is given up, and so is an
 * answer that does not say which submission it is (a page from something between here and the server): the server may
 * have the message, and the next try finds out. `stop` (the person cancelled the send) ends it too.
 */
async function once(id, body, left, stop) {
    const quiet = new AbortController();
    const end = () => quiet.abort();
    const timer = setTimeout(end, Math.max(1, Math.min(sendLimits.answer, left)));
    let answer;

    stop.addEventListener("abort", end);

    try {
        answer = await api(`c/${id}/submit`, body, { signal: quiet.signal });
    } catch (error) {
        throw quiet.signal.aborted ? new Error("the server did not answer") : error;
    } finally {
        clearTimeout(timer);
        stop.removeEventListener("abort", end);
    }

    if (typeof answer?.submissionId !== "number") {
        throw new Error("the answer could not be read");
    }

    return answer;
}

/**
 * Send `body` (`text`, `requestId`, and what else `/submit` takes) to conversation `id` as the person's message, and
 * resolve with the server's answer, `{ submissionId, status, entry }`. "Sending…" shows from now until the message
 * shows in the view.
 *
 * A try the server did not answer, or answered with "come back" (`again`), goes again by itself, each time as the same
 * `body` under its request id, so the message goes once however many tries reach the server. A refusal (the server
 * said why) rejects at once. After `sendLimits.total` it rejects too, and no try goes after that, however late a wait
 * ended: the box that sent it has its words still, and sent again with the same request id they go once.
 *
 * Each try says whose message it is (`person`, who is signed in now): the server takes none that comes after someone
 * else signed in on this browser, which would be a second message, theirs.
 *
 * Cancelled by the person (`cancelSend`) before the server answered, it resolves with undefined, and a notice says so.
 * A try that reached the server stays there: the message may show all the same, and its words, sent again unchanged,
 * are still that message.
 */
export async function submitMessage(id, body) {
    const send = { started: Date.now(), requestId: body.requestId, stop: new AbortController() };
    const stop = send.stop.signal;

    sends.set(id, [...(sends.get(id) ?? []), send]);
    store.set({});

    const until = send.started + sendLimits.total;
    const person = store.state.me?.id;
    const whole = typeof person === "string" ? { ...body, person } : body;

    /**
     * It ends here, with no answer: what the box that sent it is told. A try may have reached the server all the same,
     * so the notice does not say the message did not go.
     */
    const over = (error) => {
        drop(id, send);

        // The reason as a clause: some end with a full stop of their own.
        const why = (error.message ?? String(error)).replace(/[.\s]+$/, "");

        return new Error(
            `No answer came: ${why}. Your message may not have gone. It is back in its box; sent again as it is, it goes once.`,
        );
    };

    let answer;
    let failed;

    for (let tries = 0; answer === undefined && !stop.aborted; tries++) {
        // A wait can end long after its time (a tab put to sleep, a laptop closed): no try goes past the end.
        if (failed !== undefined && Date.now() >= until) {
            throw over(failed);
        }

        try {
            answer = await once(id, whole, until - Date.now(), stop);
        } catch (error) {
            const wait = sendLimits.waits[Math.min(tries, sendLimits.waits.length - 1)];

            if (stop.aborted) {
                break;
            }

            if (!again(error)) {
                drop(id, send);

                throw error;
            }

            if (Date.now() + wait >= until) {
                throw over(error);
            }

            failed = error;
            send.error = error.message ?? String(error);
            store.set({});
            await pause(wait, stop);
        }
    }

    if (answer === undefined) {
        drop(id, send);
        notify(
            "info",
            "Sending cancelled. If the server already has your message, it still shows.",
        );

        return undefined;
    }

    const took = {
        submissionId: answer.submissionId,
        ...(typeof answer.entry === "number" ? { entry: answer.entry } : {}),
    };
    const view = viewOf(id);

    // Answered already (a message sent again long after it went), or no view of it here to wait for.
    if (answer.status === "done" || answer.status === "unanswered" || !view || shown(view, took)) {
        drop(id, send);
    } else {
        delete send.error;
        send.took = took;
        send.timer = setTimeout(() => drop(id, send), sendLimits.shown);
        store.set({});
    }

    return answer;
}
