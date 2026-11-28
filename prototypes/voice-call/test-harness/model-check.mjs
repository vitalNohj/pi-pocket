// Loads each voice engine (TTS) the way a call does: its built worker, a "load" message, then a "say" message, in
// headless Chromium on WebGPU (SwiftShader, a software GPU: slow, but it runs the same WebGPU code paths and finds
// load errors) and on WASM. Records ready, error, time and length of the audio. Models are kept in a profile under
// ~/.cache, so a second run downloads nothing.
//
//   node test-harness/model-check.mjs [--device webgpu|wasm|both] [--only id,id] [--timeout-min 20] [--out file.json]
//
// Run from prototypes/voice-call after `node build.mjs`, inside the CPU scope (see README).
import { createServer } from "node:http";
import { readFileSync, existsSync, writeFileSync, mkdirSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { homedir } from "node:os";
import { chromium } from "/home/nohj/gunz-ci/live/node_modules/playwright-core/index.mjs";
import { TTS } from "../src/prefs.js";

const arg = (name, fallback) => {
    const i = process.argv.indexOf(`--${name}`);
    return i > 0 ? process.argv[i + 1] : fallback;
};
const devices = { both: ["webgpu", "wasm"], webgpu: ["webgpu"], wasm: ["wasm"] }[arg("device", "both")];
const only = arg("only", "")?.split(",").filter(Boolean);
const timeoutMs = Number(arg("timeout-min", "20")) * 60_000;
const outFile = arg("out", "test-harness/model-check-results.json");
// Extra fields for the load message, as JSON: to try another build of one engine (for example testRepo, testDtype).
const extra = JSON.parse(arg("load", "{}"));
// --load-only: on WebGPU, pass once the model is ready (SwiftShader is too slow to wait for speech from large models);
// load faults, such as a model the GPU runtime refuses, show at load.
const loadOnly = process.argv.includes("--load-only");
const TEXT = "Hi, I'm here. What should we work on?";

const dist = resolve("ext/voice-call-proto");
const types = { ".js": "text/javascript", ".mjs": "text/javascript", ".wasm": "application/wasm", ".html": "text/html", ".json": "application/json" };
const server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, "http://x").pathname);
    if (path === "/") {
        res.writeHead(200, { "content-type": "text/html" });
        return res.end("<!doctype html><title>model check</title>");
    }
    const file = join(dist, path);
    if (!file.startsWith(dist) || !existsSync(file)) {
        res.writeHead(404);
        return res.end();
    }
    res.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream" });
    res.end(readFileSync(file));
});
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
const origin = `http://127.0.0.1:${server.address().port}`;

