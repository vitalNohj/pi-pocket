import assert from "node:assert/strict";
import fs, { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DesktopController } from "../../packaging/desktop/controller/index.mjs";

async function profile(t) {
    const folder = await mkdtemp(join(tmpdir(), "pocket-window-settings-"));

    t.after(() => rm(folder, { recursive: true, force: true }));

    return folder;
}

async function open(t, { folder, platform = "windows", existingInstall = false, handle } = {}) {
    const requests = [];
    const results = new Map();
    const controller = new DesktopController({
        folder: folder ?? (await profile(t)),
        platform,
        version: "1.0.0",
        existingInstall,
        write(packet) {
            if (packet.type === "result") {
                results.set(packet.id, packet);
            } else if (packet.type === "host") {
                const { id, action, data } = packet;

                requests.push([action, data]);
                let value;

                try {
                    value = { id, ok: true, value: handle?.(action, data) ?? null };
                } catch (error) {
                    value = { id, ok: false, error: { code: "native", message: error.message } };
                }

                void controller.receive({ id: id + 10000, command: "host.result", value });
            }
        },
    });

    t.after(() => controller.close());
    await controller.load();
    let id = 0;

    async function call(command, value) {
        const current = ++id;

        await controller.receive({ id: current, command, value });
        const result = results.get(current);

        if (!result.ok) {
            throw Object.assign(new Error(result.error.message), result.error);
        }

        return result.value;
    }

    return {
        requests,
        call,
        state: () => call("getState"),
        patch: (value) => call("patchPreferences", value),
    };
}

test("window and appearance defaults differ only where the platform requires it", async (t) => {
    for (const platform of ["windows", "macos"]) {
        for (const existingInstall of [false, true]) {
            const app = await open(t, { platform, existingInstall });
            const { preferences, window } = await app.state();

            assert.equal(window.loginEnabled, null);
            assert.equal(preferences.window.titleBar, "seamless");
            assert.equal(preferences.window.closeToTray, true);
            assert.equal(preferences.window.links, "app");
            assert.equal(preferences.window.shortcutEnabled, false);
            assert.equal(
                preferences.window.shortcut,
                platform === "windows" ? "Ctrl+Shift+P" : "Meta+Shift+P",
            );
            assert.deepEqual(preferences.appearance, {
                transparent: false,
                opacity: 82,
                material: platform === "windows" ? "acrylic" : "window",
                trayStyle: "system",
            });
        }
    }
});

test("imports the old native options once and keeps later Desktop Settings choices", async (t) => {
    const folder = await profile(t);
    const file = join(folder, "window.json");

    await writeFile(
        join(folder, "desktop.json"),
        JSON.stringify({
            schemaVersion: 1,
            preferences: {
                home: { healthInterval: 23 },
                window: { titleBar: "seamless", showMenuBar: true },
            },
        }),
    );
    await writeFile(
        file,
        JSON.stringify({
            titleBar: "system",
            closeToTray: false,
            startHidden: true,
            externalPages: true,
            globalShortcut: true,
            seeThrough: true,
            opacity: 46,
            material: "mica",
        }),
    );
    const app = await open(t, { folder });
    const { preferences } = await app.state();

    assert.equal(preferences.window.titleBar, "system");
    assert.equal(preferences.window.closeToTray, false);
    assert.equal(preferences.window.startHidden, true);
    assert.equal(preferences.window.links, "browser");
    assert.equal(preferences.window.shortcutEnabled, true);
    assert.equal(preferences.window.showMenuBar, true);
    assert.equal(preferences.home.healthInterval, 23);
    assert.deepEqual(preferences.appearance, {
        transparent: true,
        opacity: 46,
        material: "mica",
        trayStyle: "system",
    });
    await app.patch({
        window: { titleBar: "seamless", startHidden: false },
        appearance: { opacity: 0 },
    });
    assert.deepEqual(app.requests, [["window.login.prepare", undefined]]);
    const relaunched = await open(t, { folder, existingInstall: true });
    const saved = (await relaunched.state()).preferences;

    assert.equal(saved.window.titleBar, "seamless");
    assert.equal(saved.window.startHidden, false);
    assert.equal(saved.appearance.opacity, 0);
});

