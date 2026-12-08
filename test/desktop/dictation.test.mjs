import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { runInNewContext } from "node:vm";
import { checkModelStorage } from "./dictation-smoke.mjs";
import { fixture } from "./fixture.mjs";

// The installer smoke also runs these tests against its packaged controller and segmenter.
const installed = process.env.PI_POCKET_TEST_DICTATION_ASSETS;
const assets = installed
    ? pathToFileURL(installed + "/")
    : new URL("../../packaging/desktop/", import.meta.url);
const dictation = new URL("controller/dictation/", assets);
const { DesktopController } = await import(new URL("controller/index.mjs", assets));
const { FRAME_SAMPLES, pcmFrame, registerDictation } = await import(
    new URL("index.mjs", dictation)
);
const { SpeechModels } = await import(new URL("models.mjs", dictation));
const { loadExtension } = await import(new URL("extension.mjs", dictation));
const { Phrases, ModelCache } = await loadExtension(
    installed ? new URL("runtime/", dictation) : new URL("../../", import.meta.url),
);

const speech = {
    id: "small",
    name: "Small model",
    files: [{ size: 4 }],
    family: "whisper",
};
const another = { ...speech, id: "another", name: "Another model" };
const large = { ...speech, id: "large", name: "Large model", files: [{ size: 700_000_001 }] };

async function pageBridge({ path = "/pocket", effective, secure = true, frame = false } = {}) {
    // This VM test uses source scripts. The GUI smoke checks the installed bridge, which
    // the Windows launcher embeds and macOS bundles separately from the controller.
    const scripts = new URL("../../packaging/desktop/", import.meta.url);
    const [bootstrap, adapter] = await Promise.all(
        ["bridge/bootstrap.js", "protocol/page-dictation.js"].map((name) =>
            readFile(new URL(name, scripts), "utf8"),
        ),
    );
    const origin = "https://speech.example.test";
    const window = { origin: effective ?? origin };
    const navigator = { userActivation: { isActive: false } };
    const document = { hidden: false, focused: true, hasFocus: () => document.focused };
    const outgoing = [];
    const listeners = new Map();
    let receive;

    window.top = frame ? {} : window;
    runInNewContext(
        bootstrap.replace(
            "/* POCKET_BRIDGE_ARGUMENTS */",
            () => `config, transport, ${adapter.trim().replace(/;$/, "")}`,
        ),
        {
            config: { origin, basePath: "/pocket", items: [] },
            transport: {
                send: (packet) => outgoing.push(structuredClone(packet)),
                listen: (next) => {
                    receive = next;
                },
            },
            window,
            location: { origin, protocol: "https:", pathname: path },
            isSecureContext: secure,
            crypto: globalThis.crypto,
            document,
            navigator,
            addEventListener: (name, handler) => listeners.set(name, handler),
        },
    );

    return { api: window.pocketDictation, receive, outgoing, navigator, document, listeners };
}

