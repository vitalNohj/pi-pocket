// Commands to the server (`actions`), and the earlier entries of a session's transcript as it shows them.
import { store, uid } from "./store-state.js";
import { api, ApiError, changingAccount } from "./api-client.js";
import { isLoaded, loadedFrom } from "./view-merge.js";
import { directLoads } from "./people-state.js";
import { viewStale } from "./view-cache.js";
import { connect, signingOut } from "./store.js";
import { sameJson } from "./view-merge.js";

const current = () => store.state.conversationId;

/**
 * A send's answer, which names what the send made (`key`). One that does not was not the server's, or was cut short:
 * an error with no status, as for no answer, since what came of the send is not known.
 */
const answered = (key) => (answer) => {
    if (answer?.[key] === undefined) {
        throw new ApiError(undefined, "The answer could not be read. Send it again: it goes once.");
    }

    return answer;
};

export const actions = {
    /**
     * Send `text` to the open session at once, for a button that sends words of its own (Continue and Retry under a
     * turn that stopped). The message box keeps its words until its send goes through `outbox.js` or moves to a card.
     * `inlineFiles`: the files the message mentions with @ go along with it.
     */
    submit: (text, attachments, mode, inlineFiles = false, requestId = uid()) =>
        actions.submitTo(current(), text, attachments, mode, inlineFiles, requestId),
    /** `submit` to conversation `id`. A send card names its person on every try, as the outbox does. */
    submitTo: (id, text, attachments, mode, inlineFiles, requestId, person) =>
        api(`c/${id}/submit`, {
            text,
            attachments,
            mode,
            requestId,
            ...(person === undefined ? {} : { person }),
            ...(inlineFiles ? { inlineFiles } : {}),
        }).then(answered("submissionId")),
    continueTurn: () =>
        api(`c/${current()}/continue`, { requestId: uid() }).then(answered("submissionId")),
    /** Run a command in the session's folder (`!`); `context: false` keeps it from Pi (`!!`). */
    shell: (command, context, requestId = uid()) =>
        api(`c/${current()}/shell`, { command, context, requestId }).then(answered("taskId")),
    stopShell: (taskId) => api(`c/${current()}/shell/${taskId}/stop`, {}),
    /** Run an extension's command; sending the same request id again finds the first run. */
    extensionCommand: (commandId, args, requestId = uid()) =>
        api(`c/${current()}/extension-commands`, { commandId, args, requestId }).then(
            answered("taskId"),
        ),
    /** A file or folder for the viewer. */
    view: (path) => api(`c/${current()}/view?path=${encodeURIComponent(path)}`),
    /** The file a path in a message means: as `view`, or the files that may be it, or the nearest folder. */
    findFile: (path) => api(`c/${current()}/view?find=1&path=${encodeURIComponent(path)}`),
    /** What changed in the session's folder: git's uncommitted changes, and Pi's edits. */
    changes: (id = current()) => api(`c/${id}/changes`),
    changesForResults: (id, batch) => api(`c/${id}/changes/paths`, batch),
    branches: () => api(`c/${current()}/branches`),
    switchBranch: (target) => api(`c/${current()}/branch`, target),
    /** Undo the uncommitted changes to one file. */
    revert: (path) => api(`c/${current()}/changes/revert`, { path }),
    abort: (id = current()) => api(`c/${id}/abort`, {}),
    /** Move a run that waits for a Codex limit to another signed-in account, on the same model. */
    useNextAccount: (id = current()) => api(`c/${id}/limit/next-account`, {}),
    /** Send the request of a run that waits for its provider's limit now, not at its time. */
    retryLimit: (id = current()) => api(`c/${id}/limit/retry`, {}),
    /** Sending the same request id again finds the first message instead of posting a second. */
    chat: (text, quote, requestId = uid()) =>
        api(`c/${current()}/chat`, {
            text,
            requestId,
            ...(quote ? { quote: { entryId: quote.entryId } } : {}),
        }),
    projectChat: (id, text, requestId = uid()) =>
        api(`sessions/${id}/project-chat`, { text, requestId }),
    /** Write to `person` in the chat between the two of us. */
    direct: (person, text) =>
        api(`users/${encodeURIComponent(person)}/chat`, { text, requestId: uid() }),
    /**
     * Load the chat with `person`: what the server has replaces what this tab had, with the messages that came as events
     * while it was asked, which the answer may not have. Only the newest load of a chat counts: true once its thread is
     * the one kept, false for a load that a newer one overtook.
     */
    loadDirect: async (person) => {
        const since = [];

        directLoads.set(person, since);

        try {
            const { messages } = await api(`users/${encodeURIComponent(person)}/chat`);

            if (directLoads.get(person) !== since) {
                return false;
            }

            const known = new Set(messages.map((message) => message.id));
            const thread = [...messages];

            for (const message of since) {
                if (!known.has(message.id)) {
                    known.add(message.id);
                    thread.push(message);
                }
            }

            // The server keeps the newest 1000 of a thread, and so does this tab.
            store.set((state) => ({
                directs: { ...state.directs, [person]: thread.slice(-1000) },
            }));

            return true;
        } finally {
            if (directLoads.get(person) === since) {
                directLoads.delete(person);
            }
        }
    },
    /** Everything `person` wrote to me counts as read, on every device. */
    readDirect: (person) => api(`users/${encodeURIComponent(person)}/chat/read`, {}),
    react: (entryId, emoji) => api(`c/${current()}/react`, { entryId, emoji }),
    pin: (target) => api(`c/${current()}/pin`, target),
    saveNotes: (text, rev) => api(`c/${current()}/notes`, { text, rev }),
    turns: (action, to) => api(`c/${current()}/turns`, { action, ...(to ? { to } : {}) }),
    setAccess: (userId, patch) => api(`users/${encodeURIComponent(userId)}`, patch),
    withdraw: (item) =>
        actOnQueued(
            item,
            { label: "Withdrawing...", hideOnSuccess: true },
            async (id, submissionId, signal) => {
                const answer = await api(`c/${id}/withdraw`, { submissionId }, { signal });
                const result = answer?.result;

                // True: the server withdrew it. Nothing comes back when the card was busy or no longer there.
                if (result === "aborted") {
                    return true;
                }

                if (result === "already_placed" || result === "settled" || result === "not_found") {
                    throw new ApiError(409, "That message is no longer waiting.");
                }

                throw new ApiError(
                    undefined,
                    "The server did not confirm the withdrawal. Check the queue.",
                );
            },
        ),
    /** Move one's own queued message to "steer" or "followUp", or send it now with "interrupt". */
    move: (itemOrId, mode) =>
        actOnQueued(
            typeof itemOrId === "object"
                ? itemOrId
                : store.state.view.inbox.find((item) => item.id === itemOrId),
            mode === "interrupt" ? { sending: true } : { mode },
            async (id, submissionId, signal) => {
                const result = await api(`c/${id}/move`, { submissionId, mode }, { signal });

                if (result?.ok !== true) {
                    throw new ApiError(
                        undefined,
                        "The server did not confirm the move. Check the queue.",
                    );
                }

                return result;
            },
        ),
    editQueued: (item) =>
        actOnQueued(
            item,
            { hidden: item.draft !== undefined, label: "Taking back...", hideOnSuccess: true },
            async (id, submissionId, signal) => {
                const back = await api(`c/${id}/edit-queued`, { submissionId }, { signal });

                if (typeof back?.text !== "string" || !Array.isArray(back.attachments)) {
                    throw new ApiError(
                        undefined,
                        "The server did not return the message. Check the queue.",
                    );
                }

                return back;
            },
        ),
    /** What a Stop held: send them all, or drop one or take it back into the box, by its key. */
    sendHeld: () => api(`c/${current()}/held`, { action: "send" }),
    dropHeld: (key) => api(`c/${current()}/held`, { action: "drop", key }),
    editHeld: (key, id = current()) => api(`c/${id}/held`, { action: "edit", key }),
    configure: (change) => api(`c/${current()}/configure`, change),
    /** The owner's model and thinking level for new sessions, `{ provider, modelId, thinkingLevel }`; null clears it. */
    setDefaultModel: (choice) => api("settings", { defaultModel: choice }),
    setWorktreesEnabled: (worktreesEnabled) => api("settings", { worktreesEnabled }),
    setWorktreeCleanupOnComplete: (worktreeCleanupOnComplete) =>
        api("settings", { worktreeCleanupOnComplete }),
    setWorktreeCleanupDelayHours: (worktreeCleanupDelayHours) =>
        api("settings", { worktreeCleanupDelayHours }),
    compact: (instructions) => api(`c/${current()}/compact`, { instructions }),
    reset: (note) => api(`c/${current()}/reset`, { note }),
    setInstructions: (text) => api(`c/${current()}/instructions`, { text }),
    /**
     * A new session with this one's history through `entryId`; `place`, where it runs and with which model
     * (`commands.ts` `CopyPlaceRequest`), absent: as this one does.
     */
    fork: (entryId, { worktree = false, place } = {}, signal) =>
        api(
            `c/${current()}/fork`,
            {
                entryId,
                ...(worktree ? { worktree } : {}),
                ...(place ? { place } : {}),
            },
            { signal },
        ),
    /** A new session with all of session `id`'s history, run as `place` says. */
    forkSession: (id, place, signal) => api(`c/${id}/fork`, place ? { place } : {}, { signal }),
    /** Open a copy without the last message; archive this session and return the message as a draft. */
    undo: (entryId) => api(`sessions/${current()}/undo`, { entryId }),
    /**
     * Send a message to Pi again in a fork that ends just before it: `{ text }` edits it, `{ model }` picks another
     * model, `{ place }` where it runs and with which model and thinking level.
     */
    resend: (entryId, { place, ...change } = {}, signal) =>
        api(
            `c/${current()}/resend`,
            { entryId, ...change, ...(place ? { place } : {}) },
            { signal },
        ),
    setPlan: (on) => api(`c/${current()}/plan`, { on }),
    setOtherComputers: (id, on) => api(`c/${id}/other-computers`, { on }),
    approvePlan: (id, revision) => api(`c/${id}/plan`, { approve: true, ...revision }),
    prompts: () => api(`c/${current()}/prompts`),
    trust: () => api(`c/${current()}/trust`),
    /** `trust`, `trust-parent`, or `distrust`, as Pi's `/trust` offers them. */
    setTrust: (choice) => api(`c/${current()}/trust`, { choice }),
    /** Tell who is in charge of the session's computer that its project waits for their decision: once for a project. */
    askTrust: () => api(`c/${current()}/trust`, { ask: true }),
    /** Pi's sessions from the terminal on this machine; one of them to look at; and one continued as a new session. */
    piSessions: (query = "", runner) =>
        api(`pi-sessions?${new URLSearchParams({ q: query, ...(runner ? { runner } : {}) })}`),
    piSession: (path, runner, signal) =>
        api(
            `pi-sessions/preview?${new URLSearchParams({ path, ...(runner ? { runner } : {}) })}`,
            undefined,
            { signal },
        ),
    continuePiSession: (path, runner, signal) =>
        api("pi-sessions/continue", { path, ...(runner ? { runner } : {}) }, { signal }),
    /**
     * `when` says when, then what Pi gets: `in 2h check the deploy`. Clock times are this device's. `agentic`: a model
     * writes each message, and the text says what it must aim for.
     */
    schedule: (when, agentic = false) =>
        api(`c/${current()}/schedules`, {
            when,
            zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            ...(agentic ? { agentic: true } : {}),
        }),
    /** From the Schedules sheet's editor: `{ text, next?, every? }`, when as data. Clock times are this device's. */
    addSchedule: (schedule) =>
        api(`c/${current()}/schedules`, {
            ...schedule,
            zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        }),
    /** The editor's change: it keeps the schedule's time zone unless it gives `zone`, for a new time of day. */
    updateSchedule: (id, schedule) =>
        api(`c/${current()}/schedules/${encodeURIComponent(id)}`, schedule, { method: "PUT" }),
    cancelSchedule: (id) => api(`c/${current()}/schedules/${encodeURIComponent(id)}/cancel`, {}),
    pauseSchedule: (id, paused) =>
        api(`c/${current()}/schedules/${encodeURIComponent(id)}/pause`, { paused }),
    setGoal: (command) => api(`c/${current()}/goal`, { command }),
    removeWorktree: (force) => api(`c/${current()}/worktree`, { remove: true, force }),
    clearGoal: () => api(`c/${current()}/goal`, { clear: true }),
    /** Watch the session's pull request: its branch's, or `pr` (a number or address). */
    watchPr: (pr) => api(`c/${current()}/watch`, pr ? { pr } : {}),
    unwatchPr: () => api(`c/${current()}/watch`, { stop: true }),
    /** Allow or deny a call; an ask (`host.ask`) is allowed with what was typed in its fields. */
    approve: (id, allow, values) =>
        api(`approvals/${encodeURIComponent(id)}`, {
            source: "app",
            allow,
            ...(values ? { values } : {}),
        }),
    /** `worktree`: the session works in a git worktree of its own, made from the folder; `cancelStart(start)` stops it. */
    createSession: (
        cwd,
        { worktree = false, start, runner, extraFolders = [], otherComputers } = {},
        signal,
    ) =>
        api(
            "sessions",
            {
                cwd,
                ...(worktree ? { worktree, start } : {}),
                ...(runner ? { runner } : {}),
                ...(extraFolders.length ? { extraFolders } : {}),
                ...(otherComputers === true ? { otherComputers: true } : {}),
            },
            { signal },
        ),
    cancelStart: (start) => api("sessions/cancel", { start }),
    updateSession: (id, patch) => api(`sessions/${id}`, patch),
    upload: (file) => api(`c/${current()}/upload?name=${encodeURIComponent(file.name)}`, file),
    fullEntry: (entryId) => api(`c/${current()}/entry/${entryId}`),
    /** All a waiting message says, for its queue row's Show more: the view carries only its start (`cut`). */
    queuedFull: (submissionId) => api(`c/${current()}/queued/${submissionId}`),
    /** Show a path in the server machine's file manager: the owner's only. */
    reveal: (path) => api(`c/${current()}/reveal`, { path }),
    history: (before) => api(`c/${current()}/history?before=${before}`),
    historyAround: (around, until) =>
        api(
            `c/${current()}/history?around=${around}${until === undefined ? "" : `&until=${until}`}`,
        ),
    context: (before, query) => api(`c/${current()}/context?before=${before}&${query}`),
};

