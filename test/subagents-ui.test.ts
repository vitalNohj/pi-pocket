// The subagents bar in a real browser at phone size where this machine has Chromium: it says what works, Stop stops
// one, and a person's message that looks like a report stays theirs.
import {
    type App,
    cleanUp,
    context,
    lastText,
    newSession,
    openApp,
    owner,
    root,
    scriptedModel,
    until,
    offerSubagents,
} from "./helpers.ts";
import { clickNavigation } from "./navigation-click.ts";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { ConversationId } from "@earendil-works/pi-durable";
import { Browsers } from "../src/server/browser.ts";
import { findBrowser } from "../src/server/browser/discovery.ts";
import type { BrowserPage } from "../src/server/browser/page.ts";
import { VIEWPORTS } from "../src/server/browser/viewport.ts";
import { createHandler } from "../src/server/http.ts";
import { SubagentsDoc } from "../src/server/docs.ts";
import { newIdentity } from "../src/server/runner-link/secure-link.ts";

const chromium = findBrowser();
const real = {
    skip: chromium === undefined ? "no Chromium-based browser on this machine" : false,
} as const;

/** "quick" answers at once; "slow" runs a long `sleep` first. The parent sleeps for `parentSleep` after starting them. */
let parentSleep = 0;
/**
 * A file the parent waits for after starting them, instead of a fixed sleep: it stays at work until the test writes it,
 * so a report waits in its queue however long the subagent takes on a slow machine.
 */
let parentGate: string | undefined;
/** How many slow subagents "orchestrate many" starts: more rows than the work bar's list shows at once. */
const MANY = 8;

const route: FauxResponseStep = (request) => {
    const all = JSON.stringify((request as { messages: unknown[] }).messages);
    const { role, text } = lastText(request as never);
    const subagent = /You are the subagent \\"([^\\]+)\\"/.exec(all)?.[1];

    if (subagent?.startsWith("slow") && role !== "toolResult") {
        return fauxAssistantMessage([fauxToolCall("bash", { command: "sleep 30" })], {
            stopReason: "toolUse",
        });
    }

    if (subagent !== undefined) {
        return fauxAssistantMessage([fauxText(`${subagent}: all good`)]);
    }

    if (text === "orchestrate many") {
        return fauxAssistantMessage(
            Array.from({ length: MANY }, (_, index) =>
                fauxToolCall("subagent", {
                    action: "spawn",
                    name: `slow-${index + 1}`,
                    message: `Check part ${index + 1}, please.`,
                }),
            ),
            { stopReason: "toolUse" },
        );
    }

    if (text === "orchestrate") {
        return fauxAssistantMessage(
            ["quick", "slow"].map((name) =>
                fauxToolCall("subagent", {
                    action: "spawn",
                    name,
                    message: `Check ${name}, please.`,
                }),
            ),
            { stopReason: "toolUse" },
        );
    }

    if (role === "toolResult" && text.includes("Started") && parentGate !== undefined) {
        const gate = parentGate;

        parentGate = undefined;

        return fauxAssistantMessage(
            [fauxToolCall("bash", { command: `while [ ! -e '${gate}' ]; do sleep 0.1; done` })],
            { stopReason: "toolUse" },
        );
    }

    if (role === "toolResult" && text.includes("Started") && parentSleep > 0) {
        return fauxAssistantMessage([fauxToolCall("bash", { command: `sleep ${parentSleep}` })], {
            stopReason: "toolUse",
        });
    }

    return fauxAssistantMessage([fauxText("noted")]);
};

let app: App;
let model: ReturnType<typeof scriptedModel>;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let laptop: string;
let base = "";

async function inPage<T>(script: string): Promise<T> {
    return JSON.parse(await page.evaluate(script)) as T;
}

const see = (script: string, what: string, timeoutMs?: number) =>
    until(async () => (await inPage<boolean>(script)) === true, what, timeoutMs);

/** The text of the first element `selector` finds, or null. */
const textOf = (selector: string) =>
    inPage<string | null>(
        `return JSON.stringify(document.querySelector(${JSON.stringify(selector)})?.textContent.replace(/\\s+/g, " ").trim() ?? null)`,
    );

