// Computer names in refusals, copy notes, and push titles. Use the real app and one loopback runner.
import {
    type App,
    cleanUp,
    context,
    fakeTab,
    newSession,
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
import { mkdirSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, beforeEach, test, type TestContext } from "node:test";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai/providers/faux";
import type { ConversationId } from "@earendil-works/pi-durable";
import { Runner } from "../packages/runner/src/runner.ts";
import { THIS_SERVER } from "../src/server/access.ts";
import type { User } from "../src/server/config.ts";
import { ChatDoc } from "../src/server/docs.ts";
import { HttpError } from "../src/server/errors.ts";
import { createHandler } from "../src/server/http.ts";
import { MAX_TITLE, type PushMessage } from "../src/server/push.ts";
import { linkInProcess } from "../src/server/runner-link/secure-link.ts";

const there = join(root, "laptop");
const serverName = "Opti two";
let app: App;
let http: Server;
let address: string;
let runner: Runner;
let laptop: string;
let here: ConversationId;
let onLaptop: ConversationId;
let boss: User;
let linker: User;
let chosen: User;
let manager: User;
let stranger: User;
/** A saved share with someone who was never chosen for the computer. Not an invite to a single session. */
let sharedOnly: User;
let seen = "";
const tokens = new Map<string, string>();

function person(name: string): User {
    const { user, token } = app.config.addUser(name, "guest");

    tokens.set(user.id, token);

    return user;
}

before(async () => {
    mkdirSync(there);

    for (const folder of [work, there]) {
        execFileSync("git", ["init", "-q"], { cwd: folder });
        execFileSync("git", ["remote", "add", "origin", "https://example.com/word-tests.git"], {
            cwd: folder,
        });
    }

    app = await openApp(
        scriptedModel((request) => {
            seen = JSON.stringify(request.messages);

            return fauxAssistantMessage([fauxText("ok")]);
        }),
    );
    boss = owner(app);
    linker = person("Linker");
    chosen = person("Chosen");
    manager = person("Manager");
    stranger = person("Stranger");
    sharedOnly = person("Reader of a saved share");
    app.config.updateUser(linker.id, { approvalDays: 0 });

    for (const user of [linker, chosen, stranger]) {
        app.accessChanges.setRight(boss, { person: user.id, right: "linksRunners", on: true });
    }

    http = createServer(
        createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }),
    );
    http.on("upgrade", (request, socket, head) => {
        if (!app.runners.upgrade(request, socket, head)) {
            socket.destroy();
        }
    });
    await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
    address = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
    const { code } = app.runners.makeCode("Laptop", linker.id);
    const linked = linkInProcess((request) => app.runners.redeem(request), code);

    laptop = linked.id;
    runner = new Runner({
        link: { server: address, ...linked },
        version: "test",
        cwd: there,
        log: () => {},
        retryMs: [50, 100, 200],
    });
    runner.start();
    await until(() => app.runners.link(laptop).online, "Laptop to connect");

    for (const [id, by, people] of [
        [THIS_SERVER, boss, [chosen.id, manager.id]],
        [laptop, linker, [boss.id, chosen.id, manager.id]],
    ] as const) {
        await app.accessChanges.choosePeople(id, [...people], by);
        app.accessChanges.setRight(by, {
            computer: id,
            person: manager.id,
            right: "manages",
            on: true,
        });
        app.accessChanges.setRight(by, {
            computer: id,
            person: chosen.id,
            right: "reshares",
            on: true,
        });
    }

    here = await newSession(app);
    ({ id: onLaptop } = await app.commands.createSession(linker, { runner: laptop, cwd: there }));
    await app.commands.shareSession(here, boss, [chosen.id]);
    await app.commands.shareSession(onLaptop, linker, [boss.id, chosen.id]);
    // `seesWith` still honors a saved share to someone who never used the computer. In particular this lets
    // configure reach the move check after requireDriver, without bypassing it or taking the invite-only branch.
    await app.commit(async (tx) => {
        const sessions = (await app.sessionsIn(tx)).items;

        for (const id of [here, onLaptop]) {
            const meta = sessions[String(id)]!;

            meta.sharedWith = [...(meta.sharedWith ?? []), sharedOnly.id];
        }
    }, context);
});

