// The limit gate with fake model streams: waiting, the single canary, deadlines, and what a restart keeps.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import {
    type Api,
    createAssistantMessageEventStream,
    type Model,
    type SimpleStreamOptions,
} from "@earendil-works/pi-ai";
import {
    type LimitAccount,
    LimitGate,
    type LimitTuning,
    noWait,
    SERVED_BY,
} from "../src/server/limit-gate.ts";

const TUNING: Partial<LimitTuning> = {
    ...{ minWaitMs: 5, resetJitterMs: [0, 0], backoffMs: [30], spacingMs: [30, 30] },
    ...{ maxBackoffMs: 100 * 3_600_000, refuseMs: 300, maxTries: 6 },
};
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
const model = (id = "m", provider = "p") =>
    ({ id, provider, api: "anthropic-messages" }) as unknown as Model<Api>;
const gate = (extra: Partial<ConstructorParameters<typeof LimitGate>[0]> = {}) =>
    new LimitGate({
        hours: () => 6,
        epoch: () => 0,
        conversationOf: () => undefined,
        changed: () => {},
        log: () => {},
        tuning: TUNING,
        ...extra,
    });

function limitFile(t: TestContext, prefix = "limit-gate-"): string {
    const folder = mkdtempSync(join(tmpdir(), prefix));

    t.after(() => rmSync(folder, { recursive: true, force: true }));

    return join(folder, "provider-limits.json");
}

type Step = { fail: string; headers?: Record<string, string> } | { ok: true };

/** A model runtime. A request follows the next step (or `repeat`); with none, the test ends it: `end("529")`, `end()`. */
function fake(steps: Step[] = [], repeat?: Step | ((sessionId: string | undefined) => Step)) {
    const calls: {
        at: number;
        fetch?: unknown;
        sessionId: string | undefined;
        apiKey: string | undefined;
        end: (e?: string) => void;
        content: () => void;
    }[] = [];
    const models = {
        streamSimple(m: Model<Api>, _context: unknown, options?: SimpleStreamOptions) {
            const stream = createAssistantMessageEventStream();

            const reply = (error?: string) =>
                ({
                    ...{ role: "assistant", api: "anthropic-messages", provider: m.provider },
                    ...{ model: m.id, usage: { input: 0, output: 0, cacheRead: 0 } },
                    ...{ timestamp: Date.now() },
                    ...(error === undefined
                        ? { content: [{ type: "text", text: "ok" }], stopReason: "stop" }
                        : { content: [], stopReason: "error", errorMessage: error }),
                }) as never;

            const end = (error?: string) => {
                const message = reply(error);

                stream.push(
                    error === undefined
                        ? { type: "done", reason: "stop", message }
                        : { type: "error", reason: "error", error: message },
                );
                stream.end(message);
            };

            const sessionId = options?.sessionId;
            const step =
                steps.shift() ?? (typeof repeat === "function" ? repeat(sessionId) : repeat);

            const content = () =>
                stream.push({ type: "text_start", contentIndex: 0, partial: reply() });

            calls.push({
                at: Date.now(),
                fetch: options?.fetch,
                sessionId,
                apiKey: options?.apiKey,
                end,
                content,
            });

            if (step !== undefined) {
                queueMicrotask(async () => {
                    if ("headers" in step && step.headers !== undefined) {
                        await options!.fetch!("https://provider.example/v1").catch(() => {});
                    }

                    end("fail" in step ? step.fail : undefined);
                });
            }

            return stream;
        },
    };

    return { calls, models };
}

const ask = (
    rt: ReturnType<typeof fake>,
    id = "m",
    provider = "p",
    options?: SimpleStreamOptions,
) => rt.models.streamSimple(model(id, provider), {} as never, options).result();

const stops = async (...asked: ReturnType<typeof ask>[]) =>
    (await Promise.all(asked)).map((result) => result.stopReason);

const until = async (check: () => boolean) => {
    for (let i = 0; i < 500 && !check(); i++) {
        await sleep(2);
    }

    assert.ok(check(), "timed out");
};

const overloaded = { fail: "529 overloaded_error" };
const httpError = (status: number, body: string) => ({
    fetch: async () => new Response(body, { status }),
});

test("a session can leave a model wait for another account without releasing the old gate", async () => {
    const g = gate({
        accounts: async () => [{ id: "p" }, { id: "second", token: async () => "second-key" }],
        withAccountToken: (_model, _key, request) => request(),
        conversationOf: Number,
        tuning: { ...TUNING, backoffMs: [60_000] },
    });
    const rt = fake([overloaded, { ok: true }]);
    const stop = new AbortController();

    g.install(rt.models);
    const result = ask(rt, "m", "p", { sessionId: "1", signal: stop.signal });

    try {
        await until(() => g.waitFor(1)?.nextAccount === true);
        assert.equal(g.useNextAccount(2), false);
        assert.equal(g.useNextAccount(1), true);
        assert.equal(g.useNextAccount(1), false);
        assert.equal((await result).stopReason, "stop");
        assert.equal(rt.calls.length, 2);
        assert.deepEqual(
            g.gates().map(({ key }) => key),
            ["p/m"],
        );
    } finally {
        stop.abort();
        await result;
        g.close();
    }
});

