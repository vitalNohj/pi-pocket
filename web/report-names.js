// Who a report on its way is from, and which session it goes to, by the names the session list shows: the waiting
// card above the message box (`composer.js`), and the chip of a subagent's row (`subagents.js`, `subagents-board.js`).
// No imports, so a test can read it with Node.

/** What a report goes to when its session has no title: Pi, as before sessions had names here. */
export const PI = "Pi";

/** The title of session `id` as the session list shows it, or undefined when it is not listed or has no title. */
export function titleOf(sessions, id) {
    if (id === undefined || id === null) {
        return undefined;
    }

    const title = (sessions ?? []).find((each) => each.id === id)?.title;

    return typeof title === "string" && title.trim() !== "" ? title : undefined;
}

/** The session a report goes to, by its title, or Pi when it has none. */
export const receiverName = (sessions, id) => titleOf(sessions, id) ?? PI;

/** A subagent that reports, by its session's title when it has one, else by its name. */
export function subagentSender(sessions, subagents, name) {
    const agent = (subagents ?? []).find((each) => each.name === name);

    return titleOf(sessions, agent?.conversationId) ?? name;
}

/** A linked session that sends, by its title, from its address here (`linkedPeers`); undefined when it has none. */
export const linkedSender = (sessions, peers, address) => titleOf(sessions, peers?.[address]);

/** "from a, b, on their way to Car viewer": who sent what waits, and the session it goes to. */
export const wayText = (senders, receiver) =>
    `from ${senders.join(", ")}, on ${senders.length === 1 ? "its" : "their"} way to ${receiver}`;
