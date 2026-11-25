var __defProp = Object.defineProperty;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __esm = (fn, res) => function __init() {
  return fn && (res = (0, fn[__getOwnPropNames(fn)[0]])(fn = 0)), res;
};
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};

// node_modules/phonon-tts/fetch.js
async function openCache() {
  if (typeof caches === "undefined") return null;
  try {
    return await caches.open(CACHE_NAME);
  } catch {
    return null;
  }
}
async function fetchBytes(url, { cache = true, write = true, onProgress } = {}) {
  const store = cache ? await openCache() : null;
  if (store) {
    const hit = await store.match(url).catch(() => void 0);
    if (hit) {
      const bytes2 = new Uint8Array(await hit.arrayBuffer());
      onProgress?.({ loaded: bytes2.length, total: bytes2.length, cached: true });
      return bytes2;
    }
  }
  const response = await fetch(url);
  if (!response.ok) throw new Error(`failed to fetch ${url}: HTTP ${response.status}`);
  const stored = store && write ? store.put(url, response.clone()).catch((e) => {
    console.warn(`[phonon-tts] could not cache ${url}: ${e}`);
  }) : null;
  const length = Number(response.headers.get("content-length"));
  const total = Number.isFinite(length) && length > 0 ? length : null;
  const bytes = await readBody(
    response,
    total,
    (loaded) => onProgress?.({ loaded, total, cached: false })
  );
  await stored;
  return bytes;
}
async function readBody(response, total, onChunk) {
  if (!response.body) return new Uint8Array(await response.arrayBuffer());
  const reader = response.body.getReader();
  let buffer = new Uint8Array(total ?? 1 << 20);
  let loaded = 0;
  for (; ; ) {
    const { done, value } = await reader.read();
    if (done) break;
    if (loaded + value.length > buffer.length) {
      const grown = new Uint8Array(Math.max(buffer.length * 2, loaded + value.length));
      grown.set(buffer.subarray(0, loaded));
      buffer = grown;
    }
    buffer.set(value, loaded);
    loaded += value.length;
    onChunk(loaded);
  }
  return loaded === buffer.length ? buffer : buffer.slice(0, loaded);
}
async function storeBytes(url, bytes) {
  const store = await openCache();
  if (!store) return false;
  try {
    await store.put(url, new Response(bytes, { headers: { "content-length": String(bytes.byteLength) } }));
    return true;
  } catch (e) {
    console.warn(`[phonon-tts] could not cache ${url}: ${e}`);
    return false;
  }
}
var CACHE_NAME;
var init_fetch = __esm({
  "node_modules/phonon-tts/fetch.js"() {
    CACHE_NAME = "phonon-tts-v1";
  }
});

// node_modules/phonon-tts/device.js
function chooseDevice({ requested, quant, hasWebGpu, fallbackAdapter = false }) {
  if (requested === void 0) return { device: "cpu", reason: "default" };
  if (requested === "cpu") return { device: "cpu", reason: "requested" };
  if (requested === "webgpu") return { device: "webgpu", reason: "requested" };
  if (quant !== "q8") return { device: "cpu", reason: "WebGPU needs q8 weights" };
  if (!hasWebGpu) return { device: "cpu", reason: "this browser offers no WebGPU adapter" };
  if (fallbackAdapter) return { device: "cpu", reason: "the browser's WebGPU adapter is a software fallback" };
  return { device: "webgpu", reason: "'auto', and the browser has a WebGPU adapter" };
}
function settleDevice({ requested, choice, unsupported }) {
  if (choice.device !== "webgpu" || unsupported === null) return choice;
  if (requested === "webgpu") return { error: unsupported };
  return { device: "cpu", reason: unsupported, warning: `${unsupported}; generating on the CPU instead` };
}
function isGguf(bytes) {
  return bytes.length >= 4 && bytes[0] === 71 && bytes[1] === 71 && bytes[2] === 85 && bytes[3] === 70;
}
var init_device = __esm({
  "node_modules/phonon-tts/device.js"() {
  }
});

// node_modules/phonon-tts/threads.js
function chooseThreads({ requested = "auto", isolated, hardwareConcurrency }) {
  if (requested === 1) return { threads: 1, reason: "requested" };
  if (!isolated) return { threads: 1, reason: "the page is not cross-origin isolated" };
  if (!(hardwareConcurrency > 1)) return { threads: 1, reason: "the browser reports one core or none" };
  if (requested !== "auto") return { threads: Math.min(requested, hardwareConcurrency), reason: "requested" };
  return { threads: Math.min(DEFAULT_THREADS, hardwareConcurrency), reason: "default" };
}
var DEFAULT_THREADS;
var init_threads = __esm({
  "node_modules/phonon-tts/threads.js"() {
    DEFAULT_THREADS = 3;
  }
});

// node_modules/phonon-tts/simd.js
function hasRelaxedSimd() {
  try {
    return WebAssembly.validate(RELAXED_SIMD_PROBE);
  } catch {
    return false;
  }
}
var RELAXED_SIMD_PROBE;
var init_simd = __esm({
  "node_modules/phonon-tts/simd.js"() {
    RELAXED_SIMD_PROBE = new Uint8Array([
      0,
      97,
      115,
      109,
      1,
      0,
      0,
      0,
      1,
      5,
      1,
      96,
      0,
      1,
      123,
      3,
      2,
      1,
      0,
      10,
      61,
      1,
      59,
      0,
      253,
      12,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      253,
      12,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      253,
      12,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      253,
      133,
      2,
      11
    ]);
  }
});

// node_modules/phonon-tts/gpu/gguf.js
function parseGguf(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let p = 0;
  const u32 = () => {
    const v = dv.getUint32(p, true);
    p += 4;
    return v;
  };
  const u64 = () => {
    const v = Number(dv.getBigUint64(p, true));
    p += 8;
    return v;
  };
  const str = () => {
    const n = u64();
    const s = new TextDecoder().decode(buf.subarray(p, p + n));
    p += n;
    return s;
  };
  if (buf.length < 8 || u32() !== 1179993927) throw new Error("the weights are not a GGUF file");
  const version = u32();
  if (version < 2) throw new Error(`GGUF version ${version} is not supported`);
  const nTensors = u64();
  const nKv = u64();
  const scalar = { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8 };
  const value = (t) => {
    if (t === 8) return str();
    if (t === 9) {
      const it = u32();
      const n = u64();
      for (let i = 0; i < n; i++) value(it);
      return void 0;
    }
    if (!(t in scalar)) throw new Error(`GGUF metadata type ${t} is not supported`);
    const v = t === 4 ? dv.getUint32(p, true) : void 0;
    p += scalar[t];
    return v;
  };
  const kv = {};
  for (let i = 0; i < nKv; i++) {
    const k = str();
    kv[k] = value(u32());
  }
  const tensors = /* @__PURE__ */ new Map();
  for (let i = 0; i < nTensors; i++) {
    const name = str();
    const nd = u32();
    const dims = [];
    for (let d = 0; d < nd; d++) dims.push(u64());
    const type = u32();
    const off = u64();
    tensors.set(name, { dims, type, off, n: dims.reduce((a, b) => a * b, 1) });
  }
  const align = Number(kv["general.alignment"] ?? 32);
  return { tensors, dataStart: Math.ceil(p / align) * align, buf };
}
function tensorBytes(g, name) {
  const t = g.tensors.get(name);
  if (!t) throw new Error(`the checkpoint has no tensor ${name}`);
  const bytes = t.type === GGML.Q8_0 ? t.n / 32 * 34 : TYPE_SIZE[t.type] * t.n;
  if (!bytes) throw new Error(`tensor ${name} has unsupported type ${t.type}`);
  const at = g.dataStart + t.off;
  return g.buf.subarray(at, at + bytes);
}
function safetensorsOf(g, prefixes, exclude = []) {
  const picked = [...g.tensors.keys()].filter((n) => prefixes.some((p) => n.startsWith(p)) && !exclude.some((p) => n.startsWith(p)));
  const dtype2 = { [GGML.F32]: "F32", [GGML.F16]: "F16", [GGML.BF16]: "BF16" };
  const header2 = {};
  const parts = [];
  let at = 0;
  for (const name of picked) {
    const t = g.tensors.get(name);
    if (!dtype2[t.type]) throw new Error(`tensor ${name} has type ${t.type}, expected f32, f16 or bf16`);
    const bytes = tensorBytes(g, name);
    header2[name] = { dtype: dtype2[t.type], shape: [...t.dims].reverse(), data_offsets: [at, at + bytes.length] };
    parts.push(bytes);
    at += bytes.length;
  }
  let json = new TextEncoder().encode(JSON.stringify(header2));
  const pad = (8 - json.length % 8) % 8;
  if (pad) json = new TextEncoder().encode(JSON.stringify(header2) + " ".repeat(pad));
  const out = new Uint8Array(8 + json.length + at);
  new DataView(out.buffer).setBigUint64(0, BigInt(json.length), true);
  out.set(json, 8);
  let o = 8 + json.length;
  for (const b of parts) {
    out.set(b, o);
    o += b.length;
  }
  return out;
}
var GGML, TYPE_SIZE;
var init_gguf = __esm({
  "node_modules/phonon-tts/gpu/gguf.js"() {
    GGML = { F32: 0, F16: 1, Q8_0: 8, BF16: 30 };
    TYPE_SIZE = { [GGML.F32]: 4, [GGML.F16]: 2, [GGML.BF16]: 2 };
  }
});

// node_modules/phonon-tts/gpu/weights.js
function toHalf(v) {
  f32buf[0] = v;
  const x = u32buf[0];
  const sign = x >>> 16 & 32768;
  const e = x >>> 23 & 255;
  let man = x & 8388607;
  if (e === 255) return sign | 31744 | (man ? 512 : 0);
  const exp = e - 127 + 15;
  if (exp >= 31) return sign | 31744;
  if (exp <= 0) {
    if (exp < -10) return sign;
    man = (man | 8388608) >>> 1 - exp;
    return sign | man + 4095 + (man >>> 13 & 1) >>> 13;
  }
  return sign | (exp << 10) + (man + 4095 + (man >>> 13 & 1) >>> 13);
}
function fromHalf(h) {
  const s = h & 32768 ? -1 : 1;
  const e = h >> 10 & 31;
  const m = h & 1023;
  if (e === 0) return s * m * 2 ** -24;
  if (e === 31) return m ? NaN : s * Infinity;
  return s * (1 + m / 1024) * 2 ** (e - 15);
}
function tensorF32(g, name) {
  const t = g.tensors.get(name);
  if (!t) throw new Error(`the checkpoint has no tensor ${name}`);
  const b = tensorBytes(g, name);
  const n = t.n;
  const aligned = b.byteOffset % 4 === 0;
  if (t.type === GGML.F32) return aligned ? new Float32Array(b.buffer, b.byteOffset, n).slice() : new Float32Array(b.slice().buffer);
  if (t.type === GGML.BF16) {
    const h = aligned ? new Uint16Array(b.buffer, b.byteOffset, n) : new Uint16Array(b.slice().buffer);
    const out = new Uint32Array(n);
    for (let i = 0; i < n; i++) out[i] = h[i] << 16;
    return new Float32Array(out.buffer);
  }
  if (t.type === GGML.F16) {
    const h = aligned ? new Uint16Array(b.buffer, b.byteOffset, n) : new Uint16Array(b.slice().buffer);
    return Float32Array.from(h, fromHalf);
  }
  if (t.type === GGML.Q8_0) {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const out = new Float32Array(n);
    for (let blk = 0; blk < n / 32; blk++) {
      const d = fromHalf(dv.getUint16(blk * 34, true));
      for (let i = 0; i < 32; i++) out[blk * 32 + i] = d * dv.getInt8(blk * 34 + 2 + i);
    }
    return out;
  }
  throw new Error(`tensor ${name} has unsupported type ${t.type}`);
}
function timeEmbedding(g, timeNorm) {
  const embed = (i, t) => {
    const p = `flow_lm.flow_net.time_embed.${i}`;
    const freqs = tensorF32(g, `${p}.freqs`);
    const w1 = tensorF32(g, `${p}.mlp.0.weight`), b1 = tensorF32(g, `${p}.mlp.0.bias`);
    const w2 = tensorF32(g, `${p}.mlp.2.weight`), b2 = tensorF32(g, `${p}.mlp.2.bias`);
    const alpha = tensorF32(g, `${p}.mlp.3.alpha`);
    const half = freqs.length;
    const e = new Float32Array(half * 2);
    for (let j = 0; j < half; j++) {
      e[j] = Math.cos(t * freqs[j]);
      e[half + j] = Math.sin(t * freqs[j]);
    }
    const D4 = b1.length;
    const h = new Float32Array(D4);
    for (let n = 0; n < D4; n++) {
      let a2 = b1[n];
      for (let k = 0; k < e.length; k++) a2 += w1[n * e.length + k] * e[k];
      h[n] = a2 / (1 + Math.exp(-a2));
    }
    const o = new Float32Array(D4);
    for (let n = 0; n < D4; n++) {
      let a2 = b2[n];
      for (let k = 0; k < D4; k++) a2 += w2[n * D4 + k] * h[k];
      o[n] = a2;
    }
    let norm;
    if (timeNorm === "rms") norm = Math.sqrt(o.reduce((a2, v) => a2 + v * v, 0) / D4 + 1e-5);
    else {
      const mean = o.reduce((a2, v) => a2 + v, 0) / D4;
      norm = Math.sqrt(o.reduce((a2, v) => a2 + (v - mean) ** 2, 0) / (D4 - 1) + 1e-5);
    }
    return o.map((v, n) => v / norm * alpha[n]);
  };
  const a = embed(0, 0), b = embed(1, 1);
  return a.map((v, n) => (v + b[n]) / 2);
}
function buildWeights(g, cfg) {
  const fl = cfg.flow_lm;
  const b = new Blob2();
  const T = (n) => tensorF32(g, n);
  const layers = [];
  for (let l = 0; l < fl.num_layers; l++) {
    const p = `flow_lm.transformer.layers.${l}`;
    layers.push({
      qkv: b.q8(tensorBytes(g, `${p}.self_attn.in_proj.weight`)),
      out: b.q8(tensorBytes(g, `${p}.self_attn.out_proj.weight`)),
      fc1: b.q8(tensorBytes(g, `${p}.linear1.weight`)),
      fc2: b.q8(tensorBytes(g, `${p}.linear2.weight`)),
      n1w: b.f32(T(`${p}.norm1.weight`)),
      n1b: b.f32(T(`${p}.norm1.bias`)),
      n2w: b.f32(T(`${p}.norm2.weight`)),
      n2b: b.f32(T(`${p}.norm2.bias`))
    });
  }
  const fn = "flow_lm.flow_net";
  const temb = timeEmbedding(g, fl.time_rms_norm ?? "rms_var");
  const flow = {
    cond: { ...b.f16(T(`${fn}.cond_embed.weight`)), bo: b.f32(T(`${fn}.cond_embed.bias`).map((v, i) => v + temb[i])) },
    inproj: { ...b.f16(T(`${fn}.input_proj.weight`)), bo: b.f32(T(`${fn}.input_proj.bias`)) },
    blocks: []
  };
  const adaW = [], adaB = [];
  for (let i = 0; i < fl.flow_depth; i++) {
    const p = `${fn}.res_blocks.${i}`;
    adaW.push(T(`${p}.adaLN_modulation.1.weight`));
    adaB.push(T(`${p}.adaLN_modulation.1.bias`));
    flow.blocks.push({
      lw: b.f32(T(`${p}.in_ln.weight`)),
      lb: b.f32(T(`${p}.in_ln.bias`)),
      fc1: { ...b.f16(T(`${p}.mlp.0.weight`)), bo: b.f32(T(`${p}.mlp.0.bias`)) },
      fc2: { ...b.f16(T(`${p}.mlp.2.weight`)), bo: b.f32(T(`${p}.mlp.2.bias`)) }
    });
  }
  adaW.push(T(`${fn}.final_layer.adaLN_modulation.1.weight`));
  adaB.push(T(`${fn}.final_layer.adaLN_modulation.1.bias`));
  flow.ada = { ...b.f16(cat(...adaW)), bo: b.f32(cat(...adaB)), rows: adaB.reduce((n, a) => n + a.length, 0) };
  flow.final = { ...b.f16(T(`${fn}.final_layer.linear.weight`)), bo: b.f32(T(`${fn}.final_layer.linear.bias`)) };
  const top = {
    outNormW: b.f32(T("flow_lm.out_norm.weight")),
    outNormB: b.f32(T("flow_lm.out_norm.bias")),
    eosW: b.f32(T("flow_lm.out_eos.weight")),
    eosB: b.f32(T("flow_lm.out_eos.bias")),
    inLinear: b.f16(T("flow_lm.input_linear.weight")),
    // The conditioner sum, which the Rust side computes: the engine writes it here at load.
    cond: b.f32(new Float32Array(fl.d_model))
  };
  const codec = buildCodec(g, b, cfg);
  const host = {
    bos: T("flow_lm.bos_emb"),
    inLinear: T("flow_lm.input_linear.weight"),
    // The text table, row = token id: a prompt's text rows are looked up on the host.
    embed: T("flow_lm.condition_provider.conditioners.transcript_in_segment.embed.weight")
  };
  return { layers, flow, top, codec, host, blob: b };
}
function buildCodec(g, b, cfg) {
  const m = cfg.mimi;
  const T = (n) => tensorF32(g, n);
  const dims = (n) => {
    const t = g.tensors.get(n);
    if (!t) throw new Error(`the checkpoint has no tensor ${n}`);
    return t.dims;
  };
  const conv = (p) => {
    const [k, cin, cout] = dims(`${p}.weight`);
    const w = T(`${p}.weight`);
    const r = new Float32Array(w.length);
    for (let o = 0; o < cout; o++) for (let i = 0; i < cin; i++) for (let kk = 0; kk < k; kk++) r[(o * k + kk) * cin + i] = w[(o * cin + i) * k + kk];
    return { ...b.f16(r), bo: b.f32(T(`${p}.bias`)) };
  };
  const convT = (p, s) => {
    const [k, cout, cin] = dims(`${p}.weight`);
    if (k !== 2 * s) throw new Error(`${p}: kernel ${k} is not twice the stride ${s}`);
    const w = T(`${p}.weight`);
    const r = new Float32Array(s * cout * 2 * cin);
    for (let j = 0; j < s; j++) for (let o = 0; o < cout; o++) for (let c = 0; c < cin; c++) {
      const at = (j * cout + o) * 2 * cin;
      r[at + c] = w[(c * cout + o) * k + j + s];
      r[at + cin + c] = w[(c * cout + o) * k + j];
    }
    return { ...b.f16(r), wph: cout * 2 * cin / 8, bo: b.f32(T(`${p}.bias`)) };
  };
  const layers = [];
  for (let l = 0; l < m.transformer_num_layers; l++) {
    const p = `mimi.decoder_transformer.transformer.layers.${l}`;
    layers.push({
      qkv: b.f16(T(`${p}.self_attn.in_proj.weight`)),
      out: b.f16(T(`${p}.self_attn.out_proj.weight`)),
      fc1: b.f16(T(`${p}.linear1.weight`)),
      fc2: b.f16(T(`${p}.linear2.weight`)),
      n1w: b.f32(T(`${p}.norm1.weight`)),
      n1b: b.f32(T(`${p}.norm1.bias`)),
      n2w: b.f32(T(`${p}.norm2.weight`)),
      n2b: b.f32(T(`${p}.norm2.bias`)),
      ls1: b.f32(T(`${p}.layer_scale_1.scale`)),
      ls2: b.f32(T(`${p}.layer_scale_2.scale`))
    });
  }
  const d = "mimi.decoder.model";
  return {
    quant: b.f16(T("mimi.quantizer.output_proj.weight")),
    up: b.f32(T("mimi.upsample.convtr.convtr.weight")),
    embStd: b.f32(T("flow_lm.emb_std")),
    embMean: b.f32(T("flow_lm.emb_mean")),
    layers,
    seanet: {
      init: conv(`${d}.0.conv`),
      up: [convT(`${d}.2.convtr`, 6), convT(`${d}.5.convtr`, 5), convT(`${d}.8.convtr`, 4)],
      res: [3, 6, 9].map((i) => [conv(`${d}.${i}.block.1.conv`), conv(`${d}.${i}.block.3.conv`)]),
      final: conv(`${d}.11.conv`)
    }
  };
}
var f32buf, u32buf, Blob2, cat;
var init_weights = __esm({
  "node_modules/phonon-tts/gpu/weights.js"() {
    init_gguf();
    f32buf = new Float32Array(1);
    u32buf = new Uint32Array(f32buf.buffer);
    Blob2 = class {
      constructor() {
        this.parts = [];
        this.words = 0;
      }
      push(u32) {
        if (this.words % 4) {
          this.parts.push(new Uint32Array(4 - this.words % 4));
          this.words += 4 - this.words % 4;
        }
        const at = this.words;
        this.parts.push(u32);
        this.words += u32.length;
        return at;
      }
      finish() {
        const out = new Uint32Array(Math.ceil(this.words / 4) * 4);
        let o = 0;
        for (const p of this.parts) {
          out.set(p, o);
          o += p.length;
        }
        this.parts = [];
        return out;
      }
      f32(v) {
        return this.push(new Uint32Array(new Float32Array(v).buffer));
      }
      f16(m) {
        const w = new Uint32Array(Math.ceil(m.length / 2));
        for (let i = 0; i < m.length; i += 2) w[i >> 1] = (toHalf(m[i]) | (i + 1 < m.length ? toHalf(m[i + 1]) : 0) << 16) >>> 0;
        return { wo: this.push(w) / 4 };
      }
      /** A q8_0 tensor's 34-byte blocks split into int8 words and f16 scale pairs. */
      q8(bytes) {
        const nb = bytes.length / 34;
        const ints = new Uint8Array(nb * 32);
        const scales = new Uint32Array(Math.ceil(nb / 2));
        for (let b = 0; b < nb; b++) {
          scales[b >> 1] |= (bytes[b * 34] | bytes[b * 34 + 1] << 8) << (b & 1) * 16;
          ints.set(bytes.subarray(b * 34 + 2, b * 34 + 34), b * 32);
        }
        const wo = this.push(new Uint32Array(ints.buffer));
        return { wo: wo / 4, so: this.push(scales) };
      }
    };
    cat = (...as) => {
      const o = new Float32Array(as.reduce((n, a) => n + a.length, 0));
      let p = 0;
      for (const a of as) {
        o.set(a, p);
        p += a.length;
      }
      return o;
    };
  }
});

