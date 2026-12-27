// A run that failed with no answer that says so (its compaction failed) shows a lasting line in the open session,
// until a run starts again. A failed answer says it under itself already: no second line.
import {
    addPerson,
    type App,
    cleanUp,
    context as ctx,
    lastText,
    newSession,
    openApp,
    owner,
    root,
    say,
    until,
} from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fauxAssistantMessage, fauxProvider, fauxText } from "@earendil-works/pi-ai/providers/faux";
import { Browsers } from "../src/server/browser.ts";
import { findBrowser } from "../src/server/browser/discovery.ts";
import type { BrowserPage } from "../src/server/browser/page.ts";
import { VIEWPORTS } from "../src/server/browser/viewport.ts";
import { createHandler } from "../src/server/http.ts";
import { HeldDoc } from "../src/server/docs.ts";

const chromium = findBrowser();
const real = {
    skip: chromium === undefined ? "no Chromium-based browser on this machine" : false,
} as const;

/** Whether a summary is cut off at its limit. */
let failSummary = true;
const FAILED_PROMPT = "Do not send this again: fail now";
const DETAIL =
    "Invalid request: unsupported parameter\nField: response_format; accepted values: text, json.";
const recoveryInputs: string[][] = [];
const STOPPED_PROMPT = "work until stopped";
let holdRequest = false;

let app: App;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base = "";

const inPage = async <T>(script: string): Promise<T> => JSON.parse(await page.evaluate(script));
const failureLine = () =>
    inPage<string | null>(
        `return JSON.stringify(document.querySelector('[data-part="run-failure"]')?.textContent ?? null)`,
    );

before(async () => {
    if (chromium === undefined) {
        return;
    }

    const faux = fauxProvider({
        tokensPerSecond: 100_000,
        models: [
            { id: "faux-1", contextWindow: 100_000, maxTokens: 32_768 },
            { id: "faux-2", contextWindow: 100_000, maxTokens: 32_768 },
        ],
    });

    faux.setResponses(
        Array.from({ length: 50 }, () => async (context, options) => {
            const system = JSON.stringify(
                context.messages.filter((each) => each.role === "system"),
            );
            const { text } = lastText(context as never);

            if (system.includes("context summarization assistant")) {
                return failSummary
                    ? fauxAssistantMessage([fauxText("## Goal")], { stopReason: "length" })
                    : fauxAssistantMessage([fauxText("## Goal\nThe whole summary.")]);
            }

            recoveryInputs.push(
                context.messages
                    .filter((message) => message.role === "user")
                    .map((message) => lastText({ messages: [message] }).text),
            );

            if (holdRequest && text === STOPPED_PROMPT) {
                const signal = options?.signal;

                if (signal !== undefined && !signal.aborted) {
                    await new Promise<void>((resolve) => {
                        signal.addEventListener("abort", () => resolve(), { once: true });
                    });
                }
            }

            if (
                text === "fail now" ||
                (text === FAILED_PROMPT &&
                    recoveryInputs.filter((input) => input.at(-1) === FAILED_PROMPT).length === 1)
            ) {
                return fauxAssistantMessage([], { stopReason: "error", errorMessage: DETAIL });
            }

            return fauxAssistantMessage([fauxText(`ok: ${text.length}`)]);
        }),
    );
    app = await openApp(faux as never);
    app.settings.applyOverrides({ compaction: { enabled: true, keepRecentTokens: 50 } });
    server = createServer(
        createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }),
    );
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    browsers = new Browsers({
        dataDir: mkdtempSync(join(root, "run-failure-ui-")),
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
    "a failed compaction shows a lasting line in the open session until a run starts",
    real,
    async () => {
        const id = await newSession(app);
        const failure = () => app.sessions().find((each) => each.id === Number(id))?.failure;

        failSummary = true;

        for (let turn = 0; turn < 8 && failure() === undefined; turn++) {
            await say(app, id, `turn ${turn} `.repeat(6_000));
        }

        assert.match(failure() ?? "", /Compaction failed/);
        await page.setViewport(VIEWPORTS.desktop);
        await page.navigate(`${base}/s/${id}`);
        await until(async () => (await failureLine()) !== null, "the failure line", 20_000);
        assert.match(
            (await failureLine()) ?? "",
            /Run failed: .*Compaction failed: Summarization hit the token limit/,
        );

        // The next run compacts: the line goes.
        failSummary = false;
        await say(app, id, "again");
        await until(async () => (await failureLine()) === null, "the line to go", 20_000);
    },
);

test("a failed answer shows its own error, not a second line", real, async () => {
    const id = await newSession(app);

    await app.commands.submit(id, owner(app), { text: "fail now", requestId: "run-failure-ui" });
    await until(
        () => app.sessions().find((each) => each.id === Number(id))?.failed === true,
        "the run to fail",
    );
    await page.navigate(`${base}/s/${id}`);
    await until(
        async () =>
            await inPage<boolean>(
                `return JSON.stringify(document.querySelector(".error-box") !== null)`,
            ),
        "the answer's error",
        20_000,
    );
    assert.equal(await failureLine(), null);
});

test("native Continue preserves the detailed error and adds only the answer", real, async () => {
    const id = await newSession(app);
    const conversation = await app.conversation(id);
    const stored = async () => (await conversation.context(ctx)).entries;

    recoveryInputs.length = 0;
    await say(app, id, FAILED_PROMPT);
    await page.setViewport({ ...VIEWPORTS.mobile, width: 390, height: 844 });
    await page.navigate(`${base}/s/${id}`);
    await until(
        async () =>
            await inPage<boolean>(
                `return JSON.stringify(!!document.querySelector('[data-part="turn-recovery"]'))`,
            ),
        "the recovery controls",
        20_000,
    );

    const detail = () =>
        inPage<string>(
            `return JSON.stringify(document.querySelector('.error-box > div').textContent)`,
        );
    const controls = () =>
        inPage<string[]>(
            `return JSON.stringify(Array.from(document.querySelectorAll('[data-part="turn-recovery"] button'), b => b.textContent.trim()))`,
        );
    const click = (selector: string) =>
        page.evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);

    assert.equal(await detail(), DETAIL);
    assert.deepEqual(await controls(), ["Continue", "Switch model…"]);
    const beforePick = await stored();

    assert.deepEqual(recoveryInputs, [[FAILED_PROMPT]]);

    await click('[data-part="turn-recovery"] button:nth-child(2)');
    await until(
        async () =>
            await inPage<boolean>(
                `return JSON.stringify(Array.from(document.querySelectorAll('[role="option"]')).some(b => b.textContent.includes('faux-2')))`,
            ),
        "the model picker",
    );
    await page.evaluate(
        `Array.from(document.querySelectorAll('[role="option"]')).find(b => b.textContent.includes('faux-2')).click()`,
    );
    await until(
        async () => (await conversation.agent(ctx)).model?.modelId === "faux-2",
        "the new model setting",
    );
    assert.deepEqual(await stored(), beforePick);
    assert.deepEqual(recoveryInputs, [[FAILED_PROMPT]]);

    await click('[data-part="turn-recovery"] button:first-child');
    await until(async () => recoveryInputs.length === 2, "the Continue model call");
    await conversation.waitForIdle(ctx);
    assert.deepEqual(recoveryInputs, [[FAILED_PROMPT], [FAILED_PROMPT]]);
    const after = await stored();

    assert.deepEqual(after.slice(0, beforePick.length), beforePick);
    assert.deepEqual(
        after.slice(beforePick.length).map((entry) => entry.kind),
        ["pi.assistant"],
    );
    const reply = after.at(-1)?.model?.[0];

    assert(reply?.role === "assistant");
    assert.equal(reply.model, "faux-2");
    await assert.rejects(
        app.commands.continueTurn(id, owner(app), "no-unfinished-turn"),
        /no unfinished turn/,
    );
    assert.deepEqual(await stored(), after);
    await page.navigate(`${base}/s/${id}`);
    await until(
        async () =>
            await inPage<boolean>(`return JSON.stringify(!!document.querySelector('.error-box'))`),
        "the original error after reload",
    );
    assert.equal(await detail(), DETAIL);
});

