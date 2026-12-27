// The schedule editor's Agentic checkbox, in a real browser: it shows only while the module is on, and a schedule
// added with it ticked is agentic and marked so in the list.
import {
    type App,
    cleanUp,
    context,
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
import { ScheduleDoc } from "../src/server/docs.ts";
import { Browsers } from "../src/server/browser.ts";
import { findBrowser } from "../src/server/browser/discovery.ts";
import type { BrowserPage } from "../src/server/browser/page.ts";
import { createHandler } from "../src/server/http.ts";

const real = {
    skip: findBrowser() === undefined ? "no Chromium-based browser on this machine" : false,
} as const;
let app: App;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base = "";

const inPage = async <T>(script: string): Promise<T> =>
    JSON.parse(await page.evaluate(script)) as T;

before(async () => {
    if (real.skip) {
        return;
    }

    app = await openApp(scriptedModel());
    server = createServer(
        createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }),
    );
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    browsers = new Browsers({
        dataDir: mkdtempSync(join(root, "agentic-ui-")),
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

/** Open the session's Scheduled messages sheet. */
const OPEN_SHEET = `
    const { openSheet } = await import("/store.js");

    openSheet({ type: "schedules" });

    return JSON.stringify(true);
`;
const CHECKBOX = `return JSON.stringify(document.querySelector('[data-part="schedule-agentic"]') !== null)`;

test(
    "the Agentic checkbox shows while its module is on, and makes the schedule agentic",
    real,
    async () => {
        const id = await newSession(app);

        // On by default; off for a start, to see the box come with it.
        await app.setExtensionEnabled(owner(app), "agentic-schedules.ts", false);
        await page.navigate(`${base}/s/${id}`);
        await until(
            async () =>
                await inPage<boolean>(
                    `return JSON.stringify(document.querySelector('[data-part="composer"]') !== null)`,
                ),
            "the session to show",
            20_000,
        );

        await inPage(OPEN_SHEET);
        await until(
            async () =>
                await inPage<boolean>(
                    `return JSON.stringify(document.querySelector(".sheet .sched-quick") !== null)`,
                ),
            "the sheet",
        );
        // The tab knows the module is off: its hello came.
        await until(async () => {
            const names = await inPage<string[]>(
                `return JSON.stringify((await import("/store.js")).store.state.server?.extensions ?? [])`,
            );

            return (
                names.includes("pocket-schedules") && !names.includes("pocket-agentic-schedules")
            );
        }, "the tab to know the module is off");
        assert.equal(await inPage<boolean>(CHECKBOX), false, "no checkbox while the module is off");

        await app.setExtensionEnabled(owner(app), "agentic-schedules.ts", true);
        await until(
            async () => await inPage<boolean>(CHECKBOX),
            "the checkbox once the module is on",
        );

        await page.evaluate(`
        const box = document.querySelector('[data-part="schedule-agentic"]');

        box.click();
        const input = document.querySelector(".sheet .sched-quick");
        const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;

        set.call(input, "in 2h keep the build green");
        input.dispatchEvent(new Event("input", { bubbles: true }));
        return JSON.stringify(true);
    `);
        await until(
            async () =>
                await inPage<boolean>(
                    `return JSON.stringify(document.querySelector('[data-part="schedule-agentic"]').checked && document.querySelector(".sheet .sched-quick-add") !== null)`,
                ),
            "the ticked box and a message to add",
        );
        assert.match(
            await inPage<string>(
                `return JSON.stringify(document.querySelector(".sheet").textContent)`,
            ),
            /what the model must check and aim for/,
        );
        await page.evaluate(
            `document.querySelector(".sheet .sched-quick-add").click(); return JSON.stringify(true);`,
        );

        const items = async () =>
            Object.values((await app.harness.snapshot(ScheduleDoc, id, context))?.items ?? {});

        await until(async () => (await items()).length === 1, "the schedule");
        const [added] = await items();

        assert.equal(added?.agentic, true);
        assert.equal(added?.text, "keep the build green");
        await until(
            async () =>
                await inPage<boolean>(
                    `return JSON.stringify([...document.querySelectorAll('[data-part="schedule"] .chip')].some((chip) => chip.textContent.trim() === "agentic"))`,
                ),
            "the list to mark it agentic",
        );

        // The editor of a new schedule has the box too.
        await page.evaluate(
            `document.querySelector('.sheet [data-part="schedule-new"]').click(); return JSON.stringify(true);`,
        );
        await until(
            async () =>
                await inPage<boolean>(
                    `return JSON.stringify(document.querySelector('[data-part="schedule-editor-agentic"]') !== null)`,
                ),
            "the editor's checkbox",
        );
        await page.evaluate(`
        document.querySelector('[data-part="schedule-editor-agentic"]').click();
        const text = document.querySelector('[data-part="schedule-editor"] textarea');
        const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;

        set.call(text, "keep the docs current");
        text.dispatchEvent(new Event("input", { bubbles: true }));
        return JSON.stringify(true);
    `);
        await until(
            async () =>
                await inPage<boolean>(
                    `return JSON.stringify(document.querySelector('[data-part="schedule-editor-agentic"]').checked && !document.querySelector('[data-part="schedule-editor"] .button.primary').disabled)`,
                ),
            "the ticked box and a message to save",
        );
        await page.evaluate(
            `document.querySelector('[data-part="schedule-editor"] .button.primary').click(); return JSON.stringify(true);`,
        );
        await until(async () => (await items()).length === 2, "the editor's schedule");
        const made = (await items()).find((each) => each.text === "keep the docs current");

        assert.equal(made?.agentic, true);
    },
);
