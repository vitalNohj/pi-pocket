// What a person sees of a run that waits for its turn to go on after a restart (`resume-gate.ts`), in a real browser: it
// waits, and did not stop, in its conversation, the session list, and Running now. Stop ends it as any other run.
import {
    type App,
    cleanUp,
    lastText,
    newSession,
    openApp,
    owner,
    root,
    scriptedModel,
    until,
} from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai/providers/faux";
import type { ConversationId } from "@earendil-works/pi-durable";
import { Browsers } from "../src/server/browser.ts";
import { findBrowser } from "../src/server/browser/discovery.ts";
import type { BrowserPage } from "../src/server/browser/page.ts";
import { VIEWPORTS } from "../src/server/browser/viewport.ts";
import { createHandler } from "../src/server/http.ts";

const real = {
    skip: findBrowser() === undefined ? "no Chromium-based browser on this machine" : false,
} as const;
const jobs = ["job a", "job b", "job c"];
/** The jobs whose request waits for its answer, each with what answers it. */
const asked = new Map<string, () => void>();
/** A folder for pictures of the page, for a look by eye: a plain run keeps none. */
const shots = process.env.RESUME_SHOTS;
const ids: ConversationId[] = [];
let app: App;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base = "";

const model = () =>
    scriptedModel((request, options) => {
        const job = lastText(request as never).text;

        return new Promise<AssistantMessage>((resolve, reject) => {
            const signal = options!.signal!;

            asked.set(job, () => {
                asked.delete(job);
                resolve(fauxAssistantMessage([fauxText(`answer to ${job}`)]));
            });
            signal.addEventListener("abort", () => {
                asked.delete(job);
                reject(signal.reason);
            });
        });
    });

async function inPage<T>(script: string): Promise<T> {
    return JSON.parse(await page.evaluate(script)) as T;
}

/** Wait until the first `selector` says what `pattern` matches: in its text, or in its name for a screen reader. */
const says = (selector: string, pattern: RegExp, property = "textContent") =>
    until(
        async () =>
            pattern.test(
                (await inPage<string | null>(
                    `return JSON.stringify(document.querySelector(${JSON.stringify(selector)})?.${property}?.replace(/\\s+/g, " ").trim() ?? null)`,
                )) ?? "",
            ),
        `${selector} to say ${pattern}`,
        20_000,
    );

async function keepPicture(name: string): Promise<void> {
    if (shots !== undefined) {
        mkdirSync(shots, { recursive: true });
        writeFileSync(
            join(shots, `${name}.jpg`),
            Buffer.from((await page.screenshot()).data, "base64"),
        );
    }
}

before(async () => {
    if (real.skip) {
        return;
    }

    const dataDir = join(root, "resume-ui");

    app = await openApp(model(), dataDir);

    for (const [n, text] of jobs.entries()) {
        const id = await newSession(app);

        await app.commands.submit(id, owner(app), { text, requestId: `job-${n}` });
        ids.push(id);
    }

    await until(() => asked.size === jobs.length, "every run to ask the model");
    await app.close();

    app = await openApp(model(), dataDir, undefined, undefined, {
        resume: { atOnce: 1, turnMs: 600_000 },
    });
    server = createServer(
        createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }),
    );
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    browsers = new Browsers({
        dataDir: mkdtempSync(join(root, "resume-ui-browser-")),
        load: async () => undefined,
        save: () => {},
    });
    page = await browsers.open(1, { viewport: VIEWPORTS.desktop });
    await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
});

after(async () => {
    await browsers?.closeAll({ final: true });
    server?.closeAllConnections();
    server?.close();
    await app?.close();
    cleanUp();
});

test(
    "a run that waits for its turn after a restart says so everywhere, and Stop ends it",
    real,
    async () => {
        await until(
            () => asked.size === 1 && ids.filter((id) => app.resumes.waits(id)).length === 2,
            "one run to go on and the others to wait",
        );

        const jobOf = (id: ConversationId) => jobs[ids.indexOf(id)]!;
        const going = ids.find((id) => asked.has(jobOf(id)))!;
        const [stopped, next] = ids.filter((id) => id !== going) as [
            ConversationId,
            ConversationId,
        ];
        const row = (id: ConversationId) => `.sidebar .session-row[data-id="${id}"]`;
        const mark = (id: ConversationId) => `${row(id)} [data-part="session-mark"]`;
        const onBoard = (id: ConversationId) => `.running-board [data-row="${id}"]`;

        await page.navigate(`${base}/s/${stopped}`);
        await says(".live-state", /^Waiting to continue$/);
        await says(`${row(stopped)} .session-status`, /^Waiting$/);
        await says(mark(stopped), /^Waiting to continue$/, "ariaLabel");
        await says(mark(going), /^Working$/, "ariaLabel");
        await keepPicture("conversation");

        await page.evaluate(
            `(await import("/store.js")).openSheet({ type: "running" }); return "true"`,
        );
        await says(`${onBoard(stopped)} .rb-task-label`, /^Waiting to continue$/);
        await says(`${onBoard(going)} .rb-who-meta span`, /^Working$/);
        await keepPicture("board");
        await says(`${onBoard(stopped)} .rb-who-meta span`, /^Waiting$/);
        await says(`${onBoard(stopped)} .rb-stop`, /^Stop$/);

        // Stop ends the wait as it ends a run at work, and the other one waits on.
        await page.navigate(`${base}/s/${stopped}`);
        await says(".live-state", /^Waiting to continue$/);
        await page.click({ selector: '.composer button[aria-label="Stop"]' });
        await until(() => !app.isBusy(stopped), "the stopped run to end");
        await until(
            () => inPage<boolean>(`return JSON.stringify(!document.querySelector(".live-line"))`),
            "the live line to go",
        );
        await says(mark(next), /^Waiting to continue$/, "ariaLabel");

        asked.get(jobOf(going))!();
        await until(() => asked.has(jobOf(next)), "the next run's turn");
        await says(mark(next), /^Working$/, "ariaLabel");
        asked.get(jobOf(next))!();
        await until(() => ids.every((id) => !app.isBusy(id)), "every run to end");
        assert.equal(asked.size, 0, "the stopped run never asked");
    },
);
