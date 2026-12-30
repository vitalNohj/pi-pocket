/** Runner worktrees use only the session's approved runner environment. */
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { copyWorktreeFile } from "./runner-worktree-copy.ts";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { getOrThrow, type ExecutionEnv } from "@earendil-works/pi-durable/env";
import type { RemoteInfo } from "@earendil-works/pi-env";
import { describe, HttpError } from "./errors.ts";
import { type FolderAccess, localAccess, remoteAccess } from "./folder-access.ts";
import {
    FilterRefusedError,
    GitError,
    gitRefusingRepoFilters,
    removeWithoutRepoFilters,
} from "./git.ts";
import { workspaceScheme } from "./paths.ts";

import type { Worktree } from "./worktrees.ts";

/** The same worktree steps on either disk: git and path rules, with folders and copies on that disk only. */
export type WorktreeAccess = FolderAccess & {
    mkdir(path: string): Promise<void>;
    copyNewFile: typeof copyWorktreeFile;
};

export const localWorktrees: WorktreeAccess = {
    ...localAccess,
    async mkdir(path) {
        await mkdir(path, { recursive: true });
    },
    copyNewFile: copyWorktreeFile,
};

// Runs on Node on the runner's computer; the literal argv are never parsed by a shell.
const COPY_FILE = `const copy = (${copyWorktreeFile.toString()});
const [root, tree, file, left] = process.argv.slice(1);
console.log(JSON.stringify(await copy(root, tree, file, Number(left))));`;

/** No Node file operation reaches a session's computer: even the copied bytes use its approved environment. */
export function remoteWorktrees(env: ExecutionEnv, info: Pick<RemoteInfo, "os">): WorktreeAccess {
    const context = BACKGROUND_CONTEXT;

    return {
        ...remoteAccess(env, info),
        async mkdir(path) {
            getOrThrow(await env.createDir(path, { recursive: true }, context));
        },
        async copyNewFile(root, tree, file, left) {
            let output = "";
            const result = getOrThrow(
                await env.exec(
                    [
                        "node",
                        "--input-type=module",
                        "-e",
                        COPY_FILE,
                        "--",
                        root,
                        tree,
                        file,
                        String(left),
                    ],
                    {
                        cwd: root,
                        timeout: 60,
                        onOutput: (text, _context, info) => {
                            if (info.stream === "stdout") {
                                output = (output + text).slice(-512);
                            }
                        },
                    },
                    context,
                ),
            );

            if (result.exitCode !== 0) {
                throw new Error("The runner could not copy a new worktree file.");
            }

            const copied: unknown = JSON.parse(output.trim());

            if (copied === "skip" || copied === "too-large") {
                return copied;
            }

            if (
                typeof copied !== "number" ||
                !Number.isSafeInteger(copied) ||
                copied < 0 ||
                copied > left
            ) {
                throw new Error("The runner did not report a valid worktree copy size.");
            }

            return copied;
        },
    };
}

/** How many bytes of new files a new worktree gets, all together; any file that would go past it is left out. */
const MAX_COPIED_BYTES = 50 * 1024 * 1024;

/** The top folder of the repository `cwd` is in, or undefined when it is in none. */
async function repositoryOf(cwd: string, access: FolderAccess): Promise<string | undefined> {
    try {
        return (await access.git(cwd, ["rev-parse", "--show-toplevel"])).trim();
    } catch (error) {
        if (error instanceof GitError) {
            return undefined;
        }

        throw error;
    }
}

/** Copy the repository's new (untracked, not ignored) files into the worktree. Returns the ones left out for size. */
async function copyNewFiles(root: string, into: string, access: WorktreeAccess): Promise<string[]> {
    const skipped: string[] = [];
    let copied = 0;

    for (const path of (
        await access.git(root, ["ls-files", "--others", "--exclude-standard", "-z"])
    ).split("\0")) {
        if (path === "") {
            continue;
        }

        const from = access.path.join(root, path);
        const stats = await access.info(from).catch(() => undefined);

        if (stats === undefined || stats.kind !== "file") {
            continue;
        }

        const left = MAX_COPIED_BYTES - copied;
        const result =
            stats.size > left ? "too-large" : await access.copyNewFile(root, into, path, left);

        if (result === "too-large") {
            skipped.push(path);
        } else if (typeof result === "number") {
            copied += result;
        }
    }

    return skipped;
}

