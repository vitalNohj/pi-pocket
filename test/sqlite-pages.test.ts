import { cleanUp, context, newSession, openApp, root, scriptedModel } from "./helpers.ts";
import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { after, test, type TestContext } from "node:test";
import { type ConversationId, defineDoc, type EntryId } from "@earendil-works/pi-durable";

const HistoryDoc = defineDoc({
    kind: "test.paged-history",
    version: 1,
    scope: "conversation",
    history: "rewindable",
    fork: "asOf",
    initial: () => ({ count: 0, note: "" }),
    checkpointWhen: () => false,
});

function recordReads(t: TestContext, matches: RegExp) {
    const db = new DatabaseSync(":memory:");
    const prototype = Object.getPrototypeOf(db.prepare("SELECT 1")) as StatementSync;
    const all = prototype.all;
    const sizes: number[] = [];

    db.close();
    t.mock.method(
        prototype,
        "all",
        function (this: StatementSync, ...params: Parameters<StatementSync["all"]>) {
            const rows = all.apply(this, params);

            if (matches.test(this.sourceSQL)) {
                sizes.push(rows.length);
            }

            return rows;
        },
    );

    return sizes;
}

after(cleanUp);

test("document hydration and historical fork copies replay large delta chains in bounded reads", async (t) => {
    const folder = join(root, "documents");
    const first = await openApp(scriptedModel(), folder);
    let id: ConversationId;
    let at: EntryId | undefined;

    try {
        id = await newSession(first);

        for (let i = 1; i <= 73; i++) {
            const entry = await first.harness.commit(async (tx) => {
                const doc = await tx.doc(HistoryDoc, id!);

                doc.count = i;
                doc.note = `revision ${i}`;

                return await tx.appendEntry(id!, { kind: "test.marker" });
            }, context);

            if (i === 48) {
                at = entry.id;
            }
        }
    } finally {
        await first.close();
    }

    const app = await openApp(scriptedModel(), folder);
    const sizes = recordReads(
        t,
        /SELECT seq, kind, version, content FROM document_revisions\s+WHERE document_id = \? AND seq > /,
    );

    try {
        assert.deepEqual(await app.harness.snapshot(HistoryDoc, id!, context), {
            count: 73,
            note: "revision 73",
        });
        assert.deepEqual(await app.harness.snapshotAsOf(HistoryDoc, id!, at!, context), {
            count: 48,
            note: "revision 48",
        });
        const fork = await (
            await app.conversation(id!)
        ).fork(at!, { ownership: { kind: "ownerless" } }, context);

        assert.deepEqual(await app.harness.snapshot(HistoryDoc, fork.id, context), {
            count: 48,
            note: "revision 48",
        });
        assert.ok(sizes.length >= 3, "observed all three reads");
        assert.ok(
            sizes.every((size) => size <= 32),
            JSON.stringify(sizes),
        );
    } finally {
        await app.close();
    }
});

test("large ascending and descending entry reads keep their cursors and cap each SQLite read", async (t) => {
    const app = await openApp(scriptedModel(), join(root, "entries"));

    t.after(() => app.close());
    const id = await newSession(app);
    const entries = await app.harness.commit(async (tx) => {
        const result = [];

        for (let i = 0; i < 165; i++) {
            result.push((await tx.appendEntry(id, { kind: "test.marker", data: { i } })).id);
        }

        return result;
    }, context);
    const fork = await (
        await app.conversation(id)
    ).fork(entries[120]!, { ownership: { kind: "ownerless" } }, context);
    const child = await fork.commit(
        async (tx) => (await tx.appendEntry(fork.id, { kind: "test.marker" })).id,
        context,
    );
    const sizes = recordReads(
        t,
        /SELECT record FROM entries WHERE .* ORDER BY id (?:ASC|DESC) LIMIT\b/,
    );

    for (const order of ["ascending", "descending"] as const) {
        const query = { minEntryId: entries[0], order };
        const one = await fork.entries(query, 101, undefined, context);
        const two = await fork.entries(query, 101, one.next, context);
        const expected = [...entries.slice(0, 121), child];

        assert.equal(one.items.length, 101);
        assert.notEqual(one.next, undefined);
        assert.equal(two.next, undefined);
        assert.deepEqual(
            [...one.items, ...two.items].map((entry) => entry.id),
            order === "ascending" ? expected : expected.reverse(),
        );
    }

    assert.ok(sizes.length >= 4, "observed both directions and continuations");
    assert.ok(
        sizes.every((size) => size <= 33),
        JSON.stringify(sizes),
    );
});
