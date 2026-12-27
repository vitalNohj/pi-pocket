// Undo in a session on a linked computer (`commands/fork.ts` `undo`). The session that takes its place runs on the same
// computer with the same permission there, so its worktree and its attached files there stay its own; it is made in one
// commit here, so it works while the computer is offline; and only who may start sessions on that computer undoes. A
// real runner and pi-env daemon, in this process, and the real routes.
import { linkInProcess } from "../src/server/runner-link/secure-link.ts";
import {
    type App,
    answerRequests,
    approveSession,
    cleanUp,
    context,
    lastText,
    modelTexts,
    openApp,
    owner,
    root,
    say,
    scriptedModel,
    until,
    work,
} from "./helpers.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, test, type TestContext } from "node:test";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { ConversationId } from "@earendil-works/pi-durable";
import { Runner, type RunnerOptions } from "../packages/runner/src/runner.ts";
import { THIS_SERVER } from "../src/server/access.ts";
import { OTHER_COMPUTERS_EXTENSIONS } from "../src/server/agent-computers.ts";
import { RemoteBackground } from "../src/server/background-remote.ts";
import type { User } from "../src/server/config.ts";
import { BackgroundDoc } from "../src/server/docs.ts";
import { createHandler } from "../src/server/http.ts";
import { uploadsFolder } from "../src/server/remote-context.ts";

/** The session's folder on the computer: a git repository, for the session that has a worktree. */
const there = join(root, "computer");
const reference = join(root, "reference");
let app: App;
let server: Server;
let address: string;
let runner: Runner;
let options: RunnerOptions;
let computer: string;
/** The computer's home, where it keeps the worktrees. */
let home: string;
const tokens = new Map<string, string>();
/** Chosen for the computer, with its folder given: a guest who prompts, and a viewer. */
let guest: User;
let viewer: User;
/** Chosen for this server alone. */
let other: User;

let stopAnswering: () => void = () => {};

const sessions: ConversationId[] = [];
/** What the sessions of these tests leave on the computer: removed after. */
const folders = new Set<string>();

/**
 * Pi does what the message says on the session's computer, so a test reads what its tools may do there: `run: <command>`
 * (bash), `read: <path>`, `write: <path> <text>`; and it says what the tool answered.
 */
const model = scriptedModel((request) => {
    const { role, text } = lastText(request as never);

    if (role === "toolResult") {
        return fauxAssistantMessage([fauxText(`tool said: ${text}`)]);
    }

    const asked = /(run|read|write): (.+)$/.exec(text);

    if (asked === null) {
        return fauxAssistantMessage([fauxText("ok")]);
    }

    const [, tool, rest] = asked as unknown as [string, string, string];
    const call =
        tool === "run"
            ? fauxToolCall("bash", { command: rest })
            : tool === "read"
              ? fauxToolCall("read", { path: rest })
              : fauxToolCall("write", {
                    path: rest.slice(0, rest.indexOf(" ")),
                    content: rest.slice(rest.indexOf(" ") + 1),
                });

    return fauxAssistantMessage([call], { stopReason: "toolUse" });
});

function person(name: string, role: User["role"], only?: string[]): User {
    const { user, token } = app.config.addUser(name, role, only);

    tokens.set(user.id, token);

    return user;
}

async function call<T = Record<string, unknown>>(
    user: User,
    path: string,
    body: unknown,
): Promise<{ status: number; body: T }> {
    const response = await fetch(`${address}/api/${path}`, {
        method: "POST",
        signal: AbortSignal.timeout(20_000),
        headers: {
            authorization: `Bearer ${tokens.get(user.id) ?? app.config.ownerToken}`,
            "X-Pocket": "1",
            "content-type": "application/json",
        },
        body: JSON.stringify(body),
    });

    return { status: response.status, body: (await response.json()) as T };
}

const meta = (id: ConversationId | number) => app.sessionMeta(String(id) as never);
const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

/** The newest message to Pi in session `id`: the one Undo takes back. */
async function lastPrompt(id: ConversationId): Promise<number> {
    // Newest first.
    const page = await (await app.harness.conversation(id, context))!.entries(
        {},
        64,
        undefined,
        context,
    );

    return Number(
        page.items.find(
            (entry) => entry.kind === "pi.user" || entry.kind === "pocket.upload-input",
        )!.id,
    );
}

