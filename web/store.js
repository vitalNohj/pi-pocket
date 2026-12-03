// App state, the server connection, and API calls. Components read `store.state` and re-render on `store.subscribe`.
import { onRoute, popRoute, pushRoute, routeState, routeUnder } from "./back.js";
import { hostCan, onPageVisibility, pageVisible } from "./host.js";
import { familyIndex, recentRows } from "./session-tree.js";
import { familyPath, newFamilyVisit, restoreFamilyOpener, routeFamily } from "./family-route.js";
import { liveMessage } from "./live.js";
import { fitClock, moment } from "./clock.js";
import { fingerprint } from "./text-hash.js";
import * as disk from "./session-cache.js";
import { personStorage } from "./person-storage.js";
import { notesDrafts } from "./notes-drafts.js";
import {
    keptLayout,
    layoutOf,
    layoutPairs,
    layoutPatch,
    legacyLayout,
    LEGACY_KEYS,
    NO_LAYOUT,
    remember,
    sameLayout,
} from "./panel-layout.js";
import { isOwner, isViewer } from "./roles.js";

/** A random id. crypto.randomUUID only exists on https and localhost pages; plain-http network addresses lack it. */
export function uid() {
    if (typeof crypto.randomUUID === "function") {
        return crypto.randomUUID();
    }

    const bytes = crypto.getRandomValues(new Uint8Array(16));

    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");

    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** How many transcript rows a session shows when opened; "Show earlier messages" adds this many more. */
export const TRANSCRIPT_ROWS = 60;

const TAB_KEY = "pocket.tab";
const UNREAD_KEY = "pocket.unread";

/** Sessions this browser has marked unread, like the pinned list beside it (`pocket.unread`). */
function unreadOf() {
    try {
        const ids = JSON.parse(localStorage.getItem(UNREAD_KEY) ?? "[]");

        return Array.isArray(ids) ? ids : [];
    } catch {
        return [];
    }
}

/** How far this browser has read a session's chat: the time of the newest message seen, in `pocket.chatRead.<id>`. */
const CHAT_READ_PREFIX = "pocket.chatRead.";
const PROJECT_CHAT_READ_PREFIX = "pocket.projectChatRead.";

/**
 * Every session's read time, by id, from local storage. Read once at load and kept in the store (`chatReads`): the list
 * asks for each row as it draws, and storage is slow to ask.
 */
function readChatReads() {
    const reads = {};

    for (let index = 0; index < localStorage.length; index++) {
        const key = localStorage.key(index);
        const at = key?.startsWith(CHAT_READ_PREFIX) ? Number(localStorage.getItem(key)) : 0;

        if (at > 0) {
            reads[key.slice(CHAT_READ_PREFIX.length)] = at;
        }
    }

    return reads;
}

const firstReads = readChatReads();

const TAB = sessionStorage.getItem(TAB_KEY) ?? uid();

sessionStorage.setItem(TAB_KEY, TAB);

const emptyView = () => ({
    conversation: null,
    entries: new Map(),
    order: [],
    live: { busy: false },
    inbox: [],
    /** The keys of this person's newest messages that left the queue (`web/composer.js` `handedOver`). */
    taken: [],
    agent: null,
    stats: { cost: 0 },
    clients: 0,
    viewers: [],
    approvals: [],
    artifacts: [],
    artifactsEnded: {},
    /** Pocket Surfaces by id (`surfaces.js`): the server sends a surface again only when its revision is new. */
    surfaces: {},
    subagents: [],
    authors: {},
    linkedPeers: {},
    reactions: {},
    pins: [],
    turns: { on: false, asks: [] },
    decisions: {},
    plan: { on: false },
    schedules: [],
    goal: null,
    watch: null,
    branch: null,
    subagentsHeld: null,
    held: [],
});

// ─── Each session's panel ──────────────────────────────────────────────────────────

/**
 * Where the panel each session shows is kept (`panel-layout.js`), as `[id, layout]` pairs, the one shown longest ago
 * first: the tab's in `sessionStorage`, with whose they are, and the device's in `personStorage`, for a tab that never
 * showed the session. Another account in this browser sees neither. They are small: ids and panel names.
 */
const TAB_LAYOUTS = "pocket.layouts";
const DEVICE_LAYOUTS = "layouts";

const layoutPerson = () => store.state.me?.id ?? null;

function tabLayouts() {
    try {
        const kept = JSON.parse(sessionStorage.getItem(TAB_LAYOUTS));

        return kept?.person === layoutPerson() ? layoutPairs(kept.pairs) : [];
    } catch {
        return [];
    }
}

function deviceLayouts() {
    try {
        return layoutPairs(JSON.parse(personStorage.get(DEVICE_LAYOUTS)));
    } catch {
        return [];
    }
}

/** Set at sign-out, in this tab or another: the device keeps no more layouts (`pocket:signedOut`). */
let layoutsStopped = false;

/** Whether `id` keeps a layout: a session does; home and PiP's conversation, open as a board, do not. */
const keepsLayout = (id, state = store.state) => id !== null && id !== state.pip?.id;

/**
 * The panel `id` showed when it was left: in this tab, else on this device, else none. An extension's panel shows only
 * while the server lists its module: one turned off since is kept for when it comes back.
 */
function layoutFor(id) {
    if (!keepsLayout(id) || layoutPerson() === null) {
        return NO_LAYOUT;
    }

    const kept =
        keptLayout(tabLayouts(), id) ?? (layoutsStopped ? null : keptLayout(deviceLayouts(), id));
    const listed = store.state.server?.ui;

    if (
        kept === null ||
        (kept.panel === "ext" &&
            Array.isArray(listed) &&
            !listed.some((each) => each.module === kept.ext.module))
    ) {
        return NO_LAYOUT;
    }

    return kept;
}

/** Keep the panel `id` shows now, for this tab and the device: the device keeps only a panel, not "none". */
function keepLayout(id, layout) {
    const person = layoutPerson();

    if (person === null) {
        return;
    }

    const pairs = remember(tabLayouts(), id, layout);

    try {
        sessionStorage.setItem(TAB_LAYOUTS, JSON.stringify({ person, pairs }));
    } catch {
        // Storage full or refused: the session shows no panel next time.
    }

    if (!layoutsStopped) {
        const device = remember(deviceLayouts(), id, layout, { keepNone: false });

        personStorage.set(DEVICE_LAYOUTS, device.length === 0 ? null : JSON.stringify(device));
    }
}

/**
 * The panel the page shows once it knows who is signed in. A tab that kept one panel for every session (before layouts
 * were a session's) gives it to the session it shows, once.
 */
function firstLayout() {
    const id = store.state.conversationId;
    const legacy = legacyLayout((key) => sessionStorage.getItem(key));

    for (const key of LEGACY_KEYS) {
        sessionStorage.removeItem(key);
    }

    if (legacy !== null && id !== null && keptLayout(tabLayouts(), id) === null) {
        keepLayout(id, legacy);
    }

    return layoutFor(id);
}

/**
 * PiP's id comes with the connection, after the first layout: a panel kept for its conversation before then (the old
 * global panel handed over on a PiP board) is dropped, and does not show on it.
 */
function pipLayout(pip) {
    const id = pip?.id;

    if (id === undefined || id === store.state.pip?.id || layoutPerson() === null) {
        return {};
    }

    keepLayout(id, NO_LAYOUT);

    return id === store.state.conversationId ? layoutPatch(NO_LAYOUT) : {};
}

/** The session and layout last kept: a change to either keeps the layout again. */
let layoutShown = { id: null, layout: NO_LAYOUT };

// A panel opened or closed is kept for the session at once, so a reload or a visit later shows it again. Going to another
// session shows the layout kept for it; one opened on the way there (a chat docked as People) is kept too. PiP's
// conversation keeps none: opened again (as a board), it shows PiP, not a panel left over it.
function followLayout(state) {
    const id = state.conversationId;
    const layout = layoutOf(state);

    if (id === layoutShown.id && sameLayout(layout, layoutShown.layout)) {
        return;
    }

    const moved = id !== layoutShown.id;

    layoutShown = { id, layout };

    if (keepsLayout(id, state) && !state.missing && !(moved && sameLayout(layout, layoutFor(id)))) {
        keepLayout(id, layout);
    }
}

addEventListener("pocket:signedOut", () => {
    layoutsStopped = true;

    personStorage.set(DEVICE_LAYOUTS, null);

    try {
        sessionStorage.removeItem(TAB_LAYOUTS);
    } catch {
        // Refused: it is another person's to read no more.
    }
});

export const store = {
    state: {
        me: undefined, // undefined: unknown, null: signed out
        users: [],
        /** Other computers that run sessions' tools: the owner's, from `GET /api/runners` and `runners` events. */
        runners: [],
        /**
         * This server's own record in the Runners sheet, for who is in charge of it (the owner, and who manages
         * runners; `this-server` events); else null.
         */
        thisServer: null,
        /**
         * The projects on each computer I am in charge of, by its id, as `GET /api/runners/:id/projects` last said
         * (`sheets/access.js` `projectsOf`): kept, so the Access sheet shows them at once when it opens again.
         */
        accessProjects: {},
        /** New folders waiting for an approval (`folder-requests.js`): mine, and for the owner every one. */
        folderRequests: [],
        /** Projects that wait for me to trust them, on a computer I am in charge of (`trust-requests.ts`). */
        trustRequests: [],
        /** Approvals kept on the server (`folder-approvals.ts`): mine, and for the owner every one. */
        folderApprovals: [],
        models: [],
        /** This tab's shared model refresh state and last result (`model-refresh.js`). */
        modelRefresh: { loading: false, result: null, error: null },
        guard: null,
        server: null,
        sessions: [],
        /** This person's favorite folders, in shortcut order, sent by the server to every signed-in device. */
        folderFavorites: [],
        /** Their favorite folders on each computer they linked, by the computer's id (`folder-favorites.ts`). */
        runnerFavorites: {},
        /**
         * This person's synced pinned sessions, as the server last said (`pinned-sessions.ts`): null while they have
         * none, undefined before the first `hello`. Only browsers with syncing on show them (`theme.js`).
         */
        pinnedSynced: undefined,
        /** False until the server's first session list arrives: an empty list until then means "not here yet". */
        sessionsLoaded: false,
        /** Sessions on their way into the archive (true) or out of it (false), by id, until the list catches up (`sessions.js`). */
        moving: {},
        /** Sessions marked unread in this browser: an id each, until opened again. */
        unread: unreadOf(),
        conversationId: routeConversation(),
        /** The route this one was opened over, as a board is (`navigate`'s `over`): `{ id }`, null for home; else null. */
        over: routeOver(),
        family: routeFamily(),
        fromIndex: routeState("fromIndex") === true,
        view: emptyView(),
        /** How far this browser has read each session's chat, by id: what `pocket.chatRead.<id>` keeps. */
        chatReads: firstReads,
        /** The chats with one person loaded in this tab (`sheets/direct.js`): the other person's id → messages. */
        directs: {},
        /** What this person has not read of each chat with one person, by the other's id: the server keeps it. */
        directUnread: {},
        ...peopleFor(routeConversation(), firstReads),
        history: null,
        /** The id of the oldest transcript entry shown, or null for the newest `TRANSCRIPT_ROWS` rows. */
        transcriptFrom: null,
        /**
         * Where the reader of the transcript is, when not at the bottom: `{ keep }`, its distance from the bottom (scroll
         * height less scroll top). Kept with a session's view as the tab leaves it (`keepView`), to open there again.
         */
        transcriptPlace: null,
        /**
         * A kept session this tab goes back to, which changed while it was away, held behind the loading screen until the
         * server's view of it comes (Appearance's Wait for updates, `holdsFor`): its id, or null.
         */
        holding: null,
        missing: null,
        connection: "connecting",
        notices: [],
        sheet: null,
        drawer: false,
        auth: null,
        /** A transcript message the next chat message discusses: `{ entryId, text }`. */
        chatQuote: null,
        /**
         * The passages Reply quoted that wait for the session's message box, in order: `[{ text }]`. The box takes each
         * as it can (not while a send is on its way). Leaving the session drops them.
         */
        replyQuotes: [],
        /**
         * A passage PiP's next message quotes (Ask PiP, or Reply on PiP's own board): `{ text, session? }`, with the
         * session it came from. One for PiP wherever it shows, so moving PiP between its places keeps it as it is.
         */
        pipQuote: null,
        /** Text to put into the message box to Pi: `{ text, n }`, picked up by the composer. */
        composerInsert: null,
        /** Pi's prompt templates for a conversation's folder: `{ conversationId, at, list }`. */
        templates: null,
        /** Whether Pi trusts a conversation's project, for its own skills (`trust.js`): `{ conversationId, cwd, info }`. */
        trust: null,
        /** The conversation whose subagents bar shows a row for each subagent (`subagents.js`); null for none. */
        subagentsOpen: null,
        /**
         * What shows in the conversation's place: `"subagents"`, the subagents board (`subagents-board.js`),
         * `"running"`, the Running now board (`running-board.js`), or `"branches"`, the Branches board
         * (`branch-board.js`); false for none.
         */
        board: false,
        /** What the Branches board searches for as it opens: `{ text, n }`, `n` counting each open (`openBranches`). */
        branchQuery: null,
        /** Every subagent in every session, while the board shows; null until the server's first list arrives. */
        boardAgents: null,
        /** An extension's page in the conversation's place, as the board shows (`extension-ui.js`): `{ module, id }`. */
        page: null,
        /**
         * An extension's panel beside the conversation, where the Browser and Files panels dock (`extension-ui.js`):
         * `{ module, id }`. Kept for each session, like the browser's.
         */
        extPanel: null,
        /** Counts changes to what extensions' browser modules add (`extension-ui.js`), so what shows them draws again. */
        extensionsRev: 0,
        /** Counts the lists of files for @ mentions that arrived; the lists themselves are kept in `files.js`. */
        filesLoaded: 0,
        /** `!` commands this tab started that have no entry yet: `{ taskId, command, conversationId, at }`. */
        pendingShells: [],
        /** The session's browser page as the server last told: address, title, loading, size (`browser.js`). */
        browser: null,
        /** The Browser panel shows. Kept for each session, like the other panels' (`panel-layout.js`). */
        browserOpen: false,
        /** The Files tile shows (`files-panel.js`); kept for each session, like the browser's. */
        filesOpen: false,
        /** The Files tile's tab: `files` or `changes`. */
        filesTab: "files",
        /** The last file asked to open in the Files tile: `{ path, line, n }`, `n` telling requests apart. */
        filesTarget: null,
        /** When someone last asked for the Files tile, and for which tab: `{ tab, at }`. */
        filesAsk: null,
        /** The People panel shows beside the conversation on wide screens; kept for each session, like the browser's. */
        peopleOpen: false,
        /** The last request to show the People panel: which tab and chat message, and a count that tells requests apart. */
        peopleAsk: { tab: null, highlight: null, n: 0 },
        /** This person's PiP, as the server last told (`{ id, busy, endedAt }`); null when they have none yet. */
        pip: null,
        /** Each provider's usage left, from its last response: `{ at, providers }`, for the owner only (`usage.js`). */
        usage: null,
        /** The PiP panel shows; kept per tab, like the browser's, so the reload after a live edit keeps it. */
        pipOpen: sessionStorage.getItem("pocket.pip") === "1",
        /** PiP's conversation, while the panel shows. */
        pipView: emptyView(),
    },
    listeners: new Set(),
    /**
     * Change the state: by a patch, or by what a function of the state returns. The function runs first, so a change
     * it makes on the way (a notice, say) is kept, not overwritten by the state as it was before.
     */
    set(patch) {
        const change = typeof patch === "function" ? patch(this.state) : patch;

        this.state = { ...this.state, ...change };

        for (const listener of this.listeners) {
            listener(this.state);
        }
    },
    /**
     * Change the state without drawing anything again: for what the last draw already showed, so a draw for it would
     * change nothing on screen. Kept in the same state object, which `apartFromViews` compares, so the next change draws
     * as if this one was always there.
     */
    note(patch) {
        Object.assign(this.state, patch);
    },
    subscribe(listener) {
        this.listeners.add(listener);

        return () => this.listeners.delete(listener);
    },
    reconnectNow() {
        reconnectNow();
    },
};

// ─── Marked-unread sessions (this browser) ──────────────────────────────────────

/** The marked-unread ids as a set, made again only when the list changes: rows ask for each session as they draw. */
let unreadSet = { list: null, set: new Set() };

export function isUnread(id) {
    const list = store.state.unread;

    if (unreadSet.list !== list) {
        unreadSet = { list, set: new Set(list) };
    }

    return unreadSet.set.has(id);
}

/** Mark a session unread, or clear it again, in this browser only. Opening the session clears it (`opened`). */
export function setUnread(id, unread) {
    const next = unread
        ? [...new Set([...store.state.unread, id])]
        : store.state.unread.filter((each) => each !== id);

    localStorage.setItem(UNREAD_KEY, JSON.stringify(next));
    store.set({ unread: next });
}

/** Opening a session is reading it, however it opens (a tap, back, a link, a notification): its mark goes. */
function opened(id) {
    if (id !== null && isUnread(id)) {
        setUnread(id, false);
    }
}

opened(store.state.conversationId);

function routeConversation() {
    const match = /^\/s\/(\d+)/.exec(location.pathname);

    return match ? Number(match[1]) : null;
}

/** What the route's history entry keeps of the route it was opened over (`navigate`'s `over`), or null. */
function routeOver() {
    return routeState("over") ?? null;
}

/**
 * The session the list, the rail, and the tabs mark as open: the one in the session's place, or, for a route opened over
 * another as a board is (PiP's conversation), the one under it, as under Running now. Null for none (home).
 */
export const openId = (state = store.state) =>
    state.over === null ? state.conversationId : state.over.id;

/**
 * The session's Reply quote stays while that session stays open (`openId`): under a route opened over it (PiP's board,
 * whose box has PiP's quote) and back from there. Going to another session drops it.
 */
const keptReply = (state, id, over) =>
    (over === null ? id : over.id) === openId(state) ? { replyQuotes: state.replyQuotes } : {};

// ─── People: presence, typing, and the side chat ───────────────────────────────────

const CHAT_LIMIT = 500;

/**
 * Fresh people state for a conversation: no one known yet, and how far this browser has read its chat. A function
 * declaration, not a const: the store's initial state calls it before this line runs, with `reads` given.
 */
function peopleFor(id, reads = store.state.chatReads) {
    return {
        chat: [],
        projectChat: null,
        projectChatRead: 0,
        presence: [],
        notes: null,
        chatQuote: null,
        replyQuotes: [],
        chatRead: id === null ? 0 : (reads[id] ?? 0),
    };
}

// Another tab of this browser read a chat (or the storage was cleared): the list's marks follow.
addEventListener("storage", (event) => {
    if (event.key === null || event.key.startsWith(CHAT_READ_PREFIX)) {
        setChanged({ chatReads: kept(store.state.chatReads, readChatReads()) });
    }

    const { projectChat } = store.state;

    if (
        projectChat &&
        (event.key === null || event.key === PROJECT_CHAT_READ_PREFIX + projectChat.key)
    ) {
        setChanged({ projectChatRead: projectReadAt(projectChat.key) });
    }
});

/** Someone else chatted in a session after this browser last read its chat. */
export function sessionUnread(session, state = store.state) {
    const read =
        session.id === state.conversationId ? state.chatRead : (state.chatReads[session.id] ?? 0);

    return session.chatAt !== undefined && session.chatBy !== state.me?.id && session.chatAt > read;
}

/** Number the recent sidebar's shortcuts, pins and ordinary roots. The launcher also searches quiet children. */
export function workspaceOrder(state = store.state) {
    const { sessions, pinned } = state;
    const open = openId(state);

    if (ordered.sessions !== sessions || ordered.pinned !== pinned || ordered.open !== open) {
        const { shortcuts, roots } = recentRows(
            sessions.filter((s) => !s.archived),
            familyIndex(sessions),
            pinned,
            open,
        );
        const byId = new Map(roots.map((s) => [s.id, s]));
        const pins = new Set(pinned);

        ordered = {
            sessions,
            pinned,
            open,
            order: Object.freeze([
                ...shortcuts,
                ...pinned.map((id) => byId.get(id)).filter(Boolean),
                ...roots.filter((s) => !pins.has(s.id)),
            ]),
        };
    }

    return ordered.order;
}

let ordered = {};

/**
 * Every session that is not archived, folded and quiet linked ones too: the numbered order first, then the rest in list
 * order. For reading ahead, where a fold must not hide one that waits.
 */
function sessionOrder(state = store.state) {
    const first = workspaceOrder(state);

    if (orderedAll.sessions !== state.sessions || orderedAll.first !== first) {
        const numbered = new Set(first.map((session) => session.id));

        orderedAll = {
            sessions: state.sessions,
            first,
            order: Object.freeze([
                ...first,
                ...state.sessions.filter(
                    (session) => !session.archived && !numbered.has(session.id),
                ),
            ]),
        };
    }

    return orderedAll.order;
}

let orderedAll = {};

/** Server features the web app may use. `collab` 2 adds roles, take turns, reactions, pins, notes, mentions, push. */
export const collab = () => (store.state.server?.collab ?? 0) >= 2;
/** Viewers read and chat; they never steer Pi. */
export const canSteer = () => !isViewer(store.state.me);

/**
 * Whether this person may turn take turns on or off here, as the server decides: anyone who steers while it is off; the
 * driver, who overrides take turns on this computer (`overridesTurns`), or anyone when nobody drives or the driver has
 * left, while it is on.
 */
export function canToggleTurns() {
    const { me, presence, view } = store.state;
    const turns = view.turns;

    return (
        canSteer() &&
        (!turns?.on ||
            turns.driver === me?.id ||
            overridesTurns(view.conversation) ||
            !turns.driver ||
            !presence.some((person) => person.id === turns.driver))
    );
}

/**
 * Does this person reach the server's machine itself, outside any session (`access.ts` `reachesMachine`): its file
 * manager, the servers that run on it, a file path in the browser tool, and every session's work on the Work map.
 */
export const reachesMachine = () => store.state.me?.reachesMachine === true;

/** People invited to one session cannot start sessions or invite others. */
export const scoped = () => Array.isArray(store.state.me?.sessions);

/** May this person start sessions on `runner`, or on this server by default? */
export const canStart = (runner = null) =>
    canSteer() &&
    !scoped() &&
    (runner === null
        ? store.state.me?.mayStart !== false
        : store.state.runners.some((each) => each.id === runner && each.mayStart !== false));

/**
 * Does this person hold right `key` (`rights.ts`), as the server's hello says (`me.rights`: the access policy's answer,
 * `access.ts` `has`): a person's right (to link runners, invite people, manage users, keep sessions warm, chat with one
 * person) everywhere, or a computer's (`wheel`, `allows`) on computer `computer`. Undefined: the server has not said
 * yet.
 */
export function hasRight(key, computer) {
    const said = store.state.me?.rights?.[key];

    return Array.isArray(said) ? said.includes(computer) : said;
}

/**
 * The rights of `scope` ("person" or "computer") as their switches say them, in the order they are shown: the server
 * declares them (`rights.ts`, `hello.server.rights`), and People and Runners draw their switches from this.
 */
export const declaredRights = (scope) =>
    (store.state.server?.rights ?? []).filter((each) => each.scope === scope);

/**
 * Does the owner let this person invite people (`access.ts` `invites`): the owner always, a user once the owner turns
 * Invite people on for them, and who manages users.
 */
export const canInvite = () => hasRight("invites") !== false;

/**
 * May this person invite someone new to their own sessions, or a folder's (`access.ts` `mayInvite`): the owner lets
 * them invite, and they start sessions on some computer, this server or a runner. People offers Invite someone only
 * then. A server from before it does not say: who starts sessions on this server and may invite, as before.
 */
export const canInviteNew = () => store.state.me?.mayInvite ?? (canStart() && canInvite());

/**
 * Does this person manage people (`access.ts` `managesPeople`): the owner, and a user the owner lets. People shows them
 * each person's settings.
 */
export const managesPeople = () => hasRight("managesUsers") ?? isOwner(store.state.me);

/** This server's name where it stands alone (a row, a head, a choice): the name it was given, or "This server". */
export const serverTitle = () => store.state.server?.name ?? "This server";

/** This server's name inside a sentence: the name it was given, or "this server". */
export const serverInSentence = () => store.state.server?.name ?? "this server";

/** The computer of the open session inside a sentence: a linked computer's name, or this server's. */
export const openComputer = () => store.state.view.conversation?.runnerName ?? serverInSentence();

/** Is this person in charge of this server: its owner, or someone with Manage this computer here. */
export const managesThisServer = () =>
    hasRight("manages", "this-server") ?? isOwner(store.state.me);

/** Offer computers to who is in charge of one or may link their own. */
export const runnersOffered = () =>
    (store.state.me?.rights?.manages?.length ?? 0) > 0 ||
    canLink() ||
    store.state.runners.some(
        (each) => each.inCharge ?? (each.createdBy === store.state.me?.id && !each.blocked),
    );

/** What a session's switch for other computers selects (`agent-computers.ts` `OTHER_COMPUTERS_EXTENSIONS`): the part of Subagents, and the part of Agent Teams. */
const OTHER_COMPUTERS = ["pocket-other-computers", "pocket-other-computers-team"];

/** Offer a session's switch for work on other computers: Subagents or Agent Teams is on, and this person may start sessions on two computers or more. */
export const otherComputersOffered = () =>
    OTHER_COMPUTERS.some((name) => store.state.server?.extensions?.includes(name) === true) &&
    canSteer() &&
    !scoped() &&
    (store.state.me?.mayStart !== false ? 1 : 0) +
        store.state.runners.filter((each) => each.mayStart !== false).length >=
        2;

/**
 * Does this person manage this server (`access.ts` `managesServer`): the owner, and a user the owner lets. The app
 * offers them its settings: extensions, providers, models, themes, spend limits, memory lessons, and Restart.
 */
export const managesServer = () => hasRight("managesServer") ?? isOwner(store.state.me);

/** The computer a session runs on, as the server names it (`access.ts` `THIS_SERVER`): a runner's id, or this server. */
const computerOf = (session) => session?.runner ?? "this-server";

/**
 * May this person take the wheel from a driver in `session` (a session of the list, or the open one), and turn take
 * turns off under them (`access.ts` `overridesTurns`): the server names the computers where they may, those they are in
 * charge of and those where they were given it.
 */
export const overridesTurns = (session) =>
    hasRight("wheel", computerOf(session)) ?? isOwner(store.state.me);

/**
 * May this person allow a call their own message led to in `session` while approvals need someone else (`access.ts`
 * `allowsOwn`): the server names the computers where they may.
 */
export const allowsOwn = (session) =>
    hasRight("allows", computerOf(session)) ?? session?.inCharge === true;

/** May this person link computers of their own as runners: the owner, and the guests the owner lets (`mayLink`). */
export const canLink = () => hasRight("linksRunners") === true;

/** The notices that announce chat messages, here or a mention elsewhere, by id: their session's. Reading its chat takes them down. */
const chatNotices = new Map();

// Read from storage: another tab's read counts before its event arrives.
export function chatReadStored(id) {
    return Number(localStorage.getItem(CHAT_READ_PREFIX + id)) || 0;
}

export function setChatReadAt(id, at) {
    if (at > 0) {
        localStorage.setItem(CHAT_READ_PREFIX + id, String(at));
    } else {
        localStorage.removeItem(CHAT_READ_PREFIX + id);
    }

    store.set((state) => {
        const chatReads = { ...state.chatReads };

        if (at > 0) {
            chatReads[id] = at;
        } else {
            delete chatReads[id];
        }

        return { chatReads, ...(id === state.conversationId ? { chatRead: at } : {}) };
    });
}

/** Everything in the chat counts as read: called while the chat is open. */
export function markChatRead() {
    const { chat, chatRead, conversationId } = store.state;

    for (const [id, conversation] of chatNotices) {
        if (conversation === conversationId) {
            dismiss(id);
            chatNotices.delete(id);
        }
    }

    const last = chat.at(-1)?.at ?? 0;

    if (last <= chatRead || conversationId === null) {
        return;
    }

    setChatReadAt(conversationId, last);
}

function projectReadAt(key) {
    return Number(localStorage.getItem(PROJECT_CHAT_READ_PREFIX + key)) || 0;
}

export function markProjectChatRead() {
    const { projectChat, projectChatRead } = store.state;
    const at = projectChat?.messages.at(-1)?.at ?? 0;

    if (at > projectChatRead) {
        localStorage.setItem(PROJECT_CHAT_READ_PREFIX + projectChat.key, String(at));
        store.set({ projectChatRead: at });
    }
}

let projectLoad;

/** Project chat is not kept with the session's view. Only the latest load of the open session counts. */
async function loadProjectChat() {
    projectLoad?.controller.abort();
    const { server, conversationId } = store.state;

    if (!server?.projectChat || conversationId === null) {
        setChanged({ projectChat: null, projectChatRead: 0 });

        return;
    }

    const controller = new AbortController();
    const load = { controller, events: [] };
    const current = () =>
        !controller.signal.aborted &&
        !changingAccount &&
        store.state.conversationId === conversationId;

    projectLoad = load;

    try {
        const chat = await api(`sessions/${conversationId}/project-chat`, undefined, {
            signal: controller.signal,
        });

        if (current()) {
            const added = load.events
                .filter((event) => event.key === chat.key)
                .flatMap((event) => event.messages);

            store.set({
                projectChat: { ...chat, messages: mergeProjectMessages(chat.messages, added) },
                projectChatRead: projectReadAt(chat.key),
            });
        }
    } catch {
        if (current()) {
            setChanged({ projectChat: null, projectChatRead: 0 });
        }
    } finally {
        if (projectLoad === load) {
            projectLoad = undefined;
        }
    }
}

function mergeProjectMessages(messages, added) {
    const byId = new Map([...messages, ...added].map((message) => [message.id, message]));

    return [...byId.values()].slice(-CHAT_LIMIT);
}

function applyProjectChat(event) {
    if (!store.state.server?.projectChat) {
        return;
    }

    if (projectLoad && !projectLoad.controller.signal.aborted) {
        projectLoad.events.push(event);

        if (projectLoad.events.length > CHAT_LIMIT) {
            projectLoad.events.shift();
        }
    }

    const chat = store.state.projectChat;

    if (chat?.key === event.key) {
        store.set({
            projectChat: { ...chat, messages: mergeProjectMessages(chat.messages, event.messages) },
        });
    }
}

/** The notices that announce messages of a chat with one person, by id: the other person's. Reading it takes them down. */
const directNotices = new Map();

/** The person whose chat with this one is on screen now (`directShown`), or null. */
let directOnScreen = null;

/**
 * The loads of a chat with one person that are in flight, by the other person's id: the messages that came as events
 * since the newest load began. Its answer can be from before them, so they are added to it (`actions.loadDirect`).
 */
const directLoads = new Map();

/** A chat with one person is on screen: call when it shows, and what it returns when it goes. */
export function directShown(person) {
    directOnScreen = person;

    return () => {
        if (directOnScreen === person) {
            directOnScreen = null;
        }
    };
}

/** Take down the notices of `person`'s messages: their chat is read. */
export function dismissDirectNotices(person) {
    for (const [id, from] of directNotices) {
        if (from === person) {
            dismiss(id);
        }
    }
}

/** Every message not read yet in this person's chats with one person, from all the others. */
export function directUnreadTotal(state = store.state) {
    return Object.values(state.directUnread ?? {}).reduce((sum, count) => sum + count, 0);
}

/** A message of a chat with one person, the sender's or the receiver's: added where it is loaded, and announced. */
function applyDirect(data) {
    const state = store.state;
    const loaded = state.directs[data.person];

    // A load in flight may answer with the thread as it was before these: kept for it.
    directLoads.get(data.person)?.push(...data.messages);

    if (loaded !== undefined) {
        const known = new Set(loaded.map((message) => message.id));
        const added = data.messages.filter((message) => !known.has(message.id));

        // The server keeps the newest 1000 of a thread, and so does this tab.
        if (added.length > 0) {
            store.set((now) => ({
                directs: {
                    ...now.directs,
                    [data.person]: [...now.directs[data.person], ...added].slice(-1000),
                },
            }));
        }
    }

    const fresh = data.messages.filter((message) => message.userId === data.person);

    if (fresh.length === 0 || directOnScreen === data.person) {
        return;
    }

    const name = state.users.find((user) => user.id === data.person)?.name ?? "Someone";
    const open = () =>
        openSheet({ type: "access", view: "person", person: data.person, part: "chat" });
    let message;

    if (fresh.length > 1) {
        message = `${fresh.length} new messages from ${name}`;
    } else {
        const text = fresh[0].text.replace(/\s+/g, " ");

        message = `${name}: ${text.length > 120 ? `${text.slice(0, 119)}…` : text}`;
    }

    directNotices.set(notify("info", message, open), data.person);
}

function applyChat(data) {
    const state = store.state;

    if (data.conversationId !== state.conversationId) {
        return;
    }

    const known = new Set(data.full ? [] : state.chat.map((message) => message.id));
    const added = data.messages.filter((message) => !known.has(message.id));

    store.set({ chat: (data.full ? data.messages : [...state.chat, ...added]).slice(-CHAT_LIMIT) });

    // The People panel stays open for long: on its Pinned or Notes tab, new messages still count and show a notice.
    if (chatLogs > 0) {
        markChatRead();

        return;
    }

    // A full list comes on connect: only live messages from others pop up.
    const fresh = data.full
        ? []
        : added.filter((message) => message.userId !== state.me?.id && message.kind !== "event");

    if (fresh.length === 0) {
        return;
    }

    const open = () => openSheet({ type: "chat" });
    const announce = (message) =>
        chatNotices.set(notify("info", message, open), store.state.conversationId);

    if (fresh.length > 1) {
        return announce(`${fresh.length} new chat messages`);
    }

    const [message] = fresh;
    const name = state.users.find((user) => user.id === message.userId)?.name ?? message.name;
    const text = message.text.replace(/\s+/g, " ");
    const mentioned = message.mentions?.includes(state.me?.id);

    announce(
        `${name}${mentioned ? " mentioned you" : ""}: ${text.length > 120 ? `${text.slice(0, 119)}…` : text}`,
    );
}

let typingSent = { where: null, at: 0, conversationId: null };

/** Tell others this person is typing ("chat" or "pi") or stopped (null). Renewed at most every few seconds. */
export function typing(where) {
    const id = store.state.conversationId;

    if (!store.state.server?.chat || id === null) {
        return;
    }

    const now = Date.now();
    const same = typingSent.conversationId === id && typingSent.where === where;

    if (same && (where === null || now - typingSent.at < 3000)) {
        return;
    }

    typingSent = { where, at: now, conversationId: id };
    api(`c/${id}/typing`, { where }).catch(() => {});
}

class ApiError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

const NETWORK_ERROR_MESSAGE = "Cannot reach the server — check your connection and try again.";

/** Whether a thrown error is a raw browser network failure rather than an API or abort error. */
function isNetworkError(error) {
    if (error?.name === "AbortError") {
        return false;
    }

    return /^(Failed to fetch|Load failed|NetworkError)/i.test(error?.message ?? "");
}

/** Call the server's API: a GET without `body`, a POST with one, or `options.method`; `options.signal` stops it. */
export async function api(path, body, options = {}) {
    if (changingAccount) {
        throw new ApiError(401, "The account changed. Reload Pi Pocket.");
    }

    const init = {
        method: body === undefined && !options.method ? "GET" : (options.method ?? "POST"),
        headers: { "X-Pocket": "1" },
        ...(options.signal ? { signal: options.signal } : {}),
        ...(options.priority ? { priority: options.priority } : {}),
    };

    if (body !== undefined) {
        if (body instanceof Blob) {
            init.body = body;
            init.headers["content-type"] = body.type || "application/octet-stream";
        } else {
            init.body = JSON.stringify(body);
            init.headers["content-type"] = "application/json";
        }
    }

    let response;

    try {
        response = await fetch(`/api/${path}`, init);
    } catch (error) {
        if (isNetworkError(error)) {
            throw new ApiError(0, NETWORK_ERROR_MESSAGE);
        }

        throw error;
    }

    if (response.ok) {
        options.onHeaders?.();
    }

    const text = await (options.maxLength === undefined
        ? response.text()
        : limitedReply(response, options.maxLength));

    return options.decode === undefined
        ? decodeApi(response, text)
        : options.decode(() => decodeApi(response, text));
}

/** Bound the decoded body, including replies the server compresses or sends without Content-Length. */
async function limitedReply(response, maxLength) {
    const reader = response.body?.getReader();

    if (reader === undefined) {
        return "";
    }

    const chunks = [];
    let length = 0;

    try {
        for (;;) {
            const { done, value } = await reader.read();

            if (done) {
                return new Blob(chunks).text();
            }

            length += value.byteLength;

            if (length > maxLength) {
                await reader.cancel();

                throw new ApiError(413, "The reply is too large to read ahead.");
            }

            chunks.push(value);
        }
    } finally {
        reader.releaseLock();
    }
}

function decodeApi(response, text) {
    let data;

    try {
        data = text ? JSON.parse(text) : {};
    } catch {
        const looksHtml = /^\s*<(?:!doctype|html)\b/i.test(text);

        data = {
            error: looksHtml
                ? response.status === 524 || response.status === 504
                    ? `Request timed out (HTTP ${response.status}). The server may still be finishing in the background.`
                    : `Proxy or server error (HTTP ${response.status}).`
                : text,
        };
    }

    if (!response.ok) {
        throw new ApiError(response.status, data.error ?? `HTTP ${response.status}`);
    }

    return data;
}

let nextNotice = 1;
/** Each notice's countdown, by id: what is left of it, and its timer while it runs. */
const countdowns = new Map();

/**
 * Show a short notice, and return its id. With `action`, tapping it runs the action as well as dismissing it. It stays longer when it
 * offers something (an Undo) or says what went wrong, and its countdown holds while a pointer or the focus is on it.
 */
export function notify(level, message, action) {
    const id = nextNotice++;
    const life = level === "error" ? 9000 : action ? 7000 : 4500;

    store.set((state) => ({
        notices: [...state.notices, { id, level, message, action, life }].slice(-4),
    }));
    countdowns.set(id, {
        left: life,
        since: Date.now(),
        timer: setTimeout(() => dismiss(id), life),
    });

    return id;
}

/** Hold a notice's countdown (`held`), or let it go on with what was left. */
export function holdNotice(id, held) {
    const countdown = countdowns.get(id);

    if (!countdown || held === (countdown.timer === null)) {
        return;
    }

    if (held) {
        clearTimeout(countdown.timer);
        countdown.timer = null;
        countdown.left -= Date.now() - countdown.since;
    } else {
        countdown.since = Date.now();
        countdown.timer = setTimeout(() => dismiss(id), Math.max(countdown.left, 1000));
    }
}

export function dismiss(id) {
    clearTimeout(countdowns.get(id)?.timer);
    countdowns.delete(id);
    chatNotices.delete(id);
    directNotices.delete(id);
    store.set((state) => ({ notices: state.notices.filter((notice) => notice.id !== id) }));
}

/** Run an action and show its error, if any, as a notice. */
export async function attempt(action) {
    try {
        return await action();
    } catch (error) {
        notify(
            "error",
            isNetworkError(error) ? NETWORK_ERROR_MESSAGE : (error.message ?? String(error)),
        );

        return undefined;
    }
}

const PERSON_KEY = "pocket.person";
const SIGNED_OUT_KEY = "pocket.signedOut";
// Also works when this browser blocks localStorage. No saved content travels on this channel.
const accountChannel =
    typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("pocket.account");
let changingAccount = false;
let signingOut = false;
let accountGeneration = 0;
let source;

/**
 * Drop the old document's in-memory composers and requests before loading the cookie's current account: this page
 * again, or `to` (sign-out goes to the app's start).
 */
function reloadAccount(to) {
    // A late answer must not reload the still-valid cookie while sign-out is under way.
    if (changingAccount || signingOut) {
        return;
    }

    changingAccount = true;
    stopFirstViewReads();
    personStorage.identify(null);
    notesDrafts.clear();
    waitingInserts = [];
    source?.close();
    store.set({
        me: null,
        composerInsert: null,
        auth: null,
        pip: null,
        usage: null,
        pipOpen: false,
    });

    if (to === undefined) {
        location.reload();
    } else {
        location.href = to;
    }
}

function accountChanged(person, signedOut = false) {
    const known = store.state.me !== undefined;

    // A new tab announcing the same person does not invalidate this tab's requests or stream reconnect.
    // During startup, every signal still invalidates answers already on their way.
    if (!signedOut && known && (store.state.me?.id ?? null) === person) {
        return;
    }

    accountGeneration++;

    if (signedOut || known) {
        reloadAccount();
    }
}

// The early sign-out signal only stops the device cache (below): a reload then would still find the old cookie.
// The person key changes once the server ends the sign-in.
addEventListener("storage", (event) => {
    if (event.key === PERSON_KEY) {
        accountChanged(event.newValue || null);
    }
});
accountChannel?.addEventListener("message", (event) => {
    if (event.data.stopDeviceCache) {
        stopDeviceCache();
    } else {
        accountChanged(event.data.person, event.data.signedOut);
    }
});

/** Authenticate storage before any component can read a draft. A changed identity needs a fresh document. */
function acceptPerson(user, generation) {
    if (generation !== accountGeneration) {
        reloadAccount();

        return false;
    }

    if (changingAccount) {
        return false;
    }

    const person = user?.id ?? null;

    if (store.state.me !== undefined && (store.state.me?.id ?? null) !== person) {
        reloadAccount();

        return false;
    }

    personStorage.identify(person);

    try {
        localStorage.setItem(PERSON_KEY, person ?? "");
    } catch {
        // Blocked storage sends no storage event, so the channel resets the other open tabs. A storage event comes only
        // for a new person: a tab of the same person must not make the others that are still starting reload.
        if (store.state.me === undefined) {
            accountChannel?.postMessage({ person });
        }
    }

    return true;
}

/** The server ended push delivery. Try to close notices already on this device without holding sign-out open. */
async function closeNotifications() {
    const deadline = AbortSignal.timeout(1000);

    const close = async () => {
        const worker = await navigator.serviceWorker?.getRegistration();

        if (!worker || deadline.aborted) {
            return;
        }

        const notices = await worker.getNotifications();

        if (!deadline.aborted) {
            for (const notice of notices) {
                notice.close();
            }
        }
    };

    await Promise.race([
        close(),
        new Promise((resolve) => deadline.addEventListener("abort", resolve, { once: true })),
    ]);
}

/** End this browser's sign-in, erase saved local content, and tell the other open tabs. */
export function signOut() {
    return attempt(async () => {
        signingOut = true;
        accountGeneration++;
        // What this browser kept of this person's sessions goes with their sign-in, and nothing saves it again: not a save
        // of this tab still to come, nor one of the other tabs, which hear of it through the storage event.
        stopDeviceCache();
        accountChannel?.postMessage({ stopDeviceCache: true });

        try {
            localStorage.setItem(SIGNED_OUT_KEY, String(Date.now()));
        } catch {
            // Storage refused: the other tabs find out at their next request.
        }

        try {
            await disk.clear().catch(() => {});
            await api("logout", {});
            personStorage.clear();
            await closeNotifications().catch(() => {});
        } finally {
            signingOut = false;
        }

        try {
            localStorage.setItem(PERSON_KEY, "");
        } catch {
            // Clearing storage and changing the cookie must not depend on a successful storage write.
        }

        accountChannel?.postMessage({ person: null, signedOut: true });
        reloadAccount("/");
    });
}

// ─── Sessions this tab keeps, to show again at once ─────────────────────────────────────────────────────────────────

/**
 * What the sessions this tab keeps in its memory may take in all, as the length of their JSON: once parsed they take
 * about 1.6 times that (measured on real sessions), so about 25 MB. However many sessions that is: 26 real ones took
 * 7.5 MB. The device keeps more (`DEVICE_CHARS`): a session that went from memory loads from there in a moment.
 */
const KEPT_CHARS = 16_000_000;
/**
 * What the sessions this browser keeps on the device (`session-cache.js`, IndexedDB) may take in all, as the length of
 * their JSON: about 100 MB. Shared by every tab of the browser; the sessions used longest ago go first.
 */
const DEVICE_CHARS = 100_000_000;

/**
 * The views of sessions this tab left, by conversation id, least recently shown first: `{ view, size, place, seen }`,
 * with `size` as `keptSize` measures it (undefined until the next `trimKept`), `place` where the reader was
 * (`transcriptPlace`), and `seen` the session as the list showed it then (`seenOf`).
 */
const keptViews = new Map();
const readAheadViews = new WeakSet();

/** Whether this first view came from an idle guess, not a session the person pointed to or opened. */
export const viewReadAhead = (view) => readAheadViews.has(view);

/** Each entry's JSON length, measured once: an entry does not change (a new one replaces it). */
const entrySizes = new WeakMap();
let trimming;
/** Sessions kept in memory since the last `settleKept`, to save on the device too. */
const unsaved = new Set();
/** The session whose view the server sent since the tab showed it: what the tab keeps of it then is up to date. */
let synced = null;
/** What the list showed of the session the tab shows, when the tab kept its view (`seen`): still so until it is synced. */
let shownSeen = null;

/**
 * Whether a view can be kept: one the code that runs on the server now sent whole. A light entry (`partial`) would have
 * to come again, and one another build of the server sent may differ from what this one sends (`build`).
 */
function keepable(view) {
    return (
        view.conversation != null &&
        view.build != null &&
        view.build === store.state.server?.build &&
        (view.order.length === 0 || loadedFrom(view) < view.order.length) &&
        ![...view.entries.values()].some((entry) => entry.partial)
    );
}

/**
 * A view as it is kept: its newest entries (one whose earlier messages were all loaded, as Find does, keeps the ones it
 * opens with), where the reader was in it, as far up as its rows are kept, and the session as the list shows it.
 */
function keptRecord(view) {
    const id = view.conversation.id;
    const { transcriptFrom, transcriptPlace } = store.state;
    const kept = newestOf(view);

    return {
        view: kept,
        size: undefined,
        place:
            transcriptPlace === null ||
            (transcriptFrom !== null && !kept.entries.has(transcriptFrom))
                ? null
                : { ...transcriptPlace, from: transcriptFrom },
        // As the list shows it now, if the view is up to date; else as it was when the tab kept what it shows.
        seen: synced === id ? seenOf(id) : shownSeen,
    };
}

/** A view from another build is only a head start; its entries must be checked before mixing in fetched entries. */
function viewStale(view = store.state.view) {
    return (
        view.build != null && view.build !== (store.state.server?.build ?? knownFromPage()?.build)
    );
}

/** Whether the session `id` shows a view from the current server, not one this tab kept, which may be old. */
export const viewSynced = (id) =>
    synced === id && store.state.view.conversation?.id === id && !viewStale();

/** Keep the view of the session this tab leaves, to show it again at once (`keptView`), here and on the device. */
function keepView(view) {
    const id = view.conversation?.id;

    flushTabPlace();

    if (id === undefined) {
        return;
    }

    keptViews.delete(id);

    if (!keepable(view)) {
        return;
    }

    keptViews.set(id, keptRecord(view));
    unsaved.add(id);
    // Measured and saved after the switch has drawn: not in the tap's time. A switch does not put off one already
    // planned, so quick switches one after another still trim what is kept.
    trimming ??= setTimeout(() => {
        trimming = undefined;
        settleKept();
    }, 500);
}

function settleKept() {
    // Saved first: what goes from memory may stay on the device, which has more room.
    for (const id of unsaved) {
        const kept = keptViews.get(id);

        if (kept !== undefined) {
            void saveToDevice(kept);
        }
    }

    unsaved.clear();
    trimKept();
    queuePinReads();
}

/** Drop the views kept longest without a visit until what is kept fits in `KEPT_CHARS`. */
function trimKept() {
    let total = 0;

    for (const kept of keptViews.values()) {
        kept.size ??= keptSize(kept.view);
        total += kept.size;
    }

    for (const [oldest, kept] of keptViews) {
        if (total <= KEPT_CHARS) {
            break;
        }

        keptViews.delete(oldest);
        total -= kept.size;
    }
}

/** What a kept view takes, as JSON: its entries, its order's ids, and the rest of the view (authors grows with it). */
function keptSize(view) {
    const { entries, order, ...rest } = view;
    let size = order.length * 8 + JSON.stringify(rest).length;

    for (const entry of entries.values()) {
        let each = entrySizes.get(entry);

        if (each === undefined) {
            each = JSON.stringify(entry).length;
            entrySizes.set(entry, each);
        }

        size += each;
    }

    return size;
}

/** Entries a view keeps when it is left: at most this many of the newest, which is still more than it opens with. */
const KEPT_PER_SESSION = 1500;

/** The view with only its newest entries (`KEPT_PER_SESSION`), or as it is when it has no more. */
function newestOf(view) {
    if (view.entries.size <= KEPT_PER_SESSION) {
        return view;
    }

    const entries = new Map();

    for (const id of view.order.slice(-KEPT_PER_SESSION)) {
        const entry = view.entries.get(id);

        if (entry !== undefined) {
            entries.set(id, entry);
        }
    }

    return { ...view, entries };
}

/**
 * Forget every view this tab kept, here and on the device, and keep the one it shows from being kept or named (`build`
 * null). This person's access changed (a role, the sessions shared with them), another person signed in, or a session
 * left the list. Until the server answers again, a kept view could show what they may no longer see.
 */
function forgetKept(lost = () => true) {
    accessRevision++;
    requestedViews.clear();

    if (waitingForView !== undefined) {
        clearTimeout(waitingForView);
        waitingForView = undefined;
        queueMicrotask(show);
    }

    stopFirstViewReads();
    readPins.clear();
    keptViews.clear();
    unsaved.clear();
    dropTabPlaces();
    synced = null;
    lastSaved = null;
    // A read ahead from the device that is under way keeps nothing it read before this.
    warmedFor = null;
    void disk.clear().catch(() => {});
    sessionForgotten(lost);

    const { view } = store.state;

    if (view.build != null) {
        store.set({ view: { ...view, build: null } });
    }
}

// ─── Sessions kept on the device ───────────────────────────────────────────────────────────────────────────────────

/**
 * The signed-in person, this server's build, and the session of this URL if allowed, as the page carries them
 * (`serveApp`). With these a tab can check a device copy before `/api/me` answers.
 */
function knownFromPage() {
    const text = document.getElementById("pocket-known")?.textContent;

    if (!text) {
        return null;
    }

    try {
        const known = JSON.parse(text);

        return known?.user?.id && typeof known.build === "string" ? known : null;
    } catch {
        return null;
    }
}

/**
 * Whether this browser keeps sessions on the device: the server allows it (`PI_POCKET_SESSION_CACHE`), and it can.
 * Before `/api/me` answers, the page saying who is signed in (`knownFromPage`) says the server allows it: a server
 * that does not sends no such page, and what it kept is checked again once the answer comes.
 */
const onDevice = () =>
    !deviceCacheStopped &&
    (store.state.server?.deviceCache === true ||
        (store.state.me === undefined && store.state.server == null && knownFromPage() !== null)) &&
    typeof indexedDB !== "undefined";

/** Set at sign-out, in this tab or another: the device keeps nothing more. */
let deviceCacheStopped = false;

function stopDeviceCache() {
    if (!deviceCacheStopped) {
        deviceCacheStopped = true;
        requestedViews.clear();
        stopFirstViewReads();
        dropTabPlaces();
        dispatchEvent(new Event("pocket:signedOut"));
    }
}

addEventListener("storage", (event) => {
    if (event.key === SIGNED_OUT_KEY) {
        stopDeviceCache();
    }
});

/**
 * Whose sessions these are, and what they may see: a person's id, role, and shared sessions. What the device kept for
 * another, or before this person's rights changed, is not shown.
 */
const accessOf = (me) => JSON.stringify([me.id, me.role, me.sessions ?? null]);
const ownerOf = (me) => fingerprint(accessOf(me));

const accessKeys = new WeakMap();
let accessRevision = 0;
let pagePerson;

/** Scope rendered content to the same person and rights, including an early view checked against the signed-in page. */
export function renderAccess() {
    const me =
        store.state.me === undefined
            ? (pagePerson ??= knownFromPage()?.user ?? null)
            : store.state.me;

    if (me === null) {
        return "";
    }

    if (!accessKeys.has(me)) {
        accessKeys.set(me, accessOf(me));
    }

    return `${accessRevision}:${accessKeys.get(me)}`;
}

// A tab's reading places survive reload without writing another whole view. The shared cache is still a fallback.
const TAB_PLACES = "pocket.transcriptPlaces";
const TAB_PLACE_LIMIT = 32;
let pendingTabPlace;
let savingTabPlace;

function tabPlaces() {
    try {
        const places = JSON.parse(sessionStorage.getItem(TAB_PLACES) ?? "[]");

        return Array.isArray(places) ? places : [];
    } catch {
        return [];
    }
}

function tabPlaceOwner(view, { me }) {
    return onDevice() && !changingAccount && !signingOut && me && view.build != null
        ? ownerOf(me)
        : null;
}

/** A pixel distance only makes sense with the same rows below it, and with the saved first row still loaded. */
function placeWindow(view, from) {
    return isLoaded(view, from)
        ? fingerprint(view.order.slice(view.order.indexOf(from)).join(","))
        : null;
}

/** Undefined means no compatible bookmark; a bookmark with `keep: null` explicitly follows the bottom. */
function tabPlace(view, identity) {
    const owner = tabPlaceOwner(view, identity);

    if (owner === null) {
        return undefined;
    }

    const place = tabPlaces().find(
        (each) =>
            each?.id === view.conversation.id && each.owner === owner && each.build === view.build,
    );

    if (place?.keep === null) {
        return { from: null, keep: null };
    }

    if (
        Number.isFinite(place?.keep) &&
        place.keep > 0 &&
        typeof place.window === "string" &&
        place.window === placeWindow(view, place.from)
    ) {
        return { from: place.from, keep: place.keep };
    }

    return undefined;
}

/** Remember the last measured scroll, after the reader pauses. Hiding flushes it without measuring again. */
export function noteTabPlace(view, from, keep) {
    pendingTabPlace = { view, from, keep };
    clearTimeout(savingTabPlace);
    savingTabPlace = setTimeout(flushTabPlace, 200);
}

function flushTabPlace() {
    clearTimeout(savingTabPlace);
    const pending = pendingTabPlace;

    pendingTabPlace = undefined;

    if (pending === undefined) {
        return;
    }

    const { view, from, keep } = pending;
    const known = store.state.me === undefined ? knownFromPage() : null;
    const owner = tabPlaceOwner(view, known === null ? store.state : { me: known.user });

    if (owner === null || viewStale(view)) {
        return;
    }

    const id = view.conversation.id;
    const window = keep === null ? null : placeWindow(view, from);

    if (keep !== null && window === null) {
        return;
    }

    const places = tabPlaces().filter((each) => each?.id !== id || each.owner !== owner);

    places.push({ id, owner, build: view.build, from, keep, window });

    try {
        sessionStorage.setItem(TAB_PLACES, JSON.stringify(places.slice(-TAB_PLACE_LIMIT)));
    } catch {
        // Storage refused or full: the shared cache still works.
    }
}

function dropTabPlaces(id) {
    if (id === undefined || pendingTabPlace?.view.conversation.id === id) {
        clearTimeout(savingTabPlace);
        pendingTabPlace = undefined;
    }

    try {
        if (id === undefined) {
            sessionStorage.removeItem(TAB_PLACES);
        } else {
            const places = tabPlaces();
            const kept = places.filter((each) => each?.id !== id);

            if (kept.length !== places.length) {
                sessionStorage.setItem(TAB_PLACES, JSON.stringify(kept));
            }
        }
    } catch {
        // A denied store does not stop the session from opening.
    }
}

onPageVisibility(() => {
    if (!pageVisible()) {
        flushTabPlace();
    }
});

/** The view the device last saved for the session shown, and where the reader was then: not saved again unchanged. */
let lastSaved = null;

/** Save a kept session on the device: `kept` as `keptRecord` makes it. A failure keeps nothing there, which is fine. */
async function saveToDevice(kept) {
    const me = store.state.me;

    if (!onDevice() || !me || changingAccount || !keepable(kept.view)) {
        return;
    }

    kept.size ??= keptSize(kept.view);

    if (kept.size > DEVICE_CHARS) {
        return;
    }

    try {
        await disk.save(
            kept.view.conversation.id,
            { view: kept.view, place: kept.place, seen: kept.seen },
            { owner: ownerOf(me), build: kept.view.build, size: kept.size },
            DEVICE_CHARS,
        );
    } catch {
        // Storage full, refused, or closed: the next save tries again.
    }
}

/**
 * Save the session shown, once it settles: a reload, or a tab the system closed in the background, then opens it at once.
 * Only a whole view the server's build sent, and only when it or where the reader is changed since the last save.
 */
function saveShown() {
    const { view, transcriptPlace, conversationId } = store.state;

    if (
        !onDevice() ||
        view.conversation?.id !== conversationId ||
        !keepable(view) ||
        (lastSaved?.view === view && lastSaved.place === transcriptPlace)
    ) {
        return;
    }

    lastSaved = { view, place: transcriptPlace };
    void saveToDevice(keptRecord(view));
}

layoutShown = { id: store.state.conversationId, layout: layoutOf(store.state) };
store.subscribe(followLayout);

let savingShown;
let savedFor = null;

// A few seconds after the shown session last changed, and as the page goes to the background, where a phone may close it.
store.subscribe((state) => {
    if (state.view !== savedFor) {
        savedFor = state.view;
        clearTimeout(savingShown);
        savingShown = setTimeout(
            () =>
                typeof requestIdleCallback === "function"
                    ? requestIdleCallback(saveShown, { timeout: 2000 })
                    : saveShown(),
            3000,
        );
    }
});
document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
        saveShown();
    } else if (store.state.connection === "closed" || source?.silent?.(1.5)) {
        // Back from the background: reconnect right away if closed or if a missed ping shows a dead stream.
        reconnectNow();
    }
});
window.addEventListener("online", () => {
    if (store.state.connection === "closed") {
        reconnectNow();
    }
});

