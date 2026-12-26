// Undo from a prompt's sheet, in a real Chromium against an isolated server, with one real runner linked to it.
import { linkInProcess } from "../src/server/runner-link/secure-link.ts";
import {
    type App,
    cleanUp,
    context,
    lastText,
    newSession,
    offerSubagents,
    openApp,
    owner,
    root,
    say,
    scriptedModel,
    until,
} from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { ConversationId } from "@earendil-works/pi-durable";
import { Runner } from "../packages/runner/src/runner.ts";
import { Browsers } from "../src/server/browser.ts";
import { SubagentsDoc } from "../src/server/docs.ts";
import { findBrowser } from "../src/server/browser/discovery.ts";
import type { BrowserPage } from "../src/server/browser/page.ts";
import { createHandler } from "../src/server/http.ts";

const real = {
    skip: findBrowser() === undefined ? "no Chromium-based browser on this machine" : false,
};
const sheet = '[data-sheet="message"]:not([data-state="closing"])';
const undoButton = `${sheet} button[aria-label="Undo"]`;
const retryButton = `${sheet} button[aria-label="Retry"]`;
const composer = ".composer textarea";

let app: App;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base: string;
/** A linked computer, "Laptop", that the owner linked, and the folder its sessions work in. */
let runner: Runner;
let laptop: string;
let there: string;

const inPage = async <T>(expression: string): Promise<T> =>
    JSON.parse(await page.evaluate(`return JSON.stringify(${expression});`)) as T;
const selector = (css: string) => `document.querySelector(${JSON.stringify(css)})`;
const shown = (css: string) => inPage<boolean>(`Boolean(${selector(css)})`);
/** A shown button's hint when it is greyed out, null when it can be pressed: undefined when it is not there. */
const greyed = (css: string) =>
    inPage<string | null | undefined>(
        `((button) => button === null ? undefined : button.disabled ? button.lastElementChild.textContent.trim() : null)(${selector(css)})`,
    );
const click = (css: string) => inPage<null>(`(${selector(css)}.click(), null)`);
const notice = (text: string) =>
    inPage<boolean>(
        `[...document.querySelectorAll('[data-part="notice"]')].some((el) => el.textContent.includes(${JSON.stringify(text)}))`,
    );

async function open(id: ConversationId) {
    await page.navigate(`${base}/s/${id}`);
    await until(() => shown(composer), "the message box");
}

async function openPrompt(text: string, message = text) {
    const prompt = `[data-part="prompt"]`;
    const match = `[...document.querySelectorAll('${prompt}')].find((el) => el.textContent.includes(${JSON.stringify(text)}))`;

    await until(() => inPage<boolean>(`Boolean(${match})`), `the prompt ${text}`);
    await inPage<null>(`(${match}.click(), null)`);
    // The sheet shows the message in its text box when it can be sent again, else as text.
    await until(
        () =>
            inPage<boolean>(
                `Boolean(${selector(sheet)}?.textContent.includes(${JSON.stringify(text)}) || ${selector(`${sheet} textarea`)}?.value === ${JSON.stringify(message)})`,
            ),
        "the prompt's sheet",
    );
}

/** Wait for a fresh session to open with the draft in its box. */
async function draftInNewSession(id: ConversationId, text: string): Promise<ConversationId> {
    await until(
        () =>
            inPage<boolean>(
                `location.pathname !== "/s/${id}" && ${selector(composer)}?.value === ${JSON.stringify(text)}`,
            ),
        `a new session with the draft ${text}`,
    );

    return (await inPage<number>(
        `Number(location.pathname.split("/").at(-1))`,
    )) as unknown as ConversationId;
}

before(async () => {
    if (real.skip) {
        return;
    }

    app = await openApp(
        scriptedModel((request) => {
            const { text } = lastText(request as never);

            if (text === "start a helper") {
                return fauxAssistantMessage(
                    [fauxToolCall("subagent", { action: "spawn", name: "helper", message: "hi" })],
                    { stopReason: "toolUse" },
                );
            }

            if (text.endsWith("fail this one")) {
                return fauxAssistantMessage([], {
                    stopReason: "error",
                    errorMessage: "Scripted request failed.",
                });
            }

            return text === "wait for me"
                ? fauxAssistantMessage([fauxToolCall("bash", { command: "sleep 15" })], {
                      stopReason: "toolUse",
                  })
                : fauxAssistantMessage([fauxText(`echo: ${text}`)]);
        }),
    );
    offerSubagents(app);
    server = createServer(
        createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }),
    );
    server.on("upgrade", (request, socket, head) => {
        if (!app.runners.upgrade(request, socket, head)) {
            socket.destroy();
        }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    there = mkdtempSync(join(root, "undo-ui-laptop-"));

    const linked = linkInProcess(
        (request) => app.runners.redeem(request),
        app.runners.makeCode("Laptop", owner(app).id).code,
    );

    laptop = linked.id;
    runner = new Runner({
        link: { server: base, ...linked },
        version: "test",
        cwd: there,
        log: () => {},
        retryMs: [50, 100, 200],
    });
    runner.start();
    await until(() => app.runners.link(laptop).online, "Laptop to connect");
    browsers = new Browsers({
        dataDir: mkdtempSync(join(root, "undo-ui-")),
        load: async () => undefined,
        save: () => {},
    });
    page = await browsers.open(1);
    await page.setViewport({ width: 420, height: 860, scale: 1, mobile: true });
    await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
});

