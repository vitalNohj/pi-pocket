// What tapping a message opens, in the copy sheet's layout (`copy.js`). Pi's reply: fork from it, to a computer, folder,
// and model of your choice; remember it; copy it. Your message: edit it at once and send it again in a new session,
// placed the same way; undo it when it is the last one; copy it. Each sheet offers only the action of what was tapped.
import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { parseAgentMessage } from "../agent-messages.js";
import { keepBack } from "../composer-drafts.js";
import { updateDraft } from "../copy-draft.js";
import {
    actions,
    attempt,
    canStart,
    canSteer,
    closeSheet,
    navigate,
    notify,
    openSheet,
    store,
    worktreeReleasedOf,
} from "../store.js";
import {
    copyText,
    html,
    Loader,
    plainText,
    replyText,
    Sheet,
    Spinner,
    writtenText,
} from "../ui.js";
import {
    choosePresentationMode,
    onPresentationMode,
    PRESENTATION_MODES,
    presentationMode,
    resendable,
} from "../entry-presentation.js";
import {
    CopyAction,
    copyReady,
    PlaceRows,
    placeOf,
    readyDraft,
    startCopy,
    useMainKey,
    usePlace,
} from "./copy.js";
import { KeepWarmCard } from "./keep-warm.js";
import { memoryAvailable } from "./memory.js";

/** What each mode is called where a person chooses it. */
const MODE_NAMES = { open: "Show", folded: "Fold", hidden: "Hide" };

// An unfinished edit of a message, kept for that message alone until it is sent (`OwnMessageSheet`): closing the sheet,
// or a session switch that unmounts it, loses nothing. Kept at input time, per person, session, and message.
const edits = new Map();

addEventListener("pocket:signedOut", () => edits.clear());

/**
 * How this browser shows inputs of one kind a module presents: as messages, folded to a line, or hidden until Find.
 * It changes every row of that kind in this browser.
 */
function PresentationChoice({ presentation }) {
    const kind = presentation.entryKind;
    const [mode, setMode] = useState(() => presentationMode(kind));

    useEffect(
        () =>
            onPresentationMode((changed, next) => {
                if (changed === kind) {
                    setMode(next);
                }
            }),
        [kind],
    );

    return html`<div class="setting wrap presented-choice" data-part="presented-choice">
        <div class="grow">
            <div class="small">Show inputs like this</div>
            <div class="muted small">
                Every “${presentation.label}” in this browser. Pi still reads them in full.
            </div>
        </div>
        <div class="segmented" role="group" aria-label=${`Show “${presentation.label}” inputs`}>
            ${PRESENTATION_MODES.map(
                (value) => html`<button
                    type="button"
                    class=${mode === value ? "on" : ""}
                    aria-pressed=${mode === value ? "true" : "false"}
                    onClick=${() => attempt(async () => choosePresentationMode(kind, value))}
                >
                    ${MODE_NAMES[value]}
                </button>`,
            )}
        </div>
    </div>`;
}

/** A message as the start of a lesson: one line, cut to a lesson's length. */
function lessonFrom(text) {
    const flat = text.replace(/\s+/g, " ").trim();

    return flat.length > 300 ? `${flat.slice(0, 299)}…` : flat;
}

/** The newest prompt, even if Pi's replies or a note came after it. */
function newestPrompt(view, history) {
    // Only pi.user entries project to user rows in this view.
    return (
        view.order.findLast((id) => view.entries.get(id)?.kind === "user") ??
        history?.findLast((entry) => entry.kind === "user")?.id
    );
}

/**
 * Whether Pi's answer to the newest prompt failed: its last reply after `entryId` ended in an error (the request did
 * not go through), or the run failed. Undo then reads as Retry: the same action, named for what the person wants.
 */
function answerFailed(view, entryId) {
    const at = view.order.indexOf(entryId);

    if (at === -1) {
        return false;
    }

    const reply = view.order
        .slice(at + 1)
        .map((id) => view.entries.get(id))
        .findLast((each) => each?.kind === "assistant");

    // A run can also fail with no answer that says so (its compaction failed, say): the session's row says it, and
    // the conversation shows its "Run failed" line.
    return (
        reply?.stopReason === "error" ||
        store.state.sessions.some(
            (each) => each.id === view.conversation.id && each.failed === true,
        )
    );
}