/** An account pool the test changes: the primary `p`, and extra accounts whose token is their id. */
function pool(...extra: string[]) {
    const accounts: LimitAccount[] = [{ id: "p" }];
    const add = (id: string, token: string | undefined = `${id}-key`) =>
        accounts.push({ id, token: async () => token });

    for (const id of extra) {
        add(id);
    }

    return {
        accounts,
        add,
        remove: (id: string) =>
            accounts.splice(
                accounts.findIndex((each) => each.id === id),
                1,
            ),
        deps: {
            accounts: async () => [...accounts],
            withAccountToken: <T>(_model: Model<Api>, _key: string, request: () => T) => request(),
        },
    };
}

/** Options that hear the route of each attempt, as the cache keeper does: `seen.at(-1)` served the request. */
function served(options: SimpleStreamOptions = {}) {
    const seen: string[] = [];

    return {
        seen,
        options: {
            ...options,
            [SERVED_BY]: (route: string) => seen.push(route),
        } as SimpleStreamOptions,
    };
}

const quota = {
    fail:
        "The ChatGPT user has reached their Subscription Sharing usage limit. " +
        "Ask the user to try again after their usage limit resets or use an API key instead.",
};

test("an account added while a request waits for a quota takes the request", async () => {
    const accounts = pool();
    const g = gate({
        ...accounts.deps,
        conversationOf: Number,
        tuning: { ...TUNING, subscriptionBackoffMs: 60_000 },
    });
    const rt = fake([quota, { ok: true }]);
    const stop = new AbortController();

    g.install(rt.models);
    const result = ask(rt, "m", "p", { sessionId: "1", signal: stop.signal });

    try {
        await until(() => g.waitFor(1) !== undefined);
        assert.equal(g.waitFor(1)?.nextAccount, undefined);
        accounts.add("x");
        g.accountsChanged();
        // Nobody presses Use next account: the quota's waiter moves by itself, long before the gate's next try.
        assert.equal((await result).stopReason, "stop");
        assert.deepEqual(
            rt.calls.map(({ apiKey }) => apiKey),
            [undefined, "x-key"],
        );
    } finally {
        stop.abort();
        await result;
        g.close();
    }
});

test("an extra account that cannot sign in passes the request and the session to the next one", async () => {
    const accounts = pool();

    accounts.accounts.unshift({ id: "x", token: async () => undefined });
    const g = gate(accounts.deps);
    const rt = fake([], { ok: true });

    g.install(rt.models);

    try {
        assert.equal((await ask(rt, "m", "p", { sessionId: "1" })).stopReason, "stop");
        assert.equal((await ask(rt, "m", "p", { sessionId: "1" })).stopReason, "stop");
        assert.deepEqual(
            rt.calls.map(({ apiKey }) => apiKey),
            [undefined, undefined],
            "both on the primary",
        );
    } finally {
        g.close();
    }
});

test("a cache refresh never moves to another account, also once the last extra one is gone", async () => {
    const accounts = pool("x");
    const g = gate({ ...accounts.deps, tuning: { ...TUNING, subscriptionBackoffMs: 60_000 } });
    const rt = fake([quota], { ok: true });
    const real = served({ sessionId: "1" });

    g.install(rt.models);

    try {
        // The primary's quota moves the request to x, and x serves it.
        assert.equal((await ask(rt, "m", "p", real.options)).stopReason, "stop");
        assert.deepEqual(real.seen, ["p", "x"]);
        assert.deepEqual(
            rt.calls.map(({ apiKey }) => apiKey),
            [undefined, "x-key"],
        );
        accounts.remove("x");

        const replay = await ask(rt, "m", "p", noWait({ sessionId: "1" }, { account: "x" }));

        assert.equal(replay.stopReason, "error");
        assert.equal(replay.errorMessage, "No active account for cache refresh");
        assert.equal(rt.calls.length, 2, "nothing sent on the primary");
    } finally {
        g.close();
    }
});

test("with waiting off, a cache refresh goes on the route that served its request, or nowhere", async () => {
    const accounts = pool();
    const g = gate({ ...accounts.deps, hours: () => 0 });
    const rt = fake([], { ok: true });
    const real = served({ sessionId: "1" });

    g.install(rt.models);

    try {
        assert.equal((await ask(rt, "m", "p", real.options)).stopReason, "stop");
        assert.deepEqual(real.seen, ["p"], "the primary alone serves it");

        // The first extra account comes after the request: the primary that served it still keeps its cache warm.
        accounts.add("x");
        assert.equal(
            (await ask(rt, "m", "p", noWait({ sessionId: "1" }, { account: "p" }))).stopReason,
            "stop",
        );

        // A refresh whose serving route is not known may have its cache on any account: nothing is sent.
        const unknown = await ask(rt, "m", "p", noWait({ sessionId: "2" }, { account: undefined }));

        assert.equal(unknown.errorMessage, "No active account for cache refresh");
        assert.deepEqual(
            rt.calls.map(({ apiKey }) => apiKey),
            [undefined, undefined],
        );
    } finally {
        g.close();
    }
});

