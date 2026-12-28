/**
 * What a new worktree gets besides the commit: the repository's new files, and what `.worktreeinclude` names. Runs in a
 * helper (`folder-reads.ts`): a disk that does not answer ends it at its time limit.
 */
import { constants } from "node:fs";
import { copyFile, lstat, mkdir, opendir, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { openNoFollow } from "./no-follow.ts";
import { realStrict } from "./repo-files.ts";
import { copyWorktreeFile } from "./runner-worktree-copy.ts";

/** How many bytes of new files a new worktree gets, all together; any file that would go past it is left out. */
export const MAX_COPIED_BYTES = 50 * 1024 * 1024;

/** Maximum size of a repo-root `.worktreeinclude` manifest. */
export const MAX_INCLUDE_BYTES = 64 * 1024;
/** Bound the walk even when the included directories contain many empty files. */
const MAX_INCLUDE_ENTRIES = 10_000;

export type WorktreeDestProbe =
    | { kind: "missing" }
    | { kind: "dir"; realPath: string }
    | { kind: "symlink" }
    | { kind: "other" }
    | { kind: "error" };

function withinDir(root: string, candidate: string): boolean {
    const prefix = root.endsWith(sep) ? root : root + sep;

    return candidate.startsWith(prefix);
}

async function probeWorktreePath(target: string): Promise<WorktreeDestProbe> {
    try {
        const stats = await lstat(target);

        if (stats.isSymbolicLink()) {
            return { kind: "symlink" };
        }

        if (stats.isDirectory()) {
            const realPath = realStrict(target);

            return realPath === undefined ? { kind: "error" } : { kind: "dir", realPath };
        }

        return { kind: "other" };
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === "ENOENT"
            ? { kind: "missing" }
            : { kind: "error" };
    }
}

/**
 * Verify that `parts` targets a non-existent leaf under real, confined parent directories inside `realInto`.
 * Fails closed on symlinks (valid or dangling), non-directory parents, existing leaves, or ambiguous OS errors.
 */
export async function checkWorktreeDestination(
    realInto: string,
    parts: readonly string[],
    probe: (target: string) => Promise<WorktreeDestProbe> = probeWorktreePath,
): Promise<{ dest: string; missingFrom: number } | undefined> {
    if (
        parts.length === 0 ||
        parts[0] === ".git" ||
        parts.some(
            (part) =>
                part === "" ||
                part === "." ||
                part === ".." ||
                part.includes("/") ||
                (sep === "\\" && part.includes("\\")),
        )
    ) {
        return undefined;
    }

    const dest = resolve(realInto, ...parts);

    if (!withinDir(realInto, dest)) {
        return undefined;
    }

    let current = realInto;
    let missingFrom = -1;

    for (let i = 0; i < parts.length - 1; i++) {
        current = join(current, parts[i]!);
        const state = await probe(current);

        if (state.kind === "missing") {
            missingFrom = i;

            break;
        }

        if (state.kind !== "dir" || !withinDir(realInto, state.realPath)) {
            return undefined;
        }
    }

    if (missingFrom === -1) {
        const leaf = await probe(dest);

        if (leaf.kind !== "missing") {
            return undefined;
        }
    }

    return { dest, missingFrom };
}

async function prepareWorktreeDestination(
    realInto: string,
    parts: readonly string[],
): Promise<string | undefined> {
    const checked = await checkWorktreeDestination(realInto, parts);

    if (checked === undefined) {
        return undefined;
    }

    if (checked.missingFrom >= 0) {
        let current = resolve(realInto, ...parts.slice(0, checked.missingFrom));

        for (let i = checked.missingFrom; i < parts.length - 1; i++) {
            current = join(current, parts[i]!);

            try {
                await mkdir(current);
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
                    return undefined;
                }
            }

            const state = await probeWorktreePath(current);

            if (state.kind !== "dir" || !withinDir(realInto, state.realPath)) {
                return undefined;
            }
        }
    }

    const leaf = await probeWorktreePath(checked.dest);

    return leaf.kind === "missing" ? checked.dest : undefined;
}

