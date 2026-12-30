/**
 * Git as Pi Pocket runs it for itself (Changes, branches, worktrees): without a file system monitor, without optional
 * locks so it never gets in the way of Pi's own git commands, with paths taken literally (a file named `*` is that
 * file, not every file), and in English, so a failure can be told from another by what git says. Programs a
 * repository configures, such as clean and smudge filters, still run, as they do for any git command there, except in
 * the scans that ask for them off (`repoFiltersOff`).
 */
import { type ChildProcess, execFile } from "node:child_process";
import { win32 } from "node:path";

/**
 * For a command that writes a whole checkout: on a busy disk that takes many minutes, and stopping it only loses the
 * work. A git that hangs for good still ends.
 */
export const CHECKOUT_TIMEOUT_MS = 30 * 60_000;

/** What every git command here starts with, before its own arguments. */
export const GIT_ARGS = ["-c", "core.fsmonitor=false"] as const;

/** What every git command here has in its environment, besides the usual. */
export const GIT_ENV = {
    GIT_LITERAL_PATHSPECS: "1",
    GIT_OPTIONAL_LOCKS: "0",
    LC_ALL: "C",
} as const;

/** How long a git command may take, and how much it may print, unless its caller says otherwise. */
export const GIT_TIMEOUT_MS = 60_000;
export const GIT_MAX_BUFFER = 16 * 1024 * 1024;

export type GitOptions = {
    /** Exit codes besides 0 that still mean success. */
    allowExit?: number[];
    timeoutMs?: number;
    /** What the command is for, in the error when it takes too long: "make the worktree". */
    purpose?: string;
    maxBuffer?: number;
    /** Disable hooks and file-protocol handlers for read-only metadata inspection. */
    safeReadOnly?: boolean;
    /** Stops git. The call ends once git has: what it held or wrote is then safe to clean up. */
    signal?: AbortSignal;
    env?: Record<string, string>;
    input?: string | Buffer;
};

/** How git is run: `git` here, or `FolderAccess.git` on the computer a folder is on. */
export type GitRun = (cwd: string, args: string[], options?: GitOptions) => Promise<string>;

/** A git command that failed, with what git said (or why it did not run) as its message. */
export class GitError extends Error {
    /** Git's exit code; undefined when it did not get to exit (a timeout, or no git). */
    readonly exitCode: number | undefined;

    constructor(message: string, exitCode: number | undefined) {
        super(message);
        this.exitCode = exitCode;
    }
}

/** What git was doing, not why it failed: `Updating files:  12% (99/800)`, and the line before it. */
const PROGRESS =
    /^(?:remote: )?[A-Z][\w ]*: +\d+(?:% \(\d+\/\d+\).*|, done\.)?$|^Preparing worktree /;

/** What git printed as errors, without its progress. A terminal would draw the parts between `\r` over each other. */
const withoutProgress = (stderr: string) =>
    stderr
        .split(/[\r\n]+/)
        .filter((line) => !PROGRESS.test(line.trim()))
        .join("\n")
        .trim();

const span = (ms: number) => {
    const [count, unit] = ms < 60_000 ? [ms / 1000, "second"] : [ms / 60_000, "minute"];

    return `${String(Math.round(count * 10) / 10)} ${unit}${count === 1 ? "" : "s"}`;
};

/** The command without its options and paths, such as `git worktree add`. */
const nameOf = ([command = "", action = ""]: string[]) =>
    `git ${command}${/^(?:worktree|stash)$/.test(command) ? ` ${action}` : ""}`;

/** Git that takes no notice of a stop is killed after this long. */
const STOP_GRACE_MS = 3000;