/**
 * Undo on the newest message to Pi (Retry when Pi's answer failed), for a person who may start sessions where the
 * session runs (this server, or its computer): `null` where it is not offered, else whether it reads Retry, and
 * `blocked`: why it cannot be pressed now. A blocked one shows greyed out with that reason under it, rather than not at
 * all, so nobody is left looking for it.
 */
function undoOffer(view, entry) {
    const { conversation } = view;

    if (
        !resendable(entry) ||
        !canStart(conversation.runner ?? null) ||
        (conversation.kind !== "session" && conversation.kind !== "subagent") ||
        newestPrompt(view, store.state.history) !== entry.id
    ) {
        return null;
    }

    return {
        retry: answerFailed(view, entry.id),
        // The server refuses the same: only sessions are copied, PiP's never.
        blocked:
            conversation.kind === "subagent"
                ? "Not in a subagent"
                : conversation.pip
                  ? "Not in PiP"
                  : view.live.busy || view.live.compactions?.length
                    ? "Pi is working"
                    : // Stopped with messages held in the queue: an undo would drop them.
                      view.inbox.length > 0
                      ? "A message is queued"
                      : undefined,
    };
}

/** An undo on its way: a second tap waits for it. */
let undoing = false;

/**
 * Open a copy of the session without its last message `entryId`, archive the session, and put the message back in the
 * box. A second tap while the first is on its way does nothing.
 */
const undo = (entryId, retry = false) => {
    if (undoing) {
        return;
    }

    undoing = true;
    attempt(async () => {
        const { id, text, attachments, attachmentsOmitted } = await actions.undo(entryId);

        navigate(id);
        keepBack(id, { text, attachments });
        notify(
            "info",
            retry
                ? "Your message is back in the box to send again. The original is archived."
                : "Undid your last message. The original is archived.",
        );

        if (attachmentsOmitted) {
            notify("warning", "Some attachments could not be restored.");
        }
    }).finally(() => {
        undoing = false;
    });
};

/** A small action under the main button: a link-like button with an optional hint. */
const Minor = ({ label, hint, run, disabled = false }) => html`<button
    type="button"
    class="copy-minor"
    aria-label=${label}
    title=${hint}
    disabled=${disabled}
    onClick=${run}
>
    <span>${label}</span>
    ${hint && html`<span class="copy-minor-hint">${hint}</span>`}
</button>`;

/** Copy `text` and close the sheet. */
const copyAndClose = (text) => {
    closeSheet();
    copyText(text).then(
        () => notify("info", "Copied."),
        () => notify("error", "Could not copy."),
    );
};

/** What can be done with one message: Pi's reply (`ReplySheet`), or a message to Pi (`OwnMessageSheet`). */
export function MessageSheet({ entryId }) {
    const { view } = store.state;
    const entry =
        view.entries.get(entryId) ?? store.state.history?.find((each) => each.id === entryId);
    // A presented input the view clipped: its whole text, for Copy, Remember, and sending again.
    const [whole, setWhole] = useState(undefined);
    // Whether asking for it failed, and how many times it was asked for: "Try again" asks once more.
    const [failed, setFailed] = useState(false);
    const [attempt, setAttempt] = useState(0);
    const clipped = entry?.kind === "user" && entry.presentation?.clipped !== undefined;

    useEffect(() => {
        if (!clipped) {
            return;
        }

        let gone = false;

        setFailed(false);
        actions.fullEntry(entryId).then(
            (full) => {
                if (gone) {
                    return;
                }

                if (full?.kind === "user") {
                    setWhole({ written: writtenText(full), raw: full.text });
                } else {
                    setFailed(true);
                }
            },
            () => {
                if (!gone) {
                    setFailed(true);
                }
            },
        );

        return () => {
            gone = true;
        };
    }, [entryId, clipped, attempt]);

    if (entry?.kind !== "user" && entry?.kind !== "assistant") {
        return html`<${Sheet} title="Message" size="dialog" onClose=${closeSheet}>
            <p class="muted">This message is not here anymore.</p>
        <//>`;
    }

    // Only sessions have copies, and not one whose worktree was released: its folder is gone. The place rows decide
    // where this person may start one.
    const released = Boolean(worktreeReleasedOf(store.state.conversationId));
    const canBranch = view.conversation?.kind === "session" && !released;

    if (entry.kind === "assistant") {
        return html`<${ReplySheet} entry=${entry} canBranch=${canBranch} released=${released} />`;
    }

    // What an agent or the app sent shows as a card; here is the exact text Pi received.
    const fromAgent =
        parseAgentMessage({
            text: entry.text,
            written: writtenText(entry),
            named: entry.from !== undefined,
            authored: view.authors?.[entry.id] !== undefined,
        }) !== null;

    if (fromAgent) {
        return html`<${RawSheet}
            entry=${entry}
            text=${whole?.raw ?? entry.text}
            waiting=${clipped && whole === undefined}
            failed=${failed}
            retry=${() => setAttempt((count) => count + 1)}
        />`;
    }

    return html`<${OwnMessageSheet}
        entry=${entry}
        canBranch=${canBranch}
        released=${released}
        text=${whole?.written ?? writtenText(entry)}
        waiting=${clipped && whole === undefined}
    />`;
}