test("version 2 moves the old upgrade default to Seamless once and keeps a later System choice", async (t) => {
    const folder = await profile(t);
    const file = join(folder, "desktop.json");

    await writeFile(
        file,
        JSON.stringify({
            schemaVersion: 1,
            windowPreferencesVersion: 1,
            preferences: { window: { titleBar: "system", closeToTray: false } },
        }),
    );
    const upgraded = await open(t, { folder, existingInstall: true });

    assert.equal((await upgraded.state()).preferences.window.titleBar, "seamless");
    assert.equal((await upgraded.state()).preferences.window.closeToTray, false);
    let stored = JSON.parse(await readFile(file, "utf8"));

    assert.equal(stored.windowPreferencesVersion, 2);
    assert.equal(stored.preferences.window.titleBar, "seamless");
    await upgraded.patch({ window: { titleBar: "system" } });

    const chosen = await open(t, { folder, existingInstall: true });

    assert.equal((await chosen.state()).preferences.window.titleBar, "system");
    stored = JSON.parse(await readFile(file, "utf8"));
    assert.equal(stored.preferences.window.titleBar, "system");
});

test("a System title bar chosen in the old Window Options menu survives the migration", async (t) => {
    for (const [legacy, expected] of [
        // Setup wrote only these two fields: the upgrade default, not a choice.
        [{ titleBar: "system", startHidden: true }, "seamless"],
        // The old menu saved every field.
        [{ titleBar: "system", closeToTray: true, opacity: 82, material: "acrylic" }, "system"],
    ]) {
        const folder = await profile(t);

        await writeFile(join(folder, "window.json"), JSON.stringify(legacy));
        const app = await open(t, { folder, existingInstall: true });

        assert.equal((await app.state()).preferences.window.titleBar, expected);
    }
});

test("a version 1 file keeps a System title bar it imported from the old Window Options menu", async (t) => {
    for (const [legacy, expected] of [
        [{ titleBar: "system", startHidden: true }, "seamless"],
        [{ titleBar: "system", closeToTray: true, opacity: 82, material: "acrylic" }, "system"],
    ]) {
        const folder = await profile(t);
        const file = join(folder, "desktop.json");

        await writeFile(join(folder, "window.json"), JSON.stringify(legacy));
        // Version 1 imported window.json already; a later Desktop Settings change must not be undone.
        await writeFile(
            file,
            JSON.stringify({
                schemaVersion: 1,
                windowPreferencesVersion: 1,
                preferences: {
                    window: { titleBar: "system", closeToTray: false },
                    appearance: { opacity: 60 },
                },
            }),
        );
        const app = await open(t, { folder, existingInstall: true });
        const { preferences } = await app.state();

        assert.equal(preferences.window.titleBar, expected);
        assert.equal(preferences.window.closeToTray, false);
        assert.equal(preferences.appearance.opacity, 60);
        const stored = JSON.parse(await readFile(file, "utf8"));

        assert.equal(stored.windowPreferencesVersion, 2);
        assert.equal(stored.preferences.window.titleBar, expected);
    }
});

test("invalid window edits never save and a shortcut collision leaves the existing binding intact", async (t) => {
    let registered;
    const folder = await profile(t);
    const app = await open(t, {
        folder,
        handle(action, data) {
            assert.equal(action, "window.shortcut");

            if (data.shortcut === "Ctrl+Shift+O") {
                throw new Error("The show/hide shortcut is already in use.");
            }

            registered = data.enabled ? data.shortcut : null;
        },
    });

    await assert.rejects(
        app.patch({ window: { closeToTray: false }, appearance: { material: "sidebar" } }),
        { code: "invalid" },
    );
    await assert.rejects(app.patch({ appearance: { opacity: 101 } }), { code: "invalid" });
    await assert.rejects(app.patch({ window: { shortcut: "Shift+P" } }), { code: "invalid" });
    assert.equal((await app.state()).preferences.window.closeToTray, true);
    assert.equal(app.requests.length, 0);
    await app.patch({ window: { shortcutEnabled: true } });
    assert.equal(registered, "Ctrl+Shift+P");
    await assert.rejects(
        app.patch({ window: { shortcut: "Ctrl+Shift+O" } }),
        /shortcut is already in use/,
    );
    assert.equal(registered, "Ctrl+Shift+P");
    assert.equal((await app.state()).preferences.window.shortcut, registered);
    const stored = JSON.parse(await readFile(join(folder, "desktop.json"), "utf8"));

    assert.equal(stored.preferences.window.shortcut, registered);
    await app.patch({ window: { shortcut: "Ctrl+Alt+S" }, appearance: { opacity: 100 } });
    assert.equal(registered, "Ctrl+Alt+S");
    await app.patch({ window: { shortcutEnabled: false } });
    assert.equal(registered, null);
});

