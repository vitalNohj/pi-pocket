// The ways to Memory: the session menu's first page, App settings, Tools (and its pin on the rail), and the launcher.
// With a session open it opens for that session, with none for the person's own PiP.
import { cleanUp, newSession, openApp, owner, root, scriptedModel, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { after, test, type TestContext } from "node:test";
import { Browsers } from "../src/server/browser.ts";
import { findBrowser } from "../src/server/browser/discovery.ts";
import { VIEWPORTS } from "../src/server/browser/viewport.ts";
import { createHandler } from "../src/server/http.ts";

after(cleanUp);

const real = {
    skip: findBrowser() === undefined ? "no Chromium-based browser on this machine" : false,
};

const STORE = `(await import("/store.js"))`;
/** Where each row is: the sheet that has it, and the title of its group. */
const PLACES = {
    session: { sheet: { type: "menu" }, group: "This session" },
    settings: { sheet: { type: "menu", section: "settings" }, group: "Preferences" },
    tools: { sheet: { type: "tools" }, group: "Application" },
} as const;

type Place = keyof typeof PLACES;

async function openPocket(t: TestContext) {
    const data = mkdtempSync(join(root, "data-"));

    // An extension with a page, off until a test turns it on.
    mkdirSync(join(data, "extensions"), { recursive: true });
    writeFileSync(
        join(data, "extensions", "covering.ts"),
        `/** Covering: a page in the session's place. */\nexport default (_host, web) => { web.client("covering.js"); };\n`,
    );
    writeFileSync(
        join(data, "extensions", "covering.js"),
        `export default (pocket) => {
            pocket.page({ id: "page", title: "Covering", component: () => pocket.html\`<p class="covering">Here</p>\` });
            globalThis.covering = pocket;
        };`,
    );
    const app = await openApp(scriptedModel(), data);
    const server = createServer(
        createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }),
    );
    const browsers = new Browsers({
        dataDir: mkdtempSync(join(root, "memory-menu-ui-")),
        load: async () => undefined,
        save: () => {},
    });

    t.after(async () => {
        await browsers.closeAll({ final: true });
        server.closeAllConnections();
        server.close();
        await app.close();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const session = Number(await newSession(app));
    const page = await browsers.open(1);

    const inPage = async <T>(expression: string): Promise<T> =>
        JSON.parse(await page.evaluate(`return JSON.stringify(${expression})`)) as T;
    const see = (expression: string, what: string) =>
        until(() => inPage<boolean>(expression), what);

    const settle = async () => {
        await page.evaluate(`
            await Promise.all(document.getAnimations()
                .filter((animation) => animation.effect?.getComputedTiming().endTime !== Infinity)
                .map((animation) => animation.finished.catch(() => {})));
        `);
        // back.js ignores taps for 280 ms after a layer opens.
        await new Promise((resolve) => setTimeout(resolve, 350));
    };

    /** The names of the rows in the group that has, or would have, Memory; the sheet is open after it. */
    const rows = async (place: Place) => {
        const { sheet, group } = PLACES[place];

        await page.evaluate(`${STORE}.openSheet(${JSON.stringify(sheet)})`);
        const names = `[...document.querySelectorAll(".sheet-host:not(.leaving) .menu-group")]
            .filter((each) => each.querySelector(".group-title")?.textContent === "${group}")
            .flatMap((each) => [...each.querySelectorAll(".list-item")])
            .map((each) => (each.querySelector(".menu-name") ?? each.querySelector("span")).textContent.trim())`;

        await see(`${names}.length > 0`, `the ${group} rows`);

        return inPage<string[]>(names);
    };

    /** Click what `find` gives, as a person does: at its place on the screen. */
    const press = async (find: string) => {
        await settle();
        const point = await inPage<{ x: number; y: number }>(`(() => {
            const node = ${find};
            node.scrollIntoView({ block: "center" });
            const { x, y, width, height } = node.getBoundingClientRect();
            return { x: x + width / 2, y: y + height / 2 };
        })()`);

        await page.click(point);
    };

    /** Memory is open and loaded: the conversation it is for, and the parts its switch offers. Closes it. */
    const memory = async () => {
        await see(
            `document.querySelector('.sheet[aria-label="Memory"] .memory-scope') !== null`,
            "Memory, loaded",
        );
        const found = await inPage<{ id: number; scopes: string[] }>(`({
            id: ${STORE}.store.state.sheet.conversationId ?? ${STORE}.store.state.conversationId,
            scopes: [...document.querySelectorAll(".memory-scope button > .memory-scope-long")]
                .map((each) => each.textContent),
        })`);

        await close();

        return found;
    };

    const close = async () => {
        await settle();
        await page.evaluate(`${STORE}.closeSheet()`);
        await see(`document.querySelector(".sheet-host") === null`, "the sheet closed");
    };

    const openRow = async (place: Place) => {
        assert.ok((await rows(place)).includes("Memory"), `a Memory row in ${place}`);
        await press(`[...document.querySelectorAll(".sheet-host:not(.leaving) .menu-group .list-item")]
            .find((each) => (each.querySelector(".menu-name") ?? each.querySelector("span"))
                .textContent.trim() === "Memory")`);

        return memory();
    };

    const launcher = async () => {
        await page.evaluate(`${STORE}.store.set({ launcher: true })`);
        await see(`document.querySelector(".launcher input") !== null`, "the launcher");
        await page.type({ selector: ".launcher input" }, ">Memory");
        await see(
            `document.querySelector(".launcher-group .launcher-count") !== null ||
                document.querySelector(".launcher-empty") !== null`,
            "the launcher's results",
        );

        return inPage<number>(
            `[...document.querySelectorAll(".launcher-item")].filter((each) => each.id.endsWith("Memory")).length`,
        );
    };

    const go = async (viewport: typeof VIEWPORTS.mobile, path = "/") => {
        await page.setViewport(viewport);
        await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
        await page.navigate(`${base}${path}`);
        await see(
            `${STORE}.store.state.server !== null && Boolean(${STORE}.store.state.streamId) &&
                ${path === "/" ? `${STORE}.store.state.conversationId === null` : `document.querySelector(".composer") !== null`}`,
            `the app at ${path}`,
        );
    };

    return { app, page, session, see, inPage, rows, press, memory, openRow, close, launcher, go };
}

for (const [layout, viewport] of [
    ["Desktop", VIEWPORTS.desktop],
    ["Phone", VIEWPORTS.mobile],
] as const) {
    test(`${layout}: with a session open, each row opens its Memory`, real, async (t) => {
        const pocket = await openPocket(t);
        const { rows, openRow, close, session } = pocket;
        const its = { id: session, scopes: ["This project", "Everywhere", "This session"] };

        await pocket.go(viewport, `/s/${session}`);
        const names = await rows("session");

        assert.equal(names.indexOf("Memory"), names.indexOf("More session commands") - 1);
        await close();

        for (const place of ["session", "settings", "tools"] as const) {
            assert.deepEqual(await openRow(place), its, place);
        }
    });

    // Each in an app of its own: PiP is made the first time it is needed, so its id is not known yet.
    for (const place of ["settings", "tools"] as const) {
        test(`${layout}: with none open, the ${place} row opens PiP's Memory`, real, async (t) => {
            const pocket = await openPocket(t);

            await pocket.go(viewport);
            assert.equal(await pocket.inPage(`${STORE}.store.state.pip`), null, "no PiP yet");
            const opened = await pocket.openRow(place);
            const pip = Number(await pocket.app.pip.ensure(owner(pocket.app)));

            assert.deepEqual(opened, { id: pip, scopes: ["Everywhere", "PiP only"] });
            assert.equal(await pocket.inPage(`${STORE}.store.state.pipOpen`), false);
            assert.deepEqual(await pocket.openRow(place), opened, "again, with its id known");
        });
    }
}

test("With none open, the launcher and the pin on the rail open PiP's Memory", real, async (t) => {
    const { app, page, go, rows, press, close, memory, launcher, see } = await openPocket(t);
    const pinned = `document.querySelector('[data-pin="core:memory"]')`;

    await go(VIEWPORTS.desktop);
    assert.equal(await launcher(), 1, "one Memory in the launcher");
    await page.press("Enter");
    const opened = await memory();

    assert.equal(opened.id, Number(await app.pip.ensure(owner(app))));
    const names = await rows("tools");

    assert.equal(names.indexOf("Memory"), names.indexOf("Extensions") + 1);
    await press(`document.querySelector('[aria-label="Pin Memory to rail"]')`);
    await close();
    await see(`${pinned} !== null`, "the pin on the rail");
    await press(pinned);
    assert.deepEqual(await memory(), opened);
});

for (const [what, change] of [
    ["the person opened Running now", "board"],
    ["Memory was turned off", "off"],
    ["nothing changed", "none"],
] as const) {
    test(`While PiP's id comes for the launcher, ${what}`, real, async (t) => {
        const { app, page, go, launcher, see, inPage } = await openPocket(t);

        await go(VIEWPORTS.desktop);
        await page.evaluate(`
            window.realFetch = window.fetch;
            window.fetch = async (...args) => {
                const answer = await window.realFetch(...args);
                if (new URL(args[0]?.url ?? args[0], location.href).pathname === "/api/pip" && !window.held) {
                    await new Promise((resolve) => { window.held = resolve; });
                    setTimeout(() => { window.passed = true; }, 300);
                }
                return answer;
            };
        `);
        await launcher();
        await page.press("Enter");
        await see(`window.held !== undefined`, "the question for PiP's id");

        if (change === "board") {
            await page.evaluate(`(await import("/sessions.js")).toggleBoard("running")`);
            await see(`${STORE}.store.state.board === "running"`, "Running now");
        } else if (change === "off") {
            await app.setExtensionEnabled(owner(app), "memory.ts", false);
            await see(
                `!${STORE}.store.state.server.extensions.includes("pocket-memory")`,
                "Memory off",
            );
        }

        await page.evaluate(`window.held()`);
        await see(`window.passed === true`, "PiP's id");
        assert.equal(
            await inPage<string | null>(`${STORE}.store.state.sheet?.type ?? null`),
            change === "none" ? "memory" : null,
        );
    });
}

for (const cover of ["Running now", "an extension's page"] as const) {
    test(`With ${cover} over a session, Memory is PiP's, not that session's`, real, async (t) => {
        const pocket = await openPocket(t);
        const { app, page, session, go, see, inPage, rows, openRow, press, memory, close } = pocket;
        const pin = `document.querySelector('[data-pin="core:memory"]')`;

        await app.setExtensionEnabled(owner(app), "covering.ts", true);
        await go(VIEWPORTS.desktop, `/s/${session}`);
        await page.evaluate(`(await import("/theme.js")).setPrefs({ railPins: ["core:memory"] })`);

        if (cover === "Running now") {
            await page.evaluate(`(await import("/sessions.js")).toggleBoard("running")`);
            await see(`${STORE}.store.state.board === "running"`, "Running now");
        } else {
            await see(`window.covering !== undefined`, "the extension");
            await page.evaluate(`window.covering.openPage("page")`);
            await see(`document.querySelector(".covering") !== null`, "its page");
        }

        assert.equal(
            await inPage(`${STORE}.store.state.conversationId`),
            session,
            "the session is still under it",
        );
        const its = {
            id: Number(await app.pip.ensure(owner(app))),
            scopes: ["Everywhere", "PiP only"],
        };

        assert.deepEqual(await openRow("tools"), its, "tools");
        assert.deepEqual(await openRow("settings"), its, "settings");
        await press(pin);
        assert.deepEqual(await memory(), its, "the pin");
        assert.equal(await pocket.launcher(), 1);
        await page.press("Enter");
        assert.deepEqual(await memory(), its, "the launcher");

        await app.setExtensionEnabled(owner(app), "pip.ts", false);
        await see(`${STORE}.store.state.server.pip === false`, "PiP off");

        for (const place of ["tools", "settings"] as const) {
            assert.equal((await rows(place)).includes("Memory"), false, `${place}, without PiP`);
            await close();
        }

        assert.equal(await inPage(`${pin} === null`), true, "no pin without PiP");
        assert.equal(await pocket.launcher(), 0, "not in the launcher without PiP");
    });
}

test("No way to Memory without a PiP and a session, nor without its extension", real, async (t) => {
    const { app, page, session, go, rows, close, launcher, see, inPage } = await openPocket(t);

    const has = async (place: Place) => {
        const names = await rows(place);

        await close();

        return names.includes("Memory");
    };

    const inLauncher = async () => {
        const count = await launcher();

        await page.evaluate(`${STORE}.store.set({ launcher: false })`);
        await see(`document.querySelector(".launcher") === null`, "the launcher closed");

        return count > 0;
    };

    const pinned = () =>
        inPage<boolean>(`document.querySelector('[data-pin="core:memory"]') !== null`);

    await go(VIEWPORTS.desktop);
    await page.evaluate(`(await import("/theme.js")).setPrefs({ railPins: ["core:memory"] })`);
    await see(`document.querySelector('[data-pin="core:memory"]') !== null`, "the pin");

    await app.setExtensionEnabled(owner(app), "pip.ts", false);
    await see(`${STORE}.store.state.server.pip === false`, "PiP off");
    assert.deepEqual(
        [await has("settings"), await has("tools"), await inLauncher(), await pinned()],
        [false, false, false, false],
    );

    // A session is enough without PiP.
    await go(VIEWPORTS.desktop, `/s/${session}`);
    assert.deepEqual(
        [await has("session"), await has("settings"), await has("tools"), await pinned()],
        [true, true, true, true],
    );

    await app.setExtensionEnabled(owner(app), "pip.ts", true);
    await app.setExtensionEnabled(owner(app), "memory.ts", false);
    await see(
        `${STORE}.store.state.server.pip && !${STORE}.store.state.server.extensions.includes("pocket-memory")`,
        "PiP on, Memory off",
    );
    assert.deepEqual(
        [
            await has("session"),
            await has("settings"),
            await has("tools"),
            await inLauncher(),
            await pinned(),
        ],
        [false, false, false, false, false],
    );
    await go(VIEWPORTS.desktop);
    assert.deepEqual(
        [await has("settings"), await has("tools"), await inLauncher(), await pinned()],
        [false, false, false, false],
    );
});
