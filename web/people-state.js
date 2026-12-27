// People in a session: who may steer, how far this browser has read each session's chat, the chat's messages as they
// come, and typing.
import { CHAT_READ_PREFIX, readChatReads, store } from "./store-state.js";
import { api } from "./api-client.js";
import { chatNotices, dismiss, notify } from "./notices.js";
import { kept, setChanged } from "./view-merge.js";
import { openSheet } from "./panel-state.js";
import { isOwner, isViewer } from "./roles.js";
import { PROJECT_CHAT_READ_PREFIX } from "./store-state.js";
import { changingAccount } from "./api-client.js";

const CHAT_LIMIT = 500;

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

/** People invited to one session cannot start sessions or invite others. */
export const scoped = () => Array.isArray(store.state.me?.sessions);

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

export function markChatRead() {
    const { chat, chatRead, conversationId } = store.state;

    if (document.visibilityState === "hidden") {
        return;
    }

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

let liveChat = { conversationId: null, ids: new Set() };

export function isLiveChat(conversationId, messageId) {
    return liveChat.conversationId === conversationId && liveChat.ids.has(messageId);
}

export function applyChat(data) {
    const state = store.state;

    if (data.conversationId !== state.conversationId) {
        return;
    }

    const known = new Set(data.full ? [] : state.chat.map((message) => message.id));
    const added = data.messages.filter((message) => !known.has(message.id));

    if (data.full || liveChat.conversationId !== data.conversationId) {
        liveChat = { conversationId: data.conversationId, ids: new Set() };
    }

    if (!data.full && chatLogs > 0 && document.visibilityState !== "hidden") {
        if (liveChat.ids.size > CHAT_LIMIT) {
            liveChat.ids.clear();
        }

        for (const message of added) {
            liveChat.ids.add(message.id);
        }
    }

    // A repeated activity line comes again with its new time: it replaces the copy here, in its place.
    const changed = new Map(
        data.messages.filter((message) => known.has(message.id)).map((m) => [m.id, m]),
    );
    const kept =
        changed.size === 0
            ? state.chat
            : state.chat.map((message) => changed.get(message.id) ?? message);

    store.set({ chat: (data.full ? data.messages : [...kept, ...added]).slice(-CHAT_LIMIT) });

    if (chatLogs > 0 && document.visibilityState !== "hidden") {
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

let chatLogs = 0;

document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
        liveChat.ids.clear();
    } else if (chatLogs > 0 && document.visibilityState === "visible") {
        markChatRead();
    }
});

// Call from a layout effect: a passive cleanup runs a frame late, and a message in between would count as read.
export function chatLogShown() {
    chatLogs++;

    return () => {
        chatLogs--;

        if (chatLogs === 0) {
            liveChat.ids.clear();
        }
    };
}

/**
 * Does this person reach the server's machine itself, outside any session (`access.ts` `reachesMachine`): its file
 * manager, the servers that run on it, a file path in the browser tool, and every session's work on the Work map.
 */
export const reachesMachine = () => store.state.me?.reachesMachine === true;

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

/** This server's name where it stands alone (a row, a head, a choice): the name it was given, or "This server". */
export const serverTitle = () => store.state.server?.name ?? "This server";

/** This server's name inside a sentence: the name it was given, or "this server". */
export const serverInSentence = () => store.state.server?.name ?? "this server";

/** The computer of the open session inside a sentence: a linked computer's name, or this server's. */
export const openComputer = () => store.state.view.conversation?.runnerName ?? serverInSentence();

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

export { applyDirect, applyProjectChat, directLoads, directNotices, loadProjectChat, projectLoad };
