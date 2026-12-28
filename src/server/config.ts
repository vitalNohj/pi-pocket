import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { defaultShape, freeShape, isShapeId } from "../../web/computer-shapes.js";
import { THIS_SERVER } from "./access.ts";
import type { AuthenticatorStore, StoredAuthenticator } from "./approval-methods.ts";
import type { AccountMinutes } from "./auth.ts";
import type { StoredLinkLimits } from "./link-limits.ts";
import {
    COMPUTER_RIGHTS,
    PERSON_RIGHTS,
    canHold,
    declared,
    roleWord,
    type ComputerRight,
    type PersonRight,
} from "./rights.ts";
import { codeHash, newIdentity, type Identity } from "./runner-link/secure-link.ts";
import { ownerOf, roleSaid, type GivenRole, type Role } from "./roles.ts";

/** The repository root: `web/` and `src/` live here, and `node_modules/` too, except in an npx or local install. */
export const APP_ROOT = fileURLToPath(new URL("../..", import.meta.url));

/**
 * The node_modules folder with the package `name`, as Node looks for it from `from`: Pi Pocket's own, or one above
 * it, where npm puts Pi Pocket's packages in an npx or local install. Pi Pocket's own when none has it.
 */
export function modulesWith(name: string, from = APP_ROOT): string {
    for (let folder = from; ;) {
        const modules = basename(folder) === "node_modules" ? folder : join(folder, "node_modules");

        if (existsSync(join(modules, name, "package.json"))) {
            return modules;
        }

        const parent = dirname(folder);

        if (parent === folder) {
            return join(from, "node_modules");
        }

        folder = parent;
    }
}

/** Where Pi Pocket keeps its database, users, uploads, and logs. */
export function dataDir(): string {
    return process.env.PI_POCKET_DIR ?? join(homedir(), ".pi-pocket");
}

export type { Role } from "./roles.ts";

export interface User {
    id: string;
    name: string;
    role: Role;
    /** sha256 of the user's login token; the token itself is only kept for the owner. */
    tokenHash: string;
    /** Changes when sign-out cannot persist revocation in the push store. */
    pushGeneration?: string;
    createdAt: number;
    lastSeen?: number;
    /** Conversation ids of the only sessions this person may open; absent means every session. */
    sessions?: string[];
    /**
     * The Cloudflare quick tunnel host (`abc-def.trycloudflare.com`) this person's device signed in through. Its sign-in
     * cookie works only there, and each tunnel gets a new address, so they are removed once that tunnel is gone.
     */
    tunnel?: string;
    /** The most Pi may spend for this person, in dollars; never for the owner. */
    budget?: number;
    /** When their profile picture was set (`avatars.ts`); absent means they have none. */
    avatar?: number;
    /**
     * The authenticator app this person linked, to approve with its codes (`approval-methods.ts`). Its secret never
     * leaves the server: nothing that sends a person's record to a browser may include it.
     */
    authenticator?: StoredAuthenticator;
    /**
     * They were a user until their authenticator was removed (`access-changes.ts` `removeAuthenticator`). They view until they
     * link one again, and then are a user again, with what is kept here. A change of their role by who manages them
     * ends it.
     */
    paused?: { rights?: PersonRight[] };
    /**
     * How many days a session's approval lasts once this person last used it (`folder-approvals.ts`); 0: never ends.
     * Absent: 7 days.
     */
    approvalDays?: number;
    /**
     * The rights this person was given beyond their role, each declared in `rights.ts`: to link computers of their
     * own, invite people, manage people, keep sessions warm, and a viewer's to chat with one person. The owner has them
     * all and keeps none here. Whether one counts now is the policy's to say (`access.ts` `has`): a right stays kept
     * while its person cannot hold it, and counts again when they can, unless it lapses (`rights.ts` `lapses`:
     * `updateUser` drops it). A pause saves such a one for when they link an authenticator again (`paused`).
     */
    rights?: PersonRight[];
    /**
     * A temporary account, as its invite said: it links no authenticator, so it stays a viewer. Only the owner ends
     * that, and it never comes back (`access-changes.ts` `setAccess`).
     */
    temporary?: true;
    /** When this temporary account ends and is removed (`access-changes.ts` `expireAccounts`). Absent: it does not end. */
    expiresAt?: number;
    /** Their other devices, each signed in with a link from one of their own (`auth.ts` `createDeviceLink`). */
    devices?: StoredDevice[];
    /**
     * The owner said "Not now" to the first-start prompt (`app.ts` `hello`'s `setup`), which asks them to link an
     * authenticator: it does not come again.
     */
    setupDismissed?: true;
    /**
     * This viewer asked for access (`app.ts` `requestAccess`): when, and what they wrote. Who manages people reads it in
     * People and clears it. One at a time, and it ends when they are no longer a viewer (`updateUser`).
     */
    accessRequest?: { at: number; note?: string };
    /**
     * Tiled windows start off for them, until they turn them on in a browser (`theme.js`). Set when a person is made;
     * absent in people made before 0.37.0 had this, so an update moves nothing for them.
     */
    tilingOff?: boolean;
}

/** What `updateUser` changes of a person: everything kept of them but their role and its pause. */
export type UserPatch = Partial<
    Pick<
        User,
        | "name"
        | "lastSeen"
        | "sessions"
        | "tunnel"
        | "budget"
        | "avatar"
        | "approvalDays"
        | "rights"
        | "setupDismissed"
        | "accessRequest"
        | "expiresAt"
    >
> & {
    /** Only ever turned off: a temporary account becomes a full one, never the other way. */
    temporary?: false;
};

/** Who is signed in, as `hello` says it to a tab, and as the app page carries it (`serveApp`). */
export function helloUser(user: User) {
    return {
        id: user.id,
        name: user.name,
        // The role, what the page asks of it (`roles.ts` `roleSaid`), and the word it says of them (`rights.ts` `roleWord`).
        ...roleSaid(user),
        word: roleWord(user),
        ...(user.sessions === undefined ? {} : { sessions: user.sessions.map(Number) }),
        ...(user.tilingOff ? { tilingOff: true } : {}),
    };
}

/**
 * Another device of one person. It has a token of its own, kept by its hash, so signing it out, or the end of the
 * tunnel it came through, ends that device alone.
 */
export interface StoredDevice {
    tokenHash: string;
    createdAt: number;
    /** The Cloudflare quick tunnel host it signed in through: its cookie works only there (as `User.tunnel`). */
    tunnel?: string;
}

/** The approval times on offer, in days; 0 is "never ends". */
export const APPROVAL_DAYS = [1, 7, 14, 30, 0] as const;

/** A person's approval time until the owner sets one: 7 days, the owner's too. */
export function approvalDays(user: Pick<User, "approvalDays">): number {
    return user.approvalDays ?? 7;
}

/**
 * A session's approval, kept on the server (`folder-approvals.ts`): someone proved it was them before work there (their
 * own code, or the Allow of who is in charge of its computer). It lasts while the session is used: each use resets its
 * clock to the approval time of who used it, and it ends once unused that long.
 */
export interface StoredApproval {
    /** The session's top id. */
    session: string;
    /** `THIS_SERVER` or a runner's id. */
    computer: string;
    /** The session's folder there, for the lists. */
    folder: string;
    /** How it was approved last: a code, or who is in charge from the app. */
    method: "totp" | "owner";
    /** Who approved it last, by id. */
    by: string;
    approvedAt: number;
    /** When it was last used; its clock starts here. */
    usedAt: number;
    /** Who used it last: their approval time sets how long it lasts from `usedAt`. */
    lastUser: string;
    /** When it was revoked: it ended then, whatever its clock says, until it is renewed. */
    revokedAt?: number;
}

/** An invite not yet used, kept by its code's sha256 (the code itself is only shown to whoever made it). */
export type StoredInvite = {
    codeHash: string;
    expiresAt: number;
    /** Who made it: it works only while they are still here and, for someone new, may still invite. */
    createdBy: string;
} & InviteFor;

/** What an invite is for: someone new, or another device of the person who made it. */
export type InviteFor =
    | {
          role: Exclude<Role, "owner">;
          /** The one session it is for; absent means the sessions shared with them. */
          session?: string;
          /** The one folder it is for: its maker's sessions in it on that computer, not all of theirs. */
          folder?: { computer: string; path: string };
          /**
           * The sessions it is for, top session ids that its maker chose: of them, the ones its maker may still share
           * when it is used. Never with `session` or `folder`.
           */
          chosen?: string[];
          /** The account it makes is temporary (`User.temporary`). */
          temporary?: true;
          /** How long the temporary account lasts once they join. Absent: it does not end. */
          accountMinutes?: AccountMinutes;
          device?: never;
          person?: never;
      }
    | {
          device: true;
          /** Who the device signs in as, when not whoever made the link: the owner makes one for someone else. */
          person?: string;
          role?: never;
          session?: never;
          folder?: never;
          chosen?: never;
          temporary?: never;
          accountMinutes?: never;
      };

/**
 * What a computer keeps about who may use it. This server's record and a runner's hold the same (`ConfigStore`
 * `computer`), and `access.ts` judges both alike. Who is in charge of the computer needs none of it: the owner for
 * this server, and for a runner who linked it.
 */
export interface ComputerAccess {
    /** Start new sessions in folders given to their starter without asking for approval. Off when absent. */
    stopAsking?: true;
    /** The people who is in charge chose: they may use this computer. Viewers among them only see. */
    users?: string[];
    /**
     * People no longer chosen here whose shares and sessions here are not taken back yet (`access-changes.ts` `#finishLeaving`).
     * Set in the same save that drops them from `users`, so no share here counts for them from then on (`access.ts`
     * `Computer.leaving`), also after a restart that cut the rest short.
     */
    leaving?: string[];
    /**
     * People from whom a folder here, or all sessions in one, was taken back, whose sessions and tasks there are not
     * handed over yet (`access-changes.ts` `#finishHandOvers`). Set in the same save that takes it back, so a restart that cut
     * the hand-over short still finishes it.
     */
    handOver?: string[];
    /** The folders given to each chosen person here (real paths there), by person id (`access.ts`). */
    given?: Record<string, string[]>;
    /** Of those folders, the ones in which that person sees every session, by person id (`access.ts` `seesFolder`). */
    sees?: Record<string, string[]>;
    /**
     * Of those, the ones they see only the sessions made up to a time in ("Current sessions"): that time in ms, by
     * person id, then by folder. No entry here and in `seesFrom`: every session in it, also the ones made later ("All
     * sessions").
     */
    seesUntil?: Record<string, Record<string, number>>;
    /**
     * Of those, the ones they see only the sessions made at or after a time in ("New sessions"): that time in ms, by
     * person id, then by folder.
     */
    seesFrom?: Record<string, Record<string, number>>;
    /**
     * Who gave each of those folders, by person id, then by folder (`access.ts` `mayTakeFolder`). No entry: not known,
     * so only who is in charge takes that folder back.
     */
    givenBy?: Record<string, Record<string, string>>;
    /**
     * The chosen people who hold each right given one person at a time here (`rights.ts`), by person id: `wheel`, to
     * take the wheel from a driver and turn take turns off under them (`access.ts` `overridesTurns`); `allows`, to
     * allow a call their own message led to while approvals need someone else (`allowsOwn`); `reshares`, to share a
     * session that is shared with them here and give a folder that was given to them here (`reshares`). Who is in
     * charge always may.
     */
    rights?: Partial<Record<ComputerRight, string[]>>;
}

