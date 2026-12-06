/**
 * Who may use which computer, folder, and session in Pi Pocket: one policy for this server and linked runners alike.
 *
 * Every check that lists, opens, starts, or names a session or a folder asks this class. It reads its facts through
 * `AccessFacts`, so the app gives it the current records (a person removed or changed a moment ago counts at once) and
 * the tests give it plain objects.
 *
 * This is access inside Pi Pocket only. Sessions run as the computer's own system user, so an agent's shell commands can
 * read whatever that user can read, on this server as on a runner.
 */
import { HttpError } from "./errors.ts";
import type { FolderLevel } from "./config.ts";
import { roleSaid, type Role, type RoleSaid } from "./roles.ts";
import {
    canHold,
    comesWith,
    declared,
    holds,
    roleWord,
    type ComputerRight,
    type PersonRight,
    type RightKey,
    type RoleWord,
} from "./rights.ts";
import type { WebAccess } from "./host.ts";

/** The id of this server's own computer record, as `SessionMeta.runner` is absent for its sessions. */
export const THIS_SERVER = "this-server";

/**
 * What a person is told who may not chat with one person, or not with that one (`AccessPolicy.requireMessage`, and
 * `direct.ts` where a message is stored).
 */
export const NO_CHAT =
    "Chat with one person is for the owner, for users, and for viewers who were given it.";

/** What a person who uses a blocked computer is told (`AccessPolicy.blocked`). */
function blockedText(name: string): string {
    return `${name} is blocked: the person who linked it is a viewer now. It works again when they are made a user.`;
}

/**
 * A person as the policy needs them. `rights`: what they were given beyond their role, each declared in `rights.ts`
 * (to link computers of their own, invite people, manage people, keep sessions warm, chat with one person). `paused`:
 * they were a user until their authenticator was removed, and are one again when they link one (`config.ts`
 * `User.paused`).
 */
export type Person = {
    id: string;
    role: Role;
    sessions?: readonly string[];
    rights?: readonly PersonRight[];
    paused?: object;
    /** A temporary account, as its invite said (`config.ts` `User.temporary`): it is given no viewer's right. */
    temporary?: true;
};

/** A computer: this server, or a linked runner. */
export type Computer = {
    id: string;
    /**
     * Who is in charge of it: for this server, the owner; for a runner, who linked it. They choose its people, give
     * them folders, see every session on it, and are never asked for an approval there.
     */
    linker: string;
    /** Do not ask for an approval of a new session in a folder given to its starter. */
    stopAsking?: true;
    /** The people the one in charge chose: they may use it. Viewers among them only see. */
    chosen: readonly string[];
    /**
     * The people no longer chosen whose shares and sessions here are not taken back yet. No share here counts for them
     * (`#sharedWith`): being dropped ends their shares at once, before the saves that remove them, and whatever cuts
     * those saves short.
     */
    leaving: readonly string[];
    /** The folders the one in charge gave `person` here (real paths); each covers the folders in it. */
    given(person: string): readonly string[];
    /** Of those, the folders in which `person` sees every session, whoever started it (`seesFolder`). */
    sees(person: string): readonly string[];
    /**
     * Of those, the ones in which `person` sees only the sessions made up to a time ("Current sessions"): that time in
     * milliseconds, by folder. No entry here and in `seesFrom`: every session in it, also the ones made later ("All
     * sessions").
     */
    seesUntil(person: string): Readonly<Record<string, number>>;
    /**
     * Of those, the ones in which `person` sees only the sessions made at or after a time ("New sessions"): that time in
     * milliseconds, by folder.
     */
    seesFrom(person: string): Readonly<Record<string, number>>;
    /**
     * Who gave `person` each of those folders, by folder. No entry: not known (given before this was kept), so only
     * who is in charge takes that folder back.
     */
    givenBy(person: string): Readonly<Record<string, string>>;
    /**
     * The chosen people the one in charge gave `right` here (`rights.ts`): to take the wheel from a driver
     * (`overridesTurns`), or to allow a call their own message led to (`allowsOwn`).
     */
    holders(right: ComputerRight): readonly string[];
};

/** The facts of a top session (a subagent's are its top session's). */
export type SessionFacts = {
    /** The top session's id. */
    id: string;
    /** The computer it runs on: `THIS_SERVER` or a runner's id. */
    computer: string;
    /** Who started it; absent (older sessions): the owner. */
    createdBy?: string;
    /** People it is shared with, one at a time. */
    sharedWith?: readonly string[];
    /**
     * Who shared it with each of them, by person. No entry: not known, so only its starter or who is in charge of its
     * computer ends that share.
     */
    sharedBy?: Readonly<Record<string, string>>;
    /** Set on a PiP: the person it belongs to. */
    pip?: string;
    /**
     * When it was made: a folder seen with a time shows only the sessions made up to it ("Current sessions"), or at or
     * after it ("New sessions") (`seesFolder`).
     */
    createdAt: number;
    /**
     * The folder its access is judged by, a real path on its computer: its own, or the folder its git worktree came
     * from. Absent: in no folder anyone was given.
     */
    folder?: string;
};

export interface AccessFacts {
    /** The owner's id. */
    readonly ownerId: string;
    /** The current record of a person; undefined once removed. */
    person(id: string): Person | undefined;
    computer(id: string): Computer | undefined;
    /** A computer's name inside a sentence (`PocketApp.computerName`). */
    name(id: string): string;
    /** The id of every computer: `THIS_SERVER`, then each linked runner. */
    computers(): readonly string[];
    /** The facts of the top session of `id`, whichever session of its tree `id` names. */
    session(id: string): SessionFacts | undefined;
    /** Whether session `id`'s approval (`folder-approvals.ts`) is live: someone used it within their approval time. */
    approved(id: string): boolean;
}

/** May this person work in this folder: at once, after an approval, or not at all. */
export type FolderDecision =
    | { kind: "allow"; by: string; via: "inCharge" | "stopAsking" }
    | { kind: "ask" }
    | { kind: "refuse"; reason: string };

/**
 * Whether `folder` is `given` or inside it, by the path rules of the computer the two are on. Both are real paths
 * there, so `given` tells which rules: one that starts with `/` is on Linux or macOS, where `\` is a character of a
 * name like any other and only `/` parts folders; any other (`C:\work`, `\\host\share`) is on Windows, where both
 * do. So `/a/proj` does not hold the folder beside it that is named `proj\x`.
 *
 * The top folder (`/`) holds every path there, and nothing else: a remote workspace (`ssh://box/home/me`) is no
 * path on that computer, and is in no folder of it.
 */
export function inFolder(folder: string, given: string): boolean {
    const windows = !given.startsWith("/");
    const base = given.replace(windows ? /[\\/]+$/ : /\/+$/, "");

    if (base === "") {
        return folder === given || folder.startsWith("/") || (windows && folder.startsWith("\\"));
    }

    return (
        folder === given ||
        folder === base ||
        folder.startsWith(`${base}/`) ||
        (windows && folder.startsWith(`${base}\\`))
    );
}

