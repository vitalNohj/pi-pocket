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
    const bundleRoot = root && new URLOf(root);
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
    const closest = Function.call.bind(Element.prototype.closest);
    const attribute = Function.call.bind(Element.prototype.getAttribute);
    const baseTarget = document.querySelector.bind(document, "base[target]");
    const baseURI = Object.getOwnPropertyDescriptor(Node.prototype, "baseURI").get.bind(document);
    const path = Function.call.bind(Object.getOwnPropertyDescriptor(HTMLAnchorElement.prototype, "href").get);
    const decode = decodeURIComponent;
    let expected;
    let active = false;
    let departed = false;
    let timer = 0;
    let restore = null;
    let drawPending = false;

    const away = () => {
        if (!departed) {
            departed = true;
            active = false;
            send({ type: "pocket-viewer-away" });
        }
    };

    const position = () => {
        if (active && hash() === expected && !drawPending) {
            send({ type: "pocket-viewer-position", hash: expected, scroll: scroll() });
        }
    };

    // Initial anchor scrolling happens at load; on a visit, apply the saved scroll after the native fragment jump.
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

            if (restore !== null) {
                scrollTo({ left: restore[0], top: restore[1], behavior: "instant" });
                restore = null;
            }

            position();
        });
    };

    listen("load", restored);
    listen("scroll", () => {
        if (active && !timer) {
            timer = later(() => {
                timer = 0;
                position();
            }, 75);
        }
    }, { passive: true });
    listen("hashchange", (event) => {
        if (active && event.isTrusted && hash() !== expected) {
            away();
        } else {
            restored();
        }
    });
    listen("pagehide", (event) => {
        if (event.isTrusted) {
            away();
        }
    });

    listen("click", (event) => {
        if (!active || !event.isTrusted || event.defaultPrevented || event.button !== 0 || event.altKey ||
            event.ctrlKey || event.metaKey || event.shiftKey || !(event.target instanceof Element)) {
            return;
        }

        if (hash() !== expected) {
            away();
            return;
        }

        const link = closest(event.target, "a[href]");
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

        event.preventDefault();
        send({ type: "pocket-viewer-link", asset: name, hash: fragment, from: expected, scroll: scroll() });
    });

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
        } else if (active && hash() === expected) {
            expected = message.hash;
            // Replace this subframe's fragment entry, not the app's history. Keep this document and its form state.
            replace(here + (expected || "#"));
        } else {
            away();
            return true;
        }

        restore = message.scroll;
        restored();
        return true;
    };
}`;
