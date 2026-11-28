import type { EventData } from "node:test";
import type { TestEvent } from "node:test/reporters";

export interface TestResult {
    file: string;
    entryFile: string;
    name: string;
    fileFailure: boolean;
    line?: number;
    column?: number;
}

export interface RunResult {
    failed: TestResult[];
    passed: TestResult[];
    // Node emits failed in the counts, but @types/node omits it.
    totals: EventData.TestSummary["counts"] & { failed: number };
    success: boolean;
}

export default async function* report(source: AsyncIterable<TestEvent>) {
    const failed: TestResult[] = [];
    const passed: TestResult[] = [];
    let summary: EventData.TestSummary | undefined;

    for await (const { type, data } of source) {
        if (type === "test:summary" && data.file === undefined) {
            summary = data;
        } else if (
            (type === "test:fail" || type === "test:pass") &&
            data.file &&
            data.skip === undefined &&
            data.todo === undefined
        ) {
            let fileFailure = false;

            if (type === "test:fail") {
                const { error } = data.details;

                // Like spec's failure list, report the failures, not their parent tests again.
                if ("failureType" in error && error.failureType === "subtestsFailed") {
                    continue;
                }

                // Node reports a failed file worker under the filename, with its exit code.
                fileFailure = data.name === data.file && "exitCode" in error;
            }

            const results = type === "test:fail" ? failed : passed;

            results.push({
                file: data.file,
                entryFile: data.entryFile ?? data.file,
                name: data.name,
                fileFailure,
                line: data.line,
                column: data.column,
            });
        }
    }

    if (summary) {
        yield JSON.stringify({
            failed,
            passed,
            totals: summary.counts as RunResult["totals"],
            success: summary.success,
        } satisfies RunResult);
    }
}
