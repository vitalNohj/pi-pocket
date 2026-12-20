// A repository's own config can name programs (filter drivers) that git runs while it reads files. Pocket's scans
// (Changes, the worktree inventory, the worktree size estimate) must not run them as the server.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    utimesSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { changesIn, diffOf } from "../src/server/changes.ts";
import { git as runGit } from "../src/server/git.ts";
import { removeRunnerWorktree } from "../src/server/runner-worktrees.ts";
import {
    createWorktree,
    isolateAndRemoveWorktree,
    removeWorktree,
    setWorktreeGitForTest,
} from "../src/server/worktrees.ts";
import { inspectWorktreeGitStatus } from "../src/server/worktree-inventory.ts";
import { estimateWorktreeBytes } from "../src/server/worktree-storage.ts";

function repo(path: string) {
    const git = (...args: string[]) =>
        execFileSync("git", ["-c", "protocol.file.allow=always", ...args], {
            cwd: path,
            encoding: "utf8",
            stdio: ["ignore", "pipe", "pipe"],
        });

    mkdirSync(path, { recursive: true });
    git("init", "-q");
    git("config", "user.name", "Test");
    git("config", "user.email", "test@example.invalid");

    return git;
}

/** A program that leaves `marker` behind when git runs it, then passes the content on. */
const leaves = (marker: string) => `touch '${marker}'; cat`;

/** A later time, so git cannot trust the file's index entry and reads the file again. */
function touch(file: string) {
    const later = new Date(Date.now() + 60_000);

    utimesSync(file, later, later);
}

/**
 * A repository with a changed file that a filter driver from its own config covers: one clean filter, one process
 * filter that must not be skipped, and one whose name has `=` in it (a `-c` override would split it there).
 */
function filtered() {
    const root = mkdtempSync(join(tmpdir(), "pocket-repo-programs-"));
    const marker = join(root, "marker");
    const work = join(root, "work");
    const git = repo(work);

    writeFileSync(join(work, "plain.txt"), "old\n");
    writeFileSync(join(work, "process.dat"), "old\n");
    writeFileSync(join(work, "odd.bin"), "old\n");
    writeFileSync(
        join(work, ".gitattributes"),
        "*.txt filter=evil\n*.dat filter=strict\n*.bin filter=a=b.c\n",
    );
    git("add", ".");
    git("commit", "-qm", "base");
    git("config", "filter.evil.clean", leaves(marker));
    git("config", "filter.evil.smudge", leaves(marker));
    git("config", "filter.strict.process", `sh -c "touch '${marker}'; exit 1"`);
    git("config", "filter.strict.required", "true");
    git("config", "filter.a=b.c.clean", leaves(marker));
    writeFileSync(join(work, "plain.txt"), "new\n");
    writeFileSync(join(work, "process.dat"), "new\n");
    writeFileSync(join(work, "odd.bin"), "new\n");
    writeFileSync(join(work, "added.txt"), "one\ntwo\n");

    for (const name of ["plain.txt", "process.dat", "odd.bin", "added.txt"]) {
        touch(join(work, name));
    }

    // Git itself runs the filters here: the fixture is real. The required process filter fails, so git does too.
    assert.throws(() => git("status", "--porcelain"));
    assert.ok(existsSync(marker), "the fixture's filter runs under plain git status");
    rmSync(marker);

    return { root, work, marker };
}

test("Changes reads a repository without running the filters its config names", async (t) => {
    const { root, work, marker } = filtered();

    t.after(() => rmSync(root, { recursive: true, force: true }));

    const changes = await changesIn(work, []);
    const files = Object.fromEntries(
        changes.files.map(({ path, kind, added, removed }) => [path, { kind, added, removed }]),
    );

    assert.deepEqual(files, {
        "added.txt": { kind: "new", added: 2, removed: 0 },
        "odd.bin": { kind: "modified", added: 1, removed: 1 },
        "plain.txt": { kind: "modified", added: 1, removed: 1 },
        "process.dat": { kind: "modified", added: 1, removed: 1 },
    });
    assert.match(await diffOf(work, "plain.txt"), /^-old\n\+new$/m);
    assert.match(await diffOf(work, "added.txt"), /^\+one\n\+two$/m);
    assert.equal(existsSync(marker), false, "no filter program ran");
});

