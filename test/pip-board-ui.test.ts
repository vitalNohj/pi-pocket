// Appearance → PiP: Floating (the corner, or a phone's sheet) or Board (PiP's conversation in the
// session's place), in an isolated real browser with a scripted model.
import {
    type App,
    cleanUp,
    context,
    lastText,
    newSession,
    openApp,
    owner,
    recordCost,
    root,
    scriptedModel,
    until,
    work,
} from "./helpers.ts";
import { clickNavigation } from "./navigation-click.ts";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai/providers/faux";
import type { ConversationId, TaskId } from "@earendil-works/pi-durable";
import { Browsers } from "../src/server/browser.ts";
import { findBrowser } from "../src/server/browser/discovery.ts";
import type { BrowserPage } from "../src/server/browser/page.ts";
import { type Viewport, VIEWPORTS } from "../src/server/browser/viewport.ts";
import { createHandler } from "../src/server/http.ts";

const real = {
    skip: findBrowser() === undefined ? "no Chromium-based browser on this machine" : false,
} as const;
const STORE = "(await import('/store.js'))";
const PIP = "(await import('/pip.js'))";
let app: App;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base = "";
let pip: ConversationId;
let background: ConversationId;
/** The newest request the model got, as JSON: what PiP was told. */
let lastAsked = "";
/** What the model waits for before it answers: a test keeps Pi working with it. */
let thinking = Promise.resolve();
const project = join(work, "project-board");

const inPage = async <T>(script: string): Promise<T> =>
    JSON.parse(await page.evaluate(`return JSON.stringify(${script})`)) as T;
const see = (condition: string, what: string) =>
    until(() => inPage<boolean>(`Boolean(await (async () => ${condition})())`), what, 20_000);
/** Wait without importing a module: the app has installed its import map by the time it draws. */
const ready = () =>
    until(
        () => inPage<boolean>(`document.querySelector('[data-part="app"]') !== null`),
        "the app",
        20_000,
    );

const reload = async () => {
    await page.reload();
    await ready();
};

const settle = () =>
    page.evaluate(`
        await Promise.all(document.getAnimations()
            .filter((animation) => animation.effect?.getComputedTiming().endTime !== Infinity)
            .map((animation) => animation.finished.catch(() => {})));
        await new Promise((resolve) => setTimeout(resolve, 100));
    `);

/** PiP's own box as a board, in the session's place. */
const BOARD_BOX = ".pane .pip-composer textarea";
/** A session's own box. */
const BOX = ".pane .composer textarea";
/** PiP as a board: its conversation in the session's place, with its own box (no session box) and a ×, and no panel. */
const boarded = (what: string) =>
    see(
        `${STORE}.store.state.view.conversation?.id === ${Number(pip)} &&
            ${PIP}.pipBoard() && !${STORE}.store.state.pipOpen &&
            document.querySelector('.pane .topbar [aria-label="Close PiP"]') !== null &&
            document.querySelector('${BOARD_BOX}') !== null &&
            document.querySelector('.pane .composer') === null &&
            document.querySelector('.pip-panel:not(.leaving)') === null`,
        what,
    );
/** PiP floating, over the session it left in place. */
const floating = (what: string) =>
    see(
        `${STORE}.store.state.conversationId === ${Number(background)} &&
            document.querySelector('.pip-panel:not(.leaving)') !== null && !${PIP}.pipBoard()`,
        what,
    );
/** PiP in neither place. */
const shut = (what: string) =>
    see(`!${PIP}.pipShown() && document.querySelector('.pip-panel') === null`, what);
/** `id` back in the session's place. */
const backTo = (id: ConversationId, what: string) =>
    see(
        `${STORE}.store.state.conversationId === ${Number(id)} &&
            location.pathname === '/s/${Number(id)}'`,
        what,
    );
/** Type `value` into the box `selector` finds, as a person does. */
const type = (selector: string, value: string) =>
    page.evaluate(`const box = document.querySelector('${selector}');
        box.value = ${JSON.stringify(value)};
        box.dispatchEvent(new Event('input', { bubbles: true }));`);
/** Attach a file through the file input `picker` finds, as the picker does. */
const attach = (picker: string) =>
    page.evaluate(`const data = new DataTransfer();
        data.items.add(new File(['notes'], 'notes.txt', { type: 'text/plain' }));
        const picker = document.querySelector('${picker}');
        picker.files = data.files;
        picker.dispatchEvent(new Event('change', { bubbles: true }));`);
const place = (value: "floating" | "board") =>
    page.evaluate(`(await import('/theme.js')).setPrefs({ pip: '${value}' })`);
/** The session the list marks open. */
const markedOpen = () =>
    inPage<number>(
        `Number(document.querySelector('.sidebar .session-row:has([aria-current="page"])')
            ?.dataset.id)`,
    );

/**
 * Run `steps` while each send (`/submit`) waits for `window.release()`, which then sends it (or, with `fail`, fails it).
 * Every send held is let go, and fetch put back, also when a step fails: no test leaves the page stuck.
 */
async function holdingSends(steps: () => Promise<void>, fail = false) {
    await page.evaluate(`
        const real = window.fetch;
        const held = [];
        window.sends = 0;
        window.release = () => held.splice(0).forEach((go) => go());
        window.unhold = () => { window.fetch = real; window.release(); };
        window.fetch = (url, init) => {
            if (!String(url).includes('/submit')) {
                return real(url, init);
            }

            window.sends++;

            return new Promise((resolve) => held.push(() =>
                resolve(${fail} ? new Response('{}', { status: 400 }) : real(url, init))));
        };
    `);

    try {
        await steps();
    } finally {
        await page.evaluate(`window.unhold?.()`);
    }
}

/** Send `words` from the session's box: its request reaches the server (`path`), not its answer. */
async function lost(path: string, words: string) {
    // A message is not tried again here: as after its 90 seconds, the box has its words back.
    await page.evaluate(`(await import('/outbox.js')).sendLimits.waits = [1e6];
        const real = window.fetch;
        window.fetch = async (url, init) => {
            if (!String(url).endsWith('${path}')) {
                return real(url, init);
            }

            window.fetch = real;
            const response = await real(url, init);
            window.lostAnswer = await response.clone().json();
            window.lost = true;

            return new Response('{}', { status: 502 });
        };`);
    await type(BOX, words);
    await page.press("Enter");
    await see(`window.lost && !document.querySelector('${BOX}').readOnly`, "lost");
    await page.evaluate(
        `window.lost = false; (await import('/outbox.js')).sendLimits.waits = [1000, 2000, 4000, 8000]`,
    );
}

/** A fresh tab on the background session, PiP closed, in `mode`. */
async function fresh(mode: "floating" | "board", viewport: Viewport = VIEWPORTS.desktop) {
    await page.evaluate(`${STORE}.closeSheet(); ${PIP}.closePip();`);
    await place(mode);
    await page.setViewport(viewport);
    await page.navigate(`${base}/s/${background}`);
    await ready();
    await see(`${STORE}.store.state.streamId && ${PIP}.pipAvailable()`, "connected, PiP on");
    await shut("PiP closed at the start");
    await settle();
}

before(async () => {
    if (real.skip) {
        return;
    }

    mkdirSync(project);
    app = await openApp(
        scriptedModel(async (request) => {
            await thinking;
            lastAsked = JSON.stringify((request as { messages: unknown[] }).messages);

            return fauxAssistantMessage([
                fauxText(`PiP heard: ${lastText(request as never).text}`),
            ]);
        }),
    );
    background = await newSession(app, project);
    pip = await app.pip.ensure(owner(app));
    await app.commands.configure(pip, owner(app), {
        model: { provider: "faux", modelId: "faux-1" },
        thinkingLevel: "off",
    });
    server = createServer(
        createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }),
    );
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    browsers = new Browsers({
        dataDir: mkdtempSync(join(root, "pip-board-browser-")),
        load: async () => undefined,
        save: () => {},
    });
    page = await browsers.open(1);
    await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
    await ready();
    await see(`${STORE}.store.state.me?.role === 'owner'`, "owner signed in");
    assert.equal(await inPage(`(await import('/theme.js')).prefs().pip`), "floating");
});