/** Wait until the first `selector` says something that `pattern` matches. */
const says = (selector: string, pattern: RegExp, timeoutMs?: number) =>
    until(
        async () => pattern.test((await textOf(selector)) ?? ""),
        `${selector} to say ${pattern}`,
        timeoutMs,
    );

/** Where to save screenshots of the bar, for a review; none without it. */
const SHOTS = process.env.SUBAGENT_SHOTS;

async function shot(name: string) {
    if (SHOTS === undefined) {
        return;
    }

    mkdirSync(SHOTS, { recursive: true });
    const { data } = await page.screenshot();

    writeFileSync(join(SHOTS, `${name}.jpg`), Buffer.from(data, "base64"));
}

/** Past what slides in, as a person's next tap is (`back.js` lets go of a tap that lands on something just moved). */
const settled = () => new Promise((resolve) => setTimeout(resolve, 450));

/**
 * The Running now timeline, open. It starts folded when the board has more than 4 sessions (`running-board.js`), and
 * this file's earlier tests can leave that many at work (each "slow" subagent sleeps 30 s): a person opens it then.
 */
async function timelineOpen() {
    const disclosure = ".rb-timeline .rb-disclosure";

    await see(
        `return JSON.stringify(document.querySelector(${JSON.stringify(disclosure)}) !== null)`,
        "the timeline",
    );

    if (
        await inPage<boolean>(
            `return JSON.stringify(document.querySelector(${JSON.stringify(disclosure)}).getAttribute("aria-expanded") !== "true")`,
        )
    ) {
        await settled();
        await page.click({ selector: disclosure });
    }
}

/** A session at phone size whose parent starts "quick" and "slow". */
async function started(sleep: number): Promise<ConversationId> {
    parentSleep = sleep;
    const id = await newSession(app);

    await page.setViewport(VIEWPORTS.mobile);
    await page.navigate(`${base}/s/${id}`);
    await see(
        `return JSON.stringify(document.querySelector(".composer textarea") !== null)`,
        "the session",
    );
    await app.commands.submit(id, owner(app), { text: "orchestrate", requestId: `go-${id}` });

    return id;
}

before(async () => {
    if (chromium === undefined) {
        return;
    }

    model = scriptedModel(route);
    app = await openApp(model);
    offerSubagents(app);
    laptop = app.config.addRunner("Laptop", owner(app).id, newIdentity().publicKey).id;
    server = createServer(
        createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }),
    );
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    browsers = new Browsers({
        dataDir: mkdtempSync(join(root, "subagents-ui-")),
        load: async () => undefined,
        save: () => {},
    });
    page = await browsers.open(1);
    await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
    await see(
        `return JSON.stringify((await import("/store.js")).store.state.me?.role === "owner")`,
        "signed in",
    );
});

after(async () => {
    await browsers?.closeAll({ final: true });
    server?.closeAllConnections();
    server?.close();
    await app?.close();
    cleanUp();
});

test("the bar says what works; Stop stops one", real, async () => {
    const id = await started(0);

    await says(".agents-count", /^1 works$/);
    // The work bar separates current and finished work, with the model on both rows.
    await settled();
    await page.click({ selector: ".agents-summary" });
    await says(".team-finished-words", /^Finished: 1 done$/);
    await page.click({ selector: ".team-finished .team-link" });
    await see(
        `return JSON.stringify(document.querySelectorAll(".agent-row .agent-model, .team-fin-row .agent-model").length === 2)`,
        "a model in each current and finished row",
    );
    const models = await inPage<string[]>(
        `return JSON.stringify([...document.querySelectorAll(".agent-row .agent-model, .team-fin-row .agent-model")].map((tag) => tag.textContent.trim()))`,
    );

    assert.equal(models.length, 2, "a model on each row");
    assert.ok(
        models.every((text) => text !== "" && !text.startsWith("↗")),
        `the session's own model: ${models.join(", ")}`,
    );
    await settled();
    await page.click({ label: "Stop slow" });
    await page.click({ selector: ".team-confirm button.danger" });
    await says(".team-finished-words", /^Finished: 1 done · 1 stopped$/, 15_000);
    // The subagent itself: its run ended (the parent had not been working since it started them).
    const slow = (await app.harness.snapshot(SubagentsDoc, id, context))!.agents.slow!;

    assert.equal(app.isBusy(slow.conversationId), false, "the subagent stopped");
});