/** What a session's record keeps of who shared it and who used it (`docs.ts` `SessionMeta`). */
type ShareRecord = {
    sharedWith?: string[];
    sharedBy?: Record<string, string>;
    usedBy?: Record<string, number>;
};

/**
 * After `meta.sharedWith` was written: who shared it is kept only for the people it is still shared with, and `by` is
 * noted as who shared it with `added`. Every write of the list is followed by this, so a share that ended and began
 * again never keeps the giver of the first.
 */
export function noteShares(meta: ShareRecord, added: readonly string[] = [], by?: string): void {
    const shared = meta.sharedWith ?? [];
    const next: Record<string, string> = {};

    for (const [person, giver] of Object.entries(meta.sharedBy ?? {})) {
        if (shared.includes(person)) {
            next[person] = giver;
        }
    }

    if (by !== undefined) {
        for (const person of added) {
            if (shared.includes(person)) {
                next[person] = by;
            }
        }
    }

    if (Object.keys(next).length === 0) {
        if (meta.sharedBy !== undefined) {
            delete meta.sharedBy;
        }
    } else {
        meta.sharedBy = next;
    }
}

/**
 * `person` was removed: a session no longer says when they used it, nor that they shared it with anyone. The shares
 * they made stay, for its starter or who is in charge to end.
 */
export function forgetPerson(meta: ShareRecord, person: string): void {
    if (meta.usedBy?.[person] !== undefined) {
        const { [person]: _was, ...rest } = meta.usedBy;

        meta.usedBy = rest;
    }

    if (Object.values(meta.sharedBy ?? {}).includes(person)) {
        const kept = Object.fromEntries(
            Object.entries(meta.sharedBy!).filter(([, giver]) => giver !== person),
        );

        if (Object.keys(kept).length === 0) {
            delete meta.sharedBy;
        } else {
            meta.sharedBy = kept;
        }
    }
}

export class AccessPolicy {
    readonly #facts: AccessFacts;

    constructor(facts: AccessFacts) {
        this.#facts = facts;
    }

