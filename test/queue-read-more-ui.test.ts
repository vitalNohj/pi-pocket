// A long waiting message reads in full in the queue: Show more asks for the whole of it (the view holds only its start),
// the queue grows to a larger cap and scrolls, Show less closes it. The message box stops at 30% of the window, and the
// box with all above it at 65%, on a desktop and on a phone.
import {
    type App,
    cleanUp,
    lastText,
    newSession,
    openApp,
    owner,
    root,
    scriptedModel,
    until,
    work,
} from "./helpers.ts";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { ConversationId } from "@earendil-works/pi-durable";
import { Browsers } from "../src/server/browser.ts";
import { findBrowser } from "../src/server/browser/discovery.ts";
import type { BrowserPage } from "../src/server/browser/page.ts";
import { createHandler } from "../src/server/http.ts";

const chromium = findBrowser();
const real = {
    skip: chromium === undefined ? "no Chromium-based browser on this machine" : false,
} as const;
const DESKTOP = { width: 1280, height: 800, scale: 1, mobile: false };
const PHONE = { width: 390, height: 844, scale: 2, mobile: true };
const END = "The end of the message: READ-MORE-END.";
const more = ".inbox .queued:first-child .queued-more";
const edit = ".inbox .queued:first-child .queued-actions .button";
// Far past the 500 characters a view carries of a waiting message.
const LONG = [
    "Pi calls team start with a computer's name.",
    ...Array.from(
        { length: 14 },
        (_, index) =>
            `Point ${index + 1}: check that the queue shows this line in full, wrapped, and that it scrolls inside the waiting list.`,
    ),
    END,
].join("\n");

let app: App;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base = "";

async function inPage<T>(script: string): Promise<T> {
    return JSON.parse(await page.evaluate(script)) as T;
}

/** A few frames on: the dock has fitted itself to what changed. */
const frames = () =>
    page.evaluate(`
        for (let frame = 0; frame < 4; frame++) {
            await new Promise((resolve) => requestAnimationFrame(resolve));
        }
    `);

before(async () => {
    if (chromium === undefined) {
        return;
    }

    app = await openApp(
        scriptedModel((request) => {
            const { text } = lastText(request as never);

            return text === "Start Bash"
                ? fauxAssistantMessage(
                      [
                          fauxToolCall("bash", {
                              command:
                                  "touch bash-started; while [ ! -f release-bash ]; do sleep 0.1; done",
                              timeout: 60,
                          }),
                      ],
                      { stopReason: "toolUse" },
                  )
                : fauxAssistantMessage([fauxText(`echo: ${text}`)]);
        }),
    );
    const listen = { host: "127.0.0.1", port: 0 };
    const handler = createHandler({ app, listen, restart: () => {} });

    server = createServer((request, response) => void handler(request, response));
    await new Promise<void>((resolve) => server.listen(0, listen.host, resolve));
    base = `http://${listen.host}:${(server.address() as { port: number }).port}`;
    browsers = new Browsers({
        dataDir: mkdtempSync(join(root, "queue-read-more-ui-")),
        load: async () => undefined,
        save: () => {},
    });
    page = await browsers.open(1);
    await page.setViewport(DESKTOP);
    await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
});

after(async () => {
    await browsers?.closeAll({ final: true });
    server?.closeAllConnections();
    server?.close();
    await app?.close();
    cleanUp();
});

/** A session where Pi works, with the long message and a short one waiting. */
async function waiting(text = LONG): Promise<{ id: ConversationId; release: () => void }> {
    const cwd = mkdtempSync(join(work, "read-more-"));
    const id = await newSession(app, cwd);
    const release = () => writeFileSync(join(cwd, "release-bash"), "");

    await app.commands.submit(id, owner(app), { text: "Start Bash", requestId: "start" });
    await until(() => existsSync(join(cwd, "bash-started")), "Bash to start");
    await app.commands.submit(id, owner(app), { text, requestId: "long", mode: "steer" });
    await app.commands.submit(id, owner(app), {
        text: "A short note.",
        requestId: "short",
        mode: "followUp",
    });
    await page.navigate(`${base}/s/${id}`);
    await until(
        async () =>
            (await page.evaluate(`document.querySelectorAll(".inbox .queued").length`)) === "2",
        "both waiting rows",
    );
    await frames();

    return { id, release };
}

