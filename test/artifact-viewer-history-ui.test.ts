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
import { createServer, type Server, type ServerResponse } from "node:http";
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
const reports: {
    name: string | null;
    hash: string | null;
    y: number;
    event: string | null;
    anchorInView: boolean;
}[] = [];
const shareScroll = 700;
const back = ".viewer-history button:first-child";
const forward = ".viewer-history button:last-child";
const SLOW = 15_000;

async function inPage<T>(expression: string): Promise<T> {
    return JSON.parse(await page.evaluate(`return JSON.stringify(${expression})`)) as T;
}

async function showing(name: string, hash = "", y?: number, since = 0) {
    await until(
        () => {
            const last = reports.at(-1);

            return (
                reports.length > since &&
                last?.name === name &&
                last.hash === hash &&
                (y === undefined || last.y === y)
            );
        },
        `${name}${hash}${y === undefined ? "" : ` at scroll ${y}`}`,
        SLOW,
    ).catch((error: unknown) => {
        throw new Error(
            `${String(error)}; last frame reports: ${JSON.stringify(reports.slice(-5))}`,
        );
    });

    return reports.at(-1)!;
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

const mountKey = () =>
    inPage<string>(`document.querySelector('.viewer iframe').dataset.viewerMount`);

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

async function tap(which: number, top = 20) {
    const xy = await inPage<{ x: number; y: number }>(`(() => {
        const box = document.querySelector('.viewer iframe').getBoundingClientRect();
        return { x: Math.round(box.x) + 35 + ${which} * 72, y: Math.round(box.y) + ${top} };
    })()`);

    await page.click(xy);
}

// Let the test move the viewer or the document while a command is still on its way to the frame.
async function holdVisit() {
    await page.evaluate(`
const post = MessagePort.prototype.postMessage;
const hold = {
    send: null,
    port: null,
    link: null,
    release() {
        MessagePort.prototype.postMessage = post;
        hold.port?.removeEventListener('message', sawLink);
        hold.send?.();
        delete window.heldViewerVisit;
    }
};
const sawLink = (event) => {
    if (event.data?.type === 'pocket-viewer-link') hold.link = event.data.hash;
};
window.heldViewerVisit = hold;
MessagePort.prototype.postMessage = function (message, ...transfer) {
    if (message?.type === 'pocket-viewer-visit') {
        MessagePort.prototype.postMessage = post;
        hold.port = this;
        this.addEventListener('message', sawLink);
        hold.send = () => post.call(this, message, ...transfer);
        return;
    }
    return post.call(this, message, ...transfer);
};`);

    return {
        held: () => inPage<boolean>(`Boolean(window.heldViewerVisit?.send)`),
        sawLink: (hash: string) =>
            inPage<boolean>(`window.heldViewerVisit?.link === ${JSON.stringify(hash)}`),
        release: () => page.evaluate(`window.heldViewerVisit?.release();`),
    };
}

/**
 * Make the next frame's load event reach the app before its bridge's hello. A frame's message and its load event are
 * separate tasks, so either can come first. Until the frame has loaded, the hello reads as no data, so every listener
 * (the bridge's comes first) skips it; then the same hello, with its port, goes to the app again. The frame confirms
 * that it took the initial visit with a position report on that port. Replaying the hello alone does not confirm it.
 */
async function holdHelloUntilLoad() {
    await page.evaluate(`
const real = Object.getOwnPropertyDescriptor(MessageEvent.prototype, 'data');
const mount = document.querySelector('.viewer iframe').dataset.viewerMount;
const stop = new AbortController();
const observe = new AbortController();
let held = null;
let loaded = false;
let replayed = false;
const unhold = () => {
    stop.abort();
    Object.defineProperty(MessageEvent.prototype, 'data', real);
};
const hold = (window.heldHello = {
    order: [],
    ready: false,
    restore() {
        unhold();
        observe.abort();
    },
});
const release = () => {
    if (held && loaded && !replayed && !observe.signal.aborted) {
        replayed = true;
        unhold();
        hold.order.push('hello');
        const { source, ports } = held;
        ports[0].addEventListener('message', ({ data }) => {
            if (data?.type === 'pocket-viewer-position' && data.hash === '') {
                hold.ready = true;
                observe.abort();
            }
        }, { signal: observe.signal });
        dispatchEvent(new MessageEvent('message', { data: { type: 'pocket-bridge' }, source, ports: [...ports] }));
    }
};
Object.defineProperty(MessageEvent.prototype, 'data', {
    configurable: true,
    get() {
        const data = real.get.call(this);
        // Only the new version's frame: a late hello from the old one goes through as it is.
        const frame = document.querySelector('.viewer iframe');
        if (
            !this.isTrusted ||
            data?.type !== 'pocket-bridge' ||
            !frame ||
            frame.dataset.viewerMount === mount ||
            this.source !== frame.contentWindow ||
            (held && held !== this)
        ) {
            return data;
        }
        held = this;
        setTimeout(release, 0);
        return null;
    },
});
document.addEventListener('load', (event) => {
    const frame = event.target;
    if (frame.matches?.('.viewer iframe') && frame.dataset.viewerMount !== mount && !loaded) {
        loaded = true;
        hold.order.push('load');
        // After this load has reached the viewer's own handler.
        setTimeout(release, 0);
    }
}, { capture: true, signal: stop.signal });`);
}

function fixture(report: string, name: string, links: string) {
    return `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
<style>
body{margin:0;font:16px system-ui} nav{position:fixed;top:0;left:0;background:white}
a,button{display:inline-grid;place-items:center;width:72px;height:42px} section{height:1400px;scroll-margin-top:100px}
</style><nav>${links}</nav><section>${name}</section><section id="one">First</section>
<section id="two">Second</section>
<script>
const report = ${JSON.stringify(report)};
let pendingReport = Promise.resolve();
const update = (event) => {
    const target = location.hash === '#one' && document.getElementById('one')?.getBoundingClientRect();
    const anchorInView = Boolean(target && target.top < innerHeight && target.bottom > 0);
    const address = report + '?name=' + ${JSON.stringify(name)} + '&hash=' +
        encodeURIComponent(location.hash) + '&y=' + Math.round(scrollY) + '&event=' + event +
        '&anchorInView=' + anchorInView;
    // Send captured readings in order. An older scroll must not arrive after a newer reading from this document.
    pendingReport = pendingReport.then(() => fetch(address, { mode: 'no-cors' })).catch(() => {});
};
for (const event of ['load', 'scroll', 'hashchange']) addEventListener(event, () => update(event));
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

        const heldImages = new Set<ServerResponse>();

        const releaseImages = () => {
            for (const response of heldImages) {
                response
                    .writeHead(200, { "content-type": "image/svg+xml" })
                    .end('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>');
            }
        };

        reportServer = createServer((request, response) => {
            const url = new URL(request.url ?? "/", "http://localhost");

            if (url.pathname === "/held-image") {
                heldImages.add(response);
                response.on("close", () => heldImages.delete(response));

                return;
            }

            reports.push({
                name: url.searchParams.get("name"),
                hash: url.searchParams.get("hash"),
                y: Number(url.searchParams.get("y")),
                event: url.searchParams.get("event"),
                anchorInView: url.searchParams.get("anchorInView") === "true",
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
                        content:
                            fixture(
                                report,
                                "detail1",
                                `<a href="../other.htm#two">Other</a><button id="scroll-for-share">Scroll</button>`,
                            ) +
                            `<script>
document.getElementById('scroll-for-share').addEventListener('click', () => scrollTo(0, ${shareScroll}));
addEventListener('load', () => {
    requestAnimationFrame(() => requestAnimationFrame(() => update('share-ready')));
}, { once: true });
</script>`,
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
                assets: [
                    {
                        name: "sub/page.html",
                        content:
                            fixture(report, "detail2", "") +
                            `<img src="${report}/held-image" alt="" width="1" height="1">
<script>
requestAnimationFrame(() => update('before-load'));
addEventListener('load', () => {
    requestAnimationFrame(() => requestAnimationFrame(() => update('after-load')));
}, { once: true });
</script>`,
                    },
                ],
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
                        '<a href="#one" id="handled">Handled</a><a href="#two">Second</a><a href="#one" id="stopped">Native</a>',
                    ) +
                    `<script>
document.querySelector('#stopped').addEventListener('click', (click) => click.stopPropagation());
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
        await publish(
            {
                id: "held-page",
                content:
                    fixture(report, "held-page", '<a href="#one">First</a>') +
                    `<input aria-label="Draft" style="position:fixed;top:5px;left:100px;width:150px;height:26px">
<img src="${report}/held-image" alt="" width="1" height="1">
<script>
const draft = document.querySelector('input');
const reportDraft = () => {
    if (document.readyState !== 'complete' && draft.value === 'Synthetic draft') {
        fetch(report + '?name=draft-before-load&hash=' + encodeURIComponent(location.hash), { mode: 'no-cors' });
    }
};
draft.addEventListener('input', reportDraft);
addEventListener('hashchange', reportDraft);
</script>`,
            },
            "fifth",
        );
        await publish(
            {
                id: "scripted-fragment",
                content:
                    fixture(
                        report,
                        "scripted-fragment",
                        '<a href="#one">First</a><a href="#two">Second</a><button id="state">State</button><button id="replace">Replace</button><button id="push">Push</button><button id="hash">Hash</button>',
                    ) +
                    `<script>
for (const id of ['state', 'replace', 'push', 'hash']) {
    document.getElementById(id).addEventListener('click', () => {
        // Simulate an asynchronous router, after the click has finished bubbling.
        setTimeout(() => {
            const next = new URL(location.href);
            next.hash = '#script';
            if (id === 'state') history.replaceState({ value: id }, '');
            if (id === 'replace') history.replaceState(null, '', next.href);
            if (id === 'push') history.pushState(null, '', next.href);
            if (id === 'hash') location.hash = next.hash;
            update(id);
        }, 0);
    });
}
</script>`,
            },
            "sixth",
        );
        await publish(
            {
                id: "shadow-links",
                content:
                    fixture(
                        report,
                        "shadow-links",
                        `<span id="links"><input id="choice" type="checkbox" aria-label="Choice">
<details id="disclosure" slot="disclosure" open style="width:72px">
    <summary style="height:21px">More</summary><span style="display:block;height:21px">Read</span>
</details></span>`,
                    ) +
                    `<script>
const links = document.getElementById('links').attachShadow({ mode: 'open' });
links.innerHTML = '<style>a{display:inline-grid;place-items:center;width:72px;height:42px;vertical-align:top}</style>' +
    '<a href="#one"><span>First</span></a><a href="page.html#two"><span>Details</span></a>' +
    '<a href="page.html#one"><slot></slot></a><a href="page.html#one"><slot name="disclosure"></slot></a>';
const choice = document.getElementById('choice');
choice.addEventListener('change', () => update(choice.checked ? 'checked' : 'unchecked'));
const disclosure = document.getElementById('disclosure');
disclosure.addEventListener('toggle', () => update(disclosure.open ? 'expanded' : 'collapsed'));
</script>`,
                assets: [{ name: "page.html", content: fixture(report, "shadow-detail", "") }],
            },
            "seventh",
        );
        await publish(
            {
                id: "long-page",
                content:
                    fixture(
                        report,
                        "long-page",
                        '<a href="#one">First</a><button id="far">Scroll</button>',
                    ) +
                    `<div style="height:12000000px"></div><script>
document.getElementById('far').addEventListener('click', () => scrollTo(0, scrollY === 0 ? 800 : 11000000));
</script>`,
            },
            "eighth",
        );
        const handle = createHandler({
            app,
            listen: { host: "127.0.0.1", port: 0 },
            restart: () => {},
        });

        server = createServer((request, response) => {
            if (/\/guide\/[12]\/sub\/page\.html\?/.test(request.url ?? "")) {
                // Reproduce a skipped load-time fragment scroll without changing in-page fragment visits.
                response.setHeader("document-policy", "force-load-at-top");
            }

            return handle(request, response);
        });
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
        const initialMount = await mountKey();

        await tap(0);
        await showing("v1", "#one");
        await availability(true, false);
        assert.equal(await mountKey(), initialMount);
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

        await t.test("a bundle link scrolls its new page to the initial anchor", async () => {
            const since = reports.length;

            await tap(2); // a branch after Back, still in the old bundle
            // Any new layout reading can show the target; do not depend on an observer callback arriving.
            await until(
                () =>
                    reports
                        .slice(since)
                        .some(
                            ({ name, hash, y, anchorInView }) =>
                                name === "detail1" && hash === "#one" && y > 0 && anchorInView,
                        ),
                "the initial bundle anchor #one to come into view",
                SLOW,
            ).catch((error: unknown) => {
                throw new Error(
                    `${String(error)}; new frame reports: ${JSON.stringify(reports.slice(since))}`,
                );
            });
        });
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
                const opening = reports.length;

                await open(1);
                await showing("v1", "", undefined, opening);
                const bundle = reports.length;

                await tap(2);
                // Wait for the new frame to draw the button. This does not require a particular anchor offset.
                await until(
                    () =>
                        reports
                            .slice(bundle)
                            .some(
                                ({ name, hash, event }) =>
                                    name === "detail1" &&
                                    hash === "#one" &&
                                    event === "share-ready",
                            ),
                    "the new Share fixture to draw its scroll button",
                    SLOW,
                );
                const since = reports.length;

                // Move to a known position other than the fragment's native offset.
                await tap(1);
                const { y } = await showing("detail1", "#one", shareScroll, since);

                await tap(0);
                await showing("other", "#two");
                await page.click({ selector: back });
                await showing("detail1", "#one", y);
                await availability(true, true);
                await page.click({
                    selector: '.viewer-head button[aria-label="Share artifact"]',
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
                await availability(true, true);
                await showing("detail1", "#one", y, count);
                await until(
                    async () =>
                        !(await inPage<boolean>(
                            `Boolean(document.querySelector('[data-sheet="artifact-share"]'))`,
                        )),
                    "the Share sheet to finish closing",
                    SLOW,
                );
                await page.evaluate(
                    `await Promise.all(document.querySelector('.viewer').getAnimations().map((animation) => animation.finished));`,
                );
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

        await t.test(
            "an anchor and Back keep form input before the document finishes loading",
            async () => {
                const draftAt = (hash: string, since: number) =>
                    until(
                        () =>
                            reports
                                .slice(since)
                                .some(
                                    (report) =>
                                        report.name === "draft-before-load" && report.hash === hash,
                                ),
                        `the draft to stay at ${hash || "the first location"} while the image loads`,
                        SLOW,
                    );

                await open(1, "held-page");

                try {
                    await until(() => heldImages.size > 0, "the image request to wait", SLOW);
                    const opening = await mountKey();
                    const beforeTyping = reports.length;

                    await tap(2); // the fixed draft field
                    await page.type(undefined, "Synthetic draft", { append: true });
                    await draftAt("", beforeTyping);
                    await tap(0);
                    await availability(true, false);
                    assert.equal(
                        await mountKey(),
                        opening,
                        "the anchor keeps the frame while it loads",
                    );
                    await draftAt("#one", beforeTyping);

                    const beforeBack = reports.length;

                    await page.click({ selector: back });
                    await availability(false, true);
                    assert.equal(await mountKey(), opening, "Back keeps the frame while it loads");
                    await draftAt("", beforeBack);
                } finally {
                    releaseImages();
                }
            },
        );

        await t.test("the initial bundle anchor does not undo scroll before load", async () => {
            await open(2);
            await showing("v2");
            const since = reports.length;

            try {
                await tap(2);
                await until(() => heldImages.size > 0, "the bundle image request to wait", SLOW);
                await showing("detail2", "#one", 0, since);
                await page.scroll(undefined, 400);
                await until(
                    () => {
                        const last = reports.at(-1);

                        return last?.name === "detail2" && last.y > 0;
                    },
                    "the bundle page to scroll down before load",
                    SLOW,
                );
                await page.scroll(undefined, -800);
                await showing("detail2", "#one", 0, since);
            } finally {
                releaseImages();
            }

            const afterLoad = () =>
                reports
                    .slice(since)
                    .find((row) => row.name === "detail2" && row.event === "after-load");

            await until(() => afterLoad() !== undefined, "the bundle layout after load", SLOW);
            assert.equal(afterLoad()!.y, 0);
        });

        await t.test(
            "scripted fragment changes stop tracking without moving the cursor",
            async () => {
                const name = "scripted-fragment";

                await open(1, name);
                await showing(name);
                await tap(0);
                await showing(name, "#one");
                await tap(1);
                await showing(name, "#two");
                await page.click({ selector: back });
                await showing(name, "#one");
                await availability(true, true);
                await tap(2); // a router can write state without changing location
                await until(() => reports.at(-1)?.event === "state", "the state-only write", SLOW);
                await availability(true, true);

                for (const [index, method] of ["replace", "push", "hash"].entries()) {
                    const since = reports.length;

                    await tap(3 + index);
                    await until(
                        () =>
                            reports
                                .slice(since)
                                .some((row) => row.event === method && row.hash === "#script"),
                        `the script to change its fragment with ${method}`,
                        SLOW,
                    );
                    await until(
                        async () => (await buttons()).length === 0,
                        `the viewer to hide its controls after ${method}`,
                        SLOW,
                    );
                    const reloading = reports.length;

                    await page.click({ selector: '.viewer-head button[title="Reload"]' });
                    await showing(name, "#one", undefined, reloading);
                    await availability(true, true);
                }

                const visit = await holdVisit();

                try {
                    await page.click({ selector: back });
                    assert.equal(await visit.held(), true);
                    await tap(3);
                    await until(
                        async () => (await buttons()).length === 0,
                        "the router to leave before the held visit arrives",
                        SLOW,
                    );
                } finally {
                    await visit.release();
                }

                const reloading = reports.length;

                await page.click({ selector: '.viewer-head button[title="Reload"]' });
                await showing(name, "#one", undefined, reloading);
                await availability(true, true);
                await page.click({ selector: forward });
                await showing(name, "#two");
                await availability(true, false);
            },
        );

        await t.test(
            "an explicit version change takes precedence over a pending Back",
            async () => {
                await open(1);
                await showing("v1");
                await tap(0);
                await showing("v1", "#one");
                await tap(1);
                await showing("v1", "#two");
                await availability(true, false);
                const visit = await holdVisit();

                try {
                    await page.click({ selector: back });
                    assert.equal(await visit.held(), true);
                    await tap(2);
                    await until(() => visit.sawLink("#one"), "the bundle link to be queued", SLOW);
                    await page.select(
                        { selector: '.viewer-head select[aria-label="Version"]' },
                        "2",
                    );
                    await showing("v2");
                } finally {
                    await visit.release();
                }

                await availability(true, false);
                await page.click({ selector: back });
                await showing("v1", "#two");
                await availability(true, true);
            },
        );

        await t.test(
            "anchor and bundle links in an open shadow root use viewer history",
            async () => {
                await open(1, "shadow-links");
                await showing("shadow-links");
                await tap(0);
                await showing("shadow-links", "#one");
                await availability(true, false);
                await tap(1);
                await showing("shadow-detail", "#two");
                await page.click({ selector: back });
                await showing("shadow-links", "#one");
                await availability(true, true);
                await page.click({ selector: forward });
                await showing("shadow-detail", "#two");
                await availability(true, false);
            },
        );

        await t.test("a checkbox slotted into a shadow link still toggles", async () => {
            await open(1, "shadow-links");
            await showing("shadow-links");
            const since = reports.length;

            await tap(2);
            await until(
                () =>
                    reports
                        .slice(since)
                        .some((row) => row.name === "shadow-links" && row.event === "checked"),
                "the checkbox to toggle without following its enclosing link",
                SLOW,
            );
            await showing("shadow-links", "", 0, since);
            await availability(false, false);
        });

        await t.test(
            "a details summary keeps its action, but its contents can follow a link",
            async () => {
                const name = "shadow-links";
                const opening = reports.length;

                await open(1, name);
                // The preceding test used the same fixture. Wait for this frame, not its old report.
                await until(
                    () =>
                        reports
                            .slice(opening)
                            .some((row) => row.name === name && row.event === "load"),
                    "the new disclosure frame to load",
                    SLOW,
                );
                const since = reports.length;

                await tap(3, 10);
                await until(
                    () =>
                        reports
                            .slice(since)
                            .some((row) => row.name === name && row.event === "collapsed"),
                    "the summary to close the disclosure without following its link",
                    SLOW,
                );
                await availability(false, false);
                const reopening = reports.length;

                await tap(3, 10);
                await until(
                    () =>
                        reports
                            .slice(reopening)
                            .some((row) => row.name === name && row.event === "expanded"),
                    "the summary to open the disclosure",
                    SLOW,
                );
                await tap(3, 32);
                await showing("shadow-detail", "#one");
                await availability(true, false);
                await page.click({ selector: back });
                await showing(name);
                await availability(false, true);
            },
        );

        await t.test("an out-of-range scroll sample does not discard a link", async () => {
            const name = "long-page";

            await open(1, name);
            await showing(name);
            await tap(1);
            await showing(name, "", 800);
            await tap(0);
            await showing(name, "#one", 1300);
            await availability(true, false);
            await page.click({ selector: back });
            await showing(name, "", 800);

            await tap(1);
            await showing(name, "", 11000000);
            await tap(0);
            await showing(name, "#one", 1300);
            await availability(true, false);
            await page.click({ selector: back });
            await showing(name, "", 800);
            await availability(false, true);
        });

        await t.test("links clicked before a fragment arrives run in order", async () => {
            await open(1);
            await showing("v1");
            const visit = await holdVisit();

            try {
                await tap(0);
                await until(visit.held, "the first fragment command to be held", SLOW);
                await tap(1);
                await until(() => visit.sawLink("#two"), "the second link to be reported", SLOW);
                await tap(2);
                await until(() => visit.sawLink("#one"), "the bundle link to be reported", SLOW);
                await availability(false, false);
            } finally {
                await visit.release();
            }

            await showing("detail1", "#one");
            await page.click({ selector: back });
            await showing("v1", "#two");
            await availability(true, true);
            await page.click({ selector: back });
            await showing("v1", "#one");
            await availability(true, true);
            await page.click({ selector: back });
            await showing("v1", "");
            await availability(false, true);
        });

        await t.test("a click that does not bubble keeps native navigation", async () => {
            await open(1, "handled-links");
            await showing("handled-links");
            await tap(1);
            await showing("handled-links", "#two");
            await availability(true, false);
            await tap(2);
            await showing("handled-links", "#one");
            await until(
                async () => (await buttons()).length === 0,
                "the viewer to stop tracking the native visit",
                SLOW,
            );
        });

        await t.test(
            "a new version's frame that loads before its bridge says hello keeps Back and Forward",
            async () => {
                await open(1);
                await showing("v1");
                await holdHelloUntilLoad();

                try {
                    await page.select(
                        { selector: '.viewer-head select[aria-label="Version"]' },
                        "2",
                    );
                    await showing("v2");
                    await until(
                        () => inPage<boolean>(`window.heldHello.ready`),
                        "the new frame to report its position after the held hello",
                        SLOW,
                    );
                } finally {
                    await page.evaluate(`window.heldHello?.restore();`);
                }

                assert.deepEqual(await inPage<string[]>(`window.heldHello.order`), [
                    "load",
                    "hello",
                ]);
                await availability(true, false);
                // The late line still tracks the page: an anchor is a step that Back and Forward can restore.
                await tap(0);
                await showing("v2", "#one");
                await availability(true, false);
                await page.click({ selector: back });
                await showing("v2");
                await availability(true, true);
                await page.click({ selector: forward });
                await showing("v2", "#one");
                await availability(true, false);
            },
        );
    },
);
