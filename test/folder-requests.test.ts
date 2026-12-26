// Session approvals on this server (`folder-requests.ts`, `folder-approvals.ts`): a chosen person's new session in a
// folder the owner gave them waits for their own authenticator code or the owner's Allow, kept for that session. It lasts
// its last user's approval time after their last use; then the session is locked until its starter's code or the
// owner's Allow renews it. The owner needs none here; a folder not given, or someone not chosen, is refused before
// anything waits. Copies, moves, and linked sessions inherit. Each person's tabs hear only their own requests; the
// owner's hear every one.
import {
    type App,
    cleanUp,
    context,
    fakeTab,
    lastText,
    modelTexts,
    openApp,
    owner,
    root,
    scriptedModel,
    until,
} from "./helpers.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test, type TestContext } from "node:test";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai/providers/faux";
import type { ConversationId } from "@earendil-works/pi-durable";
import { THIS_SERVER } from "../src/server/access.ts";
import { ownRequest } from "../src/server/requests.ts";
import { STEP_MS, totp } from "../src/server/totp.ts";
import type { User } from "../src/server/config.ts";
import { FOLDER_REQUEST_MS, type FolderRequestView } from "../src/server/folder-requests.ts";
import { createHandler } from "../src/server/http.ts";

let clock = 1_800_000_000_000;
/** Set, the next run answers only once `release` is called, so a test can end an approval while that run works. */
let hold = false;
let release: (() => void) | undefined;

/** The echo model; one run waits for `release` when a test asked it to `hold`. */
const route: FauxResponseStep = async (request) => {
    if (hold) {
        hold = false;
        await new Promise<void>((resolve) => (release = resolve));
    }

    return fauxAssistantMessage([fauxText(`echo: ${lastText(request as never).text}`)]);
};

let app: App;
let server: Server;
let address: string;
const tokens = new Map<string, string>();
let alex: User;
let gale: User;
let vera: User;
let stranger: User;
let alexSecret: string;
let folderCount = 0;

function person(name: string, role: User["role"]): User {
    const { user, token } = app.config.addUser(name, role);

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

/** The folder the owner gives everyone here, and new folders in it (real paths). */
let given: string;

function newFolder(): string {
    const folder = join(given, `p${String(++folderCount)}`);

    mkdirSync(folder, { recursive: true });

    return realpathSync(folder);
}

/** The next code of `secret`: each code works once, so the clock moves on a step first. */
function nextCode(secret: string): string {
    clock += STEP_MS;

    return totp(secret, Math.floor(clock / STEP_MS));
}

/** `user`'s request to renew a locked session, once it is there. */
async function renewing(user: User): Promise<FolderRequestView> {
    let found: FolderRequestView | undefined;

    await until(() => {
        found = app.folderRequests
            .list(user)
            .find((each) => each.kind === "renew" && each.person === user.id);

        return found !== undefined;
    }, `${user.name}'s request to renew`);

    return found!;
}

const DAY = 86_400_000;

/** The request `user` waits on, once it is there. */
async function pending(user: User, folder: string): Promise<FolderRequestView> {
    let found: FolderRequestView | undefined;

    await until(() => {
        found = app.folderRequests.list(user).find((each) => each.folder === folder);

        return found !== undefined;
    }, `a folder request for ${folder}`);

    return found!;
}

before(async () => {
    app = await openApp(scriptedModel(route), undefined, () => clock);
    alex = person("Alex", "guest");
    gale = person("Gale", "guest");
    vera = person("Vera", "viewer");
    stranger = person("Stranger", "guest");
    app.config.setUsers(THIS_SERVER, [alex.id, gale.id, vera.id]);
    mkdirSync(join(root, "projects"), { recursive: true });
    given = realpathSync(join(root, "projects"));
    server = createServer(
        createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }),
    );
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    address = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;

    const begun = app.authenticators.begin(alex.id, "Alex");

    alexSecret = begun.secret;
    app.authenticators.confirm(alex.id, nextCode(alexSecret));
});

beforeEach(() => {
    for (const each of [alex, gale, vera]) {
        app.config.setGivenFolders(THIS_SERVER, each.id, [given]);
        app.config.updateUser(each.id, { approvalDays: undefined });
    }

    app.config.setStopAsking(THIS_SERVER, false);
    app.config.setFolderApprovals([]);
});

after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await app.close();
    cleanUp();
});

test("the owner starts a session in any folder here without an approval", async () => {
    const folder = newFolder();
    const { id } = await app.commands.createSession(owner(app), { cwd: folder });

    assert.equal(app.cwdOf(id), folder);
    assert.deepEqual(app.folderRequests.list(owner(app)), []);
    // Nobody was asked, but the session has an approval on the owner's clock, for the people it is shared with.
    assert.deepEqual(
        app.config.folderApprovals
            .filter((each) => each.session === String(id))
            .map((each) => [each.method, each.by]),
        [["owner", owner(app).id]],
    );
});

test("someone not chosen for this server is refused before anything waits", async () => {
    const folder = newFolder();

    await assert.rejects(
        app.commands.createSession(stranger, { cwd: folder }),
        /not chosen for this server/,
    );
    await assert.rejects(app.approveStart(vera, folder), /Viewers cannot start sessions/);
    assert.deepEqual(app.folderRequests.list(owner(app)), []);
});

test(
    "a folder beside a given one, named as that one with a backslash, is not in it",
    { skip: process.platform === "win32" },
    async () => {
        // On this system `\` is a character of a name: this is a folder beside the given one, not one in it.
        const beside = `${given}\\inside`;

        mkdirSync(beside, { recursive: true });
        assert.equal(app.policy.mayUseFolder(alex, THIS_SERVER, beside), false);
        await assert.rejects(
            app.commands.createSession(alex, { cwd: beside }),
            /not given this folder/,
        );
        assert.deepEqual(app.folderRequests.list(owner(app)), []);

        // The picker does not list it either: it shows the given folders instead.
        const away = await call<{ dirs: { path: string }[] }>(
            alex,
            `fs?path=${encodeURIComponent(beside)}`,
        );

        assert.equal(away.status, 200);
        assert.deepEqual(
            away.body.dirs.map((each) => each.path),
            [given],
        );
        // And nothing is made in it.
        assert.equal((await call(alex, "fs", { path: join(beside, "made") })).status, 403);
    },
);

test("a folder not given is refused before anything waits, and the picker stays in the given ones", async () => {
    const outside = join(root, "outside");

    mkdirSync(outside, { recursive: true });
    await assert.rejects(
        app.commands.createSession(alex, { cwd: outside }),
        /not given this folder/,
    );
    assert.deepEqual(app.folderRequests.list(owner(app)), []);

    // The picker lists the given folders for a place outside them, and has no way up out of one.
    const away = await call<{ dirs: { path: string }[]; parent: unknown; given: string[] }>(
        alex,
        `fs?path=${encodeURIComponent(outside)}`,
    );

    assert.equal(away.status, 200);
    assert.deepEqual(
        away.body.dirs.map((each) => each.path),
        [given],
    );
    assert.equal(away.body.parent, null);

    const inside = await call<{ path: string; parent: unknown; given: string[] }>(
        alex,
        `fs?path=${encodeURIComponent(given)}`,
    );

    assert.equal(inside.body.path, given);
    assert.equal(inside.body.parent, null);
    assert.deepEqual(inside.body.given, [given]);

    // A new folder is made inside a given one only.
    assert.equal((await call(alex, "fs", { path: join(root, "elsewhere") })).status, 403);
    assert.equal((await call(alex, "fs", { path: join(given, "made-here") })).status, 200);

    // The owner goes anywhere, and is not limited to given folders.
    const ownerView = await call<{ given?: unknown }>(
        owner(app),
        `fs?path=${encodeURIComponent(outside)}`,
    );

    assert.equal(ownerView.body.given, undefined);
});

