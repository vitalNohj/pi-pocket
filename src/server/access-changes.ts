/**
 * Every change of who has what: accounts and roles, rights, the people chosen for a computer, folders given and their
 * levels, a session taken back, and the hand-over of sessions and tasks that follows. `access.ts` answers who may;
 * this part saves what was decided, and is the one file that writes it (`test/role-boundary.test.ts`). What sends to
 * tabs stays in `app.ts` (`accessChanged`).
 */
import { realpath, stat } from "node:fs/promises";
import { resolve as resolvePath } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ConversationId, Tx } from "@earendil-works/pi-durable";
import { forgetPerson, inFolder, noteShares, THIS_SERVER } from "./access.ts";
import type { PocketApp } from "./app.ts";
import { removeAvatar } from "./avatars.ts";
import { approvalDays, FOLDER_LEVELS, type FolderLevel, type User } from "./config.ts";
import {
    BackgroundDoc,
    GoalDoc,
    HooksDoc,
    ProjectChatIndexDoc,
    RepoWatchesDoc,
    ScheduleDoc,
    type SessionMeta,
    WatchDoc,
} from "./docs.ts";
import { HttpError } from "./errors.ts";
import { DAY_MS } from "./folder-approvals.ts";
import { rotateHookSecret } from "./hooks.ts";
import { COMPUTER_RIGHTS, declared, isRight, PERSON_RIGHTS } from "./rights.ts";
import { isGivenRole, rolePrompts, type GivenRole } from "./roles.ts";

const context = BACKGROUND_CONTEXT;

export class AccessChanges {
    readonly #app: PocketApp;
    /** The change of a computer's people that runs now, or the last one: the next waits for it (`#choose`). */
    #choosing: Promise<void> = Promise.resolve();

    constructor(app: PocketApp) {
        this.#app = app;
    }