/** Whether a regular session is absent from this person's session list (PiP and subagents are not listed). */
function unlisted(conversation, sessions) {
    return (
        conversation?.kind === "session" &&
        !conversation.pip &&
        !sessions.some((session) => session.id === conversation.id)
    );
}

/** A session the device kept, as `keptView` gives one from memory, if the person can still see it. */
async function deviceView(id) {
    if (!onDevice() || !store.state.me) {
        return undefined;
    }

    const found = await readDevice(id);

    return store.state.sessionsLoaded &&
        unlisted(found?.record.view?.conversation, store.state.sessions)
        ? undefined
        : adopt(id, found);
}

/** What the device kept of a session, unchecked (`adopt` checks it): undefined if nothing, or it cannot be read. */
function readDevice(id, touch = true) {
    return typeof indexedDB === "undefined"
        ? Promise.resolve(undefined)
        : disk.read(id, touch).catch(() => undefined);
}

/**
 * Whether a device copy is this person's with the same rights. Its build marks provenance, not permission.
 * Before `/api/me` the page's own word of who is signed in (`knownFromPage`) stands in for the store's.
 */
function usable(found, id, me = store.state.me) {
    return (
        found !== undefined &&
        onDevice() &&
        me != null &&
        found.info.owner === ownerOf(me) &&
        typeof found.info.build === "string" &&
        found.record.view?.build === found.info.build &&
        found.record.view.conversation?.id === id
    );
}

