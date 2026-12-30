/**
 * One conversation's shared live view: the committed Pi Durable view plus Pi Pocket's own documents, projected into
 * small updates for every browser tab attached to it, and who is here and typing (memory only).
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type {
    AgentState,
    Conversation,
    ConversationId,
    ConversationView,
    ConversationWatch,
    EntryRecord,
    InboxItem,
    InboxState,
    LiveState,
    UsageState,
} from "@earendil-works/pi-durable";
import type { PocketApp } from "./app.ts";
import type { Head } from "./branches.ts";
import type { User } from "./config.ts";
import {
    type ArtifactMeta,
    ArtifactsDoc,
    AuthorsDoc,
    ChatDoc,
    type ChatMessage,
    type Decision,
    DecisionsDoc,
    type Goal,
    GoalDoc,
    HeldDoc,
    type HeldMessage,
    LinkedSessionPeersDoc,
    type Notes,
    NotesDoc,
    type Pin,
    PinsDoc,
    PlanDoc,
    PlanDraftDoc,
    type PrWatch,
    ReactionsDoc,
    type Schedule,
    ScheduleDoc,
    type SubagentRecord,
    STOPPED,
    SubagentsDoc,
    SurfacesDoc,
    type Turns,
    TurnsDoc,
    WatchDoc,
} from "./docs.ts";
import { COMMAND_ENTRY, SHELL_ENTRY, UPLOAD_INPUT } from "./entry-format.ts";
import {
    type EntryPresentations,
    type ProjectOptions,
    presentationOptions,
    queuePresentation,
} from "./entry-presentation.ts";
import { describe } from "./errors.ts";
import { limitParallel } from "./folder-access.ts";
import { agentInfo } from "./models.ts";
import {
    type ClientBlock,
    type ClientEntry,
    type ClientLive,
    type ClientLiveUpdate,
    firstEntries,
    lightEntry,
    liveMessageDelta,
    PEEK_LINES,
    type PeekLine,
    peekLines,
    projectedKind,
    projectEntry,
    projectLimit,
    projectLive,
    projectStats,
    sharedEntry,
    sharedLive,
    turnStart,
} from "./projection.ts";
import type { RoleWord } from "./rights.ts";
import { roomTranscript, watchRoom } from "./room-history.ts";
import { describeRepeat } from "./when.ts";
import type { Surface } from "./surfaces/types.ts";
import { viewOf } from "./surfaces/view.ts";
import { fingerprint } from "../../web/text-hash.js";

const context = BACKGROUND_CONTEXT;

/** The documents a room shows besides the transcript. A commit to one of them updates the rooms that show it. */
export const ROOM_DOCS = new Set(
    [
        AuthorsDoc,
        ArtifactsDoc,
        SubagentsDoc,
        ChatDoc,
        ReactionsDoc,
        PinsDoc,
        NotesDoc,
        TurnsDoc,
        DecisionsDoc,
        PlanDoc,
        PlanDraftDoc,
        ScheduleDoc,
        GoalDoc,
        WatchDoc,
        LinkedSessionPeersDoc,
        HeldDoc,
        SurfacesDoc,
    ].map((doc) => doc.definition.kind),
);
/** A typing indicator lasts this long unless the browser renews it. */
const TYPING_MS = 6000;
/** A room groups ordinary updates, but makes first text and stored tool results wait less. */
const VIEW_MS = 90;
const EARLY_VIEW_MS = 25;
/** Peek tiles change at most this often: they are glanced at, and a streaming answer changes much more often. */
const PEEK_MS = 1000;
/** Entries read from the end of a session for its peek tile: enough to find the results of the calls it shows. */
const PEEK_ENTRIES = PEEK_LINES * 3;
/** How often an open view looks at its folder's branch, for one switched outside the app while the session is quiet. */
const HEAD_MS = 3000;
/** How long a view that opens waits for its folder's branch. */
const HEAD_WAIT_MS = 300;
/** How much of a waiting call's command and reason a tile gets: the tile allows only short commands anyway. */
const PEEK_SUBJECT = 500;
const PEEK_REASON = 300;
/**
 * How much of a waiting message the queue gets: its row shows one line. A long paste or a batch of subagents' reports
 * can be megabytes, which every open tab would download each time the queue changes.
 */
const QUEUED_TEXT = 500;
/**
 * How much of one waiting message a tab gets when its person asks to read it all (Show more): the whole of any message
 * a person writes, but not a paste of megabytes.
 */
const QUEUED_FULL = 100_000;
/** How many of the newest messages keep which submission placed them (`Room.submissionPlaced`). */
const LINKS = 256;

/** What a peek tile shows of a session: its last steps, the subagents at work there, and the calls waiting. */
export type PeekSummary = {
    conversationId: ConversationId;
    lines: PeekLine[];
    /** The session's subagents at work now, newest asked first: a tile says what each does from its own peek. */
    agents: {
        name: string;
        conversationId: ConversationId;
        asked?: string;
        askedAt?: number;
    }[];
    approvals: {
        id: string;
        conversationId: ConversationId;
        tool: string;
        subject: string;
        reason: string;
        requestedBy?: string;
        /** A command this person typed (`!`), not a call of Pi's: who is in charge of the computer allows it. */
        typedBy?: string;
        /** An extension's question (`host.ask`): answered on its card, where its fields are. */
        form?: true;
    }[];
};

/** How much of a message's text `userMessages` sends: enough to show, and to cut where the browser wants. */
const USER_MESSAGE_TEXT = 4000;

/** One browser tab's event stream. */
export interface Client {
    readonly id: string;
    readonly user: User;
    /** The conversation this tab watches; cleared when the person may not (or no longer may) see it. */
    conversationId: ConversationId | undefined;
    send(
        event: string,
        data: unknown,
        conversation?: ConversationId,
        options?: { accessEpoch: number },
    ): void;
    /** Drop events waiting for this tab about a conversation it may no longer see. */
    forget?(conversation: ConversationId): void;
    /**
     * Drop the lists waiting for this tab that were made for what its person could see or use before (the session
     * list, the subagents board, People, approvals, computers, and saved lists): a long-poll tab keeps an answer until it says it has
     * it, and would get them again. True when one was dropped: each list as it is now must be sent then, whether or not
     * it differs from the last.
     */
    forgetLists?(): boolean;
    /** End this tab's connection, for someone who was removed. */
    close?(): void;
    /** False while the tab is hidden: the person is away, and push notifications may reach them. */
    visible?: boolean;
    /**
     * The tab runs in an embedder that shows notifications itself (`web/host.js`): Web Push
     * cannot reach it, so the server sends it each notification over this connection, as this
     * event. A page from before 0.28.0-beta.7, still open after an update, hears `desktop-notify`.
     */
    readonly embedder?: "embedder-notify" | "desktop-notify";
    /** The tab's browser runs on the server's machine (`local-browser.ts`): its file manager is one the person sees. */
    readonly local?: boolean;
    /** Entries this client has, so updates carry only new ones. */
    readonly sentEntries: Set<number>;
    orderKey: string;
    /** How many ids the order this tab has holds (`orderKey`), for an update that sends only the ones after them. */
    orderCount?: number;
    /** The JSON of each slow-changing view field this client last got, so updates repeat only those that changed. */
    sentFields?: Map<string, string>;
    /**
     * What the tab's code understands of updates (`PROTOCOL` in `web/store.js`): 2 keeps the queue an update leaves out;
     * 3 also takes the live message as what changed (`liveMessageDelta`); 4 also takes a full view with only the newest
     * entries (`firstEntries`); 5 also takes them light at first (`lightEntry`), whole in the update after. 7 also gets
     * the full draft on its own queue cards. A tab below 3 gets the whole live message with each update; older code,
     * which names none, also gets the queue.
     */
    readonly protocol?: number;
    /** The blocks of the live message this tab has, for protocol 3: undefined when it has none. */
    liveBlocks?: ClientBlock[];
    /**
     * What a tab of protocol 6 kept of the session it opens, from an earlier visit or before a reconnect (`haveOf` in
     * `web/view-cache.js`): the first `count` ids of the order, which join to `key` (`fingerprint`), and the entries from
     * `from` to `count` whole, as a server of build `build` (`serverBuild`) sent them. Its first full view (`Room.push`)
     * then leaves those out, with that part of the order. Used once, then cleared.
     */
    have?: { from: number; count: number; key: string; build: string };
    /** This tab can keep a first view after it has moved on to another visit. */
    readonly cacheViews?: boolean;
    /**
     * This connection, apart from others of the same tab id: a duplicated browser tab keeps the id, and a reconnect
     * briefly overlaps the old connection. Sent in `hello`; peek lists name it.
     */
    readonly connection: string;
    /** Other sessions this tab shows as peek tiles on screen now; each gets `peek` events (`PocketApp.setPeeks`). */
    peeks?: Set<ConversationId>;
    /** The number of the last peek list taken, so one that arrives late does not undo a newer one. */
    peekSeq?: number;
    /** The number of the last switch taken (`PocketApp.switchTo`), so one that arrives late does not undo a newer one. */
    switchSeq?: number;
    /** Counts the times the tab entered a session: a room that opens after a later switch is not entered. */
    visit?: number;
    /** This tab shows the subagents board: it gets every subagent with each session list (`PocketApp.setBoard`). */
    board?: boolean;
    /** The number of the last board request taken, so one that arrives late does not undo a newer one. */
    boardSeq?: number;
    /** The JSON of the subagents this tab's board last got, so an unchanged list is not sent again. */
    boardSent?: string;
    /** The JSON of the session list this tab last got, so an unchanged list is not sent again. */
    sessionsSent?: string;
    /**
     * This tab's PiP panel, while open: a view of PiP's conversation beside the one the tab shows, which reaches the tab
     * as `pipview` events (`PocketApp.setPip`).
     */
    pip?: Client;
    /** The number of the last PiP panel request taken, so one that arrives late does not undo a newer one. */
    pipSeq?: number;
    /** The JSON of the PiP state this tab last got (`pip` events), so an unchanged one is not sent again. */
    pipSent?: string;
    /** The JSON of the usage providers this tab last got (`usage` events, the owner's only), so an unchanged one is not sent again. */
    usageSent?: string;
}