/**
 * Make a worktree for a session that works in `cwd`, under `folder`, named after `label`. Returns it, the folder
 * inside it that matches `cwd`, and the new files too big to copy. `signal` stops it between its steps, and what it made
 * goes, as after a failure.
 */
export async function createRunnerWorktree(
    cwd: string,
    folder: string,
    label: string,
    access: WorktreeAccess = localWorktrees,
    guard?: {
        root?(): void;
        beforeGit?(): void;
        created(tree: Worktree): void | Promise<void>;
        check(tree: Worktree): void | Promise<void>;
    },
    signal?: AbortSignal,
): Promise<{ worktree: Worktree; cwd: string; skipped: string[] }> {
    if (workspaceScheme(cwd) !== undefined) {
        throw new HttpError(400, "Remote workspaces do not support worktrees.");
    }

    const root = await repositoryOf(cwd, access);

    if (root === undefined) {
        throw new HttpError(
            400,
            `${cwd} is not in a git repository, so it cannot have a worktree.`,
        );
    }

    // The runner approves `cwd`, not its ancestors. Never widen that permission to reach a repository above it.
    if (access.id !== "" && access.path.relative(await access.realpath(cwd), root) !== "") {
        throw new HttpError(
            400,
            "The repository root is outside the session's approved folder. Start in the repository root to make a worktree.",
        );
    }

    // Where `cwd` is within the repository, as git sees it: `cwd` may be reached through a symbolic link, `root` not.
    const within = (await access.git(cwd, ["rev-parse", "--show-prefix"])).trim();

    if (
        !(await access.git(root, ["rev-parse", "--verify", "--quiet", "HEAD"]).then(
            () => true,
            (error: unknown) => {
                if (error instanceof GitError) {
                    return false;
                }

                throw error;
            },
        ))
    ) {
        throw new HttpError(400, "The repository has no commits yet: commit once, then try again.");
    }

    const slug =
        label
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-+|-+$/g, "")
            .slice(0, 40) || "session";
    const name = `${slug}-${randomUUID().slice(0, 6)}`;
    const worktree: Worktree = {
        path: access.path.join(folder, name),
        branch: `pocket/${name}`,
        source: cwd,
    };

    signal?.throwIfAborted();

    // A guard that checks the folder it goes in (`root`) has made it; otherwise it is made here.
    if (guard?.root === undefined) {
        await access.mkdir(folder);
    } else {
        guard.root();
    }

    // Checking the files out runs no filter the repository names (`gitRefusingRepoFilters`): a file one covers stops
    // the add. Git takes back the folder and its registration itself; the branch it made, new here, goes. No
    // `git worktree prune`: it would also drop other worktrees whose drive is away.
    try {
        await gitRefusingRepoFilters(
            access.git,
            root,
            ["worktree", "add", "-b", worktree.branch, worktree.path, "HEAD"],
            "make the worktree",
            { beforeRun: () => guard?.beforeGit?.(), windows: access.path.sep === "\\" },
        );
    } catch (error) {
        if (error instanceof FilterRefusedError) {
            await access.git(root, ["branch", "-D", worktree.branch]).catch(() => undefined);
        }

        throw error;
    }

    await guard?.created(worktree);

    try {
        signal?.throwIfAborted();
        // Uncommitted changes to tracked files, as a commit object that changes nothing here; empty when there are none.
        // A changed file that a filter the repository names covers cannot be stored or put back without it.
        const changes = (
            await gitRefusingRepoFilters(
                access.git,
                root,
                ["stash", "create"],
                "make the worktree",
                {
                    windows: access.path.sep === "\\",
                },
            )
        ).trim();

        if (changes !== "") {
            await gitRefusingRepoFilters(
                access.git,
                worktree.path,
                ["stash", "apply", changes],
                "make the worktree",
                { windows: access.path.sep === "\\" },
            );
        }

        signal?.throwIfAborted();
        const skipped = await copyNewFiles(root, worktree.path, access);

        signal?.throwIfAborted();

        return { worktree, cwd: access.path.resolve(worktree.path, within), skipped };
    } catch (error) {
        await discardRunnerWorktree(worktree, access, () => guard?.check(worktree)).catch(
            () => undefined,
        );
        signal?.throwIfAborted();

        throw new HttpError(500, `The worktree could not be set up: ${describe(error)}`);
    }
}

