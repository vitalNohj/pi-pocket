import {
    type App,
    cleanUp,
    context,
    lastText,
    loadTools,
    modelTexts,
    newSession,
    openApp,
    owner,
    root,
    scriptedModel,
    until,
} from "./helpers.ts";
import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { type ConversationId, InboxDoc, LiveDoc } from "@earendil-works/pi-durable";
import { SubagentsDoc } from "../src/server/docs.ts";

let finishFailedRun: Promise<void> | undefined;

const route: FauxResponseStep = async (request) => {
    const all = JSON.stringify((request as { messages: unknown[] }).messages);
    const { role, text: said } = lastText(request as never);
    const text = said.replace(/^\[from: [^\]]+\] /, "");

    // The subagent works on a long call, longer than the test takes.
    if (/You are the subagent/.test(all)) {
        if (text === "Fail this run.") {
            await finishFailedRun;

            return fauxAssistantMessage([], {
                stopReason: "error",
                errorMessage: "scripted model failure",
            });
        }

        return role === "toolResult" || text === "Finish first."
            ? fauxAssistantMessage([fauxText("done")])
            : fauxAssistantMessage([fauxToolCall("bash", { command: "sleep 600" })], {
                  stopReason: "toolUse",
              });
    }

    const call = (args: Parameters<typeof fauxToolCall>[1]) =>
        fauxAssistantMessage([fauxToolCall("subagent", args)], { stopReason: "toolUse" });

    if (text === "spawn") {
        return call({ action: "spawn", name: "busy", message: "Work on it." });
    }

    if (text === "nudge") {
        return call({
            action: "send",
            name: "busy",
            message: "Change of plan: stop at step 2.",
            followUp: true,
        });
    }

    if (text === "status") {
        return call({ action: "status", name: "busy" });
    }

    if (text.startsWith("spawn idle ")) {
        return call({
            action: "spawn",
            name: text.slice("spawn idle ".length),
            message: "Finish first.",
        });
    }

    if (text === "override" || text.startsWith("override later")) {
        return call({
            action: "send",
            name: text.split(" ")[2] ?? "busy",
            message: "Do not deliver this override.",
            model: "faux/faux-2",
            followUp: text !== "override",
        });
    }

    if (text === "set tools") {
        return call({ action: "send", name: "busy", message: "Do not change tools.", tools: [] });
    }

    return fauxAssistantMessage([fauxText("noted")]);
};

let app: App;
let id: ConversationId;

/** Ask the parent for something and wait for its answer; the newest tool result it got. */
async function ask(text: string): Promise<string> {
    const { submissionId } = await app.commands.submit(id, owner(app), {
        text,
        requestId: crypto.randomUUID(),
    });

    await (await app.harness.submission(submissionId, context))!.wait(context);
    const results = (await (await app.harness.conversation(id, context))!.context(context)).messages
        .filter((message) => message.role === "toolResult")
        .map((message) => (message.content as { text?: string }[])[0]?.text ?? "");

    return results.at(-1) ?? "";
}

const busy = async () => (await app.harness.snapshot(SubagentsDoc, id, context))?.agents.busy;

before(async () => {
    app = await openApp(scriptedModel(route), join(root, "subagent-queue"));
    id = await newSession(app);
    // Where `subagent` waits for tool search, as if Pi had loaded it.
    await loadTools(app, id, "subagent");
    await ask("spawn");
    await until(async () => {
        const agent = await busy();

        return agent !== undefined && app.isBusy(agent.conversationId);
    }, "the subagent at work");
});

after(async () => {
    const agent = await busy();

    if (agent !== undefined) {
        await (await app.harness.conversation(agent.conversationId, context))?.abort(context);
    }

    await app?.close();
    cleanUp();
});

test("a follow-up to a subagent at work is said to wait for the end of its run, and status lists it until then", async () => {
    assert.match(
        await ask("nudge"),
        /^Queued for busy: it is at work, and gets the message only when its current run ends\./,
    );
    const child = (await busy())!.conversationId;

    await until(
        async () =>
            ((await app.harness.snapshot(InboxDoc, child, context))?.items.length ?? 0) === 1,
        "the follow-up in the subagent's queue",
    );
    // The rest of the line is tested in subagent-status.test.ts.
    const status = await ask("status");

    assert.ok(status.startsWith("busy: working; "), status);
    assert.ok(
        status.endsWith(
            "; 1 message waits in its queue (a follow-up, taken when its current run ends: “Change of plan: stop at step 2.”)",
        ),
        status,
    );
});