beforeEach(() => {
    app.nameServer(boss, serverName);
});

after(async () => {
    await runner?.stop();
    await app?.close();
    http?.closeAllConnections();
    await new Promise<void>((resolve) =>
        http === undefined ? resolve() : http.close(() => resolve()),
    );
    cleanUp();
});

function doesNotKnowLaptop(): void {
    assert.equal(app.policy.mayUse(stranger, laptop), false);
    assert.equal(app.canSee(stranger, onLaptop), false);
}

async function privateRefusal(
    run: (user: User) => Promise<unknown>,
    message: string,
    status = 403,
): Promise<void> {
    doesNotKnowLaptop();
    await assert.rejects(run(stranger), (error: unknown) => {
        assert.ok(error instanceof HttpError);
        assert.equal(error.status, status);
        assert.doesNotMatch(error.message, /Laptop/);
        assert.equal(error.message, message);

        return true;
    });
}

async function runnerRefusal(user: User, path: string, method: "DELETE" | "POST"): Promise<string> {
    const response = await fetch(`${address}/api/runners/${path}`, {
        method,
        headers: {
            authorization: `Bearer ${tokens.get(user.id)}`,
            "X-Pocket": "1",
            "content-type": "application/json",
        },
        ...(method === "POST" ? { body: JSON.stringify({ runner: laptop }) } : {}),
    });
    const body = (await response.json()) as { error: string };

    assert.equal(response.status, 403, body.error);

    return body.error;
}

/** Test the blocked policy against the live records; put the linker's role back for the other tests. */
async function whileBlocked(run: () => Promise<void>): Promise<void> {
    app.config.giveRole(linker.id, "viewer");

    try {
        await run();
    } finally {
        app.config.giveRole(linker.id, "guest");
    }
}

const notShared = "This session is not shared with you.";
const cannotStart = "You are not chosen for this computer yet. Ask whoever is in charge of it.";

/** The two computers and who can do what on them. */
function computers() {
    return [
        { id: THIS_SERVER, name: "Opti two", by: boss, session: here },
        { id: laptop, name: "Laptop", by: linker, session: onLaptop },
    ] as const;
}

function setRight(by: User, id: string, target: User, right: "manages" | "wheel"): void {
    app.accessChanges.setRight(by, { computer: id, person: target.id, right, on: true });
}

test("called names the server and a chosen runner, but not a stranger's runner", () => {
    doesNotKnowLaptop();
    assert.equal(app.policy.called(stranger, THIS_SERVER), "Opti two");
    app.nameServer(boss, null);
    assert.equal(app.policy.called(stranger, THIS_SERVER), "this server");
    assert.equal(app.policy.called(chosen, laptop), "Laptop");
    assert.equal(app.policy.called(stranger, laptop), "this computer");

    // The name goes with the row: whoever gets a runner's row in the list of computers is told its name, nobody else.
    for (const user of [boss, linker, chosen, manager, stranger, sharedOnly]) {
        const listed = app.runners.list(user).some((row) => row.id === laptop);

        assert.equal(app.policy.lists(user, laptop), listed, user.name);
        assert.equal(app.policy.called(user, laptop) === "Laptop", listed, user.name);
    }
});

test("starting a session names the server, not a runner the person does not know", async () => {
    await assert.rejects(app.commands.createSession(stranger, { cwd: work }), {
        status: 403,
        message: "You are not chosen for Opti two yet. Ask whoever is in charge of it.",
    });
    await privateRefusal(
        (user) => app.commands.createSession(user, { runner: laptop, cwd: there }),
        cannotStart,
    );
});

