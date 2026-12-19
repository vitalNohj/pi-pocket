import { cleanUp, openApp, root, scriptedModel } from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, test } from "node:test";
import { CODEX_PROVIDER } from "../src/server/provider-accounts.ts";

const A = "openai-codex~11111111-1111-4111-8111-111111111111";
const B = "openai-codex~22222222-2222-4222-8222-222222222222";

function credential(account: string) {
    const claims = { "https://api.openai.com/auth": { chatgpt_account_id: account } };
    const access = `header.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.signature`;

    return {
        type: "oauth",
        access,
        refresh: `refresh-${account}`,
        expires: Date.now() + 3_600_000,
    };
}

after(cleanUp);

test("a Codex quota failure switches the account, not the model, and the next turn stays there", async () => {
    const dataDir = join(root, "routing");
    const accounts = join(dataDir, "provider-accounts");

    await mkdir(accounts, { recursive: true });
    await writeFile(
        join(accounts, "auth.json"),
        JSON.stringify({ [A]: credential("A"), [B]: credential("B") }),
        { mode: 0o600 },
    );
    let app = await openApp(scriptedModel(), dataDir);

    try {
        const model = app.models.getModels(CODEX_PROVIDER)[0]!;
        const sent: (string | null)[] = [];
        const limited = new Set(["A"]);

        const fetch = async (input: string | URL | Request, init?: RequestInit) => {
            assert.equal(String(input), "https://chatgpt.com/backend-api/codex/responses");
            const headers = new Headers(init?.headers);
            const account = headers.get("chatgpt-account-id");

            assert.ok(account === "A" || account === "B");
            assert.equal(headers.get("authorization"), `Bearer ${credential(account).access}`);
            sent.push(account);

            if (limited.has(account)) {
                return Response.json(
                    { error: { code: "usage_limit_reached", message: "Usage limit reached" } },
                    {
                        status: 429,
                        headers: {
                            "x-codex-primary-used-percent": "100",
                            "x-codex-primary-reset-after-seconds": "3600",
                        },
                    },
                );
            }

            const usage = {
                type: "codex.rate_limits",
                rate_limits: {
                    primary: { used_percent: account === "A" ? 10 : 80, window_minutes: 300 },
                },
            };

            return new Response(
                `data: ${JSON.stringify(usage)}\n\n` +
                    'data: {"type":"response.completed","response":{"status":"completed","output":[]}}\n\n',
            );
        };

        const ask = (sessionId: string) =>
            app.models
                .streamSimple(
                    model,
                    {
                        messages: [{ role: "user", content: "hello", timestamp: Date.now() }],
                    },
                    { fetch, transport: "sse", maxRetries: 0, sessionId },
                )
                .result();
        const first = await ask("one");

        assert.equal(first.stopReason, "stop", first.errorMessage ?? "first request");
        assert.equal(first.provider, CODEX_PROVIDER);
        assert.equal(first.model, model.id);
        assert.deepEqual(sent, ["A", "B"]);
        assert.deepEqual(
            app.limits.gates().map(({ accountId }) => accountId),
            [A],
        );

        await app.close();
        app = await openApp(scriptedModel(), dataDir);
        assert.deepEqual(
            app.limits.gates().map(({ accountId }) => accountId),
            [A],
        );

        // A is open after the restart, but the existing session still uses B.
        limited.delete("A");
        app.limits.reset(A);
        const [same, newSession] = await Promise.all([ask("one"), ask("two")]);

        assert.equal(same.stopReason, "stop", same.errorMessage ?? "existing session");
        assert.equal(newSession.stopReason, "stop", newSession.errorMessage ?? "new session");
        assert.deepEqual(sent.slice(2).sort(), ["A", "B"]);
        const left = (id: string) =>
            app.usage.view({ id, name: id, kind: "subscription" }).windows[0]?.left;

        assert.equal(left(A), 90);
        assert.equal(left(B), 20);
        assert.equal(left(CODEX_PROVIDER), undefined);
        assert.equal(app.models.getProvider(A), undefined);
        assert.equal(app.models.getProvider(B), undefined);
        assert.equal(await app.models.getAuth(CODEX_PROVIDER), undefined);
    } finally {
        await app.close();
    }
});
