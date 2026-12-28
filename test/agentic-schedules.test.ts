// Agentic schedules: a hidden writer reads the session and writes each message; it never skips one, a restart never
// runs it a third time or sends twice, and with its module off the schedule sends its own text.
import {
    addPerson,
    type App,
    cleanUp,
    context,
    lastText,
    newSession,
    openApp,
    owner,
    root,
    say,
    scriptedModel,
    until,
    work,
} from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { ConversationId } from "@earendil-works/pi-durable";
import { ChatDoc, ScheduleDoc } from "../src/server/docs.ts";
import { DEFAULT_WRITER_PROMPT } from "../src/server/extensions/agentic-schedules.ts";
import { PocketApp } from "../src/server/app.ts";
import { Pip } from "../src/server/pip.ts";
import { Providers } from "../src/server/providers.ts";

const MODULE = "agentic-schedules";
const SECRET = "sk-very-secret-value-123";

/** What the writer does now, by the instruction it gets: each test sets it. */
let behave: "write" | "fail" | "slow" | "empty" | "hang" | "length" = "write";
/** How many writer requests began, and the tool results the writer saw. */
let writerCalls = 0;
const writerSaw: string[] = [];
/** The first message of each writer run: what it was told. */
const writerPrompts: string[] = [];
/** Resolves a hanging writer request, once a test lets it go. */
let release: (() => void) | undefined;
/** The tool calls the writer makes before it answers, when a test sets its own; the default list otherwise. */
let script: ReturnType<typeof fauxToolCall>[] | undefined;

const route: FauxResponseStep = async (request, options) => {
    const messages = (request as never as { messages: { role: string; content: unknown }[] })
        .messages;
    const first = JSON.stringify(messages.find((message) => message.role === "user")?.content);

    // Pi's own requests: an echo.
    if (!first.includes("<instruction>")) {
        return fauxAssistantMessage([fauxText(`echo: ${lastText(request as never).text}`)]);
    }

    writerCalls += 1;
    const { role, text } = lastText(request as never);

    if (!messages.some((message) => message.role === "assistant")) {
        writerPrompts.push(first);
    }

    if (role === "toolResult") {
        writerSaw.push(text);
    }

    if (behave === "fail") {
        return fauxAssistantMessage([], { stopReason: "error", errorMessage: "provider down" });
    }

    if (behave === "empty") {
        return fauxAssistantMessage([fauxText("   ")]);
    }

    if (behave === "length") {
        return fauxAssistantMessage([fauxText("WRITTEN: check the bu")], { stopReason: "length" });
    }

    if (behave === "slow") {
        await new Promise((resolve) => setTimeout(resolve, 20_000));
    }

    if (behave === "hang") {
        await new Promise<void>((resolve) => {
            release = resolve;
            options?.signal?.addEventListener("abort", () => resolve());
        });
    }

    const calls = messages.filter((message) => message.role === "toolResult").length;
    const steps = script ?? [
        fauxToolCall("session_read", { entries: 20 }),
        fauxToolCall("read_file", { path: "notes.txt" }),
        fauxToolCall("read_file", { path: "outside/secret.txt" }),
        fauxToolCall("git", { args: ["log"] }),
        fauxToolCall("list_files", {}),
    ];

    if (calls < steps.length) {
        return fauxAssistantMessage([steps[calls]!], { stopReason: "toolUse" });
    }

    return fauxAssistantMessage([fauxText("WRITTEN: check the build, then report.")]);
};

const model = scriptedModel(route);
const dataDir = join(root, "agentic-data");
const folder = join(work, "agentic");
let app: App;
let ahead = 0;
let drift = 0;

before(async () => {
    mkdirSync(join(root, "outside"), { recursive: true });
    writeFileSync(join(root, "outside", "secret.txt"), "outside the folder");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "notes.txt"), `the build is red; token ${SECRET}\n`);
    // A link out of the folder: the writer must not follow it.
    symlinkSync(join(root, "outside"), join(folder, "outside"));
    app = await openApp(model, dataDir);
    await app.setExtensionEnabled(owner(app), "agentic-schedules.ts", true);
    app.hidden.add({ value: SECRET, label: "secret TOKEN" });
});

after(async () => {
    await app?.close();
    cleanUp();
});

/** Restart the server with its clock `minutes` further ahead. */
async function restartLater(minutes: number): Promise<void> {
    await app.close();
    ahead += minutes * 60_000;
    const offset = ahead;

    // `drift` moves this server's clock on while it runs: a test sets it while the writer works.
    app = await openApp(model, dataDir, () => Date.now() + offset + drift);
    app.hidden.add({ value: SECRET, label: "secret TOKEN" });
}

async function userTexts(id: ConversationId): Promise<string[]> {
    const page = await (await app.harness.conversation(id, context))!.entries(
        {},
        200,
        undefined,
        context,
    );

    return page.items
        .filter((entry) => entry.kind === "pi.user")
        .map((entry) => JSON.stringify(entry.model));
}

const scheduled = async (id: ConversationId) =>
    (await userTexts(id)).filter((text) => text.includes("[scheduled]"));

const items = async (id: ConversationId) =>
    Object.values((await app.harness.snapshot(ScheduleDoc, id, context))?.items ?? {});

const chat = async (id: ConversationId) =>
    ((await app.harness.snapshot(ChatDoc, id, context))?.messages ?? []).map(
        (message) => message.text,
    );

function setDeadline(seconds: number): void {
    app.setExtensionSettings(owner(app), MODULE, { deadlineSeconds: seconds });
}

test("schedule file containment uses the canonical root syntax on both operating systems", async () => {
    const { scheduleFilePaths } = await import("../src/server/extensions/agentic-schedules.ts");
    const root = scheduleFilePaths("/");

    assert.equal(root.contains("/file.txt"), true);
    const windows = scheduleFilePaths(String.raw`C:\Work\Project`);

    assert.equal(windows.join("docs/notes.txt"), String.raw`C:\Work\Project\docs\notes.txt`);
    assert.equal(windows.contains(String.raw`C:\Work\Project\docs\notes.txt`), true);
    assert.equal(windows.contains(String.raw`C:\Work\PROJECT\docs\notes.txt`), false);
    assert.equal(windows.contains(String.raw`C:\Work\Project-other`), false);
    assert.equal(windows.contains(String.raw`D:\Work\Project\docs\notes.txt`), false);
});