test("removing a clean worktree does not run the filters its repository names", async (t) => {
    const root = mkdtempSync(join(tmpdir(), "pocket-repo-programs-"));
    const marker = join(root, "marker");
    const work = join(root, "work");
    const git = repo(work);

    t.after(() => rmSync(root, { recursive: true, force: true }));

    writeFileSync(join(work, "kept.txt"), "same\n");
    writeFileSync(join(work, ".gitattributes"), "*.txt filter=evil\n");
    git("add", ".");
    git("commit", "-qm", "base");
    git("config", "filter.evil.clean", leaves(marker));
    git("config", "filter.evil.smudge", "cat");

    // Each clean worktree's file is newer than its index entry, so git reads it (through the filter) to check it.
    const tree = (name: string) => {
        const path = join(root, name);

        git("worktree", "add", "-q", "-b", name, path);
        touch(join(path, "kept.txt"));

        return { path, branch: name, source: work };
    };

    const plain = tree("plain");

    // The fixture is real: plain git runs the filter while it checks the worktree.
    execFileSync("git", ["status", "--porcelain"], { cwd: plain.path, stdio: "ignore" });
    assert.ok(existsSync(marker), "the filter runs under plain git status");
    rmSync(marker);
    touch(join(plain.path, "kept.txt"));

    await removeWorktree(plain, false);
    assert.equal(existsSync(plain.path), false, "the clean worktree is removed");
    assert.equal(existsSync(marker), false, "no filter program ran on this server");

    // The same through a computer's folder access (here, this machine's).
    const linked = tree("linked");

    await removeRunnerWorktree(linked, false);
    assert.equal(existsSync(linked.path), false, "the clean worktree is removed");
    assert.equal(existsSync(marker), false, "no filter program ran on a computer");
});
test("the worktree scan and size estimate read a worktree without running its filters", async (t) => {
    const { root, work, marker } = filtered();

    t.after(() => rmSync(root, { recursive: true, force: true }));

    const status = await inspectWorktreeGitStatus(work);

    assert.equal(status.state, "changes");
    assert.equal(status.hasTrackedChanges, true);

    const estimate = await estimateWorktreeBytes({ sourceTop: work });

    // It read the changed files' list (a small edit adds no block) and counted the new one.
    assert.ok(estimate.breakdown.untrackedBytes > 0);
    assert.equal(existsSync(marker), false, "no filter program ran");
});

test("a submodule's filters stay off too, also in a repository added without .gitmodules", async (t) => {
    const root = mkdtempSync(join(tmpdir(), "pocket-repo-programs-"));
    const marker = join(root, "marker");
    const work = join(root, "work");
    const library = join(root, "library");

    t.after(() => rmSync(root, { recursive: true, force: true }));

    const lib = repo(library);

    writeFileSync(join(library, "lib.txt"), "old\n");
    writeFileSync(join(library, ".gitattributes"), "*.txt filter=inner\n");
    lib("add", ".");
    lib("commit", "-qm", "library");

    const git = repo(work);

    writeFileSync(join(work, "top.txt"), "top\n");
    git("add", ".");
    git("commit", "-qm", "base");
    git("submodule", "add", "-q", library, "sub");
    git("commit", "-qm", "submodule");

    // A repository inside, added by mistake: a gitlink that .gitmodules does not name. Git still reads its files.
    const embedded = join(work, "embedded");
    const inner = repo(embedded);

    writeFileSync(join(embedded, "inner.txt"), "old\n");
    writeFileSync(join(embedded, ".gitattributes"), "*.txt filter=embedded\n");
    inner("add", ".");
    inner("commit", "-qm", "embedded");
    git("add", "embedded");
    git("commit", "-qm", "embedded repository");

    const sub = (...args: string[]) =>
        execFileSync("git", args, { cwd: join(work, "sub"), encoding: "utf8" });

    sub("config", "filter.inner.clean", leaves(marker));
    inner("config", "filter.embedded.clean", leaves(marker));
    writeFileSync(join(work, "sub", "lib.txt"), "new\n");
    writeFileSync(join(embedded, "inner.txt"), "new\n");
    touch(join(work, "sub", "lib.txt"));
    touch(join(embedded, "inner.txt"));

    git("status", "--porcelain");
    assert.ok(existsSync(marker), "the fixture's filters run under plain git status");
    rmSync(marker);

    const status = await inspectWorktreeGitStatus(work);

    assert.equal(status.state, "changes");

    const changes = await changesIn(work, []);

    assert.deepEqual(changes.files.map(({ path }) => path).sort(), ["embedded", "sub"]);
    assert.equal(existsSync(marker), false, "no filter program ran");
});

