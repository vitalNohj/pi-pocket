import { cleanUp, root, say, until } from "./helpers.ts";
import {
    changeRow,
    changesLab,
    changesPanel,
    changesPlace,
    changesSession,
    composer,
    measureChange,
    menu,
    send,
    type ChangesTiming,
} from "./changes-refresh-fixture.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test, type TestContext } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import type { ConversationId } from "@earendil-works/pi-durable";
import { Browsers } from "../src/server/browser.ts";
import { findBrowser } from "../src/server/browser/discovery.ts";
import type { BrowserPage } from "../src/server/browser/page.ts";

const chromium = findBrowser();
const real = { skip: chromium === undefined ? "no Chromium-based browser on this machine" : false };
let lab: Awaited<ReturnType<typeof changesLab>>;
let browsers: Browsers;
let page: BrowserPage;

before(async () => {
    if (chromium === undefined) {
        return;
    }

    lab = await changesLab();
    browsers = new Browsers({
        dataDir: join(root, "changes-ui"),
        load: async () => undefined,
        save: () => {},
    });
    page = await browsers.open(1);
    await page.setViewport({ width: 1280, height: 850, scale: 1, mobile: false });
    await page.navigate(lab.login);
});

after(async () => {
    await browsers?.closeAll({ final: true });
    await lab?.close();
    cleanUp();
});

const check = async (expression: string) => (await page.evaluate(expression)) === "true";
const expressionFor = (selector: string) => `document.querySelector(${JSON.stringify(selector)})`;
const has = (selector: string) => check(`!!${expressionFor(selector)}`);
const appView = `(await import("/store.js")).store.state.view`;

async function tap(selector: string) {
    await until(() => has(selector), selector);
    await page.evaluate(`${expressionFor(selector)}.click()`);
}

async function open(id: ConversationId) {
    await page.evaluate(`(await import("/store.js")).navigate(${Number(id)})`);
    await until(() => check(`${appView}.conversation?.id === ${Number(id)}`), "the session's view");

    if (!(await has(changesPanel))) {
        await tap(menu);
        await tap(changesPlace);
    }

    await until(
        () =>
            check(
                `${expressionFor(changesPanel)}?.textContent.includes("No uncommitted changes") === true`,
            ),
        "the clean Changes list",
    );
    await until(
        () =>
            check(`(await import("/view-cache.js")).viewSynced(${Number(id)}) &&
            !(await import("/changes-live.js")).changesCache.get(${Number(id)})?.work`),
        "the first live view and its Changes reads to settle",
    );
}

async function turn(id: ConversationId, file: string) {
    const before = await page.evaluate(`${appView}.order.at(-1)`);

    await say(lab.app, id, file);
    await until(
        () =>
            check(`await (async () => {
            const view = ${appView};
            const last = view.order.at(-1);
            const entry = view.entries.get(last);
            return !view.live.busy && String(last) !== ${JSON.stringify(before)} &&
                entry?.kind === "assistant" && entry.stopReason !== "toolUse";
        })()`),
        `the browser's idle view after writing ${file}`,
    );
}

/** Hold a real answer after Git has read it. New writes cannot already be in it. */
function trackLists(t: TestContext) {
    type Call = { id: ConversationId; scoped: boolean; ready: boolean; release: () => void };
    const calls: Call[] = [];
    const list = lab.app.workspace.changes.bind(lab.app.workspace);
    const paths = lab.app.workspace.changesForResults.bind(lab.app.workspace);
    const hold = new Set<ConversationId>();

    const track = async <T>(id: ConversationId, scoped: boolean, read: Promise<T>) => {
        const gate = Promise.withResolvers<void>();
        const call = { id, scoped, ready: false, release: gate.resolve };
        const delayed = hold.delete(id);

        calls.push(call);
        const snapshot = await read;

        call.ready = true;

        if (delayed) {
            await gate.promise;
        }

        return snapshot;
    };

    t.mock.method(lab.app.workspace, "changes", (...args: Parameters<typeof list>) =>
        track(args[0], false, list(...args)),
    );
    t.mock.method(lab.app.workspace, "changesForResults", (...args: Parameters<typeof paths>) =>
        track(args[0], true, paths(...args)),
    );
    t.after(() => calls.forEach((call) => call.release()));

    return { hold, forSession: (id: ConversationId) => calls.filter((call) => call.id === id) };
}