/** A session the device kept (`readDevice`), as `deviceView` gives it, once it is checked. */
function adopt(id, found, me = store.state.me) {
    if (
        !usable(found, id, me) ||
        store.state.conversationId !== id ||
        store.state.missing != null ||
        store.state.view.conversation != null
    ) {
        return undefined;
    }

    keptViews.set(id, { ...found.record, size: found.info.size, device: true });

    return keptView(id, { me });
}

/** Whose and which build's sessions `warmFromDevice` last read ahead, so it does so once for each. */
let warmedFor = null;

/**
 * Read ahead into memory the sessions the device kept that were used last, as many as memory keeps (`KEPT_CHARS`), one
 * at a time while the page is idle: after a reload, going to one of them shows it at once, as before the reload.
 */
async function warmFromDevice() {
    const { me, server } = store.state;

    if (!onDevice() || !me || !server?.build) {
        return;
    }

    const key = `${server.build}:${ownerOf(me)}`;

    if (warmedFor === key) {
        return;
    }

    warmedFor = key;

    let infos;

    try {
        infos = await disk.list();
    } catch {
        return;
    }

    // The ones used last that fit, then read oldest first: memory drops the one first in its order first.
    const chosen = [];
    let total = 0;

    for (const kept of keptViews.values()) {
        total += kept.size ?? 0;
    }

    // Only sessions the list has: one it no longer has is not this person's to see.
    const listed = new Set(store.state.sessions.map((session) => session.id));

    for (const info of infos
        .filter((each) => listed.has(each.id))
        .sort((a, b) => b.usedAt - a.usedAt)) {
        if (total + info.size > KEPT_CHARS) {
            break;
        }

        chosen.push(info);
        total += info.size;
    }

    const read = [];

    for (const info of chosen.reverse()) {
        await new Promise((resolve) =>
            typeof requestIdleCallback === "function"
                ? requestIdleCallback(resolve, { timeout: 1000 })
                : setTimeout(resolve, 50),
        );

        if (warmedFor !== key) {
            return;
        }

        let found;

        try {
            found = await disk.read(info.id, false);
        } catch {
            return;
        }

        if (usable(found, info.id)) {
            read.push([info.id, { ...found.record, size: found.info.size, device: true }]);
        }
    }

    // Forgotten meanwhile (`forgetKept`: a session no longer shared, another person): what was read stays out.
    if (warmedFor !== key || read.length === 0) {
        return;
    }

    // Before what the tab kept itself meanwhile, which is newer; never the one it shows.
    const own = [...keptViews];

    keptViews.clear();

    for (const [id, kept] of read) {
        if (id !== store.state.conversationId) {
            keptViews.set(id, kept);
        }
    }

    for (const [id, kept] of own) {
        keptViews.delete(id);
        keptViews.set(id, kept);
    }

    trimKept();
}

const sessionForgottenListeners = new Set();

/**
 * A tab keeps nothing of a session its person may no longer see: a module that keeps something per session outside
 * the store drops it here. The listener gets `lost(id)`, which says whether the session with that id (as text) is one
 * to forget: one session the server calls missing, every session that left the list, or all of them when the person
 * or their rights changed. A session that stays keeps what it has.
 */
export function onSessionForgotten(listener) {
    sessionForgottenListeners.add(listener);
}