test("once the last extra account is gone, a turn on the primary is what a cache refresh keeps", async () => {
    const accounts = pool("x");
    const g = gate({ ...accounts.deps, tuning: { ...TUNING, subscriptionBackoffMs: 60_000 } });
    const rt = fake([quota], { ok: true });

    g.install(rt.models);

    try {
        assert.equal((await ask(rt, "m", "p", { sessionId: "1" })).stopReason, "stop");
        accounts.remove("x");
        g.reset("x");

        const real = served({ sessionId: "1" });

        assert.equal((await ask(rt, "m", "p", real.options)).stopReason, "stop");
        assert.deepEqual(real.seen, ["p"]);
        assert.equal(
            (await ask(rt, "m", "p", noWait({ sessionId: "1" }, { account: "p" }))).stopReason,
            "stop",
        );
        assert.deepEqual(
            rt.calls.map(({ apiKey }) => apiKey),
            [undefined, "x-key", undefined, undefined],
        );
    } finally {
        g.close();
    }
});

test("a gate whose probe finds an overload after a quota no longer moves sessions to another account", async (t) => {
    const file = limitFile(t, "limit-accounts-");
    const accounts = pool("x");
    const g = gate({
        ...accounts.deps,
        file,
        tuning: { ...TUNING, subscriptionBackoffMs: 30 },
    });
    // The primary's quota, then x's quota, then x's probe meets an overload; the next probe waits for the test.
    const rt = fake([quota, quota, overloaded]);
    const saved = () =>
        (
            JSON.parse(readFileSync(file, "utf8")) as {
                gates: { accountId?: string; accountQuota?: boolean }[];
            }
        ).gates.map(({ accountId, accountQuota }) => [accountId ?? "p", accountQuota === true]);

    g.install(rt.models);
    const result = ask(rt, "m", "p", { sessionId: "1" });

    try {
        await until(() => rt.calls.length === 4);
        assert.deepEqual(saved().sort(), [
            ["p", true],
            ["x", false],
        ]);
        assert.deepEqual(
            rt.calls.map(({ apiKey }) => apiKey),
            [undefined, "x-key", "x-key", "x-key"],
        );
        rt.calls[3]!.end();
        assert.equal((await result).stopReason, "stop");
    } finally {
        g.close();
    }
});

test("a conversation's 502s back off and give up without holding other sessions on its model", async () => {
    const g = gate({
        conversationOf: (id) => Number(id),
        tuning: { ...TUNING, backoffMs: [150], maxTries: 2 },
    });
    // The adapter can drop the code and keep only the error's message.
    const local = { fail: "Private response ID: r123", headers: {} };
    const body = JSON.stringify({
        error: { code: "previous_response_owner_unavailable", message: local.fail },
    });
    const rt = fake([], (id) => (id === "1" ? local : { ok: true }));
    const stop = new AbortController();

    g.install(rt.models);

    const first = ask(rt, "m", "p", {
        ...httpError(502, body),
        sessionId: "1",
        signal: stop.signal,
    });

    try {
        await until(() => g.waitFor(1) !== undefined);

        const second = ask(rt, "m", "p", { sessionId: "2", signal: stop.signal });

        assert.deepEqual(
            rt.calls.map((call) => call.sessionId),
            ["1", "2"],
            "the healthy session reaches the provider while session 1 is waiting",
        );
        assert.equal((await second).stopReason, "stop");
        assert.equal(g.waitFor(1)?.reason, "p could not continue this conversation");
        assert.equal(g.waitFor(1)?.scope, "request");
        await until(() => rt.calls.length === 4);
        assert.equal(
            (await first).errorMessage,
            "p could not continue this conversation. Not waiting: it did not clear after 2 tries.",
        );
        assert.ok(rt.calls[2]!.at - rt.calls[0]!.at >= 120, "the first session backs off");
        assert.deepEqual(g.gates(), []);
    } finally {
        stop.abort();
        await first;
        g.close();
    }
});