test("a blocked computer is named for a person chosen there", async () => {
    await whileBlocked(async () => {
        const start = (user: User) =>
            app.commands.createSession(user, { runner: laptop, cwd: there });

        await assert.rejects(start(chosen), {
            status: 403,
            message:
                "Laptop is blocked: the person who linked it is a viewer now. It works again when they are made a user.",
        });
        await privateRefusal(start, cannotStart);
    });
});

test("a folder not given names the right computer", async () => {
    for (const [index, { id, name }] of computers().entries()) {
        await assert.rejects(app.approveStart(chosen, index === 0 ? work : there, undefined, id), {
            status: 403,
            message: `You were not given this folder. Ask whoever is in charge of ${name} to add it.`,
        });
    }
});

test("changing the server's settings is refused with the server's name", () => {
    assert.throws(() => app.nameServer(chosen, "Another name"), {
        status: 403,
        message: "Only the owner, or someone who manages Opti two, can do this.",
    });
});

test("changing a runner's settings names only a runner the person may use", async () => {
    const change = (user: User) => app.accessChanges.choosePeople(laptop, [], user);

    await assert.rejects(change(chosen), {
        status: 403,
        message: "Only whoever is in charge of Laptop can change its settings.",
    });
    await privateRefusal(
        change,
        "Only whoever is in charge of this computer can change its settings.",
    );
});

test("linking again names only a runner the person may use", async () => {
    doesNotKnowLaptop();
    assert.equal(
        await runnerRefusal(chosen, "code", "POST"),
        "Only who linked Laptop can link it again.",
    );
    const refused = await runnerRefusal(stranger, "code", "POST");

    assert.doesNotMatch(refused, /Laptop/);
    assert.equal(refused, "Only who linked this computer can link it again.");
});

test("unlinking names only a runner the person may use", async () => {
    doesNotKnowLaptop();
    assert.equal(
        await runnerRefusal(chosen, laptop, "DELETE"),
        "Only who linked Laptop or the owner of Pi Pocket can remove it.",
    );
    const refused = await runnerRefusal(stranger, laptop, "DELETE");

    assert.doesNotMatch(refused, /Laptop/);
    assert.equal(refused, "Only who linked this computer or the owner of Pi Pocket can remove it.");
});

test("a refusal to allow a typed command names the server", () => {
    assert.equal(
        app.cannotAllow(chosen, {
            id: "held-command",
            conversationId: here,
            taskId: 1 as never,
            tool: "bash",
            subject: "echo hello",
            reason: "Test approval",
            createdAt: app.now(),
            typedBy: chosen.id,
            requestedBy: chosen.id,
        }),
        "Only the owner, or someone who manages Opti two, can allow a command you typed.",
    );
});

for (const [verb, refuse, ending] of [
    [
        "publishing",
        (id: ConversationId, user: User) => app.shares.create(id, user, { id: "demo" }),
        "can publish to anyone.",
    ],
    [
        "ending a publication",
        (id: ConversationId, user: User) => app.shares.revoke(user, id, "token"),
        "end one.",
    ],
    [
        "switching a branch",
        (id: ConversationId, user: User) => app.workspace.switchBranch(id, user, { name: "other" }),
        "can switch its branch.",
    ],
] as const) {
    test(`${verb} names the computer when the person cannot start there`, async () => {
        await assert.rejects(refuse(here, sharedOnly), {
            status: 403,
            message: `Only people who may start sessions on Opti two ${ending}`,
        });
        await whileBlocked(async () => {
            await assert.rejects(refuse(onLaptop, chosen), {
                status: 403,
                message: `Only people who may start sessions on Laptop ${ending}`,
            });
        });
        await privateRefusal((user) => refuse(onLaptop, user), notShared, 404);
    });
}