after(async () => {
    try {
        await browsers?.closeAll({ final: true });
    } finally {
        server?.closeAllConnections();
        server?.close();

        try {
            await app?.close();
        } finally {
            cleanUp();
        }
    }
});

test("Board: the ways in open it, and Back, Alt+A, and its × close it", real, async () => {
    await fresh("board");
    await clickNavigation(page, { selector: '.desktop-rail [data-nav="tools"]' });
    assert.ok(await page.waitFor({ selector: ".nav-menu .rail-pip" }), "the Tools drawer");
    await clickNavigation(page, { selector: ".nav-menu .rail-pip" });
    await boarded("the tool button");
    await page.evaluate(`history.back()`);
    await shut("Back");
    await backTo(background, "the session after Back");

    await page.press("Alt+a");
    await boarded("Alt+A");
    await page.press("Alt+a");
    await shut("Alt+A again");

    // `/pip …` sends, and its answer shows on the board.
    await page.evaluate(`
        const { command, arg } = (await import('/commands.js')).parseCommand('/pip from the slash');
        await command.run(arg);
    `);
    await boarded("/pip with a message");
    await see(`document.querySelector('.pane').textContent.includes('PiP heard:')`, "the answer");
    await page.click({ selector: '.topbar [aria-label="Close PiP"]' });
    await backTo(background, "the session after ×");

    // Text for PiP (`pocket.pip.ask`), then text for the box in the session's place, go into PiP's box there.
    await page.evaluate(`${PIP}.askPipFrom({ module: 'demo' }, 'only for pip', false)`);
    await boarded("pocket.pip.ask");
    await page.evaluate(`${STORE}.insertIntoComposer('and this')`);
    await see(
        `document.querySelector('${BOARD_BOX}').value.includes('only for pip\\n\\nand this')`,
        "in PiP's box",
    );
    await type(BOARD_BOX, "");
    await page.evaluate(`${PIP}.closePip()`);
    await backTo(background, "the session");
    await see(
        `${STORE}.store.state.view.conversation?.id === ${Number(background)} &&
            document.querySelector('${BOX}') !== null`,
        "the original session's composer after closing PiP",
    );
    assert.equal(await inPage(`document.querySelector('${BOX}').value`), "");

    // A notification's link, from a fresh tab at home.
    await page.navigate(`${base}/?pip=1`);
    await ready();
    await boarded("?pip=1");
    await page.evaluate(`${PIP}.closePip()`);
    await see(`location.pathname === '/' && !${PIP}.pipShown()`, "home again");
});

test("Board: the session under it stays marked open, and is where it closes to", real, async () => {
    const other = await newSession(app, work);

    await fresh("board");
    await page.evaluate(`${PIP}.openPip()`);
    await boarded("PiP");
    await see(`document.querySelector('.sidebar .session-row') !== null`, "the list");
    assert.equal(await markedOpen(), Number(background));

    // Kept on PiP's history entry: through a reload, and back to it from another session.
    await reload();
    await boarded("PiP after a reload");
    await see(`document.querySelector('.sidebar .session-row') !== null`, "the list");
    assert.equal(await markedOpen(), Number(background));
    await page.evaluate(`${STORE}.navigate(${Number(other)})`);
    await backTo(other, "another session");
    assert.equal(await markedOpen(), Number(other));
    await page.evaluate(`history.back()`);
    await boarded("PiP again, by back");
    assert.equal(await markedOpen(), Number(background));

    // Running now takes PiP's place.
    await clickNavigation(page, { selector: '.desktop-rail [data-nav="activity"]' });
    await clickNavigation(page, { row: "Running now" });
    await see(
        `document.querySelector('.running-board') !== null && !${PIP}.pipShown()`,
        "Running now",
    );
    await settle();
    await clickNavigation(page, { selector: '.desktop-rail [data-nav="tools"]' });
    assert.ok(await page.waitFor({ selector: ".nav-menu .rail-pip" }), "the Tools drawer");
    await clickNavigation(page, { selector: ".nav-menu .rail-pip" });
    await boarded("PiP over Running now");
    await page.evaluate(`${PIP}.closePip()`);
    await backTo(background, "the session it was first opened over");

    // Its Reply quote, in its box, waits under PiP's board, whose box has PiP's own: a Reply there is PiP's, also before
    // PiP's id comes (after a reload).
    await see(`document.querySelector('${BOX}') !== null`, "its box");
    await type(BOX, "");
    await page.evaluate(`${STORE}.quoteReply('under the board')`);
    await see(`document.querySelector('${BOX}')?.value === '> under the board\\n'`, "in its box");
    await page.evaluate(`${PIP}.openPip()`);
    await boarded("PiP over a Reply quote");
    assert.equal(
        await inPage(`document.querySelector('.pane .quote-strip-text')`),
        null,
        "not over PiP's box",
    );
    await page.evaluate(`${STORE}.store.set({ pip: null }); ${STORE}.quoteReply('on the board')`);
    assert.equal(await inPage(`${STORE}.store.state.pipQuote?.text ?? null`), "on the board");
    await page.evaluate(`${PIP}.closePip()`);
    await see(
        `document.querySelector('${BOX}')?.value === '> under the board\\n'`,
        "the session's quote again",
    );
});

test("Phones: × closes past the Files tile, and PiP opens again without it", real, async () => {
    const FILES = "(await import('/files-panel.js'))";

    await fresh("board", VIEWPORTS.mobile);
    // The session's own tile, which PiP's closing must not take with it.
    await page.evaluate(`${FILES}.setFilesOpen(true)`);
    await see(`document.querySelector('.files-tile:not(.leaving)') !== null`, "its Files tile");
    await settle();
    await page.evaluate(`${PIP}.openPip()`);
    await boarded("PiP on a phone");
    await page.evaluate(`${FILES}.setFilesOpen(true)`);
    await see(`document.querySelector('.files-tile:not(.leaving)') !== null`, "the Files tile");
    await settle();
    await page.evaluate(`${PIP}.closePip()`);
    await backTo(background, "the session, past the tile");
    await settle();
    assert.equal(await inPage(`${STORE}.store.state.filesOpen`), true, "the session's tile");
    await page.evaluate(`${FILES}.setFilesOpen(false)`);
    await settle();
    await page.evaluate(`${PIP}.openPip()`);
    await boarded("PiP again");
    await settle();
    assert.equal(await inPage(`${STORE}.store.state.filesOpen`), false, "no panel kept for PiP");
    // The one panel an older version kept for the tab: a reload on the board gives it to no one.
    await page.evaluate(`sessionStorage.setItem('pocket.files', '1')`);

    for (const when of ["the update's reload", "another reload"]) {
        await reload();
        await boarded(`PiP after ${when}`);
        await settle();
        assert.equal(await inPage(`${STORE}.store.state.filesOpen`), false, when);
    }

    await page.evaluate(`history.back()`);
    await backTo(background, "Back on a phone");
    await page.setViewport(VIEWPORTS.desktop);
});

test("Phones: the first Ask PiP after a load focuses PiP's box on the board", real, async () => {
    await fresh("board", VIEWPORTS.mobile);
    // Its conversation comes a moment after the route, as a slower connection brings it.
    await page.evaluate(`const real = window.fetch;
        window.fetch = async (url, init) => String(url).endsWith('/switch')
            ? new Promise((go) => setTimeout(go, 300)).then(() => real(url, init))
            : real(url, init);
        ${PIP}.quotePip('focus me', ${Number(background)})`);
    await boarded("PiP");
    await see(`document.activeElement === document.querySelector('${BOARD_BOX}')`, "its box");
    await page.evaluate(`${PIP}.closePip()`);
    await page.setViewport(VIEWPORTS.desktop);
});