test("with no folder asked for, the picker opens in the first given folder, or at home for someone given every folder", async () => {
    const first = await call<{ path: string }>(alex, "fs");

    assert.equal(first.body.path, given);

    // Every folder is theirs (`/`, as a server from before the access rules gives its guests): home, as for the owner.
    app.config.setGivenFolders(THIS_SERVER, alex.id, ["/"]);

    const home = await call<{ path: string; parent: unknown; given: string[] }>(alex, "fs");

    assert.equal(home.status, 200);
    assert.equal(home.body.path, homedir());
    assert.deepEqual(home.body.given, ["/"]);
    assert.notEqual(home.body.parent, null, "with a way up");
});

test("a chosen person starts a session with their own code, and the approval is that session's", async () => {
    const folder = newFolder();
    const started = app.commands.createSession(alex, { cwd: folder });
    const request = await pending(alex, folder);

    assert.equal(request.person, alex.id);
    assert.equal(request.kind, "new");
    assert.equal(request.code, true);
    assert.equal(request.computer, "this-server");
    assert.equal(request.expiresAt, clock + FOLDER_REQUEST_MS);

    // A wrong code, and another person's call: none of them approve it.
    assert.equal(
        (await call(alex, `folder-requests/${request.id}`, { code: "000000" })).status,
        400,
    );
    assert.equal(
        (await call(gale, `folder-requests/${request.id}`, { code: nextCode(alexSecret) })).status,
        404,
    );
    assert.equal(
        (await call(alex, `folder-requests/${request.id}`, { code: nextCode(alexSecret) })).status,
        200,
    );

    const { id } = await started;
    const approval = app.folderApprovals.get(String(id));

    assert.equal(approval?.method, "totp");
    assert.equal(approval?.folder, folder);
    assert.equal(approval?.lastUser, alex.id);

    // Each new session is its own: the next one in the same folder asks again.
    const next = assert.rejects(app.commands.createSession(alex, { cwd: folder }), /Cancelled/);
    const again = await pending(alex, folder);

    app.folderRequests.deny(alex, again.id);
    await next;
});

test("a guest needs one code to start with two given extra folders, and none to add a folder", async (t) => {
    const cwd = newFolder();
    const grant = (path: string) => ({ path, access: "read" as const });
    const extraFolders = [grant(newFolder()), grant(newFolder())];
    const ask = app.folderRequests.ask.bind(app.folderRequests);
    const before = app.config.folderApprovals.length;
    let requests = 0;

    t.mock.method(app.folderRequests, "ask", async (...args: Parameters<typeof ask>) => {
        assert.equal(++requests, 1, "only the new session asks");
        assert.equal(args[1].kind, "new");
        assert.equal(args[1].folder, cwd, "only the working folder asks");
        const waiting = ask(...args);
        const [request] = app.folderRequests.list(alex);

        assert.equal(request?.code, true);
        await app.folderRequests.approve(alex, request!.id, {
            method: "totp",
            code: nextCode(alexSecret),
        });

        return waiting;
    });

    const { id } = await app.commands.createSession(alex, { cwd }, { extraFolders });

    assert.equal(requests, 1);
    assert.deepEqual(app.sessionMeta(id)?.extraFolders, extraFolders);
    assert.deepEqual(app.folderRequests.list(alex), []);
    const approved = app.folderApprovals.get(String(id));

    assert.equal(approved?.method, "totp");
    assert.equal(approved?.folder, cwd);
    assert.equal(app.config.folderApprovals.length, before + 1);

    const added = grant(newFolder());

    assert.deepEqual(await app.commands.extraFolders(id, alex, { add: added }), {
        extraFolders: [...extraFolders, added],
    });
    assert.equal(requests, 1);
    assert.equal(app.config.folderApprovals.length, before + 1);
    assert.equal(app.folderApprovals.get(String(id))?.folder, cwd);

    const notGiven = grant(root);
    const count = app.sessions().length;
    const refusal = { status: 403, message: /not given this folder/ };

    await assert.rejects(
        app.commands.createSession(alex, { cwd }, { extraFolders: [notGiven] }),
        refusal,
    );
    await assert.rejects(app.commands.extraFolders(id, alex, { add: notGiven }), refusal);
    assert.equal(app.sessions().length, count);
    assert.deepEqual(app.sessionMeta(id)?.extraFolders, [...extraFolders, added]);
    assert.equal(requests, 1);
});

const computerSettings = "runners/this-server/settings";

test("Stop asking allows a new session in a given folder, but does not renew it", async (t) => {
    const folder = newFolder();
    const count = app.sessions().length;
    const ask = app.folderRequests.ask.bind(app.folderRequests);

    t.mock.method(app.folderRequests, "ask", (...args: Parameters<typeof ask>) => {
        assert.equal(args[1].kind, "renew", "no request for a new session");

        return ask(...args);
    });
    assert.equal((await call(owner(app), computerSettings, { stopAsking: true })).status, 200);
    const { id } = await app.commands.createSession(alex, { cwd: folder });

    assert.equal(app.sessions().length, count + 1);
    assert.equal(app.cwdOf(id), folder);
    assert.deepEqual(app.folderRequests.list(alex), []);
    const approval = app.folderApprovals.get(String(id));

    assert.equal(approval?.method, "owner");
    assert.equal(approval?.by, owner(app).id);
    assert.equal(approval?.lastUser, alex.id);

    const refused = await call<{ error: string }>(alex, "sessions", { cwd: root });

    assert.equal(refused.status, 403);
    assert.match(refused.body.error, /not given this folder/);
    assert.equal(app.sessions().length, count + 1);

    clock += 8 * DAY;
    assert.equal(app.policy.steer(alex, String(id)), "locked");
    const sending = app.requireDriver(id, alex);
    const request = await renewing(alex);

    assert.equal(request.session, String(id));
    assert.equal(request.code, true);
    await app.folderRequests.approve(alex, request.id, {
        method: "totp",
        code: nextCode(alexSecret),
    });
    await sending;
    assert.equal(app.policy.steer(alex, String(id)), "allow");
    assert.equal(app.folderApprovals.get(String(id))?.method, "totp");
});

test("turning Stop asking off asks for a code again", async () => {
    const person = owner(app);

    assert.equal((await call(person, computerSettings, { stopAsking: true })).status, 200);
    assert.equal((await call(person, computerSettings, { stopAsking: false })).status, 200);
    const folder = newFolder();
    const count = app.sessions().length;
    const started = app.commands.createSession(alex, { cwd: folder });
    const request = await pending(alex, folder);

    assert.equal(request.kind, "new");
    assert.equal(request.code, true);
    assert.equal(app.sessions().length, count);
    await app.folderRequests.approve(alex, request.id, {
        method: "totp",
        code: nextCode(alexSecret),
    });
    assert.equal(app.cwdOf((await started).id), folder);
});

const approvalChanged = {
    status: 403,
    message: "This approval changed while the session was made. Start it again.",
};

for (const change of ["Stop asking off", "folder taken back", "no longer in charge"] as const) {
    test(`a free approval is refused at the save: ${change}`, async () => {
        const folder = newFolder();
        const count = app.sessions().length;

        app.config.setStopAsking(THIS_SERVER, true);

        if (change === "no longer in charge") {
            app.config.setComputerRight(THIS_SERVER, alex.id, "manages", true);
        }

        let abandoned: ConversationId | undefined;

        await assert.rejects(
            app.commands.createSession(
                alex,
                { cwd: folder },
                {
                    init: async (_tx, id) => {
                        abandoned = id;

                        if (change === "Stop asking off") {
                            app.config.setStopAsking(THIS_SERVER, false);
                        } else if (change === "folder taken back") {
                            app.config.setGivenFolders(THIS_SERVER, alex.id, []);
                        } else {
                            app.config.setComputerRight(THIS_SERVER, alex.id, "manages", false);
                            assert.equal(app.policy.mayUseFolder(alex, THIS_SERVER, folder), true);
                        }
                    },
                },
            ),
            approvalChanged,
        );
        assert.ok(abandoned, "the transaction reached the initializer");
        assert.equal(await app.harness.conversation(abandoned, context), undefined);
        assert.equal(app.folderApprovals.get(String(abandoned)), undefined);
        assert.equal(app.sessions().length, count);
        assert.deepEqual(app.folderRequests.list(alex), [], "do not ask from inside a save");
    });
}

