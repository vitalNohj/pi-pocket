// A session's git branch: shown in its view as it changes, listed for the branch picker, and switched from the app.
import {
    addPerson,
    type App,
    cleanUp,
    fakeTab,
    newSession,
    openApp,
    owner,
    root,
    scriptedModel,
    until,
} from "./helpers.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { switchBranch } from "../src/server/branches.ts";
import { localAccess } from "../src/server/folder-access.ts";

let app: App;
const upstream = join(root, "upstream");
const repo = join(root, "clone");
const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=T", ...args], {
        cwd,
        encoding: "utf8",
    }).trim();

before(async () => {
    // A repository with a remote: main, a branch the clone follows, and one it has only as a remote branch.
    mkdirSync(upstream, { recursive: true });
    git(upstream, "init", "-q", "-b", "main");
    writeFileSync(join(upstream, "a.txt"), "a\n");
    git(upstream, "add", "-A");
    git(upstream, "commit", "-qm", "first");
    git(root, "clone", "-q", upstream, repo);
    git(repo, "branch", "old-idea");
    git(repo, "worktree", "add", "-q", join(root, "elsewhere"), "-b", "in-a-worktree");
    app = await openApp(scriptedModel());
});

after(async () => {
    await app?.close();
    cleanUp();
});

for (const [ending, suffix] of [
    ["space", " "],
    ["carriage return", "\r"],
] as const) {
    test(`branch preflight preserves a trailing ${ending} in Git paths`, async (t) => {
        if (process.platform === "win32") {
            return t.skip("these endings are not ordinary directory names on Windows");
        }

        const checkout = join(root, `checkout ${ending}${suffix}`);
        // Git itself treats a carriage return at the end of a gitfile path as part of the newline.
        const gitDir = join(root, `separate git dir ${ending} `);

        git(root, "clone", "-q", "--separate-git-dir", gitDir, upstream, checkout);
        git(checkout, "switch", "-qc", "next");
        writeFileSync(join(checkout, "a.txt"), "next\n");
        git(checkout, "commit", "-qam", "next");
        git(checkout, "switch", "-q", "main");
        git(checkout, "config", "filter.unused.required", "false");
        await switchBranch(checkout, { name: "next" });
        assert.equal(readFileSync(join(checkout, "a.txt"), "utf8"), "next\n");
    });
}

test("switching from the app changes the branch, tells Pi, and shows in the view", async () => {
    const id = await newSession(app, repo);
    const me = owner(app);
    const tab = fakeTab(id, me);

    await app.attach(tab.client);

    try {
        await until(() => tab.field("branch") !== undefined, "the first view");
        assert.deepEqual(tab.field("branch"), { branch: "main" });

        assert.deepEqual(await app.workspace.switchBranch(id, me, { name: "old-idea" }), {
            branch: "old-idea",
        });
        assert.equal(git(repo, "branch", "--show-current"), "old-idea");
        await until(
            () => (tab.field("branch") as { branch?: string })?.branch === "old-idea",
            "the view to show the new branch",
        );

        // One switched outside the app shows too, once the session is quiet and nothing else would update its view.
        await new Promise((resolve) => setTimeout(resolve, 500));
        git(repo, "switch", "-q", "main");
        await until(
            () => (tab.field("branch") as { branch?: string })?.branch === "main",
            "a switch made in a terminal to show",
            8000,
        );
    } finally {
        app.detach(tab.client);
    }
});