/** Run `then` when a stopped child has ended; also soon after a kill, as one stuck in the system may not end at all. */
function whenEnded(child: ChildProcess, then: () => void): void {
    if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) {
        then();

        return;
    }

    let giveUp: NodeJS.Timeout | undefined;
    const kill = setTimeout(() => {
        child.kill("SIGKILL");
        giveUp = setTimeout(done, STOP_GRACE_MS);
    }, STOP_GRACE_MS);

    function done(): void {
        clearTimeout(kill);
        clearTimeout(giveUp);
        child.off("exit", done);
        then();
    }

    child.once("exit", done);
}

/**
 * End git and all it started, on Windows. The `git` there can be a small program that starts the real one, and a kill
 * ends only the first: the rest would go on writing, and keep the folder locked. `giveUp` runs when git's output is
 * still open a while after that. A git that ended already is not ended by its pid: another program can have that by now.
 */
function endTree(child: ChildProcess, giveUp: () => void): void {
    if (child.pid === undefined) {
        return;
    }

    const wait = () => void setTimeout(giveUp, STOP_GRACE_MS).unref();

    if (child.exitCode !== null || child.signalCode !== null) {
        wait();

        return;
    }

    const taskkill = win32.join(
        process.env.SystemRoot ?? "C:\\Windows",
        "System32",
        "taskkill.exe",
    );

    execFile(
        taskkill,
        ["/PID", String(child.pid), "/T", "/F"],
        { timeout: 10_000, windowsHide: true },
        () => {
            child.kill("SIGKILL");
            wait();
        },
    );
}

/** Read one path-valued result without stripping whitespace that belongs to the path. */
export function gitLine(output: string, windows = process.platform === "win32"): string {
    return output.replace(windows ? /\r?\n$/ : /\n$/, "");
}

const GIT_PATH_ESCAPES: Readonly<Record<string, number>> = {
    a: 7,
    b: 8,
    t: 9,
    n: 10,
    v: 11,
    f: 12,
    r: 13,
    '"': 34,
    "\\": 92,
};

