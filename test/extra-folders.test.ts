// The public session routes and the extension host, on an isolated server with a scripted model.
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
    until,
} from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdirSync, realpathSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { ConversationId } from "@earendil-works/pi-durable";
import { THIS_SERVER } from "../src/server/access.ts";
import { EXTRA_FOLDERS_PERMISSION } from "../src/server/extension-settings.ts";
import { watchStarted } from "./directory-watch.ts";
import type { PocketHost } from "../src/server/host.ts";
import { createHandler } from "../src/server/http.ts";

const data = join(root, "data");
const cwd = join(root, "project");
const extra = join(root, "reference");
const alias = join(root, "reference-link");
const dropIns = join(data, "extensions");
const grant = { path: extra, access: "read" } as const;
const savedPermission = { [EXTRA_FOLDERS_PERMISSION.key]: true };
const fileGrant = { path: join(extra, "report.txt"), access: "read-write" } as const;
const folderRequest = { message: "use the reference folder", extraFolders: [grant] };
const fileRequest = { message: "write to the report", extraFiles: [fileGrant] };
const hosts: Record<string, PocketHost> = {};

Object.assign(globalThis, { extraFolderHosts: hosts });
let app: App;
let server: Server | undefined;

function writeModule(name: string, declaration: boolean, fail = false) {
    writeFileSync(
        join(dropIns, `${name}.ts`),
        `/**
 * Starts linked sessions.
 * ${declaration ? "@pocketExtraPaths" : "Mentions @pocketExtraPaths in prose."}
 */
/**
 * @pocketExtraPaths
 */
export default (host, web) => {
    globalThis.extraFolderHosts.${name} = host;
    ${fail ? 'throw new Error("fixture cannot load");' : ""}
    web.route("GET", "status", () => ({ text: "@pocketExtraPaths" }));
};`,
    );
}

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

    writeFileSync(fileGrant.path, "report");
    writeModule("granted", true);
    writeModule("ungranted", false);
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

async function listed(file: string, token?: string) {
    const response = await api("extensions", "GET", undefined, token);

    assert.equal(response.status, 200);
    const { modules } = (await response.json()) as Awaited<ReturnType<App["extensions"]>>;

    return modules.find((module) => module.file === file);
}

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
    const permission = "extensions/granted.ts/extra-folders";
    const count = app.sessions().length;

    await assert.rejects(allowed.start(source, folderRequest, "start"), /May give extra folders/);
    await assert.rejects(
        allowed.start(source, fileRequest, "file"),
        /May give extra folders and files/,
    );
    assert.equal(app.sessions().length, count);
    assert.equal((await listed("granted.ts"))?.extraFolders, false);
    const manager = await addPerson(app, "Manager", "guest");

    app.config.setPersonRight(manager.user.id, "managesServer", true);
    const managerModule = await listed("granted.ts", manager.token);

    assert.equal(managerModule?.canManage, true);
    assert.equal(Object.hasOwn(managerModule!, "extraFolders"), false);
    await denied(
        await api(permission, "PUT", { enabled: true }, manager.token),
        403,
        /Only the owner/,
    );
    await denied(await api(permission, "PUT", { enabled: "true" }), 400, /true or false/);
    assert.equal((await api(permission, "PUT", { enabled: true })).status, 200);
    assert.equal((await listed("granted.ts"))?.extraFolders, true);
    assert.equal(allowed.extraFoldersVersion, 1);
    assert.equal(allowed.extraFilesVersion, 1);
    const { session } = await allowed.start(
        source,
        { ...folderRequest, extraFiles: [fileGrant] },
        "start",
    );

    assertGrants(session);
    assert.equal(app.sessionMeta(source)?.extraFolders, undefined);
    assert.equal(app.sessionMeta(source)?.extraFiles, undefined);
    await assert.rejects(other.start(source, folderRequest, "other"), /May give extra folders/);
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
    await assert.rejects(allowed.start(source, folderRequest, "revoked"), /May give extra folders/);
    assertGrants(session);
});

function assertGrants(session: ConversationId) {
    assert.deepEqual(app.sessionMeta(session)?.extraFolders, [
        { ...grant, path: realpathSync(extra) },
    ]);
    assert.deepEqual(app.sessionMeta(session)?.extraFiles, [
        { ...fileGrant, path: realpathSync(fileGrant.path) },
    ]);
}

test("Installed omits the owner switch for modules without a declaration", async () => {
    for (const file of ["subagents.ts", "ungranted.ts"]) {
        const module = await listed(file);

        assert.ok(module, `${file} is listed`);
        assert.equal(Object.hasOwn(module, "extraFolders"), false, file);
    }
});

test("the owner cannot activate permission for an undeclared module, even with a saved switch", async () => {
    const path = "extensions/ungranted.ts/extra-folders";

    await denied(await api(path, "PUT", { enabled: true }), 403, /declar/);
    app.config.setExtensionSettings("ungranted", savedPermission);
    await denied(await api(path, "PUT", { enabled: true }), 403, /declar/);
    assert.deepEqual(app.config.extensionSettings("ungranted"), savedPermission);
    assert.equal((await api(path, "PUT", { enabled: false })).status, 200);
    assert.equal(
        app.config.extensionSettings("ungranted")[EXTRA_FOLDERS_PERMISSION.key],
        undefined,
    );
});

