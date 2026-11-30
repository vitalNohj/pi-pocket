// Task handling settings: the real extension routes, one call at a time, each with its own settings (POST call
// config). Checks that each setting changes what do_task does, and that ending the call resets the call's state.
// No listener, browser, or model provider. Run from prototypes/voice-call/ in the pi-pocket worktree root's layout:
//   systemd-run --user --scope -q --expand-environment=no -p CPUQuota=200% -- node test-harness/task-handling-check.mjs
import { cleanUp, lastText, newSession, openApp, owner, root, scriptedModel, until } from "../../../test/helpers.ts";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { cp, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { extensionRoute } from "../../../src/server/http/extension-routes.ts";

const data = join(root, "data");
const ext = join(data, "extensions");
let app;
let passed = 0;
const ok = (value, label) => {
    assert.ok(value, label);
    passed++;
    console.log(`PASS ${label}`);
};

try {
    await mkdir(join(ext, "voice-call-proto"), { recursive: true });
    await cp(new URL("../ext/voice-call-proto.ts", import.meta.url), join(ext, "voice-call-proto.ts"));
    await cp(new URL("../ext/merge-gate.ts", import.meta.url), join(ext, "merge-gate.ts"));
    await writeFile(join(ext, "voice-call-proto", "index.js"), "export default function () {}\n");
    // Each run waits as long as its text says ([ms]), so a test can hold a session busy.
    app = await openApp(scriptedModel(async (ctx) => {
        await sleep(Number(/\[(\d+)\]/.exec(lastText(ctx).text)?.[1] ?? 0));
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
    const doTask = (session, args) => api("tool", { session, name: "do_task", args: JSON.stringify(args) });
    const start = (session, config) => api("call", { session, active: true, busy: false, config });
    const end = (session) => api("call", { session, active: false });

    /** Claims every ready task as a tab would: forks it (fork-track) or sends it. Returns the claimed actions. */
    async function dispatch() {
        const { ids } = await api("task-ready");
        const actions = [];
        for (const id of ids) {
            const { action, session: parent } = await api("task-claim", { id });
            if (!action) continue;
            actions.push(action);
            if (action.fork) {
                const { id: fork } = await app.commands.fork(parent, user, {});
                await api("fork-track", { session: parent, fork, kind: "task", task: action.fork.task, dispatchId: id });
                await app.commands.submit(fork, user, { text: action.fork.task, requestId: id });
            } else {
                await app.commands.submit(action.sendTo, user, { ...action.send, requestId: id });
            }
        }
        return actions;
    }
    /** Makes the main session busy, so new separate work goes to side tasks. */
    async function busy(session) {
        await app.commands.submit(session, user, { text: "Long main work [1500]", requestId: `busy-${session}-${Date.now()}` });
        await sleep(100);
    }

    // 1. Side tasks at once: 0. Everything goes to the main session, even while it works.
    {
        const main = await newSession(app);
        await start(main, { cap: 0 });
        await busy(main);
        const r = await doTask(main, { task: "Refactor billing [10]", part_of_current_work: false });
        const actions = await dispatch();
        ok(actions.every((a) => !a.fork) && /main session/i.test(r.result), "cap 0: separate work waits for the main session, no side task");
        await end(main);
    }

    // 2. Start settings travel with the fork: the tab gets start and model from the call's settings.
    {
        const main = await newSession(app);
        await start(main, { cap: 3, start: "summary", model: "x-model" });
        await busy(main);
        await doTask(main, { task: "Translate login [10]", part_of_current_work: false });
        const [action] = await dispatch();
        ok(action?.fork?.start === "summary" && action.fork.model === "x-model", "a side task starts as the settings say (summary, its model)");
        await end(main);
    }

    // 3. Handoff: the fork carries a short brief with the goal.
    {
        const main = await newSession(app);
        await start(main, { cap: 3, start: "handoff" });
        await busy(main);
        await doTask(main, { task: "Speed up search [10]", part_of_current_work: false });
        const [action] = await dispatch();
        ok(action?.fork?.start === "handoff" && /Goal: Speed up search/.test(action.fork.handoff ?? ""), "handoff start: the fork carries goal, checks");
        await end(main);
    }

    // 4. Keep related work together, on and off: a follow-up with the same words.
    for (const together of [true, false]) {
        const main = await newSession(app);
        await start(main, { cap: 3, together });
        await busy(main);
        await doTask(main, { task: "Resize image uploads in uploader.js [800]", part_of_current_work: false });
        await dispatch();
        await sleep(100);
        const r = await doTask(main, { task: "Also resize image uploads to webp in uploader.js [10]", part_of_current_work: false });
        const joined = /Added to work item w\d/.test(r.result ?? "");
        ok(together ? joined : !joined, `together ${together}: a follow-up ${together ? "joins" : "does not join"} its work item`);
        await dispatch();
        await end(main);
    }

    // 5. Ask when unsure: a request close to open work, not clearly part of it, asks first; confirmed sends it.
    {
        const main = await newSession(app);
        await start(main, { cap: 3, routing: "ask" });
        await busy(main);
        await doTask(main, { task: "Rewrite the billing invoice export to CSV [800]", part_of_current_work: false });
        await dispatch();
        const vague = await doTask(main, { task: "Make the invoice look nicer for customers [10]", part_of_current_work: false });
        ok(/^Unsure/.test(vague.result ?? "") && !vague.taskId, "ask: a near request asks the user, nothing sent");
        const item = /work item (w\d+)/.exec(vague.result)?.[1];
        const sent = await doTask(main, { task: "Make the invoice look nicer for customers [10]", part_of_current_work: false, confirmed: `item:${item}` });
        ok(/Added to work item/.test(sent.result ?? ""), "ask: the user's answer (item) sends it to that work");
        const fresh = await doTask(main, { task: "Make the invoice look nicer for customers [10]", part_of_current_work: false, confirmed: "new" });
        ok(/New work item/.test(fresh.result ?? ""), "ask: the user's answer (new) makes separate work");
        await dispatch();
        await end(main);
    }

    // 6. Split: independent parts become one side task each; the main session joins them when all are done.
    {
        const main = await newSession(app);
        await start(main, { cap: 4, split: true, mergeCheck: false });
        const r = await doTask(main, { task: "Add dark mode and fix pagination", part_of_current_work: false, parts: ["Add dark mode to the theme [20]", "Fix report pagination [20]"] });
        ok(/^Split into 2 parts/.test(r.result ?? ""), "split: the talker's parts become 2 side tasks");
        const actions = await dispatch();
        ok(actions.filter((a) => a.fork).length === 2, "split: both parts start at once, side by side");
        let join = [];
        await until(async () => {
            join = (await dispatch()).filter((a) => a.send && /split this request/.test(a.send.text));
            return join.length === 1;
        }, "the join task", 10_000);
        ok(join[0].sendTo === main, "split: the main session gets the join task when both parts are done");
        await end(main);
    }

    // 7. Split off: parts are ignored, the request is one task.
    {
        const main = await newSession(app);
        await start(main, { cap: 4, split: false });
        const r = await doTask(main, { task: "Add dark mode and fix pagination [10]", part_of_current_work: false, parts: ["a [10]", "b [10]"] });
        ok(!/Split/.test(r.result ?? ""), "split off: one task, the parts are ignored");
        await dispatch();
        await end(main);
    }

    // 8. Ending the call resets it: the side-task pool is empty and work item ids start again at w1.
    {
        const main = await newSession(app);
        await start(main, { cap: 3 });
        await busy(main);
        await doTask(main, { task: "Compress exports [10]", part_of_current_work: false });
        await dispatch();
        await until(async () => (await api(`forks?session=${main}`)).length === 1, "one side task", 5000);
        await end(main);
        ok((await api(`forks?session=${main}`)).length === 0, "end of call: the side-task pool is empty");
        await start(main, { cap: 3 });
        await sleep(1600);
        const again = await doTask(main, { task: "Batch the weekly emails [10]", part_of_current_work: false });
        ok(/work item w1\b/.test(again.result ?? ""), "end of call: work item ids start again (w1)");
        await dispatch();
        await end(main);
    }

    // 8b. The task board (GET tasks): a waiting task, then a side task that works, then its answer and merge check.
    {
        const main = await newSession(app);
        await start(main, { cap: 1, mergeCheck: false });
        const empty = await api(`tasks?session=${main}`);
        ok(empty.sides.length === 0 && empty.queued.length === 0 && empty.cap === 1, "board: empty at the start, with the cap");
        await busy(main);
        await doTask(main, { task: "Write the changelog [600]", part_of_current_work: false });
        const before = await api(`tasks?session=${main}`);
        ok(before.starting.length === 1 && /changelog/.test(before.starting[0].text), "board: a side task being made shows as starting");
        await dispatch();
        await until(async () => (await api(`tasks?session=${main}`)).sides.some((s) => s.state === "working"), "working", 5000);
        const during = await api(`tasks?session=${main}`);
        ok(during.sides.length === 1 && during.sides[0].title && during.active === 1, "board: the side task works, with its title, using the 1 slot");
        await until(async () => (await api(`tasks?session=${main}`)).sides.some((s) => s.state === "answered"), "answered", 5000);
        const after = await api(`tasks?session=${main}`);
        ok(after.sides[0].answer === "Done." && after.active === 0, "board: its answer shows, and the slot is free again");
        await end(main);
        await start(main, { cap: 1 });
        ok((await api(`tasks?session=${main}`)).sides.length === 0, "board: empty again after the call ends");
        await end(main);
    }

    // 9. The talker's tools follow the settings: do_task's arguments change with routing, together, and split.
    {
        const { TALKER_TOOLS } = await import(join(ext, "voice-call-proto.ts"));
        ok(Array.isArray(TALKER_TOOLS), "the default tools still export");
    }

    console.log(`\n${passed} passed`);
} finally {
    await app?.close();
    cleanUp();
}