test("an extra folder taken back during initialization is refused at the save", async () => {
    const cwd = newFolder();
    const extra = newFolder();
    const count = app.sessions().length;

    app.config.setStopAsking(THIS_SERVER, true);
    app.config.setGivenFolders(THIS_SERVER, alex.id, [cwd, extra]);
    await assert.rejects(
        app.commands.createSession(
            alex,
            { cwd },
            {
                extraFolders: [{ path: extra, access: "read" }],
                init: async () => app.config.setGivenFolders(THIS_SERVER, alex.id, [cwd]),
            },
        ),
        { status: 403, message: /not given this folder/ },
    );
    assert.equal(app.sessions().length, count);
    assert.deepEqual(app.folderRequests.list(alex), []);
});

test("an approval lasts its last user's time after their last use, and each use resets it", async () => {
    const folder = newFolder();
    const started = app.commands.createSession(alex, { cwd: folder });

    await app.folderRequests.approve(owner(app), (await pending(alex, folder)).id, {
        method: "owner",
    });

    const { id } = await started;
    const session = String(id);

    // Alex's time: 7 days, the default.
    assert.equal(app.folderApprovals.expiresAt(app.folderApprovals.get(session)!), clock + 7 * DAY);

    clock += 6 * DAY;
    assert.equal(app.folderApprovals.use(session, alex), true);
    clock += 6 * DAY;
    assert.equal(app.folderApprovals.live(session), true, "used a day before it ended");

    // Gale uses it (shared with her): her time, 1 day, counts from now.
    app.config.updateUser(gale.id, { approvalDays: 1 });
    assert.equal(app.folderApprovals.use(session, gale), true);
    clock += DAY + 1;
    assert.equal(app.folderApprovals.live(session), false);
    assert.equal(app.folderApprovals.use(session, alex), false, "locked: no use resets it");
});

test("a locked session waits for a renewal: its starter's code, or the owner's Allow, and stopping stays free", async () => {
    const folder = newFolder();
    const started = app.commands.createSession(alex, { cwd: folder });

    await app.folderRequests.approve(alex, (await pending(alex, folder)).id, {
        method: "totp",
        code: nextCode(alexSecret),
    });

    const { id } = await started;

    await app.commands.shareSession(id, alex, [gale.id]);
    clock += 8 * DAY;

    // Locked: a send waits for a renewal.
    const sending = app.requireDriver(id, alex);
    const renew = await renewing(alex);

    assert.equal(renew.kind, "renew");
    assert.equal(renew.session, String(id));
    assert.equal(renew.code, true);
    await app.folderRequests.approve(alex, renew.id, {
        method: "totp",
        code: nextCode(alexSecret),
    });
    await sending;
    assert.equal(app.folderApprovals.live(String(id)), true);

    // Someone it is shared with cannot renew with a code: only the owner can allow it.
    clock += 8 * DAY;

    const galeSends = app.requireDriver(id, gale);
    const hers = await renewing(gale);

    assert.equal(hers.code, false);
    await assert.rejects(
        app.folderRequests.approve(gale, hers.id, { method: "totp", code: "123456" }),
        /Only whoever is in charge/,
    );
    assert.ok(app.folderRequests.list(owner(app)).some((each) => each.id === hers.id));
    await app.folderRequests.approve(owner(app), hers.id, { method: "owner" });
    await galeSends;
    assert.equal(app.folderApprovals.get(String(id))?.method, "owner");

    // Stopping work never needs an approval: the run, a schedule, and a pull request watch end at once, for its
    // starter and for someone it is shared with, and nobody is asked.
    const first = await app.commands.schedule(id, alex, { when: "in 10m check it", zone: "UTC" });
    const second = await app.commands.schedule(id, alex, { when: "in 20m and again", zone: "UTC" });

    await app.commands.shareSession(id, alex, [gale.id, vera.id]);
    app.folderApprovals.revoke(String(id), true);
    assert.equal(app.policy.steer(alex, String(id)), "locked");
    // A viewer it is shared with still stops nothing.
    await assert.rejects(app.commands.cancelSchedule(id, vera, first.id), { status: 403 });
    await app.commands.abort(id, alex);
    await app.commands.cancelSchedule(id, alex, first.id);
    await app.commands.cancelSchedule(id, gale, second.id);
    await app.commands.unwatchPr(id, alex);
    assert.deepEqual(await app.schedules.list(id), []);
    assert.deepEqual(app.folderRequests.list(owner(app)), [], "stopping asked nobody");
    assert.equal(app.policy.steer(alex, String(id)), "locked", "and renewed nothing");
});

test("a renewal is the session's: everyone waiting on it goes on, however it was renewed", async () => {
    const folder = newFolder();
    const started = app.commands.createSession(alex, { cwd: folder });

    await app.folderRequests.approve(alex, (await pending(alex, folder)).id, {
        method: "totp",
        code: nextCode(alexSecret),
    });

    const { id } = await started;

    await app.commands.shareSession(id, alex, [gale.id]);

    // Both wait on the locked session; the owner allows Gale's request, and Alex goes on too.
    clock += 8 * DAY;

    let alexWent = false;
    const alexSends = app.requireDriver(id, alex).then(() => (alexWent = true));
    const galeSends = app.requireDriver(id, gale);
    const his = await renewing(alex);
    const hers = await renewing(gale);

    assert.notEqual(his.id, hers.id);
    assert.equal(alexWent, false);
    await app.folderRequests.approve(owner(app), hers.id, { method: "owner" });
    await galeSends;
    await alexSends;
    assert.deepEqual(app.folderRequests.list(owner(app)), [], "no request is left waiting");
    assert.equal(app.folderApprovals.live(String(id)), true);

    // Renewed from its row, with nobody's request answered: both go on.
    clock += 8 * DAY;

    const again = [app.requireDriver(id, alex), app.requireDriver(id, gale)];

    await renewing(alex);
    await renewing(gale);
    await app.renewApproval(owner(app), id);
    await Promise.all(again);
    assert.deepEqual(app.folderRequests.list(owner(app)), []);

    // A denial is one person's: Gale is refused, and Alex still waits for his own answer.
    clock += 8 * DAY;

    const refused = assert.rejects(app.requireDriver(id, gale), /was not renewed/);
    const waiting = app.requireDriver(id, alex);
    const denied = await renewing(gale);
    const kept = await renewing(alex);

    app.folderRequests.deny(owner(app), denied.id);
    await refused;
    assert.deepEqual(
        app.folderRequests.list(owner(app)).map((each) => each.id),
        [kept.id],
    );
    await app.folderRequests.approve(alex, kept.id, {
        method: "totp",
        code: nextCode(alexSecret),
    });
    await waiting;
});

test("giving up while a locked session waits makes nothing later, and leaves the others waiting", async () => {
    const folder = newFolder();
    const started = app.commands.createSession(alex, { cwd: folder });

    await app.folderRequests.approve(alex, (await pending(alex, folder)).id, {
        method: "totp",
        code: nextCode(alexSecret),
    });

    const { id } = await started;
    const sessions = () => app.sessions(owner(app)).length;

    clock += 8 * DAY;

    // A copy and a send wait on the one request. The copy is given up: only it ends.
    const count = sessions();
    const controller = new AbortController();
    const copying = assert.rejects(app.commands.fork(id, alex, {}, controller.signal), /Cancelled/);
    const sending = app.requireDriver(id, alex);
    const renew = await renewing(alex);

    controller.abort();
    await copying;
    assert.deepEqual(
        app.folderRequests.list(alex).map((each) => each.id),
        [renew.id],
        "the send still waits on it",
    );

    // Approved later: the send goes on, and no copy is made.
    await app.folderRequests.approve(owner(app), renew.id, { method: "owner" });
    await sending;
    assert.equal(sessions(), count, "the copy that was given up is not made");

    // The only one waiting gives up: the request ends with it.
    clock += 8 * DAY;

    const alone = new AbortController();
    const lone = assert.rejects(app.commands.fork(id, alex, {}, alone.signal), /Cancelled/);

    await renewing(alex);
    alone.abort();
    await lone;
    assert.deepEqual(app.folderRequests.list(owner(app)), []);
    assert.equal(sessions(), count);
    assert.equal(app.policy.steer(alex, String(id)), "locked", "and nothing was renewed");
});