/** Bootstrap `.worktreeinclude` with independent copies, never links into the source checkout. */
async function applyWorktreeInclude(root: string, into: string): Promise<void> {
    const manifest = await openNoFollow(join(root, ".worktreeinclude")).catch(() => undefined);

    if (manifest === undefined) {
        return;
    }

    const bytes = Buffer.alloc(MAX_INCLUDE_BYTES + 1);
    let raw: string;

    try {
        const info = await manifest.stat();

        if (!info.isFile() || info.size > MAX_INCLUDE_BYTES) {
            return;
        }

        const { bytesRead } = await manifest.read(bytes, 0, bytes.length, 0);

        if (bytesRead > MAX_INCLUDE_BYTES) {
            return;
        }

        raw = bytes.toString("utf8", 0, bytesRead);
    } catch {
        return;
    } finally {
        await manifest.close();
    }

    const realRoot = realStrict(root);
    const realInto = realStrict(into);

    if (realRoot === undefined || realInto === undefined) {
        return;
    }

    let left = MAX_COPIED_BYTES;
    let entries = MAX_INCLUDE_ENTRIES;

    const seed = async (parts: string[]): Promise<void> => {
        if (left === 0 || entries-- <= 0 || parts.at(-1)?.toLowerCase() === ".git") {
            return;
        }

        const source = join(realRoot, ...parts);
        const info = await lstat(source);

        if (info.isFile() && info.size <= left) {
            const result = await copyWorktreeFile(realRoot, realInto, parts.join("/"), left);

            if (typeof result === "number") {
                left -= result;
            }
        } else if (info.isDirectory() && relative(source, await realpath(source)) === "") {
            const dir = await opendir(source);

            for await (const entry of dir) {
                if (left === 0 || entries <= 0) {
                    break;
                }

                await seed([...parts, entry.name]).catch(() => undefined);
            }
        }
    };

    for (const rawLine of raw.split(/\r?\n/)) {
        const line = rawLine.trim().replace(/\\/g, "/").replace(/\/+$/, "");
        const parts = line.split("/");

        if (
            line.startsWith("#") ||
            isAbsolute(line) ||
            /^[A-Za-z]:/.test(line) ||
            parts.some(
                (part) =>
                    part === "" || part === "." || part === ".." || part.toLowerCase() === ".git",
            )
        ) {
            continue;
        }

        await seed(parts).catch(() => undefined);
    }
}

/** Copy the repository's new (untracked, not ignored) files into the worktree. Returns the ones left out for size. */
async function copyNewFiles(
    root: string,
    into: string,
    untracked: readonly string[],
): Promise<string[]> {
    if (untracked.length === 0) {
        return [];
    }

    const realInto = realStrict(into);

    if (realInto === undefined) {
        return [];
    }

    const skipped: string[] = [];
    let copied = 0;

    for (const path of untracked) {
        if (path === "") {
            continue;
        }

        const parts = path.split("/");
        const from = join(root, path);
        const stats = await lstat(from).catch(() => undefined);

        if (stats === undefined || !stats.isFile()) {
            continue;
        }

        if (copied + stats.size > MAX_COPIED_BYTES) {
            skipped.push(path);
            continue;
        }

        const dest = await prepareWorktreeDestination(realInto, parts);

        if (dest === undefined) {
            continue;
        }

        await copyFile(from, dest, constants.COPYFILE_EXCL);
        copied += stats.size;
    }

    return skipped;
}

/** Both copies. Returns the new files that were left out for their size. */
export async function copyToWorktree(
    root: string,
    into: string,
    untracked: readonly string[],
): Promise<string[]> {
    const skipped = await copyNewFiles(root, into, untracked);

    await applyWorktreeInclude(root, into);

    return skipped;
}