/** In plain porcelain Git may quote a path, with octal escapes for its UTF-8 bytes. */
function unquoteWorktreePath(path: string): string {
    if (!path.startsWith('"')) {
        return path;
    }

    if (!/^"(?:[^"\\]|\\(?:[abtnvfr"\\]|[0-3][0-7]{2}))*"$/.test(path)) {
        throw new Error("Git returned a malformed quoted worktree path.");
    }

    const parts = path.slice(1, -1).match(/\\(?:[0-3][0-7]{2}|.)|[^\\]+/g) ?? [];

    return Buffer.concat(
        parts.map((part) =>
            !part.startsWith("\\")
                ? Buffer.from(part)
                : Buffer.of(
                      part.length === 4
                          ? Number.parseInt(part.slice(1), 8)
                          : GIT_PATH_ESCAPES[part[1]!]!,
                  ),
        ),
    ).toString("utf8");
}

/** Prefer unambiguous NUL framing. Git before 2.36 only has plain porcelain. */
export async function listWorktreeFields(
    cwd: string,
    options: GitOptions,
    prefix: string[] = [],
): Promise<string[]> {
    const args = [...prefix, "worktree", "list", "--porcelain"];

    try {
        return (await git(cwd, [...args, "-z"], options)).split("\0");
    } catch (error) {
        if (
            !(error instanceof GitError) ||
            error.exitCode !== 129 ||
            !/unknown (?:switch|option) [`'"]-?z['"`]/.test(error.message)
        ) {
            throw error;
        }
    }

    const output = await git(cwd, args, options);

    return output
        .split(process.platform === "win32" ? /\r?\n/ : "\n")
        .map((line) =>
            line.startsWith("worktree ")
                ? `worktree ${unquoteWorktreePath(line.slice("worktree ".length))}`
                : line,
        );
}

/** Run git in `cwd` and return what it printed. */
export function git(cwd: string, args: string[], options: GitOptions = {}): Promise<string> {
    const {
        allowExit = [],
        timeoutMs = GIT_TIMEOUT_MS,
        purpose,
        maxBuffer = GIT_MAX_BUFFER,
        safeReadOnly = false,
        signal,
        env,
        input,
    } = options;
    const prefix = safeReadOnly
        ? [...GIT_ARGS, "-c", "core.hooksPath=/dev/null", "-c", "protocol.file.allow=never"]
        : GIT_ARGS;

    return new Promise((resolve, reject) => {
        // Windows: Node would end only the first process, so the limit and the stop are handled here.
        const windows = process.platform === "win32";
        let ended: "stop" | "limit" | undefined;
        const stopped = () => new GitError("Git was stopped.", undefined);
        const tookTooLong = () =>
            new GitError(
                `Git took longer than ${span(timeoutMs)} ${purpose === undefined ? `for ${nameOf(args)}` : `to ${purpose}`}.`,
                undefined,
            );

        if (windows && signal?.aborted === true) {
            reject(stopped());

            return;
        }

        const child = execFile(
            "git",
            // Git changes to the folder itself: starting a process in one that does not answer holds the whole server.
            ["-C", cwd, ...prefix, ...args],
            {
                timeout: windows ? 0 : timeoutMs,
                maxBuffer,
                ...(signal === undefined || windows ? {} : { signal }),
                env: { ...process.env, ...GIT_ENV, ...env },
            },
            (error, stdout, stderr) => {
                const code = typeof error?.code === "number" ? error.code : undefined;

                clearTimeout(limit);
                clearTimeout(held);
                signal?.removeEventListener("abort", onStop);

                if (error !== null && ended !== undefined) {
                    // The output is closed, so nothing that writes to it is left. The exit code is the kill's.
                    reject(ended === "stop" ? stopped() : tookTooLong());
                } else if (error === null || (code !== undefined && allowExit.includes(code))) {
                    resolve(stdout);
                } else if (signal?.aborted === true) {
                    // Node calls back at the abort, while git still runs.
                    whenEnded(child, () => {
                        reject(stopped());
                    });
                } else {
                    // Killed with no code of its own: at the limit (too much output has a code).
                    const late = error.killed === true && error.code == null;

                    reject(
                        late
                            ? tookTooLong()
                            : new GitError(
                                  withoutProgress(stderr) ||
                                      // Node's own message repeats what git printed after its first line.
                                      error.message.split("\n", 1)[0]!,
                                  code,
                              ),
                    );
                }
            },
        );

        const end = (why: "stop" | "limit") => {
            if (ended === undefined) {
                ended = why;
                endTree(child, () => reject(why === "stop" ? stopped() : tookTooLong()));
            }
        };

        // Elsewhere Node kills it at the limit, but calls back only when it has ended, which one that the system holds
        // in a read does not.
        const held =
            !windows && timeoutMs > 0
                ? setTimeout(() => whenEnded(child, () => reject(tookTooLong())), timeoutMs)
                : undefined;
        const onStop = () => end("stop");
        // As in Node, 0 is no limit.
        const limit =
            windows && timeoutMs > 0 ? setTimeout(() => end("limit"), timeoutMs) : undefined;

        if (windows) {
            signal?.addEventListener("abort", onStop, { once: true });
        }

        if (input !== undefined) {
            child.stdin?.on("error", () => {});
            child.stdin?.end(input);
        }
    });
}

/** The most repositories (the one asked about, its submodules, and repositories added inside it) read for filters. */
const MAX_FILTER_REPOS = 64;

type RepoFilterOptions = Pick<GitOptions, "timeoutMs" | "signal" | "safeReadOnly"> & {
    /** The Git host, not the host that asked it to inspect a repository. */
    windows?: boolean;
};

/** The filter settings of a repository's config files, each with where it is set. */
const FILTER_KEYS = ["config", "-z", "--show-scope", "--name-only", "--get-regexp", "^filter\\."];

/** Read filter driver names that a repository's own config sets (`local`, `worktree`) from `FILTER_KEYS` output. */
function addRepoFilters(listed: string, names: Set<string>): void {
    const fields = listed.split("\0");

    for (let i = 0; i + 1 < fields.length; i += 2) {
        const name = /^filter\.(.+)\.[^.]+$/s.exec(fields[i + 1]!)?.[1];

        if ((fields[i] === "local" || fields[i] === "worktree") && name !== undefined) {
            names.add(name);
        }
    }
}

/** Whether git ran and said no, rather than not running (a timeout, no git, a computer that is away). */
const saidNo = (error: unknown): boolean =>
    error instanceof GitError && error.exitCode !== undefined;

async function collectRepoFilters(
    run: GitRun,
    cwd: string,
    base: GitOptions,
    names: Set<string>,
    seen: { repos: number },
    windows: boolean | undefined,
): Promise<void> {
    if (++seen.repos > MAX_FILTER_REPOS) {
        throw new GitError(
            `More than ${MAX_FILTER_REPOS} repositories are inside this one: their filters were not checked.`,
            undefined,
        );
    }

    // Git reads into a submodule, or a repository added inside, only through a gitlink in the index. Most repositories
    // have none: then the scan is these two commands, run at once. The whole index is listed from `cwd` (`:(top)`,
    // which needs pathspec magic on), with paths from the top of the repository.
    const [own, index] = await Promise.all([
        run(cwd, FILTER_KEYS, { ...base, allowExit: [1] }),
        run(cwd, ["ls-files", "-z", "-s", "--full-name", "--", ":(top)"], {
            ...base,
            maxBuffer: 256 * 1024 * 1024,
            env: { ...base.env, GIT_LITERAL_PATHSPECS: "0" },
        }),
    ]);

    addRepoFilters(own, names);

    const linked = index
        .split("\0")
        .filter((entry) => entry.startsWith("160000 "))
        .map((entry) => entry.slice(entry.indexOf("\t") + 1));

    if (linked.length === 0) {
        return;
    }

    const top = gitLine(await run(cwd, ["rev-parse", "--show-toplevel"], base), windows);
    const gitlinks = linked.map((path) => `${top}/${path}`);

    // Each submodule's own config, at every depth, in one command.
    const nested = await run(
        cwd,
        [
            "submodule",
            "foreach",
            "--recursive",
            "--quiet",
            `git ${FILTER_KEYS.map((arg) => `'${arg}'`).join(" ")} || :`,
        ],
        base,
    ).catch((error: unknown) => {
        if (saidNo(error)) {
            return undefined;
        }

        throw error;
    });

    if (nested !== undefined) {
        addRepoFilters(nested, names);

        return;
    }

    // `foreach` stops at a repository added inside without a `.gitmodules` entry, which git still reads: read each
    // gitlink that is a repository.
    for (const inner of gitlinks) {
        // Not populated: no repository there, and git must not take the one around it for it.
        const populated = await run(top, ["-C", inner, "rev-parse", "--show-toplevel"], {
            ...base,
            env: { GIT_CEILING_DIRECTORIES: inner.slice(0, inner.lastIndexOf("/")) },
        }).then(
            () => true,
            (error: unknown) => {
                if (saidNo(error)) {
                    return false;
                }

                throw error;
            },
        );

        if (populated) {
            await collectRepoFilters(run, inner, base, names, seen, windows);
        }
    }
}

/**
 * Arguments that switch off every filter driver (clean, smudge, process) the repository `cwd` is in names in its own
 * config, and so do its submodules and the repositories added inside it, for a git command that reads files there:
 * a repository's config is the repository's, and a scan must not run programs it names as Pocket. Filters a person set
 * in their own (global or system) config, such as Git LFS, still run. Run the command with `REPO_FILTERS_OFF_ENV` in
 * its environment. Throws a `GitError` when that cannot be made sure (too many repositories), so a scan fails closed.
 *
 * A command that writes files out or stores them (a checkout, `stash`) must not do it without the filter either: the
 * file would come out, or be stored, as the filter did not make it. `refuse` marks each such filter required, so git
 * stops at the first file it covers, without running anything (`filterRefused` reads which).
 */
export async function repoFiltersOff(
    run: GitRun,
    cwd: string,
    options: RepoFilterOptions = {},
    { refuse = false }: { refuse?: boolean } = {},
): Promise<string[]> {
    return switchFiltersOff(await repoFilterNames(run, cwd, options), refuse);
}

/** `repoFiltersOff`'s arguments, for filter names that are read already (`repoFilterNames`). */
export function switchFiltersOff(names: ReadonlySet<string>, refuse = false): string[] {
    return [...names].flatMap((name) =>
        ["clean", "smudge", "process", "required"].flatMap((setting) => {
            const value = setting !== "required" ? "" : refuse ? "true" : "false";
            const variable =
                value === ""
                    ? "POCKET_GIT_OFF"
                    : value === "true"
                      ? "POCKET_GIT_YES"
                      : "POCKET_GIT_NO";

            // `-c` splits its setting at the first `=`, so a driver whose name has one is named from the environment,
            // where git splits at the last (`--config-env`, git 2.31).
            return name.includes("=")
                ? [`--config-env=filter.${name}.${setting}=${variable}`]
                : ["-c", `filter.${name}.${setting}=${value}`];
        }),
    );
}

/**
 * The filter that made git stop when `repoFiltersOff` refused it (`refuse`), or undefined for any other failure. Git
 * says "<file>: smudge filter <name> failed" when it writes a file out and "<file>: clean filter '<name>' failed" when it
 * reads one.
 */
export function filterRefused(error: unknown): string | undefined {
    if (!(error instanceof GitError)) {
        return undefined;
    }

    return /: (?:smudge filter (\S+)|clean filter '([^']+)') failed/
        .exec(error.message)
        ?.slice(1)
        .find(Boolean);
}

