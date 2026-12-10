import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { DesktopController } from "../../packaging/desktop/controller/index.mjs";
import { probeServer } from "../../packaging/desktop/controller/connection/probe.mjs";
import { fixture } from "./fixture.mjs";
import { previewGateway } from "./signin-fixture.mjs";

// The controller side of the sign-in preview. The native hosts make the cookie-bearing check
// in the confirmed top document; installed-app tests drive that part on Windows and macOS.
async function desktop(t) {
    const folder = await mkdtemp(join(tmpdir(), "desktop-preview-"));
    const messages = [];
    const controller = new DesktopController({
        folder,
        platform: "windows",
        version: "1.0.0",
        existingInstall: false,
        write(packet) {
            messages.push(packet);

            if (packet.type === "host") {
                void controller.receive({
                    id: 5000 + packet.id,
                    command: "host.result",
                    value: {
                        id: packet.id,
                        ok: true,
                        value: { status: "stopped", owned: false, verified: false },
                    },
                });
            }
        },
    });

    t.after(async () => {
        await controller.close();
        await rm(folder, { recursive: true, force: true });
    });
    await controller.load();
    let id = 0;

    async function call(command, value) {
        const request = ++id;

        await controller.receive({ id: request, command, value });
        const result = messages.find((packet) => packet.type === "result" && packet.id === request);

        if (!result.ok) {
            throw Object.assign(new Error(result.error.message), { code: result.error.code });
        }

        return result.value;
    }

    return {
        controller,
        call,
        action: (name, data) => call("action", { id: name, data }),
        report: (data) => call("host.report", { event: "page.previewIdentity", data }),
        active: () => controller.snapshot().home.active,
    };
}

async function gateway(t, options) {
    const server = await previewGateway(options);

    t.after(() => server.close());

    return server;
}

async function openPreview(app, server) {
    await app.call("patchPreferences", {
        home: { allowedOrigins: [server.provider], healthInterval: 0 },
    });
    assert.equal((await app.action("home.check", { address: server.address })).kind, "preview");
    await assert.rejects(app.action("home.connect", { address: server.address }), {
        code: "preview",
    });

    return app.action("home.preview", { address: server.address });
}

test("an anonymous check of a cookie-gated gateway needs its allowed sign-in origin", async (t) => {
    const server = await gateway(t);
    const settings = { probeTimeout: 2, allowedOrigins: [] };

    await assert.rejects(probeServer(server.address, settings), { code: "origin" });
    assert.equal(
        (await probeServer(server.address, { ...settings, allowedOrigins: [server.provider] }))
            .kind,
        "preview",
    );
    assert.equal(server.pages(), 0, "the controller never reached the signed-in page");
});

test("only the confirmed preview generation and origin can promote the page", async (t) => {
    const server = await gateway(t);
    const app = await desktop(t);
    const preview = await openPreview(app, server);
    const origin = new URL(server.address).origin;

    assert.equal(preview.kind, "preview");
    assert.equal(preview.bridge, null);
    assert.equal(preview.verifiedInView, undefined);
    assert.equal(
        app.controller.snapshot().menus.tray.find(({ id }) => id === "window.newSession").enabled,
        false,
    );

    const valid = { generation: preview.generation, origin, bridge: 1 };
    const refused = [
        { ...valid, generation: preview.generation + 1 },
        { ...valid, generation: preview.generation - 1 },
        { ...valid, origin: server.provider },
        { ...valid, origin: `${origin}/gateway` },
        { ...valid, bridge: -1 },
        { ...valid, bridge: 1001 },
        { ...valid, bridge: "1" },
        { ...valid, address: server.address },
        { generation: preview.generation, origin },
        null,
    ];

    for (const data of refused) {
        await assert.rejects(app.report(data), { code: "invalid" }, JSON.stringify(data));
        assert.equal(app.active().generation, preview.generation);
        assert.equal(app.active().kind, "preview");
    }

    await app.report(valid);
    const promoted = app.active();

    assert.equal(promoted.kind, "pocket");
    assert.equal(promoted.bridge, 1);
    assert.equal(promoted.address, server.address);
    assert.equal(promoted.verifiedInView, true);
    assert.equal(promoted.generation, preview.generation + 1);
    assert.deepEqual(promoted.allowedOrigins, [server.provider]);
    assert.equal(app.controller.snapshot().home.check.status, "pocket");
    assert.equal(app.controller.snapshot().page.generation, promoted.generation);
    assert.equal(
        app.controller.snapshot().menus.tray.find(({ id }) => id === "window.newSession").enabled,
        true,
    );

    // A late second report for the old generation, or for the promoted page, changes nothing.
    await assert.rejects(app.report(valid), { code: "invalid" });
    await assert.rejects(app.report({ ...valid, generation: promoted.generation }), {
        code: "invalid",
    });
    assert.equal(app.active().generation, promoted.generation);
});

