/**
 * Forks and resends (`Commands` hands these on): a new session from a session's history through one of Pi's replies,
 * or one of its messages sent again, edited or to another model, in a fork that ends just before it (`pocket.resend`).
 * A fork passes on only the uploads its history placed and the server still holds as they were.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { clampThinkingLevel, type ModelThinkingLevel } from "@earendil-works/pi-ai";
import type {
    AgentChange,
    ConversationCreateOptions,
    ConversationId,
    Cursor,
    EntryId,
} from "@earendil-works/pi-durable";
import type { PocketApp } from "../app.ts";
import type { User } from "../config.ts";
import {
    AuthorsDoc,
    ChatDoc,
    CompactionAnchorsDoc,
    DeletedDoc,
    IssuedUploadsDoc,
    NotesDoc,
    PinsDoc,
    PlanDoc,
    RecallIndexDoc,
    type SessionMeta,
    SessionsDoc,
} from "../docs.ts";
import {
    ATTACHMENTS_HEADING,
    FROM_PREFIX,
    splitAttachments,
    UPLOAD_INPUT,
} from "../entry-format.ts";
import { HttpError, optionalText } from "../errors.ts";
import { type Resend, resendDraft, type resendTask, userContent } from "../resend.ts";
import { sameContent, uploadContent, type UploadContent } from "../upload-content.ts";
import { uploadRefs } from "../upload-references.ts";
import type { MessagePrep } from "./message-prep.ts";
import type { RunQueue } from "./queue.ts";
import { MAX_TITLE, type Place, type SessionCommands } from "./sessions.ts";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { basename } from "node:path";
import { copyJson } from "@earendil-works/chord/json";
import { AgentDoc, InboxDoc, LiveDoc, type Tx } from "@earendil-works/pi-durable";
import { checkedContext } from "../admission.ts";
import { FILE_BLOCK, NOTE_ENTRY } from "../entry-format.ts";
import { describe } from "../errors.ts";
import { type Attachment, checkedUploads, createUpload } from "../upload-references.ts";
import { homePath } from "../paths.ts";
import { localRepo, remoteRepo } from "../repo.ts";
import { forModel } from "../model-images.ts";
import { THIS_SERVER } from "../access.ts";
import { withUploadBytes } from "../upload-content.ts";
import { isThinkingLevel, THINKING_LEVELS } from "../models.ts";
import { type Worktree } from "../worktrees.ts";

const context = BACKGROUND_CONTEXT;

type ResendTask = ReturnType<typeof resendTask>;

/** An entry id from a request, or a 400. */
function entryIdOf(value: unknown): number {
    const id = Number(value);

    if (!Number.isInteger(id) || id < 0) {
        throw new HttpError(400, "entryId must be a message id");
    }

    return id;
}

/** A request's model, when it names one, must name a provider and a model id. */
export function checkModel(asked: { provider?: unknown; modelId?: unknown } | undefined): void {
    if (
        asked !== undefined &&
        (typeof asked !== "object" ||
            asked === null ||
            typeof asked.provider !== "string" ||
            typeof asked.modelId !== "string")
    ) {
        throw new HttpError(400, "model must name a provider and a model id");
    }
}

/**
 * Where a copy of a session runs, as a person picked it in the copy sheet (`POST /api/c/:id/fork` and `/resend`'s
 * `place`): the computer (`null`, this server; absent, the session's own), the folder there, the model and thinking
 * level, and a git worktree of its own. Absent fields keep the session's.
 */
export type CopyPlaceRequest = {
    runner?: string | null;
    cwd?: string;
    model?: { provider: string; modelId: string };
    thinkingLevel?: string;
    worktree?: boolean;
};

/** A copy's place, checked: the computer (undefined: this server), the folder, whether it moved, and the worktree. */
type Destination = {
    runner: string | undefined;
    cwd: string;
    worktree: boolean;
    /** The source session's computer and folder, when the copy runs elsewhere: Pi is told. */
    from?: { runner: string | undefined; cwd: string };
};

/**
 * What a session that takes another's place (Undo) keeps of that one's record: when it was made, whose it is and who
 * has it (its starter, the people it is shared with, who made each share, when each person used it), and what was set
 * for it (its extra folders and files, its spend limit, its keep warm, its repository). Its team moves separately.
 * What it said of itself (`step`, `fromPi`) stays with the original.
 *
 * When it was made is part of who has it: a person with a folder at Current sessions or New sessions sees a session in
 * it by that time (`access.ts` `seesFolder`). Made anew, the one in its place would leave the first and come to the
 * second, with the history they could not read.
 */
type Kept = Pick<
    SessionMeta,
    | "createdAt"
    | "createdBy"
    | "sharedWith"
    | "sharedBy"
    | "usedBy"
    | "extraFolders"
    | "extraFiles"
    | "budget"
    | "keepWarm"
    | "repo"
>;

/** Check the shape of a request's `place`: every field optional, each of its type. */
function checkPlace(place: unknown): CopyPlaceRequest | undefined {
    if (place === undefined || place === null) {
        return undefined;
    }

    if (typeof place !== "object" || Array.isArray(place)) {
        throw new HttpError(400, "place must be an object");
    }

    const given = place as Record<string, unknown>;
    const runner = given.runner;

    if (runner !== undefined && runner !== null && (typeof runner !== "string" || runner === "")) {
        throw new HttpError(400, "place.runner must be a computer's id, or null for this server");
    }

    optionalText(given.cwd, "place.cwd");
    checkModel(given.model as { provider?: unknown; modelId?: unknown } | undefined);

    if (given.thinkingLevel !== undefined && !isThinkingLevel(given.thinkingLevel)) {
        throw new HttpError(
            400,
            `place.thinkingLevel must be one of ${THINKING_LEVELS.join(", ")}`,
        );
    }

    if (given.worktree !== undefined && typeof given.worktree !== "boolean") {
        throw new HttpError(400, "place.worktree must be true or false");
    }

    return given as CopyPlaceRequest;
}