test(
    "a finished row hides for everyone with its ×, and shows again once opened",
    real,
    async () => {
        const id = await started(0);

        await says(".agents-count", /^1 works$/);
        await settled();
        await page.click({ selector: ".agents-summary" });
        await says(".team-finished-words", /^Finished: 1 done$/);
        await page.click({ selector: ".team-finished .team-link" });
        // Only the finished one has × once its report reaches Pi (it is a row with "report on its way" until then, and a
        // line under Finished after); the working one has Stop.
        await see(
            `return JSON.stringify([...document.querySelectorAll(".team-fin-item")].some((line) => line.querySelector(".team-fin-name")?.textContent.trim() === "quick" && line.querySelector(".agent-hide") !== null))`,
            "quick's line under Finished, with its ×",
        );
        assert.equal(
            await inPage<string[]>(
                `return JSON.stringify([...document.querySelectorAll(".agent-hide")].map((button) => button.getAttribute("aria-label")))`,
            ).then((labels) => labels.join()),
            "Hide quick",
        );
        await shot("1-before");
        await settled();
        await page.click({ label: "Hide quick" });
        await says(".agents-count", /^1 works$/);
        await see(
            `return JSON.stringify(document.querySelector(".team-finished") === null && document.querySelectorAll(".agent-row").length === 1)`,
            "the finished row gone",
        );
        await shot("2-hidden");
        const quick = (await app.harness.snapshot(SubagentsDoc, id, context))!.agents.quick!;

        assert.equal(typeof quick.hiddenAt, "number", "hidden on the server, for everyone");
        // Opened from the board, it shows in the bar again.
        await page.evaluate(
            `(await import("/subagents.js")).openSubagent(${Number(quick.conversationId)}); return "true"`,
        );
        await until(
            async () =>
                (await app.harness.snapshot(SubagentsDoc, id, context))!.agents.quick!.hiddenAt ===
                undefined,
            "shown again",
        );
        await page.navigate(`${base}/s/${id}`);
        await says(".agents-count", /^1 works$/);
        await settled();
        await page.click({ selector: ".agents-summary" });
        await says(".team-finished-words", /^Finished: 1 done$/);
        await shot("3-back");
        const slow = (await app.harness.snapshot(SubagentsDoc, id, context))!.agents.slow!;

        await app.commands.abort(slow.conversationId, owner(app));
    },
);

