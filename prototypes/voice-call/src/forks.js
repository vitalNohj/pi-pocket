// PROTOTYPE. How the call starts a fork beside the main session: a side task when the main one is busy, or a
// question (about the work, the code, or the web). Three ways to start one, a setting to test them:
// - full: a fork of the main session, with all its history (its prompt cache is shared, so it is cheap to start).
// - summary: a fork whose context is then compacted to a summary, before the task goes in.
// - fresh: a new session linked to the main one, with only the task, on the model the settings name.
// A fork that may change files works in its own git worktree, so it never clashes with the main session.

export const FORK_STARTS = {
    full: "Full history (knows everything)",
    summary: "A summary (cheaper, knows less detail)",
    fresh: "Fresh, only the task (cheapest; its own model)",
};
export const FORK_DEFAULTS = { forkStart: "full", forkModel: "" };

const KEY = "x.voice-call-proto.forks";

export function forkSettings() {
    try {
        const saved = JSON.parse(localStorage.getItem(KEY) ?? "{}");
        return {
            forkStart: Object.hasOwn(FORK_STARTS, saved.forkStart) ? saved.forkStart : FORK_DEFAULTS.forkStart,
            forkModel: typeof saved.forkModel === "string" ? saved.forkModel : FORK_DEFAULTS.forkModel,
        };
    } catch {
        return { ...FORK_DEFAULTS };
    }
}

export function setForkSettings(patch) {
    localStorage.setItem(KEY, JSON.stringify({ ...forkSettings(), ...patch }));
}

// What each kind of fork is told, in front of the task. A voice reads its answer, so: short, plain, main point first.
const VOICE = "Your final answer goes to a person on a voice call: at most 150 words of plain prose, main point first, " +
    "no tables, no code blocks; name a file only when it matters.";
const BRIEF = {
    task: (t) => `🎙️ A side task from the voice call, done beside the main session. You work in your own git worktree. ` +
        `Do the task, check it, and commit it on your branch. Do not merge it. ${VOICE} Say what you did and whether ` +
        `it worked. Say the branch is ready to merge only when you committed a change.\n\nTask: ${t}`,
    ask: (t) => `🎙️ A question from the voice call about the work in this session. Answer from what you know. Do not ` +
        `change any file. ${VOICE}\n\nQuestion: ${t}`,
    scout: (t) => `🎙️ A question from the voice call about the code. Read the code to answer it. Do not change any file, ` +
        `and run only commands that read. ${VOICE}\n\nQuestion: ${t}`,
    research: (t) => `🎙️ A question from the voice call to look up. Use web search and official documentation. Do not ` +
        `change any file. ${VOICE}\n\nQuestion: ${t}`,
};

/**
 * Starts one fork beside `session` and records it with the extension, so its answer comes back to the call.
 * `core(path, body)` posts to the app with the person's sign-in; `api(path, body)` posts to the extension.
 */
export async function startFork({ core, api, session, kind, task }) {
    const { forkStart, forkModel } = forkSettings();
    const message = (BRIEF[kind] ?? BRIEF.task)(task);
    // A fresh one gets this title; a fork keeps the app's own fork title (no rename route for extensions).
    const title = `🎙️ ${kind === "task" ? "" : `${kind}: `}${task.slice(0, 60)}`;
    // Only a task changes files: it gets a worktree. A question reads, in plan mode, so it cannot change anything.
    const worktree = kind === "task";

    if (forkStart === "fresh") {
        // A fresh task works in a worktree too: the extension makes one from the main session's folder.
        // A question is read-only here too: the extension starts it in plan mode, before its first word.
        const { session: id, how } = await api(`fresh/${session}`, { message, model: forkModel, title, kind, worktree, plan: !worktree });
        if (!worktree) await core(`/api/c/${id}/plan`, { on: true });
        return { id, how: `fresh, ${worktree ? how : "plan mode"}` };
    }

    // No git repository, no worktree: then the fork works in the same folder, and its brief says so.
    let id;
    let shared = !worktree;
    try {
        ({ id } = await core(`/api/c/${session}/fork`, worktree ? { place: { worktree: true } } : {}));
    } catch (error) {
        if (!worktree || !/not in a git repository/.test(error.message)) throw error;
        ({ id } = await core(`/api/c/${session}/fork`, {}));
        shared = true;
    }
    const finalMessage = worktree && shared ? sharedFolder(message) : message;
    await api("fork-track", { session, fork: id, kind, task });
    // A question cannot change files: plan mode lets Pi read and propose, never write or run what changes things.
    if (!worktree) await core(`/api/c/${id}/plan`, { on: true });
    if (forkStart === "summary") await compactThenWait(core, id);
    await core(`/api/c/${id}/submit`, { text: finalMessage, requestId: `voice-fork-${crypto.randomUUID()}` });
    return { id, how: `${forkStart}${worktree ? (shared ? ", same folder" : ", worktree") : ", plan mode"}` };
}

/** The brief of a task that shares the main session's folder (no git there). */
export function sharedFolder(message) {
    return message
        .replace("You work in your own git worktree. ", "You share the folder with the main session (no git here): touch only the files your task needs. ")
        .replace("commit it on your branch. Do not merge it.", "leave it there.")
        .replace(" Say the branch is ready to merge only when you committed a change.", "");
}

/**
 * Compacts a fork to a summary, and waits until it is done, so the task goes in after the summary, not into the
 * history before it. The compact route answers when it has started; the session's `busy` in the list says when it ends.
 */
async function compactThenWait(core, id) {
    await core(`/api/c/${id}/compact`, {
        instructions: "Keep what the next task needs: the goal, the decisions, the files and their state, open work.",
    });
    for (let waited = 0; waited < 120_000; waited += 500) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        const res = await fetch("/api/sessions", { headers: { "X-Pocket": "1" } });
        const list = res.ok ? await res.json() : [];
        const row = (list.sessions ?? list).find?.((each) => each.id === id);
        if (row && row.busy !== true) return;
    }
}
