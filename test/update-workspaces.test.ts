import assert from "node:assert/strict";
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    readdirSync,
    renameSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import {
    restoreModules,
    swapInModules,
    updatePaths,
    workspaceFolders,
} from "../src/server/update-state.ts";

const rootModules = "node_modules";
const runnerModules = "packages/runner/node_modules";
const folders = [rootModules, runnerModules];

function fixture(t: TestContext) {
    const app = mkdtempSync(join(tmpdir(), "pi-pocket-update-workspaces-"));

    t.after(() => rmSync(app, { recursive: true, force: true }));

    return { app, ...updatePaths(app) };
}

function writeMarker(dir: string, marker: string): void {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "marker.txt"), marker);
}

function marker(dir: string): string | undefined {
    return existsSync(dir) ? readFileSync(join(dir, "marker.txt"), "utf8") : undefined;
}

test("workspaceFolders reads the runner workspace, not installed dependencies", () => {
    const lock = JSON.stringify({
        packages: {
            "": { workspaces: ["packages/runner"] },
            "node_modules/@earendil-works/pi-env": { version: "1.7.0" },
            "node_modules/pi-pocket-runner": { resolved: "packages/runner", link: true },
            "packages/runner": { name: "pi-pocket-runner" },
            "packages/runner/node_modules/@earendil-works/pi-env": { version: "1.6.0" },
        },
    });

    assert.deepEqual(workspaceFolders(lock), ["packages/runner"]);
});

test("workspaceFolders sorts folders and only skips node_modules as a whole segment", () => {
    const lock = JSON.stringify({
        packages: { "packages/runner": {}, "packages/node_modules-tools": {} },
    });

    assert.deepEqual(workspaceFolders(lock), ["packages/node_modules-tools", "packages/runner"]);
});

test("workspaceFolders returns no folders when the lock has no workspaces or no packages map", () => {
    assert.deepEqual(workspaceFolders('{"packages":{"":{},"node_modules/example":{}}}'), []);
    assert.deepEqual(workspaceFolders('{"lockfileVersion":1}'), []);
});

for (const key of ["/outside", "C:/outside", "packages/../runner", "packages\\runner"]) {
    test(`workspaceFolders refuses ${JSON.stringify(key)}`, () => {
        const lock = JSON.stringify({ packages: { "": {}, [key]: {} } });

        assert.throws(() => workspaceFolders(lock), {
            message: `The release's package-lock.json names a workspace outside the checkout: ${key}`,
        });
    });
}