test("an account change leaves a request's own backoff alone", async () => {
    const accounts = pool();
    const g = gate({
        ...accounts.deps,
        conversationOf: (id) => Number(id),
        tuning: { ...TUNING, backoffMs: [150], maxTries: 2 },
    });
    const local = { fail: "Private response ID: r123", headers: {} };
    const body = JSON.stringify({
        error: { code: "previous_response_owner_unavailable", message: local.fail },
    });
    const rt = fake([], local);
    const stop = new AbortController();

    g.install(rt.models);

    const first = ask(rt, "m", "p", {
        ...httpError(502, body),
        sessionId: "1",
        signal: stop.signal,
    });

    try {
        await until(() => g.waitFor(1)?.scope === "request");
        accounts.add("x");
        g.accountsChanged();
        await sleep(40);
        assert.equal(
            rt.calls.length,
            1,
            "the backoff goes on: its failure is not about the account",
        );
        await until(() => rt.calls.length === 2);
        assert.ok(rt.calls[1]!.at - rt.calls[0]!.at >= 120);
    } finally {
        stop.abort();
        await first;
        g.close();
    }
});

test("a conversation failure frees the shared canary without declaring the model recovered", async (t) => {
    const file = limitFile(t);
    const g = gate({
        file,
        conversationOf: (id) => Number(id),
        tuning: { ...TUNING, backoffMs: [15_000] },
    });
    const rt = fake();
    const stop = new AbortController();

    g.install(rt.models);

    const a = ask(rt, "m", "p", { sessionId: "1", signal: stop.signal });

    rt.calls[0]!.end("529 overloaded_error");

    try {
        await until(() => g.waitFor(1) !== undefined);

        const b = ask(rt, "m", "p", { sessionId: "2", signal: stop.signal });

        await until(() => g.waitFor(2) !== undefined);
        assert.equal(rt.calls.length, 1);
        assert.equal(g.retryNow(1), true);
        await until(() => rt.calls.length === 2);
        rt.calls[1]!.end("502 Previous response owner account is unavailable; retry later.");
        await until(() => rt.calls.length === 3);
        assert.equal(g.waitFor(1)?.scope, "request");
        assert.equal(g.waitFor(2)?.scope, "model");
        assert.equal(g.waitFor(2)?.probing, true, "only a real success opens the shared gate");
        rt.calls[2]!.end();
        assert.equal((await b).stopReason, "stop");
        assert.equal(g.waitFor(1)?.scope, "request");
        assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { version: 2, gates: [] });
    } finally {
        stop.abort();
        await a;
        g.close();
    }
});

test("waiting and giving up distinguish overload, restart, and server errors without provider text", async () => {
    for (const [status, body, expected] of [
        [502, "Bad Gateway: private detail", "p returned server errors (502)"],
        [503, "Server is draining: private detail", "p is restarting"],
        [503, '{"error":{"type":"overloaded_error"}}', "p is overloaded"],
        [529, "private detail", "p is overloaded"],
        [429, "private detail", "p's rate limit"],
    ] as const) {
        const g = gate({
            conversationOf: () => 1,
            tuning: { ...TUNING, backoffMs: [80], maxTries: 1 },
        });
        const rt = fake([], { fail: "private detail", headers: {} });
        const stop = new AbortController();
        const options = { ...httpError(status, body), sessionId: "1", signal: stop.signal };

        g.install(rt.models);

        const first = ask(rt, "m", "p", options);

        try {
            await until(() => g.waitFor(1) !== undefined);
            assert.equal(g.waitFor(1)?.reason, expected);
            await until(() => rt.calls.length === 2);

            const failed = await first;
            const behind = await ask(rt, "m", "p", options);

            assert.equal(
                failed.errorMessage,
                `${expected}. Not waiting: it did not clear after 1 try.`,
            );
            assert.equal(behind.errorMessage, failed.errorMessage);
            assert.equal(rt.calls.length, 2);
        } finally {
            stop.abort();
            g.close();
        }
    }
});

test("one canary goes when the gate may clear, and the rest wait for it and leave one by one", async () => {
    const g = gate({ tuning: { ...TUNING, backoffMs: [150] }, conversationOf: Number });
    const rt = fake([overloaded], { ok: true });

    g.install(rt.models);

    const first = ask(rt);

    await until(() => g.gates()[0]?.kind === "backoff");

    const ids = Array.from({ length: 9 }, (_, i) => i + 1);
    const rest = ids.map((id) => ask(rt, "m", "p", { sessionId: String(id) }));

    // Each wait record is published after the gate has taken that request.
    await until(() => ids.every((id) => g.waitFor(id) !== undefined));
    assert.equal(rt.calls.length, 1, "nothing goes out while the gate is closed");

    assert.ok((await stops(first, ...rest)).every((stop) => stop === "stop"));
    assert.equal(rt.calls.length, 11);

    const [canary, ...later] = rt.calls.slice(1).map((call) => call.at);

    assert.ok(
        later.every((at, i) => at >= canary! + 25 * (i + 1)),
        "released together",
    );
    assert.deepEqual(g.gates(), []);
});