const profile = join(homedir(), ".cache", "vcp-model-check");
mkdirSync(profile, { recursive: true });
const context = await chromium.launchPersistentContext(profile, {
    executablePath: "/home/nohj/.cache/ms-playwright/chromium-1243/chrome-linux64/chrome",
    headless: true,
    ignoreDefaultArgs: ["--disable-gpu"],
    args: ["--enable-unsafe-webgpu", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--use-webgpu-adapter=swiftshader", "--enable-features=Vulkan"],
});
const page = context.pages()[0] ?? (await context.newPage());
// Failed downloads (workers' too), with the reason, so a "network error" names its file.
context.on("requestfailed", (r) => console.log(`  request failed: ${r.url().slice(0, 160)} (${r.failure()?.errorText})`));
context.on("response", (r) => { if (r.status() >= 400) console.log(`  HTTP ${r.status()}: ${r.url().slice(0, 160)}`); });
await page.goto(origin);
const adapter = await page.evaluate(async () => {
    const a = await navigator.gpu?.requestAdapter();
    return a ? `${a.info?.vendor} ${a.info?.architecture}` : null;
});
console.log(`WebGPU adapter: ${adapter ?? "none"}`);

const engines = Object.entries(TTS).filter(([id, spec]) => spec.worker && (!only?.length || only.includes(id)));
// An engine marked cpuOnly is not checked on WebGPU, nor a gpuOnly one on WASM: the labels say so to the user.
const results = existsSync(outFile) ? JSON.parse(readFileSync(outFile, "utf8")) : {};
for (const [id, spec] of engines) {
    for (const device of devices) {
        const key = `${id}@${device}`;
        if ((spec.cpuOnly && device === "webgpu") || (spec.gpuOnly && device === "wasm")) {
            console.log(`${key} … skipped (${spec.cpuOnly ? "CPU" : "WebGPU"} only)`);
            continue;
        }
        process.stdout.write(`${key} … `);
        const r = await page.evaluate(
            ({ worker, device, text, timeoutMs, extra, loadOnly, streams }) =>
                new Promise((done) => {
                    const t0 = performance.now();
                    const w = new Worker(`/${worker}-worker.js`, { type: "module" });
                    const out = { ok: false };
                    const finish = (extra) => {
                        clearTimeout(timer);
                        w.terminate();
                        done({ ...out, ...extra });
                    };
                    const timer = setTimeout(() => finish({ error: `timed out after ${timeoutMs / 60000} min (${out.stage ?? "loading"})` }), timeoutMs);
                    let chunks = 0;
                    let samples = 0;
                    w.onerror = (e) => finish({ error: `worker: ${e.message}` });
                    w.onmessage = ({ data: m }) => {
                        if (m.type === "ready") {
                            Object.assign(out, { stage: "speaking", loadMs: Math.round(performance.now() - t0), device: m.device, dtype: m.dtype, voices: m.voices?.length ?? 0 });
                            // Ready on another device than asked: the asked device failed and the worker fell back.
                            if (m.device !== device) out.fellBack = `${device} -> ${m.device}`;
                            if (loadOnly) return finish({ ok: m.device === device, loadOnly: true, ...(m.device !== device && { error: `fell back to ${m.device}: ${out.note ?? ""}` }) });
                            const voice = m.voices?.[0];
                            out.sayAt = performance.now();
                            w.postMessage({ type: "say", text, gen: 1, id: 1, voice, speed: 1 });
                        } else if (m.type === "progress" && m.status === "note") {
                            out.note = m.message;
                        } else if (m.type === "error") {
                            finish({ error: m.message });
                        } else if (m.type === "audio") {
                            chunks++;
                            samples += m.audio.length;
                            out.firstAudioMs ??= Math.round(performance.now() - out.sayAt);
                            const seconds = samples / m.rate;
                            let peak = 0;
                            for (let i = 0; i < m.audio.length; i += 7) peak = Math.max(peak, Math.abs(m.audio[i]));
                            out.peak = Math.max(out.peak ?? 0, Number(peak.toFixed(3)));
                            out.audioS = Number(seconds.toFixed(2));
                            // A streaming engine sends many pieces, then audio-done; others send one piece.
                            if (!streams) finish({ ok: seconds > 0.5 && out.peak > 0.01, chunks });
                        } else if (m.type === "audio-done") {
                            finish({ ok: out.audioS > 0.5 && out.peak > 0.01, chunks });
                        }
                    };
                    w.postMessage({ type: "load", device, voice: undefined, ...extra });
                }),
            { worker: spec.worker, device, text: TEXT, timeoutMs, extra, loadOnly, streams: Boolean(spec.streams) },
        );
        delete r.sayAt;
        delete r.stage;
        results[key] = { ...r, label: spec.label, at: new Date().toISOString() };
        writeFileSync(outFile, JSON.stringify(results, null, 2));
        console.log(r.ok
            ? r.loadOnly ? `OK loads on ${r.device}/${r.dtype} in ${r.loadMs} ms` : `OK ${r.device}/${r.dtype} load ${r.loadMs} ms, first audio ${r.firstAudioMs} ms, ${r.audioS} s, peak ${r.peak}${r.fellBack ? ` (fell back ${r.fellBack})` : ""}`
            : `FAIL ${r.error ?? `audio ${r.audioS} s peak ${r.peak}`}`);
    }
}
await context.close();
server.close();
