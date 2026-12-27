// A slow IndexedDB open is not a reason to block startup or to throw away a useful connection.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

/** Stand in for a browser global until the test ends. */
function stub(t: TestContext, name: "indexedDB" | "navigator", value: unknown): void {
    const before = Object.getOwnPropertyDescriptor(globalThis, name);

    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => {
        if (before === undefined) {
            Reflect.deleteProperty(globalThis, name);
        } else {
            Object.defineProperty(globalThis, name, before);
        }
    });
}

/** The cache as a new page loads it, with nothing open yet. */
async function freshCache(page: string): Promise<{ list: () => Promise<unknown[]> }> {
    return import(new URL(`../web/session-cache.js?${page}`, import.meta.url).href);
}

/** Let the promises that are ready run. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

/** An IndexedDB whose opens wait for the test to answer them: `request.onsuccess()`. */
function slowDatabase(t: TestContext) {
    const result = { onsuccess: () => {}, result: [] };
    const request = {
        onsuccess: () => {},
        result: {
            transaction: () => ({
                objectStore: () => ({
                    getAll: () => {
                        setImmediate(() => result.onsuccess());

                        return result;
                    },
                }),
            }),
        },
    };
    const open = t.mock.fn(() => request);

    stub(t, "indexedDB", { open });

    return { open, request };
}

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

    stub(t, "indexedDB", { open });
    // A browser on a plain http address: no locks, so the open starts at once.
    stub(t, "navigator", {});
    const { list } = await freshCache("late");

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

test("the session cache opens only once it has the lock, and keeps the lock until the open is answered", async (t) => {
    const { open, request } = slowDatabase(t);
    let grant: (() => Promise<void>) | undefined;

    stub(t, "navigator", {
        locks: {
            request: (_name: string, run: () => Promise<void>) =>
                new Promise((resolve, reject) => {
                    grant = () => {
                        const held = run();

                        held.then(resolve, reject);

                        return held;
                    };
                }),
        },
    });
    const { list } = await freshCache("locked");
    const listed = list();

    await settle();
    assert.equal(open.mock.callCount(), 0, "another page has the lock");

    let released = false;
    const held = grant!().then(() => (released = true));

    assert.equal(open.mock.callCount(), 1);
    await settle();
    assert.equal(released, false, "the open is not answered yet");

    request.onsuccess();
    await held;
    assert.deepEqual(await listed, []);
});

test("the session cache opens without a lock when the browser refuses one", async (t) => {
    const { open, request } = slowDatabase(t);

    stub(t, "navigator", {
        locks: {
            request: () => Promise.reject(new DOMException("No locks here", "SecurityError")),
        },
    });
    const { list } = await freshCache("refused");
    const listed = list();

    await settle();
    assert.equal(open.mock.callCount(), 1);
    request.onsuccess();
    assert.deepEqual(await listed, []);
});