/**
 * A computer whose runner (`pi-pocket runner`) may connect, so sessions can run their tools there (`runners.ts`). Kept by
 * its public key: its private key is only on that computer, and proves each connection (`secure-link.ts`). Who may
 * use it is in the part it shares with this server (`ComputerAccess`).
 */
export interface StoredRunner extends ComputerAccess {
    id: string;
    name: string;
    /**
     * The runner's Ed25519 public key, raw base64url. Absent: linked before the secure link, so it must link again (a
     * code made for this computer keeps its id, and so its sessions).
     */
    publicKey?: string;
    createdAt: number;
    /** Who linked it: the owner, who changes its settings and access. */
    createdBy: string;
    /** When it last connected. */
    lastSeen?: number;
    /**
     * What it reported when it last connected: its OS, architecture, home folder, and runner version; and its temporary
     * folder (absent before it was kept), where the files people attach go while it is offline (`remote-context.ts`).
     */
    platform?: { os: string; arch: string; home: string; version: string; tmpdir?: string };
    /** Programs ready on this computer, as its runner last reported. */
    tools?: { git: boolean; gh: boolean; github: boolean };
    /**
     * What its runner does for sessions, sent to it at each connection and on change (`runner-settings`): `network`
     * false, its sessions' browsers do not use its network; `downloads`, an absolute folder there for their downloads.
     */
    settings?: {
        network?: false;
        downloads?: string;
        /**
         * "Let sessions start helpers here": an extension's linked session on another computer may start one here
         * (`linked-sessions.ts` `#target`). Off (absent) by default; the server keeps it, the runner is not told.
         */
        helpers?: true;
    };
    /**
     * The shape its sessions are marked with (an id of `web/computer-shapes.js`). Given when it is linked: the first
     * shape no computer has. Absent (linked before shapes): a linked computer's default, the triangle.
     */
    shape?: string;
}

/**
 * This server as a computer (`access.ts` `THIS_SERVER`): who may use it is kept as a runner keeps it (`ComputerAccess`),
 * with the owner in charge. Since the access policy; before it, everyone with access to the whole server could use it.
 * Absent: no one chosen, no folders given, new sessions shared with no one.
 */
export interface StoredServer extends ComputerAccess {
    /**
     * The name whoever is in charge gave this server, as a computer's name is kept (`cleanComputerName`). Absent: not
     * named, and shown as "This server" (`ConfigStore.serverName`).
     */
    name?: string;
    /** The shape its sessions are marked with, once someone chose one (`StoredRunner.shape`). Absent: the circle. */
    shape?: string;
    /**
     * Tasks that run on their own (webhooks, schedules, watches) stop with their session's approval: a week after it
     * ends, with reminders, until someone renews it. Off (absent): they run for good once set up.
     */
    tasksExpire?: true;
    /** Project chat is on unless the server has turned it off. */
    projectChat?: false;
    /**
     * When `tasksExpire` was turned on. A session with no approval at all (from before approvals) counts as ended then,
     * so its tasks get their week too.
     */
    tasksExpireSince?: number;
    /**
     * What this server does for its sessions' browsers: `downloads`, an absolute folder on this machine for their
     * downloads (`browser/downloads.ts` `placeHere`). Absent: its private temporary folder. Its network is always its
     * own, so it is not kept.
     */
    settings?: { downloads?: string };
}

/** A one-time code that links a computer, not yet used: kept by its sha256, for a few minutes. */
export interface StoredRunnerCode {
    /** The code's SHA-256 (`secure-link.ts` `codeHash`): the key of the runner's proof that it knows the code. */
    codeHash: string;
    name: string;
    createdBy: string;
    expiresAt: number;
    /** A code to link a known computer again (a new key, the same id and sessions); absent: a new computer. */
    runner?: string;
}

/** The theme (a theme folder's id, or "pocket") and the colors ("desktop", a palette's id, or a folder's) a browser
 * starts with until its person chooses. */
export interface ThemeDefault {
    look: string;
    colors: string;
}
export interface ModelChoice {
    provider: string;
    modelId: string;
    thinkingLevel?: string;
}

export interface WorktreeAutoCleanupConfig {
    enabled: boolean;
    idleDays: number;
}

export const DEFAULT_WORKTREE_AUTO_CLEANUP_DAYS = 30;
export const MIN_WORKTREE_AUTO_CLEANUP_DAYS = 7;
export const MAX_WORKTREE_AUTO_CLEANUP_DAYS = 365;

export const DEFAULT_WORKTREE_CLEANUP_DELAY_HOURS = 2;
/** 0 is at once. The app offers 0, 2, 24, and 168; the others are choices of 0.36.0 that a config may still have. */
export const WORKTREE_CLEANUP_DELAY_CHOICES = [0, 1, 2, 4, 12, 24, 168] as const;

/** When a finished worker's worktree goes, after a verb: "goes at once", "goes after 1 day". */
export const afterLabel = (hours: number) =>
    hours === 0
        ? "at once"
        : `after ${hours === 168 ? "1 week" : hours === 24 ? "1 day" : hours === 1 ? "1 hour" : `${String(hours)} hours`}`;

export function isValidWorktreeAutoCleanupDays(value: unknown): value is number {
    return (
        typeof value === "number" &&
        Number.isInteger(value) &&
        value >= MIN_WORKTREE_AUTO_CLEANUP_DAYS &&
        value <= MAX_WORKTREE_AUTO_CLEANUP_DAYS
    );
}

export function isValidWorktreeCleanupDelayHours(
    value: unknown,
): value is (typeof WORKTREE_CLEANUP_DELAY_CHOICES)[number] {
    return (
        typeof value === "number" &&
        Number.isInteger(value) &&
        (WORKTREE_CLEANUP_DELAY_CHOICES as readonly number[]).includes(value)
    );
}

interface PocketConfig {
    version: 1;
    /** Printed in the login URL at every start. Keep this file private. */
    ownerToken: string;
    users: User[];
    /** Invites not yet used: kept here so one that lasts a day, a week, or a month outlives a restart. */
    invites?: StoredInvite[];
    lastModel?: ModelChoice;
    /** The model and thinking level new sessions start with, as the owner chose; absent: the last one picked. */
    defaultModel?: ModelChoice;
    /** The theme and colors of browsers that have not chosen their own (`theme.js`), as the owner chose; absent: Pocket. */
    themeDefault?: ThemeDefault;
    /** Extension modules (file names in `src/server/extensions/`) the owner turned off. */
    disabledExtensions?: string[];
    /** Extension modules enabled at profile creation or by the owner; overrides the loader's defaults. */
    enabledExtensions?: string[];
    /**
     * True in profiles made since 0.37.0: a module with no saved choice is off, also a built-in one that a later version
     * adds. Absent in older profiles, where the loader's defaults apply.
     */
    cleanSlate?: boolean;
    /** The first-run walkthrough: waiting for the owner, or finished. Absent in older profiles: it never opens by itself. */
    onboarding?: Onboarding;
    /** "others": a guest cannot allow a risky call that their own message led to. Absent: anyone who can steer may. */
    approvals?: ApprovalRule;
    /** The tokens of context above which PiP compacts itself once idle; 0: only as sessions do. Absent: the default. */
    pipCompactAt?: number;
    /** Optional per-model auto-compaction thresholds for ordinary sessions (`provider/modelId` → tokens). */
    modelAutoCompactAt?: Record<string, number>;
    /**
     * The models (`provider/modelId`) Pi may start subagents on, as the owner allowed them.
     * Absent or empty: none, and subagents always run on their session's model.
     */
    subagentModels?: string[];
    /**
     * The classifier model (`provider/modelId`) modules use when their own setting is empty, as the owner chose it in
     * Providers. Absent: none chosen, and the classifier features do nothing.
     */
    classifierModel?: string;
    /** The most hours a run waits for a model's limit to clear (`limit-gate.ts`); 0: it does not wait. Absent: 6. */
    limitWaitHours?: number;
    /** Keeping prompt caches warm once a run ends (`cache-keeper.ts`), as the owner set it. Absent: off. */
    keepWarm?: Partial<KeepWarmSettings>;
    /**
     * The owner's values for the settings extension modules declare (`web.settings`), by module and setting name. A
     * setting with no value here has its default. Since 0.22.0; an older Pi Pocket ignores it.
     */
    extensionSettings?: Record<string, Record<string, string | number | boolean>>;
    /** Computers whose runners may connect (`runners.ts`). Since 0.29.0; an older Pi Pocket ignores them. */
    runners?: StoredRunner[];
    /** One-time codes that link a computer, not yet used. */
    runnerCodes?: StoredRunnerCode[];
    /**
     * This server's own key for the runner link (`secure-link.ts`): made once, and pinned by every runner it links. A
     * new one means every runner links again.
     */
    serverIdentity?: Identity;
    /** Wrong link codes (`link-limits.ts`): each address's lockouts toward a ban, and the banned addresses. */
    runnerLinkLimits?: StoredLinkLimits;
    /** This server as a computer: its people, their folders, and rules (`access.ts`). */
    server?: StoredServer;
    /** Approvals of folders and shared sessions, on every computer (`folder-approvals.ts`). */
    folderApprovals?: StoredApproval[];
    /**
     * When each session's starter and who is in charge last heard that its approval ended while its tasks run on, by
     * the session's top id (`app.ts` `tasksMayRun`). Gone once it is renewed, or the owner turns `tasksExpire` off.
     */
    taskReminders?: Record<string, number>;
    /**
     * This file follows the access rules (`access.ts`): written when it is made, and when an older one is brought up to
     * date (`#migrate`). Absent: an older file, which may be from before the rules (`knowsAccess`).
     */
    access?: 1;
    /**
     * A file from before the access rules, not finished yet: the people who keep the sessions that were here, still to
     * be shared with them when the app starts (`keepAccess`, `access-changes.ts` `#finishUpgrade`). Empty: nobody to share with,
     * and the sessions people were invited to are still to approve. Absent: done, or never such a file.
     */
    accessUpgrade?: string[];
    /**
     * Opt-in automatic cleanup of idle, clean, Pocket-owned archived session worktrees (`session-cleanup.ts`).
     * Disabled by default; an older Pi Pocket ignores it.
     */
    worktreeAutoCleanup?: WorktreeAutoCleanupConfig;
    /** Whether Pocket may create new managed git worktrees. Absent (default): true. */
    worktreesEnabled?: boolean;
    /**
     * Whether linked workers' own worktrees go by themselves after their lead accepts or archives them, or the owner
     * archives them. Separate from `worktreeAutoCleanup`. Absent (default): true.
     */
    worktreeCleanupOnComplete?: boolean;
    /**
     * Hours of inactivity after explicit acceptance or manual archive before releasing a clean finished worker's
     * worktree (`WORKTREE_CLEANUP_DELAY_CHOICES`). Absent (default): 2.
     */
    worktreeCleanupDelayHours?: number;
    /**
     * Monotonic generation incremented whenever the owner disables `worktreeCleanupOnComplete`. Persisted so a prior
     * release handoff can never be replayed after a rapid off/on toggle or restart.
     */
    worktreeCleanupOnCompleteGen?: number;
}

/**
 * A computer's browser settings. `downloads` null puts its downloads back in its temporary folder. This server keeps
 * only `downloads`.
 */
export type ComputerSettings = { network?: boolean; downloads?: string | null; helpers?: boolean };

/** The longest name a computer keeps. */
export const COMPUTER_NAME_MAX = 60;

/**
 * A computer's name as it is kept, this server's and a linked one's alike: one line, with single spaces, no longer than
 * `COMPUTER_NAME_MAX`. Empty when nothing is left of it.
 */