test("Changing the setting moves PiP, never into both places", real, async () => {
    const choose = async (value: string) => {
        await see(`document.querySelector('.sheet .segmented') !== null`, "Appearance");
        await page.evaluate(`[...document.querySelectorAll('.sheet .segmented button')]
            .find((button) => button.textContent.trim() === '${value}').click()`);
    };

    await fresh("floating");
    // Home under the session, in this page's history.
    await page.evaluate(`${STORE}.navigate(null); ${STORE}.navigate(${Number(background)})`);
    await backTo(background, "the session again");
    await page.evaluate(`
        window.pipBoth = 0;
        new MutationObserver(() => {
            window.pipBoth += document.querySelector('.topbar [aria-label="Close PiP"]') &&
                document.querySelector('.pip-panel') ? 1 : 0;
        }).observe(document.body, { childList: true, subtree: true });
        ${PIP}.openPip();
    `);
    await floating("floating");
    await place("board");
    await boarded("moved to the board");
    await place("floating");
    await floating("moved back to the corner");

    // Changed and changed back at once: nothing moves.
    await page.evaluate(`
        const { setPrefs } = await import('/theme.js');
        setPrefs({ pip: 'board' });
        setPrefs({ pip: 'floating' });
    `);
    await new Promise((resolve) => setTimeout(resolve, 500));
    await floating("still floating");

    // From Appearance: the sheet that changed it stays, over PiP's board, and over the session back from there.
    await page.evaluate(`${STORE}.openSheet({ type: 'appearance' })`);
    await choose("Board");
    await see(`${STORE}.store.state.conversationId === ${Number(pip)}`, "Board chosen");
    assert.equal(await inPage(`${STORE}.store.state.sheet?.type ?? null`), "appearance");
    await page.evaluate(`${STORE}.closeSheet()`);
    await boarded("on the board");
    await page.evaluate(`${STORE}.openSheet({ type: 'appearance' })`);
    await choose("Floating");
    await floating("Floating chosen");
    assert.equal(await inPage(`${STORE}.store.state.sheet?.type ?? null`), "appearance");
    assert.equal(await inPage(`window.pipBoth`), 0, "never both");
    // No entry of PiP's board is left for back to open again.
    await page.evaluate(`${STORE}.closeSheet(); ${PIP}.closePip()`);
    await shut("closed");
    await settle();
    await page.evaluate(`history.back()`);
    await see(`location.pathname === '/'`, "back past the session");
});

test("Ask PiP: the passage over the board's box, and PiP told its session", real, async () => {
    await fresh("board");
    await page.evaluate(`${PIP}.quotePip('the build is red', ${Number(background)})`);
    await boarded("PiP");
    await see(
        `document.querySelector('.pane .quote-strip-text')?.textContent === 'the build is red'`,
        "the quote over the board's box",
    );
    await type(BOARD_BOX, "why?");
    await page.click({ selector: ".pane .pip-send" });
    await see(`${STORE}.store.state.pipQuote === null`, "sent");
    await until(async () => lastAsked.includes("the build is red"), "PiP asked");
    assert.ok(lastAsked.includes(`<pocket-context session=\\"${Number(background)}`));
    await page.evaluate(`${PIP}.closePip()`);
});

test("PiP's one box: its words, file, quote, and send on its way move with it", real, async () => {
    const shown = (where: string) =>
        inPage(`[document.querySelector('${where} .pip-composer textarea').value,
            document.querySelector('${where} .pip-attachment-name')?.textContent ?? null,
            document.querySelector('${where} .quote-strip-text')?.textContent ?? null,
            document.querySelector('${where} .pip-attachment-remove')?.disabled ?? null]`);

    await fresh("floating");
    await type(BOX, "");
    await page.evaluate(`${PIP}.quotePip('still red', ${Number(background)})`);
    await floating("in the corner");
    await type(".pip-composer textarea", "half a thought");
    await attach(".pip-file-picker");
    await see(`!document.querySelector('.pip-send').disabled`, "the file uploaded");
    await place("board");
    await boarded("on the board");
    assert.deepEqual(await shown(".pane"), ["half a thought", "notes.txt", "still red", false]);
    // Sent on the board, held until PiP is in the corner, beside a Reply quote of the same words: on its way there too.
    await holdingSends(async () => {
        await page.click({ selector: ".pane .pip-send" });
        await see(`window.sends === 1`, "the send on its way");
        await place("floating");
        await floating("in the corner");
        // Its words stay in the box, read only, while they go: nothing seems lost, and Enter sends nothing twice.
        assert.deepEqual(
            await shown(".pip-panel"),
            ["half a thought", "notes.txt", null, true],
            "on its way",
        );
        assert.equal(
            await inPage(`document.querySelector('.pip-panel .pip-composer textarea').readOnly`),
            true,
        );
        await see(
            `document.querySelector('.pip-panel .pip-steps.working')?.textContent.includes('Sending…')`,
            "Sending… where PiP says Thinking",
        );
        await page.press("Enter");
        await page.evaluate(`${STORE}.quoteReply('still red'); window.release()`);
    });
    await until(async () => lastAsked.includes("still red"), "PiP asked");
    await see(`document.querySelector('.pip-attachment') === null`, "sent with its file");
    await see(
        `document.querySelector('.pip-panel .pip-composer textarea').value === ''`,
        "the words leave the box once they went",
    );
    assert.equal(await inPage(`window.sends`), 1, "once");
    await see(
        `document.querySelector('.composer textarea')?.value === '> still red\\n'`,
        "Reply's, in the session's box",
    );
    await page.evaluate(`${PIP}.closePip()`);
});

test(
    "Text for PiP's box during a send goes after it: sent words never come back",
    real,
    async () => {
        const PANEL_BOX = ".pip-panel .pip-composer textarea";
        const ask = (words: string) =>
            page.evaluate(`await ${PIP}.askPipFrom('a test', '${words}', false)`);
        const box = () => inPage<string>(`document.querySelector('${PANEL_BOX}').value`);

        await fresh("floating");
        await page.evaluate(`${PIP}.openPip()`);
        await floating("in the corner");
        // The message goes: two texts asked for meanwhile wait, and are all the box has after it.
        await holdingSends(async () => {
            await type(PANEL_BOX, "words that went");
            await page.click({ selector: ".pip-panel .pip-send" });
            await see(`window.sends === 1`, "the send on its way");
            await ask("one more thing");
            await ask("and another");
            assert.equal(await box(), "words that went", "the box is the send's while it goes");
            await page.evaluate(`window.release()`);
            await until(async () => lastAsked.includes("words that went"), "PiP asked");
            await see(
                `document.querySelector('${PANEL_BOX}').value ===
                'From a test:\\none more thing\\n\\nFrom a test:\\nand another'`,
                "only the texts that waited, in their order",
            );
        });
        assert.equal(await inPage(`window.sends`), 1, "once");
        // The message is refused: its words are back once, and the text that waited is after them.
        await type(PANEL_BOX, "");
        await holdingSends(async () => {
            await type(PANEL_BOX, "words that stay");
            await page.click({ selector: ".pip-panel .pip-send" });
            await see(`window.sends === 1`, "the send on its way");
            await ask("after them");
            await page.evaluate(`window.release()`);
            await see(
                `document.querySelector('${PANEL_BOX}').value ===
                'words that stay\\n\\nFrom a test:\\nafter them'`,
                "the words once, then the text",
            );
        }, true);
        await type(PANEL_BOX, "");
        await page.evaluate(`${PIP}.closePip()`);
    },
);

