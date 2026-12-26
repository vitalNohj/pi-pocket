// A Steer or Queue sent while Pi works shows as one card, in one place, from the tap until the server's row for it
// takes its place, however late the server's answer or its view comes (`sendCards` in `web/composer.js`).
import {
    type App,
    cleanUp,
    lastText,
    newSession,
    openApp,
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
const real = { skip: chromium === undefined ? "no Chromium-based browser on this machine" : false };
const box = ".composer textarea";
let app: App;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base: string;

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
                              timeout: 120,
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
        dataDir: mkdtempSync(join(root, "send-card-ui-")),
        load: async () => undefined,
        save: () => {},
    });
    page = await browsers.open(1);
    await page.setViewport({ width: 808, height: 555, scale: 1, mobile: false });
    await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
});

after(async () => {
    await browsers?.closeAll({ final: true });
    server?.closeAllConnections();
    server?.close();
    await app?.close();
    cleanUp();
});

const evaluate = async <T>(script: string): Promise<T> => JSON.parse(await page.evaluate(script));

/** Open a new session, and keep Pi busy in it with a Bash call that waits for `releaseBash`. */
async function startBusy(): Promise<{ id: ConversationId; releaseBash: () => void }> {
    const cwd = mkdtempSync(join(work, "send-card-"));
    const id = await newSession(app, cwd);

    await page.navigate(`${base}/s/${id}`);
    await until(
        () => evaluate<boolean>(`!!document.querySelector(${JSON.stringify(box)})`),
        "the message box",
    );
    await page.type({ selector: box }, "Start Bash");
    await sendEnabled();
    await page.press("Enter");
    await until(() => existsSync(join(cwd, "bash-started")), "Bash to start");
    await until(
        () => evaluate<boolean>(`document.querySelector(".composer.busy") !== null`),
        "the box to show Pi works",
    );
    await slowServer();

    return { id, releaseBash: () => writeFileSync(join(cwd, "release-bash"), "") };
}

const sendEnabled = () =>
    until(
        () =>
            evaluate<boolean>(
                `!!document.querySelector('.composer button[data-part="send-button"][data-state="ready"]:enabled')`,
            ),
        "the Send button to enable",
    );

/**
 * Make the server slow, as the page sees it. `submitDelay`: its answer to `submit` comes that much later.
 * `viewDelay`: each view update, in order, comes that much later. `viewHold`: view updates wait for
 * `releaseViews()`. `loseAnswer`: the next answer to `submit` is lost on the way (the server has the message).
 * The view handler is wrapped on a new connection, which the store makes again with it.
 */
async function slowServer(): Promise<void> {
    await page.evaluate(`
        if (!window.slowed) {
            window.slowed = true;
            window.submitDelay = 0;
            window.viewDelay = 0;
            window.viewHold = false;
            window.loseAnswer = false;
            const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
            const fetched = window.fetch;
            window.fetch = async (url, options) => {
                if (!/\\/submit$/.test(String(url))) {
                    return fetched(url, options);
                }
                const response = await fetched(url, options);
                await response.clone().text();
                await sleep(window.submitDelay);
                if (window.loseAnswer) {
                    window.loseAnswer = false;
                    throw new TypeError("Failed to fetch");
                }
                return response;
            };
            const waiting = [];
            let pumping = false;
            const pump = async () => {
                if (pumping) return;
                pumping = true;
                while (waiting.length > 0 && !window.viewHold) {
                    const next = waiting[0];
                    await sleep(Math.max(0, next.at - performance.now()));
                    if (window.viewHold) break;
                    waiting.shift();
                    next.run();
                }
                pumping = false;
            };
            window.releaseViews = () => { window.viewHold = false; void pump(); };
            const add = EventSource.prototype.addEventListener;
            EventSource.prototype.addEventListener = function (name, handler, ...rest) {
                if (name !== "view") return add.call(this, name, handler, ...rest);
                return add.call(this, name, (event) => {
                    waiting.push({ at: performance.now() + window.viewDelay, run: () => handler.call(this, event) });
                    void pump();
                }, ...rest);
            };
        }
        const { store } = await import("/store.js");
        store.reconnectNow();
        "slowed";
    `);
    await until(
        () =>
            evaluate<boolean>(`
                const { store } = await import("/store.js");
                String(store.state.connection === "open" && store.state.view.live.busy === true);
            `),
        "the view again",
    );
}

