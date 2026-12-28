// Drill 6 rules: for each, one person who may gets the thing, and one who may not does not. A runner's name only to who
// is told of it (M3); no folder changes on a blocked computer (M4); every person in charge hears what waits for them
// (M5); an edit of what Pi is told makes the task its editor's (M6); a viewer acts on no card (Q3) and neither pins
// nor writes notes (Q4); a goal is handed over as a schedule is (L3); the folder picker says nothing of what is outside
// the folders given (L7); an invite whose maker may no longer invite names nothing (L8). A real App over HTTP.
import {
    type App,
    approveSession,
    cleanUp,
    context,
    linkAuthenticator,
    newSession,
    openApp,
    owner,
    root,
    scriptedModel,
    work,
} from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, describe, it, mock } from "node:test";
import type { ConversationId } from "@earendil-works/pi-durable";
import { THIS_SERVER } from "../src/server/access.ts";
import type { User } from "../src/server/config.ts";
import { GoalDoc, HooksDoc, RepoWatchesDoc, SessionsDoc } from "../src/server/docs.ts";
import { createHandler } from "../src/server/http.ts";
import { newIdentity } from "../src/server/runner-link/secure-link.ts";
import { mayAct } from "../src/server/surfaces/bindings.ts";

let app: App;
let server: Server;
let address: string;
const tokens = new Map<string, string>();
/** Chosen for this server: a guest who steers, one who manages it, and a viewer. */
let guest: User;
let manager: User;
let viewer: User;
/** Linked `laptop`; chose `lou` for it. */
let linker: User;
let lou: User;
let laptop: string;
/** The linker's session on the laptop, and who is invited to it alone. */
let onLaptop: ConversationId;
let invited: User;
/** The owner's session here, shared with the guest and the viewer. */
let shared: ConversationId;
/** The given folder of the guest, and what lies outside it. */
const given = join(root, "d6-given");
const beside = join(root, "d6-beside");
const besideFile = join(root, "d6-beside.txt");

function person(name: string, role: User["role"], sessions?: string[]): User {
    const { user, token } = app.config.addUser(name, role, sessions);

    tokens.set(user.id, token);

    return user;
}

