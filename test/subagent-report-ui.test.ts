// A scripted model starts real subagents and their reports return through the courier to the main session.
import {
    type App,
    cleanUp,
    lastText,
    loopback,
    newSession,
    offerSubagents,
    openApp,
    owner,
    root,
    say,
    scriptedModel,
    until,
} from "./helpers.ts";
import { clickNavigation } from "./navigation-click.ts";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { ConversationId } from "@earendil-works/pi-durable";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { Browsers } from "../src/server/browser.ts";
import { findBrowser } from "../src/server/browser/discovery.ts";
import type { BrowserPage } from "../src/server/browser/page.ts";
import { VIEWPORTS } from "../src/server/browser/viewport.ts";
import { createHandler } from "../src/server/http.ts";

const chromium = findBrowser();
const real = {
    skip: chromium === undefined ? "no Chromium-based browser on this machine" : false,
} as const;
const answer = [
    "The **review passed**. See [Review notes](https://example.com/review).",
    "",
    ...Array.from({ length: 12 }, (_, index) => `- Check ${index + 1} passed.`),
].join("\n");
const failure = "Bad request: scripted worker could not finish.";
const report = '.acard[data-kind="subagent"][data-tone="agent"]';
const failed = '.acard[data-kind="subagent"][data-tone="err"]';
const raw = '[data-sheet="message"] [data-part="raw-text"]';

let app: App;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base: string;
let parent: ConversationId;
let scout: { child: ConversationId; text: string };
let broken: { child: ConversationId; text: string };

const inPage = async <T>(expression: string) =>
    JSON.parse(await page.evaluate(`return JSON.stringify(${expression})`)) as T;
const see = (expression: string, what: string) => until(() => inPage<boolean>(expression), what);
const element = (selector: string) => `document.querySelector(${JSON.stringify(selector)})`;
const path = (id: ConversationId) => `/s/${id}`;

async function spawn(name: string) {
    await say(app, parent, `Start ${name}`);
    const saved = async () =>
        (await app.transcripts.allEntries(parent, true)).find(
            (entry) => entry.kind === "user" && entry.text.startsWith(`[subagent ${name} `),
        );

    await until(
        async () => (await saved()) !== undefined && !app.isBusy(parent),
        `report from ${name}`,
    );
    const entry = (await saved())!;
    const child = app.subagents().find((agent) => agent.name === name)!.conversationId;

    assert.equal(entry.kind, "user");

    return { child, text: entry.text };
}

async function openSession(id: ConversationId, viewport = VIEWPORTS.desktop) {
    await page.setViewport(viewport);
    await page.navigate(`${base}${path(id)}`);
    await see(`${element(`${failed} .acard-head`)} !== null`, "the returned reports");
}

async function staysIn(id: ConversationId) {
    assert.deepEqual(await inPage(`[location.pathname, ${element(raw)} !== null]`), [
        path(id),
        false,
    ]);
}

async function opensChild(id: ConversationId) {
    await see(
        `location.pathname === ${JSON.stringify(path(id))}`,
        "the child conversation, not the raw sheet",
    );
    await staysIn(id);
}

async function showRaw(card: string, id: ConversationId, text: string) {
    await clickNavigation(page, { selector: `${card} .acard-raw` });
    await see(`${element(raw)} !== null`, "the raw text sheet");
    assert.deepEqual(await inPage(`[location.pathname, ${element(raw)}.textContent]`), [
        path(id),
        text,
    ]);
}

before(async () => {
    if (chromium === undefined) {
        return;
    }

    app = await openApp(
        scriptedModel((request) => {
            const { role, text } = lastText(request);
            const name = role === "user" ? /^Start (scout|broken)$/.exec(text)?.[1] : undefined;

            if (name !== undefined) {
                return fauxAssistantMessage(
                    [
                        fauxToolCall("subagent", {
                            action: "spawn",
                            name,
                            message: name === "scout" ? "Review the change." : "Return a failure.",
                        }),
                    ],
                    { stopReason: "toolUse" },
                );
            }

            if (role === "user" && text.includes("Review the change.")) {
                return fauxAssistantMessage([fauxText(answer)]);
            }

            if (role === "user" && text.includes("Return a failure.")) {
                return fauxAssistantMessage([], { stopReason: "error", errorMessage: failure });
            }

            return fauxAssistantMessage([fauxText("Noted.")]);
        }),
    );
    offerSubagents(app);
    parent = await newSession(app);
    scout = await spawn("scout");
    broken = await spawn("broken");
    server = createServer(
        createHandler({ app, listen: { host: loopback, port: 0 }, restart: () => {} }),
    );
    await new Promise<void>((resolve) => server.listen(0, loopback, resolve));
    base = `http://${loopback}:${(server.address() as { port: number }).port}`;
    browsers = new Browsers({
        dataDir: join(root, "report-ui"),
        load: async () => undefined,
        save: () => {},
    });
    page = await browsers.open(1);
    await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
    await until(
        async () =>
            JSON.parse(
                await page.evaluate(
                    `return JSON.stringify((await import("/store.js")).store.state.me?.role === "owner")`,
                ),
            ) === true,
        "signed in",
    );
});

