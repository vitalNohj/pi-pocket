// The branch sheet: the git branch this session's folder has checked out, and the others to switch to or make, on the
// left; on the right, maps of the worktrees and the sessions that touched them, to try out.
import { useEffect, useRef, useState } from "preact/hooks";
import { actions, api, attempt, canSteer, closeSheet, notify, scoped, store } from "../store.js";
import { html, Icon, Loader, Sheet, shortPath, timeAgo } from "../ui.js";

/** The picker is for people who can steer, in a session whose folder is in a git repository. */
export const branchAvailable = () => canSteer() && Boolean(store.state.view.branch);

/** What a folder has checked out, in a few characters: its branch, or the commit it is at. */
export const headLabel = (head) => head?.branch ?? head?.detached ?? "";

/** A name typed for a new branch, as git takes one: spaces become dashes. */
const asBranchName = (text) => text.trim().replace(/\s+/g, "-");

/**
 * The last branches each session's folder had, by session, and when they were read: shown at once when the sheet opens
 * again, while git is asked anew.
 */
const known = new Map();
/** The ask under way for each session: a second open, or a prefetch, waits on it rather than starting another. */
const asking = new Map();
/** How fresh a list a prefetch leaves alone. */
const FRESH_MS = 10_000;

/** Ask for a session's branches, one ask at a time; the answer is kept for the next open. */
function fetchBranches(id) {
    let ask = asking.get(id);

    if (!ask) {
        ask = api(`c/${id}/branches`)
            .then((each) => {
                known.set(id, { at: Date.now(), branches: each });

                return each;
            })
            .finally(() => asking.delete(id));
        asking.set(id, ask);
    }

    return ask;
}