test("a schedule writer can continue in a long line of a redacted file", async () => {
    const { scheduleFilePage } = await import("../src/server/extensions/agentic-schedules.ts");
    const long = `${"a".repeat(35_000)}the rest of the line`;
    const first = scheduleFilePage(`${long}\nthe next line`, 1, 1, 1);
    const match = /\n\[… continue from offset (\d+), column (\d+)\]$/.exec(first);

    assert.ok(match, "the first page gives a cursor within the long line");
    assert.ok(first.length <= 30_000);
    const next = scheduleFilePage(`${long}\nthe next line`, Number(match[1]), Number(match[2]), 2);

    assert.equal(first.slice(0, match.index) + next, `${long}\nthe next line`);
});

test("the writer reads the session and the folder, and its answer is the message that goes out", async () => {
    behave = "write";
    writerSaw.length = 0;
    const id = await newSession(app, folder);

    await say(app, id, "make the build green");
    const schedule = await app.commands.schedule(id, owner(app), {
        when: "in 10m keep the build green",
        zone: "UTC",
        agentic: true,
    });

    assert.equal(schedule.agentic, true);
    const sessionsBefore = app.sessions().length;

    await restartLater(11);
    await until(async () => (await scheduled(id)).length === 1, "the written message", 20_000);

    const [sent] = await scheduled(id);

    assert.match(sent!, /\[scheduled\] WRITTEN: check the build, then report\./);
    assert.doesNotMatch(sent!, /keep the build green/, "the instruction is not what goes out");
    // It read the session and the file, with the hidden value taken out; nothing outside the folder; it has no git.
    assert.match(writerSaw[0]!, /make the build green/);
    assert.match(writerSaw[1]!, /the build is red; token \[secret TOKEN\]/);
    assert.ok(!writerSaw.join("\n").includes(SECRET), "the hidden value never reaches the writer");
    assert.match(writerSaw[2]!, /outside the session's folder/);
    assert.match(writerSaw[3]!, /There is no tool git\./);
    assert.match(writerSaw[4]!, /notes\.txt/);
    await until(async () => (await items(id)).length === 0, "the one-time schedule to finish");
    assert.ok(
        (await chat(id)).some((line) =>
            /sent the agentic schedule “keep the build green”: the writer \(faux\/faux-1\) wrote it/.test(
                line,
            ),
        ),
        "a chat line says the writer wrote it, and with which model",
    );
    // The writer is no session: nothing new in the list.
    assert.equal(app.sessions().length, sessionsBefore, "no hidden session in the list");
});

test("a writer that fails, answers nothing, or misses its deadline sends the instruction, with why", async () => {
    for (const [mode, why] of [
        ["fail", /The writer of this agentic schedule failed: provider down\./],
        ["empty", /The writer of this agentic schedule failed: it gave no message\./],
        [
            "length",
            /The writer of this agentic schedule failed: its answer reached the model's output limit\./,
        ],
        [
            "slow",
            /The writer of this agentic schedule failed: it did not finish within 5 seconds\./,
        ],
    ] as const) {
        behave = mode;
        setDeadline(5);
        const id = await newSession(app, folder);

        await app.commands.schedule(id, owner(app), {
            when: "in 10m watch the deploy",
            zone: "UTC",
            agentic: true,
        });
        await restartLater(11);
        await until(async () => (await scheduled(id)).length === 1, `the ${mode} fallback`, 30_000);
        const [sent] = await scheduled(id);

        assert.match(sent!, why, mode);
        assert.match(sent!, /watch the deploy/, `${mode}: the instruction goes out`);
        assert.doesNotMatch(sent!, /WRITTEN/, `${mode}: no part of an answer goes out`);
    }

    setDeadline(300);
});

test("a restart while the writer works runs it once more, never a third time, and sends once", async () => {
    behave = "hang";
    writerCalls = 0;
    const id = await newSession(app, folder);
    const schedule = await app.commands.schedule(id, owner(app), {
        when: "in 10m check CI",
        zone: "UTC",
        agentic: true,
    });

    await restartLater(11);
    await until(() => writerCalls === 1, "the first writer run");
    const memo = async () =>
        (
            (await app.harness.getTask(schedule.taskId, context))?.state as {
                checkpoint?: { shaped?: { attempts?: number } };
            }
        ).checkpoint?.shaped?.attempts;

    assert.equal(await memo(), 1, "the attempt is kept before the writer works");
    // Cut off: the second run of it starts after the restart.
    await restartLater(0);
    await until(() => writerCalls === 2, "the second writer run");
    assert.equal(await memo(), 2);
    // Cut off again: no third run, the instruction goes out once.
    await restartLater(0);
    await until(async () => (await scheduled(id)).length === 1, "the fallback after two cut-offs");
    assert.equal(writerCalls, 2, "never a third writer run");
    assert.match(
        (await scheduled(id))[0]!,
        /failed: server restarts cut it off twice\. The schedule's instruction follows as it is\.\)\\ncheck CI/,
    );
    release?.();
    await restartLater(0);
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal((await scheduled(id)).length, 1, "never sent twice");
});

test("each sending writes anew from the latest state, and its writer gets the message sent last time", async () => {
    behave = "write";
    writerPrompts.length = 0;
    const id = await newSession(app, folder);
    const schedule = await app.commands.schedule(id, owner(app), {
        when: "every 30m keep CI green",
        zone: "UTC",
        agentic: true,
    });

    await restartLater(31);
    await until(async () => (await items(id))[0]?.runs === 1, "the first sending");
    const [first] = await items(id);

    assert.match(first!.lastSent!, /WRITTEN/);
    assert.match(first!.lastNote!, /the writer \(faux\/faux-1\)/);
    assert.match(writerPrompts[0]!, /sending 1 of this schedule \(it repeats\)/);
    assert.match(writerPrompts[0]!, /This is its first message\./);
    await restartLater(31);
    await until(async () => (await items(id))[0]?.runs === 2, "the second sending");
    await until(async () => (await scheduled(id)).length === 2, "both messages");
    const second = writerPrompts.at(-1)!;

    assert.match(second, /sending 2 of this schedule/);
    assert.match(
        second,
        /<last-message>\\nWRITTEN: check the build, then report\.\\n<\/last-message>/,
    );
    await app.commands.cancelSchedule(id, owner(app), schedule.id);
});

test("the schedule writer checks live approval again just before provider use", async () => {
    const id = await newSession(app, folder);
    const original = PocketApp.prototype.requireLiveApproval;
    const requester = owner(app);
    let checked = 0;

    await app.commands.schedule(id, requester, {
        when: "in 10m look at the logs",
        zone: "UTC",
        agentic: true,
    });
    behave = "write";
    writerCalls = 0;

    PocketApp.prototype.requireLiveApproval = function (session, user) {
        if (session === id && user.id === requester.id && ++checked > 1) {
            throw new Error("Approval ended");
        }

        return original.call(this, session, user);
    };

    try {
        await restartLater(11);
        await until(async () => (await scheduled(id)).length === 1, "the plain schedule");
        assert.ok(checked >= 2);
        assert.equal(writerCalls, 0);
    } finally {
        PocketApp.prototype.requireLiveApproval = original;
    }
});

test("with the module off, an agentic schedule sends its own text, as any schedule does", async () => {
    behave = "write";
    writerCalls = 0;
    await app.setExtensionEnabled(owner(app), "agentic-schedules.ts", false);

    try {
        const id = await newSession(app, folder);

        await app.commands.schedule(id, owner(app), {
            when: "in 10m look at the logs",
            zone: "UTC",
            agentic: true,
        });
        await restartLater(11);
        await until(async () => (await scheduled(id)).length === 1, "the plain message");
        assert.match((await scheduled(id))[0]!, /\[scheduled\] look at the logs/);
        assert.equal(writerCalls, 0, "no writer ran");
    } finally {
        await app.setExtensionEnabled(owner(app), "agentic-schedules.ts", true);
    }
});

test("with the module off, an agentic repeat keeps the last window check, as any schedule does", async () => {
    writerCalls = 0;
    await app.setExtensionEnabled(owner(app), "agentic-schedules.ts", false);
    const id = await newSession(app, folder);
    const hhmm = (at: number) => new Date(at).toISOString().slice(11, 16);
    const from = Math.ceil((Date.now() + ahead) / 60_000) * 60_000 + 60_000;
    const steeringUser = PocketApp.prototype.steeringUser;
    let armed = false;

    try {
        await app.commands.schedule(id, owner(app), {
            when: `every 10m between ${hhmm(from)} and ${hhmm(from + 20 * 60_000)} look at the logs`,
            zone: "UTC",
            agentic: true,
        });

        // The first question after the first window check closes the window: the sending must not go out late.
        PocketApp.prototype.steeringUser = function (this: PocketApp, ...args) {
            if (armed) {
                armed = false;
                drift = 30 * 60_000;
            }

            return steeringUser.apply(this, args);
        };

        armed = true;
        await restartLater((from - (Date.now() + ahead)) / 60_000 + 1);
        await until(async () => (await items(id))[0]!.next > from + 20 * 60_000, "the next window");
        assert.deepEqual(await scheduled(id), [], "nothing went out after the window");
        assert.equal(writerCalls, 0);
    } finally {
        PocketApp.prototype.steeringUser = steeringUser;
        drift = 0;
        await app.setExtensionEnabled(owner(app), "agentic-schedules.ts", true);
        await app.commands.cancelSchedule(id, owner(app), (await items(id))[0]!.id).catch(() => {});
    }
});

test("a writer never starts once the window closed during its setup, so no checkpoint outlives the window", async () => {
    behave = "write";
    script = [];
    writerCalls = 0;
    const id = await newSession(app, folder);
    const hhmm = (at: number) => new Date(at).toISOString().slice(11, 16);
    const from = Math.ceil((Date.now() + ahead) / 60_000) * 60_000 + 60_000;
    const agentState = PocketApp.prototype.agentState;
    let armed = false;

    try {
        await app.commands.schedule(id, owner(app), {
            when: `every 10m between ${hhmm(from)} and ${hhmm(from + 20 * 60_000)} check the build`,
            zone: "UTC",
            agentic: true,
        });

        // The shaper's setup reads the agent's state: the window closes while it does.
        PocketApp.prototype.agentState = function (this: PocketApp, ...args) {
            if (armed) {
                armed = false;
                drift = 30 * 60_000;
            }

            return agentState.apply(this, args);
        };

        armed = true;
        await restartLater((from - (Date.now() + ahead)) / 60_000 + 1);
        await until(async () => (await items(id))[0]!.next > from + 20 * 60_000, "the next window");
        assert.equal(writerCalls, 0, "no writer started past the window's end");
        assert.deepEqual(await scheduled(id), [], "nothing went out after the window");
    } finally {
        PocketApp.prototype.agentState = agentState;
        script = undefined;
        drift = 0;
        await app.commands.cancelSchedule(id, owner(app), (await items(id))[0]!.id).catch(() => {});
    }
});

test("a window closed before the writer started sends nothing, even when the clock reads inside it again", async () => {
    behave = "write";
    script = [];
    writerCalls = 0;
    const id = await newSession(app, folder);
    const hhmm = (at: number) => new Date(at).toISOString().slice(11, 16);
    const from = Math.ceil((Date.now() + ahead) / 60_000) * 60_000 + 60_000;
    const agentState = PocketApp.prototype.agentState;
    const steeringUser = PocketApp.prototype.steeringUser;
    let phase: "idle" | "setup" | "back" = "idle";

    try {
        await app.commands.schedule(id, owner(app), {
            when: `every 10m between ${hhmm(from)} and ${hhmm(from + 20 * 60_000)} check the build`,
            zone: "UTC",
            agentic: true,
        });

        // The window closes while the shaper's setup runs, and the clock is corrected back before the commit.
        PocketApp.prototype.agentState = function (this: PocketApp, ...args) {
            if (phase === "setup") {
                phase = "back";
                drift = 30 * 60_000;
            }

            return agentState.apply(this, args);
        };

        PocketApp.prototype.steeringUser = function (this: PocketApp, ...args) {
            if (phase === "back" && drift !== 0) {
                drift = 0;
            }

            return steeringUser.apply(this, args);
        };

        phase = "setup";
        await restartLater((from - (Date.now() + ahead)) / 60_000 + 1);
        await until(async () => (await items(id))[0]!.next > Date.now() + ahead, "the next time");
        await new Promise((resolve) => setTimeout(resolve, 500));
        assert.equal(writerCalls, 0, "no writer started");
        assert.deepEqual(
            await scheduled(id),
            [],
            "the instruction never went out without its writer",
        );
    } finally {
        PocketApp.prototype.steeringUser = steeringUser;
        PocketApp.prototype.agentState = agentState;
        script = undefined;
        drift = 0;
        await app.commands.cancelSchedule(id, owner(app), (await items(id))[0]!.id).catch(() => {});
    }
});

test("a window closed before the writer started still asks whether the schedule may go on at all", async () => {
    behave = "write";
    script = [];
    writerCalls = 0;
    const id = await newSession(app, folder);
    const gus = (await addPerson(app, "Gus4", "guest", undefined, folder)).user;
    const hhmm = (at: number) => new Date(at).toISOString().slice(11, 16);
    const from = Math.ceil((Date.now() + ahead) / 60_000) * 60_000 + 60_000;
    const agentState = PocketApp.prototype.agentState;
    let armed = false;

    try {
        await app.commands.schedule(id, gus, {
            when: `every 10m between ${hhmm(from)} and ${hhmm(from + 20 * 60_000)} from Gus4`,
            zone: "UTC",
            agentic: true,
        });

        // While the shaper's setup runs, the window closes and Gus loses the right to steer.
        PocketApp.prototype.agentState = function (this: PocketApp, ...args) {
            if (armed) {
                armed = false;
                drift = 30 * 60_000;
                this.config.giveRole(gus.id, "viewer");
            }

            return agentState.apply(this, args);
        };

        armed = true;
        await restartLater((from - (Date.now() + ahead)) / 60_000 + 1);
        await until(async () => (await items(id)).length === 0, "the schedule to be cancelled");
        assert.equal(writerCalls, 0);
        assert.deepEqual(await scheduled(id), []);
        assert.ok(
            (await chat(id)).some((line) =>
                /which was cancelled: .*can no longer steer here/.test(line),
            ),
            "a line says why",
        );
    } finally {
        PocketApp.prototype.agentState = agentState;
        script = undefined;
        drift = 0;
    }
});

test("a time a closed window rejected never comes back, also when the clock is set back", async () => {
    behave = "write";
    script = [];
    writerCalls = 0;
    const id = await newSession(app, folder);
    const hhmm = (at: number) => new Date(at).toISOString().slice(11, 16);
    const from = Math.ceil((Date.now() + ahead) / 60_000) * 60_000 + 60_000;
    const agentState = PocketApp.prototype.agentState;
    const steeringUser = PocketApp.prototype.steeringUser;
    let phase: "idle" | "setup" | "back" = "idle";
    let due = 0;

    try {
        const made = await app.commands.schedule(id, owner(app), {
            when: `every 10m between ${hhmm(from)} and ${hhmm(from + 20 * 60_000)} check the build`,
            zone: "UTC",
            agentic: true,
        });

        due = made.next;

        // The window closes in the setup; then the clock is set back to before the time that was due.
        PocketApp.prototype.agentState = function (this: PocketApp, ...args) {
            if (phase === "setup") {
                phase = "back";
                drift = 30 * 60_000;
            }

            return agentState.apply(this, args);
        };

        PocketApp.prototype.steeringUser = function (this: PocketApp, ...args) {
            if (phase === "back" && drift > 0) {
                drift = -2 * 60_000;
            }

            return steeringUser.apply(this, args);
        };

        phase = "setup";
        await restartLater((from - (Date.now() + ahead)) / 60_000 + 1);
        await until(async () => (await items(id))[0]!.next !== due, "the schedule to move on");
        assert.ok((await items(id))[0]!.next > due, "the next time comes after the rejected one");
        assert.equal(writerCalls, 0);
    } finally {
        PocketApp.prototype.agentState = agentState;
        PocketApp.prototype.steeringUser = steeringUser;
        script = undefined;
        drift = 0;
        await app.commands.cancelSchedule(id, owner(app), (await items(id))[0]!.id).catch(() => {});
    }
});

test("a person who must link an authenticator again during the writer's setup keeps the schedule", async () => {
    behave = "write";
    script = [];
    writerCalls = 0;
    const id = await newSession(app, folder);
    const hhmm = (at: number) => new Date(at).toISOString().slice(11, 16);
    const from = Math.ceil((Date.now() + ahead) / 60_000) * 60_000 + 60_000;
    const agentState = PocketApp.prototype.agentState;
    const pausedPerson = PocketApp.prototype.pausedPerson;
    const steeringUser = PocketApp.prototype.steeringUser;
    let paused = false;
    let armed = false;

    try {
        const made = await app.commands.schedule(id, owner(app), {
            when: `every 10m between ${hhmm(from)} and ${hhmm(from + 20 * 60_000)} check the build`,
            zone: "UTC",
            agentic: true,
        });

        const due = made.next;

        // While the shaper's setup runs, the window closes and the person must link an authenticator again; then the
        // clock is set back to before the time that was due.
        PocketApp.prototype.agentState = function (this: PocketApp, ...args) {
            if (armed) {
                armed = false;
                drift = 30 * 60_000;
                paused = true;
            }

            return agentState.apply(this, args);
        };

        PocketApp.prototype.pausedPerson = function (this: PocketApp, ...args) {
            if (paused && drift > 0) {
                drift = -10 * 60_000;
            }

            return paused || pausedPerson.apply(this, args);
        };

        armed = true;
        await restartLater((from - (Date.now() + ahead)) / 60_000 + 1);
        await until(async () => (await items(id))[0]!.next !== due, "the schedule to wait");
        assert.equal((await items(id)).length, 1, "the schedule stays");
        assert.ok((await items(id))[0]!.next > due, "it waits past the rejected time");
        assert.deepEqual(await scheduled(id), []);
        assert.ok(!(await chat(id)).some((line) => /which was cancelled/.test(line)));
    } finally {
        PocketApp.prototype.agentState = agentState;
        PocketApp.prototype.pausedPerson = pausedPerson;
        PocketApp.prototype.steeringUser = steeringUser;
        script = undefined;
        drift = 0;
        await app.commands.cancelSchedule(id, owner(app), (await items(id))[0]!.id).catch(() => {});
    }
});

test("a spend limit after a closed window skips past the rejected time, also when the clock is set back", async () => {
    behave = "write";
    script = [];
    writerCalls = 0;
    const id = await newSession(app, folder);
    const hhmm = (at: number) => new Date(at).toISOString().slice(11, 16);
    const from = Math.ceil((Date.now() + ahead) / 60_000) * 60_000 + 60_000;
    const agentState = PocketApp.prototype.agentState;
    const steeringUser = PocketApp.prototype.steeringUser;
    let phase: "idle" | "setup" | "back" = "idle";
    let limited = false;

    try {
        const made = await app.commands.schedule(id, owner(app), {
            when: `every 10m between ${hhmm(from)} and ${hhmm(from + 20 * 60_000)} check the build`,
            zone: "UTC",
            agentic: true,
        });
        const due = made.next;

        // The window closes in the setup; then the clock is set back, and a spend limit holds the sending.
        PocketApp.prototype.agentState = function (this: PocketApp, ...args) {
            if (phase === "setup") {
                phase = "back";
                drift = 30 * 60_000;
                const heldBack = this.spend.heldBack.bind(this.spend);

                this.spend.heldBack = (...rest: Parameters<typeof heldBack>) =>
                    limited ? "a test limit" : heldBack(...rest);
            }

            return agentState.apply(this, args);
        };

        PocketApp.prototype.steeringUser = function (this: PocketApp, ...args) {
            if (phase === "back" && drift > 0) {
                drift = -2 * 60_000;
                limited = true;
            }

            return steeringUser.apply(this, args);
        };

        phase = "setup";
        await restartLater((from - (Date.now() + ahead)) / 60_000 + 1);
        await until(async () => (await items(id))[0]!.next !== due, "the schedule to move on");
        assert.ok((await items(id))[0]!.next > due, "the next time comes after the rejected one");
        assert.equal(writerCalls, 0);
    } finally {
        PocketApp.prototype.agentState = agentState;
        PocketApp.prototype.steeringUser = steeringUser;
        limited = false;
        script = undefined;
        drift = 0;
        await app.commands.cancelSchedule(id, owner(app), (await items(id))[0]!.id).catch(() => {});
    }
});

test("a schedule that is not agentic never meets the writer", async () => {
    behave = "write";
    writerCalls = 0;
    const id = await newSession(app, folder);

    await app.commands.schedule(id, owner(app), { when: "in 10m plain one", zone: "UTC" });
    await restartLater(11);
    await until(async () => (await scheduled(id)).length === 1, "the plain message");
    assert.match((await scheduled(id))[0]!, /\[scheduled\] plain one/);
    assert.equal(writerCalls, 0);
});

test("the writer's prompt is the owner's when set, and the default ships", () => {
    assert.match(DEFAULT_WRITER_PROMPT, /Your final answer is the message itself/);
    const shown = app.extensionSettings(owner(app), MODULE) as {
        fields: { name: string; default?: unknown }[];
    };

    assert.deepEqual(
        shown.fields.map((field) => field.name),
        ["model", "thinking", "prompt", "deadlineSeconds"],
    );
    assert.equal(
        shown.fields.find((field) => field.name === "prompt")?.default,
        DEFAULT_WRITER_PROMPT,
    );
});

test("the writer's session reading pages back through older entries, a bounded page at a time", async () => {
    const id = await newSession(app, folder);

    for (const word of ["alpha", "bravo", "charlie", "delta", "echo-word", "foxtrot"]) {
        await say(app, id, `say ${word}`);
    }

    const newest = await app.pip.readSession(id, { entries: 4, pages: true });
    const body = (text: string) => text.slice(text.indexOf("<session-output>"));

    assert.match(body(newest), /foxtrot/);
    assert.doesNotMatch(body(newest), /delta/);
    const before = Number(/\[older entries: read them with before (\d+)\]/.exec(newest)?.[1]);

    assert.ok(before > 0, "a note says how to read the page before");
    const older = await app.pip.readSession(id, { entries: 4, before, pages: true });

    assert.match(older, new RegExp(`Entries before ${before}:`));
    assert.doesNotMatch(body(older), /foxtrot/);
    assert.match(body(older), /delta/);
    // PiP's own read keeps its old shape: no paging note.
    assert.doesNotMatch(await app.pip.readSession(id, { entries: 4 }), /older entries/);

    // A bound keeps the newest entries and the note, which reads from the oldest entry kept.
    const whole = await app.pip.readSession(id, { entries: 40, pages: true });
    const bounded = await app.pip.readSession(id, {
        entries: 40,
        pages: true,
        maxChars: whole.length - 40,
    });

    assert.ok(bounded.length <= whole.length - 40, "the bound holds");
    assert.match(body(bounded), /foxtrot/, "the newest entry stays");
    assert.doesNotMatch(body(bounded), /alpha/, "the oldest entry goes");
    const from = Number(/\[older entries: read them with before (\d+)\]/.exec(bounded)?.[1]);

    assert.ok(from > 0, "the note stays");
    assert.match(
        body(await app.pip.readSession(id, { entries: 40, before: from, pages: true })),
        /alpha/,
        "the note reads what the bound left out",
    );
});

test("the bound holds after hidden values are taken out, and keeps the newest lines and the note", async () => {
    const id = await newSession(app, folder);
    const label = "a very long label for a short hidden value sixty chars long.";
    const remove = app.hidden.add({ value: "q7z!", label });

    try {
        for (const word of ["alpha", "bravo", "charlie"]) {
            await say(app, id, `say ${word}`);
        }

        // Each 4-character value becomes 62 characters: the text as read is 12 times longer.
        await say(app, id, `${"q7z! ".repeat(20)}NEWEST-END`);
        const read = (maxChars: number) =>
            app.pip.readSession(id, {
                entries: 40,
                pages: true,
                maxChars,
                redact: (text) => app.hidden.replace(text, id),
            });
        const bounded = await read(2_000);

        assert.ok(bounded.length <= 2_000, `the bound holds: ${bounded.length}`);
        assert.ok(!bounded.includes("q7z!"), "the hidden value is taken out");
        assert.doesNotMatch(
            bounded.slice(bounded.indexOf("<session-output>")),
            /alpha/,
            "the oldest entries go first",
        );
        assert.match(bounded, /echo: [^\n]*NEWEST-END/, "the newest entry stays whole");
        assert.match(bounded, /older entries: read them with before \d+\]$/, "the note stays");

        // The newest entry alone is longer than the bound: its start goes, never its end or the note.
        const trimmed = await read(800);

        assert.ok(trimmed.length <= 800, `the bound holds: ${trimmed.length}`);
        assert.match(trimmed, /earlier characters left out\]/);
        assert.match(trimmed, /NEWEST-END\n<\/session-output>/, "the newest line's end stays");
        assert.match(trimmed, /older entries: read them with before \d+\]$/, "the note stays");
        assert.ok(!trimmed.includes("q7z!"), "a cut leaves no part of a hidden value");

        // Over by fewer characters than the line that says what was cut: the bound still holds.
        const whole = await read(100_000);

        for (const over of [1, 5, 20]) {
            const near = await read(whole.length - over);

            assert.ok(near.length <= whole.length - over, `over by ${over}: ${near.length}`);
            assert.match(near, /older entries: read them with before \d+\]$/);
        }

        // A page of Pi's last answer: shorter until it fits as redacted, and its note reads on from where it ends.
        await say(app, id, `${"q7z! ".repeat(700)}ANSWER-END`);
        const answerPage = (answerFrom: number) =>
            app.pip.readSession(id, {
                answerFrom,
                pages: true,
                maxChars: 3_000,
                redact: (text) => app.hidden.replace(text, id),
            });
        const first = await answerPage(1);

        assert.ok(first.length <= 3_000, `the answer page fits: ${first.length}`);
        assert.ok(!first.includes("q7z!"));
        const next = Number(/answerFrom (\d+)\]/.exec(first)?.[1]);

        assert.ok(next > 1, "the note says where to read on");
        let at = next;
        let last = first;

        while (at > 0) {
            last = await answerPage(at);
            assert.ok(last.length <= 3_000, `a later answer page fits: ${last.length}`);
            at = Number(/answerFrom (\d+)\]/.exec(last)?.[1] ?? 0);
        }

        assert.match(last, /ANSWER-END/, "the pages reach the answer's end");

        // A long hidden value hidden after the answer came: the answer is paged as redacted, so no page shows part of it.
        const long = "LONGSECRET-".repeat(30);

        await say(app, id, `${`${long} `.repeat(60)}LONG-END`);
        const removeLong = app.hidden.add({ value: long, label: "long" });

        try {
            let from = 1;
            let pages = "";

            while (from > 0) {
                const shown = await answerPage(from);

                assert.ok(shown.length <= 3_000);
                assert.ok(!shown.includes("LONGSECRET"), `no part of the value at ${from}`);
                pages += shown;
                from = Number(/answerFrom (\d+)\]/.exec(shown)?.[1] ?? 0);
            }

            assert.match(pages, /LONG-END/);
        } finally {
            removeLong();
        }
    } finally {
        remove();
    }
});