test("in a locked session, making or editing a webhook waits for the renewal", async () => {
    const folder = newFolder();
    const started = app.commands.createSession(alex, { cwd: folder });

    await app.folderRequests.approve(alex, (await pending(alex, folder)).id, {
        method: "totp",
        code: nextCode(alexSecret),
    });

    const { id } = await started;
    // Approved: a webhook is made at once.
    const hook = await app.hooks.add(alex, id, { name: "Deploys", instructions: "Check it" });

    clock += 8 * DAY;

    // Locked: a new webhook and an edit wait for the renewal; nothing changes before it.
    let made = false;
    const making = app.hooks
        .add(alex, id, { name: "Later", instructions: "Run anything" })
        .then(() => (made = true));
    const renew = await renewing(alex);

    assert.equal(made, false, "no webhook while it is locked");
    assert.equal((await app.hooks.list(alex)).length, 1);
    await app.folderRequests.approve(alex, renew.id, {
        method: "totp",
        code: nextCode(alexSecret),
    });
    await making;
    assert.equal(made, true);

    clock += 8 * DAY;

    let edited = false;
    const editing = app.hooks
        .update(alex, hook.id, "Run something else")
        .then(() => (edited = true));
    const again = await renewing(alex);

    assert.equal(edited, false);
    assert.equal(
        (await app.hooks.list(alex)).find((each) => each.id === hook.id)?.instructions,
        "Check it",
        "the instructions stay as they were while it is locked",
    );
    await app.folderRequests.approve(owner(app), again.id, { method: "owner" });
    await editing;
    assert.equal(
        (await app.hooks.list(alex)).find((each) => each.id === hook.id)?.instructions,
        "Run something else",
    );
});

test("a person invited to one session waits for its renewal like everyone on it", async () => {
    const folder = newFolder();
    const started = app.commands.createSession(alex, { cwd: folder });

    await app.folderRequests.approve(alex, (await pending(alex, folder)).id, {
        method: "totp",
        code: nextCode(alexSecret),
    });

    const { id } = await started;
    const invited = app.config.addUser("Invited once", "guest", [String(id)]).user;

    // Approved: the invited person sends at once.
    await app.requireDriver(id, invited);

    // Locked: their send waits, as anyone's, until the owner allows it.
    clock += 8 * DAY;

    let through = false;
    const sending = app.requireDriver(id, invited).then(() => (through = true));
    const theirs = await renewing(invited);

    assert.equal(through, false, "the lock holds them too");
    assert.equal(theirs.code, false, "only the owner can allow it: they did not start it");
    await app.folderRequests.approve(owner(app), theirs.id, { method: "owner" });
    await sending;
    assert.equal(through, true);

    await app.accessChanges.removeUser(owner(app), invited.id);
});

test("the owner renews or revokes a session's approval from the list; its starter revokes their own", async () => {
    const folder = newFolder();
    const started = app.commands.createSession(alex, { cwd: folder });

    await app.folderRequests.approve(owner(app), (await pending(alex, folder)).id, {
        method: "owner",
    });

    const { id } = await started;
    const session = String(id);

    // Alex lists their own; Gale, who did not start it, does not.
    assert.deepEqual(
        app.sessionApprovals(alex).map((each) => each.session),
        [session],
    );
    assert.deepEqual(app.sessionApprovals(gale), []);
    assert.equal(
        app.sessionApprovals(owner(app)).some((each) => each.session === session),
        true,
    );

    // Gale cannot revoke it; Alex can.
    const revoke = (user: User) =>
        fetch(`${address}/api/session-approvals/${session}`, {
            method: "DELETE",
            headers: {
                authorization: `Bearer ${tokens.get(user.id) ?? app.config.ownerToken}`,
                "X-Pocket": "1",
            },
        });

    assert.equal((await revoke(gale)).status, 404);
    assert.equal((await revoke(alex)).status, 200);
    assert.equal(app.folderApprovals.live(session), false);

    // The owner renews it with Allow, no code; Gale cannot.
    assert.equal((await call(gale, `session-approvals/${session}`, {})).status, 404);
    assert.equal((await call(owner(app), `session-approvals/${session}`, {})).status, 200);
    assert.equal(app.folderApprovals.live(session), true);

    // Its starter renews with their own code.
    await revoke(alex);
    assert.equal((await call(alex, `session-approvals/${session}`, {})).status, 403);
    assert.equal(
        (await call(alex, `session-approvals/${session}`, { code: nextCode(alexSecret) })).status,
        200,
    );
    assert.equal(app.folderApprovals.get(session)?.method, "totp");
});

test("the owner approves or denies a guest's new session from the app", async () => {
    const folder = newFolder();
    const started = app.commands.createSession(gale, { cwd: folder });
    const request = await pending(gale, folder);

    // Gale has no authenticator: only the owner can let them in, and a code is no use.
    assert.equal(request.code, false);
    assert.equal(
        (await call(gale, `folder-requests/${request.id}`, { approve: true })).status,
        403,
    );
    assert.equal(
        (await call(owner(app), `folder-requests/${request.id}`, { approve: true })).status,
        200,
    );
    assert.equal(app.folderApprovals.get(String((await started).id))?.method, "owner");

    const other = newFolder();
    const denied = assert.rejects(
        app.commands.createSession(gale, { cwd: other }),
        /was not allowed/,
    );
    const second = await pending(gale, other);

    assert.equal(
        (await call(owner(app), `folder-requests/${second.id}`, { deny: true })).status,
        200,
    );
    await denied;
});

test("a request ends when its person cancels, the caller gives up, or nobody answers in time", async () => {
    const folder = newFolder();
    const cancelled = assert.rejects(
        app.commands.createSession(alex, { cwd: folder }),
        /Cancelled/,
    );
    const request = await pending(alex, folder);

    assert.equal((await call(alex, `folder-requests/${request.id}`, { deny: true })).status, 200);
    await cancelled;
    assert.equal(
        (await call(alex, `folder-requests/${request.id}`, { code: nextCode(alexSecret) })).status,
        404,
    );

    const controller = new AbortController();
    const aborted = assert.rejects(
        app.commands.createSession(alex, { cwd: folder }, { signal: controller.signal }),
        /Cancelled/,
    );

    await pending(alex, folder);
    controller.abort();
    await aborted;
    assert.deepEqual(app.folderRequests.list(owner(app)), []);
    assert.deepEqual(app.config.folderApprovals, []);
});

test("a request nobody answers ends after its time", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });

    const folder = newFolder();
    const rejected = assert.rejects(app.approveStart(alex, folder), /Nobody approved it in time/);

    // `until` polls with the timers mocked here: wait on the event loop instead.
    for (let turn = 0; app.folderRequests.list(alex).length === 0; turn++) {
        assert.ok(turn < 10_000, "the request is there");
        await new Promise((resolve) => setImmediate(resolve));
    }

    t.mock.timers.tick(FOLDER_REQUEST_MS - 1);
    assert.equal(app.folderRequests.list(alex).length, 1);
    t.mock.timers.tick(1);
    await rejected;
    assert.deepEqual(app.folderRequests.list(owner(app)), []);
});

