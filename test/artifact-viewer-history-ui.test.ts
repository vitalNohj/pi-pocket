// The viewer owns only the locations it can restore, not the opaque frame's browser history.
import {
    type App,
    cleanUp,
    context,
    newSession,
    openApp,
    root,
    scriptedModel,
    until,
    work,
} from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, test } from "node:test";
import { Browsers } from "../src/server/browser.ts";
import { findBrowser } from "../src/server/browser/discovery.ts";
import type { BrowserPage } from "../src/server/browser/page.ts";
import createArtifacts from "../src/server/extensions/artifacts.ts";
import type { PocketHost } from "../src/server/host.ts";
import { createHandler } from "../src/server/http.ts";

let app: App;
let server: Server;
let reportServer: Server;
let browsers: Browsers;
let page: BrowserPage;
const reports: { name: string | null; hash: string | null; y: number }[] = [];
const back = ".viewer-history button:first-child";
const forward = ".viewer-history button:last-child";
const SLOW = 15_000;

async function inPage<T>(expression: string): Promise<T> {
    return JSON.parse(await page.evaluate(`return JSON.stringify(${expression})`)) as T;
}

async function showing(name: string, hash = "", y?: number) {
    await until(
        () => {
            const last = reports.at(-1);

            return last?.name === name && last.hash === hash && (y === undefined || last.y === y);
        },
        `${name}${hash}${y === undefined ? "" : ` at scroll ${y}`}`,
        SLOW,
    ).catch((error: unknown) => {
        throw new Error(
            `${String(error)}; last frame reports: ${JSON.stringify(reports.slice(-5))}`,
        );
    });
}

async function scrollPastFirstAnchor(name: string): Promise<number> {
    // The fixture scrolls to the start of the second 1400px section, with a 100px margin.
    await showing(name, "#one", 1300);
    await page.scroll(undefined, 240);
    await until(
        () => {
            const last = reports.at(-1);

            return last?.name === name && last.hash === "#one" && last.y > 1400;
        },
        `${name} to report scroll past its first anchor`,
        SLOW,
    );

    return reports.at(-1)!.y;
}

function buttons() {
    return inPage<boolean[]>(
        `Array.from(document.querySelectorAll('.viewer-history button'), (button) => !button.disabled)`,
    );
}

async function availability(canBack: boolean, canForward: boolean) {
    await until(
        async () => (await buttons()).join() === [canBack, canForward].join(),
        `Back ${canBack}, Forward ${canForward}`,
        SLOW,
    );
}

async function open(version: number, id = "guide") {
    await page.evaluate(
        `const { openSheet } = await import('/store.js'); openSheet({ type: 'viewer', id: ${JSON.stringify(id)}, version: ${version} });`,
    );
    await availability(false, false);
    await page.evaluate(
        `await Promise.all(document.querySelector('.viewer').getAnimations().map((animation) => animation.finished));`,
    );
}

async function tap(which: number) {
    const xy = await inPage<{ x: number; y: number }>(`(() => {
        const box = document.querySelector('.viewer iframe').getBoundingClientRect();
        return { x: Math.round(box.x) + 35 + ${which} * 72, y: Math.round(box.y) + 20 };
    })()`);

    await page.click(xy);
}

function fixture(report: string, name: string, links: string) {
    return `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
<style>
body{margin:0;font:16px system-ui} nav{position:fixed;top:0;left:0;background:white}
a{display:inline-grid;place-items:center;width:72px;height:42px} section{height:1400px;scroll-margin-top:100px}
</style><nav>${links}</nav><section>${name}</section><section id="one">First</section>
<section id="two">Second</section>
<script>
const report = ${JSON.stringify(report)};
const update = () => fetch(report + '?name=' + ${JSON.stringify(name)} + '&hash=' +
    encodeURIComponent(location.hash) + '&y=' + Math.round(scrollY), { mode: 'no-cors' });
for (const event of ['load', 'scroll', 'hashchange']) addEventListener(event, update);
</script>`;
}

async function listen(http: Server) {
    await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));

    return `http://127.0.0.1:${(http.address() as { port: number }).port}`;
}

after(async () => {
    await browsers?.closeAll({ final: true });
    reportServer?.closeAllConnections();
    reportServer?.close();
    server?.closeAllConnections();
    server?.close();
    await app?.close();
    cleanUp();
});

