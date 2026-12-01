// Pi starts a linked session on another computer (`src/server/linked-sessions.ts`: `computer` in a start, and the list
// `computers`), and PiP starts a session on one (`src/server/pip.ts`). Either is a new session of the person the agent
// works for, on its computer: each rule here has one start that goes through and one that is refused. The "other computer" is this one, through a real runner, in a folder
// of its own (as in `remote-sessions.test.ts`).
import assert from "node:assert/strict";
import { mkdirSync, realpathSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { ConversationId } from "@earendil-works/pi-durable";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { Runner, type RunnerOptions } from "../packages/runner/src/runner.ts";
import { THIS_SERVER } from "../src/server/access.ts";
import type { User } from "../src/server/config.ts";
import { ExtensionRequest } from "../src/server/extension-request.ts";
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
    modelTexts,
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
/** A folder on this server outside the one every added person is given (`root`). */
const apart = join(home, "apart");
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

/** The newest request PiP, and a session's Pi, sent the model, as JSON: what each prompt says. */
let pipPrompt = "";
let sessionPrompt = "";

/** A section of a prompt as it stands: a changed section comes as a later system message, so the last one of each. */
function sectionOf(prompt: string, name: string): string | undefined {
    const sections: Record<string, string | null> = {};

    for (const message of JSON.parse(prompt) as { sections?: object }[]) {
        Object.assign(sections, message.sections);
    }

    return sections[name] || undefined;
}

/**
 * The agent calls a tool when a person's message says so, and answers anything else in a line: `TEAM {…}` the team
 * tool, `PIP name {…}` the tool of that name.
 */
const route: FauxResponseStep = (request) => {
    const all = JSON.stringify((request as { messages: unknown[] }).messages);

    if (all.includes("You are PiP")) {
        pipPrompt = all;
    } else {
        sessionPrompt = all;
    }

    const { role, text } = lastText(request as never);
    const asked = role === "user" ? /(?:TEAM|PIP (\S+)) (\{.*\})/.exec(text) : null;

    return asked === null
        ? fauxAssistantMessage([fauxText(role === "toolResult" ? "Read." : `echo: ${text}`)])
        : fauxAssistantMessage(
              [
                  fauxToolCall(
                      asked[1] ?? "team",
                      JSON.parse(asked[2]!) as Parameters<typeof fauxToolCall>[1],
                  ),
              ],
              { stopReason: "toolUse" },
          );
};

/** What a tool answered the agent in `source`, when `person` sent `text` there (see `route`). */
async function toolAnswer(source: ConversationId, person: User, text: string) {
    const { submissionId } = await app.commands.submit(source, person, {
        text,
        requestId: crypto.randomUUID(),
    });

    await (await app.harness.submission(submissionId, context))!.wait(context);

    const view = await (await app.harness.conversation(source, context))!.context(context);
    const result = view.messages.findLast((message) => message.role === "toolResult");

    // No tool was called yet (a plain message in a new conversation): nothing.
    return ((result?.content ?? []) as { type: string; text?: string }[])
        .map((part) => part.text ?? "")
        .join("\n");
}

/** What the team tool answered Pi in `source`, when `person` asked for a call of it with `args`. */
const team = (source: ConversationId, person: User, args: Record<string, unknown>) =>
    toolAnswer(source, person, `TEAM ${JSON.stringify(args)}`);

/** The owner's PiP, with the scripted model. */
async function pip(): Promise<ConversationId> {
    const id = await app.pip.ensure(owner(app));

    // Never the machine's gh.
    app.watches.gh = async (args) => {
        throw new Error(`no gh in tests: ${args.join(" ")}`);
    };

    await app.commands.configure(id, owner(app), {
        model: { provider: "faux", modelId: "faux-1" },
        thinkingLevel: "off",
    });

    return id;
}

/** What PiP's tool `name` answered it, when its person asked for a call of it with `args`. */
const pipTool = (id: ConversationId, name: string, args: Record<string, unknown>) =>
    toolAnswer(id, owner(app), `PIP ${name} ${JSON.stringify(args)}`);

/**
 * While `run` runs there is a computer "Tablet" that Gale linked, not connected: the owner of Pi Pocket lists it (to
 * unlink it) and does not use it.
 */
async function withTablet(run: (tablet: string) => Promise<void>): Promise<void> {
    app.accessChanges.setRight(owner(app), { person: gale.id, right: "linksRunners", on: true });

    const { code } = app.runners.makeCode("Tablet", gale.id);
    const tablet = linkInProcess((request) => app.runners.redeem(request), code).id;

    try {
        await run(tablet);
    } finally {
        await app.unlinkRunner(tablet);
        app.accessChanges.setRight(owner(app), {
            person: gale.id,
            right: "linksRunners",
            on: false,
        });
    }
}

/** A refusal of the tool, as Pi reads it: the harness marks a failed call's words as an error. */
const refusal = (words: string) => `<harness>\n[error] ${words}\n</harness>`;

/** A session of `person` on `computer`, where Pi works for them: they sent its last message. */
async function sourceOf(person: User, computer = THIS_SERVER, cwd?: string) {
    const { id } = await app.commands.createSession(person, {
        cwd: cwd ?? (computer === THIS_SERVER ? work : there),
        ...(computer === THIS_SERVER ? {} : { runner: computer }),
    });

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

const start = (
    source: ConversationId,
    request: { computer?: string; cwd?: string },
    signal?: AbortSignal,
) =>
    app.linkedSessions.start(
        source,
        { message: "a task", ...request },
        crypto.randomUUID(),
        signal,
    );

/** Every session there is, whoever started it: the owner's list. */
const made = () => app.sessions(owner(app)).length;

const idle = () =>
    until(
        () => app.sessions(owner(app)).every((each) => each.busy !== true),
        "every session to be idle",
    );

/** The refusal for a computer that is not the person's to start on, or is no computer. */
const noSuch = (name: string) => ({
    status: 404,
    message: `No computer named "${name}" is one this person can start sessions on.`,
});

const listed = async (source: ConversationId, name: string) =>
    (await app.linkedSessions.computers(source)).find((each) => each.name === name);

before(async () => {
    for (const folder of [there, thereToo, apart]) {
        mkdirSync(folder, { recursive: true });
    }

    app = await openApp(scriptedModel(route));
    app.config.lastModel ??= { provider: "faux", modelId: "faux-1", thinkingLevel: "off" };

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

describe("the list of computers", () => {
    it("names each computer the person may start on, with where a session starts there", async () => {
        const source = await sourceOf(owner(app));
        const view = app.runners.list(owner(app)).find((each) => each.id === laptop)!;

        assert.deepEqual(await app.linkedSessions.computers(source), [
            {
                here: true,
                online: true,
                name: "This server",
                os: "linux",
                home: app.home,
                folders: "any",
            },
            {
                here: false,
                online: true,
                name: "Laptop",
                os: view.os,
                home: view.home,
                folders: "any",
            },
        ]);

        // From a session there, that computer is the one a start without a name goes to.
        const remote = await sourceOf(owner(app), laptop);

        assert.deepEqual(
            (await app.linkedSessions.computers(remote)).map((each) => [each.name, each.here]),
            [
                ["This server", false],
                ["Laptop", true],
            ],
        );
    });

    it("gives a guest their folders there, and leaves out a computer they are not chosen for", async () => {
        const source = await sourceOf(gale);

        assert.deepEqual((await listed(source, "This server"))?.folders, [realpathSync(root)]);
        assert.deepEqual((await listed(source, "Laptop"))?.folders, [there]);

        // Sam is chosen for this server alone: the other computer is not in their list at all.
        const theirs = await app.linkedSessions.computers(await sourceOf(sam));

        assert.deepEqual(
            theirs.map((each) => each.name),
            ["This server"],
        );
        assert.ok(!JSON.stringify(theirs).includes("Laptop"));
    });

    it("says of a computer only what everyone who sees the session may know", async () => {
        const source = await sourceOf(gale);

        app.config.setGivenFolders(THIS_SERVER, gale.id, [realpathSync(root), apart]);

        try {
            // Alone with whoever is in charge: all of it.
            assert.deepEqual((await listed(source, "This server"))?.folders, [
                realpathSync(root),
                apart,
            ]);
            assert.equal((await listed(source, "This server"))?.hiddenFolders, undefined);
            assert.ok(await listed(source, "Laptop"));

            // Shared with Sam, who is not told of the other computer, and holds one of Gale's two folders here.
            await app.commands.shareSession(source, owner(app), [sam.id]);

            const shared = await app.linkedSessions.computers(source);

            assert.deepEqual(shared, [
                {
                    here: true,
                    online: true,
                    name: "This server",
                    os: "linux",
                    home: app.home,
                    folders: [realpathSync(root)],
                    hiddenFolders: 1,
                },
                { here: false, online: true },
            ]);
            assert.ok(!JSON.stringify(shared).includes("Laptop"));
            assert.ok(!JSON.stringify(shared).includes(there));
            assert.ok(!JSON.stringify(shared).includes(apart));

            // Gale's start there still goes through: Pi can be told the name, and the rights are Gale's.
            const { session } = await start(source, { computer: "Laptop", cwd: there });

            assert.equal(app.runnerOf(session), laptop);
            assert.equal(app.canSee(sam, session), false, "linking does not share");
        } finally {
            await app.commands.shareSession(source, owner(app), []);
            app.config.setGivenFolders(THIS_SERVER, gale.id, [realpathSync(root)]);
        }
    });

    it("names a computer that a reader lists but does not use, and says no more of it", async () => {
        // Gale's own computer, not connected yet.
        await withTablet(async (tablet) => {
            assert.equal(app.policy.lists(owner(app), tablet), true);
            assert.equal(app.policy.mayUse(owner(app), tablet), false);

            // A session the owner reads too: it is on the server they are in charge of.
            const source = await sourceOf(gale);

            assert.equal(app.canSee(owner(app), source), true);
            assert.deepEqual(await listed(source, "Tablet"), {
                here: false,
                online: false,
                name: "Tablet",
            });

            // On her own computer nobody reads along: all of it. She is in charge there, so any folder.
            assert.equal(app.policy.inCharge(gale, tablet), true);
            assert.equal(app.policy.givenFolders(gale, tablet), undefined);
        });
    });
});

describe("the team tool", () => {
    it("lists the computers in lines, and starts a session on the one Pi names", async () => {
        const source = await sourceOf(owner(app));
        const view = app.runners.list(owner(app)).find((each) => each.id === laptop)!;

        assert.equal(
            await team(source, owner(app), { action: "computers" }),
            [
                `“This server” · this session's computer · online · linux · home “${app.home}” · folders: any`,
                `“Laptop” · online · ${view.os!} · home “${view.home!}” · folders: any`,
            ].join("\n"),
        );

        const before = made();
        const said = await team(source, owner(app), {
            action: "start",
            title: "Over there",
            message: "a task",
            computer: "Laptop",
            folder: there,
        });
        const started = app
            .sessions(owner(app))
            .find((each) => each.linkedFrom?.id === Number(source))!;

        assert.match(said, /^Started linked session session-\S+ and sent its first message\./);
        assert.equal(made(), before + 1);
        assert.equal(app.runnerOf(started.id as unknown as ConversationId), laptop);
        assert.equal(app.cwdOf(started.id as unknown as ConversationId), there);
        assert.equal(started.title, "Over there");
        await idle();

        // A folder alone stays on the session's computer.
        await team(source, owner(app), { action: "start", message: "a task", folder: apart });

        const beside = app
            .sessions(owner(app))
            .find(
                (each) =>
                    each.linkedFrom?.id === Number(source) &&
                    app.cwdOf(each.id as unknown as ConversationId) === apart,
            );

        assert.ok(beside, "a linked session in the folder named");
        assert.equal(app.runnerOf(beside.id as unknown as ConversationId), undefined);
        await idle();
    });

    it("tells Pi of other computers only when the person has one to start on", async () => {
        const words =
            /The person has more than one computer here\. start runs on this session's computer\./;
        const told = () => sectionOf(sessionPrompt, "agent-teams") ?? "";

        // The owner has the other computer; Sam is chosen for this server alone.
        await sourceOf(owner(app));
        assert.match(told(), words);
        await sourceOf(sam);
        assert.match(
            told(),
            /^<agent-teams>\nUse the team tool for work that needs a session of its own/,
        );
        assert.doesNotMatch(told(), words);
        assert.doesNotMatch(told(), /Laptop/);
    });

    it("says of a computer only what everyone in the session may know", async () => {
        const source = await sourceOf(gale);

        app.config.setGivenFolders(THIS_SERVER, gale.id, [realpathSync(root), apart]);
        await app.commands.shareSession(source, owner(app), [sam.id]);

        try {
            const said = await team(source, gale, { action: "computers" });

            assert.equal(
                said,
                [
                    `“This server” · this session's computer · online · linux · home “${app.home}” · folders: “${realpathSync(root)}”, and 1 more that not everyone in this session holds`,
                    "… and 1 more that not everyone in this session may know of: the person can name it.",
                ].join("\n"),
            );
            assert.ok(!said.includes("Laptop"));
            assert.ok(!said.includes(apart));
        } finally {
            await app.commands.shareSession(source, owner(app), []);
            app.config.setGivenFolders(THIS_SERVER, gale.id, [realpathSync(root)]);
        }
    });

    it("tells Pi what to do with a computer it cannot start on", async () => {
        const source = await sourceOf(sam);
        const before = made();

        assert.equal(
            await team(source, sam, {
                action: "start",
                message: "a task",
                computer: "Laptop",
                folder: there,
            }),
            refusal(
                'No computer named "Laptop" is one this person can start sessions on. List them with team computers. If it is not there, stop and tell the person.',
            ),
        );
        assert.equal(made(), before, "no session was made");

        // Any other refusal there is not Pi's to work around: here, a folder that is not Gale's.
        const theirs = await sourceOf(gale);

        assert.match(
            await team(theirs, gale, {
                action: "start",
                message: "a task",
                computer: "Laptop",
                folder: thereToo,
            }),
            /^<harness>\n\[error\] .*not given this folder.* Do not look for a way around it: stop and tell the person\.\n<\/harness>$/,
        );
    });

    it("ends the wait for an approval there when the person stops Pi", async () => {
        const source = await sourceOf(gale);
        const before = made();

        asked.length = 0;
        // Whoever is in charge leaves the request waiting.
        answer = () => undefined;

        try {
            const { submissionId } = await app.commands.submit(source, gale, {
                text: `TEAM ${JSON.stringify({ action: "start", message: "a task", computer: "Laptop", folder: there })}`,
                requestId: crypto.randomUUID(),
            });

            await until(() => asked.length === 1, "the request to reach who is in charge");
            await app.commands.abort(source, gale);
            await (await app.harness.submission(submissionId, context))!.wait(context);
            await until(
                () => app.folderRequests.list(owner(app)).length === 0,
                "the request to be withdrawn",
            );
            assert.equal(made(), before, "no session was made");
        } finally {
            answer = () => true;
        }
    });

    it("refuses a computer's name on a server that cannot start there yet, and starts nothing here instead", async () => {
        const source = await sourceOf(owner(app));
        const before = made();
        const restart =
            "Starting a session on another computer needs a restart of the server (menu → Restart server). Nothing was started.";

        // A module reloaded into a server started before this: its linked sessions have no list of computers.
        Object.defineProperty(app.linkedSessions, "computers", {
            value: undefined,
            configurable: true,
        });

        try {
            assert.equal(
                await team(source, owner(app), {
                    action: "start",
                    message: "a task",
                    computer: "Laptop",
                }),
                refusal(restart),
            );
            assert.equal(await team(source, owner(app), { action: "computers" }), refusal(restart));
            assert.equal(made(), before, "no session was made");

            // Without a computer's name it starts as it always did.
            assert.match(
                await team(source, owner(app), { action: "start", message: "a task" }),
                /^Started linked session/,
            );
        } finally {
            delete (app.linkedSessions as { computers?: unknown }).computers;
        }

        assert.equal(typeof app.linkedSessions.computers, "function");
        await idle();
    });
});

describe("PiP", () => {
    it("lists its person's computers, starts a session on the one they name, and says where each session is", async () => {
        const id = await pip();
        const view = app.runners.list(owner(app)).find((each) => each.id === laptop)!;

        assert.equal(
            await pipTool(id, "computers", {}),
            [
                `“This server” · session_start goes here when it names no computer · online · linux · home “${app.home}” · folders: any`,
                `“Laptop” · online · ${view.os!} · home “${view.home!}” · folders: any`,
            ].join("\n"),
        );
        // Told of computers only when there is more than this server.
        assert.match(pipPrompt, /Your person has more than one computer in Pi Pocket/);

        const before = made();
        const said = await pipTool(id, "session_start", {
            title: "Far",
            computer: "Laptop",
            folder: there,
        });
        const far = app.sessions(owner(app)).find((each) => each.title === "Far")!;
        const farId = far.id as unknown as ConversationId;

        assert.equal(said, `Started session /s/${String(far.id)}.`);
        assert.equal(made(), before + 1);
        assert.equal(app.runnerOf(farId), laptop);
        assert.equal(app.cwdOf(farId), there);
        assert.equal(app.sessionMeta(farId)?.createdBy, owner(app).id);
        assert.equal(typeof app.sessionMeta(farId)?.runnerPermission, "string");

        // No computer named: this server, as before.
        await pipTool(id, "session_start", { title: "Near", folder: apart });

        const near = app.sessions(owner(app)).find((each) => each.title === "Near")!;

        assert.equal(app.runnerOf(near.id as unknown as ConversationId), undefined);

        // The list says which computer a session is on, with its folder as it is there.
        const lines = (await pipTool(id, "sessions", {})).split("\n");

        assert.ok(
            lines.some((line) =>
                line.startsWith(`#${String(far.id)} “Far” · idle · ${there} on “Laptop” · `),
            ),
            lines.join("\n"),
        );
        assert.ok(
            lines.some(
                (line) =>
                    line.startsWith(`#${String(near.id)} “Near” · idle · `) &&
                    !line.includes(" on “"),
            ),
            lines.join("\n"),
        );

        // The folders in use are the ones a start without a computer can go to: this server's.
        const inUse = lines.find((line) => line.startsWith("Folders in use: "))!;

        assert.ok(!inUse.includes(there), inUse);

        // A computer's name finds its sessions, and reading one says where its folder is.
        const found = app.pip.sessions(id, { query: "laptop", limit: 100 }).sessions;

        assert.ok(found.some((each) => each.id === far.id));
        assert.ok(found.every((each) => each.computer === "Laptop"));
        assert.match(
            await app.pip.read(id, far.id),
            new RegExp(
                `^Folder: ${there.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} on “Laptop”$`,
                "m",
            ),
        );
        assert.doesNotMatch(await app.pip.read(id, near.id), /^Folder: .* on “/m);
    });

    it("refuses a computer that is not its person's to start on, and spends no start on a refusal", async () => {
        const id = await pip();
        const before = made();

        await withTablet(async () => {
            // The owner of Pi Pocket lists Gale's computer and does not use it: not in the list, and no start there,
            // in the words for a name that is no computer.
            assert.ok(!app.pip.computers(id).some((each) => each.name === "Tablet"));
            assert.equal(
                await pipTool(id, "session_start", { computer: "Tablet" }),
                refusal(
                    `${noSuch("Tablet").message} List them with the computers tool. If it is not there, tell your person.`,
                ),
            );
        });
        await assert.rejects(app.pip.start(id, { computer: "Nowhere" }), noSuch("Nowhere"));
        await assert.rejects(app.pip.start(id, { computer: 7 as never }), {
            status: 400,
            message: "The computer must be a name.",
        });
        // A repository's checkout is made on this server.
        await assert.rejects(app.pip.start(id, { computer: "Laptop", repo: "owner/name" }), {
            message:
                "A repository's checkout is on this server. On another computer, give the folder of its checkout there.",
        });

        // More refusals than PiP has starts in an hour: none of them is counted as one.
        for (let at = 0; at < 21; at += 1) {
            await assert.rejects(app.pip.start(id, { computer: "Nowhere" }), noSuch("Nowhere"));
        }

        assert.equal(made(), before, "no session was made");
        assert.equal(
            app.runnerOf(await app.pip.start(id, { computer: "Laptop", folder: there })),
            laptop,
        );
    });

    it("refuses a computer's name on a server that cannot start there yet, and starts nothing here instead", async () => {
        const id = await pip();
        const before = made();
        const restart =
            "Starting a session on another computer needs a restart of the server (menu → Restart server). Nothing was started.";

        // A module reloaded into a server started before this: its PiP has no list of computers.
        Object.defineProperty(app.pip, "computers", { value: undefined, configurable: true });

        try {
            assert.equal(
                await pipTool(id, "session_start", { title: "Lost", computer: "Laptop" }),
                refusal(restart),
            );
            assert.equal(await pipTool(id, "computers", {}), refusal(restart));
            assert.equal(made(), before, "no session was made");

            // Without a computer's name it starts as it always did.
            assert.match(
                await pipTool(id, "session_start", { title: "Kept", folder: apart }),
                /^Started session \/s\/\d+\.$/,
            );
        } finally {
            delete (app.pip as { computers?: unknown }).computers;
        }

        assert.equal(typeof app.pip.computers, "function");
    });

    it("is told of computers only when its person has more than this server", async () => {
        const id = await pip();

        const told = () => sectionOf(pipPrompt, "pip_computers");

        await toolAnswer(id, owner(app), "hello");
        assert.match(
            told() ?? "",
            /^<pip_computers>\nYour person has more than one computer in Pi Pocket/,
        );

        // This server alone is theirs to start on: nothing about computers, as on a server with none linked.
        const policy = app.policy as unknown as { mayStart: (person: User, id: string) => boolean };
        const mayStart = policy.mayStart.bind(app.policy);

        policy.mayStart = (person, computer) =>
            computer === THIS_SERVER && mayStart(person, computer);

        try {
            await toolAnswer(id, owner(app), "hello again");
            assert.equal(told(), undefined);
            assert.deepEqual(
                app.pip.computers(id).map((each) => each.name),
                ["This server"],
            );
        } finally {
            delete (policy as { mayStart?: unknown }).mayStart;
        }

        await toolAnswer(id, owner(app), "and again");
        assert.match(
            told() ?? "",
            /^<pip_computers>\nYour person has more than one computer in Pi Pocket/,
        );
    });
});

describe("a start on another computer", () => {
    it("runs there as a new session of the person Pi works for, with what works there", async () => {
        const source = await sourceOf(owner(app));
        const view = app.runners.list(owner(app)).find((each) => each.id === laptop)!;

        asked.length = 0;

        const { session } = await start(source, { computer: "Laptop", cwd: there });
        const meta = app.sessionMeta(session)!;

        assert.equal(app.runnerOf(session), laptop);
        assert.equal(app.cwdOf(session), there);
        assert.equal(meta.createdBy, owner(app).id);
        assert.equal(meta.linkedFrom?.id, Number(source));
        assert.equal(typeof meta.runnerPermission, "string");
        assert.deepEqual((await app.agentState(session))?.extensions, app.remoteExtensions());
        assert.equal(asked.length, 0, "who is in charge of the computer is not asked");
        assert.equal(app.runnerOf(source), undefined, "the source stays where it is");

        // A folder there with the path of the source's folder here is another folder: the new session asks its
        // computer for a permission of its own, and does not use its source's.
        const samePath = await start(source, { computer: "Laptop", cwd: work });

        assert.equal(app.cwdOf(samePath.session), work);
        assert.notEqual(app.sessionMeta(samePath.session)?.runnerPermission, String(source));
        assert.match(app.sessionMeta(samePath.session)?.runnerPermission ?? "", /^[0-9a-f-]{36}$/);

        // Without a folder it starts where a new session starts there: the home folder.
        const bare = await start(source, { computer: "Laptop" });

        assert.equal(app.runnerOf(bare.session), laptop);
        assert.equal(app.cwdOf(bare.session), realpathSync(view.home!));

        // By its id, and by its name in another case.
        assert.equal(
            app.runnerOf((await start(source, { computer: laptop, cwd: there })).session),
            laptop,
        );
        assert.equal(
            app.runnerOf((await start(source, { computer: " laptop ", cwd: there })).session),
            laptop,
        );
        // And as the list shows it to Pi: in quotes.
        assert.equal(
            app.runnerOf((await start(source, { computer: "“Laptop”", cwd: there })).session),
            laptop,
        );

        // No computer named: the source's own, as before.
        const beside = await start(source, {});

        assert.equal(app.runnerOf(beside.session), undefined);
        assert.equal(app.cwdOf(beside.session), app.cwdOf(source));
    });

    it("reports back to the session that started it, and takes its messages, across computers", async () => {
        const source = await sourceOf(owner(app));
        /** What linked sessions sent `id`, as its model read it: the text inside each fence. */
        const got = async (id: ConversationId, wanted: RegExp) =>
            (await modelTexts(app, id)).filter(
                (text) => text.includes("<linked-session-message>") && wanted.test(text),
            );
        const finished = /Linked session \S+ finished its run/;
        const { session, address } = await start(source, { computer: "Laptop", cwd: there });

        assert.equal(app.runnerOf(session), laptop);
        // Its final answer comes to the source, on this server, by itself.
        await until(async () => (await got(source, finished)).length === 1, "the report");
        assert.match((await got(source, finished))[0]!, /echo: .*a task/);

        // A message from the source reaches it there, by its address.
        await idle();
        await app.linkedSessions.send(
            source,
            { to: address, message: "more work" },
            crypto.randomUUID(),
        );
        await until(async () => (await got(session, /more work/)).length === 1, "the message");
        await until(async () => (await got(source, finished)).length === 2, "the second report");
        assert.match((await got(source, finished))[1]!, /more work/);
        assert.equal(app.runnerOf(source), undefined);
        await idle();
    });

    it("comes back to this server from a session on another computer, with every extension again", async () => {
        const source = await sourceOf(owner(app), laptop);

        assert.deepEqual((await app.agentState(source))?.extensions, app.remoteExtensions());

        const { session } = await start(source, { computer: "This server" });
        const meta = app.sessionMeta(session)!;

        assert.equal(meta.runner, undefined);
        assert.equal(meta.runnerPermission, undefined);
        assert.equal(app.cwdOf(session), work, "this server's default folder");
        assert.equal((await app.agentState(session))?.extensions, undefined);

        // A folder named is one on the computer named: this server's, not the source's.
        const named = await start(source, { computer: "This server", cwd: apart });

        assert.equal(app.runnerOf(named.session), undefined);
        assert.equal(app.cwdOf(named.session), apart);

        // No computer named: the source's own, the other computer.
        assert.equal(app.runnerOf((await start(source, {})).session), laptop);
    });

    it("knows this server by the name it was given, and still as This server", async () => {
        const source = await sourceOf(owner(app), laptop);

        app.nameServer(owner(app), "Opti two");

        try {
            assert.ok(await listed(source, "Opti two"));
            assert.equal(await listed(source, "This server"), undefined);

            for (const computer of ["Opti two", "This server"]) {
                assert.equal(
                    app.runnerOf((await start(source, { computer })).session),
                    undefined,
                    computer,
                );
            }
        } finally {
            app.nameServer(owner(app), null);
        }
    });

    it("refuses a name that is no computer and a computer that is not the person's, in the same words", async () => {
        const source = await sourceOf(sam);
        const before = made();

        asked.length = 0;
        // Sam is not chosen for the other computer; "Nowhere" is no computer.
        await assert.rejects(start(source, { computer: "Laptop", cwd: there }), noSuch("Laptop"));
        await assert.rejects(start(source, { computer: laptop, cwd: there }), noSuch(laptop));
        await assert.rejects(start(source, { computer: "Nowhere" }), noSuch("Nowhere"));
        await assert.rejects(
            app.linkedSessions.start(
                source,
                { message: "a task", computer: 7 as never },
                crypto.randomUUID(),
            ),
            { status: 400, message: "The computer must be a name." },
        );
        assert.equal(asked.length, 0, "nobody was asked");
        assert.equal(made(), before, "no session was made");

        // Chosen for it, the same start goes through.
        app.config.setUsers(laptop, [gale.id, sam.id]);
        app.config.setGivenFolders(laptop, sam.id, [there]);

        try {
            assert.equal(
                app.runnerOf((await start(source, { computer: "Laptop", cwd: there })).session),
                laptop,
            );
        } finally {
            app.config.setGivenFolders(laptop, sam.id, []);
            app.config.setUsers(laptop, [gale.id]);
        }
    });

    it("asks for the approval a new session of a guest needs there, and starts nothing when it is denied", async () => {
        const source = await sourceOf(gale);

        asked.length = 0;

        const { session } = await start(source, { computer: "Laptop", cwd: there });

        assert.deepEqual(
            asked.map((each) => [each.kind, each.name, each.computer]),
            [["new", "Gale", laptop]],
        );
        assert.equal(app.runnerOf(session), laptop);
        assert.equal(app.sessionMeta(session)?.createdBy, gale.id);
        assert.equal(app.folderApprovals.live(String(session)), true);
        assert.equal(app.canSee(sam, session), false, "private to its starter");

        const before = made();

        asked.length = 0;
        answer = () => false;

        try {
            await assert.rejects(
                start(source, { computer: "Laptop", cwd: there }),
                /was not allowed/,
            );
            assert.equal(asked.length, 1);
            assert.equal(made(), before, "no session was made");
        } finally {
            answer = () => true;
        }
    });

    it("goes only to a folder given to the person there", async () => {
        const source = await sourceOf(gale);
        const before = made();

        asked.length = 0;
        // A folder there that is not Gale's, the home folder (no folder named), and a folder that is not there at all.
        await assert.rejects(
            start(source, { computer: "Laptop", cwd: thereToo }),
            /not given this folder/,
        );
        await assert.rejects(start(source, { computer: "Laptop" }), /not given this folder/);
        await assert.rejects(
            start(source, { computer: "Laptop", cwd: join(there, "missing") }),
            /missing is not a folder on Laptop/,
        );
        assert.equal(asked.length, 0, "a folder that is not theirs asks nobody");
        assert.equal(made(), before, "no session was made");

        // The same folder, once given.
        app.config.setGivenFolders(laptop, gale.id, [there, thereToo]);

        try {
            const { session } = await start(source, { computer: "Laptop", cwd: thereToo });

            assert.equal(app.cwdOf(session), thereToo);
        } finally {
            app.config.setGivenFolders(laptop, gale.id, [there]);
        }
    });

    it("stops waiting for the approval when the call is stopped", async () => {
        const source = await sourceOf(gale);
        const before = made();
        const stop = new AbortController();

        asked.length = 0;
        // Whoever is in charge leaves the request waiting.
        answer = () => undefined;

        try {
            const started = start(source, { computer: "Laptop", cwd: there }, stop.signal);
            const refused = assert.rejects(started, { status: 409, message: "Cancelled." });

            await until(() => asked.length === 1, "the request to reach who is in charge");
            stop.abort();
            await refused;
            assert.deepEqual(app.folderRequests.list(owner(app)), [], "the request is withdrawn");
            assert.equal(made(), before, "no session was made");
        } finally {
            answer = () => true;
        }
    });

    it("keeps a person's own request on the session's computer", async () => {
        const source = await sourceOf(owner(app));
        const actor = new ExtensionRequest(app, owner(app).id, "owner", source);

        actor.bindSource((await app.agentState(source))!);

        try {
            // Only Pi names a computer: a request from a page has no such field, and one sent anyway moves nothing.
            const { session } = await app.linkedSessions
                .forRequest(source, actor)
                .start({ message: "hello", computer: "Laptop" } as never, crypto.randomUUID());

            assert.equal(app.runnerOf(session), undefined);
            assert.equal(app.cwdOf(session), app.cwdOf(source));
        } finally {
            actor.close();
        }
    });

    it("is refused from an isolated sandbox, which may still start one beside itself", async () => {
        const backing = join(root, "sandbox-backing");

        mkdirSync(backing, { recursive: true });

        const remove = app.registerWorkspaceProvider("sandbox", {
            isolated: true as const,
            env: () => new NodeExecutionEnv({ cwd: backing }),
            resolveCwd: async (cwd: string) => cwd,
        });

        try {
            const source = await sourceOf(owner(app), THIS_SERVER, "sandbox://box/workspace");
            const before = made();

            await assert.rejects(start(source, { computer: "Laptop", cwd: there }), {
                status: 403,
                message:
                    "Isolated sandbox sessions cannot start linked sessions on another computer.",
            });
            assert.equal(made(), before, "no session was made");

            // Its own computer, named or not, is no other computer.
            const { session } = await start(source, { computer: "This server" });

            assert.equal(app.runnerOf(session), undefined);
            assert.equal(app.cwdOf(session), app.cwdOf(source));
            await idle();
        } finally {
            remove();
        }
    });

    // Last: it takes the other computer away.
    it("is refused at once while the computer is offline, and nothing starts anywhere else", async () => {
        const source = await sourceOf(owner(app));

        await idle();
        await runner.stop();
        await until(
            () => app.runners.list().find((each) => each.id === laptop)?.online === false,
            "the runner to go",
        );

        try {
            const before = made();
            const offline = {
                status: 409,
                message:
                    "Laptop is offline, so nothing was started there. Start it on another computer, or try again when it is back.",
            };

            assert.equal((await listed(source, "Laptop"))?.online, false);
            await assert.rejects(start(source, { computer: "Laptop", cwd: there }), offline);
            await assert.rejects(start(source, { computer: "Laptop" }), offline);
            assert.equal(
                await team(source, owner(app), {
                    action: "start",
                    message: "a task",
                    computer: "Laptop",
                    folder: there,
                }),
                refusal(
                    `${offline.message} If the person named this computer, tell them instead of choosing another.`,
                ),
            );
            assert.match(
                await team(source, owner(app), { action: "computers" }),
                /^“Laptop” · offline · /m,
            );

            // PiP: the same refusal, and its person chooses what to do then.
            const pipId = await pip();

            assert.equal(
                await pipTool(pipId, "session_start", { computer: "Laptop", folder: there }),
                refusal(
                    `${offline.message} If your person named this computer, tell them instead of choosing another.`,
                ),
            );
            assert.match(await pipTool(pipId, "computers", {}), /^“Laptop” · offline · /m);
            assert.equal(made(), before, "no session was made, here or there");

            // This server is not offline: a start here goes on.
            assert.equal(app.runnerOf((await start(source, {})).session), undefined);
        } finally {
            runner = new Runner(runnerOptions);
            runner.start();
            await until(
                () => app.runners.list().find((each) => each.id === laptop)?.online === true,
                "the runner to be back",
            );
        }

        assert.equal(
            app.runnerOf((await start(source, { computer: "Laptop", cwd: there })).session),
            laptop,
        );
        await idle();
    });
});
