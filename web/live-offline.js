// A run that waits for its computer: the session runs on another computer (`docs/runners.md`), that computer is offline,
// and its turn and tool calls wait until it is back (`app.ts` `env`). The live line says so, by the computer's name and
// for how long, not Thinking; after a while it offers Stop. No imports: `test/live-offline.test.ts` loads it alone.

/** How long a computer is offline before the live line offers Stop beside its wait. */
export const OFFLINE_ACTIONS_MS = 3 * 60_000;

/**
 * What the live line says of a run whose computer is offline: the computer's name as the server tells this person, since
 * when on this tab's clock (undefined until the server says), and whether to offer Stop. Undefined when the run does not
 * wait for it: Pi is idle, the session runs on this server, the computer is online, a model streams its answer (that
 * goes on without the computer), or the run waits for its context to compact (on this server). A compaction in the
 * background does not hold the run: the run can still wait for the computer beside it.
 *
 * `fromServer` puts a server time on this tab's clock (`seen.js`).
 */
export function runnerWait(live, conversation, now, fromServer = (ms) => ms) {
    if (
        !live.busy ||
        conversation?.runner === undefined ||
        conversation.runnerOnline !== false ||
        live.generation?.message !== undefined ||
        (live.compactions ?? []).some((compaction) => compaction.blocking)
    ) {
        return undefined;
    }

    const since =
        conversation.runnerOfflineSince === undefined
            ? undefined
            : Math.min(now, fromServer(conversation.runnerOfflineSince));

    return {
        name: conversation.runnerName,
        since,
        offerStop: since !== undefined && now - since >= OFFLINE_ACTIONS_MS,
    };
}
