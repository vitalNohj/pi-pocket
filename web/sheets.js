// The open sheet: which component shows it. The sheets themselves are in web/sheets/, and a few beside their features
// (chat.js, share.js).
import { useLayoutEffect, useRef } from "preact/hooks";
import { isOwner } from "./roles.js";
import { ChatSheet } from "./chat.js";
import { ComposerMoreSheet } from "./composer-more.js";
import { ExtensionSheet, onExtensionsGone } from "./extension-ui.js";
import { RailPage } from "./places-rail.js";
import { ShareSheet } from "./share.js";
import { AppearanceSheet } from "./sheets/appearance.js";
import { WidgetSheet } from "./sheets/widgets.js";
import { BackgroundSheet } from "./sheets/background.js";
import { ExtensionsContent, ExtensionsSheet } from "./sheets/extensions.js";
import { FileSheet } from "./sheets/file.js";
import { FindSheet } from "./sheets/find.js";
import {
    galleryAvailable,
    GalleryShareSheet,
    GallerySheet,
    GallerySourceSheet,
    GalleryUpdateSheet,
} from "./sheets/gallery.js";
import { ForkSessionSheet } from "./sheets/copy.js";
import { CwdSheet } from "./sheets/folder.js";
import { ExtraFoldersSheet } from "./sheets/extra-folders.js";
import { KeepWarmSheet } from "./sheets/keep-warm.js";
import { WorkspaceSheet, WorkspaceStart, WorkspaceSwitcher } from "./sheets/workspaces.js";
import { MemorySheet } from "./sheets/memory.js";
import { MenuSheet, PlacesSheet } from "./sheets/menu.js";
import { MessageSheet } from "./sheets/message.js";
import { ModelPicker } from "./sheets/model.js";
import { ModelsSheet } from "./sheets/models.js";
import { OwnerSetupSheet } from "./sheets/owner-setup.js";
import { InviteSheet } from "./sheets/people.js";
import { AccessSheet } from "./sheets/access-sheet.js";
import { SessionShareSheet } from "./sheets/session-share.js";
import { PlanSheet } from "./sheets/plan.js";
import { AuthDialog, ProvidersSheet } from "./sheets/providers.js";
import { UsageSheet } from "./sheets/usage.js";
import { HooksSheet } from "./sheets/hooks.js";
import { SchedulesSheet } from "./sheets/schedules.js";
import { SessionSheet } from "./sheets/session.js";
import { ShortcutsSheet } from "./sheets/shortcuts.js";
import { SpendSheet } from "./sheets/spend.js";
import { TextSheet } from "./sheets/text.js";
import {
    ArtifactsSheet,
    ArtifactShareSheet,
    ArtifactViewer,
    ImageViewer,
} from "./sheets/viewers.js";
import { PiSessionSheet, PiSessionsSheet, piSessionsAvailable } from "./sheets/pi-sessions.js";
import { WorktreeSheet } from "./sheets/worktree.js";
import { TrustSheet } from "./trust.js";
import { addLayer, goBack, removeLayer } from "./back.js";
import { actions, openSheet, restoreViewer, store } from "./store.js";
import { viewerMiniGone, viewerSheet } from "./panel-state.js";
import { BOTTOM_SHEETS, Boundary, html, SheetBack, SheetInfo, usePresence } from "./ui.js";

// ─── Back ─────────────────────────────────────────────────────────────────────────

// Identity must not change when Installed turns the gallery module on or off.
const isHubDetail = (sheet) => ["gallery-entry", "extension-detail"].includes(sheet.type);
const isNavigation = (sheet) => ["menu", "activity", "tools", "account"].includes(sheet.type);
const isRailDestination = (sheet) => ["activity", "tools", "account"].includes(sheet.type);
const isExtensionHub = (sheet) =>
    ["extensions", "gallery"].includes(sheet.type) || isHubDetail(sheet);

/** True when `sheet` is a navigation view rooted in a left-rail destination (Activity, Tools, Account). */
export function isRailNavigation(sheet) {
    if (!sheet || !isNavigation(sheet)) {
        return false;
    }

    const navRoot = trail.find((step) => isNavigation(step.sheet))?.sheet ?? sheet;

    return isRailDestination(navRoot);
}