type Measure = {
    text: string;
    more: string | null;
    expanded: string | null;
    shortMore: string;
    queue: number;
    queueAll: number;
    oldCap: number;
    newCap: number;
    composer: number;
    window: number;
    boxMost: string;
    box: number;
};

const measure = () =>
    inPage<Measure>(`
        const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
        const [long, short] = document.querySelectorAll(".inbox .queued");
        const more = long.querySelector(".queued-more");
        const queue = document.querySelector(".inbox");
        const box = document.querySelector(".composer textarea");
        return JSON.stringify({
            text: long.querySelector(".queued-text").textContent,
            more: more && getComputedStyle(more).display !== "none" ? more.textContent.trim() : null,
            expanded: more?.getAttribute("aria-expanded") ?? null,
            shortMore: getComputedStyle(short.querySelector(".queued-more") ?? short).display,
            queue: queue.clientHeight,
            queueAll: queue.scrollHeight,
            oldCap: Math.min(innerHeight * 0.28, 12 * rem),
            newCap: Math.min(innerHeight * 0.45, 24 * rem),
            composer: document.querySelector(".composer-wrap").getBoundingClientRect().height,
            window: innerHeight,
            boxMost: getComputedStyle(box).maxHeight,
            box: box.getBoundingClientRect().height,
        });
    `);

const click = async (selector: string) => {
    assert.equal((await page.click({ selector })).covered, undefined);
    await frames();
};

for (const [name, viewport] of [
    ["desktop", DESKTOP],
    ["phone", PHONE],
] as const) {
    test(`a long waiting message reads in full, within the caps (${name})`, real, async (t) => {
        await page.setViewport(viewport);
        t.after(() => page.setViewport(DESKTOP));
        const { id, release } = await waiting();

        t.after(release);

        const closed = await measure();

        assert.equal(closed.more, "Show more", "a cut message offers Show more");
        assert.equal(closed.expanded, "false");
        assert.equal(closed.shortMore, "none", "a short one, shown whole, does not");
        assert.ok(!closed.text.includes(END), "closed, the row holds only its start");
        assert.equal(closed.boxMost, `${viewport.height * 0.3}px`, "the box stops at 30vh");

        await click(more);
        await until(
            async () => (await measure()).text.includes(END),
            "the whole message, asked for",
        );
        await frames();
        const open = await measure();

        assert.equal(open.text, LONG, "all of it, as written");
        assert.equal(open.more, "Show less");
        assert.equal(open.expanded, "true");
        assert.ok(
            open.queue > open.oldCap + 1,
            `the queue grows past its old cap: ${open.queue} > ${open.oldCap}`,
        );
        assert.ok(
            open.queue <= open.newCap + 1,
            `within its new cap: ${open.queue} <= ${open.newCap}`,
        );
        assert.ok(open.queueAll > open.queue, "the rest scrolls inside the queue");
        assert.ok(
            open.composer <= open.window * 0.65 + 1,
            `the dock and box take at most 65%: ${open.composer} of ${open.window}`,
        );

        // A long draft as well: the box stops at 30%, and the whole still fits the cap.
        await page.evaluate(`
            const box = document.querySelector(".composer textarea");
            const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
            set.call(box, Array.from({ length: 60 }, (_, line) => "draft line " + line).join("\\n"));
            box.dispatchEvent(new Event("input", { bubbles: true }));
        `);
        await frames();
        const drafted = await measure();

        assert.ok(
            drafted.box <= drafted.window * 0.3 + 1,
            `the box: ${drafted.box} of ${drafted.window}`,
        );
        assert.ok(
            drafted.composer <= drafted.window * 0.65 + 1,
            `with a long draft, still at most 65%: ${drafted.composer} of ${drafted.window}`,
        );

        // And it stays so: the dock does not go back and forth between two heights.
        const heights = await inPage<number[]>(`
            const seen = new Set();
            for (let frame = 0; frame < 12; frame++) {
                await new Promise((resolve) => requestAnimationFrame(resolve));
                seen.add(document.querySelector(".composer-wrap").getBoundingClientRect().height);
            }
            return JSON.stringify([...seen]);
        `);

        assert.deepEqual(heights, [drafted.composer], "the message box and its dock keep still");

        // Show less, at the end of the words: back to one line.
        await page.evaluate(`
            const queue = document.querySelector(".inbox");
            queue.scrollTop = queue.scrollHeight;
        `);
        await frames();

        if (viewport.mobile) {
            // Bring the end of the long row into view, even if a later row takes all the room at the bottom.
            await page.locate({ selector: more });
            const tappable = await inPage<boolean[]>(`
                return JSON.stringify(${JSON.stringify([more, edit])}.map((selector) => {
                    const button = document.querySelector(selector);
                    const { x, y, width, height } = button.getBoundingClientRect();
                    return button.contains(document.elementFromPoint(x + width / 2, y + height / 2));
                }));
            `);

            assert.deepEqual(
                tappable,
                [true, true],
                "Show less and Edit each have their own tap target",
            );
        }

        await click(more);
        const again = await measure();

        assert.equal(again.more, "Show more");
        assert.equal(again.expanded, "false");
        assert.ok(again.queue <= again.oldCap + 1, "closed, the queue is as short as before");
        await page.evaluate(`
            const box = document.querySelector(".composer textarea");
            const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
            set.call(box, "");
            box.dispatchEvent(new Event("input", { bubbles: true }));
        `);

        release();
        await until(() => !app.isBusy(id), "Pi to finish");
    });
}

