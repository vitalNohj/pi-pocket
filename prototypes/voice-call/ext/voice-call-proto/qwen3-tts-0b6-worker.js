var __defProp = Object.defineProperty;
var __require = /* @__PURE__ */ ((x) => typeof require !== "undefined" ? require : typeof Proxy !== "undefined" ? new Proxy(x, {
  get: (a, b) => (typeof require !== "undefined" ? require : a)[b]
}) : x)(function(x) {
  if (typeof require !== "undefined") return require.apply(this, arguments);
  throw Error('Dynamic require of "' + x + '" is not supported');
});
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};

// node_modules/onnxruntime-web-tjs4/dist/ort.webgpu.min.mjs
var ort_webgpu_min_exports = {};
__export(ort_webgpu_min_exports, {
  InferenceSession: () => Zr,
  TRACE: () => qt,
  TRACE_EVENT_BEGIN: () => K,
  TRACE_EVENT_END: () => Q,
  TRACE_FUNC_BEGIN: () => ae,
  TRACE_FUNC_END: () => ie,
  Tensor: () => V,
  default: () => Ls,
  env: () => v,
  registerBackend: () => oe
});
var nt = Object.defineProperty;
var Hr = Object.getOwnPropertyDescriptor;
var Jr = Object.getOwnPropertyNames;
var qr = Object.prototype.hasOwnProperty;
var ot = ((t) => typeof __require < "u" ? __require : typeof Proxy < "u" ? new Proxy(t, { get: (e, r) => (typeof __require < "u" ? __require : e)[r] }) : t)(function(t) {
  if (typeof __require < "u") return __require.apply(this, arguments);
  throw Error('Dynamic require of "' + t + '" is not supported');
});
var T = (t, e, r) => () => {
  if (r) throw r[0];
  try {
    return t && (e = t(t = 0)), e;
  } catch (o) {
    throw r = [o], o;
  }
};
var ve = (t, e) => {
  for (var r in e) nt(t, r, { get: e[r], enumerable: true });
};
var Yr = (t, e, r, o) => {
  if (e && typeof e == "object" || typeof e == "function") for (let n of Jr(e)) !qr.call(t, n) && n !== r && nt(t, n, { get: () => e[n], enumerable: !(o = Hr(e, n)) || o.enumerable });
  return t;
};
var st = (t) => Yr(nt({}, "__esModule", { value: true }), t);
var Be;
var ne;
var oe;
var Xr;
var Bt;
var at = T(() => {
  "use strict";
  Be = /* @__PURE__ */ new Map(), ne = [], oe = (t, e, r) => {
    if (e && typeof e.init == "function" && typeof e.createInferenceSessionHandler == "function") {
      let o = Be.get(t);
      if (o === void 0) Be.set(t, { backend: e, priority: r });
      else {
        if (o.priority > r) return;
        if (o.priority === r && o.backend !== e) throw new Error(`cannot register backend "${t}" using priority ${r}`);
      }
      if (r >= 0) {
        let n = ne.indexOf(t);
        n !== -1 && ne.splice(n, 1);
        for (let s = 0; s < ne.length; s++) if (Be.get(ne[s]).priority <= r) {
          ne.splice(s, 0, t);
          return;
        }
        ne.push(t);
      }
      return;
    }
    throw new TypeError("not a valid backend");
  }, Xr = async (t) => {
    let e = Be.get(t);
    if (!e) return "backend not found.";
    if (e.initialized) return e.backend;
    if (e.aborted) return e.error;
    {
      let r = !!e.initPromise;
      try {
        return r || (e.initPromise = e.backend.init(t)), await e.initPromise, e.initialized = true, e.backend;
      } catch (o) {
        return r || (e.error = `${o}`, e.aborted = true), e.error;
      } finally {
        delete e.initPromise;
      }
    }
  }, Bt = async (t) => {
    let e = t.executionProviders || [], r = e.map((u) => typeof u == "string" ? u : u.name), o = r.length === 0 ? ne : r, n, s = [], a = /* @__PURE__ */ new Set();
    for (let u of o) {
      let f = await Xr(u);
      typeof f == "string" ? s.push({ name: u, err: f }) : (n || (n = f), n === f && a.add(u));
    }
    if (!n) throw new Error(`no available backend found. ERR: ${s.map((u) => `[${u.name}] ${u.err}`).join(", ")}`);
    for (let { name: u, err: f } of s) r.includes(u) && console.warn(`removing requested execution provider "${u}" from session options because it is not available: ${f}`);
    let i = e.filter((u) => a.has(typeof u == "string" ? u : u.name));
    return [n, new Proxy(t, { get: (u, f) => f === "executionProviders" ? i : Reflect.get(u, f) })];
  };
});
var Mt = T(() => {
  "use strict";
  at();
});
var xt;
var Ot = T(() => {
  "use strict";
  xt = "1.31.0-dev.20260911-2a43ec07e";
});
var Dt;
var U;
var it = T(() => {
  "use strict";
  Ot();
  Dt = "warning", U = { wasm: {}, webgl: {}, webgpu: {}, versions: { common: xt }, set logLevel(t) {
    if (t !== void 0) {
      if (typeof t != "string" || ["verbose", "info", "warning", "error", "fatal"].indexOf(t) === -1) throw new Error(`Unsupported logging level: ${t}`);
      Dt = t;
    }
  }, get logLevel() {
    return Dt;
  } };
  Object.defineProperty(U, "logLevel", { enumerable: true });
});
var v;
var Ut = T(() => {
  "use strict";
  it();
  v = U;
});
var Ct;
var Pt;
var _t = T(() => {
  "use strict";
  Ct = (t, e) => {
    let r = typeof document < "u" ? document.createElement("canvas") : new OffscreenCanvas(1, 1);
    r.width = t.dims[3], r.height = t.dims[2];
    let o = r.getContext("2d");
    if (o != null) {
      let n, s;
      e?.tensorLayout !== void 0 && e.tensorLayout === "NHWC" ? (n = t.dims[2], s = t.dims[3]) : (n = t.dims[3], s = t.dims[2]);
      let a = e?.format !== void 0 ? e.format : "RGB", i = e?.norm, u, f;
      i === void 0 || i.mean === void 0 ? u = [255, 255, 255, 255] : typeof i.mean == "number" ? u = [i.mean, i.mean, i.mean, i.mean] : (u = [i.mean[0], i.mean[1], i.mean[2], 0], i.mean[3] !== void 0 && (u[3] = i.mean[3])), i === void 0 || i.bias === void 0 ? f = [0, 0, 0, 0] : typeof i.bias == "number" ? f = [i.bias, i.bias, i.bias, i.bias] : (f = [i.bias[0], i.bias[1], i.bias[2], 0], i.bias[3] !== void 0 && (f[3] = i.bias[3]));
      let d = s * n, p = 0, c = d, l = d * 2, h = -1;
      a === "RGBA" ? (p = 0, c = d, l = d * 2, h = d * 3) : a === "RGB" ? (p = 0, c = d, l = d * 2) : a === "RBG" && (p = 0, l = d, c = d * 2);
      for (let b = 0; b < s; b++) for (let E = 0; E < n; E++) {
        let y = (t.data[p++] - f[0]) * u[0], m = (t.data[c++] - f[1]) * u[1], A = (t.data[l++] - f[2]) * u[2], w = h === -1 ? 255 : (t.data[h++] - f[3]) * u[3];
        o.fillStyle = "rgba(" + y + "," + m + "," + A + "," + w + ")", o.fillRect(E, b, 1, 1);
      }
      if ("toDataURL" in r) return r.toDataURL();
      throw new Error("toDataURL is not supported");
    } else throw new Error("Can not access image data");
  }, Pt = (t, e) => {
    let r = typeof document < "u" ? document.createElement("canvas").getContext("2d") : new OffscreenCanvas(1, 1).getContext("2d"), o;
    if (r != null) {
      let n, s, a;
      e?.tensorLayout !== void 0 && e.tensorLayout === "NHWC" ? (n = t.dims[2], s = t.dims[1], a = t.dims[3]) : (n = t.dims[3], s = t.dims[2], a = t.dims[1]);
      let i = e !== void 0 && e.format !== void 0 ? e.format : "RGB", u = e?.norm, f, d;
      u === void 0 || u.mean === void 0 ? f = [255, 255, 255, 255] : typeof u.mean == "number" ? f = [u.mean, u.mean, u.mean, u.mean] : (f = [u.mean[0], u.mean[1], u.mean[2], 255], u.mean[3] !== void 0 && (f[3] = u.mean[3])), u === void 0 || u.bias === void 0 ? d = [0, 0, 0, 0] : typeof u.bias == "number" ? d = [u.bias, u.bias, u.bias, u.bias] : (d = [u.bias[0], u.bias[1], u.bias[2], 0], u.bias[3] !== void 0 && (d[3] = u.bias[3]));
      let p = s * n;
      if (e !== void 0 && (e.format !== void 0 && a === 4 && e.format !== "RGBA" || a === 3 && e.format !== "RGB" && e.format !== "BGR")) throw new Error("Tensor format doesn't match input tensor dims");
      let c = 4, l = 0, h = 1, b = 2, E = 3, y = 0, m = p, A = p * 2, w = -1;
      i === "RGBA" ? (y = 0, m = p, A = p * 2, w = p * 3) : i === "RGB" ? (y = 0, m = p, A = p * 2) : i === "RBG" && (y = 0, A = p, m = p * 2), o = r.createImageData(n, s);
      for (let L = 0; L < s * n; l += c, h += c, b += c, E += c, L++) o.data[l] = (t.data[y++] - d[0]) * f[0], o.data[h] = (t.data[m++] - d[1]) * f[1], o.data[b] = (t.data[A++] - d[2]) * f[2], o.data[E] = w === -1 ? 255 : (t.data[w++] - d[3]) * f[3];
    } else throw new Error("Can not access image data");
    return o;
  };
});
var ut;
var Rt;
var Nt;
var Ft;
var Wt;
var kt;
var Gt = T(() => {
  "use strict";
  Me();
  ut = (t, e) => {
    if (t === void 0) throw new Error("Image buffer must be defined");
    if (e.height === void 0 || e.width === void 0) throw new Error("Image height and width must be defined");
    if (e.tensorLayout === "NHWC") throw new Error("NHWC Tensor layout is not supported yet");
    let { height: r, width: o } = e, n = e.norm ?? { mean: 255, bias: 0 }, s, a;
    typeof n.mean == "number" ? s = [n.mean, n.mean, n.mean, n.mean] : s = [n.mean[0], n.mean[1], n.mean[2], n.mean[3] ?? 255], typeof n.bias == "number" ? a = [n.bias, n.bias, n.bias, n.bias] : a = [n.bias[0], n.bias[1], n.bias[2], n.bias[3] ?? 0];
    let i = e.format !== void 0 ? e.format : "RGBA", u = e.tensorFormat !== void 0 && e.tensorFormat !== void 0 ? e.tensorFormat : "RGB", f = r * o, d = u === "RGBA" ? new Float32Array(f * 4) : new Float32Array(f * 3), p = 4, c = 0, l = 1, h = 2, b = 3, E = 0, y = f, m = f * 2, A = -1;
    i === "RGB" && (p = 3, c = 0, l = 1, h = 2, b = -1), u === "RGBA" ? A = f * 3 : u === "RBG" ? (E = 0, m = f, y = f * 2) : u === "BGR" && (m = 0, y = f, E = f * 2);
    for (let L = 0; L < f; L++, c += p, h += p, l += p, b += p) d[E++] = (t[c] + a[0]) / s[0], d[y++] = (t[l] + a[1]) / s[1], d[m++] = (t[h] + a[2]) / s[2], A !== -1 && b !== -1 && (d[A++] = (t[b] + a[3]) / s[3]);
    return u === "RGBA" ? new _("float32", d, [1, 4, r, o]) : new _("float32", d, [1, 3, r, o]);
  }, Rt = async (t, e) => {
    let r = typeof HTMLImageElement < "u" && t instanceof HTMLImageElement, o = typeof ImageData < "u" && t instanceof ImageData, n = typeof ImageBitmap < "u" && t instanceof ImageBitmap, s = typeof t == "string", a, i = e ?? {}, u = () => {
      if (typeof document < "u") return document.createElement("canvas");
      if (typeof OffscreenCanvas < "u") return new OffscreenCanvas(1, 1);
      throw new Error("Canvas is not supported");
    }, f = (d) => typeof HTMLCanvasElement < "u" && d instanceof HTMLCanvasElement || d instanceof OffscreenCanvas ? d.getContext("2d") : null;
    if (r) {
      let d = u();
      d.width = t.width, d.height = t.height;
      let p = f(d);
      if (p != null) {
        let c = t.height, l = t.width;
        if (e !== void 0 && e.resizedHeight !== void 0 && e.resizedWidth !== void 0 && (c = e.resizedHeight, l = e.resizedWidth), e !== void 0) {
          if (i = e, e.tensorFormat !== void 0) throw new Error("Image input config format must be RGBA for HTMLImageElement");
          i.tensorFormat = "RGBA", i.height = c, i.width = l;
        } else i.tensorFormat = "RGBA", i.height = c, i.width = l;
        p.drawImage(t, 0, 0), a = p.getImageData(0, 0, l, c).data;
      } else throw new Error("Can not access image data");
    } else if (o) {
      let d, p;
      if (e !== void 0 && e.resizedWidth !== void 0 && e.resizedHeight !== void 0 ? (d = e.resizedHeight, p = e.resizedWidth) : (d = t.height, p = t.width), e !== void 0 && (i = e), i.format = "RGBA", i.height = d, i.width = p, e !== void 0) {
        let c = u();
        c.width = p, c.height = d;
        let l = f(c);
        if (l != null) l.putImageData(t, 0, 0), a = l.getImageData(0, 0, p, d).data;
        else throw new Error("Can not access image data");
      } else a = t.data;
    } else if (n) {
      if (e === void 0) throw new Error("Please provide image config with format for Imagebitmap");
      let d = u();
      d.width = t.width, d.height = t.height;
      let p = f(d);
      if (p != null) {
        let c = t.height, l = t.width;
        return p.drawImage(t, 0, 0, l, c), a = p.getImageData(0, 0, l, c).data, i.height = c, i.width = l, ut(a, i);
      } else throw new Error("Can not access image data");
    } else {
      if (s) return new Promise((d, p) => {
        let c = u(), l = f(c);
        if (!t || !l) return p();
        let h = new Image();
        h.crossOrigin = "Anonymous", h.src = t, h.onload = () => {
          c.width = h.width, c.height = h.height, l.drawImage(h, 0, 0, c.width, c.height);
          let b = l.getImageData(0, 0, c.width, c.height);
          i.height = c.height, i.width = c.width, d(ut(b.data, i));
        };
      });
      throw new Error("Input data provided is not supported - aborted tensor creation");
    }
    if (a !== void 0) return ut(a, i);
    throw new Error("Input data provided is not supported - aborted tensor creation");
  }, Nt = (t, e) => {
    let { width: r, height: o, download: n, dispose: s } = e, a = [1, o, r, 4];
    return new _({ location: "texture", type: "float32", texture: t, dims: a, download: n, dispose: s });
  }, Ft = (t, e) => {
    let { dataType: r, dims: o, download: n, dispose: s } = e;
    return new _({ location: "gpu-buffer", type: r ?? "float32", gpuBuffer: t, dims: o, download: n, dispose: s });
  }, Wt = (t, e) => {
    let { dataType: r, dims: o, download: n, dispose: s } = e;
    return new _({ location: "ml-tensor", type: r ?? "float32", mlTensor: t, dims: o, download: n, dispose: s });
  }, kt = (t, e, r) => new _({ location: "cpu-pinned", type: t, data: e, dims: r ?? [e.length] });
});
var se;
var we;
var $t;
var zt;
var Vt = T(() => {
  "use strict";
  se = /* @__PURE__ */ new Map([["float32", Float32Array], ["uint8", Uint8Array], ["int8", Int8Array], ["uint16", Uint16Array], ["int16", Int16Array], ["int32", Int32Array], ["bool", Uint8Array], ["float64", Float64Array], ["uint32", Uint32Array], ["int4", Uint8Array], ["uint4", Uint8Array]]), we = /* @__PURE__ */ new Map([[Float32Array, "float32"], [Uint8Array, "uint8"], [Int8Array, "int8"], [Uint16Array, "uint16"], [Int16Array, "int16"], [Int32Array, "int32"], [Float64Array, "float64"], [Uint32Array, "uint32"]]), $t = false, zt = () => {
    if (!$t) {
      $t = true;
      let t = typeof BigInt64Array < "u" && BigInt64Array.from, e = typeof BigUint64Array < "u" && BigUint64Array.from, r = globalThis.Float16Array, o = typeof r < "u" && r.from;
      t && (se.set("int64", BigInt64Array), we.set(BigInt64Array, "int64")), e && (se.set("uint64", BigUint64Array), we.set(BigUint64Array, "uint64")), o ? (se.set("float16", r), we.set(r, "float16")) : se.set("float16", Uint16Array);
    }
  };
});
var jt;
var Ht;
var Jt = T(() => {
  "use strict";
  Me();
  jt = (t) => {
    let e = 1;
    for (let r = 0; r < t.length; r++) {
      let o = t[r];
      if (typeof o != "number" || !Number.isSafeInteger(o)) throw new TypeError(`dims[${r}] must be an integer, got: ${o}`);
      if (o < 0) throw new RangeError(`dims[${r}] must be a non-negative integer, got: ${o}`);
      e *= o;
    }
    return e;
  }, Ht = (t, e) => {
    switch (t.location) {
      case "cpu":
        return new _(t.type, t.data, e);
      case "cpu-pinned":
        return new _({ location: "cpu-pinned", data: t.data, type: t.type, dims: e });
      case "texture":
        return new _({ location: "texture", texture: t.texture, type: t.type, dims: e });
      case "gpu-buffer":
        return new _({ location: "gpu-buffer", gpuBuffer: t.gpuBuffer, type: t.type, dims: e });
      case "ml-tensor":
        return new _({ location: "ml-tensor", mlTensor: t.mlTensor, type: t.type, dims: e });
      default:
        throw new Error(`tensorReshape: tensor location ${t.location} is not supported`);
    }
  };
});
var _;
var Me = T(() => {
  "use strict";
  _t();
  Gt();
  Vt();
  Jt();
  _ = class {
    constructor(e, r, o) {
      zt();
      let n, s;
      if (typeof e == "object" && "location" in e) switch (this.dataLocation = e.location, n = e.type, s = e.dims, e.location) {
        case "cpu-pinned": {
          let i = se.get(n);
          if (!i) throw new TypeError(`unsupported type "${n}" to create tensor from pinned buffer`);
          if (!(e.data instanceof i)) throw new TypeError(`buffer should be of type ${i.name}`);
          this.cpuData = e.data;
          break;
        }
        case "texture": {
          if (n !== "float32") throw new TypeError(`unsupported type "${n}" to create tensor from texture`);
          this.gpuTextureData = e.texture, this.downloader = e.download, this.disposer = e.dispose;
          break;
        }
        case "gpu-buffer": {
          if (n !== "float32" && n !== "float16" && n !== "int32" && n !== "int64" && n !== "uint32" && n !== "uint8" && n !== "bool" && n !== "uint4" && n !== "int4") throw new TypeError(`unsupported type "${n}" to create tensor from gpu buffer`);
          this.gpuBufferData = e.gpuBuffer, this.downloader = e.download, this.disposer = e.dispose;
          break;
        }
        case "ml-tensor": {
          if (n !== "float32" && n !== "float16" && n !== "int32" && n !== "int64" && n !== "uint32" && n !== "uint64" && n !== "int8" && n !== "uint8" && n !== "bool" && n !== "uint4" && n !== "int4") throw new TypeError(`unsupported type "${n}" to create tensor from MLTensor`);
          this.mlTensorData = e.mlTensor, this.downloader = e.download, this.disposer = e.dispose;
          break;
        }
        default:
          throw new Error(`Tensor constructor: unsupported location '${this.dataLocation}'`);
      }
      else {
        let i, u;
        if (typeof e == "string") if (n = e, u = o, e === "string") {
          if (!Array.isArray(r)) throw new TypeError("A string tensor's data must be a string array.");
          i = r;
        } else {
          let f = se.get(e);
          if (f === void 0) throw new TypeError(`Unsupported tensor type: ${e}.`);
          if (Array.isArray(r)) {
            if (e === "float16" && f === Uint16Array || e === "uint4" || e === "int4") throw new TypeError(`Creating a ${e} tensor from number array is not supported. Please use ${f.name} as data.`);
            e === "uint64" || e === "int64" ? i = f.from(r, BigInt) : i = f.from(r);
          } else if (r instanceof f) i = r;
          else if (r instanceof Uint8ClampedArray) if (e === "uint8") i = Uint8Array.from(r);
          else throw new TypeError("A Uint8ClampedArray tensor's data must be type of uint8");
          else if (e === "float16" && r instanceof Uint16Array && f !== Uint16Array) i = new globalThis.Float16Array(r.buffer, r.byteOffset, r.length);
          else throw new TypeError(`A ${n} tensor's data must be type of ${f}`);
        }
        else if (u = r, Array.isArray(e)) {
          if (e.length === 0) throw new TypeError("Tensor type cannot be inferred from an empty array.");
          let f = typeof e[0];
          if (f === "string") n = "string", i = e;
          else if (f === "boolean") n = "bool", i = Uint8Array.from(e);
          else throw new TypeError(`Invalid element type of data array: ${f}.`);
        } else if (e instanceof Uint8ClampedArray) n = "uint8", i = Uint8Array.from(e);
        else {
          let f = we.get(e.constructor);
          if (f === void 0) throw new TypeError(`Unsupported type for tensor data: ${e.constructor}.`);
          n = f, i = e;
        }
        if (u === void 0) u = [i.length];
        else if (!Array.isArray(u)) throw new TypeError("A tensor's dims must be a number array");
        s = u, this.cpuData = i, this.dataLocation = "cpu";
      }
      let a = jt(s);
      if (this.cpuData && a !== this.cpuData.length && !((n === "uint4" || n === "int4") && Math.ceil(a / 2) === this.cpuData.length)) throw new Error(`Tensor's size(${a}) does not match data length(${this.cpuData.length}).`);
      this.type = n, this.dims = s, this.size = a;
    }
    static async fromImage(e, r) {
      return Rt(e, r);
    }
    static fromTexture(e, r) {
      return Nt(e, r);
    }
    static fromGpuBuffer(e, r) {
      return Ft(e, r);
    }
    static fromMLTensor(e, r) {
      return Wt(e, r);
    }
    static fromPinnedBuffer(e, r, o) {
      return kt(e, r, o);
    }
    toDataURL(e) {
      return Ct(this, e);
    }
    toImageData(e) {
      return Pt(this, e);
    }
    get data() {
      if (this.ensureValid(), !this.cpuData) throw new Error("The data is not on CPU. Use `getData()` to download GPU data to CPU, or use `texture` or `gpuBuffer` property to access the GPU data directly.");
      return this.cpuData;
    }
    get location() {
      return this.dataLocation;
    }
    get texture() {
      if (this.ensureValid(), !this.gpuTextureData) throw new Error("The data is not stored as a WebGL texture.");
      return this.gpuTextureData;
    }
    get gpuBuffer() {
      if (this.ensureValid(), !this.gpuBufferData) throw new Error("The data is not stored as a WebGPU buffer.");
      return this.gpuBufferData;
    }
    get mlTensor() {
      if (this.ensureValid(), !this.mlTensorData) throw new Error("The data is not stored as a WebNN MLTensor.");
      return this.mlTensorData;
    }
    async getData(e) {
      switch (this.ensureValid(), this.dataLocation) {
        case "cpu":
        case "cpu-pinned":
          return this.data;
        case "texture":
        case "gpu-buffer":
        case "ml-tensor": {
          if (!this.downloader) throw new Error("The current tensor is not created with a specified data downloader.");
          if (this.isDownloading) throw new Error("The current tensor is being downloaded.");
          try {
            this.isDownloading = true;
            let r = await this.downloader();
            return this.downloader = void 0, this.dataLocation = "cpu", this.cpuData = r, e && this.disposer && (this.disposer(), this.disposer = void 0), r;
          } finally {
            this.isDownloading = false;
          }
        }
        default:
          throw new Error(`cannot get data from location: ${this.dataLocation}`);
      }
    }
    dispose() {
      if (this.isDownloading) throw new Error("The current tensor is being downloaded.");
      this.disposer && (this.disposer(), this.disposer = void 0), this.cpuData = void 0, this.gpuTextureData = void 0, this.gpuBufferData = void 0, this.mlTensorData = void 0, this.downloader = void 0, this.isDownloading = void 0, this.dataLocation = "none";
    }
    ensureValid() {
      if (this.dataLocation === "none") throw new Error("The tensor is disposed.");
    }
    reshape(e) {
      if (this.ensureValid(), this.downloader || this.disposer) throw new Error("Cannot reshape a tensor that owns GPU resource.");
      return Ht(this, e);
    }
  };
});
var V;
var ft = T(() => {
  "use strict";
  Me();
  V = _;
});
var qt;
var Yt;
var ae;
var ie;
var K;
var Q;
var ct = T(() => {
  "use strict";
  it();
  qt = (t, e) => {
    (typeof U.trace > "u" ? !U.wasm.trace : !U.trace) || console.timeStamp(`${t}::ORT::${e}`);
  }, Yt = (t, e) => {
    let r = new Error().stack?.split(/\r\n|\r|\n/g) || [], o = false;
    for (let n = 0; n < r.length; n++) {
      if (o && !r[n].includes("TRACE_FUNC")) {
        let s = `FUNC_${t}::${r[n].trim().split(" ")[1]}`;
        e && (s += `::${e}`), qt("CPU", s);
        return;
      }
      r[n].includes("TRACE_FUNC") && (o = true);
    }
  }, ae = (t) => {
    (typeof U.trace > "u" ? !U.wasm.trace : !U.trace) || Yt("BEGIN", t);
  }, ie = (t) => {
    (typeof U.trace > "u" ? !U.wasm.trace : !U.trace) || Yt("END", t);
  }, K = (t) => {
    (typeof U.trace > "u" ? !U.wasm.trace : !U.trace) || console.time(`ORT::${t}`);
  }, Q = (t) => {
    (typeof U.trace > "u" ? !U.wasm.trace : !U.trace) || console.timeEnd(`ORT::${t}`);
  };
});
var xe;
var Xt = T(() => {
  "use strict";
  at();
  ft();
  ct();
  xe = class t {
    constructor(e) {
      this.handler = e;
    }
    async run(e, r, o) {
      ae(), K("InferenceSession.run");
      let n = {}, s = {};
      if (typeof e != "object" || e === null || e instanceof V || Array.isArray(e)) throw new TypeError("'feeds' must be an object that use input names as keys and OnnxValue as corresponding values.");
      let a = true;
      if (typeof r == "object") {
        if (r === null) throw new TypeError("Unexpected argument[1]: cannot be null.");
        if (r instanceof V) throw new TypeError("'fetches' cannot be a Tensor");
        if (Array.isArray(r)) {
          if (r.length === 0) throw new TypeError("'fetches' cannot be an empty array.");
          a = false;
          for (let f of r) {
            if (typeof f != "string") throw new TypeError("'fetches' must be a string array or an object.");
            if (this.outputNames.indexOf(f) === -1) throw new RangeError(`'fetches' contains invalid output name: ${f}.`);
            n[f] = null;
          }
          if (typeof o == "object" && o !== null) s = o;
          else if (typeof o < "u") throw new TypeError("'options' must be an object.");
        } else {
          let f = false, d = Object.getOwnPropertyNames(r);
          for (let p of this.outputNames) if (d.indexOf(p) !== -1) {
            let c = r[p];
            (c === null || c instanceof V) && (f = true, a = false, n[p] = c);
          }
          if (f) {
            if (typeof o == "object" && o !== null) s = o;
            else if (typeof o < "u") throw new TypeError("'options' must be an object.");
          } else s = r;
        }
      } else if (typeof r < "u") throw new TypeError("Unexpected argument[1]: must be 'fetches' or 'options'.");
      for (let f of this.inputNames) if (typeof e[f] > "u") throw new Error(`input '${f}' is missing in 'feeds'.`);
      if (a) for (let f of this.outputNames) n[f] = null;
      let i = await this.handler.run(e, n, s), u = {};
      for (let f in i) if (Object.hasOwnProperty.call(i, f)) {
        let d = i[f];
        d instanceof V ? u[f] = d : u[f] = new V(d.type, d.data, d.dims);
      }
      return Q("InferenceSession.run"), ie(), u;
    }
    async release() {
      return this.handler.dispose();
    }
    static async create(e, r, o, n) {
      ae(), K("InferenceSession.create");
      let s, a = {};
      if (typeof e == "string") {
        if (s = e, typeof r == "object" && r !== null) a = r;
        else if (typeof r < "u") throw new TypeError("'options' must be an object.");
      } else if (e instanceof Uint8Array) {
        if (s = e, typeof r == "object" && r !== null) a = r;
        else if (typeof r < "u") throw new TypeError("'options' must be an object.");
      } else if (e instanceof ArrayBuffer || typeof SharedArrayBuffer < "u" && e instanceof SharedArrayBuffer) {
        let d = e, p = 0, c = e.byteLength;
        if (typeof r == "object" && r !== null) a = r;
        else if (typeof r == "number") {
          if (p = r, !Number.isSafeInteger(p)) throw new RangeError("'byteOffset' must be an integer.");
          if (p < 0 || p >= d.byteLength) throw new RangeError(`'byteOffset' is out of range [0, ${d.byteLength}).`);
          if (c = e.byteLength - p, typeof o == "number") {
            if (c = o, !Number.isSafeInteger(c)) throw new RangeError("'byteLength' must be an integer.");
            if (c <= 0 || p + c > d.byteLength) throw new RangeError(`'byteLength' is out of range (0, ${d.byteLength - p}].`);
            if (typeof n == "object" && n !== null) a = n;
            else if (typeof n < "u") throw new TypeError("'options' must be an object.");
          } else if (typeof o < "u") throw new TypeError("'byteLength' must be a number.");
        } else if (typeof r < "u") throw new TypeError("'options' must be an object.");
        s = new Uint8Array(d, p, c);
      } else throw new TypeError("Unexpected argument[0]: must be 'path' or 'buffer'.");
      let [i, u] = await Bt(a), f = await i.createInferenceSessionHandler(s, u);
      return Q("InferenceSession.create"), ie(), new t(f);
    }
    startProfiling() {
      this.handler.startProfiling();
    }
    endProfiling() {
      this.handler.endProfiling();
    }
    get inputNames() {
      return this.handler.inputNames;
    }
    get outputNames() {
      return this.handler.outputNames;
    }
    get inputMetadata() {
      return this.handler.inputMetadata;
    }
    get outputMetadata() {
      return this.handler.outputMetadata;
    }
  };
});
var Zr;
var Zt = T(() => {
  "use strict";
  Xt();
  Zr = xe;
});
var Kt = T(() => {
  "use strict";
});
var Qt = T(() => {
  "use strict";
});
var er = T(() => {
  "use strict";
});
var tr = T(() => {
  "use strict";
});
var dt = {};
ve(dt, { InferenceSession: () => Zr, TRACE: () => qt, TRACE_EVENT_BEGIN: () => K, TRACE_EVENT_END: () => Q, TRACE_FUNC_BEGIN: () => ae, TRACE_FUNC_END: () => ie, Tensor: () => V, env: () => v, registerBackend: () => oe });
var ee = T(() => {
  "use strict";
  Mt();
  Ut();
  Zt();
  ft();
  Kt();
  Qt();
  ct();
  er();
  tr();
});
var Oe = T(() => {
  "use strict";
});
var sr = {};
ve(sr, { default: () => Kr });
var nr;
var or;
var Kr;
var ar = T(() => {
  "use strict";
  pt();
  te();
  De();
  nr = "ort-wasm-proxy-worker", or = globalThis.self?.name === nr;
  or && (self.onmessage = (t) => {
    let { type: e, in: r } = t.data;
    try {
      switch (e) {
        case "init-wasm":
          Ue(r.wasm).then(() => {
            Ce(r).then(() => {
              postMessage({ type: e });
            }, (o) => {
              postMessage({ type: e, err: o });
            });
          }, (o) => {
            postMessage({ type: e, err: o });
          });
          break;
        case "init-ep": {
          let { epName: o, env: n } = r;
          Pe(n, o).then(() => {
            postMessage({ type: e });
          }, (s) => {
            postMessage({ type: e, err: s });
          });
          break;
        }
        case "copy-from": {
          let { buffer: o } = r, n = ge(o);
          postMessage({ type: e, out: n });
          break;
        }
        case "create": {
          let { model: o, options: n } = r;
          _e(o, n).then((s) => {
            postMessage({ type: e, out: s });
          }, (s) => {
            postMessage({ type: e, err: s });
          });
          break;
        }
        case "release":
          Re(r), postMessage({ type: e });
          break;
        case "run": {
          let { sessionId: o, inputIndices: n, inputs: s, outputIndices: a, options: i } = r;
          Ne(o, n, s, a, new Array(a.length).fill(null), i).then((u) => {
            u.some((f) => f[3] !== "cpu") ? postMessage({ type: e, err: "Proxy does not support non-cpu tensor location." }) : postMessage({ type: e, out: u }, We([...s, ...u]));
          }, (u) => {
            postMessage({ type: e, err: u });
          });
          break;
        }
        case "end-profiling":
          Fe(r), postMessage({ type: e });
          break;
        default:
      }
    } catch (o) {
      postMessage({ type: e, err: o });
    }
  });
  Kr = or ? null : (t) => new Worker(t ?? G, { type: "module", name: nr });
});
var fr;
var Qr;
var en;
var G;
var ke;
var lt;
var tn;
var rn;
var cr;
var nn;
var ir;
var dr;
var ur;
var pr;
var De = T(() => {
  "use strict";
  Oe();
  fr = typeof location > "u" ? void 0 : location.origin, Qr = import.meta.url > "file:" && import.meta.url < "file;", en = () => {
    if (true) {
      if (Qr) {
        let t = URL;
        return new URL(new t("ort.webgpu.min.mjs", import.meta.url).href, fr).href;
      }
      return import.meta.url;
    }
  }, G = en(), ke = () => {
    if (G && !G.startsWith("blob:")) return G.substring(0, G.lastIndexOf("/") + 1);
  }, lt = (t, e) => {
    try {
      let r = e ?? G;
      return (r ? new URL(t, r) : new URL(t)).origin === fr;
    } catch {
      return false;
    }
  }, tn = (t, e) => {
    let r = e ?? G;
    try {
      return (r ? new URL(t, r) : new URL(t)).href;
    } catch {
      return;
    }
  }, rn = (t, e) => `${e ?? "./"}${t}`, cr = async (t) => {
    let r = await (await fetch(t, { credentials: "same-origin" })).blob();
    return URL.createObjectURL(r);
  }, nn = async (t) => (await import(
    /*webpackIgnore:true*/
    /*@vite-ignore*/
    t
  )).default, ir = (ar(), st(sr)).default, dr = async () => {
    if (!G) throw new Error("Failed to load proxy worker: cannot determine the script source URL.");
    if (lt(G)) return [void 0, ir()];
    let t = await cr(G);
    return [t, ir(t)];
  }, ur = void 0, pr = async (t, e, r, o) => {
    let n = ur && !(t || e);
    if (n) if (G) n = lt(G) || o && !r;
    else if (o && !r) n = true;
    else throw new Error("cannot determine the script source URL.");
    if (n) return [void 0, ur];
    {
      let s = "ort-wasm-simd-threaded.asyncify.mjs", a = t ?? tn(s, e), i = r && a && !lt(a, e), u = i ? await cr(a) : a ?? rn(s, e);
      return [i ? u : void 0, await nn(u)];
    }
  };
});
var mt;
var ht;
var Ge;
var lr;
var on;
var sn;
var an;
var Ue;
var I;
var te = T(() => {
  "use strict";
  De();
  ht = false, Ge = false, lr = false, on = () => {
    if (typeof SharedArrayBuffer > "u") return false;
    try {
      return typeof MessageChannel < "u" && new MessageChannel().port1.postMessage(new SharedArrayBuffer(1)), WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 96, 0, 0, 3, 2, 1, 0, 5, 4, 1, 3, 1, 1, 10, 11, 1, 9, 0, 65, 0, 254, 16, 2, 0, 26, 11]));
    } catch {
      return false;
    }
  }, sn = () => {
    try {
      return WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 96, 0, 0, 3, 2, 1, 0, 10, 30, 1, 28, 0, 65, 0, 253, 15, 253, 12, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 253, 186, 1, 26, 11]));
    } catch {
      return false;
    }
  }, an = () => {
    try {
      return WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 19, 1, 17, 0, 65, 1, 253, 15, 65, 2, 253, 15, 65, 3, 253, 15, 253, 147, 2, 11]));
    } catch {
      return false;
    }
  }, Ue = async (t) => {
    if (ht) return Promise.resolve();
    if (Ge) throw new Error("multiple calls to 'initializeWebAssembly()' detected.");
    if (lr) throw new Error("previous call to 'initializeWebAssembly()' failed.");
    Ge = true;
    let e = t.initTimeout, r = t.numThreads;
    if (t.simd !== false) {
      if (t.simd === "relaxed") {
        if (!an()) throw new Error("Relaxed WebAssembly SIMD is not supported in the current environment.");
      } else if (!sn()) throw new Error("WebAssembly SIMD is not supported in the current environment.");
    }
    let o = on();
    r > 1 && !o && (typeof self < "u" && !self.crossOriginIsolated && console.warn("env.wasm.numThreads is set to " + r + ", but this will not work unless you enable crossOriginIsolated mode. See https://web.dev/cross-origin-isolation-guide/ for more info."), console.warn("WebAssembly multi-threading is not supported in the current environment. Falling back to single-threading."), t.numThreads = r = 1);
    let n = t.wasmPaths, s = typeof n == "string" ? n : void 0, a = n?.mjs, i = a?.href ?? a, u = n?.wasm, f = u?.href ?? u, d = t.wasmBinary, [p, c] = await pr(i, s, r > 1, !!d || !!f), l = false, h = [];
    if (e > 0 && h.push(new Promise((b) => {
      setTimeout(() => {
        l = true, b();
      }, e);
    })), h.push(new Promise((b, E) => {
      let y = { numThreads: r };
      if (d) y.wasmBinary = d, y.locateFile = (m) => m;
      else if (f || s) y.locateFile = (m) => f ?? s + m;
      else if (i && i.indexOf("blob:") !== 0) y.locateFile = (m) => new URL(m, i).href;
      else if (p) {
        let m = ke();
        m && (y.locateFile = (A) => m + A);
      }
      c(y).then((m) => {
        Ge = false, ht = true, mt = m, b(), p && URL.revokeObjectURL(p);
      }, (m) => {
        Ge = false, lr = true, E(m);
      });
    })), await Promise.race(h), l) throw new Error(`WebAssembly backend initializing failed due to timeout: ${e}ms`);
  }, I = () => {
    if (ht && mt) return mt;
    throw new Error("WebAssembly is not initialized yet.");
  };
});
var F;
var Te;
var S;
var $e = T(() => {
  "use strict";
  te();
  F = (t, e) => {
    let r = I(), o = r.lengthBytesUTF8(t) + 1, n = r._malloc(o);
    return r.stringToUTF8(t, n, o), e.push(n), n;
  }, Te = (t, e, r, o) => {
    if (typeof t == "object" && t !== null) {
      if (r.has(t)) throw new Error("Circular reference in options");
      r.add(t);
    }
    Object.entries(t).forEach(([n, s]) => {
      let a = e ? e + n : n;
      if (typeof s == "object") Te(s, a + ".", r, o);
      else if (typeof s == "string" || typeof s == "number") o(a, s.toString());
      else if (typeof s == "boolean") o(a, s ? "1" : "0");
      else throw new Error(`Can't handle extra config type: ${typeof s}`);
    });
  }, S = (t) => {
    let e = I(), r = e.stackSave();
    try {
      let o = e.PTR_SIZE, n = e.stackAlloc(2 * o);
      e._OrtGetLastError(n, n + o);
      let s = Number(e.getValue(n, o === 4 ? "i32" : "i64")), a = e.getValue(n + o, "*"), i = a ? e.UTF8ToString(a) : "";
      throw new Error(`${t} ERROR_CODE: ${s}, ERROR_MESSAGE: ${i}`);
    } finally {
      e.stackRestore(r);
    }
  };
});
var mr;
var hr = T(() => {
  "use strict";
  te();
  $e();
  mr = (t) => {
    let e = I(), r = 0, o = [], n = t || {};
    try {
      if (t?.logSeverityLevel === void 0) n.logSeverityLevel = 2;
      else if (typeof t.logSeverityLevel != "number" || !Number.isInteger(t.logSeverityLevel) || t.logSeverityLevel < 0 || t.logSeverityLevel > 4) throw new Error(`log severity level is not valid: ${t.logSeverityLevel}`);
      if (t?.logVerbosityLevel === void 0) n.logVerbosityLevel = 0;
      else if (typeof t.logVerbosityLevel != "number" || !Number.isInteger(t.logVerbosityLevel)) throw new Error(`log verbosity level is not valid: ${t.logVerbosityLevel}`);
      t?.terminate === void 0 && (n.terminate = false);
      let s = 0;
      return t?.tag !== void 0 && (s = F(t.tag, o)), r = e._OrtCreateRunOptions(n.logSeverityLevel, n.logVerbosityLevel, !!n.terminate, s), r === 0 && S("Can't create run options."), t?.extra !== void 0 && Te(t.extra, "", /* @__PURE__ */ new WeakSet(), (a, i) => {
        let u = F(a, o), f = F(i, o);
        e._OrtAddRunConfigEntry(r, u, f) !== 0 && S(`Can't set a run config entry: ${a} - ${i}.`);
      }), [r, o];
    } catch (s) {
      throw r !== 0 && e._OrtReleaseRunOptions(r), o.forEach((a) => e._free(a)), s;
    }
  };
});
var un;
var fn;
var cn;
var Ee;
var q;
var dn;
var yr;
var br = T(() => {
  "use strict";
  te();
  $e();
  un = (t) => {
    switch (t) {
      case "disabled":
        return 0;
      case "basic":
        return 1;
      case "extended":
        return 2;
      case "layout":
        return 3;
      case "all":
        return 99;
      default:
        throw new Error(`unsupported graph optimization level: ${t}`);
    }
  }, fn = (t) => {
    switch (t) {
      case "sequential":
        return 0;
      case "parallel":
        return 1;
      default:
        throw new Error(`unsupported execution mode: ${t}`);
    }
  }, cn = (t) => {
    t.extra || (t.extra = {}), t.extra.session || (t.extra.session = {});
    let e = t.extra.session;
    e.use_ort_model_bytes_directly || (e.use_ort_model_bytes_directly = "1"), t.executionProviders && t.executionProviders.some((r) => (typeof r == "string" ? r : r.name) === "webgpu") && (t.enableMemPattern = false);
  }, Ee = (t, e, r, o) => {
    let n = F(e, o), s = F(r, o);
    I()._OrtAddSessionConfigEntry(t, n, s) !== 0 && S(`Can't set a session config entry: ${e} - ${r}.`);
  }, q = (t, e, r, o) => {
    let n = F(e, o), s = F(r, o);
    t.push([n, s]);
  }, dn = async (t, e, r) => {
    let o = e.executionProviders;
    for (let n of o) {
      let s = typeof n == "string" ? n : n.name, a = [];
      switch (s) {
        case "webnn":
          if (s = "WEBNN", Ee(t, "session.disable_quant_qdq", "1", r), Ee(t, "session.disable_qdq_constant_folding", "1", r), typeof n != "string") {
            let c = n?.deviceType;
            c && Ee(t, "deviceType", c, r);
          }
          break;
        case "webgpu":
          {
            s = "WebGPU";
            let p;
            if (typeof n != "string") {
              let l = n;
              if (l.device) if (typeof GPUDevice < "u" && l.device instanceof GPUDevice) p = l.device;
              else throw new Error("Invalid GPU device set in WebGPU EP options.");
              let { enableGraphCapture: h } = e;
              if (typeof h == "boolean" && h && q(a, "enableGraphCapture", "1", r), typeof l.preferredLayout == "string" && q(a, "preferredLayout", l.preferredLayout, r), l.forceCpuNodeNames) {
                let b = Array.isArray(l.forceCpuNodeNames) ? l.forceCpuNodeNames : [l.forceCpuNodeNames];
                q(a, "forceCpuNodeNames", b.join(`
`), r);
              }
              l.validationMode && q(a, "validationMode", l.validationMode, r), typeof l.enableMatmulFp32Accumulation == "boolean" && q(a, "enableMatmulFp32Accumulation", l.enableMatmulFp32Accumulation ? "1" : "0", r);
              for (let b of ["storageBufferCacheMode", "uniformBufferCacheMode", "queryResolveBufferCacheMode", "defaultBufferCacheMode"]) {
                let E = l[b];
                if (E) {
                  if (E !== "disabled" && E !== "lazyRelease" && E !== "simple" && E !== "bucket") throw new Error(`${b} must be one of 'disabled', 'lazyRelease', 'simple' or 'bucket': ${E}`);
                  q(a, b, E, r);
                }
              }
            }
            let c = I().webgpuRegisterDevice(p);
            if (c) {
              let [l, h, b] = c;
              q(a, "deviceId", l.toString(), r), q(a, "webgpuInstance", h.toString(), r), q(a, "webgpuDevice", b.toString(), r);
            }
          }
          break;
        case "wasm":
        case "cpu":
          continue;
        default:
          throw new Error(`not supported execution provider: ${s}`);
      }
      let i = F(s, r), u = a.length, f = 0, d = 0;
      if (u > 0) {
        f = I()._malloc(u * I().PTR_SIZE), r.push(f), d = I()._malloc(u * I().PTR_SIZE), r.push(d);
        for (let p = 0; p < u; p++) I().setValue(f + p * I().PTR_SIZE, a[p][0], "*"), I().setValue(d + p * I().PTR_SIZE, a[p][1], "*");
      }
      await I()._OrtAppendExecutionProvider(t, i, f, d, u) !== 0 && S(`Can't append execution provider: ${s}.`);
    }
  }, yr = async (t) => {
    let e = I(), r = 0, o = [], n = t || {};
    cn(n);
    try {
      let s = un(n.graphOptimizationLevel ?? "all"), a = fn(n.executionMode ?? "sequential"), i = typeof n.logId == "string" ? F(n.logId, o) : 0, u = n.logSeverityLevel ?? 2;
      if (!Number.isInteger(u) || u < 0 || u > 4) throw new Error(`log severity level is not valid: ${u}`);
      let f = n.logVerbosityLevel ?? 0;
      if (!Number.isInteger(f) || f < 0 || f > 4) throw new Error(`log verbosity level is not valid: ${f}`);
      let d = typeof n.optimizedModelFilePath == "string" ? F(n.optimizedModelFilePath, o) : 0;
      if (r = e._OrtCreateSessionOptions(s, !!n.enableCpuMemArena, !!n.enableMemPattern, a, !!n.enableProfiling, 0, i, u, f, d), r === 0 && S("Can't create session options."), n.executionProviders && await dn(r, n, o), n.enableGraphCapture !== void 0) {
        if (typeof n.enableGraphCapture != "boolean") throw new Error(`enableGraphCapture must be a boolean value: ${n.enableGraphCapture}`);
        Ee(r, "enableGraphCapture", n.enableGraphCapture.toString(), o);
      }
      if (n.freeDimensionOverrides) for (let [p, c] of Object.entries(n.freeDimensionOverrides)) {
        if (typeof p != "string") throw new Error(`free dimension override name must be a string: ${p}`);
        if (typeof c != "number" || !Number.isInteger(c) || c < 0) throw new Error(`free dimension override value must be a non-negative integer: ${c}`);
        let l = F(p, o);
        e._OrtAddFreeDimensionOverride(r, l, c) !== 0 && S(`Can't set a free dimension override: ${p} - ${c}.`);
      }
      return n.extra !== void 0 && Te(n.extra, "", /* @__PURE__ */ new WeakSet(), (p, c) => {
        Ee(r, p, c, o);
      }), [r, o];
    } catch (s) {
      throw r !== 0 && e._OrtReleaseSessionOptions(r) !== 0 && S("Can't release session options."), o.forEach((a) => e._free(a)), s;
    }
  };
});
var re;
var ze;
var le;
var fe;
var Se;
var Ve;
var je;
var yt;
var ce = T(() => {
  "use strict";
  re = (t) => {
    switch (t) {
      case "int8":
        return 3;
      case "uint8":
        return 2;
      case "bool":
        return 9;
      case "int16":
        return 5;
      case "uint16":
        return 4;
      case "int32":
        return 6;
      case "uint32":
        return 12;
      case "float16":
        return 10;
      case "float32":
        return 1;
      case "float64":
        return 11;
      case "string":
        return 8;
      case "int64":
        return 7;
      case "uint64":
        return 13;
      case "int4":
        return 22;
      case "uint4":
        return 21;
      default:
        throw new Error(`unsupported data type: ${t}`);
    }
  }, ze = (t) => {
    switch (t) {
      case 3:
        return "int8";
      case 2:
        return "uint8";
      case 9:
        return "bool";
      case 5:
        return "int16";
      case 4:
        return "uint16";
      case 6:
        return "int32";
      case 12:
        return "uint32";
      case 10:
        return "float16";
      case 1:
        return "float32";
      case 11:
        return "float64";
      case 8:
        return "string";
      case 7:
        return "int64";
      case 13:
        return "uint64";
      case 22:
        return "int4";
      case 21:
        return "uint4";
      default:
        throw new Error(`unsupported data type: ${t}`);
    }
  }, le = (t, e) => {
    let r = [-1, 4, 1, 1, 2, 2, 4, 8, -1, 1, 2, 8, 4, 8, -1, -1, -1, -1, -1, -1, -1, 0.5, 0.5][t], o = typeof e == "number" ? e : e.reduce((n, s) => n * s, 1);
    return r > 0 ? Math.ceil(o * r) : void 0;
  }, fe = (t) => {
    switch (t) {
      case "float16":
        return typeof Float16Array < "u" ? Float16Array : Uint16Array;
      case "float32":
        return Float32Array;
      case "uint8":
        return Uint8Array;
      case "int8":
        return Int8Array;
      case "uint16":
        return Uint16Array;
      case "int16":
        return Int16Array;
      case "int32":
        return Int32Array;
      case "bool":
        return Uint8Array;
      case "float64":
        return Float64Array;
      case "uint32":
        return Uint32Array;
      case "int64":
        return BigInt64Array;
      case "uint64":
        return BigUint64Array;
      default:
        throw new Error(`unsupported type: ${t}`);
    }
  }, Se = (t) => {
    switch (t) {
      case "verbose":
        return 0;
      case "info":
        return 1;
      case "warning":
        return 2;
      case "error":
        return 3;
      case "fatal":
        return 4;
      default:
        throw new Error(`unsupported logging level: ${t}`);
    }
  }, Ve = (t) => t === "float32" || t === "float16" || t === "int32" || t === "int64" || t === "uint32" || t === "uint8" || t === "bool" || t === "uint4" || t === "int4", je = (t) => t === "float32" || t === "float16" || t === "int32" || t === "int64" || t === "uint32" || t === "uint64" || t === "int8" || t === "uint8" || t === "bool" || t === "uint4" || t === "int4", yt = (t) => {
    switch (t) {
      case "none":
        return 0;
      case "cpu":
        return 1;
      case "cpu-pinned":
        return 2;
      case "texture":
        return 3;
      case "gpu-buffer":
        return 4;
      case "ml-tensor":
        return 5;
      default:
        throw new Error(`unsupported data location: ${t}`);
    }
  };
});
var Ie;
var bt = T(() => {
  "use strict";
  Oe();
  Ie = async (t) => {
    if (typeof t == "string") if (false) try {
      let { readFile: e } = ot("node:fs/promises");
      return new Uint8Array(await e(t));
    } catch (e) {
      if (e.code === "ERR_FS_FILE_TOO_LARGE") {
        let { createReadStream: r } = ot("node:fs"), o = r(t), n = [];
        for await (let s of o) n.push(s);
        return new Uint8Array(Buffer.concat(n));
      }
      throw e;
    }
    else {
      let e = await fetch(t);
      if (!e.ok) throw new Error(`failed to load external data file: ${t}`);
      let r = e.headers.get("Content-Length"), o = r ? parseInt(r, 10) : 0;
      if (o < 1073741824) return new Uint8Array(await e.arrayBuffer());
      {
        if (!e.body) throw new Error(`failed to load external data file: ${t}, no response body.`);
        let n = e.body.getReader(), s;
        try {
          s = new ArrayBuffer(o);
        } catch (i) {
          if (i instanceof RangeError) {
            let u = Math.ceil(o / 65536);
            s = new WebAssembly.Memory({ initial: u, maximum: u }).buffer;
          } else throw i;
        }
        let a = 0;
        for (; ; ) {
          let { done: i, value: u } = await n.read();
          if (i) break;
          let f = u.byteLength;
          new Uint8Array(s, a, f).set(u), a += f;
        }
        return new Uint8Array(s, 0, o);
      }
    }
    else return t instanceof Blob ? new Uint8Array(await t.arrayBuffer()) : t instanceof Uint8Array ? t : new Uint8Array(t);
  };
});
var wr;
var gr = T(() => {
  "use strict";
  ce();
  wr = (t, e) => new (fe(e))(t);
});
var pn;
var ln;
var Tr;
var Er;
var Sr;
var mn;
var N;
var wt = T(() => {
  "use strict";
  ce();
  pn = ["V", "I", "W", "E", "F"], ln = (t, e) => {
    console.log(`[${pn[t]},${(/* @__PURE__ */ new Date()).toISOString()}]${e}`);
  }, Sr = (t, e) => {
    Tr = t, Er = e;
  }, mn = (t, e) => {
    let r = Se(t), o = Se(Tr);
    r >= o && ln(r, typeof e == "function" ? e() : e);
  }, N = (...t) => {
    Er && mn(...t);
  };
});
var Lr;
var hn;
var Ar;
var yn;
var Ir;
var bn;
var vr;
var He;
var Je;
var gt;
var Br;
var Mr = T(() => {
  "use strict";
  ce();
  wt();
  Lr = /* @__PURE__ */ new Map([["float32", 32], ["float16", 16], ["int32", 32], ["uint32", 32], ["int64", 64], ["uint64", 64], ["int8", 8], ["uint8", 8], ["int4", 4], ["uint4", 4]]), hn = (t, e) => {
    if (e === "int32") return t;
    let r = Lr.get(e);
    if (!r) throw new Error(`WebNN backend does not support data type: ${e}`);
    let o = r / 8;
    if (t.byteLength % o !== 0) throw new Error(`Invalid Uint8Array length - must be a multiple of ${o}.`);
    let n = t.byteLength / o, s = new (fe(e))(t.buffer, t.byteOffset, n);
    switch (e) {
      case "int64":
      case "uint64": {
        let a = new Int32Array(n);
        for (let i = 0; i < n; i++) {
          let u = s[i];
          if (u > 2147483647n || u < -2147483648n) throw new Error("Can not convert int64 data to int32 - value out of range.");
          a[i] = Number(u);
        }
        return new Uint8Array(a.buffer);
      }
      case "int8":
      case "uint8":
      case "uint32": {
        if (e === "uint32" && s.some((i) => i > 2147483647)) throw new Error("Can not convert uint32 data to int32 - value out of range.");
        let a = Int32Array.from(s, Number);
        return new Uint8Array(a.buffer);
      }
      default:
        throw new Error(`Unsupported data conversion from ${e} to 'int32'`);
    }
  }, Ar = (t, e) => {
    if (e === "int32") return t;
    if (t.byteLength % 4 !== 0) throw new Error("Invalid Uint8Array length - must be a multiple of 4 (int32).");
    let r = t.byteLength / 4, o = new Int32Array(t.buffer, t.byteOffset, r);
    switch (e) {
      case "int64": {
        let n = BigInt64Array.from(o, BigInt);
        return new Uint8Array(n.buffer);
      }
      case "uint64": {
        if (o.some((s) => s < 0)) throw new Error("Can not convert int32 data to uin64 - negative value found.");
        let n = BigUint64Array.from(o, BigInt);
        return new Uint8Array(n.buffer);
      }
      case "int8": {
        if (o.some((s) => s < -128 || s > 127)) throw new Error("Can not convert int32 data to int8 - value out of range.");
        let n = Int8Array.from(o, Number);
        return new Uint8Array(n.buffer);
      }
      case "uint8": {
        if (o.some((n) => n < 0 || n > 255)) throw new Error("Can not convert int32 data to uint8 - value out of range.");
        return Uint8Array.from(o, Number);
      }
      case "uint32": {
        if (o.some((s) => s < 0)) throw new Error("Can not convert int32 data to uint32 - negative value found.");
        let n = Uint32Array.from(o, Number);
        return new Uint8Array(n.buffer);
      }
      default:
        throw new Error(`Unsupported data conversion from 'int32' to ${e}`);
    }
  }, yn = 1, Ir = () => yn++, bn = /* @__PURE__ */ new Map([["int8", "int32"], ["uint8", "int32"], ["uint32", "int32"], ["int64", "int32"]]), vr = (t, e) => {
    let r = Lr.get(t);
    if (!r) throw new Error(`WebNN backend does not support data type: ${t}`);
    return e.length > 0 ? Math.ceil(e.reduce((o, n) => o * n) * r / 8) : 0;
  }, He = class {
    constructor(e) {
      this.isDataConverted = false;
      let { sessionId: r, context: o, tensor: n, dataType: s, shape: a, fallbackDataType: i } = e;
      this.sessionId = r, this.mlContext = o, this.mlTensor = n, this.dataType = s, this.tensorShape = a, this.fallbackDataType = i;
    }
    get tensor() {
      return this.mlTensor;
    }
    get type() {
      return this.dataType;
    }
    get fallbackType() {
      return this.fallbackDataType;
    }
    get shape() {
      return this.tensorShape;
    }
    get byteLength() {
      return vr(this.dataType, this.tensorShape);
    }
    destroy() {
      N("verbose", () => "[WebNN] TensorWrapper.destroy"), this.mlTensor.destroy();
    }
    write(e) {
      this.mlContext.writeTensor(this.mlTensor, e);
    }
    async read(e) {
      if (this.fallbackDataType) {
        let r = await this.mlContext.readTensor(this.mlTensor), o = Ar(new Uint8Array(r), this.dataType);
        if (e) {
          (e instanceof ArrayBuffer ? new Uint8Array(e) : new Uint8Array(e.buffer, e.byteOffset, e.byteLength)).set(o);
          return;
        } else return new Uint8Array(o).buffer;
      } else return e ? this.mlContext.readTensor(this.mlTensor, e) : this.mlContext.readTensor(this.mlTensor);
    }
    canReuseTensor(e, r, o) {
      return this.mlContext === e && this.dataType === r && this.tensorShape.length === o.length && this.tensorShape.every((n, s) => n === o[s]);
    }
    setIsDataConverted(e) {
      this.isDataConverted = e;
    }
  }, Je = class {
    constructor(e, r) {
      this.tensorManager = e;
      this.wrapper = r;
    }
    get tensorWrapper() {
      return this.wrapper;
    }
    releaseTensor() {
      this.tensorWrapper && (this.tensorManager.releaseTensor(this.tensorWrapper), this.wrapper = void 0);
    }
    async ensureTensor(e, r, o, n) {
      let s = this.tensorManager.getMLContext(e), a = this.tensorManager.getMLOpSupportLimits(e), i;
      if (!a?.input.dataTypes.includes(r)) {
        if (i = bn.get(r), !i || !a?.input.dataTypes.includes(i)) throw new Error(`WebNN backend does not support data type: ${r}`);
        N("verbose", () => `[WebNN] TensorIdTracker.ensureTensor: fallback dataType from ${r} to ${i}`);
      }
      if (this.wrapper) {
        if (this.wrapper.canReuseTensor(s, r, o)) return this.wrapper.tensor;
        if (n) {
          if (this.wrapper.byteLength !== vr(r, o)) throw new Error("Unable to copy data to tensor with different size.");
          this.activeUpload = new Uint8Array(await this.wrapper.read());
        }
        this.tensorManager.releaseTensor(this.wrapper);
      }
      let u = typeof MLTensorUsage > "u" ? void 0 : MLTensorUsage.READ | MLTensorUsage.WRITE;
      return this.wrapper = await this.tensorManager.getCachedTensor(e, r, o, u, true, true, i), n && this.activeUpload && (this.wrapper.write(this.activeUpload), this.activeUpload = void 0), this.wrapper.tensor;
    }
    upload(e) {
      let r = e;
      if (this.wrapper) {
        if (this.wrapper.fallbackType) if (this.wrapper.fallbackType === "int32") r = hn(e, this.wrapper.type), this.wrapper.setIsDataConverted(true);
        else throw new Error(`Unsupported fallback data type: ${this.wrapper.fallbackType}`);
        if (e.byteLength === this.wrapper.byteLength) {
          this.wrapper.write(r);
          return;
        } else N("verbose", () => "Data size does not match tensor size. Releasing tensor."), this.releaseTensor();
      }
      this.activeUpload ? this.activeUpload.set(r) : this.activeUpload = new Uint8Array(r);
    }
    async download(e) {
      if (this.activeUpload) {
        let r = this.wrapper?.isDataConverted ? Ar(this.activeUpload, this.wrapper?.type) : this.activeUpload;
        if (e) {
          e instanceof ArrayBuffer ? new Uint8Array(e).set(r) : new Uint8Array(e.buffer, e.byteOffset, e.byteLength).set(r);
          return;
        } else return r.buffer;
      }
      if (!this.wrapper) throw new Error("Tensor has not been created.");
      return e ? this.wrapper.read(e) : this.wrapper.read();
    }
  }, gt = class {
    constructor(e) {
      this.backend = e;
      this.tensorTrackersById = /* @__PURE__ */ new Map();
      this.freeTensors = [];
      this.externalTensors = /* @__PURE__ */ new Set();
    }
    getMLContext(e) {
      let r = this.backend.getMLContext(e);
      if (!r) throw new Error("MLContext not found for session.");
      return r;
    }
    getMLOpSupportLimits(e) {
      return this.backend.getMLOpSupportLimits(e);
    }
    reserveTensorId() {
      let e = Ir();
      return this.tensorTrackersById.set(e, new Je(this)), e;
    }
    releaseTensorId(e) {
      let r = this.tensorTrackersById.get(e);
      r && (this.tensorTrackersById.delete(e), r.tensorWrapper && this.releaseTensor(r.tensorWrapper));
    }
    async ensureTensor(e, r, o, n, s) {
      N("verbose", () => `[WebNN] TensorManager.ensureTensor {tensorId: ${r}, dataType: ${o}, shape: ${n}, copyOld: ${s}}`);
      let a = this.tensorTrackersById.get(r);
      if (!a) throw new Error("Tensor not found.");
      return a.ensureTensor(e, o, n, s);
    }
    upload(e, r) {
      let o = this.tensorTrackersById.get(e);
      if (!o) throw new Error("Tensor not found.");
      o.upload(r);
    }
    async download(e, r) {
      N("verbose", () => `[WebNN] TensorManager.download {tensorId: ${e}, dstBuffer: ${r?.byteLength}}`);
      let o = this.tensorTrackersById.get(e);
      if (!o) throw new Error("Tensor not found.");
      return o.download(r);
    }
    releaseTensorsForSession(e) {
      for (let r of this.freeTensors) r.sessionId === e && r.destroy();
      this.freeTensors = this.freeTensors.filter((r) => r.sessionId !== e);
    }
    registerTensor(e, r, o, n) {
      let s = this.getMLContext(e), a = Ir(), i = new He({ sessionId: e, context: s, tensor: r, dataType: o, shape: n });
      return this.tensorTrackersById.set(a, new Je(this, i)), this.externalTensors.add(i), a;
    }
    async getCachedTensor(e, r, o, n, s, a, i) {
      let u = this.getMLContext(e);
      for (let [d, p] of this.freeTensors.entries()) if (p.canReuseTensor(u, r, o)) {
        N("verbose", () => `[WebNN] Reusing tensor {dataType: ${r}, ${i ? `fallbackDataType: ${i},` : ""} shape: ${o}`);
        let c = this.freeTensors.splice(d, 1)[0];
        return c.sessionId = e, c;
      }
      N("verbose", () => `[WebNN] MLContext.createTensor {dataType: ${r}, ${i ? `fallbackDataType: ${i},` : ""} shape: ${o}}`);
      let f = await u.createTensor({ dataType: i ?? r, shape: o, dimensions: o, usage: n, writable: s, readable: a });
      return new He({ sessionId: e, context: u, tensor: f, dataType: r, shape: o, fallbackDataType: i });
    }
    releaseTensor(e) {
      this.externalTensors.has(e) && this.externalTensors.delete(e), this.freeTensors.push(e);
    }
  }, Br = (...t) => new gt(...t);
});
var xr = {};
ve(xr, { WebNNBackend: () => Tt });
var qe;
var wn;
var Tt;
var Or = T(() => {
  "use strict";
  ce();
  te();
  gr();
  Mr();
  wt();
  qe = /* @__PURE__ */ new Map([[1, "float32"], [10, "float16"], [6, "int32"], [12, "uint32"], [7, "int64"], [13, "uint64"], [22, "int4"], [21, "uint4"], [3, "int8"], [2, "uint8"], [9, "uint8"]]), wn = (t, e) => {
    if (t === e) return true;
    if (t === void 0 || e === void 0) return false;
    let r = Object.keys(t).sort(), o = Object.keys(e).sort();
    return r.length === o.length && r.every((n, s) => n === o[s] && t[n] === e[n]);
  }, Tt = class {
    constructor(e) {
      this.tensorManager = Br(this);
      this.mlContextBySessionId = /* @__PURE__ */ new Map();
      this.sessionIdsByMLContext = /* @__PURE__ */ new Map();
      this.mlContextCache = [];
      this.sessionGraphInputs = /* @__PURE__ */ new Map();
      this.sessionGraphOutputs = /* @__PURE__ */ new Map();
      this.temporaryGraphInputs = [];
      this.temporaryGraphOutputs = [];
      this.temporarySessionTensorIds = /* @__PURE__ */ new Map();
      this.mlOpSupportLimitsBySessionId = /* @__PURE__ */ new Map();
      Sr(e.logLevel, !!e.debug);
    }
    get currentSessionId() {
      if (this.activeSessionId === void 0) throw new Error("No active session");
      return this.activeSessionId;
    }
    onRunStart(e) {
      N("verbose", () => `[WebNN] onRunStart {sessionId: ${e}}`), this.activeSessionId = e;
    }
    onRunEnd(e) {
      N("verbose", () => `[WebNN] onRunEnd {sessionId: ${e}}`);
      let r = this.temporarySessionTensorIds.get(e);
      if (r) {
        for (let o of r) N("verbose", () => `[WebNN] releasing temporary tensor {tensorId: ${o}}`), this.tensorManager.releaseTensorId(o);
        this.temporarySessionTensorIds.delete(e), this.activeSessionId = void 0;
      }
    }
    async createMLContext(e) {
      if (e instanceof GPUDevice) {
        let o = this.mlContextCache.findIndex((n) => n.gpuDevice === e);
        if (o !== -1) return this.mlContextCache[o].mlContext;
        {
          let n = await navigator.ml.createContext(e);
          return this.mlContextCache.push({ gpuDevice: e, mlContext: n }), n;
        }
      } else if (e === void 0) {
        let o = this.mlContextCache.findIndex((n) => n.options === void 0 && n.gpuDevice === void 0);
        if (o !== -1) return this.mlContextCache[o].mlContext;
        {
          let n = await navigator.ml.createContext();
          return this.mlContextCache.push({ mlContext: n }), n;
        }
      }
      let r = this.mlContextCache.findIndex((o) => wn(o.options, e));
      if (r !== -1) return this.mlContextCache[r].mlContext;
      {
        let o = await navigator.ml.createContext(e);
        return this.mlContextCache.push({ options: e, mlContext: o }), o;
      }
    }
    registerMLContext(e, r) {
      this.mlContextBySessionId.set(e, r);
      let o = this.sessionIdsByMLContext.get(r);
      o || (o = /* @__PURE__ */ new Set(), this.sessionIdsByMLContext.set(r, o)), o.add(e), this.mlOpSupportLimitsBySessionId.has(e) || this.mlOpSupportLimitsBySessionId.set(e, r.opSupportLimits()), this.temporaryGraphInputs.length > 0 && (this.sessionGraphInputs.set(e, this.temporaryGraphInputs), this.temporaryGraphInputs = []), this.temporaryGraphOutputs.length > 0 && (this.sessionGraphOutputs.set(e, this.temporaryGraphOutputs), this.temporaryGraphOutputs = []);
    }
    onReleaseSession(e) {
      this.sessionGraphInputs.delete(e), this.sessionGraphOutputs.delete(e);
      let r = this.mlContextBySessionId.get(e);
      if (!r) return;
      this.tensorManager.releaseTensorsForSession(e), this.mlContextBySessionId.delete(e), this.mlOpSupportLimitsBySessionId.delete(e);
      let o = this.sessionIdsByMLContext.get(r);
      if (o.delete(e), o.size === 0) {
        this.sessionIdsByMLContext.delete(r);
        let n = this.mlContextCache.findIndex((s) => s.mlContext === r);
        n !== -1 && this.mlContextCache.splice(n, 1);
      }
    }
    getMLContext(e) {
      return this.mlContextBySessionId.get(e);
    }
    getMLOpSupportLimits(e) {
      return this.mlOpSupportLimitsBySessionId.get(e);
    }
    reserveTensorId() {
      return this.tensorManager.reserveTensorId();
    }
    releaseTensorId(e) {
      N("verbose", () => `[WebNN] releaseTensorId {tensorId: ${e}}`), this.tensorManager.releaseTensorId(e);
    }
    async ensureTensor(e, r, o, n, s) {
      let a = qe.get(o);
      if (!a) throw new Error(`Unsupported ONNX data type: ${o}`);
      return this.tensorManager.ensureTensor(e ?? this.currentSessionId, r, a, n, s);
    }
    async createTemporaryTensor(e, r, o) {
      N("verbose", () => `[WebNN] createTemporaryTensor {onnxDataType: ${r}, shape: ${o}}`);
      let n = qe.get(r);
      if (!n) throw new Error(`Unsupported ONNX data type: ${r}`);
      let s = this.tensorManager.reserveTensorId();
      await this.tensorManager.ensureTensor(e, s, n, o, false);
      let a = this.temporarySessionTensorIds.get(e);
      return a ? a.push(s) : this.temporarySessionTensorIds.set(e, [s]), s;
    }
    uploadTensor(e, r) {
      if (!I().shouldTransferToMLTensor) throw new Error("Trying to upload to a MLTensor while shouldTransferToMLTensor is false");
      N("verbose", () => `[WebNN] uploadTensor {tensorId: ${e}, data: ${r.byteLength}}`), this.tensorManager.upload(e, r);
    }
    async downloadTensor(e, r) {
      return this.tensorManager.download(e, r);
    }
    createMLTensorDownloader(e, r) {
      return async () => {
        let o = await this.tensorManager.download(e);
        return wr(o, r);
      };
    }
    registerMLTensor(e, r, o, n) {
      let s = qe.get(o);
      if (!s) throw new Error(`Unsupported ONNX data type: ${o}`);
      let a = this.tensorManager.registerTensor(e, r, s, n);
      return N("verbose", () => `[WebNN] registerMLTensor {tensor: ${r}, dataType: ${s}, dimensions: ${n}} -> {tensorId: ${a}}`), a;
    }
    registerGraphInput(e) {
      this.temporaryGraphInputs.push(e);
    }
    registerGraphOutput(e) {
      this.temporaryGraphOutputs.push(e);
    }
    isGraphInput(e, r) {
      let o = this.sessionGraphInputs.get(e);
      return o ? o.includes(r) : false;
    }
    isGraphOutput(e, r) {
      let o = this.sessionGraphOutputs.get(e);
      return o ? o.includes(r) : false;
    }
    isGraphInputOutputTypeSupported(e, r, o = true) {
      let n = qe.get(re(r)), s = this.mlOpSupportLimitsBySessionId.get(e);
      return typeof n > "u" ? false : o ? !!s?.input.dataTypes.includes(n) : !!s?.output.dataTypes.includes(n);
    }
    flush() {
    }
  };
});
var gn;
var Ce;
var Pe;
var de;
var Tn;
var Dr;
var ge;
var _e;
var Re;
var Ur;
var Ne;
var Fe;
var We;
var pt = T(() => {
  "use strict";
  ee();
  hr();
  br();
  ce();
  te();
  $e();
  bt();
  gn = (t, e) => {
    I()._OrtInit(t, e) !== 0 && S("Can't initialize onnxruntime.");
  }, Ce = async (t) => {
    gn(t.wasm.numThreads, Se(t.logLevel));
  }, Pe = async (t, e) => {
    I().asyncInit?.();
    let r = t.webgpu.adapter;
    if (e === "webgpu") {
      if (typeof navigator > "u" || !navigator.gpu) throw new Error("WebGPU is not supported in current environment");
      if (r) {
        if (typeof r.limits != "object" || typeof r.features != "object" || typeof r.requestDevice != "function") throw new Error("Invalid GPU adapter set in `env.webgpu.adapter`. It must be a GPUAdapter object.");
      } else {
        let o = t.webgpu.powerPreference;
        if (o !== void 0 && o !== "low-power" && o !== "high-performance") throw new Error(`Invalid powerPreference setting: "${o}"`);
        let n = t.webgpu.forceFallbackAdapter;
        if (n !== void 0 && typeof n != "boolean") throw new Error(`Invalid forceFallbackAdapter setting: "${n}"`);
        if (r = await navigator.gpu.requestAdapter({ powerPreference: o, forceFallbackAdapter: n }), !r) throw new Error('Failed to get GPU adapter. You may need to enable flag "--enable-unsafe-webgpu" if you are using Chrome.');
      }
    }
    if (e === "webnn" && (typeof navigator > "u" || !navigator.ml)) throw new Error("WebNN is not supported in current environment");
    if (e === "webgpu" && I().webgpuInit((o) => {
      t.webgpu.device = o;
    }), e === "webnn") {
      let o = new (Or(), st(xr)).WebNNBackend(t);
      I().webnnInit([o, () => o.reserveTensorId(), (n) => o.releaseTensorId(n), async (n, s, a, i, u) => o.ensureTensor(n, s, a, i, u), (n, s) => {
        o.uploadTensor(n, s);
      }, async (n, s) => o.downloadTensor(n, s), (n, s) => o.registerMLContext(n, s), !!t.trace]);
    }
  }, de = /* @__PURE__ */ new Map(), Tn = (t) => {
    let e = I(), r = e.stackSave();
    try {
      let o = e.PTR_SIZE, n = e.stackAlloc(2 * o);
      e._OrtGetInputOutputCount(t, n, n + o) !== 0 && S("Can't get session input/output count.");
      let a = o === 4 ? "i32" : "i64";
      return [Number(e.getValue(n, a)), Number(e.getValue(n + o, a))];
    } finally {
      e.stackRestore(r);
    }
  }, Dr = (t, e) => {
    let r = I(), o = r.stackSave(), n = 0;
    try {
      let s = r.PTR_SIZE, a = r.stackAlloc(2 * s);
      r._OrtGetInputOutputMetadata(t, e, a, a + s) !== 0 && S("Can't get session input/output metadata.");
      let u = Number(r.getValue(a, "*"));
      n = Number(r.getValue(a + s, "*"));
      let f = r.HEAP32[n / 4];
      if (f === 0) return [u, 0];
      let d = r.HEAPU32[n / 4 + 1], p = [];
      for (let c = 0; c < d; c++) {
        let l = Number(r.getValue(n + 8 + c * s, "*"));
        p.push(l !== 0 ? r.UTF8ToString(l) : Number(r.getValue(n + 8 + (c + d) * s, "*")));
      }
      return [u, f, p];
    } finally {
      r.stackRestore(o), n !== 0 && r._OrtFree(n);
    }
  }, ge = (t) => {
    let e = I(), r = e._malloc(t.byteLength);
    if (r === 0) throw new Error(`Can't create a session. failed to allocate a buffer of size ${t.byteLength}.`);
    return e.HEAPU8.set(t, r), [r, t.byteLength];
  }, _e = async (t, e) => {
    let r, o, n = I();
    Array.isArray(t) ? [r, o] = t : t.buffer === n.HEAPU8.buffer ? [r, o] = [t.byteOffset, t.byteLength] : [r, o] = ge(t);
    let s = 0, a = 0, i = 0, u = [], f = [], d = [];
    try {
      if ([a, u] = await yr(e), e?.externalData && n.mountExternalData) {
        let w = [];
        for (let L of e.externalData) {
          let C = typeof L == "string" ? L : L.path, k = typeof L == "string" ? L : L.data;
          w.push(Ie(k).then((x) => {
            n.mountExternalData(C, x);
          }));
        }
        await Promise.all(w);
      }
      for (let w of e?.executionProviders ?? []) if ((typeof w == "string" ? w : w.name) === "webnn") {
        if (n.shouldTransferToMLTensor = false, typeof w != "string") {
          let C = w, k = C?.context, x = C?.gpuDevice, W = C?.deviceType, H = C?.powerPreference;
          k ? n.currentContext = k : x ? n.currentContext = await n.webnnCreateMLContext(x) : n.currentContext = await n.webnnCreateMLContext({ deviceType: W, powerPreference: H });
        } else n.currentContext = await n.webnnCreateMLContext();
        break;
      }
      s = await n._OrtCreateSession(r, o, a), n.webgpuOnCreateSession?.(s), s === 0 && S("Can't create a session."), n.jsepOnCreateSession?.(), n.currentContext && (n.webnnRegisterMLContext(s, n.currentContext), n.currentContext = void 0, n.shouldTransferToMLTensor = true);
      let [p, c] = Tn(s), l = !!e?.enableGraphCapture, h = [], b = [], E = [], y = [], m = [];
      for (let w = 0; w < p; w++) {
        let [L, C, k] = Dr(s, w);
        L === 0 && S("Can't get an input name."), f.push(L);
        let x = n.UTF8ToString(L);
        h.push(x), E.push(C === 0 ? { name: x, isTensor: false } : { name: x, isTensor: true, type: ze(C), shape: k });
      }
      for (let w = 0; w < c; w++) {
        let [L, C, k] = Dr(s, w + p);
        L === 0 && S("Can't get an output name."), d.push(L);
        let x = n.UTF8ToString(L);
        b.push(x), y.push(C === 0 ? { name: x, isTensor: false } : { name: x, isTensor: true, type: ze(C), shape: k });
        {
          if (l && e?.preferredOutputLocation === void 0) {
            m.push("gpu-buffer");
            continue;
          }
          let W = typeof e?.preferredOutputLocation == "string" ? e.preferredOutputLocation : e?.preferredOutputLocation?.[x] ?? "cpu", H = n.webnnIsGraphOutput;
          if (W === "cpu" && H && H(s, x)) {
            m.push("ml-tensor-cpu-output");
            continue;
          }
          if (W !== "cpu" && W !== "cpu-pinned" && W !== "gpu-buffer" && W !== "ml-tensor") throw new Error(`Not supported preferred output location: ${W}.`);
          if (l && W !== "gpu-buffer") throw new Error(`Not supported preferred output location: ${W}. Only 'gpu-buffer' location is supported when enableGraphCapture is true.`);
          m.push(W);
        }
      }
      let A = null;
      return m.some((w) => w === "gpu-buffer" || w === "ml-tensor" || w === "ml-tensor-cpu-output") && (i = n._OrtCreateBinding(s), i === 0 && S("Can't create IO binding."), A = { handle: i, outputPreferredLocations: m, outputPreferredLocationsEncoded: m.map((w) => w === "ml-tensor-cpu-output" ? "ml-tensor" : w).map((w) => yt(w)) }), de.set(s, [s, f, d, A, l, false]), [s, h, b, E, y];
    } catch (p) {
      throw f.forEach((c) => n._OrtFree(c)), d.forEach((c) => n._OrtFree(c)), i !== 0 && n._OrtReleaseBinding(i) !== 0 && S("Can't release IO binding."), s !== 0 && n._OrtReleaseSession(s) !== 0 && S("Can't release session."), p;
    } finally {
      n._free(r), a !== 0 && n._OrtReleaseSessionOptions(a) !== 0 && S("Can't release session options."), u.forEach((p) => n._free(p)), n.unmountExternalData?.();
    }
  }, Re = (t) => {
    let e = I(), r = de.get(t);
    if (!r) throw new Error(`cannot release session. invalid session id: ${t}`);
    let [o, n, s, a, i] = r;
    a && (i && e._OrtClearBoundOutputs(a.handle) !== 0 && S("Can't clear bound outputs."), e._OrtReleaseBinding(a.handle) !== 0 && S("Can't release IO binding.")), e.jsepOnReleaseSession?.(t), e.webnnOnReleaseSession?.(t), e.webgpuOnReleaseSession?.(t), n.forEach((u) => e._OrtFree(u)), s.forEach((u) => e._OrtFree(u)), e._OrtReleaseSession(o) !== 0 && S("Can't release session."), de.delete(t);
  }, Ur = async (t, e, r, o, n, s, a = false) => {
    if (!t) {
      e.push(0);
      return;
    }
    let i = I(), u = i.PTR_SIZE, f = t[0], d = t[1], p = t[3], c = p, l, h;
    if (f === "string" && (p === "gpu-buffer" || p === "ml-tensor")) throw new Error("String tensor is not supported on GPU.");
    if (a && p !== "gpu-buffer") throw new Error(`External buffer must be provided for input/output index ${s} when enableGraphCapture is true.`);
    if (p === "gpu-buffer") {
      let y = t[2].gpuBuffer;
      h = le(re(f), d);
      {
        let m = i.webgpuRegisterBuffer;
        if (!m) throw new Error('Tensor location "gpu-buffer" is not supported without using WebGPU.');
        l = m(y, o);
      }
    } else if (p === "ml-tensor") {
      let y = t[2].mlTensor;
      h = le(re(f), d);
      let m = i.webnnRegisterMLTensor;
      if (!m) throw new Error('Tensor location "ml-tensor" is not supported without using WebNN.');
      l = m(o, y, re(f), d);
    } else {
      let y = t[2];
      if (Array.isArray(y)) {
        h = u * y.length, l = i._malloc(h), r.push(l);
        for (let m = 0; m < y.length; m++) {
          if (typeof y[m] != "string") throw new TypeError(`tensor data at index ${m} is not a string`);
          i.setValue(l + m * u, F(y[m], r), "*");
        }
      } else {
        let m = i.webnnIsGraphInput, A = i.webnnIsGraphOutput;
        if (f !== "string" && m && A) {
          let w = i.UTF8ToString(n);
          if (m(o, w) || A(o, w)) {
            let L = re(f);
            h = le(L, d), c = "ml-tensor";
            let C = i.webnnCreateTemporaryTensor, k = i.webnnUploadTensor;
            if (!C || !k) throw new Error('Tensor location "ml-tensor" is not supported without using WebNN.');
            let x = await C(o, L, d);
            k(x, new Uint8Array(y.buffer, y.byteOffset, y.byteLength)), l = x;
          } else h = y.byteLength, l = i._malloc(h), r.push(l), i.HEAPU8.set(new Uint8Array(y.buffer, y.byteOffset, h), l);
        } else h = y.byteLength, l = i._malloc(h), r.push(l), i.HEAPU8.set(new Uint8Array(y.buffer, y.byteOffset, h), l);
      }
    }
    let b = i.stackSave(), E = i.stackAlloc(4 * d.length);
    try {
      d.forEach((m, A) => i.setValue(E + A * u, m, u === 4 ? "i32" : "i64"));
      let y = i._OrtCreateTensor(re(f), l, h, E, d.length, yt(c));
      y === 0 && S(`Can't create tensor for input/output. session=${o}, index=${s}.`), e.push(y);
    } finally {
      i.stackRestore(b);
    }
  }, Ne = async (t, e, r, o, n, s) => {
    let a = I(), i = a.PTR_SIZE, u = de.get(t);
    if (!u) throw new Error(`cannot run inference. invalid session id: ${t}`);
    let f = u[0], d = u[1], p = u[2], c = u[3], l = u[4], h = u[5], b = e.length, E = o.length, y = 0, m = [], A = [], w = [], L = [], C = [], k = a.stackSave(), x = a.stackAlloc(b * i), W = a.stackAlloc(b * i), H = a.stackAlloc(E * i), Lt = a.stackAlloc(E * i);
    try {
      [y, m] = mr(s), K("wasm prepareInputOutputTensor");
      for (let g = 0; g < b; g++) await Ur(r[g], A, L, t, d[e[g]], e[g], l);
      for (let g = 0; g < E; g++) await Ur(n[g], w, L, t, p[o[g]], b + o[g], l);
      Q("wasm prepareInputOutputTensor");
      for (let g = 0; g < b; g++) a.setValue(x + g * i, A[g], "*"), a.setValue(W + g * i, d[e[g]], "*");
      for (let g = 0; g < E; g++) a.setValue(H + g * i, w[g], "*"), a.setValue(Lt + g * i, p[o[g]], "*");
      if (c && !h) {
        let { handle: g, outputPreferredLocations: $, outputPreferredLocationsEncoded: et } = c;
        if (d.length !== b) throw new Error(`input count from feeds (${b}) is expected to be always equal to model's input count (${d.length}).`);
        K("wasm bindInputsOutputs");
        for (let B = 0; B < b; B++) {
          let j = e[B];
          await a._OrtBindInput(g, d[j], A[B]) !== 0 && S(`Can't bind input[${B}] for session=${t}.`);
        }
        for (let B = 0; B < E; B++) {
          let j = o[B];
          n[B]?.[3] ? (C.push(w[B]), a._OrtBindOutput(g, p[j], w[B], 0) !== 0 && S(`Can't bind pre-allocated output[${B}] for session=${t}.`)) : a._OrtBindOutput(g, p[j], 0, et[j]) !== 0 && S(`Can't bind output[${B}] to ${$[B]} for session=${t}.`);
        }
        Q("wasm bindInputsOutputs"), de.set(t, [f, d, p, c, l, true]);
      }
      a.jsepOnRunStart?.(f), a.webnnOnRunStart?.(f);
      let D;
      c ? D = await a._OrtRunWithBinding(f, c.handle, E, H, y) : D = await a._OrtRun(f, W, x, b, Lt, E, H, y), D !== 0 && S("failed to call OrtRun().");
      let J = [], At = [];
      K("wasm ProcessOutputTensor");
      for (let g = 0; g < E; g++) {
        let $ = Number(a.getValue(H + g * i, "*"));
        if ($ === w[g] || C.includes(w[g])) {
          J.push(n[g]), $ !== w[g] && a._OrtReleaseTensor($) !== 0 && S("Can't release tensor.");
          continue;
        }
        let et = a.stackSave(), B = a.stackAlloc(4 * i), j = false, O, R = 0;
        try {
          a._OrtGetTensorData($, B, B + i, B + 2 * i, B + 3 * i) !== 0 && S(`Can't access output tensor data on index ${g}.`);
          let tt = i === 4 ? "i32" : "i64", Ae = Number(a.getValue(B, tt));
          R = a.getValue(B + i, "*");
          let vt = a.getValue(B + i * 2, "*"), jr = Number(a.getValue(B + i * 3, tt)), Y = [];
          for (let P = 0; P < jr; P++) Y.push(Number(a.getValue(vt + P * i, tt)));
          a._OrtFree(vt) !== 0 && S("Can't free memory for tensor dims.");
          let X = Y.reduce((P, M) => P * M, 1);
          O = ze(Ae);
          let ye = c?.outputPreferredLocations[o[g]];
          if (O === "string") {
            if (ye === "gpu-buffer" || ye === "ml-tensor") throw new Error("String tensor is not supported on GPU.");
            let P = [];
            for (let M = 0; M < X; M++) {
              let Z = a.getValue(R + M * i, "*"), be = a.getValue(R + (M + 1) * i, "*"), rt = M === X - 1 ? void 0 : be - Z;
              P.push(a.UTF8ToString(Z, rt));
            }
            J.push([O, Y, P, "cpu"]);
          } else if (ye === "gpu-buffer" && X > 0) {
            let P = a.webgpuGetBuffer;
            if (!P) throw new Error('preferredLocation "gpu-buffer" is not supported without using WebGPU.');
            let M = P(R), Z = le(Ae, X);
            if (Z === void 0 || !Ve(O)) throw new Error(`Unsupported data type: ${O}`);
            j = true;
            {
              a.webgpuRegisterBuffer(M, t, R);
              let be = a.webgpuCreateDownloader(M, Z, t);
              J.push([O, Y, { gpuBuffer: M, download: async () => {
                let rt = await be();
                return new (fe(O))(rt);
              }, dispose: () => {
                a._OrtReleaseTensor($) !== 0 && S("Can't release tensor.");
              } }, "gpu-buffer"]);
            }
          } else if (ye === "ml-tensor" && X > 0) {
            let P = a.webnnEnsureTensor, M = a.webnnIsGraphInputOutputTypeSupported;
            if (!P || !M) throw new Error('preferredLocation "ml-tensor" is not supported without using WebNN.');
            if (le(Ae, X) === void 0 || !je(O)) throw new Error(`Unsupported data type: ${O}`);
            if (!M(t, O, false)) throw new Error(`preferredLocation "ml-tensor" for ${O} output is not supported by current WebNN Context.`);
            let be = await P(t, R, Ae, Y, false);
            j = true, J.push([O, Y, { mlTensor: be, download: a.webnnCreateMLTensorDownloader(R, O), dispose: () => {
              a.webnnReleaseTensorId(R), a._OrtReleaseTensor($);
            } }, "ml-tensor"]);
          } else if (ye === "ml-tensor-cpu-output" && X > 0) {
            let P = a.webnnCreateMLTensorDownloader(R, O)(), M = J.length;
            j = true, At.push((async () => {
              let Z = [M, await P];
              return a.webnnReleaseTensorId(R), a._OrtReleaseTensor($), Z;
            })()), J.push([O, Y, [], "cpu"]);
          } else {
            let P = fe(O), M = new P(X);
            new Uint8Array(M.buffer, M.byteOffset, M.byteLength).set(a.HEAPU8.subarray(R, R + M.byteLength)), J.push([O, Y, M, "cpu"]);
          }
        } finally {
          a.stackRestore(et), O === "string" && R && a._free(R), j || a._OrtReleaseTensor($);
        }
      }
      c && !l && (a._OrtClearBoundOutputs(c.handle) !== 0 && S("Can't clear bound outputs."), de.set(t, [f, d, p, c, l, false]));
      for (let [g, $] of await Promise.all(At)) J[g][2] = $;
      return Q("wasm ProcessOutputTensor"), J;
    } finally {
      a.webnnOnRunEnd?.(f), a.stackRestore(k), r.forEach((D) => {
        D && D[3] === "gpu-buffer" && a.webgpuUnregisterBuffer(D[2].gpuBuffer);
      }), n.forEach((D) => {
        D && D[3] === "gpu-buffer" && a.webgpuUnregisterBuffer(D[2].gpuBuffer);
      }), A.forEach((D) => a._OrtReleaseTensor(D)), w.forEach((D) => a._OrtReleaseTensor(D)), L.forEach((D) => a._free(D)), y !== 0 && a._OrtReleaseRunOptions(y), m.forEach((D) => a._free(D));
    }
  }, Fe = (t) => {
    let e = I(), r = de.get(t);
    if (!r) throw new Error("invalid session id");
    let o = r[0], n = e._OrtEndProfiling(o);
    n === 0 && S("Can't get an profile file name."), e._OrtFree(n);
  }, We = (t) => {
    let e = [];
    for (let r of t) {
      let o = r[2];
      !Array.isArray(o) && "buffer" in o && e.push(o.buffer);
    }
    return e;
  };
});
var pe;
var z;
var Le;
var Xe;
var Ze;
var Ye;
var Et;
var St;
var me;
var he;
var Sn;
var Cr;
var Pr;
var _r;
var Rr;
var Nr;
var Fr;
var Wr;
var It = T(() => {
  "use strict";
  ee();
  pt();
  te();
  De();
  pe = () => !!v.wasm.proxy && typeof document < "u", Le = false, Xe = false, Ze = false, St = /* @__PURE__ */ new Map(), me = (t, e) => {
    let r = St.get(t);
    r ? r.push(e) : St.set(t, [e]);
  }, he = () => {
    if (Le || !Xe || Ze || !z) throw new Error("worker not ready");
  }, Sn = (t) => {
    switch (t.data.type) {
      case "init-wasm":
        Le = false, t.data.err ? (Ze = true, Et[1](t.data.err)) : (Xe = true, Et[0]()), Ye && (URL.revokeObjectURL(Ye), Ye = void 0);
        break;
      case "init-ep":
      case "copy-from":
      case "create":
      case "release":
      case "run":
      case "end-profiling": {
        let e = St.get(t.data.type);
        t.data.err ? e.shift()[1](t.data.err) : e.shift()[0](t.data.out);
        break;
      }
      default:
    }
  }, Cr = async () => {
    if (!Xe) {
      if (Le) throw new Error("multiple calls to 'initWasm()' detected.");
      if (Ze) throw new Error("previous call to 'initWasm()' failed.");
      if (Le = true, pe()) return new Promise((t, e) => {
        z?.terminate(), dr().then(([r, o]) => {
          try {
            z = o, z.onerror = (s) => e(s), z.onmessage = Sn, Et = [t, e];
            let n = { type: "init-wasm", in: v };
            if (!n.in.wasm.wasmPaths && r) {
              let s = ke();
              s && (n.in.wasm.wasmPaths = s);
            }
            z.postMessage(n), Ye = r;
          } catch (n) {
            e(n);
          }
        }, e);
      });
      try {
        await Ue(v.wasm), await Ce(v), Xe = true;
      } catch (t) {
        throw Ze = true, t;
      } finally {
        Le = false;
      }
    }
  }, Pr = async (t) => {
    if (pe()) return he(), new Promise((e, r) => {
      me("init-ep", [e, r]);
      let o = { type: "init-ep", in: { epName: t, env: v } };
      z.postMessage(o);
    });
    await Pe(v, t);
  }, _r = async (t) => pe() ? (he(), new Promise((e, r) => {
    me("copy-from", [e, r]);
    let o = { type: "copy-from", in: { buffer: t } };
    z.postMessage(o, [t.buffer]);
  })) : ge(t), Rr = async (t, e) => {
    if (pe()) {
      if (e?.preferredOutputLocation) throw new Error('session option "preferredOutputLocation" is not supported for proxy.');
      return he(), new Promise((r, o) => {
        me("create", [r, o]);
        let n = { type: "create", in: { model: t, options: { ...e } } }, s = [];
        t instanceof Uint8Array && s.push(t.buffer), z.postMessage(n, s);
      });
    } else return _e(t, e);
  }, Nr = async (t) => {
    if (pe()) return he(), new Promise((e, r) => {
      me("release", [e, r]);
      let o = { type: "release", in: t };
      z.postMessage(o);
    });
    Re(t);
  }, Fr = async (t, e, r, o, n, s) => {
    if (pe()) {
      if (r.some((a) => a[3] !== "cpu")) throw new Error("input tensor on GPU is not supported for proxy.");
      if (n.some((a) => a)) throw new Error("pre-allocated output tensor is not supported for proxy.");
      return he(), new Promise((a, i) => {
        me("run", [a, i]);
        let u = r, f = { type: "run", in: { sessionId: t, inputIndices: e, inputs: u, outputIndices: o, options: s } };
        z.postMessage(f, We(u));
      });
    } else return Ne(t, e, r, o, n, s);
  }, Wr = async (t) => {
    if (pe()) return he(), new Promise((e, r) => {
      me("end-profiling", [e, r]);
      let o = { type: "end-profiling", in: t };
      z.postMessage(o);
    });
    Fe(t);
  };
});
var kr;
var In;
var Ke;
var Gr = T(() => {
  "use strict";
  ee();
  It();
  ce();
  Oe();
  bt();
  kr = (t, e) => {
    switch (t.location) {
      case "cpu":
        return [t.type, t.dims, t.data, "cpu"];
      case "gpu-buffer":
        return [t.type, t.dims, { gpuBuffer: t.gpuBuffer }, "gpu-buffer"];
      case "ml-tensor":
        return [t.type, t.dims, { mlTensor: t.mlTensor }, "ml-tensor"];
      default:
        throw new Error(`invalid data location: ${t.location} for ${e()}`);
    }
  }, In = (t) => {
    switch (t[3]) {
      case "cpu":
        return new V(t[0], t[2], t[1]);
      case "gpu-buffer": {
        let e = t[0];
        if (!Ve(e)) throw new Error(`not supported data type: ${e} for deserializing GPU tensor`);
        let { gpuBuffer: r, download: o, dispose: n } = t[2];
        return V.fromGpuBuffer(r, { dataType: e, dims: t[1], download: o, dispose: n });
      }
      case "ml-tensor": {
        let e = t[0];
        if (!je(e)) throw new Error(`not supported data type: ${e} for deserializing MLTensor tensor`);
        let { mlTensor: r, download: o, dispose: n } = t[2];
        return V.fromMLTensor(r, { dataType: e, dims: t[1], download: o, dispose: n });
      }
      default:
        throw new Error(`invalid data location: ${t[3]}`);
    }
  }, Ke = class {
    async fetchModelAndCopyToWasmMemory(e) {
      return _r(await Ie(e));
    }
    async loadModel(e, r) {
      ae();
      let o;
      typeof e == "string" ? o = await this.fetchModelAndCopyToWasmMemory(e) : o = e, [this.sessionId, this.inputNames, this.outputNames, this.inputMetadata, this.outputMetadata] = await Rr(o, r), ie();
    }
    async dispose() {
      return Nr(this.sessionId);
    }
    async run(e, r, o) {
      ae();
      let n = [], s = [];
      Object.entries(e).forEach((c) => {
        let l = c[0], h = c[1], b = this.inputNames.indexOf(l);
        if (b === -1) throw new Error(`invalid input '${l}'`);
        n.push(h), s.push(b);
      });
      let a = [], i = [];
      Object.entries(r).forEach((c) => {
        let l = c[0], h = c[1], b = this.outputNames.indexOf(l);
        if (b === -1) throw new Error(`invalid output '${l}'`);
        a.push(h), i.push(b);
      });
      let u = n.map((c, l) => kr(c, () => `input "${this.inputNames[s[l]]}"`)), f = a.map((c, l) => c ? kr(c, () => `output "${this.outputNames[i[l]]}"`) : null), d = await Fr(this.sessionId, s, u, i, f, o), p = {};
      for (let c = 0; c < d.length; c++) p[this.outputNames[i[c]]] = a[c] ?? In(d[c]);
      return ie(), p;
    }
    startProfiling() {
    }
    endProfiling() {
      Wr(this.sessionId);
    }
  };
});
var zr = {};
ve(zr, { OnnxruntimeWebAssemblyBackend: () => Qe, initializeFlags: () => $r, wasmBackend: () => Ln });
var $r;
var Qe;
var Ln;
var Vr = T(() => {
  "use strict";
  ee();
  It();
  Gr();
  $r = () => {
    (typeof v.wasm.initTimeout != "number" || v.wasm.initTimeout < 0) && (v.wasm.initTimeout = 0);
    let t = v.wasm.simd;
    if (typeof t != "boolean" && t !== void 0 && t !== "fixed" && t !== "relaxed" && (console.warn(`Property "env.wasm.simd" is set to unknown value "${t}". Reset it to \`false\` and ignore SIMD feature checking.`), v.wasm.simd = false), typeof v.wasm.proxy != "boolean" && (v.wasm.proxy = false), typeof v.wasm.trace != "boolean" && (v.wasm.trace = false), typeof v.wasm.numThreads != "number" || !Number.isInteger(v.wasm.numThreads) || v.wasm.numThreads <= 0) if (typeof self < "u" && !self.crossOriginIsolated) v.wasm.numThreads = 1;
    else {
      let e = typeof navigator > "u" ? ot("node:os").cpus().length : navigator.hardwareConcurrency;
      v.wasm.numThreads = Math.min(4, Math.ceil((e || 1) / 2));
    }
  }, Qe = class {
    async init(e) {
      $r(), await Cr(), await Pr(e);
    }
    async createInferenceSessionHandler(e, r) {
      let o = new Ke();
      return await o.loadModel(e, r), o;
    }
  }, Ln = new Qe();
});
ee();
ee();
ee();
var rr = "1.31.0-dev.20260914-8d85527a0";
var Ls = dt;
{
  let t = (Vr(), st(zr)).wasmBackend;
  oe("webgpu", t, 5), oe("webnn", t, 5), oe("cpu", t, 10), oe("wasm", t, 10);
}
Object.defineProperty(v.versions, "web", { value: rr, enumerable: true });

