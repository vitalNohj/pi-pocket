import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import timers from "node:timers/promises";
import { DesktopController } from "../../packaging/desktop/controller/index.mjs";
import {
    probeServer,
    serverAddress,
} from "../../packaging/desktop/controller/connection/probe.mjs";
import { fixture } from "./fixture.mjs";

const { setTimeout: sleep } = timers;

async function until(condition) {
    for (let i = 0; i < 100; i++) {
        if (condition()) {
            return;
        }

        await sleep(10);
    }

    assert.fail("The connection did not reach the expected state.");
}

const desktopFixtures = new WeakMap();

async function desktop(t, existingInstall = false, folder = undefined, localHost = undefined) {
    let fixtures = desktopFixtures.get(t);

    if (!fixtures) {
        fixtures = { controllers: [], folders: [] };
        desktopFixtures.set(t, fixtures);
        t.after(async () => {
            // Some tests reopen a folder. Drain all writers before removing it.
            for (const controller of fixtures.controllers) {
                await controller.close();
            }

            for (const owned of fixtures.folders) {
                await rm(owned, { recursive: true, force: true });
            }
        });
    }

    if (!folder) {
        folder = await mkdtemp(join(tmpdir(), "desktop-controller-"));
        fixtures.folders.push(folder);
    }

    const messages = [];
    const hosts = [];
    const controller = new DesktopController({
        folder,
        platform: "windows",
        version: "1.0.0",
        existingInstall,
        write(packet) {
            messages.push(packet);

            if (packet.type === "host") {
                hosts.push(packet.action);
                const local = {
                    status: "running",
                    owned: packet.action === "local.open" || existingInstall,
                    verified: true,
                    address: "http://127.0.0.1:3469",
                };

                if (packet.action === "local.open") {
                    local.settings = packet.data.settings;
                }

                if (
                    packet.action === "local.stop" ||
                    (packet.action === "local.inspect" && !existingInstall)
                ) {
                    Object.assign(local, { status: "stopped", owned: false, verified: false });
                    delete local.address;
                }

                const reply = (value) =>
                    controller.receive({
                        id: 2000 + packet.id,
                        command: "host.result",
                        value: { id: packet.id, ok: true, value },
                    });
                const response = localHost?.(packet.action, packet.data) ?? local;

                if (response instanceof Promise) {
                    void response.then(reply);
                } else {
                    void reply(response);
                }
            }
        },
    });

    fixtures.controllers.push(controller);
    await controller.load();
    let id = 0;

    const call = async (command, value) => {
        const request = ++id;

        await controller.receive({ id: request, command, value });
        const result = messages.find((packet) => packet.type === "result" && packet.id === request);

        assert(result);

        if (!result.ok) {
            const error = new Error(result.error.message);

            error.code = result.error.code;

            throw error;
        }

        return result.value;
    };

    const action = (id, data) => call("action", { id, data });

    return { controller, folder, call, action, hosts, messages };
}

async function useLocalTestSettings({ call, folder }) {
    const listener = await fixture();
    const port = Number(new URL(listener.address).port);

    await listener.close();
    await call("patchPreferences", { server: { cwd: folder, data: folder, port } });
}

async function saveRemote(t, address, home) {
    const desktopApp = await desktop(t);

    await desktopApp.call("patchPreferences", { home });
    await desktopApp.action("home.connect", { address });
    await desktopApp.controller.close();

    return desktopApp.folder;
}

function probes(remote) {
    const endpoint = `${new URL(remote.address).pathname}/api/pocket/info`;

    return remote.requests.filter(({ path }) => path === endpoint).length;
}

test("a new install starts on Home and upgrades keep local startup", async (t) => {
    const fresh = await desktop(t);

    await fresh.controller.begin();
    assert.deepEqual(fresh.hosts, ["local.inspect"]);
    assert.equal(fresh.controller.snapshot().home.active, null);
    assert.equal(fresh.controller.snapshot().preferences.window.titleBar, "seamless");

    const migration = await desktop(t, true);

    await migration.controller.begin();
    assert.deepEqual(migration.hosts, ["local.inspect"]);
    assert.equal(migration.controller.snapshot().home.active.mode, "local");
    assert.equal(migration.controller.snapshot().preferences.window.titleBar, "seamless");
    await migration.action("home.local.stop");
    assert.equal(migration.controller.snapshot().home.active, null);
});