test("Continue keeps held messages and resumes only for the original requester", real, async () => {
    const id = await newSession(app);
    const conversation = await app.conversation(id);

    recoveryInputs.length = 0;
    holdRequest = true;

    try {
        await app.commands.submit(id, owner(app), { text: STOPPED_PROMPT, requestId: "start" });
        await until(() => recoveryInputs.length === 1, "the first request");
        await assert.rejects(
            app.commands.continueTurn(id, owner(app), "busy"),
            /Wait for Pi to finish/,
        );

        const queued = await app.commands.submit(id, owner(app), {
            text: "leave this held",
            requestId: "queue",
        });

        const queuedSubmission = await app.harness.submission(queued.submissionId, ctx);

        assert.equal((await queuedSubmission?.status(ctx))?.status, "queued");
        await app.commands.abort(id, owner(app));
        const before = (await conversation.context(ctx)).entries;

        await assert.rejects(app.commands.continueTurn(id, owner(app), "held"), /waiting messages/);
        const held = (await app.harness.snapshot(HeldDoc, id, ctx))!.items;

        assert.equal(held.length, 1);
        assert.deepEqual((await conversation.context(ctx)).entries, before);
        assert.deepEqual(recoveryInputs, [[STOPPED_PROMPT]]);
        await app.commands.dropHeld(id, owner(app), held[0]!.key);

        const { user: guest } = await addPerson(app, "Another driver", "guest");
        const { user: viewer } = await addPerson(app, "A reader", "viewer");

        await assert.rejects(
            app.commands.continueTurn(id, guest, "guest"),
            /Only the person Pi was working for/,
        );
        await assert.rejects(
            app.commands.continueTurn(id, viewer, "viewer"),
            /Viewers cannot prompt/,
        );
        holdRequest = false;
        const { submissionId } = await app.commands.continueTurn(id, owner(app), "resume");
        const resumed = await (await app.harness.submission(submissionId, ctx))!.wait(ctx);

        assert.equal(resumed.type, "continue");
        assert.equal(resumed.entry, undefined);
        assert.equal(resumed.status, "done");
        assert.deepEqual(recoveryInputs, [[STOPPED_PROMPT], [STOPPED_PROMPT]]);
        const after = (await conversation.context(ctx)).entries;

        assert.deepEqual(after.slice(0, before.length), before);
        assert.deepEqual(
            after.slice(before.length).map((entry) => entry.kind),
            ["pi.assistant"],
        );
        assert.deepEqual(await app.commands.continueTurn(id, owner(app), "resume"), {
            submissionId,
        });
    } finally {
        holdRequest = false;
        await app.commands.abort(id, owner(app));
    }
});
