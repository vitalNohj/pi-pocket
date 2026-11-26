// PROTOTYPE, throwaway. End-to-end check of the merge gate through a test copy of Pi Pocket (serve-copy.ts, faux model).
//
//   node test-harness/merge-gate-e2e.mjs <base URL> <owner token>
//
// Seeds a git repository with a main checkout and two side-task worktrees (one clean, one that conflicts with main),
// makes a session for each, links a call to the main one, tracks the two as side tasks (fork-track), and has each
// faux session answer. Then it checks that the call's `thinker` events (the "ext" events the page gets) carry a
// helper update with the right merge state and text, and that the main checkout did not change.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "/home/nohj/gunz-ci/live/node_modules/playwright-core/index.mjs";

const [base, token] = process.argv.slice(2);
const top = mkdtempSync(join(tmpdir(), "merge-gate-e2e-"));
const ENV = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { env: ENV, encoding: "utf8" }).trim();
const commit = (dir, files, message) => {
    for (const [path, text] of Object.entries(files)) {
        mkdirSync(join(dir, path, ".."), { recursive: true });
        writeFileSync(join(dir, path), text);
    }
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", message);
};

const main = join(top, "main");
mkdirSync(main);
git(main, "init", "-q", "-b", "main");
commit(main, {
    "package.json": JSON.stringify({ name: "e2e", private: true, type: "module", scripts: { test: "node --test --test-concurrency=1" } }),
    "lib.js": "export const greet = (name) => \"Hello, \" + name;\n",
    "lib.test.js": "import { test } from \"node:test\";\nimport assert from \"node:assert/strict\";\nimport { greet } from \"./lib.js\";\ntest(\"greet\", () => assert.equal(greet(\"Ann\"), \"Hello, Ann\"));\n",
}, "seed");
const clean = join(top, "clean");
const clash = join(top, "clash");
git(main, "worktree", "add", "-q", "-b", "voice-clean", clean);
git(main, "worktree", "add", "-q", "-b", "voice-clash", clash);
commit(clean, { "README.md": "# E2E\n" }, "clean: readme");
commit(clash, { "lib.js": "export const greet = (name) => \"Hi, \" + name;\n" }, "clash: Hi");
// Main moves on: the same line the clash side task changes, with its test, so main's own tests still pass.
commit(main, {
    "lib.js": "export const greet = (name) => \"Hey, \" + name;\n",
    "lib.test.js": "import { test } from \"node:test\";\nimport assert from \"node:assert/strict\";\nimport { greet } from \"./lib.js\";\ntest(\"greet\", () => assert.equal(greet(\"Ann\"), \"Hey, Ann\"));\n",
}, "main: Hey");
// The person's own unsaved edit in main: it must stay.
writeFileSync(join(main, "notes.txt"), "mine\n");
const mainBefore = [git(main, "rev-parse", "HEAD"), git(main, "status", "--porcelain"), readFileSync(join(main, "lib.js"), "utf8")].join("\n");