/** The per-reader state that builds a view, independent of whether the reader joined the room. */
type ViewReader = Pick<
    Client,
    | "user"
    | "protocol"
    | "have"
    | "sentEntries"
    | "orderKey"
    | "orderCount"
    | "sentFields"
    | "liveBlocks"
>;

export type TypingPlace = "chat" | "pi";

export type Person = {
    id: string;
    name: string;
    role: string;
    /** What the page asks of the role (`roles.ts` `roleSaid`). */
    owner: boolean;
    prompts: boolean;
    /** The one word the page says of them (`rights.ts` `roleWord`). */
    word: RoleWord;
    tabs: number;
    typing?: TypingPlace;
    away?: boolean;
};

/** The subagents with a report on its way: waiting in the outbox, or in the batch sent and still queued. */
export function reportingOf(
    doc:
        | {
              outbox?: readonly { name: string }[];
              sending?: { reports: readonly { name: string }[] };
          }
        | null
        | undefined,
): Set<string> {
    return new Set(
        [...(doc?.outbox ?? []), ...(doc?.sending?.reports ?? [])].map((report) => report.name),
    );
}

/**
 * What a waiting message says: its own text, which comes first, not the files it mentions (text parts after it) or the
 * images it carries. A message of images alone says how many.
 */
function queuedText(content: unknown): string {
    if (typeof content === "string") {
        return content;
    }

    if (!Array.isArray(content)) {
        return "";
    }

    const parts = content as ({ type?: unknown; text?: unknown } | null)[];
    const text = parts.find((part) => part?.type === "text" && typeof part.text === "string")
        ?.text as string | undefined;
    const images = parts.filter((part) => part?.type === "image").length;

    // A blank text says nothing: a message of it and images says how many.
    if (text?.trim() || images === 0) {
        return text ?? "";
    }

    return images === 1 ? "1 image" : `${images} images`;
}

/** The start of `text`, at most `QUEUED_TEXT` characters, ending with "…" when it is cut, and never inside a character. */
function cutQueued(text: string, most = QUEUED_TEXT): string {
    if (text.length <= most) {
        return text;
    }

    const end = /[\uD800-\uDBFF]/.test(text[most - 1] ?? "") ? most - 1 : most;

    return `${text.slice(0, end)}…`;
}

/**
 * What a waiting message says, for its row's Show more: up to `QUEUED_FULL` characters of the text its row shows the
 * start of. Undefined for an input whose row shows a module's label instead of its body (`queuePresentation`). Anyone
 * who sees the session may read it: they read its start in the queue, and all of it once Pi takes it.
 */
function queuedFullText(
    item: InboxItem,
    presentations: EntryPresentations,
    wrote: boolean,
): string | undefined {
    if (item.mode === "write") {
        const written = writtenText(item);

        return written === undefined ? undefined : cutQueued(written, QUEUED_FULL);
    }

    const text = queuedText(item.content);

    return queuePresentation(item.entry?.kind, text, item.entry?.data, presentations, wrote) ===
        undefined
        ? cutQueued(text, QUEUED_FULL)
        : undefined;
}

/** A waiting `!` command's or extension command's text, or undefined for any other input. */
function writtenText(item: InboxItem): string | undefined {
    const command = String((item.entry?.data as { command?: unknown } | undefined)?.command ?? "");

    return item.entry?.kind === SHELL_ENTRY
        ? `$ ${command}`
        : item.entry?.kind === COMMAND_ENTRY
          ? `/${command}`
          : undefined;
}

/**
 * The subagents a message of reports carries (`extensions/subagents.ts` joins those that arrive together into one), or
 * undefined for any other message. Read from the whole text: the queue gets only its start.
 */