test("the native speech adapter is scoped to a bound, secure Pi Pocket page and needs a gesture", async () => {
    for (const invalid of [
        { effective: "null" },
        { path: "/pocket/login" },
        { secure: false },
        { frame: true },
    ]) {
        assert.equal((await pageBridge(invalid)).api, undefined);
    }

    const { api, outgoing, receive, navigator, document, listeners } = await pageBridge();
    const connection = api.attach((op) => {
        if (op === "hold") {
            recognition.start();
        }

        if (op === "release") {
            recognition.stop();
        }

        return true;
    });
    const recognition = new connection.Recognition();
    const results = [];
    const errors = [];

    recognition.onresult = ({ results: parts }) => results.push(parts[0][0].transcript);
    recognition.onerror = ({ error }) => errors.push(error);
    assert.throws(() => recognition.start(), /press its microphone button/);
    navigator.userActivation.isActive = true;
    assert.throws(() => recognition.start(), /finish loading/);
    navigator.userActivation.isActive = false;
    assert.deepEqual(outgoing, []);

    receive({ type: "bind", key: "lease" });
    const { scope } = outgoing.shift();
    const packet = { type: "dictation", key: "lease", scope };

    assert.match(scope, /^[a-f0-9]{32}$/);
    document.focused = false;
    receive({ ...packet, op: "hold" });
    document.focused = true;
    receive({ ...packet, key: "older", op: "hold" });
    receive({ ...packet, scope: "older", op: "hold" });
    assert.deepEqual(outgoing, []);

    listeners.get("compositionstart")();
    receive({ ...packet, op: "toggle" });
    receive({ ...packet, op: "hold" });
    assert.deepEqual(outgoing, [], "the native binding must leave input methods alone");
    listeners.get("compositionend")();
    receive({ ...packet, op: "hold" });
    const { id, op } = outgoing.shift();

    assert.equal(op, "start");
    receive({ ...packet, op: "result", id: "older", parts: [{ text: "old", final: true }] });
    receive({ ...packet, op: "result", id, parts: [{ text: "words", final: true }] });
    assert.deepEqual(results, ["words"]);
    receive({ ...packet, op: "release" });
    assert.deepEqual(outgoing.shift(), { ...packet, op: "stop", id });
    receive({ ...packet, op: "end", id });

    navigator.userActivation.isActive = true;
    recognition.start();
    const manual = outgoing.shift().id;

    receive({ ...packet, op: "release" });
    receive({ ...packet, op: "interrupt" });
    assert.deepEqual(outgoing, [], "key release and interruption must not stop a manual recording");
    listeners.get("compositionstart")();
    receive({ ...packet, op: "escape" });
    assert.deepEqual(outgoing, [], "Escape belongs to the active input method");
    listeners.get("compositionend")();
    receive({ ...packet, op: "escape" });
    assert.deepEqual(outgoing.shift(), { ...packet, op: "cancel", id: manual });
    receive({ ...packet, op: "escape" });
    assert.deepEqual(outgoing, [], "Escape does not start recognition when idle");
    navigator.userActivation.isActive = false;
    receive({ ...packet, op: "hold" });
    const held = outgoing.shift().id;

    receive({ ...packet, op: "interrupt" });
    assert.deepEqual(outgoing.shift(), { ...packet, op: "cancel", id: held });
    receive({ ...packet, op: "hold" });
    outgoing.shift();
    listeners.get("pagehide")();
    assert.deepEqual(outgoing.shift(), { ...packet, op: "detach" });
    assert.deepEqual(errors, ["aborted", "aborted", "aborted"]);
});

test("only an unhandled native gesture can request the anywhere fallback", async () => {
    const { api, outgoing, receive } = await pageBridge();

    api.attach(() => false);
    receive({ type: "bind", key: "lease" });
    const { scope } = outgoing.shift();
    const packet = { type: "dictation", key: "lease", scope };
    const id = "1".repeat(32);

    receive({ ...packet, op: "toggle" });
    assert.deepEqual(outgoing, []);
    receive({ ...packet, op: "release", id });
    assert.deepEqual(outgoing, []);
    receive({ ...packet, op: "hold", id });
    assert.deepEqual(outgoing, [{ ...packet, op: "key-unhandled", id }]);
});

const setupCleanups = new WeakMap();

function afterSetup(t, close) {
    let cleanups = setupCleanups.get(t);

    if (!cleanups) {
        cleanups = [];
        setupCleanups.set(t, cleanups);
        t.after(async () => {
            // A controller can still write its log, including one reopened on the same
            // folder. Close every controller and server before removing its folder.
            const errors = [];

            for (const cleanup of cleanups.toReversed()) {
                try {
                    await cleanup();
                } catch (error) {
                    errors.push(error);
                }
            }

            if (errors.length) {
                throw new AggregateError(errors, "Dictation fixture cleanup failed");
            }
        });
    }

    cleanups.push(close);
}

