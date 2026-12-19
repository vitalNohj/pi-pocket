// Quiesce on another computer (`linked-sessions.ts` `quiesce`), with a real app, runner, and pi-env: a background
// command there stops and the read says so; with the computer offline the stop is owed, the read is not quiet and says
// why, and the stop lands when the computer is back, also after a server restart in between; a start the computer had
// not taken when the fence came is never sent.
import { linkInProcess } from "../src/server/runner-link/secure-link.ts";
import {
    addPerson,
    type App,
    cleanUp,
    context,
    lastText,
    openApp,
    owner,
    root,
    say,
    scriptedModel,
    until,
} from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai/providers/faux";
import type { ConversationId } from "@earendil-works/pi-durable";
import { Runner, type RunnerOptions } from "../packages/runner/src/runner.ts";
import { BackgroundDoc } from "../src/server/docs.ts";
import { FENCED } from "../src/server/errors.ts";
import type { LinkedSessionsApi } from "../src/server/host.ts";
import { createHandler } from "../src/server/http.ts";

const there = join(root, "quiesce-computer");
const data = join(root, "quiesce-runner-data");
let app: App;
let server: Server;
let runner: Runner;
let computer: string;
/** While true, the server refuses the runner's connection: the computer stays offline, its tasks run on. */
let refuse = false;
const pids = new Set<number>();
const model = scriptedModel((request) =>
    fauxAssistantMessage([fauxText(`echo: ${lastText(request as never).text}`)]),
);

async function open(): Promise<void> {
    app = await openApp(model, data);
    app.background.timing.grace = 300;
    app.background.timing.starting = 300;
    app.config.lastModel = { provider: "faux", modelId: "faux-1", thinkingLevel: "off" };
    server.removeAllListeners("request");
    server.on(
        "request",
        createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }),
    );
}

before(async () => {
    mkdirSync(there);
    server = createServer();
    server.on("upgrade", (request, socket, head) => {
        if (refuse || !app.runners.upgrade(request, socket, head)) {
            socket.destroy();
        }
    });
    await open();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const linked = linkInProcess(
        (request) => app.runners.redeem(request),
        app.runners.makeCode("Helper computer", owner(app).id).code,
    );

    computer = linked.id;
    const options: RunnerOptions = {
        link: { server: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, ...linked },
        version: "test",
        cwd: there,
        retryMs: [200],
    };

    runner = new Runner(options);
    runner.start();
    await app.runners.link(computer).whenOnline();
});

after(async () => {
    refuse = false;
    await runner?.stop();

    for (const pid of pids) {
        if (living(pid)) {
            process.kill(pid, "SIGKILL");
        }
    }

    await app?.close();
    server?.closeAllConnections();
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    cleanUp();
});

function living(pid: number): boolean {
    try {
        process.kill(pid, 0);

        return (
            process.platform !== "linux" ||
            !/[)] [ZX] /.test(readFileSync(`/proc/${pid}/stat`, "utf8"))
        );
    } catch {
        return false;
    }
}

const api = (): LinkedSessionsApi =>
    app.linkedSessions.forExtension(() => false, "helper-runner.ts", true);

/** A lead on the computer, and its helper there, which answered its first message. */
async function team() {
    const { id: lead } = await app.commands.createSession(owner(app), {
        cwd: there,
        runner: computer,
    });

    await app.commands.configure(lead, owner(app), {
        model: { provider: "faux", modelId: "faux-1" },
        thinkingLevel: "off",
    });
    await say(app, lead, "hello");
    const started = await api().start(lead, { message: "a task" }, crypto.randomUUID());

    assert.equal(app.runnerOf(started.session), computer);
    await until(() => !app.isBusy(started.session), "the helper's first answer");

    return { lead, ...started };
}

async function forever(id: ConversationId) {
    const item = await app.background.start(id, {
        command: "exec tail -f /dev/null",
        notify: true,
        requestedBy: owner(app).id,
        quietMinutes: 0,
    });

    pids.add(item.pid);
    assert.equal(living(item.pid), true);

    return item;
}

