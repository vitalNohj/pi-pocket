// The panels that read a session's folder (Files, the file viewer, Changes, branches, the top bar's branch, images in
// messages) for a session on another computer (`src/server/folder-access.ts`): they read the folder there, through its
// runner, and never this server's disk. Here the "other computer" is this one, in a git repository of its own; with the
// runner stopped, the folder is still on this disk, so anything that falls back to it would still answer.
import assert from "node:assert/strict";
import { linkInProcess } from "../src/server/runner-link/secure-link.ts";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { delimiter, join } from "node:path";
import { after, before, describe, it } from "node:test";
import type { ConversationId } from "@earendil-works/pi-durable";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { err, FileError, type FileInfo, ok } from "@earendil-works/pi-durable/env";
import { Runner, type RunnerOptions } from "../packages/runner/src/runner.ts";
import { RunnerLinkSocket } from "../packages/runner/src/secure-link.ts";
import type { LinkedSessionsApi, PocketHost } from "../src/server/host.ts";
import { HttpError } from "../src/server/errors.ts";
import { RunnerEnv } from "../src/server/runners.ts";
import {
    addPerson,
    type App,
    cleanUp,
    openApp,
    owner,
    root,
    say,
    scriptedModel,
    until,
} from "./helpers.ts";

/** The remote computer's repository, and a file beside it that a guest must not reach. */
const there = join(root, "there");
const outside = join(root, "outside.txt");
/** A fake file manager first on the runner's PATH records what it was asked to show. */
const fakeBin = join(root, "fake-bin");
const revealed = join(root, "revealed.txt");
/** The first bytes of a PNG, which is all the image route checks. */
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");

let app: App;
let server: Server;
let port = 0;
let runner: Runner;
let runnerOptions: RunnerOptions;
let id: ConversationId;
let extension: LinkedSessionsApi;
const extensionFile = "exact-files.ts";

Object.assign(globalThis, {
    captureExactFileHost(host: PocketHost) {
        extension = host.linkedSessions;
    },
});

const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=t@example.com", ...args], {
        cwd: there,
        encoding: "utf8",
    });

/** A request to the API as `token`'s person. */
const get = (path: string, token = app.config.ownerToken, headers: Record<string, string> = {}) =>
    fetch(`http://127.0.0.1:${port}${path}`, {
        headers: { authorization: `Bearer ${token}`, ...headers },
    });

/** The status and message of what `promise` fails with. */
async function failure(promise: Promise<unknown>): Promise<{ status?: number; message: string }> {
    try {
        await promise;
    } catch (error) {
        return {
            status: error instanceof HttpError ? error.status : undefined,
            message: (error as Error).message,
        };
    }

    assert.fail("expected a failure");
}