after(async () => {
    await browsers?.closeAll({ final: true });
    server?.closeAllConnections();
    server?.close();
    await app?.close();
    cleanUp();
});

test("clicking the report name in the header goes to the subagent", real, async () => {
    await openSession(parent);
    await clickNavigation(page, { selector: `${report} .acard-name` });
    await opensChild(scout.child);
});

test(
    "the failure report has one keyboard stop in its header and opens with Enter or Space",
    real,
    async () => {
        const head = element(`${failed} .acard-head`);

        for (const key of ["Enter", "Space"]) {
            await openSession(parent);
            assert.equal(
                await inPage(`${element(`${failed} .acard-lead`)}.textContent.trim()`),
                failure,
            );
            assert.deepEqual(
                await inPage(`[
            ${element(failed)}.tabIndex,
            ${head}.tagName,
            ${head}.getAttribute("aria-label"),
            ${head}.querySelectorAll("button, a, [tabindex]").length,
            ${head}.querySelector(".acard-open").textContent.trim(),
        ]`),
                [-1, "BUTTON", "Open broken", 0, "Open"],
            );
            await page.evaluate(`${head}.focus()`);
            await page.press("Shift+Tab");
            await page.press("Tab");
            assert.equal(
                await inPage(
                    `document.activeElement === ${head} && ${head}.matches(":focus-visible") && getComputedStyle(${head}).outlineStyle === "solid" && parseFloat(getComputedStyle(${head}).outlineOffset) < 0`,
                ),
                true,
            );
            await page.press(key);
            await opensChild(broken.child);
        }
    },
);

test("the report body, its link and disclosure stay separate from Show raw", real, async () => {
    await openSession(parent);
    const body = `${report} .acard-body`;
    const more = `${report} .acard-more`;

    await clickNavigation(page, { selector: `${body} strong` });
    await staysIn(parent);
    const link = element(`${body} a`);

    assert.equal(await inPage(`${link}.href`), "https://example.com/review");
    // Cancel the link's default navigation for the test. Its click must not open the report or the raw sheet.
    await page.evaluate(
        `${link}.addEventListener("click", (event) => event.preventDefault(), { once: true })`,
    );
    await clickNavigation(page, { selector: `${body} a` });
    await staysIn(parent);
    await page.evaluate(`getSelection().selectAllChildren(${element(`${body} strong`)})`);
    assert.equal(await inPage("getSelection().toString()"), "review passed");
    await page.evaluate("getSelection().removeAllRanges()");

    for (const state of ["true", "false"]) {
        await clickNavigation(page, { selector: more });
        await see(
            `${element(more)}.getAttribute("aria-expanded") === "${state}"`,
            `disclosure ${state}`,
        );
        await staysIn(parent);
    }

    await showRaw(report, parent, scout.text);
});

test("a phone can open the failed subagent and still show its exact raw text", real, async () => {
    await openSession(parent, VIEWPORTS.mobile);
    assert.equal(
        await inPage(`(() => {
        const head = ${element(`${failed} .acard-head`)}.getBoundingClientRect();
        return head.height >= 44 && head.left >= 0 && head.right <= innerWidth
            && document.documentElement.scrollWidth === innerWidth;
    })()`),
        true,
    );
    await clickNavigation(page, { selector: `${failed} .acard-mark` });
    await opensChild(broken.child);
    await openSession(parent, VIEWPORTS.mobile);
    await showRaw(failed, parent, broken.text);
});

test("a fork with a report but no matching child has a static header", real, async () => {
    const { id } = await app.commands.fork(parent, owner(app), {});

    await openSession(id);
    const head = element(`${report} .acard-head`);

    assert.deepEqual(
        await inPage(
            `[${element(report)}.tabIndex, ${head}.tabIndex, ${head}.querySelector(".acard-open") === null]`,
        ),
        [-1, -1, true],
    );
    await clickNavigation(page, { selector: `${report} .acard-name` });
    await staysIn(id);
    await showRaw(report, id, scout.text);
});
