import {
    addPerson,
    type App,
    approveSession,
    cleanUp,
    loopback,
    newSession,
    openApp,
    owner,
    root,
    scriptedModel,
    until,
} from "./helpers.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, test, type TestContext } from "node:test";
import type { ConversationId } from "@earendil-works/pi-durable";
import { THIS_SERVER } from "../src/server/access.ts";
import { Browsers } from "../src/server/browser.ts";
import { findBrowser } from "../src/server/browser/discovery.ts";
import type { BrowserPage } from "../src/server/browser/page.ts";
import { createHandler } from "../src/server/http.ts";

const chromium = findBrowser();
const real = { skip: chromium === undefined ? "no Chromium-based browser" : false } as const;
const file = "lost-session-file.txt";
const text = "Lost session diff marker";
const changes = ".changes-button";
const people = ".people-button";
const select = (selector: string) => `document.querySelector(${JSON.stringify(selector)})`;
const check = async (page: BrowserPage, expression: string) =>
    (await page.evaluate(expression)) === "true";
let app: App, server: Server, base: string, other: ConversationId;

before(async () => {
    if (chromium === undefined) {
        return;
    }

    app = await openApp(scriptedModel());
    other = await newSession(app);
    const listen = { host: loopback, port: 0 };

    server = createServer(createHandler({ app, listen, restart() {} }));
    await new Promise<void>((resolve) => server.listen(0, listen.host, resolve));
    base = `http://${listen.host}:${(server.address() as AddressInfo).port}`;
});

after(async () => {
    server?.close();
    server?.closeAllConnections();
    await app?.close();
    cleanUp();
});

/** The owner and the guest have separate profiles so each keeps their own sign-in. */
async function tab(t: TestContext, token: string, id: ConversationId) {
    const browsers = new Browsers({
        dataDir: mkdtempSync(join(root, "lost-ui-")),
        load: async () => undefined,
        save() {},
    });

    t.after(() => browsers.closeAll({ final: true }));
    const page = await browsers.open(1);

    await page.setViewport({ width: 1280, height: 850, scale: 1, mobile: false });
    await page.navigate(`${base}/login?token=${encodeURIComponent(token)}&next=/s/${id}`);

    return page;
}

async function click(page: BrowserPage, selector: string) {
    await until(() => check(page, `!!${select(selector)}`), selector);
    await page.evaluate(`${select(selector)}.click()`);
}

const tree = (id: ConversationId) => `sessionStorage.getItem("pocket.filesTree.${id}")`;
const opened = (id: ConversationId) => `sessionStorage.getItem("pocket.filesOpenFile.${id}")`;
/** How many files of the open session's folder the tab keeps for @ mentions. */
// `page.evaluate` runs as a console line: it waits for a top-level `await`, not for a promise that is the result.
const mentions = `(await import("/files.js")).suggestFiles("").items.length`;
const notFound = (page: BrowserPage) =>
    until(
        () => check(page, `${select(".topbar .title-main")}?.textContent === "Not found"`),
        "Not found in the guest's session tab",
    );

/**
 * The owner and a guest, each in a tab on a session in a folder with one changed file. The guest is invited to that
 * session and `other` only. With `also`, the guest is chosen for this server instead, with no folder given, and that
 * session and `also` are shared with them one at a time: taking one back changes their list and not their rights.
 */
async function shared(t: TestContext, also?: ConversationId) {
    const cwd = mkdtempSync(join(root, "lost-repo-"));

    execFileSync("git", ["init", "-q", cwd]);
    writeFileSync(join(cwd, file), `${text}\n`);
    const id = await newSession(app, cwd);
    let guest;

    if (also === undefined) {
        guest = await addPerson(app, "Guest", "guest", [String(id), String(other)]);
    } else {
        guest = app.config.addUser("Guest", "guest");
        app.config.setUsers(THIS_SERVER, [...(app.config.server.users ?? []), guest.user.id]);
        app.config.updateUser(guest.user.id, { approvalDays: 0 });
        app.accessChanged();

        for (const each of [id, also]) {
            await app.commands.shareSession(each, owner(app), [guest.user.id]);
            approveSession(app, each, guest.user);
        }
    }

    const [, page] = await Promise.all([
        tab(t, app.config.ownerToken, id),
        tab(t, guest.token, id),
    ]);

    await until(() => check(page, `!!${select(changes)}`), "the Changes chip");
    await until(
        () =>
            check(
                page,
                `${select(people)}?.getAttribute("aria-label") === ${JSON.stringify(`Chat with ${owner(app).name}`)}`,
            ),
        "the owner in the people button",
    );

    return { cwd, id, guest, page };
}