test("auto-save retries a sharing error without changing the old settings first", async (t) => {
    const folder = await profile(t);
    const app = await open(t, { folder });
    const file = join(folder, "desktop.json");
    const rename = fs.rename;
    let attempts = 0;

    t.mock.method(fs, "rename", async (source, target) => {
        assert.equal(target, file);

        if (++attempts === 1) {
            assert.equal(
                JSON.parse(await readFile(file, "utf8")).preferences.appearance.opacity,
                82,
            );

            throw Object.assign(new Error("The file is open"), { code: "EBUSY" });
        }

        await rename(source, target);
    });

    await app.patch({ appearance: { opacity: 28 } });
    assert.equal(attempts, 2);
    assert.equal(JSON.parse(await readFile(file, "utf8")).preferences.appearance.opacity, 28);
});

test("the Mac web view fallback does not turn off the saved see-through preference", async (t) => {
    const app = await open(t, { platform: "macos" });

    await app.patch({ appearance: { transparent: true } });
    await app.call("host.report", { event: "window.status", data: { effect: "web-view" } });
    const { preferences, window } = await app.state();

    assert.equal(window.effect, "web-view");
    assert.equal(preferences.appearance.transparent, true);
    await assert.rejects(
        app.call("host.report", { event: "window.status", data: { effect: "unknown" } }),
        { code: "invalid" },
    );
});

test("launch at login reflects native registration instead of a saved preference", async (t) => {
    const folder = await profile(t);
    const app = await open(t, {
        folder,
        platform: "macos",
        handle(action, data) {
            assert.equal(action, "window.login.set");

            return data.enabled;
        },
    });

    await assert.rejects(app.patch({ window: { loginEnabled: true } }), { code: "invalid" });
    await assert.rejects(
        app.call("action", { id: "window.login.set", data: { enabled: "true" } }),
        { code: "invalid" },
    );
    await app.call("action", { id: "window.login.set", data: { enabled: true } });
    assert.equal((await app.state()).window.loginEnabled, true);
    await app.call("host.report", { event: "platform", data: { loginEnabled: false } });
    assert.equal((await app.state()).window.loginEnabled, false);
    const stored = JSON.parse(await readFile(join(folder, "desktop.json"), "utf8"));

    assert(!Object.hasOwn(stored.preferences.window, "loginEnabled"));
});

test("desktop.json chooses who draws the Windows caption buttons; the page draws them by default", async (t) => {
    const folder = await profile(t);
    const file = join(folder, "desktop.json");

    assert.equal(
        (await (await open(t, { folder })).state()).preferences.window.captionButtons,
        "page",
    );

    for (const [stored, read] of [
        ["system", "system"],
        ["page", "page"],
        ["native", "page"],
    ]) {
        await writeFile(
            file,
            JSON.stringify({
                schemaVersion: 1,
                windowPreferencesVersion: 2,
                preferences: { window: { captionButtons: stored } },
            }),
        );
        const app = await open(t, { folder });

        assert.equal((await app.state()).preferences.window.captionButtons, read);
    }

    const app = await open(t, { folder });

    await app.patch({ window: { captionButtons: "system" } });
    assert.equal(
        JSON.parse(await readFile(file, "utf8")).preferences.window.captionButtons,
        "system",
    );
    await assert.rejects(app.patch({ window: { captionButtons: "dwm" } }));
});
