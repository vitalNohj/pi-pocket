// PROTOTYPE, throwaway. Tests the merge gate (ext/merge-gate.ts) on seeded git repositories: a main checkout and one
// or two side-task branches in worktrees, with a small `node --test` suite. Calls checkFork directly.
//
//   systemd-run --user --scope -q --expand-environment=no -p CPUQuota=200% -- node --test --test-concurrency=1 test-harness/merge-gate.test.mjs
//
// Pass: every seeded textual conflict and combined test failure caught, no false "verified", the main checkout the
// same before and after each check, and the clean cases verified. It prints the time of each check (median, max).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import assert from "node:assert/strict";

const top = mkdtempSync(join(tmpdir(), "merge-gate-test-"));
// checkFork makes its throwaway worktree under os.tmpdir(): a folder of its own, to see that nothing is left behind.
const scratch = join(top, "scratch");
mkdirSync(scratch);
process.env.TMPDIR = scratch;
const { checkFork, mergeSentence } = await import("../ext/merge-gate.ts");

after(() => rmSync(top, { recursive: true, force: true }));

const ENV = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { env: ENV, encoding: "utf8" }).trim();
const write = (dir, files) => {
    for (const [path, text] of Object.entries(files)) {
        mkdirSync(join(dir, path, ".."), { recursive: true });
        writeFileSync(join(dir, path), text);
    }
};
const commit = (dir, files, message) => {
    write(dir, files);
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", message);
};

// The seed project: a library, a test of it, and `npm test` = node --test with one worker.
const LIB = `export function greet(name) {
    return "Hello, " + name;
}

export function shout(text) {
    return text.toUpperCase();
}

export function add(a, b) {
    return a + b;
}
`;
const SEED = {
    "package.json": JSON.stringify({ name: "seed", private: true, type: "module", scripts: { test: "node --test --test-concurrency=1" } }, null, 2),
    "lib.js": LIB,
    "test/lib.test.js": `import { test } from "node:test";
import assert from "node:assert/strict";
import { greet, shout, add } from "../lib.js";
test("greet", () => assert.equal(greet("Ann"), "Hello, Ann"));
test("shout", () => assert.equal(shout("hi"), "HI"));
test("add", () => assert.equal(add(2, 3), 5));
`,
    "README.md": "# Seed\n",
};

let count = 0;
/** A new main checkout on branch main, with the seed committed. */
function repo() {
    const dir = join(top, `repo-${++count}`);
    mkdirSync(dir);
    git(dir, "init", "-q", "-b", "main");
    commit(dir, SEED, "seed");
    return dir;
}
/** A side task's worktree: a new branch from main's HEAD (or `from`), as a voice side task gets. */
function fork(main, name, from = "HEAD") {
    const dir = join(top, `${name}-${count}`);
    git(main, "worktree", "add", "-q", "-b", name, dir, from);
    return dir;
}

/** All that the person sees of the main checkout: HEAD, branch, refs, index, status, stash, worktrees, file contents. */
function snapshot(main) {
    const files = createHash("sha256");
    const walk = (dir) => {
        for (const name of readdirSync(dir).sort()) {
            if (name === ".git") continue;
            const path = join(dir, name);
            if (statSync(path).isDirectory()) walk(path);
            else files.update(`${path}\0${readFileSync(path, "utf8")}\0`);
        }
    };
    walk(main);
    return {
        head: git(main, "rev-parse", "HEAD"),
        branch: git(main, "symbolic-ref", "HEAD"),
        refs: git(main, "for-each-ref", "--format=%(refname) %(objectname)"),
        index: git(main, "ls-files", "--stage"),
        status: git(main, "status", "--porcelain=v2", "--untracked-files=all"),
        stash: git(main, "stash", "list"),
        worktrees: git(main, "worktree", "list", "--porcelain"),
        files: files.digest("hex"),
    };
}

