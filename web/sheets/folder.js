// The folder picker, as a desktop's file dialog: places on the left (home, the computer, recent folders), the folders
// where you are on the right, and Cancel and Open at the bottom. With a mouse, a click selects a folder and a double
// click goes into it; on a touch screen, a tap goes into it. Open takes the selected folder, or the one you are in.
// It opens in the folder of the session you are in, so New session here is a tap away without walking the tree;
// favorites, each person's own and on all their devices, sit first among the places; Ctrl/⌘+1…9 starts in one.
// With Appearance's Extra folders on, the places end with the new session's extra folders.
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import {
    actions,
    api,
    attempt,
    canStart,
    closeSheet,
    navigate,
    notify,
    openSheet,
    otherComputersOffered,
    runnersOffered,
    serverTitle,
    store,
    uid,
    worktreeReleasedOf,
} from "../store.js";
import { sessionStarted } from "../extension-ui.js";
import { chooseFolder } from "../copy-draft.js";
import { goBack } from "../back.js";
import {
    crumbsOf,
    isWholePath,
    joined,
    recentLabels,
    rootName,
    separatorOf,
    startFolder,
} from "../folder-paths.js";
import { APPLE, html, Icon, Sheet, shortPath } from "../ui.js";
import { useWorktreePreview, WorktreePreview } from "../worktree-preview.js";
import { piSessionsAvailable } from "./pi-sessions.js";
import { AHEAD_CHILDREN } from "../folder-cache.js";
import { computerStarts, folderListings, HIDDEN_KEY } from "../folder-listings.js";
import { FolderRows } from "../folder-rows.js";
import { isOwner } from "../roles.js";
import { prefs } from "../theme.js";
/** Whether new sessions always open in the server's default folder: kept per browser. */
const ALWAYS_DEFAULT_KEY = "pocket.folderAlwaysDefault";
/** Touch screens go into a folder on a tap; a mouse selects on a click and goes in on a double click. */
const touch = matchMedia("(pointer: coarse)").matches;
/** The most extra folders a session takes, as the server allows (`MAX_EXTRA_PATHS`). */
const MAX_EXTRA_FOLDERS = 16;

/** Whether a failure says a folder is not there yet, and so could be made: only a whole path, as the server makes no other. */
const notThere = (error, target) =>
    error.status === 404 && /isn't there/.test(error.message) && isWholePath(target);

// The launcher names favorites as this picker does.
export { recentLabels };

/** Marks the path's field when its start is scrolled out of sight, so it fades there. */
const markCut = (crumbs) => crumbs.classList.toggle("cut", crumbs.scrollLeft > 0);

/** A line to type a name or a path into: Enter takes it, Esc lets it go. */
function LineInput({ value, placeholder, label, onSubmit, onCancel, class: className = "" }) {
    const [text, setText] = useState(value ?? "");
    const input = useRef(null);

    useEffect(() => {
        input.current?.focus();
        input.current?.setSelectionRange(text.length, text.length);
    }, []);

    return html`<form
        class=${`fp-line ${className}`}
        onSubmit=${(event) => {
            event.preventDefault();

            if (text.trim() !== "") {
                onSubmit(text.trim());
            }
        }}
    >
        <input
            ref=${input}
            class="mono"
            value=${text}
            placeholder=${placeholder}
            aria-label=${label}
            autocapitalize="off"
            autocomplete="off"
            spellcheck="false"
            enterkeyhint="go"
            onInput=${(event) => setText(event.currentTarget.value)}
            onKeyDown=${(event) => {
                // Esc lets go of the line, not the whole picker.
                if (event.key === "Escape") {
                    event.stopPropagation();
                    onCancel();
                }
            }}
        />
        <button class="button small primary" type="submit" disabled=${text.trim() === ""}>
            OK
        </button>
        <button class="icon-button" type="button" aria-label="Cancel" onClick=${onCancel}>
            <${Icon} name="close" size=${16} />
        </button>
    </form>`;
}

/**
 * Where a new session runs, pinned under the places: this server, or a linked computer (`computers.js`). Each person
 * sees the computers they may use. Manage computers… is in the bottom row, beside the options.
 */
function RunsOn({ runner, runners, onPick }) {
    // Only computers this person may start sessions on: the owner also lists runners someone else linked, to unlink.
    const choices = [
        ...(store.state.me?.mayStart === false
            ? []
            : [{ id: null, name: serverTitle(), online: true }]),
        ...runners.filter((each) => each.mayStart !== false),
    ];

    return html`<div class="fp-places-title">Runs on</div>
        ${choices.map(
            (each) => html`<button
                key=${each.id ?? "server"}
                type="button"
                class=${`fp-place ${each.id === runner ? "on" : ""}`}
                aria-pressed=${each.id === runner}
                disabled=${!each.online && each.id !== runner}
                title=${each.online ? `Start the session on ${each.name}` : `${each.name} is offline`}
                onClick=${() => onPick(each.id)}
            >
                <${Icon} name=${each.id === null ? "home" : "monitor"} size=${15} />
                <span>${each.name}</span>
                ${each.id !== null && html`<span class=${`runner-dot ${each.online ? "on" : ""}`}></span>`}
            </button>`,
        )}`;
}