test("Sending… shows in the status line from Send until the message shows", real, async () => {
    await fresh("board");
    await holdingSends(async () => {
        await type(BOX, "show me going");
        await page.evaluate(`document.querySelector('${BOX}').focus()`);
        await page.press("Enter");
        await see(`window.sends === 1`, "the send on its way");
        await see(
            `document.querySelector('.pane .live-line .live-state')?.textContent.trim() === 'Sending…'`,
            "Sending… where Thinking shows",
        );
        assert.equal(await inPage(`document.querySelector('${BOX}').value`), "show me going");
        // Another message shows first, someone else's: it is not this one, so the send is still on its way, and the
        // box still its own. That message starts a run, and while it works the line is the run's; idle again, it
        // says Sending… as before.
        await app.commands.submit(background, owner(app), {
            text: "someone else's words",
            requestId: crypto.randomUUID(),
        });
        await see(
            `[...${STORE}.store.state.view.entries.values()].some((entry) => entry.kind === 'user' && entry.text === "someone else's words")`,
            "the other message shows",
        );
        assert.deepEqual(
            await inPage(
                `[(await import('/outbox.js')).sendStatus(${STORE}.store.state.view.conversation.id) !== undefined,
                    document.querySelector('${BOX}').value, document.querySelector('${BOX}').readOnly]`,
            ),
            [true, "show me going", true],
            "still on its way",
        );
        await see(
            `!${STORE}.store.state.view.live.busy &&
                document.querySelector('.pane .live-line .live-state')?.textContent.trim() === 'Sending…'`,
            "Sending… again once that run ended",
        );
        await page.evaluate(`window.release()`);
    });
    await see(`document.querySelector('${BOX}').value === ''`, "the box empties once it went");
    await see(
        `!document.querySelector('.pane .live-line')?.textContent.includes('Sending…')`,
        "the line moves on once the message shows",
    );
});

test(
    "While Pi works, the status line stays the run's: Sending… shows only while Pi is idle",
    real,
    async () => {
        const state = () =>
            inPage<string>(
                `document.querySelector('.pane .live-line .live-state')?.textContent.trim()`,
            );
        /** Pi works, or not, as this tab sees it: nothing comes from the server while the send is held. */
        const working = (on: boolean) =>
            page.evaluate(`${STORE}.store.set((state) => ({
            view: { ...state.view, live: { ...state.view.live, busy: ${on} } },
        }))`);

        await fresh("board");
        await holdingSends(async () => {
            await working(true);
            await see(
                `document.querySelector('.pane .live-line .live-state')?.textContent.trim() === 'Thinking'`,
                "the run's line",
            );
            // An Interrupt goes through the outbox. Steer and Queue leave the box for a card instead.
            await page.click({ selector: '.composer [role="radio"].interrupt' });
            await type(BOX, "interrupt while it works");
            await page.evaluate(`document.querySelector('${BOX}').focus()`);
            await page.press("Enter");
            await see(`window.sends === 1`, "the Interrupt on its way");
            // The box shows the send; the line still says what Pi does.
            assert.deepEqual(
                await inPage(
                    `[document.querySelector('${BOX}').value, document.querySelector('${BOX}').readOnly]`,
                ),
                ["interrupt while it works", true],
            );
            assert.equal(await state(), "Thinking", "the line is the run's");
            // The run ends before the message went: now the line says Sending….
            await working(false);
            await see(
                `document.querySelector('.pane .live-line .live-state')?.textContent.trim() === 'Sending…'`,
                "Sending… once Pi is idle",
            );
            await page.evaluate(`window.release()`);
        });
        await see(`document.querySelector('${BOX}').value === ''`, "the box empties once it went");
    },
);

test(
    "A send the server did not answer goes again by itself, as the same message",
    real,
    async () => {
        const sent = async () =>
            (await app.transcripts.allEntries(background, true)).filter(
                (entry) => entry.kind === "user" && entry.text.includes("try me again"),
            ).length;

        await fresh("board");
        // The first try reaches the server and its answer is lost (a failed connection, which `api` may name with
        // status 0); the second gets a 502; the third goes through.
        await page.evaluate(`const real = window.fetch;
        window.ids = [];
        window.fetch = async (url, init) => {
            if (!String(url).endsWith('/submit')) {
                return real(url, init);
            }

            window.ids.push(JSON.parse(init.body).requestId);

            if (window.ids.length === 1) {
                await real(url, init);

                throw new TypeError('Failed to fetch');
            }

            return window.ids.length === 2 ? new Response('{}', { status: 502 }) : real(url, init);
        };
        window.unlose = () => { window.fetch = real; };`);

        try {
            await type(BOX, "try me again");
            await page.evaluate(`document.querySelector('${BOX}').focus()`);
            await page.press("Enter");
            await see(
                `document.querySelector('.pane .live-line [data-part="live-sending"]')?.textContent.includes('Trying again')`,
                "the line says it tries again",
            );
            assert.deepEqual(
                await inPage(
                    `[document.querySelector('${BOX}').value, document.querySelector('${BOX}').readOnly]`,
                ),
                ["try me again", true],
                "the words stay in the box, read only, meanwhile",
            );
            await see(`document.querySelector('${BOX}').value === ''`, "it went, by itself");
            const ids = await inPage<string[]>(`window.ids`);

            assert.equal(ids.length, 3, "three tries");
            assert.equal(new Set(ids).size, 1, "one request id");
            assert.equal(await sent(), 1, "once");
            await see(
                `!document.querySelector('.pane .live-line')?.textContent.includes('Sending…')`,
                "the line moves on once the message shows",
            );
        } finally {
            await page.evaluate(`window.unlose?.()`);
        }
    },
);

test("The spinner cancels a send on its way, and the words stay in the box", real, async () => {
    const BUTTON = ".pane .send-button";

    await fresh("board");
    // No try gets an answer.
    await page.evaluate(`const real = window.fetch;
        window.tries = 0;
        window.fetch = (url, init) => {
            if (!String(url).endsWith('/submit')) {
                return real(url, init);
            }

            window.tries++;

            return new Promise((resolve, reject) =>
                init.signal.addEventListener('abort', () => reject(new DOMException('stopped', 'AbortError'))));
        };
        window.unlose = () => { window.fetch = real; };`);

    try {
        await type(BOX, "never mind this");
        await page.evaluate(`document.querySelector('${BOX}').focus()`);
        await page.press("Enter");
        await see(
            `window.tries === 1 && document.querySelector('${BUTTON}').getAttribute('aria-label') === 'Cancel sending'`,
            "the spinner cancels",
        );
        await page.click({ selector: BUTTON });
        await see(
            `document.querySelector('${BOX}').value === 'never mind this' && !document.querySelector('${BOX}').readOnly`,
            "the words, back to change",
        );
        await see(
            `!document.querySelector('.pane .live-line')?.textContent.includes('Sending…') &&
                document.querySelector('${BUTTON}').getAttribute('aria-label') === 'Send'`,
            "no send on its way",
        );
        await see(
            `${STORE}.store.state.notices.some((notice) => notice.message.includes('Sending cancelled'))`,
            "a notice says so",
        );
        assert.equal(await inPage(`window.tries`), 1, "no try after the cancel");
    } finally {
        await page.evaluate(`window.unlose?.()`);
    }

    await type(BOX, "");
});

