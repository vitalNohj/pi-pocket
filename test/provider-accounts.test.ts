import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { CODEX_PROVIDER, ProviderAccounts } from "../src/server/provider-accounts.ts";

const A = "openai-codex~11111111-1111-4111-8111-111111111111";
const B = "openai-codex~22222222-2222-4222-8222-222222222222";

function token(account: string) {
    const claims = { "https://api.openai.com/auth": { chatgpt_account_id: account } };

    return `header.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.signature`;
}

function credential(account: string, expires = Date.now() + 3_600_000) {
    return { type: "oauth", access: token(account), refresh: `refresh-${account}`, expires };
}

test("extra Codex credentials are stable across reopens and separate from the original sign-in", async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "pocket-provider-accounts-"));

    t.after(() => rm(dir, { recursive: true, force: true }));
    const file = join(dir, "extra-auth.json");
    const primary = { isUsingOAuth: (provider: string) => provider === CODEX_PROVIDER };

    await writeFile(file, JSON.stringify({ [A]: credential("a"), [B]: credential("b") }), {
        mode: 0o600,
    });
    const accounts = await ProviderAccounts.open(primary, file);

    assert.deepEqual(await accounts.list(), [
        { id: CODEX_PROVIDER, provider: CODEX_PROVIDER, primary: true },
        { id: A, provider: CODEX_PROVIDER, primary: false },
        { id: B, provider: CODEX_PROVIDER, primary: false },
    ]);
    assert.equal(await accounts.token(A), token("a"));
    assert.equal(await accounts.token(B), token("b"));
    assert.equal(await accounts.token(CODEX_PROVIDER), undefined);
    assert.equal(await accounts.remove(CODEX_PROVIDER), false);
    assert.equal(await accounts.remove(A), true);
    assert.equal(await accounts.token(A), undefined);
    await accounts.settle();

    const reopened = await ProviderAccounts.open(primary, file);

    assert.deepEqual(
        (await reopened.list()).map(({ id }) => id),
        [CODEX_PROVIDER, B],
    );
    assert.equal(await reopened.token(B), token("b"));
    await reopened.settle();
});

test("Pi's built-in device sign-in creates a new account without overwriting an existing one", async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "pocket-provider-login-"));

    t.after(() => rm(dir, { recursive: true, force: true }));
    const file = join(dir, "extra-auth.json");
    const accounts = await ProviderAccounts.open({ isUsingOAuth: () => true }, file);
    let issued = 0;

    t.mock.method(globalThis, "fetch", async (url: string) => {
        switch (url) {
            case "https://auth.openai.com/api/accounts/deviceauth/usercode":
                return Response.json({ device_auth_id: "device", user_code: "test", interval: 0 });
            case "https://auth.openai.com/api/accounts/deviceauth/token":
                return Response.json({ authorization_code: "code", code_verifier: "verifier" });
            case "https://auth.openai.com/oauth/token":
                issued++;

                return Response.json({
                    access_token: token(`account-${issued}`),
                    refresh_token: `refresh-${issued}`,
                    expires_in: 3600,
                });
            default:
                throw new Error(`Unexpected OAuth endpoint ${url}`);
        }
    });
    const interaction = { prompt: async () => "device_code", notify: () => {} };
    const a = await accounts.add(interaction);
    const b = await accounts.add(interaction);

    assert.notEqual(a.id, b.id);
    assert.deepEqual(
        (await accounts.list()).map(({ id }) => id),
        [CODEX_PROVIDER, a.id, b.id],
    );
    assert.deepEqual(await Promise.all([accounts.token(a.id), accounts.token(b.id)]), [
        token("account-1"),
        token("account-2"),
    ]);
    await accounts.settle();
});

test("concurrent requests renew just their own expired account and keep Pi's rotated credential", async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "pocket-provider-refresh-"));

    t.after(() => rm(dir, { recursive: true, force: true }));
    const file = join(dir, "extra-auth.json");
    const originalB = credential("b");

    await writeFile(file, JSON.stringify({ [A]: credential("a", 0), [B]: originalB }), {
        mode: 0o600,
    });
    const refreshed = token("a-refreshed");
    const fetch = t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
        assert.equal(url, "https://auth.openai.com/oauth/token");
        assert.equal((init.body as URLSearchParams).get("refresh_token"), "refresh-a");

        return Response.json({
            access_token: refreshed,
            refresh_token: "new-refresh-a",
            expires_in: 3600,
        });
    });
    const accounts = await ProviderAccounts.open({ isUsingOAuth: () => false }, file);

    assert.deepEqual(await Promise.all([accounts.token(A), accounts.token(B), accounts.token(A)]), [
        refreshed,
        originalB.access,
        refreshed,
    ]);
    await accounts.settle();
    assert.equal(fetch.mock.callCount(), 1);
    const stored = JSON.parse(await readFile(file, "utf8"));

    assert.equal(stored[A].refresh, "new-refresh-a");
    assert.deepEqual(stored[B], originalB);
});