function sessionForgotten(lost) {
    for (const listener of sessionForgottenListeners) {
        listener(lost);
    }
}

/** Drop what the device kept of one session (the server says it is missing, or it did not go on from what it had). */
function dropFromDevice(id) {
    dropTabPlaces(id);

    if (typeof indexedDB !== "undefined") {
        void disk.drop((info) => info.id === id).catch(() => {});
    }
}

/** Drop what the device kept for another person or under older rights. */
function tidyDevice(me, server) {
    if (typeof indexedDB === "undefined") {
        return;
    }

    if (server?.deviceCache !== true || !me) {
        dropTabPlaces();
        void disk.clear().catch(() => {});

        return;
    }

    const owner = ownerOf(me);

    void disk.drop((info) => info.owner !== owner).catch(() => {});
}

/**
 * The session as the list shows it, as far as what its transcript shows goes: when it last moved up (a message, Pi
 * starting work), when its last run ended, and whether Pi works there now. Null when it is not in the list.
 */
function seenOf(id) {
    const session = store.state.sessions.find((each) => each.id === id);

    return session === undefined ? null : seenSession(session);
}

function seenSession({ updatedAt, endedAt, busy }) {
    return { updatedAt, endedAt: endedAt ?? null, busy: busy === true };
}

/**
 * Whether a kept session waits behind the loading screen until the server's view of it comes: with Appearance's Wait
 * for updates, when the list says it changed since the tab left it (or Pi works there), and only on a connection that
 * is open, which brings that view soon. Otherwise the kept view shows at once, and what came since slides in.
 */
function holdsFor(kept) {
    if (
        kept?.seen == null ||
        viewStale(kept.view) ||
        store.state.appearance?.waitForUpdates !== true
    ) {
        return false;
    }

    const now = seenOf(kept.view.conversation.id);

    return (
        store.state.connection === "open" &&
        (now === null ||
            now.busy ||
            kept.seen.busy ||
            now.updatedAt !== kept.seen.updatedAt ||
            now.endedAt !== kept.seen.endedAt)
    );
}

/**
 * What the store shows for a session the tab goes to: the view it kept, taken out (it is kept again when the tab leaves),
 * and where the reader was in it; or an empty view. One held for its changes (`holdsFor`) opens at the bottom once they
 * come, as a session does that was not kept.
 */
function keptView(id, identity = store.state, kept = keptViews.get(id)) {
    keptViews.delete(id);
    synced = null;
    shownSeen = kept?.seen ?? null;

    if (kept === undefined) {
        // Not in memory: the device may have it (`showKept` reads it). Until that read, or the server's view, the
        // transcript shows the loading screen in the session's pane.
        return {
            view: emptyView(),
            transcriptFrom: null,
            transcriptPlace: null,
            holding: null,
        };
    }

    const hold = holdsFor(kept);
    const bookmark = !hold && kept.device ? tabPlace(kept.view, identity) : undefined;
    const place = hold || bookmark?.keep === null ? null : (bookmark ?? kept.place);

    if (hold) {
        dropTabPlaces(id);
    }

    return {
        view: kept.view,
        transcriptFrom: place?.from ?? null,
        transcriptPlace: place === null ? null : { keep: place.keep },
        holding: hold ? id : null,
    };
}

/**
 * What this tab has of the session it shows, for the server (`have` in `/api/events`): the order's ids up to the last
 * one it has, as a fingerprint, and from where on it has their entries. `Room.push` only counts them as sent for the
 * same build. A different build sends that range again, whole, so the tab can compare its entries. Null with nothing to name.
 */
function haveOf(view, id = store.state.conversationId) {
    // A light entry (`partial`) is not had: the server sends it whole after it, and would not if it were named.
    if (
        view.conversation?.id !== id ||
        view.build == null ||
        [...view.entries.values()].some((entry) => entry.partial)
    ) {
        return null;
    }

    const from = loadedFrom(view);
    const count = view.order.length;

    return from >= count
        ? null
        : `${from}.${count}.${fingerprint(view.order.join(","))}.${view.build}`;
}

/**
 * Whether a view that goes on from `orderFrom` goes on from what this tab has: the same session, with that much order.
 * A full one goes on from what this tab kept (`have`); an update from the order the tab has, all of it.
 */
function goesOn(view, data) {
    return (
        view.conversation?.id === data.conversation.id &&
        (data.full ? view.order.length >= data.orderFrom : view.order.length === data.orderFrom)
    );
}

/** Without a device view, the server's first view can still match this tab's bookmark. */
function viewWithTabPlace(state, data) {
    const view = mergeView(state.view, data);
    const place = state.view.conversation == null && data.full ? tabPlace(view, state) : undefined;

    return place === undefined
        ? { view }
        : {
              view,
              transcriptFrom: place.from,
              transcriptPlace: place.keep === null ? null : { keep: place.keep },
          };
}

/** A whole first view, without using the current session's view or scroll position. */
function backgroundRecord(view, previous, bookmark = false, guess = undefined) {
    const kept = newestOf(view);
    const place = previous?.place;

    return {
        view: kept,
        place: place && (place.from === null || kept.entries.has(place.from)) ? place : null,
        seen: guess?.seen ?? seenOf(view.conversation.id),
        ...(bookmark ? { device: true } : {}),
    };
}

function keepBackground(view, previous, save = true, guess = undefined) {
    const id = view.conversation.id;
    const record = backgroundRecord(view, previous, !save && guess === undefined, guess);

    if (!save) {
        record.size = keptSize(record.view);

        // A large preview must not evict the other views only to be dropped itself.
        if (record.size > KEPT_CHARS) {
            return;
        }

        unsaved.delete(id);
    }

    if (guess !== undefined) {
        readAheadViews.add(record.view);
    }

    keptViews.delete(id);
    keptViews.set(id, record);
    trimKept();

    return save ? saveToDevice(record) : undefined;
}

/** Finish only a first view this connection asked for, against the exact base it named. */
function takeRequested(data, seq, shown = undefined) {
    const id = data.conversation.id;
    const requested = requestedViews.get(id);

    if (!onDevice() || requested?.seq !== seq || (!data.full && !requested.full)) {
        return;
    }

    if (shown === undefined && data.orderFrom !== undefined && !goesOn(requested.view, data)) {
        finishRequest(id);

        return;
    }

    requested.full = true;
    requested.view = shown ?? mergeView(requested.view, data, false);

    if (keepable(requested.view)) {
        if (shown === undefined) {
            void keepBackground(requested.view, keptViews.get(id) ?? requested.previous);
        }

        finishRequest(id);
    }
}

function applyView(data) {
    const id = data.conversation.id;

    if (!shownVisit() || id !== store.state.conversationId) {
        // The first view, or its whole entries after the initial light batch, can arrive off screen.
        takeRequested(data, heardSwitch);

        return;
    }

    // A view that goes on from what this tab kept must go on from what it has. If it does not, which should not happen,
    // the session opens again from the start.
    if (data.orderFrom !== undefined && !goesOn(store.state.view, data)) {
        keptViews.delete(data.conversation.id);
        dropFromDevice(data.conversation.id);
        store.set({ view: emptyView() });
        connect();

        return;
    }

    if (data.full) {
        synced = data.conversation.id;
    }

    // A delta without an inbox says nothing new about the queue.
    if (data.inbox !== undefined || data.full) {
        reconcileQueued(data.conversation.id, data.inbox ?? []);
    }

    // A session held for its changes (`holdsFor`) shows with them.
    const patch = viewWithTabPlace(store.state, data);

    takeRequested(data, heardSwitch, patch.view);
    store.set({ ...patch, missing: null, holding: null });
}

/**
 * PiP's conversation, for its panel (`pip.js`): the same view, from a view of its own beside the session's. It names
 * nothing kept, so only an update goes on from its order; one that does not fit opens the panel's view again.
 */
function applyPipView(data) {
    // A new connection opens the panel's view again (`pip.js`), with all of its order.
    if (data.orderFrom !== undefined && !goesOn(store.state.pipView, data)) {
        store.set({ pipView: emptyView() });
        connect();

        return;
    }

    store.set((state) => ({ pipView: mergeView(state.pipView, data) }));
}

/**
 * A view after an update from the server. A full view of the same build keeps earlier loaded entries. After a build
 * change the new projection is authoritative: reuse an entry only if the server sent it again with the same content.
 */
function mergeView(current, data, repairLive = true) {
    const same = current.conversation?.id === data.conversation.id;
    const base = data.full || !same ? emptyView() : current;
    const build = store.state.server?.build;
    const refreshed = data.full && same && data.orderFrom === undefined && current.build !== build;

    // Nothing came after what this tab kept (`have`): the same order and Map, as for an update that brings none.
    const nothingNew =
        data.full &&
        same &&
        data.orderFrom === current.order.length &&
        data.order.length === 0 &&
        data.entries.length === 0;
    // Most updates while Pi writes bring no entries: the same Map then, so what is built from it (the transcript's rows)
    // is not built again for each of them.
    const unchanged =
        nothingNew || (!data.full && same && data.entries.length === 0 && !data.order);
    let entries = unchanged
        ? current.entries
        : new Map(data.full && same && !refreshed ? current.entries : base.entries);

    // A light one held from before (the tab left before the whole one came) goes: past the newest rows, the server
    // counts it as sent, so only `loadEarlier` brings it whole, and it asks for what is missing.
    if (data.full && same && !unchanged) {
        for (const [id, entry] of entries) {
            if (entry.partial) {
                entries.delete(id);
            }
        }
    }

    for (const entry of data.entries) {
        // A light one (`partial`) does not replace the whole one this tab has, as after a reconnect: it is sent whole
        // again right after.
        const had = entries.get(entry.id);

        if (entry.partial && had !== undefined && !had.partial) {
            continue;
        }

        entries.set(
            entry.id,
            data.full && same ? kept(current.entries.get(entry.id), entry) : entry,
        );
    }

    // Only the end of the order comes after what this tab kept (`have`): it goes on from `orderFrom`.
    let order = nothingNew
        ? current.order
        : data.order === undefined
          ? base.order
          : data.orderFrom === undefined
            ? data.order
            : current.order.slice(0, data.orderFrom).concat(data.order);

    if (data.order && !nothingNew) {
        const keep = new Set(order);

        for (const id of entries.keys()) {
            if (!keep.has(id)) {
                entries.delete(id);
            }
        }
    }

    if (data.full && same) {
        order = kept(current.order, order);

        if (
            entries.size === current.entries.size &&
            [...entries].every(([id, entry]) => current.entries.get(id) === entry)
        ) {
            entries = current.entries;
        }
    }

    return {
        ...base,
        conversation: data.conversation,
        entries,
        order,
        build: data.full ? build : base.build,
        live: mergeLive(base.live, data.live, repairLive),
        agent: data.agent,
        stats: data.stats,
        clients: data.clients,
        viewers: data.viewers,
        approvals: data.approvals,
        // The server sends these again only when they change: a missing one keeps its last value.
        inbox: data.inbox ?? base.inbox,
        taken: data.taken ?? base.taken,
        artifacts: data.artifacts ?? base.artifacts,
        artifactsEnded: data.artifactsEnded ?? base.artifactsEnded,
        surfaces: mergeSurfaces(base.surfaces, data),
        subagents: data.subagents ?? base.subagents,
        authors: data.authors ?? base.authors,
        linkedPeers: data.linkedPeers ?? base.linkedPeers,
        reactions: data.reactions ?? base.reactions,
        pins: data.pins ?? base.pins,
        turns: data.turns ?? base.turns,
        decisions: data.decisions ?? base.decisions,
        plan: data.plan ?? base.plan,
        schedules: data.schedules ?? base.schedules,
        // What a Stop held out of the queue: it waits until someone sends it.
        held: data.held ?? base.held,
        // No goal is null, which the server sends too: only a missing field keeps the last value.
        goal: data.goal === undefined ? base.goal : data.goal,
        // The session's PR watch, or null: the same.
        watch: data.watch === undefined ? base.watch : data.watch,
        // Why subagents' reports wait (a spend limit), or null when none do: the subagents bar says it.
        subagentsHeld: data.subagentsHeld === undefined ? base.subagentsHeld : data.subagentsHeld,
        // What the folder has checked out: `{ branch }` or `{ detached }`, and null outside a repository.
        branch: data.branch === undefined ? base.branch : data.branch,
    };
}

/**
 * The surfaces after a view: a full one (`base` is empty then) holds them all; an update brings the ones whose revision
 * is new (`surfaces`) and names the ones that left (`surfacesGone`). The same map when nothing changed.
 */
function mergeSurfaces(had, data) {
    const gone = data.surfacesGone ?? [];

    if (data.surfaces === undefined && gone.length === 0) {
        return had;
    }

    const next = { ...had, ...data.surfaces };

    for (const id of gone) {
        delete next[id];
    }

    return next;
}

let reconnecting = false;

/**
 * The live run from an update, whose message may come as what changed (`liveMessage`). One that does not fit what this
 * tab has, which should not happen, keeps the message as it was and connects again for a full view.
 */
function mergeLive(current, live, repair) {
    if (live.generation?.message?.keep === undefined) {
        return live;
    }

    const had = current.generation?.message;
    let message = liveMessage(had, live.generation.message);

    if (message === null) {
        message = had;

        // One batch of events may hold several such updates: connect once.
        if (repair && !reconnecting) {
            reconnecting = true;
            setTimeout(() => {
                reconnecting = false;
                connect();
            });
        }
    }

    return { ...live, generation: { ...live.generation, message } };
}

/** The `moving` marks that a session list has not caught up with yet: it still shows those sessions where they were. */
export function stillMoving(moving, sessions) {
    const next = { ...moving };

    for (const session of sessions) {
        if (next[session.id] === Boolean(session.archived)) {
            delete next[session.id];
        }
    }

    return next;
}

/** Whether two values the server sent as JSON are the same: the same plain values, arrays, and objects, all the way down. */
function sameJson(a, b) {
    if (a === b) {
        return true;
    }

    if (
        typeof a !== "object" ||
        typeof b !== "object" ||
        a === null ||
        b === null ||
        Array.isArray(a) !== Array.isArray(b)
    ) {
        return false;
    }

    const keys = Object.keys(a);

    return (
        keys.length === Object.keys(b).length &&
        keys.every((key) => Object.hasOwn(b, key) && sameJson(a[key], b[key]))
    );
}

/**
 * What the server sent, or what the store has when it is the same. Each connect sends hello and the lists again, mostly
 * as they were: what did not change keeps its identity, so memos hold and identity checks (`theme.js`) see no change.
 */
const kept = (had, next) => (sameJson(had, next) ? had : next);

/** A list of items with ids, each item kept where it is the same, and the list itself when all are: one session changed draws one row again. */
function keptEach(had, next) {
    if (!Array.isArray(had) || !Array.isArray(next)) {
        return next;
    }

    const byId = new Map(had.map((item) => [item?.id, item]));
    const items = next.map((item) => kept(byId.get(item?.id), item));

    return items.length === had.length && items.every((item, index) => item === had[index])
        ? had
        : items;
}

/** How far the server's clock is ahead of this browser's, from its hellos (`seen.js`); undefined before the first. */
let clockOffset;

export const serverClockOffset = () => clockOffset ?? 0;

/**
 * When this tab asked for the hello its new connection brings first (`fitClock`): the server reads its clock after
 * that. Undefined for a hello the server sends of itself, or after a stream reconnects by itself.
 */
let helloAsked;

/**
 * The server's facts from a hello. Its clock (`now`) is new in each one and is no change to them: the clock goes to
 * `clockOffset`, and the facts keep the clock of the hello that brought them. `asked`: when this tab asked for it.
 */
function keptServer(had, next, asked) {
    if (typeof next?.now === "number") {
        clockOffset = fitClock(clockOffset, next.now, moment(), asked);
    }

    return had && next && sameJson({ ...had, now: 0 }, { ...next, now: 0 }) ? had : next;
}

/** Set only what changed, and nothing when nothing did: data sent again as it was draws nothing again. */
function setChanged(change) {
    const changed = Object.entries(change).filter(([key, value]) => store.state[key] !== value);

    if (changed.length > 0) {
        store.set(Object.fromEntries(changed));
    }
}

/** Who hears extensions' events: `extension-ui.js`, which imports this module and so cannot be imported here. */
const extensionListeners = new Set();

/** Who hears the notifications for an embedder: `embedder.js`, which imports this module. */
const embedderListeners = new Set();

/** Hear the notifications the server sends this page's embedder (`embedder-notify`). */
export function onEmbedderNotify(listener) {
    embedderListeners.add(listener);

    return () => embedderListeners.delete(listener);
}

/** Hear the events extension modules send their browser modules: `{ module, event, data }`. */
export function onExtensionEvent(listener) {
    extensionListeners.add(listener);

    return () => extensionListeners.delete(listener);
}