// node_modules/phonon-tts/gpu/kernels.js
function header(sg, binds) {
  const out = sg ? ["enable subgroups;"] : [];
  out.push(PARAMS, STATE, '// "No key yet": finite, so that subtracting it never meets an infinity.', "const SENT = -3.0e38;");
  binds.forEach(([kind, name, type], i) => {
    if (name) out.push(`@group(0) @binding(${i}) var<storage, ${kind === "ro" ? "read" : "read_write"}> ${name}: array<${type}>;`);
  });
  out.push(`@group(0) @binding(${binds.length}) var<uniform> p: Params;`);
  return out.join("\n");
}
function rope(theta) {
  const th = Number(theta);
  if (!(th > 1)) throw new Error(`RoPE base ${theta} is not a number above 1`);
  const om = Array.from({ length: 32 }, (_, t) => lit(th ** (-t / 32)));
  return `
var<private> OMEGA: array<f32, 32> = array<f32, 32>(${om.join(", ")});
fn rot(x: vec2<f32>, a: f32) -> vec2<f32> {
  let k = round(a * 0.15915494309189535);
  let r = fma(-k, -1.7484556e-7, fma(-k, 6.2831854820251465, a));
  let c = cos(r);
  let s = sin(r);
  return vec2<f32>(x.x * c - x.y * s, x.x * s + x.y * c);
}`;
}
function groupSum(sg, wg) {
  if (sg) return "fn gsum(v: f32, lid: u32) -> f32 { return subgroupAdd(v); }";
  return `
var<workgroup> gred: array<f32, ${wg}>;
fn gsum(v: f32, lid: u32) -> f32 {
  gred[lid] = v;
  workgroupBarrier();
  let b = lid & ~31u;
  var s = 0.0;
  for (var i = 0u; i < 32u; i++) { s += gred[b + i]; }
  workgroupBarrier();
  return s;
}`;
}
function workgroupReduce(sg, wg, op, name) {
  const f = op === "Add" ? (a, b) => `${a} + ${b}` : (a, b) => `max(${a}, ${b})`;
  const groups = wg / 32;
  if (sg) {
    return `
var<workgroup> ${name}m: array<f32, ${groups}>;
fn ${name}(v: f32, lid: u32) -> f32 {
  let s = subgroup${op}(v);
  if ((lid & 31u) == 0u) { ${name}m[lid >> 5u] = s; }
  workgroupBarrier();
  var r = ${name}m[0];
  for (var i = 1u; i < ${groups}u; i++) { r = ${f("r", `${name}m[i]`)}; }
  return r;
}`;
  }
  return `
var<workgroup> ${name}m: array<f32, ${wg}>;
fn ${name}(v: f32, lid: u32) -> f32 {
  ${name}m[lid] = v;
  workgroupBarrier();
  for (var s = ${wg / 2}u; s > 0u; s >>= 1u) {
    if (lid < s) { ${name}m[lid] = ${f(`${name}m[lid]`, `${name}m[lid + s]`)}; }
    workgroupBarrier();
  }
  return ${name}m[0];
}`;
}
function gemvShape(N) {
  if (N >= 4096 && N % 8 === 0) return { rw: 2, groups: 4 };
  if (N >= 1024 && N % 16 === 0) return { rw: 4, groups: 4 };
  if (N >= 256 && N % 4 === 0) return { rw: 1, groups: 4 };
  return { rw: 1, groups: 1 };
}
function gemvGroups(N) {
  const { rw, groups } = gemvShape(N);
  return Math.ceil(N / (rw * groups));
}
function gemv({ sg, K, N, wmode, pro = "none", affine = false, modulate = false, store = false, eps = "1e-5", bias = false, actv = "none", res = "none" }) {
  const q8 = wmode === "q8";
  if (!q8 && wmode !== "f16") throw new Error(`gemv: unknown weight format ${wmode}`);
  const kw = q8 ? 16 : 8;
  if (!(K > 0) || K % (32 * kw) !== 0) throw new Error(`gemv: a row of ${K} ${wmode} weights is not a multiple of 32 words of 16 bytes`);
  if (pro !== "none" && K !== 512) throw new Error(`gemv: the '${pro}' prologue is for K = 512, not ${K}`);
  if (!["none", "ln", "combine"].includes(pro)) throw new Error(`gemv: unknown prologue ${pro}`);
  const { rw: RW, groups } = gemvShape(N);
  const WG = 32 * groups;
  const WPR = K / kw;
  const WL = WPR / 32;
  const QW = kw / 4;
  const md = modulate || res === "gate";
  const head = header(sg, [
    ["ro", pro === "combine" ? null : "xin", "vec4<f32>"],
    ["ro", "W", "vec4<u32>"],
    ["rw", "y", "f32"],
    ["ro", md ? "md" : null, "vec4<f32>"],
    ["ro", pro === "combine" ? "part" : null, "vec4<f32>"],
    ["rw", store ? "aux" : null, "vec4<f32>"],
    ["ro", "st", "u32"]
  ]);
  const rows = Array.from({ length: RW }, (_, r) => r);
  const b = [STOPPED, "let lane = lid & 31u;", `let row = (wg.x * ${groups}u + (lid >> 5u)) * ${RW}u;`];
  for (const r of rows) b.push(`let n${r} = min(row + ${r}u, ${N - 1}u);`);
  for (const r of rows) for (let i = 0; i < WL; i++) b.push(`let w${r}_${i} = W[p.wo + n${r} * ${WPR}u + lane + ${32 * i}u];`);
  if (q8) for (const r of rows) for (let i = 0; i < WL; i++) b.push(`let s${r}_${i} = bh(2u * p.so + n${r} * ${K / 32}u + ((lane + ${32 * i}u) >> 1u));`);
  for (const r of rows) {
    if (bias) b.push(`let bv${r} = bf(p.bo + n${r});`);
    if (res !== "none") b.push(`let yv${r} = y[p.yo + n${r}];`);
    if (res === "gate") b.push(`let gv${r} = md[(p.ga + n${r}) >> 2u][(p.ga + n${r}) & 3u];`);
  }
  const X = [];
  for (let i = 0; i < WL; i++) for (let h = 0; h < QW; h++) X.push({ v: `x${i}_${h}`, q: `q${i}_${h}` });
  for (const { q } of X) {
    const [i, h] = q.slice(1).split("_").map(Number);
    b.push(`let ${q} = (lane + ${32 * i}u) * ${QW}u + ${h}u;`);
  }
  if (pro === "none") {
    for (const { v, q } of X) b.push(`let ${v} = xin[(p.xo >> 2u) + ${q}];`);
  } else if (pro === "ln") {
    for (const { v, q } of X) b.push(`let r${v} = xin[(p.xo >> 2u) + ${q}];`);
    b.push(`let mean = gsum(${X.map(({ v }) => `dot(r${v}, vec4<f32>(1.0))`).join(" + ")}, lid) / 512.0;`);
    for (const { v } of X) b.push(`let d${v} = r${v} - mean;`);
    b.push(`let inv = inverseSqrt(gsum(${X.map(({ v }) => `dot(d${v}, d${v})`).join(" + ")}, lid) / 512.0 + ${eps});`);
    for (const { v, q } of X) {
      let e = `d${v} * inv`;
      if (affine) e = `${e} * bf4(p.lg + 4u * ${q}) + bf4(p.lb + 4u * ${q})`;
      if (modulate) e = `(${e}) * (1.0 + md[(p.sc >> 2u) + ${q}]) + md[(p.sh >> 2u) + ${q}]`;
      b.push(`let ${v} = ${e};`);
    }
    if (store) b.push(`if (wg.x == 0u && lid < 32u) {
    ${X.map(({ v, q }) => `aux[${q}] = ${v};`).join("\n    ")}
  }`);
  } else {
    b.push(`for (var e = lid; e < 128u; e += ${WG}u) {
    let h = e >> 4u;
    var mx = SENT;
    for (var s = 0u; s < ${SPLITS}u; s++) { mx = max(mx, part[(h * ${SPLITS}u + s) * ${PART_STRIDE / 4}u + 16u].x); }
    var num = vec4<f32>(0.0);
    var den = 0.0;
    for (var s = 0u; s < ${SPLITS}u; s++) {
      let at = (h * ${SPLITS}u + s) * ${PART_STRIDE / 4}u;
      let ml = part[at + 16u];
      let f = exp(ml.x - mx);
      num += f * part[at + (e & 15u)];
      den += f * ml.y;
    }
    xs[e] = num / den;
  }
  workgroupBarrier();`);
    for (const { v, q } of X) b.push(`let ${v} = xs[${q}];`);
  }
  for (const r of rows) {
    const terms = [];
    for (let i = 0; i < WL; i++) {
      if (q8) terms.push(`s${r}_${i} * (${XYZW.map((c, h) => `dot(i8q(w${r}_${i}.${c}), x${i}_${h})`).join(" + ")})`);
      else terms.push(`dot(hlo(w${r}_${i}), x${i}_0) + dot(hhi(w${r}_${i}), x${i}_1)`);
    }
    b.push(`let tot${r} = gsum(${terms.join("\n    + ")}, lid);`);
  }
  if (!["none", "gelu", "silu"].includes(actv)) throw new Error(`gemv: unknown activation ${actv}`);
  if (!["none", "add", "gate"].includes(res)) throw new Error(`gemv: unknown residual ${res}`);
  const epi = (r) => {
    const e = [`var v = tot${r};`];
    if (bias) e.push(`v += bv${r};`);
    if (actv !== "none") e.push(`v = ${actv}(v);`);
    if (res === "add") e.push(`v = yv${r} + v;`);
    else if (res === "gate") e.push(`v = yv${r} + gv${r} * v;`);
    e.push(`y[p.yo + n${r}] = v;`);
    return `if (lane == ${r}u && row + ${r}u < ${N}u) {
    ${e.join("\n    ")}
  }`;
  };
  b.push(...rows.map(epi));
  return `${head}
${BLOB}
${UNPACK}
${actv === "gelu" ? GELU : ""}${actv === "silu" ? SILU : ""}
${groupSum(sg, WG)}
${pro === "combine" ? "var<workgroup> xs: array<vec4<f32>, 128>;" : ""}
@compute @workgroup_size(${WG})
fn main(${MAIN}) {
  ${b.join("\n  ")}
}
`;
}
function attentionByKey({ row, q }) {
  const s = [];
  for (let w = 0; w < 8; w++) s.push(`let k${w} = K[${row("jk")} + ${w}u];`);
  s.push(`let sc = ${Array.from({ length: 8 }, (_, w) => `dot(hlo(k${w}), ${q(2 * w)}) + dot(hhi(k${w}), ${q(2 * w + 1)})`).join("\n      + ")};`);
  const v = [];
  const acc = [];
  for (let t = 0; t < 8; t++) {
    v.push(`let jv${t} = min(jb + g + ${32 * t}u, j1 - 1u);`, `let v${t} = V[${row(`jv${t}`)} + c];`);
    acc.push(`let p${t} = ps[g + ${32 * t}u];`, `a0 = fma(vec4<f32>(p${t}), hlo(v${t}), a0);`, `a1 = fma(vec4<f32>(p${t}), hhi(v${t}), a1);`, `ls += p${t};`);
  }
  return `
  let g = lid >> 3u;
  let c = lid & 7u;
  var mx = SENT;
  var lt = 0.0;
  var o0 = vec4<f32>(0.0);
  var o1 = vec4<f32>(0.0);
  for (var jb = j0; jb < j1; jb += 256u) {
    ${v.join("\n    ")}
    let jk = min(jb + lid, j1 - 1u);
    ${s.join("\n    ")}
    let live = jb + lid < j1;
    let mn = max(mx, bmax(select(SENT, sc, live), lid));
    let al = exp(mx - mn);
    ps[lid] = select(0.0, exp(sc - mn), live);
    workgroupBarrier();
    var a0 = vec4<f32>(0.0);
    var a1 = vec4<f32>(0.0);
    var ls = 0.0;
    ${acc.join("\n    ")}
    o0 = o0 * al + a0;
    o1 = o1 * al + a1;
    lt = lt * al + ls;
    mx = mn;
  }
  red[2u * lid] = o0;
  red[2u * lid + 1u] = o1;
  if (c == 0u) { lsum[g] = lt; }
  workgroupBarrier();
  var o = 0.0;
  var den = 0.0;
  if (lid < 64u) {
    let at = 2u * (lid >> 3u) + ((lid >> 2u) & 1u);
    for (var gg = 0u; gg < 32u; gg++) {
      o += red[16u * gg + at][lid & 3u];
      den += lsum[gg];
    }
  }`;
}
function attentionBySlice({ sg, row, ql, qh }) {
  const T8 = [0, 1, 2, 3, 4, 5, 6, 7];
  const L = [];
  for (const t of T8) {
    L.push(`let jk${t} = jb + g + ${32 * t}u;`, `let r${t} = ${row(`min(jk${t}, j1 - 1u)`)};`);
    L.push(
      `let k${t} = K[r${t} + 2u * c];`,
      `let l${t} = K[r${t} + 2u * c + 1u];`,
      `let v${t} = V[r${t} + 2u * c];`,
      `let u${t} = V[r${t} + 2u * c + 1u];`,
      `let d${t} = dot(k${t}, ql) + dot(l${t}, qh);`
    );
  }
  if (sg) {
    for (const t of T8) L.push(`var s${t} = d${t} + subgroupShuffleXor(d${t}, 1u);`, `s${t} += subgroupShuffleXor(s${t}, 2u);`, `s${t} += subgroupShuffleXor(s${t}, 4u);`);
  } else {
    for (const t of T8) L.push(`wsc[8u * (g + ${32 * t}u) + c] = d${t};`);
    L.push("workgroupBarrier();");
    for (const t of T8) L.push(`var s${t} = ${T8.map((e) => `wsc[8u * (g + ${32 * t}u) + ${e}u]`).join(" + ")};`);
  }
  for (const t of T8) L.push(`s${t} = select(SENT, s${t}, jk${t} < j1);`);
  L.push("let mn = max(mx, bmax(max(max(max(s0, s1), max(s2, s3)), max(max(s4, s5), max(s6, s7))), lid));", "let al = exp(mx - mn);");
  L.push("var a0 = vec4<f32>(0.0);", "var a1 = vec4<f32>(0.0);", "var ls = 0.0;");
  for (const t of T8) {
    L.push(`let p${t} = exp(s${t} - mn);`, `a0 = fma(vec4<f32>(p${t}), v${t}, a0);`, `a1 = fma(vec4<f32>(p${t}), u${t}, a1);`);
    L.push(`ls += p${t};`);
  }
  return `
  let g = lid >> 3u;
  let c = lid & 7u;
  let ql = ${ql};
  let qh = ${qh};
  var mx = SENT;
  var lt = 0.0;
  var o0 = vec4<f32>(0.0);
  var o1 = vec4<f32>(0.0);
  for (var jb = j0; jb < j1; jb += 256u) {
    ${L.join("\n    ")}
    o0 = o0 * al + a0;
    o1 = o1 * al + a1;
    lt = lt * al + ls;
    mx = mn;
  }
  ${[0, 1, 2, 3].map((e) => `wsc[8u * lid + ${e}u] = o0.${XYZW[e]};
  wsc[8u * lid + ${e + 4}u] = o1.${XYZW[e]};`).join("\n  ")}
  if (c == 0u) { lsum[g] = lt; }
  workgroupBarrier();
  var o = 0.0;
  var den = 0.0;
  if (lid < 64u) {
    for (var gg = 0u; gg < 32u; gg++) {
      o += wsc[64u * gg + lid];
      den += lsum[gg];
    }
  }`;
}
function attention({ sg, theta = "10000.0" }) {
  const head = header(sg, [
    ["ro", "qkv", "vec4<f32>"],
    ["rw", "K", "vec4<u32>"],
    ["rw", "V", "vec4<u32>"],
    ["rw", "part", "f32"],
    ["ro", "st", "u32"]
  ]);
  return `${head}
${UNPACK}
${rope(theta)}
${workgroupReduce(sg, 256, "Max", "bmax")}
${ATTN_BY_KEY}
var<workgroup> qs: array<vec4<f32>, 16>;
fn rot4(x: vec4<f32>, pos: f32, t: u32) -> vec4<f32> {
  return vec4<f32>(rot(x.xy, pos * OMEGA[t]), rot(x.zw, pos * OMEGA[t + 1u]));
}
fn pk(a: vec4<f32>, b: vec4<f32>) -> vec4<u32> {
  return vec4<u32>(pack2x16float(a.xy), pack2x16float(a.zw), pack2x16float(b.xy), pack2x16float(b.zw));
}
@compute @workgroup_size(256)
fn main(${MAIN}) {
  ${STOPPED}
  let h = wg.y;
  let P = st[ST_POS];
  let cs = (P + ${SPLITS}u) / ${SPLITS}u;
  let j0 = wg.x * cs;
  let j1 = min(P + 1u, j0 + cs);
  // Invocation t < 8 rotates channels 8t .. 8t + 7: the query (scaled by 1 / 8) into qs, and,
  // in the split holding P, the key into the cache, with the value.
  if (lid < 8u) {
    let pos = f32(P);
    let qa = qkv[16u * h + 2u * lid];
    let qb = qkv[16u * h + 2u * lid + 1u];
    qs[2u * lid] = rot4(qa, pos, 4u * lid) * 0.125;
    qs[2u * lid + 1u] = rot4(qb, pos, 4u * lid + 2u) * 0.125;
    if (j0 <= P && P < j1) {
      let at = (p.ko >> 2u) + 64u * P + 8u * h + lid;
      K[at] = pk(rot4(qkv[128u + 16u * h + 2u * lid], pos, 4u * lid), rot4(qkv[128u + 16u * h + 2u * lid + 1u], pos, 4u * lid + 2u));
      V[at] = pk(qkv[256u + 16u * h + 2u * lid], qkv[256u + 16u * h + 2u * lid + 1u]);
    }
  }
  workgroupBarrier();
  storageBarrier();
  ${attentionByKey({ row: (j) => `(p.ko >> 2u) + 64u * ${j} + 8u * h`, q: (i) => `qs[${i}]` })}
  let at = (h * ${SPLITS}u + wg.x) * ${PART_STRIDE}u;
  if (lid < 64u) { part[at + lid] = o; }
  if (lid == 0u) {
    part[at + 64u] = mx;
    part[at + 65u] = den;
  }
}
`;
}
function promptAttention({ sg }) {
  const head = header(sg, [
    ["ro", "pq", "vec4<f32>"],
    ["ro", "K", "vec4<u32>"],
    ["ro", "V", "vec4<u32>"],
    ["rw", "att", "f32"],
    ["ro", "st", "u32"]
  ]);
  return `${head}
${UNPACK}
${workgroupReduce(sg, 256, "Max", "bmax")}
${ATTN_BY_KEY}
@compute @workgroup_size(256)
fn main(${MAIN}) {
  let m = wg.x;
  if (m >= st[ST_ROWS]) { return; }
  let h = wg.y;
  let j0 = 0u;
  let j1 = st[ST_POS] + m + 1u;
  ${Array.from({ length: 16 }, (_, i) => `let q${i} = pq[128u * m + 16u * h + ${i}u];`).join("\n  ")}
  ${attentionByKey({ row: (j) => `(p.ko >> 2u) + 64u * ${j} + 8u * h`, q: (i) => `q${i}` })}
  if (lid < 64u) { att[512u * m + 64u * h + lid] = o / den; }
}
`;
}
function ringAttention({ sg }) {
  const head = header(sg, [
    ["ro", "q", "vec4<f32>"],
    ["ro", "K", "vec4<f32>"],
    ["ro", "V", "vec4<f32>"],
    ["rw", "att", "f32"],
    ["ro", "st", "u32"]
  ]);
  const slot = (j) => `(p.ko >> 2u) + 128u * (${j} & ${CODEC_RING - 1}u) + 16u * h`;
  return `${head}
${workgroupReduce(sg, 256, "Max", "bmax")}
${ATTN_BY_SLICE}
@compute @workgroup_size(256)
fn main(${MAIN}) {
  ${PAST_END}
  let m = wg.x;
  let h = wg.y;
  let P = 16u * st[ST_CPOS] + m;
  let j0 = max(P, 249u) - 249u;
  let j1 = P + 1u;
  ${attentionBySlice({ sg, row: slot, ql: "q[128u * m + 16u * h + 2u * (lid & 7u)]", qh: "q[128u * m + 16u * h + 2u * (lid & 7u) + 1u]" })}
  if (lid < 64u) { att[512u * m + 64u * h + lid] = o / den; }
}
`;
}
function inproj() {
  const head = header(false, [
    ["rw", "cur", "vec4<f32>"],
    ["ro", "W", "vec4<u32>"],
    ["rw", "hf", "f32"],
    ["ro", "st", "u32"]
  ]);
  return `${head}
${BLOB}
${UNPACK}
${NOISE}
var<workgroup> zs: array<vec4<f32>, 8>;
@compute @workgroup_size(256)
fn main(${MAIN}) {
  ${STOPPED}
  if (lid < 8u) {
    let sd = st[ST_SEED];
    let f = st[ST_FRAME];
    let z = vec4<f32>(gauss(sd, f, 4u * lid), gauss(sd, f, 4u * lid + 1u), gauss(sd, f, 4u * lid + 2u), gauss(sd, f, 4u * lid + 3u))
      * bitcast<f32>(st[ST_SCALE]);
    zs[lid] = z;
    if (wg.x == 0u) { cur[lid] = z; }
  }
  let n = 256u * wg.x + lid;
  let w0 = W[p.wo + 4u * n];
  let w1 = W[p.wo + 4u * n + 1u];
  let w2 = W[p.wo + 4u * n + 2u];
  let w3 = W[p.wo + 4u * n + 3u];
  let b = bf(p.bo + n);
  workgroupBarrier();
  hf[n] = b + dot(hlo(w0), zs[0]) + dot(hhi(w0), zs[1]) + dot(hlo(w1), zs[2]) + dot(hhi(w1), zs[3])
    + dot(hlo(w2), zs[4]) + dot(hhi(w2), zs[5]) + dot(hlo(w3), zs[6]) + dot(hhi(w3), zs[7]);
}
`;
}
function finish({ sg }) {
  const head = header(sg, [
    ["ro", "cur", "vec4<f32>"],
    ["ro", "tout", "vec2<f32>"],
    ["ro", "W", "vec4<u32>"],
    ["rw", "x", "f32"],
    ["rw", "lats", "vec4<f32>"],
    ["rw", "st", "u32"]
  ]);
  const row = (n) => `bf(p.sh + ${n}) + ${[0, 1, 2, 3].map((j) => `dot(hlo(W[p.wo + 4u * ${n} + ${j}u]), c${2 * j}) + dot(hhi(W[p.wo + 4u * ${n} + ${j}u]), c${2 * j + 1})`).join("\n    + ")}`;
  return `${head}
${BLOB}
${UNPACK}
${workgroupReduce(sg, 256, "Add", "wsum")}
var<workgroup> flag: u32;
@compute @workgroup_size(256)
fn main(${MAIN}) {
  // st is read-write here, so the stop flag reaches every invocation through workgroup memory.
  let f = st[ST_FRAME];
  if (lid == 0u) { flag = st[ST_STOP]; }
  if (workgroupUniformLoad(&flag) != 0u) { return; }
  ${Array.from({ length: 8 }, (_, i) => `let c${i} = cur[${i}u];`).join("\n  ")}
  if (lid < 8u) { lats[8u * f + lid] = cur[lid]; }
  let n0 = lid;
  let n1 = lid + 256u;
  x[n0] = ${row("n0")};
  x[n1] = ${row("n1")};
  let t = tout[lid];
  let logit = wsum(t.x * bf(p.lg + 2u * lid) + t.y * bf(p.lg + 2u * lid + 1u), lid) + bf(p.lb);
  if (lid == 0u) {
    let nf = f + 1u;
    var ne = st[ST_END];
    if (ne == 0u && logit > bitcast<f32>(p.a0)) {
      ne = nf + st[ST_AFTER];
      st[ST_END] = ne;
    }
    st[ST_FRAME] = nf;
    st[ST_POS] = st[ST_POS] + 1u;
    if ((ne != 0u && nf >= ne) || nf >= st[ST_LIMIT]) { st[ST_STOP] = 1u; }
  }
}
`;
}
function layerNorm({ sg, gate = false }) {
  const head = header(sg, [
    ["ro", "xin", "vec4<f32>"],
    ["ro", "W", "vec4<u32>"],
    ["rw", "dst", "vec4<f32>"],
    ["ro", "st", "u32"]
  ]);
  const I = [0, 1, 2, 3];
  return `${head}
${BLOB}
${groupSum(sg, 32)}
@compute @workgroup_size(32)
fn main(${MAIN}) {
  ${gate ? PAST_END : ""}
  let m = wg.x;
  let b = (p.ab >> 2u) + 128u * m;
  ${I.map((i) => `let x${i} = xin[b + lid + ${32 * i}u];`).join("\n  ")}
  let mean = gsum(${I.map((i) => `dot(x${i}, vec4<f32>(1.0))`).join(" + ")}, lid) / 512.0;
  ${I.map((i) => `let d${i} = x${i} - mean;`).join("\n  ")}
  let inv = inverseSqrt(gsum(${I.map((i) => `dot(d${i}, d${i})`).join(" + ")}, lid) / 512.0 + 1e-5);
  ${I.map((i) => `dst[128u * m + lid + ${32 * i}u] = d${i} * inv * bf4(p.lg + 4u * (lid + ${32 * i}u)) + bf4(p.lb + 4u * (lid + ${32 * i}u));`).join("\n  ")}
}
`;
}
function promptRope({ theta = "10000.0" } = {}) {
  const head = header(false, [
    ["ro", "qkv", "vec2<f32>"],
    ["rw", "pq", "vec2<f32>"],
    ["rw", "kc", "u32"],
    ["rw", "vc", "u32"],
    ["ro", "st", "u32"]
  ]);
  return `${head}
${rope(theta)}
@compute @workgroup_size(256)
fn main(${MAIN}) {
  let m = wg.x;
  if (m >= st[ST_ROWS]) { return; }
  let P = st[ST_POS] + m;
  let a = f32(P) * OMEGA[lid & 31u];
  let i = 768u * m + lid;
  pq[256u * m + lid] = rot(qkv[i], a) * 0.125;
  let at = p.ko + 256u * P + lid;
  kc[at] = pack2x16float(rot(qkv[i + 256u], a));
  vc[at] = pack2x16float(qkv[i + 512u]);
}
`;
}
function ringRope() {
  const head = header(false, [
    ["ro", "qkv", "vec2<f32>"],
    ["rw", "q", "vec2<f32>"],
    ["rw", "kr", "vec2<f32>"],
    ["rw", "vr", "vec2<f32>"],
    ["ro", "st", "u32"]
  ]);
  return `${head}
${rope("10000.0")}
@compute @workgroup_size(256)
fn main(${MAIN}) {
  ${PAST_END}
  let m = wg.x;
  if (m >= p.M) { return; }
  let P = 16u * st[ST_CPOS] + m;
  let a = f32(P) * OMEGA[lid & 31u];
  let i = 768u * m + lid;
  q[256u * m + lid] = rot(qkv[i], a) * 0.125;
  let at = (p.ko >> 1u) + 256u * (P & ${CODEC_RING - 1}u) + lid;
  kr[at] = rot(qkv[i + 256u], a);
  vr[at] = qkv[i + 512u];
}
`;
}
function promptAdvance() {
  return `${header(false, [["rw", "st", "u32"]])}
@compute @workgroup_size(1)
fn main() {
  st[ST_POS] = st[ST_POS] + st[ST_ROWS];
}
`;
}
function codecIn() {
  const head = header(false, [
    ["ro", "lats", "vec4<f32>"],
    ["ro", "W", "vec4<u32>"],
    ["rw", "tr", "f32"],
    ["ro", "st", "u32"]
  ]);
  return `${head}
${BLOB}
${UNPACK}
var<workgroup> lat: array<vec4<f32>, 16>;
@compute @workgroup_size(256)
fn main(${MAIN}) {
  ${PAST_END}
  let row = wg.x >> 1u;
  if (row >= p.M) { return; }
  let f = st[ST_CPOS] + (row >> 4u);
  let j = row & 15u;
  // lat[0..8): frame f, lat[8..16): frame f - 1 (zeros at the chunk's first frame).
  if (lid < 16u) {
    let i = lid & 7u;
    var v = vec4<f32>(0.0);
    if (lid < 8u) { v = lats[8u * f + i] * bf4(p.lg + 4u * i) + bf4(p.lb + 4u * i); }
    else if (f > 0u) { v = lats[8u * (f - 1u) + i] * bf4(p.lg + 4u * i) + bf4(p.lb + 4u * i); }
    lat[lid] = v;
  }
  let c = 256u * (wg.x & 1u) + lid;
  ${[0, 1, 2, 3].map((w) => `let w${w} = W[p.wo + 4u * c + ${w}u];`).join("\n  ")}
  let u0 = bf(p.bo + 32u * c + j);
  let u1 = bf(p.bo + 32u * c + j + 16u);
  workgroupBarrier();
  var pf = 0.0;
  var pp = 0.0;
  ${[0, 1, 2, 3].map((w) => `pf += dot(hlo(w${w}), lat[${2 * w}]) + dot(hhi(w${w}), lat[${2 * w + 1}]);
  pp += dot(hlo(w${w}), lat[${8 + 2 * w}]) + dot(hhi(w${w}), lat[${9 + 2 * w}]);`).join("\n  ")}
  tr[p.yb + 512u * row + c] = select(pf * u0, pf * u0 + pp * u1, f > 0u);
}
`;
}
function shift(stages, T) {
  if (stages.length > 8) throw new Error(`shift: ${stages.length} stages, more than 8 storage bindings`);
  const head = header(false, stages.map((_, i) => ["rw", `b${i}`, "f32"]));
  const moves = stages.map((s, i) => {
    const n = s.ctx * s.ch;
    return `if (e < ${n}u) { b${i}[e] = b${i}[${s.rate * T * s.ch}u + e]; }`;
  });
  return `${head}
@compute @workgroup_size(256)
fn main(${MAIN}) {
  let e = 256u * wg.x + lid;
  ${moves.join("\n  ")}
}
`;
}
function gemm({ K, N, wmode = "f16", phases = 1, eluA = false, bias = false, act = "none", res = "none", rowsFromState = false, gate = false }) {
  if (!(K > 0) || K % 32 !== 0) throw new Error(`gemm: K = ${K} is not a multiple of 32`);
  if (wmode !== "q8" && wmode !== "f16") throw new Error(`gemm: unknown weight format ${wmode}`);
  if (!["none", "gelu"].includes(act)) throw new Error(`gemm: unknown activation ${act}`);
  if (!["none", "add", "addy", "ls"].includes(res)) throw new Error(`gemm: unknown residual ${res}`);
  const key = JSON.stringify([K, N, wmode, phases, eluA, bias, act, res, rowsFromState, gate]);
  let code = gemmCache.get(key);
  if (code === void 0) {
    code = gemmSource({ K, N, q8: wmode === "q8", phases, eluA, bias, act, res, rowsFromState, gate });
    gemmCache.set(key, code);
  }
  return code;
}
function gemmSource(o) {
  const { K, N, q8, phases, eluA, bias, act, res, rowsFromState, gate } = o;
  const vecY = N % 4 === 0;
  const head = header(false, [
    ["ro", "A", "vec4<f32>"],
    ["ro", "W", "vec4<u32>"],
    ["rw", "Y", vecY ? "vec4<f32>" : "f32"],
    ["ro", res === "add" ? "rsd" : null, "f32"],
    ["ro", "st", "u32"]
  ]);
  const loads = `
const K = ${K}u;
const N = ${N}u;
fn ldA(m: u32, k: u32, M: u32) -> vec4<f32> {
  if (m >= M || k >= K) { return vec4<f32>(0.0); }
  return ${eluA ? "elu4(" : ""}A[(p.ab >> 2u) + m * (p.arow >> 2u) + (k >> 2u)]${eluA ? ")" : ""};
}
${q8 ? `fn ldW(n: u32, k: u32, ph: u32) -> vec4<u32> {
  if (n >= N || k >= K) { return vec4<u32>(0u); }
  return W[p.wo + n * ${K / 16}u + (k >> 4u)];
}
fn ldS(n: u32, k: u32) -> f32 {
  if (n >= N || k >= K) { return 0.0; }
  return bh(2u * p.so + n * ${K / 32}u + (k >> 5u));
}` : `fn ldW(n: u32, k: u32, ph: u32) -> vec4<u32> {
  if (n >= N || k >= K) { return vec4<u32>(0u); }
  return W[p.wo + ph * p.wph + n * ${K / 8}u + (k >> 3u)];
}`}
fn swz(q: u32) -> u32 { return q ^ ((q >> 3u) & 3u); }`;
  return `${head}
${BLOB}
${UNPACK}
${act === "gelu" ? GELU : ""}
${eluA ? ELU : ""}
${loads}
${gemmPut(o, vecY)}
var<workgroup> sm: array<vec4<f32>, 1024>;
${N <= 4 ? gemmThin(o) : `${gemmWide(o)}
${gemmNarrow(16, 4, o)}
${gemmNarrow(32, q8 ? 2 : 4, o)}`}
@compute @workgroup_size(256)
fn main(${MAIN}) {
  ${gate ? PAST_END : ""}
  let M = ${rowsFromState ? "st[ST_ROWS]" : "p.M"};
  let m0 = 64u * wg.y;
  if (m0 >= M) { return; }
  ${N <= 4 ? "thin(lid, m0, wg.z, M);" : `let mt = min(64u, M - m0);
  if (mt <= 16u) { nar16(lid, m0, 64u * wg.x, wg.z, mt); }
  else if (mt <= 32u) { nar32(lid, m0, 64u * wg.x, wg.z, mt); }
  else { wide(lid, m0, 64u * wg.x, wg.z, M); }`}
}
`;
}
function gemmPut({ N, bias, act, res, phases }, vecY) {
  const PH = phases;
  const one = (v, j) => {
    const n = `n + ${j}u`;
    const s2 = [`var ${v} = acc.${XYZW[j]};`];
    if (bias) s2.push(`${v} += bf(p.bo + ${n});`);
    if (act === "gelu") s2.push(`${v} = gelu(${v});`);
    return s2;
  };
  if (vecY) {
    const s2 = ["if (n >= N) { return; }", "let o = (p.yb + ro * N + n) >> 2u;"];
    for (let j = 0; j < 4; j++) s2.push(...one(`v${j}`, j));
    const v = "vec4<f32>(v0, v1, v2, v3)";
    if (res === "none") s2.push(`Y[o] = ${v};`);
    else if (res === "add") s2.push(`let r = p.rb + ro * N + n;`, `Y[o] = ${v} + vec4<f32>(rsd[r], rsd[r + 1u], rsd[r + 2u], rsd[r + 3u]);`);
    else if (res === "addy") s2.push(`Y[o] = Y[o] + ${v};`);
    else s2.push(`Y[o] = Y[o] + vec4<f32>(bf(p.lso + n), bf(p.lso + n + 1u), bf(p.lso + n + 2u), bf(p.lso + n + 3u)) * ${v};`);
    return `fn put(m: u32, ph: u32, n: u32, acc: vec4<f32>) {
  let ro = m * ${PH}u + ph;
  ${s2.join("\n  ")}
}`;
  }
  const s = [];
  for (let j = 0; j < 4; j++) {
    const t = [...one("v", j), `let o = p.yb + ro * N + n + ${j}u;`];
    if (res === "none") t.push("Y[o] = v;");
    else if (res === "add") t.push(`Y[o] = v + rsd[p.rb + ro * N + n + ${j}u];`);
    else if (res === "addy") t.push("Y[o] = Y[o] + v;");
    else t.push(`Y[o] = Y[o] + bf(p.lso + n + ${j}u) * v;`);
    s.push(`if (n + ${j}u < N) {
    ${t.join("\n    ")}
  }`);
  }
  return `fn put(m: u32, ph: u32, n: u32, acc: vec4<f32>) {
  let ro = m * ${PH}u + ph;
  ${s.join("\n  ")}
}`;
}
function gemmThin({ N, q8 }) {
  const kw = q8 ? 16 : 8;
  const cols = Array.from({ length: N }, (_, j) => j);
  const term = (j) => q8 ? `ldS(${j}u, ${kw}u * w) * (${XYZW.map((c, h) => `dot(i8q(x${j}.${c}), a${h})`).join(" + ")})` : `dot(hlo(x${j}), a0) + dot(hhi(x${j}), a1)`;
  return `fn thin(lid: u32, m0: u32, ph: u32, M: u32) {
  let m = m0 + (lid >> 2u);
  var acc = vec4<f32>(0.0);
  for (var w = lid & 3u; w < K / ${kw}u; w += 4u) {
    ${Array.from({ length: kw / 4 }, (_, h) => `let a${h} = ldA(m, ${kw}u * w + ${4 * h}u, M);`).join("\n    ")}
    ${cols.map((j) => `let x${j} = ldW(${j}u, ${kw}u * w, ph);`).join("\n    ")}
    acc += vec4<f32>(${[0, 1, 2, 3].map((j) => j < N ? term(j) : "0.0").join(",\n      ")});
  }
  sm[lid] = acc;
  workgroupBarrier();
  if (lid < 64u && m0 + lid < M) {
    put(m0 + lid, ph, 0u, sm[4u * lid] + sm[4u * lid + 1u] + sm[4u * lid + 2u] + sm[4u * lid + 3u]);
  }
}`;
}
function gemmWide({ q8 }) {
  const I = [0, 1, 2, 3];
  const Q = [0, 1, 2, 3, 4, 5, 6, 7];
  const loadW = q8 ? (k) => [`if (lid < 128u) {`, `  rw = ldW(n0 + wc, ${k} + 16u * wh, ph);`, `  rs = ldS(n0 + wc, ${k});`, "}"] : (k) => [`rw = ldW(n0 + wc, ${k} + 8u * wh, ph);`];
  const load2 = (k) => [`ra0 = ldA(m0 + ar, ${k} + 4u * aq, M);`, `ra1 = ldA(m0 + ar + 32u, ${k} + 4u * aq, M);`, ...loadW(k)];
  const stageW = q8 ? [`if (lid < 128u) {`, ...I.map((h) => `  sm[wt + ((4u * wh + ${h}u) ^ wsw)] = i8q(rw.${XYZW[h]}) * rs;`), "}"] : ["sm[wt + ((2u * wh) ^ wsw)] = hlo(rw);", "sm[wt + ((2u * wh + 1u) ^ wsw)] = hhi(rw);"];
  const quad = (q) => [
    `{`,
    `  let pw = ${q}u ^ sx;`,
    ...I.map((j) => `  let w${j} = sm[wb + ${8 * j}u + pw];`),
    ...I.map((k) => `  let t${k} = vec4<f32>(w0.${XYZW[k]}, w1.${XYZW[k]}, w2.${XYZW[k]}, w3.${XYZW[k]});`),
    ...I.flatMap((i) => [
      `  let a${i} = sm[ab + ${128 * i + q}u];`,
      `  c${i} = fma(vec4<f32>(a${i}.x), t0, fma(vec4<f32>(a${i}.y), t1, fma(vec4<f32>(a${i}.z), t2, fma(vec4<f32>(a${i}.w), t3, c${i}))));`
    ]),
    `}`
  ];
  return `fn wide(lid: u32, m0: u32, n0: u32, ph: u32, M: u32) {
  let tx = lid & 15u;
  let ty = lid >> 4u;
  let sx = tx & 7u;
  let wb = 512u + 32u * tx;
  let ab = 8u * ty;
  let ar = lid >> 3u;
  let aq = lid & 7u;
  let wc = ${q8 ? "(lid >> 1u) & 63u" : "lid >> 2u"};
  let wh = lid & ${q8 ? 1 : 3}u;
  let wt = 512u + 8u * wc;
  let wsw = (wc >> 2u) & 7u;
  ${I.map((i) => `var c${i} = vec4<f32>(0.0);`).join("\n  ")}
  var ra0 = vec4<f32>(0.0);
  var ra1 = vec4<f32>(0.0);
  var rw = vec4<u32>(0u);
  ${q8 ? "var rs = 0.0;" : ""}
  ${load2("0u").join("\n  ")}
  for (var k0 = 0u; k0 < K; k0 += 32u) {
    workgroupBarrier();
    sm[8u * ar + aq] = ra0;
    sm[8u * ar + 256u + aq] = ra1;
    ${stageW.join("\n    ")}
    workgroupBarrier();
    if (k0 + 32u < K) {
      ${load2("k0 + 32u").join("\n      ")}
    }
    ${Q.flatMap(quad).join("\n    ")}
  }
  ${I.map((i) => `if (ty + ${16 * i}u < M - m0) { put(m0 + ty + ${16 * i}u, ph, n0 + 4u * tx, c${i}); }`).join("\n  ")}
}`;
}
function gemmNarrow(R, CT, { q8 }) {
  const G = 4 * CT;
  const KS = 4096 / R;
  const QS = KS / 4;
  const kw = q8 ? 16 : 8;
  const U = KS / G / kw;
  if (!Number.isInteger(U) || U < 1) throw new Error(`gemm: no ${R}-row tiling with ${CT} columns per invocation`);
  const SL = 64 / R;
  const vt = `vec${CT}<f32>`;
  const rows = Array.from({ length: R }, (_, r) => r);
  const us = Array.from({ length: U }, (_, u) => u);
  const js = Array.from({ length: CT }, (_, j) => j);
  const I = [0, 1, 2, 3];
  const load2 = (k) => [
    ...I.map((i) => `ra${i} = ldA(m0 + ar${i}, ${k} + 4u * aq${i}, M);`),
    ...us.flatMap((u) => js.flatMap((j) => [
      `w${j}_${u} = ldW(nc${j}, ${k} + ${kw}u * (g + ${G * u}u), ph);`,
      ...q8 ? [`s${j}_${u} = ldS(nc${j}, ${k} + 16u * (g + ${G * u}u));`] : []
    ]))
  ];
  const quad = (u, h) => {
    const qx = q8 ? `4u * (g + ${G * u}u) + ${h}u` : `2u * (g + ${G * u}u) + ${h}u`;
    const wv = (j) => q8 ? `i8q(x${j}_${u}.${XYZW[h]}) * y${j}_${u}` : `${h ? "hhi" : "hlo"}(x${j}_${u})`;
    return [
      "{",
      `  let pq = swz(${qx});`,
      ...js.map((j) => `  let v${j} = ${wv(j)};`),
      ...I.map((k) => `  let t${k} = ${vt}(${js.map((j) => `v${j}.${XYZW[k]}`).join(", ")});`),
      ...rows.flatMap((r) => [
        `  let a${r} = sm[${r * QS}u + pq];`,
        `  c${r} = fma(${vt}(a${r}.x), t0, fma(${vt}(a${r}.y), t1, fma(${vt}(a${r}.z), t2, fma(${vt}(a${r}.w), t3, c${r}))));`
      ]),
      "}"
    ];
  };
  const quads = us.flatMap((u) => Array.from({ length: q8 ? 4 : 2 }, (_, h) => quad(u, h)).flat());
  const NV = R * CT / 4;
  const sums = Array.from({ length: NV }, (_, i) => CT === 4 ? [`c${i}`] : [`c${2 * i}`, `c${2 * i + 1}`]);
  const asVec = (i) => CT === 4 ? sums[i][0] : `vec4<f32>(${sums[i][0]}, ${sums[i][1]})`;
  const addVec = (i, v) => CT === 4 ? `${sums[i][0]} + ${v}` : `vec4<f32>(${sums[i][0]} + ${v}.xy, ${sums[i][1]} + ${v}.zw)`;
  const red = [];
  for (let top = G; top > 0; top -= SL) {
    const lo = top - SL;
    red.push("workgroupBarrier();");
    const body = [];
    for (let i = 0; i < NV; i++) {
      const at = `${16 * R}u * (g - ${lo}u) + ${NV}u * cg + ${i}u`;
      if (top === G) body.push(`sm[${at}] = ${asVec(i)};`);
      else body.push(`{ let v = sm[${at}]; sm[${at}] = ${addVec(i, "v")}; }`);
    }
    red.push(`if (g >= ${lo}u && g < ${top}u) {
    ${body.join("\n    ")}
  }`);
  }
  red.push("workgroupBarrier();");
  const outs = [];
  for (let i = 0; i < R / 16; i++) {
    const slot = (s) => CT === 4 ? `v += sm[${16 * R * s}u + ${R}u * cq + r];` : `{ let x = sm[${16 * R * s}u + ${R}u * cq + (r >> 1u)]; let y = sm[${16 * R * s}u + ${R}u * cq + ${R / 2}u + (r >> 1u)]; v += select(vec4<f32>(x.xy, y.xy), vec4<f32>(x.zw, y.zw), (r & 1u) == 1u); }`;
    outs.push(`{
    let r = (lid >> 4u) + ${16 * i}u;
    var v = vec4<f32>(0.0);
    ${Array.from({ length: SL }, (_, s) => slot(s)).join("\n    ")}
    if (r < mt) { put(m0 + r, ph, n0 + 4u * cq, v); }
  }`);
  }
  return `fn nar${R}(lid: u32, m0: u32, n0: u32, ph: u32, mt: u32) {
  let M = m0 + mt;
  let g = lid & ${G - 1}u;
  let cg = lid / ${G}u;
  let cq = lid & 15u;
  ${js.map((j) => `let nc${j} = n0 + ${CT}u * cg + ${j}u;`).join("\n  ")}
  ${I.map((i) => `let ar${i} = ${256 * i / QS}u + lid / ${QS}u;
  let aq${i} = lid % ${QS}u;
  let as${i} = ${QS}u * ar${i} + swz(aq${i});`).join("\n  ")}
  ${rows.map((r) => `var c${r} = ${vt}(0.0);`).join("\n  ")}
  ${I.map((i) => `var ra${i} = vec4<f32>(0.0);`).join("\n  ")}
  ${us.flatMap((u) => js.map((j) => `var w${j}_${u} = vec4<u32>(0u);${q8 ? ` var s${j}_${u} = 0.0;` : ""}`)).join("\n  ")}
  ${load2("0u").join("\n  ")}
  for (var k0 = 0u; k0 < K; k0 += ${KS}u) {
    workgroupBarrier();
    ${I.map((i) => `sm[as${i}] = ra${i};`).join("\n    ")}
    workgroupBarrier();
    ${us.flatMap((u) => js.map((j) => `let x${j}_${u} = w${j}_${u};${q8 ? ` let y${j}_${u} = s${j}_${u};` : ""}`)).join("\n    ")}
    if (k0 + ${KS}u < K) {
      ${load2(`k0 + ${KS}u`).join("\n      ")}
    }
    ${quads.join("\n    ")}
  }
  ${red.join("\n  ")}
  ${outs.join("\n  ")}
}`;
}
var ST, ST_WORDS, P_FIELDS, P_BYTES, SPLITS, PART_STRIDE, CODEC_RING, PARAMS, STATE, BLOB, UNPACK, GELU, SILU, ELU, lit, MAIN, STOPPED, PAST_END, XYZW, ATTN_BY_KEY, ATTN_BY_SLICE, NOISE, gemmCache;
var init_kernels = __esm({
  "node_modules/phonon-tts/gpu/kernels.js"() {
    ST = { pos: 0, frame: 1, end: 2, stop: 3, seed: 4, scale: 5, after: 6, limit: 7, cpos: 8, rows: 9 };
    ST_WORDS = 16;
    P_FIELDS = ["wo", "so", "bo", "lg", "lb", "sh", "sc", "ga", "xo", "yo", "ko", "a0", "M", "ab", "arow", "wph", "yb", "rb", "lso", "p0"];
    P_BYTES = P_FIELDS.length * 4;
    SPLITS = 8;
    PART_STRIDE = 68;
    CODEC_RING = 512;
    PARAMS = `struct Params {
  ${P_FIELDS.map((f) => `${f}: u32,`).join(" ")}
}`;
    STATE = Object.entries(ST).map(([k, v]) => `const ST_${k.toUpperCase()} = ${v}u;`).join("\n");
    BLOB = `
fn bw(i: u32) -> u32 { return W[i >> 2u][i & 3u]; }
fn bf(i: u32) -> f32 { return bitcast<f32>(W[i >> 2u][i & 3u]); }
fn bf4(i: u32) -> vec4<f32> { return bitcast<vec4<f32>>(W[i >> 2u]); }
fn bh(i: u32) -> f32 { return unpack2x16float(W[i >> 3u][(i >> 1u) & 3u])[i & 1u]; }`;
    UNPACK = `
fn hlo(w: vec4<u32>) -> vec4<f32> { return vec4<f32>(unpack2x16float(w.x), unpack2x16float(w.y)); }
fn hhi(w: vec4<u32>) -> vec4<f32> { return vec4<f32>(unpack2x16float(w.z), unpack2x16float(w.w)); }
fn i8q(w: u32) -> vec4<f32> {
  let i = bitcast<i32>(w);
  return vec4<f32>(vec4<i32>(i << 24u, i << 16u, i << 8u, i) >> vec4<u32>(24u));
}`;
    GELU = `
fn erfnr(z: f32) -> f32 {
  let a = abs(z);
  let t = 1.0 / (1.0 + 0.5 * a);
  let r = t * exp(-a * a - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806
    + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))));
  return select(r - 1.0, 1.0 - r, z >= 0.0);
}
fn gelu(v: f32) -> f32 { return 0.5 * v * (1.0 + erfnr(v * 0.70710678118654752)); }`;
    SILU = `
fn silu(v: f32) -> f32 { return v / (1.0 + exp(min(-v, 80.0))); }`;
    ELU = `
fn elu4(v: vec4<f32>) -> vec4<f32> { return select(exp(min(v, vec4<f32>(0.0))) - 1.0, v, v > vec4<f32>(0.0)); }`;
    lit = (v) => {
      const s = Math.fround(v).toPrecision(9);
      return /[.e]/.test(s) ? s : `${s}.0`;
    };
    MAIN = "@builtin(workgroup_id) wg: vec3<u32>, @builtin(local_invocation_index) lid: u32";
    STOPPED = "if (st[ST_STOP] != 0u) { return; }";
    PAST_END = "if (st[ST_END] != 0u && st[ST_CPOS] >= st[ST_END]) { return; }";
    XYZW = ["x", "y", "z", "w"];
    ATTN_BY_KEY = `
var<workgroup> ps: array<f32, 256>;
var<workgroup> red: array<vec4<f32>, 512>;
var<workgroup> lsum: array<f32, 32>;`;
    ATTN_BY_SLICE = `
var<workgroup> wsc: array<f32, 2048>;
var<workgroup> lsum: array<f32, 32>;`;
    NOISE = `
fn pcg(v: u32) -> u32 {
  let s = v * 747796405u + 2891336453u;
  let w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}
fn gauss(seed: u32, f: u32, i: u32) -> f32 {
  let a = pcg(seed ^ pcg(32u * f + i));
  let b = pcg(a ^ 0x9E3779B9u);
  let u1 = (f32(a >> 8u) + 0.5) / 16777216.0;
  let u2 = f32(b >> 8u) / 16777216.0;
  let t = 6.283185307179586 * u2;
  // cos(t) for t in [0, 2 pi), taken as -cos(t - pi) to stay in the range GPUs keep accurate.
  let r = fma(-1.0, -8.742278e-8, t - 3.1415927410125732);
  return sqrt(-2.0 * log(u1)) * -cos(r);
}`;
    gemmCache = /* @__PURE__ */ new Map();
  }
});

