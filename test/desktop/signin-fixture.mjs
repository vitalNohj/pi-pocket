// Disposable gateway and sign-in page. Both use an ephemeral port and a synthetic session cookie.
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as createSecureServer } from "node:https";
import { pathToFileURL } from "node:url";

function listen(handler, host, tls) {
    const server = tls ? createSecureServer(tls, handler) : createServer(handler);

    return new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, host, () => {
            const name = host.includes(":") ? `[${host}]` : host;
            const origin = `${tls ? "https" : "http"}://${name}:${server.address().port}`;

            resolve({
                origin,
                close() {
                    return new Promise((done) => {
                        server.close(done);
                        server.closeAllConnections();
                    });
                },
            });
        });
    });
}

const heading = (text) => `<!doctype html><meta charset="utf-8"><h1>${text}</h1>`;
const identity = JSON.stringify({ name: "pi-pocket", bridge: 1 });

function send(response, status, type, body) {
    response.writeHead(status, { "content-type": type, "cache-control": "no-store" });
    response.end(body);
}

function redirect(response, location, headers = {}) {
    response.writeHead(303, { location, ...headers });
    response.end();
}

// A gateway page's service worker that answers the identity route itself. The identity check
// must ask the network, never this worker.
const worker = `
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (event) => {
    if (new URL(event.request.url).pathname === '/gateway/api/pocket/info') {
        fetch('/gateway/seen/worker-answered');
        event.respondWith(new Response(${JSON.stringify(identity)}, {
            headers: { 'content-type': 'application/json' },
        }));
    }
});
`;
const workerPage = `
    if (navigator.serviceWorker) {
        const controlled = () => fetch('/gateway/seen/worker-controlled');
        navigator.serviceWorker.addEventListener('controllerchange', controlled);
        navigator.serviceWorker.register('/gateway/sw.js', { scope: '/' })
            .then(() => navigator.serviceWorker.controller && controlled())
            .catch(() => fetch('/gateway/seen/worker-failed'));
    } else {
        fetch('/gateway/seen/worker-unsupported');
    }
`;