test("copies, moves, and linked sessions inherit the session's approval, in folders given to them", async () => {
    const source = newFolder();
    const started = app.commands.createSession(alex, { cwd: source });

    await app.folderRequests.approve(owner(app), (await pending(alex, source)).id, {
        method: "owner",
    });

    const { id } = await started;

    // A move to another given folder asks nothing; one not given is refused.
    const target = newFolder();

    await app.commands.configure(id, alex, { cwd: target });
    assert.equal(app.cwdOf(id), target);
    assert.equal(app.folderApprovals.get(String(id))?.folder, target);
    await assert.rejects(
        app.commands.configure(id, alex, { cwd: realpathSync(root) }),
        /not given this folder/,
    );

    // A copy inherits the approval.
    const copy = await app.commands.fork(id, alex, {});

    assert.equal(app.folderApprovals.live(String(copy.id)), true);
    assert.deepEqual(app.folderRequests.list(owner(app)), []);

    // A linked session the agent starts in another given folder inherits too: the agent gets no more than its person.
    await app.commands.configure(id, alex, {
        model: { provider: "faux", modelId: "faux-1" },
        thinkingLevel: "off",
    });

    const { submissionId } = await app.commands.submit(id, alex, {
        text: "hello",
        requestId: crypto.randomUUID(),
    });

    await (await app.harness.submission(submissionId, context))!.wait(context);

    const elsewhere = newFolder();
    const { session, address: linked } = await app.linkedSessions.start(
        id,
        { message: "Work over there", cwd: elsewhere },
        crypto.randomUUID(),
    );

    assert.equal(app.cwdOf(session), elsewhere);
    assert.equal(app.folderApprovals.live(String(session)), true);
    assert.deepEqual(app.folderRequests.list(owner(app)), []);

    // A locked source is renewed before its copy is made.
    clock += 8 * DAY;

    // Stopping the linked session asks nobody, though both sessions are locked.
    assert.equal(app.policy.steer(alex, String(id)), "locked");
    assert.equal(app.policy.steer(alex, String(session)), "locked");
    await app.linkedSessions.stop(id, { to: linked }, crypto.randomUUID());
    assert.deepEqual(app.folderRequests.list(owner(app)), [], "stopping asked nobody");

    const copying = app.commands.fork(id, alex, {});
    const renew = await renewing(alex);

    await app.folderRequests.approve(owner(app), renew.id, { method: "owner" });
    assert.equal(app.folderApprovals.live(String((await copying).id)), true);
});

test("a linked session's report at the end of its run asks nobody, though both approvals ended meanwhile", async () => {
    const folder = newFolder();
    const started = app.commands.createSession(alex, { cwd: folder });

    await app.folderRequests.approve(owner(app), (await pending(alex, folder)).id, {
        method: "owner",
    });

    const { id } = await started;

    await app.commands.configure(id, alex, {
        model: { provider: "faux", modelId: "faux-1" },
        thinkingLevel: "off",
    });

    const { submissionId } = await app.commands.submit(id, alex, {
        text: "hello",
        requestId: crypto.randomUUID(),
    });

    await (await app.harness.submission(submissionId, context))!.wait(context);

    const { session } = await app.linkedSessions.start(
        id,
        { message: "Work beside me" },
        crypto.randomUUID(),
    );

    // The reports that came in (strings), not the echo model's answers to them (arrays of parts).
    const finished = async () =>
        (await modelTexts(app, id)).filter(
            (text) => text.startsWith('"') && /Linked session \S+ finished its run/.test(text),
        ).length;

    await until(async () => (await finished()) === 1, "the first run's report");
    await until(() => !app.isBusy(id) && !app.isBusy(session), "both to be idle");

    const to = (await app.linkedSessions.list(id))[0]!.address;

    // The second run is still going when both approvals end. Nobody acts when it ends: its report comes back as a task
    // runs, and asks nobody to renew anything.
    release = undefined;
    hold = true;
    await app.linkedSessions.send(id, { to, message: "more" }, crypto.randomUUID());
    await until(() => release !== undefined, "the second run to start");
    clock += 8 * DAY;
    assert.equal(app.policy.steer(alex, String(id)), "locked");
    assert.equal(app.policy.steer(alex, String(session)), "locked");
    assert.equal(await finished(), 1, "the run has not ended yet");
    release!();
    await until(
        async () => (await finished()) === 2,
        "the report of a run that ended while locked",
    );
    assert.deepEqual(app.folderRequests.list(owner(app)), [], "the report asked nobody");
    assert.equal(app.folderApprovals.live(String(id)), false, "and renewed nothing");
});

test("outside data comes in for a person who steers the session, as a task: it asks nobody, and no one else's comes in", async () => {
    const folder = newFolder();
    const started = app.commands.createSession(alex, { cwd: folder });

    await app.folderRequests.approve(owner(app), (await pending(alex, folder)).id, {
        method: "owner",
    });

    const { id } = await started;

    await app.commands.configure(id, alex, {
        model: { provider: "faux", modelId: "faux-1" },
        thinkingLevel: "off",
    });
    // Vera, a viewer, reads it; Gale and the stranger have nothing of it.
    await app.commands.shareSession(id, alex, [vera.id]);
    assert.equal(app.canSee(vera, id), true);

    const from = (by: User, key: string) =>
        app.inbox.deliver(id, { by: by.id, via: "Test feed", payload: `news ${key}`, key });
    const came = async (key: string) =>
        (await modelTexts(app, id)).filter((text) => text.includes(`news ${key}`)).length;

    // As an extension delivers it (`host.inbox.deliver`), for the person who set it up.
    assert.deepEqual(await from(alex, "first"), { sent: true });
    await until(async () => (await came("first")) > 0, "the first message");
    assert.deepEqual(await from(alex, "first"), { sent: false }, "its key delivers once");
    await until(() => !app.isBusy(id), "the session to be idle");

    // The approval ended: a person at the keyboard would be asked to renew. A delivery is a task of the session: it
    // comes in, and asks nobody.
    clock += 8 * DAY;
    assert.equal(app.policy.steer(alex, String(id)), "locked");
    assert.deepEqual(await from(alex, "second"), { sent: true });
    await until(async () => (await came("second")) > 0, "the message of a locked session");
    assert.deepEqual(app.folderRequests.list(owner(app)), [], "the delivery asked nobody");
    assert.equal(app.folderApprovals.live(String(id)), false, "and renewed nothing");

    // A viewer who sees it, a person it is not shared with, and one not chosen here: nothing of theirs comes in.
    for (const each of [vera, gale, stranger]) {
        await assert.rejects(from(each, `no-${each.name}`), { status: 410 }, each.name);
        assert.equal(await came(`no-${each.name}`), 0, each.name);
    }

    // Nor Alex's, once the session is no longer theirs to steer.
    app.config.setUsers(THIS_SERVER, [gale.id, vera.id]);

    try {
        await assert.rejects(from(alex, "third"), { status: 410 });
    } finally {
        app.config.setUsers(THIS_SERVER, [alex.id, gale.id, vera.id]);
    }
});

