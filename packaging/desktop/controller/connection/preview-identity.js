// Evaluated by the native host in the top frame's isolated world, never as a page bridge.
async function previewIdentity(address) {
    const endpoint = new URL(address);
    // A fetch from this document goes through the service worker that controls it, and a worker
    // can make up any answer. Only Pi Pocket's own worker, which handles no GET, may control it.
    const ownWorker = new URL("/sw.js", endpoint.origin).href;

    const workerAllowed = () => {
        const controller = navigator.serviceWorker?.controller;

        return !controller || controller.scriptURL === ownWorker;
    };

    if (window.top !== window || window.origin !== endpoint.origin || !workerAllowed()) {
        return null;
    }

    endpoint.pathname = endpoint.pathname.replace(/\/+$/, "") + "/api/pocket/info";
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 4000);

    try {
        // Let the browser apply its own cookie rules. An allowed sign-in origin is not
        // allowed to answer for Pi Pocket, even when it shares this host's cookies.
        const reply = await fetch(endpoint.href, {
            mode: "same-origin",
            credentials: "same-origin",
            redirect: "error",
            cache: "no-store",
            headers: { Accept: "application/json" },
            signal: abort.signal,
        });
        const type = reply.headers.get("Content-Type")?.split(";", 1)[0].trim().toLowerCase();

        if (
            !workerAllowed() ||
            reply.status !== 200 ||
            reply.url !== endpoint.href ||
            type !== "application/json"
        ) {
            return null;
        }

        const reader = reply.body.getReader();
        const decoder = new TextDecoder("utf-8", { fatal: true });
        let size = 0;
        let text = "";

        for (;;) {
            const { done, value } = await reader.read();

            if (done) {
                break;
            }

            size += value.byteLength;

            if (size > 16 * 1024) {
                return null;
            }

            text += decoder.decode(value, { stream: true });
        }

        const identity = JSON.parse(text + decoder.decode());
        const bridge = identity?.bridge;

        // A worker that took control during the request could have answered it.
        return workerAllowed() &&
            identity?.name === "pi-pocket" &&
            Number.isInteger(bridge) &&
            bridge >= 0 &&
            bridge <= 1000
            ? bridge
            : null;
    } catch {
        return null;
    } finally {
        clearTimeout(timer);
        abort.abort();
    }
}