async function offline(): Promise<void> {
    refuse = true;
    runner.drop();
    await until(() => !app.runners.link(computer).online, "the computer offline");
}

async function online(): Promise<void> {
    refuse = false;
    await app.runners.link(computer).whenOnline();
}

test("a background command on the computer stops, and the read says nothing runs there", async () => {
    const { lead, session, address } = await team();
    const item = await forever(session);

    assert.deepEqual((await api().quiescence!(lead, { to: address })).background, { running: 1 });
    const now = await api().quiesce!(lead, { to: address }, "quiesce");

    assert.deepEqual(now.background, { running: 0 });
    assert.deepEqual(now.computer, { remote: true, online: true, name: "Helper computer" });
    assert.equal(now.quiet, true);
    assert.equal(living(item.pid), false);
});

test("offline, the stop is owed and not quiet; it lands when the computer is back, also after a restart", async () => {
    const { lead, session, address } = await team();
    const item = await forever(session);

    await offline();
    const owed = await api().quiesce!(lead, { to: address, timeoutMs: 1000 }, "quiesce");

    assert.equal(owed.fenced, true);
    assert.equal(owed.quiet, false);
    assert.equal(owed.stopOwed, true);
    assert.deepEqual(owed.background, { running: 1 });
    assert.deepEqual(owed.computer, { remote: true, online: false, name: "Helper computer" });
    assert.match(owed.unconfirmed ?? "", /Helper computer is offline/);
    assert.equal(living(item.pid), true, "the computer has not had the stop");
    // Lifted now, the owed stop could hit work started after the lift.
    await assert.rejects(api().lift!(lead, { to: address }, "early lift"), {
        status: 409,
        message: /stops have not all landed/,
    });

    // A restart while it is offline keeps what is owed.
    await app.close();
    await open();
    const kept = await api().quiescence!(lead, { to: address });

    assert.equal(kept.fenced, true);
    assert.equal(kept.stopOwed, true);
    assert.equal(kept.quiet, false);

    await online();
    await until(
        async () => (await api().quiescence!(lead, { to: address })).quiet,
        "quiet",
        20_000,
    );
    assert.equal(living(item.pid), false);
    const stored = (await app.harness.snapshot(BackgroundDoc, session, context))?.items[item.id];

    assert.equal(stored?.status, "stopped");
    assert.equal(app.sessionMeta(session)?.linkedFence?.stopping, undefined);
});

test("a crash after the fence but before any stop was marked still stops it after the restart", async () => {
    const { lead, session, address } = await team();
    const item = await forever(session);

    await offline();
    // What a crash right after the fence's commit leaves: the fence and its owed stops, no abort mark yet.
    await app.commit(async (tx) => {
        const meta = (await app.sessionsIn(tx)).items[String(session)]!;

        meta.linkedFence = { id: "crash", at: app.now(), by: owner(app).id, stopping: true };
    }, context);
    await app.close();
    await open();

    const owed = await api().quiescence!(lead, { to: address });

    assert.equal(owed.stopOwed, true);
    assert.equal(owed.quiet, false);
    assert.equal(living(item.pid), true);

    await online();
    await until(
        async () => (await api().quiescence!(lead, { to: address })).quiet,
        "quiet",
        20_000,
    );
    assert.equal(living(item.pid), false);
    assert.equal(app.sessionMeta(session)?.linkedFence?.stopping, undefined);
});

test("the read of an online computer that does not answer keeps to timeoutMs", async () => {
    const { lead, address, session } = await team();
    const item = await forever(session);

    // An ended task the computer must be asked about, and a computer that never answers.
    await app.background.stop(session, item.id, "pi");
    await until(() => !living(item.pid), "the command ended");
    const link = app.runners.link(computer);
    const tasks = link.taskList.bind(link);

    link.taskList = () => new Promise(() => {});

    try {
        const started = Date.now();
        const read = await api().quiesce!(lead, { to: address, timeoutMs: 500 }, "slow");

        assert.ok(Date.now() - started < 3_000, `took ${Date.now() - started} ms`);
        assert.equal(read.quiet, false);
        assert.match(read.unconfirmed ?? "", /did not say what runs there|did not finish/);
    } finally {
        link.taskList = tasks;
    }
});