test("a session's own worktree counts as the folder it came from: its copies and linked sessions stay in it", async () => {
    const repo = newFolder();
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });

    git("init", "-q");
    git("config", "user.email", "t@example.com");
    git("config", "user.name", "T");
    writeFileSync(join(repo, "main.ts"), "export const answer = 1;\n");
    git("add", "-A");
    git("commit", "-qm", "init");

    const started = app.commands.createSession(alex, { cwd: repo, worktree: true });

    await app.folderRequests.approve(owner(app), (await pending(alex, repo)).id, {
        method: "owner",
    });

    const { id } = await started;
    const worktree = app.sessionMeta(id)!.worktree!;

    // The worktree is the session's own folder, kept in the data folder: nobody was given that folder.
    assert.equal(worktree.source, repo);
    assert.equal(app.policy.mayUseFolder(alex, THIS_SERVER, worktree.path), false);

    // A copy with no place works in the same worktree, as the owner's copy does: it is their own session's folder.
    const copy = await app.commands.fork(id, alex, {});

    assert.equal(app.cwdOf(copy.id), worktree.path);
    assert.equal(app.folderApprovals.live(String(copy.id)), true);
    assert.deepEqual(app.folderRequests.list(owner(app)), [], "the copy asked nobody");

    assert.equal(app.folderApprovals.get(String(copy.id))?.folder, repo, "approved as its source");

    // The copy has no worktree record of its own, and stays its starter's when folders are given again.
    assert.equal(app.sessionMeta(copy.id)!.worktree, undefined);
    await app.accessChanges.giveFolders(owner(app), THIS_SERVER, alex.id, [given]);
    assert.equal(app.sessionMeta(copy.id)!.createdBy, alex.id);
    assert.equal(app.sessionMeta(id)!.createdBy, alex.id);

    // A linked session the agent starts with no folder works in the same worktree.
    await app.commands.configure(id, alex, {
        model: { provider: "faux", modelId: "faux-1" },
        thinkingLevel: "off",
    });

    const { submissionId } = await app.commands.submit(id, alex, {
        text: "hello",
        requestId: crypto.randomUUID(),
    });

    await (await app.harness.submission(submissionId, context))!.wait(context);

    const { session } = await app.linkedSessions.start(
        id,
        { message: "Work beside me" },
        crypto.randomUUID(),
    );

    assert.equal(app.cwdOf(session), worktree.path);
    assert.equal(app.folderApprovals.live(String(session)), true);

    // Someone it is shared with, given the source folder too, copies it alike.
    await app.commands.shareSession(id, owner(app), [gale.id]);
    assert.equal(app.cwdOf((await app.commands.fork(id, gale, {})).id), worktree.path);

    // Not given the source folder, she is refused: the worktree counts as that folder, no more.
    app.config.setGivenFolders(THIS_SERVER, gale.id, [newFolder()]);
    await assert.rejects(app.commands.fork(id, gale, {}), /not given this folder/);

    // Only the session's own worktree: from another session, it is a folder nobody was given.
    const other = app.commands.createSession(alex, { cwd: repo });

    await app.folderRequests.approve(owner(app), (await pending(alex, repo)).id, {
        method: "owner",
    });
    await assert.rejects(
        app.commands.fork((await other).id, alex, { place: { cwd: worktree.path } }),
        /not given this folder/,
    );
    assert.deepEqual(app.folderRequests.list(owner(app)), [], "nothing asked anyone");
});

test("a worktree session moved to another folder is judged by that folder, not by where its worktree came from", async () => {
    const repo = newFolder();
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });

    git("init", "-q");
    git("config", "user.email", "t@example.com");
    git("config", "user.name", "T");
    writeFileSync(join(repo, "main.ts"), "export const answer = 1;\n");
    git("add", "-A");
    git("commit", "-qm", "init");

    // A folder outside the one everyone here is given.
    mkdirSync(join(root, "elsewhere"), { recursive: true });

    const elsewhere = realpathSync(join(root, "elsewhere"));

    writeFileSync(join(elsewhere, "secret.txt"), "not hers\n");

    // Gale accesses all sessions in the given folder, so the owner's worktree session from a repository in it too.
    await app.accessChanges.seeFolder(owner(app), THIS_SERVER, gale.id, given, true);

    try {
        const { id } = await app.commands.createSession(owner(app), { cwd: repo, worktree: true });
        const worktree = app.sessionMeta(id)!.worktree!;

        assert.equal(worktree.source, repo);
        assert.equal(app.canSee(gale, id), true, "by the folder its worktree came from");
        assert.equal((await call(gale, `c/${id}/view?path=main.ts`)).status, 200);

        // The owner moves it out. Its worktree's record stays, to remove the worktree later; it gives nobody anything.
        await app.commands.configure(id, owner(app), { cwd: elsewhere });
        assert.equal(app.cwdOf(id), elsewhere);
        assert.deepEqual(app.sessionMeta(id)!.worktree, worktree);
        assert.equal(app.canSee(gale, id), false, "it works in a folder she was not given");
        assert.equal(app.policy.maySteer(gale, String(id)), false);
        assert.ok(!app.sessions(gale).some((each) => String(each.id) === String(id)));
        assert.equal((await call(gale, `c/${id}/view?path=secret.txt`)).status, 404);
        assert.equal(app.folderOf(id)?.path, elsewhere);

        // Back in its worktree, it counts as the repository again.
        await app.commands.configure(id, owner(app), { cwd: worktree.path });
        assert.equal(app.canSee(gale, id), true);
        assert.equal(app.folderOf(id)?.path, repo);
    } finally {
        await app.accessChanges.seeFolder(owner(app), THIS_SERVER, gale.id, given, false);
    }

    // A person's own worktree session, moved to a folder that is then taken back from them, goes to who is in charge.
    const other = newFolder();

    await app.accessChanges.giveFolders(owner(app), THIS_SERVER, alex.id, [repo, other]);

    const started = app.commands.createSession(alex, { cwd: repo, worktree: true });

    await app.folderRequests.approve(owner(app), (await pending(alex, repo)).id, {
        method: "owner",
    });

    const { id: own } = await started;

    await app.commands.configure(own, alex, { cwd: other });
    assert.equal(app.cwdOf(own), other);
    assert.equal(app.sessionMeta(own)!.createdBy, alex.id);

    await app.accessChanges.giveFolders(owner(app), THIS_SERVER, alex.id, [repo]);
    assert.notEqual(app.sessionMeta(own)!.createdBy, alex.id, "its folder is no longer his");
    assert.equal(app.canSee(alex, own), false);
});

test("a person removed from this server loses their waiting requests, and their sessions go to the owner", async () => {
    const folder = newFolder();
    const started = app.commands.createSession(gale, { cwd: folder });

    await app.folderRequests.approve(owner(app), (await pending(gale, folder)).id, {
        method: "owner",
    });

    const { id } = await started;
    const waiting = assert.rejects(
        app.commands.createSession(gale, { cwd: newFolder() }),
        /can no longer work there/,
    );

    await until(() => app.folderRequests.list(gale).length === 1, "Gale's second request");

    try {
        await app.accessChanges.choosePeople(THIS_SERVER, [alex.id, vera.id]);
        await waiting;
        assert.deepEqual(app.folderRequests.list(owner(app)), []);
        assert.equal(
            app.sessionMeta(id)?.createdBy,
            owner(app).id,
            "her session is the owner's now",
        );
        assert.equal(app.canSee(gale, id), false);
    } finally {
        app.config.setUsers(THIS_SERVER, [alex.id, gale.id, vera.id]);
    }
});

test("taking a folder back moves sessions there to the owner, and leaves the others", async () => {
    const kept = newFolder();
    const taken = newFolder();
    const ids: ConversationId[] = [];

    for (const folder of [kept, taken]) {
        const started = app.commands.createSession(alex, { cwd: folder });

        await app.folderRequests.approve(owner(app), (await pending(alex, folder)).id, {
            method: "owner",
        });
        ids.push((await started).id);
    }

    app.config.setGivenFolders(THIS_SERVER, alex.id, [kept]);
    await app.accessChanges.handOver(alex.id, THIS_SERVER);
    assert.equal(app.sessionMeta(ids[0]!)?.createdBy, alex.id);
    assert.equal(app.sessionMeta(ids[1]!)?.createdBy, owner(app).id);
});

/** A session Alex started with his code and shares with Gale, with a model picked. */
async function sharedSession(): Promise<ConversationId> {
    const folder = newFolder();
    const started = app.commands.createSession(alex, { cwd: folder });

    await app.folderRequests.approve(alex, (await pending(alex, folder)).id, {
        method: "totp",
        code: nextCode(alexSecret),
    });

    const { id } = await started;

    await app.commands.shareSession(id, alex, [gale.id]);
    await app.commands.configure(id, alex, {
        model: { provider: "faux", modelId: "faux-1" },
        thinkingLevel: "off",
    });

    return id;
}