/** What Pi said last in session `id`. */
const answer = async (id: ConversationId) => (await modelTexts(app, id)).at(-1) ?? "";

/** The owner's session on the computer, with two answered messages. */
async function talked(
    request: { worktree?: boolean } = {},
    more: Parameters<App["commands"]["createSession"]>[2] = {},
): Promise<ConversationId> {
    const { id } = await app.commands.createSession(
        owner(app),
        { cwd: there, runner: computer, ...request },
        more,
    );

    sessions.push(id);
    folders.add(await tasksFolder(id));
    folders.add(await attachedFolder(id));
    folders.add(join(home, ".pi-pocket", "worktrees", app.runnerPermission(id)));
    await say(app, id, "the first message");
    await say(app, id, "the message to take back");

    return id;
}

/** Take back the newest message of session `id`, as the owner. */
async function undo(id: ConversationId) {
    const back = await app.commands.undo(id, owner(app), { entryId: await lastPrompt(id) });

    sessions.push(back.id);

    return back;
}

/** Where the tasks of session `id` keep their files on the computer, and where its attached files go there. */
async function tasksFolder(id: ConversationId): Promise<string> {
    const scope = app.runnerScope(id);

    return new RemoteBackground(app.runners.env(computer, there, scope), scope.id).dir();
}

const attachedFolder = async (id: ConversationId) =>
    uploadsFolder(await app.runners.link(computer).info(), app.runnerScope(id).id).folder;

/** A file a person attaches in session `id`, kept here until it is sent. */
function attached(id: ConversationId, name: string, text: string) {
    const path = join(app.workspace.uploadDirectory(id), `id-${name}`);

    writeFileSync(path, text);

    return { path, name, mime: "text/plain", size: text.length };
}

/**
 * Hold a command after its checks (its `requireDriver`) and before it saves, until `go`: what a test changes meanwhile
 * is what the save must see.
 */
function holdBeforeSave(t: TestContext): { reached: Promise<void>; go: () => void } {
    const original = app.requireDriver.bind(app);
    let go!: () => void;
    let reach!: () => void;
    const gate = new Promise<void>((resolve) => (go = resolve));
    const reached = new Promise<void>((resolve) => (reach = resolve));

    t.mock.method(app, "requireDriver", async (...args: Parameters<typeof original>) => {
        await original(...args);
        reach();
        await gate;
    });

    return { reached, go };
}

before(async () => {
    mkdirSync(there);
    mkdirSync(reference);
    git(there, "init", "-q");
    git(there, "config", "user.name", "Undo test");
    git(there, "config", "user.email", "undo@example.com");
    git(there, "remote", "add", "origin", "https://github.com/me/undone.git");
    writeFileSync(join(there, "tracked.txt"), "committed\n");
    git(there, "add", "-A");
    git(there, "commit", "-qm", "Initial files");

    app = await openApp(model);
    app.background.timing.grace = 300;
    app.background.timing.starting = 300;
    app.config.lastModel = { provider: "faux", modelId: "faux-1", thinkingLevel: "off" };
    server = createServer(
        createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }),
    );
    server.on("upgrade", (request, socket, head) => {
        if (!app.runners.upgrade(request, socket, head)) {
            socket.destroy();
        }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const linked = linkInProcess(
        (request) => app.runners.redeem(request),
        app.runners.makeCode("Laptop", owner(app).id).code,
    );

    computer = linked.id;
    options = {
        link: { server: address, ...linked },
        version: "test",
        cwd: there,
        log: () => {},
        retryMs: [50, 100, 200],
    };
    runner = new Runner(options);
    runner.start();
    await until(() => app.runners.link(computer).online, "the runner to connect");
    home = (await app.runners.link(computer).info()).home;

    guest = person("Guest", "guest");
    viewer = person("Viewer", "viewer");
    other = person("Other", "guest");
    app.config.setUsers(THIS_SERVER, [guest.id, viewer.id, other.id]);
    app.config.setUsers(computer, [guest.id, viewer.id]);
    app.config.setGivenFolders(computer, guest.id, [root]);

    for (const each of [guest, viewer, other]) {
        app.config.updateUser(each.id, { approvalDays: 0 });
    }

    stopAnswering = answerRequests(app, () => true);
    app.accessChanged();
});