test("an answer page that shrinks below a hidden value's length takes the whole value, never a part", async () => {
    const id = await newSession(app, folder);
    // Longer than the page the bound shrinks to, and hidden after the answer was stored, as a module hides one later.
    const long = "BIGSECRET-".repeat(330);

    await say(app, id, `${long}${"w9x# ".repeat(1_500)}SHRINK-END`);
    const removes = [
        app.hidden.add({ value: long, label: "big" }),
        app.hidden.add({
            value: "w9x#",
            label: "a very long label for a short hidden value sixty chars long.",
        }),
    ];

    try {
        let at = 1;
        let all = "";

        while (at > 0) {
            const shown = await app.pip.readSession(id, {
                answerFrom: at,
                pages: true,
                maxChars: 3_000,
                redact: (text) => app.hidden.replace(text, id),
            });

            assert.ok(shown.length <= 3_000, `fits: ${shown.length}`);
            // The session's title came from this message before the value was hidden: only the page counts here.
            const page = shown.slice(shown.indexOf("<session-output>"));

            assert.ok(!page.includes("BIGSECRET") && !page.includes("w9x#"), `no part at ${at}`);
            all += shown;
            at = Number(/answerFrom (\d+)\]/.exec(shown)?.[1] ?? 0);
        }

        assert.match(all, /\[big\]/, "the whole value shows as its label");
        assert.match(all, /SHRINK-END/);

        // Any start the writer makes up: the answer is paged as redacted, so no page shows a part of a value.
        for (const inside of [1, 7, 8, 9, 10, 11, 12, 1_000, 3_000]) {
            const shown = await app.pip.readSession(id, {
                answerFrom: inside,
                pages: true,
                maxChars: 3_000,
                redact: (text) => app.hidden.replace(text, id),
            });
            const page = shown.slice(shown.indexOf("<session-output>"));

            assert.ok(
                !page.includes("BIGSECRET") && !page.includes("w9x#"),
                `no part from ${inside}`,
            );
        }
    } finally {
        for (const remove of removes) {
            remove();
        }
    }
});

