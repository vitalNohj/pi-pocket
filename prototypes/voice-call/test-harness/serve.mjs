// Local-only preview. Pocket's CSS and Preact files are served read-only.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import { fileURLToPath } from "node:url";

const pocket = "/home/nohj/pi-pocket";
const vendor = {
    "/pocket/style.css": `${pocket}/web/style.css`,
    "/pocket/preact.mjs": `${pocket}/node_modules/preact/dist/preact.mjs`,
    "/pocket/hooks.mjs": `${pocket}/node_modules/preact/hooks/dist/hooks.mjs`,
    "/pocket/htm.mjs": `${pocket}/node_modules/htm/dist/htm.mjs`,
};
const types = { ".css": "text/css", ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".woff2": "font/woff2" };

export async function serve(port = 0) {
    const server = createServer(async (request, response) => {
        const path = new URL(request.url, "http://localhost").pathname;
        let file;
        if (path === "/") {
            response.writeHead(302, { location: "/test-harness/index.html" }).end();
            return;
        }
        // The two runners of this Pi Pocket, as GET /api/runners gives them (the fields the sheet reads).
        if (path === "/api/runners") {
            response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify([
                { id: "mac", name: "Macbook", os: "macos", online: true, away: false },
                { id: "mono", name: "Monolith", os: "windows", online: true, away: false },
            ]));
            return;
        }
        if (Object.hasOwn(vendor, path)) file = vendor[path];
        else if (/^\/fonts\/[\w-]+\.woff2$/.test(path)) file = `${pocket}/web${path}`;
        else if (/^\/(test-harness|ext\/voice-call-proto)\/[\w-]+\.(js|html|css)$/.test(path)) {
            file = fileURLToPath(new URL(`..${path}`, import.meta.url));
        }
        try {
            if (!file) throw new Error("Not found");
            const data = await readFile(file);
            response.writeHead(200, { "content-type": types[extname(file)] }).end(data);
        } catch {
            response.writeHead(404).end("Not found");
        }
    });
    await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, "127.0.0.1", resolve);
    });
    return { url: `http://127.0.0.1:${server.address().port}/`, stop: () => server.close() };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const preview = await serve(Number(process.argv[2] ?? 0));
    console.log(preview.url);
}