    /** What a restart cut short is finished, when the app opens (`app.ts` `#open`), each step after the one before. */
    async recover(): Promise<void> {
        // A removal a restart cut short: what is still saved for someone no longer here goes to who is in charge. After
        // the observer, so what is kept in memory follows.
        await this.#handOverGone();

        // An unchoose a restart cut short: what the people it dropped still have there is taken back. And a folder taken
        // back, or all sessions in one, whose hand-over a restart cut short.
        for (const id of [THIS_SERVER, ...this.#app.config.runners.map((each) => each.id)]) {
            await this.#finishLeaving(id);
            await this.#finishHandOvers(id);
        }

        // A server from before the access rules: its people keep the sessions that were here.
        await this.#finishUpgrade();
    }

    /**
     * The owner, or who is in charge of runner `id`, gives `person` these folders on computer `id` (`THIS_SERVER` or a
     * runner): the whole list, replacing the last. A person must be chosen there first. Folders here are resolved to real
     * paths; a runner's must be folders there. Sessions in folders no longer given move to who is in charge.
     */
    async giveFolders(
        by: User,
        id: string,
        person: string,
        folders: readonly string[],
    ): Promise<void> {
        this.#requireGiving(by, id, person);

        const real = await this.#foldersOn(id, folders);

        await this.#saveFolders(by, id, person, () => real);
    }

    /** The real paths of `folders` on computer `id`, links followed; refused when one is not a folder there. */
    #foldersOn(id: string, folders: readonly string[]): Promise<string[]> {
        return Promise.all(
            folders
                .map((each) => each.trim())
                .filter((each) => each !== "")
                .map(async (each) => {
                    if (id !== THIS_SERVER) {
                        return this.#app.runners.checkFolder(id, each);
                    }

                    const path = resolvePath(
                        this.#app.home,
                        each.replace(/^~(?=\/|$)/, this.#app.home),
                    );
                    const found = await realpath(path).catch(() => undefined);

                    if (found === undefined || !(await stat(found)).isDirectory()) {
                        throw new HttpError(400, `${each} is not a folder here.`);
                    }

                    return found;
                }),
        );
    }

    /**
     * Who is in charge of computer `id` saves `person`'s folders there: `next` gives the new list from the list as it
     * is when its turn comes (`#inTurn`), never from one read before. Two changes at once each keep the other's.
     */
    async #saveFolders(
        by: User,
        id: string,
        person: string,
        next: (had: readonly string[]) => readonly string[],
    ): Promise<void> {
        await this.#inTurn(async () => {
            // Checked again where it is saved: the folders were looked up meanwhile.
            this.#requireGiving(by, id, person);
            this.#app.config.setGivenFolders(
                id,
                person,
                next(this.#app.config.givenFolders(id, person)),
                by.id,
            );
            await this.#finishHandOvers(id, person);
        });
        this.#app.accessChanged();
        this.#app.runners.changed();
    }

    /**
     * `person` as `by` sees them in People, and not `by`: whom they give something of their own to (`giveFolder`,
     * `seeFolder`). Someone not in their People is no person to them.
     */
    #other(by: User, person: string): User {
        const target = this.#app.people(by).some((each) => each.id === person)
            ? this.#app.config.userById(person)
            : undefined;

        if (target === undefined) {
            throw new HttpError(404, "No such person.");
        }

        if (target.id === by.id) {
            throw new HttpError(400, "That is you: what you have is yours already.");
        }

        return target;
    }

    /**
     * `by` gives `person` one folder on computer `id`, or takes it back (`on`). Who is in charge gives any folder
     * (`giveFolders`, with that one change). Anyone else gives only a folder that was given to them, exactly as their
     * own list has it, while they share what they were given (`access.ts` `mayGiveFolder`), and to someone who uses
     * that computer already: who uses a computer is its one in charge's to choose. They take back only a folder they
     * gave (`mayTakeFolder`). Nobody gives what they do not have. Taken back, the person's sessions in it move to who is
     * in charge, as when the one in charge takes it.
     */
    async giveFolder(
        by: User,
        id: string,
        person: unknown,
        folder: unknown,
        on: unknown,
    ): Promise<void> {
        if (typeof person !== "string" || typeof folder !== "string" || typeof on !== "boolean") {
            throw new HttpError(400, "Send person, folder, and on.");
        }

        if (!this.#app.policy.prompts(by)) {
            throw new HttpError(403, "Viewers cannot give folders. Ask to be made a user.");
        }

        if (id !== THIS_SERVER) {
            this.#app.runners.require(id);
        }

        if (this.#app.policy.inCharge(by, id)) {
            this.#requireGiving(by, id, person);

            // Only the folder that is new is looked up. The list is changed from what it is at its turn.
            const added = on ? await this.#foldersOn(id, [folder]) : [];

            await this.#saveFolders(by, id, person, (had) =>
                on ? [...had, ...added] : had.filter((each) => each !== folder),
            );

            return;
        }

        const target = this.#other(by, person);
        const place = this.#app.computerName(id);

        /** Whether there is a change to save; refused when it is not `by`'s to make. Asked again where it is saved. */
        const changes = (): boolean => {
            const has = this.#app.config.givenFolders(id, person).includes(folder);

            if (!on) {
                if (has && !this.#app.policy.mayTakeFolder(by, id, person, folder)) {
                    throw new HttpError(
                        403,
                        `Only whoever gave ${target.name} that folder, or whoever is in charge of ${place}, can take it back.`,
                    );
                }

                return has;
            }

            if (!this.#app.policy.mayGiveFolder(by, id, folder)) {
                throw new HttpError(
                    403,
                    this.#app.policy.reshares(by, id)
                        ? "You can give only a folder that was given to you."
                        : `You cannot give folders on ${place}: Share what they were given is off for you there.`,
                );
            }

            if (this.#app.policy.inCharge(target, id)) {
                throw new HttpError(
                    400,
                    `${target.name} is in charge of ${place}: every folder there is theirs.`,
                );
            }

            if (!this.#app.policy.mayStart(target, id)) {
                throw new HttpError(
                    400,
                    !this.#app.policy.prompts(target)
                        ? `${target.name} is a viewer, and folders are given to users only.`
                        : `${target.name} cannot use ${place}. Whoever is in charge of it chooses who uses it.`,
                );
            }

            return !has;
        };

        if (!changes()) {
            return;
        }

        await this.#inTurn(async () => {
            if (!changes()) {
                return;
            }

            const had = this.#app.config.givenFolders(id, person);

            this.#app.config.setGivenFolders(
                id,
                person,
                on ? [...had, folder] : had.filter((each) => each !== folder),
                by.id,
            );
            await this.#finishHandOvers(id, person);
        });
        this.#app.accessChanged();
        this.#app.runners.changed();
    }

    /**
     * `by` may change what `person` has on computer `id` (`THIS_SERVER` or a runner): the computer is linked, `by` is
     * in charge of it, and `person` is chosen there. Checked when asked, and again where the change is saved.
     */
    #requireGiving(by: User, id: string, person: string): void {
        if (id !== THIS_SERVER) {
            this.#app.runners.require(id);
        }

        this.#app.policy.requireManage(by, id);

        const target = this.#app.config.userById(person);

        if (target === undefined || !this.#app.policy.mayStart(target, id)) {
            throw new HttpError(400, `Choose them for ${this.#app.policy.called(by, id)} first.`);
        }
    }

    /**
     * The owner, or who is in charge of runner `id`, lets `person` see every session in `folder` on computer `id`,
     * whoever started it, or no longer (`access.ts` `seesFolder`). `folder` is one of the folders given to them there,
     * as that list has it. On: the sessions in it now and the ones started later are theirs as shared ones are. Off:
     * they leave the ones they had by it at once, and each task they set up on one moves to its starter (`handOver`);
     * what they started, and what is shared with them one at a time, stays.
     */
    async seeFolder(
        by: User,
        id: string,
        person: unknown,
        folder: unknown,
        on: unknown,
    ): Promise<void> {
        if (id !== THIS_SERVER) {
            this.#app.runners.require(id);
        }

        // Someone who is not in charge there sets it only on a folder they gave (`access.ts` `maySetSees`).
        const lead =
            !this.#app.policy.mayManage(by, id) &&
            typeof person === "string" &&
            Object.values(this.#app.config.givenBy(id, person)).includes(by.id);

        if (!lead) {
            this.#app.policy.requireManage(by, id);
        }

        if (typeof person !== "string" || typeof folder !== "string" || typeof on !== "boolean") {
            throw new HttpError(400, "Send person, folder, and on.");
        }

        const allowed = (): void => {
            if (!lead) {
                this.#requireGiving(by, id, person);

                return;
            }

            const target = this.#other(by, person);

            if (!this.#app.policy.maySetSees(by, id, person, folder, on)) {
                throw new HttpError(
                    403,
                    on
                        ? `You can turn this on only for a folder you gave ${target.name}, while you access all sessions in it yourself.`
                        : `Only whoever gave ${target.name} that folder, or whoever is in charge of ${this.#app.computerName(id)}, can turn this off.`,
                );
            }
        };

        allowed();
        await this.#inTurn(async () => {
            allowed();

            if (!this.#app.config.setSeenFolder(id, person, folder, on)) {
                throw new HttpError(400, "Give them that folder first.");
            }

            if (!on) {
                await this.#finishHandOvers(id, person);
            }
        });
        this.#app.accessChanged();
    }

    /**
     * `by` sets what `person` has of `folder` on computer `id` (the Access menu of a folder's row in People:
     * `config.ts` `FolderLevel`), in one save: "none" takes it back, "start" gives it to start sessions in (a user),
     * "past" also shows them every session made in it up to now, "new" every one made in it from now on, and "all"
     * every one, the ones there now and later ones. A viewer gets "past", "new", and "all" alone: they read, and start
     * nothing. Who may change what is `access.ts` `maySetLevel`, asked
     * again where it is saved. A folder new to them is resolved to its real path there, as `giveFolders` does. What they
     * lose by it (sessions they started in it, the tasks they set up on sessions they no longer see) moves to who is
     * in charge, in the hand-over of that save.
     */
    async setFolderLevel(
        by: User,
        id: string,
        person: unknown,
        folder: unknown,
        level: unknown,
    ): Promise<void> {
        if (
            typeof person !== "string" ||
            typeof folder !== "string" ||
            folder.trim() === "" ||
            !(FOLDER_LEVELS as readonly unknown[]).includes(level)
        ) {
            throw new HttpError(
                400,
                `Send person, folder, and level: ${FOLDER_LEVELS.join(", ")}.`,
            );
        }

        const to = level as FolderLevel;

        if (id !== THIS_SERVER) {
            this.#app.runners.require(id);
        }

        const target = this.#app.policy.inCharge(by, id)
            ? this.#app.config.userById(person)
            : this.#other(by, person);

        if (target === undefined) {
            throw new HttpError(404, "No such person.");
        }

        const place = this.#app.computerName(id);

        if (
            target.sessions !== undefined ||
            this.#app.policy.inCharge(target, id) ||
            !this.#app.policy.mayUse(target, id)
        ) {
            throw new HttpError(
                400,
                this.#app.policy.inCharge(target, id)
                    ? `${target.name} is in charge of ${place}: every folder there is theirs.`
                    : `${target.name} cannot use ${place}. Whoever is in charge of it chooses who uses it.`,
            );
        }

        if (!this.#app.policy.prompts(target) && to === "start") {
            throw new HttpError(
                400,
                `${target.name} is a viewer: they start nothing. Choose Current sessions, New sessions, or All sessions.`,
            );
        }

        /** Why `by`, who is not in charge there, cannot give a folder. */
        const cannotGive = (): string =>
            this.#app.policy.reshares(by, id)
                ? "You can give only a folder that was given to you."
                : `You cannot give folders on ${place}: Share what they were given is off for you there.`;

        // The folder as their list has it, or, new to them, its real path there.
        const listed = this.#app.config.givenFolders(id, person).includes(folder);

        // Someone not in charge gives only a folder of their own list, by its path there. Any other is refused before
        // it is looked up, with the answer a real folder gets: they do not learn which folders exist on that computer.
        if (!listed && to !== "none" && !this.#app.policy.mayGiveFolder(by, id, folder)) {
            throw new HttpError(403, cannotGive());
        }

        const path =
            listed || to === "none"
                ? folder
                : id === THIS_SERVER
                  ? await this.#realFolderHere(folder)
                  : await this.#app.runners.checkFolder(id, folder);

        const allowed = (): void => {
            const from = this.#app.config.folderLevel(id, person, path);

            if (!this.#app.policy.maySetLevel(by, id, target, path, from, to)) {
                throw new HttpError(
                    403,
                    to === "none"
                        ? `Only whoever gave ${target.name} that folder, or whoever is in charge of ${place}, can take it back.`
                        : from === "none" && !this.#app.policy.mayGiveFolder(by, id, path)
                          ? cannotGive()
                          : `You can let ${target.name} see the sessions in it only in a folder you gave them, while you access all sessions in it yourself.`,
                );
            }
        };

        allowed();
        await this.#inTurn(async () => {
            // Asked again where it is saved: the folder was looked up meanwhile.
            allowed();

            if (this.#app.config.folderLevel(id, person, path) === to) {
                return;
            }

            this.#app.config.setFolderLevel(id, person, path, to, this.#app.now(), by.id);
            await this.#finishHandOvers(id, person);
        });
        this.#app.accessChanged();
        this.#app.runners.changed();
    }

    /** `folder` on this server, `~` its home, as its real path; refused when it is not a folder here. */
    async #realFolderHere(folder: string): Promise<string> {
        const path = resolvePath(
            this.#app.home,
            folder.trim().replace(/^~(?=\/|$)/, this.#app.home),
        );
        const found = await realpath(path).catch(() => undefined);

        if (found === undefined || !(await stat(found)).isDirectory()) {
            throw new HttpError(400, `${folder.trim()} is not a folder here.`);
        }

        return found;
    }

    /**
     * Give `person` one right, or take it back: the one setter for every right given one person at a time
     * (`rights.ts`). With `computer`, a right held on that computer (`#setComputerRight`); without, one held
     * everywhere (`#setPersonRight`).
     */
    setRight(
        by: User,
        change: { person: unknown; right: unknown; on: unknown; computer?: string },
    ): void {
        if (change.computer === undefined) {
            this.#setPersonRight(by, change.person, change.right, change.on);
        } else {
            this.#setComputerRight(by, change.computer, change.person, change.right, change.on);
        }
    }

    /**
     * Who manages `person` gives them one right everywhere, or takes it back: to link computers of their own, invite
     * people, manage people, keep sessions warm, or, to a viewer with a full account, chat with one person. One that
     * only the owner gives (`rights.ts` `gives`), only the owner. Only to someone who can be given it; and a user who
     * manages people gives only what they have themselves, else a second account of theirs would get more than they
     * have (`access.ts` `offer`, which says the same to People). Taking it back needs none of that. It changes nothing
     * done with it but what asks again: an invite they made stops working (`auth.ts` `redeem`); a session they keep
     * warm stays so until someone turns it off; a viewer's chats stay stored, for when they have the chat again.
     */
    #setPersonRight(by: User, person: unknown, right: unknown, on: unknown): void {
        if (typeof person !== "string" || !isRight(right, "person")) {
            throw new HttpError(400, `Send right (${PERSON_RIGHTS.join(", ")}) and on.`);
        }

        if (typeof on !== "boolean") {
            throw new HttpError(400, "on must be true or false.");
        }

        if (declared(right).gives === "owner" && !this.#app.policy.isOwner(by)) {
            throw new HttpError(403, "Only the owner gives that permission.");
        }

        const target = this.#app.config.userById(person);

        this.#app.policy.requireManagePerson(by, target);

        if (target === undefined || this.#app.policy.isOwner(target)) {
            throw new HttpError(404, "No such person");
        }

        if (on) {
            const offer = this.#app.policy.offer(by, target, right);

            if (offer === undefined) {
                const { label, whole, viewers } = declared(right);

                throw new HttpError(
                    400,
                    viewers === true
                        ? `${target.name} must be a viewer with a full account to ${label.toLowerCase()}.`
                        : `${target.name} must be a user${whole === true ? " who is not limited to one session" : ""} to ${label.toLowerCase()}.`,
                );
            }

            // Not more than their own.
            if (offer === "lacking") {
                throw new HttpError(403, "You can only give what you have yourself.");
            }
        }

        this.#app.config.setPersonRight(person, right, on);
        void this.#app.refreshUser(person);
        this.#app.peopleChanged();
        // Who links computers changes what the Runners sheet offers them.
        this.#app.accessChanged();
    }

    /**
     * Who is in charge gives or takes back a right on computer `id` for a user chosen there. Only the computer's
     * owner chooses who manages it. When someone's charge ends, what they had by it is handed over (`settle`).
     */
    #setComputerRight(by: User, id: string, person: unknown, right: unknown, on: unknown): void {
        if (id !== THIS_SERVER) {
            this.#app.runners.require(id);
        }

        if (typeof person !== "string" || !isRight(right, "computer") || typeof on !== "boolean") {
            throw new HttpError(400, `Send person, right (${COMPUTER_RIGHTS.join(", ")}), and on.`);
        }

        if (!this.#app.policy.mayGiveRight(by, id, right)) {
            if (right === "manages") {
                throw new HttpError(
                    403,
                    `Only the owner of ${this.#app.policy.called(by, id)} chooses who manages it.`,
                );
            }

            this.#app.policy.requireManage(by, id);
        }

        const target = this.#app.config.userById(person);

        if (target === undefined || !this.#app.policy.mayUse(target, id)) {
            throw new HttpError(400, `Choose them for ${this.#app.policy.called(by, id)} first.`);
        }

        if (
            right === "manages"
                ? this.#app.policy.linkerOf(id) === target.id
                : this.#app.policy.inCharge(target, id)
        ) {
            throw new HttpError(
                400,
                "Who is in charge of a computer needs no such permission there.",
            );
        }

        if (!this.#app.policy.prompts(target)) {
            throw new HttpError(400, "A viewer cannot prompt: make them a user first.");
        }

        if (!this.#app.config.setComputerRight(id, person, right, on)) {
            throw new HttpError(400, `Choose them for ${this.#app.policy.called(by, id)} first.`);
        }

        if (right === "manages") {
            void this.#app.refreshUser(person);
            this.#app.peopleChanged();
        }

        this.#app.accessChanged();
    }

    /**
     * `by`, in charge of session `id`'s computer, takes that one session from `personId`, and nothing else of theirs:
     * shared with them, it is no longer; started by them, it moves to `by` with the tasks they set up in it
     * (`handOver`); invited to it alone, they are no longer. They leave it at once.
     */
    async revokeSession(by: User, id: ConversationId, personId: unknown): Promise<void> {
        const root = this.#app.rootOf(id);
        const facts = this.#app.policy.session(String(root));

        this.#app.requireSee(by, root);

        if (facts === undefined || facts.pip !== undefined) {
            throw new HttpError(404, "Not a session");
        }

        this.#app.policy.requireManage(by, facts.computer);

        const person =
            typeof personId === "string" ? this.#app.config.userById(personId) : undefined;

        if (person === undefined) {
            throw new HttpError(400, "That person is not on this server.");
        }

        if (this.#app.policy.inCharge(person, facts.computer)) {
            throw new HttpError(
                400,
                `${person.name} is in charge of ${this.#app.computerName(facts.computer)}: every session there is theirs.`,
            );
        }

        const invited = person.sessions?.includes(facts.id) === true;

        // Theirs by its folder alone: there is no one session to take, only the folder's switch.
        if (this.#app.policy.seesOnlyByFolder(person, facts.id)) {
            throw new HttpError(
                400,
                `${person.name} accesses all sessions in that folder. Turn that off on the folder.`,
            );
        }

        if (
            !invited &&
            this.#app.policy.starter(facts) !== person.id &&
            !this.#app.policy.hasShare(person, facts.id)
        ) {
            throw new HttpError(404, `${person.name} does not have that session.`);
        }

        if (invited) {
            this.#app.config.updateUser(person.id, {
                sessions: person.sessions!.filter((each) => each !== facts.id),
            });
        }

        await this.handOver(person.id, facts.computer, facts.id);
        void this.#app.refreshUser(person.id);
        this.#app.accessChanged();
        this.#app.peopleChanged();
        await this.#app.collab.activity(root, by, `took the session from ${person.name}`);
    }

    /**
     * `person` leaves computer `computer` (undefined: every one): removed, no longer chosen there, no longer given a
     * folder, or limited to sessions. Their sessions there that they may no longer use move to who is in charge of it, and so does each task they
     * set up on a session there that they may no longer steer: on their own sessions and on sessions shared with them
     * alike (`handTasks`). One commit moves both, so a restart never leaves a task with someone who left
     * (`#handOverGone` finishes one that removing a person began). The same save drops a removed person from session
     * shares. Nothing stops.
     *
     * With `only` (a top session there), that session alone is taken from them (`revokeSession`): it is no longer
     * shared with them, and one they started moves although they may still use its folder.
     */
    async handOver(person: string, computer?: string, only?: string): Promise<void> {
        const gone = this.#app.config.userById(person) === undefined;
        const on = (where: string) => computer === undefined || where === computer;
        const moved = new Map<string, string>();
        let lost = new Map<string, string>();

        await this.#app.commit(async (tx) => {
            const sessions = await this.#app.sessionsIn(tx);

            for (const [id, meta] of Object.entries(sessions.items)) {
                const where = meta.runner ?? THIS_SERVER;

                if ((only !== undefined && id !== only) || !on(where)) {
                    continue;
                }

                // Removed: no session says when they used it, or that a share was theirs to end.
                if (gone) {
                    forgetPerson(meta, person);
                }

                if (only !== undefined || (gone && meta.sharedWith?.includes(person) === true)) {
                    const kept = meta.sharedWith?.filter((each) => each !== person);

                    if (kept === undefined || kept.length === 0) {
                        delete meta.sharedWith;
                    } else {
                        meta.sharedWith = kept;
                    }

                    noteShares(meta);
                }

                if (this.#app.policy.starter(meta) !== person || meta.pip !== undefined) {
                    continue;
                }

                // By the record, whatever their role: a viewer who started it as a user keeps it while its folder is
                // still given to them (`access.ts` `holdsFolder`). Someone limited to sessions uses no computer, and
                // keeps the ones they started among those: they still see them (`seesWith`).
                const stays =
                    only === undefined &&
                    !gone &&
                    (this.#app.config.userById(person)?.sessions?.includes(id) === true ||
                        this.#app.policy.holdsFolder(
                            { id: person },
                            where,
                            this.#app.accessFolder(meta),
                        ));

                if (stays) {
                    continue;
                }

                moved.set(id, this.#takeFrom(meta, id, person));
            }

            lost = await this.handTasks(tx, sessions, person, {
                ...(computer === undefined ? {} : { computer }),
                ...(only === undefined ? {} : { only }),
                moved,
            });
        }, context);

        // Pi worked for them in a session that is no longer theirs: it now works for who has it, until someone writes.
        this.#app.worksFor(person, lost);

        if (gone) {
            this.#app.attribution.forget(person, (id) => this.#app.starterOf(id));
        }
    }

    /**
     * In an open commit: each task `person` set up on a session they no longer have goes to who is in charge of that
     * session's computer (the owner for this server, a runner's linker): its webhooks, its repository and pull request
     * watches, its schedules, its goals, and the background commands Pi runs for them there. One rule for every way of losing a
     * session: it is no longer shared with them, it was taken from them, they left its computer or its folder, or they
     * were removed. Whether they still have a session is the policy's to say, by its one rule (`access.ts` `seesWith`),
     * over the session as this commit leaves it (`sessions`): a share counts for someone not chosen there, and a person
     * invited to sessions alone has exactly those. Their role is not asked: made a viewer, they keep their tasks, and
     * prompt again with them.
     *
     * `scope`: only the sessions on `computer`; only the top session `only`; `moved`: the sessions this commit already
     * took from them, with who has each now. Returns each top session they lost, with who has its tasks now, for
     * `worksFor` once the commit is saved.
     */
    async handTasks(
        tx: Tx,
        sessions: { items: Record<string, SessionMeta> },
        person: string,
        scope: { computer?: string; only?: string; moved?: ReadonlyMap<string, string> } = {},
    ): Promise<Map<string, string>> {
        const gone = this.#app.config.userById(person) === undefined;
        const lost = new Map<string, string>();

        for (const [id, meta] of Object.entries(sessions.items)) {
            const computer = meta.runner ?? THIS_SERVER;

            if (
                meta.pip !== undefined ||
                (scope.computer !== undefined && computer !== scope.computer) ||
                (scope.only !== undefined && id !== scope.only)
            ) {
                continue;
            }

            const folder = (): string => this.#app.accessFolder(meta);
            const has =
                !gone &&
                scope.moved?.has(id) !== true &&
                this.#app.policy.seesWith(
                    { id: person },
                    {
                        id,
                        computer,
                        createdAt: meta.createdAt,
                        ...(meta.createdBy === undefined ? {} : { createdBy: meta.createdBy }),
                        ...(meta.sharedWith === undefined
                            ? {}
                            : { sharedWith: [...meta.sharedWith] }),
                        get folder() {
                            return folder();
                        },
                    },
                );

            if (has) {
                continue;
            }

            // Who is in charge there; the owner, where that is someone no longer here.
            const charge = scope.moved?.get(id) ?? this.#app.policy.inChargeOf(id);
            const to =
                this.#app.config.userById(charge) === undefined ? this.#app.ownerId() : charge;

            if (to !== person) {
                lost.set(id, to);
            }
        }

        if (lost.size === 0) {
            return lost;
        }

        const swap = (target: number, item: { by?: string; requestedBy?: string }): void => {
            const to = lost.get(String(this.#app.rootOf(target as unknown as ConversationId)));

            if (to === undefined) {
                return;
            }

            if (item.by === person) {
                item.by = to;
            }

            if (item.requestedBy === person) {
                item.requestedBy = to;
            }
        };

        for (const hook of Object.values((await tx.doc(HooksDoc)).items)) {
            const previousOwner = hook.by;

            swap(hook.target, hook);

            if (hook.by !== previousOwner) {
                rotateHookSecret(hook);
                hook.reconnectAfterHandover = true;
            }
        }

        for (const watch of Object.values((await tx.doc(RepoWatchesDoc)).items)) {
            swap(watch.target, watch);
        }

        for (const [key, to] of lost) {
            const root = Number(key) as unknown as ConversationId;

            for (const conversation of this.#app.conversationsOf(root)) {
                const watch = (await tx.doc(WatchDoc, conversation)).watch;

                if (watch !== undefined) {
                    swap(Number(conversation), watch);
                }

                for (const schedule of Object.values(
                    (await tx.doc(ScheduleDoc, conversation)).items,
                )) {
                    swap(Number(conversation), schedule);
                }

                // A goal they set: its checks run as its person's (`extensions/goals.ts` asks `canSteer` of `by`).
                const goal = (await tx.doc(GoalDoc, conversation)).goal;

                if (goal !== undefined) {
                    swap(Number(conversation), goal);
                }

                // A command Pi runs for them in the background: Pi is told of its end as the work of who has its
                // tasks now. One whose message is already saved to go (`batch`) goes as it was.
                for (const task of Object.values(
                    (await tx.doc(BackgroundDoc, conversation)).items,
                )) {
                    if (
                        task.requestedBy === person &&
                        task.toldAt === undefined &&
                        task.batch === undefined
                    ) {
                        task.requestedBy = to;
                    }
                }
            }
        }

        return lost;
    }

    /**
     * In an open commit: session `id` (`meta`, its record there) is no longer `person`'s, who started it. It is now
     * that of who is in charge of its computer, who is returned, and it is shared with neither of them.
     */
    #takeFrom(meta: SessionMeta, id: string, person: string): string {
        const to = this.#app.policy.inChargeOf(id);

        meta.createdBy = to;
        meta.sharedWith = meta.sharedWith?.filter((each) => each !== to && each !== person);
        noteShares(meta);

        return to;
    }

    /**
     * In an open commit that moved top session `id` to another folder (`sessions`: as this commit leaves them), what
     * follows from its folder, in this same save: nothing that cuts a move short leaves a session or a task with
     * someone who lost it.
     *
     * Its starter, moved by someone else out of the folders given to them: the session is no longer theirs to use, as
     * with a folder taken back (`handOver`), so it and their tasks on it go to who is in charge of its computer. Only
     * when the move is what took it: a starter who could not work in its folder before either keeps what they had.
     *
     * Whoever had it by its folder alone (`access.ts` `seesFolder`) and no longer does hands the tasks they set up on
     * it to who is in charge (`handTasks`). Who still has it another way, or by its new folder too, keeps theirs.
     *
     * Returns, for each such person, what `handTasks` does, for `worksFor` once the commit is saved.
     */
    async handMoved(
        tx: Tx,
        sessions: { items: Record<string, SessionMeta> },
        id: string,
    ): Promise<[string, Map<string, string>][]> {
        const was = this.#app.sessionMeta(id as unknown as ConversationId);
        const now = sessions.items[id];
        const handed: [string, Map<string, string>][] = [];

        if (was === undefined || now === undefined || was.pip !== undefined) {
            return handed;
        }

        const computer = was.runner ?? THIS_SERVER;
        const from = this.#app.accessFolder(was);
        const to = this.#app.accessFolder(now);

        if (from === to) {
            return handed;
        }

        const starter = this.#app.policy.starter(now);

        if (
            this.#app.policy.mayUseFolder({ id: starter }, computer, from) &&
            !this.#app.policy.mayUseFolder({ id: starter }, computer, to)
        ) {
            const charge = this.#takeFrom(now, id, starter);

            if (charge !== starter) {
                handed.push([
                    starter,
                    await this.handTasks(tx, sessions, starter, {
                        only: id,
                        moved: new Map([[id, charge]]),
                    }),
                ]);
            }
        }

        for (const person of this.#app.config.users) {
            // Only someone who accesses all sessions in a folder there can lose a session by its move. Whether they had
            // it is asked of the record as it is published: the move is not saved yet.
            if (
                person.id === starter ||
                this.#app.config.seenFolders(was.runner ?? THIS_SERVER, person.id).length === 0 ||
                !this.#app.policy.maySee(person, id)
            ) {
                continue;
            }

            const lost = await this.handTasks(tx, sessions, person.id, { only: id });

            if (lost.size > 0) {
                handed.push([person.id, lost]);
            }
        }

        return handed;
    }

    /**
     * At startup: hand over what is still saved for people no longer here, whose removal a restart cut short before its
     * hand-over was saved.
     */
    async #handOverGone(): Promise<void> {
        const known = new Set(this.#app.config.users.map((each) => each.id));
        const left = new Set<string>();

        const check = (by: string | undefined): void => {
            if (by !== undefined && !known.has(by)) {
                left.add(by);
            }
        };

        for (const meta of Object.values(this.#app.sessionCatalogue())) {
            if (meta.pip === undefined) {
                check(meta.createdBy);

                for (const person of meta.sharedWith ?? []) {
                    check(person);
                }
            }
        }

        const hooks = await this.#app.harness.snapshot(HooksDoc, context);
        const watches = await this.#app.harness.snapshot(RepoWatchesDoc, context);

        for (const hook of Object.values(hooks?.items ?? {})) {
            check(hook.by);
        }

        for (const watch of Object.values(watches?.items ?? {})) {
            check(watch.by);
        }

        for (const key of Object.keys(this.#app.sessionCatalogue())) {
            for (const conversation of this.#app.conversationsOf(
                Number(key) as unknown as ConversationId,
            )) {
                check(
                    (await this.#app.harness.snapshot(WatchDoc, conversation, context))?.watch?.by,
                );

                for (const schedule of Object.values(
                    (await this.#app.harness.snapshot(ScheduleDoc, conversation, context))?.items ??
                        {},
                )) {
                    check(schedule.by);
                    check(schedule.requestedBy);
                }

                check((await this.#app.harness.snapshot(GoalDoc, conversation, context))?.goal?.by);

                const background = await this.#app.harness.snapshot(
                    BackgroundDoc,
                    conversation,
                    context,
                );

                for (const task of Object.values(background?.items ?? {})) {
                    if (task.toldAt === undefined && task.batch === undefined) {
                        check(task.requestedBy);
                    }
                }
            }
        }

        for (const person of left) {
            await this.handOver(person);
        }

        // Their chats with one person too.
        await this.#app.direct.forgetGone();

        // Do not create an index at startup just to finish deletions.
        if ((await this.#app.harness.snapshot(ProjectChatIndexDoc, context)) !== undefined) {
            await this.#app.projectChat.forgetGone();
        }
    }

    /**
     * Who manages them changes what someone may do: their role, or which session they may open. A refusal is thrown at
     * once. What it returns ends when the work they may no longer steer has stopped (`#stopRevoked`).
     */
    setAccess(
        by: User,
        userId: string,
        patch: { role?: unknown; sessions?: unknown; temporary?: unknown; expiresAt?: unknown },
    ): Promise<void> {
        const target = this.#app.config.userById(userId);

        this.#app.policy.requireManagePerson(by, target);

        if (target === undefined) {
            throw new HttpError(404, "No such person");
        }

        if (patch.expiresAt !== undefined && target.temporary !== true) {
            throw new HttpError(409, "Only a temporary account expires.");
        }

        if (this.#app.policy.isOwner(target)) {
            throw new HttpError(400, "The owner can do everything");
        }

        const change: {
            sessions?: string[] | undefined;
            temporary?: false;
            expiresAt?: number;
        } = {};
        let role: GivenRole | undefined;

        // A temporary account becomes a full one, never the other way: an invite alone makes one temporary.
        if (patch.temporary !== undefined) {
            if (patch.temporary !== false) {
                throw new HttpError(400, "A temporary account can only be made a full one.");
            }

            change.temporary = false;
        }

        if (patch.expiresAt !== undefined) {
            if (patch.expiresAt === null) {
                change.expiresAt = undefined;
            } else if (
                typeof patch.expiresAt === "number" &&
                Number.isFinite(patch.expiresAt) &&
                patch.expiresAt > this.#app.now()
            ) {
                change.expiresAt = patch.expiresAt;
            } else {
                throw new HttpError(400, "expiresAt must be a time in the future, or null");
            }
        }

        if (patch.role !== undefined) {
            if (!isGivenRole(patch.role)) {
                throw new HttpError(400, "role must be guest or viewer");
            }

            // A temporary account links no authenticator, so it stays a viewer until it is a full account.
            if (rolePrompts(patch.role) && target.temporary === true) {
                throw new HttpError(
                    409,
                    `${target.name} has a temporary account. Turn on "Allow viewer to become a user and prompt" first.`,
                );
            }

            // Steering needs their own authenticator: it proves it is them when a session needs an approval.
            if (
                rolePrompts(patch.role) &&
                !this.#app.policy.prompts(target) &&
                !this.#app.authenticators.linked(target.id)
            ) {
                throw new HttpError(
                    409,
                    `${target.name} must link an authenticator first: on their page in People.`,
                );
            }

            role = patch.role;
        }

        if (patch.sessions !== undefined) {
            if (patch.sessions === null) {
                change.sessions = undefined;
            } else if (
                Array.isArray(patch.sessions) &&
                // A session they have already, or one the owner may share (`access.ts` `mayShare`): never one on a computer
                // someone else is in charge of, which the owner does not see. Such a one answers as a missing one.
                patch.sessions.every(
                    (each) =>
                        this.#app.sessionMeta(each as ConversationId) !== undefined &&
                        (target.sessions?.includes(String(each)) === true ||
                            this.#app.policy.mayShare(by, String(each))),
                )
            ) {
                change.sessions = patch.sessions.map(String);
            } else {
                throw new HttpError(400, "sessions must be null or a list of session ids");
            }
        }

        // One save. A role is written in one place (`config.ts` `giveRole`).
        if (role === undefined) {
            this.#app.config.updateUser(userId, change);
        } else {
            this.#app.config.giveRole(userId, role, change);
        }

        // They may steer less now: what Pi did for them where they no longer steer stops, and what they queued there goes.
        const cleanup = this.#app.stopRevoked(userId);

        void this.#app.refreshUser(userId);
        this.#app.accessChanged();
        this.#app.peopleChanged();

        return cleanup;
    }

    /**
     * Remove `person`'s authenticator (`by`: themselves with a code, or who manages them). Steering needs one
     * (`setAccess`), so a guest views until they link a new one. Their tabs, requests, and lists follow at once.
     */
    removeAuthenticator(person: string, by: User, code?: string): void {
        this.#app.authenticators.remove(
            person,
            by,
            code,
            this.#app.policy.isOwner(by) || this.#app.policy.mayManagePerson(by, { id: person }),
        );

        const target = this.#app.config.userById(person);

        if (target !== undefined && this.#app.policy.isUser(target)) {
            this.#app.config.pauseUser(person);
            void this.#app.refreshUser(person);
            this.#app.accessChanged();
        }

        this.#app.peopleChanged();
    }

    /**
     * Confirm their authenticator and restore a paused user with what was saved when it was removed. Who manages them
     * reads that one is linked, and may make them a user only then: every people list follows, also when nothing was
     * paused (a first link).
     */
    confirmAuthenticator(user: User, code: string): void {
        this.#app.authenticators.confirm(user.id, code);

        const person = this.#app.config.userById(user.id);

        if (
            person !== undefined &&
            person.paused !== undefined &&
            !this.#app.policy.prompts(person) &&
            person.temporary !== true
        ) {
            this.#app.config.resumeUser(user.id);
            void this.#app.refreshUser(user.id);
            this.#app.accessChanged();
        }

        this.#app.peopleChanged();
    }

    async removeUser(by: User, userId: string): Promise<void> {
        this.#app.policy.requireManagePerson(by, this.#app.config.userById(userId));

        if (this.#app.policy.isOwner({ id: userId })) {
            throw new HttpError(400, "The owner cannot be removed");
        }

        await this.forget(userId);
    }

    /** Remove temporary accounts that have reached their end, as if someone removed them in People. */
    async expireAccounts(now = this.#app.now()): Promise<number> {
        let removed = 0;

        for (const user of this.#app.config.users) {
            if (
                !this.#app.policy.isOwner(user) &&
                user.expiresAt !== undefined &&
                user.expiresAt <= now &&
                this.#app.config.userById(user.id) !== undefined
            ) {
                await this.forget(user.id);
                removed += 1;
            }
        }

        return removed;
    }

    /**
     * Who is in charge of computer `id` chooses its people: the whole list. Who is no longer chosen leaves its sessions
     * at once; their sessions there, and their tasks, move to who is in charge (`handOver`).
     */
    async choosePeople(id: string, users: string[], by?: User): Promise<void> {
        await this.#choose(id, (now) => {
            if (by !== undefined) {
                this.#requireChoosing(
                    by,
                    id,
                    now.filter((person) => !users.includes(person)),
                );
            }

            return users;
        });
    }

    /** Check the current list and rights before any change to who is chosen is saved. */
    #requireChoosing(by: User, id: string, removed: readonly string[]): void {
        this.#app.policy.requireManage(by, id);

        if (removed.some((person) => !this.#app.policy.mayUnchoose(by, id, { id: person }))) {
            throw new HttpError(
                403,
                `Only the owner of ${this.#app.policy.called(by, id)} takes a manager off it.`,
            );
        }
    }

    /**
     * Change the people of computer `id`: `next` gives the new list from the list as it is. One such change at a time,
     * on any computer: a change reads the list, saves it, and takes back what the people it dropped had there
     * (`#finishLeaving`), and a second change in between could end the mark of someone the first has not finished.
     *
     * The list is saved first, with everyone it drops marked as leaving in that same save (`config.ts`
     * `ComputerAccess.leaving`): from then on no share there counts for them (`access.ts` `Computer.leaving`), though
     * the shares themselves are saved elsewhere and are removed a moment later.
     */
    async #choose(id: string, next: (now: readonly string[]) => string[]): Promise<void> {
        await this.#inTurn(async () => {
            const users = next(this.#app.config.computer(id)?.users ?? []);
            const managers = this.#app.config.rightHolders(id, "manages");

            this.#app.config.setUsers(id, users);

            if (
                managers.some(
                    (person) => !this.#app.config.rightHolders(id, "manages").includes(person),
                )
            ) {
                this.#app.peopleChanged();
            }

            // Their tabs leave at once, before the saves below: no event of a session there reaches them meanwhile.
            this.#app.accessChanged();
            await this.#finishLeaving(id);
        });
    }

    /**
     * One change of what people have on a computer at a time, on any computer: who is chosen (`#choose`), a person's
     * folders (`giveFolders`), and all sessions in one (`seeFolder`). Each saves the settings, then takes back what
     * they no longer cover, and ends the mark of what is still owed; a second change in between could end the mark of
     * something the first has not finished. A change that fails does not hold up the next.
     */
    async #inTurn<T>(change: () => Promise<T>): Promise<T> {
        const earlier = this.#choosing;

        let done = (): void => {};

        this.#choosing = new Promise<void>((resolve) => {
            done = resolve;
        });

        try {
            await earlier;

            return await change();
        } finally {
            done();
        }
    }

    /**
     * A server from before the access rules, at its first start with them (`config.ts` `keepAccess`). The people it
     * chose had every session here, so each session here is shared with them, in one commit. Then the sessions someone
     * other than the owner prompts get the owner's approval, in one save, so the upgrade itself locks nobody out: the
     * ones used within the default approval time, and the ones a person is held to. An older one would have ended by
     * now anyway, and is renewed as any other. Sessions on a runner are left alone: no server had runners without
     * rules of their own for them. Only after both saves is the file done: a start cut short leaves it as it was, and
     * the next start does all of this again, which adds nothing twice.
     */
    async #finishUpgrade(): Promise<void> {
        const upgrade = this.#app.config.accessUpgrade;

        if (upgrade === undefined) {
            return;
        }

        const chosen = this.#app.config.server.users ?? [];
        const people = upgrade.filter((each) => chosen.includes(each));
        const owner = this.#app.ownerId();
        let shared = 0;

        await this.#app.commit(async (tx) => {
            shared = 0;

            for (const meta of Object.values((await this.#app.sessionsIn(tx)).items)) {
                if (meta.pip !== undefined || meta.runner !== undefined) {
                    continue;
                }

                const starter = this.#app.policy.starter(meta);
                const next = [
                    ...new Set([
                        ...(meta.sharedWith ?? []),
                        ...people.filter((each) => each !== starter),
                    ]),
                ];

                if (next.length > (meta.sharedWith?.length ?? 0)) {
                    meta.sharedWith = next;
                    noteShares(meta);
                    shared++;
                }
            }
        }, context);

        // Only a guest is ever locked out: the owner is never asked here, and a viewer prompts nothing.
        const guests = this.#app.config.users.filter((each) => this.#app.policy.isUser(each));
        const held = new Set(guests.flatMap((each) => each.sessions ?? []));
        const since = this.#app.now() - approvalDays({}) * DAY_MS;
        const approved =
            guests.length === 0
                ? 0
                : this.#app.folderApprovals.approveNew(
                      Object.entries(this.#app.sessionCatalogue())
                          .filter(
                              ([key, meta]) =>
                                  meta.pip === undefined &&
                                  meta.runner === undefined &&
                                  (held.has(key) || meta.updatedAt >= since),
                          )
                          .map(([key, meta]) => ({
                              session: key,
                              computer: THIS_SERVER,
                              folder: this.#app.accessFolder(meta),
                              user: this.#app.policy.starter(meta),
                          })),
                      "owner",
                      owner,
                  );

        this.#app.log(
            `[info] Access rules: ${people.length} people keep what they had on this server (${shared} sessions shared, ${approved} approved).`,
        );
        this.#app.config.clearAccessUpgrade();
        this.#app.accessChanged();
    }

    /**
     * Take back what the people leaving computer `id` still have there (`config.ts` `ComputerAccess.leaving`): their
     * shares, in one commit; then their sessions and tasks, which move to who is in charge (`handOver`). Only then are
     * they no longer marked: a restart in between leaves the mark, and the next start finishes it. Chosen again later,
     * they see only what is shared with them anew.
     */
    async #finishLeaving(id: string): Promise<void> {
        const leaving = [...this.#app.config.leaving(id)];

        if (leaving.length === 0) {
            return;
        }

        await this.#app.commit(async (tx) => {
            for (const meta of Object.values((await this.#app.sessionsIn(tx)).items)) {
                if ((meta.runner ?? THIS_SERVER) !== id || meta.sharedWith === undefined) {
                    continue;
                }

                const kept = meta.sharedWith.filter((each) => !leaving.includes(each));

                if (kept.length === 0) {
                    delete meta.sharedWith;
                } else {
                    meta.sharedWith = kept;
                }

                noteShares(meta);
            }
        }, context);

        for (const person of leaving) {
            await this.handOver(person, id);
        }

        this.#app.config.clearLeaving(id, leaving);
        this.#app.accessChanged();
    }

    /**
     * Hand over what the people marked on computer `id` may no longer use there (`config.ts`
     * `ComputerAccess.handOver`), and `also`'s: a folder was taken back from them, or all sessions in one. Their sessions
     * in folders no longer theirs, and the tasks they set up on sessions they no longer steer, move on (`handOver`). The
     * settings were saved first, with the mark in that save; only after the hand-overs is it ended, so a restart in
     * between leaves it and the next start finishes it.
     *
     * A hand-over is marked from outside this line too (a right or a role taken back: `#setComputerRight`,
     * `setAccess`), also while this pass waits for a save. Such a mark can be for someone this pass handed over a
     * moment before, by what they still had then, and the list does not show it twice. So the marks are counted
     * (`config.ts` `handOverMarks`): when one was made during the pass, nothing is ended and the pass is made again.
     */
    async #finishHandOvers(id: string, also?: string): Promise<void> {
        for (;;) {
            const marks = this.#app.config.handOverMarks;
            const owed = [...this.#app.config.handOvers(id)];

            for (const person of new Set(also === undefined ? owed : [...owed, also])) {
                await this.handOver(person, id);
            }

            if (this.#app.config.handOverMarks === marks) {
                this.#app.config.clearHandOvers(id, owed);

                return;
            }
        }
    }

    /**
     * Finish the hand-overs the settings still owe (`config.ts` `ComputerAccess.handOver`), on every computer: after a
     * change that ended someone's charge of a computer, their sessions outside the folders given to them, and the
     * tasks they set up on sessions they no longer steer, move to its owner (`handOver`). The mark was saved with the
     * change, so a restart in between
     * leaves it and the next start finishes it. `accessChanged` starts this; a route that made such a change waits
     * for it, so that its answer says what is so.
     */
    async settle(): Promise<void> {
        await this.#inTurn(async () => {
            let owed = false;

            for (const id of [THIS_SERVER, ...this.#app.config.runners.map((each) => each.id)]) {
                if (this.#app.config.handOvers(id).length > 0) {
                    owed = true;
                    await this.#finishHandOvers(id);
                }
            }

            if (owed) {
                this.#app.accessChanged();
            }
        });
        // Work that the changes so far revoked has stopped too (`app.ts` `accessChanged`).
        await this.#app.revoked();
    }

    /**
     * Who is in charge of computer `id` chooses `person` for it, or no longer: its list as it is now, with that one
     * change (`choosePeople`). Read and saved in one step, so two such changes at once both count. A person who cannot be
     * chosen is refused with the reason, where the whole list leaves them out without a word.
     */
    async choosePerson(id: string, person: string, on: boolean, by?: User): Promise<void> {
        const target = this.#app.config.userById(person);

        if (target === undefined) {
            throw new HttpError(404, "No such person");
        }

        // The computer's owner has it without being chosen. A person who manages it must be chosen for it.
        if (on && target.id === this.#app.policy.linkerOf(id)) {
            throw new HttpError(400, `${target.name} is in charge of it, and has it anyway.`);
        }

        if (on && target.sessions !== undefined) {
            throw new HttpError(
                400,
                `${target.name} is invited to one session only. Remove that limit first.`,
            );
        }

        await this.#choose(id, (now) => {
            if (by !== undefined) {
                this.#requireChoosing(by, id, on ? [] : [person]);
            }

            return on ? [...now, person] : now.filter((each) => each !== person);
        });
    }

    /**
     * Someone joined with `inviter`'s invite to every session: they see the sessions `inviter` started, as they are now.
     * Sessions started later are not theirs to see unless shared. Only the inviter's own: a session someone else
     * started is not the inviter's to give, also when it is shared with them, or with everyone on its computer
     * (`access.ts` `mayShare`). And only sessions `inviter` may still see.
     *
     * With `scope.folder`, the invite was to one folder: only the sessions `inviter` started in it on that computer.
     * With `scope.chosen`, it was to the sessions `inviter` chose (top session ids): only those of them `inviter` may
     * still share now (`access.ts` `mayShare`), started by them or not.
     *
     * They are also chosen for each computer on which a session became theirs, where `inviter` is in charge of it: a
     * session is shared only with people chosen for its computer (`commands.ts` `shareSession`), so its switch says
     * what they have, and turning it off takes those sessions back. On a computer someone else is in charge of, the
     * sessions are shared and the choice stays with who is in charge.
     */
    async welcome(
        person: string,
        inviter: string,
        scope: {
            folder?: { computer: string; path: string };
            chosen?: readonly string[];
        } = {},
    ): Promise<void> {
        const { folder, chosen } = scope;
        const by = this.#app.config.userById(inviter);

        if (by === undefined) {
            return;
        }

        const computers = new Set<string>();

        await this.#app.commit(async (tx) => {
            const sessions = await this.#app.sessionsIn(tx);

            // It can run again: only what this run shared counts.
            computers.clear();

            for (const [key, meta] of Object.entries(sessions.items)) {
                if (meta.pip !== undefined || !this.#app.policy.maySee(by, key)) {
                    continue;
                }

                const computer = meta.runner ?? THIS_SERVER;
                const given =
                    chosen !== undefined
                        ? chosen.includes(key) && this.#app.policy.mayShare(by, key)
                        : this.#app.policy.starter(meta) === inviter &&
                          (folder === undefined ||
                              (computer === folder.computer &&
                                  inFolder(this.#app.accessFolder(meta), folder.path)));

                if (given) {
                    // One they had already keeps who shared it with them.
                    if (meta.sharedWith?.includes(person) !== true) {
                        meta.sharedWith = [...(meta.sharedWith ?? []), person];
                        noteShares(meta, [person], inviter);
                    }

                    computers.add(computer);
                }
            }
        }, context);

        const joined = this.#app.config.userById(person);

        for (const computer of computers) {
            if (
                joined !== undefined &&
                joined.sessions === undefined &&
                this.#app.policy.inCharge(by, computer) &&
                !this.#app.policy.mayUse(joined, computer)
            ) {
                await this.choosePerson(computer, person, true);
            }
        }

        this.#app.accessChanged();
    }

    /**
     * Person `userId` is removed, with everything they had: by who manages them (`removeUser`), when their account
     * ends (`expireAccounts`), or with the tunnel they came through (`app.ts` `setReach`).
     */
    async forget(userId: string): Promise<void> {
        // The computers they linked go to the owner; their sessions and tasks, to who is in charge of each computer.
        this.#app.config.removeUser(userId);
        // What Pi did for them stops, and what they queued goes: nobody is left to answer for it.
        const cleanup = this.#app.stopRevoked(userId);

        const forgotten = this.#app.signOut(userId);

        for (const runner of this.#app.config.runners) {
            if (runner.createdBy === userId) {
                this.#app.config.setRunnerLinker(runner.id, this.#app.ownerId());
            }
        }

        await this.handOver(userId);
        this.#app.folderRequests.prune((request) => request.person !== userId);
        this.#app.pruneTrustRequests();
        this.#app.runners.changed();
        removeAvatar(this.#app.dataDir, userId);
        this.#app.pushStore?.removeUser(userId);
        await this.#app.direct.forget(userId);
        this.#app.peopleChanged();
        await Promise.all([cleanup, forgotten]);
    }
}
