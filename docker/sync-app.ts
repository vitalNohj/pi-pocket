/**
 * Syncs Pi Pocket's image copy (`/opt/pi-pocket`) into the container's persistent `/app` volume
 * before the launcher starts, and prints the entrypoint path (`bin/pi-pocket.js`) to stdout.
 *
 * - Default container mode: keeps `/app/node_modules/pi-pocket` as a standalone npm package so
 *   Menu -> Update Pi Pocket uses the built-in atomic `npm-global` updater and updates survive
 *   container recreation. A rebuilt image refreshes `/app` only when its version is the same
 *   (new build) or newer, and never overwrites an in-app update that moved `/app` ahead or an
 *   update still in flight.
 * - Host checkout mode (`PI_POCKET_APP=.`): when `/app/.git` exists, runs the mounted checkout
 *   directly, with its runtime packages on a separate container-owned mount.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
    accessSync,
    constants,
    cpSync,
    existsSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    renameSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { isMountPoint } from "../src/server/mount-points.ts";
import { restoreMissingNpmPackage, updatePaths } from "../src/server/update-state.ts";

const IMAGE_STAMP = ".pocket-image.json";
const RELEASE_VERSION =
    /^(\d{1,4})\.(\d{1,4})\.(\d{1,4})(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

type ImageStamp = { version?: string; buildId?: string };

export interface SyncAppOptions {
    imageDir?: string;
    appDir?: string;
    log?: (line: string) => void;
    installModules?: (appDir: string) => void;
    isMountPoint?: (path: string) => boolean;
    isWritable?: (path: string) => boolean;
}

function readJson(path: string): Record<string, unknown> | undefined {
    try {
        const value: unknown = JSON.parse(readFileSync(path, "utf8"));

        return typeof value === "object" && value !== null && !Array.isArray(value)
            ? (value as Record<string, unknown>)
            : undefined;
    } catch {
        return undefined;
    }
}

function readPackageVersion(dir: string): string | undefined {
    const pkg = readJson(join(dir, "package.json"));

    return pkg?.name === "pi-pocket" && typeof pkg.version === "string" ? pkg.version : undefined;
}

function readStamp(dir: string): ImageStamp {
    const raw = readJson(join(dir, IMAGE_STAMP));

    return {
        ...(typeof raw?.version === "string" ? { version: raw.version } : {}),
        ...(typeof raw?.buildId === "string" ? { buildId: raw.buildId } : {}),
    };
}

function writeStamp(dir: string, stamp: ImageStamp): void {
    const target = join(dir, IMAGE_STAMP);
    const temp = `${target}.${process.pid}.tmp`;

    writeFileSync(temp, `${JSON.stringify(stamp, null, 4)}\n`);
    renameSync(temp, target);
}

/** Semver release comparison matching `src/server/versions.ts` (stable > pre-release). */
export function compareVersions(a: string, b: string): number | undefined {
    const parse = (raw: string) => {
        const match = RELEASE_VERSION.exec(raw.replace(/\+.*$/, ""));

        return match === null
            ? undefined
            : {
                  nums: [Number(match[1]), Number(match[2]), Number(match[3])] as const,
                  pre: match[4] === undefined ? [] : match[4].split("."),
              };
    };

    const left = parse(a);
    const right = parse(b);

    if (left === undefined || right === undefined) {
        return undefined;
    }

    for (let i = 0; i < 3; i += 1) {
        if (left.nums[i] !== right.nums[i]) {
            return left.nums[i]! - right.nums[i]!;
        }
    }

    if (left.pre.length === 0 || right.pre.length === 0) {
        return right.pre.length - left.pre.length;
    }

    const len = Math.max(left.pre.length, right.pre.length);

    for (let i = 0; i < len; i += 1) {
        const l = left.pre[i];
        const r = right.pre[i];

        if (l === undefined) {
            return -1;
        }

        if (r === undefined) {
            return 1;
        }

        if (l === r) {
            continue;
        }

        const lNum = /^\d+$/.test(l);
        const rNum = /^\d+$/.test(r);

        if (lNum && rNum) {
            return Number(l) - Number(r);
        }

        if (lNum !== rNum) {
            return lNum ? -1 : 1;
        }

        return l < r ? -1 : 1;
    }

    return 0;
}

function defaultInstallModules(appDir: string): void {
    const result = spawnSync("npm", ["ci", "--omit=dev", "--no-audit", "--no-fund"], {
        cwd: appDir,
        stdio: ["ignore", "pipe", "inherit"],
    });

    if (result.status !== 0) {
        throw new Error(`npm ci --omit=dev in ${appDir} exited with status ${result.status}`);
    }
}

function isWritable(path: string): boolean {
    try {
        accessSync(path, constants.W_OK | constants.X_OK);

        return true;
    } catch {
        return false;
    }
}

