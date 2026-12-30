/**
 * What people ask of Pi: start and rename sessions, send messages (steer or queue), stop, withdraw, and change the
 * model, thinking level, or folder of a conversation; compact or reset its context and set its instructions; fork it,
 * or send a message again; set plan mode, a goal, or scheduled messages; and remove a session's worktree. Every
 * command checks who may do it, and changes others should know about become activity lines in the session's chat.
 * `Commands` sends messages, configures a conversation, and sets plan mode itself; the rest is in `commands/`.
 */
import { createHash, randomUUID } from "node:crypto";
import { basename } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
    clampThinkingLevel,
    type ImageContent,
    type ModelThinkingLevel,
    type TextContent,
} from "@earendil-works/pi-ai";
import {
    AgentDoc,
    type CompactionResult,
    type Conversation,
    type ConversationId,
    type EntryId,
    InboxDoc,
    type InputSubmissionDraft,
    LiveDoc,
    type ModelRef,
    type SubmissionId,
    type SubmissionRecord,
    type Task,
    type TaskId,
    type Tx,
} from "@earendil-works/pi-durable";
import type { PocketApp } from "./app.ts";
import type { User } from "./config.ts";
import { HeldDoc, PlanDoc, PlanDraftDoc, type Schedule, SubagentsDoc } from "./docs.ts";
import {
    NOTE_ENTRY,
    WIDGET_SEND_ENTRY,
    type WidgetSendData,
    widgetSendTag,
} from "./entry-format.ts";
import { describe, HttpError, optionalText } from "./errors.ts";
import { type Attachment, checkedUploads, uploadInput } from "./upload-references.ts";
import type { WorktreePreviewView } from "./worktree-storage.ts";
import type { Worktree } from "./worktrees.ts";
import { forModel, issuedModelImage } from "./model-images.ts";
import { homePath } from "./paths.ts";
import { isThinkingLevel, THINKING_LEVELS } from "./models.ts";
import { piGlobalSettings, rememberedLevel } from "./project-model.ts";
import { folders } from "./folders.ts";
import { expandPromptTemplate, expandSkillCommand } from "./prompts.ts";
import { clientKey, ownRequest, requestFor } from "./requests.ts";
import { afterStops, type CanSteer, type Interrupt, interruptTask, resendTask } from "./resend.ts";
import { Automations } from "./commands/automations.ts";
import { checkModel, Forks } from "./commands/fork.ts";
import { attachmentLine, MessagePrep } from "./commands/message-prep.ts";
import { RunQueue, type StopCause } from "./commands/queue.ts";
import { type Place, requireOtherComputersOffered, SessionCommands } from "./commands/sessions.ts";
import { switched } from "./agent-computers.ts";
import {
    type Dismissal,
    type Followed,
    followFailureTask,
    type Hiding,
    SubagentFailures,
} from "./commands/subagent-failures.ts";
import { configure as configureAgent } from "@earendil-works/pi-durable";
import { type ExtraPath, MAX_EXTRA_PATHS, type SessionScope } from "./runner-link/protocol.ts";
import type { Approved } from "./app.ts";
import { FOLDER_LEVELS, type FolderLevel } from "./config.ts";
import { type SessionMeta } from "./docs.ts";
import { attachmentsHeading } from "./entry-format.ts";
import { noteShares, THIS_SERVER } from "./access.ts";
import type { RoleWord } from "./rights.ts";

const context = BACKGROUND_CONTEXT;

export type { Attachment } from "./upload-references.ts";
export { dealtWith } from "./commands/subagent-failures.ts";
export { attachedFile } from "./commands/message-prep.ts";

export interface SubmitRequest {
    text: string;
    attachments?: Attachment[];
    /**
     * `steer` joins the running work after its current tool round; `interrupt` stops the run at once (as Stop does) and
     * sends the message to the idle conversation; anything else queues a follow-up while busy.
     */
    mode?: "steer" | "followUp" | "interrupt";
    /** Client-generated, so a retried POST does not submit twice. */
    requestId: string;
    /**
     * Whose message it is, as the tab that sends it knows (the person signed in there when it was sent). Over HTTP, a
     * message for another person than the one signed in is refused: a tab's retry after someone else signed in on
     * its browser would be a second message, theirs.
     */
    person?: string;
    /** Send the files the message mentions with `@` along with it, so Pi need not read them first. */
    inlineFiles?: boolean;
    /**
     * PiP only: the session a passage quoted in the message came from (Ask PiP by a selection). PiP gets which session
     * it is, unseen by people (`CONTEXT_BLOCK`).
     */
    about?: { session: number };
}

/** The extension that makes plan mode block changes; without it, plan mode would do nothing. */
const PLAN_EXTENSION = "pocket-plan";
/** What Pi is told when someone approves its plan. */
const PLAN_APPROVED = "The plan is approved. Go ahead and carry it out.";
/** Longest handoff note for a new context, and longest instructions for Pi. */
const MAX_HANDOFF = 20_000;
const MAX_INSTRUCTIONS = 8000;

export type { CopyPlaceRequest } from "./commands/fork.ts";

/** What someone who sees a session but may not share it is told (`access.ts` `mayShare`). */
const CANNOT_SHARE =
    "Only the person who started this session, whoever is in charge of its computer, or someone who shares what they were given there can share it.";
/** What someone is told whose share to end is no longer theirs to end as it is saved (`access.ts` `mayUnshare`). */
const CANNOT_UNSHARE =
    "Only whoever shared this session with them, its starter, or whoever is in charge of its computer can take it back.";

/**
 * One session `user` may share with one person, or take back from them, with how that person has it now (`Commands`
 * `sharingWith`). An archived session is not listed.
 */
export type SharingRow = {
    id: number;
    title: string;
    computer: string;
    /** Its computer's name, as the sheets show it. */
    computerName: string;
    cwd: string;
    /** The folder its access is judged by (`app.ts` `folderOf`): the list groups it under that one. */
    folder: string;
    /** When anything last happened in it, and when whoever asks last sent to Pi in it (`app.ts` `usedAt`). */
    updatedAt: number;
    usedAt?: number;
    starter: { id: string; name: string };
    /**
     * How they have it: they started it; they were invited to it alone; it is shared with them; they see every session
     * in its folder; they cannot have it (`reason`); or they do not have it.
     */
    state: "started" | "invited" | "shared" | "folder" | "blocked" | "none";
    /** Can whoever asks share it with them now, and take it back from them. */
    give: boolean;
    take: boolean;
    /** Who shared it with them, when that is known. */
    by?: { id: string; name: string };
    reason?: string;
};

/** What a viewer who asks what they can share is told: they share nothing. */
const VIEWERS_SHARE_NOTHING = "Viewers cannot share sessions. Ask to be made a user.";

/** One folder on a computer whoever asks is not in charge of, with how one person has it (`Commands` `sharingWith`). */
export type SharingFolder = {
    path: string;
    /** They were given it; and `sees`: they access every session in it. */
    has: boolean;
    sees: boolean;
    /** Can whoever asks give it to them now, take it back, and change `sees`. */
    give: boolean;
    take: boolean;
    see: boolean;
    /** Who gave it to them, when that is known. */
    by?: { id: string; name: string };
    /** What they have of it as one level (`config.ts` `FolderLevel`), and the levels whoever asks can set it to. */
    level: FolderLevel;
    levels: FolderLevel[];
};

/** A computer whoever asks uses and is not in charge of: the folders they can give one person there, or gave them. */
export type SharingComputer = {
    id: string;
    name: string;
    /** Why nothing can be given to that person there. */
    reason?: string;
    folders: SharingFolder[];
};

/**
 * What whoever asks can give on one computer, to each person there (`Commands` `sharingOn`): the grid of a computer
 * someone else is in charge of.
 */
export type SharingOn = {
    id: string;
    name: string;
    /** The people there is something to give to there, or to take back from, in the order of People. */
    people: {
        id: string;
        /** By session id: how they have each session whoever asks can share with them now, or take back from them. */
        sessions: Record<string, Pick<SharingRow, "state" | "give" | "take" | "by">>;
        /** The folders whoever asks can set to another level for them: to give, to take back, or to change. */
        folders: SharingFolder[];
    }[];
};

export class Commands {
    readonly #app: PocketApp;
    /**
     * Follows a person's message to a failed subagent to its end and settles the failure by it (`settle`): a task of the
     * parent's, beside its work, so a restart before the run ends still settles it, as the subagent's reports do Pi's
     * work. It finds the message by its request id, and never sends one (`followed`). Answered, the parent's activity
     * says who dealt with the failure. A message left in the queue by a run that failed ends it, settling nothing.
     * Defined in `commands/subagent-failures.ts` (`followFailureTask`).
     */
    readonly followTask: Task<Followed, { phase: "wait" }, null, object>;
    /** An Interrupt (`submit`, `moveQueued`): it stops the run it was made for, by that run's id. */
    readonly interruptTask: Task<Interrupt, { phase: "send" }, null, object>;

    readonly resendTask: ReturnType<typeof resendTask>;
    readonly #canSteer: CanSteer;
    readonly #sessions: SessionCommands;
    readonly #prep: MessagePrep;
    readonly #failures: SubagentFailures;
    readonly #queue: RunQueue;
    readonly #automations: Automations;
    readonly #forks: Forks;

    constructor(app: PocketApp) {
        this.#app = app;
        this.#canSteer = (id, by) => app.steeringUser(id, by) !== undefined;
        this.resendTask = resendTask(this.#canSteer, (id, resend) =>
            this.#forks.resendGrants(id, resend),
        );
        this.interruptTask = interruptTask(
            async (run, context, allowed) => {
                const harness = this.#app.harness;
                const task = run as unknown as TaskId;
                const record = await harness.getTask(task, context);

                if (record === undefined || record.state.status === "terminal" || !allowed()) {
                    return;
                }

                await harness.abortTask(task, context);
                await harness.waitForTask(task, context);
            },
            this.#canSteer,
            (tx, id, behindInterrupts) => this.#queue.gate(tx, id, behindInterrupts),
        );
        this.followTask = followFailureTask(app);
        this.#sessions = new SessionCommands(app);
        this.#prep = new MessagePrep(app);
        this.#failures = new SubagentFailures(app, this.followTask);
        this.#queue = new RunQueue(app, this.#canSteer, this.interruptTask);
        this.#automations = new Automations(app);
        this.#forks = new Forks(app, this.#sessions, this.#prep, this.#queue, this.resendTask);
    }

    /** Start a session in a folder; with `worktree`, in a git worktree of its own made from that folder. */
    createSession(
        user: User,
        request: { cwd?: string; title?: string; worktree?: unknown; runner?: unknown },
        options: Parameters<SessionCommands["createSession"]>[2] = {},
    ): Promise<{ id: ConversationId }> {
        return this.#sessions.createSession(user, request, options);
    }

    /** Start a worktree session that the person can cancel (`SessionCommands.createCancellable`). */
    createCancellable(
        ...args: Parameters<SessionCommands["createCancellable"]>
    ): Promise<{ id: ConversationId }> {
        return this.#sessions.createCancellable(...args);
    }

    cancelStart(user: User, key: string): boolean {
        return this.#sessions.cancelStart(user, key);
    }

