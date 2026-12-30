// This server's name in a real browser (`web/store.js` `serverTitle`, `web/sheets/computers.js` `ServerName`): not
// named, it shows as This server; who is in charge names it with the Name row in Settings, and every open tab shows
// the name with no reload, in the sheet, in the Manage right, and in the browser tab's title. An empty answer takes the
// name away, and a linked computer's name is refused.
import { newIdentity } from "../src/server/runner-link/secure-link.ts";
import {
    addPerson,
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
import { after, afterEach, before, test } from "node:test";
import { THIS_SERVER } from "../src/server/access.ts";
import { Browsers } from "../src/server/browser.ts";
import { findBrowser } from "../src/server/browser/discovery.ts";
import type { BrowserPage } from "../src/server/browser/page.ts";
import { VIEWPORTS } from "../src/server/browser/viewport.ts";
import type { User } from "../src/server/config.ts";
import { createHandler } from "../src/server/http.ts";

const chromium = findBrowser();
const real = {
    skip: chromium === undefined ? "no Chromium-based browser on this machine" : false,
} as const;
const DESKTOP = VIEWPORTS.desktop;
const NAME = "Opti two";
const NOT_NAMED = "Not named. It shows as This server.";

let app: App;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base = "";
/** Chosen for this server and for Laptop, with no rights there. */
let guest: { user: User; token: string };
/** The linked computer named Laptop. */
let laptop = "";

const inPage = async <T>(script: string): Promise<T> =>
    JSON.parse(await page.evaluate(script)) as T;

before(async () => {
    if (chromium === undefined) {
        return;
    }

    app = await openApp(scriptedModel(), undefined, undefined, undefined, {
        checkTools: async () => ({
            git: true,
            gh: true,
            github: false,
        }),
    });
    laptop = app.config.addRunner("Laptop", owner(app).id, newIdentity().publicKey).id;
    guest = await addPerson(app, "Gina", "guest");
    await app.accessChanges.choosePerson(laptop, guest.user.id, true);
    server = createServer(
        createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }),
    );
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    browsers = new Browsers({
        dataDir: mkdtempSync(join(root, "server-name-ui-")),
        load: async () => undefined,
        save: () => {},
    });
    page = await browsers.open(1);
    await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
});

// Each test starts with a server nobody named.
afterEach(() => {
    if (app !== undefined) {
        app.nameServer(owner(app), null);
    }
});

after(async () => {
    await browsers?.closeAll({ final: true });
    server?.closeAllConnections();
    server?.close();
    await app?.close();
    cleanUp();
});

/** Load the app at `path`, with no sheet open. */
async function load(path = "/"): Promise<void> {
    await page.setViewport(DESKTOP);
    await page.navigate(`${base}${path}`);
    await until(
        async () =>
            await inPage<boolean>(
                `return JSON.stringify(document.querySelector('[data-part="app"]') !== null)`,
            ),
        "the app",
        20_000,
    );
}

/** Open the Access sheet at `view` from the store, and wait for its list. */
async function openAt(
    view: "person" | "computer" | "settings",
    extra: Record<string, string> = {},
): Promise<void> {
    await inPage(`
        const { openSheet } = await import("/store.js");

        openSheet({ type: "access", view: ${JSON.stringify(view)}, ...${JSON.stringify(extra)} });

        return JSON.stringify(true);
    `);
    await until(
        async () =>
            await inPage<boolean>(
                `return JSON.stringify(document.querySelector(".access-sheet .pages-item") !== null)`,
            ),
        `the Access sheet at ${view}`,
    );
}

/** This server's page in Settings, as it shows: its Name row, its head, its row in the list, and the tab's title. */
type Shown = {
    name: string | null;
    head: string | null;
    list: string[];
    title: string;
};

const shown = () =>
    inPage<Shown>(`
        const row = document.querySelector('.pages-detail [data-part="server-name"]');

        return JSON.stringify({
            name: row?.querySelector(".muted")?.textContent.trim() ?? null,
            head: document.querySelector(".pages-detail .sheet-page-title")?.textContent.trim() ?? null,
            list: [...document.querySelectorAll(".access-sheet .pages-item-title")].map((each) => each.textContent.trim()),
            title: document.title,
        });
    `);

/** Open This server's page in Settings, and wait for its Name row. */
async function serverSettings(): Promise<void> {
    await openAt("settings", { computer: THIS_SERVER });
    await until(async () => (await shown()).name !== null, "the Name row");
}