/** A hub selection is one step back, even when desktop browsing changes the selected entry. */
const sheetKey = (sheet) =>
    isExtensionHub(sheet)
        ? `extension-hub:${isHubDetail(sheet) ? "entry" : "list"}`
        : `${sheet.type}:${sheet.section ?? sheet.entryId ?? sheet.id ?? ""}`;

/**
 * The sheets opened one from another, oldest first (the menu, then the model picker it opened): each is a step back,
 * so back from one shows the sheet before it. `{ key, sheet, layer }`.
 */
const trail = [];
/** The conversation the trail's sheets were opened in: another one (a notice's link, with its sheet) starts afresh. */
let trailIn = store.state.conversationId;
// Opening again during the exit must mount a fresh sheet, even when both changes render together.
let opening = 0;
// Track synchronous Launcher -> Sheet handoffs (close launcher, then openSheet in the same turn) so the scrim stays steady.
let launcherWasOpen = Boolean(store.state.launcher);
let launcherJustClosed = false;
let openedFromLauncher = 0;

store.subscribe(({ sheet, conversationId, launcher }) => {
    const nextLauncher = Boolean(launcher);

    if (launcherWasOpen && !nextLauncher) {
        launcherJustClosed = true;
        queueMicrotask(() => {
            launcherJustClosed = false;
        });
    }

    launcherWasOpen = nextLauncher;

    if (
        !sheet ||
        conversationId !== trailIn ||
        (sheet.navigationRoot && !trail.some((step) => step.sheet === sheet))
    ) {
        trailIn = conversationId;

        for (const step of trail.splice(0)) {
            removeLayer(step.layer);
        }
    }

    if (!sheet) {
        return;
    }

    const key = sheetKey(sheet);
    const at = trail.findIndex((step) => step.key === key);

    // The same sheet, or one opened before it, shown again: the steps after it are gone.
    if (at !== -1) {
        for (const step of trail.splice(at + 1)) {
            removeLayer(step.layer);
        }

        trail[at].sheet = sheet;

        return;
    }

    if (trail.length === 0) {
        opening++;

        if (launcherJustClosed) {
            openedFromLauncher = opening;
        }
    }

    const step = { key, sheet, layer: null };

    step.layer = addLayer(() => {
        const index = trail.indexOf(step);

        if (index !== -1) {
            trail.splice(index);
        }

        store.set({ sheet: trail.at(-1)?.sheet ?? null });
    });
    trail.push(step);
});

// A module turned off: its sheets under the one open come out of the trail, with their steps back, so back never shows
// one of a module that is gone. Its sheet that is open closes (`extension-ui.js`), and the whole trail with it.
onExtensionsGone((gone) => {
    const went = trail.filter((each) => each.sheet.type === "ext" && gone(each.sheet.module));

    for (const step of went) {
        trail.splice(trail.indexOf(step), 1);
        removeLayer(step.layer);
    }
});

// ─── Focus ────────────────────────────────────────────────────────────────────────

/** What had focus when a sheet opened over the app: it has it again when the last sheet closes. */
let opener = null;
let focusRoot = null;
/** What last had focus outside the sheets and the launcher: a sheet the launcher opens goes back there. */
let lastFocus = null;

addEventListener("focusin", (event) => {
    if (!event.target.closest?.(".sheet-host, .launcher-overlay, .assistant-overlay")) {
        lastFocus = event.target;
    }
});

store.subscribe(({ sheet, launcher }) => {
    if (sheet && (!opener || (sheet.navigationRoot && sheet !== focusRoot))) {
        const active = document.activeElement;
        const candidate =
            active && active !== document.body
                ? active.closest(".launcher-overlay")
                    ? lastFocus
                    : active
                : null;

        // A different rail button can replace a docked drawer without first closing it.
        if (!opener || (candidate && !candidate.closest(".sheet-host"))) {
            opener = candidate;
        }

        focusRoot = sheet;
    } else if (!sheet && opener) {
        // Crossing the sidebar breakpoint replaces the rail, not the destination it opened.
        const nav = opener.dataset?.nav;
        const back =
            !opener.isConnected && nav
                ? document.querySelector(`.places-rail [data-nav="${CSS.escape(nav)}"]`)
                : opener;
        const active = document.activeElement;

        opener = null;
        focusRoot = null;

        // Unless something else took focus meanwhile (a session the sheet opened), or a phone's keyboard would pop up.
        if (
            (active === null || active === document.body || active.closest(".sheet-host")) &&
            !launcher &&
            back?.isConnected &&
            !back.closest(".sheet-host") &&
            !(
                matchMedia("(pointer: coarse)").matches &&
                back.matches("input, textarea, [contenteditable]")
            )
        ) {
            back.focus({ preventScroll: true });
        }
    }
});