/**
 * Record, after each change of the page and on each animation frame, the waiting cards that hold `words` and the box,
 * as the person sees them. `tap` marks the first record after the Enter that sends.
 */
async function record(words: string): Promise<void> {
    await page.evaluate(`
        window.sendFrames = [];
        const box = document.querySelector(${JSON.stringify(box)});
        const sample = () => {
            const cards = [...document.querySelectorAll(".inbox .queued")]
                .filter((card) => card.textContent.includes(${JSON.stringify(words)}))
                .map((card) => ({
                    kind: card.querySelector(".queued-kind")?.textContent.trim(),
                    top: Math.round(card.getBoundingClientRect().top),
                    local: card.classList.contains("sending-card"),
                    state: card.dataset.state ?? null,
                }));
            const frame = { box: box.value, cards, tap: window.tapped === true };
            const json = JSON.stringify(frame);
            if (window.sendFrames.at(-1)?.json !== json) {
                window.sendFrames.push({ at: Math.round(performance.now()), json, ...frame });
            }
        };
        window.tapped = false;
        document.addEventListener("keydown", (event) => {
            if (event.key === "Enter") window.tapped = true;
        }, { capture: true, once: true });
        window.sendObserver?.disconnect();
        window.sendObserver = new MutationObserver(sample);
        window.sendObserver.observe(document.body, {
            subtree: true, childList: true, characterData: true, attributes: true,
        });
        const loop = () => {
            sample();
            window.sendFrameLoop = requestAnimationFrame(loop);
        };
        loop();
        "recording";
    `);
}

type Frame = {
    at: number;
    box: string;
    tap: boolean;
    cards: { kind: string; top: number; local: boolean; state: string | null }[];
};

async function frames(): Promise<Frame[]> {
    return evaluate(`
        cancelAnimationFrame(window.sendFrameLoop);
        window.sendObserver.disconnect();
        JSON.stringify(window.sendFrames)
    `);
}

/** From the tap on, each record shows the message once: as one card, with its label, in one place. */
function assertOneCard(all: Frame[], words: string, label: string): void {
    const from = all.findIndex((frame) => frame.tap);
    const after = all.slice(from);
    const shown = JSON.stringify(
        all.map(({ at, box, cards }) => ({ at, box, cards })),
        null,
        1,
    );

    assert.ok(from >= 0, "the tap was recorded");

    for (const frame of after) {
        assert.equal(frame.cards.length, 1, `one card at ${frame.at} ms: ${shown}`);
        assert.equal(frame.cards[0]!.kind, label, `the card's label at ${frame.at} ms: ${shown}`);
        assert.notEqual(frame.box, words, `the words left the box at ${frame.at} ms: ${shown}`);
    }

    const tops = new Set(after.map((frame) => frame.cards[0]!.top));

    assert.equal(tops.size, 1, `the card stays in one place: ${shown}`);
    assert.equal(after.at(-1)!.cards[0]!.local, false, `the server's row is drawn: ${shown}`);
}

const serverRow = (words: string) =>
    until(
        () =>
            evaluate<boolean>(
                `[...document.querySelectorAll(".inbox .queued:not(.sending-card)")].some((card) => card.textContent.includes(${JSON.stringify(words)}))`,
            ),
        "the server's row",
        30_000,
    );

async function finish(id: ConversationId, releaseBash: () => void): Promise<void> {
    await page.evaluate(`
        window.submitDelay = 0;
        window.viewDelay = 0;
        window.loseAnswer = false;
        window.releaseViews();
        "reset";
    `);
    releaseBash();
    await until(() => !app.isBusy(id), "Pi to finish", 30_000);
}

const DELAYS = [300, 2_000, 10_000];