function reportNames(text: string): string[] | undefined {
    // Only a message that starts with a report is one: a person's own may begin "[subagent " too.
    if (!/^\[subagent \S+ (?:answered|failed|stalled|stopped)/.test(text)) {
        return undefined;
    }

    return [
        ...new Set(
            [...text.matchAll(/\[subagent (\S+) (?:answered|failed|stalled|stopped)/g)].map(
                (match) => match[1]!,
            ),
        ),
    ];
}

/**
 * The linked session a message came from (`linked-sessions.ts`), by the address this session knows it by, and whether it
 * is that session's report (its final answer, or why it failed or stopped), or undefined for any other message.
 */
function linkedSender(text: string): { address: string; report: boolean } | undefined {
    const match = /^(?:\[from: [^\]\n]{1,60}\] )?\[via linked session (\S+)\] /.exec(text);

    if (match === null) {
        return undefined;
    }

    const rest = text.slice(match[0].length);

    return {
        address: match[1]!,
        report: /^Linked session \S+ (?:finished its run|failed:|was stopped)/.test(rest),
    };
}

/** Whether a subagent failed (not stopped), and a person dealt with that failure: the one it has now. */
function failureDealtWith(record: SubagentRecord): boolean {
    return (
        record.failed === true &&
        record.error !== STOPPED &&
        record.dealtAt !== undefined &&
        record.dealtAt === (record.answeredAt ?? 0)
    );
}

/** The time of the newest thing a subagent did: asked, or answered (or failed to). */
export const newestOf = (record: SubagentRecord): number =>
    Math.max(record.askedAt ?? 0, record.answeredAt ?? 0);

/** Whether a person hid a subagent from its parent's bar, and it did nothing since. */
function hidden(record: SubagentRecord): boolean {
    return record.hiddenAt !== undefined && newestOf(record) <= record.hiddenAt;
}

/**
 * The model a subagent runs on, as its row shows it: the model's name (its id when the model is not known here), its
 * thinking level, and `other` when it is not the model of the conversation that started it.
 */
export type SubagentModel = { name: string; thinking?: string; other?: true };

/** The computer a subagent runs on, for the web app: its name, and `other` when it is not its session's computer. */
export type SubagentComputer = { name: string; other?: true };

/**
 * One subagent as the web app shows it, in its parent's subagents bar and on the subagents board: what it was asked and
 * when, whether it works, and how it ended (`stopped` is a `failed` that was stopped; `dealt`, a failure a person
 * dealt with, which needs nobody now), whether a person hid it from the bar (`hidden`), the model it runs on
 * (`runsOn`), and the computer it runs on, once this server has a linked computer (`computer`,
 * `PocketApp.subagentComputer`).
 */
export function subagentView(
    name: string,
    record: SubagentRecord,
    busy: boolean,
    reporting: boolean,
    limited?: number,
    resuming?: boolean,
    runsOn?: SubagentModel,
    computer?: SubagentComputer,
) {
    return {
        name,
        conversationId: record.conversationId,
        busy,
        ...(runsOn === undefined ? {} : { runsOn }),
        ...(computer === undefined ? {} : { computer }),
        // Its request waits for its provider's limit to clear: when the next request goes out.
        ...(limited === undefined ? {} : { limited }),
        // Its run waits for its turn to go on after a restart (`resume-gate.ts`).
        ...(resuming === true ? { resuming: true } : {}),
        ...(record.asked === undefined ? {} : { asked: record.asked }),
        ...(record.askedAt === undefined ? {} : { askedAt: record.askedAt }),
        ...(record.answeredAt === undefined ? {} : { answeredAt: record.answeredAt }),
        ...(record.failed === true ? { failed: true } : {}),
        ...(record.failed === true && record.error === STOPPED ? { stopped: true } : {}),
        ...(record.failed === true && record.error !== undefined && record.error !== STOPPED
            ? { error: record.error }
            : {}),
        ...(failureDealtWith(record) ? { dealt: true } : {}),
        ...(hidden(record) ? { hidden: true } : {}),
        ...(reporting ? { reporting: true } : {}),
    };
}

/**
 * A conversation's view as a room keeps it: Pi Durable's view, with the active transcript in place of the view's window
 * of the newest entries.
 */
export type ActiveView = Omit<ConversationView, "entries" | "before"> & {
    /** The active transcript, as `Conversation.context()` reads it: the head marker, then the entries from its head on. */
    readonly entries: readonly EntryRecord[];
};

/** Only non-blank reply text counts, not thinking or tool-call arguments. */
function hasReplyText(message: { content?: unknown } | undefined): boolean {
    const content = message?.content;

    return (
        Array.isArray(content) &&
        content.some(
            (part: { type?: unknown; text?: unknown } | null) =>
                part?.type === "text" && typeof part.text === "string" && /\S/.test(part.text),
        )
    );
}

type DeferredProjection = Required<ProjectOptions>;
type CachedProjection = ClientEntry | DeferredProjection | null;
type IndexedEntry = Pick<ClientEntry, "id" | "kind"> & { record: EntryRecord };
type TranscriptIndex = {
    source: readonly EntryRecord[];
    entries: IndexedEntry[];
    order: number[];
};

function deferred(entry: CachedProjection): entry is DeferredProjection {
    return entry !== null && !("kind" in entry);
}

/** Whether the ids the tab kept are still the start of this projection's order. */
function fitsOrder(have: NonNullable<Client["have"]>, order: readonly number[]): boolean {
    return (
        have.count > 0 &&
        have.count <= order.length &&
        have.from <= have.count &&
        fingerprint(order.slice(0, have.count).join(",")) === have.key
    );
}

/** The view of one conversation, shared by every client attached to it. */
export class Room {
    readonly id: ConversationId;
    readonly clients = new Set<Client>();
    /** Tabs that show this session as a peek tile. They are not here: they get only `peek` events, and no presence. */
    readonly peekers = new Set<Client>();
    /** The JSON of the peek each peeker last got, so an unchanged tile is not sent again. */
    readonly #peekSent = new WeakMap<Client, string>();
    #peekTimer: NodeJS.Timeout | undefined;
    readonly #app: PocketApp;
    #view: ActiveView | undefined;
    #watch: ConversationWatch | undefined;
    #timer: NodeJS.Timeout | undefined;
    #earlyTimer: NodeJS.Timeout | undefined;
    #closeTimer: NodeJS.Timeout | undefined;
    #headTimer: NodeJS.Timeout | undefined;
    readonly #projected = new Map<number, CachedProjection>();
    #index: TranscriptIndex | undefined;
    /** The live run as tabs get it, projected once for each state of it, not once for each tab. */
    #live:
        | { from: LiveState | undefined; limit: string; resuming: boolean; projected: ClientLive }
        | undefined;
    /** Each waiting message's text for the queue, and the subagents it reports from: what it says does not change. */
    readonly #queued = new Map<
        number,
        {
            text: string;
            /** Whether `text` is only the start of the message. */
            cut: boolean;
            reports: string[] | undefined;
            linked: { address: string; report: boolean } | undefined;
            draft?: ReturnType<PocketApp["commands"]["queuedDraft"]>;
        }
    >();
    /**
     * The submission each of the newest messages was placed from, by its entry (`LINKS` of them): from the commits
     * heard while this view is open, and, for the run under way as it opened, from Pi Durable's records.
     */
    readonly #submissions = new Map<number, number>();
    authors: Record<string, string> = {};
    artifacts: Record<string, ArtifactMeta> = {};
    /** The last version number of each deleted artifact: cards that name one say it was deleted. */
    artifactsEnded: Record<string, number> = {};
    subagents: Record<string, SubagentRecord> = {};
    /** The conversation's surfaces (`surfaces/`): each tab gets them projected for its person. */
    surfaces: Record<string, Surface> = {};
    /** The subagents whose reports are on their way to this conversation: waiting, or sent and still queued. */
    #reporting = new Set<string>();
    /** Why their reports wait, while a spend limit holds them back. */
    #held: string | undefined;
    chat: ChatMessage[] = [];
    reactions: Record<string, Record<string, string[]>> = {};
    pins: Pin[] = [];
    notes: Notes = { text: "", rev: 0 };
    turns: Turns = { on: false, asks: [] };
    decisions: Record<string, Decision> = {};
    plan: { on: boolean; by?: string; at?: number } = { on: false };
    #planRev = 0;
    schedules: Record<string, Schedule> = {};
    /** The messages a Stop held out of the queue, in their order. */
    held: HeldMessage[] = [];
    goal: Goal | undefined;
    watch: PrWatch | undefined;
    /** The sessions this one knows by an address (`linked-sessions.ts`): whom each linked session's message is from. */
    peers: Record<string, number> = {};
    /** Who is typing where, by user id. Memory only: it means nothing after a restart. */
    readonly #typing = new Map<string, { where: TypingPlace; timer: NodeJS.Timeout }>();
    parent: { id: ConversationId; title: string } | undefined;
    subagentName: string | undefined;

    constructor(app: PocketApp, id: ConversationId) {
        this.#app = app;
        this.id = id;
    }

    async open(conversation: Conversation): Promise<void> {
        try {
            await this.#open(conversation);
        } catch (error) {
            // A room that failed to open follows nothing: a retry opens its own watch.
            void this.#watch?.stop();
            this.#watch = undefined;

            throw error;
        }
    }

    async #open(conversation: Conversation): Promise<void> {
        const watch = await watchRoom(this.#app.harness, conversation, true, (error) => {
            this.#app.log(`The view of session ${this.id} did not update: ${describe(error)}`);
        });

        this.#watch = watch;

        // Register the watch before reading the transcript. The watch keeps later updates until start().
        await this.#load(conversation, watch.value, watch);
        // Every update reads the branch; this catches a switch made in a terminal while nothing else changes. Started
        // last, so a room that failed to open leaves no timer behind.
        // A folder that answers slowly does not hold the view: its branch comes with a later update.
        await Promise.race([
            this.#app.workspace.refreshHeadOf(this.id),
            new Promise((resolve) => setTimeout(resolve, HEAD_WAIT_MS).unref()),
        ]);
        this.#headTimer = setInterval(() => void this.#readHead(), HEAD_MS);
        this.#headTimer.unref();
    }

    /** Read a first view without starting a follower or any timers. This room is never registered with the app. */
    async read(conversation: Conversation): Promise<void> {
        const watch = await watchRoom(this.#app.harness, conversation, false, () => {});
        const first = watch.value;

        await watch.stop();
        await this.#load(conversation, first);
    }

    async #load(
        conversation: Conversation,
        initial: ConversationView,
        watch?: ConversationWatch,
    ): Promise<void> {
        const owner = initial.conversation.owner;
        // Take turns belongs to the session: a subagent's view shows (and follows) its session's.
        const root = owner === undefined ? this.id : this.#app.rootOf(owner.conversationId);
        const harness = this.#app.harness;
        const run = limitParallel(8);
        // The messages of the run under way were placed before this view opened (PiP's, asked as its panel opens): their
        // records say which entries they are, for the tab that sent one (`submissionPlaced`). Only the newest can be
        // kept (`LINKS`), and only a view that tabs follow has a tab waiting: a first read alone does without.
        const inputs =
            watch === undefined
                ? []
                : ((initial.docs["pi.live"] as LiveState | undefined)?.run?.inputs ?? []).slice(
                      -LINKS,
                  );
        const [
            transcript,
            authors,
            artifacts,
            surfaces,
            subagents,
            chat,
            reactions,
            pins,
            notes,
            turns,
            decisions,
            plan,
            planDraft,
            schedules,
            held,
            goal,
            prWatch,
            peers,
            siblings,
            parentTitle,
            links,
        ] = await Promise.all([
            run(() => roomTranscript(conversation)),
            run(() => harness.snapshot(AuthorsDoc, this.id, context)),
            run(() => harness.snapshot(ArtifactsDoc, this.id, context)),
            run(() => harness.snapshot(SurfacesDoc, this.id, context)),
            run(() => harness.snapshot(SubagentsDoc, this.id, context)),
            run(() => harness.snapshot(ChatDoc, this.id, context)),
            run(() => harness.snapshot(ReactionsDoc, this.id, context)),
            run(() => harness.snapshot(PinsDoc, this.id, context)),
            run(() => harness.snapshot(NotesDoc, this.id, context)),
            run(() => harness.snapshot(TurnsDoc, root, context)),
            run(() => harness.snapshot(DecisionsDoc, this.id, context)),
            run(() => harness.snapshot(PlanDoc, this.id, context)),
            run(() => harness.snapshot(PlanDraftDoc, this.id, context)),
            run(() => harness.snapshot(ScheduleDoc, this.id, context)),
            run(() => harness.snapshot(HeldDoc, this.id, context)),
            run(() => harness.snapshot(GoalDoc, this.id, context)),
            run(() => harness.snapshot(WatchDoc, this.id, context)),
            run(() => harness.snapshot(LinkedSessionPeersDoc, this.id, context)),
            owner === undefined
                ? undefined
                : run(() => harness.snapshot(SubagentsDoc, owner.conversationId, context)),
            owner === undefined
                ? undefined
                : run(() => this.#app.conversationTitle(owner.conversationId)),
            // Side by side with the rest, under the same limit: a long run's would hold the view back one by one.
            Promise.all(
                inputs.map((input) =>
                    run(async () => ({
                        input,
                        record: await (await harness.submission(input, context))?.status(context),
                    })),
                ),
            ),
        ]);

        this.#view = {
            conversation: initial.conversation,
            docs: initial.docs,
            entries: transcript,
        };
        this.authors = { ...(authors?.entries ?? {}) };
        this.artifacts = { ...(artifacts?.items ?? {}) } as Record<string, ArtifactMeta>;
        this.artifactsEnded = { ...(artifacts?.ended ?? {}) };
        this.surfaces = { ...(surfaces?.items ?? {}) };
        this.subagents = { ...(subagents?.agents ?? {}) } as Record<string, SubagentRecord>;
        this.#reporting = reportingOf(subagents);
        this.#held = subagents?.held;
        this.chat = [...(chat?.messages ?? [])] as ChatMessage[];
        this.reactions = { ...(reactions?.entries ?? {}) };
        this.pins = [...(pins?.items ?? [])] as Pin[];
        this.notes = { ...(notes ?? { text: "", rev: 0 }) };
        this.turns = { ...(turns ?? { on: false, asks: [] }) } as Turns;
        this.decisions = { ...(decisions?.calls ?? {}) };
        this.plan = { ...(plan ?? { on: false }) };
        this.#planRev = planDraft?.rev ?? 0;
        this.schedules = { ...(schedules?.items ?? {}) };
        this.held = [...(held?.items ?? [])];
        this.goal = goal?.goal;
        this.watch = prWatch?.watch;
        this.peers = { ...(peers?.peers ?? {}) };

        for (const { input, record } of links) {
            if (record?.entry !== undefined) {
                this.submissionPlaced(Number(record.entry), Number(input));
            }
        }

        if (owner !== undefined && parentTitle !== undefined) {
            this.subagentName = Object.entries(siblings?.agents ?? {}).find(
                ([, record]) => record.conversationId === this.id,
            )?.[0];
            this.parent = { id: owner.conversationId, title: parentTitle };
        }

        // Apply queued updates only after the initial view and its documents are ready.
        watch?.start(async (call) => {
            if (call.kind === "value") {
                await this.#follow(conversation, call.value);
            }
        });
    }

    setDoc(kind: string, value: Record<string, unknown> | null): void {
        if (kind === ChatDoc.definition.kind) {
            // Chat goes out on its own: new messages only, without resending the view. An activity line repeated soon
            // keeps its place and takes the new time (`addActivity`): it goes again, and tabs replace their copy.
            const messages = [...((value?.messages as ChatMessage[]) ?? [])];
            const known = new Map(this.chat.map((message) => [message.id, message.at]));
            const added = messages.filter((message) => known.get(message.id) !== message.at);

            this.chat = messages;

            if (added.length > 0) {
                for (const client of this.#allowed()) {
                    client.send("chat", { conversationId: this.id, messages: added }, this.id);
                }
            }

            return;
        }

        if (kind === NotesDoc.definition.kind) {
            this.notes = { ...((value as Notes | null) ?? { text: "", rev: 0 }) };

            for (const client of this.#allowed()) {
                client.send("notes", { conversationId: this.id, ...this.notes }, this.id);
            }

            return;
        }

        if (kind === ReactionsDoc.definition.kind) {
            this.reactions = { ...((value?.entries as Room["reactions"]) ?? {}) };
        } else if (kind === PinsDoc.definition.kind) {
            this.pins = [...((value?.items as Pin[]) ?? [])];
        } else if (kind === TurnsDoc.definition.kind) {
            this.turns = { on: false, asks: [], ...((value as Turns | null) ?? {}) };
        } else if (kind === DecisionsDoc.definition.kind) {
            this.decisions = { ...((value?.calls as Record<string, Decision>) ?? {}) };
        } else if (kind === PlanDoc.definition.kind) {
            this.plan = { on: false, ...((value as Room["plan"] | null) ?? {}) };
        } else if (kind === PlanDraftDoc.definition.kind) {
            this.#planRev = Number(value?.rev ?? 0);
        } else if (kind === ScheduleDoc.definition.kind) {
            this.schedules = { ...((value?.items as Record<string, Schedule>) ?? {}) };
        } else if (kind === HeldDoc.definition.kind) {
            this.held = [...((value?.items as HeldMessage[] | undefined) ?? [])];
        } else if (kind === GoalDoc.definition.kind) {
            this.goal = (value?.goal as Goal | undefined) ?? undefined;
        } else if (kind === WatchDoc.definition.kind) {
            this.watch = (value?.watch as PrWatch | undefined) ?? undefined;
        } else if (kind === LinkedSessionPeersDoc.definition.kind) {
            this.peers = { ...((value?.peers as Record<string, number>) ?? {}) };
        } else if (kind === SurfacesDoc.definition.kind) {
            this.surfaces = { ...((value?.items as Record<string, Surface>) ?? {}) };
        }

        if (kind === AuthorsDoc.definition.kind) {
            const before = this.authors;

            this.authors = { ...((value?.entries as Record<string, string>) ?? {}) };

            // Who wrote an entry decides only whether a `userPrefix` matches it: with none registered, nothing shows
            // differently. Otherwise only the entries whose author changed project again.
            if (this.#app.webs.presentations().prefixes.length > 0) {
                const changed = new Set<number>();

                for (const id of new Set([...Object.keys(before), ...Object.keys(this.authors)])) {
                    if (before[id] !== this.authors[id]) {
                        changed.add(Number(id));
                    }
                }

                if (changed.size > 0) {
                    this.#reprojectEntries(changed);
                }
            }
        } else if (kind === ArtifactsDoc.definition.kind) {
            this.artifacts = { ...((value?.items as Record<string, ArtifactMeta>) ?? {}) };
            this.artifactsEnded = { ...((value?.ended as Record<string, number>) ?? {}) };
        } else if (kind === SubagentsDoc.definition.kind) {
            this.subagents = { ...((value?.agents as Record<string, SubagentRecord>) ?? {}) };
            this.#reporting = reportingOf(value as Parameters<typeof reportingOf>[0]);
            this.#held = typeof value?.held === "string" ? value.held : undefined;
        }

        this.schedule();
    }

    /**
     * What the folder has checked out, null outside a repository, as last read; reads it again for the next update. A
     * folder on another computer says what it said last, and an update follows when it says something new.
     */
    #readHead(): Head | null {
        const { workspace } = this.#app;
        // A room closed meanwhile has no view to update.
        const changed = () => this.#view !== undefined && this.schedule();

        // The folder is read in the background: a change shows with the update after.
        void workspace.refreshHeadOf(this.id).then((found) => found && changed());

        return workspace.head(this.id, changed) ?? null;
    }

    get value(): ActiveView | undefined {
        return this.#view;
    }

    /**
     * The view's next value: its documents, and the active transcript with the entries the window added. A new head
     * marker (a compaction, a reset), or a window that starts after the newest entry this room has, reads the active
     * transcript again.
     */
    async #follow(conversation: Conversation, view: ConversationView): Promise<void> {
        try {
            const held = this.#view;

            if (held === undefined) {
                return;
            }

            // The head marker leads the transcript and is newer than the entries it keeps: the newest is first or last.
            const newest = Math.max(
                held.entries[0]?.id ?? Number.NEGATIVE_INFINITY,
                held.entries.at(-1)?.id ?? Number.NEGATIVE_INFINITY,
            );
            const added = view.entries.filter((entry) => entry.id > newest);
            let entries = held.entries;

            if (
                (view.before !== undefined && view.before > newest) ||
                added.some((entry) => entry.head !== undefined)
            ) {
                entries = await roomTranscript(conversation);
            } else if (added.length > 0) {
                entries = [...held.entries, ...added];
            }

            if (this.#view !== undefined) {
                const before = held.docs["pi.live"] as LiveState | undefined;
                const next = view.docs["pi.live"] as LiveState | undefined;
                // A short answer can go straight to an entry. A tool is finished here only once the watch has its result entry.
                const early =
                    added.some((entry) => entry.kind === "pi.tool-result") ||
                    (!hasReplyText(before?.generation?.message) &&
                        (hasReplyText(next?.generation?.message) ||
                            added.some(
                                (entry) =>
                                    entry.kind === "pi.assistant" && hasReplyText(entry.model?.[0]),
                            )));

                if (entries !== held.entries) {
                    this.#index = undefined;
                }

                this.#view = { conversation: view.conversation, docs: view.docs, entries };
                this.schedule(early);
            }
        } catch (error) {
            // A listener that throws would end the watch: the view keeps what it has, and the next value tries again.
            this.#app.log(`The view of session ${this.id} did not update: ${describe(error)}`);
        }
    }

    /** Coalesce ordinary commits. First text and stored results can bring the pending update forward. */
    schedule(early = false): void {
        this.schedulePeek();
        this.#timer ??= setTimeout(() => this.#flush(), VIEW_MS);

        // Keep the ordinary deadline too: it can already be less than EARLY_VIEW_MS away.
        if (early) {
            this.#earlyTimer ??= setTimeout(() => this.#flush(), EARLY_VIEW_MS);
        }
    }

    #clearViewTimers(): void {
        clearTimeout(this.#timer);
        clearTimeout(this.#earlyTimer);
        this.#timer = undefined;
        this.#earlyTimer = undefined;
    }

    #flush(): void {
        this.#clearViewTimers();

        for (const client of this.#allowed()) {
            this.push(client, false);
        }
    }

    /** Presentations changed: every entry projects again, and open tabs get the ones that now show differently. */
    reproject(): void {
        this.#reprojectEntries(undefined);
        // The queue is projected with each update (`#inbox`): a waiting input's label changes with the registry even
        // when no committed row does.
        this.schedule();
    }

    /**
     * Project these entries again (every one without `only`). A tab was sent each entry once (`sentEntries`), so one
     * that now shows differently is marked unsent in every tab, and the next update brings it: the browser replaces it
     * by id.
     */
    #reprojectEntries(only: ReadonlySet<number> | undefined): void {
        const view = this.#view;

        this.#index = undefined;

        if (view === undefined) {
            this.#projected.clear();

            return;
        }

        const changed: number[] = [];
        const presentations = this.#app.webs.presentations();

        for (const record of view.entries) {
            const id = record.id as unknown as number;

            if (only !== undefined && !only.has(id)) {
                continue;
            }

            let before = this.#projected.get(id);

            // Never indexed or projected, so never sent: its first projection is already the new one.
            if (before === undefined) {
                continue;
            }

            if (deferred(before)) {
                // A skipped entry can already be in the tab (from a scroll or `have`). Compare both versions just
                // as for a cached body, but only a registered kind or a prefix match could have changed it.
                const canChange =
                    record.kind === "pi.user" || record.kind === UPLOAD_INPUT
                        ? (!before.authored && before.presentations.prefixes.length > 0) ||
                          (this.authors[id] === undefined && presentations.prefixes.length > 0)
                        : before.presentations.byKind.has(record.kind) ||
                          presentations.byKind.has(record.kind);

                if (!canChange) {
                    continue;
                }

                before = projectEntry(record, false, before) ?? null;
            }

            this.#projected.delete(id);

            if (JSON.stringify(before) !== JSON.stringify(this.#entry(record))) {
                changed.push(id);
            }
        }

        if (changed.length === 0) {
            return;
        }

        for (const client of this.clients) {
            for (const id of changed) {
                client.sentEntries.delete(id);
            }
        }

        this.schedule();
    }

    #entry(entry: EntryRecord): ClientEntry | null {
        const id = entry.id as unknown as number;
        let projected = this.#projected.get(id);

        if (projected === undefined || deferred(projected)) {
            const options =
                projected ?? presentationOptions(this.#app.webs.presentations(), this.authors, id);

            projected = projectEntry(entry, false, options) ?? null;

            const submission = this.#submissions.get(id);

            if (projected?.kind === "user" && submission !== undefined) {
                projected = { ...projected, submission };
            }

            this.#projected.set(id, projected);
        }

        return projected;
    }

    /**
     * A message was placed as `entry` from `submission`: its row carries the submission's id, so the tab that sent it
     * knows the row is its message (`web/outbox.js`). The commit and the view's watch come in either order: a row sent
     * already goes again, with the id. Only that row is touched, and only the newest links are kept: a tab waits for a
     * message it just sent, and a compaction's old rows need none.
     */
    submissionPlaced(entry: number, submission: number): void {
        if (this.#submissions.get(entry) === submission) {
            return;
        }

        this.#submissions.set(entry, submission);

        for (const oldest of this.#submissions.keys()) {
            if (this.#submissions.size <= LINKS) {
                break;
            }

            this.#submissions.delete(oldest);
        }

        const shown = this.#projected.get(entry);

        // A row not projected yet (or only noted, `deferred`) gets the link as it is projected (`#entry`).
        if (shown === undefined || shown === null || deferred(shown) || shown.kind !== "user") {
            return;
        }

        this.#projected.set(entry, { ...shown, submission });

        for (const client of this.clients) {
            client.sentEntries.delete(entry);
        }

        this.schedule();
    }

    /**
     * Send this client what changed since its last update, or everything with `full`. A tab of protocol 4 gets the
     * whole order but, in full, only the entries of the newest rows (`firstEntries`): it asks for earlier ones
     * (`entriesBefore`) as it shows them. A long session's every entry, in one event, made opening it slow. A tab of
     * protocol 5 gets those entries light (`lightEntry`), so the rows show at once, and whole in an update right after:
     * what shows only when a step is opened was most of what it waited for.
     */
    push(client: Client, full: boolean, left?: () => void): void {
        const result = this.#viewFor(client, full, true);

        if (result === undefined) {
            return;
        }

        // Send whole entries after the rest of what a tab gets on opening. If it left in the meantime, the original
        // request can still finish off screen, without touching the new visit's per-client state.
        if (result.partial) {
            const visit = client.visit;

            setImmediate(() => {
                if (this.clients.has(client) && client.visit === visit) {
                    this.push(client, false);
                } else {
                    left?.();
                }
            });
        }

        client.send("view", result.data, this.id);
    }

    /** The same first view as a tab gets, with its entries whole: a single answer with no later update. */
    firstView(user: User, have: Client["have"]) {
        return this.#viewFor(
            { user, have, protocol: 7, sentEntries: new Set(), orderKey: "" },
            true,
            false,
        )?.data;
    }

    #viewFor(client: ViewReader, full: boolean, mayLighten: boolean) {
        const view = this.#view;

        if (view === undefined || !this.#may(client)) {
            return;
        }

        const sentFields = (client.sentFields ??= new Map());

        if (full) {
            client.sentEntries.clear();
            client.orderKey = "";
            sentFields.clear();
            client.liveBlocks = undefined;
        }

        const { entries: indexed, order } = this.#transcript(view.entries);
        const have = full ? client.have : undefined;
        const kept = full ? this.#kept(client, order) : 0;
        // Another build's copy is only a head start on screen. Send its range whole, never counting those entries
        // as sent. If the order shifted, send the whole context: a row the reader was on can now be anywhere in it.
        const refresh =
            have !== undefined && (client.protocol ?? 1) >= 7 && have.build !== this.#app.build;
        const first = full && (client.protocol ?? 1) >= 4 ? firstEntries(indexed) : 0;
        const from = refresh ? (fitsOrder(have, order) ? Math.min(first, have.from) : 0) : first;
        const light = mayLighten && !refresh && full && (client.protocol ?? 1) >= 5;
        const entries: ClientEntry[] = [];
        // Someone else's view leaves out what only the owner reads of some calls (`sharedEntry`).
        const owner = this.#app.policy.isOwner(client.user);
        let partial = false;

        for (let index = 0; index < indexed.length; index++) {
            const { id, record } = indexed[index]!;

            if (client.sentEntries.has(id)) {
                continue;
            }

            // One before the newest rows is the tab's to ask for: it is not sent with a later update either.
            if (index < from) {
                client.sentEntries.add(id);

                continue;
            }

            const entry = this.#entry(record)!;
            const lighter = light ? lightEntry(entry) : null;

            // A light one is not counted as sent: the next update brings it whole.
            if (lighter === null) {
                client.sentEntries.add(id);
            } else {
                partial = true;
            }

            entries.push(owner ? (lighter ?? entry) : sharedEntry(lighter ?? entry));
        }

        const orderKey = order.join(",");
        const orderChanged = orderKey !== client.orderKey;
        // A tab of protocol 6 that has the start of the order gets the rest of it, with `orderFrom` where it goes on:
        // what it kept (`have`), or, in an update, the order it had when entries were only added. A long session's order
        // has thousands of ids, and every entry added sent them all again.
        const goesOn =
            kept > 0
                ? kept
                : !full &&
                    (client.protocol ?? 1) >= 6 &&
                    client.orderKey !== "" &&
                    orderKey.startsWith(`${client.orderKey},`)
                  ? (client.orderCount ?? 0)
                  : 0;
        const orderPart =
            goesOn > 0 ? { order: order.slice(goesOn), orderFrom: goesOn } : { order };

        client.orderKey = orderKey;
        client.orderCount = order.length;
        const agentState = (view.docs["pi.agent"] ?? {}) as AgentState;
        const inbox = (view.docs["pi.inbox"] ?? { items: [] }) as unknown as InboxState;
        // These grow with the session (authors has one item per message) but rarely change. Do not repeat them on
        // each streaming update: send each only when it differs from what this client has.
        const queue = this.#inbox(
            inbox.items,
            (client.protocol ?? 1) >= 7 ? client.user : undefined,
        );
        const fields: Record<string, unknown> = {
            // A turn's updates would repeat it, and a waiting paste or batch of reports can be large.
            inbox: queue,
            // The keys of this person's newest messages that are no longer queued: a card on its way gives way to
            // the transcript (`web/composer.js` `pendingSends`).
            taken:
                (client.protocol ?? 1) >= 7
                    ? this.#app.attribution.takenBy(this.id, client.user.id)
                    : undefined,
            artifacts: Object.entries(this.artifacts).map(([id, meta]) => ({
                id,
                title: meta.title,
                type: meta.type,
                ...(meta.group === undefined ? {} : { group: meta.group }),
                ...(meta.kind === undefined ? {} : { kind: meta.kind }),
                versions: meta.versions.map((version) => {
                    const assetCount = Object.keys(version.assets ?? {}).length;

                    return {
                        version: version.version,
                        size: version.size,
                        createdAt: version.createdAt,
                        ...(assetCount > 0 ? { assets: assetCount } : {}),
                    };
                }),
            })),
            artifactsEnded: this.artifactsEnded,
            subagents: Object.entries(this.subagents).map(([name, record]) => {
                const ask = this.#app.approvals
                    .forConversation(record.conversationId)
                    .find((review) => !review.ownerOnly || this.#app.policy.isOwner(client.user));

                return {
                    ...subagentView(
                        name,
                        record,
                        this.#app.isBusy(record.conversationId),
                        this.#reporting.has(name),
                        this.#app.limits.waitFor(Number(record.conversationId))?.until,
                        this.#app.resumes.waits(record.conversationId),
                        this.#app.subagentModel(record.conversationId),
                        this.#app.subagentComputer(record.conversationId, client.user),
                    ),
                    ...(ask === undefined
                        ? {}
                        : {
                              waiting: true,
                              approval: { tool: ask.tool, subject: ask.subject.slice(0, 200) },
                          }),
                };
            }),
            // Reports on their way that a spend limit holds back, and why: the subagents bar says so.
            subagentsHeld: this.#reporting.size > 0 ? (this.#held ?? null) : null,
            linkedReportsHeld: this.#app.linkedSessions.heldFor(this.id) ?? null,
            authors: this.authors,
            // The session each linked session's message is from, by its address: only those this person may open.
            linkedPeers: Object.fromEntries(
                Object.entries(this.peers).filter(([, id]) =>
                    this.#app.canSee(client.user, id as unknown as ConversationId),
                ),
            ),
            reactions: this.reactions,
            pins: this.pins,
            turns: this.turns,
            decisions: this.#app.policy.isOwner(client.user)
                ? this.decisions
                : Object.fromEntries(
                      Object.entries(this.decisions).filter(([, decision]) => !decision.ownerOnly),
                  ),
            plan: this.#planRev ? { ...this.plan, draft: { rev: this.#planRev } } : this.plan,
            schedules: Object.values(this.schedules)
                .sort((a, b) => a.next - b.next)
                // `every` and `zone` as data too, for the Schedules sheet's editor, and `version`, which each edit
                // changes (a pause does not), so a save made from an older copy is refused instead of undoing that edit.
                .map((schedule) => {
                    const {
                        id,
                        text,
                        next,
                        every,
                        zone,
                        by,
                        runs,
                        createdAt,
                        revision,
                        paused,
                        skipped,
                        skippedAt,
                        compactBefore,
                        agentic,
                        lastNote,
                    } = schedule;
                    const held =
                        paused === undefined
                            ? this.#app.schedules.held(this.id, schedule)
                            : undefined;

                    return {
                        id,
                        version: String(revision ?? 0),
                        text,
                        next,
                        ...(every === undefined ? {} : { repeat: describeRepeat(every), every }),
                        zone,
                        ...(by === undefined ? {} : { by }),
                        runs,
                        ...(skipped === undefined ? {} : { skipped, skippedAt }),
                        createdAt,
                        ...(paused === undefined ? {} : { paused: paused.at, pausedBy: paused.by }),
                        ...(held === undefined ? {} : { held }),
                        ...(compactBefore === true ? { compactBefore } : {}),
                        ...(agentic === true ? { agentic: true } : {}),
                        ...(lastNote === undefined ? {} : { lastNote }),
                    };
                }),
            // What a Stop held: each message's start and who wrote it, as the queue shows them.
            held: this.held.map((item) => ({
                key: item.key,
                mode: item.mode,
                ...(item.by === undefined ? {} : { by: item.by }),
                text: cutQueued(queuedText(item.content)),
            })),
            // The branch is read again with each update, so one Pi or a person switched to shows soon.
            branch: this.#readHead(),
            workspaceUnavailable:
                this.#app.workspaceUnavailable(agentState.cwd ?? this.#app.cwdOf(this.id)) ?? null,
            folderWait: this.#app.folderWaits.of(this.id) ?? null,
            goal:
                this.goal === undefined
                    ? null
                    : {
                          command: this.goal.command,
                          by: this.goal.by,
                          status: this.goal.status,
                          tries: this.goal.tries,
                          max: this.goal.max,
                          ...(this.goal.last === undefined ? {} : { last: this.goal.last }),
                      },
            // The session's PR watch, as its bar shows it.
            watch:
                this.watch === undefined
                    ? null
                    : {
                          number: this.watch.number,
                          url: this.watch.url,
                          title: this.watch.title,
                          status: this.watch.status,
                          checks: this.watch.checks ?? null,
                          sent: this.watch.sent,
                          max: this.watch.max,
                          note: this.watch.note ?? null,
                          // A note with no failed looks says why it waits (someone else drives).
                          errors: this.watch.errors,
                          by: this.watch.by,
                          // Only the owner's comments count: gh cannot push to the repository.
                          ...(this.watch.unchecked === true ? { unchecked: true } : {}),
                      },
        };

        for (const [key, value] of Object.entries(fields)) {
            const json = JSON.stringify(value);

            if (sentFields.get(key) === json) {
                delete fields[key];
            } else {
                sentFields.set(key, json);
            }
        }

        // Surfaces go one by one, each when its revision is new to this tab (a person's typing changes one), and
        // `surfacesGone` names the ones that left: a full view clears what was sent, so it has them all.
        const surfaceChanges = this.#surfaceChanges(client, sentFields);

        if (surfaceChanges.changed !== undefined) {
            fields.surfaces = surfaceChanges.changed;
        }

        if (surfaceChanges.gone !== undefined) {
            fields.surfacesGone = surfaceChanges.gone;
        }

        // Older browser code drops a queue that an update leaves out: it gets the queue with each update, as before.
        if ((client.protocol ?? 1) < 2) {
            fields.inbox = queue;
        }

        return {
            partial,
            data: {
                full,
                conversation: this.#app.conversationInfo(this, client.user),
                entries,
                ...(orderChanged || full ? orderPart : {}),
                // Last, so that nothing that throws before the send leaves the server thinking the tab has these blocks.
                live: this.#liveFor(client, view.docs["pi.live"] as LiveState | undefined),
                agent: agentInfo(
                    this.#app.models,
                    agentState,
                    this.#app.defaultCwd,
                    this.#app.signInNeeded,
                ),
                stats: projectStats(view.docs["pi.usage"] as UsageState | undefined, view.entries),
                clients: [...new Set([...this.clients].map((each) => each.id))].length,
                viewers: [...new Set([...this.clients].map((each) => each.user.name))],
                approvals: this.#app.approvals
                    .forConversation(this.id)
                    .filter((review) => !review.ownerOnly || this.#app.policy.isOwner(client.user)),
                ...fields,
            },
        };
    }

    /** The surfaces this tab has not got at their revision, as its person sees them, and the ones that went since. */
    #surfaceChanges(
        client: ViewReader,
        sent: Map<string, string>,
    ): { changed?: Record<string, ReturnType<typeof viewOf>>; gone?: string[] } {
        const nameOf = (id: string) => this.#app.config.userById(id)?.name ?? "";
        let changed: Record<string, ReturnType<typeof viewOf>> | undefined;
        let gone: string[] | undefined;

        for (const surface of Object.values(this.surfaces)) {
            const shown = viewOf(surface, client.user, nameOf);
            const mark = `${shown.rev}:${JSON.stringify(shown.can)}:${shown.by}`;

            if (sent.get(`surface/${surface.id}`) !== mark) {
                sent.set(`surface/${surface.id}`, mark);
                (changed ??= {})[surface.id] = shown;
            }
        }

        for (const key of sent.keys()) {
            if (key.startsWith("surface/") && !Object.hasOwn(this.surfaces, key.slice(8))) {
                sent.delete(key);
                (gone ??= []).push(key.slice(8));
            }
        }

        return {
            ...(changed === undefined ? {} : { changed }),
            ...(gone === undefined ? {} : { gone }),
        };
    }

    /**
     * How much of the order's start a tab kept (`Client.have`), with its entries from `have.from` on, which then count as
     * sent: 0 when it kept nothing this server would send it now. Only entries a server of this build sent (an entry's
     * projection is this code's: a restart with the same code sends them the same) and an order that still starts with
     * them (no compaction since) count. The rest goes as for any first view: the newest rows' entries the tab lacks, and what is new.
     */
    #kept(client: ViewReader, order: readonly number[]): number {
        const have = client.have;

        client.have = undefined;

        if (
            have === undefined ||
            (client.protocol ?? 1) < 6 ||
            have.build !== this.#app.build ||
            !fitsOrder(have, order)
        ) {
            return 0;
        }

        for (const id of order.slice(have.from, have.count)) {
            client.sentEntries.add(id);
        }

        return have.count;
    }

    /** The active context's visible order and row kinds, without projecting bodies. */
    #transcript(records: readonly EntryRecord[]): TranscriptIndex {
        if (this.#index?.source === records) {
            return this.#index;
        }

        const presentations = this.#app.webs.presentations();
        const authored = { presentations, authored: true };
        const unauthored = { presentations, authored: false };
        const entries: IndexedEntry[] = [];
        const order: number[] = [];

        for (const record of records) {
            const rawId = record.id as unknown as number;
            let cached = this.#projected.get(rawId);

            if (cached === undefined) {
                // Remember what the old eager projection would have used, without keeping a copy of the authors doc.
                cached = this.authors[rawId] === undefined ? unauthored : authored;
                this.#projected.set(rawId, cached);
            }

            // Preserve any stored overrides: these two projections spread the data over their id and kind.
            if (
                deferred(cached) &&
                (record.kind === COMMAND_ENTRY || record.kind === SHELL_ENTRY) &&
                typeof record.data === "object" &&
                record.data !== null &&
                (Object.hasOwn(record.data, "id") || Object.hasOwn(record.data, "kind"))
            ) {
                cached = this.#entry(record);
            }

            if (cached === null) {
                continue;
            }

            if (deferred(cached)) {
                const kind = projectedKind(record, cached.presentations);

                if (kind !== undefined) {
                    entries.push({ id: rawId, kind, record });
                    order.push(rawId);
                }
            } else {
                entries.push({ id: cached.id, kind: cached.kind, record });
                order.push(cached.id);
            }
        }

        return (this.#index = { source: records, entries, order });
    }

    /**
     * The active context's entries before `before` (an entry id in it), oldest first: from entry `from`, or those of
     * `rows` rows, with the turn the first is in (`turnStart`); all of them with neither. None when `before` (or `from`)
     * is not in it, as after a compaction: the tab's next update has the new order.
     */
    entriesBefore(
        before: number,
        { rows, from }: { rows?: number; from?: number } = {},
    ): ClientEntry[] {
        const view = this.#view;

        if (view === undefined) {
            return [];
        }

        const { order, entries } = this.#transcript(view.entries);
        const end = order.indexOf(before);

        if (end === -1) {
            return [];
        }

        const earlier = entries.slice(0, end);
        let start = 0;

        if (from !== undefined) {
            const at = order.indexOf(from);

            if (at === -1 || at >= end) {
                return [];
            }

            start = turnStart(earlier, at);
        } else if (rows !== undefined) {
            start = firstEntries(earlier, rows);
        }

        return earlier.slice(start).map(({ record }) => this.#entry(record)!);
    }

    /**
     * The people's messages in the active context, for extensions (`pocket.messages`): a page of up to `limit`, oldest
     * first, from before the message `before` (or the newest), with the cursor of the page before it, or null at the
     * start. Each text is cut at `USER_MESSAGE_TEXT` characters. Null when `before` is not a message in the context
     * now, as after a compaction, so a stale cursor is not taken for the start.
     */
    userMessages(
        before: number | undefined,
        limit: number,
    ): { messages: ClientEntry[]; before: number | null } | null {
        const view = this.#view;
        // An input stored as a module's own kind is not a person's message: it stays out, as it did before modules
        // could present one. A `pi.user` message a module's prefix matched stays in, and says so (`presentation`).
        const all = (view === undefined ? [] : this.#transcript(view.entries).entries).filter(
            ({ kind, record }) => {
                if (kind !== "user") {
                    return false;
                }

                if (record.kind === "pi.user") {
                    return true;
                }

                const projected = this.#entry(record);

                return (
                    projected?.kind === "user" &&
                    (projected.presentation === undefined ||
                        projected.presentation.prefixed === true)
                );
            },
        );
        const end =
            before === undefined ? all.length : all.findIndex((entry) => entry.id === before);

        if (end === -1) {
            return null;
        }

        const start = Math.max(0, end - limit);

        return {
            messages: all.slice(start, end).map(({ record }) => {
                const entry = this.#entry(record)!;

                return entry.kind === "user" && entry.text.length > USER_MESSAGE_TEXT
                    ? { ...entry, text: entry.text.slice(0, USER_MESSAGE_TEXT) }
                    : entry;
            }),
            before: start === 0 ? null : all[start]!.id,
        };
    }

    /** The live run as tabs get it, projected once for each state of it. */
    #projectLive(live: LiveState | undefined): ClientLive {
        // What the run waits for is not in its documents: it comes from the app's limit gate and its resume gate.
        const wait = this.#app.limits.waitFor(Number(this.id));
        const limit = wait === undefined ? "" : JSON.stringify(wait);
        const resuming = this.#app.resumes.waits(this.id);

        if (
            this.#live === undefined ||
            this.#live.from !== live ||
            this.#live.limit !== limit ||
            this.#live.resuming !== resuming
        ) {
            this.#live = {
                from: live,
                limit,
                resuming,
                projected: {
                    ...projectLive(live),
                    ...(wait === undefined ? {} : { limit: projectLimit(wait) }),
                    ...(resuming ? { resuming } : {}),
                },
            };
        }

        return this.#live.projected;
    }

    /**
     * The live run for this client. One whose code takes protocol 3 gets the message as what changed since its last
     * update; older code, the whole message each time.
     */
    #liveFor(client: ViewReader, state: LiveState | undefined): ClientLiveUpdate {
        const original = this.#projectLive(state);
        const live = this.#app.policy.isOwner(client.user) ? original : sharedLive(original);
        const generation = live.generation;
        const sent = client.liveBlocks;

        client.liveBlocks = generation?.message?.blocks;

        if (generation?.message === undefined || sent === undefined || (client.protocol ?? 1) < 3) {
            return live;
        }

        return {
            ...live,
            generation: {
                ...generation,
                message: liveMessageDelta(sent, generation.message.blocks),
            },
        };
    }

    /** What one waiting message says, for its row's Show more (`queuedFullText`). Undefined once it waits no more. */
    queuedFull(submissionId: number): string | undefined {
        const inbox = this.#view?.docs["pi.inbox"] as unknown as InboxState | undefined;
        const item = inbox?.items.find((each) => Number(each.id) === submissionId);

        return item === undefined
            ? undefined
            : queuedFullText(
                  item,
                  this.#app.webs.presentations(),
                  this.#app.attribution.submitterOf(submissionId, this).by !== undefined,
              );
    }

    /** The queue as its rows show it: preview, sender, reports, and the draft for a sender's Edit. */
    #inbox(items: InboxItem[], draftsFor: User | undefined) {
        const waiting = new Set<number>();
        const rows = items.map((item) => {
            const id = item.id as unknown as number;

            waiting.add(id);

            if (item.mode === "write") {
                const written = writtenText(item);

                // A `!` command, or an extension command's card written while Pi works.
                return {
                    id,
                    mode: item.mode,
                    ...(written === undefined
                        ? {}
                        : {
                              text: cutQueued(written),
                              ...(written.length > QUEUED_TEXT ? { cut: true } : {}),
                          }),
                };
            }

            let queued = this.#queued.get(id);

            if (queued === undefined) {
                const text = queuedText(item.content);

                queued = {
                    text: cutQueued(text),
                    cut: text.length > QUEUED_TEXT,
                    reports: reportNames(text),
                    linked: linkedSender(text),
                };
                this.#queued.set(id, queued);
            }

            const submitter = this.#app.attribution.submitterOf(id, this);
            // The public row holds only a preview. Only its sender can Edit and needs the full draft and files.
            const draft =
                draftsFor !== undefined &&
                submitter.by === draftsFor.id &&
                this.#app.policy.prompts(draftsFor)
                    ? (queued.draft ??= this.#app.commands.queuedDraft(item.content, item.entry))
                    : undefined;
            // Its sender's tab hands its own card for the message over to this row by the key it gave it.
            const request =
                draftsFor !== undefined && submitter.by === draftsFor.id
                    ? this.#app.attribution.keyOf(id)
                    : undefined;
            const presented = queuePresentation(
                item.entry?.kind,
                queuedText(item.content),
                item.entry?.data,
                this.#app.webs.presentations(),
                submitter.by !== undefined,
            );

            return {
                id,
                mode: item.mode,
                ...submitter,
                ...(request === undefined ? {} : { request }),
                ...(draft === undefined ? {} : { draft }),
                ...(presented === undefined
                    ? {
                          text: queued.text,
                          // Only its start: Show more asks for the rest (`queuedFull`).
                          ...(queued.cut ? { cut: true } : {}),
                          // A person's message is not one of reports, whatever it starts with.
                          ...(submitter.by === undefined && queued.reports !== undefined
                              ? { reports: queued.reports }
                              : {}),
                          // Nor one from a linked session: the queue names that session by its title.
                          ...(submitter.by === undefined && queued.linked !== undefined
                              ? { linked: queued.linked }
                              : {}),
                      }
                    : {
                          label: presented.label,
                          ...(presented.summary === undefined
                              ? {}
                              : { summary: presented.summary }),
                      }),
            };
        });

        for (const id of this.#queued.keys()) {
            if (!waiting.has(id)) {
                this.#queued.delete(id);
            }
        }

        return rows;
    }

    /** Update the peek tiles soon: at most once every `PEEK_MS`, and only for tabs whose tile changed. */
    schedulePeek(): void {
        if (this.#peekTimer !== undefined || this.peekers.size === 0) {
            return;
        }

        this.#peekTimer = setTimeout(() => {
            this.#peekTimer = undefined;
            const summaries = new Map<boolean, { summary: PeekSummary; json: string }>();

            for (const client of this.#allowed(this.peekers)) {
                const owner = this.#app.policy.isOwner(client.user);
                let tile = summaries.get(owner);

                if (!tile) {
                    const summary = this.peek(owner);

                    if (!summary) {
                        return;
                    }

                    tile = { summary, json: JSON.stringify(summary) };
                    summaries.set(owner, tile);
                }

                this.#sendPeek(client, tile.summary, tile.json);
            }
        }, PEEK_MS);
        this.#peekTimer.unref();
    }

    /**
     * May this tab's person still see this session (`access.ts` `maySee`). Their access can end between two events,
     * before `accessChanged` takes the tab out: nothing of the session goes to them meanwhile.
     */
    #may(client: Pick<Client, "user">): boolean {
        return this.#app.canSee(client.user, this.id);
    }

    /** The tabs of `clients` (the room's own, by default) whose person may still see this session. */
    #allowed(clients: ReadonlySet<Client> = this.clients): Client[] {
        return [...clients].filter((client) => this.#may(client));
    }

    /** Send one peeker the tile now, as it starts showing it. */
    pushPeek(client: Client): void {
        const summary = this.peek(this.#app.policy.isOwner(client.user));

        if (summary !== undefined) {
            this.#peekSent.delete(client);
            this.#sendPeek(client, summary, JSON.stringify(summary));
        }
    }

    #sendPeek(client: Client, summary: PeekSummary, json: string): void {
        if (this.#peekSent.get(client) === json || !this.#may(client)) {
            return;
        }

        this.#peekSent.set(client, json);
        client.send("peek", summary, this.id);
    }

    /** This session as a peek tile shows it, from the newest few entries: cheap however long the session is. */
    peek(owner = false): PeekSummary | undefined {
        const view = this.#view;

        if (view === undefined) {
            return undefined;
        }

        const recent: ClientEntry[] = [];

        for (let index = view.entries.length - 1; index >= 0; index--) {
            const projected = this.#entry(view.entries[index]!);

            if (projected !== null) {
                recent.push(owner ? projected : sharedEntry(projected));

                if (recent.length === PEEK_ENTRIES) {
                    break;
                }
            }
        }

        const live = this.#projectLive(view.docs["pi.live"] as LiveState | undefined);
        const approvals = this.#app.approvals.all().filter((review) => !review.ownerOnly || owner);
        const waiting = new Set(
            approvals
                .filter((request) => request.conversationId !== this.id)
                .map((request) => request.conversationId),
        );

        return {
            conversationId: this.id,
            lines: peekLines(recent.reverse(), owner ? live : sharedLive(live)),
            // The subagents at work here, as the subagents bar lists them: the tile rows get what each does from
            // their own peeks, which the tab asks for while the rows are on its screen.
            agents: Object.entries(this.subagents)
                .filter(
                    ([, record]) =>
                        this.#app.isBusy(record.conversationId) ||
                        waiting.has(record.conversationId),
                )
                .sort(([, a], [, b]) => (b.askedAt ?? 0) - (a.askedAt ?? 0))
                .map(([name, record]) => ({
                    name,
                    conversationId: record.conversationId,
                    ...(record.asked === undefined ? {} : { asked: record.asked }),
                    ...(record.askedAt === undefined ? {} : { askedAt: record.askedAt }),
                })),
            // Its own calls waiting for someone; for a session, its subagents' too, as they make the session wait.
            approvals: approvals
                .filter(
                    (request) =>
                        request.conversationId === this.id ||
                        this.#app.rootOf(request.conversationId) === this.id,
                )
                .map((request) => ({
                    id: request.id,
                    conversationId: request.conversationId,
                    tool: request.tool,
                    subject: request.subject.slice(0, PEEK_SUBJECT),
                    reason: request.reason.slice(0, PEEK_REASON),
                    ...(request.requestedBy === undefined
                        ? {}
                        : { requestedBy: request.requestedBy }),
                    ...(request.typedBy === undefined ? {} : { typedBy: request.typedBy }),
                    ...(request.form === undefined ? {} : { form: true as const }),
                })),
        };
    }

    /** Is this person here, in any tab? */
    has(userId: string): boolean {
        for (const client of this.clients) {
            if (client.user.id === userId) {
                return true;
            }
        }

        return false;
    }

    /** The people here, one row per person however many tabs they have open, and where each is typing. */
    presence(): { conversationId: ConversationId; people: Person[] } {
        const people = new Map<string, Person>();
        const visible = new Set<string>();

        for (const client of this.clients) {
            if (client.visible !== false) {
                visible.add(client.user.id);
            }

            const person = people.get(client.user.id);

            if (person !== undefined) {
                person.tabs++;
            } else {
                people.set(client.user.id, {
                    id: client.user.id,
                    name: client.user.name,
                    ...this.#app.policy.said(client.user),
                    tabs: 1,
                });
            }
        }

        for (const person of people.values()) {
            if (!visible.has(person.id)) {
                person.away = true;
            }
        }

        for (const [userId, state] of this.#typing) {
            const person = people.get(userId);

            if (person !== undefined) {
                person.typing = state.where;
            }
        }

        return { conversationId: this.id, people: [...people.values()] };
    }

    pushPresence(): void {
        const presence = this.presence();

        for (const client of this.#allowed()) {
            client.send("presence", presence, this.id);
        }
    }

    /** Someone started, kept, or stopped typing. Only changes are sent; a renewal just extends the timer. */
    setTyping(userId: string, where: TypingPlace | null): void {
        const current = this.#typing.get(userId);

        clearTimeout(current?.timer);

        if (where === null) {
            if (current === undefined) {
                return;
            }

            this.#typing.delete(userId);
        } else {
            const timer = setTimeout(() => {
                this.#typing.delete(userId);
                this.pushPresence();
            }, TYPING_MS);

            timer.unref();
            this.#typing.set(userId, { where, timer });

            if (current?.where === where) {
                return;
            }
        }

        this.pushPresence();
    }

    keepOpen(): void {
        clearTimeout(this.#closeTimer);
        this.#closeTimer = undefined;
    }

    /** Close shortly after the last client (and peeker) leaves, so a reload does not rebuild the view. */
    closeLater(onClose: () => void): void {
        clearTimeout(this.#closeTimer);
        this.#closeTimer = setTimeout(() => {
            if (this.clients.size === 0 && this.peekers.size === 0) {
                this.close();
                onClose();
            }
        }, 30_000);
        // Waiting to close keeps nothing running: a server that stops (its tabs leaving as it goes) exits at once.
        this.#closeTimer.unref();
    }

    close(): void {
        this.#clearViewTimers();
        clearTimeout(this.#closeTimer);
        clearInterval(this.#headTimer);
        clearTimeout(this.#peekTimer);
        this.#peekTimer = undefined;

        for (const state of this.#typing.values()) {
            clearTimeout(state.timer);
        }

        this.#typing.clear();
        void this.#watch?.stop();
        this.#watch = undefined;
        this.#view = undefined;
        this.#index = undefined;
        this.#projected.clear();
        this.#queued.clear();
        this.#submissions.clear();
    }
}