/** One request for earlier entries at a time, per conversation: its promise, which later callers share. */
let loading = null;

/**
 * Load entries of the active context before the ones this tab has: `rows` rows more (with their turn), back to the entry
 * `from`, or all of them with neither. Resolves once they are in the view; a view of another conversation by then, or a
 * new order without them (a compaction), takes nothing.
 */
export function loadEarlier({ rows, from } = {}) {
    const { view } = store.state;
    const conversationId = view.conversation?.id;
    const start = loadedFrom(view);

    if (conversationId === undefined || start === 0 || viewStale(view)) {
        return Promise.resolve();
    }

    if (from !== undefined && isLoaded(view, from)) {
        return Promise.resolve();
    }

    if (loading?.conversationId === conversationId) {
        // One under way may not reach far enough: then this one asks again for the rest.
        return loading.promise.then(() => loadEarlier({ rows, from }));
    }

    const before = view.order[start];
    const query = from !== undefined ? `from=${from}` : rows !== undefined ? `rows=${rows}` : "";
    const promise = actions
        .context(before, query)
        .then((earlier) =>
            store.set((state) => {
                if (
                    state.view.conversation?.id !== conversationId ||
                    state.view.build !== view.build ||
                    viewStale(state.view) ||
                    !state.view.order.includes(before)
                ) {
                    return {};
                }

                const keep = new Set(state.view.order);
                const entries = new Map();

                for (const entry of earlier) {
                    if (keep.has(entry.id)) {
                        entries.set(entry.id, entry);
                    }
                }

                // What the tab has wins, except a light one (`partial`): the one loaded is whole.
                for (const [id, entry] of state.view.entries) {
                    if (!entry.partial || !entries.has(id)) {
                        entries.set(id, entry);
                    }
                }

                return { view: { ...state.view, entries } };
            }),
        )
        .finally(() => {
            if (loading?.promise === promise) {
                loading = null;
            }
        });

    loading = { conversationId, promise };

    return promise;
}