test("only the current document/account feed populates the tray and Dock pins", async (t) => {
    const { controller, call, action, hosts } = await desktop(t, true);

    await controller.begin();
    const generation = controller.snapshot().home.active.generation;
    const feed = "decafbad-abcd-4321-8c43-aaaaaaaaaaaa";
    const report = (event, data) => call("host.report", { event, data: { generation, ...data } });
    const pin = (id, title, state, label) => ({ id, title, state, label, url: `/s/${id}` });
    const open = (id, source = feed) => action("window.pinned", { id, feed: source });

    await report("pins", {
        feed,
        items: [
            pin("7", "Test & display", "waiting", "Waiting for you"),
            pin("4", "Installer", "working", "Working"),
            pin("01", "Bad ID", "working", "Working"),
            pin("9007199254740992", "Out of range", "working", "Working"),
            { ...pin("8", "Wrong route", "seen", "Seen"), url: "/other" },
        ],
    });
    await report("badge", { count: 3 });
    await report("page", { committedOrigin: "http://127.0.0.1:3469" });
    const { tray, dock } = controller.snapshot().menus;
    const group = (menu) => menu.find(({ label }) => label === "Pinned Sessions");

    assert.deepEqual(group(tray).items, [
        {
            id: "window.pinned",
            label: "◆ Test & display — Waiting for you",
            enabled: true,
            data: { id: "7", feed },
        },
        {
            id: "window.pinned",
            label: "◐ Installer — Working",
            enabled: true,
            data: { id: "4", feed },
        },
    ]);
    assert.deepEqual(group(dock), group(tray));
    assert.equal(tray[0].label, "Open Pi Pocket (3 need you)");
    await assert.rejects(open("8"), { code: "unavailable" });
    await open("4");
    assert.equal(hosts.at(-1), "window.pinned");

    await report("pins", { feed: null, items: [] });
    await report("badge", { count: 0 });
    assert.equal(group(controller.snapshot().menus.tray), undefined);
    assert.equal(controller.snapshot().menus.tray[0].label, "Open Pi Pocket");
    await report("pins", {
        feed: "decafbad-abcd-4321-8c43-bbbbbbbbbbbb",
        items: [pin("4", "Same ID, new account", "seen", "Seen")],
    });
    await assert.rejects(open("4"), { code: "unavailable" });
    await assert.rejects(report("pins", { generation: generation + 1, feed, items: [] }), {
        code: "invalid",
    });
});

test("Reload describes only the current generation's selected view", async (t) => {
    const { controller, call, action } = await desktop(t, true);

    await controller.begin();
    const generation = controller.snapshot().home.active.generation;
    const reload = () => controller.snapshot().menus.tray.find(({ id }) => id === "window.reload");
    const report = (recovery, source = generation) =>
        call("host.report", {
            event: "page",
            data: { generation: source, committedOrigin: null, recovery },
        });

    await report("hung");
    assert.equal(reload().label, "Reload (page not responding)");
    await assert.rejects(report("failed", generation - 1), { code: "invalid" });
    await assert.rejects(report("not-a-recovery-state"), { code: "invalid" });
    assert.equal(reload().label, "Reload (page not responding)");
    await report("failed");
    assert.equal(reload().label, "Reload (page could not load)");
    assert.equal(reload().enabled, true);
    await report("ready");
    assert.equal(reload().label, "Reload");
    await action("home.local.stop");
    assert.equal(reload().enabled, false);
    assert.equal(
        controller
            .snapshot()
            .menus.tray.some(({ id, enabled }) => id === "settings.open" && enabled),
        true,
    );
});

