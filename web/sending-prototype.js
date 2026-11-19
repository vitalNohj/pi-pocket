// Throwaway, loopback-only preview. Keep the draft until the scratch app shows the send.
import htm from "htm";
import { h } from "preact";

const html = htm.bind(h);
const query = new URLSearchParams(location.search);

export const sendingPrototype =
    location.hostname === "127.0.0.9" && query.get("prototype") === "sending";
const sends = new Map();

if (sendingPrototype) {
    const css = document.createElement("link");

    css.rel = "stylesheet";
    css.href = "/sending-prototype.css";
    document.head.append(css);
}

const viewsOf = (state, id) =>
    [state.view, state.pipView].filter((view) => view.conversation?.id === id);

const refusal = (error) =>
    new Response(JSON.stringify({ error }), {
        status: 409,
        headers: { "Content-Type": "application/json" },
    });

/** The scratch server has one sender. A release needs the exact link from submission to stored entry. */
function shownIn(view, request, submission) {
    if (view.inbox.some((item) => Number(item.id) === Number(submission))) {
        return true;
    }

    for (let i = view.order.length - 1; i >= 0; i--) {
        const id = view.order[i];

        if (id <= request.after) {
            break;
        }

        if (view.entries.get(id)?.kind === "user" && view.authors?.[id] === request.person) {
            return true;
        }
    }

    return false;
}

function waitForHistory(store, id, request, submission) {
    return new Promise((resolve) => {
        const check = (state) => {
            if (
                state.me?.id !== request.person ||
                viewsOf(state, id).some((view) => shownIn(view, request, submission))
            ) {
                stop();
                resolve();
            }
        };

        const stop = store.subscribe(check);

        check(store.state);
    });
}

/** Hold the POST for Deliver or Refuse. Keep the composer locked until the view shows the accepted send. */
export async function previewFetch(path, body, init, store) {
    const match = /^c\/(\d+)\/submit$/.exec(path);

    if (!match || typeof body?.text !== "string") {
        return fetch(`/api/${path}`, init);
    }

    const id = Number(match[1]);
    const { state } = store;

    if (sends.has(id)) {
        return refusal("Preview: this conversation already has a send on its way.");
    }

    const request = {
        person: state.me?.id,
        after: Math.max(0, ...viewsOf(state, id).map((view) => view.order.at(-1) ?? 0)),
        label: "Sending…",
    };
    const hold = new Promise((resolve) => {
        request.release = resolve;
    });

    sends.set(id, request);
    store.set({});

    try {
        const deliver = await hold;

        request.release = undefined;
        store.set({});

        if (!deliver || store.state.me?.id !== request.person) {
            return refusal("Preview: the message was not sent.");
        }

        const response = await fetch(`/api/${path}`, init);

        if (response.ok) {
            const { submissionId } = await response.clone().json();

            if (submissionId !== undefined) {
                request.label = "Updating history…";
                store.set({});
                await waitForHistory(store, id, request, submissionId);
            }
        }

        return response;
    } finally {
        sends.delete(id);
        store.set({});
    }
}

export function SendingStatus({ id, person }) {
    const request = sends.get(id);
    const label = request?.person === person ? request?.label : undefined;

    return html`<span class="sending-demo-status" role="status">${label}</span>`;
}

/** Preview controls; these never appear in the real app. */
export function SendingControls({ person }) {
    const waiting = [...sends.values()].find(
        (request) => request.release && request.person === person,
    );

    return html`<aside class="sending-demo-controls" aria-label="Send preview controls">
        <span class="sending-demo-tag">Preview</span>
        ${
            waiting
                ? html`<div class="sending-demo-actions">
                      <button type="button" onClick=${() => waiting.release(false)}>Refuse</button>
                      <button type="button" onClick=${() => waiting.release(true)}>Deliver</button>
                  </div>`
                : html`<span class="sending-demo-hint">Sends are held for the preview</span>`
        }
    </aside>`;
}