test(
    "the bar and board name each subagent's computer, with an arrow before one that is not its session's",
    real,
    async () => {
        const id = await started(0);

        await says(".agents-count", /^1 works$/);
        const { quick, slow } = (await app.harness.snapshot(SubagentsDoc, id, context))!.agents;
        const quickId = Number(quick!.conversationId);
        const slowId = Number(slow!.conversationId);

        await app.harness.commit(async (tx) => {
            (await tx.doc(SubagentsDoc, id)).agents.quick!.place = {
                computer: laptop,
                permission: "test",
            };
        }, context);
        await see(
            `const { store } = await import("/store.js"); return JSON.stringify(store.state.view.conversation?.id === ${Number(id)} && store.state.view.subagents.some((agent) => agent.name === "quick" && agent.computer?.name === "Laptop" && agent.computer.other === true))`,
            "the session view naming the offline computer",
        );
        // The one at work has a row and the finished one a line under Finished: each names its computer after its model.
        await settled();
        await page.click({ selector: ".agents-summary" });
        await says(".team-finished-words", /^Finished: 1 done$/);
        await page.click({ selector: ".team-finished .team-link" });
        const pill = `.team-fin-row[data-peek="${quickId}"] .agent-model + .agent-computer`;
        const local = `.agent-row[data-peek="${slowId}"] .agent-model + .agent-computer`;

        await says(pill, /^↗ Laptop$/);
        assert.equal(await textOf(local), "This server");
        assert.equal(
            await inPage<string>(`return JSON.stringify(document.querySelector('${pill}').title)`),
            "Runs on Laptop",
        );
        // On a phone the line still has its name, and nothing of it runs out of the bar.
        const fits = await inPage<{ name: number; inside: boolean }>(`
            const line = document.querySelector('.team-fin-row[data-peek="${quickId}"]');
            const bar = document.querySelector(".agents-bar").getBoundingClientRect();
            return JSON.stringify({
                name: line.querySelector(".team-fin-name").getBoundingClientRect().width,
                inside: [...line.children].every((part) => part.getBoundingClientRect().right <= bar.right + 0.5),
            });
        `);

        assert.ok(fits.name >= 40, `the finished line keeps room for its name: ${fits.name}px`);
        assert.equal(fits.inside, true, "the finished line stays inside the bar on a phone");
        await shot("4-computers-phone");
        await page.setViewport({ ...VIEWPORTS.desktop, width: 1280 });

        for (const [selector, where] of [
            [pill, "line"],
            [local, "row"],
        ] as const) {
            const style = await inPage<{ samePill: boolean; inheritsFont: boolean }>(`
                const tag = document.querySelector('${selector}');
                const model = getComputedStyle(tag.previousElementSibling);
                const computer = getComputedStyle(tag);
                return JSON.stringify({
                    samePill: ["borderRadius", "paddingInline", "whiteSpace", "textOverflow"].every((key) => computer[key] === model[key]),
                    inheritsFont: computer.fontFamily === getComputedStyle(tag.parentElement).fontFamily,
                });
            `);

            assert.equal(
                style.samePill,
                true,
                `the computer uses the model's pill rules in a ${where}`,
            );
            assert.equal(style.inheritsFont, true, `the computer uses the ${where}'s font`);
        }

        // The layout changed with the size: the shot waits for it.
        await settled();
        await shot("5-computers-desktop");
        await app.commands.abort(slow!.conversationId, owner(app));
        await settled();
        await clickNavigation(page, { selector: '.desktop-rail [data-nav="activity"]' });
        await clickNavigation(page, { row: "Subagents" });

        const pick = async (agent: number, name: string, detail: string) => {
            const cell = `.board-cell[data-agent="${agent}"]`;

            await see(`return JSON.stringify(document.querySelector('${cell}') !== null)`, cell);
            await page.evaluate(`document.querySelector('${cell}').click(); return "true"`);
            await says(`${detail} .board-detail-name`, new RegExp(`^${name}$`));
        };

        await pick(quickId, "quick", ".board-detail");
        assert.deepEqual(
            await inPage<string[]>(`
            const computer = document.querySelector(".board-facts .board-computer");
            return JSON.stringify(computer ? [computer.previousElementSibling.previousElementSibling.textContent.trim(), computer.previousElementSibling.textContent.trim(), computer.textContent.trim()] : []);
        `),
            ["faux-1", "Computer", "↗ Laptop"],
            "the computer is after the model in the detail grid",
        );
        await pick(slowId, "slow", ".board-detail");
        assert.equal(await textOf(".board-facts .board-computer"), "This server");

        await page.setViewport(VIEWPORTS.mobile);
        await pick(quickId, "quick", ".board-bar");
        assert.equal(await textOf(".board-bar-session .board-model:last-child"), "· ↗ Laptop");
        await pick(slowId, "slow", ".board-bar");
        assert.equal(await textOf(".board-bar-session .board-model:last-child"), "· This server");
    },
);