/** Start reading the branches before the sheet opens: on a hover or press of the branch, unless the list is fresh. */
export function prefetchBranches() {
    const id = store.state.conversationId;

    if (id !== null && branchAvailable() && Date.now() - (known.get(id)?.at ?? 0) > FRESH_MS) {
        fetchBranches(id).catch(() => {});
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

/** The artifacts that map worktrees and sessions: one group of them, in whichever session made them. */
const MAP_GROUP = "worktree-session-map";
/** The map shown last, kept across reloads. */
const MAP_KEY = "pocket.branchMap";
/** The maps, read once while the app is open. */
let mapsAsk = null;

const findMaps = () =>
    (mapsAsk ??= api("artifacts")
        .then((all) =>
            all
                .filter((each) => each.group === MAP_GROUP && each.type === "html")
                .sort((a, b) => a.id.localeCompare(b.id)),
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

/** The maps beside the list, as tabs over a frame: each a page of its own, as an artifact's viewer shows it. */
function WorktreeMaps() {
    const [maps, setMaps] = useState(null);
    const [error, setError] = useState(null);
    const [shown, setShown] = useState(() => localStorage.getItem(MAP_KEY));

    useEffect(() => {
        let live = true;

        findMaps().then(
            (each) => live && setMaps(each),
            (failure) => live && setError(failure.message),
        );

        return () => {
            live = false;
        };
    }, []);

    const map = maps?.find((each) => each.id === shown) ?? maps?.[0];
    const src = map ? `/a/${map.session}/${encodeURIComponent(map.id)}/${map.current}` : null;

    const show = (id) => {
        setShown(id);
        localStorage.setItem(MAP_KEY, id);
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
                src &&
                html`<a class="button small" href=${src} target="_blank" rel="noopener">Open tab</a>`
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
            src &&
            html`<iframe
                class="branch-map-frame"
                key=${src}
                src=${src}
                sandbox="allow-scripts allow-forms allow-modals allow-popups allow-pointer-lock allow-downloads"
                title=${map.title}
            ></iframe>`
        }
        ${
            map &&
            html`<p class="muted small branch-maps-foot">
                A snapshot from ${new Date(map.updatedAt).toLocaleDateString()}: not live yet.
            </p>`
        }
    </div>`;
}

/**
 * The branch sheet: on the left the folder's branches (the current one first and checked, then the newest), the remote
 * branches it has no local branch for, and, for a name typed that is not a branch yet, a new branch made from what is
 * checked out; on the right, the worktree maps. Arrows and Enter pick, as in the model picker; `/branch fix` opens it
 * already searching. The last list shows at once, and git is asked again behind it.
 */
export function BranchPicker() {
    const { view, server, conversationId: id } = store.state;
    const [query, setQuery] = useState(store.state.sheet?.query ?? "");
    const [branches, setBranches] = useState(() => known.get(id)?.branches ?? null);
    const [error, setError] = useState(null);
    const [switching, setSwitching] = useState(false);
    const [picked, setPicked] = useState(0);
    const list = useRef(null);
    // Arrows scroll the list to the row they reach; the mouse does not, or the list would run away under it.
    const keyed = useRef(false);

    const blocked = whyNot();
    const needle = query.trim().toLowerCase();
    const matches = (name) => needle === "" || name.toLowerCase().includes(needle);
    // The current branch first, then the rest newest first: Enter on an untouched list keeps the branch.
    const local = (branches?.local ?? [])
        .filter((branch) => matches(branch.name))
        .sort((a, b) => Number(b.current) - Number(a.current));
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
    // The list can change while the sheet is open.
    const active = Math.max(0, Math.min(picked, rows.length - 1));

    // Read each time the sheet opens (one opened again while it was closing, or by `/branch name` while open, is the same
    // sheet) and when the branch changes while it is open. The last list stays in sight meanwhile.
    const opened = store.state.sheet;
    const head = JSON.stringify(view.branch);

    useEffect(() => {
        if (opened?.type !== "branch" || id === null) {
            return;
        }

        let live = true;

        setError(null);
        setBranches(known.get(id)?.branches ?? null);
        fetchBranches(id).then(
            (each) => live && setBranches(each),
            (failure) => live && setError(failure.message),
        );

        return () => {
            live = false;
        };
    }, [opened, head, id]);
    useEffect(() => {
        if (opened?.type === "branch" && opened.query !== undefined) {
            setQuery(opened.query);
            setPicked(0);
        }
    }, [opened]);
    useEffect(() => {
        if (!keyed.current) {
            return;
        }

        keyed.current = false;
        list.current?.querySelector(".pop-menu-row.on")?.scrollIntoView({ block: "nearest" });
    }, [active]);

    const pick = (row) => {
        if (row.kind === "local" && row.branch.current) {
            closeSheet();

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

            // What was current is not now: the next open asks git before it shows a list.
            known.delete(id);
            notify("info", `On ${branch} now.`);
            closeSheet();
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
        const sub =
            each.kind === "local" && branch.worktree
                ? `in another worktree: ${shortPath(branch.worktree, server?.home)}`
                : [branch.subject, branch.at ? timeAgo(branch.at) : "no commits yet"]
                      .filter(Boolean)
                      .join(" · ");

        return html`<span class="pop-menu-row-text">
                <span class="pop-menu-row-name mono">${branch.name}</span>
                <span class="pop-menu-row-sub">${sub}</span>
            </span>
            ${each.kind === "local" && html`<${Track} upstream=${branch.upstream} />`}
            ${each.kind === "local" && branch.current && html`<${Icon} name="check" size=${14} />`}`;
    };

    // Arrows and Enter move through the rows from the search box.
    const onKeyDown = (event) => {
        if (event.isComposing || rows.length === 0) {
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
        class=${`pop-menu-row ${index === active ? "on" : ""} ${each.branch?.worktree ? "elsewhere" : ""}`}
        role="option"
        aria-selected=${each.kind === "local" && each.branch.current}
        disabled=${switching}
        onMouseMove=${() => index !== active && setPicked(index)}
        onClick=${() => pick(each)}
    >
        ${body}
    </button>`;

    const checkedOut = html`<span
        class="branch-head mono"
        title=${view.branch?.detached ? "No branch: a commit" : "Checked out"}
    >
        <${Icon} name="fork" size=${12} /> ${headLabel(view.branch) || "none"}
    </span>`;

    return html`<${Sheet}
        title="Branch"
        onClose=${closeSheet}
        className="branch-sheet"
        actions=${checkedOut}
    >
        <div class="branch-split">
            <div class="branch-picker branch-list">
                <div class="branch-search">
                    <label class="search pop-menu-search">
                        <${Icon} name="search" size=${15} />
                        <input
                            autofocus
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
                    ${!branches && !error && html`<p class="muted pop-menu-note">Asking git…</p>`}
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
    <//>`;
}