before(async () => {
    mkdirSync(join(there, "sub"), { recursive: true });
    writeFileSync(join(there, "a.txt"), "one\ntwo\n");
    writeFileSync(join(there, "sub", "b.txt"), "bee\n");
    writeFileSync(join(there, "picture.png"), PNG);
    writeFileSync(join(there, "fake.png"), "not an image");
    writeFileSync(outside, "secret\n");
    git("init", "-q", "-b", "main");
    git("add", ".");
    git("commit", "-q", "-m", "first");
    // Made after the commit, so it is no change of its own: a link from the folder to a file beside it.
    symlinkSync(outside, join(there, "sub", "out.txt"));
    git("update-index", "--add", "sub/out.txt");
    git("commit", "-q", "-m", "link");

    const fileManager = process.platform === "darwin" ? "open" : "gdbus";

    mkdirSync(fakeBin, { recursive: true });
    writeFileSync(join(fakeBin, fileManager), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${revealed}'\n`, {
        mode: 0o755,
    });
    // Do not open the real file manager: Finder can add .DS_Store to the test repository.
    process.env.PATH = `${fakeBin}${delimiter}${process.env.PATH ?? ""}`;

    const dropIns = join(root, "data", "extensions");

    mkdirSync(dropIns, { recursive: true });
    writeFileSync(
        join(dropIns, extensionFile),
        `/**
 * Starts linked sessions with exact-file grants on a runner.
 * @pocketExtraPaths
 */
export default (host) => { globalThis.captureExactFileHost(host); return []; };`,
    );
    app = await openApp(scriptedModel());
    app.config.lastModel ??= { provider: "faux", modelId: "faux-1", thinkingLevel: "off" };

    const { createHandler } = await import("../src/server/http.ts");

    server = createServer(
        createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }),
    );
    server.on("upgrade", (request, socket, head) => {
        if (!app.runners.upgrade(request, socket, head)) {
            socket.destroy();
        }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as AddressInfo).port;

    const { code } = app.runners.makeCode("Laptop", owner(app).id);
    const linked = linkInProcess((request) => app.runners.redeem(request), code);

    runnerOptions = {
        link: { server: `http://127.0.0.1:${port}`, ...linked },
        version: "test",
        cwd: there,
        log: () => {},
        retryMs: [50, 100, 200],
    };
    runner = new Runner(runnerOptions);
    runner.start();
    await until(() => app.runners.list()[0]?.online === true, "the runner to connect");
    id = (await app.commands.createSession(owner(app), { cwd: there, runner: linked.id })).id;
});

after(async () => {
    await runner?.stop();
    await app?.close();
    server?.closeAllConnections();
    await new Promise((resolve) => server?.close(resolve));
    cleanUp();
});

