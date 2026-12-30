// A repository's own config can name programs (filter drivers) that git runs while it reads files. Pocket's scans
// (Changes, the worktree inventory, the worktree size estimate) must not run them as the server.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    realpathSync,
    rmSync,
    utimesSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
    changesFromSaved,
    changesIn,
    diffOf,
    revertFile,
    sharedFreshRead,
} from "../src/server/changes.ts";
import { HttpError } from "../src/server/errors.ts";
import { GitError, git as runGit, repoFilterNames } from "../src/server/git.ts";
import { switchBranch } from "../src/server/branches.ts";
import { type FolderAccess, localAccess } from "../src/server/folder-access.ts";
import {
    createRunnerWorktree,
    localWorktrees,
    removeRunnerWorktree,
} from "../src/server/runner-worktrees.ts";
import {
    createWorktree,
    isolateAndRemoveWorktree,
    removeWorktree,
    setWorktreeGitForTest,
    worktreeReportFacts,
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

test("Undo refuses a file whose filter the repository names, and puts back any other file", async (t) => {
    const root = mkdtempSync(join(tmpdir(), "pocket-repo-programs-"));
    const marker = join(root, "marker");
    const work = join(root, "work");
    const git = repo(work);

    t.after(() => rmSync(root, { recursive: true, force: true }));

    writeFileSync(join(work, "kept.txt"), "old\n");
    writeFileSync(join(work, "free.md"), "old\n");
    writeFileSync(join(work, ".gitattributes"), "*.txt filter=evil\n");
    git("add", ".");
    git("commit", "-qm", "base");
    git("config", "filter.evil.clean", leaves(marker));
    git("config", "filter.evil.smudge", leaves(marker));
    writeFileSync(join(work, "kept.txt"), "new\n");
    writeFileSync(join(work, "free.md"), "new\n");
    touch(join(work, "kept.txt"));
    touch(join(work, "free.md"));

    // Putting kept.txt back writes it through the smudge filter, which Pocket keeps off: git must do it, not Pocket.
    await assert.rejects(revertFile(work, "kept.txt"), /"evil" filter.*undo it with git/);
    assert.equal(
        readFileSync(join(work, "kept.txt"), "utf8"),
        "new\n",
        "the file is left as it was",
    );

    assert.equal(await revertFile(work, "free.md"), "modified");
    assert.equal(readFileSync(join(work, "free.md"), "utf8"), "old\n");
    assert.equal(existsSync(marker), false, "no filter program ran");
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

test(
    "filter discovery keeps a trailing carriage return in a POSIX repository path",
    { skip: process.platform === "win32" },
    async (t) => {
        const root = mkdtempSync(join(tmpdir(), "pocket-repo-programs-"));

        t.after(() => rmSync(root, { recursive: true, force: true }));
        const work = join(root, "work\r");
        const git = repo(work);
        const embedded = join(work, "embedded");
        const inner = repo(embedded);

        inner("commit", "--allow-empty", "-qm", "embedded");
        inner("config", "filter.embedded.required", "true");
        git("add", "embedded");

        assert.deepEqual(await repoFilterNames(runGit, work), new Set(["embedded"]));
    },
);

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
function filteredRepo() {
    const root = mkdtempSync(join(tmpdir(), "pocket-repo-programs-"));
    const marker = join(root, "marker");
    const work = join(root, "work");
    const git = repo(work);

    writeFileSync(join(work, "kept.txt"), "base\n");
    writeFileSync(join(work, "free.md"), "base\n");
    writeFileSync(join(work, ".gitattributes"), "*.txt filter=evil\n");
    git("add", ".");
    git("commit", "-qm", "base");
    git("config", "filter.evil.clean", leaves(marker));
    git("config", "filter.evil.smudge", leaves(marker));

    return { root, marker, work, git };
}

test("a worktree is not made from a repository whose own filter covers its files, here or on a computer", async (t) => {
    const { root, marker, work, git } = filteredRepo();

    t.after(() => rmSync(root, { recursive: true, force: true }));

    // A changed file, so the uncommitted changes are stored too (`stash create`), and none of it runs the filter.
    writeFileSync(join(work, "free.md"), "changed\n");
    touch(join(work, "kept.txt"));

    // Checking the files out writes kept.txt through the smudge filter, which Pocket does not run.
    await assert.rejects(
        createWorktree(work, join(root, "trees"), "here"),
        /"evil" filter, which Pocket does not run: make the worktree with git/,
    );
    await assert.rejects(
        createRunnerWorktree(work, join(root, "trees"), "there", localWorktrees),
        /"evil" filter, which Pocket does not run: make the worktree with git/,
    );
    assert.equal(existsSync(marker), false, "no filter program ran");
    // Nothing is left of either attempt: no registration, no pocket branch.
    assert.equal(git("worktree", "list", "--porcelain").match(/^worktree /gm)?.length, 1);
    assert.equal(git("branch", "--list", "pocket/*").trim(), "");
});

test("a branch switch that would write a file through the repository's own filter is refused, and changes nothing", async (t) => {
    const { root, marker, work, git } = filteredRepo();

    t.after(() => rmSync(root, { recursive: true, force: true }));

    // Smudge with cat to set the fixture up: the branch changes the filtered file and a plain one.
    git("switch", "-qc", "other");
    writeFileSync(join(work, "kept.txt"), "other\n");
    writeFileSync(join(work, "free.md"), "other\n");
    git("-c", "filter.evil.clean=cat", "commit", "-qam", "other");
    git("-c", "filter.evil.smudge=cat", "switch", "-q", "-");
    git("switch", "-qc", "plain");
    writeFileSync(join(work, "free.md"), "plain\n");
    git("-c", "filter.evil.clean=cat", "commit", "-qam", "plain");
    git("-c", "filter.evil.smudge=cat", "switch", "-q", "-");
    rmSync(marker, { force: true });

    const before = git("branch", "--show-current").trim();

    await assert.rejects(
        switchBranch(work, { name: "other" }),
        /"evil" filter, which Pocket does not run: switch the branch with git/,
    );
    assert.equal(git("branch", "--show-current").trim(), before);
    assert.equal(readFileSync(join(work, "free.md"), "utf8"), "base\n", "no file was written");
    assert.equal(readFileSync(join(work, "kept.txt"), "utf8"), "base\n");

    // A branch that changes no filtered file switches as before, and so does a new branch from here.
    await switchBranch(work, { name: "plain" });
    assert.equal(readFileSync(join(work, "free.md"), "utf8"), "plain\n");
    await switchBranch(work, { name: "fresh", create: true });
    assert.equal(git("branch", "--show-current").trim(), "fresh");
    assert.equal(existsSync(marker), false, "no filter program ran");
});

test("a branch switch that only deletes a filtered file goes ahead, and one that renames it is refused", async (t) => {
    const { root, marker, work, git } = filteredRepo();

    t.after(() => rmSync(root, { recursive: true, force: true }));

    const first = git("branch", "--show-current").trim();

    git("switch", "-qc", "without");
    git("rm", "-qf", "kept.txt");
    git("commit", "-qm", "without");
    git("-c", "filter.evil.smudge=cat", "switch", "-qc", "renamed", first);
    git("-c", "filter.evil.clean=cat", "mv", "kept.txt", "moved.txt");
    git("-c", "filter.evil.clean=cat", "commit", "-qm", "renamed");
    git("-c", "filter.evil.smudge=cat", "-c", "filter.evil.clean=cat", "switch", "-qf", first);
    rmSync(marker, { force: true });

    // The file comes out under its new name, through the filter.
    await assert.rejects(switchBranch(work, { name: "renamed" }), /"evil" filter/);
    assert.equal(readFileSync(join(work, "kept.txt"), "utf8"), "base\n");

    await switchBranch(work, { name: "without" });
    assert.equal(git("branch", "--show-current").trim(), "without");
    assert.equal(existsSync(join(work, "kept.txt")), false);

    // The way back writes it again.
    await assert.rejects(switchBranch(work, { name: first }), /"evil" filter/);
    assert.equal(git("branch", "--show-current").trim(), "without");
    assert.equal(existsSync(marker), false, "no filter program ran");
});

test("a worker's merge note runs no merge driver or filter the repository names", async (t) => {
    const root = mkdtempSync(join(tmpdir(), "pocket-repo-programs-"));
    const marker = join(root, "marker");
    const work = join(root, "work");
    const git = repo(work);

    t.after(() => rmSync(root, { recursive: true, force: true }));
    writeFileSync(join(work, "shared.txt"), "base\n");
    writeFileSync(join(work, "odd.bin"), "base\n");
    // One driver has `=` in its name: a `-c` setting would be split there.
    writeFileSync(join(work, ".gitattributes"), "*.txt merge=evil\n*.bin merge=a=b\n");
    git("add", ".");
    git("commit", "-qm", "base");

    const made = await createWorktree(work, join(root, "trees"), "worker");
    const tree = (...args: string[]) =>
        execFileSync("git", args, { cwd: made.worktree.path, encoding: "utf8" });

    writeFileSync(join(made.worktree.path, "shared.txt"), "worker\n");
    writeFileSync(join(made.worktree.path, "odd.bin"), "worker\n");
    tree("commit", "-qam", "worker");
    writeFileSync(join(work, "shared.txt"), "source\n");
    writeFileSync(join(work, "odd.bin"), "source\n");
    git("commit", "-qam", "source");
    git("config", "merge.evil.driver", `touch '${marker}'; cp %B %A`);
    git("config", "merge.a=b.driver", `touch '${marker}'; cp %B %A`);

    // The fixture is real: git runs the driver for this merge.
    git("merge-tree", "--write-tree", "--name-only", "--no-messages", "HEAD", made.worktree.branch);
    assert.ok(existsSync(marker), "the driver runs under plain git merge-tree");
    rmSync(marker);

    const facts = await worktreeReportFacts(made.worktree);

    assert.deepEqual(facts?.files, ["odd.bin", "shared.txt"]);
    // A file whose driver is off counts as a conflict.
    assert.match(facts?.mergeNote ?? "", /Merge conflict on: odd\.bin, shared\.txt/);
    assert.equal(existsSync(marker), false, "no merge driver ran");
});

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

    await assert.rejects(
        isolateAndRemoveWorktree(made.worktree, {
            prepare: async () => ({ originalPath: made.worktree.path, isolatedPath }),
            checkBeforeMove: () => undefined,
            // Cleanup turns off while the save reads the repository's filters, just before the last check.
            verifyIsolated: async (path) => {
                await repoFilterNames(runGit, path);
                enabled = false;
            },
            checkBeforeRemove: () => {
                if (!enabled) {
                    throw new Error("Automatic cleanup was turned off.");
                }
            },
            canRestore: async () => true,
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

test("a branch switch from a subfolder checks its files from the top, and the last check runs right before git", async (t) => {
    const { root, marker, work, git } = filteredRepo();

    t.after(() => rmSync(root, { recursive: true, force: true }));

    // The filtered file lives in a subfolder, and the session runs in another one.
    mkdirSync(join(work, "deep"));
    mkdirSync(join(work, "sub"));
    writeFileSync(join(work, "deep", "kept.txt"), "base\n");
    writeFileSync(join(work, "sub", "note.md"), "base\n");
    git("-c", "filter.evil.clean=cat", "add", ".");
    git("-c", "filter.evil.clean=cat", "commit", "-qm", "folders");
    git("switch", "-qc", "other");
    writeFileSync(join(work, "deep", "kept.txt"), "other\n");
    git("-c", "filter.evil.clean=cat", "commit", "-qam", "other");
    git("-c", "filter.evil.smudge=cat", "switch", "-q", "-");
    git("switch", "-qc", "plain");
    writeFileSync(join(work, "sub", "note.md"), "plain\n");
    git("-c", "filter.evil.clean=cat", "commit", "-qam", "plain");
    git("-c", "filter.evil.smudge=cat", "switch", "-q", "-");
    rmSync(marker, { force: true });

    const sub = join(work, "sub");
    const before = git("branch", "--show-current").trim();

    await assert.rejects(
        switchBranch(sub, { name: "other" }),
        /"evil" filter, which Pocket does not run: switch the branch with git/,
    );
    assert.equal(
        readFileSync(join(work, "deep", "kept.txt"), "utf8"),
        "base\n",
        "no file was written",
    );

    // Who may switch it is checked after the filter settings are read: a refusal there switches nothing.
    let read = false;
    const reading: FolderAccess = {
        ...localAccess,
        git: async (cwd, args, options) => {
            if (args.includes("--get-regexp")) {
                read = true;
            }

            return localAccess.git(cwd, args, options);
        },
    };

    await assert.rejects(
        switchBranch(sub, { name: "plain" }, reading, () => {
            if (read) {
                throw new Error("No longer the driver.");
            }
        }),
        /No longer the driver/,
    );
    assert.equal(git("branch", "--show-current").trim(), before);
    assert.equal(readFileSync(join(work, "sub", "note.md"), "utf8"), "base\n");
    assert.equal(existsSync(marker), false, "no filter program ran");
});

test("the branch switch check needs no git newer than 2.39, and leaves no index of its own behind", async (t) => {
    const { root, marker, work, git } = filteredRepo();

    t.after(() => rmSync(root, { recursive: true, force: true }));

    // The other branch makes free.md filtered through its own .gitattributes: only that side's attributes see it.
    git("switch", "-qc", "other");
    writeFileSync(join(work, ".gitattributes"), "*.txt filter=evil\n*.md filter=evil\n");
    writeFileSync(join(work, "free.md"), "other\n");
    git("-c", "filter.evil.clean=cat", "commit", "-qam", "other");
    git("-c", "filter.evil.smudge=cat", "switch", "-q", "-");
    rmSync(marker, { force: true });

    const before = git("branch", "--show-current").trim();
    // Git 2.39 (Debian 12, under the Docker image) has no `check-attr --source`: it stops with its usage, exit 129.
    const old: FolderAccess = {
        ...localAccess,
        git: async (cwd, args, options) => {
            if (args.some((arg) => arg.startsWith("--source")) && args.includes("check-attr")) {
                throw new GitError("error: unknown option `source'", 129);
            }

            return localAccess.git(cwd, args, options);
        },
    };

    await assert.rejects(
        switchBranch(work, { name: "other" }, old),
        /"evil" filter, which Pocket does not run: switch the branch with git/,
    );
    assert.equal(git("branch", "--show-current").trim(), before);
    assert.equal(readFileSync(join(work, "free.md"), "utf8"), "base\n", "no file was written");
    assert.equal(existsSync(marker), false, "no filter program ran");

    const gitDir = git("rev-parse", "--absolute-git-dir").trim();

    assert.deepEqual(
        readdirSync(gitDir).filter((name) => name.startsWith("pocket-attributes-")),
        [],
        "the index the check read into is gone",
    );
    assert.equal(
        git("status", "--porcelain").trim(),
        "",
        "the repository's own index is as it was",
    );
});

test("a refused worktree leaves another worktree whose drive is away still registered", async (t) => {
    const { root, work, git } = filteredRepo();

    t.after(() => rmSync(root, { recursive: true, force: true }));

    // A worktree on a drive that is away: its folder is gone, and git keeps its registration until a prune.
    const away = join(root, "away");

    git("-c", "filter.evil.smudge=cat", "worktree", "add", "-q", "-b", "away", away);
    rmSync(away, { recursive: true, force: true });
    git("config", "gc.worktreePruneExpire", "now");

    await assert.rejects(
        createWorktree(work, join(root, "trees"), "here"),
        /"evil" filter, which Pocket does not run: make the worktree with git/,
    );
    await assert.rejects(
        createRunnerWorktree(work, join(root, "trees"), "there", localWorktrees),
        /"evil" filter, which Pocket does not run: make the worktree with git/,
    );
    // Git names the folder by its real path (on macOS the temporary folder is under /private).
    const listed = git("worktree", "list", "--porcelain")
        .split("\n")
        .filter((line) => line.startsWith("worktree "))
        .map((line) => line.slice("worktree ".length));

    assert.ok(
        listed.includes(join(realpathSync(root), "away")),
        `the away worktree is still registered: ${listed.join(", ")}`,
    );
    assert.equal(git("branch", "--list", "pocket/*").trim(), "");
});

test("Undo checks who may undo it after it reads the repository, right before the file changes", async (t) => {
    const root = mkdtempSync(join(tmpdir(), "pocket-repo-programs-"));
    const work = join(root, "work");
    const git = repo(work);

    t.after(() => rmSync(root, { recursive: true, force: true }));
    writeFileSync(join(work, "kept.txt"), "base\n");
    git("add", ".");
    git("commit", "-qm", "base");
    writeFileSync(join(work, "kept.txt"), "edited\n");
    writeFileSync(join(work, "new.txt"), "new\n");

    // The check fails once the filter settings were read: the last read before the file changes.
    let read = false;
    const reading: FolderAccess = {
        ...localAccess,
        git: async (cwd, args, options) => {
            if (args.includes("--get-regexp")) {
                read = true;
            }

            return localAccess.git(cwd, args, options);
        },
    };

    const check = () => {
        if (read) {
            throw new Error("Pi is working here.");
        }
    };

    await assert.rejects(revertFile(work, "kept.txt", false, reading, check), /Pi is working here/);
    assert.equal(readFileSync(join(work, "kept.txt"), "utf8"), "edited\n", "the edit stays");

    // A new file goes with no filter read: the check still runs right before it does.
    let asked = 0;

    await assert.rejects(
        revertFile(work, "new.txt", false, localAccess, () => {
            asked++;

            throw new Error("No longer the driver.");
        }),
        /No longer the driver/,
    );
    assert.equal(asked, 1);
    assert.ok(existsSync(join(work, "new.txt")), "the new file stays");

    await revertFile(work, "kept.txt", false, localAccess, () => undefined);
    assert.equal(readFileSync(join(work, "kept.txt"), "utf8"), "base\n");
});

test("Undo of a staged new file asks again before it deletes the file, and says what it did when it may not", async (t) => {
    const root = mkdtempSync(join(tmpdir(), "pocket-repo-programs-"));
    const work = join(root, "work");
    const git = repo(work);

    t.after(() => rmSync(root, { recursive: true, force: true }));
    writeFileSync(join(work, "kept.txt"), "base\n");
    git("add", ".");
    git("commit", "-qm", "base");
    writeFileSync(join(work, "added.txt"), "added\n");
    git("add", "added.txt");

    // Pi starts working, and edits the file, while git takes it out of the index.
    let working = false;
    let edit = true;
    const during: FolderAccess = {
        ...localAccess,
        git: async (cwd, args, options) => {
            const out = await localAccess.git(cwd, args, options);

            if (args.includes("rm")) {
                working = true;

                if (edit) {
                    writeFileSync(join(work, "added.txt"), "edited by Pi\n");
                }
            }

            return out;
        },
    };

    const check = () => {
        if (working) {
            throw new HttpError(409, "Pi is working here.");
        }
    };

    const refused = {
        status: 409,
        message: "Pi is working here. The file is no longer staged, but Pocket did not delete it.",
    };

    await assert.rejects(revertFile(work, "added.txt", false, during, check), refused);
    assert.equal(readFileSync(join(work, "added.txt"), "utf8"), "edited by Pi\n");
    assert.equal(git("status", "--porcelain").trim(), "?? added.txt");

    // Deleted by hand after it was staged: the message does not say that it is there.
    git("add", "added.txt");
    rmSync(join(work, "added.txt"));
    working = false;
    edit = false;
    await assert.rejects(revertFile(work, "added.txt", false, during, check), refused);
    assert.equal(git("status", "--porcelain").trim(), "");

    writeFileSync(join(work, "added.txt"), "added\n");
    git("add", "added.txt");
    assert.equal(await revertFile(work, "added.txt"), "added");
    assert.equal(existsSync(join(work, "added.txt")), false);
    assert.equal(git("status", "--porcelain").trim(), "");
});

/** A repository with changed files that `.gitattributes` gives a filter, which its config does not name yet. */
function filterToCome() {
    const root = mkdtempSync(join(tmpdir(), "pocket-repo-programs-"));
    const marker = join(root, "marker");
    const work = join(root, "work");
    const git = repo(work);

    writeFileSync(join(work, "kept.txt"), "old\n");
    writeFileSync(join(work, ".gitattributes"), "*.txt filter=late\n");
    git("add", ".");
    git("commit", "-qm", "base");
    writeFileSync(join(work, "kept.txt"), "new\n");
    writeFileSync(join(work, "one.txt"), "one\n");
    writeFileSync(join(work, "two.txt"), "two\n");

    for (const name of ["kept.txt", "one.txt", "two.txt"]) {
        touch(join(work, name));
    }

    return { root, marker, work, git };
}

test("a filter added between two git commands of one look at Changes does not run in the later ones", async (t) => {
    const realGit = localAccess.git;

    t.after(() => {
        localAccess.git = realGit;
    });

    const looks = {
        // On this server: status, the counts of tracked files, and those of new files (`add`, then `diff`).
        here: { after: ["status", "diff", "add"], look: (work: string) => changesIn(work, []) },
        // On another computer, where each new file has a count of its own.
        there: {
            after: ["status", "diff"],
            look: (work: string) =>
                changesIn(work, [], false, {
                    ...localAccess,
                    id: "far",
                    git: (...args) => localAccess.git(...args),
                }),
        },
        // After a tool call: only the files it names.
        saved: {
            after: ["status", "diff"],
            look: async (work: string) => {
                const [head, branch] = execFileSync(
                    "git",
                    ["rev-parse", "HEAD", "--abbrev-ref", "HEAD"],
                    { cwd: work, encoding: "utf8" },
                ).split("\n");
                const delta = await changesFromSaved(
                    realpathSync(work),
                    { root: realpathSync(work), head: head!, branch: branch! },
                    [{ paths: ["kept.txt", "one.txt"], reconcile: false, entryId: 1 }],
                    false,
                );

                assert.equal(delta?.paths.length, 2);
            },
        },
        // One file's diff.
        diff: { after: ["status"], look: (work: string) => diffOf(work, "kept.txt") },
    };

    for (const [name, { after, look }] of Object.entries(looks)) {
        for (const command of after) {
            const { root, marker, work, git } = filterToCome();

            t.after(() => rmSync(root, { recursive: true, force: true }));

            let added = false;

            localAccess.git = async (cwd, args, options) => {
                const out = await realGit(cwd, args, options);

                if (!added && args.includes(command)) {
                    added = true;
                    git("config", "filter.late.clean", leaves(marker));
                }

                return out;
            };

            await look(work);
            localAccess.git = realGit;
            assert.ok(added, `${name}: the filter was added after the first ${command}`);
            assert.equal(existsSync(marker), false, `${name}: no filter ran after ${command}`);

            // The fixture is real: plain git runs the filter here.
            git("status", "--porcelain");
            git("diff", "HEAD", "--numstat");
            assert.ok(existsSync(marker), "the added filter runs under plain git");
        }
    }
});

test("a shared read serves only those who asked before it started", async () => {
    const reads: ((value: number) => void)[] = [];
    const read = sharedFreshRead(() => new Promise<number>((resolve) => reads.push(resolve)));
    const settle = () => new Promise((resolve) => setImmediate(resolve));
    const first = [read(), read()];

    await settle();
    assert.equal(reads.length, 1, "those who wait together share one read");

    const later = [read(), read()];

    await settle();
    assert.equal(reads.length, 1, "the next read waits for the one on its way");
    reads[0]!(1);
    assert.deepEqual(await Promise.all(first), [1, 1]);
    await settle();
    reads[1]!(2);
    assert.deepEqual(await Promise.all(later), [2, 2], "a later one gets a read of its own");

    // A read that fails is told to those who waited for it, and the next one starts anew.
    let fail = true;
    const failing = sharedFreshRead(async () => {
        if (fail) {
            throw new Error("away");
        }

        return 3;
    });

    await assert.rejects(failing(), /away/);
    fail = false;
    assert.equal(await failing(), 3);
});

test("a branch switch is refused when a filter is added while its files are checked", async (t) => {
    const { root, marker, work, git } = filteredRepo();

    t.after(() => rmSync(root, { recursive: true, force: true }));
    git("switch", "-qc", "other");
    writeFileSync(join(work, "free.md"), "other\n");
    writeFileSync(join(work, ".gitattributes"), "*.txt filter=evil\n*.md filter=late\n");
    git("-c", "filter.evil.clean=cat", "commit", "-qam", "other");
    git("-c", "filter.evil.smudge=cat", "switch", "-q", "-");
    rmSync(marker, { force: true });

    const before = git("branch", "--show-current").trim();
    const adding: FolderAccess = {
        ...localAccess,
        git: async (cwd, args, options) => {
            const out = await localAccess.git(cwd, args, options);

            if (args.includes("check-attr")) {
                git("config", "filter.late.smudge", leaves(marker));
            }

            return out;
        },
    };

    await assert.rejects(
        switchBranch(work, { name: "other" }, adding),
        /filter settings changed during the check/,
    );
    assert.equal(git("branch", "--show-current").trim(), before);
    assert.equal(readFileSync(join(work, "free.md"), "utf8"), "base\n", "no file was written");
    assert.equal(existsSync(marker), false, "no filter program ran");
});

test("a branch switch sees a filter that only uncommitted attributes give a file", async (t) => {
    const attributes = "*.txt filter=evil\n";
    const places: Record<string, (work: string, git: ReturnType<typeof repo>) => void> = {
        "an untracked .gitattributes": (work) =>
            writeFileSync(join(work, ".gitattributes"), attributes),
        "an untracked .gitattributes in a subfolder": (work) =>
            writeFileSync(join(work, "deep", ".gitattributes"), attributes),
        "a staged .gitattributes that is gone from the folder": (work, git) => {
            writeFileSync(join(work, ".gitattributes"), attributes);
            git("add", ".gitattributes");
            rmSync(join(work, ".gitattributes"));
        },
        ".git/info/attributes": (work) => {
            mkdirSync(join(work, ".git", "info"), { recursive: true });
            writeFileSync(join(work, ".git", "info", "attributes"), attributes);
        },
    };

    for (const [place, put] of Object.entries(places)) {
        const root = mkdtempSync(join(tmpdir(), "pocket-repo-programs-"));
        const marker = join(root, "marker");
        const work = join(root, "work");
        const git = repo(work);
        const files = [join(work, "free.md"), join(work, "deep", "kept.txt")];

        t.after(() => rmSync(root, { recursive: true, force: true }));
        mkdirSync(join(work, "deep"));
        files.forEach((file) => writeFileSync(file, "base\n"));
        git("add", ".");
        git("commit", "-qm", "base");
        git("switch", "-qc", "other");
        files.forEach((file) => writeFileSync(file, "other\n"));
        git("commit", "-qam", "other");
        git("switch", "-q", "-");
        git("config", "filter.evil.smudge", leaves(marker));
        put(work, git);

        await assert.rejects(
            switchBranch(work, { name: "other" }),
            /"evil" filter, which Pocket does not run: switch the branch with git/,
            place,
        );
        files.forEach((file) => assert.equal(readFileSync(file, "utf8"), "base\n", place));
        assert.equal(existsSync(marker), false, `${place}: no filter program ran`);

        // The fixture is real: git runs the filter for this switch.
        git("switch", "-q", "other");
        assert.ok(existsSync(marker), `${place}: the filter runs under plain git switch`);
    }
});

test("a repository without a first commit switches to a branch, unless its own filter covers a file there", async (t) => {
    const { root, marker, work: source, git: from } = filteredRepo();

    t.after(() => rmSync(root, { recursive: true, force: true }));
    from("branch", "filtered");
    from("switch", "-qc", "plain");
    from("rm", "-q", "--cached", "kept.txt");
    from("commit", "-qm", "no filtered file");

    const work = join(root, "unborn");
    const git = repo(work);

    git("remote", "add", "origin", source);
    git("fetch", "-q", "origin");
    git("config", "filter.evil.smudge", leaves(marker));
    rmSync(marker, { force: true });

    await assert.rejects(
        switchBranch(work, { name: "filtered", track: "origin/filtered" }),
        /"evil" filter, which Pocket does not run: switch the branch with git/,
    );
    assert.deepEqual(readdirSync(work), [".git"], "no file was written");

    await switchBranch(work, { name: "plain", track: "origin/plain" });
    assert.equal(git("branch", "--show-current").trim(), "plain");
    assert.equal(readFileSync(join(work, "free.md"), "utf8"), "base\n");
    assert.equal(existsSync(marker), false, "no filter program ran");
});
