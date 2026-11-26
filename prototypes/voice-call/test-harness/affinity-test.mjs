// Test 1 of docs/task-routing-research.md: keep one branch per related work item.
//
// Runs the labelled cases of affinity-cases.json against a test copy of Pi Pocket, through the real
// /api/x/voice-call-proto/tool route (do_task), and reads where each request went from the tool result. It does what
// the page does with the result: a `fork` makes a new side-task session (recorded with fork-track), a `send` goes to
// `sendTo` or the main session. Busy and idle states are real runs: "run: sleep 600" makes a session busy (the test
// copy's faux model runs it), an abort makes it idle.
//
//   node affinity-test.mjs --arm old|new|named [--hint] [--port 8911] [--ip 127.0.0.21] [--out file.json]
//   node affinity-test.mjs --sweep          offline: the router's decisions for each threshold, from the cases
//   --cases <file>: another case file (affinity-holdout.json: cases written after the tuning, never tuned on)
//
// Arms: old = the drop-in of the base commit 048ed339 (before work items); new = this worktree's drop-in, do_task
// without work_item (the code decides); named = new, with the correct work_item for each follow-up (an upper bound).
// --hint: part_of_current_work is true for each labelled follow-up (a perfect talker's hint); without it, false always.
//
// Scoring. A follow-up is correct when it goes to the session of its work item. A new work item is correct when it goes
// to a session that holds no other work item of the case. A wrong-branch edit: a request that lands in a session that
// holds another work item. A split: a follow-up that lands in a new session. Lost: a result that sends nothing.
import { execFileSync, spawn } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const proto = join(here, "..");
const BASE = "048ed339";
const args = process.argv.slice(2);
const opt = (name, fallback) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : fallback);
const flag = (name) => args.includes(`--${name}`);
const { cases } = JSON.parse(readFileSync(opt("cases", join(here, "affinity-cases.json")), "utf8"));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

if (flag("sweep")) {
    await sweep();
    process.exit(0);
}

const arm = opt("arm", "new");
const hint = flag("hint");
const port = Number(opt("port", "8911"));
const ip = opt("ip", "127.0.0.21");
const base = `http://${ip}:${port}`;

// ---------- the test copy ----------

let extDir = join(proto, "ext");
if (arm === "old") {
    // The base commit's server file, with this worktree's built page files beside it (the routes do not use them).
    extDir = mkdtempSync(join(tmpdir(), "affinity-old-ext-"));
    cpSync(join(proto, "ext"), extDir, { recursive: true });
    writeFileSync(join(extDir, "voice-call-proto.ts"), execFileSync("git", ["-C", proto, "show", `${BASE}:prototypes/voice-call/ext/voice-call-proto.ts`]));
}

const server = spawn("node", [join(here, "affinity-serve.ts"), String(port), ip], {
    cwd: "/home/nohj/pi-pocket",
    env: { ...process.env, AFFINITY_EXT: extDir },
    stdio: ["ignore", "pipe", "pipe"],
});
let printed = "";
server.stdout.on("data", (chunk) => (printed += chunk));
server.stderr.on("data", (chunk) => (printed += chunk));
const stopServer = () => server.exitCode === null && server.kill("SIGTERM");
process.on("exit", stopServer);
process.on("SIGINT", () => process.exit(130));
process.on("SIGTERM", () => process.exit(143));

let token;
for (let i = 0; i < 120 && !token; i++) {
    await sleep(500);
    token = /owner: \S+login\?token=(\S+)/.exec(printed)?.[1];
    if (server.exitCode !== null) throw new Error(`The test copy stopped:\n${printed}`);
}
if (!token) throw new Error(`No owner sign-in link:\n${printed}`);

// Sign in: the login link sets the session cookie.
const login = await fetch(`${base}/login?token=${token}&next=/`, { redirect: "manual" });
const cookie = (login.headers.getSetCookie?.() ?? []).map((each) => each.split(";")[0]).join("; ");
if (!cookie) throw new Error(`No cookie from the login link (status ${login.status})`);