test("notification preferences save and OS status is separate from them", async (t) => {
    const current = await desktop(t);
    const notifications = { enabled: false, sound: false, approve: "always", commandLimit: 20 };
    const report = (data) => current.call("host.report", { event: "notifications", data });

    assert.equal(current.controller.snapshot().preferences.notifications.approve, "full");
    await current.call("patchPreferences", { notifications });
    await report({ permission: "blocked" });
    await assert.rejects(report({ permission: "invalid" }), { code: "invalid" });
    await assert.rejects(report({ decision: "private command content" }), { code: "invalid" });
    await assert.rejects(
        current.action("notifications.systemSettings", { url: "https://example.invalid" }),
        { code: "invalid" },
    );

    for (const patch of [{ commandLimit: 19 }, { commandLimit: 2001 }, { approve: "permitted" }]) {
        await assert.rejects(current.call("patchPreferences", { notifications: patch }), {
            code: "invalid",
        });
    }

    assert.equal(current.controller.snapshot().notifications.permission, "blocked");
    assert.deepEqual(
        (await desktop(t, false, current.folder)).controller.snapshot().preferences.notifications,
        notifications,
    );
});

test("preference patches are atomic and survive an offline reopen", async (t) => {
    const initial = await desktop(t);

    await initial.call("patchPreferences", { window: { showMenuBar: true } });
    await assert.rejects(
        initial.call("patchPreferences", {
            window: { showMenuBar: false },
            home: { mode: "remote" },
        }),
        { code: "invalid" },
    );
    const reopened = await desktop(t, false, initial.folder);

    assert.equal(reopened.controller.snapshot().preferences.window.showMenuBar, true);
    const file = join(initial.folder, "desktop.json");
    const saved = JSON.parse(await readFile(file, "utf8"));

    saved.preferences.window.titleBar = "bogus";
    await writeFile(file, JSON.stringify(saved));
    const warning = (await desktop(t, false, initial.folder)).controller.snapshot();

    assert.equal(warning.preferences.window.titleBar, "seamless");
    assert.equal(warning.preferences.window.showMenuBar, true);
    assert.match(warning.warnings[0], /window\.titleBar/);
});

test("address normalization rejects secrets and keeps IPv6 and subpaths", () => {
    assert.equal(serverAddress(" HTTP://[0:0::1]:80/pocket/ "), "http://[::1]/pocket/");
    assert.equal(
        serverAddress("https://POCKET.example:443/pocket"),
        "https://pocket.example/pocket",
    );

    for (const rejected of [
        "http://user:password@server",
        "http://@server",
        "http://server/#code",
        "http://server/login?once=code",
        "file:///app/",
        "https:\\server",
    ]) {
        assert.equal(serverAddress(rejected), null);
    }
});

test("checks do not change the active connection, and Retry keeps the page generation", async (t) => {
    const remote = await fixture();

    t.after(() => remote.close());
    const { controller, call, action, hosts } = await desktop(t);

    await call("patchPreferences", { home: { failureThreshold: 1, healthInterval: 0 } });
    assert.equal((await action("home.check", { address: remote.address })).kind, "pocket");
    assert.equal(controller.snapshot().preferences.home.mode, null);
    const first = await action("home.connect", { address: remote.address });

    assert.equal(first.mode, "remote");
    assert.equal(controller.snapshot().home.active.address, remote.address);
    assert.equal(
        controller.snapshot().menus.tray.some(({ id }) => id === "home.local.restart"),
        false,
    );
    assert(!hosts.some((host) => host.startsWith("local.")));
    assert(
        remote.requests.every(
            ({ path, authenticated }) => path.startsWith("/pocket/") && !authenticated,
        ),
    );

    remote.setMode("down");
    await assert.rejects(action("home.connect", { address: remote.address }), {
        code: "not-pocket",
    });
    assert.equal(controller.snapshot().home.active.generation, first.generation);
    await action("home.retry");
    assert.equal(controller.snapshot().home.active.status, "reconnecting");
    remote.setMode("pocket");
    await action("home.retry");
    assert.equal(controller.snapshot().home.active.status, "connected");
    assert.equal(controller.snapshot().home.active.generation, first.generation);
});

