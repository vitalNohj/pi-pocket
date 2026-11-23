// A person's message on its way, for both message boxes (the session's and PiP's): the request id a retry goes with,
// the send itself, and "Sending…" in the status line from Send until the message shows in its conversation's view.
import { personStorage } from "./person-storage.js";
import { api, store, uid } from "./store.js";
import { fingerprint } from "./text-hash.js";

// ─── Request ids ────────────────────────────────────────────────────────

/** The request id kept under `key` (a box's), `{ what, requestId }`, or null. */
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
 * nothing, so the same id goes as new.
 */
export function requestFor(key, message) {
    const what = fingerprint(JSON.stringify(message));
    const kept = keptRequest(key);

    if (kept?.what === what) {
        return kept.requestId;
    }

    const requestId = uid();

    personStorage.set(key, JSON.stringify({ what, requestId }));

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
 * How long a message the server took can wait for its view before the line lets go. Its row names its submission only
 * when the server saw it placed: one placed before the server started again does not.
 */
const SHOWN_MS = 15_000;
/**
 * How long a send waits for the server's answer before it lets the box go, so the words can be sent again (under the
 * same request id, so they go once). An Interrupt waits for the run to stop, which can take a while.
 */
const ANSWER_MS = 90_000;
/** How many of a view's newest rows are looked through for the message. */
const NEWEST = 40;
/** Each conversation's message on its way, by the conversation's id. */
const sends = new Map();

/** The view of conversation `id` in this tab: the session's place, or PiP's panel. */
function viewOf(id, state = store.state) {
    if (state.view.conversation?.id === id) {
        return state.view;
    }

    return state.pipView?.conversation?.id === id ? state.pipView : undefined;
}

/** Submission `submissionId` shows in `view`: waiting in its queue, or as the person's message that names it. */
function shown(view, submissionId) {
    if ((view.inbox ?? []).some((item) => item.id === submissionId)) {
        return true;
    }

    return view.order
        .slice(-NEWEST)
        .some((id) => view.entries.get(id)?.submission === submissionId);
}

function drop(id, send) {
    if (sends.get(id) === send) {
        clearTimeout(send.timer);
        sends.delete(id);
        store.set({});
    }
}

store.subscribe((state) => {
    for (const [id, send] of sends) {
        const view = send.submissionId === undefined ? undefined : viewOf(id, state);

        if (view && shown(view, send.submissionId)) {
            drop(id, send);
        }
    }
});

/** The message on its way from conversation `id`, `{ started }`, or undefined. */
export const sendStatus = (id) => sends.get(id);

/**
 * Send `body` (`text`, `requestId`, and what else `/submit` takes) to conversation `id` as the person's message, and
 * resolve with the server's answer, `{ submissionId }`. "Sending…" shows from now until the message shows in the view.
 * Rejects when it did not go, or the answer does not say it went: sent again with the same request id, it goes once.
 */
export async function submitMessage(id, body) {
    const previous = sends.get(id);

    clearTimeout(previous?.timer);
    const send = { started: Date.now() };

    sends.set(id, send);
    store.set({});

    let answer;

    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), ANSWER_MS);

    try {
        answer = await api(`c/${id}/submit`, body, { signal: timeout.signal });
    } catch (error) {
        drop(id, send);

        throw timeout.signal.aborted
            ? new Error("No answer came from the server. Send it again: it goes once.")
            : error;
    } finally {
        clearTimeout(timer);
    }

    if (typeof answer?.submissionId !== "number") {
        drop(id, send);

        throw new Error("The answer could not be read. Send it again: it goes once.");
    }

    if (sends.get(id) === send) {
        const view = viewOf(id);

        if (!view || shown(view, answer.submissionId)) {
            drop(id, send);
        } else {
            send.submissionId = answer.submissionId;
            send.timer = setTimeout(() => drop(id, send), SHOWN_MS);
        }
    }

    return answer;
}
