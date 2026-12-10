// Docker app-volume sync (`docker/sync-app.ts`) and container npm-global detection (`PI_POCKET_NPM_ROOT`).
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { compareVersions, syncAppVolume } from "../docker/sync-app.ts";
import { listedMountPoint } from "../src/server/mount-points.ts";
import { npmInstallKind, npmWritable } from "../src/server/npm-install.ts";
import { updatePaths, writePending } from "../src/server/update-state.ts";

function writePackage(dir: string, version: string, marker: string, buildId?: string): void {
    mkdirSync(join(dir, "bin"), { recursive: true });
    writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({ name: "pi-pocket", version }, null, 4),
    );
    writeFileSync(join(dir, "bin", "pi-pocket.js"), `// ${marker}\n`);

    if (buildId !== undefined) {
        writeFileSync(
            join(dir, ".pocket-image.json"),
            JSON.stringify({ version, buildId }, null, 4),
        );
    }
}

test("compareVersions orders stable releases above pre-releases and compares numeric parts", () => {
    assert.ok((compareVersions("0.31.1", "0.31.0") ?? 0) > 0);
    assert.ok((compareVersions("0.31.0", "0.31.0-beta.2") ?? 0) > 0);
    assert.ok((compareVersions("0.31.0-beta.10", "0.31.0-beta.2") ?? 0) > 0);
    assert.equal(compareVersions("0.31.1", "0.31.1"), 0);
});

