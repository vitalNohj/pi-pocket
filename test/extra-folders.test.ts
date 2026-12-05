// The public session routes and the extension host, on an isolated server with a scripted model.
import assert from "node:assert/strict";
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { ConversationId } from "@earendil-works/pi-durable";
import { THIS_SERVER } from "../src/server/access.ts";
import type { PocketHost } from "../src/server/host.ts";
import { createHandler } from "../src/server/http.ts";
import {
    addPerson,
    type App,
    cleanUp,
    context,
    newSession,
    openApp,
    owner,
    root,
    say,
    scriptedModel,
} from "./helpers.ts";

const data = join(root, "data");
const cwd = join(root, "project");
const extra = join(root, "reference");
const alias = join(root, "reference-link");
const dropIns = join(data, "extensions");
const hosts: Record<string, PocketHost> = {};

Object.assign(globalThis, { extraFolderHosts: hosts });
let app: App;
let server: Server | undefined;

async function open() {
    app = await openApp(scriptedModel(), data);
    server = createServer(
        createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }),
    );
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
}

async function close() {
    server?.closeAllConnections();
    await new Promise<void>((resolve) =>
        server === undefined ? resolve() : server.close(() => resolve()),
    );
    server = undefined;
    await app?.close();
}

before(async () => {
    mkdirSync(cwd);
    mkdirSync(extra);
    mkdirSync(dropIns, { recursive: true });
    symlinkSync(extra, alias, process.platform === "win32" ? "junction" : "dir");

    for (const name of ["granted", "ungranted"]) {
        writeFileSync(
            join(dropIns, `${name}.ts`),
            `export default (host, web) => {
            globalThis.extraFolderHosts.${name} = host;
            web.route("GET", "status", () => ({}));
        };`,
        );
    }

    await open();
    await app.setExtensionEnabled(owner(app), "granted.ts", true);
    await app.setExtensionEnabled(owner(app), "ungranted.ts", true);
});

after(async () => {
    await close();
    cleanUp();
});

function api(path: string, method = "GET", body?: unknown, token = app.config.ownerToken) {
    return fetch(`http://127.0.0.1:${(server!.address() as AddressInfo).port}/api/${path}`, {
        method,
        headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
            "x-pocket": "1",
        },
        body: JSON.stringify(body),
    });
}

const grant = { path: extra, access: "read" } as const;

const denied = async (response: Response, status: number, message: RegExp) => {
    assert.equal(response.status, status);
    assert.match(await response.text(), message);
};

test("extra folders must be given to the person, exist on the session's computer, and stay out of its data folder", async () => {
    const guest = await addPerson(app, "Guest", "guest");

    app.config.setGivenFolders(THIS_SERVER, guest.user.id, [realpathSync(cwd)]);
    const count = app.sessions().length;

    await denied(
        await api("sessions", "POST", { cwd, extraFolders: [grant] }, guest.token),
        403,
        /not given this folder/,
    );
    await denied(
        await api("sessions", "POST", {
            cwd,
            extraFolders: [{ ...grant, path: join(extra, "missing") }],
        }),
        404,
        /not.*exist|isn.t there/i,
    );
    await denied(
        await api("sessions", "POST", { cwd, extraFolders: [{ ...grant, path: dropIns }] }),
        400,
        /data folder/,
    );
    await denied(
        await api("sessions", "POST", { cwd, extraFolders: Array(17).fill(grant) }),
        400,
        /16/,
    );
    assert.equal(app.sessions().length, count);
});

test("a session saves canonical extra folders, shows them in its info, and can remove them after restart", async () => {
    const made = await api("sessions", "POST", { cwd, extraFolders: [{ ...grant, path: alias }] });

    assert.equal(made.status, 200);
    const { id } = (await made.json()) as { id: ConversationId };
    const path = `c/${id}/extra-folders`;
    const stored = { ...grant, path: realpathSync(extra) };

    assert.deepEqual(app.sessionMeta(id)?.extraFolders, [stored]);
    await close();
    await open();
    assert.deepEqual(await (await api(path)).json(), { extraFolders: [stored] });
    const { view } = await app.firstView(owner(app), id, undefined);

    assert.deepEqual(view.conversation.extraFolders, [stored]);
    const viewer = await addPerson(app, "Viewer", "viewer", [String(id)]);

    await denied(
        await api(
            `${path}?path=${encodeURIComponent(stored.path)}`,
            "DELETE",
            undefined,
            viewer.token,
        ),
        403,
        /invited|viewer|drive|steer/i,
    );
    const removed = await api(`${path}?path=${encodeURIComponent(stored.path)}`, "DELETE");

    assert.equal(removed.status, 200);
    assert.deepEqual(await removed.json(), { extraFolders: [] });
    const added = await api(path, "POST", { ...grant, access: "read-write" });

    assert.equal(added.status, 200);
    assert.deepEqual(await added.json(), { extraFolders: [{ ...stored, access: "read-write" }] });
});