async function setup(t, reuse, platform = "windows") {
    const folder = reuse ?? (await mkdtemp(join(tmpdir(), "desktop-dictation-")));

    if (!reuse) {
        afterSetup(t, () => rm(folder, { recursive: true, force: true }));
    }

    const remote = await fixture();

    afterSetup(t, () => remote.close());
    const packets = [];
    let id = 0;
    let fails = false;
    let text = "fixture words";
    const activity = [];
    const controller = new DesktopController({
        folder,
        platform,
        version: "1.0.0",
        write(packet) {
            packets.push(packet);

            if (packet.type === "host") {
                const value = ["local.inspect", "local.stop"].includes(packet.action)
                    ? { status: "stopped", owned: false, verified: false }
                    : null;

                void controller.receive({
                    id: ++id,
                    command: "host.result",
                    value: { id: packet.id, ok: true, value },
                });
            }
        },
    });

    afterSetup(t, () => controller.close());
    await registerDictation(controller, {
        folder,
        extension: {
            MODELS: [speech, another, large],
            modelById: (key) => [speech, another, large].find(({ id }) => id === key),
            modelSize: (model) => model.files[0].size,
            Phrases,
            ModelCache: class {
                constructor(root) {
                    this.root = root;
                }
                async withFile(_pin, signal, read) {
                    signal.throwIfAborted();
                    await mkdir(this.root);
                    const file = join(this.root, "test-pin");

                    await writeFile(file, "test");

                    if (fails) {
                        throw new Error("damaged file");
                    }

                    await read(file);
                }
                async installedFile(_pin, signal) {
                    signal.throwIfAborted();
                    const file = join(this.root, "test-pin");

                    assert.equal(await readFile(file, "utf8"), "test");

                    return file;
                }
            },
        },
        engine: {
            warm(selected) {
                activity.push(selected);
            },
            decode(samples) {
                assert(samples instanceof Float32Array && samples[0] === 0.375);
                activity.push("decode");

                if (text instanceof Error) {
                    throw text;
                }

                return text;
            },
            idle() {
                activity.push("idle");
            },
            drop() {
                activity.push("drop");
            },
        },
    });
    await controller.load();

    async function call(command, value) {
        const request = ++id;

        await controller.receive({ id: request, command, value });

        return packets.find((packet) => packet.id === request && packet.type === "result");
    }

    return {
        controller,
        folder,
        remote,
        packets,
        activity,
        call,
        action: (id, data) => call("action", { id, data }),
        report: (suffix, data) => call("host.report", { event: `dictation.${suffix}`, data }),
        setFailure: () => {
            fails = true;
        },
        hear: (next) => {
            text = next;
        },
    };
}

test("the model store verifies streamed pins before committing complete slots", async (t) => {
    const folder = await mkdtemp(join(tmpdir(), "desktop-model-store-"));

    t.after(() => rm(folder, { recursive: true, force: true }));
    await checkModelStorage(folder, SpeechModels, ModelCache);
});

test("only Settings can show the fixed model folder, with no path argument", async (t) => {
    const { controller, folder, packets, action } = await setup(t);
    const root = join(folder, "speech-models-v1");

    assert.deepEqual(await readdir(root), []);
    await rm(root, { recursive: true });
    assert.equal((await action("dictation.showFolder", { path: folder })).ok, false);
    assert.equal((await action("dictation.showFolder", folder)).ok, false);
    assert.equal(
        packets.some(({ action }) => action === "dictation.showFolder"),
        false,
    );
    assert.equal((await action("dictation.showFolder")).ok, true);
    assert.deepEqual(await readdir(root), []);
    const opened = packets.filter(({ action }) => action === "dictation.showFolder");

    assert.equal(opened.length, 1);
    assert(!Object.hasOwn(opened[0], "data"));
    assert(!JSON.stringify(controller.snapshot().dictation).includes(root));
});

