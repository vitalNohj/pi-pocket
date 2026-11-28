// A test kit for a computer with a real GPU: serves the built voice workers and a page that runs every voice engine
// (TTS) on WebGPU, one by one, and sends each result back here. Results: /tmp/vcp-gpu-kit/results.json.
//
//   node test-harness/gpu-kit.mjs [host] [port]      (default 100.102.233.84 8790, the Tailscale address)
//
// The page needs a secure context for WebGPU and the Cache API. Over plain http the other computer's Chrome must be
// started with --unsafely-treat-insecure-origin-as-secure=<this origin> and its own --user-data-dir.
import { createServer } from "node:http";
import { readFileSync, existsSync, writeFileSync, mkdirSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { TTS } from "../src/prefs.js";

const host = process.argv[2] ?? "100.102.233.84";
const port = Number(process.argv[3] ?? 8790);
const token = randomBytes(6).toString("hex");
const dist = resolve("ext/voice-call-proto");
const outDir = "/tmp/vcp-gpu-kit";
mkdirSync(outDir, { recursive: true });
const outFile = join(outDir, "results.json");
const state = { started: null, done: false, adapter: null, total: 0, results: {} };
const save = () => writeFileSync(outFile, JSON.stringify(state, null, 2));

const engines = Object.entries(TTS)
    .filter(([, spec]) => spec.worker && !spec.cpuOnly)
    .map(([id, spec]) => ({ id, worker: spec.worker, label: spec.label, streams: Boolean(spec.streams) }));
state.total = engines.length;

const page = `<!doctype html><meta charset="utf-8"><title>Voice engines on this GPU</title>
<style>body{font:14px system-ui;background:#111;color:#ddd;padding:16px}td,th{padding:4px 8px;text-align:left}
.ok{color:#7c7}.bad{color:#f77}</style>
<h1>Voice engines on this GPU</h1><p id="gpu">Checking the GPU…</p><table id="t"><tr><th>Engine</th><th>Result</th></tr></table>
<script type="module">
// ?only=id,id tests just those engines (for a rerun after a fix).
const only = new URLSearchParams(location.search).get("only")?.split(",").filter(Boolean);
const engines = ${JSON.stringify(engines)}.filter((e) => !only?.length || only.includes(e.id));
const TEXT = "Hi, I'm here. What should we work on?";
const post = (path, body) => fetch(path + "?t=${token}", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const row = (name, text, cls) => { const tr = document.createElement("tr"); tr.innerHTML = "<td></td><td></td>"; tr.cells[0].textContent = name; tr.cells[1].textContent = text; tr.cells[1].className = cls ?? ""; document.getElementById("t").append(tr); return tr; };
const a = await navigator.gpu?.requestAdapter();
const adapter = a ? { vendor: a.info?.vendor, architecture: a.info?.architecture, description: a.info?.description, f16: a.features.has("shader-f16"), maxBuffer: a.limits.maxBufferSize, secure: isSecureContext } : { none: true, secure: isSecureContext, gpu: "gpu" in navigator };
document.getElementById("gpu").textContent = "GPU: " + JSON.stringify(adapter);
await post("/start", { adapter, userAgent: navigator.userAgent, total: engines.length });
for (const e of engines) {
  const tr = row(e.label, "running…");
  const r = await new Promise((done) => {
    const t0 = performance.now();
    const w = new Worker("/" + e.worker + "-worker.js", { type: "module" });
    const out = { ok: false, notes: [] };
    let samples = 0, sayAt = 0;
    const finish = (extra) => { clearTimeout(timer); w.terminate(); done({ ...out, ...extra }); };
    const timer = setTimeout(() => finish({ error: "timed out after 15 min" + (out.loadMs ? " while speaking" : " while loading") }), 15 * 60000);
    w.onerror = (ev) => finish({ error: "worker: " + ev.message });
    w.onmessage = ({ data: m }) => {
      if (m.type === "ready") {
        Object.assign(out, { loadMs: Math.round(performance.now() - t0), device: m.device, dtype: m.dtype });
        if (m.device !== "webgpu") out.fellBack = true;
        sayAt = performance.now();
        w.postMessage({ type: "say", text: TEXT, gen: 1, id: 1, voice: m.voices?.[0], speed: 1 });
      } else if (m.type === "progress" && m.status === "note") out.notes.push(m.message);
      else if (m.type === "error") finish({ error: m.message });
      else if (m.type === "audio") {
        samples += m.audio.length;
        out.firstAudioMs ??= Math.round(performance.now() - sayAt);
        let peak = 0; for (let i = 0; i < m.audio.length; i += 7) peak = Math.max(peak, Math.abs(m.audio[i]));
        out.peak = Math.max(out.peak ?? 0, +peak.toFixed(3));
        out.audioS = +(samples / m.rate).toFixed(2);
        out.speakMs = Math.round(performance.now() - sayAt);
        if (!e.streams) finish({ ok: out.audioS > 0.5 && out.peak > 0.01 });
      } else if (m.type === "audio-done") finish({ ok: out.audioS > 0.5 && out.peak > 0.01 });
    };
    w.postMessage({ type: "load", device: "webgpu" });
  });
  tr.cells[1].textContent = r.ok ? (r.device + "/" + r.dtype + " · load " + r.loadMs + " ms · first audio " + r.firstAudioMs + " ms · " + r.audioS + " s of speech" + (r.fellBack ? " · FELL BACK TO CPU" : "")) : ("FAIL: " + (r.error ?? "no sound"));
  tr.cells[1].className = r.ok && !r.fellBack ? "ok" : "bad";
  await post("/result", { id: e.id, label: e.label, ...r });
}
await post("/done", {});
row("All done", "You can close this window.", "ok");
</script>`;

const types = { ".js": "text/javascript", ".mjs": "text/javascript", ".wasm": "application/wasm", ".json": "application/json" };
const server = createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    const send = (code, body, type = "application/json") => {
        res.writeHead(code, { "content-type": type, "access-control-allow-origin": "*" });
        res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
    };
    if (url.pathname === "/status") {
        const results = Object.values(state.results);
        return send(200, {
            started: state.started, done: state.done, adapter: state.adapter, tested: results.length, total: state.total,
            passed: results.filter((r) => r.ok && !r.fellBack).length,
            results: results.map((r) => `${r.ok && !r.fellBack ? "OK  " : "FAIL"} ${r.label}: ${r.ok ? `${r.device}/${r.dtype}, load ${r.loadMs} ms, first audio ${r.firstAudioMs} ms${r.fellBack ? ", FELL BACK TO CPU" : ""}` : r.error ?? "no sound"}`),
        });
    }
    if (url.pathname === "/" || url.pathname === "/index.html") {
        if (url.searchParams.get("t") !== token) return send(403, "Use the address with ?t=… that the kit printed.", "text/plain");
        return send(200, page, "text/html");
    }
    if (req.method === "POST") {
        if (url.searchParams.get("t") !== token) return send(403, {});
        let body = "";
        req.on("data", (c) => (body += c));
        req.on("end", () => {
            const data = JSON.parse(body || "{}");
            if (url.pathname === "/start") Object.assign(state, { started: new Date().toISOString(), done: false, adapter: data.adapter, userAgent: data.userAgent, total: data.total ?? state.total, results: {} });
            if (url.pathname === "/result") {
                state.results[data.id] = { ...data, at: new Date().toISOString() };
                console.log(`${data.ok && !data.fellBack ? "OK  " : "FAIL"} ${data.id}: ${JSON.stringify(data)}`);
            }
            if (url.pathname === "/done") state.done = true;
            save();
            send(200, {});
        });
        return;
    }
    const file = join(dist, url.pathname);
    if (!file.startsWith(dist) || !existsSync(file)) { console.log(`404 ${url.pathname}`); return send(404, "", "text/plain"); }
    send(200, readFileSync(file), types[extname(file)] ?? "application/octet-stream");
});
server.listen(port, host, () => {
    console.log(`Kit: http://${host}:${port}/?t=${token}`);
    console.log(`Engines on WebGPU: ${engines.length}`);
});
