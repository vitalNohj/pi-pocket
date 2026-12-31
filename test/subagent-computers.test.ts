// A session's switch lets Pi start a subagent on another computer, or in another folder (`src/server/agent-computers.ts`,
// `computer` and `folder` of the subagent tool's spawn). The subagent gets the rights of the person Pi works for, as a
// new session of theirs there would: each rule here has one spawn that goes through and one that is refused. The "other
// computer" is this one, through a real runner, in a folder of its own (as in `remote-sessions.test.ts`).
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import type { FauxResponseStep, SystemMessage } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { AgentDoc, type ConversationId } from "@earendil-works/pi-durable";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { Runner, type RunnerOptions } from "../packages/runner/src/runner.ts";
import { THIS_SERVER } from "../src/server/access.ts";
import {
    computerLines,
    OTHER_COMPUTERS_EXTENSION,
    placedExtensions,
    placeFor,
} from "../src/server/agent-computers.ts";
import type { User } from "../src/server/config.ts";
import { BackgroundDoc, DeletedDoc, SubagentsDoc } from "../src/server/docs.ts";
import type { FolderRequestView } from "../src/server/folder-requests.ts";
import { createHandler } from "../src/server/http.ts";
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
/** Chosen for the other computer, with `there` given: asked for an approval at each start there. */
let gale: User;
/** Chosen for this server only. */
let sam: User;

/** The approvals the server asked for, and how the owner answers them: yes, unless a test says otherwise. */
const asked: FolderRequestView[] = [];
let answer: (request: FolderRequestView) => boolean | undefined = () => true;

let stopAnswering: () => void = () => {};

const childPrompts: SystemMessage[] = [];

/**
 * Pi calls the subagent tool when a person's message says `SUB {…}`, and answers anything else in a line. A subagent
 * prints its folder with a command, so a test reads where it ran, and then answers.
 */
const route: FauxResponseStep = (request) => {
    const all = JSON.stringify((request as { messages: unknown[] }).messages);
    const { role, text } = lastText(request as never);

    if (all.includes("You are the subagent")) {
        const system = request.messages.find(
            (each): each is SystemMessage => each.role === "system",
        );

        if (system !== undefined) {
            childPrompts.push(system);
        }

        return role === "toolResult"
            ? fauxAssistantMessage([fauxText(`ran in ${text}`)])
            : fauxAssistantMessage([fauxToolCall("bash", { command: "pwd" })], {
                  stopReason: "toolUse",
              });
    }

    const called = role === "user" ? /SUB (\{.*\})/.exec(text) : null;

    return called === null
        ? fauxAssistantMessage([fauxText(role === "toolResult" ? "Read." : `echo: ${text}`)])
        : fauxAssistantMessage(
              [
                  fauxToolCall(
                      "subagent",
                      JSON.parse(called[1]!) as Parameters<typeof fauxToolCall>[1],
                  ),
              ],
              { stopReason: "toolUse" },
          );
};

/** A refusal of the tool, as Pi reads it: the harness marks a failed call's words as an error. */
const refusal = (words: string) => `<harness>\n[error] ${words}\n</harness>`;

/** The newest tool result's text in a conversation. */
async function lastToolText(id: ConversationId): Promise<string> {
    const view = await (await app.harness.conversation(id, context))!.context(context);
    const result = view.messages.findLast((message) => message.role === "toolResult");

    return ((result?.content ?? []) as { type: string; text?: string }[])
        .map((part) => part.text ?? "")
        .join("\n");
}

/** What the subagent tool answered Pi in `source`, when `person` asked for a call of it with `args`. */
async function tool(source: ConversationId, person: User, args: Record<string, unknown>) {
    const { submissionId } = await app.commands.submit(source, person, {
        text: `SUB ${JSON.stringify(args)}`,
        requestId: crypto.randomUUID(),
    });

    await (await app.harness.submission(submissionId, context))!.wait(context);

    return lastToolText(source);
}

const spawn = (source: ConversationId, person: User, name: string, where: object = {}) =>
    tool(source, person, { action: "spawn", name, message: "Check.", ...where });

