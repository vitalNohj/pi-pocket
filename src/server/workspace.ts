/**
 * A conversation's folder, on this machine or on the computer its session runs on (`folder-access.ts`), as people reach
 * it through the app: which files a person may load or read,
 * the file viewer, the files for `@` mentions, Changes, its git branch, uploads, and new folders from the folder picker. The
 * operations people call directly check who may do them; `conversationPath` and `uploadDirectory` leave seeing the
 * conversation to their callers.
 */
import { lstatSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, posix, resolve, sep, win32 } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import type { ConversationId } from "@earendil-works/pi-durable";
import type { RemoteInfo } from "@earendil-works/pi-env";
import { THIS_SERVER } from "./access.ts";
import type { PocketApp } from "./app.ts";
import {
    type Branches,
    branchesIn,
    gitDirOf,
    type Head,
    headIn,
    headOf,
    isRemoteBranch,
    localName,
    switchBranch,
    validBranchName,
} from "./branches.ts";
import {
    attachPiEdits,
    type Changes,
    type ChangesDelta,
    changesFromSaved,
    diffOf,
    editFacts,
    MAX_CHANGE_RESULTS,
    type RepoChanges,
    repoChangesIn,
    revertFile,
    savedChange,
} from "./changes.ts";
import type { User } from "./config.ts";
import { describe, HttpError } from "./errors.ts";
import { matchesUpload, type ReadableFile, type UploadContent } from "./upload-content.ts";
import { uploadDirectory } from "./upload-references.ts";
import { filePolicy } from "./file-policy.ts";
import { FileLists, type FileListing, type FileView, viewFile } from "./files.ts";
import {
    type FolderAccess,
    localAccess,
    type PathKit,
    remoteAccess,
    Unreachable,
} from "./folder-access.ts";
import { GitError } from "./git.ts";
import { displayPath, expandFolder, expandHome } from "./paths.ts";
import { reveal, revealOn } from "./reveal.ts";
import { type ClientEntry, projectEntry } from "./projection.ts";
import { isImagePath } from "./http/assets.ts";
import { RunnerImages, type ImageSource } from "./runner-images.ts";

/** How many sessions' Pi edits are kept between looks at Changes (`#edits`). */
const EDITS_KEPT = 64;
/** How often a session on another computer is asked what it has checked out, at most, and for how many sessions. */
const REMOTE_HEAD_MS = 3000;
const REMOTE_HEAD_TIMEOUT_MS = 10_000;
const REMOTE_HEADS_KEPT = 256;

/** A failure to reach a session's computer, as people read it; anything else as it is. */
/**
 * The real path of `path`, a folder that may not exist yet: its nearest existing parent resolved (a link there leads
 * where it leads), with the rest kept as written.
 */
function realInside(path: string): string {
    let existing = path;
    const rest: string[] = [];

    for (;;) {
        try {
            return join(realpathSync(existing), ...rest);
        } catch {
            const parent = resolve(existing, "..");

            if (parent === existing) {
                return path;
            }

            rest.unshift(existing.slice(parent.length).replace(/^[\\/]+/, ""));
            existing = parent;
        }
    }
}

function unreachable(error: unknown): never {
    throw error instanceof Unreachable ? new HttpError(409, describe(error)) : error;
}

/** A path on another computer as people read it in a session: relative to its folder there, else `~/x` or whole. */
/**
 * A linked computer's own secrets, which only the owner and the session's own person read there: the runner's link
 * file (its key and authenticator) in `~/.pi-pocket`, and Pi's sign-ins in `~/.pi/agent`. `target` is real.
 */
export function runnerSecret(paths: PathKit, target: string, home: string): boolean {
    // Any case, as macOS and Windows match names: on Linux it may refuse a look-alike folder too, which is harmless.
    const fold = (value: string) => value.toLowerCase();
    const file = fold(target);

    return [paths.join(home, ".pi-pocket"), paths.join(home, ".pi", "agent")].some((secret) => {
        const base = fold(secret);

        return file === base || file.startsWith(base.endsWith(paths.sep) ? base : base + paths.sep);
    });
}

function remoteDisplay(path: string, cwd: string, home: string, access: FolderAccess): string {
    const { sep, relative } = access.path;

    if (path.startsWith(cwd.endsWith(sep) ? cwd : cwd + sep)) {
        return relative(cwd, path);
    }

    return path === home || path.startsWith(home + sep) ? `~${path.slice(home.length)}` : path;
}

/** Resolve the exact name from the file list using the linked computer's path rules. */
function remotePath(paths: PathKit, cwd: string, home: string | undefined, path: string): string {
    if (home !== undefined) {
        if (path === "~") {
            return home;
        }

        if (path.startsWith("~/") || path.startsWith("~\\")) {
            return paths.resolve(cwd, paths.join(home, path.slice(2)));
        }
    }

    return paths.resolve(cwd, path);
}

export class Workspace {
    readonly #app: PocketApp;
    #runnerImages: RunnerImages | undefined;

    constructor(app: PocketApp) {
        this.#app = app;
    }

    get #images(): RunnerImages {
        // Workspace is constructed before PocketApp's constructor assigns its data directory.
        return (this.#runnerImages ??= new RunnerImages(this.#app.dataDir));
    }

    /** The files in each folder, for `@` mentions. */
    readonly #files = new FileLists();