    /** The current record of `person`, so a stale copy grants nothing it no longer has. */
    #current(person: Pick<Person, "id">): Person | undefined {
        return this.#facts.person(person.id);
    }

    /** The facts of session `id`'s top session, whichever session of its tree `id` names. */
    session(id: string): SessionFacts | undefined {
        return this.#facts.session(id);
    }

    /**
     * Who started a session, from its facts or its saved record: older sessions, with no starter, are the owner's. The
     * one rule: nothing else reads `createdBy` with a fallback of its own.
     */
    starter(facts: Pick<SessionFacts, "createdBy">): string {
        return facts.createdBy ?? this.#facts.ownerId;
    }

    /** Who linked computer `id`: the owner for this server, a runner's linker for it; undefined for no such computer. */
    linkerOf(id: string): string | undefined {
        return this.#facts.computer(id)?.linker;
    }

    // Computers.

    /**
     * Is `person` in charge of computer `id`: its owner, or a user chosen for it with Manage this computer. A
     * runner whose linker is a viewer is blocked (`blocked`), so nobody is in charge of it. The computer's sessions
     * and tasks still go to its owner (`inChargeOf`).
     */
    inCharge(person: Pick<Person, "id">, id: string): boolean {
        const current = this.#current(person);
        const computer = this.#facts.computer(id);

        if (current === undefined || computer === undefined || current.sessions !== undefined) {
            return false;
        }

        if (id !== THIS_SERVER && computer.linker === current.id) {
            return current.role !== "viewer";
        }

        if (id === THIS_SERVER && current.role === "owner") {
            return true;
        }

        return (
            current.role !== "viewer" &&
            computer.chosen.includes(current.id) &&
            computer.holders("manages").includes(current.id) &&
            !this.blocked(id)
        );
    }

    /**
     * Is computer `id` blocked: a runner whose linker was made a viewer. Nothing starts or runs there, and nobody
     * changes its people, folders, or settings, or allows anything on it; the owner still lists it, and unlinks it.
     * Its people keep seeing what they saw, its linker the sessions they started. A rule, not a record: it ends when
     * its linker prompts again.
     */
    blocked(id: string): boolean {
        const computer = id === THIS_SERVER ? undefined : this.#facts.computer(id);

        return computer !== undefined && this.#facts.person(computer.linker)?.role === "viewer";
    }

    /**
     * May `person` use computer `id`: see it and the sessions on it they may see. Who is in charge of it, and the people
     * they chose. A person invited to one session uses no computer: they see that session only. A runner's linker uses
     * it also as a viewer, when they are no longer in charge of it: they still see the sessions they started there.
     */
    mayUse(person: Pick<Person, "id">, id: string): boolean {
        const current = this.#current(person);
        const computer = this.#facts.computer(id);

        if (current === undefined || computer === undefined) {
            return false;
        }

        return (
            this.inCharge(current, id) ||
            (current.sessions === undefined &&
                (computer.chosen.includes(current.id) || computer.linker === current.id))
        );
    }

    /**
     * Is `person` told of computer `id`: its row in the list of computers, and so its name. This server, which everyone
     * signed in knows; a runner they may use; and a runner they may unlink, which the owner of Pi Pocket lists without
     * using it.
     */
    lists(person: Pick<Person, "id">, id: string): boolean {
        return id === THIS_SERVER || this.mayUse(person, id) || this.mayUnlink(person, id);
    }

    /**
     * What a refusal to `person` may call computer `id`: its name when they are told of it (`lists`), and "this
     * computer" otherwise, so a refusal tells nobody the name of a linked computer that their list does not show.
     */
    called(person: Pick<Person, "id">, id: string): string {
        return this.lists(person, id) ? this.#facts.name(id) : "this computer";
    }

    /**
     * Does `person` prompt on computer `id`: they may use it, and are no viewer. What they have there (their folders,
     * the sessions they see by a folder) follows this, also while the computer is blocked, so a block takes nothing
     * from anyone.
     */
    #promptsHere(person: Pick<Person, "id">, id: string): boolean {
        return this.mayUse(person, id) && this.#current(person)?.role !== "viewer";
    }

    /**
     * May `person` start sessions on computer `id`, and may a session they started run there: they prompt there, and
     * the computer is not blocked.
     */
    mayStart(person: Pick<Person, "id">, id: string): boolean {
        return this.#promptsHere(person, id) && !this.blocked(id);
    }

    /** May `person` still work in `folder` on computer `id`, as a new session of theirs there would (`requireFolder`). */
    mayWorkIn(person: Pick<Person, "id">, id: string, folder: string): boolean {
        return this.mayStart(person, id) && this.mayUseFolder(person, id, folder);
    }

    /**
     * May work for `people` run on computer `id` now, or why not: the one rule for a session on a runner
     * (`app.ts` `requireRunnerAccess`, for its starter) and a subagent placed on a computer (`agent-computers.ts`
     * `requirePlaced`, for its session's starter and the person it works for, in its folder). "removed": a runner no
     * longer linked here. "blocked" (`blocked`). "person": the first of `people` who may no longer start sessions
     * there (`mayStart`), or, with `folder`, work in it (`mayWorkIn`). Asked at each use, so a right taken back stops the
     * work at once.
     */
    runRefusal(
        id: string,
        people: readonly string[],
        folder?: string,
    ): { kind: "removed" } | { kind: "blocked" } | { kind: "person"; person: string } | undefined {
        if (id !== THIS_SERVER && this.#facts.computer(id) === undefined) {
            return { kind: "removed" };
        }

        if (this.blocked(id)) {
            return { kind: "blocked" };
        }

        const person = people.find((each) =>
            folder === undefined
                ? !this.mayStart({ id: each }, id)
                : !this.mayWorkIn({ id: each }, id, folder),
        );

        return person === undefined ? undefined : { kind: "person", person };
    }

    /**
     * Does `person` hold `right`: the one check for every right given one person at a time (`rights.ts`). The methods
     * that name a right (`mayLink`, `managesPeople`, `invites`, `keepsWarm`, `chats`, `overridesTurns`, `allowsOwn`,
     * `reshares`) ask here.
     *
     * A person's right, held everywhere: the owner has them all; a user has one they were given, or one that comes
     * with another they hold, while they can hold it at all; a viewer's right is a user's by role, and a full viewer's
     * once given (`rights.ts` `holds`).
     *
     * A computer's right, held on computer `computer`: who is in charge of it has them all; else someone chosen there
     * who prompts (not a viewer, not held to one session) and was given it.
     */
    has(person: Pick<Person, "id">, right: PersonRight): boolean;
    has(person: Pick<Person, "id">, right: ComputerRight, computer: string): boolean;
    has(person: Pick<Person, "id">, right: RightKey, computer?: string): boolean {
        if (declared(right).scope === "person") {
            const current = this.#current(person);

            return current !== undefined && holds(current, right as PersonRight);
        }

        if (computer === undefined) {
            return false;
        }

        const inCharge = this.inCharge(person, computer);

        if (right === "manages" || inCharge) {
            return inCharge;
        }

        const current = this.#current(person);
        const there = this.#facts.computer(computer);

        return (
            current !== undefined &&
            there !== undefined &&
            current.role !== "viewer" &&
            current.sessions === undefined &&
            there.chosen.includes(current.id) &&
            there.holders(right as ComputerRight).includes(current.id)
        );
    }

    /**
     * What `by` may do with `target`'s right `right`: the one rule for giving a person's right, asked for its switch
     * (`app.ts` `people`) and by the setter (`setRight`), so that the app holds no rule of its own. Undefined: it is
     * not theirs to change (`mayManagePerson`; a right only the owner gives), or `target` cannot hold it: no switch.
     * "with": `target` has it with another right, so it stays on. "lacking": `by` lacks it themselves, and gives only
     * what they have, else a second account of theirs would get more than they have: they take it back, and do not
     * turn it on. "open": theirs to turn on and off.
     */
    offer(
        by: Pick<Person, "id">,
        target: Pick<Person, "id">,
        right: PersonRight,
    ): "open" | "lacking" | "with" | undefined {
        const current = this.#current(by);
        const other = this.#current(target);

        if (
            current === undefined ||
            other === undefined ||
            !this.mayManagePerson(current, other) ||
            (declared(right).gives === "owner" && current.role !== "owner") ||
            !canHold(other, right)
        ) {
            return undefined;
        }

        if (comesWith(right).some((each) => holds(other, each))) {
            return "with";
        }

        return current.role === "owner" ||
            other.rights?.includes(right) === true ||
            holds(current, right)
            ? "open"
            : "lacking";
    }

    /**
     * May `person` take the wheel from someone who is driving a session on computer `id`, hand it over for them, or turn
     * take turns off under them: who is in charge of it, and the users they let. Whether they may change that session at
     * all is `maySteer`.
     */
    overridesTurns(person: Pick<Person, "id">, id: string): boolean {
        return this.has(person, "wheel", id);
    }

    /**
     * May `person` allow a call their own message led to on computer `id` while approvals need someone else: who is in
     * charge of it, and the users they let. A call nobody is known to have asked for is allowed by nobody.
     */
    allowsOwn(person: Pick<Person, "id">, id: string): boolean {
        return this.has(person, "allows", id);
    }

    /** May `person` change computer `id`'s settings, choose its people, and give them folders: who is in charge of it. */
    mayManage(person: Pick<Person, "id">, id: string): boolean {
        return this.inCharge(person, id);
    }

    /**
     * May `by` give or take back `right` on computer `id`: who is in charge, except that only the computer's
     * owner chooses who manages it.
     */
    mayGiveRight(by: Pick<Person, "id">, id: string, right: ComputerRight): boolean {
        return (
            this.mayManage(by, id) &&
            (declared(right).gives !== "owner" || this.#facts.computer(id)?.linker === by.id)
        );
    }

    /** Only the computer's owner can unchoose a person who holds Manage this computer. */
    mayUnchoose(by: Pick<Person, "id">, id: string, target: Pick<Person, "id">): boolean {
        return (
            this.mayManage(by, id) &&
            (this.#facts.computer(id)?.holders("manages").includes(target.id) !== true ||
                this.mayGiveRight(by, id, "manages"))
        );
    }

    /** May `person` unlink runner `id`: its linker while in charge, or the owner of Pi Pocket. */
    mayUnlink(person: Pick<Person, "id">, id: string): boolean {
        return (
            id !== THIS_SERVER &&
            (this.isOwner(person) ||
                (this.#facts.computer(id)?.linker === person.id && this.inCharge(person, id)))
        );
    }

    /** May `person` link computers of their own: the owner, and the guests the owner lets. */
    mayLink(person: Pick<Person, "id">): boolean {
        return this.has(person, "linksRunners");
    }

    /**
     * May `person` link runner `id` again, which gives it a new key: its linker alone, while in charge of it and while
     * they may link computers. Never someone who only manages it: the new key decides which machine its sessions run
     * on, so linking it again is as much as unlinking it and linking another in its place.
     */
    mayRelink(person: Pick<Person, "id">, id: string): boolean {
        return (
            id !== THIS_SERVER &&
            this.mayLink(person) &&
            this.#facts.computer(id)?.linker === person.id &&
            this.inCharge(person, id)
        );
    }

    /**
     * Does `person` manage people: the owner, and the users the owner lets (`managesUsers`). Never a viewer, and never
     * someone invited to one session. They see on a person's page what the owner sees.
     */
    managesPeople(person: Pick<Person, "id">): boolean {
        return this.has(person, "managesUsers");
    }

    /**
     * Does `person` manage this server: the owner, and the users the owner lets (`managesServer`). They change its
     * settings (extensions, providers, models, themes, spend limits, memory lessons) and restart it. Not the owner's
     * account, or anyone's PiP.
     */
    managesServer(person: Pick<Person, "id">): boolean {
        return this.has(person, "managesServer");
    }

    /** May `person` run and stop global extension commands: the owner, and the users the owner lets. */
    runsGlobalCommands(person: Pick<Person, "id">): boolean {
        return this.has(person, "runsGlobalCommands");
    }

    /**
     * Which notification switches to offer (`GET /api/push`): security for who manages people, folder requests
     * for who is in charge of a computer, and session renewals for other users not limited to sessions.
     */
    pushKinds(person: Pick<Person, "id">): {
        security: boolean;
        folders: "requests" | "renewals" | false;
    } {
        const current = this.#current(person);
        const security = this.managesPeople(person);
        const folders = this.#facts.computers().some((id) => this.inCharge(person, id))
            ? "requests"
            : current !== undefined && current.role !== "viewer" && current.sessions === undefined
              ? "renewals"
              : false;

        return { security, folders };
    }

    /**
     * May `by` change what `target` may do, or remove them. Nobody changes the owner. The owner changes everyone else.
     * A user who manages people changes nobody who manages people, which they do themselves: only the owner does, so
     * that nobody raises their own rights or takes another manager's away.
     */
    mayManagePerson(by: Pick<Person, "id">, target: Pick<Person, "id">): boolean {
        const current = this.#current(by);
        const other = this.#current(target);

        if (current === undefined || other === undefined || other.role === "owner") {
            return false;
        }

        return (
            current.role === "owner" || (this.managesPeople(current) && !this.managesPeople(other))
        );
    }

    /**
     * May `person` make a sign-in link for another device of their own (`auth.ts` `createDeviceLink`): the owner and
     * users, and a user paused since their authenticator was removed, who signs a device in and links one again
     * there. A viewer makes none: they ask whoever manages people (`maySignInAs`).
     */
    mayAddDevice(person: Pick<Person, "id">): boolean {
        const current = this.#current(person);

        return current !== undefined && (current.role !== "viewer" || current.paused !== undefined);
    }

    /**
     * May `by` make a sign-in link that signs a device in as `target`, someone else (`auth.ts` `createDeviceLink`): it
     * gives whoever opens it all that `target` has. The owner, for anyone. Who manages people, only for a viewer they
     * may change, who makes no such link themselves: never for a user, whose sessions and computers are their own, and
     * so not for a paused one, who is a user again once they link an authenticator.
     */
    maySignInAs(by: Pick<Person, "id">, target: Pick<Person, "id">): boolean {
        const current = this.#current(by);
        const other = this.#current(target);

        if (current === undefined || other === undefined) {
            return false;
        }

        return (
            current.role === "owner" ||
            (this.mayManagePerson(current, other) &&
                other.role === "viewer" &&
                other.paused === undefined)
        );
    }

    /**
     * May `a` and `b` chat with one another (`direct.ts`): two different people who both have the chat with one person
     * (`chats`). Read from the live records, so a person who loses it (made a viewer without it, or its switch turned
     * off) loses the chat at once; their threads stay, for when they have it again.
     */
    mayMessage(a: Pick<Person, "id">, b: Pick<Person, "id">): boolean {
        const current = this.#current(a);
        const other = this.#current(b);

        if (current === undefined || other === undefined || current.id === other.id) {
            return false;
        }

        return this.chats(current) && this.chats(other);
    }

    /**
     * May `person` use a workspace a provider module opens (a URI, not a folder on a computer): the owner alone, as its
     * provider, not this policy, decides what it reaches.
     */
    mayUseWorkspaces(person: Pick<Person, "id">): boolean {
        return this.isOwner(person);
    }

    // What a person is, by their role. Every caller outside this file asks one of these, named for what it is for, on
    // the current record: so a stale copy answers nothing, and a new role is decided here (`roles.ts`).

    /**
     * What a page is told of `person`'s role, wherever the server names a person (`roles.ts` `roleSaid`): the role, the
     * answers the page needs so that it compares no role itself, and the one word the page says of them (`rights.ts`
     * `roleWord`). Of the current record; of the one given, for someone no longer here.
     */
    said(person: Pick<Person, "id" | "role">): RoleSaid & { word: RoleWord } {
        const current = this.#current(person) ?? person;

        return { ...roleSaid(current), word: roleWord(current) };
    }

    /** Is `person` the owner. */
    isOwner(person: Pick<Person, "id">): boolean {
        return this.#current(person)?.role === "owner";
    }

    /**
     * Is `person` a user: they prompt, and are not the owner. A user needs an authenticator of their own, can be locked
     * out of a session, and becomes a viewer when theirs is removed (`isPaused`).
     */
    isUser(person: Pick<Person, "id">): boolean {
        return this.#current(person)?.role === "guest";
    }

    /**
     * Does `person` prompt: the owner, and a user. Never a viewer, who reads, chats, and reacts. Whether they may steer
     * one session is `maySteer`; this is asked where there is no session, or of what follows prompting at all (typing to
     * Pi, a queued message's draft, commands, giving a folder, sharing).
     */
    prompts(person: Pick<Person, "id">): boolean {
        const current = this.#current(person);

        return current !== undefined && current.role !== "viewer";
    }

    /**
     * Does `person` see everyone in People, with when they were here: who prompts. A viewer sees only the people they
     * meet in a session or may chat with, and nothing more than their names (`app.ts` `people`).
     */
    seesEveryone(person: Pick<Person, "id">): boolean {
        return this.prompts(person);
    }

    /** Does `person` ask for access (`app.ts` `requestAccess`): a viewer alone; anyone else has what a viewer asks for. */
    asksForAccess(person: Pick<Person, "id">): boolean {
        return this.#current(person)?.role === "viewer";
    }

    /** Is `person` paused: a user made a viewer when their authenticator was removed, until they link one again. */
    isPaused(person: Pick<Person, "id">): boolean {
        const current = this.#current(person);

        return current?.role === "viewer" && current.paused !== undefined;
    }

    /** Are `person`'s pinned sessions kept on the server, for all their devices: who prompts. A viewer's stay in the browser. */
    syncsPins(person: Pick<Person, "id">): boolean {
        return this.prompts(person);
    }

    /** May `person` set a photo of their own: who prompts. */
    setsPhoto(person: Pick<Person, "id">): boolean {
        return this.prompts(person);
    }

    /**
     * Does `person` reach this machine itself, outside any session: the owner alone. Its file manager, Pi's own folder
     * and this app's data, the servers that run on it, a file path in the browser tool, the desktop's wallpaper, and
     * the words of an extension's failure.
     */
    reachesMachine(person: Pick<Person, "id">): boolean {
        return this.isOwner(person);
    }

    /** May `person` have a PiP: the owner alone, for now. */
    mayHavePip(person: Pick<Person, "id">): boolean {
        return this.isOwner(person);
    }

    /**
     * May `person` use an extension's routes, browser module, or settings open to `access` on this server: the owner
     * always; for "owner", also who is in charge of a computer, for the built-in session cleanup module alone.
     * For "steer" and "view", anyone else must be able to use this server, and then "steer" lets guests in and
     * "view" viewers too.
     * A person invited to one session never may (`extension-web.ts` lets the trusted diagrams client through).
     */
    mayUseExtension(
        person: Pick<Person, "id">,
        access: WebAccess,
        builtInModule?: string,
    ): boolean {
        const current = this.#current(person);

        if (current === undefined) {
            return false;
        }

        if (current.role === "owner") {
            return true;
        }

        if (access === "owner") {
            return (
                builtInModule === "session-cleanup" &&
                this.#facts.computers().some((id) => this.inCharge(current, id))
            );
        }

        return (
            this.mayUse(current, THIS_SERVER) &&
            (access === "view" || (access === "steer" && current.role === "guest"))
        );
    }

    /**
     * May `person` turn keep warm on for a session, or pick its time: the owner always, and the guests the owner lets,
     * since a refresh may be charged. Turning it off needs none of this; whether they may change that session at all
     * is `maySteer`.
     */
    keepsWarm(person: Pick<Person, "id">): boolean {
        return this.has(person, "keepsWarm");
    }

    /**
     * Does `person` have the chat with one person (`direct.ts`): the owner, and a user who is not limited to sessions,
     * by their role; a viewer with a full account (not temporary, not limited to sessions) once who manages them turns
     * it on. Never a temporary account, and never someone limited to sessions.
     */
    chats(person: Pick<Person, "id">): boolean {
        return this.has(person, "chats");
    }

    /**
     * Does the owner let `person` invite people at all: the owner always, the guests the owner lets, and who manages
     * people (`managesPeople`), who has it with that. Never someone invited to one session.
     */
    invites(person: Pick<Person, "id">): boolean {
        return this.has(person, "invites");
    }

    /**
     * Does `person` pass on what they were given on computer `id`: share a session that is shared with them there
     * (`mayShare`), and give a folder that was given to them there (`mayGiveFolder`). Who is in charge of it always
     * does. Anyone else does once who is in charge turns it on for them there: the owner too, on a computer someone
     * else linked. What is their own (a session they started) they share without it.
     */
    reshares(person: Pick<Person, "id">, id: string): boolean {
        return this.has(person, "reshares", id);
    }

    /**
     * May `person` invite someone new: only who the owner lets (`invites`), and then to session `session` alone, who
     * may share it (`mayShare`); to their own sessions, or a folder's, who may start sessions on some computer: this
     * server or a runner, their own or one they were chosen for. Not on this server alone: an invite gives only what
     * its maker has (`access-changes.ts` `welcome`: the sessions they started, and a computer only where they are in charge of
     * it), wherever that is. Every invite starts as a viewer (`auth.ts`), so it gives no more. Another device of
     * one's own takes a device link (`auth.ts` `createDeviceLink`), which anyone makes for themselves.
     */
    mayInvite(person: Pick<Person, "id">, session?: string): boolean {
        const current = this.#current(person);

        if (!this.invites(person)) {
            return false;
        }

        if (session !== undefined) {
            return this.mayShare(person, session);
        }

        return (
            current !== undefined &&
            current.sessions === undefined &&
            current.role !== "viewer" &&
            (current.role === "owner" ||
                this.#facts.computers().some((id) => this.mayStart(current, id)))
        );
    }

    /**
     * May `person` start sessions on session `id`'s computer: they may move it to another folder there, switch its
     * branch, and publish it, as they could start one there.
     */
    mayStartThere(person: Pick<Person, "id">, id: string): boolean {
        const facts = this.#facts.session(id);

        return facts !== undefined && this.mayStart(person, facts.computer);
    }

    /**
     * The folders `person` may read on session `id`'s computer besides the session's own folder, in its Files panel,
     * viewer, mentions, attachments, and changes. Undefined: anywhere Pi can, for who is in charge of that computer.
     * Anyone else: the folders given to them there, or none.
     */
    readableFolders(person: Pick<Person, "id">, id: string): readonly string[] | undefined {
        const facts = this.#facts.session(id);

        if (facts === undefined) {
            return [];
        }

        return this.givenFolders(person, facts.computer);
    }

    // Folders.

    /**
     * May `person` browse folders on computer `id`, to choose one for a new session: whoever may start sessions there.
     * A session's own folder, in its Files panel, follows the session instead (`maySee`, `maySteer`).
     */
    mayBrowse(person: Pick<Person, "id">, id: string): boolean {
        return this.mayStart(person, id);
    }

    /**
     * The folders `person` may work in on computer `id`: those its one in charge gave them there; undefined for who is
     * in charge, who may use every folder. Empty for who does not prompt there: not chosen, or a viewer.
     */
    givenFolders(person: Pick<Person, "id">, id: string): readonly string[] | undefined {
        const current = this.#current(person);

        if (current !== undefined && this.inCharge(current, id)) {
            return undefined;
        }

        return current !== undefined && this.#promptsHere(current, id)
            ? (this.#facts.computer(id)?.given(current.id) ?? [])
            : [];
    }

    /**
     * Is `folder` on computer `id` (a real path there) one of `person`'s by the record: in a folder given to them there,
     * while they use the computer; any folder for who is in charge. A viewer's too, who starts nothing there: a session
     * they started in it, as a user, stays theirs when a folder is taken back (`access-changes.ts` `handOver`).
     */
    holdsFolder(person: Pick<Person, "id">, id: string, folder: string): boolean {
        const current = this.#current(person);

        if (current === undefined || !this.mayUse(current, id)) {
            return false;
        }

        return (
            this.inCharge(current, id) ||
            (this.#facts.computer(id)?.given(current.id) ?? []).some((each) =>
                inFolder(folder, each),
            )
        );
    }

    /** Someone who has the folder may use its chat, even if they can only view sessions there. */
    mayChatIn(person: Pick<Person, "id">, computer: string, folder: string): boolean {
        const current = this.#current(person);

        return (
            current !== undefined &&
            current.sessions === undefined &&
            this.holdsFolder(current, computer, folder)
        );
    }

    /** May `person` work in `folder` on computer `id` (a real path there): who is in charge anywhere, others where given. */
    mayUseFolder(person: Pick<Person, "id">, id: string, folder: string): boolean {
        const given = this.givenFolders(person, id);

        return given === undefined
            ? this.mayStart(person, id)
            : given.some((each) => inFolder(folder, each));
    }

    /**
     * The given folder roots whose sessions `person` may see on computer `id`. Time bounds belong to those roots, not
     * to the folders inside them. Who is in charge sees every session by that, not by a folder.
     */
    seenRoots(person: Pick<Person, "id">, id: string): string[] {
        const current = this.#current(person);
        const computer = this.#facts.computer(id);

        if (
            current === undefined ||
            computer === undefined ||
            this.inCharge(current, id) ||
            !this.mayUse(current, id)
        ) {
            return [];
        }

        const given = computer.given(current.id);

        return computer.sees(current.id).filter((each) => given.includes(each));
    }

    /**
     * Does `person` see the session made at `createdAt` in `folder` on computer `id` (a real path there), whoever
     * started it: the one in charge saved, for a folder given to them that holds it, that they see its sessions. With
     * a time up to which for that folder ("Current sessions", `Computer.seesUntil`), only a session made at or before
     * it; with a time from which ("New sessions", `Computer.seesFrom`), only a session made at or after it; with neither
     * ("All sessions"), every one, also the ones made later. Only while they use the computer and the folder is given
     * to them, so taking them off the computer or taking the folder back ends it at once.
     *
     * A viewer too: such a folder shows them its sessions, to read. Their role takes nothing here: they still start
     * nothing (`mayStart`, `mayUseFolder`) and prompt nothing (`maySteer`). Anyone else prompts such a session too, as
     * one shared with them.
     */
    seesFolder(person: Pick<Person, "id">, id: string, folder: string, createdAt: number): boolean {
        const roots = this.seenRoots(person, id);
        const computer = this.#facts.computer(id);

        if (roots.length === 0 || computer === undefined) {
            return false;
        }

        const until = computer.seesUntil(person.id);
        const from = computer.seesFrom(person.id);

        return roots.some(
            (each) =>
                inFolder(folder, each) &&
                (until[each] === undefined || createdAt <= until[each]) &&
                (from[each] === undefined || createdAt >= from[each]),
        );
    }

    /**
     * Does `person` see every session in `folder` on computer `id`, the ones made before now and the ones made later: a
     * folder given to them that holds it, whose sessions they see with no time of either kind ("All sessions"). Only
     * while they use the computer; who is in charge sees every session by that, not by a folder, and the answer is
     * false for them. The question a giver must answer yes to before they let someone else see the sessions in it.
     */
    seesEvery(person: Pick<Person, "id">, id: string, folder: string): boolean {
        const roots = this.seenRoots(person, id);
        const computer = this.#facts.computer(id);

        if (roots.length === 0 || computer === undefined) {
            return false;
        }

        const until = computer.seesUntil(person.id);
        const from = computer.seesFrom(person.id);

        return roots.some(
            (each) =>
                inFolder(folder, each) && until[each] === undefined && from[each] === undefined,
        );
    }

    /**
     * May `person` give `folder` on computer `id` to someone who uses it: who is in charge, any folder; and who passes
     * on what they were given (`reshares`), a folder exactly as it was given to them, while the computer works. Nobody
     * gives what they do not have.
     */
    mayGiveFolder(person: Pick<Person, "id">, id: string, folder: string): boolean {
        const current = this.#current(person);

        if (current === undefined) {
            return false;
        }

        return (
            this.inCharge(current, id) ||
            (this.reshares(current, id) &&
                !this.blocked(id) &&
                (this.givenFolders(current, id) ?? []).includes(folder))
        );
    }

    /**
     * May `person` take `folder` on computer `id` back from `target`: who is in charge, and whoever gave it to them,
     * while they still use the computer. It takes no right: what someone gave stays theirs to take back. Nobody, on a
     * blocked computer (`blocked`): its folders do not change.
     */
    mayTakeFolder(person: Pick<Person, "id">, id: string, target: string, folder: string): boolean {
        const current = this.#current(person);

        if (current === undefined || this.blocked(id)) {
            return false;
        }

        return (
            this.inCharge(current, id) ||
            (this.#facts.computer(id)?.givenBy(target)[folder] === current.id &&
                this.mayUse(current, id))
        );
    }

    /**
     * May `person` set whether `target` sees every session in `folder` on computer `id`: who is in charge; and whoever
     * gave them the folder, to turn it off, or to turn it on while they pass on what they were given and see every
     * session in it themselves. Nobody, on a blocked computer (`blocked`): its folders do not change.
     */
    maySetSees(
        person: Pick<Person, "id">,
        id: string,
        target: string,
        folder: string,
        on: boolean,
    ): boolean {
        const current = this.#current(person);

        if (current === undefined || this.blocked(id)) {
            return false;
        }

        if (this.inCharge(current, id)) {
            return true;
        }

        if (
            this.#facts.computer(id)?.givenBy(target)[folder] !== current.id ||
            !this.mayUse(current, id)
        ) {
            return false;
        }

        // On: only while they see every session in it themselves, the ones made before now and the ones made later.
        return !on || (this.reshares(current, id) && this.seesEvery(current, id, folder));
    }

    /**
     * May `person` set what `target` has of `folder` on computer `id` to `level` (`config.ts` `FolderLevel`, the Access
     * menu of a folder's row): "none", "start" (a user starts sessions in it), "past" (and sees the sessions made in it
     * up to now), "new" (and sees the sessions made in it from now on), "all" (and every session in it, the ones there
     * now and later ones). The one check over `mayGiveFolder`, `mayTakeFolder`, and `maySetSees`, for one change from
     * what they have now (`from`).
     *
     * `target` uses the computer, is not in charge of it, and is not held to one session. A viewer has no "start": a
     * folder shows them its sessions, to read, and they start nothing. Who is in charge sets any level. Anyone else:
     * "none" only on a folder they gave; a folder new to `target` only one they may give (`mayGiveFolder`); and seeing
     * its sessions turned on only while they see every one in it themselves (`seesEvery`), off only on a folder they
     * gave.
     */
    maySetLevel(
        person: Pick<Person, "id">,
        id: string,
        target: Pick<Person, "id">,
        folder: string,
        from: FolderLevel,
        level: FolderLevel,
    ): boolean {
        const current = this.#current(person);
        const other = this.#current(target);

        if (
            current === undefined ||
            other === undefined ||
            other.sessions !== undefined ||
            this.inCharge(other, id) ||
            !this.mayUse(other, id) ||
            (other.role === "viewer" && level === "start")
        ) {
            return false;
        }

        if (this.inCharge(current, id)) {
            return true;
        }

        if (level === "none") {
            return from === "none" || this.mayTakeFolder(current, id, other.id, folder);
        }

        if (from === "none" && !this.mayGiveFolder(current, id, folder)) {
            return false;
        }

        const saw = from === "past" || from === "new" || from === "all";
        const sees = level === "past" || level === "new" || level === "all";
        const mine = (): boolean =>
            this.reshares(current, id) && this.seesEvery(current, id, folder);

        if (from === "none") {
            return !sees || mine();
        }

        if (sees === saw && from === level) {
            return true;
        }

        return this.maySetSees(current, id, other.id, folder, sees) && (!sees || mine());
    }

    /**
     * May `person` start a new session in `folder` on computer `id` (a real path there). Refused unless they may start
     * sessions there and were given the folder. Who is in charge is not asked. With Stop asking on, the computer's
     * linker allows the start. Otherwise, it takes the starter's code or the Allow of who is in charge. The approval
     * belongs to the new session.
     */
    folder(person: Pick<Person, "id">, id: string, folder: string): FolderDecision {
        const current = this.#current(person);

        if (current === undefined || !this.mayStart(current, id)) {
            return {
                kind: "refuse",
                reason: this.#startRefusal(person, id),
            };
        }

        if (!this.mayUseFolder(current, id, folder)) {
            return { kind: "refuse", reason: this.#folderRefusal(person, id) };
        }

        if (this.inCharge(current, id)) {
            return { kind: "allow", by: current.id, via: "inCharge" };
        }

        const computer = this.#facts.computer(id);

        return computer?.stopAsking === true
            ? { kind: "allow", by: computer.linker, via: "stopAsking" }
            : { kind: "ask" };
    }

    /**
     * May `person` send to session `id`'s agent now: they steer it (`maySteer`), and the session's approval is live, or
     * they are in charge of its computer (never asked there). "locked": its approval ended; its starter's code or the
     * Allow of the one in charge renews it. Stopping work needs no approval (`maySteer` alone). The lock is the
     * session's, for everyone on it: a person invited to this one session is locked out with the rest.
     */
    steer(person: Pick<Person, "id">, id: string): "allow" | "locked" {
        const current = this.#current(person);
        const facts = this.#facts.session(id);

        if (current === undefined || facts === undefined || !this.maySteer(current, id)) {
            return "locked";
        }

        if (facts.pip !== undefined || this.inCharge(current, facts.computer)) {
            return "allow";
        }

        return this.#facts.approved(facts.id) ? "allow" : "locked";
    }

    /** May `person` renew session `id`'s approval without a code: who is in charge of its computer. */
    mayRenewFree(person: Pick<Person, "id">, id: string): boolean {
        const facts = this.#facts.session(id);

        return facts !== undefined && this.inCharge(person, facts.computer);
    }

    /** May `person` renew session `id`'s approval with their own code: its starter, while they steer it. */
    mayRenewWithCode(person: Pick<Person, "id">, id: string): boolean {
        const facts = this.#facts.session(id);

        return (
            facts !== undefined && this.starter(facts) === person.id && this.maySteer(person, id)
        );
    }

    /**
     * Who is in charge of session `id`'s computer: its runner's linker, or the owner. Of a blocked runner (`blocked`),
     * still its linker, though they decide nothing there until they prompt again.
     */
    inChargeOf(id: string): string {
        const facts = this.#facts.session(id);
        const computer = facts === undefined ? undefined : this.#facts.computer(facts.computer);

        return facts === undefined || facts.computer === THIS_SERVER || computer === undefined
            ? this.#facts.ownerId
            : computer.linker;
    }

    /**
     * Everyone in charge of computer `computer` now (`inCharge`): its linker (the owner on This server) and each person
     * given Manage this computer there, once each. The ones who hear of what waits for who is in charge: a folder or
     * trust request, a command to allow, a hard limit, a session's tasks ending. None while it is blocked.
     */
    inChargePeople(computer: string): string[] {
        const facts = this.#facts.computer(computer);

        if (facts === undefined) {
            return [];
        }

        const first = computer === THIS_SERVER ? this.#facts.ownerId : facts.linker;

        return [...new Set([first, ...facts.holders("manages")])].filter((person) =>
            this.inCharge({ id: person }, computer),
        );
    }

    /**
     * Everyone in charge of session `session`'s computer now (`inChargePeople`). None for a session that is gone, or
     * whose computer was unlinked: nobody is in charge there.
     */
    inChargePeopleOf(session: string): string[] {
        const facts = this.#facts.session(session);

        return facts === undefined ? [] : this.inChargePeople(facts.computer);
    }

    // Sessions.

    /**
     * May `person` see session `id` (any session of its tree). A PiP is its person's alone. Who is in charge of its
     * computer sees every session there. A person invited to one session sees that session. Anyone else sees the ones
     * they started, while they may use that computer, the ones shared with them, and every one in a folder they were
     * given to see all of (`seesFolder`).
     */
    maySee(person: Pick<Person, "id">, id: string): boolean {
        const facts = this.#facts.session(id);

        return facts !== undefined && this.seesWith(person, facts);
    }

    /**
     * `maySee` for a top session as `facts` say it is: the one rule, also for a save that changes a session and asks
     * what follows before the change is stored (`access-changes.ts` `handOver`).
     */
    seesWith(person: Pick<Person, "id">, facts: SessionFacts): boolean {
        const current = this.#current(person);

        if (current === undefined) {
            return false;
        }

        if (facts.pip !== undefined) {
            return facts.pip === current.id;
        }

        if (current.sessions !== undefined) {
            return current.sessions.includes(facts.id);
        }

        if (this.inCharge(current, facts.computer)) {
            return true;
        }

        // A removed computer's sessions run nowhere: their starter and the people they were shared with still see them,
        // to read and archive them. Nobody else: unlinking a computer shows no one its private sessions.
        if (this.#facts.computer(facts.computer) === undefined) {
            return this.starter(facts) === current.id || this.#sharedWith(current, facts);
        }

        return (
            this.#sharedWith(current, facts) ||
            (this.starter(facts) === current.id && this.mayUse(current, facts.computer)) ||
            this.#seesByFolder(current, facts)
        );
    }

    /**
     * Is session `id` (any session of its tree) shared with `person`, one at a time (`#sharedWith`): not while they are
     * leaving its computer. What a Sharing row, a share, and a revoke ask, so none of them decides it from the saved
     * list alone.
     */
    hasShare(person: Pick<Person, "id">, id: string): boolean {
        const facts = this.#facts.session(id);

        return facts !== undefined && this.#sharedWith(person, facts);
    }

    /**
     * Is session `facts` shared with `person`, one at a time. Not while they are leaving its computer
     * (`Computer.leaving`): no longer chosen there, with their shares there not taken back yet.
     */
    #sharedWith(person: Pick<Person, "id">, facts: SessionFacts): boolean {
        return (
            facts.sharedWith?.includes(person.id) === true &&
            this.#facts.computer(facts.computer)?.leaving.includes(person.id) !== true
        );
    }

    /**
     * The people a session on `computer` saved as shared with `saved` is shared with by this rule (`#sharedWith`): not
     * who is leaving that computer. What a page is told, so that no page decides a share from the saved list alone.
     */
    sharedNow(computer: string, saved: readonly string[]): string[] {
        const leaving = this.#facts.computer(computer)?.leaving ?? [];

        return saved.filter((each) => !leaving.includes(each));
    }

    /**
     * Does `person` see session `facts` by its folder alone (`seesFolder`). The session's folder is read only for
     * someone who has such a folder on its computer: finding it costs a look at every session there (a worktree).
     */
    #seesByFolder(person: Pick<Person, "id">, facts: SessionFacts): boolean {
        if ((this.#facts.computer(facts.computer)?.sees(person.id) ?? []).length === 0) {
            return false;
        }

        const folder = facts.folder;

        return (
            folder !== undefined && this.seesFolder(person, facts.computer, folder, facts.createdAt)
        );
    }

    /**
     * Has `person` session `id` by its folder and nothing else: not as its starter, not shared with them, not invited to
     * it. Such a one is taken back with the folder's switch, not alone.
     */
    seesOnlyByFolder(person: Pick<Person, "id">, id: string): boolean {
        const current = this.#current(person);
        const facts = this.#facts.session(id);

        return (
            current !== undefined &&
            facts !== undefined &&
            facts.pip === undefined &&
            current.sessions === undefined &&
            this.starter(facts) !== current.id &&
            !this.#sharedWith(current, facts) &&
            !this.inCharge(current, facts.computer) &&
            this.#seesByFolder(current, facts)
        );
    }

    /**
     * May `person` see and manage a task (a webhook, a watch) that `by` made for session `target`: its maker, and who is
     * in charge of the session's computer while they may see it. Never a task on someone's PiP, or on a computer they
     * are not in charge of: its address and secret stay with the people it is for.
     */
    mayManageTask(person: Pick<Person, "id">, by: string, target: string): boolean {
        const current = this.#current(person);

        if (current === undefined) {
            return false;
        }

        if (by === current.id) {
            return true;
        }

        const facts = this.#facts.session(target);

        return (
            facts !== undefined &&
            this.maySee(current, target) &&
            this.inCharge(current, facts.computer)
        );
    }

    /** May `person` steer session `id`: send to its agent, run its tools. They may see it, and are no viewer. */
    maySteer(person: Pick<Person, "id">, id: string): boolean {
        return this.maySee(person, id) && this.#current(person)?.role !== "viewer";
    }

    /**
     * May `person` share session `id` with someone, or invite someone to it alone (an invite shares it too): who is in
     * charge of its computer; its starter while they may steer it; and anyone else who steers it (it is shared with
     * them, or theirs by its folder) while they pass on what they were given there (`reshares`). Nobody shares what
     * they do not have. Ending a share is `mayUnshare`.
     */
    mayShare(person: Pick<Person, "id">, id: string): boolean {
        const current = this.#current(person);
        const facts = this.#facts.session(id);

        if (current === undefined || facts === undefined || facts.pip !== undefined) {
            return false;
        }

        return (
            this.inCharge(current, facts.computer) ||
            (this.maySteer(current, id) &&
                (this.starter(facts) === current.id || this.reshares(current, facts.computer)))
        );
    }

    /**
     * May `person` end `target`'s share of session `id`: who is in charge of its computer; its starter while they may
     * steer it; and whoever shared it with `target`, while they still steer it themselves. It takes no right: what
     * someone gave stays theirs to take back. A share whose giver is not known is its starter's to end.
     */
    mayUnshare(person: Pick<Person, "id">, id: string, target: string): boolean {
        const current = this.#current(person);
        const facts = this.#facts.session(id);

        if (current === undefined || facts === undefined || facts.pip !== undefined) {
            return false;
        }

        return (
            this.inCharge(current, facts.computer) ||
            (this.maySteer(current, id) &&
                (this.starter(facts) === current.id || facts.sharedBy?.[target] === current.id))
        );
    }

    // The same checks, as errors for the HTTP and command handlers.

    requireSee(person: Pick<Person, "id">, id: string): void {
        if (!this.maySee(person, id)) {
            throw new HttpError(404, "This session is not shared with you.");
        }
    }

    requireSteer(person: Pick<Person, "id">, id: string): void {
        this.requireSee(person, id);

        if (!this.maySteer(person, id)) {
            throw new HttpError(403, "Viewers cannot prompt. Ask to be made a user.");
        }
    }

    /** Refuse who may not start sessions on computer `id` (`mayStart`), which also covers browsing its folders. */
    requireStart(person: Pick<Person, "id">, id: string): void {
        if (this.mayStart(person, id)) {
            return;
        }

        throw new HttpError(403, this.#startRefusal(person, id));
    }

    #startRefusal(person: Pick<Person, "id">, id: string): string {
        const current = this.#current(person);

        return current?.sessions !== undefined
            ? "You were invited to one session and cannot start new ones."
            : current?.role === "viewer" && this.mayUse(current, id)
              ? "Viewers cannot start sessions. Ask to be made a user."
              : current !== undefined && this.blocked(id) && this.mayUse(current, id)
                ? blockedText(this.#facts.name(id))
                : `You are not chosen for ${this.called(person, id)} yet. Ask whoever is in charge of it.`;
    }

    #folderRefusal(person: Pick<Person, "id">, id: string): string {
        return `You were not given this folder. Ask whoever is in charge of ${this.called(person, id)} to add it.`;
    }

    /** Refuse `folder` on computer `id` to who may not work in it (`mayUseFolder`). */
    requireFolder(person: Pick<Person, "id">, id: string, folder: string): void {
        this.requireStart(person, id);

        if (!this.mayUseFolder(person, id, folder)) {
            throw new HttpError(403, this.#folderRefusal(person, id));
        }
    }

    /** Refuse who may not browse computer `id`'s folders (`mayBrowse`): the same people who may start sessions there. */
    requireBrowse(person: Pick<Person, "id">, id: string): void {
        this.requireStart(person, id);
    }

    requireManage(person: Pick<Person, "id">, id: string): void {
        if (!this.mayManage(person, id)) {
            throw new HttpError(
                403,
                id === THIS_SERVER
                    ? `Only the owner, or someone who manages ${this.called(person, id)}, can do this.`
                    : `Only whoever is in charge of ${this.called(person, id)} can change its settings.`,
            );
        }
    }

    /**
     * `by` may change what `target` may do, or remove them (`access.ts` `mayManagePerson`): the owner, or a user the
     * owner lets manage people, who changes neither themselves nor another who manages people. What is said of the
     * owner as a target is each caller's own.
     */
    requireManagePerson(by: Pick<Person, "id">, target: Pick<Person, "id"> | undefined): void {
        if (!this.managesPeople(by)) {
            throw new HttpError(403, "Only someone who manages users can do that.");
        }

        if (this.isOwner(by) || target === undefined || this.mayManagePerson(by, target)) {
            return;
        }

        throw new HttpError(
            403,
            target.id === by.id
                ? "You cannot change your own access."
                : this.isOwner(target)
                  ? "Only the owner can do that"
                  : "Only the owner changes someone who manages users.",
        );
    }

    /** Refuse who does not manage this server (`managesServer`): its settings are the owner's, and theirs. */
    requireManagesServer(person: Pick<Person, "id">): void {
        if (!this.managesServer(person)) {
            throw new HttpError(403, "Only someone who manages Pi Pocket can do that.");
        }
    }

    /**
     * Refuse a chat between `a` and `b` (`mayMessage`): not for `a` at all, no such person, yourself, or not for the two
     * of them. `a` is judged first: one who has no such chat is not told whether an id is someone's.
     */
    requireMessage(a: Pick<Person, "id">, b: Pick<Person, "id">): void {
        if (!this.chats(a)) {
            throw new HttpError(403, NO_CHAT);
        }

        if (this.#current(b) === undefined) {
            throw new HttpError(404, "No such person");
        }

        if (a.id === b.id) {
            throw new HttpError(400, "That is you.");
        }

        if (!this.mayMessage(a, b)) {
            throw new HttpError(403, NO_CHAT);
        }
    }

    requireRelink(person: Pick<Person, "id">, id: string): void {
        if (!this.mayRelink(person, id)) {
            throw new HttpError(
                403,
                `Only who linked ${this.called(person, id)} can link it again.`,
            );
        }
    }

    requireUnlink(person: Pick<Person, "id">, id: string): void {
        if (!this.mayUnlink(person, id)) {
            throw new HttpError(
                403,
                `Only who linked ${this.called(person, id)} or the owner of Pi Pocket can remove it.`,
            );
        }
    }
}
