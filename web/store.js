// App state, the server connection, and API calls. Components read `store.state` and re-render on `store.subscribe`.
// The state (`store-state.js`) and what works on it live in modules of their own: `api-client.js`, `notices.js`,
// `view-merge.js`, `view-cache.js`, `panel-state.js`, `people-state.js`, `actions.js`, `composer-state.js`, and
// `auth-flow.js`. This module keeps the account, the connection to the server, and the routes, and re-exports the rest:
// every other module imports the store from here. They load in the order imported below, which keeps the order of their
// store subscribers and listeners.
import { onRoute, popRoute, pushRoute, routeState, routeUnder } from "./back.js";
import { hostCan, onPageVisibility, pageVisible } from "./host.js";
import { familyPath, newFamilyVisit, restoreFamilyOpener, routeFamily } from "./family-route.js";
import { moment } from "./clock.js";
import * as disk from "./session-cache.js";
import { clearWidgetCopies } from "./widget-copies.js";
import { personStorage } from "./person-storage.js";
import { notesDrafts } from "./notes-drafts.js";
import { layoutPatch } from "./panel-layout.js";
import {
    emptyView,
    isUnread,
    keptReply,
    openId,
    opened,
    peopleFor,
    routeConversation,
    routeOver,
    sessionReplaced,
    setUnread,
    store,
    TAB,
    TRANSCRIPT_ROWS,
    transport,
    uid,
    workspaceOrder,
    workspaceShortcuts,
    worktreeReleasedOf,
} from "./store-state.js";
import { api, changingAccount, stopRequests } from "./api-client.js";
import { attempt, chatNotices, dismiss, holdNotice, notify } from "./notices.js";
import {
    isLoaded,
    keptEach,
    kept,
    keptServer,
    loadedFrom,
    sameJson,
    serverClockOffset,
    setChanged,
    stillMoving,
} from "./view-merge.js";
import {
    closePeople,
    closeSheet,
    discuss,
    filesShown,
    firstLayout,
    layoutFor,
    minimizeViewer,
    openBranches,
    openSheet,
    panelsBeside,
    peopleDocked,
    pipLayout,
    restoreViewer,
    sheetChange,
    toggleNavigation,
    viewerSheet,
} from "./panel-state.js";
import {
    applyChat,
    canSteer,
    canToggleTurns,
    chatLogShown,
    chatReadStored,
    collab,
    markChatRead,
    scoped,
    sessionUnread,
    setChatReadAt,
    typing,
} from "./people-state.js";
import {
    adopt,
    applyPipView,
    applyView,
    deviceView,
    dropFromDevice,
    flushTabPlace,
    forgetKept,
    haveOf,
    keepView,
    keptView,
    keptViews,
    knownFromPage,
    onDevice,
    onSessionForgotten,
    readDevice,
    saveShown,
    sessionForgotten,
    stopDeviceCache,
    tidyDevice,
    usable,
    viewSynced,
    warmFromDevice,
} from "./view-cache.js";
import { actions, isRow, loadEarlier, revealEntry } from "./actions.js";
import {
    dropQuote,
    drafts,
    forgetInserts,
    giveBackQuote,
    insertIntoComposer,
    onItsWay,
    quoteReply,
    showsPip,
    takeInsert,
} from "./composer-state.js";
import { closeSignIn, handleAuth, signInAnswered } from "./auth-flow.js";
import {
    allowsOwn,
    applyDirect,
    applyProjectChat,
    canInvite,
    canInviteNew,
    canLink,
    canStart,
    declaredRights,
    directShown,
    directUnreadTotal,
    dismissDirectNotices,
    hasRight,
    loadProjectChat,
    managesPeople,
    managesServer,
    managesThisServer,
    markProjectChatRead,
    openComputer,
    otherComputersOffered,
    overridesTurns,
    projectLoad,
    reachesMachine,
    runnersOffered,
    serverInSentence,
    serverTitle,
} from "./people-state.js";
import {
    accessRevision,
    backgroundRecord,
    deviceCacheStopped,
    keepBackground,
    keepable,
    keptRecord,
    noteTabPlace,
    ownerOf,
    renderAccess,
    seenSession,
    takeRequested,
    trimming,
    unlisted,
    viewReadAhead,
    viewStale,
} from "./view-cache.js";
import { queuedBusy, queuedChange } from "./actions.js";
import { goesOn, mergeView } from "./view-merge.js";
import { sessionOrder } from "./store-state.js";

