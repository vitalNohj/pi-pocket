import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const icons = new URL("../../packaging/desktop/icons/", import.meta.url);
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

// Hashes of the Electron icon converter outputs documented in packaging/desktop/icons/README.md.
// Check the frame sets too: a later icon refresh must keep the variants that the shells need.
test("the Windows primary icon matches Electron and has small and large shell frames", () => {
    const ico = readFileSync(new URL("pi-pocket.ico", icons));
    const frames = Array.from({ length: ico.readUInt16LE(4) }, (_, i) => {
        const entry = 6 + 16 * i;

        return [ico[entry] || 256, ico[entry + 1] || 256];
    });

    assert.deepEqual(
        frames,
        [16, 24, 32, 48, 64, 128, 256].map((size) => [size, size]),
    );
    assert.equal(digest(ico), "93dab437a60b630e01cf3f60d878fd6696c23702c07de17fae86abc3fe9d9dcf");
});

test("the macOS primary icon matches Electron at 1x and 2x, up to 1024 px", () => {
    const icns = readFileSync(new URL("pi-pocket.icns", icons));
    const types = [];

    for (let pos = 8; pos < icns.length;) {
        const length = icns.readUInt32BE(pos + 4);

        assert.ok(length >= 8 && pos + length <= icns.length, "complete ICNS element");
        types.push(icns.toString("ascii", pos, pos + 4));
        pos += length;
    }

    assert.deepEqual(types.sort(), [
        "ic04",
        "ic05",
        "ic07",
        "ic08",
        "ic09",
        "ic10",
        "ic11",
        "ic12",
        "ic13",
        "ic14",
    ]);
    assert.equal(digest(icns), "5a33a6c7b178c7dd0e9072af6d144fb4aaf6963452d70df26eb325bb9572092a");
});
