/**
 * Sessions as people start and change them (`Commands` hands these on): a new session in a folder or a git worktree of
 * its own, one of Pi's terminal sessions continued here, a rename or an archive, and a session's worktree removed. Also
 * the model a new session starts with.
 */
import { basename, join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { clampThinkingLevel, type ModelThinkingLevel } from "@earendil-works/pi-ai";
import type { ConversationId, ModelRef, Tx } from "@earendil-works/pi-durable";
import type { PocketApp } from "../app.ts";
import type { User } from "../config.ts";
import { SessionsDoc } from "../docs.ts";
import { describe, HttpError, optionalFlag, optionalText } from "../errors.ts";
import { homePath } from "../paths.ts";
import { writePiSession } from "../pi-sessions.ts";
import { globalModelSettings, projectModelDefault, rememberedLevel } from "../project-model.ts";
import {
    createWorktree,
    discardWorktree,
    inWorktree,
    removeWorktree,
    sourceFolders,
    type Worktree,
} from "../worktrees.ts";
import { randomUUID } from "node:crypto";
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
        if (!isolated) {
            return create({ cwd, skipped: [] });
        }

        const info =
            remote === undefined
                ? undefined
                : await this.#app.runners.link(remote.runner).infoNow();
        const access =
            remote === undefined || info === undefined
                ? undefined
                : remoteWorktrees(this.#app.runners.env(remote.runner, cwd, remote.scope), info);
        const folder =
            access === undefined || info === undefined || remote === undefined
                ? // By its real path, as a session's folder is saved: the data folder may be reached through a link.
                  join(await realFolder(this.#app.dataDir), "worktrees")
                : access.path.join(info.home, ".pi-pocket", "worktrees", remote.scope.id);
        const storage = this.#app.managedStorage;
        // Here, the worktree is in the managed folder, checked as it is made. On another computer, it is that
        // computer's own folder.
        const made = await createWorktree(
            cwd,
            folder,
            label,
            access,
            access === undefined
                ? {
                      root: () => storage.root("worktrees"),
                      created: (worktree) => storage.recordWorktree(basename(worktree.path)),
                      check: (worktree) => this.#checkWorktree(worktree),
                  }
                : undefined,
        );

        try {
            return await create(made);
        } catch (error) {
            await discardWorktree(
                made.worktree,
                access,
                access === undefined ? () => this.#checkWorktree(made.worktree) : undefined,
            ).catch((cleanup: unknown) =>
                this.#app.log(`worktree ${made.worktree.path} left behind: ${describe(cleanup)}`),
            );

            throw error;
        }
    }

    /** Remove a session's worktree folder; its branch stays. One with uncommitted changes stays too, unless `force`. */
    async removeWorktree(id: ConversationId, user: User, force: unknown): Promise<void> {
        const app = this.#app;

        app.requireSee(user, id);
        await app.requireDriver(id, user);
        const worktree = app.sessionMeta(id)?.worktree;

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

        // Anything at work there would lose its folder: this session's runs, its subagents', or another session's.
        if ((await Promise.all(app.busyConversations().map(inside))).some(Boolean)) {
            throw new HttpError(409, "Pi is working in the worktree: stop it first.");
        }

        // A fork made without a worktree of its own works in this one.
        const sessions = app.sessions().filter((session) => session.id !== Number(id));
        const shared = await Promise.all(
            sessions.map((session) => inside(session.id as unknown as ConversationId)),
        );
        const sharing = sessions.find((_session, index) => shared[index]);

        if (sharing !== undefined) {
            throw new HttpError(
                409,
                `“${sharing.title ?? "New session"}” works in this worktree too. Move it to another folder first.`,
            );
        }

        const back = await sourceFolders(worktree, access);
        const moves: { id: ConversationId; cwd: string }[] = [];

        for (const each of app.conversationsOf(id)) {
            if (await inside(each)) {
                moves.push({ id: each, cwd: await back(app.cwdOf(each)) });
            }
        }

        // Checked again after the reads above: the worktree goes only for who still drives the session.
        app.recheck(id, user);
        // Here, the worktree is checked against the managed folder before it goes. On another computer, the folder is
        // that computer's own.
        await removeWorktree(
            worktree,
            force === true,
            access,
            runner === undefined ? () => this.#checkWorktree(worktree) : undefined,
        );

        const cwd = moves.find((each) => each.id === id)?.cwd ?? app.cwdOf(id);

        // One save: the session and its subagents go back to the folders the worktree came from, and the session's
        // record says so. Nothing that cuts it short leaves the two apart.
        await app.commit(async (tx) => {
            for (const move of moves) {
                await configureAgent(tx, move.id, { cwd: move.cwd });
            }

            const meta = (await app.sessionsIn(tx)).items[String(id)];

            if (meta === undefined) {
                return;
            }

            delete meta.worktree;
            meta.cwd = cwd;
        }, context);
        await app.collab.activity(
            id,
            user,
            `removed the worktree; the branch ${worktree.branch} stays, and Pi works in ${homePath(cwd)} again`,
        );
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