/**
 * Rail-rooted navigation (Activity, Tools, Account, and sub-sections opened from them) docked inside
 * the open left sidebar in place of the session list.
 */
export function SidebarNavigation() {
    const sheet = store.state.sheet;

    if (!isRailNavigation(sheet)) {
        return null;
    }

    const key = `${sheet.type}:${sheet.section ?? sheet.entryId ?? sheet.id ?? sheet.pipId ?? ""}`;
    const navigationTrail = trail.some((step) => isNavigation(step.sheet));

    return html`<div
        class="sheet-host"
        data-navigation="sidebar"
        data-navigation-side="left"
        data-navigation-trail=${navigationTrail || undefined}
    >
        <${SheetBack.Provider} value=${trail.length > 1 ? goBack : null}>
            <${SheetInfo.Provider}
                value=${{
                    type: sheet.type,
                    navigation: "sidebar",
                    navigationSide: "left",
                    navigationTrail,
                    closing: false,
                }}
            >
                <${Boundary} key=${key} reset=${sheet}>${sheetBody(sheet)}<//>
            <//>
        <//>
    </div>`;
}

const sheetExitMs = () => (BOTTOM_SHEETS.matches ? 200 : 160);

const surfaceKind = (sheet, navigation) => {
    if (navigation === "over") {
        return "nav-over";
    }

    if (sheet.type === "viewer" || sheet.type === "image") {
        return "viewer";
    }

    if (
        sheet.type === "model" ||
        sheet.type === "branch" ||
        (sheet.type === "session" && Boolean(sheet.at)) ||
        (sheet.type === "usage" && !BOTTOM_SHEETS.matches)
    ) {
        return "pop";
    }

    return "modal";
};

const navigationMode = (sheet) => (isNavigation(sheet) ? "over" : undefined);

const hasScrim = (kind) => kind === "modal" || kind === "nav-over";

export function sheetScrimState(sheet, { sidebarOpen = false } = {}) {
    if (store.state.auth && sheet?.type !== "providers") {
        return "modal";
    }

    if (!sheet || (sidebarOpen && isRailNavigation(sheet))) {
        return null;
    }

    const kind = surfaceKind(sheet, navigationMode(sheet));

    return hasScrim(kind) ? "modal" : kind === "pop" || kind === "viewer" ? kind : null;
}

function AuthDialogHost({ shown }) {
    const [auth, leaving] = usePresence(shown ? store.state.auth : null, sheetExitMs());

    if (!auth) {
        return null;
    }

    return html`<div
        class=${`sheet-host ${leaving ? "leaving" : ""}`}
        data-transition="open"
        data-scrim="fresh"
        data-under-launcher=${(Boolean(store.state.launcher) && !leaving) || undefined}
        inert=${leaving}
    >
        <${SheetInfo.Provider}
            value=${{
                type: "auth",
                standalone: true,
                closing: Boolean(leaving),
            }}
        >
            <${AuthDialog} auth=${auth} />
        <//>
    </div>`;
}

/**
 * The open sheet, if any. A sheet that closes stays a moment longer, marked as leaving, so it can animate out; one sheet
 * replacing another hands off cleanly while keeping the scrim calm when both share one.
 */