test(
    "Changes shows the saved edit through a scoped request, without a full scan",
    real,
    async () => {
        const id = await changesSession(lab.app, ["fast.txt"]);

        await open(id);
        await page.type({ selector: composer }, "edit fast.txt");
        await until(() => has(send), "Send to enable");
        const timing = JSON.parse(
            await page.evaluate(`JSON.stringify(await ${measureChange("fast.txt")})`),
        ) as ChangesTiming;
        const savedAt = lab.committed.get(timing.resultId);

        assert.ok(savedAt);
        assert.equal(timing.scoped, 1);
        assert.equal(timing.full, 0);
        assert.ok(
            timing.rowAt - savedAt < 1200,
            `saved result to row: ${timing.rowAt - savedAt} ms`,
        );
    },
);

test("results that arrive during a full read get one scoped follow-up", real, async (t) => {
    const files = ["first.txt", "second.txt", "third.txt"];
    const id = await changesSession(lab.app, files);

    await open(id);
    const { hold, forSession } = trackLists(t);

    hold.add(id);
    await tap(`${changesPanel} [aria-label="Refresh"]`);
    await until(() => forSession(id)[0]?.ready === true, "the held Changes snapshot");

    for (const file of files) {
        await turn(id, `write ${file}`);
    }

    assert.equal(forSession(id).length, 1, "no scoped read can overtake the full read");
    forSession(id)[0]!.release();
    await until(() => has(changeRow("third.txt")), "the last change after the held read");

    for (const file of files) {
        assert.equal(await has(changeRow(file)), true, file);
    }

    assert.deepEqual(
        forSession(id).map((call) => call.scoped),
        [false, true],
    );
});

test("the first live view refreshes a full read from the kept session", real, async (t) => {
    const file = "before-first-view.txt";
    const id = await changesSession(lab.app, [file]);

    await open(id);
    await turn(id, "a reply to keep");
    await page.evaluate('(await import("/store.js")).navigate(null)');
    await until(
        () => [...lab.app.clients].every((client) => client.conversationId !== id),
        "the tab to leave the session",
    );

    const { hold, forSession } = trackLists(t);
    const view = Promise.withResolvers<void>();
    const switchTo = lab.app.switchTo.bind(lab.app);
    let returning = false;

    t.after(() => view.resolve());
    t.mock.method(lab.app, "switchTo", (...args: Parameters<typeof switchTo>) => {
        if (args[2] !== id) {
            return switchTo(...args);
        }

        returning = true;
        void view.promise.then(() => switchTo(...args));

        return true;
    });

    hold.add(id);
    await page.evaluate(`(await import("/store.js")).navigate(${Number(id)})`);
    await until(
        () => returning && forSession(id)[0]?.ready === true,
        "the kept view's first snapshot, already read by Git",
    );
    await say(lab.app, id, `edit ${file}`);
    view.resolve();
    await until(
        () =>
            check(`[...${appView}.entries.values()].some((entry) => entry.kind === "toolResult")`),
        "the saved edit in the first live view",
    );
    assert.equal(forSession(id).length, 1, "only the older read is in flight");
    forSession(id)[0]!.release();
    await until(() => has(changeRow(file)), "the edit from the trailing full read");
    assert.deepEqual(
        forSession(id).map((call) => call.scoped),
        [false, false],
    );
});

test(
    "late scoped answers cannot overwrite a different session or a later visit",
    real,
    async (t) => {
        const a = await changesSession(lab.app, ["old.txt"]);
        const b = await changesSession(lab.app, ["new.txt"]);

        await open(a);
        const { hold, forSession } = trackLists(t);

        hold.add(a);
        await turn(a, "write old.txt");
        await until(() => forSession(a)[0]?.ready === true, "session A's old scoped answer");
        assert.equal(forSession(a)[0]?.scoped, true);
        await open(b);
        await turn(b, "write new.txt");
        await until(() => has(changeRow("new.txt")), "session B's own change");
        writeFileSync(join(lab.app.cwdOf(a), "old.txt"), "original\n");
        await open(a);
        forSession(a)[0]!.release();
        await wait(200);
        assert.equal(await has(changeRow("old.txt")), false);
        assert.equal(await has(changeRow("new.txt")), false);
    },
);

