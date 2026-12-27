/**
 * A session's git branch: the one its folder has checked out, read from the repository's HEAD file so a view can show
 * it on every update, and the branches it could switch to, for the branch sheet. Switching is `git switch`: changes
 * not yet committed go along to the other branch, and git refuses when the switch would overwrite them.
 */
import { randomUUID } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseStatus } from "./changes.ts";
import { type FolderAccess, localAccess } from "./folder-access.ts";
import {
    FilterRefusedError,
    GitError,
    gitWithoutRepoFilters,
    REPO_FILTERS_OFF_ENV,
    repoFilterNames,
    switchFiltersOff,
} from "./git.ts";

/** What a folder has checked out: a branch (one with no commits yet included), or a commit with no branch. */
export type Head = { branch: string } | { detached: string };

export type LocalBranch = {
    name: string;
    current: boolean;
    /** When its last commit was made, in milliseconds; absent for a branch with no commits yet. */
    at?: number;
    subject?: string;
    /** The remote branch it follows: how far ahead and behind it is, or `gone` when the remote branch was deleted. */
    upstream?: { name: string; ahead: number; behind: number; gone: boolean };
    /** The folder of another worktree that has it checked out: git switches to it only there. */
    worktree?: string;
};

export type RemoteBranch = { name: string; at: number; subject: string };

export type Branches = {
    head: Head | undefined;
    /** Newest first, at most `MAX_BRANCHES`. */
    local: LocalBranch[];
    /** Remote branches with no local branch of their name: switching to one makes a local branch that follows it. */
    remote: RemoteBranch[];
    /** Branches left out of the lists, past the most each shows. */
    more: number;
    /** Files with changes not yet committed, which go along to the branch switched to. */
    changed: number;
};

/** What `branchesIn` reads of each ref. */
const FIELDS = [
    "%(refname)",
    "%(committerdate:unix)",
    "%(subject)",
    "%(upstream:short)",
    "%(upstream:track,nobracket)",
    "%(worktreepath)",
];

/** The most branches each list has, newest first: the picker searches what it has. */
const MAX_BRANCHES = 1000;
const GIT_TIMEOUT_MS = 15_000;
const gitIn = (access: FolderAccess) => (cwd: string, args: string[]) =>
    access.git(cwd, args, { timeoutMs: GIT_TIMEOUT_MS });

/**
 * Where a folder's repository keeps its files: `.git` in it or a folder above, or where a worktree's `.git` file says.
 * Never throws: views ask on every update, and a folder that cannot be read (no permission, a link in a loop, a lost
 * mount) is in no repository as far as they can tell.
 */
export function gitDirOf(cwd: string): string | undefined {
    for (let folder = cwd; ; folder = dirname(folder)) {
        const dotGit = join(folder, ".git");

        try {
            const found = statSync(dotGit, { throwIfNoEntry: false });

            if (found?.isDirectory()) {
                return dotGit;
            }

            if (found?.isFile()) {
                const pointer = /^gitdir: (.+)$/m.exec(readFileSync(dotGit, "utf8"));

                return pointer ? resolve(folder, pointer[1]!.trim()) : undefined;
            }
        } catch {
            return undefined;
        }

        if (dirname(folder) === folder) {
            return undefined;
        }
    }
}

/** What a repository has checked out, from its HEAD file, without running git. */
export function headOf(gitDir: string): Head | undefined {
    let head: string;

    try {
        head = readFileSync(join(gitDir, "HEAD"), "utf8").trim();
    } catch {
        return undefined;
    }

    const ref = /^ref: refs\/heads\/(.+)$/.exec(head);

    if (ref) {
        return { branch: ref[1]! };
    }

    return /^[0-9a-f]{40,64}$/.test(head) ? { detached: head.slice(0, 7) } : undefined;
}

/**
 * What a folder has checked out, asked of git: for a folder on another computer, whose HEAD file is not here to read.
 * One command, and a second only for a commit with no branch. Undefined in no repository; throws when the computer
 * cannot be reached.
 */