test("Show more styles Reply quotes beyond the preview, but not fenced text", real, async (t) => {
    const first = "> The first passage.";
    const code = "> A line inside a code fence.";
    const last = "> The passage after the code.";
    const text = `${first}\n\n\`\`\`text\n${code}\n${LONG}\n\`\`\`\n\n${last}\n\nPlease check both passages.`;
    const { release } = await waiting(text);
    const quotes = () =>
        inPage<string[]>(`return JSON.stringify([...document.querySelectorAll(
            '.inbox .queued:first-child .queued-text [data-part="quote-block"]',
        )].map((quote) => quote.textContent));`);

    t.after(release);
    assert.deepEqual(await quotes(), [first], "the cut preview highlights only the first reply");
    assert.equal((await measure()).more, "Show more");
    await click(more);
    await until(async () => (await quotes()).includes(last), "the quote beyond the preview");
    assert.deepEqual(await quotes(), [first, last]);
    const open = await measure();

    assert.ok(open.text.includes(code), "the fenced line is readable, without quote styling");
    assert.equal(open.more, "Show less");
    await click(more);
    assert.deepEqual(await quotes(), [first], "Show less restores the highlighted preview");
});

test("the whole of a waiting message: only while it waits", real, async (t) => {
    const { id, release } = await waiting();

    t.after(release);
    const ids = await inPage<number[]>(
        `return JSON.stringify((await import("/store.js")).store.state.view.inbox.map((item) => item.id))`,
    );
    const read = (submission: number) =>
        inPage<{ status: number; text?: string }>(`
            const response = await fetch("/api/c/${id}/queued/${submission}", { headers: { "X-Pocket": "1" } });
            return JSON.stringify({ status: response.status, ...(response.ok ? await response.json() : {}) });
        `);

    assert.deepEqual(await read(ids[0]!), { status: 200, text: LONG });
    assert.equal((await read(999_999)).status, 404);
    release();
    await until(() => !app.isBusy(id), "Pi to finish");
    assert.equal((await read(ids[0]!)).status, 404, "taken by Pi, it waits no more");
});