// node_modules/@huggingface/tokenizers/dist/tokenizers.mjs
var DictionarySplitter = class {
  /**
   * @param dictionary The dictionary of words to use for splitting.
   */
  constructor(dictionary) {
    this.trie = this._build_trie(dictionary);
  }
  /**
   * Builds a trie from the given dictionary.
   * @param dictionary The dictionary of words to build the trie from.
   * @returns The root node of the trie.
   * @private
   */
  _build_trie(dictionary) {
    const trie = /* @__PURE__ */ Object.create(null);
    for (const word of dictionary) {
      let node = trie;
      for (let i = 0; i < word.length; ++i) {
        const char = word[i];
        node = node[char] ??= /* @__PURE__ */ Object.create(null);
      }
      node.end = word;
    }
    return trie;
  }
  /**
   * Splits the input text into tokens based on the dictionary.
   * @param text The input text to split.
   * @returns An array of tokens.
   */
  split(text) {
    const result = [];
    const n = text.length;
    let start = 0;
    let i = 0;
    while (i < n) {
      let node = this.trie;
      let match = null;
      let j = i;
      while (j < n && (node = node[text[j]])) {
        if (node.end) {
          match = node.end;
        }
        ++j;
      }
      if (match) {
        if (i > start) {
          result.push(text.slice(start, i));
        }
        result.push(match);
        i += match.length;
        start = i;
      } else {
        ++i;
      }
    }
    if (start < n) {
      result.push(text.slice(start));
    }
    return result;
  }
};
var DictionarySplitter_default = DictionarySplitter;
var AddedToken = class {
  /**
   * Creates a new instance of AddedToken.
   * @param config Added token configuration object.
   */
  constructor(config) {
    this.content = config.content;
    this.id = config.id;
    this.single_word = config.single_word ?? false;
    this.lstrip = config.lstrip ?? false;
    this.rstrip = config.rstrip ?? false;
    this.special = config.special ?? false;
    this.normalized = config.normalized ?? !this.special;
  }
};
var AddedToken_default = AddedToken;
var compile_unicode_regexp = (source, flags) => {
  try {
    return new RegExp(source, flags);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    const property_names = /* @__PURE__ */ new Map();
    const rewritten = source.replace(
      /(\\[pP])\{([^}=]+)\}/g,
      (text, p, n, offset) => {
        let preceding_backslashes = 0;
        for (let i = offset - 1; i >= 0 && source[i] === "\\"; --i) {
          ++preceding_backslashes;
        }
        if (preceding_backslashes % 2 === 1) return text;
        let property_name = property_names.get(n);
        if (property_name === void 0) {
          try {
            new RegExp(`\\p{${n}}`, "u");
            property_name = n;
          } catch {
            property_name = `Script=${n}`;
          }
          property_names.set(n, property_name);
        }
        return `${p}{${property_name}}`;
      }
    );
    if (rewritten === source) throw error;
    try {
      return new RegExp(rewritten, flags);
    } catch {
      throw error;
    }
  }
};
var clean_up_tokenization = (text) => text.replace(/ \./g, ".").replace(/ \?/g, "?").replace(/ \!/g, "!").replace(/ ,/g, ",").replace(/ \' /g, "'").replace(/ n't/g, "n't").replace(/ 'm/g, "'m").replace(/ 's/g, "'s").replace(/ 've/g, "'ve").replace(/ 're/g, "'re");
var create_pattern = (pattern, invert = true) => {
  if (pattern.Regex !== void 0) {
    const regex = rewrite_oniguruma_to_js(
      normalize_bloom_split_char_class(pattern.Regex)
    );
    return compile_unicode_regexp(regex, "gu");
  } else if (pattern.String !== void 0) {
    const escaped = escape_reg_exp(pattern.String);
    return new RegExp(invert ? escaped : `(${escaped})`, "gu");
  } else {
    console.warn("Unknown pattern type:", pattern);
    return null;
  }
};
var UNICODE_WORD_CHARS_IN_CLASS = "\\p{Alphabetic}\\p{M}\\p{Nd}\\p{Pc}";
var UNICODE_WORD_CHARS = `${UNICODE_WORD_CHARS_IN_CLASS}\\u00B2\\u00B3\\u00B9\\u00BC-\\u00BE`;
var UNICODE_WORD_CLASS = `[${UNICODE_WORD_CHARS}]`;
var UNICODE_NON_WORD_CLASS = `[^${UNICODE_WORD_CHARS}]`;
var UNICODE_WORD_BOUNDARY = `(?:(?<!${UNICODE_WORD_CLASS})(?=${UNICODE_WORD_CLASS})|(?<=${UNICODE_WORD_CLASS})(?!${UNICODE_WORD_CLASS}))`;
var UNICODE_NON_WORD_BOUNDARY = `(?:(?<!${UNICODE_WORD_CLASS})(?!${UNICODE_WORD_CLASS})|(?<=${UNICODE_WORD_CLASS})(?=${UNICODE_WORD_CLASS}))`;
var LINE_START_ANCHOR = "(?:(?<![\\s\\S])|(?<=\\n))";
var LINE_END_ANCHOR = "(?:(?=\\n)|(?![\\s\\S]))";
var HEX_DIGIT_CHARS = "0-9A-Fa-f";
var ESCAPE_REWRITES = /* @__PURE__ */ new Map([
  ["A", "(?<![\\s\\S])"],
  ["z", "(?![\\s\\S])"],
  ["Z", "(?=\\n?(?![\\s\\S]))"],
  // \Z permits a single optional final \n (not \r\n)
  ["h", `[${HEX_DIGIT_CHARS}]`],
  ["H", `[^${HEX_DIGIT_CHARS}]`],
  ["w", UNICODE_WORD_CLASS],
  ["W", UNICODE_NON_WORD_CLASS],
  ["d", "\\p{Nd}"],
  ["D", "\\P{Nd}"],
  ["s", "\\p{White_Space}"],
  // JS \s wrongly adds U+FEFF and misses \x85
  ["S", "\\P{White_Space}"],
  ["b", UNICODE_WORD_BOUNDARY],
  ["B", UNICODE_NON_WORD_BOUNDARY],
  ["a", "\\x07"],
  ["e", "\\x1B"]
]);
var CLASS_ESCAPE_REWRITES = /* @__PURE__ */ new Map([
  ["h", HEX_DIGIT_CHARS],
  ["w", UNICODE_WORD_CHARS_IN_CLASS],
  ["d", "\\p{Nd}"],
  ["D", "\\P{Nd}"],
  ["s", "\\p{White_Space}"],
  ["S", "\\P{White_Space}"],
  ["a", "\\x07"],
  ["e", "\\x1B"]
]);
var CLASS_COMPLEMENT_ALTERNATIVES = /* @__PURE__ */ new Map([
  ["W", `[^${UNICODE_WORD_CHARS_IN_CLASS}]`],
  ["H", `[^${HEX_DIGIT_CHARS}]`]
]);
var RAW_WHITESPACE_ESCAPES = /* @__PURE__ */ new Map([
  ["\n", "\\n"],
  ["\r", "\\r"],
  ["	", "\\t"],
  ["\f", "\\f"],
  ["\v", "\\v"]
]);
var POSIX_CLASS_FRAGMENTS = /* @__PURE__ */ new Map([
  ["alpha", "\\p{Alphabetic}"],
  ["alnum", "\\p{Alphabetic}\\p{Nd}"],
  ["digit", "\\p{Nd}"],
  ["lower", "\\p{Lowercase}"],
  ["upper", "\\p{Uppercase}"],
  ["space", "\\p{White_Space}"],
  ["blank", "\\t\\p{Zs}"],
  ["punct", "\\p{P}\\p{S}"],
  ["cntrl", "\\p{Cc}"],
  ["word", UNICODE_WORD_CHARS_IN_CLASS],
  ["xdigit", HEX_DIGIT_CHARS]
]);
var JS_SYNTAX_CHARS = "^$\\.*+?()[]{}|/";
var GROUP_PREFIX_RE = /^\(\?(?:<[=!]|<[A-Za-z_][A-Za-z0-9_]*>|[:=!>])/;
var BRACED_ESCAPE_RE = /^\\([pPxu])\{([^}]*)\}/;
var QUANTIFIER_BRACE_RE = /^\{(\d+(?:,\d*)?|,\d+)\}/;
var POSIX_BRACKET_RE = /^\[:(\^?)(\p{Alphabetic}+):\]/u;
var EMPTY_NEGATED_POSIX_BRACKET_RE = /^\[:\^:\]/;
var UNSUPPORTED_POSIX_BRACKET_RE = /^\[(?:\.[^\]]*\.\]|=[^\]]*=\])/;
var FIXED_WIDTH_ESCAPE_RE = /^(?:\\x[0-9A-Fa-f]{2}|\\u[0-9A-Fa-f]{4}|\\c[A-Za-z])/;
var is_ascii_letter = (char) => char >= "A" && char <= "Z" || char >= "a" && char <= "z";
var character_at = (text, index) => String.fromCodePoint(text.codePointAt(index));
var get_ascii_folded_hex_atom = (hex) => {
  if (!/^[0-9A-Fa-f]{1,8}$/.test(hex)) return null;
  const code_point = Number.parseInt(hex, 16);
  if (code_point > 127) return null;
  const letter = String.fromCharCode(code_point);
  return is_ascii_letter(letter) ? `[${letter.toLowerCase()}${letter.toUpperCase()}]` : null;
};
var normalize_bloom_split_char_class = (regex) => regex.replace(/\[\^\(\\s\|\[([^\]]+)\]\)\]/g, "[^()|\\s$1]");
var ANY_CODE_POINT = "[\\s\\S]";
var MAX_CHARACTER_CLASS_NESTING_DEPTH = 256;
var create_character_class_operand = () => ({
  fragment: "",
  alternatives: [],
  tail: null,
  contains_complex_set: false
});
var throw_character_class_range_error = (index) => {
  throw new SyntaxError(
    `Unsupported range with a set-valued character-class operand at index ${index}`
  );
};
var add_character_class_atom = (operand, atom, index, contains_complex_set = true) => {
  if (operand.tail === "range") throw_character_class_range_error(index);
  operand.alternatives.push(atom);
  operand.tail = "set";
  operand.contains_complex_set = operand.contains_complex_set || contains_complex_set;
};
var append_character_class_fragment = (operand, fragment, set_valued = false, index = -1) => {
  if (set_valued && operand.tail === "range") {
    throw_character_class_range_error(index);
  }
  if (operand.tail === "range") {
    operand.fragment += fragment;
    operand.tail = "complete_range";
    return;
  }
  operand.fragment += fragment;
  operand.tail = set_valued ? "set" : "scalar";
  operand.contains_complex_set = operand.contains_complex_set || set_valued;
};
var rewrite_character_class_escape = (regex, index, operand) => {
  const braced = BRACED_ESCAPE_RE.exec(regex.slice(index));
  if (braced) {
    const [text, kind, body] = braced;
    if (kind === "P" && body === "Word") {
      add_character_class_atom(
        operand,
        `[^${UNICODE_WORD_CHARS_IN_CLASS}]`,
        index
      );
    } else {
      const replacement2 = kind === "x" ? `\\u{${body}}` : kind === "p" && body === "Word" ? UNICODE_WORD_CHARS_IN_CLASS : text;
      append_character_class_fragment(
        operand,
        replacement2,
        kind === "p" || kind === "P",
        index
      );
    }
    return index + text.length;
  }
  const fixed_width = FIXED_WIDTH_ESCAPE_RE.exec(regex.slice(index));
  if (fixed_width) {
    append_character_class_fragment(operand, fixed_width[0]);
    return index + fixed_width[0].length;
  }
  if (index + 1 >= regex.length) {
    throw new SyntaxError(
      `Unterminated escape in character class at index ${index}`
    );
  }
  const next = character_at(regex, index + 1);
  const next_end = index + 1 + next.length;
  const raw_whitespace = RAW_WHITESPACE_ESCAPES.get(next);
  if (raw_whitespace !== void 0) {
    append_character_class_fragment(operand, raw_whitespace);
    return next_end;
  }
  const complement = CLASS_COMPLEMENT_ALTERNATIVES.get(next);
  if (complement !== void 0) {
    add_character_class_atom(operand, complement, index);
    return next_end;
  }
  const rewrite = CLASS_ESCAPE_REWRITES.get(next);
  let replacement;
  let set_valued = false;
  if (rewrite !== void 0) {
    replacement = rewrite;
    set_valued = next !== "a" && next !== "e";
  } else if (/[A-Za-z0-9]/.test(next)) {
    replacement = `\\${next}`;
  } else if (JS_SYNTAX_CHARS.includes(next) || next === "-") {
    replacement = `\\${next}`;
  } else {
    replacement = next;
  }
  append_character_class_fragment(operand, replacement, set_valued, index);
  return next_end;
};
var compile_character_set_union = (pieces) => {
  if (pieces.length === 1) return pieces[0];
  return `(?:(?=(?:${pieces.join("|")}))${ANY_CODE_POINT})`;
};
var compile_character_class_operand = (operand) => {
  const pieces = operand.fragment.length === 0 ? operand.alternatives : [`[${operand.fragment}]`, ...operand.alternatives];
  return compile_character_set_union(pieces);
};
var get_ascii_fold_additions = (positive_atom) => {
  const membership = compile_unicode_regexp(`^(?:${positive_atom})$`, "u");
  let additions = "";
  for (let offset = 0; offset < 26; ++offset) {
    const upper = String.fromCharCode(65 + offset);
    const lower = String.fromCharCode(97 + offset);
    const has_upper = membership.test(upper);
    const has_lower = membership.test(lower);
    if (has_upper !== has_lower) additions += has_upper ? lower : upper;
  }
  return additions;
};
var parse_character_class = (regex, start, ascii_fold, apply_ascii_fold = true, nesting_depth = 1) => {
  if (nesting_depth > MAX_CHARACTER_CLASS_NESTING_DEPTH) {
    throw new SyntaxError(
      `Maximum character-class nesting depth of ${MAX_CHARACTER_CLASS_NESTING_DEPTH} exceeded at index ${start}`
    );
  }
  let i = start + 1;
  const negated = regex[i] === "^";
  if (negated) ++i;
  const first_content_index = i;
  const operands = [create_character_class_operand()];
  let operand = operands[0];
  let contains_nested_negated_complex_set = false;
  while (i < regex.length) {
    const char = character_at(regex, i);
    if (char === "\\") {
      i = rewrite_character_class_escape(regex, i, operand);
      continue;
    }
    if (char === "]") {
      if (i === first_content_index) {
        append_character_class_fragment(operand, "\\]");
        ++i;
        continue;
      }
      if (operand.tail === null) {
        if (operands.length > 1) {
          throw new SyntaxError(
            `Malformed character-class intersection with an empty operand at index ${i}`
          );
        }
        throw new SyntaxError(`Empty character class at index ${start}`);
      }
      const contains_complex_set = operands.some(
        (candidate) => candidate.contains_complex_set
      );
      if (negated && operands.length > 1 && contains_nested_negated_complex_set) {
        throw new SyntaxError(
          `Unsupported outer-negated character-class intersection with a nested negated class containing a Unicode property, POSIX class, or shorthand at index ${start}`
        );
      }
      const first_atom = compile_character_class_operand(operands[0]);
      let positive_atom = first_atom;
      if (operands.length > 1) {
        let lookaheads = "";
        for (let j = 1; j < operands.length; ++j) {
          lookaheads += `(?=${compile_character_class_operand(operands[j])})`;
        }
        positive_atom = `(?:${lookaheads}${first_atom})`;
      }
      const is_direct_class = operands.length === 1 && operand.alternatives.length === 0;
      let direct_fragment = operand.fragment;
      if (ascii_fold && apply_ascii_fold) {
        const additions = get_ascii_fold_additions(positive_atom);
        if (additions.length > 0) {
          if (is_direct_class) {
            direct_fragment += additions;
            positive_atom = `[${direct_fragment}]`;
          } else {
            positive_atom = compile_character_set_union([
              positive_atom,
              `[${additions}]`
            ]);
          }
        }
      }
      const atom = negated ? is_direct_class ? `[^${direct_fragment}]` : `(?:(?!${positive_atom})${ANY_CODE_POINT})` : positive_atom;
      return {
        atom,
        end: i + 1,
        negated,
        contains_complex_set,
        contains_nested_negated_complex_set
      };
    }
    if (regex.startsWith("&&", i)) {
      if (operand.tail === null) {
        throw new SyntaxError(
          `Malformed character-class intersection with an empty operand at index ${i}`
        );
      }
      operand = create_character_class_operand();
      operands.push(operand);
      i += 2;
      continue;
    }
    if (char === "[") {
      const suffix = regex.slice(i);
      if (EMPTY_NEGATED_POSIX_BRACKET_RE.test(suffix)) {
        throw new SyntaxError(
          `Malformed empty negated POSIX character class at index ${i}`
        );
      }
      const posix = POSIX_BRACKET_RE.exec(suffix);
      if (posix) {
        const [, posix_negated, name] = posix;
        const fragment = POSIX_CLASS_FRAGMENTS.get(name);
        if (fragment === void 0) {
          throw new SyntaxError(
            `Unsupported POSIX character class "${name}" at index ${i}`
          );
        }
        if (ascii_fold && posix_negated && (name === "lower" || name === "upper")) {
          throw new SyntaxError(
            `Unsupported negated POSIX ${name} class inside an inline case-insensitive group`
          );
        }
        if (posix_negated) {
          add_character_class_atom(operand, `[^${fragment}]`, i);
        } else {
          append_character_class_fragment(operand, fragment, true, i);
        }
        i += posix[0].length;
        continue;
      }
      if (UNSUPPORTED_POSIX_BRACKET_RE.test(suffix)) {
        throw new SyntaxError(
          `Unsupported POSIX collating or equivalence bracket expression at index ${i}`
        );
      }
      const nested = parse_character_class(
        regex,
        i,
        ascii_fold,
        false,
        nesting_depth + 1
      );
      add_character_class_atom(
        operand,
        nested.atom,
        i,
        nested.contains_complex_set
      );
      contains_nested_negated_complex_set ||= nested.contains_nested_negated_complex_set || nested.negated && nested.contains_complex_set;
      i = nested.end;
      continue;
    }
    if (char === "-") {
      const is_terminal_literal = regex[i + 1] === "]" || regex.startsWith("&&", i + 1);
      if (operand.tail === "set" && !is_terminal_literal) {
        throw_character_class_range_error(i);
      }
      if (operand.tail === null || operand.tail === "range" || operand.tail === "complete_range" || is_terminal_literal) {
        append_character_class_fragment(operand, "\\-");
      } else {
        operand.fragment += "-";
        operand.tail = "range";
      }
      ++i;
      continue;
    }
    append_character_class_fragment(
      operand,
      char === "^" && operand.fragment.length === 0 ? "\\^" : char
    );
    i += char.length;
  }
  throw new SyntaxError(
    `${operands.length > 1 ? "Unterminated character-class intersection" : "Unterminated character class"} at index ${start}`
  );
};
var rewrite_oniguruma_to_js = (regex) => {
  let out = "";
  let atom_start = -1;
  let last_was_quantifier = false;
  let ascii_fold = false;
  const group_states = [];
  const emit_atom = (text) => {
    atom_start = out.length;
    out += text;
    last_was_quantifier = false;
  };
  for (let i = 0; i < regex.length; ) {
    const char = character_at(regex, i);
    if (char === "\\") {
      const braced = BRACED_ESCAPE_RE.exec(regex.slice(i));
      if (braced) {
        const [text, kind, body] = braced;
        let replacement2 = text;
        if (kind === "x") {
          const code_point_escape = `\\u{${body}}`;
          replacement2 = ascii_fold ? get_ascii_folded_hex_atom(body) ?? code_point_escape : code_point_escape;
        } else if (body === "Word") {
          replacement2 = kind === "p" ? UNICODE_WORD_CLASS : UNICODE_NON_WORD_CLASS;
        }
        emit_atom(replacement2);
        i += text.length;
        continue;
      }
      const fixed_width = FIXED_WIDTH_ESCAPE_RE.exec(regex.slice(i));
      if (fixed_width) {
        const text = fixed_width[0];
        const replacement2 = ascii_fold && text[1] !== "c" ? get_ascii_folded_hex_atom(text.slice(2)) ?? text : text;
        emit_atom(replacement2);
        i += text.length;
        continue;
      }
      if (i + 1 >= regex.length) {
        out += char;
        break;
      }
      const next = character_at(regex, i + 1);
      i += 1 + next.length;
      if (next === "G") {
        continue;
      }
      const raw_whitespace = RAW_WHITESPACE_ESCAPES.get(next);
      if (raw_whitespace !== void 0) {
        emit_atom(raw_whitespace);
        continue;
      }
      const rewrite = ESCAPE_REWRITES.get(next);
      let replacement;
      if (rewrite !== void 0) {
        replacement = rewrite;
      } else if (/[A-Za-z0-9]/.test(next)) {
        replacement = `\\${next}`;
      } else if (JS_SYNTAX_CHARS.includes(next)) {
        replacement = `\\${next}`;
      } else {
        replacement = next;
      }
      emit_atom(replacement);
      continue;
    }
    switch (char) {
      case "[": {
        const parsed = parse_character_class(regex, i, ascii_fold);
        emit_atom(parsed.atom);
        i = parsed.end;
        continue;
      }
      case "]":
        emit_atom("\\]");
        ++i;
        continue;
      case ".":
        emit_atom("[^\\n]");
        ++i;
        continue;
      case "^":
        emit_atom(LINE_START_ANCHOR);
        ++i;
        continue;
      case "$":
        emit_atom(LINE_END_ANCHOR);
        ++i;
        continue;
      case "(": {
        const inline_case_insensitive = regex.startsWith("(?i:", i);
        const source_prefix = inline_case_insensitive ? "(?i:" : GROUP_PREFIX_RE.exec(regex.slice(i))?.[0] ?? "(";
        const output_prefix = inline_case_insensitive ? "(?:" : source_prefix === "(?>" ? "(?:" : source_prefix;
        group_states.push([out.length, ascii_fold]);
        if (inline_case_insensitive) ascii_fold = true;
        out += output_prefix;
        last_was_quantifier = false;
        i += source_prefix.length;
        continue;
      }
      case ")":
        out += char;
        [atom_start, ascii_fold] = group_states.pop() ?? [-1, false];
        last_was_quantifier = false;
        ++i;
        continue;
      case "|":
        out += char;
        atom_start = -1;
        last_was_quantifier = false;
        ++i;
        continue;
      case "{": {
        const quant = QUANTIFIER_BRACE_RE.exec(regex.slice(i));
        if (!quant || atom_start < 0) {
          emit_atom("\\{");
          ++i;
          continue;
        }
        const body = quant[1].startsWith(",") ? `0${quant[1]}` : quant[1];
        i += quant[0].length;
        const following = regex[i];
        if (following === "+" || following === "*") {
          out = `${out.slice(0, atom_start)}(?:${out.slice(atom_start)}{${body}})${following}`;
          ++i;
        } else {
          out += `{${body}}`;
        }
        last_was_quantifier = true;
        continue;
      }
      case "}":
        emit_atom("\\}");
        ++i;
        continue;
      case "+":
        if (last_was_quantifier) {
          ++i;
          continue;
        }
        out += char;
        last_was_quantifier = true;
        ++i;
        continue;
      case "*":
      case "?":
        out += char;
        last_was_quantifier = true;
        ++i;
        continue;
      default:
        emit_atom(
          ascii_fold && is_ascii_letter(char) ? `[${char.toLowerCase()}${char.toUpperCase()}]` : char
        );
        i += char.length;
        continue;
    }
  }
  return out;
};
var escape_reg_exp = (string) => string.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
var fuse_unk = (arr, tokens_to_ids, unk_token_id) => {
  const fused = [];
  let i = 0;
  while (i < arr.length) {
    fused.push(arr[i]);
    const token_id = tokens_to_ids.get(arr[i]) ?? unk_token_id;
    if (token_id !== unk_token_id) {
      ++i;
      continue;
    }
    while (++i < arr.length && (tokens_to_ids.get(arr[i]) ?? unk_token_id) === unk_token_id) {
      if (tokens_to_ids.get(fused.at(-1)) !== unk_token_id) {
        fused[fused.length - 1] += arr[i];
      }
    }
  }
  return fused;
};
var is_chinese_char = (cp) => cp >= 19968 && cp <= 40959 || cp >= 13312 && cp <= 19903 || cp >= 131072 && cp <= 173791 || cp >= 173824 && cp <= 177983 || cp >= 177984 && cp <= 178207 || cp >= 178208 && cp <= 183983 || cp >= 63744 && cp <= 64255 || cp >= 194560 && cp <= 195103;
var is_integral_number = (x) => Number.isInteger(x) || typeof x === "bigint";
var len = (s) => {
  let length = 0;
  for (const c of s) ++length;
  return length;
};
var lowercase_and_remove_accents = (text) => remove_accents(text.toLowerCase());
var merge_arrays = (...arrs) => Array.prototype.concat.apply([], arrs);
var object_to_map = (obj) => new Map(Object.entries(obj));
var regex_split = (text, regex) => {
  const result = [];
  let prev = 0;
  for (const match of text.matchAll(regex)) {
    const full_match = match[0];
    if (prev < match.index) {
      result.push(text.slice(prev, match.index));
    }
    if (full_match.length > 0) {
      result.push(full_match);
    }
    prev = match.index + full_match.length;
  }
  if (prev < text.length) {
    result.push(text.slice(prev));
  }
  return result;
};
var remove_accents = (text) => text.replace(/\p{M}/gu, "");
var validate_object = (obj, name, required_keys = []) => {
  if (!obj || Array.isArray(obj) || typeof obj !== "object") {
    return `${name} must be a valid object`;
  }
  for (const key of required_keys) {
    if (!(key in obj)) {
      return `${name} must contain a "${key}" property`;
    }
  }
  return null;
};
var whitespace_split = (text) => text.match(/\S+/g) || [];
var Callable = class {
  /**
   * Creates a new instance of the Callable class.
   */
  constructor() {
    const closure = function(...args) {
      return closure._call(...args);
    };
    return Object.setPrototypeOf(closure, new.target.prototype);
  }
};
var Callable_default = Callable;
var Normalizer = class extends Callable_default {
  /**
   * @param config The configuration object for the normalizer.
   */
  constructor(config) {
    super();
    this.config = config;
  }
  /**
   * Alias for {@link Normalizer#normalize}.
   * @param text The text to normalize.
   * @returns The normalized text.
   */
  _call(text) {
    return this.normalize(text);
  }
};
var Normalizer_default = Normalizer;
var BertNormalizer = class extends Normalizer_default {
  /**
   * Adds whitespace around any CJK (Chinese, Japanese, or Korean) character in the input text.
   *
   * @param text The input text to tokenize.
   * @returns The tokenized text with whitespace added around CJK characters.
   */
  tokenize_chinese_chars(text) {
    const output = [];
    for (let i = 0; i < text.length; ++i) {
      const char = text[i];
      const cp = char.charCodeAt(0);
      if (is_chinese_char(cp)) {
        output.push(" ");
        output.push(char);
        output.push(" ");
      } else {
        output.push(char);
      }
    }
    return output.join("");
  }
  /**
   * Strips accents from the given text.
   * @param text The text to strip accents from.
   * @returns The text with accents removed.
   */
  strip_accents(text) {
    return text.normalize("NFD").replace(/\p{Mn}/gu, "");
  }
  /**
   * Checks whether `char` is a control character.
   * @param char The character to check.
   * @returns Whether `char` is a control character.
   */
  is_control(char) {
    switch (char) {
      case "	":
      case "\n":
      case "\r":
        return false;
      default:
        return /^\p{Cc}|\p{Cf}|\p{Co}|\p{Cs}$/u.test(char);
    }
  }
  /**
   * Performs invalid character removal and whitespace cleanup on text.
   * @param text The text to clean.
   * @returns The cleaned text.
   */
  clean_text(text) {
    const output = [];
    for (const char of text) {
      const cp = char.charCodeAt(0);
      if (cp === 0 || cp === 65533 || this.is_control(char)) {
        continue;
      }
      if (/^\s$/.test(char)) {
        output.push(" ");
      } else {
        output.push(char);
      }
    }
    return output.join("");
  }
  /**
   * Normalizes the given text based on the configuration.
   * @param text The text to normalize.
   * @returns The normalized text.
   */
  normalize(text) {
    if (this.config.clean_text) {
      text = this.clean_text(text);
    }
    if (this.config.handle_chinese_chars) {
      text = this.tokenize_chinese_chars(text);
    }
    if (this.config.lowercase) {
      text = text.toLowerCase();
      if (this.config.strip_accents !== false) {
        text = this.strip_accents(text);
      }
    } else if (this.config.strip_accents) {
      text = this.strip_accents(text);
    }
    return text;
  }
};
var BertNormalizer_default = BertNormalizer;
var Precompiled = class extends Normalizer_default {
  /**
   * Create a new instance of Precompiled normalizer.
   * @param config The configuration object.
   */
  constructor(config) {
    super(config);
    this.charsmap = config.precompiled_charsmap ?? null;
  }
  /**
   * Normalizes the given text by applying the precompiled charsmap.
   * @param text The text to normalize.
   * @returns The normalized text.
   */
  normalize(text) {
    text = text.replace(
      /[\u0001-\u0008\u000B\u000E-\u001F\u007F\u008F\u009F]/gm,
      ""
    );
    text = text.replace(
      /[\u0009\u000A\u000C\u000D\u00A0\u1680\u2000-\u200F\u2028\u2029\u202F\u205F\u2581\u3000\uFEFF\uFFFD]/gm,
      " "
    );
    if (text.includes("\uFF5E")) {
      const parts = text.split("\uFF5E");
      text = parts.map((part) => part.normalize("NFKC")).join("\uFF5E");
    } else {
      text = text.normalize("NFKC");
    }
    return text;
  }
};
var Precompiled_default = Precompiled;
var Sequence = class extends Normalizer_default {
  /**
   * Create a new instance of NormalizerSequence.
   * @param config The configuration object.
   */
  constructor(config) {
    super(config);
    this.normalizers = (config.normalizers ?? []).map(
      (x) => create_normalizer_default(x)
    );
  }
  /**
   * Apply a sequence of Normalizers to the input text.
   * @param text The text to normalize.
   * @returns The normalized text.
   */
  normalize(text) {
    return this.normalizers.reduce((t, normalizer) => {
      return normalizer ? normalizer.normalize(t) : t;
    }, text);
  }
};
var Sequence_default = Sequence;
var Replace = class extends Normalizer_default {
  /**
   * @param config The configuration object for the normalizer.
   */
  constructor(config) {
    super(config);
    this.pattern = create_pattern(this.config.pattern ?? {});
  }
  /**
   * Normalize the input text by replacing the pattern with the content.
   * @param text The input text to be normalized.
   * @returns The normalized text after replacing the pattern with the content.
   */
  normalize(text) {
    return this.pattern === null ? text : text.replaceAll(this.pattern, this.config.content ?? "");
  }
};
var Replace_default = Replace;
var UnicodeNormalizer = class extends Normalizer_default {
  constructor() {
    super(...arguments);
    this.form = "NFC";
  }
  /**
   * Normalize the input text by applying Unicode normalization.
   * @param text The input text to be normalized.
   * @returns The normalized text.
   */
  normalize(text) {
    text = text.normalize(this.form);
    return text;
  }
};
var UnicodeNormalizer_default = UnicodeNormalizer;
var NFC = class extends UnicodeNormalizer_default {
  constructor() {
    super(...arguments);
    this.form = "NFC";
  }
};
var NFC_default = NFC;
var NFD = class extends UnicodeNormalizer_default {
  constructor() {
    super(...arguments);
    this.form = "NFD";
  }
};
var NFD_default = NFD;
var NFKC = class extends UnicodeNormalizer_default {
  constructor() {
    super(...arguments);
    this.form = "NFKC";
  }
};
var NFKC_default = NFKC;
var NFKD = class extends UnicodeNormalizer_default {
  constructor() {
    super(...arguments);
    this.form = "NFKD";
  }
};
var NFKD_default = NFKD;
var Strip = class extends Normalizer_default {
  /**
   * Strip leading and/or trailing whitespace from the input text.
   * @param text The input text.
   * @returns The normalized text.
   */
  normalize(text) {
    if (this.config.strip_left && this.config.strip_right) {
      text = text.trim();
    } else {
      if (this.config.strip_left) {
        text = text.trimStart();
      }
      if (this.config.strip_right) {
        text = text.trimEnd();
      }
    }
    return text;
  }
};
var Strip_default = Strip;
var StripAccents = class extends Normalizer_default {
  /**
   * Remove all accents from the text.
   * @param text The input text.
   * @returns The normalized text without accents.
   */
  normalize(text) {
    return remove_accents(text);
  }
};
var StripAccents_default = StripAccents;
var Lowercase = class extends Normalizer_default {
  /**
   * Lowercases the input string.
   * @param {string} text The text to normalize.
   * @returns {string} The normalized text.
   */
  normalize(text) {
    return text.toLowerCase();
  }
};
var Lowercase_default = Lowercase;
var Prepend = class extends Normalizer_default {
  /**
   * Prepends the input string.
   * @param text The text to normalize.
   * @returns The normalized text.
   */
  normalize(text) {
    text = this.config.prepend + text;
    return text;
  }
};
var Prepend_default = Prepend;
function create_normalizer(config) {
  if (config === null) return null;
  switch (config.type) {
    case "BertNormalizer":
      return new BertNormalizer_default(config);
    case "Precompiled":
      return new Precompiled_default(config);
    case "Sequence":
      return new Sequence_default(config);
    case "Replace":
      return new Replace_default(config);
    case "NFC":
      return new NFC_default(config);
    case "NFD":
      return new NFD_default(config);
    case "NFKC":
      return new NFKC_default(config);
    case "NFKD":
      return new NFKD_default(config);
    case "Strip":
      return new Strip_default(config);
    case "StripAccents":
      return new StripAccents_default(config);
    case "Lowercase":
      return new Lowercase_default(config);
    case "Prepend":
      return new Prepend_default(config);
    default:
      throw new Error(`Unknown Normalizer type: ${config.type}`);
  }
}
var create_normalizer_default = create_normalizer;
var PreTokenizer = class extends Callable_default {
  /**
   * Tokenizes the given text into pre-tokens.
   * @param text The text or array of texts to pre-tokenize.
   * @param options Additional options for the pre-tokenization logic.
   * @returns An array of pre-tokens.
   */
  pre_tokenize(text, options) {
    return (Array.isArray(text) ? text.map((x) => this.pre_tokenize_text(x, options)) : this.pre_tokenize_text(text, options)).flat();
  }
  /**
   * Alias for {@link PreTokenizer#pre_tokenize}.
   * @param text The text or array of texts to pre-tokenize.
   * @param options Additional options for the pre-tokenization logic.
   * @returns An array of pre-tokens.
   */
  _call(text, options) {
    return this.pre_tokenize(text, options);
  }
};
var PreTokenizer_default = PreTokenizer;
var BYTES_TO_UNICODE = (() => {
  const bs = [
    ...Array.from(
      { length: "~".charCodeAt(0) - "!".charCodeAt(0) + 1 },
      (_2, i) => i + "!".charCodeAt(0)
    ),
    ...Array.from(
      { length: "\xAC".charCodeAt(0) - "\xA1".charCodeAt(0) + 1 },
      (_2, i) => i + "\xA1".charCodeAt(0)
    ),
    ...Array.from(
      { length: "\xFF".charCodeAt(0) - "\xAE".charCodeAt(0) + 1 },
      (_2, i) => i + "\xAE".charCodeAt(0)
    )
  ];
  const cs = bs.slice();
  let n = 0;
  for (let b = 0; b < 256; ++b) {
    if (!bs.includes(b)) {
      bs.push(b);
      cs.push(256 + n);
      n += 1;
    }
  }
  const ccs = cs.map((n2) => String.fromCharCode(n2));
  return Object.fromEntries(bs.map((b, i) => [b, ccs[i]]));
})();
var reverse_dictionary = (data) => Object.fromEntries(Object.entries(data).map(([key, value]) => [value, key]));
var UNICODE_TO_BYTES = reverse_dictionary(BYTES_TO_UNICODE);
var PUNCTUATION_REGEX = "\\p{P}\\u0021-\\u002F\\u003A-\\u0040\\u005B-\\u0060\\u007B-\\u007E";
var ByteLevel = class extends PreTokenizer_default {
  /**
   * Creates a new instance of the `ByteLevelPreTokenizer` class.
   * @param config The configuration object.
   */
  constructor(config) {
    super();
    this.config = config;
    this.add_prefix_space = this.config.add_prefix_space ?? false;
    this.trim_offsets = this.config.trim_offsets ?? false;
    this.use_regex = this.config.use_regex ?? true;
    this.pattern = /'s|'t|'re|'ve|'m|'ll|'d| ?\p{L}+| ?\p{N}+| ?[^\s\p{L}\p{N}]+|\s+(?!\S)|\s+/gu;
    this.byte_encoder = BYTES_TO_UNICODE;
    this.text_encoder = new TextEncoder();
  }
  /**
   * Tokenizes a single piece of text using byte-level tokenization.
   * @param text The text to tokenize.
   * @param options Additional options for the pre-tokenization logic.
   * @returns An array of tokens.
   */
  pre_tokenize_text(text, options) {
    if (this.add_prefix_space && !text.startsWith(" ")) {
      text = " " + text;
    }
    const tokens = this.use_regex ? text.match(this.pattern) || [] : [text];
    return tokens.map(
      (token) => Array.from(
        this.text_encoder.encode(token),
        (byte) => this.byte_encoder[byte]
      ).join("")
    );
  }
};
var ByteLevel_default = ByteLevel;
var Whitespace = class extends PreTokenizer_default {
  /**
   * Pre-tokenizes the input text by splitting it on word boundaries.
   * @param text The text to be pre-tokenized.
   * @param options Additional options for the pre-tokenization logic.
   * @returns An array of tokens produced by splitting the input text on whitespace.
   */
  pre_tokenize_text(text, options) {
    return text.match(/\w+|[^\w\s]+/g) || [];
  }
};
var Whitespace_default = Whitespace;
var Metaspace = class extends PreTokenizer_default {
  /**
   * @param config The configuration object for the MetaspacePreTokenizer.
   */
  constructor(config) {
    super();
    this.replacement = config.replacement ?? "\u2581";
    this.str_rep = config.str_rep || this.replacement;
    this.prepend_scheme = config.prepend_scheme ?? "always";
  }
  /**
   * This method takes a string, replaces spaces with the replacement character,
   * adds a prefix space if requested, and returns a new list of tokens.
   * @param text The text to pre-tokenize.
   * @param options The options for the pre-tokenization.
   * @returns A new list of pre-tokenized tokens.
   */
  pre_tokenize_text(text, options) {
    const { section_index = void 0 } = options ?? {};
    let normalized = text.replaceAll(" ", this.str_rep);
    if (
      // We add a prefix space if:
      //  (1) The normalized token does not already start with the replacement character.
      !normalized.startsWith(this.replacement) && // and (2) either:
      //  (a) prepend_scheme is 'always'
      //  (b) prepend_scheme is 'first' and this is the first section
      (this.prepend_scheme === "always" || this.prepend_scheme === "first" && section_index === 0)
    ) {
      normalized = this.str_rep + normalized;
    }
    return [normalized];
  }
};
var Metaspace_default = Metaspace;
var Split = class extends PreTokenizer_default {
  /**
   * @param config The configuration options for the pre-tokenizer.
   */
  constructor(config) {
    super();
    this.config = config;
    this.pattern = create_pattern(
      this.config.pattern ?? {},
      this.config.invert ?? true
    );
  }
  /**
   * Tokenizes text by splitting it using the given pattern.
   * @param text The text to tokenize.
   * @returns An array of tokens.
   */
  pre_tokenize_text(text) {
    if (this.pattern === null) {
      return [];
    }
    if (this.config.invert) {
      return (text.match(this.pattern) || []).filter((x) => x);
    } else if (this.config.behavior?.toLowerCase() === "removed") {
      return text.split(this.pattern).filter((x) => x);
    } else {
      return regex_split(text, this.pattern);
    }
  }
};
var Split_default = Split;
var Punctuation = class extends PreTokenizer_default {
  /**
   * @param config The configuration options for the pre-tokenizer.
   */
  constructor(config) {
    super();
    this.config = config;
    this.pattern = new RegExp(
      `[^${PUNCTUATION_REGEX}]+|[${PUNCTUATION_REGEX}]+`,
      "gu"
    );
  }
  /**
   * Tokenizes text by splitting it using the given pattern.
   * @param text The text to tokenize.
   * @returns An array of tokens.
   */
  pre_tokenize_text(text) {
    return text.match(this.pattern) || [];
  }
};
var Punctuation_default = Punctuation;
var Digits = class extends PreTokenizer_default {
  /**
   * @param config The configuration options for the pre-tokenizer.
   */
  constructor(config) {
    super();
    this.config = config;
    const digit_pattern = `[^\\d]+|\\d${this.config.individual_digits ? "" : "+"}`;
    this.pattern = new RegExp(digit_pattern, "gu");
  }
  /**
   * Tokenizes text by splitting it using the given pattern.
   * @param text The text to tokenize.
   * @returns An array of tokens.
   */
  pre_tokenize_text(text) {
    return text.match(this.pattern) || [];
  }
};
var Digits_default = Digits;
var BertPreTokenizer = class extends PreTokenizer_default {
  /**
   * A PreTokenizer that splits text into wordpieces using a basic tokenization scheme
   * similar to that used in the original implementation of BERT.
   */
  constructor() {
    super();
    this.pattern = new RegExp(
      `[^\\s${PUNCTUATION_REGEX}]+|[${PUNCTUATION_REGEX}]`,
      "gu"
    );
  }
  /**
   * Tokenizes a single text using the BERT pre-tokenization scheme.
   *
   * @param text The text to tokenize.
   * @param options Additional options for the pre-tokenization logic.
   * @returns An array of tokens.
   */
  pre_tokenize_text(text, options) {
    return text.trim().match(this.pattern) || [];
  }
};
var BertPreTokenizer_default = BertPreTokenizer;
var Replace2 = class extends PreTokenizer_default {
  /**
   * @param config The configuration options for the pre-tokenizer.
   */
  constructor(config) {
    super();
    this.config = config;
    this.pattern = create_pattern(this.config.pattern ?? {});
    this.content = this.config.content ?? "";
  }
  /**
   * Pre-tokenizes the input text by replacing certain characters.
   * @param text The text to be pre-tokenized.
   * @returns An array of tokens produced by replacing certain characters.
   */
  pre_tokenize_text(text) {
    if (this.pattern === null) {
      return [text];
    }
    return [text.replaceAll(this.pattern, this.config.content ?? "")];
  }
};
var Replace_default2 = Replace2;
var Sequence2 = class extends PreTokenizer_default {
  /**
   * Creates an instance of PreTokenizerSequence.
   * @param config The configuration object for the pre-tokenizer sequence.
   */
  constructor(config) {
    super();
    this.tokenizers = (config.pretokenizers ?? []).map(
      (x) => create_pre_tokenizer_default(x)
    );
  }
  /**
   * Applies each pre-tokenizer in the sequence to the input text in turn.
   * @param text The text to pre-tokenize.
   * @param options Additional options for the pre-tokenization logic.
   * @returns The pre-tokenized text.
   */
  pre_tokenize_text(text, options) {
    return this.tokenizers.reduce(
      (pre_tokenized_text, tokenizer) => {
        return tokenizer ? tokenizer.pre_tokenize(pre_tokenized_text, options) : pre_tokenized_text;
      },
      [text]
    );
  }
};
var Sequence_default2 = Sequence2;
var WhitespaceSplit = class extends PreTokenizer_default {
  /**
   * Pre-tokenizes the input text by splitting it on whitespace characters.
   * @param text The text to be pre-tokenized.
   * @returns An array of tokens produced by splitting the input text on whitespace.
   */
  pre_tokenize_text(text) {
    return whitespace_split(text);
  }
};
var WhitespaceSplit_default = WhitespaceSplit;
var FixedLength = class extends PreTokenizer_default {
  /**
   * @param config The configuration options for the pre-tokenizer.
   */
  constructor(config) {
    super();
    this.config = config;
    this._length = config.length;
  }
  /**
   * Pre-tokenizes the input text by splitting it into fixed-length tokens.
   * @param text The text to be pre-tokenized.
   * @returns An array of tokens produced by splitting the input text into fixed-length tokens.
   */
  pre_tokenize_text(text) {
    const tokens = [];
    for (let i = 0; i < text.length; i += this._length) {
      tokens.push(text.slice(i, i + this._length));
    }
    return tokens;
  }
};
var FixedLength_default = FixedLength;
function create_pre_tokenizer(config) {
  if (config === null) return null;
  switch (config.type) {
    case "BertPreTokenizer":
      return new BertPreTokenizer_default();
    case "Sequence":
      return new Sequence_default2(config);
    case "Whitespace":
      return new Whitespace_default();
    case "WhitespaceSplit":
      return new WhitespaceSplit_default();
    case "Metaspace":
      return new Metaspace_default(config);
    case "ByteLevel":
      return new ByteLevel_default(config);
    case "Split":
      return new Split_default(config);
    case "Punctuation":
      return new Punctuation_default(config);
    case "Digits":
      return new Digits_default(config);
    case "Replace":
      return new Replace_default2(config);
    case "FixedLength":
      return new FixedLength_default(config);
    default:
      throw new Error(`Unknown PreTokenizer type: ${config.type}`);
  }
}
var create_pre_tokenizer_default = create_pre_tokenizer;
var TokenizerModel = class extends Callable_default {
  /**
   * Creates a new instance of TokenizerModel.
   * @param config The configuration object for the TokenizerModel.
   */
  constructor(config) {
    super();
    this.config = config;
    this.vocab = [];
    this.tokens_to_ids = /* @__PURE__ */ new Map();
    this.unk_token_id = void 0;
    this.unk_token = void 0;
    this.end_of_word_suffix = void 0;
    this.fuse_unk = this.config.fuse_unk ?? false;
  }
  /**
   * Internal function to call the TokenizerModel instance.
   * @param tokens The tokens to encode.
   * @returns The encoded tokens.
   */
  _call(tokens) {
    let result = this.encode(tokens);
    if (this.fuse_unk) {
      result = fuse_unk(result, this.tokens_to_ids, this.unk_token_id);
    }
    return result;
  }
};
var TokenizerModel_default = TokenizerModel;
var WordPieceTokenizer = class extends TokenizerModel_default {
  /**
   * @param config The configuration object.
   */
  constructor(config) {
    super(config);
    this.max_input_chars_per_word = 100;
    this.tokens_to_ids = object_to_map(config.vocab);
    this.unk_token_id = this.tokens_to_ids.get(config.unk_token);
    this.unk_token = config.unk_token;
    this.max_input_chars_per_word = config.max_input_chars_per_word ?? 100;
    this.vocab = new Array(this.tokens_to_ids.size);
    for (const [key, value] of this.tokens_to_ids) {
      this.vocab[value] = key;
    }
  }
  /**
   * Encodes an array of tokens using WordPiece encoding.
   * @param tokens The tokens to encode.
   * @returns An array of encoded tokens.
   */
  encode(tokens) {
    const output_tokens = [];
    for (const token of tokens) {
      const chars = [...token];
      if (chars.length > this.max_input_chars_per_word) {
        output_tokens.push(this.unk_token);
        continue;
      }
      let is_unknown = false;
      let start = 0;
      const sub_tokens = [];
      while (start < chars.length) {
        let end = chars.length;
        let current_substring = null;
        while (start < end) {
          let substr = chars.slice(start, end).join("");
          if (start > 0) {
            substr = this.config.continuing_subword_prefix + substr;
          }
          if (this.tokens_to_ids.has(substr)) {
            current_substring = substr;
            break;
          }
          --end;
        }
        if (current_substring === null) {
          is_unknown = true;
          break;
        }
        sub_tokens.push(current_substring);
        start = end;
      }
      if (is_unknown) {
        output_tokens.push(this.unk_token);
      } else {
        output_tokens.push(...sub_tokens);
      }
    }
    return output_tokens;
  }
};
var WordPiece_default = WordPieceTokenizer;
var CharTrieNode = class _CharTrieNode {
  /**
   * Create a new CharTrieNode.
   * @param is_leaf Whether the node is a leaf node or not.
   * @param children A map containing the node's children, where the key is a character and the value is a `CharTrieNode`.
   */
  constructor(is_leaf, children) {
    this.is_leaf = is_leaf;
    this.children = children;
  }
  /**
   * Returns a new `CharTrieNode` instance with default values.
   * @returns A new `CharTrieNode` instance with `is_leaf` set to `false` and an empty `children` map.
   */
  static default() {
    return new _CharTrieNode(false, /* @__PURE__ */ new Map());
  }
};
var CharTrie = class {
  constructor() {
    this.root = CharTrieNode.default();
  }
  /**
   * Adds one or more `texts` to the trie.
   * @param texts The strings to add to the trie.
   */
  extend(texts) {
    for (const text of texts) {
      this.push(text);
    }
  }
  /**
   * Adds text to the trie.
   * @param text The string to add to the trie.
   */
  push(text) {
    let node = this.root;
    for (const ch of text) {
      let child = node.children.get(ch);
      if (child === void 0) {
        child = CharTrieNode.default();
        node.children.set(ch, child);
      }
      node = child;
    }
    node.is_leaf = true;
  }
  /**
   * Searches the trie for stored strings that match `chars` starting at `start`.
   * @param chars The input characters to search.
   * @param start The index to start searching from.
   * @yields Each stored string that is a prefix of `chars` starting at `start`.
   */
  *common_prefix_search(chars, start = 0) {
    let node = this.root;
    if (node === void 0) return;
    let prefix = "";
    for (let i = start; i < chars.length; ++i) {
      const ch = chars[i];
      prefix += ch;
      node = node.children.get(ch);
      if (node === void 0) return;
      if (node.is_leaf) {
        yield prefix;
      }
    }
  }
};
var CharTrie_default = CharTrie;
var TokenLatticeNode = class _TokenLatticeNode {
  /**
   * Represents a node in a token lattice for a given sentence.
   * @param token_id The ID of the token associated with this node.
   * @param node_id The ID of this node.
   * @param pos The starting position of the token in the sentence.
   * @param length The length of the token.
   * @param score The score associated with the token.
   */
  constructor(token_id, node_id, pos, length, score) {
    this.token_id = token_id;
    this.node_id = node_id;
    this.pos = pos;
    this.length = length;
    this.score = score;
    this.prev = null;
    this.backtrace_score = 0;
  }
  /**
   * Returns a clone of this node.
   * @returns A clone of this node.
   */
  clone() {
    const n = new _TokenLatticeNode(
      this.token_id,
      this.node_id,
      this.pos,
      this.length,
      this.score
    );
    n.prev = this.prev;
    n.backtrace_score = this.backtrace_score;
    return n;
  }
};
var TokenLattice = class {
  /**
   * Creates a new TokenLattice instance.
   *
   * @param sentence The input sentence to be tokenized.
   * @param bos_token_id The beginning-of-sequence token ID.
   * @param eos_token_id The end-of-sequence token ID.
   */
  constructor(sentence, bos_token_id, eos_token_id) {
    this.chars = Array.from(sentence);
    this.len = this.chars.length;
    this.bos_token_id = bos_token_id;
    this.eos_token_id = eos_token_id;
    this.nodes = [];
    this.begin_nodes = Array.from(
      { length: this.len + 1 },
      () => []
    );
    this.end_nodes = Array.from({ length: this.len + 1 }, () => []);
    const bos = new TokenLatticeNode(this.bos_token_id ?? 0, 0, 0, 0, 0);
    const eos = new TokenLatticeNode(
      this.eos_token_id ?? 0,
      1,
      this.len,
      0,
      0
    );
    this.nodes.push(bos.clone());
    this.nodes.push(eos.clone());
    this.begin_nodes[this.len].push(eos);
    this.end_nodes[0].push(bos);
  }
  /**
   * Inserts a new token node into the token lattice.
   *
   * @param pos The starting position of the token.
   * @param length The length of the token.
   * @param score The score of the token.
   * @param token_id The token ID of the token.
   */
  insert(pos, length, score, token_id) {
    const node_id = this.nodes.length;
    const node = new TokenLatticeNode(token_id, node_id, pos, length, score);
    this.begin_nodes[pos].push(node);
    this.end_nodes[pos + length].push(node);
    this.nodes.push(node);
  }
  /**
   * Implements the Viterbi algorithm to compute the most likely sequence of tokens.
   *
   * @returns The most likely sequence of tokens.
   */
  viterbi() {
    const len2 = this.len;
    let pos = 0;
    while (pos <= len2) {
      if (this.begin_nodes[pos].length == 0) {
        return [];
      }
      for (let rnode of this.begin_nodes[pos]) {
        rnode.prev = null;
        let best_score = 0;
        let best_node = null;
        for (let lnode of this.end_nodes[pos]) {
          const score = lnode.backtrace_score + rnode.score;
          if (best_node === null || score > best_score) {
            best_node = lnode.clone();
            best_score = score;
          }
        }
        if (best_node !== null) {
          rnode.prev = best_node;
          rnode.backtrace_score = best_score;
        } else {
          return [];
        }
      }
      ++pos;
    }
    const results = [];
    const root = this.begin_nodes[len2][0];
    const prev = root.prev;
    if (prev === null) {
      return [];
    }
    let node = prev.clone();
    while (node.prev !== null) {
      results.push(node.clone());
      const n = node.clone();
      node = n.prev.clone();
    }
    results.reverse();
    return results;
  }
  /**
   * Get the text piece for a given node.
   * @param node The node to get the piece for.
   * @returns The array of nodes representing the most likely sequence of tokens.
   */
  piece(node) {
    return this.chars.slice(node.pos, node.pos + node.length).join("");
  }
  /**
   * @returns The most likely sequence of tokens.
   */
  tokens() {
    const nodes = this.viterbi();
    return nodes.map((x) => this.piece(x));
  }
  /**
   * @returns The most likely sequence of token ids.
   */
  token_ids() {
    const nodes = this.viterbi();
    return nodes.map((x) => x.token_id);
  }
};
var TokenLattice_default = TokenLattice;
function min(arr) {
  if (arr.length === 0) throw new Error("Array must not be empty");
  let min_value = arr[0];
  let index_of_min = 0;
  for (let i = 1; i < arr.length; ++i) {
    if (arr[i] < min_value) {
      min_value = arr[i];
      index_of_min = i;
    }
  }
  return [min_value, index_of_min];
}
var Unigram = class extends TokenizerModel_default {
  /**
   * Create a new Unigram tokenizer model.
   * @param config The configuration object for the Unigram model.
   * @param eos_token
   */
  constructor(config, eos_token) {
    super(config);
    const vocab_size = config.vocab.length;
    this.vocab = new Array(vocab_size);
    this.scores = new Array(vocab_size);
    for (let i = 0; i < vocab_size; ++i) {
      [this.vocab[i], this.scores[i]] = config.vocab[i];
    }
    this.unk_token_id = config.unk_id;
    this.unk_token = this.vocab[config.unk_id];
    this.tokens_to_ids = new Map(this.vocab.map((x, i) => [x, i]));
    this.bos_token = " ";
    this.bos_token_id = this.tokens_to_ids.get(this.bos_token);
    this.eos_token = eos_token;
    this.eos_token_id = this.tokens_to_ids.get(this.eos_token);
    this.unk_token = this.vocab[this.unk_token_id];
    this.min_score = min(this.scores)[0];
    this.unk_score = this.min_score - 10;
    this.scores[this.unk_token_id] = this.unk_score;
    this.trie = new CharTrie_default();
    this.trie.extend(this.vocab);
    this.fuse_unk = true;
  }
  /**
   * Populates lattice nodes.
   * @param lattice The token lattice to populate with nodes.
   */
  populate_nodes(lattice) {
    const chars = lattice.chars;
    const mblen = 1;
    let begin_pos = 0;
    while (begin_pos < chars.length) {
      let has_single_node = false;
      const prefixed_tokens = this.trie.common_prefix_search(chars, begin_pos);
      for (const token of prefixed_tokens) {
        const token_id = this.tokens_to_ids.get(token);
        const token_score = this.scores[token_id];
        const n = len(token);
        lattice.insert(begin_pos, n, token_score, token_id);
        if (!has_single_node && n === mblen) {
          has_single_node = true;
        }
      }
      if (!has_single_node) {
        lattice.insert(begin_pos, mblen, this.unk_score, this.unk_token_id);
      }
      begin_pos += mblen;
    }
  }
  /**
   * Encodes an array of tokens into an array of subtokens using the unigram model.
   *
   * @param normalized The normalized string.
   * @returns An array of subtokens obtained by encoding the input tokens using the unigram model.
   */
  tokenize(normalized) {
    const lattice = new TokenLattice_default(
      normalized,
      this.bos_token_id,
      this.eos_token_id
    );
    this.populate_nodes(lattice);
    return lattice.tokens();
  }
  /**
   * Encodes an array of tokens using Unigram encoding.
   * @param tokens The tokens to encode.
   * @returns An array of encoded tokens.
   */
  encode(tokens) {
    const to_return = [];
    for (const token of tokens) {
      const tokenized = this.tokenize(token);
      to_return.push(...tokenized);
    }
    return to_return;
  }
};
var Unigram_default = Unigram;
var PriorityQueue = class {
  /**
   * Create a new PriorityQueue.
   * @param comparator Comparator function to determine priority. Defaults to a MaxHeap.
   * @param max_size Maximum size of the queue. Defaults to Infinity.
   */
  constructor(comparator = (a, b) => a > b, max_size = Infinity) {
    this._heap = [];
    this._comparator = comparator;
    this._max_size = max_size;
  }
  /**
   * The size of the queue
   */
  get size() {
    return this._heap.length;
  }
  /**
   * Check if the queue is empty.
   * @returns `true` if the queue is empty, `false` otherwise.
   */
  is_empty() {
    return this.size === 0;
  }
  /**
   * Return the element with the highest priority in the queue.
   * @returns The highest priority element in the queue.
   */
  peek() {
    return this._heap[0];
  }
  /**
   * Add one or more elements to the queue.
   * @param values The values to push into the queue.
   * @returns The new size of the queue.
   */
  push(...values) {
    return this.extend(values);
  }
  /**
   * Add multiple elements to the queue.
   * @param values The values to push into the queue.
   * @returns The new size of the queue.
   */
  extend(values) {
    for (const value of values) {
      if (this.size < this._max_size) {
        this._heap.push(value);
        this._sift_up();
      } else {
        const smallest = this._smallest();
        if (this._comparator(value, this._heap[smallest])) {
          this._heap[smallest] = value;
          this._sift_up_from(smallest);
        }
      }
    }
    return this.size;
  }
  /**
   * Remove and return the element with the highest priority in the queue.
   * @returns The element with the highest priority in the queue.
   */
  pop() {
    const popped_value = this.peek();
    const bottom = this.size - 1;
    if (bottom > 0) {
      this._swap(0, bottom);
    }
    this._heap.pop();
    this._sift_down();
    return popped_value;
  }
  /**
   * Replace the element with the highest priority in the queue with a new value.
   * @param value The new value.
   * @returns The replaced value.
   */
  replace(value) {
    const replaced_value = this.peek();
    this._heap[0] = value;
    this._sift_down();
    return replaced_value;
  }
  /**
   * Compute the index for the parent of the node at index `i`.
   * @param i The index of the node to get the parent of.
   * @returns The index of the parent node.
   * @private
   */
  _parent(i) {
    return (i + 1 >>> 1) - 1;
  }
  /**
   * Compute the index for the left child of the node at index `i`.
   * @param i The index of the node to get the left child of.
   * @returns The index of the left child.
   * @private
   */
  _left(i) {
    return (i << 1) + 1;
  }
  /**
   * Compute the index for the right child of the node at index `i`.
   * @param i The index of the node to get the right child of.
   * @returns The index of the right child.
   * @private
   */
  _right(i) {
    return i + 1 << 1;
  }
  /**
   * Check if the element at index `i` is greater than the element at index `j`.
   * @param i The index of the first element to compare.
   * @param j The index of the second element to compare.
   * @returns `true` if the element at index `i` is greater than the element at index `j`, `false` otherwise.
   * @private
   */
  _greater(i, j) {
    return this._comparator(this._heap[i], this._heap[j]);
  }
  /**
   * Swap the elements at indices `i` and `j`.
   * @param i The index of the first element to swap.
   * @param j The index of the second element to swap.
   * @private
   */
  _swap(i, j) {
    const temp = this._heap[i];
    this._heap[i] = this._heap[j];
    this._heap[j] = temp;
  }
  /**
   * Maintain the heap property by updating positions in the heap,
   * starting at the last element and moving up the heap.
   * @private
   */
  _sift_up() {
    this._sift_up_from(this.size - 1);
  }
  /**
   * Helper function to sift up from a given node.
   * @param node The index of the node to start sifting up from.
   */
  _sift_up_from(node) {
    while (node > 0 && this._greater(node, this._parent(node))) {
      this._swap(node, this._parent(node));
      node = this._parent(node);
    }
  }
  /**
   * Maintain the heap property by updating positions in the heap,
   * starting at the first element and moving down the heap.
   * @private
   */
  _sift_down() {
    let node = 0;
    while (this._left(node) < this.size && this._greater(this._left(node), node) || this._right(node) < this.size && this._greater(this._right(node), node)) {
      const max_child = this._right(node) < this.size && this._greater(this._right(node), this._left(node)) ? this._right(node) : this._left(node);
      this._swap(node, max_child);
      node = max_child;
    }
  }
  /**
   * Get the index of the smallest element in the heap. Since we use an array-based heap,
   * the index can be computed without needing to traverse the heap.
   * @private
   */
  _smallest() {
    return 2 ** Math.floor(Math.log2(this.size)) - 1;
  }
};
var PriorityQueue_default = PriorityQueue;
var LRUCache = class {
  /**
   * Creates an LRUCache instance.
   * @param capacity The maximum number of items the cache can hold.
   */
  constructor(capacity) {
    this.capacity = capacity;
    this.cache = /* @__PURE__ */ new Map();
  }
  /**
   * Retrieves the value associated with the given key and marks the key as recently used.
   * @param key The key to retrieve.
   * @returns The value associated with the key, or undefined if the key does not exist.
   */
  get(key) {
    if (!this.cache.has(key)) return void 0;
    const value = this.cache.get(key);
    this.cache.delete(key);
    this.cache.set(key, value);
    return value;
  }
  /**
   * Inserts or updates the key-value pair in the cache.
   * If the key already exists, it is updated and marked as recently used.
   * If the cache exceeds its capacity, the least recently used item is evicted.
   * @param key The key to add or update.
   * @param value The value to associate with the key.
   */
  put(key, value) {
    if (this.cache.has(key)) {
      this.cache.delete(key);
    }
    this.cache.set(key, value);
    if (this.cache.size > this.capacity) {
      this.cache.delete(this.cache.keys().next().value);
    }
  }
  /**
   * Clears the cache.
   */
  clear() {
    this.cache.clear();
  }
};
var LRUCache_default = LRUCache;
var BPE = class extends TokenizerModel_default {
  /**
   * Create a BPE instance.
   * @param config The configuration object for BPE.
   */
  constructor(config) {
    super(config);
    this.tokens_to_ids = object_to_map(config.vocab);
    this.unk_token_id = this.tokens_to_ids.get(config.unk_token);
    this.unk_token = config.unk_token;
    this.vocab = new Array(this.tokens_to_ids.size);
    for (const [key, value] of this.tokens_to_ids) {
      this.vocab[value] = key;
    }
    const use_new_merge_format = Array.isArray(config.merges[0]);
    this.merges = use_new_merge_format ? config.merges : config.merges.map(
      (x) => x.split(" ", 2)
    );
    this.bpe_ranks = new Map(this.merges.map((x, i) => [JSON.stringify(x), i]));
    this.end_of_word_suffix = config.end_of_word_suffix;
    this.continuing_subword_suffix = config.continuing_subword_suffix ?? null;
    this.byte_fallback = this.config.byte_fallback ?? false;
    if (this.byte_fallback) {
      this.text_encoder = new TextEncoder();
    }
    this.ignore_merges = this.config.ignore_merges ?? false;
    this.max_length_to_cache = 256;
    this.cache_capacity = 1e4;
    this.cache = new LRUCache_default(this.cache_capacity);
  }
  /**
   * Clears the cache.
   */
  clear_cache() {
    this.cache.clear();
  }
  /**
   * Apply Byte-Pair-Encoding (BPE) to a given token. Efficient heap-based priority
   * queue implementation adapted from https://github.com/belladoreai/llama-tokenizer-js.
   * @param token The token to encode.
   * @returns The BPE encoded tokens.
   */
  bpe(token) {
    if (token.length === 0) {
      return [];
    }
    const cached = this.cache.get(token);
    if (cached !== void 0) {
      return cached;
    }
    const word = Array.from(token);
    if (this.end_of_word_suffix) {
      word[word.length - 1] += this.end_of_word_suffix;
    }
    let result = [];
    if (word.length > 1) {
      const queue = new PriorityQueue_default((a, b) => a.score < b.score);
      let starting_node = {
        token: word[0],
        bias: 0,
        prev: null,
        next: null
      };
      let previous_node = starting_node;
      for (let i = 1; i < word.length; ++i) {
        const current_node = {
          bias: i / word.length,
          // Add fractional component to break ties
          token: word[i],
          prev: previous_node,
          next: null
        };
        previous_node.next = current_node;
        this.add_node(queue, previous_node);
        previous_node = current_node;
      }
      while (!queue.is_empty()) {
        const node = queue.pop();
        if (node.deleted || !node.next || node.next.deleted) continue;
        node.deleted = true;
        node.next.deleted = true;
        if (node.prev) {
          const new_previous_node = { ...node.prev };
          node.prev.deleted = true;
          node.prev = new_previous_node;
          if (new_previous_node.prev) {
            new_previous_node.prev.next = new_previous_node;
          } else {
            starting_node = new_previous_node;
          }
        }
        const merged = {
          token: node.token + node.next.token,
          bias: node.bias,
          prev: node.prev,
          next: node.next.next
        };
        if (merged.prev) {
          merged.prev.next = merged;
          this.add_node(queue, merged.prev);
        } else {
          starting_node = merged;
        }
        if (merged.next) {
          merged.next.prev = merged;
          this.add_node(queue, merged);
        }
      }
      for (let current_node = starting_node; current_node !== null; current_node = current_node.next) {
        result.push(current_node.token);
      }
    } else {
      result = word;
    }
    if (this.continuing_subword_suffix) {
      for (let i = 0; i < result.length - 1; ++i) {
        result[i] += this.continuing_subword_suffix;
      }
    }
    if (token.length < this.max_length_to_cache) {
      this.cache.put(token, result);
    }
    return result;
  }
  /**
   * Helper function to add a node to the priority queue.
   * @param queue
   * @param node
   */
  add_node(queue, node) {
    const rank = this.bpe_ranks.get(
      JSON.stringify([node.token, node.next.token])
    );
    if (rank !== void 0) {
      node.score = rank + node.bias;
      queue.push(node);
    }
  }
  /**
   * Encodes the input sequence of tokens using the BPE algorithm and returns the resulting subword tokens.
   * @param tokens The input sequence of tokens to encode.
   * @returns The resulting subword tokens after applying the BPE algorithm to the input sequence of tokens.
   */
  encode(tokens) {
    const output_tokens = [];
    for (const token of tokens) {
      if (this.ignore_merges && this.tokens_to_ids.has(token)) {
        output_tokens.push(token);
        continue;
      }
      const bpe_token_list = this.bpe(token);
      for (const t of bpe_token_list) {
        if (this.tokens_to_ids.has(t)) {
          output_tokens.push(t);
        } else if (this.byte_fallback) {
          const byte_tokens = Array.from(this.text_encoder.encode(t)).map(
            (x) => `<0x${x.toString(16).toUpperCase().padStart(2, "0")}>`
          );
          if (byte_tokens.every((x) => this.tokens_to_ids.has(x))) {
            output_tokens.push(...byte_tokens);
          } else if (this.unk_token != null) {
            output_tokens.push(this.unk_token);
          }
        } else if (this.unk_token != null) {
          output_tokens.push(this.unk_token);
        }
      }
    }
    return output_tokens;
  }
};
var BPE_default = BPE;
var Legacy = class extends TokenizerModel_default {
  /**
   * Create a Legacy tokenizer model instance.
   * @param config The configuration object for Legacy tokenizer model.
   * @param more_config Additional configuration object for the Legacy tokenizer model.
   */
  constructor(config, more_config) {
    super(config);
    const vocab = config.vocab;
    this.tokens_to_ids = object_to_map(
      more_config.target_lang ? vocab[more_config.target_lang] : vocab
    );
    this.bos_token = more_config.bos_token;
    this.bos_token_id = this.tokens_to_ids.get(this.bos_token);
    this.eos_token = more_config.eos_token;
    this.eos_token_id = this.tokens_to_ids.get(this.eos_token);
    this.pad_token = more_config.pad_token;
    this.pad_token_id = this.tokens_to_ids.get(this.pad_token);
    this.unk_token = more_config.unk_token;
    this.unk_token_id = this.tokens_to_ids.get(this.unk_token);
    this.vocab = new Array(this.tokens_to_ids.size);
    for (const [key, value] of this.tokens_to_ids) {
      this.vocab[value] = key;
    }
  }
  encode(tokens) {
    return tokens;
  }
};
var Legacy_default = Legacy;
function create_tokenizer_model(model_config, config) {
  switch (model_config.type) {
    case "WordPiece":
      return new WordPiece_default(model_config);
    case "Unigram":
      return new Unigram_default(model_config, config.eos_token);
    case "BPE":
      return new BPE_default(model_config);
    default:
      if (model_config.vocab) {
        if (Array.isArray(model_config.vocab)) {
          return new Unigram_default(model_config, config.eos_token);
        } else if (Object.hasOwn(model_config, "continuing_subword_prefix") && Object.hasOwn(model_config, "unk_token")) {
          if (Object.hasOwn(model_config, "merges")) {
            return new BPE_default(model_config);
          } else {
            return new WordPiece_default(model_config);
          }
        } else {
          return new Legacy_default(model_config, {
            target_lang: config.target_lang,
            bos_token: config.bos_token,
            eos_token: config.eos_token,
            pad_token: config.pad_token,
            unk_token: config.unk_token
          });
        }
      }
      throw new Error(
        `Unknown TokenizerModel type: ${model_config?.type}`
      );
  }
}
var create_tokenizer_model_default = create_tokenizer_model;
var PostProcessor = class extends Callable_default {
  /**
   * @param config The configuration for the post-processor.
   */
  constructor(config) {
    super();
    this.config = config;
  }
  /**
   * Alias for {@link PostProcessor#post_process}.
   * @param tokens The text or array of texts to post-process.
   * @param args Additional arguments required by the post-processing logic.
   * @returns The post-processed tokens.
   */
  _call(tokens, ...args) {
    return this.post_process(tokens, ...args);
  }
};
var PostProcessor_default = PostProcessor;
var TemplateProcessing = class extends PostProcessor_default {
  /**
   * Replaces special tokens in the template with actual tokens.
   * @param tokens The list of tokens for the first sequence.
   * @param tokens_pair The list of tokens for the second sequence (optional).
   * @param add_special_tokens Whether to add the special tokens to the beginning and end of the input.
   * @returns An object containing the list of tokens with the special tokens replaced with actual tokens.
   */
  post_process(tokens, tokens_pair = null, add_special_tokens = true) {
    const type = tokens_pair === null ? this.config.single : this.config.pair;
    let processed_tokens = [];
    let types = [];
    for (const item of type) {
      if ("SpecialToken" in item) {
        if (add_special_tokens) {
          processed_tokens.push(item.SpecialToken.id);
          types.push(item.SpecialToken.type_id);
        }
      } else if ("Sequence" in item) {
        if (item.Sequence.id === "A") {
          processed_tokens = merge_arrays(processed_tokens, tokens);
          types = merge_arrays(
            types,
            new Array(tokens.length).fill(item.Sequence.type_id)
          );
        } else if (item.Sequence.id === "B") {
          processed_tokens = merge_arrays(processed_tokens, tokens_pair);
          types = merge_arrays(
            types,
            new Array(tokens_pair.length).fill(item.Sequence.type_id)
          );
        }
      }
    }
    return { tokens: processed_tokens, token_type_ids: types };
  }
};
var TemplateProcessing_default = TemplateProcessing;
var ByteLevel2 = class extends PostProcessor_default {
  /**
   * Post process the given tokens.
   * @param tokens The list of tokens for the first sequence.
   * @param tokens_pair The list of tokens for the second sequence (optional).
   * @returns An object containing the post-processed tokens.
   */
  post_process(tokens, tokens_pair = null) {
    return { tokens, tokens_pair };
  }
};
var ByteLevel_default2 = ByteLevel2;
var BertProcessing = class extends PostProcessor_default {
  /**
   * @param config The configuration for the post-processor.
   * @param config.cls The special tokens to add to the beginning of the input.
   * @param config.sep The special tokens to add to the end of the input.
   */
  constructor(config) {
    super(config);
    this.sep = config.sep;
    this.cls = config.cls;
  }
  /**
   * Adds the special tokens to the beginning and end of the input.
   * @param tokens The input tokens.
   * @param tokens_pair An optional second set of input tokens.
   * @param add_special_tokens Whether to add the special tokens to the beginning and end of the input.
   * @returns The post-processed tokens with the special tokens added to the beginning and end.
   */
  post_process(tokens, tokens_pair = null, add_special_tokens = true) {
    if (add_special_tokens) {
      tokens = merge_arrays([this.cls[0]], tokens, [this.sep[0]]);
    }
    let token_type_ids = new Array(tokens.length).fill(0);
    if (tokens_pair) {
      const middle = [];
      const after = add_special_tokens ? [this.sep[0]] : [];
      tokens = merge_arrays(tokens, middle, tokens_pair, after);
      token_type_ids = merge_arrays(
        token_type_ids,
        new Array(tokens_pair.length + middle.length + after.length).fill(1)
      );
    }
    return { tokens, token_type_ids };
  }
};
var BertProcessing_default = BertProcessing;
var RobertaProcessing = class extends PostProcessor_default {
  /**
   * @param config The configuration for the post-processor.
   * @param config.cls The special tokens to add to the beginning of the input.
   * @param config.sep The special tokens to add to the end of the input.
   */
  constructor(config) {
    super(config);
    this.sep = config.sep;
    this.cls = config.cls;
  }
  /**
   * Adds the special tokens to the beginning and end of the input.
   * @param tokens The input tokens.
   * @param tokens_pair An optional second set of input tokens.
   * @param add_special_tokens Whether to add the special tokens to the beginning and end of the input.
   * @returns The post-processed tokens with the special tokens added to the beginning and end.
   */
  post_process(tokens, tokens_pair, add_special_tokens = true) {
    if (add_special_tokens) {
      tokens = merge_arrays([this.cls[0]], tokens, [this.sep[0]]);
    }
    let token_type_ids = new Array(tokens.length).fill(0);
    if (tokens_pair) {
      const middle = add_special_tokens ? [this.sep[0]] : [];
      const after = add_special_tokens ? [this.sep[0]] : [];
      tokens = merge_arrays(tokens, middle, tokens_pair, after);
      token_type_ids = merge_arrays(
        token_type_ids,
        new Array(tokens_pair.length + middle.length + after.length).fill(1)
      );
    }
    return { tokens, token_type_ids };
  }
};
var RobertaProcessing_default = RobertaProcessing;
var Sequence3 = class extends PostProcessor_default {
  /**
   * Creates a new instance of Sequence post-processor.
   * @param config The configuration object.
   */
  constructor(config) {
    super(config);
    this.processors = (config.processors ?? []).map((x) => create_post_processor_default(x));
  }
  /**
   * Post process the given tokens.
   * @param tokens The list of tokens for the first sequence.
   * @param tokens_pair The list of tokens for the second sequence (optional).
   * @param add_special_tokens Whether to add the special tokens to the beginning and end of the input.
   * @returns An object containing the post-processed tokens.
   */
  post_process(tokens, tokens_pair = null, add_special_tokens = true) {
    let processed_tokens = { tokens, tokens_pair };
    for (const processor of this.processors) {
      processed_tokens = processor.post_process(
        processed_tokens.tokens,
        processed_tokens.tokens_pair,
        add_special_tokens
      );
    }
    return processed_tokens;
  }
};
var Sequence_default3 = Sequence3;
function create_post_processor(config) {
  if (config === null) return null;
  switch (config.type) {
    case "TemplateProcessing":
      return new TemplateProcessing_default(config);
    case "ByteLevel":
      return new ByteLevel_default2(config);
    case "BertProcessing":
      return new BertProcessing_default(config);
    case "RobertaProcessing":
      return new RobertaProcessing_default(config);
    case "Sequence":
      return new Sequence_default3(config);
    default:
      throw new Error(`Unknown PostProcessor type: ${config.type}`);
  }
}
var create_post_processor_default = create_post_processor;
var Decoder = class extends Callable_default {
  /**
   * Creates an instance of `Decoder`.
   * @param config The configuration object.
   **/
  constructor(config) {
    super();
    this.config = config;
    this.added_tokens = [];
    this.end_of_word_suffix = null;
    this.trim_offsets = "trim_offsets" in config ? config.trim_offsets : false;
  }
  /**
   * Calls the `decode` method.
   *
   * @param tokens The list of tokens.
   * @returns The decoded string.
   */
  _call(tokens) {
    return this.decode(tokens);
  }
  /**
   * Decodes a list of tokens.
   * @param tokens The list of tokens.
   * @returns The decoded string.
   */
  decode(tokens) {
    return this.decode_chain(tokens).join("");
  }
};
var Decoder_default = Decoder;
var ByteLevel3 = class extends Decoder_default {
  /**
   * Create a `ByteLevelDecoder` object.
   */
  constructor(config) {
    super(config);
    this.byte_decoder = UNICODE_TO_BYTES;
    this.text_decoder = new TextDecoder("utf-8", {
      fatal: false,
      // eslint-disable-next-line @typescript-eslint/naming-convention
      ignoreBOM: true
    });
    this.end_of_word_suffix = null;
  }
  /**
   * Convert an array of tokens to string by decoding each byte.
   * @param tokens Array of tokens to be decoded.
   * @returns The decoded string.
   */
  convert_tokens_to_string(tokens) {
    const text = tokens.join("");
    const byte_array = new Uint8Array(
      [...text].map((c) => this.byte_decoder[c])
    );
    return this.text_decoder.decode(byte_array);
  }
  decode_chain(tokens) {
    const sub_texts = [];
    let current_sub_text = [];
    for (const token of tokens) {
      if (this.added_tokens.find((x) => x.content === token) !== void 0) {
        if (current_sub_text.length > 0) {
          sub_texts.push(this.convert_tokens_to_string(current_sub_text));
          current_sub_text = [];
        }
        sub_texts.push(token);
      } else {
        current_sub_text.push(token);
      }
    }
    if (current_sub_text.length > 0) {
      sub_texts.push(this.convert_tokens_to_string(current_sub_text));
    }
    return sub_texts;
  }
};
var ByteLevel_default3 = ByteLevel3;
var WordPiece = class extends Decoder_default {
  /**
   * Creates a new instance of WordPieceDecoder.
   * @param config The configuration object.
   */
  constructor(config) {
    super(config);
    this.cleanup = config.cleanup;
  }
  decode_chain(tokens) {
    return tokens.map((token, i) => {
      if (i !== 0) {
        const prefix = this.config.prefix;
        if (prefix && token.startsWith(prefix)) {
          token = token.replace(prefix, "");
        } else {
          token = " " + token;
        }
      }
      if (this.cleanup) {
        token = clean_up_tokenization(token);
      }
      return token;
    });
  }
};
var WordPiece_default2 = WordPiece;
var Metaspace2 = class extends Decoder_default {
  /**
   * Constructs a new MetaspaceDecoder object.
   * @param config The configuration object for the MetaspaceDecoder.
   */
  constructor(config) {
    super(config);
    this.replacement = config.replacement ?? "\u2581";
  }
  decode_chain(tokens) {
    const result = [];
    for (let i = 0; i < tokens.length; ++i) {
      let normalized = tokens[i].replaceAll(this.replacement, " ");
      if (i == 0 && normalized.startsWith(" ")) {
        normalized = normalized.substring(1);
      }
      result.push(normalized);
    }
    return result;
  }
};
var Metaspace_default2 = Metaspace2;
var BPE2 = class extends Decoder_default {
  constructor(config) {
    super(config);
    this.suffix = config.suffix ?? "";
  }
  decode_chain(tokens) {
    return tokens.map((token, i) => {
      return token.replaceAll(this.suffix, i === tokens.length - 1 ? "" : " ");
    });
  }
};
var BPE_default2 = BPE2;
var CTC = class extends Decoder_default {
  constructor(config) {
    super(config);
    this.pad_token = config.pad_token ?? "";
    this.word_delimiter_token = config.word_delimiter_token ?? "";
    this.cleanup = config.cleanup;
  }
  /**
   * Converts a connectionist-temporal-classification (CTC) output tokens into a single string.
   * @param tokens Array of tokens to be decoded.
   * @returns The decoded string.
   */
  convert_tokens_to_string(tokens) {
    if (tokens.length === 0) return "";
    const grouped_tokens = [tokens[0]];
    for (let i = 1; i < tokens.length; ++i) {
      if (tokens[i] !== grouped_tokens.at(-1)) {
        grouped_tokens.push(tokens[i]);
      }
    }
    const filtered_tokens = grouped_tokens.filter(
      (token) => token !== this.pad_token
    );
    let text = filtered_tokens.join("");
    if (this.cleanup) {
      text = clean_up_tokenization(text).replaceAll(this.word_delimiter_token, " ").trim();
    }
    return text;
  }
  decode_chain(tokens) {
    return [this.convert_tokens_to_string(tokens)];
  }
};
var CTC_default = CTC;
var Sequence4 = class extends Decoder_default {
  /**
   * Creates a new instance of DecoderSequence.
   * @param config The configuration object.
   */
  constructor(config) {
    super(config);
    this.decoders = (config.decoders ?? []).map((x) => create_decoder_default(x));
  }
  decode_chain(tokens) {
    return this.decoders.reduce((toks, decoder) => {
      return decoder.decode_chain(toks);
    }, tokens);
  }
};
var Sequence_default4 = Sequence4;
var Replace3 = class extends Decoder_default {
  /**
   * @param config The configuration object for the decoder.
   */
  constructor(config) {
    super(config);
    this.pattern = create_pattern(this.config.pattern);
  }
  decode_chain(tokens) {
    const content = this.config.content ?? "";
    const pattern = this.pattern;
    return pattern === null ? tokens : tokens.map((token) => token.replaceAll(pattern, content));
  }
};
var Replace_default3 = Replace3;
var Fuse = class extends Decoder_default {
  decode_chain(tokens) {
    return [tokens.join("")];
  }
};
var Fuse_default = Fuse;
var Strip2 = class extends Decoder_default {
  constructor(config) {
    super(config);
    this.content = config.content ?? "";
    this.start = config.start ?? 0;
    this.stop = config.stop ?? 0;
  }
  decode_chain(tokens) {
    return tokens.map((token) => {
      let start_cut = 0;
      for (let i = 0; i < this.start; ++i) {
        if (token[i] === this.content) {
          start_cut = i + 1;
          continue;
        } else {
          break;
        }
      }
      let stop_cut = token.length;
      for (let i = 0; i < this.stop; ++i) {
        const index = token.length - i - 1;
        if (token[index] === this.content) {
          stop_cut = index;
          continue;
        } else {
          break;
        }
      }
      return token.slice(start_cut, stop_cut);
    });
  }
};
var Strip_default2 = Strip2;
var ByteFallback = class extends Decoder_default {
  constructor(config) {
    super(config);
    this.text_decoder = new TextDecoder();
  }
  decode_chain(tokens) {
    const new_tokens = [];
    let previous_byte_tokens = [];
    for (const token of tokens) {
      let bytes = null;
      if (token.length === 6 && token.startsWith("<0x") && token.endsWith(">")) {
        const byte = parseInt(token.slice(3, 5), 16);
        if (!isNaN(byte)) {
          bytes = byte;
        }
      }
      if (bytes !== null) {
        previous_byte_tokens.push(bytes);
      } else {
        if (previous_byte_tokens.length > 0) {
          const string = this.text_decoder.decode(
            Uint8Array.from(previous_byte_tokens)
          );
          new_tokens.push(string);
          previous_byte_tokens = [];
        }
        new_tokens.push(token);
      }
    }
    if (previous_byte_tokens.length > 0) {
      const string = this.text_decoder.decode(
        Uint8Array.from(previous_byte_tokens)
      );
      new_tokens.push(string);
      previous_byte_tokens = [];
    }
    return new_tokens;
  }
};
var ByteFallback_default = ByteFallback;
function create_decoder(config) {
  if (config === null) return null;
  switch (config.type) {
    case "ByteLevel":
      return new ByteLevel_default3(config);
    case "WordPiece":
      return new WordPiece_default2(config);
    case "Metaspace":
      return new Metaspace_default2(config);
    case "BPEDecoder":
      return new BPE_default2(config);
    case "CTC":
      return new CTC_default(config);
    case "Sequence":
      return new Sequence_default4(config);
    case "Replace":
      return new Replace_default3(config);
    case "Fuse":
      return new Fuse_default(config);
    case "Strip":
      return new Strip_default2(config);
    case "ByteFallback":
      return new ByteFallback_default(config);
    default:
      throw new Error(`Unknown Decoder type: ${config.type}`);
  }
}
var create_decoder_default = create_decoder;
var Tokenizer = class {
  constructor(tokenizer, config) {
    const tokenizer_error = validate_object(tokenizer, "Tokenizer", [
      "model",
      "decoder",
      "post_processor",
      "pre_tokenizer",
      "normalizer"
    ]);
    if (tokenizer_error) {
      throw new Error(tokenizer_error);
    }
    const config_error = validate_object(config, "Config");
    if (config_error) {
      throw new Error(config_error);
    }
    this.tokenizer = tokenizer;
    this.config = config;
    this.normalizer = create_normalizer_default(this.tokenizer.normalizer);
    this.pre_tokenizer = create_pre_tokenizer_default(this.tokenizer.pre_tokenizer);
    this.model = create_tokenizer_model_default(this.tokenizer.model, this.config);
    this.post_processor = create_post_processor_default(this.tokenizer.post_processor);
    this.decoder = create_decoder_default(this.tokenizer.decoder);
    this.special_tokens = [];
    this.all_special_ids = [];
    this.added_tokens = [];
    const unnormalized_contents = [];
    const normalized_contents = [];
    this.added_tokens_map = /* @__PURE__ */ new Map();
    for (const added_token of this.tokenizer.added_tokens) {
      const token = new AddedToken_default(added_token);
      this.added_tokens.push(token);
      this.model.tokens_to_ids.set(token.content, token.id);
      this.model.vocab[token.id] = token.content;
      if (token.special) {
        this.special_tokens.push(token.content);
        this.all_special_ids.push(token.id);
      }
      this.added_tokens_map.set(token.content, token);
      if (token.normalized && this.normalizer !== null) {
        const normalized_content = this.normalizer(token.content);
        normalized_contents.push(normalized_content);
        this.added_tokens_map.set(normalized_content, token);
      } else {
        unnormalized_contents.push(token.content);
      }
    }
    (this.config.additional_special_tokens ?? []).forEach((token) => {
      if (!this.special_tokens.includes(token)) this.special_tokens.push(token);
    });
    if (this.decoder) {
      this.decoder.added_tokens = this.added_tokens;
      this.decoder.end_of_word_suffix = this.model.end_of_word_suffix;
    }
    this.splitter_unnormalized = new DictionarySplitter_default(unnormalized_contents);
    this.splitter_normalized = new DictionarySplitter_default(normalized_contents);
    this.remove_space = this.config.remove_space;
    this.clean_up_tokenization_spaces = this.config.clean_up_tokenization_spaces ?? true;
    this.do_lowercase_and_remove_accent = this.config.do_lowercase_and_remove_accent ?? false;
  }
  // Implementation
  encode(text, {
    text_pair = null,
    add_special_tokens = true,
    return_token_type_ids = null
  } = {}) {
    const { tokens, token_type_ids } = this.tokenize_helper(text, {
      text_pair,
      add_special_tokens
    });
    const input_ids = tokens.map(
      (t) => this.added_tokens_map.get(t)?.id ?? this.model.tokens_to_ids.get(t) ?? this.model.unk_token_id
    );
    const result = {
      ids: input_ids,
      tokens,
      attention_mask: new Array(input_ids.length).fill(1)
    };
    if (return_token_type_ids && token_type_ids) {
      result.token_type_ids = token_type_ids;
    }
    return result;
  }
  decode(token_ids, options = {}) {
    if (!Array.isArray(token_ids) || token_ids.length === 0 || !is_integral_number(token_ids[0])) {
      throw Error("token_ids must be a non-empty array of integers.");
    }
    let tokens = token_ids.map(
      (i) => this.model.vocab[Number(i)] ?? this.model.unk_token
    );
    if (options.skip_special_tokens) {
      tokens = tokens.filter((x) => !this.special_tokens.includes(x));
    }
    let decoded = this.decoder ? this.decoder(tokens) : tokens.join(" ");
    if (this.decoder && this.decoder.end_of_word_suffix) {
      decoded = decoded.replaceAll(this.decoder.end_of_word_suffix, " ");
      if (options.skip_special_tokens) {
        decoded = decoded.trim();
      }
    }
    if (options.clean_up_tokenization_spaces ?? this.clean_up_tokenization_spaces) {
      decoded = clean_up_tokenization(decoded);
    }
    return decoded;
  }
  /**
   * Converts a string into a sequence of tokens.
   * @param text The sequence to be encoded.
   * @param options An optional object containing the following properties:
   * @returns The list of tokens.
   */
  tokenize(text, { text_pair = null, add_special_tokens = false } = {}) {
    return this.tokenize_helper(text, { text_pair, add_special_tokens }).tokens;
  }
  encode_text(text) {
    if (text === null) {
      return null;
    }
    const sections = this.splitter_unnormalized.split(text);
    sections.forEach((section, i) => {
      const added_token = this.added_tokens_map.get(section);
      if (added_token) {
        if (added_token.lstrip && i > 0) {
          sections[i - 1] = sections[i - 1].trimEnd();
        }
        if (added_token.rstrip && i < sections.length - 1) {
          sections[i + 1] = sections[i + 1].trimStart();
        }
      }
    });
    return sections.flatMap((processed_text, section_index) => {
      if (processed_text.length === 0) {
        return [];
      }
      if (this.added_tokens_map.has(processed_text)) {
        return [processed_text];
      }
      if (this.remove_space === true) {
        processed_text = processed_text.trim().split(/\s+/).join(" ");
      }
      if (this.do_lowercase_and_remove_accent) {
        processed_text = lowercase_and_remove_accents(processed_text);
      }
      if (this.normalizer !== null) {
        processed_text = this.normalizer(processed_text);
      }
      if (processed_text.length === 0) {
        return [];
      }
      const subsections = this.splitter_normalized.split(processed_text);
      subsections.forEach((subsection, j) => {
        const added_token = this.added_tokens_map.get(subsection);
        if (added_token) {
          if (added_token.lstrip && j > 0) {
            subsections[j - 1] = subsections[j - 1].trimEnd();
          }
          if (added_token.rstrip && j < subsections.length - 1) {
            subsections[j + 1] = subsections[j + 1].trimStart();
          }
        }
      });
      return subsections.flatMap((subsection) => {
        if (subsection.length === 0) {
          return [];
        }
        if (this.added_tokens_map.has(subsection)) {
          return [subsection];
        }
        const section_tokens = this.pre_tokenizer !== null ? this.pre_tokenizer(subsection, {
          section_index
        }) : [subsection];
        return this.model(section_tokens);
      });
    });
  }
  tokenize_helper(text, { text_pair = null, add_special_tokens = true }) {
    const tokens1 = this.encode_text(text);
    const tokens2 = this.encode_text(text_pair || null);
    return this.post_processor ? this.post_processor(tokens1, tokens2, add_special_tokens) : { tokens: merge_arrays(tokens1 ?? [], tokens2 ?? []) };
  }
  /**
   * Converts a token string to its corresponding token ID.
   * @param token The token string to convert.
   * @returns The token ID, or undefined if the token is not in the vocabulary.
   */
  token_to_id(token) {
    return this.model.tokens_to_ids.get(token);
  }
  /**
   * Converts a token ID to its corresponding token string.
   * @param id The token ID to convert.
   * @returns The token string, or undefined if the ID is not in the vocabulary.
   */
  id_to_token(id2) {
    return this.model.vocab[id2];
  }
  /**
   * Returns a mapping of token IDs to AddedToken objects for all added tokens.
   * @returns A Map where keys are token IDs and values are AddedToken objects.
   */
  get_added_tokens_decoder() {
    const decoder = /* @__PURE__ */ new Map();
    for (const token of this.added_tokens) {
      decoder.set(token.id, token);
    }
    return decoder;
  }
  /**
   * Get the underlying vocabulary
   * @param with_added_tokens Whether to include the added tokens
   * @returns The vocabulary
   */
  get_vocab(with_added_tokens = true) {
    const vocab = /* @__PURE__ */ new Map();
    for (let i = 0; i < this.model.vocab.length; ++i) {
      const token = this.model.vocab[i];
      if (with_added_tokens || !this.added_tokens_map.has(token)) {
        vocab.set(token, i);
      }
    }
    return vocab;
  }
};
var Tokenizer_default = Tokenizer;