export async function headIn(
    cwd: string,
    access: FolderAccess,
    timeoutMs = GIT_TIMEOUT_MS,
): Promise<Head | undefined> {
    let branch: string;

    try {
        // The branch, also one with no commits yet; nothing (exit 1) when no branch is checked out.
        branch = (
            await access.git(cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"], {
                allowExit: [1],
                timeoutMs,
            })
        ).trim();
    } catch (error) {
        if (error instanceof GitError) {
            return undefined;
        }

        throw error;
    }

    if (branch !== "") {
        return { branch };
    }

    // Only a detached HEAD needs its commit. The symbolic ref also handles a branch with no commits.
    const commit = await access
        .git(cwd, ["rev-parse", "--verify", "--quiet", "HEAD"], { timeoutMs })
        .then(
            (id) => id.trim(),
            (error: unknown) => {
                if (error instanceof GitError) {
                    return "";
                }

                throw error;
            },
        );

    return /^[0-9a-f]{40,64}$/.test(commit) ? { detached: commit.slice(0, 7) } : undefined;
}

/** `%(upstream:track,nobracket)`: "ahead 2, behind 1", "gone", or nothing when it is even. */
function readTrack(track: string): { ahead: number; behind: number; gone: boolean } {
    return {
        ahead: Number(/ahead (\d+)/.exec(track)?.[1] ?? 0),
        behind: Number(/behind (\d+)/.exec(track)?.[1] ?? 0),
        gone: track === "gone",
    };
}

/** The branches of the repository `cwd` is in, for the branch sheet, on the machine `access` reaches. */
export async function branchesIn(
    cwd: string,
    access: FolderAccess = localAccess,
): Promise<Branches> {
    const git = gitIn(access);
    // Here the HEAD file is read; elsewhere git says, along with the rest.
    const here = access.id === localAccess.id;
    const gitDir = here ? gitDirOf(cwd) : undefined;
    const [head, refs, status] = await Promise.all([
        here ? (gitDir === undefined ? undefined : headOf(gitDir)) : headIn(cwd, access),
        git(cwd, [
            "for-each-ref",
            "--sort=-committerdate",
            // Every field ends in NUL, so a newline in one (a worktree's folder can have one) is just text.
            `--format=${FIELDS.join("%00")}%00`,
            "refs/heads",
            "refs/remotes",
        ]),
        // The repository's own filters stay off: the branch sheet reads files as Pocket.
        gitWithoutRepoFilters(access.git, cwd, ["status", "--porcelain=v1", "-z"], {
            timeoutMs: GIT_TIMEOUT_MS,
        }),
    ]);
    const checkedOut = head !== undefined && "branch" in head ? head.branch : undefined;
    const fields = FIELDS;
    const local: LocalBranch[] = [];
    const remote: RemoteBranch[] = [];

    const values = refs.split("\0");

    for (let index = 0; index + fields.length <= values.length; index += fields.length) {
        const [first = "", at = "", subject = "", upstream = "", track = "", worktree = ""] =
            values.slice(index, index + fields.length);
        // Git ends each ref's line with a newline, which starts the next one's first field.
        const ref = first.replace(/^\n/, "");

        if (ref.startsWith("refs/heads/")) {
            const name = ref.slice("refs/heads/".length);
            const current = name === checkedOut;

            local.push({
                name,
                current,
                at: Number(at) * 1000,
                subject,
                ...(upstream === "" ? {} : { upstream: { name: upstream, ...readTrack(track) } }),
                // Checked out in another worktree, as this folder's own branch is in this one.
                ...(worktree === "" || current ? {} : { worktree }),
            });
        } else if (ref.startsWith("refs/remotes/") && !ref.endsWith("/HEAD")) {
            remote.push({
                name: ref.slice("refs/remotes/".length),
                at: Number(at) * 1000,
                subject,
            });
        }
    }

    // A branch with no commits yet has no ref to list.
    if (checkedOut !== undefined && !local.some((branch) => branch.current)) {
        local.unshift({ name: checkedOut, current: true });
    }

    // A remote branch that a local one follows, or shares its name with, is that branch.
    const known = new Set(local.flatMap((branch) => [branch.name, branch.upstream?.name]));
    const others = remote.filter(
        (branch) => !known.has(branch.name) && !known.has(localName(branch.name)),
    );

    return {
        head,
        local: local.slice(0, MAX_BRANCHES),
        remote: others.slice(0, MAX_BRANCHES),
        more: Math.max(0, local.length - MAX_BRANCHES) + Math.max(0, others.length - MAX_BRANCHES),
        changed: parseStatus(status).length,
    };
}

