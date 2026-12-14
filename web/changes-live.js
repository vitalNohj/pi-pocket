// One Changes snapshot for the shown session, shared by its review, Files panel and badges.
import { actions } from "./actions.js";
import { onPageVisibility, pageVisible } from "./host.js";
import { store } from "./store-state.js";
import { onAppliedView } from "./view-cache.js";

const SAFETY_WAIT = 30_000;
const TOOL_QUIET_WAIT = 250;
const MAX_RESULTS = 16; // changes.ts also bounds the distinct paths a batch can name.
const MAX_FILES = 500;
const pathTools = new Set(["write", "edit", "codemode"]);

export const changesCache = new Map();
let patchRevision = 0;

function scopeOf({ conversationId: id, view }) {
    if (view.conversation?.id !== id || id == null) {
        return null;
    }

    const cwd = view.agent?.cwd ?? view.conversation.cwd;
    const runner = view.agent?.runner ?? view.conversation.runner;
    const scope = JSON.stringify([id, cwd, runner, view.branch?.branch, view.branch?.detached]);

    return { id, cwd, scope, remote: runner != null || /^\w+:\/\//.test(cwd ?? "") };
}

let shown = scopeOf(store.state);

store.subscribe((state) => {
    const next = scopeOf(state);

    if (next?.scope !== shown?.scope) {
        // Even an answer to a previous visit to this same session no longer belongs to the view.
        changesCache.delete(shown?.id);
        shown = next;
    }
});

export function changesFor(id) {
    if (id !== shown?.id || shown == null) {
        return undefined;
    }

    let known = changesCache.get(id);

    if (known === undefined) {
        known = {
            ...shown,
            data: null,
            error: null,
            refs: new Map(),
            patches: new Map(),
            watching: 0,
        };
        changesCache.set(id, known);
    }

    return known;
}

const isCurrent = (known) => known != null && changesCache.get(known.id) === known;
const canLook = (known) => isCurrent(known) && pageVisible();

/** Refresh and Undo must read again even if an older read is still on its way. */
export function reloadChanges(id = store.state.conversationId) {
    return fullLook(changesFor(id), true);
}

function fullLook(known, again = false) {
    if (!canLook(known)) {
        return Promise.resolve();
    }

    if (again || !known.readingFull) {
        known.full = true;
    }

    return drain(known);
}

function show(known, data, error, patchesChanged = false) {
    const same = JSON.stringify(data) === JSON.stringify(known.data);
    const changed = !same || known.error !== error || patchesChanged;

    known.data = same ? known.data : data;
    known.error = error;

    if (changed) {
        store.set({});
    }
}

function applyPaths(known, { paths }) {
    const files = new Map(known.data.files.map((file) => [file.path, file]));
    const piOnly = new Map(known.data.piOnly.map((file) => [file.path, file]));

    for (const { path, entryId, file } of paths) {
        if (["renamed", "deleted", "added"].includes(files.get(path)?.kind)) {
            return false;
        }

        if (file === undefined) {
            files.delete(path);
            piOnly.set(path, { path, entryId: Math.max(entryId, piOnly.get(path)?.entryId ?? 0) });
        } else {
            files.set(path, file);
            piOnly.delete(path);
        }
    }

    if (files.size > MAX_FILES) {
        return false;
    }

    for (const { path, file } of paths) {
        if (file === undefined) {
            known.patches.delete(path);
        } else {
            known.patches.set(path, ++patchRevision);
        }
    }

    show(
        known,
        { ...known.data, files: [...files.values()], piOnly: [...piOnly.values()] },
        null,
        paths.length > 0,
    );

    return true;
}

/** Serialize the reads. Results that arrive during a read stay queued for the next one. */
function drain(known) {
    if (known.work) {
        return known.work;
    }

    known.work = Promise.resolve()
        .then(async () => {
            while (canLook(known) && (known.full || known.refs.size > 0)) {
                const snapshot = known.data;
                const results = [...known.refs.values()];
                const scoped =
                    !known.full &&
                    snapshot?.repo?.head &&
                    snapshot.more === 0 &&
                    snapshot.files.length < MAX_FILES &&
                    results.length <= MAX_RESULTS;

                known.full = false;
                known.refs.clear();

                if (scoped) {
                    const delta = await actions
                        .changesForResults(known.id, {
                            cwd: known.cwd,
                            repo: snapshot.repo,
                            results,
                        })
                        .catch(() => null);

                    if (!isCurrent(known)) {
                        return;
                    }

                    if (delta === null || !applyPaths(known, delta)) {
                        known.full = true;
                    } else if (delta.reconcile) {
                        known.opaque = true;
                        scheduleQuiet(known);
                    }
                } else {
                    known.readingFull = true;
                    known.at = Date.now();

                    try {
                        const data = await actions.changes(known.id);

                        if (isCurrent(known)) {
                            const listed = new Set(data.files.map((file) => file.path));

                            for (const path of known.patches.keys()) {
                                if (!listed.has(path)) {
                                    known.patches.delete(path);
                                }
                            }

                            show(known, data, null);
                        }
                    } catch (error) {
                        if (isCurrent(known)) {
                            show(known, known.data, error.message);
                        }
                    } finally {
                        known.readingFull = false;
                    }
                }
            }
        })
        .finally(() => {
            known.work = null;

            if (canLook(known) && (known.full || known.refs.size > 0)) {
                drain(known);
            }
        });

    return known.work;
}

function scheduleQuiet(known) {
    if (!known.opaque || !canLook(known) || store.state.view.live.busy) {
        clearTimeout(known.quiet);
        known.quiet = undefined;
    } else if (known.quiet === undefined) {
        known.quiet = setTimeout(() => {
            known.quiet = undefined;
            known.opaque = false;
            fullLook(known, true);
        }, TOOL_QUIET_WAIT);
    }
}

function callerOf(view, result) {
    for (let i = view.order.lastIndexOf(result.id) - 1; i >= 0; i--) {
        const entry = view.entries.get(view.order[i]);

        if (
            entry?.kind === "assistant" &&
            entry.blocks.some(
                (block) =>
                    block.type === "toolCall" &&
                    block.id === result.callId &&
                    block.name === result.name,
            )
        ) {
            return entry.id;
        }

        if (
            !entry ||
            entry.kind === "user" ||
            entry.kind === "reset" ||
            entry.kind === "compaction"
        ) {
            break;
        }
    }

    return undefined;
}

/** The older list-only schedule for a session on another machine. */
function watchRemote(known, before, view) {
    const busy = view.live.busy;
    const last = view.order.at(-1);

    if (!known.watching || (last === before.order.at(-1) && busy === before.live.busy)) {
        return;
    }

    let wait = busy ? Math.max(0, Math.min(4000, 8000 - (Date.now() - (known.at ?? 0)))) : 1200;

    if (!busy) {
        for (let i = view.order.length - 1; i >= 0; i--) {
            const kind = view.entries.get(view.order[i])?.kind;

            if (kind === "toolResult") {
                wait = TOOL_QUIET_WAIT;
                break;
            }

            if (!kind || kind === "user" || kind === "reset" || kind === "compaction") {
                break;
            }
        }
    }

    clearTimeout(known.quiet);
    known.quiet = setTimeout(() => fullLook(known, true), wait);
}

onAppliedView((before, view, data) => {
    const known = changesCache.get(view.conversation.id);

    if (!canLook(known)) {
        return;
    }

    if (data.full) {
        // A read from a kept view can already have sampled Git, even if it has not answered yet.
        if (known.synced || known.at !== undefined) {
            fullLook(known, true);
        }

        known.synced = true;

        return;
    }

    if (known.remote) {
        watchRemote(known, before, view);

        return;
    }

    // Whole versions of a reconnect's light entries, and ordinary history, must not replay old tool effects.
    const last = before.order.at(-1) ?? 0;

    for (const entry of data.entries) {
        if (entry.partial || entry.id <= last) {
            continue;
        }

        if (entry.kind === "shell" || entry.kind === "command") {
            known.opaque = true;
        } else if (entry.kind === "toolResult") {
            const caller =
                pathTools.has(entry.name) && (!entry.isError || entry.name === "codemode")
                    ? callerOf(view, entry)
                    : undefined;

            if (caller === undefined) {
                known.opaque = true;
            } else {
                known.refs.set(entry.id, { caller, result: entry.id });
            }
        }
    }

    if (known.refs.size > 0) {
        drain(known);
    }

    scheduleQuiet(known);
});

onPageVisibility(() => {
    const known = changesCache.get(shown?.id);

    if (canLook(known)) {
        fullLook(known, true);
    } else if (known) {
        clearTimeout(known.quiet);
        known.quiet = undefined;
    }
});

export function watchChanges(known, review) {
    if (!isCurrent(known)) {
        return;
    }

    if (review || known.data === null) {
        fullLook(known);
    }

    if (!review) {
        return;
    }

    if (known.watching++ === 0 && !known.remote) {
        known.safety = setInterval(() => fullLook(known), SAFETY_WAIT);
        scheduleQuiet(known);
    }

    return () => {
        if (--known.watching === 0) {
            clearInterval(known.safety);

            if (known.remote) {
                clearTimeout(known.quiet);
                known.quiet = undefined;
            }
        }
    };
}