// src/model-store.js
var DB_NAME = "x.voice-call-proto.models";
var STORE = "last-used";
var CACHE_PREFIX = "voice-call-proto-model/";
var modelFileCache = (id2) => CACHE_PREFIX + id2;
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
async function markModelUsed(id2, firstSeen = false) {
  const now = Date.now();
  if (!firstSeen && now - (touched.get(id2) ?? 0) < 3e4) return;
  try {
    const db = await openTimes();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      const store = tx.objectStore(STORE);
      const read = store.get(id2);
      read.onsuccess = () => {
        if ((!firstSeen || read.result === void 0) && (read.result ?? 0) < now) store.put(now, id2);
      };
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
    });
    if (!firstSeen) touched.set(id2, now);
  } catch (error) {
    console.warn("Cannot record model use:", error);
  }
}
var plainFetch = globalThis.fetch.bind(globalThis);
async function resumableFetch(url, init, { tries = 4, fetchFn = plainFetch } = {}) {
  const response = await fetchFn(url, init);
  const total = Number(response.headers.get("content-length")) || 0;
  if (!response.ok || response.status === 206 || !response.body || !total || init?.method && init.method !== "GET") return response;
  const name = String(url).split("?")[0].split("/").slice(-2).join("/");
  let reader = response.body.getReader();
  let loaded = 0;
  let left = tries;
  const body = new ReadableStream({
    async pull(controller) {
      for (; ; ) {
        try {
          const { done, value } = await reader.read();
          if (done) {
            if (loaded < total) throw new Error(`ended at ${loaded} of ${total} bytes`);
            return controller.close();
          }
          loaded += value.byteLength;
          return controller.enqueue(value);
        } catch (error) {
          if (left-- <= 0) return controller.error(new Error(`Download of ${name} broke off at ${Math.round(loaded / 1e6)} of ${Math.round(total / 1e6)} MB: ${error?.message ?? error}`));
          await new Promise((ok) => setTimeout(ok, 1e3 * (tries - left)));
          const headers = new Headers(init?.headers);
          headers.set("range", `bytes=${loaded}-`);
          try {
            const next = await fetchFn(url, { ...init, headers });
            if (next.status !== 206 || !next.body) throw new Error(`resume answered HTTP ${next.status}`);
            reader = next.body.getReader();
          } catch (again) {
            if (left <= 0) return controller.error(new Error(`Download of ${name} broke off at ${Math.round(loaded / 1e6)} of ${Math.round(total / 1e6)} MB: ${again?.message ?? again}`));
          }
        }
      }
    },
    cancel(reason) {
      return reader.cancel(reason);
    }
  });
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}
var networkFetch = (url, init) => resumableFetch(url, init);
function watchDownload(response, file, report) {
  if (!report || !response.ok || !response.body) return response;
  const total = Number(response.headers.get("content-length")) || 0;
  let loaded = 0;
  const body = response.body.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      loaded += chunk.byteLength;
      report({ status: "progress", file, loaded, total });
      controller.enqueue(chunk);
    },
    flush() {
      report({ status: "done", file, loaded, total: total || loaded });
    }
  }));
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}
async function fetchModelFile(id2, url, { report, init, missing = false } = {}) {
  let cache;
  try {
    cache = await globalThis.caches?.open(modelFileCache(id2));
    const saved = await cache?.match(url);
    if (saved) return saved;
  } catch (error) {
    console.warn("Cannot read model cache:", error);
  }
  let response = await networkFetch(url, init);
  response = watchDownload(response, url, report);
  if (cache && response.status === (missing ? 404 : 200)) {
    try {
      await cache.put(url, response.clone());
    } catch (error) {
      console.warn("Cannot write model cache:", error);
    }
  }
  return response;
}