/** The local name for a remote branch: `origin/fix/login` is `fix/login`. */
export const localName = (remote: string) => remote.slice(remote.indexOf("/") + 1);

/** Whether a git command succeeds: false when git says no, and an error when the computer cannot be reached. */
const succeeds = (cwd: string, args: string[], access: FolderAccess): Promise<boolean> =>
    gitIn(access)(cwd, args).then(
        () => true,
        (error: unknown) => {
            if (error instanceof GitError) {
                return false;
            }

            throw error;
        },
    );

/** Whether git takes a name for a branch: no spaces, no `..`, not starting with `-`, and the rest of git's rules. */
export async function validBranchName(
    cwd: string,
    name: string,
    access: FolderAccess = localAccess,
): Promise<boolean> {
    if (name === "" || name.startsWith("-")) {
        return false;
    }

    return succeeds(cwd, ["check-ref-format", "--branch", name], access);
}

/** Whether `name` (such as `origin/fix`) is one of the repository's remote branches. */
export async function isRemoteBranch(
    cwd: string,
    name: string,
    access: FolderAccess = localAccess,
): Promise<boolean> {
    if (name === "" || name.startsWith("-")) {
        return false;
    }

    return succeeds(
        cwd,
        ["rev-parse", "--verify", "--quiet", `refs/remotes/${name}^{commit}`],
        access,
    );
}

/**
 * Switch the folder `cwd` to a branch: one there already, a new one made from what is checked out (`create`), or a
 * new one following a remote branch (`track`, such as `origin/fix`, which `isRemoteBranch` has checked). Git's own
 * words say why it could not.
 */
export async function switchBranch(
    cwd: string,
    target: { name: string; create?: boolean; track?: string },
    access: FolderAccess = localAccess,
    check?: () => void,
): Promise<void> {
    const args =
        target.track !== undefined
            ? // As a whole ref the remote branch cannot be taken for an option.
              ["switch", "--create", target.name, "--track", `refs/remotes/${target.track}`]
            : target.create === true
              ? ["switch", "--create", target.name]
              : ["switch", "--no-guess", target.name];

    try {
        // Switching writes out only the files that differ between the two branches: `refuseFilteredSwitch` refuses it
        // when one goes through a filter the repository names. Git still reads the files that stay (to see they did
        // not change), with those filters off, so no program the repository names runs.
        const readNames = () => repoFilterNames(access.git, cwd, { timeoutMs: GIT_TIMEOUT_MS });
        const checked = await readNames();

        await refuseFilteredSwitch(cwd, target, access, checked);

        // The settings are read again last: a filter added since then was not checked against the files.
        const names = await readNames();

        if ([...names].some((name) => !checked.has(name))) {
            throw new GitError(
                "The repository's filter settings changed during the check. Try again.",
                undefined,
            );
        }

        // Then `check` (who may still switch it), with nothing awaited before git.
        check?.();
        await access.git(cwd, [...switchFiltersOff(names), ...args], {
            timeoutMs: GIT_TIMEOUT_MS,
            env: { ...REPO_FILTERS_OFF_ENV },
        });
    } catch (error) {
        if (!(error instanceof GitError) || error instanceof FilterRefusedError) {
            throw error;
        }

        throw new GitError(
            error instanceof Error ? cleanMessage(error.message) : String(error),
            error instanceof GitError ? error.exitCode : undefined,
        );
    }
}

/**
 * Refuse a switch that would write out a file that one of `names`, the filters the repository names, covers (in the
 * files checked out now or in the branch's): Pocket does not run such a program, and git would stop at that file after
 * it wrote others.
 */
