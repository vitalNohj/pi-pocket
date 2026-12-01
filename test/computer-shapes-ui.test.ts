// A computer's shape in a real browser (`web/sheets/computers.js` `ComputerShape`, `web/state-mark.js`): the Shape row
// in a computer's settings says the shape it has; Change opens the shapes, and a tap on one saves it. Every session of
// that computer is then marked with it, in every open tab, with no reload.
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
import type { ConversationId } from "@earendil-works/pi-durable";
import { THIS_SERVER } from "../src/server/access.ts";
import { Browsers } from "../src/server/browser.ts";
import { findBrowser } from "../src/server/browser/discovery.ts";
import type { BrowserPage } from "../src/server/browser/page.ts";
import { VIEWPORTS } from "../src/server/browser/viewport.ts";
import type { User } from "../src/server/config.ts";
import { createHandler } from "../src/server/http.ts";
import { COMPUTER_SHAPES } from "../web/computer-shapes.js";

const chromium = findBrowser();
const real = {
    skip: chromium === undefined ? "no Chromium-based browser on this machine" : false,
} as const;

let app: App;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base = "";
/** Chosen for this server, with the session shared: in charge of nothing. */
let guest: { user: User; token: string };
/** The linked computer named Laptop. */
let laptop = "";
/** A session on this server, in everyone's list. */
let session: ConversationId;

const inPage = async <T>(script: string): Promise<T> =>
    JSON.parse(await page.evaluate(script)) as T;

before(async () => {
    if (chromium === undefined) {
        return;
    }

    app = await openApp(scriptedModel(), undefined, undefined, undefined, async () => ({
        git: true,
        gh: true,
        github: false,
    }));
    laptop = app.config.addRunner("Laptop", owner(app).id, newIdentity().publicKey).id;
    // As a computer linked before shapes: nothing stored.
    app.config.setComputerShape(laptop, null);
    session = await newSession(app);
    guest = await addPerson(app, "Gina", "guest");
    await app.commands.shareSession(session, owner(app), [guest.user.id]);
    server = createServer(
        createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }),
    );
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    browsers = new Browsers({
        dataDir: mkdtempSync(join(root, "computer-shapes-ui-")),
        load: async () => undefined,
        save: () => {},
    });
    page = await browsers.open(1);
    await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
});

// Each test starts with the shapes every server had.
afterEach(() => {
    if (app !== undefined) {
        app.config.setComputerShape(THIS_SERVER, null);
        app.config.setComputerShape(laptop, null);
        app.accessChanged();
    }
});

after(async () => {
    await browsers?.closeAll({ final: true });
    server?.closeAllConnections();
    server?.close();
    await app?.close();
    cleanUp();
});

/** Load the app, with the session in its list. */
async function load(viewport = VIEWPORTS.desktop): Promise<void> {
    await page.setViewport(viewport);
    await page.navigate(`${base}/`);
    await until(
        async () =>
            await inPage<boolean>(
                `return JSON.stringify(document.querySelector('.session-row[data-id="${session}"] .state-mark') !== null)`,
            ),
        "the session list",
        20_000,
    );
}

/** Open `computer`'s page in the Access sheet's Settings, and wait for its Shape row. */
async function settings(computer: string): Promise<void> {
    await inPage(`
        const { openSheet } = await import("/store.js");

        openSheet({ type: "access", view: "settings", computer: ${JSON.stringify(computer)} });

        return JSON.stringify(true);
    `);
    await until(async () => (await row()).says !== null, "the Shape row");
}

/** The Shape row as it shows, and the shapes under it once Change opened them. */
type Row = {
    says: string | null;
    mark: string | null;
    button: string | null;
    disabled: boolean;
    options: { id: string; name: string; pressed: boolean; width: number; height: number }[];
};

const row = () =>
    inPage<Row>(`
        const row = document.querySelector('.pages-detail [data-part="computer-shape"]');
        const button = row?.querySelector("button");

        return JSON.stringify({
            says: row?.querySelector(".shape-now span:last-child")?.textContent.trim() ?? null,
            mark: row?.querySelector(".state-mark")?.dataset.computerShape ?? null,
            button: button?.textContent.trim() ?? null,
            disabled: button?.disabled === true,
            options: [...document.querySelectorAll(".pages-detail .shape-option")].map((each) => {
                const box = each.getBoundingClientRect();

                return {
                    id: each.dataset.shape,
                    name: each.textContent.trim(),
                    pressed: each.getAttribute("aria-pressed") === "true",
                    width: box.width,
                    height: box.height,
                };
            }),
        });
    `);

/** The shape the session's mark is drawn in, in the open tab's session list. */
const marked = () =>
    inPage<string | null>(
        `return JSON.stringify(document.querySelector('.session-row[data-id="${session}"] .state-mark')?.dataset.computerShape ?? null)`,
    );

const press = (selector: string) =>
    inPage(`
        document.querySelector(${JSON.stringify(`.pages-detail ${selector}`)}).click();

        return JSON.stringify(true);
    `);

test(
    "the Shape row says the shape a computer has, and Change opens all of them with that one chosen",
    real,
    async () => {
        await load();
        assert.equal(await marked(), "square");
        await settings(THIS_SERVER);

        const closed = await row();

        assert.equal(closed.says, "Square. It marks this computer's sessions.");
        assert.equal(closed.mark, "square");
        assert.equal(closed.button, "Change");
        assert.equal(closed.disabled, false);
        assert.deepEqual(closed.options, [], "the shapes are not shown until asked for");

        await press('[data-part="computer-shape"] button');
        await until(async () => (await row()).options.length > 0, "the shapes");

        const open = await row();

        assert.equal(open.button, "Done");
        assert.deepEqual(
            open.options.map((each) => [each.id, each.name]),
            COMPUTER_SHAPES.map((each) => [each.id, each.name]),
        );
        assert.deepEqual(
            open.options.filter((each) => each.pressed).map((each) => each.id),
            ["square"],
        );

        // Each is a button a finger can hit.
        for (const each of open.options) {
            assert.ok(
                each.width >= 44 && each.height >= 44,
                `${each.id}: ${each.width} × ${each.height}`,
            );
        }

        // Done closes them again, and nothing changed.
        await press('[data-part="computer-shape"] button');
        await until(async () => (await row()).options.length === 0, "the shapes closed");
        assert.equal(app.config.computerShape(THIS_SERVER), "square");
    },
);