/** Answer the Name row's question with `answer`; resolves to what it asked, and the value it offered. */
const rename = (answer: string) =>
    inPage<[string, string]>(`
        let asked = null;
        const original = window.prompt;

        window.prompt = (text, value) => {
            asked = [text, value];

            return ${JSON.stringify(answer)};
        };

        try {
            document.querySelector('.pages-detail [data-part="server-name"] button').click();
        } finally {
            window.prompt = original;
        }

        return JSON.stringify(asked);
    `);

/** Wait until the page shows `name` in each place, or This server when it is null. */
async function showsName(name: string | null): Promise<void> {
    const expected: Shown = {
        name: name ?? NOT_NAMED,
        head: name ?? "This server",
        list: [],
        title: name === null ? "Pi Pocket" : `${name} · Pi Pocket`,
    };

    await until(
        async () => {
            const now = await shown();

            return (
                now.name === expected.name &&
                now.head === expected.head &&
                now.list.includes(name ?? "This server") &&
                now.title === expected.title
            );
        },
        `the page with ${name ?? "no name"}`,
    );

    const now = await shown();

    assert.equal(now.name, expected.name);
    assert.equal(now.head, expected.head);
    assert.ok(now.list.includes(name ?? "This server"), now.list.join(", "));
    assert.equal(
        now.list.includes(name === null ? NAME : "This server"),
        false,
        "the old name is gone from the list",
    );
    assert.equal(now.title, expected.title);
}

test(
    "not named: the tab says Pi Pocket, Access says This server, and the Name row says it is not named",
    real,
    async () => {
        await load();
        assert.equal(await inPage<string>(`return JSON.stringify(document.title)`), "Pi Pocket");
        await openAt("computer", { computer: THIS_SERVER });
        assert.ok(
            (
                await inPage<string[]>(
                    `return JSON.stringify([...document.querySelectorAll(".access-sheet .pages-item-title")].map((each) => each.textContent.trim()))`,
                )
            ).includes("This server"),
            "the computer's row in Access",
        );
        await serverSettings();
        await showsName(null);
    },
);

test(
    "the owner names it with the Name row: every place shows it at once, and the tab's title with a session open",
    real,
    async () => {
        await load();
        await serverSettings();
        assert.deepEqual(await rename(NAME), [
            "Name of this server, up to 60 characters; empty for no name",
            "",
        ]);
        await showsName(NAME);
        assert.equal(app.config.serverName, NAME);

        // The question offers the name it has now.
        assert.deepEqual((await rename(NAME))[1], NAME);

        const session = await newSession(app);

        await load(`/s/${session}`);

        const expected = `${app.sessionMeta(session)?.title ?? "New session"} · ${NAME}`;

        await until(
            async () =>
                (await inPage<string>(`return JSON.stringify(document.title)`)) === expected,
            "the session's tab title with the name",
        );
        assert.equal(await inPage<string>(`return JSON.stringify(document.title)`), expected);
    },
);

test("a second person's open tab gets the name with no reload", real, async () => {
    const owners = page;
    const theirs = new Browsers({
        dataDir: mkdtempSync(join(root, "server-name-guest-")),
        load: async () => undefined,
        save: () => {},
    });

    try {
        page = await theirs.open(1);
        await page.navigate(`${base}/login?token=${encodeURIComponent(guest.token)}`);
        await load();

        const ginas = page;
        const facts = () =>
            inPage<[string, string]>(`
                const { serverTitle } = await import("/store.js");

                return JSON.stringify([serverTitle(), document.title]);
            `);

        assert.deepEqual(await facts(), ["This server", "Pi Pocket"]);

        // The owner names it in their own tab; Gina's tab stays open, and is not loaded again.
        page = owners;
        await load();
        await serverSettings();
        await rename(NAME);
        await showsName(NAME);

        page = ginas;
        await until(async () => (await facts())[0] === NAME, "the name in Gina's tab");
        assert.deepEqual(await facts(), [NAME, `${NAME} · Pi Pocket`]);

        // And taken away again: This server, in her tab too.
        page = owners;
        await rename("");
        await showsName(null);
        page = ginas;
        await until(async () => (await facts())[0] === "This server", "no name in Gina's tab");
        assert.deepEqual(await facts(), ["This server", "Pi Pocket"]);
    } finally {
        page = owners;
        await theirs.closeAll({ final: true });
    }
});