export function Sheets({ sidebarOpen = false }) {
    const open = store.state.sheet;
    const docked = sidebarOpen && isRailNavigation(open);
    // The artifact viewer has a host of its own (`ViewerHost`), which keeps it when it is minimized.
    const activeSheet = docked || viewerSheet(open) ? null : open;
    const shown = useRef(null);
    const [sheet, leaving] = usePresence(activeSheet, docked ? 0 : sheetExitMs());
    const lastNavSide = useRef(undefined);
    const auth = html`<${AuthDialogHost} shown=${Boolean(store.state.auth) && sheet?.type !== "providers"} />`;

    if (!sheet) {
        shown.current = null;

        return auth;
    }

    const key = isExtensionHub(sheet)
        ? `${opening}:extension-hub`
        : `${opening}:${sheet.type}:${sheet.section ?? sheet.entryId ?? sheet.id ?? sheet.pipId ?? ""}`;
    const navigationTrail = trail.some((step) => isNavigation(step.sheet));
    // Navigation floats over the app and never takes the layout's width: the session menu as a dropdown under its button
    // on a desktop (`navigation-layout.css`), a drawer or a bottom sheet on narrower screens.
    const navigation = navigationMode(sheet);
    const navRoot = trail.find((step) => isNavigation(step.sheet))?.sheet ?? sheet;
    const navigationSide = navigation
        ? leaving
            ? (lastNavSide.current ?? (isRailDestination(navRoot) ? "left" : "right"))
            : isRailDestination(navRoot)
              ? "left"
              : "right"
        : undefined;
    const kind = surfaceKind(sheet, navigation);
    const depth = trail.length;

    // Keep the entrance and handoff decision for this mounted body. Back to the first step is a swap too.
    if (shown.current?.key !== key || (!leaving && shown.current.kind !== kind)) {
        const previous = shown.current;
        // Another destination starts a fresh Back trail, but shares the same floating frame.
        const switched =
            sheet.navigationRoot &&
            kind === "nav-over" &&
            previous?.kind === kind &&
            !previous.leaving;
        const swapped = previous?.opening === opening || switched;
        const transition = !swapped
            ? "open"
            : depth > previous.depth
              ? "forward"
              : depth < previous.depth
                ? "back"
                : "replace";
        const scrim = !swapped
            ? openedFromLauncher === opening && hasScrim(kind)
                ? "keep"
                : "fresh"
            : hasScrim(kind) && !hasScrim(previous.kind)
              ? "fresh"
              : "keep";

        shown.current = { key, opening, depth, kind, swapped, transition, scrim };
    }

    shown.current.leaving = leaving;

    if (navigationSide !== undefined && !leaving) {
        lastNavSide.current = navigationSide;
    }

    return html`<div
        class=${`sheet-host ${leaving ? "leaving" : ""}`}
        data-swapped=${shown.current.swapped || undefined}
        data-transition=${shown.current.transition}
        data-scrim=${shown.current.scrim}
        data-navigation=${navigation}
        data-navigation-side=${navigationSide}
        data-navigation-trail=${navigationTrail || undefined}
        data-under-launcher=${(Boolean(store.state.launcher) && !leaving) || undefined}
        inert=${leaving}
    >
        <${SheetBack.Provider} value=${trail.length > 1 ? goBack : null}>
            <${SheetInfo.Provider}
                value=${{
                    type: sheet.type,
                    navigation,
                    navigationSide,
                    navigationTrail,
                    closing: Boolean(leaving),
                }}
            >
                <${Boundary} key=${key} reset=${sheet}>${sheetBody(sheet)}<//>
            <//>
        <//>
    </div>
    ${auth}`;
}

/** How wide the minimized viewer's preview is: on a phone, and on a wider screen. */
const MINI_WIDTH = { narrow: 120, wide: 200 };
const MINI_RATIO = 1.25;

/**
 * The artifact viewer, open (its sheet, `type: "viewer"`) or minimized (`viewerMini`, `minimizeViewer`). One host for
 * both, so minimizing keeps the same viewer and frame: it shrinks, as it is, to a small picture in the corner under the
 * top bar, with the conversation and its message box free around it. The picture is one button that shows it again; the
 * viewer under it takes no tap, key, or focus (`inert`). Its version, and the page in its frame (scroll, a place in it),
 * stay as they were, and so does its Back and Forward history, which belongs to its sheet. A viewer for another artifact
 * takes its place, and a link to this one starts again at the version it names (a new sheet); leaving the session drops
 * it.
 */
