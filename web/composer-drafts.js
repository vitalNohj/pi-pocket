// The message box's drafts kept in the person's storage: long pastes as placeholders, Reply's quotes and quote strips,
// and uploaded files; and the sends on their way, each with its request id, and the queued messages taken back. The
// message box (composer.js) reads and writes them.
import { draftChanged } from "./composer-state.js";
import { personStorage } from "./person-storage.js";
import { forgetRequest, keptRequest as keptRequestOf, requestFor } from "./outbox.js";
import { drafts, notify, store, uid } from "./store.js";
import { fingerprint } from "./text-hash.js";
import { fileUrl } from "./ui.js";
import { movePieces, moveStrips } from "./quote-text.js";
import { actions } from "./store.js";

/** Pasted text this long goes into the box as a placeholder; the message goes out with the text in its place. */
export const PASTE_LINES = 20;
export const PASTE_CHARS = 2000;
/** Exactly as `pasteLabel` writes it: a looser match takes in the person's own words. */
export const PASTED = /\[Pasted text #(\d+) · \d+ (?:lines|characters)\]/g;

export function pasteLabel(n, value) {
    const lines = value.replace(/\n$/, "").split("\n").length;

    return `[Pasted text #${n} · ${lines > 1 ? `${lines} lines` : `${value.length} characters`}]`;
}

export function pasteTokens(text, pastes) {
    return [...text.matchAll(PASTED)]
        .filter((match) => pastes[match[1]] !== undefined)
        .map((match) => ({ start: match.index, end: match.index + match[0].length, n: match[1] }));
}

export function brokenPastes(text, pastes) {
    const whole = pasteTokens(text, pastes);

    return [...text.matchAll(/Pasted text #(\d+)/g)]
        .filter(
            (match) =>
                pastes[match[1]] !== undefined &&
                !whole.some(
                    (token) =>
                        (match.index > token.start && match.index < token.end) ||
                        (token.n === match[1] &&
                            text[match.index - 1] !== "[" &&
                            !text.slice(match.index + match[0].length).startsWith(" · ")),
                ),
        )
        .map((match) => match[1]);
}

const pasteKey = (id) => `pastes.${id ?? "home"}`;

/** Each conversation's pastes by number, kept with its draft so a reload keeps them. */
export function loadPastes(id) {
    try {
        return JSON.parse(personStorage.get(pasteKey(id)) ?? "{}");
    } catch {
        return {};
    }
}

/**
 * Each conversation's quotes put in its box, where each one is in the draft (`{ start, end, text }`): kept
 * with it, so that a reload still draws them and keeps each one a piece. A quote typed by hand is plain text.
 */
export function loadPieces(id) {
    try {
        const list = JSON.parse(personStorage.get(`quotes.${id ?? "home"}`) ?? "[]");

        return Array.isArray(list)
            ? list.filter(
                  (each) =>
                      Number.isInteger(each?.start) &&
                      Number.isInteger(each?.end) &&
                      typeof each?.text === "string",
              )
            : [];
    } catch {
        return [];
    }
}

export const savePieces = (id, pieces) =>
    personStorage.set(
        `quotes.${id ?? "home"}`,
        pieces.length === 0 ? null : JSON.stringify(pieces),
    );

/**
 * Each conversation's quote strips (Appearance → Separate), in order, kept with its draft. Old strips
 * were strings: those still read as quotes without a source. Returned strips also keep their place and Markdown.
 */
export function loadStrips(id) {
    try {
        const list = JSON.parse(personStorage.get(`quoteStrips.${id ?? "home"}`) ?? "[]");

        return Array.isArray(list)
            ? list.flatMap((each) => {
                  if (typeof each === "string") {
                      return [{ text: each }];
                  }

                  if (typeof each?.text !== "string") {
                      return [];
                  }

                  const { text, source, at, block } = each;
                  const sourced =
                      typeof source?.label === "string" && typeof source?.line === "string";
                  const placed = Number.isInteger(at) && at >= 0 && typeof block === "string";

                  return [
                      { text, ...(sourced ? { source } : {}), ...(placed ? { at, block } : {}) },
                  ];
              })
            : [];
    } catch {
        return [];
    }
}

export function saveStrips(id, strips) {
    personStorage.set(
        `quoteStrips.${id ?? "home"}`,
        strips.length === 0 ? null : JSON.stringify(strips),
    );
    draftChanged(id);
}

const attachedKey = (id) => `attached.${id ?? "home"}`;
let attachmentsStopped = false;

// The message box decoded these photos before it sent them. Keep just their dimensions
// for the transcript's first draw, not the photos or their object URLs.
const previewSizes = new Map();

export const previewSize = (path) => previewSizes.get(path);

export function rememberPreview({ dataset, naturalWidth, naturalHeight }) {
    if (!naturalWidth || !naturalHeight) {
        return;
    }

    previewSizes.set(dataset.upload, {
        "--photo-width": `${naturalWidth}px`,
        "--photo-ratio": naturalWidth / naturalHeight,
    });

    if (previewSizes.size > 24) {
        previewSizes.delete(previewSizes.keys().next().value);
    }
}

addEventListener("pocket:signedOut", () => {
    attachmentsStopped = true;
    previewSizes.clear();
});

/**
 * Each conversation's uploaded files, kept with its draft: the browser drops a tab in the background, or reloads it after
 * an update, and the files must still be there. A file still uploading is not kept: its upload ends with the page.
 */
export function loadAttached(id) {
    if (attachmentsStopped || !store.state.me?.id) {
        return [];
    }

    try {
        const list = JSON.parse(personStorage.get(attachedKey(id)) ?? "[]");

        return list.map(chipOf);
    } catch {
        return [];
    }
}

/** The box's chip of a file uploaded before. */
export const chipOf = (attachment) => ({
    key: uid(),
    name: attachment.name,
    size: attachment.size,
    state: "done",
    preview: /^image\/(?!heic|heif)/.test(attachment.mime ?? "")
        ? fileUrl(attachment.path, undefined, true)
        : null,
    attachment,
});

export function saveAttached(id, files) {
    if (attachmentsStopped || !store.state.me?.id) {
        return;
    }

    const list = files.filter((file) => file.state === "done").map((file) => file.attachment);

    personStorage.set(attachedKey(id), list.length === 0 ? null : JSON.stringify(list));
    draftChanged(id);
}

export function savePastes(id, pastes) {
    const saved = personStorage.set(
        pasteKey(id),
        Object.keys(pastes).length === 0 ? null : JSON.stringify(pastes),
    );

    if (!saved) {
        notify("warning", "This browser has no room to keep the paste after a reload.");
    }
}

/** The message with each paste's placeholder replaced by what was pasted. */
export const expandPastes = (text, pastes) =>
    text.replace(PASTED, (whole, n) => pastes[n] ?? whole);

/**
 * Each conversation's message (or command) on its way, by its id: `{ text, strips, files }`, the box's words (its
 * quotes in them), the passages of its quote strips, and the paths of the files that go. It lives here, not in the box: a box shown again meanwhile (another route, Alt+A
 * twice) holds it as on its way, and cannot send it twice. Its words and files stay in the draft until it went, and
 * meanwhile its words are all the draft holds: what comes for the box (an insert, a queued message taken back) waits
 * until it ended, so what leaves the draft once it went is only what went.
 */
export const onTheWay = new Map();
/** The boxes shown, each told when a message from its conversation went. */
export const sentListeners = new Set();
/** The held messages whose Edit is under way. */
export const takingBack = new Set();
/** How many messages were taken back (`keepBack`): a box looks for one when it grows. */
export let takenBack = 0;
/** The request ids of the sends that ended in this page (`endSend`). */
export const ended = new Set();

export const requestKey = (id) => `sendRequest.${id}`;
export const backKey = (id) => `takenBack.${id}`;

/** The messages of conversation `id` taken back that no box took yet, oldest first. */
export function keptBack(id) {
    try {
        const list = JSON.parse(personStorage.get(backKey(id)) ?? "[]");

        return Array.isArray(list) ? list : [];
    } catch {
        return [];
    }
}

/**
 * Keep `back`, a message taken back (`{ text, attachments, preserveText? }`), in the person's storage until a box of
 * `id` with no send on its way takes it. The box that asked can go meanwhile (another route, a session switch),
 * or the page reload. `preserveText` keeps a failed send card's text exact so an unchanged resend can reuse its id.
 * Taken back during a send
 * (`after`, its request id), it waits until that send ended: in this page, or elsewhere (another
 * tab, before a reload) once its request id is gone. Before, the words of the box may go again.
 */
export function keepBack(id, back, edited) {
    const after = onTheWay.get(id)?.requestId ?? null;
    const kept = {
        text: back.text,
        attachments: back.attachments,
        preserveText: back.preserveText,
        after,
        edited,
    };

    personStorage.set(backKey(id), JSON.stringify([...keptBack(id), kept]));
    takenBack += 1;
    store.set({});
}

/** The request id kept for conversation `id`'s box, `{ what, requestId }`, or null (`outbox.js`). */
export const keptRequest = (id) => keptRequestOf(requestKey(id));

/**
 * Start a send of `record` from conversation `id`'s box, with the request id of `message` (`record.requestId`; none for
 * a command that runs in the browser); null while one is on its way from there.
 */
export function beginSend(id, record, message) {
    if (onTheWay.has(id)) {
        return null;
    }

    record.requestId = message === null ? undefined : requestFor(requestKey(id), message);
    onTheWay.set(id, record);
    store.set({});

    return record;
}

/**
 * The send of `record` from `id` ended. Once it went, its words, pastes, and files leave the draft, and what was put in
 * meanwhile stays; if it did not go, the words and files are still there.
 */
export function endSend(id, record, went) {
    onTheWay.delete(id);
    ended.add(record.requestId);

    if (went) {
        leaveBox(id, record);
    }

    store.set({});
}

const sameStrip = (a, b) =>
    a?.text === b.text &&
    a.source?.line === b.source?.line &&
    a.source?.label === b.source?.label &&
    a.at === b.at &&
    a.block === b.block;

/** A provisional edit for each box, even if the tab shows another session meanwhile. Never saved before success. */
const queueEdits = new Map();

/** The provisional draft after an edit made before the server confirms the take-back. */
const moveBack = (draft, text, at) => ({
    text,
    at,
    pieces: movePieces(draft.text, text, at, draft.pieces),
    strips: moveStrips(draft.text, text, at, draft.strips),
});

/** What `record` holds leaves the box of conversation `id`: it went, or its card holds it (`sendCards`). */
function leaveBox(id, record) {
    // Its request id is done with in the box. A card keeps its own copy for retries.
    if (record.requestId !== undefined) {
        forgetRequest(requestKey(id), record.requestId);
    }

    // The draft held only what went, unless another tab wrote it since: that stays.
    if (drafts.get(id) === record.text) {
        drafts.set(id, "");
        savePastes(id, {});
    }

    // Its quote strips leave too; one put there meanwhile stays.
    const strips = loadStrips(id);
    const sentStrips = record.strips ?? [];

    if (sentStrips.every((strip, index) => sameStrip(strips[index], strip))) {
        saveStrips(id, strips.slice(sentStrips.length));
    }

    saveAttached(
        id,
        loadAttached(id).filter((file) => !record.files.includes(file.attachment.path)),
    );
    sentListeners.forEach((listener) => listener(id, record));
}

/**
 * The messages sent from here while Pi works, by conversation id, each a card in the queue from the tap until the
 * server's row for it is drawn (`handedOver`): `{ key, person, mode, text, attachments, inlineFiles, state }`. `key` is the
 * send's request id, which the server gives back on its sender's row (`request`) and, once the message left the queue,
 * in the view's `taken`. `state` is "sending", "slow" (no answer after `SLOW_SEND_MS`), "answered" (the server has it;
 * its row is on its way), or "failed". The ones the server may not have yet are kept in the person's storage too, each
 * under its own key (`saveCard`), so tabs that send in the same conversation do not write over each other's: a reload
 * sends them again with the same request id, which the server takes once.
 */
const sendCards = new Map();

const SLOW_SEND_MS = 3_000;

const cardsPrefix = (id) => `sendCard.${id}.`;

/** A request id as the server keeps it in a person's own one (`clientKey` in `src/server/requests.ts`). */
const serverKey = (requestId) => requestId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64);

/** Keep `card` of conversation `id` in the person's storage while the server may not have it; else drop it there. */
function saveCard(id, card, open = card.state !== "answered") {
    const { key, mode, text, attachments, inlineFiles, state, error, person } = card;

    personStorage.set(
        `${cardsPrefix(id)}${key}`,
        open
            ? JSON.stringify({
                  key,
                  mode,
                  text,
                  attachments,
                  inlineFiles,
                  ...(state === "failed" ? { state, error } : {}),
              })
            : null,
        person,
    );
}

/**
 * The cards conversation `id` kept in the person's storage, read once. One whose send was still open is sent again, as it
 * may not have gone; one that failed stays failed, for the person to Retry or Edit.
 */
function restoreCards(id) {
    // The person's storage is theirs only once they are known.
    const person = store.state.me?.id;

    if (sendCards.has(id) || person === undefined) {
        return;
    }

    const cards = personStorage.keys(cardsPrefix(id), person).flatMap((key) => {
        try {
            const card = JSON.parse(
                personStorage.get(`${cardsPrefix(id)}${key}`, person) ?? "null",
            );

            return typeof card?.key === "string" && typeof card.text === "string"
                ? [{ ...card, person }]
                : [];
        } catch {
            return [];
        }
    });

    sendCards.set(id, cards);
    // Read as a box draws: the sends start after it.
    queueMicrotask(() =>
        cards.filter((card) => card.state !== "failed").forEach((card) => void sendCard(id, card)),
    );
}

/** Send `card`'s message from conversation `id`, or again with the same request id: the server takes it once. */
async function sendCard(id, card) {
    clearTimeout(card.slow);
    card.state = "sending";
    card.error = undefined;
    // No answer for a while: the card says so, and stays.
    card.slow = setTimeout(() => {
        if (card.state === "sending") {
            card.state = "slow";
            store.set({});
        }
    }, SLOW_SEND_MS);
    saveCard(id, card);
    store.set({});

    try {
        const answer = await actions.submitTo(
            id,
            card.text,
            card.attachments ?? [],
            card.mode,
            card.inlineFiles === true,
            card.key,
            card.person,
        );

        card.state = "answered";
        card.submissionId = Number(answer.submissionId);
        // A view newer than this one that has no row for it shows where it went (`handedOver`).
        card.answeredView = store.state.view;
    } catch (error) {
        card.state = "failed";
        card.error = error?.message ?? String(error);
        notify("error", `Not sent: ${card.error}`);
    } finally {
        clearTimeout(card.slow);
        // One the view handed over meanwhile is the server's: it is not kept again.
        saveCard(id, card, card.state !== "answered" && sendCards.get(id)?.includes(card) === true);
        store.set({});
    }
}

/**
 * Whether the server's view of conversation `view` shows `card`'s message: its row in the queue, or, once it left the
 * queue, its key in `taken`, or for an answered send a newer view where Pi rests and no row is left for it (a restart
 * forgets `taken`). The card then gives way in the same render.
 */
function handedOver(card, view) {
    const key = serverKey(card.key);

    return (
        view.inbox.some(
            (item) =>
                item.request === key ||
                (card.submissionId !== undefined && item.id === card.submissionId),
        ) ||
        (view.taken ?? []).includes(key) ||
        (card.state === "answered" && card.answeredView !== view && !view.live.busy)
    );
}

/** The cards of conversation `id` to draw over `view`; the ones it handed over leave. */
function shownCards(id, view) {
    restoreCards(id);
    const cards = sendCards.get(id) ?? [];

    if (view.conversation?.id !== id) {
        return cards;
    }

    const shown = cards.filter((card) => !handedOver(card, view));

    if (shown.length !== cards.length) {
        for (const card of cards.filter((each) => !shown.includes(each))) {
            clearTimeout(card.slow);
            saveCard(id, card, false);
        }

        sendCards.set(id, shown);
    }

    return shown;
}

/**
 * Take a card that did not send back into the box (`keepBack`), as Edit does for a queued message. The server may have
 * it all the same (its answer was lost): the box keeps its request id for it (`requestFor`), so sent again unchanged it
 * goes once; changed, it is a new message.
 */
function editCard(id, card) {
    sendCards.set(
        id,
        (sendCards.get(id) ?? []).filter((each) => each !== card),
    );
    saveCard(id, card, false);
    const paths = (card.attachments ?? []).map((attachment) => attachment.path);

    personStorage.set(
        requestKey(id),
        JSON.stringify({
            what: fingerprint(JSON.stringify(["message", card.text, paths])),
            requestId: card.key,
        }),
    );
    keepBack(id, { text: card.text, attachments: card.attachments ?? [], preserveText: true });
}

export {
    attachmentsStopped,
    editCard,
    leaveBox,
    moveBack,
    queueEdits,
    restoreCards,
    sendCard,
    sendCards,
    shownCards,
};