/** The kinds of entries that show as transcript rows. */
const ROW_KINDS = new Set([
    "user",
    "assistant",
    "compaction",
    "reset",
    "shell",
    "command",
    "note",
    "turnNote",
    "widgetSend",
    "fromPi",
]);

/** Entries that show as transcript rows. Tool results show inside their call's card instead. */
export const isRow = (entry) => ROW_KINDS.has(entry.kind);

/**
 * Show the transcript from this entry down when it is above the rows shown now, as for a jump to a pinned or quoted
 * message. Compares places in the transcript, not ids: after a compaction, the summary comes first with the newest id.
 */
export function revealEntry(entryId) {
    const { view, transcriptFrom } = store.state;

    if (transcriptFrom === null) {
        return;
    }

    const ids = view.order.filter((id) => {
        const entry = view.entries.get(id);

        return entry !== undefined && isRow(entry);
    });
    const at = ids.indexOf(entryId);
    const from = ids.indexOf(transcriptFrom);

    if (at !== -1 && (from === -1 || at < from)) {
        store.set({ transcriptFrom: entryId });
    }
}

/** A card's button can act only on a row still in the current view. */
function isCurrentQueued(id, item) {
    const { view } = store.state;

    return (
        item !== undefined &&
        !changingAccount &&
        !signingOut &&
        current() === id &&
        view.conversation?.id === id &&
        view.inbox.includes(item)
    );
}