test("an answer page from any start shows no part of a value that overlaps itself", async () => {
    const id = await newSession(app, folder);

    // `ABAB` in `ABABAB…`: where its matches fall depends on where a slice starts.
    await say(app, id, `${"zQzQ".repeat(3_000)} OVERLAP-END`);
    const remove = app.hidden.add({ value: "zQzQzQ", label: "ov" });

    try {
        // Past `MAX_HIDDEN` (4096), a window around the start aligns its matches unlike the whole answer.
        for (const from of [
            1, 2, 3, 4_090, 4_091, 4_092, 4_093, 4_094, 4_095, 4_096, 4_097, 6_001,
        ]) {
            const shown = await app.pip.readSession(id, {
                answerFrom: from,
                pages: true,
                maxChars: 1_500,
                redact: (text) => app.hidden.replace(text, id),
            });
            const page = shown.slice(shown.indexOf("<session-output>"));

            assert.ok(shown.length <= 1_500, `fits: ${shown.length}`);
            assert.ok(!/zQzQ|QzQz/.test(page), `no part of the value from ${from}`);
        }
    } finally {
        remove();
    }
});

test("a hidden value in the instruction or the last message never reaches the writer", async () => {
    behave = "write";
    script = [];
    writerPrompts.length = 0;
    const id = await newSession(app, folder);

    try {
        await app.commands.schedule(id, owner(app), {
            when: `every 20m use ${SECRET} to check the build`,
            zone: "UTC",
            agentic: true,
        });
        // The last message, as a server that wrote it before would keep it.
        await app.harness.commit(async (tx) => {
            const doc = await tx.doc(ScheduleDoc, id);

            for (const item of Object.values(doc.items)) {
                item.lastSent = `last time: ${SECRET}`;
            }
        }, context);
        await restartLater(21);
        await until(() => writerPrompts.length >= 1, "the writer to start", 20_000);
        assert.ok(!writerPrompts[0]!.includes(SECRET), "the hidden value is taken out");
        assert.match(writerPrompts[0]!, /use \[secret TOKEN\] to check the build/);
        assert.match(writerPrompts[0]!, /last time: \[secret TOKEN\]/);
        await until(async () => (await scheduled(id)).length === 1, "the written message");
    } finally {
        script = undefined;

        for (const item of await items(id)) {
            await app.schedules.cancel(id, item.id);
        }
    }
});

