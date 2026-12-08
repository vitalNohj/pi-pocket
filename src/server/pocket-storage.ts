import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { apply, type Op } from "@earendil-works/chord/delta";
import { BOUND_LIMIT } from "@earendil-works/chord/sqlite";
import {
    type DocumentId,
    type DocumentPoint,
    type DocumentRecord,
    type EntryRecord,
    type JsonObject,
    StorageRequestError,
    type StoredDocument,
} from "@earendil-works/pi-durable";
import {
    SqliteStorage,
    type SqliteDatabase,
    type SqliteExecutor,
} from "@earendil-works/pi-durable/storage/sqlite";

// A row can be a screenshot or a long tool result. Keep the batch that SQLite turns into JS strings small.
const ENTRY_PAGE = 32;
const REVISION_PAGE = 32;

type Revision = { seq: number; kind: string; version: number; content: string };

/** Open Pocket's unprefixed Durable SQLite store with bounded payload reads. */
export async function openPocketStorage(db: SqliteDatabase): Promise<SqliteStorage> {
    const storage = await SqliteStorage.open(db);

    // Durable 1.8.0 has no streaming document reader. Replace the instance's common read/replay
    // path, including in-transaction fork copies, without changing the schema or the checkpoint policy.
    // Remove this adapter when Durable pages its revision replay. Never patch the package or its prototype.
    if (
        typeof (storage as unknown as { materializeDocument?: unknown }).materializeDocument !==
        "function"
    ) {
        await storage.close(BACKGROUND_CONTEXT);

        throw new Error("Pi Durable's SQLite document reader changed; check Pocket's paged reader");
    }

    Object.defineProperty(storage, "materializeDocument", { value: materializeDocument });

    const scanEntries = storage.scanEntries.bind(storage);
    const close = storage.close.bind(storage);
    const reading = new Set<Promise<unknown>>();
    let closing: Promise<void> | undefined;

    // A logical read admitted before close must finish, even though Durable only sees one page at a time.
    storage.close = (context) =>
        (closing ??= Promise.allSettled(reading).then(() => close(context)));

    storage.scanEntries = async (query, limit, cursor, context) => {
        if (closing !== undefined) {
            throw new Error("SqliteStorage is closed");
        }

        if (limit <= ENTRY_PAGE || !Number.isSafeInteger(limit)) {
            return scanEntries(query, limit, cursor, context);
        }

        const read = (async () => {
            const items: EntryRecord[] = [];
            let next = cursor;

            do {
                const page = await scanEntries(
                    query,
                    Math.min(ENTRY_PAGE, limit - items.length),
                    next,
                    context,
                );

                items.push(...page.items);
                next = page.next;
            } while (next !== undefined && items.length < limit);

            return next === undefined ? { items } : { items, next };
        })();

        reading.add(read);

        try {
            return await read;
        } finally {
            reading.delete(read);
        }
    };

    return storage;
}

/** Replay one page at a time through the caller's transaction, so the base and deltas see one snapshot. */
async function materializeDocument(
    tx: SqliteExecutor,
    id: DocumentId,
    at: DocumentPoint,
): Promise<StoredDocument | undefined> {
    const row = await tx.get<{ record: string }>("SELECT record FROM documents WHERE id = ?", id);

    if (row === undefined) {
        return undefined;
    }

    const record = JSON.parse(row.record) as DocumentRecord;

    if (at !== "current" && (record.scope.kind !== "conversation" || record.history === "latest")) {
        throw new StorageRequestError(`Document ${id} does not retain historical content`);
    }

    if (
        at === "current"
            ? record.retiredAt !== undefined
            : record.createdAt > at || (record.retiredAt !== undefined && record.retiredAt <= at)
    ) {
        return undefined;
    }

    const upper = at === "current" ? Number.MAX_SAFE_INTEGER : at;
    const base = await tx.get<Revision>(
        `SELECT seq, kind, version, content FROM document_revisions
         WHERE document_id = ? AND kind = 'base' AND seq <= ? ORDER BY seq DESC LIMIT 1`,
        id,
        upper,
    );

    if (base === undefined) {
        throw new Error(`Document ${id} is missing a required base`);
    }

    let value = JSON.parse(base.content) as JsonObject;
    let after = base.seq;
    let deltasSinceBase = 0;

    while (after < upper) {
        const page = await tx.all<Revision>(
            `SELECT seq, kind, version, content FROM document_revisions
             WHERE document_id = ? AND seq > ? AND seq <= ? ORDER BY seq ${BOUND_LIMIT}`,
            id,
            after,
            upper,
            REVISION_PAGE,
        );

        for (const revision of page) {
            if (revision.kind !== "delta" || revision.version !== base.version) {
                throw new Error(`Document ${id} crosses a stored version boundary without a base`);
            }

            value = apply(value, JSON.parse(revision.content) as Op[]);
            after = revision.seq;
        }

        deltasSinceBase += page.length;

        if (page.length < REVISION_PAGE) {
            break;
        }
    }

    return { record, version: base.version, value, deltasSinceBase };
}