// src/onnx-loop.js
function varint(bytes, at2) {
  let value = 0;
  let scale = 1;
  for (; ; ) {
    const byte = bytes[at2++];
    value += (byte & 127) * scale;
    if (byte < 128) return [value, at2];
    scale *= 128;
  }
}
function fields(bytes, start, end, visit) {
  let at2 = start;
  while (at2 < end) {
    let key;
    [key, at2] = varint(bytes, at2);
    const field = Math.floor(key / 8);
    const wire = key & 7;
    if (wire === 0) {
      let value;
      [value, at2] = varint(bytes, at2);
      visit(field, wire, value);
    } else if (wire === 1) {
      at2 += 8;
    } else if (wire === 5) {
      at2 += 4;
    } else if (wire === 2) {
      let length;
      [length, at2] = varint(bytes, at2);
      visit(field, wire, null, at2, at2 + length);
      at2 += length;
    } else {
      throw new Error(`Unsupported protobuf wire type ${wire}`);
    }
  }
}
function onnxInitializers(bytes) {
  const tensors = /* @__PURE__ */ new Map();
  const text = new TextDecoder();
  fields(bytes, 0, bytes.length, (field, _wire, _value, start, end) => {
    if (field !== 7) return;
    fields(bytes, start, end, (graphField, _w, _v, tStart, tEnd) => {
      if (graphField !== 5) return;
      const tensor = { dims: [], type: 0, name: "", data: null };
      fields(bytes, tStart, tEnd, (f, wire, value, s, e) => {
        if (f === 1 && wire === 0) tensor.dims.push(value);
        else if (f === 1 && wire === 2) {
          for (let at2 = s; at2 < e; ) {
            let dim;
            [dim, at2] = varint(bytes, at2);
            tensor.dims.push(dim);
          }
        } else if (f === 2) tensor.type = value;
        else if (f === 8) tensor.name = text.decode(bytes.subarray(s, e));
        else if (f === 9) tensor.data = bytes.subarray(s, e);
      });
      tensors.set(tensor.name, tensor);
    });
  });
  return tensors;
}
var Q4Table = class {
  constructor(values, scales, blockSize = 32) {
    if (![21, 22].includes(values?.type) || scales?.type !== 1) throw new Error("Q4Table: expected 4-bit values and float32 scales");
    [this.rows, this.width] = values.dims;
    this.blockSize = blockSize;
    this.values = values.data;
    this.nibble = Float32Array.from({ length: 16 }, (_2, n) => values.type === 22 ? n < 8 ? n : n - 16 : n - 8);
    this.scales = new Float32Array(scales.data.slice().buffer);
  }
  /** Adds row `row` into `out` at `offset`. */
  addRow(row, out, offset = 0) {
    const { width, blockSize, values, scales, nibble } = this;
    if (!(row >= 0 && row < this.rows)) throw new Error(`Q4Table: row ${row} is out of range`);
    const base = row * width / 2;
    const scaleBase = row * width / blockSize;
    for (let i = 0; i < width; i += 2) {
      const byte = values[base + i / 2];
      const scale = scales[scaleBase + Math.floor(i / blockSize)];
      out[offset + i] += nibble[byte & 15] * scale;
      out[offset + i + 1] += nibble[byte >> 4] * scale;
    }
    return out;
  }
  /** The rows of `ids` as one [ids.length, width] float32 array. */
  rowsOf(ids) {
    const out = new Float32Array(ids.length * this.width);
    ids.forEach((row, i) => this.addRow(row, out, i * this.width));
    return out;
  }
};
function sampleLogits(logits, { temperature = 1, topK = 0, topP = 1, penalty = 1, seen, banned } = {}) {
  const scores = Float32Array.from(logits);
  if (penalty !== 1 && seen) for (const id2 of seen) scores[id2] = scores[id2] > 0 ? scores[id2] / penalty : scores[id2] * penalty;
  if (banned) for (const id2 of banned) scores[id2] = -Infinity;
  let order = [];
  for (let id2 = 0; id2 < scores.length; id2++) if (scores[id2] > -Infinity) order.push(id2);
  order.sort((a, b) => scores[b] - scores[a]);
  if (!temperature) return order[0];
  if (topK > 0) order = order.slice(0, topK);
  const max = scores[order[0]];
  let weights = order.map((id2) => Math.exp((scores[id2] - max) / temperature));
  let total = weights.reduce((a, b) => a + b, 0);
  if (topP < 1) {
    let sum = 0;
    const keep = weights.findIndex((w) => (sum += w / total) >= topP) + 1;
    order = order.slice(0, keep);
    weights = weights.slice(0, keep);
    total = weights.reduce((a, b) => a + b, 0);
  }
  let pick = Math.random() * total;
  for (let i = 0; i < order.length; i++) if ((pick -= weights[i]) <= 0) return order[i];
  return order[order.length - 1];
}
async function modelBytes(id2, url, report) {
  const response = await fetchModelFile(id2, url, { report });
  if (!response.ok) throw new Error(`${url.split("/").slice(-2).join("/")}: HTTP ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}
function createSession(ort, bytes, device, { externalData = [], gpuOutputs = [] } = {}) {
  const options = { executionProviders: [device], externalData, graphOptimizationLevel: "all" };
  if (device === "webgpu" && gpuOutputs.length) {
    options.preferredOutputLocation = Object.fromEntries(gpuOutputs.map((name) => [name, "gpu-buffer"]));
  }
  return ort.InferenceSession.create(bytes, options);
}
function lastRow(tensor) {
  const width = tensor.dims.at(-1);
  return tensor.data.slice(tensor.data.length - width);
}
function disposeGpu(tensors, keep = []) {
  const kept = new Set(keep);
  for (const tensor of tensors) if (tensor?.location === "gpu-buffer" && !kept.has(tensor)) tensor.dispose();
}
async function hasWebGpu() {
  try {
    return Boolean(await navigator.gpu?.requestAdapter());
  } catch {
    return false;
  }
}

// src/tts-queue.js
function serveTts(modelId, load) {
  let engine, loading, running;
  let generation = 0;
  const queue = [];
  const now = () => performance.timeOrigin + performance.now();
  const error = (err, id2) => postMessage({ type: "error", id: id2, message: String(err?.message ?? err) });
  const progress = (p) => postMessage({ ...p, type: "progress" });
  async function next() {
    if (!engine || running) return;
    running = true;
    while (queue.length) {
      const { id: id2, gen, text, voice, speed } = queue.shift();
      if (gen < generation) continue;
      const start = now();
      try {
        void markModelUsed(modelId);
        const { audio, rate } = await engine.say(text, voice, speed);
        if (gen < generation) continue;
        if (hasNaN(audio)) throw new Error(`The voice made broken audio on ${engine.device ?? "this device"}. Pick another voice, or set its device to CPU.`);
        const at2 = now();
        postMessage({ type: "audio", id: id2, gen, text, audio, rate, ms: Math.round(at2 - start), at: at2 }, [audio.buffer]);
      } catch (err) {
        if (gen >= generation) error(err, id2);
      }
    }
    running = false;
  }
  self.onmessage = async ({ data: msg }) => {
    if (msg.type === "load" && !engine && !loading) {
      loading = true;
      const start = now();
      try {
        await markModelUsed(modelId);
        engine = await load(msg, progress);
        const { voices, dtype, device = msg.device } = engine;
        postMessage({ type: "ready", ms: Math.round(now() - start), device, dtype, voices });
        void next();
      } catch (err) {
        queue.length = 0;
        error(err);
      } finally {
        loading = false;
      }
    } else if (msg.type === "say") {
      queue.push(msg);
      void next();
    } else if (msg.type === "cancel") {
      generation = Math.max(generation, msg.gen);
      queue.length = 0;
    }
  };
}
function hasNaN(audio) {
  for (let i = 0; i < audio.length; i += 97) if (Number.isNaN(audio[i])) return true;
  return false;
}

// src/qwen3-tts-worker.js
var wasmBase = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.0-dev.20260914-8d85527a0/dist/ort-wasm-simd-threaded.asyncify";
Object.assign(v.wasm, { numThreads: 1, wasmPaths: { mjs: wasmBase + ".mjs", wasm: wasmBase + ".wasm" } });
var id = `qwen3-tts-${"0.6B".toLowerCase()}`;
var BASE = `https://huggingface.co/danyalmalik/Qwen3-TTS-12Hz-${"0.6B"}-CustomVoice-ONNX-WebGPU/resolve/main/`;
var CODEC = "https://huggingface.co/danyalmalik/Qwen3-TTS-Tokenizer-12Hz-ONNX-WebGPU/resolve/main/tok_decoder_q4.onnx";
var VOICES = ["ryan", "aiden", "vivian", "serena", "uncle_fu", "dylan", "eric", "ono_anna", "sohee"];
var CODE_GROUPS = 16;
var CODEBOOK = 2048;
var MAX_FRAMES = 1500;
async function openDecoder(get, folder, device, layers) {
  const [graph, data] = await Promise.all([get(`${BASE}${folder}/model.onnx`), get(`${BASE}${folder}/model.onnx.data`)]);
  const gpuOutputs = Array.from({ length: layers }, (_2, i) => [`present.${i}.key`, `present.${i}.value`]).flat();
  return createSession(ort_webgpu_min_exports, graph, device, { externalData: [{ path: "model.onnx.data", data }], gpuOutputs });
}
async function step(session, embeds, width, past, layers) {
  const length = embeds.length / width;
  const total = (past ? past["present.0.key"].dims[2] : 0) + length;
  const feeds = {
    inputs_embeds: new V("float32", embeds, [1, length, width]),
    attention_mask: new V("int64", new BigInt64Array(total).fill(1n), [1, total])
  };
  for (let i = 0; i < layers; i++) {
    for (const kind of ["key", "value"]) {
      feeds[`past_key_values.${i}.${kind}`] = past?.[`present.${i}.${kind}`] ?? new V("float32", new Float32Array(0), [1, session.kvHeads, 0, session.headSize]);
    }
  }
  const out = await session.run(feeds);
  if (past) disposeGpu(Object.values(past));
  return out;
}
serveTts(id, async ({ device }, report) => {
  if (device !== "webgpu" || !await hasWebGpu()) {
    throw new Error("Qwen3-TTS needs WebGPU: its talker does not run on the WASM engine. Choose WebGPU on a computer with a GPU.");
  }
  const get = (url) => modelBytes(id, url, report);
  const json = async (url) => JSON.parse(new TextDecoder().decode(await get(url)));
  const [config, tokenizerJson, textBytes, codecBytes] = await Promise.all([
    json(BASE + "config.json"),
    json(BASE + "tokenizer.json"),
    get(BASE + "text_embed_q4.onnx"),
    get(BASE + "codec_embed_q4.onnx")
  ]);
  const talkerConfig = config.talker_config;
  const width = talkerConfig.hidden_size;
  const cpWidth = talkerConfig.code_predictor_config.hidden_size;
  const talkerLayers = talkerConfig.num_hidden_layers;
  const cpLayers = talkerConfig.code_predictor_config.num_hidden_layers;
  const tokenizer = new Tokenizer_default(tokenizerJson, {});
  const textTensors = onnxInitializers(textBytes);
  const textTable = new Q4Table(textTensors.get("embeds_table_Q4"), textTensors.get("embeds_table_scales"));
  const codecTensors = onnxInitializers(codecBytes);
  const codecTable = new Q4Table(codecTensors.get("embeds_table_Q4"), codecTensors.get("embeds_table_scales"));
  const cpTable = codecTensors.has("cp_embeds_table_Q4") ? new Q4Table(codecTensors.get("cp_embeds_table_Q4"), codecTensors.get("cp_embeds_table_scales")) : codecTable;
  const open = async (target) => {
    const sessions = {
      talker: await openDecoder(get, "talker", target, talkerLayers),
      // The README: the code predictor is an 8-bit CPU build (its float16 build overflows).
      predictor: await openDecoder(get, "code_predictor", "wasm", cpLayers),
      project: width === cpWidth ? null : await createSession(ort_webgpu_min_exports, await get(BASE + "cp_project_q4.onnx"), "wasm"),
      codec: await createSession(ort_webgpu_min_exports, await get(CODEC), target)
    };
    sessions.talker.kvHeads = talkerConfig.num_key_value_heads;
    sessions.talker.headSize = talkerConfig.head_dim;
    sessions.predictor.kvHeads = talkerConfig.code_predictor_config.num_key_value_heads;
    sessions.predictor.headSize = talkerConfig.code_predictor_config.head_dim ?? talkerConfig.head_dim;
    return sessions;
  };
  const { talker, predictor, project, codec } = await open(device);
  const text = (ids) => textTable.rowsOf(ids);
  const codecRow = (row) => codecTable.rowsOf([row]);
  const ttsBos = text([config.tts_bos_token_id]);
  const ttsEos = text([config.tts_eos_token_id]);
  const ttsPad = text([config.tts_pad_token_id]);
  const add = (a, b) => a.map((x, i) => x + b[i]);
  const concat = (rows) => {
    const out = new Float32Array(rows.reduce((n, r) => n + r.length, 0));
    let at2 = 0;
    for (const r of rows) {
      out.set(r, at2);
      at2 += r.length;
    }
    return out;
  };
  function prompt(phrase, voice) {
    const ids = tokenizer.encode(`<|im_start|>assistant
${phrase}<|im_end|>
<|im_start|>assistant
`, { add_special_tokens: false }).ids;
    const role = ids.slice(0, 3);
    const words = ids.slice(3, -5);
    const codecPrefix = [
      talkerConfig.codec_think_id,
      talkerConfig.codec_think_bos_id,
      talkerConfig.codec_language_id.english,
      talkerConfig.codec_think_eos_id,
      talkerConfig.spk_id[voice],
      talkerConfig.codec_pad_id
    ];
    const rows = [text(role)];
    codecPrefix.forEach((code, i) => rows.push(add(codecRow(code), i < codecPrefix.length - 1 ? ttsPad : ttsBos)));
    const pad = codecRow(talkerConfig.codec_pad_id);
    for (const word of words) rows.push(add(text([word]), pad));
    rows.push(add(ttsEos, pad));
    rows.push(add(ttsPad, codecRow(talkerConfig.codec_bos_id)));
    return concat(rows);
  }
  async function restOfFrame(hidden, code0) {
    let first = hidden;
    if (project) {
      const out2 = await project.run({ hidden: new V("float32", hidden, [1, 1, width]) });
      first = out2.cp_hidden.data;
    }
    let input = concat([first, cpTable.rowsOf([code0])]);
    let out = null;
    const codes = [];
    for (let j = 1; j < CODE_GROUPS; j++) {
      out = await step(predictor, input, cpWidth, out, cpLayers);
      const logits = lastRow(out.logits).subarray((j - 1) * CODEBOOK, j * CODEBOOK);
      const code = sampleLogits(logits, { temperature: 0.9, topK: 50 });
      codes.push(code);
      input = cpTable.rowsOf([3072 + (j - 1) * CODEBOOK + code]);
    }
    return codes;
  }
  return {
    device,
    dtype: "q4 talker (code predictor q8 on CPU)",
    voices: VOICES,
    say: async (phrase, voice = "ryan", speed = 1) => {
      if (!VOICES.includes(voice)) throw new Error(`Unknown Qwen3-TTS voice: ${voice}`);
      let out = await step(talker, prompt(phrase, voice), width, null, talkerLayers);
      const frames = [];
      const seen = /* @__PURE__ */ new Set();
      const control = Array.from({ length: 1024 }, (_2, i) => 2048 + i).filter((code) => code !== talkerConfig.codec_eos_token_id);
      const noStop = [...control, talkerConfig.codec_eos_token_id];
      for (let f = 0; f < MAX_FRAMES; f++) {
        const code0 = sampleLogits(lastRow(out.logits), {
          temperature: 0.9,
          topK: 50,
          penalty: 1.05,
          seen,
          banned: f < 2 ? noStop : control
        });
        if (code0 === talkerConfig.codec_eos_token_id) break;
        seen.add(code0);
        const hidden = lastRow(out.hidden_states);
        const frame = [code0, ...await restOfFrame(hidden, code0)];
        frames.push(frame);
        const next = Float32Array.from(ttsPad);
        codecTable.addRow(code0, next);
        frame.slice(1).forEach((code, j) => codecTable.addRow(3072 + j * CODEBOOK + code, next));
        out = await step(talker, next, width, out, talkerLayers);
      }
      disposeGpu(Object.values(out));
      if (!frames.length) throw new Error("Qwen3-TTS made no speech for this text.");
      const codes = new BigInt64Array(CODE_GROUPS * frames.length);
      frames.forEach((frame, t) => frame.forEach((code, q2) => {
        codes[q2 * frames.length + t] = BigInt(code);
      }));
      const { audio } = await codec.run({ codes: new V("int64", codes, [1, CODE_GROUPS, frames.length]) });
      const samples = audio.location === "gpu-buffer" ? await audio.getData(true) : audio.data;
      return { audio: Float32Array.from(samples), rate: Math.round(24e3 * speed) };
    }
  };
});
/*! Bundled license information:

onnxruntime-web-tjs4/dist/ort.webgpu.min.mjs:
  (*!
   * ONNX Runtime Web v1.31.0-dev.20260914-8d85527a0
   * Copyright (c) Microsoft Corporation. All rights reserved.
   * Licensed under the MIT License.
   *)
*/
