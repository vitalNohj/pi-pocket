// Agentic schedules: a hidden writer reads the session and writes each message; it never skips one, a restart never
// runs it a third time or sends twice, and with its module off the schedule sends its own text.
import {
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
import { execFileSync } from "node:child_process";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { ConversationId } from "@earendil-works/pi-durable";
import { ChatDoc, ScheduleDoc } from "../src/server/docs.ts";
import { DEFAULT_WRITER_PROMPT, gitRefusal } from "../src/server/extensions/agentic-schedules.ts";
import { Pip } from "../src/server/pip.ts";
import { Providers } from "../src/server/providers.ts";

const MODULE = "agentic-schedules";
const SECRET = "sk-very-secret-value-123";

/** What the writer does now, by the instruction it gets: each test sets it. */
let behave: "write" | "fail" | "slow" | "empty" | "hang" = "write";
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
        fauxToolCall("git", { args: ["-c", "core.pager=sh", "log"] }),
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

    app = await openApp(model, dataDir, () => Date.now() + offset);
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
    // It read the session and the file, with the hidden value taken out; nothing outside the folder; no unsafe git.
    assert.match(writerSaw[0]!, /make the build green/);
    assert.match(writerSaw[1]!, /the build is red; token \[secret TOKEN\]/);
    assert.ok(!writerSaw.join("\n").includes(SECRET), "the hidden value never reaches the writer");
    assert.match(writerSaw[2]!, /outside the session's folder/);
    assert.match(writerSaw[3]!, /git -c is not allowed/);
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

test("the writer's git takes only commands that read, and none of the options that run or write", () => {
    for (const args of [
        ["status"],
        ["log", "--oneline", "-5"],
        ["diff", "HEAD~1"],
        ["branch", "--list"],
        ["branch", "-a"],
        ["rev-parse", "HEAD"],
        ["blame", "README.md"],
    ]) {
        assert.equal(gitRefusal(args), undefined, args.join(" "));
    }

    for (const args of [
        ["push"],
        ["config", "user.name"],
        ["-c", "x=y", "log"],
        ["log", "-ccore.pager=sh"],
        ["diff", "--output=/tmp/x"],
        ["log", "--exec-path=/tmp"],
        ["status", "-C", "/"],
        ["log", "--git-dir=/x"],
        ["diff", "--ext-diff"],
        ["show", "--textconv"],
        ["branch", "new-name"],
        ["branch", "-D", "main"],
        ["diff", "--no-index", "/etc/passwd", "x"],
        // Abbreviations git would take for a refused option: refused, as any option not named whole.
        ["diff", "--outp=/home/u/.bashrc"],
        ["log", "-p", "--outpu=../x"],
        ["diff", "--orderf=/etc/passwd"],
        ["blame", "--conte=/etc/passwd", "a"],
        ["blame", "--ignore-revs-f=/etc/passwd", "a"],
        ["log", "--onel"],
        ["status", "--porc"],
        // Paths outside the folder: two make git diff compare files anywhere.
        ["diff", "--stat", "/etc/hostname", "/etc/os-release"],
        ["diff", "--", "../outside/a", "b"],
        ["show", "HEAD:../x"],
        // A signature check runs the program the configuration names.
        ["log", "--format=%G?"],
        ["log", "--pretty=format:%GS"],
    ]) {
        assert.notEqual(gitRefusal(args), undefined, args.join(" "));
    }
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
});

/** A repository at `path` with one commit, whose message is `subject`. */
function repository(path: string, subject: string): void {
    mkdirSync(path, { recursive: true });
    const git = (...args: string[]) =>
        execFileSync("git", ["-C", path, "-c", "user.name=t", "-c", "user.email=t@t", ...args], {
            stdio: "ignore",
        });

    git("init", "-q");
    writeFileSync(join(path, "file.txt"), `${subject}\n`);
    git("add", "file.txt");
    git("commit", "-q", "-m", subject);
}

/** Run one agentic sending in a new session at `cwd`, with the writer's tool calls `calls`; what it saw. */
async function writeOnce(cwd: string, calls: ReturnType<typeof fauxToolCall>[]): Promise<string[]> {
    behave = "write";
    script = calls;
    writerSaw.length = 0;

    try {
        const id = await newSession(app, cwd);

        await app.commands.schedule(id, owner(app), {
            when: "in 10m read the history",
            zone: "UTC",
            agentic: true,
        });
        await restartLater(11);
        await until(async () => (await scheduled(id)).length === 1, "the written message");

        return [...writerSaw];
    } finally {
        script = undefined;
    }
}

test("the writer's git reads only a repository that is the session's folder itself", async () => {
    const outer = join(root, "outer-repo");

    repository(outer, "OUTER-HISTORY");
    mkdirSync(join(outer, "sub"), { recursive: true });
    // A session in a folder of a bigger repository: git would find the one above.
    const [inside] = await writeOnce(join(outer, "sub"), [
        fauxToolCall("git", { args: ["log", "--oneline"] }),
    ]);

    assert.ok(inside !== undefined);
    assert.doesNotMatch(inside, /OUTER-HISTORY/);
    assert.match(inside, /not the top of a git repository/);

    // A linked worktree of that repository: its .git is a file that points to data outside the folder.
    const linked = join(work, "linked-worktree");

    execFileSync("git", ["-C", outer, "worktree", "add", "-q", linked], { stdio: "ignore" });
    const [worktree] = await writeOnce(linked, [
        fauxToolCall("git", { args: ["log", "--oneline"] }),
    ]);

    assert.doesNotMatch(worktree!, /OUTER-HISTORY/);
    assert.match(worktree!, /not a folder of its own in it/);

    // Objects borrowed from another repository, and a link out of .git: both refused.
    const borrows = join(work, "borrows");

    repository(borrows, "BORROWS");
    writeFileSync(
        join(borrows, ".git", "objects", "info", "alternates"),
        `${outer}/.git/objects\n`,
    );
    assert.match(
        (await writeOnce(borrows, [fauxToolCall("git", { args: ["status"] })]))[0]!,
        /alternates points to data elsewhere/,
    );
    const linksOut = join(work, "links-out");

    repository(linksOut, "LINKS-OUT");
    symlinkSync(join(outer, ".git", "refs", "heads"), join(linksOut, ".git", "refs", "outer"));
    assert.match(
        (await writeOnce(linksOut, [fauxToolCall("git", { args: ["status"] })]))[0]!,
        /\.git\/refs\/outer is a link/,
    );

    // The server's own GIT_DIR names another repository: git still reads the folder's.
    const own = join(work, "own-repo");

    repository(own, "OWN-HISTORY");
    const before = process.env.GIT_DIR;

    process.env.GIT_DIR = join(outer, ".git");

    try {
        const [read] = await writeOnce(own, [fauxToolCall("git", { args: ["log", "--oneline"] })]);

        assert.match(read!, /OWN-HISTORY/);
        assert.doesNotMatch(read!, /OUTER-HISTORY/);
    } finally {
        if (before === undefined) {
            delete process.env.GIT_DIR;
        } else {
            process.env.GIT_DIR = before;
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
    const gus = app.config.addUser("Gus", "guest").user;

    try {
        await app.commands.schedule(id, gus, {
            when: "in 10m from Gus",
            zone: "UTC",
            agentic: true,
        });
        await restartLater(11);
        await until(() => writerCalls === 1, "the writer to start");
        // While it writes, Gus may only watch; the writer answers without reading again.
        app.config.updateUser(gus.id, { role: "viewer" });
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
    const gus = app.config.addUser("Gil", "guest").user;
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
        app.config.updateUser(gus.id, { role: "viewer" });
        finish?.();
        await until(async () => (await items(id)).length === 0, "the schedule to be cancelled");
        assert.deepEqual(await scheduled(id), [], "nothing went out");
    } finally {
        stop();
    }
});