test("a saved switch without a declaration grants neither folders nor exact files", async () => {
    // Simulate a choice saved by a prior server for this same module name.
    app.config.setExtensionSettings("ungranted", savedPermission);
    await app.setExtensionEnabled(owner(app), "ungranted.ts", true);
    const { start } = hosts.ungranted!.linkedSessions;
    const source = await newSession(app, cwd);

    await say(app, source, "hello");
    const count = app.sessions().length;

    await assert.rejects(start(source, folderRequest, "folder"), /May give extra folders/);
    await assert.rejects(start(source, fileRequest, "file"), /May give extra folders/);
    assert.equal(app.sessions().length, count);
    const { session } = await start(source, { message: "ordinary start", report: "none" }, "plain");

    assert.equal(app.sessionMeta(session)?.linkedFrom?.id, Number(source));
    assert.equal(app.sessionMeta(session)?.extraFolders, undefined);
    assert.equal(app.sessionMeta(session)?.extraFiles, undefined);
    assert.equal(Object.hasOwn((await listed("ungranted.ts"))!, "extraFolders"), false);
});

test("only the accepted module version can use the saved switch after reload or removal", async () => {
    const file = "ungranted.ts";

    app.config.setExtensionSettings("ungranted", savedPermission);
    await app.setExtensionEnabled(owner(app), file, true);
    const old = hosts.ungranted!.linkedSessions;
    const source = await newSession(app, cwd);

    await say(app, source, "hello");
    writeModule("ungranted", true, true);
    await assert.rejects(
        old.start(source, folderRequest, "not-reloaded"),
        /May give extra folders/,
    );
    await assert.rejects(app.loader.reload(file), /fixture cannot load/);
    const failed = hosts.ungranted!.linkedSessions;

    assert.notEqual(failed, old);
    await assert.rejects(failed.start(source, fileRequest, "failed"), /May give extra folders/);
    assert.equal(Object.hasOwn((await listed(file))!, "extraFolders"), false);

    writeModule("ungranted", true);
    await app.loader.reload(file);
    const active = hosts.ungranted!.linkedSessions;

    assert.equal((await listed(file))?.extraFolders, true);
    await assert.rejects(old.start(source, folderRequest, "stale"), /May give extra folders/);
    await assert.rejects(
        failed.start(source, fileRequest, "failed-stale"),
        /May give extra folders/,
    );
    const { session } = await active.start(
        source,
        { ...folderRequest, extraFiles: [fileGrant], report: "none" },
        "granted",
    );

    writeModule("ungranted", false, true);
    await assert.rejects(app.loader.reload(file), /fixture cannot load/);
    assert.equal((await listed(file))?.extraFolders, true, "the previous version still declares");
    const afterFailure = await active.start(source, { ...fileRequest, report: "none" }, "kept");

    assert.deepEqual(app.sessionMeta(afterFailure.session)?.extraFiles, [
        { ...fileGrant, path: realpathSync(fileGrant.path) },
    ]);
    writeModule("ungranted", false);
    await app.loader.reload(file);
    assert.equal(Object.hasOwn((await listed(file))!, "extraFolders"), false);
    await assert.rejects(
        hosts.ungranted!.linkedSessions.start(source, folderRequest, "untagged-reload"),
        /May give extra folders/,
    );
    await assert.rejects(active.start(source, fileRequest, "replaced"), /May give extra folders/);

    writeModule("ungranted", true);
    await app.loader.reload(file);
    await app.setExtensionEnabled(owner(app), file, false);
    const disabled = hosts.ungranted!.linkedSessions;

    assert.equal(
        (await listed(file))?.extraFolders,
        true,
        "turning off the module preserves consent",
    );
    await assert.rejects(disabled.start(source, fileRequest, "disabled"), /May give extra folders/);
    await app.setExtensionEnabled(owner(app), file, true);
    const beforeRemoval = hosts.ungranted!.linkedSessions;

    assert.notEqual(beforeRemoval, disabled);
    await assert.rejects(
        disabled.start(source, fileRequest, "re-enabled"),
        /May give extra folders/,
    );
    app.loader.watch();
    // On macOS a removal made before the watch is live is never heard (`watchStarted`).
    const stopProbe = await watchStarted(dropIns);

    try {
        unlinkSync(join(dropIns, file));
        await assert.rejects(
            beforeRemoval.start(source, folderRequest, "removed"),
            /May give extra folders/,
        );
        await until(
            () => app.webs.describe(file) === undefined,
            "the removed module is uninstalled",
        );
    } finally {
        stopProbe();
    }

    app.loader.stopWatching();
    assert.equal(await listed(file), undefined);
    assert.deepEqual(app.config.extensionSettings("ungranted"), savedPermission);
    assertGrants(session);
});

test("a Firstmate drop-in with the same file name uses its saved switch after restart", async () => {
    const file = "firstmate.ts";

    writeModule("firstmate", false);
    app.config.setExtensionSettings("firstmate", savedPermission);
    await app.setExtensionEnabled(owner(app), file, true);
    const source = await newSession(app, cwd);

    await say(app, source, "hello");
    await assert.rejects(
        hosts.firstmate!.linkedSessions.start(source, fileRequest, "legacy"),
        /May give extra folders/,
    );
    const oldHost = hosts.firstmate;

    await close();
    writeModule("firstmate", true);
    await open();
    assert.notEqual(hosts.firstmate, oldHost);
    assert.deepEqual(app.config.extensionSettings("firstmate"), savedPermission);
    assert.equal((await listed(file))?.extraFolders, true);
    const { session } = await hosts.firstmate!.linkedSessions.start(
        source,
        { ...folderRequest, extraFiles: [fileGrant], report: "none" },
        "coordinated",
    );

    assertGrants(session);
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
    await app.setExtensionEnabled(owner(app), "granted.ts", true);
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
