// Quota bound to a route (`route-quota.ts`, `LinkedSessionsApi.quota`): a model's numbers count only for the base URL and
// credential its request took, a read has start's checks of who may start, and no credential leaves the server.
import {
    addPerson,
    type App,
    cleanUp,
    context,
    newSession,
    openApp,
    owner,
    root,
    say,
    scriptedModel,
} from "./helpers.ts";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { WaitView } from "../src/server/limit-gate.ts";
import type { ConversationId } from "@earendil-works/pi-durable";
import { TurnsDoc } from "../src/server/docs.ts";
import { RouteQuotaStore } from "../src/server/route-quota.ts";

const KEY = "sk-route-quota-secret";
const API = "openai-completions";

let app: App;
let baseUrl: string;
let server: ReturnType<typeof createServer>;
/** The limit headers the gateway sends with its next answers. */
let limits: Record<string, string> = {};
const seenKeys: string[] = [];

before(async () => {
    server = createServer((request, response) => {
        seenKeys.push(String(request.headers.authorization));
        request.resume();
        request.on("end", () => {
            response.writeHead(200, { "content-type": "text/event-stream", ...limits });

            const chunk = (delta: object, finish: string | null) =>
                `data: ${JSON.stringify({
                    id: "c",
                    object: "chat.completion.chunk",
                    created: 0,
                    model: "m",
                    choices: [{ index: 0, delta, finish_reason: finish }],
                })}\n\n`;

            response.end(
                `${chunk({ role: "assistant", content: "ok" }, null)}${chunk({}, "stop")}data: [DONE]\n\n`,
            );
        });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/v1`;
    app = await openApp(scriptedModel(), join(root, "data"));
    await app.customProviders.create({
        name: "Quota Gateway",
        baseUrl,
        apiKey: KEY,
        models: ["fast", "slow"],
    });
    await app.setSubagentModels(owner(app), ["quota-gateway/fast", "quota-gateway/slow"]);
});

after(async () => {
    server?.close();
    await app?.close();
    cleanUp();
});

/** A session with someone Pi works for: a read acts as them. */
async function source(): Promise<ConversationId> {
    const id = await newSession(app);

    await say(app, id, "hello");

    return id;
}

/** One request of the model, as a session's would go, with `apiKey` in place of its own when given. */
async function ask(modelId: string, apiKey?: string): Promise<void> {
    const model = app.models.getModel("quota-gateway", modelId)!;
    const answer = await app.models.completeSimple(
        model,
        { messages: [{ role: "user", content: "hi", timestamp: 0 }] },
        apiKey === undefined ? {} : { apiKey },
    );

    assert.equal(answer.stopReason, "stop", answer.errorMessage ?? "");
}

const quota = (id: ConversationId, model?: string) =>
    app.linkedSessions.quota(id, model === undefined ? {} : { model });

/** No key, header, or address of the gateway is in what a read gives. */
function noCredential(result: unknown): void {
    const text = JSON.stringify(result);

    for (const secret of [KEY, "sk-other-key", "127.0.0.1", "Bearer", "authorization"]) {
        assert.ok(!text.includes(secret), `${secret} is not in ${text}`);
    }
}

test("a route with a response gives its windows; another model of the provider stays unknown", async () => {
    const id = await source();
    const before = await quota(id, "quota-gateway/fast");

    assert.equal(before.model, "quota-gateway/fast");
    assert.deepEqual(before.windows, []);
    assert.equal(before.unknown, "no-observation");
    assert.equal(before.observedAt, undefined);

    limits = {
        "x-codex-primary-used-percent": "40",
        "x-codex-primary-window-minutes": "300",
        "x-codex-primary-reset-after-seconds": "3600",
        "x-codex-secondary-used-percent": "99.6",
        "x-codex-secondary-window-minutes": "10080",
        "x-codex-secondary-reset-after-seconds": "86400",
    };
    const sent = Date.now();

    await ask("fast");
    assert.equal(seenKeys.at(-1), `Bearer ${KEY}`, "the request carried the stored key");

    const after = await quota(id, "quota-gateway/fast");

    assert.equal(after.unknown, undefined);
    assert.equal(after.source, "response");
    assert.ok(after.observedAt !== undefined && after.observedAt >= sent);
    assert.ok(after.checkedAt >= after.observedAt);
    assert.deepEqual(
        after.windows.map(({ resetAt: _resetAt, ...rest }) => rest),
        [
            { id: "primary", label: "5-hour window", usedPercent: 40, state: "ok" },
            // Less than one percent left is not none: 99 used, and the window is not limited.
            { id: "secondary", label: "Weekly window", usedPercent: 99, state: "low" },
        ],
    );
    assert.ok(Math.abs(after.windows[0]!.resetAt! - (after.observedAt + 3_600_000)) < 1000);
    noCredential(after);

    // The other model of the same gateway answered nothing yet: its quota is not this one's.
    assert.equal((await quota(id, "quota-gateway/slow")).unknown, "no-observation");
});

test("a response on another credential, or one with no limits, gives no numbers", async () => {
    const id = await source();

    limits = { "x-codex-primary-used-percent": "10" };
    await ask("slow", "sk-other-key");
    assert.equal(seenKeys.at(-1), "Bearer sk-other-key");

    const other = await quota(id, "quota-gateway/slow");

    assert.deepEqual(other.windows, []);
    assert.equal(other.unknown, "other-credential");
    assert.equal(other.observedAt, undefined, "nothing of another route is told");
    noCredential(other);

    limits = {};
    await ask("slow");

    const silent = await quota(id, "quota-gateway/slow");

    assert.deepEqual(silent.windows, []);
    assert.equal(silent.unknown, "not-reported");
    noCredential(silent);
});

test("a sign-in or sign-out leaves nothing known", async () => {
    const id = await source();

    limits = { "x-codex-primary-used-percent": "5" };
    await ask("fast");
    assert.equal((await quota(id, "quota-gateway/fast")).source, "response");

    // The owner saves the key again in Providers: a sign-out and a sign-in.
    await app.customProviders.update("quota-gateway", { apiKey: KEY });
    assert.equal((await quota(id, "quota-gateway/fast")).unknown, "no-observation");
});

test("a read has start's checks of who may start, and starts nothing", async () => {
    const id = await source();
    const count = app.sessions().length;

    // Nobody Pi works for.
    const idle = await newSession(app);

    await assert.rejects(quota(idle, "quota-gateway/fast"), /works for someone/);

    // A guest invited to this one session cannot start sessions, so they read no quota of a start.
    const guest = (await addPerson(app, "Guest", "guest", [String(id)])).user;
    const { submissionId } = await app.commands.submit(id, guest, {
        text: "hello",
        requestId: "guest",
    });

    await (await app.harness.submission(submissionId, context))!.wait(context);
    await assert.rejects(quota(id, "quota-gateway/fast"), (error: Error & { status?: number }) => {
        assert.equal(error.status, 403);
        assert.match(error.message, /cannot start new ones/);
        noCredential(error.message);

        return true;
    });
    await say(app, id, "back to the owner");

    // A model that start would refuse: not on the owner's list, or not a model at all.
    await assert.rejects(quota(id, "faux/faux-2"), /not allowed/);
    await assert.rejects(quota(id), /A model is required/);

    // A linked session cannot start sessions, so it reads no quota of a start.
    const { session: worker } = await app.linkedSessions.start(
        id,
        { message: "a task", model: "quota-gateway/fast", report: "none" },
        "worker",
    );

    await assert.rejects(quota(worker, "quota-gateway/fast"), /cannot start/);

    // Someone else has the turn.
    const driver = (await addPerson(app, "Driver", "guest")).user;

    await app.harness.commit(async (tx) => {
        Object.assign(await tx.doc(TurnsDoc, id), { on: true, driver: driver.id, asks: [] });
    }, context);
    await assert.rejects(quota(id, "quota-gateway/fast"), /driving/);
    await app.harness.commit(async (tx) => {
        Object.assign(await tx.doc(TurnsDoc, id), { on: false });
    }, context);

    // Plan mode and the spend limit hold a start back, not a read.
    await app.commands.setPlan(id, owner(app), true);
    assert.equal((await quota(id, "quota-gateway/fast")).model, "quota-gateway/fast");
    await app.commands.setPlan(id, owner(app), false);

    assert.equal(
        app.sessions().length,
        count + 2,
        "only the idle session and the worker were made",
    );
});

test("the store binds a credential by HMAC, normalizes used percent, and drops a passed reset", () => {
    let now = 1_000_000;
    const store = new RouteQuotaStore(() => now);
    const headers = new Headers({ authorization: `Bearer ${KEY}` });
    const binding = store.binding(
        "p",
        API,
        "https://gw.example/v1/chat/completions?x=1",
        headers,
        undefined,
    )!;

    assert.equal(binding.target, "https://gw.example/v1/chat/completions");
    assert.ok(!JSON.stringify(binding).includes(KEY));

    const identity = store.identity("p", API, "https://gw.example/v1/", { apiKey: KEY }, undefined);
    const elsewhere = store.identity(
        "p",
        API,
        "https://other.example/v1",
        { apiKey: KEY },
        undefined,
    );

    store.record("p", "claude-sonnet-9", binding, {
        status: 200,
        headers: {
            "anthropic-ratelimit-unified-5h-utilization": "0.995",
            "anthropic-ratelimit-unified-5h-reset": String(now / 1000 + 60),
            "anthropic-ratelimit-unified-7d-utilization": "1",
            "anthropic-ratelimit-unified-7d-status": "rejected",
        },
    });

    const read = store.read("p", "claude-sonnet-9", identity);

    assert.deepEqual(
        read.windows.map((window) => [window.id, window.usedPercent, window.state]),
        [
            ["5h", 99, "low"],
            ["7d", 100, "limited"],
        ],
    );
    assert.equal(store.read("p", "claude-sonnet-9", elsewhere).unknown, "other-credential");

    // A subscription is its sign-in: the next sign-in is another account.
    const signedIn = store.binding("q", API, "https://sub.example/v1/messages", new Headers(), 3)!;

    store.record("q", "m", signedIn, {
        status: 200,
        headers: {
            "x-codex-primary-used-percent": "1",
            "x-codex-primary-reset-after-seconds": "60",
        },
    });
    assert.equal(
        store.read("q", "m", store.identity("q", API, "https://sub.example", undefined, 3)).source,
        "response",
    );
    assert.equal(
        store.read("q", "m", store.identity("q", API, "https://sub.example", undefined, 4)).unknown,
        "other-credential",
    );

    now += 61_000;
    assert.equal(
        store.read("q", "m", store.identity("q", API, "https://sub.example", undefined, 3)).unknown,
        "reset-passed",
    );
});

test("a route matches only with every credential in its own header; one shared or swapped value is another account", () => {
    const store = new RouteQuotaStore(() => 1_000_000);
    const url = "https://gw.example/v1/messages";
    const sent = store.binding(
        "p",
        API,
        url,
        new Headers({ authorization: "Bearer shared", "x-api-key": "account-a" }),
        undefined,
    )!;

    store.record("p", "m", sent, {
        status: 200,
        headers: { "x-codex-primary-used-percent": "30" },
    });

    const same = store.identity(
        "p",
        API,
        "https://gw.example/v1",
        { apiKey: "account-a", headers: { Authorization: "Bearer shared" } },
        undefined,
    );
    const other = store.identity(
        "p",
        API,
        "https://gw.example/v1",
        { apiKey: "account-b", headers: { Authorization: "Bearer shared" } },
        undefined,
    );
    const fewer = store.identity(
        "p",
        API,
        "https://gw.example/v1",
        { apiKey: "account-a" },
        undefined,
    );

    assert.equal(store.read("p", "m", same).source, "response");
    assert.equal(store.read("p", "m", other).unknown, "other-credential");
    assert.equal(store.read("p", "m", fewer).unknown, "other-credential");

    // The same two values, each in the other's header: the account a gateway bills by its header changed.
    const swapped = store.binding(
        "p",
        API,
        url,
        new Headers({ authorization: "Bearer account-a", "x-api-key": "shared" }),
        undefined,
    )!;

    store.record("p", "m", swapped, {
        status: 200,
        headers: { "x-codex-primary-used-percent": "30" },
    });
    assert.equal(store.read("p", "m", same).unknown, "other-credential");

    // The configured header carries the key's own value, and the adapter's header did not go: not this route.
    const own = store.identity(
        "p",
        API,
        "https://gw.example/v1",
        { apiKey: "account-a", headers: { "x-api-key": "account-a" } },
        undefined,
    );

    store.record(
        "p",
        "m",
        store.binding("p", API, url, new Headers({ "x-api-key": "account-a" }), undefined)!,
        {
            status: 200,
            headers: { "x-codex-primary-used-percent": "30" },
        },
    );
    assert.equal(store.read("p", "m", own).unknown, "other-credential");

    // The key went twice, once in a configured header since removed: a new request would send it once.
    store.record(
        "p",
        "m",
        store.binding(
            "p",
            API,
            url,
            new Headers({ authorization: "Bearer account-a", "x-api-key": "account-a" }),
            undefined,
        )!,
        { status: 200, headers: { "x-codex-primary-used-percent": "30" } },
    );
    assert.equal(store.read("p", "m", fewer).unknown, "other-credential");
    assert.equal(
        store.read("p", "m", own).source,
        "response",
        "with the header still configured, it is the same",
    );

    // Another adapter puts the key elsewhere: another route, even with the same values.
    store.record("p", "m", sent, {
        status: 200,
        headers: { "x-codex-primary-used-percent": "30" },
    });
    assert.equal(store.read("p", "m", same).source, "response");
    assert.equal(
        store.read("p", "m", { ...same, api: "anthropic-messages" }).unknown,
        "other-credential",
    );

    // Only the configured shared header went, without the key that picks the account: the gateway's default account.
    store.record(
        "p",
        "m",
        store.binding("p", API, url, new Headers({ authorization: "Bearer shared" }), undefined)!,
        {
            status: 200,
            headers: { "x-codex-primary-used-percent": "30" },
        },
    );
    assert.equal(store.read("p", "m", same).unknown, "other-credential");

    // A key that would go, and a request that carried none: not the same route either.
    store.record("p", "m", store.binding("p", API, url, new Headers(), undefined)!, {
        status: 200,
        headers: { "x-codex-primary-used-percent": "30" },
    });
    assert.equal(store.read("p", "m", fewer).unknown, "other-credential");

    // No key and no credential header on either side: a gateway that needs none.
    assert.equal(
        store.read("p", "m", store.identity("p", API, "https://gw.example/v1", {}, undefined))
            .source,
        "response",
    );
});

test("a later response with no limits on the same route replaces the numbers; a server error does not", () => {
    const store = new RouteQuotaStore(() => 1_000_000);
    const binding = store.binding(
        "p",
        API,
        "https://gw.example/v1/chat/completions",
        new Headers({ authorization: `Bearer ${KEY}` }),
        undefined,
    )!;
    const identity = store.identity("p", API, "https://gw.example/v1", { apiKey: KEY }, undefined);

    // A window with no reset time: nothing else would ever make it go.
    store.record("p", "m", binding, {
        status: 200,
        headers: { "x-codex-primary-used-percent": "30" },
    });
    store.record("p", "m", binding, { status: 503, headers: {} });
    assert.equal(store.read("p", "m", identity).source, "response");
    store.record("p", "m", binding, { status: 200, headers: {} }, 1_000_500);

    const read = store.read("p", "m", identity);

    assert.deepEqual(read.windows, []);
    assert.equal(read.unknown, "not-reported");
    assert.equal(read.observedAt, 1_000_500);
});

test("held is when the gate lets the next request try, not the provider's reset", async (t) => {
    const id = await source();
    const now = Date.now();
    const gate = (over: Partial<WaitView>): WaitView => ({
        key: "k" as WaitView["key"],
        provider: "quota-gateway",
        modelId: "fast",
        scope: "model",
        kind: "reset",
        since: now,
        until: now + 300_000,
        resetAt: now + 5 * 86_400_000,
        reason: "usage limit",
        tries: 1,
        probing: false,
        ...over,
    });

    t.mock.method(app.limits, "gates", () => [
        gate({}),
        // Another model's hold and one request's own are not this model's.
        gate({ modelId: "slow", until: now + 900_000 }),
        gate({ scope: "request", until: now + 900_000 }),
    ]);

    const read = await quota(id, "quota-gateway/fast");

    assert.deepEqual(read.held, { until: now + 300_000, reason: "usage limit" });
});