const browser = await chromium.launch({ executablePath: "/home/nohj/.cache/ms-playwright/chromium-1243/chrome-linux64/chrome" });
let failed = false;
try {
    const page = await browser.newPage();
    await page.goto(`${base}/login?token=${token}&next=/`);
    await page.waitForTimeout(2500);
    const api = (path, body) => page.evaluate(async ({ path, body }) => {
        const r = await fetch(path, { method: body === undefined ? "GET" : "POST", headers: { "content-type": "application/json", "x-pocket": "1" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
        const t = await r.text();
        if (!r.ok) throw Error(`${path} ${r.status} ${t}`);
        return JSON.parse(t || "null");
    }, { path, body });

    console.log("enable:", JSON.stringify(await api("/api/extensions/voice-call-proto.ts", { enabled: true })));
    await page.waitForTimeout(1500);
    // The page's own event stream, as the call's tab hears it: the extension's events come as "ext".
    await page.evaluate(() => {
        window.heard = [];
        const events = new EventSource(`/api/events?tab=e2e-${Date.now()}`);
        events.addEventListener("ext", (event) => window.heard.push(JSON.parse(event.data)));
    });
    await page.waitForTimeout(1000);

    const mainId = (await api("/api/sessions", { cwd: main, title: "Gate main" })).id;
    const cleanId = (await api("/api/sessions", { cwd: clean, title: "Gate clean" })).id;
    const clashId = (await api("/api/sessions", { cwd: clash, title: "Gate clash" })).id;
    await api("/api/x/voice-call-proto/call", { session: mainId, active: true, busy: false });
    await api("/api/x/voice-call-proto/fork-track", { session: mainId, fork: cleanId, kind: "task", task: "Add a README" });
    await api("/api/x/voice-call-proto/fork-track", { session: mainId, fork: clashId, kind: "task", task: "Say Hi" });
    const sent = Date.now();
    await api(`/api/c/${cleanId}/submit`, { text: "Done: README added and committed. The branch is ready to merge.", requestId: `e2e-clean-${sent}` });
    await api(`/api/c/${clashId}/submit`, { text: "Done: greeting changed and committed. The branch is ready to merge.", requestId: `e2e-clash-${sent}` });

    // Each side task's answer comes at once with the check pending ("checking"); the check's result follows as a
    // "merge" update. Wait for both of each.
    let answers = [];
    let helpers = [];
    for (let i = 0; i < 60 && (answers.length < 2 || helpers.length < 2); i++) {
        await page.waitForTimeout(500);
        const mine = (await page.evaluate(() => window.heard))
            .filter((e) => e.module?.includes("voice-call-proto") && e.event === "thinker" && e.data?.session === mainId)
            .map((e) => e.data);
        answers = mine.filter((d) => d.kind === "helper");
        helpers = mine.filter((d) => d.kind === "merge");
    }
    const byFork = Object.fromEntries(helpers.map((h) => [h.fork, h]));
    const answerOf = Object.fromEntries(answers.map((h) => [h.fork, h]));
    const expect = (cond, what) => {
        console.log(`${cond ? "PASS" : "FAIL"} ${what}`);
        if (!cond) failed = true;
    };
    for (const a of answers) console.log(`answer fork ${a.fork}: merge ${a.merge?.state}; heard ${a.at - sent} ms after submit`);
    expect(answerOf[cleanId]?.merge?.state === "checking" && answerOf[clashId]?.merge?.state === "checking", "answers come first, with the check pending");
    expect(answers.every((a) => helpers.every((h) => h.fork !== a.fork || a.at <= h.at)), "each answer comes before its check's result");
    for (const h of helpers) console.log(`helper fork ${h.fork}: ${h.tool}: merge ${JSON.stringify({ state: h.merge?.state, text: h.merge?.text, files: h.merge?.files, ms: h.merge?.ms })}; heard ${h.at - sent} ms after submit`);
    expect(byFork[cleanId]?.merge?.state === "verified" && byFork[cleanId].merge.text === "verified: merged with main and the tests pass", "clean side task: helper update says verified");
    expect(byFork[clashId]?.merge?.state === "conflict" && byFork[clashId].merge.text === "conflict with main in lib.js", "conflicting side task: helper update says conflict with main in lib.js");
    expect(/Done: greeting changed/.test(answerOf[clashId]?.text ?? ""), "the side task's own answer is in the update");
    const route = await api(`/api/x/voice-call-proto/merge-check?fork=${clashId}`);
    expect(route?.state === "conflict", `merge-check route: ${route?.state}`);
    const mainAfter = [git(main, "rev-parse", "HEAD"), git(main, "status", "--porcelain"), readFileSync(join(main, "lib.js"), "utf8")].join("\n");
    expect(mainAfter === mainBefore, "main checkout unchanged");
    expect(git(main, "worktree", "list").split("\n").length === 3, "no throwaway worktree left");
    await api("/api/x/voice-call-proto/call", { session: mainId, active: false });
} finally {
    await browser.close();
    rmSync(top, { recursive: true, force: true });
}
console.log(failed ? "E2E FAILED" : "E2E PASSED");
process.exit(failed ? 1 : 0);