test("an empty answer takes the name away: This server again in every place", real, async () => {
    app.nameServer(owner(app), NAME);
    await load();
    await serverSettings();
    await showsName(NAME);
    assert.deepEqual(await rename(""), [
        "Name of this server, up to 60 characters; empty for no name",
        NAME,
    ]);
    await showsName(null);
    assert.equal(app.config.serverName, undefined);
});

test(
    "a linked computer's name is refused: the refusal shows, and the Name row keeps the old value",
    real,
    async () => {
        app.nameServer(owner(app), NAME);
        await load();
        await serverSettings();
        await showsName(NAME);
        await rename("Laptop");

        const refusal = "A computer named Laptop is already linked. Choose another name.";

        await until(
            async () =>
                await inPage<boolean>(
                    `return JSON.stringify([...document.querySelectorAll('[data-part="notices"] .notice.error')].some((each) => each.textContent.includes(${JSON.stringify(refusal)})))`,
                ),
            "the refusal",
        );
        await showsName(NAME);
        assert.equal(app.config.serverName, NAME);
    },
);

/** The Manage right of Gina on `computer`, on her page in People: its label, and the text of the whole page. */
async function manageRight(computer: string): Promise<{ label: string | null; text: string }> {
    const at = `.pages-detail [data-part="person-rules"] [data-part="computer"][data-computer="${computer}"] [data-right="manages"]`;

    await until(
        async () =>
            await inPage<boolean>(
                `return JSON.stringify(document.querySelector(${JSON.stringify(at)}) !== null)`,
            ),
        `the Manage right on ${computer}`,
    );

    return inPage(`
        return JSON.stringify({
            label: document.querySelector(${JSON.stringify(at + " .grow > .small")})?.textContent.trim() ?? null,
            text: document.querySelector(".pages-detail").textContent,
        });
    `);
}

test(
    "the Manage right on a person's page names its computer: this server, its name, or the linked computer's",
    real,
    async () => {
        await load();
        await openAt("person", { person: guest.user.id, part: "rules" });

        const unnamed = await manageRight(THIS_SERVER);

        assert.equal(unnamed.label, "Manage this server");
        assert.equal((await manageRight(laptop)).label, "Manage Laptop");
        assert.doesNotMatch(unnamed.text, /\{computer\}|\{name\}/);

        // Named while the page is open: the label follows with no reload.
        app.nameServer(owner(app), NAME);
        await until(
            async () => (await manageRight(THIS_SERVER)).label === `Manage ${NAME}`,
            "the label with the name",
        );

        const named = await manageRight(THIS_SERVER);

        assert.equal(named.label, `Manage ${NAME}`);
        assert.equal((await manageRight(laptop)).label, "Manage Laptop");
        assert.doesNotMatch(named.text, /\{computer\}|\{name\}/);
    },
);

test("the server's Settings page says Tools on its name", real, async () => {
    app.nameServer(owner(app), NAME);
    await load();
    await serverSettings();
    await until(
        async () =>
            await inPage<boolean>(
                `return JSON.stringify([...document.querySelectorAll(".pages-detail .group-title")].some((each) => each.textContent.trim() === ${JSON.stringify(`Tools on ${NAME}`)}))`,
            ),
        `Tools on ${NAME}`,
    );
});

/** The top bar's line under the title, as it shows: the folder, then where the session runs. */
const topbarSub = () =>
    inPage<string>(
        `return JSON.stringify(document.querySelector('[data-part="topbar-sub"]')?.textContent.replace(/\\s+/g, " ").trim() ?? "")`,
    );

test(
    "a session's top bar says on the server's name under its title once it is named, and nothing while it is not",
    real,
    async () => {
        const session = await newSession(app);

        await load(`/s/${session}`);
        await until(async () => (await topbarSub()) !== "", "the line under the session's title");
        assert.doesNotMatch(await topbarSub(), / on /);

        // Named while the session is open: its top bar follows with no reload.
        app.nameServer(owner(app), NAME);
        await until(
            async () => (await topbarSub()).endsWith(`on ${NAME}`),
            "on the name in the top bar",
        );
        assert.match(
            await inPage<string>(
                `return JSON.stringify(document.querySelector('[data-part="topbar"] .title-open').getAttribute("aria-label"))`,
            ),
            new RegExp(` on ${NAME}: session menu$`),
        );

        // Taken away: nothing again.
        app.nameServer(owner(app), null);
        await until(async () => !(await topbarSub()).includes(" on "), "no name in the top bar");
    },
);
