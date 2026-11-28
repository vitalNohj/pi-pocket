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

    function material() {
        const html = document.documentElement;
        const tint = ready && Number.isInteger(state.tint) && state.tint >= 0 && state.tint <= 100;

        html?.toggleAttribute("data-pocket-window-material", tint);

        if (tint) {
            html.style.setProperty("--pocket-window-opacity", `${state.tint}%`);
        } else {
            html?.style.removeProperty("--pocket-window-opacity");
        }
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

        if (geometryChanged) {
            const event = new Event("geometrychange");

            Object.defineProperties(event, {
                visible: { value: overlay.visible },
                titlebarAreaRect: { value: getTitlebarAreaRect() },
            });
            overlay.dispatchEvent(event);
        }
    }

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
});