test("the deadline bounds the model's check and every tool call, not only the model's answers", async () => {
    setDeadline(5);
    const problem = Providers.prototype.problem;
    const readSession = Pip.prototype.readSession;

    try {
        // The model's check never answers.
        Providers.prototype.problem = () => new Promise(() => {});
        behave = "write";
        let id = await newSession(app, folder);

        await app.commands.schedule(id, owner(app), {
            when: "in 10m stalled check",
            zone: "UTC",
            agentic: true,
        });
        await restartLater(11);
        await until(async () => (await scheduled(id)).length === 1, "the check's fallback", 30_000);
        assert.match((await scheduled(id))[0]!, /failed: it did not finish within 5 seconds\./);
        Providers.prototype.problem = problem;

        // The session's reading never answers.
        Pip.prototype.readSession = () => new Promise(() => {});
        script = [fauxToolCall("session_read", {})];
        id = await newSession(app, folder);
        await app.commands.schedule(id, owner(app), {
            when: "in 10m stalled read",
            zone: "UTC",
            agentic: true,
        });
        await restartLater(11);
        await until(async () => (await scheduled(id)).length === 1, "the read's fallback", 30_000);
        assert.match((await scheduled(id))[0]!, /failed: it did not finish within 5 seconds\./);
        assert.match((await scheduled(id))[0]!, /stalled read/);
    } finally {
        Providers.prototype.problem = problem;
        Pip.prototype.readSession = readSession;
        script = undefined;
        setDeadline(300);
    }
});