// node_modules/phonon-tts/gpu/dispatch.js
function encode(pass, list, n = 1, arg = 0) {
  let last = null;
  for (let s = 0; s < n; s++) {
    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      if (e.pipeline !== last) {
        pass.setPipeline(e.pipeline);
        last = e.pipeline;
      }
      pass.setBindGroup(0, e.bg);
      if (e.fn) {
        const [x, y = 1, z = 1] = e.fn(arg);
        pass.dispatchWorkgroups(x, y, z);
      } else pass.dispatchWorkgroups(e.x, e.y, e.z);
    }
  }
}
var SLOT, DispatchBuilder;
var init_dispatch = __esm({
  "node_modules/phonon-tts/gpu/dispatch.js"() {
    init_kernels();
    SLOT = 256;
    DispatchBuilder = class {
      constructor(device) {
        this.device = device;
        this.layouts = /* @__PURE__ */ new Map();
        this.kinds = /* @__PURE__ */ new Map();
        this.pipes = /* @__PURE__ */ new Map();
        this.lists = /* @__PURE__ */ new Map();
      }
      /**
       * A bind group layout: storage bindings of the given kinds ('ro' or 'rw'), then the uniform.
       * lm.js and codec.js share layouts by name, so asking for a name again with other kinds is
       * an error rather than a silent reuse of the first.
       */
      layout(name, kinds) {
        const known = this.kinds.get(name);
        if (known !== void 0 && known !== kinds.join()) {
          throw new Error(`bind group layout '${name}' asked for as [${kinds}] after [${known}]`);
        }
        this.kinds.set(name, kinds.join());
        if (!this.layouts.has(name)) {
          this.layouts.set(name, this.device.createBindGroupLayout({
            label: name,
            entries: [
              ...kinds.map((k, binding) => ({ binding, visibility: GPUShaderStage.COMPUTE, buffer: { type: k === "ro" ? "read-only-storage" : "storage" } })),
              { binding: kinds.length, visibility: GPUShaderStage.COMPUTE, buffer: { type: "uniform" } }
            ]
          }));
        }
        return name;
      }
      /** A pipeline for `code` with layout `layout`, compiled in the background; `key` dedupes. */
      pipe(key, layout, code) {
        if (!this.pipes.has(key)) {
          const { device } = this;
          this.pipes.set(key, {
            layout,
            promise: device.createComputePipelineAsync({
              label: key,
              layout: device.createPipelineLayout({ bindGroupLayouts: [this.layouts.get(layout)] }),
              compute: { module: device.createShaderModule({ code, label: key }), entryPoint: "main" }
            })
          });
        }
        return key;
      }
      /** Appends a dispatch to list `list`. `groups` is [x, y?, z?], or a function of the value
       *  `encode` is given (the rows of a prompt). `bind` holds the storage buffers in order. */
      add(list, key, groups, params, bind) {
        for (const f of Object.keys(params)) if (!P_FIELDS.includes(f)) throw new Error(`${key}: no uniform field ${f}`);
        if (!this.lists.has(list)) this.lists.set(list, []);
        this.lists.get(list).push({ key, groups, params, bind });
      }
      /** Waits for every pipeline and makes the bind groups. Returns { name: dispatches }. */
      async build() {
        const { device } = this;
        const pipes = /* @__PURE__ */ new Map();
        const done = await Promise.all([...this.pipes].map(async ([k, p]) => [k, { pipeline: await p.promise, layout: p.layout }]));
        for (const [k, v] of done) pipes.set(k, v);
        const all = [...this.lists.values()].flat();
        const ub = device.createBuffer({ label: "params", size: Math.max(SLOT, all.length * SLOT), usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
        const data = new Uint32Array(all.length * (SLOT / 4));
        all.forEach((e, i2) => P_FIELDS.forEach((f, j) => {
          data[i2 * (SLOT / 4) + j] = e.params[f] ?? 0;
        }));
        device.queue.writeBuffer(ub, 0, data);
        const out = {};
        let i = 0;
        for (const [name, entries] of this.lists) {
          out[name] = entries.map((e) => {
            const { pipeline, layout } = pipes.get(e.key);
            const bg = device.createBindGroup({
              label: e.key,
              layout: this.layouts.get(layout),
              entries: [
                ...e.bind.map((buffer, binding) => ({ binding, resource: { buffer } })),
                { binding: e.bind.length, resource: { buffer: ub, offset: i * SLOT, size: P_BYTES } }
              ]
            });
            i++;
            const fixed = typeof e.groups === "function" ? null : e.groups;
            return { pipeline, bg, fn: fixed ? null : e.groups, x: fixed?.[0], y: fixed?.[1] ?? 1, z: fixed?.[2] ?? 1 };
          });
        }
        return out;
      }
    };
  }
});

// node_modules/phonon-tts/gpu/lm.js
var S_MAX, F_MAX, ROWS_MAX, D, bits, GpuLM;
var init_lm = __esm({
  "node_modules/phonon-tts/gpu/lm.js"() {
    init_kernels();
    init_dispatch();
    S_MAX = 2048;
    F_MAX = 1024;
    ROWS_MAX = 512;
    D = 512;
    bits = (f) => new Uint32Array(new Float32Array([f]).buffer)[0];
    GpuLM = class {
      /**
       * @param {GPUDevice} device
       * @param {object} w from `buildWeights`
       * @param {GPUBuffer} W the weight blob on the device
       * @param {{ subgroups: boolean, eosThreshold: number, layers: number }} o
       */
      constructor(device, w, W, o) {
        this.device = device;
        this.w = w;
        this.W = W;
        this.o = o;
        this.layers = o.layers;
        const usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC;
        const f = (n, label) => device.createBuffer({ size: Math.max(16, n * 4), usage, label });
        this.st = f(ST_WORDS, "state");
        this.X = f(D, "x");
        this.QKV = f(3 * D, "qkv");
        this.FF = f(2048, "ff");
        this.PART = f(8 * SPLITS * PART_STRIDE, "part");
        this.TOUT = f(D, "tout");
        this.YA = f(D, "ya");
        this.ADA = f(w.flow.ada.rows, "ada");
        this.CUR = f(32, "cur");
        this.HF = f(D, "hf");
        this.TF = f(D, "tf");
        this.KC = f(this.layers * S_MAX * D / 2, "kc");
        this.VC = f(this.layers * S_MAX * D / 2, "vc");
        this.LATS = f(F_MAX * 32, "lats");
        this.ROWS = f(ROWS_MAX * D, "prompt-rows");
        this.PH = f(ROWS_MAX * D, "prompt-h");
        this.PQKV = f(ROWS_MAX * 3 * D, "prompt-qkv");
        this.PQ = f(ROWS_MAX * D, "prompt-q");
        this.PATT = f(ROWS_MAX * D, "prompt-att");
        this.PFF = f(ROWS_MAX * 2048, "prompt-ff");
        this.DR = f(4096, "dummy-ro");
        this.DW = f(4096, "dummy-rw");
      }
      /** Bytes of the f16 cache one layer holds. */
      static layerBytes() {
        return S_MAX * D * 2;
      }
      /** Registers the step and the prompt lists with `b`. */
      addLists(b) {
        const { w, W, st, X, QKV, FF, PART, TOUT, YA, ADA, CUR, HF, TF, KC, VC, DR, DW } = this;
        const sg = this.o.subgroups;
        const L = {
          gemv: b.layout("gemv", ["ro", "ro", "rw", "ro", "ro", "rw", "ro"]),
          attn: b.layout("attn", ["ro", "rw", "rw", "rw", "ro"]),
          inproj: b.layout("inproj", ["rw", "ro", "rw", "ro"]),
          finish: b.layout("finish", ["ro", "ro", "ro", "rw", "rw", "rw"]),
          ln: b.layout("ln", ["ro", "ro", "rw", "ro"]),
          gemm: b.layout("gemm", ["ro", "ro", "rw", "ro", "ro"]),
          rope: b.layout("rope", ["ro", "rw", "rw", "rw", "ro"]),
          pattn: b.layout("pattn", ["ro", "ro", "ro", "rw", "ro"]),
          padv: b.layout("padv", ["rw"])
        };
        const geo = (N) => [gemvGroups(N)];
        const layerWords = S_MAX * D / 2;
        const gv = (key, o) => b.pipe(`lm-${key}`, L.gemv, gemv({ sg, ...o }));
        const gQKV = gv("qkv", { K: 512, N: 1536, wmode: "q8", pro: "ln", affine: true });
        const gOUT = gv("out", { K: 512, N: 512, wmode: "q8", pro: "combine", res: "add" });
        const gFC1 = gv("fc1", { K: 512, N: 2048, wmode: "q8", pro: "ln", affine: true, actv: "gelu" });
        const gFC2 = gv("fc2", { K: 2048, N: 512, wmode: "q8", res: "add" });
        const gCOND = gv("cond", { K: 512, N: 512, wmode: "f16", pro: "ln", affine: true, store: true, bias: true, actv: "silu" });
        const gADA = gv("ada", { K: 512, N: w.flow.ada.rows, wmode: "f16", bias: true });
        const gB1 = gv("b1", { K: 512, N: 512, wmode: "f16", pro: "ln", affine: true, modulate: true, eps: "1e-6", bias: true, actv: "silu" });
        const gB2 = gv("b2", { K: 512, N: 512, wmode: "f16", bias: true, res: "gate" });
        const gFIN = gv("fin", { K: 512, N: 32, wmode: "f16", pro: "ln", modulate: true, eps: "1e-6", bias: true, res: "add" });
        const aATT = b.pipe("lm-attn", L.attn, attention({ sg }));
        const iIN = b.pipe("lm-in", L.inproj, inproj());
        const fFIN = b.pipe("lm-finish", L.finish, finish({ sg }));
        const bind = (x, y, { md = DR, part = DR, aux = DW } = {}) => [x, W, y, md, part, aux, st];
        w.layers.forEach((Ly, l) => {
          b.add("step", gQKV, geo(1536), { wo: Ly.qkv.wo, so: Ly.qkv.so, lg: Ly.n1w, lb: Ly.n1b }, bind(X, QKV));
          b.add("step", aATT, [SPLITS, 8], { ko: l * layerWords }, [QKV, KC, VC, PART, st]);
          b.add("step", gOUT, geo(512), { wo: Ly.out.wo, so: Ly.out.so }, bind(DR, X, { part: PART }));
          b.add("step", gFC1, geo(2048), { wo: Ly.fc1.wo, so: Ly.fc1.so, lg: Ly.n2w, lb: Ly.n2b }, bind(X, FF));
          b.add("step", gFC2, geo(512), { wo: Ly.fc2.wo, so: Ly.fc2.so }, bind(FF, X));
        });
        b.add("step", gCOND, geo(512), { wo: w.flow.cond.wo, bo: w.flow.cond.bo, lg: w.top.outNormW, lb: w.top.outNormB }, bind(X, YA, { aux: TOUT }));
        b.add("step", gADA, geo(w.flow.ada.rows), { wo: w.flow.ada.wo, bo: w.flow.ada.bo }, bind(YA, ADA));
        b.add("step", iIN, [2], { wo: w.flow.inproj.wo, bo: w.flow.inproj.bo }, [CUR, W, HF, st]);
        w.flow.blocks.forEach((B, i) => {
          b.add("step", gB1, geo(512), { wo: B.fc1.wo, bo: B.fc1.bo, lg: B.lw, lb: B.lb, sh: i * 1536, sc: i * 1536 + 512 }, bind(HF, TF, { md: ADA }));
          b.add("step", gB2, geo(512), { wo: B.fc2.wo, bo: B.fc2.bo, ga: i * 1536 + 1024 }, bind(TF, HF, { md: ADA }));
        });
        const fb = w.flow.blocks.length * 1536;
        b.add("step", gFIN, geo(32), { wo: w.flow.final.wo, bo: w.flow.final.bo, sh: fb, sc: fb + 512 }, bind(HF, CUR, { md: ADA }));
        b.add("step", fFIN, [1], { wo: w.top.inLinear.wo, lg: w.top.eosW, lb: w.top.eosB, sh: w.top.cond, a0: bits(this.o.eosThreshold) }, [CUR, TOUT, W, X, this.LATS, st]);
        const { ROWS, PH, PQKV, PQ, PATT, PFF } = this;
        const pLN = b.pipe("lm-pln", L.ln, layerNorm({ sg }));
        const mm = (key, o) => b.pipe(`lm-p${key}`, L.gemm, gemm({ wmode: "q8", rowsFromState: true, ...o }));
        const pQKV = mm("qkv", { K: 512, N: 1536 });
        const pOUT = mm("out", { K: 512, N: 512, res: "addy" });
        const pFC1 = mm("fc1", { K: 512, N: 2048, act: "gelu" });
        const pFC2 = mm("fc2", { K: 2048, N: 512, res: "addy" });
        const pROPE = b.pipe("lm-prope", L.rope, promptRope());
        const pATT = b.pipe("lm-pattn", L.pattn, promptAttention({ sg }));
        const pADV = b.pipe("lm-padv", L.padv, promptAdvance());
        const tiles = (N) => (M) => [Math.ceil(N / 64), Math.ceil(M / 64)];
        const rows = (M) => [M];
        w.layers.forEach((Ly, l) => {
          b.add("prompt", pLN, rows, { lg: Ly.n1w, lb: Ly.n1b }, [ROWS, W, PH, st]);
          b.add("prompt", pQKV, tiles(1536), { arow: 512, wo: Ly.qkv.wo, so: Ly.qkv.so }, [PH, W, PQKV, DR, st]);
          b.add("prompt", pROPE, rows, { ko: l * layerWords }, [PQKV, PQ, KC, VC, st]);
          b.add("prompt", pATT, (M) => [M, 8], { ko: l * layerWords }, [PQ, KC, VC, PATT, st]);
          b.add("prompt", pOUT, tiles(512), { arow: 512, wo: Ly.out.wo, so: Ly.out.so }, [PATT, W, ROWS, DR, st]);
          b.add("prompt", pLN, rows, { lg: Ly.n2w, lb: Ly.n2b }, [ROWS, W, PH, st]);
          b.add("prompt", pFC1, tiles(2048), { arow: 512, wo: Ly.fc1.wo, so: Ly.fc1.so }, [PH, W, PFF, DR, st]);
          b.add("prompt", pFC2, tiles(512), { arow: 2048, wo: Ly.fc2.wo, so: Ly.fc2.so }, [PFF, W, ROWS, DR, st]);
        });
        b.add("prompt", pADV, [1], {}, [st]);
      }
      setLists(lists) {
        this.stepList = lists.step;
        this.promptList = lists.prompt;
      }
      /** Records `n` decode steps. */
      encodeSteps(pass, n) {
        encode(pass, this.stepList, n);
      }
      /** Records the prompt: `rows` rows of `ROWS`, from position `st.pos`, which the host has
       *  written along with `st.rows = rows`. */
      encodePrompt(pass, rows) {
        encode(pass, this.promptList, 1, rows);
      }
      /** The state for a chunk (or a voice's prompt): everything the host sets. */
      stateWords({ pos, rows = 0, seed = 0, temperature = 0.3, after = 1, limit = F_MAX }) {
        const st = new Uint32Array(ST_WORDS);
        st[ST.pos] = pos;
        st[ST.rows] = rows;
        st[ST.seed] = seed >>> 0;
        st[ST.scale] = bits(Math.sqrt(temperature));
        st[ST.after] = after;
        st[ST.limit] = limit;
        return st;
      }
      /** `input_linear(row) + conditions`: the first step's input, from the BOS row. */
      inputRow(row, cond) {
        const m = this.w.host.inLinear;
        const out = new Float32Array(D);
        for (let n = 0; n < D; n++) {
          let a = cond[n];
          for (let k = 0; k < 32; k++) a += m[n * 32 + k] * row[k];
          out[n] = a;
        }
        return out;
      }
    };
  }
});

// node_modules/phonon-tts/gpu/codec.js
var CHUNKS, C_MAX, FRAME, D2, RING, GpuCodec;
var init_codec = __esm({
  "node_modules/phonon-tts/gpu/codec.js"() {
    init_kernels();
    init_dispatch();
    CHUNKS = [1, 2, 4, 8];
    C_MAX = 8;
    FRAME = 1920;
    D2 = 512;
    RING = CODEC_RING;
    GpuCodec = class {
      /** @param {import('./lm.js').GpuLM} lm the LM, whose device, weights, state and latents it shares */
      constructor(lm, cw, { subgroups }) {
        this.lm = lm;
        this.cw = cw;
        this.subgroups = subgroups;
        const { device } = lm;
        const usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC;
        const T = 16 * C_MAX;
        const stage = (name, ctx, rate, ch) => ({ name, ctx, rate, ch, buf: device.createBuffer({ size: (ctx + rate * T) * ch * 4, usage, label: name }) });
        this.tr = stage("tr", 6, 1, 512);
        this.s0 = stage("s0", 1, 1, 512);
        this.s1 = stage("s1", 2, 6, 256);
        this.s1r = stage("s1r", 1, 6, 256);
        this.s2 = stage("s2", 2, 30, 128);
        this.s2r = stage("s2r", 1, 30, 128);
        this.s3 = stage("s3", 2, 120, 64);
        this.s3r = stage("s3r", 2, 120, 64);
        this.ctxStages = [this.tr, this.s0, this.s1, this.s1r, this.s2, this.s2r, this.s3, this.s3r];
        this.s1h = stage("s1h", 0, 6, 128);
        this.s2h = stage("s2h", 0, 30, 64);
        this.s3h = stage("s3h", 0, 120, 32);
        const f = (n, label) => device.createBuffer({ size: n * 4, usage, label });
        this.H = f(T * D2, "codec-h");
        this.QKV = f(T * 3 * D2, "codec-qkv");
        this.Q = f(T * D2, "codec-q");
        this.ATT = f(T * D2, "codec-att");
        this.FF = f(T * 2048, "codec-ff");
        this.KR = f(cw.layers.length * RING * D2, "codec-kring");
        this.VR = f(cw.layers.length * RING * D2, "codec-vring");
        this.audio = f(C_MAX * FRAME, "audio");
      }
      /** Registers one list per chunk size with `b`. */
      addLists(b) {
        const { lm, cw } = this;
        const sg = this.subgroups;
        const L = {
          gemm: b.layout("gemm", ["ro", "ro", "rw", "ro", "ro"]),
          ln: b.layout("ln", ["ro", "ro", "rw", "ro"]),
          cin: b.layout("cin", ["ro", "ro", "rw", "ro"]),
          rope: b.layout("rope", ["ro", "rw", "rw", "rw", "ro"]),
          attn: b.layout("cattn", ["ro", "ro", "ro", "rw", "ro"]),
          shift: b.layout("shift", this.ctxStages.map(() => "rw"))
        };
        const { W, st } = lm;
        const dummy = lm.DR;
        const g = (o) => b.pipe(`codec-gemm-${JSON.stringify(o)}`, L.gemm, gemm({ gate: true, ...o }));
        const pLN = b.pipe("codec-ln", L.ln, layerNorm({ sg, gate: true }));
        const pIN = b.pipe("codec-in", L.cin, codecIn());
        const pROPE = b.pipe("codec-rope", L.rope, ringRope());
        const pATT = b.pipe("codec-attn", L.attn, ringAttention({ sg }));
        const tiles = (M, N) => [Math.ceil(N / 64), Math.ceil(M / 64)];
        for (const C of CHUNKS) {
          const T = 16 * C;
          const list = `codec${C}`;
          const trX = this.tr.ctx * D2;
          b.add(list, pIN, [Math.ceil(T * D2 / 256)], { M: T, wo: cw.quant.wo, lg: cw.embStd, lb: cw.embMean, bo: cw.up, yb: trX }, [lm.LATS, W, this.tr.buf, st]);
          cw.layers.forEach((Ly, l) => {
            const ko = l * RING * D2;
            b.add(list, pLN, [T], { ab: trX, lg: Ly.n1w, lb: Ly.n1b }, [this.tr.buf, W, this.H, st]);
            b.add(list, g({ K: 512, N: 1536 }), tiles(T, 1536), { M: T, arow: 512, wo: Ly.qkv.wo }, [this.H, W, this.QKV, dummy, st]);
            b.add(list, pROPE, [T], { M: T, ko }, [this.QKV, this.Q, this.KR, this.VR, st]);
            b.add(list, pATT, [T, 8], { ko }, [this.Q, this.KR, this.VR, this.ATT, st]);
            b.add(list, g({ K: 512, N: 512, res: "ls" }), tiles(T, 512), { M: T, arow: 512, wo: Ly.out.wo, yb: trX, lso: Ly.ls1 }, [this.ATT, W, this.tr.buf, dummy, st]);
            b.add(list, pLN, [T], { ab: trX, lg: Ly.n2w, lb: Ly.n2b }, [this.tr.buf, W, this.H, st]);
            b.add(list, g({ K: 512, N: 2048, act: "gelu" }), tiles(T, 2048), { M: T, arow: 512, wo: Ly.fc1.wo }, [this.H, W, this.FF, dummy, st]);
            b.add(list, g({ K: 2048, N: 512, res: "ls" }), tiles(T, 512), { M: T, arow: 2048, wo: Ly.fc2.wo, yb: trX, lso: Ly.ls2 }, [this.FF, W, this.tr.buf, dummy, st]);
          });
          const audio = { buf: this.audio, ctx: 0 };
          const conv = (src, dst, cv, { cin, cout, k, elu, res }) => {
            const M = (dst === audio ? src.rate : dst.rate) * T;
            b.add(
              list,
              g({ K: k * cin, N: cout, eluA: elu, bias: true, res: res ? "add" : "none" }),
              tiles(M, cout),
              { M, ab: (src.ctx - (k - 1)) * cin, arow: cin, wo: cv.wo, bo: cv.bo, yb: dst.ctx * cout, rb: res ? res.ctx * cout : 0 },
              [src.buf, W, dst.buf, res ? res.buf : dummy, st]
            );
          };
          const convT = (src, dst, cv, { cin, cout, s }) => {
            const M = src.rate * T;
            b.add(
              list,
              g({ K: 2 * cin, N: cout, phases: s, eluA: true, bias: true }),
              [...tiles(M, cout), s],
              { M, ab: (src.ctx - 1) * cin, arow: cin, wo: cv.wo, wph: cv.wph, bo: cv.bo, yb: dst.ctx * cout },
              [src.buf, W, dst.buf, dummy, st]
            );
          };
          const S = cw.seanet;
          conv(this.tr, this.s0, S.init, { cin: 512, cout: 512, k: 7, elu: false });
          convT(this.s0, this.s1, S.up[0], { cin: 512, cout: 256, s: 6 });
          conv(this.s1, this.s1h, S.res[0][0], { cin: 256, cout: 128, k: 3, elu: true });
          conv(this.s1h, this.s1r, S.res[0][1], { cin: 128, cout: 256, k: 1, elu: true, res: this.s1 });
          convT(this.s1r, this.s2, S.up[1], { cin: 256, cout: 128, s: 5 });
          conv(this.s2, this.s2h, S.res[1][0], { cin: 128, cout: 64, k: 3, elu: true });
          conv(this.s2h, this.s2r, S.res[1][1], { cin: 64, cout: 128, k: 1, elu: true, res: this.s2 });
          convT(this.s2r, this.s3, S.up[2], { cin: 128, cout: 64, s: 4 });
          conv(this.s3, this.s3h, S.res[2][0], { cin: 64, cout: 32, k: 3, elu: true });
          conv(this.s3h, this.s3r, S.res[2][1], { cin: 32, cout: 64, k: 1, elu: true, res: this.s3 });
          conv(this.s3r, audio, S.final, { cin: 64, cout: 1, k: 3, elu: true });
          const pSH = b.pipe(`codec-shift${C}`, L.shift, shift(this.ctxStages, T));
          b.add(list, pSH, [Math.ceil(Math.max(...this.ctxStages.map((s) => s.ctx * s.ch)) / 256)], {}, this.ctxStages.map((s) => s.buf));
        }
      }
      setLists(lists) {
        this.lists = Object.fromEntries(CHUNKS.map((C) => [C, lists[`codec${C}`]]));
      }
      /** Before a text's first chunk: no left context (zeros, as the CPU's constant padding). */
      reset(enc) {
        for (const s of this.ctxStages) enc.clearBuffer(s.buf, 0, s.ctx * s.ch * 4);
      }
      /** Records the decode of a C-frame chunk (its first frame is st.cpos, written by the host). */
      encode(pass, C) {
        encode(pass, this.lists[C]);
      }
      dispatchesPerChunk(C) {
        return this.lists[C].length;
      }
    };
  }
});

// node_modules/phonon-tts/gpu/support.js
function unsupportedConfig(config) {
  const fl = config?.flow_lm;
  const m = config?.mimi;
  if (!fl || !m) return "the config has no flow_lm or mimi section";
  const defaultGelu = config.model_id ? "erf" : "tanh";
  const checks = [
    [(fl.gelu ?? defaultGelu) !== "erf", `the flow LM's ${fl.gelu ?? defaultGelu} GELU (only the exact, erf, GELU is written)`],
    [(m.gelu ?? defaultGelu) !== "erf", `the Mimi decoder's ${m.gelu ?? defaultGelu} GELU (only the exact, erf, GELU is written)`],
    [(fl.flow_type ?? "lsd") !== "lsd", `the ${fl.flow_type} flow head (only LSD is written)`],
    [(config.lsd_decode_steps ?? 1) !== 1, `lsd_decode_steps ${config.lsd_decode_steps} (only one solver step is written)`],
    [fl.d_model !== 512, `a flow LM of width ${fl.d_model} (512 is written)`],
    [fl.num_heads !== 8, `${fl.num_heads} attention heads (8 are written)`],
    [fl.num_kv_heads !== void 0 && fl.num_kv_heads !== fl.num_heads, `grouped-query attention (num_kv_heads ${fl.num_kv_heads})`],
    [fl.attn_dim !== void 0 && fl.attn_dim !== fl.d_model, `attn_dim ${fl.attn_dim}`],
    [fl.z_dim !== void 0, `a z_proj (z_dim ${fl.z_dim})`],
    [fl.dim_feedforward !== 2048, `a feed-forward width of ${fl.dim_feedforward} (2048 is written)`],
    [fl.flow_dim !== 512, `a flow net of width ${fl.flow_dim} (512 is written)`],
    [fl.ldim !== 32, `${fl.ldim}-wide latents (32 are written)`],
    [fl.lut_dim !== fl.d_model, `a low-rank text table (lut_dim ${fl.lut_dim})`],
    [fl.max_period !== 1e4, `a RoPE period of ${fl.max_period} (10000 is written)`],
    [!(fl.num_layers >= 1), `${fl.num_layers} flow-LM layers`],
    [!(fl.flow_depth >= 1), `a flow net of depth ${fl.flow_depth}`],
    [(config.prefix_sinks?.length ?? 0) > 0, "prefix sinks"],
    [(config.audio_delay ?? 0) !== 0, `an audio delay of ${config.audio_delay} frames`],
    [(config.voices?.length ?? 0) > 0, "baked-in voices"],
    [m.decoder_dimension !== void 0 && m.decoder_dimension !== m.dimension, `a Mimi decoder of width ${m.decoder_dimension}`],
    [JSON.stringify(m.ratios) !== "[6,5,4]", `Mimi ratios ${JSON.stringify(m.ratios)} ([6, 5, 4] are written)`],
    [!(m.transformer_layer_scale > 0), "a Mimi transformer without layer scale"]
  ];
  for (const [bad, what] of checks) if (bad) return `the WebGPU engine does not run ${what}`;
  for (const [k, v] of Object.entries(MIMI)) {
    if (m[k] !== v) return `the WebGPU engine does not run this Mimi decoder (${k} ${m[k]}, ${v} is written)`;
  }
  return null;
}
function unsupportedWeights(g, config) {
  for (let l = 0; l < config.flow_lm.num_layers; l++) {
    for (const w of ["self_attn.in_proj", "self_attn.out_proj", "linear1", "linear2"]) {
      const name = `flow_lm.transformer.layers.${l}.${w}.weight`;
      const t = g.tensors.get(name);
      if (!t) return `the weights have no tensor ${name}`;
      if (t.type !== Q8_0) return `the WebGPU engine reads q8_0 weights, and ${name} has ggml type ${t.type}`;
    }
  }
  return null;
}
function chooseReductions(adapter) {
  if (!adapter.features.has("subgroups")) return { subgroups: false, reason: "the adapter has no subgroups" };
  const { subgroupMinSize: lo, subgroupMaxSize: hi } = adapter.info ?? {};
  if (lo !== 32 || hi !== 32) return { subgroups: false, reason: `the adapter's subgroups are ${lo ?? "?"} to ${hi ?? "?"} wide, not 32` };
  return { subgroups: true, reason: "32-wide subgroups" };
}
function seed32(seed) {
  const s = BigInt.asUintN(64, BigInt(seed));
  return Number(BigInt.asUintN(32, s ^ s >> 32n));
}
var MIMI, Q8_0;
var init_support = __esm({
  "node_modules/phonon-tts/gpu/support.js"() {
    MIMI = {
      sample_rate: 24e3,
      frame_rate: 12.5,
      dimension: 512,
      quantizer_dimension: 32,
      quantizer_output_dimension: 512,
      n_filters: 64,
      n_residual_layers: 1,
      kernel_size: 7,
      last_kernel_size: 3,
      residual_kernel_size: 3,
      dilation_base: 2,
      compress: 2,
      transformer_d_model: 512,
      transformer_num_heads: 8,
      transformer_num_layers: 2,
      transformer_context: 250,
      transformer_max_period: 1e4,
      transformer_dim_feedforward: 2048
    };
    Q8_0 = 8;
  }
});

// node_modules/phonon-tts/gpu/engine.js
function halves(f, n) {
  const out = new Uint16Array(n + (n & 1));
  for (let i = 0; i < n; i++) out[i] = toHalf(f[i]);
  return new Uint32Array(out.buffer);
}
var D3, IN_FLIGHT, STATE_BYTES, READBACK_BYTES, GpuEngine, ChunkRun;
var init_engine = __esm({
  "node_modules/phonon-tts/gpu/engine.js"() {
    init_gguf();
    init_weights();
    init_lm();
    init_codec();
    init_kernels();
    init_dispatch();
    init_support();
    D3 = 512;
    IN_FLIGHT = 3;
    STATE_BYTES = ST_WORDS * 4;
    READBACK_BYTES = STATE_BYTES + CHUNKS[CHUNKS.length - 1] * FRAME * 4;
    GpuEngine = class _GpuEngine {
      /**
       * @param {GPUDevice} device
       * @param {{ gguf: Uint8Array, config: object, conditions: Float32Array, subgroups: boolean }} o
       *   `conditions` is the Rust `Preparer`'s conditioner sum.
       */
      static async create(device, { gguf, config, conditions, subgroups }) {
        const why = unsupportedConfig(config);
        if (why) throw new Error(why);
        const g = parseGguf(gguf);
        const bad = unsupportedWeights(g, config);
        if (bad) throw new Error(bad);
        const w = buildWeights(g, config);
        const words = w.blob.finish();
        const limit = device.limits.maxStorageBufferBindingSize;
        if (words.byteLength > limit) {
          throw new Error(`the weights take ${words.byteLength} bytes on the GPU, more than the ${limit} one storage binding allows here`);
        }
        const W = device.createBuffer({ label: "weights", size: words.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
        device.queue.writeBuffer(W, 0, words);
        device.queue.writeBuffer(W, w.top.cond * 4, conditions);
        const lm = new GpuLM(device, w, W, { subgroups, eosThreshold: config.eos_threshold ?? 4, layers: config.flow_lm.num_layers });
        const codec = new GpuCodec(lm, w.codec, { subgroups });
        const b = new DispatchBuilder(device);
        lm.addLists(b);
        codec.addLists(b);
        const lists = await b.build();
        lm.setLists(lists);
        codec.setLists(lists);
        return new _GpuEngine(device, w, lm, codec, conditions);
      }
      constructor(device, w, lm, codec, conditions) {
        this.device = device;
        this.w = w;
        this.lm = lm;
        this.codec = codec;
        this.x0 = lm.inputRow(w.host.bos, conditions);
        this.voices = [];
        this.readbacks = Array.from({ length: IN_FLIGHT }, () => device.createBuffer({ label: "readback", size: READBACK_BYTES, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }));
      }
      /** Voices and chunks take the device's buffers in turn: one runs at a time, in call order. */
      #turn = Promise.resolve();
      #exclusive(fn) {
        const run = this.#turn.then(fn);
        this.#turn = run.catch(() => {
        });
        return run;
      }
      /** Dispatches in one LM step, one prompt and one codec chunk, for the stats. */
      get dispatches() {
        return { step: this.lm.stepList.length, prompt: this.lm.promptList.length, codecChunk: this.codec.dispatchesPerChunk(8) };
      }
      /**
       * Registers a voice from what `Preparer.voice` returns: prompt rows, run through the layers
       * once here, or a stored KV cache, uploaded as it is. Resolves to its index once the GPU has
       * run it, so a failure shows here rather than in the first generation.
       */
      addVoice(prompt) {
        return this.#exclusive(() => this.#addVoice(prompt));
      }
      async #addVoice(prompt) {
        const { lm, device } = this;
        const frames = prompt.frames;
        if (frames > ROWS_MAX) throw new Error(`the voice prompt has ${frames} frames, more than the ${ROWS_MAX} the WebGPU engine takes`);
        if (prompt.kind === "kv") {
          if (prompt.k.length !== lm.layers || prompt.v.length !== lm.layers) {
            throw new Error(`the voice's KV cache has ${prompt.k.length} key and ${prompt.v.length} value layers, the model ${lm.layers}`);
          }
          for (const t of [...prompt.k, ...prompt.v]) {
            if (t.length !== frames * D3) throw new Error(`the voice's KV cache has ${t.length} values in a layer, not ${frames} frames of ${D3}`);
          }
        }
        const bytesV = frames * D3 * 2;
        const kv = device.createBuffer({ label: "voice", size: Math.max(16, 2 * lm.layers * bytesV), usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
        if (prompt.kind === "kv") {
          for (let l = 0; l < lm.layers; l++) {
            device.queue.writeBuffer(kv, 2 * l * bytesV, halves(prompt.k[l], frames * D3));
            device.queue.writeBuffer(kv, (2 * l + 1) * bytesV, halves(prompt.v[l], frames * D3));
          }
        } else {
          device.queue.writeBuffer(lm.ROWS, 0, prompt.rows);
          device.queue.writeBuffer(lm.st, 0, lm.stateWords({ pos: 0, rows: frames }));
          const enc = device.createCommandEncoder();
          const pass = enc.beginComputePass();
          lm.encodePrompt(pass, frames);
          pass.end();
          const layer = GpuLM.layerBytes();
          for (let l = 0; l < lm.layers; l++) {
            enc.copyBufferToBuffer(lm.KC, l * layer, kv, 2 * l * bytesV, bytesV);
            enc.copyBufferToBuffer(lm.VC, l * layer, kv, (2 * l + 1) * bytesV, bytesV);
          }
          device.queue.submit([enc.finish()]);
        }
        await device.queue.onSubmittedWorkDone();
        this.voices.push({ kv, frames });
        return this.voices.length - 1;
      }
      /**
       * Speaks one chunk of `Preparer.plan`: `{ tokens, framesAfterEos, frameBudget }`. `onAudio`
       * gets each piece of PCM as it is read back. Resolves to `{ frames, cancelled }`, `frames`
       * being the frames delivered, once the chunk ends, at the end of speech or the frame budget,
       * or once `cancelled()` turns true.
       */
      speakChunk(chunk, { voice, seed, temperature, onAudio, cancelled: cancelled2 = () => false }) {
        return this.#exclusive(() => this.#speakChunk(chunk, { voice, seed, temperature, onAudio, cancelled: cancelled2 }));
      }
      async #speakChunk(chunk, { voice, seed, temperature, onAudio, cancelled: cancelled2 }) {
        const { device, lm } = this;
        const v = this.voices[voice];
        if (!v) throw new Error(`unknown voice index ${voice}`);
        const n = chunk.tokens.length;
        if (n > ROWS_MAX) throw new Error(`a chunk of ${n} tokens is more than the ${ROWS_MAX} the WebGPU engine prompts at once`);
        const maxFrames = Math.min(chunk.frameBudget, F_MAX, S_MAX - v.frames - n - 1);
        const table = this.w.host.embed;
        const rows = new Float32Array(Math.max(1, n) * D3);
        chunk.tokens.forEach((id, r) => rows.set(table.subarray(id * D3, id * D3 + D3), r * D3));
        device.queue.writeBuffer(lm.ROWS, 0, rows);
        device.queue.writeBuffer(lm.X, 0, this.x0);
        device.queue.writeBuffer(lm.st, 0, lm.stateWords({ pos: v.frames, rows: n, seed, temperature, after: chunk.framesAfterEos, limit: maxFrames }));
        return new ChunkRun(this, { voice: v, tokens: n, maxFrames, onAudio, cancelled: cancelled2 }).run();
      }
    };
    ChunkRun = class {
      /** Frames issued so far. Each submit records the LM steps of exactly the frames it decodes,
       *  so this is both the steps recorded and the first frame of the next decode. */
      issued = 0;
      /** Decodes issued: the next one's place in the 1, 2, 4, 8 progression. */
      decodes = 0;
      /** Frames to keep, once a readback has shown the end; null until then. */
      keep = null;
      /** Frames handed to `onAudio`. */
      delivered = 0;
      /** Submits on the queue, oldest first: `{ buffer, mapped, first, frames, bytes }`. */
      flight = [];
      constructor(engine, { voice, tokens, maxFrames, onAudio, cancelled: cancelled2 }) {
        this.engine = engine;
        this.voice = voice;
        this.tokens = tokens;
        this.maxFrames = maxFrames;
        this.onAudio = onAudio;
        this.cancelled = cancelled2;
        this.free = [...engine.readbacks];
      }
      /** Resolves to `{ frames, cancelled }` once every submit it issued has been read back. */
      async run() {
        let stopped = this.cancelled();
        try {
          for (; ; ) {
            const target = this.keep ?? this.maxFrames;
            while (!stopped && this.flight.length < IN_FLIGHT && this.issued < target) this.#issue();
            const oldest = this.flight[0];
            if (!oldest) break;
            await oldest.mapped;
            if (!stopped && this.cancelled()) stopped = true;
            const pcm = this.#take(oldest, !stopped);
            if (pcm) {
              this.delivered += pcm.length / FRAME;
              this.onAudio(pcm);
            }
          }
        } finally {
          for (const r of this.flight) if (r.buffer.mapState !== "unmapped") r.buffer.unmap();
        }
        return { frames: this.delivered, cancelled: stopped };
      }
      /** Records the next decode, the steps it needs and its readback, submits it, and maps it. */
      #issue() {
        const { device, lm, codec } = this.engine;
        const first = this.issued;
        const frames = this.#nextSize();
        const bytes = STATE_BYTES + frames * FRAME * 4;
        const buffer = this.free.pop();
        const enc = device.createCommandEncoder();
        if (this.decodes === 0) this.#start(enc);
        const pass = enc.beginComputePass();
        if (this.decodes === 0 && this.tokens > 0) lm.encodePrompt(pass, this.tokens);
        lm.encodeSteps(pass, frames);
        codec.encode(pass, frames);
        pass.end();
        enc.copyBufferToBuffer(lm.st, 0, buffer, 0, STATE_BYTES);
        enc.copyBufferToBuffer(codec.audio, 0, buffer, STATE_BYTES, frames * FRAME * 4);
        device.queue.writeBuffer(lm.st, ST.cpos * 4, new Uint32Array([first]));
        device.queue.submit([enc.finish()]);
        const mapped = buffer.mapAsync(GPUMapMode.READ, 0, bytes);
        mapped.catch(() => {
        });
        this.flight.push({ buffer, mapped, first, frames, bytes });
        this.issued += frames;
        this.decodes++;
      }
      /** The chunk's first GPU work: the voice's keys and values into the cache, layer by layer,
       *  and the codec's streaming context cleared. */
      #start(enc) {
        const { lm, codec } = this.engine;
        const { kv, frames } = this.voice;
        const bytes = frames * D3 * 2;
        const layer = GpuLM.layerBytes();
        if (bytes > 0) {
          for (let l = 0; l < lm.layers; l++) {
            enc.copyBufferToBuffer(kv, 2 * l * bytes, lm.KC, l * layer, bytes);
            enc.copyBufferToBuffer(kv, (2 * l + 1) * bytes, lm.VC, l * layer, bytes);
          }
        }
        codec.reset(enc);
      }
      /**
       * Frames in the next decode: 1, 2, 4, then 8, cut to what the frame limit leaves, so that no
       * more steps are recorded than it allows. Once the end is known, the smallest size that
       * covers the frames still missing, when one fits under the limit.
       */
      #nextSize() {
        const fits = CHUNKS.filter((c) => this.issued + c <= this.maxFrames);
        if (this.keep !== null) {
          const cover = fits.find((c) => this.issued + c >= this.keep);
          if (cover !== void 0) return cover;
        }
        const grow = CHUNKS[Math.min(this.decodes, CHUNKS.length - 1)];
        return fits.filter((c) => c <= grow).at(-1);
      }
      /**
       * Takes the oldest submit, now mapped, off the queue and unmaps it. With `read`, it first
       * learns the end from its state and returns a copy of its PCM up to the end, or null when
       * none of it is kept.
       */
      #take(r, read) {
        let pcm = null;
        try {
          if (read) {
            const range = r.buffer.getMappedRange(0, r.bytes);
            this.#learnEnd(new Uint32Array(range, 0, ST_WORDS));
            const frames = Math.min(r.frames, (this.keep ?? Infinity) - r.first);
            if (frames > 0) pcm = new Float32Array(range, STATE_BYTES, frames * FRAME).slice();
          }
        } finally {
          r.buffer.unmap();
          this.flight.shift();
          this.free.push(r.buffer);
        }
        return pcm;
      }
      /** The frames to keep, from a readback's state: up to the end of speech once the GPU has
       *  seen it, or what was made when it stopped at the limit. Never more than `maxFrames`. */
      #learnEnd(st) {
        if (this.keep !== null) return;
        if (st[ST.end] !== 0) this.keep = Math.min(st[ST.end], this.maxFrames);
        else if (st[ST.stop] !== 0) this.keep = Math.min(st[ST.frame], this.maxFrames);
      }
    };
  }
});