test(
    "viewer links, scroll, old versions, branching, reload and an untracked document",
    { skip: findBrowser() === undefined },
    async (t) => {
        app = await openApp(scriptedModel());
        const session = await newSession(app);
        const publish = (args: object, callId: string) =>
            createArtifacts({} as PocketHost).tools![0]!.execute(
                { id: "guide", title: "Synthetic guide", ...args } as never,
                {
                    conversationId: session,
                    taskId: 9876,
                    callId,
                    agent: async () => ({ cwd: work }),
                    snapshot: app.harness.snapshot.bind(app.harness),
                    commit: app.harness.commit.bind(app.harness),
                } as never,
                context,
            );

        reportServer = createServer((request, response) => {
            const url = new URL(request.url ?? "/", "http://localhost");

            reports.push({
                name: url.searchParams.get("name"),
                hash: url.searchParams.get("hash"),
                y: Number(url.searchParams.get("y")),
            });
            response.writeHead(204).end();
        });
        const report = await listen(reportServer);
        const menu = `<a href="#one">First</a><a href="#two">Second</a><a href="sub/page.html#one">Details</a><a href="other.htm?keep=1">Query</a>`;

        await publish(
            {
                content: fixture(report, "v1", menu),
                assets: [
                    {
                        name: "sub/page.html",
                        content: fixture(report, "detail1", `<a href="../other.htm#two">Other</a>`),
                    },
                    {
                        name: "other.htm",
                        content: fixture(report, "other", `<a href="#one">First</a>`),
                    },
                ],
            },
            "first",
        );
        await publish(
            {
                content: fixture(report, "v2", menu),
                assets: [{ name: "sub/page.html", content: fixture(report, "detail2", "") }],
            },
            "second",
        );
        await publish(
            {
                id: "external-base",
                content: fixture(report, "external-base", '<a href="#one">External</a>').replace(
                    "<meta",
                    `<base href="${report}/"><meta`,
                ),
            },
            "third",
        );
        await publish(
            {
                id: "handled-links",
                content:
                    fixture(
                        report,
                        "handled-links",
                        '<a href="#one" id="handled">Handled</a><a href="#two">Second</a>',
                    ) +
                    `<script>
// Install the Window handler during this click, after the bridge has already started listening.
document.addEventListener('click', (click) => {
    if (!click.target.closest('#handled')) return;
    window.addEventListener('click', (event) => {
        const result = event.defaultPrevented ? 'bridge-canceled-first' : 'artifact-canceled';
        event.preventDefault();
        fetch(report + '?name=' + result, { mode: 'no-cors' });
    }, { once: true });
});
</script>`,
            },
            "fourth",
        );
        server = createServer(
            createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }),
        );
        const base = await listen(server);

        browsers = new Browsers({
            dataDir: mkdtempSync(join(root, "viewer-history-")),
            load: async () => undefined,
            save: () => {},
        });
        page = await browsers.open(1);
        await page.setViewport({ width: 1440, height: 900, scale: 1, mobile: false });
        await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
        await page.navigate(`${base}/s/${session}`);
        await until(
            () => inPage<boolean>(`Boolean(document.querySelector('.composer textarea'))`),
            "the message box",
            SLOW,
        );
        await open(1);
        await showing("v1");

        const appPlace = await inPage<[string, number]>("[location.pathname, history.length]");
        const initialMount = await inPage<string>(
            `document.querySelector('.viewer iframe').dataset.viewerMount`,
        );

        await tap(0);
        await showing("v1", "#one");
        await availability(true, false);
        assert.equal(
            await inPage<string>(`document.querySelector('.viewer iframe').dataset.viewerMount`),
            initialMount,
        );
        const y = await scrollPastFirstAnchor("v1");

        await tap(1);
        await showing("v1", "#two");
        await page.click({ selector: back });
        await showing("v1", "#one", y);
        await availability(true, true);
        await page.click({ selector: forward });
        await showing("v1", "#two");
        await page.click({ selector: back });
        await showing("v1", "#one", y);
        await availability(true, true);

        await tap(2); // a branch after Back, still in the old bundle
        await showing("detail1", "#one");
        await availability(true, false);
        await tap(0);
        await showing("other", "#two");
        await availability(true, false);

        for (let reload = 0; reload < 2; reload += 1) {
            const count = reports.length;

            await page.click({ selector: '.viewer-head button[title="Reload"]' });
            await until(() => reports.length > count, "the bundle page to reload", SLOW);
            await showing("other", "#two");
        }

        await page.click({ selector: back }); // exactly one step, not a reload
        await showing("detail1", "#one");
        await page.click({ selector: back });
        await showing("v1", "#one", y);
        await availability(true, true);
        await page.select({ selector: '.viewer-head select[aria-label="Version"]' }, "2");
        await showing("v2");
        await availability(true, false);
        await page.click({ selector: back });
        await showing("v1", "#one", y);
        assert.equal(
            await inPage<string>(`document.querySelector('.viewer-head select').value`),
            "1",
        );
        assert.deepEqual(
            await inPage<[string, number]>("[location.pathname, history.length]"),
            appPlace,
        );

        await tap(3); // an asset with a query uses the frame's native navigation, not the viewer's
        await showing("other");
        await until(
            async () => (await buttons()).length === 0,
            "the viewer to stop tracking the opaque page",
            SLOW,
        );
        await page.click({ selector: '.viewer-head button[title="Reload"]' });
        await showing("v1", "#one", y);
        await availability(true, true);

        await page.setViewport({ width: 390, height: 844, scale: 1, mobile: true });
        const fits =
            await inPage<boolean>(`Array.from(document.querySelectorAll('.viewer-history button')).every((button) => {
        const box = button.getBoundingClientRect();
        return box.height >= 40 && box.width >= 40 && box.x >= 0 && box.right <= innerWidth;
    })`);

        assert.equal(fits, true);
        await page.evaluate(`document.querySelector('.viewer-close').focus();`);
        await page.press("Tab");
        assert.equal(await inPage<string>("document.activeElement.textContent.trim()"), "Back");
        await page.press("Enter");
        await showing("v1", "", 0);
        await availability(false, true);
        await page.click({ selector: ".viewer-close" });
        await until(
            async () => !(await inPage<boolean>(`Boolean(document.querySelector('.viewer'))`)),
            "the viewer to close",
            SLOW,
        );
        await open(1);
        await availability(false, false);

        // Only the server's bundle base gets special fragment handling, not an authored external base.
        await open(1, "external-base");
        await showing("external-base");
        await tap(0);
        await until(
            async () => (await buttons()).length === 0,
            "the external base to use native navigation",
            SLOW,
        );
        await page.setViewport({ width: 1440, height: 900, scale: 1, mobile: false });

        await t.test(
            "Close in Share restores the bundle page, scroll, and both directions",
            async () => {
                await open(1);
                await showing("v1");
                await tap(2);
                const y = await scrollPastFirstAnchor("detail1");

                await tap(0);
                await showing("other", "#two");
                await page.click({ selector: back });
                await showing("detail1", "#one", y);
                await availability(true, true);
                await page.click({
                    selector: '.viewer-head button[title="Publish it to anyone with a link"]',
                });
                await until(
                    () =>
                        inPage<boolean>(
                            `Boolean(document.querySelector('[data-sheet="artifact-share"]'))`,
                        ),
                    "the Share sheet",
                    SLOW,
                );
                await page.evaluate(
                    `await Promise.all(document.querySelector('[data-sheet="artifact-share"]').getAnimations().map((animation) => animation.finished));`,
                );
                const count = reports.length;

                await page.click({
                    selector: '[data-sheet="artifact-share"] button[aria-label="Close"]',
                });
                await until(() => reports.length > count, "the viewer page to load again", SLOW);
                await availability(true, true);
                await showing("detail1", "#one", y);
                await page.click({ selector: forward });
                await showing("other", "#two");
                await page.click({ selector: back });
                await showing("detail1", "#one", y);
                await page.click({ selector: back });
                await showing("v1");
                await availability(false, true);
            },
        );

        await t.test(
            "a Window click handler can cancel the link before the viewer acts",
            async () => {
                await open(1, "handled-links");
                await showing("handled-links");
                await tap(0);
                const result = () =>
                    reports.find(
                        ({ name }) =>
                            name === "artifact-canceled" || name === "bridge-canceled-first",
                    );

                await until(
                    () => result() !== undefined,
                    "the artifact's late Window handler",
                    SLOW,
                );
                assert.equal(
                    result()?.name,
                    "artifact-canceled",
                    "the artifact saw an uncanceled click",
                );
                await availability(false, false);
                await tap(1);
                await showing("handled-links", "#two");
                await page.click({ selector: back });
                await showing("handled-links", "", 0);
                await availability(false, true);
            },
        );
    },
);