test("a usage limit holds only requests for the affected provider and model", async () => {
    const g = gate({ conversationOf: Number });
    const rt = fake([{ fail: "429 usage limit. Try again in 1h" }], { ok: true });
    const stop = new AbortController();
    const options = { signal: stop.signal };

    g.install(rt.models);

    const requests = [ask(rt, "m", "p", { ...options, sessionId: "1" })];

    try {
        await until(() => g.waitFor(1) !== undefined);

        const otherModel = ask(rt, "other", "p", options);
        const otherProvider = ask(rt, "m", "other", options);
        const sameModel = ask(rt, "m", "p", { ...options, sessionId: "2" });

        requests.push(otherModel, otherProvider, sameModel);
        await until(() => g.waitFor(2) !== undefined);
        assert.equal(rt.calls.length, 3, "only the same provider and model waits");
        assert.deepEqual(await stops(otherModel, otherProvider), ["stop", "stop"]);
    } finally {
        stop.abort();
        await stops(...requests);
        g.close();
    }
});

test("the gate opens at the canary's first content, not when its whole stream ends", async () => {
    const g = gate();
    const rt = fake();

    g.install(rt.models);

    const a = ask(rt);

    rt.calls[0]!.end("529 overloaded_error");
    await until(() => g.gates()[0]?.kind === "backoff");

    const b = ask(rt);

    await until(() => rt.calls.length === 2);
    rt.calls[1]!.content();
    await until(() => rt.calls.length === 3);
    rt.calls[1]!.end();
    rt.calls[2]!.end();
    assert.deepEqual(await stops(a, b), ["stop", "stop"]);
});

const sharingLimit = {
    fail:
        "The ChatGPT user has reached their Subscription Sharing usage limit. " +
        "Ask the user to try again after their usage limit resets or use an API key instead.",
};

test("unknown-reset OpenAI subscription limits share the full budget, not overload or try caps", async () => {
    const g = gate({
        hours: () => 3_000 / 3_600_000,
        tuning: {
            ...TUNING,
            subscriptionBackoffMs: 30,
            maxBackoffMs: 10,
            maxTries: 1,
        },
    });
    const rt = fake(Array(4).fill({ ...sharingLimit, headers: {} }), { ok: true });

    g.install(rt.models);

    try {
        const first = ask(rt, "gpt-a", "openai", {
            fetch: async () => new Response("", { status: 200 }),
        });

        await until(() => g.gates().length === 1);

        const other = ask(rt, "gpt-b", "openai");

        assert.equal(g.gates()[0]!.key, "openai/gpt-a");
        assert.deepEqual(await stops(first, other), ["stop", "stop"]);
        assert.equal(rt.calls.length, 6);
    } finally {
        g.close();
    }
});

test("the six-hour subscription deadline survives restarts and never starts a fresh budget", async (t) => {
    const file = limitFile(t, "limit-subscription-");
    const clock = { now: Date.now() };
    const since = clock.now;
    const options = { file, now: () => clock.now, random: () => 0.5 };

    // An unknown reset stays a backoff, not a fabricated provider reset time.
    for (const minutes of [0, 31, 359]) {
        clock.now = since + minutes * 60_000;

        const g = gate(options);
        const rt = fake([], sharingLimit);
        const stop = new AbortController();

        g.install(rt.models);

        const result = ask(rt, "gpt", "openai", { signal: stop.signal });

        try {
            await until(
                () =>
                    g.gates()[0]?.until ===
                    Math.min(clock.now + 15 * 60_000, since + 6 * 3_600_000),
            );
            assert.equal(g.gates()[0]!.since, since);
            assert.equal(g.gates()[0]!.kind, "backoff");
            assert.equal(g.gates()[0]!.resetAt, undefined);
            assert.equal(g.gates()[0]!.refusing, undefined);
        } finally {
            stop.abort();
            await result;
            g.close();
        }
    }

    clock.now = since + 361 * 60_000;

    const expired = gate(options);
    const rt = fake([], sharingLimit);

    expired.install(rt.models);

    try {
        assert.match(
            (await ask(rt, "gpt", "openai")).errorMessage!,
            /Not waiting: it did not clear in 6 h/,
        );
        await ask(rt, "gpt", "openai");
        assert.equal(rt.calls.length, 1, "the retry layer cannot start a new six-hour wait");
    } finally {
        expired.close();
    }
});

test("OpenAI HTTP errors expose reset headers even when the SDK skips onResponse", async () => {
    const g = gate();
    const rt = fake([sharingLimit]);
    const models = {
        streamSimple(m: Model<Api>, context: unknown, options?: SimpleStreamOptions) {
            const out = createAssistantMessageEventStream();

            void (async () => {
                await options!.fetch!("https://provider.example/v1");

                const stream = rt.models.streamSimple(m, context);

                for await (const event of stream) {
                    out.push(event);
                }

                out.end(await stream.result());
            })();

            return out;
        },
    };
    const stop = new AbortController();
    const reset = Math.floor(Date.now() / 1000) + 3600;

    g.install(models);

    const result = models
        .streamSimple(
            { ...model("gpt", "openai"), api: "openai-responses" },
            {},
            {
                signal: stop.signal,
                fetch: async () =>
                    new Response("quota", {
                        status: 429,
                        headers: {
                            "x-codex-primary-reset-at": String(reset),
                            "x-codex-primary-used-percent": "100",
                        },
                    }),
            },
        )
        .result();

    try {
        await until(() => g.gates().length === 1);
        assert.equal(g.gates()[0]!.kind, "reset");
        assert.equal(g.gates()[0]!.resetAt, reset * 1000);
    } finally {
        stop.abort();
        await result;
        g.close();
    }
});