/** What the server sends, by event name. Both transports deliver the same events. */
const handlers = {
    // Sent again on each connect, mostly as it was: what is the same keeps its identity (`kept`).
    hello: (data, generation) => {
        if (!acceptPerson(data.user, generation)) {
            return;
        }

        const state = store.state;
        // Only a new connection's first hello answers this tab's asking; any later one, the server sent of itself.
        const asked = helloAsked;

        helloAsked = undefined;

        const buildChanged = state.server != null && data.server?.build !== state.server.build;

        // Changed sign-in or rights make the copy unusable. A new build alone makes it stale, not unusable.
        if (state.me && !sameJson(state.me, data.user)) {
            forgetKept();
        }

        tidyDevice(data.user, data.server);

        setChanged({
            me: kept(state.me, data.user),
            users: keptEach(state.users, data.users),
            folderFavorites: kept(state.folderFavorites, data.folderFavorites ?? []),
            runnerFavorites: kept(state.runnerFavorites, data.runnerFavorites ?? {}),
            // Left out while the person has no synced pins.
            pinnedSynced: kept(state.pinnedSynced, data.pinnedSessions ?? null),
            // Linked computers are omitted for people who have access to none.
            runners: kept(state.runners, data.runners ?? []),
            thisServer: kept(state.thisServer, data.thisServer ?? null),
            tasksExpire: data.tasksExpire === true,
            folderRequests: kept(state.folderRequests, data.folderRequests ?? []),
            trustRequests: kept(state.trustRequests, data.trustRequests ?? []),
            folderApprovals: kept(state.folderApprovals, data.folderApprovals ?? []),
            models: kept(state.models, data.models),
            guard: kept(state.guard, data.guard),
            server: keptServer(state.server, data.server, asked),
            // Every theme folder (`theme.js`): an older server lists none.
            themeList: kept(state.themeList, Array.isArray(data.themes) ? data.themes : []),
            // This connection's id, which peek lists name (`peeks.js`). `GET /api/me` answers without one.
            ...(data.connection === undefined ? {} : { streamId: data.connection }),
        });

        // An automatic reconnect may have asked with no snapshot or an older range. On a build change ask once
        // with the view on screen, so its older rows come back in the same batch as the newest ones.
        if (buildChanged && viewStale()) {
            connect();
        }

        void loadProjectChat();
        // The sessions used last, from the device into memory, once the page settles: after a reload they open at once.
        setTimeout(() => void warmFromDevice(), 1500);
    },
    sessions: (list) => {
        const state = store.state;
        const sessions = keptEach(state.sessions, list);

        // A session gone from the list (no longer shared with this person): nothing kept stays, its subagents' views
        // included, and the view shown is not kept when the tab leaves it, though the list may come before the server
        // says it is missing (a reconnect). Rare: only a person's access takes a session out of their list.
        if (sessions !== state.sessions) {
            const listed = new Set(sessions.map((session) => String(session.id)));

            if (state.sessions.some((each) => !listed.has(String(each.id)))) {
                // The views go for every session: a subagent's is not in the list. What a module keeps beside them
                // (`onSessionForgotten`) goes only for the sessions that are not listed, so a session deleted
                // elsewhere does not empty the Files and Changes of the one on screen.
                forgetKept((id) => !listed.has(id));
            }
        }

        // A first list can also rule out the device copy shown after startup, even if the page allowed it earlier.
        const conversation = state.view.conversation;
        const lost = unlisted(conversation, sessions) && !viewSynced(conversation.id);

        if (lost) {
            dropFromDevice(conversation.id);
        }

        setChanged({
            ...(lost ? { view: emptyView(), holding: null } : {}),
            sessions,
            sessionsLoaded: true,
            moving: kept(state.moving, stillMoving(state.moving, sessions)),
        });
    },
    "folder-favorites": (folderFavorites) =>
        setChanged({ folderFavorites: kept(store.state.folderFavorites, folderFavorites) }),
    "runner-favorites": (runnerFavorites) =>
        setChanged({ runnerFavorites: kept(store.state.runnerFavorites, runnerFavorites) }),
    "pinned-sessions": (pinned) =>
        setChanged({ pinnedSynced: kept(store.state.pinnedSynced, pinned) }),
    models: (models) => setChanged({ models: kept(store.state.models, models) }),
    // A theme folder came, went, or changed (`theme.js` loads its new version).
    themes: (themeList) => setChanged({ themeList: kept(store.state.themeList, themeList) }),
    // Every subagent in every session, while this tab shows the subagents board (`subagents-board.js`).
    subagents: (agents) => store.state.board === "subagents" && store.set({ boardAgents: agents }),
    view: applyView,
    // A superseded visit can still finish its first view, without being the current visit on the connection.
    "cached-view": ({ seq, user, build, view, conversationId }) => {
        const me = store.state.me;
        const id = view?.conversation.id ?? conversationId;

        if (requestedViews.get(id)?.seq !== seq) {
            return;
        }

        if (view && me && ownerOf(user) === ownerOf(me) && build === store.state.server?.build) {
            takeRequested(view, seq);
        } else {
            finishRequest(id);
        }
    },
    // A switch on this connection went through (`switchTo`): what comes of a session after it is the new one's.
    switched: (data) => {
        heardSwitch = data.seq;

        if (data.seq === switchSeq) {
            switching = null;
            void loadProjectChat();
            queuePinReads();
        }
    },
    // This person's PiP: its conversation, whether it works, and when it last answered (`pip.js`); null for none.
    // Sent again on each connect, mostly as it was.
    pip: (pip) => setChanged({ ...pipLayout(pip), pip: kept(store.state.pip, pip) }),
    // PiP's conversation, while this tab's PiP panel is open.
    pipview: applyPipView,
    // The owner's usage left of each provider, as its last response said (the server sends it to nobody else).
    usage: (usage) => store.set({ usage }),
    chat: applyChat,
    "project-chat": applyProjectChat,
    "project-chat-access": ({ on }) => {
        const { server } = store.state;

        if (server && server.projectChat !== on) {
            store.set({ server: { ...server, projectChat: on } });
        }

        void loadProjectChat();
    },
    // Chat with one person (`sheets/direct.js`): a new message of mine or to me, and what I have not read.
    direct: applyDirect,
    "direct-unread": (data) => store.set({ directUnread: data }),
    presence: (data) =>
        data.conversationId === store.state.conversationId && store.set({ presence: data.people }),
    notes: (data) =>
        data.conversationId === store.state.conversationId &&
        store.set({ notes: { text: data.text, rev: data.rev, by: data.by, at: data.at } }),
    browser: (data) =>
        data.conversationId === store.state.conversationId && store.set({ browser: data }),
    // Another session as its peek tile shows it (`peeks.js`): kept after it scrolls away, as the tile's last look.
    peek: (data) =>
        store.set((state) => ({ peeks: { ...state.peeks, [data.conversationId]: data } })),
    users: (users) => setChanged({ users: keptEach(store.state.users, users) }),
    // The owner's computers came, went, or changed (`sheets/computers.js`).
    runners: (runners) => store.set({ runners }),
    // This server's people, saved folders, or rules changed (`sheets/computers.js`): the owner's alone.
    "this-server": (thisServer) => store.set({ thisServer }),
    // This server was named, or its name was taken away (`PocketApp.nameServer`): everyone signed in hears.
    "server-name": ({ name }) => {
        const { server } = store.state;

        if (server) {
            const { name: _had, ...rest } = server;

            store.set({ server: name === null ? rest : { ...rest, name } });
        }
    },
    // New folders waiting for an approval came or went (`folder-requests.js`).
    "folder-requests": (folderRequests) => store.set({ folderRequests }),
    // A project began to wait for who is in charge to trust it, or was decided or put away (`trust.js`): everyone
    // hears, those not in charge with an empty list, and a session that waits reads its trust again.
    "trust-requests": (trustRequests) => store.set({ trustRequests }),
    // Approvals kept on the server came, were used, or ended.
    "folder-approvals": (folderApprovals) => store.set({ folderApprovals }),
    // Pi's lessons changed somewhere: a Memory sheet or menu that shows them fetches them again (`sheets/memory.js`).
    memory: () => store.set((state) => ({ memoryRev: (state.memoryRev ?? 0) + 1 })),
    // Not this person's to see (any more), or gone: nothing of it stays in this tab, kept or shown.
    missing: ({ conversationId: id, message }) => {
        const pending = requestedViews.get(id)?.seq === heardSwitch;
        const selected = store.state.conversationId === id;

        if (!pending && !(shownVisit() && selected)) {
            return;
        }

        const gone = String(id);

        keptViews.delete(id);
        dropFromDevice(id);
        sessionForgotten((each) => each === gone);

        if (selected) {
            projectLoad?.controller.abort();
            // A sheet opened over the session (an image, a file) and its older entries are the session's too.
            store.set({
                missing: message,
                holding: null,
                view: emptyView(),
                ...peopleFor(id),
                browser: null,
                history: null,
                sheet: null,
            });
        }

        if (pending) {
            finishRequest(id);
        }
    },
    // An event an extension module sent its browser module (`extension-ui.js`).
    ext: (data) => {
        for (const listener of extensionListeners) {
            listener(data);
        }
    },
    // A notice may link to a conversation, such as a mention elsewhere: tapping it goes there.
    notice: (data) => {
        const id = notify(
            data.level,
            data.message,
            data.link
                ? () =>
                      navigate(data.link.conversationId, {
                          sheet: data.link.sheet ? { type: data.link.sheet } : null,
                      })
                : undefined,
        );

        // A mention's: reading that chat takes it down.
        if (data.link?.sheet === "chat") {
            chatNotices.set(id, data.link.conversationId);
        }
    },
    auth: (data) => handleAuth(data),
    // A notification for the embedder this page runs in, which shows it itself (`web/embedder.js`).
    "embedder-notify": (data) => embedderListeners.forEach((listener) => listener(data)),
    closing: () => store.set({ connection: "closed" }),
    reload: () => {
        // A web file changed on the server. Message, notes, and attachment drafts survive when browser storage works;
        // an open provider sign-in does not.
        setTimeout(() => location.reload(), 150);
    },
};

/**
 * What this code understands of the server's updates, sent with each connection. 2: it keeps the queue when an update
 * leaves it out. 3: it takes the message being written as what changed (`mergeLive`). 4: a full view brings only the
 * entries of the newest rows, and it loads earlier ones as it shows them (`loadEarlier`). 5: those entries come light
 * (`partial`) at first, whole in the update after. 6: it names what it kept of the session it opens (`have`), and takes a
 * view that leaves that out (`orderFrom`). 7: its own queue cards include the full draft for Edit; on a build change
 * it keeps old rows on screen and asks to compare that range with the new projection. The server sends a tab below 3
 * the whole message with each update, and one whose code names none the queue too.
 */
const PROTOCOL = 7;
const TRANSPORT_KEY = "pocket.transport";
const local = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/.test(location.hostname);
/** After an event stream stalls on this address, poll for a day, then try the stream again: one slow start is not forever. */
const POLL_FOR_MS = 24 * 60 * 60_000;

const pollHere = () => {
    const saved = localStorage.getItem(TRANSPORT_KEY) ?? "";

    // Saved before the choice had a time: a choice made now.
    if (saved === "poll") {
        localStorage.setItem(TRANSPORT_KEY, `poll:${Date.now()}`);
    }

    const [mode, at] = (localStorage.getItem(TRANSPORT_KEY) ?? "").split(":");

    return mode === "poll" && Date.now() - Number(at) < POLL_FOR_MS;
};

/**
 * A new stream hears the server's first ping at once. One that hears nothing at all for this long (times the tries in a
 * row) is stuck before it began, as on a half-open connection: it is made again.
 */
const FIRST_DATA_MS = 10_000;

/** Event stream reconnects in a row that the browser gave up on, for the pause before the next one. */
let streamRetries = 0;
/** The server's ping period, from the last stream that heard a ping: a new stream is watched from its start. */
let pingPeriod = 0;
/** Streams in a row on this page that went quiet after a whole first batch and at most one ping (`streamEvents`). */
let quietStreams = 0;

const connected = () => store.state.connection !== "open" && store.set({ connection: "open" });

export function connect() {
    // This connection will request the displayed session itself. Do not leave its one-shot read running too.
    cancelFirstView(firstViewReads.get(store.state.conversationId));
    source?.close();
    // Only the new connection can now supply its first view.
    switchSeq++;
    beginVisits(store.state.conversationId, store.state.view, going);
    store.set({ connection: "connecting", streamId: null });
    source = pollHere() && !local ? pollEvents() : streamEvents(eventsQuery(true));
}

/** Reset reconnect backoff and open a fresh server connection right away. */
export function reconnectNow() {
    if (changingAccount) {
        return;
    }

    if (accountCover !== null) {
        void restoreAccount();

        return;
    }

    streamRetries = 0;
    quietStreams = 0;
    connect();
}

/**
 * What a new connection asks for: this tab, what its code understands, the session it shows now (a switch changes it
 * on the connection it has), and, with `kept`, what it kept of that session.
 */
function eventsQuery(kept) {
    const id = store.state.conversationId;
    const have = kept && id !== null ? haveOf(store.state.view) : null;
    // An embedder that shows notifications itself gets them over this connection (`web/host.js`).
    const embedder = hostCan("notify") ? "&embedder=notify" : "";
    const session = id === null ? "" : `&c=${id}`;
    const resume = have === null ? "" : `&have=${have}`;
    const cache = onDevice() ? "&cache=1" : "";

    return `tab=${encodeURIComponent(TAB)}&p=${PROTOCOL}${session}${resume}${embedder}${cache}`;
}

let accountCover = null;
let accountRequest = null;
let accountRetry;
let accountFailures = 0;

/** Cover a frozen page until the server confirms whose cookie the browser has now. */
function coverAccount() {
    if (accountCover !== null) {
        return;
    }

    accountCover = document.createElement("dialog");
    accountCover.className = "account-cover";
    accountCover.setAttribute("aria-labelledby", "account-check-status");
    accountCover.innerHTML = `<div class="plain">
        <p id="account-check-status" role="status">Checking who is signed in…</p>
        <button type="button">Retry</button>
    </div>`;
    accountCover.addEventListener("cancel", (event) => event.preventDefault());
    accountCover.querySelector("button").addEventListener("click", () => void restoreAccount());
    document.body.append(accountCover);
    accountCover.showModal();
}

async function restoreAccount() {
    // Kept as it left to change accounts (a sign-out goes to "/"), and back: its requests stay refused,
    // and a refusal is no sign-out of the person, so it loads again.
    if (changingAccount) {
        location.reload();

        return;
    }

    clearTimeout(accountRetry);
    accountRequest?.abort();
    coverAccount();
    const request = new AbortController();
    const generation = accountGeneration;
    const timeout = setTimeout(() => request.abort(), 10_000);

    accountRequest = request;

    try {
        const hello = await api("me", undefined, { signal: request.signal });

        if (accountRequest !== request) {
            return;
        }

        if (!hello.user || !acceptPerson(hello.user, generation)) {
            reloadAccount();

            return;
        }

        accountFailures = 0;
        accountCover.close();
        accountCover.remove();
        accountCover = null;
        connect();
    } catch (error) {
        if (accountRequest !== request) {
            return;
        }

        if (generation !== accountGeneration) {
            reloadAccount();

            return;
        }

        if (error.status === 401) {
            personStorage.clear();
            reloadAccount();
        } else {
            accountFailures++;
            accountCover.querySelector("p").textContent =
                accountFailures >= 3
                    ? "The server cannot be reached. Try again."
                    : "Checking who is signed in…";
            accountRetry = setTimeout(
                restoreAccount,
                Math.min(30_000, 1000 * 2 ** Math.min(accountFailures - 1, 5)),
            );
        }
    } finally {
        clearTimeout(timeout);

        if (accountRequest === request) {
            accountRequest = null;
        }
    }
}

// A frozen page must not hold an event stream or show its old account on return. Checking the cookie keeps a
// same-person restore intact, including uploads still held only in memory.
addEventListener("pagehide", (event) => {
    flushTabPlace();
    source?.close();
    source = null;
    clearTimeout(accountRetry);
    accountRequest?.abort();
    accountRequest = null;

    if (event.persisted) {
        coverAccount();
    }
});
addEventListener("pageshow", (event) => {
    if (event.persisted) {
        void restoreAccount();
    }
});

/** Server-sent events: one long response the server writes to as things change. */
function streamEvents(query) {
    const generation = accountGeneration;

    helloAsked = moment();
    const events = new EventSource(`/api/events?${query}`);
    /** The session its address names: a retry by the browser asks for that one again. */
    const { conversationId: named, view } = store.state;
    const turn = going;
    /** The first batch arrived whole: the session's view, or the session list when no session is open. */
    let settled = false;
    const settles = named !== null ? ["view", "missing", "cached-view"] : ["sessions"];
    let heardAt = Date.now();
    let pingMs = pingPeriod;
    let pings = 0;
    let heardAny = false;
    let watchdog;
    const connection = {
        close() {
            clearTimeout(fallback);
            clearTimeout(firstData);
            clearInterval(watchdog);
            events.close();
        },
        /** No error comes when a stream goes half-open or the phone suspended the page: only a missed ping shows it. */
        silent: (missed) => pingMs > 0 && Date.now() - heardAt > pingMs * missed,
    };
    // Some tunnels hold the stream back. A Cloudflare quick tunnel passes it on in 64 KiB blocks and keeps the rest, so
    // a long session's first view can stop partway after its small first events got through. The stream counts as
    // working only once that first batch is whole; otherwise poll instead, and remember that for this address.
    const fallback = local
        ? undefined
        : setTimeout(() => {
              if (settled || source !== connection) {
                  return;
              }

              localStorage.setItem(TRANSPORT_KEY, `poll:${Date.now()}`);
              connect();
          }, 6000);
    // Away from this computer the fallback above polls first; here, or with a fallback that has nothing to do, a
    // stream that never hears its first ping must not leave the tab at "connecting".
    const firstData = setTimeout(
        () => {
            if (heardAny || source !== connection) {
                return;
            }

            streamRetries++;
            connect();
        },
        Math.min(60_000, FIRST_DATA_MS * (streamRetries + 1)),
    );

    // A stream that dies before its first ping (a phone locked within one period) is watched too.
    const watch = () => {
        watchdog = setInterval(() => {
            if (source === connection && connection.silent(2.5)) {
                // A whole first batch, then no ping after the first: the path holds small events back (a tunnel, an
                // older server), so a new stream would go quiet too. Poll instead, as the first-batch fallback does,
                // but only the second time in a row: one can be a healthy path cut off (a network change, a lock).
                if (!local && settled && pings <= 1 && ++quietStreams >= 2) {
                    localStorage.setItem(TRANSPORT_KEY, `poll:${Date.now()}`);
                }

                connect();
            }
        }, pingMs);
    };

    if (pingMs > 0) {
        watch();
    }

    events.addEventListener("ping", (event) => {
        const every = Number(JSON.parse(event.data).every);

        if (every > 0 && every !== pingMs) {
            pingMs = pingPeriod = every;
            clearInterval(watchdog);
            watch();
        }

        pings++;
        heardAny = true;

        if (pings > 1) {
            quietStreams = 0;
        }

        heardAt = Date.now();
    });

    for (const [name, handler] of Object.entries(handlers)) {
        events.addEventListener(name, (event) => {
            heardAt = Date.now();
            heardAny = true;

            if (source !== connection) {
                return;
            }

            const data = JSON.parse(event.data);

            if (settles.includes(name) || (name === "switched" && data.conversationId === null)) {
                settled = true;
            }

            heard(name, data, handler, generation);

            if (name === "hello" && source === connection && sentFor !== going) {
                show();
            }
        });
    }

    events.onopen = () => {
        if (source !== connection) {
            return;
        }

        if (store.state.connection === "closed") {
            // EventSource retried the same URL after an error: this is another connection's first view.
            beginVisits(named, view, turn);
        }

        streamRetries = 0;
        connected();
    };

    events.onerror = async () => {
        if (source !== connection) {
            return;
        }

        store.set({ connection: "closed", streamId: null });

        // Switched on this connection since it opened (`show`): the browser's retry would ask for the session its address
        // names. A new connection names the one shown; it hears a 401 as this one does.
        if (turn !== going) {
            connect();

            return;
        }

        // EventSource retries by itself after a network error; a 401 needs a sign-in instead.
        try {
            await api("me");
        } catch (error) {
            if (error.status === 401) {
                connection.close();
                store.set({ me: null });

                return;
            }
        }

        // It gives up for good when a retry gets an answer other than 200, such as a tunnel's 502 while the server
        // restarts. Start a new stream after a pause that grows with each try.
        if (events.readyState === EventSource.CLOSED && source === connection) {
            // A stream that failed was not held back: no reason to switch this address to polling.
            clearTimeout(fallback);
            streamRetries++;
            setTimeout(
                () => source === connection && connect(),
                Math.min(10_000, 1000 * streamRetries),
            );
        }
    };

    return connection;
}

// ─── Switching sessions on the connection the tab has ─────────────────────────────────────────────────────────────

/** Events about the session a tab shows: while a switch is on its way, those that come are the old session's. */
const SESSION_EVENTS = new Set(["chat", "project-chat", "notes", "presence", "browser"]);
/** The number of the last switch asked, so the server drops one that arrives after a newer one. */
let switchSeq = 0;
/** The switch on its way: its number, until the server's `switched` says it went through. */
let switching = null;
/** The last switch acknowledged on this connection, even if a newer one is already on its way. */
let heardSwitch = 0;
/** Which navigation the last open was for, and which one finished reading the device before it can ask. */
let sentFor = -1;
let readyFor = 0;
let waitingForView;
/** The first views still on their way on this connection, by id, with the exact base that went with the request. */
const requestedViews = new Map();

function requestView(id, seq, view) {
    if (id !== null && onDevice()) {
        requestedViews.set(id, { seq, view, previous: keptRecordFor(view), full: false });
    }
}

function keptRecordFor(view) {
    return view.conversation == null ? undefined : keptRecord(view);
}

function beginVisits(id, view, turn) {
    clearTimeout(waitingForView);
    waitingForView = undefined;
    requestedViews.clear();
    heardSwitch = 0;
    switching = null;
    sentFor = turn;
    requestView(id, 0, view);
}

function finishRequest(id) {
    requestedViews.delete(id);

    if (id === store.state.conversationId && sentFor !== going && waitingForView !== undefined) {
        clearTimeout(waitingForView);
        waitingForView = undefined;
        show();
    }

    queuePinReads();
}

const shownVisit = () => switching === null && sentFor === going;

/** Only requested views can go to the cache; other events of the old visit do not reach its UI. */
function heard(name, data, handler, generation) {
    if (changingAccount || signingOut || (!shownVisit() && SESSION_EVENTS.has(name))) {
        return;
    }

    handler(data, generation);
}

/**
 * Show the session the tab now shows (`conversationId`, null for the list) on the connection it has, rather than a new
 * one: no hello, list, or PiP state comes again, and nobody sees this person leave and come back. A server that cannot
 * (an older one, or no connection open) gets a new connection, as before.
 */
function show() {
    const connection = store.state.streamId;

    if (sentFor === going || readyFor !== going || changingAccount || signingOut) {
        return;
    }

    const { conversationId: id, server } = store.state;

    if (server?.switches !== true || !source || store.state.connection === "closed") {
        connect();

        return;
    }

    if (!connection || store.state.connection !== "open") {
        // The opening stream or first poll can still bring a requested view. Switch on it once it says hello.
        return;
    }

    if (store.state.view.conversation == null && keptViews.has(id)) {
        store.set(keptView(id));
    }

    const view = store.state.view;
    const have = id === null ? null : haveOf(view);

    if (have === null && onDevice() && server.sessionPreview && requestedViews.has(id)) {
        // Returning before the whole first view comes: let the original request finish instead of asking twice.
        waitingForView ??= setTimeout(() => finishRequest(id), FIRST_POLL_MS);

        return;
    }

    const seq = ++switchSeq;

    sentFor = going;
    switching = seq;
    requestView(id, seq, view);
    api("switch", {
        connection,
        c: id,
        have,
        seq,
    }).catch(() => {
        // The connection closed, or the server started again: a new one, which names the session.
        if (switchSeq === seq) {
            connect();
        }
    });
}

/** A first poll waits for its session's first view to be built, which can take long on a large session. */
const FIRST_POLL_MS = 60_000;
/** A poll that hears nothing past its hold, and a margin for a slow link, hangs on a half-open connection. */
const pollStallMs = (hold) => hold * 1.5 + 2000;

async function readJson(response, progress) {
    const reader = response.body.getReader();
    const parts = [];

    for (;;) {
        const { done, value } = await reader.read();

        if (done) {
            break;
        }

        parts.push(value);
        progress();
    }

    return JSON.parse(await new Blob(parts).text());
}