test("PiP's spinner cancels a send on its way, beside Stop while PiP works", real, async () => {
    const CANCEL = ".pip-panel .pip-cancel";
    const WORDS = ".pip-panel .pip-composer textarea";
    /** The buttons after the box's microphone, by their names. */
    const buttons = () =>
        inPage<string[]>(
            `[...document.querySelectorAll('.pip-panel .pip-composer .pip-cancel, .pip-panel .pip-composer .pip-send')].map((each) => each.getAttribute('aria-label'))`,
        );
    /** No try gets an answer, until `window.unlose()`. */
    const unanswered = () =>
        page.evaluate(`const real = window.fetch;
            window.tries = 0;
            window.fetch = (url, init) => {
                if (!String(url).endsWith('/submit')) {
                    return real(url, init);
                }

                window.tries++;

                return new Promise((resolve, reject) =>
                    init.signal.addEventListener('abort', () => reject(new DOMException('stopped', 'AbortError'))));
            };
            window.unlose = () => { window.fetch = real; };`);

    const cancelled = async (what: string) => {
        await see(`window.tries === 1 && !document.querySelector('${CANCEL}')?.disabled`, what);
        await page.click({ selector: CANCEL });
        await see(
            `document.querySelector('${WORDS}').value === 'never mind, PiP' && !document.querySelector('${WORDS}').readOnly && document.querySelector('${CANCEL}') === null`,
            "the words, back to change",
        );
        assert.equal(await inPage(`window.tries`), 1, "no try after the cancel");
    };

    let answer = () => {};

    await fresh("floating");
    await page.evaluate(`${PIP}.openPip()`);
    await floating("in the corner");

    try {
        // PiP idle: the spinner is the only button.
        await unanswered();
        await type(WORDS, "never mind, PiP");
        await page.press("Enter");
        await see(`document.querySelector('${CANCEL}') !== null`, "the spinner");
        assert.deepEqual(await buttons(), ["Cancel sending"]);
        await cancelled("on its way, PiP idle");
        assert.deepEqual(await buttons(), ["Send to PiP"]);
        await page.evaluate(`window.unlose()`);

        // PiP at work: the spinner, then Stop.
        thinking = new Promise((resolve) => (answer = resolve));
        await type(WORDS, "work on this");
        await page.press("Enter");
        await see(
            `document.querySelector('${WORDS}').value === '' && document.querySelector('.pip-panel .pip-send')?.getAttribute('aria-label') === 'Stop PiP'`,
            "PiP works",
        );
        await unanswered();
        await type(WORDS, "never mind, PiP");
        await page.press("Enter");
        await see(`document.querySelector('${CANCEL}') !== null`, "the spinner");
        assert.deepEqual(await buttons(), ["Cancel sending", "Stop PiP"]);
        await cancelled("on its way, PiP at work");
    } finally {
        await page.evaluate(`window.unlose?.()`);
        answer();
        thinking = Promise.resolve();
    }

    await type(WORDS, "");
    await see(
        `document.querySelector('.pip-panel')?.textContent.includes('PiP heard: work on this')`,
        "PiP's run ended",
    );
});

test("PiP sends a message again under its first request id after a lost answer", real, async () => {
    await fresh("floating");
    await page.evaluate(`${PIP}.openPip()`);
    await floating("in the corner");
    await page.evaluate(`const real = window.fetch;
        window.ids = [];
        window.fetch = async (url, init) => {
            if (!String(url).endsWith('/submit')) {
                return real(url, init);
            }

            window.ids.push(JSON.parse(init.body).requestId);
            await real(url, init);
            window.reached = true;

            // The server has it, and its answer never comes.
            return new Promise(() => {});
        };
        window.unlose = () => { window.fetch = real; };`);

    try {
        await type(".pip-composer textarea", "only once please");
        await page.press("Enter");
        await see(`window.reached && window.ids.length === 1`, "the first try, on the server");
        await see(
            `document.querySelector('.pip-composer textarea').value === 'only once please'`,
            "the words stay while no answer comes",
        );
        // A reload keeps the words and their request id: sent again, they go once.
        const first = await inPage<string>(`window.ids[0]`);

        await page.navigate(`${base}/s/${background}`);
        await see(`${STORE}.store.state.streamId && ${PIP}.pipAvailable()`, "connected again");
        await page.evaluate(`${PIP}.openPip()`);
        await floating("in the corner again");
        await see(
            `document.querySelector('.pip-composer textarea')?.value === 'only once please'`,
            "the words came back",
        );
        await page.evaluate(`const real = window.fetch;
            window.ids = [];
            window.fetch = async (url, init) => {
                if (String(url).endsWith('/submit')) {
                    window.ids.push(JSON.parse(init.body).requestId);
                }

                return real(url, init);
            };
            window.unlose = () => { window.fetch = real; };`);
        await page.evaluate(`document.querySelector('.pip-composer textarea').focus()`);
        await page.press("Enter");
        await see(`document.querySelector('.pip-composer textarea').value === ''`, "sent again");
        const ids = await inPage<string[]>(`window.ids`);

        assert.deepEqual(ids, [first], "the same request id");
    } finally {
        await page.evaluate(`window.unlose?.()`);
    }

    // PiP's run ends here: the next test holds the model, and a run of PiP's left over would wait on it.
    await see(
        `document.querySelector('.pip-panel')?.textContent.includes('PiP heard: only once please')`,
        "PiP answered",
    );

    await page.evaluate(`${PIP}.closePip()`);
});

test(
    "Ask PiP: a failed send gives the words and quote back, wherever PiP shows",
    real,
    async () => {
        await fresh("floating");
        await page.evaluate(`${PIP}.quotePip('try again', ${Number(background)})`);
        await floating("in the corner");
        // The send waits, and then fails, after PiP moved to the board.
        await holdingSends(async () => {
            await type(".pip-composer textarea", "again?");
            await page.click({ selector: ".pip-panel .pip-send" });
            await see(`window.sends === 1`, "the send on its way");
            await place("board");
            await boarded("moved meanwhile");
            assert.equal(
                await inPage(`document.querySelector('.pane .quote-strip') === null`),
                true,
                "on its way",
            );
        }, true);
        await see(
            `document.querySelector('.pane .quote-strip-text')?.textContent === 'try again' &&
            document.querySelector('${BOARD_BOX}').value === 'again?'`,
            "the quote and the words back",
        );
        await page.evaluate(`${PIP}.closePip()`);
    },
);

test(
    "Over PiP's box: Pending memories in both places while one waits, and waiting messages",
    real,
    async () => {
        const COUNT = (where: string) =>
            `document.querySelector('${where} .pip-memory-count')?.textContent.trim()`;

        await fresh("board");
        await page.evaluate(`${PIP}.openPip()`);
        await boarded("PiP");
        await settle();
        assert.equal(await inPage(`${COUNT(".pane")} ?? null`), null, "none waits: no strip");

        const lesson = await app.memory.add(
            background,
            project,
            { userId: owner(app).id, byPi: true, name: "Pi" },
            { text: "Run the board tests alone.", scope: "everywhere" },
        );

        await see(
            `${COUNT(".pane .pip-composer-wrap")} === '1 pending'`,
            "over PiP's box on the board",
        );
        // Over it too: your message that waits while PiP works, as in the panel.
        await page.evaluate(`${STORE}.store.set((state) => ({ view: { ...state.view, inbox: [
        { id: 9001, mode: 'steer', by: '${owner(app).id}', text: 'also this' }] } }))`);
        await see(
            `document.querySelector('.pane .pip-you.pending')?.textContent.includes('also this')`,
            "waiting",
        );
        await place("floating");
        await see(`${COUNT(".pip-panel")} === '1 pending'`, "floating");
        await app.memory.edit(background, owner(app), lesson.id, "discard");
        await see(`document.querySelector('.pip-memory') === null`, "gone once none waits");
        await page.evaluate(`${PIP}.closePip()`);
    },
);

test(
    "PiP's send is its tab's own: another tab's kept id takes neither its cancel nor its id",
    real,
    async () => {
        const WORDS = ".pip-panel .pip-composer textarea";
        const CANCEL = ".pip-panel .pip-cancel";

        await fresh("floating");
        await page.evaluate(`${PIP}.openPip()`);
        await floating("in the corner");
        // No try gets an answer; each one's request id and person are noted.
        await page.evaluate(`const real = window.fetch;
        window.tries = [];
        window.fetch = (url, init) => {
            if (!String(url).endsWith('/submit')) {
                return real(url, init);
            }

            const { requestId, person } = JSON.parse(init.body);

            window.tries.push({ requestId, person });

            return window.answered
                ? real(url, init)
                : new Promise((resolve, reject) =>
                      init.signal.addEventListener('abort', () => reject(new DOMException('stopped', 'AbortError'))));
        };
        window.unlose = () => { window.fetch = real; };`);

        try {
            await type(WORDS, "mine, from this tab");
            await page.press("Enter");
            await see(
                `window.tries.length === 1 && !document.querySelector('${CANCEL}')?.disabled`,
                "on its way",
            );
            // Another tab of this person sends to PiP: the one request id the storage keeps is that tab's now.
            await page.evaluate(`(await import('/person-storage.js')).personStorage.set('pipRequest',
            JSON.stringify({ what: 'another', words: 'another', requestId: 'another-tab' }))`);
            await page.evaluate(`${STORE}.store.set({})`);
            await settle();
            assert.equal(
                await inPage(`document.querySelector('${CANCEL}')?.disabled`),
                false,
                "the spinner still cancels this tab's send",
            );
            await page.click({ selector: CANCEL });
            await see(
                `document.querySelector('${WORDS}').value === 'mine, from this tab' && !document.querySelector('${WORDS}').readOnly`,
                "the words, back to send again",
            );
            // Sent again as it is, it is the same message: its own id, not a new one, nor the other tab's.
            await page.evaluate(`window.answered = true`);
            await page.evaluate(`document.querySelector('${WORDS}').focus()`);
            await page.press("Enter");
            await see(`document.querySelector('${WORDS}').value === ''`, "sent again");
            const tries = await inPage<{ requestId: string; person: string }[]>(`window.tries`);
            const me = await inPage<string>(`${STORE}.store.state.me.id`);

            assert.equal(tries.length, 2);
            assert.equal(tries[1]!.requestId, tries[0]!.requestId, "the same request id");
            assert.notEqual(tries[0]!.requestId, "another-tab");
            // Each try says whose message it is: the server takes none after someone else signed in here.
            assert.deepEqual(
                tries.map((each) => each.person),
                [me, me],
            );
        } finally {
            await page.evaluate(`window.unlose?.()`);
        }

        await see(
            `document.querySelector('.pip-panel')?.textContent.includes('PiP heard: mine, from this tab')`,
            "PiP answered",
        );
        await page.evaluate(`${PIP}.closePip()`);
    },
);

