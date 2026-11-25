// Trust projects is given on one computer. A holder decides from sessions in their given folders, not from the
// computer's project grid (`POST /api/runners/:id/trust`), which is for who is in charge.
import {
    addPerson,
    type App,
    cleanUp,
    newSession,
    openApp,
    owner,
    root,
    scriptedModel,
} from "./helpers.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { ConversationId } from "@earendil-works/pi-durable";
import { THIS_SERVER, inFolder } from "../src/server/access.ts";
import { createHandler } from "../src/server/http.ts";
import type { ProjectTrust } from "../src/server/skills.ts";

let app: App;
let server: Server;
let base: string;
let alex: Awaited<ReturnType<typeof addPerson>>;
let vera: Awaited<ReturnType<typeof addPerson>>;
const given = join(root, "given");
const rights = `runners/${THIS_SERVER}/rights`;

/** A project whose settings make it ask even without skills. */
function project(folder: string): string {
    mkdirSync(join(folder, ".pi"), { recursive: true });
    writeFileSync(join(folder, ".pi", "settings.json"), "{}\n");

    return folder;
}

async function call<T = unknown>(token: string, path: string, body?: unknown) {
    const response = await fetch(`${base}/api/${path}`, {
        method: body === undefined ? "GET" : "POST",
        signal: AbortSignal.timeout(20_000),
        headers: {
            authorization: `Bearer ${token}`,
            "X-Pocket": "1",
            "content-type": "application/json",
        },
        body: JSON.stringify(body),
    });

    return { status: response.status, body: (await response.json()) as T };
}

const trustPath = (id: ConversationId) => `c/${id}/trust`;
const waiting = () => ({ waiting: true, by: owner(app).name, asked: false });

async function give(on: boolean): Promise<void> {
    const result = await call<{ rights: { trusts: string[] } }>(app.config.ownerToken, rights, {
        person: alex.user.id,
        right: "trusts",
        on,
    });

    assert.equal(result.status, 200);
    assert.deepEqual(result.body.rights.trusts, on ? [alex.user.id] : []);
}

before(async () => {
    app = await openApp(scriptedModel());
    alex = await addPerson(app, "Alex", "guest");
    vera = await addPerson(app, "Vera", "viewer");
    app.config.setGivenFolders(THIS_SERVER, alex.user.id, [given]);

    server = createServer(
        createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }),
    );
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
    server?.closeAllConnections();
    server?.close();
    await app?.close();
    cleanUp();
});

test("Trust projects lets a chosen user read and decide trust in a given folder", async () => {
    const folder = project(join(given, "read-and-decide"));
    const path = trustPath(await newSession(app, folder));

    await give(true);
    const read = await call<ProjectTrust>(alex.token, path);

    assert.equal(read.status, 200);
    assert.equal(read.body.folder, folder);

    for (const [choice, trusted] of [
        ["trust", true],
        ["distrust", false],
    ] as const) {
        const answer = await call<ProjectTrust>(alex.token, path, { choice });

        assert.equal(answer.status, 200);
        assert.equal(answer.body.trusted, trusted);
        assert.deepEqual((await call<ProjectTrust>(app.config.ownerToken, path)).body.saved, {
            path: folder,
            trusted,
        });
    }
});

test("without Trust projects, a given folder does not let the user read or decide trust", async () => {
    const path = trustPath(await newSession(app, project(join(given, "no-right"))));

    await give(false);
    assert.deepEqual(await call(alex.token, path), { status: 200, body: waiting() });
    assert.equal((await call(alex.token, path, { choice: "trust" })).status, 403);
});

test("Trust projects does not let a user decide outside their given folders", async () => {
    const path = trustPath(await newSession(app, project(join(root, "given-beside"))));

    await give(true);
    assert.deepEqual(await call(alex.token, path), { status: 200, body: waiting() });
    assert.equal((await call(alex.token, path, { choice: "trust" })).status, 403);
});

