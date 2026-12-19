// The views of sessions this tab left, kept in memory and on the device (`session-cache.js`), to show again at once, and
// how the server's view of the session shown is applied over them.
import { emptyView, store, transport } from "./store-state.js";
import { goesOn, isLoaded, loadedFrom, mergeView } from "./view-merge.js";
import { onPageVisibility, pageVisible } from "./host.js";
import { fingerprint } from "./text-hash.js";
import * as disk from "./session-cache.js";
import {
    clearViewRequestTimer,
    finishRequest,
    heardSwitch,
    queuePinReads,
    readPins,
    requestedViews,
    show,
    shownVisit,
    signingOut,
    stopFirstViewReads,
} from "./store.js";
import { changingAccount } from "./api-client.js";
import { reconcileQueued } from "./actions.js";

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
export const keptViews = new Map();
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

/** Whether the session `id` shows a view from the current server, not one this tab kept, which may be old. */
export const viewSynced = (id) =>
    synced === id && store.state.view.conversation?.id === id && !viewStale();

/** Keep the view of the session this tab leaves, to show it again at once (`keptView`), here and on the device. */
export function keepView(view) {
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
export function forgetKept(lost = () => true) {
    accessRevision++;
    requestedViews.clear();

    if (clearViewRequestTimer()) {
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
export function knownFromPage() {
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
export const onDevice = () =>
    !deviceCacheStopped &&
    (store.state.server?.deviceCache === true ||
        (store.state.me === undefined && store.state.server == null && knownFromPage() !== null)) &&
    typeof indexedDB !== "undefined";

/** Set at sign-out, in this tab or another: the device keeps nothing more. */
let deviceCacheStopped = false;

export function stopDeviceCache() {
    if (!deviceCacheStopped) {
        deviceCacheStopped = true;
        requestedViews.clear();
        stopFirstViewReads();
        dropTabPlaces();
        dispatchEvent(new Event("pocket:signedOut"));
    }
}

const ownerOf = (me) => fingerprint(accessOf(me));

/** The view the device last saved for the session shown, and where the reader was then: not saved again unchanged. */
let lastSaved = null;

/**
 * Save a kept session on the device: `kept` as `keptRecord` makes it. A failure keeps nothing there, which is fine.
 * Whether it saved: false when it did not try or failed.
 */
async function saveToDevice(kept) {
    const me = store.state.me;

    if (!onDevice() || !me || changingAccount || !keepable(kept.view)) {
        return false;
    }

    kept.size ??= keptSize(kept.view);

    if (kept.size > DEVICE_CHARS) {
        return false;
    }

    try {
        await disk.save(
            kept.view.conversation.id,
            { view: kept.view, place: kept.place, seen: kept.seen },
            { owner: ownerOf(me), build: kept.view.build, size: kept.size },
            DEVICE_CHARS,
        );

        return true;
    } catch {
        // Storage full, refused, or closed (the open can take longer than `OPEN_MS`): the next save tries again.
        return false;
    }
}

/**
 * Save the session shown, once it settles: a reload, or a tab the system closed in the background, then opens it at once.
 * Only a whole view the server's build sent, and only when it or where the reader is changed since the last save.
 */
export function saveShown() {
    const { view, transcriptPlace, conversationId } = store.state;

    if (
        !onDevice() ||
        view.conversation?.id !== conversationId ||
        !keepable(view) ||
        (lastSaved?.view === view && lastSaved.place === transcriptPlace)
    ) {
        return;
    }

    const saving = { view, place: transcriptPlace };

    lastSaved = saving;
    void saveToDevice(keptRecord(view)).then((saved) => {
        // Not kept: the same view is saved again on the next try, not taken as already on the device.
        if (!saved && lastSaved === saving) {
            lastSaved = null;
        }
    });
}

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

/** A session the device kept, as `keptView` gives one from memory, if the person can still see it. */
export async function deviceView(id) {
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
export function readDevice(id, touch = true) {
    return typeof indexedDB === "undefined"
        ? Promise.resolve(undefined)
        : disk.read(id, touch).catch(() => undefined);
}

/**
 * Whether a device copy is this person's with the same rights. Its build marks provenance, not permission.
 * Before `/api/me` the page's own word of who is signed in (`knownFromPage`) stands in for the store's.
 */
export function usable(found, id, me = store.state.me) {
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
export function adopt(id, found, me = store.state.me) {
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
export async function warmFromDevice() {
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

export function sessionForgotten(lost) {
    for (const listener of sessionForgottenListeners) {
        listener(lost);
    }
}

/** Drop what the device kept of one session (the server says it is missing, or it did not go on from what it had). */
export function dropFromDevice(id) {
    dropTabPlaces(id);

    if (typeof indexedDB !== "undefined") {
        void disk.drop((info) => info.id === id).catch(() => {});
    }
}

/** Drop what the device kept for another person or under older rights. */
export function tidyDevice(me, server) {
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
export function keptView(id, identity = store.state, kept = keptViews.get(id)) {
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
        transcriptPlace: place === null ? null : { keep: place.keep, row: place.row ?? null },
        holding: hold ? id : null,
    };
}

/**
 * What this tab has of the session it shows, for the server (`have` in `/api/events`): the order's ids up to the last
 * one it has, as a fingerprint, and from where on it has their entries. `Room.push` only counts them as sent for the
 * same build. A different build sends that range again, whole, so the tab can compare its entries. Null with nothing to name.
 */
export function haveOf(view, id = store.state.conversationId) {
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

const appliedViews = new Set();

/** Follow the open session's live commits, not views read from disk, a peek, or a history request. */
export function onAppliedView(listener) {
    appliedViews.add(listener);

    return () => appliedViews.delete(listener);
}

export function applyView(data) {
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
        transport.connect();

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
    const before = store.state.view;
    const patch = viewWithTabPlace(store.state, data);

    takeRequested(data, heardSwitch, patch.view);
    store.set({ ...patch, missing: null, holding: null });

    for (const listener of appliedViews) {
        listener(before, patch.view, data);
    }
}

/**
 * PiP's conversation, for its panel (`pip.js`): the same view, from a view of its own beside the session's. It names
 * nothing kept, so only an update goes on from its order; one that does not fit opens the panel's view again.
 */
export function applyPipView(data) {
    // A new connection opens the panel's view again (`pip.js`), with all of its order.
    if (data.orderFrom !== undefined && !goesOn(store.state.pipView, data)) {
        store.set({ pipView: emptyView() });
        transport.connect();

        return;
    }

    store.set((state) => ({ pipView: mergeView(state.pipView, data) }));
}

const readAheadViews = new WeakSet();

/** Whether this first view came from an idle guess, not a session the person pointed to or opened. */
export const viewReadAhead = (view) => readAheadViews.has(view);

/** A view from another build is only a head start; its entries must be checked before mixing in fetched entries. */
function viewStale(view = store.state.view) {
    return (
        view.build != null && view.build !== (store.state.server?.build ?? knownFromPage()?.build)
    );
}

/**
 * Whose sessions these are, and what they may see: a person's id, role, and shared sessions. What the device kept for
 * another, or before this person's rights changed, is not shown.
 */
const accessOf = (me) => JSON.stringify([me.id, me.role, me.sessions ?? null]);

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

export function flushTabPlace() {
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

/** Whether a regular session is absent from this person's session list (PiP and subagents are not listed). */
function unlisted(conversation, sessions) {
    return (
        conversation?.kind === "session" &&
        !conversation.pip &&
        !sessions.some((session) => session.id === conversation.id)
    );
}

function seenSession({ updatedAt, endedAt, busy }) {
    return { updatedAt, endedAt: endedAt ?? null, busy: busy === true };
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

export {
    accessRevision,
    backgroundRecord,
    deviceCacheStopped,
    keepBackground,
    keepable,
    keptRecord,
    ownerOf,
    seenSession,
    takeRequested,
    trimming,
    unlisted,
    viewStale,
};
