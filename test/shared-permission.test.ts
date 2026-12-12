// Sessions that have one permission on a computer keep their tasks' files in one folder there, and their attached
// files in one folder: a linked session started in its source's folder, and a session with the one that took its place
// (Undo). Each must leave the other's alone. A real runner and pi-env daemon, in this process.
import { linkInProcess } from "../src/server/runner-link/secure-link.ts";
import {
    type App,
    cleanUp,
    context,
    modelTexts,
    openApp,
    owner,
    root,
    say,
    scriptedModel,
    until,
} from "./helpers.ts";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai/providers/faux";
import type { ConversationId } from "@earendil-works/pi-durable";
import { Runner } from "../packages/runner/src/runner.ts";
import { RemoteBackground } from "../src/server/background-remote.ts";
import { BackgroundDoc } from "../src/server/docs.ts";
import { createHandler } from "../src/server/http.ts";
import { uploadsFolder } from "../src/server/remote-context.ts";

const there = join(root, "computer");
let app: App;
let server: Server;
let runner: Runner;
let computer: string;
const sessions: ConversationId[] = [];
const folders = new Set<string>();
const model = scriptedModel(() => fauxAssistantMessage([fauxText("ok")]));

before(async () => {
    mkdirSync(there);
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
    const linked = linkInProcess(
        (request) => app.runners.redeem(request),
        app.runners.makeCode("Shared laptop", owner(app).id).code,
    );

    computer = linked.id;
    runner = new Runner({
        link: { server: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, ...linked },
        version: "test",
        cwd: there,
        log: () => {},
        retryMs: [50, 100, 200],
    });
    runner.start();
    await until(() => app.runners.list()[0]?.online === true, "runner online");
});

after(async () => {
    for (const id of sessions) {
        for (const item of await app.background.list(id).catch(() => [])) {
            await app.background.stop(id, item.id).catch(() => undefined);
        }
    }

    await runner?.stop();
    await app?.close();
    server?.closeAllConnections();
    await new Promise<void>((resolve) => server?.close(() => resolve()));

    // Only folders this test's sessions owned, never another runner's files.
    for (const folder of folders) {
        rmSync(folder, { recursive: true, force: true });
    }

    cleanUp();
});

/** Where the tasks of session `id` keep their files on the computer. */
async function tasksFolder(id: ConversationId): Promise<string> {
    const scope = app.runnerScope(id);

    return new RemoteBackground(app.runners.env(computer, there, scope), scope.id).dir();
}

/** A session on the computer, and a linked session started in its folder: they have one permission there. */
async function pair(): Promise<[source: ConversationId, linked: ConversationId]> {
    const source = (await app.commands.createSession(owner(app), { cwd: there, runner: computer }))
        .id;

    sessions.push(source);
    // Pi works for the owner in it: a linked session is started for them.
    await say(app, source, "hello");
    const { session: linked } = await app.linkedSessions.start(
        source,
        { message: "work on this", report: "none" },
        crypto.randomUUID(),
    );

    sessions.push(linked);
    assert.equal(
        app.runnerPermission(linked),
        app.runnerPermission(source),
        "a linked session in its source's folder has its source's permission",
    );
    folders.add(await tasksFolder(source));
    await until(
        async () => (await modelTexts(app, linked)).length >= 2 && !app.isBusy(linked),
        "the linked session's first answer",
    );

    return [source, linked];
}

const start = (id: ConversationId, command: string) =>
    app.background.start(id, { command, notify: false, requestedBy: owner(app).id });
const tasks = async (id: ConversationId) =>
    Object.values((await app.harness.snapshot(BackgroundDoc, id, context))?.items ?? {});
/** All that a task printed so far. */
const output = async (id: ConversationId, task: string) =>
    (await app.background.output(id, task))?.text;
const next = async (id: ConversationId) =>
    (await app.harness.snapshot(BackgroundDoc, id, context))?.nextAttemptId;

test("two sessions with one permission never give a task the same name", async () => {
    const [source, linked] = await pair();
    const first = await start(source, "printf 'of the source\\n'; sleep 30");
    const second = await start(linked, "printf 'of the linked one\\n'; sleep 30");

    assert.notEqual(second.id, first.id, "each task has a name of its own in their folder");
    assert.notEqual(second.pid, first.pid, "and a process of its own");
    await until(async () => (await output(source, first.id)) === "of the source\n", "its output");
    await until(
        async () => (await output(linked, second.id)) === "of the linked one\n",
        "the linked session's output",
    );

    // Started at the same moment, they still take turns at the one count.
    const more = await Promise.all(
        [source, linked, source, linked].map((id) => start(id, "sleep 30")),
    );
    const names = [first, second, ...more].map((task) => task.id);

    assert.equal(new Set(names).size, names.length, `no name twice: ${names.join(" ")}`);
    assert.equal(await next(source), await next(linked), "one count for both");

    // A session with a permission of its own counts on its own.
    const alone = (await app.commands.createSession(owner(app), { cwd: there, runner: computer }))
        .id;

    sessions.push(alone);
    folders.add(await tasksFolder(alone));
    assert.equal((await start(alone, "sleep 30")).id, "000001");
    assert.equal(await next(source), await next(linked), "and changes nothing for them");
});