test("saved startup retries at the configured interval, backs off, and opens the same server", async (t) => {
    const remote = await fixture();

    t.after(() => remote.close());
    const folder = await saveRemote(t, remote.address, {
        healthInterval: 1,
        failureThreshold: 2,
        maxBackoff: 3,
    });
    const { controller, call, action, hosts, messages } = await desktop(t, false, folder);
    const stateFile = await readFile(join(folder, "desktop.json"), "utf8");
    const failures = () =>
        messages.filter(
            ({ type, state }) => type === "state" && state.home.check?.status === "error",
        ).length;

    await call("subscribe");
    remote.setMode("down");
    remote.requests.length = 0;
    t.mock.method(Math, "random", () => 0.5);
    t.mock.timers.enable({ apis: ["setTimeout"] });
    await controller.begin();
    assert.equal(probes(remote), 1);
    assert.equal(failures(), 1);
    assert.equal(controller.snapshot().home.active, null);

    async function advance(delay) {
        const count = probes(remote);

        t.mock.timers.tick(delay - 1);
        await sleep(30);
        assert.equal(probes(remote), count, "no probe before the scheduled delay");
        t.mock.timers.tick(1);
    }

    for (const delay of [1000, 875, 1750, 2625, 2625]) {
        const expected = failures() + 1;

        await advance(delay);
        await until(() => failures() === expected);
        assert.equal(probes(remote), expected, "one probe per failed attempt");
    }

    // Retry now bypasses a pending timer. If it fails, the delay starts at the normal interval again.
    const beforeRetry = probes(remote);

    await assert.rejects(action("home.retry"), { code: "not-pocket" });
    assert.equal(probes(remote), beforeRetry + 1);
    remote.setMode("pocket");
    await advance(1000);
    await until(() => controller.snapshot().home.active?.address === remote.address);
    assert.equal(controller.snapshot().home.active.kind, "pocket");
    assert.deepEqual(hosts, ["local.inspect"]);
    assert.equal(await readFile(join(folder, "desktop.json"), "utf8"), stateFile);
});

test("zero health interval allows one startup probe, but Retry now still works", async (t) => {
    const remote = await fixture();

    t.after(() => remote.close());
    const folder = await saveRemote(t, remote.address, { healthInterval: 0 });
    const { controller, action } = await desktop(t, false, folder);

    remote.requests.length = 0;
    remote.setMode("down");
    t.mock.timers.enable({ apis: ["setTimeout"] });
    await controller.begin();
    assert.equal(probes(remote), 1);
    remote.setMode("pocket");
    t.mock.timers.tick(300_000);
    await sleep(30);
    assert.equal(probes(remote), 1);
    assert.equal(controller.snapshot().home.active, null);
    await action("home.retry");
    assert.equal(probes(remote), 2);
    assert.equal(controller.snapshot().home.active.address, remote.address);
});

test("turning off Connect at startup makes no probe on the next launch", async (t) => {
    const remote = await fixture();

    t.after(() => remote.close());
    const folder = await saveRemote(t, remote.address, {
        connectAtStartup: false,
        healthInterval: 1,
    });
    const { controller, action } = await desktop(t, false, folder);

    remote.requests.length = 0;
    t.mock.timers.enable({ apis: ["setTimeout"] });
    await controller.begin();
    t.mock.timers.tick(300_000);
    await sleep(30);
    assert.equal(probes(remote), 0);
    assert.equal(controller.snapshot().home.active, null);
    await action("home.connect", { address: remote.address });
    assert.equal(controller.snapshot().home.active.address, remote.address);
});

test("a deliberate server change or Quit cancels a pending startup timer", async (t) => {
    const remote = await fixture();
    const other = await fixture({ prefix: "/other" });

    t.after(() => remote.close());
    t.after(() => other.close());
    const folder = await saveRemote(t, remote.address, { healthInterval: 1 });
    const quitting = await desktop(t, false, folder);
    const switching = await desktop(t, false, folder);

    remote.setMode("down");
    remote.requests.length = 0;
    t.mock.timers.enable({ apis: ["setTimeout"] });
    await quitting.controller.begin();
    await switching.controller.begin();
    assert.equal(probes(remote), 2);
    quitting.controller.close();
    await switching.action("home.connect", { address: other.address });
    const active = switching.controller.snapshot().home.active;

    remote.setMode("pocket");
    t.mock.timers.tick(300_000);
    await sleep(30);
    assert.equal(probes(remote), 2);
    assert.equal(quitting.controller.snapshot().home.active, null);
    assert.equal(active.address, other.address);
    assert.equal(switching.controller.snapshot().home.active.generation, active.generation);
});