test("PiP does not reuse a failed send's ID after removing its quote", real, async () => {
    const words = ".pip-panel .pip-composer textarea";

    await fresh("floating");
    await page.evaluate(`${PIP}.quotePip('a fixture quote', ${Number(background)})`);
    await floating("with a quote");
    await page.evaluate(`const original = window.fetch;
        window.ids = [];
        window.fetch = (url, init) => {
            if (!String(url).endsWith('/submit')) return original(url, init);
            window.ids.push(JSON.parse(init.body).requestId);
            return window.ids.length > 1 ? original(url, init) : new Promise((_resolve, reject) =>
                init.signal.addEventListener('abort', () => reject(new DOMException('stopped', 'AbortError'))));
        };
        window.restoreFetch = () => { window.fetch = original; };`);

    try {
        await type(words, "same words");
        await page.press("Enter");
        await see(
            `window.ids.length === 1 && document.querySelector('.pip-panel .pip-cancel') !== null`,
            "the first send",
        );
        await page.click({ selector: ".pip-panel .pip-cancel" });
        await see(
            `document.querySelector('${words}').value === 'same words' && !document.querySelector('${words}').readOnly`,
            "the words returned",
        );
        await page.evaluate(
            `${STORE}.store.set({ pipQuote: null }); document.querySelector('${words}').focus();`,
        );
        await page.press("Enter");
        await see(`window.ids.length === 2`, "the changed send");
        const [first, second] = await inPage<string[]>(`window.ids`);

        assert.notEqual(first, second);
    } finally {
        await page.evaluate(`window.restoreFetch?.(); ${PIP}.closePip();`);
    }
});

test("Sending… ends on its own message, and no try goes after its 90 seconds", real, async () => {
    const OUTBOX = "(await import('/outbox.js'))";
    const line = () =>
        inPage<boolean>(
            `Boolean(document.querySelector('.pane .live-line')?.textContent.includes('Sending…'))`,
        );

    await fresh("board");

    try {
        // A higher entry does not end the wait. Hold only the visibility timeout until we have checked the line.
        await page.evaluate(`const real = window.fetch;
            const timeout = window.setTimeout;
            const shown = 12_345;
            ${OUTBOX}.sendLimits.shown = shown;
            window.setTimeout = (run, delay, ...args) => {
                if (delay !== shown) return timeout(run, delay, ...args);
                window.expireShown = () => run(...args);
                return 0;
            };
            window.fetch = (url, init) =>
                String(url).endsWith('/submit')
                    ? Promise.resolve(new Response(
                          JSON.stringify({ submissionId: 2 ** 40, requestId: 'x', status: 'placed', entry: 0 }),
                          { status: 200, headers: { 'content-type': 'application/json' } }))
                    : real(url, init);
            window.unlose = () => {
                window.fetch = real;
                window.setTimeout = timeout;
                delete window.expireShown;
            };`);
        const { submissionId } = await app.commands.submit(background, owner(app), {
            text: "a row already here",
            requestId: crypto.randomUUID(),
        });

        await (await app.harness.submission(submissionId, context))!.wait(context);
        await see(
            `!${STORE}.store.state.view.live.busy &&
                document.querySelector('.pane .transcript')?.textContent.includes('PiP heard: a row already here')`,
            "the earlier run's answer in the idle view",
        );
        await type(BOX, "is a newer row mine");
        await page.evaluate(`document.querySelector('${BOX}').focus()`);
        await page.press("Enter");
        await see(`document.querySelector('${BOX}').value === ''`, "the server took it");
        assert.equal(await line(), true, "a newer row is not this message");
        await page.evaluate(`window.expireShown()`);
        await see(
            `!document.querySelector('.pane .live-line')?.textContent.includes('Sending…')`,
            "the line lets go in the end",
        );
        await page.evaluate(`window.unlose()`);

        // A try fails, and its wait ends long after the 90 seconds (a tab put to sleep): no other try goes.
        await page.evaluate(`const real = window.fetch;
            ${OUTBOX}.sendLimits.waits = [400];
            window.tries = 0;
            window.fetch = (url, init) => {
                if (!String(url).endsWith('/submit')) {
                    return real(url, init);
                }

                window.tries++;

                return Promise.resolve(new Response('{}', { status: 502 }));
            };
            window.unlose = () => { window.fetch = real; };`);
        await type(BOX, "too late to try");
        await page.evaluate(`document.querySelector('${BOX}').focus()`);
        await page.press("Enter");
        await page.evaluate(`await new Promise((resolve) => {
                const look = () => (window.tries === 1 ? resolve() : setTimeout(look, 5));

                look();
            });
            const now = Date.now;

            window.clock = () => { Date.now = now; };
            Date.now = () => now() + 100_000;`);
        await see(
            `!document.querySelector('${BOX}').readOnly && document.querySelector('${BOX}').value === 'too late to try'`,
            "the words, back in the box",
        );
        assert.equal(await inPage(`window.tries`), 1, "no try after the end");
        // A try may have reached the server: the notice does not say the message did not go.
        await see(
            `${STORE}.store.state.notices.some((notice) => notice.message.includes('may not have gone'))`,
            "the notice",
        );
    } finally {
        await page.evaluate(`window.clock?.(); window.unlose?.();
            Object.assign(${OUTBOX}.sendLimits, { shown: 15_000, waits: [1000, 2000, 4000, 8000] });`);
    }

    await type(BOX, "");
});

test("PiP turned off in Extensions closes the board", real, async () => {
    await fresh("board");
    await page.evaluate(`${PIP}.openPip()`);
    await boarded("PiP");
    await page.evaluate(`${STORE}.api('extensions/pip.ts', { enabled: false })`);
    await backTo(background, "the session again");
    await page.evaluate(`${STORE}.api('extensions/pip.ts', { enabled: true })`);
    await see(`${PIP}.pipAvailable()`, "PiP on again");
});