export class Forks {
    readonly #app: PocketApp;
    readonly #sessions: SessionCommands;
    readonly #prep: MessagePrep;
    readonly #queue: RunQueue;
    readonly #resendTask: ResendTask;

    constructor(
        app: PocketApp,
        sessions: SessionCommands,
        prep: MessagePrep,
        queue: RunQueue,
        resendTask: ResendTask,
    ) {
        this.#app = app;
        this.#sessions = sessions;
        this.#prep = prep;
        this.#queue = queue;
        this.#resendTask = resendTask;
    }

    /**
     * Copy a session up to one of Pi's replies (`entryId`), or up to its latest. `place` says where the copy runs and
     * with which model (`CopyPlaceRequest`); without it, as the session does.
     */
    async fork(
        id: ConversationId,
        user: User,
        request: { entryId?: unknown; worktree?: unknown; place?: unknown },
        signal?: AbortSignal,
    ): Promise<{ id: ConversationId }> {
        this.#requireForkable(id, user);
        const place = checkPlace(request.place);
        const worktree = place?.worktree ?? request.worktree === true;
        const agent = await this.#copyAgent(id, place);

        if (request.worktree === true) {
            this.#app.requireWorktreesEnabled();
        }

        if (request.entryId === undefined) {
            return {
                id: await this.#branch(
                    id,
                    user,
                    {
                        at: await this.#latestReply(id),
                        label: "fork",
                        worktree,
                        place,
                        ...(agent === undefined ? {} : { agent }),
                    },
                    signal,
                ),
            };
        }

        const entryId = entryIdOf(request.entryId);
        const entry = await this.#app.transcripts.visibleEntry(id, entryId);

        if (entry === undefined) {
            throw new HttpError(404, "No such message");
        }

        // A fork goes on from one of Pi's replies. One that called tools would leave the fork waiting for their results.
        const reply = entry.model?.[0];

        if (
            entry.kind !== "pi.assistant" ||
            (reply?.role === "assistant" && reply.stopReason === "toolUse")
        ) {
            throw new HttpError(400, "Fork from one of Pi's finished replies.");
        }