test("changing servers aborts an in-flight automatic retry", async (t) => {
    const held = Promise.withResolvers();
    let aborted = false;
    let mode = "pocket";
    const server = createServer((_request, response) => {
        if (mode === "hold") {
            response.on("close", () => {
                aborted = true;
            });
            held.resolve();
        } else if (mode === "down") {
            response.writeHead(503).end();
        } else {
            response
                .writeHead(200, { "Content-Type": "application/json" })
                .end(JSON.stringify({ name: "pi-pocket", bridge: 1 }));
        }
    });

    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(() => {
        server.closeAllConnections();

        return new Promise((resolve) => server.close(resolve));
    });
    const folder = await saveRemote(t, `http://127.0.0.1:${server.address().port}`, {
        healthInterval: 1,
        probeTimeout: 30,
    });
    const app = await desktop(t, false, folder);
    const { controller, action } = app;

    await useLocalTestSettings(app);
    mode = "down";
    t.mock.timers.enable({ apis: ["setTimeout"] });
    await controller.begin();
    mode = "hold";
    t.mock.timers.tick(1000);
    await held.promise;
    const active = await action("home.local.open");

    await until(() => aborted);
    assert.equal(active.mode, "local");
    assert.deepEqual(controller.snapshot().home.active, active);
});

test("a saved address never bypasses confirmation for an HTML preview", async (t) => {
    const remote = await fixture();

    t.after(() => remote.close());
    const { action, folder } = await desktop(t);

    await action("home.connect", { address: remote.address });
    remote.setMode("sso");

    const reopened = await desktop(t, false, folder);
    const previews = () =>
        reopened.messages.filter(
            ({ type, state }) => type === "state" && state.home.check?.status === "preview",
        ).length;

    await reopened.call("subscribe");
    t.mock.timers.enable({ apis: ["setTimeout"] });
    await reopened.controller.begin();
    assert.equal(reopened.controller.snapshot().home.active, null);
    assert.equal(reopened.controller.snapshot().home.check.status, "preview");
    const first = previews();

    t.mock.timers.tick(10_000);
    await until(() => previews() > first);
    assert.equal(reopened.controller.snapshot().home.active, null);
    await assert.rejects(reopened.action("home.retry"), { code: "preview" });
    assert.equal(reopened.controller.snapshot().home.active, null);
    assert.equal(
        (await reopened.action("home.preview", { address: remote.address })).kind,
        "preview",
    );

    const afterPreview = await desktop(t, false, folder);

    await afterPreview.controller.begin();
    assert.equal(afterPreview.controller.snapshot().home.active, null);
    remote.setMode("pocket");
    await afterPreview.action("home.retry");
    assert.equal(afterPreview.controller.snapshot().home.active.kind, "pocket");
});

test("legacy manifest, explicit HTML preview, and allowed redirects are separate paths", async (t) => {
    const legacy = await fixture({ mode: "legacy" });
    const sso = await fixture({ mode: "sso" });

    t.after(() => legacy.close());
    t.after(() => sso.close());
    const { controller, action } = await desktop(t);

    assert.equal((await action("home.connect", { address: legacy.address })).kind, "legacy");
    await assert.rejects(action("home.preview", { address: sso.address }), { code: "invalid" });
    await assert.rejects(action("home.connect", { address: sso.address }), { code: "preview" });
    const preview = await action("home.preview", { address: sso.address });

    assert.equal(preview.kind, "preview");
    assert.equal(
        controller.snapshot().menus.tray.find(({ id }) => id === "window.newSession").enabled,
        false,
    );

    const redirect = createServer((_request, response) =>
        response.writeHead(302, { Location: sso.address }).end(),
    );

    await new Promise((resolve) => redirect.listen(0, "127.0.0.1", resolve));
    t.after(() => redirect.close());
    const address = `http://127.0.0.1:${redirect.address().port}`;

    await assert.rejects(probeServer(address, { probeTimeout: 2, allowedOrigins: [] }), {
        code: "origin",
    });
    assert.equal(
        (await probeServer(address, { probeTimeout: 2, allowedOrigins: [sso.origin] })).kind,
        "preview",
    );
});