    /** Refuse a local file or Git action for a session on a workspace URI. */
    requireLocal(id: ConversationId): void {
        if (this.#app.workspaceScheme(this.#app.cwdOf(id)) !== undefined) {
            throw new HttpError(
                400,
                "Local file and Git operations are not available for remote workspaces.",
            );
        }
    }

    /**
     * The looks at what a conversation's folder changed that are under way, per reach (its folder only, or its
     * repository). Every tab that shows a session asks (the top bar's count), often together as Pi moves on; those that
     * ask while a look is under way share it, as each reads the new history for Pi's edits and runs git. One asked after
     * it ends looks again, so what it says is never older than the question.
     */
    readonly #changesUnderWay = new Map<string, Promise<Changes>>();

    /**
     * In-flight repository Git scans keyed strictly by `(cwd, onlyHere)` so concurrent sessions in the same folder
     * with the same visibility scope share one Git pass without sharing across permission boundaries or caching past
     * completion.
     */
    readonly #repoChangesUnderWay = new Map<string, Promise<RepoChanges | undefined>>();

    /**
     * What Changes needs of each session's history (`editFacts`) and the newest entry it read, for the sessions looked
     * at last: entries never change, so a look reads only those added since, not the whole history each time.
     */
    readonly #edits = new Map<ConversationId, { last: number; entries: ClientEntry[] }>();

    /**
     * Where each folder's repository keeps its files, for a minute: views ask on every update. A folder in none is
     * asked about again after a few seconds, so one Pi has just run `git init` in shows its branch soon.
     */
    readonly #gitDirs = new Map<string, { gitDir: string | undefined; at: number }>();

    #gitDir(cwd: string): string | undefined {
        if (this.#app.workspaceScheme(cwd) !== undefined) {
            // View metadata has no local repository; explicit local Git actions stay guarded.
            return undefined;
        }

        const known = this.#gitDirs.get(cwd);

        if (
            known !== undefined &&
            Date.now() - known.at < (known.gitDir === undefined ? 5000 : 60_000)
        ) {
            return known.gitDir;
        }

        const gitDir = gitDirOf(cwd);

        this.#gitDirs.set(cwd, { gitDir, at: Date.now() });

