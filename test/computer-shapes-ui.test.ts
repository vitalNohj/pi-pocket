// A computer's shape in a real browser (`web/sheets/computers.js` `ComputerShape`, `web/state-mark.js`): the Shape card
// in a computer's settings shows the shape it has, in each state of a session, beside every shape there is. A look at
// one (the pointer, or the keyboard's focus) shows it before it is chosen; a tap, or Enter, saves it. Every session of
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

// Each test starts with the default settings.
afterEach(() => {
    if (app !== undefined) {
        app.config.setComputerShape(THIS_SERVER, null);
        app.config.setComputerShape(laptop, null);
        app.config.setStopAsking(THIS_SERVER, false);
        app.config.setStopAsking(laptop, false);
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

const openSettings = (computer: string) =>
    inPage(`
        const { openSheet } = await import("/store.js");

        openSheet({ type: "access", view: "settings", computer: ${JSON.stringify(computer)} });

        return JSON.stringify(true);
    `);

/** Open `computer`'s page in the Access sheet's Settings, and wait for its Shape row. */
async function settings(computer: string): Promise<void> {
    const name = computer === THIS_SERVER ? "This server" : "Laptop";

    await openSettings(computer);
    await until(
        () =>
            inPage<boolean>(`
            const detail = document.querySelector(".pages-detail");

            return JSON.stringify(detail?.querySelector(".sheet-page-title")?.textContent === ${JSON.stringify(name)} && detail.querySelector('[data-part="computer-shape"]') !== null);
        `),
        `${name}'s Shape card`,
    );
}

/** The Shape card as it shows: the shape on its preview side, and every shape there is to choose. */
type Row = {
    /** The name on the preview, and the line under it. */
    name: string | null;
    note: string | null;
    /** The shape of the large mark. */
    mark: string | null;
    /** The session states the preview draws the shape in: the words, the mark's shape, and its state class. */
    states: [string, string, string][];
    options: {
        id: string;
        name: string;
        checked: boolean;
        tab: number;
        top: number;
        width: number;
        height: number;
    }[];
    /** The shape whose button has the keyboard's focus. */
    focus: string | null;
};

const row = () =>
    inPage<Row>(`
        const card = document.querySelector('.pages-detail [data-part="computer-shape"]');

        return JSON.stringify({
            name: card?.querySelector(".shape-name")?.textContent.trim() ?? null,
            note: card?.querySelector('[data-part="shape-note"]')?.textContent.trim() ?? null,
            mark: card?.querySelector(".shape-tile .state-mark")?.dataset.computerShape ?? null,
            states: [...(card?.querySelectorAll(".shape-state") ?? [])].map((each) => {
                const mark = each.querySelector(".state-mark");

                return [
                    each.textContent.trim(),
                    mark.dataset.computerShape,
                    ["fresh", "seen", "working", "waiting", "failed"].find((state) => mark.classList.contains(state)),
                ];
            }),
            // Its layout size and place, not its box on the screen: the sheet grows as it opens, and a box read then
            // is a little small.
            options: [...document.querySelectorAll(".pages-detail .shape-option")].map((each) => ({
                id: each.dataset.shape,
                name: each.getAttribute("aria-label"),
                checked: each.getAttribute("aria-checked") === "true",
                tab: each.tabIndex,
                top: each.offsetTop,
                width: each.offsetWidth,
                height: each.offsetHeight,
            })),
            focus: document.activeElement?.closest(".shape-option")?.dataset.shape ?? null,
        });
    `);

/** The shapes chosen, as the card marks them: one. */
const checked = async () =>
    (await row()).options.filter((each) => each.checked).map((each) => each.id);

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
    "the Shape card shows the shape a computer has in each state, and every shape with that one chosen",
    real,
    async () => {
        await load();
        assert.equal(await marked(), "circle");
        await settings(THIS_SERVER);

        const shown = await row();

        assert.equal(shown.name, "Circle");
        assert.equal(shown.note, "This computer's shape");
        assert.equal(shown.mark, "circle");
        assert.deepEqual(shown.states, [
            ["Not read", "circle", "fresh"],
            ["Read", "circle", "seen"],
            ["Working", "circle", "working"],
            ["Waiting", "circle", "waiting"],
            ["Failed", "circle", "failed"],
        ]);
        // Every shape is there at once, by its name, with no step to open them.
        assert.deepEqual(
            shown.options.map((each) => [each.id, each.name]),
            COMPUTER_SHAPES.map((each) => [each.id, each.name]),
        );
        assert.deepEqual(await checked(), ["circle"]);
        // One stop for Tab: the chosen shape. The arrow keys reach the others.
        assert.deepEqual(
            shown.options.filter((each) => each.tab === 0).map((each) => each.id),
            ["circle"],
        );

        // Each is a button a finger can hit, and they fill whole rows.
        for (const each of shown.options) {
            assert.ok(
                each.width >= 44 && each.height >= 44,
                `${each.id}: ${each.width} × ${each.height}`,
            );
        }

        const rows = new Map<number, number>();

        for (const each of shown.options) {
            rows.set(each.top, (rows.get(each.top) ?? 0) + 1);
        }

        assert.deepEqual([...rows.values()], [10, 10]);
    },
);

test(
    "a mark drawn without a shape gets the shape nobody had to choose: the circle",
    real,
    async () => {
        await load();

        // As an extension or an older page draws one: the class alone, no `data-computer-shape`.
        const sizes = await inPage<{ bare: string[]; circle: string[]; square: string[] }>(`
        const size = (shape) => {
            const mark = document.createElement("span");

            mark.className = "state-mark";

            if (shape !== null) {
                mark.dataset.computerShape = shape;
            }

            document.body.append(mark);

            const style = getComputedStyle(mark);
            const read = [style.width, style.height, style.maskImage || style.webkitMaskImage];

            mark.remove();

            return read;
        };

        return JSON.stringify({ bare: size(null), circle: size("circle"), square: size("square") });
    `);

        assert.deepEqual(sizes.bare, sizes.circle);
        assert.deepEqual(sizes.bare.slice(0, 2), ["10px", "10px"]);
        assert.notDeepEqual(sizes.bare, sizes.square);
    },
);

test("a look at a shape shows it before it is chosen, and changes nothing", real, async () => {
    await load();
    await settings(THIS_SERVER);

    // The pointer over the star: the preview is the star, in every state, and says it is not chosen.
    await page.hover({ selector: '.pages-detail .shape-option[data-shape="star"]' });
    await until(async () => (await row()).name === "Star", "the star on the preview");

    const looked = await row();

    assert.equal(looked.note, "Not chosen yet");
    assert.equal(looked.mark, "star");
    assert.deepEqual(
        looked.states.map(([, shape]) => shape),
        ["star", "star", "star", "star", "star"],
    );
    assert.deepEqual(await checked(), ["circle"], "the circle is still the chosen one");
    assert.equal(app.config.computerShape(THIS_SERVER), "circle");
    assert.equal(await marked(), "circle", "the session's mark did not change");

    // The pointer away: the computer's own shape again.
    await page.hover({ selector: ".pages-detail .shape-name" });
    await until(async () => (await row()).name === "Circle", "the circle again");
    assert.equal((await row()).note, "This computer's shape");
});

test(
    "the arrow keys move through the shapes row by row, and Enter chooses the one in focus",
    real,
    async () => {
        await load();
        await settings(THIS_SERVER);
        await inPage(`
            document.querySelector('.pages-detail .shape-option[aria-checked="true"]').focus();

            return JSON.stringify(true);
        `);

        const focused = async (key: string, id: string) => {
            await page.press(key);
            await until(async () => (await row()).focus === id, `${key} to reach ${id}`);
            assert.equal((await row()).name, COMPUTER_SHAPES.find((each) => each.id === id)!.name);
        };

        await focused("ArrowRight", COMPUTER_SHAPES[1]!.id);
        assert.equal((await row()).note, "Not chosen yet");
        // Down a row: ten shapes on.
        await focused("ArrowDown", COMPUTER_SHAPES[11]!.id);
        await focused("ArrowLeft", COMPUTER_SHAPES[10]!.id);
        await focused("ArrowUp", COMPUTER_SHAPES[0]!.id);
        await focused("End", COMPUTER_SHAPES.at(-1)!.id);
        await focused("Home", COMPUTER_SHAPES[0]!.id);
        assert.equal(app.config.computerShape(THIS_SERVER), "circle", "moving chooses nothing");

        await focused("ArrowRight", "square");
        await page.press("Enter");
        await until(
            async () => app.config.computerShape(THIS_SERVER) === "square",
            "Enter to save the square",
        );
        await until(async () => (await marked()) === "square", "the session's mark");
        assert.deepEqual(await checked(), ["square"]);
        assert.equal((await row()).note, "This computer's shape");
    },
);

test(
    "a tap on a shape saves it: the card, the session's mark behind the sheet, and the server follow at once",
    real,
    async () => {
        await load();
        await settings(THIS_SERVER);
        await press('.shape-option[data-shape="star"]');
        await until(async () => (await row()).mark === "star", "the card with the star");

        const chosen = await row();

        assert.equal(chosen.name, "Star");
        assert.equal(chosen.note, "This computer's shape");
        assert.deepEqual(await checked(), ["star"]);
        assert.deepEqual(
            chosen.options.filter((each) => each.tab === 0).map((each) => each.id),
            ["star"],
        );
        assert.equal(app.config.computerShape(THIS_SERVER), "star");
        await until(async () => (await marked()) === "star", "the session's mark, with no reload");

        // The circle again: the default of its kind is kept as no choice.
        await press('.shape-option[data-shape="circle"]');
        await until(async () => (await row()).mark === "circle", "the card with the circle");
        assert.equal(app.config.server.shape, undefined);
        await until(async () => (await marked()) === "circle", "the session's mark");

        // After a reload the page draws what the server kept.
        await press('.shape-option[data-shape="hexagon"]');
        await until(async () => (await marked()) === "hexagon", "the hexagon");
        await load();
        assert.equal(await marked(), "hexagon");
    },
);

test("a save the server refuses shows the saved shape again, with the reason", real, async () => {
    await load();
    await settings(THIS_SERVER);
    // The next save is refused, as it is for someone who stopped being in charge while the sheet was open.
    await inPage(`
            const send = window.fetch;

            window.fetch = (url, options) => {
                if (String(url).includes("/settings") && options?.method === "POST") {
                    window.fetch = send;

                    return Promise.resolve(
                        new Response(JSON.stringify({ error: "Only who is in charge can change this." }), {
                            status: 403,
                            headers: { "content-type": "application/json" },
                        }),
                    );
                }

                return send(url, options);
            };

            return JSON.stringify(true);
        `);
    await press('.shape-option[data-shape="star"]');
    await until(
        async () =>
            await inPage<boolean>(
                `return JSON.stringify(document.body.textContent.includes("Only who is in charge can change this."))`,
            ),
        "the reason",
    );
    await until(async () => (await checked())[0] === "circle", "the circle chosen again");
    assert.equal(app.config.computerShape(THIS_SERVER), "circle");
    assert.equal(await marked(), "circle");

    // The next tap goes through.
    await press('.shape-option[data-shape="star"]');
    await until(async () => app.config.computerShape(THIS_SERVER) === "star", "the star saved");
    assert.deepEqual(await checked(), ["star"]);
});

test(
    "a linked computer has its own shape: the triangle until someone chooses, and another computer's sessions keep theirs",
    real,
    async () => {
        await load();
        await settings(laptop);
        assert.equal((await row()).name, "Triangle");
        assert.deepEqual(await checked(), ["triangle"]);
        await press('.shape-option[data-shape="diamond"]');
        // The card shows the tap before the settings request saves it.
        await until(
            async () =>
                app.config.computerShape(laptop) === "diamond" && (await row()).mark === "diamond",
            "the card with the saved diamond",
        );
        assert.equal(app.config.computerShape(laptop), "diamond");
        assert.equal(app.config.computerShape(THIS_SERVER), "circle");
        assert.equal(await marked(), "circle", "this server's session is not the laptop's");

        // The same shape as another computer has is allowed.
        await press('.shape-option[data-shape="circle"]');
        await until(
            async () =>
                app.config.computerShape(laptop) === "circle" && (await row()).mark === "circle",
            "the card with the saved circle",
        );
        assert.equal(app.config.computerShape(laptop), "circle");
    },
);

const stopAsking = '[role="switch"][aria-label="Stop asking on new sessions"]';
const stopState = () =>
    inPage<string | null>(`
        const toggle = document.querySelector(${JSON.stringify(`.pages-detail ${stopAsking}`)});

        return JSON.stringify(toggle?.getAttribute("aria-checked") ?? null);
    `);

test(
    "the Stop asking switch saves on and off for each computer in its Settings",
    real,
    async () => {
        await load();

        for (const [computer, other] of [
            [THIS_SERVER, laptop],
            [laptop, THIS_SERVER],
        ] as const) {
            await settings(computer);
            assert.equal(await stopState(), "false");
            const note = await inPage<string>(`
            const toggle = document.querySelector(${JSON.stringify(`.pages-detail ${stopAsking}`)});

            return JSON.stringify(toggle.closest(".setting").querySelector(".muted").textContent.trim());
        `);

            assert.equal(
                note,
                "New sessions in folders given to someone start without their code. Their sessions still lock after their approval time.",
            );
            await press(stopAsking);
            await until(
                async () => (await stopState()) === "true",
                `the switch on ${computer} to turn on`,
            );
            assert.equal(app.config.computer(computer)?.stopAsking, true);
            assert.equal(app.config.computer(other)?.stopAsking, undefined);
            await load();
            await settings(computer);
            assert.equal(await stopState(), "true", "still on after a reload");
            await press(stopAsking);
            await until(async () => (await stopState()) === "false", "the switch to turn off");
            assert.equal(app.config.computer(computer)?.stopAsking, undefined);
        }
    },
);

test("a guest can use the Stop asking switch only when in charge", real, async () => {
    const owners = page;
    const theirs = new Browsers({
        dataDir: mkdtempSync(join(root, "stop-asking-guest-")),
        load: async () => undefined,
        save: () => {},
    });

    try {
        page = await theirs.open(1);
        await page.navigate(`${base}/login?token=${encodeURIComponent(guest.token)}`);
        await load();
        await openSettings(THIS_SERVER);
        await until(
            () =>
                inPage<boolean>(`
                const title = document.querySelector(".pages-detail .sheet-page-title");

                return JSON.stringify(title?.textContent === "Notifications");
            `),
            "the guest's Settings page",
        );
        assert.equal(await stopState(), null);

        app.config.setComputerRight(THIS_SERVER, guest.user.id, "manages", true);
        app.accessChanged();
        await load();
        await settings(THIS_SERVER);
        assert.equal(await stopState(), "false");
        await press(stopAsking);
        await until(async () => (await stopState()) === "true", "the manager's switch to turn on");
        assert.equal(app.config.server.stopAsking, true);
    } finally {
        app.config.setComputerRight(THIS_SERVER, guest.user.id, "manages", false);
        page = owners;
        await theirs.closeAll({ final: true });
    }
});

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

        assert.equal(await marked(), "circle");

        // The owner chooses in their own tab; Gina's tab stays open, and is not loaded again.
        page = owners;
        await load();
        await settings(THIS_SERVER);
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

        const fit = await inPage<{ page: number; view: number; right: number; small: string[] }>(`
        const options = [...document.querySelectorAll(".pages-detail .shape-option")];

        return JSON.stringify({
            page: document.documentElement.scrollWidth,
            view: innerWidth,
            right: Math.max(...options.map((each) => each.getBoundingClientRect().right)),
            small: options
                .filter((each) => each.offsetWidth < 44 || each.offsetHeight < 44)
                .map((each) => each.dataset.shape),
        });
    `);

        assert.ok(fit.page <= fit.view, "no sideways scroll");
        assert.ok(fit.right <= fit.view, "every shape is inside the screen");
        assert.deepEqual(fit.small, []);

        // Whole rows there too: five in each.
        const rows = new Map<number, number>();

        for (const each of (await row()).options) {
            rows.set(each.top, (rows.get(each.top) ?? 0) + 1);
        }

        assert.deepEqual([...rows.values()], [5, 5, 5, 5]);
    },
);