test("linked starts need a separate owner permission for the calling extension", async () => {
    const allowed = hosts.granted!.linkedSessions;
    const other = hosts.ungranted!.linkedSessions;
    const source = await newSession(app, cwd);

    await say(app, source, "hello");
    const request = { message: "use the reference folder", extraFolders: [grant] };
    const file = { path: join(extra, "report.txt"), access: "read-write" } as const;
    const fileRequest = { message: "write to the report", extraFiles: [file] };

    writeFileSync(file.path, "report");
    const permission = "extensions/granted.ts/extra-folders";
    const count = app.sessions().length;

    await assert.rejects(allowed.start(source, request, "start"), /May give extra folders/);
    await assert.rejects(
        allowed.start(source, fileRequest, "file"),
        /May give extra folders and files/,
    );
    assert.equal(app.sessions().length, count);
    const { modules } = await app.extensions(owner(app));

    assert.equal(modules.find((entry) => entry.file === "agent-teams.ts")?.extraFolders, false);
    const manager = await addPerson(app, "Manager", "guest");

    app.config.setPersonRight(manager.user.id, "managesServer", true);
    await denied(
        await api(permission, "PUT", { enabled: true }, manager.token),
        403,
        /Only the owner/,
    );
    assert.equal((await api(permission, "PUT", { enabled: true })).status, 200);
    assert.equal(allowed.extraFoldersVersion, 1);
    assert.equal(allowed.extraFilesVersion, 1);
    const { session } = await allowed.start(source, { ...request, extraFiles: [file] }, "start");

    assert.deepEqual(app.sessionMeta(session)?.extraFolders, [
        { ...grant, path: realpathSync(extra) },
    ]);
    assert.deepEqual(app.sessionMeta(session)?.extraFiles, [
        { ...file, path: realpathSync(file.path) },
    ]);
    assert.equal(app.sessionMeta(source)?.extraFolders, undefined);
    assert.equal(app.sessionMeta(source)?.extraFiles, undefined);
    await assert.rejects(other.start(source, request, "other"), /May give extra folders/);
    await assert.rejects(
        other.start(source, fileRequest, "other-file"),
        /May give extra folders and files/,
    );
    await assert.rejects(
        app.linkedSessions.start(source, fileRequest, "no-extension"),
        /May give extra folders/,
    );
    assert.equal(app.sessions().length, count + 1);
    assert.equal((await api(permission, "PUT", { enabled: false })).status, 200);
    await assert.rejects(allowed.start(source, request, "revoked"), /May give extra folders/);
});

async function guestSource(name: string, given: string[]) {
    const { user } = await addPerson(app, name, "guest");

    app.config.setGivenFolders(
        THIS_SERVER,
        user.id,
        given.map((folder) => realpathSync(folder)),
    );
    const { id } = await app.commands.createSession(
        user,
        { cwd },
        { model: { provider: "faux", modelId: "faux-1" } },
    );
    const sent = await app.commands.submit(id, user, {
        text: "hello",
        requestId: crypto.randomUUID(),
    });

    await (await app.harness.submission(sent.submissionId, context))!.wait(context);

    return id;
}