test("whether it may go out is asked again after the writer: its person lost the right to steer meanwhile", async () => {
    behave = "hang";
    script = [];
    writerCalls = 0;
    const id = await newSession(app, folder);
    const gus = (await addPerson(app, "Gus", "guest", undefined, folder)).user;

    try {
        await app.commands.schedule(id, gus, {
            when: "in 10m from Gus",
            zone: "UTC",
            agentic: true,
        });
        await restartLater(11);
        await until(() => writerCalls === 1, "the writer to start");
        // While it writes, Gus may only watch; the writer answers without reading again.
        app.config.giveRole(gus.id, "viewer");
        release?.();
        await until(async () => (await items(id)).length === 0, "the schedule to be cancelled");
        assert.deepEqual(await scheduled(id), [], "nothing went out");
        assert.ok(
            (await chat(id)).some(
                (line) =>
                    /which was cancelled: Gus can no longer steer here/.test(line) ||
                    /which was cancelled: they can no longer steer here/.test(line),
            ),
            "a line says why",
        );
    } finally {
        script = undefined;
    }
});

test("a writer that runs past the window's end still sends: the window was open when it started", async () => {
    behave = "hang";
    script = [];
    writerCalls = 0;
    const id = await newSession(app, folder);
    const hhmm = (at: number) => new Date(at).toISOString().slice(11, 16);
    const from = Math.ceil((Date.now() + ahead) / 60_000) * 60_000 + 60_000;

    try {
        await app.commands.schedule(id, owner(app), {
            when: `every 10m between ${hhmm(from)} and ${hhmm(from + 20 * 60_000)} check the build`,
            zone: "UTC",
            agentic: true,
        });
        await restartLater((from - (Date.now() + ahead)) / 60_000 + 1);
        await until(() => writerCalls === 1, "the writer to start in the window");
        // The writer takes so long that the window closes meanwhile.
        drift = 30 * 60_000;
        release?.();
        await until(async () => (await scheduled(id)).length === 1, "the message to go out");
        assert.match((await scheduled(id))[0]!, /WRITTEN: check the build/);
    } finally {
        script = undefined;
        drift = 0;
        await app.commands.cancelSchedule(id, owner(app), (await items(id))[0]!.id).catch(() => {});
    }
});

