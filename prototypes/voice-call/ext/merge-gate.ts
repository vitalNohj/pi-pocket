/**
 * PROTOTYPE, throwaway: the merge gate for voice side tasks. Before a side task may be called ready, check its branch
 * against the main session's HEAD: no uncommitted changes, at least one commit, no textual conflict (git merge-tree),
 * and the repository's tests pass on the combined result (main HEAD + the side tasks verified before + this one).
 *
 * All merges happen in a throwaway worktree under the system's temporary folder. The main checkout is never changed:
 * its files, index, branches, and stash stay as they are. Git writes only objects (the trial merge commits, which
 * nothing refers to) and the throwaway worktree's record, which it removes at the end.
 */
import { execFile, spawn } from "node:child_process";
import { mkdtemp, readFile, rm, stat, symlink, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);

export type MergeState = "no-changes" | "uncommitted" | "conflict" | "tests-failed" | "verified" | "unknown";

export interface MergeCheck {
    state: MergeState;
    /** The main HEAD the fork was checked against (empty when unknown). */
    base: string;
    /** The fork's HEAD (empty when unknown). */
    head: string;
    /** verified: the files the fork changed since its merge base; conflict: the conflicting paths; else the files involved. */
    files: string[];
    detail: string;
}

export interface CheckOptions {
    /** The test command, run with sh in the throwaway worktree. Else package.json's scripts.test (npm test). */
    testCommand?: string;
    /** Heads of other side tasks verified already, merged in this order before the fork. */
    others?: string[];
    /** The time limit for the tests. 10 minutes when not given. */
    timeoutMs?: number;
}

const TEST_LIMIT_MS = 10 * 60_000;
const OUTPUT_LIMIT = 4000;

// Git must not read a repository from the server's own environment, run the repository's hooks, or ask to sign.
const gitEnv = (): NodeJS.ProcessEnv => {
    const env = { ...process.env };
    // NODE_TEST_CONTEXT, NODE_CHANNEL_FD: inherited, they make a `node --test` in the tests report to a parent and exit 0.
    for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_COMMON_DIR", "NODE_TEST_CONTEXT", "NODE_CHANNEL_FD", "NODE_CHANNEL_SERIALIZATION_MODE", "NODE_UNIQUE_ID"]) delete env[key];
    return { ...env, GIT_TERMINAL_PROMPT: "0", GIT_AUTHOR_NAME: "merge-gate", GIT_AUTHOR_EMAIL: "merge-gate@localhost", GIT_COMMITTER_NAME: "merge-gate", GIT_COMMITTER_EMAIL: "merge-gate@localhost" };
};
const SAFE = ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", "-c", "merge.autoStash=false", "-c", "rerere.enabled=false", "-c", "gc.auto=0"];

async function git(cwd: string, args: string[], allowFail = false): Promise<{ code: number; out: string; err: string }> {
    try {
        const { stdout, stderr } = await exec("git", [...SAFE, "-C", cwd, ...args], { env: gitEnv(), timeout: 120_000, maxBuffer: 32_000_000 });
        return { code: 0, out: stdout, err: stderr };
    } catch (error) {
        const e = error as { code?: number | string; stdout?: string; stderr?: string; message?: string };
        if (!allowFail) throw new Error(`git ${args[0]}: ${(e.stderr || e.message || "").trim().slice(0, 500)}`);
        return { code: typeof e.code === "number" ? e.code : 128, out: e.stdout ?? "", err: e.stderr ?? "" };
    }
}

const lines = (text: string) => text.split("\n").map((l) => l.trim()).filter(Boolean);

/** Head and tail of long output: test runners print the failures at the start, the summary at the end. */
function clipOutput(text: string): string {
    if (text.length <= OUTPUT_LIMIT) return text;
    const half = OUTPUT_LIMIT / 2;
    return `${text.slice(0, half)}\n… (${text.length - OUTPUT_LIMIT} characters cut) …\n${text.slice(-half)}`;
}

/** The folder of a local git worktree, or null (a runner's path, a workspace URI, no folder, no git). */
async function localTop(cwd: string): Promise<{ top: string; common: string } | null> {
    if (!cwd || !isAbsolute(cwd)) return null;
    try {
        if (!(await stat(cwd)).isDirectory()) return null;
    } catch {
        return null;
    }
    const top = await git(cwd, ["rev-parse", "--show-toplevel"], true);
    const common = await git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"], true);
    if (top.code !== 0 || common.code !== 0) return null;
    return { top: top.out.trim(), common: common.out.trim() };
}