for (const [name, before, fresh] of [
    ["(i) adds the nested folder", undefined, "new runner"],
    ["(ii) replaces the nested folder", "old runner", "new runner"],
    ["(iii) removes a stale nested folder", "old runner", undefined],
] as const) {
    test(`workspace modules: ${name}`, (t) => {
        const { app, staging, previous, failed } = fixture(t);

        writeMarker(join(app, rootModules), "old root");
        writeMarker(join(staging, rootModules), "new root");

        if (before !== undefined) {
            writeMarker(join(app, runnerModules), before);
        }

        if (fresh !== undefined) {
            writeMarker(join(staging, runnerModules), fresh);
        }

        writeFileSync(join(staging, "folders.json"), JSON.stringify(folders));
        swapInModules(app);

        assert.equal(marker(join(app, rootModules)), "new root");
        assert.equal(marker(join(previous, rootModules)), "old root");
        assert.equal(
            marker(join(app, runnerModules)),
            fresh,
            "new nested packages in the checkout",
        );
        assert.equal(marker(join(previous, runnerModules)), before, "old nested packages kept");
        assert.deepEqual(JSON.parse(readFileSync(join(previous, "folders.json"), "utf8")), [
            { folder: rootModules, had: true },
            { folder: runnerModules, had: before !== undefined },
        ]);
        assert.equal(existsSync(staging), false);

        assert.equal(restoreModules(app), true);
        assert.equal(marker(join(app, rootModules)), "old root");
        assert.equal(marker(join(app, runnerModules)), before, "old nested state restored");
        assert.equal(existsSync(previous), false);
        assert.equal(existsSync(failed), false);
    });

    // A server stopped hard between two renames (a power cut, a kill): the next start puts the packages back
    // (`finishPartial`). The swap's own note is real; the folders are then put as each stop leaves them.
    test(`workspace modules: ${name}, stopped after the root moved and before the workspace`, (t) => {
        const { app, staging, previous, failed } = fixture(t);

        writeMarker(join(app, rootModules), "old root");
        writeMarker(join(staging, rootModules), "new root");

        if (before !== undefined) {
            writeMarker(join(app, runnerModules), before);
        }

        if (fresh !== undefined) {
            writeMarker(join(staging, runnerModules), fresh);
        }

        writeFileSync(join(staging, "folders.json"), JSON.stringify(folders));
        swapInModules(app);

        // Undo the workspace's two moves: the stop came before them.
        if (fresh !== undefined) {
            mkdirSync(dirname(join(staging, runnerModules)), { recursive: true });
            renameSync(join(app, runnerModules), join(staging, runnerModules));
        }

        if (before !== undefined) {
            renameSync(join(previous, runnerModules), join(app, runnerModules));
        }

        assert.equal(restoreModules(app), true);
        assert.equal(marker(join(app, rootModules)), "old root");
        assert.equal(
            marker(join(app, runnerModules)),
            before,
            "the workspace's packages from before are still there, and nothing of the update",
        );
        assert.equal(existsSync(previous), false);
        assert.equal(existsSync(failed), false);
    });

    test(`workspace modules: ${name}, stopped between the workspace's two moves`, (t) => {
        const { app, staging, previous, failed } = fixture(t);

        writeMarker(join(app, rootModules), "old root");
        writeMarker(join(staging, rootModules), "new root");

        if (before !== undefined) {
            writeMarker(join(app, runnerModules), before);
        }

        if (fresh !== undefined) {
            writeMarker(join(staging, runnerModules), fresh);
        }

        writeFileSync(join(staging, "folders.json"), JSON.stringify(folders));
        swapInModules(app);

        // Undo the second move alone: the packages before are kept, and the update's did not come in.
        if (fresh !== undefined) {
            mkdirSync(dirname(join(staging, runnerModules)), { recursive: true });
            renameSync(join(app, runnerModules), join(staging, runnerModules));
        }

        assert.equal(restoreModules(app), true);
        assert.equal(marker(join(app, rootModules)), "old root");
        assert.equal(marker(join(app, runnerModules)), before);
        assert.equal(existsSync(previous), false);
        assert.equal(existsSync(failed), false);
    });

    test(`workspace modules: ${name}, a restore stopped before it cleaned up runs again`, (t) => {
        const { app, staging, previous } = fixture(t);

        writeMarker(join(app, rootModules), "old root");
        writeMarker(join(staging, rootModules), "new root");

        if (before !== undefined) {
            writeMarker(join(app, runnerModules), before);
        }

        if (fresh !== undefined) {
            writeMarker(join(staging, runnerModules), fresh);
        }

        writeFileSync(join(staging, "folders.json"), JSON.stringify(folders));
        swapInModules(app);
        const note = readFileSync(join(previous, "folders.json"), "utf8");

        assert.equal(restoreModules(app), true);
        // The note is still there: the stop came before `previous/` went.
        mkdirSync(previous, { recursive: true });
        writeFileSync(join(previous, "folders.json"), note);

        assert.equal(restoreModules(app), false, "no root packages are left to put back");
        assert.equal(marker(join(app, rootModules)), "old root");
        assert.equal(marker(join(app, runnerModules)), before);
        assert.equal(existsSync(previous), false);
    });
}

