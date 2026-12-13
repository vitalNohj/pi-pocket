import { useMemo, useState } from "preact/hooks";
import { store } from "../store.js";

const HISTORY_LIMIT = 64;
// A sheet in the existing trail keeps its history while Share covers it. A new opening gets a new sheet object.
const histories = new WeakMap();
let nextMount = 0;

const locationOf = (version) => ({ version, asset: null, hash: "", scroll: null });
const sameDocument = (a, b) => a.version === b.version && a.asset === b.asset;
const current = (history) => history.locations[history.index];
const mount = (location) => ({
    key: ++nextMount,
    location,
    started: false,
    blocked: false,
    loads: 0,
    visits: 0,
    pending: null,
    links: [],
});

function historyOf(sheet, conversationId, version) {
    let history = histories.get(sheet);

    if (
        !history ||
        history.conversationId !== conversationId ||
        (current(history).version === undefined && version !== undefined)
    ) {
        history = { conversationId, locations: [locationOf(version)], index: 0 };
        histories.set(sheet, history);
    }

    return history;
}

/** Exact locations within one opening of one artifact, never destinations in the app's Back stack. */
export function useArtifactHistory(sheet, frame, { conversationId, version, theme, tracking }) {
    const history = historyOf(sheet, conversationId, version);
    const display = useMemo(() => ({ mount: mount(current(history)) }), [history, theme, tracking]);
    const [, redraw] = useState(0);
    const refresh = () => redraw((n) => n + 1);
    const location = current(history);

    // Open, or minimized to its preview (`minimizeViewer`): the same frame, so a page that moves on its own is heard.
    const active = () =>
        (store.state.sheet === sheet || store.state.viewerMini?.sheet === sheet) &&
        store.state.conversationId === conversationId;
    const matches = (element) =>
        active() &&
        element === frame.current &&
        element.dataset.viewerMount === String(display.mount.key);

    const remount = () => {
        display.mount = mount(current(history));
        refresh();
    };

    const block = () => {
        if (!display.mount.blocked) {
            display.mount.blocked = true;
            display.mount.pending = null;
            display.mount.links.length = 0;
            refresh();
        }
    };

    const show = (next, send, commit) => {
        const mounted = display.mount;

        if (mounted.pending) {
            return;
        }

        // Keep the last location until the frame confirms it took the step. A script may have moved it since we asked.
        if (mounted.started && !mounted.blocked && sameDocument(current(history), next)) {
            const { hash, scroll } = next;
            const visit = ++mounted.visits;

            if (send({ type: "pocket-viewer-visit", hash, scroll, visit })) {
                mounted.pending = { hash, visit, commit };

                return;
            }
        }

        commit();
        remount();
    };

    const record = (next) => {
        const before = current(history);

        if (!sameDocument(before, next) || before.hash !== next.hash) {
            history.locations = [...history.locations.slice(0, history.index + 1), next].slice(
                -HISTORY_LIMIT,
            );
            history.index = history.locations.length - 1;
        }
    };

    const followNextLink = (mounted, send) => {
        // Wait for the fragment visit. A new mount starts its own queue, so old clicks cannot reach it.
        const link = mounted.pending ? undefined : mounted.links.shift();

        if (link) {
            const next = { ...current(history), ...link, scroll: null };

            show(next, send, () => record(next));
        }
    };

    const step = (delta, send) => {
        const index = history.index + delta;

        if (active() && !display.mount.blocked && history.locations[index]) {
            show(history.locations[index], send, () => {
                history.index = index;
            });
        }
    };

    const address = ({ version, asset, hash }, viewer) => {
        // Rebuild a sandboxed artifact route. A report can name one HTML file, never a URL or a different version.
        const path = `/a/${conversationId}/${encodeURIComponent(sheet.id)}/${version ?? "latest"}${asset ? `/${asset}` : ""}`;
        const query = viewer && asset ? "?pocketViewer=1" : theme;

        return `${path}${query}${hash}`;
    };

    return {
        location,
        src: address(display.mount.location, true),
        tab: address(location, false),
        key: display.mount.key,
        blocked: display.mount.blocked,
        back: history.index > 0,
        forward: history.index + 1 < history.locations.length,
        reload: remount,
        choose(version) {
            if (active() && current(history).version !== version) {
                // A version choice belongs to the viewer, not the frame. It can replace a visit still on the line.
                record(locationOf(version));
                remount();
            }
        },
        step,
        ready(element, send) {
            if (tracking && matches(element) && !display.mount.blocked) {
                const { hash, scroll } = current(history);

                display.mount.started = send({ type: "pocket-viewer-visit", hash, scroll });
            }
        },
        loaded(element) {
            // A second load is a page the viewer did not take the frame to. The first says nothing about tracking: the
            // page's hello (`ready`) is a message of its own, which can reach the app before or after this load.
            if (matches(element) && ++display.mount.loads > 1) {
                block();
            }
        },
        report(message, element, send) {
            if (!matches(element) || !display.mount.started || display.mount.blocked) {
                return;
            }

            const before = current(history);
            const mounted = display.mount;

            if (message.type === "pocket-viewer-away") {
                block();
            } else if (message.type === "pocket-viewer-arrived") {
                const { pending } = mounted;

                if (pending?.visit === message.visit && pending.hash === message.hash) {
                    mounted.pending = null;
                    pending.commit();
                    followNextLink(mounted, send);
                    refresh();
                }
            } else if (message.type === "pocket-viewer-position" && message.hash === before.hash) {
                before.scroll = message.scroll;
            } else if (message.type === "pocket-viewer-link" && message.from === before.hash) {
                if (message.scroll !== null) {
                    before.scroll = message.scroll;
                }

                if (mounted.links.length < HISTORY_LIMIT) {
                    mounted.links.push({ asset: message.asset, hash: message.hash });
                }

                followNextLink(mounted, send);
            }
        },
    };
}