after(async () => {
    await browsers?.closeAll({ final: true });
    await runner?.stop();
    await app?.close();
    server?.closeAllConnections();
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    cleanUp();
});

test(
    "Undo is only on the latest idle prompt, restores the draft, and can step back again",
    real,
    async () => {
        const id = await newSession(app);
        const user = owner(app);
        const path = join(app.workspace.uploadDirectory(id), "upload-notes.txt");

        const notes = { path, name: "notes.txt", mime: "text/plain", size: 9 };

        writeFileSync(path, "the notes");
        await say(app, id, "first prompt");
        await say(app, id, "second prompt", [notes]);
        await open(id);
        await openPrompt("first prompt");
        assert.equal(await shown(undoButton), false);
        await click(`${sheet} button[aria-label="Close"]`);
        await openPrompt("second prompt");
        assert.equal(await shown(undoButton), true);
        assert.equal(
            await inPage<boolean>(
                `${selector(undoButton)}.nextElementSibling?.getAttribute("aria-label") === "Copy text"`,
            ),
            true,
        );
        await click(`${sheet} button[aria-label="Close"]`);

        const { submissionId } = await app.commands.submit(id, user, {
            text: "wait for me",
            requestId: "run until Stop",
        });

        await until(() => shown('.composer button[aria-label="Stop"]'), "Pi to be working");
        await openPrompt("wait for me");
        // While Pi works it stays in its place, greyed out, and says why.
        assert.equal(await greyed(undoButton), "Pi is working");
        await app.commands.abort(id, user);
        await (await app.harness.submission(submissionId, context))!.wait(context);
        await until(
            async () => (await greyed(undoButton)) === null,
            "Undo to come back once Pi stops",
        );
        await click(undoButton);
        const fork = await draftInNewSession(id, "wait for me");

        assert.equal(app.sessionMeta(id)?.archived, true);
        await until(
            () => notice("Undid your last message. The original is archived."),
            "the Undo notice",
        );
        await openPrompt("second prompt");
        assert.equal(await shown(undoButton), true);
        await click(undoButton);
        const next = await draftInNewSession(fork, "second prompt");

        assert.equal(app.sessionMeta(fork)?.archived, true);
        assert.equal(app.sessionMeta(next)?.title, app.sessionMeta(id)?.title);
        await until(
            () => shown('.composer button[aria-label="Remove notes.txt"]'),
            "the restored attachment chip",
        );
    },
);

test(
    "Undo reads Retry when Pi's answer failed, and puts the message back with its quote",
    real,
    async () => {
        const id = await newSession(app);
        const message = "> A reply from Pi\n\nfail this one";

        await say(app, id, "this one works");
        await say(app, id, message);
        await open(id);
        await until(
            () => inPage<boolean>(`document.body.textContent.includes("Scripted request failed.")`),
            "the failed answer",
        );
        await openPrompt("this one works");
        assert.equal(await shown(retryButton), false, "an older prompt has neither");
        assert.equal(await shown(undoButton), false);
        await click(`${sheet} button[aria-label="Close"]`);
        await openPrompt("fail this one", message);
        assert.equal(await shown(retryButton), true);
        assert.equal(await shown(undoButton), false);
        await click(retryButton);
        await draftInNewSession(id, message);
        assert.equal(
            await inPage<string>(
                `${selector('.composer [data-part="quote-block"]')}?.textContent.trim()`,
            ),
            "> A reply from Pi",
        );

        assert.equal(app.sessionMeta(id)?.archived, true);
        await until(
            () =>
                notice("Your message is back in the box to send again. The original is archived."),
            "the Retry notice",
        );
        // The fork ends with an answer that went through: its newest prompt reads Undo again.
        await openPrompt("this one works");
        assert.equal(await shown(undoButton), true);
        assert.equal(await shown(retryButton), false);
    },
);

test("In a subagent, the last message's Retry shows greyed out and says why", real, async () => {
    const id = await newSession(app);

    await say(app, id, "start a helper");
    const helperOf = async () =>
        (await app.harness.snapshot(SubagentsDoc, id, context))?.agents.helper?.conversationId;

    await until(async () => (await helperOf()) !== undefined, "the subagent");
    const helper = (await helperOf())!;

    await until(async () => !app.isBusy(helper) && !app.isBusy(id), "the subagent to finish");
    await say(app, helper, "fail this one");
    await open(helper);
    await until(
        () => inPage<boolean>(`document.body.textContent.includes("Scripted request failed.")`),
        "the failed answer",
    );
    await openPrompt("fail this one");
    assert.equal(await greyed(retryButton), "Not in a subagent");
    assert.equal(await shown(undoButton), false);
    // Pressing it does nothing: the subagent's conversation stays open, with no new session.
    await click(retryButton);
    // An allowed retry would navigate away, so it cannot be a same-path barrier for this disabled button.
    await new Promise((resolve) => setTimeout(resolve, 400));
    assert.equal(await inPage<string>("location.pathname"), `/s/${helper}`);
});

