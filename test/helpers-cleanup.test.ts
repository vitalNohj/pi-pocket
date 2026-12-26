import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { lstatSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";

const HELPERS = new URL("./helpers.ts", import.meta.url).href;
const IMPORT = `
const { root, home } = await import(process.argv[1]);

if (process.argv[2] === "stay") {
    // Keep the channel open until the parent kills the process, without a timer.
    process.on("disconnect", () => {});
}

process.send([root, home]);
`;

function startImport(temporary: string, stay: boolean) {
    const child = spawn(
        process.execPath,
        ["--input-type=module", "--eval", IMPORT, HELPERS, ...(stay ? ["stay"] : [])],
        {
            env: { ...process.env, TMPDIR: temporary, TEMP: temporary, TMP: temporary },
            stdio: ["ignore", "ignore", "inherit", "ipc"],
        },
    );
    const closed = new Promise<[number | null, NodeJS.Signals | null]>((done) => {
        child.once("close", (code, signal) => done([code, signal]));
    });
    const folders = Promise.race([
        once(child, "message").then(([message]) => message as [root: string, home: string]),
        closed.then(([code, signal]) => {
            throw new Error(`The child exited before importing helpers.ts (${signal ?? code}).`);
        }),
    ]);

    return { child, closed, folders };
}

test("a helper import sweeps a killed process's folders, but leaves live and legacy folders", async (t) => {
    const temporary = mkdtempSync(join(tmpdir(), "pocket-helpers-cleanup-"));
    const imports: ReturnType<typeof startImport>[] = [];

    t.after(async () => {
        for (const { child } of imports) {
            if (child.exitCode === null && child.signalCode === null) {
                child.kill("SIGKILL");
            }
        }

        await Promise.all(imports.map(({ closed }) => closed));
        rmSync(temporary, { recursive: true, force: true });
    });
    const kept = [
        mkdtempSync(join(temporary, `pi-pocket-test-${process.pid}-`)),
        mkdtempSync(join(temporary, "pi-pocket-test-")),
        mkdtempSync(join(temporary, "pi-pocket-test-home-")),
    ];
    const killed = startImport(temporary, true);

    imports.push(killed);
    const abandoned = await killed.folders;

    assert.match(
        basename(abandoned[0]),
        new RegExp(`^pi-pocket-test-${killed.child.pid}-[A-Za-z0-9]{6}$`),
    );
    assert.match(
        basename(abandoned[1]),
        new RegExp(`^pi-pocket-test-home-${killed.child.pid}-[A-Za-z0-9]{6}$`),
    );
    assert.ok(killed.child.kill("SIGKILL"));
    assert.deepEqual(await killed.closed, [null, "SIGKILL"]);

    for (const folder of abandoned) {
        assert.ok(lstatSync(folder).isDirectory(), `${folder} survived SIGKILL`);
    }

    const next = startImport(temporary, false);

    imports.push(next);
    await next.folders;
    assert.deepEqual(await next.closed, [0, null]);
    // Where Node cannot check ownership, it must not sweep. The normal exit still removes its own folders.
    const expected = process.getuid === undefined ? [...kept, ...abandoned] : kept;

    assert.deepEqual(
        readdirSync(temporary).sort(),
        expected.map((folder) => basename(folder)).sort(),
        "the next import sweeps only the dead process's folders and cleans up its own on exit",
    );
});