const lightTheme = {
    dark: false,
    background: "#e8dbcb",
    panel: "#fff4e6",
    text: "#2b2139",
    accent: "#723d13",
};
const darkTheme = {
    dark: true,
    background: "#000000",
    panel: "#131313",
    text: "#ffffff",
    accent: "#ffff00",
};
const reportTheme = (call, generation, palette) =>
    call("host.report", { event: "window.theme", data: { generation, palette } });

async function themeServer(t) {
    const server = createServer((_request, response) =>
        response
            .writeHead(200, { "Content-Type": "application/json" })
            .end(JSON.stringify({ name: "pi-pocket", bridge: 1 })),
    );

    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(() => server.close());

    return `http://127.0.0.1:${server.address().port}`;
}

test("the last valid palette is restored offline for the selected server only", async (t) => {
    const { action, call, controller, folder } = await desktop(t);
    const origin = await themeServer(t);
    const one = `${origin}/private-one`;
    const two = `${origin}/private-two`;
    const current = () => controller.snapshot().window.theme;
    const file = join(folder, "window-themes.json");

    await assert.rejects(reportTheme(call, 0, lightTheme), { code: "invalid" });
    const first = await action("home.connect", { address: one });
    const prefs = await readFile(join(folder, "desktop.json"), "utf8");

    await assert.rejects(reportTheme(call, first.generation, { ...lightTheme, url: origin }));
    await assert.rejects(
        reportTheme(call, first.generation, { ...lightTheme, accent: "#123456\n" }),
    );
    await assert.rejects(
        reportTheme(call, first.generation, { ...lightTheme, text: "var(--text)" }),
    );
    assert.equal(current(), null);
    await Promise.all([
        reportTheme(call, first.generation, lightTheme),
        reportTheme(call, first.generation, darkTheme),
    ]);
    assert.deepEqual(current(), darkTheme);
    assert.equal(await readFile(join(folder, "desktop.json"), "utf8"), prefs);

    const second = await action("home.connect", { address: two });

    assert.equal(current(), null, "two base paths on one origin do not share a palette");
    await assert.rejects(reportTheme(call, first.generation, darkTheme), { code: "invalid" });
    await reportTheme(call, second.generation, lightTheme);
    await action("home.connect", { address: one });
    assert.deepEqual(current(), darkTheme);
    assert(!/private-|127\.0\.0\.1/.test(await readFile(file, "utf8")));
    controller.close();

    const reopened = await desktop(t, false, folder);

    assert.equal(reopened.controller.snapshot().home.active, null);
    assert.deepEqual(reopened.controller.snapshot().window.theme, darkTheme);
    await reopened.action("home.connect", { address: two });
    assert.deepEqual(reopened.controller.snapshot().window.theme, lightTheme);
    reopened.controller.close();

    for (const malformed of ["{", '{"version":25,"entries":[]}', " ".repeat(8193)]) {
        await writeFile(file, malformed);
        const fallback = await desktop(t, false, folder);

        assert.equal(fallback.controller.snapshot().window.theme, null);
        assert.equal(fallback.controller.snapshot().preferences.home.remoteAddress, two);
        fallback.controller.close();
    }
});

test("a palette keeps the control colors Desktop Settings draws with", async (t) => {
    const { action, call, controller, folder } = await desktop(t);
    const origin = await themeServer(t);
    const { generation } = await action("home.connect", { address: origin });
    const controls = {
        body: "#cccccc",
        muted: "#999999",
        card: "#1a1a1a",
        card2: "#222222",
        raised: "#2a2a2a",
        accentFill: "#eeee00",
        accentInk: "#000000",
        focusRing: "#00ffff",
    };

    await assert.rejects(reportTheme(call, generation, { ...darkTheme, card: "red" }));
    await assert.rejects(reportTheme(call, generation, { ...darkTheme, shadow: "#000000" }));
    await reportTheme(call, generation, { ...darkTheme, ...controls });
    assert.deepEqual(controller.snapshot().window.theme, { ...darkTheme, ...controls });
    // A page that sends fewer colors replaces the palette, not only the fields it sent.
    await reportTheme(call, generation, darkTheme);
    assert.deepEqual(controller.snapshot().window.theme, darkTheme);
    await reportTheme(call, generation, { ...darkTheme, ...controls });
    controller.close();

    const reopened = await desktop(t, false, folder);

    await reopened.action("home.connect", { address: origin });
    assert.deepEqual(reopened.controller.snapshot().window.theme, { ...darkTheme, ...controls });
    reopened.controller.close();
});

