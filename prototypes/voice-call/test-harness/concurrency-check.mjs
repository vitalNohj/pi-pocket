// Check the real extension routes and run events in one test process. No listener, browser, or model provider.
import { cleanUp, lastText, newSession, openApp, owner, root, scriptedModel, until } from "../../../test/helpers.ts";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { extensionRoute } from "../../../src/server/http/extension-routes.ts";

const cap = Number(process.env.VCP_FORK_CAP ?? 3);
const fifo = process.env.VCP_QUEUE === "1";
const data = join(root, "data");
const ext = join(data, "extensions");
const log = join(data, "vcp-tasks.jsonl");
let app;
try {
    await mkdir(join(ext, "voice-call-proto"), { recursive: true });
    await cp(new URL("../ext/voice-call-proto.ts", import.meta.url), join(ext, "voice-call-proto.ts"));
    await cp(new URL("../ext/merge-gate.ts", import.meta.url), join(ext, "merge-gate.ts"));
    await writeFile(join(ext, "voice-call-proto", "index.js"), "export default function () {}\n");
    app = await openApp(scriptedModel(async (ctx) => {
        const delay = Number(/\[(\d+)\]/.exec(lastText(ctx).text)?.[1] ?? 0);
        await sleep(delay);
        return fauxAssistantMessage("Done.");
    }), data);
    const user = owner(app);
    await app.setExtensionEnabled(user, "voice-call-proto.ts", true);
    assert.equal(app.loader.list().find((row) => row.file === "voice-call-proto.ts")?.error, undefined);

    async function api(route, body) {
        const request = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
        request.method = body === undefined ? "GET" : "POST";
        request.headers = { "x-pocket": "1", "content-type": "application/json" };
        const response = new EventEmitter();
        response.writeHead = (code) => { response.statusCode = code; return response; };
        response.setHeader = () => {};
        response.end = (text) => { response.writableFinished = true; response.body = text; };
        const url = new URL(`http://test.invalid/api/x/voice-call-proto/${route}`);
        await extensionRoute({ app, user, request, response, url }, url.pathname.split("/").slice(3));
        assert.equal(response.statusCode, 200, response.body);
        return JSON.parse(response.body || "{}");
    }

    const session = await newSession(app);
    await api("call", { session, active: true });
    // Each task names its own topic: the same words would make them follow-ups of one work item (see routeTask).
    const TOPICS = ["Refactor billing", "Translate login", "Speed up search", "Resize uploads", "Compress exports",
        "Recolor charts", "Batch emails", "Darken themes", "Encrypt backups", "Paginate reports"];
    let asked = 0;
    async function ask(wait) {
        const topic = TOPICS[asked++ % TOPICS.length];
        const { taskId } = await api("tool", {
            session, name: "do_task", args: JSON.stringify({ task: `${topic}. [${wait}]`, where: "new_side_task" }),
        });
        assert.ok(taskId);
        return taskId;
    }
    const ids = [];
    for (const wait of [1500, 175, 210, 190, 175, 200, 165, 210]) {
        ids.push(await ask(cap === 0 ? 20 : wait));
    }

    async function advance() {
        const { ids: ready } = await api("task-ready");
        for (const id of ready) {
            const { action, session: parent, marker } = await api("task-claim", { id });
            assert.ok(action);
            assert.equal(parent, session);
            assert.deepEqual(await api("task-claim", { id }), {}, "Another tab cannot claim the same task");
            if (action.fork && process.env.VCP_CHECK_FRESH === "1") {
                await api(`fresh/${parent}`, { message: action.fork.task, kind: "task", dispatchId: id });
            } else if (action.fork) {
                const { id: fork } = await app.commands.fork(parent, user, {});
                await api("fork-track", { session, fork, kind: "task", task: action.fork.task, dispatchId: id });
                await app.commands.submit(fork, user, { text: marker + action.fork.task, requestId: id });
            } else {
                await app.commands.submit(action.sendTo, user, { ...action.send, text: marker + action.send.text, requestId: id });
            }
        }
        const raw = await readFile(log, "utf8");
        return raw.split("\n").slice(0, -1).map(JSON.parse).filter((r) => r.event === "ended");
    }
    async function finish(count) {
        let ended;
        await until(async () => {
            ended = await advance();
            return ended.length === count;
        }, `${count} completed tasks`, 10_000);
        return ended;
    }
    const ended = await finish(ids.length);
    const rows = ids.map((id) => {
        const found = ended.filter((r) => r.id === id);
        assert.equal(found.length, 1);
        assert.equal(found[0].outcome, "done");
        assert.ok(found[0].startedAt >= found[0].askedAt);
        return found[0];
    });
    const peak = Math.max(...rows.map((r) => rows.filter((other) => other.startedAt <= r.startedAt && r.startedAt < other.endedAt).length));
    assert.equal(peak, cap || 1);
    const savedSides = async () => (await api(`forks?session=${session}`)).length;
    assert.equal(await savedSides(), cap);
    if (cap === 0) {
        assert.ok(rows.every((row) => row.session === session));
        assert.deepEqual(ended.map((row) => row.id), ids);
    } else if (fifo) {
        assert.ok(rows.slice(cap).every((row) => row.session !== rows[0].session));
        assert.deepEqual(rows.slice(cap).map((row) => row.startedAt), rows.slice(cap).map((row) => row.startedAt).sort((a, b) => a - b));
    } else {
        assert.equal(rows[cap].session, rows[0].session);
    }
    const max = Number(process.env.VCP_MAX_SIDE_SESSIONS ?? cap);
    if (cap > 0 && max > cap) {
        await ask(5);
        const [last] = (await finish(ids.length + 1)).slice(-1);
        assert.equal(last.outcome, "done");
        assert.equal(await savedSides(), fifo ? cap : cap + 1);
    }
    console.log(JSON.stringify({ cap, arm: fifo ? "fifo" : "least", peak, completed: rows.length, saved: await savedSides() }));

    if (process.env.VCP_TYPECHECK === "1") {
        const { execFileSync } = await import("node:child_process");
        execFileSync("/home/nohj/pi-pocket/node_modules/.bin/tsc", ["--noEmit", "-p", "tsconfig.json"], { cwd: ext, stdio: "inherit" });
        console.log("Drop-in TypeScript check passed.");
    }
} finally {
    await app?.close();
    cleanUp();
}