test("a list that names a folder outside the checkout, or not a packages folder, is not followed", (t) => {
    for (const bad of [
        "../outside/node_modules",
        "/abs/node_modules",
        "packages/runner",
        "a//node_modules",
    ]) {
        const { app, staging, previous } = fixture(t);

        writeMarker(join(app, rootModules), "old root");
        writeMarker(join(app, runnerModules), "old runner");
        writeMarker(join(staging, rootModules), "new root");
        writeFileSync(join(staging, "folders.json"), JSON.stringify([rootModules, bad]));
        swapInModules(app);

        assert.deepEqual(
            JSON.parse(readFileSync(join(previous, "folders.json"), "utf8")),
            [{ folder: rootModules, had: true }],
            bad,
        );
        assert.equal(marker(join(app, rootModules)), "new root");
        assert.equal(marker(join(app, runnerModules)), "old runner");

        writeFileSync(
            join(previous, "folders.json"),
            JSON.stringify([
                { folder: rootModules, had: true },
                { folder: bad, had: false },
            ]),
        );
        assert.equal(restoreModules(app), true);
        assert.equal(marker(join(app, rootModules)), "old root");
        assert.equal(marker(join(app, runnerModules)), "old runner");
    }
});

test("a blocked later workspace move reverses the root and first workspace moves", (t) => {
    const { app, staging, previous } = fixture(t);
    const blockedModules = "packages/stop/node_modules";
    const blocker = dirname(join(app, blockedModules));

    writeMarker(join(app, rootModules), "old root");
    writeMarker(join(app, runnerModules), "old runner");
    writeMarker(join(staging, rootModules), "new root");
    writeMarker(join(staging, runnerModules), "new runner");
    writeMarker(join(staging, blockedModules), "new workspace");
    writeFileSync(blocker, "not a folder");
    writeFileSync(join(staging, "folders.json"), JSON.stringify([...folders, blockedModules]));

    assert.throws(() => swapInModules(app), { path: blocker });
    assert.equal(marker(join(app, rootModules)), "old root");
    assert.equal(marker(join(app, runnerModules)), "old runner");
    assert.equal(marker(join(staging, rootModules)), "new root");
    assert.equal(marker(join(staging, runnerModules)), "new runner");
    assert.equal(marker(join(previous, rootModules)), undefined);
    assert.equal(marker(join(previous, runnerModules)), undefined);
    assert.equal(readFileSync(blocker, "utf8"), "not a folder");

    // The server tries this when the swap throws. There is nothing more to put back.
    assert.equal(restoreModules(app), false);
    assert.equal(marker(join(app, rootModules)), "old root");
    assert.equal(marker(join(app, runnerModules)), "old runner");
});

test("workspace rollback still runs without a root backup and returns false for the root", (t) => {
    const { app, staging, previous, failed } = fixture(t);

    writeMarker(join(app, runnerModules), "old runner");
    writeMarker(join(staging, rootModules), "new root");
    writeMarker(join(staging, runnerModules), "new runner");
    writeFileSync(join(staging, "folders.json"), JSON.stringify(folders));
    swapInModules(app);

    assert.equal(restoreModules(app), false);
    assert.equal(marker(join(app, rootModules)), "new root");
    assert.equal(marker(join(app, runnerModules)), "old runner");
    assert.equal(existsSync(previous), false);
    assert.equal(existsSync(failed), false);
});

for (const [name, record] of [
    ["no folders.json", undefined],
    ["a folders.json that is not a list", "{}"],
    ["a folders.json that has a non-string entry", JSON.stringify([...folders, 1])],
] as const) {
    test(`with ${name}, only the root moves and goes back`, (t) => {
        const { app, staging, previous, failed } = fixture(t);

        writeMarker(join(app, rootModules), "old root");
        writeMarker(join(app, runnerModules), "old runner");
        writeMarker(join(staging, runnerModules), "new runner");

        if (record !== undefined) {
            writeFileSync(join(staging, "folders.json"), record);
        }

        swapInModules(app);
        assert.deepEqual(readdirSync(join(app, rootModules)), [], "an empty root takes its place");
        assert.equal(marker(join(app, runnerModules)), "old runner");
        assert.equal(marker(join(previous, rootModules)), "old root");
        assert.equal(marker(join(previous, runnerModules)), undefined);
        assert.equal(existsSync(staging), false);

        if (record === undefined) {
            rmSync(join(previous, "folders.json"));
        } else {
            writeFileSync(join(previous, "folders.json"), record);
        }

        assert.equal(restoreModules(app), true);
        assert.equal(marker(join(app, rootModules)), "old root");
        assert.equal(marker(join(app, runnerModules)), "old runner");
        assert.equal(existsSync(previous), false);
        assert.equal(existsSync(failed), false);
    });
}