/** The test command and the folder it runs in, inside the throwaway worktree. */
async function testPlan(root: string, sub: string, given: string | undefined): Promise<{ command: string; dir: string; rel: string } | null> {
    if (given) return { command: given, dir: join(root, sub), rel: sub };
    // The nearest package.json from the main session's folder up to the repository's top.
    let rel = sub;
    for (;;) {
        try {
            const pkg = JSON.parse(await readFile(join(root, rel, "package.json"), "utf8")) as { scripts?: Record<string, unknown> };
            if (typeof pkg.scripts?.test === "string" && pkg.scripts.test.trim() !== "") return { command: "npm test", dir: join(root, rel), rel };
            return null;
        } catch {
            // No package.json here: one folder up.
        }
        if (rel === "" || rel === ".") return null;
        const up = dirname(rel);
        rel = up === "." ? "" : up;
    }
}

/**
 * The test command's CPU limit: a user scope with CPUQuota=200% (this machine is shared; tests can use every core), and
 * nice. Without systemd-run (another system, or no user session), only nice. Checked once.
 */
let scoped: Promise<boolean> | null = null;
const canScope = () => (scoped ??= exec("systemd-run", ["--user", "--scope", "-q", "--", "true"], { timeout: 10_000 }).then(() => true, () => false));

/**
 * Runs the tests under coreutils `timeout`: at the time limit it stops the command's whole process group (npm and
 * what it started), and it does so even when this server stops first. The tests run with a CPU limit (see canScope).
 */
function runTests(command: string, cwd: string, timeoutMs: number): Promise<{ ok: boolean; output: string; timedOut: boolean; ms: number }> {
    const started = Date.now();
    const seconds = String(Math.max(1, Math.ceil(timeoutMs / 1000)));
    return canScope().then((scope) => new Promise((resolve) => {
        const limited = ["nice", "-n", "10", "timeout", "-k", "5", seconds, "sh", "-c", command];
        const argv = scope
            ? ["systemd-run", "--user", "--scope", "-q", "--expand-environment=no", "-p", "CPUQuota=200%", "--", ...limited]
            : limited;
        const child = spawn(argv[0], argv.slice(1), { cwd, env: { ...gitEnv(), CI: "1" }, stdio: ["ignore", "pipe", "pipe"] });
        let output = "";
        const add = (chunk: Buffer) => {
            output += chunk.toString();
            if (output.length > 4 * OUTPUT_LIMIT) output = output.slice(0, 2 * OUTPUT_LIMIT) + output.slice(-2 * OUTPUT_LIMIT);
        };
        child.stdout.on("data", add);
        child.stderr.on("data", add);
        let settled = false;
        const done = (code: number | null, extra = "") => {
            if (settled) return;
            settled = true;
            // 124: `timeout` stopped it; 137: it had to kill it.
            const timedOut = code === 124 || code === 137;
            resolve({ ok: code === 0, output: clipOutput(output + extra), timedOut, ms: Date.now() - started });
        };
        child.on("error", (error) => done(null, `\n${error.message}`));
        child.on("close", (code) => done(code));
    }));
}

