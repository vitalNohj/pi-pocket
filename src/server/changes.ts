/**
 * What changed in a session's folder, to review on a phone: the files Pi wrote or edited in the session (read from
 * its tool calls, so nothing new is stored), and, when the folder is in a git repository, every uncommitted change
 * there, with each file's diff on request.
 */
import { constants, realpathSync } from "node:fs";
import { access as accessFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { describe, HttpError } from "./errors.ts";
import { type FolderAccess, limitParallel, localAccess, Unreachable } from "./folder-access.ts";
import {
    GitError,
    type GitOptions,
    gitWithoutRepoFilters,
    REPO_FILTERS_OFF_ENV,
    repoFilterNames,
    repoFiltersOff,
    switchFiltersOff,
} from "./git.ts";
import type { ClientEntry } from "./projection.ts";

/** How a file changed, as git sees it: `new` is a file git does not track yet. */
export type ChangeKind = "modified" | "added" | "deleted" | "renamed" | "new";

export type ChangedFile = {
    /** Relative to the repository's top folder. */
    path: string;
    kind: ChangeKind;
    /** Lines added and removed; absent for binary files or when a count could not be read. */
    added?: number;
    removed?: number;
    /** Pi wrote or edited it in this session. */
    byPi: boolean;
    /**
     * Changes whenever the file does (its size and modification time), so a browser knows its diff is new even when
     * the counts stay the same; absent for a file that is gone.
     */
    version?: string;
};

export type Changes = {
    /**
     * The repository the folder is in, absent when it is in none: its top folder, its branch, and `head`, the last
     * commit's id, which the diffs are against. Both are absent before the first commit.
     */
    repo?: { root: string; branch?: string; head?: string };
    files: ChangedFile[];
    /** Changed files left out of `files`, past the most it lists. */
    more: number;
    /** Files Pi wrote or edited that git shows no change for (committed since, or no repository), with Pi's last call. */
    piOnly: { path: string; entryId: number }[];
};

export type ChangesBase = { root: string; head: string; branch: string };

export type ChangesDelta = {
    paths: { path: string; entryId: number; file?: ChangedFile }[];
    /** A result can both name edits and leave other effects unknown. */
    reconcile: boolean;
};

const MAX_FILES = 500;

export const MAX_CHANGE_RESULTS = 16;
const MAX_DIFF = 300_000;
/** Untracked files are counted again on every look, so a larger one keeps its count unknown. */
const MAX_COUNTED_BYTES = 2_000_000;
/** How many untracked files are counted at once on another computer, and how many files are looked at at once. */
const COUNTS_AT_ONCE = 8;
/** Upper bound on binary-split fallback batches if files vanish or become unreadable mid-look. */
const MAX_FALLBACK_BATCHES = 32;
const GIT_TIMEOUT_MS = 15_000;

/** The git commands of Changes that read files, where git runs a filter a repository names. */
const READS_FILES = new Set(["status", "diff", "add"]);

/** The command of a git argument list: its first word after the `-c` settings. */
function commandOf(args: readonly string[]): string | undefined {
    let i = 0;

    while (args[i] === "-c") {
        i += 2;
    }

    return args[i];
}

/**
 * Git for Changes, in the folder's machine: quick, with room for a long diff. A command that reads files runs without
 * the filter programs the repository's own config names (`gitWithoutRepoFilters`): Changes reads a session's files as
 * Pocket. The config is read again right before each such command, not once for a look: a filter can be added to it
 * between two commands of one look.
 */
const gitIn =
    (access: FolderAccess) =>
    (cwd: string, args: string[], options: GitOptions = {}): Promise<string> => {
        const run = { timeoutMs: GIT_TIMEOUT_MS, maxBuffer: MAX_DIFF * 4, ...options };

        return READS_FILES.has(commandOf(args) ?? "")
            ? gitWithoutRepoFilters(access.git, cwd, args, {
                  ...run,
                  windows: access.path.sep === "\\",
              })
            : access.git(cwd, args, run);
    };

/**
 * Diffs as the viewer reads them, whatever a person's git config says: no external diff program or text conversion, no
 * colors, and git's usual `a/` and `b/` before the paths (`diff.mnemonicPrefix` and `diff.noprefix` change them).
 * Patch requests also ask for three context lines (`web/diff.js`); counts must not request patch output.
 */
const DIFF_FLAGS = [
    "--no-ext-diff",
    "--no-textconv",
    "--no-color",
    "--src-prefix=a/",
    "--dst-prefix=b/",
];

const EDITORS = new Set(["write", "edit"]);
/** The codemode tool's name (`extensions/codemode.ts`): its results list the calls a script made. */
const CODEMODE = "codemode";

type ScriptCall = { name?: unknown; status?: unknown; path?: unknown };

function scriptCalls(details: unknown): readonly (ScriptCall | undefined)[] | undefined {
    const calls = (details as { calls?: unknown } | undefined)?.calls;

    return Array.isArray(calls)
        ? calls.map((call: unknown) =>
              typeof call === "object" && call !== null ? (call as ScriptCall) : undefined,
          )
        : undefined;
}

function editorPath(name: unknown, path: unknown): string | undefined {
    return typeof name === "string" && EDITORS.has(name) && typeof path === "string" && path !== ""
        ? path
        : undefined;
}

type SavedChange = { paths: string[]; reconcile: boolean };

/** Use the saved call and result, not the tool's reply text or tool-relative patch. */
export function savedChange(caller: ClientEntry, result: ClientEntry): SavedChange | undefined {
    if (caller.kind !== "assistant" || result.kind !== "toolResult" || caller.id >= result.id) {
        return undefined;
    }

    const call = caller.blocks.find(
        (block) =>
            block.type === "toolCall" && block.id === result.callId && block.name === result.name,
    );

    if (call?.type !== "toolCall") {
        return undefined;
    }

    if (result.name === CODEMODE) {
        const calls = scriptCalls(result.details);
        const paths = (calls ?? []).flatMap((each) => {
            const path = each?.status === "ok" ? editorPath(each.name, each.path) : undefined;

            return path === undefined ? [] : [path];
        });

        return {
            paths,
            reconcile: result.isError || calls === undefined || paths.length !== calls.length,
        };
    }

    const path = result.isError ? undefined : editorPath(call.name, call.args.path);

    return path === undefined
        ? { paths: [], reconcile: true }
        : { paths: [path], reconcile: false };
}

/** Resolve a possibly missing path through its nearest existing ancestor. */
function realpathWithMissingTail(path: string): string {
    const missing: string[] = [];
    let ancestor = path;

    while (true) {
        try {
            return resolve(realpathSync(ancestor), ...missing);
        } catch (error) {
            const code = (error as NodeJS.ErrnoException).code;

            if (code !== "ENOENT" && code !== "ENOTDIR") {
                return path;
            }

            const parent = dirname(ancestor);

            if (parent === ancestor) {
                return path;
            }

            missing.unshift(basename(ancestor));
            ancestor = parent;
        }
    }
}

/** Where a recorded path is, as it is written: the lexical path, unchanged. */
const asWritten = (path: string) => path;

/**
 * The files Pi wrote or edited, by absolute path, with the newest of its replies that did: its own calls that did not
 * fail, and the ones its codemode scripts made, which their results list. Each recorded path is resolved lexically in
 * `cwd` with the folder's path rules (`paths`), then put through `place`: for a repository, where it really is.
 */
function piEdits(
    entries: readonly ClientEntry[],
    cwd: string,
    place: (absolute: string) => string = asWritten,
    paths: FolderAccess["path"] = localAccess.path,
): Map<string, number> {
    const piEditPath = (path: string) => place(paths.resolve(cwd, path));
    const edits = new Map<string, number>();
    const callers = new Map<string, ClientEntry>();

    for (const entry of entries) {
        if (entry.kind === "assistant") {
            for (const block of entry.blocks) {
                if (block.type === "toolCall") {
                    callers.set(block.id, entry);
                }
            }
        } else if (entry.kind === "toolResult") {
            const caller = callers.get(entry.callId);

            if (caller === undefined) {
                continue;
            }

            for (const path of savedChange(caller, entry)?.paths ?? []) {
                const key = piEditPath(path);

                edits.set(key, Math.max(edits.get(key) ?? 0, caller.id));
            }
        }
    }

    return edits;
}

/**
 * The part of an entry that `piEdits` reads, or nothing when it reads none: what a session keeps of its history between
 * looks (`workspace.ts`), so each look reads only the entries added since.
 */
export function editFacts(entry: ClientEntry): ClientEntry | undefined {
    if (entry.kind === "assistant") {
        const blocks = entry.blocks.flatMap((block) =>
            block.type === "toolCall" && (EDITORS.has(block.name) || block.name === CODEMODE)
                ? [{ ...block, args: { path: block.args.path } }]
                : [],
        );

        return blocks.length === 0 ? undefined : { id: entry.id, kind: "assistant", blocks };
    }

    if (entry.kind === "toolResult" && (EDITORS.has(entry.name) || entry.name === CODEMODE)) {
        const { id, kind, callId, name, isError } = entry;
        const calls = scriptCalls(entry.details);
        const details =
            calls === undefined
                ? undefined
                : {
                      calls: calls.map(
                          (call) =>
                              call && { name: call.name, status: call.status, path: call.path },
                      ),
                  };

        return { id, kind, callId, name, isError, text: "", details };
    }

    return undefined;
}

function kindOf(code: string): ChangeKind {
    if (code === "??") {
        return "new";
    }

    if (code.includes("R")) {
        return "renamed";
    }

    if (code.includes("A")) {
        return "added";
    }

    if (code.includes("D")) {
        return "deleted";
    }

    return "modified";
}

/** `git status --porcelain=v1 -z`: each change, and the path a renamed or copied file had (`from`), in a field of its own. */
export function parseStatus(output: string): { code: string; path: string; from?: string }[] {
    const fields = output.split("\0");
    const changes: { code: string; path: string; from?: string }[] = [];

    for (let at = 0; at < fields.length; at++) {
        const field = fields[at]!;

        if (field.length < 4) {
            continue;
        }

        const code = field.slice(0, 2);
        const path = field.slice(3);

        if (code.includes("R") || code.includes("C")) {
            at++;
            changes.push({ code, path, from: fields[at] });
        } else {
            changes.push({ code, path });
        }
    }

    return changes;
}

/** `git diff --numstat -z`: lines added and removed per path; binary files have none. */
export function parseNumstat(output: string): Map<string, { added?: number; removed?: number }> {
    const fields = output.split("\0");
    const counts = new Map<string, { added?: number; removed?: number }>();

    for (let at = 0; at < fields.length; at++) {
        const [added = "", removed = "", ...parts] = fields[at]!.split("\t");
        const path = parts.join("\t");

        if (added === "") {
            continue;
        }

        // A rename leaves the path empty and gives the old and the new one as the next two fields.
        const name = path === "" ? fields[(at += 2)] : path;

        if (name === undefined) {
            break;
        }

        counts.set(name, added === "-" ? {} : { added: Number(added), removed: Number(removed) });
    }

    return counts;
}

/** A file's size and modification time, one of which changes when it does; undefined when it is not there. */
async function versionOf(
    access: FolderAccess,
    file: string,
): Promise<{ version: string; size: number; kind: string } | undefined> {
    try {
        // Not followed: a link is itself (`lstat`).
        const info = await access.info(file);

        return { version: `${info.size}:${info.mtimeMs}`, size: info.size, kind: info.kind };
    } catch {
        return undefined;
    }
}

/**
 * The repository a folder is in: its top folder, as git writes it, and where the folder is in it, as git writes paths
 * (`app/` for the folder app, empty at the top). One git command, as each costs a round trip to another computer.
 */
async function repoOf(
    access: FolderAccess,
    cwd: string,
): Promise<{ root: string; prefix: string }> {
    const [root = "", prefix = ""] = (
        await gitIn(access)(cwd, ["rev-parse", "--show-toplevel", "--show-prefix"])
    ).split("\n");

    return { root: root.trim(), prefix: prefix.trim() };
}

/** Whether the repository has a commit checked out. */
const hasHeadIn = (access: FolderAccess, cwd: string): Promise<boolean> =>
    gitIn(access)(cwd, ["rev-parse", "--verify", "--quiet", "HEAD"]).then(
        () => true,
        () => false,
    );

/** Resolve a possibly missing path through its nearest existing ancestor, on the folder's machine. */
async function realpathOn(access: FolderAccess, path: string): Promise<string> {
    const paths = access.path;
    const missing: string[] = [];
    let ancestor = path;

    // Only a missing path needs its parent checked. Stop at the first existing ancestor.
    while (true) {
        try {
            return paths.resolve(await access.realpath(ancestor), ...missing);
        } catch (error) {
            const code = (error as NodeJS.ErrnoException).code;

            if (code !== "ENOENT" && code !== "ENOTDIR") {
                return path;
            }

            const parent = paths.dirname(ancestor);

            if (parent === ancestor) {
                return path;
            }

            missing.unshift(paths.basename(ancestor));
            ancestor = parent;
        }
    }
}

/**
 * The files Pi edited, by where they really are in the repository: here as before, through this machine's disk; on
 * another computer through its daemon, all at once, keeping each file's newest reply.
 */
async function piEditsInRepo(
    access: FolderAccess,
    entries: readonly ClientEntry[],
    cwd: string,
): Promise<Map<string, number>> {
    if (access.id === localAccess.id) {
        return piEdits(entries, cwd, realpathWithMissingTail);
    }

    const written = piEdits(entries, cwd, asWritten, access.path);
    const run = limitParallel(COUNTS_AT_ONCE);
    const placed = await Promise.all(
        [...written].map(([path, entryId]) =>
            run(async () => [await realpathOn(access, path), entryId] as const),
        ),
    );
    const edits = new Map<string, number>();

    for (const [path, entryId] of placed) {
        edits.set(path, Math.max(entryId, edits.get(path) ?? 0));
    }

    return edits;
}

/** Each change git lists in a repository, or in the literal paths given, as `parseStatus` reads them. */
const statusOf = async (access: FolderAccess, cwd: string, paths: readonly string[] = []) =>
    parseStatus(
        await gitIn(access)(cwd, [
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=all",
            ...(paths.length === 0 ? [] : ["--", ...paths]),
        ]),
    );

/** Whether a regular file here is readable right now, so a `chmod 000` file does not fail a whole batch. */
async function isReadable(file: string): Promise<boolean> {
    try {
        await accessFile(file, constants.R_OK);

        return true;
    } catch {
        return false;
    }
}

/**
 * Count untracked (or pre-initial-commit) files on this server with Git in one batch using a private temporary
 * `GIT_INDEX_FILE`: `git add -N` + `git diff --numstat -z`. Keeps Git's exact attributes, binary detection, symlinks
 * (without following them), CRLF, and unusual-path handling without firing hooks, writing `.git/sharedindex.*`,
 * touching `.git/index`, or spawning one process per file.
 */
async function countUntrackedHere(
    root: string,
    paths: readonly string[],
    counts: Map<string, { added?: number; removed?: number }>,
): Promise<void> {
    if (paths.length === 0) {
        return;
    }

    const git = gitIn(localAccess);
    let tempDir: string;

    try {
        tempDir = await mkdtemp(join(tmpdir(), "pocket-changes-"));
    } catch {
        // Without a writable temp directory, keep every row and leave untracked counts unknown.
        return;
    }

    const objectDir = join(tempDir, "objects");
    const tempConfig = ["-c", "core.sparseCheckout=false", "-c", "core.splitIndex=false"];
    let attempt = 0;
    let fallbacks = 0;

    const runBatch = async (batch: readonly string[]): Promise<void> => {
        const indexFile = join(tempDir, `index-${attempt++}`);
        const env = { GIT_INDEX_FILE: indexFile, GIT_OBJECT_DIRECTORY: objectDir };
        const input = Buffer.from(`${batch.join("\0")}\0`, "utf8");

        try {
            await git(
                root,
                [...tempConfig, "add", "-N", "-f", "--pathspec-from-file=-", "--pathspec-file-nul"],
                { env, input, safeReadOnly: true },
            );
            const output = await git(
                root,
                [...tempConfig, "diff", "--numstat", "-z", "--no-renames", ...DIFF_FLAGS],
                { env, safeReadOnly: true },
            );

            for (const [path, count] of parseNumstat(output)) {
                counts.set(path, count);
            }
        } catch (error) {
            // A file can disappear or become unreadable after status; isolate it without losing other counts.
            if (
                batch.length <= 1 ||
                !(error instanceof GitError) ||
                error.exitCode === undefined ||
                fallbacks >= MAX_FALLBACK_BATCHES
            ) {
                return;
            }

            fallbacks++;
            const mid = Math.floor(batch.length / 2);

            await runBatch(batch.slice(0, mid));
            await runBatch(batch.slice(mid));
        }
    };

    try {
        await mkdir(objectDir);
        await runBatch(paths);
    } catch {
        return;
    } finally {
        await rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }
}

/**
 * `read` for commands that run many at once: those that wait share one read, which starts after each of them asked. A
 * read already on its way serves none that asks later, so each command still starts on settings read right before it.
 */
export function sharedFreshRead<T>(read: () => Promise<T>): () => Promise<T> {
    let running: Promise<unknown> = Promise.resolve();
    let next: Promise<T> | undefined;

    return () => {
        next ??= running.then(() => {
            next = undefined;

            const started = read();

            running = started.catch(() => undefined);

            return started;
        });

        return next;
    };
}

/**
 * Count one untracked file on another computer with `git diff --no-index`: the batch above needs a temporary folder on
 * the machine the repository is on. No index or files are changed. Undefined when it cannot be counted. `filtersOff`
 * reads what keeps the repository's own filters off (`repoFiltersOff`), right before git.
 */
async function countUntrackedThere(
    access: FolderAccess,
    root: string,
    path: string,
    filtersOff: () => Promise<string[]>,
): Promise<{ added?: number; removed?: number } | undefined> {
    try {
        return parseNumstat(
            await access.git(
                root,
                [
                    ...(await filtersOff()),
                    "diff",
                    "--no-index",
                    "--numstat",
                    "-z",
                    ...DIFF_FLAGS,
                    "--",
                    access.devNull,
                    path,
                ],
                {
                    timeoutMs: GIT_TIMEOUT_MS,
                    maxBuffer: MAX_DIFF * 4,
                    allowExit: [1],
                    env: { ...REPO_FILTERS_OFF_ENV },
                },
            ),
        ).get(path);
    } catch {
        // A file can disappear or become unreadable after status. Keep the list, with its count unknown.
        return undefined;
    }
}

/** The `filtersOff` of `countUntrackedThere`, one for all the counts of a look. */
const countFiltersOff = (access: FolderAccess, root: string) =>
    sharedFreshRead(() =>
        repoFiltersOff(access.git, root, {
            timeoutMs: GIT_TIMEOUT_MS,
            windows: access.path.sep === "\\",
        }),
    );

export type RepoChangedFile = Omit<ChangedFile, "byPi">;

export type RepoChanges = {
    repo: { root: string; branch?: string; head?: string };
    /** The folder within the repository that the look was limited to (`onlyHere`), in git's spelling; "" for all. */
    prefix: string;
    files: RepoChangedFile[];
    more: number;
};

/**
 * The uncommitted changes of a folder's git repository without session-specific `piEdits` overlay, or undefined when
 * `cwd` is not inside a repository. Safe to share only across callers admitted before `beforeSnapshot` runs, with the
 * exact same `(cwd, onlyHere)` on the same computer. `access` is how the folder's machine is reached: this one, or the
 * computer a session runs on.
 */
export async function repoChangesIn(
    cwd: string,
    onlyHere = false,
    beforeSnapshot?: () => void,
    access: FolderAccess = localAccess,
): Promise<RepoChanges | undefined> {
    const git = gitIn(access);
    const paths = access.path;
    let repo: { root: string; prefix: string };

    // Git needs the root for its next commands.
    try {
        repo = await repoOf(access, cwd);
    } catch (error) {
        // Another computer that is offline is not a folder without a repository.
        if (error instanceof Unreachable) {
            throw error;
        }

        return undefined;
    }

    beforeSnapshot?.();

    const { root } = repo;
    const prefix = onlyHere ? repo.prefix : "";
    const { head, branch } = await git(root, [
        "rev-parse",
        "HEAD^{commit}",
        "--abbrev-ref",
        "HEAD",
        "--",
    ]).then(
        (output) => {
            const [id = "", name = ""] = output.split(/\r?\n/);

            return {
                head: id.trim() || undefined,
                branch: name.trim() || undefined,
            };
        },
        (error: unknown) => {
            if (error instanceof Unreachable) {
                throw error;
            }

            return { head: undefined, branch: undefined };
        },
    );
    const changed = (await statusOf(access, root)).filter(({ path }) => path.startsWith(prefix));
    const status = changed.slice(0, MAX_FILES);
    // Without a first commit there is nothing to compare with: every file is new.
    const hasTrackedChanges = head !== undefined && status.some(({ code }) => code !== "??");
    const counts = hasTrackedChanges
        ? parseNumstat(await git(root, ["diff", "HEAD", "--numstat", "-z", ...DIFF_FLAGS]))
        : new Map<string, { added?: number; removed?: number }>();
    const stat = limitParallel(COUNTS_AT_ONCE);
    const here = access.id === localAccess.id;
    // Another computer is far: more counts at once there, where each waits mostly on the link.
    const diff = limitParallel(COUNTS_AT_ONCE * 4);
    const filtersOff = countFiltersOff(access, root);
    const countable = (
        code: string,
        version: Awaited<ReturnType<typeof versionOf>>,
    ): version is NonNullable<typeof version> =>
        (code === "??" || head === undefined) &&
        version !== undefined &&
        (version.kind === "file" || version.kind === "symlink") &&
        version.size <= MAX_COUNTED_BYTES;
    const versions = await Promise.all(
        status.map(async ({ code, path }) => {
            const version = await stat(() => versionOf(access, paths.join(root, path)));

            // There, a count needs this file's size, not the sizes of the other files: it starts at once.
            if (!here && countable(code, version)) {
                const count = await diff(() => countUntrackedThere(access, root, path, filtersOff));

                if (count !== undefined) {
                    counts.set(path, count);
                }
            }

            return version;
        }),
    );

    if (here) {
        const uncountedCandidates = status.flatMap((entry, index) => {
            const version = versions[index];

            return countable(entry.code, version) ? [{ path: entry.path, kind: version.kind }] : [];
        });
        const readable = await Promise.all(
            uncountedCandidates.map(({ path, kind }) =>
                kind === "file" ? isReadable(join(root, path)) : Promise.resolve(true),
            ),
        );

        await countUntrackedHere(
            root,
            uncountedCandidates.filter((_, index) => readable[index]).map(({ path }) => path),
            counts,
        );
    }

    const files = status.map(({ code, path }, index): RepoChangedFile => {
        const version = versions[index];

        return {
            path,
            kind: kindOf(code),
            ...counts.get(path),
            ...(version === undefined ? {} : { version: version.version }),
        };
    });

    return {
        repo: {
            root,
            ...(branch === undefined ? {} : { branch }),
            ...(head === undefined ? {} : { head }),
        },
        prefix,
        files,
        more: changed.length - status.length,
    };
}

/**
 * A repository's changes with the files Pi edited according to `entries` (`piEditsInRepo`). With `onlyHere`, a file Pi
 * edited outside the folder on this server is left out, as the changes outside it are. It follows links, so the server
 * calls it through `folders.ts` for a folder of its own.
 */
export async function attachPiEdits(
    snapshot: RepoChanges | undefined,
    cwd: string,
    entries: readonly ClientEntry[],
    access: FolderAccess = localAccess,
    onlyHere = false,
): Promise<Changes> {
    const paths = access.path;

    // A folder outside a repository does not need resolved edits.
    if (snapshot === undefined) {
        const edits = piEdits(entries, cwd, asWritten, paths);

        return {
            files: [],
            more: 0,
            piOnly: [...edits]
                .filter(
                    ([path]) =>
                        !onlyHere ||
                        access.id !== localAccess.id ||
                        relativeTo(cwd, path) !== undefined,
                )
                .map(([path, entryId]) => ({ path, entryId })),
        };
    }

    const { root } = snapshot.repo;
    const edits = await piEditsInRepo(access, entries, cwd);
    const files = snapshot.files.map((file): ChangedFile => ({
        ...file,
        byPi: edits.has(paths.join(root, file.path)),
    }));
    const shown = new Set(files.map((file) => paths.join(root, file.path)));
    const scope = paths.join(root, snapshot.prefix);
    const piOnly = [...edits]
        .filter(
            ([path]) =>
                !shown.has(path) &&
                (!onlyHere ||
                    access.id !== localAccess.id ||
                    relativeTo(scope, path) !== undefined),
        )
        .map(([path, entryId]) => ({ path: paths.relative(root, path), entryId }));

    return {
        repo: snapshot.repo,
        files,
        more: snapshot.more,
        piOnly,
    };
}

/** One listed file with its counts, for the few files saved tool results name (`changesFromSaved`). */
async function listedFile(
    root: string,
    { code, path }: ReturnType<typeof parseStatus>[number],
    head: string | undefined,
    counts: ReturnType<typeof parseNumstat>,
    access: FolderAccess,
    stat: ReturnType<typeof limitParallel>,
    diff: ReturnType<typeof limitParallel>,
    filtersOff: () => Promise<string[]>,
): Promise<Omit<ChangedFile, "byPi">> {
    const version = await stat(() => versionOf(access, access.path.join(root, path)));
    const fresh =
        (code === "??" || head === undefined) && version && version.size <= MAX_COUNTED_BYTES
            ? await diff(() => countUntrackedThere(access, root, path, filtersOff))
            : undefined;

    return {
        path,
        kind: kindOf(code),
        ...(fresh ?? counts.get(path)),
        ...(version === undefined ? {} : { version: version.version }),
    };
}

/**
 * The changes in a folder's repository, with the files Pi edited according to `entries`. `onlyHere` leaves out the
 * changes outside the folder: someone invited to one session sees its files only. `access` is how the folder's
 * machine is reached: this one, or the computer a session runs on.
 */
export async function changesIn(
    cwd: string,
    entries: readonly ClientEntry[],
    onlyHere = false,
    access: FolderAccess = localAccess,
): Promise<Changes> {
    return attachPiEdits(
        await repoChangesIn(cwd, onlyHere, undefined, access),
        cwd,
        entries,
        access,
        onlyHere,
    );
}

/** A path strictly inside the folder, in git's spelling. Never use the repository's metadata as a file. */
function relativeTo(folder: string, file: string): string | undefined {
    const path = relative(folder, file);
    const parts = path.split(sep);

    return path === "" ||
        isAbsolute(path) ||
        parts.some((part) => part === ".." || part.toLowerCase() === ".git")
        ? undefined
        : parts.join("/");
}

/** Check the path and its destination. For a Git patch, the link itself is the file, not its destination. */
async function checkedPath(
    folder: string,
    file: string,
    mode: "tool-path" | "patch-entry" = "tool-path",
) {
    if (relativeTo(folder, file) === undefined || file.includes("\0")) {
        return undefined;
    }

    for (let current = file; ; current = dirname(current)) {
        const info = await localAccess.info(current).catch((error: NodeJS.ErrnoException) => {
            // A tracked file may be gone because a regular file replaced one of its directories.
            if (error.code !== "ENOENT" && error.code !== "ENOTDIR") {
                throw error;
            }

            return undefined;
        });

        if (info === undefined && current !== folder) {
            continue;
        }

        const linkEntry = mode === "patch-entry" && current === file && info?.kind === "symlink";
        const check = linkEntry ? dirname(current) : current;
        const real = await localAccess.realpath(check);

        if (check === folder ? real !== folder : relativeTo(folder, real) === undefined) {
            return undefined;
        }

        return current === file
            ? { real: linkEntry ? file : real, kind: info?.kind }
            : { real: file };
    }
}

/** A staged add/delete may be half of a rename that status cannot see through a one-file pathspec. */
const ordinaryChange = (code: string) => code === "??" || /^[ M]{2}$/.test(code);

/** The base of the snapshot, in one git call. An unborn repository uses the full list. */
async function scopedRepo(cwd: string, base: ChangesBase) {
    const [root, prefix, head, branch] = (
        await gitIn(localAccess)(cwd, [
            "rev-parse",
            "--show-toplevel",
            "--show-prefix",
            "HEAD",
            "--abbrev-ref",
            "HEAD",
        ])
    )
        .trimEnd()
        .split("\n");

    return root &&
        prefix !== undefined &&
        head === base.head &&
        branch === base.branch &&
        root === base.root
        ? { root, prefix }
        : undefined;
}

/** Refresh only paths from completed tool calls. Null means the caller needs a fresh full snapshot. */
export async function changesFromSaved(
    cwd: string,
    base: ChangesBase,
    edits: readonly (SavedChange & { entryId: number })[],
    onlyHere: boolean,
): Promise<ChangesDelta | null> {
    let reconcile = edits.some((edit) => edit.reconcile);
    const named = new Map<string, number>();

    for (const { paths, entryId } of edits) {
        for (const path of paths) {
            named.set(path, Math.max(entryId, named.get(path) ?? 0));

            if (named.size > MAX_CHANGE_RESULTS) {
                return null;
            }
        }
    }

    if (named.size === 0) {
        return { paths: [], reconcile };
    }

    try {
        const repo = await scopedRepo(cwd, base);

        if (repo === undefined) {
            return null;
        }

        const here = resolve(repo.root, repo.prefix);
        const folder = onlyHere ? here : repo.root;
        const paths = new Map<string, number>();
        const check = limitParallel(COUNTS_AT_ONCE);
        const placed = await Promise.all(
            [...named].map(([path, entryId]) =>
                check(async () => {
                    // These forms have extra meaning to Pi's execution environment. Let the full list handle them.
                    if (/^(?:@|~|file:\/\/)|[\u00a0\u2000-\u200a\u202f\u205f\u3000]/.test(path)) {
                        return undefined;
                    }

                    const found = await checkedPath(folder, resolve(here, path)).catch(
                        () => undefined,
                    );
                    const key =
                        found?.kind === "file" ? relativeTo(repo.root, found.real) : undefined;

                    return key === undefined ? undefined : { key, entryId };
                }),
            ),
        );

        for (const fact of placed) {
            if (fact === undefined) {
                reconcile = true;
            } else {
                paths.set(fact.key, Math.max(fact.entryId, paths.get(fact.key) ?? 0));
            }
        }

        if (paths.size === 0) {
            return { paths: [], reconcile };
        }

        const names = [...paths.keys()];
        const status = await statusOf(localAccess, repo.root, names);

        if (status.some(({ code, path }) => !ordinaryChange(code) || !paths.has(path))) {
            return null;
        }

        const tracked = status.filter(({ code }) => code !== "??").map(({ path }) => path);
        const counts =
            tracked.length === 0
                ? new Map()
                : parseNumstat(
                      await gitIn(localAccess)(repo.root, [
                          "diff",
                          base.head,
                          "--numstat",
                          "-z",
                          ...DIFF_FLAGS,
                          "--",
                          ...tracked,
                      ]),
                  );
        const diff = limitParallel(COUNTS_AT_ONCE);
        const filtersOff = countFiltersOff(localAccess, repo.root);
        const files = new Map(
            await Promise.all(
                status.map(
                    async (change) =>
                        [
                            change.path,
                            {
                                ...(await listedFile(
                                    repo.root,
                                    change,
                                    base.head,
                                    counts,
                                    localAccess,
                                    check,
                                    diff,
                                    filtersOff,
                                )),
                                byPi: true,
                            },
                        ] as const,
                ),
            ),
        );

        if ((await scopedRepo(cwd, base)) === undefined) {
            return null;
        }

        return {
            paths: [...paths].map(([path, entryId]) => ({ path, entryId, file: files.get(path) })),
            reconcile,
        };
    } catch (error) {
        if (error instanceof GitError) {
            return null;
        }

        throw error;
    }
}

/**
 * One changed file of the repository `cwd` is in, with what else is needed to show or undo it, in one round trip:
 * the repository, the change, and whether there is a commit. A file without changes, or outside the folder with
 * `onlyHere`, is as unknown as any: the path cannot point anywhere else.
 */
async function changeOf(access: FolderAccess, cwd: string, path: string, onlyHere: boolean) {
    const [repo, status, hasHead] = await Promise.allSettled([
        repoOf(access, cwd),
        statusOf(access, cwd),
        hasHeadIn(access, cwd),
    ]);

    if (repo.status === "rejected") {
        throw repo.reason;
    }

    if (status.status === "rejected") {
        throw status.reason;
    }

    const change = status.value.find((each) => each.path === path);

    // A file outside the folder is as unknown as one without changes.
    if (change === undefined || (onlyHere && !path.startsWith(repo.value.prefix))) {
        throw new Error("That file has no uncommitted changes");
    }

    return {
        root: repo.value.root,
        change,
        hasHead: hasHead.status === "fulfilled" && hasHead.value,
    };
}

/** A local patch normally needs only one file's status. Keep the whole status for possible renames. */
async function patchChangeOf(cwd: string, path: string, onlyHere: boolean) {
    const access = localAccess;
    const { root, prefix } = await repoOf(access, cwd);
    const folder = onlyHere ? resolve(root, prefix) : root;

    const safe = (name: string) => {
        const file = resolve(root, name);

        return relativeTo(root, file) === name
            ? checkedPath(folder, file, "patch-entry").catch(() => undefined)
            : undefined;
    };

    const missing = () => new Error("That file has no uncommitted changes");
    const target = await safe(path);

    if (target === undefined) {
        throw missing();
    }

    const [status, hasHead] = await Promise.all([
        statusOf(access, root, target.kind === "directory" ? [] : [path]),
        hasHeadIn(access, root),
    ]);
    let change = status.find((each) => each.path === path);

    if (target.kind !== "directory" && change !== undefined && !ordinaryChange(change.code)) {
        change = (await statusOf(access, root)).find((each) => each.path === path);
    }

    if (
        change === undefined ||
        (change.from !== undefined && (await safe(change.from)) === undefined)
    ) {
        throw missing();
    }

    return { root, change, hasHead };
}

/**
 * The diff of one changed file of the repository `cwd` is in, against the last commit; a new file's whole content.
 * Only files that git lists as changed: the path cannot point anywhere else. With `onlyHere`, only files in `cwd`.
 */
export async function diffOf(
    cwd: string,
    path: string,
    onlyHere = false,
    access: FolderAccess = localAccess,
): Promise<string> {
    const git = gitIn(access);
    const { root, change, hasHead } = await (access.id === localAccess.id
        ? patchChangeOf(cwd, path, onlyHere)
        : changeOf(access, cwd, path, onlyHere));
    // `--no-index` exits with 1 when the files differ, which is the point. A renamed file is both its paths: given
    // both, git shows what changed in it, not a whole new file.
    const paths = change.from === undefined ? [path] : [change.from, path];
    const diff =
        change.code === "??" || !hasHead
            ? await git(
                  root,
                  ["diff", "--no-index", "-U3", ...DIFF_FLAGS, "--", access.devNull, path],
                  {
                      allowExit: [1],
                  },
              )
            : await git(root, ["diff", "HEAD", "-M", "-U3", ...DIFF_FLAGS, "--", ...paths]);

    return diff.length > MAX_DIFF
        ? `${diff.slice(0, MAX_DIFF)}\n… the rest of the diff is left out …\n`
        : diff;
}

/**
 * Put one changed file back as the last commit has it: edits undone, a deleted file back, a new file gone. As with
 * `diffOf`, only a file git lists as changed, so the path cannot point anywhere else; with `onlyHere`, only one in
 * `cwd`. A renamed file is left alone, as undoing it changes two paths. `check` (who may still undo it) runs after
 * the reads, right before the file or the index changes, with nothing awaited between: for a staged new file, before
 * each of the two.
 */
export async function revertFile(
    cwd: string,
    path: string,
    onlyHere = false,
    access: FolderAccess = localAccess,
    check: () => void = () => {},
): Promise<ChangeKind> {
    const git = gitIn(access);
    const { root, change, hasHead } = await changeOf(access, cwd, path, onlyHere);
    const file = access.path.join(root, path);

    // Unmerged (a conflict): both sides matter, and git is the place to choose.
    if (change.code.includes("U") || change.code === "AA" || change.code === "DD") {
        throw new Error("This file has a merge conflict: resolve it with git.");
    }

    const kind = kindOf(change.code);

    if (kind === "renamed") {
        throw new Error("A renamed file changes two paths: undo it with git.");
    }

    if (kind === "new") {
        check();
        await access.remove(file);

        return kind;
    }

    const inHead =
        hasHead &&
        (await git(root, ["cat-file", "-e", `HEAD:${path}`]).then(
            () => true,
            () => false,
        ));

    if ((kind === "added" && !inHead) || !hasHead) {
        // Added since the last commit (or there is no commit): out of the index, then gone.
        check();
        await git(root, ["rm", "--cached", "--quiet", "--force", "--", path]);

        try {
            check();
        } catch (error) {
            // Not "the file is still there": one deleted by hand after it was staged is listed as added too.
            const said = `${describe(error)} The file is no longer staged, but Pocket did not delete it.`;

            throw error instanceof HttpError
                ? new HttpError(error.status, said)
                : new Error(said, { cause: error });
        }

        await access.remove(file);

        return kind;
    }

    // Putting the file back writes it out through its filter (smudge), which stays off here: a file whose filter the
    // repository names would come back as git stores it, not as it was. Git, which runs the filter, is the place.
    // The filters are read last, once, both to refuse the file and to keep them off in git.
    const names = await repoFilterNames(access.git, root, {
        timeoutMs: GIT_TIMEOUT_MS,
        windows: access.path.sep === "\\",
    });

    // A checkout uses the index before the worktree for attributes. Check both before writing either one.
    for (const source of [[], ["--cached"]]) {
        const filter = (
            await git(root, ["check-attr", ...source, "-z", "filter", "--", path])
        ).split("\0")[2];

        if (filter !== undefined && names.has(filter)) {
            throw new Error(
                `This file goes through the repository's "${filter}" filter, which Pocket does not run: undo it with git.`,
            );
        }
    }

    check();
    await access.git(
        root,
        [
            ...switchFiltersOff(names),
            "restore",
            "--source=HEAD",
            "--staged",
            "--worktree",
            "--",
            path,
        ],
        { timeoutMs: GIT_TIMEOUT_MS, env: { ...REPO_FILTERS_OFF_ENV } },
    );

    return kind;
}
