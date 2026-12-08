// How a report on its way names who sent it and the session it goes to (`web/report-names.js`): by the titles the
// session list shows, with Pi for a session that has none, and a subagent's own name when its session has no title.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { APP_ROOT } from "../src/server/config.ts";

type Session = { id: number; title?: string };
type Agent = { name: string; conversationId: number };

const { receiverName, subagentSender, linkedSender, wayText } = (await import(
    join(APP_ROOT, "web", "report-names.js")
)) as {
    receiverName: (sessions: Session[], id: number | undefined) => string;
    subagentSender: (sessions: Session[], subagents: Agent[], name: string) => string;
    linkedSender: (
        sessions: Session[],
        peers: Record<string, number>,
        address: string,
    ) => string | undefined;
    wayText: (senders: string[], receiver: string) => string;
};

const sessions: Session[] = [
    { id: 1, title: "Car viewer" },
    { id: 2 },
    { id: 3, title: "car-demo" },
    { id: 4, title: "  " },
];

test("a report goes to its session by title, and to Pi when it has none", () => {
    assert.equal(receiverName(sessions, 1), "Car viewer");
    assert.equal(receiverName(sessions, 2), "Pi", "no title");
    assert.equal(receiverName(sessions, 4), "Pi", "a blank title");
    assert.equal(receiverName(sessions, 9), "Pi", "not in the list");
    assert.equal(receiverName(sessions, undefined), "Pi", "no session");
});

test("a subagent is named by its session's title, else by its own name", () => {
    const agents: Agent[] = [
        { name: "checker", conversationId: 3 },
        { name: "plain", conversationId: 2 },
    ];

    assert.equal(subagentSender(sessions, agents, "checker"), "car-demo");
    assert.equal(subagentSender(sessions, agents, "plain"), "plain", "its session has no title");
    assert.equal(subagentSender(sessions, agents, "gone"), "gone", "not in the list");
});

test("a linked session is named by its title from its address, or not at all", () => {
    const peers = { "session-a": 3, "session-b": 2 };

    assert.equal(linkedSender(sessions, peers, "session-a"), "car-demo");
    assert.equal(linkedSender(sessions, peers, "session-b"), undefined, "no title");
    assert.equal(linkedSender(sessions, peers, "session-c"), undefined, "an unknown address");
});

test("the line says who sent it and where it goes", () => {
    assert.equal(wayText(["car-demo"], "Car viewer"), "from car-demo, on its way to Car viewer");
    assert.equal(wayText(["a", "b"], "Pi"), "from a, b, on their way to Pi");
});