for (const [mode, label, keys] of [
    ["steer", "Steer", "Enter"],
    ["queue", "Queue", "Control+Enter"],
] as const) {
    for (const delay of DELAYS) {
        for (const order of ["answer first", "view first"] as const) {
            test(
                `a ${mode} shows as one card until the server's row, ${order}, ${delay} ms late`,
                { ...real, timeout: 90_000 },
                async () => {
                    const { id, releaseBash } = await startBusy();
                    const words = `${label} ${order} ${delay}`;

                    await page.type({ selector: box }, words);
                    await sendEnabled();
                    // Answer first: the view that brings the row is late. View first: the answer is late.
                    await page.evaluate(`
                        window.${order === "answer first" ? "viewDelay" : "submitDelay"} = ${delay};
                        "slow";
                    `);
                    await record(words);
                    await page.press(keys);
                    await serverRow(words);

                    // A late answer: the row came first, so wait for the answer too.
                    if (order === "view first") {
                        await new Promise((resolve) => setTimeout(resolve, delay));
                    }

                    await new Promise((resolve) => setTimeout(resolve, 400));
                    assertOneCard(await frames(), words, label);
                    await finish(id, releaseBash);
                },
            );
        }
    }
}

test("a slow send says it waits for the server, and keeps its label", real, async () => {
    const { id, releaseBash } = await startBusy();
    const words = "Steer while the server is slow";

    await page.type({ selector: box }, words);
    await sendEnabled();
    await page.evaluate(`window.submitDelay = 5000; window.viewHold = true; "slow"`);
    await page.press("Enter");
    await until(
        () =>
            evaluate<boolean>(
                `document.querySelector(".sending-card")?.textContent.includes("Waiting for the server") === true`,
            ),
        "the waiting note",
    );
    assert.equal(
        await evaluate<string>(
            `JSON.stringify(document.querySelector(".sending-card .queued-kind").textContent.trim())`,
        ),
        "Steer",
    );
    await finish(id, releaseBash);
});

test("a send that failed stays, and Retry sends it once", real, async () => {
    const { id, releaseBash } = await startBusy();
    const words = "Steer whose answer was lost";

    await page.type({ selector: box }, words);
    await sendEnabled();
    // The server takes the message, but its answer and its views are lost or late: the page cannot know it went.
    await page.evaluate(`window.loseAnswer = true; window.viewHold = true; "lost"`);
    await record(words);
    await page.press("Enter");
    await until(
        () =>
            evaluate<boolean>(
                `document.querySelector(".sending-card")?.dataset.state === "failed"`,
            ),
        "the card to show it did not send",
    );
    assert.match(
        await evaluate<string>(
            `JSON.stringify(document.querySelector(".sending-card").textContent)`,
        ),
        /Not sent.*Retry.*Edit/s,
    );
    await page.click({ selector: ".sending-card button:not(.queued-text)" });
    await until(
        () =>
            evaluate<boolean>(
                `document.querySelector(".sending-card")?.dataset.state === "answered"`,
            ),
        "the retry's answer",
    );
    await page.evaluate(`window.releaseViews(); "released"`);
    await serverRow(words);
    await new Promise((resolve) => setTimeout(resolve, 400));
    assertOneCard(await frames(), words, "Steer");

    // The server has it once: one row, one message in the queue.
    const texts = await evaluate<string[]>(`
        const { store } = await import("/store.js");
        JSON.stringify(store.state.view.inbox.map((item) => item.text ?? ""));
    `);

    assert.ok(Array.isArray(texts), `the queue's texts: ${JSON.stringify(texts)}`);
    assert.equal(texts.filter((text) => text.includes(words)).length, 1, JSON.stringify(texts));
    await finish(id, releaseBash);
});