/** Long polling: each request waits for events and returns them; the next one acknowledges what arrived. */
function pollEvents() {
    let session = null;
    let ack = 0;
    /** How long the server holds a poll with nothing to say: it says so in each answer. */
    let hold = 25_000;
    let stopped = false;
    let request = null;
    const connection = {
        close() {
            stopped = true;
            request?.abort();

            if (session) {
                fetch(`/api/poll?session=${session}&close=1`, { keepalive: true }).catch(() => {});
            }
        },
    };

    (async () => {
        let failures = 0;

        while (!stopped) {
            request = new AbortController();
            const asked = moment();
            const { conversationId: named, view } = store.state;
            const turn = going;
            let fresh = false;
            const generation = accountGeneration;
            // A request that hears nothing for too long is given up and asked again: the next one, on a new
            // connection, gets what this one would have brought, as it acknowledges no more.
            let stall;

            const quiet = (ms) => {
                clearTimeout(stall);
                const asking = request;

                stall = setTimeout(() => asking.abort(), ms);
            };

            // Until its headers come, the server may build a whole first view (a session it no longer knows), which a
            // retry would start again: each try in a row waits twice as long.
            quiet(
                (session === null ? FIRST_POLL_MS : pollStallMs(hold)) * 2 ** Math.min(failures, 4),
            );

            try {
                // A poll the server no longer knows (it started again, or this tab fell far behind) attaches afresh: it
                // names the session shown now, which a switch may have changed (`show`).
                const response = await fetch(
                    `/api/poll?${eventsQuery(session === null)}${session ? `&session=${session}&ack=${ack}` : ""}`,
                    { signal: request.signal, cache: "no-store" },
                );

                if (response.status === 401) {
                    clearTimeout(stall);
                    stopped = true;
                    store.set({ me: null });

                    return;
                }

                if (!response.ok) {
                    throw new Error(`HTTP ${response.status}`);
                }

                quiet(pollStallMs(hold));
                const data = await readJson(response, () => quiet(pollStallMs(hold)));

                clearTimeout(stall);

                if (stopped || source !== connection) {
                    return;
                }

                if (data.hold > 0) {
                    hold = data.hold;
                }

                if (data.session !== session) {
                    // A new session (first poll, or the server restarted): it starts with hello and a full view. The
                    // server made that session, and read the hello's clock, after this request went out.
                    // Only the first poll named what it kept. A replacement for an expired session did not.
                    beginVisits(named, session === null ? view : emptyView(), turn);
                    session = data.session;
                    ack = 0;
                    helloAsked = asked;
                    switchSeq++;
                    fresh = true;
                }

                failures = 0;
                connected();

                for (const item of data.events) {
                    if (stopped) {
                        return;
                    }

                    if (item.seq <= ack) {
                        continue;
                    }

                    ack = item.seq;

                    if (handlers[item.event]) {
                        heard(item.event, item.data, handlers[item.event], generation);
                    }
                }

                // The tab switched while it was asked: the new session shows the old one, so switch it too.
                if (!stopped && fresh && turn !== going) {
                    show();
                }
            } catch {
                clearTimeout(stall);

                if (stopped) {
                    return;
                }

                failures++;

                if (store.state.connection === "open") {
                    store.set({ connection: "closed" });
                }

                await new Promise((resolve) =>
                    setTimeout(resolve, Math.min(10_000, 1000 * failures)),
                );
            }
        }
    })();

    return connection;
}

/** Sign-ins that ended, or whose dialog was closed here: what the server still says about them shows nothing. */
const endedSignIns = new Set();

/** The dialog of a sign-in (`AuthDialog`), as the server's words about it come. */
function handleAuth(data) {
    if (endedSignIns.has(data.flowId)) {
        return;
    }

    if (data.step === "done") {
        endedSignIns.add(data.flowId);
    }

    store.set((state) => {
        const flow =
            state.auth?.flowId === data.flowId
                ? state.auth
                : {
                      flowId: data.flowId,
                      providerId: data.providerId,
                      // Its id when the server sends no name (one not restarted since an update).
                      providerName: data.providerName ?? data.providerId,
                      events: [],
                      prompt: null,
                      done: null,
                  };

        if (data.step === "prompt") {
            return { auth: { ...flow, prompt: { id: data.promptId, ...data.prompt } } };
        }

        if (data.step === "prompt-closed") {
            return { auth: flow.prompt?.id === data.promptId ? { ...flow, prompt: null } : flow };
        }

        if (data.step === "event") {
            return { auth: { ...flow, events: [...flow.events, data.event] } };
        }

        if (data.step === "done") {
            if (data.ok) {
                notify("info", `Signed in to ${data.providerName ?? data.providerId}.`);
            }

            return { auth: data.ok ? null : { ...flow, prompt: null, done: data } };
        }

        return {};
    });
}

/**
 * A sign-in's question was answered, and the server took the answer. The server's next words may have come first (the
 * next question, or the end, which closes the dialog or shows why it failed): the dialog waits for the provider only
 * while it still shows that sign-in asking that question.
 */
export function signInAnswered(flowId, promptId) {
    store.set((state) =>
        state.auth?.flowId === flowId && state.auth.prompt?.id === promptId
            ? { auth: { ...state.auth, prompt: null } }
            : {},
    );
}

/** A sign-in's dialog was closed: it stays closed, whatever the server still says about that sign-in. */
export function closeSignIn(flowId) {
    endedSignIns.add(flowId);
    store.set((state) => (state.auth?.flowId === flowId ? { auth: null } : {}));
}

/**
 * Go to a conversation (null: the home screen). With `over` (`{ id }`, the route under it), it opens over that route
 * as a board does: the entry keeps it, and the list keeps that session marked open (`openId`) until another route.
 * With `back`, it goes back to the route that one was opened over, keeping what stays open over both (a sheet).
 */
export function navigate(
    conversationId,
    { replace = false, sheet = null, over = null, back = false, family = null } = {},
) {
    const path = family
        ? familyPath(family.scope)
        : conversationId === null
          ? "/"
          : "/s/" + conversationId;
    const fromIndex = !!store.state.family && conversationId !== null;

    // A new route says what it is over; the same route keeps what its entry already says.
    const route =
        location.pathname !== path ||
        store.state.conversationId !== conversationId ||
        store.state.family?.scope !== family?.scope ||
        (!!family && store.state.family?.key !== family.key);

    if (route && back) {
        popRoute(path);
    } else if (route) {
        pushRoute(path, {
            replace,
            state: {
                ...(over === null ? {} : { over }),
                ...(family ? { familyKey: family.key } : {}),
                ...(fromIndex ? { fromIndex: true } : {}),
            },
        });
    }

    // The subagents board and extensions' pages show in the conversation's place: going to one, even the one under it,
    // closes them.
    if (store.state.board || store.state.page) {
        store.set({ board: false, boardAgents: null, page: null });
    }

    if (route || family) {
        store.set({ family, fromIndex, drawer: false });
    }

    // Its row tapped again counts too.
    opened(conversationId);

    if (store.state.conversationId === conversationId && source) {
        holdGuessReads();

        if (route && store.state.over?.id !== over?.id) {
            store.set({ over });
        }

        if (sheet) {
            openSheet(sheet);
        }

        return;
    }

    const turn = ++going;
    const first = claimFirstView(conversationId);

    keepView(store.state.view);
    store.set((state) => ({
        ...(route ? { over } : {}),
        conversationId,
        ...keptView(conversationId),
        ...peopleFor(conversationId),
        ...keptReply(state, conversationId, route ? over : state.over),
        ...layoutPatch(layoutFor(conversationId)),
        browser: null,
        history: null,
        missing: null,
        drawer: false,
        ...sheetChange(sheet, state),
    }));
    void showKept(conversationId, turn, first);
}

export function openFamily(scope, query = "", origin = document.activeElement, filter = "all") {
    scope = String(scope);

    const open = store.state.family?.scope === scope ? store.state.family : null;

    // The index is open: a plain tap on its own link keeps the search it has.
    if (
        open &&
        ((query === "" && filter === "all") || (query === open.query && filter === open.filter))
    ) {
        store.set({ board: false, page: null, drawer: false, sheet: null });

        return;
    }

    const family = newFamilyVisit(scope, query, origin);

    family.filter = filter;

    // A new search takes the open index's place, still over the route it was opened over, so back leaves it once.
    if (open) {
        Object.assign(family, {
            origin: open.origin,
            opener: open.opener,
            sideQuery: open.sideQuery,
            sideTab: open.sideTab,
            drawer: open.drawer,
            sideScroll: open.sideScroll,
        });
    }

    navigate(null, { family, replace: !!open });
}

/**
 * Go up to the session this one belongs to (a subagent's parent). Opened over it, back to its entry, as a swipe back
 * goes; reached another way (the list, a notification), in this route's place. Either way no entry of this route stays
 * above the parent's, for back to open again.
 */
export function navigateUp(conversationId) {
    navigate(
        conversationId,
        routeUnder() === `/s/${conversationId}` ? { back: true } : { replace: true },
    );
}

/** The number of the last session gone to, so a read of the device that comes late does not show an older one. */
let going = 0;

/**
 * Show the session gone to on the connection (`show`): kept in memory, it shows already; otherwise the device may have
 * it, which a moment's read brings, and the server then sends only what came since.
 */
async function showKept(id, turn, first) {
    projectLoad?.controller.abort();
    clearTimeout(waitingForView);
    waitingForView = undefined;
    let timedOut = false;
    let ahead;

    if (first) {
        // Give a read that had a head start time to finish. A stalled read must not hold up the normal room open.
        let timeout;

        ahead = await Promise.race([
            first.done,
            new Promise((resolve) => {
                timeout = setTimeout(() => {
                    timedOut = true;
                    cancelFirstView(first);
                    resolve();
                }, 500);
            }),
        ]);
        clearTimeout(timeout);
    }

    if (turn !== going || sentFor === turn) {
        return;
    }

    if (!timedOut && id !== null && store.state.view.conversation == null && onDevice()) {
        const checked = ahead && first.allowed() ? ahead : keptViews.get(id);
        const found =
            checked === undefined ? await deviceView(id) : keptView(id, store.state, checked);

        if (turn !== going || sentFor === turn) {
            return;
        }

        if (found !== undefined) {
            store.set(found);
        }
    }

    readyFor = turn;
    show();
}

// ─── One-shot first views ──────────────────────────────────────────────────────────────────────────────────────

const firstViewReads = new Map();

function cancelFirstView(read) {
    if (read && firstViewReads.get(read.id) === read) {
        firstViewReads.delete(read.id);
        read.controller.abort();
    }
}

/** One checked first view per id, shared by read-ahead and an open. The room will go on from what it read. */
function readFirstView(id, allowed, pin = false, guess = undefined) {
    const pending = firstViewReads.get(id);

    if (pending) {
        return pending;
    }

    const { me, server } = store.state;
    const build = server.build;
    const owner = ownerOf(me);
    const revision = accessRevision;
    const controller = new AbortController();
    const read = { id, pin, guess, controller, receiving: false, opening: false, wanted: allowed };

    read.allowed = () =>
        !controller.signal.aborted &&
        !changingAccount &&
        !signingOut &&
        (read.guess !== undefined || onDevice()) &&
        accessRevision === revision &&
        store.state.me === me &&
        store.state.server?.build === build &&
        (read.opening ? store.state.conversationId === id : read.wanted());

    const timeout = pin ? undefined : setTimeout(() => cancelFirstView(read), 4000);

    read.done = loadFirstView(read, owner, build).finally(() => {
        clearTimeout(timeout);

        if (firstViewReads.get(id) === read) {
            firstViewReads.delete(id);
        }

        queuePinReads();
    });
    firstViewReads.set(id, read);

    return read;
}

async function loadFirstView(read, owner, build) {
    const { id, pin, guess, allowed, controller } = read;
    const { signal } = controller;

    if (!allowed()) {
        return;
    }

    // The device warm-up already reads disk copies. A guess must not start a large IndexedDB copy in a tap's time.
    const found = guess === undefined ? await readDevice(id, false) : undefined;

    if (!allowed()) {
        return;
    }

    const diskRecord = usable(found, id) ? found.record : undefined;
    const previous = guess === undefined ? diskRecord : keptViews.get(id);

    if (previous !== undefined) {
        if (guess === undefined && !pin) {
            // A normal open already has a fast copy and its reading place. Do not spend a request on it.
            return;
        }

        if (
            guess !== undefined &&
            (freshAhead(previous, guess.seen, build) || previous.size > AHEAD_LIMIT)
        ) {
            return;
        }
    }

    const base = previous?.view ?? emptyView();
    const have = haveOf(base, id);

    try {
        const reply = await api(
            `c/${id}/first-view${have === null ? "" : `?have=${have}`}`,
            undefined,
            {
                signal,
                priority: "low",
                onHeaders: () => (read.receiving = true),
                ...(guess === undefined
                    ? {}
                    : { maxLength: AHEAD_LIMIT, decode: (work) => inAheadIdle(read, work) }),
            },
        );
        const { user, view } = reply;

        const keep = () => {
            if (
                allowed() &&
                reply.build === build &&
                ownerOf(user) === owner &&
                view.conversation.id === id &&
                !unlisted(view.conversation, store.state.sessions) &&
                (view.orderFrom === undefined || goesOn(base, view))
            ) {
                const merged = mergeView(base, view, false);

                if (keepable(merged)) {
                    if (read.opening) {
                        // A visit can use the base even if it is too large to fit in the kept-view cache.
                        return backgroundRecord(merged, previous, true);
                    }

                    void keepBackground(merged, previous, pin, read.guess);
                }
            }
        };

        return guess === undefined ? keep() : await inAheadIdle(read, keep);
    } catch (error) {
        if (allowed() && error.status === 401 && pin && !read.opening) {
            reloadAccount();
        } else if (allowed() && error.status === 404) {
            // Access changed before the list did. Do not keep a previous copy either.
            keptViews.delete(id);
            dropFromDevice(id);
        }
    } finally {
        if (pin && allowed() && !read.opening) {
            readPins.add(id);
        }
    }
}

/** Take the read before setting the route's store state, which otherwise cancels pin reads. */
function claimFirstView(id) {
    // A guess is a head start only if it is already kept. Do not make a switch wait for its idle work.
    pauseIdleReads();
    const pending = firstViewReads.get(id);
    const first = pending?.allowed() && !keptViews.has(id) ? pending : undefined;

    if (first) {
        first.opening = true;
    }

    clearAim();

    for (const read of firstViewReads.values()) {
        if (read !== first && (read.opening || !read.pin)) {
            cancelFirstView(read);
        }
    }

    return first;
}

// ─── Read when the person points to a session ───────────────────────────────────────────────────────────────────

/** Long enough to pass over rows without asking, but short enough to get ahead of a usual click. */
const HOVER_READ_MS = 80;
let aim;

function clearAim() {
    clearTimeout(aim?.timer);
    aim = undefined;
}

function canReadAhead(id, root) {
    const state = store.state;
    const link = navigator.connection;
    const session = state.sessions.find((each) => each.id === root);

    return (
        pageVisible() &&
        !changingAccount &&
        !signingOut &&
        onDevice() &&
        state.me != null &&
        state.server?.sessionPreview === true &&
        state.server.switches === true &&
        state.sessionsLoaded &&
        state.connection === "open" &&
        state.streamId != null &&
        session != null &&
        !session.runner &&
        !requestedViews.has(id) &&
        navigator.onLine !== false &&
        !link?.saveData &&
        link?.type !== "cellular" &&
        (link?.effectiveType == null || link.effectiveType === "4g")
    );
}

function pointAt(target, id, root, wait) {
    const wanted = () => canReadAhead(id, root);

    if (id === store.state.conversationId || keptViews.has(id) || !wanted()) {
        holdGuessReads();

        return;
    }

    if (aim && aim.target !== target) {
        leaveAim(aim.target, true);
    }

    // A guess for this button already made the same request. Take it out of the idle queue before pausing guesses.
    const pending = firstViewReads.get(id);

    if (pending?.guess !== undefined && pending.allowed()) {
        pending.wanted = wanted;
        pending.guess = undefined;
        pending.runNow?.();
    }

    holdGuessReads();
    clearAim();
    const next = { target, id, timer: undefined };

    const start = () => {
        next.timer = undefined;

        // Do not add another speculative request to a first view already going out (including a pin).
        if (target.isConnected && firstViewReads.size === 0 && !keptViews.has(id) && wanted()) {
            readFirstView(id, wanted);
        }
    };

    aim = next;

    if (wait) {
        next.timer = setTimeout(start, HOVER_READ_MS);
    } else {
        start();
    }
}

function leaveAim(target, finish) {
    if (aim?.target !== target) {
        return;
    }

    const read = firstViewReads.get(aim.id);

    clearAim();

    // Once the server has sent headers, draining the body costs less than another read on click.
    if (
        read &&
        !read.pin &&
        read.guess === undefined &&
        !read.opening &&
        !(finish && read.receiving)
    ) {
        cancelFirstView(read);
    }
}

/** Pointer events for an existing open button. `root` is the listed session for a subagent. */
export function sessionReadEvents(id, { root = id, onPress, enabled } = {}) {
    const plain = (event) =>
        event.isPrimary &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.shiftKey &&
        enabled?.(event.currentTarget) !== false;

    return {
        onPointerEnter: (event) => {
            if (event.pointerType === "mouse" && event.buttons === 0 && plain(event)) {
                pointAt(event.currentTarget, id, root, true);
            }
        },
        onPointerDown: (event) => {
            if (event.button === 0 && plain(event)) {
                pointAt(event.currentTarget, id, root, false);
            }

            onPress?.(event);
        },
        onPointerLeave: (event) => {
            // A touch can leave before its click is delivered. A scroll instead sends pointercancel.
            if (event.isPrimary && event.pointerType === "mouse") {
                leaveAim(event.currentTarget, true);
            }
        },
        onPointerCancel: (event) => {
            if (event.isPrimary) {
                leaveAim(event.currentTarget, false);
            }
        },
    };
}

// ─── First views of likely next sessions ───────────────────────────────────────────────────────────────────────

// Enough to cover a handful of children and replies without reading the whole list. A runner costs four local slots.
const AHEAD_BUDGET = 8;
const RUNNER_COST = 4;
const JUST_FINISHED_MS = 5 * 60_000;
// Bound each guess's reply and merge base. Normal opens and pins have no such limit.
const AHEAD_LIMIT = 512_000;
let aheadPass;
let cancelAheadIdle;
let aheadInputTimer;
let aheadFrame;
let drawnForAhead = -1;

function idleRead() {
    return [...firstViewReads.values()].find((read) => read.guess !== undefined);
}

function pauseIdleReads() {
    cancelAheadIdle?.();
    cancelAheadIdle = undefined;

    if (aheadFrame !== undefined) {
        cancelAnimationFrame(aheadFrame);
        aheadFrame = undefined;
    }

    cancelFirstView(idleRead());
}

/** Pointing to an open button gives that button's own read priority over guesses. */
function holdGuessReads() {
    if (aheadBudget() === 0) {
        return;
    }

    pauseIdleReads();
    clearTimeout(aheadInputTimer);
    aheadInputTimer = setTimeout(() => {
        aheadInputTimer = undefined;
        queuePinReads();
    }, 250);
}

/** Give the completed switch a frame to draw before scheduling background work. */
function waitForAheadPaint(visit) {
    if (aheadFrame === undefined) {
        aheadFrame = requestAnimationFrame(() => {
            aheadFrame = requestAnimationFrame(() => {
                aheadFrame = undefined;

                if (visit === going && viewReadsReady()) {
                    drawnForAhead = visit;
                    queuePinReads();
                }
            });
        });
    }
}

/** Let a piece of read-ahead work start only with time left in the frame. */
export function scheduleAheadIdle(run) {
    if (typeof requestIdleCallback !== "function") {
        const start = () => {
            if (aheadInputTimer === undefined) {
                run();
            } else {
                timer = setTimeout(start, 150);
            }
        };

        let timer = setTimeout(start, 150);

        return () => clearTimeout(timer);
    }

    const start = (deadline) => {
        if (deadline.timeRemaining() >= 5 && aheadInputTimer === undefined) {
            run();
        } else {
            idle = requestIdleCallback(start);
        }
    };

    let idle = requestIdleCallback(start);

    return () => cancelIdleCallback(idle);
}

/** Give separate idle slices to decoding the reply and building the kept record. */
async function inAheadIdle(read, work) {
    const { signal } = read.controller;

    signal.throwIfAborted();

    if (read.guess === undefined) {
        return work();
    }

    return new Promise((resolve, reject) => {
        const run = () => {
            cancel();
            read.runNow = undefined;
            signal.removeEventListener("abort", abort);

            try {
                resolve(work());
            } catch (error) {
                reject(error);
            }
        };

        const cancel = scheduleAheadIdle(run);

        const abort = () => {
            cancel();
            read.runNow = undefined;
            reject(signal.reason);
        };

        read.runNow = run;
        signal.addEventListener("abort", abort, { once: true });
    });
}

function aheadBudget() {
    const connection = navigator.connection;

    if (connection?.saveData || navigator.onLine === false) {
        return 0;
    }

    return connection?.type === "cellular" ||
        ["slow-2g", "2g", "3g"].includes(connection?.effectiveType)
        ? 2
        : AHEAD_BUDGET;
}

const eligibleAhead = (session) => !session.archived && !session.offline;

function aheadAgents(state, parent) {
    return state.missing === null &&
        state.view.conversation?.id === state.conversationId &&
        (parent === undefined || eligibleAhead(parent))
        ? state.view.subagents
        : [];
}