test("a drop-in starts a helper on another computer only once its owner lets helpers start there", async () => {
    const { id: lead } = await app.commands.createSession(owner(app), {}, { otherComputers: true });

    await app.commands.configure(lead, owner(app), {
        model: { provider: "faux", modelId: "faux-1" },
        thinkingLevel: "off",
    });
    await say(app, lead, "hello");
    const request = { message: "a task", computer: "Helper computer", cwd: there };

    // Off by default, and the refusal names the rule.
    assert.equal(app.runners.stored(computer)?.settings?.helpers, undefined);
    await assert.rejects(api().start(lead, request, "off"), /Let sessions start helpers here/);
    assert.equal(await api().find!(lead, "off"), undefined);
    // A built-in module keeps the person's switch alone.
    const builtIn = app.linkedSessions.forExtension(() => false, "agent-teams.ts");
    const placed = await builtIn.start(lead, request, "built-in");

    assert.equal(app.runnerOf(placed.session), computer);

    app.config.setComputerSettings(computer, { helpers: true });
    const helper = await api().start(lead, request, "on");

    assert.equal(app.runnerOf(helper.session), computer);

    // The source's owner counts, not whoever steers it: a guest's session, steered by the one in charge of the computer,
    // starts no helper there, and the refusal names the rule.
    const { user: guest } = await addPerson(app, "Guest", "guest");
    const { id: theirs } = await app.commands.createSession(guest, {}, { otherComputers: true });

    await app.commands.configure(theirs, owner(app), {
        model: { provider: "faux", modelId: "faux-1" },
        thinkingLevel: "off",
    });
    await say(app, theirs, "hello");
    assert.equal(app.runners.stored(computer)?.createdBy, owner(app).id);
    await assert.rejects(
        api().start(theirs, request, "guest"),
        /only for a session whose owner may start sessions there/,
    );
    assert.equal(await api().find!(theirs, "guest"), undefined);

    // Turned off while a start waits (its folder's approval): the commit that would make it asks again.
    const approveFrom = app.approveFrom.bind(app);

    app.approveFrom = async (...args: Parameters<typeof approveFrom>) => {
        app.config.setComputerSettings(computer, { helpers: false });

        return approveFrom(...args);
    };

    try {
        await assert.rejects(
            api().start(lead, request, "turned off"),
            /Let sessions start helpers here/,
        );
    } finally {
        app.approveFrom = approveFrom;
    }

    assert.equal(await api().find!(lead, "turned off"), undefined);
    app.config.setComputerSettings(computer, { helpers: false });
    assert.equal(app.runners.stored(computer)?.settings?.helpers, undefined);

    for (const [to, key] of [
        [placed.address, "q-built-in"],
        [helper.address, "q-on"],
    ] as const) {
        await until(
            async () => !app.isBusy((await api().find!(lead, key.slice(2)))!.session),
            "idle",
        );
        assert.equal((await api().quiesce!(lead, { to }, key)).quiet, true);
    }
});

test("a start the computer had not taken when the fence came is never sent", async () => {
    const { lead, session, address } = await team();

    await offline();
    const starting = app.background.start(session, {
        command: "exec tail -f /dev/null",
        notify: false,
        requestedBy: owner(app).id,
    });

    starting.catch(() => {});
    const quiesced = await api().quiesce!(lead, { to: address, timeoutMs: 500 }, "quiesce");

    assert.equal(quiesced.fenced, true);
    await online();
    await assert.rejects(starting, (error: Error) =>
        [FENCED, "The task was stopped before it started."].includes(error.message),
    );
    await until(
        async () => (await api().quiescence!(lead, { to: address })).quiet,
        "quiet",
        20_000,
    );
    assert.deepEqual(
        (await app.runners.link(computer).taskList(app.runnerScope(session))).filter(
            (task) => task.ended !== true,
        ),
        [],
    );
});
