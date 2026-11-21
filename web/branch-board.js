// The Branches board, in the conversation's place as Running now is: on the left the git branches of the session's
// folder, to switch to or make; on the right, maps of the worktrees and the sessions that touched them, as tabs. Both
// show what this device last had at once, and ask the server again behind it: a busy server takes its time with git.
import { useEffect, useRef, useState } from "preact/hooks";
import { useBack } from "./back.js";
import { personStorage } from "./person-storage.js";
import { actions, api, attempt, canSteer, notify, scoped, store } from "./store.js";
import { html, Icon, Loader, shortPath, Spinner, timeAgo } from "./ui.js";

/** The board is for people who can steer, in a session whose folder is in a git repository. */
export const branchAvailable = () => canSteer() && Boolean(store.state.view.branch);

/** What a folder has checked out, in a few characters: its branch, or the commit it is at. */
export const headLabel = (head) => head?.branch ?? head?.detached ?? "";

/** Close the board: back to the conversation it took the place of. */
export const closeBranches = () =>
    store.set({ board: false, boardAgents: null, branchQuery: null });

/** A name typed for a new branch, as git takes one: spaces become dashes. */
const asBranchName = (text) => text.trim().replace(/\s+/g, "-");

/** The session's folder, as Pi has it now. */
const cwdOf = (state) => state.view.agent?.cwd ?? state.view.conversation?.cwd;

/** What a list of branches is kept under: the folder, on its computer. Sessions in one folder share it. */
function folderKey(state) {
    const cwd = cwdOf(state);

    return cwd ? `${state.view.conversation?.runner ?? ""}\n${cwd}` : null;
}

// ─── The last branches of each folder ───────────────────────────────────────────

/** Where this device keeps the last lists, for its person: `[[folder, { at, branches }], …]`, newest last. */
const LISTS_KEY = "branchLists";
/** How many folders' lists are kept. */
const KEPT_FOLDERS = 8;
/** How fresh a list a prefetch leaves alone. */
const FRESH_MS = 10_000;
/** The lists read or got in this tab, newest last. */
const lists = new Map();
/** The ask under way for each session: a second open, or a prefetch, waits on it rather than starting another. */
const pending = new Map();

/** The last list of a folder: from this tab, else from what this device kept. */
function lastList(folder) {
    if (folder === null) {
        return undefined;
    }

    if (!lists.has(folder)) {
        try {
            const kept = JSON.parse(personStorage.get(LISTS_KEY) ?? "[]");

            for (const [key, value] of Array.isArray(kept) ? kept : []) {
                if (!lists.has(key)) {
                    lists.set(key, value);
                }
            }
        } catch {
            // A list kept by another version, or cut short: git is asked anyway.
        }
    }

    return lists.get(folder);
}

/** Keep a folder's list, here and on this device, the newest `KEPT_FOLDERS` only. */
function keepList(folder, branches) {
    lists.delete(folder);
    lists.set(folder, { at: Date.now(), branches });

    for (const key of [...lists.keys()].slice(0, -KEPT_FOLDERS)) {
        lists.delete(key);
    }

    personStorage.set(LISTS_KEY, JSON.stringify([...lists]));
}

/** A switch changes which branch is current and where: the folder's list waits for git again. */
function forgetList(folder) {
    if (folder !== null && lists.delete(folder)) {
        personStorage.set(LISTS_KEY, JSON.stringify([...lists]));
    }
}

/** Ask for a session's branches, one ask at a time; the answer is kept for its folder. */
function fetchBranches(id, folder) {
    let ask = pending.get(id);

    if (!ask) {
        ask = api(`c/${id}/branches`)
            .then((each) => {
                if (folder !== null) {
                    keepList(folder, each);
                }

                return each;
            })
            .finally(() => pending.delete(id));
        pending.set(id, ask);
    }

    return ask;
}

/** Start reading the branches before the board opens: on a hover or press of the branch, unless the list is fresh. */
export function prefetchBranches() {
    const { conversationId: id } = store.state;
    const folder = folderKey(store.state);

    if (id !== null && branchAvailable() && Date.now() - (lastList(folder)?.at ?? 0) > FRESH_MS) {
        fetchBranches(id, folder).catch(() => {});
    }
}