const agents = async (source: ConversationId) =>
    (await app.harness.snapshot(SubagentsDoc, source, context))?.agents ?? {};

/** The subagent `name` of `source`, once it printed its folder and stopped work. */
async function ran(source: ConversationId, name: string, folder: string) {
    const record = (await agents(source))[name];

    assert.ok(record, `the subagent ${name} was spawned`);
    await until(
        async () =>
            (await lastToolText(record.conversationId)).includes(folder) &&
            !app.isBusy(record.conversationId),
        `${name} to print ${folder}`,
        20_000,
    );

    return record;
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
    {
        computer = THIS_SERVER,
        cwd,
        on = true,
    }: { computer?: string; cwd?: string; on?: boolean } = {},
) {
    const { id } = await app.commands.createSession(
        person,
        {
            cwd: cwd ?? (computer === THIS_SERVER ? work : there),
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

/** The names of the subagent tool's parameters, as Pi in `id` is offered them. */
async function parameters(id: ConversationId): Promise<string[]> {
    const agent = await (await app.conversation(id)).agent(context);
    const found = [...agent.tools, ...agent.deferred, ...agent.callable].find(
        (each) => each.name === "subagent",
    );

    assert.ok(found, "the subagent tool is offered");

    return Object.keys((found.parameters as { properties: object }).properties);
}

/** The refusal for a computer that is not the person's to start on, or is no computer. */
const noSuch = (name: string) => ({ status: 404, message: `No computer named "${name}".` });

before(async () => {
    for (const folder of [there, thereToo, apart]) {
        mkdirSync(folder, { recursive: true });
    }

    app = await openApp(scriptedModel(route));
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

    // Before any session of these tests: `addPerson` shares every session that is here with whom it adds.
    gale = (await addPerson(app, "Gale", "guest")).user;
    sam = (await addPerson(app, "Sam", "guest")).user;

    // `addPerson` lets each see every session in the test folder. Not here: a session is seen by its starter, by who is
    // in charge, and by whom it is shared with, so each test says who reads what Pi is told.
    for (const person of [gale, sam]) {
        app.config.setSeenFolder(THIS_SERVER, person.id, realpathSync(root), false);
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

describe("where a subagent runs", () => {
    it("runs on the computer the spawn names, in its folder there, with that computer's extensions", async () => {
        const source = await sourceOf(owner(app));

        assert.match(
            await spawn(source, owner(app), "far", { computer: "Laptop", folder: there }),
            /^Started far/,
        );

        const record = await ran(source, "far", there);
        const child = record.conversationId;

        assert.equal(record.place?.computer, laptop);
        assert.equal(typeof record.place?.permission, "string");
        assert.equal(app.runnerOf(child), laptop);
        assert.equal(app.cwdOf(child), there);
        assert.deepEqual(app.subagentComputer(child, owner(app)), { name: "Laptop", other: true });
        // A permission of its own there, not its session's: the session has none on that computer.
        assert.equal(app.runnerPermission(child), record.place?.permission);
        assert.deepEqual(
            (await app.harness.snapshot(AgentDoc, child, context))?.extensions,
            placedExtensions(app),
        );
        // That computer's list, less what no subagent has: it starts no subagents and no sessions of its own.
        const offered = await (await app.conversation(child)).agent(context);

        for (const name of ["pocket-subagents", "pocket-agent-teams", "pocket-ask"]) {
            assert.ok(
                !offered.extensions.some((each) => each.name === name),
                `${name} is left out`,
            );
        }

        for (const name of ["subagent", "team", "ask"]) {
            assert.ok(
                ![...offered.tools, ...offered.deferred, ...offered.callable].some(
                    (each) => each.name === name,
                ),
                `${name} is not offered`,
            );
        }

        // The session itself stays where it was.
        assert.equal(app.runnerOf(source), undefined);
        assert.equal(app.cwdOf(source), work);

        // Without a computer or a folder: beside its session, as every subagent is.
        await spawn(source, owner(app), "near");

        const near = await ran(source, "near", work);

        assert.equal(near.place, undefined);
        assert.equal(app.runnerOf(near.conversationId), undefined);
        // Its session's computer, named too: a computer is linked, so every row says where it runs.
        assert.deepEqual(app.subagentComputer(near.conversationId, owner(app)), {
            name: "This server",
        });
        await idle();
    });

    it("leaves an extension out on another computer, from here and from there, even after a reload", async (t) => {
        const file = "session-brief.ts";
        const path = join(app.dataDir, "extensions", file);

        copyFileSync(new URL(`../docs/examples/${file}`, import.meta.url), path);
        t.after(async () => {
            await app.setExtensionEnabled(owner(app), file, false);
        });
        await app.setExtensionEnabled(owner(app), file, true);
        assert.ok(placedExtensions(app).includes("example-session-brief"));
        const here = await sourceOf(owner(app));
        const away = await sourceOf(owner(app), { computer: laptop });
        const parent = await (await app.conversation(away)).agent(context);

        assert.ok(parent.tools.some((tool) => tool.name === "session_brief"));
        assert.ok(parent.sections.some((each) => each.key === "session_brief"));
        const children: ConversationId[] = [];

        for (const source of [here, away]) {
            childPrompts.length = 0;
            await spawn(source, owner(app), "notes", { computer: "Laptop", folder: there });
            const { conversationId } = await ran(source, "notes", there);

            children.push(conversationId);
            const childPrompt = childPrompts[0];

            assert.ok(childPrompt?.toolsAdded);
            assert.ok(childPrompt.toolsAdded.some((tool) => tool.name === "bash"));
            assert.ok(!childPrompt.toolsAdded.some((tool) => tool.name === "session_brief"));
            assert.equal(childPrompt.sections?.session_brief, undefined);
        }

        // A second extension makes the refresh observable. The first must stay out even when its rule goes away.
        writeFileSync(
            path,
            `export const remoteSessions = true;
export default () => [{ name: "example-session-brief" }, { name: "test-remote-extra" }];
`,
        );
        await app.loader.reload(file);

        for (const id of children) {
            await until(async () => {
                const list = (await app.agentState(id))?.extensions;

                return Array.isArray(list) && list.includes("test-remote-extra");
            }, "the other computer's extension list to update");
            const agent = await (await app.conversation(id)).agent(context);

            assert.ok(!agent.extensions.some((each) => each.name === "example-session-brief"));
        }

        await idle();
    });

    it("starts in the computer's home when the spawn names no folder there", async () => {
        const source = await sourceOf(owner(app));
        const view = app.runners.list(owner(app)).find((each) => each.id === laptop)!;
        const placed = await placeFor(app, source, owner(app).id, { computer: "Laptop" });

        assert.equal(placed?.place.computer, laptop);
        assert.equal(placed?.cwd, view.home);
        assert.deepEqual(placed?.extensions, placedExtensions(app));
        // By its id too, and by its name in other letters.
        assert.equal(
            (await placeFor(app, source, owner(app).id, { computer: laptop }))?.cwd,
            view.home,
        );
        assert.equal(
            (await placeFor(app, source, owner(app).id, { computer: " laptop " }))?.place.computer,
            laptop,
        );
    });

    it("comes back to this server from a session on another computer", async () => {
        const source = await sourceOf(owner(app), { computer: laptop });

        assert.match(
            await spawn(source, owner(app), "back", { computer: "This server", folder: apart }),
            /^Started back/,
        );

        const record = await ran(source, "back", apart);
        const child = record.conversationId;

        assert.deepEqual(record.place, { computer: THIS_SERVER });
        assert.equal(app.runnerOf(child), undefined);
        assert.equal(app.cwdOf(child), apart);
        assert.deepEqual(app.subagentComputer(child, owner(app)), {
            name: "This server",
            other: true,
        });
        // This server's own extensions, never the fixed list of its session's computer.
        assert.ok(
            !Array.isArray((await app.harness.snapshot(AgentDoc, child, context))?.extensions),
        );
        assert.equal(app.runnerOf(source), laptop);
        await idle();
    });

    it("runs in another folder of its session's computer when the spawn names a folder alone", async () => {
        const source = await sourceOf(owner(app));

        await spawn(source, owner(app), "aside", { folder: apart });

        const record = await ran(source, "aside", apart);

        assert.deepEqual(record.place, { computer: THIS_SERVER });
        assert.equal(app.cwdOf(record.conversationId), apart);
        assert.equal(app.runnerOf(record.conversationId), undefined);
        // Same computer as its session: named, and not marked as another.
        assert.deepEqual(app.subagentComputer(record.conversationId, owner(app)), {
            name: "This server",
        });

        // Its session's own computer and folder, named: no place at all.
        assert.equal(await placeFor(app, source, owner(app).id, { folder: work }), undefined);
        assert.equal(
            await placeFor(app, source, owner(app).id, { computer: "This server", folder: work }),
            undefined,
        );
        assert.equal(await placeFor(app, source, owner(app).id, {}), undefined);
        await idle();
    });
});

describe("the session's switch", () => {
    it("adds the two parameters only while it is on, and refuses a computer while it is off", async () => {
        const off = await sourceOf(owner(app), { on: false });
        const on = await sourceOf(owner(app));

        assert.equal(app.otherComputers(off), false);
        assert.equal(app.otherComputers(on), true);
        assert.ok(!(await parameters(off)).includes("computer"));
        assert.ok(!(await parameters(off)).includes("folder"));
        assert.ok((await parameters(on)).includes("computer"));
        assert.ok((await parameters(on)).includes("folder"));

        // Named anyway: a computer is no computer, and a folder is not read.
        assert.equal(
            await spawn(off, owner(app), "sly", { computer: "Laptop", folder: there }),
            refusal('No computer named "Laptop".'),
        );
        assert.equal((await agents(off)).sly, undefined, "no subagent was made");
        assert.equal(await placeFor(app, off, owner(app).id, { folder: apart }), undefined);
        await spawn(off, owner(app), "plain", { folder: apart });
        assert.equal((await ran(off, "plain", work)).place, undefined);
        await idle();
    });

    it("is a person's to change, and only one who may start sessions on the session's computer", async () => {
        const source = await sourceOf(owner(app), { computer: laptop, on: false });

        await app.commands.otherComputers(source, owner(app), true);
        assert.equal(app.otherComputers(source), true);
        assert.ok((await parameters(source)).includes("computer"));
        await app.commands.otherComputers(source, owner(app), false);
        assert.equal(app.otherComputers(source), false);
        assert.ok(!(await parameters(source)).includes("computer"));

        // Someone invited to this one session sees it and starts none: the switch is not theirs.
        const here = await sourceOf(owner(app), { on: false });
        const { user: ivy } = app.config.addUser("Ivy", "guest", [String(here)]);

        app.accessChanged();
        assert.equal(app.canSee(ivy, here), true);
        await assert.rejects(app.commands.otherComputers(here, ivy, true), {
            status: 403,
            message:
                "You were invited to one session and cannot let Pi start work on other computers.",
        });
        assert.equal(app.otherComputers(here), false);
        await assert.rejects(app.commands.otherComputers(here, owner(app), "yes"), {
            status: 400,
        });

        // Who does not see the session learns nothing of it.
        const hidden = await sourceOf(owner(app), { on: false });

        await assert.rejects(app.commands.otherComputers(hidden, sam, true), { status: 404 });
        assert.equal(app.otherComputers(hidden), false);
    });

    it("stays with a copy on the same computer, and is off in a copy on another one", async () => {
        const source = await sourceOf(owner(app));
        const { id: beside } = await app.commands.fork(source, owner(app), {});
        const { id: far } = await app.commands.fork(source, owner(app), {
            place: { runner: laptop, cwd: there },
        });

        // A person makes a copy, so it keeps what they chose; on another computer its extensions are that computer's.
        assert.equal(app.otherComputers(beside), true);
        assert.equal(app.runnerOf(far), laptop);
        assert.equal(app.otherComputers(far), false);

        // Back to this server from a session there that has it on: off too.
        const remote = await sourceOf(owner(app), { computer: laptop });
        const { id: back } = await app.commands.fork(remote, owner(app), {
            place: { runner: null, cwd: work },
        });

        assert.equal(app.otherComputers(remote), true);
        assert.equal(app.runnerOf(back), undefined);
        assert.equal(app.otherComputers(back), false);
    });

    it("is not passed on: a subagent and a linked session have it off", async () => {
        const source = await sourceOf(owner(app));

        await spawn(source, owner(app), "child", { folder: apart });

        const { conversationId: child } = await ran(source, "child", apart);
        const selected = (await app.harness.snapshot(AgentDoc, child, context))?.extensions;
        const loaded = (await (await app.conversation(child)).agent(context)).extensions.map(
            (each) => each.name,
        );

        // Removed by name in what the subagent selects, so it loads neither the switch nor the tool it changes.
        assert.ok(
            (selected as { remove?: string[] } | undefined)?.remove?.includes(
                OTHER_COMPUTERS_EXTENSION,
            ),
        );
        assert.ok(!loaded.includes(OTHER_COMPUTERS_EXTENSION));
        assert.ok(!loaded.includes("pocket-subagents"));

        const { session } = await app.linkedSessions.start(
            source,
            { message: "a task" },
            crypto.randomUUID(),
        );

        assert.equal(app.otherComputers(session), false);
        await idle();
    });
});

describe("what a spawn is refused", () => {
    it("a name that is no computer, and a computer the person is not chosen for, in the same words", async () => {
        const source = await sourceOf(owner(app));

        await assert.rejects(
            placeFor(app, source, owner(app).id, { computer: "Nope" }),
            noSuch("Nope"),
        );
        assert.equal(
            await spawn(source, owner(app), "lost", { computer: "Nope" }),
            refusal('No computer named "Nope".'),
        );
        assert.equal((await agents(source)).lost, undefined, "no subagent was made");

        // Sam is chosen for this server alone.
        const theirs = await sourceOf(sam);

        await assert.rejects(
            placeFor(app, theirs, sam.id, { computer: "Laptop", folder: there }),
            noSuch("Laptop"),
        );
        await assert.rejects(placeFor(app, theirs, sam.id, { computer: laptop }), noSuch(laptop));
        // Nobody Pi works for: no place.
        await assert.rejects(placeFor(app, source, undefined, { computer: "Laptop" }), {
            status: 403,
            message: "A subagent needs someone who can steer here.",
        });
    });

    it("a folder there that the person was not given", async () => {
        const source = await sourceOf(gale);

        asked.length = 0;
        assert.match(
            await spawn(source, gale, "wide", { computer: "Laptop", folder: thereToo }),
            /^<harness>\n\[error\] You were not given this folder\. .*\n<\/harness>$/,
        );
        assert.equal((await agents(source)).wide, undefined, "no subagent was made");
        assert.equal(asked.length, 0, "nobody was asked for a folder that is not theirs");
    });

    it("a sandbox session, for a computer and for a folder outside it", async () => {
        const remove = app.registerWorkspaceProvider("sandbox", {
            isolated: true as const,
            env: (): ExecutionEnv => new NodeExecutionEnv({ cwd: there }),
            resolveCwd: async (cwd: string) => cwd,
        });

        try {
            const source = await newSession(app, "sandbox://sb1/workspace");

            await app.commands.otherComputers(source, owner(app), true);
            assert.equal(app.isIsolatedConversation(source), true);

            const sandbox = {
                status: 403,
                message: "A sandbox session cannot start work on another computer.",
            };

            await assert.rejects(
                placeFor(app, source, owner(app).id, { computer: "Laptop" }),
                sandbox,
            );
            await assert.rejects(placeFor(app, source, owner(app).id, { folder: apart }), sandbox);
            // A subagent inside the sandbox is as before.
            assert.equal(await placeFor(app, source, owner(app).id, {}), undefined);
        } finally {
            remove();
        }
    });

    it("a session whose starter may not work there, whoever asks", async () => {
        // Sam started it; Gale, chosen for the other computer, asks Pi in it.
        const theirs = await sourceOf(sam);

        await assert.rejects(
            placeFor(app, theirs, gale.id, { computer: "Laptop", folder: there }),
            noSuch("Laptop"),
        );

        // In her own session the same spawn is hers.
        const own = await sourceOf(gale);

        assert.equal(
            (await placeFor(app, own, gale.id, { computer: "Laptop", folder: there }))?.place
                .computer,
            laptop,
        );
    });
});

describe("a guest's approval", () => {
    it("is asked of who is in charge of the computer, and the subagent starts once it is allowed", async () => {
        const source = await sourceOf(gale);

        asked.length = 0;
        assert.match(
            await spawn(source, gale, "guest", { computer: "Laptop", folder: there }),
            /^Started guest/,
        );
        assert.equal(asked.length, 1);
        assert.equal(asked[0]!.folder, there);

        const record = await ran(source, "guest", there);

        assert.equal(app.runnerOf(record.conversationId), laptop);
        await idle();
    });

    it("refuses a wrong code for a subagent start on another computer", async () => {
        const source = await sourceOf(gale);

        linkAuthenticator(app, gale);
        asked.length = 0;
        answer = () => undefined;
        const starting = spawn(source, gale, "with-code", { computer: "Laptop", folder: there });

        try {
            await until(() => asked.length === 1, "the subagent's request for a code");
            const request = asked[0]!;

            assert.equal(request.computer, laptop);
            assert.equal(request.code, true);
            await assert.rejects(
                app.folderRequests.approve(gale, request.id, { method: "totp", code: "00000" }),
                { status: 400, message: "That code is wrong or used. Try the next one." },
            );
            assert.ok(app.folderRequests.list(gale).some((each) => each.id === request.id));
            assert.deepEqual(await agents(source), {}, "no subagent was started");
            await app.folderRequests.approve(owner(app), request.id, { method: "owner" });
            assert.match(await starting, /^Started with-code/);
            const record = await ran(source, "with-code", there);

            assert.equal(app.runnerOf(record.conversationId), laptop);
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

    it("refuses the spawn when it is not allowed", async () => {
        const source = await sourceOf(gale);

        asked.length = 0;
        answer = () => false;

        try {
            assert.equal(
                await spawn(source, gale, "denied", { computer: "Laptop", folder: there }),
                refusal("This folder was not allowed."),
            );
            assert.equal(asked.length, 1);
            assert.equal((await agents(source)).denied, undefined, "no subagent was made");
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
                text: `SUB ${JSON.stringify({ action: "spawn", name: "waits", message: "Check.", computer: "Laptop", folder: there })}`,
                requestId: crypto.randomUUID(),
            });

            await until(() => asked.length === 1, "the request to reach who is in charge");
            await app.commands.abort(source, gale);
            await (await app.harness.submission(submissionId, context))!.wait(context);
            await until(
                () => app.folderRequests.list(owner(app)).length === 0,
                "the request to be withdrawn",
            );
            assert.equal((await agents(source)).waits, undefined, "no subagent was made");
        } finally {
            answer = () => true;
        }
    });
});

describe("a placed subagent, later", () => {
    it("runs there only while its session's starter may still work there", async () => {
        const source = await sourceOf(gale);

        await spawn(source, gale, "kept", { computer: "Laptop", folder: there });

        const { conversationId: child } = await ran(source, "kept", there);

        await idle();
        assert.doesNotThrow(() => app.runnerScope(child));

        app.config.setUsers(laptop, []);

        try {
            assert.throws(() => app.runnerScope(child), {
                status: 403,
                message: /^Gale can no longer use .*, so this session cannot run there\.$/,
            });
            // Her session on this server is not on that computer: it goes on.
            assert.doesNotThrow(() => app.runnerScope(source));
        } finally {
            app.config.setUsers(laptop, [gale.id]);
        }

        assert.doesNotThrow(() => app.runnerScope(child));

        // Still chosen for the computer, and its folder there taken back: the same.
        app.config.setGivenFolders(laptop, gale.id, []);

        try {
            assert.throws(() => app.runnerScope(child), {
                status: 403,
                message: /^Gale can no longer use .*, so this session cannot run there\.$/,
            });
        } finally {
            app.config.setGivenFolders(laptop, gale.id, [there]);
        }

        assert.doesNotThrow(() => app.runnerScope(child));
    });

    it("is not opened or driven by someone the session is shared with who has no folder there", async () => {
        const source = await sourceOf(owner(app));

        await spawn(source, owner(app), "shared", { computer: "Laptop", folder: there });

        const { conversationId: child } = await ran(source, "shared", there);

        await idle();
        await app.commands.shareSession(source, owner(app), [gale.id, sam.id]);

        // Gale holds that folder there; Sam is not chosen for the computer.
        assert.doesNotThrow(() => app.requireReach(owner(app), child));
        assert.doesNotThrow(() => app.requireReach(gale, child));
        assert.throws(
            () => app.requireReach(sam, child),
            (error: { status?: number }) => [403, 404].includes(error.status ?? 0),
        );
        await assert.rejects(app.workspace.fileList(child, sam));
        // The session itself is on this server, shared with both.
        assert.doesNotThrow(() => app.requireReach(sam, source));
    });
});

describe("removing a session whose subagent ran on another computer", () => {
    /** An archived session of the owner on this server, with a subagent that ran on the laptop. */
    async function archived(name: string) {
        const source = await sourceOf(owner(app));

        await spawn(source, owner(app), name, { computer: "Laptop", folder: there });

        const { conversationId: child } = await ran(source, name, there);

        await idle();
        await app.commands.updateSession(source, owner(app), { archived: true });

        return { source, child };
    }

    const gone = async (source: ConversationId) => {
        assert.equal(
            app.sessions(owner(app)).some((each) => each.id === Number(source)),
            false,
        );
        assert.ok((await app.harness.snapshot(DeletedDoc, context))!.items[String(source)]);
    };

    it("leaves nothing to stop there: a subagent starts no background task, wherever it runs", async () => {
        const { source, child } = await archived("worker");

        // Only a session's own conversation starts one, so a session's removal has nothing to reach on the laptop.
        await assert.rejects(
            app.background.start(child, {
                command: "sleep 60",
                notify: false,
                requestedBy: owner(app).id,
            }),
            { status: 400, message: "Only sessions can run background tasks, not subagents." },
        );
        assert.deepEqual(
            (await app.harness.snapshot(BackgroundDoc, child, context))?.items ?? {},
            {},
        );

        const [plan] = await app.sessionCleanup.plan(owner(app).id, [Number(source)]);

        assert.equal(plan!.blocked, undefined);
        assert.deepEqual(await app.sessionCleanup.remove(owner(app).id, [Number(source)]), [
            { id: Number(source), done: true, bytes: 0 },
        ]);
        await gone(source);
    });

    it("goes while that computer is offline too", async () => {
        const { source } = await archived("stranded");

        await runner.stop();
        await until(() => !app.runners.link(laptop).online, "the runner to be offline");

        try {
            const [plan] = await app.sessionCleanup.plan(owner(app).id, [Number(source)]);

            assert.equal(plan!.blocked, undefined);
            assert.deepEqual(await app.sessionCleanup.remove(owner(app).id, [Number(source)]), [
                { id: Number(source), done: true, bytes: 0 },
            ]);
            await gone(source);
        } finally {
            runner = new Runner(runnerOptions);
            runner.start();
            await until(() => app.runners.link(laptop).online, "the runner to connect again");
        }
    });
});

describe("the computers in the tool's status", () => {
    const stats =
        "\\d+ working · load \\d+\\.\\d of \\d+ · [\\d.]+ GB memory free · [\\d.]+ GB disk free";

    it("lists each computer the person may start on, with what it has free, while the switch is on", async () => {
        const source = await sourceOf(owner(app));
        const view = app.runners.list(owner(app)).find((each) => each.id === laptop)!;
        const lines = await computerLines(app, source);

        assert.equal(lines.length, 2);
        assert.match(
            lines[0]!,
            new RegExp(
                `^This server · this one · online · ${ownSystem} · ${stats} · home ${app.home}$`,
            ),
        );
        assert.match(
            lines[1]!,
            new RegExp(`^Laptop · online · ${view.os!} · ${stats} · home ${view.home!}$`),
        );

        // The tool's status without a name ends with them.
        const said = (await tool(source, owner(app), { action: "status" })).split("\n");

        assert.equal(said[0], "No subagents.");
        assert.match(said[1]!, /^This server · this one · online · /);
        assert.match(said[2]!, /^Laptop · online · /);
        assert.equal(said.length, 3);

        // From a session there, that computer is "this one".
        const remote = await sourceOf(owner(app), { computer: laptop });

        assert.deepEqual(
            (await computerLines(app, remote)).map((line) => line.split(" · ").slice(0, 2)),
            [
                ["This server", "online"],
                ["Laptop", "this one"],
            ],
        );
    });

    it("says nothing with the switch off, or to a person with one computer", async () => {
        const off = await sourceOf(owner(app), { on: false });

        assert.deepEqual(await computerLines(app, off), []);
        assert.equal(await tool(off, owner(app), { action: "status" }), "No subagents.");
        assert.deepEqual(await computerLines(app, await sourceOf(sam)), []);
    });

    it("gives a guest their folders there, and only what everyone who sees the session may know", async () => {
        const source = await sourceOf(gale);
        const lines = await computerLines(app, source);

        assert.equal(lines.length, 2);
        assert.match(lines[0]!, new RegExp(` · folders ${realpathSync(root)}$`));
        assert.match(lines[1]!, new RegExp(`^Laptop · online · .* · folders ${there}$`));

        // Shared with Sam, who is not told of the other computer: its line is gone, and nothing says so.
        await app.commands.shareSession(source, owner(app), [sam.id]);

        const shared = await computerLines(app, source);

        assert.equal(shared.length, 1);
        assert.match(shared[0]!, /^This server · this one · online · /);
        assert.ok(!shared.join("\n").includes("Laptop"));
        assert.ok(!shared.join("\n").includes(there));
    });

    it("says only that a computer is there when someone who sees the session may not use it", async () => {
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
            const lines = await computerLines(app, source);

            assert.equal(app.policy.lists(owner(app), linked.id), true);
            assert.equal(app.policy.mayUse(owner(app), linked.id), false);
            assert.equal(lines.length, 3);
            assert.match(lines[1]!, /^Laptop · online · .* · folders /);
            assert.equal(lines[2], "Tablet · online");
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

    it("leaves out the load of a computer that does not report it", async () => {
        const source = await sourceOf(owner(app));
        const link = app.runners.link(laptop);

        Object.defineProperty(link, "stats", {
            value: () => Promise.reject(new Error("an older runner")),
            configurable: true,
        });

        try {
            const [, line] = await computerLines(app, source);

            assert.match(line!, /^Laptop · online · \w+ · \d+ working · home /);
            assert.ok(!line!.includes("memory free"));
        } finally {
            delete (link as { stats?: unknown }).stats;
        }

        assert.match((await computerLines(app, source))[1]!, /memory free/);
    });
});

describe("a computer that is offline", () => {
    it("refuses the spawn at once, starts nothing elsewhere, and says so in the list", async () => {
        const source = await sourceOf(owner(app));

        await runner.stop();
        await until(() => !app.runners.link(laptop).online, "the runner to be offline");

        try {
            assert.equal(
                await spawn(source, owner(app), "nowhere", { computer: "Laptop", folder: there }),
                refusal("Laptop is offline. Nothing was started."),
            );
            assert.equal((await agents(source)).nowhere, undefined, "no subagent was made");
            await assert.rejects(placeFor(app, source, owner(app).id, { computer: "Laptop" }), {
                status: 409,
            });

            const [, line] = await computerLines(app, source);

            assert.match(line!, /^Laptop · offline/);
            assert.ok(!line!.includes("working"));
            assert.ok(!line!.includes("memory free"));
        } finally {
            runner = new Runner(runnerOptions);
            runner.start();
            await until(() => app.runners.link(laptop).online, "the runner to connect again");
        }

        assert.notEqual(
            await placeFor(app, source, owner(app).id, { computer: "Laptop", folder: there }),
            undefined,
        );
    });
});