test("syncAppVolume seeds an empty volume, preserves newer in-app updates, and refreshes on image rebuilds", async () => {
    const root = mkdtempSync(join(tmpdir(), "pocket-docker-sync-"));
    const imageDir = join(root, "image");
    const appDir = join(root, "app");
    const logs: string[] = [];

    try {
        // 1. Fresh volume seed from 0.31.0 image.
        writePackage(imageDir, "0.31.0", "image-build-1", "build-1");
        mkdirSync(appDir, { recursive: true });

        const entry = syncAppVolume({ imageDir, appDir, log: (line) => logs.push(line) });
        const liveDir = join(appDir, "node_modules", "pi-pocket");

        assert.equal(entry, join(liveDir, "bin", "pi-pocket.js"));
        assert.ok(readFileSync(entry, "utf8").includes("image-build-1"));

        // Container PI_POCKET_NPM_ROOT classifies the live volume package as writable npm-global.
        const prevRoot = process.env.PI_POCKET_NPM_ROOT;

        try {
            process.env.PI_POCKET_NPM_ROOT = join(appDir, "node_modules");
            assert.equal(await npmInstallKind(liveDir), "npm-global");
            assert.equal(await npmWritable(liveDir), true);
        } finally {
            if (prevRoot === undefined) {
                delete process.env.PI_POCKET_NPM_ROOT;
            } else {
                process.env.PI_POCKET_NPM_ROOT = prevRoot;
            }
        }

        // 2. Same image buildId is a no-op (does not recopy).
        writeFileSync(join(liveDir, "sentinel.txt"), "kept");
        syncAppVolume({ imageDir, appDir, log: (line) => logs.push(line) });
        assert.equal(existsSync(join(liveDir, "sentinel.txt")), true);

        // 3. Rebuilt image of the same version (new buildId) replaces the volume copy.
        writePackage(imageDir, "0.31.0", "image-build-2", "build-2");
        syncAppVolume({ imageDir, appDir, log: (line) => logs.push(line) });
        assert.ok(readFileSync(entry, "utf8").includes("image-build-2"));
        assert.equal(existsSync(join(liveDir, "sentinel.txt")), false);

        // 4. In-app update moves /app ahead to 0.31.1 -> recreating with 0.31.0 image keeps 0.31.1 and logs notice.
        writePackage(liveDir, "0.31.1", "in-app-update");
        syncAppVolume({ imageDir, appDir, log: (line) => logs.push(line) });
        assert.ok(readFileSync(entry, "utf8").includes("in-app-update"));
        assert.ok(logs.some((line) => line.includes("0.31.1") && line.includes("0.31.0")));

        // 5. Rebuilt image at 0.32.0 refreshes /app cleanly.
        writePackage(imageDir, "0.32.0", "image-032", "build-3");
        syncAppVolume({ imageDir, appDir, log: (line) => logs.push(line) });
        assert.ok(readFileSync(entry, "utf8").includes("image-032"));
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("syncAppVolume never overwrites while an update is pending and restores a missing live package", () => {
    const root = mkdtempSync(join(tmpdir(), "pocket-docker-pending-"));
    const imageDir = join(root, "image");
    const appDir = join(root, "app");

    try {
        writePackage(imageDir, "0.32.0", "image-032", "build-3");
        const liveDir = join(appDir, "node_modules", "pi-pocket");
        const { previous, failed } = updatePaths(liveDir);
        const pending = {
            v: 1,
            kind: "npm-global",
            tag: "v0.31.1",
            fromVersion: "0.31.0",
            toVersion: "0.31.1",
            from: "",
            to: "",
            branch: null,
            modules: false,
            oneWay: true,
            phase: "switching",
            at: 0,
        } as const;

        writePackage(previous, "0.31.0", "previous-copy");
        writePending(liveDir, pending);

        const entry = syncAppVolume({ imageDir, appDir, log: () => {} });

        assert.equal(entry, join(liveDir, "bin", "pi-pocket.js"));
        assert.ok(readFileSync(entry, "utf8").includes("previous-copy"));

        rmSync(liveDir, { recursive: true });
        writePackage(previous, "0.31.0", "previous-copy");
        writePackage(failed, "0.31.1", "one-way-copy");
        writePending(liveDir, { ...pending, modules: true });
        assert.equal(syncAppVolume({ imageDir, appDir, log: () => {} }), entry);
        assert.ok(readFileSync(entry, "utf8").includes("one-way-copy"));
        assert.ok(existsSync(previous), "the older copy is kept for manual recovery");
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("syncAppVolume refuses to overwrite an unrelated non-empty /app folder", () => {
    const root = mkdtempSync(join(tmpdir(), "pocket-docker-foreign-"));
    const imageDir = join(root, "image");
    const appDir = join(root, "app");

    try {
        writePackage(imageDir, "0.31.1", "image", "build-1");
        mkdirSync(appDir, { recursive: true });
        writeFileSync(join(appDir, "important.txt"), "do not touch");

        assert.throws(
            () => syncAppVolume({ imageDir, appDir, log: () => {} }),
            /refusing to overwrite/i,
        );
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("mount discovery distinguishes a nested mount from a directory on the app mount", () => {
    const app = "79 66 8:1 /src /app rw - ext4 /dev/sda1 rw";
    const modules = "80 79 8:1 /vol /app/node_modules rw - ext4 /dev/sda1 rw";

    assert.equal(listedMountPoint(app, "/app/node_modules"), false);
    assert.equal(listedMountPoint(app + "\n" + modules, "/app/node_modules"), true);
    assert.equal(
        listedMountPoint(
            modules.replace("/app/", "/app\\040checkout/"),
            "/app checkout/node_modules",
        ),
        true,
    );
});

test("syncAppVolume only installs checkout dependencies on a separate mount and refreshes after lockfile changes", () => {
    const root = mkdtempSync(join(tmpdir(), "pocket-docker-host-"));
    const imageDir = join(root, "image");
    const appDir = join(root, "host-checkout");
    let installs = 0;

    try {
        writePackage(imageDir, "0.31.1", "image", "build-1");
        writePackage(appDir, "0.31.0", "host-git");
        mkdirSync(join(appDir, ".git"), { recursive: true });

        const modules = join(appDir, "node_modules");
        const runnerModules = join(appDir, "packages", "runner", "node_modules");

        mkdirSync(runnerModules, { recursive: true });
        const packagePath = join(appDir, "package.json");

        writeFileSync(
            packagePath,
            JSON.stringify({
                ...JSON.parse(readFileSync(packagePath, "utf8")),
                workspaces: ["packages/runner"],
            }),
        );
        const lockfile = join(appDir, "package-lock.json");
        const options = {
            imageDir,
            appDir,
            log: () => {},
            installModules: () => {
                installs++;
            },
        };

        mkdirSync(modules);
        writeFileSync(lockfile, "first lockfile");
        assert.throws(() => syncAppVolume(options), /mount .*node_modules/i);
        assert.equal(installs, 0);

        assert.throws(
            () => syncAppVolume({ ...options, isMountPoint: (path) => path === modules }),
            /packages[/\\]runner[/\\]node_modules/,
        );
        assert.equal(installs, 0, "npm cannot remove the host workspace dependencies");
        const separate = {
            ...options,
            isMountPoint: (path: string) => path === modules || path === runnerModules,
        };

        assert.throws(
            () => syncAppVolume({ ...separate, isWritable: (path: string) => path !== modules }),
            /not writable/,
        );
        assert.equal(installs, 0, "permissions are checked before npm runs");
        const entry = syncAppVolume(separate);

        assert.equal(entry, join(appDir, "bin", "pi-pocket.js"));
        assert.equal(installs, 1);
        assert.equal(syncAppVolume(separate), entry);
        assert.equal(installs, 1);

        // Replace only the runner volume. The root still has a stamp for this lockfile and Node version.
        rmSync(runnerModules, { recursive: true });
        mkdirSync(runnerModules);
        assert.equal(syncAppVolume(separate), entry);
        assert.equal(installs, 2, "the fresh runner volume needs an install too");
        assert.equal(syncAppVolume(separate), entry);
        assert.equal(installs, 2);

        writeFileSync(lockfile, "updated lockfile");
        assert.equal(syncAppVolume(separate), entry);
        assert.equal(installs, 3);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});