const weeklyLimit = "429 Weekly usage limit reached. It resets in 3 days.";

test("a weekly window found late moves the next check forward without ending waiting runs", async (t) => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout"] });

    const g = gate({ conversationOf: Number, tuning: { ...TUNING, maxTries: 1 } });
    const rt = fake();
    const since = Date.now();
    const cooldown = TUNING.refuseMs!;
    const stop = new AbortController();
    const options = { signal: stop.signal };

    g.install(rt.models);

    const first = ask(rt, "m", "p", { ...options, sessionId: "1" });
    const second = ask(rt, "m", "p", { ...options, sessionId: "2" });

    try {
        rt.calls[0]!.end("429 usage limit. Try again in 5h");
        await flush();
        assert.equal(g.waitFor(1)?.until, since + 5 * 3_600_000);

        rt.calls[1]!.end(weeklyLimit);
        await flush();
        assert.equal(g.waitFor(1)?.resetAt, since + 3 * 86_400_000);
        assert.equal(g.waitFor(2)?.until, since + cooldown);

        t.mock.timers.tick(cooldown - 1);
        await flush();
        assert.equal(rt.calls.length, 2);
        t.mock.timers.tick(1);
        await flush();
        assert.equal(rt.calls.length, 3, "only one canary goes at the re-check time");

        rt.calls[2]!.end(weeklyLimit);
        await flush();
        assert.equal(g.gates()[0]?.since, since);
        assert.equal(g.gates()[0]?.until, since + 2 * cooldown);
        assert.equal(
            g.gates()[0]?.refusing,
            undefined,
            "the next check still fits the wait budget",
        );

        t.mock.timers.tick(cooldown);
        await flush();
        assert.equal(rt.calls.length, 4);
        rt.calls[3]!.end();
        await flush();
        t.mock.timers.tick(30);
        await flush();
        assert.equal(rt.calls.length, 5);
        rt.calls[4]!.end();
        assert.deepEqual(await stops(first, second), ["stop", "stop"]);
    } finally {
        stop.abort();
        g.close();
    }
});

test("Retry now is one try each 30 seconds, and pressing it cannot make a shared gate give up", async () => {
    const g = gate({
        tuning: { ...TUNING, backoffMs: [60_000], maxTries: 1 },
        conversationOf: () => 7,
    });
    const rt = fake([{ fail: "429 usage limit. Try again in 1h" }, overloaded]);

    g.install(rt.models);
    void ask(rt, "m", "p", { sessionId: "s" });
    await until(() => g.waitFor(7) !== undefined);
    assert.equal(g.waitFor(7)?.retryNowAt, undefined, "no person has tried yet");

    const pressed = Date.now();

    assert.equal(g.retryNow(7), true);

    // The view says when the next press can go, so the page need not offer one the gate refuses.
    const next = g.waitFor(7)?.retryNowAt;

    assert.ok(next !== undefined && next >= pressed + 30_000 && next <= Date.now() + 30_000);
    assert.equal(g.retryNow(7), false, "a second press within 30 seconds does nothing");
    await until(() => rt.calls.length === 2);
    await until(() => g.waitFor(7)?.kind === "backoff");
    // The manual try hit overload instead of a usage limit. It does not count toward the cap or cause another try now.
    assert.equal(g.gates()[0]?.refusing, undefined);
    assert.ok(g.waitFor(7));
    assert.ok(g.gates().every((each) => Number.isFinite(each.until)));
    assert.equal(rt.calls.length, 2);
    g.close();
});

test("a canary whose failure changes the limit kind leaves no gate probing", async () => {
    const g = gate();
    const rt = fake([overloaded, { fail: "429 usage limit. Try again in 0s" }], { ok: true });

    g.install(rt.models);
    assert.equal((await ask(rt)).stopReason, "stop");
    await until(() => g.gates().length === 0);
    assert.deepEqual(g.gates(), []);
    assert.equal((await ask(rt)).stopReason, "stop", "the next request is not held for ever");
});

test("a request that was out before the gate closed, failing late, does not start a second canary", async () => {
    const g = gate();
    const rt = fake();

    g.install(rt.models);

    const a = ask(rt);
    const b = ask(rt);

    rt.calls[0]!.end("529 overloaded_error");
    await until(() => rt.calls.length === 3);
    rt.calls[1]!.end("529 overloaded_error");
    await sleep(120);
    assert.equal(rt.calls.length, 3, "no second canary");
    rt.calls[2]!.end();
    await until(() => rt.calls.length === 4);
    rt.calls[3]!.end();
    assert.deepEqual(await stops(a, b), ["stop", "stop"]);
});

