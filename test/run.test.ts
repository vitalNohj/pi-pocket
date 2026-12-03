import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    realpathSync,
    rmSync,
    statSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const runner = join(import.meta.dirname, "run.ts");

test("each run has a temporary folder of its own, which goes when it ends, and sweeps a dead run's", (t) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "pi-pocket-run-temp-")));

    t.after(() => rmSync(dir, { recursive: true, force: true }));

    const outer = join(dir, "tmp");
    const seen = join(dir, "seen.json");
    const leaves = join(dir, "leaves.test.mjs");
    // A process that has ended: its pid names a run that can no longer clean up after itself.
    const ended = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], {
        encoding: "utf8",
    });
    const dead = join(outer, `pi-pocket-test-run-${ended.stdout}-abcdef`);
    const alive = join(outer, `pi-pocket-test-run-${process.pid}-abcdef`);
    const other = join(outer, "pi-pocket-test-run-abcdef");

    for (const folder of [dead, alive, other]) {
        mkdirSync(folder, { recursive: true });
    }

    writeFileSync(
        leaves,
        `import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
test("leaves a folder behind", () => {
    const left = mkdtempSync(join(tmpdir(), "left-"));
    writeFileSync(join(left, "file"), "x");
    writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ tmpdir: tmpdir(), TEMP: process.env.TEMP, TMP: process.env.TMP, left }));
});
`,
    );

    const result = spawnSync(process.execPath, [runner, leaves], {
        cwd: dir,
        encoding: "utf8",
        timeout: 60_000,
        env: { ...process.env, TMPDIR: outer, TEMP: outer, TMP: outer },
    });
    const output = `${result.stdout}\n${result.stderr}`;

    assert.equal(result.status, 0, output);
    const {
        tmpdir: inner,
        TEMP,
        TMP,
        left,
    } = JSON.parse(readFileSync(seen, "utf8")) as Record<string, string>;

    assert.equal(join(inner!, ".."), outer, "the run's folder is in the outer temporary folder");
    assert.match(inner!, new RegExp(`/pi-pocket-test-run-${result.pid}-[A-Za-z0-9]{6}$`));
    assert.deepEqual([TEMP, TMP], [inner, inner]);
    assert.equal(join(left!, ".."), inner, "what a test makes in tmpdir() is in the run's folder");
    assert.equal(existsSync(inner!), false, "the run's folder goes when the run ends");
    assert.equal(existsSync(dead), false, "a dead run's folder is swept");
    assert.equal(statSync(alive).isDirectory(), true, "a live run's folder stays");
    assert.equal(statSync(other).isDirectory(), true, "a folder without a pid stays");
});

test("the test runner separates repeat failures from tests that pass on retry", async (t) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "pi-pocket-run-test-")));

    t.after(() => rmSync(dir, { recursive: true, force: true }));

    const passing = join(dir, "passing.test.mjs");
    const failing = join(dir, "failing.test.mjs");
    const retrying = join(dir, "retrying.test.mjs");
    const failsToLoad = join(dir, "fails-to-load.test.mjs");
    const changesFailure = join(dir, "changes-failure.test.mjs");

    writeFileSync(
        passing,
        `import { test } from "node:test";
test("always passes", () => {});
`,
    );
    writeFileSync(
        failing,
        `import { test } from "node:test";
test("always fails", () => { throw new Error("always fails"); });
`,
    );
    writeFileSync(
        retrying,
        `import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
test("fails once", () => {
    const marker = join(process.env.PI_POCKET_TEST_MARKER_DIR, "attempted");
    if (!existsSync(marker)) {
        writeFileSync(marker, "");
        throw new Error("first attempt");
    }
});
`,
    );

    writeFileSync(
        failsToLoad,
        `import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
const marker = join(process.env.PI_POCKET_TEST_MARKER_DIR, "attempted");
if (existsSync(marker)) {
    throw new Error("retry could not load file");
}
test("fails before the file load error", () => {
    writeFileSync(marker, "");
    throw new Error("first attempt");
});
`,
    );
    writeFileSync(
        changesFailure,
        `import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
const marker = join(process.env.PI_POCKET_TEST_MARKER_DIR, "attempted");
const retry = existsSync(marker);
writeFileSync(marker, "");
test("fails only in pass 1", () => assert.ok(retry));
test("fails only in pass 2", () => assert.ok(!retry));
`,
    );

    function check(files: string[], code: number, summary: string[], strict = false) {
        const result = spawnSync(process.execPath, [runner, ...files], {
            cwd: dir,
            encoding: "utf8",
            timeout: 60_000,
            env: {
                ...process.env,
                PI_POCKET_TEST_MARKER_DIR: mkdtempSync(join(dir, "markers-")),
                PI_POCKET_TEST_STRICT: strict ? "1" : undefined,
            },
        });
        const output = `${result.stdout}\n${result.stderr}`;

        assert.ifError(result.error);
        assert.equal(result.signal, null, output);
        assert.deepEqual(
            result.stdout.trimEnd().split("\n").slice(-summary.length),
            summary,
            output,
        );
        assert.equal(result.status, code, output);

        return output;
    }

    const retrySummary = [
        "Failed: 0",
        "Passed on retry: 1",
        `  ${retrying}: fails once`,
        "Pass 1 totals: 2 tests, 0 suites, 1 passed, 1 failed, 0 cancelled, 0 skipped, 0 todo",
    ];

    await t.test("a repeat failure exits 1 even when another test passes on retry", () => {
        check([passing, failing, retrying], 1, [
            "Failed: 1",
            `  ${failing}: always fails`,
            "Passed on retry: 1",
            `  ${retrying}: fails once`,
            "Pass 1 totals: 3 tests, 0 suites, 1 passed, 2 failed, 0 cancelled, 0 skipped, 0 todo",
        ]);
    });

    await t.test("a clean first pass exits 0", () => {
        check([passing], 0, [
            "Failed: 0",
            "Passed on retry: 0",
            "Pass 1 totals: 1 tests, 0 suites, 1 passed, 0 failed, 0 cancelled, 0 skipped, 0 todo",
        ]);
    });

    await t.test("passing on retry exits 0 by default", () => {
        check([passing, retrying], 0, retrySummary);
    });

    await t.test("passing on retry exits 2 in strict mode", () => {
        check([passing, retrying], 2, retrySummary, true);
    });

    await t.test("a retry load error keeps the first-pass failure", () => {
        const output = check([failsToLoad], 1, [
            "Failed: 1",
            `  ${failsToLoad}: fails before the file load error`,
            "Passed on retry: 0",
            "Pass 1 totals: 1 tests, 0 suites, 0 passed, 1 failed, 0 cancelled, 0 skipped, 0 todo",
        ]);

        assert.match(output, /retry could not load file/);
    });

    await t.test("a test that fails only on retry is still a failure", () => {
        check([changesFailure], 1, [
            "Failed: 1",
            `  ${changesFailure}: fails only in pass 2`,
            "Passed on retry: 1",
            `  ${changesFailure}: fails only in pass 1`,
            "Pass 1 totals: 2 tests, 0 suites, 1 passed, 1 failed, 0 cancelled, 0 skipped, 0 todo",
        ]);
    });
});
