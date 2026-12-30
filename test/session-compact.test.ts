import assert from "node:assert/strict";
import { test } from "node:test";
import type { Message } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai/providers/faux";
import type { EntryRecord } from "@earendil-works/pi-durable";
import { serializeSessionEntriesWithSources } from "../src/server/session-compact.ts";

type Kind = "assistant" | "human" | "forwarded";
type Part = { kind: Kind; text: string };

function history(kinds: readonly Kind[], textAt: (index: number) => string) {
    const contributions = kinds.map((kind, i): Message[] => {
        const text = textAt(i);

        return [
            kind === "assistant"
                ? fauxAssistantMessage([fauxText(text)], { timestamp: i })
                : {
                      role: "user",
                      timestamp: i,
                      content: kind === "forwarded" ? `[report] ${text}` : text,
                  },
        ];
    });
    const entries = kinds.map((kind, i): EntryRecord => ({
        id: (i + 1) as EntryRecord["id"],
        conversationId: 1 as EntryRecord["conversationId"],
        kind: kind === "assistant" ? "pi.assistant" : "pi.input",
    }));

    return (maxTotalChars?: number) =>
        serializeSessionEntriesWithSources(entries, contributions, { maxTotalChars });
}

for (const kind of ["assistant", "human"] as const) {
    test(`dropping ${kind} turns joins at most a linear number of parts`, () => {
        const turnCount = 256;
        const budget = 2_000;
        const serialize = history(Array<Kind>(turnCount).fill(kind), () => "x".repeat(250));
        const join = Array.prototype.join;
        let joinedParts = 0;
        let serialized: string;

        // Count work, not elapsed time. Only count joins of the whole-turn text, not per-message rendering.
        Array.prototype.join = function (this: unknown[], separator?: string) {
            if (separator === "\n\n") {
                joinedParts += this.length;
            }

            return join.call(this, separator);
        };

        try {
            ({ serialized } = serialize(budget));
        } finally {
            Array.prototype.join = join;
        }

        assert.match(serialized, /\[\.\.\. \d{3} turns omitted /);
        assert.ok(serialized.length <= budget);
        assert.ok(
            joinedParts <= 2 * turnCount,
            `joined ${joinedParts} parts for ${turnCount} turns`,
        );
    });
}

function withOmissions(parts: readonly Part[], dropped: ReadonlySet<number>): Part[] {
    const out: Part[] = [];

    for (let i = 0; i < parts.length; i++) {
        if (!dropped.has(i)) {
            out.push(parts[i]!);
            continue;
        }

        const start = i;

        while (dropped.has(i + 1)) {
            i++;
        }

        const count = i - start + 1;

        out.push({
            kind: "assistant",
            text: `[... ${String(count)} ${count === 1 ? "turn" : "turns"} omitted to fit summarizer context budget ...]`,
        });
    }

    return out;
}

// Rebuild the candidate text after each drop as a reference for the incremental length tracker.
// The fixtures are too short per turn for clipping or water-filling to change their text.
function referenceOutputs(parts: readonly Part[]): string[] {
    const join = (rows: readonly Part[]) => rows.map((part) => part.text).join("\n\n");
    const outputs = [join(parts)];
    const dropped = new Set<number>();

    for (const kind of ["assistant", "forwarded"] as const) {
        for (let i = 0; i < parts.length - 6; i++) {
            if (parts[i]!.kind === kind) {
                dropped.add(i);
                outputs.push(join(withOmissions(parts, dropped)));
            }
        }
    }

    const surviving = withOmissions(parts, dropped);
    const firstHuman = surviving.findIndex((part) => part.kind === "human");
    const finalDropped = new Set<number>();

    for (let i = firstHuman + 1; i < surviving.length - 2; i++) {
        finalDropped.add(i);
        outputs.push(join(withOmissions(surviving, finalDropped)));
    }

    // If the protected parts still exceed the cap, the fallback drops them in order too.
    for (let i = 0; i < surviving.length; i++) {
        if (!finalDropped.has(i)) {
            finalDropped.add(i);
            outputs.push(join(withOmissions(surviving, finalDropped)));
        }
    }

    return outputs;
}

test("drop passes and the fallback preserve the reference text and sources at exact budget boundaries", () => {
    for (let seed = 1; seed <= 24; seed++) {
        let state = seed;

        const next = (limit: number) => {
            state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;

            return (state >>> 16) % limit;
        };

        const kinds: Kind[] = [
            "assistant",
            "forwarded",
            ...Array<Kind>(10).fill("assistant"),
            "human",
        ];
        const pool = ["human", "assistant", "forwarded"] as const;

        // The leading assistant drops at index zero. The other assistants form a 10-turn run.
        // Dropping the forwarded turn then joins those two runs.
        for (let i = 0, count = 24 + next(12); i < count; i++) {
            kinds.push(pool[next(pool.length)]!);
        }

        const serialize = history(
            kinds,
            (i) => `Turn ${String(i)}: ${"📝".repeat(i < 12 ? 40 + next(80) : next(120))}`,
        );
        const parts = serialize()
            .serialized.split("\n\n")
            .map((text, i) => ({ kind: kinds[i]!, text }));
        const outputs = referenceOutputs(parts);
        const budgets = new Set(outputs.flatMap((text) => [text.length, text.length - 1]));

        for (const budget of budgets) {
            const expected = outputs.find((text) => text.length <= budget) ?? "";
            const { serialized, submitted } = serialize(budget);
            const label = `seed ${String(seed)}, budget ${String(budget)}`;

            assert.ok(serialized.length <= budget, label);
            assert.equal(serialized, expected, label);
            assert.deepEqual(
                [...submitted.keys()],
                Array.from(expected.matchAll(/ e#(\d+)\]/g), ([, id]) => Number(id)),
                label,
            );
        }
    }
});