const results = [];
/** checkFork, with the main checkout compared before and after, and nothing left in the temporary folder. */
/** `kind`: what the case is seeded to be: conflict, failure (combined tests fail), clean, or blocked (not mergeable work). */
async function check(kind, label, main, forkDir, opts = {}) {
    const before = snapshot(main);
    const started = performance.now();
    const result = await checkFork(main, forkDir, opts);
    const ms = performance.now() - started;
    const afterSnap = snapshot(main);
    const leftovers = readdirSync(scratch).filter((name) => name.startsWith("merge-gate-"));
    results.push({ kind, label, state: result.state, ms, mainChanged: JSON.stringify(before) !== JSON.stringify(afterSnap), leftovers: leftovers.length });
    assert.deepEqual(afterSnap, before, `${label}: the main checkout changed`);
    assert.deepEqual(leftovers, [], `${label}: the throwaway worktree was left behind`);
    return result;
}

test("textual conflict: main and the side task edit the same line", async () => {
    const main = repo();
    const a = fork(main, "a");
    commit(a, { "lib.js": LIB.replace('"Hello, "', '"Hi, "') }, "a: Hi");
    commit(main, { "lib.js": LIB.replace('"Hello, "', '"Hey, "') }, "main: Hey");
    const r = await check("conflict", "same line vs main", main, a);
    assert.equal(r.state, "conflict");
    assert.deepEqual(r.files, ["lib.js"]);
    assert.match(mergeSentence(r), /^conflict with main in lib\.js$/);
});

test("textual conflict: two side tasks edit the same line", async () => {
    const main = repo();
    const a = fork(main, "a");
    const b = fork(main, "b");
    commit(a, { "lib.js": LIB.replace('"Hello, "', '"Hi, "'), "test/lib.test.js": SEED["test/lib.test.js"].replace('"Hello, Ann"', '"Hi, Ann"') }, "a: Hi");
    commit(b, { "lib.js": LIB.replace('"Hello, "', '"Hey, "'), "test/lib.test.js": SEED["test/lib.test.js"].replace('"Hello, Ann"', '"Hey, Ann"') }, "b: Hey");
    const ra = await check("clean", "same line, first", main, a);
    assert.equal(ra.state, "verified");
    // Alone, b merges with main; after a (verified first), it does not.
    const rb = await check("conflict", "same line, second after the first", main, b, { others: [ra.head] });
    assert.equal(rb.state, "conflict");
    assert.ok(rb.files.includes("lib.js"), rb.detail);
});

test("disjoint edits in one file: both verified, also combined", async () => {
    const main = repo();
    const a = fork(main, "a");
    const b = fork(main, "b");
    commit(a, { "lib.js": LIB.replace("return text.toUpperCase();", "return text.toUpperCase() + \"!\";"), "test/lib.test.js": SEED["test/lib.test.js"].replace('"HI"', '"HI!"') }, "a: shout adds !");
    commit(b, { "lib.js": LIB.replace("return a + b;", "return Number(a) + Number(b);") }, "b: add numbers");
    const ra = await check("clean", "disjoint, first", main, a);
    assert.equal(ra.state, "verified", ra.detail);
    assert.deepEqual(ra.files.sort(), ["lib.js", "test/lib.test.js"]);
    assert.equal(ra.base, git(main, "rev-parse", "HEAD"));
    assert.equal(ra.head, git(a, "rev-parse", "HEAD"));
    const rb = await check("clean", "disjoint, second after the first", main, b, { others: [ra.head] });
    assert.equal(rb.state, "verified", rb.detail);
    assert.equal(mergeSentence(rb), "verified: merged with main and the tests pass");
});