test("a request's tries and deadline hold when the limit kind keeps changing", async () => {
    const alternate = (length: number): Step[] =>
        Array.from({ length }, (_, i) => ({
            fail: i % 2 === 0 ? "529 overloaded_error" : "429 usage limit. Try again in 25ms",
        }));
    const capped = fake(alternate(30));

    gate({ tuning: { ...TUNING, maxTries: 3, backoffMs: [20] } }).install(capped.models);

    assert.match((await ask(capped)).errorMessage!, /Not waiting: it did not clear after 3 tries/);
    assert.equal(capped.calls.length, 4);

    const timed = fake(alternate(60));
    const started = Date.now();

    gate({
        hours: () => 60 / 3_600_000,
        tuning: { ...TUNING, maxTries: 40, backoffMs: [25] },
    }).install(timed.models);
    assert.match((await ask(timed)).errorMessage!, /Not waiting/);
    assert.ok(timed.calls.at(-1)!.at - started <= 80, "no request after the deadline");
});

test("a reset too far away refuses at once, and the refusal survives a restart", async (t) => {
    const file = limitFile(t);
    const options = { file, hours: () => 1, tuning: TUNING };
    const first = gate(options);
    const rt = fake([{ fail: "429 rate_limit_error retryDelay: 604800s" }], { ok: true });

    first.install(rt.models);
    assert.match((await ask(rt)).errorMessage!, /Not waiting: it resets in 7 d/);
    // Pi Durable's own retries meet the refusal: no request, no second wait.
    assert.match((await ask(rt)).errorMessage!, /Not waiting/);
    assert.equal(rt.calls.length, 1);
    first.close();

    const second = gate(options);
    const rt2 = fake([], { ok: true });

    second.install(rt2.models);
    assert.match((await ask(rt2)).errorMessage!, /Not waiting/);
    assert.equal(rt2.calls.length, 0, "the same limit sends nothing until it ends");
    second.close();
});

test("a refusing long limit lets only one request re-check after its cooldown", async (t) => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout"] });

    const file = limitFile(t);
    const options = { file, hours: () => 100 / 3_600_000, random: () => 0.5 };
    const cooldown = TUNING.refuseMs!;
    const first = gate(options);
    const rt = fake([{ fail: weeklyLimit }]);

    first.install(rt.models);

    try {
        assert.match((await ask(rt)).errorMessage!, /Not waiting: it resets in 3 d/);
        assert.equal(first.gates()[0]?.refusing, true);
    } finally {
        first.close();
    }

    t.mock.timers.tick(cooldown - 1);

    const g = gate(options);
    const probe = fake();

    g.install(probe.models);

    try {
        assert.match((await ask(probe)).errorMessage!, /Not waiting/);
        assert.equal(probe.calls.length, 0);
        t.mock.timers.tick(1);

        const firstProbe = ask(probe);
        const behind = ask(probe);

        await Promise.resolve();
        assert.equal(probe.calls.length, 1, "only the canary sends a request");
        probe.calls[0]!.end(weeklyLimit);
        assert.deepEqual(await stops(firstProbe, behind), ["error", "error"]);
        assert.equal(g.gates()[0]?.refusing, true);
        assert.equal(g.gates()[0]?.until, Date.now() + cooldown);

        t.mock.timers.tick(cooldown);

        const recovered = ask(probe);

        await Promise.resolve();
        assert.equal(probe.calls.length, 2);
        probe.calls[1]!.end(overloaded.fail);
        await flush();
        assert.equal(g.gates()[0]?.refusing, undefined, "overload does not renew the long refusal");
        assert.equal(g.gates()[0]?.until, Date.now() + 30);
        assert.equal(g.gates()[0]?.since, Date.now(), "the new limit gets a fresh wait budget");

        t.mock.timers.tick(30);
        await flush();
        assert.equal(probe.calls.length, 3);
        probe.calls[2]!.end();
        assert.equal((await recovered).stopReason, "stop");
        assert.deepEqual(g.gates(), []);
    } finally {
        g.close();
    }
});

test("a gate nobody waits at, past its deadline, lets one request go as canary; a second limit failure gives up", async (t) => {
    // A request waits 15 minutes at a gate (one hour allowed) and is stopped; a new request comes 70 minutes later.
    const clock = { now: Date.now() };
    const options = {
        file: limitFile(t),
        hours: () => 1,
        now: () => clock.now,
        random: () => 0.5,
        tuning: { ...TUNING, backoffMs: [15 * 60_000] },
    };
    const stop = new AbortController();
    const g = gate(options);
    const rt = fake([], overloaded);

    g.install(rt.models);

    const stopped = ask(rt, "m", "p", { signal: stop.signal });

    await until(() => g.gates().length === 1);
    stop.abort();
    assert.equal((await stopped).stopReason, "aborted");
    clock.now += 70 * 60_000;

    // The limit may have cleared: one request goes, with no refusal first. It meets the limit again: now it gives up.
    assert.match((await ask(rt)).errorMessage!, /Not waiting/);
    assert.equal(rt.calls.length, 2);
    assert.match((await ask(rt)).errorMessage!, /Not waiting/);
    assert.equal(rt.calls.length, 2, "the refusal that follows sends nothing");
    g.close();
});