test("the board shows a sub-tile for each subagent at work, with what it does", real, async () => {
    await started(0);
    await page.setViewport(VIEWPORTS.desktop);
    await settled();
    await clickNavigation(page, { selector: '.desktop-rail [data-nav="activity"]' });
    await clickNavigation(page, { row: "Subagents" });
    await see(
        `return JSON.stringify((await import("/store.js")).store.state.board === "subagents")`,
        "the board",
    );
    await see(
        `return JSON.stringify([...document.querySelectorAll(".board-live .agent-tile")].some((tile) =>
            tile.textContent.includes("slow") && tile.textContent.includes("sleep 30")))`,
        "the slow subagent's sub-tile",
        20_000,
    );

    const said = await inPage<string[]>(
        `return JSON.stringify([...document.querySelectorAll(".board-live .agent-tile")].map((tile) => tile.textContent.replace(/\\s+/g, " ").trim()))`,
    );

    assert.ok(
        said.some((text) => text.includes("slow") && text.includes("sleep 30")),
        "the working subagent's sub-tile says what it does",
    );

    // A sub-tile picks the subagent where it is; the board stays open.
    await page.evaluate(`
        [...document.querySelectorAll(".board-live .agent-tile")]
            .find((tile) => tile.textContent.includes("slow"))
            .click();
    `);
    await see(
        `return JSON.stringify(document.querySelector(".board-detail-name")?.textContent === "slow" && (await import("/store.js")).store.state.board === "subagents")`,
        "the selected subagent's detail, on the board",
    );

    const slow = await inPage<number>(
        `return JSON.stringify(Number([...document.querySelectorAll(".board-live .agent-tile")].find((tile) => tile.textContent.includes("slow")).dataset.peek))`,
    );

    // A double click opens it: the first click picks it, the second leaves the board for its conversation.
    await settled();
    await page.evaluate(`
        const tile = [...document.querySelectorAll(".board-live .agent-tile")].find((tile) => tile.textContent.includes("slow"));
        tile.click();
        tile.click();
    `);
    await see(
        `return JSON.stringify(location.pathname === "/s/${slow}" && (await import("/store.js")).store.state.board === false)`,
        "a double click to open the subagent",
    );
});

test(
    "a person's message that looks like a report is theirs: a steer in the queue, a message in the conversation",
    real,
    async () => {
        // The parent works until the steer is queued beside the report: a fixed sleep let a late report reach an idle
        // parent at once, with no queue row to see.
        const gate = join(mkdtempSync(join(root, "report-gate-")), "go");

        parentGate = gate;

        try {
            const id = await started(0);
            const lookalike = "[subagent zed answered, no reply needed] this is my own message";

            await says(".queued-mode", /^Report/);
            await app.commands.submit(id, owner(app), {
                text: lookalike,
                requestId: `own-${id}`,
                mode: "steer",
            });
            await see(
                `return JSON.stringify([...document.querySelectorAll(".queued")].some((row) => row.textContent.includes("this is my own message") && row.querySelector(".queued-mode").textContent.trim().startsWith("Steer")))`,
                "the look-alike as a steer",
            );
        } finally {
            parentGate = undefined;
            writeFileSync(gate, "");
        }

        // Once Pi has it, it shows as the person's message, not as a report card.
        await see(
            `return JSON.stringify([...document.querySelectorAll(".prompt")].some((prompt) => prompt.textContent.includes("this is my own message")))`,
            "the look-alike as a message",
            20_000,
        );
        assert.equal(
            await inPage<boolean>(
                `return JSON.stringify([...document.querySelectorAll(".acard[data-kind=subagent] .acard-name")].some((name) => name.textContent === "zed"))`,
            ),
            false,
        );
    },
);

