// "Sending…" in the status line: from Send until the message shows in its conversation's history or queue.
import { store } from "./store.js";

/** How long a message the server took can wait for its view before the line lets go: it is safe on the server. */
const SHOWN_MS = 10_000;
/** Each conversation's message on its way, by the conversation's id. */
const sends = new Map();

/** The view of conversation `id` in this tab: the session's place, or PiP's panel. */
function viewOf(id, state = store.state) {
    if (state.view.conversation?.id === id) {
        return state.view;
    }

    return state.pipView?.conversation?.id === id ? state.pipView : undefined;
}

/** The message `send` took shows: in the queue by its id, or as a person's message after what the view had at Send. */
function shown(view, send) {
    if ((view.inbox ?? []).some((item) => item.id === send.submissionId)) {
        return true;
    }

    const from = send.last === undefined ? 0 : view.order.lastIndexOf(send.last) + 1;

    return view.order.slice(from).some((id) => view.entries.get(id)?.kind === "user");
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

        if (view && shown(view, send)) {
            drop(id, send);
        }
    }
});

/** The message on its way from conversation `id`, `{ started }`, or undefined. */
export const sendStatus = (id) => sends.get(id);

/** A message from conversation `id` starts on its way. Give what this returns to `sendEnded`. */
export function sendStarted(id) {
    const previous = sends.get(id);

    if (previous) {
        clearTimeout(previous.timer);
    }

    const send = { started: Date.now(), last: viewOf(id)?.order.at(-1) };

    sends.set(id, send);
    store.set({});

    return send;
}

/**
 * The server answered `send`: with `submissionId` it took the message, and the line stays until it shows (or for
 * `SHOWN_MS`); without, it did not, and the line goes at once.
 */
export function sendEnded(id, send, submissionId) {
    if (sends.get(id) !== send) {
        return;
    }

    if (typeof submissionId !== "number") {
        drop(id, send);

        return;
    }

    send.submissionId = submissionId;
    send.timer = setTimeout(() => drop(id, send), SHOWN_MS);

    const view = viewOf(id);

    if (!view || shown(view, send)) {
        drop(id, send);
    }
}
