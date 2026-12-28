// A session's switch for other computers lets Pi start a linked session on another computer, or in another folder
// (`src/server/linked-sessions.ts`, `computer` and `folder` of the team tool's start), and puts the computers' names in
// its system prompt (`src/server/agent-computers.ts` `computersLine`). The linked session is a new session of the person
// Pi works for on that computer: each rule here has one start that goes through and one that is refused. The "other
// computer" is this one, through a real runner, in a folder of its own (as in `subagent-computers.test.ts`).
//
// PiP has the same for its person, without a switch (`src/server/pip.ts`): a `computers` tool, `computer` of its
// session_start, and the line in its prompt, only while its person has two computers or more.
import assert from "node:assert/strict";
import { mkdirSync, realpathSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { AgentDoc, type ConversationId } from "@earendil-works/pi-durable";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { Runner, type RunnerOptions } from "../packages/runner/src/runner.ts";
import { THIS_SERVER } from "../src/server/access.ts";
import {
    OTHER_COMPUTERS_EXTENSION,
    OTHER_COMPUTERS_EXTENSIONS,
    OTHER_COMPUTERS_TEAM_EXTENSION,
    switched,
} from "../src/server/agent-computers.ts";
import type { User } from "../src/server/config.ts";
import { SubagentsDoc } from "../src/server/docs.ts";
import type { FolderRequestView } from "../src/server/folder-requests.ts";
import { createHandler } from "../src/server/http.ts";
import { PIP_COMPUTERS_EXTENSION, PIP_EXTENSIONS } from "../src/server/pip.ts";
import { linkInProcess } from "../src/server/runner-link/secure-link.ts";
import {
    addPerson,
    answerRequests,
    type App,
    cleanUp,
    context,
    home,
    lastText,
    linkAuthenticator,
    newSession,
    offerSubagents,
    openApp,
    owner,
    root,
    say,
    scriptedModel,
    until,
    work,
} from "./helpers.ts";

/** The other computer's folder: the server's own sessions work in `work`, never here. */
const there = join(root, "there");
/** A second folder there, given to nobody. */
const thereToo = join(root, "there-too");
/**
 * A folder on this server outside the one every added person is given (`root`). Under the real path of `home`, as the
 * app gives a session's folder: on macOS the temporary folder is behind a link (`/var` to `/private/var`).
 */
const apart = join(realpathSync.native(home), "apart");
/** This server's system, in the word a linked computer's has (`OWN_SYSTEM` in `agent-computers.ts`). */
const ownSystem =
    process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux";
let app: App;
let server: Server;
let runner: Runner;
let runnerOptions: RunnerOptions;
let laptop: string;
/** The other computer's system, as its runner said it. */
const system = () => app.runners.list(owner(app)).find((each) => each.id === laptop)!.os!;
/** Chosen for the other computer, with `there` given: asked for an approval at each start there. */
let gale: User;
/** Chosen for this server only. */
let sam: User;

/** The approvals the server asked for, and how the owner answers them: yes, unless a test says otherwise. */
const asked: FolderRequestView[] = [];
let answer: (request: FolderRequestView) => boolean | undefined = () => true;

let stopAnswering: () => void = () => {};

/** Every request the model got, as JSON: what each system prompt said. */
const requests: string[] = [];

/**
 * Pi calls the team tool when a person's message says `TEAM {…}`, the subagent tool when it says `SUB {…}`, the tool
 * `name` when it says `CALL name {…}`, and answers anything else in a line.
 */
const route: FauxResponseStep = (request) => {
    const { role, text } = lastText(request as never);

    requests.push(JSON.stringify(request));

    const called = role === "user" ? /(TEAM|SUB|CALL \w+) (\{.*\})/.exec(text) : null;

    return called === null
        ? fauxAssistantMessage([fauxText(role === "toolResult" ? "Read." : "Done.")])
        : fauxAssistantMessage(
              [
                  fauxToolCall(
                      called[1] === "TEAM"
                          ? "team"
                          : called[1] === "SUB"
                            ? "subagent"
                            : called[1]!.slice("CALL ".length),
                      JSON.parse(called[2]!) as Parameters<typeof fauxToolCall>[1],
                  ),
              ],
              { stopReason: "toolUse" },
          );
};

/** A refusal of the tool, as Pi reads it: the harness marks a failed call's words as an error. */
const refusal = (words: string) => `<harness>\n[error] ${words}\n</harness>`;
/** What the team tool adds to a refusal that is not about a computer. */
const TELL = " Do not look for a way around it: stop and tell the person.";

/** The newest tool result's text in a conversation. */
async function lastToolText(id: ConversationId): Promise<string> {
    const view = await (await app.harness.conversation(id, context))!.context(context);
    const result = view.messages.findLast((message) => message.role === "toolResult");

    return ((result?.content ?? []) as { type: string; text?: string }[])
        .map((part) => part.text ?? "")
        .join("\n");
}

/** What the team tool answered Pi in `source`, when `person` asked for a call of it with `args`. */
async function team(source: ConversationId, person: User, args: Record<string, unknown>) {
    const { submissionId } = await app.commands.submit(source, person, {
        text: `TEAM ${JSON.stringify(args)}`,
        requestId: crypto.randomUUID(),
    });

    await (await app.harness.submission(submissionId, context))!.wait(context);

    return lastToolText(source);
}

const start = (source: ConversationId, person: User, where: object = {}) =>
    team(source, person, { action: "start", title: "Job", message: "Check.", ...where });

/** The linked sessions that `source` started, oldest first, as `person` sees them. */
const startedBy = (source: ConversationId, person: User) =>
    app.sessions(person).filter((each) => each.linkedFrom?.id === Number(source));

/** The newest linked session of `source`, after a start that went through: ids only grow. */
function newest(source: ConversationId, person: User): ConversationId {
    const ids = startedBy(source, person).map((each) => each.id);

    assert.ok(ids.length > 0, "a linked session was started");

    return Math.max(...ids) as unknown as ConversationId;
}

const idle = () =>
    until(
        () => app.sessions(owner(app)).every((each) => each.busy !== true),
        "every session to be idle",
        20_000,
    );

/**
 * A session of `person` where Pi works for them (they sent its last message), with its switch for other computers on
 * unless `on` is false. On this server in `work`, or on `computer` in `there`.
 */
async function sourceOf(
    person: User,
    { computer = THIS_SERVER, on = true }: { computer?: string; on?: boolean } = {},
) {
    const { id } = await app.commands.createSession(
        person,
        {
            cwd: computer === THIS_SERVER ? work : there,
            ...(computer === THIS_SERVER ? {} : { runner: computer }),
        },
        // As the New session sheet sends it: a person's choice, never a tool's.
        on ? { otherComputers: true } : {},
    );

    await app.commands.configure(id, person, {
        model: { provider: "faux", modelId: "faux-1" },
        thinkingLevel: "off",
    });

    const { submissionId } = await app.commands.submit(id, person, {
        text: "hello",
        requestId: crypto.randomUUID(),
    });

    await (await app.harness.submission(submissionId, context))!.wait(context);

    return id;
}

/** The tool, as Pi in `id` is offered it. */
async function offered(id: ConversationId, name = "team") {
    const agent = await (await app.conversation(id)).agent(context);
    const found = [...agent.tools, ...agent.deferred, ...agent.callable].find(
        (each) => each.name === name,
    );

    assert.ok(found, `the ${name} tool is offered`);

    const { properties } = found.parameters as {
        properties: Record<string, { description?: string }>;
    };

    return {
        description: found.description,
        parameters: Object.keys(properties),
        actions: JSON.stringify(properties.action),
        folder: properties.folder?.description,
    };
}

/**
 * The system prompt's `Computers:` line in the newest request the model got that carries `marker`. A prompt reaches the
 * model as sections, each later message changing those before it (a null takes one away): the line is read from the
 * sections in effect, not from what an earlier message said. `section` is where the line belongs: a session's
 * environment, or PiP's.
 */
const offLine =
    "Pi Pocket cannot start subagents or linked teammates on another computer from this session. If asked to start one there, say it is unavailable; do not start it here instead. This setting does not change the normal shell or approval rules for SSH.";

function lineIn(marker: string, section = "environment"): string | undefined {
    const request = requests.findLast((each) => each.includes(marker));

    assert.ok(request, `a request with ${marker}`);

    const shown = new Map<string, string>();
    const { messages } = JSON.parse(request) as {
        messages: { role: string; sections?: Record<string, string | null> }[];
    };

    for (const message of messages) {
        for (const [key, value] of Object.entries(
            message.role === "system" ? (message.sections ?? {}) : {},
        )) {
            if (value === null) {
                shown.delete(key);
            } else {
                shown.set(key, value);
            }
        }
    }

    assert.ok(shown.has(section), `the prompt has its ${section} section`);

    // The line is in the environment section, and nowhere else.
    const lines = [...shown].flatMap(([key, text]) =>
        text
            .split("\n")
            .filter((line) => line.startsWith("Computers: ") || line === offLine)
            .map((line) => ({ key, line })),
    );

    assert.ok(
        lines.every((each) => each.key === section),
        `only the ${section} section names the computers`,
    );
    assert.ok(lines.length <= 1, "at most one line names the computers");

    return lines[0]?.line;
}

/** Ask Pi in `id` something only this call says, and read the `Computers:` line of the prompt it got. */
async function lineOf(id: ConversationId, person: User): Promise<string | undefined> {
    const marker = `MARK-${crypto.randomUUID()}`;
    const { submissionId } = await app.commands.submit(id, person, {
        text: marker,
        requestId: crypto.randomUUID(),
    });

    await (await app.harness.submission(submissionId, context))!.wait(context);

    return lineIn(marker);
}

before(async () => {
    for (const folder of [there, thereToo, apart]) {
        mkdirSync(folder, { recursive: true });
    }

    app = await openApp(scriptedModel(route));
    await app.setExtensionEnabled(owner(app), "agent-teams.ts", true);
    app.config.lastModel ??= { provider: "faux", modelId: "faux-1", thinkingLevel: "off" };
    // Where `subagent` waits for tool search, as if Pi had loaded it.
    offerSubagents(app);

    server = createServer(
        createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }),
    );
    server.on("upgrade", (request, socket, head) => {
        if (!app.runners.upgrade(request, socket, head)) {
            socket.destroy();
        }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

    const { port } = server.address() as AddressInfo;
    const { code } = app.runners.makeCode("Laptop", owner(app).id);
    const linked = linkInProcess((request) => app.runners.redeem(request), code);

    laptop = linked.id;
    runnerOptions = {
        link: { server: `http://127.0.0.1:${port}`, ...linked },
        version: "test",
        cwd: there,
        log: () => {},
        retryMs: [50, 100, 200],
    };
    runner = new Runner(runnerOptions);
    stopAnswering = answerRequests(app, (request) => answer(request), asked);
    runner.start();
    await until(() => app.runners.list()[0]?.online === true, "the runner to connect");
    await until(() => system() !== undefined, "the runner to say its system");

    // Before any session of these tests: `addPerson` shares every session that is here with whom it adds.
    gale = (await addPerson(app, "Gale", "guest")).user;
    sam = (await addPerson(app, "Sam", "guest")).user;

    // `addPerson` lets each see every session in the test folder. Not here: a session is seen by its starter, by who is
    // in charge, and by whom it is shared with, so each test says who reads what Pi is told.
    for (const person of [gale, sam]) {
        app.config.setSeenFolder(THIS_SERVER, person.id, root, false);
    }

    // Gale's requests wait for an answer: an approval time, not "never".
    app.config.updateUser(gale.id, { approvalDays: 7 });
    app.config.setUsers(laptop, [gale.id]);
    app.config.setGivenFolders(laptop, gale.id, [there]);
});

after(async () => {
    stopAnswering();
    await runner?.stop();
    await app?.close();
    server?.closeAllConnections();
    await new Promise((resolve) => server?.close(resolve));
    cleanUp();
});

describe("where a linked session starts", () => {
    it("starts on the computer the call names, in its folder there, as a session of the person Pi works for", async () => {
        const source = await sourceOf(owner(app));

        assert.match(
            await start(source, owner(app), { computer: "Laptop", folder: there }),
            /^Started linked session \S+ and sent its first message\. Its final answer comes to you by itself/,
        );

        const child = newest(source, owner(app));
        const meta = app.sessionMeta(child)!;

        assert.equal(app.runnerOf(child), laptop);
        assert.equal(app.cwdOf(child), there);
        assert.equal(meta.createdBy, owner(app).id);
        assert.equal(meta.title, "Job");
        // A permission of its own there, not its source's: the source has none on that computer.
        assert.equal(typeof meta.runnerPermission, "string");
        // That computer's extensions, and never the switch: only a person turns it on.
        assert.deepEqual(
            (await app.harness.snapshot(AgentDoc, child, context))?.extensions,
            app.remoteExtensions(),
        );
        assert.equal(app.otherComputers(child), false);
        // The source stays where it was.
        assert.equal(app.runnerOf(source), undefined);
        assert.equal(app.cwdOf(source), work);
        await idle();

        // Its final answer comes back to the source by itself, across the computers, once its files were looked at.
        await until(async () => {
            const view = await (await app.harness.conversation(source, context))!.context(context);

            return view.messages.some((message) =>
                JSON.stringify(message.content).includes("<linked-session-message>"),
            );
        }, "the answer of the linked session to reach its source");
        await idle();
    });

    it("starts in the computer's home when the call names no folder there, and takes its name in other letters", async () => {
        const source = await sourceOf(owner(app));
        const view = app.runners.list(owner(app)).find((each) => each.id === laptop)!;

        assert.match(
            await start(source, owner(app), { computer: " laptop " }),
            /^Started linked session/,
        );

        const child = newest(source, owner(app));

        assert.equal(app.runnerOf(child), laptop);
        assert.equal(app.cwdOf(child), view.home);
        await idle();
    });

    it("comes back to this server from a session on another computer", async () => {
        const source = await sourceOf(owner(app), { computer: laptop });

        assert.match(
            await start(source, owner(app), { computer: "This server", folder: apart }),
            /^Started linked session/,
        );

        const child = newest(source, owner(app));

        assert.equal(app.runnerOf(child), undefined);
        assert.equal(app.cwdOf(child), apart);
        assert.equal(app.sessionMeta(child)?.runnerPermission, undefined);
        // This server's own extensions, never the fixed list of its source's computer; and no switch.
        assert.ok(
            !Array.isArray((await app.harness.snapshot(AgentDoc, child, context))?.extensions),
        );
        assert.equal(app.otherComputers(child), false);
        assert.equal(app.runnerOf(source), laptop);
        await idle();

        // Without a folder: where a new session starts here.
        await start(source, owner(app), { computer: "This server" });
        assert.equal(app.cwdOf(newest(source, owner(app))), app.defaultCwd);
        await idle();
    });

    it("starts in another folder of its source's computer when the call names a folder alone", async () => {
        const source = await sourceOf(owner(app));

        await start(source, owner(app), { folder: apart });

        const aside = newest(source, owner(app));

        assert.equal(app.runnerOf(aside), undefined);
        assert.equal(app.cwdOf(aside), apart);
        await idle();

        // Neither named: beside its source, as every linked session is.
        await start(source, owner(app));

        const beside = newest(source, owner(app));

        assert.notEqual(beside, aside);
        assert.equal(app.runnerOf(beside), undefined);
        assert.equal(app.cwdOf(beside), work);
        await idle();
    });

    it("takes a message from its source on the other computer", async () => {
        const source = await sourceOf(owner(app));
        const said = await start(source, owner(app), { computer: "Laptop", folder: there });
        const address = /^Started linked session (\S+) /.exec(said)?.[1];

        assert.ok(address);
        await idle();
        assert.match(
            await team(source, owner(app), { action: "send", to: address, message: "More." }),
            new RegExp(`^Message taken by ${address}\\.`),
        );
        await idle();
    });
});

describe("the session's switch", () => {
    it("changes what the team tool says it takes only while it is on", async () => {
        const off = await offered(await sourceOf(owner(app), { on: false }));
        const on = await offered(await sourceOf(owner(app)));

        assert.ok(!off.parameters.includes("computer"));
        assert.ok(!off.parameters.includes("folder"));
        assert.ok(off.parameters.includes("cwd"));
        assert.ok(!off.actions.includes("computers"));
        assert.ok(!off.description.includes("computer"));

        assert.ok(on.parameters.includes("computer"));
        assert.ok(on.parameters.includes("folder"));
        assert.equal(
            on.folder,
            "start: a folder on its computer; left out: this folder, or its home on another computer",
        );
        assert.ok(on.actions.includes("computers"));
        // One name for the folder: `folder` takes the place of `cwd`, where `cwd` stands. No other parameter differs.
        assert.ok(!on.parameters.includes("cwd"));
        assert.deepEqual(
            on.parameters
                .filter((name) => name !== "computer")
                .map((name) => (name === "folder" ? "cwd" : name)),
            off.parameters,
        );
        // Nothing else of the description differs.
        assert.equal(on.description, `${off.description} computers: the computers and their load.`);
    });

    it("adds only the approved status hint to the subagent description while on", async () => {
        const person = owner(app);
        const off = await offered(await sourceOf(person, { on: false }), "subagent");
        const on = await offered(await sourceOf(person), "subagent");

        assert.equal(
            on.description,
            `${off.description} Without a name, status also lists the computers and their load.`,
        );
        assert.ok(!off.description.includes("computers"));
    });

    it("refuses a computer while it is off, in the words for no computer, and does not read a folder", async () => {
        const off = await sourceOf(owner(app), { on: false });

        assert.equal(
            await start(off, owner(app), { computer: "Laptop", folder: there }),
            refusal('No computer named "Laptop".'),
        );
        assert.equal(startedBy(off, owner(app)).length, 0, "no session was started");

        await start(off, owner(app), { folder: apart });
        assert.equal(app.cwdOf(newest(off, owner(app))), work);
        // The tool has no such action there: the call does not pass its parameters' check.
        assert.match(
            await team(off, owner(app), { action: "computers" }),
            /^<harness>\n\[error\] Validation failed for tool "team":/,
        );
        await idle();
    });

    it("selects every extension of the switch, and none of them once it is off", () => {
        assert.deepEqual(OTHER_COMPUTERS_EXTENSIONS, [
            OTHER_COMPUTERS_EXTENSION,
            OTHER_COMPUTERS_TEAM_EXTENSION,
        ]);
        assert.deepEqual(switched(undefined, true), { add: [...OTHER_COMPUTERS_EXTENSIONS] });
        // One switched on by a version that selected the subagents' part alone becomes whole, and stays as it is after.
        assert.deepEqual(switched({ add: ["mine", OTHER_COMPUTERS_EXTENSION] }, true), {
            add: ["mine", ...OTHER_COMPUTERS_EXTENSIONS],
        });
        assert.deepEqual(switched(switched(["a", OTHER_COMPUTERS_EXTENSION], true), true), [
            "a",
            ...OTHER_COMPUTERS_EXTENSIONS,
        ]);
        assert.deepEqual(switched(["a", ...OTHER_COMPUTERS_EXTENSIONS], false), ["a"]);
        assert.equal(switched({ add: [...OTHER_COMPUTERS_EXTENSIONS] }, false), undefined);
    });
});

describe("what a start is refused", () => {
    it("a name that is no computer, and a computer the person is not chosen for, in the same words and no others", async () => {
        const source = await sourceOf(owner(app));

        assert.equal(
            await start(source, owner(app), { computer: "Nope" }),
            refusal('No computer named "Nope".'),
        );
        assert.equal(startedBy(source, owner(app)).length, 0, "no session was started");

        // Sam is chosen for this server alone.
        const theirs = await sourceOf(sam);

        assert.equal(
            await start(theirs, sam, { computer: "Laptop", folder: there }),
            refusal('No computer named "Laptop".'),
        );
        assert.equal(
            await start(theirs, sam, { computer: laptop }),
            refusal(`No computer named "${laptop}".`),
        );
        assert.equal(startedBy(theirs, sam).length, 0, "no session was started");
    });

    it("a folder there that the person was not given, with the tool's own advice", async () => {
        const source = await sourceOf(gale);

        asked.length = 0;

        const said = await start(source, gale, { computer: "Laptop", folder: thereToo });

        assert.match(said, /^<harness>\n\[error\] You were not given this folder\. /);
        assert.ok(said.includes(TELL));
        assert.equal(startedBy(source, gale).length, 0, "no session was started");
        assert.equal(asked.length, 0, "nobody was asked for a folder that is not theirs");
    });

    it("a sandbox session", async () => {
        const remove = app.registerWorkspaceProvider("sandbox", {
            isolated: true as const,
            env: (): ExecutionEnv => new NodeExecutionEnv({ cwd: there }),
            resolveCwd: async (cwd: string) => cwd,
        });

        try {
            const source = await newSession(app, "sandbox://sb1/workspace");

            await app.commands.otherComputers(source, owner(app), true);
            await say(app, source, "hello");
            assert.equal(app.isIsolatedConversation(source), true);

            await assert.rejects(
                app.linkedSessions.start(
                    source,
                    { message: "a task", computer: "Laptop" },
                    crypto.randomUUID(),
                ),
                {
                    status: 403,
                    computer: true,
                    message: "A sandbox session cannot start work on another computer.",
                },
            );
            assert.equal(startedBy(source, owner(app)).length, 0, "no session was started");
        } finally {
            remove();
        }
    });
});

describe("the extension host's linked sessions", () => {
    it("uses the same computer rules and keeps a start with no target on its source's computer", async () => {
        const person = owner(app);
        const api = app.linkedSessions.forExtension(() => false);
        const source = await sourceOf(person);
        const remote = await api.start(
            source,
            { message: "Ready?", computer: "Laptop", cwd: there, report: "none" },
            "extension-remote",
        );

        assert.equal(app.runnerOf(remote.session), laptop);
        assert.equal(app.cwdOf(remote.session), there);
        assert.equal(remote.answers, false);
        assert.ok((await api.list(source)).some((row) => row.address === remote.address));

        const off = await sourceOf(person, { computer: laptop, on: false });

        await assert.rejects(
            api.start(off, { message: "Ready?", computer: "This server" }, "extension-refused"),
            { message: 'No computer named "This server".' },
        );
        assert.equal(startedBy(off, person).length, 0);

        const same = await api.start(off, { message: "Ready?", cwd: there }, "extension-same");

        assert.equal(app.runnerOf(same.session), laptop);
        assert.equal(app.cwdOf(same.session), there);
        await idle();
    });
});

describe("where linked sessions are listed", () => {
    it("adds the exact suffix to a remote row and leaves a local row unchanged", async () => {
        const person = owner(app);
        const api = app.linkedSessions.forExtension(() => false);
        const source = await sourceOf(person);
        const remote = await api.start(
            source,
            { title: "Remote", message: "Ready?", computer: "Laptop", cwd: there, report: "none" },
            "list-remote",
        );
        const local = await api.start(
            source,
            { title: "Local", message: "Ready?", report: "none" },
            "list-local",
        );

        await idle();

        const found = await api.list(source);

        assert.equal(found.find((row) => row.address === remote.address)?.computer, "Laptop");
        assert.ok(
            !Object.hasOwn(
                found.find((row) => row.address === local.address)!,
                "computer",
            ),
        );
        assert.deepEqual(
            (await team(source, person, { action: "list" })).split("\n").sort(),
            [
                `${remote.address} · “Remote” · idle · “${there}” · on "Laptop"`,
                `${local.address} · “Local” · idle · “${work}”`,
            ].sort(),
        );
    });

    it("keeps the name out for an audience with session access but no computer access", async () => {
        const person = owner(app);
        const api = app.linkedSessions.forExtension(() => false);
        const source = await sourceOf(person);
        const remote = await api.start(
            source,
            { title: "Review", message: "Ready?", computer: "Laptop", cwd: there, report: "none" },
            "list-shared",
        );

        await idle();

        const { user: viewer } = await addPerson(app, "Scoped reader", "viewer", [
            String(source),
            String(remote.session),
        ]);

        assert.equal(app.canSee(viewer, source), true);
        assert.equal(app.canSee(viewer, remote.session), true);
        assert.equal(app.policy.lists(viewer, laptop), false);

        const row = (await api.list(source)).find((entry) => entry.address === remote.address)!;

        assert.equal(row.title, "Review");
        assert.ok(!Object.hasOwn(row, "computer"));
        assert.equal(
            await team(source, person, { action: "list" }),
            `${remote.address} · “Review” · idle · “${there}”`,
        );
    });
});

describe("a guest's approval", () => {
    it("is asked of who is in charge of the computer, and the session starts once it is allowed", async () => {
        const source = await sourceOf(gale);

        asked.length = 0;
        assert.match(
            await start(source, gale, { computer: "Laptop", folder: there }),
            /^Started linked session/,
        );
        assert.equal(asked.length, 1);
        assert.equal(asked[0]!.folder, there);

        const child = newest(source, gale);

        assert.equal(app.runnerOf(child), laptop);
        assert.equal(app.sessionMeta(child)?.createdBy, gale.id);
        await idle();
    });

    it("refuses a wrong code for a team start on another computer", async () => {
        const source = await sourceOf(gale);

        linkAuthenticator(app, gale);
        asked.length = 0;
        answer = () => undefined;
        const starting = start(source, gale, { computer: "Laptop", folder: there });

        try {
            await until(() => asked.length === 1, "the team's request for a code");
            const request = asked[0]!;

            assert.equal(request.computer, laptop);
            assert.equal(request.code, true);
            await assert.rejects(
                app.folderRequests.approve(gale, request.id, { method: "totp", code: "00000" }),
                { status: 400, message: "That code is wrong or used. Try the next one." },
            );
            assert.ok(app.folderRequests.list(gale).some((each) => each.id === request.id));
            assert.equal(startedBy(source, gale).length, 0, "no session was started");
            await app.folderRequests.approve(owner(app), request.id, { method: "owner" });
            assert.match(await starting, /^Started linked session/);
            assert.equal(app.runnerOf(newest(source, gale)), laptop);
            await idle();
        } finally {
            answer = () => true;
            const waiting = app.folderRequests.list(gale).find((each) => each.computer === laptop);

            if (waiting !== undefined) {
                app.folderRequests.deny(gale, waiting.id);
            }

            await starting;
        }
    });

    it("refuses the start when it is not allowed", async () => {
        const source = await sourceOf(gale);

        asked.length = 0;
        answer = () => false;

        try {
            assert.equal(
                await start(source, gale, { computer: "Laptop", folder: there }),
                refusal(`This folder was not allowed.${TELL}`),
            );
            assert.equal(asked.length, 1);
            assert.equal(startedBy(source, gale).length, 0, "no session was started");
        } finally {
            answer = () => true;
        }
    });

    it("stops waiting when the person stops Pi", async () => {
        const source = await sourceOf(gale);

        asked.length = 0;
        // Whoever is in charge leaves the request waiting.
        answer = () => undefined;

        try {
            const { submissionId } = await app.commands.submit(source, gale, {
                text: `TEAM ${JSON.stringify({ action: "start", message: "Check.", computer: "Laptop", folder: there })}`,
                requestId: crypto.randomUUID(),
            });

            await until(() => asked.length === 1, "the request to reach who is in charge");
            await app.commands.abort(source, gale);
            await (await app.harness.submission(submissionId, context))!.wait(context);
            await until(
                () => app.folderRequests.list(owner(app)).length === 0,
                "the request to be withdrawn",
            );
            assert.equal(startedBy(source, gale).length, 0, "no session was started");
        } finally {
            answer = () => true;
        }
    });
});

describe("the computers the team tool lists", () => {
    it("lists each computer the person may start on, with what it has free, while the switch is on", async () => {
        const source = await sourceOf(owner(app));
        const said = (await team(source, owner(app), { action: "computers" })).split("\n");

        assert.equal(said.length, 2);
        assert.match(
            said[0]!,
            new RegExp(
                `^This server · this one · online · ${ownSystem} · \\d+ working · load \\d+\\.\\d of \\d+ · [\\d.]+ GB memory free · [\\d.]+ GB disk free · home `,
            ),
        );
        assert.match(said[1]!, new RegExp(`^Laptop · online · ${system()} · \\d+ working · `));
    });

    it("says there are none to a person with one computer", async () => {
        assert.equal(
            await team(await sourceOf(sam), sam, { action: "computers" }),
            "No other computers.",
        );
    });
});

describe("the Computers line of the system prompt", () => {
    it("names the computers of the session's starter, with this one marked, only while the switch is on", async () => {
        const on = await sourceOf(owner(app));
        const off = await sourceOf(owner(app), { on: false });

        assert.equal(
            await lineOf(on, owner(app)),
            `Computers: This server (${ownSystem}, this one), Laptop (${system()})`,
        );
        assert.equal(app.computersLine(on), await lineOf(on, owner(app)));
        assert.equal(await lineOf(off, owner(app)), offLine);
        assert.equal(app.computersLine(off), offLine);

        // Switched off again: the names go, and the off note takes their place.
        await app.commands.otherComputers(on, owner(app), false);
        assert.equal(await lineOf(on, owner(app)), offLine);

        // From a session there, that computer is "this one".
        assert.equal(
            await lineOf(await sourceOf(owner(app), { computer: laptop }), owner(app)),
            `Computers: This server (${ownSystem}), Laptop (${system()}, this one)`,
        );
    });

    it("is not in a linked session or a subagent of that session", async () => {
        const source = await sourceOf(owner(app));

        await start(source, owner(app), { computer: "Laptop", folder: there });

        const child = newest(source, owner(app));

        await idle();
        assert.equal(app.computersLine(child), undefined);
        assert.equal(await lineOf(child, owner(app)), undefined);

        const { submissionId } = await app.commands.submit(source, owner(app), {
            text: `SUB ${JSON.stringify({ action: "spawn", name: "kid", message: "KID-TASK" })}`,
            requestId: crypto.randomUUID(),
        });

        await (await app.harness.submission(submissionId, context))!.wait(context);

        const kid = (await app.harness.snapshot(SubagentsDoc, source, context))?.agents.kid;

        assert.ok(kid, "the subagent was spawned");
        await until(
            () => requests.some((each) => each.includes("You are the subagent")),
            "the subagent's first request",
        );
        await idle();
        assert.equal(app.computersLine(kid.conversationId), undefined);
        assert.ok(
            requests
                .filter((each) => each.includes("You are the subagent"))
                .every((each) => !each.includes("Computers: ") && !each.includes(offLine)),
            "no request of a subagent carries the line",
        );
        // Its session still has it.
        assert.notEqual(app.computersLine(source), undefined);
    });

    it("is not there for a starter with one computer, whoever sends the message", async () => {
        const theirs = await sourceOf(sam);

        assert.equal(await lineOf(theirs, sam), undefined);
        // The owner, with two computers, writes in Sam's session: the line is still Sam's, so the prompt does not change.
        assert.equal(await lineOf(theirs, owner(app)), undefined);
    });

    it("does not mention the off switch to a session shared outside its computer audience", async () => {
        const source = await sourceOf(gale, { on: false });

        assert.equal(await lineOf(source, gale), offLine);
        await app.commands.shareSession(source, owner(app), [sam.id]);
        assert.equal(await lineOf(source, gale), undefined);
    });

    it("holds only computers that everyone who sees the session is told of, and says nothing of the rest", async () => {
        const source = await sourceOf(gale);

        assert.equal(
            await lineOf(source, gale),
            `Computers: This server (${ownSystem}, this one), Laptop (${system()})`,
        );

        // Shared with Sam, who is not told of the other computer: one computer is left, so there is no line at all.
        await app.commands.shareSession(source, owner(app), [sam.id]);
        assert.equal(await lineOf(source, gale), undefined);
    });
});

describe("the Computers line in a session that someone else writes in", () => {
    it("stays the starter's, and says only the name of a computer that someone who sees it may not use", async () => {
        // Gale links a computer of her own: the owner of Pi Pocket lists it (to unlink it) and does not use it.
        app.accessChanges.setRight(owner(app), {
            person: gale.id,
            right: "linksRunners",
            on: true,
        });

        const linked = linkInProcess(
            (request) => app.runners.redeem(request),
            app.runners.makeCode("Tablet", gale.id).code,
        );
        const tablet = new Runner({
            ...runnerOptions,
            link: { server: runnerOptions.link.server, ...linked },
            cwd: thereToo,
        });

        tablet.start();
        // An unlinked computer's runner ends with an error: nobody else waits for that.
        tablet.finished.catch(() => {});

        try {
            await until(() => app.runners.link(linked.id).online, "the tablet to connect");

            // The owner sees every session on this server, so they read what Pi is told in Gale's.
            const source = await sourceOf(gale);
            const hers = `Computers: This server (${ownSystem}, this one), Laptop (${system()}), Tablet`;

            assert.equal(app.policy.lists(owner(app), linked.id), true);
            assert.equal(app.policy.mayUse(owner(app), linked.id), false);
            assert.equal(await lineOf(source, gale), hers);
            // The owner may start on two of the three. They write here: the line does not become theirs, so the
            // prompt, and its cache, stay as they were.
            assert.equal(await lineOf(source, owner(app)), hers);
            // A start still asks the rights of who Pi works for then: the tablet is no computer of the owner's.
            assert.equal(
                await start(source, owner(app), { computer: "Tablet" }),
                refusal('No computer named "Tablet".'),
            );
        } finally {
            await app.unlinkRunner(linked.id);
            await tablet.stop().catch(() => {});
            app.accessChanges.setRight(owner(app), {
                person: gale.id,
                right: "linksRunners",
                on: false,
            });
        }
    });
});

/** The owner's PiP, with the scripted model. */
async function pip(): Promise<ConversationId> {
    const id = await app.pip.ensure(owner(app));

    await app.commands.configure(id, owner(app), {
        model: { provider: "faux", modelId: "faux-1" },
        thinkingLevel: "off",
    });

    return id;
}

/** What the tool `name` answered PiP, when its person asked for a call of it with `args`. */
async function pipCall(name: string, args: Record<string, unknown> = {}) {
    const id = await pip();
    const { submissionId } = await app.commands.submit(id, owner(app), {
        text: `CALL ${name} ${JSON.stringify(args)}`,
        requestId: crypto.randomUUID(),
    });

    await (await app.harness.submission(submissionId, context))!.wait(context);

    return lastToolText(id);
}

/** The sessions the owner has that are no linked session, by id. */
const own = () =>
    new Set(
        app
            .sessions(owner(app))
            .filter((each) => each.linkedFrom === undefined)
            .map((each) => each.id),
    );

/** The one session PiP's call made, after `before` was read. */
function made(before: Set<number>): ConversationId {
    const ids = [...own()].filter((each) => !before.has(each));

    assert.equal(ids.length, 1, "one session was started");

    return ids[0] as unknown as ConversationId;
}

/** The tools of a conversation, by name, with what each takes. */
async function toolsOf(id: ConversationId) {
    const agent = await (await app.conversation(id)).agent(context);

    return new Map(
        [...agent.tools, ...agent.deferred, ...agent.callable].map((each) => [
            each.name,
            Object.keys((each.parameters as { properties?: object }).properties ?? {}),
        ]),
    );
}

describe("PiP and its person's computers", () => {
    it("has a computers tool, a computer for its start, and the line in its prompt; a session has none of them", async () => {
        const id = await pip();
        const tools = await toolsOf(id);

        assert.deepEqual((await app.agentState(id))?.extensions, [
            ...PIP_EXTENSIONS,
            PIP_COMPUTERS_EXTENSION,
        ]);
        assert.deepEqual(tools.get("computers"), []);
        assert.ok(tools.get("session_start")!.includes("computer"));

        const marker = `MARK-${crypto.randomUUID()}`;
        const { submissionId } = await app.commands.submit(id, owner(app), {
            text: marker,
            requestId: crypto.randomUUID(),
        });

        await (await app.harness.submission(submissionId, context))!.wait(context);
        // Its person's computers, with this server as where a start without a computer goes.
        assert.equal(
            lineIn(marker, "pip_environment"),
            `Computers: This server (${ownSystem}, this one), Laptop (${system()})`,
        );

        // No session gets PiP's part, with its switch on or off.
        for (const on of [true, false]) {
            const session = await toolsOf(await sourceOf(owner(app), { on }));

            assert.equal(session.has("computers"), false);
            assert.equal(session.has("session_start"), false);
        }
    });

    it("lists its person's computers with what each has free", async () => {
        const said = (await pipCall("computers")).split("\n");

        assert.equal(said.length, 2);
        assert.match(
            said[0]!,
            new RegExp(`^This server · this one · online · ${ownSystem} · \\d+ working · `),
        );
        assert.match(said[1]!, new RegExp(`^Laptop · online · ${system()} · \\d+ working · `));
    });

    it("starts a session on the computer its call names, as its person's, and on this server when it names none", async () => {
        let before = own();

        assert.match(
            await pipCall("session_start", { computer: "Laptop", folder: there, title: "Farjob" }),
            /^Started session \/s\/\d+\. The session is on faux\/faux-1 with thinking off\.$/,
        );

        const far = made(before);

        assert.equal(app.runnerOf(far), laptop);
        assert.equal(app.cwdOf(far), there);
        assert.equal(app.sessionMeta(far)!.createdBy, owner(app).id);
        // Only a person turns a session's switch on.
        assert.equal(app.otherComputers(far), false);

        before = own();
        assert.match(await pipCall("session_start", { title: "Nearjob" }), /^Started session/);

        const near = made(before);

        assert.equal(app.runnerOf(near), undefined);

        // The list says where a session is when that is not this server, and finds it by its computer's name.
        const listed = (await pipCall("sessions", { query: "laptop farjob" })).split("\n");

        assert.ok(listed[0]!.includes(`· ${there} on Laptop · `), listed[0]!);
        assert.ok(listed[0]!.startsWith(`#${String(far)} `));

        const here = (await pipCall("sessions", { query: "nearjob" })).split("\n");

        assert.ok(here[0]!.startsWith(`#${String(near)} `));
        assert.ok(!here[0]!.includes(" on "), here[0]!);
        // The folders a start without a computer can go to: none of another computer's.
        assert.ok(here.at(-1)!.startsWith("Folders in use: "));
        assert.ok(!here.at(-1)!.includes(there), here.at(-1)!);

        assert.ok(
            (await pipCall("session_read", { session: Number(far) })).includes(
                `\nFolder: ${there} on Laptop\n`,
            ),
        );
        assert.ok(
            !(await pipCall("session_read", { session: Number(near) })).includes(" on Laptop"),
        );
    });

    it("is refused a name that is no computer, and a repository together with another computer, and starts nothing", async () => {
        const before = own();

        assert.equal(
            await pipCall("session_start", { computer: "Nowhere", title: "Lost" }),
            refusal('No computer named "Nowhere".'),
        );
        assert.equal(
            await pipCall("session_start", { computer: "Laptop", repo: "owner/name" }),
            refusal("A repository's checkout is on this server."),
        );
        assert.deepEqual(own(), before);
    });

    it("takes an empty folder, repository, title, model and computer as left out", async () => {
        // What a model that fills every parameter sends for a start on another computer.
        let before = own();

        assert.match(
            await pipCall("session_start", {
                computer: "Laptop",
                folder: "",
                repo: "",
                model: "",
                title: "Blanks there",
            }),
            /^Started session \/s\/\d+\. The session is on faux\/faux-1 with thinking off\.$/,
        );
        assert.equal(app.runnerOf(made(before)), laptop);

        before = own();
        assert.match(
            await pipCall("session_start", {
                computer: "",
                folder: "",
                repo: "",
                model: "",
                title: "",
            }),
            /^Started session \/s\/\d+\. The session is on faux\/faux-1 with thinking off\.$/,
        );

        const here = made(before);

        assert.equal(app.runnerOf(here), undefined);
        assert.equal(app.cwdOf(here), app.defaultCwd);
    });
});

describe("the owner's PiP on a computer linked by a guest", () => {
    let tablet: Runner;
    let target: string;

    before(async () => {
        app.accessChanges.setRight(owner(app), {
            person: gale.id,
            right: "linksRunners",
            on: true,
        });
        const linked = linkInProcess(
            (request) => app.runners.redeem(request),
            app.runners.makeCode("Guest Tablet", gale.id).code,
        );

        target = linked.id;
        tablet = new Runner({
            ...runnerOptions,
            link: { server: runnerOptions.link.server, ...linked },
            cwd: thereToo,
        });
        app.config.setUsers(target, [owner(app).id]);
        app.config.setGivenFolders(target, owner(app).id, [thereToo]);
        tablet.start();
        tablet.finished.catch(() => {});
        await until(() => app.runners.link(target).online, "the guest's tablet to connect");
    });

    after(async () => {
        await tablet?.stop();

        if (target !== undefined) {
            await app.unlinkRunner(target);
        }

        app.accessChanges.setRight(owner(app), {
            person: gale.id,
            right: "linksRunners",
            on: false,
        });
    });

    for (const outcome of ["Allow", "Stop", "denial"] as const) {
        it(`PiP waits for the guest linker's Allow: ${outcome}`, async () => {
            const person = owner(app);
            const id = await pip();
            const sessions = () => app.sessions().filter((each) => each.runner === target);
            const count = sessions().length;
            const pending = () =>
                app.folderRequests.list(gale).find((each) => each.computer === target);
            const args = { computer: "Guest Tablet", folder: thereToo, title: `PiP: ${outcome}` };

            assert.equal(app.policy.inCharge(gale, target), true);
            assert.equal(app.policy.inCharge(person, target), false);
            const { submissionId } = await app.commands.submit(id, person, {
                text: `CALL session_start ${JSON.stringify(args)}`,
                requestId: crypto.randomUUID(),
            });
            const submission = (await app.harness.submission(submissionId, context))!;

            try {
                await until(
                    () => pending() !== undefined,
                    "PiP's request to reach the guest linker",
                );
                const request = pending()!;

                assert.equal(request.person, person.id);
                assert.equal(request.kind, "new");
                assert.equal(request.folder, thereToo);
                assert.equal(sessions().length, count, "PiP has not started a session yet");
                await assert.rejects(
                    app.folderRequests.approve(person, request.id, { method: "owner" }),
                    {
                        status: 403,
                        message: "Only whoever is in charge of Guest Tablet can allow this.",
                    },
                );

                if (outcome === "Allow") {
                    await app.folderRequests.approve(gale, request.id, { method: "owner" });
                } else if (outcome === "Stop") {
                    await app.commands.abort(id, person);
                } else {
                    app.folderRequests.deny(gale, request.id);
                }

                await until(() => pending() === undefined, "PiP's approval request to end");
                await submission.wait(context);

                if (outcome === "Allow") {
                    assert.match(await lastToolText(id), /^Started session \/s\//);
                    assert.equal(sessions().length, count + 1);
                    const child = sessions().find((each) => each.title === args.title)!;

                    assert.equal(
                        app.sessionMeta(child.id as unknown as ConversationId)?.createdBy,
                        person.id,
                    );
                    assert.equal(app.folderApprovals.get(String(child.id))?.by, gale.id);
                } else {
                    if (outcome === "denial") {
                        assert.match(await lastToolText(id), /This folder was not allowed\./);
                    }

                    assert.equal(sessions().length, count, "PiP did not start a session");
                }
            } finally {
                const waiting = pending();

                if (waiting !== undefined) {
                    app.folderRequests.deny(gale, waiting.id);
                }

                await submission.wait(context);
            }
        });
    }
});

describe("a PiP whose person gets a second computer, and loses it", () => {
    it("gets its part for other computers when the computer is linked, and runs as before once it is removed", async () => {
        const other = await openApp(scriptedModel(route), join(root, "data-pip"));

        try {
            const id = await other.pip.ensure(owner(other));
            const extensions = async () => (await other.agentState(id))?.extensions;
            const names = async () =>
                (await (await other.conversation(id)).agent(context)).tools.map(
                    (each) => each.name,
                );

            // One computer: exactly what PiP ran with before there was a part for other computers.
            assert.deepEqual(await extensions(), [...PIP_EXTENSIONS]);
            assert.equal((await names()).includes("computers"), false);
            assert.equal(other.pip.computersLine(id), undefined);

            // Linked is enough: whether it is connected changes too often to rewrite a prompt for.
            const { code } = other.runners.makeCode("Desk", owner(other).id);
            const linked = linkInProcess((request) => other.runners.redeem(request), code);

            await other.pip.retuned();
            assert.deepEqual(await extensions(), [...PIP_EXTENSIONS, PIP_COMPUTERS_EXTENSION]);
            assert.equal((await names()).includes("computers"), true);
            assert.match(other.pip.computersLine(id)!, /^Computers: This server \(.*\), Desk$/);

            other.runners.remove(linked.id);
            await other.pip.retuned();
            assert.deepEqual(await extensions(), [...PIP_EXTENSIONS]);
            assert.equal((await names()).includes("computers"), false);
        } finally {
            await other.close();
        }
    });
});

describe("a computer that is offline", () => {
    it("refuses the start at once in plain words, and starts nothing elsewhere", async () => {
        const source = await sourceOf(owner(app));
        const sessions = own();

        await runner.stop();
        await until(() => !app.runners.link(laptop).online, "the runner to be offline");

        try {
            assert.equal(
                await start(source, owner(app), { computer: "Laptop", folder: there }),
                refusal("Laptop is offline. Nothing was started."),
            );
            assert.equal(startedBy(source, owner(app)).length, 0, "no session was started");
            const line = (await team(source, owner(app), { action: "computers" })).split("\n")[1]!;

            assert.match(line, /^Laptop · offline/);
            assert.ok(!line.includes("working"));
            assert.ok(!line.includes("memory free"));
            // Its name stays in the prompt: connected or not is the tool's to say.
            assert.match(app.computersLine(source)!, /Laptop/);
            // PiP is refused in the same words, and keeps its part: the computer is still its person's.
            assert.equal(
                await pipCall("session_start", { computer: "Laptop", folder: there }),
                refusal("Laptop is offline. Nothing was started."),
            );
            assert.deepEqual(own(), sessions);
            const far = (await pipCall("computers")).split("\n")[1]!;

            assert.match(far, /^Laptop · offline/);
            assert.ok(!far.includes("working"));
        } finally {
            runner = new Runner(runnerOptions);
            runner.start();
            await until(() => app.runners.link(laptop).online, "the runner to connect again");
        }

        assert.match(
            await start(source, owner(app), { computer: "Laptop", folder: there }),
            /^Started linked session/,
        );
        await idle();
    });
});

describe("the switch without Subagents", () => {
    it("is offered while Agent Teams is on, and refused once neither is", async () => {
        const source = await sourceOf(owner(app), { on: false });

        await app.setExtensionEnabled(owner(app), "subagents.ts", false);

        try {
            await app.commands.otherComputers(source, owner(app), true);
            assert.equal(app.otherComputers(source), true);
            assert.ok((await offered(source)).parameters.includes("computer"));
            await app.commands.otherComputers(source, owner(app), false);

            await app.setExtensionEnabled(owner(app), "agent-teams.ts", false);
            await assert.rejects(app.commands.otherComputers(source, owner(app), true), {
                status: 409,
                message: "Subagents and Agent Teams are turned off in Extensions.",
            });
            assert.equal(app.otherComputers(source), false);
            // Off is always allowed.
            await app.commands.otherComputers(source, owner(app), false);
        } finally {
            await app.setExtensionEnabled(owner(app), "agent-teams.ts", true);
            await app.setExtensionEnabled(owner(app), "subagents.ts", true);
        }
    });
});

describe("a session switched on before the team tool had its part", () => {
    it("has every extension of the switch after a restart, and one that was off stays off", async () => {
        const data = join(root, "data-earlier");
        const model = scriptedModel(route);
        let earlier = await openApp(model, data);

        try {
            earlier.config.lastModel ??= {
                provider: "faux",
                modelId: "faux-1",
                thinkingLevel: "off",
            };

            const { id: on } = await earlier.commands.createSession(owner(earlier), { cwd: work });
            const { id: off } = await earlier.commands.createSession(owner(earlier), { cwd: work });

            // As a version before this one saved the switch: the subagents' part alone.
            await earlier.harness.commit(async (tx) => {
                (await tx.doc(AgentDoc, on)).extensions = { add: [OTHER_COMPUTERS_EXTENSION] };
            }, context);
            await earlier.close();
            earlier = await openApp(model, data);

            assert.deepEqual((await earlier.harness.snapshot(AgentDoc, on, context))?.extensions, {
                add: [...OTHER_COMPUTERS_EXTENSIONS],
            });
            assert.equal(earlier.otherComputers(on), true);
            assert.equal(
                (await earlier.harness.snapshot(AgentDoc, off, context))?.extensions,
                undefined,
            );
            assert.equal(earlier.otherComputers(off), false);
        } finally {
            await earlier.close();
        }
    });
});
