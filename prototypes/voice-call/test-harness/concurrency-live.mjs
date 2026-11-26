// Prototype: run workload (b) through the real tool route and browser dispatcher on a faux test copy.
// Run this command with the background tool, in one CPUQuota=200% scope. It stops each copy before the next.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "/home/nohj/gunz-ci/live/node_modules/playwright-core/index.mjs";
import { percentile, simulate } from "./concurrency-sim.mjs";

const BASE = "http://127.0.0.23:8913";
const COPY = fileURLToPath(new URL("./serve-copy.ts", import.meta.url));
const OUTPUT = fileURLToPath(new URL("./.concurrency-runs/", import.meta.url));
const CASES = [[3, "least"], [3, "fifo"], [4, "fifo"], [4, "least"], [6, "least"], [6, "fifo"]];
const SLEEPS = [120, 20, 24, 21, 27, 22, 28, 25];
const ext = (route) => `/api/x/voice-call-proto/${route}`;
let copy;

async function waitFor(check, description, ms) {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
        const result = await check();
        if (result) return result;
        await sleep(125);
    }
    throw new Error(`Timed out: ${description}`);
}

async function startCopy(cap, arm) {
    const env = { ...process.env, VCP_FORK_CAP: String(cap), VCP_MAX_SIDE_SESSIONS: String(cap) };
    if (arm === "fifo") env.VCP_QUEUE = "1";
    else delete env.VCP_QUEUE;
    // The copy gives Pi and Pocket temporary data paths. Do not start the live server.
    copy = spawn(process.execPath, [COPY, "8913", "127.0.0.23"], {
        cwd: "/home/nohj/pi-pocket", env, stdio: ["ignore", "pipe", "inherit"],
    });
    let output = "";
    let failed;
    copy.stdout.on("data", (part) => { output += part; });
    copy.on("error", (error) => { failed = error; });
    return waitFor(() => {
        if (failed) throw failed;
        if (copy.exitCode !== null) throw new Error(`Copy exited: ${copy.exitCode}`);
        const root = /its own data in (\S+)/.exec(output)?.[1];
        const login = /owner:\s+(\S+)\s/.exec(output)?.[1];
        if (root && login) {
            assert.match(root, /\/pi-pocket-test-[A-Za-z0-9]+$/);
            assert.equal(new URL(login).origin, BASE);
            return { root, login };
        }
    }, "copy startup", 15_000);
}

async function stopCopy() {
    if (!copy || copy.exitCode !== null || copy.signalCode !== null || !copy.pid) return;
    const exited = once(copy, "exit");
    copy.kill("SIGTERM");
    await exited;
}

for (const signal of ["SIGINT", "SIGTERM"]) {
    process.once(signal, async () => {
        await stopCopy();
        process.exit(1);
    });
}

