import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { after, test } from "node:test";
import { Browsers } from "../src/server/browser.ts";
import { findBrowser } from "../src/server/browser/discovery.ts";
import { createHandler } from "../src/server/http.ts";
import { cleanUp, openApp, root, scriptedModel, until } from "./helpers.ts";

after(cleanUp);

test(
    "an unchanged format in the endpoint editor does not overwrite a newer setting",
    {
        skip: findBrowser() === undefined ? "no Chromium-based browser on this machine" : false,
    },
    async () => {
        const app = await openApp(scriptedModel(), join(root, "custom-providers-ui"));
        const browsers = new Browsers({
            dataDir: mkdtempSync(join(root, "custom-providers-ui-")),
            load: async () => undefined,
            save: () => {},
        });
        const server = createServer(
            createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }),
        );

        try {
            const endpoint = await app.customProviders.create({
                name: "Fixture endpoint",
                baseUrl: "https://fixture.invalid/v1",
                api: "openai-completions",
                noKey: true,
                models: [{ id: "fixture-model" }],
            });

            await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
            const page = await browsers.open(1);
            const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
            const see = (expression: string, label: string) =>
                until(
                    async () =>
                        (await page.evaluate(`return JSON.stringify(${expression})`)) === "true",
                    label,
                );

            await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
            await see(`(await import('/store.js')).store.state.me?.role === 'owner'`, "the app");
            await page.evaluate(`(await import('/store.js')).openSheet({ type: 'providers' });`);
            await see(
                `[...document.querySelectorAll('button')].some(button => button.textContent.trim() === 'Edit')`,
                "the endpoint row",
            );
            await page.evaluate(
                `[...document.querySelectorAll('button')].find(button => button.textContent.trim() === 'Edit').click();`,
            );
            await see(
                `document.querySelector('#custom-endpoint-api')?.value === 'openai-completions'`,
                "the original format",
            );
            await app.customProviders.update(endpoint.id, { api: "openai-responses" });
            await page.evaluate(`const field = document.querySelector('.custom-endpoint-form input');
            field.value = 'Renamed endpoint';
            field.dispatchEvent(new Event('input', { bubbles: true }));`);
            await see(
                `document.querySelector('.custom-endpoint-buttons .primary')?.disabled === false`,
                "save enabled",
            );
            await page.evaluate(
                `document.querySelector('.custom-endpoint-buttons .primary').click();`,
            );
            await until(
                async () =>
                    (await app.customProviders.list()).some(
                        (each) => each.name === "Renamed endpoint",
                    ),
                "the endpoint name was saved",
            );
            assert.equal(
                (await app.customProviders.list()).find((each) => each.id === endpoint.id)?.api,
                "openai-responses",
            );
        } finally {
            await browsers.closeAll({ final: true });
            server.closeAllConnections();
            server.close();
            await app.close();
        }
    },
);