test("moving a session as a guest with only a saved share names the server", async () => {
    for (const [id, name] of [
        [here, "Opti two"],
        [onLaptop, "this computer"],
    ] as const) {
        await assert.rejects(app.commands.configure(id, sharedOnly, { cwd: work }), {
            status: 403,
            message: `Only people who may start sessions on ${name} can move a session to another folder.`,
        });
    }

    await privateRefusal(
        (user) => app.commands.configure(onLaptop, user, { cwd: there }),
        notShared,
        404,
    );
});

test("giving a folder to someone not chosen names the computer", async () => {
    for (const { id, name, by } of computers()) {
        await assert.rejects(app.accessChanges.giveFolder(by, id, stranger.id, work, true), {
            status: 400,
            message: `Choose them for ${name} first.`,
        });
    }
});

test("giving a right to someone not chosen names the computer", () => {
    for (const { id, name, by } of computers()) {
        assert.throws(() => setRight(by, id, stranger, "wheel"), {
            status: 400,
            message: `Choose them for ${name} first.`,
        });
    }
});

test("a refusal from the rights store names the computer", (t) => {
    // The chosen check normally prevents this guard from being reached. Exercise the app's real error path
    // when the store declines the save. Do not replace the policy checks before it.
    const save = t.mock.method(app.config, "setComputerRight", () => false);

    for (const { id, name, by } of computers()) {
        assert.throws(() => setRight(by, id, chosen, "wheel"), {
            status: 400,
            message: `Choose them for ${name} first.`,
        });
    }

    assert.equal(save.mock.callCount(), 2);
});

test("only the owner of the named computer chooses its managers", async () => {
    for (const { id, name } of computers()) {
        assert.throws(() => setRight(manager, id, chosen, "manages"), {
            status: 403,
            message: `Only the owner of ${name} chooses who manages it.`,
        });
    }

    await privateRefusal(
        async (user) => setRight(user, laptop, chosen, "manages"),
        "Only the owner of this computer chooses who manages it.",
    );
});

test("only the owner of the named computer takes a manager off it", async () => {
    for (const { id, name } of computers()) {
        await assert.rejects(app.accessChanges.choosePerson(id, manager.id, false, manager), {
            status: 403,
            message: `Only the owner of ${name} takes a manager off it.`,
        });
        assert.equal(app.policy.inCharge(manager, id), true);
    }
});

test("a refusal to continue Pi's sessions here names the server", async () => {
    await assert.rejects(app.piSessions.list(chosen), {
        status: 403,
        message: "Only whoever is in charge of Opti two can continue Pi's sessions here.",
    });
});

test("Undo on a blocked computer is refused with its name and its linker's", async () => {
    await whileBlocked(async () => {
        await assert.rejects(app.commands.undo(onLaptop, chosen, {}), {
            status: 403,
            message:
                "Laptop is blocked: Linker, who linked it, is a viewer now. It works again when they are made a user.",
        });
    });
    assert.notEqual(app.sessionMeta(onLaptop)?.archived, true);
});

test("a copy names both computers in chat and in the note to Pi", async () => {
    await say(app, onLaptop, "Before the copy");
    const copy = await app.commands.fork(onLaptop, boss, { place: { runner: null, cwd: work } });

    assert.equal(app.runnerOf(copy.id), undefined);
    const chat = await app.harness.snapshot(ChatDoc, copy.id, context);

    assert.ok(
        chat?.messages.some(
            (line) => line.kind === "event" && line.text.endsWith(` to run on Opti two in ${work}`),
        ),
    );
    await say(app, copy.id, "After the copy");
    assert.ok(
        seen.includes(
            `made this copy to run on Opti two in ${work}. Paths earlier in this conversation were on Laptop in ${there}`,
        ),
        seen,
    );
});

test("sharing one session names its computer when the recipient was not chosen", async () => {
    for (const { by, name, session } of computers()) {
        await assert.rejects(app.commands.shareSession(session, by, [stranger.id]), {
            status: 400,
            message: `Stranger cannot use ${name}: choose them for it first.`,
        });
        await assert.rejects(app.commands.shareSession(session, chosen, [stranger.id]), {
            status: 400,
            message: `Stranger cannot use ${name}. Whoever is in charge of it chooses who uses it.`,
        });
    }
});