async function call<T = Record<string, unknown>>(
    user: User,
    path: string,
    body?: unknown,
): Promise<{ status: number; body: T }> {
    const response = await fetch(`${address}/api/${path}`, {
        method: body === undefined ? "GET" : "POST",
        signal: AbortSignal.timeout(20_000),
        headers: {
            authorization: `Bearer ${tokens.get(user.id) ?? app.config.ownerToken}`,
            "X-Pocket": "1",
            "content-type": "application/json",
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    let parsed: unknown;

    try {
        parsed = JSON.parse(text);
    } catch {
        parsed = text;
    }

    return { status: response.status, body: parsed as T };
}

before(async () => {
    mkdirSync(given, { recursive: true });
    mkdirSync(beside, { recursive: true });
    writeFileSync(besideFile, "Outside the folder given.\n");
    app = await openApp(scriptedModel());
    server = createServer(
        createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }),
    );
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    shared = await newSession(app);
    guest = person("Guest", "guest");
    manager = person("Manager", "guest");
    viewer = person("Viewer", "viewer");
    app.config.setUsers(THIS_SERVER, [guest.id, manager.id, viewer.id]);

    for (const each of [guest, manager, viewer]) {
        app.config.setGivenFolders(THIS_SERVER, each.id, [realpathSync(root)]);
        app.config.updateUser(each.id, { approvalDays: 0 });
    }

    app.accessChanges.setRight(owner(app), {
        computer: THIS_SERVER,
        person: manager.id,
        right: "manages",
        on: true,
    });
    app.accessChanged();
    await app.commands.shareSession(shared, owner(app), [guest.id, viewer.id]);
    approveSession(app, shared, guest);

    // A laptop a guest linked, with one session there and a person invited to that session alone.
    linker = person("Linker", "guest");
    lou = person("Lou", "guest");
    laptop = app.config.addRunner("Lin's laptop", linker.id, newIdentity().publicKey).id;
    app.config.setUsers(laptop, [lou.id]);
    onLaptop = await newSession(app);
    await app.harness.commit(async (tx) => {
        const meta = (await tx.doc(SessionsDoc)).items[String(onLaptop)]!;

        meta.createdBy = linker.id;
        meta.runner = laptop;
        meta.sharedWith = [lou.id];
    }, context);
    invited = person("Invited", "guest", [String(onLaptop)]);
    app.accessChanged();
});

after(async () => {
    await app?.close();
    server?.closeAllConnections();
    await new Promise((resolve) => server?.close(resolve));
    cleanUp();
});

describe("M3: a runner's name goes only to who is told of it", () => {
    it("names the laptop to a person chosen for it, and says another computer to a person invited to one session", () => {
        // Both see the session; only Lou is told of its computer.
        assert.equal(app.canSee(lou, onLaptop), true);
        assert.equal(app.canSee(invited, onLaptop), true);
        assert.equal(app.policy.lists(lou, laptop), true);
        assert.equal(app.policy.lists(invited, laptop), false);

        assert.equal(app.computerFor(lou, laptop), "Lin's laptop");
        assert.equal(app.computerFor(invited, laptop), "another computer");
        assert.equal(app.computerFor(invited, laptop, true), "Another computer");
        // This server keeps its name for everyone.
        assert.equal(app.computerFor(invited, THIS_SERVER, true), app.computerTitle(THIS_SERVER));
    });

    it("sends the session view and the subagent rows with the name the reader is told", async () => {
        for (const [user, name] of [
            [lou, "Lin's laptop"],
            [invited, "another computer"],
        ] as const) {
            const view = app.conversationInfo(await app.room(onLaptop), user) as {
                runnerName?: string;
            };

            assert.equal(view.runnerName, name, user.name);
            assert.deepEqual(app.subagentComputer(onLaptop, user), { name }, user.name);
        }
    });
});

describe("M4: nobody changes the folders of a blocked computer", () => {
    it("lets the giver take back and narrow a folder while the computer works, and nobody once it is blocked", () => {
        const folder = realpathSync(root);
        const giver = person("Giver", "guest");
        const taker = person("Taker", "guest");

        app.config.setUsers(laptop, [lou.id, giver.id, taker.id]);
        app.config.setGivenFolders(laptop, taker.id, [folder], giver.id);
        app.accessChanged();

        try {
            // Allowed: the computer works.
            assert.equal(app.policy.blocked(laptop), false);
            assert.equal(app.policy.mayTakeFolder(giver, laptop, taker.id, folder), true);
            assert.equal(app.policy.maySetSees(giver, laptop, taker.id, folder, false), true);
            assert.equal(
                app.policy.maySetLevel(giver, laptop, taker, folder, "start", "none"),
                true,
            );

            // Refused: its linker is made a viewer, so it is blocked; the giver still uses it.
            app.accessChanges.setAccess(owner(app), linker.id, { role: "viewer" });
            assert.equal(app.policy.blocked(laptop), true);
            assert.equal(app.policy.mayUse(giver, laptop), true);

            for (const by of [giver, linker]) {
                assert.equal(app.policy.mayTakeFolder(by, laptop, taker.id, folder), false);
                assert.equal(app.policy.maySetSees(by, laptop, taker.id, folder, false), false);
                assert.equal(
                    app.policy.maySetLevel(by, laptop, taker, folder, "start", "none"),
                    false,
                );
            }
        } finally {
            // A viewer is made a user again only with an authenticator linked.
            linkAuthenticator(app, linker);
            app.accessChanges.setAccess(owner(app), linker.id, { role: "guest" });
            app.config.setUsers(laptop, [lou.id]);
            app.accessChanged();
        }
    });
});

describe("M5: everyone in charge hears what waits for them", () => {
    it("lists the owner and who manages this server, and not a guest who does not", () => {
        const people = app.policy.inChargePeople(THIS_SERVER);

        assert.deepEqual([...people].sort(), [owner(app).id, manager.id].sort());
        assert.equal(people.includes(guest.id), false);
        assert.deepEqual(app.policy.inChargePeopleOf(String(shared)).sort(), people.sort());
        // A runner: its linker, not the owner, who is not in charge there.
        assert.deepEqual(app.policy.inChargePeople(laptop), [linker.id]);
        assert.deepEqual(app.policy.inChargePeopleOf(String(onLaptop)), [linker.id]);
    });

    it("pushes a folder and a trust request, and notices a hard limit, to each of them and to nobody else", () => {
        const pushed = mock.method(app, "notifyEmbedders", () => 0);
        const noticed = mock.method(app, "noticeTo", () => {});

        try {
            const people = app.policy.inChargePeople(THIS_SERVER);

            app.alerts.folderRequest(
                { id: "d6-folder", person: guest.id, name: guest.name, folder: work },
                people,
            );
            app.alerts.trustRequest(
                {
                    id: "d6-trust",
                    person: guest.id,
                    name: guest.name,
                    folder: work,
                    session: String(shared),
                    title: "Shared",
                },
                people,
            );
            app.alerts.ownerAlert(shared, "Hard limit", "It stopped.");

            const to = (calls: typeof pushed.mock.calls) =>
                calls.map((each) => each.arguments[0] as string).sort();

            assert.deepEqual(to(pushed.mock.calls), [...people, ...people].sort());
            assert.deepEqual(to(noticed.mock.calls as never), [...people].sort());
            assert.equal(to(pushed.mock.calls).includes(guest.id), false);
            assert.equal(to(noticed.mock.calls as never).includes(guest.id), false);
        } finally {
            pushed.mock.restore();
            noticed.mock.restore();
        }
    });
});

describe("M6: an edit of what Pi is told makes the task its editor's", () => {
    it("makes an edited webhook its editor's, and refuses who may not manage it", async () => {
        await app.harness.commit(async (tx) => {
            (await tx.doc(HooksDoc)).items["d6-hook"] = {
                id: "d6-hook",
                secret: "d6-hook-secret",
                name: "Builds",
                instructions: "Look",
                target: Number(shared),
                by: guest.id,
                createdAt: Date.now(),
                count: 0,
            };
        }, context);
        const by = async () =>
            (await app.harness.snapshot(HooksDoc, context))?.items["d6-hook"]?.by;

        // Refused: a person who may not manage it changes nothing.
        await assert.rejects(app.hooks.update(invited, "d6-hook", "Do more"), { status: 404 });
        assert.equal(await by(), guest.id);

        // Allowed: who is in charge edits it, and it is theirs.
        const edited = await app.hooks.update(owner(app), "d6-hook", "Do more");

        assert.equal(edited.instructions, "Do more");
        assert.equal(await by(), owner(app).id);
    });

    it("makes a repository watch its editor's when who may post to Pi changes, and refuses who may not manage it", async () => {
        await app.harness.commit(async (tx) => {
            (await tx.doc(RepoWatchesDoc)).items["d6-watch"] = {
                id: "d6-watch",
                repo: "example/d6",
                events: ["issues"],
                instructions: "Triage",
                branch: "main",
                target: Number(shared),
                by: guest.id,
                byPi: false,
                createdAt: Date.now(),
                since: new Date().toISOString(),
                taskId: "d6-watch-task",
                next: Date.now() + 3_600_000,
            } as never;
        }, context);
        const watch = async () =>
            (await app.harness.snapshot(RepoWatchesDoc, context))?.items["d6-watch"];

        await assert.rejects(app.repoWatches.setAnyone(invited, "d6-watch", true), {
            status: 404,
        });
        assert.equal((await watch())?.by, guest.id);
        assert.equal((await watch())?.anyone, undefined);

        await app.repoWatches.setAnyone(owner(app), "d6-watch", true);
        assert.equal((await watch())?.by, owner(app).id);
        assert.equal((await watch())?.anyone, true);
    });
});

describe("Q3: a viewer acts on no card", () => {
    it("lets a guest act on an anyone control, and refuses a viewer", () => {
        assert.equal(mayAct({ id: guest.id, role: "guest" }, "anyone", owner(app).id), true);
        assert.equal(mayAct({ id: viewer.id, role: "viewer" }, "anyone", owner(app).id), false);
        assert.equal(mayAct({ id: viewer.id, role: "viewer" }, "requester", viewer.id), false);
    });
});

describe("Q4: who steers pins and writes notes; a viewer reads them", () => {
    it("lets the guest pin and save notes, and refuses the viewer both", async (t) => {
        const message = await app.collab.postChat(shared, guest, {
            text: "Pin me",
            requestId: "d6-pin",
        });

        await assert.rejects(app.collab.pin(shared, viewer, { chatId: message.id }), {
            status: 403,
        });
        const check = t.mock.method(app, "requireSteer");

        assert.deepEqual(await app.collab.pin(shared, guest, { chatId: message.id }), {
            pinned: true,
        });
        assert.ok(check.mock.callCount() >= 2, "pin checks at entry and when saving");

        await assert.rejects(app.collab.saveNotes(shared, viewer, "The viewer's plan", 0), {
            status: 403,
        });
        check.mock.resetCalls();
        assert.equal((await app.collab.saveNotes(shared, guest, "The plan", 0)).text, "The plan");
        assert.ok(check.mock.callCount() >= 2, "notes check at entry and when saving");
    });
});

describe("L3: a goal is handed over as a schedule is", () => {
    it("hands the goal of a person who loses the session to who is in charge, and keeps the starter's own", async () => {
        const alex = person("Alex", "guest");
        const bea = person("Bea", "guest");

        app.config.setUsers(THIS_SERVER, [guest.id, manager.id, viewer.id, alex.id, bea.id]);

        const beas = await newSession(app);
        const kept = await newSession(app);

        await app.harness.commit(async (tx) => {
            for (const id of [beas, kept]) {
                const meta = (await tx.doc(SessionsDoc)).items[String(id)]!;

                meta.createdBy = bea.id;
                meta.sharedWith = [alex.id];
            }
        }, context);

        for (const [id, by] of [
            [beas, alex.id],
            [kept, bea.id],
        ] as const) {
            await app.harness.commit(async (tx) => {
                (await tx.doc(GoalDoc, id)).goal = {
                    command: "true",
                    by,
                    max: 3,
                    tries: 0,
                    status: "working",
                    counted: [],
                };
            }, context);
        }

        // Alex is taken off this server: their goal goes to who is in charge; Bea's stays hers.
        await app.accessChanges.choosePeople(THIS_SERVER, [
            guest.id,
            manager.id,
            viewer.id,
            bea.id,
        ]);

        const goalBy = async (id: ConversationId) =>
            (await app.harness.snapshot(GoalDoc, id, context))?.goal?.by;

        assert.equal(await goalBy(beas), owner(app).id);
        assert.equal(await goalBy(kept), bea.id);
    });
});

describe("L7: the folder picker says nothing of what is outside the folders given", () => {
    it("browses inside a given folder, and answers alike for a missing path, a file, and a folder outside", async () => {
        const picker = person("Picker", "guest");

        app.config.setUsers(THIS_SERVER, [...(app.config.server.users ?? []), picker.id]);
        app.config.setGivenFolders(THIS_SERVER, picker.id, [realpathSync(given)]);
        app.accessChanged();

        const list = (path: string) => call(picker, `fs?path=${encodeURIComponent(path)}`);

        // Inside: the folder itself, listed; a missing path inside is an error of its own.
        const inside = await list(given);

        assert.equal(inside.status, 200);
        assert.equal((inside.body as { path?: string }).path, realpathSync(given));
        assert.notEqual((await list(join(given, "missing"))).status, 200);

        // Outside: one answer, the folders given, whatever is there.
        const answers = await Promise.all(
            [beside, besideFile, join(root, "d6-not-there")].map(list),
        );

        for (const answer of answers) {
            assert.equal(answer.status, 200);
            assert.deepEqual((answer.body as { given?: string[] }).given, [realpathSync(given)]);
            assert.deepEqual(answer.body, answers[0]!.body);
        }
    });
});

describe("L8: an invite whose maker may no longer invite names nothing", () => {
    it("names the session while its maker may invite, and shows Invite expired with no title once they may not", async () => {
        app.accessChanges.setRight(owner(app), { person: guest.id, right: "invites", on: true });

        // A session the guest started: theirs to invite to.
        const theirs = await newSession(app);

        await app.harness.commit(async (tx) => {
            (await tx.doc(SessionsDoc)).items[String(theirs)]!.createdBy = guest.id;
        }, context);
        approveSession(app, theirs, guest);
        const title = `the session “${await app.conversationTitle(theirs)}”`;

        try {
            const made = await call<{ code: string }>(guest, "invite", {
                session: String(theirs),
            });

            assert.equal(made.status, 200);

            const page = async () => {
                const response = await fetch(`${address}/join/${made.body.code}`);

                return { status: response.status, text: await response.text() };
            };

            // Allowed: the maker may invite, so the page names the session.
            const open = await page();

            assert.equal(open.status, 200);
            assert.ok(open.text.includes(title), open.text);

            // Refused: the owner takes the right away; the page names nothing.
            app.accessChanges.setRight(owner(app), {
                person: guest.id,
                right: "invites",
                on: false,
            });

            const closed = await page();

            assert.equal(closed.status, 410);
            assert.ok(closed.text.includes("Invite expired"));
            assert.equal(closed.text.includes(title), false);
            assert.equal(closed.text.includes("the session “"), false);
        } finally {
            app.accessChanges.setRight(owner(app), {
                person: guest.id,
                right: "invites",
                on: false,
            });
        }
    });
});