async function call(path, body) {
    const response = await fetch(`${base}${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: { cookie, "content-type": "application/json", "x-pocket": "1" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`${path} ${response.status} ${text}`);
    return JSON.parse(text || "{}");
}
const x = (route, body) => call(`/api/x/voice-call-proto/${route}`, body);

await call("/api/extensions/voice-call-proto.ts", { enabled: true });
for (let i = 0; ; i++) {
    try {
        await x("forks?session=0");
        break;
    } catch (error) {
        if (i > 60) throw error;
        await sleep(500);
    }
}

// ---------- session state ----------

let requests = 0;
const submit = (id, text, mode) => call(`/api/c/${id}/submit`, { text, requestId: `aff-${id}-${Date.now()}-${requests++}`, ...(mode ? { mode } : {}) });
const busyOf = async () => new Map((await call("/api/sessions")).map((each) => [Number(each.id), each.busy === true]));

/** Waits until each session in `want` is busy (true) or idle (false). */
async function settle(want) {
    for (let i = 0; i < 100; i++) {
        const now = await busyOf();
        if ([...want].every(([id, busy]) => now.get(id) === busy)) {
            await sleep(150); // the extension hears run.started and run.ended a little after the list changes
            return;
        }
        await sleep(100);
    }
    throw new Error(`Sessions did not settle: ${JSON.stringify([...want])}`);
}

async function setState(id, busy) {
    const now = (await busyOf()).get(id);
    if (busy && !now) await submit(id, "run: sleep 600");
    if (!busy && now) await call(`/api/c/${id}/abort`, {});
    await settle(new Map([[id, busy]]));
}

/** Echo runs started by sends to idle sessions end in a moment: wait for them, so the next state is known. */
async function quiet(ids, sleeping) {
    await settle(new Map(ids.map((id) => [id, sleeping.has(id)])));
}

// ---------- one case ----------

async function runCase(each) {
    const main = (await call("/api/sessions", { cwd: "/tmp", title: `Affinity ${each.id}` })).id;
    await x("call", { session: main, active: true, busy: false });
    const sessions = [main];
    const sleeping = new Set(); // sessions with a long run on purpose
    const placeOf = new Map(); // work item letter -> session id
    const itemIdOf = new Map(); // work item letter -> the id the new code gave it (for the named arm)
    const out = [];

    for (const [index, step] of each.steps.entries()) {
        for (const [key, value] of Object.entries(step.state ?? {})) {
            const id = key === "main" ? main : placeOf.get(key);
            if (id === undefined) continue;
            await setState(id, value === "busy");
            if (value === "busy") sleeping.add(id);
            else sleeping.delete(id);
        }
        const followUp = placeOf.has(step.item);
        const toolArgs = { task: step.say, part_of_current_work: hint && followUp };
        if (arm === "named" && followUp && itemIdOf.has(step.item)) toolArgs.work_item = itemIdOf.get(step.item);
        const told = await x("tool", { session: main, name: "do_task", args: JSON.stringify(toolArgs) });
        // Since the shared queue, do_task gives a task id; the action comes when the task is ready, and the page claims
        // it (task-ready, task-claim), as here. An old drop-in answers with the action itself.
        let result = told;
        if (told.taskId) {
            const { ids } = await x("task-ready");
            if (ids.includes(told.taskId)) {
                const claimed = await x("task-claim", { id: told.taskId });
                result = { ...told, ...(claimed.action ?? {}), dispatchId: told.taskId };
            } else {
                result = { ...told, queued: true };
            }
        }

        let place = null;
        let fresh = false;
        if (result.fork) {
            // As the page's startFork: a new session, recorded with the extension, that starts on its task.
            const id = (await call("/api/sessions", { cwd: "/tmp", title: `Side ${each.id}.${index}` })).id;
            await x("fork-track", { session: main, fork: id, kind: result.fork.kind ?? "task", task: result.fork.task, dispatchId: result.dispatchId });
            await submit(id, "run: sleep 600");
            sleeping.add(id);
            sessions.push(id);
            place = id;
            fresh = true;
        } else if (result.send?.text) {
            place = Number(result.sendTo ?? main);
            await submit(place, result.send.text, result.send.mode);
        } else if (result.queued && result.queuedFor !== undefined) {
            // Given to a busy side task: it starts there after its current work.
            place = Number(result.queuedFor);
        } else if (result.queued) {
            // In the shared queue: the first free side task takes it. Its place is that waiting task.
            place = `queued:${result.taskId}`;
        } else if (followUp && /waits for a free side task/.test(result.result ?? "")) {
            // A follow-up of a work item that still waits for a free session joins that waiting task: same place.
            place = placeOf.get(step.item);
        }

        // Where the other work items of the case are: a request that lands there edits another item's branch.
        const others = [...placeOf].filter(([letter]) => letter !== step.item).map(([, id]) => id);
        let verdict;
        if (place === null) verdict = "lost";
        else if (followUp) verdict = place === placeOf.get(step.item) ? "ok" : others.includes(place) ? "wrong-branch" : "split";
        else verdict = others.includes(place) ? "wrong-branch" : "ok";
        if (!followUp && place !== null) placeOf.set(step.item, place);
        if (!followUp && result.workItem) itemIdOf.set(step.item, result.workItem);
        out.push({ step: index, item: step.item, followUp, say: step.say, place: place === main ? "main" : place, fresh, verdict, result: result.result, mode: result.send?.mode });
        await quiet(sessions, sleeping);
    }

    await x("call", { session: main, active: false });
    await Promise.all(sessions.map((id) => call(`/api/c/${id}/abort`, {}).catch(() => {})));
    return { id: each.id, type: each.type, steps: out };
}

// Cases are independent (one main session each): 3 at a time.
const results = [];
const queue = [...cases];
await Promise.all(
    Array.from({ length: 3 }, async () => {
        while (queue.length) {
            const each = queue.shift();
            try {
                results.push(await runCase(each));
            } catch (error) {
                results.push({ id: each.id, type: each.type, error: String(error), steps: [] });
            }
        }
    }),
);
results.sort((a, b) => cases.findIndex((c) => c.id === a.id) - cases.findIndex((c) => c.id === b.id));

// ---------- report ----------

const steps = results.flatMap((each) => each.steps.slice(1).map((step) => ({ ...step, case: each.id, type: each.type })));
const followUps = steps.filter((step) => step.followUp);
const fresh = steps.filter((step) => !step.followUp);
const count = (list, verdict) => list.filter((step) => step.verdict === verdict).length;
const pct = (a, b) => `${((100 * a) / Math.max(b, 1)).toFixed(1)}%`;
const byType = {};
for (const step of followUps) {
    byType[step.type] ??= { ok: 0, all: 0 };
    byType[step.type].all += 1;
    if (step.verdict === "ok") byType[step.type].ok += 1;
}
const summary = {
    arm: `${arm}${hint ? "+hint" : ""}`,
    cases: results.length,
    errors: results.filter((each) => each.error).map((each) => `${each.id}: ${each.error}`),
    followUps: { all: followUps.length, ok: count(followUps, "ok"), rate: pct(count(followUps, "ok"), followUps.length), wrongBranch: count(followUps, "wrong-branch"), split: count(followUps, "split"), lost: count(followUps, "lost") },
    newItems: { all: fresh.length, ok: count(fresh, "ok"), rate: pct(count(fresh, "ok"), fresh.length), wrongBranch: count(fresh, "wrong-branch"), lost: count(fresh, "lost") },
    wrongBranchEdits: count(steps, "wrong-branch"),
    lost: results.flatMap((each) => each.steps).filter((step) => step.verdict === "lost").length,
    followUpRateByType: Object.fromEntries(Object.entries(byType).map(([type, { ok, all }]) => [type, `${ok}/${all}`])),
    misses: steps.filter((step) => step.verdict !== "ok").map((step) => `${step.case}#${step.step} ${step.item}${step.followUp ? " follow-up" : " new"} -> ${step.place}${step.fresh ? " (new side task)" : ""}: ${step.verdict} | ${step.say}`),
};
console.log(JSON.stringify(summary, null, 2));
const file = opt("out", join(tmpdir(), `affinity-${summary.arm}.json`));
writeFileSync(file, JSON.stringify({ summary, results }, null, 2));
console.log(`Details: ${file}`);
process.exit(0);

// ---------- offline sweep ----------

/**
 * The router's decision for each labelled request at each threshold, without a server: the open work items of a case
 * are all its earlier items (side tasks stay in the pool, the main session keeps its items), as routeTask sees them.
 * Places and states do not change which work item is picked, only how the task is sent there.
 */
async function sweep() {
    const m = await import(join(proto, "ext", "voice-call-proto.ts"));
    const rows = [];
    for (const threshold of [0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.5]) {
        let ok = 0;
        let all = 0;
        let newOk = 0;
        let newAll = 0;
        const misses = [];
        for (const each of cases) {
            const items = [];
            let at = 0;
            for (const [index, step] of each.steps.entries()) {
                let pick = null;
                if (items.length) {
                    let best = null;
                    for (const item of items) {
                        const score = m.affinityScore(step.say, item);
                        if (best === null || score > best.score || (score === best.score && item.at > best.item.at)) best = { item, score };
                    }
                    if (best.score >= threshold) pick = best.item;
                    else if (m.refersBack(step.say)) pick = items.reduce((a, b) => (b.at > a.at ? b : a));
                }
                const known = items.find((item) => item.letter === step.item);
                if (index > 0) {
                    if (known) {
                        all += 1;
                        if (pick === known) ok += 1;
                        else misses.push(`${each.id}#${index}`);
                    } else {
                        newAll += 1;
                        if (pick === null) newOk += 1;
                        else misses.push(`${each.id}#${index}(new)`);
                    }
                }
                const target = pick ?? (known ? null : null);
                if (target) {
                    target.keywords = [...new Set([...target.keywords, ...m.affinityTokens(step.say)])];
                    target.at = ++at;
                } else {
                    items.push({ letter: step.item, id: `w${items.length + 1}`, goal: step.say, keywords: m.affinityTokens(step.say), at: ++at });
                }
            }
        }
        rows.push({ threshold, followUps: `${ok}/${all}`, newItems: `${newOk}/${newAll}`, misses: misses.join(" ") });
    }
    console.table(rows);
}
