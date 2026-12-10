// Evaluated by the Windows host in the top frame's isolated world, never as a page bridge, with
// service workers bypassed for the page while it runs (ShellWebViews.cs). The macOS host asks the
// network itself with the page's cookies (PreviewIdentity.swift).
async function previewIdentity(address) {
    const endpoint = new URL(address);

    if (window.top !== window || window.origin !== endpoint.origin) {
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

        if (reply.status !== 200 || reply.url !== endpoint.href || type !== "application/json") {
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

        return identity?.name === "pi-pocket" &&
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