test(
    "On a linked computer, Undo is offered to who may start sessions there, and to nobody else",
    real,
    async () => {
        const id = await newSession(app);

        await say(app, id, "far away");
        await open(id);
        /** The session as one on a linked computer, with that computer as this person's list has it. */
        const onComputer = (listed: Record<string, unknown> | undefined) =>
            page.evaluate(
                `return import("/store.js").then(({ store }) => { store.set({ runners: ${JSON.stringify(
                    listed === undefined ? [] : [{ id: "test-runner", name: "Laptop", ...listed }],
                )}, view: { ...store.state.view, conversation: { ...store.state.view.conversation, runner: "test-runner" } } }); return null; })`,
            );
        const close = `${sheet} button[aria-label="Close"]`;

        // They may start sessions there: Undo can be pressed, as on this server.
        await onComputer({ online: true });
        await openPrompt("far away");
        assert.equal(await greyed(undoButton), null);
        await click(close);
        await until(async () => !(await shown(sheet)), "the sheet to close");

        // Offline, it is still offered: the session in its place is made here, and waits for the computer.
        await onComputer({ online: false });
        await openPrompt("far away");
        assert.equal(await greyed(undoButton), null);
        await click(close);
        await until(async () => !(await shown(sheet)), "the sheet to close");

        // They may not start sessions there (a blocked computer, or one they are not chosen for): not offered.
        await onComputer({ online: true, mayStart: false });
        await openPrompt("far away");
        assert.equal(await shown(undoButton), false);
        await click(close);
        await until(async () => !(await shown(sheet)), "the sheet to close");

        // A computer their list does not have: not offered.
        await onComputer(undefined);
        await openPrompt("far away");
        assert.equal(await shown(undoButton), false);
    },
);

test(
    "In a session on a linked computer, Undo opens the session in its place there, and the message is sent again",
    real,
    async () => {
        const boss = owner(app);
        const onComputer = '.title-open[aria-label*=" on Laptop"]';

        app.config.lastModel ??= { provider: "faux", modelId: "faux-1", thinkingLevel: "off" };
        const { id } = await app.commands.createSession(boss, { cwd: there, runner: laptop });

        await app.commands.configure(id, boss, {
            model: { provider: "faux", modelId: "faux-1" },
            thinkingLevel: "off",
        });
        await say(app, id, "the first one there");
        await say(app, id, "take this one back");
        await open(id);
        await until(() => shown(onComputer), "the top bar to name the computer");
        await openPrompt("take this one back");
        // The page has the computer from the server, with nothing set by hand: Undo can be pressed.
        assert.equal(await greyed(undoButton), null);
        await click(undoButton);

        const next = await draftInNewSession(id, "take this one back");

        await until(
            () => notice("Undid your last message. The original is archived."),
            "the Undo notice",
        );
        assert.equal(app.sessionMeta(id)?.archived, true);
        assert.equal(app.runnerOf(next), laptop);
        assert.equal(app.runnerPermission(next), app.runnerPermission(id));
        assert.equal(app.cwdOf(next), there);
        // The session in its place is one on that computer for the page too.
        await until(() => shown(onComputer), "the top bar to name the computer again");
        assert.equal(
            await inPage<boolean>(`document.body.textContent.includes("echo: take this one back")`),
            false,
            "the answer to the message that was taken back is not in it",
        );

        // Sent again from the box, Pi answers in it.
        await until(() => shown('.composer button[aria-label="Send"]:enabled'), "Send to be ready");
        await click('.composer button[aria-label="Send"]');
        await until(
            () => inPage<boolean>(`document.body.textContent.includes("echo: take this one back")`),
            "Pi's answer in the session on the computer",
        );
        assert.equal(await inPage<string>("location.pathname"), `/s/${next}`);
    },
);

test("Ctrl or Command plus Enter sends again, not Undo", real, async () => {
    const id = await newSession(app);

    await say(app, id, "send me again");
    await open(id);
    await openPrompt("send me again");
    assert.equal(await shown(undoButton), true);
    // The sheet takes the key once it is drawn (`useMainKey` binds after the paint): press until it does. A second
    // press cannot come, since the first one it takes ends the wait.
    await until(
        () =>
            inPage<boolean>(`!${selector(sheet)}.dispatchEvent(new KeyboardEvent("keydown", {
                key: "Enter", bubbles: true, cancelable: true,
                [/Mac|iPhone|iPad/.test(navigator.platform) ? "metaKey" : "ctrlKey"]: true,
            }))`),
        "the sheet to take Ctrl or Command plus Enter",
    );
    const fork = await draftInNewSession(id, "");

    assert.equal(app.sessionMeta(id)?.archived, undefined);
    assert.match(app.sessionMeta(fork)?.title ?? "", /· retry$/);
    await until(
        () => inPage<boolean>(`document.body.textContent.includes("echo: send me again")`),
        "the sent-again answer",
    );
});