after(async () => {
    stopAnswering();

    for (const id of sessions) {
        for (const item of await app.background.list(id).catch(() => [])) {
            await app.background.stop(id, item.id).catch(() => undefined);
        }
    }

    // Already stopped when its computer was removed (the last test).
    await runner?.stop().catch(() => {});
    await app?.close();
    server?.closeAllConnections();
    await new Promise<void>((resolve) => server?.close(() => resolve()));

    // Only folders this test's sessions owned, never another runner's files.
    for (const folder of folders) {
        rmSync(folder, { recursive: true, force: true });
    }

    cleanUp();
});

test("Undo on a linked computer gives a session in its place there, and Pi works on in it", async () => {
    const id = await talked({}, { otherComputers: true });
    const before = await app.agentState(id);
    const back = await undo(id);

    assert.equal(back.text, "the message to take back");
    assert.notEqual(back.id, id);
    assert.equal(meta(id)?.archived, true, "the original is archived");
    assert.equal(meta(back.id)?.archived, undefined);
    // Its place: the same computer, with the same permission there, in the same folder.
    assert.equal(app.runnerOf(back.id), computer);
    assert.equal(meta(back.id)?.runnerPermission, meta(id)?.runnerPermission);
    assert.equal(app.runnerPermission(back.id), app.runnerPermission(id));
    assert.equal(app.cwdOf(back.id), there);
    assert.deepEqual(meta(back.id)?.forkedFrom?.id, Number(id));
    // It runs with what the session ran with: the extensions that work there, and its switch for other computers.
    const list = before?.extensions;

    assert.ok(
        Array.isArray(list) && OTHER_COMPUTERS_EXTENSIONS.every((name) => list.includes(name)),
        "the session had a list, with its switch on",
    );
    assert.deepEqual((await app.agentState(back.id))?.extensions, list);
    assert.equal(app.otherComputers(back.id), true);
    assert.equal(app.folderApprovals.live(String(back.id)), true, "its approval goes with it");
    // The history as it was before the message that was taken back, and its answer.
    assert.deepEqual(await modelTexts(app, back.id), (await modelTexts(app, id)).slice(0, -2));
    assert.ok(!(await modelTexts(app, back.id)).join("\n").includes("the message to take back"));

    // Pi's tools run on the computer, in the session's folder.
    await say(app, back.id, "run: pwd");
    assert.match(await answer(back.id), new RegExp(`tool said: ${there}`));
});

test("the session in its place keeps what was set for it: extra folders, spend limit, keep warm, repository", async () => {
    const id = await talked();
    const boss = owner(app);

    await app.commands.extraFolders(id, boss, { add: { path: reference, access: "read" } });
    await app.spend.setSessionBudget(boss, id, 5);
    await app.commands.updateSession(id, boss, { keepWarm: 1 });
    await until(() => meta(id)?.repo !== undefined, "its repository to be noted");

    const kept = {
        extraFolders: meta(id)?.extraFolders,
        budget: meta(id)?.budget,
        keepWarm: meta(id)?.keepWarm,
        repo: meta(id)?.repo,
        createdBy: meta(id)?.createdBy,
    };

    assert.deepEqual(kept, {
        extraFolders: [{ path: reference, access: "read" }],
        budget: 5,
        keepWarm: 1,
        repo: "github.com/me/undone",
        createdBy: boss.id,
    });

    const back = await undo(id);
    const now = meta(back.id);

    assert.deepEqual(
        {
            extraFolders: now?.extraFolders,
            budget: now?.budget,
            keepWarm: now?.keepWarm,
            repo: now?.repo,
            createdBy: now?.createdBy,
        },
        kept,
    );
    // Its own copy, not the original's list: a folder taken from one is not taken from the other.
    assert.notEqual(now?.extraFolders, meta(id)?.extraFolders);
    // The extra folder is read there with the session's permission.
    writeFileSync(join(reference, "note.txt"), "from the reference folder");
    await say(app, back.id, `read: ${join(reference, "note.txt")}`);
    assert.match(await answer(back.id), /tool said: from the reference folder/);
});