export function cleanComputerName(name: string): string {
    return name.replace(/\s+/g, " ").trim().slice(0, COMPUTER_NAME_MAX).trim();
}

/** What this server is called until someone names it: as a name, and inside a sentence ("on this server"). */
export const UNNAMED_SERVER = { name: "This server", inSentence: "this server" } as const;

export type Onboarding = "pending" | "done";

/** The hours a run waits for a model's limit to clear, until the owner says otherwise. */
export const DEFAULT_LIMIT_WAIT_HOURS = 6;

/** The fixed time limits on offer, in hours. */
const KEEP_WARM_HOURS = [0.5, 1, 2, 4, 8] as const;

/**
 * How long a session is kept warm once its run ends: 0 is off; "break-even" until the refreshes have cost as much as
 * one more cache write (`breakEvenRefreshes` in `idle-plan.ts`); a number is that many hours (0.5: 30 minutes).
 */
export type KeepWarmTime = 0 | "break-even" | (typeof KEEP_WARM_HOURS)[number];

/** The owner's values for one model, over what Pi knows of it. Each one left out: Pi's, or none. */
export type KeepWarmModel = {
    /** How long its prompt cache lives, in minutes. */
    lifetime?: number;
    /** Dollars per million tokens to read its cache, for a model whose maker publishes none. */
    read?: number;
};

/** The owner's settings for keeping a session's prompt cache warm once its run ends. */
export type KeepWarmSettings = {
    hours: KeepWarmTime;
    /** Dollars at most for each session's idle stretch; 0: no cost cap. */
    maxCost: number;
    /** Refreshes at most for each session's idle stretch. */
    maxRefreshes: number;
    /** Percent of a model's cache lifetime between refreshes. */
    share: number;
    /** Whether subagents are kept warm too. */
    subagents: boolean;
    /** The owner's facts by model (`provider/modelId`). */
    models: Record<string, KeepWarmModel>;
};

/** The ranges accepted from the owner's settings and saved configuration. */
export const KEEP_WARM_RANGES = {
    maxCost: [0, 1000],
    maxRefreshes: [1, 10_000],
    share: [10, 95],
} as const;

const DEFAULT_KEEP_WARM: Readonly<KeepWarmSettings> = Object.freeze({
    hours: 0,
    maxCost: 2,
    maxRefreshes: 30,
    share: 90,
    subagents: false,
    models: {},
});

/** Whether `value` is a time a session may be kept warm for: off, break-even, or one of the fixed hours. */
export function isKeepWarmTime(value: unknown): value is KeepWarmTime {
    return (
        value === 0 || value === "break-even" || KEEP_WARM_HOURS.some((hours) => hours === value)
    );
}

const finite = (each: unknown, low: number, high: number): number | undefined =>
    typeof each === "number" && Number.isFinite(each) && each >= low && each <= high
        ? each
        : undefined;

/** One model's facts from a file people may have edited: what is out of range is left out. */
export function keepWarmModelFrom(raw: unknown): KeepWarmModel | undefined {
    if (typeof raw !== "object" || raw === null) {
        return undefined;
    }

    const value = raw as Record<string, unknown>;
    const lifetime = finite(value.lifetime, 1, 7 * 24 * 60);
    const read = finite(value.read, 0, 10_000);
    const model: KeepWarmModel = {
        ...(lifetime === undefined ? {} : { lifetime: Math.round(lifetime) }),
        ...(read === undefined ? {} : { read }),
    };

    return Object.keys(model).length === 0 ? undefined : model;
}

/** Settings read from a file people may have edited: anything out of range has its default. */
export function keepWarmFrom(raw: unknown): KeepWarmSettings {
    const value = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
    const models: Record<string, KeepWarmModel> = {};

    if (typeof value.models === "object" && value.models !== null) {
        for (const [spec, each] of Object.entries(value.models)) {
            const model = spec.indexOf("/") > 0 ? keepWarmModelFrom(each) : undefined;

            if (model !== undefined) {
                models[spec] = model;
            }
        }
    }

    return {
        hours: isKeepWarmTime(value.hours) ? value.hours : DEFAULT_KEEP_WARM.hours,
        maxCost: finite(value.maxCost, ...KEEP_WARM_RANGES.maxCost) ?? DEFAULT_KEEP_WARM.maxCost,
        maxRefreshes: Math.round(
            finite(value.maxRefreshes, ...KEEP_WARM_RANGES.maxRefreshes) ??
                DEFAULT_KEEP_WARM.maxRefreshes,
        ),
        share: Math.round(
            finite(value.share, ...KEEP_WARM_RANGES.share) ?? DEFAULT_KEEP_WARM.share,
        ),
        subagents: value.subagents === true,
        models,
    };
}

/** Who may allow a risky tool call: anyone who can steer, or (for guests) only someone other than who asked. */
export type ApprovalRule = "anyone" | "others";

/**
 * What one person has of one folder on a computer, as one level (`access.ts` `seesFolder`): nothing; it is given, to
 * start sessions in (a user); and they also see the sessions in it made up to now ("past"), the ones made from now on
 * ("new"), or all of them ("all").
 */
export const FOLDER_LEVELS = ["none", "start", "past", "new", "all"] as const;
export type FolderLevel = (typeof FOLDER_LEVELS)[number];

/** Keep `givers` as who gave `person` their folders; none leaves no entry, and no entries leave no record. */
function setGivers(target: ComputerAccess, person: string, givers: Record<string, string>): void {
    const { [person]: _was, ...rest } = target.givenBy ?? {};
    const next = Object.keys(givers).length === 0 ? rest : { ...rest, [person]: givers };

    if (Object.keys(next).length === 0) {
        delete target.givenBy;
    } else {
        target.givenBy = next;
    }
}

/** Forget that `giver` gave anyone a folder here: the folders stay given, for who is in charge to take back. */
function dropGiver(target: ComputerAccess, giver: string): void {
    for (const [person, givers] of Object.entries(target.givenBy ?? {})) {
        setGivers(
            target,
            person,
            Object.fromEntries(Object.entries(givers).filter(([, each]) => each !== giver)),
        );
    }
}

/**
 * Keep `list` as `person`'s under `key`; an empty one leaves no entry, and no entries leave no record. A folder no
 * longer in their `sees` loses its times (`seesUntil`, `seesFrom`) in the same change.
 */
function setList(
    target: ComputerAccess,
    key: "given" | "sees",
    person: string,
    list: readonly string[],
): void {
    const { [person]: _was, ...rest } = target[key] ?? {};
    const next = list.length === 0 ? rest : { ...rest, [person]: [...list] };

    if (Object.keys(next).length === 0) {
        delete target[key];
    } else {
        target[key] = next;
    }

    if (key === "sees") {
        const kept = (times: Record<string, number>): Record<string, number> =>
            Object.fromEntries(Object.entries(times).filter(([each]) => list.includes(each)));

        setUntil(target, person, kept(target.seesUntil?.[person] ?? {}));
        setFrom(target, person, kept(target.seesFrom?.[person] ?? {}));
    }
}

/**
 * Keep `until` as the times of `person`'s folders seen up to a time ("Current sessions"); none leaves no entry, and no
 * entries leave no record.
 */
function setUntil(target: ComputerAccess, person: string, until: Record<string, number>): void {
    const { [person]: _was, ...rest } = target.seesUntil ?? {};
    const next = Object.keys(until).length === 0 ? rest : { ...rest, [person]: until };

    if (Object.keys(next).length === 0) {
        delete target.seesUntil;
    } else {
        target.seesUntil = next;
    }
}

/**
 * Keep `from` as the times of `person`'s folders seen from a time on ("New sessions"); none leaves no entry, and no
 * entries leave no record.
 */
function setFrom(target: ComputerAccess, person: string, from: Record<string, number>): void {
    const { [person]: _was, ...rest } = target.seesFrom ?? {};
    const next = Object.keys(from).length === 0 ? rest : { ...rest, [person]: from };

    if (Object.keys(next).length === 0) {
        delete target.seesFrom;
    } else {
        target.seesFrom = next;
    }
}

/**
 * What only the access rules write (`access.ts`), in the file and on a person: one of these says its server had the
 * rules already. A runner's keys are not among them: a server could link runners before it had the rules.
 */
const ACCESS_KEYS = ["server", "folderApprovals", "taskReminders", "serverIdentity"] as const;
const ACCESS_PERSON_KEYS = [
    "authenticator",
    "approvalDays",
    "rights",
    "temporary",
    "devices",
    "accessRequest",
] as const;

/**
 * Was `config`, a file with no word on it (`PocketConfig.access`), kept by a server that had the access rules. Any
 * sign counts: a file wrongly taken for one from before would give its people the whole server, where the other
 * mistake only leaves them waiting for the owner to choose them.
 */
function knowsAccess(config: PocketConfig): boolean {
    return (
        ACCESS_KEYS.some((key) => key in config) ||
        config.users.some((user) => ACCESS_PERSON_KEYS.some((key) => key in user))
    );
}

/**
 * A file from before the access rules: its people keep what that server gave them. Then, everyone not held to a
 * session had the whole server: a guest started sessions in any folder, prompted every session, and invited people;
 * a viewer read every session. So each of them is chosen for this server, and a guest is given every folder (`/`
 * holds them all, `access.ts` `inFolder`) and may invite. The sessions that are here are shared with them once the
 * app starts (`access-changes.ts` `#finishUpgrade`), which takes the people returned here. It is what they had, not a rule for
 * what comes: a later session starts private until it is shared, or a folder's level shows it (`access.ts` `seesFolder`).
 * A person held to sessions has those as before, and nothing changes for them.
 */
function keepAccess(config: PocketConfig): string[] {
    const people = config.users.filter(
        (user) => user.role !== "owner" && user.sessions === undefined,
    );
    const guests = people.filter((user) => user.role === "guest");

    if (people.length > 0) {
        config.server = {
            users: people.map((user) => user.id),
            ...(guests.length === 0
                ? {}
                : { given: Object.fromEntries(guests.map((user) => [user.id, ["/"]])) }),
        };
    }

    for (const guest of guests) {
        guest.rights = ["invites"];
    }

    return people.map((user) => user.id);
}

/**
 * A file from before `rights.ts` kept each right in a field of its own: on a person (`linksRunners: true` and the
 * like, also inside `paused`), and on a computer (`wheel`, `allows`: lists of people). Each field had the name its
 * right has now, so they are gathered into `rights` by name. Whether anything changed.
 *
 * A right that was a person's and is now given on each computer (`reshares`) is not carried over: it is dropped from
 * the person, and is off on every computer until who is in charge there turns it on.
 */
function gatherRights(config: PocketConfig): boolean {
    let changed = false;

    const gather = (target: { rights?: PersonRight[] }): void => {
        const old = target as unknown as Record<string, unknown>;

        for (const key of PERSON_RIGHTS) {
            if (!(key in old)) {
                continue;
            }

            if (old[key] === true && target.rights?.includes(key) !== true) {
                target.rights = [...(target.rights ?? []), key];
            }

            delete old[key];
            changed = true;
        }

        const kept = (target.rights ?? []).filter(
            (each) => !(COMPUTER_RIGHTS as readonly string[]).includes(each),
        );

        if (target.rights !== undefined && kept.length !== target.rights.length) {
            if (kept.length === 0) {
                delete target.rights;
            } else {
                target.rights = kept;
            }

            changed = true;
        }
    };

    for (const user of config.users) {
        gather(user);

        if (user.paused !== undefined) {
            gather(user.paused);
        }
    }

    for (const computer of [config.server, ...(config.runners ?? [])]) {
        if (computer === undefined) {
            continue;
        }

        const old = computer as unknown as Record<string, unknown>;

        for (const key of COMPUTER_RIGHTS) {
            if (!(key in old)) {
                continue;
            }

            const list = old[key];

            if (Array.isArray(list) && list.length > 0 && computer.rights?.[key] === undefined) {
                computer.rights = { ...computer.rights, [key]: list as string[] };
            }

            delete old[key];
            changed = true;
        }
    }

    return changed;
}