        return {
            id: await this.#branch(
                id,
                user,
                {
                    at: entryId,
                    label: "fork",
                    worktree,
                    place,
                    ...(agent === undefined ? {} : { agent }),
                },
                signal,
            ),
        };
    }

    /** The model and thinking level a copy gets when its place names them; undefined: the session's. */
    async #copyAgent(
        id: ConversationId,
        place: CopyPlaceRequest | undefined,
    ): Promise<AgentChange | undefined> {
        if (place?.model === undefined && place?.thinkingLevel === undefined) {
            return undefined;
        }

        const source = await this.#app.agentState(id);
        const ref = place.model ?? source?.model;
        const model =
            ref === undefined ? undefined : this.#app.models.getModel(ref.provider, ref.modelId);

        if (place.model !== undefined && model === undefined) {
            throw new HttpError(
                400,
                `Unknown model ${place.model.provider}/${place.model.modelId}`,
            );
        }

        const wanted = (place.thinkingLevel ??
            source?.thinkingLevel ??
            "off") as ModelThinkingLevel;

        return {
            ...(place.model === undefined
                ? {}
                : { model: { provider: place.model.provider, modelId: place.model.modelId } }),
            thinkingLevel: model === undefined ? wanted : clampThinkingLevel(model, wanted),
        };
    }

    /**
     * Send one of this session's messages again in a fork that ends just before it: edited (`text`), or as it was, maybe
     * to another model (`model`). The original stays as it is.
     */
    async resend(
        id: ConversationId,
        user: User,
        request: {
            entryId?: unknown;
            text?: unknown;
            model?: unknown;
            worktree?: unknown;
            place?: unknown;
        },
        signal?: AbortSignal,
    ): Promise<{ id: ConversationId }> {
        const app = this.#app;

        this.#requireForkable(id, user);

        if (request.worktree === true) {
            app.requireWorktreesEnabled();
        }

        const entryId = entryIdOf(request.entryId);
        const edited = optionalText(request.text, "text")?.trim();
        const place = checkPlace(request.place);

        checkModel(request.model as { provider?: unknown; modelId?: unknown } | undefined);
        const given = (place?.model ?? request.model) as
            { provider: string; modelId: string } | undefined;
        const current = (await app.agentState(id))?.model;
        // The session's own model, named again, is no other model.
        const asked =
            given !== undefined &&
            (given.provider !== current?.provider || given.modelId !== current?.modelId)
                ? given
                : undefined;

        const entry = await app.transcripts.visibleEntry(id, entryId);

        if (entry?.kind !== "pi.user" && entry?.kind !== UPLOAD_INPUT) {
            throw new HttpError(404, "No such message to Pi");
        }

        app.spend.check(user, id);
        const source = await app.agentState(id);
        const ref =
            asked === undefined
                ? source?.model
                : { provider: asked.provider as string, modelId: asked.modelId as string };
        const model =
            ref === undefined ? undefined : app.models.getModel(ref.provider, ref.modelId);

        if (ref === undefined || model === undefined) {
            throw new HttpError(
                400,
                ref === undefined
                    ? "Pick a model first."
                    : `Unknown model ${ref.provider}/${ref.modelId}`,
            );
        }

        const original = userContent(entry.model?.[0]);
        // Who sent it comes first, then the heading, whole or (from before 0.14.0) without its blank line.
        const [written, files, heading] = splitAttachments(original.text.replace(FROM_PREFIX, ""));
        // An edit that changes nothing is the same as sending the message again.
        const edit =
            edited !== undefined && edited !== written.trim()
                ? app.hidden.replace(edited, id)
                : undefined;

        if (edit === "" && files === undefined) {
            throw new HttpError(400, "Nothing to send");
        }

        // Sent again, edited or not, the message is from whoever sent it again, with the original's files attached: what
        // Pi does next is on them.
        const body = edit ?? written.trim();
        const text = this.#prep.messageText(
            user,
            files === undefined ? body : `${body}${heading ?? ATTACHMENTS_HEADING}${files}`,
        );
        const author =
            (await app.harness.snapshot(AuthorsDoc, id, context))?.entries[String(entryId)] ??
            user.id;
        const images = model.input.includes("image") ? original.images : [];
        const allows = await this.#approvedUploads(id);
        const contentByRef: Record<string, UploadContent> = {};

        for (const ref of new Set(uploadRefs(entry))) {
            const content = await allows(ref);

            if (content) {
                contentByRef[ref] = content;
            }
        }

        const refs = Object.keys(contentByRef);
        const resend: Resend = {
            text,
            ...(refs.length === 0 ? {} : { uploads: refs, uploadsApproved: true, contentByRef }),
            by: user.id,
            ...(images.length === 0 ? {} : { images: { entry: entryId as unknown as EntryId } }),
        };

        const previous = (
            await (
                await app.conversation(id)
            ).entries({ maxEntryId: (entryId - 1) as unknown as EntryId }, 1, undefined, context)
        ).items[0];
        const agent: AgentChange = {
            model: ref,
            thinkingLevel: clampThinkingLevel(
                model,
                (place?.thinkingLevel ?? source?.thinkingLevel ?? "off") as ModelThinkingLevel,
            ),
        };
        const label = edit !== undefined ? "edit" : asked !== undefined ? model.name : "retry";
        const forked = await this.#branch(
            id,
            user,
            {
                at: previous?.id as unknown as number | undefined,
                label,
                agent,
                worktree: place?.worktree ?? request.worktree === true,
                place,
                resend,
            },
            signal,
        );
        const conversation = await app.conversation(forked);
        const grants = await this.resendGrants(forked, resend);
        const submissionId = await app.commit(async (tx) => {
            const fork = (await app.sessionsIn(tx)).items[String(forked)];

            this.#queue.requireRequester(forked, user.id);
            const placed = await conversation.admit(tx, resendDraft(resend, images, grants, fork));

            this.#queue.requireRequester(forked, user.id);

            return placed;
        }, context);
        const whose =
            author === user.id
                ? "a message"
                : `${app.config.userById(author)?.name ?? "someone"}’s message`;
        const line =
            edit !== undefined
                ? "edited a message and sent it again"
                : asked !== undefined
                  ? `sent ${whose} again to ${model.name}`
                  : `sent ${whose} again`;

        await app.collab.activity(forked, user, line, false);
        const submission = (await app.harness.submission(submissionId, context))!;

        this.#prep.reportUnanswered(forked, submission.wait(context));

        return { id: forked };
    }

    /**
     * Replace the session with a fork just before its newest message to Pi, and give the message back as a draft. The
     * fork takes the session's place: where it runs (this server, or its computer, with its permission there, so its
     * worktree and its attached files there stay its own), whose it is, and what was set for it. One commit here, and
     * nothing on its computer: it works while that computer is offline.
     */
    async undo(
        id: ConversationId,
        user: User,
        request: { entryId?: unknown },
    ): Promise<{
        id: ConversationId;
        text: string;
        attachments: Attachment[];
        attachmentsOmitted: boolean;
    }> {
        const app = this.#app;

        this.#requireForkable(id, user);

        const computer = app.runnerOf(id);

        // It is made as a fork is: only who may start sessions where the session runs undoes, not a person invited to
        // one session. And nothing takes a place on a computer that was removed, or is blocked.
        const starts = () => {
            if (computer !== undefined) {
                app.requireRun(computer, [], undefined, user);
            }

            app.policy.requireStart(user, computer ?? THIS_SERVER);
        };

        starts();
        await app.requireDriver(id, user);
        const entryId = entryIdOf(request.entryId);

        // Where it is saved: the session is still theirs to steer, with the wheel, its approval live, and they may
        // still start sessions where it runs.
        const saving = app.admission(id, user, { also: starts });
        // The uploads the history before the message refers to, which the fork may pass on as a copy does
        // (`#forkUploads`): a second Undo restores the files of an earlier message from them. Read before the save:
        // entries are only ever added, and the save refuses unless `entryId` is still the newest message.
        const inheritedUploadContent = await this.#forkUploads(id, entryId - 1);
        // Check the queue and newest message on the same commit that makes the fork and archives its source.
        const { forked, entry, wasArchived } = await app.commit(async (tx) => {
            const live = await tx.doc(LiveDoc, id);
            const inbox = await tx.doc(InboxDoc, id);

            if (live.run !== undefined || live.compactions?.length || inbox.items.length > 0) {
                throw new HttpError(
                    409,
                    "Wait for Pi to finish and the queue to empty, or stop it first.",
                );
            }

            const entry = await this.#newestUserMessage(tx, id, entryId as unknown as EntryId);

            if (entry === undefined || Number(entry.id) !== entryId) {
                throw new HttpError(400, "Only the last message to Pi can be undone.");
            }

            const [previous] = (
                await tx.scanEntries(
                    {
                        conversationId: id,
                        maxEntryId: (entryId - 1) as unknown as EntryId,
                    },
                    1,
                )
            ).items;
            const sessions = await app.sessionsIn(tx);
            const source = sessions.items[String(id)];

            if (source === undefined) {
                throw new HttpError(400, "Only sessions can be forked");
            }

            const moveLinked = await app.linkedSessions.prepareReplaceIn(tx, id, user);
            const agent = await tx.doc(AgentDoc, id);
            const cwd = agent.cwd ?? source.cwd;
            const ownership = { kind: "ownerless" } as const;
            const fork =
                previous === undefined
                    ? await tx.createConversation({ ownership })
                    : await tx.forkConversation(id, previous.id, { ownership });
            const next = await tx.doc(AgentDoc, fork.id);

            // A fork normally gets the agent from the fork point. Undo keeps the settings in use now.
            next.cwd = cwd;

            if (agent.model === undefined) {
                delete next.model;
            } else {
                next.model = { ...agent.model };
            }

            if (agent.thinkingLevel === undefined) {
                delete next.thinkingLevel;
            } else {
                next.thinkingLevel = agent.thinkingLevel;
            }

            if (previous === undefined && agent.instructions !== undefined) {
                next.instructions = agent.instructions;
            }

            await this.#initFork(tx, id, user, fork.id, {
                at: previous === undefined ? undefined : Number(previous.id),
                title: source.title,
                cwd,
                worktree: source.worktree === undefined ? undefined : { ...source.worktree },
                // It takes the session's place, so it stays its starter's, shared with the same people, with what was
                // set for the session: its extra folders and files, its spend limit, its keep warm, its repository.
                keeps: copyJson(
                    {
                        createdAt: source.createdAt,
                        createdBy: source.createdBy,
                        sharedWith: source.sharedWith,
                        sharedBy: source.sharedBy,
                        usedBy: source.usedBy,
                        extraFolders: source.extraFolders,
                        extraFiles: source.extraFiles,
                        budget: source.budget,
                        keepWarm: source.keepWarm,
                        repo: source.repo,
                    },
                    { omitUndefinedProperties: true },
                ) as Kept,
                // On its computer it keeps the session's permission (a session from before permissions had ids: its
                // number): its worktree and its attached files there are that permission's alone.
                ...(source.runner === undefined
                    ? {}
                    : {
                          runner: source.runner,
                          runnerPermission: source.runnerPermission ?? String(id),
                      }),
                // A session that starts again from nothing has no history to refer to them.
                ...(previous === undefined ? {} : { inheritedUploadContent }),
            });

            // After `#initFork`, which gives a copy on a computer the plain list: the extensions in use now, with the
            // session's switch for work on other computers as a person left it.
            if (agent.extensions === undefined) {
                delete next.extensions;
            } else {
                next.extensions = copyJson(agent.extensions) as typeof agent.extensions;
            }

            // With the session's permission it has the session's folder for its tasks' files there: it counts its
            // tasks on from the session's (`background.ts` `joinShared`).
            if (source.runner !== undefined) {
                await app.background.joinShared(tx, fork.id);
            }

            const wasArchived = source.archived === true;

            source.archived = true;

            const replacement = sessions.items[String(fork.id)]!;

            replacement.replaces = { id: Number(id), by: user.id };

            if (source.worktreeReleased !== undefined) {
                replacement.worktreeReleased = { ...source.worktreeReleased };
            }

            // When Undo replaces a worker, transfer its own place too. The archived copy is not a second worker.
            if (source.linkedFrom !== undefined) {
                replacement.linkedFrom = { ...source.linkedFrom };
                replacement.linkedReportsAfter = Number(previous?.id ?? 0);
                delete source.linkedFrom;
                delete source.linkedMove;
            }

            // A fence and an assignment belong to the place: the copy that takes it keeps them both.
            if (source.linkedFence !== undefined) {
                replacement.linkedFence = { ...source.linkedFence };
            }

            if (source.linkedAssignment !== undefined) {
                replacement.linkedAssignment = copyJson(
                    source.linkedAssignment,
                ) as typeof source.linkedAssignment;
            }

            if (source.linkedReports === false) {
                replacement.linkedReports = false;
            }

            await moveLinked(fork.id);

            return { forked: fork.id, entry, wasArchived };
        }, saving);

        // Nothing new is given: the session's approval and the people invited to it alone go with it.
        app.replaced(id, forked, user);

        const message = entry.model?.[0];
        const original = userContent(message);
        const [text, files] = splitAttachments(original.text.replace(FROM_PREFIX, ""));
        const attachments: Attachment[] = [];
        const lines = files?.split("\n") ?? [];

        if (lines.length > 0) {
            const allows = await this.#approvedUploads(id);

            for (const ref of uploadRefs(entry)) {
                try {
                    const source = Number(ref.split("/", 1)[0]) as ConversationId;
                    const content = await allows(ref);

                    if (content === undefined || app.steeringUser(id, user.id) === undefined) {
                        continue;
                    }

                    const [file] = await checkedUploads(app, source, { refs: [ref] });

                    if (file === undefined) {
                        continue;
                    }

                    const upload = await createUpload(app, forked, basename(file.path));

                    try {
                        const restored = await withUploadBytes(
                            { path: file.path, content },
                            async (bytes) => {
                                await upload.handle.writeFile(bytes);

                                if (app.steeringUser(id, user.id) === undefined) {
                                    throw new HttpError(
                                        403,
                                        "You can no longer steer the original session.",
                                    );
                                }

                                return upload.accept(
                                    user.id,
                                    { name: file.name, mime: file.mime, size: file.size },
                                    content.sha256,
                                );
                            },
                        );

                        attachments.push(restored);
                    } finally {
                        await upload.close();
                    }
                } catch {
                    // One missing or changed file does not prevent recovering the others and the draft.
                }
            }
        }

        await app.collab.activity(forked, user, "undid a message", false);

        if (!wasArchived) {
            await app.collab.activity(id, user, "archived the session", false);
        }

        // Inline files not stored as uploads cannot go back as attachments. Mentions remain in the draft text.
        const inlineTextFiles =
            Array.isArray(message?.content) &&
            message.content.some(
                (part, index) =>
                    index > 0 && part.type === "text" && part.text.startsWith(FILE_BLOCK),
            );
        const uploadedImages = attachments.filter((file) => forModel(file.mime, file.size)).length;

        return {
            id: forked,
            text,
            attachments,
            attachmentsOmitted:
                attachments.length < lines.length ||
                inlineTextFiles ||
                original.images.length > uploadedImages,
        };
    }

    /** Only the newest input can be undone; skip replies, tools and notes after it. */
    async #newestUserMessage(tx: Tx, conversationId: ConversationId, minEntryId: EntryId) {
        let cursor: Cursor | undefined;

        do {
            const page = await tx.scanEntries({ conversationId, minEntryId }, 64, cursor);
            // A message with files is placed as an upload input (`upload-references.ts` `uploadInput`).
            const entry = page.items.find(
                (each) => each.kind === "pi.user" || each.kind === UPLOAD_INPUT,
            );

            if (entry !== undefined) {
                return entry;
            }

            cursor = page.next;
        } while (cursor !== undefined);

        return undefined;
    }

    /** A reply that called tools is not finished: a fork from it would wait for their results. */
    async #latestReply(id: ConversationId): Promise<number | undefined> {
        const conversation = await this.#app.conversation(id);
        let cursor: Cursor | undefined;

        do {
            const page = await conversation.entries({}, 64, cursor, context);

            for (const entry of page.items) {
                const reply = entry.model?.[0];

                if (
                    entry.kind === "pi.assistant" &&
                    !(reply?.role === "assistant" && reply.stopReason === "toolUse")
                ) {
                    return Number(entry.id);
                }
            }

            cursor = page.next;
        } while (cursor !== undefined);

        return undefined;
    }

    /** A computer and a folder on it, as people read them: "Macbook in ~/work/app", "This server in ~/pi-pocket". */
    #where(runner: string | undefined, cwd: string): string {
        if (runner === undefined) {
            return `${this.#app.computerTitle(THIS_SERVER)} in ${homePath(cwd)}`;
        }

        const home = this.#app.runners.stored(runner)?.platform?.home;
        const short =
            home !== undefined &&
            (cwd === home || cwd.startsWith(`${home}/`) || cwd.startsWith(`${home}\\`))
                ? `~${cwd.slice(home.length)}`
                : cwd;

        return `${this.#app.runners.name(runner)} in ${short}`;
    }

    /**
     * The repository folder `cwd` is a checkout of, on computer `runner` (undefined: this server), for `SessionMeta.repo`.
     * Undefined when there is none, or the lookup failed or took too long (`repo.ts`): it never fails a session.
     */
    async repoOf(
        runner: string | undefined,
        cwd: string,
        id?: ConversationId,
    ): Promise<string | undefined> {
        try {
            return runner === undefined
                ? await localRepo(cwd)
                : await remoteRepo(
                      this.#app.runners.env(
                          runner,
                          cwd,
                          id === undefined ? undefined : this.#app.runnerScope(id),
                      ),
                      cwd,
                      context,
                  );
        } catch {
            return undefined;
        }
    }

    /** The repository lookups that have not saved their answer yet (`recordRepo`). */
    readonly #noting = new Set<Promise<void>>();

    /**
     * Note session `id`'s repository (`SessionMeta.repo`) for its folder `cwd`, after it was made or moved: in the
     * background, so nothing waits for git. A folder that changed again meanwhile keeps the newer answer.
     */
    recordRepo(id: ConversationId, cwd: string): Promise<void> {
        const app = this.#app;
        const runner = app.sessionMeta(id)?.runner;

        const noting: Promise<void> = this.repoOf(runner, cwd, id)
            .then((repo) =>
                app.commit(async (tx) => {
                    const meta = (await app.sessionsIn(tx)).items[String(id)];

                    if (meta === undefined || meta.cwd !== cwd || meta.repo === repo) {
                        return;
                    }

                    if (repo === undefined) {
                        delete meta.repo;
                    } else {
                        meta.repo = repo;
                    }
                }, context),
            )
            .catch((error: unknown) => app.log(`repository of ${cwd}: ${describe(error)}`))
            .finally(() => this.#noting.delete(noting));

        this.#noting.add(noting);

        return noting;
    }

    /** Every repository lookup started so far has saved its answer (`recordRepo`): no save of theirs is on its way. */
    async reposNoted(): Promise<void> {
        await Promise.all(this.#noting);
    }

    /**
     * The folder the copy sheet suggests for a copy of session `id` on computer `runner` (null: this server): on the
     * session's own computer, its folder; on another, the folder of the newest session there in the same repository,
     * else of the newest one there in a folder of the same name, else home. Read from the session catalogue only.
     */
    copySuggestion(
        id: ConversationId,
        user: User,
        runner: string | null,
    ): { cwd: string; reason: "current" | "repository" | "name" | "home" } {
        const app = this.#app;

        this.#requireForkable(id, user);
        const meta = app.sessionMeta(id)!;
        const target = runner ?? undefined;

        if (target !== undefined) {
            app.runners.require(target);
        }

        app.policy.requireStart(user, target ?? THIS_SERVER);

        if (target === meta.runner) {
            return { cwd: app.cwdOf(id), reason: "current" };
        }

        const last = (path: string) => path.split(/[\\/]/).findLast((part) => part !== "") ?? "";
        const name = last(app.cwdOf(id)).toLowerCase();
        const there = Object.entries(app.sessionCatalogue())
            .filter(
                ([each, other]) =>
                    other.runner === target &&
                    other.pip === undefined &&
                    each !== String(id) &&
                    app.canSee(user, Number(each) as unknown as ConversationId),
            )
            .map(([, other]) => other)
            .sort((a, b) => b.updatedAt - a.updatedAt);
        const same =
            meta.repo === undefined ? undefined : there.find((other) => other.repo === meta.repo);

        if (same !== undefined) {
            return { cwd: same.cwd, reason: "repository" };
        }

        const named =
            name === "" ? undefined : there.find((other) => last(other.cwd).toLowerCase() === name);

        if (named !== undefined) {
            return { cwd: named.cwd, reason: "name" };
        }

        return {
            cwd:
                target === undefined
                    ? homedir()
                    : (app.runners.stored(target)?.platform?.home ?? "~"),
            reason: "home",
        };
    }

    /**
     * Forks are new sessions: who may start one may fork, from a session they can steer. Where the fork goes decides
     * who may start it there (`#destination`, `copySuggestion`).
     */
    #requireForkable(id: ConversationId, user: User): void {
        const app = this.#app;

        app.requireSteer(user, id);

        if (app.sessionMeta(id) === undefined) {
            throw new HttpError(400, "Only sessions can be forked");
        }

        // The fork works in this session's folder: a remote one is the owner's to start sessions in.
        app.requireWorkspaceOwner(user, app.cwdOf(id));

        // A fork would carry PiP's tools and none of PiP: they act as PiP's person, which a fork is not.
        if (app.sessionMeta(id)?.pip !== undefined) {
            throw new HttpError(400, "PiP's conversation cannot be forked. Start fresh instead.");
        }
    }

    /**
     * Where a copy of session `id` runs: on the computer and in the folder `place` names, else where the session runs.
     * A copy is a new session there: only people who may start sessions on that computer may copy to it (`access.ts`
     * `mayStart`), also from a session shared with them, and the folder must be there. A
     * computer that is gone or offline fails with its name; the copy is never made here instead.
     */
    async #destination(
        id: ConversationId,
        user: User,
        place: CopyPlaceRequest | undefined,
        worktree: boolean,
        signal?: AbortSignal,
    ): Promise<Destination> {
        const app = this.#app;
        const meta = app.sessionMeta(id)!;
        const own = { runner: meta.runner, cwd: (await app.agentState(id))?.cwd ?? meta.cwd };
        const runner = place?.runner === undefined ? own.runner : (place.runner ?? undefined);

        if (runner !== undefined && app.runners.stored(runner) === undefined) {
            throw new HttpError(403, "That computer is not linked to this server.");
        }

        // A copy is a new session there: who may start one there may copy to it.
        app.policy.requireStart(user, runner ?? THIS_SERVER);

        const asked = place?.cwd?.trim() || undefined;
        let cwd: string;

        if (runner === undefined) {
            const requested = asked ?? (own.runner === undefined ? own.cwd : app.defaultCwd);

            app.requireWorkspaceOwner(user, requested);
            cwd = await app.resolveCwd(requested, signal);
        } else {
            cwd =
                asked === undefined && runner === own.runner
                    ? own.cwd
                    : await app.runners.checkFolder(runner, asked ?? "~");
        }

        const moved = runner !== own.runner || cwd !== own.cwd;

        return { runner, cwd, worktree, ...(moved ? { from: own } : {}) };
    }

    /**
     * Start a session from this one's history through entry `at`, or from none of it, named after this one with
     * `label`; in a git worktree of its own when asked.
     */
    async #branch(
        id: ConversationId,
        user: User,
        branch: {
            at: number | undefined;
            label: string;
            agent?: AgentChange;
            worktree: boolean;
            place?: CopyPlaceRequest | undefined;
            resend?: Resend;
        },
        signal?: AbortSignal,
    ): Promise<ConversationId> {
        const meta = this.#app.sessionMeta(id)!;
        const sourceTitle = meta.title ?? "New session";
        const title = `${sourceTitle} · ${branch.label}`.slice(0, MAX_TITLE);
        const destination = await this.#destination(
            id,
            user,
            branch.place,
            branch.worktree,
            signal,
        );

        // A workspace has no git of its own here: said before anything is approved or copied.
        if (
            branch.worktree &&
            destination.runner === undefined &&
            this.#app.workspaceScheme(destination.cwd) !== undefined
        ) {
            throw new HttpError(400, "Remote workspaces do not support worktrees.");
        }

        const runner = destination.runner;
        const runnerPermission = runner === undefined ? undefined : randomUUID();

        // Approve before git or copies use the folder: the copy inherits this session's approval (renewed first when
        // locked); on another computer, it starts as a new session there would. The worktree is the copy's own folder.
        const approved = await this.#app.approveFrom(user, id, destination.cwd, runner, signal);

        // Given up while it waited: no copy is made.
        signal?.throwIfAborted();

        return this.#sessions.inPlace(
            destination.cwd,
            branch.worktree,
            title,
            async (place) => {
                const copy = await this.#fork(id, user, {
                    ...branch,
                    title,
                    sourceTitle,
                    place,
                    destination,
                    runnerPermission,
                    check: approved.check,
                });

                approved.keep(copy, destination.cwd);

                return copy;
            },
            {
                isOwner: this.#app.policy.isOwner(user),
                ...(runner === undefined || runnerPermission === undefined
                    ? {}
                    : {
                          remote: {
                              runner,
                              scope: { id: runnerPermission, folder: destination.cwd },
                          },
                      }),
            },
        );
    }

    async #approvedUploads(id: ConversationId) {
        const app = this.#app;
        const allows = app.workspace.uploadGrant(id);
        const own = String(id) + "/";
        const issued = (await app.harness.snapshot(IssuedUploadsDoc, id, context))?.files ?? {};

        return (ref: string) =>
            allows(
                ref,
                ref.startsWith(own) && Object.hasOwn(issued, ref.slice(own.length))
                    ? issued[ref.slice(own.length)]
                    : undefined,
            );
    }

    async resendGrants(id: ConversationId, resend: Resend): Promise<Set<string>> {
        const refs = new Set<string>();

        if (
            resend.uploadsApproved === true &&
            resend.contentByRef &&
            Array.isArray(resend.uploads)
        ) {
            const allows = this.#app.workspace.uploadGrant(id);

            for (const ref of new Set(resend.uploads)) {
                if (
                    typeof ref === "string" &&
                    sameContent(await allows(ref), uploadContent(resend.contentByRef[ref]))
                ) {
                    refs.add(ref);
                }
            }
        }

        return refs;
    }

    /** Only placed inputs in the durable branch through `at` can pass their uploads on. */
    async #forkUploads(
        id: ConversationId,
        at: number | undefined,
        resend?: Resend,
    ): Promise<Record<string, UploadContent>> {
        const app = this.#app;
        const inherited = app.sessionMeta(id)?.inheritedUploads;
        const refs = new Set<string>();

        if (
            at !== undefined &&
            (inherited?.length || existsSync(join(app.dataDir, "uploads", String(id))))
        ) {
            const source = await app.conversation(id);
            let cursor: Cursor | undefined;

            do {
                const page = await source.entries(
                    { maxEntryId: at as unknown as EntryId },
                    32,
                    cursor,
                    context,
                );

                for (const entry of page.items) {
                    for (const ref of uploadRefs(entry)) {
                        refs.add(ref);
                    }
                }

                cursor = page.next;
            } while (cursor !== undefined);
        }

        const content: Record<string, UploadContent> = {};

        if (refs.size === 0 && !resend?.uploads?.length) {
            return content;
        }

        const allowed = await this.#approvedUploads(id);

        for (const ref of new Set([...refs, ...(resend?.uploads ?? [])])) {
            const verified = await allowed(ref);

            if (verified && (refs.has(ref) || sameContent(verified, resend?.contentByRef?.[ref]))) {
                content[ref] = verified;
            }
        }

        return content;
    }

    /**
     * Make the fork in `place`. It starts its own chat, with the pins of messages it inherited; both sessions get an
     * activity line about it. With `resend`, the fork comes with the task that sends that message.
     */
    async #fork(
        id: ConversationId,
        user: User,
        fork: {
            at: number | undefined;
            title: string;
            sourceTitle: string;
            agent?: AgentChange;
            place: Place;
            destination: Destination;
            runnerPermission?: string;
            resend?: Resend;
            /** What allowed the copy, checked again where it is saved (`app.ts` `Approved`). */
            check: () => void;
        },
    ): Promise<ConversationId> {
        const app = this.#app;
        const source = await app.agentState(id);
        // The worktree and the copied files took time: the copy is saved only for who may still make it.
        const saving = checkedContext(context, fork.check);
        const { at, title, place, destination } = fork;
        const inheritedUploadContent = await this.#forkUploads(id, at, fork.resend);
        // A copy runs on the computer it was sent to: one on another computer with the extensions that work there, one
        // here with all of them, also when its session ran elsewhere (the inherited list goes). A fresh one copies no
        // agent state.
        const runner = destination.runner;
        const fromRunner = app.sessionMeta(id)?.runner !== undefined;
        // Always the folder it runs in now: a fork's agent state is the one at its entry (`AgentDoc` forks `asOf`), whose
        // folder can be from before the session moved or was copied to another computer, and is no folder there.
        const agent: AgentChange = { ...fork.agent, cwd: place.cwd };
        const recallEnabledAtFork = at !== undefined && app.transcriptRecall.enabled();
        const hasSourceCompactionAnchors =
            recallEnabledAtFork &&
            (await app.harness.snapshot(CompactionAnchorsDoc, id, context)) !== undefined;

        const runnerPermission = fork.runnerPermission;

        const from = destination.from;
        const moved =
            from === undefined
                ? undefined
                : `made this copy to run on ${this.#where(runner, place.cwd)}. Paths earlier in this conversation were on ${this.#where(from.runner, from.cwd)}`;

        const init: ConversationCreateOptions["init"] = async (tx, forked) => {
            // Where it is saved: they may still steer the session and fork it (`steeringUser`).
            const current = this.#queue.requireRequester(id, user.id);

            this.#requireForkable(id, current);

            if (runner === undefined) {
                app.requireWorkspaceOwner(current, place.cwd);
            }

            await this.#initFork(tx, id, user, forked, {
                at,
                title,
                cwd: place.cwd,
                worktree: place.worktree,
                // A copy is a new session: it starts private, without the shares of the original.
                ...(runner === undefined ? {} : { runner, runnerPermission }),
                fromRunner,
                ...(moved === undefined ? {} : { moved }),
                ...(fork.resend === undefined ? {} : { resend: fork.resend }),
                inheritedUploadContent,
            });

            if (at === undefined) {
                return;
            }

            if (app.transcriptRecall.enabled()) {
                // Compaction provenance anchors past the fork point belong only to the parent's later history.
                if (hasSourceCompactionAnchors) {
                    const compactionAnchors = await tx.doc(CompactionAnchorsDoc, forked);

                    if (app.transcriptRecall.enabled()) {
                        compactionAnchors.epochs = compactionAnchors.epochs
                            .filter((epoch) => epoch.tail <= at && epoch.firstKept <= at)
                            .map((epoch) => {
                                const points = epoch.points
                                    .map((point) => {
                                        const sources = point.sources.filter(
                                            (sourceId) => sourceId <= at,
                                        );

                                        if (sources.length === 0) {
                                            return undefined;
                                        }

                                        const clipped = point.clipped?.filter(
                                            (sourceId) => sourceId <= at,
                                        );

                                        return {
                                            section: point.section,
                                            index: point.index,
                                            sources,
                                            ...(clipped !== undefined && clipped.length > 0
                                                ? { clipped }
                                                : {}),
                                        };
                                    })
                                    .filter((point) => point !== undefined);

                                return { ...epoch, points };
                            });
                    }
                } else {
                    await tx.retireDoc(CompactionAnchorsDoc, forked);
                }

                // Re-check after awaiting storage I/O so an opt-out mid-fork never leaves live recall docs.
                if (!app.transcriptRecall.enabled()) {
                    await tx.retireDoc(CompactionAnchorsDoc, forked);
                }
            } else {
                // While Total Recall is off, never create recall docs on forks and retire any
                // fork-copied docs inherited from an earlier opt-in so stale metadata is never resurrected.
                await tx.retireDoc(CompactionAnchorsDoc, forked);
            }

            // A fork's recall index starts from its parent's, cut at the fork point, when recall first needs it.
            await tx.retireDoc(RecallIndexDoc, forked);
        };

        const ownership = { kind: "ownerless" } as const;

        if (
            at !== undefined &&
            (await app.harness.snapshot(DeletedDoc, context))?.items[String(id)] !== undefined
        ) {
            throw new HttpError(409, "That session was removed.");
        }

        const forked =
            at === undefined
                ? // Before the first message there is nothing to fork: a new session that runs like this one.
                  await app.harness.createConversation(
                      {
                          ownership,
                          agent: {
                              ...(source?.model === undefined ? {} : { model: source.model }),
                              ...(source?.thinkingLevel === undefined
                                  ? {}
                                  : { thinkingLevel: source.thinkingLevel }),
                              ...(source?.instructions === undefined
                                  ? {}
                                  : { instructions: source.instructions }),
                              cwd: place.cwd,
                              ...agent,
                          },
                          init,
                      },
                      saving,
                  )
                : await (
                      await app.conversation(id)
                  )
                      .fork(at as unknown as EntryId, { ownership, agent, init }, saving)
                      .catch(async (error: unknown) => {
                          if (
                              !(error instanceof HttpError) &&
                              (await app.harness.snapshot(DeletedDoc, context))?.items[
                                  String(id)
                              ] !== undefined
                          ) {
                              throw new HttpError(409, "That session was removed.");
                          }

                          throw error;
                      });
        const where =
            place.worktree !== undefined
                ? ` into a worktree on ${place.worktree.branch}${place.skipped.length === 0 ? "" : ` (${place.skipped.length} big new files were not copied)`}`
                : from !== undefined
                  ? ` to run on ${this.#where(runner, place.cwd)}`
                  : "";

        await app.collab.activity(
            forked.id,
            user,
            `forked this from “${fork.sourceTitle}”${where}`,
            false,
        );
        await app.collab.activity(id, user, `forked “${title}” from this session${where}`, false);
        void this.recordRepo(forked.id, place.cwd);

        return forked.id;
    }

    /** Register the new session and keep only the pins and authors of the messages it inherited. */
    async #initFork(
        tx: Tx,
        id: ConversationId,
        user: User,
        forked: ConversationId,
        fork: {
            at: number | undefined;
            title: string | undefined;
            cwd: string;
            worktree: Worktree | undefined;
            /** Whom it starts shared with (`SessionMeta.sharedWith`); absent: no one. */
            sharedWith?: string[];
            /**
             * It takes the place of session `id` (Undo), and is no new session of `user`'s: it keeps when that session
             * was made, its starter (none: the owner's, as any session without one), the people it is shared with, and
             * what was set for it (`Kept`).
             */
            keeps?: Kept;
            /** The computer it runs on, with its permission there; absent: this server. */
            runner?: string;
            runnerPermission?: string;
            /** Its session ran on another computer. */
            fromRunner?: boolean;
            /** The note for Pi when it runs on another computer or folder than its session. */
            moved?: string;
            resend?: Resend;
            /** The uploads it may pass on, with their content (`#forkUploads`); absent: none. */
            inheritedUploadContent?: Record<string, UploadContent>;
        },
    ): Promise<void> {
        const app = this.#app;
        const { at, title, cwd, worktree, runner, runnerPermission, moved, resend } = fork;

        // Removed while the copy was made: its uploads may be on their way out (`session-cleanup.ts`).
        if ((await tx.doc(DeletedDoc)).items[String(id)] !== undefined) {
            throw new HttpError(409, "That session was removed.");
        }

        // This initializer only adds the new session's record.
        const sessions = await tx.doc(SessionsDoc);
        const now = Date.now();
        // A copy is a new session, made now: its maker's, shared with whom its maker chose, with nothing else of the
        // session's record.
        const kept: Kept =
            fork.keeps ??
            (fork.sharedWith === undefined
                ? { createdAt: now, createdBy: user.id }
                : { createdAt: now, createdBy: user.id, sharedWith: fork.sharedWith });

        sessions.items[String(forked)] = {
            cwd,
            ...(title === undefined ? {} : { title }),
            updatedAt: now,
            ...kept,
            forkedFrom: { id: Number(id), ...(at === undefined ? {} : { entryId: at }) },
            ...(fork.inheritedUploadContent === undefined
                ? {}
                : {
                      inheritedUploads: Object.keys(fork.inheritedUploadContent),
                      inheritedUploadContent: fork.inheritedUploadContent,
                  }),
            ...(runner === undefined ? {} : { runner, runnerPermission }),
            ...(worktree === undefined ? {} : { worktree }),
        };
        const forkedAgent = await tx.doc(AgentDoc, forked);

        if (runner !== undefined) {
            forkedAgent.extensions = app.remoteExtensions();
        } else if (fork.fromRunner === true) {
            // Copied from a session on another computer: here it runs with everything again.
            delete forkedAgent.extensions;
        }

        // Paths in the history it inherited are on the other computer, or in the other folder: Pi reads this with
        // its next message, before the one a resend sends.
        if (moved !== undefined && at !== undefined) {
            await tx.appendEntry(forked, {
                kind: NOTE_ENTRY,
                data: { text: moved, by: user.id, name: user.name },
                model: [
                    {
                        role: "user",
                        content: [{ type: "text", text: `[note] ${user.name} ${moved}` }],
                        timestamp: now,
                    },
                ],
            });
        }

        await app.memory.forked(tx, id, forked, title ?? "");

        if (resend !== undefined) {
            await tx.createTask(this.#resendTask, resend, {
                ownership: { kind: "conversation" },
                background: true,
                conversationId: forked,
            });
        }

        if (at === undefined) {
            // A new session, rather than a fork with inherited documents, gets plan mode and notes by hand.
            Object.assign(await tx.doc(PlanDoc, forked), copyJson(await tx.doc(PlanDoc, id)));
            Object.assign(await tx.doc(NotesDoc, forked), copyJson(await tx.doc(NotesDoc, id)));

            return;
        }

        // The copied chat is the parent's conversation, not this one's.
        const chat = await tx.doc(ChatDoc, forked);

        chat.messages.splice(0);
        const pins = await tx.doc(PinsDoc, forked);

        for (let index = pins.items.length - 1; index >= 0; index--) {
            const pin = pins.items[index]!;

            if (pin.entryId === undefined || pin.entryId > at) {
                pins.items.splice(index, 1);
            }
        }

        const authors = await tx.doc(AuthorsDoc, forked);

        for (const entryId of Object.keys(authors.entries)) {
            if (Number(entryId) > at) {
                delete authors.entries[entryId];
            }
        }
    }
}
