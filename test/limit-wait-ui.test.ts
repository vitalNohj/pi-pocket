import {
    type App,
    cleanUp,
    newSession,
    openApp,
    owner,
    root,
    scriptedModel,
    until,
} from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai/providers/faux";
import { Browsers } from "../src/server/browser.ts";
import { findBrowser } from "../src/server/browser/discovery.ts";
import type { BrowserPage } from "../src/server/browser/page.ts";
import { VIEWPORTS } from "../src/server/browser/viewport.ts";
import { createHandler } from "../src/server/http.ts";

const real = {
    skip: findBrowser() === undefined ? "no Chromium-based browser on this machine" : false,
} as const;
const state = { limited: true, answered: false, holdRetry: undefined as Promise<void> | undefined };
let app: App;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base = "";

before(async () => {
    if (real.skip) {
        return;
    }

    const model = scriptedModel(async () => {
        if (state.limited) {
            throw new Error("529 overloaded_error");
        }

        await state.holdRetry;
        state.answered = true;

        return fauxAssistantMessage([fauxText("answered")]);
    });

    app = await openApp(model, undefined, undefined, {
        minWaitMs: 50,
        backoffMs: [60_000],
        manualGapMs: 3_000,
    });
    server = createServer(
        createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }),
    );
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    browsers = new Browsers({
        dataDir: mkdtempSync(join(root, "limit-ui-")),
        load: async () => undefined,
        save: () => {},
    });
    page = await browsers.open(1);
    await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
});

after(async () => {
    await browsers?.closeAll({ final: true });
    server?.closeAllConnections();
    server?.close();
    await app?.close();
    cleanUp();
});

test(
    "the live line explains why Pi waits and has Retry now, which sends the request",
    real,
    async () => {
        const id = await newSession(app);
        const line = async () =>
            JSON.parse(
                await page.evaluate(
                    `return JSON.stringify(document.querySelector(".live-line")?.innerText ?? "")`,
                ),
            ) as string;

        await app.commands.submit(id, owner(app), { text: "hello", requestId: "w-1" });
        await until(() => app.limits.waitFor(Number(id)) !== undefined, "the wait");
        await page.navigate(`${base}/s/${id}`);
        await until(
            async () => /Waiting to retry.*faux is overloaded.*Retry now/s.test(await line()),
            "the live line",
            20_000,
        );

        // On a phone the line wraps: Retry now stays in the column, and the conversation does not scroll sideways.
        await page.setViewport(VIEWPORTS.mobile);

        const fits = JSON.parse(
            await page.evaluate(`
                const scroller = document.querySelector(".pane > .scroller");
                const retry = document.querySelector(".live-retry").getBoundingClientRect();

                return JSON.stringify(retry.right <= innerWidth && scroller.scrollWidth <= scroller.clientWidth);
            `),
        );

        assert.equal(
            fits,
            true,
            "Retry now is on screen and the conversation does not scroll sideways",
        );
        assert.equal(
            await page.evaluate(
                `return String(!!document.querySelector('[data-part="live-stop"]'))`,
            ),
            "true",
            "Stop is available on a phone",
        );

        const retry = '[data-part="live-retry"]';
        const retryState = () =>
            page.evaluate(`return document.querySelector(${JSON.stringify(retry)})?.disabled`);
        const retryTitle = async () =>
            JSON.parse(
                await page.evaluate(
                    `return JSON.stringify(document.querySelector(${JSON.stringify(retry)})?.title ?? "")`,
                ),
            ) as string;
        const presses: number[] = [];
        const press = app.commands.retryLimit.bind(app.commands);

        app.commands.retryLimit = (...args) => {
            presses.push(Date.now());

            return press(...args);
        };

        assert.equal(await retryState(), "false", "Retry now is enabled during the countdown");

        // A press whose try meets the limit again: the button stays, says when it can go again, and goes no sooner.
        await page.evaluate(
            `const button = document.querySelector(${JSON.stringify(retry)}); button.click(); button.click();`,
        );
        await until(() => presses.length > 0, "the first press");
        await until(
            async () =>
                (await retryState()) === "true" &&
                /retry again in \d+s/.test(await retryTitle()) &&
                !(await line()).includes("trying now"),
            "the gap after a press",
        );
        assert.equal(presses.length, 1, "two taps in one frame send one request");
        assert.match(await line(), /Retry now/, "Retry now stays visible after a failed try");

        // The gap ends: the button can be pressed again. The test shortens it, not the code's 30 seconds.
        const wait = app.limits.waitFor(Number(id));

        assert.ok(wait?.retryNowAt !== undefined, "the view says when Retry now can go again");
        await until(
            async () => (await retryState()) === "false",
            "Retry now enabled after the gap",
            20_000,
        );

        const held = Promise.withResolvers<void>();

        state.limited = false;
        state.holdRetry = held.promise;

        try {
            await page.click({ selector: retry });
            await until(async () => (await line()).includes("trying now"), "the retry in flight");
            assert.match(await line(), /Retry now/, "Retry now stays visible during an attempt");
            assert.equal(await retryState(), "true", "Retry now cannot start a duplicate attempt");
            assert.equal(await retryTitle(), "A retry is already in progress.");
        } finally {
            held.resolve();
            state.holdRetry = undefined;
        }

        await until(() => state.answered, "the answer");
        await until(async () => !(await line()).includes("Retry now"), "the wait ends");
        assert.equal(presses.length, 2, "one request for each enabled press");
    },
);

test("Stop cancels a retry wait on a phone", real, async () => {
    state.limited = true;
    const id = await newSession(app);

    await app.commands.submit(id, owner(app), { text: "stop me", requestId: "w-2" });
    await until(() => app.limits.waitFor(Number(id)) !== undefined, "the wait");
    await page.setViewport(VIEWPORTS.mobile);
    await page.navigate(`${base}/s/${id}`);
    await until(
        async () =>
            (await page.evaluate(`return !!document.querySelector('[data-part="live-stop"]')`)) ===
            "true",
        "the Stop button",
        20_000,
    );
    await page.click({ selector: '[data-part="live-stop"]' });
    await until(() => app.limits.waitFor(Number(id)) === undefined, "the wait ends");
});

test("Use next account ends a wait without changing the model", real, async (t) => {
    state.limited = true;
    state.answered = false;
    let switches = 0;

    t.mock.method(app.providers, "accountRoutes", async () => [
        { id: "faux" },
        {
            id: "another-account",
            token: async () => {
                switches++;

                return "another-key";
            },
        },
    ]);
    const id = await newSession(app);

    await app.commands.submit(id, owner(app), { text: "switch account", requestId: "w-3" });
    await until(() => app.limits.waitFor(Number(id))?.nextAccount === true, "the other account");
    await page.setViewport(VIEWPORTS.mobile);
    await page.navigate(`${base}/s/${id}`);
    const button = '[data-part="live-next-account"]';

    await until(
        async () =>
            (await page.evaluate(`return !!document.querySelector('${button}')`)) === "true",
        "Use next account on a phone",
        20_000,
    );
    state.limited = false;
    await page.click({ selector: button });
    await until(() => state.answered, "the answer from the other account");
    assert.equal(switches, 1);
    assert.ok(app.limits.gates().some((gate) => gate.provider === "faux" && !gate.accountId));
});