/** What a person is told when Pocket refused to write files that a repository's own filter covers. */
export const filterRefusedText = (filter: string, what: string): string =>
    `A file here goes through the repository's "${filter}" filter, which Pocket does not run: ${what} with git.`;

/**
 * The filter drivers that the repository `cwd` is in, its submodules, and the repositories added inside it name in their
 * own config (`repoFiltersOff`). Throws a `GitError` when there are too many repositories to read.
 */
export async function repoFilterNames(
    run: GitRun,
    cwd: string,
    { windows, ...options }: RepoFilterOptions = {},
): Promise<Set<string>> {
    const names = new Set<string>();

    await collectRepoFilters(run, cwd, options, names, { repos: 0 }, windows);

    return names;
}

/**
 * Arguments that switch off the merge drivers the repository `cwd` is in names in its own config (local and worktree
 * scope), for a merge Pocket only looks at (`git merge-tree`): a file such a driver covers is merged as a conflict, and
 * no program the repository names runs. Run with `REPO_FILTERS_OFF_ENV` in the environment. The driver is one that says
 * "conflict" (`exit 1`, by the shell itself), not an empty one: git 2.39 stops the whole merge at that.
 */
export async function repoMergeDriversOff(
    run: GitRun,
    cwd: string,
    options: Pick<GitOptions, "timeoutMs" | "signal" | "safeReadOnly"> = {},
): Promise<string[]> {
    const listed = await run(
        cwd,
        ["config", "-z", "--show-scope", "--name-only", "--get-regexp", "^merge\\."],
        { ...options, allowExit: [1] },
    );
    const fields = listed.split("\0");
    const names = new Set<string>();

    for (let i = 0; i + 1 < fields.length; i += 2) {
        const name = /^merge\.(.+)\.driver$/s.exec(fields[i + 1]!)?.[1];

        if ((fields[i] === "local" || fields[i] === "worktree") && name !== undefined) {
            names.add(name);
        }
    }

    return [...names].flatMap((name) =>
        name.includes("=")
            ? [`--config-env=merge.${name}.driver=POCKET_GIT_CONFLICT`]
            : ["-c", `merge.${name}.driver=${REPO_FILTERS_OFF_ENV.POCKET_GIT_CONFLICT}`],
    );
}

