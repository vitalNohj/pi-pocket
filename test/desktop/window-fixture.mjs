// Run only in the installer job, against its disposable Pi Pocket package and user profile.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";

if (import.meta.main) {
    const [app, work] = process.argv.slice(2);
    const bundle = join(dirname(app), "web", "app.js");

    mkdirSync(work, { recursive: true });
    writeFileSync(join(work, "window-fixture.txt"), "Pi Pocket desktop download fixture\n");
    writeFileSync(
        bundle,
        `const folder = ${JSON.stringify(work)};\n${readFileSync(new URL("./window-fixture-page.js", import.meta.url), "utf8")}`,
    );
}

// The root test uses the real installed server. This loopback fixture adds prefixed, older and
// unverified pages, and records what the browser actually sent, not what the DOM claimed it sent.
export async function downloadFixture(id) {
    const seen = new Set();
    const requests = [];
    const started = Date.now();
    const delayed = new Map();
    let currentPageLoads = 0;
    const filename = (tag) => `d4-${id}-${tag}.txt`;
    const contents = "Pi Pocket session download fixture\n";
    const slowContents = contents.repeat(4096);
    const route = (tag = "session") => `/api/c/17/download?path=folder%2F${filename(tag)}`;
    const anchor = (href, label, download = true) =>
        `<p><a href="${href}" ${download ? 'download="not-a-local-path.txt"' : ""}>${label}</a></p>`;
    const html = (title, inner) => `<!doctype html><meta charset="utf-8">
        <main style="padding:50px"><h1>${title}</h1>${inner}</main>`;
    const send = (res, body, type = "text/html", headers = {}) =>
        res
            .writeHead(200, { "Content-Type": type, "Cache-Control": "no-store", ...headers })
            .end(body);
    const headers = (tag, body = contents) => ({
        "Content-Type": "application/octet-stream",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Disposition": `attachment; filename="${filename(tag)}"`,
        "Content-Length": Buffer.byteLength(body),
    });
    const attachment = (res, tag) => res.writeHead(200, headers(tag)).end(contents);

    function record(req, url, endpoint) {
        const cookie = req.headers.cookie;
        const signedIn = cookie?.split(/;\s*/).includes("window-fixture=ok") ?? false;

        // Keep the pathname and booleans, not query values or cookie contents.
        requests.push({
            ms: Date.now() - started,
            endpoint,
            method: req.method,
            path: url.pathname,
            cookiePresent: Boolean(cookie),
            signedIn,
        });

        return signedIn;
    }

    let address;
    let alternate;
    const server = createServer(async (req, res) => {
        const url = new URL(req.url, address);
        const signedIn = record(req, url, "main");
        const prefix = `/pocket/${url.pathname.split("/")[2]}`;
        const path = url.pathname.slice(prefix.length);
        const kind = prefix.split("/").at(-1);
        const cookie = `window-fixture=ok; Path=${prefix}/; HttpOnly; SameSite=Strict`;

        if (!["current", "legacy", "preview"].includes(kind)) {
            res.writeHead(404).end();
        } else if (path === "/api/pocket/info" && kind === "current") {
            send(res, JSON.stringify({ name: "pi-pocket", bridge: 1 }), "application/json");
        } else if (path === "/manifest.webmanifest" && kind === "legacy") {
            send(res, JSON.stringify({ name: "Pi Pocket" }), "application/manifest+json");
        } else if (path === "/api/me") {
            if (!signedIn) {
                res.writeHead(401).end();
            } else {
                send(
                    res,
                    JSON.stringify({ user: { id: "fixture", name: "Fixture", role: "owner" } }),
                    "application/json",
                );
            }
        } else if (path === "/api/c/17/download") {
            const tag = [kind, "stale", "cross", "reload"].find(
                (key) => url.searchParams.get("path") === `folder/${filename(key)}`,
            );

            if (!tag) {
                res.writeHead(404).end();
            } else if (signedIn || kind === "preview") {
                seen.add(tag);

                if (tag === "stale") {
                    delayed.set(tag, () => {
                        if (!res.destroyed) {
                            attachment(res, tag);
                        }
                    });
                } else if (tag === "reload") {
                    // Give the browser enough data to start streaming before the same-server reload.
                    const first = 65536;

                    res.writeHead(200, headers(tag, slowContents)).write(
                        slowContents.slice(0, first),
                    );
                    delayed.set(tag, () => {
                        if (!res.destroyed) {
                            res.end(slowContents.slice(first));
                        }
                    });
                } else {
                    attachment(res, tag);
                }
            } else {
                // A sign-in interstitial can still initiate an ordinary download. It is not the
                // authenticated route's attachment, so the web view must ask for a destination.
                seen.add("signed-out");
                send(res, "Please sign in.\n", "application/octet-stream");
            }
        } else if (path === "/jump") {
            res.writeHead(302, { Location: prefix + route(kind) }).end();
        } else if (path === "/api/c/17/download/more" || path === "/ordinary") {
            attachment(res, path === "/ordinary" ? "ordinary" : "lookalike");
        } else if (path === "/sign-out") {
            res.writeHead(204, { "Set-Cookie": `${cookie}; Max-Age=0` }).end();
        } else if (path === "/upload" && req.method === "POST") {
            const chunks = [];

            for await (const chunk of req) {
                chunks.push(chunk);
            }

            if (Buffer.concat(chunks).toString() === contents) {
                seen.add("upload");
            }

            res.writeHead(204).end();
        } else if (path === "" || path === "/") {
            if (kind === "legacy" && path === "") {
                res.writeHead(302, { Location: `${prefix}/` }).end();

                return;
            }

            if (kind === "current") {
                currentPageLoads++;
            }

            const session = anchor(prefix + route(kind), `Session file ${kind}`);
            const controls =
                kind === "current"
                    ? `
                ${anchor(`${prefix}/ordinary`, "Ordinary file")}
                ${anchor(`${prefix}/api/c/17/download/more?path=${filename("lookalike")}`, "Lookalike file")}
                ${anchor(`${prefix}/jump`, "Redirected file")}
                ${anchor(prefix + route("reload"), "File during reload")}
                <p><button id="out">Sign out fixture</button></p>
                <p><input type="file" id="file" hidden><button id="pick">Choose upload file</button></p>
                <script>
                    document.querySelector('#out').onclick = async (event) => {
                        const button = event.currentTarget;
                        await fetch('${prefix}/sign-out');
                        button.textContent = 'Fixture signed out';
                    };
                    const file = document.querySelector('#file');
                    document.querySelector('#pick').onclick = () => file.click();
                    file.onchange = () => fetch('${prefix}/upload', {method:'POST', body:file.files[0]});
                </script>`
                    : kind === "legacy"
                      ? `
                ${anchor(prefix + route("stale"), "Wait for file")}
                ${anchor(alternate, "Sign-in origin", false)}
                <script>
                    if (window.pocketHost || window.__piPocketWindow) document.body.textContent = 'Unexpected bridge';
                </script>`
                      : "";

            send(
                res,
                html(`Download fixture ${kind}`, session + controls),
                "text/html",
                kind === "preview" ? {} : { "Set-Cookie": cookie },
            );
        } else {
            res.writeHead(404).end();
        }
    });
    const signIn = createServer((req, res) => {
        record(req, new URL(req.url, alternate), "alternate");
        send(
            res,
            html(
                "Fixture sign-in origin",
                anchor(address + "/pocket/legacy" + route("cross"), "Cross-origin file") +
                    anchor(address + "/pocket/legacy/", "Return to legacy page", false),
            ),
        );
    });

    async function listen(socket) {
        await new Promise((resolve, reject) => {
            socket.once("error", reject);
            socket.listen(0, "127.0.0.1", resolve);
        });

        return `http://127.0.0.1:${socket.address().port}`;
    }

    address = await listen(server);
    alternate = await listen(signIn);

    return {
        current: address + "/pocket/current",
        legacy: address + "/pocket/legacy",
        preview: address + "/pocket/preview",
        alternate,
        filename,
        contents,
        slowContents,
        seen,
        requests,
        currentPageLoads: () => currentPageLoads,
        release(tag) {
            delayed.get(tag)?.();
            delayed.delete(tag);
        },
        close() {
            for (const socket of [server, signIn]) {
                socket.close();
                socket.closeAllConnections();
            }
        },
    };
}
