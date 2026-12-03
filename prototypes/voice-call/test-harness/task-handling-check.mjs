// Task handling settings and session-owned work: the real extension routes, with scripted workers and a temporary
// Pi Pocket data directory. Hang-up resets the call's settings, not the work. No listener, browser, or real provider.
// Run from prototypes/voice-call/ in the pi-pocket worktree root's layout:
//   systemd-run --user --scope -q --expand-environment=no -p CPUQuota=200% -- node test-harness/task-handling-check.mjs
import { cleanUp, lastText, newSession, openApp, owner, root, scriptedModel, until } from "../../../test/helpers.ts";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { EventEmitter } from "node:events";
import { cp, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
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
    const reports = [];
    const workerEnds = [];
    app.events.on("message.sent", (event) => { if (event.via === "voice call") reports.push(event); });
    app.events.on("run.ended", (event) => workerEnds.push(event.conversationId));
    await app.setExtensionEnabled(user, "voice-call-proto.ts", true);
    assert.equal(app.loader.list().find((row) => row.file === "voice-call-proto.ts")?.error, undefined);

    async function api(route, body, status = 200) {
        const request = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
        request.method = body === undefined ? "GET" : "POST";
        request.headers = { "x-pocket": "1", "content-type": "application/json" };
        const response = new EventEmitter();
        response.writeHead = (code) => { response.statusCode = code; return response; };
        response.setHeader = () => {};
        response.end = (text) => { response.writableFinished = true; response.body = text; };
        const url = new URL(`http://test.invalid/api/x/voice-call-proto/${route}`);
        await extensionRoute({ app, user, request, response, url }, url.pathname.split("/").slice(3));
        assert.equal(response.statusCode, status, response.body);
        return JSON.parse(response.body || "{}");
    }
    const links = new Map();
    const doTask = (session, args, request = {}, status = 200) => api("tool", {
        session, name: "do_task", args: JSON.stringify(args), key: links.get(session), ...request,
    }, status);
    let source;
    const start = (session, config) => {
        source = session;
        const key = crypto.randomUUID();
        links.set(session, key);
        return api("call", { session, active: true, busy: false, config, key });
    };
    const end = (session) => api("call", { session, active: false, key: links.get(session) });

    /** Claims every ready task as a tab would: forks it (fork-track) or sends it. Returns the claimed actions. */
    async function dispatch() {
        const { ids } = await api(`task-ready?session=${source}`);
        const actions = [];
        for (const id of ids) {
            const { action, session: parent, marker } = await api("task-claim", { id });
            if (!action) continue;
            actions.push(action);
            if (action.fork) {
                const { id: fork } = await app.commands.fork(parent, user, {});
                await api("fork-track", { session: parent, fork, kind: "task", task: action.fork.task, dispatchId: id });
                await app.commands.submit(fork, user, { text: marker + action.fork.task, requestId: id });
            } else {
                await app.commands.submit(action.sendTo, user, { ...action.send, text: marker + action.send.text, requestId: id });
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

    // 6. Ready parts run together. A dependent step waits, then uses its prerequisite's worker and branch.
    {
        const main = await newSession(app);
        await start(main, { cap: 2, split: true, mergeCheck: false });
        const plan = [
            { task: "Add dark mode to the theme [650]", after: [] },
            { task: "Fix report pagination [20]", after: [] },
            { task: "Test the theme [600]", after: [1] },
        ];
        const args = { task: "Update the theme and pagination", part_of_current_work: false, plan };
        const request = { requestId: `vcp-${crypto.randomUUID()}` };
        const r = await doTask(main, args, request);
        ok(r.receipt === "I queued 3 steps. One step waits for earlier work." && r.taskIds.length === 3, "plan: one receipt says what was queued, not what started");
        assert.deepEqual(await doTask(main, args, request), r);
        const first = await dispatch();
        ok(first.filter((a) => a.fork).length === 2, "plan: both roots are admitted, without dispatching the dependent step or replaying the request");
        await end(main);
        await sleep(120);
        assert.deepEqual(await dispatch(), [], "the fast root cannot release a step that needs the slow root");
        let next;
        await until(async () => {
            [next] = await dispatch();
            return Boolean(next);
        }, "the dependent task after hang-up", 5000);
        const { sides } = await api(`tasks?session=${main}`);
        assert.deepEqual({ target: next.sendTo, text: next.send?.text }, {
            target: sides.find((side) => side.items.some((item) => item.id === "w1"))?.id, text: "🎙️ Test the theme [600]",
        });
        ok(true, "plan: the dependent step runs on the prerequisite's worker even after hang-up");
        await until(async () => reports.some((r) => r.conversationId === main), "one plan report in the owning session", 5000);
        const result = reports.filter((r) => r.conversationId === main);
        ok(result.length === 1 && /All 3 plan steps finished/.test(result[0].text) && /Do not .*merge/.test(result[0].text),
            "plan: one session prompt reports the result, without ordering a merge");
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

    // 8. The same worker and work item are available in the next call, including once the worker has finished.
    {
        const main = await newSession(app);
        await start(main, { cap: 3, mergeCheck: false });
        await busy(main);
        const original = await doTask(main, { task: "Compress exports [500]", part_of_current_work: false });
        await dispatch();
        const [worker] = await api(`forks?session=${main}`);
        await end(main);
        await until(async () => reports.some((r) => r.conversationId === main), "side task reports after hang-up", 5000);
        ok(reports.filter((r) => r.conversationId === main).length === 1, "hang-up: the finished worker reports once to the owning session");
        await start(main, { cap: 1, mergeCheck: false });
        const invalid = await doTask(main, { task: "Add a test", work_item: "w99", part_of_current_work: true });
        assert.match(invalid.result, /^Not queued/);
        const follow = await doTask(main, { task: "Add a test", work_item: original.workItem, part_of_current_work: true });
        const [action] = await dispatch();
        ok(follow.workItem === original.workItem && follow.receipt === "I queued the follow-up for the same task." && action?.sendTo === worker.id,
            "rejoin: a named follow-up uses the original work item and worker, not a new one");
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
        const rejoined = await api(`tasks?session=${main}`);
        ok(rejoined.cap === 1 && rejoined.sides[0]?.id === after.sides[0].id, "board: work stays, and the new call can set its own cap");
        await end(main);
    }

    // 9. An invalid plan, an explicit no-start and a blocked prerequisite must not dispatch work.
    {
        const main = await newSession(app);
        await start(main, { cap: 2, split: true, mergeCheck: true });
        const args = { task: "Document releases", part_of_current_work: false };
        const invalid = await doTask(main, { ...args, plan: [{ task: "First", after: [2] }, { task: "Second", after: [] }] });
        assert.match(invalid.result, /^Not queued/);
        const pin = await doTask(main, args, { transcript: "Pin the release task without starting it" });
        assert.match(pin.result, /^Not queued/);
        ok((await api(`task-ready?session=${main}`)).ids.length === 0, "invalid dependencies and bookmark-only speech admit nothing");
        await doTask(main, { ...args, plan: [{ task: "Read the release notes [100]", after: [] }, { task: "Update the release page", after: [1] }] });
        assert.equal((await dispatch()).length, 1);
        await end(main);
        await until(async () => reports.some((r) => r.conversationId === main), "blocked plan report", 5000);
        const report = reports.find((r) => r.conversationId === main);
        ok(/Not started: a prerequisite/.test(report.text) && (await dispatch()).length === 0,
            "the gate failing to verify a prerequisite blocks its dependent step");
    }

    // 10. An unrelated turn can run after the claim and before the actual submission.
    {
        const main = await newSession(app);
        await start(main, { cap: 1, split: true, mergeCheck: false });
        const r = await doTask(main, {
            task: "Prepare and check the notes", plan: [{ task: "Prepare the notes", after: [] }, { task: "Check the notes", after: [1] }],
        });
        const [id] = r.taskIds;
        const { action, marker } = await api("task-claim", { id });
        const { id: fork } = await app.commands.fork(main, user, {});
        await api("fork-track", { session: main, fork, kind: "task", task: action.fork.task, dispatchId: id });
        await app.commands.submit(fork, user, { text: "An unrelated manual turn", requestId: "manual-before-voice" });
        await until(() => workerEnds.includes(fork), "the unrelated turn ends", 5000);
        assert.deepEqual((await api(`task-ready?session=${main}`)).ids, []);
        assert.equal((await api(`tasks?session=${main}`)).sides[0]?.answer, null);
        await app.commands.submit(fork, user, { text: marker + action.fork.task, requestId: id });
        await until(async () => (await api(`task-ready?session=${main}`)).ids.includes(r.taskIds[1]), "the actual voice submission releases the next step", 5000);
        ok((await dispatch())[0]?.sendTo === fork, "only the actual submitted voice input releases its dependent step");
        await end(main);
        await until(() => reports.some((r) => r.conversationId === main), "the correctly attributed plan reports", 5000);
    }

    // 11. Work can finish in the gap between the browser stopping and its unlink reaching the server.
    for (const seen of [true, false]) {
        const main = await newSession(app);
        await start(main, { cap: 1, mergeCheck: false });
        const r = await doTask(main, { task: "Write a changelog", where: "new_side_task" });
        await dispatch();
        await until(async () => (await api(`tasks?session=${main}`)).sides.some((s) => s.state === "answered"), "the worker's result reached the active call link", 5000);
        assert.equal(reports.filter((r) => r.conversationId === main).length, 0);
        await api("result-seen", { id: r.taskId, key: seen ? links.get(main) : "old-link" });
        await end(main);
        if (seen) {
            await sleep(150);
            ok(reports.filter((r) => r.conversationId === main).length === 0, "a live call that sees a result does not get a duplicate session prompt");
        } else {
            await until(() => reports.some((r) => r.conversationId === main), "unseen result delivered on unlink", 5000);
            await end(main);
            ok(reports.filter((r) => r.conversationId === main).length === 1, "hang-up flushes the unseen result once; a stale link cannot acknowledge it");
        }
        await doTask(main, { task: "Late submission" }, {}, 409);
    }

    // 12. A merge check tests one snapshot. A new run cannot leave its old gate ready or release a dependent step.
    {
        const repo = join(root, "merge-fixture");
        const git = (cwd, ...args) => promisify(execFile)("git", ["-C", cwd, "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", ...args]);
        await mkdir(repo);
        // The fixture's test is only a delay. It leaves time to start a different run during the check.
        await writeFile(join(repo, "package.json"), JSON.stringify({ scripts: { test: 'node -e "setTimeout(() => {}, 1300)"' } }));
        await git(repo, "init", "-b", "main");
        const commit = (from, message) => git(from, "-c", "user.name=Voice test", "-c", "user.email=voice@localhost", "commit", "-m", message);
        await git(repo, "add", ".");
        await commit(repo, "Test fixture");
        const main = await newSession(app, repo);
        await start(main, { cap: 1, split: true, mergeCheck: true });
        const r = await doTask(main, {
            task: "Add and review the note", plan: [{ task: "Add the note", after: [] }, { task: "Review the note", after: [1] }],
        });
        const [id] = r.taskIds;
        const { action, marker } = await api("task-claim", { id });
        const { id: fork } = await app.commands.fork(main, user, { place: { worktree: true } });
        const cwd = app.cwdOf(fork);
        await writeFile(join(cwd, "note.txt"), "First result\n");
        await git(cwd, "add", "note.txt");
        await commit(cwd, "Add note");
        await api("fork-track", { session: main, fork, kind: "task", task: action.fork.task, dispatchId: id });
        await app.commands.submit(fork, user, { text: marker + action.fork.task, requestId: id });
        await until(async () => (await api(`tasks?session=${main}`)).sides[0]?.state === "checking", "merge check begins", 5000);
        await end(main);
        await app.commands.submit(fork, user, { text: "Change the result [200]", requestId: "manual-during-check" });
        await writeFile(join(cwd, "note.txt"), "Changed while testing\n");
        await until(() => reports.some((r) => r.conversationId === main), "stale check reported", 8000);
        const result = reports.find((r) => r.conversationId === main);
        assert.match(result.text, /The result is not verified/);
        assert.match(result.text, /Not started: a prerequisite/);
        assert.equal((await api(`merge-check?fork=${fork}`))?.state, undefined);
        ok((await dispatch()).length === 0, "a stale merge check neither caches readiness nor releases dependent work");
    }

    // 13. The talker's tools follow the settings.
    {
        const { TALKER_TOOLS } = await import(join(ext, "voice-call-proto.ts"));
        ok(Array.isArray(TALKER_TOOLS), "the default tools still export");
    }

    console.log(`\n${passed} passed`);
} finally {
    await app?.close();
    cleanUp();
}