describe("a session's folder on another computer", () => {
    it("shows a path in that computer's file manager, through its runner", async (t) => {
        const link = app.runners.link(app.runnerOf(id)!);
        const infoNow = t.mock.method(link, "infoNow");

        await app.workspace.reveal(owner(app), id, "sub/b.txt");
        assert.equal(infoNow.mock.callCount(), 1);
        await app.workspace.reveal(owner(app), id, "sub");

        const lines = readFileSync(revealed, "utf8").trim().split("\n");

        if (process.platform === "darwin") {
            assert.deepEqual(lines, [`-R ${join(there, "sub/b.txt")}`, join(there, "sub")]);
        } else {
            assert.match(
                lines[0]!,
                /FileManager1\.ShowItems \['file:\/\/[^']*\/there\/sub\/b\.txt'\]/,
            );
            assert.match(lines[1]!, /FileManager1\.ShowFolders \['file:\/\/[^']*\/there\/sub'\]/);
        }

        const missing = await failure(app.workspace.reveal(owner(app), id, "nope.txt"));

        assert.equal(missing.status, 404);
        assert.match(missing.message, /nope\.txt is not there/);
    });

    it("lists its files for @ mentions, as git there does", async () => {
        const list = await app.workspace.fileList(id, owner(app));

        assert.deepEqual([...list.files].sort(), [
            "a.txt",
            "fake.png",
            "picture.png",
            "sub/b.txt",
            "sub/out.txt",
        ]);
    });

    it("starts the Files platform lookup while checking the conversation, but keeps its error first", async (t) => {
        const released = Promise.withResolvers<void>();
        const link = app.runners.link(app.runnerOf(id)!);
        const offline = new HttpError(409, "offline");
        const missing = new HttpError(404, "no conversation");
        const info = t.mock.method(link, "infoNow", async () => {
            throw offline;
        });
        const env = t.mock.method(app.runners, "env");

        t.mock.method(app, "conversation", async () => {
            await released.promise;

            throw missing;
        });
        const pending = assert.rejects(app.workspace.fileList(id, owner(app)), missing);

        try {
            await until(
                () => info.mock.callCount() !== 0,
                "the platform lookup before the conversation reply",
            );
        } finally {
            released.resolve();
            await pending;
        }

        assert.equal(
            env.mock.callCount(),
            0,
            "do not use a file environment after a missing conversation",
        );
    });

    it("resolves at most eight folder links at once and keeps the listing order for ties", async (t) => {
        const runnerId = app.runnerOf(id)!;
        const info = await app.runners.link(runnerId).infoNow();
        const env = app.runners.env(runnerId, info.home);
        const links = [
            "é",
            "é",
            "broken",
            "a file",
            "fallback",
            ".hidden",
            ...Array.from({ length: 8 }, (_, i) => `link-${i}`),
        ];
        const entry = (name: string, kind: FileInfo["kind"]): FileInfo => ({
            name,
            path: join(there, name),
            kind,
            size: 0,
            mtimeMs: 0,
        });

        t.mock.method(env, "listDir", async () =>
            ok([entry("real", "directory"), ...links.map((link) => entry(link, "symlink"))]),
        );
        const release = Promise.withResolvers<void>();
        const first = Promise.withResolvers<void>();
        const seen: string[] = [];
        let active = 0;
        let peak = 0;

        t.mock.method(env, "canonicalPath", async (path: string) => {
            seen.push(path);
            peak = Math.max(peak, ++active);
            await release.promise;

            return path.endsWith("fallback")
                ? err(new FileError("not_found", path))
                : ok(path + ".target");
        });
        t.mock.method(env, "fileInfo", async (path: string) => {
            try {
                if (path.endsWith("é.target")) {
                    await first.promise;
                } else if (path.endsWith("é.target")) {
                    first.resolve();
                }

                if (path.endsWith("broken.target")) {
                    return err(new FileError("not_found", path));
                }

                return ok(entry(path, path.endsWith("a file.target") ? "file" : "directory"));
            } finally {
                active--;
            }
        });
        const pending = app.runners.folders(runnerId, there, false);

        try {
            await until(() => active >= 8, "eight independent link resolutions");
            assert.equal(active, 8);
        } finally {
            if (active < 8) {
                first.resolve();
            }

            release.resolve();
        }

        const { dirs } = await pending;
        const expected = [
            "real",
            ...links.filter((name) => !["broken", "a file", ".hidden"].includes(name)),
        ].sort((a, b) => a.localeCompare(b));

        assert.equal(peak, 8);
        assert.ok(!seen.includes(join(there, ".hidden")));
        assert.deepEqual(
            dirs,
            expected.map((name) => ({ name, path: join(there, name) })),
        );
        assert.deepEqual(
            dirs.filter(({ name }) => name.normalize() === "é").map(({ name }) => name),
            ["é", "é"],
        );
    });

    it("shows a file and a folder in the viewer", async () => {
        const file = await app.workspace.viewFile(id, owner(app), "a.txt");

        assert.equal(file.kind, "text");
        assert.equal(file.kind === "text" && file.text, "one\ntwo\n");
        assert.equal(file.path, join(there, "a.txt"));
        assert.equal(file.display, "a.txt");

        const folder = await app.workspace.viewFile(id, owner(app), "sub");

        assert.equal(folder.kind, "folder");
        assert.deepEqual(folder.kind === "folder" && folder.entries.map((entry) => entry.name), [
            "b.txt",
            "out.txt",
        ]);

        const image = await app.workspace.viewFile(id, owner(app), "picture.png");

        assert.deepEqual([image.kind, "size" in image && image.size], ["image", PNG.length]);
        assert.equal(
            (await failure(app.workspace.viewFile(id, owner(app), "nope.txt"))).status,
            404,
        );
    });

    it("shows the branch in the top bar, asked there", async () => {
        await until(
            () => JSON.stringify(app.workspace.head(id)) === JSON.stringify({ branch: "main" }),
            "the branch",
        );
    });

    it("lists its changes with counts, and each one's diff", async () => {
        writeFileSync(join(there, "a.txt"), "one\nchanged\n");
        writeFileSync(join(there, "new.txt"), "x\ny\nz\n");

        const changes = await app.workspace.changes(id, owner(app));

        assert.equal(changes.repo?.root, there);
        assert.equal(changes.repo?.branch, "main");
        assert.deepEqual(
            changes.files.map(({ path, kind, added, removed }) => ({ path, kind, added, removed })),
            [
                { path: "a.txt", kind: "modified", added: 1, removed: 1 },
                { path: "new.txt", kind: "new", added: 3, removed: 0 },
            ],
        );
        assert.ok(changes.files.every((file) => typeof file.version === "string"));

        const diff = await app.workspace.changeDiff(id, owner(app), "a.txt");

        assert.match(diff, /^-two$/m);
        assert.match(diff, /^\+changed$/m);
        assert.match(await app.workspace.changeDiff(id, owner(app), "new.txt"), /^\+z$/m);
        assert.equal(
            (await failure(app.workspace.changeDiff(id, owner(app), "sub/b.txt"))).status,
            404,
        );
    });

    it("shares a look at Changes there only with sessions of the same permission", async (t) => {
        // A second session in the same folder there, with a permission of its own: its own grant.
        const other = (
            await app.commands.createSession(owner(app), { cwd: there, runner: app.runnerOf(id)! })
        ).id;

        assert.notEqual(app.runnerPermission(other), app.runnerPermission(id));

        // The permission each git command there ran under.
        const ran = new Set<string>();
        const exec = RunnerEnv.prototype.exec;

        t.mock.method(
            RunnerEnv.prototype,
            "exec",
            function (this: RunnerEnv, ...args: Parameters<typeof exec>) {
                ran.add(this.id);

                return exec.apply(this, args);
            },
        );

        const [mine, theirs] = await Promise.all([
            app.workspace.changes(id, owner(app)),
            app.workspace.changes(other, owner(app)),
        ]);

        assert.deepEqual(mine.files, theirs.files);
        // Each read with its own grant, not the first one's.
        assert.deepEqual(
            [...ran].sort(),
            [
                `runner:${app.runnerOf(id)}:${app.runnerPermission(id)}`,
                `runner:${app.runnerOf(id)}:${app.runnerPermission(other)}`,
            ].sort(),
        );
    });

    it("undoes a change there", async () => {
        await app.workspace.revertChange(id, owner(app), "a.txt");
        assert.equal(readFileSync(join(there, "a.txt"), "utf8"), "one\ntwo\n");

        await app.workspace.revertChange(id, owner(app), "new.txt");
        assert.ok(!existsSync(join(there, "new.txt")));
        assert.deepEqual((await app.workspace.changes(id, owner(app))).files, []);
    });

    it("lists its branches and switches there", async () => {
        git("branch", "older");

        const branches = await app.workspace.branches(id, owner(app));

        assert.deepEqual(branches.head, { branch: "main" });
        assert.deepEqual(branches.local.map((branch) => [branch.name, branch.current]).sort(), [
            ["main", true],
            ["older", false],
        ]);

        await app.workspace.switchBranch(id, owner(app), { name: "feature", create: true });
        assert.equal(git("branch", "--show-current").trim(), "feature");
        assert.deepEqual(app.workspace.head(id), { branch: "feature" });

        await app.workspace.switchBranch(id, owner(app), { name: "older" });
        assert.equal(git("branch", "--show-current").trim(), "older");
        assert.match(
            (await failure(app.workspace.switchBranch(id, owner(app), { name: "nope" }))).message,
            /nope/,
        );
    });

    it("shows its images in messages, with the image route's checks", async () => {
        const path = (file: string) => `/api/c/${id}/file?path=${encodeURIComponent(file)}`;
        const image = await get(path("picture.png"));

        assert.equal(image.status, 200);
        assert.equal(image.headers.get("content-type"), "image/png");
        assert.deepEqual(Buffer.from(await image.arrayBuffer()), PNG);

        const again = await get(path(join(there, "picture.png")), undefined, {
            "if-none-match": image.headers.get("etag")!,
        });

        assert.equal(again.status, 304);
        assert.equal((await get(path("fake.png"))).status, 415);
        assert.equal((await get(path("a.txt"))).status, 415);
        assert.equal((await get(path("gone.png"))).status, 404);
    });

    it("keeps a guest of a shared session to its folder there", async () => {
        const { user: guest, token } = await addPerson(app, "Guest", "guest");

        // Shared with them, and they may see the computer, but cannot start sessions there: that grants reading what
        // Pi can there. A person invited to this one session is such a person.
        app.accessChanges.setAccess(owner(app), guest.id, { sessions: [String(id)] });

        try {
            const file = await app.workspace.viewFile(id, guest, "sub/b.txt");

            assert.equal(file.kind === "text" && file.text, "bee\n");

            for (const path of [outside, "../outside.txt", "sub/out.txt"]) {
                assert.equal(
                    (await failure(app.workspace.viewFile(id, guest, path))).status,
                    404,
                    `${path} is kept back`,
                );
            }

            // The owner reads what Pi can there: the session's folder. Its runner refuses a path outside it.
            assert.match(
                (await failure(app.workspace.viewFile(id, owner(app), outside))).message,
                /outside the session's folder|is not there/,
            );

            assert.equal(
                (await get(`/api/c/${id}/file?path=${encodeURIComponent(outside)}`, token)).status,
                404,
            );
            assert.equal((await get(`/api/c/${id}/file?path=picture.png`, token)).status, 200);
        } finally {
            await app.accessChanges.removeUser(owner(app), guest.id);
        }
    });

    it("sends extra folders after the runner reconnects, and drops them from live sessions when removed", async () => {
        const extra = join(root, "reference");
        const file = join(extra, "note.txt");
        const computer = app.runnerOf(id)!;
        const env = app.runners.env(computer, there, app.runnerScope(id));

        mkdirSync(extra);
        writeFileSync(file, "on the runner");
        assert.equal((await env.readTextFile(file, context)).ok, false);
        const { extraFolders } = await app.commands.extraFolders(id, owner(app), {
            add: { path: extra, access: "read" },
        });

        assert.equal(extraFolders[0]?.access, "read");
        const read = await env.readTextFile(file, context);

        assert.ok(read.ok);
        assert.equal(read.value, "on the runner");
        assert.equal((await env.writeFile(file, "not allowed", context)).ok, false);
        await runner.stop();
        await until(() => !app.runners.link(computer).online, "the runner to disconnect");
        runner = new Runner(runnerOptions);
        runner.start();
        await app.runners.link(computer).whenOnline();
        assert.equal((await env.readTextFile(file, context)).ok, true);
        assert.equal((await env.writeFile(file, "still not allowed", context)).ok, false);
        assert.equal(readFileSync(file, "utf8"), "on the runner");
        await app.commands.extraFolders(id, owner(app), { remove: extraFolders[0]!.path });
        assert.equal((await env.readTextFile(file, context)).ok, false);
    });

    it("keeps a linked session's exact-file grants after reconnect, and refuses a runner without support", async (t) => {
        const read = join(root, "runner-reference.txt");
        const write = join(root, "runner-report.txt");
        const computer = app.runnerOf(id)!;
        const link = app.runners.link(computer);

        writeFileSync(read, "reference");
        writeFileSync(write, "before");
        await app.setExtensionEnabled(owner(app), extensionFile, true);
        app.setExtensionExtraFolders(owner(app), extensionFile, true);
        await say(app, id, "hello");
        const request = {
            message: "use only the exact files",
            // The file checks do not need a report that starts another turn on the lead.
            report: "none",
            extraFiles: [
                { path: read, access: "read" },
                { path: write, access: "read-write" },
            ],
        } as const;
        const { session } = await extension.start(id, request, "exact-files");
        const env = app.runners.env(computer, there, app.runnerScope(session));
        const source = app.runners.env(computer, there, app.runnerScope(id));

        assert.deepEqual(await env.readTextFile(read, context), ok("reference"));
        assert.equal((await env.writeFile(read, "not permitted", context)).ok, false);
        assert.equal((await env.writeFile(write, "report", context)).ok, true);
        assert.equal((await env.readTextFile(outside, context)).ok, false);
        assert.equal((await source.readTextFile(read, context)).ok, false);

        const restart = async () => {
            await runner.stop();
            await until(() => !link.online, "the runner to disconnect");
            runner = new Runner(runnerOptions);
            runner.start();
            await link.whenOnline();
        };

        await restart();
        assert.deepEqual(await env.readTextFile(read, context), ok("reference"));
        assert.equal((await env.appendFile(write, " after reconnect", context)).ok, true);
        assert.equal(readFileSync(write, "utf8"), "report after reconnect");
        assert.equal((await env.readTextFile(outside, context)).ok, false);

        // Emulate the previous runner's hello: it supports extra folders but does not know exact-file grants.
        const send = RunnerLinkSocket.prototype.send;

        t.mock.method(
            RunnerLinkSocket.prototype,
            "send",
            function (
                this: RunnerLinkSocket,
                data: Parameters<typeof send>[0],
                done?: Parameters<typeof send>[1],
            ) {
                if (typeof data === "string") {
                    const message = JSON.parse(data);

                    if (message.type === "hello") {
                        delete message.extraFiles;
                        data = JSON.stringify(message);
                    }
                }

                send.call(this, data, done);
            },
        );
        await restart();
        assert.equal(link.supportsExtraFolders, true);
        assert.equal(link.supportsExtraFiles, false);
        const unsupported = await env.readTextFile(read, context);

        assert.ok(!unsupported.ok);
        assert.match(unsupported.error.message, /Update the runner.*extra files/);
        assert.equal((await source.readTextFile(join(there, "a.txt"), context)).ok, true);
        await assert.rejects(
            extension.start(id, request, "new-exact-files"),
            /Update the runner.*extra files/,
        );
    });

    it("says the computer is offline, and never reads this server's disk instead", async () => {
        await runner.stop();
        await until(() => app.runners.list()[0]?.online === false, "the runner to go");

        for (const [what, attempt] of [
            ["the file list", () => app.workspace.fileList(id, owner(app))],
            ["the viewer", () => app.workspace.viewFile(id, owner(app), "a.txt")],
            ["changes", () => app.workspace.changes(id, owner(app))],
            ["a diff", () => app.workspace.changeDiff(id, owner(app), "a.txt")],
            ["undo", () => app.workspace.revertChange(id, owner(app), "a.txt")],
            ["branches", () => app.workspace.branches(id, owner(app))],
            ["switching", () => app.workspace.switchBranch(id, owner(app), { name: "main" })],
        ] as const) {
            const failed = await failure(attempt());

            assert.equal(failed.status, 409, what);
            assert.match(failed.message, /Laptop is offline/, what);
        }

        const image = await get(`/api/c/${id}/file?path=picture.png`);

        assert.equal(image.status, 200);
        assert.deepEqual(Buffer.from(await image.arrayBuffer()), PNG);
        assert.equal((await app.workspace.viewFile(id, owner(app), "picture.png")).kind, "image");
        // The original is still on this disk, but only the server-owned copy may load while the runner is away.
        writeFileSync(join(there, "picture.png"), "changed on the offline computer");
        const kept = await get(`/api/c/${id}/file?path=picture.png`);

        assert.deepEqual(Buffer.from(await kept.arrayBuffer()), PNG);
        assert.equal((await get(`/api/c/${id}/file?path=never-opened.png`)).status, 409);
        assert.equal(git("branch", "--show-current").trim(), "older");
        await until(() => app.workspace.head(id) === undefined, "the branch to go", 15_000);
    });
});