test("a writer reads no file once its person may no longer steer, and passes nothing on", async () => {
    behave = "write";
    writerCalls = 0;
    writerSaw.length = 0;
    const id = await newSession(app, folder);
    const gus = (await addPerson(app, "Gus2", "guest", undefined, folder)).user;
    const reads: string[] = [];
    const envFor = PocketApp.prototype.envFor;

    // The first file listing takes the right away: the read after it must not happen, and the listing goes nowhere.
    script = [fauxToolCall("list_files", {}), fauxToolCall("read_file", { path: "notes.txt" })];

    PocketApp.prototype.envFor = function (this: PocketApp, conversationId: ConversationId) {
        const env = envFor.call(this, conversationId);
        const config = this.config;

        return new Proxy(env, {
            get(target, key) {
                const value = Reflect.get(target, key, target) as unknown;

                if (key === "listDir" || key === "readTextFile") {
                    return async (...args: unknown[]) => {
                        reads.push(key);
                        const result = await (value as (...a: unknown[]) => Promise<unknown>).apply(
                            target,
                            args,
                        );

                        if (key === "listDir") {
                            config.giveRole(gus.id, "viewer");
                        }

                        return result;
                    };
                }

                return typeof value === "function"
                    ? (value as (...a: unknown[]) => unknown).bind(target)
                    : value;
            },
        });
    };

    try {
        await app.commands.schedule(id, gus, {
            when: "in 10m from Gus2",
            zone: "UTC",
            agentic: true,
        });
        await restartLater(11);
        await until(async () => (await items(id)).length === 0, "the schedule to end");
        assert.deepEqual(reads, ["listDir"], "no file is read after the right is gone");
        assert.equal(writerCalls, 1, "the listing never goes to the provider");
        assert.deepEqual(writerSaw, []);
        assert.deepEqual(await scheduled(id), [], "nothing went out");
    } finally {
        script = undefined;
        PocketApp.prototype.envFor = envFor;
    }
});