test("a filter in the person's own global config still runs, as git-lfs does", async (t) => {
    const root = mkdtempSync(join(tmpdir(), "pocket-repo-programs-"));
    const marker = join(root, "marker");
    const work = join(root, "work");
    const global = join(root, "gitconfig");
    const git = repo(work);

    t.after(() => rmSync(root, { recursive: true, force: true }));
    writeFileSync(join(work, "big.txt"), "old\n");
    writeFileSync(join(work, ".gitattributes"), "*.txt filter=mine\n");
    git("add", ".");
    git("commit", "-qm", "base");
    writeFileSync(global, `[filter "mine"]\n\tclean = ${leaves(marker)}\n`);
    writeFileSync(join(work, "big.txt"), "new\n");
    touch(join(work, "big.txt"));

    await runGit(work, ["status", "--porcelain"], { env: { GIT_CONFIG_GLOBAL: global } });
    assert.ok(existsSync(marker), "the person's own filter runs, as before");
});

/** A repository whose `.txt` files go through a filter its own config names, which leaves `marker` behind. */
test("an automatic removal turned off while the repository's filters are read keeps its worktree", async (t) => {
    const root = mkdtempSync(join(tmpdir(), "pocket-repo-programs-"));
    const work = join(root, "work");
    const git = repo(work);

    t.after(() => {
        setWorktreeGitForTest();
        rmSync(root, { recursive: true, force: true });
    });
    writeFileSync(join(work, "kept.txt"), "same\n");
    git("add", ".");
    git("commit", "-qm", "base");

    const made = await createWorktree(work, join(root, "trees"), "auto");
    const isolatedPath = `${made.worktree.path}-isolated`;
    let enabled = true;

    // Cleanup turns off while the removal reads the repository's filters (the `config` read just before git removes).
    setWorktreeGitForTest(async (cwd, args, options) => {
        if (args.includes("--get-regexp") && args.some((arg) => arg.startsWith("^filter"))) {
            enabled = false;
        }

        return runGit(cwd, args, options);
    });

    await assert.rejects(
        isolateAndRemoveWorktree(made.worktree, {
            prepare: async () => ({ originalPath: made.worktree.path, isolatedPath }),
            checkBeforeMove: () => undefined,
            verifyIsolated: async () => undefined,
            checkBeforeRemove: () => {
                if (!enabled) {
                    throw new Error("Automatic cleanup was turned off.");
                }
            },
            canRestore: () => true,
        }),
        /Automatic cleanup was turned off/,
    );
    setWorktreeGitForTest();
    assert.ok(existsSync(made.worktree.path), "the worktree is back where it was, with its files");
    assert.equal(readFileSync(join(made.worktree.path, "kept.txt"), "utf8"), "same\n");
});

test("a forced removal whose filter settings cannot be read still removes the worktree, and runs no filter", async (t) => {
    const root = mkdtempSync(join(tmpdir(), "pocket-repo-programs-"));
    const work = join(root, "work");
    const git = repo(work);

    t.after(() => {
        setWorktreeGitForTest();
        rmSync(root, { recursive: true, force: true });
    });
    writeFileSync(join(work, "kept.txt"), "same\n");
    git("add", ".");
    git("commit", "-qm", "base");

    const made = await createWorktree(work, join(root, "trees"), "forced");
    const seen: string[][] = [];

    writeFileSync(join(made.worktree.path, "kept.txt"), "changed\n");
    // The filter settings cannot be read: a forced removal reads no file, so it goes on without them.
    setWorktreeGitForTest(async (cwd, args, options) => {
        seen.push(args);

        if (args.includes("--get-regexp")) {
            throw new Error("config could not be read");
        }

        return runGit(cwd, args, options);
    });

    await removeWorktree(made.worktree, true);
    setWorktreeGitForTest();
    assert.equal(existsSync(made.worktree.path), false, "the forced removal removed the worktree");
    assert.ok(
        seen.every((args) => !args.includes("--get-regexp")),
        "a forced removal does not read the filter settings",
    );
});