/** What the arguments of `repoFiltersOff` and `repoMergeDriversOff` read from the environment. */
export const REPO_FILTERS_OFF_ENV = {
    POCKET_GIT_OFF: "",
    POCKET_GIT_NO: "false",
    POCKET_GIT_YES: "true",
    POCKET_GIT_CONFLICT: "exit 1",
} as const;

/**
 * `git worktree remove` of `worktree`, run in the repository `root`. Without `force`, git reads the worktree's files to
 * see that nothing changed, which would run the filters its repository names: they stay off (`repoFiltersOff`), and
 * when they cannot be read the removal does not start, so the checkout stays. A forced removal reads no file.
 * `check` runs last, after the filters are read and right before git starts, so what it refuses (a cleanup turned off,
 * a session that came back) is seen with nothing awaited between it and the removal.
 */
export async function removeWithoutRepoFilters(
    run: GitRun,
    root: string,
    worktree: string,
    force: boolean,
    check?: () => void | Promise<void>,
    { windows, ...options }: Pick<GitOptions, "timeoutMs" | "purpose"> & { windows?: boolean } = {},
): Promise<void> {
    const off = force ? [] : await repoFiltersOff(run, worktree, { windows });

    await check?.();
    await run(root, [...off, "worktree", "remove", ...(force ? ["--force"] : []), worktree], {
        ...options,
        env: { ...REPO_FILTERS_OFF_ENV },
    });
}