    /**
     * Run `create` with the folder a new session works in: `cwd` itself, or, when `isolated`, the matching folder in a
     * new git worktree of its own, discarded when `create` fails (`SessionCommands.inPlace`).
     */
    inPlace<T>(
        cwd: string,
        isolated: boolean,
        label: string,
        create: (place: Place) => Promise<T>,
        options?: {
            isOwner?: boolean;
            signal?: AbortSignal;
            remote?: { runner: string; scope: SessionScope };
        },
    ): Promise<T> {
        return this.#sessions.inPlace(cwd, isolated, label, create, options);
    }

    previewWorktree(user: User, cwd?: string, signal?: AbortSignal): Promise<WorktreePreviewView> {
        return this.#sessions.previewWorktree(user, cwd, signal);
    }

    previewConversationWorktree(
        id: ConversationId,
        user: User,
        signal?: AbortSignal,
    ): Promise<WorktreePreviewView> {
        return this.#sessions.previewConversationWorktree(id, user, signal);
    }

    /** Continue one of Pi's sessions from the terminal here (`pi-sessions.ts`). */
    continuePiSession(
        user: User,
        path: string,
        options: Parameters<SessionCommands["continuePiSession"]>[2] = {},
    ): Promise<{ id: ConversationId; notes?: string[] }> {
        return this.#sessions.continuePiSession(user, path, options);
    }

    isWorktreeInFlight(
        worktree: Worktree,
        options?: { ignoreSelfRemoving?: string },
    ): "removing" | "moving" | "placing" | undefined {
        return this.#sessions.isWorktreeInFlight(worktree, options);
    }

    /** Remove a session's worktree folder; its branch stays. One with uncommitted changes stays too, unless `force`. */
    removeWorktree(
        id: ConversationId,
        user: User,
        force: unknown,
        options?: Parameters<SessionCommands["removeWorktree"]>[3],
    ): Promise<void> {
        return this.#sessions.removeWorktree(id, user, force, options);
    }

    /** Wait for a saved replacement only if Remove worktree is taking the run's folder. */
    worktreeFolderFor(id: ConversationId, cwd: string, signal?: AbortSignal): Promise<string> {
        return this.#sessions.worktreeFolderFor(id, cwd, signal);
    }

    releaseCompletedWorktree(
        id: ConversationId,
        worktree: Worktree,
        options: Parameters<SessionCommands["releaseCompletedWorktree"]>[2],
    ): ReturnType<SessionCommands["releaseCompletedWorktree"]> {
        return this.#sessions.releaseCompletedWorktree(id, worktree, options);
    }

    /** Run `remove` as the one removal of `worktree` (`SessionCommands.whileRemoving`). */
    whileRemoving<T>(
        worktree: Worktree,
        remove: () => Promise<T>,
        options?: { again?: boolean; runner?: string | undefined },
    ): Promise<T> {
        return this.#sessions.whileRemoving(worktree, remove, options);
    }

    /** At start: undo the worktrees that a stop left half made (`SessionCommands.recoverWorktrees`). */
    get stopping(): boolean {
        return this.#sessions.stopping;
    }

    removalsSettled(): Promise<void> {
        return this.#sessions.removalsSettled();
    }

    recoverWorktrees(): Promise<void> {
        return this.#sessions.recoverWorktrees();
    }

    /** Go on with the removal of a released worktree that began (`SessionCommands.continueWorktreeRelease`). */
    continueWorktreeRelease(
        ...args: Parameters<SessionCommands["continueWorktreeRelease"]>
    ): ReturnType<SessionCommands["continueWorktreeRelease"]> {
        return this.#sessions.continueWorktreeRelease(...args);
    }

    /** At start: finish the worktree removals that a stop cut off (`SessionCommands.finishWorktreeRemovals`). */
    finishWorktreeRemovals(): Promise<void> {
        return this.#sessions.finishWorktreeRemovals();
    }

    /** The model and thinking level a new session starts with now. */
    defaultModel(): { model?: ModelRef; thinkingLevel?: ModelThinkingLevel } {
        return this.#sessions.defaultModel();
    }

    /**
     * Whom session `id` is shared with, and whom it can be: everyone who may use its computer, but who is in charge of
     * it and its starter, who have it anyway. Someone it is shared with already who may not use the computer (they came
     * with an invite, or are no longer chosen) is listed too, as `notChosen`: they keep it until taken off. For who may
     * share it (`access.ts` `mayShare`); to anyone else who sees it, 403; to whom it is hidden, 404. `locked`: a share
     * that is not `user`'s to end (`mayUnshare`), which a save of theirs leaves as it is. Who asks is not listed.
     */
    sharing(
        id: ConversationId,
        user: User,
    ): {
        sharedWith: string[];
        people: {
            id: string;
            name: string;
            role: User["role"];
            /** What the page asks of the role (`roles.ts` `roleSaid`). */
            owner: boolean;
            prompts: boolean;
            /** The one word the page says of them (`rights.ts` `roleWord`). */
            word: RoleWord;
            notChosen?: true;
            /** They see it anyway: it is in a folder they see every session of (`access.ts` `seesFolder`). */
            byFolder?: true;
            /** Shared with them by someone else: not `user`'s to end (`access.ts` `mayUnshare`). */
            locked?: true;
        }[];
        computer: string;
    } {
        const app = this.#app;
        const root = app.rootOf(id);
        const meta = app.sessionMeta(root);

        app.requireSee(user, root);

        if (meta === undefined) {
            throw new HttpError(404, "Not a session");
        }

        if (!app.policy.mayShare(user, String(root))) {
            throw new HttpError(403, CANNOT_SHARE);
        }

        const computer = meta.runner ?? THIS_SERVER;
        const starter = app.policy.starter(meta);

        // As the policy counts it: a share still saved for someone who is leaving the computer is not theirs.
        const shared = app.policy.sharedNow(computer, meta.sharedWith ?? []);
        const people = app.config.users
            .filter(
                (person) =>
                    !app.policy.inCharge(person, computer) &&
                    person.id !== starter &&
                    person.id !== user.id &&
                    (app.policy.mayUse(person, computer) || shared.includes(person.id)),
            )
            .map((person) => ({
                id: person.id,
                name: person.name,
                ...app.policy.said(person),
                ...(app.policy.mayUse(person, computer) ? {} : { notChosen: true as const }),
                ...(app.seesByFolder(person, root) ? { byFolder: true as const } : {}),
                ...(shared.includes(person.id) &&
                !app.policy.mayUnshare(user, String(root), person.id)
                    ? { locked: true as const }
                    : {}),
            }));

        return {
            // Only the people listed: an id of someone who left, or who is in charge now, is not sent back on a save.
            sharedWith: shared.filter((id) => people.some((person) => person.id === id)),
            people,
            computer: app.computerTitle(computer),
        };
    }