/**
 * Drop what a computer kept of sharing new sessions, which is no more: its old switch (`shareNew`) and each giver's
 * list (`sharesNew`). The sessions that were shared by them stay shared. Whether anything changed.
 */
function dropNewSessionShares(target: ComputerAccess | undefined): boolean {
    if (target === undefined) {
        return false;
    }

    const old = target as unknown as Record<string, unknown>;
    let changed = false;

    for (const key of ["shareNew", "sharesNew"]) {
        if (key in old) {
            delete old[key];
            changed = true;
        }
    }

    return changed;
}

/** The people `chosen` no longer names are leaving `target`: marked before its list changes, for the same save. */
function markLeaving(target: ComputerAccess, chosen: readonly string[]): void {
    const dropped = (target.users ?? []).filter((each) => !chosen.includes(each));

    if (dropped.length > 0) {
        target.leaving = [...new Set([...(target.leaving ?? []), ...dropped])];
    }
}

/** `people` are no longer leaving `target`; a list with nobody in it leaves no entry. Whether anything changed. */
function dropLeaving(target: ComputerAccess, people: readonly string[]): boolean {
    const before = target.leaving ?? [];
    const rest = before.filter((each) => !people.includes(each));

    if (rest.length === 0) {
        delete target.leaving;
    } else {
        target.leaving = rest;
    }

    return rest.length !== before.length;
}

/** `person`'s hand-over on `target` is owed: marked in the save that takes a folder back from them. */
function markOwed(target: ComputerAccess, person: string): void {
    if (target.handOver?.includes(person) !== true) {
        target.handOver = [...(target.handOver ?? []), person];
    }
}

/** `people`'s hand-overs on `target` are saved; a list with nobody in it leaves no entry. Whether anything changed. */
function dropOwed(target: ComputerAccess, people: readonly string[]): boolean {
    const before = target.handOver ?? [];
    const rest = before.filter((each) => !people.includes(each));

    if (rest.length === 0) {
        delete target.handOver;
    } else {
        target.handOver = rest;
    }

    return rest.length !== before.length;
}

/** The person right that Manage this computer replaced, as an older file keeps it. */
const OLD_MANAGES = "managesRunners";

/**
 * A file from before Manage this computer gave one person right for this server and every runner the owner linked.
 * Whoever held it is chosen for each of those computers and manages it there. So is someone paused who kept it for
 * when their pause ends: a pause keeps who manages a computer. Anyone else who had it kept loses it. Whether anything
 * changed.
 */
function migrateManagers(config: PocketConfig, owner: string | undefined): boolean {
    let changed = false;

    /** Take the old right out of a kept list; whether it was there. */
    const take = (target: { rights?: PersonRight[] }): boolean => {
        const rights: readonly string[] = target.rights ?? [];

        if (!rights.includes(OLD_MANAGES)) {
            return false;
        }

        const kept = (target.rights ?? []).filter((each) => (each as string) !== OLD_MANAGES);

        if (kept.length === 0) {
            delete target.rights;
        } else {
            target.rights = kept;
        }

        return true;
    };

    for (const user of config.users) {
        const held = take(user);
        const paused = user.paused !== undefined && take(user.paused);

        if (!held && !paused) {
            continue;
        }

        changed = true;

        if (
            user.sessions !== undefined ||
            !((held && user.role === "guest") || (paused && user.role === "viewer"))
        ) {
            continue;
        }

        const computers = [
            (config.server ??= {}),
            ...(config.runners ?? []).filter(
                (runner) => owner !== undefined && runner.createdBy === owner,
            ),
        ];

        for (const computer of computers) {
            if (computer.users?.includes(user.id) !== true) {
                computer.users = [...(computer.users ?? []), user.id];
            }

            if (computer.rights?.manages?.includes(user.id) !== true) {
                computer.rights = {
                    ...computer.rights,
                    manages: [...(computer.rights?.manages ?? []), user.id],
                };
            }
        }
    }

    return changed;
}

/** Keep each right to the people `keep` names; a right nobody holds leaves no entry. */
function trimRights(target: ComputerAccess, keep: (person: string) => boolean): void {
    const rights: Partial<Record<ComputerRight, string[]>> = {};

    for (const right of COMPUTER_RIGHTS) {
        const list = (target.rights?.[right] ?? []).filter(keep);

        if (list.length > 0) {
            rights[right] = list;
        }
    }

    if (Object.keys(rights).length === 0) {
        delete target.rights;
    } else {
        target.rights = rights;
    }
}

function newToken(): string {
    return randomBytes(24).toString("base64url");
}

function hashToken(token: string): string {
    return createHash("sha256").update(token).digest("hex");
}

function sameHash(a: string, b: string): boolean {
    const left = Buffer.from(a, "hex");
    const right = Buffer.from(b, "hex");

    return left.length === right.length && timingSafeEqual(left, right);
}

/** The most invites one person keeps live at once. */
export const MAX_INVITES = 50;

/** The most other devices one person keeps signed in; one more signs out the one signed in longest ago. */
export const MAX_DEVICES = 20;

/** `config.json` in the data directory, written atomically with mode 0600. */
export class ConfigStore {
    readonly file: string;
    #config: PocketConfig;
    /** How many hand-overs were marked as owed since this start (`handOverMarks`). */
    #handOverMarks = 0;