test(
    "a waiting report names who sent it and the session it goes to, or Pi when that session has no title",
    real,
    async () => {
        // The parent works on long after "quick" answers: its report waits in the queue.
        const id = await started(20);
        const way = /^from quick, on its way to orchestrate$/;

        await says(".queued-mode", /^Report/);
        await says(".queued-text", way);
        // Each report line stays one line on a phone: a long name ends in "…".
        assert.equal(
            await inPage<boolean>(
                `const text = document.querySelector(".queued-text"); return JSON.stringify(getComputedStyle(text).whiteSpace === "nowrap" && getComputedStyle(text).textOverflow === "ellipsis")`,
            ),
            true,
        );
        // The subagent's row says where its report goes too.
        await settled();
        await page.click({ selector: ".agents-summary" });
        await says(".agent-row .agent-way", /^report on its way to orchestrate$/);
        await shot("report-named");
        // A session with no title: Pi, as before.
        await app.commands.updateSession(id, owner(app), { title: "" });
        await says(".queued-text", /^from quick, on its way to Pi$/);
        await says(".agent-row .agent-way", /^report on its way to Pi$/);

        // A linked session's report: named by its title, from the address the view knows it by.
        const lead = await newSession(app);
        const linked = await newSession(app);

        await app.commands.updateSession(lead, owner(app), { title: "Car viewer" });
        await app.commands.updateSession(linked, owner(app), { title: "car-demo" });
        await page.navigate(`${base}/s/${lead}`);
        await see(
            `return JSON.stringify((await import("/store.js")).store.state.sessions.some((each) => each.id === ${Number(linked)} && each.title === "car-demo") && document.querySelector(".composer textarea") !== null)`,
            "the lead session, and the list",
        );
        await page.evaluate(`
            const { store } = await import("/store.js");
            store.set((state) => ({
                view: {
                    ...state.view,
                    linkedPeers: { "session-car": ${Number(linked)} },
                    inbox: [{ id: "1", mode: "followUp", text: "[via linked session session-car] Linked session session-car finished its run.", linked: { address: "session-car", report: true } }],
                },
            }));
            return "true";
        `);
        await says(".queued-mode", /^Report/);
        await says(".queued-text", /^from car-demo, on its way to Car viewer$/);
        await shot("linked-named");
        await page.navigate(`${base}/s/${id}`);
        await app.commands.abort(id, owner(app));
    },
);

test(
    "Back to main session goes up: back from the main session does not open the subagent again",
    real,
    async () => {
        const id = await started(0);
        const other = await newSession(app);

        await until(
            async () =>
                (await app.harness.snapshot(SubagentsDoc, id, context))?.agents.quick !== undefined,
            "the quick subagent",
        );

        const quick = (await app.harness.snapshot(SubagentsDoc, id, context))!.agents.quick!
            .conversationId;
        const at = (path: string, what: string) =>
            see(
                `return JSON.stringify(location.pathname === "${path}" && document.querySelector(".composer textarea") !== null)`,
                what,
            );
        const go = (to: ConversationId) =>
            page.evaluate(`(await import("/store.js")).navigate(${Number(to)}); return "true"`);

        const up = async () => {
            await see(
                `return JSON.stringify(document.querySelector(".parent-session") !== null)`,
                "Back to main session",
            );
            await settled();
            await page.click({ selector: ".parent-session" });
            await at(`/s/${id}`, "the main session");
            await settled();
        };

        const back = () => page.evaluate(`history.back(); return "true"`);

        // Phones and wide screens alike: history is the same on both.
        for (const viewport of [VIEWPORTS.mobile, VIEWPORTS.desktop]) {
            await page.setViewport(viewport);

            // Back alone, untouched: from the subagent to the session it was opened from.
            await page.navigate(`${base}/s/${other}`);
            await at(`/s/${other}`, "another session");
            await go(id);
            await at(`/s/${id}`, "the main session");
            await go(quick);
            await at(`/s/${quick}`, "the subagent");
            await back();
            await at(`/s/${id}`, "back from the subagent, to the main session");
            await back();
            await at(`/s/${other}`, "back again, to the session before");

            // Opened from the main session: up is back to its entry.
            await go(id);
            await at(`/s/${id}`, "the main session");
            await go(quick);
            await at(`/s/${quick}`, "the subagent");
            await up();
            await back();
            await at(`/s/${other}`, "back from the main session, past the subagent");

            // Reached another way: the main session takes the subagent's place.
            await go(quick);
            await at(`/s/${quick}`, "the subagent, from another session");
            await up();
            await back();
            await at(`/s/${other}`, "back from the main session, where the subagent was");
        }
    },
);