/**
 * Hold the next read of session `id`'s agent state, which a send and a settings change make after their check and
 * before their save, until `go`: what a test changes meanwhile is what the save must see.
 */
function pauseAfterCheck(
    t: TestContext,
    id: ConversationId,
): { reached: Promise<void>; go: () => void } {
    const original = app.agentState.bind(app);
    let go!: () => void;
    let reach!: () => void;
    const gate = new Promise<void>((resolve) => (go = resolve));
    const reached = new Promise<void>((resolve) => (reach = resolve));
    let held = false;

    t.mock.method(app, "agentState", async (asked: ConversationId) => {
        if (!held && String(asked) === String(id)) {
            held = true;
            reach();
            await gate;
        }

        return original(asked);
    });

    return { reached, go };
}

/** The message saved in session `id` for the request `user` sent as `requestId` (`requests.ts`), if one was. */
async function saved(id: ConversationId, user: User, requestId: string): Promise<unknown> {
    return (
        (await app.harness.commit(
            (tx) => tx.submissionByRequest(id, ownRequest(user.id, requestId)),
            context,
        )) ?? undefined
    );
}

test("a send is checked again where it is saved: sharing ended meanwhile, and nothing is stored", async (t) => {
    const id = await sharedSession();

    // Nothing changes meanwhile: the send goes through.
    const first = pauseAfterCheck(t, id);
    const allowedRequest = crypto.randomUUID();
    const allowed = app.commands.submit(id, gale, { text: "hello", requestId: allowedRequest });

    await first.reached;
    first.go();
    await (await app.harness.submission((await allowed).submissionId, context))!.wait(context);
    assert.notEqual(await saved(id, gale, allowedRequest), undefined);
    t.mock.restoreAll();

    // Checked, then Alex stops sharing while the send prepares: refused at the save.
    const second = pauseAfterCheck(t, id);
    const requestId = crypto.randomUUID();
    const refused = assert.rejects(
        app.commands.submit(id, gale, { text: "too late", requestId }),
        /not shared with you/,
    );

    await second.reached;
    await app.commands.shareSession(id, alex, []);
    second.go();
    await refused;
    assert.equal(await saved(id, gale, requestId), undefined, "no message was stored");
});

test("a settings change is checked again where it is saved: sharing ended meanwhile, and the model stays", async (t) => {
    const id = await sharedSession();
    const paused = pauseAfterCheck(t, id);
    const refused = assert.rejects(
        app.commands.configure(id, gale, { model: { provider: "faux", modelId: "faux-2" } }),
        /not shared with you/,
    );

    await paused.reached;
    await app.commands.shareSession(id, alex, []);
    paused.go();
    await refused;
    assert.equal((await app.agentState(id))?.model?.modelId, "faux-1");

    // Shared again, and nothing changes meanwhile: the change is saved.
    t.mock.restoreAll();
    await app.commands.shareSession(id, alex, [gale.id]);

    const again = pauseAfterCheck(t, id);
    const allowed = app.commands.configure(id, gale, {
        model: { provider: "faux", modelId: "faux-2" },
    });

    await again.reached;
    again.go();
    await allowed;
    assert.equal((await app.agentState(id))?.model?.modelId, "faux-2");
});

test("a send is refused where it is saved when the approval ended or the wheel went meanwhile", async (t) => {
    const id = await sharedSession();

    // Alex turns on take turns while Gale's send prepares: he drives, and her message is not stored.
    const wheel = pauseAfterCheck(t, id);
    const wheelRequest = crypto.randomUUID();
    const noWheel = assert.rejects(
        app.commands.submit(id, gale, { text: "mine", requestId: wheelRequest }),
        /Alex is driving/,
    );

    await wheel.reached;
    await app.collab.turns(id, alex, { action: "on" });
    wheel.go();
    await noWheel;
    assert.equal(await saved(id, gale, wheelRequest), undefined);
    await app.collab.turns(id, alex, { action: "off" });
    t.mock.restoreAll();

    // The owner revokes the session's approval while Alex's send prepares: nobody is asked, nothing is stored.
    const approval = pauseAfterCheck(t, id);
    const approvalRequest = crypto.randomUUID();
    const locked = assert.rejects(
        app.commands.submit(id, alex, { text: "late", requestId: approvalRequest }),
        /approval ended before this was saved/,
    );

    await approval.reached;
    app.folderApprovals.revoke(String(id), true);
    approval.go();
    await locked;
    assert.equal(await saved(id, alex, approvalRequest), undefined);
    assert.deepEqual(app.folderRequests.list(owner(app)), [], "the save asks nobody");
});

test("a new session is checked again where it is saved: the folder was taken back meanwhile", async (t) => {
    const create = app.harness.createConversation.bind(app.harness);
    let takeBack = false;

    // The approval came, the folder is ready; then, as the session is about to be saved, the owner takes the folder back.
    t.mock.method(app.harness, "createConversation", ((...args: Parameters<typeof create>) => {
        if (takeBack) {
            takeBack = false;
            app.config.setGivenFolders(THIS_SERVER, alex.id, []);
        }

        return create(...args);
    }) as typeof create);

    const start = async (folder: string) => {
        const started = app.commands.createSession(alex, { cwd: folder });

        // Handled now: a refusal comes before anyone reads it below.
        started.catch(() => {});
        await app.folderRequests.approve(alex, (await pending(alex, folder)).id, {
            method: "totp",
            code: nextCode(alexSecret),
        });

        return started;
    };

    const before = app.sessions(owner(app)).length;
    const kept = await start(newFolder());

    assert.equal(app.folderApprovals.live(String(kept.id)), true);
    assert.equal(app.sessions(owner(app)).length, before + 1);

    takeBack = true;
    await assert.rejects(start(newFolder()), /not given this folder/);
    assert.equal(app.sessions(owner(app)).length, before + 1, "no session was saved");
    assert.equal(app.config.folderApprovals.length, 1, "and no approval kept");
});

test("each person's tabs hear only their own requests, and the owner's every one", async () => {
    const ownerTab = fakeTab(undefined, owner(app));
    const alexTab = fakeTab(undefined, alex);
    const galeTab = fakeTab(undefined, gale);

    await app.attach(ownerTab.client);
    await app.attach(alexTab.client);
    await app.attach(galeTab.client);

    try {
        const folder = newFolder();
        const waiting = assert.rejects(app.commands.createSession(gale, { cwd: folder }));
        const request = await pending(gale, folder);
        const heard = (tab: typeof ownerTab) =>
            tab.events
                .filter((each) => each.event === "folder-requests")
                .flatMap((each) => each.data as unknown as FolderRequestView[]);

        await until(() => heard(galeTab).length > 0, "Gale's tab hears the request");
        assert.ok(heard(ownerTab).some((each) => each.id === request.id));
        assert.ok(heard(galeTab).some((each) => each.id === request.id));
        assert.deepEqual(heard(alexTab), [], "Alex never hears of Gale's request");

        app.folderRequests.deny(owner(app), request.id);
        await waiting;
        assert.deepEqual(galeTab.last("folder-requests"), []);
        assert.deepEqual(heard(alexTab), []);
    } finally {
        app.detach(ownerTab.client);
        app.detach(alexTab.client);
        app.detach(galeTab.client);
    }
});

/** The days left that a session's people are told, each time they are reminded that its tasks run on. */
function reminders(t: TestContext): number[] {
    const told: number[] = [];

    t.mock.method(
        app.alerts,
        "tasksEnding",
        (_people: readonly string[], _session: string, _title: string, days: number) => {
            told.push(days);
        },
    );

    return told;
}