test("late scoped answers do not replace the list for a new branch", real, async (t) => {
    const id = await changesSession(lab.app, ["old.txt"]);

    await open(id);
    const { hold, forSession } = trackLists(t);

    hold.add(id);
    await turn(id, "write old.txt");
    await until(() => forSession(id)[0]?.ready === true, "the old branch's scoped answer");
    assert.equal(forSession(id)[0]?.scoped, true);
    const cwd = lab.app.cwdOf(id);

    writeFileSync(join(cwd, "old.txt"), "original\n");
    execFileSync("git", ["switch", "-qc", "other-base"], { cwd });
    await turn(id, "no more tools");
    await until(
        () =>
            check(
                `${expressionFor(changesPanel)}?.textContent.includes("No uncommitted changes on other-base") === true`,
            ),
        "the new branch's clean snapshot",
    );
    forSession(id)[0]!.release();
    await wait(200);
    assert.equal(await has(changeRow("old.txt")), false);
});

test("failed tools and opaque shell work get a quiet full scan", real, async (t) => {
    const id = await changesSession(lab.app, ["keep.txt"]);

    await open(id);
    const { forSession } = trackLists(t);

    await turn(id, "fail keep.txt");
    await until(() => forSession(id)[0]?.ready === true, "the full scan after the failed edit");
    assert.equal(await has(changeRow("keep.txt")), false);
    await turn(id, "shell shell.txt");
    await until(() => has(changeRow("shell.txt")), "a shell change found by a full scan");
    assert.deepEqual(
        forSession(id).map((call) => call.scoped),
        [false, false],
    );
});

test(
    "the visible Changes safety interval finds an external edit without transcript activity",
    real,
    async (t) => {
        const id = await changesSession(lab.app, ["external.txt"]);

        await open(id);
        await tap('.files-tabs button[role="tab"]:nth-of-type(1)');
        await until(() => check(`!${expressionFor(changesPanel)}`), "Files is selected");
        const { forSession } = trackLists(t);

        // Let the review's safety interval run sooner than 30 s, without changing its registration or cleanup.
        await page.evaluate(`window.changesOriginalInterval = window.setInterval;
        window.setInterval = (fn, ms, ...args) => window.changesOriginalInterval(fn, ms === 30000 ? 500 : ms, ...args)`);

        try {
            await tap('.files-tabs button[role="tab"]:nth-of-type(2)');
            await until(
                () => forSession(id)[0]?.ready === true,
                "the full read from opening Changes",
            );
            writeFileSync(join(lab.app.cwdOf(id), "external.txt"), "from the editor\n");
            await until(() => has(changeRow("external.txt")), "the edit found on the safety tick");
            assert.ok(
                forSession(id).length >= 2,
                "another list read without a new transcript entry",
            );
        } finally {
            await tap('.files-tabs button[role="tab"]:nth-of-type(1)');
            await page.evaluate(
                "window.setInterval = window.changesOriginalInterval; delete window.changesOriginalInterval",
            );
        }
    },
);

test("the badge refreshes after shell work with Changes closed", real, async (t) => {
    const id = await changesSession(lab.app, ["shell.txt"]);

    await open(id);
    await tap('.files-tabs button[role="tab"]:nth-of-type(1)');
    await until(() => check(`!${expressionFor(changesPanel)}`), "Changes is closed");
    const { forSession } = trackLists(t);

    await turn(id, "shell shell.txt");
    await until(() => has('.changes-button[aria-label^="Changes: 1 file"]'), "the fresh badge");
    assert.deepEqual(
        forSession(id).map((call) => call.scoped),
        [false],
    );
});

test("a write turn uses no full scan while the Files tab is selected", real, async (t) => {
    const id = await changesSession(lab.app, ["hidden.txt"]);

    await open(id);
    await tap('.files-tabs button[role="tab"]:nth-of-type(1)');
    const { forSession } = trackLists(t);

    await turn(id, "write hidden.txt");
    await until(() => forSession(id)[0]?.ready === true, "the scoped update shared with the badge");
    assert.ok(
        forSession(id).every((call) => call.scoped),
        "no full scan for the hidden Changes tab",
    );
    await tap('.files-tabs button[role="tab"]:nth-of-type(2)');
    await until(
        () => has(changeRow("hidden.txt")),
        "the change to show when the Changes tab opens",
    );
});