async function replay(browser, cap, arm) {
    const { root, login } = await startCopy(cap, arm);
    const log = join(root, "data/vcp-tasks.jsonl");
    const context = await browser.newContext();
    const page = await context.newPage();
    const api = (path, body) => page.evaluate(async ({ path, body }) => {
        const response = await fetch(path, {
            method: body === undefined ? "GET" : "POST",
            headers: { "content-type": "application/json", "x-pocket": "1" },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        const text = await response.text();
        if (!response.ok) throw new Error(`${path}: ${response.status} ${text.slice(0, 240)}`);
        return JSON.parse(text || "{}");
    }, { path, body });

    try {
        await page.goto(login);
        await api("/api/extensions/voice-call-proto.ts", { enabled: true });
        const ready = page.waitForResponse((r) => r.url() === BASE + ext("task-ready") && r.ok());
        await page.reload();
        await ready;
        const { id: main } = await api("/api/sessions", { cwd: join(root, "work"), title: `${arm}, cap ${cap}` });
        await api(ext("call"), { session: main, active: true });
        const ids = [];
        for (const [i, seconds] of SLEEPS.entries()) {
            const answer = await api(ext("tool"), {
                session: main, name: "do_task",
                args: JSON.stringify({ task: `[burst] run: sleep ${seconds} && echo vcp-burst-${i}`, where: "new_side_task" }),
            });
            assert.ok(answer.taskId, JSON.stringify(answer));
            ids.push(answer.taskId);
        }
        assert.equal(new Set(ids).size, 8);
        const rows = await waitFor(async () => {
            const raw = await readFile(log, "utf8").catch((error) => {
                if (error.code !== "ENOENT") throw error;
                return "";
            });
            const events = raw.split("\n").slice(0, -1).filter(Boolean).map(JSON.parse).filter((r) => ids.includes(r.id));
            const ends = events.filter((r) => r.event === "ended");
            for (const row of ends) assert.equal(row.outcome, "done", JSON.stringify(row));
            return ends.length === 8 && events;
        }, "all 8 tasks completed", 175_000);
        await api(ext("call"), { session: main, active: false });
        assert.equal(rows.length, 24, "one ask, start and end per task");
        const ends = ids.map((id, i) => {
            const events = rows.filter((r) => r.id === id);
            assert.deepEqual(events.map((r) => r.event), ["asked", "started", "ended"]);
            const row = events[2];
            assert.equal(row.arm, arm);
            assert.equal(row.cap, cap);
            assert.notEqual(row.session, main, "request must run on the side");
            assert.ok(row.askedAt <= row.startedAt);
            assert.ok(row.endedAt - row.startedAt >= 1000 * SLEEPS[i] - 200, "faux model must run the sleep");
            return row;
        });
        let peak = 0;
        for (const row of ends) {
            const running = ends.filter((r) => r.startedAt <= row.startedAt && row.startedAt < r.endedAt);
            peak = Math.max(peak, running.length);
            assert.equal(new Set(running.map((r) => r.session)).size, running.length);
        }
        assert.equal(peak, cap);
        assert.equal(new Set(ends.map((r) => r.session)).size, cap);
        if (arm === "fifo") {
            assert.deepEqual(ends.slice(cap).map((r) => r.startedAt), ends.slice(cap).map((r) => r.startedAt).sort((a, b) => a - b));
            assert.ok(ends.slice(cap).every((r) => r.session !== ends[0].session), "overflow must not wait for the long job");
        } else {
            assert.equal(ends[cap].session, ends[0].session, "control must pre-assign to the long job on a tie");
        }
        const wait = (r) => (r.startedAt - r.askedAt) / 1000;
        const done = (r) => (r.endedAt - r.askedAt) / 1000;
        const elapsed = (Math.max(...ends.map((r) => r.endedAt)) - ends[0].askedAt) / 1000;
        const ideal = simulate(SLEEPS.map((work, id) => ({ id, ask: 0, work, conflicts: new Set() })), {
            arm, cap, slowdown: 0, fork: 0, reuse: 0,
        });
        const result = {
            cap, arm, completed: ends.length, peak, perHour: 3600 * ends.length / elapsed,
            p50Done: percentile(ends.map(done), 0.50), p95Done: percentile(ends.map(done), 0.95),
            p95Wait: percentile(ends.map(wait), 0.95),
            agentMinutes: ends.reduce((sum, r) => sum + r.endedAt - r.startedAt, 0) / 60000,
            predictedP95Wait: percentile(ideal.jobs.map((j) => j.start - j.ask), 0.95),
            predictedP95Done: percentile(ideal.jobs.map((j) => j.done - j.ask), 0.95),
        };
        console.log(JSON.stringify(result));
        return result;
    } finally {
        const raw = await readFile(log, "utf8").catch(() => "");
        if (raw) await writeFile(join(OUTPUT, `${cap}-${arm}.jsonl`), raw, { mode: 0o600 });
        await context.close();
    }
}

const args = process.argv.slice(2);
const cases = args.length === 0 ? CASES : CASES.filter(([cap, arm]) => Number(args[0]) === cap && args[1] === arm);
assert.ok(cases.length, "Use no arguments, or CAP (3, 4, 6) ARM (least, fifo).");
await mkdir(OUTPUT, { recursive: true });
const browser = await chromium.launch({
    executablePath: "/home/nohj/.cache/ms-playwright/chromium-1243/chrome-linux64/chrome",
    chromiumSandbox: true,
    args: ["--renderer-process-limit=1"],
});
try {
    const results = [];
    for (const [cap, arm] of cases) {
        console.log(`Starting cap ${cap}, ${arm}`);
        try {
            results.push(await replay(browser, cap, arm));
        } finally {
            await stopCopy();
        }
    }
    for (const cap of [3, 4, 6]) {
        const [least, fifo] = ["least", "fifo"].map((arm) => results.find((r) => r.cap === cap && r.arm === arm));
        if (!least || !fifo) continue;
        const orderingMatches = ["Wait", "Done"].every((metric) =>
            (fifo[`p95${metric}`] < least[`p95${metric}`]) ===
            (fifo[`predictedP95${metric}`] < least[`predictedP95${metric}`]));
        console.log(JSON.stringify({ cap, orderingMatches, waitReductionPct: 100 * (1 - fifo.p95Wait / least.p95Wait) }));
    }
} finally {
    await browser.close();
}