test("a sweep leaves the files of the other session's tasks, and removes a file of no task", async () => {
    const [source, linked] = await pair();
    const folder = await tasksFolder(source);
    const started = [
        await start(source, "printf one"),
        await start(source, "printf two"),
        await start(linked, "printf three"),
    ];

    assert.equal(await tasksFolder(linked), folder, "one folder for both");
    await until(
        async () =>
            [...(await tasks(source)), ...(await tasks(linked))].filter(
                (task) => task.status === "exited",
            ).length === started.length,
        "every task to end",
    );

    // What a sweep takes for left behind: a file that no task has, once it is a minute old.
    const stray = join(folder, "fffffe.exit");
    const old = new Date(Date.now() - 120_000);

    writeFileSync(stray, "0\n");

    for (const name of readdirSync(folder)) {
        utimesSync(join(folder, name), old, old);
    }

    const kept = readdirSync(folder)
        .filter((name) => name !== "fffffe.exit")
        .sort();

    for (const task of started) {
        assert.ok(
            kept.some((name) => name.startsWith(`${task.id}.log.`)),
            `task ${task.id} has a log in ${kept.join(" ")}`,
        );
    }

    // A sweep the timer started may have read the folder before the files were old: the next one decides.
    await app.background.remoteSwept();
    await app.background.sweep();
    await app.background.remoteSwept();
    assert.equal(existsSync(stray), false, "the sweep ran: the file of no task is gone");
    assert.deepEqual(readdirSync(folder).sort(), kept, "each session's files are still there");
    assert.equal(await output(linked, started[2]!.id), "three");
    assert.equal(await output(source, started[1]!.id), "two");
});

test("a sweep leaves a task that the other session starts while it looks, whatever the computer's clock says", async (t) => {
    const [source, linked] = await pair();
    const folder = await tasksFolder(source);
    const link = app.runners.link(computer);
    const request = link.request.bind(link);
    let armed = false;
    let late: string | undefined;

    // As a sweep lists their folder, the linked session starts a task. Its files are two minutes old by this server's
    // clock: the computer's clock is that far behind.
    t.mock.method(link, "request", async (...args: Parameters<typeof request>) => {
        if (armed && args[0] === "opendir" && String(args[1].path) === folder) {
            armed = false;

            const task = await start(linked, "printf late");

            late = task.id;
            await until(
                async () =>
                    (await tasks(linked)).some(
                        (each) => each.id === task.id && each.status === "exited",
                    ),
                "the late task to end",
            );

            const old = new Date(Date.now() - 120_000);

            for (const name of readdirSync(folder)) {
                utimesSync(join(folder, name), old, old);
            }
        }

        return request(...args);
    });

    // No sweep is under way, and only a sweep lists the folder: neither session has a task yet.
    await app.background.remoteSwept();
    armed = true;
    await app.background.sweep();
    await app.background.remoteSwept();
    assert.equal(armed, false, "a sweep listed the folder");
    assert.ok(late !== undefined, "and the task started then");

    const left = readdirSync(folder);

    assert.ok(
        left.some((name) => name.startsWith(`${late}.log.`)),
        `the task's log is still there: ${left.join(" ")}`,
    );
    assert.equal(await output(linked, late), "late");
});

test("archiving one of them keeps the attached files while the other is not archived", async (t) => {
    const [source, linked] = await pair();
    const link = app.runners.link(computer);
    const { folder } = uploadsFolder(await link.info(), app.runnerScope(source).id);
    const file = join(folder, "notes.txt");

    folders.add(folder);
    mkdirSync(folder, { recursive: true });
    writeFileSync(file, "attached");

    const request = link.request.bind(link);
    const removed: string[] = [];

    t.mock.method(link, "request", (...args: Parameters<typeof request>) => {
        if (args[0] === "rm") {
            removed.push(String(args[1].path));
        }

        return request(...args);
    });
    await app.commands.updateSession(linked, owner(app), { archived: true });
    // The removal is not waited for: online, its request leaves before the next turn of the loop.
    await link.info();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(removed, [], "nothing is removed for the source, which is still there");
    assert.equal(existsSync(file), true);

    await app.commands.updateSession(source, owner(app), { archived: true });
    await until(() => !existsSync(folder), "the attached files to go with the last of them");
    assert.deepEqual(removed, [folder]);
});