// node_modules/phonon-tts/wasm-threads/snippets/wasm-bindgen-rayon-38edf6e439f6d70d/src/workerHelpers.js
function waitForMsgType(target, type) {
  return new Promise((resolve) => {
    target.addEventListener("message", function onMsg({ data }) {
      if (data?.type !== type) return;
      target.removeEventListener("message", onMsg);
      resolve(data);
    });
  });
}
async function startWorkers(module, memory, builder) {
  if (builder.numThreads() === 0) {
    throw new Error(`num_threads must be > 0.`);
  }
  const workerInit = {
    type: "wasm_bindgen_worker_init",
    init: { module_or_path: module, memory },
    receiver: builder.receiver()
  };
  _workers = await Promise.all(
    Array.from({ length: builder.numThreads() }, async () => {
      const worker = new Worker(new URL("./workerHelpers.js", import.meta.url), {
        type: "module"
      });
      worker.postMessage(workerInit);
      await waitForMsgType(worker, "wasm_bindgen_worker_ready");
      return worker;
    })
  );
  builder.build();
}
var _workers;
var init_workerHelpers = __esm({
  "node_modules/phonon-tts/wasm-threads/snippets/wasm-bindgen-rayon-38edf6e439f6d70d/src/workerHelpers.js"() {
    waitForMsgType(self, "wasm_bindgen_worker_init").then(async ({ init, receiver }) => {
      const pkg = await Promise.resolve().then(() => (init_phonon_tts(), phonon_tts_exports));
      await pkg.default(init);
      postMessage({ type: "wasm_bindgen_worker_ready" });
      pkg.wbg_rayon_start_worker(receiver);
    });
  }
});