async function refuseFilteredSwitch(
    cwd: string,
    target: { name: string; create?: boolean; track?: string },
    access: FolderAccess,
    names: ReadonlySet<string>,
): Promise<void> {
    // A new branch from what is checked out writes nothing.
    if (names.size === 0 || (target.create === true && target.track === undefined)) {
        return;
    }

    const to =
        target.track !== undefined ? `refs/remotes/${target.track}` : `refs/heads/${target.name}`;
    const run = gitIn(access);
    // `diff --name-only` names paths from the top of the repository, and `check-attr` reads paths from its own folder:
    // both run at the top, so a session in a subfolder checks the same files. `--no-relative`: a `diff.relative`
    // setting changes none of them. `--diff-filter=d`: a file the branch does not have is only deleted, so nothing goes
    // through its filter. A renamed file still counts, by its new name (`--no-renames`).
    const top = (await run(cwd, ["rev-parse", "--show-toplevel"])).trim();
    // Before the first commit there is no `HEAD` to compare with: the switch writes every file of the branch.
    const hasHead = await run(top, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]).then(
        () => true,
        (error: unknown) => {
            if (error instanceof GitError && error.exitCode === 1) {
                return false;
            }

            throw error;
        },
    );
    const changed = (
        await run(
            top,
            hasHead
                ? [
                      "diff",
                      "--name-only",
                      "--diff-filter=d",
                      "--no-relative",
                      "-z",
                      "--no-renames",
                      "HEAD",
                      to,
                      "--",
                  ]
                : ["ls-tree", "-r", "-z", "--name-only", "--full-tree", to],
        )
    )
        .split("\0")
        .filter((path) => path !== "");

    if (changed.length === 0) {
        return;
    }

    // Each path with its filter, by every place git can take its attributes from while it switches: the index now (a
    // staged `.gitattributes` goes along), the branch's files, and the folder's own (one that is not committed counts
    // where the branch has none). `.git/info/attributes` counts in each. All of it is asked before git starts: told to
    // refuse the filter in the switch itself, git stops with some files written and the filtered one gone.
    // The branch's side is read into an index of Pocket's own, apart from the repository's: `check-attr --source` would
    // do it in one, but git has it only since 2.40 (Debian 12, under the Docker image, has 2.39). The paths go as
    // arguments, a batch at a time: a computer's folder access passes no input.
    const gitDir = (await run(top, ["rev-parse", "--absolute-git-dir"])).trim();
    const index = access.path.join(gitDir, `pocket-attributes-${randomUUID()}.index`);
    const inBranch = { GIT_INDEX_FILE: index };
    const inGit = (args: string[], env: Record<string, string>) =>
        access.git(top, args, { timeoutMs: GIT_TIMEOUT_MS, env });

    try {
        await inGit(["read-tree", to], inBranch);

        for (const { env, from } of [
            { env: {}, from: ["--cached"] },
            { env: inBranch, from: ["--cached"] },
            { env: inBranch, from: [] },
        ]) {
            for (let start = 0; start < changed.length; start += ATTR_BATCH) {
                const paths = changed.slice(start, start + ATTR_BATCH);
                const attributes = (
                    await inGit(["check-attr", ...from, "-z", "filter", "--", ...paths], env)
                ).split("\0");

                for (let i = 0; i + 2 < attributes.length; i += 3) {
                    const filter = attributes[i + 2]!;

                    if (names.has(filter)) {
                        throw new FilterRefusedError(filter, "switch the branch", undefined);
                    }
                }
            }
        }
    } finally {
        await access.remove(index).catch(() => undefined);
    }
}

/** How many paths one `git check-attr` names (`refuseFilteredSwitch`). */
const ATTR_BATCH = 200;

/** Git's message without its hints and its closing "Aborting": what went wrong, and the files it names. */
function cleanMessage(message: string): string {
    return message
        .split("\n")
        .filter((line) => !/^(hint:|Aborting$)/.test(line.trim()))
        .map((line) => line.replace(/^(error|fatal): /, ""))
        .join("\n")
        .trim();
}