export async function previewGateway({ host = "127.0.0.1", tls, untrustedTls } = {}) {
    const newSession = () => `pp_preview=${randomBytes(16).toString("hex")}`;
    const sessionCookie = (value) =>
        `${value}; Path=/gateway; HttpOnly; SameSite=Lax${tls ? "; Secure" : ""}`;
    let session = newSession();
    let renewed = 0;
    const notes = new Set();
    const authenticated = (request) => request.headers.cookie?.split(/;\s*/).includes(session);
    const entry = "/gateway";
    const info = `${entry}/api/pocket/info`;
    let phase = "normal";
    let gate;
    let held;
    let observed;
    let pages = 0;
    let foreignIdentity = 0;
    let tlsPages = 0;
    const trap =
        untrustedTls &&
        (await listen(
            (_, response) => {
                tlsPages++;
                send(response, 200, "text/html", heading("Untrusted TLS fixture"));
            },
            host,
            untrustedTls,
        ));
    const provider = await listen(
        (request, response) => {
            const path = request.url;

            if (path === "/login" && request.method === "POST") {
                // Cookies are not port-scoped. The provider can set this synthetic cookie, but
                // its origin and a frame in its page must not be mistaken for the gateway tab.
                redirect(response, "/waiting", { "set-cookie": sessionCookie(session) });
            } else if (path === "/login" || path === "/login?popup-on-load") {
                send(
                    response,
                    200,
                    "text/html",
                    heading("Fixture sign-in") +
                        `
                <form method="post"><button>Sign in to fixture</button></form>
                <form method="post" action="/blocked"><button>Block embedded sign-in</button></form>
                <p><a href="/login" target="_blank">Open sign-in popup</a></p>
                <p><button type="button" onclick="window.open('/login', 'signin', 'width=480,height=640')">Open sign-in window</button></p>
                <script>if (location.search === '?popup-on-load') window.open('/login', 'unasked')</script>
                <p><a href="/login?popup-on-load">Open a page that tries a popup</a></p>
                <p><a href="/denied">Follow denied redirect</a></p>
                ${trap ? `<p><a href="${trap.origin}/">Open untrusted TLS fixture</a></p>` : ""}
                <script>fetch('/seen/provider-' + (window.pocketHost ? 'host' : 'plain'))</script>
            `,
                );
            } else if (path === "/blocked") {
                // Real providers answer with an ordinary page that refuses embedded browsers.
                send(response, 200, "text/html", heading("The fixture blocks embedded sign-in"));
            } else if (path === "/waiting") {
                notes.add("provider-waiting");
                send(
                    response,
                    200,
                    "text/html",
                    heading("Fixture provider signed in") +
                        `
                <p><a href="${gate.origin + entry}">Continue to test Pi Pocket</a></p>
                <iframe title="Test gateway frame" src="${gate.origin + entry}/frame"></iframe>
                <script>fetch('/seen/provider-' + (window.pocketHost ? 'host' : 'plain'))</script>
            `,
                );
            } else if (path === "/denied") {
                // A later, unlisted top-level redirect after the anonymous Check already passed.
                redirect(response, `${gate.origin.replace(host, "localhost")}${entry}`);
            } else if (path === info && authenticated(request)) {
                foreignIdentity++;
                send(response, 200, "application/json", identity);
            } else if (path?.startsWith("/seen/")) {
                notes.add(path.slice("/seen/".length));
                response.end();
            } else {
                send(response, 404, "text/plain", "No fixture route");
            }
        },
        host,
        tls,
    );

    gate = await listen(
        (request, response) => {
            const path = request.url;
            const hasCookie = authenticated(request);

            if (path === info) {
                const fromFrame = request.headers.referer === `${gate.origin}${entry}/frame`;

                if (!hasCookie) {
                    redirect(response, `${provider.origin}/login`);
                } else if (fromFrame) {
                    notes.add("frame-cookie");
                    send(response, 200, "application/json", identity);
                } else if (phase === "other-origin") {
                    notes.add("identity-redirect");
                    redirect(response, provider.origin + info);
                } else if (phase === "worker") {
                    // Only the gateway page's service worker claims that this is Pi Pocket.
                    notes.add("worker-network-check");
                    send(response, 403, "text/plain", "Not Pi Pocket while the worker phase runs");
                } else if (phase === "stale") {
                    held = response;
                    observed?.end("data: leave\n\n");
                } else {
                    // The gateway renews its session in the identity reply and stops accepting the
                    // old one. The promoted page loads only if the app kept the renewed cookie.
                    notes.add("top-cookie");
                    session = newSession();
                    renewed++;
                    response.writeHead(200, {
                        "content-type": "application/json",
                        "cache-control": "no-store",
                        "set-cookie": sessionCookie(session),
                    });
                    response.end(identity);
                }
            } else if (path === entry) {
                if (!hasCookie) {
                    redirect(response, `${provider.origin}/login`);
                } else {
                    pages++;
                    send(
                        response,
                        200,
                        "text/html",
                        heading("Cookie-gated Pi Pocket fixture") +
                            `
                    <p><a href="${provider.origin}/denied">Follow denied redirect</a></p>
                    ${trap ? `<p><a href="${trap.origin}">Open untrusted TLS fixture</a></p>` : ""}
                    <p id="host"></p>
                    <script>
                        const host = window.pocketHost?.capabilities?.includes('menu');
                        document.getElementById('host').textContent = host ? 'Desktop actions enabled' : 'Webpage only';
                        fetch('${entry}/seen/top-' + (host ? 'host' : 'plain'));
                        ${
                            phase === "stale"
                                ? `
                            const monitor = new EventSource('${entry}/leave');
                            monitor.onmessage = () => {
                                monitor.close();
                                location.replace('${provider.origin}/waiting');
                            };
                        `
                                : ""
                        }
                        ${phase === "worker" ? workerPage : ""}
                    </script>
                `,
                    );
                }
            } else if (path === `${entry}/sw.js`) {
                response.writeHead(200, {
                    "content-type": "text/javascript",
                    "cache-control": "no-store",
                    "service-worker-allowed": "/",
                });
                response.end(worker);
            } else if (path === `${entry}/frame`) {
                send(
                    response,
                    200,
                    "text/html",
                    heading("Fixture frame") +
                        `
                <script>
                    fetch('${entry}/seen/frame-' + (window.pocketHost ? 'host' : 'plain'));
                    fetch('${info}');
                </script>
            `,
                );
            } else if (path === `${entry}/leave` && phase === "stale") {
                response.writeHead(200, {
                    "content-type": "text/event-stream",
                    "cache-control": "no-store",
                });
                response.flushHeaders();
                observed = response;

                if (held) {
                    observed.end("data: leave\n\n");
                }
            } else if (path?.startsWith(`${entry}/seen/`)) {
                notes.add(path.slice(`${entry}/seen/`.length));
                response.end();
            } else {
                send(response, 404, "text/plain", "No fixture route");
            }
        },
        host,
        tls,
    );

    return {
        address: gate.origin + entry,
        provider: provider.origin,
        tlsOrigin: trap?.origin,
        seen: (name) => notes.has(name),
        forget: (name) => notes.delete(name),
        neverTrusted: () =>
            !notes.has("top-host") && !notes.has("provider-host") && !notes.has("frame-host"),
        pages: () => pages,
        renewed: () => renewed,
        foreignIdentity: () => foreignIdentity,
        tlsPages: () => tlsPages,
        held: () => Boolean(held),
        release() {
            if (held && !held.destroyed) {
                send(held, 200, "application/json", identity);
            }
        },
        setPhase(next) {
            phase = next;
        },
        async close() {
            await Promise.all([gate.close(), provider.close(), trap?.close()]);
        },
    };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const [host = "127.0.0.1", key, cert] = process.argv.slice(2);
    const tls = key && cert ? { key: await readFile(key), cert: await readFile(cert) } : undefined;
    const fixture = await previewGateway({ host, tls });

    console.log(`Server address: ${fixture.address}\nAllowed sign-in origin: ${fixture.provider}`);
}