function prepareCheckout(
    appDir: string,
    log: (line: string) => void,
    options: SyncAppOptions,
): void {
    const modules = join(appDir, "node_modules");

    const workspaces = readJson(join(appDir, "package.json"))?.workspaces;

    // npm ci clears node_modules in the root and every workspace. Refuse unfamiliar layouts until they get mounts.
    if (
        workspaces !== undefined &&
        (!Array.isArray(workspaces) || workspaces.some((each) => each !== "packages/runner"))
    ) {
        throw new Error(
            "The host checkout has workspaces not covered by docker-compose.checkout.yml.",
        );
    }

    const dependencyDirs = [
        modules,
        ...(workspaces?.length ? [join(appDir, "packages", "runner", "node_modules")] : []),
    ];

    for (const dir of dependencyDirs) {
        if (!(options.isMountPoint ?? isMountPoint)(dir)) {
            throw new Error(
                `Mount a separate volume at ${dir} for a host checkout (use docker-compose.checkout.yml).`,
            );
        }

        if (!(options.isWritable ?? isWritable)(dir)) {
            throw new Error(
                `The checkout dependency volume at ${dir} is not writable; see the non-root checkout setup in docs/docker.md.`,
            );
        }
    }

    const stamps = dependencyDirs.map((dir) => join(dir, ".pocket-checkout-deps"));
    const fingerprint = createHash("sha256")
        .update(readFileSync(join(appDir, "package-lock.json")))
        .update(JSON.stringify([process.platform, process.arch, process.version]))
        .digest("hex");

    if (stamps.every((stamp) => existsSync(stamp) && readFileSync(stamp, "utf8") === fingerprint)) {
        return;
    }

    log("Installing runtime packages from the mounted checkout's lockfile…");

    for (const stamp of stamps) {
        rmSync(stamp, { force: true });
    }

    (options.installModules ?? defaultInstallModules)(appDir);

    for (const stamp of stamps) {
        writeFileSync(stamp, fingerprint);
    }
}

function replacePackage(
    imageDir: string,
    liveDir: string,
    appDir: string,
    stamp: ImageStamp,
): void {
    const nodeModulesDir = join(appDir, "node_modules");

    mkdirSync(nodeModulesDir, { recursive: true });
    const staging = join(nodeModulesDir, `.pi-pocket-image-${process.pid}-${Date.now()}`);
    const previous = join(nodeModulesDir, `.pi-pocket-old-${process.pid}-${Date.now()}`);

    try {
        cpSync(imageDir, staging, { recursive: true, verbatimSymlinks: true });

        if (existsSync(liveDir)) {
            renameSync(liveDir, previous);
        }

        try {
            renameSync(staging, liveDir);
        } catch (error) {
            if (!existsSync(liveDir) && existsSync(previous)) {
                renameSync(previous, liveDir);
            }

            throw error;
        }

        writeStamp(appDir, stamp);
    } finally {
        rmSync(staging, { recursive: true, force: true });
        rmSync(previous, { recursive: true, force: true });
    }
}

/** Prepare `/app` from `/opt/pi-pocket` (or use a mounted host checkout) and return `bin/pi-pocket.js`. */
export function syncAppVolume(options: SyncAppOptions = {}): string {
    const imageDir = resolve(
        options.imageDir ?? process.env.PI_POCKET_IMAGE_DIR ?? "/opt/pi-pocket",
    );
    const appDir = resolve(options.appDir ?? "/app");
    const log = options.log ?? ((line: string) => console.error(line));

    // Optional host checkout mode (`PI_POCKET_APP=.`): run the mounted git repository directly.
    if (existsSync(join(appDir, ".git")) && readPackageVersion(appDir) !== undefined) {
        prepareCheckout(appDir, log, options);

        return join(appDir, "bin", "pi-pocket.js");
    }

    const imageVersion = readPackageVersion(imageDir);

    if (imageVersion === undefined) {
        throw new Error(`Image copy at ${imageDir} is not a valid Pi Pocket package.`);
    }

    const imageStamp: ImageStamp = {
        ...readStamp(imageDir),
        version: imageVersion,
    };
    const nodeModulesDir = join(appDir, "node_modules");
    const liveDir = join(nodeModulesDir, "pi-pocket");
    const { pending } = updatePaths(liveDir);

    // Never overwrite a pending update. Use the launcher's recovery rules, including for one-way updates.
    if (existsSync(pending)) {
        if (!existsSync(liveDir) && !restoreMissingNpmPackage(liveDir)) {
            throw new Error(
                "The live npm package is missing and its pending update cannot be read.",
            );
        }

        return join(liveDir, "bin", "pi-pocket.js");
    }

    const liveVersion = readPackageVersion(liveDir);

    if (liveVersion === undefined) {
        if (existsSync(appDir)) {
            const entries = readdirSync(appDir).filter(
                (name) => name !== "lost+found" && name !== IMAGE_STAMP && name !== "node_modules",
            );

            if (entries.length > 0 || existsSync(liveDir)) {
                throw new Error(
                    `${appDir} holds existing files that are not a Pi Pocket install; refusing to overwrite it.`,
                );
            }
        }

        replacePackage(imageDir, liveDir, appDir, imageStamp);

        return join(liveDir, "bin", "pi-pocket.js");
    }

    const cmp = compareVersions(liveVersion, imageVersion);

    if (cmp !== undefined && cmp > 0) {
        log(
            `Pi Pocket in ${appDir} (${liveVersion}) is newer than this image (${imageVersion}); rebuild the image to update Node.js, Chromium, and system tools.`,
        );

        return join(liveDir, "bin", "pi-pocket.js");
    }

    const appStamp = readStamp(appDir);
    const sameBuild =
        cmp === 0 && imageStamp.buildId !== undefined && appStamp.buildId === imageStamp.buildId;

    if (!sameBuild) {
        replacePackage(imageDir, liveDir, appDir, imageStamp);
    }

    return join(liveDir, "bin", "pi-pocket.js");
}

if (
    process.argv[1] !== undefined &&
    import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
    process.stdout.write(`${syncAppVolume()}\n`);
}
