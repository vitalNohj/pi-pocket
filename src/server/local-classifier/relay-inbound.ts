// Shared by the local classifier and the reloadable Relay Triage extension. Do not import the
// classifier itself here: a running server can still have the classifier from before this file.
import type { ClassifierAnswer } from "@earendil-works/pi-ai";

/** Prefer a verdict that meets the caller's threshold; otherwise preserve the warning priority. */
export function inboundWindowAnswer(
    answers: readonly ClassifierAnswer[],
    threshold: number,
): ClassifierAnswer | undefined {
    let injection: Extract<ClassifierAnswer, { type: "choice" }> | undefined;
    let spam: Extract<ClassifierAnswer, { type: "choice" }> | undefined;

    for (const answer of answers) {
        if (answer.type !== "choice") {
            continue;
        }

        if (answer.choice === "injection" && answer.confidence > (injection?.confidence ?? 0)) {
            injection = answer;
        } else if (answer.choice === "spam" && answer.confidence > (spam?.confidence ?? 0)) {
            spam = answer;
        }
    }

    if (
        spam !== undefined &&
        spam.confidence >= threshold &&
        (injection?.confidence ?? 0) < threshold
    ) {
        return spam;
    }

    return injection ?? spam ?? answers[0];
}

const inboundWindows = Symbol("local inbound windows");

type InboundWindowResult = ClassifierAnswer & {
    [inboundWindows]?: readonly ClassifierAnswer[];
};

/** Keep the bounded local window answers with the verdict, without changing the JSON answer shape. */
export function localInboundResult(
    answers: readonly ClassifierAnswer[],
    threshold: number,
): ClassifierAnswer | undefined {
    const answer = inboundWindowAnswer(answers, threshold);

    if (answer === undefined || answers.length === 1) {
        return answer;
    }

    const result: InboundWindowResult = { ...answer, [inboundWindows]: answers };

    return result;
}

/** Apply the current threshold to the local windows. A provider's single verdict needs no selection. */
export function inboundVerdictAt(
    answer: InboundWindowResult | undefined,
    threshold: number,
): ClassifierAnswer | undefined {
    const windows = answer?.[inboundWindows];

    return windows === undefined ? answer : inboundWindowAnswer(windows, threshold);
}
