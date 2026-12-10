// Document-start script shared by the two native hosts. The caller supplies a fixed origin and its own message channel.
(function installWindowHost(origin, key, initial, send, downloadBase = null) {
    if (window.top !== window || window.origin !== origin || location.origin !== origin) {
        return;
    }

    const post = (type, body = {}) => send({ key, type, ...body });

    if (downloadBase !== null) {
        // This listener also works on pages from before Window Controls Overlay support. Pass a hint,
        // not a command: the host must independently check the actual browser download and its source.
        addEventListener(
            "click",
            (event) => {
                const link =
                    event.target instanceof Element ? event.target.closest("a[href]") : null;

                if (!event.isTrusted || !link) {
                    return;
                }

                const url = new URL(link.href);
                const exact =
                    url.origin === origin &&
                    !url.username &&
                    !url.password &&
                    !url.hash &&
                    url.pathname.startsWith(downloadBase + "/") &&
                    /^\/api\/c\/[0-9]+\/download$/.test(url.pathname.slice(downloadBase.length)) &&
                    url.searchParams.size === 1 &&
                    url.searchParams.get("path")?.trim();

                // An ordinary link clears any older hint, even if it is itself a download.
                post("download-link", { url: exact ? url.href : null });
            },
            true,
        );
    }

    if (!initial) {
        return;
    }

    const overlay = new EventTarget();
    const root = document.documentElement;
    const forcedColors = matchMedia("(forced-colors: active)");
    let state = initial;
    let ready = false;
    let latestTheme;
    let frame = 0;

    const getTitlebarAreaRect = () => {
        const { side, width, height } = state;

        return side === "none"
            ? new DOMRect()
            : new DOMRect(side === "left" ? width : 0, 0, Math.max(0, innerWidth - width), height);
    };

    Object.defineProperties(overlay, {
        visible: { get: () => state.side !== "none" },
        getTitlebarAreaRect: { value: getTitlebarAreaRect },
    });
    Object.defineProperty(navigator, "windowControlsOverlay", { value: overlay });

    // The see-through grounds, as in the Electron app. Unlayered, these rules win over Pi Pocket's layered
    // styles (@layer pocket, palette, theme) and a theme's. The grounds (--bg, --panel, the desk between tiled
    // windows) let the native material through at the chosen opacity; what floats over them (sheets, menus, the
    // launcher) stays solid, and so do cards and text, which Pi Pocket mixes on :root from the solid ground.
    // This sheet is the only see-through CSS: it does not need the server's stylesheets, so an older server and
    // its sign-in pages turn see-through too.
    let sheet = null;

    // The ground (the gaps between tiles) is a little clearer than the slider; each tile over it adds what it takes to
    // show at the slider's opacity exactly. Desktop Settings (settings.js) uses the same rule.
    function tintRules(opacity) {
        const desk = Math.max(0, opacity - 15);
        const tile = Math.round(100 - ((100 - opacity) * 100) / (100 - desk));

        return `
:root { --pocket-glass-bg: var(--bg); --pocket-glass-panel: var(--panel); --pocket-glass-desk: var(--desk, var(--bg)); }
html { background: color-mix(in srgb, var(--pocket-glass-desk) ${desk}%, transparent); }
body {
    background: transparent;
    --bg: color-mix(in srgb, var(--pocket-glass-bg) ${tile}%, transparent);
    --panel: color-mix(in srgb, var(--pocket-glass-panel) ${tile}%, transparent);
    --desk: color-mix(in srgb, var(--pocket-glass-desk) ${tile}%, transparent);
}
.layout, .boot { background-color: transparent; }
.sheet, .drawer, .pop-menu, .launcher, .reaction-picker, .mention-list, .branch-picker, .notice,
.overlay, .launcher-overlay, .lightbox, .pip-panel, .notices {
    --bg: var(--pocket-glass-bg);
    --panel: var(--pocket-glass-panel);
    --desk: var(--pocket-glass-desk);
}`;
    }

    function material() {
        const tint = ready && Number.isInteger(state.tint) && state.tint >= 0 && state.tint <= 100;

        if (tint) {
            sheet ??= new CSSStyleSheet();
            sheet.replaceSync(tintRules(state.tint));
        }

        const sheets = document.adoptedStyleSheets.filter((each) => each !== sheet);

        document.adoptedStyleSheets = tint && sheet ? [...sheets, sheet] : sheets;
    }

    function update(next) {
        const geometryChanged = ["side", "width", "height"].some(
            (field) => state[field] !== next[field],
        );
        const tintChanged = state.tint !== next.tint;

        state = next;

        if (tintChanged) {
            material();
        }

        placeCaption();

        if (geometryChanged) {
            const event = new Event("geometrychange");

            Object.defineProperties(event, {
                visible: { value: overlay.visible },
                titlebarAreaRect: { value: getTitlebarAreaRect() },
            });
            overlay.dispatchEvent(event);
        }
    }

    // Windows, preferences.window.captionButtons "page": the window has no buttons of its own, and the page draws
    // minimize, maximize (or restore) and close where the host says (state.buttons, side "right", width by height),
    // with no background, so the page shows under them, and with glyphs in the theme's text color. A click asks the
    // host, which checks that the pointer is really there. Desktop Settings (settings.js) draws the same buttons.
    // They sit in the top layer (a manual popover) over sheets and menus. A modal <dialog> makes the rest of the page
    // inert, so they move into the open modal while there is one.
    const CAPTION_GLYPHS = {
        minimize: "M0 5.5h10",
        maximize: "M.5.5h9v9h-9z",
        restore: "M2.5 2.5v-2h7v7h-2M.5 2.5h7v7h-7z",
        close: "M.5.5l9 9M9.5.5l-9 9",
    };
    const CAPTION_CSS = `
:host { all: initial !important; position: fixed !important; inset: 0 0 auto auto !important; margin: 0 !important;
    padding: 0 !important; border: 0 !important; background: none !important; overflow: visible !important;
    display: flex !important; z-index: 2147483647 !important; color: var(--text, CanvasText) !important;
    width: var(--pi-pocket-caption-width) !important; height: var(--pi-pocket-caption-height) !important; }
button { all: unset; display: grid; place-items: center; height: 100%; flex: 1; color: inherit; }
button:hover { background: color-mix(in srgb, currentColor 10%, transparent); }
button:active { background: color-mix(in srgb, currentColor 6%, transparent); }
button.close:hover { background: #c42b1c; color: #fff; }
button.close:active { background: #c42b1ce6; color: #fff; }
svg { width: 10px; height: 10px; overflow: visible; fill: none; stroke: currentColor; stroke-width: 1px;
    shape-rendering: crispEdges; }
:host([data-inactive]) button:not(:hover) svg { opacity: 0.45; }`;
    let caption = null;

    function makeCaption() {
        const host = document.createElement("pi-pocket-caption");
        const shadow = host.attachShadow({ mode: "closed" });
        const look = new CSSStyleSheet();
        const svg = "http://www.w3.org/2000/svg";
        const buttons = {};

        look.replaceSync(CAPTION_CSS);
        shadow.adoptedStyleSheets = [look];
        host.popover = "manual";
        host.setAttribute("role", "group");
        host.setAttribute("aria-label", "Window");

        for (const action of ["minimize", "maximize", "close"]) {
            const button = document.createElement("button");
            const icon = document.createElementNS(svg, "svg");
            const path = document.createElementNS(svg, "path");

            button.type = "button";
            button.className = action;
            button.tabIndex = -1;
            icon.setAttribute("viewBox", "0 0 10 10");
            icon.setAttribute("aria-hidden", "true");
            icon.append(path);
            button.append(icon);
            button.addEventListener("click", (event) => {
                if (event.isTrusted) {
                    post("caption", { action: button.dataset.action });
                }
            });
            buttons[action] = { button, path };
            shadow.append(button);
        }

        // The page must not take a press here for its own: no drag, no menu, no focus change.
        for (const kind of ["mousedown", "pointerdown", "dblclick", "contextmenu"]) {
            host.addEventListener(kind, (event) => {
                event.stopPropagation();
                event.preventDefault();
            });
        }

        return { host, buttons };
    }

    function placeCaption() {
        const wanted =
            ready &&
            state.buttons === true &&
            state.side === "right" &&
            state.width > 0 &&
            state.height > 0;

        if (!wanted) {
            caption?.host.remove();
            caption = null;

            return;
        }

        caption ??= makeCaption();
        const { host, buttons } = caption;
        const zoom = state.maximized === true ? "restore" : "maximize";

        // The shadow's :host rule (important) wins over the page's styles and reads the size from these.
        host.style.setProperty("--pi-pocket-caption-width", `${state.width}px`);
        host.style.setProperty("--pi-pocket-caption-height", `${state.height}px`);
        host.toggleAttribute("data-inactive", state.active === false);
        buttons.maximize.button.dataset.action = zoom;
        buttons.maximize.button.setAttribute(
            "aria-label",
            zoom === "restore" ? "Restore" : "Maximize",
        );
        buttons.maximize.path.setAttribute("d", CAPTION_GLYPHS[zoom]);

        for (const action of ["minimize", "close"]) {
            buttons[action].button.dataset.action = action;
            buttons[action].button.setAttribute(
                "aria-label",
                action === "close" ? "Close" : "Minimize",
            );
            buttons[action].path.setAttribute("d", CAPTION_GLYPHS[action]);
        }

        // The open modal the user sees last, or the root.
        const modals = document.querySelectorAll("dialog:modal");
        const parent = modals[modals.length - 1] ?? document.documentElement;

        if (host.parentNode !== parent) {
            parent.append(host);
        }

        if (!host.matches(":popover-open")) {
            host.showPopover();
        }
    }

    // The control tokens of the web app (web/style.css), by palette field.
    const THEME_CONTROLS = [
        ["body", "--body"],
        ["muted", "--muted"],
        ["card", "--card"],
        ["card2", "--card-2"],
        ["raised", "--raised"],
        ["accentFill", "--accent-fill"],
        ["accentInk", "--accent-ink"],
        ["focusRing", "--focus-ring"],
    ];

    // Resolve theme tokens to opaque sRGB. The native app never receives server CSS, HTML or arbitrary styles.
    function publishTheme() {
        frame = 0;

        // This is the server's palette, not the user's temporary OS contrast colors.
        if (forcedColors.matches) {
            return;
        }

        const html = document.documentElement;
        const style = getComputedStyle(html);
        const node = document.createElement("span");
        const canvas = document.createElement("canvas");

        canvas.width = canvas.height = 1;
        const paint = canvas.getContext("2d", { willReadFrequently: true });

        if (!paint) {
            return;
        }

        node.hidden = true;
        html.append(node);

        function color(token) {
            const value = style.getPropertyValue(token).trim();

            if (!value) {
                return null;
            }

            // An invalid declaration must not inherit the preview node's previous color.
            node.style.color = "transparent";
            node.style.color = value;
            paint.clearRect(0, 0, 1, 1);
            paint.fillStyle = "transparent";
            paint.fillStyle = getComputedStyle(node).color;
            paint.fillRect(0, 0, 1, 1);
            const pixels = paint.getImageData(0, 0, 1, 1).data;

            return pixels[3] === 255
                ? "#" + [...pixels.slice(0, 3)].map((n) => n.toString(16).padStart(2, "0")).join("")
                : null;
        }

        const palette = {
            background: color("--desk"),
            panel: color("--panel"),
            text: color("--text"),
            accent: color("--accent"),
            dark: style.colorScheme.replace(/^only\s+/, "").startsWith("dark"),
        };

        // Desktop Settings draws its controls with the web app's rules and these tokens, so its fields,
        // buttons and switches match the page. Each is optional: a theme can leave one out.
        for (const [field, token] of THEME_CONTROLS) {
            const value = color(token);

            if (value) {
                palette[field] = value;
            }
        }

        node.remove();

        if (palette.background && palette.panel && palette.text && palette.accent) {
            const encoded = JSON.stringify(palette);

            if (encoded !== latestTheme) {
                latestTheme = encoded;
                post("theme", palette);
            }
        }
    }

    Object.defineProperty(window, "__piPocketWindow", {
        value: Object.freeze({
            update,
            ready(dragTarget) {
                if (ready) {
                    return;
                }

                ready = true;
                post("ready");
                material();
                const html = root ?? document.documentElement;

                // A modal opens, closes or leaves the page: the caption buttons follow it (placeCaption).
                new MutationObserver(placeCaption).observe(html, {
                    subtree: true,
                    childList: true,
                    attributeFilter: ["open"],
                });
                document.addEventListener("close", placeCaption, true);
                placeCaption();

                const queueTheme = () => {
                    if (!frame) {
                        frame = requestAnimationFrame(publishTheme);
                    }
                };

                new MutationObserver(queueTheme).observe(html, { attributes: true });
                document.addEventListener("load", queueTheme, true);
                matchMedia("(prefers-color-scheme: dark)").addEventListener("change", queueTheme);
                forcedColors.addEventListener("change", queueTheme);
                queueTheme();

                addEventListener("mousedown", (event) => {
                    if (
                        overlay.visible &&
                        event.isTrusted &&
                        event.button === 0 &&
                        dragTarget(event)
                    ) {
                        post("drag", { x: event.clientX, y: event.clientY, clicks: event.detail });
                    }
                });
                addEventListener("contextmenu", (event) => {
                    if (
                        state.nativeDragContext &&
                        overlay.visible &&
                        event.isTrusted &&
                        !event.defaultPrevented &&
                        event.target instanceof Element &&
                        !event.target.isContentEditable &&
                        !event.target.closest("input, textarea, select, button, a[href]") &&
                        getSelection()?.isCollapsed !== false &&
                        dragTarget(event)
                    ) {
                        event.preventDefault();
                        post("context");
                    }
                });
            },
        }),
    });

    // A Pi Pocket page from before ready() lays itself out under the window's buttons (data-window-controls)
    // but never says so, and a sign-in page (body.plain-page) has no layout of its own: both are Pi Pocket's
    // pages on the server's origin. Treat them as ready, with the drag rule the newer page passes: an empty
    // spot on a bar, or the page's drag strip by the buttons; on a sign-in page, the band under the buttons.
    const BARS =
        ".tabstrip, .topbar, .viewer-head, .lightbox-bar, .board-head, .files-bar, .ext-panel-bar, .browser-bar, .people-head, .sessions-head";
    const CONTROLS =
        "a, button, input, select, textarea, label, summary, [role], [tabindex], [contenteditable], .title, .resize-handle";

    function inside(event, rect) {
        return (
            event.clientX >= rect.left &&
            event.clientX < rect.right &&
            event.clientY >= rect.top &&
            event.clientY < rect.bottom
        );
    }

    function pageDragTarget(event) {
        const target = event.target;

        if (!(target instanceof Element) || target.closest(CONTROLS)) {
            return false;
        }

        if (target.closest(BARS)) {
            return true;
        }

        const strip = document.querySelector(".window-drag")?.getBoundingClientRect();

        return Boolean(
            strip && target.matches("html, body, #app, .layout") && inside(event, strip),
        );
    }

    function signInDragTarget(event) {
        const target = event.target;

        return (
            target instanceof Element &&
            !target.closest(CONTROLS) &&
            target.matches("html, body, .plain") &&
            event.clientY >= 0 &&
            event.clientY < Math.max(state.height, 1)
        );
    }

    function adoptOlderPage() {
        if (ready) {
            return;
        }

        if (document.documentElement?.hasAttribute("data-window-controls")) {
            window.__piPocketWindow.ready(pageDragTarget);
        } else if (document.body?.classList.contains("plain-page")) {
            window.__piPocketWindow.ready(signInDragTarget);
        }
    }

    // Module scripts run before DOMContentLoaded; load covers a page that sets the attribute later.
    document.addEventListener("DOMContentLoaded", adoptOlderPage, { once: true });
    addEventListener("load", adoptOlderPage, { once: true });
});
