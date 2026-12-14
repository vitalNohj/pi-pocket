/**
 * Sessions as people start and change them (`Commands` hands these on): a new session in a folder or a git worktree of
 * its own, one of Pi's terminal sessions continued here, a rename or an archive, and a session's worktree removed. Also
 * the model a new session starts with.
 */
import {
    existsSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    renameSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { clampThinkingLevel, type ModelThinkingLevel } from "@earendil-works/pi-ai";
import type { ConversationId, ModelRef, Tx } from "@earendil-works/pi-durable";
import type { PocketApp } from "../app.ts";
import { liveBackgroundTaskState } from "../background.ts";
import type { User } from "../config.ts";
import { DeletedDoc, type SessionMeta, SessionsDoc } from "../docs.ts";
import { describe, HttpError, optionalFlag, optionalText } from "../errors.ts";
import { homePath } from "../paths.ts";
import { writePiSession } from "../pi-sessions.ts";
import { globalModelSettings, projectModelDefault, rememberedLevel } from "../project-model.ts";
import {
    createWorktree,
    discardHalfMade,
    discardWorktree,
    inWorktree,
    removeWorktree,
    sourceFolders,
    type Worktree,
    worktreeIsUnregistered,
    worktreeLeftovers,
} from "../worktrees.ts";
import { randomUUID } from "node:crypto";
import { addAbortListener } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { withAbortSignal } from "@earendil-works/chord/context";
import { AgentDoc, configure as configureAgent, type EntryId } from "@earendil-works/pi-durable";
import { realFolder } from "../runner-link/folders.ts";
import { type SessionScope } from "../runner-link/protocol.ts";
import { checkedContext } from "../admission.ts";
import type { Approved } from "../app.ts";
import { THIS_SERVER } from "../access.ts";
import { OTHER_COMPUTERS_EXTENSIONS, switched } from "../agent-computers.ts";
import { localAccess } from "../folder-access.ts";
import { clearUploads } from "../remote-context.ts";
import { keepWarmLabel } from "../keep-warm.ts";
import { readPiSession, PiSessionError, type PiSession } from "../pi-session-files.ts";
import { remoteWorktrees } from "../worktrees.ts";

const context = BACKGROUND_CONTEXT;

export const MAX_TITLE = 120;
/** A title as stored: one line, so it cannot pass for more lines where it is quoted (PiP's lists, reports). */
export const oneLine = (title: string): string =>
    title.replace(/\s+/g, " ").trim().slice(0, MAX_TITLE);

/** Where a new session works: a folder, and the worktree it is in when the session has one of its own. */
export type Place = { cwd: string; worktree?: Worktree; skipped: string[] };

/** The worktree seen by a cleanup plan, on the computer it inspected. */
export type WorktreeTarget = { worktree: Worktree; runner: string | undefined };

/**
 * The switch for work on other computers (`Commands.otherComputers`) has something to switch: Subagents or Agent Teams
 * is on (each brings its own part of it).
 */
export function requireOtherComputersOffered(app: PocketApp): void {
    const installed = app.loader.extensionNames();

    if (!OTHER_COMPUTERS_EXTENSIONS.some((name) => installed.includes(name))) {
        throw new HttpError(409, "Subagents and Agent Teams are turned off in Extensions.");
    }
}

export class SessionCommands {
    readonly #app: PocketApp;
    /** Worktrees that Remove worktree takes away now. */
    readonly #removing: { tree: Worktree; runner: string | undefined }[] = [];
    /** Who waits for a removal in `#removing` to end (`whileRemoving` with `again`). */
    readonly #removalEnded: (() => void)[] = [];
    /** The removals in `#removing`, as they run: a stop waits for them (`removalsSettled`). */
    readonly #inFlight = new Set<Promise<unknown>>();
    /** A conversation must not build its execution environment for the folder Git is removing. */
    readonly #worktreeMoves = new Map<
        ConversationId,
        { from: string; to: string; saved: Promise<boolean> }
    >();
    #stopping = false;
    /** Folders that a session without a worktree of its own is being made in now (`inPlace`). */
    readonly #placing: { cwd: string; runner: string | undefined }[] = [];
    /** Folders that a session moves to now (`whileMoving`), on its computer, until its move is committed. */
    readonly #moving: { cwd: string; runner: string | undefined }[] = [];
    /** Who waits for a move in `#moving` to end (`whileRemoving`). */
    readonly #moveEnded: (() => void)[] = [];

    /**
     * Start a session whose tools run on computer `runner` (`runners.ts`), in a folder there; home without one. Only
     * the linker and granted people: everything runs as that computer's user. It runs with `App.remoteExtensions` only,
     * so nothing in it works on this server's disk.
     */
    async #createRemote(
        user: User,
        runner: string,
        request: { cwd?: string; worktree?: unknown },
        title: string | undefined,
        extraFolders: unknown,
        elsewhere: boolean,
        signal?: AbortSignal,
    ): Promise<{ id: ConversationId }> {
        const app = this.#app;

        // The linker and granted people run commands as this computer's user.
        app.runners.require(runner);
        app.policy.requireStart(user, runner);

        const cwd = await app.runners.checkFolder(runner, optionalText(request.cwd, "cwd") ?? "~");

        // The server decides (`access.ts` `folder`): a folder given to them, approved by their code or who is in charge.
        const extras = await app.approveExtraFolders(user, runner, extraFolders, signal);
        const approved = await app.approveStart(user, cwd, signal, runner);

        const runnerPermission = randomUUID();

        const initial = this.defaultModel();
        const label = title ?? `${basename(cwd) || cwd} on ${app.runners.name(runner)}`;

        return this.inPlace(
            cwd,
            request.worktree === true,
            label,
            async (place) => {
                const conversation = await app.harness.createConversation(
                    {
                        ownership: { kind: "ownerless" },
                        agent: {
                            cwd: place.cwd,
                            ...(initial.model === undefined ? {} : { model: initial.model }),
                            ...(initial.thinkingLevel === undefined
                                ? {}
                                : { thinkingLevel: initial.thinkingLevel }),
                        },
                        init: async (tx, id) => {
                            // This initializer only adds the new session's record.
                            const sessions = await tx.doc(SessionsDoc);
                            // When its record is written, not when the request came: a worktree is made between the
                            // two, and "Current sessions" and "New sessions" (`access.ts` `seesFolder`) go by this time.
                            const now = Date.now();

                            (await tx.doc(AgentDoc, id)).extensions = switched(
                                app.remoteExtensions(),
                                elsewhere,
                            );
                            sessions.items[String(id)] = {
                                cwd: place.cwd,
                                createdAt: now,
                                updatedAt: now,
                                createdBy: user.id,
                                runner,
                                runnerPermission,
                                title: label,
                                ...(extras.folders.length === 0
                                    ? {}
                                    : { extraFolders: extras.folders }),
                                ...(place.worktree === undefined
                                    ? {}
                                    : { worktree: place.worktree }),
                            };
                        },
                    },
                    // Unchosen, or the folder taken back, while the worktree was made: no session is saved.
                    checkedContext(context, () => {
                        approved.check();
                        extras.check();
                    }),
                );

                approved.keep(conversation.id, cwd);
                void app.commands.recordRepo(conversation.id, place.cwd);

                return { id: conversation.id };
            },
            { runner, scope: { id: runnerPermission, folder: cwd } },
        );
    }

    constructor(app: PocketApp) {
        this.#app = app;
    }

    /** Start a session in a folder; with `worktree`, in a git worktree of its own made from that folder. */
    async createSession(
        user: User,
        request: { cwd?: string; title?: string; worktree?: unknown; runner?: unknown },
        {
            projectDefaults = true,
            model,
            thinkingLevel,
            init,
            extraFolders,
            otherComputers,
            signal,
        }: {
            projectDefaults?: boolean;
            /** Folder grants supplied by a person in New session, never by a tool. */
            extraFolders?: unknown;
            /** The session's switch for work on other computers (`otherComputers`): a person's, never a tool's. */
            otherComputers?: unknown;
            /** A model the caller already checked: it replaces the default, in the commit that makes the session. */
            model?: ModelRef;
            thinkingLevel?: ModelThinkingLevel;
            /** Runs in the commit that makes the session, after its entry is written. */
            init?: (tx: Tx, id: ConversationId) => Promise<void>;
            /** Ends the wait for the computer's answer, when the session goes to another computer. */
            signal?: AbortSignal;
        } = {},
    ): Promise<{ id: ConversationId }> {
        const app = this.#app;
        // Each computer's own `requireStart` decides who starts a session on it: here below, `#createRemote` there.
        const given = optionalText(request.title, "title");
        const title = (given === undefined ? undefined : oneLine(given)) || undefined;
        const runner = optionalText(request.runner, "runner");

        const elsewhere = optionalFlag(otherComputers, "otherComputers") === true;

        if (elsewhere) {
            requireOtherComputersOffered(app);
        }

        if (runner !== undefined) {
            return this.#createRemote(
                user,
                runner,
                request,
                title,
                extraFolders,
                elsewhere,
                signal,
            );
        }

        // Starting a session here: whoever the owner chose for this server, and steers.
        app.policy.requireStart(user, THIS_SERVER);
        const requested = optionalText(request.cwd, "cwd") ?? app.defaultCwd;

        app.requireWorkspaceOwner(user, requested);
        const remote = app.workspaceScheme(requested) !== undefined;

        if (remote && request.worktree === true) {
            throw new HttpError(400, "Remote workspaces do not support worktrees.");
        }

        const folder = await app.resolveCwd(requested);
        const extras = await app.approveExtraFolders(user, undefined, extraFolders, signal);

        // A folder here needs an approval unless the policy says it does not (`access.ts` `folder`). A workspace URI is
        // the owner's alone, who needs none.
        const approved = remote ? undefined : await app.approveStart(user, folder, signal);

        return this.inPlace(
            folder,
            request.worktree === true,
            title ?? basename(folder),
            async ({ cwd, worktree }) => {
                // An internal caller about to apply a person's explicit model keeps its previous starting pair.
                const initial = this.defaultModel(
                    undefined,
                    projectDefaults && model === undefined && !remote ? cwd : undefined,
                );
                const conversation = await app.harness.createConversation(
                    {
                        ownership: { kind: "ownerless" },
                        agent: {
                            cwd,
                            ...(model !== undefined
                                ? { model }
                                : initial.model === undefined
                                  ? {}
                                  : { model: initial.model }),
                            ...(thinkingLevel !== undefined
                                ? { thinkingLevel }
                                : initial.thinkingLevel === undefined
                                  ? {}
                                  : { thinkingLevel: initial.thinkingLevel }),
                        },
                        init: async (tx, id) => {
                            // This initializer only adds the new session's record.
                            const sessions = await tx.doc(SessionsDoc);
                            // When its record is written, not when the request came: a worktree is made between the
                            // two, and "Current sessions" and "New sessions" (`access.ts` `seesFolder`) go by this time.
                            const now = Date.now();

                            sessions.items[String(id)] = {
                                cwd,
                                createdAt: now,
                                updatedAt: now,
                                createdBy: user.id,
                                ...(extras.folders.length === 0
                                    ? {}
                                    : { extraFolders: extras.folders }),
                                ...(title === undefined ? {} : { title }),
                                ...(worktree === undefined ? {} : { worktree }),
                            };

                            if (elsewhere) {
                                (await tx.doc(AgentDoc, id)).extensions = switched(undefined, true);
                            }

                            await init?.(tx, id);

                            // A change after this last check counts as made after the session: the policy is read live
                            // at every later action, and Stop asking reaches new sessions only.
                            approved?.check();
                            extras.check();
                        },
                    },
                    // Unchosen, or the folder taken back, while the approval or the worktree waited: nothing is saved.
                    checkedContext(context, () => {
                        approved?.check();
                        extras.check();
                    }),
                );

                approved?.keep(conversation.id, folder);
                void app.commands.recordRepo(conversation.id, cwd);

                return { id: conversation.id };
            },
        );
    }

    /**
     * Continue one of Pi's sessions from the terminal here: a new session with its history, in its folder, with its model
     * when that one is signed in here (`pi-sessions.ts`). Local files are for whoever is in charge of this server;
     * a runner's files need its grant.
     */
    async continuePiSession(
        user: User,
        path: string,
        { runner, signal }: { runner?: string; signal?: AbortSignal } = {},
    ): Promise<{ id: ConversationId; notes?: string[] }> {
        const app = this.#app;
        let session: PiSession;
        let cwd: string;
        let runnerPermission: string | undefined;
        // The companion files beside a Pi file on a linked computer, by suffix: their bytes, read before it opens.
        const fetched = new Map<string, Uint8Array>();

        let approved: Approved | undefined;

        if (runner !== undefined) {
            app.runners.require(runner);
            app.policy.requireStart(user, runner);

            const info = (await app.piSessions.list(user, "", runner)).sessions.find(
                (each) => each.path === path,
            );

            if (info === undefined) {
                throw new HttpError(404, `Pi has no such session on ${app.runners.name(runner)}.`);
            }

            try {
                cwd = await app.runners.checkFolder(runner, info.cwd);
            } catch (error) {
                if (error instanceof HttpError && error.status === 409) {
                    throw error;
                }

                throw new HttpError(
                    400,
                    `The folder this Pi session worked in is not there anymore on ${app.runners.name(runner)}: ${info.cwd}`,
                );
            }

            // As a new session in the Pi session's folder: one given to them, approved by their code or who is in
            // charge (`access.ts` `folder`). Only then does the computer let the session read Pi's file.
            approved = await app.approveStart(user, cwd, signal, runner);
            runnerPermission = randomUUID();
            const link = app.runners.link(runner);
            const opened = await link.piSessions(
                {
                    op: "open",
                    path,
                    session: runnerPermission,
                    folder: cwd,
                    companions: app.piSessions.companionSuffixes(),
                },
                signal,
            );

            if (opened.path === undefined) {
                throw new HttpError(409, "The computer did not return the Pi session file.");
            }

            const env = app.runners.env(runner, cwd, { id: runnerPermission, folder: cwd });
            const text = await env.readTextFile(
                opened.path,
                signal === undefined ? context : withAbortSignal(signal, context),
            );

            if (!text.ok) {
                throw new HttpError(400, text.error.message);
            }

            try {
                session = readPiSession(text.value);
            } catch (error) {
                if (error instanceof PiSessionError) {
                    throw new HttpError(400, error.message);
                }

                throw error;
            }

            // Each companion the computer found and allowed, copied here: extensions read it as they do one beside a
            // Pi file on this server. One that cannot be read stays behind; the session still opens.
            for (const file of opened.companions ?? []) {
                const suffix = app.piSessions
                    .companionSuffixes()
                    .find((each) => file === `${opened.path}${each}`);

                if (suffix === undefined) {
                    continue;
                }

                const bytes = await env.readBinaryFile(
                    file,
                    signal === undefined ? context : withAbortSignal(signal, context),
                );

                if (!bytes.ok) {
                    app.log(
                        `Pi session companion ${suffix} on ${app.runners.name(runner)}: ${bytes.error.message}`,
                    );
                    continue;
                }

                fetched.set(suffix, bytes.value);
            }

            signal?.throwIfAborted();
        } else {
            session = await app.piSessions.read(user, path);

            try {
                cwd = app.workspace.checkDirectory(session.cwd);
            } catch {
                throw new HttpError(
                    400,
                    `The folder this Pi session worked in is not there anymore: ${session.cwd}`,
                );
            }

            approved = await app.approveStart(user, cwd, signal);
        }

        const start = this.defaultModel(session);
        const title = session.title.slice(0, MAX_TITLE);
        let copies = new Map<EntryId, string>();
        const conversation = await app.harness.createConversation(
            {
                ownership: { kind: "ownerless" },
                agent: {
                    cwd,
                    ...(start.model === undefined ? {} : { model: start.model }),
                    ...(start.thinkingLevel === undefined
                        ? {}
                        : { thinkingLevel: start.thinkingLevel }),
                },
                init: async (tx, id) => {
                    if (runner !== undefined) {
                        (await tx.doc(AgentDoc, id)).extensions = app.remoteExtensions();
                    }

                    // This initializer only adds the new session's record, with the time it is written.
                    const now = Date.now();

                    (await tx.doc(SessionsDoc)).items[String(id)] = {
                        cwd,
                        title,
                        createdAt: now,
                        updatedAt: now,
                        createdBy: user.id,
                        fromPi: { session: session.id, count: session.count },
                        ...(runner === undefined ? {} : { runner, runnerPermission }),
                    };
                    copies = await writePiSession(tx, id, session, {
                        session: session.id,
                        title: session.title,
                        file: path,
                    });
                },
            },
            approved === undefined ? context : checkedContext(context, approved.check),
        );
        // What extensions keep beside Pi's file comes along, before the person opens the session: from beside the file
        // here, or the copies of those beside it on the linked computer.
        const notes =
            runner === undefined
                ? await app.piSessions.carryCompanions(path, conversation.id, copies, context)
                : await this.#carryFetched(path, conversation.id, copies, fetched);

        approved?.keep(conversation.id, cwd);
        void app.commands.recordRepo(conversation.id, cwd);

        return { id: conversation.id, ...(notes.length === 0 ? {} : { notes }) };
    }

    /**
     * Give companions the files fetched from beside a Pi file on a linked computer: as copies in a private folder here,
     * removed once they are done, so an extension reads them as it reads one beside a Pi file on this server.
     */
    async #carryFetched(
        path: string,
        id: ConversationId,
        copies: ReadonlyMap<EntryId, string>,
        fetched: ReadonlyMap<string, Uint8Array>,
    ): Promise<string[]> {
        if (fetched.size === 0) {
            return [];
        }

        const folder = await mkdtemp(join(tmpdir(), "pi-pocket-companions-"));

        try {
            const there = new Map<string, string>();

            for (const [suffix, bytes] of fetched) {
                const copy = join(folder, `session.jsonl${suffix}`);

                await writeFile(copy, bytes, { mode: 0o600 });
                there.set(suffix, copy);
            }

            return await this.#app.piSessions.carryCompanions(path, id, copies, context, there);
        } finally {
            await rm(folder, { recursive: true, force: true }).catch(() => {});
        }
    }

    #checkWorktree(worktree: Worktree): void {
        const app = this.#app;
        const name = basename(worktree.path);
        const root = app.managedStorage.root("worktrees");

        if (
            worktree.path !== join(app.dataDir, "worktrees", name) &&
            worktree.path !== join(root, name)
        ) {
            throw new HttpError(409, "That worktree is outside the managed folder.");
        }

        app.managedStorage.folder("worktrees", name);
    }

    /**
     * Run `create` with the folder a new session works in: `cwd` itself, or, when `isolated`, the matching folder in a
     * new git worktree made from it, named after `label`. A worktree whose session `create` did not make is discarded.
     */
    async inPlace<T>(
        cwd: string,
        isolated: boolean,
        label: string,
        create: (place: Place) => Promise<T>,
        remote?: { runner: string; scope: SessionScope },
    ): Promise<T> {
        const runner = remote?.runner;
        const removing = this.#removing.some(
            (each) =>
                each.runner === runner && (runner !== undefined || inWorktree(each.tree, cwd)),
        );

        if (removing) {
            throw new HttpError(
                409,
                runner === undefined
                    ? "This worktree is being removed. Try again in another folder."
                    : "A worktree is being removed. Try again when it is done.",
            );
        }

        if (
            runner === undefined &&
            this.#app.workspaceScheme(cwd) === undefined &&
            !existsSync(cwd)
        ) {
            throw new HttpError(409, `${cwd} is not there anymore. Try again in another folder.`);
        }

        const placing = { cwd, runner };

        this.#placing.push(placing);

        try {
            if (!isolated) {
                return await create({ cwd, skipped: [] });
            }

            if (remote !== undefined) {
                const info = await this.#app.runners.link(remote.runner).infoNow();
                const access = remoteWorktrees(
                    this.#app.runners.env(remote.runner, cwd, remote.scope),
                    info,
                );
                const folder = access.path.join(
                    info.home,
                    ".pi-pocket",
                    "worktrees",
                    remote.scope.id,
                );
                const made = await createWorktree(cwd, folder, label, access);

                try {
                    return await create(made);
                } catch (error) {
                    await discardWorktree(made.worktree, access).catch((cleanup: unknown) =>
                        this.#app.log(
                            `worktree ${made.worktree.path} left behind: ${describe(cleanup)}`,
                        ),
                    );

                    throw error;
                }
            }

            return await this.#localWorktree(cwd, label, create);
        } finally {
            this.#placing.splice(this.#placing.indexOf(placing), 1);
        }
    }

    async #localWorktree<T>(
        cwd: string,
        label: string,
        create: (place: Place) => Promise<T>,
    ): Promise<T> {
        const storage = this.#app.managedStorage;
        const folder = join(await realFolder(this.#app.dataDir), "worktrees");
        let pending: { file: string; tree: Worktree } | undefined;
        let made: Place & { worktree: Worktree };

        try {
            made = await createWorktree(cwd, folder, label, {
                root: () => storage.root("worktrees"),
                adding: (worktree) => {
                    pending = { file: this.#pending(worktree), tree: worktree };
                },
                created: (worktree) => storage.recordWorktree(basename(worktree.path)),
                check: (worktree) => this.#checkWorktree(worktree),
                log: (line) => this.#app.log(line),
            });
        } catch (error) {
            const left = pending;

            if (left !== undefined && !(await worktreeLeftovers(left.tree).catch(() => true))) {
                this.#settled(left.file);
            }

            throw error;
        }

        let result: T;

        try {
            result = await create(made);
        } catch (error) {
            await discardWorktree(made.worktree, () => this.#checkWorktree(made.worktree)).then(
                () => this.#settled(pending?.file),
                (cleanup: unknown) =>
                    this.#app.log(
                        `worktree ${made.worktree.path} left behind: ${describe(cleanup)}`,
                    ),
            );

            throw error;
        }

        this.#settled(pending?.file);

        return result;
    }

    /** Where a worktree being made is recorded until its session has it, or it is undone. */
    get #pendingFolder(): string {
        return join(this.#app.dataDir, "worktree-pending");
    }

    /** Record a worktree about to be made, whole or not at all (written aside, then renamed). */
    #pending(worktree: Worktree): string {
        const name = basename(worktree.path);
        const file = join(this.#pendingFolder, `${name}.json`);
        const aside = join(this.#pendingFolder, `.${name}.tmp`);

        mkdirSync(this.#pendingFolder, { recursive: true, mode: 0o700 });
        writeFileSync(aside, JSON.stringify(worktree), { mode: 0o600, flush: true });
        renameSync(aside, file);

        return file;
    }

    #settled(file: string | undefined): void {
        if (file === undefined) {
            return;
        }

        try {
            rmSync(file, { force: true });
        } catch (error) {
            this.#app.log(`worktree record ${file} stays for the next start: ${describe(error)}`);
        }
    }

    /** Why a recorded worktree is someone's: a session has it, a removal holds it, or a session works in it. */
    async #ownerOf(worktree: Worktree): Promise<string | undefined> {
        const app = this.#app;
        const name = basename(worktree.path);
        const same = (other: Worktree | undefined) =>
            other !== undefined &&
            (basename(other.path) === name || inWorktree(other, worktree.path));

        for (const session of app.sessions()) {
            const id = session.id as unknown as ConversationId;

            if (app.runnerOf(id) !== undefined) {
                continue;
            }

            if (same(app.sessionMeta(id)?.worktree)) {
                return `session ${String(id)} has it`;
            }

            for (const each of app.conversationsOf(id)) {
                const cwd = app.cwdOf(each);

                if (app.workspaceScheme(cwd) === undefined && inWorktree(worktree, cwd)) {
                    return `session ${String(each)} works in it`;
                }
            }
        }

        const removed = (await app.harness.snapshot(DeletedDoc, context))?.items ?? {};

        for (const [id, record] of Object.entries(removed)) {
            if (same(record.worktree)) {
                return `the removal of session ${id} holds it`;
            }
        }

        return undefined;
    }

    /**
     * At start, before any work: a worktree that a stop left half made, which no session got, goes with its branch, as a
     * failed start's does. Only one with nothing that can be work goes: its branch is `pocket/<its name>` and still at
     * the commit it was made from, its folder is clean, no session has it or works in it, and no removal holds it.
     * Anything else stays as it is, and only its record goes. Each is checked as Remove worktree checks it.
     */
    async recoverWorktrees(): Promise<void> {
        const app = this.#app;
        let files: string[];

        try {
            files = readdirSync(this.#pendingFolder).filter(
                (name) => name.endsWith(".json") && !name.startsWith("."),
            );
        } catch {
            return;
        }

        for (const name of files) {
            const file = join(this.#pendingFolder, name);

            try {
                const tree = JSON.parse(readFileSync(file, "utf8")) as Partial<Worktree>;

                if (
                    typeof tree.path !== "string" ||
                    typeof tree.branch !== "string" ||
                    typeof tree.source !== "string" ||
                    typeof tree.base !== "string" ||
                    !/^[0-9a-f]{40,64}$/i.test(tree.base) ||
                    `${basename(tree.path)}.json` !== name ||
                    tree.branch !== `pocket/${basename(tree.path)}`
                ) {
                    throw new Error("The record is not one Pocket wrote.");
                }

                const worktree = tree as Worktree;

                this.#checkWorktree(worktree);
                const owner = await this.#ownerOf(worktree);
                const stays =
                    owner ?? (await discardHalfMade(worktree, () => this.#checkWorktree(worktree)));

                if (stays === undefined) {
                    app.log(`removed worktree ${worktree.path}, left half made by a stop`);
                } else if (owner === undefined) {
                    app.log(`worktree ${worktree.path} was left half made, and stays: ${stays}`);
                }

                rmSync(file, { force: true });
            } catch (error) {
                app.log(`worktree record ${name} could not be recovered: ${describe(error)}`);
            }
        }
    }

    isWorktreeInFlight(
        worktree: Worktree,
        options: { ignoreSelfRemoving?: string } = {},
    ): "removing" | "moving" | "placing" | undefined {
        // Only this server's worktrees: a removal or move on another computer is of a folder there.
        const inside = (each: { cwd: string; runner: string | undefined }) =>
            each.runner === undefined && inWorktree(worktree, each.cwd);
        let ignoredSelf = false;

        for (const { tree, runner } of this.#removing) {
            if (runner !== undefined) {
                continue;
            }

            if (
                !ignoredSelf &&
                options.ignoreSelfRemoving !== undefined &&
                tree.path === options.ignoreSelfRemoving
            ) {
                ignoredSelf = true;
                continue;
            }

            if (
                tree.path === worktree.path ||
                inWorktree(tree, worktree.path) ||
                inWorktree(tree, worktree.source) ||
                inWorktree(worktree, tree.source)
            ) {
                return "removing";
            }
        }

        if (this.#moving.some(inside)) {
            return "moving";
        }

        if (this.#placing.some(inside)) {
            return "placing";
        }

        return undefined;
    }

    /** Remove a session's worktree folder; its branch stays. One with uncommitted changes stays too, unless `force`. */
    async removeWorktree(
        id: ConversationId,
        user: User,
        force: unknown,
        options: {
            /** The worktree a cleanup plan saw, on its computer: anything else is refused. */
            expected?: WorktreeTarget;
            /** Async revalidation run inside `removeWorktree`'s per-repo lock right before the final sync check and git removal. */
            beforeRemove?: () => Promise<void>;
            /** Sync revalidation run before and inside `removeWorktree`'s per-repo lock right before `git worktree remove`. */
            check?: () => void;
            activityNote?: (worktree: Worktree, cwd: string) => string;
            /** Auto-cleanup already checks live background tasks under its own caps and budget. */
            skipBackgroundCheck?: boolean;
        } = {},
    ): Promise<void> {
        const app = this.#app;
        const { expected } = options;

        const checkTarget = (meta: SessionMeta | undefined) => {
            if (expected === undefined) {
                return;
            }

            const current = meta?.worktree;
            const target = expected.worktree;

            if (
                meta?.runner !== expected.runner ||
                current?.path !== target.path ||
                current.branch !== target.branch ||
                current.source !== target.source ||
                current.gitDir !== target.gitDir ||
                current.base !== target.base
            ) {
                throw new HttpError(409, "The session worktree changed during cleanup.");
            }
        };

        app.requireSee(user, id);
        await app.requireDriver(id, user);
        const meta = app.sessionMeta(id);

        checkTarget(meta);
        const worktree = meta?.worktree;

        if (app.workspaceScheme(app.cwdOf(id)) !== undefined) {
            throw new HttpError(400, "Remote workspaces do not support worktrees.");
        }

        if (worktree === undefined) {
            throw new HttpError(404, "This session has no worktree");
        }

        const runner = app.runnerOf(id);
        const access =
            runner === undefined
                ? localAccess
                : remoteWorktrees(
                      app.runners.env(runner, app.cwdOf(id), app.runnerScope(id)),
                      await app.runners.link(runner).infoNow(),
                  );
        const inside = async (each: ConversationId) =>
            app.runnerOf(each) === runner && (await inWorktree(worktree, app.cwdOf(each), access));

        // A session that moves there now is not listed there yet either (on another computer: any move there).
        if (
            this.#moving.some(
                (each) =>
                    each.runner === runner &&
                    (runner !== undefined || inWorktree(worktree, each.cwd)),
            )
        ) {
            throw new HttpError(409, "A session is moving into this worktree. Try again.");
        }

        const assertNoLiveBackground = async (): Promise<void> => {
            const state = await liveBackgroundTaskState(app, id);

            if (state === "live") {
                throw new HttpError(
                    409,
                    "Background tasks are still running in this session: stop them first.",
                );
            }

            if (state !== "none") {
                throw new HttpError(
                    409,
                    "Background tasks for this session could not be verified.",
                );
            }
        };

        const cwd = await this.whileRemoving(
            worktree,
            async () => {
                // Take the placement guard before these reads: no fork may enter the worktree while the runner resolves paths.
                checkTarget(app.sessionMeta(id));

                if (options.skipBackgroundCheck !== true) {
                    await assertNoLiveBackground();
                }

                if ((await Promise.all(app.busyConversations().map(inside))).some(Boolean)) {
                    throw new HttpError(409, "Pi is working in the worktree: stop it first.");
                }

                const conversations = app.conversationsByRoot();
                const sessions = app.sessions().filter((session) => session.id !== Number(id));
                const shared = await Promise.all(
                    sessions.map(async (session) => {
                        const root = session.id as unknown as ConversationId;

                        for (const each of conversations.get(root) ?? [root]) {
                            if (await inside(each)) {
                                return true;
                            }
                        }

                        return false;
                    }),
                );
                const sharing = sessions.find((_session, index) => shared[index]);

                if (sharing !== undefined) {
                    throw new HttpError(
                        409,
                        `“${sharing.title ?? "New session"}” works in this worktree too. Move it to another folder first.`,
                    );
                }

                const back = await sourceFolders(worktree, access);
                const moves: { id: ConversationId; from: string; cwd: string }[] = [];

                for (const each of app.conversationsOf(id)) {
                    const from = app.cwdOf(each);

                    if (
                        app.runnerOf(each) === runner &&
                        (await inWorktree(worktree, from, access))
                    ) {
                        moves.push({ id: each, from, cwd: await back(from) });
                    }
                }

                const moving = new Set(moves.map((move) => move.id));

                const check = () => {
                    app.recheck(id, user);
                    checkTarget(app.sessionMeta(id));

                    if (
                        app
                            .busyConversations()
                            .some(
                                (each) =>
                                    app.runnerOf(each) === runner &&
                                    (runner === undefined
                                        ? inWorktree(worktree, app.cwdOf(each))
                                        : moving.has(each)),
                            )
                    ) {
                        throw new HttpError(409, "Pi is working in the worktree: stop it first.");
                    }

                    if (runner === undefined) {
                        this.#checkWorktree(worktree);
                    }

                    options.check?.();
                };

                const beforeRemove =
                    options.skipBackgroundCheck === true
                        ? options.beforeRemove
                        : async () => {
                              await options.beforeRemove?.();
                              await assertNoLiveBackground();
                          };

                const saved = Promise.withResolvers<boolean>();
                let moved = false;

                for (const move of moves) {
                    this.#worktreeMoves.set(move.id, {
                        from: move.from,
                        to: move.cwd,
                        saved: saved.promise,
                    });
                }

                try {
                    await removeWorktree(worktree, force === true, access, check, beforeRemove);
                    const folder = await this.#forget(id, moves, checkTarget);

                    moved = true;

                    return folder;
                } finally {
                    for (const each of moving) {
                        if (this.#worktreeMoves.get(each)?.saved === saved.promise) {
                            this.#worktreeMoves.delete(each);
                        }
                    }

                    saved.resolve(moved);
                }
            },
            { runner },
        );

        await app.collab.activity(
            id,
            user,
            options.activityNote?.(worktree, cwd) ??
                `removed the worktree; the branch ${worktree.branch} stays, and Pi works in ${homePath(cwd)} again`,
        );
    }

    /** Keep the run's folder unless Git removes that exact folder and its replacement is saved. */
    /** Keep the run's folder unless Git removes that exact folder and its replacement is saved. */
    async worktreeFolderFor(
        id: ConversationId,
        cwd: string,
        signal?: AbortSignal,
    ): Promise<string> {
        let folder = cwd;

        while (true) {
            const move = this.#worktreeMoves.get(id);

            if (move?.from !== folder) {
                return folder;
            }

            let saved: boolean;

            if (signal === undefined) {
                saved = await move.saved;
            } else {
                signal.throwIfAborted();
                const stopped = Promise.withResolvers<never>();
                const listener = addAbortListener(signal, () => stopped.reject(signal.reason));

                try {
                    saved = await Promise.race([move.saved, stopped.promise]);
                } finally {
                    listener[Symbol.dispose]();
                }
            }

            if (!saved) {
                return folder;
            }

            folder = move.to;
        }
    }

    /**
     * Run `remove` as the one removal of `worktree` (Remove worktree, or a removed session's `#finish`): no session is
     * made in it meanwhile, and no other removal of it, of the worktree it was made from, or of one made from it runs at
     * the same time. A worktree made from another goes back to it: the two removals at once would leave a session in a
     * folder that is gone.
     */
    async whileRemoving<T>(
        worktree: Worktree,
        remove: () => Promise<T>,
        options: { again?: boolean; runner?: string | undefined } = {},
    ): Promise<T> {
        const { runner } = options;
        const inside = (cwd: string) => runner !== undefined || inWorktree(worktree, cwd);
        const sameComputer = (each: { runner: string | undefined }) => each.runner === runner;

        // `again`: a removed session's worktree goes even while Remove worktree takes it; git's gate puts them in turn.
        if (
            options.again !== true &&
            this.#removing.some((each) => sameComputer(each) && each.tree.path === worktree.path)
        ) {
            throw new HttpError(409, "This worktree is being removed already.");
        }

        const chained = () =>
            this.#removing.some(
                (each) =>
                    sameComputer(each) &&
                    (inside(each.tree.source) || inWorktree(each.tree, worktree.source)),
            );

        if (chained() && options.again !== true) {
            throw new HttpError(
                409,
                "A worktree made from this one, or the one it was made from, is being removed. Try again.",
            );
        }

        const stopped = () => {
            if (this.#stopping) {
                throw new HttpError(503, "The server is stopping. Try again once it is back.");
            }
        };

        stopped();

        // A removed session's worktree has no one to try again: it waits for that removal to end.
        while (chained()) {
            await new Promise<void>((resolve) => this.#removalEnded.push(resolve));
        }

        stopped();

        // The runner resolves symlinks asynchronously. Refuse concurrent folder changes on that runner rather than
        // guessing that two differently spelled paths there do not overlap. Local paths can be checked synchronously.
        if (this.#placing.some((each) => sameComputer(each) && inside(each.cwd))) {
            throw new HttpError(409, "A session is being made in this worktree. Try again.");
        }

        const removing = { tree: worktree, runner };

        this.#removing.push(removing);
        const work = (async () => {
            try {
                // No move there starts from now on (`whileMoving`); one that started lands first, and `remove` sees it.
                while (this.#moving.some((each) => sameComputer(each) && inside(each.cwd))) {
                    await new Promise<void>((resolve) => this.#moveEnded.push(resolve));
                }

                return await remove();
            } finally {
                this.#removing.splice(this.#removing.indexOf(removing), 1);

                for (const wake of this.#removalEnded.splice(0)) {
                    wake();
                }
            }
        })();

        this.#inFlight.add(work);

        try {
            return await work;
        } finally {
            this.#inFlight.delete(work);
        }
    }

    /**
     * For a stop: no removal starts from now on, and this ends when the ones in git or their commit end. A git child
     * outlives its server, and the next start would look for a removed folder before it went.
     */
    /** A stop began (`removalsSettled`): nothing that it cuts off is done. */
    get stopping(): boolean {
        return this.#stopping;
    }

    async removalsSettled(): Promise<void> {
        this.#stopping = true;
        await Promise.allSettled([...this.#inFlight]);
    }

    /**
     * Run `move`, which moves a session to `cwd` and commits it, as no removal of a worktree that holds `cwd` runs: one
     * that runs refuses the move, and one that starts meanwhile is refused or waits for it (`whileRemoving`).
     */
    async whileMoving<T>(
        cwd: string,
        move: () => Promise<T>,
        runner: string | undefined = undefined,
    ): Promise<T> {
        // On another computer, paths resolve there: any removal on it refuses the move, as it does a new session there.
        if (
            this.#removing.some(
                (each) =>
                    each.runner === runner && (runner !== undefined || inWorktree(each.tree, cwd)),
            )
        ) {
            throw new HttpError(
                409,
                "This worktree is being removed. Move the session to another folder.",
            );
        }

        const moving = { cwd, runner };

        this.#moving.push(moving);

        try {
            return await move();
        } finally {
            this.#moving.splice(this.#moving.indexOf(moving), 1);

            for (const wake of this.#moveEnded.splice(0)) {
                wake();
            }
        }
    }

    /**
     * After the worktree's folder went: the session and its subagents go back to the folders the worktree came from, and
     * the session no longer has it. One moved elsewhere since the removal began (`from`) stays there. Returns the
     * session's folder.
     */
    async #forget(
        id: ConversationId,
        moves: { id: ConversationId; from: string; cwd: string }[],
        checkTarget?: (meta: SessionMeta | undefined) => void,
    ): Promise<string> {
        const app = this.#app;

        // One save: the session and its subagents go back to the folders the worktree came from, and the session's
        // record says so. Nothing that cuts it short leaves the two apart.
        return app.commit(async (tx) => {
            const sessions = await app.sessionsIn(tx);
            const meta = sessions.items[String(id)];
            const currentCwd = async (each: ConversationId): Promise<string> =>
                (await tx.doc(AgentDoc, each)).cwd ??
                sessions.items[String(each)]?.cwd ??
                app.defaultCwd;

            checkTarget?.(meta);

            let cwd = await currentCwd(id);

            for (const move of moves) {
                if ((await currentCwd(move.id)) === move.from) {
                    await configureAgent(tx, move.id, { cwd: move.cwd });

                    if (move.id === id) {
                        cwd = move.cwd;
                    }
                }
            }

            if (meta !== undefined) {
                delete meta.worktree;
                meta.cwd = cwd;
            }

            return cwd;
        }, context);
    }

    /**
     * At start: a Remove worktree that a stop cut off after git removed the folder goes on, so no session keeps a
     * worktree that is gone or works in its folder.
     */
    async finishWorktreeRemovals(): Promise<void> {
        const app = this.#app;

        for (const session of app.sessions()) {
            const id = session.id as unknown as ConversationId;
            const worktree = app.sessionMeta(id)?.worktree;

            if (
                app.runnerOf(id) !== undefined ||
                worktree === undefined ||
                existsSync(worktree.path)
            ) {
                continue;
            }

            try {
                this.#checkWorktree(worktree);

                if (!(await worktreeIsUnregistered(worktree))) {
                    continue;
                }

                const inside = (cwd: string) => inWorktree(worktree, cwd);
                const back = await sourceFolders(worktree);

                if (existsSync(worktree.path)) {
                    continue;
                }

                // A folder that is gone counts as in it, too: one spelled through another link never stays behind.
                const moves = app
                    .conversationsOf(id)
                    .filter((each) => {
                        const cwd = app.cwdOf(each);

                        return (
                            inside(cwd) ||
                            (app.workspaceScheme(cwd) === undefined && !existsSync(cwd))
                        );
                    })
                    .map((each) => ({
                        id: each,
                        from: app.cwdOf(each),
                        cwd: back(app.cwdOf(each)),
                    }));

                await this.#forget(id, moves);
                app.log(
                    `session ${String(id)}: its worktree ${worktree.path} was gone, so it works in ${app.cwdOf(id)} again`,
                );
            } catch (error) {
                app.log(
                    `session ${String(id)}: its worktree removal could not go on: ${describe(error)}`,
                );
            }
        }
    }

    /**
     * The model a new session starts with, always one a person chose: `prefer` (with its thinking level) when it is
     * signed in here, or else the owner's default, even when it is not signed in now: the session then shows that, and
     * its first message fails in sight, where another model would spend on what nobody chose for it. Without an owner's
     * default, ordinary sessions consult trusted project defaults in their final cwd, then the last picked model (at
     * its level in Pi's `modelThinkingLevels`, when it has one), then Pi's global default. A no-cwd caller (imports and
     * PiP itself) keeps the legacy default selection. Never the first model there is: with none chosen, the session
     * starts without a model, and someone picks one.
     */
    defaultModel(
        prefer?: {
            model: { provider: string; modelId: string } | null;
            thinkingLevel: string;
        },
        cwd?: string,
    ): {
        model?: ModelRef;
        thinkingLevel?: ModelThinkingLevel;
    } {
        const { models, config, settings } = this.#app;
        const available = models.getAvailableSnapshot();
        const pick = (provider: string | undefined, id: string | undefined) =>
            provider === undefined || id === undefined
                ? undefined
                : available.find((model) => model.provider === provider && model.id === id);
        const last = config.lastModel;
        const preferred = pick(prefer?.model?.provider, prefer?.model?.modelId);
        const chosen = config.defaultModel;
        const owners =
            chosen === undefined ? undefined : models.getModel(chosen.provider, chosen.modelId);
        const defaults =
            chosen === undefined && cwd !== undefined ? globalModelSettings(cwd) : settings;
        const project =
            chosen === undefined && cwd !== undefined
                ? projectModelDefault(cwd, defaults, models)
                : undefined;
        const lastPicked =
            chosen === undefined && project === undefined
                ? pick(last?.provider, last?.modelId)
                : undefined;
        // Ordinary sessions must not inherit a different project's settings from the server's starting folder.
        // Imported sessions and PiP's own conversation keep their existing selection behavior.
        const global = cwd === undefined ? undefined : defaults.getGlobalSettings();
        const pis =
            chosen === undefined && project === undefined && lastPicked === undefined
                ? pick(
                      cwd === undefined ? settings.getDefaultProvider() : global?.defaultProvider,
                      cwd === undefined ? settings.getDefaultModel() : global?.defaultModel,
                  )
                : undefined;
        const model = preferred ?? owners ?? project?.model ?? lastPicked ?? pis;

        if (model === undefined) {
            return {};
        }

        const level = ((preferred !== undefined
            ? prefer?.thinkingLevel
            : owners !== undefined
              ? chosen?.thinkingLevel
              : project !== undefined
                ? project.thinkingLevel
                : lastPicked !== undefined
                  ? ((cwd === undefined
                        ? undefined
                        : rememberedLevel(defaults, lastPicked.provider, lastPicked.id)) ??
                    last?.thinkingLevel)
                  : cwd === undefined
                    ? settings.getDefaultThinkingLevel()
                    : global?.defaultThinkingLevel) ?? "off") as ModelThinkingLevel;

        return {
            model: { provider: model.provider, modelId: model.id },
            thinkingLevel: clampThinkingLevel(model, level),
        };
    }

    /**
     * Rename a session, archive it or bring it back, or set its keep warm time. A new name and a keep warm time are
     * changes of the session's settings: only who drives makes them while people take turns, and a locked session's
     * approval is renewed first (`requireDriver`). Archiving, bringing back, and turning keep warm off stop things and
     * make Pi do nothing: they need the wheel, and never wait for an approval (`requireTurn`). Either way it is saved
     * only for who may still do it then.
     */
    async updateSession(
        id: ConversationId,
        user: User,
        patch: { title?: string; archived?: boolean; keepWarm?: unknown },
    ): Promise<{ repeating: number }> {
        const app = this.#app;

        app.requireSteer(user, id);
        optionalText(patch.title, "title");

        if (patch.archived !== undefined && typeof patch.archived !== "boolean") {
            throw new HttpError(400, "archived must be true or false");
        }

        // A choice that is none is refused before anything waits.
        const warm =
            patch.keepWarm === undefined ? undefined : app.keepWarm.choiceOf(patch.keepWarm);
        const stops = patch.title === undefined && (warm === undefined || app.keepWarm.stops(warm));

        if (stops) {
            await app.requireTurn(id, user);
        } else {
            await app.requireDriver(id, user);
        }

        const before = app.sessionMeta(id);
        // Checked again where it is saved, as the kind of change it is.
        const saving = app.admission(id, user, { stop: stops });
        let warmText: string | undefined;

        await app.commit(async (tx) => {
            const sessions = await app.sessionsIn(tx);
            const meta = sessions.items[String(id)];

            if (meta === undefined) {
                throw new HttpError(404, "Not a session");
            }

            // Check against this commit's choice, before writing any other field. A rejected choice changes nothing.
            if (patch.keepWarm !== undefined) {
                const current = meta.keepWarm;

                app.keepWarm.applyChoice(id, patch.keepWarm, meta, app.policy.keepsWarm(user));
                warmText =
                    meta.keepWarm === current
                        ? undefined
                        : `set keep warm to ${
                              patch.keepWarm === "default"
                                  ? `the default (${keepWarmLabel(app.config.keepWarm.hours)})`
                                  : keepWarmLabel(meta.keepWarm!)
                          }`;
            }

            // A rename moves the session up the list. Archiving does not: brought back, or undone, it returns to where it was.
            if (patch.title !== undefined) {
                meta.title = oneLine(patch.title) || undefined;
                meta.updatedAt = Date.now();
            }

            if (patch.archived !== undefined) {
                meta.archived = patch.archived;
            }
        }, saving);
        const title = patch.title === undefined ? undefined : oneLine(patch.title);

        if (warmText !== undefined) {
            app.cacheKeeper.reconsider(new Set(app.conversationsOf(id)));
            await app.collab.activity(id, user, warmText);
        }

        if (title !== undefined && title !== "" && title !== before?.title) {
            await app.collab.activity(id, user, `renamed the session to “${title}”`);
        }

        if (patch.archived !== undefined && patch.archived !== (before?.archived === true)) {
            await app.collab.activity(
                id,
                user,
                patch.archived
                    ? "archived the session"
                    : "brought the session back from the archive",
            );
        }

        // Archived on another computer: its attached files are removed from that computer's temporary folder. A
        // computer that was removed, or a person who may no longer use it, leaves them: the archive is done either way.
        // The sessions that have its permission there have that folder too (`app.sharesPermission`): the files stay
        // while one of those is not archived.
        const runner = patch.archived === true ? app.runnerOf(id) : undefined;

        if (
            runner !== undefined &&
            app.sharesPermission(id).every((each) => app.sessionMeta(each)?.archived === true)
        ) {
            try {
                const scope = app.runnerScope(id);

                void clearUploads(app.runners.env(runner, app.cwdOf(id), scope), scope.id);
            } catch {
                // Nothing to clear there.
            }
        }

        // Archiving leaves its repeating schedules running: the person is told how many.
        const repeating =
            patch.archived === true
                ? (await app.schedules.list(id)).filter(
                      (item) => item.every !== undefined && item.paused === undefined,
                  ).length
                : 0;

        return { repeating };
    }
}