/**
 * Show raw, on a message from an agent or the app: the whole text exactly as Pi received it, its marker, envelope, and
 * tags too, in a box of its own that scrolls, with how long it is, and Copy. A clipped one shows only once its whole
 * text came; when asking for it failed, it says so, with Try again, and never shows the clipped text as the whole.
 */
function RawSheet({ entry, text, waiting, failed, retry }) {
    const lines = text.split("\n").length;
    const size = `${text.length.toLocaleString()} characters · ${lines.toLocaleString()} ${lines === 1 ? "line" : "lines"}`;

    return html`<${Sheet}
        title="As Pi received it"
        onClose=${closeSheet}
        className="copy-sheet raw-sheet"
        actions=${!waiting && html`<span class="raw-size" data-part="raw-size">${size}</span>`}
    >
        ${
            waiting && failed
                ? html`<div class="error-box raw-failed" data-part="raw-failed" role="alert">
                      <span>The whole text could not be loaded.</span>
                      <button class="button small" onClick=${retry}>Try again</button>
                  </div>`
                : waiting
                  ? html`<${Loader} label="Loading the whole text" />`
                  : html`<pre class="raw-text" data-part="raw-text" tabindex="0">${text}</pre>`
        }
        ${entry.presentation && html`<${PresentationChoice} presentation=${entry.presentation} />`}
        <div class="copy-minors">
            ${
                !waiting &&
                text.trim() !== "" &&
                html`<${Minor} label="Copy text" hint="All of it" run=${() => copyAndClose(text)} />`
            }
        </div>
    <//>`;
}

/** Pi's reply: a short preview, fork from here with its place rows, then Remember and Copy. */
function ReplySheet({ entry, canBranch, released = false }) {
    const { view } = store.state;
    const sessionId = view.conversation.id;
    const text = replyText(entry);
    // Markup alone (a lone rule, an empty heading) is no words either.
    const empty = plainText(text).trim() === "";
    const { draft, choices } = usePlace(sessionId, `reply:${sessionId}:${entry.id}`, {
        enabled: canBranch,
    });
    const [busy, setBusy] = useState(false);
    const go = useCallback(() => {
        const now = readyDraft(draft);

        if (!canBranch || busy || !now) {
            return;
        }

        setBusy(true);
        startCopy(
            (signal) => actions.fork(entry.id, { place: placeOf(now) }, signal),
            "Opened the fork. The original is unchanged.",
        ).finally(() => setBusy(false));
    }, [canBranch, busy, draft, entry.id]);

    useMainKey("message", go);

    return html`<${Sheet} title="Reply" size="dialog" onClose=${closeSheet} className="copy-sheet">
        <div class="copy-what copy-preview">${empty ? "(no text)" : plainText(text)}</div>
        ${
            released &&
            html`<p class="muted small copy-asks">
                Worktree released. Start a new session or worker to continue.
            </p>`
        }
        ${
            canBranch &&
            html`<${PlaceRows} sessionId=${sessionId} draft=${draft} choices=${choices} verb="Fork" />
                <${CopyAction}
                    label=${busy ? html`<${Spinner} hidden /> Opening the fork…` : "Fork from here"}
                    choices=${choices}
                    disabled=${busy || !copyReady(draft)}
                    onClick=${go}
                >
                    A new session with everything up to this reply. The original stays as it is.
                <//>`
        }
        <div class="copy-minors">
            ${
                memoryAvailable() &&
                canSteer() &&
                !empty &&
                html`<${Minor}
                    label="Remember…"
                    hint="Opens Memory with this reply as a draft lesson"
                    run=${() => openSheet({ type: "memory", draft: lessonFrom(text) })}
                />`
            }
            ${!empty && html`<${Minor} label="Copy text" hint="As Markdown" run=${() => copyAndClose(text)} />`}
            <${KeepWarmCard} />
        </div>
    <//>`;
}