test("a linked session with given extra paths does not wait for another approval", async (t) => {
    const source = await guestSource("Guest with extras", [cwd, extra]);
    const file = join(extra, "linked-reference.txt");
    const fileGrant = { path: file, access: "read" } as const;
    const signal = new AbortController().signal;

    writeFileSync(file, "reference");
    app.setExtensionExtraFolders(owner(app), "granted.ts", true);
    t.mock.method(app.folderRequests, "ask", () => assert.fail("the extra paths must not ask"));
    const folders = t.mock.method(app, "approveExtraFolders");
    const files = t.mock.method(app, "approveExtraFiles");
    const { session } = await hosts.granted!.linkedSessions.start(
        source,
        { message: "use the reference", extraFolders: [grant], extraFiles: [fileGrant] },
        "extras-without-asking",
        signal,
    );

    assert.equal(folders.mock.calls[0]?.arguments[3], signal);
    assert.equal(files.mock.calls[0]?.arguments[3], signal);
    assert.deepEqual(app.sessionMeta(session)?.extraFolders, [
        { ...grant, path: realpathSync(extra) },
    ]);
    assert.deepEqual(app.sessionMeta(session)?.extraFiles, [
        { ...fileGrant, path: realpathSync(file) },
    ]);
    assert.equal(app.folderApprovals.get(String(session))?.folder, realpathSync(cwd));
});

test("Stop during a linked start's extra-folder check leaves no session", async (t) => {
    const source = await guestSource("Guest who stops", [cwd, extra]);
    const count = app.sessions().length;
    const stop = new AbortController();
    const stopped = new Error("Stopped during the extra-folder check");
    const realExtra = realpathSync(extra);
    const checkDirectory = app.workspace.checkDirectory.bind(app.workspace);

    app.setExtensionExtraFolders(owner(app), "granted.ts", true);
    t.mock.method(app.folderRequests, "ask", () => assert.fail("the extra folder must not ask"));
    t.mock.method(app.workspace, "checkDirectory", async (asked: string) => {
        const real = await checkDirectory(asked);

        if (real === realExtra) {
            stop.abort(stopped);
        }

        return real;
    });

    await assert.rejects(
        hosts.granted!.linkedSessions.start(
            source,
            { message: "use the reference", extraFolders: [grant] },
            "stop-in-extra-folder",
            stop.signal,
        ),
        stopped,
    );
    assert.equal(stop.signal.reason, stopped);
    assert.equal(app.sessions().length, count);
    assert.deepEqual(app.folderRequests.list(owner(app)), []);
});

test("exact-file starts check the canonical parent and keep only the canonical file on replay", async () => {
    const file = join(extra, "reference.txt");
    const privateFile = join(data, "private-test-file");
    const guestAlias = join(cwd, "reference-link");

    symlinkSync(extra, guestAlias, process.platform === "win32" ? "junction" : "dir");
    writeFileSync(file, "reference");
    writeFileSync(privateFile, "private");
    app.setExtensionExtraFolders(owner(app), "granted.ts", true);
    const limited = await guestSource("Limited guest", [cwd]);
    const source = await newSession(app, cwd);

    await say(app, source, "hello");
    const start = hosts.granted!.linkedSessions.start;
    const granted = { path: join(guestAlias, "reference.txt"), access: "read" } as const;
    const request = { message: "use the reference file", extraFiles: [granted] };
    const count = app.sessions().length;

    await assert.rejects(start(limited, request, "file"), /not given this folder/);
    await assert.rejects(
        start(source, { ...request, extraFiles: [{ ...granted, path: privateFile }] }, "private"),
        /data folder/,
    );

    for (const path of [extra, join(extra, "missing.txt")]) {
        await assert.rejects(
            start(source, { ...request, extraFiles: [{ ...granted, path }] }, "not-file"),
            /existing regular file/,
        );
    }

    await assert.rejects(
        start(source, { ...request, extraFiles: Array(17).fill(granted) }, "too-many"),
        /up to 16 extra files/,
    );
    assert.equal(app.sessions().length, count);
    const { session } = await start(source, request, "file");
    const canonical = [{ ...granted, path: realpathSync(file) }];

    assert.deepEqual(app.sessionMeta(session)?.extraFiles, canonical);
    assert.equal(app.sessionMeta(session)?.extraFolders, undefined);
    await close();
    await open();
    const replay = await hosts.granted!.linkedSessions.start(
        source,
        { ...request, extraFiles: [] },
        "file",
    );

    assert.equal(replay.session, session);
    assert.deepEqual(app.sessionMeta(session)?.extraFiles, canonical);
    assert.equal(app.sessions().length, count + 1);
});
