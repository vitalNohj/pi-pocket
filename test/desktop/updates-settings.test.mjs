import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DesktopController } from "../../packaging/desktop/controller/index.mjs";
import { registerDesktopUpdates } from "../../packaging/desktop/controller/updates/settings-actions.mjs";
import { updateFixture } from "./update-fixture.mjs";

const current = "0.30.1-desktop.9";
const next = "0.30.1-desktop.10";
const bytes = Buffer.from("fixture installer");
const trayLabel = "Update ready - restart to apply";

async function harness(t, { version = current, now, request, checkAtStartup = true } = {}) {
    const fixture = await updateFixture("win32", next, bytes);
    const folder = await mkdtemp(join(tmpdir(), "pp-settings-update-"));
    const cache = join(folder, "cache");
    const selected = join(folder, "browser copy.exe");
    const hosts = [];
    const results = new Map();
    const states = [];
    const events = new EventEmitter();
    let checks = 0;
    let reply = null;
    let id = 0;
    const desktops = [];

    t.after(async () => {
        // Each controller can still append to its diagnostics log after the last assertion.
        await Promise.all(desktops.map((desktop) => desktop.close()));
        await fixture.close();
        await rm(folder, { force: true, recursive: true });
    });

    await writeFile(
        join(folder, "desktop.json"),
        JSON.stringify({ schemaVersion: 1, preferences: { updates: { checkAtStartup } } }),
    );

    async function make() {
        const desktop = new DesktopController({
            folder,
            platform: "windows",
            version,
            existingInstall: false,
            write(packet) {
                if (packet.type === "result") {
                    results.set(packet.id, packet);
                }

                if (packet.type === "state") {
                    states.push(packet.state);
                    events.emit("state");
                }

                if (packet.type === "host") {
                    hosts.push(packet);
                    void desktop.receive({
                        id: ++id,
                        command: "host.result",
                        value: {
                            id: packet.id,
                            ok: true,
                            value: packet.action === "updates.openDownload" ? true : reply,
                        },
                    });
                }
            },
        });

        desktops.push(desktop);
        const begin = await registerDesktopUpdates(desktop, {
            version,
            platform: "win32",
            folder: cache,
            now,
            request(path) {
                if (path.includes("/workflows/")) {
                    checks++;
                }

                return request ? request(path, fixture.request) : fixture.request(path);
            },
        });

        await desktop.load();
        await desktop.receive({ id: ++id, command: "subscribe" });

        return { desktop, begin };
    }

    const { desktop, begin } = await make();

    async function send(command, value) {
        const idOfRequest = ++id;

        await desktop.receive({ id: idOfRequest, command, value });

        return results.get(idOfRequest);
    }

    return {
        fixture,
        cache,
        selected,
        hosts,
        states,
        make,
        begin,
        select: (file) => {
            reply = file;
        },
        checks: () => checks,
        state: () => desktop.snapshot(),
        action: (action, data) => send("action", { id: `updates.${action}`, data }),
        settingsOpened: (data = true) => send("host.report", { event: "settings.opened", data }),
        async waitFor(phase) {
            const signal = AbortSignal.timeout(5000);

            while (desktop.snapshot().updates.status !== phase) {
                await once(events, "state", { signal });
            }
        },
    };
}

const tray = (state) => state.menus.tray.find((item) => item.label === trayLabel);

async function absent(file) {
    await assert.rejects(readFile(file), { code: "ENOENT" });
}

test("Settings opens coalesce with startup and refresh the feed after one minute", async (t) => {
    const response = Promise.withResolvers();
    let time = 0;
    const h = await harness(t, {
        now: () => time,
        async request(path, load) {
            await response.promise;

            return load(path);
        },
    });
    const nextArtifact = h.fixture.artifact.name;

    h.fixture.run.run_number = 9;
    h.fixture.artifact.name = nextArtifact.replace("desktop.10", "desktop.9");
    h.begin();
    assert.equal(h.state().updates.status, "checking");
    assert.equal((await h.settingsOpened()).ok, true, "The open report does not wait for GitHub");
    await h.settingsOpened();
    assert.equal(h.checks(), 1);

    time = 5000;
    response.resolve();
    await h.waitFor("current");
    h.fixture.run.run_number = 10;
    h.fixture.artifact.name = nextArtifact;
    time += 59_999;
    await h.settingsOpened();
    assert.equal(h.checks(), 1);
    assert.equal(h.state().updates.status, "current");

    time++;
    await h.settingsOpened();
    await h.waitFor("available");
    assert.equal(h.checks(), 2);
    assert.equal(h.state().updates.latest, next);
    assert.equal(h.hosts.length, 0, "An automatic check does not open a download");
});

test("Settings checks with startup checks off, and Check now can retry errors immediately", async (t) => {
    let offline = true;
    const h = await harness(t, {
        checkAtStartup: false,
        now: () => 0,
        request(path, load) {
            if (offline) {
                throw new Error("internal fixture transport details");
            }

            return load(path);
        },
    });

    h.begin();
    assert.equal((await h.settingsOpened({ url: "https://untrusted.invalid" })).ok, false);
    assert.equal(h.checks(), 0);
    await h.settingsOpened();
    await h.waitFor("failed");
    assert.match(h.state().updates.message, /Check your connection/);
    await h.settingsOpened();
    assert.equal(h.checks(), 1);

    offline = false;
    h.fixture.run.event = "pull_request";
    await h.action("check");
    assert.equal(h.checks(), 2);
    assert.equal(h.state().updates.status, "failed");
    assert.match(h.state().updates.message, /successful desktop-native push build/);
    await h.settingsOpened();
    assert.equal(h.checks(), 2, "A manual check also starts a new cooldown");

    h.fixture.run.event = "push";
    await h.action("check");
    assert.equal(h.checks(), 3);
    assert.equal(h.state().updates.status, "available");
});