test("a missing or damaged file means no limit is known", (t) => {
    const file = limitFile(t);

    assert.equal(gate({ file }).gates().length, 0);

    for (const text of ["", "{", '{"version":1,"gates":[null,1,{"key":3}]}']) {
        writeFileSync(file, text);
        assert.equal(gate({ file }).gates().length, 0, text);
    }
});

test("provider-wide gates from older versions are ignored; model gates still load", (t) => {
    const file = limitFile(t);
    const now = Date.now();
    const kept = { state: "waiting", kind: "reset", since: now, until: now + 3_600_000, tries: 1 };
    const gates = [
        { ...kept, key: "openai", scope: "account", provider: "openai" },
        { ...kept, key: "anthropic", scope: "account", provider: "anthropic" },
        { ...kept, key: "openai/gpt", scope: "model", provider: "openai", modelId: "gpt" },
    ];

    for (const version of [1, 2]) {
        writeFileSync(file, JSON.stringify({ version, gates }));
        assert.deepEqual(
            gate({ file })
                .gates()
                .map((each) => each.key),
            ["openai/gpt"],
        );
    }
});

test("saved gateway account gates from before 0.31.3 are dropped on load and never block namespaced routes", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "limit-gate-")), "provider-limits.json");
    const now = Date.now();
    const kept = (provider: string) => ({
        ...{ state: "refusing", key: provider, scope: "account", provider, kind: "reset" },
        ...{ since: now, until: now + 3_600_000, subscription: true, reason: "429", tries: 1 },
    });
    const gates = [
        kept("openrouter"),
        kept("vercel-ai-gateway"),
        kept("cloudflare-ai-gateway"),
        kept("gateway"),
        kept("openai"),
    ];

    writeFileSync(file, JSON.stringify({ version: 2, gates }));
    const g = gate({ file });

    assert.deepEqual(g.gates(), [], "live never restores account-wide gates");

    const rt = fake([], { ok: true });

    g.install(rt.models);

    try {
        // Neither a known gateway nor a custom gateway inherits an old account gate.
        assert.equal((await ask(rt, "anthropic/claude-sonnet-4", "openrouter")).stopReason, "stop");
        assert.equal((await ask(rt, "vendor-b/model-2", "gateway")).stopReason, "stop");
        assert.equal(rt.calls.length, 2);
    } finally {
        g.close();
    }
});

test("a refusing weekly limit on one gateway route does not block another model on the same gateway", async () => {
    // Refuse when the next check exceeds the wait budget, not just because the reset does.
    const g = gate({ hours: () => 1 / 3600, tuning: { ...TUNING, refuseMs: 30_000 } });
    const headers = {
        "x-codex-secondary-used-percent": "100",
        "x-codex-secondary-window-minutes": "10080",
        "x-codex-secondary-reset-after-seconds": "604800",
    };
    const rt = fake([{ fail: "429 usage_limit_reached", headers }], { ok: true });

    g.install(rt.models);

    try {
        const first = await ask(rt, "vendor-a/model-1", "gateway", {
            fetch: async () => new Response("usage_limit_reached", { status: 429, headers }),
        });

        assert.equal(first.stopReason, "error");
        assert.match(
            first.errorMessage!,
            /Not waiting: it resets in 7 d.*next check is after Pi Pocket.s wait limit/,
        );
        assert.equal(rt.calls.length, 1);
        assert.equal(g.gates().length, 1);
        assert.equal(g.gates()[0]!.key, "gateway/vendor-a/model-1");
        assert.equal(g.gates()[0]!.scope, "model");
        assert.equal(g.gates()[0]!.refusing, true);

        const retry = await ask(rt, "vendor-a/model-1", "gateway");

        assert.equal(retry.stopReason, "error");
        assert.equal(retry.errorMessage, first.errorMessage);
        assert.equal(rt.calls.length, 1, "retrying the same route refuses locally without sending");

        const other = await ask(rt, "vendor-b/model-2", "gateway");

        assert.equal(other.stopReason, "stop");
        assert.equal(
            rt.calls.length,
            2,
            "switching to another route on the gateway passes through",
        );
    } finally {
        g.close();
    }
});

test("an adapter that refuses a custom fetch (Google) gets none", async () => {
    const rt = fake([], { ok: true });

    gate().install(rt.models);
    await rt.models.streamSimple({ ...model(), api: "google-generative-ai" }, {} as never).result();
    await ask(rt);
    assert.equal(rt.calls[0]!.fetch, undefined);
    assert.equal(typeof rt.calls[1]!.fetch, "function");
});