/** Read from the server's list and the current room's subagent list, never from a saved id alone. */
function nextAhead(state, pass, remaining, build) {
    const open = state.conversationId;
    const parent = state.sessions.find((session) => session.id === open);
    const children = [];
    const unread = [];
    const finished = [];
    const running = [];
    const recent = Date.now() + serverClockOffset() - JUST_FINISHED_MS;

    for (const agent of aheadAgents(state, parent)) {
        if (!agent.hidden) {
            const { conversationId: id, busy, askedAt, answeredAt } = agent;

            children.push({
                id,
                child: true,
                cost: (parent?.runner ?? state.view.conversation?.runner) ? RUNNER_COST : 1,
                seen: seenSession({ updatedAt: askedAt, endedAt: answeredAt, busy }),
            });
        }
    }

    // Not `workspaceOrder` alone, which holds only the sidebar's shortcuts, pins, and roots: a quiet linked session
    // would never be a guess.
    for (const session of sessionOrder(state)) {
        if (!eligibleAhead(session)) {
            continue;
        }

        const choice = {
            id: session.id,
            cost: session.runner ? RUNNER_COST : 1,
            seen: seenSession(session),
        };

        if (open !== null && session.linkedFrom?.id === open) {
            children.push(choice);
        } else if (isUnread(session.id) || sessionUnread(session, state)) {
            unread.push(choice);
        } else if (!session.busy && session.endedAt >= recent) {
            finished.push(choice);
        } else if (session.busy) {
            running.push(choice);
        }
    }

    return [...children, ...unread, ...finished, ...running].find(
        ({ id, cost, seen }) =>
            id !== open &&
            id !== openId(state) &&
            !state.pinned.includes(id) &&
            cost <= remaining &&
            !requestedViews.has(id) &&
            !pass.tried.has(id) &&
            !freshAhead(keptViews.get(id), seen, build),
    );
}

function freshAhead(kept, seen, build) {
    // A kept running session catches up through the ordinary room updates when opened, not through more GETs.
    return (
        kept !== undefined &&
        kept.view.build === build &&
        (seen.busy ||
            (kept.seen?.updatedAt === seen.updatedAt &&
                kept.seen?.endedAt === seen.endedAt &&
                !kept.seen?.busy))
    );
}

/** A new list can fill unused slots in a visit, but cannot refill the budget. */
function queueIdleReads() {
    if (aheadPass?.visit !== going) {
        pauseIdleReads();
        aheadPass = { visit: going, spent: 0, tried: new Set(), emptyFor: [] };
    }

    const reading = idleRead();

    if (reading !== undefined && !reading.allowed()) {
        cancelFirstView(reading);

        return;
    }

    const pass = aheadPass;
    const state = store.state;
    const budget = aheadBudget();
    const inputs = [
        state.sessions,
        state.view.subagents,
        state.unread,
        state.chatReads,
        state.pinned,
        state.over,
        state.missing,
        budget,
    ];

    if (
        aheadInputTimer !== undefined ||
        aim?.timer !== undefined ||
        firstViewReads.size > 0 ||
        cancelAheadIdle !== undefined ||
        // The normal cache sizes the view just left. A guess must only size its own bounded reply.
        trimming !== undefined ||
        pass.spent >= budget ||
        inputs.every((value, i) => value === pass.emptyFor[i])
    ) {
        return;
    }

    if (drawnForAhead !== pass.visit) {
        waitForAheadPaint(pass.visit);

        return;
    }

    cancelAheadIdle = scheduleAheadIdle(() => {
        cancelAheadIdle = undefined;

        if (
            !viewReadsReady() ||
            pass !== aheadPass ||
            pass.visit !== going ||
            firstViewReads.size > 0
        ) {
            return;
        }

        const current = store.state;
        const build = current.server.build;
        const choice = nextAhead(current, pass, aheadBudget() - pass.spent, build);

        if (choice === undefined) {
            pass.emptyFor = inputs;

            return;
        }

        const { id, cost, child } = choice;

        pass.tried.add(id);
        pass.spent += cost;

        readFirstView(
            id,
            () => {
                const latest = store.state;

                return (
                    viewReadsReady() &&
                    pass === aheadPass &&
                    pass.visit === going &&
                    pass.spent <= aheadBudget() &&
                    id !== openId(latest) &&
                    id !== latest.conversationId &&
                    !requestedViews.has(id) &&
                    !latest.pinned.includes(id) &&
                    (child
                        ? aheadAgents(
                              latest,
                              latest.sessions.find(
                                  (session) => session.id === latest.conversationId,
                              ),
                          ).some((agent) => agent.conversationId === id && !agent.hidden)
                        : latest.sessions.some(
                              (session) => session.id === id && eligibleAhead(session),
                          ))
                );
            },
            false,
            choice,
        );
    });
}

// ─── First views of pinned sessions ────────────────────────────────────────────────────────────────────────────

const PIN_READS = 2;
const readPins = new Set();
let pinOwner = null;
let pinReadTimer;

function pausePinReads() {
    clearTimeout(pinReadTimer);
    pinReadTimer = undefined;

    for (const read of firstViewReads.values()) {
        if (read.pin && !read.opening) {
            cancelFirstView(read);
        }
    }
}

function stopFirstViewReads() {
    pausePinReads();
    pauseIdleReads();
    clearTimeout(aheadInputTimer);
    aheadInputTimer = undefined;
    aheadPass = undefined;
    clearAim();

    for (const read of firstViewReads.values()) {
        cancelFirstView(read);
    }
}

function viewReadsReady() {
    const { me, server, sessionsLoaded, pinned, connection, streamId, conversationId, missing } =
        store.state;

    return (
        pageVisible() &&
        !changingAccount &&
        !signingOut &&
        !deviceCacheStopped &&
        me != null &&
        server?.sessionPreview === true &&
        typeof server.build === "string" &&
        sessionsLoaded &&
        Array.isArray(pinned) &&
        connection === "open" &&
        streamId != null &&
        shownVisit() &&
        (conversationId === null ||
            missing !== null ||
            (viewSynced(conversationId) && !requestedViews.has(conversationId)))
    );
}

/**
 * Read active pins in pin order, including linked sessions outside the shortcuts, once per person and build: two at
 * a time. Only the idle time left over from them goes to guesses.
 */
function queuePinReads() {
    if (!viewReadsReady()) {
        pausePinReads();
        pauseIdleReads();

        return;
    }

    if (!onDevice()) {
        queueIdleReads();

        return;
    }

    const state = store.state;
    const owner = ownerOf(state.me);
    const build = state.server.build;
    const key = `${owner}:${build}`;

    if (pinOwner !== key) {
        pausePinReads();
        pauseIdleReads();
        aheadPass = undefined;
        pinOwner = key;
        readPins.clear();
    }

    // Use the list on screen. When pin syncing is on, theme.js updates it from hello and from pinned-sessions.
    const pinned = new Set(state.pinned);
    const pins = new Set(
        sessionOrder(state)
            .filter(({ id }) => pinned.has(id))
            .map(({ id }) => id),
    );

    for (const read of firstViewReads.values()) {
        if (read.pin && !read.opening && (!pins.has(read.id) || read.id === state.conversationId)) {
            cancelFirstView(read);
        }
    }

    for (const id of readPins) {
        if (!pins.has(id)) {
            readPins.delete(id);
        }
    }

    // The room already refreshed this pin; it saves through the same device cache.
    if (pins.has(state.conversationId)) {
        readPins.add(state.conversationId);
    }

    const next = [...pins].filter(
        (id) => !readPins.has(id) && !firstViewReads.has(id) && !requestedViews.has(id),
    );
    const active = [...firstViewReads.values()];

    if (next.length === 0 && pinReadTimer === undefined && !active.some((read) => read.pin)) {
        queueIdleReads();

        return;
    }

    pauseIdleReads();
    const pointing = () =>
        [...firstViewReads.values()].some((read) => !read.pin && read.guess === undefined);

    if (
        !pointing() &&
        firstViewReads.size < PIN_READS &&
        next.length > 0 &&
        pinReadTimer === undefined
    ) {
        // Let the foreground draw first. A new navigation, a hidden tab, or a different account cancels the batch.
        pinReadTimer = setTimeout(() => {
            pinReadTimer = undefined;

            if (pointing()) {
                return;
            }

            for (const id of next.slice(0, PIN_READS - firstViewReads.size)) {
                const allowed = () => {
                    const now = store.state;

                    return (
                        onDevice() &&
                        viewReadsReady() &&
                        id !== now.conversationId &&
                        !requestedViews.has(id) &&
                        now.server.build === build &&
                        ownerOf(now.me) === owner &&
                        now.pinned.includes(id) &&
                        now.sessions.some((session) => session.id === id && !session.archived)
                    );
                };

                if (allowed()) {
                    readFirstView(id, allowed, true);
                }
            }
        }, 50);
    }
}

store.subscribe(queuePinReads);
navigator.connection?.addEventListener?.("change", queuePinReads);
onPageVisibility(() => {
    if (!pageVisible()) {
        clearAim();

        for (const read of firstViewReads.values()) {
            if (!read.opening) {
                cancelFirstView(read);
            }
        }
    }

    queuePinReads();
});

// Back or forward to another route. Back that only closes a layer (a sheet, a panel) is back.js's.
onRoute(() => {
    const id = routeConversation();
    const previous = store.state.family;
    const scope = /^\/s\/index\/([^/]+)$/.exec(location.pathname)?.[1];
    const family = scope && previous?.scope === scope ? previous : routeFamily();
    const returning = previous && previous !== family && previous.origin === location.pathname;

    if (family !== previous || store.state.fromIndex !== (routeState("fromIndex") === true)) {
        store.set({
            family,
            fromIndex: routeState("fromIndex") === true,
            board: false,
            page: null,
        });
    }

    if (returning) {
        restoreFamilyOpener(previous);
    }

    // The entry says what its route is over: in the same change as the route, so the open mark never jumps between.
    const over = store.state.over?.id === routeOver()?.id ? {} : { over: routeOver() };

    if (id === store.state.conversationId) {
        if ("over" in over) {
            store.set(over);
        }
    } else {
        const turn = ++going;
        const first = claimFirstView(id);

        opened(id);
        keepView(store.state.view);
        store.set({
            ...over,
            conversationId: id,
            ...keptView(id),
            ...peopleFor(id),
            ...keptReply(store.state, id, routeOver()),
            ...layoutPatch(layoutFor(id)),
            browser: null,
            history: null,
            missing: null,
            sheet: null,
            drawer: false,
        });
        void showKept(id, turn, first);
    }

    if (returning && previous.drawer) {
        store.set({ drawer: true, drawerReturn: previous });
    }
});

// A failed `/api/me` leaves this device snapshot on screen; its original provenance follows the next attempt.
let shownEarly = null;

/**
 * The owner's first-start prompt (`sheets/owner-setup.js`) may still open on this page load: at most once, at the first
 * `/api/me`, and not when the address asked for something else to show (`app.js`).
 */
let offerSetup = true;

/** The address asked for a sheet or a panel (`?chat`, `?pip`, a share): the owner's prompt waits for the next load. */
export function skipSetupPrompt() {
    offerSetup = false;
}

export async function start() {
    const generation = accountGeneration;
    const retained = shownEarly;

    try {
        const asked = moment();
        // Read the device while asking who this is, but only if the signed-in page granted this session. Apply
        // the checked copy as soon as the read finishes, even if it was made by another build.
        const id = store.state.conversationId;
        const known = knownFromPage();
        const onDisk = known?.session === id ? readDevice(id) : undefined;
        const answer = api("me");

        // The request may fail before IndexedDB answers; it is handled by the await below.
        void answer.catch(() => {});
        const cached = await onDisk;
        const early = known === null ? undefined : adopt(id, cached, known.user);

        if (early !== undefined) {
            shownEarly = { id, cached };
        }

        store.set(early ?? {});
        // Let App's queued render replace the static boot screen before revealing a checked transcript.
        queueMicrotask(() => document.getElementById("app")?.removeAttribute("hidden"));
        const hello = await answer;

        if (!acceptPerson(hello.user, generation)) {
            return;
        }

        store.set({
            me: hello.user,
            users: hello.users,
            models: hello.models,
            guard: hello.guard,
            server: keptServer(store.state.server, hello.server, asked),
            themeList: Array.isArray(hello.themes) ? hello.themes : [],
        });
        store.set(layoutPatch(firstLayout()));

        if (generation !== accountGeneration || changingAccount) {
            reloadAccount();

            return;
        }

        // Recheck the original record, including its owner, against `/api/me`. A changed sign-in, rights, or device-cache
        // policy must remove the early view, and must not keep it for a later switch, including on retry.
        const shown = early !== undefined ? { id, cached } : retained;

        if (
            shown !== null &&
            store.state.view.conversation?.id === shown.id &&
            !usable(shown.cached, shown.id)
        ) {
            forgetKept();
            store.set({
                view: emptyView(),
                transcriptFrom: null,
                transcriptPlace: null,
                holding: null,
            });
        } else if (store.state.view.conversation == null) {
            const found = adopt(id, cached);

            if (found !== undefined) {
                store.set(found);
            }
        }

        // Over nothing else: a sheet opened meanwhile is what the person wants now, and the prompt comes next load.
        if (offerSetup && hello.user.setup === true && !store.state.sheet) {
            openSheet({ type: "owner-setup" });
        }

        offerSetup = false;
        shownEarly = null;
        connect();
    } catch (error) {
        if (generation !== accountGeneration || changingAccount) {
            reloadAccount();

            return;
        }

        if (error.status === 401) {
            personStorage.clear();
        }

        store.set({ me: error.status === 401 ? null : undefined });
        queueMicrotask(() => document.getElementById("app")?.removeAttribute("hidden"));

        if (error.status !== 401) {
            notify("error", `Server unreachable: ${error.message}`);
            setTimeout(start, 3000);
        }
    }
}

// ─── Commands ───────────────────────────────────────────────────────────

const current = () => store.state.conversationId;

/** A card's button can act only on a row still in the current view. */
function isCurrentQueued(id, item) {
    const { view } = store.state;

    return (
        item !== undefined &&
        !changingAccount &&
        !signingOut &&
        current() === id &&
        view.conversation?.id === id &&
        view.inbox.includes(item)
    );
}

// The view owns the queue. A tab can draw over a row, but it cannot add one or write the view.
// Wait for both the reply and the server's change to that row, but do not wait forever for either.
const QUEUE_ACTION_MS = 10_000;
const queueActions = new Map();

function queuedAction(item) {
    const action = queueActions.get(item.id);

    return action?.conversation === current() ? action : undefined;
}

export function queuedChange(item) {
    const action = queuedAction(item);

    return action?.item === item ? action.change : undefined;
}

export const queuedBusy = (item) => queuedAction(item) !== undefined;

function endQueueAction(action) {
    if (queueActions.get(action.item.id) === action) {
        clearTimeout(action.timer);
        queueActions.delete(action.item.id);
    }
}

/** A changed or missing row wins for good, even if a later inbox looks like the one we acted on. */
function reconcileQueued(conversation, inbox) {
    for (const action of queueActions.values()) {
        if (action.conversation !== conversation || action.change === undefined) {
            continue;
        }

        const row = inbox.find((item) => item.id === action.item.id);

        if (sameJson(action.item, row)) {
            // An unrelated change or a reorder did not change this row.
            action.item = row;
        } else {
            action.change = undefined;

            if (action.answered) {
                endQueueAction(action);
            }
        }
    }
}

/** If the view did not settle the question, ask for a full one of the session still on screen. */
function refreshQueue(action) {
    if (
        action.change !== undefined &&
        action.conversation === current() &&
        !changingAccount &&
        !signingOut
    ) {
        connect();
    }
}

async function actOnQueued(item, change, request) {
    const id = current();

    if (!isCurrentQueued(id, item) || queuedBusy(item)) {
        return;
    }

    const controller = new AbortController();
    const { signal } = controller;
    const action = {
        conversation: id,
        item,
        change,
        answered: false,
        timer: setTimeout(() => {
            endQueueAction(action);
            controller.abort(new Error("No reply to the queue action. Check the queue."));
            refreshQueue(action);
            store.set({});
        }, QUEUE_ACTION_MS),
    };

    queueActions.set(item.id, action);
    store.set({});

    try {
        const result = await request(id, item.id, signal);

        signal.throwIfAborted();
        action.answered = true;

        if (action.change === undefined) {
            endQueueAction(action);
        } else if (change.hideOnSuccess) {
            action.change = { hidden: true };
        }

        return result;
    } catch (error) {
        endQueueAction(action);

        // A conflict can mean the row is out of date. An unclear reply does not say whether the server acted.
        if (
            !signal.aborted &&
            (error.status === undefined ||
                error.status === 0 ||
                error.status === 409 ||
                error.status >= 500)
        ) {
            refreshQueue(action);
        }

        throw signal.aborted ? signal.reason : error;
    } finally {
        store.set({});
    }
}

/**
 * A send's answer, which names what the send made (`key`). One that does not was not the server's, or was cut short:
 * an error with no status, as for no answer, since what came of the send is not known.
 */
const answered = (key) => (answer) => {
    if (answer?.[key] === undefined) {
        throw new ApiError(undefined, "The answer could not be read. Send it again: it goes once.");
    }

    return answer;
};