test(
    "a tap on a shape saves it: the row, the session's mark behind the sheet, and the server follow at once",
    real,
    async () => {
        await load();
        await settings(THIS_SERVER);
        await press('[data-part="computer-shape"] button');
        await until(async () => (await row()).options.length > 0, "the shapes");
        await press('.shape-option[data-shape="star"]');
        await until(async () => (await row()).mark === "star", "the row with the star");

        const chosen = await row();

        assert.equal(chosen.says, "Star. It marks this computer's sessions.");
        assert.deepEqual(
            chosen.options.filter((each) => each.pressed).map((each) => each.id),
            ["star"],
        );
        assert.equal(app.config.computerShape(THIS_SERVER), "star");
        await until(async () => (await marked()) === "star", "the session's mark, with no reload");

        // The square again: the default of its kind is kept as no choice.
        await press('.shape-option[data-shape="square"]');
        await until(async () => (await row()).mark === "square", "the row with the square");
        assert.equal(app.config.server.shape, undefined);
        await until(async () => (await marked()) === "square", "the session's mark");

        // After a reload the page draws what the server kept.
        await press('.shape-option[data-shape="hexagon"]');
        await until(async () => (await marked()) === "hexagon", "the hexagon");
        await load();
        assert.equal(await marked(), "hexagon");
    },
);

test(
    "a linked computer has its own shape: the triangle until someone chooses, and another computer's sessions keep theirs",
    real,
    async () => {
        await load();
        await settings(laptop);
        assert.equal((await row()).says, "Triangle. It marks this computer's sessions.");
        await press('[data-part="computer-shape"] button');
        await until(async () => (await row()).options.length > 0, "the shapes");
        assert.deepEqual(
            (await row()).options.filter((each) => each.pressed).map((each) => each.id),
            ["triangle"],
        );
        await press('.shape-option[data-shape="diamond"]');
        await until(async () => (await row()).mark === "diamond", "the row with the diamond");
        assert.equal(app.config.computerShape(laptop), "diamond");
        assert.equal(app.config.computerShape(THIS_SERVER), "square");
        assert.equal(await marked(), "square", "this server's session is not the laptop's");

        // The same shape as another computer has is allowed.
        await press('.shape-option[data-shape="square"]');
        await until(async () => (await row()).mark === "square", "the row with the square");
        assert.equal(app.config.computerShape(laptop), "square");
    },
);

test("a second person's open tab draws the new shape with no reload", real, async () => {
    const owners = page;
    const theirs = new Browsers({
        dataDir: mkdtempSync(join(root, "computer-shapes-guest-")),
        load: async () => undefined,
        save: () => {},
    });

    try {
        page = await theirs.open(1);
        await page.navigate(`${base}/login?token=${encodeURIComponent(guest.token)}`);
        await load();

        const ginas = page;

        assert.equal(await marked(), "square");

        // The owner chooses in their own tab; Gina's tab stays open, and is not loaded again.
        page = owners;
        await load();
        await settings(THIS_SERVER);
        await press('[data-part="computer-shape"] button');
        await until(async () => (await row()).options.length > 0, "the shapes");
        await press('.shape-option[data-shape="drop"]');
        await until(async () => (await marked()) === "drop", "the drop in the owner's tab");

        page = ginas;
        await until(async () => (await marked()) === "drop", "the drop in Gina's tab");

        const drawn = await inPage<{ size: string[]; box: number[] }>(`
            const mark = document.querySelector('.session-row[data-id="${session}"] .state-mark');
            const style = getComputedStyle(mark);

            return JSON.stringify({
                size: [style.width, style.height],
                box: [
                    parseFloat(style.width) + parseFloat(style.marginLeft) + parseFloat(style.marginRight),
                    parseFloat(style.height) + parseFloat(style.marginTop) + parseFloat(style.marginBottom),
                ],
            });
        `);

        assert.deepEqual(drawn.size, ["9px", "12px"]);
        assert.deepEqual(drawn.box, [8, 8]);
    } finally {
        page = owners;
        await theirs.closeAll({ final: true });
    }
});

test(
    "on a phone the shapes fit the sheet, each still a button a finger can hit",
    real,
    async () => {
        await load(VIEWPORTS.mobile);
        await settings(THIS_SERVER);
        await press('[data-part="computer-shape"] button');
        await until(async () => (await row()).options.length > 0, "the shapes");

        const fit = await inPage<{ page: number; view: number; right: number; small: string[] }>(`
        const options = [...document.querySelectorAll(".pages-detail .shape-option")];

        return JSON.stringify({
            page: document.documentElement.scrollWidth,
            view: innerWidth,
            right: Math.max(...options.map((each) => each.getBoundingClientRect().right)),
            small: options
                .filter((each) => each.getBoundingClientRect().width < 44 || each.getBoundingClientRect().height < 44)
                .map((each) => each.dataset.shape),
        });
    `);

        assert.ok(fit.page <= fit.view, "no sideways scroll");
        assert.ok(fit.right <= fit.view, "every shape is inside the screen");
        assert.deepEqual(fit.small, []);
    },
);