test("a legacy bridge number promotes without desktop page actions", async (t) => {
    const server = await gateway(t);
    const app = await desktop(t);
    const preview = await openPreview(app, server);

    await app.report({
        generation: preview.generation,
        origin: new URL(server.address).origin,
        bridge: 0,
    });
    assert.equal(app.active().kind, "legacy");
    assert.equal(app.active().bridge, 0);
});

test("anonymous health checks keep a promoted page, and a real outage still reconnects", async (t) => {
    const server = await gateway(t);
    const app = await desktop(t);
    const preview = await openPreview(app, server);

    await app.call("patchPreferences", { home: { failureThreshold: 1 } });
    await app.report({
        generation: preview.generation,
        origin: new URL(server.address).origin,
        bridge: 1,
    });
    const promoted = app.active();

    // The controller has no cookie; the gateway still sends it to the sign-in page.
    await app.action("home.retry");
    assert.equal(app.active().status, "connected");
    assert.equal(app.active().generation, promoted.generation);
    assert.equal(app.active().kind, "pocket");

    await server.close();
    await app.action("home.retry");
    assert.equal(app.active().status, "reconnecting");
    assert.equal(app.active().generation, promoted.generation);
});

test("a report from the previous server after a switch is ignored", async (t) => {
    const server = await gateway(t);
    const other = await fixture();

    t.after(() => other.close());
    const app = await desktop(t);
    const preview = await openPreview(app, server);

    await app.action("home.connect", { address: other.address });
    const next = app.active();

    await assert.rejects(
        app.report({
            generation: preview.generation,
            origin: new URL(server.address).origin,
            bridge: 1,
        }),
        { code: "invalid" },
    );
    await assert.rejects(
        app.report({ generation: next.generation, origin: other.origin, bridge: 1 }),
        { code: "invalid" },
        "a verified Pi Pocket page is not a preview",
    );
    assert.deepEqual(app.active(), next);
});

test("ordinary Connect to a fork server is unchanged", async (t) => {
    const remote = await fixture();

    t.after(() => remote.close());
    const app = await desktop(t);
    const active = await app.action("home.connect", { address: remote.address });

    assert.equal(active.kind, "pocket");
    assert.equal(active.verifiedInView, undefined);
    assert(remote.requests.every(({ authenticated }) => !authenticated));

    // The anonymous identity check still guards an ordinary page.
    remote.setMode("sso");
    await app.call("patchPreferences", { home: { failureThreshold: 1 } });
    await app.action("home.retry");
    assert.equal(app.active().status, "reconnecting");
});

test("the gateway answers its identity route only with the browser's cookie", async (t) => {
    const server = await gateway(t);
    const info = `${server.address}/api/pocket/info`;
    const anonymous = await fetch(info, { redirect: "manual" });

    assert.equal(anonymous.status, 303);
    assert.equal(new URL(anonymous.headers.get("location")).origin, server.provider);

    const signIn = await fetch(`${server.provider}/login`, { method: "POST", redirect: "manual" });
    const cookie = signIn.headers.get("set-cookie").split(";")[0];
    const signedIn = await fetch(info, { headers: { cookie } });

    assert.equal(signedIn.status, 200);
    assert.deepEqual(await signedIn.json(), { name: "pi-pocket", bridge: 1 });
    assert(server.seen("top-cookie"));
});

// The in-view check as the native host runs it, in a page with a given service worker.
async function inViewIdentity(t, controllerScript, { takeOverAt } = {}) {
    const server = await gateway(t);
    const signIn = await fetch(`${server.provider}/login`, { method: "POST", redirect: "manual" });
    const cookie = signIn.headers.get("set-cookie").split(";")[0];
    const origin = new URL(server.address).origin;
    const serviceWorker = {
        controller: controllerScript && { scriptURL: new URL(controllerScript, origin).href },
    };
    const page = {
        origin,
        navigator: { serviceWorker },
        URL,
        AbortController,
        TextDecoder,
        setTimeout,
        clearTimeout,
        fetch: async (url, options) => {
            const reply = await fetch(url, { ...options, mode: "cors", headers: { cookie } });

            if (takeOverAt === "reply") {
                serviceWorker.controller = { scriptURL: `${origin}/other-worker.js` };
            }

            return reply;
        },
    };

    page.window = page;
    page.top = page;
    const script = await readFile(
        new URL(
            "../../packaging/desktop/controller/connection/preview-identity.js",
            import.meta.url,
        ),
        "utf8",
    );

    return runInNewContext(`${script}\npreviewIdentity(${JSON.stringify(server.address)})`, page);
}

test("the in-view check trusts no answer that another service worker could make", async (t) => {
    assert.equal(await inViewIdentity(t), 1, "no worker: the network answer counts");
    assert.equal(await inViewIdentity(t, "/sw.js"), 1, "Pi Pocket's own worker handles no GET");
    assert.equal(await inViewIdentity(t, "/gateway/sw.js"), null, "a worker of the gateway's page");
    assert.equal(await inViewIdentity(t, "/other-worker.js"), null);
    assert.equal(
        await inViewIdentity(t, undefined, { takeOverAt: "reply" }),
        null,
        "a worker that took control during the request",
    );
});