test(
    "back from a subagent opened from the work bar, its list shows again unfolded where it was scrolled",
    real,
    async () => {
        parentSleep = 0;
        const id = await newSession(app);

        await page.setViewport(VIEWPORTS.mobile);
        await page.navigate(`${base}/s/${id}`);
        await see(
            `return JSON.stringify(document.querySelector(".composer textarea") !== null)`,
            "the session",
        );
        await app.commands.submit(id, owner(app), {
            text: "orchestrate many",
            requestId: `many-${id}`,
        });
        await says(".agents-count", new RegExp(`^${MANY} work$`), 20_000);
        await settled();
        await page.click({ selector: ".agents-summary" });
        await see(
            `return JSON.stringify(document.querySelectorAll(".agents-list .agent-row").length === ${MANY})`,
            "a row for each subagent",
        );
        // Part way down a list longer than it shows: not its top, not its end.
        const list = `document.querySelector(".dock .agents-bar.open .agents-list")`;
        const top = await inPage<number>(`
            const list = ${list};
            list.scrollTop = Math.round((list.scrollHeight - list.clientHeight) / 2);
            return JSON.stringify(list.scrollTop);
        `);

        assert.ok(top > 20, `the list scrolls (${top} px)`);
        // A row in sight, tapped where it is, so nothing scrolls it into view first.
        const row = await inPage<{ id: number; x: number; y: number }>(`
            const list = ${list};
            const box = list.getBoundingClientRect();
            const row = [...list.querySelectorAll(".agent-row")].find((each) => {
                const at = each.getBoundingClientRect();
                return at.top >= box.top && at.bottom <= box.bottom;
            });
            const at = row.querySelector(".agent-open").getBoundingClientRect();
            return JSON.stringify({ id: Number(row.dataset.peek), x: at.left + at.width / 2, y: at.top + at.height / 2 });
        `);

        await settled();
        await page.click({ x: row.x, y: row.y });
        await see(
            `return JSON.stringify(location.pathname === "/s/${row.id}" && document.querySelector(".composer textarea") !== null)`,
            "the subagent's session",
        );
        await page.evaluate(`history.back(); return "true"`);
        await see(
            `return JSON.stringify(location.pathname === "/s/${Number(id)}" && ${list} !== null)`,
            "the main session, its work bar unfolded",
        );
        await settled();
        assert.equal(
            await inPage<number>(`return JSON.stringify(${list}.scrollTop)`),
            top,
            "the list where it was scrolled",
        );

        const agents = (await app.harness.snapshot(SubagentsDoc, id, context))!.agents;

        await Promise.all(
            Object.values(agents).map((agent) =>
                app.commands.abort(agent!.conversationId, owner(app)),
            ),
        );
    },
);

test(
    "a working subagent shows its model in the top bar on a phone; a tap opens the model sheet",
    real,
    async () => {
        const id = await started(0);

        await until(
            async () =>
                (await app.harness.snapshot(SubagentsDoc, id, context))?.agents.slow !== undefined,
            "the slow subagent",
        );

        const slow = (await app.harness.snapshot(SubagentsDoc, id, context))!.agents.slow!;

        assert.equal(await textOf(".topbar .title-model"), null);
        await page.navigate(`${base}/s/${slow.conversationId}`);
        await see(
            `return JSON.stringify(document.querySelector(".composer.busy textarea") !== null)`,
            "the working subagent",
            20_000,
        );
        await see(
            `const tag = document.querySelector(".topbar .title-model"); return JSON.stringify(tag !== null && tag.getBoundingClientRect().width > 0 && tag.textContent.trim() !== "")`,
            "the model tag in the top bar",
        );
        // Its tap target reaches 8 px past it (::after), so the visible boxes are compared, not scrollWidth.
        assert.equal(
            await inPage<boolean>(
                `const sub = document.querySelector(".topbar .title-sub").getBoundingClientRect(); const tag = document.querySelector(".topbar .title-model").getBoundingClientRect(); return JSON.stringify(tag.left >= sub.left - 1 && tag.right <= sub.right + 1 && sub.right <= innerWidth)`,
            ),
            true,
        );
        await settled();
        await page.click({ selector: ".topbar .title-model" });
        await see(
            `return JSON.stringify((await import("/store.js")).store.state.sheet?.type === "model")`,
            "the model sheet",
        );
    },
);