export const actions = {
    /**
     * Send `text` to the open session at once, for a button that sends words of its own (Continue and Retry under a
     * turn that stopped). The message box keeps its words until its send goes through `outbox.js` or moves to a card.
     * `inlineFiles`: the files the message mentions with @ go along with it.
     */
    submit: (text, attachments, mode, inlineFiles = false, requestId = uid()) =>
        actions.submitTo(current(), text, attachments, mode, inlineFiles, requestId),
    /** `submit` to conversation `id`. A send card names its person on every try, as the outbox does. */
    submitTo: (id, text, attachments, mode, inlineFiles, requestId, person) =>
        api(`c/${id}/submit`, {
            text,
            attachments,
            mode,
            requestId,
            ...(person === undefined ? {} : { person }),
            ...(inlineFiles ? { inlineFiles } : {}),
        }).then(answered("submissionId")),
    continueTurn: () =>
        api(`c/${current()}/continue`, { requestId: uid() }).then(answered("submissionId")),
    /** Run a command in the session's folder (`!`); `context: false` keeps it from Pi (`!!`). */
    shell: (command, context, requestId = uid()) =>
        api(`c/${current()}/shell`, { command, context, requestId }).then(answered("taskId")),
    stopShell: (taskId) => api(`c/${current()}/shell/${taskId}/stop`, {}),
    /** Run an extension's command; sending the same request id again finds the first run. */
    extensionCommand: (commandId, args, requestId = uid()) =>
        api(`c/${current()}/extension-commands`, { commandId, args, requestId }).then(
            answered("taskId"),
        ),
    /** A file or folder for the viewer. */
    view: (path) => api(`c/${current()}/view?path=${encodeURIComponent(path)}`),
    /** What changed in the session's folder: git's uncommitted changes, and Pi's edits. */
    changes: (id = current()) => api(`c/${id}/changes`),
    branches: () => api(`c/${current()}/branches`),
    switchBranch: (target) => api(`c/${current()}/branch`, target),
    /** Undo the uncommitted changes to one file. */
    revert: (path) => api(`c/${current()}/changes/revert`, { path }),
    abort: () => api(`c/${current()}/abort`, {}),
    /** Send the request of a run that waits for its provider's limit now, not at its time. */
    retryLimit: (id = current()) => api(`c/${id}/limit/retry`, {}),
    chat: (text, quote) =>
        api(`c/${current()}/chat`, {
            text,
            requestId: uid(),
            ...(quote ? { quote: { entryId: quote.entryId } } : {}),
        }),
    projectChat: (id, text) => api(`sessions/${id}/project-chat`, { text, requestId: uid() }),
    /** Write to `person` in the chat between the two of us. */
    direct: (person, text) =>
        api(`users/${encodeURIComponent(person)}/chat`, { text, requestId: uid() }),
    /**
     * Load the chat with `person`: what the server has replaces what this tab had, with the messages that came as events
     * while it was asked, which the answer may not have. Only the newest load of a chat counts: true once its thread is
     * the one kept, false for a load that a newer one overtook.
     */
    loadDirect: async (person) => {
        const since = [];

        directLoads.set(person, since);

        try {
            const { messages } = await api(`users/${encodeURIComponent(person)}/chat`);

            if (directLoads.get(person) !== since) {
                return false;
            }

            const known = new Set(messages.map((message) => message.id));
            const thread = [...messages];

            for (const message of since) {
                if (!known.has(message.id)) {
                    known.add(message.id);
                    thread.push(message);
                }
            }

            // The server keeps the newest 1000 of a thread, and so does this tab.
            store.set((state) => ({
                directs: { ...state.directs, [person]: thread.slice(-1000) },
            }));

            return true;
        } finally {
            if (directLoads.get(person) === since) {
                directLoads.delete(person);
            }
        }
    },
    /** Everything `person` wrote to me counts as read, on every device. */
    readDirect: (person) => api(`users/${encodeURIComponent(person)}/chat/read`, {}),
    react: (entryId, emoji) => api(`c/${current()}/react`, { entryId, emoji }),
    pin: (target) => api(`c/${current()}/pin`, target),
    saveNotes: (text, rev) => api(`c/${current()}/notes`, { text, rev }),
    turns: (action, to) => api(`c/${current()}/turns`, { action, ...(to ? { to } : {}) }),
    setAccess: (userId, patch) => api(`users/${encodeURIComponent(userId)}`, patch),
    withdraw: (item) =>
        actOnQueued(
            item,
            { label: "Withdrawing...", hideOnSuccess: true },
            async (id, submissionId, signal) => {
                const answer = await api(`c/${id}/withdraw`, { submissionId }, { signal });
                const result = answer?.result;

                // True: the server withdrew it. Nothing comes back when the card was busy or no longer there.
                if (result === "aborted") {
                    return true;
                }

                if (result === "already_placed" || result === "settled" || result === "not_found") {
                    throw new ApiError(409, "That message is no longer waiting.");
                }

                throw new ApiError(
                    undefined,
                    "The server did not confirm the withdrawal. Check the queue.",
                );
            },
        ),
    /** Move one's own queued message to "steer" or "followUp", or send it now with "interrupt". */
    move: (itemOrId, mode) =>
        actOnQueued(
            typeof itemOrId === "object"
                ? itemOrId
                : store.state.view.inbox.find((item) => item.id === itemOrId),
            mode === "interrupt" ? { sending: true } : { mode },
            async (id, submissionId, signal) => {
                const result = await api(`c/${id}/move`, { submissionId, mode }, { signal });

                if (result?.ok !== true) {
                    throw new ApiError(
                        undefined,
                        "The server did not confirm the move. Check the queue.",
                    );
                }

                return result;
            },
        ),
    editQueued: (item) =>
        actOnQueued(
            item,
            { hidden: item.draft !== undefined, label: "Taking back...", hideOnSuccess: true },
            async (id, submissionId, signal) => {
                const back = await api(`c/${id}/edit-queued`, { submissionId }, { signal });

                if (typeof back?.text !== "string" || !Array.isArray(back.attachments)) {
                    throw new ApiError(
                        undefined,
                        "The server did not return the message. Check the queue.",
                    );
                }

                return back;
            },
        ),
    /** What a Stop held: send them all, or drop one or take it back into the box, by its key. */
    sendHeld: () => api(`c/${current()}/held`, { action: "send" }),
    dropHeld: (key) => api(`c/${current()}/held`, { action: "drop", key }),
    editHeld: (key, id = current()) => api(`c/${id}/held`, { action: "edit", key }),
    configure: (change) => api(`c/${current()}/configure`, change),
    /** The owner's model and thinking level for new sessions, `{ provider, modelId, thinkingLevel }`; null clears it. */
    setDefaultModel: (choice) => api("settings", { defaultModel: choice }),
    compact: (instructions) => api(`c/${current()}/compact`, { instructions }),
    reset: (note) => api(`c/${current()}/reset`, { note }),
    setInstructions: (text) => api(`c/${current()}/instructions`, { text }),
    /**
     * A new session with this one's history through `entryId`; `place`, where it runs and with which model
     * (`commands.ts` `CopyPlaceRequest`), absent: as this one does.
     */
    fork: (entryId, { worktree = false, place } = {}, signal) =>
        api(
            `c/${current()}/fork`,
            {
                entryId,
                ...(worktree ? { worktree } : {}),
                ...(place ? { place } : {}),
            },
            { signal },
        ),
    /** A new session with all of session `id`'s history, run as `place` says. */
    forkSession: (id, place, signal) => api(`c/${id}/fork`, place ? { place } : {}, { signal }),
    /** Open a copy without the last message; archive this session and return the message as a draft. */
    undo: (entryId) => api(`sessions/${current()}/undo`, { entryId }),
    /**
     * Send a message to Pi again in a fork that ends just before it: `{ text }` edits it, `{ model }` picks another
     * model, `{ place }` where it runs and with which model and thinking level.
     */
    resend: (entryId, { place, ...change } = {}, signal) =>
        api(
            `c/${current()}/resend`,
            { entryId, ...change, ...(place ? { place } : {}) },
            { signal },
        ),
    setPlan: (on) => api(`c/${current()}/plan`, { on }),
    setOtherComputers: (id, on) => api(`c/${id}/other-computers`, { on }),
    approvePlan: () => api(`c/${current()}/plan`, { approve: true }),
    prompts: () => api(`c/${current()}/prompts`),
    trust: () => api(`c/${current()}/trust`),
    /** `trust`, `trust-parent`, or `distrust`, as Pi's `/trust` offers them. */
    setTrust: (choice) => api(`c/${current()}/trust`, { choice }),
    /** Tell who is in charge of the session's computer that its project waits for their decision: once for a project. */
    askTrust: () => api(`c/${current()}/trust`, { ask: true }),
    /** Pi's sessions from the terminal on this machine; one of them to look at; and one continued as a new session. */
    piSessions: (query = "", runner) =>
        api(`pi-sessions?${new URLSearchParams({ q: query, ...(runner ? { runner } : {}) })}`),
    piSession: (path, runner, signal) =>
        api(
            `pi-sessions/preview?${new URLSearchParams({ path, ...(runner ? { runner } : {}) })}`,
            undefined,
            { signal },
        ),
    continuePiSession: (path, runner, signal) =>
        api("pi-sessions/continue", { path, ...(runner ? { runner } : {}) }, { signal }),
    /** `when` says when, then what Pi gets: `in 2h check the deploy`. Clock times are this device's. */
    schedule: (when) =>
        api(`c/${current()}/schedules`, {
            when,
            zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        }),
    /** From the Schedules sheet's editor: `{ text, next?, every? }`, when as data. Clock times are this device's. */
    addSchedule: (schedule) =>
        api(`c/${current()}/schedules`, {
            ...schedule,
            zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        }),
    /** The editor's change: it keeps the schedule's time zone unless it gives `zone`, for a new time of day. */
    updateSchedule: (id, schedule) =>
        api(`c/${current()}/schedules/${encodeURIComponent(id)}`, schedule, { method: "PUT" }),
    cancelSchedule: (id) => api(`c/${current()}/schedules/${encodeURIComponent(id)}/cancel`, {}),
    pauseSchedule: (id, paused) =>
        api(`c/${current()}/schedules/${encodeURIComponent(id)}/pause`, { paused }),
    setGoal: (command) => api(`c/${current()}/goal`, { command }),
    removeWorktree: (force) => api(`c/${current()}/worktree`, { remove: true, force }),
    clearGoal: () => api(`c/${current()}/goal`, { clear: true }),
    /** Watch the session's pull request: its branch's, or `pr` (a number or address). */
    watchPr: (pr) => api(`c/${current()}/watch`, pr ? { pr } : {}),
    unwatchPr: () => api(`c/${current()}/watch`, { stop: true }),
    /** Allow or deny a call; an ask (`host.ask`) is allowed with what was typed in its fields. */
    approve: (id, allow, values) =>
        api(`approvals/${encodeURIComponent(id)}`, {
            source: "app",
            allow,
            ...(values ? { values } : {}),
        }),
    /** `worktree`: the session works in a git worktree of its own, made from the folder. */
    createSession: (
        cwd,
        { worktree = false, runner, extraFolders = [], otherComputers } = {},
        signal,
    ) =>
        api(
            "sessions",
            {
                cwd,
                ...(worktree ? { worktree } : {}),
                ...(runner ? { runner } : {}),
                ...(extraFolders.length ? { extraFolders } : {}),
                ...(otherComputers === true ? { otherComputers: true } : {}),
            },
            { signal },
        ),
    updateSession: (id, patch) => api(`sessions/${id}`, patch),
    upload: (file) => api(`c/${current()}/upload?name=${encodeURIComponent(file.name)}`, file),
    fullEntry: (entryId) => api(`c/${current()}/entry/${entryId}`),
    /** Show a path in the server machine's file manager: the owner's only. */
    reveal: (path) => api(`c/${current()}/reveal`, { path }),
    history: (before) => api(`c/${current()}/history?before=${before}`),
    context: (before, query) => api(`c/${current()}/context?before=${before}&${query}`),
};

/**
 * Where the entries this tab has begin in the session's order: a view brings only the newest (protocol 4), and earlier
 * ones come as they are shown (`loadEarlier`). 0 when it has all of them.
 */
export function loadedFrom(view) {
    let at = view.order.length;

    while (at > 0 && view.entries.has(view.order[at - 1])) {
        at--;
    }

    return at;
}

/**
 * Whether the transcript can draw an entry: it is in the unbroken run of entries at the end of the order. An entry kept
 * from before a gap (a reconnect after many new rows, or a compaction) is held but not drawn.
 */
export function isLoaded(view, entryId) {
    const at = view.order.indexOf(entryId);

    return at !== -1 && at >= loadedFrom(view);
}

/** One request for earlier entries at a time, per conversation: its promise, which later callers share. */
let loading = null;

/**
 * Load entries of the active context before the ones this tab has: `rows` rows more (with their turn), back to the entry
 * `from`, or all of them with neither. Resolves once they are in the view; a view of another conversation by then, or a
 * new order without them (a compaction), takes nothing.
 */
export function loadEarlier({ rows, from } = {}) {
    const { view } = store.state;
    const conversationId = view.conversation?.id;
    const start = loadedFrom(view);

    if (conversationId === undefined || start === 0 || viewStale(view)) {
        return Promise.resolve();
    }

    if (from !== undefined && isLoaded(view, from)) {
        return Promise.resolve();
    }

    if (loading?.conversationId === conversationId) {
        // One under way may not reach far enough: then this one asks again for the rest.
        return loading.promise.then(() => loadEarlier({ rows, from }));
    }

    const before = view.order[start];
    const query = from !== undefined ? `from=${from}` : rows !== undefined ? `rows=${rows}` : "";
    const promise = actions
        .context(before, query)
        .then((earlier) =>
            store.set((state) => {
                if (
                    state.view.conversation?.id !== conversationId ||
                    state.view.build !== view.build ||
                    viewStale(state.view) ||
                    !state.view.order.includes(before)
                ) {
                    return {};
                }

                const keep = new Set(state.view.order);
                const entries = new Map();

                for (const entry of earlier) {
                    if (keep.has(entry.id)) {
                        entries.set(entry.id, entry);
                    }
                }

                // What the tab has wins, except a light one (`partial`): the one loaded is whole.
                for (const [id, entry] of state.view.entries) {
                    if (!entry.partial || !entries.has(id)) {
                        entries.set(id, entry);
                    }
                }

                return { view: { ...state.view, entries } };
            }),
        )
        .finally(() => {
            if (loading?.promise === promise) {
                loading = null;
            }
        });

    loading = { conversationId, promise };

    return promise;
}

/** The kinds of entries that show as transcript rows. */
const ROW_KINDS = new Set([
    "user",
    "assistant",
    "compaction",
    "reset",
    "shell",
    "command",
    "note",
    "turnNote",
    "fromPi",
]);

/** Entries that show as transcript rows. Tool results show inside their call's card instead. */
export const isRow = (entry) => ROW_KINDS.has(entry.kind);

/**
 * Show the transcript from this entry down when it is above the rows shown now, as for a jump to a pinned or quoted
 * message. Compares places in the transcript, not ids: after a compaction, the summary comes first with the newest id.
 */
export function revealEntry(entryId) {
    const { view, transcriptFrom } = store.state;

    if (transcriptFrom === null) {
        return;
    }

    const ids = view.order.filter((id) => {
        const entry = view.entries.get(id);

        return entry !== undefined && isRow(entry);
    });
    const at = ids.indexOf(entryId);
    const from = ids.indexOf(transcriptFrom);

    if (at !== -1 && (from === -1 || at < from)) {
        store.set({ transcriptFrom: entryId });
    }
}

// ─── The People panel ──────────────────────────────────────────────────────────────

/** Wide enough for the session list, the conversation, and a panel beside it: where the Browser panel docks too. */
const PEOPLE_DOCK = matchMedia("(min-width: 1100px)");

/**
 * Panels (People, Browser, Files) dock beside the conversation now; narrower, the Browser panel and the Files tile cover
 * the screen, and back closes them. A change re-renders (below).
 */
export const panelsBeside = () => PEOPLE_DOCK.matches;

/** The People panel shows beside the conversation now. */
export function peopleDocked(state = store.state) {
    return (
        state.peopleOpen &&
        PEOPLE_DOCK.matches &&
        Boolean(state.server?.chat) &&
        state.conversationId !== null &&
        !state.missing
    );
}

/**
 * What showing a sheet changes. On wide screens the chat docks beside the conversation instead, as the People panel, and
 * takes the Browser panel's place: both beside the conversation leave it too narrow.
 */
function sheetChange(sheet, state) {
    // Running now and the branches were sheets; they are boards in the conversation's place now, wherever an old caller
    // asks for them.
    if (sheet?.type === "running") {
        return { sheet: null, board: "running", boardAgents: null, page: null };
    }

    if (sheet?.type === "branch") {
        return { sheet: null, ...branchesChange(sheet.query, state) };
    }

    if (sheet?.type !== "chat" || !PEOPLE_DOCK.matches) {
        return { sheet };
    }

    return {
        sheet: null,
        peopleOpen: true,
        browserOpen: false,
        filesOpen: false,
        extPanel: null,
        peopleAsk: {
            tab: sheet.tab ?? null,
            highlight: sheet.highlight ?? null,
            n: state.peopleAsk.n + 1,
        },
    };
}

/**
 * The Files tile shows now: asked for, in a conversation, for someone who can steer, and not in the Browser panel's
 * place (one panel at a time). `App` draws it by this, and `openFile` opens files in it by this.
 */
export function filesShown(state = store.state) {
    // `browserAvailable()` (browser.js), which imports this module.
    const browsing =
        state.browserOpen && state.server?.extensions?.includes("pocket-browser") === true;

    return (
        state.filesOpen &&
        state.conversationId !== null &&
        !state.missing &&
        !isViewer(state.me) &&
        !browsing
    );
}

/** Hide the People panel. Showing it is `openSheet({ type: "chat" })`, which docks it on wide screens. */
export function closePeople() {
    // Its active border goes to the conversation, not nowhere.
    if (document.documentElement.dataset.focus === "people-panel") {
        document.documentElement.dataset.focus = "pane";
    }

    store.set({ peopleOpen: false });
}

let chatLogs = 0;

/** A chat log is on screen, as the People sheet's or panel's Chat tab: call when it shows, and what it returns when it goes. */
export function chatLogShown() {
    chatLogs++;

    return () => {
        chatLogs--;
    };
}

// A window widened with the chat open as a sheet docks it. One narrowed hides the panel until it is wide again.
PEOPLE_DOCK.addEventListener("change", () => {
    const { sheet } = store.state;

    if (PEOPLE_DOCK.matches && sheet?.type === "chat") {
        openSheet(sheet);
    } else {
        store.set({});
    }
});

export function openSheet(sheet) {
    store.set((state) => ({ ...sheetChange(sheet, state), drawer: false }));
}

/** A rail or top-bar trigger starts a new navigation trail. Tapping the open destination closes it. */
export function toggleNavigation(sheet) {
    const current = store.state.sheet;

    if (current?.type === sheet.type && current.section === sheet.section) {
        closeSheet();
    } else {
        openSheet({ ...sheet, navigationRoot: true });
    }
}

/**
 * Put text into the message box in the session's place (after what is there: on a new paragraph, or with `inline`,
 * after a space), and files to attach, and close any sheet so it shows. The box of the conversation in that place
 * then takes it (`takeInsert`), also when it waits for a send. `attachments` are files already uploaded to this
 * session.
 */
export function insertIntoComposer(text, files = [], { inline = false, attachments = [] } = {}) {
    waitingInserts.push({ text, files, inline, attachments, for: store.state.conversationId });
    store.set((state) => ({
        sheet: null,
        composerInsert: { n: (state.composerInsert?.n ?? 0) + 1 },
    }));
}

/**
 * What `insertIntoComposer` put that no box took yet, in order, each for the conversation it was put in (null: put with
 * none open, for the next box that shows).
 */
let waitingInserts = [];

/**
 * Take, once, what `insertIntoComposer` put for `conversationId` that no box took yet: its files, its attachments
 * already uploaded, and its text after `current` (the box's words), or null for none. Null when nothing waits for it.
 * `underQuote`: `current` ends in a quote that is a piece, which inline text goes under: joined to its line, the quote
 * would be plain text.
 */
export function takeInsert(current, conversationId, underQuote = false) {
    const forThis = (insert) => insert.for === conversationId || insert.for === null;
    const mine = waitingInserts.filter(forThis);

    if (mine.length === 0) {
        return null;
    }

    waitingInserts = waitingInserts.filter((insert) => !forThis(insert));
    let text = current;

    for (const insert of mine) {
        if (insert.text !== "") {
            const gap = !insert.inline ? "\n\n" : underQuote && text === current ? "\n" : " ";

            text =
                text.trim() === ""
                    ? insert.text
                    : `${text.replace(/\s+$/, "")}${gap}${insert.text}`;
        }
    }

    return {
        files: mine.flatMap((insert) => insert.files ?? []),
        attachments: mine.flatMap((insert) => insert.attachments ?? []),
        text: mine.some((insert) => insert.text !== "") ? text : null,
    };
}

/**
 * Whether the conversation in the session's place is PiP's (as a board): as its view says, which comes before PiP's id
 * may, after a reload, or as PiP's id says.
 */
export const showsPip = (state = store.state) =>
    state.conversationId !== null &&
    (state.conversationId === state.pip?.id || state.view.conversation?.pip === true);

/** Reply to a passage, with its source if any: on PiP's board, it is PiP's quote. */
export function quoteReply(text, source) {
    const quote = source ? { text, source } : { text };

    store.set((state) =>
        showsPip(state) ? { pipQuote: quote } : { replyQuotes: [...state.replyQuotes, quote] },
    );
}

/**
 * Take away `quote` from the box that holds it, never another one put there meanwhile: dismissed, or as a send takes it.
 * A send holds its quote while it goes, so no box shown again meanwhile offers it twice.
 */
export function dropQuote(quote) {
    if (!quote) {
        return;
    }

    if (store.state.replyQuotes.includes(quote)) {
        store.set((state) => ({ replyQuotes: state.replyQuotes.filter((each) => each !== quote) }));
    } else if (quote === store.state.pipQuote) {
        store.set({ pipQuote: null });
    }
}

/** A send to PiP that did not go gives its quote back, unless another took its place meanwhile. */
export function giveBackQuote(quote) {
    if (quote && store.state.pipQuote === null) {
        store.set({ pipQuote: quote });
    }
}

/**
 * Whether `part` of a message box (a file, the quote) is in `going`, what a send on its way holds. The rule, the same
 * in the session's box and PiP's: a send on its way locks what it sends (its words, files, and quote), which shows as
 * on its way and cannot be changed or removed, by a key, dictation, or a ×. The rest stays free: a file added
 * meanwhile, and in PiP's box, which empties as it sends, the next words.
 */
export const onItsWay = (going, part) => Boolean(part) && going?.includes(part) === true;

/** Open the chat to discuss a transcript message: the next chat message quotes it. */
export function discuss(entryId, text) {
    store.set((state) => ({
        chatQuote: { entryId, text },
        ...sheetChange({ type: "chat" }, state),
        drawer: false,
    }));
}

// Tell the server when this tab is hidden or shown: others see "away", and push notifications only reach hidden tabs. A
// embedder's window hidden in its tray, or minimized, counts as hidden (`pageVisible`).
let lastVisible = null;

function reportVisibility() {
    const visible = pageVisible();

    if (visible === lastVisible || !collab()) {
        return;
    }

    lastVisible = visible;
    api("visibility", { tab: TAB, visible }).catch(() => {});
}

onPageVisibility(reportVisibility);
store.subscribe((state) => {
    // Report again after each (re)connect: the server starts every new connection as visible.
    if (state.connection !== "open") {
        lastVisible = null;
    } else if (lastVisible === null && !pageVisible()) {
        reportVisibility();
    }
});

export function closeSheet() {
    store.set({ sheet: null });
}

/** Show the Running now board in the conversation's place (`running-board.js`), over whatever sheet was open. */
export function openRunning() {
    store.set({ board: "running", boardAgents: null, drawer: false, page: null, sheet: null });
}

function branchesChange(query, state) {
    return {
        board: "branches",
        boardAgents: null,
        page: null,
        branchQuery: { text: query ?? "", n: (state.branchQuery?.n ?? 0) + 1 },
    };
}

/**
 * Show the Branches board in the conversation's place (`branch-board.js`), over whatever sheet was open: searching for
 * `query` when given, also when it already shows.
 */
export function openBranches(query) {
    store.set((state) => ({ ...branchesChange(query, state), drawer: false, sheet: null }));
}

// Per-person, per-conversation drafts survive reloads, including the automatic ones after a live edit.
export const drafts = {
    get: (id) => personStorage.get(`draft.${id ?? "home"}`) ?? "",
    set: (id, text) => personStorage.set(`draft.${id ?? "home"}`, text || null),
};
