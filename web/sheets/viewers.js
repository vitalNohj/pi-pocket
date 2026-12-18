// Artifacts and images, each in a viewer of its own; and sharing an artifact to anyone with a link.
import { useContext, useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { useArtifactBridge } from "../artifact-bridge.js";
import { browserModuleState, openExtPanel } from "../extension-ui.js";
import { reportFrameSelection } from "../quote-reply.js";
import { api, attempt, closeSheet, minimizeViewer, notify, openSheet, store } from "../store.js";
import { modeOf, paletteOf, themeVars } from "../theme.js";
import {
    copyText,
    formatBytes,
    formatWhen,
    html,
    Icon,
    Loader,
    Sheet,
    SheetBack,
    SheetInfo,
    timeAgo,
} from "../ui.js";
import { prompts } from "../roles.js";
import { useArtifactHistory } from "./artifact-history.js";
import { ArtifactPicker, ArtifactPickerButton, viewableArtifacts } from "./artifact-picker.js";

/**
 * The app's theme for a Markdown artifact's page, in its address: in its sandbox, the page cannot see the app's look,
 * and would otherwise take the browser's light or dark (`src/server/http/artifacts.ts`).
 */
function themeQuery() {
    const palette = paletteOf();
    const vars = themeVars(palette);
    const hex = (name) => vars[name].replace(/^#/, "");

    return `?${new URLSearchParams({
        mode: modeOf(palette),
        bg: hex("--o-bg"),
        fg: hex("--o-fg"),
        text: hex("--o-fg-bright"),
        accent: hex("--o-accent"),
        code: hex("--o-bg-dark"),
    })}`;
}

/** Whether this person may delete an artifact: anyone who steers the session, as the server checks. */
const mayDelete = (me) => prompts(me);

/** Resolves true when it is gone. */
export function deleteArtifact(conversationId, artifact) {
    const count = artifact.versions.length;
    const what =
        count > 1 ? `“${artifact.title}” and all ${count} versions` : `“${artifact.title}”`;

    if (
        !confirm(
            `Delete ${what}? Its links and its cards in replies stop working. Pi's own messages that made it still hold the text Pi sent. This cannot be undone.`,
        )
    ) {
        return Promise.resolve(false);
    }

    return attempt(async () => {
        await api(`c/${conversationId}/artifacts/${encodeURIComponent(artifact.id)}`, undefined, {
            method: "DELETE",
        });
        notify("info", `Deleted ${artifact.title}.`);

        return true;
    }).then((done) => done === true);
}

export function ArtifactsSheet() {
    const { artifacts, conversation } = store.state.view;
    const canDelete = mayDelete(store.state.me);
    const items = [...artifacts].sort(
        (a, b) => (b.versions.at(-1)?.createdAt ?? 0) - (a.versions.at(-1)?.createdAt ?? 0),
    );

    return html`<${Sheet} title="Artifacts" onClose=${closeSheet} size="list">
        ${
            items.length === 0 &&
            html`<p class="muted">
                No artifacts yet. Ask Pi to create a chart, demo, or page.
            </p>`
        }
        <div class="artifact-grid">
            ${items.map((artifact) =>
                [...artifact.versions].reverse().map(
                    (version) => html`<div class="artifact-tile">
                        <button
                            class="artifact-card dialog-row"
                            onClick=${() => openSheet({ type: "viewer", id: artifact.id, version: version.version })}
                        >
                            <span class="artifact-cover" aria-hidden="true">
                                <${Icon} name="file" size=${28} />
                                <span>${artifact.type}</span>
                            </span>
                            <span class="artifact-info">
                                <span class="artifact-name">${artifact.title}</span>
                                <span class="muted small mono">${artifact.id}</span>
                                <span class="muted small mono">
                                    ${artifact.type} v${version.version} · ${formatBytes(version.size)} · ${timeAgo(version.createdAt)}
                                </span>
                            </span>
                        </button>
                        ${
                            canDelete &&
                            html`<button
                                class="icon-button artifact-delete"
                                title="Delete this artifact"
                                aria-label=${`Delete ${artifact.title}`}
                                onClick=${() => deleteArtifact(conversation.id, artifact)}
                            >
                                <${Icon} name="trash" size=${16} />
                            </button>`
                        }
                    </div>`,
                ),
            )}
        </div>
    <//>`;
}

/** The least room the title takes beside the head's buttons before they move to a row of their own. */
const TITLE_ROOM = 240;

/**
 * Lay the head out by what its parts measure, so the title is in the middle of the viewer whatever stands on either side
 * of it (the window's own buttons too, where they lie over the head): `row` when the picker, the title, and every button
 * fit on one line, else `stack`, with the title between the picker and Close and the other buttons on a second row.
 * `--viewer-start` and `--viewer-end` are the side columns, as wide as it takes to make both sides of the viewer equal.
 * A button added to `.viewer-tools` is measured with the rest.
 */
function useHeadLayout(ref, title) {
    const measure = useRef(null);

    useLayoutEffect(() => {
        const bar = ref.current;

        if (!bar) {
            return undefined;
        }

        // Layout sizes, not drawn ones: the viewer scales in as it opens.
        const width = (element) => element?.offsetWidth ?? 0;
        const gapOf = (element) => parseFloat(getComputedStyle(element).columnGap) || 0;

        measure.current = () => {
            const viewer = bar.closest(".viewer");
            const gap = gapOf(bar);
            const tools = bar.querySelector(".viewer-tools");
            const items = tools ? [...tools.children] : [];
            const toolsWidth =
                items.reduce((sum, each) => sum + width(each), 0) +
                Math.max(0, items.length - 1) * (tools ? gapOf(tools) : 0);
            const picker = width(bar.querySelector(".viewer-picker"));
            const close = width(bar.querySelector(".viewer-close"));
            const name = bar.querySelector(".viewer-title");
            const style = getComputedStyle(name);
            const wanted =
                Math.max(0, ...[...name.children].map((each) => each.scrollWidth)) +
                parseFloat(style.paddingLeft) +
                parseFloat(style.paddingRight);
            // What lies between the bar and the viewer's edges: padding, and the window's buttons.
            const left = bar.offsetLeft;
            const right = (viewer?.clientWidth ?? bar.offsetWidth) - left - bar.offsetWidth;

            const sides = (end) => {
                const reach = Math.max(picker + left, end + right);

                return [Math.ceil(reach - left), Math.ceil(reach - right)];
            };

            const wide = sides(toolsWidth + (items.length > 0 ? gap : 0) + close);
            const row =
                bar.clientWidth - wide[0] - wide[1] - 2 * gap >= Math.min(TITLE_ROOM, wanted);
            const [start, end] = row ? wide : sides(close);

            bar.dataset.layout = row ? "row" : "stack";
            bar.style.setProperty("--viewer-start", `${start}px`);
            bar.style.setProperty("--viewer-end", `${end}px`);
        };

        const watch = new ResizeObserver(() => measure.current());

        for (const each of [
            bar,
            ...bar.querySelectorAll(".viewer-picker, .viewer-tools, .viewer-close"),
        ]) {
            watch.observe(each);
        }

        measure.current();

        return () => watch.disconnect();
    }, []);

    // A new title (Pi renamed it) may fit where the old one did not, or the other way round.
    useLayoutEffect(() => measure.current?.(), [title]);
}

/**
 * The viewer as a dialog while it is open full screen (`active`): it holds focus, and Esc closes it. Minimized, or on
 * its way out, it leaves both to the page.
 */
function useViewer(active = true) {
    const ref = useRef(null);
    const { navigationTrail, closing } = useContext(SheetInfo) ?? {};
    const back = useContext(SheetBack);

    useLayoutEffect(() => {
        const box = ref.current;
        const covered = () => store.state.launcher || store.state.auth;
        let displaced = null;

        // Focus that moves behind it comes back; a layer after it (the launcher, PiP, a notice) keeps its own.
        const keepFocus = ({ target }) => {
            if (
                store.state.sheet &&
                !covered() &&
                box.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_PRECEDING
            ) {
                displaced = target;
                box.focus({ preventScroll: true });
            }
        };

        const escape = (event) => {
            if (
                event.key !== "Escape" ||
                event.defaultPrevented ||
                event.isComposing ||
                event.keyCode === 229 ||
                covered()
            ) {
                return;
            }

            event.preventDefault();
            (navigationTrail && back ? back : closeSheet)();
        };

        if (closing || !active) {
            return;
        }

        if (!box.contains(document.activeElement)) {
            box.focus({ preventScroll: true });
        }

        document.addEventListener("focusin", keepFocus);
        addEventListener("keydown", escape);

        return () => {
            document.removeEventListener("focusin", keepFocus);
            removeEventListener("keydown", escape);

            const now = document.activeElement;

            // Closed with no opener to go back to (a session that All artifacts opened): its message box gets it.
            if (
                !store.state.sheet &&
                displaced?.isConnected &&
                (now === document.body || box.contains(now)) &&
                !(
                    matchMedia("(pointer: coarse)").matches &&
                    displaced.matches("input, textarea, [contenteditable]")
                )
            ) {
                displaced.focus({ preventScroll: true });
            }
        };
    }, [navigationTrail, closing, back, active]);

    return ref;
}

// Tab out of the page's frame lands here, not on the app behind: it goes round to the first control. Shift+Tab from
// the first control (the shared Tab loop) lands here too, and goes to the frame.
function wrapFocus(event) {
    const stops = [
        ...event.currentTarget.parentElement.querySelectorAll("a[href], button, select, iframe"),
    ].filter((each) => !each.disabled && each.getClientRects().length > 0);

    (event.relatedTarget === stops[0] ? stops.at(-1) : stops[0])?.focus({ preventScroll: true });
}

/** When the picker last opened another artifact: that viewer takes focus on its picker, and does not scale in. */
let pickedAt = -Infinity;

/**
 * An artifact, full screen. With `mini`, it is minimized (`minimizeViewer`): `ViewerHost` in `sheets.js` shows it as a
 * small picture in the corner, and it takes no tap, key, or focus. It stays mounted, with its frame, so it shows again
 * as it was: the same version, and the page as the person left it.
 *
 * `sheet` is the one that asked for it, and owns its history (`useArtifactHistory`). Showing it again from the corner
 * gives the same one, which changes nothing; a new one (a link, a card's Open) starts again at the version it names, or
 * the newest, even after the person picked another here.
 */
export function ArtifactViewer({ sheet, mini = false }) {
    const { id, version } = sheet;
    const { view, me } = store.state;
    const viewer = useViewer(!mini);
    const artifact = view.artifacts.find((each) => each.id === id);
    const title = artifact?.title ?? id;
    const frame = useRef(null);
    const bar = useRef(null);
    const pickerButton = useRef(null);
    const [picking, setPicking] = useState(false);
    const [fromPicker] = useState(() => performance.now() - pickedAt < 1000);
    const choices = viewableArtifacts(view.artifacts);
    const latest = artifact?.versions.at(-1)?.version;
    const tracking = artifact?.type === "html" || artifact?.type === "markdown";
    const history = useArtifactHistory(sheet, frame, {
        conversationId: view.conversation.id,
        version: version ?? latest,
        theme: artifact?.type === "markdown" ? themeQuery() : "",
        tracking,
    });
    const { version: shown, asset } = history.location;

    useHeadLayout(bar, title);

    useEffect(() => {
        if (fromPicker) {
            pickedAt = -Infinity;
            pickerButton.current?.focus({ preventScroll: true });
        }
    }, []);

    // Shown again from the corner: keys go to the viewer, at the button that minimizes it again.
    const wasMini = useRef(mini);

    useEffect(() => {
        if (wasMini.current && !mini) {
            bar.current?.querySelector(".viewer-minimize")?.focus({ preventScroll: true });
        }

        wasMini.current = mini;
    }, [mini]);

    // Another artifact opens as a link to it does: its newest version, never this one's number.
    const chooseArtifact = (other) => {
        pickedAt = performance.now();
        setPicking(false);
        openSheet({ type: "viewer", id: other });
    };

    // Main pages keep their selection and HTML bridge. Bundle pages have only the viewer's navigation bridge.
    const bridge = useArtifactBridge(frame, {
        artifact: id,
        source: `the artifact “${title}”`,
        enabled: tracking,
        selectionOnly: artifact?.type === "markdown",
        navigationOnly: asset !== null,
        onReady: (element) => history.ready(element, bridge.send),
        onNavigation: (message, element) => history.report(message, element, bridge.send),
        onMessage(message, from) {
            if (message.type === "pocket-selection" && store.state.sheet?.type === "viewer") {
                // Use the viewer's title and version, not the page's. Escape @ in a title: it names no file.
                const name = JSON.stringify(title).replaceAll("@", "\\@");

                reportFrameSelection(from, message, {
                    label: title,
                    line: `From the artifact ${name} (${id}, v${shown}):`,
                });
            }
        },
    });

    const chooseVersion = (version) => {
        if (artifact?.versions.some((each) => each.version === version)) {
            history.choose(version);
        }
    };

    const navigable = !history.blocked && artifact && (tracking || artifact.versions.length > 1);
    // A published page is out of the reach of an invite to one session, so only those who see every session publish.
    const shareable = prompts(me) && me.sessions === undefined;
    // The Design canvas (a built-in module) shows an HTML page with its versions, comments, and tweaks.
    const designable =
        artifact?.type === "html" && browserModuleState("design")?.status === "ready";
    // Not in the session, and listed as deleted: someone deleted it.
    const deleted = artifact === undefined && Object.hasOwn(view.artifactsEnded ?? {}, id);

    const remove = () =>
        deleteArtifact(view.conversation.id, artifact).then((done) => done && closeSheet());

    const openInDesign = () => {
        dispatchEvent(
            new CustomEvent("pocket:design-open", {
                detail: { artifact: id, version: shown === latest ? null : shown },
            }),
        );
        openExtPanel("design", "design");
    };

    return html`<div
        class=${`viewer ${fromPicker ? "picked" : ""} ${mini ? "mini" : ""}`}
        ref=${viewer}
        role=${mini ? undefined : "dialog"}
        aria-modal=${mini ? undefined : "true"}
        aria-label=${title}
        tabindex="-1"
        inert=${mini}
        aria-hidden=${mini ? "true" : undefined}
    >
        <header class="viewer-head">
            <div class="viewer-bar" ref=${bar}>
                <div class="viewer-start">
                    <${ArtifactPickerButton}
                        count=${choices.length}
                        open=${picking}
                        onOpen=${() => setPicking(true)}
                        buttonRef=${pickerButton}
                    />
                </div>
                <div class="viewer-title" title=${title}>
                    <strong>${title}</strong>
                    <span class="muted small">
                        ${artifact?.type ?? ""} · version ${shown}
                        ${latest && shown !== latest ? html` · <button class="link" onClick=${() => chooseVersion(latest)}>latest is v${latest}</button>` : ""}
                    </span>
                </div>
                <div class="viewer-end">
                    <div class="viewer-tools">
                        ${
                            artifact &&
                            artifact.versions.length > 1 &&
                            html`<select
                                aria-label="Version"
                                value=${shown}
                                onChange=${(event) => chooseVersion(Number(event.currentTarget.value))}
                            >
                                ${[...artifact.versions]
                                    .reverse()
                                    .map(
                                        (each) =>
                                            html`<option value=${each.version}>v${each.version}</option>`,
                                    )}
                            </select>`
                        }
                        <button
                            class="icon-button"
                            title="Reload"
                            aria-label="Reload"
                            onClick=${history.reload}
                        >
                            <${Icon} name="reload" size=${18} />
                        </button>
                        ${
                            designable &&
                            html`<button
                                class="button small viewer-tool"
                                title="Open it in the Design canvas"
                                onClick=${openInDesign}
                            >
                                <${Icon} name="palette" size=${16} />
                                <span class="viewer-tool-label">Open in Design</span>
                            </button>`
                        }
                        ${
                            me?.role !== undefined &&
                            artifact &&
                            html`<button
                                class="button small viewer-tool"
                                title=${shareable ? "Download or publish this artifact" : "Download this artifact"}
                                aria-label=${shareable ? "Share artifact" : "Download artifact"}
                                onClick=${() => openSheet({ type: "artifact-share", id, version: shown, back: sheet })}
                            >
                                <${Icon} name=${shareable ? "globe" : "download"} size=${16} />
                                <span class="viewer-tool-label">${shareable ? "Share" : "Download"}</span>
                            </button>`
                        }
                        <a
                            class="button small viewer-tool"
                            href=${history.tab}
                            target="_blank"
                            rel="noopener"
                            title="Open it in a tab of its own"
                        >
                            <${Icon} name="external" size=${16} />
                            <span class="viewer-tool-label">Open tab</span>
                        </a>
                        ${
                            mayDelete(me) &&
                            artifact &&
                            html`<button
                                class="icon-button danger"
                                title="Delete this artifact"
                                aria-label="Delete this artifact"
                                onClick=${remove}
                            >
                                <${Icon} name="trash" />
                            </button>`
                        }
                        <button
                            class="icon-button viewer-minimize"
                            title="Minimize: keep it in a corner while you write"
                            aria-label="Minimize"
                            onClick=${minimizeViewer}
                        >
                            <${Icon} name="minimize" size=${18} />
                        </button>
                    </div>
                    <button
                        class="icon-button viewer-close"
                        onClick=${closeSheet}
                        aria-label="Close"
                    >
                        <${Icon} name="close" />
                    </button>
                </div>
            </div>
        </header>
        ${
            picking &&
            html`<${ArtifactPicker}
                artifacts=${choices}
                current=${id}
                onChoose=${chooseArtifact}
                onClose=${() => setPicking(false)}
                opener=${pickerButton}
            />`
        }
        ${
            navigable &&
            html`<div class="viewer-history" role="group" aria-label="Artifact navigation">
                <button
                    type="button"
                    class="button"
                    disabled=${!history.back}
                    onClick=${() => history.step(-1, bridge.send)}
                >
                    Back
                </button>
                <button
                    type="button"
                    class="button"
                    disabled=${!history.forward}
                    onClick=${() => history.step(1, bridge.send)}
                >
                    Forward
                </button>
            </div>`
        }
        ${
            deleted
                ? html`<p class="muted viewer-gone">This artifact was deleted.</p>`
                : html`<iframe
                      ref=${frame}
                      key=${history.key}
                      data-viewer-mount=${history.key}
                      src=${history.src}
                      onLoad=${(event) => {
                          history.loaded(event.currentTarget);
                          reportFrameSelection(event.currentTarget, { text: "", rect: null });
                      }}
                      sandbox="allow-scripts allow-forms allow-modals allow-popups allow-pointer-lock allow-downloads"
                      allow="fullscreen; clipboard-write; accelerometer; gyroscope"
                      title=${title}
                  ></iframe>`
        }
        <span tabindex="0" aria-hidden="true" onFocus=${wrapFocus}></span>
    </div>`;
}

/** How long a new share lasts: until it is ended, a day, a week, or a month. */
const SHARE_LIFE = [
    [0, "Until I end it"],
    [24, "A day"],
    [168, "A week"],
    [720, "A month"],
];

/** A share's full address: the server's public one when it has one, else the one this browser uses. */
const shareAddress = (base, share) =>
    `${(base ?? location.origin).replace(/\/$/, "")}${share.path}`;

/** One published page: what it shows, how long it has left, its address and a button to end it. */
function ShareRow({ share, base, fresh, canEnd, onRevoke }) {
    const copy = () =>
        copyText(shareAddress(base, share)).then(
            () => notify("info", "Link copied. Anyone with it can open the page."),
            () => notify("error", "Could not copy."),
        );

    return html`<div class=${`hook ${fresh ? "fresh" : ""}`}>
        <div class="hook-head">
            <strong class="grow">${share.title}</strong>
            <span class="muted small">
                ${share.type}${share.version === null ? " · follows the newest version" : ` · version ${share.version}, pinned`}
            </span>
        </div>
        <div class="mono small hook-address">${shareAddress(base, share)}</div>
        <div class="hook-actions">
            <span class="muted small grow">
                ${share.expiresAt === null ? "stays until you end it" : `ends ${formatWhen(share.expiresAt)}`}
            </span>
            <button class="button small" onClick=${copy}>Copy link</button>
            <a class="button small" href=${share.path} target="_blank" rel="noopener">Open</a>
            ${canEnd && html`<button class="button small ghost" onClick=${onRevoke}>End</button>`}
        </div>
    </div>`;
}

/**
 * Share one artifact version: publish it to anyone with a link, which needs no sign-in. A version that is named stays as
 * it is; the newest one follows the artifact. Give both up by ending the link.
 */
export function ArtifactShareSheet({ id, version, back }) {
    const { view, me } = store.state;
    const artifact = view.artifacts.find((each) => each.id === id);
    // Close the app's sheet directly: browser Back may be on an entry made by the artifact's iframe.
    // The original viewer sheet owns the version, location, and history to restore.
    const close =
        back === "design" ? closeSheet : () => openSheet(back ?? { type: "viewer", id, version });
    const [list, setList] = useState(null);
    const [base, setBase] = useState(null);
    const [life, setLife] = useState(0);
    const [pin, setPin] = useState(true);
    const [making, setMaking] = useState(false);
    const [fresh, setFresh] = useState(null);
    const makingNow = useRef(false);
    // As the server checks: only people who steer and see every session publish or end a link.
    const steer = prompts(me) && me.sessions === undefined;
    const selectedVersion = version ?? artifact?.versions.at(-1)?.version;
    const assets = artifact?.versions.find((each) => each.version === selectedVersion)?.assets ?? 0;
    const downloadHref = `/api/c/${view.conversation.id}/artifacts/${encodeURIComponent(id)}/download${selectedVersion !== undefined ? `?version=${selectedVersion}` : ""}`;
    const format =
        assets > 0
            ? `ZIP (${assets} ${assets === 1 ? "asset" : "assets"})`
            : artifact?.type === "markdown"
              ? "Markdown (.md)"
              : artifact?.type === "svg"
                ? "SVG (.svg)"
                : "HTML (.html)";

    const load = () =>
        attempt(async () => {
            const result = await api(`c/${view.conversation.id}/shares`);

            setList(result.shares);
            setBase(result.base ?? null);
        });

    useEffect(() => {
        if (steer) {
            void load();
        }
    }, [steer]);

    // One share per tap: a second tap while the first is on its way would publish another.
    const make = () => {
        if (makingNow.current) {
            return;
        }

        makingNow.current = true;
        setMaking(true);
        attempt(async () => {
            const share = await api(`c/${view.conversation.id}/shares`, {
                id,
                ...(pin && version !== undefined && version !== null ? { version } : {}),
                ...(life === 0 ? {} : { hours: life }),
            });

            setFresh(share.token);
            await load();
        }).finally(() => {
            makingNow.current = false;
            setMaking(false);
        });
    };

    const revoke = (share) =>
        attempt(async () => {
            if (
                !confirm(`End the link to ${share.title}? Anyone who has it can no longer open it.`)
            ) {
                return;
            }

            await api(`c/${view.conversation.id}/shares/${share.token}`, {});
            setFresh(null);
            await load();
        });

    return html`<${Sheet}
        title=${`${steer ? "Share" : "Download"} ${artifact?.title ?? id}`}
        size="form"
        onClose=${close}
    >
        <div class="hook">
            <div class="hook-head">
                <strong class="grow">Download</strong>
                <span class="muted small">${format}</span>
            </div>
            <div class="hook-actions">
                <span class="muted small grow">
                    Saves locally without publishing a link.
                </span>
                <a class="button" href=${downloadHref} download>
                    ${selectedVersion !== undefined ? `Download v${selectedVersion}` : "Download"}
                </a>
            </div>
        </div>
        ${
            steer &&
            html`<p class="muted small">
                    Anyone with the link can view this page without signing in. It runs sandboxed with no access to Pi Pocket.
                </p>
                <div class="hook-form">
                    <div class="field dialog-setting">
                        <div class="label">Shows</div>
                        <div class="segmented">
                            <button
                                class=${pin ? "on" : ""}
                                aria-pressed=${pin}
                                onClick=${() => setPin(true)}
                            >
                                Version ${version ?? artifact?.versions.at(-1)?.version ?? 1}
                            </button>
                            <button
                                class=${pin ? "" : "on"}
                                aria-pressed=${!pin}
                                onClick=${() => setPin(false)}
                            >
                                Newest
                            </button>
                        </div>
                        <p class="muted small">
                            ${pin ? "Pinned to this version." : "Always shows the latest version."}
                        </p>
                    </div>
                    <div class="field dialog-setting">
                        <div class="label">Lasts</div>
                        <div class="segmented">
                            ${SHARE_LIFE.map(
                                ([hours, label]) => html`<button
                                    class=${life === hours ? "on" : ""}
                                    aria-pressed=${life === hours}
                                    onClick=${() => setLife(hours)}
                                >
                                    ${label}
                                </button>`,
                            )}
                        </div>
                    </div>
                    <button class="button primary" disabled=${making} onClick=${make}>
                        ${making ? "Publishing…" : "Publish link"}
                    </button>
                </div>
                ${!list && html`<${Loader} label="Reading the links" />`}
                ${list?.length === 0 && html`<p class="muted small">No published links yet.</p>`}
                ${list?.map((share) =>
                    ShareRow({
                        share,
                        base,
                        fresh: fresh === share.token,
                        canEnd: steer,
                        onRevoke: () => revoke(share),
                    }),
                )}
                ${
                    base
                        ? ""
                        : html`<p class="muted small">
                              Links use ${location.origin} and require network access to this server.
                          </p>`
                }`
        }
    <//>`;
}

/** An image full screen. Tap anywhere to close; Open shows it in its own tab to zoom, save, or share. */
export function ImageViewer({ src, alt }) {
    const info = useContext(SheetInfo);
    const viewer = useViewer();

    return html`<div
        class="lightbox"
        data-state=${info?.closing ? "closing" : undefined}
        ref=${viewer}
        tabindex="-1"
        role="dialog"
        aria-modal="true"
        aria-label=${alt || "Image"}
        onClick=${closeSheet}
    >
        <img src=${src} alt=${alt ?? ""} />
        <div class="lightbox-bar" onClick=${(event) => event.stopPropagation()}>
            <span class="lightbox-title">${alt ?? ""}</span>
            <a class="button small" href=${src} target="_blank" rel="noopener">Open</a>
            <button class="icon-button" onClick=${closeSheet} aria-label="Close">
                <${Icon} name="close" />
            </button>
        </div>
    </div>`;
}