test(
    "Running now is a board in the conversation's place: a timeline, the sessions with what runs and what is scheduled, and Cancel",
    real,
    async () => {
        const id = await started(0);
        const schedule = await app.commands.schedule(id, owner(app), {
            when: "every 2h look at the queue",
            zone: "UTC",
        });

        await page.setViewport(VIEWPORTS.desktop);
        await settled();
        await clickNavigation(page, { selector: '.desktop-rail [data-nav="activity"]' });
        await clickNavigation(page, { row: "Running now" });
        await see(
            `return JSON.stringify((await import("/store.js")).store.state.board === "running" && document.querySelector(".running-board") !== null)`,
            "the Running now board",
        );
        await timelineOpen();
        await see(
            `return JSON.stringify(document.querySelectorAll(".rb-timeline .rb-pin.repeat").length > 1)`,
            "the repeat's times on the timeline",
        );
        await says(".rb-sched", /look at the queue.*every 2 hours/);

        // A schedule picked shows at the side, with its next times; Cancel ends it.
        await settled();
        await page.click({ selector: ".rb-sched" });
        await says("[data-part='running-schedule'] .rb-message", /look at the queue/);
        assert.ok(
            (await inPage<number>(
                `return JSON.stringify(document.querySelectorAll("[data-part='running-schedule'] .rb-upcoming span").length)`,
            )) > 1,
        );
        await settled();
        await page.click({ selector: "[data-part='running-schedule'] .button.danger" });
        // 0.35 asks first in place (`Confirm`, a back layer): a tap right after one that opened it is held back.
        await settled();
        await page.click({ selector: "[data-part='running-schedule'] .button.danger" });
        await see(
            `return JSON.stringify(document.querySelector(".rb-sched") === null)`,
            "the schedule gone",
        );
        assert.equal(
            (await app.schedules.list(id)).some((each) => each.id === schedule.id),
            false,
        );

        // Esc goes back to the conversation; the old sheet's name opens the board too.
        await page.evaluate(
            `document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); return "true"`,
        );
        await see(
            `return JSON.stringify((await import("/store.js")).store.state.board === false)`,
            "the board closed",
        );
        await page.evaluate(
            `(await import("/store.js")).openSheet({ type: "running" }); return "true"`,
        );
        await see(
            `return JSON.stringify((await import("/store.js")).store.state.board === "running" && (await import("/store.js")).store.state.sheet === null)`,
            "the board, for the old sheet",
        );
    },
);

test("Running now keeps a subagent Stop when only an older run has a tool row", real, async () => {
    const rows = await inPage<[number[], number[]]>(`
        const { oneLineEach } = await import("/running-board.js");
        const generation = { id: 21, conversationId: 9002, kind: "pi.generation", runId: 21 };
        const olderTool = { id: 17, conversationId: 9002, kind: "pi.tool" };
        const currentTool = { id: 22, conversationId: 9002, kind: "pi.tool", runId: 21 };
        return JSON.stringify([
            oneLineEach([generation, olderTool]).map((task) => task.id),
            oneLineEach([generation, currentTool, olderTool]).map((task) => task.id),
        ]);
    `);

    assert.deepEqual(rows, [
        [21, 17],
        [22, 17],
    ]);
});

test(
    "Running now: a repeat past its last time listed goes on as a dashed line, and only its first time is a tab stop",
    real,
    async () => {
        const id = await newSession(app);
        const schedule = await app.commands.schedule(id, owner(app), {
            when: "every 30m check the build",
            zone: "UTC",
        });

        await page.setViewport(VIEWPORTS.desktop);
        await page.navigate(`${base}/s/${id}`);
        await settled();
        await clickNavigation(page, { selector: '.desktop-rail [data-nav="activity"]' });
        await clickNavigation(page, { row: "Running now" });
        await timelineOpen();
        await see(
            `return JSON.stringify(document.querySelectorAll(".rb-timeline .rb-pin.repeat").length > 1)`,
            "the repeat's times on the timeline",
        );
        // The server lists 24 times, 12 hours of them: the 7-day range goes on past the last one.
        await page.click({ selector: ".rb-range button:last-child" });
        await see(
            `return JSON.stringify(document.querySelectorAll(".rb-timeline .rb-pin-tail").length === 1)`,
            "the dashed line after the last time",
        );
        assert.equal(
            await inPage<number>(
                `return JSON.stringify(document.querySelectorAll(".rb-timeline button.rb-pin:not([tabindex='-1'])").length)`,
            ),
            1,
        );
        await app.schedules.cancel(id, schedule.id);
    },
);