export function ViewerHost() {
    const state = store.state;
    const { sheet, view } = state;
    const open = viewerSheet(sheet);
    const mini = !open && !viewerMiniGone(state) ? (state.viewerMini?.sheet ?? null) : null;
    const [shown, leaving] = usePresence(open ?? mini, 200);
    const host = useRef(null);
    const wasMini = useRef(false);

    if (!leaving) {
        wasMini.current = mini !== null;
    }

    const minimized = leaving ? wasMini.current : mini !== null;

    // Its size full screen, and what the preview shows of it: the page's top, the head left out. The viewer keeps that
    // size while it is small, so the page in its frame lays out as it did. Measured again when the window gets wider
    // or narrower, not when only its height changes (a phone's keyboard comes up for the message box).
    useLayoutEffect(() => {
        const element = host.current;

        if (!minimized || !element) {
            return undefined;
        }

        const root = document.documentElement;
        let measured = -1;

        const measure = () => {
            const width = root.clientWidth;

            if (width === measured) {
                return;
            }

            measured = width;

            const height = root.clientHeight;
            // Everything above the page: its head, and Back and Forward under it when it has them.
            const page = element.querySelector(".viewer > iframe, .viewer-gone");
            const head =
                page?.offsetTop ?? element.querySelector(".viewer-head")?.offsetHeight ?? 0;
            const box = width < 700 ? MINI_WIDTH.narrow : MINI_WIDTH.wide;
            const scale = box / width;
            const tall = Math.round(Math.min((height - head) * scale, box * MINI_RATIO));

            for (const [name, value] of [
                ["--mini-w", `${box}px`],
                ["--mini-h", `${Math.max(48, tall)}px`],
                ["--mini-s", String(scale)],
                ["--mini-vw", `${width}px`],
                ["--mini-vh", `${height}px`],
                ["--mini-head", `${head}px`],
            ]) {
                element.style.setProperty(name, value);
            }
        };

        measure();
        addEventListener("resize", measure);

        return () => removeEventListener("resize", measure);
    }, [minimized]);

    if (!shown || !view.conversation || (leaving && minimized)) {
        return null;
    }

    const title = view.artifacts.find((each) => each.id === shown.id)?.title ?? shown.id;

    // Keys go on to the message box where a keyboard is at hand; on a touch screen, nowhere, so none pops up. Either way
    // the viewer's sheet does not take the preview's button for what to focus when it closes.
    const show = () => {
        const box = document.querySelector('[data-part="composer"] textarea');

        if (box && !matchMedia("(pointer: coarse)").matches) {
            box.focus({ preventScroll: true });
        } else {
            document.activeElement?.blur?.();
        }

        restoreViewer();
    };

    return html`<div
        class=${`sheet-host viewer-host ${minimized ? "minimized" : ""} ${leaving ? "leaving" : ""}`}
        data-part="viewer-host"
        inert=${leaving}
        ref=${host}
    >
        <${Boundary} key=${`viewer:${view.conversation.id}:${shown.id}`} reset=${shown}>
            <${ArtifactViewer} sheet=${shown} mini=${minimized} />
        <//>
        ${
            minimized &&
            html`<button
                type="button"
                class="viewer-mini"
                data-part="viewer-mini"
                aria-label=${`Show “${title}” again`}
                title=${title}
                onClick=${show}
            ></button>`
        }
    </div>`;
}