test("switching waits for git's say, a good name, and the right person", async () => {
    const id = await newSession(app, repo);
    const me = owner(app);

    await assert.rejects(app.workspace.switchBranch(id, me, { name: "in-a-worktree" }), {
        status: 409,
        message: /already (?:used by worktree|checked out at)/,
    });
    await assert.rejects(app.workspace.switchBranch(id, me, { name: "--force" }), { status: 400 });
    // What is to be followed must be a remote branch, never an option for git.
    await assert.rejects(
        app.workspace.switchBranch(id, me, { name: "x", track: "--discard-changes" }),
        { status: 400 },
    );
    // Changes git would overwrite stay, and so does the branch.
    git(repo, "switch", "-q", "old-idea");
    writeFileSync(join(repo, "a.txt"), "mine\n");
    git(repo, "commit", "-qam", "change a");
    git(repo, "switch", "-q", "main");
    writeFileSync(join(repo, "a.txt"), "uncommitted\n");

    try {
        await assert.rejects(app.workspace.switchBranch(id, me, { name: "old-idea" }), {
            status: 409,
            message: /would be overwritten/,
        });
        assert.equal(git(repo, "branch", "--show-current"), "main");
    } finally {
        git(repo, "checkout", "-q", "--", "a.txt");
    }

    const viewer = (await addPerson(app, "Vee", "viewer")).user;
    const invited = app.config.addUser("Ivy", "guest", [String(id)]).user;

    await assert.rejects(app.workspace.switchBranch(id, viewer, { name: "old-idea" }), {
        status: 403,
    });
    await assert.rejects(app.workspace.switchBranch(id, invited, { name: "old-idea" }), {
        status: 403,
    });
    await assert.rejects(app.workspace.branches(id, viewer), { status: 403 });
    assert.equal((await app.workspace.branches(id, invited)).head !== undefined, true);
});

test("a branch switch or Undo refuses when Pi starts working while the repository is read", async () => {
    const id = await newSession(app, repo);
    const me = owner(app);
    const real = app.isBusy.bind(app);
    let reads = 0;

    git(repo, "switch", "-q", "main");
    // Busy from the third time it is asked: the first checks pass, the last ones run after git read the repository.
    app.isBusy = (asked) => (asked === id ? ++reads > 1 : real(asked));

    try {
        await assert.rejects(app.workspace.switchBranch(id, me, { name: "old-idea" }), {
            status: 409,
            message: /Pi is working here/,
        });
        assert.equal(git(repo, "branch", "--show-current"), "main");
        assert.equal(reads, 2, "asked before the reads, and again right before git");

        writeFileSync(join(repo, "a.txt"), "undo me\n");
        reads = 0;
        await assert.rejects(app.workspace.revertChange(id, me, "a.txt"), {
            status: 409,
            message: /Pi is working here/,
        });
        assert.equal(readFileSync(join(repo, "a.txt"), "utf8"), "undo me\n", "the edit stays");
        assert.equal(reads, 2, "asked before the reads, and again right before git");
    } finally {
        app.isBusy = real;
        git(repo, "checkout", "-q", "--", "a.txt");
    }
});

test("a branch switch or Undo refuses when the session moved to another folder while the repository is read", async () => {
    const id = await newSession(app, repo);
    const me = owner(app);
    const realGit = localAccess.git;
    const realRunner = app.runnerOf.bind(app);
    let moved = false;

    git(repo, "switch", "-q", "main");

    // While git reads the repository's filter settings, the session moves to another computer at the same folder path,
    // as a move there leaves it.
    localAccess.git = async (cwd, args, options) => {
        const out = await realGit(cwd, args, options);

        if (args.includes("--get-regexp")) {
            moved = true;
        }

        return out;
    };

    app.runnerOf = (of) => (of === id && moved ? "elsewhere" : realRunner(of));

    try {
        await assert.rejects(app.workspace.switchBranch(id, me, { name: "old-idea" }), {
            status: 409,
            message: /moved to another folder/,
        });
        assert.equal(
            git(repo, "branch", "--show-current"),
            "main",
            "the old folder kept its branch",
        );

        writeFileSync(join(repo, "a.txt"), "undo me\n");
        moved = false;
        await assert.rejects(app.workspace.revertChange(id, me, "a.txt"), {
            status: 409,
            message: /moved to another folder/,
        });
        assert.equal(readFileSync(join(repo, "a.txt"), "utf8"), "undo me\n", "the edit stays");
    } finally {
        localAccess.git = realGit;
        app.runnerOf = realRunner;
        git(repo, "checkout", "-q", "--", "a.txt");
    }
});