test("with tasks expiring, a revoke locks the session at once and its tasks run on for a week, with reminders", async (t) => {
    const id = await sharedSession();
    const session = String(id);
    const told = reminders(t);

    app.setTasksExpire(owner(app), true);

    try {
        assert.equal(app.tasksMayRun(id), true);
        assert.deepEqual(told, [], "a live approval reminds nobody");

        // Its starter revokes it: people are locked out at once. Its tasks have a week from the revoke; its starter and
        // the owner hear once a day.
        app.revokeApproval(alex, id);
        assert.equal(app.policy.steer(alex, session), "locked");
        assert.equal(app.tasksMayRun(id), true);
        assert.deepEqual(told, [7]);
        assert.equal(app.tasksMayRun(id), true);
        assert.deepEqual(told, [7], "once a day");
        // Its row stays, ended, to renew.
        assert.equal(app.folderApprovals.get(session)?.revokedAt, clock);
        assert.equal(
            app.sessionApprovals(alex).find((each) => each.session === session)?.ended,
            true,
        );
        clock += 6 * DAY + DAY / 2;
        assert.equal(app.tasksMayRun(id), true);
        assert.deepEqual(told, [7, 1]);

        // The week is over: they pause, which is told once and then no more.
        clock += DAY;
        assert.equal(app.tasksMayRun(id), false);
        assert.deepEqual(told, [7, 1, 0]);
        clock += 3 * DAY;
        assert.equal(app.tasksMayRun(id), false);
        assert.deepEqual(told, [7, 1, 0], "a paused task rings nobody again");

        // Renewed: the revoke is over, and so is the count of reminders.
        await app.renewApproval(owner(app), id);
        assert.equal(app.tasksMayRun(id), true);
        assert.equal(app.folderApprovals.get(session)?.revokedAt, undefined);
        assert.deepEqual(app.config.taskReminders, {});
    } finally {
        app.setTasksExpire(owner(app), false);
    }
});

test("turning on tasks expire gives a session that never had an approval its week from then", async (t) => {
    const id = await sharedSession();
    const own = await app.commands.createSession(owner(app), { cwd: newFolder() });
    const told = reminders(t);

    // As sessions from before approvals: they have none.
    app.config.setFolderApprovals([]);
    assert.equal(app.tasksMayRun(id), true, "off, tasks run for good");
    // A session's start is on the real clock: this test's clock is past it.
    clock = Math.max(clock, Date.now()) + DAY;
    app.setTasksExpire(owner(app), true);

    try {
        const since = clock;

        assert.equal(app.tasksMayRun(id), true);
        assert.deepEqual(told, [7]);
        assert.equal(app.config.server.tasksExpireSince, since);

        // On while it is on moves nothing: the week counts from the first time.
        clock += 3 * DAY;
        app.setTasksExpire(owner(app), true);
        assert.equal(app.config.server.tasksExpireSince, since);
        clock += 3 * DAY + DAY / 2;
        assert.equal(app.tasksMayRun(id), true);
        clock += DAY;
        assert.equal(app.tasksMayRun(id), false);
        assert.deepEqual(told, [7, 1, 0]);
        // The owner's own session needs none, with or without a record.
        assert.equal(app.tasksMayRun(own.id), true);

        // Its starter renews it with their own code.
        await app.renewApproval(alex, id, nextCode(alexSecret));
        assert.equal(app.tasksMayRun(id), true);
    } finally {
        app.setTasksExpire(owner(app), false);
    }

    // Off forgets when it went on, and every reminder.
    assert.equal(app.config.server.tasksExpireSince, undefined);
    assert.deepEqual(app.config.taskReminders, {});
    assert.equal(app.tasksMayRun(id), true);
});

/** Hold the next call of `app[method]` after its own check passed, until `go`: what changes meanwhile meets the save. */
function pauseAfter(
    t: TestContext,
    method: "requireDriver" | "requireTurn",
): { reached: Promise<void>; go: () => void } {
    const original = app[method].bind(app) as (...args: unknown[]) => Promise<void>;
    let go!: () => void;
    let reach!: () => void;
    const gate = new Promise<void>((resolve) => (go = resolve));
    const reached = new Promise<void>((resolve) => (reach = resolve));
    let held = false;

    t.mock.method(app, method, async (...args: unknown[]) => {
        await original(...args);

        if (!held) {
            held = true;
            reach();
            await gate;
        }
    });

    return { reached, go };
}

test("a rename and keep warm follow the wheel and the lock; archiving and turning keep warm off need the wheel and never wait", async (t) => {
    const id = await sharedSession();
    const meta = () => app.sessionMeta(id)!;
    const first = { ...meta() };

    app.accessChanges.setRight(owner(app), { person: gale.id, right: "keepsWarm", on: true });

    try {
        // Take turns: Alex drives, so Gale changes nothing of the session, and stops nothing.
        await app.collab.turns(id, alex, { action: "on" });

        for (const patch of [
            { title: "Hers" },
            { keepWarm: 1 },
            { keepWarm: 0 },
            { archived: true },
        ]) {
            await assert.rejects(
                app.commands.updateSession(id, gale, patch),
                /Alex is driving/,
                JSON.stringify(patch),
            );
        }

        assert.equal((await call(gale, `sessions/${id}`, { title: "Hers" })).status, 409);
        assert.equal(meta().title, first.title);
        assert.equal(meta().keepWarm, first.keepWarm);
        assert.notEqual(meta().archived, true);
        // Who drives does.
        await app.commands.updateSession(id, alex, { title: "His" });
        assert.equal(meta().title, "His");
        await app.collab.turns(id, alex, { action: "off" });

        // Locked: a rename is a change of the session's settings, and waits for a renewal.
        app.folderApprovals.revoke(String(id), true);
        assert.equal(app.policy.steer(gale, String(id)), "locked");

        const renaming = app.commands.updateSession(id, gale, { title: "Hers" });
        const forName = await renewing(gale);

        assert.equal(meta().title, "His", "not renamed while it waits");
        await app.folderRequests.approve(owner(app), forName.id, { method: "owner" });
        await renaming;
        assert.equal(meta().title, "Hers");

        // And so does keeping it warm, which spends.
        app.folderApprovals.revoke(String(id), true);

        const warming = app.commands.updateSession(id, gale, { keepWarm: 1 });
        const forWarm = await renewing(gale);

        assert.notEqual(meta().keepWarm, 1, "not kept warm while it waits");
        await app.folderRequests.approve(owner(app), forWarm.id, { method: "owner" });
        await warming;
        assert.equal(meta().keepWarm, 1);

        // Locked again: turning keep warm off and archiving stop things, so they wait for nothing and ask nobody.
        app.folderApprovals.revoke(String(id), true);
        await app.commands.updateSession(id, gale, { keepWarm: 0 });
        assert.equal(meta().keepWarm, 0);
        await app.commands.updateSession(id, gale, { archived: true });
        assert.equal(meta().archived, true);
        await app.commands.updateSession(id, gale, { archived: false });
        assert.notEqual(meta().archived, true);
        assert.deepEqual(app.folderRequests.list(owner(app)), [], "stopping asked nobody");
        assert.equal(app.policy.steer(gale, String(id)), "locked", "and renewed nothing");

        // Checked again where it is saved. The wheel goes to Alex while Gale's rename prepares: it is not saved.
        await app.renewApproval(alex, id, nextCode(alexSecret));

        const wheel = pauseAfter(t, "requireDriver");
        const late = assert.rejects(
            app.commands.updateSession(id, gale, { title: "Late" }),
            /Alex is driving/,
        );

        await wheel.reached;
        await app.collab.turns(id, alex, { action: "on" });
        wheel.go();
        await late;
        assert.equal(meta().title, "Hers");
        await app.collab.turns(id, alex, { action: "off" });
        t.mock.restoreAll();

        // The session stops being shared with Gale while her archive prepares: it is not archived.
        const share = pauseAfter(t, "requireTurn");
        const gone = assert.rejects(
            app.commands.updateSession(id, gale, { archived: true }),
            /not shared with you/,
        );

        await share.reached;
        await app.commands.shareSession(id, alex, []);
        share.go();
        await gone;
        assert.notEqual(meta().archived, true);
    } finally {
        t.mock.restoreAll();
        app.accessChanges.setRight(owner(app), { person: gale.id, right: "keepsWarm", on: false });
    }
});