test("a session on this server keeps the same when it is undone", async () => {
    const boss = owner(app);
    const { id } = await app.commands.createSession(boss, { cwd: work });

    await app.commands.configure(id, boss, {
        model: { provider: "faux", modelId: "faux-1" },
        thinkingLevel: "off",
    });
    await say(app, id, "the first message");
    await say(app, id, "the message to take back");
    await app.spend.setSessionBudget(boss, id, 7);
    await app.commands.updateSession(id, boss, { keepWarm: 2 });
    await app.commands.otherComputers(id, boss, true);

    const back = await app.commands.undo(id, boss, { entryId: await lastPrompt(id) });

    assert.equal(app.runnerOf(back.id), undefined);
    assert.equal(meta(back.id)?.runnerPermission, undefined);
    assert.equal(meta(back.id)?.budget, 7);
    assert.equal(meta(back.id)?.keepWarm, 2);
    // Switched on after the message that was taken back: Undo keeps the settings in use now.
    assert.equal(app.otherComputers(back.id), true);
});

test("its attached files come back, and the ones the history names are still read on the computer", async () => {
    const id = await talked();
    const folder = await attachedFolder(id);
    const first = attached(id, "first.txt", "the first file");
    const second = attached(id, "second.txt", "the second file");

    await say(app, id, "keep this file", [first]);
    await say(app, id, "and take this one back", [second]);
    assert.equal(readFileSync(join(folder, "id-first.txt"), "utf8"), "the first file");
    assert.equal(readFileSync(join(folder, "id-second.txt"), "utf8"), "the second file");

    const back = await undo(id);
    const restored = join(app.workspace.uploadDirectory(back.id), "id-second.txt");

    assert.equal(back.text, "and take this one back");
    assert.equal(back.attachmentsOmitted, false);
    assert.deepEqual(back.attachments, [
        { path: restored, name: "second.txt", mime: "text/plain", size: second.size },
    ]);
    assert.equal(readFileSync(restored, "utf8"), "the second file");
    // One folder for both there: the original was archived by the undo, and its files stayed.
    assert.equal(await attachedFolder(back.id), folder);
    assert.equal(existsSync(join(folder, "id-first.txt")), true);

    // The history still names the first file where it is on the computer, and Pi's tools may read it there.
    const texts = (await modelTexts(app, back.id)).join("\n");

    assert.ok(texts.includes(join(folder, "id-first.txt")), texts);
    await say(app, back.id, `read: ${join(folder, "id-first.txt")}`);
    assert.match(await answer(back.id), /tool said: the first file/);

    // The draft is sent as it came back: the file goes to the same folder there.
    await say(app, back.id, back.text, back.attachments, true);
    assert.ok(
        (await modelTexts(app, back.id))
            .at(-2)
            ?.includes(
                `- ${join(folder, "id-second.txt")} (second.txt, text/plain, ${second.size} bytes)`,
            ),
    );

    // Archived too, nothing uses the folder any more: it goes.
    await app.commands.updateSession(back.id, owner(app), { archived: true });
    await until(() => !existsSync(folder), "the attached files to go with the last of them");
});

test("its worktree on the computer stays its own: Pi works on in it", async () => {
    const id = await talked({ worktree: true });
    const tree = meta(id)!.worktree!;

    assert.ok(
        tree.path.startsWith(join(home, ".pi-pocket", "worktrees", app.runnerPermission(id))),
    );
    await say(app, id, "write: plan.md approach B");

    const back = await app.commands.undo(id, owner(app), { entryId: await lastPrompt(id) });

    sessions.push(back.id);
    assert.equal(back.text, "write: plan.md approach B");
    assert.deepEqual(meta(back.id)?.worktree, tree);
    assert.equal(app.cwdOf(back.id), app.cwdOf(id));
    // Undo takes a message back, not what Pi did for it: the file stays, as on this server.
    assert.equal(readFileSync(join(tree.path, "plan.md"), "utf8"), "approach B");
    assert.match(git(there, "worktree", "list", "--porcelain"), new RegExp(tree.path));

    // The computer lets the session in its place into the worktree: its tools read and write there.
    await say(app, back.id, "run: pwd");
    assert.match(await answer(back.id), new RegExp(`tool said: ${tree.path}`));
    await say(app, back.id, "write: next.md approach C");
    assert.equal(readFileSync(join(tree.path, "next.md"), "utf8"), "approach C");
    await say(app, back.id, `read: ${join(tree.path, "plan.md")}`);
    assert.match(await answer(back.id), /tool said: approach B/);
});