/** Why this person cannot switch branches here now, or null when they can: the server's rules, said before a tap. */
function whyNot() {
    const { view, me } = store.state;

    if (!canSteer()) {
        return "Viewers can see the branch, not switch it.";
    }

    if (scoped()) {
        return "You were invited to one session: switching the branch changes the whole folder.";
    }

    if (view.turns?.on && view.turns.driver !== me?.id) {
        return "Take turns is on: the driver switches branches.";
    }

    if (view.live?.busy) {
        return "Pi is working: switch once it is done, or stop it.";
    }

    return null;
}

/** How far a branch is from the remote branch it follows, as ↑2 ↓1, or that the remote branch is gone. */
function Track({ upstream }) {
    if (!upstream) {
        return null;
    }

    if (upstream.gone) {
        return html`<span class="branch-track warn" title=${`${upstream.name} is gone`}>gone</span>`;
    }

    return (
        (upstream.ahead > 0 || upstream.behind > 0) &&
        html`<span class="branch-track" title=${`Against ${upstream.name}`}>
            ${upstream.ahead > 0 ? `↑${upstream.ahead}` : ""}${upstream.ahead > 0 && upstream.behind > 0 ? " " : ""}${upstream.behind > 0 ? `↓${upstream.behind}` : ""}
        </span>`
    );
}

// ─── The maps ───────────────────────────────────────────────────────────────────

/** The artifacts that map worktrees and sessions: one group of them, in whichever session made them. */
const MAP_GROUP = "worktree-session-map";
/** Where this device last found the maps, for its person: `[{ session, id, title, updatedAt }]`. */
const MAPS_KEY = "branchMaps";
/** The map shown last. */
const MAP_KEY = "branchMap";
/** The search of every session's artifacts, once while the app is open, and only when nothing says where they are. */
let mapsAsk = null;

const byId = (a, b) => a.id.localeCompare(b.id);

/** The maps among the open session's own artifacts, which its view already has: no ask at all. */
function mapsIn(state) {
    const found = (state.view.artifacts ?? [])
        .filter((each) => each.group === MAP_GROUP && each.type === "html")
        .map((each) => ({
            session: state.conversationId,
            id: each.id,
            title: each.title,
            updatedAt: each.versions?.at(-1)?.createdAt,
        }));

    return found.length > 0 ? found.sort(byId) : null;
}

function keptMaps() {
    try {
        const kept = JSON.parse(personStorage.get(MAPS_KEY) ?? "null");

        return Array.isArray(kept) && kept.length > 0 ? kept : null;
    } catch {
        return null;
    }
}

const keepMaps = (maps) => personStorage.set(MAPS_KEY, JSON.stringify(maps));

/** Every session's artifacts, searched for the maps: slow on a server with many sessions, so done once at most. */
const findMaps = () =>
    (mapsAsk ??= api("artifacts")
        .then((all) =>
            all
                .filter((each) => each.group === MAP_GROUP && each.type === "html")
                .map((each) => ({
                    session: each.session,
                    id: each.id,
                    title: each.title,
                    updatedAt: each.updatedAt,
                }))
                .sort(byId),
        )
        .catch((error) => {
            mapsAsk = null;

            throw error;
        }));

/** A map's name on its tab: "Worktrees × sessions · V2 Metro map" is "Metro map". */
const mapName = (map) =>
    map.title
        .split(" · ")
        .pop()
        .replace(/^V\d+\s+/i, "");

/** A map's page, always its newest version. */
const mapSrc = (map) => `/a/${map.session}/${encodeURIComponent(map.id)}/latest`;

/**
 * The maps beside the list, as tabs over their pages. A page opened once stays loaded while the board shows, hidden
 * behind the others, so going back to its tab is instant.
 */