/**
 * The folder picker. `mode`: "new" starts a session in the folder; "change" moves this session there; "pick" returns
 * the folder, changing no session: to `workspace`'s sheet when it is given (`workspaces.js`), else to the copy sheet
 * under it (`copy.js`), with `title` its caller's title. `start`: the folder it opens in.
 */
export function CwdSheet({
    mode,
    fromList = false,
    runner: given = null,
    start = null,
    title = null,
    workspace = null,
    onPick = null,
    onCancel = null,
}) {
    const { view, server, runners } = store.state;
    const changing = mode === "change";
    const picking = mode === "pick";
    /** The workspace again, with what the person did there. */
    const backToWorkspace = (more = {}) =>
        openSheet({
            type: "workspace",
            id: workspace.id,
            draft: { ...workspace.draft, ...more },
        });
    const close =
        onCancel ??
        (picking ? (workspace === null ? goBack : () => backToWorkspace()) : closeSheet);
    // The computer whose folders these are (`runners.ts`): the one asked for, or the session's when moving it. Its
    // folders are not this server's: no default folder; its favorites and recent folders are its own.
    // A new session can switch computer under the places (Runs on); moving one keeps its computer, and so does a
    // pick, whose computer the copy sheet chose.
    const [picked, setPicked] = useState(given);
    const runner = changing ? (view.conversation?.runner ?? null) : picked;
    const owner = isOwner(store.state.me);
    const favorites = runner
        ? (store.state.runnerFavorites[runner] ?? [])
        : store.state.folderFavorites;
    const computer = runner
        ? (runners.find((each) => each.id === runner)?.name ??
          view.conversation?.runnerName ??
          "another computer")
        : null;
    const worktreesEnabled = server?.worktreesEnabled !== false;
    const [alwaysDefault, setAlwaysDefault] = useState(
        () => localStorage.getItem(ALWAYS_DEFAULT_KEY) === "1",
    );
    // Where it opens: the folder it was given; else the default folder if pinned, else the folder of the session you
    // are in (Issue #96), when that session is on the computer whose folders show. A session whose worktree was
    // released opens at the default folder (home, on another computer): its folder is gone.
    const initial =
        start ??
        (!picking && worktreeReleasedOf(store.state.conversationId)
            ? runner
                ? "~"
                : (server?.defaultCwd ?? "~")
            : startFolder({
                  picking,
                  changing,
                  runner,
                  sessionRunner: view.conversation?.runner ?? null,
                  sessionCwd: view.agent?.cwd ?? null,
                  alwaysDefault,
                  defaultCwd: server?.defaultCwd ?? null,
              }));
    const [listing, setListing] = useState(null);
    const [failed, setFailed] = useState(null);
    // The folder a click selected (mouse only): Open takes it over the one you are in.
    const [selected, setSelected] = useState(null);
    const [hidden, setHidden] = useState(() => localStorage.getItem(HIDDEN_KEY) === "1");
    const [worktree, setWorktree] = useState(false);
    const [elsewhere, setElsewhere] = useState(false);
    // The new session's extra folders, each `{ path, access }`, and whether the picker for one more shows over this one.
    const [extraFolders, setExtraFolders] = useState([]);
    const [extraPicker, setExtraPicker] = useState(false);
    // Typing a new folder's name, or a path to go to; and a path typed that is not there yet.
    const [naming, setNaming] = useState(false);
    const [editing, setEditing] = useState(null);
    const [missing, setMissing] = useState(null);
    // Why a favorite in `missing` does not open, when it is there but is no folder to open (a link to nothing, a file).
    const [missingWhy, setMissingWhy] = useState(null);
    const [busy, setBusy] = useState(false);
    // Set at once, unlike busy: a second shortcut in the same moment does not start a second session.
    const starting = useRef(false);
    // The key of a worktree start while it can be cancelled: a slow disk can take minutes. Closing the picker does not.
    const [making, setMaking] = useState(null);
    const [saving, setSaving] = useState(false);
    const list = useRef(null);
    const crumbsBox = useRef(null);
    // Only the latest read shows: a slow one answering after a later click is dropped.
    const asked = useRef(0);
    // Letters typed in the list jump to the folder they start; they add up for a moment.
    const typed = useRef({ text: "", at: 0 });
    // Event-time snapshot so keyboard shortcuts and Open never read stale opt-in or target state.
    const live = useRef(null);
    const home = listing?.home ?? server?.home;
    const folder = listing?.path ?? null;
    const dirs = listing?.dirs ?? [];
    const target = selected ?? folder;
    const here = changing && target !== null && target === view.agent?.cwd;
    // A new worktree on this server is checked first (room, place), and Open waits for that check. The check reads
    // this server's folders only: a session on another computer makes its worktree there unchecked.
    const previewing = !changing && !picking && worktree && runner === null;
    const previewEndpoint =
        previewing && target !== null ? `worktree-preview?cwd=${encodeURIComponent(target)}` : null;
    const worktreePreview = useWorktreePreview({
        enabled: previewing,
        endpoint: previewEndpoint,
        worktreesEnabled,
        debounceMs: 120,
    });
    const worktreeBlocked = previewing && !worktreePreview.ready;

    /** The folder Open names changed: a worktree check made for the one before no longer counts. */
    const retarget = (next) => {
        if (live.current && next !== live.current.target) {
            live.current.target = next;
            live.current.ready = false;
        }
    };

    /**
     * Show a folder; `select`, a folder in it to select (the one stepped up from, with a mouse). `keepMissing`: the
     * banner for a folder that is not there stays over this one.
     */
    const load = (path, { showHidden = hidden, select = null, keepMissing = false } = {}) => {
        const ask = ++asked.current;

        const show = (result) => {
            const next = touch ? null : select;

            retarget(next ?? result.path);
            setListing(result);
            setFailed(null);
            setSelected(next);

            if (!keepMissing) {
                setMissing(null);
            }

            setEditing(null);
            setNaming(false);
        };

        // The listing read before (`folder-listings.js`) shows at once; the fresh read replaces it when it comes.
        const kept = folderListings.cached(runner, path, showHidden);

        if (kept) {
            show(kept);
        }

        return folderListings.read(runner, path, showHidden).then(
            (result) => {
                if (ask !== asked.current) {
                    return;
                }

                if (!kept) {
                    show(result);
                } else if (result !== kept) {
                    // Changed meanwhile: the selection stays while its folder is still there.
                    setListing(result);
                    setSelected((now) => {
                        const next =
                            now !== null && result.dirs?.some((dir) => dir.path === now)
                                ? now
                                : null;

                        retarget(next ?? result.path);

                        return next;
                    });
                }
            },
            (error) => {
                if (ask !== asked.current) {
                    return;
                }

                // A favorite that does not open, however, gets the banner, which can remove it.
                if (notThere(error, path) || favorites.includes(path)) {
                    setMissing(path);
                    setMissingWhy(notThere(error, path) ? null : error.message);
                    setEditing(null);

                    // The folder it opens in is gone (or only its old listing showed): home shows under the banner.
                    if ((listing === null || kept) && path !== "~") {
                        load("~", { showHidden, keepMissing: true });
                    }
                } else if (listing || kept) {
                    notify("error", error.message);
                } else {
                    setFailed(error.message);
                }
            },
        );
    };

    // Before the first paint: a listing kept shows with no "Opening…" in between.
    useLayoutEffect(() => {
        load(initial);
    }, [runner]);

    // Read ahead what is likely opened next: the parent, the first folders here, the favorites, and where the other
    // computers' pickers open (Runs on).
    useEffect(() => {
        if (!listing || listing.path === "") {
            return;
        }

        folderListings.ahead(
            [
                ...(listing.parent ? [[runner, listing.parent]] : []),
                ...(listing.dirs ?? []).slice(0, AHEAD_CHILDREN).map((dir) => [runner, dir.path]),
                ...favorites.map((path) => [runner, path]),
                ...(changing || picking ? [] : computerStarts(runner)),
            ],
            hidden,
        );
    }, [listing]);

    // Closed: nothing more is read ahead for it.
    useEffect(() => () => folderListings.ahead([], hidden), []);

    useEffect(() => {
        // The linked computers, for their names and for Runs on, when this tab has not got the list yet.
        if (owner && runners.length === 0) {
            api("runners").then(
                (list) => store.set({ runners: list }),
                () => {},
            );
        }
    }, []);

    // A new folder shows from its top, or with the selected one in view; its path shows to its end. Keys go to the
    // list, with a mouse and keyboard.
    useLayoutEffect(() => {
        if (crumbsBox.current) {
            crumbsBox.current.scrollLeft = crumbsBox.current.scrollWidth;
            markCut(crumbsBox.current);
        }

        const row =
            selected && list.current?.querySelector(`.fp-row[data-path="${CSS.escape(selected)}"]`);

        if (row) {
            row.scrollIntoView({ block: "nearest" });
        } else if (list.current) {
            list.current.scrollTop = 0;
        }

        if (!touch && !naming && editing === null) {
            list.current?.focus({ preventScroll: true });
        }
    }, [folder]);

    useEffect(() => {
        if (selected) {
            list.current
                ?.querySelector(`.fp-row[data-path="${CSS.escape(selected)}"]`)
                ?.scrollIntoView({ block: "nearest" });
        }
    }, [selected]);

    // What a row does, kept current here so the rows (`folder-rows.js`) need not draw again for new handlers.
    const rowActions = useRef(null);

    rowActions.current = {
        click: (path) => {
            if (touch) {
                load(path);

                return;
            }

            // The list keeps the keys: a click gives the row the focus, which the list's keys ignore.
            selectFolder(path);
            list.current?.focus({ preventScroll: true });
        },
        open: (path) => !touch && load(path),
        // The folder the pointer is on is likely opened next.
        hover: (path) => folderListings.soon(runner, path, hidden),
    };

    const up = () => listing?.parent && load(listing.parent, { select: listing.path });

    /** Make a folder and go into it: Open starts there. */
    const make = async (path) => {
        try {
            const made = await api("fs", { path });

            await load(made.path);
        } catch (error) {
            notify("error", error.message);
        }
    };

    const selectFolder = (next) => {
        retarget(next ?? folder);
        setSelected(next);
    };

    const toggleWorktree = (checked) => {
        if (live.current) {
            live.current.worktree = checked;
            live.current.gated = checked && !changing && !picking && runner === null;

            if (checked) {
                live.current.ready = false;
            }
        }

        setWorktree(checked);
    };

    /** Start the session in the folder Open names (or a favorite's), or move this one there. */
    const use = async (path) => {
        const current = live.current;
        const chosen = path === undefined ? current.target : path;

        if (
            chosen === null ||
            starting.current ||
            (changing && chosen === store.state.view.agent?.cwd) ||
            (current.gated && (!current.ready || chosen !== current.target))
        ) {
            return;
        }

        // Return the chosen path without starting or moving a session.
        if (picking) {
            if (onPick !== null) {
                onPick(chosen);
            } else if (workspace !== null) {
                const { add, remove } = workspace.draft;

                backToWorkspace({
                    add: [...new Set([...add, chosen])],
                    remove: remove.filter((each) => each !== chosen),
                });
            } else {
                chooseFolder(chosen);
                goBack();
            }

            return;
        }

        starting.current = true;
        setBusy(true);

        try {
            if (changing) {
                await actions.configure({ cwd: chosen });
                closeSheet();
            } else {
                const start = current.worktree ? uid() : undefined;

                setMaking(start ?? null);
                // A new folder waits for its approval in Pi Pocket (`folder-requests.js`), here as on a runner.
                // With Appearance's Extra folders off, the list does not show, so none go with the session.
                const created = await actions.createSession(chosen, {
                    runner,
                    worktree: current.worktree,
                    start,
                    extraFolders: prefs().pickerExtraFolders === true ? extraFolders : [],
                    otherComputers: elsewhere,
                });

                if (!created) {
                    return;
                }

                navigate(created.id);

                // New in the session list: extensions' filters that are on can make it meet them.
                if (fromList) {
                    sessionStarted(created.id);
                }
            }
        } catch (error) {
            // 499: cancelled, with nothing left of it.
            if (error.status !== 499) {
                notify("error", error.message);
            }
        } finally {
            starting.current = false;
            setBusy(false);
            setMaking(null);
        }
    };

    /** Cancel closes the picker, or first stops the worktree that is being made. */
    const cancel = () => (making === null ? close() : attempt(() => actions.cancelStart(making)));

    live.current = {
        favorites,
        worktree,
        gated: previewing,
        target,
        ready: worktreePreview.ready,
        load,
        use,
    };

    // Each person keeps favorites on the computers they may use.
    const mayStar = canStart() && (!runner || runners.some((each) => each.id === runner));
    const starred = target !== null && favorites.includes(target);

    /** Star or unstar a folder. The list changes when the server says it did, on every device. */
    const setFavorite = (path, on) =>
        attempt(async () => {
            setSaving(true);

            try {
                await api("folder-favorites", { path, starred: on, ...(runner ? { runner } : {}) });

                return true;
            } finally {
                setSaving(false);
            }
        });

    const toggleFavorite = () => {
        setFavorite(target, !starred);
        // The list keeps the keys: the star, off while it saves, would drop the focus to the page.
        list.current?.focus({ preventScroll: true });
    };

    // Ctrl/⌘+1…9 starts a session in a favorite, while this is the New session picker on top. Caught before the
    // app's own keys; Alt+1…9 (sessions) has Alt, so it never gets here.
    useLayoutEffect(() => {
        if (changing || picking || extraPicker) {
            return;
        }

        const shortcut = (event) => {
            const current = live.current;
            const sheet = store.state.sheet;
            const mod = APPLE ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
            const digit = /^Digit([1-9])$/.exec(event.code);
            const favorite = digit && current.favorites[Number(digit[1]) - 1];

            if (
                !mod ||
                !favorite ||
                event.altKey ||
                event.shiftKey ||
                event.isComposing ||
                sheet?.type !== "cwd" ||
                sheet.mode !== "new" ||
                store.state.launcher
            ) {
                return;
            }

            event.preventDefault();
            event.stopImmediatePropagation();

            if (!event.repeat) {
                if (current.gated) {
                    if (favorite !== current.target) {
                        current.load(favorite);
                    } else if (current.ready) {
                        current.use(favorite);
                    }
                } else {
                    current.use(favorite);
                }
            }
        };

        addEventListener("keydown", shortcut, true);

        return () => removeEventListener("keydown", shortcut, true);
    }, [changing, picking, extraPicker]);

    const toggleHidden = () => {
        const next = !hidden;

        localStorage.setItem(HIDDEN_KEY, next ? "1" : "0");
        setHidden(next);

        if (folder !== null) {
            load(folder, { showHidden: next, select: selected });
        }
    };

    const toggleAlwaysDefault = () => {
        const next = !alwaysDefault;

        localStorage.setItem(ALWAYS_DEFAULT_KEY, next ? "1" : "0");
        setAlwaysDefault(next);
    };

    /** A path typed: whole, or from the folder you are in. */
    const goTo = (text) => load(isWholePath(text) ? text : joined(folder, text));

    // The list's keys, as a file dialog's: arrows select, Enter goes into the selected folder (or opens the one you are
    // in), Ctrl+Enter opens, Backspace goes up, letters jump to a folder, and / or ~ starts a path.
    const onKeyDown = (event) => {
        if (event.target !== list.current || event.isComposing) {
            return;
        }

        const at = dirs.findIndex((dir) => dir.path === selected);

        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();

            if (event.altKey && event.key === "ArrowUp") {
                up();

                return;
            }

            const next =
                at < 0
                    ? event.key === "ArrowDown"
                        ? 0
                        : dirs.length - 1
                    : Math.max(
                          0,
                          Math.min(dirs.length - 1, at + (event.key === "ArrowDown" ? 1 : -1)),
                      );

            selectFolder(dirs[next]?.path ?? null);
        } else if (event.key === "Home" || event.key === "End") {
            event.preventDefault();
            selectFolder(dirs[event.key === "Home" ? 0 : dirs.length - 1]?.path ?? null);
        } else if (event.key === "Enter") {
            event.preventDefault();

            if (event.ctrlKey || event.metaKey || at < 0) {
                use();
            } else {
                load(selected);
            }
        } else if (event.key === "Backspace") {
            event.preventDefault();
            up();
        } else if ((event.ctrlKey || event.metaKey) && event.key === "l") {
            event.preventDefault();
            setEditing(folder ?? "");
        } else if (event.key === "/" || event.key === "~") {
            event.preventDefault();
            setEditing(event.key);
        } else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
            const now = Date.now();
            const text =
                (now - typed.current.at < 800 ? typed.current.text : "") + event.key.toLowerCase();
            const found = dirs.find((dir) => dir.name.toLowerCase().startsWith(text));

            typed.current = { text, at: now };

            if (found) {
                selectFolder(found.path);
            }
        }
    };

    /**
     * Start the new session on another computer, or this server (`null`): its folders show instead. The one already
     * chosen changes nothing: its listing stays, since no new read would come to replace it.
     */
    const pick = (id) => {
        if (id === runner) {
            return;
        }

        // The new computer has its own paths, including any extra folders.
        setExtraFolders([]);
        setSelected(null);
        setListing(null);
        setFailed(null);
        setMissing(null);
        setMissingWhy(null);
        setEditing(null);
        setNaming(false);
        setPicked(id);
    };

    const crumbs = folder === null ? [] : crumbsOf(folder, home);
    const pathHint =
        separatorOf(home ?? "") === "\\" ? "A path: ~\\code or D:\\work" : "A path: ~/code or /srv";
    // A released worktree's folder is gone: it leaves the recent folders unless a live session still works there.
    const liveCwds = new Set();
    const releasedCwds = new Set();

    for (const session of store.state.sessions) {
        if ((session.runner ?? null) === (runner ?? null)) {
            (worktreeReleasedOf(session) ? releasedCwds : liveCwds).add(session.cwd);
        }
    }

    const recent = (listing?.recent ?? []).filter(
        (path) => !favorites.includes(path) && (!releasedCwds.has(path) || liveCwds.has(path)),
    );
    const favoriteLabels = recentLabels(favorites, home);
    const labels = recentLabels(recent, home);
    const places = [
        ...(!runner && server?.defaultCwd && server.defaultCwd !== home && server.defaultCwd !== "/"
            ? [
                  {
                      path: server.defaultCwd,
                      name: "Default folder",
                      icon: "folder",
                      pin: !changing && !picking,
                  },
              ]
            : []),
        ...(home ? [{ path: home, name: "Home", icon: "home" }] : []),
        // The computer's top folders: this server lists its own (`/`, or each Windows drive); for another computer,
        // and until the list comes, the drive home is on, or `/`.
        ...(
            listing?.roots ?? [home && separatorOf(home) === "\\" ? `${home.slice(0, 2)}\\` : "/"]
        ).map((root) => ({
            path: root,
            name: root === "/" ? "Computer" : rootName(root),
            icon: "monitor",
        })),
    ];

    // The new session's extra folders, the last part of the places: only for a new session, with Appearance's switch on.
    const showExtras = !changing && !picking && prefs().pickerExtraFolders === true;
    const extraLabels = recentLabels(
        extraFolders.map((each) => each.path),
        home,
    );
    const extrasFull = extraFolders.length >= MAX_EXTRA_FOLDERS;

    /** An extra folder's access, read only or read and write, the other way round. */
    const switchAccess = (path) =>
        setExtraFolders((now) =>
            now.map((each) =>
                each.path === path
                    ? { ...each, access: each.access === "read-write" ? "read" : "read-write" }
                    : each,
            ),
        );

    const removeExtra = (path) =>
        setExtraFolders((now) => now.filter((each) => each.path !== path));

    /**
     * An extra folder among the places: not a place to go to, so its name is no button. Its access shows as a word a
     * tap switches, and its remove button shows as the default workspace's pin does.
     */
    const extra = (each, label) => {
        const write = each.access === "read-write";
        const short = shortPath(each.path, home);

        return html`<div key=${each.path} class="fp-place-row fp-extra" title=${short}>
            <${Icon} name="folder" size=${15} />
            <span class="fp-extra-name">${label}</span>
            <button
                type="button"
                class=${`fp-extra-access ${write ? "write" : ""}`}
                title=${write ? "Read and write" : "Read only"}
                aria-label=${
                    write
                        ? `Read and write: ${each.path}. Switch to read only`
                        : `Read only: ${each.path}. Switch to read and write`
                }
                disabled=${busy}
                onClick=${() => switchAccess(each.path)}
            >
                ${write ? "Write" : "Read"}
            </button>
            <button
                type="button"
                class="fp-pin fp-extra-remove"
                title="Remove extra folder"
                aria-label=${`Remove ${each.path}`}
                disabled=${busy}
                onClick=${() => removeExtra(each.path)}
            >
                <${Icon} name="close" size=${13} />
            </button>
        </div>`;
    };

    const place = (path, name, icon, key = null, pin = false) => {
        const button = html`<button
            key=${pin ? undefined : path}
            type="button"
            class=${`fp-place ${path === folder ? "on" : ""}`}
            title=${shortPath(path, home)}
            aria-current=${path === folder ? "location" : undefined}
            onClick=${() => load(path)}
        >
            <${Icon} name=${icon} size=${15} />
            <span>${name}</span>
            ${key && html`<span class="fp-key">${key}</span>`}
        </button>`;

        if (!pin) {
            return button;
        }

        return html`<div key=${path} class="fp-place-row">
            ${button}
            <button
                type="button"
                class=${`fp-pin ${alwaysDefault ? "on" : ""}`}
                aria-pressed=${alwaysDefault ? "true" : "false"}
                title=${alwaysDefault ? "Always open new sessions here" : "Open new sessions here by default"}
                aria-label=${alwaysDefault ? "Always open new sessions here" : "Open new sessions here by default"}
                onClick=${toggleAlwaysDefault}
            >
                <${Icon} name="pin" size=${13} />
            </button>
        </div>`;
    };

    if (extraPicker) {
        return html`<${CwdSheet}
            mode="pick"
            runner=${runner}
            start=${folder}
            title="Choose an extra folder"
            onCancel=${() => setExtraPicker(false)}
            onPick=${(path) => {
                setExtraPicker(false);

                // A folder added starts read only: a tap on its access gives it read and write.
                if (!extraFolders.some((each) => each.path === path)) {
                    setExtraFolders([...extraFolders, { path, access: "read" }]);
                } else {
                    notify("error", "This extra folder is already added.");
                }
            }}
        />`;
    }

    return html`<${Sheet}
        title=${
            title ??
            (picking
                ? "Add a folder"
                : (changing ? "Move this session: pick a folder" : "New session: pick a folder") +
                  (computer ? ` on ${computer}` : ""))
        }
        onClose=${close}
        wide=${true}
        size="wide"
        className="folder-sheet"
    >
        <div class="fp-bar">
            <button
                type="button"
                class="icon-button"
                aria-label="Up one folder"
                title="Up one folder (Backspace)"
                disabled=${!listing?.parent}
                onClick=${up}
            >
                <${Icon} name="up" size=${18} />
            </button>
            ${
                editing !== null
                    ? html`<${LineInput}
                          class="fp-path-input"
                          value=${editing}
                          placeholder=${pathHint}
                          label="Go to a path"
                          onSubmit=${goTo}
                          onCancel=${() => {
                              setEditing(null);
                              list.current?.focus({ preventScroll: true });
                          }}
                      />`
                    : html`<nav
                          class="fp-crumbs"
                          ref=${crumbsBox}
                          onScroll=${(event) => markCut(event.currentTarget)}
                          aria-label="Folder"
                          title="Click the path's end to type one (Ctrl+L)"
                      >
                          ${crumbs.map((crumb, index) =>
                              index === crumbs.length - 1
                                  ? html`<button
                                        key=${crumb.path}
                                        type="button"
                                        class="fp-crumb here"
                                        aria-current="location"
                                        aria-label=${`${crumb.name}: type a path`}
                                        onClick=${() => setEditing(folder)}
                                    >
                                        ${crumb.name}
                                    </button>`
                                  : html`<button
                                            key=${crumb.path}
                                            type="button"
                                            class="fp-crumb"
                                            onClick=${() => load(crumb.path)}
                                        >
                                            ${crumb.name}
                                        </button>
                                        <${Icon}
                                            key=${`${crumb.path}/`}
                                            name="chevron"
                                            size=${11}
                                            class="fp-sep"
                                        />`,
                          )}
                      </nav>`
            }
            ${
                !runner &&
                html`<button
                    type="button"
                    class="button small fp-new"
                    disabled=${folder === null}
                    onClick=${() => {
                        setEditing(null);
                        setNaming(true);
                    }}
                >
                    <${Icon} name="plus" size=${14} /> New folder
                </button>`
            }
        </div>
        ${
            missing !== null &&
            html`<div class="folder-missing">
                <span>
                    ${missingWhy ?? html`<span class="mono">${shortPath(missing, home)}</span> isn't there.`}
                </span>
                <span class="fp-missing-actions">
                    ${
                        missingWhy === null &&
                        !runner &&
                        html`<button class="button small" onClick=${() => make(missing)}>
                            Create it
                        </button>`
                    }
                    ${
                        // A favorite that is gone is unstarred here: the star acts only on a folder that opens.
                        mayStar &&
                        favorites.includes(missing) &&
                        html`<button
                            class="button small"
                            disabled=${saving}
                            onClick=${() =>
                                setFavorite(missing, false).then(
                                    (done) => done && setMissing(null),
                                )}
                        >
                            Remove from favorites
                        </button>`
                    }
                    <button
                        class="icon-button"
                        aria-label="Never mind"
                        onClick=${() => setMissing(null)}
                    >
                        <${Icon} name="close" size=${15} />
                    </button>
                </span>
            </div>`
        }
        <div class="fp-main">
            <div class="fp-side">
                <nav class="fp-places" aria-label="Places">
                    ${places.map((each) => place(each.path, each.name, each.icon, null, each.pin))}
                    ${favorites.length > 0 && html`<div class="fp-places-title">Favorites</div>`}
                    ${favorites.map((path, index) =>
                        place(
                            path,
                            favoriteLabels[index],
                            "star",
                            !changing && !picking && !touch && index < 9
                                ? `${APPLE ? "⌘" : "Ctrl+"}${index + 1}`
                                : null,
                        ),
                    )}
                    ${recent.length > 0 && html`<div class="fp-places-title">Recent</div>`}
                    ${recent.map((path, index) => place(path, labels[index], "folder"))}
                    ${
                        showExtras &&
                        html`<div class="fp-places-title">Extra folders</div>
                            ${extraFolders.map((each, index) => extra(each, extraLabels[index]))}
                            <button
                                type="button"
                                class="fp-place fp-extra-add"
                                title=${extrasFull ? `${MAX_EXTRA_FOLDERS} folders added` : undefined}
                                disabled=${busy || extrasFull}
                                onClick=${() => setExtraPicker(true)}
                            >
                                <${Icon} name="plus" size=${15} />
                                <span>Add folder…</span>
                            </button>`
                    }
                </nav>
                ${
                    !changing &&
                    !picking &&
                    runners.length > 0 &&
                    html`<div class="fp-runs" role="group" aria-label="Runs on">
                        <${RunsOn} runner=${runner} runners=${runners} onPick=${pick} />
                    </div>`
                }
            </div>
            <div
                class="fp-list"
                ref=${list}
                role="listbox"
                aria-label="Folders"
                tabindex="0"
                onKeyDown=${onKeyDown}
            >
                ${
                    naming &&
                    html`<${LineInput}
                        class="fp-naming"
                        placeholder="Folder name"
                        label="The new folder's name"
                        onSubmit=${(name) => make(joined(folder, name))}
                        onCancel=${() => {
                            setNaming(false);
                            list.current?.focus({ preventScroll: true });
                        }}
                    />`
                }
                ${failed && html`<p class="fp-note">${failed}</p>`}
                ${!listing && !failed && html`<p class="fp-note">Opening…</p>`}
                <${FolderRows}
                    dirs=${dirs}
                    selected=${selected}
                    touch=${touch}
                    actions=${rowActions}
                />
                ${listing && dirs.length === 0 && html`<p class="fp-note">No folders in here.</p>`}
            </div>
        </div>
        <div class="fp-foot">
            <div class="fp-target" title=${target ? shortPath(target, home) : ""}>
                <span class="muted">Folder:</span>
                <span class="mono"><bdi>${target ? shortPath(target, home) : "…"}</bdi></span>
                ${
                    mayStar &&
                    target !== null &&
                    html`<button
                        type="button"
                        class=${`icon-button fp-star ${starred ? "on" : ""}`}
                        aria-pressed=${starred ? "true" : "false"}
                        aria-label=${starred ? "Remove from favorites" : "Add to favorites"}
                        title=${starred ? "Remove from favorites" : "Add to favorites"}
                        disabled=${saving}
                        onClick=${toggleFavorite}
                    >
                        <${Icon} name="star" size=${15} />
                    </button>`
                }
            </div>
            ${
                previewing &&
                html`<${WorktreePreview}
                    active=${true}
                    state=${worktreePreview}
                    owner=${owner}
                    compact=${true}
                />`
            }
            <div class="fp-options">
                ${
                    !changing &&
                    !picking &&
                    html`<label
                        class=${`check${!worktreesEnabled && !worktree ? " disabled" : ""}`}
                        title=${
                            !worktreesEnabled && !worktree
                                ? "New worktrees are turned off by the owner"
                                : "The session gets a branch of its own, apart from this folder"
                        }
                    >
                        <input
                            type="checkbox"
                            checked=${worktree}
                            disabled=${!worktreesEnabled && !worktree}
                            onChange=${(event) => toggleWorktree(event.currentTarget.checked)}
                        />
                        Own git worktree${
                            !worktreesEnabled && !worktree
                                ? html` <span class="muted small">(turned off)</span>`
                                : ""
                        }
                    </label>`
                }
                ${
                    !changing &&
                    !picking &&
                    otherComputersOffered() &&
                    html`<label
                        class="check fp-elsewhere"
                        title="Pi may start subagents and linked teammates on your other computers, with your rights there"
                    >
                        <input
                            type="checkbox"
                            checked=${elsewhere}
                            onChange=${(event) => setElsewhere(event.currentTarget.checked)}
                        />
                        Start subagents and linked teammates on other computers
                    </label>`
                }
                <label class="check">
                    <input type="checkbox" checked=${hidden} onChange=${toggleHidden} /> Show hidden
                </label>
                ${
                    !changing &&
                    !picking &&
                    runners.length > 0 &&
                    runnersOffered() &&
                    html`<button
                        type="button"
                        class="link small fp-link"
                        onClick=${() => openSheet({ type: "access", view: "computer" })}
                    >
                        Manage computers…
                    </button>`
                }
                ${
                    !changing &&
                    !picking &&
                    piSessionsAvailable(runner) &&
                    html`<button
                        type="button"
                        class="link small fp-link"
                        onClick=${() => openSheet({ type: "pi-sessions", runner })}
                    >
                        Continue a Pi session…
                    </button>`
                }
            </div>
            <div class="fp-buttons">
                <button type="button" class="button" onClick=${cancel}>Cancel</button>
                <button
                    type="button"
                    class="button primary"
                    title=${touch ? undefined : "Ctrl+Enter"}
                    disabled=${target === null || busy || here || worktreeBlocked}
                    onClick=${() => use()}
                >
                    ${
                        here
                            ? "Already here"
                            : picking
                              ? "Add"
                              : changing
                                ? "Move here"
                                : making
                                  ? "Starting…"
                                  : "Open"
                    }
                </button>
            </div>
        </div>
    <//>`;
}