test("sharing from a person's page names each refused session's computer", async () => {
    for (const { by, name, session } of computers()) {
        for (const [user, ending] of [
            [by, ": choose them for it first."],
            [chosen, ". Whoever is in charge of it chooses who uses it."],
        ] as const) {
            const reply = await app.commands.shareWith(user, stranger.id, {
                share: [Number(session)],
            });

            assert.deepEqual(reply.refused, [
                { id: Number(session), reason: `Stranger cannot use ${name}${ending}` },
            ]);
        }
    }
});

test("Memory names the computer of the other copy of the repository", async () => {
    await app.memory.remember(here, boss, { text: "A lesson saved here" });
    await app.memory.remember(onLaptop, boss, { text: "A lesson saved there" });

    assert.deepEqual(
        (await app.memory.view(onLaptop, boss)).others?.map((copy) => copy.computer),
        ["Opti two"],
    );
    assert.deepEqual(
        (await app.memory.view(here, boss)).others?.map((copy) => copy.computer),
        ["Laptop"],
    );
});

// Only the computer of the copy is checked here. A lesson's source session still shows its title, and the first title
// of a session on a runner is "<folder> on <computer>" (`commands/sessions.ts`), so that title can still carry the name.
test("Memory says another computer for the other copy to a person who is not told of it", async () => {
    await app.memory.remember(here, boss, { text: "A lesson saved here" });
    await app.memory.remember(onLaptop, boss, { text: "A lesson saved there" });

    // Sees both sessions by a saved share, and has no row for the laptop.
    assert.equal(app.canSee(sharedOnly, here), true);
    assert.equal(app.policy.lists(sharedOnly, laptop), false);
    const fromHere = await app.memory.view(here, sharedOnly);

    assert.deepEqual(
        fromHere.others?.map((copy) => copy.computer),
        ["another computer"],
    );
    // This server's name is no secret: everyone signed in knows it.
    assert.deepEqual(
        (await app.memory.view(onLaptop, sharedOnly)).others?.map((copy) => copy.computer),
        ["Opti two"],
    );
});

test("a refused Allow for a folder request names its computer", async () => {
    for (const [id, name, folder] of [
        [THIS_SERVER, "Opti two", work],
        [laptop, "Laptop", there],
    ] as const) {
        app.config.setGivenFolders(id, chosen.id, [folder]);
        const abort = new AbortController();
        const waiting = assert.rejects(app.approveStart(chosen, folder, abort.signal, id), {
            status: 409,
            message: "Cancelled.",
        });

        try {
            await until(
                () => app.folderRequests.list(chosen).length === 1,
                `folder request on ${name}`,
            );
            const [request] = app.folderRequests.list(chosen);

            await assert.rejects(
                app.folderRequests.approve(chosen, request!.id, { method: "owner" }),
                {
                    status: 403,
                    message: `Only whoever is in charge of ${name} can allow this.`,
                },
            );
        } finally {
            abort.abort();
            await waiting;
            app.config.setGivenFolders(id, chosen.id, []);
        }
    }
});