test("Settings keeps the last install failure visible until Check now", async (t) => {
    const h = await harness(t);

    await mkdir(h.cache);
    await writeFile(
        join(h.cache, "last-result.json"),
        JSON.stringify({ phase: "error", current, version: next }),
    );
    const { desktop, begin } = await h.make();

    begin();
    await desktop.receive({
        id: 100,
        command: "host.report",
        value: { event: "settings.opened", data: true },
    });
    assert.equal(h.checks(), 0);
    assert.match(desktop.snapshot().updates.message, /installer failed on the last start/);

    await desktop.receive({ id: 101, command: "action", value: { id: "updates.check" } });
    assert.equal(h.checks(), 1);
    assert.equal(desktop.snapshot().updates.status, "available");
});

test("Settings checks, downloads and verifies before Apply stages the app update", async (t) => {
    let time = 0;
    const h = await harness(t, { now: () => time });
    const pending = join(h.cache, "pending.json");
    const currentArtifact = h.fixture.artifact.name;

    h.fixture.run.run_number = 9;
    h.fixture.artifact.name = currentArtifact.replace("desktop.10", "desktop.9");
    assert.equal(h.state().version, current);
    await h.action("check");
    assert.deepEqual(h.state().updates, { status: "current", latest: current, message: null });
    assert.equal(tray(h.state()), undefined);

    h.fixture.run.run_number = 10;
    h.fixture.artifact.name = currentArtifact;
    await h.action("check");
    assert.deepEqual(h.state().updates, { status: "available", latest: next, message: null });
    assert.equal(tray(h.state()), undefined);
    await h.action("apply");
    await absent(pending);
    assert.equal(h.hosts.length, 0);

    await h.action("download");
    assert.deepEqual(h.hosts.at(-1).data, {
        url: "https://github.com/vitalNohj/pi-pocket/actions/runs/456/artifacts/789",
    });
    time = 60_000;
    await h.settingsOpened();
    assert.equal(h.checks(), 2, "Opening Settings keeps the download in progress");
    assert.equal(h.state().updates.status, "downloading");
    await h.action("selectInstaller"); // A cancelled picker remains on the download step.
    assert.equal(h.state().updates.status, "downloading");
    assert.equal(tray(h.state()), undefined);

    await writeFile(h.selected, bytes);
    h.select(h.selected);
    await h.action("selectInstaller");
    await h.settingsOpened();
    assert.equal(h.checks(), 2);
    assert.equal(h.state().updates.status, "ready");
    assert.equal(tray(h.state()), undefined);
    assert(!JSON.stringify(h.state()).includes(h.selected));
    assert(h.states.some((state) => state.updates.status === "verifying"));
    await absent(pending);
    const reopened = await h.make();

    assert.equal(reopened.desktop.snapshot().updates.status, "ready");
    await h.action("apply");
    assert.equal(JSON.parse(await readFile(pending, "utf8")).version, next);
    await h.settingsOpened();
    assert.equal(h.checks(), 2);
    assert.equal(h.state().updates.status, "staged");
    assert.deepEqual(tray(h.state()).data, { section: "updates" });
    assert.deepEqual(
        h.hosts.map(({ action }) => action),
        ["updates.openDownload", "updates.pickInstaller", "updates.pickInstaller"],
    );
    assert.equal((await h.make()).desktop.snapshot().updates.status, "staged");
});

test("Settings cannot supply an installer path or URL; wrong bytes cannot become pending", async (t) => {
    let time = 0;
    const h = await harness(t, { now: () => time });

    await h.action("check");
    assert.equal((await h.action("download", { url: "https://untrusted.invalid" })).ok, false);
    await h.action("download");
    assert.equal((await h.action("selectInstaller", { path: h.selected })).ok, false);
    await writeFile(h.selected, Buffer.alloc(bytes.length, 0));
    h.select(h.selected);
    await h.action("selectInstaller");
    time = 60_000;
    await h.settingsOpened();
    assert.equal(h.checks(), 1);
    assert.match(h.state().updates.message, /SHA-256/);
    assert.equal(h.state().updates.status, "failed");
    await h.action("apply");
    await absent(join(h.cache, "pending.json"));
    assert.equal(tray(h.state()), undefined);

    await h.action("check");
    await h.action("download");
    await writeFile(h.selected, bytes.subarray(1));
    await h.action("selectInstaller");
    assert.match(h.state().updates.message, /wrong size/);
    await absent(join(h.cache, "verified.json"));
});

test("a cached installer that changes after verification fails Apply", async (t) => {
    const h = await harness(t);

    await h.action("check");
    await h.action("download");
    await writeFile(h.selected, bytes);
    h.select(h.selected);
    await h.action("selectInstaller");
    const { sha256 } = JSON.parse(await readFile(join(h.cache, "verified.json"), "utf8"));

    await writeFile(
        join(h.cache, `${sha256}-${h.fixture.artifact.name}`),
        Buffer.alloc(bytes.length, 0),
    );
    await h.action("apply");
    assert.equal(h.state().updates.status, "failed");
    assert.match(h.state().updates.message, /SHA-256/);
    await absent(join(h.cache, "pending.json"));
    assert.equal(tray(h.state()), undefined);
});

test("a disabled install does not call the feed or native update host", async (t) => {
    const h = await harness(t, { version: "0.30.1" });

    h.begin();
    await h.settingsOpened();
    await h.action("check");
    await h.action("download");
    assert.equal(h.checks(), 0);
    assert.equal(h.state().updates.status, "disabled");
    assert.equal(h.hosts.length, 0);
});