    constructor(directory: string) {
        mkdirSync(directory, { recursive: true, mode: 0o700 });
        this.file = join(directory, "config.json");

        if (existsSync(this.file)) {
            const text = readFileSync(this.file, "utf8");

            try {
                this.#config = JSON.parse(text) as PocketConfig;
            } catch {
                // The error of `JSON.parse` quotes the file, which has the owner's token.
                throw new Error(`${this.file} is damaged: it is not valid JSON.`);
            }

            this.#migrate();
        } else {
            const ownerToken = newToken();

            this.#config = {
                version: 1,
                access: 1,
                ownerToken,
                // New profiles only: without these fields, an existing profile keeps its old meaning.
                cleanSlate: true,
                onboarding: "pending",
                enabledExtensions: ["updates.ts"],
                users: [
                    {
                        id: randomUUID(),
                        name: "Owner",
                        role: "owner",
                        tokenHash: hashToken(ownerToken),
                        createdAt: Date.now(),
                        tilingOff: true,
                    },
                ],
            };
            this.save();
        }
    }

    /**
     * Bring an older file up to date. The one global switch that shared every runner session went with the access
     * policy: each session now has its own share list, and every existing one starts private (the owner's choice). A
     * computer linked before the secure link (`secure-link.ts`) loses its shared key, which no longer opens anything:
     * it links again, keeping its id and sessions. Open link codes stay: they were kept by the same hash. An owner
     * invite, which handed out the owner's token, is now a device link (`auth.ts`): one not yet used ends.
     *
     * A file from before the access rules (`knowsAccess`) gives its people what that server gave them (`keepAccess`),
     * in this one save. Any other older file keeps who is chosen as it is.
     *
     * A file that kept each right in a field of its own has them gathered into `rights` (`gatherRights`), before the
     * file is asked whether it knows the access rules: a right is one of their signs.
     */
    #migrate(): void {
        const old = this.#config as PocketConfig & { sharedRunnerSessions?: boolean };
        let changed = migrateManagers(old, this.owner?.id);

        if (gatherRights(old)) {
            changed = true;
        }

        if (old.access === undefined) {
            if (!knowsAccess(old)) {
                old.accessUpgrade = keepAccess(old);
            }

            old.access = 1;
            changed = true;
        }

        const invites = old.invites?.filter((each) => (each.role as Role | undefined) !== "owner");

        if (invites !== undefined && invites.length !== old.invites?.length) {
            old.invites = invites;
            changed = true;
        }

        if ("sharedRunnerSessions" in old) {
            delete old.sharedRunnerSessions;
            changed = true;
        }

        if (dropNewSessionShares(old.server)) {
            changed = true;
        }

        for (const runner of old.runners ?? []) {
            if (dropNewSessionShares(runner)) {
                changed = true;
            }

            if ("keyHash" in runner) {
                delete (runner as StoredRunner & { keyHash?: string }).keyHash;
                changed = true;
            }
        }

        if (changed) {
            this.save();
        }
    }

    get ownerToken(): string {
        return this.#config.ownerToken;
    }

    get users(): readonly User[] {
        return this.#config.users;
    }

    /** The owner's record: the one place that finds it (`roles.ts` `ownerOf`). */
    get owner(): User | undefined {
        return ownerOf(this.#config.users);
    }

    get lastModel(): ModelChoice | undefined {
        return this.#config.lastModel;
    }

    set lastModel(choice: ModelChoice | undefined) {
        this.#config.lastModel = choice;
        this.save();
    }

    get themeDefault(): ThemeDefault | undefined {
        return this.#config.themeDefault;
    }

    set themeDefault(choice: ThemeDefault | undefined) {
        if (choice === undefined) {
            delete this.#config.themeDefault;
        } else {
            this.#config.themeDefault = choice;
        }

        this.save();
    }

    get defaultModel(): ModelChoice | undefined {
        return this.#config.defaultModel;
    }

    set defaultModel(choice: ModelChoice | undefined) {
        if (choice === undefined) {
            delete this.#config.defaultModel;
        } else {
            this.#config.defaultModel = choice;
        }

        this.save();
    }

    /** The owner's values for a module's settings (`web.settings`): a copy, by name. */
    extensionSettings(module: string): Record<string, string | number | boolean> {
        return { ...(this.#config.extensionSettings?.[module] ?? {}) };
    }

    /** The modules the owner set values for, on or off. */
    extensionSettingModules(): string[] {
        return Object.keys(this.#config.extensionSettings ?? {});
    }

    /** Keep a module's values, all of them at once; none drops its entry. */
    setExtensionSettings(module: string, values: Record<string, string | number | boolean>): void {
        const all = { ...(this.#config.extensionSettings ?? {}) };

        if (Object.keys(values).length === 0) {
            delete all[module];
        } else {
            all[module] = { ...values };
        }

        if (Object.keys(all).length === 0) {
            delete this.#config.extensionSettings;
        } else {
            this.#config.extensionSettings = all;
        }

        this.save();
    }

    /** The owner's choice of when PiP compacts itself (`pip-compact.ts`); undefined: its default. */
    get pipCompactAt(): number | undefined {
        return this.#config.pipCompactAt;
    }

    set pipCompactAt(tokens: number | undefined) {
        if (tokens === undefined) {
            delete this.#config.pipCompactAt;
        } else {
            this.#config.pipCompactAt = tokens;
        }

        this.save();
    }

    /** Optional per-model auto-compaction thresholds for ordinary sessions (`provider/modelId` → tokens). */
    get modelAutoCompactAt(): Readonly<Record<string, number>> {
        const raw = this.#config.modelAutoCompactAt;

        if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
            return {};
        }

        const out: Record<string, number> = {};

        for (const [spec, tokens] of Object.entries(raw)) {
            const key = spec.trim();
            const slash = key.indexOf("/");

            if (
                slash > 0 &&
                slash < key.length - 1 &&
                typeof tokens === "number" &&
                Number.isSafeInteger(tokens) &&
                tokens > 0
            ) {
                out[key] = tokens;
            }
        }

        return out;
    }

    setModelAutoCompactAt(model: string, tokens: number | undefined): void {
        const key = model.trim();
        const next: Record<string, number> = { ...this.modelAutoCompactAt };

        if (tokens === undefined) {
            delete next[key];
        } else {
            next[key] = tokens;
        }

        if (Object.keys(next).length === 0) {
            delete this.#config.modelAutoCompactAt;
        } else {
            this.#config.modelAutoCompactAt = next;
        }

        this.save();
    }

    /** The models Pi may start subagents on (`provider/modelId`); empty: none. */
    get subagentModels(): readonly string[] {
        const models = this.#config.subagentModels;

        // Read from a file people may have edited: only provider/modelId strings count.
        return Array.isArray(models)
            ? models
                  .filter((each) => typeof each === "string")
                  .map((each) => each.trim())
                  .filter((each) => each.indexOf("/") > 0)
            : [];
    }

    set subagentModels(models: readonly string[]) {
        if (models.length === 0) {
            delete this.#config.subagentModels;
        } else {
            this.#config.subagentModels = [...models];
        }

        this.save();
    }

    /** The owner's shared classifier model (`provider/modelId`); undefined: none chosen. */
    get classifierModel(): string | undefined {
        const model = this.#config.classifierModel;

        // Read from a file people may have edited: only a provider/modelId string counts.
        return typeof model === "string" && model.indexOf("/") > 0 ? model.trim() : undefined;
    }

    set classifierModel(model: string | undefined) {
        if (model === undefined) {
            delete this.#config.classifierModel;
        } else {
            this.#config.classifierModel = model;
        }

        this.save();
    }

    /** How many hours a run waits for a limit to clear, at most; 0: not at all. */
    get limitWaitHours(): number {
        const hours = this.#config.limitWaitHours;

        return typeof hours === "number" && Number.isFinite(hours) && hours >= 0
            ? Math.min(hours, 24)
            : DEFAULT_LIMIT_WAIT_HOURS;
    }

    set limitWaitHours(hours: number) {
        if (hours === DEFAULT_LIMIT_WAIT_HOURS) {
            delete this.#config.limitWaitHours;
        } else {
            this.#config.limitWaitHours = Math.min(Math.max(hours, 0), 24);
        }

        this.save();
    }

    /** How sessions are kept warm once their run ends: a copy, every field set. */
    get keepWarm(): KeepWarmSettings {
        return keepWarmFrom(this.#config.keepWarm);
    }

    set keepWarm(settings: KeepWarmSettings) {
        const kept: Partial<KeepWarmSettings> = {};
        const clean = keepWarmFrom(settings);

        for (const key of Object.keys(clean) as (keyof KeepWarmSettings)[]) {
            const same =
                key === "models"
                    ? Object.keys(clean.models).length === 0
                    : clean[key] === DEFAULT_KEEP_WARM[key];

            if (!same) {
                (kept as Record<string, unknown>)[key] = clean[key];
            }
        }

        if (Object.keys(kept).length === 0) {
            delete this.#config.keepWarm;
        } else {
            this.#config.keepWarm = kept;
        }

        this.save();
    }

    get approvalRule(): ApprovalRule {
        return this.#config.approvals ?? "anyone";
    }

    set approvalRule(rule: ApprovalRule) {
        if (rule === "anyone") {
            delete this.#config.approvals;
        } else {
            this.#config.approvals = rule;
        }

        this.save();
    }

    /** Opt-in automatic cleanup of clean, idle, Pocket-owned archived worktrees. Fails closed to disabled. */
    get worktreeAutoCleanup(): WorktreeAutoCleanupConfig {
        const raw = this.#config.worktreeAutoCleanup;

        if (raw === undefined || typeof raw !== "object" || raw === null || Array.isArray(raw)) {
            return { enabled: false, idleDays: DEFAULT_WORKTREE_AUTO_CLEANUP_DAYS };
        }

        if (typeof raw.enabled !== "boolean" || !isValidWorktreeAutoCleanupDays(raw.idleDays)) {
            return { enabled: false, idleDays: DEFAULT_WORKTREE_AUTO_CLEANUP_DAYS };
        }

        return {
            enabled: raw.enabled,
            idleDays: raw.idleDays,
        };
    }

    set worktreeAutoCleanup(next: WorktreeAutoCleanupConfig) {
        if (typeof next.enabled !== "boolean" || !isValidWorktreeAutoCleanupDays(next.idleDays)) {
            throw new RangeError(
                `worktreeAutoCleanup must have a boolean enabled flag and an integer idleDays from ${MIN_WORKTREE_AUTO_CLEANUP_DAYS} to ${MAX_WORKTREE_AUTO_CLEANUP_DAYS}.`,
            );
        }

        const { enabled, idleDays } = next;

        if (!enabled && idleDays === DEFAULT_WORKTREE_AUTO_CLEANUP_DAYS) {
            delete this.#config.worktreeAutoCleanup;
        } else {
            this.#config.worktreeAutoCleanup = { enabled, idleDays };
        }

        this.save();
    }

    get worktreesEnabled(): boolean {
        const raw = this.#config.worktreesEnabled;

        return raw === undefined ? true : raw === true;
    }

    set worktreesEnabled(enabled: boolean) {
        if (enabled) {
            delete this.#config.worktreesEnabled;
        } else {
            this.#config.worktreesEnabled = false;
        }

        this.save();
    }

    get worktreeCleanupOnComplete(): boolean {
        const raw = this.#config.worktreeCleanupOnComplete;

        return raw === undefined ? true : raw === true;
    }

    /** Policy generation for completion-release handoffs; corrupt values return -1 (fail-closed mismatch). */
    get worktreeCleanupOnCompleteGeneration(): number {
        const raw = this.#config.worktreeCleanupOnCompleteGen;

        if (raw === undefined) {
            return 0;
        }

        return typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0 ? raw : -1;
    }

    set worktreeCleanupOnComplete(enabled: boolean) {
        if (enabled) {
            delete this.#config.worktreeCleanupOnComplete;
        } else {
            const current = this.worktreeCleanupOnCompleteGeneration;

            this.#config.worktreeCleanupOnComplete = false;
            this.#config.worktreeCleanupOnCompleteGen = current >= 0 ? current + 1 : 1;
        }

        this.save();
    }

    get worktreeCleanupDelayHours(): number {
        const raw = this.#config.worktreeCleanupDelayHours;

        return isValidWorktreeCleanupDelayHours(raw) ? raw : DEFAULT_WORKTREE_CLEANUP_DELAY_HOURS;
    }

    set worktreeCleanupDelayHours(hours: number) {
        if (!isValidWorktreeCleanupDelayHours(hours)) {
            throw new RangeError(
                `worktreeCleanupDelayHours must be one of ${WORKTREE_CLEANUP_DELAY_CHOICES.join(", ")}.`,
            );
        }

        if (hours === DEFAULT_WORKTREE_CLEANUP_DELAY_HOURS) {
            delete this.#config.worktreeCleanupDelayHours;
        } else {
            this.#config.worktreeCleanupDelayHours = hours;
        }

        this.save();
    }

    get disabledExtensions(): readonly string[] {
        return this.#config.disabledExtensions ?? [];
    }

    get enabledExtensions(): readonly string[] {
        return this.#config.enabledExtensions ?? [];
    }

    /** Where the first-run walkthrough stands; undefined in a profile older than it. */
    get onboarding(): Onboarding | undefined {
        const state = this.#config.onboarding;

        // Read from a file people may have edited.
        return state === "pending" || state === "done" ? state : undefined;
    }

    set onboarding(state: Onboarding) {
        const before = { ...this.#config };

        this.#config.onboarding = state;
        this.#saveOrRestore(before);
    }

    /**
     * Whether a module is on or off by the owner's choice. Without a choice: off in a clean-slate profile, and undefined
     * in an older one, so the module's default applies.
     */
    extensionChoice(file: string): boolean | undefined {
        if (this.#config.disabledExtensions?.includes(file)) {
            return false;
        }

        if (this.#config.enabledExtensions?.includes(file)) {
            return true;
        }

        return this.#config.cleanSlate === true ? false : undefined;
    }

    setExtensionEnabled(file: string, enabled: boolean): void {
        const before = { ...this.#config };
        const disabled = new Set(this.#config.disabledExtensions ?? []);
        const turnedOn = new Set(this.#config.enabledExtensions ?? []);

        if (enabled) {
            disabled.delete(file);
            turnedOn.add(file);
        } else {
            disabled.add(file);
            turnedOn.delete(file);
        }

        if (disabled.size === 0) {
            delete this.#config.disabledExtensions;
        } else {
            this.#config.disabledExtensions = [...disabled].sort();
        }

        if (turnedOn.size === 0) {
            delete this.#config.enabledExtensions;
        } else {
            this.#config.enabledExtensions = [...turnedOn].sort();
        }

        this.#saveOrRestore(before);
    }

    /** Whose token this is: their first one, or one of their other devices'. */
    userByToken(token: string): User | undefined {
        const hash = hashToken(token);
        const now = Date.now();

        return this.#config.users.find(
            (user) =>
                (user.expiresAt === undefined || user.expiresAt > now) &&
                (sameHash(user.tokenHash, hash) ||
                    user.devices?.some((each) => sameHash(each.tokenHash, hash)) === true),
        );
    }

    /** Sign another device in as person `id`: its new token, or undefined when they are gone. */
    addDevice(id: string, tunnel?: string): string | undefined {
        const user = this.userById(id);

        if (user === undefined) {
            return undefined;
        }

        const token = newToken();

        user.devices = [
            ...(user.devices ?? []),
            {
                tokenHash: hashToken(token),
                createdAt: Date.now(),
                ...(tunnel === undefined ? {} : { tunnel }),
            },
        ].slice(-MAX_DEVICES);
        this.save();

        return token;
    }

    /** Whether `token` is one of someone's other devices', not their first one. */
    isDevice(token: string): boolean {
        const hash = hashToken(token);

        return this.#config.users.some(
            (user) => user.devices?.some((each) => sameHash(each.tokenHash, hash)) === true,
        );
    }

    /** Sign out the device that holds `token`. A person's first token is not a device's: it stays. */
    removeDevice(token: string): boolean {
        const hash = hashToken(token);

        return this.#endDevices((each) => sameHash(each.tokenHash, hash));
    }

    /** Sign out the devices that came through a Cloudflare quick tunnel other than `current`: its address is gone. */
    endTunnelDevices(current: string | undefined): boolean {
        return this.#endDevices((each) => each.tunnel !== undefined && each.tunnel !== current);
    }

    #endDevices(ending: (device: StoredDevice) => boolean): boolean {
        let changed = false;

        for (const user of this.#config.users) {
            const kept = user.devices?.filter((each) => !ending(each));

            if (kept === undefined || kept.length === user.devices?.length) {
                continue;
            }

            if (kept.length === 0) {
                delete user.devices;
            } else {
                user.devices = kept;
            }

            changed = true;
        }

        if (changed) {
            this.save();
        }

        return changed;
    }

    userById(id: string): User | undefined {
        return this.#config.users.find((user) => user.id === id);
    }

    pushCredential(id: string): string | undefined {
        const user = this.userById(id);

        return user?.tokenHash
            ? hashToken(`push:${user.tokenHash}:${user.pushGeneration ?? ""}`)
            : undefined;
    }

    revokeUserPush(id: string): void {
        const user = this.userById(id);

        if (user !== undefined) {
            const previous = user.pushGeneration;

            user.pushGeneration = randomUUID();

            try {
                this.save();
            } catch (error) {
                user.pushGeneration = previous;

                throw error;
            }
        }
    }

    addUser(
        name: string,
        role: Role,
        sessions?: string[],
        temporary = false,
        expiresAt?: number,
    ): { user: User; token: string } {
        const token = newToken();
        const user: User = {
            id: randomUUID(),
            name,
            role,
            tokenHash: hashToken(token),
            createdAt: Date.now(),
            tilingOff: true,
            ...(sessions === undefined ? {} : { sessions: [...sessions] }),
            ...(temporary ? { temporary: true } : {}),
            ...(temporary && expiresAt !== undefined ? { expiresAt } : {}),
        };

        this.#config.users.push(user);
        this.save();

        return { user, token };
    }

    /**
     * Change what is kept of person `id`, except their role: a role is written by `giveRole`, `pauseUser`, and
     * `resumeUser` alone, so this takes none (`test/role-boundary.test.ts`).
     */
    updateUser(id: string, patch: UserPatch): void {
        this.#update(id, patch);
    }

    /**
     * Make person `id` a user or a viewer, as who manages them decided (`access-changes.ts` `setAccess`), with whatever else that
     * decision changes, in one save. It ends a pause: what was kept for when they link an authenticator again is no
     * longer owed. The owner stays the owner.
     */
    giveRole(id: string, role: GivenRole, also: UserPatch = {}): void {
        this.#update(id, { ...also, role, paused: undefined });
    }

    /**
     * Person `id` was a user and their authenticator is gone (`access-changes.ts` `removeAuthenticator`): they view until they
     * link one again. A right that lapses once they are a viewer (`rights.ts` `lapses`) is kept for then.
     */
    pauseUser(id: string): void {
        const lapsing = (this.userById(id)?.rights ?? []).filter(
            (each) => declared(each).lapses === true,
        );

        this.#update(id, {
            role: "viewer",
            paused: lapsing.length === 0 ? {} : { rights: lapsing },
        });
    }

    /**
     * Person `id` was paused and linked an authenticator again (`access-changes.ts` `confirmAuthenticator`): a user again, with
     * the rights kept when they were paused. Nothing for someone who is not paused.
     */
    resumeUser(id: string): void {
        const user = this.userById(id);

        if (user?.paused === undefined) {
            return;
        }

        this.#update(id, {
            role: "guest",
            paused: undefined,
            rights: [...(user.rights ?? []), ...(user.paused.rights ?? [])],
        });
    }

    /** The one writer of a person's record. Only this file reaches it with a role. */
    #update(id: string, patch: UserPatch & Partial<Pick<User, "role" | "paused">>): void {
        const user = this.userById(id);

        if (user === undefined) {
            return;
        }

        // The owner stays the owner, and nobody else becomes one.
        if (patch.role !== undefined && (user.role === "owner" || patch.role === "owner")) {
            delete patch.role;
        }

        if ("sessions" in patch && user.role === "owner") {
            delete patch.sessions;
        }

        if ("budget" in patch && user.role === "owner") {
            delete patch.budget;
        }

        const couldManage = user.role !== "viewer" && user.sessions === undefined;
        const limit = user.sessions;

        Object.assign(user, patch);

        if (user.paused === undefined || user.role !== "viewer") {
            delete user.paused;
        } else {
            const kept = PERSON_RIGHTS.filter((key) => user.paused?.rights?.includes(key) === true);

            user.paused = kept.length === 0 ? {} : { rights: kept };
        }

        if (user.sessions === undefined) {
            delete user.sessions;
        }

        if (user.budget === undefined) {
            delete user.budget;
        }

        if (user.avatar === undefined) {
            delete user.avatar;
        }

        if (user.approvalDays === undefined) {
            delete user.approvalDays;
        }

        // Only the rights declared (`rights.ts`), each once, in their order. One that lapses goes when its person can
        // no longer hold it: only a user who is not limited to one session manages people. The owner keeps none.
        const rights = PERSON_RIGHTS.filter(
            (key) =>
                user.role !== "owner" &&
                user.rights?.includes(key) === true &&
                (declared(key).lapses !== true || canHold(user, key)),
        );

        if (rights.length === 0) {
            delete user.rights;
        } else {
            user.rights = rights;
        }

        if (user.temporary !== true) {
            delete user.temporary;
        }

        if (user.expiresAt === undefined || user.temporary !== true) {
            delete user.expiresAt;
        }

        if (user.setupDismissed !== true) {
            delete user.setupDismissed;
        }

        // Only a viewer asks for access: made a user, they have it, and what they asked is done with.
        if (user.accessRequest === undefined || user.role !== "viewer") {
            delete user.accessRequest;
        }

        // A viewer or someone limited to sessions loses charge of each computer they managed. A pause keeps the
        // right, not what their charge gave them. Those hand-overs are owed in the same save.
        if (user.role === "viewer" || user.sessions !== undefined) {
            const keep = user.paused !== undefined && user.sessions === undefined;

            for (const computer of [this.#config.server, ...(this.#config.runners ?? [])]) {
                const managers = computer?.rights?.manages;

                if (computer === undefined || managers?.includes(id) !== true) {
                    continue;
                }

                if (!keep) {
                    computer.rights = {
                        ...computer.rights,
                        manages: managers.filter((each) => each !== id),
                    };
                    trimRights(computer, () => true);
                }

                if (couldManage || !keep) {
                    this.#owe(computer, id);
                }
            }
        }

        // Limited to sessions, or to fewer of them: they use no computer now (`access.ts` `mayUse`), and see those
        // sessions alone. The others they started, and the tasks they set up on the ones they no longer see, are owed
        // a hand-over on each computer they were chosen for, in this same save, as when a folder is taken back.
        const now = user.sessions;

        if (
            now !== undefined &&
            (limit === undefined || limit.some((each) => !now.includes(each)))
        ) {
            for (const computer of [this.#config.server, ...(this.#config.runners ?? [])]) {
                if (computer?.users?.includes(id) === true) {
                    this.#owe(computer, id);
                }
            }
        }

        this.save();
    }

    /** Each person's linked authenticator, kept with their account. Setting one for someone removed does nothing. */
    get authenticators(): AuthenticatorStore {
        return {
            get: (id) => this.userById(id)?.authenticator,
            set: (id, authenticator) => {
                const user = this.userById(id);

                if (user === undefined) {
                    return;
                }

                if (authenticator === undefined) {
                    delete user.authenticator;
                } else {
                    user.authenticator = authenticator;
                }

                this.save();
            },
        };
    }

    /**
     * Remove someone (never the owner), the invites they made, which could no longer be used, and the device links
     * the owner made for them.
     */
    removeUser(id: string): void {
        this.#config.users = this.#config.users.filter(
            (user) => user.id !== id || user.role === "owner",
        );

        if (!this.#config.users.some((user) => user.id === id)) {
            this.#config.invites = this.#config.invites?.filter(
                (invite) => invite.createdBy !== id && invite.person !== id,
            );

            // Nothing they were given outlives them; their sessions and tasks move to who is in charge (`access-changes.ts`).
            for (const computer of [this.#config.server, ...(this.#config.runners ?? [])]) {
                if (computer !== undefined) {
                    setList(computer, "given", id, []);
                    setList(computer, "sees", id, []);
                    setGivers(computer, id, {});
                    dropGiver(computer, id);
                    trimRights(computer, (each) => each !== id);
                    dropLeaving(computer, [id]);
                    dropOwed(computer, [id]);
                }
            }

            // Nor a link code they made and nobody used yet.
            if (this.#config.runnerCodes?.some((code) => code.createdBy === id) === true) {
                this.#config.runnerCodes = this.#config.runnerCodes.filter(
                    (code) => code.createdBy !== id,
                );
            }
        }

        this.save();
    }

    /** Keep a new invite. A person keeps at most `MAX_INVITES` live: beyond that, their oldest ends. */
    addInvite(code: string, invite: { expiresAt: number; createdBy: string } & InviteFor): void {
        this.#pruneInvites();
        const theirs = (this.#config.invites ?? []).filter(
            (each) => each.createdBy === invite.createdBy,
        );
        const ending = new Set(theirs.slice(0, Math.max(0, theirs.length - MAX_INVITES + 1)));

        this.#config.invites = [
            ...(this.#config.invites ?? []).filter((each) => !ending.has(each)),
            { codeHash: hashToken(code), ...invite },
        ];
        this.save();
    }

    /**
     * Session `to` took session `from`'s place (`app.ts` `replaced`): an invite that nobody used yet, to `from` alone or
     * to chosen sessions with `from` among them, is to `to` instead. Says whether there was one.
     */
    moveInvites(from: string, to: string): boolean {
        let moved = false;

        for (const invite of this.#config.invites ?? []) {
            if (invite.device !== undefined) {
                continue;
            }

            if (invite.session === from) {
                invite.session = to;
                moved = true;
            }

            if (invite.chosen?.includes(from) === true) {
                invite.chosen = [
                    ...new Set(invite.chosen.map((each) => (each === from ? to : each))),
                ];
                moved = true;
            }
        }

        if (moved) {
            this.save();
        }

        return moved;
    }

    /** A live invite by its code, or undefined when there is none or it expired. */
    invite(code: string): StoredInvite | undefined {
        this.#pruneInvites();
        const hash = hashToken(code);

        return this.#config.invites?.find((invite) => sameHash(invite.codeHash, hash));
    }

    /** Remove an invite, and say whether it was there (and live). */
    removeInvite(code: string): boolean {
        const found = this.invite(code);

        if (found === undefined) {
            return false;
        }

        this.#config.invites = this.#config.invites?.filter((invite) => invite !== found);
        this.save();

        return true;
    }

    #pruneInvites(): void {
        const now = Date.now();
        const live = (this.#config.invites ?? []).filter((invite) => invite.expiresAt >= now);

        if (live.length !== (this.#config.invites ?? []).length) {
            this.#config.invites = live;
            this.save();
        }
    }

    /**
     * Replace the owner token, signing out every device of the owner: the ones that used the old token, and the ones
     * signed in with a device link. The device links the owner made and nobody used end too, also one for someone else.
     */
    rotateOwnerToken(): string {
        const token = newToken();

        this.#config.ownerToken = token;
        const owner = this.owner;

        if (owner !== undefined) {
            owner.tokenHash = hashToken(token);
            delete owner.devices;
        }

        if (this.#config.invites !== undefined) {
            this.#config.invites = this.#config.invites.filter(
                (invite) => !(invite.device === true && invite.createdBy === owner?.id),
            );
        }

        this.save();

        return token;
    }

    get runners(): readonly StoredRunner[] {
        return this.#config.runners ?? [];
    }

    /** This server's key for the runner link: made the first time it is asked for, then kept. */
    get serverIdentity(): Identity {
        if (this.#config.serverIdentity === undefined) {
            this.#config.serverIdentity = newIdentity();
            this.save();
        }

        return this.#config.serverIdentity;
    }

    runnerById(id: string): StoredRunner | undefined {
        return this.#config.runners?.find((runner) => runner.id === id);
    }

    /** Give a computer linked again its runner's new public key. */
    relinkRunner(id: string, publicKey: string): StoredRunner | undefined {
        const runner = this.runnerById(id);

        if (runner !== undefined) {
            runner.publicKey = publicKey;
            this.save();
        }

        return runner;
    }

    /**
     * Add a computer with its runner's public key; its private key stays on that computer. Its sessions are marked
     * with the first shape no computer has yet, so a new computer is told apart at once; who is in charge can change it.
     */
    addRunner(name: string, createdBy: string, publicKey: string): StoredRunner {
        const runner: StoredRunner = {
            id: randomUUID(),
            name,
            publicKey,
            createdAt: Date.now(),
            createdBy,
            shape: freeShape(
                [THIS_SERVER, ...this.runners.map((each) => each.id)].map((id) =>
                    this.computerShape(id),
                ),
            ),
        };

        this.#config.runners = [...(this.#config.runners ?? []), runner];
        this.save();

        return runner;
    }

    updateRunner(
        id: string,
        patch: Partial<Pick<StoredRunner, "name" | "lastSeen" | "platform" | "tools">>,
    ): void {
        const runner = this.runnerById(id);

        if (runner !== undefined) {
            Object.assign(runner, patch);
            this.save();
        }
    }

    /**
     * The people who may be chosen for a computer: everyone but who is in charge of it (`inCharge`: they have it
     * anyway) and people invited to one session. On a runner someone else linked, the owner is chosen as anyone is.
     */
    #choosable(users: readonly string[], inCharge: (user: User) => boolean): string[] {
        return [...new Set(users)].filter((id) => {
            const user = this.userById(id);

            return user !== undefined && !inCharge(user) && user.sessions === undefined;
        });
    }

    /** Runner `id`'s linker left: `linker` (the owner) is in charge of it now. */
    setRunnerLinker(id: string, linker: string): void {
        const runner = this.runnerById(id);

        if (runner !== undefined) {
            runner.createdBy = linker;
            runner.users = runner.users?.filter((each) => each !== linker);
            // In charge of it now: nothing of theirs here is taken back.
            dropLeaving(runner, [linker]);
            trimRights(runner, (each) => each !== linker);
            this.save();
        }
    }

    /** Computer `id`'s record of who may use it: this server's, or a runner's. Undefined: no such runner. */
    computer(id: string): Readonly<ComputerAccess> | undefined {
        return id === THIS_SERVER ? (this.#config.server ?? {}) : this.runnerById(id);
    }

    /** Who is in charge of computer `id` by its record: the owner for this server, a runner's linker for it. */
    linkerOf(id: string): string | undefined {
        return id === THIS_SERVER ? this.owner?.id : this.runnerById(id)?.createdBy;
    }

    /**
     * Choose the people who may use computer `id`: anyone but who is in charge of it (an owner here; a runner's
     * linker).
     */
    setUsers(id: string, users: string[]): void {
        const linker = this.runnerById(id)?.createdBy;

        this.#change(id, (computer) => {
            const chosen = this.#choosable(users, (user) =>
                id === THIS_SERVER ? user.role === "owner" : user.id === linker,
            );

            markLeaving(computer, chosen);
            computer.users = chosen;
            trimRights(computer, (each) => chosen.includes(each));

            return true;
        });
    }

    /** This server as a computer (`StoredServer`), to read: a change goes through the setters below. */
    get server(): Readonly<StoredServer> {
        return this.#config.server ?? {};
    }

    /**
     * The people of a file from before the access rules whose sessions here are still to share with them
     * (`PocketConfig.accessUpgrade`); undefined once that is done, and for any other file.
     */
    get accessUpgrade(): readonly string[] | undefined {
        return this.#config.accessUpgrade;
    }

    /** Those sessions are shared and approved: only `access-changes.ts` `#finishUpgrade` says so, after its saves. */
    clearAccessUpgrade(): void {
        if (this.#config.accessUpgrade !== undefined) {
            delete this.#config.accessUpgrade;
            this.save();
        }
    }

    /** The people leaving computer `id` (`THIS_SERVER` or a runner's id): `ComputerAccess.leaving`. */
    leaving(id: string): readonly string[] {
        return this.computer(id)?.leaving ?? [];
    }

    /**
     * What `people` had on computer `id` is taken back: they are no longer leaving it. Only `access-changes.ts` `#finishLeaving`
     * says so, after its saves; choosing a person again does not.
     */
    clearLeaving(id: string, people: readonly string[]): void {
        this.#change(id, (computer) => dropLeaving(computer, people));
    }

    /** The people whose hand-over on computer `id` is owed: `ComputerAccess.handOver`. */
    handOvers(id: string): readonly string[] {
        return this.computer(id)?.handOver ?? [];
    }

    /**
     * How many times a hand-over was marked as owed since this start, on any computer, also for someone marked
     * already. Not saved. A pass that hands over compares it before and after (`access-changes.ts` `#finishHandOvers`): a mark
     * made meanwhile, which the list alone cannot show for someone already in it, is finished and not ended.
     */
    get handOverMarks(): number {
        return this.#handOverMarks;
    }

    /** `person`'s hand-over on `target` is owed (`markOwed`), and counted (`handOverMarks`). */
    #owe(target: ComputerAccess, person: string): void {
        markOwed(target, person);
        this.#handOverMarks += 1;
    }

    /**
     * `people`'s hand-overs on computer `id` are saved: no longer owed. Only `access-changes.ts` `#finishHandOvers` says so,
     * after its saves.
     */
    clearHandOvers(id: string, people: readonly string[]): void {
        this.#change(id, (computer) => dropOwed(computer, people));
    }

    /** Give person `id` right `right` everywhere, or take it back (`User.rights`): what `updateUser` keeps of it. */
    setPersonRight(id: string, right: PersonRight, on: boolean): void {
        const rest = (this.userById(id)?.rights ?? []).filter((each) => each !== right);

        this.updateUser(id, { rights: on ? [...rest, right] : rest });
    }

    /** Every right held on computer `id`, each with its people: its managers' view of it. */
    rightsOn(id: string): Record<ComputerRight, string[]> {
        return Object.fromEntries(
            COMPUTER_RIGHTS.map((right) => [right, [...this.rightHolders(id, right)]]),
        ) as Record<ComputerRight, string[]>;
    }

    /** The people who hold `right` on computer `id`: `ComputerAccess.rights`. */
    rightHolders(id: string, right: ComputerRight): readonly string[] {
        return this.computer(id)?.rights?.[right] ?? [];
    }

    /**
     * Give `person` `right` on computer `id`, or take it back. Only someone chosen there: for anyone else nothing
     * changes, and the answer is false.
     */
    setComputerRight(id: string, person: string, right: ComputerRight, on: boolean): boolean {
        return this.#change(id, (computer) => {
            if (!(computer.users ?? []).includes(person)) {
                return false;
            }

            const holders = computer.rights?.[right] ?? [];
            const rest = holders.filter((each) => each !== person);

            computer.rights = { ...computer.rights, [right]: on ? [...rest, person] : rest };
            trimRights(computer, () => true);

            if (right === "manages" && !on && holders.includes(person)) {
                this.#owe(computer, person);
            }

            return true;
        });
    }

    /**
     * The folders the owner gave `person` on computer `id`, real paths there. A folder given covers the folders in
     * it.
     */
    givenFolders(id: string, person: string): readonly string[] {
        return this.computer(id)?.given?.[person] ?? [];
    }

    /** Who gave `person` each folder they have on computer `id`, by folder. */
    givenBy(id: string, person: string): Readonly<Record<string, string>> {
        return this.computer(id)?.givenBy?.[person] ?? {};
    }

    /**
     * Set the folders given to `person` on computer `id`; an empty list takes them all. A folder taken back is no
     * longer one they see every session in (`setSeenFolder`), and what they had by it is owed a hand-over, marked in
     * this same save (`ComputerAccess.handOver`). `by`: who gives the folders that are new in the list; one they had
     * already keeps who gave it.
     */
    setGivenFolders(id: string, person: string, folders: readonly string[], by?: string): void {
        this.#change(id, (target) => {
            const unique = [...new Set(folders)];
            const had = target.given?.[person] ?? [];
            const givers = target.givenBy?.[person] ?? {};

            if (had.some((each) => !unique.includes(each))) {
                this.#owe(target, person);
            }

            setGivers(
                target,
                person,
                Object.fromEntries(
                    unique.flatMap((each) => {
                        const giver = had.includes(each) ? givers[each] : by;

                        return giver === undefined ? [] : [[each, giver]];
                    }),
                ),
            );
            setList(target, "given", person, unique);
            setList(
                target,
                "sees",
                person,
                (target.sees?.[person] ?? []).filter((each) => unique.includes(each)),
            );

            return true;
        });
    }

    /**
     * Of the folders given to `person` on computer `id`, the ones in which they see every session, their own or not
     * (`access.ts` `seesFolder`).
     */
    seenFolders(id: string, person: string): readonly string[] {
        return this.computer(id)?.sees?.[person] ?? [];
    }

    /**
     * Of the folders `person` sees every session in on computer `id`, the ones they see only the sessions made up to a
     * time in ("Current sessions"): that time, by folder (`access.ts` `seesFolder`).
     */
    seenUntil(id: string, person: string): Readonly<Record<string, number>> {
        return this.computer(id)?.seesUntil?.[person] ?? {};
    }

    /**
     * Of the folders `person` sees every session in on computer `id`, the ones they see only the sessions made at or
     * after a time in ("New sessions"): that time, by folder (`access.ts` `seesFolder`).
     */
    seenFrom(id: string, person: string): Readonly<Record<string, number>> {
        return this.computer(id)?.seesFrom?.[person] ?? {};
    }

    /** What `person` has of `folder` on computer `id`, as one level (`FolderLevel`). */
    folderLevel(id: string, person: string, folder: string): FolderLevel {
        if (!this.givenFolders(id, person).includes(folder)) {
            return "none";
        }

        if (!this.seenFolders(id, person).includes(folder)) {
            return "start";
        }

        if (this.seenUntil(id, person)[folder] !== undefined) {
            return "past";
        }

        return this.seenFrom(id, person)[folder] === undefined ? "all" : "new";
    }

    /**
     * Set what `person` has of `folder` on computer `id` to `level`, in one save: the folder is given or not (`given`),
     * seen or not (`sees`), seen up to a time or not (`seesUntil`), and seen from a time on or not (`seesFrom`). "past"
     * keeps the time up to which it had, or takes `now`: also from "all", so what exists stays seen and what starts
     * later is not. "new" keeps the time from which it had, or takes `now`: what exists is no longer seen, and what
     * starts later is. "none" takes it from every list. What they had by it and lose is owed a hand-over, marked in this
     * same save (`handOver`). `by`: who gives it, when it is new to them.
     */
    setFolderLevel(
        id: string,
        person: string,
        folder: string,
        level: FolderLevel,
        now: number,
        by?: string,
    ): void {
        this.#change(id, (target) => {
            const given = target.given?.[person] ?? [];
            const sees = target.sees?.[person] ?? [];
            const until = target.seesUntil?.[person] ?? {};
            const from = target.seesFrom?.[person] ?? {};
            const givers = target.givenBy?.[person] ?? {};
            const had = given.includes(folder);
            const saw = sees.includes(folder);
            // "new" from "past" or "all": the sessions made before now leave them.
            const older = saw && from[folder] === undefined && level === "new";

            if (
                (had && level === "none") ||
                (saw && (level === "none" || level === "start")) ||
                older
            ) {
                this.#owe(target, person);
            }

            if (level === "none") {
                const { [folder]: _gone, ...rest } = givers;

                setGivers(target, person, rest);
                setList(
                    target,
                    "given",
                    person,
                    given.filter((each) => each !== folder),
                );
            } else if (!had) {
                setGivers(target, person, by === undefined ? givers : { ...givers, [folder]: by });
                setList(target, "given", person, [...given, folder]);
            }

            const seen = level === "past" || level === "new" || level === "all";

            setList(
                target,
                "sees",
                person,
                seen
                    ? [...sees.filter((each) => each !== folder), folder]
                    : sees.filter((each) => each !== folder),
            );

            const { [folder]: was, ...rest } = until;

            setUntil(
                target,
                person,
                level === "past"
                    ? { ...rest, [folder]: saw && was !== undefined ? was : now }
                    : rest,
            );

            const { [folder]: since, ...others } = from;

            setFrom(
                target,
                person,
                level === "new"
                    ? { ...others, [folder]: saw && since !== undefined ? since : now }
                    : others,
            );

            return true;
        });
    }

    /**
     * `person` sees every session in `folder` on computer `id`, or no longer. Only a folder given to them there, as it
     * is written in that list: any other changes nothing, and the answer is false.
     */
    setSeenFolder(id: string, person: string, folder: string, on: boolean): boolean {
        if (!this.givenFolders(id, person).includes(folder)) {
            return false;
        }

        return this.#change(id, (target) => {
            const had = target.sees?.[person] ?? [];
            const rest = had.filter((each) => each !== folder);

            // Off: the tasks they set up on sessions they had by it are owed a hand-over, marked in this same save.
            if (!on && rest.length !== had.length) {
                this.#owe(target, person);
            }

            setList(target, "sees", person, on ? [...rest, folder] : rest);

            // On is every session in it, the ones there now and later ones ("All sessions"): no time of either kind.
            if (on) {
                const { [folder]: _was, ...others } = target.seesUntil?.[person] ?? {};
                const { [folder]: _since, ...rest } = target.seesFrom?.[person] ?? {};

                setUntil(target, person, others);
                setFrom(target, person, rest);
            }

            return true;
        });
    }

    /**
     * The owner turns "Tasks expire with the session" on or off (`app.ts` `tasksMayRun`), at `now`. On while it was on
     * changes nothing: the time it went on stays. Off forgets that time and every reminder.
     */
    setTasksExpire(on: boolean, now: number): void {
        if (!on) {
            delete this.#config.taskReminders;
        }

        this.#changeServer((server) => {
            if (!on) {
                delete server.tasksExpire;
                delete server.tasksExpireSince;
            } else if (server.tasksExpire !== true) {
                server.tasksExpire = true;
                server.tasksExpireSince = now;
            }

            return true;
        });
    }

    /** Turn the project chats on or off for everyone. */
    setProjectChat(on: boolean): void {
        this.#changeServer((server) => {
            if (on) {
                delete server.projectChat;
            } else {
                server.projectChat = false;
            }

            return true;
        });
    }

    /** The name this server was given; undefined while it is not named. */
    get serverName(): string | undefined {
        return this.#config.server?.name;
    }

    /**
     * Name this server, or with null or a name that cleans to nothing, take its name away. Whether it changed. The
     * caller refuses a name a linked computer has (`PocketApp.nameServer`).
     */
    setServerName(name: string | null): boolean {
        const clean = name === null ? "" : cleanComputerName(name);

        if ((this.#config.server?.name ?? "") === clean) {
            return false;
        }

        return this.#changeServer((server) => {
            if (clean === "") {
                delete server.name;
            } else {
                server.name = clean;
            }

            return true;
        });
    }

    /**
     * The shape computer `id`'s sessions are marked with: the one kept for it, else the default of its kind (this
     * server's circle, a linked computer's triangle). Also for a computer that is no longer linked, and for a kept
     * shape this version does not draw.
     */
    computerShape(id: string): string {
        const kept = id === THIS_SERVER ? this.#config.server?.shape : this.runnerById(id)?.shape;

        return isShapeId(kept) ? kept : defaultShape(id !== THIS_SERVER);
    }

    /**
     * Choose the shape of computer `id`'s sessions, or with null go back to the default of its kind. The caller checked
     * that `shape` is a shape's id. Whether it changed.
     */
    setComputerShape(id: string, shape: string | null): boolean {
        if (id === THIS_SERVER) {
            if ((this.#config.server?.shape ?? null) === shape) {
                return false;
            }

            return this.#changeServer((server) => {
                if (shape === null) {
                    delete server.shape;
                } else {
                    server.shape = shape;
                }

                return true;
            });
        }

        const runner = this.runnerById(id);

        if (runner === undefined || (runner.shape ?? null) === shape) {
            return false;
        }

        if (shape === null) {
            delete runner.shape;
        } else {
            runner.shape = shape;
        }

        this.save();

        return true;
    }

    /** Turn Stop asking on or off for one computer. Off leaves no entry. */
    setStopAsking(id: string, on: boolean): boolean {
        return this.#change(id, (computer) => {
            if ((computer.stopAsking === true) === on) {
                return false;
            }

            if (on) {
                computer.stopAsking = true;
            } else {
                delete computer.stopAsking;
            }

            return true;
        });
    }

    /** This server's folder for its sessions' browser downloads, when who is in charge named one. */
    get serverDownloads(): string | undefined {
        return this.#config.server?.settings?.downloads;
    }

    /** Change a computer's own settings. This server keeps only its downloads folder: its network is its own. */
    setComputerSettings(id: string, change: ComputerSettings): void {
        if (id === THIS_SERVER) {
            this.#changeServer((server) => {
                const settings = { ...server.settings };

                if (typeof change.downloads === "string") {
                    settings.downloads = change.downloads;
                } else if (change.downloads === null) {
                    delete settings.downloads;
                }

                if (Object.keys(settings).length === 0) {
                    delete server.settings;
                } else {
                    server.settings = settings;
                }

                return true;
            });

            return;
        }

        this.#change(id, () => {
            const runner = this.runnerById(id);

            if (runner === undefined) {
                return false;
            }

            const settings = { ...runner.settings };

            if (change.network === false) {
                settings.network = false;
            } else if (change.network === true) {
                delete settings.network;
            }

            if (change.helpers === true) {
                settings.helpers = true;
            } else if (change.helpers === false) {
                delete settings.helpers;
            }

            if (typeof change.downloads === "string") {
                settings.downloads = change.downloads;
            } else if (change.downloads === null) {
                delete settings.downloads;
            }

            if (Object.keys(settings).length === 0) {
                delete runner.settings;
            } else {
                runner.settings = settings;
            }

            return true;
        });
    }

    /** Every approval kept (`folder-approvals.ts` reads and changes them through `setFolderApprovals`). */
    get folderApprovals(): readonly StoredApproval[] {
        return this.#config.folderApprovals ?? [];
    }

    setFolderApprovals(approvals: StoredApproval[]): void {
        if (approvals.length === 0) {
            delete this.#config.folderApprovals;
        } else {
            this.#config.folderApprovals = approvals;
        }

        this.save();
    }

    /** When each session's people were last reminded that its tasks run on an ended approval (`folder-approvals.ts`). */
    get taskReminders(): Readonly<Record<string, number>> {
        return this.#config.taskReminders ?? {};
    }

    /** Session `session`'s people were reminded at `at`; undefined forgets it (renewed). */
    setTaskReminder(session: string, at: number | undefined): void {
        const reminders = { ...this.#config.taskReminders };

        if (at === undefined) {
            delete reminders[session];
        } else {
            reminders[session] = at;
        }

        if (Object.keys(reminders).length === 0) {
            delete this.#config.taskReminders;
        } else {
            this.#config.taskReminders = reminders;
        }

        this.save();
    }

    /**
     * Change computer `id`'s record. `change` answers whether to save it: false when it changed nothing. Whether it was
     * saved. No such runner: false.
     */
    #change(id: string, change: (computer: ComputerAccess) => boolean): boolean {
        if (id === THIS_SERVER) {
            return this.#changeServer(change);
        }

        const runner = this.runnerById(id);

        if (runner === undefined || !change(runner)) {
            return false;
        }

        this.save();

        return true;
    }

    /**
     * Change this server's record, on a copy: `change` answers whether to keep and save it. An empty list of people
     * leaves no entry, and an empty record none. Whether it was saved.
     */
    #changeServer(change: (server: StoredServer) => boolean): boolean {
        const server: StoredServer = structuredClone(this.#config.server ?? {});

        if (!change(server)) {
            return false;
        }

        if (server.users?.length === 0) {
            delete server.users;
        }

        if (Object.keys(server).length === 0) {
            delete this.#config.server;
        } else {
            this.#config.server = server;
        }

        this.save();

        return true;
    }

    /** Forget a computer: its key stops working. */
    removeRunner(id: string): boolean {
        const before = this.#config.runners ?? [];
        const after = before.filter((runner) => runner.id !== id);

        if (after.length === before.length) {
            return false;
        }

        this.#config.runners = after;
        this.save();

        return true;
    }

    /** Keep a one-time code that links a computer named `name`, until `expiresAt`. */
    addRunnerCode(
        code: string,
        name: string,
        createdBy: string,
        expiresAt: number,
        runner?: string,
    ): void {
        const now = Date.now();

        this.#config.runnerCodes = [
            ...(this.#config.runnerCodes ?? []).filter(
                (each) => each.expiresAt >= now && (runner === undefined || each.runner !== runner),
            ),
            {
                codeHash: codeHash(code),
                name,
                createdBy,
                expiresAt,
                ...(runner === undefined ? {} : { runner }),
            },
        ];
        this.save();
    }

    /** The saved part of the wrong link code limits (`link-limits.ts`). */
    get runnerLinkLimits(): StoredLinkLimits | undefined {
        return this.#config.runnerLinkLimits;
    }

    set runnerLinkLimits(value: StoredLinkLimits) {
        this.#config.runnerLinkLimits = value;
        this.save();
    }

    /** Forget every open link code (too many wrong codes reached the server: `link-limits.ts`). */
    voidRunnerCodes(): void {
        if ((this.#config.runnerCodes ?? []).length > 0) {
            this.#config.runnerCodes = [];
            this.save();
        }
    }

    /**
     * Use a one-time code: returns what it was for and forgets it; undefined when none fits or it expired. The code
     * itself never comes here: `proves(hash)` says whether the runner proved it knows the code kept as `hash`.
     */
    takeRunnerCode(proves: (hash: string) => boolean): StoredRunnerCode | undefined {
        const now = Date.now();
        const codes = this.#config.runnerCodes ?? [];
        const found = codes.find((each) => proves(each.codeHash));
        const left = codes.filter((each) => each !== found && each.expiresAt >= now);

        if (found !== undefined || left.length !== codes.length) {
            this.#config.runnerCodes = left;
            this.save();
        }

        return found !== undefined && found.expiresAt >= now ? found : undefined;
    }

    /** Save, or go back to `before` when the file cannot be written: a retry then tries again. */
    #saveOrRestore(before: PocketConfig): void {
        try {
            this.save();
        } catch (error) {
            this.#config = before;

            throw error;
        }
    }

    save(): void {
        mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
        const temp = `${this.file}.${process.pid}.tmp`;

        writeFileSync(temp, `${JSON.stringify(this.#config, null, "\t")}\n`, { mode: 0o600 });
        // A file left from before keeps its mode. The rename is last: a save that throws has replaced nothing.
        chmodSync(temp, 0o600);
        renameSync(temp, this.file);
    }
}
