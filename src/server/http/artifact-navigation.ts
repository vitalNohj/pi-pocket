/** Server-owned names, never addresses supplied by an artifact. Only the viewer starts this part of the bridge. */
export type ViewerDocument = {
    root: string;
    pages: string[];
    asset: string | null;
};

/**
 * The first document's link handler. Leave browser link behavior alone unless it is a plain same-frame activation of
 * a fragment or an HTML file in this exact version's bundle. In particular, a bare fragment names this document,
 * even when Pocket's bundle <base> points at a directory. Do not send the base (a signed address) to the app.
 */
export const ARTIFACT_NAVIGATION = String.raw`(send, listen, { root, pages, asset }) => {
    const URLOf = URL;
    const bundle = new Set(pages);
    const allowed = bundle.has.bind(bundle);
    const bundleRoot = root && new URLOf(root, location.href);
    const folder = asset === null ? "" : asset.slice(0, asset.lastIndexOf("/") + 1);
    const bundledBase = bundleRoot && bundleRoot.href + folder;
    const address = new URLOf(location.href);
    address.hash = "";
    const here = address.href;
    const hash = () => location.href.split("#", 1)[0] === here ? location.hash : null;
    const scroll = () => [scrollX, scrollY];
    const scrollTo = window.scrollTo.bind(window);
    const replace = location.replace.bind(location);
    const draw = window.requestAnimationFrame.bind(window);
    const later = window.setTimeout.bind(window);
    const listenInDocument = document.addEventListener.bind(document);
    const forgetInDocument = document.removeEventListener.bind(document);
    const forgetInWindow = window.removeEventListener.bind(window);
    const cancelClick = Function.call.bind(Event.prototype.preventDefault);
    const eventPath = Function.call.bind(Event.prototype.composedPath);
    const find = Function.call.bind(Array.prototype.find);
    const matches = Function.call.bind(Element.prototype.matches);
    const interactive = "a[href], area[href], audio[controls], button, embed, iframe, " +
        "img[usemap], input, label, select, summary, textarea, video[controls], " +
        "[contenteditable]:not([contenteditable='false' i])";
    const attribute = Function.call.bind(Element.prototype.getAttribute);
    const baseTarget = document.querySelector.bind(document, "base[target]");
    const baseURI = Object.getOwnPropertyDescriptor(Node.prototype, "baseURI").get.bind(document);
    const path = Function.call.bind(Object.getOwnPropertyDescriptor(HTMLAnchorElement.prototype, "href").get);
    const decode = decodeURIComponent;
    const apply = Reflect.apply;
    const ownHistory = history;
    let expected;
    let active = false;
    let departed = false;
    let timer = 0;
    let restore = null;
    let initialAnchor = false;
    let viewportScrolled = false;
    let drawPending = false;

    const away = () => {
        if (!departed) {
            departed = true;
            active = false;
            send({ type: "pocket-viewer-away" });
        }
    };

    const checkDeparture = () => {
        if (active && hash() !== expected) {
            away();
        }
    };

    // History API writes do not fire hashchange. Observe native calls in this document, without running or tracking them
    // on the app's behalf. In an opaque sandbox, Navigation API entries and events are unavailable.
    for (const method of ["pushState", "replaceState"]) {
        History.prototype[method] = new Proxy(History.prototype[method], {
            apply(change, receiver, args) {
                const result = apply(change, receiver, args);
                if (receiver === ownHistory) {
                    checkDeparture();
                }
                return result;
            },
        });
    }

    const position = () => {
        checkDeparture();
        if (active && !drawPending) {
            send({ type: "pocket-viewer-position", hash: expected, scroll: scroll() });
        }
    };

    // Apply saved scroll after the native fragment jump. A new bundle frame can miss its load-time jump.
    const restored = () => {
        if (document.readyState !== "complete" || drawPending || !active) {
            return;
        }

        drawPending = true;
        draw(() => {
            drawPending = false;

            if (!active || hash() !== expected) {
                return;
            }

            const retryAnchor = initialAnchor && !viewportScrolled;
            initialAnchor = false;

            if (restore !== null) {
                scrollTo({ left: restore[0], top: restore[1], behavior: "instant" });
                restore = null;
            } else if (retryAnchor && scrollX === 0 && scrollY === 0) {
                // The new frame is still at the top. Let the browser resolve the same fragment after layout.
                try {
                    replace(here + expected);
                } catch {
                    away();
                    return;
                }
            }

            position();
        });
    };

    listen("load", restored);
    listen("scroll", (event) => {
        // Keep the reader's or page script's scroll, even if it returns to the top.
        // The native fragment jump also yields to an explicit scroll while the page loads.
        viewportScrolled ||= event.isTrusted;
        if (active && !timer) {
            timer = later(() => {
                timer = 0;
                position();
            }, 75);
        }
    }, { passive: true });
    listen("popstate", (event) => {
        if (event.isTrusted) {
            checkDeparture();
        }
    });
    listen("hashchange", (event) => {
        if (event.isTrusted) {
            checkDeparture();
        }
        restored();
    });
    listen("pagehide", (event) => {
        if (event.isTrusted) {
            away();
        }
    });

    const followLink = (event) => {
        if (!active || !event.cancelable || event.defaultPrevented || event.button !== 0 || event.altKey ||
            event.ctrlKey || event.metaKey || event.shiftKey || !(event.target instanceof Element)) {
            return;
        }

        if (hash() !== expected) {
            away();
            return;
        }

        // The path can show a shadow-root anchor hidden by retargeting. Do not look past a nearer control.
        const link = find(eventPath(event), (node) => node instanceof Element && matches(node, interactive));
        if (!(link instanceof HTMLAnchorElement) || attribute(link, "download") !== null ||
            attribute(link, "ping") !== null) {
            return;
        }

        const base = baseTarget();
        const target = attribute(link, "target") || (base && attribute(base, "target"));
        if (target && target.toLowerCase() !== "_self") {
            return;
        }

        const href = attribute(link, "href").trim();
        let next;
        let name = asset;
        try {
            // Override only Pocket's directory base. An author's external base still has its native behavior.
            const localHash = href.startsWith("#") && baseURI() === bundledBase;
            next = new URLOf(localHash ? here + href : path(link));
            const page = next.href.split("#", 1)[0];

            if (page !== here) {
                if (!bundleRoot || !page.startsWith(bundleRoot.href) || page.includes("?")) {
                    return;
                }

                name = decode(next.pathname.slice(bundleRoot.pathname.length));
                if (!allowed(name)) {
                    return;
                }
            } else if (!next.href.includes("#")) {
                return;
            }
        } catch {
            return;
        }

        const fragment = next.hash;
        if (fragment.length > 2048 || fragment.includes(":~:") || !/^(?:#[\x21-\x7e]+)?$/.test(fragment)) {
            return;
        }

        // The page did not cancel this link. Suppress the native action, then report after dispatch has ended.
        cancelClick(event);
        const from = expected;
        const point = scroll();
        later(() => {
            checkDeparture();
            if (active) {
                // A visit can arrive before this timer. Report from that location, not from the old fragment.
                send({
                    type: "pocket-viewer-link", asset: name, hash: fragment, from: expected,
                    scroll: expected === from ? point : (restore ?? scroll()),
                });
            }
        }, 0);
    };

    listen("click", (click) => {
        if (!active || !click.isTrusted) {
            return;
        }

        // Attach this click's Window listener from Document's bubble phase. It runs after the page's Window handlers,
        // even ones registered while the page handles this click below Window. Do not change the event they see.
        const last = (event) => {
            if (event === click) {
                followLink(event);
            }
        };
        const beforeWindow = (event) => {
            if (event === click) {
                listen("click", last);
            }
        };

        listenInDocument("click", beforeWindow);
        later(() => {
            forgetInDocument("click", beforeWindow);
            forgetInWindow("click", last);
        }, 0);
    }, true);

    return (message) => {
        if (message?.type !== "pocket-viewer-visit") {
            return false;
        }

        if (departed) {
            return true;
        }

        if (expected === undefined) {
            active = true;
            expected = message.hash;
            if (hash() !== expected) {
                away();
                return true;
            }
            initialAnchor = asset !== null && expected !== "" && message.scroll === null;
        } else if (active && hash() === expected) {
            initialAnchor = false;
            expected = message.hash;
            // Replace this subframe's fragment entry, not the app's history. Keep this document and its form state.
            try {
                replace(here + (expected || "#"));
            } catch {
                away();
                return true;
            }
            checkDeparture();
        } else {
            away();
        }

        if (active) {
            // Confirm the cursor step now, even if scroll restoration must wait for load.
            if (message.visit !== undefined) {
                send({ type: "pocket-viewer-arrived", hash: expected, visit: message.visit });
            }
            restore = message.scroll;
            restored();
        }
        return true;
    };
}`;