    /**
     * Share session `id` with exactly `people` (person ids), one at a time: for who may share it (`access.ts`
     * `mayShare`). Each must be able to use the session's computer; who is in charge of it sees every session there
     * anyway, and the starter has it, so neither is kept. Someone it is shared with already stays without that, until
     * taken off. A share that is not `user`'s to end (`mayUnshare`: someone else made it, and `user` neither started
     * the session nor is in charge of its computer) stays whatever the list says. Someone taken off leaves it at once
     * (`app.accessChanged`), and the tasks they set up on it go to who is in charge of its computer, in the same save.
     */
    async shareSession(id: ConversationId, user: User, people: unknown): Promise<string[]> {
        const app = this.#app;
        const root = app.rootOf(id);
        const meta = app.sessionMeta(root);

        app.requireSee(user, root);

        if (meta === undefined) {
            throw new HttpError(404, "Not a session");
        }

        if (!app.policy.mayShare(user, String(root))) {
            throw new HttpError(403, CANNOT_SHARE);
        }

        if (
            !Array.isArray(people) ||
            people.length > 200 ||
            !people.every((each): each is string => typeof each === "string")
        ) {
            throw new HttpError(400, "people must be a list of person ids.");
        }

        const computer = meta.runner ?? THIS_SERVER;
        const starter = app.policy.starter(meta);
        const shared: string[] = [];
        const had = new Set(meta.sharedWith ?? []);
        // Who is leaving its computer (no longer chosen there, their shares not taken back yet) no longer has it.
        const before = new Set(app.policy.sharedNow(computer, [...had]));

        for (const each of new Set(people)) {
            const person = app.config.userById(each);

            if (person === undefined) {
                throw new HttpError(400, "That person is not on this server.");
            }

            if (app.policy.inCharge(person, computer) || person.id === starter) {
                continue;
            }

            // Their share is ending (`access-changes.ts` `#finishLeaving`): this save does not keep it.
            if (had.has(person.id) && !before.has(person.id)) {
                continue;
            }

            if (!before.has(person.id) && !app.policy.mayUse(person, computer)) {
                const place = app.computerName(computer);

                throw new HttpError(
                    400,
                    app.policy.inCharge(user, computer)
                        ? `${person.name} cannot use ${place}: choose them for it first.`
                        : `${person.name} cannot use ${place}. Whoever is in charge of it chooses who uses it.`,
                );
            }

            shared.push(person.id);
        }

        // Asked as it is saved: a share someone else made since is not ended by a list that never had it.
        return await this.#saveShares(root, user, meta.runner, (now) => [
            ...shared,
            ...now.filter(
                (each) =>
                    !shared.includes(each) && !app.policy.mayUnshare(user, String(root), each),
            ),
        ]);
    }

    /**
     * Save whom session `root` is shared with: `next` gives the new list from the list as it is when this is saved, so a
     * change of one person and a change of another made at the same moment both count. Who is leaving its computer, or
     * may no longer use it, is not shared with anew. Whoever it takes off hands the tasks they set up on the session to
     * who is in charge of its computer, in the same save.
     *
     * Whether the change is `user`'s to make is asked here again, as it is saved: someone it adds only while `user` may
     * share the session (`access.ts` `mayShare`), and someone it takes off only while that share is `user`'s to end
     * (`mayUnshare`). The caller asked before; this save may have waited behind another, and the right may be gone.
     * Refused, nothing is saved.
     */
    async #saveShares(
        root: ConversationId,
        user: User,
        runner: string | undefined,
        next: (now: readonly string[]) => string[],
    ): Promise<string[]> {
        const app = this.#app;
        const computer = runner ?? THIS_SERVER;
        // Who it is shared with by the policy's rule: not who is leaving its computer (`access.ts` `sharedNow`).
        const shared = (list: readonly string[]): string[] => app.policy.sharedNow(computer, list);
        let saved: string[] = [];
        // Whom it was shared with as this change was saved, but who is leaving its computer.
        let was: string[] = [];
        let handed: [string, Map<string, string>][] = [];

        await app.commit(async (tx) => {
            const sessions = await app.sessionsIn(tx);
            const item = sessions.items[String(root)];

            if (item === undefined) {
                throw new HttpError(404, "Not a session");
            }

            // Checked again here, as it is saved: someone no longer chosen for its computer since the check above is
            // not shared with anew, and never someone who is leaving it.
            const now = [...(item.sharedWith ?? [])];
            const wanted = next(now);

            if (
                wanted.some((each) => !now.includes(each)) &&
                !app.policy.mayShare(user, String(root))
            ) {
                throw new HttpError(403, CANNOT_SHARE);
            }

            // Whom `user` takes off: not who only leaves the list because they are leaving its computer.
            if (
                shared(now).some(
                    (each) =>
                        !wanted.includes(each) && !app.policy.mayUnshare(user, String(root), each),
                )
            ) {
                throw new HttpError(403, CANNOT_UNSHARE);
            }

            was = shared(now);

            saved = shared(wanted).filter(
                (each) => now.includes(each) || app.policy.mayUse({ id: each }, computer),
            );

            if (saved.length === 0) {
                delete item.sharedWith;
            } else {
                item.sharedWith = saved;
            }

            // Whoever saves it shared it with the people who are new in it: a share of theirs to end (`mayUnshare`).
            noteShares(
                item,
                saved.filter((each) => !now.includes(each)),
                user.id,
            );

            // Whoever this save takes off hands the tasks they set up on the session to who is in charge of its
            // computer, in this same save: nothing that cuts it short leaves a task with someone who lost the session.
            // Who still has it another way (by its folder, or invited to it) keeps theirs (`access-changes.ts` `handTasks`).
            const lost: [string, Map<string, string>][] = [];

            for (const each of now) {
                if (!saved.includes(each)) {
                    lost.push([
                        each,
                        await app.accessChanges.handTasks(tx, sessions, each, {
                            only: String(root),
                        }),
                    ]);
                }
            }

            handed = lost;
        }, context);

        for (const [person, lost] of handed) {
            app.worksFor(person, lost);
        }

        const added = saved.filter((each) => !was.includes(each));
        const removed = was.filter((each) => !saved.includes(each));
        const names = (ids: string[]) =>
            ids.map((each) => app.config.userById(each)?.name ?? "someone").join(", ");

        if (added.length > 0) {
            await app.collab.activity(root, user, `shared the session with ${names(added)}`);
        }

        if (removed.length > 0) {
            await app.collab.activity(
                root,
                user,
                `stopped sharing the session with ${names(removed)}`,
            );
        }

        return saved;
    }

    /**
     * Whom `user` shares sessions with one person at a time: `personId`, as `user` sees them in People. A viewer shares
     * nothing, and is told so before the person is looked up; someone not in their People is no person to them.
     */
    #sharee(user: User, personId: string): User {
        const app = this.#app;

        if (!app.policy.prompts(user)) {
            throw new HttpError(403, VIEWERS_SHARE_NOTHING);
        }

        const person = app.people(user).some((each) => each.id === personId)
            ? app.config.userById(personId)
            : undefined;

        if (person === undefined) {
            throw new HttpError(404, "No such person.");
        }

        if (person.id === user.id) {
            throw new HttpError(400, "That is you: your sessions are yours already.");
        }

        return person;
    }

    /**
     * Session `id` when it is `user`'s to share (`access.ts` `mayShare`), or, with `from`, to take back from that
     * person (`mayUnshare`); one hidden from them is no session to them.
     */
    #sharable(
        user: User,
        id: ConversationId,
        from?: string,
    ): { root: ConversationId; meta: SessionMeta } {
        const app = this.#app;
        const root = app.rootOf(id);
        const meta = app.sessionMeta(root);

        if (
            meta === undefined ||
            !app.canSee(user, root) ||
            !(
                app.policy.mayShare(user, String(root)) ||
                (from !== undefined && app.policy.mayUnshare(user, String(root), from))
            )
        ) {
            throw new HttpError(404, "Not a session you can share.");
        }

        return { root, meta };
    }

    /** A person as a row names them; undefined for one who is gone. */
    #named(id: string | undefined): { id: string; name: string } | undefined {
        const found = id === undefined ? undefined : this.#app.config.userById(id);

        return found === undefined ? undefined : { id: found.id, name: found.name };
    }

    /** A computer's name, as the sheets show it. */
    #placed(computer: string): string {
        return this.#app.computerTitle(computer);
    }

    /**
     * Of `list` (the session list as `user` is told it: `app.ts` `sessions`), the sessions `user` may share with
     * `person` (`access.ts` `mayShare`) or take back from them (`mayUnshare`), each with how `person` has it now; none
     * of them archived. One on a computer `person` is in charge of is left out: every one there is theirs, and that
     * computer is added to `charge`, by name.
     */
    #sharingRows(
        user: User,
        person: User,
        list: ReturnType<PocketApp["sessions"]>,
        charge: Map<string, string>,
    ): SharingRow[] {
        const app = this.#app;

        return list.flatMap((row): SharingRow[] => {
            const id = row.id as unknown as ConversationId;
            const meta = app.sessionMeta(id);
            const computer = row.runner ?? THIS_SERVER;

            if (
                meta === undefined ||
                meta.archived === true ||
                (row.mayShare !== true && !app.policy.mayUnshare(user, String(id), person.id))
            ) {
                return [];
            }

            const mine = app.policy.inCharge(user, computer);
            const name = this.#placed(computer);

            if (app.policy.inCharge(person, computer)) {
                charge.set(computer, name);

                return [];
            }

            const starter = app.policy.starter(meta);
            const state: SharingRow["state"] =
                person.sessions?.includes(String(id)) === true
                    ? "invited"
                    : starter === person.id
                      ? "started"
                      : app.policy.hasShare(person, String(id))
                        ? "shared"
                        : app.seesByFolder(person, id)
                          ? "folder"
                          : app.policy.mayUse(person, computer)
                            ? "none"
                            : "blocked";
            const by = state === "shared" ? this.#named(meta.sharedBy?.[person.id]) : undefined;

            return [
                {
                    id: row.id,
                    title: meta.title ?? "New session",
                    computer,
                    computerName: name,
                    cwd: meta.cwd,
                    folder: app.folderOf(id)?.path ?? meta.cwd,
                    updatedAt: meta.updatedAt,
                    ...(row.usedAt === undefined ? {} : { usedAt: row.usedAt }),
                    starter: this.#named(starter) ?? { id: starter, name: "someone" },
                    state,
                    // One they have by its folder can be shared with them as well: it stays when the folder goes.
                    give: row.mayShare === true && (state === "none" || state === "folder"),
                    // A share ends for who made it, the session's starter, and who is in charge of its computer
                    // (`mayUnshare`); one they started, or were invited to alone, only for who is in charge
                    // (`access-changes.ts` `revokeSession`).
                    take:
                        state === "shared"
                            ? app.policy.mayUnshare(user, String(id), person.id)
                            : mine && (state === "started" || state === "invited"),
                    ...(by === undefined ? {} : { by }),
                    ...(state === "blocked"
                        ? {
                              reason:
                                  person.sessions === undefined
                                      ? `cannot use ${name}`
                                      : "invited to one session only",
                          }
                        : {}),
                },
            ];
        });
    }

    /**
     * The folders `user` can give `person` on computer `id` (their own, while they share what they were given:
     * `mayGiveFolder`), and the ones they gave them. Undefined where `user` is in charge (the computer's record tells
     * them every folder: `app.ts` `thisServer`, `runners.ts` `list`), where `person` is, where `user` does not use the
     * computer, and where there is no such folder.
     */
    #sharingFolders(user: User, person: User, id: string): SharingComputer | undefined {
        const app = this.#app;

        if (
            app.policy.inCharge(user, id) ||
            app.policy.inCharge(person, id) ||
            !app.policy.mayUse(user, id)
        ) {
            return undefined;
        }

        const theirs = app.config.givenFolders(id, person.id);
        const sees = app.config.seenFolders(id, person.id);
        const givers = app.config.givenBy(id, person.id);
        const mine = app.policy.reshares(user, id) ? (app.policy.givenFolders(user, id) ?? []) : [];
        const paths = [...new Set([...mine, ...theirs.filter((each) => givers[each] === user.id)])];

        if (paths.length === 0) {
            return undefined;
        }

        // Folders are for someone who uses the computer already, a viewer too, to read: who uses a computer is
        // its one in charge's choice. A user gets one to start sessions in.
        const uses = app.policy.mayUse(person, id) && person.sessions === undefined;

        return {
            id,
            name: this.#placed(id),
            ...(uses
                ? {}
                : {
                      reason:
                          person.sessions !== undefined
                              ? `${person.name} is invited to one session only.`
                              : `${person.name} cannot use ${this.#placed(id)}. Whoever is in charge of it chooses who uses it.`,
                  }),
            folders: paths.map((path) => {
                const has = theirs.includes(path);
                const on = has && sees.includes(path);
                const by = has ? this.#named(givers[path]) : undefined;
                const level = app.config.folderLevel(id, person.id, path);
                // The Access menu offers the levels it can be set to, and the one it has.
                const levels = FOLDER_LEVELS.filter(
                    (each) =>
                        each === level ||
                        app.policy.maySetLevel(user, id, person, path, level, each),
                );

                return {
                    path,
                    has,
                    sees: on,
                    // Theirs to be given only when some level of it can be set for them (`maySetLevel`). A viewer
                    // gets no folder to start sessions in, and one to read only from someone who sees every
                    // session in it: without that there is nothing to give them, though the folder is `user`'s to
                    // pass on.
                    give: !has && uses && levels.length > 1,
                    take: has && app.policy.mayTakeFolder(user, id, person.id, path),
                    see: has && app.policy.maySetSees(user, id, person.id, path, !on),
                    ...(by === undefined ? {} : { by }),
                    level,
                    levels,
                };
            }),
        };
    }

    /**
     * What `user` can give `personId`, and take back from them, as a person's page in People says it.
     *
     * `sessions`: the ones `user` may share or take back from that person (`#sharingRows`), newest first. `charge`
     * names the computers that person is in charge of, where every session is theirs.
     *
     * `computers`: where `user` is not in charge, the folders they can give that person, and the ones they gave them
     * (`#sharingFolders`).
     */
    sharingWith(
        user: User,
        personId: string,
    ): {
        person: { id: string; name: string };
        sessions: SharingRow[];
        charge: { id: string; name: string }[];
        computers: SharingComputer[];
    } {
        const app = this.#app;
        const person = this.#sharee(user, personId);
        const charge = new Map<string, string>();
        const sessions = this.#sharingRows(user, person, app.sessions(user), charge);
        const places = [THIS_SERVER, ...app.config.runners.map((each) => each.id)];

        return {
            person: { id: person.id, name: person.name },
            sessions,
            charge: [...charge].map(([id, name]) => ({ id, name })),
            computers: places.flatMap((id) => this.#sharingFolders(user, person, id) ?? []),
        };
    }

    /**
     * What `user` can give on computer `computer`, to each person there: the grid of a computer in the Access sheet,
     * for someone who uses it and is not in charge of it. The same answers as `sharingWith`, by computer: each
     * person's sessions (`#sharingRows`) and folders (`#sharingFolders`). A person is named when `user` can do
     * something for them there: share a session or take one back, give a folder, take it back, or change its level.
     * Only that is told: what they have from someone else is not `user`'s to change, so the grid does not show it, and
     * with nothing of `user`'s to give or take there, nobody is named. Who is in charge of the computer is never
     * named: everything there is theirs, so there is no row and no folder for them.
     *
     * For whoever prompts and may use the computer (`access.ts` `mayUse`). One they may not use answers as one that is
     * not linked, so nothing tells them it is there.
     */
    sharingOn(user: User, computer: string): SharingOn {
        const app = this.#app;

        if (!app.policy.prompts(user)) {
            throw new HttpError(403, VIEWERS_SHARE_NOTHING);
        }

        if (!app.policy.mayUse(user, computer)) {
            throw new HttpError(404, "That computer is not linked to this server.");
        }

        const list = app.sessions(user).filter((row) => (row.runner ?? THIS_SERVER) === computer);
        const people: SharingOn["people"] = [];

        for (const told of app.people(user)) {
            const person = told.id === user.id ? undefined : app.config.userById(told.id);

            if (person === undefined) {
                continue;
            }

            // The grid shows whoever asks only what is theirs to change: a session to share with this person or to
            // take back from them, and a folder with a level to set (its cell acts only by its Access menu). What the
            // person has from someone else is not told: a session someone else shared with them, one they started, a
            // folder someone else gave them.
            const rows = this.#sharingRows(user, person, list, new Map()).filter(
                (row) => row.give || row.take,
            );
            const folders = (this.#sharingFolders(user, person, computer)?.folders ?? []).filter(
                (each) => each.levels.length > 1,
            );

            // Nothing to do for them here: they are not named.
            if (rows.length === 0 && folders.length === 0) {
                continue;
            }

            people.push({
                id: person.id,
                sessions: Object.fromEntries(
                    rows.map((row) => [
                        String(row.id),
                        {
                            state: row.state,
                            give: row.give,
                            take: row.take,
                            ...(row.by === undefined ? {} : { by: row.by }),
                        },
                    ]),
                ),
                folders,
            });
        }

        return { id: computer, name: this.#placed(computer), people };
    }

    /**
     * `user` shares the sessions in `share` with `personId`, and takes the ones in `revoke` back, each alone: one that is
     * refused (not theirs to share, a person who cannot use its computer) is named in `refused` with the reason, and the
     * others are done. Sharing is `shareSession`'s, for that one person, with the others it is shared with left as they
     * are at that moment. Taking back is `access-changes.ts` `revokeSession` for who is in charge of the session's computer (also
     * one they started, or were invited to alone); anyone else ends only a share, and only one that is theirs to end
     * (`access.ts` `mayUnshare`: they started the session, or made that share).
     */
    async shareWith(
        user: User,
        personId: string,
        body: { share?: unknown; revoke?: unknown } | null,
    ): Promise<{
        person: { id: string; name: string };
        sessions: SharingRow[];
        charge: { id: string; name: string }[];
        computers: SharingComputer[];
        refused: { id: number; reason: string }[];
    }> {
        const app = this.#app;
        const person = this.#sharee(user, personId);

        const ids = (value: unknown, name: string): ConversationId[] => {
            if (value === undefined) {
                return [];
            }

            if (
                !Array.isArray(value) ||
                value.length > 500 ||
                !value.every((each) => Number.isInteger(each) && each >= 0)
            ) {
                throw new HttpError(400, `${name} must be a list of session ids.`);
            }

            return [...new Set(value as number[])] as unknown as ConversationId[];
        };

        const share = ids(body?.share, "share");
        const revoke = ids(body?.revoke, "revoke");

        if (share.length + revoke.length === 0) {
            throw new HttpError(400, "Name the sessions to share, or to revoke.");
        }

        if (share.some((each) => revoke.includes(each))) {
            throw new HttpError(400, "A session is either shared or revoked, not both.");
        }

        const refused: { id: number; reason: string }[] = [];
        const place = (meta: SessionMeta): string => app.computerName(meta.runner ?? THIS_SERVER);

        const each = async (id: ConversationId, change: () => Promise<void>): Promise<void> => {
            try {
                await change();
            } catch (error) {
                if (!(error instanceof HttpError)) {
                    throw error;
                }

                refused.push({ id: Number(id), reason: error.message });
            }
        };

        for (const id of share) {
            await each(id, async () => {
                const { root, meta } = this.#sharable(user, id);
                const computer = meta.runner ?? THIS_SERVER;

                // Theirs already: every session on a computer they are in charge of, one they started, one shared.
                if (
                    app.policy.inCharge(person, computer) ||
                    app.policy.starter(meta) === person.id ||
                    app.policy.hasShare(person, String(root))
                ) {
                    return;
                }

                const cannot = new HttpError(
                    400,
                    app.policy.inCharge(user, computer)
                        ? `${person.name} cannot use ${place(meta)}: choose them for it first.`
                        : `${person.name} cannot use ${place(meta)}. Whoever is in charge of it chooses who uses it.`,
                );

                if (!app.policy.mayUse(person, computer)) {
                    throw cannot;
                }

                const saved = await this.#saveShares(root, user, meta.runner, (now) =>
                    now.includes(person.id) ? [...now] : [...now, person.id],
                );

                // No longer chosen for it as it was saved.
                if (!saved.includes(person.id)) {
                    throw cannot;
                }
            });
        }

        for (const id of revoke) {
            await each(id, async () => {
                const { root, meta } = this.#sharable(user, id, person.id);

                if (app.policy.inCharge(user, meta.runner ?? THIS_SERVER)) {
                    await app.accessChanges.revokeSession(user, root, person.id);

                    return;
                }

                if (!app.policy.hasShare(person, String(root))) {
                    throw new HttpError(
                        400,
                        person.sessions?.includes(String(root)) === true
                            ? `Only whoever is in charge of ${place(meta)} can take a session from someone invited to it alone.`
                            : `${person.name} does not have that session from you.`,
                    );
                }

                if (!app.policy.mayUnshare(user, String(root), person.id)) {
                    throw new HttpError(
                        403,
                        `Only whoever shared it with ${person.name}, its starter, or whoever is in charge of ${place(meta)} can take it back.`,
                    );
                }

                await this.#saveShares(root, user, meta.runner, (now) =>
                    now.filter((other) => other !== person.id),
                );
            });
        }

        return { ...this.sharingWith(user, personId), refused };
    }

    updateSession(
        id: ConversationId,
        user: User,
        patch: { title?: string; archived?: boolean; keepWarm?: unknown },
    ): Promise<{ repeating: number }> {
        return this.#sessions.updateSession(id, user, patch);
    }

    /**
     * Send a message to Pi as `user`. With `via`, an assistant (PiP) sends it for them: it is marked as sent through it,
     * and is theirs to pay for and steer, but not their own words (`requestFor`). Only server code passes `via`.
     * With `admission.keep`, a Stop that does not hold the queue (a spend limit's) leaves the message queued: for a
     * message its sender cannot send again, such as a linked session's report.
     */
    async submit(
        id: ConversationId,
        user: User,
        request: SubmitRequest,
        via?: string,
        admission?: {
            beforeSubmit(): Promise<{ user: User; context: Context }>;
            afterSubmit(): void;
            keep?: true;
        },
        task?: boolean,
        checkCurrent?: () => void,
        checkPolicy?: (tx: Tx) => Promise<void>,
    ): Promise<{
        submissionId: SubmissionId;
        requestId: string;
        /** Where the message is now, from its durable record: a retry of one sent long ago says so too. */
        status: SubmissionRecord["status"];
        /** Its entry in the transcript, once it is placed there. */
        entry?: EntryId;
    }> {
        const app = this.#app;

        // First, so each is told why: who may not see the session, then a viewer (`access.ts` `requireSteer`).
        app.requireSteer(user, id);
        const current = app.config.userById(user.id);

        if (current === undefined) {
            throw new HttpError(404, "This session is not shared with you.");
        }

        // The wheel and a blocked computer are refused here, each in its own words, and a session whose approval ended
        // waits for its renewal. A task's run follows the session's tasks rule (`app.ts` `tasksMayRun`), not a person's
        // use of it.
        await app.requireDriver(id, current, task);
        // Who they are now, after that wait, while they may still steer here (`app.ts` `steeringUser`).
        user = this.#queue.requireRequester(id, current.id);
        app.requireWorktreeNotReleased(id);

        // PiP turned off takes nothing, from its person either: it would run without its rules, and be compacted without
        // its own summary (`pip-compact.ts`). What else goes to it (reports, schedules, watches) waits meanwhile.
        if (app.pip.ownerOf(id) !== undefined && !app.pip.available(user)) {
            throw new HttpError(409, "PiP is turned off in Extensions.");
        }

        const workspaceUnavailable =
            typeof app.workspaceUnavailable === "function" && typeof app.cwdOf === "function"
                ? app.workspaceUnavailable(app.cwdOf(id))
                : undefined;

        if (workspaceUnavailable !== undefined) {
            throw new HttpError(409, workspaceUnavailable);
        }

        const conversation = await app.conversation(id);
        const typed = request.text.trim();
        // `/skill:name request` sends the skill with the request; `/name arguments`, Pi's prompt template of that name.
        let expanded = typed;

        if (typed.startsWith("/skill:")) {
            const runner = app.runnerOf(id);

            // A skill on a computer that is offline cannot be read now: the message goes as typed, and Pi finds the skill
            // there when it is back (its skills are in its prompt then).
            if (runner !== undefined && !app.runners.link(runner).online) {
                app.notice(
                    "info",
                    (reader) =>
                        `${app.computerFor(reader, runner, true)} is offline, so the skill goes as typed. Pi reads it there when the computer is back.`,
                    id,
                );
            } else if (runner !== undefined) {
                const { skills, read } = await app.skillsToRun(id);

                expanded = (await expandSkillCommand(typed, skills, read)) ?? typed;
            } else {
                expanded =
                    (await folders.read(
                        app.cwdOf(id),
                        "expandSkill",
                        typed,
                        await app.skillCommands(id),
                    )) ?? typed;
            }
        } else if (typed.startsWith("/")) {
            expanded = expandPromptTemplate(typed, await app.promptTemplates(id)) ?? typed;
        }

        // A value an extension hides (`host.hide`), pasted into the message, is never stored nor sent to the model.
        const text = app.hidden.replace(expanded, id);
        const attachments = await checkedUploads(app, id, {
            attachments: request.attachments ?? [],
        });
        const refs = attachments.map((file) => `${id}/${basename(file.path)}`);

        if (text === "" && attachments.length === 0) {
            throw new HttpError(400, "Nothing to send");
        }

        const agent = await app.agentState(id);
        const model =
            agent?.model === undefined
                ? undefined
                : app.models.getModel(agent.model.provider, agent.model.modelId);

        if (model === undefined) {
            throw new HttpError(409, "Pick a model for this conversation first.");
        }

        app.spend.check(user, id);

        // Most were made ready as they were uploaded (`model-images.ts`); the rest are made side by
        // side, in their order.
        const images = model.input.includes("image")
            ? attachments.filter((file) => forModel(file.mime, file.size))
            : [];
        const made = await Promise.allSettled(images.map(issuedModelImage));
        const placed = this.#prep.placeAttachments(id, attachments);
        // What differs between a file and the image the model gets goes on the file's line.
        const notes = new Map<Attachment, string>();

        made.forEach((result, index) => {
            if (result.status === "fulfilled" && result.value.note !== undefined) {
                notes.set(images[index]!, result.value.note);
            }
        });

        const lines = attachments.map((file, index) => {
            const note = notes.get(file);
            const line = attachmentLine({ ...file, path: placed[index]! });

            return note === undefined ? line : `${line} ${note}`;
        });
        // The heading whole, with files alone too: what reads the message splits it there.
        const runner = app.runnerOf(id);
        const heading = attachmentsHeading(
            runner === undefined || app.runners.system(runner) === undefined
                ? undefined
                : app.runners.name(runner),
        );
        const written = lines.length === 0 ? text : `${text}${heading}${lines.join("\n")}`;
        const body = this.messageText(
            user,
            via === undefined ? written : `[via ${via}] ${written}`,
        );
        const about = this.#prep.aboutSession(id, user, request.about);
        const mentioned =
            request.inlineFiles === true
                ? await this.#prep.mentionedFiles(id, user, typed, model.input.includes("image"))
                : [];
        // A file's text that a message brings along hides what extensions hide (`host.hide`), as the message does.
        const parts: (TextContent | ImageContent)[] = [
            { type: "text", text: body },
            ...mentioned.map((part) =>
                part.type === "text" ? { ...part, text: app.hidden.replace(part.text, id) } : part,
            ),
            ...(about === undefined ? [] : [{ type: "text" as const, text: about }]),
        ];

        made.forEach((result, index) => {
            if (result.status === "fulfilled") {
                parts.push(result.value.image);
            } else {
                app.notice(
                    "warning",
                    `Could not attach ${images[index]!.name}: ${describe(result.reason)}`,
                    id,
                );
            }
        });

        const content = parts.length === 1 ? body : parts;
        const requestId =
            via === undefined
                ? ownRequest(user.id, clientKey(request.requestId))
                : requestFor(user.id, clientKey(request.requestId));
        // A failed subagent's failure as the person writes to it: what their message comes to settles it.
        const failure = await this.#failures.failureOf(id);

        // A message sent while a Stop still ends the run goes in after it, else it waits in the queue of a stopped run. An
        // Interrupt waits too: else the Stop could stop the run the Interrupt starts. The admission commit checks again.
        await this.#queue.stopped(id);

        // A retry of a request finds its first submission: it is no new message, and no event goes out for it again.
        // Only run a standalone pre-check commit when annotators or Interrupt need `known` before admission; otherwise
        // `#submitInput` checks `submissionByRequest` inside its own admission commit.
        const precheckKnown =
            app.pip.ownerOf(id) === undefined &&
            ((!app.freehand && app.turnNotes.hasAnnotators) ||
                (request.mode === "interrupt" && via === undefined));
        let known =
            precheckKnown &&
            (await app.harness.commit((tx) => tx.submissionByRequest(id, requestId), context)) !==
                undefined;
        // Checked at the top, then prepared (the skill, the files, the model's images): where the message is saved, the
        // person must still see and steer the session, have the wheel, and its approval be live (`app.ts` `admission`).
        const how = task === true ? { task, also: checkCurrent } : { also: checkCurrent };
        let submitContext = app.admission(id, user, how);

        // Human extension starts acquire a short policy lease after preparation. Its context checks policy again
        // when durable admission reaches the mutation line, not just before it joins the queue.
        if (admission !== undefined) {
            const accepted = await admission.beforeSubmit();

            user = accepted.user;
            submitContext = app.admission(id, user, { ...how, parent: accepted.context });
            submitContext.abortSignal?.throwIfAborted();
        }

        // Only a person's own message interrupts, never one sent for them (`via`). The same durable handoff as a
        // queued message's Interrupt keeps everything waiting, before it stops the run. Admission releases its lease
        // once that handoff is stored, not while the task stops the run and puts the messages back.
        const draft = {
            type: "input" as const,
            content,
            ...uploadInput(refs, heading === attachmentsHeading() ? undefined : placed),
            whenBusy: request.mode === "steer" ? ("steer" as const) : ("followUp" as const),
            requestId,
            ...(admission?.keep === true ? { onAbort: "keep" as const } : {}),
        };
        const admitted = await (
            request.mode === "interrupt" && via === undefined
                ? this.#queue.interrupt(id, draft, submitContext)
                : this.#submitInput(
                      conversation,
                      draft,
                      user,
                      via,
                      text,
                      known,
                      submitContext,
                      checkCurrent,
                      checkPolicy,
                  )
        ).finally(() => admission?.afterSubmit());
        let submissionId: SubmissionId;

        if ("task" in admitted) {
            if (admitted.started) {
                app.sessionCleanup.autoWorktreeCleanup.cancelCompletionRelease(id);
                await app.collab.activity(id, user, "interrupted the run");
            }

            await app.harness.waitForTask(admitted.task, context);
            const sent = await app.harness.commit(
                (tx) => tx.submissionByRequest(id, requestId),
                context,
            );

            if (sent === undefined) {
                throw new HttpError(409, "The Interrupt message could not be sent. Try again.");
            }

            submissionId = sent.id;
        } else {
            submissionId = admitted.submissionId;

            if ("known" in admitted && admitted.known === true) {
                known = true;
            }

            if (!known) {
                app.sessionCleanup.autoWorktreeCleanup.cancelCompletionRelease(id);
            }
        }

        // After a restart, sessions go on a few at a time: one that a person writes to goes first (`resume-gate.ts`). A
        // retry is no new message: many tabs can send theirs again as the server comes back.
        if (via === undefined && task !== true && !known) {
            app.resumes.first(id);
        }

        const submission = (await app.harness.submission(submissionId, context))!;

        app.collab.setTyping(id, user, null);
        // The title comes from the message as it was stored: without hidden values.
        const titled = app.hidden.replace(typed, id);

        await this.#prep.touched(
            id,
            titled,
            text === titled ? undefined : text,
            via !== undefined,
            task !== true && via === undefined ? user.id : undefined,
        );
        this.#prep.reportUnanswered(id, submission.wait(context));

        if (failure !== undefined) {
            await this.#failures.followFailure(id, user, failure, requestId);
        }

        // For extensions (`host.on`): once for each message (two retries at once, too), never for PiP's conversation,
        // which is its person's alone.
        if (app.pip.ownerOf(id) === undefined && !known && this.#announce(submission.id)) {
            app.events.emit("message.sent", {
                conversationId: Number(id),
                by: user.id,
                submissionId: String(submission.id),
                text,
                ...(via === undefined ? {} : { via }),
            });
        }

        // What the tab that sent it waits to see (`web/outbox.js`): its queue item, or this entry.
        const record = await submission.status(context);

        return {
            submissionId: submission.id,
            requestId,
            status: record.status,
            ...(record.entry === undefined ? {} : { entry: record.entry }),
        };
    }

    /** A retry (`known`) asks no annotator again, and PiP's conversation gets no notes. */
    async #submitInput(
        conversation: Conversation,
        draft: InputSubmissionDraft & { requestId: string },
        user: User,
        via: string | undefined,
        text: string,
        known: boolean,
        submitContext: Context,
        checkCurrent?: () => void,
        checkPolicy?: (tx: Tx) => Promise<void>,
    ): Promise<{ submissionId: SubmissionId; known?: boolean }> {
        const app = this.#app;

        const check = () => {
            checkCurrent?.();
            submitContext.abortSignal?.throwIfAborted();
            app.spend.check(
                this.#queue.requireRequester(conversation.id, user.id),
                conversation.id,
            );
        };

        let notedAdmitted = false;

        // In the commit that admits it, a Stop under way sends the message after it (`RunQueue.gate`), and the wheel is
        // checked again: it may have moved while the message was made ready.
        const gated = async (tx: Tx) => {
            notedAdmitted = false;
            await this.#queue.gate(tx, conversation.id);
            await app.requireTurn(conversation.id, user, tx);
            await app.requireWorktreeNotReleasedInTx(tx, conversation.id);
            await checkPolicy?.(tx);
            notedAdmitted = true;
        };

        check();

        return afterStops(async () => {
            notedAdmitted = false;
            const noted =
                !known && !app.freehand && app.pip.ownerOf(conversation.id) === undefined
                    ? await app.turnNotes.submit(
                          conversation,
                          draft,
                          {
                              by: user.id,
                              ...(via === undefined ? {} : { via }),
                              text,
                              at: app.now(),
                          },
                          submitContext,
                          check,
                          gated,
                          () => !app.freehand,
                      )
                    : undefined;

            if (noted !== undefined) {
                return { submissionId: noted, known: !notedAdmitted };
            }

            return app.harness.commit(async (tx) => {
                const existed =
                    !known && app.pip.ownerOf(conversation.id) === undefined
                        ? (await tx.submissionByRequest(conversation.id, draft.requestId)) !==
                          undefined
                        : known;

                await checkPolicy?.(tx);
                check();

                if (!existed) {
                    await this.#queue.gate(tx, conversation.id);
                    await app.requireTurn(conversation.id, user, tx);
                    await app.requireWorktreeNotReleasedInTx(tx, conversation.id);
                }

                const id = await conversation.admit(tx, draft);

                check();

                return { submissionId: id, known: existed };
            }, submitContext);
        }, submitContext);
    }

    /** Submissions `message.sent` went out for lately: a retry that raced its first try finds its id here. */
    readonly #announced = new Set<string>();

    /** Whether to send `message.sent` for a submission: once only, as far as this process knows. */
    #announce(submissionId: unknown): boolean {
        const key = String(submissionId);

        if (this.#announced.has(key)) {
            return false;
        }

        this.#announced.add(key);

        // The newest few hundred are enough: a retry comes within seconds.
        if (this.#announced.size > 500) {
            this.#announced.delete(this.#announced.values().next().value!);
        }

        return true;
    }

    /** A person dealt with a failed subagent (`id`, its conversation): seen or dismissed, it needs nobody now. */
    dismissSubagent(id: ConversationId, user: User, at: unknown): Promise<Dismissal> {
        return this.#failures.dismissSubagent(id, user, at);
    }

    /** A person hid a finished subagent from its parent's subagents bar, or showed it again. */
    hideSubagent(id: ConversationId, user: User, hidden: unknown, at: unknown): Promise<Hiding> {
        return this.#failures.hideSubagent(id, user, hidden, at);
    }

    /** A message to Pi as the model gets it: with more than one person on this server, it says who is talking. */
    messageText(user: Pick<User, "name">, text: string): string {
        return this.#prep.messageText(user, text);
    }

    /**
     * A line in the transcript about something a person did that Pi should know about, such as undoing a file's
     * changes. Pi gets it too, with its next message; while Pi works, it waits for a place in the conversation.
     */
    async note(id: ConversationId, user: User, text: string): Promise<void> {
        const conversation = await this.#app.conversation(id);
        const model = [
            {
                role: "user" as const,
                content: [{ type: "text" as const, text: `[note] ${user.name} ${text}` }],
                timestamp: Date.now(),
            },
        ];

        // The person's, as their messages are: Pi works for them from there.
        await conversation.submit(
            {
                type: "write",
                entry: { kind: NOTE_ENTRY, data: { text, by: user.id, name: user.name }, model },
                requestId: ownRequest(user.id, `note-${randomUUID()}`),
            },
            context,
        );
    }

    /** Resume the interrupted person's run, without adding a message or releasing the queue. */
    async continueTurn(
        id: ConversationId,
        user: User,
        key: string,
    ): Promise<{ submissionId: SubmissionId }> {
        const app = this.#app;

        app.requireSteer(user, id);
        await app.requireDriver(id, user);

        const conversation = await app.conversation(id);
        const requestId = `continue:${user.id}:${clientKey(key)}`;

        const check = () => {
            // Durable continues in the existing context, so work and tool rights stay with the last requester.
            if (app.attribution.requesterOf(id) !== user.id) {
                throw new HttpError(
                    403,
                    "Only the person Pi was working for can continue this turn.",
                );
            }

            const requester = this.#queue.requireRequester(id, user.id);

            if (app.pip.ownerOf(id) !== undefined && !app.pip.available(requester)) {
                throw new HttpError(409, "PiP is turned off in Extensions.");
            }

            const unavailable = app.workspaceUnavailable(app.cwdOf(id));

            if (unavailable !== undefined) {
                throw new HttpError(409, unavailable);
            }

            app.spend.check(requester, id);
        };

        // A wait behind Stop must not let this request continue a different failure.
        const failedTask = (await app.harness.snapshot(LiveDoc, id, context))?.runFailure?.taskId;
        // A failed subagent's failure as the person continues it: what the Continue comes to settles it, as a message would.
        const failure = await this.#failures.failureOf(id);
        const saving = app.admission(id, user, { also: check });
        const submissionId = await afterStops(
            () =>
                app.harness.commit(async (tx) => {
                    const known = await tx.submissionByRequest(id, requestId);

                    if (known !== undefined) {
                        return known.id;
                    }

                    await this.#queue.gate(tx, id);
                    await app.requireWorktreeNotReleasedInTx(tx, id);

                    const live = await tx.doc(LiveDoc, id);

                    if (live.run !== undefined || live.compactions?.length) {
                        throw new HttpError(409, "Wait for Pi to finish before continuing.");
                    }

                    if (
                        live.runFailure === undefined ||
                        live.runFailure.reason === "nothing_to_answer" ||
                        live.runFailure.reason === "reset"
                    ) {
                        throw new HttpError(409, "There is no unfinished turn to continue.");
                    }

                    if (live.runFailure.taskId !== failedTask) {
                        throw new HttpError(
                            409,
                            "The unfinished turn changed. Try Continue again.",
                        );
                    }

                    // Native continue would place Durable's inbox first. Check it and the held queue on the same commit.
                    if (
                        (await tx.doc(InboxDoc, id)).items.length > 0 ||
                        (await tx.doc(HeldDoc, id)).items.length > 0
                    ) {
                        throw new HttpError(
                            409,
                            "Send or withdraw the waiting messages before continuing.",
                        );
                    }

                    return conversation.admit(tx, { type: "continue", requestId });
                }, saving),
            saving,
        );
        const submission = (await app.harness.submission(submissionId, context))!;

        // As a message does: the person used the session now, a run that gives no answer says so, and a failed
        // subagent is followed to the end of this run. No text, so no title.
        await this.#prep.touched(id, "", undefined, false, user.id);
        this.#prep.reportUnanswered(id, submission.wait(context));

        if (failure !== undefined) {
            await this.#failures.followFailure(id, user, failure, requestId);
        }

        return { submissionId };
    }

    /**
     * Deliver a Saved Widget Thing's value to Pi as the signed-in person's input (`things.ts`, `pi.send` in a frame):
     * one visible `pocket.widget-send` entry, queued behind a running turn (followUp), attributed to `user`. Retries
     * with the same `(person, thing, requestId)` return the same submission without a second entry.
     */
    async sendWidget(
        id: ConversationId,
        user: User,
        widget: { thing: string; name: string; version: number; json: string; requestId: string },
        checkPolicy: (tx: Tx) => Promise<void>,
    ): Promise<{ submissionId: number; requestId: string; entryId?: number }> {
        const app = this.#app;

        app.requireSee(user, id);
        app.requireSteer(user);
        user = this.#queue.requireRequester(id, user.id);
        await app.requireDriver(id, user);
        app.requireWorktreeNotReleased(id);

        if (app.pip.ownerOf(id) !== undefined && !app.pip.available(user)) {
            throw new HttpError(409, "PiP is turned off in Extensions.");
        }

        const workspaceUnavailable =
            typeof app.workspaceUnavailable === "function" && typeof app.cwdOf === "function"
                ? app.workspaceUnavailable(app.cwdOf(id))
                : undefined;

        if (workspaceUnavailable !== undefined) {
            throw new HttpError(409, workspaceUnavailable);
        }

        const agent = await app.agentState(id);
        const model =
            agent?.model === undefined
                ? undefined
                : app.models.getModel(agent.model.provider, agent.model.modelId);

        if (model === undefined) {
            throw new HttpError(409, "Pick a model for this conversation first.");
        }

        app.spend.check(user, id);

        const data: WidgetSendData = {
            thing: widget.thing,
            name: app.hidden.replace(widget.name, id),
            version: widget.version,
            json: app.hidden.replaceJson(widget.json, id),
            by: user.id,
            byName: app.hidden.replace(user.name, id),
        };
        const tag = app.hidden.replace(widgetSendTag(data), id);
        const content = app.hidden.replace(this.messageText(user, tag), id);
        const key = createHash("sha256").update(widget.requestId).digest("hex").slice(0, 32);
        const requestId = ownRequest(user.id, `widget-${widget.thing}-${key}`);
        const draft = {
            type: "input" as const,
            content,
            entry: { kind: WIDGET_SEND_ENTRY, data },
            whenBusy: "followUp" as const,
            requestId,
        };
        const conversation = await app.conversation(id);

        await this.#queue.stopped(id);
        const known =
            app.turnNotes.hasAnnotators &&
            (await app.harness.commit((tx) => tx.submissionByRequest(id, requestId), context)) !==
                undefined;
        const admitted = await this.#submitInput(
            conversation,
            draft,
            user,
            undefined,
            tag,
            known,
            // The session's approval, the wheel, and the right to steer, again where it is saved, as for a message.
            app.admission(id, user),
            undefined,
            checkPolicy,
        );

        // As for a message: after a restart, its session goes first, unless this is a retry (`resume-gate.ts`).
        if (admitted.known !== true) {
            app.resumes.first(id);
        }

        const submission = (await app.harness.submission(admitted.submissionId, context))!;
        const record = await submission.status(context);

        app.collab.setTyping(id, user, null);
        this.#prep.reportUnanswered(id, submission.wait(context));

        if (!admitted.known && app.pip.ownerOf(id) === undefined && this.#announce(submission.id)) {
            app.events.emit("message.sent", {
                conversationId: Number(id),
                by: user.id,
                submissionId: String(submission.id),
                text: tag,
            });
        }

        return {
            submissionId: submission.id as unknown as number,
            requestId,
            ...(record?.entry === undefined ? {} : { entryId: Number(record.entry) }),
        };
    }

    /**
     * Send the request of a run that waits for a provider's limit now, rather than at its time (`limit-gate.ts`): of
     * this conversation, or of its subagents. The request goes whether or not the limit has cleared: the provider
     * rejects it at no cost, or answers. Who may see and steer the session may. False: nothing there waits.
     */
    async retryLimit(id: ConversationId, user: User): Promise<boolean> {
        const app = this.#app;

        app.requireSteer(user, id);

        let sent = app.limits.retryNow(Number(id));

        for (const wait of app.limits.waits()) {
            if (app.rootOf(wait.conversationId as unknown as ConversationId) === id) {
                sent = app.limits.retryNow(wait.conversationId) || sent;
            }
        }

        if (sent) {
            await app.collab.activity(id, user, "tried again without waiting for the limit");
        }

        return sent;
    }

    /**
     * Stop the run. Anyone who can steer may, even while someone else drives: stopping is the safe direction. With
     * `cause`, its lead session or the stall watch stops it (`RunQueue.abort`).
     */
    abort(
        id: ConversationId,
        user: User,
        cause?: StopCause,
    ): Promise<{ withdrawn: number; stale?: true }> {
        return this.#queue.abort(id, user, cause);
    }

    /**
     * In a commit that admits a message to `id` some other way than `submit` (a scheduled message): throws
     * `StopUnderway` while a Stop still ends the run, so the message goes in after it (`RunQueue.gate`).
     */
    gate(tx: Tx, id: ConversationId): Promise<void> {
        return this.#queue.gate(tx, id);
    }

    /** Drop revoked people's queued and held inputs before recovery resumes or revoked runs stop. */
    pruneQueued(ids: Iterable<ConversationId>, personId?: string): Promise<void> {
        return this.#queue.pruneQueued(ids, personId);
    }

    /** Send the messages a Stop held, in their order, each as it was queued. */
    async sendHeld(id: ConversationId, user: User): Promise<number> {
        const sent = await this.#queue.sendHeld(id, user);

        if (sent > 0) {
            this.#app.resumes.first(id);
        }

        return sent;
    }

    /** Take a held message away for good. Someone else's needs the right to drive, as in the queue. */
    dropHeld(id: ConversationId, user: User, key: string): Promise<void> {
        return this.#queue.dropHeld(id, user, key);
    }

    /** Take one's own held message back into the message box, as Edit does for a queued one. */
    editHeld(
        id: ConversationId,
        user: User,
        key: string,
    ): Promise<{ text: string; attachments: Attachment[] }> {
        return this.#queue.editHeld(id, user, key);
    }

    /** Take back a queued message. Anyone may take back their own; someone else's needs the right to drive. */
    withdraw(id: ConversationId, user: User, submissionId: number): Promise<string> {
        return this.#queue.withdraw(id, user, submissionId);
    }

    editQueued(
        id: ConversationId,
        user: User,
        submissionId: number,
    ): Promise<{ text: string; attachments: Attachment[] }> {
        return this.#queue.editQueued(id, user, submissionId);
    }

    /** Move a queued message to Steer or Queue, or send it now as an Interrupt. Only its sender may. */
    async moveQueued(
        id: ConversationId,
        user: User,
        submissionId: number,
        mode: string,
    ): Promise<void> {
        await this.#queue.moveQueued(id, user, submissionId, mode);

        // An Interrupt needs no turn: it ends the run that waits for one, and the run it starts waits for nothing.
        if (mode === "steer") {
            this.#app.resumes.first(id);
        }
    }

    /** Moving a session or changing its extra folders needs the right to start sessions on its computer. */
    #requireFolderChange(id: ConversationId, user: User, moving = false): void {
        const app = this.#app;

        if (!app.policy.mayStartThere(user, String(id))) {
            const action = moving
                ? "move a session to another folder"
                : "change a session's folders";
            const computer = moving
                ? app.policy.called(user, app.runnerOf(id) ?? THIS_SERVER)
                : "this computer";

            throw new HttpError(
                403,
                app.config.userById(user.id)?.sessions === undefined
                    ? `Only people who may start sessions on ${computer} can ${action}.`
                    : `You were invited to one session and cannot ${moving ? "move it to another folder" : "change its folders"}.`,
            );
        }
    }

    async extraFolders(
        id: ConversationId,
        user: User,
        change?: { add: unknown } | { remove: string },
        signal?: AbortSignal,
    ): Promise<{ extraFolders: ExtraPath[] }> {
        const app = this.#app;

        app.requireSee(user, id);
        this.#requireFolderChange(id, user);
        await app.requireDriver(id, user);

        if (change === undefined) {
            return { extraFolders: app.sessionMeta(id)?.extraFolders ?? [] };
        }

        const added =
            "add" in change
                ? await app.approveExtraFolders(user, app.runnerOf(id), [change.add], signal)
                : undefined;
        const saving = app.admission(id, user, {
            also: () => {
                signal?.throwIfAborted();
                this.#requireFolderChange(id, user);
                added?.check();
            },
        });

        await app.commit(async (tx) => {
            const meta = (await app.sessionsIn(tx)).items[String(id)];

            if (meta === undefined) {
                throw new HttpError(404, "This session is not available.");
            }

            const current = meta.extraFolders ?? [];
            const entry = added?.folders[0];

            if (entry !== undefined) {
                if (current.length >= MAX_EXTRA_PATHS) {
                    throw new HttpError(
                        400,
                        `A session can have up to ${MAX_EXTRA_PATHS} extra folders.`,
                    );
                }

                if (current.some((each) => each.path === entry.path)) {
                    throw new HttpError(409, "This extra folder is already added.");
                }

                meta.extraFolders = [...current, entry];
            } else if ("remove" in change) {
                meta.extraFolders = current.filter((each) => each.path !== change.remove);
            }
        }, saving);

        app.refreshViews();

        return { extraFolders: app.sessionMeta(id)?.extraFolders ?? [] };
    }

    /**
     * Switch on or off, for session `id`, that Pi may start work on other computers and in other folders
     * (`agent-computers.ts`): the session's main conversation selects the extensions that add `computer` and `folder`
     * to the subagent tool and to the team tool. Only a person does this, and only one who could start a session on its
     * computer: the work gets the rights of the person Pi works for there, never more (`placeFor`,
     * `linked-sessions.ts`). Off in every session nobody switched.
     */
    async otherComputers(id: ConversationId, user: User, on: unknown): Promise<void> {
        const app = this.#app;

        app.requireSee(user, id);

        if (typeof on !== "boolean") {
            throw new HttpError(400, "on must be true or false");
        }

        const meta = app.sessionMeta(id);

        if (meta === undefined || meta.pip !== undefined) {
            throw new HttpError(
                400,
                "Other computers are set for a whole session, in its main conversation.",
            );
        }

        this.#requireOtherComputers(id, user);
        await app.requireDriver(id, user);

        if (on) {
            requireOtherComputersOffered(app);
        }

        if (app.otherComputers(id) === on) {
            return;
        }

        await app.harness.commit(
            async (tx) => {
                const agent = await tx.doc(AgentDoc, id);
                const next = switched(agent.extensions, on);

                if (next === undefined) {
                    delete agent.extensions;
                } else {
                    agent.extensions = next;
                }
            },
            app.admission(id, user, { also: () => this.#requireOtherComputers(id, user) }),
        );
        app.refreshViews();
        await app.collab.activity(
            id,
            user,
            on
                ? "let Pi start work on other computers"
                : "stopped Pi from starting work on other computers",
        );
    }

    /** The switch for work on other computers needs the right to start sessions on the session's computer. */
    #requireOtherComputers(id: ConversationId, user: User): void {
        const app = this.#app;

        if (!app.policy.mayStartThere(user, String(id))) {
            throw new HttpError(
                403,
                app.config.userById(user.id)?.sessions === undefined
                    ? `Only people who may start sessions on ${app.policy.called(user, app.runnerOf(id) ?? THIS_SERVER)} can let Pi start work on other computers.`
                    : "You were invited to one session and cannot let Pi start work on other computers.",
            );
        }
    }

    async configure(
        id: ConversationId,
        user: User,
        request: {
            model?: { provider: string; modelId: string };
            thinkingLevel?: string;
            cwd?: string;
            pipPanel?: boolean;
        },
    ): Promise<void> {
        const app = this.#app;

        app.requireSee(user, id);
        await app.requireDriver(id, user);

        if (request.pipPanel === true && app.pip.ownerOf(id) !== user.id) {
            throw new HttpError(403, "Only your own PiP can use this control.");
        }

        const asked = request.model as { provider?: unknown; modelId?: unknown } | undefined;

        checkModel(asked);

        if (
            optionalText(request.thinkingLevel, "thinkingLevel") !== undefined &&
            !isThinkingLevel(request.thinkingLevel)
        ) {
            throw new HttpError(400, `thinkingLevel must be one of ${THINKING_LEVELS.join(", ")}`);
        }

        optionalText(request.cwd, "cwd");

        // Anyone else sees files in its folder only: moving it would move what they see.
        if (request.cwd !== undefined) {
            this.#requireFolderChange(id, user, true);
            app.requireWorktreeNotReleased(id);
            app.requireWorkspaceOwner(user, request.cwd);
        }

        // 404 when it does not exist.
        await app.conversation(id);

        const current = await app.agentState(id);
        const ref = request.model ?? current?.model;
        const model =
            ref === undefined ? undefined : app.models.getModel(ref.provider, ref.modelId);

        if (request.model !== undefined && model === undefined) {
            throw new HttpError(
                400,
                `Unknown model ${request.model.provider}/${request.model.modelId}`,
            );
        }

        // A model picked with no level takes the level Pi's TUI keeps for it; PiP's panel keeps its own.
        const remembered =
            request.model === undefined ||
            request.thinkingLevel !== undefined ||
            request.pipPanel === true
                ? undefined
                : rememberedLevel(
                      piGlobalSettings(app.defaultCwd),
                      request.model.provider,
                      request.model.modelId,
                  );
        const wanted = (request.thinkingLevel ??
            remembered ??
            current?.thinkingLevel ??
            "off") as ModelThinkingLevel;
        const thinkingLevel = model === undefined ? wanted : clampThinkingLevel(model, wanted);
        const currentCwd = current?.cwd ?? app.cwdOf(id);

        if (
            request.cwd !== undefined &&
            request.cwd !== currentCwd &&
            (app.isIsolatedWorkspace(currentCwd) ||
                app.isIsolatedWorkspace(request.cwd) ||
                app.isIsolatedConversation(id))
        ) {
            throw new HttpError(
                400,
                "Isolated sandbox sessions cannot be moved to another folder or workspace.",
            );
        }

        const runner = app.runnerOf(id);

        // A new folder on a computer is like a new session there: only the people who may start sessions on it.
        if (runner !== undefined && request.cwd !== undefined) {
            app.policy.requireStart(user, runner);
        }

        const cwd =
            request.cwd === undefined
                ? undefined
                : runner === undefined
                  ? await app.resolveCwd(request.cwd)
                  : await app.runners.checkFolder(runner, request.cwd);

        let moving: Approved | undefined;

        // Moving to another folder: one given to them, under the session's own approval (renewed first when locked).
        if (
            cwd !== undefined &&
            app.workspaceScheme(cwd) === undefined &&
            cwd !== (current?.cwd ?? app.cwdOf(id))
        ) {
            moving = await app.approveFrom(user, id, cwd, runner);
        }

        // Where the change is saved: they still drive the session, and the new folder is still theirs.
        const saving = app.admission(id, user, moving === undefined ? {} : { also: moving.check });

        if (
            cwd !== undefined &&
            cwd !== currentCwd &&
            (app.isIsolatedWorkspace(currentCwd) ||
                app.isIsolatedWorkspace(cwd) ||
                app.isIsolatedConversation(id))
        ) {
            throw new HttpError(
                400,
                "Isolated sandbox sessions cannot be moved to another folder or workspace.",
            );
        }

        const change = {
            ...(request.model === undefined
                ? {}
                : { model: { provider: request.model.provider, modelId: request.model.modelId } }),
            thinkingLevel,
            ...(cwd === undefined ? {} : { cwd }),
        };

        // Who had the session by its folder alone and loses it by this move, with the tasks they hand over.
        let handed: [string, Map<string, string>][] = [];

        // One save: where Pi works and the session's record of it change together. Access is judged by the record, so
        // nothing that cuts a move short leaves a session judged by a folder it no longer works in. The save's context
        // checks the wheel again (`app.ts` `admission`): it may have moved meanwhile.
        const save = () =>
            app.commit(async (tx) => {
                if (request.pipPanel === true) {
                    // Check and save together: a turn may have started while the picker was open.
                    const live = await tx.doc(LiveDoc, id);

                    if (live.run !== undefined || (live.compactions?.length ?? 0) > 0) {
                        throw new HttpError(
                            409,
                            "PiP is working. Change its model when it is idle.",
                        );
                    }

                    Object.assign(await tx.doc(AgentDoc, id), change);
                } else {
                    await configureAgent(tx, id, change);
                }

                if (cwd !== undefined) {
                    const sessions = await app.sessionsIn(tx);
                    const meta = sessions.items[String(id)];

                    if (meta !== undefined) {
                        meta.cwd = cwd;
                        // Moved out of a folder someone accesses all sessions in, it leaves them: the tasks they set
                        // up on it go to who is in charge of its computer, in this same save (`access-changes.ts`
                        // `handMoved`).
                        handed = await app.accessChanges.handMoved(tx, sessions, String(id));
                    }
                }
            }, saving);

        // A move into a worktree that is being removed would leave the session in a folder that is gone.
        if (cwd !== undefined && cwd !== currentCwd) {
            await this.#sessions.whileMoving(cwd, save, runner);
        } else {
            await save();
        }

        for (const [person, lost] of handed) {
            app.worksFor(person, lost);
        }

        if (cwd !== undefined && app.sessionMeta(id) !== undefined) {
            app.folderApprovals.moved(String(app.rootOf(id)), cwd);
            void this.recordRepo(id, cwd);
        }

        if (ref !== undefined && request.pipPanel !== true) {
            app.config.lastModel = { provider: ref.provider, modelId: ref.modelId, thinkingLevel };
        }

        const changes: string[] = [];
        const modelChanged =
            request.model !== undefined &&
            (request.model.provider !== current?.model?.provider ||
                request.model.modelId !== current?.model?.modelId);

        if (modelChanged) {
            changes.push(`switched the model to ${model?.name ?? request.model!.modelId}`);
        }

        if (
            request.thinkingLevel !== undefined &&
            thinkingLevel !== (current?.thinkingLevel ?? "off")
        ) {
            changes.push(`set thinking to ${thinkingLevel}`);
        }

        if (cwd !== undefined && cwd !== current?.cwd) {
            changes.push(`moved the session to ${homePath(cwd)}`);
        }

        if (changes.length > 0) {
            await app.collab.activity(id, user, changes.join(" and "));
        }
    }

    /** Start a new context: Pi no longer sees what came before, though everyone still can. An optional note carries over. */
    async reset(id: ConversationId, user: User, note: unknown): Promise<void> {
        const app = this.#app;

        app.requireSee(user, id);
        await app.requireDriver(id, user);
        const handoff = optionalText(note, "note")?.trim() || undefined;

        if (handoff !== undefined && handoff.length > MAX_HANDOFF) {
            throw new HttpError(413, `Handoff notes are limited to ${MAX_HANDOFF} characters`);
        }

        await (await app.conversation(id)).reset(handoff, app.admission(id, user));
        // The next request starts from nothing: the cache kept warm is not read again.
        app.cacheKeeper.forget(Number(id), "a new context started");
        await app.collab.activity(
            id,
            user,
            handoff === undefined
                ? "started a new context"
                : "started a new context with a handoff note",
        );
    }

    /**
     * Set what Pi is told in every request of a session, after its own system prompt: ground rules everyone here shares.
     * Empty text clears them. Subagents keep theirs: they say who the subagent is.
     */
    async setInstructions(id: ConversationId, user: User, text: unknown): Promise<void> {
        const app = this.#app;

        app.requireSee(user, id);
        await app.requireDriver(id, user);

        if (app.sessionMeta(id) === undefined) {
            throw new HttpError(400, "Only sessions have instructions for Pi");
        }

        const instructions = (optionalText(text, "instructions") ?? "").trim();

        if (instructions.length > MAX_INSTRUCTIONS) {
            throw new HttpError(413, `Instructions are limited to ${MAX_INSTRUCTIONS} characters`);
        }

        const before = (await app.agentState(id))?.instructions ?? "";

        if (instructions === before) {
            return;
        }

        await (
            await app.conversation(id)
        ).configure(
            { instructions: instructions === "" ? null : instructions },
            app.admission(id, user),
        );
        await app.collab.activity(
            id,
            user,
            instructions === ""
                ? "cleared the instructions for Pi"
                : "changed the instructions for Pi",
        );
    }

    /** Turn plan mode on or off: while it is on, Pi reads and proposes a plan, and anything that changes something is blocked. */
    async setPlan(id: ConversationId, user: User, on: unknown): Promise<void> {
        const app = this.#app;

        app.requireSee(user, id);
        await app.requireDriver(id, user);

        if (typeof on !== "boolean") {
            throw new HttpError(400, "on must be true or false");
        }

        this.#requireSession(id);

        if (on && !app.loader.extensionNames().includes(PLAN_EXTENSION)) {
            throw new HttpError(409, "Plan mode is turned off in Extensions.");
        }

        if (
            await app.harness.commit(async (tx) => {
                await app.requireDriver(id, user, false, tx);

                return this.#switchPlan(tx, id, user, on);
            }, context)
        ) {
            await app.collab.activity(
                id,
                user,
                on ? "turned on plan mode" : "turned off plan mode",
            );
        }
    }

    async planDraft(id: ConversationId, user: User, rev: number) {
        const app = this.#app;

        app.requireSee(user, id);
        this.#requireSession(id);
        const draft = await app.harness.snapshot(PlanDraftDoc, id, context);

        if (!draft?.rev || draft.rev !== rev) {
            throw new HttpError(409, "The plan changed. Open the current revision.");
        }

        return { rev, text: app.hidden.replace(draft.text, id) };
    }

    /** Check the revision, leave Plan mode and admit the approval in the same transaction. */
    async approvePlan(
        id: ConversationId,
        user: User,
        rev?: unknown,
        planAt?: unknown,
    ): Promise<{ submissionId: SubmissionId }> {
        const app = this.#app;

        app.requireSee(user, id);
        await app.requireDriver(id, user);
        this.#requireSession(id);
        const text =
            typeof rev === "number"
                ? `The plan is approved (draft revision ${rev}). Carry out only that revision. Use read_plan if needed. If it changed, ask for review.`
                : PLAN_APPROVED;
        const result = await this.submit(
            id,
            user,
            { text, requestId: randomUUID() },
            undefined,
            undefined,
            undefined,
            undefined,
            async (tx) => {
                const mode = await tx.doc(PlanDoc, id);
                const draft = await tx.doc(PlanDraftDoc, id);

                if (!mode.on) {
                    throw new HttpError(409, "Plan mode is not on.");
                }

                if (
                    rev !== (draft.rev || undefined) ||
                    (draft.rev &&
                        (planAt !== mode.at || (await tx.doc(LiveDoc, id)).run !== undefined))
                ) {
                    throw new HttpError(
                        409,
                        "Wait for the answer and review the current plan before approving it.",
                    );
                }

                await this.#switchPlan(tx, id, user, false);
            },
        );

        await app.collab.activity(id, user, "approved the plan");

        return result;
    }

    /** Plan mode is set for a whole session, not for one of its subagents. */
    #requireSession(id: ConversationId): void {
        if (this.#app.parentOf(id) !== undefined) {
            throw new HttpError(
                400,
                "Plan mode is set for the whole session, in its main conversation.",
            );
        }
    }

    /** Set plan mode for a session and the subagents under it; true when that changed it. */
    async #switchPlan(tx: Tx, id: ConversationId, user: User, on: boolean): Promise<boolean> {
        const plan = await tx.doc(PlanDoc, id);

        if (plan.on === on) {
            return false;
        }

        // Subagents follow their session: one already at work stops changing things too.
        const conversations = [id];

        for (let index = 0; index < conversations.length; index++) {
            for (const agent of Object.values(
                (await tx.doc(SubagentsDoc, conversations[index]!)).agents,
            )) {
                conversations.push(agent.conversationId);
            }
        }

        const at = Math.max(Date.now(), (plan.at ?? 0) + 1);

        for (const each of conversations) {
            Object.assign(await tx.doc(PlanDoc, each), { on, by: user.id, at });
        }

        return true;
    }

    /** Set up a message to Pi for later, or on repeat: `when` is when, then what it says (`in 2h check the deploy`). */
    schedule(
        id: ConversationId,
        user: User,
        request: Parameters<Automations["schedule"]>[2],
    ): Promise<Schedule> {
        return this.#automations.schedule(id, user, request);
    }

    /** Change a scheduled message: its text, and when it goes out. */
    updateSchedule(
        id: ConversationId,
        user: User,
        scheduleId: string,
        request: Parameters<Automations["updateSchedule"]>[3],
    ): Promise<Schedule> {
        return this.#automations.updateSchedule(id, user, scheduleId, request);
    }

    /** Pause a scheduled message, or resume it: paused, it sends nothing until someone resumes it. */
    pauseSchedule(
        id: ConversationId,
        user: User,
        scheduleId: string,
        paused: unknown,
    ): Promise<Schedule> {
        return this.#automations.pauseSchedule(id, user, scheduleId, paused);
    }

    cancelSchedule(id: ConversationId, user: User, scheduleId: string): Promise<void> {
        return this.#automations.cancelSchedule(id, user, scheduleId);
    }

    /** Watch the session's pull request (its branch's, or `pr`): Pi hears of failed checks, conflicts, and reviews. */
    watchPr(id: ConversationId, user: User, pr: unknown): Promise<{ number: number }> {
        return this.#automations.watchPr(id, user, pr);
    }

    /** Stop watching the session's pull request, or clear a watch that ended. */
    unwatchPr(id: ConversationId, user: User): Promise<void> {
        return this.#automations.unwatchPr(id, user);
    }

    /** The webhooks and repository watches a person may manage, and the server's public address. */
    hooks(user: User): ReturnType<Automations["hooks"]> {
        return this.#automations.hooks(user);
    }

    /** Make a webhook that messages a session (or PiP) for this person. */
    addHook(
        user: User,
        body: Parameters<Automations["addHook"]>[1],
    ): ReturnType<Automations["addHook"]> {
        return this.#automations.addHook(user, body);
    }

    removeHook(user: User, hookId: string): Promise<void> {
        return this.#automations.removeHook(user, hookId);
    }

    /** Pi keeps working until `command` passes, checked after each of its answers. */
    setGoal(id: ConversationId, user: User, command: unknown): Promise<void> {
        return this.#automations.setGoal(id, user, command);
    }

    /** Drop the goal: Pi stops checking. Anyone who can steer may, as with stopping a run. */
    clearGoal(id: ConversationId, user: User): Promise<void> {
        return this.#automations.clearGoal(id, user);
    }

    /** Start a session from this one's history through one of Pi's finished replies (`commands/fork.ts`). */
    fork(
        id: ConversationId,
        user: User,
        request: { entryId?: unknown; worktree?: unknown; place?: unknown },
        signal?: AbortSignal,
    ): Promise<{ id: ConversationId }> {
        return this.#forks.fork(id, user, request, signal);
    }

    /**
     * Send one of this session's messages again in a fork that ends just before it: edited (`text`), or as it was, maybe
     * to another model (`model`). The original stays as it is.
     */
    resend(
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
        return this.#forks.resend(id, user, request, signal);
    }

    queuedDraft(...args: Parameters<RunQueue["queuedDraft"]>) {
        return this.#queue.queuedDraft(...args);
    }

    undo(...args: Parameters<Forks["undo"]>) {
        return this.#forks.undo(...args);
    }

    repoOf(...args: Parameters<Forks["repoOf"]>) {
        return this.#forks.repoOf(...args);
    }

    recordRepo(...args: Parameters<Forks["recordRepo"]>) {
        return this.#forks.recordRepo(...args);
    }

    /** Every repository lookup started so far has saved its answer (`Forks.reposNoted`). */
    reposNoted(): Promise<void> {
        return this.#forks.reposNoted();
    }

    copySuggestion(...args: Parameters<Forks["copySuggestion"]>) {
        return this.#forks.copySuggestion(...args);
    }

    async compact(id: ConversationId, user: User, instructions: string | undefined): Promise<void> {
        await this.mayCompact(id, user);
        const conversation = await this.#app.conversation(id);
        const taskId = await conversation.compact(instructions, this.#app.admission(id, user));

        await this.compacting(id, user, taskId, "started compacting the context");
    }

    /**
     * The checks of a compaction for `user`, a person's or an extension's (`extension-compaction.ts`, in its commit
     * `tx`): they see the session and may drive it, PiP is on for PiP's own, and a summary fits the spend limit.
     */
    async mayCompact(id: ConversationId, user: User, tx?: Tx): Promise<void> {
        const app = this.#app;

        app.requireSee(user, id);
        await app.requireDriver(id, user, false, tx);

        // PiP's summaries are its own, written by its extension's hook with outside text left out: while PiP is off,
        // there is no hook, and Pi Durable's summary would read what came from outside as it is.
        if (app.pip.ownerOf(id) !== undefined && !app.pip.available(user)) {
            throw new HttpError(409, "PiP is turned off in Extensions.");
        }

        // Compacting asks the model for a summary, which costs like any other request.
        app.spend.check(user, id);
    }

    /** Tell the session that compaction `taskId` started (`activity`, as `user`'s chat line), and later how it ended. */
    async compacting(
        id: ConversationId,
        user: User,
        taskId: TaskId<CompactionResult>,
        activity: string,
    ): Promise<void> {
        const app = this.#app;
        const pip = app.pip.ownerOf(id) !== undefined;
        const done = pip ? "PiP's context compacted." : "Compacted.";

        app.notice("info", pip ? "Compacting PiP's context…" : "Compacting…", id);
        await app.collab.activity(id, user, activity, false);
        void app.harness.waitForTask(taskId, context).then(
            (receipt) => {
                const outcome = receipt.state.outcome;

                if (outcome.status === "completed") {
                    const { entryId, submissionId } = outcome.result;
                    // PiP's own summary could not be written: it declined, rather than let Pi Durable write one.
                    const failed = pip ? app.pipCompaction.failure(Number(taskId)) : undefined;

                    if (failed !== undefined) {
                        app.notice("error", `PiP's context was not compacted: ${failed}`, id);
                    } else {
                        app.notice(
                            "info",
                            entryId === undefined && submissionId === undefined
                                ? "Nothing to compact: the context fits in the recent window."
                                : done,
                            id,
                        );
                    }
                } else if (outcome.status === "aborted") {
                    app.notice("info", "Compaction aborted.", id);
                } else {
                    const why = "error" in outcome ? outcome.error?.message : undefined;

                    app.notice("error", `Compaction ${outcome.status}${why ? `: ${why}` : ""}`, id);
                }
            },
            (error: unknown) => app.notice("error", describe(error), id),
        );
    }
}
