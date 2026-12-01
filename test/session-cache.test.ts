// A slow IndexedDB open is not a reason to block startup or to throw away a useful connection.
import assert from "node:assert/strict";
import { test } from "node:test";
// @ts-expect-error: a browser module, without types.
import { list } from "../web/session-cache.js";

test("the session cache uses an open that answers after the caller's deadline", async (t) => {
    const close = t.mock.fn();
    const result = { onsuccess: () => {}, result: [] };
    const request = {
        onsuccess: () => {},
        result: {
            close,
            transaction: () => ({ objectStore: () => ({ getAll: () => result }) }),
        },
    };
    const open = t.mock.fn(() => request);
    const indexedDB = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");

    Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: { open } });
    t.after(() => {
        if (indexedDB === undefined) {
            Reflect.deleteProperty(globalThis, "indexedDB");
        } else {
            Object.defineProperty(globalThis, "indexedDB", indexedDB);
        }
    });
    t.mock.timers.enable({ apis: ["setTimeout"] });

    const first = assert.rejects(list(), { message: "The session cache did not open" });

    t.mock.timers.tick(1000);
    await first;

    request.onsuccess();
    assert.equal(close.mock.callCount(), 0, "the late connection is still useful");

    const later = list();

    assert.equal(open.mock.callCount(), 1, "the next read uses the same connection");
    await Promise.resolve();
    result.onsuccess();
    assert.deepEqual(await later, []);
});
