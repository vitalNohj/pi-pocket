import { type App, cleanUp, openApp, owner, root, scriptedModel, until, work } from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, test, type TestContext } from "node:test";
import { Runner, type RunnerOptions } from "../packages/runner/src/runner.ts";
import { RunnerLinkSocket } from "../packages/runner/src/secure-link.ts";
import { createHandler } from "../src/server/http.ts";
import {
    parseControl,
    type StatsRequest,
    type StatsResult,
} from "../src/server/runner-link/protocol.ts";
import { linkInProcess } from "../src/server/runner-link/secure-link.ts";

const sessions = join(root, "computer-pi-files");
let app: App;
let server: Server;
let address: string;

before(async () => {
    mkdirSync(sessions);
    app = await openApp(scriptedModel());
    server = createServer(
        createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }),
    );
    server.on("upgrade", (request, socket, head) => {
        if (!app.runners.upgrade(request, socket, head)) {
            socket.destroy();
        }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
    await app?.close();

    if (server !== undefined) {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
    }

    cleanUp();
});

async function connect(
    t: TestContext,
    name: string,
    options: Pick<RunnerOptions, "withoutStats" | "silentStats"> = {},
) {
    const { code } = app.runners.makeCode(name, owner(app).id);
    const linked = linkInProcess((each) => app.runners.redeem(each), code);
    const runner = new Runner({
        link: { server: address, ...linked },
        version: "test",
        cwd: work,
        piSessionDir: sessions,
        log: () => {},
        retryMs: [50, 100],
        ...options,
    });
    const link = app.runners.link(linked.id);

    runner.start();
    t.after(() => runner.stop());
    await until(() => link.online, "the runner to connect");

    return { link, runner };
}

test("an online runner reports load, cores, free memory, and free disk", async (t) => {
    const { link } = await connect(t, "Test laptop");
    const stats = await link.stats();

    assert.ok(stats);
    assert.ok(stats.cores >= 1);
    assert.ok(stats.memoryFree > 0);
    assert.ok(typeof stats.diskFree === "number" && stats.diskFree > 0);
    assert.equal("type" in stats || "id" in stats, false);

    if (process.platform === "win32") {
        assert.equal(stats.load, undefined);
    } else {
        assert.ok(typeof stats.load === "number" && stats.load >= 0);
    }
});

test("a runner without the stats flag receives no stats request and stays online", async (t) => {
    const { link } = await connect(t, "Older laptop", { withoutStats: true });
    const events = t.mock.method(RunnerLinkSocket.prototype, "emit");
    const stats = await link.stats();

    // The reply shows the runner had time to receive anything sent before this list request.
    assert.equal((await link.piSessions({ op: "list" })).ok, true);
    assert.equal(link.online, true);
    assert.equal(
        events.mock.calls.some(
            ({ arguments: [event, data, binary] }) =>
                event === "message" &&
                binary === false &&
                Buffer.isBuffer(data) &&
                parseControl(data.toString("utf8"))?.type === "stats",
        ),
        false,
        "the runner received a stats request without advertising it",
    );
    assert.equal(stats, undefined);
});

test("the stats request returns at once when the runner is offline", async (t) => {
    const { link, runner } = await connect(t, "Offline laptop");

    await runner.stop();
    await until(() => !link.online, "the server to see the offline runner");
    const started = performance.now();
    const stats = await link.stats();
    const elapsed = performance.now() - started;

    assert.equal(stats, undefined);
    assert.ok(elapsed < 500, `stats took ${elapsed} ms`);
});

test("the stats request times out without breaking the link", { timeout: 15_000 }, async (t) => {
    const { link } = await connect(t, "Silent laptop", { silentStats: true });
    const started = performance.now();
    const stats = await link.stats();
    const elapsed = performance.now() - started;

    assert.equal(stats, undefined);
    assert.ok(elapsed >= 1900 && elapsed <= 4000, `stats took ${elapsed} ms`);
    assert.equal((await link.piSessions({ op: "list" })).ok, true);
});

test("stats control messages accept valid numbers and refuse invalid fields", () => {
    const parse = (message: object) => parseControl(JSON.stringify(message));
    const request: StatsRequest = { type: "stats", id: "a" };
    const required: StatsResult = { type: "stats-result", id: "a", cores: 4, memoryFree: 1024 };
    const result = { ...required, load: 1.23, diskFree: 2048 };
    const longId = "x".repeat(257);

    assert.deepEqual(parse(request), request);
    assert.deepEqual(parse(result), result);
    assert.deepEqual(parse(required), required);
    assert.equal(parse({ ...request, id: longId }), undefined);

    for (const invalid of [
        { cores: 0 },
        { memoryFree: -1 },
        { load: "1" },
        { diskFree: 1.5 },
        { id: longId },
    ]) {
        assert.equal(parse({ ...result, ...invalid }), undefined, JSON.stringify(invalid));
    }
});