// node_modules/phonon-tts/wasm-threads/phonon_tts.js
var phonon_tts_exports = {};
__export(phonon_tts_exports, {
  Model: () => Model,
  Preparer: () => Preparer,
  cpu_features: () => cpu_features,
  default: () => __wbg_init,
  initSync: () => initSync,
  initThreadPool: () => initThreadPool,
  start_cpu_pool: () => start_cpu_pool,
  wbg_rayon_PoolBuilder: () => wbg_rayon_PoolBuilder,
  wbg_rayon_start_worker: () => wbg_rayon_start_worker
});
function cpu_features() {
  const ret = wasm.cpu_features();
  return ret;
}
function initThreadPool(num_threads) {
  const ret = wasm.initThreadPool(num_threads);
  return ret;
}
function start_cpu_pool(workers) {
  const ret = wasm.start_cpu_pool(workers);
  return ret >>> 0;
}
function wbg_rayon_start_worker(receiver) {
  wasm.wbg_rayon_start_worker(receiver);
}
function __wbg_get_imports(memory) {
  const import0 = {
    __proto__: null,
    __wbg_Error_3639a60ed15f87e7: function(arg0, arg1) {
      const ret = Error(getStringFromWasm0(arg0, arg1));
      return ret;
    },
    __wbg___wbindgen_is_function_2f0fd7ceb86e64c5: function(arg0) {
      const ret = typeof arg0 === "function";
      return ret;
    },
    __wbg___wbindgen_is_undefined_244a92c34d3b6ec0: function(arg0) {
      const ret = arg0 === void 0;
      return ret;
    },
    __wbg___wbindgen_memory_c2356dd1a089dfbd: function() {
      const ret = wasm.memory;
      return ret;
    },
    __wbg___wbindgen_module_df704393dfd1853c: function() {
      const ret = wasmModule;
      return ret;
    },
    __wbg___wbindgen_rethrow_8e609956a7b9f4fb: function(arg0) {
      throw arg0;
    },
    __wbg___wbindgen_string_get_965592073e5d848c: function(arg0, arg1) {
      const obj = arg1;
      const ret = typeof obj === "string" ? obj : void 0;
      var ptr1 = isLikeNone(ret) ? 0 : passStringToWasm0(ret, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
      var len1 = WASM_VECTOR_LEN;
      getDataViewMemory0().setInt32(arg0 + 4 * 1, len1, true);
      getDataViewMemory0().setInt32(arg0 + 4 * 0, ptr1, true);
    },
    __wbg___wbindgen_throw_9c75d47bf9e7731e: function(arg0, arg1) {
      throw new Error(getStringFromWasm0(arg0, arg1));
    },
    __wbg__wbg_cb_unref_158e43e869788cdc: function(arg0) {
      arg0._wbg_cb_unref();
    },
    __wbg_async_1ee5bed8fb1cc6ba: function(arg0) {
      const ret = arg0.async;
      return ret;
    },
    __wbg_buffer_500ec46e6722f492: function(arg0) {
      const ret = arg0.buffer;
      return ret;
    },
    __wbg_call_a41d6421b30a32c5: function() {
      return handleError(function(arg0, arg1, arg2) {
        const ret = arg0.call(arg1, arg2);
        return ret;
      }, arguments);
    },
    __wbg_data_0ba4ecacc6f43a18: function(arg0) {
      const ret = arg0.data;
      return ret;
    },
    __wbg_getRandomValues_b2176991427f6db8: function() {
      return handleError(function(arg0) {
        globalThis.crypto.getRandomValues(arg0);
      }, arguments);
    },
    __wbg_instanceof_Window_4153c1818a1c0c0b: function(arg0) {
      let result;
      try {
        result = arg0 instanceof Window;
      } catch (_) {
        result = false;
      }
      const ret = result;
      return ret;
    },
    __wbg_length_ba3c032602efe310: function(arg0) {
      const ret = arg0.length;
      return ret;
    },
    __wbg_log_643770672cd1fdee: function(arg0, arg1) {
      console.log(getStringFromWasm0(arg0, arg1));
    },
    __wbg_model_new: function(arg0) {
      const ret = Model.__wrap(arg0);
      return ret;
    },
    __wbg_new_2fad8ca02fd00684: function() {
      const ret = new Object();
      return ret;
    },
    __wbg_new_3baa8d9866155c79: function() {
      const ret = new Array();
      return ret;
    },
    __wbg_new_b92364ac5202a6de: function(arg0) {
      const ret = new Int32Array(arg0);
      return ret;
    },
    __wbg_new_eb8acd9352be84ba: function(arg0, arg1) {
      try {
        var state0 = { a: arg0, b: arg1 };
        var cb0 = (arg02, arg12) => {
          const a = state0.a;
          state0.a = 0;
          try {
            return wasm_bindgen_de13a09ab9163a6a___convert__closures_____invoke___js_sys_3249ea1d2fbb15d7___Function_fn_wasm_bindgen_de13a09ab9163a6a___JsValue_____wasm_bindgen_de13a09ab9163a6a___sys__Undefined___js_sys_3249ea1d2fbb15d7___Function_fn_wasm_bindgen_de13a09ab9163a6a___JsValue_____wasm_bindgen_de13a09ab9163a6a___sys__Undefined_______true_(a, state0.b, arg02, arg12);
          } finally {
            state0.a = a;
          }
        };
        const ret = new Promise(cb0);
        return ret;
      } finally {
        state0.a = 0;
      }
    },
    __wbg_new_from_slice_0f99167330d1143b: function(arg0, arg1) {
      const ret = new Float32Array(getArrayF32FromWasm0(arg0, arg1));
      return ret;
    },
    __wbg_new_from_slice_823acd363b3844cf: function(arg0, arg1) {
      const ret = new Uint32Array(getArrayU32FromWasm0(arg0, arg1));
      return ret;
    },
    __wbg_new_typed_1137602701dc87d4: function(arg0, arg1) {
      try {
        var state0 = { a: arg0, b: arg1 };
        var cb0 = (arg02, arg12) => {
          const a = state0.a;
          state0.a = 0;
          try {
            return wasm_bindgen_de13a09ab9163a6a___convert__closures_____invoke___js_sys_3249ea1d2fbb15d7___Function_fn_wasm_bindgen_de13a09ab9163a6a___JsValue_____wasm_bindgen_de13a09ab9163a6a___sys__Undefined___js_sys_3249ea1d2fbb15d7___Function_fn_wasm_bindgen_de13a09ab9163a6a___JsValue_____wasm_bindgen_de13a09ab9163a6a___sys__Undefined_______true_(a, state0.b, arg02, arg12);
          } finally {
            state0.a = a;
          }
        };
        const ret = new Promise(cb0);
        return ret;
      } finally {
        state0.a = 0;
      }
    },
    __wbg_new_with_length_9011f5da794bf5d9: function(arg0) {
      const ret = new Uint8Array(arg0 >>> 0);
      return ret;
    },
    __wbg_new_worker_587767f5b778f6ce: function(arg0, arg1) {
      const ret = new Worker(getStringFromWasm0(arg0, arg1));
      return ret;
    },
    __wbg_of_24ccb247709bafd2: function(arg0, arg1, arg2) {
      const ret = Array.of(arg0, arg1, arg2);
      return ret;
    },
    __wbg_postMessage_d337216cda0e6002: function() {
      return handleError(function(arg0, arg1) {
        arg0.postMessage(arg1);
      }, arguments);
    },
    __wbg_prototypesetcall_fd4050e806e1d519: function(arg0, arg1, arg2) {
      Uint8Array.prototype.set.call(getArrayU8FromWasm0(arg0, arg1), arg2);
    },
    __wbg_push_60a5366c0bb22a7d: function(arg0, arg1) {
      const ret = arg0.push(arg1);
      return ret;
    },
    __wbg_queueMicrotask_40ac6ffc2848ba77: function(arg0) {
      queueMicrotask(arg0);
    },
    __wbg_queueMicrotask_74d092439f6494c1: function(arg0) {
      const ret = arg0.queueMicrotask;
      return ret;
    },
    __wbg_resolve_9feb5d906ca62419: function(arg0) {
      const ret = Promise.resolve(arg0);
      return ret;
    },
    __wbg_set_5337f8ac82364a3f: function() {
      return handleError(function(arg0, arg1, arg2) {
        const ret = Reflect.set(arg0, arg1, arg2);
        return ret;
      }, arguments);
    },
    __wbg_set_onmessage_146e69bce551b1b6: function(arg0, arg1) {
      arg0.onmessage = arg1;
    },
    __wbg_startWorkers_8b582d57e92bd2d4: function(arg0, arg1, arg2) {
      const ret = startWorkers(arg0, arg1, wbg_rayon_PoolBuilder.__wrap(arg2));
      return ret;
    },
    __wbg_static_accessor_GLOBAL_THIS_1c7f1bd6c6941fdb: function() {
      const ret = typeof globalThis === "undefined" ? null : globalThis;
      return isLikeNone(ret) ? 0 : addToExternrefTable0(ret);
    },
    __wbg_static_accessor_GLOBAL_e039bc914f83e74e: function() {
      const ret = typeof global === "undefined" ? null : global;
      return isLikeNone(ret) ? 0 : addToExternrefTable0(ret);
    },
    __wbg_static_accessor_SELF_8bf8c48c28420ad5: function() {
      const ret = typeof self === "undefined" ? null : self;
      return isLikeNone(ret) ? 0 : addToExternrefTable0(ret);
    },
    __wbg_static_accessor_WINDOW_6aeee9b51652ee0f: function() {
      const ret = typeof window === "undefined" ? null : window;
      return isLikeNone(ret) ? 0 : addToExternrefTable0(ret);
    },
    __wbg_subarray_fbe3cef290e1fa43: function(arg0, arg1, arg2) {
      const ret = arg0.subarray(arg1 >>> 0, arg2 >>> 0);
      return ret;
    },
    __wbg_then_20a157d939b514f5: function(arg0, arg1) {
      const ret = arg0.then(arg1);
      return ret;
    },
    __wbg_then_4d0dc09d0334f8a0: function(arg0, arg1) {
      const ret = arg0.then(arg1);
      return ret;
    },
    __wbg_value_9a45af0e26b1f87c: function(arg0) {
      const ret = arg0.value;
      return ret;
    },
    __wbg_waitAsync_46b9c16917402b6b: function(arg0, arg1, arg2) {
      const ret = Atomics.waitAsync(arg0, arg1 >>> 0, arg2);
      return ret;
    },
    __wbg_waitAsync_5c459d2d0295c202: function() {
      const ret = Atomics.waitAsync;
      return ret;
    },
    __wbindgen_cast_0000000000000001: function(arg0, arg1) {
      const ret = makeMutClosure(arg0, arg1, wasm_bindgen_de13a09ab9163a6a___convert__closures_____invoke___wasm_bindgen_de13a09ab9163a6a___JsValue__core_eb2ff45345ea5e1b___result__Result_____wasm_bindgen_de13a09ab9163a6a___JsError___true_);
      return ret;
    },
    __wbindgen_cast_0000000000000002: function(arg0, arg1) {
      const ret = makeMutClosure(arg0, arg1, wasm_bindgen_de13a09ab9163a6a___convert__closures_____invoke___js_sys_3249ea1d2fbb15d7___futures__task__wait_async_polyfill__MessageEvent______true_);
      return ret;
    },
    __wbindgen_cast_0000000000000003: function(arg0, arg1) {
      const ret = makeMutClosure(arg0, arg1, wasm_bindgen_de13a09ab9163a6a___convert__closures_____invoke___wasm_bindgen_de13a09ab9163a6a___JsValue______true_);
      return ret;
    },
    __wbindgen_cast_0000000000000004: function(arg0) {
      const ret = arg0;
      return ret;
    },
    __wbindgen_cast_0000000000000005: function(arg0, arg1) {
      const ret = getStringFromWasm0(arg0, arg1);
      return ret;
    },
    __wbindgen_init_externref_table: function() {
      const table = wasm.__wbindgen_externrefs;
      const offset = table.grow(4);
      table.set(0, void 0);
      table.set(offset + 0, void 0);
      table.set(offset + 1, null);
      table.set(offset + 2, true);
      table.set(offset + 3, false);
    },
    __wbindgen_link_05d8570477813ff4: function(arg0) {
      const val = `onmessage = function (ev) {
                let [ia, index, value] = ev.data;
                ia = new Int32Array(ia.buffer);
                let result = Atomics.wait(ia, index, value);
                postMessage(result);
            };
            `;
      const ret = typeof URL.createObjectURL === "undefined" ? "data:application/javascript," + encodeURIComponent(val) : URL.createObjectURL(new Blob([val], { type: "text/javascript" }));
      const ptr1 = passStringToWasm0(ret, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
      const len1 = WASM_VECTOR_LEN;
      getDataViewMemory0().setInt32(arg0 + 4 * 1, len1, true);
      getDataViewMemory0().setInt32(arg0 + 4 * 0, ptr1, true);
    },
    memory: memory || new WebAssembly.Memory({ initial: 29, maximum: 32768, shared: true })
  };
  return {
    __proto__: null,
    "./phonon_tts_bg.js": import0
  };
}
function wasm_bindgen_de13a09ab9163a6a___convert__closures_____invoke___js_sys_3249ea1d2fbb15d7___futures__task__wait_async_polyfill__MessageEvent______true_(arg0, arg1, arg2) {
  wasm.wasm_bindgen_de13a09ab9163a6a___convert__closures_____invoke___js_sys_3249ea1d2fbb15d7___futures__task__wait_async_polyfill__MessageEvent______true_(arg0, arg1, arg2);
}
function wasm_bindgen_de13a09ab9163a6a___convert__closures_____invoke___wasm_bindgen_de13a09ab9163a6a___JsValue______true_(arg0, arg1, arg2) {
  wasm.wasm_bindgen_de13a09ab9163a6a___convert__closures_____invoke___wasm_bindgen_de13a09ab9163a6a___JsValue______true_(arg0, arg1, arg2);
}
function wasm_bindgen_de13a09ab9163a6a___convert__closures_____invoke___wasm_bindgen_de13a09ab9163a6a___JsValue__core_eb2ff45345ea5e1b___result__Result_____wasm_bindgen_de13a09ab9163a6a___JsError___true_(arg0, arg1, arg2) {
  const ret = wasm.wasm_bindgen_de13a09ab9163a6a___convert__closures_____invoke___wasm_bindgen_de13a09ab9163a6a___JsValue__core_eb2ff45345ea5e1b___result__Result_____wasm_bindgen_de13a09ab9163a6a___JsError___true_(arg0, arg1, arg2);
  if (ret[1]) {
    throw takeFromExternrefTable0(ret[0]);
  }
}
function wasm_bindgen_de13a09ab9163a6a___convert__closures_____invoke___js_sys_3249ea1d2fbb15d7___Function_fn_wasm_bindgen_de13a09ab9163a6a___JsValue_____wasm_bindgen_de13a09ab9163a6a___sys__Undefined___js_sys_3249ea1d2fbb15d7___Function_fn_wasm_bindgen_de13a09ab9163a6a___JsValue_____wasm_bindgen_de13a09ab9163a6a___sys__Undefined_______true_(arg0, arg1, arg2, arg3) {
  wasm.wasm_bindgen_de13a09ab9163a6a___convert__closures_____invoke___js_sys_3249ea1d2fbb15d7___Function_fn_wasm_bindgen_de13a09ab9163a6a___JsValue_____wasm_bindgen_de13a09ab9163a6a___sys__Undefined___js_sys_3249ea1d2fbb15d7___Function_fn_wasm_bindgen_de13a09ab9163a6a___JsValue_____wasm_bindgen_de13a09ab9163a6a___sys__Undefined_______true_(arg0, arg1, arg2, arg3);
}
function addToExternrefTable0(obj) {
  const idx = wasm.__externref_table_alloc();
  wasm.__wbindgen_externrefs.set(idx, obj);
  return idx;
}
function getArrayF32FromWasm0(ptr, len) {
  ptr = ptr >>> 0;
  return getFloat32ArrayMemory0().subarray(ptr / 4, ptr / 4 + len);
}
function getArrayJsValueFromWasm0(ptr, len) {
  ptr = ptr >>> 0;
  const mem = getDataViewMemory0();
  const result = [];
  for (let i = ptr; i < ptr + 4 * len; i += 4) {
    result.push(wasm.__wbindgen_externrefs.get(mem.getUint32(i, true)));
  }
  wasm.__externref_drop_slice(ptr, len);
  return result;
}
function getArrayU32FromWasm0(ptr, len) {
  ptr = ptr >>> 0;
  return getUint32ArrayMemory0().subarray(ptr / 4, ptr / 4 + len);
}
function getArrayU8FromWasm0(ptr, len) {
  ptr = ptr >>> 0;
  return getUint8ArrayMemory0().subarray(ptr / 1, ptr / 1 + len);
}
function getDataViewMemory0() {
  if (cachedDataViewMemory0 === null || cachedDataViewMemory0.buffer !== wasm.memory.buffer) {
    cachedDataViewMemory0 = new DataView(wasm.memory.buffer);
  }
  return cachedDataViewMemory0;
}
function getFloat32ArrayMemory0() {
  if (cachedFloat32ArrayMemory0 === null || cachedFloat32ArrayMemory0.buffer !== wasm.memory.buffer) {
    cachedFloat32ArrayMemory0 = new Float32Array(wasm.memory.buffer);
  }
  return cachedFloat32ArrayMemory0;
}
function getStringFromWasm0(ptr, len) {
  return decodeText(ptr >>> 0, len);
}
function getUint32ArrayMemory0() {
  if (cachedUint32ArrayMemory0 === null || cachedUint32ArrayMemory0.buffer !== wasm.memory.buffer) {
    cachedUint32ArrayMemory0 = new Uint32Array(wasm.memory.buffer);
  }
  return cachedUint32ArrayMemory0;
}
function getUint8ArrayMemory0() {
  if (cachedUint8ArrayMemory0 === null || cachedUint8ArrayMemory0.buffer !== wasm.memory.buffer) {
    cachedUint8ArrayMemory0 = new Uint8Array(wasm.memory.buffer);
  }
  return cachedUint8ArrayMemory0;
}
function handleError(f, args) {
  try {
    return f.apply(this, args);
  } catch (e) {
    const idx = addToExternrefTable0(e);
    wasm.__wbindgen_exn_store(idx);
  }
}
function isLikeNone(x) {
  return x === void 0 || x === null;
}
function makeMutClosure(arg0, arg1, f) {
  const state = { a: arg0, b: arg1, cnt: 1 };
  const real = (...args) => {
    state.cnt++;
    const a = state.a;
    state.a = 0;
    try {
      return f(a, state.b, ...args);
    } finally {
      state.a = a;
      real._wbg_cb_unref();
    }
  };
  real._wbg_cb_unref = () => {
    if (--state.cnt === 0) {
      wasm.__wbindgen_destroy_closure(state.a, state.b);
      state.a = 0;
      CLOSURE_DTORS.unregister(state);
    }
  };
  CLOSURE_DTORS.register(real, state, state);
  return real;
}
function passArray8ToWasm0(arg, malloc) {
  const ptr = malloc(arg.length * 1, 1) >>> 0;
  getUint8ArrayMemory0().set(arg, ptr / 1);
  WASM_VECTOR_LEN = arg.length;
  return ptr;
}
function passArrayJsValueToWasm0(array, malloc) {
  const ptr = malloc(array.length * 4, 4) >>> 0;
  for (let i = 0; i < array.length; i++) {
    const add = addToExternrefTable0(array[i]);
    getDataViewMemory0().setUint32(ptr + 4 * i, add, true);
  }
  WASM_VECTOR_LEN = array.length;
  return ptr;
}
function passStringToWasm0(arg, malloc, realloc) {
  if (realloc === void 0) {
    const buf = cachedTextEncoder.encode(arg);
    const ptr2 = malloc(buf.length, 1) >>> 0;
    getUint8ArrayMemory0().subarray(ptr2, ptr2 + buf.length).set(buf);
    WASM_VECTOR_LEN = buf.length;
    return ptr2;
  }
  let len = arg.length;
  let ptr = malloc(len, 1) >>> 0;
  const mem = getUint8ArrayMemory0();
  let offset = 0;
  for (; offset < len; offset++) {
    const code = arg.charCodeAt(offset);
    if (code > 127) break;
    mem[ptr + offset] = code;
  }
  if (offset !== len) {
    if (offset !== 0) {
      arg = arg.slice(offset);
    }
    ptr = realloc(ptr, len, len = offset + arg.length * 3, 1) >>> 0;
    const view = getUint8ArrayMemory0().subarray(ptr + offset, ptr + len);
    const ret = cachedTextEncoder.encodeInto(arg, view);
    offset += ret.written;
    ptr = realloc(ptr, len, offset, 1) >>> 0;
  }
  WASM_VECTOR_LEN = offset;
  return ptr;
}
function takeFromExternrefTable0(idx) {
  const value = wasm.__wbindgen_externrefs.get(idx);
  wasm.__externref_table_dealloc(idx);
  return value;
}
function decodeText(ptr, len) {
  numBytesDecoded += len;
  if (numBytesDecoded >= MAX_SAFARI_DECODE_BYTES) {
    cachedTextDecoder = new TextDecoder("utf-8", { ignoreBOM: true, fatal: true });
    cachedTextDecoder.decode();
    numBytesDecoded = len;
  }
  return cachedTextDecoder.decode(getUint8ArrayMemory0().slice(ptr, ptr + len));
}
function __wbg_finalize_init(instance, module, thread_stack_size) {
  wasmInstance = instance;
  wasm = instance.exports;
  wasmModule = module;
  cachedDataViewMemory0 = null;
  cachedFloat32ArrayMemory0 = null;
  cachedUint32ArrayMemory0 = null;
  cachedUint8ArrayMemory0 = null;
  if (typeof thread_stack_size !== "undefined" && (typeof thread_stack_size !== "number" || thread_stack_size === 0 || thread_stack_size % 65536 !== 0)) {
    throw new Error("invalid stack size");
  }
  wasm.__wbindgen_start(thread_stack_size);
  return wasm;
}
async function __wbg_load(module, imports) {
  if (typeof Response === "function" && module instanceof Response) {
    if (typeof WebAssembly.instantiateStreaming === "function") {
      try {
        return await WebAssembly.instantiateStreaming(module, imports);
      } catch (e) {
        const validResponse = module.ok && expectedResponseType(module.type);
        if (validResponse && module.headers.get("Content-Type") !== "application/wasm") {
          console.warn("`WebAssembly.instantiateStreaming` failed because your server does not serve Wasm with `application/wasm` MIME type. Falling back to `WebAssembly.instantiate` which is slower. Original error:\n", e);
        } else {
          throw e;
        }
      }
    }
    const bytes = await module.arrayBuffer();
    return await WebAssembly.instantiate(bytes, imports);
  } else {
    const instance = await WebAssembly.instantiate(module, imports);
    if (instance instanceof WebAssembly.Instance) {
      return { instance, module };
    } else {
      return instance;
    }
  }
  function expectedResponseType(type) {
    switch (type) {
      case "basic":
      case "cors":
      case "default":
        return true;
    }
    return false;
  }
}
function initSync(module, memory) {
  if (wasm !== void 0) return wasm;
  let thread_stack_size;
  if (module !== void 0) {
    if (Object.getPrototypeOf(module) === Object.prototype) {
      ({ module, memory, thread_stack_size } = module);
    } else {
      console.warn("using deprecated parameters for `initSync()`; pass a single object instead");
    }
  }
  const imports = __wbg_get_imports(memory);
  if (!(module instanceof WebAssembly.Module)) {
    module = new WebAssembly.Module(module);
  }
  const instance = new WebAssembly.Instance(module, imports);
  return __wbg_finalize_init(instance, module, thread_stack_size);
}
async function __wbg_init(module_or_path, memory) {
  if (wasm !== void 0) return wasm;
  let thread_stack_size;
  if (module_or_path !== void 0) {
    if (Object.getPrototypeOf(module_or_path) === Object.prototype) {
      ({ module_or_path, memory, thread_stack_size } = module_or_path);
    } else {
      console.warn("using deprecated parameters for the initialization function; pass a single object instead");
    }
  }
  if (module_or_path === void 0) {
    module_or_path = new URL("phonon_tts_bg.wasm", import.meta.url);
  }
  const imports = __wbg_get_imports(memory);
  if (typeof module_or_path === "string" || typeof Request === "function" && module_or_path instanceof Request || typeof URL === "function" && module_or_path instanceof URL) {
    module_or_path = fetch(module_or_path);
  }
  const { instance, module } = await __wbg_load(await module_or_path, imports);
  return __wbg_finalize_init(instance, module, thread_stack_size);
}
var Model, Preparer, wbg_rayon_PoolBuilder, ModelFinalization, PreparerFinalization, wbg_rayon_PoolBuilderFinalization, CLOSURE_DTORS, cachedDataViewMemory0, cachedFloat32ArrayMemory0, cachedUint32ArrayMemory0, cachedUint8ArrayMemory0, cachedTextDecoder, MAX_SAFARI_DECODE_BYTES, numBytesDecoded, cachedTextEncoder, WASM_VECTOR_LEN, wasmModule, wasmInstance, wasm;
var init_phonon_tts = __esm({
  "node_modules/phonon-tts/wasm-threads/phonon_tts.js"() {
    init_workerHelpers();
    Model = class _Model {
      static __wrap(ptr) {
        const obj = Object.create(_Model.prototype);
        obj.__wbg_ptr = ptr;
        ModelFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
      }
      __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        ModelFinalization.unregister(this);
        return ptr;
      }
      free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_model_free(ptr, 0);
      }
      /**
       * Registers a voice from a safetensors file and returns its index for
       * `start_generation`. Either a precomputed KV cache (`embeddings_v2/`) or a voice
       * embedding (`emb`, `audio_prompt` or `speaker_wavs`), told apart by tensor name.
       * @param {Uint8Array} voice
       * @returns {number}
       */
      add_voice(voice) {
        const ptr0 = passArray8ToWasm0(voice, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.model_add_voice(this.__wbg_ptr, ptr0, len0);
        if (ret[2]) {
          throw takeFromExternrefTable0(ret[1]);
        }
        return ret[0] >>> 0;
      }
      /**
       * `"cpu"`: where this model runs.
       * @returns {string}
       */
      device() {
        let deferred2_0;
        let deferred2_1;
        try {
          const ret = wasm.model_device(this.__wbg_ptr);
          var ptr1 = ret[0];
          var len1 = ret[1];
          if (ret[3]) {
            ptr1 = 0;
            len1 = 0;
            throw takeFromExternrefTable0(ret[2]);
          }
          deferred2_0 = ptr1;
          deferred2_1 = len1;
          return getStringFromWasm0(ptr1, len1);
        } finally {
          wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
        }
      }
      /**
       * Kept for callers written when this module also ran on WebGPU, where a voice's prompt
       * was only recorded until flushed. The CPU has nothing queued: resolves at once.
       * @returns {Promise<any>}
       */
      flush() {
        const ret = wasm.model_flush(this.__wbg_ptr);
        return ret;
      }
      /**
       * Samples in one 80 ms frame: `generation_step` returns whole frames.
       * @returns {number}
       */
      frame_size() {
        const ret = wasm.model_frame_size(this.__wbg_ptr);
        if (ret[2]) {
          throw takeFromExternrefTable0(ret[1]);
        }
        return ret[0] >>> 0;
      }
      /**
       * Generates and decodes the next frame of the current chunk: a promise of mono PCM at
       * `sample_rate`, one `frame_size`-sample frame, or of `undefined` when the chunk is
       * finished.
       * @returns {Promise<any>}
       */
      generation_step() {
        const ret = wasm.model_generation_step(this.__wbg_ptr);
        return ret;
      }
      /**
       * The languages the model was trained for, as listed in its config.
       * @returns {string[]}
       */
      languages() {
        const ret = wasm.model_languages(this.__wbg_ptr);
        if (ret[3]) {
          throw takeFromExternrefTable0(ret[2]);
        }
        var v1 = getArrayJsValueFromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
      }
      /**
       * Loads a model. `model_weights` is a safetensors or GGUF checkpoint, `tokenizer_json`
       * the contents of the `tokenizer.json` for its vocabulary, and `config_json` its
       * `config.json`. All three are required.
       *
       * One thing a config cannot ask this build for: classifier-free guidance. Guidance is a
       * caller's option in `ptts::synth` (`SpeechOptions::cfg_coef`), not a field of the
       * config, and the browser build never turns it on, so `cfg_null_audio_empty` is inert.
       * A config with baked-in `voices` is refused: voices here come from files. Everything
       * else -- the flow LM and Mimi shapes, `lsd_decode_steps`, `eos_threshold`, `model_id`,
       * `speaker_mimi`, `conditioners` -- is honored.
       *
       * `quant` is `"f32"` or `"q8"`.
       *
       * `lang` is required: the language text is normalized as before it is
       * tokenized, one of `"en"`, `"fr"`, `"de"`, `"es"`, `"pt"`, `"ar"`, `"hi"`,
       * `"ko"`, `"pl"`, `"sv"`, `"fi"`, `"no"`, `"it"`, `"nl"`, `"ja"`, `"zh"`,
       * `"da"`, `"tr"`, or `"none"`
       * to hand text to the tokenizer as written. The spoken forms of `@`, `+`
       * and `=` differ per language, so there is nothing safe to default to.
       *
       * `rewrites` is optional and picks which word rewrites run on the
       * normalized text: `"default"` (numbers, currency, dashed-digits, emails,
       * urls, abbreviations, elongations), `"all"` (those and phones, times,
       * dates), `"none"`, or a comma-separated list of rule names. The rules
       * only read `"en"`, `"fr"`, `"de"`, `"es"` and `"pt"`.
       *
       * `conditions` is optional and sets the config's conditioners, each as `"NAME=VALUE"`,
       * e.g. `["duration_delta=0.5"]`. Those left out take their defaults.
       *
       * `device` must be `"cpu"`. WebGPU is not in this module: `phonon-tts` runs its own
       * engine for it, with a [`Preparer`] for the text and the voices.
       * @param {Uint8Array} model_weights
       * @param {Uint8Array} tokenizer_json
       * @param {Uint8Array} config_json
       * @param {string} quant
       * @param {string} lang
       * @param {string | null | undefined} rewrites
       * @param {string[] | null | undefined} conditions
       * @param {string} device
       * @returns {Promise<Model>}
       */
      static load(model_weights, tokenizer_json, config_json, quant, lang, rewrites, conditions, device) {
        const ptr0 = passArray8ToWasm0(model_weights, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArray8ToWasm0(tokenizer_json, wasm.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArray8ToWasm0(config_json, wasm.__wbindgen_malloc);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passStringToWasm0(quant, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len3 = WASM_VECTOR_LEN;
        const ptr4 = passStringToWasm0(lang, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len4 = WASM_VECTOR_LEN;
        var ptr5 = isLikeNone(rewrites) ? 0 : passStringToWasm0(rewrites, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        var len5 = WASM_VECTOR_LEN;
        var ptr6 = isLikeNone(conditions) ? 0 : passArrayJsValueToWasm0(conditions, wasm.__wbindgen_malloc);
        var len6 = WASM_VECTOR_LEN;
        const ptr7 = passStringToWasm0(device, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len7 = WASM_VECTOR_LEN;
        const ret = wasm.model_load(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, ptr5, len5, ptr6, len6, ptr7, len7);
        return ret;
      }
      /**
       * Prompts the model with the next chunk's text and returns its token count, or
       * `undefined` once every chunk has been generated.
       * @returns {number | undefined}
       */
      next_chunk() {
        const ret = wasm.model_next_chunk(this.__wbg_ptr);
        if (ret[2]) {
          throw takeFromExternrefTable0(ret[1]);
        }
        return ret[0] === Number.MAX_SAFE_INTEGER ? void 0 : ret[0];
      }
      /**
       * @returns {number}
       */
      sample_rate() {
        const ret = wasm.model_sample_rate(this.__wbg_ptr);
        if (ret[2]) {
          throw takeFromExternrefTable0(ret[1]);
        }
        return ret[0] >>> 0;
      }
      /**
       * Normalizes `text`, splits it into sentence-aligned chunks and tokenizes them. Returns
       * the number of chunks. Runs no model: call `next_chunk` to start the first one.
       * @param {number} voice_index
       * @param {string} text
       * @param {number} temperature
       * @param {bigint} seed
       * @returns {number}
       */
      start_generation(voice_index, text, temperature, seed) {
        const ptr0 = passStringToWasm0(text, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.model_start_generation(this.__wbg_ptr, voice_index, ptr0, len0, temperature, seed);
        if (ret[2]) {
          throw takeFromExternrefTable0(ret[1]);
        }
        return ret[0] >>> 0;
      }
      /**
       * Drops the generation in progress, if any. Called while a `generation_step` is pending,
       * it takes effect when that step returns: the step still delivers its frame, and the
       * next one reports the end.
       */
      stop_generation() {
        wasm.model_stop_generation(this.__wbg_ptr);
      }
    };
    if (Symbol.dispose) Model.prototype[Symbol.dispose] = Model.prototype.free;
    Preparer = class {
      __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        PreparerFinalization.unregister(this);
        return ptr;
      }
      free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_preparer_free(ptr, 0);
      }
      /**
       * The vector every frame's input adds: the conditioners at their values, `d_model` long
       * (zeros for a checkpoint without conditioners).
       * @returns {Float32Array}
       */
      conditions() {
        const ret = wasm.preparer_conditions(this.__wbg_ptr);
        var v1 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
      }
      /**
       * Samples in one 80 ms frame.
       * @returns {number}
       */
      frame_size() {
        const ret = wasm.preparer_frame_size(this.__wbg_ptr);
        return ret >>> 0;
      }
      /**
       * The languages the model was trained for, as listed in its config.
       * @returns {string[]}
       */
      languages() {
        const ret = wasm.preparer_languages(this.__wbg_ptr);
        var v1 = getArrayJsValueFromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
      }
      /**
       * `tokenizer_json`, `config_json`, `lang`, `rewrites` and `conditions` as for
       * [`Model::load`]; `tensors` a safetensors file with the conditioner tensors.
       * @param {Uint8Array} tokenizer_json
       * @param {Uint8Array} config_json
       * @param {Uint8Array} tensors
       * @param {string} lang
       * @param {string | null} [rewrites]
       * @param {string[] | null} [conditions]
       */
      constructor(tokenizer_json, config_json, tensors, lang, rewrites, conditions) {
        const ptr0 = passArray8ToWasm0(tokenizer_json, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArray8ToWasm0(config_json, wasm.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArray8ToWasm0(tensors, wasm.__wbindgen_malloc);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passStringToWasm0(lang, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len3 = WASM_VECTOR_LEN;
        var ptr4 = isLikeNone(rewrites) ? 0 : passStringToWasm0(rewrites, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        var len4 = WASM_VECTOR_LEN;
        var ptr5 = isLikeNone(conditions) ? 0 : passArrayJsValueToWasm0(conditions, wasm.__wbindgen_malloc);
        var len5 = WASM_VECTOR_LEN;
        const ret = wasm.preparer_new(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, ptr5, len5);
        if (ret[2]) {
          throw takeFromExternrefTable0(ret[1]);
        }
        this.__wbg_ptr = ret[0];
        PreparerFinalization.register(this, this.__wbg_ptr, this);
        return this;
      }
      /**
       * `text` as the model is prompted with it: an array of chunks, each
       * `{ tokens: Uint32Array, framesAfterEos, frameBudget }`.
       * @param {string} text
       * @returns {Array<any>}
       */
      plan(text) {
        const ptr0 = passStringToWasm0(text, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.preparer_plan(this.__wbg_ptr, ptr0, len0);
        if (ret[2]) {
          throw takeFromExternrefTable0(ret[1]);
        }
        return takeFromExternrefTable0(ret[0]);
      }
      /**
       * @returns {number}
       */
      sample_rate() {
        const ret = wasm.preparer_sample_rate(this.__wbg_ptr);
        return ret >>> 0;
      }
      /**
       * A voice file's prompt: `{ kind: 'rows', frames, rows }`, the rows the flow LM is
       * prompted with (`[frames, d_model]`, for an `emb` voice or `speaker_wavs` latents through
       * the speaker projection), or `{ kind: 'kv', frames, k, v }` for a voice stored as the KV
       * cache (`embeddings_v2/`): one `[frames, heads * head_dim]` array per layer in `k` and `v`.
       * @param {Uint8Array} bytes
       * @returns {object}
       */
      voice(bytes) {
        const ptr0 = passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.preparer_voice(this.__wbg_ptr, ptr0, len0);
        if (ret[2]) {
          throw takeFromExternrefTable0(ret[1]);
        }
        return takeFromExternrefTable0(ret[0]);
      }
    };
    if (Symbol.dispose) Preparer.prototype[Symbol.dispose] = Preparer.prototype.free;
    wbg_rayon_PoolBuilder = class _wbg_rayon_PoolBuilder {
      static __wrap(ptr) {
        const obj = Object.create(_wbg_rayon_PoolBuilder.prototype);
        obj.__wbg_ptr = ptr;
        wbg_rayon_PoolBuilderFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
      }
      __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        wbg_rayon_PoolBuilderFinalization.unregister(this);
        return ptr;
      }
      free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_wbg_rayon_poolbuilder_free(ptr, 0);
      }
      build() {
        wasm.wbg_rayon_poolbuilder_build(this.__wbg_ptr);
      }
      /**
       * @returns {number}
       */
      numThreads() {
        const ret = wasm.wbg_rayon_poolbuilder_numThreads(this.__wbg_ptr);
        return ret >>> 0;
      }
      /**
       * @returns {number}
       */
      receiver() {
        const ret = wasm.wbg_rayon_poolbuilder_receiver(this.__wbg_ptr);
        return ret >>> 0;
      }
    };
    if (Symbol.dispose) wbg_rayon_PoolBuilder.prototype[Symbol.dispose] = wbg_rayon_PoolBuilder.prototype.free;
    ModelFinalization = typeof FinalizationRegistry === "undefined" ? { register: () => {
    }, unregister: () => {
    } } : new FinalizationRegistry((ptr) => wasm.__wbg_model_free(ptr, 1));
    PreparerFinalization = typeof FinalizationRegistry === "undefined" ? { register: () => {
    }, unregister: () => {
    } } : new FinalizationRegistry((ptr) => wasm.__wbg_preparer_free(ptr, 1));
    wbg_rayon_PoolBuilderFinalization = typeof FinalizationRegistry === "undefined" ? { register: () => {
    }, unregister: () => {
    } } : new FinalizationRegistry((ptr) => wasm.__wbg_wbg_rayon_poolbuilder_free(ptr, 1));
    CLOSURE_DTORS = typeof FinalizationRegistry === "undefined" ? { register: () => {
    }, unregister: () => {
    } } : new FinalizationRegistry((state) => wasm.__wbindgen_destroy_closure(state.a, state.b));
    cachedDataViewMemory0 = null;
    cachedFloat32ArrayMemory0 = null;
    cachedUint32ArrayMemory0 = null;
    cachedUint8ArrayMemory0 = null;
    cachedTextDecoder = typeof TextDecoder !== "undefined" ? new TextDecoder("utf-8", { ignoreBOM: true, fatal: true }) : void 0;
    if (cachedTextDecoder) cachedTextDecoder.decode();
    MAX_SAFARI_DECODE_BYTES = 2146435072;
    numBytesDecoded = 0;
    cachedTextEncoder = typeof TextEncoder !== "undefined" ? new TextEncoder() : void 0;
    if (cachedTextEncoder) {
      cachedTextEncoder.encodeInto = function(arg, view) {
        const buf = cachedTextEncoder.encode(arg);
        view.set(buf);
        return {
          read: arg.length,
          written: buf.length
        };
      };
    }
    WASM_VECTOR_LEN = 0;
  }
});

// node_modules/phonon-tts/wasm/phonon_tts.js
var phonon_tts_exports2 = {};
__export(phonon_tts_exports2, {
  Model: () => Model2,
  Preparer: () => Preparer2,
  cpu_features: () => cpu_features2,
  default: () => __wbg_init2,
  initSync: () => initSync2
});
function cpu_features2() {
  const ret = wasm2.cpu_features();
  return ret;
}
function __wbg_get_imports2() {
  const import0 = {
    __proto__: null,
    __wbg_Error_3639a60ed15f87e7: function(arg0, arg1) {
      const ret = Error(getStringFromWasm02(arg0, arg1));
      return ret;
    },
    __wbg___wbindgen_is_function_2f0fd7ceb86e64c5: function(arg0) {
      const ret = typeof arg0 === "function";
      return ret;
    },
    __wbg___wbindgen_is_undefined_244a92c34d3b6ec0: function(arg0) {
      const ret = arg0 === void 0;
      return ret;
    },
    __wbg___wbindgen_string_get_965592073e5d848c: function(arg0, arg1) {
      const obj = arg1;
      const ret = typeof obj === "string" ? obj : void 0;
      var ptr1 = isLikeNone2(ret) ? 0 : passStringToWasm02(ret, wasm2.__wbindgen_malloc, wasm2.__wbindgen_realloc);
      var len1 = WASM_VECTOR_LEN2;
      getDataViewMemory02().setInt32(arg0 + 4 * 1, len1, true);
      getDataViewMemory02().setInt32(arg0 + 4 * 0, ptr1, true);
    },
    __wbg___wbindgen_throw_9c75d47bf9e7731e: function(arg0, arg1) {
      throw new Error(getStringFromWasm02(arg0, arg1));
    },
    __wbg__wbg_cb_unref_158e43e869788cdc: function(arg0) {
      arg0._wbg_cb_unref();
    },
    __wbg_call_a41d6421b30a32c5: function() {
      return handleError2(function(arg0, arg1, arg2) {
        const ret = arg0.call(arg1, arg2);
        return ret;
      }, arguments);
    },
    __wbg_getRandomValues_3f44b700395062e5: function() {
      return handleError2(function(arg0, arg1) {
        globalThis.crypto.getRandomValues(getArrayU8FromWasm02(arg0, arg1));
      }, arguments);
    },
    __wbg_log_643770672cd1fdee: function(arg0, arg1) {
      console.log(getStringFromWasm02(arg0, arg1));
    },
    __wbg_model_new: function(arg0) {
      const ret = Model2.__wrap(arg0);
      return ret;
    },
    __wbg_new_2fad8ca02fd00684: function() {
      const ret = new Object();
      return ret;
    },
    __wbg_new_3baa8d9866155c79: function() {
      const ret = new Array();
      return ret;
    },
    __wbg_new_from_slice_0f99167330d1143b: function(arg0, arg1) {
      const ret = new Float32Array(getArrayF32FromWasm02(arg0, arg1));
      return ret;
    },
    __wbg_new_from_slice_823acd363b3844cf: function(arg0, arg1) {
      const ret = new Uint32Array(getArrayU32FromWasm02(arg0, arg1));
      return ret;
    },
    __wbg_new_typed_1137602701dc87d4: function(arg0, arg1) {
      try {
        var state0 = { a: arg0, b: arg1 };
        var cb0 = (arg02, arg12) => {
          const a = state0.a;
          state0.a = 0;
          try {
            return wasm_bindgen_2e90d7990a87b34___convert__closures_____invoke___js_sys_1e9f3eb43ac75bb5___Function_fn_wasm_bindgen_2e90d7990a87b34___JsValue_____wasm_bindgen_2e90d7990a87b34___sys__Undefined___js_sys_1e9f3eb43ac75bb5___Function_fn_wasm_bindgen_2e90d7990a87b34___JsValue_____wasm_bindgen_2e90d7990a87b34___sys__Undefined_______true_(a, state0.b, arg02, arg12);
          } finally {
            state0.a = a;
          }
        };
        const ret = new Promise(cb0);
        return ret;
      } finally {
        state0.a = 0;
      }
    },
    __wbg_push_60a5366c0bb22a7d: function(arg0, arg1) {
      const ret = arg0.push(arg1);
      return ret;
    },
    __wbg_queueMicrotask_40ac6ffc2848ba77: function(arg0) {
      queueMicrotask(arg0);
    },
    __wbg_queueMicrotask_74d092439f6494c1: function(arg0) {
      const ret = arg0.queueMicrotask;
      return ret;
    },
    __wbg_resolve_9feb5d906ca62419: function(arg0) {
      const ret = Promise.resolve(arg0);
      return ret;
    },
    __wbg_set_5337f8ac82364a3f: function() {
      return handleError2(function(arg0, arg1, arg2) {
        const ret = Reflect.set(arg0, arg1, arg2);
        return ret;
      }, arguments);
    },
    __wbg_static_accessor_GLOBAL_THIS_1c7f1bd6c6941fdb: function() {
      const ret = typeof globalThis === "undefined" ? null : globalThis;
      return isLikeNone2(ret) ? 0 : addToExternrefTable02(ret);
    },
    __wbg_static_accessor_GLOBAL_e039bc914f83e74e: function() {
      const ret = typeof global === "undefined" ? null : global;
      return isLikeNone2(ret) ? 0 : addToExternrefTable02(ret);
    },
    __wbg_static_accessor_SELF_8bf8c48c28420ad5: function() {
      const ret = typeof self === "undefined" ? null : self;
      return isLikeNone2(ret) ? 0 : addToExternrefTable02(ret);
    },
    __wbg_static_accessor_WINDOW_6aeee9b51652ee0f: function() {
      const ret = typeof window === "undefined" ? null : window;
      return isLikeNone2(ret) ? 0 : addToExternrefTable02(ret);
    },
    __wbg_then_20a157d939b514f5: function(arg0, arg1) {
      const ret = arg0.then(arg1);
      return ret;
    },
    __wbindgen_cast_0000000000000001: function(arg0, arg1) {
      const ret = makeMutClosure2(arg0, arg1, wasm_bindgen_2e90d7990a87b34___convert__closures_____invoke___wasm_bindgen_2e90d7990a87b34___JsValue__core_d941ad8722425d2e___result__Result_____wasm_bindgen_2e90d7990a87b34___JsError___true_);
      return ret;
    },
    __wbindgen_cast_0000000000000002: function(arg0) {
      const ret = arg0;
      return ret;
    },
    __wbindgen_cast_0000000000000003: function(arg0, arg1) {
      const ret = getStringFromWasm02(arg0, arg1);
      return ret;
    },
    __wbindgen_init_externref_table: function() {
      const table = wasm2.__wbindgen_externrefs;
      const offset = table.grow(4);
      table.set(0, void 0);
      table.set(offset + 0, void 0);
      table.set(offset + 1, null);
      table.set(offset + 2, true);
      table.set(offset + 3, false);
    }
  };
  return {
    __proto__: null,
    "./phonon_tts_bg.js": import0
  };
}
function wasm_bindgen_2e90d7990a87b34___convert__closures_____invoke___wasm_bindgen_2e90d7990a87b34___JsValue__core_d941ad8722425d2e___result__Result_____wasm_bindgen_2e90d7990a87b34___JsError___true_(arg0, arg1, arg2) {
  const ret = wasm2.wasm_bindgen_2e90d7990a87b34___convert__closures_____invoke___wasm_bindgen_2e90d7990a87b34___JsValue__core_d941ad8722425d2e___result__Result_____wasm_bindgen_2e90d7990a87b34___JsError___true_(arg0, arg1, arg2);
  if (ret[1]) {
    throw takeFromExternrefTable02(ret[0]);
  }
}
function wasm_bindgen_2e90d7990a87b34___convert__closures_____invoke___js_sys_1e9f3eb43ac75bb5___Function_fn_wasm_bindgen_2e90d7990a87b34___JsValue_____wasm_bindgen_2e90d7990a87b34___sys__Undefined___js_sys_1e9f3eb43ac75bb5___Function_fn_wasm_bindgen_2e90d7990a87b34___JsValue_____wasm_bindgen_2e90d7990a87b34___sys__Undefined_______true_(arg0, arg1, arg2, arg3) {
  wasm2.wasm_bindgen_2e90d7990a87b34___convert__closures_____invoke___js_sys_1e9f3eb43ac75bb5___Function_fn_wasm_bindgen_2e90d7990a87b34___JsValue_____wasm_bindgen_2e90d7990a87b34___sys__Undefined___js_sys_1e9f3eb43ac75bb5___Function_fn_wasm_bindgen_2e90d7990a87b34___JsValue_____wasm_bindgen_2e90d7990a87b34___sys__Undefined_______true_(arg0, arg1, arg2, arg3);
}
function addToExternrefTable02(obj) {
  const idx = wasm2.__externref_table_alloc();
  wasm2.__wbindgen_externrefs.set(idx, obj);
  return idx;
}
function getArrayF32FromWasm02(ptr, len) {
  ptr = ptr >>> 0;
  return getFloat32ArrayMemory02().subarray(ptr / 4, ptr / 4 + len);
}
function getArrayJsValueFromWasm02(ptr, len) {
  ptr = ptr >>> 0;
  const mem = getDataViewMemory02();
  const result = [];
  for (let i = ptr; i < ptr + 4 * len; i += 4) {
    result.push(wasm2.__wbindgen_externrefs.get(mem.getUint32(i, true)));
  }
  wasm2.__externref_drop_slice(ptr, len);
  return result;
}
function getArrayU32FromWasm02(ptr, len) {
  ptr = ptr >>> 0;
  return getUint32ArrayMemory02().subarray(ptr / 4, ptr / 4 + len);
}
function getArrayU8FromWasm02(ptr, len) {
  ptr = ptr >>> 0;
  return getUint8ArrayMemory02().subarray(ptr / 1, ptr / 1 + len);
}
function getDataViewMemory02() {
  if (cachedDataViewMemory02 === null || cachedDataViewMemory02.buffer.detached === true || cachedDataViewMemory02.buffer.detached === void 0 && cachedDataViewMemory02.buffer !== wasm2.memory.buffer) {
    cachedDataViewMemory02 = new DataView(wasm2.memory.buffer);
  }
  return cachedDataViewMemory02;
}
function getFloat32ArrayMemory02() {
  if (cachedFloat32ArrayMemory02 === null || cachedFloat32ArrayMemory02.byteLength === 0) {
    cachedFloat32ArrayMemory02 = new Float32Array(wasm2.memory.buffer);
  }
  return cachedFloat32ArrayMemory02;
}
function getStringFromWasm02(ptr, len) {
  return decodeText2(ptr >>> 0, len);
}
function getUint32ArrayMemory02() {
  if (cachedUint32ArrayMemory02 === null || cachedUint32ArrayMemory02.byteLength === 0) {
    cachedUint32ArrayMemory02 = new Uint32Array(wasm2.memory.buffer);
  }
  return cachedUint32ArrayMemory02;
}
function getUint8ArrayMemory02() {
  if (cachedUint8ArrayMemory02 === null || cachedUint8ArrayMemory02.byteLength === 0) {
    cachedUint8ArrayMemory02 = new Uint8Array(wasm2.memory.buffer);
  }
  return cachedUint8ArrayMemory02;
}
function handleError2(f, args) {
  try {
    return f.apply(this, args);
  } catch (e) {
    const idx = addToExternrefTable02(e);
    wasm2.__wbindgen_exn_store(idx);
  }
}
function isLikeNone2(x) {
  return x === void 0 || x === null;
}
function makeMutClosure2(arg0, arg1, f) {
  const state = { a: arg0, b: arg1, cnt: 1 };
  const real = (...args) => {
    state.cnt++;
    const a = state.a;
    state.a = 0;
    try {
      return f(a, state.b, ...args);
    } finally {
      state.a = a;
      real._wbg_cb_unref();
    }
  };
  real._wbg_cb_unref = () => {
    if (--state.cnt === 0) {
      wasm2.__wbindgen_destroy_closure(state.a, state.b);
      state.a = 0;
      CLOSURE_DTORS2.unregister(state);
    }
  };
  CLOSURE_DTORS2.register(real, state, state);
  return real;
}
function passArray8ToWasm02(arg, malloc) {
  const ptr = malloc(arg.length * 1, 1) >>> 0;
  getUint8ArrayMemory02().set(arg, ptr / 1);
  WASM_VECTOR_LEN2 = arg.length;
  return ptr;
}
function passArrayJsValueToWasm02(array, malloc) {
  const ptr = malloc(array.length * 4, 4) >>> 0;
  for (let i = 0; i < array.length; i++) {
    const add = addToExternrefTable02(array[i]);
    getDataViewMemory02().setUint32(ptr + 4 * i, add, true);
  }
  WASM_VECTOR_LEN2 = array.length;
  return ptr;
}
function passStringToWasm02(arg, malloc, realloc) {
  if (realloc === void 0) {
    const buf = cachedTextEncoder2.encode(arg);
    const ptr2 = malloc(buf.length, 1) >>> 0;
    getUint8ArrayMemory02().subarray(ptr2, ptr2 + buf.length).set(buf);
    WASM_VECTOR_LEN2 = buf.length;
    return ptr2;
  }
  let len = arg.length;
  let ptr = malloc(len, 1) >>> 0;
  const mem = getUint8ArrayMemory02();
  let offset = 0;
  for (; offset < len; offset++) {
    const code = arg.charCodeAt(offset);
    if (code > 127) break;
    mem[ptr + offset] = code;
  }
  if (offset !== len) {
    if (offset !== 0) {
      arg = arg.slice(offset);
    }
    ptr = realloc(ptr, len, len = offset + arg.length * 3, 1) >>> 0;
    const view = getUint8ArrayMemory02().subarray(ptr + offset, ptr + len);
    const ret = cachedTextEncoder2.encodeInto(arg, view);
    offset += ret.written;
    ptr = realloc(ptr, len, offset, 1) >>> 0;
  }
  WASM_VECTOR_LEN2 = offset;
  return ptr;
}
function takeFromExternrefTable02(idx) {
  const value = wasm2.__wbindgen_externrefs.get(idx);
  wasm2.__externref_table_dealloc(idx);
  return value;
}
function decodeText2(ptr, len) {
  numBytesDecoded2 += len;
  if (numBytesDecoded2 >= MAX_SAFARI_DECODE_BYTES2) {
    cachedTextDecoder2 = new TextDecoder("utf-8", { ignoreBOM: true, fatal: true });
    cachedTextDecoder2.decode();
    numBytesDecoded2 = len;
  }
  return cachedTextDecoder2.decode(getUint8ArrayMemory02().subarray(ptr, ptr + len));
}
function __wbg_finalize_init2(instance, module) {
  wasmInstance2 = instance;
  wasm2 = instance.exports;
  wasmModule2 = module;
  cachedDataViewMemory02 = null;
  cachedFloat32ArrayMemory02 = null;
  cachedUint32ArrayMemory02 = null;
  cachedUint8ArrayMemory02 = null;
  wasm2.__wbindgen_start();
  return wasm2;
}
async function __wbg_load2(module, imports) {
  if (typeof Response === "function" && module instanceof Response) {
    if (typeof WebAssembly.instantiateStreaming === "function") {
      try {
        return await WebAssembly.instantiateStreaming(module, imports);
      } catch (e) {
        const validResponse = module.ok && expectedResponseType(module.type);
        if (validResponse && module.headers.get("Content-Type") !== "application/wasm") {
          console.warn("`WebAssembly.instantiateStreaming` failed because your server does not serve Wasm with `application/wasm` MIME type. Falling back to `WebAssembly.instantiate` which is slower. Original error:\n", e);
        } else {
          throw e;
        }
      }
    }
    const bytes = await module.arrayBuffer();
    return await WebAssembly.instantiate(bytes, imports);
  } else {
    const instance = await WebAssembly.instantiate(module, imports);
    if (instance instanceof WebAssembly.Instance) {
      return { instance, module };
    } else {
      return instance;
    }
  }
  function expectedResponseType(type) {
    switch (type) {
      case "basic":
      case "cors":
      case "default":
        return true;
    }
    return false;
  }
}
function initSync2(module) {
  if (wasm2 !== void 0) return wasm2;
  if (module !== void 0) {
    if (Object.getPrototypeOf(module) === Object.prototype) {
      ({ module } = module);
    } else {
      console.warn("using deprecated parameters for `initSync()`; pass a single object instead");
    }
  }
  const imports = __wbg_get_imports2();
  if (!(module instanceof WebAssembly.Module)) {
    module = new WebAssembly.Module(module);
  }
  const instance = new WebAssembly.Instance(module, imports);
  return __wbg_finalize_init2(instance, module);
}
async function __wbg_init2(module_or_path) {
  if (wasm2 !== void 0) return wasm2;
  if (module_or_path !== void 0) {
    if (Object.getPrototypeOf(module_or_path) === Object.prototype) {
      ({ module_or_path } = module_or_path);
    } else {
      console.warn("using deprecated parameters for the initialization function; pass a single object instead");
    }
  }
  if (module_or_path === void 0) {
    module_or_path = new URL("phonon_tts_bg.wasm", import.meta.url);
  }
  const imports = __wbg_get_imports2();
  if (typeof module_or_path === "string" || typeof Request === "function" && module_or_path instanceof Request || typeof URL === "function" && module_or_path instanceof URL) {
    module_or_path = fetch(module_or_path);
  }
  const { instance, module } = await __wbg_load2(await module_or_path, imports);
  return __wbg_finalize_init2(instance, module);
}
var Model2, Preparer2, ModelFinalization2, PreparerFinalization2, CLOSURE_DTORS2, cachedDataViewMemory02, cachedFloat32ArrayMemory02, cachedUint32ArrayMemory02, cachedUint8ArrayMemory02, cachedTextDecoder2, MAX_SAFARI_DECODE_BYTES2, numBytesDecoded2, cachedTextEncoder2, WASM_VECTOR_LEN2, wasmModule2, wasmInstance2, wasm2;
var init_phonon_tts2 = __esm({
  "node_modules/phonon-tts/wasm/phonon_tts.js"() {
    Model2 = class _Model {
      static __wrap(ptr) {
        const obj = Object.create(_Model.prototype);
        obj.__wbg_ptr = ptr;
        ModelFinalization2.register(obj, obj.__wbg_ptr, obj);
        return obj;
      }
      __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        ModelFinalization2.unregister(this);
        return ptr;
      }
      free() {
        const ptr = this.__destroy_into_raw();
        wasm2.__wbg_model_free(ptr, 0);
      }
      /**
       * Registers a voice from a safetensors file and returns its index for
       * `start_generation`. Either a precomputed KV cache (`embeddings_v2/`) or a voice
       * embedding (`emb`, `audio_prompt` or `speaker_wavs`), told apart by tensor name.
       * @param {Uint8Array} voice
       * @returns {number}
       */
      add_voice(voice) {
        const ptr0 = passArray8ToWasm02(voice, wasm2.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN2;
        const ret = wasm2.model_add_voice(this.__wbg_ptr, ptr0, len0);
        if (ret[2]) {
          throw takeFromExternrefTable02(ret[1]);
        }
        return ret[0] >>> 0;
      }
      /**
       * `"cpu"`: where this model runs.
       * @returns {string}
       */
      device() {
        let deferred2_0;
        let deferred2_1;
        try {
          const ret = wasm2.model_device(this.__wbg_ptr);
          var ptr1 = ret[0];
          var len1 = ret[1];
          if (ret[3]) {
            ptr1 = 0;
            len1 = 0;
            throw takeFromExternrefTable02(ret[2]);
          }
          deferred2_0 = ptr1;
          deferred2_1 = len1;
          return getStringFromWasm02(ptr1, len1);
        } finally {
          wasm2.__wbindgen_free(deferred2_0, deferred2_1, 1);
        }
      }
      /**
       * Kept for callers written when this module also ran on WebGPU, where a voice's prompt
       * was only recorded until flushed. The CPU has nothing queued: resolves at once.
       * @returns {Promise<any>}
       */
      flush() {
        const ret = wasm2.model_flush(this.__wbg_ptr);
        return ret;
      }
      /**
       * Samples in one 80 ms frame: `generation_step` returns whole frames.
       * @returns {number}
       */
      frame_size() {
        const ret = wasm2.model_frame_size(this.__wbg_ptr);
        if (ret[2]) {
          throw takeFromExternrefTable02(ret[1]);
        }
        return ret[0] >>> 0;
      }
      /**
       * Generates and decodes the next frame of the current chunk: a promise of mono PCM at
       * `sample_rate`, one `frame_size`-sample frame, or of `undefined` when the chunk is
       * finished.
       * @returns {Promise<any>}
       */
      generation_step() {
        const ret = wasm2.model_generation_step(this.__wbg_ptr);
        return ret;
      }
      /**
       * The languages the model was trained for, as listed in its config.
       * @returns {string[]}
       */
      languages() {
        const ret = wasm2.model_languages(this.__wbg_ptr);
        if (ret[3]) {
          throw takeFromExternrefTable02(ret[2]);
        }
        var v1 = getArrayJsValueFromWasm02(ret[0], ret[1]).slice();
        wasm2.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
      }
      /**
       * Loads a model. `model_weights` is a safetensors or GGUF checkpoint, `tokenizer_json`
       * the contents of the `tokenizer.json` for its vocabulary, and `config_json` its
       * `config.json`. All three are required.
       *
       * One thing a config cannot ask this build for: classifier-free guidance. Guidance is a
       * caller's option in `ptts::synth` (`SpeechOptions::cfg_coef`), not a field of the
       * config, and the browser build never turns it on, so `cfg_null_audio_empty` is inert.
       * A config with baked-in `voices` is refused: voices here come from files. Everything
       * else -- the flow LM and Mimi shapes, `lsd_decode_steps`, `eos_threshold`, `model_id`,
       * `speaker_mimi`, `conditioners` -- is honored.
       *
       * `quant` is `"f32"` or `"q8"`.
       *
       * `lang` is required: the language text is normalized as before it is
       * tokenized, one of `"en"`, `"fr"`, `"de"`, `"es"`, `"pt"`, `"ar"`, `"hi"`,
       * `"ko"`, `"pl"`, `"sv"`, `"fi"`, `"no"`, `"it"`, `"nl"`, `"ja"`, `"zh"`,
       * `"da"`, `"tr"`, or `"none"`
       * to hand text to the tokenizer as written. The spoken forms of `@`, `+`
       * and `=` differ per language, so there is nothing safe to default to.
       *
       * `rewrites` is optional and picks which word rewrites run on the
       * normalized text: `"default"` (numbers, currency, dashed-digits, emails,
       * urls, abbreviations, elongations), `"all"` (those and phones, times,
       * dates), `"none"`, or a comma-separated list of rule names. The rules
       * only read `"en"`, `"fr"`, `"de"`, `"es"` and `"pt"`.
       *
       * `conditions` is optional and sets the config's conditioners, each as `"NAME=VALUE"`,
       * e.g. `["duration_delta=0.5"]`. Those left out take their defaults.
       *
       * `device` must be `"cpu"`. WebGPU is not in this module: `phonon-tts` runs its own
       * engine for it, with a [`Preparer`] for the text and the voices.
       * @param {Uint8Array} model_weights
       * @param {Uint8Array} tokenizer_json
       * @param {Uint8Array} config_json
       * @param {string} quant
       * @param {string} lang
       * @param {string | null | undefined} rewrites
       * @param {string[] | null | undefined} conditions
       * @param {string} device
       * @returns {Promise<Model>}
       */
      static load(model_weights, tokenizer_json, config_json, quant, lang, rewrites, conditions, device) {
        const ptr0 = passArray8ToWasm02(model_weights, wasm2.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN2;
        const ptr1 = passArray8ToWasm02(tokenizer_json, wasm2.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN2;
        const ptr2 = passArray8ToWasm02(config_json, wasm2.__wbindgen_malloc);
        const len2 = WASM_VECTOR_LEN2;
        const ptr3 = passStringToWasm02(quant, wasm2.__wbindgen_malloc, wasm2.__wbindgen_realloc);
        const len3 = WASM_VECTOR_LEN2;
        const ptr4 = passStringToWasm02(lang, wasm2.__wbindgen_malloc, wasm2.__wbindgen_realloc);
        const len4 = WASM_VECTOR_LEN2;
        var ptr5 = isLikeNone2(rewrites) ? 0 : passStringToWasm02(rewrites, wasm2.__wbindgen_malloc, wasm2.__wbindgen_realloc);
        var len5 = WASM_VECTOR_LEN2;
        var ptr6 = isLikeNone2(conditions) ? 0 : passArrayJsValueToWasm02(conditions, wasm2.__wbindgen_malloc);
        var len6 = WASM_VECTOR_LEN2;
        const ptr7 = passStringToWasm02(device, wasm2.__wbindgen_malloc, wasm2.__wbindgen_realloc);
        const len7 = WASM_VECTOR_LEN2;
        const ret = wasm2.model_load(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, ptr5, len5, ptr6, len6, ptr7, len7);
        return ret;
      }
      /**
       * Prompts the model with the next chunk's text and returns its token count, or
       * `undefined` once every chunk has been generated.
       * @returns {number | undefined}
       */
      next_chunk() {
        const ret = wasm2.model_next_chunk(this.__wbg_ptr);
        if (ret[2]) {
          throw takeFromExternrefTable02(ret[1]);
        }
        return ret[0] === Number.MAX_SAFE_INTEGER ? void 0 : ret[0];
      }
      /**
       * @returns {number}
       */
      sample_rate() {
        const ret = wasm2.model_sample_rate(this.__wbg_ptr);
        if (ret[2]) {
          throw takeFromExternrefTable02(ret[1]);
        }
        return ret[0] >>> 0;
      }
      /**
       * Normalizes `text`, splits it into sentence-aligned chunks and tokenizes them. Returns
       * the number of chunks. Runs no model: call `next_chunk` to start the first one.
       * @param {number} voice_index
       * @param {string} text
       * @param {number} temperature
       * @param {bigint} seed
       * @returns {number}
       */
      start_generation(voice_index, text, temperature, seed) {
        const ptr0 = passStringToWasm02(text, wasm2.__wbindgen_malloc, wasm2.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN2;
        const ret = wasm2.model_start_generation(this.__wbg_ptr, voice_index, ptr0, len0, temperature, seed);
        if (ret[2]) {
          throw takeFromExternrefTable02(ret[1]);
        }
        return ret[0] >>> 0;
      }
      /**
       * Drops the generation in progress, if any. Called while a `generation_step` is pending,
       * it takes effect when that step returns: the step still delivers its frame, and the
       * next one reports the end.
       */
      stop_generation() {
        wasm2.model_stop_generation(this.__wbg_ptr);
      }
    };
    if (Symbol.dispose) Model2.prototype[Symbol.dispose] = Model2.prototype.free;
    Preparer2 = class {
      __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        PreparerFinalization2.unregister(this);
        return ptr;
      }
      free() {
        const ptr = this.__destroy_into_raw();
        wasm2.__wbg_preparer_free(ptr, 0);
      }
      /**
       * The vector every frame's input adds: the conditioners at their values, `d_model` long
       * (zeros for a checkpoint without conditioners).
       * @returns {Float32Array}
       */
      conditions() {
        const ret = wasm2.preparer_conditions(this.__wbg_ptr);
        var v1 = getArrayF32FromWasm02(ret[0], ret[1]).slice();
        wasm2.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
      }
      /**
       * Samples in one 80 ms frame.
       * @returns {number}
       */
      frame_size() {
        const ret = wasm2.preparer_frame_size(this.__wbg_ptr);
        return ret >>> 0;
      }
      /**
       * The languages the model was trained for, as listed in its config.
       * @returns {string[]}
       */
      languages() {
        const ret = wasm2.preparer_languages(this.__wbg_ptr);
        var v1 = getArrayJsValueFromWasm02(ret[0], ret[1]).slice();
        wasm2.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
      }
      /**
       * `tokenizer_json`, `config_json`, `lang`, `rewrites` and `conditions` as for
       * [`Model::load`]; `tensors` a safetensors file with the conditioner tensors.
       * @param {Uint8Array} tokenizer_json
       * @param {Uint8Array} config_json
       * @param {Uint8Array} tensors
       * @param {string} lang
       * @param {string | null} [rewrites]
       * @param {string[] | null} [conditions]
       */
      constructor(tokenizer_json, config_json, tensors, lang, rewrites, conditions) {
        const ptr0 = passArray8ToWasm02(tokenizer_json, wasm2.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN2;
        const ptr1 = passArray8ToWasm02(config_json, wasm2.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN2;
        const ptr2 = passArray8ToWasm02(tensors, wasm2.__wbindgen_malloc);
        const len2 = WASM_VECTOR_LEN2;
        const ptr3 = passStringToWasm02(lang, wasm2.__wbindgen_malloc, wasm2.__wbindgen_realloc);
        const len3 = WASM_VECTOR_LEN2;
        var ptr4 = isLikeNone2(rewrites) ? 0 : passStringToWasm02(rewrites, wasm2.__wbindgen_malloc, wasm2.__wbindgen_realloc);
        var len4 = WASM_VECTOR_LEN2;
        var ptr5 = isLikeNone2(conditions) ? 0 : passArrayJsValueToWasm02(conditions, wasm2.__wbindgen_malloc);
        var len5 = WASM_VECTOR_LEN2;
        const ret = wasm2.preparer_new(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, ptr5, len5);
        if (ret[2]) {
          throw takeFromExternrefTable02(ret[1]);
        }
        this.__wbg_ptr = ret[0];
        PreparerFinalization2.register(this, this.__wbg_ptr, this);
        return this;
      }
      /**
       * `text` as the model is prompted with it: an array of chunks, each
       * `{ tokens: Uint32Array, framesAfterEos, frameBudget }`.
       * @param {string} text
       * @returns {Array<any>}
       */
      plan(text) {
        const ptr0 = passStringToWasm02(text, wasm2.__wbindgen_malloc, wasm2.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN2;
        const ret = wasm2.preparer_plan(this.__wbg_ptr, ptr0, len0);
        if (ret[2]) {
          throw takeFromExternrefTable02(ret[1]);
        }
        return takeFromExternrefTable02(ret[0]);
      }
      /**
       * @returns {number}
       */
      sample_rate() {
        const ret = wasm2.preparer_sample_rate(this.__wbg_ptr);
        return ret >>> 0;
      }
      /**
       * A voice file's prompt: `{ kind: 'rows', frames, rows }`, the rows the flow LM is
       * prompted with (`[frames, d_model]`, for an `emb` voice or `speaker_wavs` latents through
       * the speaker projection), or `{ kind: 'kv', frames, k, v }` for a voice stored as the KV
       * cache (`embeddings_v2/`): one `[frames, heads * head_dim]` array per layer in `k` and `v`.
       * @param {Uint8Array} bytes
       * @returns {object}
       */
      voice(bytes) {
        const ptr0 = passArray8ToWasm02(bytes, wasm2.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN2;
        const ret = wasm2.preparer_voice(this.__wbg_ptr, ptr0, len0);
        if (ret[2]) {
          throw takeFromExternrefTable02(ret[1]);
        }
        return takeFromExternrefTable02(ret[0]);
      }
    };
    if (Symbol.dispose) Preparer2.prototype[Symbol.dispose] = Preparer2.prototype.free;
    ModelFinalization2 = typeof FinalizationRegistry === "undefined" ? { register: () => {
    }, unregister: () => {
    } } : new FinalizationRegistry((ptr) => wasm2.__wbg_model_free(ptr, 1));
    PreparerFinalization2 = typeof FinalizationRegistry === "undefined" ? { register: () => {
    }, unregister: () => {
    } } : new FinalizationRegistry((ptr) => wasm2.__wbg_preparer_free(ptr, 1));
    CLOSURE_DTORS2 = typeof FinalizationRegistry === "undefined" ? { register: () => {
    }, unregister: () => {
    } } : new FinalizationRegistry((state) => wasm2.__wbindgen_destroy_closure(state.a, state.b));
    cachedDataViewMemory02 = null;
    cachedFloat32ArrayMemory02 = null;
    cachedUint32ArrayMemory02 = null;
    cachedUint8ArrayMemory02 = null;
    cachedTextDecoder2 = new TextDecoder("utf-8", { ignoreBOM: true, fatal: true });
    cachedTextDecoder2.decode();
    MAX_SAFARI_DECODE_BYTES2 = 2146435072;
    numBytesDecoded2 = 0;
    cachedTextEncoder2 = new TextEncoder();
    if (!("encodeInto" in cachedTextEncoder2)) {
      cachedTextEncoder2.encodeInto = function(arg, view) {
        const buf = cachedTextEncoder2.encode(arg);
        view.set(buf);
        return {
          read: arg.length,
          written: buf.length
        };
      };
    }
    WASM_VECTOR_LEN2 = 0;
  }
});

// node_modules/phonon-tts/worker.js
var worker_exports = {};
function moduleFor(relaxedUrl, simdUrl, simdDefault) {
  if (RELAXED_SIMD) return relaxedUrl ? { module_or_path: relaxedUrl } : void 0;
  return { module_or_path: simdUrl ?? simdDefault };
}
async function loadWasm(options) {
  const choice = chooseThreads({
    requested: options.threads,
    isolated: self.crossOriginIsolated === true,
    hardwareConcurrency: navigator.hardwareConcurrency
  });
  let reason = choice.reason;
  if (choice.threads > 1) {
    try {
      const wasm4 = await Promise.resolve().then(() => (init_phonon_tts(), phonon_tts_exports));
      await wasm4.default(
        moduleFor(
          options.threadsWasmUrl,
          options.threadsSimdWasmUrl,
          new URL("./wasm-threads/phonon_tts_simd_bg.wasm", import.meta.url)
        )
      );
      const workers = choice.threads - 1;
      await wasm4.initThreadPool(workers);
      return { wasm: wasm4, threads: wasm4.start_cpu_pool(workers), reason };
    } catch (e) {
      reason = `threads failed to start: ${e instanceof Error ? e.message : e}`;
    }
  }
  return { wasm: await loadSingleThreaded(options), threads: 1, reason };
}
async function loadSingleThreaded(options) {
  const wasm4 = await Promise.resolve().then(() => (init_phonon_tts2(), phonon_tts_exports2));
  try {
    await wasm4.default(
      moduleFor(options.wasmUrl, options.simdWasmUrl, new URL("./wasm/phonon_tts_simd_bg.wasm", import.meta.url))
    );
  } catch (e) {
    if (e instanceof WebAssembly.CompileError) {
      throw new Error(
        `this browser cannot run phonon-tts: it needs WebAssembly SIMD (${e.message})`
      );
    }
    throw e;
  }
  return wasm4;
}
async function webGpuAdapter() {
  try {
    const adapter = await navigator.gpu?.requestAdapter({ powerPreference: "high-performance" });
    if (!adapter) return { hasWebGpu: false };
    return { hasWebGpu: true, adapter, fallbackAdapter: Boolean(adapter.info?.isFallbackAdapter ?? adapter.isFallbackAdapter) };
  } catch {
    return { hasWebGpu: false };
  }
}
async function handleInit(id, options) {
  settings = options;
  const { model: spec, quant } = options;
  const wantsGpu = options.device === "webgpu" || options.device === "auto";
  const gpu = wantsGpu ? await webGpuAdapter() : { hasWebGpu: false };
  let choice = chooseDevice({ requested: options.device, quant, hasWebGpu: gpu.hasWebGpu, fallbackAdapter: gpu.fallbackAdapter });
  if (choice.device === "webgpu" && !gpu.hasWebGpu) throw new Error("this browser offers no WebGPU adapter");
  const weightsUrl = spec.weights[quant];
  if (!weightsUrl) throw new Error(`this model has no '${quant}' weights`);
  const progress = (file2) => (p) => post({ type: "progress", id, file: file2, ...p });
  const pending = {};
  const file = (name, url) => pending[name] ??= download(url, progress(name));
  const weights = () => file("weights", weightsUrl);
  const tokenizer = () => file("tokenizer", spec.tokenizer);
  const config = () => file("config", spec.config);
  if (choice.device === "webgpu") {
    const cfg = parseConfig((await config()).bytes);
    const settled = settleDevice({ requested: options.device, choice, unsupported: unsupportedConfig(cfg) });
    if ("error" in settled) throw new Error(settled.error);
    if (settled.warning) console.warn(`[phonon-tts] ${settled.warning}`);
    choice = settled;
  }
  if (choice.device === "webgpu") {
    let info = null;
    try {
      info = await initGpu(options, gpu.adapter, { weights, tokenizer, config }, choice.reason);
    } catch (e) {
      if (options.device === "webgpu") throw e;
      const why = `WebGPU failed to start: ${e instanceof Error ? e.message : e}`;
      console.warn(`[phonon-tts] ${why}; generating on the CPU instead`);
      choice = { device: "cpu", reason: why };
      model = null;
    }
    if (info) {
      await preloadVoices(options, progress);
      return info;
    }
  }
  const { wasm: wasm4, threads, reason: threadsReason } = await loadWasm(options);
  const files = await Promise.all([weights(), tokenizer(), config()]);
  const [w, t, c] = files.map((f) => f.bytes);
  model = await wasm4.Model.load(w, t, c, quant, options.lang, options.rewrites, options.conditions, "cpu");
  frameSize = model.frame_size();
  for (const f of files) f.keep();
  await preloadVoices(options, progress);
  return {
    sampleRate: model.sample_rate(),
    features: wasm4.cpu_features(),
    device: "cpu",
    languages: model.languages(),
    deviceReason: choice.reason,
    threads,
    threadsReason
  };
}
async function preloadVoices(options, progress) {
  for (const name of options.preload) await voiceIndex(name, progress(`voice:${name}`));
}
function parseConfig(bytes) {
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch (e) {
    throw new Error(`cannot parse config.json: ${e instanceof Error ? e.message : e}`);
  }
}
async function initGpu(options, adapter, files, deviceReason) {
  const wasm4 = await loadSingleThreaded(options);
  const reductions = chooseReductions(adapter);
  const device = await adapter.requestDevice({ requiredFeatures: reductions.subgroups ? ["subgroups"] : [] });
  device.lost.then((info) => {
    if (info.reason !== "destroyed") console.error(`[phonon-tts] the WebGPU device was lost: ${info.message}`);
  });
  let preparer = null;
  try {
    const all = await Promise.all([files.weights(), files.tokenizer(), files.config()]);
    const [weights, tokenizer, config] = all.map((f) => f.bytes);
    if (!isGguf(weights)) throw new Error("WebGPU needs q8 weights in a GGUF file");
    const prefix = "flow_lm.condition_provider.conditioners.";
    const tensors = safetensorsOf(parseGguf(weights), [prefix], [`${prefix}transcript_in_segment.`]);
    preparer = new wasm4.Preparer(tokenizer, config, tensors, options.lang, options.rewrites, options.conditions);
    device.pushErrorScope("validation");
    const engine = await GpuEngine.create(device, {
      gguf: weights,
      config: parseConfig(config),
      conditions: new Float32Array(preparer.conditions()),
      subgroups: reductions.subgroups
    });
    const error = await device.popErrorScope();
    if (error) throw new Error(`WebGPU rejected the engine: ${error.message}`);
    const info = {
      sampleRate: preparer.sample_rate(),
      features: wasm4.cpu_features(),
      device: "webgpu",
      languages: preparer.languages(),
      deviceReason,
      threads: 1,
      threadsReason: "generation runs on the GPU"
    };
    model = { gpu: true, preparer, engine, device };
    frameSize = preparer.frame_size();
    for (const f of all) f.keep();
    return info;
  } catch (e) {
    preparer?.free();
    device.destroy();
    throw e;
  }
}
async function download(url, onProgress) {
  let cached = false;
  const bytes = await fetchBytes(url, {
    cache: settings.cache,
    write: false,
    onProgress: (p) => {
      cached = p.cached;
      onProgress?.(p);
    }
  });
  const keep = () => {
    if (!settings.cache || cached) return;
    const buffer = bytes.byteLength === bytes.buffer.byteLength ? bytes.buffer : bytes.slice().buffer;
    post({ type: "store", url, bytes: buffer }, [buffer]);
  };
  return { bytes, keep };
}
function voiceIndex(name, onProgress) {
  let entry = voices.get(name);
  if (entry === void 0) {
    const url = settings.model.voices[name];
    if (!url) {
      const known = [.../* @__PURE__ */ new Set([...Object.keys(settings.model.voices), ...voices.keys()])];
      return Promise.reject(new Error(`unknown voice '${name}'; known: ${known.join(", ")}`));
    }
    entry = download(url, onProgress).then(async ({ bytes, keep }) => {
      const index = await registerVoice(bytes);
      keep();
      return index;
    }).catch((e) => {
      voices.delete(name);
      throw e;
    });
    voices.set(name, entry);
  }
  return Promise.resolve(entry);
}
async function handleAddVoice(name, source) {
  const { bytes, keep } = typeof source === "string" ? await download(source) : { bytes: new Uint8Array(source), keep() {
  } };
  const index = registerVoice(bytes);
  voices.set(name, index);
  try {
    await index;
    keep();
  } catch (e) {
    voices.delete(name);
    throw e;
  }
}
async function registerVoice(bytes) {
  if (model.gpu) return model.engine.addVoice(model.preparer.voice(bytes));
  const index = model.add_voice(bytes);
  await model.flush();
  return index;
}
async function handleGenerate(id, request) {
  return model.gpu ? generateGpu(id, request) : generateCpu(id, request);
}
function newStats(chunks) {
  return { chunks, tokens: 0, frames: 0, samples: 0, promptMs: 0, stepMs: { avg: 0, min: 0, max: 0 }, firstAudioMs: null, totalMs: 0, cancelled: false };
}
function stepTimer(stats) {
  let total = 0;
  let min = Infinity;
  return {
    add(ms, frames) {
      const dt = ms / frames;
      total += ms;
      min = Math.min(min, dt);
      stats.stepMs.max = Math.max(stats.stepMs.max, dt);
    },
    finish() {
      if (stats.frames > 0) {
        stats.stepMs.avg = total / stats.frames;
        stats.stepMs.min = min;
      }
    }
  };
}
async function generateGpu(id, { text, voice, temperature, seed }) {
  const index = await voiceIndex(voice);
  const t0 = performance.now();
  const chunks = model.preparer.plan(text);
  const stats = newStats(chunks.length);
  const timer = stepTimer(stats);
  const base = seed32(seed);
  try {
    for (let i = 0; i < chunks.length; i++) {
      if (cancelled.has(id)) {
        stats.cancelled = true;
        break;
      }
      const chunk = chunks[i];
      stats.tokens += chunk.tokens.length;
      let last = performance.now();
      const result = await model.engine.speakChunk(chunk, {
        voice: index,
        // Each chunk's noise from its own seed, so a seed still fixes the whole text.
        seed: (base ^ Math.imul(i + 1, 2654435769)) >>> 0,
        temperature,
        cancelled: () => cancelled.has(id),
        onAudio: (pcm) => {
          const now = performance.now();
          const frames = Math.max(1, Math.round(pcm.length / frameSize));
          timer.add(now - last, frames);
          last = now;
          stats.frames += frames;
          stats.samples += pcm.length;
          stats.firstAudioMs ??= now - t0;
          post({ type: "chunk", id, pcm }, [pcm.buffer]);
        }
      });
      if (result.cancelled) {
        stats.cancelled = true;
        break;
      }
    }
  } finally {
    cancelled.delete(id);
  }
  timer.finish();
  stats.totalMs = performance.now() - t0;
  return stats;
}
async function generateCpu(id, { text, voice, temperature, seed }) {
  const index = await voiceIndex(voice);
  const t0 = performance.now();
  const chunks = model.start_generation(index, text, temperature, seed);
  const stats = newStats(chunks);
  const timer = stepTimer(stats);
  try {
    outer: for (; ; ) {
      if (cancelled.has(id)) {
        stats.cancelled = true;
        break;
      }
      const p0 = performance.now();
      const tokens = model.next_chunk();
      if (tokens === void 0) break;
      stats.tokens += tokens;
      stats.promptMs += performance.now() - p0;
      for (; ; ) {
        if (cancelled.has(id)) {
          stats.cancelled = true;
          break outer;
        }
        const s0 = performance.now();
        const pcm = await model.generation_step();
        if (pcm === void 0) break;
        const frames = Math.max(1, Math.round(pcm.length / frameSize));
        timer.add(performance.now() - s0, frames);
        stats.frames += frames;
        stats.samples += pcm.length;
        stats.firstAudioMs ??= performance.now() - t0;
        post({ type: "chunk", id, pcm }, [pcm.buffer]);
        await yieldToEventLoop();
      }
    }
  } finally {
    try {
      model.stop_generation();
    } catch {
    }
    cancelled.delete(id);
  }
  timer.finish();
  stats.totalMs = performance.now() - t0;
  return stats;
}
var model, frameSize, settings, voices, cancelled, post, channel, yieldQueue, yieldToEventLoop, RELAXED_SIMD;
var init_worker = __esm({
  "node_modules/phonon-tts/worker.js"() {
    init_fetch();
    init_device();
    init_threads();
    init_simd();
    init_engine();
    init_gguf();
    init_support();
    model = null;
    frameSize = 0;
    settings = null;
    voices = /* @__PURE__ */ new Map();
    cancelled = /* @__PURE__ */ new Set();
    post = (message, transfer = []) => self.postMessage(message, transfer);
    channel = new MessageChannel();
    yieldQueue = [];
    channel.port1.onmessage = () => yieldQueue.shift()?.();
    yieldToEventLoop = () => new Promise((resolve) => {
      yieldQueue.push(resolve);
      channel.port2.postMessage(null);
    });
    RELAXED_SIMD = hasRelaxedSimd();
    self.onmessage = async ({ data }) => {
      const { type, id } = data;
      if (type === "cancel") {
        cancelled.add(id);
        return;
      }
      try {
        let value;
        if (type === "init") value = await handleInit(id, data.options);
        else if (type === "add_voice") value = await handleAddVoice(data.name, data.source);
        else if (type === "generate") value = await handleGenerate(id, data);
        else throw new Error(`unknown message type '${type}'`);
        post({ type: "result", id, value });
      } catch (e) {
        post({ type: "error", id, message: e instanceof Error ? e.message : String(e) });
      }
    };
  }
});

// node_modules/phonon-tts/hub.js
init_fetch();
var HUB = "https://huggingface.co";
var DEFAULT_MODEL = "hf://gradium/phonon-31m-en@92741c5b07d085ff840e26fea8ce43110b87852f";
var WEIGHTS = {
  q8: ["model.q8.gguf", "model.safetensors"],
  f32: ["model.safetensors", "model.q8.gguf"]
};
var VOICE_DIRS = ["voices", "embeddings"];
var DEFAULT_VOICE_FILE = "default-voice.safetensors";
function parseHubModel(source) {
  const match = /^hf:\/\/([\w.-]+\/[\w.-]+)(?:@(\S+))?$/.exec(source);
  if (!match) {
    throw new TypeError(
      `model must be a ModelSpec or a Hugging Face repo, 'hf://owner/name' or 'hf://owner/name@revision'; got ${JSON.stringify(source)}. A browser cannot list a folder URL, so a model served elsewhere needs a ModelSpec.`
    );
  }
  return { repo: match[1], revision: match[2] ?? "main" };
}
async function resolveHubModel(source, { cache = true } = {}) {
  const { repo, revision } = parseHubModel(source);
  const api = `${HUB}/api/models/${repo}/revision/${encodeURIComponent(revision)}`;
  const store = cache ? await openCache() : null;
  let response;
  try {
    response = await fetch(api);
  } catch (e) {
    response = await store?.match(api).catch(() => void 0);
    if (!response) {
      throw new Error(`cannot reach the Hugging Face Hub to look up ${source}: ${e.message}`);
    }
  }
  if (response.status >= 500 || response.status === 429) {
    response = await store?.match(api).catch(() => void 0) ?? response;
  }
  if (response.status === 404 && response.headers.get("x-error-code") === "RevisionNotFound") {
    throw new Error(`${repo} has no revision '${revision}'`);
  }
  const info = response.ok ? await response.json().catch(() => {
    throw new Error(`cannot look up ${source}: the Hub's answer is not JSON`);
  }) : null;
  if ([401, 403, 404].includes(response.status) || info?.gated) {
    throw new Error(
      `cannot load ${source}: the repo is missing, private or gated, and the browser can only load public repos`
    );
  }
  if (!response.ok) throw new Error(`cannot look up ${source}: HTTP ${response.status}`);
  const files = new Set((info.siblings ?? []).map((s) => s.rfilename));
  const url = (file) => `${HUB}/${repo}/resolve/${info.sha}/${file.split("/").map(encodeURIComponent).join("/")}`;
  const weights = {};
  for (const [quant, names2] of Object.entries(WEIGHTS)) {
    const found = names2.find((name) => files.has(name));
    if (found) weights[quant] = url(found);
  }
  const missing = ["config.json", "tokenizer.json"].filter((name) => !files.has(name));
  if (!weights.q8) missing.push(`weights (${WEIGHTS.q8.join(" or ")})`);
  if (missing.length > 0) {
    throw new Error(`${source} at ${info.sha} has no ${missing.join(", ")}`);
  }
  const voiceFiles = /* @__PURE__ */ new Map();
  for (const dir of VOICE_DIRS) {
    for (const file of files) {
      if (!file.startsWith(`${dir}/`) || !file.endsWith(".safetensors")) continue;
      const name = file.slice(dir.length + 1, -".safetensors".length);
      if (name && !name.includes("/") && !voiceFiles.has(name)) voiceFiles.set(name, file);
    }
  }
  if (!voiceFiles.has("default") && files.has(DEFAULT_VOICE_FILE)) {
    voiceFiles.set("default", DEFAULT_VOICE_FILE);
  }
  await store?.put(api, new Response(JSON.stringify(info))).catch(() => {
  });
  const names = [...voiceFiles.keys()].sort();
  const defaultVoice2 = voiceFiles.has("default") ? "default" : names[0];
  return {
    weights,
    tokenizer: url("tokenizer.json"),
    config: url("config.json"),
    voices: Object.fromEntries(names.map((name) => [name, url(voiceFiles.get(name))])),
    ...defaultVoice2 ? { defaultVoice: defaultVoice2 } : {}
  };
}

// node_modules/phonon-tts/wav.js
function encodeWav(pcm, sampleRate) {
  const dataSize = pcm.length * 2;
  const view = new DataView(new ArrayBuffer(44 + dataSize));
  const ascii = (offset, s) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };
  ascii(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, "data");
  view.setUint32(40, dataSize, true);
  for (let i = 0; i < pcm.length; i++) {
    view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, pcm[i])) * 32767, true);
  }
  return new Blob([view.buffer], { type: "audio/wav" });
}
function concatPcm(chunks) {
  const out = new Float32Array(chunks.reduce((n, c) => n + c.length, 0));
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

// node_modules/phonon-tts/index.js
init_fetch();
var LANGS = [
  "en",
  "fr",
  "de",
  "es",
  "pt",
  "ar",
  "hi",
  "ko",
  "pl",
  "sv",
  "fi",
  "no",
  "it",
  "nl",
  "ja",
  "zh",
  "da",
  "tr",
  "none"
];
var RULES = [
  "numbers",
  "currency",
  "dashed-digits",
  "emails",
  "urls",
  "abbreviations",
  "elongations",
  "phones",
  "times",
  "dates"
];
var WHOLE_RULES = ["default", "all", "none", "off"];
var DEFAULT_SEED = 4242424242424242n;
var PhononTTS = class _PhononTTS {
  #worker;
  #nextId = 0;
  /** Request id -> handlers for its replies. */
  #pending = /* @__PURE__ */ new Map();
  /** Tail of the generation queue: the worker runs one generation at a time. */
  #queue = Promise.resolve();
  #voices;
  #defaultVoice;
  #disposed = false;
  /** Why the instance stopped, when it was not `dispose()`: the worker's crash. */
  #failure = null;
  /** Samples per second of the audio this model produces (24000 for Phonon). */
  sampleRate;
  /** SIMD features the wasm module was built with, e.g. `{ simd128: true }`. */
  features;
  /** Where generation runs: `'webgpu'` or `'cpu'`. */
  device;
  /** Why `device` is what it is, e.g. `'default'` or `'requested'`. */
  deviceReason;
  /** CPU threads generation runs on, counting the worker that owns the model. */
  threads;
  /** Why `threads` is what it is, e.g. `'default'` or `'the page is not cross-origin isolated'`. */
  threadsReason;
  /** The languages the model was trained for, as listed in its config. */
  languages;
  /**
   * Download (or read from cache) a checkpoint and start it in a worker.
   *
   * @param {import('./index.js').LoadOptions} options
   * @returns {Promise<PhononTTS>}
   */
  static async load(options) {
    const {
      lang,
      rewrites,
      conditions,
      quant = "q8",
      model: model3 = DEFAULT_MODEL,
      voices: voices3,
      cache = true,
      onProgress,
      workerUrl,
      wasmUrl,
      threadsWasmUrl,
      simdWasmUrl,
      threadsSimdWasmUrl,
      threads = "auto",
      device
    } = options ?? {};
    if (!LANGS.includes(lang)) {
      throw new TypeError(`lang is required: one of ${LANGS.map((l) => `'${l}'`).join(", ")}`);
    }
    if (quant !== "f32" && quant !== "q8") {
      throw new TypeError(`quant must be 'f32' or 'q8', got '${quant}'`);
    }
    if (device !== void 0 && device !== "auto" && device !== "webgpu" && device !== "cpu") {
      throw new TypeError(`device must be 'auto', 'webgpu' or 'cpu', got ${JSON.stringify(device)}`);
    }
    if (device === "webgpu" && quant !== "q8") {
      throw new TypeError("device 'webgpu' needs quant 'q8': f32 weights cannot be quantized on the GPU");
    }
    if (threads !== "auto" && !(Number.isInteger(threads) && threads >= 1)) {
      throw new TypeError(`threads must be 'auto' or a positive integer, got ${JSON.stringify(threads)}`);
    }
    if (rewrites !== void 0) {
      if (typeof rewrites !== "string") throw new TypeError("rewrites must be a string");
      const value = rewrites.trim().toLowerCase();
      const unknown = WHOLE_RULES.includes(value) ? [] : value.split(",").map((r) => r.trim()).filter((r) => !RULES.includes(r));
      if (unknown.length > 0) {
        throw new TypeError(
          `unknown rewrite rule(s) ${unknown.map((r) => `'${r}'`).join(", ")}: expected ${WHOLE_RULES.map((r) => `'${r}'`).join(", ")}, or ${RULES.map((r) => `'${r}'`).join(", ")}`
        );
      }
    }
    const isPlain = typeof conditions === "object" && conditions !== null && !Array.isArray(conditions);
    if (conditions !== void 0 && !isPlain) {
      throw new TypeError("conditions must be an object of name to value, e.g. { duration_delta: 0.5 }");
    }
    const conditionList = Object.entries(conditions ?? {}).map(([name, value]) => {
      if (typeof value !== "string" && !Number.isFinite(value)) {
        throw new TypeError(`condition '${name}' must be a string or a finite number`);
      }
      return `${name}=${value}`;
    });
    const spec = typeof model3 === "string" ? await resolveHubModel(model3, { cache }) : model3;
    if (typeof spec !== "object" || spec === null || Array.isArray(spec)) {
      throw new TypeError(
        "model must say where the checkpoint's files are, e.g. { weights: { q8: '/model/model.q8.gguf' }, tokenizer: '/model/tokenizer.json', config: '/model/config.json', voices: { Freya: '/model/voices/Freya.safetensors' } }, or name a Hugging Face repo, 'hf://owner/name'. Leave it out for the default model."
      );
    }
    if (!isUrl(spec.tokenizer)) {
      throw new TypeError("model.tokenizer is required: the URL of the checkpoint's tokenizer.json");
    }
    if (!isUrl(spec.config) || String(spec.config).length === 0) {
      throw new TypeError("model.config is required: the URL of the checkpoint's config.json");
    }
    if (!isUrl(spec.weights?.[quant])) {
      throw new TypeError(`model has no '${quant}' weights: set model.weights.${quant}, or pick another quant`);
    }
    const defaultVoice2 = spec.defaultVoice ?? Object.keys(spec.voices ?? {})[0];
    const preload = voices3 ?? (defaultVoice2 ? [defaultVoice2] : []);
    const worker = workerUrl ? new Worker(workerUrl, { type: "module" }) : new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
    const tts2 = new _PhononTTS(worker, spec, defaultVoice2);
    try {
      const reply = await tts2.#request(
        {
          type: "init",
          options: {
            lang,
            rewrites,
            conditions: conditionList,
            quant,
            model: resolveModel(spec),
            preload,
            cache,
            wasmUrl: wasmUrl ? resolveUrl(wasmUrl) : void 0,
            threadsWasmUrl: threadsWasmUrl ? resolveUrl(threadsWasmUrl) : void 0,
            simdWasmUrl: simdWasmUrl ? resolveUrl(simdWasmUrl) : void 0,
            threadsSimdWasmUrl: threadsSimdWasmUrl ? resolveUrl(threadsSimdWasmUrl) : void 0,
            threads,
            device
          }
        },
        { onProgress }
      );
      tts2.sampleRate = reply.sampleRate;
      tts2.features = reply.features;
      tts2.device = reply.device;
      tts2.languages = reply.languages;
      if (lang !== "none" && tts2.languages.length && !tts2.languages.includes(lang)) {
        console.warn(
          `[phonon-tts] text is normalized as ${lang}, but the model was trained for ${tts2.languages.join(", ")}`
        );
      }
      tts2.deviceReason = reply.deviceReason;
      tts2.threads = reply.threads;
      tts2.threadsReason = reply.threadsReason;
      return tts2;
    } catch (e) {
      tts2.dispose();
      throw e;
    }
  }
  /** @private Use `PhononTTS.load`. */
  constructor(worker, model3, defaultVoice2) {
    this.#worker = worker;
    this.#voices = new Set(Object.keys(model3.voices ?? {}));
    this.#defaultVoice = defaultVoice2;
    worker.onmessage = ({ data }) => {
      if (data.type === "store") return void storeBytes(data.url, data.bytes);
      this.#pending.get(data.id)?.[data.type]?.(data);
    };
    worker.onerror = (e) => {
      e.preventDefault?.();
      const error = new Error(`phonon-tts worker failed: ${e.message || "could not start"}`);
      this.#disposed = true;
      this.#failure = error;
      worker.terminate();
      this.#failAll(error);
    };
  }
  /** Names of the voices this model can speak with: bundled ones and any added. */
  get voices() {
    return [...this.#voices];
  }
  /**
   * Register a voice under `name`, from a URL or from the bytes of a voice `.safetensors`
   * file: a precomputed embedding (`emb`) or the KV-cache format of `embeddings_v2/`.
   *
   * @param {string} name
   * @param {string | URL | ArrayBuffer | Uint8Array | Blob} source
   */
  addVoice(name, source) {
    const added = this.#queue.then(() => this.#addVoiceNow(name, source));
    this.#queue = added.catch(() => {
    });
    return added;
  }
  async #addVoiceNow(name, source) {
    let payload;
    const transfer = [];
    if (typeof source === "string" || source instanceof URL) {
      payload = resolveUrl(source);
    } else {
      const bytes = source instanceof Blob ? await source.arrayBuffer() : source;
      payload = bytes instanceof ArrayBuffer ? bytes.slice(0) : bytes.slice().buffer;
      transfer.push(payload);
    }
    await this.#request({ type: "add_voice", name, source: payload }, { transfer });
    this.#voices.add(name);
  }
  /**
   * Speak `text`, yielding audio as it is generated: mono `Float32Array`s at `sampleRate`,
   * 80 ms each. Long text is split at sentence boundaries and spoken chunk by chunk.
   *
   * @param {string} text
   * @param {import('./index.js').SpeechOptions} [options]
   * @returns {import('./index.js').SpeechStream}
   */
  stream(text, options = {}) {
    const { voice = this.#defaultVoice, temperature = 0.3, signal } = options;
    const seed = toSeed(options.seed ?? DEFAULT_SEED);
    const id = this.#nextId++;
    const buffered = [];
    let waiting = null;
    let finished = false;
    let failure = null;
    let started = false;
    let cancelled2 = false;
    let resolveDone, rejectDone;
    const done = new Promise((res, rej) => (resolveDone = res, rejectDone = rej));
    done.catch(() => {
    });
    const wake = () => {
      const w = waiting;
      waiting = null;
      w?.();
    };
    const finish2 = (err, stats) => {
      if (finished) return;
      finished = true;
      failure = err;
      signal?.removeEventListener("abort", cancel);
      err ? rejectDone(err) : resolveDone(stats);
      wake();
    };
    const cancel = () => {
      buffered.length = 0;
      if (finished || cancelled2) return;
      cancelled2 = true;
      if (started) this.#worker.postMessage({ type: "cancel", id });
      else finish2(null, { cancelled: true });
    };
    if (signal?.aborted) cancel();
    else signal?.addEventListener("abort", cancel, { once: true });
    const handlers = {
      chunk: ({ pcm }) => {
        if (cancelled2) return;
        buffered.push(pcm);
        wake();
      },
      result: ({ value }) => {
        this.#pending.delete(id);
        finish2(null, value);
      },
      error: ({ message }) => {
        this.#pending.delete(id);
        finish2(new Error(message));
      }
    };
    const run = () => new Promise((settled) => {
      done.then(settled, settled);
      if (finished || this.#disposed) return finish2(this.#disposed ? this.#endError() : null, { cancelled: true });
      started = true;
      this.#pending.set(id, handlers);
      this.#worker.postMessage({ type: "generate", id, text, voice, temperature, seed });
    });
    this.#queue = this.#queue.then(run, run);
    const stream = {
      sampleRate: this.sampleRate,
      done,
      cancel,
      async *[Symbol.asyncIterator]() {
        try {
          for (; ; ) {
            if (buffered.length) yield buffered.shift();
            else if (finished) break;
            else await new Promise((w) => waiting = w);
          }
          if (failure) throw failure;
        } finally {
          cancel();
        }
      }
    };
    return stream;
  }
  /**
   * Speak `text` and return the whole waveform once it is done.
   *
   * @param {string} text
   * @param {import('./index.js').SpeechOptions} [options]
   * @returns {Promise<Float32Array>}
   */
  async synth(text, options) {
    const chunks = [];
    for await (const pcm of this.stream(text, options)) chunks.push(pcm);
    return concatPcm(chunks);
  }
  /**
   * Speak `text` and return it as a 16-bit mono WAV file.
   *
   * @param {string} text
   * @param {import('./index.js').SpeechOptions} [options]
   * @returns {Promise<Blob>}
   */
  async synthWav(text, options) {
    return encodeWav(await this.synth(text, options), this.sampleRate);
  }
  /** Stop the worker and free the model. Every pending request fails. */
  dispose() {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#worker.terminate();
    this.#failAll(disposedError());
  }
  #endError() {
    return this.#failure ?? disposedError();
  }
  #failAll(error) {
    for (const handlers of this.#pending.values()) handlers.error({ message: error.message });
    this.#pending.clear();
  }
  #request(message, { onProgress, transfer = [] } = {}) {
    if (this.#disposed) return Promise.reject(this.#endError());
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, {
        progress: ({ file, loaded, total, cached }) => onProgress?.({ file, loaded, total, cached }),
        result: ({ value }) => {
          this.#pending.delete(id);
          resolve(value);
        },
        error: ({ message: message2 }) => {
          this.#pending.delete(id);
          reject(new Error(message2));
        }
      });
      this.#worker.postMessage({ ...message, id }, transfer);
    });
  }
};
function toSeed(seed) {
  const value = typeof seed === "bigint" ? seed : Number.isSafeInteger(seed) ? BigInt(seed) : null;
  if (value === null || value < 0n || value >= 1n << 64n) {
    const got = `${String(seed)} (${typeof seed})`;
    throw new RangeError(
      `seed must be a whole number from 0 to 2^64 - 1, as a number up to ${Number.MAX_SAFE_INTEGER} or a bigint; got ${got}`
    );
  }
  return value;
}
function isUrl(url) {
  return typeof url === "string" || url instanceof URL;
}
function resolveUrl(url) {
  return globalThis.location ? new URL(url, globalThis.location.href).href : String(url);
}
function resolveModel({ weights, tokenizer, config, voices: voices3 }) {
  const map = (o) => Object.fromEntries(Object.entries(o).map(([k, u]) => [k, resolveUrl(u)]));
  return {
    weights: map(weights),
    tokenizer: resolveUrl(tokenizer),
    config: resolveUrl(config),
    voices: map(voices3 ?? {})
  };
}
function disposedError() {
  return new Error("this PhononTTS has been disposed");
}

// src/tts-engines.js
var namedVoices = (names) => names.map((name) => [name, name]);
var kittenVoices = namedVoices(["Bella", "Jasper", "Luna", "Bruno", "Rosie", "Hugo", "Kiki", "Leo"]);
var englishVoice = [["default", "Default (English)"]];
var kokoroVoices = [
  "af_heart",
  "af_alloy",
  "af_aoede",
  "af_bella",
  "af_jessica",
  "af_kore",
  "af_nicole",
  "af_nova",
  "af_river",
  "af_sarah",
  "af_sky",
  "am_adam",
  "am_echo",
  "am_eric",
  "am_fenrir",
  "am_liam",
  "am_michael",
  "am_onyx",
  "am_puck",
  "am_santa",
  "bf_alice",
  "bf_emma",
  "bf_isabella",
  "bf_lily",
  "bm_daniel",
  "bm_fable",
  "bm_george",
  "bm_lewis"
].map((id) => [id, id[3].toUpperCase() + id.slice(4)]);
var qwenVoices = [
  ["ryan", "Ryan (English, male)"],
  ["aiden", "Aiden (English, male)"],
  ["vivian", "Vivian (Chinese, female)"],
  ["serena", "Serena (Chinese, female)"],
  ["uncle_fu", "Uncle Fu (Chinese, male)"],
  ["dylan", "Dylan (Beijing, male)"],
  ["eric", "Eric (Sichuan, male)"],
  ["ono_anna", "Ono Anna (Japanese, female)"],
  ["sohee", "Sohee (Korean, female)"]
];
var TTS_ENGINES = {
  supertonic: {
    voices: namedVoices(["F1", "F2", "F3", "F4", "F5", "M1", "M2", "M3", "M4", "M5"]),
    defaultVoice: "F1"
  },
  "kitten-nano": { voices: kittenVoices, defaultVoice: "Bella" },
  "kitten-mini": { voices: kittenVoices, defaultVoice: "Bella" },
  "kitten-micro": { voices: kittenVoices, defaultVoice: "Bella" },
  "supertonic-1": {
    voices: namedVoices(["F1", "F2", "F3", "F4", "F5", "M1", "M2", "M3", "M4", "M5"]),
    defaultVoice: "F1"
  },
  mms: { voices: englishVoice, defaultVoice: "default" },
  speecht5: { voices: englishVoice, defaultVoice: "default" },
  // The same Kokoro voices; these engines only fix the precision.
  "kokoro-fp32": { voices: kokoroVoices, defaultVoice: "af_heart" },
  "kokoro-fp16": { voices: kokoroVoices, defaultVoice: "af_heart" },
  "supertonic-3": {
    voices: namedVoices(["F1", "F2", "F3", "F4", "F5", "M1", "M2", "M3", "M4", "M5"]),
    defaultVoice: "F1"
  },
  // Chatterbox clones a voice from a short recording. "default" is the model's own reference recording.
  chatterbox: { voices: [["default", "Default (reference voice)"]], defaultVoice: "default" },
  "chatterbox-turbo": { voices: [["default", "Default (reference voice)"]], defaultVoice: "default" },
  // OuteTTS 0.2's built-in English speakers (outetts 0.2.0).
  outetts: {
    voices: [
      ["female_1", "Female 1"],
      ["female_2", "Female 2"],
      ["male_1", "Male 1"],
      ["male_2", "Male 2"],
      ["male_3", "Male 3"],
      ["male_4", "Male 4"]
    ],
    defaultVoice: "female_1"
  },
  // Orpheus 3B 0.1 (fine-tuned)'s eight English voices, in the model card's order of quality.
  orpheus: {
    voices: ["tara", "leah", "jess", "leo", "dan", "mia", "zac", "zoe"].map((id) => [id, id[0].toUpperCase() + id.slice(1)]),
    defaultVoice: "tara"
  },
  // Kyutai Pocket TTS: the English stock voice that pocket-tts-fast ships as an embedding.
  "pocket-tts": { voices: [["alba", "Alba"]], defaultVoice: "alba" },
  // MOSS-TTS-Nano's built-in voices (prompt audio codes in the WebGPU build's moss.json).
  "moss-tts-nano": {
    voices: [
      ["Ava", "Ava (English, female)"],
      ["Bella", "Bella (English, female)"],
      ["Adam", "Adam (English, male)"],
      ["Nathan", "Nathan (English, male)"],
      ["Junhao", "Junhao (Chinese, male)"],
      ["Zhiming", "Zhiming (Chinese, male)"],
      ["Weiguo", "Weiguo (Chinese, male)"],
      ["Xiaoyu", "Xiaoyu (Chinese, female)"],
      ["Yuewen", "Yuewen (Chinese, female)"],
      ["Lingyu", "Lingyu (Chinese, female)"]
    ],
    defaultVoice: "Ava"
  },
  "qwen3-tts-1.7b": { voices: qwenVoices, defaultVoice: "ryan" },
  "qwen3-tts-0.6b": { voices: qwenVoices, defaultVoice: "ryan" },
  phonon: {
    label: "Phonon 31M",
    short: "Phonon",
    voices: [
      ["default", "Default (English)"],
      ["NbpkqMVS3CJeq2j8", "Zoey (US)"],
      ["LMDIYE0Oa377Qh6Z", "Easton (US)"],
      ["GgfEkEJtxZR7gnpy", "Freya (UK)"],
      ["X6NceqF285Gr04gb", "Alfie (UK)"]
    ],
    defaultVoice: "default",
    download: "~65 MB"
  },
  piper: {
    label: "Piper",
    short: "Piper",
    voices: [
      ["en_US-hfc_female-medium", "HFC Female (US)"],
      ["en_US-lessac-medium", "Lessac (US)"],
      ["en_US-ryan-high", "Ryan (US, high)"],
      ["en_GB-alba-medium", "Alba (UK)"],
      // The larger "high" voices (114–137 MB each).
      ["en_US-lessac-high", "Lessac (US, high)"],
      ["en_US-libritts-high", "LibriTTS (US, high)"],
      ["en_US-ljspeech-high", "LJSpeech (US, high)"],
      ["en_GB-cori-high", "Cori (UK, high)"]
    ],
    defaultVoice: "en_US-hfc_female-medium",
    download: "~63\u2013137 MB per voice"
  }
};

// src/model-store.js
var DB_NAME = "x.voice-call-proto.models";
var STORE = "last-used";
var dbRequest;
function openTimes() {
  dbRequest ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
  return dbRequest;
}
var touched = /* @__PURE__ */ new Map();
async function markModelUsed(id, firstSeen = false) {
  const now = Date.now();
  if (!firstSeen && now - (touched.get(id) ?? 0) < 3e4) return;
  try {
    const db = await openTimes();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      const store = tx.objectStore(STORE);
      const read = store.get(id);
      read.onsuccess = () => {
        if ((!firstSeen || read.result === void 0) && (read.result ?? 0) < now) store.put(now, id);
      };
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
    });
    if (!firstSeen) touched.set(id, now);
  } catch (error) {
    console.warn("Cannot record model use:", error);
  }
}
var networkFetch = globalThis.fetch.bind(globalThis);

// src/phonon-worker.js
var wasm3 = "https://cdn.jsdelivr.net/npm/phonon-tts@0.7.1/wasm";
var model2 = "https://huggingface.co/gradium/phonon-31m-en/resolve/92741c5b07d085ff840e26fea8ce43110b87852f";
var catalog = "https://huggingface.co/gradium/phonon-voices/resolve/0ee17205f254b5abc43b266c8a0f215565c352f7/voices";
var { defaultVoice, voices: voices2 } = TTS_ENGINES.phonon;
var voiceIds = voices2.map(([id]) => id);
var dtype = "q8";
var tts = null;
var loading = false;
var generation = 0;
var active = null;
var running = false;
var queue = [];
var runtimeUrl = new URL(import.meta.url);
if (runtimeUrl.searchParams.has("phonon-runtime")) {
  await Promise.resolve().then(() => (init_worker(), worker_exports));
} else {
  runtimeUrl.searchParams.set("phonon-runtime", "1");
  self.onmessage = handleMessage;
}
async function load(device) {
  const start = performance.now();
  await markModelUsed("phonon");
  const files = /* @__PURE__ */ new Set();
  const instance = await PhononTTS.load({
    lang: "en",
    cache: true,
    quant: dtype,
    device: device === "webgpu" ? "webgpu" : "cpu",
    threads: 1,
    workerUrl: runtimeUrl,
    wasmUrl: wasm3 + "/phonon_tts_bg.wasm",
    simdWasmUrl: wasm3 + "/phonon_tts_simd_bg.wasm",
    model: {
      weights: { q8: model2 + "/model.q8.gguf" },
      tokenizer: model2 + "/tokenizer.json",
      config: model2 + "/config.json",
      defaultVoice,
      voices: Object.fromEntries(voiceIds.map((id) => [
        id,
        id === defaultVoice ? model2 + "/default-voice.safetensors" : catalog + "/" + id + ".safetensors"
      ]))
    },
    voices: voiceIds,
    onProgress: ({ file, loaded, total, cached }) => {
      if (cached) return;
      files.add(file);
      postMessage({ type: "progress", status: "progress", file, loaded, total });
    }
  });
  for (const file of files) {
    postMessage({ type: "progress", status: "done", file });
  }
  try {
    await instance.synth("Hi.");
  } catch (error) {
    instance.dispose();
    throw error;
  }
  tts = instance;
  postMessage({
    type: "ready",
    ms: Math.round(performance.now() - start),
    device: tts.device === "cpu" ? "wasm" : tts.device,
    dtype,
    voices: voiceIds
  });
}
async function next() {
  if (!tts || running) {
    return;
  }
  running = true;
  while (queue.length) {
    const { id, gen, text, voice = defaultVoice, speed = 1 } = queue.shift();
    if (gen < generation) {
      continue;
    }
    try {
      if (!voiceIds.includes(voice)) {
        throw new Error("Unknown Phonon voice: " + voice);
      }
      void markModelUsed("phonon");
      let start = performance.now();
      const sendAudio = (audio, rate) => {
        const end = performance.now();
        postMessage({
          type: "audio",
          id,
          gen,
          text,
          audio,
          rate: Math.round(rate * speed),
          ms: Math.round(end - start),
          at: performance.timeOrigin + end
        }, [audio.buffer]);
        start = end;
      };
      if (typeof id === "string" && id.startsWith("sample-")) {
        const audio = await tts.synth(text, { voice });
        if (gen >= generation) sendAudio(audio, tts.sampleRate);
        continue;
      }
      const stream = tts.stream(text, { voice });
      active = { gen, stream };
      for await (const audio of stream) {
        if (gen < generation) {
          break;
        }
        sendAudio(audio, stream.sampleRate);
      }
      await stream.done;
      if (gen >= generation) postMessage({ type: "audio-done", id, gen });
    } catch (error) {
      if (gen >= generation) {
        postMessage({ type: "error", id, message: String(error?.stack ?? error) });
      }
    } finally {
      active = null;
    }
  }
  running = false;
}
async function handleMessage({ data: msg }) {
  if (msg.type === "cancel") {
    generation = Math.max(generation, msg.gen);
    queue.length = 0;
    if (active && active.gen < generation) {
      active.stream.cancel();
    }
  } else if (msg.type === "say") {
    queue.push(msg);
    void next();
  } else if (msg.type === "load" && !tts && !loading) {
    loading = true;
    try {
      await load(msg.device);
      void next();
    } catch (error) {
      queue.length = 0;
      postMessage({ type: "error", message: String(error?.stack ?? error) });
    } finally {
      loading = false;
    }
  }
}