// The view owns the queue. A tab can draw over a row, but it cannot add one or write the view.
// Wait for both the reply and the server's change to that row, but do not wait forever for either.
const QUEUE_ACTION_MS = 10_000;

const queueActions = new Map();

function queuedAction(item) {
    const action = queueActions.get(item.id);

    return action?.conversation === current() ? action : undefined;
}

export function queuedChange(item) {
    const action = queuedAction(item);

    return action?.item === item ? action.change : undefined;
}

export const queuedBusy = (item) => queuedAction(item) !== undefined;

function endQueueAction(action) {
    if (queueActions.get(action.item.id) === action) {
        clearTimeout(action.timer);
        queueActions.delete(action.item.id);
    }
}

/** A changed or missing row wins for good, even if a later inbox looks like the one we acted on. */
function reconcileQueued(conversation, inbox) {
    for (const action of queueActions.values()) {
        if (action.conversation !== conversation || action.change === undefined) {
            continue;
        }

        const row = inbox.find((item) => item.id === action.item.id);

        if (sameJson(action.item, row)) {
            // An unrelated change or a reorder did not change this row.
            action.item = row;
        } else {
            action.change = undefined;

            if (action.answered) {
                endQueueAction(action);
            }
        }
    }
}

/** If the view did not settle the question, ask for a full one of the session still on screen. */
function refreshQueue(action) {
    if (
        action.change !== undefined &&
        action.conversation === current() &&
        !changingAccount &&
        !signingOut
    ) {
        connect();
    }
}