/**
 * A path as its computer has it: links resolved, and on Windows the long name of each part with its case on disk, so
 * that `C:\Users\RUNNER~1` and `C:\Users\runneradmin` (or a path git gives with `/`) compare equal. The path itself
 * when it does not exist.
 */
function real(path: string, access: FolderAccess): Promise<string> {
    return access.realpath(path).catch(() => access.path.resolve(path));
}

/** Whether a folder is the worktree's or one inside it, also when reached through a symbolic link. */
export async function inRunnerWorktree(
    worktree: Worktree,
    cwd: string,
    access: FolderAccess = localAccess,
): Promise<boolean> {
    const [base, folder] = await Promise.all([real(worktree.path, access), real(cwd, access)]);
    const relative = access.path.relative(base, folder);

    return (
        relative === "" ||
        (!relative.startsWith(".." + access.path.sep) &&
            relative !== ".." &&
            !access.path.isAbsolute(relative))
    );
}

/**
 * Where each folder of a worktree is in the folder it was made from: the same place in the repository, and the
 * session's folder as it was given. A folder that is only in the worktree maps to the session's folder.
 */
export async function runnerSourceFolders(
    worktree: Worktree,
    access: FolderAccess = localAccess,
): Promise<(cwd: string) => Promise<string>> {
    const root = await repositoryOf(worktree.source, access);
    const original = await access.realpath(worktree.source).catch(() => undefined);

    return async (cwd) => {
        if (root === undefined) {
            return worktree.source;
        }

        const [base, folder] = await Promise.all([real(worktree.path, access), real(cwd, access)]);
        const mapped = access.path.resolve(root, access.path.relative(base, folder));
        const there = await access.info(mapped).then(
            () => true,
            () => false,
        );

        return !there || (await real(mapped, access)) === original ? worktree.source : mapped;
    };
}

/**
 * Remove a worktree's folder; its branch stays, with whatever was committed on it. One with uncommitted changes is
 * kept, unless `force`.
 */
export async function removeRunnerWorktree(
    worktree: Worktree,
    force: boolean,
    access: FolderAccess = localAccess,
    check?: () => void | Promise<void>,
    beforeRemove?: () => Promise<void>,
): Promise<void> {
    await check?.();

    if (
        !(await access.info(worktree.path).then(
            () => true,
            (error: unknown) => {
                const code = (error as NodeJS.ErrnoException).code;

                if (code === "ENOENT" || code === "ENOTDIR") {
                    return false;
                }

                throw error;
            },
        ))
    ) {
        return;
    }

    const root = await repositoryOf(worktree.source, access);

    if (root === undefined) {
        throw new HttpError(409, `${worktree.source} is not in a git repository anymore.`);
    }

    await beforeRemove?.();

    try {
        await removeWithoutRepoFilters(access.git, root, worktree.path, force, check, {
            windows: access.path.sep === "\\",
        });
    } catch (error) {
        // What `check` refused, as it said it.
        if (!(error instanceof GitError)) {
            throw error;
        }

        const message = describe(error);

        // Git runs in English here (see git.ts), so its words can be matched.
        if (!force && error instanceof GitError && /modified or untracked files/.test(message)) {
            throw new HttpError(409, "The worktree has uncommitted changes.");
        }

        throw new HttpError(500, `The worktree could not be removed: ${message}`);
    }
}

/** Undo a worktree that a session never got: its folder and its branch. */
export async function discardRunnerWorktree(
    worktree: Worktree,
    access: FolderAccess = localAccess,
    check?: () => void | Promise<void>,
): Promise<void> {
    await removeRunnerWorktree(worktree, true, access, check);
    const root = await repositoryOf(worktree.source, access);

    if (root !== undefined) {
        await access.git(root, ["branch", "-D", worktree.branch]);
    }
}