function sheetBody(sheet) {
    const { view } = store.state;
    let body = null;

    switch (sheet.type) {
        case "appearance":
            body = html`<${AppearanceSheet} />`;
            break;
        case "shortcuts":
            body = html`<${ShortcutsSheet} />`;
            break;
        case "model":
            body = html`<${ModelPicker} />`;
            break;
        case "cwd":
            body = html`<${CwdSheet}
                mode=${sheet.mode}
                fromList=${sheet.fromList === true}
                runner=${sheet.runner ?? null}
                start=${sheet.start ?? null}
                title=${sheet.title ?? null}
                workspace=${sheet.workspace}
            />`;
            break;
        case "extra-folders":
            body =
                view.conversation?.id === sheet.id
                    ? html`<${ExtraFoldersSheet} key=${sheet.id} conversation=${view.conversation} />`
                    : null;
            break;
        case "workspaces":
            body = html`<${WorkspaceSwitcher} />`;
            break;
        case "workspace-start":
            body = html`<${WorkspaceStart}
                id=${sheet.id}
                from=${sheet.from}
                fromList=${sheet.fromList === true}
            />`;
            break;
        case "workspace":
            body = html`<${WorkspaceSheet}
                key=${JSON.stringify([sheet.id, sheet.draft])}
                id=${sheet.id}
                draft=${sheet.draft}
            />`;
            break;
        case "plan-draft":
            body = html`<${PlanSheet} key=${`${sheet.id}:${sheet.draft.rev}`} sheet=${sheet} />`;
            break;
        case "artifacts":
            body = html`<${ArtifactsSheet} />`;
            break;
        case "widgets":
        case "widget-edit":
        case "widget-share":
        case "widget-delete":
            body = html`<${WidgetSheet} key=${sheet.type} sheet=${sheet} />`;
            break;
        case "artifact-share":
            body = view.conversation
                ? html`<${ArtifactShareSheet} id=${sheet.id} version=${sheet.version} back=${sheet.back} />`
                : null;
            break;
        case "providers":
            body = html`<${ProvidersSheet} />`;
            break;
        case "models":
            body = html`<${ModelsSheet} focus=${sheet.focus ?? null} />`;
            break;
        // Only the owner has any: the menu's Providers is theirs too.
        case "keep-warm":
            body = html`<${KeepWarmSheet} />`;
            break;
        // Provider usage is the owner's, not a shared server setting.
        case "usage":
            body = isOwner(store.state.me) ? html`<${UsageSheet} />` : null;
            break;
        case "extensions":
        case "gallery":
        case "gallery-entry":

        case "extension-detail": {
            const origin =
                sheet.origin ??
                (["gallery", "gallery-entry"].includes(sheet.type) ? "gallery" : "extensions");
            const tab = sheet.tab ?? (origin === "gallery" ? "discover" : "installed");
            const selectedFile = sheet.type === "extension-detail" ? sheet.file : null;
            // Source, review, and standalone management can remount the library. Its list step owns the return position.
            const list = trail.find((step) => step.key === "extension-hub:list");
            const bookmark = list && (list.library ??= {});
            const onSelect = (file) => openSheet({ type: "extension-detail", file, tab, origin });
            const onBack = () => openSheet({ type: origin, tab });

            body = galleryAvailable()
                ? html`<${GallerySheet}
                      selected=${sheet.type === "gallery-entry" ? sheet.id : null}
                      selectedFile=${selectedFile}
                      bookmark=${bookmark}
                      tab=${tab}
                      origin=${origin}
                      onSelect=${onSelect}
                      onBack=${onBack}
                      Management=${ExtensionsContent}
                  />`
                : html`<${ExtensionsSheet}
                      selectedFile=${selectedFile}
                      bookmark=${bookmark}
                      onSelect=${onSelect}
                      onBack=${onBack}
                  />`;
            break;
        }

        case "gallery-source":
            body = galleryAvailable()
                ? html`<${GallerySourceSheet} key=${sheet.id} name=${sheet.id} />`
                : null;
            break;
        case "gallery-update":
            body = galleryAvailable()
                ? html`<${GalleryUpdateSheet} key=${sheet.id} name=${sheet.id} />`
                : null;
            break;
        case "gallery-share":
            body = galleryAvailable()
                ? html`<${GalleryShareSheet}
                      key=${sheet.id}
                      file=${sheet.id}
                      theme=${sheet.theme === true}
                  />`
                : null;
            break;
        // A sheet an extension's browser module added (`extension-ui.js`).
        case "ext":
            body = html`<${ExtensionSheet} sheet=${sheet} />`;
            break;
        case "image":
            body = html`<${ImageViewer} src=${sheet.src} alt=${sheet.alt} />`;
            break;
        case "invite":
            body = html`<${InviteSheet} session=${sheet.session ?? null} />`;
            break;
        case "session-share":
            body = html`<${SessionShareSheet} id=${sheet.id} />`;
            break;
        case "owner-setup":
            body = html`<${OwnerSetupSheet} />`;
            break;
        // People and computers, and who has what where (`access-sheet.js`): `view` "person", "computer", "settings".
        case "access":
            body = html`<${AccessSheet} />`;
            break;
        case "activity":
        case "tools":
        case "account":
            body = html`<${RailPage} type=${sheet.type} />`;
            break;
        case "menu":
            body = html`<${MenuSheet} section=${sheet.section} places=${!sheet.fromPlaces} />`;
            break;
        // Session menu → Fork: the copy sheet for the whole session (`copy.js`).
        case "fork":
            body = store.state.sessions.some((each) => each.id === sheet.id)
                ? html`<${ForkSessionSheet} key=${sheet.id} id=${sheet.id} />`
                : null;
            break;
        case "session":
            body = store.state.sessions.some((each) => each.id === sheet.id)
                ? html`<${SessionSheet} id=${sheet.id} at=${sheet.at ?? null} />`
                : null;
            break;
        case "places":
            body = view.conversation ? html`<${PlacesSheet} />` : null;
            break;
        case "composer-more":
            body = view.conversation ? html`<${ComposerMoreSheet} />` : null;
            break;
        case "chat":
            body = view.conversation ? html`<${ChatSheet} />` : null;
            break;

        case "rename": {
            const renamed = sheet.id
                ? store.state.sessions.find((each) => each.id === sheet.id)
                : view.conversation;

            body =
                renamed &&
                html`<${TextSheet}
                title="Rename"
                size="small"
                label="Session title"
                initial=${renamed.title ?? ""}
                submit=${(value) => actions.updateSession(renamed.id, { title: value })}
            />`;
            break;
        }

        case "worktree":
            body = html`<${WorktreeSheet} />`;
            break;
        case "trust":
            body = view.conversation ? html`<${TrustSheet} />` : null;
            break;
        case "pi-sessions":
            body = piSessionsAvailable(sheet.runner)
                ? html`<${PiSessionsSheet} runner=${sheet.runner} />`
                : null;
            break;
        case "pi-session":
            body = piSessionsAvailable(sheet.runner)
                ? html`<${PiSessionSheet} key=${`${sheet.runner ?? ""}:${sheet.id}`} path=${sheet.id} runner=${sheet.runner} />`
                : null;
            break;
        case "file":
            body = view.conversation
                ? html`<${FileSheet}
                      key=${sheet.id}
                      path=${sheet.id}
                      line=${sheet.line}
                      refresh=${sheet.n}
                  />`
                : null;
            break;
        case "find":
            body = view.conversation
                ? html`<${FindSheet} key=${view.conversation.id} initial=${sheet.query ?? ""} />`
                : null;
            break;
        case "spend":
            body = html`<${SpendSheet} />`;
            break;

        case "background": {
            const id = sheet.job?.conversationId ?? view.conversation?.id;

            body = id
                ? html`<${BackgroundSheet}
                      key=${`${id}:${sheet.job?.id ?? sheet.task ?? ""}`}
                      conversationId=${id}
                      job=${sheet.job}
                      task=${sheet.task}
                  />`
                : null;
            break;
        }

        case "schedules":
            body = view.conversation ? html`<${SchedulesSheet} />` : null;
            break;
        case "hooks":
            body = html`<${HooksSheet} />`;
            break;
        case "memory":
            body =
                sheet.conversationId !== undefined || view.conversation
                    ? html`<${MemorySheet}
                          draft=${sheet.draft ?? ""}
                          conversationId=${sheet.conversationId}
                          pendingOnly=${sheet.pendingOnly === true}
                      />`
                    : null;
            break;
        case "share":
            body = html`<${ShareSheet} share=${sheet.share} />`;
            break;
        case "message":
            body = view.conversation
                ? html`<${MessageSheet} key=${sheet.entryId} entryId=${sheet.entryId} />`
                : null;
            break;
        case "reset":
            body = html`<${TextSheet}
                title="New context"
                hint="Pi starts without prior messages; chat history stays visible."
                label="Handoff note (optional)"
                placeholder="e.g. We fixed the login bug; next is the signup form."
                multiline=${true}
                button="Start a new context"
                submit=${(value) => actions.reset(value)}
            />`;
            break;
        case "instructions":
            body = html`<${TextSheet}
                title="Instructions for Pi"
                hint="Sent with every message in this session. Visible to everyone here."
                label="Instructions"
                initial=${view.agent?.instructions ?? ""}
                placeholder="e.g. Use pnpm, not npm. Ask before adding dependencies."
                multiline=${true}
                submit=${(value) => actions.setInstructions(value)}
            />`;
            break;
        case "compact":
            body = html`<${TextSheet}
                title="Compact context"
                label="What should the summary keep? (optional)"
                placeholder="e.g. the failing test names"
                multiline=${true}
                button="Compact"
                submit=${(value) => actions.compact(value)}
            />`;
            break;
    }

    return body;
}