test("A session's send on its way, its box shown again: once, or all back", real, async () => {
    // Its words, the quote and file with their ×, and Dictate: what is on its way is locked. Send, last, is the
    // spinner that cancels it meanwhile.
    const LOCKS =
        ".pane .quote-remove, .pane .files button, .pane .composer-mic, .pane .send-button";
    const held = () =>
        inPage(`[document.querySelector('${BOX}').value,
            document.querySelector('.pane .quote-line-text')?.textContent ?? null,
            [...document.querySelectorAll(${JSON.stringify(LOCKS)})]
                .map((button) => button.disabled)]`);

    // Away and back while it goes, and Enter again there.
    const awayAndBack = async () => {
        await page.press("Alt+a");
        await boarded("PiP's board over the session");
        await page.press("Alt+a");
        await backTo(background, "the session again");
        await page.press("Enter");
    };

    await fresh("board");
    await type(BOX, "");
    await page.evaluate(`${STORE}.quoteReply('this part')`);
    await see(`document.querySelector('${BOX}').value === '> this part\\n'`, "the quote");
    // With a space at the end, as a phone's keyboard leaves it.
    await type(BOX, "> this part\nonly once ");
    await attach(".pane .composer input[type=file]");
    await see(
        `document.querySelector('.pane .files .chip:not(:has(.spinner))')`,
        "the file uploaded",
    );
    await holdingSends(async () => {
        await page.press("Enter");
        await see(`window.sends === 1`, "on its way");
        await awayAndBack();
        assert.deepEqual(await held(), [
            "> this part\nonly once ",
            "this part",
            [true, true, true, false],
        ]);
        assert.equal(
            await inPage(`document.querySelector('.pane .send-button').getAttribute('aria-label')`),
            "Cancel sending",
        );
        await type(BOX, "changed");
    }, true);
    await see(`!document.querySelector('${BOX}').readOnly`, "failed");
    assert.deepEqual(await held(), [
        "> this part\nonly once ",
        "this part",
        [false, false, false, false],
    ]);
    // Sent at last, with words put in the box meanwhile: they stay.
    await holdingSends(async () => {
        await page.press("Enter");
        await see(`window.sends === 1`, "on its way again");
        await awayAndBack();
        await page.evaluate(`${STORE}.insertIntoComposer('and then'); window.release()`);
    });
    await see(`document.querySelector('${BOX}').value === 'and then'`, "sent");
    assert.equal(await inPage(`window.sends`), 1, "once");
});

test("Text put in the box during a send waits for its own session, all of it", real, async () => {
    const other = await newSession(app, work);
    const words = (value: string, what: string) =>
        see(`document.querySelector('${BOX}')?.value === ${JSON.stringify(value)}`, what);

    await fresh("floating");
    await holdingSends(async () => {
        await type(BOX, "going");
        await page.press("Enter");
        await see(`window.sends === 1`, "on its way");
        await page.evaluate(
            `${STORE}.insertIntoComposer('first'); ${STORE}.insertIntoComposer('second')`,
        );
        await page.evaluate(`${STORE}.navigate(${Number(other)})`);
        await backTo(other, "another session");
        await words("", "another session's box, empty");
        await settle();
        await words("", "still empty");
        await page.evaluate(`${STORE}.navigate(${Number(background)}); window.release()`);
    });
    await backTo(background, "its own session");
    await words("first\n\nsecond", "both, in order, in its own box");
    await type(BOX, "");
});

test("A queued message's Edit during a send: kept through a reload or a move", real, async () => {
    // Only a server row can be opened for Edit, not the card that shows while a send is pending.
    const queued = `[...document.querySelectorAll('.pane .queued-text[aria-expanded]')]
        .find((each) => each.textContent.includes('tell him'))`;
    const EDIT = "document.querySelector('.pane .queued-actions .button')";
    const back = (words: string, what: string) =>
        see(`document.querySelector('${BOX}').value === '${words}'`, what);

    // Taken back: the row edited is gone. The same words can already be back in a new row.
    const edit = async (twice = false, beforeClick?: () => Promise<unknown>) => {
        await page.evaluate(`window.edited = ${queued}; window.edited.click()`);
        await see(EDIT, "its Edit");
        await beforeClick?.();
        await page.evaluate(`${EDIT}.click()${twice ? `; ${EDIT}.click()` : ""}`);
        await see(`!window.edited.isConnected`, "taken back");
    };

    await fresh("board");
    await see(
        `${STORE}.store.state.view.conversation?.id === ${Number(background)} &&
            !${STORE}.store.state.view.live.busy`,
        "idle before sending",
    );

    let answer = () => {};

    thinking = new Promise((resolve) => (answer = resolve));

    try {
        // Send from idle so "hello" holds the box. Start a run before the request arrives so the
        // server queues "hello", then lose its answer. Steer or Queue from a busy box would make
        // a card and free the box immediately.
        await type(BOX, "hello");
        await page.evaluate(`const real = window.fetch;
            window.fetch = async (url, init) => {
                if (!String(url).endsWith('/submit')) {
                    return real(url, init);
                }

                window.fetch = real;
                await new Promise((resolve) => { window.deliverHello = resolve; });
                await real(url, init);
                window.reached = true;

                return new Promise(() => {});
            };`);
        await page.press("Enter");
        await see(`window.deliverHello`, "sent from idle, its request held");

        for (const text of ["start", "tell him hello from me"]) {
            await app.commands.submit(background, owner(app), {
                text,
                requestId: crypto.randomUUID(),
            });
        }

        await page.evaluate(`window.deliverHello()`);
        await see(`window.reached`, "on the server, its answer lost");
        await see(
            `${queued} && ${STORE}.store.state.view.inbox.some((item) => item.text === 'hello')`,
            "both server rows before Edit",
        );

        // The edited message waits until "hello" is sent again with the same request id.
        await edit(true);
        await see(`Object.keys(localStorage).some((key) => key.includes(':takenBack.'))`, "kept");
        await reload();
        await see(`${STORE}.store.state.streamId`, "loaded again");
        await back("hello", "only the words of the send");
        await page.press("Enter");
        await back("tell him hello from me", "taken back after a reload");
        assert.deepEqual(await inPage(`${STORE}.store.state.view.inbox.map((i) => i.text)`), [
            "hello",
        ]);
        await page.press("Enter");
        await see(queued, "queued again");

        // Interrupt still holds the box while busy. Fail it before it reaches the server,
        // and tap Edit twice while the answer waits. Show the box again before the failure arrives.
        await type(BOX, "hello");
        await page.click({ selector: ".pane .mode-switch .interrupt" });
        await holdingSends(async () => {
            await page.click({ selector: '.pane .send-button[aria-label="Interrupt and send"]' });
            await see(`window.sends === 1`, "on its way");
            await edit(true);
            await page.press("Alt+a");
            await boarded("PiP's board over the session");
            await page.press("Alt+a");
            await backTo(background, "the session again");
            await page.evaluate(`window.release()`);
        }, true);
        await back("tell him hello from me\\nhello", "taken back after a move");
        await page.press("Enter");
        await see(queued, "queued again");

        // Hold the redraw to exercise this ordering: send x as the confirmed edit is kept, before
        // the box takes it. The send must contain only x, and the edit must wait for it.
        await type(BOX, "x");
        await see(`!document.querySelector('.pane .send-button').disabled`, "x ready to send");

        try {
            await edit(false, () =>
                page.evaluate(`const storage = (await import('/person-storage.js')).personStorage;
                const options = (await import('preact')).options;
                const set = storage.set;
                const debounce = options.debounceRendering;
                const microtask = window.queueMicrotask;
                const redraws = [];
                window.editFrameAppRedraws = 0;
                options.debounceRendering = (run) => { redraws.push(run); };
                window.queueMicrotask = (run) => {
                    // The app's redraw in web/app.js, known by its source: it calls draw().
                    const text = String(run);
                    if (text.includes('render(html') || text.includes('draw()')) {
                        window.editFrameAppRedraws += 1;
                        redraws.push(run);
                    } else microtask(run);
                };
                window.releaseEditFrame = () => {
                    storage.set = set;
                    options.debounceRendering = debounce;
                    window.queueMicrotask = microtask;
                    redraws.splice(0).forEach((run) => microtask(run));
                };
                storage.set = (key, value) => {
                    const result = set(key, value);
                    if (key.startsWith('takenBack.') && value !== null) {
                        storage.set = set;
                        const button = document.querySelector('.pane .send-button');
                        window.editFrameButtonEnabled = !button.disabled;
                        button.click();
                        queueMicrotask(window.releaseEditFrame);
                    }
                    return result;
                };`),
            );
        } finally {
            await page.evaluate(`window.releaseEditFrame?.()`);
        }

        // Without this, a change to how web/app.js queues its redraw lets the redraw through, and
        // the test fails later with a message that does not name the cause.
        assert.ok(
            (await inPage<number>(`window.editFrameAppRedraws`)) > 0,
            "the app's redraw was held: the test knows it by its source in web/app.js",
        );
        assert.equal(
            await inPage(`window.editFrameButtonEnabled`),
            true,
            "x could be sent in the frame",
        );
        await see(`${STORE}.store.state.view.inbox.some((item) => item.text === 'x')`, "x went");
        await back("tell him hello from me\\nhello", "taken back, without x");
        assert.deepEqual(
            await inPage(`${STORE}.store.state.notices.map((n) => n.message)`),
            ["HTTP 400"],
            "only the failed send's",
        );
    } finally {
        answer();
    }

    await see(`!${STORE}.store.state.view.live.busy`, "Pi done");
});