test("its background tasks count on from the session's, so no two have one name there", async () => {
    const id = await talked();
    const start = (session: ConversationId) =>
        app.background.start(session, {
            command: "sleep 30",
            notify: false,
            requestedBy: owner(app).id,
        });
    const next = async (session: ConversationId) =>
        (await app.harness.snapshot(BackgroundDoc, session, context))?.nextAttemptId;
    const first = await start(id);
    const back = await undo(id);

    assert.equal(await tasksFolder(back.id), await tasksFolder(id), "one folder for both there");
    assert.equal(await next(back.id), await next(id), "it counts on from the session's");

    const second = await start(back.id);

    assert.notEqual(second.id, first.id);
    assert.notEqual(second.pid, first.pid);
    assert.equal(await next(back.id), await next(id), "and they count as one from then on");
});

test("Undo works while the computer is offline, and Pi goes on when it is back", async () => {
    const id = await talked();

    await runner.stop();
    await until(() => !app.runners.link(computer).online, "the runner to go");

    try {
        const back = await undo(id);

        assert.equal(back.text, "the message to take back");
        assert.equal(app.runnerOf(back.id), computer);
        assert.equal(app.runnerPermission(back.id), app.runnerPermission(id));
        assert.equal(meta(id)?.archived, true);

        // Sent while it is offline, the message waits for the computer.
        const { submissionId } = await app.commands.submit(back.id, owner(app), {
            text: "run: pwd",
            requestId: crypto.randomUUID(),
        });
        const done = (await app.harness.submission(submissionId, context))!.wait(context);

        runner = new Runner(options);
        runner.start();
        await done;
        assert.match(await answer(back.id), new RegExp(`tool said: ${there}`));
    } finally {
        // A failure above leaves the computer online for the tests that follow.
        if (!app.runners.link(computer).online) {
            runner = new Runner(options);
            runner.start();
            await until(() => app.runners.link(computer).online, "the runner to be back");
        }
    }
});

test("a guest chosen for the computer undoes a session shared with them, and it stays its starter's", async () => {
    const id = await talked();

    await app.commands.shareSession(id, owner(app), [guest.id, viewer.id]);
    approveSession(app, id, guest);

    const undone = await call<{ id: number; text: string }>(guest, `sessions/${id}/undo`, {
        entryId: await lastPrompt(id),
    });

    assert.equal(undone.status, 200);
    assert.equal(undone.body.text, "the message to take back");

    const next = String(undone.body.id) as unknown as ConversationId;

    sessions.push(next);
    assert.equal(app.runnerOf(next), computer);
    assert.equal(app.runnerPermission(next), app.runnerPermission(id));
    assert.equal(meta(next)?.createdBy, owner(app).id, "no new session of the guest's");
    assert.deepEqual(meta(next)?.sharedWith, [guest.id, viewer.id]);
    assert.equal(app.canSee(viewer, next), true);
    assert.equal(app.canSee(other, next), false, "and nobody new has it");

    // The guest prompts on there, with nobody asked again.
    const sent = await call<{ submissionId: string }>(guest, `c/${next}/submit`, {
        text: "run: pwd",
        requestId: crypto.randomUUID(),
    });

    assert.equal(sent.status, 200);
    await (await app.harness.submission(sent.body.submissionId as never, context))!.wait(context);
    assert.match(await answer(next), new RegExp(`tool said: ${there}`));
});

test("Undo there is refused to a viewer, a person invited to that one session, and someone not chosen for the computer", async () => {
    const id = await talked();
    const entryId = await lastPrompt(id);

    await app.commands.shareSession(id, owner(app), [viewer.id]);
    // A session there is shared only with people chosen for its computer: nobody else has it.
    await assert.rejects(app.commands.shareSession(id, owner(app), [viewer.id, other.id]), {
        status: 400,
    });
    // Invited to this session alone: they steer it, and start nothing, so they undo nothing.
    const invited = person("Only here", "guest", [String(id)]);

    approveSession(app, id, invited);
    const count = app.sessions().length;

    const refusal = async (user: User) => {
        const { status, body } = await call<{ error: string }>(user, `sessions/${id}/undo`, {
            entryId,
        });

        return `${status} ${body.error}`;
    };

    assert.equal(await refusal(viewer), "403 Viewers cannot prompt. Ask to be made a user.");
    assert.equal(
        await refusal(invited),
        "403 You were invited to one session and cannot start new ones.",
    );
    // Chosen for this server, not for the computer: its sessions are not there for them.
    assert.match(await refusal(other), /^404 /);
    assert.equal(app.sessions().length, count, "no session was made");
    assert.notEqual(meta(id)?.archived, true, "and the session is not archived");
});

