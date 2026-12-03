// The session list lets go of old app trees: switching sessions leaves no detached transcript alive.
import { type App, cleanUp, newSession, openApp, root, say, scriptedModel } from "./helpers.ts";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { after, before, test } from "node:test";
import { Browsers } from "../src/server/browser.ts";
import { findBrowser } from "../src/server/browser/discovery.ts";
import { createHandler } from "../src/server/http.ts";

const real = { skip: findBrowser() === undefined ? "no Chromium-based browser" : false } as const;
const host = "127.0.0.1";
const ids: number[] = [];
let app: App, server: Server, browsers: Browsers, url: string;

before(async () => {
    app = await openApp(scriptedModel());

    for (const at of [0, 1, 2]) {
        ids.push(await newSession(app));
        await say(app, ids[at] as never, `hello ${at}`);
    }

    server = createServer(createHandler({ app, listen: { host, port: 0 }, restart() {} }));
    await new Promise<void>((resolve) => server.listen(0, host, resolve));
    const token = encodeURIComponent(app.config.ownerToken);
    const [dataDir, args] = [`${root}/leak`, ["--js-flags=--expose-gc"]];

    url = `http://${host}:${(server.address() as { port: number }).port}/login?token=${token}`;
    browsers = new Browsers({ dataDir, load: async () => undefined, save() {}, args });
});

after(async () => {
    await browsers?.closeAll({ final: true });
    server?.close();
    await app?.close();
    cleanUp();
});

for (const [at, start] of ["a session", "the list"].entries()) {
    test(`switching sessions after a start on ${start} frees the transcripts`, real, async () => {
        const page = await browsers.open(at + 1);

        await page.navigate(`${url}&next=${at === 0 ? `/s/${ids[0]}` : "/"}`);
        const alive = await page.evaluate(`
            const { navigate, store } = await import("/store.js");
            const ids = ${JSON.stringify(ids)};
            const refs = [];
            const until = async (check, what) => {
                const end = performance.now() + 10_000;

                for (;;) {
                    const state = check();
                    if (state) { return state; }
                    if (performance.now() > end) { throw new Error("Timed out waiting for " + what); }
                    await new Promise((resolve) => requestAnimationFrame(resolve));
                }
            };
            const scroller = (index) => {
                const transcript = document.querySelector('main.scroller [data-part="transcript"]');

                return store.state.view?.conversation?.id === ids[index] &&
                    transcript?.textContent.includes('hello ' + index) &&
                    transcript.closest('main.scroller');
            };
            const list = () => store.state.conversationId === null &&
                document.querySelector(':is(.sidebar, .home-list) .session-row[data-id="${ids[0]}"]');

            await until(() => store.state.connection === "open" && store.state.sessionsLoaded &&
                ${at === 0 ? "scroller(0)" : "list()"}, "the initial ${start}");

            for (let at = 0; at <= 50; at++) {
                const index = at % ids.length;
                const id = ids[index];

                navigate(id);
                const node = await until(() => scroller(index), "the transcript for session " + id);

                if (refs.at(-1)?.deref()?.isConnected) {
                    throw new Error('The previous transcript has not detached');
                }

                refs.push(new WeakRef(node));
            }

            // Collect in its own task so the stack of the running script does not keep DOM wrappers alive.
            await gc({ type: 'major', execution: 'async', flavor: 'last-resort' });
            const old = refs.map((ref) => ref.deref()).filter((each) => each?.isConnected === false);

            return JSON.stringify(new Set(old).size);
        `);

        assert.ok(Number(alive) <= 2, `${alive} old transcripts are still in memory`);
    });
}
