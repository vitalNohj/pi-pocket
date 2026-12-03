import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { globSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunResult, TestResult } from "./failed-files-reporter.ts";
import { sweepFolders } from "./temp-sweep.ts";

const reporter = join(import.meta.dirname, "failed-files-reporter.ts");
let child: ChildProcess | undefined;
let interrupted = false;
/** The run's temporary folder: every test process gets it as its own, and it goes when the run ends. */
let temporary: string | undefined;

function stop() {
    interrupted = true;
    child?.kill("SIGTERM");
}

async function runPass(files: string[], workers: string, reportFile: string) {
    // A process that crashes before loading the reporter must not reuse the last result.
    writeFileSync(reportFile, "");
    child = spawn(
        process.execPath,
        [
            "--test",
            `--test-concurrency=${workers}`,
            "--test-timeout=600000",
            "--test-reporter=spec",
            "--test-reporter-destination=stdout",
            `--test-reporter=${reporter}`,
            `--test-reporter-destination=${reportFile}`,
            "--",
            ...files,
        ],
        {
            stdio: "inherit",
            // The runner can itself be called from a node:test file. What the tests, their servers, and their browsers
            // leave in the temporary folder stays in the run's own, which goes when the run ends.
            env: {
                ...process.env,
                NODE_TEST_CONTEXT: undefined,
                TMPDIR: temporary,
                TEMP: temporary,
                TMP: temporary,
            },
        },
    );

    try {
        const [code] = await once(child, "close");

        if (!interrupted && code !== null) {
            const report = readFileSync(reportFile, "utf8");

            if (report) {
                return JSON.parse(report) as RunResult;
            }
        }
    } catch (error) {
        console.error(error);
    } finally {
        child = undefined;
    }
}

function testKey({ file, name, line, column }: TestResult) {
    // Tests with the same name can be defined at different sites in a file.
    return JSON.stringify([file, name, line, column]);
}

function retryOutcome(firstFailures: TestResult[], retry: RunResult | undefined) {
    const failed = new Map(retry?.failed.map((test) => [testKey(test), test]));
    const passed = new Set(retry?.passed.map(testKey));
    const recovered = new Map<string, TestResult>();

    for (const test of firstFailures) {
        const key = testKey(test);

        if (failed.has(key)) {
            continue;
        }

        if (passed.has(key) || (test.fileFailure && retry?.success)) {
            recovered.set(key, test);
        } else {
            failed.set(key, test);
        }
    }

    const failuresInFile = [...failed.values()];
    const testFailures = failuresInFile.filter((test) => !test.fileFailure);

    // A file wrapper is not another failed test. Keep it only if no test accounts for the failure.
    return {
        failed: testFailures.length ? testFailures : failuresInFile,
        recovered: [...recovered.values()],
    };
}

function label({ file, name }: TestResult) {
    return `${file}: ${name}`;
}

function printTests(heading: string, tests: TestResult[]) {
    console.log(`${heading}: ${tests.length}`);

    for (const test of tests) {
        console.log(`  ${label(test)}`);
    }
}

async function main() {
    const args = process.argv.slice(2);
    const files = args.length
        ? args
        : globSync(["test/*.test.ts", "packages/runner/test/*.test.ts"]).sort();

    if (files.length === 0) {
        console.error("No test files matched");

        return 1;
    }

    // A run killed before it could clean up left its folder: the next run removes it. Short, with its process id, so
    // a browser's socket path under it still fits (`browser/cdp.ts` `browserTmpdir`).
    sweepFolders(tmpdir(), /^pi-pocket-test-run-([1-9]\d*)-[A-Za-z0-9]{6}$/);
    const directory = mkdtempSync(join(tmpdir(), `pi-pocket-test-run-${process.pid}-`));
    const reportFile = join(directory, "result.json");

    temporary = directory;

    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);

    try {
        const first = await runPass(files, process.env.PI_POCKET_TEST_WORKERS ?? "4", reportFile);

        if (!first) {
            console.error("The run ended without a result");

            return 1;
        }

        const failed: TestResult[] = [];
        const passedOnRetry: TestResult[] = [];
        const byFile = Map.groupBy(first.failed, (test) => test.entryFile);

        // Retry files alone, without the load of other test files, to distinguish timing failures from real ones.
        for (const [file, failures] of byFile) {
            let retry: RunResult | undefined;

            if (!interrupted) {
                console.error(`\nRetrying ${file}`);
                retry = await runPass([file], "1", reportFile);

                if (!retry) {
                    console.error(`The retry of ${file} ended without a result`);
                }
            }

            const outcome = retryOutcome(failures, retry);

            failed.push(...outcome.failed);
            passedOnRetry.push(...outcome.recovered);
        }

        const {
            tests,
            suites,
            passed,
            failed: firstFailed,
            cancelled,
            skipped,
            todo,
        } = first.totals;

        console.log();
        printTests("Failed", failed);
        printTests("Passed on retry", passedOnRetry);
        console.log(
            `Pass 1 totals: ${tests} tests, ${suites} suites, ${passed} passed, ${firstFailed} failed, ${cancelled} cancelled, ${skipped} skipped, ${todo} todo`,
        );

        if (failed.length) {
            return 1;
        }

        return passedOnRetry.length && process.env.PI_POCKET_TEST_STRICT === "1" ? 2 : 0;
    } finally {
        process.off("SIGINT", stop);
        process.off("SIGTERM", stop);
        rmSync(directory, { recursive: true, force: true });
    }
}

process.exitCode = await main();