test("A `!` command with its answer lost runs once when sent again", real, async () => {
    const ran = join(project, "ran.txt");
    const echo = (word: string) => `!echo ${word} >> ${ran}`;
    const file = () => (existsSync(ran) ? readFileSync(ran, "utf8") : "");

    await fresh("board");
    await lost("/shell", echo("x"));
    const first = await inPage<number>("window.lostAnswer.taskId");

    await page.evaluate(`const real = window.fetch;
        window.fetch = async (url, init) => {
            const response = await real(url, init);
            if (String(url).endsWith('/shell')) {
                window.fetch = real;
                window.retriedShell = await response.clone().json();
            }
            return response;
        };`);
    // Sent again from its box shown again.
    await page.press("Alt+a");
    await boarded("PiP's board over the session");
    await page.press("Alt+a");
    await backTo(background, "the session again");
    await page.press("Enter");
    await see(`document.querySelector('${BOX}').value === ''`, "sent again");
    await see(`window.retriedShell`, "the retried command's answer");
    // Acceptance is not completion: wait for the original task before checking its file.
    assert.equal(
        await inPage(`window.retriedShell.taskId`),
        first,
        "the retry found the same task",
    );
    await until(
        async () =>
            (await app.harness.getTask(first as TaskId, context))?.state.status === "terminal",
        "the first command to finish",
    );
    assert.equal(file(), "x\n");
    // After a lost answer, the same command typed again is a new one, and so is another command.
    await lost("/shell", echo("y"));
    await type(BOX, "");
    await type(BOX, echo("y"));
    await page.press("Enter");
    await until(() => file().endsWith("y\ny\n"), "y typed again ran");
    await type(BOX, echo("z"));
    await page.press("Enter");
    await until(() => file().includes("z"), "z ran");
    assert.equal(file(), "x\ny\ny\nz\n");
});

test("A message goes once: refused, its answer lost to a reload, sent again", real, async () => {
    const sent = async () =>
        (await app.transcripts.allEntries(background, true)).filter(
            (entry) => entry.kind === "user" && entry.text.includes("keep me"),
        ).length;

    // A spend limit refuses it: the server keeps nothing of the request.
    const refused = async () => {
        await app.spend.setSessionBudget(owner(app), background, 0.01);
        await page.press("Enter");
        await see(
            `${STORE}.store.state.notices.some((notice) => notice.message.includes('spend limit'))`,
            "refused",
        );
        await app.spend.setSessionBudget(owner(app), background, null);
    };

    await fresh("board");
    await recordCost(app, background, 0.02);
    await type(BOX, "keep me");
    await refused();

    // The server gets it, and a reload loses its answer (and puts fetch back).
    try {
        await page.evaluate(`const real = window.fetch;
            window.fetch = async (url, init) => String(url).endsWith('/submit')
                ? (await real(url, init), new Promise(() => {}))
                : real(url, init);`);
        await page.press("Enter");
        await until(async () => (await sent()) === 1, "the message there");
    } finally {
        await page.navigate(`${base}/s/${background}`);
        await ready();
    }

    await see(`document.querySelector('${BOX}')?.value === 'keep me'`, "the box after a reload");
    // Refused when sent again, then sent: it went before, so it goes once.
    await refused();
    await page.press("Enter");
    await see(`document.querySelector('${BOX}').value === ''`, "sent again");
    assert.equal(await sent(), 1, "once");
    // Known sent: the same words again are a new message.
    await type(BOX, "keep me");
    await page.press("Enter");
    await until(async () => (await sent()) === 2, "a new message");
    // The server records a message before its answer unlocks the box.
    await see(`document.querySelector('${BOX}')?.value === ''`, "the new send finished in the box");
    // After a lost answer, the same words typed again, or with another quote, are a new message.
    await lost("/submit", "keep me");
    await type(BOX, "");
    await type(BOX, "keep me");
    await page.press("Enter");
    await until(async () => (await sent()) === 4, "typed again");
    await see(
        `document.querySelector('${BOX}')?.value === ''`,
        "the retyped send finished in the box",
    );
    await lost("/submit", "> one part\n\nkeep me");
    await type(BOX, "> another part\n\nkeep me");
    await page.press("Enter");
    await until(async () => (await sent()) === 6, "another quote");
});

test("Floating PiP stays under the menu: a tool row takes the click", real, async () => {
    await fresh("floating");
    await page.evaluate(`${PIP}.openPip()`);
    await floating("PiP floating over the session");
    await settle();

    // The top-right Menu drawer opens on the right and stays above floating PiP where they overlap.
    await clickNavigation(page, { selector: ".topbar .navigation-trigger" });
    assert.ok(await page.waitFor({ selector: ".nav-menu" }), "the Menu drawer");
    await settle();

    const over = await inPage<boolean>(`(() => {
        const sheet = document.querySelector(".nav-menu")?.closest(".sheet");
        const pip = document.querySelector(".pip-panel:not(.leaving)");
        const drawn = sheet?.getBoundingClientRect();
        const box = pip?.getBoundingClientRect();
        const left = Math.max(drawn?.left ?? 0, box?.left ?? 0);
        const right = Math.min(drawn?.right ?? 0, box?.right ?? 0);
        const top = Math.max(drawn?.top ?? 0, box?.top ?? 0);
        const bottom = Math.min(drawn?.bottom ?? 0, box?.bottom ?? 0);

        if (right - left < 8 || bottom - top < 8) {
            return false;
        }

        const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);

        return hit !== null && sheet.contains(hit);
    })()`);

    assert.ok(over, "the right-side Menu drawer is over floating PiP, where they overlap");

    // Close the right-side Menu overlay, then verify Tools in the left rail takes clicks cleanly beside PiP.
    await page.press("Escape");
    await settle();
    await clickNavigation(page, { selector: '.desktop-rail [data-nav="tools"]' });
    assert.ok(await page.waitFor({ selector: ".nav-menu .rail-pip" }), "the Tools sidebar");
    await settle();

    // A real click on a row of the drawer reaches that row, and PiP stays as it was.
    await clickNavigation(page, { selector: '.nav-menu [data-place="artifacts"]' });
    await see(`${STORE}.store.state.sheet?.type === 'artifacts'`, "the session artifacts drawer");
    await floating("PiP still floating");
    await page.evaluate(`${PIP}.closePip()`);
});

test("A saved All artifacts pin renders nothing and logs no error", real, async () => {
    const after = page.logSeq;

    await page.evaluate(
        `(await import('/theme.js')).setPrefs({ railPins: ['core:all-artifacts'] })`,
    );

    try {
        await fresh("floating");
        await see(`document.querySelector('.desktop-rail [data-nav="tools"]')`, "the desktop rail");
        assert.deepEqual(await inPage(`(await import('/theme.js')).railPins()`), [
            "core:all-artifacts",
        ]);
        assert.equal(
            await inPage(`Boolean(document.querySelector('.desktop-rail .rail-pins'))`),
            false,
        );
        assert.deepEqual(
            page.logs(after).filter((entry) => entry.level === "error"),
            [],
        );
    } finally {
        await page.evaluate(`(await import('/theme.js')).setPrefs({ railPins: [] })`);
    }
});