export {
    actions,
    api,
    attempt,
    canSteer,
    canToggleTurns,
    chatLogShown,
    chatReadStored,
    closePeople,
    closeSheet,
    closeSignIn,
    collab,
    discuss,
    dismiss,
    drafts,
    dropQuote,
    filesShown,
    giveBackQuote,
    holdNotice,
    insertIntoComposer,
    isLoaded,
    isRow,
    isUnread,
    loadedFrom,
    loadEarlier,
    markChatRead,
    minimizeViewer,
    notify,
    onItsWay,
    openBranches,
    openId,
    openSheet,
    panelsBeside,
    peopleDocked,
    quoteReply,
    restoreViewer,
    revealEntry,
    scoped,
    serverClockOffset,
    sessionReplaced,
    sessionUnread,
    setChatReadAt,
    setUnread,
    showsPip,
    signInAnswered,
    stillMoving,
    store,
    takeInsert,
    toggleNavigation,
    TRANSCRIPT_ROWS,
    typing,
    uid,
    viewerSheet,
    viewSynced,
    workspaceOrder,
    workspaceShortcuts,
    worktreeReleasedOf,
};

// The modules above reach the connection through `transport`: they cannot import this module.
Object.assign(transport, { connect, reconnectNow });

const PERSON_KEY = "pocket.person";
const SIGNED_OUT_KEY = "pocket.signedOut";
// Also works when this browser blocks localStorage. No saved content travels on this channel.
const accountChannel =
    typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("pocket.account");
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

    stopRequests();
    stopFirstViewReads();
    personStorage.identify(null);
    notesDrafts.clear();
    forgetInserts();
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
    void clearWidgetCopies(person);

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