test("busy overrides reject with or without followUp and do not disturb an ordinary queued send", async () => {
    const child = (await busy())!.conversationId;
    const count = (await app.harness.snapshot(InboxDoc, child, context))?.items.length ?? 0;

    await ask("nudge");
    await until(
        async () =>
            (await app.harness.snapshot(InboxDoc, child, context))?.items.length === count + 1,
        "another ordinary follow-up in the queue",
    );
    const before = await modelTexts(app, child);
    const config = await app.agentState(child);
    const queued = await app.harness.snapshot(InboxDoc, child, context);
    const run = (await app.harness.snapshot(LiveDoc, child, context))?.run?.taskId;

    assert.ok(run !== undefined);
    await app.setSubagentModels(owner(app), ["faux/faux-1", "faux/faux-2"]);

    assert.match(await ask("override"), /at work[^]*must start immediately and cannot queue/);
    assert.match(await ask("override later"), /cannot queue, even with followUp: true/);
    assert.match(await ask("set tools"), /tools is only for spawn/);
    assert.deepEqual(await app.agentState(child), config);
    assert.deepEqual(await modelTexts(app, child), before);
    assert.deepEqual(await app.harness.snapshot(InboxDoc, child, context), queued);
    assert.equal((await app.harness.snapshot(LiveDoc, child, context))?.run?.taskId, run);
});

async function spawnIdle(name: string) {
    await app.setSubagentModels(owner(app), ["faux/faux-1", "faux/faux-2"]);
    await ask(`spawn idle ${name}`);
    const child = (await app.harness.snapshot(SubagentsDoc, id, context))!.agents[name]!
        .conversationId;

    await until(
        async () =>
            !app.isBusy(child) &&
            (await modelTexts(app, child)).some((each) => each.includes("done")),
        "the worker's first answer",
    );

    return app.conversation(child);
}

test("a competing input can win admission after the initial idle check; the override then changes nothing", async (t) => {
    const worker = await spawnIdle("free");
    const child = worker.id;
    const entered = Promise.withResolvers<void>();
    const proceed = Promise.withResolvers<void>();
    const problem = app.providers.problem.bind(app.providers);

    t.mock.method(
        app.providers,
        "problem",
        async (ref: { provider: string; modelId: string }, fresh: boolean) => {
            if (fresh && ref.modelId === "faux-2") {
                entered.resolve();
                await proceed.promise;
            }

            return problem(ref, fresh);
        },
    );
    const attempt = ask("override later free");

    try {
        await Promise.race([
            entered.promise,
            attempt.then(() => assert.fail("the send never reached the sign-in check")),
        ]);
        await app.commands.submit(child, owner(app), {
            text: "Work on it.",
            requestId: "competing-send",
        });
        const run = (await app.harness.snapshot(LiveDoc, child, context))?.run?.taskId;

        assert.ok(run !== undefined);
        proceed.resolve();
        assert.match(await attempt, /must start immediately and cannot queue/);
        assert.equal((await app.agentState(child))?.model?.modelId, "faux-1");
        assert.equal((await app.agentState(child))?.thinkingLevel, "off");
        assert.equal((await app.harness.snapshot(LiveDoc, child, context))?.run?.taskId, run);
        assert.deepEqual((await app.harness.snapshot(InboxDoc, child, context))?.items, []);
        const messages = (await worker.context(context)).messages;

        assert.deepEqual(
            messages
                .filter((each) => each.role === "user")
                .map((each) => lastText({ messages: [each] }).text),
            ["Finish first.", "Work on it."],
        );
    } finally {
        proceed.resolve();
        await attempt.catch(() => {});
        await worker.abort(context);
    }
});

test("an idle override does not start older queued messages on a new model", async () => {
    const worker = await spawnIdle("held");
    const fail = Promise.withResolvers<void>();

    finishFailedRun = fail.promise;

    try {
        const failed = await worker.submit({ type: "input", content: "Fail this run." }, context);
        const older = await worker.submit(
            { type: "input", content: "Older message.", whenBusy: "followUp" },
            context,
        );

        assert.equal((await older.status(context)).status, "queued");
        fail.resolve();
        assert.equal((await failed.wait(context)).status, "unanswered");
        const before = await modelTexts(app, worker.id);

        assert.equal((await app.harness.snapshot(LiveDoc, worker.id, context))?.run, undefined);
        assert.match(await ask("override later held"), /has messages waiting[^]*cannot queue/);
        assert.deepEqual(await modelTexts(app, worker.id), before);
        assert.equal((await app.agentState(worker.id))?.model?.modelId, "faux-1");
        assert.equal((await older.status(context)).status, "queued");
    } finally {
        fail.resolve();
        finishFailedRun = undefined;
        await worker.abort(context);
    }
});
