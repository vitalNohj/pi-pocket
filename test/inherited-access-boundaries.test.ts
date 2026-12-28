import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ConversationId } from "@earendil-works/pi-durable";
import { computerNamed } from "../src/server/agent-computers.ts";
import type { PocketApp } from "../src/server/app.ts";
import type { User } from "../src/server/config.ts";
import { CustomProviders } from "../src/server/custom-providers.ts";
import { filePolicy } from "../src/server/file-policy.ts";
import { conversationRoutes } from "../src/server/http/conversation-routes.ts";

test("computer selection gives an exact ID precedence and refuses duplicate titles", () => {
    const titles = new Map([
        ["a", "Shared title"],
        ["b", "Shared title"],
        ["c", "a"],
    ]);
    const app = {
        config: { runners: ["c", "b", "a"].map((id) => ({ id })) },
        policy: { mayStart: () => true },
        computerTitle: (id: string) => titles.get(id) ?? "Server",
    } as unknown as PocketApp;
    const person = { id: "reader" };

    assert.equal(computerNamed(app, person, "a"), "a");
    assert.throws(() => computerNamed(app, person, "Shared title"));
});

const id = 1 as unknown as ConversationId;
const user = { id: "reader" } as User;

for (const [name, path, parts] of [
    ["artifact", "artifacts/sample/download", ["artifacts", "sample", "download"]],
    ["history window", "history?around=1", ["history"]],
    ["history page", "history", ["history"]],
] as const) {
    test(`checks visibility at the response boundary for the ${name}`, async () => {
        const steps: string[] = [];
        const app = {
            policy: { isOwner: () => false },
            requireSee(person: User, session: ConversationId) {
                assert.equal(person, user);
                assert.equal(session, id);
                steps.push("check");
            },
            async artifactBundle() {
                steps.push("read");

                return { meta: { type: "markdown" }, content: "Sample", version: 1, assets: [] };
            },
            transcripts: {
                async history() {
                    steps.push("read");

                    return [];
                },
                async historyAround() {
                    steps.push("read");

                    return [];
                },
            },
        } as unknown as PocketApp;
        const response = {
            writeHead: () => steps.push("send"),
            end() {},
        } as unknown as ServerResponse;

        await conversationRoutes(
            {
                app,
                request: { method: "GET" } as IncomingMessage,
                response,
                url: new URL(`http://fixture.invalid/api/c/1/${path}`),
                user,
            },
            id,
            ["c", "1", ...parts],
        );
        assert.deepEqual(steps, ["read", "check", "send"]);
    });
}

test("a board stop passes the displayed run ID and refuses a stale run", async () => {
    const app = {
        commands: {
            async abort(session: ConversationId, person: User, target: unknown) {
                assert.equal(session, id);
                assert.equal(person, user);
                assert.deepEqual(target, { by: "person", task: 27 });

                return { stale: true };
            },
        },
    } as unknown as PocketApp;

    await assert.rejects(
        conversationRoutes(
            {
                app,
                request: { method: "POST" } as IncomingMessage,
                response: {} as ServerResponse,
                url: new URL("http://fixture.invalid/api/c/1/abort?run=27"),
                user,
            },
            id,
            ["c", "1", "abort"],
        ),
        { status: 409 },
    );
});

test("model discovery with saved custom headers forbids automatic redirects", async (t) => {
    const baseUrl = "https://models.invalid/v1";
    const app = {
        models: { getAuth: async () => ({ auth: { headers: { "x-fixture": "sample" } } }) },
    } as unknown as PocketApp;
    const providers = new CustomProviders(app);

    t.mock.method(providers, "list", () => [
        { id: "fixture", name: "Fixture", baseUrl, key: "file", models: [] },
    ]);
    const fetchModels = t.mock.method(globalThis, "fetch", async () =>
        Response.json({ data: [{ id: "sample" }] }),
    );

    assert.deepEqual(await providers.discover({ baseUrl, id: "fixture" }), [{ id: "sample" }]);
    const [url, options] = fetchModels.mock.calls[0]!.arguments;

    assert.equal(url, `${baseUrl}/models`);
    assert.equal(new Headers(options?.headers).get("x-fixture"), "sample");
    assert.equal(options?.redirect, "error");
});

test("an approved checkout does not grant other checkouts under a managed root", async (t) => {
    const folder = realpathSync.native(mkdtempSync(join(tmpdir(), "pp-file-scope-")));

    t.after(() => rmSync(folder, { recursive: true, force: true }));
    const dataDir = join(folder, "data");
    const managed = join(folder, "managed");
    const cwd = join(managed, "session");
    const allowed = join(cwd, "sample.txt");
    const adjacent = join(managed, "adjacent", "sample.txt");

    for (const dir of [dataDir, cwd, join(managed, "adjacent")]) {
        mkdirSync(dir, { recursive: true });
    }

    writeFileSync(allowed, "sample");
    writeFileSync(adjacent, "sample");
    const policy = await filePolicy({
        dataDir,
        canonicalDataDir: dataDir,
        managedStorage: {
            root: () => join(dataDir, "worktrees"),
            uploadFolder: () => undefined,
            worktreeRootPaths: () => [managed],
        },
        agentDir: join(folder, "agent"),
        cwd,
        unrestrictedWorkspace: true,
        session: "1",
        ancestors: new Set(),
        inherited: undefined,
    });

    assert.equal(await policy.file(allowed), allowed);
    assert.equal(await policy.file(adjacent), undefined);
});