/**
 * One git command that writes files out or stores them (`worktree add`, `stash`, `switch`), run in `cwd` with the
 * filters that the repository `repo` names in its own config refused (`repoFiltersOff` with `refuse`): git stops at
 * the first file one covers and runs no program it names. Such a stop throws a `GitError` that says which filter, and
 * `what` to do with git instead (`filterRefusedText`).
 */
export async function gitRefusingRepoFilters(
    run: GitRun,
    cwd: string,
    args: string[],
    what: string,
    {
        repo = cwd,
        beforeRun,
        windows,
        ...options
    }: GitOptions & { repo?: string; beforeRun?: () => void; windows?: boolean } = {},
): Promise<string> {
    const { timeoutMs, signal, safeReadOnly } = options;
    const off = await repoFiltersOff(
        run,
        repo,
        { timeoutMs, signal, safeReadOnly, windows },
        { refuse: true },
    );

    // What the caller checks again once the settings are read, with nothing awaited before git starts.
    beforeRun?.();

    try {
        return await run(cwd, [...off, ...args], {
            ...options,
            env: { ...REPO_FILTERS_OFF_ENV, ...options.env },
        });
    } catch (error) {
        const filter = off.length === 0 ? undefined : filterRefused(error);

        if (filter === undefined) {
            throw error;
        }

        throw new FilterRefusedError(filter, what, (error as GitError).exitCode);
    }
}

/** Git stopped because a file goes through a filter the repository names, which Pocket does not run. */
export class FilterRefusedError extends GitError {
    readonly filter: string;

    constructor(filter: string, what: string, exitCode: number | undefined) {
        super(filterRefusedText(filter, what), exitCode);
        this.filter = filter;
    }
}

/** One git command that reads files in `cwd`, with the repository's own filters off (`repoFiltersOff`). */
export async function gitWithoutRepoFilters(
    run: GitRun,
    cwd: string,
    args: string[],
    { windows, ...options }: GitOptions & { windows?: boolean } = {},
): Promise<string> {
    const { timeoutMs, signal, safeReadOnly } = options;
    const off = await repoFiltersOff(run, cwd, { timeoutMs, signal, safeReadOnly, windows });

    return run(cwd, [...off, ...args], {
        ...options,
        env: { ...REPO_FILTERS_OFF_ENV, ...options.env },
    });
}