test("the appearance cache is bounded and a stopped local server keeps its own theme", async (t) => {
    const app = await desktop(t);
    const { action, call, controller, folder } = app;
    const origin = await themeServer(t);
    const report = (generation, palette) => reportTheme(call, generation, palette);

    await useLocalTestSettings(app);

    for (let i = 0; i < 10; i++) {
        const { generation } = await action("home.connect", { address: `${origin}/${i}` });

        await report(generation, darkTheme);
    }

    await action("home.connect", { address: `${origin}/0` });
    assert.equal(controller.snapshot().window.theme, null);
    await action("home.connect", { address: `${origin}/9` });
    assert.deepEqual(controller.snapshot().window.theme, darkTheme);
    await action("home.local.open");
    assert.equal(controller.snapshot().window.theme, null, "local never borrows a remote theme");
    await report(controller.activeGeneration, lightTheme);
    await action("home.local.stop");
    assert.equal(controller.snapshot().home.active, null);
    assert.deepEqual(controller.snapshot().window.theme, lightTheme);
    controller.close();

    const reopened = await desktop(t, false, folder);

    assert.deepEqual(reopened.controller.snapshot().window.theme, lightTheme);
});

async function localDesktop(t, { owned = true } = {}) {
    let launch = 0;
    const app = await desktop(t, false, undefined, (action, data) => {
        if (action === "local.open") {
            launch++;

            return {
                status: "running",
                owned,
                verified: true,
                address: `http://127.0.0.1:${data.settings.port}`,
                ...(owned ? { launch, settings: data.settings } : {}),
            };
        }
    });
    const { call, action, controller } = app;

    await useLocalTestSettings(app);
    await call("patchPreferences", { home: { healthInterval: 0 } });
    await action("home.local.open");
    t.mock.timers.enable({ apis: ["setTimeout"] });

    return {
        ...app,
        launches: () => launch,
        state: () => controller.snapshot(),
        exit: (id = launch, status = 1, problem) =>
            call("host.report", {
                event: "local.launcherExit",
                data: { launch: id, status, signal: false, problem },
            }),
    };
}

test("short-lived owned launchers get one warning and exactly five retries, even after readiness", async (t) => {
    const { state, exit, launches, action, call } = await localDesktop(t);
    let generation = state().home.active.generation;

    await reportTheme(call, generation, lightTheme);
    await call("host.report", {
        event: "page",
        data: { generation, committedOrigin: null, recovery: "hung" },
    });
    assert.equal(state().page.recovery, "hung");
    assert.equal(await exit(), true, "warn once");
    assert.equal(await exit(), false, "ignore a duplicate exit");
    assert.equal(state().home.active, null);
    assert.equal(state().page.recovery, "none", "retire the old window's recovery state");
    assert.deepEqual(state().window.theme, lightTheme, "offline Settings keeps the local theme");
    assert.match(state().home.local.message, /stopped unexpectedly/);

    for (const [index, delay] of [2000, 4000, 8000, 16000, 32000].entries()) {
        assert.match(state().home.local.message, new RegExp(`in ${delay / 1000} seconds`));
        t.mock.timers.tick(delay - 1);
        assert.equal(launches(), index + 1);
        t.mock.timers.tick(1);
        await until(() => state().home.active?.generation > generation);
        assert.equal(launches(), index + 2);
        assert.equal(state().home.active.generation, ++generation);
        const problem = index === 4 ? "startup-failed" : undefined;

        assert.equal(await exit(undefined, 1, problem), false, "do not post another notice");
    }

    assert.match(state().home.local.message, /^The local launcher stopped unexpectedly/);
    assert.match(state().home.local.message, /Automatic retries stopped after 5 attempts/);
    t.mock.timers.tick(120_000);
    assert.equal(launches(), 6);
    await action("home.local.startNow", { launch: 1 });
    assert.equal(launches(), 7, "Start now on the original notice bypasses the timer/cap");
    assert.equal(state().home.active.generation, generation + 1);
    assert.deepEqual(state().window.theme, lightTheme);
});