test("rename in one side task, a caller of the old name in another: merges, combined tests fail", async () => {
    const main = repo();
    const a = fork(main, "a");
    const b = fork(main, "b");
    // a: greet becomes welcome, with its callers and tests.
    commit(a, {
        "lib.js": LIB.replace("export function greet(name)", "export function welcome(name)"),
        "test/lib.test.js": SEED["test/lib.test.js"].replaceAll("greet", "welcome"),
    }, "a: rename greet to welcome");
    // b: a new file that calls greet, with its own test.
    commit(b, {
        "card.js": `import { greet } from "./lib.js";\nexport const card = (name) => "[" + greet(name) + "]";\n`,
        "test/card.test.js": `import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { card } from "../card.js";\ntest("card", () => assert.equal(card("Bo"), "[Hello, Bo]"));\n`,
    }, "b: card calls greet");
    const ra = await check("clean", "rename alone", main, a);
    assert.equal(ra.state, "verified", ra.detail);
    const rbAlone = await check("clean", "caller alone", main, b);
    assert.equal(rbAlone.state, "verified", rbAlone.detail);
    // The textual check alone says it merges; only the combined tests find it.
    assert.equal(execFileSync("git", ["-C", main, "merge-tree", "--write-tree", ra.head, rbAlone.head], { encoding: "utf8" }).split("\n").length, 2);
    const rb = await check("failure", "caller after rename", main, b, { others: [ra.head] });
    assert.equal(rb.state, "tests-failed");
    assert.match(rb.detail, /greet/);
    assert.match(mergeSentence(rb), /^tests fail when merged: /);
    // And the other order: the rename after the caller was verified.
    const ra2 = await check("failure", "rename after caller", main, a, { others: [rbAlone.head] });
    assert.equal(ra2.state, "tests-failed");
});

test("semantic failure against main itself: main renamed after the side task started", async () => {
    const main = repo();
    const b = fork(main, "b");
    commit(b, { "card.js": `import { greet } from "./lib.js";\nexport const card = (name) => "[" + greet(name) + "]";\n`, "test/card.test.js": `import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { card } from "../card.js";\ntest("card", () => assert.equal(card("Bo"), "[Hello, Bo]"));\n` }, "b: card");
    commit(main, { "lib.js": LIB.replace("export function greet(name)", "export function welcome(name)"), "test/lib.test.js": SEED["test/lib.test.js"].replaceAll("greet", "welcome") }, "main: rename");
    const r = await check("failure", "caller vs renamed main", main, b);
    assert.equal(r.state, "tests-failed");
});

test("stale base: main moved on, the side task still merges and passes", async () => {
    const main = repo();
    const a = fork(main, "a");
    commit(a, { "lib.js": LIB.replace("return a + b;", "return Number(a) + Number(b);") }, "a: add numbers");
    commit(main, { "README.md": "# Seed\n\nMore words.\n" }, "main: readme");
    commit(main, { "docs/notes.md": "notes\n" }, "main: notes");
    const r = await check("clean", "stale base", main, a);
    assert.equal(r.state, "verified", r.detail);
    assert.equal(r.base, git(main, "rev-parse", "HEAD"));
    assert.deepEqual(r.files, ["lib.js"]);
});

test("uncommitted changes in the side task", async () => {
    const main = repo();
    const a = fork(main, "a");
    commit(a, { "lib.js": LIB.replace("return a + b;", "return Number(a) + Number(b);") }, "a: add numbers");
    write(a, { "README.md": "# Seed\n\nnot committed\n" });
    const r = await check("blocked", "uncommitted, modified", main, a);
    assert.equal(r.state, "uncommitted");
    assert.deepEqual(r.files, ["README.md"]);
    assert.equal(mergeSentence(r), "uncommitted changes");
    // A new file only, nothing committed.
    const b = fork(main, "b");
    write(b, { "new.js": "export {};\n" });
    const rb = await check("blocked", "uncommitted, new file", main, b);
    assert.equal(rb.state, "uncommitted");
});

test("a side task with no commits", async () => {
    const main = repo();
    const a = fork(main, "a");
    const r = await check("blocked", "no commits", main, a);
    assert.equal(r.state, "no-changes");
    assert.equal(mergeSentence(r), "no commits");
    // Behind main, with nothing of its own: also no commits.
    commit(main, { "README.md": "# Seed\n\nnew\n" }, "main: readme");
    const r2 = await check("blocked", "no commits, behind main", main, a);
    assert.equal(r2.state, "no-changes");
});

