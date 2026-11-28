// Checks resumableFetch: a server that cuts the body partway (once or twice) still delivers the whole file through
// Range requests; one that ignores Range, or cuts it too often, fails with the file's name.
//   node test-harness/resume-check.mjs
import assert from "node:assert/strict";
import { createServer } from "node:http";

globalThis.indexedDB ??= undefined;
const { resumableFetch } = await import("../src/model-store.js");

const SIZE = 3_000_000;
const data = Buffer.alloc(SIZE);
for (let i = 0; i < SIZE; i++) data[i] = (i * 7) & 255;

let cuts = 0;
let honourRange = true;
const server = createServer((req, res) => {
    const range = req.headers.range?.match(/bytes=(\d+)-/);
    const from = honourRange && range ? Number(range[1]) : 0;
    const part = data.subarray(from);
    res.writeHead(from ? 206 : 200, { "content-length": part.length, "content-type": "application/octet-stream" });
    if (cuts > 0) {
        cuts--;
        res.write(part.subarray(0, 400_000), () => setTimeout(() => res.destroy(), 20));
    } else res.end(part);
});
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
const url = `http://127.0.0.1:${server.address().port}/onnx/model_q4.onnx_data`;
const get = async () => Buffer.from(await (await resumableFetch(url, undefined, { tries: 3 })).arrayBuffer());

cuts = 0;
assert.ok((await get()).equals(data));
console.log("No break: whole file");

cuts = 2;
assert.ok((await get()).equals(data));
console.log("Two breaks: resumed, whole file, bytes match");

cuts = 9;
await assert.rejects(get(), /Download of onnx\/model_q4\.onnx_data broke off at \d+ of 3 MB/);
console.log("Too many breaks: fails with the file name");

cuts = 1;
honourRange = false;
await assert.rejects(get(), /resume answered HTTP 200/);
console.log("Server ignores Range: fails with the reason");

server.close();
