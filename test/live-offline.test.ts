// The live line of a session whose computer is offline (web/live-offline.js): it waits for that computer, by name, with
// its own offline timer, not Thinking; after a few minutes it offers Stop.
import assert from "node:assert/strict";
import { test } from "node:test";

type Wait = { name: string; since: number | undefined; offerStop: boolean } | undefined;
const { OFFLINE_ACTIONS_MS, runnerWait } = (await import(
    new URL("../web/live-offline.js", import.meta.url).href
)) as {
    OFFLINE_ACTIONS_MS: number;
    runnerWait(
        live: Record<string, unknown>,
        conversation: Record<string, unknown> | undefined,
        now: number,
        fromServer?: (ms: number) => number,
    ): Wait;
};

const NOW = 1_000_000_000_000;
const busy = { busy: true };
const offline = (ago: number) => ({
    runner: "monolith-id",
    runnerName: "Monolith",
    runnerOnline: false,
    runnerOfflineSince: NOW - ago,
});

test("the offline actions wait 3 minutes", () => {
    assert.equal(OFFLINE_ACTIONS_MS, 3 * 60_000);
});

test("a run whose computer is offline waits for that computer, with its offline time", () => {
    assert.deepEqual(runnerWait(busy, offline(5_000), NOW), {
        name: "Monolith",
        since: NOW - 5_000,
        offerStop: false,
    });
});

test("the computer back: the line is the run's again", () => {
    assert.equal(
        runnerWait(
            busy,
            { ...offline(5_000), runnerOnline: true, runnerOfflineSince: undefined },
            NOW,
        ),
        undefined,
    );
});

test("Stop shows once the computer is offline for 3 minutes, not before", () => {
    assert.equal(runnerWait(busy, offline(OFFLINE_ACTIONS_MS - 1), NOW)?.offerStop, false);
    assert.equal(runnerWait(busy, offline(OFFLINE_ACTIONS_MS), NOW)?.offerStop, true);
    assert.equal(runnerWait(busy, offline(30 * 60_000), NOW)?.offerStop, true);
});

test("the offline time is the server's, read on this tab's clock", () => {
    // The tab's clock is 10 seconds behind the server's.
    const wait = runnerWait(busy, offline(0), NOW - 10_000, (ms) => ms - 10_000);

    assert.equal(wait?.since, NOW - 10_000);
});

test("nothing waits when Pi is idle, or the session runs on this server", () => {
    assert.equal(runnerWait({ busy: false }, offline(5_000), NOW), undefined);
    assert.equal(runnerWait(busy, { runnerOnline: false }, NOW), undefined);
    assert.equal(runnerWait(busy, undefined, NOW), undefined);
});

test("a model that streams its answer is not waiting for the computer", () => {
    const streaming = { busy: true, generation: { attempt: 0, message: { blocks: [] } } };

    assert.equal(runnerWait(streaming, offline(5_000), NOW), undefined);
    // Between attempts, or before the request, the run waits for the computer (`app.ts` `env`).
    assert.equal(
        runnerWait({ busy: true, generation: { attempt: 1 } }, offline(5_000), NOW)?.name,
        "Monolith",
    );
});

test("a blocking compaction is the run's work on this server; one in the background still leaves it waiting", () => {
    const compacting = (blocking: boolean) => ({
        busy: true,
        compactions: [{ reason: "threshold", blocking, attempt: 0 }],
    });

    assert.equal(runnerWait(compacting(true), offline(5_000), NOW), undefined);
    assert.equal(runnerWait(compacting(false), offline(5_000), NOW)?.name, "Monolith");
});

test("an offline time not known yet still waits, and offers Stop only once it is known", () => {
    assert.deepEqual(runnerWait(busy, { ...offline(0), runnerOfflineSince: undefined }, NOW), {
        name: "Monolith",
        since: undefined,
        offerStop: false,
    });
});