test("a session-only requester is never told the runner's name: not in the session, nor when Allow is refused", async () => {
    const guest = app.config.addUser("Invited to Laptop session", "guest", [String(onLaptop)]).user;

    assert.equal(app.policy.mayUse(guest, laptop), false);
    assert.equal(app.canSee(guest, onLaptop), true);
    assert.equal(app.policy.called(guest, laptop), "this computer");

    // Its name goes to who is told of the computer (chosen for it), and "another computer" to the invitee.
    for (const [reader, name] of [
        [chosen, "Laptop"],
        [guest, "another computer"],
    ] as const) {
        const tab = fakeTab(onLaptop, reader);

        await app.attach(tab.client);

        try {
            assert.equal(
                (tab.field("conversation") as { runnerName?: string } | undefined)?.runnerName,
                name,
                reader.name,
            );
        } finally {
            app.detach(tab.client);
        }
    }

    // The approval is revoked to make requireDriver ask for a renewal without waiting for the clock.
    app.folderApprovals.revoke(String(onLaptop), true);
    const renewal = app.requireDriver(onLaptop, guest);

    try {
        await until(
            () => app.folderRequests.list(guest).length === 1,
            "the invitee's renewal request",
        );
        const [request] = app.folderRequests.list(guest);

        assert.equal(request?.kind, "renew");
        assert.equal(request?.computerName, "another computer");
        await assert.rejects(app.folderRequests.approve(guest, request!.id, { method: "owner" }), {
            status: 403,
            message: "Only whoever is in charge of another computer can allow this.",
        });
    } finally {
        // Renew from the session row as the linker. That settles the wait even if the assertion failed.
        await app.renewApproval(linker, onLaptop);
        await renewal;
    }
});

async function pushTitles(t: TestContext): Promise<() => { embedder: unknown[]; store: string[] }> {
    const tab = fakeTab(undefined, boss);
    const client = { ...tab.client, embedder: "embedder-notify" as const, visible: false };
    const store = app.pushStore!;
    const pushes: string[] = [];

    await app.attach(client);
    t.after(() => app.detach(client));
    // A subscribed device, with transport replaced so no request goes to a push service.
    t.mock.method(store, "subscriptions", () => [{}]);
    t.mock.method(store, "notify", async (person: string, message: PushMessage) => {
        assert.equal(person, boss.id);
        pushes.push(message.title);

        return 1;
    });

    return () => ({
        embedder: tab.events
            .splice(0)
            .filter((event) => event.event === "embedder-notify")
            .map((event) => event.data.title),
        store: pushes.splice(0),
    });
}

const pushMessage = (title: string): PushMessage => ({ title, body: "Body", url: `/s/${here}` });

test("every push path gives the same title to Web Push and to embedders", async (t) => {
    const titles = await pushTitles(t);
    const sent = [
        "Session ended",
        "Authenticator codes locked out",
        "Chosen · Chat",
        "New session",
        // The test notification of the Notifications page: titled as the real ones are.
        "Pi Pocket",
    ];

    for (const name of [null, "Opti two"]) {
        app.nameServer(boss, name);
        await app.alerts.push(boss.id, here, "done", pushMessage("Session ended"));
        app.alerts.lockout({ person: boss.id, until: app.now() + 60_000, count: 1 });
        app.alerts.direct(chosen, boss, {
            id: "message",
            at: app.now(),
            userId: chosen.id,
            text: "Hi",
        });
        app.alerts.folderRequest(
            { id: "request", person: chosen.id, name: chosen.name, folder: work },
            [boss.id],
        );
        const tested = await fetch(`${address}/api/push/test`, {
            method: "POST",
            headers: { authorization: `Bearer ${app.config.ownerToken}`, "X-Pocket": "1" },
        });

        assert.equal(tested.status, 200, await tested.text());
        const expected = name === null ? sent : sent.map((title) => `${title} · Opti two`);

        assert.deepEqual(titles(), { embedder: expected, store: expected });
    }
});

test("a long push title cuts the title, not the server name", async (t) => {
    const titles = await pushTitles(t);
    const title = "A".repeat(300);
    const suffix = " · Opti two";
    // Cut as a long title always is (`clip`): it ends with "…", then the whole name.
    const expected = `${title.slice(0, MAX_TITLE - suffix.length - 1)}…${suffix}`;

    await app.alerts.push(boss.id, here, "done", pushMessage(title));
    const message = titles();

    assert.deepEqual(message, { embedder: [expected], store: [expected] });
    assert.equal(message.store[0]?.length, MAX_TITLE);
    assert.ok(message.store[0]?.endsWith(suffix));
});