test("a writer starts no file operation once its person may no longer steer, also inside one tool", async () => {
    behave = "write";
    writerCalls = 0;
    writerSaw.length = 0;
    const id = await newSession(app, folder);
    const gus = (await addPerson(app, "Gus3", "guest", undefined, folder)).user;
    const reads: string[] = [];
    const envFor = PocketApp.prototype.envFor;

    // The right goes while read_file looks at the file: the read itself must not start.
    script = [fauxToolCall("read_file", { path: "notes.txt" })];

    PocketApp.prototype.envFor = function (this: PocketApp, conversationId: ConversationId) {
        const env = envFor.call(this, conversationId);
        const config = this.config;

        return new Proxy(env, {
            get(target, key) {
                const value = Reflect.get(target, key, target) as unknown;

                if (key === "fileInfo" || key === "readTextFile") {
                    return async (...args: unknown[]) => {
                        reads.push(key);
                        const result = await (value as (...a: unknown[]) => Promise<unknown>).apply(
                            target,
                            args,
                        );

                        if (key === "fileInfo") {
                            config.giveRole(gus.id, "viewer");
                        }

                        return result;
                    };
                }

                return typeof value === "function"
                    ? (value as (...a: unknown[]) => unknown).bind(target)
                    : value;
            },
        });
    };

    try {
        await app.commands.schedule(id, gus, {
            when: "in 10m from Gus3",
            zone: "UTC",
            agentic: true,
        });
        await restartLater(11);
        await until(async () => (await items(id)).length === 0, "the schedule to end");
        assert.deepEqual(reads, ["fileInfo"], "the file is not read after the right is gone");
        assert.equal(writerCalls, 1);
        assert.deepEqual(writerSaw, []);
        assert.deepEqual(await scheduled(id), [], "nothing went out");
    } finally {
        script = undefined;
        PocketApp.prototype.envFor = envFor;
    }
});

test("a restart after the window closed, while the writer worked, still sends that sending", async () => {
    behave = "hang";
    script = [];
    writerCalls = 0;
    const id = await newSession(app, folder);
    const hhmm = (at: number) => new Date(at).toISOString().slice(11, 16);
    const from = Math.ceil((Date.now() + ahead) / 60_000) * 60_000 + 60_000;

    try {
        await app.commands.schedule(id, owner(app), {
            when: `every 10m between ${hhmm(from)} and ${hhmm(from + 20 * 60_000)} check the build`,
            zone: "UTC",
            agentic: true,
        });
        await restartLater((from - (Date.now() + ahead)) / 60_000 + 1);
        await until(() => writerCalls === 1, "the writer to start in the window");
        // The server goes down while the writer works, and comes back after the window closed.
        behave = "write";
        release?.();
        await restartLater(40);
        await until(async () => (await scheduled(id)).length === 1, "the message to go out");
        assert.match((await scheduled(id))[0]!, /WRITTEN: check the build/);
    } finally {
        script = undefined;
        await app.commands.cancelSchedule(id, owner(app), (await items(id))[0]!.id).catch(() => {});
    }
});

test("a failed writer sends the whole instruction, however long the owner lets it be", async () => {
    behave = "fail";
    app.setExtensionSettings(owner(app), "schedules", { chars: 20_000 });

    try {
        const id = await newSession(app, folder);
        const instruction = `${"check each step of the long plan. ".repeat(450)}END-OF-INSTRUCTION`;

        assert.ok(instruction.length > 15_000);
        await app.commands.schedule(id, owner(app), {
            when: `in 10m ${instruction}`,
            zone: "UTC",
            agentic: true,
        });
        await restartLater(11);
        await until(async () => (await scheduled(id)).length === 1, "the fallback");
        const [sent] = await scheduled(id);

        assert.match(sent!, /failed: provider down\./);
        assert.match(sent!, /END-OF-INSTRUCTION/, "the instruction is not cut");
    } finally {
        app.setExtensionSettings(owner(app), "schedules", { chars: 4000 });
    }
});

test("whether it may go out is asked again after a shaper that gave nothing", async () => {
    const id = await newSession(app, folder);
    const gus = (await addPerson(app, "Gil", "guest", undefined, folder)).user;
    let started = false;
    let finish: (() => void) | undefined;

    await app.commands.schedule(id, gus, {
        when: "in 10m from Gil",
        zone: "UTC",
        agentic: true,
    });
    // Back 3 seconds before its time, so this shaper is in place when it goes out.
    await restartLater(10 - 3 / 60);
    // The newest shaper shapes: this one waits, then gives nothing, so the schedule's own text would go out.
    const stop = app.schedules.shapeMessage(async () => {
        started = true;
        await new Promise<void>((resolve) => {
            finish = resolve;
        });

        return undefined;
    });

    try {
        await until(() => started, "the shaper to start");
        app.config.giveRole(gus.id, "viewer");
        finish?.();
        await until(async () => (await items(id)).length === 0, "the schedule to be cancelled");
        assert.deepEqual(await scheduled(id), [], "nothing went out");
    } finally {
        stop();
    }
});
