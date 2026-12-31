/**
 * The Pi Pocket server core: one durable Harness over one SQLite file, shared by every session, every subagent, and
 * every connected browser. Browsers attach to a conversation's committed view; nothing a browser sees exists only in
 * memory, except who is connected, who is typing, and which tool calls wait for approval.
 *
 * What people ask of Pi lives in `commands.ts`, the people's side of a session in `collab.ts`, push notifications in
 * `alerts.ts`, provider sign-ins in `providers.ts`, and each conversation's shared live view in `room.ts`.
 */
import { type ManagedFolderProof, ManagedStorage } from "./managed-storage.ts";
import {
    WORKTREES_DISABLED_MESSAGE,
    WorktreeSpaceLedger,
    type WorktreeStorageFsOps,
} from "./worktree-storage.ts";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { cpus, homedir, loadavg } from "node:os";
import { dirname, join, posix, resolve, win32 } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
    getAgentDir,
    ModelRuntime,
    resolveModelScopeWithDiagnostics,
    type ProviderConfig,
    SettingsManager,
    type Skill,
} from "@earendil-works/pi-coding-agent";
import {
    AgentDoc,
    type AgentState,
    type CommitPublication,
    type Conversation,
    type ConversationId,
    type Cursor,
    createRegistry,
    defineExtension,
    type DocumentCommitChange,
    type EntryId,
    hook,
    ToolTask,
    Harness,
    type HarnessSettings,
    InboxDoc,
    type InboxState,
    LiveDoc,
    type LiveState,
    ProviderDoc,
    type Registry,
    type Storage,
    type SubmissionRecord,
    type TaskId,
    type Tx,
    UsageDoc,
    type UsageState,
} from "@earendil-works/pi-durable";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import {
    type NodeSqliteDatabase,
    openNodeSqliteDatabase,
} from "@earendil-works/pi-durable/storage/sqlite/node";
import { createNodePhotonImages } from "@earendil-works/pi-durable/images/node";
import { CodingTools, createCodingTools } from "@earendil-works/pi-durable/tools";
import { AccessChanges } from "./access-changes.ts";
import { Alerts } from "./alerts.ts";
import { AssistantTurns } from "./assistant-turns.ts";
import { sweepAssets } from "./artifacts.ts";
import { Attribution, type Missing } from "./attribution.ts";
import { Browsers } from "./browser.ts";
import type { BrowserState } from "./browser/page.ts";
import { Collab, REACTIONS } from "./collab.ts";
import { Commands } from "./commands.ts";
import { ExtensionCompaction } from "./extension-compaction.ts";
import { ExtensionSessions } from "./extension-sessions.ts";
import { isolatedToolBlock } from "./isolated-workspace.ts";
import { workerCardPolicy } from "./team-tool-policy.ts";
import { LinkedSessions } from "./linked-sessions.ts";
import { removeAvatar, saveAvatar } from "./avatars.ts";
import {
    APP_ROOT,
    APPROVAL_DAYS,
    approvalDays,
    cleanComputerName,
    ConfigStore,
    helloUser,
    modulesWith,
    UNNAMED_SERVER,
    type User,
} from "./config.ts";
import {
    ArtifactsDoc,
    AuthorsDoc,
    BackgroundDoc,
    type BackgroundTask,
    BrowserDoc,
    ChatDoc,
    type ChatMessage,
    DecisionsDoc,
    DeletedDoc,
    FolderFavoritesDoc,
    MemoryDoc,
    RunFailureDoc,
    type RunStop,
    type RemovedSession,
    type SessionMeta,
    SessionsDoc,
    SpendDoc,
    type SubagentPlace,
    type SubagentRecord,
    SubagentsDoc,
    SurfacesDoc,
    ThingLiveGrantsDoc,
    ThingsDoc,
    type ThingLiveGrant,
    type ThingRecord,
    TurnsDoc,
    WorkspaceNamesDoc,
    type WorktreeReleaseRecord,
} from "./docs.ts";
import { AgentProcesses, inAgentProcess } from "./agent-process.ts";
import { describe, FENCED, HttpError } from "./errors.ts";
import { FolderWaits } from "./folder-waits.ts";
import { folders, within } from "./folders.ts";
import { lookAtPaths } from "./worktrees.ts";
import { ExtensionCommands } from "./extension-commands.ts";
import { ExtensionWebs } from "./extension-web.ts";
import { FolderFavorites } from "./folder-favorites.ts";
import { WidgetLayouts } from "./widget-layouts.ts";
import { type LiveRow, type LiveWish, WidgetLive } from "./widget-live.ts";
import { WidgetWatch } from "./widget-watch.ts";
import { WorkspaceNames } from "./workspace-names.ts";
import { Gallery } from "./gallery.ts";
import { Goals } from "./goals.ts";
import {
    type ApprovalRequest,
    Approvals,
    type ModelRequestShaper,
    type WebAccess,
    type WorkspaceProvider,
} from "./host.ts";
import { type GuardStatus, LancetGuard } from "./lancet.ts";
import {
    LOCAL_CLASSIFIER_SPEC,
    LocalClassifier,
    type LocalClassifierStatus,
} from "./local-classifier.ts";
import { takeLock } from "./lock.ts";
import { Memory } from "./memory.ts";
import type { AgentTeams } from "./extensions/agent-teams.ts";
import type { RunOutcomes } from "./extensions/run-outcomes.ts";
import { modelList } from "./models.ts";
import { readPending as readPendingUpdate } from "./update-state.ts";
import { Updates } from "./updates.ts";
import { pocketPackage, pocketVersion } from "./versions.ts";
import { serverBuild } from "./build.ts";
import { presentedBuild } from "./entry-presentation.ts";
import { compactionReader, type ReserveModel } from "./compaction.ts";
import { configureHttp } from "./net.ts";
import { workspaceScheme } from "./paths.ts";
import { PiSessions } from "./pi-sessions.ts";
import { Hooks } from "./hooks.ts";
import { Inbox } from "./inbox.ts";
import { Pip, PIP_COMPUTERS_EXTENSION, PIP_EXTENSION } from "./pip.ts";
import { setComponentSource } from "./surfaces/components.ts";
import { PendingActions } from "./surfaces/pending.ts";
import type { Surface } from "./surfaces/types.ts";
import { PipCompaction } from "./pip-compact.ts";
import { SessionCompaction } from "./session-compact.ts";
import { RepoWatches } from "./repo-watches.ts";
import { snippet } from "./projection.ts";
import type { PromptTemplate, SkillCommand } from "./prompts.ts";
import { Themes } from "./themes.ts";
import { LimitGate, type LimitTuning } from "./limit-gate.ts";
import { ResumeGate, type ResumeTuning } from "./resume-gate.ts";
import {
    canRefreshUsage,
    parseCodexRateLimitEvent,
    isUsableUsageToken,
    KEY_INSPECTED_USAGE_PROVIDERS,
    UsageRefresher,
    UsageStore,
    type UsageProvider,
    type UsageRefreshResult,
    type UsageSnapshot,
} from "./usage.ts";
import { RouteQuotaStore } from "./route-quota.ts";
import { CacheKeeper } from "./cache-keeper.ts";
import { measureModelStreams } from "./timing.ts";
import { createModelRuntime } from "./pi-only-providers.ts";
import { isExtraCodexAccount } from "./provider-accounts.ts";
import { Providers } from "./providers.ts";
import { CLAUDE_CODE, ClaudeCode, RESTING } from "./claude-code/provider.ts";
import { CustomProviders } from "./custom-providers.ts";
import { type EmbedderMessage, PushStore } from "./push.ts";
import { writeDropInConfig } from "./dropin-config.ts";
import {
    type ExtensionInfo,
    ExtensionLoader,
    linkTypes,
    prepareDropInFolder,
    watchTree,
} from "./reload.ts";
import {
    type Client,
    reportingOf,
    Room,
    ROOM_DOCS,
    type SubagentComputer,
    type SubagentModel,
    subagentView,
} from "./room.ts";
import { whyUnanswered } from "./subagent-runs.ts";
import { Schedules } from "./schedules.ts";
import { CoreSecrets } from "./secrets.ts";
import { SeenLooks } from "./seen.ts";
import { BackgroundTasks } from "./background.ts";
import { SessionCleanup } from "./session-cleanup.ts";
import { WorkerPrograms } from "./worker-programs.ts";
import { WorkerSpace } from "./worker-space.ts";
import { runStartupPurgeIfScheduled } from "./sqlite-purge.ts";
import { openPocketStorage } from "./pocket-storage.ts";
import { Shares } from "./share.ts";
import { ThingHub } from "./thing-hub.ts";
import { Things } from "./things.ts";
import { CommandEnvs, HiddenValues, wrapEnv } from "./hidden.ts";
import { TurnNotes } from "./turn-notes.ts";
import { withQuietLimit } from "./deadline.ts";
import { AppEventBus } from "./app-events.ts";
import { checkValues } from "./extension-points.ts";
import { PublicLinks } from "./public-links.ts";
import { Shell } from "./shell.ts";
import type { ProjectTrust, TrustChoice } from "./skills.ts";
import { Spend } from "./spend.ts";
import { Transcripts } from "./transcripts.ts";
import { TranscriptRecall } from "./transcript-recall.ts";
import { Watches } from "./watches.ts";
import { Workspace } from "./workspace.ts";
import {
    artifactAsset,
    artifactBody,
    artifactBundle,
    artifactOverview,
    type ArtifactOverviewEntry,
} from "./app/artifact-reads.ts";
import { createPocketHost } from "./app/host-factory.ts";
import {
    allowSubagentModel,
    classifierModels,
    extensionExtraFolders,
    extensions,
    extensionSettings,
    GUARD_FILE,
    guardStatus,
    localClassifierStatus,
    type OwnerSettingsAccess,
    reloadExtension,
    removeLocalClassifier,
    setApprovalRule,
    setClassifierModel,
    setDefaultModel,
    setExtensionEnabled,
    setExtensionExtraFolders,
    setExtensionSettings,
    setLimitWaitHours,
    setModelAutoCompactAt,
    setOnboarding,
    setPipCompactAt,
    setSubagentModels,
    setThemeDefault,
    setWorktreeCleanupDelayHours,
    setWorktreeCleanupOnComplete,
    setWorktreesEnabled,
    setupGuardModel,
    setupLocalClassifier,
    themeDefaultStillHere,
} from "./app/owner-settings.ts";
import { SkillsContext } from "./app/skills-context.ts";
import { lstat, realpath } from "node:fs/promises";
import type { Context } from "@earendil-works/chord/context";
import type { Draft } from "@earendil-works/chord/delta";
import { type CommitOptions, configure as configureAgent } from "@earendil-works/pi-durable";
import { withRunnerEdit, withRunnerRead } from "./runner-read.ts";
import { ApprovalMethods, Authenticators } from "./approval-methods.ts";
import { sealChats, watchChatKey } from "./chat-seal.ts";
import { Direct } from "./direct.ts";
import { ProjectChat } from "./project-chat.ts";
import {
    COMPUTER_RIGHTS,
    PERSON_RIGHTS,
    toldRights,
    type ComputerRight,
    type PersonRight,
    type RoleWord,
} from "./rights.ts";
import {
    type AccessMeta,
    DirectIndexDoc,
    type DirectIndexValue,
    type FolderFavorites as FolderFavoritesValue,
    type PinnedSessions as PinnedSessionsValue,
    PinnedSessionsDoc,
    type Turns,
} from "./docs.ts";
import { withReveal } from "./local-browser.ts";
import type { RoleSaid } from "./roles.ts";
import { PinnedSessions } from "./pinned-sessions.ts";
import { idleFiles } from "./keep-warm-store.ts";
import {
    type ExtraPath,
    extraPathsOf,
    MAX_EXTRA_PATHS,
    type RunnerTools,
} from "./runner-link/protocol.ts";
import { ServerTools } from "./server-tools.ts";
import { folderTrust, readProjectTrust, TrustError } from "./skills.ts";
import { KeepWarm } from "./keep-warm.ts";
import { WorkMaps } from "./work-map.ts";
import {
    REMOTE_EXTENSIONS,
    REMOTE_SUBAGENT_WITHOUT,
    Runners,
    SCOPE_CONVERSATION,
} from "./runners.ts";
import { defaultShape, SERVER_SHAPE } from "../../web/computer-shapes.js";
import { AccessPolicy, inFolder, THIS_SERVER } from "./access.ts";
import {
    computersLine,
    OTHER_COMPUTERS_EXTENSIONS,
    requirePlaced,
    switched,
} from "./agent-computers.ts";
import { realFolder } from "./runner-link/folders.ts";
import { FolderRequests } from "./folder-requests.ts";
import { TrustRequests, type TrustWait } from "./trust-requests.ts";
import { checkedContext } from "./admission.ts";
import { type ApprovalView, DAY_MS, FolderApprovals } from "./folder-approvals.ts";
import {
    changedThere,
    type FolderScan,
    knownScan,
    latestScan,
    defaultTrust,
    folderTrustThere,
    pathsFor,
    projectThere,
    readRemoteText,
    saveTrust,
} from "./remote-context.ts";
import { foldersWithTrust, projectsOf, type ProjectsView } from "./projects.ts";

const context = BACKGROUND_CONTEXT;

/** How other devices reach this server, as reported by the launcher (`bin/pi-pocket.js`). */
export type AccessInfo = {
    mode: string;
    label: string;
    /** The address other devices should use, such as a tunnel's public https URL. */
    url?: string;
};

/** How long the server waits, when it stops, for extension modules' cleanups that wait. */
const CLEANUP_LIMIT_MS = 3000;

/**
 * How long the server waits, when it stops, for workspace providers to dispose of the workspaces in use (a sandbox
 * saves its files), before the modules' cleanups. With CLEANUP_LIMIT_MS, it stays inside main.ts's 10 s limit.
 */
const WORKSPACE_CLOSE_LIMIT_MS = 5000;
const BROWSER_EXTENSION = "pocket-browser";

/**
 * The most conversations a tab gets live peeks for at once: the sessions on its screen, and the subagents working
 * there, each row asking for its own as the tiles do.
 */
export const MAX_PEEKS = 20;
/**
 * How a run that failed leaves its messages: the model or its provider answered with an error, no model was there to
 * ask, the run broke, or the server stopped while the model answered and no retry was left (`interrupted`, since Pi
 * Durable 1.5). Stopped (`aborted`), cleared (`reset`), and replaced (`stale`) runs did not fail.
 */
const FAILED_RUN = new Set(["model_error", "no_model", "faulted", "interrupted"]);

/** The session list goes to every tab on each change: these bound what it carries. */
const FAILURE_TEXT = 120;

/** The short failure line the session list and extensions share, or none when the run did not fail. */
function failureText(
    status: string,
    reason: string | undefined,
    detail: unknown,
): string | undefined {
    if (status !== "unanswered" || reason === undefined || !FAILED_RUN.has(reason)) {
        return undefined;
    }

    return whyUnanswered(reason, detail).slice(0, FAILURE_TEXT);
}

const ASK_SUBJECT = 200;
const ASK_REASON = 200;

/** The longest note a viewer writes with a request for access (`requestAccess`): a line or two on a row in People. */
const ACCESS_NOTE_MAX = 200;
const FAILED_AGENTS = 5;

type SessionAsk = {
    id: string;
    conversationId: number;
    tool: string;
    subject: string;
    reason: string;
    requestedBy?: string;
    typedBy?: string;
    form?: true;
    at: number;
    count: number;
};

/** A conversation's subagents document, as far as the app reads it. */
type SubagentsValue = {
    agents?: Record<string, SubagentRecord>;
    outbox?: readonly { name: string }[];
    sending?: { reports: readonly { name: string }[] };
};

type SubagentsOf = { agents: Record<string, SubagentRecord>; reporting: Set<string> };

/** Read the short 7-character git HEAD SHA of `dir` without spawning git (returns undefined outside a git checkout). */
function readGitHeadSync(dir: string): string | undefined {
    try {
        const dotGitPath = join(dir, ".git");
        let gitDir = dotGitPath;
        let commonDir = dotGitPath;

        try {
            const pointer = readFileSync(dotGitPath, "utf8").trim();
            const match = /^gitdir:\s*(.+)$/.exec(pointer);

            if (match !== null) {
                gitDir = resolve(dir, match[1]!.trim());

                try {
                    const common = readFileSync(join(gitDir, "commondir"), "utf8").trim();

                    commonDir = resolve(gitDir, common);
                } catch {
                    commonDir = gitDir;
                }
            }
        } catch {
            // `.git` is a directory, not a file.
        }

        const head = readFileSync(join(gitDir, "HEAD"), "utf8").trim();

        if (head.startsWith("ref:")) {
            const ref = head.slice(4).trim();

            if (!ref.startsWith("refs/") || ref.includes("..")) {
                return undefined;
            }

            const refPath = join(commonDir, ...ref.split("/"));

            try {
                const sha = readFileSync(refPath, "utf8").trim();

                return /^[0-9a-f]{7,64}$/i.test(sha) ? sha.slice(0, 7) : undefined;
            } catch {
                // Packed ref fallback.
                const packed = readFileSync(join(commonDir, "packed-refs"), "utf8");

                for (const line of packed.split(/\r?\n/)) {
                    if (line.endsWith(` ${ref}`)) {
                        const sha = line.split(" ")[0] ?? "";

                        return /^[0-9a-f]{7,64}$/i.test(sha) ? sha.slice(0, 7) : undefined;
                    }
                }

                return undefined;
            }
        }

        return /^[0-9a-f]{7,64}$/i.test(head) ? head.slice(0, 7) : undefined;
    } catch {
        return undefined;
    }
}

export type { ArtifactOverviewEntry } from "./app/artifact-reads.ts";

/** One subagent on the subagents board: the subagents bar's view, the session it works in, and the call it waits on. */
export type SubagentEntry = ReturnType<typeof subagentView> & {
    id: number;
    waiting?: true;
    approval?: { tool: string; subject: string };
};

/** Where a subagent is. Waiting for an approval comes before working: it is working, held up. */
export type SubagentState = "waiting" | "working" | "failed" | "stopped" | "done";

/**
 * An approval to start, copy, move, or link a session into a folder (`approveStart`, `approveFrom`). `check` refuses
 * once what allowed it no longer holds (unchosen, the folder taken back, the source no longer theirs to steer); it runs
 * where the new session is saved (`admission.ts`). `keep` records the approval for the session once it has an id.
 */
export type Approved = {
    check: () => void;
    keep: (session: ConversationId, folder: string) => void;
};

/**
 * This server in the Runners sheet (`thisServer`), as those who manage it see it: the people the owner chose, its saved
 * folders, and its rules. It cannot be unlinked or removed.
 */
export type ServerView = {
    id: typeof THIS_SERVER;
    /** What it is called: the name it was given, or "This server" (`computerTitle`). */
    name: string;
    /** The name it was given (`nameServer`); absent while it is not named. */
    named?: string;
    /** The shape its sessions are marked with, left out when it is this server's default, the square. */
    shape?: string;
    /** Stop asking for an approval of a new session in a folder given to its starter. */
    stopAsking?: true;
    /** Its linker: the owner. */
    createdBy: string;
    /** Its chosen people, each with their role as a page is told it (`access.ts` `said`). */
    users: ({ id: string; name: string; word: RoleWord } & RoleSaid)[];
    /** The folders given to each chosen person here, by person id. */
    given: Record<string, string[]>;
    /** Of those, the folders in which that person sees every session, by person id. */
    sees: Record<string, string[]>;
    /** The given session-visibility grant roots the policy accepts for each person. */
    seen: Record<string, string[]>;
    /** Of those, the ones they see only the sessions made up to a time in: that time, by person id, then by folder. */
    seesUntil: Record<string, Record<string, number>>;
    /** Of those, the ones they see only the sessions made from a time on in: that time, by person id, then by folder. */
    seesFrom: Record<string, Record<string, number>>;
    /**
     * The chosen people who hold each right given one person at a time here (`rights.ts`): `wheel`, to take the wheel
     * from a driver (`access.ts` `overridesTurns`); `allows`, to allow a call their own message led to (`allowsOwn`).
     */
    rights: Record<ComputerRight, string[]>;
    /** The rights whoever is told this may give or take here. */
    gives: ComputerRight[];
    /** Whoever is told this is in charge of it. */
    inCharge: true;
    /** The people in charge of it by Manage this computer, by id. */
    managers: string[];
    /** The folder on this machine for its sessions' browser downloads, when one was named; else its temporary one. */
    downloads?: string;
};

export function subagentState(entry: SubagentEntry): SubagentState {
    if (entry.waiting === true) {
        return "waiting";
    }

    if (entry.busy) {
        return "working";
    }

    return entry.stopped === true ? "stopped" : entry.failed === true ? "failed" : "done";
}

/**
 * On the subagents board, a session's finished subagents (done, stopped, or failed and dealt with) past this many, the
 * oldest, are left out: the session list counts them, and the board says how many more there are. Those that work,
 * wait, failed with nobody dealing with it yet, or have a report on its way always show.
 */
const BOARD_FINISHED = 24;

/** How long the Access sheet's grid waits for the folders on a runner to be read again, before it goes by the last reading. */
const SCAN_WAIT_MS = 3000;

/** With "Tasks expire with the session" on: how long a session's tasks run on after its approval ends. */
const TASK_GRACE_MS = 7 * 86_400_000;

/**
 * What a linked computer is called for someone who sees a session there but is not told of it (`computerFor`): inside a
 * sentence, and where it stands alone or starts one.
 */
export const ANOTHER_COMPUTER = {
    inSentence: "another computer",
    name: "Another computer",
} as const;

/** A session's subagents as the board gets them: all but its oldest finished ones past `BOARD_FINISHED`. */
function forBoard(entries: readonly SubagentEntry[]): SubagentEntry[] {
    const finished = (entry: SubagentEntry) =>
        entry.reporting !== true &&
        (["done", "stopped"].includes(subagentState(entry)) ||
            (subagentState(entry) === "failed" && entry.dealt === true));
    const done = entries.filter(finished);

    if (done.length <= BOARD_FINISHED) {
        return [...entries];
    }

    const when = (entry: SubagentEntry) => entry.answeredAt ?? entry.askedAt ?? 0;
    const kept = new Set(done.sort((a, b) => when(b) - when(a)).slice(0, BOARD_FINISHED));

    return entries.filter((entry) => !finished(entry) || kept.has(entry));
}

/**
 * How many of a session's subagents are in each state, without the empty ones, and how many of those that failed a
 * person dealt with (`dealt`): the rest need someone. Undefined for none at all.
 */
function countSubagents(
    entries: readonly SubagentEntry[],
): (Partial<Record<SubagentState, number>> & { dealt?: number }) | undefined {
    if (entries.length === 0) {
        return undefined;
    }

    const counts: Partial<Record<SubagentState, number>> & { dealt?: number } = {};

    for (const entry of entries) {
        const state = subagentState(entry);

        counts[state] = (counts[state] ?? 0) + 1;

        if (state === "failed" && entry.dealt === true) {
            counts.dealt = (counts.dealt ?? 0) + 1;
        }
    }

    return counts;
}

function failedSubagents(
    entries: readonly SubagentEntry[],
): { name: string; conversationId: number; at: number }[] {
    return entries
        .filter((entry) => subagentState(entry) === "failed" && entry.dealt !== true)
        .sort((a, b) => (b.answeredAt ?? 0) - (a.answeredAt ?? 0))
        .slice(0, FAILED_AGENTS)
        .map((entry) => ({
            name: entry.name,
            conversationId: Number(entry.conversationId),
            at: entry.answeredAt ?? 0,
        }));
}

/** Copy only what access reads, including when `meta` is a transaction draft. */
function accessOf(meta: AccessMeta): AccessMeta {
    const { cwd, createdAt, runner, createdBy, sharedWith, sharedBy, pip, worktree } = meta;
    const copy: AccessMeta = { cwd, createdAt };

    if (runner !== undefined) {
        copy.runner = runner;
    }

    if (createdBy !== undefined) {
        copy.createdBy = createdBy;
    }

    if (sharedWith !== undefined) {
        copy.sharedWith = [...sharedWith];
    }

    if (sharedBy !== undefined) {
        copy.sharedBy = { ...sharedBy };
    }

    if (pip !== undefined) {
        copy.pip = pip;
    }

    if (worktree !== undefined) {
        const { path, branch, source } = worktree;

        copy.worktree = { path, branch, source };
    }

    return copy;
}

type SessionsDraft = Draft<ReturnType<typeof SessionsDoc.definition.initial>>;

type Scope = {
    sessions?: SessionsDraft;
    sessionsView?: Promise<SessionsDraft>;
    touched: Set<string>;
    all: boolean;
    turns: Map<string, Draft<Turns>>;
};

/** Record which items the caller could have changed, without wrapping the item drafts themselves. */
function recordSessions(draft: SessionsDraft, scope: Scope): SessionsDraft {
    const touch = (key: string | symbol): void => {
        if (typeof key === "string") {
            scope.touched.add(key);
        }
    };

    const wrap = (items: SessionsDraft["items"]) =>
        new Proxy(items, {
            get(target, key) {
                touch(key);

                return Reflect.get(target, key);
            },
            set(target, key, value) {
                touch(key);

                return Reflect.set(target, key, value);
            },
            deleteProperty(target, key) {
                touch(key);

                return Reflect.deleteProperty(target, key);
            },
            ownKeys(target) {
                scope.all = true;

                return Reflect.ownKeys(target);
            },
        });
    let items: SessionsDraft["items"] | undefined;

    return new Proxy(draft, {
        get(target, key) {
            return key === "items" ? (items ??= wrap(target.items)) : Reflect.get(target, key);
        },
        set(target, key, value) {
            if (key === "items") {
                scope.all = true;
                // On the next read the view must use the replacement as its target.
                items = undefined;
            }

            return Reflect.set(target, key, value);
        },
    });
}

export interface OpenOptions {
    dataDir: string;
    defaultCwd: string;
    worktreesDir?: string;
    supervised: boolean;
    log?: (line: string) => void;
    rotateOwnerToken?: boolean;
    /** Tests register scripted providers here. */
    configureModels?: (models: ModelRuntime) => void;
    /** Tests shorten the limit gate's waits (`limit-gate.ts`). */
    limits?: Partial<LimitTuning>;
    /** Tests change how many runs go on at once after a restart, and for how long (`resume-gate.ts`). */
    resume?: Partial<ResumeTuning>;
    /** Tests inject a fetch for on-demand subscription usage refreshes (`usage.ts`). */
    usageFetch?: typeof fetch;
    worktreeFsOps?: WorktreeStorageFsOps;
    worktreeCompletionGraceMs?: number;
    /** The clock durable work runs by, such as scheduled messages. Tests move it ahead. */
    now?: () => number;
    /** How often to look whether the clock jumped ahead, in milliseconds (`watchClock`). Tests make it short. */
    clockCheckMs?: number;
    /** The browser to run for the Browser panel and tool; null for none. Undefined finds one on this machine. */
    browser?: string | null;
    /** The home folder, whose `.agents/skills/` every session has. Undefined is Pi's: `$HOME`. Tests use their own. */
    home?: string;
    /** Restart the server, as Menu → Restart server does (`main.ts`); undefined where nothing can (tests). */
    restart?: () => void;
    /** Where Pi Pocket's own code is, for its updates; tests give a checkout of their own. */
    appRoot?: string;
    /** How this server checks git and GitHub (`server-tools.ts`); tests give their own answer. */
    checkTools?: () => Promise<RunnerTools>;
}

/**
 * What a hello tells a person of what they may do (`PocketApp` `#rightsOf`). `rights`: each right given one person at
 * a time (`rights.ts`): whether they hold a person's right, and the computers where they hold a computer's.
 */
type Rights = {
    mayStart: boolean;
    mayInvite: boolean;
    /** Are their pinned sessions kept here for all their devices (`access.ts` `syncsPins`). */
    syncsPins: boolean;
    /** Do they see everyone in People (`access.ts` `seesEveryone`); a viewer sees who they meet. */
    seesEveryone: boolean;
    /** Do they reach this machine itself, outside any session (`access.ts` `reachesMachine`). */
    reachesMachine: boolean;
    /**
     * May they work in this server's default folder (`access.ts` `mayUseFolder`): a hello names that folder
     * (`server.defaultCwd`) only then. Here so that a change of it sends a new hello (`accessChanged`).
     */
    usesDefaultFolder: boolean;
    /** The computers they are in charge of (`access.ts` `inCharge`): there they decide which projects Pi trusts. */
    inCharge: string[];
    rights: Record<PersonRight, boolean> & Record<ComputerRight, string[]>;
};

/** What a right's switch offers whoever may change it (`access.ts` `offer`). */
type Offer = "open" | "lacking" | "with";

/** Why a session whose worktree went takes no work, and where its work is. */
const releasedMessage = ({ branch, saved = [], branchWork }: WorktreeReleaseRecord) =>
    `This session's folder is gone: this worker's worktree was released after completion${
        branchWork === "gone"
            ? ""
            : ` (its work is on ${saved.length === 0 ? `the branch ${branch}` : saved.join(" and ")})`
    }. Start a new session or worker to continue.`;

/** How long the start waits for folders outside Pi Pocket's own. */
const START_LOOK_MS = 3000;

export class PocketApp {
    readonly config: ConfigStore;

    /** Each person's own authenticator app, and the ways to approve with it (`approval-methods.ts`). */
    readonly authenticators: Authenticators;

    readonly approvalMethods: ApprovalMethods;

    /** Who may use which computer, folder, and session (`access.ts`): every access check asks it. */
    readonly policy: AccessPolicy;

    /** New folders on this server waiting for an approval (`folder-requests.ts`). */
    readonly folderRequests: FolderRequests;

    /** Projects that wait for who is in charge of their computer to trust them (`trust-requests.ts`). */
    readonly trustRequests: TrustRequests;

    /** Approvals of folders and shared sessions, for every computer (`folder-approvals.ts`). */
    readonly folderApprovals: FolderApprovals;

    /** Other computers that run sessions' tools (`runners.ts`): their links, keys, and environments. */
    readonly runners: Runners;
    /** Push subscriptions and their keys; undefined until the server opened. */
    pushStore: PushStore | undefined;
    readonly approvals = new Approvals(
        (id) => this.attribution.requesterOf(id),
        (id, by) => this.steeringUser(id, by) !== undefined,
    );
    readonly guard: LancetGuard;
    readonly localClassifier: LocalClassifier;
    readonly dataDir: string;
    /** The data directory this server opened. Do not authorize or collect uploads under a replacement link. */
    readonly canonicalDataDir: string;
    readonly managedStorage: ManagedStorage;
    readonly defaultCwd: string;
    /** `defaultCwd` as its real path, which the policy judges a folder by: read again for each hello (`hello`). */
    #realDefault: string;
    readonly worktreesDir: string | undefined;
    readonly worktreeSpaceLedger = new WorktreeSpaceLedger();
    readonly worktreeFsOps: WorktreeStorageFsOps | undefined;
    readonly worktreeCompletionGraceMs: number | undefined;
    readonly supervised: boolean;
    readonly startedAt = Date.now();
    readonly #code = serverBuild();

    /**
     * This server's code (`serverBuild`) and how its modules present inputs: sessions a tab keeps, in its memory or on
     * the device, are good for a server of the same build, so they last across a restart but not across new code.
     */
    get build(): string {
        return presentedBuild(this.#code, this.webs.presentations());
    }
    /** Set by the launcher over IPC; undefined when the server runs on its own. */
    access: AccessInfo | undefined;
    harness!: Harness;
    models!: ModelRuntime;
    settings!: SettingsManager;
    loader!: ExtensionLoader;
    /** Whether a change of the modules that send their extensions to PiP tunes each PiP now: once the harness opened. */
    #pipTuned = false;
    readonly commands = new Commands(this);
    readonly extensionCommands = new ExtensionCommands(this);
    readonly linkedSessions = new LinkedSessions(this);
    readonly extensionSessions = new ExtensionSessions(this);
    readonly extensionCompaction = new ExtensionCompaction(this);
    readonly collab = new Collab(this);

    /** Chat between two people, on a person's page in People. */
    readonly direct = new Direct(this);

    readonly projectChat = new ProjectChat(this);
    readonly alerts = new Alerts(this);
    /** Surface actions recorded but not yet delivered to their session (`surfaces/pending.ts`). */
    readonly surfacePending = new PendingActions(this);
    readonly providers = new Providers(this);
    /** OpenAI-compatible endpoints the owner adds in the Providers sheet, kept in Pi's `models.json`. */
    readonly customProviders = new CustomProviders(this);
    /** Model requests that hit a limit wait for it to clear, then go on (`limit-gate.ts`). */
    readonly limits: LimitGate;
    /** After a restart, the runs it cut off go on a few at a time (`resume-gate.ts`). */
    readonly resumes: ResumeGate;
    /** What each provider's last response said about its limits (`usage.ts`); only who manages this server sees it. */
    readonly usage: UsageStore;
    /** What each model's last response said, bound to the route it went on (`route-quota.ts`); in memory only. */
    readonly routeQuota = new RouteQuotaStore();
    /** On-demand usage refresher with per-provider cooldowns (`usage.ts`). */
    readonly usageRefresher: UsageRefresher;
    /** Cached key eligibility for providers whose API-key prefix decides refreshability (e.g. MiniMax). */
    readonly #usageKeyEligible = new Map<string, boolean>();
    /** Keeps the prompt cache warm while a run waits on a tool call, and with keep warm once it ends (`cache-keeper.ts`). */
    readonly cacheKeeper: CacheKeeper;
    readonly schedules = new Schedules(this);
    /** Commands Pi runs in the background, watched until they end (`background.ts`). */
    readonly background = new BackgroundTasks(this);
    readonly goals = new Goals(this);
    readonly shell = new Shell(this);
    readonly spend = new Spend(this);

    /** The server's keep-warm settings and each session's choice (`keep-warm.ts`). */
    readonly keepWarm = new KeepWarm({
        requireManagesServer: (user) => this.policy.requireManagesServer(user),
        settings: () => this.config.keepWarm,
        saveSettings: (next) => {
            this.config.keepWarm = next;
        },
        sessionMeta: (id) => this.sessionMeta(id),
        rootOf: (id) => this.rootOf(id),
        model: (provider, id) => this.models.getModel(provider, id),
        models: () => [...this.models.getModels()],
        availableModels: () => [...this.models.getAvailableSnapshot()],
        keeper: {
            idleSummary: () => this.cacheKeeper.idleSummary(),
            idleStatus: (id) => this.cacheKeeper.idleStatus(id),
        },
        settingsChanged: () => this.keepWarmSettingsChanged(),
    });
    /** Who Pi works for in each conversation, and who wrote and queued each message. */
    readonly attribution = new Attribution(this);
    /** The conversation's folder: files, the viewer, changes, and uploads. */
    readonly workspace = new Workspace(this);
    /** The conversation's stored history, as people read it. */
    readonly transcripts = new Transcripts(this);
    /** Authorized current-session pre-compaction recall and compaction source verification (`transcript-recall.ts`). */
    readonly transcriptRecall = new TranscriptRecall(this);

    /** Which sessions worked in which git worktrees on this server, for the Work map board (`work-map.ts`). */
    readonly workMaps = new WorkMaps(this);
    /** Pi's sessions from the terminal, to list, preview, and continue. */
    readonly piSessions = new PiSessions(this);
    /** PiP, the owner's assistant: its conversation, what its tools do, and the follows that report to it. */
    readonly pip = new Pip(this);
    /** Assistant mode's turns: a request to PiP and its answer, as the server knows them. */
    readonly assistantTurns = new AssistantTurns(this);
    /** PiP's context kept small: compacted sooner than a session's, with summaries of its own (`pip-compact.ts`). */
    readonly pipCompaction = new PipCompaction(this);
    /** Ordinary sessions' compactions: bounded, tail-preserving, tool-labeled serialization (`session-compact.ts`). */
    readonly sessionCompaction = new SessionCompaction(this);
    /** Sessions' watches of their pull requests (`watches.ts`). */
    readonly watches = new Watches(this);
    /** PiP's standing orders on GitHub repositories: what happens there goes to PiP or a session (`repo-watches.ts`). */
    readonly repoWatches = new RepoWatches(this);
    /** Webhooks: addresses other services post to, each a message to a session or PiP (`hooks.ts`). */
    readonly hooks = new Hooks(this);
    /** Outside data delivered to a session as a person's message: webhooks, and extensions (`inbox.ts`). */
    readonly inbox = new Inbox(this);
    /** Lessons Pi keeps across sessions, for a project or everywhere. */
    readonly memory = new Memory(this);
    /** Each person's favorite working folders, shared by their devices. */
    readonly folderFavorites = new FolderFavorites(this);
    readonly workspaceNames = new WorkspaceNames(this);
    readonly widgetLayouts = new WidgetLayouts(this);
    readonly widgetWatch = new WidgetWatch(this);
    /** What a widget may read of a person's agents, when they allow it (`pi.live`, `widget-live.ts`). */
    readonly widgetLive = new WidgetLive(this);

    /** Each person's pinned sessions, for the browsers where they turned syncing on. */
    readonly pinnedSessions = new PinnedSessions(this);
    /** When each person last looked at each session, shared by their devices, in memory (`seen.ts`). */
    readonly seen = new SeenLooks(this);
    /** Artifacts published to anyone with their address (`share.ts`), which needs no sign-in. */
    readonly shares = new Shares(this);
    readonly thingHub = new ThingHub(this);
    readonly things: Things = new Things(this, this.thingHub);
    readonly sessionCleanup = new SessionCleanup(this);
    /** Every change of who has what, and the hand-overs that follow (`access-changes.ts`). */
    readonly accessChanges = new AccessChanges(this);
    /** The scratch folders of workers (`worker-space.ts`). */
    readonly workerSpace = new WorkerSpace(this);
    /** The programs that workers left running (`worker-programs.ts`). */
    readonly workerPrograms = new WorkerPrograms(this);
    /** Extension modules' pages for anyone with the address (`public-links.ts`), which need no sign-in. */
    readonly publicLinks = new PublicLinks(this);
    /** What happens in the app, for extensions (`app-events.ts`, `host.on`). */
    readonly events = new AppEventBus((line) => this.#log(line));
    /** Values extensions hide from what commands and tools give back (`hidden.ts`, `host.hide`). */
    readonly hidden = new HiddenValues((id) =>
        Number(this.rootOf(id as unknown as ConversationId)),
    );
    /** What extensions add to the environment of each command (`hidden.ts`, `host.commandEnv`). */
    readonly commandEnvs = new CommandEnvs((line) => this.#log(line));
    readonly turnNotes = new TurnNotes(this);
    /** Other people's drop-ins, from a reviewed index: found, installed off, read, updated, removed (`gallery.ts`). */
    readonly gallery = new Gallery(this);
    /** Updates of Pi Pocket itself: the newest release, and updating to it (`updates.ts`). */
    readonly updates: Updates;
    /** Theme folders: the app's look and layout, built in and the owner's (`themes.ts`). */
    readonly themes: Themes;
    /** Each conversation's browser page, which Pi and the people in the conversation share. */
    readonly browsers: Browsers;

    /** Whether git and GitHub are ready on this server, checked when This server's page asks. */
    readonly serverTools: ServerTools;
    /** What extension modules add to the app: their routes, browser modules, and events (`extension-web.ts`). */
    readonly webs: ExtensionWebs;
    /** Core's own secrets: hidden in every session, and kept from Pi by Lancet Guard (`secrets.ts`). */
    readonly secrets: CoreSecrets;
    #websTimer: NodeJS.Timeout | undefined;
    /** Whose tabs the next `hello` for browser modules goes to: those who may use any of these. */
    readonly #websFor = new Map<string | undefined, Set<WebAccess>>();
    /** Whether everyone's tabs must hear `hello` again, for a change to the modules' commands. */
    #websAll = false;
    readonly #clients = new Set<Client>();
    #accessEpoch = 0;
    readonly #rooms = new Map<ConversationId, Promise<Room>>();
    /** The person's own Claude Code, whose plan's models Pi can use (`claude-code/provider.ts`). */
    readonly claudeCode: ClaudeCode;
    /** The process of each agent at work (`agent-process.ts`). */
    readonly agentProcesses: AgentProcesses;
    readonly #workspaceProviders = new Map<
        string,
        { token: symbol; provider: WorkspaceProvider }[]
    >();
    readonly #busy = new Map<ConversationId, NonNullable<LiveState["run"]>["taskId"]>();

    /** Copies of attached files on their way to a session's computer (`uploadsCopied`), by conversation. */
    readonly #uploads = new Map<ConversationId, Promise<void>>();
    /** When each conversation's last run ended, since this server started: peek tiles show sessions done since a look. */
    readonly #endedAt = new Map<ConversationId, number>();
    /**
     * For each conversation, its last run's end: the time `#endedAt` got, and the submissions settled in the commit that
     * ended it. Assistant mode marks PiP's answers seen up to that time only for a turn in that list.
     */
    readonly #endedBy = new Map<ConversationId, { at: number; settled: ReadonlySet<number> }>();
    /**
     * Conversations whose last run ended because the model or provider failed (not stopped by someone), since this
     * server started: the session list marks them until their next run starts.
     */
    readonly #failed = new Map<ConversationId, string>();
    /** The newest stop cause recorded in each session (`RunFailureDoc.stop`), before the stop it names. */
    readonly #stopping = new Map<ConversationId, RunStop>();
    /** Why each session's last run was stopped, when Pi Pocket knows: until its next run. */
    readonly #stopped = new Map<ConversationId, RunStop>();
    /** How many commands each session runs in the background now (`background.ts`): the list and status line show it. */
    readonly #background = new Map<ConversationId, number>();
    /** When each busy conversation's run started: its first entry's time, so a restart keeps it. The Team bar shows it. */
    readonly #runAt = new Map<ConversationId, number>();
    /** The first entry of each busy conversation's run whose time `#runAt` holds, or is being read. */
    readonly #runFirst = new Map<ConversationId, EntryId>();
    /** The oldest card Pi waits on in each conversation (an open `ui` surface with a wait): it needs a person. */
    readonly #cards = new Map<ConversationId, { title: string; at: number }>();
    /** How many messages wait in each conversation's queue, for a lead's Team bar. */
    readonly #inbox = new Map<ConversationId, number>();
    /** Volatile live step reported by `team step` (kept in memory and cleared on run end, zero `SessionsDoc` writes). */
    readonly #steps = new Map<ConversationId, NonNullable<SessionMeta["step"]>>();
    readonly #agents = new Map<ConversationId, AgentState>();

    /** The newest chat message (not activity) of each conversation, for unread dots in the session list. */
    readonly #lastChat = new Map<string, { at: number; userId: string }>();

    /**
     * Take turns of each session read so far, by its root: kept by every commit that changes it, so the check where a
     * save happens (`recheck`) needs no read.
     */
    readonly #turns = new Map<string, { on: boolean; driver?: string }>();
    /** Subagent conversation → the conversation that spawned it. */
    readonly #parents = new Map<ConversationId, ConversationId>();
    /** Subagent conversation → where it runs, when its spawn placed it apart from its session (`SubagentRecord.place`). */
    readonly #placed = new Map<ConversationId, SubagentPlace>();
    /** Each conversation's subagents, and those with a report on its way to it: for the board and the session list. */
    readonly #subagents = new Map<ConversationId, SubagentsOf>();
    /** Subagent conversation id → its name and stall state, kept in sync with `#subagents` for O(1) board lookups. */
    readonly #subagentMeta = new Map<
        ConversationId,
        { name: string; stall?: { since: number; told?: boolean } }
    >();
    /** Linked-session parent id → direct child session ids, kept in sync with `#sessions` for O(team) family lookups. */
    readonly #linkedChildren = new Map<number, Set<number>>();
    #sessions: Record<string, SessionMeta> = {};
    /** Removed conversations and the only background folders their watches or sweeper may still use. */
    #removed = new Map<string, ManagedFolderProof | undefined>();
    /** The session each removed session was forked from: a live fork still reads its uploads through it. */
    #removedForks = new Map<string, SessionMeta["forkedFrom"]>();
    #sessionsTimer: NodeJS.Timeout | undefined;

    /** Changes made on the commit line, for the second pass of `recheck` only. */
    readonly #lineSessions = new Map<string, { meta: AccessMeta | null; token: object }>();

    readonly #lineTurns = new Map<
        string,
        { turns: { on: boolean; driver?: string }; token: object }
    >();

    readonly #scopes = new WeakMap<Tx, Scope>();

    #atSave = false;

    #accountExpiryTimer: NodeJS.Timeout | undefined;

    #expiringAccounts: Promise<number | void> | undefined;
    #usageTimer: NodeJS.Timeout | undefined;
    #pipTuneTimer: NodeJS.Timeout | undefined;
    #seenPruneTimer: NodeJS.Timeout | undefined;
    #clockTimer: NodeJS.Timeout | undefined;
    readonly #clockCheckMs: number;
    /** The harness clock's time of the earliest sleep not yet due, and the timer that resumes the harness then. */
    #wakeAt: number | undefined;
    #wakeTimer: NodeJS.Timeout | undefined;
    /** Whether startup resumed the harness: before, no wake resumes it (`#armWake`). */
    #resumed = false;
    #moveUpTimer: NodeJS.Timeout | undefined;
    readonly #pendingMoveUp = new Map<ConversationId, number>();
    /** Installed extensions. The harness selects the defaults; PiP keeps its own explicit list. */
    #registry: Registry | undefined;
    #unsubscribeCommits: (() => void) | undefined;
    /** The stop of revoked work that runs now, or the last one: the next waits for it (`accessChanged`). */
    #revoking: Promise<void> = Promise.resolve();
    #unsetComponents: (() => void) | undefined;
    #unsubscribeRunEnds: (() => void) | undefined;
    #unsubscribeApprovals: (() => void) | undefined;
    #unsubscribeBrowsers: (() => void) | undefined;
    #lockFile: string;
    #releaseLock: (() => void) | undefined;
    #db: NodeSqliteDatabase | undefined;
    #dbPath: string | undefined;
    #storage: Storage | undefined;
    #openingStorage: Storage | undefined;
    #restoredThrough = 0;
    #closing: Promise<void> | undefined;

    /** A pending `#tuneRemote` after extensions changed (`#tuneRemoteSoon`). */
    #tuneTimer: NodeJS.Timeout | undefined;
    readonly #log: (line: string) => void;
    readonly #configureModels: ((models: ModelRuntime) => void) | undefined;
    /** Request shapers from the extension modules the owner turned on (`host.shapeModelRequests`). */
    readonly #shapers: ModelRequestShaper[] = [];
    /** What the owner-settings endpoints (`app/owner-settings.ts`) need of this app's private state. */
    readonly #owner: OwnerSettingsAccess = {
        refreshClients: (to) => this.#refreshClients(to),
        log: (line) => this.#log(line),
    };
    /** Known models cached briefly for Pi Durable's frequent settings reads (`#harnessSettings`). */
    #modelCache:
        { models: readonly ReserveModel[]; providers: readonly unknown[]; at: number } | undefined;
    /** Short git HEAD commit of `APP_ROOT` captured at server boot, for live `restart needed` runtime facts. */
    readonly #bootHead: string | undefined;
    /**
     * Each provider's registrations by extension modules (`host.registerModelProvider`), newest last: the newest is in
     * Pi's runtime, and removing it puts back the one before.
     */
    readonly #modelProviders = new Map<string, { token: symbol; config: ProviderConfig }[]>();
    readonly #appRoot: string;
    readonly home: string;
    /** The clock durable work runs by. */
    readonly now: () => number;

    private constructor(options: OpenOptions) {
        this.#configureModels = options.configureModels;
        this.#appRoot = options.appRoot ?? APP_ROOT;
        this.#bootHead = readGitHeadSync(this.#appRoot);
        this.home = options.home ?? (process.env.HOME || homedir());
        this.now = options.now ?? Date.now;
        this.#clockCheckMs = options.clockCheckMs ?? 30_000;
        this.dataDir = options.dataDir;
        this.defaultCwd = options.defaultCwd;
        this.#realDefault = options.defaultCwd;
        const rawWorktreesDir = options.worktreesDir?.trim();

        this.worktreesDir =
            rawWorktreesDir === undefined || rawWorktreesDir === ""
                ? undefined
                : workspaceScheme(rawWorktreesDir) !== undefined || rawWorktreesDir.includes("\0")
                  ? rawWorktreesDir
                  : resolve(rawWorktreesDir);
        this.worktreeFsOps = options.worktreeFsOps;
        this.worktreeCompletionGraceMs = options.worktreeCompletionGraceMs;
        this.supervised = options.supervised;
        this.updates = new Updates({
            appRoot: this.#appRoot,
            version: pocketVersion(),
            supervised: options.supervised && options.restart !== undefined,
            // The launcher says so when it goes back to the version before a new one that does not start.
            rollback: process.env.PI_POCKET_ROLLBACK === "1",
            npmRollback: process.env.PI_POCKET_NPM_ROLLBACK === "1",
            restart: () => options.restart?.(),
            quiesce: (paused) => this.pauseReloads(paused),
            // An npm update renames the live package while this server runs: its own watchers must let go of it first.
            closeOwnWatchers: (closed) => this.closeOwnWatchers(closed),
            busy: () => this.#busy.size,
            log: (line) => this.#log(line),
            // Releases from somewhere else: a fork's, or a copy of Pi Pocket's repository to try updates on.
            ...(process.env.PI_POCKET_UPDATES_REPO
                ? { repository: process.env.PI_POCKET_UPDATES_REPO }
                : {}),
        });
        this.config = new ConfigStore(options.dataDir);
        this.managedStorage = new ManagedStorage(options.dataDir);
        this.canonicalDataDir = this.managedStorage.canonicalDataDir;
        this.authenticators = new Authenticators(this.config.authenticators, {
            now: () => this.now(),
            locked: (lockout) => this.alerts.lockout(lockout),
        });
        this.approvalMethods = new ApprovalMethods(this.authenticators);
        this.folderApprovals = new FolderApprovals(this.config, {
            now: () => this.now(),
            changed: () => this.#approvalsChanged(),
            // The approval is the session's: renewed by one request, from its row, or by who is in charge using it,
            // everyone else waiting to renew it goes on too.
            approved: (approval) =>
                this.folderRequests.renewed(approval.session, {
                    method: approval.method,
                    by: approval.by,
                }),
        });
        this.policy = this.#makePolicy();
        this.folderRequests = new FolderRequests({
            methods: this.approvalMethods,
            person: (id) => this.config.userById(id),
            hasCode: (id) => this.authenticators.linked(id),
            inCharge: (person, computer) => this.policy.inCharge(person, computer),
            called: (person, computer) => this.computerFor(person, computer),
            changed: () => this.#folderRequestsChanged(),
            asked: (request) =>
                this.alerts.folderRequest(
                    request,
                    request.session === undefined
                        ? this.policy.inChargePeople(request.computer)
                        : this.policy.inChargePeopleOf(request.session),
                    request.computer === THIS_SERVER ? undefined : request.computerName,
                ),
            now: () => this.now(),
        });
        this.trustRequests = new TrustRequests({
            person: (id) => this.config.userById(id),
            inCharge: (person, computer) => this.policy.inCharge(person, computer),
            changed: () => this.#trustRequestsChanged(),
            asked: (request) =>
                this.alerts.trustRequest(
                    request,
                    this.policy.inChargePeopleOf(request.session),
                    request.computer === THIS_SERVER ? undefined : request.computerName,
                ),
        });

        this.agentProcesses = new AgentProcesses(this.canonicalDataDir, (line) => this.#log(line));
        this.claudeCode = new ClaudeCode({
            dir: join(this.canonicalDataDir, "claude-code"),
            placeOf: async (sessionId) => {
                const conversation = await this.#conversationOfSession(sessionId);

                if (conversation === undefined) {
                    return undefined;
                }

                const cwd = this.cwdOf(conversation as ConversationId);

                return {
                    conversation,
                    cwd: this.workspaceScheme(cwd) === undefined ? cwd : undefined,
                };
            },
            working: (conversation) => this.isBusy(conversation as unknown as ConversationId),
            // The setting of `extensions/claude-code.ts`.
            resting: () => Number(this.config.extensionSettings(CLAUDE_CODE).resting ?? RESTING),
        });
        this.events.on("run.ended", ({ conversationId, session, outcome }) => {
            // A subagent that answered seldom gets more to do.
            if (outcome === "aborted" || conversationId !== session) {
                this.claudeCode.end((id) => id === conversationId);
            }
        });
        this.events.on("session.archived", ({ conversationId, archived }) => {
            if (archived) {
                this.endClaudeCode(conversationId);
            }
        });
        this.events.on("session.removed", ({ conversationId }) =>
            this.endClaudeCode(conversationId),
        );
        this.agentProcesses.onCommand = (...said) => this.workerPrograms.heard(...said);
        this.commandEnvs.add((run) => this.workerSpace.env(run));
        this.#lockFile = join(options.dataDir, "harness.lock");
        this.#log = options.log ?? ((line) => console.log(line));
        this.runners = new Runners({
            config: this.config,
            log: (line) => this.#log(line),
            onChange: () => this.#runnersChanged(),
            mayList: (id, user) => this.policy.lists(user, id),
            mayManage: (id, user) => this.policy.mayManage(user, id),
            mayGiveRight: (id, user, right) => this.policy.mayGiveRight(user, id, right),
            mayUnlink: (id, user) => this.policy.mayUnlink(user, id),
            mayStart: (id, user) => this.policy.mayStart(user, id),
            mayUse: (id, user) => this.policy.mayUse(user, id),
            seenRoots: (id, person) => this.policy.seenRoots({ id: person }, id),
            blocked: (id) => this.policy.blocked(id),
            managers: (id) => this.#managersOf(id),
            mayLink: (by, runner) =>
                runner === undefined
                    ? this.policy.mayLink({ id: by })
                    : this.policy.mayRelink({ id: by }, runner),
            mayRelink: (id, user) => this.policy.mayRelink(user, id),
        });
        this.cacheKeeper = new CacheKeeper({
            log: (line) => this.#log(line),
            conversationOf: (sessionId) => this.#conversationOfSession(sessionId),
            isRunning: (conversationId) => this.#busy.has(conversationId as ConversationId),
            accountFor: (conversationId) => {
                const id = conversationId as ConversationId;
                const payer = this.spend.payer(id);

                return {
                    // A tool wait warms only while its run goes on; keep warm, only once it has ended.
                    check: (idle) => {
                        const person = this.config.userById(payer);

                        if (person === undefined || idle === this.#busy.has(id)) {
                            return false;
                        }

                        try {
                            this.spend.check(person, id);

                            return true;
                        } catch {
                            return false;
                        }
                    },
                    recordUsage: (message) => this.spend.recordModelUsage(id, payer, message),
                };
            },
            idlePolicy: (conversationId) => this.keepWarm.policy(conversationId),
            warmable: (conversationId) => this.keepWarm.warmable(conversationId),
            modelFacts: (spec, tier) => this.keepWarm.facts(spec, tier),
            modelOf: (provider, modelId) => this.models?.getModel(provider, modelId),
            store: idleFiles(join(options.dataDir, "keep-warm"), (line) => this.#log(line)),
            changed: (conversationId) => this.#keepWarmChanged(conversationId as ConversationId),
        });
        this.usage = new UsageStore({
            changed: () => this.#usageChanged(),
            file: join(options.dataDir, "provider-usage.json"),
            log: (line) => this.#log(line),
        });
        this.usageRefresher = new UsageRefresher({
            store: this.usage,
            getToken: async (providerId, signal) => {
                const kind: UsageProvider["kind"] = this.models.isUsingOAuth(providerId)
                    ? "subscription"
                    : "key";

                if (!canRefreshUsage(providerId, kind)) {
                    return undefined;
                }

                const resolved = await this.models.getAuth(providerId, { signal });

                if (
                    kind === "subscription" &&
                    !canRefreshUsage(providerId, "key") &&
                    resolved?.source !== undefined &&
                    resolved.source !== "OAuth"
                ) {
                    return undefined;
                }

                const key = resolved?.auth.apiKey;

                return isUsableUsageToken(providerId, key) ? key : undefined;
            },
            ...(options.usageFetch === undefined ? {} : { fetch: options.usageFetch }),
        });
        this.limits = new LimitGate({
            accounts: (model) => this.providers.accountRoutes(model),
            withAccountToken: (model, key, run) =>
                this.providers.requestAuth.withToken(model, key, run),
            seen: (provider, facts) => this.usage.record(provider, facts),
            sending: (model, url, headers) => {
                const epoch = this.providers.signInEpoch(model.provider);
                const binding = this.routeQuota.binding(
                    model.provider,
                    model.api,
                    url,
                    headers,
                    this.models.isUsingOAuth(model.provider) ? epoch : undefined,
                );

                return binding === undefined
                    ? undefined
                    : (facts) => {
                          // Signed in or out meanwhile: the numbers are about the account that is gone.
                          if (this.providers.signInEpoch(model.provider) === epoch) {
                              this.routeQuota.record(model.provider, model.id, binding, facts);
                          }
                      };
            },
            seenCodexLimits: (account, event) => {
                const at = Date.now();

                this.usage.recordWindows(account, parseCodexRateLimitEvent(event, at), at);
            },
            hours: () => this.config.limitWaitHours,
            epoch: (provider) => this.providers.signInEpoch(provider),
            conversationOf: (sessionId) => this.#conversationOfSession(sessionId),
            changed: () => this.#limitsChanged(),
            started: (conversationId, view) => this.alerts.limitWait(conversationId, view),
            log: (line) => this.#log(line),
            file: join(options.dataDir, "provider-limits.json"),
            ...(options.limits === undefined ? {} : { tuning: options.limits }),
        });
        this.resumes = new ResumeGate({
            rootOf: (id) => this.rootOf(id),
            computer: (id) => {
                const runner = this.runnerOf(id);

                return runner === undefined ? undefined : this.runners.link(runner);
            },
            changed: (id) => this.#waitChanged(id),
            ...(options.resume === undefined ? {} : { tuning: options.resume }),
        });
        this.serverTools = new ServerTools(options.checkTools);
        this.browsers = new Browsers({
            dataDir: options.dataDir,
            ...(options.browser === undefined ? {} : { executable: options.browser }),
            log: (line) => this.#log(line),
            downloads: () => this.config.serverDownloads,
            remote: {
                runnerOf: (id) => this.runnerOf(id as unknown as ConversationId),
                name: (runner) => this.runners.name(runner),
                connect: (runner, host, port, socket, open) =>
                    this.runners.link(runner).openNetwork(host, port, socket, {
                        ...open,
                        ...(open.conversationId === undefined
                            ? {}
                            : {
                                  session: this.runnerScope(
                                      open.conversationId as unknown as ConversationId,
                                  ),
                              }),
                    }),
                computer: async (runner, conversationId) => {
                    const link = this.runners.link(runner);
                    const info = await link.info();
                    const id = conversationId as unknown as ConversationId;
                    const scoped = conversationId === undefined ? undefined : this.runnerScope(id);

                    return {
                        name: this.runners.name(runner),
                        env: this.runners.env(runner, scoped?.folder ?? info.home, scoped),
                        tmpdir: info.tmpdir,
                        separator: info.separator,
                        ...(link.downloads === undefined ? {} : { folder: link.downloads }),
                        session: scoped?.id ?? String(conversationId),
                    };
                },
            },
            load: async (id) =>
                (await this.harness.snapshot(
                    BrowserDoc,
                    id as unknown as ConversationId,
                    context,
                )) ?? undefined,
            save: (id, saved) => {
                void this.harness
                    .commit(async (tx) => {
                        const doc = await tx.doc(BrowserDoc, id as unknown as ConversationId);

                        if (saved.url !== undefined && doc.url !== saved.url) {
                            doc.url = saved.url;
                        }

                        const viewport = saved.viewport;

                        if (
                            viewport !== undefined &&
                            JSON.stringify(doc.viewport) !== JSON.stringify(viewport)
                        ) {
                            doc.viewport = { ...viewport };
                        }

                        if (saved.autoFit && !doc.autoFit) {
                            doc.autoFit = true;
                        } else if (!saved.autoFit && doc.autoFit) {
                            delete doc.autoFit;
                        }
                    }, context)
                    .catch((error: unknown) =>
                        this.#log(`browser page not saved: ${describe(error)}`),
                    );
            },
        });
        this.themes = new Themes({
            builtIn: join(APP_ROOT, "web", "themes"),
            dataDir: options.dataDir,
            notify: (message) => this.ownerNotice("warning", message),
            // Everyone's tabs: a theme anyone may have chosen changed, or one came or went.
            changed: () => {
                // With each one's problem for who manages Pi Pocket, as `hello` says them.
                const lists = { full: this.themes.list(true), others: this.themes.list(false) };

                for (const client of this.#clients) {
                    client.send(
                        "themes",
                        this.policy.managesServer(client.user) ? lists.full : lists.others,
                    );
                }

                void this.#themeDefaultStillHere();
            },
            log: (line) => this.#log(line),
        });
        this.webs = new ExtensionWebs({
            mayUse: (user, access, builtInModule) =>
                this.policy.mayUseExtension(user, access, builtInModule),
            changed: (access, builtInOwnerModule) => this.#websChanged(access, builtInOwnerModule),
            deliver: (part, access, event, data, to, session) => {
                for (const client of this.#clients) {
                    if (
                        (to === undefined || client.user.id === to) &&
                        this.policy.mayUseExtension(client.user, access, part.builtInModule) &&
                        this.mayDeliver(client.user, "ext", data, session)
                    ) {
                        client.send("ext", { module: part.module, event, data }, session);
                    }
                }
            },
            // Everyone's tabs hear the new list in `hello`: commands are for guests too, not by a browser module's access.
            commandsChanged: () => this.#websChanged("all"),
            presentationsChanged: () => {
                // A new build in `hello`: what tabs kept shows the inputs as presented before.
                this.#websChanged("all");

                for (const pending of this.#rooms.values()) {
                    void pending.then(
                        (room) => room.reproject(),
                        () => {},
                    );
                }
            },
            log: (line) => this.#log(line),
            // Something about a module only the owner can mend: their tabs, as what it says can name the server's folders.
            warn: (message) => this.ownerNotice("warning", message),
            links: this.publicLinks,
            settings: (module) => this.config.extensionSettings(module),
        });
        this.#unsetComponents = setComponentSource(() => this.webs.surfaceComponents());
        this.secrets = new CoreSecrets({
            hidden: this.hidden,
            config: this.config,
            dataDir: this.dataDir,
            agentDir: getAgentDir(),
            settingsOf: (module) => this.webs.settingsOf(module),
            log: (line) => this.#log(line),
        });
        watchChatKey(this);
        this.guard = new LancetGuard(this.dataDir);
        this.guard.protect = (tool, args, cwd) => this.secrets.blocked(tool, args, cwd);
        this.localClassifier = new LocalClassifier(this.dataDir);
    }

    /**
     * A module's model provider goes into Pi's runtime in place of the one in force, and stays until its removal. Pi
     * merges a registration into the one before, so the one before goes first: a new version starts from its own config
     * alone. When Pi refuses the config, the one before comes back and the registration throws.
     */
    #registerModelProvider(provider: string, config: ProviderConfig): () => void {
        const token = Symbol(provider);
        const registrations = this.#modelProviders.get(provider) ?? [];
        const previous = registrations.at(-1);

        if (previous !== undefined) {
            this.models.unregisterProvider(provider);
        }

        try {
            this.models.registerProvider(provider, config);
        } catch (error) {
            if (previous !== undefined) {
                this.models.registerProvider(provider, previous.config);
            }

            throw error;
        }

        // Only once Pi took it: a registration that failed has no removal, and must not stand in for the one before.
        registrations.push({ token, config });
        this.#modelProviders.set(provider, registrations);
        this.#modelProviderChanged(provider);

        return () => this.#removeModelProvider(provider, token);
    }

    /** A registration goes. When it was in force, the one before it (another module's, or an older version's) is back. */
    #removeModelProvider(provider: string, token: symbol): void {
        const registrations = this.#modelProviders.get(provider);
        const index =
            registrations?.findIndex((registration) => registration.token === token) ?? -1;

        if (registrations === undefined || index < 0) {
            return;
        }

        const inForce = index === registrations.length - 1;

        registrations.splice(index, 1);

        if (registrations.length === 0) {
            this.#modelProviders.delete(provider);
        }

        if (!inForce) {
            return;
        }

        this.models.unregisterProvider(provider);
        const before = registrations.at(-1);

        if (before !== undefined) {
            try {
                this.models.registerProvider(provider, before.config);
            } catch (error) {
                this.#log(`Model provider ${provider} could not be put back: ${describe(error)}`);
            }
        }

        this.#modelProviderChanged(provider);
    }

    /** Pi refreshes a provider locally once it changes: tabs get the models it has then, and sessions their state. */
    #modelProviderChanged(provider: string): void {
        this.#modelCache = undefined;

        if (this.#closing !== undefined) {
            return;
        }

        void this.models
            .refresh({ allowNetwork: false, providers: [provider] })
            .catch((error: unknown) => {
                this.#log(`Model provider ${provider} not refreshed: ${describe(error)}`);
            })
            .finally(() => {
                if (this.#closing === undefined) {
                    this.providers.modelsChanged();
                }
            });
    }

    /**
     * Browser modules came, went, or changed: the tabs of the people they are for hear which to load, once for changes
     * that come together.
     */
    #websChanged(access: readonly WebAccess[] | "all", builtInOwnerModule?: string): void {
        if (this.#closing !== undefined) {
            return;
        }

        if (access === "all") {
            this.#websAll = true;
        } else {
            const changed = this.#websFor.get(builtInOwnerModule) ?? new Set<WebAccess>();

            for (const each of access) {
                changed.add(each);
            }

            this.#websFor.set(builtInOwnerModule, changed);
        }

        if (this.#websTimer !== undefined) {
            return;
        }

        this.#websTimer = setTimeout(() => {
            const changed = [...this.#websFor];
            const all = this.#websAll;

            // Agent Teams can add or remove the strict lead indicator.
            this.#scheduleSessions();

            this.#websTimer = undefined;
            this.#websFor.clear();
            this.#websAll = false;
            void this.#refreshClients(
                (user) =>
                    all ||
                    changed.some(([builtInModule, accesses]) =>
                        [...accesses].some((each) =>
                            this.policy.mayUseExtension(user, each, builtInModule),
                        ),
                    ),
            );
        }, 50);
    }

    /** While an update moves Pi Pocket's checkout, edited web files and modules load nothing (`updates.ts`). */
    reloadsPaused = false;

    pauseReloads(paused: boolean): void {
        this.reloadsPaused = paused;
        this.loader?.pause(paused);
        this.themes?.pause(paused);
    }

    /** The stop of the `web/` watcher that `watchLiveFiles` made; the loader, the themes, and the browser modules
     * hold their own watchers. */
    #stopWebWatch: (() => void) | undefined;

    /** Whether the live-edit watchers were started (`watchLiveFiles`), so `closeOwnWatchers` makes them again only
     * then. */
    #watchingLive = false;

    /**
     * Start the live-edit watchers: the web files a browser reloads, the extension modules' folder, the themes, and
     * the browser modules' folders. `main.ts` calls this once the server serves; each watcher's owner is here, so
     * `closeOwnWatchers` below can close them all.
     */
    watchLiveFiles(): void {
        if (this.#stopWebWatch) {
            return;
        }

        this.#stopWebWatch = watchTree(
            join(APP_ROOT, "web"),
            (file) => {
                if (!this.reloadsPaused) {
                    this.reloadClients(file);
                }
            },
            (message) => this.ownerNotice("warning", message),
        );
        this.#watchingLive = true;
        this.loader?.watch();
        this.themes?.watch();
    }

    /** Release handles before the package swap; restore them only if this server watched files before. */
    closeOwnWatchers(closed: boolean): void {
        if (closed) {
            this.#stopWebWatch?.();
            this.#stopWebWatch = undefined;
            this.webs.stopWatching();
            this.loader?.stopWatching();
            this.themes?.close();
        } else if (this.#watchingLive) {
            this.watchLiveFiles();
        }
    }

    /** Write a line to the server log. */
    log(line: string): void {
        this.#log(line);
    }

    static async open(options: OpenOptions): Promise<PocketApp> {
        const app = new PocketApp(options);

        try {
            await app.#open(options.rotateOwnerToken);
        } catch (error) {
            if (app.#releaseLock !== undefined) {
                await app.close();
            }

            throw error;
        }

        return app;
    }

    async #open(rotateOwnerToken = false): Promise<void> {
        this.#releaseLock = takeLock(this.#lockFile);

        if (rotateOwnerToken) {
            this.config.rotateOwnerToken();
        }

        try {
            this.pushStore = new PushStore(this.dataDir, (id) => this.config.pushCredential(id));
        } catch (error) {
            this.#log(`Push notifications are off: ${describe(error)}`);
        }

        // Not with the default folder's own settings: `reloadSettings` adds them, as that folder may not answer.
        this.settings = SettingsManager.create(this.dataDir);
        await this.reloadSettings(START_LOOK_MS);

        try {
            configureHttp(
                this.settings.getHttpIdleTimeoutMs() || 2_147_483_647,
                this.settings.getGlobalSettings().httpProxy,
            );
        } catch (error) {
            this.#log(`HTTP setup failed, using Node defaults: ${describe(error)}`);
        }

        // Pi's runtime without the sign-ins Pi's own clients hold for Pi alone (`pi-only-providers.ts`).
        this.models = await createModelRuntime();
        this.providers.requestAuth.install(this.models);
        // Innermost: observe the adapter payload only after the caller and all extension shapers finish.
        this.cacheKeeper.installPayloadObserver(this.models);
        installRequestShaping(this.models, this.#shapers, this.#log);
        this.providers.modelRefresh.watch(this.models);
        this.models.registerNativeProvider(this.claudeCode.provider);
        // Its models of the last time, for the work that goes on after a restart.
        await this.models.refresh({ allowNetwork: false, providers: [CLAUDE_CODE] });
        this.#configureModels?.(this.models);
        measureModelStreams(this.models);
        // Outside the timing wrapper: each attempt is timed on its own, not the wait before it.
        this.limits.install(this.models);
        // Outermost: it sees each real request finish, and replays it through the wrappers below.
        this.cacheKeeper.install(this.models);
        // Shapes Pi Durable's ordinary-session `CompactionTask.summarize` input without altering its lifecycle.
        this.sessionCompaction.install(this.models);
        await this.models.getAvailable().catch(() => []);
        await this.syncUsageEligibility();

        if (this.models.getModels(CLAUDE_CODE).length > 0) {
            void this.providers.checkClaudeCode().catch(() => {});
        }

        const registry = createRegistry();
        const cards = workerCardPolicy(this);

        registry.install(await codingTools(this.#log));
        // Durable work of the app itself, whatever extension modules are on.
        registry.install(
            defineExtension({
                name: "pocket-core",
                tasks: [
                    this.commands.resendTask,
                    this.commands.interruptTask,
                    this.shell.task,
                    this.commands.followTask,
                    this.extensionCommands.task,
                ],
                sections: cards.sections,
                wraps: [...cards.wraps, this.linkedSessions.ownerApprovals.bash],
                // Core security hooks: restrict worker cards, isolate workspaces and hide secrets on results.
                hooks: [
                    ...cards.hooks,
                    hook(ToolTask, {
                        beforeTool: async (call, api, context) => {
                            const agent = await api.snapshot(AgentDoc, api.conversationId, context);
                            const cwd = agent?.cwd ?? this.cwdOf(api.conversationId);

                            if (
                                this.isIsolatedWorkspace(cwd) ||
                                this.isIsolatedConversation(api.conversationId)
                            ) {
                                const block = isolatedToolBlock(call.name, call.arguments);

                                if (block !== undefined) {
                                    return { block };
                                }
                            }

                            return undefined;
                        },
                        afterTool: async (call, result, api) => {
                            // A secret that changed while the tool ran is hidden from its result too.
                            this.secrets.sync();

                            // A context file or skill Pi wrote on another computer counts from the next request.
                            if (
                                (call.name === "write" || call.name === "edit") &&
                                typeof call.arguments?.path === "string"
                            ) {
                                this.#projectFileChanged(api.conversationId, call.arguments.path);

                                if (!result.isError) {
                                    await this.workspace
                                        .copyRunnerImage(api.conversationId, call.arguments.path)
                                        .catch((error: unknown) => {
                                            // A failed offline copy must not turn a successful write into a failed tool.
                                            this.#log(
                                                `Could not keep a runner image: ${describe(error)}`,
                                            );
                                        });
                                }
                            }

                            const cleaned = this.hidden.result(result, api.conversationId);

                            return cleaned === result ? undefined : cleaned;
                        },
                    }),
                ],
            }),
        );
        const host = createPocketHost(this, registry, {
            registerModelProvider: (provider, config) =>
                this.#registerModelProvider(provider, config),
            shapers: this.#shapers,
            restoredThrough: () => this.#restoredThrough,
        });

        this.#registry = registry;
        const dropIn = join(this.dataDir, "extensions");
        const packageModules = Object.fromEntries(
            Object.keys(pocketPackage.dependencies ?? {}).map((name) => [name, modulesWith(name)]),
        );

        try {
            const refused = prepareDropInFolder(
                dropIn,
                modulesWith("@earendil-works/pi-durable"),
                packageModules,
            );

            // Drop-ins import Pi Pocket's packages without the link: only tools that read the folder miss it.
            if (refused !== undefined) {
                this.#log(`The drop-in folder has no node_modules link: ${describe(refused)}`);
            }
        } catch (error) {
            this.#log(`The drop-in folder cannot be made: ${describe(error)}`);
        }

        try {
            writeDropInConfig(dropIn, packageModules);
        } catch (error) {
            this.#log(`The drop-in folder has no tsconfig.json: ${describe(error)}`);
        }

        try {
            linkTypes(dropIn, join(APP_ROOT, "types", "pocket.d.ts"));
        } catch (error) {
            this.#log(`The drop-in folder has no _pocket.d.ts: ${describe(error)}`);
        }

        this.loader = new ExtensionLoader(
            registry,
            host,
            { builtIn: join(APP_ROOT, "src", "server", "extensions"), dropIn },
            (file) => this.config.extensionChoice(file),
            {
                webs: this.webs,
                hostFor: (file, mayGiveExtraPaths, source) => ({
                    ...host,
                    linkedSessions: this.linkedSessions.forExtension(
                        () => mayGiveExtraPaths() && extensionExtraFolders(this, file),
                        file,
                        source === "drop-in",
                    ),
                }),
                // What a module's load says can name the server's folders, or quote a provider: the owner's to read.
                notify: (level, message) => this.ownerNotice(level, message),
                onChange: () => this.#tuneRemoteSoon(),
                // A module that sends its extensions to PiP came or went: each PiP runs with the list now. Before the
                // harness opens, the start's own tune does it. Debounced so bursty module edits tune once.
                pipChanged: () => {
                    if (this.#pipTuned && this.#closing === undefined) {
                        clearTimeout(this.#pipTuneTimer);
                        this.#pipTuneTimer = setTimeout(() => {
                            this.#pipTuneTimer = undefined;

                            if (this.#closing !== undefined) {
                                return;
                            }

                            void this.pip
                                .tuneAll((line) => this.#log(line))
                                .catch((error: unknown) => {
                                    if (!this.isClosingError(error)) {
                                        this.#log(
                                            `PiP's extensions not updated: ${describe(error)}`,
                                        );
                                    }
                                });
                        }, 200);
                    }
                },
            },
        );
        await this.themes.load().catch((error: unknown) => {
            this.#log(`Themes could not be read: ${describe(error)}`);
        });
        // A gallery update the server stopped in the middle of goes back first, so no extension loads half of one, and
        // a theme it had out of its folder is back before the owner's default is checked.
        await this.gallery.recover().catch((error: unknown) => {
            this.#log(`The extension gallery could not check its updates: ${describe(error)}`);
        });
        await this.#themeDefaultStillHere();
        await this.loader.loadAll();

        const dbPath = join(this.dataDir, "pocket.sqlite");
        const db = await openNodeSqliteDatabase(dbPath);

        // Run any owner-scheduled SQLite purge/compaction BEFORE Pi Durable opens so Harness never holds stale caches.
        // Defer when an app update is starting so VACUUM cannot trip the launcher's startup rollback timeout.
        await runStartupPurgeIfScheduled(db, dbPath, this.dataDir, (line) => this.#log(line), {
            defer: readPendingUpdate(this.#appRoot) !== undefined,
        });
        const storage = await openPocketStorage(db);

        this.#db = db;
        this.#dbPath = dbPath;
        this.#storage = storage;
        this.#openingStorage = storage;
        this.harness = await Harness.open(
            storage,
            {
                models: this.models,
                registry: this.resumes.reader(registry),
                settings: this.#harnessSettings(),
                telemetry: this.sessionCompaction.telemetry,
                now: this.now,
                // Pocket arms the wake for sleeping tasks itself, so a clock jump can arm it again (`#armWake`).
                onWake: (wake) => this.#armWake(wake.at),
                env: async ({ conversationId, cwd }, context) => {
                    // Find a pending removal before other waits can let it finish. Otherwise keep the supplied cwd.
                    const folder = await this.commands.worktreeFolderFor(
                        conversationId,
                        cwd ?? this.defaultCwd,
                        context.abortSignal,
                    );
                    // Offline is offline (`docs/runners.md`): a turn or tool call of a session on another computer waits
                    // here until that computer is back, rather than failing. Stop ends the wait.
                    const runner = this.runnerOf(conversationId);

                    if (runner !== undefined) {
                        await this.runners.link(runner).whenOnline(context.abortSignal);
                        // The files its messages brought are there before Pi looks for them.
                        await this.#uploads.get(conversationId as ConversationId);
                    }

                    return this.#wrapped(conversationId, folder);
                },
                conversationCreated: async (tx, conversation) => {
                    // Every conversation gets the app's documents up front, so views can read them from the start.
                    await tx.doc(AuthorsDoc, conversation.id);
                    await tx.doc(ArtifactsDoc, conversation.id);
                    await tx.doc(SubagentsDoc, conversation.id);
                },
                onReport: (report) => {
                    if (this.isClosingError(report.error)) {
                        return;
                    }

                    this.notice("warning", describe(report.error));
                },
            },
            context,
        );

        this.#openingStorage = undefined;
        await sealChats(this, storage, db);
        const conversations = await this.#recover(storage);

        // A PiP goes on at once: it is short, and its person waits for it.
        this.resumes.hold(
            [...new Set([...this.#busy.keys(), ...this.#compacting])].filter(
                (id) => this.pip.ownerOf(this.rootOf(id)) === undefined,
            ),
        );

        this.background.startSweeping();
        await this.spend.load(conversations);
        // Sessions kept warm before a restart go on, while their caches live.
        void this.cacheKeeper
            .restore()
            .catch((error: unknown) => this.#log(`Keep warm not restored: ${describe(error)}`));

        this.things.indexCommitted((await this.harness.snapshot(ThingsDoc, context))?.items);
        this.widgetLive.indexCommitted(
            (await this.harness.snapshot(ThingLiveGrantsDoc, context))?.items,
        );

        // An observer that throws is detached for good: one commit's error must not stop the app hearing of the rest.
        const commits = this.harness.observeCommits({
            advance: (publication) => {
                try {
                    this.#committed(publication);
                } catch (error) {
                    this.notice("warning", describe(error));
                }
            },
            end: () => {},
        });

        this.#unsubscribeCommits = () => commits.detach();
        // Sessions saved by a link's path, or left behind by a move a restart cut short: saved by where they work.
        // Before the hand-overs below, which judge a session by its folder. A failure here stops no start.
        await this.#realFolders().catch((error: unknown) =>
            this.#log(`[warn] Session folders not checked: ${describe(error)}`),
        );
        await this.accessChanges.recover();

        this.#unsubscribeRunEnds = this.linkedSessions.watch();
        this.#unsubscribeApprovals = this.approvals.subscribe((id) => {
            void this.#rooms.get(id)?.then(
                (room) => room.schedule(),
                () => {},
            );
            const parent = this.parentOf(id);

            // A subagent's waiting state shows in its parent's subagents bar too.
            if (parent !== undefined) {
                void this.#rooms.get(parent)?.then(
                    (room) => room.schedule(),
                    () => {},
                );
            }

            const root = this.rootOf(id);

            // A subagent's call waits on its session's peek tile too.
            if (root !== id) {
                void this.#rooms.get(root)?.then(
                    (room) => room.schedulePeek(),
                    () => {},
                );
            }

            // An assistant mode turn shows the calls its run waits on.
            this.assistantTurns.notify(id);
            this.#scheduleSessions();
            this.alerts.announceApprovals();
        });
        // A browser page's address, title, and loading go to the tabs watching its conversation, as they change.
        this.#unsubscribeBrowsers = this.browsers.subscribe((id, state) => {
            const conversationId = id as unknown as ConversationId;

            void this.#rooms.get(conversationId)?.then(
                (room) => {
                    for (const client of room.clients) {
                        if (this.canSee(client.user, conversationId)) {
                            client.send(
                                "browser",
                                this.#browserEvent(conversationId, state),
                                conversationId,
                            );
                        }
                    }
                },
                () => {},
            );
        });

        if (this.guardOn()) {
            void this.guard.warm().catch(() => {});
        }

        if (this.config.classifierModel === LOCAL_CLASSIFIER_SPEC) {
            void this.localClassifier.warm().catch(() => {});
        }

        // Core's secrets are hidden before any work goes on, with the settings the modules that loaded declare.
        this.secrets.sync();
        this.#pipTuned = true;
        await this.pip.tuneAll((line) => this.#log(line));
        await this.#tuneRemote();
        await this.#tuneOtherComputers();
        const expire = () =>
            this.accessChanges.expireAccounts().catch((error: unknown) => {
                this.#log(`Account expiry failed: ${describe(error)}`);
            });

        await expire();
        // A restart must not resume work for a person who no longer has steering access.
        await this.#cancelRevoked(conversations);
        // Before any work goes on: an old process could still write.
        await this.agentProcesses.sweep();
        await this.#recoverWorktrees();
        this.harness.resume();
        this.#resumed = true;
        this.#armWake(this.#wakeAt);
        this.#accountExpiryTimer = setInterval(() => {
            this.#expiringAccounts ??= expire().finally(() => {
                this.#expiringAccounts = undefined;
            });
        }, 60_000).unref();
        this.surfacePending.resume();
        this.#seenPruneTimer = setInterval(() => this.seen.prune(), 3_600_000);
        this.#seenPruneTimer.unref();
        this.#watchClock();
        void this.linkedSessions
            .sweep()
            .catch((error: unknown) =>
                this.#log(`linked session reports not swept: ${describe(error)}`),
            );
        void this.sessionCleanup
            .resume()
            .catch((error: unknown) => this.#log(`Removals could not go on: ${describe(error)}`))
            .finally(() => {
                if (this.#closing === undefined) {
                    this.sessionCleanup.autoWorktreeCleanup.start();
                }
            });
        // Asset bytes that a deleted artifact left, if a restart cut its sweep off (`artifacts.ts`).
        void sweepAssets(this).catch((error: unknown) =>
            this.#log(`Unused artifact assets could not be removed: ${describe(error)}`),
        );
        void this.things
            .sweep()
            .catch((error: unknown) =>
                this.#log(`Unused widget data could not be removed: ${describe(error)}`),
            );
    }

    /**
     * What this process keeps in memory about every conversation, read back from storage at startup: which are busy,
     * their agents, chat, subagents, and who Pi works for in each. Authors a crash kept out of the authors documents are
     * written back, in one commit. Returns every conversation's id.
     */
    async #recover(storage: Storage): Promise<ConversationId[]> {
        const newest = await storage.scanTasks({ order: "descending" }, 1, undefined, context);

        this.#restoredThrough = Number(newest.items[0]?.id ?? 0);
        this.#sessions = { ...((await this.harness.snapshot(SessionsDoc, context))?.items ?? {}) };
        this.#noteRemoved((await this.harness.snapshot(DeletedDoc, context))?.items);
        this.direct.load(await this.harness.snapshot(DirectIndexDoc, context));
        this.#rebuildLinkedChildren();
        const conversations: ConversationId[] = [];
        const unrecorded = new Map<ConversationId, Missing[]>();
        let cursor: Cursor | undefined;

        do {
            const page = await this.harness.commit(
                (tx) => tx.scanConversations({}, 256, cursor),
                context,
            );

            for (const { id } of page.items) {
                conversations.push(id);
                const live = await this.harness.snapshot(LiveDoc, id, context);

                if (live?.run !== undefined) {
                    this.#busy.set(id, live.run.taskId);
                    const started = await this.#storageEntryTime(storage, live.run.first);

                    if (started !== undefined) {
                        this.#runAt.set(id, started);
                        this.#runFirst.set(id, live.run.first!);
                    }
                }

                if (this.#sessions[String(id)] !== undefined) {
                    // The settled submission is what lasted. The failure line is written after it, so a crash can leave
                    // that line missing or stale: this puts it back, or clears it when a run is still going.
                    const failure = await this.#failureOf(storage, id, live);

                    if (failure !== undefined) {
                        this.#failed.set(id, failure);
                    }
                }

                // A compaction that resumes asks the model too: it may wait for a limit.
                if ((live?.compactions?.length ?? 0) > 0) {
                    this.#compacting.add(id);
                }

                const agent = await this.harness.snapshot(AgentDoc, id, context);

                if (agent !== undefined) {
                    this.#agents.set(id, agent as AgentState);
                }

                this.#noteChat(id, (await this.harness.snapshot(ChatDoc, id, context))?.messages);
                const missing = await this.attribution.recover(
                    storage,
                    id,
                    await this.harness.snapshot(AuthorsDoc, id, context),
                );

                if (missing.length > 0) {
                    unrecorded.set(id, missing);
                }

                this.#noteSubagents(id, await this.harness.snapshot(SubagentsDoc, id, context));
                this.#noteBackground(id, await this.harness.snapshot(BackgroundDoc, id, context));
                const surfaces = (await this.harness.snapshot(SurfacesDoc, id, context))?.items;

                // An action a restart cut off between its record and its delivery.
                this.surfacePending.note(id, surfaces);
                this.#noteCards(id, surfaces);
                this.#noteInbox(id, await this.harness.snapshot(InboxDoc, id, context));
            }

            cursor = page.next;
        } while (cursor !== undefined);

        await this.attribution.repair(unrecorded);
        await this.shell.recover(storage);

        return conversations;
    }

    /** Every commit, as Pi Durable publishes it: what the app keeps in memory follows it, and so do the open views. */
    #committed(publication: CommitPublication): void {
        let sessionsChanged = false;
        let alreadyPaid = false;
        // How each run in this commit stopped, read before the live document ends it: both land here, in either order.
        const failedNow = new Map<ConversationId, string>();
        const abortedNow = new Set<ConversationId>();
        // The submissions this commit settled, and the conversations it touched: assistant turns wake after it.
        const settledNow = new Map<ConversationId, Set<number>>();
        const entryTimes = new Map<EntryId, number>();
        const touched = new Set<ConversationId>();

        for (const change of publication.changes) {
            if (change.type === "entry") {
                if (change.value.kind === "pi.reset") {
                    this.linkedSessions.ownerApprovals.invalidate(change.value.conversationId);
                }

                touched.add(change.value.conversationId);
                const at = (change.value.model?.[0] as { timestamp?: number } | undefined)
                    ?.timestamp;

                if (typeof at === "number" && Number.isFinite(at)) {
                    entryTimes.set(change.value.id, at);
                }
            } else if (change.type === "document" && change.conversationId !== undefined) {
                touched.add(change.conversationId);
            }

            if (change.type !== "submission") {
                continue;
            }

            touched.add(change.value.conversationId);

            if (change.value.status === "done" || change.value.status === "unanswered") {
                this.linkedSessions.ownerApprovals.settled(
                    change.value.conversationId,
                    change.value.requestId,
                );
                const settled = settledNow.get(change.value.conversationId) ?? new Set<number>();

                settled.add(Number(change.value.id));
                settledNow.set(change.value.conversationId, settled);
            }

            const text = failureText(change.value.status, change.value.reason, change.value.detail);

            if (text !== undefined) {
                failedNow.set(change.value.conversationId, text);
            } else if (change.value.status === "unanswered" && change.value.reason === "aborted") {
                abortedNow.add(change.value.conversationId);
            }
        }

        // Auxiliary requests pay their captured person in the same commit as usage, in either document order.
        // A commit with both documents must pay every usage change. Normal spend counts never change UsageDoc.
        for (const change of publication.changes) {
            if (
                change.type === "document" &&
                change.record.kind === SpendDoc.definition.kind &&
                change.kind === "change"
            ) {
                this.spend.countedChanged(change.value as { people: Record<string, number> });
                alreadyPaid = true;
            }
        }

        // Usage in a commit is from the work that was going on before it: it is counted before a message the same
        // commit places changes whom Pi works for.
        for (const change of publication.changes) {
            if (
                change.type === "document" &&
                change.record.kind === UsageDoc.definition.kind &&
                change.conversationId !== undefined
            ) {
                this.spend.usageChanged(
                    change.conversationId,
                    change.kind === "change" ? (change.value as UsageState) : null,
                    alreadyPaid,
                );
                this.widgetLive.changed();

                // A team's top session with a limit shows the team's spend: it follows a linked session's too.
                const root = this.rootOf(change.conversationId);
                const top = this.spend.teamRoot(root);

                if (top !== root && this.#sessions[String(top)]?.budget !== undefined) {
                    void this.#rooms.get(top)?.then(
                        (room) => room.schedule(),
                        () => {},
                    );
                }
            }
        }

        for (const change of publication.changes) {
            if (change.type === "document") {
                if (
                    this.#documentCommitted(change, failedNow, abortedNow, settledNow, entryTimes)
                ) {
                    sessionsChanged = true;
                }
            } else if (change.type === "submission") {
                this.attribution.submissionCommitted(change.value);

                // A message placed in the transcript: its row in an open view says which submission it is.
                const placed = change.value;

                if (placed.type === "input" && placed.entry !== undefined) {
                    void this.#rooms.get(placed.conversationId)?.then(
                        (room) => room.submissionPlaced(Number(placed.entry), Number(placed.id)),
                        () => {},
                    );
                }

                // A run that failed because its provider's sign-in could not be renewed marks that provider; one that
                // was answered shows its provider works, and a mark it had (signed in again in Pi's terminal app, say)
                // is asked again.
                if (change.value.status === "unanswered" && change.value.reason === "model_error") {
                    this.providers.runFailed(change.value.detail);
                } else if (change.value.status === "done") {
                    const provider = this.#agents.get(change.value.conversationId)?.model?.provider;

                    if (provider !== undefined) {
                        this.providers.runAnswered(provider);
                    }
                }

                // Its run failed: the commit that settles it ends the run too, so the list hears of both at once.
                // The line is stored too, so the next process still knows; a new run clears that record.
                const text = failedNow.get(change.value.conversationId);

                if (
                    text !== undefined &&
                    this.#sessions[String(change.value.conversationId)] !== undefined &&
                    !this.#failed.has(change.value.conversationId)
                ) {
                    this.#failed.set(change.value.conversationId, text);
                    this.#storeRunFailure(change.value.conversationId, text);
                    sessionsChanged = true;
                }
            }
        }

        if (sessionsChanged) {
            this.#scheduleSessions();
        }

        // Keep the in-memory recall control index synchronized with committed entries (zero DB reads/writes).
        this.transcriptRecall.observeCommit(publication);
        this.shell.observeCommit(publication);

        // After `#endedBy` is set above: a turn that wakes for its run's end reads when PiP became idle.
        for (const id of touched) {
            if (this.#sessions[String(id)]?.pip !== undefined) {
                this.assistantTurns.notify(id);
            }
        }
    }

    /**
     * Pi started work in session `id` at `at`: it moves up the list, as a message sent there does, whatever started it
     * (a scheduled message, a subagent's report, a message sent again after a restart). One moved up since `at` (a
     * message through `Commands.submit` moves it too) is left as it is. Coalesced across bursts so parallel worker
     * starts/resumes share one `SessionsDoc` commit (or zero when `Commands.submit` already moved them up).
     */
    #movedUp(id: ConversationId, at: number): void {
        if (this.#closing !== undefined) {
            return;
        }

        const prev = this.#pendingMoveUp.get(id) ?? 0;

        if (at > prev) {
            this.#pendingMoveUp.set(id, at);
        }

        if (this.#moveUpTimer !== undefined) {
            return;
        }

        this.#moveUpTimer = setTimeout(() => {
            this.#moveUpTimer = undefined;

            if (this.#closing !== undefined || this.#pendingMoveUp.size === 0) {
                this.#pendingMoveUp.clear();

                return;
            }

            const batch = [...this.#pendingMoveUp];

            this.#pendingMoveUp.clear();

            const needed = batch.filter(([cid, when]) => {
                const meta = this.#sessions[String(cid)];

                return meta !== undefined && meta.updatedAt < when;
            });

            if (needed.length === 0) {
                return;
            }

            void this.commit(async (tx) => {
                const items = (await this.sessionsIn(tx)).items;
                const now = Date.now();

                for (const [cid, when] of needed) {
                    const meta = items[String(cid)];

                    if (meta !== undefined && meta.updatedAt < when) {
                        meta.updatedAt = now;
                    }
                }
            }, context).catch((error: unknown) => {
                if (!this.isClosingError(error)) {
                    this.log(`session not moved up: ${describe(error)}`);
                }
            });
        }, 100);
    }

    /** A document changed: the views that show it update. True when the session list changed too. */
    #documentCommitted(
        change: Extract<DocumentCommitChange, { type: "document" }>,
        failedNow: ReadonlyMap<ConversationId, string>,
        abortedNow: ReadonlySet<ConversationId>,
        settledNow: ReadonlyMap<ConversationId, ReadonlySet<number>>,
        entryTimes: ReadonlyMap<EntryId, number>,
    ): boolean {
        const kind = change.record.kind;
        const id = change.conversationId;
        // A retired document reads as none.
        const value = change.kind === "change" ? change.value : null;
        let sessionsChanged = false;

        if (kind === ThingsDoc.definition.kind) {
            this.things.indexCommitted(
                (value as { items: Record<string, ThingRecord> } | null)?.items,
            );
        }

        if (kind === ThingLiveGrantsDoc.definition.kind) {
            this.widgetLive.indexCommitted(
                (value as { items: Record<string, ThingLiveGrant> } | null)?.items,
            );
        }

        if (
            kind === BackgroundDoc.definition.kind &&
            id !== undefined &&
            this.#noteBackground(id, value as { items: Record<string, BackgroundTask> } | null)
        ) {
            sessionsChanged = true;
        }

        if (
            kind === InboxDoc.definition.kind &&
            id !== undefined &&
            this.#noteInbox(id, value as InboxState | null)
        ) {
            sessionsChanged = true;
        }

        // Why a run stops is stored before the stop, so the run's end below finds it here.
        if (kind === RunFailureDoc.definition.kind && id !== undefined) {
            const stop = (value as { stop?: RunStop } | null)?.stop;

            if (stop === undefined) {
                this.#stopping.delete(id);
            } else {
                this.#stopping.set(id, stop);
            }
        }

        if (kind === "pi.live" && id !== undefined) {
            const run = (value as LiveState | null)?.run;
            const wasBusy = this.#busy.has(id);
            const busy = run !== undefined;

            if (run !== undefined) {
                this.#busy.set(id, run.taskId);

                if (!wasBusy) {
                    this.#runAt.set(id, Date.now());
                }

                this.#readRunStart(id, run, entryTimes);
            } else {
                this.#busy.delete(id);
                this.#runAt.delete(id);
                this.#runFirst.delete(id);
            }

            // A compaction asks the model too (an idle session's manual one has no run): it may wait for a limit.
            if (((value as LiveState | null)?.compactions?.length ?? 0) > 0) {
                // A compaction rewrites the context: the cache kept warm is not read again.
                if (!this.#compacting.has(id)) {
                    this.cacheKeeper.forget(Number(id), "the context was compacted");
                }

                this.#compacting.add(id);
            } else {
                this.#compacting.delete(id);
            }

            this.resumes.liveChanged(id, value as LiveState | null);

            if (busy !== wasBusy) {
                const session = Number(this.rootOf(id));
                const failure = busy ? undefined : (failedNow.get(id) ?? this.#failed.get(id));
                const outcome =
                    failure !== undefined ? "failed" : abortedNow.has(id) ? "aborted" : "done";
                // A cause recorded since the last run ended is this run's (none is recorded while idle). A run that
                // ended by itself after its stop was asked for was not stopped.
                const recorded = this.#stopping.get(id);
                const stop =
                    outcome === "aborted" &&
                    recorded !== undefined &&
                    recorded.at >= (this.#endedAt.get(id) ?? 0)
                        ? recorded
                        : undefined;

                if (stop === undefined) {
                    this.#stopped.delete(id);
                } else {
                    this.#stopped.set(id, stop);
                }

                if (!busy && this.#sessions[String(id)] !== undefined) {
                    const at = Date.now();

                    this.#endedAt.set(id, at);
                    this.#endedBy.set(id, { at, settled: settledNow.get(id) ?? new Set() });
                }

                // For extensions (`host.on`): PiP's runs are its person's alone.
                if (this.#sessions[String(session)]?.pip === undefined) {
                    this.events.emit(busy ? "run.started" : "run.ended", {
                        conversationId: Number(id),
                        session,
                        ...(busy
                            ? { runId: Number(run.taskId) }
                            : {
                                  outcome,
                                  ...(failure === undefined ? {} : { failure }),
                                  ...(stop === undefined ? {} : { stop }),
                              }),
                    });
                }

                if (busy) {
                    this.cacheKeeper.runStarted(Number(id));
                    // A new run starts over: whether it fails, why it stops, and its live step are its own to say.
                    this.#steps.delete(id);
                    this.#failed.delete(id);
                    this.#stopped.delete(id);
                    this.#storeRunFailure(id, undefined, this.now());

                    if (this.#sessions[String(id)] !== undefined) {
                        this.#movedUp(id, Date.now());
                    }
                }

                sessionsChanged = true;
                this.alerts.runChanged(id, busy, failure, outcome === "aborted");

                if (!busy) {
                    this.surfacePending.free(id);
                    this.spend.runEnded(id);

                    // No request follows the last tool call of a run that ended or was stopped (PiP's runs too).
                    this.cacheKeeper.runEnded(Number(id));
                    this.pipCompaction.runEnded(id);
                }

                // A parent shows its subagents' busy state.
                for (const pending of this.#rooms.values()) {
                    void pending.then((room) => {
                        if (
                            Object.values(room.subagents).some(
                                (record) => record.conversationId === id,
                            )
                        ) {
                            room.schedule();
                        }
                    });
                }
            }
        } else if (kind === "pi.agent" && id !== undefined) {
            if (value !== null) {
                const was = this.#agents.get(id)?.model;
                const now = (value as AgentState).model;

                // Another model: the next request does not read this cache.
                if (
                    was !== undefined &&
                    (was.provider !== now?.provider || was.modelId !== now?.modelId)
                ) {
                    this.cacheKeeper.forget(Number(id), "the model changed");
                }

                this.#agents.set(id, value as AgentState);
            }

            const parent = this.#parents.get(id);

            // A subagent's row in its parent's subagents bar shows its model.
            if (parent !== undefined) {
                void this.#rooms.get(parent)?.then(
                    (room) => room.schedule(),
                    () => {},
                );
            }

            sessionsChanged = true;
        } else if (kind === SessionsDoc.definition.kind) {
            const before = this.#sessions;
            let removed = false;

            this.#sessions = {
                ...((value as { items?: Record<string, SessionMeta> } | null)?.items ?? {}),
            };

            for (const key of Object.keys(before)) {
                if (!Object.hasOwn(this.#sessions, key)) {
                    const num = Number(key);

                    this.#steps.delete(num as unknown as ConversationId);
                    this.seen.forgetSession(num);
                    removed = true;
                }
            }

            if (removed) {
                this.things.revalidateAll();
            }

            // What removes a worktree asks at once where each session works (`inWorktree`).
            void lookAtPaths(
                Object.entries(this.#sessions).flatMap(([key, meta]) =>
                    meta.cwd === before[key]?.cwd &&
                    meta.worktree?.path === before[key]?.worktree?.path
                        ? []
                        : [meta.cwd, meta.worktree?.path].filter((path) => path !== undefined),
                ),
            );

            this.#rebuildLinkedChildren();
            sessionsChanged = true;
            this.#sessionEvents(before, this.#sessions);

            // Someone taken off a session's share list leaves it at once, before the list is sent again. So does who
            // saw a session by its folder (`access.ts` `seesFolder`) when it moved to another one, or to another
            // computer, or the worktree it works in is no longer there.
            if (
                Object.entries(before).some(([key, was]) => {
                    const now = this.#sessions[key];

                    return (
                        (was.sharedWith ?? []).some(
                            (person) => !(now?.sharedWith ?? []).includes(person),
                        ) ||
                        (now === undefined
                            ? was.worktree !== undefined
                            : now.cwd !== was.cwd ||
                              now.runner !== was.runner ||
                              now.worktree?.path !== was.worktree?.path ||
                              now.worktree?.source !== was.worktree?.source)
                    );
                })
            ) {
                this.accessChanged();
            }

            // Views show a session's title, limit, and worktree from here.
            for (const pending of this.#rooms.values()) {
                void pending.then(
                    (room) => room.schedule(),
                    () => {},
                );
            }
        } else if (kind === DeletedDoc.definition.kind) {
            this.#noteRemoved((value as { items?: Record<string, RemovedSession> } | null)?.items);

            for (const client of [...this.#clients]) {
                if (
                    client.conversationId !== undefined &&
                    !this.canSee(client.user, client.conversationId)
                ) {
                    this.#evict(client, "This session was removed.");
                }

                for (const peek of client.peeks ?? []) {
                    if (!this.canSee(client.user, peek)) {
                        client.peeks?.delete(peek);
                        this.#unpeek(client, peek);
                    }
                }
            }
        } else if (kind === FolderFavoritesDoc.definition.kind) {
            this.folderFavorites.committed(value as FolderFavoritesValue | null);
        } else if (kind === DirectIndexDoc.definition.kind) {
            this.direct.committed(value as DirectIndexValue | null);
        } else if (kind === PinnedSessionsDoc.definition.kind) {
            this.pinnedSessions.committed(value as PinnedSessionsValue | null);
        } else if (kind === WorkspaceNamesDoc.definition.kind) {
            this.workspaceNames.committed(value as Parameters<WorkspaceNames["committed"]>[0]);
        } else if (kind === MemoryDoc.definition.kind) {
            this.memory.committed();
        } else if (ROOM_DOCS.has(kind) && id !== undefined) {
            if (kind === ChatDoc.definition.kind) {
                if (this.#noteChat(id, (value as { messages?: ChatMessage[] } | null)?.messages)) {
                    sessionsChanged = true;
                }
            } else if (kind === SurfacesDoc.definition.kind) {
                const items = (value as { items?: Record<string, Surface> } | null)?.items;

                this.alerts.announceSurfaces(id, items);
                this.surfacePending.note(id, items);

                // A card Pi waits on needs a person, as a call waiting for approval does.
                if (this.#noteCards(id, items)) {
                    sessionsChanged = true;
                }
            } else if (kind === SubagentsDoc.definition.kind) {
                this.#noteSubagents(id, value as SubagentsValue | null);
                // The list counts each session's subagents, and the board lists them.
                sessionsChanged = true;
            }

            void this.#rooms.get(id)?.then(
                (room) => room.setDoc(kind, value as Record<string, unknown> | null),
                () => {},
            );

            if (kind === TurnsDoc.definition.kind) {
                if (value === null) {
                    this.#turns.delete(String(id));
                } else {
                    this.#turns.set(String(id), value as { on: boolean; driver?: string });
                }

                for (const pending of this.#rooms.values()) {
                    void pending.then(
                        (room) => {
                            if (room.id !== id && this.rootOf(room.id) === id) {
                                room.setDoc(kind, value as Record<string, unknown> | null);
                            }
                        },
                        () => {},
                    );
                }
            }
        }

        return sessionsChanged;
    }

    /** How model requests stream here: Pi's timeout and retries. Pi Durable's requests and PiP's summaries use them. */
    streamSettings(): { timeoutMs: number; maxRetryDelayMs?: number; maxRetries?: number } {
        const read = <T>(get: () => T): T | undefined => {
            try {
                return get();
            } catch {
                return undefined;
            }
        };

        const provider = read(() => this.settings.getProviderRetrySettings());
        const idle = read(() => this.settings.getHttpIdleTimeoutMs()) ?? 300_000;

        return {
            timeoutMs: provider?.timeoutMs ?? (idle === 0 ? 2_147_483_647 : idle),
            ...(provider?.maxRetryDelayMs === undefined
                ? {}
                : { maxRetryDelayMs: provider.maxRetryDelayMs }),
            ...(provider?.maxRetries === undefined ? {} : { maxRetries: provider.maxRetries }),
        };
    }

    #harnessSettings(): HarnessSettings {
        const settings = this.settings;

        const safe = <T>(read: () => T): T | undefined => {
            try {
                return read();
            } catch {
                return undefined;
            }
        };

        const app = this;
        const stream = () => this.streamSettings();

        const knownModels = (): readonly ReserveModel[] => {
            const now = Date.now();
            const providers = safe(() => this.models.getProviders()) ?? [];
            const cached = this.#modelCache;

            if (
                cached === undefined ||
                now - cached.at >= 5_000 ||
                providers.length !== cached.providers.length ||
                providers.some((provider, index) => provider !== cached.providers[index])
            ) {
                this.#modelCache = {
                    models: safe(() => this.models.getModels()) ?? [],
                    providers,
                    at: now,
                };
            }

            return this.#modelCache!.models;
        };

        // Every model Pi knows, so each gets room for its summary when Pi's settings set no reserve (`compaction.ts`),
        // plus any owner-chosen per-model ordinary-session auto-compaction thresholds.
        const compaction = compactionReader(
            settings,
            (line) => this.#log(line),
            knownModels,
            () => this.config.modelAutoCompactAt,
        );

        return {
            // A phase can wait for hours without changing state; repeated process kills must not park it.
            restartLimit: Infinity,
            // Keep the complete model context while work is active, not during idle or parked periods.
            contextRetentionMs: 0,
            // Every installed extension, in install order, but PiP's two: its tools and prompt are for its conversation
            // only, which selects them by name (`pip.ts`). Nor the switch for work on other computers: a session has it
            // only once a person switched it on (`otherComputers`).
            // PiP selects its own list by name. Change the defaults, not stored agent state, so existing sessions
            // follow the switch and turn back without losing their settings. Keep the checks on bash in either mode.
            get extensions() {
                const installed = app.#registry?.snapshot().installed();

                return app.freehand
                    ? installed?.filter(({ name }) =>
                          [
                              "pocket-core",
                              "pocket-freehand",
                              "pocket-plan",
                              "pocket-guard",
                          ].includes(name),
                      )
                    : installed?.filter(
                          ({ name }) =>
                              name !== PIP_EXTENSION &&
                              name !== PIP_COMPUTERS_EXTENSION &&
                              !OTHER_COMPUTERS_EXTENSIONS.includes(name),
                      );
            },
            get stream() {
                return stream();
            },
            get compaction() {
                return safe(compaction) ?? {};
            },
            get retry() {
                return safe(() => settings.getRetrySettings()) ?? {};
            },
            // Every message that waits goes in at once, so a queue of agents' messages and reports costs one turn, not
            // one each. Pi's own setting, when the owner set one, still wins.
            get steeringMode() {
                return safe(() => settings.getSettings().steeringMode) ?? "all";
            },
            get followUpMode() {
                return safe(() => settings.getSettings().followUpMode) ?? "all";
            },
        } as HarnessSettings;
    }

    /** What changed in the session list, as events for extensions (`host.on`). PiP's conversations send none. */
    #sessionEvents(before: Record<string, SessionMeta>, after: Record<string, SessionMeta>): void {
        const deactivated = new Set<string>();

        for (const [key, meta] of Object.entries(before)) {
            if (after[key] === undefined && meta.pip === undefined) {
                this.events.emit("session.removed", { conversationId: Number(key) });

                if (meta.cwd !== undefined) {
                    deactivated.add(meta.cwd);
                }
            }
        }

        const changed = Object.entries(after);

        // Tell extensions which session took over before announcing the archive of the original.
        for (const [key, meta] of changed) {
            if (
                before[key] === undefined &&
                meta.pip === undefined &&
                meta.replaces !== undefined
            ) {
                this.events.emit("session.replaced", {
                    from: meta.replaces.id,
                    to: Number(key),
                    by: meta.replaces.by,
                });
            }
        }

        for (const [key, meta] of changed) {
            const was = before[key];
            const conversationId = Number(key);

            if (meta.pip !== undefined) {
                continue;
            }

            if (was === undefined) {
                this.events.emit("session.created", {
                    conversationId,
                    cwd: meta.cwd,
                    ...(meta.createdBy === undefined ? {} : { createdBy: meta.createdBy }),
                    ...(meta.forkedFrom === undefined ? {} : { forkedFrom: meta.forkedFrom.id }),
                    ...(meta.linkedFrom === undefined ? {} : { linkedFrom: meta.linkedFrom.id }),
                });
                continue;
            }

            const link = meta.linkedFrom;
            const previousLead = was.linkedFrom?.id;

            if (
                meta.linkedMove !== undefined &&
                link !== undefined &&
                previousLead !== undefined &&
                previousLead !== link.id
            ) {
                this.events.emit("session.reparented", {
                    conversationId,
                    from: previousLead,
                    to: link.id,
                    by: meta.linkedMove.by,
                });
            }

            if ((meta.title ?? "") !== (was.title ?? "") && meta.title !== undefined) {
                this.events.emit("session.renamed", { conversationId, title: meta.title });
            }

            if ((meta.archived === true) !== (was.archived === true)) {
                // Its subagents too: none of them is kept warm, nor refreshed on the way.
                if (meta.archived === true) {
                    for (const each of this.conversationsOf(conversationId as ConversationId)) {
                        this.cacheKeeper.forget(Number(each), "the session was archived");
                    }
                }

                this.events.emit("session.archived", {
                    conversationId,
                    archived: meta.archived === true,
                });

                if (meta.archived === true && meta.cwd !== undefined) {
                    deactivated.add(meta.cwd);
                }
            }
        }

        if (deactivated.size > 0) {
            const activeCwds = new Set(
                Object.values(after)
                    .filter((meta) => meta.pip === undefined && meta.archived !== true)
                    .map((meta) => meta.cwd),
            );

            for (const cwd of deactivated) {
                if (!activeCwds.has(cwd)) {
                    void this.#disposeWorkspace(cwd);
                }
            }
        }
    }

    #disposeWorkspace(cwd: string): Promise<void> {
        const scheme = this.workspaceScheme(cwd);

        if (scheme === undefined) {
            return Promise.resolve();
        }

        const provider = this.#workspaceProviders.get(scheme)?.at(-1)?.provider;

        if (provider?.disposeWorkspace === undefined) {
            return Promise.resolve();
        }

        return Promise.resolve()
            .then(() => provider.disposeWorkspace!(cwd))
            .catch((error: unknown) => {
                this.#log(`Workspace dispose failed for ${cwd}: ${describe(error)}`);
            });
    }

    /**
     * When the server stops, each workspace that a session still uses is disposed (a sandbox saves its files), before
     * the modules' cleanups and their shorter limit: a save cut off there is lost.
     */
    async #closeWorkspaces(): Promise<void> {
        const cwds = new Set(
            Object.values(this.#sessions)
                .filter((meta) => meta.pip === undefined && meta.archived !== true)
                .map((meta) => meta.cwd)
                .filter(
                    (cwd): cwd is string =>
                        cwd !== undefined && this.workspaceScheme(cwd) !== undefined,
                ),
        );

        if (cwds.size === 0) {
            return;
        }

        let limit: NodeJS.Timeout | undefined;

        await Promise.race([
            Promise.all([...cwds].map((cwd) => this.#disposeWorkspace(cwd))),
            new Promise<void>((resolve) => {
                limit = setTimeout(resolve, WORKSPACE_CLOSE_LIMIT_MS);
            }),
        ]);
        clearTimeout(limit);
    }

    registerWorkspaceProvider(scheme: string, provider: WorkspaceProvider): () => void {
        if (
            !/^[a-z][a-z0-9+.-]+$/i.test(scheme) ||
            typeof provider?.env !== "function" ||
            typeof provider?.resolveCwd !== "function" ||
            (provider.isolated !== undefined && typeof provider.isolated !== "boolean") ||
            (provider.disposeWorkspace !== undefined &&
                typeof provider.disposeWorkspace !== "function") ||
            (provider.unavailable !== undefined && typeof provider.unavailable !== "function")
        ) {
            throw new Error("Invalid workspace provider registration");
        }

        const key = scheme.toLowerCase();
        const token = Symbol(key);
        const registrations = this.#workspaceProviders.get(key) ?? [];

        registrations.push({ token, provider });
        this.#workspaceProviders.set(key, registrations);
        this.refreshViews();

        return () => {
            const live = this.#workspaceProviders.get(key);
            const index = live?.findIndex((entry) => entry.token === token) ?? -1;

            if (index >= 0) {
                live!.splice(index, 1);

                if (live!.length === 0) {
                    this.#workspaceProviders.delete(key);
                }

                this.refreshViews();
            }
        };
    }

    workspaceScheme(cwd: string): string | undefined {
        return workspaceScheme(cwd);
    }

    /**
     * Why a session on `cwd` cannot accept new work now (e.g. a deleted sandbox or disabled workspace provider),
     * or undefined when the workspace is available.
     */
    workspaceUnavailable(cwd: string): string | undefined {
        const scheme = this.workspaceScheme(cwd);

        if (scheme === undefined) {
            return undefined;
        }

        const provider = this.#workspaceProviders.get(scheme)?.at(-1)?.provider;

        if (provider === undefined) {
            return scheme === "gondolin"
                ? "Gondolin sandboxes are turned off in Extensions."
                : undefined;
        }

        return typeof provider.unavailable === "function" ? provider.unavailable(cwd) : undefined;
    }

    /**
     * Whether `cwd` belongs to an isolated sandbox workspace. Unregistered URI schemes fail closed as isolated so
     * disabling or reloading a sandbox provider never exposes host tools.
     */
    isIsolatedWorkspace(cwd: string): boolean {
        const scheme = this.workspaceScheme(cwd);

        if (scheme === undefined) {
            return false;
        }

        const provider = this.#workspaceProviders.get(scheme)?.at(-1)?.provider;

        return provider === undefined || provider.isolated === true;
    }

    /** Whether a conversation (or its root session, for subagents) runs in an isolated sandbox workspace. */
    isIsolatedConversation(id: ConversationId): boolean {
        const root = this.rootOf(id);

        return (
            this.isIsolatedWorkspace(this.cwdOf(id)) ||
            (root !== id && this.isIsolatedWorkspace(this.cwdOf(root)))
        );
    }

    /** A workspace URI reaches a provider's machines and keys: they are the owner's. */
    requireWorkspaceOwner(user: User, cwd: string): void {
        if (!this.policy.mayUseWorkspaces(user) && this.workspaceScheme(cwd.trim()) !== undefined) {
            throw new HttpError(403, "Only the owner can use a remote workspace.");
        }
    }

    async resolveCwd(cwd: string, signal?: AbortSignal): Promise<string> {
        const scheme = this.workspaceScheme(cwd);

        if (scheme === undefined) {
            return this.workspace.checkDirectory(cwd);
        }

        const registration = this.#workspaceProviders.get(scheme)?.at(-1);

        // 400, not 503: an unknown scheme and a provider module that is off look the same here.
        // Only the owner can fix either one, and a retry does not help.
        if (registration === undefined) {
            throw new HttpError(
                400,
                `No workspace provider is registered for URI scheme ${scheme}`,
            );
        }

        signal?.throwIfAborted();
        const canonical = await registration.provider.resolveCwd(cwd, signal);

        if (this.#workspaceProviders.get(scheme)?.at(-1)?.token !== registration.token) {
            throw new HttpError(
                409,
                `Workspace provider ${scheme} changed while resolving the workspace URI`,
            );
        }

        signal?.throwIfAborted();

        if (typeof canonical !== "string" || this.workspaceScheme(canonical) !== scheme) {
            throw new Error(`Workspace provider ${scheme} returned an invalid canonical URI`);
        }

        return canonical;
    }

    /**
     * Where a conversation's commands run: its folder here, its workspace provider's env, or the computer its session
     * runs on.
     */
    envFor(id: ConversationId): ExecutionEnv {
        this.requireWorktreeNotReleased(id);

        return this.#wrapped(id, this.cwdOf(id));
    }

    /**
     * Whether a conversation's work waits on something that is not its own doing, which the stall watches count as no
     * stall and no quiet time: a provider's limit that must clear (`limit-gate.ts`), its turn to go on after a restart
     * (`resume-gate.ts`), or its linked computer being offline, where its tools wait until that computer is back
     * (`runners.ts`).
     */
    waitsOutside(id: ConversationId): boolean {
        if (
            this.resumes.waits(id) ||
            this.limits.waits().some((wait) => wait.conversationId === Number(id))
        ) {
            return true;
        }

        const runner = this.runnerOf(id);

        return runner !== undefined && !this.runners.link(runner).online;
    }

    /**
     * Where conversation `id` runs when it is not its session's place: the nearest subagent on its way up that a spawn
     * placed (`agent-computers.ts` `placeFor`), itself included, with that place. A subagent of a placed one runs where
     * that one does.
     */
    placeOf(
        id: ConversationId,
    ): { conversation: ConversationId; place: SubagentPlace } | undefined {
        let current: ConversationId | undefined = id;

        for (let depth = 0; depth < 32 && current !== undefined; depth++) {
            const place = this.#placed.get(current);

            if (place !== undefined) {
                return { conversation: current, place };
            }

            current = this.#parents.get(current);
        }

        return undefined;
    }

    /**
     * The computer a conversation's tools run on: its session's runner, for the session and every subagent under it,
     * but a subagent placed on another computer, and those under it (`placeOf`). Undefined: this machine.
     */
    runnerOf(id: ConversationId): string | undefined {
        const placed = this.placeOf(id);

        if (placed !== undefined) {
            return placed.place.computer === THIS_SERVER ? undefined : placed.place.computer;
        }

        return this.#sessions[String(this.rootOf(id))]?.runner;
    }

    /**
     * Whether session `id`'s agent may start work on other computers (`agent-computers.ts`
     * `OTHER_COMPUTERS_EXTENSIONS`): its top conversation selects those extensions. A person switches it on
     * (`commands.ts` `otherComputers`); it is off in every session that nobody switched.
     */
    otherComputers(id: ConversationId): boolean {
        const selected = this.#agents.get(this.rootOf(id))?.extensions;
        const names = Array.isArray(selected) ? selected : (selected?.add ?? []);

        return OTHER_COMPUTERS_EXTENSIONS.some((name) => names.includes(name));
    }

    /** The computer line of conversation `id`'s system prompt (`agent-computers.ts` `computersLine`). */
    computersLine(id: ConversationId): string | undefined {
        return computersLine(this, id);
    }

    /**
     * The computer subagent `id` runs on, for the subagents bar and board: its name, and `other` when it is not its
     * session's. Undefined while no computer is linked: every subagent then runs on this server, and a name on each
     * row would say nothing. `reader` reads it as they read the session's own computer (`computerFor`): a runner they
     * are not told of is "another computer". Undefined `reader`: the server itself, which knows every name.
     */
    subagentComputer(
        id: ConversationId,
        reader: Pick<User, "id"> | undefined,
    ): SubagentComputer | undefined {
        if (this.config.runners.length === 0) {
            return undefined;
        }

        const session = this.#sessions[String(this.rootOf(id))]?.runner ?? THIS_SERVER;
        const computer = this.placeOf(id)?.place.computer ?? session;

        return {
            // "This server" as a row names it; a runner as the session's own `runnerName` says it.
            name:
                computer === THIS_SERVER
                    ? this.computerTitle(computer)
                    : this.computerFor(reader, computer),
            ...(computer === session ? {} : { other: true as const }),
        };
    }

    /** How many sessions have a conversation at work on each computer now, by computer (`THIS_SERVER`, or a runner). */
    workingOn(): Map<string, number> {
        const sessions = new Map<string, Set<ConversationId>>();

        for (const id of this.#busy.keys()) {
            const computer = this.runnerOf(id) ?? THIS_SERVER;
            const there = sessions.get(computer) ?? new Set<ConversationId>();

            there.add(this.rootOf(id));
            sessions.set(computer, there);
        }

        return new Map([...sessions].map(([computer, there]) => [computer, there.size]));
    }

    /**
     * All subagents use their root session permission. A worktree keeps its source folder's permission: the worktree
     * is in that permission's own runner folder. `cwd` checks a move before it is saved. Old sessions ask once.
     */
    /**
     * A session's permission id on its computer (`runnerScope`), without the access check: for what shows or cleans up,
     * never for what runs there.
     */
    runnerPermission(id: ConversationId): string {
        const root = this.rootOf(id);
        const placed = this.placeOf(id);

        if (placed !== undefined) {
            return placed.place.permission ?? String(placed.conversation);
        }

        return this.#sessions[String(root)]?.runnerPermission ?? String(root);
    }

    /**
     * The other sessions that have session `id`'s permission on its computer (`runnerPermission`): a linked session
     * started in its source's folder with that source, and a session with the one that took its place (Undo). On the
     * computer they have one folder for their tasks' files, and one for their attached files, so each leaves the
     * others' alone (`background.ts`, `commands/sessions.ts`). None for a session on this server. `items`: the
     * catalogue to read; a commit gives its own, to decide with what it saves.
     */
    sharesPermission(
        id: ConversationId,
        items: Readonly<Record<string, SessionMeta>> = this.#sessions,
    ): ConversationId[] {
        const own = String(id);
        const meta = items[own];

        if (meta?.runner === undefined) {
            return [];
        }

        const permission = meta.runnerPermission ?? own;

        return Object.entries(items)
            .filter(
                ([key, each]) =>
                    key !== own &&
                    each.runner === meta.runner &&
                    (each.runnerPermission ?? key) === permission,
            )
            .map(([key]) => Number(key) as unknown as ConversationId);
    }

    runnerScope(id: ConversationId, cwd?: string) {
        const root = this.rootOf(id);
        const meta = this.#sessions[String(root)];
        const placed = this.placeOf(id);

        // A placed subagent, and those under it, has a permission and a folder of its own on its computer, and none of
        // its session's extra folders: it runs there only while the people it acts for may work there
        // (`agent-computers.ts` `requirePlaced`).
        if (placed !== undefined) {
            const folder = cwd ?? this.cwdOf(placed.conversation);

            requirePlaced(this, placed.conversation, placed.place, folder);

            return {
                [SCOPE_CONVERSATION]: placed.conversation,
                id: placed.place.permission ?? String(placed.conversation),
                folder,
                person: this.config.userById(this.policy.starter(meta ?? {}))?.name ?? "The owner",
            };
        }

        const current = this.cwdOf(root);
        const folder = cwd ?? current;
        const path =
            meta?.runner !== undefined && this.runners.link(meta.runner).platform().os === "windows"
                ? win32
                : posix;
        const relative =
            meta?.worktree === undefined ? undefined : path.relative(meta.worktree.path, folder);
        const inWorktree =
            relative !== undefined &&
            relative !== ".." &&
            !relative.startsWith(".." + path.sep) &&
            !path.isAbsolute(relative);
        const scopeFolder = inWorktree ? meta!.worktree!.source : folder;

        // A session runs only while its starter may still use the computer. If the session moved during an online
        // wait, also check that the starter may still work in the folder the run kept, or its worktree's source.
        if (meta?.runner !== undefined) {
            this.requireRun(
                meta.runner,
                [this.policy.starter(meta)],
                folder === current ? undefined : scopeFolder,
            );
        }

        const app = this;

        return {
            [SCOPE_CONVERSATION]: root,
            id: meta?.runnerPermission ?? String(root),
            folder: scopeFolder,
            person: this.config.userById(this.policy.starter(meta ?? {}))?.name ?? "The owner",
            // RunnerEnv can outlive a settings change or a reconnect. Read the grants at each send.
            get extra() {
                return app.#sessions[String(root)]?.extraFolders;
            },
            get extraFiles() {
                return app.#sessions[String(root)]?.extraFiles;
            },
        };
    }

    /**
     * The extensions a session on another computer runs with: the built-in list (`REMOTE_EXTENSIONS`), then the drop-ins
     * that say they work there (`export const remoteSessions = true`, `reload.ts`).
     */
    remoteExtensions(): string[] {
        return [...new Set([...REMOTE_EXTENSIONS, ...this.loader.remoteNames()])];
    }

    /**
     * What conversation `id` on another computer runs with: a subagent has its session's list, less its own; a session
     * keeps its switch for work on other computers (`otherComputers`).
     */
    #remoteListOf(id: ConversationId): string[] {
        const all = this.remoteExtensions();

        const parent = this.#parents.get(id);

        if (parent !== undefined) {
            // Refresh what can run there, but keep this spawn's decisions even after a module reload or a restart.
            const child = this.#subagentMeta.get(id);
            const leftOut = child && this.#subagents.get(parent)?.agents[child.name]?.leftOut;

            return all.filter(
                (name) => !REMOTE_SUBAGENT_WITHOUT.includes(name) && !leftOut?.includes(name),
            );
        }

        return this.otherComputers(id) ? [...all, ...OTHER_COMPUTERS_EXTENSIONS] : all;
    }

    /** `#tuneRemote` once a burst of extension changes settled (a reload of several drop-ins). */
    #tuneRemoteSoon(): void {
        // While the server starts, `open` tunes them once everything loaded.
        if (this.harness === undefined || this.#closing !== undefined) {
            return;
        }

        clearTimeout(this.#tuneTimer);
        this.#tuneTimer = setTimeout(() => {
            this.#tuneTimer = undefined;

            if (this.#closing !== undefined) {
                return;
            }

            void this.#tuneRemote().catch((error: unknown) => {
                this.#log(
                    `Sessions on other computers could not get their extensions: ${describe(error)}`,
                );
            });
        }, 200);
        this.#tuneTimer.unref();
    }

    /**
     * Give every conversation on another computer the list it runs with now (`remoteExtensions`): drop-ins that came or
     * went, and built-ins added to the list since it was made. One commit, only for those whose list differs.
     */
    async #tuneRemote(): Promise<void> {
        const stale = [...this.#agents]
            .filter(([id, agent]) => {
                if (this.runnerOf(id) === undefined || !Array.isArray(agent.extensions)) {
                    return false;
                }

                return JSON.stringify(agent.extensions) !== JSON.stringify(this.#remoteListOf(id));
            })
            .map(([id]) => id);

        if (stale.length === 0) {
            return;
        }

        await this.harness.commit(async (tx) => {
            for (const id of stale) {
                (await tx.doc(AgentDoc, id)).extensions = this.#remoteListOf(id);
            }
        }, context);
    }

    /**
     * Give every session whose switch for other computers is on all that the switch selects now
     * (`OTHER_COMPUTERS_EXTENSIONS`): one switched on by a version that selected fewer keeps working whole. One commit,
     * only for those that differ.
     */
    async #tuneOtherComputers(): Promise<void> {
        const whole = (extensions: AgentState["extensions"]) => switched(extensions, true);
        const stale = [...this.#agents]
            .filter(
                ([id, agent]) =>
                    this.otherComputers(id) &&
                    this.rootOf(id) === id &&
                    JSON.stringify(agent.extensions) !== JSON.stringify(whole(agent.extensions)),
            )
            .map(([id]) => id);

        if (stale.length === 0) {
            return;
        }

        await this.harness.commit(async (tx) => {
            for (const id of stale) {
                const agent = await tx.doc(AgentDoc, id);

                agent.extensions = whole(agent.extensions);
            }
        }, context);
    }

    /**
     * Note that files a message brought are being copied to session `id`'s computer (`commands.ts`): its turns and
     * tool calls wait for the copy (the Harness's `env`). Copies of one session run one after another.
     */
    uploadsCopied(id: ConversationId, copy: Promise<void>): void {
        const before = this.#uploads.get(id) ?? Promise.resolve();
        const after = before.then(() => copy).catch(() => {});

        this.#uploads.set(id, after);
        void after.then(() => {
            if (this.#uploads.get(id) === after) {
                this.#uploads.delete(id);
            }
        });
    }

    /**
     * A folder's environment, with what extensions add to each command and hide from its output in this session. A
     * session on another computer gets that computer's, never this machine's: when it is offline, what uses it waits.
     */
    #wrapped(id: ConversationId, cwd: string): ExecutionEnv {
        // Each command hides core's secrets as they are now.
        this.secrets.sync();

        const runner = this.runnerOf(id);
        const placed = runner === undefined ? this.placeOf(id) : undefined;

        // A subagent placed on this server: checked here at each use, as `runnerScope` checks one on a linked computer.
        if (placed !== undefined) {
            requirePlaced(this, placed.conversation, placed.place, this.cwdOf(placed.conversation));
        }

        const base =
            runner === undefined
                ? this.#env(id, cwd)
                : this.runners.env(runner, cwd, this.runnerScope(id, cwd));

        return withQuietLimit(
            wrapEnv(
                base,
                Number(id),
                cwd,
                this.isIsolatedWorkspace(cwd) ? undefined : this.commandEnvs,
                this.hidden,
            ),
            () => this.background.commandQuietMs,
            // An offline computer's command waits (`runners.ts`): that wait is no quiet time.
            runner === undefined ? undefined : () => !this.runners.link(runner).online,
        );
    }

    /**
     * The computers list changed (linked, removed, online, away, access): tell each person their list, and when one came or went,
     * everyone who sees its sessions (the session list's offline mark, a session's "offline, reconnecting…").
     */
    #runnersChanged(): void {
        const list = this.runners.list();

        this.#retunePip();

        for (const client of this.#clients) {
            // An empty list also clears computers this person can no longer use.
            client.send("runners", this.runners.list(client.user));

            const server = this.thisServer(client.user);

            if (server !== undefined) {
                client.send("this-server", server);
            }

            // The people list names the computers each person is in charge of: a runner linked, unlinked, or chosen
            // for changes what it says.
            this.#tellPeople(client, this.config.userById(client.user.id) ?? client.user);
        }

        const online = new Set(list.filter((runner) => runner.online).map((runner) => runner.id));
        const before = this.#runnersOnline;

        this.#runnersOnline = online;

        if (before.size === online.size && [...online].every((id) => before.has(id))) {
            return;
        }

        this.#scheduleSessions();

        for (const pending of this.#rooms.values()) {
            void pending.then(
                (room) => {
                    if (this.runnerOf(room.id) !== undefined) {
                        room.schedule();
                    }
                },
                () => {},
            );
        }
    }

    /**
     * A computer came or went, or who may use one changed: a PiP whose person now has two computers gets its part for
     * them, and one whose person has one again loses it (`pip.ts` `retune`). Not while the server starts (`open` tunes
     * every PiP once all is loaded) nor while it closes.
     */
    #retunePip(): void {
        if (this.harness !== undefined && this.#closing === undefined) {
            this.pip.retune();
        }
    }

    /** Which computers were online when the list last changed (`#runnersChanged`). */
    #runnersOnline = new Set<string>();

    #env(id: ConversationId, cwd: string): ExecutionEnv {
        const scheme = this.workspaceScheme(cwd);

        if (scheme !== undefined) {
            const provider = this.#workspaceProviders.get(scheme)?.at(-1)?.provider;

            if (provider === undefined) {
                throw new Error(`No workspace provider is registered for URI scheme ${scheme}`);
            }

            return provider.env(cwd);
        }

        return this.agentProcesses.env(Number(id), cwd);
    }

    // ─── Clients ────────────────────────────────────────────────────────────

    /** Access version used to tell whether a long-poll tab can still start from its queued hello. */
    get accessEpoch(): number {
        return this.#accessEpoch;
    }

    /** Check the current right to deliver an event, including one that was queued while it was allowed. */
    mayDeliver(user: User, event: string, data: unknown, conversation?: ConversationId): boolean {
        // `missing`, `switched`, and the `cached-view` stub are not tagged: they answer the tab's own
        // navigation or tell it to clear a lost session, so they must reach it even after access ends.
        if (conversation !== undefined && !this.canSee(user, conversation)) {
            return false;
        }

        if (event === "direct") {
            const person = (data as { person?: unknown } | null | undefined)?.person;

            return typeof person === "string" && this.policy.mayMessage(user, { id: person });
        }

        return true;
    }

    notice(
        level: "info" | "warning" | "error",
        message: string | ((reader?: User) => string),
        conversationId?: ConversationId,
    ): void {
        // Words for each reader (`computerFor`); the log has the server's own, with every name.
        const text = (reader?: User): string =>
            typeof message === "string" ? message : message(reader);

        this.#log(`[${level}] ${text()}`);

        for (const client of this.#clients) {
            // Server-wide notices can name this server's folders and sessions: only whoever may use this server gets
            // them. One about PiP reaches the tabs with its panel open too: the panel has no notices of its own.
            const reaches =
                conversationId === undefined
                    ? this.policy.mayUse(client.user, THIS_SERVER)
                    : (client.conversationId === conversationId ||
                          client.pip?.conversationId === conversationId) &&
                      this.canSee(client.user, conversationId);

            if (reaches) {
                client.send("notice", { level, message: text(client.user) }, conversationId);
            }
        }
    }

    /** Stop one running tool call, alone: its task is aborted, and its run goes on with the result that says so. */
    async stopToolCall(id: ConversationId, callId: string): Promise<boolean> {
        const live = await this.harness.snapshot(LiveDoc, id, context);
        const slot = [...(live?.tools ?? []), ...(live?.nestedTools ?? [])].find(
            (each) => each.callId === callId && each.status === "running",
        );

        if (slot?.taskId === undefined) {
            return false;
        }

        await this.harness.abortTask(slot.taskId, context);

        return true;
    }

    /** A notice for the owner's tabs alone: about what only they may change. */
    ownerNotice(level: "info" | "warning" | "error", message: string): void {
        this.#log(`[${level}] ${message}`);

        for (const client of this.#clients) {
            if (this.policy.isOwner(client.user)) {
                client.send("notice", { level, message });
            }
        }
    }

    /** A notice for one person's tabs, such as about a session they are in charge of. */
    noticeTo(
        userId: string,
        level: "info" | "warning" | "error",
        message: string,
        conversationId?: ConversationId,
    ): void {
        this.#log(`[${level}] ${message}`);

        for (const client of this.#clients) {
            if (client.user.id === userId) {
                client.send("notice", { level, message }, conversationId);
            }
        }
    }

    /** Conversations with a compaction going: its request may wait for a limit too. */
    readonly #compacting = new Set<ConversationId>();

    /** The conversation whose generation or compaction sends requests under a provider session id: only those wait. */
    async #conversationOfSession(sessionId: string): Promise<number | undefined> {
        for (const id of new Set([...this.#busy.keys(), ...this.#compacting])) {
            const mine = await this.harness
                .snapshot(ProviderDoc, id, context)
                .catch(() => undefined);

            if (mine?.sessionId === sessionId) {
                return Number(id);
            }
        }

        return undefined;
    }

    /** Conversations that were in a wait for a limit, or are now: their views and the session list show the change. */
    #limitWaiting = new Set<number>();

    /** A conversation's keep warm started, refreshed, or stopped: its session's view shows it. */
    #keepWarmChanged(id: ConversationId): void {
        void this.#rooms.get(this.rootOf(id))?.then(
            (open) => open.schedule(),
            () => {},
        );
    }

    #limitsChanged(): void {
        this.#usageChanged();

        const now = new Set(this.limits.waits().map((wait) => wait.conversationId));
        const changed = new Set([...this.#limitWaiting, ...now]);

        this.#limitWaiting = now;

        for (const id of now) {
            this.resumes.limited(id as unknown as ConversationId);
        }

        for (const id of changed) {
            this.#waitChanged(id as unknown as ConversationId);
        }
    }

    /** A conversation began to wait for something outside it, or waits no more: its views and the session list show it. */
    #waitChanged(id: ConversationId): void {
        if (this.#closing !== undefined) {
            return;
        }

        // A subagent's wait shows in its session's subagents bar too.
        for (const room of new Set([id, this.rootOf(id)])) {
            void this.#rooms.get(room)?.then(
                (open) => open.schedule(),
                () => {},
            );
        }

        this.#scheduleSessions();
    }

    /** Every open view builds itself again: what it shows from outside its documents changed (a model's sign-in). */
    refreshViews(): void {
        for (const pending of this.#rooms.values()) {
            void pending.then(
                (room) => room.schedule(),
                () => {},
            );
        }
    }

    /** A provider came or went, or its sign-in changed: refresh key eligibility and tell the owner's tabs. */
    providersChanged(): void {
        void this.syncUsageEligibility().finally(() => this.#usageChanged());
    }

    /** Every connected tab. */
    get clients(): ReadonlySet<Client> {
        return this.#clients;
    }

    /** Tell every browser to reload, after a web file changed. */
    reloadClients(file: string): void {
        for (const client of this.#clients) {
            client.send("reload", { file });
        }
    }

    /**
     * Start sending a tab its events. The tab may close during the waits here (opening a room, or the guard's status
     * right after a restart, when every browser reconnects at once): `detach` has then run, and the tab must not be added.
     */
    async attach(client: Client): Promise<void> {
        const arriving = !this.#online(client.user.id);

        this.#clients.add(client);
        const accessEpoch = this.#accessEpoch;
        const data = await this.hello(client.user);

        if (!this.#clients.has(client)) {
            return;
        }

        this.#sendHello(client, data, accessEpoch);
        this.#sendSessions(client, this.sessions(client.user));
        this.seen.attached(client);
        this.#sendPip(client);
        this.direct.tell(client);
        this.#sendUsage(client);

        if (this.policy.managesServer(client.user) && this.themes.failure !== undefined) {
            client.send("notice", { level: "warning", message: this.themes.failure });
        }

        if (arriving) {
            this.peopleChanged(client.user.id);
        }

        await this.#enter(client);
    }

    /**
     * Show a tab another session, or none (the list), on the connection it has (`connection`, the id its `hello`
     * carried): it leaves the room of the one it showed, and gets what the new one has as a new connection would, with
     * what it kept of it (`have`). No new connection means no hello, session list, or PiP state again, and nobody sees
     * this person leave and come back. `switched` goes first: every event of a session after it is the new one's. A switch
     * numbered `seq` below one already taken arrived late: it may get a first view to keep, but does not move the tab.
     * False when no such connection is open (it closed, or the server started again): the tab connects again instead.
     */
    switchTo(
        user: User,
        connection: string,
        id: ConversationId | undefined,
        have: Client["have"],
        seq: number,
    ): boolean {
        let found = false;

        for (const client of this.#clients) {
            if (client.user.id !== user.id || client.connection !== connection) {
                continue;
            }

            found = true;
            const last = client.switchSeq ?? -Infinity;

            if (seq <= last) {
                // A late switch cannot move the tab, but it can still finish its requested view.
                if (id !== undefined && seq < last) {
                    void this.#finishLeft(client, id, seq, have);
                }

                continue;
            }

            client.switchSeq = seq;
            const previous = client.conversationId;

            if (previous !== undefined) {
                this.#leaveRoom(client, previous);

                if (previous !== id) {
                    client.forget?.(previous);
                }
            }

            client.conversationId = id;

            if (have === undefined) {
                delete client.have;
            } else {
                client.have = have;
            }

            client.send("switched", { seq, conversationId: id ?? null });
            void this.#enter(client);

            if (id === undefined) {
                this.#scheduleSessions();
            }
        }

        return found;
    }

    /**
     * Put a tab in the room of the session it shows (`client.conversationId`), and send it what that session has: its
     * view, chat, notes, and browser. A later switch wins presence and the live view, but the earlier request can
     * still finish its first view for the device cache.
     */
    async #enter(client: Client): Promise<void> {
        const visit = (client.visit = (client.visit ?? 0) + 1);
        const { conversationId: id, have, switchSeq: seq = 0 } = client;

        if (id === undefined) {
            return;
        }

        if (!this.canSee(client.user, id)) {
            client.send("missing", {
                conversationId: id,
                message: "This session is not shared with you.",
            });
            // Keep the tab for app-wide events only: nothing about that conversation reaches it, and it is not "there".
            client.conversationId = undefined;

            return;
        }

        try {
            const room = await this.room(id);

            const cache = () => void this.#finishLeft(client, id, seq, have, room);

            if (!this.#clients.has(client) || client.visit !== visit) {
                this.releaseRoom(room);
                cache();

                return;
            }

            // The person's access can change while the room opens (`setAccess` evicts only tabs already there): asked
            // again now, as nothing of the session has gone yet.
            if (!this.canSee(client.user, id)) {
                this.releaseRoom(room);
                client.conversationId = undefined;
                client.send("missing", {
                    conversationId: id,
                    message: "This session is no longer shared with you.",
                });

                return;
            }

            room.keepOpen();
            room.clients.add(client);
            room.push(client, true, cache);
            client.send(
                "chat",
                { conversationId: room.id, full: true, messages: room.chat },
                room.id,
            );
            client.send("notes", { conversationId: room.id, ...room.notes }, room.id);
            // Also while the browser is off: turned on later, the panel has its state at once.
            client.send(
                "browser",
                this.#browserEvent(room.id, this.browsers.state(Number(room.id))),
                room.id,
            );

            for (const other of room.clients) {
                if (other !== client) {
                    room.push(other, false);
                }
            }

            room.pushPresence();
            this.#scheduleSessions();
        } catch (error) {
            if (client.visit === visit) {
                client.send("missing", { conversationId: id, message: describe(error) });
            } else {
                this.#cacheMiss(client, id, seq);
            }
        }
    }

    #cacheMiss(client: Client, id: ConversationId, seq: number): void {
        if (client.cacheViews && this.#clients.has(client)) {
            client.send("cached-view", { seq, conversationId: id });
        }
    }

    /** A superseded visit never joins a room. Check current rights again before sending its first view. */
    async #finishLeft(
        client: Client,
        id: ConversationId,
        seq: number,
        have: Client["have"],
        room?: Room,
    ): Promise<void> {
        const canSend = () => this.#clients.has(client) && client.conversationId !== id;

        if (client.cacheViews && process.env.PI_POCKET_SESSION_CACHE !== "off" && canSend()) {
            const user = this.config.userById(client.user.id);

            if (user !== undefined && this.canSee(user, id)) {
                try {
                    if (room === undefined) {
                        const answer = await this.firstView(user, id, have);

                        if (canSend()) {
                            client.send("cached-view", { seq, ...answer }, id);

                            return;
                        }
                    } else {
                        const view = room.firstView(user, have);

                        if (view !== undefined) {
                            client.send(
                                "cached-view",
                                { seq, user: helloUser(user), build: this.build, view },
                                id,
                            );

                            return;
                        }
                    }
                } catch {
                    // A first view that could not be read must not hold up a later visit.
                }
            }
        }

        this.#cacheMiss(client, id, seq);
    }

    detach(client: Client): void {
        if (!this.#clients.delete(client)) {
            return;
        }

        for (const id of client.peeks ?? []) {
            this.#unpeek(client, id);
        }

        client.peeks = undefined;
        this.widgetWatch.drop(client);
        this.#closePip(client);

        if (!this.#online(client.user.id)) {
            this.peopleChanged(client.user.id);
        }

        if (client.conversationId === undefined) {
            return;
        }

        this.#leaveRoom(client, client.conversationId);
    }

    /** Take a tab out of a conversation's room: the others see it go, and the room closes once no tab is left. */
    #leaveRoom(client: Client, id: ConversationId): void {
        void this.#rooms.get(id)?.then(
            (room) => {
                if (!room.clients.delete(client)) {
                    return;
                }

                if (!room.has(client.user.id)) {
                    room.setTyping(client.user.id, null);
                }

                room.pushPresence();
                room.schedule();
                this.#scheduleSessions();
                this.releaseRoom(room);
            },
            () => {},
        );
    }

    /**
     * The sessions a connection shows as peek tiles on its screen now, and the subagents its subagents bar shows. Each
     * gets short `peek` updates while it stays there; the rest stop, and their views close as they do when the last tab
     * leaves. Conversations this person may not see are left out. `connection` is the id its `hello` carried. A list
     * numbered `seq` below one already taken arrived late, and is dropped.
     */
    setPeeks(user: User, connection: string, ids: readonly ConversationId[], seq?: number): void {
        // Sessions, and the subagents of sessions: the subagents bar shows what each does now.
        const wanted = new Set(
            ids
                .filter(
                    (id) =>
                        this.#sessions[String(this.rootOf(id))] !== undefined &&
                        this.canSee(user, id),
                )
                .slice(0, MAX_PEEKS),
        );

        for (const client of this.#clients) {
            if (client.user.id !== user.id || client.connection !== connection) {
                continue;
            }

            if (seq !== undefined) {
                if (seq <= (client.peekSeq ?? -Infinity)) {
                    continue;
                }

                client.peekSeq = seq;
            }

            const had = client.peeks ?? new Set<ConversationId>();

            client.peeks = new Set(wanted);

            for (const id of had) {
                if (!wanted.has(id)) {
                    this.#unpeek(client, id);
                }
            }

            for (const id of wanted) {
                if (!had.has(id)) {
                    void this.#peek(client, id);
                }
            }
        }
    }

    /** The widgets a connection has open: it gets their events until it sends another list (`widget-watch.ts`). */
    setWidgets(
        user: User,
        connection: string,
        ids: readonly string[],
        seq: number,
        fresh: readonly string[] = [],
        live: Readonly<Record<string, LiveWish>> = {},
    ): void {
        for (const client of this.#clients) {
            if (client.user.id === user.id && client.connection === connection) {
                this.widgetWatch.set(client, ids, seq, fresh, live);
            }
        }
    }

    async #peek(client: Client, id: ConversationId): Promise<void> {
        let room: Room;

        try {
            room = await this.room(id);
        } catch {
            // A session that is gone has no tile to show.
            return;
        }

        // The tab left, or scrolled the tile away, while the view opened.
        if (!this.#clients.has(client) || client.peeks?.has(id) !== true) {
            this.releaseRoom(room);

            return;
        }

        // Scrolled away and back while the view opened: the first of the two calls added it already.
        if (room.peekers.has(client)) {
            return;
        }

        room.keepOpen();
        room.peekers.add(client);
        room.pushPeek(client);
    }

    #unpeek(client: Client, id: ConversationId): void {
        void this.#rooms.get(id)?.then(
            (room) => {
                if (room.peekers.delete(client)) {
                    this.releaseRoom(room);
                }
            },
            () => {},
        );
    }

    /**
     * A tab opened or closed its PiP panel. While it is open, the tab gets PiP's conversation as `pipview` events, from a
     * view of its own beside the one the tab shows, and counts as looking at PiP, so its answers push nothing. Opening
     * makes this person's PiP the first time. A request numbered `seq` below one already taken arrived late, and is
     * dropped.
     */
    async setPip(user: User, connection: string, on: boolean, seq?: number): Promise<void> {
        const id = on ? await this.pip.ensure(user) : undefined;

        for (const client of this.#clients) {
            if (client.user.id !== user.id || client.connection !== connection) {
                continue;
            }

            if (seq !== undefined) {
                if (seq <= (client.pipSeq ?? -Infinity)) {
                    continue;
                }

                client.pipSeq = seq;
            }

            if (client.pip !== undefined && client.pip.conversationId !== id) {
                this.#closePip(client);
            }

            if (id !== undefined && client.pip === undefined) {
                void this.#openPip(client, id);
            }
        }

        // Made just now: the tab learns its id from the PiP state.
        this.#scheduleSessions();
    }

    async #openPip(tab: Client, id: ConversationId): Promise<void> {
        const panel: Client = {
            id: tab.id,
            user: tab.user,
            connection: tab.connection,
            conversationId: id,
            get visible() {
                return tab.visible;
            },
            // The same code shows it: what the tab understands, the panel does.
            ...(tab.protocol === undefined ? {} : { protocol: tab.protocol }),
            sentEntries: new Set<number>(),
            orderKey: "",
            // Only the view: the panel has no chat, notes, or browser of its own.
            send: (event, data) => {
                if (event === "view") {
                    tab.send("pipview", data, id);
                }
            },
        };

        tab.pip = panel;
        let room: Room;

        try {
            room = await this.room(id);
        } catch (error) {
            if (tab.pip === panel) {
                tab.pip = undefined;
            }

            this.#log(`PiP's view did not open: ${describe(error)}`);

            return;
        }

        // The tab left, or closed the panel, while the view opened.
        if (!this.#clients.has(tab) || tab.pip !== panel) {
            this.releaseRoom(room);

            return;
        }

        room.keepOpen();
        room.clients.add(panel);
        room.push(panel, true);
    }

    #closePip(tab: Client): void {
        const panel = tab.pip;

        tab.pip = undefined;

        if (panel?.conversationId !== undefined) {
            this.#leaveRoom(panel, panel.conversationId);
        }
    }

    /**
     * Inspect local credentials for providers whose API-key shape determines whether on-demand usage applies
     * (e.g. MiniMax Coding Plan keys vs pay-as-you-go `sk-api-` keys). Never sends network requests.
     */
    async syncUsageEligibility(): Promise<void> {
        const configured = new Set(
            this.providers
                .list(true)
                .filter((provider) => provider.configured)
                .map((provider) => provider.id),
        );

        await Promise.all(
            [...KEY_INSPECTED_USAGE_PROVIDERS].map(async (providerId) => {
                if (!configured.has(providerId) && !this.models.hasConfiguredAuth(providerId)) {
                    this.#usageKeyEligible.delete(providerId);

                    return;
                }

                const resolved = await this.models.getAuth(providerId).catch(() => undefined);

                this.#usageKeyEligible.set(
                    providerId,
                    isUsableUsageToken(providerId, resolved?.auth.apiKey),
                );
            }),
        );
    }

    /**
     * The usage the owner sees: each connected provider (a sign-in or a key) with what its last response said about its
     * limits, and whether the limit gate holds it. Nothing is asked of any provider.
     */
    usageSnapshot(): UsageSnapshot {
        const now = Date.now();
        const known = new Map<
            string,
            { id: string; name: string; kind: UsageProvider["kind"]; refreshable?: true }
        >();
        const kindOf = (id: string): UsageProvider["kind"] =>
            this.models.isUsingOAuth(id) ? "subscription" : "key";

        const entryOf = (id: string, name: string, configured: boolean) => {
            const kind = kindOf(id);
            const refreshable =
                configured &&
                canRefreshUsage(id, kind) &&
                (!KEY_INSPECTED_USAGE_PROVIDERS.has(id) || this.#usageKeyEligible.get(id) === true);

            return {
                id,
                name,
                kind,
                ...(refreshable ? { refreshable: true as const } : {}),
            };
        };

        for (const provider of this.providers.list(true)) {
            if (provider.configured) {
                known.set(provider.id, entryOf(provider.id, provider.name, true));
            }
        }

        // A provider that answered but is not listed as signed in (a key in the environment) still has numbers.
        for (const id of this.usage.seen()) {
            if (!known.has(id) && !isExtraCodexAccount(id)) {
                known.set(
                    id,
                    entryOf(
                        id,
                        this.models.getProvider(id)?.name ?? id,
                        this.models.hasConfiguredAuth(id),
                    ),
                );
            }
        }

        const gates = this.limits
            .gates()
            .filter((gate) => gate.scope !== "request" && gate.accountId === undefined);

        return {
            at: now,
            providers: [...known.values()].map((provider) => {
                const mine = gates.filter((gate) => gate.provider === provider.id);
                const reach = (gate: (typeof mine)[number]) => gate.resetAt ?? gate.until;
                const whole = mine
                    .filter((gate) => gate.scope !== "model" || gate.modelId === undefined)
                    .sort((a, b) => b.until - a.until)[0];
                const single = new Map<
                    string,
                    { modelId: string; until: number; reason: string }
                >();

                for (const gate of mine) {
                    if (gate.scope === "model" && gate.modelId !== undefined) {
                        const before = single.get(gate.modelId);

                        if (before === undefined || reach(gate) > before.until) {
                            single.set(gate.modelId, {
                                modelId: gate.modelId,
                                until: reach(gate),
                                reason: gate.reason,
                            });
                        }
                    }
                }

                return this.usage.view(
                    provider,
                    whole === undefined ? undefined : { until: reach(whole), reason: whole.reason },
                    [...single.values()],
                );
            }),
        };
    }

    /** The usage, for who manages this server; undefined for anyone else: those who may open Providers may see it. */
    usageFor(user: User): UsageSnapshot | undefined {
        return this.policy.managesServer(user) ? this.usageSnapshot() : undefined;
    }

    /** Fetch fresh usage on demand for configured refreshable providers (or one named provider), subject to cooldown. */
    async refreshUsage(providerId?: string, signal?: AbortSignal): Promise<UsageRefreshResult> {
        await this.syncUsageEligibility();

        const refreshable = this.usageSnapshot()
            .providers.filter((provider) => provider.refreshable === true)
            .map((provider) => provider.id);
        const targets =
            providerId === undefined ? refreshable : refreshable.filter((id) => id === providerId);
        const outcome = await this.usageRefresher.refresh(targets, signal);

        return { ...this.usageSnapshot(), ...outcome };
    }

    /** Something about usage changed: the owner's tabs get it, at most once each 1.5 seconds. */
    #usageChanged(): void {
        if (this.#usageTimer !== undefined || this.#closing !== undefined) {
            return;
        }

        this.#usageTimer = setTimeout(() => {
            this.#usageTimer = undefined;
            let snapshot: UsageSnapshot | undefined;

            for (const client of this.#clients) {
                if (this.policy.managesServer(client.user)) {
                    snapshot ??= this.usageSnapshot();
                    this.#sendUsage(client, snapshot);
                }
            }
        }, 1_500);
        this.#usageTimer.unref();
    }

    /** Send a server manager's tab the usage, unless it is what the tab last got (apart from the time). */
    #sendUsage(
        client: Client,
        snapshot: UsageSnapshot | undefined = this.usageFor(client.user),
    ): void {
        if (snapshot === undefined || !this.policy.managesServer(client.user)) {
            return;
        }

        const json = JSON.stringify(snapshot.providers);

        if (json !== client.usageSent) {
            client.usageSent = json;
            client.send("usage", snapshot);
        }
    }

    /** Send a tab its person's PiP state, unless it is what the tab last got. */
    #sendPip(client: Client): void {
        const state = this.pip.state(client.user);
        const json = JSON.stringify(state);

        if (json !== client.pipSent) {
            client.pipSent = json;
            client.send("pip", state, state === null ? undefined : (state.id as ConversationId));
        }
    }

    /** A tab was hidden or shown: hidden tabs show their person as away, and let push notifications through. */
    setVisible(user: User, tab: string, visible: boolean): void {
        for (const client of this.#clients) {
            if (client.user.id !== user.id || client.id !== tab || client.visible === visible) {
                continue;
            }

            client.visible = visible;
            const id = client.conversationId;

            if (id !== undefined) {
                void this.#rooms.get(id)?.then(
                    (room) => room.pushPresence(),
                    () => {},
                );
            }
        }
    }

    #online(userId: string): boolean {
        for (const client of this.#clients) {
            if (client.user.id === userId) {
                return true;
            }
        }

        return false;
    }

    /**
     * Send a notification to this person's embedders (apps that show Pi Pocket and its notifications
     * themselves), over their live connections: Web Push cannot reach them. Each connected one gets
     * it; the embedder shows one per tag. Returns how many got it.
     */
    notifyEmbedders(
        userId: string,
        message: EmbedderMessage,
        conversationId?: ConversationId,
    ): number {
        // Web Push clips; an embedder takes the same, and the whole call for an approval.
        message = {
            ...message,
            title: message.title.slice(0, 200),
            body: message.body.slice(0, 1000),
        };
        let sent = 0;

        for (const client of this.#clients) {
            if (client.user.id === userId && client.embedder !== undefined) {
                client.send(client.embedder, message, conversationId);
                sent += 1;
            }
        }

        return sent;
    }

    /** Whether an embedder that shows notifications is connected, optionally for one person. */
    hasEmbedders(userId?: string): boolean {
        for (const client of this.#clients) {
            if (
                client.embedder !== undefined &&
                (userId === undefined || client.user.id === userId)
            ) {
                return true;
            }
        }

        return false;
    }

    /** Is this person looking at this conversation right now, in a visible tab? */
    watching(userId: string, id: ConversationId): boolean {
        for (const client of this.#clients) {
            if (
                client.user.id === userId &&
                (client.conversationId === id || client.pip?.conversationId === id) &&
                client.visible !== false
            ) {
                return true;
            }
        }

        // Assistant mode shows PiP's answer to a turn without its panel.
        return this.assistantTurns.following(userId, id);
    }

    /** Has this person a tab in view now, whatever it shows? A chat with one person pushes only when not. */
    looking(userId: string): boolean {
        for (const client of this.#clients) {
            if (client.user.id === userId && client.visible !== false) {
                return true;
            }
        }

        return false;
    }

    /** Change someone's name: shown at once on their messages, in the people lists, and on their avatar. */
    rename(user: User, name: string): void {
        this.config.updateUser(user.id, { name });
        this.peopleChanged();
        this.runners.changed();

        for (const pending of this.#rooms.values()) {
            void pending.then(
                (room) => room.has(user.id) && room.pushPresence(),
                () => {},
            );
        }
    }

    /** Set (bytes) or clear (undefined) someone's picture; everyone's lists show it at once. */
    setAvatar(user: User, bytes: Buffer | undefined): void {
        if (bytes === undefined) {
            removeAvatar(this.dataDir, user.id);
            this.config.updateUser(user.id, { avatar: undefined });
        } else {
            saveAvatar(this.dataDir, user.id, bytes);
            this.config.updateUser(user.id, { avatar: Date.now() });
        }

        this.peopleChanged();

        for (const pending of this.#rooms.values()) {
            void pending.then(
                (room) => room.has(user.id) && room.pushPresence(),
                () => {},
            );
        }
    }

    /** Someone came, went, or changed: remember when they were last here and tell everyone. */
    peopleChanged(userId?: string): void {
        if (userId !== undefined && this.config.userById(userId) !== undefined) {
            // Only a timestamp: a full disk must not stop the server on every connect and close.
            try {
                this.config.updateUser(userId, { lastSeen: Date.now() });
            } catch (error) {
                this.#log(`last seen not saved: ${describe(error)}`);
            }
        }

        for (const client of this.#clients) {
            const people = this.people(this.config.userById(client.user.id) ?? client.user);

            this.#peopleTold.set(client, JSON.stringify(people));
            client.send("users", people);
        }

        // A change of a role or a right can add or take away a chat with one person, and its count.
        this.direct.tell();
    }

    /**
     * What `viewer` is told of `person`'s rights (`rights.ts`): the ones they hold now (a user also a viewer's right,
     * which is theirs by role), and, where `viewer` may change them, what each one's switch offers (`access.ts`
     * `offer`): People draws a switch for each right offered, and holds no rule of its own. Nothing of the owner, who
     * has them all.
     */
    #rightsSaid(
        viewer: User,
        person: User,
    ): { rights?: PersonRight[]; offer?: Partial<Record<PersonRight, Offer>> } {
        if (this.policy.isOwner(person)) {
            return {};
        }

        const held = PERSON_RIGHTS.filter((right) => this.policy.has(person, right));
        const offer: Partial<Record<PersonRight, Offer>> = {};

        for (const right of PERSON_RIGHTS) {
            const said = this.policy.offer(viewer, person, right);

            if (said !== undefined) {
                offer[right] = said;
            }
        }

        return {
            ...(held.length === 0 ? {} : { rights: held }),
            ...(Object.keys(offer).length === 0 ? {} : { offer }),
        };
    }

    /** The people list each viewer's tab last got (`peopleChanged`, `#tellPeople`), as JSON. */
    readonly #peopleTold = new WeakMap<Client, string>();

    /** Send `client`, whose person is `user`, the people list as it is now, unless it is what their tab last got. */
    #tellPeople(client: Client, user: User): void {
        const people = this.people(user);
        const told = JSON.stringify(people);

        if (this.#peopleTold.get(client) !== told) {
            this.#peopleTold.set(client, told);
            client.send("users", people);
        }
    }

    /**
     * The people with access to this server as `viewer` may see them: who is online now, and when the others were last
     * here. People invited to one session see only those who share it, and not which sessions others are limited to.
     * A viewer has no list of the people here: they get themselves, the people they meet in the sessions they may see
     * (`#metBy`), and the people they may chat with (`access.ts` `mayMessage`); of those others the name and the
     * picture alone, which a message there shows anyway, and whether they may chat with them. Whether such a person is
     * here now is left out, not said as false: the app shows nothing of it, where a false would read as away.
     */
    people(viewer: User) {
        const scope = viewer.sessions;
        // Who manages people reads of everyone what the owner reads.
        const manages = this.policy.managesPeople(viewer);
        const met = this.policy.seesEveryone(viewer) ? undefined : this.#metBy(viewer);
        // Someone a viewer meets in a session, or may chat with: nothing of when they are here, or of what they may do.
        const bare = (each: User) => met !== undefined && each.id !== viewer.id;
        // The computers this viewer is told of (`runners.ts` `mayList`), in the order of the settings file: this server
        // first, which everyone knows by name, then the runners.
        const computers = [
            THIS_SERVER,
            ...this.config.runners
                .map((each) => each.id)
                .filter(
                    (id) => this.policy.mayUnlink(viewer, id) || this.policy.mayUse(viewer, id),
                ),
        ];

        // The names of the computers `each` is in charge of, of those (`access.ts` `inCharge`), as the Access sheet
        // names them ("This server" as a computer's own name). Left out when none, and for someone met bare.
        const inCharge = (each: User): { inCharge?: string[] } => {
            const names = bare(each)
                ? []
                : computers
                      .filter((id) => this.policy.inCharge(each, id))
                      .map((id) => this.computerTitle(id));

            return names.length === 0 ? {} : { inCharge: names };
        };

        return this.config.users
            .filter((each) =>
                met !== undefined
                    ? met.has(each.id) || this.policy.mayMessage(viewer, each)
                    : scope === undefined ||
                      each.sessions === undefined ||
                      each.sessions.some((id) => scope.includes(id)),
            )
            .map((each) => ({
                id: each.id,
                name: each.name,
                // The role, what the page asks of it, and the word it says of them (`access.ts` `said`).
                ...this.policy.said(each),
                ...(each.avatar === undefined ? {} : { avatar: each.avatar }),
                // The computers they are in charge of, by name: their page lists them.
                ...inCharge(each),
                ...(bare(each) ? {} : { online: this.#online(each.id) }),
                ...(each.lastSeen === undefined || bare(each) ? {} : { lastSeen: each.lastSeen }),
                // Which sessions they are limited to: only the ones this viewer may see themselves. An empty list still
                // says that they are limited.
                ...(each.sessions === undefined || scope !== undefined || bare(each)
                    ? {}
                    : {
                          sessions: each.sessions
                              .filter((id) => this.policy.maySee(viewer, id))
                              .map(Number),
                      }),
                // For the owner, who can remove it (a lost phone): that one is linked, never what it holds.
                ...(manages && each.authenticator?.confirmedAt !== undefined
                    ? { authenticator: true }
                    : {}),
                // How long a session's approval lasts after they used it (0: never ends), for the owner and themselves.
                ...(manages || viewer.id === each.id ? { approvalDays: approvalDays(each) } : {}),
                // Whether they have an authenticator linked (steering needs one), and may link computers.
                ...((manages || viewer.id === each.id) &&
                each.authenticator?.confirmedAt !== undefined
                    ? { hasCode: true }
                    : {}),
                // The rights they hold beyond their role (to link computers, invite people, manage people, keep sessions
                // warm, chat with one person, which a user has by role), for who manages people and for themselves; and
                // what each one's switch offers who may change them.
                ...(manages || viewer.id === each.id ? this.#rightsSaid(viewer, each) : {}),
                // A temporary account and its end, for who manages them, and for themselves.
                ...(each.temporary === true && (manages || viewer.id === each.id)
                    ? {
                          temporary: true,
                          ...(each.expiresAt === undefined ? {} : { expiresAt: each.expiresAt }),
                      }
                    : {}),
                // A user paused until they link an authenticator; never send the rights saved inside `paused`.
                ...(each.paused !== undefined && (manages || viewer.id === each.id)
                    ? { paused: true }
                    : {}),
                // Whether this viewer may chat with them (`direct.ts`): the Chat tab on their page.
                ...(this.policy.mayMessage(viewer, each) ? { mayMessage: true } : {}),
                // What this viewer asked for access with (`requestAccess`), for who manages people, who answers it, and
                // for themselves.
                ...(each.accessRequest !== undefined && (manages || viewer.id === each.id)
                    ? { request: { ...each.accessRequest } }
                    : {}),
            }));
    }

    /**
     * Whom viewer `viewer` meets: themselves, and everyone else who may see a session they may see. That takes in who
     * started it, while it is theirs: a session its starter may no longer use moves to who is in charge (`handOver`).
     * Nobody else: a viewer who was shown nothing meets nobody.
     */
    #metBy(viewer: User): Set<string> {
        const met = new Set([viewer.id]);

        for (const id of Object.keys(this.#sessions)) {
            if (!this.policy.maySee(viewer, id)) {
                continue;
            }

            for (const each of this.config.users) {
                if (!met.has(each.id) && this.policy.maySee(each, id)) {
                    met.add(each.id);
                }
            }
        }

        return met;
    }

    // ─── Access ─────────────────────────────────────────────────────────────

    /** A session's conversations: itself and the subagents under it that are known here. */
    conversationsOf(root: ConversationId): ConversationId[] {
        return [
            ...new Set([
                root,
                ...[...this.#agents.keys()].filter((id) => this.rootOf(id) === root),
            ]),
        ];
    }

    /** Known conversations by session, for callers that check many sessions in one pass. */
    conversationsByRoot(): Map<ConversationId, ConversationId[]> {
        const groups = new Map<ConversationId, ConversationId[]>();

        for (const id of this.#agents.keys()) {
            const root = this.rootOf(id);
            let group = groups.get(root);

            if (group === undefined) {
                group = [root];
                groups.set(root, group);
            }

            if (id !== root) {
                group.push(id);
            }
        }

        return groups;
    }

    /** The conversation that spawned a subagent's; undefined for any other conversation. */
    parentOf(id: ConversationId): ConversationId | undefined {
        return this.#parents.get(id);
    }

    /** Nothing more comes in this session: its Claude Code and its subagents' end, rather than wait for more. */
    endClaudeCode(session: number): void {
        this.claudeCode.end(
            (id) => Number(this.rootOf(id as unknown as ConversationId)) === session,
        );
    }

    /** The session a conversation belongs to: itself, or the session its subagent chain started from. */
    rootOf(id: ConversationId): ConversationId {
        let current = id;

        for (let depth = 0; depth < 32; depth++) {
            const parent = this.#parents.get(current);

            if (parent === undefined) {
                return current;
            }

            current = parent;
        }

        return current;
    }

    /**
     * The access policy over the live records: people and this server's settings from the config, runners from their
     * links and the folders given there, approvals from `folder-approvals.ts`, and sessions from the catalogue.
     */
    #makePolicy(): AccessPolicy {
        const config = this.config;
        const ownerId = () => this.ownerId();

        return new AccessPolicy({
            get ownerId() {
                return ownerId();
            },
            person: (id) => this.config.userById(id),
            computers: () => [THIS_SERVER, ...this.config.runners.map((each) => each.id)],
            name: (id) => this.computerName(id),
            computer: (id) => {
                const record = config.computer(id);

                if (record === undefined) {
                    return undefined;
                }

                return {
                    id,
                    linker: config.linkerOf(id) ?? "",
                    ...(record.stopAsking === true ? { stopAsking: true as const } : {}),
                    chosen: record.users ?? [],
                    leaving: record.leaving ?? [],
                    given: (person) => config.givenFolders(id, person),
                    sees: (person) => config.seenFolders(id, person),
                    seesUntil: (person) => config.seenUntil(id, person),
                    seesFrom: (person) => config.seenFrom(id, person),
                    givenBy: (person) => config.givenBy(id, person),
                    holders: (right) => config.rightHolders(id, right),
                };
            },
            approved: (id) => this.folderApprovals.live(id),
            session: (id) => {
                const root = String(this.rootOf(Number(id) as unknown as ConversationId));

                // A removed session is nobody's to see, and neither is a conversation of it (`session-cleanup.ts`).
                if (this.#removed.has(root) || this.#removed.has(id)) {
                    return undefined;
                }

                const held = this.#atSave ? this.#lineSessions.get(root) : undefined;
                const meta: AccessMeta | undefined =
                    held === undefined ? this.#sessions[root] : (held.meta ?? undefined);
                const folder = (): string => this.accessFolder(meta!);

                return meta === undefined
                    ? undefined
                    : {
                          id: root,
                          computer: meta.runner ?? THIS_SERVER,
                          createdAt: meta.createdAt,
                          ...(meta.createdBy === undefined ? {} : { createdBy: meta.createdBy }),
                          ...(meta.sharedWith === undefined ? {} : { sharedWith: meta.sharedWith }),
                          ...(meta.sharedBy === undefined ? {} : { sharedBy: meta.sharedBy }),
                          ...(meta.pip === undefined ? {} : { pip: meta.pip }),
                          // Read only when asked for (`access.ts` `#seesByFolder`): a worktree's takes a look at
                          // every session.
                          get folder() {
                              return folder();
                          },
                      };
            },
        });
    }

    /**
     * This server as the Runners sheet shows it (`access.ts` `THIS_SERVER`), to those who manage it: the owner, its
     * linker. Undefined for anyone else, who learns nothing of its people and folders.
     */
    thisServer(user: User): ServerView | undefined {
        if (!this.policy.mayManage(user, THIS_SERVER)) {
            return undefined;
        }

        const server = this.config.server;

        return {
            id: THIS_SERVER,
            name: this.computerTitle(THIS_SERVER),
            // The name it was given, for the field that changes it; left out while it is not named.
            ...(this.config.serverName === undefined ? {} : { named: this.config.serverName }),
            ...(this.config.computerShape(THIS_SERVER) === SERVER_SHAPE
                ? {}
                : { shape: this.config.computerShape(THIS_SERVER) }),
            ...(server.stopAsking === true ? { stopAsking: true as const } : {}),
            createdBy: this.ownerId(),
            users: (server.users ?? []).flatMap((id) => {
                const person = this.config.userById(id);

                return person === undefined
                    ? []
                    : [{ id, name: person.name, ...this.policy.said(person) }];
            }),
            given: Object.fromEntries(
                (server.users ?? []).map((id) => [
                    id,
                    [...this.config.givenFolders(THIS_SERVER, id)],
                ]),
            ),
            sees: Object.fromEntries(
                (server.users ?? []).map((id) => [
                    id,
                    [...this.config.seenFolders(THIS_SERVER, id)],
                ]),
            ),
            seen: Object.fromEntries(
                (server.users ?? []).map((id) => [id, this.policy.seenRoots({ id }, THIS_SERVER)]),
            ),
            seesUntil: Object.fromEntries(
                (server.users ?? []).map((id) => [
                    id,
                    { ...this.config.seenUntil(THIS_SERVER, id) },
                ]),
            ),
            seesFrom: Object.fromEntries(
                (server.users ?? []).map((id) => [
                    id,
                    { ...this.config.seenFrom(THIS_SERVER, id) },
                ]),
            ),
            rights: this.config.rightsOn(THIS_SERVER),
            gives: COMPUTER_RIGHTS.filter((right) =>
                this.policy.mayGiveRight(user, THIS_SERVER, right),
            ),
            inCharge: true,
            managers: this.#managersOf(THIS_SERVER),
            ...(server.settings?.downloads === undefined
                ? {}
                : { downloads: server.settings.downloads }),
        };
    }

    /** The ids of the people in charge of computer `id` by Manage this computer. */
    #managersOf(id: string): string[] {
        return this.config
            .rightHolders(id, "manages")
            .filter((person) => this.policy.inCharge({ id: person }, id));
    }

    /**
     * Before `user` starts a new session in `folder` on computer `computer` (undefined: this server): go on at once when
     * they are in charge of it or Stop asking is on, refuse a folder they were not given, or wait for an approval
     * (`folder-requests.ts`): their own code or Allow by who is in charge. Returns what keeps the approval for the new session
     * once it has an id, and what checks them again where the session is saved (`Approved`). `folder` is judged by its
     * real path: on this server it is resolved here, and the session is saved by that path too (`workspace.ts`
     * `checkDirectory`), so a link changed later gives nobody anything. A runner resolves its path there (`runners.ts`
     * `checkFolder`).
     */
    async approveStart(
        user: User,
        folder: string,
        signal?: AbortSignal,
        computer: string = THIS_SERVER,
    ): Promise<Approved> {
        const real = computer === THIS_SERVER ? await realFolder(folder) : folder;
        const decision = this.policy.folder(user, computer, real);

        if (decision.kind === "allow") {
            return {
                // Recheck the basis of the free approval, not just the right to work in the folder.
                check: () => {
                    const current = this.policy.folder(user, computer, real);

                    if (
                        current.kind !== "allow" ||
                        (decision.via === "inCharge"
                            ? current.via !== "inCharge"
                            : this.config.computer(computer)?.stopAsking !== true)
                    ) {
                        throw new HttpError(
                            403,
                            "This approval changed while the session was made. Start it again.",
                        );
                    }
                },
                keep: (session, cwd) =>
                    void this.folderApprovals.approve(
                        String(session),
                        { computer, folder: cwd },
                        "owner",
                        decision.by,
                        user,
                    ),
            };
        }

        if (decision.kind === "refuse") {
            throw new HttpError(403, decision.reason);
        }

        const answer = await this.folderRequests.ask(
            user,
            {
                computer,
                computerName: this.computerName(computer),
                folder: real,
                kind: "new",
            },
            signal,
        );

        return {
            // Unchosen, or the folder taken back, while the approval or the preparation waited: nothing is saved.
            check: () => this.policy.requireFolder(user, computer, real),
            keep: (session, cwd) =>
                void this.folderApprovals.approve(
                    String(session),
                    { computer, folder: cwd },
                    answer.method,
                    answer.by,
                    user,
                ),
        };
    }

    /** Extra folders require folder access, not separate approvals. The session itself has one approval. */
    async approveExtraFolders(
        user: User,
        runner: string | undefined,
        given: unknown,
        signal?: AbortSignal,
    ) {
        const { paths: folders, check } = await this.#approveExtraPaths(
            user,
            runner,
            given,
            "folder",
            signal,
        );

        return { folders, check };
    }

    /** Extra files use the same check on their real parent, but only the exact file is granted. */
    async approveExtraFiles(
        user: User,
        runner: string | undefined,
        given: unknown,
        signal?: AbortSignal,
    ) {
        const { paths: files, check } = await this.#approveExtraPaths(
            user,
            runner,
            given,
            "file",
            signal,
        );

        return { files, check };
    }

    async #approveExtraPaths(
        user: User,
        runner: string | undefined,
        given: unknown,
        kind: "folder" | "file",
        signal?: AbortSignal,
    ) {
        if (given !== undefined && !extraPathsOf(given)) {
            throw new HttpError(
                400,
                `Give up to ${MAX_EXTRA_PATHS} extra ${kind}s, each with a path and read or read-write access.`,
            );
        }

        signal?.throwIfAborted();
        const paths: ExtraPath[] = [];
        const folders = new Set<string>();
        const computer = runner ?? THIS_SERVER;

        if (given !== undefined && given.length > 0) {
            this.policy.requireStart(user, computer);
            const link = runner === undefined ? undefined : this.runners.link(runner);
            const info = await link?.infoNow();
            const path = (info === undefined ? process.platform === "win32" : info.os === "windows")
                ? win32
                : posix;

            if (given.some((entry) => !path.isAbsolute(entry.path))) {
                throw new HttpError(
                    400,
                    `Give each extra ${kind}'s absolute path on this computer.`,
                );
            }

            if (
                link !== undefined &&
                !(kind === "folder" ? link.supportsExtraFolders : link.supportsExtraFiles)
            ) {
                throw new HttpError(
                    409,
                    `Update the runner on ${link.name} to use extra ${kind}s.`,
                );
            }

            const data =
                runner === undefined
                    ? await realFolder(this.dataDir)
                    : await this.runners.realPath(runner, path.join(info!.home, ".pi-pocket"));

            for (const entry of given) {
                const real = await this.#checkExtraPath(runner, entry.path, kind);

                signal?.throwIfAborted();

                if (data !== undefined && inFolder(real, data)) {
                    throw new HttpError(
                        400,
                        `An extra ${kind} cannot be inside Pi Pocket's data folder.`,
                    );
                }

                if (paths.some((each) => each.path === real)) {
                    throw new HttpError(400, `An extra ${kind} can be added only once.`);
                }

                const folder = kind === "folder" ? real : path.dirname(real);

                this.policy.requireFolder(user, computer, folder);
                folders.add(folder);
                paths.push({ path: real, access: entry.access });
            }
        }

        return {
            paths,
            check: () => {
                signal?.throwIfAborted();

                for (const folder of folders) {
                    this.policy.requireFolder(user, computer, folder);
                }
            },
        };
    }

    async #checkExtraPath(
        runner: string | undefined,
        path: string,
        kind: "folder" | "file",
    ): Promise<string> {
        if (kind === "folder") {
            return runner === undefined
                ? this.workspace.checkDirectory(path)
                : this.runners.checkFolder(runner, path);
        }

        if (runner !== undefined) {
            return this.runners.checkFile(runner, path);
        }

        const real = await realpath(path).catch(() => undefined);

        if (real === undefined || !(await lstat(real).catch(() => undefined))?.isFile()) {
            throw new HttpError(
                400,
                `${path} must name an existing regular file on this computer.`,
            );
        }

        return real;
    }

    /**
     * A copy, a move, or a linked session that `user` makes from session `from` into `folder` on computer `computer`: it
     * needs the folder given to them (or who is in charge), and inherits `from`'s live approval, used by them. A locked
     * source is renewed first (`#renew`). Returns what keeps the approval for the new session.
     *
     * Staying in `from`'s own worktree counts as the folder that worktree came from (`#worktreeSource`): the worktree is
     * kept in the data folder, or under the runner's, which nobody is given. Only `from`'s: another session's worktree
     * is a folder like any other, given or not.
     */
    async approveFrom(
        user: User,
        from: ConversationId,
        folder: string,
        runner?: string,
        signal?: AbortSignal,
    ): Promise<Approved> {
        const computer = runner ?? THIS_SERVER;
        const real = computer === THIS_SERVER ? await realFolder(folder) : folder;
        const root = String(this.rootOf(from));
        const sameComputer = (this.policy.session(root)?.computer ?? THIS_SERVER) === computer;
        const own = this.cwdOf(from);
        const source =
            sameComputer && (inFolder(folder, own) || inFolder(real, own))
                ? this.#worktreeSource(computer, own)
                : undefined;

        const folderRule = () => this.policy.requireFolder(user, computer, source ?? real);

        folderRule();

        // From another computer, it starts as a new session there would. Its approval can wait for minutes: where the
        // copy is saved, the source must still be theirs to steer, as it was when they asked (`commands.ts`
        // `#requireForkable`). Not its approval: that is of the source's computer, and was never asked for here.
        if (!sameComputer) {
            const started = await this.approveStart(user, real, signal, computer);

            return {
                check: () => {
                    this.#requireNotRemoved(from);
                    started.check();
                    this.requireSteer(user, from);
                },
                keep: started.keep,
            };
        }

        await this.#requireApproval(from, user, signal);

        const inCharge = this.policy.inCharge(user, computer);
        // The approval is of the folder the worktree came from, as the source's own is (`#approvalFolder`).
        const approved = (cwd: string) => (source !== undefined && cwd === folder ? source : cwd);

        return {
            // Where it is saved: the folder is still theirs, and the source still theirs to steer, its approval live.
            check: () => {
                this.#requireNotRemoved(from);
                folderRule();
                this.requireSteer(user, from);
                this.requireLiveApproval(from, user);
            },
            // The copy inherits the source's approval; who is in charge gives one on their own clock when it has none.
            keep: (session, cwd) =>
                this.folderApprovals.get(root) === undefined
                    ? inCharge
                        ? void this.folderApprovals.approve(
                              String(this.rootOf(session)),
                              { computer, folder: approved(cwd) },
                              "owner",
                              user.id,
                              user,
                          )
                        : undefined
                    : void this.folderApprovals.inherit(
                          root,
                          String(this.rootOf(session)),
                          { computer, folder: approved(cwd) },
                          user,
                      ),
        };
    }

    /**
     * The folder the worktree at `folder` on computer `computer` came from, when `folder` is in a session's worktree
     * there; else undefined. A copy made without a worktree of its own works in its source's, and has no record of it.
     */
    #worktreeSource(computer: string, folder: string): string | undefined {
        // Even at a save, other sessions' worktrees are read from the published copy.
        // The sessions' record is replaced, never changed in place (`#committed`), so the list is good while it is the
        // same record. A list of sessions asks this once for each of them (`access.ts` `#seesByFolder`).
        if (this.#worktrees?.of !== this.#sessions) {
            this.#worktrees = {
                of: this.#sessions,
                list: Object.values(this.#sessions).flatMap((meta) =>
                    meta.worktree === undefined
                        ? []
                        : [
                              {
                                  computer: meta.runner ?? THIS_SERVER,
                                  path: meta.worktree.path,
                                  source: meta.worktree.source,
                              },
                          ],
                ),
            };
        }

        return this.#worktrees.list.find(
            (each) => each.computer === computer && inFolder(folder, each.path),
        )?.source;
    }

    /** Every session's worktree, as read from the sessions' record `of`. */
    #worktrees:
        | {
              of: Record<string, SessionMeta>;
              list: { computer: string; path: string; source: string }[];
          }
        | undefined;

    /** Whether `person` sees session `id` through its folder (`access.ts` `seesFolder`), whatever else gives it to them. */
    seesByFolder(person: Pick<User, "id">, id: ConversationId): boolean {
        const meta = this.#sessions[String(this.rootOf(id))];

        return (
            meta !== undefined &&
            meta.pip === undefined &&
            this.policy.seesFolder(
                person,
                meta.runner ?? THIS_SERVER,
                this.accessFolder(meta),
                meta.createdAt,
            )
        );
    }

    /** The computer and folder session `id` counts as working in, for an invite to that folder (`welcome`). */
    folderOf(id: ConversationId): { computer: string; path: string } | undefined {
        const meta = this.#sessions[String(this.rootOf(id))];

        return meta === undefined || meta.pip !== undefined
            ? undefined
            : { computer: meta.runner ?? THIS_SERVER, path: this.accessFolder(meta) };
    }

    /**
     * The folder session `meta`'s access is judged by: where its worktree came from, its own or the one it works in.
     * Its own counts only while it works in it. Moved to another folder, it is judged by that folder: the record of its
     * worktree stays, to remove the worktree later (`commands.ts` `removeWorktree`), and gives nobody anything.
     */
    accessFolder(meta: AccessMeta): string {
        const own =
            meta.worktree !== undefined && inFolder(meta.cwd, meta.worktree.path)
                ? meta.worktree.source
                : undefined;

        return own ?? this.#worktreeSource(meta.runner ?? THIS_SERVER, meta.cwd) ?? meta.cwd;
    }

    /**
     * When `person` last sent a message to Pi in top session `id` (`docs.ts` `SessionMeta.usedBy`). A session nobody
     * sent to since that was kept counts as used by its starter at its last activity. Undefined: never, as far as is
     * known.
     */
    usedAt(id: string, person: string): number | undefined {
        const meta = this.#sessions[id];

        if (meta === undefined) {
            return undefined;
        }

        return (
            meta.usedBy?.[person] ??
            (meta.usedBy === undefined && this.policy.starter(meta) === person
                ? meta.updatedAt
                : undefined)
        );
    }

    /**
     * Who manages `person` sets how long a session's approval lasts after they last used it (`APPROVAL_DAYS`); null: 7
     * days. The owner sets their own too. A user who manages people gives no longer a time than their own.
     */
    setApprovalDays(by: User, person: string, days: unknown): void {
        const target = this.config.userById(person);

        this.policy.requireManagePerson(by, target);

        if (target === undefined) {
            throw new HttpError(404, "No such person");
        }

        if (days !== null && !(APPROVAL_DAYS as readonly unknown[]).includes(days)) {
            throw new HttpError(400, `days must be one of ${APPROVAL_DAYS.join(", ")}, or null.`);
        }

        // 0 is "never ends": the longest there is.
        const length = (value: number) => (value === 0 ? Infinity : value);

        if (
            !this.policy.isOwner(by) &&
            length(days === null ? approvalDays({}) : (days as number)) > length(approvalDays(by))
        ) {
            throw new HttpError(403, "You can only give what you have yourself.");
        }

        this.config.updateUser(person, {
            approvalDays: days === null ? undefined : (days as number),
        });
        this.peopleChanged();
        this.#approvalsChanged();
    }

    /** The owner's id. */
    ownerId(): string {
        return this.config.owner?.id ?? "";
    }

    /** Who started conversation `id`'s session (its top session's starter, by the policy's one rule `starter`). */
    starterOf(id: ConversationId): string {
        return this.policy.starter(this.#sessions[String(this.rootOf(id))] ?? {});
    }

    /**
     * A computer's name inside a sentence ("Only Ana, who is in charge of Monolith, …"): a linked computer's name, and
     * this server's once it has one (`ConfigStore.serverName`); "this server" until then.
     */
    computerName(computer: string): string {
        return computer === THIS_SERVER
            ? (this.config.serverName ?? UNNAMED_SERVER.inSentence)
            : this.runners.name(computer);
    }

    /** A computer's name where it stands alone (a row, a head, a list): as `computerName`, with "This server". */
    computerTitle(computer: string): string {
        return computer === THIS_SERVER
            ? (this.config.serverName ?? UNNAMED_SERVER.name)
            : this.runners.name(computer);
    }

    /**
     * A computer's name as `reader` is told it, with a session they see: a runner's name only when they are told of it
     * (`access.ts` `lists`), and "another computer" otherwise ("Another computer" with `title`, where it stands alone
     * or starts a sentence), so a person invited to one session there does not learn it. This server keeps its name
     * (`computerTitle` with `title`, else `computerName`): everyone signed in knows it. No `reader`: the server itself
     * (its log), which knows every name.
     */
    computerFor(reader: Pick<User, "id"> | undefined, computer: string, title = false): string {
        if (computer === THIS_SERVER) {
            return title ? this.computerTitle(computer) : this.computerName(computer);
        }

        return reader === undefined || this.policy.lists(reader, computer)
            ? this.runners.name(computer)
            : title
              ? ANOTHER_COMPUTER.name
              : ANOTHER_COMPUTER.inSentence;
    }

    /**
     * Name this server, or with null or an empty name, take its name away (`POST /api/runners/this-server/settings`).
     * For who is in charge of it, as its other settings are. Every tab learns the name at once (`server-name`), and
     * the lists that name computers are sent again.
     */
    nameServer(user: User, name: string | null): void {
        this.policy.requireManage(user, THIS_SERVER);

        const clean = name === null ? "" : cleanComputerName(name);

        // No two computers of one name: a list with two rows of it tells nobody which is which.
        if (clean !== "" && this.config.runners.some((each) => each.name === clean)) {
            throw new HttpError(
                409,
                `A computer named ${clean} is already linked. Choose another name.`,
            );
        }

        if (!this.config.setServerName(clean === "" ? null : clean)) {
            return;
        }

        for (const client of this.#clients) {
            client.send("server-name", { name: this.config.serverName ?? null });
        }

        // This server's record, and the people list, which names the computers each person is in charge of.
        this.runners.changed();
    }

    /**
     * The folder a session's approval is of: where it came from, not its own worktree (kept in the data folder, or under
     * the runner's), which no one was given.
     */
    #approvalFolder(id: ConversationId): string {
        const meta = this.#sessions[String(this.rootOf(id))];

        return meta === undefined ? this.cwdOf(id) : this.accessFolder(meta);
    }

    /**
     * Before `user` sends to session `id`, changes its settings, or edits its tasks (`requireDriver`): its approval must
     * be live (`access.ts` `steer`), and their use resets its clock. A locked session waits for a renewal (`#renew`),
     * until `signal` says the caller gave up.
     */
    async #requireApproval(id: ConversationId, user: User, signal?: AbortSignal): Promise<void> {
        const root = String(this.rootOf(id));
        const facts = this.policy.session(root);

        if (facts === undefined || facts.pip !== undefined) {
            return;
        }

        if (this.policy.steer(user, root) === "allow") {
            // Any use resets its clock to the user's time. Who is in charge renews it just by using it.
            if (
                !this.folderApprovals.use(root, user) &&
                this.policy.inCharge(user, facts.computer)
            ) {
                this.folderApprovals.approve(
                    root,
                    { computer: facts.computer, folder: this.#approvalFolder(id) },
                    "owner",
                    user.id,
                    user,
                );
            }

            return;
        }

        await this.#renew(id, user, signal);
    }

    /**
     * Renew locked session `id`'s approval for `user`: its starter with their own code, or Allow by who is in charge of
     * its computer. Anyone else who shares it asks, and only who is in charge can allow it.
     */
    async #renew(id: ConversationId, user: User, signal?: AbortSignal): Promise<void> {
        const root = String(this.rootOf(id));
        const facts = this.policy.session(root);

        if (facts === undefined) {
            return;
        }

        const answer = await this.folderRequests.ask(
            user,
            {
                computer: facts.computer,
                computerName: this.computerName(facts.computer),
                folder: this.#approvalFolder(id),
                kind: "renew",
                session: root,
                title: this.sessionMeta(this.rootOf(id))?.title ?? "New session",
            },
            signal,
            this.policy.mayRenewWithCode(user, root),
        );

        // Renewed another way meanwhile (someone else's request, its row): this person only uses it.
        if (this.policy.steer(user, root) === "allow" && this.folderApprovals.use(root, user)) {
            return;
        }

        this.folderApprovals.approve(
            root,
            { computer: facts.computer, folder: this.#approvalFolder(id) },
            answer.method,
            answer.by,
            user,
        );
    }

    /**
     * Who is in charge renews session `id` from its row (Allow, no code), or its starter with `code`: no one has to be
     * waiting on it.
     */
    renewApproval(user: User, id: ConversationId, code?: string): Promise<void> | void {
        const root = String(this.rootOf(id));
        const facts = this.policy.session(root);

        this.requireSee(user, id);

        if (facts === undefined) {
            throw new HttpError(404, "This session is not shared with you.");
        }

        const target = { computer: facts.computer, folder: this.#approvalFolder(id) };

        if (this.policy.mayRenewFree(user, root)) {
            this.folderApprovals.approve(root, target, "owner", user.id, user);

            return;
        }

        if (code === undefined || !this.policy.mayRenewWithCode(user, root)) {
            throw new HttpError(
                403,
                `Only its starter, with their own code, or whoever is in charge of ${this.computerFor(user, facts.computer)} can renew it.`,
            );
        }

        return this.approvalMethods
            .verify(user, user, { method: "totp", code })
            .then(
                (method) => void this.folderApprovals.approve(root, target, method, user.id, user),
            );
    }

    /** `user` revokes session `id`'s approval: its starter, or who is in charge. The session locks until renewed. */
    revokeApproval(user: User, id: ConversationId): void {
        const root = String(this.rootOf(id));
        const facts = this.policy.session(root);

        this.folderApprovals.revoke(
            root,
            facts !== undefined &&
                this.policy.maySee(user, root) &&
                (this.policy.starter(facts) === user.id || this.policy.mayRenewFree(user, root)),
        );
    }

    /**
     * Session `to` took session `from`'s place, as `user` asked (Undo: `commands.ts` `undo`). Nothing new is given, and
     * nothing is lost: `to` gets `from`'s live approval, used now by `user`; the people invited to `from` alone are
     * invited to `to` as well; and an invite to `from` that nobody used yet leads to `to`. Its starter and the people it
     * is shared with are saved with it (`#initFork`).
     */
    replaced(from: ConversationId, to: ConversationId, user: User): void {
        const old = String(from);
        const next = String(to);

        this.folderApprovals.inherit(
            String(this.rootOf(from)),
            next,
            { computer: this.runnerOf(from) ?? THIS_SERVER, folder: this.#approvalFolder(from) },
            user,
        );

        let changed = this.config.moveInvites(old, next);

        for (const person of this.config.users) {
            if (person.sessions?.includes(old) === true && !person.sessions.includes(next)) {
                this.config.updateUser(person.id, { sessions: [...person.sessions, next] });
                void this.refreshUser(person.id);
                changed = true;
            }
        }

        if (changed) {
            this.accessChanged();
            this.peopleChanged();
        }
    }

    /**
     * May session `id`'s tasks (webhooks, schedules, watches, outside data that comes in: `inbox.ts`) run now. "Tasks
     * expire with the session" off (the default): they run for good once set up. On: while its approval is live, or the
     * 7 days of grace after it ended (with a reminder each day to its starter and who is in charge), then they pause
     * until someone renews it, and those two hear it once. A revoke ends it then, so the 7 days count from the revoke. A
     * session with no approval at all (from before approvals) counts as ended when the switch went on, or when it
     * started if that was later. Who is in charge of its computer, and a PiP, never need one. On a blocked computer
     * (`access.ts` `blocked`) no task runs: they wait until its linker prompts again. In a fenced session (`fenced`)
     * none runs either.
     */
    tasksMayRun(id: ConversationId): boolean {
        const root = String(this.rootOf(id));
        const facts = this.policy.session(root);

        if (facts === undefined || this.policy.blocked(facts.computer) || this.fenced(id)) {
            return false;
        }

        const starter = this.policy.starter(facts);

        if (
            this.config.server.tasksExpire !== true ||
            facts.pip !== undefined ||
            this.policy.inCharge({ id: starter }, facts.computer)
        ) {
            return true;
        }

        const approval = this.folderApprovals.get(root);
        const ended =
            approval === undefined
                ? Math.max(
                      this.config.server.tasksExpireSince ?? 0,
                      this.sessionMeta(this.rootOf(id))?.createdAt ?? 0,
                  )
                : this.folderApprovals.expiresAt(approval);

        if (ended === null || ended > this.now()) {
            return true;
        }

        const pausedAt = ended + TASK_GRACE_MS;
        const left = Math.ceil((pausedAt - this.now()) / DAY_MS);
        const reminded = this.folderApprovals.remindedAt(root);

        // Once a day of the week of grace, who is in charge and its starter hear how long its tasks have; and once
        // more when they pause. Then nothing: a task that asks each few minutes does not ring every day for good.
        if (
            reminded === undefined ||
            (reminded < pausedAt && (this.now() >= pausedAt || this.now() - reminded >= DAY_MS))
        ) {
            this.folderApprovals.reminded(root, this.now());
            this.alerts.tasksEnding(
                [starter, ...this.policy.inChargePeopleOf(root)],
                root,
                this.sessionMeta(this.rootOf(id))?.title ?? "New session",
                Math.max(0, left),
            );
        }

        return left > 0;
    }

    /** Turn "Tasks expire with the session" on or off. */
    setTasksExpire(user: User, on: boolean): void {
        this.policy.requireManagesServer(user);

        this.config.setTasksExpire(on, this.now());
        this.peopleChanged();
    }

    /** The approvals `user` may list: of sessions they started, and on computers they are in charge of. */
    sessionApprovals(user: User): ApprovalView[] {
        return this.folderApprovals.list((approval) => {
            const facts = this.policy.session(approval.session);

            return (
                facts !== undefined &&
                this.policy.maySee(user, approval.session) &&
                (this.policy.starter(facts) === user.id ||
                    this.policy.inCharge(user, facts.computer))
            );
        });
    }

    /**
     * After the commit of `handTasks`: where Pi worked for `person` in a session they lost, in it and its subagents, it
     * now works for who has its tasks, until someone writes.
     */
    worksFor(person: string, lost: ReadonlyMap<string, string>): void {
        for (const [id, to] of lost) {
            this.attribution.handedOver(Number(id) as unknown as ConversationId, person, to);
        }
    }

    /**
     * At startup: each session on this server is saved by the folder it really works in, links followed, as a new one
     * is (`workspace.ts` `checkDirectory`) and as a runner's is (`runners.ts` `checkFolder`). One started through a
     * link was once saved by the link's path, and counted as in the link's folder: for who accesses all sessions in a
     * folder (`access.ts` `seesFolder`), and for whose it stays (`handOver`). Where Pi works is the truth: a session's
     * record that names another folder was left behind, and follows. A folder that is not there stays as written. Its
     * worktree's folders are real paths too.
     *
     * Then what follows from a session's folder: its approval names it, and where the folder a session is judged by
     * changed, its starter and the people who access all sessions in a folder here keep only what is still theirs
     * (`handOver`). Only people chosen here: what anyone else has waits for them as it is.
     */
    async #realFolders(): Promise<void> {
        const changes = new Map<
            string,
            { cwd: string; agent: boolean; worktree?: NonNullable<SessionMeta["worktree"]> }
        >();
        const before = new Map<string, string>();

        for (const [key, meta] of Object.entries(this.#sessions)) {
            const at = this.#agents.get(Number(key) as unknown as ConversationId)?.cwd;
            const works = at ?? meta.cwd;

            if (
                meta.runner !== undefined ||
                meta.pip !== undefined ||
                workspaceScheme(works) !== undefined
            ) {
                continue;
            }

            const cwd = await realFolder(works);
            const worktree =
                meta.worktree === undefined
                    ? undefined
                    : {
                          ...meta.worktree,
                          path: await realFolder(meta.worktree.path),
                          source: await realFolder(meta.worktree.source),
                      };
            const moved =
                worktree !== undefined &&
                (worktree.path !== meta.worktree?.path || worktree.source !== meta.worktree.source);

            if (cwd !== meta.cwd || cwd !== works || moved) {
                changes.set(key, {
                    cwd,
                    agent: at !== undefined && cwd !== at,
                    ...(moved ? { worktree } : {}),
                });
                before.set(key, this.accessFolder(meta));
            }
        }

        if (changes.size === 0) {
            return;
        }

        await this.commit(async (tx) => {
            const sessions = await this.sessionsIn(tx);

            for (const [key, change] of changes) {
                const meta = sessions.items[key];

                if (meta === undefined) {
                    continue;
                }

                meta.cwd = change.cwd;

                if (change.worktree !== undefined) {
                    meta.worktree = change.worktree;
                }

                if (change.agent) {
                    await configureAgent(tx, Number(key) as unknown as ConversationId, {
                        cwd: change.cwd,
                    });
                }
            }
        }, context);

        const chosen = this.config.server.users ?? [];
        const people = new Set<string>();

        for (const key of changes.keys()) {
            const meta = this.#sessions[key];

            if (meta === undefined) {
                continue;
            }

            const folder = this.accessFolder(meta);

            this.folderApprovals.moved(key, folder);

            if (folder === before.get(key)) {
                continue;
            }

            people.add(this.policy.starter(meta));

            for (const each of chosen) {
                if (this.config.seenFolders(THIS_SERVER, each).length > 0) {
                    people.add(each);
                }
            }
        }

        for (const person of people) {
            if (chosen.includes(person)) {
                await this.accessChanges.handOver(person, THIS_SERVER);
            }
        }

        this.#log(
            `[info] Folders: ${changes.size} sessions are now saved by the folder they really work in.`,
        );
    }

    /** Each person's tabs hear the approvals they may list. */
    #approvalsChanged(): void {
        for (const client of this.#clients) {
            client.send("folder-approvals", this.sessionApprovals(client.user));
        }
    }

    /** Each person's tabs hear their own requests, and those on computers they are in charge of. */
    #folderRequestsChanged(): void {
        for (const client of this.#clients) {
            client.send("folder-requests", this.folderRequests.list(client.user));
        }
    }

    /**
     * Each person's tabs hear the projects that wait for them to decide. Everyone hears, with an empty list too: a tab
     * whose session waits reads its project's trust again.
     */
    #trustRequestsChanged(): void {
        for (const client of this.#clients) {
            client.send("trust-requests", this.trustRequests.list(client.user));
        }
    }

    /** End the trust requests whose asker no longer prompts in their session: removed, a viewer now, or it is gone. */
    pruneTrustRequests(): void {
        this.trustRequests.prune((request) =>
            this.policy.maySteer({ id: request.person }, request.session),
        );
    }

    /**
     * May `user` browse this server's folders, to choose one for a new session (`access.ts` `mayBrowse`): whoever the
     * owner chose for this server, and steers. A session's own folder, in its Files panel, follows the session instead.
     */
    requireBrowse(user: User): void {
        this.policy.requireBrowse(user, THIS_SERVER);
    }

    /**
     * A session on another computer acts there as the person who started it: only while they may still use it
     * (`access.ts` `mayStart`). Who leaves a computer hands their sessions there to who is in charge (`handOver`).
     * `reader`: the person the refusal goes to, who reads the computer's name only when told of it (`computerFor`).
     */
    requireRunnerAccess(meta: SessionMeta, reader?: Pick<User, "id">): void {
        if (meta.runner !== undefined) {
            this.requireRun(meta.runner, [this.policy.starter(meta)], undefined, reader);
        }
    }

    /**
     * Refuse work for `people` on computer `computer` (in `folder`, when given) that may no longer run there, with the
     * words of the policy's one rule (`access.ts` `runRefusal`): a session on a runner (`requireRunnerAccess`) and a
     * placed subagent (`agent-computers.ts` `requirePlaced`) both ask here. `reader`: the person the refusal goes to,
     * who reads the computer's name only when told of it (`computerFor`).
     */
    requireRun(
        computer: string,
        people: readonly string[],
        folder?: string,
        reader?: Pick<User, "id">,
    ): void {
        const refusal = this.policy.runRefusal(computer, people, folder);

        if (refusal === undefined) {
            return;
        }

        switch (refusal.kind) {
            case "removed":
                throw new HttpError(
                    403,
                    "The computer this session ran on was removed from this server, so it cannot run there.",
                );
            // Its linker was made a viewer: nothing runs there, whoever started it.
            case "blocked":
                throw new HttpError(
                    403,
                    this.runners.blockedReason(computer, this.computerFor(reader, computer, true)),
                );
            case "person":
                throw new HttpError(
                    403,
                    `${this.config.userById(refusal.person)?.name ?? "The person who started this session"} can no longer use ${this.computerFor(reader, computer)}, so this session cannot run there.`,
                );
        }
    }

    /**
     * May `user` see session `id` (any conversation of its tree): the access policy decides (`access.ts` `maySee`).
     */
    canSee(user: User, id: ConversationId): boolean {
        return this.policy.maySee(user, String(id));
    }

    /**
     * Resolve the recorded person again before deferred work acts: who they are now, while they may still steer
     * session `id` (`access.ts` `maySteer`: they see it, and are no viewer, so not paused either). A removed session or
     * person grants no access.
     */
    steeringUser(id: ConversationId, personId: string | undefined): User | undefined {
        const person = personId ? this.config.userById(personId) : undefined;

        return person !== undefined &&
            this.sessionMeta(this.rootOf(id)) !== undefined &&
            this.policy.maySteer(person, String(id)) &&
            this.blockedOf(id) === undefined
            ? person
            : undefined;
    }

    requireSee(user: User, id: ConversationId): void {
        this.policy.requireSee(user, String(id));
    }

    /**
     * May `user` steer session `id`: see it, and be no viewer (`access.ts` `maySteer`). Viewers read, chat, and react;
     * they never make Pi do anything. With no session, only the role counts: the session's own check comes first.
     */
    requireSteer(user: User, id?: ConversationId): void {
        if (id !== undefined) {
            this.policy.requireSteer(user, String(id));

            return;
        }

        if (!this.policy.prompts(user)) {
            throw new HttpError(403, "Viewers cannot prompt. Ask to be made a user.");
        }
    }

    /**
     * While take turns is on, only the driver sends to Pi or changes its settings. And the session's approval must be
     * live (`#requireApproval`), or renewed now. `task`: one of its tasks runs (`tasksMayRun` decides), not a person.
     * With the save `tx`, for a save that must not go through once `user` lost the session or the wheel: the wheel is
     * read in that save, and nobody waits or is asked: a session whose approval ended is refused (`requireLiveApproval`).
     */
    async requireDriver(id: ConversationId, user: User, task?: boolean, tx?: Tx): Promise<void> {
        // First, so who may not see the session learns nothing of its computer.
        await this.requireTurn(id, user, tx);
        this.#requireUnblocked(id, user);

        this.requireReach(user, id);

        if (task !== true) {
            if (tx === undefined) {
                await this.#requireApproval(id, user);
            } else {
                this.requireLiveApproval(id, user);
            }
        } else if (this.fenced(id)) {
            throw new HttpError(409, FENCED);
        } else if (!this.tasksMayRun(id)) {
            throw new HttpError(
                403,
                "This session's approval ended, so its tasks are paused until someone renews it.",
            );
        }
    }

    /**
     * Who may steer session `id`, and has the wheel while take turns is on. All that stopping work asks (cancelling a
     * schedule, ending a watch, stopping a linked session): an approval checks who a person is before Pi works for
     * them, and stopping makes Pi do nothing, so a locked session never makes it wait.
     */
    async requireTurn(id: ConversationId, user: User, tx?: Tx): Promise<void> {
        this.requireSteer(user, id);

        const root = this.rootOf(id);
        const turns =
            tx === undefined
                ? await this.harness.snapshot(TurnsDoc, root, context)
                : await tx.doc(TurnsDoc, root);

        // Do not cache a transaction's state before it commits, or overwrite a newer commit.
        if (tx === undefined && !this.#turns.has(String(root))) {
            this.#turns.set(String(root), turns ?? { on: false });
        }

        this.#requireWheel(turns ?? undefined, user);
    }

    /** Refuse who does not have the wheel while take turns is on. */
    #requireWheel(turns: { on: boolean; driver?: string } | undefined, user: User): void {
        if (turns?.on !== true || turns.driver === user.id) {
            return;
        }

        const driver = turns.driver === undefined ? undefined : this.config.userById(turns.driver);

        throw new HttpError(
            409,
            driver === undefined
                ? "Take turns is on: take the wheel first."
                : `${driver.name} is driving. Ask to drive first.`,
        );
    }

    /**
     * Why nothing is sent to Pi in session `id` now, when its computer is blocked (`access.ts` `blocked`: its linker was
     * made a viewer); undefined when it is not. `reader`: who reads it, told the computer's name only when they are
     * told of it (`computerFor`).
     */
    blockedOf(id: ConversationId, reader?: Pick<User, "id">): string | undefined {
        const computer = this.policy.session(String(this.rootOf(id)))?.computer;

        return computer !== undefined && this.policy.blocked(computer)
            ? this.runners.blockedReason(computer, this.computerFor(reader, computer, true))
            : undefined;
    }

    /**
     * Refuse what would make Pi work in a session on a blocked computer: a prompt, a change of its settings, one of its
     * tasks. Pi's answer needs no computer, only its tools do, so the refusal is here, before Pi is asked, and nobody
     * is asked to renew anything. Stopping work is not refused (`requireTurn`).
     */
    #requireUnblocked(id: ConversationId, user: User): void {
        const reason = this.blockedOf(id, user);

        if (reason !== undefined) {
            throw new HttpError(403, reason);
        }
    }

    /**
     * Refuse a save that copies session `id` once it was removed (`session-cleanup.ts`), and say so. A removed session
     * is nobody's to see, so the policy's own refusal would say it is not shared with them.
     */
    #requireNotRemoved(id: ConversationId): void {
        if (this.#removed.has(String(this.rootOf(id))) || this.#removed.has(String(id))) {
            throw new HttpError(409, "That session was removed.");
        }
    }

    /** Refuse `user` when session `id`'s approval is not live for them now (`access.ts` `steer`). Nobody is asked. */
    requireLiveApproval(id: ConversationId, user: User): void {
        const root = String(this.rootOf(id));
        const facts = this.policy.session(root);

        if (
            facts !== undefined &&
            facts.pip === undefined &&
            this.policy.steer(user, root) !== "allow"
        ) {
            throw new HttpError(
                409,
                "This session's approval ended before this was saved. Try again.",
            );
        }
    }

    /**
     * What `requireDriver` allowed, checked again now, without a read or a wait: `user` still sees and steers session
     * `id`, has the wheel, and its approval is live (a task: its tasks may run). A command prepares between its check and
     * its save, and the person can lose any of these meanwhile; this runs where the save happens (`admission`).
     * `stop`: what `requireTurn` allowed instead, for a save that stops work: who steers and has the wheel, with no
     * approval asked, also on a blocked computer.
     */
    recheck(id: ConversationId, user: User, task?: boolean, stop?: boolean): void {
        this.#recheck(id, user, task, stop);
        const root = String(this.rootOf(id));

        if (!this.#lineSessions.has(root) && !this.#lineTurns.has(root)) {
            return;
        }

        this.#atSave = true;

        try {
            this.#recheck(id, user, task, stop);
        } finally {
            this.#atSave = false;
        }
    }

    #recheck(id: ConversationId, user: User, task?: boolean, stop?: boolean): void {
        this.requireSteer(user, id);
        const root = String(this.rootOf(id));
        const held = this.#atSave ? this.#lineTurns.get(root)?.turns : undefined;

        this.#requireWheel(held ?? this.#turns.get(root), user);

        if (stop === true) {
            return;
        }

        this.#requireUnblocked(id, user);

        if (task !== true) {
            this.requireLiveApproval(id, user);
        } else if (this.fenced(id)) {
            throw new HttpError(409, FENCED);
        } else if (!this.tasksMayRun(id)) {
            throw new HttpError(
                403,
                "This session's approval ended, so its tasks are paused until someone renews it.",
            );
        }
    }

    /**
     * The context for a save that `user` makes in session `id`: Pi Durable reads its signal where the queued save
     * changes anything, and `recheck` (then `also`) runs on that read (`admission.ts`). Refused there, nothing is saved.
     * Only for the save itself: what follows it (waiting for the run, a second save that completes the first) uses the
     * plain context. `stop`: the save stops work, so it follows `requireTurn`, not `requireDriver`.
     */
    admission(
        id: ConversationId,
        user: User,
        options: { task?: boolean; stop?: boolean; parent?: Context; also?: () => void } = {},
    ): Context {
        return checkedContext(options.parent ?? context, () => {
            this.recheck(id, user, options.task, options.stop);
            options.also?.();
        });
    }

    #noteChat(id: ConversationId, messages: readonly ChatMessage[] | undefined): boolean {
        const last = messages?.findLast((message) => message.kind !== "event");
        const key = String(id);
        const before = this.#lastChat.get(key);

        if (last === undefined) {
            return this.#lastChat.delete(key);
        }

        if (before?.at === last.at && before.userId === last.userId) {
            return false;
        }

        this.#lastChat.set(key, { at: last.at, userId: last.userId });

        return true;
    }

    /**
     * Count the commands a session runs in the background, starting ones too. While their extension is off no watch
     * settles a task whose process died, so only a task with a live process counts. True when the count changed.
     */
    #noteBackground(
        id: ConversationId,
        doc: { items: Record<string, BackgroundTask> } | null | undefined,
    ): boolean {
        const watched = this.background.running;
        const running = Object.values(doc?.items ?? {}).filter(
            (item) =>
                (item.status === "running" || item.status === "starting") &&
                (watched || this.background.alive(id, item)),
        ).length;

        const before = this.#background.get(id) ?? 0;

        if (running === before) {
            return false;
        }

        if (running === 0) {
            this.#background.delete(id);
        } else {
            this.#background.set(id, running);
        }

        if (running < before) {
            void this.linkedSessions.closeLeft(this.rootOf(id));
        }

        return true;
    }

    /** Keep the oldest card Pi waits on in a conversation. True when what the list shows changed. */
    #noteCards(id: ConversationId, items: Record<string, Surface> | undefined): boolean {
        let oldest: { title: string; at: number } | undefined;

        for (const surface of Object.values(items ?? {})) {
            if (
                surface.status === "open" &&
                surface.wait !== undefined &&
                (oldest === undefined || surface.createdAt < oldest.at)
            ) {
                oldest = { title: surface.title, at: surface.createdAt };
            }
        }

        const kept = this.#cards.get(id);

        if (kept?.title === oldest?.title && kept?.at === oldest?.at) {
            return false;
        }

        if (oldest === undefined) {
            this.#cards.delete(id);
        } else {
            this.#cards.set(id, oldest);
        }

        return true;
    }

    /** Count the messages that wait in a conversation's queue, as `team list` does. True when the count changed. */
    #noteInbox(id: ConversationId, doc: InboxState | null | undefined): boolean {
        const count = (doc?.items ?? []).filter((item) => item.mode !== "write").length;

        if (count === (this.#inbox.get(id) ?? 0)) {
            return false;
        }

        if (count === 0) {
            this.#inbox.delete(id);
        } else {
            this.#inbox.set(id, count);
        }

        return true;
    }

    /**
     * Take a run's start from its first entry, once it has one: the time a restart reads back too. Until then, the moment
     * this server saw it start stands.
     */
    #readRunStart(
        id: ConversationId,
        run: NonNullable<LiveState["run"]>,
        entryTimes: ReadonlyMap<EntryId, number>,
    ): void {
        const first = run.first;

        if (first === undefined || this.#runFirst.get(id) === first) {
            return;
        }

        this.#runFirst.set(id, first);
        const committedAt = entryTimes.get(first);

        if (committedAt !== undefined) {
            this.#runAt.set(id, committedAt);

            return;
        }

        // After the commit that called it: no commit starts while one is published.
        setImmediate(() => {
            if (this.#closing !== undefined) {
                return;
            }

            void this.#entryTime(first).then((at) => {
                if (
                    at !== undefined &&
                    this.#closing === undefined &&
                    this.#runFirst.get(id) === first &&
                    this.#busy.has(id)
                ) {
                    this.#runAt.set(id, at);
                    this.#scheduleSessions();
                }
            });
        });
    }

    get closing(): boolean {
        return this.#closing !== undefined;
    }

    isClosingError(error: unknown): boolean {
        return (
            this.#closing !== undefined && /(?:Harness|Session) is closed\b/.test(describe(error))
        );
    }

    runAt(id: ConversationId): number | undefined {
        return this.#busy.has(id) ? this.#runAt.get(id) : undefined;
    }

    inboxCount(id: ConversationId): number {
        return this.#inbox.get(id) ?? 0;
    }

    backgroundCount(id: ConversationId): number {
        return this.#background.get(id) ?? 0;
    }

    /** Whether a session (or any of its subagents) currently waits on a tool approval or an open waiting card. */
    waitingForPerson(id: ConversationId, user?: User): boolean {
        for (const approval of this.approvals.all()) {
            if (
                (!approval.ownerOnly || !user || this.policy.isOwner(user)) &&
                this.rootOf(approval.conversationId) === id
            ) {
                return true;
            }
        }

        for (const conversation of this.#cards.keys()) {
            if (this.rootOf(conversation) === id) {
                return true;
            }
        }

        return false;
    }

    /** A subagent's name and stall record from the in-memory subagents index, in O(1) without reading storage. */
    subagentInfo(
        conversationId: ConversationId,
    ): { name: string; stall?: { since: number; told?: boolean } } | undefined {
        return this.#subagentMeta.get(conversationId);
    }

    /** Visible session ids in the same linked-session family as `source`, walked in O(team size). */
    linkedFamilyIds(source: ConversationId, user: User): number[] {
        const start = Number(source);
        const startMeta = this.#sessions[String(start)];

        if (
            startMeta === undefined ||
            startMeta.pip !== undefined ||
            (user.sessions !== undefined && !user.sessions.includes(String(start)))
        ) {
            return [];
        }

        const visible = (id: number): boolean => {
            const key = String(id);
            const meta = this.#sessions[key];

            return (
                meta !== undefined &&
                meta.pip === undefined &&
                (user.sessions === undefined || user.sessions.includes(key))
            );
        };

        const found = new Set<number>([start]);
        const queue: number[] = [start];

        for (let at = 0; at < queue.length; at++) {
            const current = queue[at]!;
            const origin = this.#sessions[String(current)]?.linkedFrom?.id;

            if (origin !== undefined && !found.has(origin) && visible(origin)) {
                found.add(origin);
                queue.push(origin);
            }

            const children = this.#linkedChildren.get(current);

            if (children !== undefined) {
                for (const child of children) {
                    if (!found.has(child) && visible(child)) {
                        found.add(child);
                        queue.push(child);
                    }
                }
            }
        }

        return [...found];
    }

    #rebuildLinkedChildren(): void {
        this.#linkedChildren.clear();

        for (const [key, meta] of Object.entries(this.#sessions)) {
            if (meta.pip !== undefined || meta.linkedFrom === undefined) {
                continue;
            }

            const parent = meta.linkedFrom.id;
            let children = this.#linkedChildren.get(parent);

            if (children === undefined) {
                children = new Set<number>();
                this.#linkedChildren.set(parent, children);
            }

            children.add(Number(key));
        }
    }

    /** When an entry was written, read directly from `storage` during startup recovery without a commit. */
    async #storageEntryTime(
        storage: Storage,
        entry: EntryId | undefined,
    ): Promise<number | undefined> {
        if (entry === undefined) {
            return undefined;
        }

        const at = await storage.entry(entry, context).then(
            (record) => (record?.entry.model?.[0] as { timestamp?: number } | undefined)?.timestamp,
            () => undefined,
        );

        return typeof at === "number" && Number.isFinite(at) ? at : undefined;
    }

    /** When an entry was written, from its first model message; undefined when unknown. */
    async #entryTime(entry: EntryId | undefined): Promise<number | undefined> {
        if (entry === undefined) {
            return undefined;
        }

        const at = await this.harness
            .commit(
                async (tx) =>
                    ((await tx.entry(entry))?.model?.[0] as { timestamp?: number } | undefined)
                        ?.timestamp,
                context,
            )
            .catch(() => undefined);

        return typeof at === "number" && Number.isFinite(at) ? at : undefined;
    }

    #noteSubagents(id: ConversationId, doc: SubagentsValue | null | undefined): void {
        const previous = this.#subagents.get(id)?.agents;

        if (previous !== undefined) {
            for (const record of Object.values(previous)) {
                this.#subagentMeta.delete(record.conversationId);
            }
        }

        const agents = doc?.agents ?? {};

        for (const [name, record] of Object.entries(agents)) {
            this.#parents.set(record.conversationId, id);
            this.#subagentMeta.set(record.conversationId, {
                name,
                ...(record.stall === undefined ? {} : { stall: record.stall }),
            });

            if (record.place === undefined) {
                this.#placed.delete(record.conversationId);
            } else {
                this.#placed.set(record.conversationId, record.place);
            }
        }

        if (Object.keys(agents).length === 0) {
            this.#subagents.delete(id);
        } else {
            this.#subagents.set(id, { agents: { ...agents }, reporting: reportingOf(doc) });
        }

        for (const [name, { conversationId, askedAt, answeredAt }] of Object.entries(agents)) {
            const before = previous?.[name];

            if (askedAt !== undefined && askedAt !== before?.askedAt) {
                this.widgetLive.handoff(id, conversationId, "brief", askedAt);
            }

            if (answeredAt !== undefined && answeredAt !== before?.answeredAt) {
                this.widgetLive.handoff(conversationId, id, "report", answeredAt);
            }
        }
    }

    /**
     * Every subagent, by the session it works in (its parent's, or the session its parent's chain started from), as the
     * subagents board shows it: the subagents bar's view, with the session and the call it waits on, if any.
     */
    #subagentsBySession(user?: User): Map<string, SubagentEntry[]> {
        const asks = new Map<ConversationId, ApprovalRequest>();

        for (const approval of this.approvals.all()) {
            if (
                (!approval.ownerOnly || (user !== undefined && this.policy.isOwner(user))) &&
                !asks.has(approval.conversationId)
            ) {
                asks.set(approval.conversationId, approval);
            }
        }

        const sessions = new Map<string, SubagentEntry[]>();
        const limited = new Map(
            this.limits.waits().map((wait) => [wait.conversationId, wait.view.until]),
        );

        for (const [parent, { agents, reporting }] of this.#subagents) {
            const session = String(this.rootOf(parent));

            if (this.#sessions[session] === undefined) {
                continue;
            }

            const list = sessions.get(session) ?? [];

            for (const [name, record] of Object.entries(agents)) {
                const ask = asks.get(record.conversationId);

                list.push({
                    id: Number(session),
                    ...subagentView(
                        name,
                        record,
                        this.#busy.has(record.conversationId),
                        reporting.has(name),
                        limited.get(Number(record.conversationId)),
                        this.resumes.waits(record.conversationId),
                        this.subagentModel(record.conversationId),
                        this.subagentComputer(record.conversationId, user),
                    ),
                    ...(ask === undefined
                        ? {}
                        : {
                              waiting: true,
                              approval: { tool: ask.tool, subject: ask.subject.slice(0, 200) },
                          }),
                });
            }

            sessions.set(session, list);
        }

        return sessions;
    }

    /**
     * Every subagent in the sessions this person can see, for the subagents board, but a session's oldest finished ones
     * past `BOARD_FINISHED`. Archived sessions are left out, unless one of their subagents works or waits there.
     */
    subagents(user?: User): SubagentEntry[] {
        const all: SubagentEntry[] = [];

        for (const [id, list] of this.#subagentsBySession(user)) {
            // The access policy decides, as for the session list (`access.ts` `maySee`).
            if (user !== undefined && !this.canSee(user, Number(id) as unknown as ConversationId)) {
                continue;
            }

            if (this.#sessions[id]?.archived === true && !list.some((entry) => entry.busy)) {
                continue;
            }

            all.push(...forBoard(list));
        }

        return all;
    }

    /**
     * A tab opened or closed the subagents board: while open, it gets every subagent with each session list. A request
     * numbered `seq` below one already taken arrived late, and is dropped.
     */
    setBoard(user: User, connection: string, on: boolean, seq?: number): void {
        for (const client of this.#clients) {
            if (client.user.id !== user.id || client.connection !== connection) {
                continue;
            }

            if (seq !== undefined) {
                if (seq <= (client.boardSeq ?? -Infinity)) {
                    continue;
                }

                client.boardSeq = seq;
            }

            client.board = on;
            client.boardSent = undefined;

            if (on) {
                this.#sendBoard(client, this.subagents(client.user));
            }
        }
    }

    /** Send a tab's board its subagents, unless they are what it last got. */
    #sendBoard(client: Client, entries: SubagentEntry[]): void {
        const json = JSON.stringify(entries);

        if (json !== client.boardSent) {
            client.boardSent = json;
            client.send("subagents", entries);
        }
    }

    /** A conversation's shared view, opened when no tab has it open. Hand it to `releaseRoom` when done with it. */
    async room(id: ConversationId): Promise<Room> {
        let pending = this.#rooms.get(id);

        if (pending === undefined) {
            pending = (async () => {
                const conversation = await this.harness.conversation(id, context);

                if (conversation === undefined) {
                    throw new HttpError(404, `Conversation ${String(id)} does not exist`);
                }

                const room = new Room(this, id);

                await room.open(conversation);

                return room;
            })();
            this.#rooms.set(id, pending);
            pending.catch(() => this.#rooms.delete(id));
        }

        return pending;
    }

    /** A read-only first view. Reuse a warm room; a cold read adds no room, presence, or ongoing watch. */
    async firstView(user: User, id: ConversationId, have: Client["have"]) {
        this.requireSee(user, id);
        const pending = this.openRoom(id);
        let room;

        if (pending !== undefined) {
            room = await pending;
        } else {
            room = new Room(this, id);
            await room.read(await this.conversation(id));
        }

        const current = this.config.userById(user.id);

        if (current === undefined) {
            throw new HttpError(401, "Sign in first");
        }

        this.requireSee(current, id);
        const view = room.firstView(current, have);

        if (view === undefined) {
            throw new HttpError(404, "The session is not available.");
        }

        return { user: helloUser(current), build: this.build, view };
    }

    /** A conversation's shared view if it is open now; undefined otherwise, without opening it. */
    openRoom(id: ConversationId): Promise<Room> | undefined {
        return this.#rooms.get(id);
    }

    /** Close a room shortly after its last tab (or peek tile) left, unless one comes back first. */
    releaseRoom(room: Room): void {
        if (room.clients.size === 0 && room.peekers.size === 0) {
            room.closeLater(() => this.#rooms.delete(room.id));
        }
    }

    /** All signed-in models, with Pi's enabledModels scope marked for the picker. */
    async modelList() {
        // Pi settings are read from JSON; the SDK expects an array of strings.
        const configured = this.settings.getEnabledModels();
        const patterns = Array.isArray(configured)
            ? configured.filter((pattern): pattern is string => typeof pattern === "string")
            : [];
        // The scope asks Pi which models are available, which reads its sign-ins: one that cannot be read leaves the
        // scope out, as in a picker without one, rather than failing `hello` and with it every tab.
        const { scopedModels } =
            patterns.length > 0
                ? await resolveModelScopeWithDiagnostics(patterns, this.models).catch(() => ({
                      scopedModels: [],
                  }))
                : { scopedModels: [] };

        return modelList(this.models, this.signInNeeded, scopedModels);
    }

    /**
     * What a tab learns first. Parts of it can be read before an access change and other parts after it, so who sends
     * it to a client reads `#accessEpoch` before this call.
     */
    async hello(user: User) {
        const [models, guard, realDefault] = await Promise.all([
            this.modelList(),
            this.guardStatus(),
            realFolder(this.defaultCwd),
        ]);

        this.#realDefault = realDefault;
        // Read after the guard's wait, so a connecting device does not replace a live update with an older list.
        const [folderFavorites, runnerFavorites, pinnedSessions] = await Promise.all([
            this.folderFavorites.list(user),
            this.folderFavorites.runners(user),
            this.policy.syncsPins(user) ? this.pinnedSessions.list(user) : undefined,
        ]);
        const runners = this.runners.list(user);
        const thisServer = this.thisServer(user);
        const managesServer = this.policy.managesServer(user);
        const runsGlobalCommands = this.policy.runsGlobalCommands(user);

        const data = {
            ...(thisServer === undefined ? {} : { thisServer }),
            folderRequests: this.folderRequests.list(user),
            trustRequests: this.trustRequests.list(user),
            folderApprovals: this.sessionApprovals(user),
            user: {
                ...helloUser(user),
                // Of their record as it is now, not of the copy a tab's connection carries (`access.ts` `said`).
                ...this.policy.said(user),
                ...(user.temporary === true
                    ? {
                          temporary: true as const,
                          ...(user.expiresAt === undefined ? {} : { expiresAt: user.expiresAt }),
                      }
                    : {}),
                // May they start sessions on this server (`access.ts` `mayStart`): the app offers New only then. May
                // they invite someone new (`mayInvite`): it offers Invite someone only then. And the computers where
                // they may take the wheel from a driver (`wheel`), or allow a call their own message led to
                // (`allows`): those they are in charge of, and those where they were given it.
                // In `rights`, each right given one person at a time (`rights.ts`), as the policy answers for them now
                // (`access.ts` `has`). May they link computers of their own (`linksRunners`): the Runners sheet offers
                // it. Does the owner let them invite people (`invites`): a session's menu offers an invite to it alone
                // only then, to who may share it. Do they manage people (`managesUsers`): People shows them each
                // person's settings. May they turn keep warm on for a session or pick its time (`keepsWarm`): the
                // session's card offers those only then. And the computers of `wheel` and `allows`.
                ...this.#tellRights(user),
                // The owner's first start: the app asks them once a page load to link an authenticator, until one is
                // linked or they say "Not now" (`POST /api/me/setup`).
                ...(this.policy.isOwner(user) &&
                !this.authenticators.linked(user.id) &&
                user.setupDismissed !== true
                    ? { setup: true as const }
                    : {}),
            },
            // "Tasks expire with the session", for the server setting switch (`tasksMayRun`).
            ...(managesServer && this.config.server.tasksExpire === true
                ? { tasksExpire: true }
                : {}),
            users: this.people(user),
            models,
            guard,
            server: {
                // The name this server was given, for everyone signed in: wherever a page means this server as a
                // computer, it says this. Left out while it is not named ("This server").
                ...(this.config.serverName === undefined ? {} : { name: this.config.serverName }),
                pocketVersion: pocketVersion(),
                supervised: this.supervised,
                startedAt: this.startedAt,
                home: homedir(),
                // Where a new session starts when no folder is named: only for who may work in it (`access.ts`
                // `mayUseFolder`). Anyone else is refused there, and is not told a folder they were not given.
                ...(this.policy.mayUseFolder(user, THIS_SERVER, realDefault)
                    ? { defaultCwd: this.defaultCwd }
                    : {}),
                extensions: this.loader.extensionNames(),
                choices: this.#extensionChoices(user),
                // The shortest repeat, so the Schedules sheet's editor keeps Save off for one the server refuses.
                scheduleRepeatMinutes: this.schedules.limits.repeatMinutes,
                // Every right given one person at a time, as its switch says it (`rights.ts`): People and Runners draw
                // their switches from this.
                rights: toldRights(),
                // The browser modules this person's tabs load (`extension-ui.js`), each with the tools its module
                // installs: the only ones whose calls it may describe (`pocket.toolCall`).
                ui: this.#browserModules(user),
                // Viewers get no commands. Others get conversation commands, and global ones with permission.
                extensionCommands: !this.policy.prompts(user)
                    ? []
                    : this.webs
                          .commands()
                          .filter(
                              (command) => command.scope === "conversation" || runsGlobalCommands,
                          ),
                // Tells the web app this server has people chat and typing indicators.
                chat: true,
                projectChat: this.projectChat.on(),
                // Manual refresh reloads shared model configuration and catalogs.
                refreshModels: managesServer,
                // Tells the web app this server sends peek tiles (`POST /api/peeks`, `peek` events).
                peeks: true,
                // And open widgets on the tab's own connection (`POST /api/widgets/open`, `widget` events).
                widgets: true,
                // Tells the web app it may show another session on the connection it has (`POST /api/switch`).
                switches: true,
                // A tab can read a first view without taking a place in its room.
                sessionPreview: process.env.PI_POCKET_SESSION_CACHE !== "off",
                // Sessions tabs keep are good for servers of this build (`have`).
                build: this.build,
                // Whether a browser may keep sessions on the device (IndexedDB), for every tab and across reloads:
                // `PI_POCKET_SESSION_CACHE=off` keeps them in each tab's memory only, and has browsers drop what they
                // kept on the device.
                deviceCache: process.env.PI_POCKET_SESSION_CACHE !== "off",
                // This server's clock: peek tiles compare the browser's looks with when runs ended here.
                now: Date.now(),
                // Collaboration features: 2 adds roles, take turns, reactions, pins, notes, mentions, and push.
                collab: 2,
                reactions: REACTIONS,
                approvalRule: this.config.approvalRule,
                worktreesEnabled: this.config.worktreesEnabled,
                worktreeCleanupOnComplete: this.config.worktreeCleanupOnComplete,
                worktreeCleanupDelayHours: this.config.worktreeCleanupDelayHours,
                // The model and thinking level new sessions start with, or null for the last one picked.
                defaultModel: this.config.defaultModel ?? null,
                // The theme and colors of browsers that have not chosen their own, or null for the app's own.
                themeDefault: this.config.themeDefault ?? null,
                // The models Pi may start subagents on, and the one that judges a run's end: server managers may see and
                // change them.
                ...(managesServer
                    ? {
                          subagentModels: [...this.config.subagentModels],
                          classifierModel: this.config.classifierModel ?? null,
                          localClassifier: this.localClassifier.status(),
                          // The first-run walkthrough: "pending" opens it; absent in a profile older than it.
                          ...(this.config.onboarding === undefined
                              ? {}
                              : { onboarding: this.config.onboarding }),
                      }
                    : {}),
                // This person may have a PiP, the assistant over every screen (`pip.ts`).
                pip: this.pip.available(user),
                // Tokens of context above which PiP compacts itself once idle; 0: only as sessions do.
                pipCompactAt: this.pipCompaction.compactAt,
                // Optional per-model auto-compaction thresholds for ordinary sessions (`provider/modelId` → tokens).
                modelAutoCompactAt: { ...this.config.modelAutoCompactAt },
                // The most hours a run waits for a provider's limit to clear; 0: it does not wait (`limit-gate.ts`).
                limitWaitHours: this.config.limitWaitHours,
                // Keeping prompt caches warm once a run ends (`keep-warm.ts`): the owner's time limit.
                keepWarm: this.keepWarm.hello(),
            },
            folderFavorites,
            // The same, on each computer they may use (`runners.ts`), by its id.
            runnerFavorites,
            // Their synced pins, once a browser of theirs gave a list, and only while they can sync.
            ...(pinnedSessions === undefined ? {} : { pinnedSessions }),
            workspaces: await this.workspaceNames.list(user),
            // Another device of theirs, or this one before a sign-out, has open widgets (`GET /api/widget-layouts`).
            widgetLayouts: await this.widgetLayouts.any(user),
            // Linked computers (`runners.ts`), for the owner's Runners sheet and New session's Runs on.
            ...(this.policy.isOwner(user) || runners.length > 0 ? { runners } : {}),
            // Every theme folder, for Appearance and for the look this tab uses (`theme.js`).
            themes: this.themes.list(managesServer),
        };

        return data;
    }

    /**
     * The modules the owner turned on or off: an open list of switches reads itself again when they change, also for a
     * module that has no extension name or did not load. Others learn only of the two whose saved work stays in reach.
     */
    #extensionChoices(user: User) {
        const off = this.config.disabledExtensions;

        return this.policy.isOwner(user)
            ? { on: [...this.config.enabledExtensions], off: [...off] }
            : { off: off.filter((file) => file === "artifacts.ts" || file === "things.ts") };
    }

    #browserModules(user: User) {
        const tools = new Map(
            this.loader
                .list()
                .map((each) => [
                    each.file.replace(/\.ts$/, ""),
                    each.extensions.flatMap((extension) => extension.tools),
                ]),
        );

        return this.webs
            .clients(user)
            .map((each) => ({ ...each, tools: tools.get(each.module) ?? [] }));
    }

    /** A tab's hello includes its connection id. Its access version is only for the poll queue. */
    #sendHello(
        client: Client,
        hello: Awaited<ReturnType<PocketApp["hello"]>>,
        accessEpoch: number,
    ): void {
        client.send(
            "hello",
            withReveal(
                { ...hello, connection: client.connection },
                this.policy.reachesMachine(client.user),
                client.local === true,
            ),
            undefined,
            { accessEpoch },
        );
    }

    #scheduleSessions(): void {
        this.widgetLive.changed();

        if (this.#closing !== undefined || this.#sessionsTimer !== undefined) {
            return;
        }

        this.#sessionsTimer = setTimeout(() => {
            this.#sessionsTimer = undefined;

            if (this.#closing !== undefined) {
                return;
            }

            // Each person gets their own list, made for them (`access.ts`): one made for someone else could carry a
            // session, or a linked origin, they may not see. People with the same rights share one.
            const lists = new Map<
                string,
                { sessions: ReturnType<PocketApp["sessions"]>; json: string }
            >();
            const boards = new Map<string, SubagentEntry[]>();

            for (const client of this.#clients) {
                const user = this.config.userById(client.user.id) ?? client.user;
                let list = lists.get(user.id);

                if (list === undefined) {
                    const sessions = this.sessions(user);

                    list = { sessions, json: JSON.stringify(sessions) };
                    lists.set(user.id, list);
                }

                this.#sendSessions(client, list.sessions, list.json);
                this.#sendPip(client);

                // Whom a viewer meets follows the sessions they may see (`#metBy`): shown one, or no longer, they get
                // the names for it with the list, and lose the ones they no longer meet.
                if (!this.policy.seesEveryone(user)) {
                    this.#tellPeople(client, user);
                }

                if (client.board === true) {
                    let entries = boards.get(user.id);

                    if (entries === undefined) {
                        entries = this.subagents(user);
                        boards.set(user.id, entries);
                    }

                    this.#sendBoard(client, entries);
                }
            }
        }, 400);
    }

    /** Send a tab its session list, unless it is what the tab last got: the list is large, and changes come often. */
    #sendSessions(
        client: Client,
        sessions: ReturnType<PocketApp["sessions"]>,
        json = JSON.stringify(sessions),
    ): void {
        if (json !== client.sessionsSent) {
            client.sessionsSent = json;
            client.send("sessions", sessions);
        }
    }

    #oldestAsks(user?: User): Map<string, SessionAsk> {
        const asks = new Map<string, SessionAsk>();

        for (const request of this.approvals.all()) {
            if (request.ownerOnly && (user === undefined || !this.policy.isOwner(user))) {
                continue;
            }

            const session = String(this.rootOf(request.conversationId));
            const kept = asks.get(session);

            if (kept !== undefined && kept.at <= request.createdAt) {
                kept.count++;

                continue;
            }

            asks.set(session, {
                id: request.id,
                conversationId: Number(request.conversationId),
                tool: request.tool,
                subject: request.subject.slice(0, ASK_SUBJECT),
                reason: request.reason.slice(0, ASK_REASON),
                ...(request.requestedBy === undefined ? {} : { requestedBy: request.requestedBy }),
                ...(request.typedBy === undefined ? {} : { typedBy: request.typedBy }),
                ...(request.form === undefined ? {} : { form: true as const }),
                at: request.createdAt,
                count: (kept?.count ?? 0) + 1,
            });
        }

        return asks;
    }

    /**
     * Fresh on-demand runtime facts line: boot time (minute precision), running build vs git HEAD
     * (`restart needed: yes/no`), and threshold-bucketed host load / active heavy jobs. Zero subprocesses; kept out
     * of the system prompt so volatile values never rewrite a reusable prompt prefix.
     */
    runtimeFacts(): string {
        const boot = new Date(this.startedAt).toISOString().slice(0, 16).replace("T", " ") + "Z";
        const currentHead = readGitHeadSync(this.#appRoot);
        const buildPart =
            this.#bootHead === undefined
                ? `build ${this.build.slice(0, 7)}`
                : `build ${this.#bootHead} (restart needed: ${currentHead !== undefined && currentHead !== this.#bootHead ? "yes" : "no"})`;
        const cores = Math.max(1, cpus().length);
        const load1 = loadavg()[0] ?? 0;
        const pressure = load1 > cores * 0.75 ? "high" : "normal";
        const heavy = this.background.activeHeavyTurns();
        const heavyPart = heavy > 0 ? `, heavy jobs active` : "";

        return `Runtime: up since ${boot}, ${buildPart}; host load ${pressure}${heavyPart}.`;
    }

    /** Schedule a debounced session-list broadcast (e.g. when a heavy job changes queued status). */
    scheduleSessions(): void {
        this.#scheduleSessions();
    }

    /** Schedule a room update for `id` when open (e.g. when linked-session reports become held or clear). */
    scheduleRoom(id: ConversationId): void {
        if (this.#closing !== undefined) {
            return;
        }

        void this.#rooms.get(id)?.then(
            (room) => room.schedule(),
            () => {},
        );
    }

    /** Whether `id` currently has any live background task tracked in memory. */
    hasRunningBackground(id: ConversationId): boolean {
        return (this.#background.get(id) ?? 0) > 0;
    }

    /** Set or clear a session's volatile `team step` status in memory without writing `SessionsDoc`. */
    setStep(id: ConversationId, step: SessionMeta["step"]): void {
        if (step === undefined) {
            this.#steps.delete(id);
        } else {
            this.#steps.set(id, step);
        }

        this.#scheduleSessions();
    }

    /** The session list, with who is in each session and its newest chat message. Scoped people see only theirs. */
    sessions(user?: User) {
        // The oldest card Pi waits on in each session, its subagents' included: it needs a person, as an approval does.
        const cards = new Map<string, { title: string; at: number; conversationId: number }>();

        for (const [conversation, card] of this.#cards) {
            const session = String(this.rootOf(conversation));
            const kept = cards.get(session);

            if (kept === undefined || card.at < kept.at) {
                cards.set(session, { ...card, conversationId: Number(conversation) });
            }
        }

        const people = new Map<string, Map<string, string>>();
        const subagents = this.#subagentsBySession(user);
        const asks = this.#oldestAsks(user);
        const spentBySession = this.spend.spentBySession();
        const teams = this.freehand
            ? undefined
            : (this.webs.serviceOf("agent-teams") as AgentTeams | undefined);
        // The sessions in a wait for a provider's limit, their subagents' included: when the next request goes out.
        const limited = new Map<string, number>();

        for (const wait of this.limits.waits()) {
            const session = String(this.rootOf(wait.conversationId as unknown as ConversationId));

            limited.set(session, Math.min(limited.get(session) ?? Infinity, wait.view.until));
        }

        for (const client of this.#clients) {
            if (client.conversationId === undefined) {
                continue;
            }

            const key = String(client.conversationId);
            const here = people.get(key) ?? new Map<string, string>();

            here.set(client.user.id, client.user.name);
            people.set(key, here);
        }

        return Object.entries(this.#sessions)
            .filter(
                ([id, meta]) =>
                    // PiP is not a session people pick: it shows in its own panel (`pip.ts`).
                    meta.pip === undefined &&
                    // With a person, only the sessions the access policy lets them see (`access.ts` `maySee`).
                    (user === undefined ||
                        this.canSee(user, Number(id) as unknown as ConversationId)),
            )
            .map(([id, meta]) => {
                const model = this.#agents.get(Number(id) as unknown as ConversationId)?.model;
                const busy = this.#busy.has(Number(id) as unknown as ConversationId);
                const here = [...(people.get(id) ?? new Map<string, string>())].map(
                    ([userId, name]) => ({ id: userId, name }),
                );
                const chat = this.#lastChat.get(id);
                const endedAt = this.#endedAt.get(Number(id) as unknown as ConversationId);
                const counts = countSubagents(subagents.get(id) ?? []);
                const background = this.#background.get(Number(id) as unknown as ConversationId);
                const backgroundQueued =
                    background !== undefined && background > 0
                        ? this.background.queuedCount(Number(id) as unknown as ConversationId)
                        : 0;
                const spent = spentBySession.get(Number(id) as unknown as ConversationId) ?? 0;
                const failure = this.#failed.get(Number(id) as unknown as ConversationId);
                const failedAgents = failedSubagents(subagents.get(id) ?? []);
                const ask = asks.get(id);
                const card = cards.get(id);
                const runAt = busy
                    ? this.#runAt.get(Number(id) as unknown as ConversationId)
                    : undefined;
                const stopped = this.runStop(Number(id) as unknown as ConversationId);
                const queued = this.#inbox.get(Number(id) as unknown as ConversationId);
                const step = this.#steps.get(Number(id) as unknown as ConversationId);
                // The Pi sessions sheet matches a continuation to its source. The session list does not say which
                // Pi session it came from, who shared it with whom, or when each person used it: a reader gets their
                // own last use alone.
                const {
                    fromPi: _fromPi,
                    sharedBy: _sharedBy,
                    usedBy: _usedBy,
                    sharedWith: saved,
                    forkedFrom,
                    linkedFrom,
                    step: _step,
                    ...shown
                } = meta;
                // Whom it is shared with as the policy counts it (`access.ts` `sharedNow`): someone who is leaving its
                // computer still has a saved share for a moment, which gives them nothing, and no page shows it.
                const shared =
                    saved === undefined
                        ? []
                        : this.policy.sharedNow(meta.runner ?? THIS_SERVER, saved);
                const used = user === undefined ? undefined : this.usedAt(id, user.id);
                const shape = this.config.computerShape(meta.runner ?? THIS_SERVER);
                // Linking does not share the origin: do not leak its id to someone who only sees the new chat.
                const origin =
                    linkedFrom === undefined ? undefined : this.#sessions[String(linkedFrom.id)];
                const visibleOrigin =
                    origin !== undefined &&
                    origin.pip === undefined &&
                    (user === undefined ||
                        this.canSee(user, linkedFrom!.id as unknown as ConversationId));

                const linkage: { linkedFrom?: SessionMeta["linkedFrom"]; linkedOrigin?: true } =
                    linkedFrom === undefined
                        ? {}
                        : visibleOrigin
                          ? { linkedFrom }
                          : { linkedOrigin: true };

                return {
                    id: Number(id),
                    ...shown,
                    ...(shared.length === 0 ? {} : { sharedWith: shared }),
                    // As in the room view: a copy does not give access to its source.
                    ...(forkedFrom === undefined
                        ? {}
                        : {
                              forkedFrom:
                                  user === undefined ||
                                  this.canSee(user, forkedFrom.id as unknown as ConversationId)
                                      ? forkedFrom
                                      : {},
                          }),
                    ...linkage,
                    ...(teams?.strictDelegation(Number(id)) ? { strictDelegation: true } : {}),
                    ...(step === undefined ? {} : { step }),
                    busy,
                    waiting: ask !== undefined || card !== undefined,
                    ...(card === undefined ? {} : { card }),
                    ...(runAt === undefined ? {} : { runAt }),
                    ...(stopped === undefined ? {} : { stopped }),
                    ...(queued === undefined ? {} : { queued }),
                    // Its computer is offline: the list marks it, and its work waits for it.
                    ...(meta.runner !== undefined && !this.runners.link(meta.runner).online
                        ? { offline: true }
                        : {}),
                    // The shape its computer's sessions are marked with, when it is not the default of its kind (this
                    // server's square, a linked computer's triangle). It goes with the session, so whoever sees the
                    // session draws its mark right, also when they are not told of its computer.
                    ...(shape === defaultShape(meta.runner !== undefined)
                        ? {}
                        : { computerShape: shape }),
                    ...(limited.has(id) ? { limited: limited.get(id)! } : {}),
                    // Its run waits for its turn to go on after a restart (`resume-gate.ts`).
                    ...(this.resumes.waits(Number(id) as unknown as ConversationId)
                        ? { resuming: true as const }
                        : {}),
                    ...(endedAt === undefined ? {} : { endedAt }),
                    ...(failure === undefined ? {} : { failed: true, failure }),
                    ...(failedAgents.length === 0 ? {} : { failedAgents }),
                    ...(ask === undefined ? {} : { approval: ask }),
                    ...(model === undefined ? {} : { model: model.modelId }),
                    ...(here.length === 0 ? {} : { people: here }),
                    ...(chat === undefined ? {} : { chatAt: chat.at, chatBy: chat.userId }),
                    ...(counts === undefined ? {} : { subagents: counts }),
                    ...(background === undefined ? {} : { background }),
                    // When this person last sent to Pi here (`usedAt`): "Last used by you" where sessions are shared.
                    ...(used === undefined ? {} : { usedAt: used }),
                    // May this person share it with someone (`access.ts` `mayShare`): its menu offers Share.
                    ...(user !== undefined && this.policy.mayShare(user, id)
                        ? { mayShare: true as const }
                        : {}),
                    // Is this person in charge of its computer (`access.ts` `inCharge`): they allow any call there that
                    // someone is known to have asked for (`cannotAllow`).
                    ...(user !== undefined && this.policy.inCharge(user, meta.runner ?? THIS_SERVER)
                        ? { inCharge: true as const }
                        : {}),
                    ...(this.workerPrograms.stuck.has(Number(id) as unknown as ConversationId) ||
                    subagents.get(id)?.some((each) => each.busy)
                        ? { stillRuns: true }
                        : {}),
                    ...(backgroundQueued > 0 ? { backgroundQueued } : {}),
                    ...(spent >= 0.01 ? { spend: Math.round(spent * 100) / 100 } : {}),
                };
            })
            .sort((a, b) => b.updatedAt - a.updatedAt);
    }

    /**
     * Each session and subagent as it is now, for widgets that people allowed to read them: `widget-live.ts` decides who
     * gets what of it. From memory only.
     */
    liveRows(): LiveRow[] {
        const asks = new Map<ConversationId, "all" | "owner">();

        for (const { conversationId, ownerOnly } of this.approvals.all()) {
            if (asks.get(conversationId) !== "all") {
                asks.set(conversationId, ownerOnly ? "owner" : "all");
            }
        }

        for (const conversation of this.#cards.keys()) {
            asks.set(conversation, "all");
        }

        const limited = new Set(this.limits.waits().map((wait) => wait.conversationId));

        const facts = (id: ConversationId, failed: boolean, stopped: boolean) => {
            const ask = asks.get(id);
            const model = this.#agents.get(id)?.model?.modelId;
            const state: LiveRow["state"] = this.#busy.has(id)
                ? limited.has(Number(id)) || this.resumes.waits(id)
                    ? "waiting"
                    : "working"
                : stopped
                  ? "stopped"
                  : failed
                    ? "failed"
                    : "idle";

            return {
                id,
                state,
                ...(ask === undefined ? {} : { ask }),
                ...(model === undefined ? {} : { model }),
            };
        };

        const rows: LiveRow[] = Object.entries(this.#sessions).map(([key, meta]) => {
            const id = Number(key) as unknown as ConversationId;

            return {
                ...facts(id, this.#failed.has(id), this.#stopped.has(id)),
                kind: "session",
                ...(meta.linkedFrom === undefined
                    ? {}
                    : { linkedFrom: meta.linkedFrom.id as unknown as ConversationId }),
                title: meta.title ?? "",
                archived: meta.archived === true,
                createdAt: meta.createdAt,
                updatedAt: meta.updatedAt,
            };
        });

        for (const [parentId, { agents }] of this.#subagents) {
            const archived = this.#sessions[String(this.rootOf(parentId))]?.archived === true;

            for (const [name, record] of Object.entries(agents)) {
                const { askedAt, answeredAt, conversationId } = record;

                rows.push({
                    ...facts(
                        conversationId,
                        record.failed === true,
                        record.stoppedBy !== undefined,
                    ),
                    kind: "subagent",
                    parentId,
                    title: name,
                    archived,
                    ...(askedAt === undefined
                        ? {}
                        : { updatedAt: Math.max(askedAt, answeredAt ?? 0) }),
                });
            }
        }

        return rows;
    }

    /**
     * The model a subagent runs on, for its row in the subagents bar and on the board, and whether it is another model
     * than its parent's; none before its agent is known.
     */
    subagentModel(id: ConversationId): SubagentModel | undefined {
        const agent = this.#agents.get(id);
        const ref = agent?.model;

        if (ref === undefined) {
            return undefined;
        }

        const parent = this.#parents.get(id);
        const theirs = parent === undefined ? undefined : this.#agents.get(parent)?.model;

        return {
            name: this.models.getModel(ref.provider, ref.modelId)?.name ?? ref.modelId,
            ...(agent?.thinkingLevel === undefined ? {} : { thinking: agent.thinkingLevel }),
            ...(theirs !== undefined &&
            (theirs.provider !== ref.provider || theirs.modelId !== ref.modelId)
                ? { other: true as const }
                : {}),
        };
    }

    /**
     * The folders of the newest sessions `user` sees on one computer (`runner`; undefined: this server), newest first,
     * at most 8: the folder picker's Recent for that computer.
     */
    recentFolders(user: User, runner: string | undefined): string[] {
        return [
            ...new Set(
                this.sessions(user)
                    // A workspace URI is not a folder the picker can open: its provider's module starts sessions there.
                    .filter(
                        (session) =>
                            session.runner === runner &&
                            this.workspaceScheme(session.cwd) === undefined,
                    )
                    .map((session) => session.cwd),
            ),
        ].slice(0, 8);
    }

    isBusy(id: ConversationId): boolean {
        return this.#busy.has(id);
    }

    /** The current run task, from the same committed state as `isBusy`. */
    runTask(id: ConversationId): TaskId | undefined {
        return this.#busy.get(id);
    }

    /**
     * Why the session's last run failed, while it is idle after it: also a failure that left no failed answer, such as
     * a compaction that could not be written. Undefined once a run starts again.
     */
    runFailure(id: ConversationId): string | undefined {
        return this.#busy.has(id) ? undefined : this.#failed.get(id);
    }

    /** Why the session's last run was stopped, while it is idle after it, when Pi Pocket knows. */
    runStop(id: ConversationId): RunStop | undefined {
        return this.#busy.has(id) ? undefined : this.#stopped.get(id);
    }

    /**
     * Record why session `id`'s run stops, before it is stopped: its end says so to extensions (`run.ended`), and to its
     * lead. Only while a run goes (and its task is `task`, when given), and only for a session.
     */
    async noteStop(
        id: ConversationId,
        stop: Omit<RunStop, "at">,
        task?: NonNullable<LiveState["run"]>["taskId"],
    ): Promise<void> {
        if (this.#sessions[String(id)] === undefined) {
            return;
        }

        await this.harness.commit(async (tx) => {
            const run = (await tx.doc(LiveDoc, id)).run;

            if (run !== undefined && (task === undefined || run.taskId === task)) {
                const record = await tx.doc(RunFailureDoc, id);

                record.stop = { ...stop, at: this.now() };

                if (stop.by === "lead") {
                    const inputs: number[] = [];

                    for (const subId of run.inputs) {
                        const entry = (await tx.submission(subId))?.entry;

                        if (entry !== undefined) {
                            inputs.push(Number(entry));
                        }
                    }

                    if (inputs.length > 0) {
                        const kept = new Set(record.suppressed ?? []);

                        for (const entry of inputs) {
                            kept.add(entry);
                        }

                        record.suppressed = [...kept].slice(-20);
                    }
                }
            }
        }, context);
    }

    async classifyRunOutcome(id: ConversationId, answerId: number, answer: string) {
        const service = this.webs.serviceOf("run-outcomes") as RunOutcomes | undefined;

        if (service === undefined) {
            return undefined;
        }

        try {
            return await service.label(
                `${String(id)}:${answerId}`,
                this.hidden.replace(answer, id),
            );
        } catch {
            return undefined;
        }
    }

    /** The conversations with a run going. */
    busyConversations(): ConversationId[] {
        return [...this.#busy.keys()];
    }

    /** Whether a fork parent has a catalogue entry or a removal record. A missing link cannot grant file access. */
    knownForkParent(id: ConversationId): boolean {
        return this.#sessions[String(id)] !== undefined || this.#removedForks.has(String(id));
    }

    /** Open a commit that can change what admission reads before publication. */
    async commit<T>(
        change: (tx: Tx) => T | Promise<T>,
        context: Context,
        options?: CommitOptions,
    ): Promise<T> {
        const token = {};
        const sessions: string[] = [];
        const turns: string[] = [];

        try {
            return await this.harness.commit(
                async (tx) => {
                    const scope: Scope = { touched: new Set(), all: false, turns: new Map() };

                    this.#scopes.set(tx, scope);

                    try {
                        const result = await change(tx);

                        this.#applyLine(scope, token, sessions, turns);

                        return result;
                    } finally {
                        this.#scopes.delete(tx);
                    }
                },
                context,
                options,
            );
        } finally {
            for (const id of sessions) {
                if (this.#lineSessions.get(id)?.token === token) {
                    this.#lineSessions.delete(id);
                }
            }

            for (const root of turns) {
                if (this.#lineTurns.get(root)?.token === token) {
                    this.#lineTurns.delete(root);
                }
            }
        }
    }

    async sessionsIn(tx: Tx): Promise<SessionsDraft> {
        const scope = this.#scopes.get(tx);

        if (scope === undefined) {
            throw new Error("Take this document in app.commit");
        }

        return (scope.sessionsView ??= tx.doc(SessionsDoc).then((draft) => {
            scope.sessions = draft;

            return recordSessions(draft, scope);
        }));
    }

    async turnsIn(tx: Tx, root: ConversationId): Promise<Draft<Turns>> {
        const scope = this.#scopes.get(tx);

        if (scope === undefined) {
            throw new Error("Take this document in app.commit");
        }

        const draft = await tx.doc(TurnsDoc, root);

        scope.turns.set(String(root), draft);

        return draft;
    }

    #applyLine(scope: Scope, token: object, sessions: string[], turns: string[]): void {
        const items = scope.sessions?.items;

        if (items !== undefined) {
            // Taking the draft waits for the previous write of this document to publish, so #sessions has that write.
            const ids = scope.all ? Object.keys(this.#sessions) : scope.touched;

            for (const id of ids) {
                // New sessions cannot already have a save on the line and do not need an entry.
                if (!Object.hasOwn(this.#sessions, id)) {
                    continue;
                }

                const item = items[id];
                const meta = item === undefined ? null : accessOf(item);

                if (
                    meta === null ||
                    JSON.stringify(meta) !== JSON.stringify(accessOf(this.#sessions[id]!))
                ) {
                    this.#lineSessions.set(id, { meta, token });
                    sessions.push(id);
                }
            }
        }

        for (const [root, draft] of scope.turns) {
            const { on, driver } = draft;

            this.#lineTurns.set(root, { turns: { on, driver }, token });
            turns.push(root);
        }
    }

    /** Number of line view entries, for tests. */
    get lineHeld(): number {
        return this.#lineSessions.size + this.#lineTurns.size;
    }

    /** The session this one was forked from: also for a session removed from the app, whose forks still read it. */
    forkedFrom(id: ConversationId): SessionMeta["forkedFrom"] {
        return this.#sessions[String(id)]?.forkedFrom ?? this.#removedForks.get(String(id));
    }

    #noteRemoved(items: Record<string, RemovedSession> | undefined): void {
        this.#removed = new Map();
        this.#removedForks = new Map();

        for (const [key, record] of Object.entries(items ?? {})) {
            this.#removed.set(key, record.folders?.background?.[key]);

            for (const each of record.conversations) {
                this.#removed.set(String(each), record.folders?.background?.[String(each)]);
            }

            this.#removedForks.set(key, record.forkedFrom);
        }

        this.things.revalidateAll();
    }

    /** Removed conversations never create log folders. A missing catalogue entry grants no access before recovery. */
    backgroundFolder(id: ConversationId, create = false): string | undefined {
        const name = String(id);

        if (this.#removed.has(name)) {
            return create
                ? undefined
                : this.managedStorage.verifiedFolder("background", name, this.#removed.get(name));
        }

        const meta = this.sessionMeta(id);

        return meta !== undefined && meta.pip === undefined
            ? this.managedStorage.folder("background", name, create)
            : undefined;
    }

    /** Internal read-only SQLite handle shared with `SqliteStorage` (for `SessionCleanup` size & disk-space queries). */
    sqliteDatabase(): { db: NodeSqliteDatabase; path: string } | undefined {
        return this.#db !== undefined && this.#dbPath !== undefined
            ? { db: this.#db, path: this.#dbPath }
            : undefined;
    }

    /** Internal read-only reference to the official Durable `Storage` handle (for `findLatestHeadMarker` / `entry`). */
    durableStorage(): Storage | undefined {
        return this.#storage;
    }

    /** The catalogue entry of a session; undefined for subagents and other conversations. */
    sessionMeta(id: ConversationId): SessionMeta | undefined {
        return this.#sessions[String(id)];
    }

    /**
     * Whether its lead fenced the session `id` belongs to (`SessionMeta.linkedFence`, set by `linked-sessions.ts`
     * `quiesce`): nothing new may start in it. From the last catalogue this server saw; a save checks `fencedIn`.
     */
    fenced(id: ConversationId): boolean {
        return this.#sessions[String(this.rootOf(id))]?.linkedFence !== undefined;
    }

    /** `fenced`, read in the save `tx`, so a fence saved before it refuses what the save would start. */
    async fencedIn(tx: Tx, id: ConversationId): Promise<boolean> {
        const sessions = this.#scopes.has(tx)
            ? await this.sessionsIn(tx)
            : await tx.doc(SessionsDoc);

        return sessions.items[String(this.rootOf(id))]?.linkedFence !== undefined;
    }

    /** Refuses with `FENCED` when the session `id` belongs to is fenced in the save `tx` (`fencedIn`). */
    async requireUnfenced(tx: Tx, id: ConversationId): Promise<void> {
        if (await this.fencedIn(tx, id)) {
            throw new HttpError(409, FENCED);
        }
    }

    /** Every session's catalogue entry, PiP's included, by id. */
    sessionCatalogue(): Readonly<Record<string, SessionMeta>> {
        return this.#sessions;
    }

    /** When a session's last run ended, since this server started. */
    endedAt(id: ConversationId): number | undefined {
        return this.#endedAt.get(id);
    }

    /** The last run end of a conversation since this server started: its time, and the submissions it settled. */
    endedBy(id: ConversationId): { at: number; settled: ReadonlySet<number> } | undefined {
        return this.#endedBy.get(id);
    }

    /**
     * The failure line a session should show after a restart. A run still going clears a line a crash left behind. An
     * idle session takes the line of its run's newest settled input, which the run's own commit stored, and writes a line
     * that disagrees back. Undefined when there is nothing to show.
     */
    async #failureOf(
        storage: Storage,
        id: ConversationId,
        live: { run?: { taskId: unknown } } | null | undefined,
    ): Promise<string | undefined> {
        const failure = await this.harness.snapshot(RunFailureDoc, id, context);
        const stored = failure?.text;
        const stop = failure?.stop;

        if (live?.run !== undefined) {
            // A stop that a crash cut off (an Interrupt's) still holds: the recovered task stops the run.
            if (stop !== undefined) {
                this.#stopping.set(id, stop);
            }

            if (stored !== undefined) {
                this.#storeRunFailure(id, undefined);
            }

            return undefined;
        }

        // The newest settled input is the last run's: submission ids grow with each commit. Notes and other writes
        // after it are skipped. A run that gave up leaves every one of its inputs unanswered, so that input still says so.
        let record: SubmissionRecord | undefined;
        let cursor: Cursor | undefined;

        do {
            const page = await storage.scanSubmissions(
                { conversationId: id, order: "descending" },
                64,
                cursor,
                context,
            );

            // A queued input, or one withdrawn from the queue, never joined a run. One a run gave up on may have no entry.
            // A continue is never queued: it started a run of its own, which is the last one when it is the newest.
            record = page.items.find(
                (each) =>
                    each.type === "continue" ||
                    (each.type === "input" &&
                        (each.entry !== undefined ||
                            (each.status === "unanswered" && FAILED_RUN.has(each.reason)))),
            );
            cursor = record === undefined ? page.next : undefined;
        } while (cursor !== undefined);

        const text =
            record?.status === "unanswered"
                ? failureText(record.status, record.reason, record.detail)
                : undefined;
        // Why it stopped holds only when its last run was stopped, after that run took its input: a crash may have kept
        // the cause of an earlier run.
        const taken =
            stop === undefined || record?.entry === undefined
                ? undefined
                : await this.#storageEntryTime(storage, record.entry);

        if (
            stop !== undefined &&
            record?.status === "unanswered" &&
            record.reason === "aborted" &&
            stop.at >= (taken ?? 0)
        ) {
            this.#stopping.set(id, stop);
            this.#stopped.set(id, stop);
        }

        if (text !== stored) {
            this.#storeRunFailure(id, text);
        }

        return text;
    }

    /**
     * Keep or clear a session's failure line, so the next process still knows. With `startedAt`, a run started then:
     * also clear a stop cause recorded before it. A listener may not commit.
     */
    #storeRunFailure(id: ConversationId, text: string | undefined, startedAt?: number): void {
        if (this.#sessions[String(id)] === undefined) {
            return;
        }

        setImmediate(() => {
            this.harness
                .commit(async (tx) => {
                    const record = await tx.doc(RunFailureDoc, id);

                    if (text === undefined) {
                        delete record.text;
                    } else {
                        record.text = text;
                    }

                    if (
                        startedAt !== undefined &&
                        record.stop !== undefined &&
                        record.stop.at < startedAt
                    ) {
                        delete record.stop;
                    }
                }, context)
                .catch((error: unknown) => this.log(`run failure not stored: ${describe(error)}`));
        });
    }

    async conversationTitle(id: ConversationId): Promise<string> {
        const meta = this.#sessions[String(id)];

        if (meta !== undefined) {
            return meta.title ?? "New session";
        }

        return `Conversation ${String(id)}`;
    }

    /** What a tab shows of a conversation. `viewer`: whose tab; a session it was forked from that they may not see is not named. */
    conversationInfo(room: Room, viewer?: User) {
        const meta = this.#sessions[String(room.id)];
        const agent = (room.value?.docs["pi.agent"] ?? {}) as AgentState;
        const forkedFrom = meta?.forkedFrom;
        const root = this.rootOf(room.id);
        const subagent = meta === undefined && room.parent !== undefined;
        // A subagent shows what it cost itself: the session's spend and limit are on the session.
        const budget = subagent ? undefined : this.#sessions[String(root)]?.budget;

        return {
            id: room.id,
            kind:
                meta === undefined
                    ? room.parent === undefined
                        ? "conversation"
                        : "subagent"
                    : "session",
            title:
                meta?.title ??
                room.subagentName ??
                (meta === undefined ? `Conversation ${String(room.id)}` : "New session"),
            cwd: agent.cwd ?? meta?.cwd ?? this.defaultCwd,
            ...(meta?.extraFolders === undefined ? {} : { extraFolders: meta.extraFolders }),
            // Its switch for work on other computers (`commands.ts` `otherComputers`).
            ...(meta !== undefined && this.otherComputers(room.id)
                ? { otherComputers: true as const }
                : {}),
            ...(meta !== undefined &&
            viewer !== undefined &&
            this.policy.maySteer(viewer, String(room.id)) &&
            this.policy.mayStartThere(viewer, String(room.id))
                ? { canChangeFolders: true }
                : {}),
            archived: meta?.archived === true,
            // PiP's own conversation, opened as a page: some session things (a PR to watch) are not for it.
            ...(meta?.pip === undefined ? {} : { pip: true }),
            ...(room.parent === undefined ? {} : { parent: room.parent }),
            ...(room.subagentName === undefined ? {} : { subagentName: room.subagentName }),
            // Each browser finds the source's title in its own session list, so only people who can open it get a link.
            // Someone who may not see the source learns only that there is one.
            ...(forkedFrom === undefined
                ? {}
                : {
                      forkedFrom:
                          viewer === undefined || this.policy.maySee(viewer, String(forkedFrom.id))
                              ? forkedFrom
                              : {},
                  }),
            // The session's spend with its subagents', and its limit, with what counts against it.
            spend: {
                spent: subagent
                    ? this.spend.conversationSpent(room.id)
                    : budget === undefined
                      ? this.spend.sessionSpent(root)
                      : this.spend.budgetSpent(root),
                ...(budget === undefined ? {} : { budget }),
            },
            ...(meta?.worktree === undefined
                ? {}
                : { worktree: { branch: meta.worktree.branch, source: meta.worktree.source } }),
            // Keep warm: the session's choice and what its cache keeper does now.
            ...(meta === undefined ? {} : { keepWarm: this.keepWarm.session(room.id) }),
            // Is this person in charge of its computer (`access.ts` `inCharge`): they allow any call here that someone
            // is known to have asked for (`cannotAllow`).
            ...(viewer !== undefined &&
            this.policy.inCharge(viewer, this.runnerOf(room.id) ?? THIS_SERVER)
                ? { inCharge: true as const }
                : {}),
            ...(meta?.worktreeReleased === undefined
                ? {}
                : {
                      worktreeReleased: {
                          branch: meta.worktreeReleased.branch,
                          at: meta.worktreeReleased.at,
                          state: meta.worktreeReleased.state,
                          ...(meta.worktreeReleased.branchWork === undefined
                              ? {}
                              : { branchWork: meta.worktreeReleased.branchWork }),
                          ...(meta.worktreeReleased.saved === undefined
                              ? {}
                              : { saved: [...meta.worktreeReleased.saved] }),
                      },
                  }),
            // Whether a fork could get a worktree of its own.
            // A session on another computer: its folder and repository are read there, never here.
            ...(this.runnerOf(room.id) === undefined
                ? meta === undefined
                    ? {}
                    : { inRepository: this.workspace.inRepository(agent.cwd ?? meta.cwd) }
                : {
                      runner: this.runnerOf(room.id)!,
                      // Its name only to who is told of it (`computerFor`): "another computer" to anyone else.
                      runnerName: this.computerFor(viewer, this.runnerOf(room.id)!),
                      // Read, not checked: a view that throws would end the room's push (`room.ts`).
                      runnerPermission: this.runnerPermission(room.id),
                      // Offline is offline: the view says so, and what is sent waits for it.
                      runnerOnline: this.runners.link(this.runnerOf(room.id)!).online,
                      // Since when (server time), for the live line's wait for it (`web/live-offline.js`).
                      ...(this.runners.link(this.runnerOf(room.id)!).offlineSince === undefined
                          ? {}
                          : {
                                runnerOfflineSince: this.runners.link(this.runnerOf(room.id)!)
                                    .offlineSince,
                            }),
                  }),
        };
    }

    /** Read the last committed provider without yielding to another commit. */
    currentProvider(id: ConversationId): string | undefined {
        return this.#agents.get(id)?.model?.provider;
    }

    /** What a conversation runs with: its model, thinking level, folder, and instructions. */
    async agentState(id: ConversationId): Promise<AgentState | undefined> {
        return (
            this.#agents.get(id) ??
            ((await this.harness.snapshot(AgentDoc, id, context)) as AgentState | undefined)
        );
    }

    /** A conversation's handle; 404 when it does not exist. */
    async conversation(id: ConversationId): Promise<Conversation> {
        const conversation = await this.harness.conversation(id, context);

        if (conversation === undefined) {
            throw new HttpError(404, `Conversation ${String(id)} does not exist`);
        }

        return conversation;
    }

    /**
     * Why this person may not allow a call, or undefined when they may. With the "others" rule, nobody can allow a call
     * their own message led to, but who is in charge of the session's computer (`access.ts` `inCharge`: the owner here,
     * a runner's linker there), who always can, and the people they let there (`allowsOwn`). A call nobody is known to
     * have asked for is allowed by nobody, whoever they are and whatever the rule: work has the access of the person it
     * is for, and here there is none (`host.ts` `Approvals.answer` refuses it too). A command a person typed (`!`) that
     * the guard holds is allowed by who is in charge, and by its own person where they are let (`allowsOwn`), whatever
     * the rule. Anyone who can steer can deny a call unless it is owner-only.
     */
    cannotAllow(user: User, request: ApprovalRequest): string | undefined {
        if (!this.policy.prompts(user)) {
            return "You can view this session but not prompt.";
        }

        if (request.requestedBy === undefined) {
            return "Nobody is known to have asked for this call. It can only be declined.";
        }

        const computer = this.runnerOf(request.conversationId) ?? THIS_SERVER;

        // Whose call it is must still steer here: nobody allows work for a person who lost the session meanwhile.
        if (this.steeringUser(request.conversationId, request.requestedBy) === undefined) {
            return "The person who requested this call can no longer steer here.";
        }

        // An ask (`host.ask`) is answered by the person Pi works for: what it asks for is theirs. Anyone who can steer
        // can decline it.
        if (request.form !== undefined) {
            return request.requestedBy === user.id
                ? undefined
                : "Only the person Pi works for here can answer this.";
        }

        if (request.ownerOnly === true && !this.policy.isOwner(user)) {
            return "Only the owner can allow this call.";
        }

        // A person's own command is not Pi's call: who is in charge of the computer decides what runs on it unasked, and
        // lets a person decide for their own (`allowsOwn`). Nobody else allows it, whatever the rule.
        if (request.typedBy !== undefined && !this.policy.inCharge(user, computer)) {
            const own = request.typedBy === user.id;

            if (own && this.policy.allowsOwn(user, computer)) {
                return undefined;
            }

            const whose = own ? "you" : "someone else";

            return computer === THIS_SERVER
                ? `Only the owner, or someone who manages ${this.computerName(THIS_SERVER)}, can allow a command ${whose} typed.`
                : `Only ${this.#inChargeName(request.conversationId)}, who is in charge of ${this.computerFor(user, computer)}, can allow a command ${whose} typed.`;
        }

        if (this.config.approvalRule !== "others" || this.policy.inCharge(user, computer)) {
            return undefined;
        }

        return request.requestedBy === user.id && !this.policy.allowsOwn(user, computer)
            ? "Someone else has to allow a call that your message led to."
            : undefined;
    }

    async answerApproval(
        id: string,
        allow: boolean,
        user: User,
        values?: unknown,
    ): Promise<boolean> {
        const current = this.config.userById(user.id);

        if (current === undefined) {
            return false;
        }

        const request = this.approvals.all().find((each) => each.id === id);

        if (request === undefined || !this.canSee(current, request.conversationId)) {
            return false;
        }

        this.requireSteer(current, request.conversationId);

        if (!allow && request.ownerOnly && !this.policy.isOwner(current)) {
            throw new HttpError(403, "Only the owner can decline this call.");
        }

        const refused = allow ? this.cannotAllow(current, request) : undefined;

        if (refused !== undefined) {
            throw new HttpError(403, refused);
        }

        let given: Record<string, string> | undefined;

        // An ask's answer is what was typed, each field filled in: a plain Allow (from a notification, say) is not one.
        if (allow && request.form !== undefined) {
            try {
                given = checkValues(request.form.fields, values);
            } catch (error) {
                throw new HttpError(400, describe(error));
            }
        }

        if (
            !this.approvals.answer(id, {
                allow,
                by: user.name,
                ...(request.ownerOnly === true ? { userId: current.id } : {}),
                ...(given === undefined ? {} : { values: given }),
            })
        ) {
            return false;
        }

        const conversationId = request.conversationId;

        if (request.callId !== undefined) {
            const callId = request.callId;

            await this.harness
                .commit(async (tx) => {
                    (await tx.doc(DecisionsDoc, conversationId)).calls[callId] = {
                        allow,
                        by: user.name,
                        userId: user.id,
                        at: Date.now(),
                        ...(request.ownerOnly ? { ownerOnly: true as const } : {}),
                        ...(request.form === undefined ? {} : { ask: true as const }),
                    };
                }, context)
                .catch((error: unknown) => this.#log(`decision not recorded: ${describe(error)}`));
        }

        // Activity is shared chat, including notices to everyone else in the room.
        if (request.ownerOnly) {
            return true;
        }

        const form = request.form;
        const typist =
            request.typedBy === undefined
                ? undefined
                : (this.config.userById(request.typedBy)?.name ?? "someone");
        const what =
            typist !== undefined
                ? `${allow ? "allowed" : "denied"} ${typist}'s command: ${request.subject}`
                : form === undefined
                  ? `${allow ? "allowed" : "denied"} the ${request.tool} call: ${request.subject}`
                  : `${allow ? "answered" : "declined"}: ${form.fields.some((field) => field.choices) ? request.reason : request.subject}`;

        await this.collab.activity(conversationId, user, snippet(what, 160));

        return true;
    }

    /**
     * Stop the work of people who may no longer steer where it runs (`steeringUser`), `personId`'s alone when given:
     * their runs in `conversations` end, what they queued or held there goes, and their open Surfaces cards close. Only
     * the captured task is stopped: a later run in the same session, for someone who may steer, goes on.
     */
    async #cancelRevoked(
        conversations: Iterable<ConversationId>,
        personId?: string,
    ): Promise<void> {
        const queues = this.commands.pruneQueued(conversations, personId);
        const revoked = new Set(this.attribution.revokedRuns(this.#busy, personId));
        const who = personId === undefined ? undefined : this.config.userById(personId)?.name;
        const stops = [...this.#busy]
            .filter(([, task]) => revoked.has(task))
            .map(async ([id, task]) => {
                // The stop's reason goes first, as it is kept only while the run goes; the abort follows at once, not
                // after that commit, so a call that the run starts meanwhile does not run for a person who lost access.
                const noted = this.noteStop(
                    id,
                    { by: "access", ...(who === undefined ? {} : { who }) },
                    task,
                );

                const aborted = this.harness.abortTask(task, context);
                const results = await Promise.allSettled([noted, aborted]);

                for (const result of results) {
                    if (result.status === "rejected") {
                        throw result.reason;
                    }
                }
            });

        await Promise.all([queues, this.surfacePending.cancelRevoked(personId), ...stops]);
    }

    /**
     * `personId` was removed, or what they may do was changed (`setAccess`): their work stops in every session they no
     * longer steer (`#cancelRevoked`). It resolves when that is saved; a failure is logged here, so a caller that does
     * not wait leaves nothing unhandled.
     */
    stopRevoked(personId: string): Promise<void> {
        const denied = [...this.#agents.keys()].filter(
            (id) => this.steeringUser(id, personId) === undefined,
        );

        for (const id of denied) {
            this.linkedSessions.ownerApprovals.invalidate(id, personId);
        }

        const cleanup = this.#cancelRevoked(denied, personId);

        cleanup.catch((error: unknown) =>
            this.log(`Cannot cancel work after an access change: ${describe(error)}`),
        );

        return cleanup;
    }

    /**
     * Someone's rights changed: a person, the people chosen for a computer, a session's share list, or a computer's
     * rules. Tabs leave the sessions, and stop peeking at the ones, they may no longer see, at once; every list is sent
     * again, made for its person (`#scheduleSessions`). The policy reads the live records, so nothing else is kept.
     */
    accessChanged(): void {
        this.#accessEpoch++;

        // Before sending anything new, drop lists waiting for a long-poll tab (`http/events.ts` `PERSON_LISTS`).
        // Send their replacements even if the last list made for that tab was already the same.
        for (const client of this.#clients) {
            if (client.forgetLists?.() === true) {
                client.sessionsSent = undefined;
                client.boardSent = undefined;
                this.#peopleTold.delete(client);
            }
        }

        // A request of someone who may no longer work there ends: no longer chosen, made a viewer, or no longer given the
        // folder. A session's approval stays with the session (`handOver` gives it to who is in charge).
        this.folderRequests.prune((request) =>
            request.kind === "renew"
                ? this.policy.maySteer({ id: request.person }, request.session ?? "")
                : // Also on a blocked computer, where nothing starts and nobody is in charge to answer.
                  this.policy.mayStart({ id: request.person }, request.computer) &&
                  this.policy.mayUseFolder(
                      { id: request.person },
                      request.computer,
                      request.folder,
                  ),
        );
        this.pruneTrustRequests();
        this.#folderRequestsChanged();
        this.#trustRequestsChanged();
        this.#approvalsChanged();

        if (this.#clients.size > 0) {
            void Promise.all([this.folderFavorites.refresh(), this.pinnedSessions.refresh()]).catch(
                (error: unknown) => this.#log(`Cannot refresh saved lists: ${describe(error)}`),
            );
        }

        this.#retunePip();

        // Someone chosen, or no longer, for this server, or given a right on a computer, or no longer: their tabs learn
        // whether to offer New, the wheel, and Allow on their own calls.
        for (const user of this.config.users) {
            if (
                this.#rightsTold.has(user.id) &&
                this.#rightsTold.get(user.id) !== JSON.stringify(this.#rightsOf(user))
            ) {
                void this.refreshUser(user.id);
            }
        }

        for (const client of [...this.#clients]) {
            if (
                client.conversationId !== undefined &&
                !this.canSee(client.user, client.conversationId)
            ) {
                this.#evict(client, "This session is no longer shared with you.");
            }

            for (const id of client.peeks ?? []) {
                if (!this.canSee(client.user, id)) {
                    client.peeks?.delete(id);
                    // Its tiles still waiting for the tab go too, as a session's events do for a tab moved out of it.
                    client.forget?.(id);
                    this.#unpeek(client, id);
                }
            }
        }

        this.projectChat.accessChanged();
        this.things.revalidateAll();

        // Shares, folder grants, account state, and computer access can each revoke steering.
        this.#revoking = this.#revoking
            .then(() => this.#cancelRevoked(this.#agents.keys()))
            .catch((error: unknown) =>
                this.#log(`Cannot cancel work after an access change: ${describe(error)}`),
            );

        // A computer whose linker was just made a viewer: what runs there for the server stops now.
        this.runners.enforce();
        // #runnersChanged also calls #tellPeople for every tab, even if no computer came or went.
        this.runners.changed();
        this.#scheduleSessions();

        // Someone's charge of a computer just ended: what they had there by it moves on.
        if (
            [THIS_SERVER, ...this.config.runners.map((each) => each.id)].some(
                (id) => this.config.handOvers(id).length > 0,
            )
        ) {
            void this.accessChanges
                .settle()
                .catch((error: unknown) =>
                    this.#log(`[warn] Hand-overs not finished: ${describe(error)}`),
                );
        }
    }

    /**
     * Ends when the work that the access changes so far revoked has stopped (`accessChanged`): a route that made such
     * a change waits for it (`access-changes.ts` `settle`), so that its answer says what is so.
     */
    revoked(): Promise<void> {
        return this.#revoking;
    }

    /** Whether a person is a viewer until they link an authenticator again. */
    pausedPerson(id: string): boolean {
        return this.policy.isPaused({ id });
    }

    /**
     * Unlink runner `id` (its linker, or the owner): its link ends. Its sessions stay, as before, and run nowhere until
     * it is linked again.
     */
    async unlinkRunner(id: string): Promise<void> {
        this.runners.remove(id);
        this.accessChanged();
        await this.projectChat.forgetGone();
    }

    /**
     * Viewer `person` asks for access, with a few words if they like: People shows it to who manages people, on that
     * person's row. One at a time: asking again replaces what they asked. Only a viewer asks; anyone else has what a
     * viewer asks for, or asks the owner for a right in words.
     */
    requestAccess(person: User, note?: string): void {
        if (!this.policy.asksForAccess(person)) {
            throw new HttpError(403, "Only a viewer asks for access.");
        }

        const words = note?.trim() ?? "";

        if (words.length > ACCESS_NOTE_MAX) {
            throw new HttpError(400, `Write ${ACCESS_NOTE_MAX} characters or fewer.`);
        }

        this.config.updateUser(person.id, {
            accessRequest: { at: this.now(), ...(words === "" ? {} : { note: words }) },
        });
        this.peopleChanged();
    }

    /**
     * A request for access ends: `by` takes back their own, or, managing `person` (`access.ts` `requireManagePerson`),
     * has answered theirs. Giving access is done where it always is, on that person's page; this only clears what they
     * asked.
     */
    clearAccessRequest(by: User, person: string = by.id): void {
        const target = this.config.userById(person);

        if (person !== by.id) {
            this.policy.requireManagePerson(by, target);
        }

        if (target === undefined) {
            throw new HttpError(404, "No such person");
        }

        if (target.accessRequest === undefined) {
            return;
        }

        this.config.updateUser(person, { accessRequest: undefined });
        this.peopleChanged();
    }

    /**
     * How other devices reach this server, from the launcher. People who signed in through another Cloudflare quick
     * tunnel can never sign in again (its address is gone, and their cookie works only there), so they are removed.
     * Another device of someone here that came through it is signed out alone: the person stays.
     */
    setReach(access: AccessInfo | undefined): void {
        this.access = access;
        let current: string | undefined;

        try {
            current = access?.url === undefined ? undefined : new URL(access.url).host;
        } catch {}

        for (const user of [...this.config.users]) {
            if (
                !this.policy.isOwner(user) &&
                user.tunnel !== undefined &&
                user.tunnel !== current
            ) {
                void this.accessChanges.forget(user.id);
            }
        }

        this.config.endTunnelDevices(current);
    }

    /**
     * End a removed person's tabs and forget their seen state, what they saved, and last rights (`access-changes.ts`
     * `forget`).
     */
    signOut(userId: string): Promise<void> {
        this.things.revalidateAll();
        this.seen.forget(userId);
        const forgotten = this.workspaceNames
            .forget(userId)
            .catch((error: unknown) =>
                this.log(`Cannot delete a removed person's workspaces: ${describe(error)}`),
            );

        void this.widgetLive
            .forgetPerson(userId)
            .catch((error: unknown) =>
                this.log(`Cannot delete what a removed person allowed: ${describe(error)}`),
            );
        void this.widgetLayouts
            .forget(userId)
            .catch((error: unknown) =>
                this.log(`Cannot delete a removed person's widget layouts: ${describe(error)}`),
            );

        // Their open tabs end now, before anything is saved: no event reaches them meanwhile. Reconnecting fails, so
        // they land on the sign-in screen.
        for (const client of [...this.#clients]) {
            if (client.user.id !== userId) {
                continue;
            }

            client.send("closing", {});
            this.detach(client);
            client.close?.();
        }

        // The person is gone from `config.users`, so `accessChanged` skips their rights.
        this.#rightsTold.delete(userId);

        return forgotten;
    }

    /** Take a tab out of a conversation it may no longer see; it keeps app-wide events. */
    #evict(client: Client, message: string): void {
        const id = client.conversationId;

        if (id === undefined) {
            return;
        }

        client.conversationId = undefined;
        client.forget?.(id);
        client.send("missing", { conversationId: id, message });
        this.#leaveRoom(client, id);
    }

    /** What each person's last hello said of their rights on computers, to send a new one when they change. */
    readonly #rightsTold = new Map<string, string>();

    /**
     * What a hello tells `user` of computers: may they start sessions on this server, may they invite someone new to
     * their sessions (`access.ts` `mayInvite`: they start sessions on some computer, and the owner lets them invite),
     * and the computers where they may take the wheel from a driver (`overridesTurns`), allow their own calls
     * (`allowsOwn`), or pass on what they were given (`reshares`).
     */
    #rightsOf(user: User): Rights {
        const computers = [THIS_SERVER, ...this.config.runners.map((each) => each.id)];

        return {
            mayStart: this.policy.mayStart(user, THIS_SERVER),
            mayInvite: this.policy.mayInvite(user),
            syncsPins: this.policy.syncsPins(user),
            seesEveryone: this.policy.seesEveryone(user),
            reachesMachine: this.policy.reachesMachine(user),
            usesDefaultFolder: this.policy.mayUseFolder(user, THIS_SERVER, this.#realDefault),
            inCharge: computers.filter((id) => this.policy.inCharge(user, id)),
            rights: {
                ...Object.fromEntries(
                    PERSON_RIGHTS.map((right) => [right, this.policy.has(user, right)]),
                ),
                ...Object.fromEntries(
                    COMPUTER_RIGHTS.map((right) => [
                        right,
                        computers.filter((id) => this.policy.has(user, right, id)),
                    ]),
                ),
            } as Rights["rights"],
        };
    }

    /** `#rightsOf` for a hello, remembered: `accessChanged` sends a new hello once it no longer holds. */
    #tellRights(user: User): Rights {
        const rights = this.#rightsOf(user);

        this.#rightsTold.set(user.id, JSON.stringify(rights));

        return rights;
    }

    /** Someone's rights changed: their tabs get a fresh hello and session list. */
    async refreshUser(userId: string): Promise<void> {
        const user = this.config.userById(userId);

        if (user === undefined) {
            return;
        }

        for (const client of this.#clients) {
            if (client.user.id !== userId) {
                continue;
            }

            const accessEpoch = this.#accessEpoch;
            const data = await this.hello(user);

            this.#sendHello(client, data, accessEpoch);
            this.#sendSessions(client, this.sessions(user));

            // An open board too: it must not keep subagents of sessions no longer shared.
            if (client.board === true) {
                client.boardSent = undefined;
                this.#sendBoard(client, this.subagents(user));
            }
        }
    }

    // ─── Artifacts (`app/artifact-reads.ts`) ────────────────────────────────

    artifactOverview(user: User): Promise<ArtifactOverviewEntry[]> {
        return artifactOverview(this, this.#sessions, user);
    }

    artifactBody(id: ConversationId, artifact: string, version?: number) {
        return artifactBody(this, id, artifact, version);
    }

    artifactAsset(id: ConversationId, artifact: string, version: number, name: string) {
        return artifactAsset(this, id, artifact, version, name);
    }

    artifactBundle(id: ConversationId, artifact: string, version?: number) {
        return artifactBundle(this, id, artifact, version);
    }

    /**
     * Refuse `user` the computer of a subagent placed apart from its session (`placeOf`), for conversation `id`: who
     * drives it, or opens its files, works in its folder there, so they need that folder themselves. Sharing its
     * session shared the session's own computer and folder, and its transcript; never this one. Anything else passes.
     */
    requireReach(user: User, id: ConversationId): void {
        const placed = this.placeOf(id);

        if (placed !== undefined) {
            this.policy.requireFolder(user, placed.place.computer, this.cwdOf(placed.conversation));
        }
    }

    /**
     * The folders `user` may read through conversation `id`, on the computer it runs on (`access.ts`
     * `readableFolders`); undefined for who is in charge of that computer. A placed subagent's computer is its own,
     * not its session's: being in charge of the session's computer opens nothing on the other one.
     */
    readableFolders(user: User, id: ConversationId): readonly string[] | undefined {
        const placed = this.placeOf(id);

        if (placed === undefined) {
            return this.policy.readableFolders(user, String(id));
        }

        return this.policy.session(String(id)) === undefined
            ? []
            : this.policy.givenFolders(user, placed.place.computer);
    }

    /**
     * Follow the links of each folder a session works in, or has as its worktree, so that `inWorktree` can answer at
     * once: before anything that removes a worktree or moves a session.
     */
    async lookAtFolders(...more: string[]): Promise<void> {
        const removed = (await this.harness.snapshot(DeletedDoc, context))?.items ?? {};
        const paths: (string | undefined)[] = [
            ...more,
            ...this.shell.activeCwds(),
            ...Object.values(removed).map((each) => each.worktree?.path),
        ];

        for (const meta of Object.values(this.#sessions)) {
            paths.push(meta?.cwd, meta?.worktree?.path);

            for (const tree of [meta?.worktree, meta?.worktreeReleased]) {
                paths.push(tree?.gitDir, tree?.source);

                if (tree?.source !== undefined) {
                    paths.push(dirname(tree.source));
                }
            }
        }

        for (const agent of this.#agents.values()) {
            paths.push(agent?.cwd);
        }

        await lookAtPaths(paths.filter((path) => path !== undefined));
    }

    /** At start: finish what a stop cut off. Not waited for when the disk of a worktree does not answer. */
    async #recoverWorktrees(): Promise<void> {
        const trees = Object.values(this.#sessions).flatMap((meta) => meta?.worktree ?? []);
        const answered = await within(
            Promise.all([
                this.managedStorage.look(),
                lookAtPaths(trees.flatMap(({ path, source }) => [path, source])),
            ]),
            START_LOOK_MS,
        );
        const done = (async () => {
            // A worktree that a stop left half made goes first: a session's removed worktree must not look half made.
            await this.commands
                .recoverWorktrees()
                .catch((error: unknown) =>
                    this.#log(`Worktrees could not be recovered: ${describe(error)}`),
                );
            await this.commands
                .finishWorktreeRemovals()
                .catch((error: unknown) =>
                    this.#log(`Worktree removals could not go on: ${describe(error)}`),
                );
        })();

        if (answered) {
            // A Remove worktree that a stop cut off goes on before any work can start in the folder that is gone.
            await done;
        } else {
            this.#log("The disk of a worktree does not answer. The start does not wait for it.");
        }
    }

    /** The folder a conversation works in. */
    cwdOf(id: ConversationId): string {
        return this.#agents.get(id)?.cwd ?? this.#sessions[String(id)]?.cwd ?? this.defaultCwd;
    }

    /** Read Pi's settings again: the global ones, and over them those of the default folder, as Pi does there. */
    async reloadSettings(limitMs = Infinity): Promise<void> {
        const file = join(this.defaultCwd, ".pi", "settings.json");
        const read = folders
            .read(this.defaultCwd, "text", file)
            // While that folder does not answer, the last ones count.
            .catch(() => this.#projectSettings);

        if (limitMs === Infinity || (await within(read, limitMs))) {
            this.#projectSettings = await read;
        } else {
            void read.then(() => this.reloadSettings()).catch(() => {});
        }

        await this.settings.reload();

        if (this.#projectSettings === undefined) {
            return;
        }

        try {
            const own: unknown = JSON.parse(this.#projectSettings);

            if (own !== null && typeof own === "object" && !Array.isArray(own)) {
                this.settings.applyOverrides(own);
            }
        } catch {
            // As Pi does with a file that is no JSON: the global settings count alone.
        }
    }

    #projectSettings: string | undefined;

    /** The sessions that wait for a folder that does not answer (`folder-waits.ts`). */
    readonly folderWaits = new FolderWaits((id) => this.scheduleRoom(id));

    /** Pi's skills, prompt templates, and project trust (`app/skills-context.ts`). */
    readonly #skillsContext = new SkillsContext(this, () => this.home);

    skills(cwd: string): Skill[] {
        return this.#skillsContext.skills(cwd);
    }

    /** A session's instructions and skills of its project here, for its prompt (`PocketHost.projectPrompt`). */
    projectPrompt(id: ConversationId, cwd: string, signal: AbortSignal | undefined) {
        return this.#skillsContext.prompt(id, cwd, signal);
    }

    /**
     * Whether Pi trusts the project a conversation works in, and the project skills that wait for it. For who is in
     * charge of the conversation's computer alone (`access.ts` `inCharge`: the owner here, a runner's linker there): they
     * decide which projects Pi trusts there, and the skills may be in folders above the session's, which someone given
     * only that folder cannot see. Everyone else gets `trustFor`.
     */
    async projectTrust(id: ConversationId, user: User): Promise<ProjectTrust> {
        const computer = this.runnerOf(id) ?? THIS_SERVER;

        if (!this.policy.inCharge(user, computer)) {
            throw new HttpError(
                403,
                `Only ${this.#inChargeName(id)}, who is in charge of ${this.computerFor(user, computer)}, decides which projects Pi trusts there.`,
            );
        }

        return (await this.#trustOf(id, user)).trust;
    }

    /** The name of who is in charge of a conversation's computer, for people. */
    #inChargeName(id: ConversationId): string {
        return (
            this.config.userById(this.policy.inChargeOf(String(this.rootOf(id))))?.name ??
            "the owner"
        );
    }

    /**
     * A conversation's computer and its project's trust there, as they are now. A project that no longer waits for a
     * decision ends its request (`trust-requests.ts`): it was decided here, in Pi's CLI, or by Pi's settings.
     */
    async #trustOf(
        id: ConversationId,
        reader: User,
    ): Promise<{ computer: string; trust: ProjectTrust }> {
        const runner = this.runnerOf(id);
        const computer = runner ?? THIS_SERVER;
        let trust: ProjectTrust;

        if (runner !== undefined) {
            trust = projectThere(this.#knownFolder(id, reader), runner, this.#remoteDirs()).trust;
        } else {
            const cwd = this.cwdOf(id);

            if (this.workspaceScheme(cwd) !== undefined) {
                throw new HttpError(400, "Project trust is not available for remote workspaces.");
            }

            // In a process of its own (`folders.ts`): a folder that does not answer must not hold the server.
            trust = await folders.read(cwd, "projectTrust", cwd, this.#skillsContext.sources());
        }

        if (!trust.ask) {
            this.trustRequests.decided(computer, trust.folder);
        }

        return { computer, trust };
    }

    /**
     * What `user` learns of a conversation's project trust: all of it for who is in charge of its computer, who
     * decides. For anyone else who sees the session, only whether it waits and for whom (`TrustWait`): no folder and no
     * skill, which may be above the folder they were given.
     */
    async trustFor(id: ConversationId, user: User): Promise<ProjectTrust | TrustWait> {
        const { computer, trust } = await this.#trustOf(id, user);

        return this.policy.inCharge(user, computer)
            ? trust
            : {
                  waiting: trust.ask,
                  by: this.#inChargeName(id),
                  asked: this.trustRequests.asked(computer, trust.folder),
              };
    }

    /**
     * `user` prompts in a session whose project waits for a decision that is not theirs: who is in charge hears of it,
     * once for the project (`trust-requests.ts`). Asked for by the page, never by a read.
     */
    async askProjectTrust(id: ConversationId, user: User): Promise<ProjectTrust | TrustWait> {
        this.requireSteer(user, id);

        const { computer, trust } = await this.#trustOf(id, user);

        // Asked again: the right to steer can have gone during the read.
        this.requireSteer(user, id);

        if (trust.ask) {
            const root = this.rootOf(id);

            this.trustRequests.ask(user, {
                computer,
                computerName: this.computerName(computer),
                folder: trust.folder,
                session: String(root),
                title: this.sessionMeta(root)?.title ?? "New session",
            });
        }

        return this.trustFor(id, user);
    }

    /** Where trust decisions and Pi's settings are, for a folder on another computer (`remote-context.ts`). */
    #remoteDirs(): { dataDir: string; agentDir: string } {
        return { dataDir: this.dataDir, agentDir: getAgentDir() };
    }

    /** The environment there of a session on another computer, unwrapped: what `remote-context.ts` reads through. */
    #remoteEnv(id: ConversationId) {
        return this.runners.env(this.runnerOf(id)!, this.cwdOf(id), this.runnerScope(id));
    }

    /** Pi wrote or edited `path`: on another computer, a context file or skill there is read again (`changedThere`). */
    #projectFileChanged(id: ConversationId, path: string): void {
        if (this.runnerOf(id) !== undefined) {
            changedThere(this.#remoteEnv(id), path);
        }
    }

    /**
     * What is known of a session's folder on another computer, at once, for what answers without waiting (the trust
     * routes): read again in the background when old. 409 before its first reading ends.
     */
    #knownFolder(id: ConversationId, reader: User): FolderScan {
        const scan = knownScan(this.#remoteEnv(id), this.cwdOf(id));

        if (scan === undefined) {
            throw new HttpError(
                409,
                `Pi Pocket is still reading this folder on ${this.computerFor(reader, this.runnerOf(id)!)}. Try again in a moment.`,
            );
        }

        return scan;
    }

    /**
     * The answer to "trust this project?" of who is in charge of the computer. On this server it is saved where Pi's CLI
     * keeps its own, as its `/trust` does; for a runner, here. Reading it again ends the project's request, and everyone
     * waiting on it hears.
     */
    async setProjectTrust(
        id: ConversationId,
        user: User,
        choice: TrustChoice,
    ): Promise<ProjectTrust> {
        const runner = this.runnerOf(id);
        const cwd = this.cwdOf(id);
        // Before anything is saved: only who is in charge may read it, or answer.
        const now = await this.projectTrust(id, user);

        // It can move during that read, also to another computer: the answer was for the folder it was in.
        if (this.runnerOf(id) !== runner || this.cwdOf(id) !== cwd) {
            throw new HttpError(
                409,
                "This session moved to another folder. Look again, then answer.",
            );
        }

        // On a runner, the folder as its scan names it; here, as the trust store does.
        const folder = runner === undefined ? now.folder : this.#knownFolder(id, user).folder;

        await this.setFolderTrust(user, runner ?? THIS_SERVER, [folder], choice);

        return this.projectTrust(id, user);
    }

    /**
     * The answer to "trust this project?" of who is in charge of `computer`, for `named` folders there in one save
     * (`skills.ts` `trustDecisions`): the one way a decision is saved, from a session's question and from the Access
     * sheet. On this server it is saved where Pi's CLI keeps its own, as its `/trust` does; for a runner, here, by
     * computer and path there. Each project in those folders was decided: its request ends, and everyone waiting on it
     * hears. 404 for anyone else, as the computer's projects are.
     */
    async setFolderTrust(
        user: User,
        computer: string,
        named: readonly string[],
        choice: TrustChoice,
    ): Promise<void> {
        if (!this.policy.inCharge(user, computer)) {
            throw new HttpError(404, "Not found");
        }

        const [first] = named;

        if (first === undefined) {
            throw new HttpError(400, "Name a folder.");
        }

        const paths = this.#pathsOf(computer);

        if (named.some((folder) => !paths.isAbsolute(folder))) {
            throw new HttpError(400, "Each folder must be a full path.");
        }

        let decisions: { path: string; decision: boolean | null }[];
        const sources = this.#skillsContext.sources();

        // A store that cannot be read is never written over: what it held would be lost. Here it is one store for every
        // folder, so the first folder tells.
        if (
            computer === THIS_SERVER &&
            (await folders.read(
                first,
                "folderTrust",
                first,
                sources.agentDir,
                sources.defaultProjectTrust,
            )) === undefined
        ) {
            throw new HttpError(
                409,
                "Pi's trust store (~/.pi/agent/trust.json) cannot be read, so no answer can be saved. Mend or delete it first.",
            );
        }

        // Asked again: the right can have gone during the read.
        if (!this.policy.inCharge(user, computer)) {
            throw new HttpError(404, "Not found");
        }

        try {
            decisions =
                computer === THIS_SERVER
                    ? await folders.read(
                          first,
                          "saveFoldersTrust",
                          [...named],
                          getAgentDir(),
                          choice,
                      )
                    : saveTrust(this.dataDir, computer, named, paths, choice);
        } catch (error) {
            // The folder did not answer: its own words.
            if (error instanceof HttpError) {
                throw error;
            }

            // An error from the process that reads folders keeps its code, not its class.
            const code = error instanceof Error ? (error as Partial<TrustError>).code : undefined;

            if (code === "no-parent") {
                throw new HttpError(400, describe(error));
            }

            if (code === "unreadable") {
                throw new HttpError(
                    409,
                    computer === THIS_SERVER
                        ? "Pi's trust store (~/.pi/agent/trust.json) cannot be read, so no answer can be saved. Mend or delete it first."
                        : `The trust decisions for ${this.computerName(computer)} cannot be read, so no answer can be saved.`,
                );
            }

            // Any other fault of the write (a full disk, no permission): its own cause, not a store that cannot be read.
            throw new HttpError(
                500,
                `The trust decision could not be saved: ${error instanceof Error ? error.message : String(error)}`,
            );
        }

        // What was saved covers the folders in it: the requests there end, wherever their question was asked.
        this.trustRequests.decidedUnder(
            computer,
            decisions.map((each) => each.path),
        );
    }

    /** The path rules of computer `id`: this server's, or a runner's by its operating system. */
    #pathsOf(id: string): typeof posix {
        return id === THIS_SERVER
            ? process.platform === "win32"
                ? win32
                : posix
            : pathsFor(this.runners.stored(id)?.platform?.os);
    }

    /**
     * Whether the own skills of `folder` on runner `computer` wait for a trust decision, from the scan of a session
     * that works in it (`sessions`: the ones there): read again while the computer is online, until `until` at the
     * latest; else as last read. A folder no session works in is not read, and does not wait.
     */
    async #waitsThere(
        computer: string,
        folder: string,
        sessions: readonly number[],
        until: number,
    ): Promise<boolean> {
        for (const session of sessions) {
            const id = session as unknown as ConversationId;

            if (this.cwdOf(id) !== folder) {
                continue;
            }

            const env = (() => {
                try {
                    return this.#remoteEnv(id);
                } catch {
                    // Its starter may no longer use the computer: another session there can still tell.
                    return undefined;
                }
            })();

            if (env === undefined) {
                continue;
            }

            const known = (): FolderScan | undefined => knownScan(env, folder);
            const scan = this.runners.link(computer).online
                ? await new Promise<FolderScan | undefined>((resolve) => {
                      const timer = setTimeout(
                          () => resolve(known()),
                          Math.max(0, until - Date.now()),
                      );

                      void latestScan(env, folder).then((value) => {
                          clearTimeout(timer);
                          resolve(value ?? known());
                      });
                  })
                : known();

            return scan !== undefined && projectThere(scan, computer, this.#remoteDirs()).trust.ask;
        }

        return false;
    }

    /**
     * The projects of the sessions on `computer` that are not archived, and how Pi trusts their folders (`projects.ts`),
     * with the other folders of the grid that have a trust control of their own; for who is in charge of it alone, 404
     * for anyone else.
     */
    async projectsOn(user: User, computer: string): Promise<ProjectsView> {
        const allowed = (): void => {
            if (
                !this.policy.inCharge(user, computer) ||
                (computer !== THIS_SERVER && this.runners.stored(computer) === undefined)
            ) {
                throw new HttpError(404, "Not found");
            }
        };

        allowed();

        const there = Object.entries(this.#sessions).filter(
            ([, meta]) =>
                meta.archived !== true &&
                meta.pip === undefined &&
                (meta.runner ?? THIS_SERVER) === computer &&
                this.workspaceScheme(meta.cwd) === undefined,
        );
        const sessions = there.map(([id, meta]) => ({ id: Number(id), cwd: meta.cwd }));
        const sources = this.#skillsContext.sources();
        const paths = this.#pathsOf(computer);
        const trustOf = (folder: string) =>
            computer === THIS_SERVER
                ? folderTrust(folder, sources.agentDir, sources.defaultProjectTrust)
                : folderTrustThere(this.#remoteDirs(), computer, folder, paths);
        // The folders with a row in the grid (`web/sheets/access-tree.js` `foldersOf`): the home folder, each folder
        // given there, and the folder each session counts as working in. Here the home folder is the one the skills go
        // by (`SkillsContext.sources`), whose own `.agents/skills` is everyone's and waits for no decision.
        const home =
            computer === THIS_SERVER ? this.home : this.runners.stored(computer)?.platform?.home;
        const fallback =
            computer === THIS_SERVER ? sources.defaultProjectTrust : defaultTrust(sources.agentDir);
        const rows = [
            ...(home ? [home] : []),
            ...Object.values(this.config.computer(computer)?.given ?? {}).flat(),
            ...there.map(([, meta]) => this.accessFolder(meta)),
        ];
        const ids = sessions.map((each) => each.id);

        const projects = await projectsOf(
            sessions,
            (session) => this.memory.project(session.id as unknown as ConversationId, session.cwd),
            trustOf,
        );
        // After the projects, not beside them: which folders are in a project decides which are read below.
        const inProject = (folder: string): boolean =>
            projects.some((each) => inFolder(folder, each.root) || each.folders.includes(folder));
        // One limit for all the folders read on a runner: a computer that does not answer holds the grid no longer.
        const until = Date.now() + SCAN_WAIT_MS;
        const folders = await foldersWithTrust(rows, trustOf, async (folder) => {
            // Pi asks about a folder only with this setting: with another, nothing waits. And a folder in a project is
            // not read: its project's row says "Not decided", and a computer can have hundreds of those.
            if (fallback !== "ask" || inProject(folder)) {
                return false;
            }

            if (computer !== THIS_SERVER) {
                return this.#waitsThere(computer, folder, ids, until);
            }

            // Each folder's skill files are read in one go: other work gets its turn between two folders.
            await new Promise<void>((resolve) => setImmediate(resolve));

            return readProjectTrust(folder, sources).ask;
        });

        // Asked again: the projects were looked up meanwhile (git, here or on the runner), and the right can have gone.
        allowed();

        return { defaultProjectTrust: fallback, projects, folders };
    }

    /**
     * Pi's skills in a conversation's folder, to run as `/skill:name`. For a session on another computer, those there, as
     * last read (`remote-context.ts`): none before the first reading ends.
     */
    async skillCommands(id: ConversationId): Promise<SkillCommand[]> {
        const runner = this.runnerOf(id);

        if (runner !== undefined) {
            const scan = knownScan(this.#remoteEnv(id), this.cwdOf(id));

            return scan === undefined ? [] : this.#remoteSkills(scan, runner);
        }

        return this.#skillsContext.skillCommands(id);
    }

    #remoteSkills(scan: FolderScan, runner: string): SkillCommand[] {
        return projectThere(scan, runner, this.#remoteDirs()).skills.map((skill) => ({
            name: skill.name,
            description: skill.description,
            path: skill.filePath,
            baseDir: skill.baseDir,
        }));
    }

    /**
     * `skillCommands` as they are now, and how to read a skill's file: for a session on another computer, its folder
     * there read again when old (or as last read, when it cannot be reached), and the file read there.
     */
    async skillsToRun(
        id: ConversationId,
    ): Promise<{ skills: SkillCommand[]; read?: (path: string) => Promise<string> }> {
        const runner = this.runnerOf(id);

        if (runner === undefined) {
            return { skills: await this.skillCommands(id) };
        }

        const env = this.#remoteEnv(id);
        const scan = await latestScan(env, this.cwdOf(id));

        return {
            skills: scan === undefined ? [] : this.#remoteSkills(scan, runner),
            read: (path) => readRemoteText(env, path),
        };
    }

    /** Pi's prompt templates, as a conversation in its folder offers them. */
    promptTemplates(id: ConversationId): Promise<PromptTemplate[]> {
        // A session on another computer: this server's own templates, in Pi's folder or where its settings say, with
        // paths from Pi's folder. None of its project there: nothing here is read for its folder.
        return this.#skillsContext.promptTemplates(id, this.runnerOf(id) !== undefined);
    }

    // ─── Extensions and owner settings (`app/owner-settings.ts`) ─────────────

    /** Only a successfully installed module changes the harness. */
    get freehand(): boolean {
        return this.#registry?.snapshot().extension("pocket-freehand") !== undefined;
    }

    /** Whether Lancet Guard's module is on here; Pi's own setting may still turn the guard off. */
    guardOn(): boolean {
        return this.loader.enabled(GUARD_FILE);
    }

    /** Whether the owner has Lancet Guard off, here or in Pi's own setting. One that is on but not ready, or missing, is not off. */
    guardOff(): boolean {
        return this.config.extensionChoice(GUARD_FILE) !== true || this.guard.switchedOff;
    }

    guardStatus(): Promise<GuardStatus> {
        return guardStatus(this);
    }

    setExtensionExtraFolders(user: User, file: string, enabled: unknown): void {
        setExtensionExtraFolders(this, user, file, enabled);
    }

    extensions(user: User): Promise<{
        modules: (ExtensionInfo & { canManage: boolean; extraFolders?: boolean })[];
        guard: GuardStatus;
        dropIns?: string;
    }> {
        return extensions(this, user);
    }

    setExtensionEnabled(user: User, file: string, enabled: boolean): Promise<void> {
        return setExtensionEnabled(this, this.#owner, user, file, enabled);
    }

    reloadExtension(user: User, file: string): Promise<void> {
        return reloadExtension(this, this.#owner, user, file);
    }

    setupGuardModel(user: User): Promise<void> {
        return setupGuardModel(this, this.#owner, user);
    }

    setApprovalRule(user: User, rule: unknown): Promise<void> {
        return setApprovalRule(this, this.#owner, user, rule);
    }

    /** Keep warm's settings changed: tabs hear the new time limit, and open views show each session's state. */
    async keepWarmSettingsChanged(): Promise<void> {
        this.cacheKeeper.reconsider();
        this.refreshViews();
        await this.#refreshClients();
    }

    setOnboarding(user: User, status: unknown): Promise<void> {
        return setOnboarding(this, this.#owner, user, status);
    }

    setWorktreesEnabled(user: User, enabled: unknown): Promise<void> {
        return setWorktreesEnabled(this, this.#owner, user, enabled);
    }

    setWorktreeCleanupOnComplete(user: User, enabled: unknown): Promise<void> {
        return setWorktreeCleanupOnComplete(this, this.#owner, user, enabled);
    }

    setWorktreeCleanupDelayHours(user: User, hours: unknown): Promise<void> {
        return setWorktreeCleanupDelayHours(this, this.#owner, user, hours);
    }

    requireWorktreesEnabled(): void {
        if (!this.config.worktreesEnabled) {
            throw new HttpError(403, WORKTREES_DISABLED_MESSAGE);
        }
    }

    releasedWorktreeMessage(id: ConversationId): string | undefined {
        const root = this.rootOf(id);
        const released = this.sessionMeta(root)?.worktreeReleased;

        if (released === undefined) {
            return undefined;
        }

        return releasedMessage(released);
    }

    requireWorktreeNotReleased(id: ConversationId): void {
        const message = this.releasedWorktreeMessage(id);

        if (message !== undefined) {
            throw new HttpError(409, message);
        }
    }

    /** Transaction-scoped fail-closed guard against races between execution admission and completion release. */
    async requireWorktreeNotReleasedInTx(
        tx: Tx,
        id: ConversationId,
        options: { keepRelease?: boolean } = {},
    ): Promise<void> {
        const root = this.rootOf(id);
        const meta = (await tx.doc(SessionsDoc)).items[String(root)];
        const released = meta?.worktreeReleased;

        if (released !== undefined) {
            throw new HttpError(409, releasedMessage(released));
        }

        // Admitting any new execution durably revokes any pending completion-release handoff.
        if (meta?.worktreeReleaseHandoff !== undefined && options.keepRelease !== true) {
            delete meta.worktreeReleaseHandoff;
        }
    }

    setLimitWaitHours(user: User, hours: unknown): Promise<void> {
        return setLimitWaitHours(this, this.#owner, user, hours);
    }

    extensionSettings(user: User, module: string) {
        return extensionSettings(this, user, module);
    }

    setExtensionSettings(user: User, module: string, change: unknown) {
        return setExtensionSettings(this, user, module, change);
    }

    setPipCompactAt(user: User, tokens: unknown): Promise<void> {
        return setPipCompactAt(this, this.#owner, user, tokens);
    }

    setModelAutoCompactAt(
        user: User,
        model: unknown,
        tokens: unknown,
    ): Promise<Readonly<Record<string, number>>> {
        return setModelAutoCompactAt(this, this.#owner, user, model, tokens);
    }

    setThemeDefault(user: User, choice: unknown): Promise<void> {
        return setThemeDefault(this, this.#owner, user, choice);
    }

    #themeDefaultStillHere(): Promise<void> {
        return themeDefaultStillHere(this, this.#owner);
    }

    setDefaultModel(user: User, choice: unknown): Promise<void> {
        return setDefaultModel(this, this.#owner, user, choice);
    }

    /**
     * Whether a provider's sign-in expired and needs a person to sign in again: the model menu and a session's model chip
     * mark its models, and subagents on another model are refused them (`resolveModel`). A session's own run still tries.
     */
    readonly signInNeeded = (provider: string): boolean =>
        this.providers.needsSignIn(provider) !== undefined;

    setSubagentModels(user: User, models: unknown): Promise<void> {
        return setSubagentModels(this, this.#owner, user, models);
    }

    localClassifierStatus(user: User): LocalClassifierStatus {
        return localClassifierStatus(this, user);
    }

    setupLocalClassifier(user: User): Promise<LocalClassifierStatus> {
        return setupLocalClassifier(this, this.#owner, user);
    }

    removeLocalClassifier(user: User): Promise<LocalClassifierStatus> {
        return removeLocalClassifier(this, this.#owner, user);
    }

    classifierModels(user: User): { spec: string; name: string; provider: string }[] {
        return classifierModels(this, user);
    }

    setClassifierModel(user: User, spec: unknown): Promise<void> {
        return setClassifierModel(this, this.#owner, user, spec);
    }

    allowSubagentModel(user: User, model: unknown, allowed: unknown): Promise<readonly string[]> {
        return allowSubagentModel(this, this.#owner, user, model, allowed);
    }

    /** Send clients a fresh hello, every one or those of the people `to` names: what it carries changed. */
    async #refreshClients(to: (user: User) => boolean = () => true): Promise<void> {
        for (const client of this.#clients) {
            if (to(client.user)) {
                const accessEpoch = this.#accessEpoch;
                const data = await this.hello(client.user);

                this.#sendHello(client, data, accessEpoch);
            }
        }
    }

    // ─── Browser ────────────────────────────────────────────────────────────

    /** The browser is on while its extension module is: the owner turns both off together in Extensions. */
    browserOn(): boolean {
        return this.loader.extensionNames().includes(BROWSER_EXTENSION);
    }

    #browserEvent(conversationId: ConversationId, state: BrowserState) {
        return { conversationId: Number(conversationId), ...state };
    }

    /**
     * Resume the harness at `at`, its earliest sleep not yet due. The delay is counted on the monotonic clock, so a
     * clock jump makes it wrong: `#watchClock` arms it again.
     */
    #armWake(at: number | undefined): void {
        clearTimeout(this.#wakeTimer);
        this.#wakeTimer = undefined;
        this.#wakeAt = at;

        // The harness calls `onWake` from its open on: startup's work (revoked people, secrets, PiP) comes before any
        // sleep runs, and startup's own resume arms the wake.
        if (at === undefined || this.#closing !== undefined || !this.#resumed) {
            return;
        }

        // A delay longer than a timer holds is waited for in steps.
        const delay = Math.min(Math.max(0, at - this.now()), 2_147_483_647);

        this.#wakeTimer = setTimeout(() => {
            this.#wakeTimer = undefined;

            if (this.now() < at) {
                this.#armWake(at);

                return;
            }

            this.#resumeHarness();
        }, delay);
    }

    #resumeHarness(): void {
        if (this.#closing !== undefined || !this.#resumed) {
            return;
        }

        try {
            this.harness.resume();
        } catch (error) {
            this.#log(`Sleeping work could not be resumed: ${describe(error)}`);
        }
    }

    /**
     * Wake durable work whose time came while the machine slept, and keep the wake for the rest on time. Timers run on
     * the monotonic clock, which stops during a suspend on Linux: a sleep's timer fires that much later than its
     * wall-clock time, so a scheduled message due during or after a night's suspend would wait for hours. When the
     * clock moved further than the timers did, the harness looks again for sleeps that are due, and the wake for the
     * next one is armed again from the clock. On macOS and Windows the monotonic clock goes on in a suspend, but a
     * wait for events does not: this check, every 30 seconds, also ends such a wait.
     */
    #watchClock(): void {
        let wall = this.now();
        let monotonic = performance.now();

        this.#clockTimer = setInterval(() => {
            const jumped = this.now() - wall - (performance.now() - monotonic) > 1_000;

            wall = this.now();
            monotonic = performance.now();

            if (jumped) {
                this.#armWake(this.#wakeAt);
                this.#resumeHarness();
                this.sessionCleanup.autoWorktreeCleanup.rescheduleCompletionReleases();
            }
        }, this.#clockCheckMs);
        this.#clockTimer.unref();
    }

    // ─── Shutdown ───────────────────────────────────────────────────────────

    close(): Promise<void> {
        this.#closing ??= (async () => {
            // First, while everything still works: stop automatic housekeeping and let in-flight worktree
            // removals finish their commits, then the repository lookups, whose git runs in a session's folder
            // (Windows keeps a folder in use until git ends). Not for long: the rest must close too, and the next
            // start finishes any removal cut off after git.
            let removalsLimit: NodeJS.Timeout | undefined;

            await Promise.race([
                Promise.allSettled([
                    this.sessionCleanup.close(),
                    this.commands.removalsSettled().finally(() => this.commands.reposNoted()),
                ]),
                new Promise<void>((resolve) => {
                    removalsLimit = setTimeout(resolve, CLEANUP_LIMIT_MS);
                }),
            ]);
            clearTimeout(removalsLimit);
            clearInterval(this.#accountExpiryTimer);
            await this.#expiringAccounts;
            // A PiP being given its extensions writes to the storage that closes below.
            await this.pip.retuned();
            clearTimeout(this.#sessionsTimer);
            // Runners reconnect to the next server; their daemons keep running meanwhile (offline is offline).
            this.runners.close();
            clearTimeout(this.#usageTimer);
            clearTimeout(this.#pipTuneTimer);
            clearTimeout(this.#moveUpTimer);
            this.#pendingMoveUp.clear();
            clearInterval(this.#seenPruneTimer);
            clearInterval(this.#clockTimer);
            clearTimeout(this.#wakeTimer);
            this.#stopWebWatch?.();
            this.alerts.close();
            this.assistantTurns.close();
            this.surfacePending.close();
            this.themes.close();
            await this.cacheKeeper.close();
            this.spend.close();
            this.limits.close();
            this.resumes.close();
            this.background.close();
            this.#unsetComponents?.();
            this.thingHub.closeAll();
            this.widgetLive.close();
            this.#unsubscribeApprovals?.();
            this.#unsubscribeBrowsers?.();
            this.guard.close();
            this.localClassifier.close();

            // Before the modules' cleanups: their limit is shorter, and a provider's module may go with them.
            await this.#closeWorkspaces();

            // Modules' cleanups may wait (closing a connection), but not for long: the rest must close too.
            const cleaned = this.loader?.close();

            // After the loader: its last changes could set it again.
            clearTimeout(this.#websTimer);

            for (const client of this.#clients) {
                client.send("closing", {});
            }

            for (const pending of this.#rooms.values()) {
                void pending.then(
                    (room) => room.close(),
                    () => {},
                );
            }

            this.providers.close();

            // A timer that holds the process: with nothing else to do, Node would end it here, before the rest closed.
            let limit: NodeJS.Timeout | undefined;

            await Promise.race([
                cleaned,
                new Promise<void>((resolve) => {
                    limit = setTimeout(resolve, CLEANUP_LIMIT_MS);
                }),
            ]);
            clearTimeout(limit);
            let storageClosed = false;

            try {
                // Persist any dirty compact recall control checkpoints before closing storage.
                if (this.harness !== undefined && this.transcriptRecall.enabled()) {
                    let flushLimit: NodeJS.Timeout | undefined;

                    await Promise.race([
                        this.transcriptRecall.flushDirty().catch(() => {}),
                        new Promise<void>((resolve) => {
                            flushLimit = setTimeout(resolve, 1_500);
                        }),
                    ]);
                    clearTimeout(flushLimit);
                }

                // Close writes no outcome: running work resumes when the next process opens the storage.
                if (this.harness !== undefined) {
                    await this.harness.close(context);
                } else {
                    await this.#openingStorage?.close(context);
                }

                // Unsubscribe commit & run-end listeners only after storage stops accepting commits so no late
                // commit during shutdown slips through unobserved.
                this.#unsubscribeCommits?.();
                this.#unsubscribeRunEnds?.();
                storageClosed = true;
                await this.providers
                    .settleAccounts()
                    .catch(() => this.#log("Codex account credentials did not settle"));

                await this.agentProcesses.close();
            } finally {
                await this.claudeCode.close();
                // After the harness: a browser call cut off by the stop resumes as interrupted, not as failed.
                await this.browsers.closeAll({ final: true }).catch(() => {});

                if (storageClosed) {
                    this.#releaseLock?.();
                }
            }
        })();

        return this.#closing;
    }
}

/**
 * Continue on the runtime's calls: after Pi and the caller shaped a request, each shaper may replace the payload, the
 * last one closest to the wire. With no shaper, the call goes on untouched. A shaper may answer with a promise. One
 * that throws is logged and skipped: a faulty module must not fail the model call. A shaped call sends its whole
 * request: an Anthropic thread continuation would leave out the system blocks and tools a shaper may have changed.
 */
export function installRequestShaping(
    models: { streamSimple: ModelRuntime["streamSimple"] },
    shapers: readonly ModelRequestShaper[],
    log: (line: string) => void,
): void {
    const stream = models.streamSimple.bind(models);

    models.streamSimple = (model, context, options) => {
        if (shapers.length === 0) {
            return stream(model, context, options);
        }

        return stream(model, context, {
            ...options,
            disableContinuation: true,
            onPayload: async (payload, payloadModel) => {
                const asked = await options?.onPayload?.(payload, payloadModel);
                let next = asked ?? payload;
                let shaped = asked;

                for (const shape of [...shapers]) {
                    try {
                        const replaced = await shape(next, model);

                        if (replaced !== undefined) {
                            next = replaced;
                            shaped = replaced;
                        }
                    } catch (error) {
                        log(`A model request shaper failed and was skipped: ${describe(error)}`);
                    }
                }

                return shaped;
            },
        });
    };
}

/**
 * Pi Durable's coding tools, whose `read` shrinks and converts images with Photon, in a worker thread that exits when
 * idle. Without Photon's WebAssembly, `read` sends only images that fit the model's limits as they are.
 */
async function codingTools(log: (line: string) => void) {
    let coding = inAgentProcess(CodingTools);

    try {
        const node = import.meta.resolve("@earendil-works/pi-durable/images/node");

        // Where Pi Durable loads it from, so a missing package shows now and not on the first image.
        createRequire(node).resolve("@silvia-odwyer/photon/photon_rs_bg.wasm");
        coding = inAgentProcess(createCodingTools({ images: await createNodePhotonImages() }));
    } catch (error) {
        log(`read cannot shrink images, Photon is missing: ${describe(error)}`);
    }

    return {
        ...coding,
        tools: coding.tools?.map((tool) => {
            switch (tool.name) {
                case "read":
                    return withRunnerRead(tool);

                case "edit":
                    return withRunnerEdit(tool);

                default:
                    return tool;
            }
        }),
    };
}
