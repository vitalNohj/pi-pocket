import {
    cleanUp,
    loopback,
    newSession,
    openApp,
    root,
    say,
    scriptedModel,
    until,
} from "./helpers.ts";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { Browsers } from "../src/server/browser.ts";
import { findBrowser } from "../src/server/browser/discovery.ts";
import { VIEWPORTS } from "../src/server/browser/viewport.ts";
import { createHandler } from "../src/server/http.ts";

test("Edit and send again keeps an unfinished edit only for its message", async (t) => {
    if (!findBrowser()) {
        t.skip("Chromium not installed");

        return;
    }

    const app = await openApp(scriptedModel());
    const listen = { host: loopback, port: 0 };
    const server = createServer(createHandler({ app, listen, restart: () => {} }));
    const browsers = new Browsers({
        dataDir: join(root, "message"),
        load: async () => undefined,
        save: () => {},
    });

    t.after(async () => {
        await browsers.closeAll({ final: true });
        server.closeAllConnections();
        server.close();
        await app.close();
        cleanUp();
    });
    const first = await newSession(app);
    const other = await newSession(app);

    await say(app, first, "Show the changes");
    await say(app, other, "Show the changes");
    await new Promise<void>((resolve) => server.listen(listen, resolve));
    const base = `http://${loopback}:${(server.address() as { port: number }).port}`;
    const page = await browsers.open(1);
    const ready = (condition: string) =>
        until(
            async () => (await page.evaluate(`return String(${condition})`)) === "true",
            condition,
        );

    /** Open the message's sheet (live's copy sheet: the message is a text field), and give the field the keys. */
    const open = async (id: number) => {
        await page.evaluate(`(await import("/store.js")).navigate(${id})`);
        await ready(`location.pathname === "/s/${id}" && !!document.querySelector(".prompt")`);
        await page.evaluate(`document.querySelector(".prompt").click()`);
        await ready(`!!document.querySelector(".sheet textarea.copy-text")`);
        await page.evaluate(`
            const field = document.querySelector(".sheet textarea.copy-text");
            field.focus();
            field.setSelectionRange(field.value.length, field.value.length);
        `);
        await ready(`document.activeElement.matches(".sheet textarea.copy-text")`);

        return page.evaluate(`return document.activeElement.value`);
    };

    const closed = () => ready(`!document.querySelector(".sheet textarea.copy-text")`);
    const action = () =>
        page.evaluate(
            `return [...document.querySelectorAll(".sheet button")].map((each) => each.innerText).find((each) => /in a new session/.test(each)) ?? ""`,
        );

    await page.setViewport(VIEWPORTS.desktop);
    await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
    await ready(`!!document.querySelector(".session-row")`);
    assert.equal(await open(Number(first)), "Show the changes");
    assert.match(await action(), /Send again in a new session/);
    await page.press(".");
    await ready(`/Send edited in a new session/.test(document.querySelector(".sheet").innerText)`);
    await page.press("Escape");
    await closed();
    // Opened again, the unfinished edit is there.
    assert.equal(await open(Number(first)), "Show the changes.");
    await page.press("Escape");
    await closed();
    // Another session's message has its own text, not that edit.
    assert.equal(await open(Number(other)), "Show the changes");
    await page.press("Escape");
    await closed();
    assert.equal(await open(Number(first)), "Show the changes.");
    await page.press("Backspace");
    await ready(`/Send again in a new session/.test(document.querySelector(".sheet").innerText)`);
    await page.press("Escape");
    await closed();
    assert.equal(await open(Number(first)), "Show the changes");
});