        return gitDir;
    }

    /**
     * What each session on another computer has checked out, as it last said, and when it was last asked: its HEAD file
     * is there, and views ask on every update, so `head` answers from here and asks again in the background.
     */
    readonly #remoteHeads = new Map<
        ConversationId,
        { head: Head | undefined; at: number; asking: boolean }
    >();

    /** Refuse when the session moved to another folder (or computer) since `cwd` was read: git would act on the old one. */
    #sameFolder(id: ConversationId, cwd: string, runner: string | undefined, doing: string): void {
        if (this.#app.cwdOf(id) !== cwd || this.#app.runnerOf(id) !== runner) {
            throw new HttpError(
                409,
                `The session moved to another folder: try ${doing} again there.`,
            );
        }
    }

    /**
     * How a session's folder is reached: this machine's disk, or its computer's daemon. A computer that is offline is a
     * 409 that says so: nothing falls back to this machine.
     */
    async #access(id: ConversationId): Promise<FolderAccess> {
        const runner = this.#app.runnerOf(id);

        if (runner === undefined) {
            return localAccess;
        }

        return this.#accessOn(id, runner, await this.#remoteInfo(runner));
    }

    #remoteInfo(runner: string): Promise<RemoteInfo> {
        // What a person waits on: a computer that is offline says so at once.
        return this.#app.runners
            .link(runner)
            .infoNow()
            .catch((error: unknown) => {
                throw error instanceof HttpError ? error : new HttpError(409, describe(error));
            });
    }

    /** `folder`, if given, is a folder `remoteFile` has checked that the person may read, not a grant to Pi. */
    #accessOn(id: ConversationId, runner: string, info: RemoteInfo, folder?: string): FolderAccess {
        const scope = this.#app.runnerScope(id);

        return remoteAccess(
            folder === undefined
                ? this.#app.runners.env(runner, this.#app.cwdOf(id), scope)
                : this.#app.runners.env(runner, folder, { ...scope, folder }),
            info,
        );
    }

    /** Whether a folder is in a git repository. */
    inRepository(cwd: string): boolean {
        return this.#gitDir(cwd) !== undefined;
    }

    /**
     * What a conversation's folder has checked out, for its view: its repository's HEAD file, read as it is now. For a
     * session on another computer, what it said last, asked again at most every few seconds; `changed` is told when
     * the answer differs. Nothing while that computer is offline.
     */
    head(id: ConversationId, changed?: () => void): Head | undefined {
        if (this.#app.runnerOf(id) !== undefined) {
            return this.#remoteHead(id, changed);
        }

        const gitDir = this.#gitDir(this.#app.cwdOf(id));

        return gitDir === undefined ? undefined : headOf(gitDir);
    }

    #remoteHead(id: ConversationId, changed?: () => void): Head | undefined {
        const known = this.#remoteHeads.get(id) ?? { head: undefined, at: 0, asking: false };

        if (known.asking || Date.now() - known.at < REMOTE_HEAD_MS) {
            return known.head;
        }

        known.asking = true;
        known.at = Date.now();
        this.#remoteHeads.delete(id);
        this.#remoteHeads.set(id, known);

        if (this.#remoteHeads.size > REMOTE_HEADS_KEPT) {
            this.#remoteHeads.delete(this.#remoteHeads.keys().next().value!);
        }

        const runner = this.#app.runnerOf(id)!;
        const ask = this.#app.runners.link(runner).online
            ? this.#access(id).then((access) =>
                  headIn(this.#app.cwdOf(id), access, REMOTE_HEAD_TIMEOUT_MS),
              )
            : Promise.resolve(undefined);

        void ask
            // Offline, or not answering: no branch to show.
            .catch(() => undefined)
            .then((head) => {
                const before = JSON.stringify(known.head);

                known.head = head;
                known.asking = false;
                known.at = Date.now();

                if (JSON.stringify(head) !== before) {
                    changed?.();
                }
            });

        return known.head;
    }

    /** The branches of a session's repository, for the branch sheet: for people who can steer, as Changes is. */
    async branches(id: ConversationId, user: User): Promise<Branches> {
        this.#app.requireSteer(user, id);
        this.#app.requireReach(user, id);
        this.requireLocal(id);

        const cwd = this.#app.cwdOf(id);
        const access = await this.#access(id);
        const notInRepository = () =>
            new HttpError(404, "This session's folder is not in a git repository.");

        // Here the repository is found on disk; on another computer git says, in the same round trip.
        if (access === localAccess && this.#gitDir(cwd) === undefined) {
            throw notInRepository();
        }

        return branchesIn(cwd, access).catch((error: unknown) => {
            if (error instanceof GitError && /not a git repository/i.test(error.message)) {
                throw notInRepository();
            }

            throw new HttpError(409, describe(error));
        });
    }

    /**
     * Switch a session's folder to another branch: one there already, a new one from what is checked out (`create`),
     * or a new one following a remote branch (`track`). It changes the files under Pi, so as with moving the session to
     * another folder it takes the right to drive, someone not invited to one session only, and Pi not working; Pi is
     * told with its next message.
     */
    async switchBranch(
        id: ConversationId,
        user: User,
        request: { name?: unknown; create?: unknown; track?: unknown },
    ): Promise<{ branch: string }> {
        const app = this.#app;

        app.requireSteer(user, id);
        this.requireLocal(id);

        // A branch changes what the whole folder holds: only who may start sessions on this computer may switch it.
        if (!app.policy.mayStartThere(user, String(id))) {
            throw new HttpError(
                403,
                `Only people who may start sessions on ${app.policy.called(user, app.runnerOf(id) ?? THIS_SERVER)} can switch its branch.`,
            );
        }

        await this.#app.requireDriver(id, user);

        const track = typeof request.track === "string" ? request.track : undefined;
        const name =
            typeof request.name === "string" ? request.name.trim() : track && localName(track);
        const runner = this.#app.runnerOf(id);
        const cwd = this.#app.cwdOf(id);
        const access = await this.#access(id);
        // Both at once: on another computer each is a round trip.
        const [remote, valid] = await Promise.all([
            track === undefined ? true : isRemoteBranch(cwd, track, access),
            name ? validBranchName(cwd, name, access) : false,
        ]).catch(unreachable);

        if (!remote) {
            throw new HttpError(400, `${track} is not a remote branch here.`);
        }

        if (!name || !valid) {
            throw new HttpError(400, `${name ? `“${name}”` : "That"} cannot be a branch name.`);
        }

        const idle = () => {
            if (this.#app.isBusy(id)) {
                throw new HttpError(
                    409,
                    "Pi is working here: wait for it, or stop it, before switching branches.",
                );
            }
        };

        idle();

        const before = this.head(id);

        // The checks above read the repository, there on a runner: the branch switches only for who still drives it,
        // with Pi still not working and the session still in the folder that was read, checked again right before git
        // switches it, after the filter checks that read the repository too.
        this.#app.recheck(id, user);
        await switchBranch(
            cwd,
            {
                name,
                create: request.create === true,
                ...(track ? { track } : {}),
            },
            access,
            () => {
                this.#app.recheck(id, user);
                idle();
                this.#sameFolder(id, cwd, runner, "switching branches");
            },
        ).catch((error: unknown) => {
            if (error instanceof HttpError) {
                throw error;
            }

            throw new HttpError(409, describe(error));
        });

        // The top bar shows it now, without waiting for the next look.
        const known = this.#remoteHeads.get(id);

        if (known !== undefined) {
            known.head = { branch: name };
            known.at = Date.now();
        }

        const from = before !== undefined && "branch" in before ? ` from ${before.branch}` : "";
        const what =
            request.create === true || track !== undefined
                ? `made the branch ${name}${track ? `, following ${track},` : ""} and switched to it${from}`
                : `switched the branch${from} to ${name}`;

        // Tell the others only after Pi has its note about the switch.
        await this.#app.commands.note(id, user, what);
        await this.#app.collab.activity(id, user, what);

        return { branch: name };
    }

    /**
     * A folder to work in, as its real path, links followed: a 404 when it is not there, so the folder picker can offer
     * to make it. A session is saved by this path, and judged by it (`access.ts` `inFolder`), as a runner's is
     * (`runners.ts` `checkFolder`): one started through a link counts as in the folder it works in, not in the link's.
     */
    checkDirectory(path: string): string {
        if (this.#app.workspaceScheme(path.trim()) !== undefined) {
            throw new HttpError(
                400,
                "Use the registered workspace resolver for remote workspace URIs.",
            );
        }

        const absolute = resolve(expandFolder(path.trim() === "" ? "~" : path.trim()));
        let found;

        try {
            found = statSync(absolute);
        } catch (error) {
            const code = (error as NodeJS.ErrnoException).code;

            if (code === "ENOTDIR") {
                throw new HttpError(400, `${absolute} is inside a file, not a folder.`);
            }

            if (code === "ELOOP") {
                throw new HttpError(400, `${absolute} is a link to nothing.`);
            }

            if (code !== "ENOENT") {
                throw new HttpError(400, `Could not open ${absolute}: ${describe(error)}`);
            }

            // Not there, unless it is a link to nowhere: that cannot be made a folder either.
            throw lstatSync(absolute, { throwIfNoEntry: false }) === undefined
                ? new HttpError(404, `${absolute} isn't there.`)
                : new HttpError(400, `${absolute} is a link to nothing.`);
        }

        if (!found.isDirectory()) {
            throw new HttpError(400, `${absolute} is a file, not a folder.`);
        }

        // The resolver the folders given are saved with (`access-changes.ts` `giveFolders`), so the two compare.
        try {
            return realpathSync.native(absolute);
        } catch {
            return absolute;
        }
    }

    /**
     * Make a folder to start a session in or move one to, with any folders missing above it, for someone who may browse
     * folders (`/api/fs`): who can steer, and was not invited to one session. A folder already there is fine: it is the
     * one asked for. Returns its path.
     */
    makeFolder(user: User, path: string): string {
        // Making a folder is part of choosing one: whoever may browse this server's folders.
        this.#app.requireBrowse(user);

        const written = path.trim();

        if (written === "" || written.includes("\0")) {
            throw new HttpError(400, "Name the folder to make.");
        }

        const expanded = expandFolder(written);

        if (!isAbsolute(expanded)) {
            throw new HttpError(
                400,
                "Give the folder's whole path, from / or ~ (or a drive, as D:\\).",
            );
        }

        const absolute = resolve(expanded);

        // Someone given folders makes new ones inside them only (`access.ts` `mayUseFolder`).
        if (!this.#app.policy.mayUseFolder(user, THIS_SERVER, realInside(absolute))) {
            throw new HttpError(
                403,
                "You were not given this folder. Make new folders inside the ones you were given.",
            );
        }

        try {
            mkdirSync(absolute, { recursive: true });
        } catch (error) {
            const code = (error as NodeJS.ErrnoException).code;

            // A file in the way, or a link that leads nowhere (or in a loop): the path cannot be a folder.
            throw new HttpError(
                409,
                code === "EEXIST" || code === "ENOTDIR"
                    ? `${absolute} is a file, or inside one.`
                    : code === "ENOENT" || code === "ELOOP"
                      ? `${absolute} is a broken link, or inside one.`
                      : `Could not make ${absolute}: ${describe(error)}`,
            );
        }

        // Made, or a folder already: either way it must be a folder now.
        return this.checkDirectory(absolute);
    }

    /** A path as a conversation means it: absolute, `~/…`, or relative to the conversation's working directory. */
    /**
     * Show a path in a file manager (the owner only; the route checks): this machine's for a session here, and for a
     * session on another computer, that computer's, through its runner. Nothing opens on this machine for a path there.
     */
    async reveal(user: User, id: ConversationId, path: string): Promise<void> {
        const runner = this.#app.runnerOf(id);

        if (runner === undefined) {
            // The same bound as every file read through a session (`conversationFile`): today only the owner comes
            // here, who reads what Pi can, so it refuses nothing; it is asked so that this path has no rule of its own.
            const file = this.conversationFile(user, id, path);

            if (typeof file !== "string" && !(await matchesUpload(file))) {
                throw new HttpError(404, "File not found");
            }

            await reveal(typeof file === "string" ? file : file.path);

            return;
        }

        const { access, file, os } = await this.remoteFile(user, id, path);
        const kind = await access
            .peek(file, 0)
            .then((found) => found.kind)
            .catch((error: unknown) => {
                if (error instanceof Unreachable) {
                    throw new HttpError(409, describe(error));
                }

                throw new HttpError(404, `${file} is not there`);
            });
        const env = this.#app.runners.env(runner, this.#app.cwdOf(id), this.#app.runnerScope(id));

        await revealOn(
            this.#app.runners.name(runner),
            file,
            kind === "directory",
            os,
            async ([command, args]) => {
                const result = await env.exec(
                    [command, ...args],
                    { timeout: 5 },
                    BACKGROUND_CONTEXT,
                );

                if (!result.ok) {
                    if (result.error.code === "timeout" || result.error.code === "spawn_error") {
                        return false;
                    }

                    throw new HttpError(409, describe(result.error));
                }

                // Explorer answers 1 even when it showed the file.
                return result.value.exitCode === 0 || command === "explorer.exe";
            },
        );
    }

    conversationPath(id: ConversationId, path: string): string {
        this.requireLocal(id);

        return resolve(this.#app.cwdOf(id), expandHome(path.trim()));
    }

    #policy(id: ConversationId, unrestrictedWorkspace: boolean, given: readonly string[] = []) {
        const inherited = this.#app.sessionMeta(id)?.inheritedUploads;

        return filePolicy({
            dataDir: this.#app.dataDir,
            canonicalDataDir: this.#app.canonicalDataDir,
            managedStorage: this.#app.managedStorage,
            agentDir: getAgentDir(),
            cwd: this.#app.cwdOf(id),
            unrestrictedWorkspace,
            // The folders given to the person on this computer: they read there as in the session's own folder.
            workspaceRoots: given,
            session: String(id),
            inherited,
            content: this.#app.sessionMeta(id)?.inheritedUploadContent,
            ancestors: new Set(
                (Array.isArray(inherited) && inherited.length > 0 ? this.#lineage(id) : []).map(
                    String,
                ),
            ),
        });
    }

    /** Can this source pass on a particular upload? No owner or workspace exception. The caller verifies issuance. */
    uploadGrant(
        id: ConversationId,
    ): (ref: string, issued?: UploadContent) => Promise<UploadContent | undefined> {
        return this.#app.sessionMeta(id) === undefined
            ? async () => undefined
            : this.#policy(id, false).grant;
    }

    #requireFileSession(user: User, id: ConversationId): void {
        this.#app.requireSee(user, id);
        // A placed subagent's files are on a computer its session never shared (`PocketApp.requireReach`).
        this.#app.requireReach(user, id);
        this.requireLocal(id);

        if (this.#app.sessionMeta(this.#app.rootOf(id)) === undefined) {
            throw new HttpError(404, "No such session");
        }
    }

    #requestPolicy(user: User, id: ConversationId) {
        const policy = this.#app.policy;

        if (policy.isOwner(user) && user.sessions === undefined) {
            return undefined;
        }

        const given =
            policy.isUser(user) && user.sessions === undefined
                ? this.#app.readableFolders(user, id)
                : [];

        return this.#policy(id, given === undefined, given);
    }

    /** The same server path boundary applies to previews, downloads, the viewer and file mentions. */
    conversationFile(user: User, id: ConversationId, path: string): ReadableFile {
        this.#requireFileSession(user, id);

        if (this.#app.runnerOf(id) !== undefined) {
            // A runner's files are there. Only its server uploads go through this entry point.
            const upload = this.#uploadPath(path);

            if (upload === undefined) {
                throw new HttpError(404, "Image not found");
            }

            return this.#file(upload, this.#policy(id, false));
        }

        return this.#file(this.#localFilePath(id, path), this.#requestPolicy(user, id));
    }

    #localFilePath(id: ConversationId, path: string): string {
        // A listing returns literal names, including spaces. Read the same name that was authorized and displayed.
        return resolve(this.#app.cwdOf(id), expandHome(path));
    }

    #file(file: string, policy: ReturnType<typeof filePolicy> | undefined): ReadableFile {
        const result = policy === undefined ? file : policy.file(file);

        if (result === undefined) {
            throw new HttpError(404, "Image not found");
        }

        return result;
    }

    readableFile(user: User, id: ConversationId, path: string): ReadableFile {
        return this.conversationFile(user, id, path);
    }

    /**
     * Where a file of a session on another computer is, for a person who may read it there: a path there, in its path
     * rules, with `~` its home there. Who is in charge of that computer reads what Pi can; anyone else only what is
     * under the session's folder or a folder given to them there, links followed. Not there, or not theirs: 404. The
     * `access` it returns reads that file: for one outside the session's folder, it names the given folder it is in.
     */
    async remoteFile(
        user: User,
        id: ConversationId,
        path: string,
    ): Promise<{ access: FolderAccess; file: string; home: string; os: RemoteInfo["os"] }> {
        const runner = this.#app.runnerOf(id)!;
        const info = await this.#remoteInfo(runner);
        const { home, os } = info;
        const access = this.#accessOn(id, runner, info);
        const paths = access.path;
        const cwd = this.#app.cwdOf(id);
        const file = remotePath(paths, cwd, home, path);

        const given = this.#app.readableFolders(user, id);

        // Pi's own read access (`docs/runners.md`): whoever is in charge of that computer. Anyone else reads the
        // session's folder and the folders given to them there (`access.ts` `readableFolders`), links followed.
        if (given === undefined) {
            return { access, file, home, os };
        }

        // The runner's folder picker can resolve a path before a session may use it. Use it only to get the real
        // target for this permission check: the session scope cannot resolve ordinary files outside its folder.
        const lookup = remoteAccess(this.#app.runners.env(runner, home), info);
        const [target, root] = await Promise.all([
            lookup.realpath(file),
            access.realpath(cwd),
        ]).catch((error: unknown) => {
            if (error instanceof Unreachable) {
                throw new HttpError(409, describe(error));
            }

            throw new HttpError(404, "Not found");
        });
        const inside = (base: string) =>
            target === base ||
            target.startsWith(base.endsWith(paths.sep) ? base : base + paths.sep);

        // The grants are saved as real paths. A link that replaced a given folder grants nothing at its new target.
        const folder = inside(root) ? root : given.find(inside);

        // Keep the runner's link and Pi's sign-ins private, even if a person was given the home folder.
        if (folder === undefined || runnerSecret(paths, target, home)) {
            throw new HttpError(404, "Not found");
        }

        return {
            // Only the read of the authorized target uses the given folder. Pi keeps the original session scope.
            access: folder === root ? access : this.#accessOn(id, runner, info, folder),
            file: target,
            home,
            os,
        };
    }

    /** Normalize without a remote read, so a kept image can load while its computer is offline, also after restart. */
    #imageSource(id: ConversationId, path: string): ImageSource {
        const runner = this.#app.runnerOf(id)!;
        const info = this.#app.runners.stored(runner)?.platform;
        const paths = info?.os === "windows" ? win32 : posix;
        const cwd = this.#app.cwdOf(id);

        return { runner, cwd, file: remotePath(paths, cwd, info?.home, path) };
    }

    async #keptImage(
        user: User,
        id: ConversationId,
        source: ImageSource,
    ): Promise<string | undefined> {
        // Look in an ancestor's storage only if the current session has no copy that this person may read.
        for (const each of this.#lineage(id)) {
            const file = await this.#images.latest(
                each,
                source,
                !this.#app.policy.reachesMachine(user),
            );

            if (file !== undefined) {
                return file;
            }
        }

        return undefined;
    }

    async #copyImage(
        id: ConversationId,
        source: ImageSource,
        access: FolderAccess,
        file: string,
    ): Promise<string> {
        const [target, root] = await Promise.all([
            access.realpath(file),
            access.realpath(source.cwd),
        ]).catch((error: unknown) => {
            throw new HttpError(
                error instanceof Unreachable ? 409 : 404,
                error instanceof Unreachable ? error.message : "Image not found",
            );
        });
        const shared =
            target === root ||
            target.startsWith(root.endsWith(access.path.sep) ? root : root + access.path.sep);

        return this.#images.copy(id, source, access, shared, target);
    }

    /** Keep a successful tool write before the computer can go away, even if nobody has opened its image yet. */
    async copyRunnerImage(id: ConversationId, path: string): Promise<void> {
        if (this.#app.runnerOf(id) === undefined || !isImagePath(path)) {
            return;
        }

        const source = this.#imageSource(id, path);
        const access = await this.#access(id);

        await this.#copyImage(id, source, access, source.file);
    }

    /** The image route always serves this disk: a local file, an upload, or a checked copy from the session's computer. */
    async imageFile(
        user: User,
        id: ConversationId,
        path: string,
        uploaded = false,
    ): Promise<{ file: ReadableFile }> {
        if (uploaded || this.#app.runnerOf(id) === undefined) {
            return { file: this.conversationFile(user, id, path) };
        }

        // The session's paths belong to its computer. Only attachment callers request a server upload.
        this.#requireFileSession(user, id);

        const source = this.#imageSource(id, path);

        if (!this.#app.runners.link(source.runner).online) {
            const kept = await this.#keptImage(user, id, source);

            if (kept !== undefined) {
                return { file: kept };
            }
        }

        const { access, file } = await this.remoteFile(user, id, path);

        return { file: await this.#copyImage(id, source, access, file) };
    }

    /** Recognize server upload paths before looking at a runner's disk. The file policy must still approve the read. */
    #uploadPath(path: string): string | undefined {
        const expanded = expandHome(path);

        if (!isAbsolute(expanded)) {
            return undefined;
        }

        const file = resolve(expanded);
        const { dataDir, canonicalDataDir } = this.#app;

        return [dataDir, canonicalDataDir].some((root) =>
            file.startsWith(resolve(root, "uploads") + sep),
        )
            ? file
            : undefined;
    }

    /** This session and the sessions it was forked from, nearest first. */
    #lineage(id: ConversationId): ConversationId[] {
        const lineage = new Set([id]);

        // A removed session in between still links its fork to the sessions before it (`session-cleanup.ts`).
        for (let from = this.#app.forkedFrom(id); from !== undefined;) {
            const parent = from.id as unknown as ConversationId;

            if (
                !Number.isSafeInteger(parent) ||
                Number(parent) <= 0 ||
                lineage.has(parent) ||
                !this.#app.knownForkParent(parent)
            ) {
                return [id];
            }

            lineage.add(parent);
            from = this.#app.forkedFrom(parent);
        }

        return [...lineage];
    }

    /** File mentions prune inaccessible directories and count only visible files. */
    async fileList(id: ConversationId, user: User): Promise<FileListing> {
        this.#app.requireSteer(user, id);
        this.#app.requireReach(user, id);
        this.requireLocal(id);
        const runner = this.#app.runnerOf(id);
        // Check the platform and conversation together. Only use the scoped file environment if both pass.
        const [conversation, platform] = await Promise.allSettled([
            this.#app.conversation(id),
            runner === undefined ? undefined : this.#remoteInfo(runner),
        ]);

        if (conversation.status === "rejected") {
            throw conversation.reason;
        }

        if (platform.status === "rejected") {
            throw platform.reason;
        }

        this.#requireFileSession(user, id);
        const cwd = this.#app.cwdOf(id);

        return runner === undefined
            ? this.#files.get(cwd, localAccess, this.#requestPolicy(user, id))
            : this.#files.get(cwd, this.#accessOn(id, runner, platform.value!)).catch(unreachable);
    }

    /**
     * A file or folder for the viewer, as a person who can steer may load it through the session (`conversationFile`):
     * its text, or that it is an image, a folder's entries, or binary.
     */
    async viewFile(
        id: ConversationId,
        user: User,
        path: string,
    ): Promise<{ path: string; display: string; uploaded?: true } & FileView> {
        this.#app.requireSteer(user, id);
        await this.#app.conversation(id);

        try {
            this.#requireFileSession(user, id);
            // A session on another computer: its files are there, but for its uploads, kept here.
            const runner = this.#app.runnerOf(id);
            const upload = runner === undefined ? undefined : this.#uploadPath(path);

            if (runner !== undefined && upload === undefined) {
                const source = this.#imageSource(id, path);

                if (!this.#app.runners.link(source.runner).online) {
                    const kept = await this.#keptImage(user, id, source);

                    if (kept !== undefined) {
                        return {
                            path: source.file,
                            display: path,
                            ...(await viewFile(kept)),
                        };
                    }
                }

                // Resolve the allowed target before reading bytes or listing entries on the computer.
                const remote = await this.remoteFile(user, id, path);

                return {
                    path: remote.file,
                    display: remoteDisplay(
                        remote.file,
                        this.#app.cwdOf(id),
                        remote.home,
                        remote.access,
                    ),
                    ...(await viewFile(remote.file, remote.access)),
                };
            }

            const policy =
                runner === undefined ? this.#requestPolicy(user, id) : this.#policy(id, false);
            const file = this.#file(upload ?? this.#localFilePath(id, path), policy);
            const name = typeof file === "string" ? file : file.path;

            return {
                path: name,
                display: displayPath(name, this.#app.cwdOf(id)),
                ...(upload === undefined ? {} : { uploaded: true }),
                ...(await viewFile(file, localAccess, policy?.allow)),
            };
        } catch (error) {
            if (error instanceof Unreachable) {
                throw new HttpError(409, describe(error));
            }

            if (error instanceof HttpError && error.status !== 404) {
                throw error;
            }

            if (error instanceof HttpError || (error as NodeJS.ErrnoException).code === "ENOENT") {
                throw new HttpError(404, `${path} is not there.`);
            }

            throw new HttpError(409, describe(error));
        }
    }

    /**
     * Undo the uncommitted changes to one file of a session's repository. It changes files under Pi, so it takes the
     * right to drive and waits until Pi is not working; Pi is told, with its next message.
     */
    async revertChange(id: ConversationId, user: User, path: string): Promise<void> {
        this.#app.requireSee(user, id);
        this.requireLocal(id);
        await this.#app.requireDriver(id, user);

        const idle = () => {
            if (this.#app.isBusy(id)) {
                throw new HttpError(
                    409,
                    "Pi is working here: wait for it, or stop it, before undoing a file.",
                );
            }
        };

        idle();

        const runner = this.#app.runnerOf(id);
        const cwd = this.#app.cwdOf(id);
        const access = await this.#access(id);

        // Still theirs to drive, with Pi not working and the session still in that folder, when the file is undone:
        // checked again after `revertFile` reads the repository, right before it changes the file.
        this.#app.recheck(id, user);

        const kind = await revertFile(
            cwd,
            path,
            this.#app.readableFolders(user, id) !== undefined,
            access,
            () => {
                this.#app.recheck(id, user);
                idle();
                this.#sameFolder(id, cwd, runner, "undoing a file");
            },
        ).catch((error: unknown) => {
            if (error instanceof HttpError) {
                throw error;
            }

            throw new HttpError(409, describe(error));
        });
        const what =
            kind === "new" || kind === "added"
                ? `deleted ${path}, which was new since the last commit`
                : `undid the uncommitted changes to ${path}`;

        this.#forgetChanges(id);
        // Tell the others only after Pi has its note about the change.
        await this.#app.commands.note(id, user, what);
        await this.#app.collab.activity(id, user, what);
    }

    /** What changed in a session's folder: Pi's edits, and the uncommitted changes of its git repository. */
    async changes(id: ConversationId, user: User): Promise<Changes> {
        this.#app.requireSteer(user, id);
        this.#app.requireReach(user, id);
        this.requireLocal(id);

        // Who is not in charge of this computer only sees the changes in the session's folder (`conversationFile`).
        const onlyHere = this.#app.readableFolders(user, id) !== undefined;
        const key = `${id}:${onlyHere}`;
        const underWay = this.#changesUnderWay.get(key);

        if (underWay !== undefined) {
            return underWay;
        }

        const cwd = this.#app.cwdOf(id);
        const pending = (async () => {
            const access = await this.#access(id);
            const [snapshot, entries] = await Promise.all([
                this.#repoChanges(id, cwd, onlyHere, access),
                this.#editEntries(id),
            ]);

            return attachPiEdits(snapshot, cwd, entries, access, onlyHere);
        })()
            .catch(unreachable)
            .finally(() => {
                if (this.#changesUnderWay.get(key) === pending) {
                    this.#changesUnderWay.delete(key);
                }
            });

        this.#changesUnderWay.set(key, pending);

        return pending;
    }

    /** One repository look shared by the sessions in the same folder on the same computer. */
    #repoChanges(
        id: ConversationId,
        cwd: string,
        onlyHere: boolean,
        access: FolderAccess,
    ): Promise<RepoChanges | undefined> {
        // The same path on another computer is another folder, and there a look is shared only by the sessions with the
        // same permission (`access.id`): each permission reads with its own grant, which another must not borrow.
        const key = `${access.id}\0${cwd}\0${onlyHere}`;
        const underWay = this.#repoChangesUnderWay.get(key);

        if (underWay !== undefined) {
            return underWay;
        }

        let pending: Promise<RepoChanges | undefined> | undefined;

        const release = () => {
            if (pending !== undefined && this.#repoChangesUnderWay.get(key) === pending) {
                this.#repoChangesUnderWay.delete(key);
            }
        };

        // Close coalescing before HEAD/status reads so later requests never join a stale snapshot.
        pending = repoChangesIn(cwd, onlyHere, release, access).finally(release);
        this.#repoChangesUnderWay.set(key, pending);

        return pending;
    }

    /** A local snapshot can be brought up to date from completed calls in this session. No path comes from the client. */
    async changesForResults(
        id: ConversationId,
        user: User,
        body: {
            cwd?: unknown;
            repo?: { root?: unknown; branch?: unknown; head?: unknown } | null;
            results?: unknown;
        },
    ): Promise<ChangesDelta | null> {
        this.#app.requireSteer(user, id);
        this.#app.requireReach(user, id);
        this.requireLocal(id);

        const { repo, results } = body;
        const validId = (value: unknown): value is number =>
            typeof value === "number" && Number.isSafeInteger(value) && value > 0;

        if (
            typeof body.cwd !== "string" ||
            typeof repo?.root !== "string" ||
            typeof repo.branch !== "string" ||
            typeof repo.head !== "string" ||
            !Array.isArray(results) ||
            results.length === 0 ||
            results.length > MAX_CHANGE_RESULTS ||
            !results.every(
                (ref: { caller?: unknown; result?: unknown } | null) =>
                    validId(ref?.caller) && validId(ref?.result),
            )
        ) {
            throw new HttpError(
                400,
                "Send the Changes snapshot's base and a batch of saved tool results.",
            );
        }

        const cwd = this.#app.cwdOf(id);
        const onlyHere = this.#app.readableFolders(user, id) !== undefined;
        const stillLocal = () =>
            this.#app.runnerOf(id) === undefined && this.#app.cwdOf(id) === cwd;

        if (body.cwd !== cwd || !stillLocal()) {
            return null;
        }

        const entry = (entryId: number) => this.#app.transcripts.visibleEntry(id, entryId);
        const edits = await Promise.all(
            (results as { caller: number; result: number }[]).map(async (ref) => {
                const [call, reply] = await Promise.all([entry(ref.caller), entry(ref.result)]);

                if (
                    call === undefined ||
                    reply === undefined ||
                    call.conversationId !== id ||
                    reply.conversationId !== id
                ) {
                    return { paths: [], reconcile: true, entryId: ref.caller };
                }

                const caller = projectEntry(call);
                const result = projectEntry(reply);
                const edit = caller && result && savedChange(caller, result);

                return { ...(edit ?? { paths: [], reconcile: true }), entryId: ref.caller };
            }),
        );
        const delta = await changesFromSaved(
            cwd,
            { root: repo.root, branch: repo.branch, head: repo.head },
            edits,
            onlyHere,
        );

        this.#app.requireSteer(user, id);
        this.#app.requireReach(user, id);

        return stillLocal() && (this.#app.readableFolders(user, id) !== undefined) === onlyHere
            ? delta
            : null;
    }

    /** A session's history as far as Changes reads it, oldest first, read from storage since the last look. */
    async #editEntries(id: ConversationId): Promise<ClientEntry[]> {
        const read = await this.#app.transcripts.entriesAfter(
            id,
            this.#edits.get(id)?.last ?? 0,
            false,
        );
        // Another look may have read some of them meanwhile: keep each entry once, in order.
        const known = this.#edits.get(id) ?? { last: 0, entries: [] };
        const added = read.entries.flatMap((entry) => {
            const facts = entry.id > known.last ? editFacts(entry) : undefined;

            return facts === undefined ? [] : [facts];
        });
        const next = {
            last: Math.max(known.last, read.last),
            entries: added.length === 0 ? known.entries : [...known.entries, ...added],
        };

        this.#edits.delete(id);
        this.#edits.set(id, next);

        if (this.#edits.size > EDITS_KEPT) {
            this.#edits.delete(this.#edits.keys().next().value!);
        }

        return next.entries;
    }

    /** Looks under way began before a file was undone: one asked from now on looks again. */
    #forgetChanges(id: ConversationId): void {
        this.#changesUnderWay.delete(`${id}:true`);
        this.#changesUnderWay.delete(`${id}:false`);
        this.#repoChangesUnderWay.clear();
    }

    /** The diff of one changed file in a session's repository. */
    async changeDiff(id: ConversationId, user: User, path: string): Promise<string> {
        this.#app.requireSteer(user, id);
        this.#app.requireReach(user, id);
        this.requireLocal(id);

        const access = await this.#access(id);

        try {
            const onlyHere = this.#app.readableFolders(user, id) !== undefined;

            return await diffOf(this.#app.cwdOf(id), path, onlyHere, access);
        } catch (error) {
            throw new HttpError(error instanceof Unreachable ? 409 : 404, describe(error));
        }
    }

    uploadDirectory(id: ConversationId): string {
        return uploadDirectory(this.#app, id);
    }
}