test("Edit puts a send that failed back in the box", real, async () => {
    const { id, releaseBash } = await startBusy();
    const words = "Steer that goes back to the box";

    await page.type({ selector: box }, words);
    await sendEnabled();
    // Refused before it reached the server: nothing was stored.
    await page.evaluate(`
        const fetched = window.fetch;
        window.fetch = async (url, options) => {
            if (/\\/submit$/.test(String(url))) {
                window.fetch = fetched;
                throw new TypeError("Failed to fetch");
            }
            return fetched(url, options);
        };
        "refuse";
    `);
    await page.press("Enter");
    await until(
        () =>
            evaluate<boolean>(
                `document.querySelector(".sending-card")?.dataset.state === "failed"`,
            ),
        "the card to show it did not send",
    );
    await page.click({ label: "Edit" });
    await until(
        () =>
            evaluate<boolean>(
                `document.querySelector(${JSON.stringify(box)}).value === ${JSON.stringify(words)} && !document.querySelector(".sending-card")`,
            ),
        "the words back in the box",
    );
    await finish(id, releaseBash);
});

/** The texts of the conversation's queue, as the page has them. */
const queueTexts = () =>
    evaluate<string[]>(`
        const { store } = await import("/store.js");
        JSON.stringify(store.state.view.inbox.map((item) => item.text ?? ""));
    `);

test(
    "a send with hand-typed Markdown, edited after a lost answer and sent unchanged, goes once",
    real,
    async () => {
        const { id, releaseBash } = await startBusy();
        const intro = "Steer edited after a lost answer";
        const words = `${intro}\n> Quote typed by hand`;

        await page.type({ selector: box }, words);
        await sendEnabled();
        // The server takes it, but the page never learns: Edit must not make it a new message.
        await page.evaluate(`window.loseAnswer = true; window.viewHold = true; "lost"`);
        await page.press("Enter");
        await until(
            () =>
                evaluate<boolean>(
                    `document.querySelector(".sending-card")?.dataset.state === "failed"`,
                ),
            "the card to show it did not send",
        );
        await page.click({ label: "Edit" });
        await until(
            () =>
                evaluate<boolean>(
                    `document.querySelector(${JSON.stringify(box)}).value === ${JSON.stringify(words)}`,
                ),
            "the words back in the box",
        );
        await sendEnabled();
        await page.press("Enter");
        await until(
            () =>
                evaluate<boolean>(
                    `document.querySelector(".sending-card")?.dataset.state === "answered"`,
                ),
            "the second send's answer",
        );
        await page.evaluate(`window.releaseViews(); "released"`);
        await serverRow(intro);
        await new Promise((resolve) => setTimeout(resolve, 400));
        const texts = await queueTexts();

        await finish(id, releaseBash);
        assert.deepEqual(
            texts.filter((text) => text.includes(intro)),
            [words],
        );
    },
);

test("a tab's send leaves another tab's kept card in the person's storage", real, async () => {
    const { id, releaseBash } = await startBusy();
    const words = "Steer from this tab";
    const theirs = "Queue that failed in another tab";
    const entry = `sendCard.${id}.othertab`;

    // Another tab of the same person kept a card that did not send, after this one read the stored cards.
    await page.evaluate(`
        const { personStorage } = await import("/person-storage.js");
        personStorage.set(${JSON.stringify(entry)}, JSON.stringify({
            key: "othertab", mode: "followUp", text: ${JSON.stringify(theirs)}, attachments: [],
            inlineFiles: false, state: "failed", error: "Failed to fetch",
        }));
        "kept";
    `);
    await page.type({ selector: box }, words);
    await sendEnabled();
    await page.press("Enter");
    await serverRow(words);
    assert.equal(
        await evaluate<boolean>(`
            const { personStorage } = await import("/person-storage.js");
            JSON.stringify(personStorage.get(${JSON.stringify(entry)}) !== null)
        `),
        true,
        "the other tab's card is still kept",
    );
    // A reload of the other tab shows it again, still not sent.
    await page.navigate(`${base}/s/${id}`);
    await until(
        () =>
            evaluate<boolean>(
                `[...document.querySelectorAll(".sending-card")].some((card) => card.dataset.state === "failed" && card.textContent.includes(${JSON.stringify(theirs)}))`,
            ),
        "the other tab's card after a reload",
    );
    await page.click({ label: "Edit" });
    await slowServer();
    await finish(id, releaseBash);
});