/** End this browser's sign-in, erase saved local content, and tell the other open tabs. */
export function signOut() {
    return attempt(async () => {
        signingOut = true;
        accountGeneration++;
        // What this browser kept of this person's sessions goes with their sign-in, and nothing saves it again: not a save
        // of this tab still to come, nor one of the other tabs, which hear of it through the storage event.
        stopDeviceCache();
        accountChannel?.postMessage({ stopDeviceCache: true });
        dispatchEvent(new Event("pocket:signedOut"));

        try {
            localStorage.setItem(SIGNED_OUT_KEY, String(Date.now()));
        } catch {
            // Storage refused: the other tabs find out at their next request.
        }

        try {
            await Promise.all([disk.clear().catch(() => {}), clearWidgetCopies()]);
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

addEventListener("storage", (event) => {
    if (event.key === SIGNED_OUT_KEY) {
        stopDeviceCache();
        void clearWidgetCopies();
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

/**
 * When this tab asked for the hello its new connection brings first (`fitClock`): the server reads its clock after
 * that. Undefined for a hello the server sends of itself, or after a stream reconnects by itself.
 */
let helloAsked;
/** Monotonic count of accepted server `hello` snapshots, incremented even when `keptServer` retains identity. */
let helloSeq = 0;

export function helloRevision() {
    return helloSeq;
}

/** Who hears extensions' events: `extension-ui.js`, which imports this module and so cannot be imported here. */
const extensionListeners = new Set();

/** Who hears the events of open widgets: `widget-live.js`, which imports this module. */
let widgetListener = null;

export function onWidget(listener) {
    widgetListener = listener;
}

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

// An update pauses the live-edit watcher. Compare each connection's release with the one that answered `/api/me`
// at boot, not the session cache build (which also changes when extensions change how they present inputs).
let pageVersion;
let releaseTimer;

function refreshForRelease(version) {
    clearTimeout(releaseTimer);
    pageVersion ??= version;

    if (!version || version === pageVersion || !pageVisible()) {
        return;
    }

    const whenIdle = () => {
        const state = store.state;

        // The next connection checks again. Never navigate a disconnected tab to a browser error page.
        if (
            !source ||
            state.connection !== "open" ||
            !state.me ||
            changingAccount ||
            signingOut ||
            !pageVisible()
        ) {
            return;
        }

        // Let the update sheet and its outcome notice finish. On desktop an empty composer gets focus automatically.
        if (
            !navigator.onLine ||
            source.silent?.(1.5) ||
            state.sheet ||
            state.auth ||
            state.pipDraftBusy ||
            state.pipQuote ||
            state.notices.length ||
            document.activeElement?.matches(
                "input, textarea:not(.composer textarea), [contenteditable], iframe",
            ) ||
            document.querySelector(
                ".composer.filled, .composer.sending, .mic-button.listening, .assistant-overlay",
            )
        ) {
            releaseTimer = setTimeout(whenIdle, 1000);

            return;
        }

        // Even if /api/me and the stream keep reaching different releases, try only once per target in this tab.
        const key = "pocket.reloadedFor";

        try {
            if (sessionStorage.getItem(key) === version) {
                return;
            }

            sessionStorage.setItem(key, version);
        } catch {
            // Without a loop guard, leave the reload to the person.
            return;
        }

        location.reload();
    };

    releaseTimer = setTimeout(whenIdle, 1000);
}

onPageVisibility(() => refreshForRelease(store.state.server?.pocketVersion));

/** What the server sends, by event name. Both transports deliver the same events. */
const handlers = {
    // Sent again on each connect, mostly as it was: what is the same keeps its identity (`kept`).
    hello: (data, generation) => {
        if (!acceptPerson(data.user, generation)) {
            return;
        }

        helloSeq++;
        refreshForRelease(data.server?.pocketVersion);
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
            workspaces: kept(state.workspaces, data.workspaces ?? null),
            widgetLayouts: data.widgetLayouts === true,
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
    workspaces: (workspaces) =>
        setChanged({ workspaces: kept(store.state.workspaces, workspaces) }),
    // Looks at sessions on this person's devices (`seen.js`). Not a session event: it holds while the tab switches.
    seen: (looks) => store.set({ seenRemote: { ...store.state.seenRemote, ...looks } }),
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
    // An event of a widget this tab has open (`widget-live.js`).
    widget: (data) => widgetListener?.(data),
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

    const cover = document.createElement("dialog");

    accountCover = cover;
    cover.className = "account-cover";
    cover.setAttribute("aria-labelledby", "account-check-status");
    cover.innerHTML = `<div class="plain">
        <p id="account-check-status" role="status">Checking who is signed in…</p>
        <button type="button">Retry</button>
    </div>`;
    cover.addEventListener("cancel", (event) => event.preventDefault());
    // Escape or Back closes a modal dialog in spite of `cancel` when the page had no user activation since the last
    // time: it opens again while the check goes on.
    cover.addEventListener("close", () => {
        if (accountCover === cover && cover.isConnected) {
            cover.showModal();
        }
    });
    cover.querySelector("button").addEventListener("click", () => void restoreAccount());
    document.documentElement.toggleAttribute("data-account-check", true);
    document.body.append(cover);
    cover.showModal();
}

function uncoverAccount() {
    const cover = accountCover;

    accountCover = null;
    cover?.close();
    cover?.remove();
    document.documentElement.removeAttribute("data-account-check");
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
        uncoverAccount();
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
            await clearWidgetCopies();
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
                    // A replacement poll session can arrive without a change from closed to open.
                    lastVisible = null;
                    ack = 0;
                    helloAsked = asked;
                    switchSeq++;
                    fresh = true;
                }

                // A resumed poll session sends no new hello. The reload timer may have stopped while offline.
                if (failures > 0 && !fresh) {
                    refreshForRelease(store.state.server?.pocketVersion);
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
        historyMeta: null,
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
            historyMeta: null,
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

        helloSeq++;
        pageVersion ??= hello.server?.pocketVersion;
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
            await clearWidgetCopies();
        }

        store.set({ me: error.status === 401 ? null : undefined });
        queueMicrotask(() => document.getElementById("app")?.removeAttribute("hidden"));

        if (error.status !== 401) {
            notify("error", `Server unreachable: ${error.message}`);
            setTimeout(start, 3000);
        }
    }
}

// Tell the server when this tab is hidden or shown: others see "away", and push notifications only reach hidden tabs. A
// embedder's window hidden in its tray, or minimized, counts as hidden (`pageVisible`).
let lastVisible = null;

function reportVisibility() {
    const visible = pageVisible();

    // While connecting, a report can reach only the old stream. Read the page again on open.
    if (store.state.connection !== "open" || visible === lastVisible || !collab()) {
        return;
    }

    lastVisible = visible;
    api("visibility", { tab: TAB, visible }).catch(() => {});
}

onPageVisibility(reportVisibility);
store.subscribe((state) => {
    if (state.connection !== "open") {
        lastVisible = null;
    } else if (lastVisible === null) {
        reportVisibility();
    }
});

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

/** The last switch acknowledged on this connection, even if a newer one is already on its way. */
let heardSwitch = 0;

/** Which navigation the last open was for, and which one finished reading the device before it can ask. */
let sentFor = -1;

let readyFor = 0;

let waitingForView;

function clearViewRequestTimer() {
    if (waitingForView === undefined) {
        return false;
    }

    clearTimeout(waitingForView);
    waitingForView = undefined;

    return true;
}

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

/**
 * The owner's first-start prompt (`sheets/owner-setup.js`) may still open on this page load: at most once, at the first
 * `/api/me`, and not when the address asked for something else to show (`app.js`).
 */
let offerSetup = true;

/** The address asked for a sheet or a panel (`?chat`, `?pip`, a share): the owner's prompt waits for the next load. */
export function skipSetupPrompt() {
    offerSetup = false;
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

export {
    allowsOwn,
    canInvite,
    canInviteNew,
    canLink,
    canStart,
    clearViewRequestTimer,
    declaredRights,
    directShown,
    directUnreadTotal,
    dismissDirectNotices,
    finishRequest,
    hasRight,
    heardSwitch,
    managesPeople,
    managesServer,
    managesThisServer,
    markProjectChatRead,
    noteTabPlace,
    onSessionForgotten,
    openComputer,
    otherComputersOffered,
    overridesTurns,
    queuePinReads,
    queuedBusy,
    queuedChange,
    reachesMachine,
    readPins,
    renderAccess,
    requestedViews,
    runnersOffered,
    serverInSentence,
    serverTitle,
    show,
    shownVisit,
    signingOut,
    stopFirstViewReads,
    viewReadAhead,
};