async function actOnQueued(item, change, request) {
    const id = current();

    if (!isCurrentQueued(id, item) || queuedBusy(item)) {
        return;
    }

    const controller = new AbortController();
    const { signal } = controller;
    const action = {
        conversation: id,
        item,
        change,
        answered: false,
        timer: setTimeout(() => {
            endQueueAction(action);
            controller.abort(new Error("No reply to the queue action. Check the queue."));
            refreshQueue(action);
            store.set({});
        }, QUEUE_ACTION_MS),
    };

    queueActions.set(item.id, action);
    store.set({});

    try {
        const result = await request(id, item.id, signal);

        signal.throwIfAborted();
        action.answered = true;

        if (action.change === undefined) {
            endQueueAction(action);
        } else if (change.hideOnSuccess) {
            action.change = { hidden: true };
        }

        return result;
    } catch (error) {
        endQueueAction(action);

        // A conflict can mean the row is out of date. An unclear reply does not say whether the server acted.
        if (
            !signal.aborted &&
            (error.status === undefined ||
                error.status === 0 ||
                error.status === 409 ||
                error.status >= 500)
        ) {
            refreshQueue(action);
        }

        throw signal.aborted ? signal.reason : error;
    } finally {
        store.set({});
    }
}

export { reconcileQueued };