/**
 * A message to Pi: its text, editable at once, send it again in a new session with its place rows, then Copy. An input
 * a module stored as its own kind is shown and copied, never sent again.
 */
function OwnMessageSheet({ entry, canBranch, released = false, text, waiting }) {
    const { view } = store.state;
    const sessionId = view.conversation.id;
    const again = canBranch && resendable(entry) && !waiting;
    const offer = undoOffer(view, entry);
    // A message of files alone has no words: there is nothing to copy.
    const filesAlone = text.trim() === "";
    const key = `${store.state.me?.id}:${sessionId}:${entry.id}`;
    // An edit kept from before, while the message it edits is still the same.
    const kept = edits.get(key);
    const { draft, choices } = usePlace(sessionId, `message:${sessionId}:${entry.id}`, {
        enabled: again,
        extra: () => ({ text: kept?.source === text ? kept.value : null }),
    });
    // The text as the person has it now: the original until they type (or until its whole text comes).
    const written = draft.text ?? text;
    const edited = draft.text !== null && draft.text !== text;
    const [busy, setBusy] = useState(false);
    const field = useRef(null);
    const go = useCallback(() => {
        const now = readyDraft(draft);
        const outgoing = now?.text ?? text;

        if (!again || busy || !now || outgoing.trim() === "") {
            return;
        }

        setBusy(true);
        startCopy(async (signal) => {
            const created = await actions.resend(
                entry.id,
                {
                    ...(outgoing === text ? {} : { text: outgoing }),
                    place: placeOf(now),
                },
                signal,
            );

            if (created) {
                edits.delete(key);
            }

            return created;
        }, "Opened the new session. The original is unchanged.").finally(() => setBusy(false));
    }, [again, busy, draft, entry.id, key, text]);

    useMainKey("message", go);

    return html`<${Sheet}
        title="Your message"
        size="dialog"
        onClose=${closeSheet}
        className="copy-sheet"
    >
        ${
            again && choices.length > 0
                ? html`<textarea
                      ref=${field}
                      class="copy-text"
                      rows="5"
                      aria-label="Your message"
                      placeholder=${filesAlone ? "(attachments only)" : ""}
                      value=${written}
                      disabled=${busy}
                      onInput=${(event) => {
                          const value = event.currentTarget.value;

                          if (value === text) {
                              edits.delete(key);
                          } else {
                              edits.set(key, { source: text, value });
                          }

                          updateDraft({ text: value });
                      }}
                  ></textarea>`
                : html`<div class="copy-what copy-preview">
                      ${filesAlone ? "(attachments)" : waiting ? "…" : text}
                  </div>`
        }
        ${entry.presentation && html`<${PresentationChoice} presentation=${entry.presentation} />`}
        ${
            released &&
            html`<p class="muted small copy-asks">
                Worktree released. Start a new session or worker to continue.
            </p>`
        }
        ${
            again &&
            html`<${PlaceRows} sessionId=${sessionId} draft=${draft} choices=${choices} verb="Send again" />
                <${CopyAction}
                    label=${
                        busy
                            ? html`<${Spinner} hidden /> Opening new session…`
                            : edited
                              ? "Send edited in a new session"
                              : "Send again in a new session"
                    }
                    choices=${choices}
                    disabled=${busy || !copyReady(draft) || written.trim() === ""}
                    onClick=${go}
                >
                    Pi gets ${edited ? "the edited" : "this"} message in a new session that forks just before the
                    original. The original stays as it is.
                <//>`
        }
        <div class="copy-minors">
            ${
                offer &&
                html`<${Minor}
                    label=${offer.retry ? "Retry" : "Undo"}
                    hint=${offer.blocked ?? (offer.retry ? "Unsend and try again" : "Unsend and edit")}
                    disabled=${offer.blocked !== undefined}
                    run=${() => undo(entry.id, offer.retry)}
                />`
            }
            ${!filesAlone && !waiting && html`<${Minor} label="Copy text" hint="As written" run=${() => copyAndClose(text)} />`}
        </div>
    <//>`;
}