function WorktreeMaps() {
    const here = mapsIn(store.state);
    const [found, setFound] = useState(() => here ?? keptMaps());
    const [error, setError] = useState(null);
    const [shown, setShown] = useState(() => personStorage.get(MAP_KEY));
    const [opened, setOpened] = useState(() => new Set());
    const maps = here ?? found;

    useEffect(() => {
        if (here) {
            keepMaps(here);

            return;
        }

        if (found) {
            return;
        }

        let live = true;

        findMaps().then(
            (each) => {
                keepMaps(each);

                if (live) {
                    setFound(each);
                }
            },
            (failure) => live && setError(failure.message),
        );

        return () => {
            live = false;
        };
    }, [here === null]);

    const map = maps?.find((each) => each.id === shown) ?? maps?.[0];

    const show = (id) => {
        setOpened((was) => new Set([...was, map.id, id]));
        setShown(id);
        personStorage.set(MAP_KEY, id);
    };

    return html`<div class="branch-maps">
        <div class="branch-maps-head">
            ${
                maps &&
                maps.length > 0 &&
                html`<div class="segmented branch-map-tabs" role="tablist" aria-label="Maps">
                    ${maps.map(
                        (each) => html`<button
                            key=${each.id}
                            role="tab"
                            class=${each.id === map?.id ? "on" : ""}
                            aria-selected=${each.id === map?.id}
                            onClick=${() => show(each.id)}
                        >
                            ${mapName(each)}
                        </button>`,
                    )}
                </div>`
            }
            ${
                map &&
                html`<a class="button small" href=${mapSrc(map)} target="_blank" rel="noopener">
                    Open tab
                </a>`
            }
        </div>
        ${error && html`<p class="muted branch-maps-note">${error}</p>`}
        ${!maps && !error && html`<div class="branch-maps-note"><${Loader} label="Finding the maps" /></div>`}
        ${
            maps &&
            maps.length === 0 &&
            html`<p class="muted branch-maps-note">No worktree maps yet.</p>`
        }
        ${
            map &&
            html`<div class="branch-map-frames">
                ${maps.map(
                    (each) => html`<div
                        key=${each.id}
                        class="branch-map-slot"
                        hidden=${each.id !== map.id}
                    >
                        ${
                            (each.id === map.id || opened.has(each.id)) &&
                            html`<iframe
                                class="branch-map-frame"
                                src=${mapSrc(each)}
                                sandbox="allow-scripts allow-forms allow-modals allow-popups allow-pointer-lock allow-downloads"
                                title=${each.title}
                            ></iframe>`
                        }
                    </div>`,
                )}
            </div>`
        }
        ${
            map?.updatedAt &&
            html`<p class="muted small branch-maps-foot">
                A snapshot from ${new Date(map.updatedAt).toLocaleDateString()}: not live yet.
            </p>`
        }
    </div>`;
}

// ─── The board ──────────────────────────────────────────────────────────────────

/**
 * The Branches board: on the left the folder's branches (the current one first and checked, then the newest), the
 * remote branches it has no local branch for, and, for a name typed that is not a branch yet, a new branch made from
 * what is checked out; on the right, the worktree maps. Arrows and Enter pick, as in the model picker; `/branch fix`
 * opens it already searching; Esc closes it.
 */