test("owned recovery in the background leaves the remote page and runner unchanged", async (t) => {
    const remote = await fixture();

    t.after(() => remote.close());
    const { controller, action, hosts, exit, launches, state } = await localDesktop(t);

    await action("home.connect", { address: remote.address });
    controller.setSlice("runner", { status: "connected" });
    const { home, runner } = state();

    assert.equal(await exit(), true);
    assert.deepEqual(state().home.active, home.active);
    await action("home.local.open"); // The existing Home Start button also starts it now.
    assert.equal(launches(), 2);
    assert.deepEqual(state().home.active, home.active);
    assert.deepEqual(state().runner, runner);
    assert.equal(state().preferences.home.mode, "remote");
    await action("home.local.stop");
    assert.equal(await exit(), false, "a late exit report after Stop is no longer current");
    t.mock.timers.tick(120_000);
    assert.deepEqual(hosts, [
        "local.inspect",
        "local.open",
        "local.inspect",
        "local.open",
        "local.stop",
    ]);
    assert.deepEqual(state().home.active, home.active);
    assert.deepEqual(state().runner, runner);
});

test("recovery keeps the applied access mode until a confirmed restart", async (t) => {
    const { action, call, exit, launches, state } = await localDesktop(t);
    const applied = state().home.local.settings;

    await call("patchPreferences", { server: { access: "lan" } });
    assert.equal(await exit(), true);
    t.mock.timers.tick(2000);
    await until(() => launches() === 2 && state().home.active?.mode === "local");
    assert.deepEqual(state().home.local.settings, applied);
    await action("home.local.apply");
    assert.deepEqual(state().home.local.settings, { ...applied, access: "lan" });
    assert.equal(await exit(2), false, "ignore an exit report for the replaced launcher");
    assert.equal(state().home.active?.mode, "local");
});

test("an owned launcher exit during startup records diagnostics before the stale open result", async (t) => {
    const host = Promise.withResolvers();
    const app = await desktop(t, false, undefined, (command) =>
        command === "local.open" ? host.promise : undefined,
    );
    const { action, call, controller, folder, hosts } = app;

    await useLocalTestSettings(app);
    const opening = action("home.local.open");
    const exit = {
        event: "local.launcherExit",
        data: { launch: 1, status: 1, signal: false, problem: "tailscale-disconnected" },
    };

    await until(() => hosts.includes("local.open"));
    assert.equal(controller.snapshot().home.local.status, "starting");
    assert.equal(await call("host.report", exit), true);
    host.resolve({ status: "error", owned: false, verified: false, message: "Late open result" });
    await opening;
    const message = controller.snapshot().home.local.message;

    assert.match(message, /^Tailscale is not connected\./);
    assert.match(message, /stopped unexpectedly \(exit code 1\)/);
    assert.match(message, /Fix the startup problem/);
    assert.equal(await call("host.report", exit), false);
    await controller.close();

    const diagnostics = await readFile(join(folder, "diagnostics.log"), "utf8");

    assert.deepEqual(diagnostics.match(/local\.(exit|start): [^\n]+/g)?.sort(), [
        "local.exit: unexpected",
        "local.start: failed",
    ]);
});

test("configuration failure, Quit and borrowed launchers do not start a retry", async (t) => {
    const owned = await localDesktop(t);

    assert.equal(await owned.exit(1, 78, "startup-failed"), true);
    assert.match(owned.state().home.local.message, /^Pi Pocket did not get ready/);
    assert.match(owned.state().home.local.message, /Fix the startup problem/);
    t.mock.timers.tick(120_000);
    assert.equal(owned.launches(), 1);
    await owned.action("home.local.startNow", { launch: 1 });
    assert.equal(owned.launches(), 2);
    assert.equal(await owned.exit(), true);
    owned.controller.close();
    t.mock.timers.tick(120_000);
    assert.equal(owned.launches(), 2);
    t.mock.timers.reset();

    const borrowed = await localDesktop(t, { owned: false });

    assert.equal(borrowed.state().home.local.owned, false);
    await assert.rejects(borrowed.action("home.local.stop"), { code: "unavailable" });
    t.mock.timers.tick(120_000);
    assert.deepEqual(borrowed.hosts, ["local.inspect", "local.open"]);
});