/** Checks a fork's branch against the main session's HEAD. Never throws: a failure of the check itself is "unknown". */
export async function checkFork(mainCwd: string, forkCwd: string, opts: CheckOptions = {}): Promise<MergeCheck> {
    const result = (state: MergeState, base: string, head: string, files: string[], detail: string): MergeCheck => ({ state, base, head, files, detail });
    try {
        const main = await localTop(mainCwd);
        const fork = await localTop(forkCwd);
        if (main === null || fork === null) return result("unknown", "", "", [], "unknown, not checked here: no local git folder (a session on a runner, or no git)");
        if (main.common !== fork.common) return result("unknown", "", "", [], "unknown, not checked here: the side task is not in the main session's repository");
        if (main.top === fork.top) return result("unknown", "", "", [], "unknown, not checked here: the side task works in the main checkout itself");

        // 1. The fork's own worktree: everything committed, and something committed.
        // Not trimmed: each porcelain line starts with two status letters and a space.
        const dirty = (await git(fork.top, ["status", "--porcelain", "--untracked-files=all"])).out.split("\n").filter((l) => l.length > 3);
        const base = (await git(main.top, ["rev-parse", "HEAD"])).out.trim();
        const head = (await git(fork.top, ["rev-parse", "HEAD"])).out.trim();
        if (dirty.length > 0) return result("uncommitted", base, head, dirty.map((l) => l.slice(3)), `${dirty.length} uncommitted changes in the side task's worktree`);
        const ahead = Number((await git(main.top, ["rev-list", "--count", `${base}..${head}`])).out.trim());
        if (ahead === 0) return result("no-changes", base, head, [], "no commits past main's HEAD");
        const mergeBase = (await git(main.top, ["merge-base", base, head], true)).out.trim();
        const changed = lines((await git(main.top, ["diff", "--name-only", `${mergeBase || base}`, head])).out);

        // 2. Textual check, with no checkout: git merge-tree.
        const tree = await git(main.top, ["merge-tree", "--write-tree", "--name-only", "--no-messages", base, head], true);
        if (tree.code === 1) {
            const paths = [...new Set(lines(tree.out).slice(1))];
            return result("conflict", base, head, paths, `conflict with main in ${paths.join(", ")}`);
        }
        if (tree.code !== 0) throw new Error(`git merge-tree: ${tree.err.trim().slice(0, 300)}`);

        // 3. Combined check, in a throwaway worktree at main's HEAD.
        const place = await mkdtemp(join(tmpdir(), "merge-gate-"));
        const wt = join(place, "wt");
        let added = false;
        let admin = "";
        let link = "";
        try {
            await git(main.top, ["worktree", "add", "--detach", wt, base]);
            added = true;
            admin = (await git(wt, ["rev-parse", "--path-format=absolute", "--git-dir"])).out.trim();
            const skipped: string[] = [];
            for (const other of opts.others ?? []) {
                if (other === head) continue;
                const merged = await git(wt, ["merge", "--no-edit", "--no-ff", "--no-verify-signatures", "-m", `merge-gate: ${other}`, other], true);
                if (merged.code !== 0) {
                    await git(wt, ["merge", "--abort"], true);
                    skipped.push(other.slice(0, 10));
                }
            }
            const merged = await git(wt, ["merge", "--no-edit", "--no-ff", "--no-verify-signatures", "-m", `merge-gate: ${head}`, head], true);
            if (merged.code !== 0) {
                const paths = lines((await git(wt, ["diff", "--name-only", "--diff-filter=U"], true)).out);
                await git(wt, ["merge", "--abort"], true);
                return result("conflict", base, head, paths, `conflict with the side tasks verified before, in ${paths.join(", ") || "(unknown paths)"}`);
            }
            const sub = relative(main.top, mainCwd).split(sep).join("/");
            const plan = await testPlan(wt, sub.startsWith("..") ? "" : sub, opts.testCommand);
            const note = skipped.length ? ` (skipped verified side tasks that no longer merge: ${skipped.join(", ")})` : "";
            if (plan === null) return result("verified", base, head, changed, `merged with main; no test command${note}`);
            // The dependencies are not in git: use the main checkout's, read-only by intent.
            const mainModules = join(main.top, plan.rel, "node_modules");
            if (await stat(mainModules).then(() => true, () => false) && !(await stat(join(plan.dir, "node_modules")).then(() => true, () => false))) {
                link = join(plan.dir, "node_modules");
                await symlink(mainModules, link, "dir").catch(() => {});
            }
            const tests = await runTests(plan.command, plan.dir, opts.timeoutMs ?? TEST_LIMIT_MS);
            if (!tests.ok) {
                return result("tests-failed", base, head, changed, `${tests.timedOut ? `tests passed the time limit (${Math.round((opts.timeoutMs ?? TEST_LIMIT_MS) / 1000)} s)\n` : ""}${tests.output}`);
            }
            return result("verified", base, head, changed, `merged with main; \`${plan.command}\` passes (${tests.ms} ms)${note}`);
        } finally {
            // The link first, so that no removal below can follow it into the main checkout's dependencies.
            if (link) await unlink(link).catch(() => {});
            // Only this worktree's own record goes; never `git worktree prune`, which could drop the user's records.
            const removed = added ? (await git(main.top, ["worktree", "remove", "--force", wt], true)).code === 0 : true;
            await rm(place, { recursive: true, force: true });
            if (!removed && admin.includes(`${sep}worktrees${sep}`)) await rm(admin, { recursive: true, force: true });
        }
    } catch (error) {
        return result("unknown", "", "", [], `unknown: the check failed: ${error instanceof Error ? error.message : String(error)}`);
    }
}

/** The first lines of a test failure worth saying: lines that name a failure, else the first lines. */
export function failureLines(output: string, count = 3): string {
    const all = lines(output);
    const failing = all.filter((l) => /(✖|not ok|fail|error|assert)/i.test(l) && !/^# (fail|pass)/i.test(l));
    return (failing.length ? failing : all).slice(0, count).join("; ").slice(0, 300);
}

/** One plain sentence for the talker. Only "verified" says ready. */
export function mergeSentence(check: MergeCheck): string {
    switch (check.state) {
        case "verified": return `verified: merged with main and the tests pass${/no test command/.test(check.detail) ? " (this repository has no test command, so only the merge was checked)" : ""}`;
        case "conflict": return `conflict with main in ${check.files.join(", ") || "some files"}`;
        case "tests-failed": return `tests fail when merged: ${failureLines(check.detail)}`;
        case "no-changes": return "no commits";
        case "uncommitted": return "uncommitted changes";
        default: return check.detail.startsWith("unknown") ? check.detail : `unknown, not checked here: ${check.detail}`;
    }
}
