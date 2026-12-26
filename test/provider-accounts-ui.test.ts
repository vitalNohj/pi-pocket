// Extra Codex sign-ins show in the Providers sheet with their own usage, and each can log out on its own.
import { cleanUp, openApp, root, scriptedModel, until, type App } from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, test } from "node:test";
import { Browsers } from "../src/server/browser.ts";
import { findBrowser } from "../src/server/browser/discovery.ts";
import { VIEWPORTS } from "../src/server/browser/viewport.ts";
import { createHandler } from "../src/server/http.ts";

const chromium = findBrowser();
const real = {
    skip: chromium === undefined ? "no Chromium-based browser on this machine" : false,
} as const;
const FIRST = "openai-codex~11111111-1111-4111-8111-111111111111";
const SECOND = "openai-codex~22222222-2222-4222-8222-222222222222";

after(cleanUp);

test("Codex usage stays with its account in Providers on a phone", real, async () => {
    let app: App | undefined;
    let server: Server | undefined;
    let browsers: Browsers | undefined;

    try {
        const dataDir = join(root, "provider-accounts-ui");
        const accounts = join(dataDir, "provider-accounts");
        const credential = {
            type: "oauth",
            access: "mock-access-token",
            refresh: "mock-refresh",
            expires: Date.now() + 3_600_000,
        };

        mkdirSync(accounts, { recursive: true });
        writeFileSync(
            join(accounts, "auth.json"),
            JSON.stringify({ [FIRST]: credential, [SECOND]: credential }),
            { mode: 0o600 },
        );
        app = await openApp(scriptedModel(), dataDir);
        app.usage.recordWindows(FIRST, [
            { id: "5h", tag: "5h", label: "5-hour window", left: 24, state: "ok" },
        ]);
        app.usage.recordWindows(SECOND, [
            { id: "7d", tag: "7d", label: "Weekly window", left: 0, state: "limited" },
        ]);
        server = createServer(
            createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }),
        );
        await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
        const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

        browsers = new Browsers({
            dataDir: mkdtempSync(join(root, "provider-accounts-ui-")),
            load: async () => undefined,
            save: () => {},
        });
        const page = await browsers.open(1);
        const inPage = async <T>(script: string): Promise<T> =>
            JSON.parse(await page.evaluate(script)) as T;
        const see = (script: string, what: string) =>
            until(async () => (await inPage<boolean>(script)) === true, what, 20_000);

        await page.setViewport(VIEWPORTS.mobile);
        await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
        await see(
            `return JSON.stringify((await import("/store.js")).store.state.me?.role === "owner")`,
            "the app",
        );
        await page.evaluate(`
            window.pageErrors = [];
            addEventListener("error", (event) => window.pageErrors.push(String(event.message)));
            (await import("/store.js")).openSheet({ type: "providers" });
            return "true";
        `);
        await see(
            `return JSON.stringify(document.querySelectorAll('details.provider-account').length === 2)`,
            "two accounts",
        );

        const usage = await inPage<string[]>(`return JSON.stringify(Array.from(
            document.querySelectorAll('.provider-account-windows'), (row) => row.innerText.trim()
        ))`);

        assert.deepEqual(usage, ["5h: 24% left", "7d: limited"]);
        await page.evaluate(`window.confirm = () => true; return "true"`);
        await page.click({ selector: "details.provider-account:nth-last-child(2) summary" });
        await page.click({ selector: "details.provider-account[open] button" });
        await see(
            `return JSON.stringify(document.querySelectorAll('.provider-account').length === 1 &&
                !document.querySelector('details.provider-account'))`,
            "one plain account row",
        );
        assert.equal((await app.providers.accountRows()).length, 1);
        assert.deepEqual(await inPage<string[]>(`return JSON.stringify(window.pageErrors)`), []);
    } finally {
        await browsers?.closeAll({ final: true });
        server?.closeAllConnections();
        server?.close();
        await app?.close();
    }
});