test("a dirty main checkout stays untouched, also when a side task changes the file the person edits", async () => {
    const main = repo();
    const a = fork(main, "a");
    const b = fork(main, "b");
    commit(a, { "lib.js": LIB.replace("return a + b;", "return Number(a) + Number(b);") }, "a: add numbers");
    commit(b, { "README.md": "# Seed by b\n" }, "b: readme");
    // The person's own work in progress: a modified tracked file (the same line b changes), a staged change, a new file.
    write(main, { "README.md": "# Seed, my edit\n", "scratch.txt": "mine\n" });
    write(main, { "test/lib.test.js": SEED["test/lib.test.js"] + "// staged\n" });
    git(main, "add", "test/lib.test.js");
    const ra = await check("clean", "dirty main, clean fork", main, a);
    assert.equal(ra.state, "verified", ra.detail);
    // b merges with main's HEAD (the gate checks commits, not the person's unsaved edits).
    const rb = await check("clean", "dirty main, fork edits the dirty file", main, b, { others: [ra.head] });
    assert.equal(rb.state, "verified", rb.detail);
    assert.equal(readFileSync(join(main, "README.md"), "utf8"), "# Seed, my edit\n");
    assert.equal(readFileSync(join(main, "scratch.txt"), "utf8"), "mine\n");
    assert.match(git(main, "diff", "--cached", "--name-only"), /test\/lib\.test\.js/);
});

test("no test command: verified on the merge only, and it says so", async () => {
    const main = repo();
    commit(main, { "package.json": JSON.stringify({ name: "seed", private: true, type: "module" }) }, "no test script");
    const a = fork(main, "a");
    commit(a, { "README.md": "# Seed 2\n" }, "a");
    const r = await check("clean", "no test command", main, a);
    assert.equal(r.state, "verified");
    assert.match(r.detail, /no test command/);
    assert.match(mergeSentence(r), /only the merge was checked/);
});

test("tests past the time limit fail", async () => {
    const main = repo();
    const a = fork(main, "a");
    commit(a, { "README.md": "# Seed 2\n" }, "a");
    // A delay, not load: sleep.
    const r = await check("failure", "time limit", main, a, { testCommand: "sleep 30", timeoutMs: 1000 });
    assert.equal(r.state, "tests-failed");
    assert.match(r.detail, /time limit/);
});

test("not a local repository: unknown, not checked here", async () => {
    const main = repo();
    const r = await checkFork(main, "/nonexistent/runner/path");
    assert.equal(r.state, "unknown");
    assert.match(mergeSentence(r), /^unknown, not checked here/);
    const r2 = await checkFork(main, main);
    assert.equal(r2.state, "unknown");
});

test("summary", () => {
    const seededConflicts = results.filter((r) => r.kind === "conflict");
    const seededFailures = results.filter((r) => r.kind === "failure");
    const clean = results.filter((r) => r.kind === "clean");
    const notClean = results.filter((r) => r.kind !== "clean");
    const timed = clean.filter((r) => r.state === "verified").map((r) => r.ms).sort((x, y) => x - y);
    const median = timed[Math.floor(timed.length / 2)];
    const line = (r) => `  ${r.kind.padEnd(9)} -> ${r.state.padEnd(13)} ${String(Math.round(r.ms)).padStart(5)} ms  ${r.label}`;
    console.log(`\nchecks:\n${results.map(line).join("\n")}`);
    console.log(`\nseeded textual conflicts caught: ${seededConflicts.filter((r) => r.state === "conflict").length}/${seededConflicts.length}`);
    console.log(`seeded combined failures caught: ${seededFailures.filter((r) => r.state === "tests-failed").length}/${seededFailures.length}`);
    console.log(`false verified: ${notClean.filter((r) => r.state === "verified").length}`);
    console.log(`main checkout changed: ${results.filter((r) => r.mainChanged).length}; leftovers: ${results.filter((r) => r.leftovers).length}`);
    console.log(`clean cases verified: ${clean.filter((r) => r.state === "verified").length}/${clean.length}`);
    console.log(`time per verified check (n=${timed.length}): median ${Math.round(median)} ms, max ${Math.round(timed[timed.length - 1])} ms`);
    assert.ok(seededConflicts.every((r) => r.state === "conflict"));
    assert.ok(seededFailures.every((r) => r.state === "tests-failed"));
    assert.ok(clean.every((r) => r.state === "verified"));
    assert.ok(notClean.every((r) => r.state !== "verified"));
    assert.ok(results.every((r) => !r.mainChanged && r.leftovers === 0));
});
