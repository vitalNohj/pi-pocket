// Prototype: compare side-task placement with a discrete-event clock (minutes, no worker processes).
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";

const CAPS = [0, 1, 2, 3, 4, 6];
const ARMS = ["least", "fifo"];
const RUNS = 200;
const EPS = 1e-9;
const SLOWDOWNS = [0.08, 0, 0.15];

function random(seed) {
    let state = seed;
    return () => {
        let bits = (state = (state + 0x6d2b79f5) | 0);
        bits = Math.imul(bits ^ (bits >>> 15), bits | 1);
        bits ^= bits + Math.imul(bits ^ (bits >>> 7), bits | 61);
        return ((bits ^ (bits >>> 14)) >>> 0) / 2 ** 32;
    };
}

function workload(kind, seed) {
    const draw = random(seed);
    const duration = () => 6 * Math.exp(0.6 * Math.sqrt(-2 * Math.log(1 - draw())) * Math.cos(2 * Math.PI * draw()));
    const jobs = [];
    for (let id = 0; id < ({ a: 8, b: 8, c: 6, d: 20 })[kind]; id++) {
        let work = duration();
        if (kind === "b") {
            if (id === 0) work = 20;
            else while (work < 2 || work > 5) work = duration();
        }
        const conflicts = new Set();
        if (kind === "c") {
            for (let earlier = 0; earlier < id; earlier++) {
                if (draw() < 0.3) conflicts.add(earlier);
            }
        }
        jobs.push({ id, ask: kind === "d" ? id * 3 : 0, work, conflicts });
    }
    return jobs;
}

export function simulate(input, { cap, arm, slowdown, fork = 20 / 60, reuse = 2 / 60, window = 0 }) {
    // Benchmark side work only. Main is not available for these requests, except in the serial control.
    const limit = Math.max(1, cap);
    const workers = cap === 0 ? [{ active: null, next: [] }] : [];
    const shared = [];
    const jobs = input.map((j) => ({ ...j, done: null }));
    let now = 0;
    let arrivals = 0;
    let completed = 0;
    let claims = 0;

    function claim(worker, job, setup) {
        worker.active = job;
        job.claim = now;
        job.order = claims++;
        job.start = now + setup;
        job.left = job.work;
        job.rework = 0;
        job.blockers = workers.map((w) => w.active).filter((other) => other && other !== job && (
            job.conflicts.has(other.id) || other.conflicts.has(job.id)
        ));
    }

    function drain() {
        for (const w of workers) {
            const next = w.next.length ? w.next : shared;
            if (!w.active && next.length) claim(w, next.shift(), reuse);
        }
    }

    while (completed < jobs.length) {
        // Release every worker that has finished at this time, before assigning more tasks.
        // A conflict that overlaps costs 50% extra work on the later claim. It must wait for the
        // earlier conflicting tasks before that rework. A blocked task still holds its slot.
        const occupied = workers.filter((w) => w.active).sort((a, b) => a.active.order - b.active.order);
        for (const w of occupied) {
            const j = w.active;
            if (j.left > EPS) continue;
            if (j.blockers.some((b) => b.done === null)) continue;
            if (j.blockers.length && !j.rework) {
                j.left = j.rework = j.work / 2;
            } else {
                j.done = now;
                w.active = null;
                completed++;
            }
        }
        drain();
        while (arrivals < jobs.length && jobs[arrivals].ask <= now + EPS) {
            const job = jobs[arrivals++];
            const idle = workers.find((w) => !w.active);
            if (idle && (arm === "fifo" || workers.length === limit)) {
                claim(idle, job, reuse);
            } else if (workers.length < limit) {
                const worker = { active: null, next: [] };
                workers.push(worker);
                claim(worker, job, fork);
            } else if (arm === "fifo") {
                shared.push(job);
            } else {
                const load = (w) => 2 * (w.next.length + Number(!!w.active)) + Number(!!w.active);
                workers.reduce((best, w) => load(w) < load(best) ? w : best).next.push(job);
            }
        }
        if (completed === jobs.length) break;

        const held = workers.flatMap((w) => w.active ? [w.active] : []);
        const running = held.filter((j) => j.start <= now + EPS && j.left > EPS);
        const factor = 1 + slowdown * Math.max(0, running.length - 1);
        const next = Math.min(
            jobs[arrivals]?.ask ?? Infinity,
            ...held.filter((j) => j.start > now + EPS).map((j) => j.start),
            ...running.map((j) => now + j.left * factor),
        );
        assert.ok(Number.isFinite(next) && next > now, "A task cannot finish");
        for (const j of running) j.left -= (next - now) / factor;
        now = next;
    }
    return { jobs, elapsed: Math.max(window, now) };
}