export function BranchBoard() {
    const { view, server, conversationId: id, branchQuery } = store.state;
    const folder = folderKey(store.state);
    const [query, setQuery] = useState(branchQuery?.text ?? "");
    const [branches, setBranches] = useState(() => lastList(folder)?.branches ?? null);
    const [asking, setAsking] = useState(false);
    const [error, setError] = useState(null);
    const [switching, setSwitching] = useState(false);
    const [picked, setPicked] = useState(0);
    const list = useRef(null);
    const field = useRef(null);
    // Arrows scroll the list to the row they reach; the mouse does not, or the list would run away under it.
    const keyed = useRef(false);

    useBack(true, closeBranches);

    // Esc closes the board, unless something over it, or the search, takes it first.
    useEffect(() => {
        const keys = (event) => {
            if (event.defaultPrevented || store.state.sheet || store.state.launcher) {
                return;
            }

            if (event.key === "Escape" && !event.isComposing) {
                event.preventDefault();
                closeBranches();
            }
        };

        addEventListener("keydown", keys);

        return () => removeEventListener("keydown", keys);
    }, []);

    // `/branch name` searches, also with the board already open; a keyboard goes to the search, a touch screen's stays
    // down.
    useEffect(() => {
        setQuery(branchQuery?.text ?? "");
        setPicked(0);

        if (!matchMedia("(pointer: coarse)").matches) {
            field.current?.focus({ preventScroll: true });
        }
    }, [branchQuery]);

    // Asked when the board opens and when the branch changes while it shows. The last list stays in sight meanwhile.
    const head = JSON.stringify(view.branch);

    useEffect(() => {
        if (id === null || !branchAvailable()) {
            return;
        }

        let live = true;

        setError(null);
        setAsking(true);
        fetchBranches(id, folder)
            .then(
                (each) => live && setBranches(each),
                (failure) => live && setError(failure.message),
            )
            .finally(() => live && setAsking(false));

        return () => {
            live = false;
        };
    }, [id, folder, head]);

    const blocked = whyNot();
    const needle = query.trim().toLowerCase();
    const matches = (name) => needle === "" || name.toLowerCase().includes(needle);
    // A kept list can be older than a switch: the view says what is checked out now.
    const checkedOut = view.branch?.branch;
    const isCurrent = (branch) =>
        checkedOut === undefined ? Boolean(branch.current) : branch.name === checkedOut;
    // The current branch first, then the rest newest first: Enter on an untouched list keeps the branch.
    const local = (branches?.local ?? [])
        .filter((branch) => matches(branch.name))
        .sort((a, b) => Number(isCurrent(b)) - Number(isCurrent(a)));
    const remote = (branches?.remote ?? []).filter((branch) => matches(branch.name));
    const name = asBranchName(query);
    // A name typed that is no branch yet, here or as a remote one (which its own row switches to), can be made.
    const make =
        branches &&
        name !== "" &&
        !branches.local.some((branch) => branch.name === name) &&
        !branches.remote.some((branch) => branch.name.slice(branch.name.indexOf("/") + 1) === name)
            ? name
            : null;
    const rows = [
        ...local.map((branch) => ({ kind: "local", key: `l:${branch.name}`, branch })),
        ...remote.map((branch) => ({ kind: "remote", key: `r:${branch.name}`, branch })),
        ...(make ? [{ kind: "make", key: "make", name: make }] : []),
    ];
    // The list can change while the board shows.
    const active = Math.max(0, Math.min(picked, rows.length - 1));

    useEffect(() => {
        if (!keyed.current) {
            return;
        }

        keyed.current = false;
        list.current?.querySelector(".pop-menu-row.on")?.scrollIntoView({ block: "nearest" });
    }, [active]);

    const pick = (row) => {
        if (row.kind === "local" && isCurrent(row.branch)) {
            closeBranches();

            return;
        }

        if (row.kind === "local" && row.branch.worktree) {
            notify(
                "info",
                `${row.branch.name} is checked out in ${shortPath(row.branch.worktree, server?.home)}: git switches to it only there.`,
            );

            return;
        }

        if (blocked) {
            notify("error", blocked);

            return;
        }

        const target =
            row.kind === "remote"
                ? { track: row.branch.name }
                : row.kind === "make"
                  ? { name: row.name, create: true }
                  : { name: row.branch.name };

        setSwitching(true);
        attempt(async () => {
            const { branch } = await actions.switchBranch(target);

            forgetList(folder);
            notify("info", `On ${branch} now.`);
            closeBranches();
        }).then(() => setSwitching(false));
    };

    const rowBody = (each) => {
        if (each.kind === "make") {
            return html`<${Icon} name="plus" size=${14} />
                <span class="pop-menu-row-text">
                    <span class="pop-menu-row-name">Make the branch <span class="mono">${each.name}</span></span>
                    <span class="pop-menu-row-sub">from ${headLabel(view.branch) || "here"}${branches.changed > 0 ? ", with your uncommitted changes" : ""}</span>
                </span>`;
        }

        const { branch } = each;
        const current = each.kind === "local" && isCurrent(branch);
        const sub =
            each.kind === "local" && branch.worktree && !current
                ? `in another worktree: ${shortPath(branch.worktree, server?.home)}`
                : [branch.subject, branch.at ? timeAgo(branch.at) : "no commits yet"]
                      .filter(Boolean)
                      .join(" · ");

        return html`<span class="pop-menu-row-text">
                <span class="pop-menu-row-name mono">${branch.name}</span>
                <span class="pop-menu-row-sub">${sub}</span>
            </span>
            ${each.kind === "local" && html`<${Track} upstream=${branch.upstream} />`}
            ${current && html`<${Icon} name="check" size=${14} />`}`;
    };

    // Arrows and Enter move through the rows from the search box; Esc there empties it first.
    const onKeyDown = (event) => {
        if (event.isComposing) {
            return;
        }

        if (event.key === "Escape" && query !== "") {
            event.preventDefault();
            setQuery("");
            setPicked(0);

            return;
        }

        if (rows.length === 0) {
            return;
        }

        // Alt+↑/↓ stays the app's: it switches sessions.
        const step = event.altKey
            ? 0
            : event.key === "ArrowDown"
              ? 1
              : event.key === "ArrowUp"
                ? -1
                : 0;

        if (step !== 0) {
            event.preventDefault();
            keyed.current = true;
            setPicked((active + step + rows.length) % rows.length);
        } else if (event.key === "Enter" && rows[active] && !switching) {
            event.preventDefault();
            pick(rows[active]);
        }
    };

    const row = (each, index, body) => html`<button
        key=${each.key}
        class=${`pop-menu-row ${index === active ? "on" : ""} ${each.branch?.worktree && !isCurrent(each.branch) ? "elsewhere" : ""}`}
        role="option"
        aria-selected=${each.kind === "local" && isCurrent(each.branch)}
        disabled=${switching}
        onMouseMove=${() => index !== active && setPicked(index)}
        onClick=${() => pick(each)}
    >
        ${body}
    </button>`;

    const cwd = cwdOf(store.state);

    return html`<section
        class="board branch-board"
        data-part="branch-board"
        aria-label="Branches of this session's folder"
    >
        <header class="board-head">
            <div class="board-title">
                <h2>Branches</h2>
                <div class="board-sub">
                    ${cwd && html`<span class="mono">${shortPath(cwd, server?.home)}</span>${" · "}`}
                    ${view.branch?.detached ? "no branch, at " : "on "}
                    <b class="mono">${headLabel(view.branch) || "…"}</b>
                    ${
                        asking &&
                        branches &&
                        html`<span class="branch-board-asking">
                            <${Spinner} hidden=${true} /> checking git
                        </span>`
                    }
                </div>
            </div>
            <button
                class="icon-button"
                title="Back to the conversation (Esc)"
                aria-label="Close"
                onClick=${closeBranches}
            >
                <${Icon} name="close" />
            </button>
        </header>
        <div class="branch-board-body">
            <div class="branch-picker branch-list">
                <div class="branch-search">
                    <label class="search pop-menu-search">
                        <${Icon} name="search" size=${15} />
                        <input
                            ref=${field}
                            placeholder="Switch to or make a branch"
                            value=${query}
                            autocapitalize="off"
                            autocomplete="off"
                            spellcheck="false"
                            onKeyDown=${onKeyDown}
                            onInput=${(event) => {
                                setQuery(event.currentTarget.value);
                                setPicked(0);
                            }}
                        />
                    </label>
                </div>
                <div class="pop-menu-list" ref=${list} role="listbox" aria-label="Branches">
                    ${error && html`<p class="muted pop-menu-note">${error}</p>`}
                    ${!branches && !error && html`<div class="pop-menu-note"><${Loader} label="Asking git" /></div>`}
                    ${
                        branches &&
                        rows.length === 0 &&
                        html`<p class="muted pop-menu-note">No branch matches “${query.trim()}”.</p>`
                    }
                    ${rows.flatMap((each, index) => [
                        each.kind === "remote" &&
                            rows[index - 1]?.kind !== "remote" &&
                            html`<div class="pop-menu-label" key="remote">Remote</div>`,
                        row(each, index, rowBody(each)),
                    ])}
                </div>
                ${
                    branches &&
                    (blocked || branches.changed > 0 || branches.more > 0) &&
                    html`<div class="pop-menu-foot small">
                        ${blocked && html`<p class="warn">${blocked}</p>`}
                        ${
                            !blocked &&
                            branches.changed > 0 &&
                            html`<p class="muted">
                                ${branches.changed} ${branches.changed === 1 ? "file has" : "files have"} uncommitted changes: they come along, unless the other branch changes them too.
                            </p>`
                        }
                        ${
                            branches.more > 0 &&
                            html`<p class="muted">
                                ${`${branches.more.toLocaleString()} older branches are not listed.`}
                            </p>`
                        }
                    </div>`
                }
            </div>
            <${WorktreeMaps} />
        </div>
    </section>`;
}
