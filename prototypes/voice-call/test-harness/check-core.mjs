// Stubs the route host, not the file writes. The live cache and provider are never used.
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { mock } from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";

const scratch = await fs.mkdtemp(fileURLToPath(new URL("./.prefs-", import.meta.url)));
const cache = "/home/nohj/.cache/voice-call-proto";
const redirected = (path) => {
    assert.ok(path.startsWith(`${cache}/`), `Unexpected path: ${path}`);
    return join(scratch, path.slice(cache.length + 1));
};
const files = Object.fromEntries(["mkdir", "readFile", "rm", "writeFile"].map((name) =>
    [name, (path, ...args) => fs[name](redirected(path), ...args)]));
try {
    // Every real function first (merge-gate.ts imports mkdtemp, stat, symlink and unlink), then the redirected ones.
    mock.module("node:fs/promises", { exports: {
        ...fs,
        ...files,
        appendFile() { throw new Error("This test must not write timings"); },
        rename: (from, to) => fs.rename(redirected(from), redirected(to)),
    } });
    const { default: setup } = await import("../ext/voice-call-proto.ts");
    const routes = new Map();
    // A stub of every Web function the extension uses at setup; only the routes matter here.
    const disposers = [];
    const off = () => () => {};
    setup({ on: off, pendingApprovals: { on: off }, cwdOf: () => undefined }, {
        client() {},
        route: (method, path, handle) => routes.set(`${method} ${path}`, handle),
        conversationRoute() {},
        send() {},
        onDispose: (fn) => disposers.push(fn),
        error: (status, message) => Object.assign(new Error(message), { status }),
    });
    const get = (id) => routes.get("GET prefs")({ user: { id } });
    const put = (id, body) => routes.get("PUT prefs")({ user: { id }, body });
    assert.deepEqual(await get("first"), {});
    await put("first", { voice: "af_bella", speed: 1.2 });
    await put("second", { voice: "bf_emma" });
    assert.deepEqual(await get("first"), { voice: "af_bella", speed: 1.2 });
    assert.deepEqual(await get("second"), { voice: "bf_emma" });
    await assert.rejects(put("first", { text: "é".repeat(10240) }), { status: 413 });
    await assert.rejects(put("first", [1, 2]), { status: 400 });
    await assert.rejects(get("bad/id"), { status: 400 });
    await put("first", { smartTurn: false });
    assert.deepEqual(await get("first"), { smartTurn: false });
    assert.deepEqual((await fs.readdir(join(scratch, "prefs"))).sort(), ["first.json", "second.json"]);
    console.log("Prefs routes: missing file, separate people, limits, and atomic replacement passed");
    for (const dispose of disposers) await dispose();
} finally {
    mock.restoreAll();
    await fs.rm(scratch, { recursive: true, force: true });
}

// Feed one frame, mute across a partial frame, then resume. Only complete unmuted frames can leave the worklet.
let Capture;
const script = await fs.readFile(new URL("../ext/voice-call-proto/capture-worklet.js", import.meta.url), "utf8");
runInNewContext(script, {
    AudioWorkletProcessor: class { port = {}; },
    registerProcessor: (_name, processor) => { Capture = processor; },
});
const capture = new Capture();
const sent = [];
const message = (data) => capture.port.onmessage({ data });
const feed = (count) => capture.process([[new Float32Array(count)]]);
message({ port: { postMessage: (data) => sent.push(data.inputEpoch ?? data.length) } });
feed(512);
feed(256);
message({ muted: true, inputEpoch: 1 });
feed(1024);
message({ muted: false, inputEpoch: 2 });
feed(512);
assert.deepEqual(sent, [512, 1, 2, 512]);
console.log("Capture worklet: mute sends no frames and discards partial input");