export function percentile(samples, fraction) {
    const sorted = [...samples].sort((a, b) => a - b);
    return sorted[Math.ceil(fraction * sorted.length) - 1];
}

function measures(runs) {
    const jobs = runs.flatMap((r) => r.jobs);
    const time = jobs.map((j) => j.done - j.ask);
    return {
        perHour: 60 * jobs.length / runs.reduce((sum, r) => sum + r.elapsed, 0),
        byHour: jobs.filter((j) => j.done <= 60).length / runs.length,
        p50Done: percentile(time, 0.50),
        p95Done: percentile(time, 0.95),
        p95Wait: percentile(jobs.map((j) => j.start - j.ask), 0.95),
        agentMinutes: jobs.reduce((total, j) => total + j.done - j.claim, 0) / runs.length,
        reworkMinutes: jobs.reduce((total, j) => total + j.rework, 0) / runs.length,
        finished: jobs.length,
    };
}

function sweep(slowdown) {
    return ARMS.flatMap((arm) => CAPS.map((cap) => {
        const traces = Object.fromEntries([..."abcd"].map((kind, k) => [kind, Array.from({ length: RUNS }, (_, i) =>
            simulate(workload(kind, 123456 + 2000 * k + i), { cap, arm, slowdown, window: kind === "d" ? 60 : 0 })
        )]));
        return {
            arm, cap, ...Object.fromEntries(Object.entries(traces).map(([k, runs]) => [k, measures(runs)])),
            mixed: measures([...traces.b, ...traces.c, ...traces.d]),
        };
    }));
}

function decide(rows) {
    const bestRate = Math.max(...rows.map((r) => r.mixed.perHour));
    const bestTail = Math.min(...rows.map((r) => r.mixed.p95Done));
    const qualifying = rows.filter((r) => r.mixed.perHour >= 0.95 * bestRate && r.mixed.p95Done <= 1.1 * bestTail);
    const speed = (a, b) => b.mixed.perHour - a.mixed.perHour || a.mixed.p95Done - b.mixed.p95Done;
    const pick = qualifying.sort((a, b) => a.cap - b.cap || speed(a, b))[0];
    const bySpeed = [...rows].sort(speed);
    const finalists = [...new Set([pick?.cap ?? bySpeed[0].cap, ...bySpeed.map((r) => r.cap)])].slice(0, 2);
    const wait = CAPS.map((cap) => {
        const [least, fifo] = ARMS.map((arm) => rows.find((r) => r.cap === cap && r.arm === arm));
        const reduction = (kind) => 100 * (1 - fifo[kind].p95Wait / least[kind].p95Wait);
        return { cap, mixedPct: reduction("mixed"), burstPct: reduction("b") };
    });
    return { bestRate, bestTail, qualifying, pick: pick ? { cap: pick.cap, arm: pick.arm } : null, finalists, wait };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const results = SLOWDOWNS.map((slowdown) => {
        const rows = sweep(slowdown);
        return { slowdown, rows, decision: decide(rows) };
    });
    console.log(JSON.stringify(results, null, 2));
}