/** Open the file in the Files tile, which writes both of its sessionStorage keys, and read the folder's file names. */
async function openInFiles(page: BrowserPage, id: ConversationId) {
    await click(page, changes);
    await click(page, '.files-tabs button[role="tab"]:nth-of-type(1)');
    await click(page, `.ft-row[data-path$="/${file}"]`);
    assert.ok(await check(page, `${tree(id)} !== null`), "the Files tree key was set");
    assert.ok(await check(page, `${opened(id)} !== null`), "the open-file key was set");
    await page.evaluate(`(await import("/files.js")).loadFiles(), "asked"`);
    await until(
        async () => Number(await page.evaluate(mentions)) > 0,
        "the folder's file names for @ mentions",
    );
}

for (const openChanges of [false, true]) {
    test(
        `a lost session leaves no data ${openChanges ? "with Changes open" : "with Files closed"}`,
        real,
        async (t) => {
            const { id, guest, page } = await shared(t);

            await openInFiles(page, id);

            if (openChanges) {
                await click(page, '.files-tabs button[role="tab"]:nth-of-type(2)');
                const diff = select(
                    `[aria-label="Changes"]:not([hidden]) .dr-file[data-path="${file}"]`,
                );

                await until(
                    () =>
                        check(
                            page,
                            `${diff}?.textContent.includes(${JSON.stringify(text)}) === true`,
                        ),
                    "the file name and loaded diff in Changes",
                );
            } else {
                await click(page, '.files-bar [aria-label="Close the files"]');
                await until(() => check(page, `!${select(".files-tile")}`), "Files to close");
            }

            await app.accessChanges.setAccess(owner(app), guest.user.id, {
                sessions: [String(other)],
            });
            await notFound(page);

            assert.equal(
                await check(page, `!!${select(changes)}`),
                false,
                "the Changes chip is gone",
            );
            assert.equal(
                await page.evaluate(`${select(people)}?.getAttribute("aria-label")`),
                "Chat",
                "the people button shows nobody",
            );
            assert.deepEqual(
                JSON.parse(
                    await page.evaluate(
                        `JSON.stringify({ tree: ${tree(id)}, opened: ${opened(id)} })`,
                    ),
                ),
                { tree: null, opened: null },
                "the Files tree and open-file keys are gone",
            );
            assert.equal(
                Number(await page.evaluate(mentions)),
                0,
                "the folder's file names are gone",
            );

            if (openChanges) {
                assert.equal(
                    await check(
                        page,
                        `document.body.textContent.includes(${JSON.stringify(file)})`,
                    ),
                    false,
                    "the file name is gone",
                );
                assert.equal(
                    await check(
                        page,
                        `document.body.textContent.includes(${JSON.stringify(text)})`,
                    ),
                    false,
                    "the diff text is gone",
                );
            }
        },
    );
}

test("a sheet open over a lost session closes with it", real, async (t) => {
    const { cwd, guest, page } = await shared(t);

    // With the Files tile closed, a file opens in a sheet over the session.
    await page.evaluate(
        `(await import("/ui.js")).openFile(${JSON.stringify(join(cwd, file))}), "opened"`,
    );
    await until(
        () =>
            check(
                page,
                `${select(".sheet-host")}?.textContent.includes(${JSON.stringify(text)}) === true`,
            ),
        "the file's text in a sheet",
    );

    await app.accessChanges.setAccess(owner(app), guest.user.id, { sessions: [String(other)] });
    await notFound(page);

    assert.equal(
        await page.evaluate(`JSON.stringify((await import("/store.js")).store.state.sheet)`),
        "null",
        "no sheet is open",
    );
    // A closing sheet stays drawn a moment while it slides away.
    await until(() => check(page, `!${select(".sheet-host")}`), "the sheet to leave the page");
    assert.equal(
        await check(page, `document.body.textContent.includes(${JSON.stringify(text)})`),
        false,
        "the file's text is gone",
    );
});

test("another session leaving the list keeps what the open session has", real, async (t) => {
    const second = await newSession(app);
    const { id, page } = await shared(t, second);
    const listed = `String((await import("/store.js")).store.state.sessions.some((each) => each.id === ${second}))`;
    const kept = `JSON.stringify({ tree: ${tree(id)}, opened: ${opened(id)} })`;

    await openInFiles(page, id);
    await until(() => check(page, listed), "the second session in the guest's list");
    const before = await page.evaluate(kept);

    await app.commands.shareSession(second, owner(app), []);
    await until(
        async () => !(await check(page, listed)),
        "the second session to leave the guest's list",
    );

    assert.equal(
        await page.evaluate(kept),
        before,
        "the Files tree and open-file keys of the open session stay",
    );
    assert.ok(
        Number(await page.evaluate(mentions)) > 0,
        "the open session's file names for @ mentions stay",
    );
    assert.ok(
        await check(page, `!!${select(`.ft-row[data-path$="/${file}"]`)}`),
        "the Files tree still shows the file",
    );
    assert.ok(await check(page, `!!${select(changes)}`), "the Changes chip stays");
});
