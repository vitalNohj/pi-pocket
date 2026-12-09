// A subagent thinks at the level Pi asks, also above its session's; a level its model lacks becomes a lower one, and a
// level raised by hand stays as work is sent.
import {
    type App,
    cleanUp,
    context,
    lastText,
    modelTexts,
    openApp,
    owner,
    say,
    until,
    work,
    offerSubagents,
} from "./helpers.ts";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import {
    fauxAssistantMessage,
    fauxProvider,
    fauxText,
    fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import type { ConversationId } from "@earendil-works/pi-durable";
import { SubagentsDoc, TurnsDoc } from "../src/server/docs.ts";

// On the worker, echo the model and effort that the request actually used, not what the tool reported.
const route: FauxResponseStep = (request, options, _state, model) => {
    const { role, text } = lastText(request as never);
    const asked = /spawn (\S+) (\S+)(?: (\S+))?$/.exec(text);
    const again = /^send (\S+)(?: (\S+))?(?: (\S+))?$/.exec(text);

    if (role === "user" && text.startsWith("Think ")) {
        return fauxAssistantMessage([
            fauxText(`Used ${model.id} at ${options?.reasoning ?? "off"}`),
        ]);
    }

    if (role === "user" && again !== null) {
        const [, name, thinking, model] = again;

        return fauxAssistantMessage(
            [
                fauxToolCall("subagent", {
                    action: "send",
                    name: name!,
                    message: `Think again: ${text}`,
                    ...(thinking === undefined || thinking === "-" ? {} : { thinking }),
                    ...(model === undefined ? {} : { model }),
                }),
            ],
            { stopReason: "toolUse" },
        );
    }

    if (role === "user" && asked !== null) {
        const [, name, thinking, model] = asked;

        return fauxAssistantMessage(
            [
                fauxToolCall("subagent", {
                    action: "spawn",
                    name: name!,
                    message: "Think about it.",
                    ...(thinking === "-" ? {} : { thinking }),
                    ...(model === undefined ? {} : { model }),
                }),
            ],
            { stopReason: "toolUse" },
        );
    }

    return fauxAssistantMessage([fauxText("done")]);
};

const faux = fauxProvider({ models: [{ id: "deep", reasoning: true }, { id: "plain" }] });

faux.setResponses(Array.from({ length: 100 }, () => route));

let app: App;

before(async () => {
    app = await openApp(faux);
    offerSubagents(app);
});

after(async () => {
    await app?.close();
    cleanUp();
});

/**
 * A session on `modelId` at `thinkingLevel` whose Pi spawns as `text` says; the subagent's thinking level, and what the
 * tool answered.
 */
async function spawn(modelId: string, text: string, thinkingLevel = "off") {
    const { id } = await app.commands.createSession(owner(app), { cwd: work });

    await app.commands.configure(id, owner(app), {
        model: { provider: "faux", modelId },
        thinkingLevel,
    });
    await app.commands.submit(id, owner(app), { text, requestId: `spawn-${id}` });

    const name = /spawn (\S+)/.exec(text)![1]!;
    let child: ConversationId | undefined;

    await until(async () => {
        child = (await app.harness.snapshot(SubagentsDoc, id, context))?.agents[name]
            ?.conversationId;

        return child !== undefined && !app.isBusy(id);
    }, `${name} spawned`);

    const messages = (await (await app.harness.conversation(id, context))!.context(context))
        .messages;
    const answer = JSON.stringify(messages.filter((message) => message.role === "toolResult"));

    return { id, child: child!, thinking: (await app.agentState(child!))?.thinkingLevel, answer };
}

test("a subagent thinks harder than its session when Pi asks, with no note", async () => {
    const { thinking, answer } = await spawn("deep", "spawn eager high", "low");

    assert.equal(thinking, "high");
    assert.match(answer, /Started eager on faux\/deep\./);
});

test("a subagent with no level named takes its session's", async () => {
    assert.equal((await spawn("deep", "spawn same -", "medium")).thinking, "medium");
});

test("a level its model lacks becomes a lower one, and Pi is told", async () => {
    const { thinking, answer } = await spawn("plain", "spawn modest high", "medium");

    assert.equal(thinking, "off");
    assert.match(answer, /thinking at off: its model has no high\./);
});

test("a send leaves the level a person raised by hand", async () => {
    const { id } = await app.commands.createSession(owner(app), { cwd: work });

    await app.commands.configure(id, owner(app), {
        model: { provider: "faux", modelId: "deep" },
        thinkingLevel: "low",
    });
    await app.commands.submit(id, owner(app), { text: "spawn steady -", requestId: "first" });

    let child: ConversationId | undefined;

    await until(async () => {
        child = (await app.harness.snapshot(SubagentsDoc, id, context))?.agents.steady
            ?.conversationId;

        return child !== undefined && !app.isBusy(id);
    }, "steady spawned");
    await app.commands.configure(child!, owner(app), { thinkingLevel: "high" });
    await app.commands.submit(id, owner(app), { text: "send steady", requestId: "second" });
    await until(() => !app.isBusy(id), "the send");

    const messages = (await (await app.harness.conversation(id, context))!.context(context))
        .messages;

    assert.match(
        JSON.stringify(messages.filter((each) => each.role === "toolResult")),
        /Sent to steady\./,
    );
    assert.equal((await app.agentState(child!))?.thinkingLevel, "high");
    await until(
        async () => (await workerAnswers(child!)).at(-1) === "Used deep at high",
        "the plain send to use the worker's own level",
    );
});

async function workerAnswers(child: ConversationId): Promise<string[]> {
    return (await (await app.conversation(child)).context(context)).messages
        .filter((each) => each.role === "assistant")
        .map((each) => lastText({ messages: [each] }).text);
}

async function send(id: ConversationId, text: string): Promise<string> {
    await say(app, id, text);

    const messages = (await (await app.conversation(id)).context(context)).messages;
    const result = messages.findLast((each) => each.role === "toolResult");

    return result === undefined ? "" : lastText({ messages: [result] }).text;
}

test("thinking-only can change the worker on the inherited model without an allowlist", async () => {
    const { id, child } = await spawn("deep", "spawn thinker low", "medium");

    await until(async () => (await workerAnswers(child)).length === 1, "the first answer");
    assert.match(await send(id, "send thinker high"), /thinking: low → high/);
    await until(async () => (await workerAnswers(child)).length === 2, "the high-effort answer");
    assert.equal((await app.agentState(id))?.thinkingLevel, "medium");
    assert.equal((await app.agentState(child))?.thinkingLevel, "high");
    assert.deepEqual(await workerAnswers(child), ["Used deep at low", "Used deep at high"]);
});

test("a subagent override respects the child's take turns setting", async () => {
    const { id, child } = await spawn("deep", "spawn driver low");

    await until(async () => (await workerAnswers(child)).length === 1, "the first answer");
    await app.harness.commit(async (tx) => {
        (await tx.doc(TurnsDoc, child)).on = true;
    }, context);

    assert.match(await send(id, "send driver high"), /only the driver's turn|only the driver/);
    assert.equal((await app.agentState(child))?.thinkingLevel, "low");
    assert.deepEqual(await workerAnswers(child), ["Used deep at low"]);
});

test("send validates effort against the worker or requested model and only normalizes inherited effort", async () => {
    const me = owner(app);

    await app.setSubagentModels(me, ["faux/deep", "faux/plain"]);

    try {
        const { id, child } = await spawn("plain", "spawn switched low faux/deep");

        await until(async () => (await workerAnswers(child)).length === 1, "the first answer");
        // The parent's plain model lacks high, but the worker's current deep model accepts it.
        assert.match(await send(id, "send switched high"), /thinking: low → high/);
        await until(
            async () => (await workerAnswers(child)).length === 2,
            "the thinking-only answer",
        );
        const before = await modelTexts(app, child);

        assert.match(
            await send(id, "send switched high faux/plain"),
            /faux\/plain does not support thinking at high/,
        );
        assert.deepEqual(await modelTexts(app, child), before);
        assert.equal((await app.agentState(child))?.model?.modelId, "deep");
        assert.equal((await app.agentState(child))?.thinkingLevel, "high");
        assert.match(
            await send(id, "send switched - faux/plain"),
            /thinking: high → off\. faux\/plain does not support thinking at high/,
        );
        await until(async () => (await workerAnswers(child)).length === 3, "the normalized answer");
        const normalized = await modelTexts(app, child);

        assert.match(
            await send(id, "send switched high"),
            /faux\/plain does not support thinking at high/,
        );
        assert.deepEqual(await modelTexts(app, child), normalized);
        assert.equal((await app.agentState(child))?.model?.modelId, "plain");
        assert.equal((await app.agentState(child))?.thinkingLevel, "off");
        assert.match(
            await send(id, "send switched medium faux/deep"),
            /Model: faux\/plain → faux\/deep; thinking: off → medium/,
        );
        await until(async () => (await workerAnswers(child)).length === 4, "the combined answer");
        assert.deepEqual(await workerAnswers(child), [
            "Used deep at low",
            "Used deep at high",
            "Used plain at off",
            "Used deep at medium",
        ]);
    } finally {
        await app.setSubagentModels(me, []);
    }
});