test("models beyond the engine limit are visible but cannot be downloaded or selected", async (t) => {
    const { controller, folder, action } = await setup(t);
    const listed = controller.snapshot().dictation.models.find(({ id }) => id === large.id);

    assert.equal(listed.bytes, 700_000_001);
    assert.match(listed.limitation, /bundled speech engine's memory limit/);

    for (const kind of ["download", "select"]) {
        assert.equal(
            (await action(`dictation.${kind}`, { model: large.id })).error.code,
            "dictation-model-unsupported",
        );
    }

    assert.deepEqual(await readdir(join(folder, "speech-models-v1")), []);
});

test("dictation preference choices and installed models are device state; a failure keeps the old model", async (t) => {
    const desktop = await setup(t);
    const state = () => desktop.controller.snapshot();

    assert.equal(state().preferences.dictation.key, "default");
    assert.equal(state().dictation.selected, null);
    assert.equal(
        (await desktop.call("patchPreferences", { dictation: { key: "F9", keyMode: "tap" } })).ok,
        true,
    );
    assert.equal(
        (await desktop.call("patchPreferences", { dictation: { key: "Ctrl+c" } })).ok,
        false,
    );
    assert.equal((await desktop.action("dictation.download", { model: "../file" })).ok, false);
    assert.equal((await desktop.action("dictation.download", { model: speech.id })).ok, true);
    assert.equal(state().dictation.selected, speech.id);
    assert.equal((await desktop.action("dictation.download", { model: another.id })).ok, true);
    assert.equal((await desktop.action("dictation.select", { model: another.id })).ok, true);
    assert.equal((await desktop.action("dictation.remove", { model: speech.id })).ok, true);
    desktop.setFailure();
    assert.equal(
        (await desktop.action("dictation.download", { model: speech.id })).error.code,
        "dictation-model",
    );
    assert.deepEqual(await readdir(join(desktop.folder, "speech-models-v1")), [
        another.id,
        "selected",
    ]);

    const reopened = await setup(t, desktop.folder);

    assert.equal(reopened.controller.snapshot().preferences.dictation.key, "F9");
    assert.equal(reopened.controller.snapshot().dictation.selected, another.id);
});

test("only supported dictation keys are saved; collisions leave both preferences intact", async (t) => {
    for (const platform of ["windows", "macos"]) {
        const { controller, folder, call } = await setup(t, undefined, platform);
        const primary = platform === "windows" ? "ControlRight" : "MetaRight";
        const shortcut = platform === "windows" ? "Ctrl+Shift+P" : "Meta+Shift+P";
        const window = { shortcutEnabled: true, shortcut };
        const file = join(folder, "desktop.json");
        const saved = () => readFile(file, "utf8");
        const learn = (key) => call("patchPreferences", { dictation: { key } });
        const selected = () => controller.snapshot().preferences.dictation.key;
        const chord = `${primary}+ShiftLeft+KeyP`;

        assert.equal((await learn(chord)).ok, true);
        const before = await saved();

        assert.equal(
            (await call("patchPreferences", { window })).error.code,
            "dictation-key-conflict",
        );
        assert.equal(await saved(), before);
        assert.equal(selected(), chord);
        assert.equal(controller.snapshot().preferences.window.shortcutEnabled, false);

        assert.equal((await learn("ControlLeft+ControlRight")).ok, true);
        assert.equal((await call("patchPreferences", { window })).ok, true);
        const modifierOnly = await saved();
        const reserved =
            platform === "windows"
                ? ["MetaLeft+KeyR", "AltLeft+Space", "F12"]
                : ["MetaRight+Space", "ControlLeft+F4", "ControlLeft+MetaLeft+KeyQ"];

        assert.equal((await learn(chord)).error.code, "dictation-key-conflict");

        for (const key of [
            "KeyA",
            "ShiftRight+Digit4",
            "Escape",
            "AltLeft+KeyV",
            `${primary}+KeyN`,
            "ControlRight+ControlLeft",
            "ControlRight+ControlRight",
            "ControlLeft+F99",
            {},
            ...reserved,
        ]) {
            assert.equal((await learn(key)).error.code, "dictation-key");
        }

        assert.equal(await saved(), modifierOnly);
        assert.equal(selected(), "ControlLeft+ControlRight");
        const reopened = await setup(t, folder, platform);

        assert.equal(reopened.controller.dictationPreferences.key, "ControlLeft+ControlRight");

        // A hand-edited settings file also cannot activate both actions.
        const edited = JSON.parse(modifierOnly);

        edited.preferences.dictation.key = chord;
        await writeFile(file, JSON.stringify(edited));
        const conflict = (await setup(t, folder, platform)).controller.snapshot();

        assert.equal(conflict.preferences.dictation.key, "none");
        assert.equal(conflict.preferences.window.shortcutEnabled, true);
        assert(
            conflict.warnings.includes(
                "The dictation key is off because it matches the Window shortcut.",
            ),
        );
    }
});

test("Windows saves and restores exact single dictation keys without widening their scope", async (t) => {
    const { folder, call } = await setup(t, undefined, "windows");
    const learn = (key) => call("patchPreferences", { dictation: { key } });

    for (const key of ["ControlRight", "AltRight", "ContextMenu", "F9"]) {
        const result = await learn(key);

        assert.equal(result.ok, true, `Save ${key}: ${result.error?.message ?? ""}`);
        assert.equal((await setup(t, folder, "windows")).controller.dictationPreferences.key, key);
    }

    for (const key of ["ControlRight+ContextMenu", "AltRight+F9", "AltGraph"]) {
        assert.equal((await learn(key)).error.code, "dictation-key");
    }

    const mac = await setup(t, undefined, "macos");

    assert.equal(
        (await mac.call("patchPreferences", { dictation: { key: "ContextMenu" } })).error.code,
        "dictation-key",
    );
});

test("native PCM is scoped, bounded, and decoded only for a live request", async (t) => {
    const desktop = await setup(t);
    const { controller, packets, activity, report, action, remote } = desktop;

    await action("dictation.download", { model: speech.id });
    const connected = await action("home.connect", { address: remote.address });

    assert.equal(connected.ok, true);
    const { generation } = controller.snapshot().home.active;
    const target = { generation, scope: "0".repeat(32) };
    const request = { ...target, id: "1".repeat(32) };
    const bytes = Buffer.alloc(FRAME_SAMPLES * 2);

    for (let i = 0; i < bytes.length; i += 2) {
        bytes.writeInt16LE(12288, i);
    }

    const frame = bytes.toString("base64");

    assert.deepEqual(pcmFrame(frame), bytes);

    for (const invalid of [
        frame + "=",
        frame.replace(/=$/, "A"),
        frame.replace(/^./, "_"),
        frame.slice(4),
    ]) {
        assert.equal(pcmFrame(invalid), null);
    }

    assert.equal((await report("start", request)).ok, false);
    assert.equal((await report("attach", { ...target, generation: generation + 1 })).ok, true);
    assert.equal((await report("start", request)).ok, false);
    await report("attach", target);
    assert.equal(controller.snapshot().dictation.canDictate, true);
    assert.equal((await action("dictation.toggle")).ok, true);
    assert.equal((await report("start", request)).ok, true);
    assert.equal(
        controller.snapshot().menus.tray.find(({ id }) => id === "dictation.toggle").label,
        "Stop Dictation",
    );
    assert.equal(
        (await action("dictation.remove", { model: speech.id })).error.code,
        "dictation-busy",
    );
    assert.equal((await report("frame", { ...request, pcm: frame + "AAAA" })).ok, false);
    await report("frame", { ...request, generation: generation + 1, pcm: frame });
    await report("frame", { ...request, id: "2".repeat(32), pcm: frame });

    for (let i = 0; i < 4; i++) {
        assert.equal((await report("frame", { ...request, pcm: frame })).ok, true);
    }

    assert.equal((await report("stop", request)).ok, true);
    assert.deepEqual(activity, [speech.id, "decode", "idle"]);
    assert.equal(controller.snapshot().dictation.recent.length, 1);
    assert.equal((await action("dictation.copyLast")).ok, true);
    const copy = packets.find(({ action }) => action === "dictation.copy");

    assert.deepEqual(copy.data, { generation, text: "fixture words" });

    await report("detach", target);
    assert.equal((await action("dictation.copyLast")).ok, false);
    assert.deepEqual(controller.snapshot().dictation.recent, []);
    assert.equal(controller.snapshot().dictation.canDictate, false);
    assert.equal((await action("dictation.remove", { model: speech.id })).ok, true);
    assert.equal(activity.at(-1), "drop");
    assert.equal(controller.snapshot().dictation.selected, null);
    assert(!controller.snapshot().dictation.models.some(({ installed }) => installed));
    assert(!remote.requests.some(({ path }) => path.includes("dictation")));
});

test("anywhere is opt-in, uses the same engine, and never delivers audio or words to a page", async (t) => {
    const desktop = await setup(t);
    const { controller, packets, activity, call, report, action, remote } = desktop;
    const snapshot = () => controller.snapshot();
    const native = { id: "2".repeat(32) };
    const menu = (id) => snapshot().menus.tray.find((row) => row.id === id);
    const op = (name, data = native) => report(`anywhere.${name}`, data);

    await action("dictation.download", { model: speech.id });
    assert.equal(snapshot().preferences.dictation.anywhere, false);
    assert.equal(menu("dictation.toggle").enabled, false);
    assert.equal((await op("start")).ok, false);
    assert.equal((await call("patchPreferences", { dictation: { anywhere: true } })).ok, true);
    assert.equal(menu("dictation.toggle").enabled, true);
    assert.equal((await op("permissions", { key: "permission", microphone: "blocked" })).ok, true);
    assert.equal(snapshot().dictation.permissions.microphone, "blocked");

    assert.equal((await action("home.connect", { address: remote.address })).ok, true);
    const generation = snapshot().home.active.generation;
    const target = { generation, scope: "0".repeat(32) };
    const request = { ...target, ...native };

    await report("attach", target);
    assert.equal((await op("start")).ok, true);
    assert.equal(menu("dictation.toggle").label, "Stop Dictation");
    assert.equal(menu("dictation.anywhere.cancel").enabled, true);
    assert.equal((await report("start", request)).error.code, "dictation-busy");
    await report("detach", target);
    await report("cancel", request);
    assert.equal(snapshot().dictation.anywhereActive, true);
    const bytes = Buffer.alloc(FRAME_SAMPLES * 2);

    for (let i = 0; i < bytes.length; i += 2) {
        bytes.writeInt16LE(12288, i);
    }

    for (let i = 0; i < 4; i++) {
        assert.equal((await op("frame", { ...native, pcm: bytes.toString("base64") })).ok, true);
    }

    assert.equal((await op("stop")).ok, true);
    assert.deepEqual(activity, [speech.id, "decode", "idle"]);
    assert.equal(
        packets.some(({ action }) => action === "dictation.event"),
        false,
    );
    const events = packets
        .filter(({ action }) => action === "dictation.anywhere.event")
        .map(({ data }) => data);

    assert.equal(events.at(-1).text, "fixture words");
    assert.equal(Object.hasOwn(events.at(-1), "generation"), false);
    assert(!remote.requests.some(({ path }) => path.includes("dictation")));
    const [entry] = snapshot().dictation.recent;

    assert.equal(entry.source, "anywhere");
    assert.equal(entry.status, "complete");
    assert.equal(entry.preview, "fixture words");
    assert.equal((await action("dictation.copyRecent", { id: entry.id })).ok, true);
    assert.equal((await action("dictation.copyLast")).ok, true);
    assert.deepEqual(
        packets
            .filter(({ action }) => action === "dictation.anywhere.copy")
            .map(({ data }) => data),
        Array(2).fill({ generation, text: "fixture words" }),
    );

    assert.equal((await op("start")).ok, true);
    await op("cancel");
    await op("stop");
    assert.equal(snapshot().dictation.anywhereActive, false);
    assert.equal(
        packets.filter(({ action }) => action === "dictation.anywhere.event").length,
        events.length,
    );

    assert.equal((await op("start")).ok, true);
    await call("patchPreferences", { dictation: { anywhere: false } });
    await op("permissions", { key: "permission", microphone: "blocked" });
    assert.equal((await action("dictation.copyLast")).ok, false);
    await op("stop");
    assert.equal(snapshot().dictation.anywhereActive, false);
    assert.equal(
        packets.filter(({ action }) => action === "dictation.anywhere.event").length,
        events.length,
    );
    assert.deepEqual(snapshot().dictation.recent, []);
});

test("offline Dictate anywhere keeps words recognized before a microphone failure as an error", async (t) => {
    const { controller, report, action, call, packets, hear } = await setup(t);
    const session = { id: "3".repeat(32) };
    const audio = Buffer.alloc(FRAME_SAMPLES * 2);

    for (let i = 0; i < audio.length; i += 2) {
        audio.writeInt16LE(12288, i);
    }

    await action("dictation.download", { model: speech.id });
    await call("patchPreferences", { dictation: { anywhere: true } });
    assert.equal((await report("anywhere.start", session)).ok, true);
    hear("words before unplugging");
    const pcm = audio.toString("base64");

    for (let i = 0; i < 40; i++) {
        assert.equal((await report("anywhere.frame", { ...session, pcm })).ok, true);
    }

    await new Promise(setImmediate);
    assert.equal((await report("anywhere.fail", session)).ok, true);
    await report("anywhere.cancel", session); // A second terminal report does not replace the error.
    const [entry, extra] = visibleHistory(controller);

    assert.equal(extra, undefined);
    assert.equal(entry.source, "anywhere");
    assert.equal(entry.status, "error");
    assert.equal(entry.preview, "words before unplugging");
    assert.equal((await action("dictation.copyLast")).ok, false);
    assert.equal((await action("dictation.copyRecent", { id: entry.id })).ok, true);
    assert.deepEqual(packets.find(({ action }) => action === "dictation.anywhere.copy").data, {
        generation: 0,
        text: "words before unplugging",
    });
});

const visibleHistory = (controller) => controller.snapshot().dictation.recent;
const hasCopyLast = (controller) =>
    controller.snapshot().menus.tray.find(({ id }) => id === "dictation.copyLast").enabled;

async function historyCapture(desktop) {
    const { controller, report, action, remote } = desktop;

    assert.equal((await action("dictation.download", { model: speech.id })).ok, true);
    assert.equal((await action("home.connect", { address: remote.address })).ok, true);
    const target = { generation: controller.activeGeneration, scope: "c".repeat(32) };

    await report("attach", target);
    const audio = Buffer.alloc(FRAME_SAMPLES * 2);

    for (let i = 0; i < audio.length; i += 2) {
        audio.writeInt16LE(12288, i);
    }

    let nextId = 0;

    return {
        target,
        async start() {
            const session = { ...target, id: (++nextId).toString(16).padStart(32, "0") };

            assert.equal((await report("start", session)).ok, true);

            return session;
        },
        async feed(session, count = 4, silent = false) {
            const pcm = (silent ? Buffer.alloc(audio.length) : audio).toString("base64");

            for (let i = 0; i < count; i++) {
                assert.equal((await report("frame", { ...session, pcm })).ok, true);
            }
        },
    };
}

test("recent dictations keep five outcomes in memory and copy the full words on request", async (t) => {
    const desktop = await setup(t);
    const { controller, report, action, call, packets, folder, hear } = desktop;
    const { target, start, feed } = await historyCapture(desktop);
    const preferences = join(folder, "desktop.json");
    const saved = await readFile(preferences);
    const before = Date.now();
    const prefix = "private transcript fixture";
    const long = `${prefix} ${"字".repeat(5900)} final word`;

    async function record(text, end, behavior) {
        const session = await start();

        hear(text);
        await feed(session, behavior === "interim" ? 40 : 4);

        if (behavior === "settled" || behavior === "decode-error") {
            await feed(session, 12, true);
        }

        // Let the segmenter publish what it heard before capture aborts or fails.
        await new Promise(setImmediate);

        if (behavior === "decode-error") {
            hear(new Error("Private engine failure detail"));
            await feed(session);
        }

        assert.equal((await report(end, session)).ok, true);
    }

    const oldest = `${prefix} evicted`;
    const canceled = `${prefix} canceled interim`;
    const captureError = `${prefix} before capture error`;
    const decodeError = `${prefix} before decode error`;
    const newest = `${prefix} newest`;

    await record(oldest, "stop");
    const oldestId = visibleHistory(controller)[0].id;

    await record(long, "stop");
    await record(canceled, "cancel", "interim");
    await record(captureError, "fail", "settled");
    await record(decodeError, "stop", "decode-error");
    assert(hasCopyLast(controller));
    assert.equal((await action("dictation.copyLast")).ok, true); // Skip incomplete takes.
    await record(newest, "stop");
    // Blank takes and repeated terminal reports must not add a row.
    const silent = await start();

    await report("cancel", silent);
    await report("fail", silent);
    const entries = visibleHistory(controller);

    assert.deepEqual(
        entries.map(({ preview, status }) => [preview, status]),
        [
            [newest, "complete"],
            [decodeError, "error"],
            [captureError, "error"],
            [canceled, "canceled"],
            [`${long.slice(0, 200)}…`, "complete"],
        ],
    );
    assert(
        entries.every(
            ({ source, at }) => source === "pi-pocket" && at >= before && at <= Date.now(),
        ),
    );
    assert(entries.every(({ id }, index) => index === 0 || id < entries[index - 1].id));
    assert(hasCopyLast(controller));
    assert(!JSON.stringify(controller.snapshot()).includes(long));
    assert(!JSON.stringify(packets).includes("Private engine failure detail"));
    assert.equal((await action("dictation.copyRecent", { id: oldestId })).ok, false);
    assert.equal((await action("dictation.copyRecent", { text: "outside text" })).ok, false);
    assert.equal((await action("dictation.copyRecent", { id: entries.at(-1).id })).ok, true);
    assert.equal((await call("host.report", { event: "focus", data: true })).ok, true);
    assert.equal((await call("host.report", { event: "visibility", data: true })).ok, true);
    assert.equal((await call("host.report", { event: "focus", data: false })).ok, true);
    assert.equal((await call("host.report", { event: "visibility", data: false })).ok, true);
    assert.equal(controller.snapshot().home.active.generation, target.generation);
    assert(hasCopyLast(controller), "The native menu can copy with no visible or focused page.");
    assert.equal((await action("dictation.copyLast")).ok, true);
    assert.deepEqual(
        packets.filter(({ action }) => action === "dictation.copy").map(({ data }) => data),
        [
            { generation: target.generation, text: long },
            { generation: target.generation, text: long },
            { generation: target.generation, text: newest },
        ],
    );
    assert.equal((await action("dictation.clearRecent")).ok, true);
    assert.deepEqual(visibleHistory(controller), []);
    assert(!hasCopyLast(controller));
    assert.equal((await action("dictation.copyRecent", { id: entries[0].id })).ok, false);
    assert.equal((await action("dictation.copyLast")).ok, false);

    await record(canceled, "cancel", "interim");
    assert.equal(visibleHistory(controller).length, 1);
    assert(!hasCopyLast(controller));
    assert.equal((await action("dictation.copyLast")).ok, false);
    await record(`${prefix} before restart`, "stop");
    assert.equal(visibleHistory(controller).length, 2);
    await controller.close();
    assert.deepEqual(await readFile(preferences), saved);
    const log = join(folder, "diagnostics.log");

    assert((await stat(log)).size > 0);
    assert(!(await readFile(log, "utf8")).includes(prefix));
    const reopened = await setup(t, folder);

    assert.deepEqual(visibleHistory(reopened.controller), []);
    assert(!hasCopyLast(reopened.controller));
});

test("a switch discards the prior connection's history before its detach arrives", async (t) => {
    const desktop = await setup(t);
    const { controller, report, action } = desktop;
    const { target, start, feed } = await historyCapture(desktop);
    const finished = await start();

    await feed(finished);
    await report("stop", finished);
    const [{ id }] = visibleHistory(controller);
    const pending = await start();

    await feed(pending, 40);
    const other = await fixture();

    afterSetup(t, () => other.close());
    assert.equal((await action("home.connect", { address: other.address })).ok, true);
    assert.deepEqual(visibleHistory(controller), []);
    assert(!hasCopyLast(controller));
    assert.equal((await action("dictation.copyRecent", { id })).ok, false);
    assert.equal((await action("dictation.copyLast")).ok, false);
    await report("cancel", pending);
    await report("detach", target);
    assert.deepEqual(visibleHistory(controller), []);
});

test("detaching cancels a capture before it can produce another result", async (t) => {
    const desktop = await setup(t);
    const { controller, packets, activity, report, action, remote } = desktop;

    await action("dictation.download", { model: speech.id });
    await action("home.connect", { address: remote.address });
    const target = {
        generation: controller.snapshot().home.active.generation,
        scope: "a".repeat(32),
    };
    const request = { ...target, id: "b".repeat(32) };

    await report("attach", target);
    await report("start", request);
    await report("detach", target);
    await report("stop", request);
    assert.deepEqual(activity, [speech.id, "drop"]);
    assert.equal(controller.snapshot().dictation.recording, false);
    assert(!packets.some(({ action }) => action === "dictation.event"));
});