test("a parent is offered and saved only if the user may trust it too", async () => {
    const atEdge = trustPath(await newSession(app, project(given)));
    const parent = join(given, "parent");
    const child = project(join(parent, "child"));
    const inside = trustPath(await newSession(app, child));

    await give(true);
    const edge = await call<ProjectTrust>(alex.token, atEdge);

    assert.equal(edge.status, 200);
    assert.equal(edge.body.folder, given);
    assert.equal("parent" in edge.body, false);
    assert.deepEqual(await call(alex.token, atEdge, { choice: "trust-parent" }), {
        status: 403,
        body: { error: "The folder above it is not yours to trust." },
    });
    assert.equal((await call<ProjectTrust>(app.config.ownerToken, atEdge)).body.saved, null);

    assert.equal((await call(alex.token, inside, { choice: "distrust" })).status, 200);
    assert.equal((await call<ProjectTrust>(alex.token, inside)).body.parent, parent);
    const answer = await call<ProjectTrust>(alex.token, inside, { choice: "trust-parent" });

    assert.equal(answer.status, 200);
    assert.deepEqual(answer.body.saved, { path: parent, trusted: true });
});

test("only who is in charge saves trust from the Access sheet, even for a given folder", async () => {
    const folder = project(join(given, "access-sheet"));
    const path = trustPath(await newSession(app, folder));
    const route = `runners/${THIS_SERVER}/trust`;
    const change = { folders: [folder], choice: "trust" };

    await give(true);
    assert.equal((await call<ProjectTrust>(alex.token, path)).body.folder, folder);
    assert.equal((await call(alex.token, route, change)).status, 404);
    assert.equal((await call<ProjectTrust>(app.config.ownerToken, path)).body.saved, null);
    assert.equal((await call(app.config.ownerToken, route, change)).status, 200);
    assert.deepEqual((await call<ProjectTrust>(app.config.ownerToken, path)).body.saved, {
        path: folder,
        trusted: true,
    });
});

test("only who is in charge gives Trust projects, and only to a chosen user", async () => {
    const nell = app.config.addUser("Nell", "guest").user;
    const change = { right: "trusts", on: true };

    assert.equal((await call(alex.token, rights, { ...change, person: alex.user.id })).status, 403);
    assert.equal(
        (await call(app.config.ownerToken, rights, { ...change, person: vera.user.id })).status,
        400,
    );
    assert.equal(
        (await call(app.config.ownerToken, rights, { ...change, person: nell.id })).status,
        400,
    );
    await give(true);
});

test("taking Trust projects back takes away the answer at once", async () => {
    const folder = project(join(given, "right-taken-back"));
    const path = trustPath(await newSession(app, folder));

    await give(true);
    assert.equal((await call<ProjectTrust>(alex.token, path)).body.folder, folder);
    await give(false);
    assert.deepEqual(await call(alex.token, path), { status: 200, body: waiting() });
    assert.equal((await call(alex.token, path, { choice: "trust" })).status, 403);
});

test("a user can answer in a git worktree of a given folder, but not for the folder above it", async () => {
    const repo = project(join(given, "repo"));
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });

    git("init", "-q");
    git("add", ".");
    git("-c", "user.email=t@example.com", "-c", "user.name=T", "commit", "-qm", "init");

    const { id } = await app.commands.createSession(owner(app), { cwd: repo, worktree: true });
    const path = trustPath(id);

    await give(true);
    const read = await call<ProjectTrust>(alex.token, path);

    assert.equal(read.status, 200);
    assert.equal(inFolder(read.body.folder, given), false);
    assert.equal("parent" in read.body, false);
    const changed = await call<ProjectTrust>(alex.token, path, { choice: "trust" });

    assert.equal(changed.status, 200);
    assert.deepEqual(changed.body.saved, { path: read.body.folder, trusted: true });
});

test("asking for a decision opens a request only for someone who cannot decide", async () => {
    const folder = project(join(given, "no-request"));
    const path = trustPath(await newSession(app, folder));

    await give(true);
    const answer = await call<ProjectTrust>(alex.token, path, { ask: true });

    assert.equal(answer.status, 200);
    assert.equal(answer.body.folder, folder);
    assert.equal(answer.body.ask, true);
    assert.deepEqual(app.trustRequests.list(owner(app)), []);

    await give(false);
    assert.deepEqual(await call(alex.token, path, { ask: true }), {
        status: 200,
        body: { ...waiting(), asked: true },
    });
    assert.equal(app.trustRequests.list(owner(app)).length, 1);
});