test("Undo is checked again where it is saved: the person lost the computer meanwhile, and nothing is replaced", async (t) => {
    const id = await talked();
    const entryId = await lastPrompt(id);
    const count = app.sessions().length;

    /** Chosen for the computer, with the session shared with them: they may undo it, until `change`. */
    const lostMeanwhile = async (name: string, change: (who: User) => void) => {
        const who = person(name, "guest");

        app.config.updateUser(who.id, { approvalDays: 0 });
        app.config.setUsers(computer, [...(app.config.runnerById(computer)?.users ?? []), who.id]);
        app.config.setGivenFolders(computer, who.id, [root]);
        app.accessChanged();
        await app.commands.shareSession(id, owner(app), [...(meta(id)?.sharedWith ?? []), who.id]);
        approveSession(app, id, who);

        const held = holdBeforeSave(t);
        const refused = app.commands.undo(id, who, { entryId }).then(
            () => "undone",
            (error: unknown) => {
                const { status, message } = error as { status?: number; message?: string };

                return `${status} ${message}`;
            },
        );

        await held.reached;
        change(who);
        app.accessChanged();
        held.go();

        const said = await refused;

        t.mock.restoreAll();

        return said;
    };

    // Limited to this one session: they still steer it, and start nothing on its computer any more.
    assert.equal(
        await lostMeanwhile("Limited", (who) =>
            app.config.updateUser(who.id, { sessions: [String(id)] }),
        ),
        "403 You were invited to one session and cannot start new ones.",
    );
    // No longer chosen for the computer: their share there ended with it, so the session is not theirs to see.
    assert.match(
        await lostMeanwhile("Leaving", (who) =>
            app.config.setUsers(
                computer,
                (app.config.runnerById(computer)?.users ?? []).filter((each) => each !== who.id),
            ),
        ),
        /^404 /,
    );
    assert.equal(app.sessions().length, count, "no session was made");
    assert.notEqual(meta(id)?.archived, true, "and the session is not archived");
});

test("it keeps when the session was made, so the people who see it by its folder there stay the same", async () => {
    const id = await talked();
    // Chosen for the computer, with the session's folder, and the session shared with neither: one sees the sessions
    // made in it up to a time (Current sessions), the other the sessions made in it from that time on (New sessions).
    const current = person("Current sessions", "viewer");
    const later = person("New sessions", "viewer");
    const pause = () => new Promise((resolve) => setTimeout(resolve, 5));

    app.config.setUsers(computer, [
        ...(app.config.runnerById(computer)?.users ?? []),
        current.id,
        later.id,
    ]);
    // A session is made in one millisecond and a level set in a later one, so the time between them is the level's.
    await pause();
    app.config.setFolderLevel(computer, current.id, there, "past", Date.now(), owner(app).id);
    app.config.setFolderLevel(computer, later.id, there, "new", Date.now(), owner(app).id);
    app.accessChanged();
    assert.equal(app.canSee(current, id), true, "made before that time: theirs to read");
    assert.equal(app.canSee(later, id), false, "made before that time: not theirs");
    await pause();

    const back = await undo(id);

    assert.equal(meta(back.id)?.createdAt, meta(id)?.createdAt, "made when the session was");
    assert.equal(app.canSee(current, back.id), true, "who had it by its folder still has it");
    assert.equal(app.canSee(later, back.id), false, "and nobody new reads its history");
});

// Last: it removes the computer.
test("Undo is refused once the computer was removed, also when it goes while Undo prepares", async (t) => {
    const id = await talked();
    const entryId = await lastPrompt(id);
    const count = app.sessions().length;
    const removed = {
        status: 403,
        message:
            "The computer this session ran on was removed from this server, so it cannot run there.",
    };
    const held = holdBeforeSave(t);
    const refused = assert.rejects(app.commands.undo(id, owner(app), { entryId }), removed);

    // Its removal ends the runner with an error: nobody else waits for that.
    runner.finished.catch(() => {});
    await held.reached;
    app.runners.remove(computer);
    held.go();
    await refused;
    t.mock.restoreAll();

    // And from the start, once it is gone.
    await assert.rejects(app.commands.undo(id, owner(app), { entryId }), removed);
    assert.equal(app.sessions().length, count, "no session was made");
    assert.notEqual(meta(id)?.archived, true, "and the session is not archived");
});
