/** Read and follow the presentation transcript without retaining the model's image payloads. */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import { Watch } from "@earendil-works/chord/watch";
import {
    AgentDoc,
    type CommitObservation,
    type Conversation,
    type ConversationDocToken,
    type ConversationView,
    type ConversationWatch,
    type Cursor,
    type EntryRecord,
    type Harness,
    InboxDoc,
    type JsonObject,
    LiveDoc,
    ProviderDoc,
    UsageDoc,
} from "@earendil-works/pi-durable";

const context = BACKGROUND_CONTEXT;
const PAGE = 32;
const WINDOW = 64;
const coreDocs = [AgentDoc, InboxDoc, ProviderDoc, UsageDoc] as const;
const coreKinds = new Set<string>(coreDocs.map((doc) => doc.definition.kind));
const liveKind = LiveDoc.definition.kind;

function forRoom(entry: EntryRecord): EntryRecord {
    let changed = entry.edits !== undefined;
    const model = entry.model?.map((message) => {
        if (
            !Array.isArray(message.content) ||
            !message.content.some((part) => part.type === "image")
        ) {
            return message;
        }

        changed = true;

        // The image slots keep their ordinal in the entry. Only the image endpoint reads their data.
        return {
            ...message,
            content: message.content.map((part) =>
                part.type === "image" ? { ...part, data: "" } : part,
            ),
        };
    });

    // SQLite's parsed strings can be slices of the original JSON row. Copy the small record so its
    // remaining strings cannot pin the backing string that also held the base64.
    return changed
        ? (JSON.parse(JSON.stringify({ ...entry, model, edits: undefined })) as EntryRecord)
        : entry;
}

/** Same head marker and order as Conversation.context(), but no model context or full image history. */
export async function roomTranscript(conversation: Conversation): Promise<EntryRecord[]> {
    const { head, tail } = await conversation.commit(
        async (tx) => ({
            tail: await tx.latestEntryId(conversation.id),
            head: await tx.latestHeadMarker(conversation.id),
        }),
        context,
    );

    if (tail === undefined) {
        return [];
    }

    const entries: EntryRecord[] = [];
    let cursor: Cursor | undefined;

    do {
        const page = await conversation.entries(
            { minEntryId: head?.head, maxEntryId: tail, order: "ascending" },
            PAGE,
            cursor,
            context,
        );

        for (const entry of page.items) {
            if (head === undefined || entry.head === undefined) {
                entries.push(forRoom(entry));
            }
        }

        cursor = page.next;
    } while (cursor !== undefined);

    if (head !== undefined) {
        entries.unshift(forRoom(head));
    }

    return entries;
}

/** The room needs only recent append notifications, not Durable's retained window of raw entries. */
export async function watchRoom(
    harness: Harness,
    conversation: Conversation,
    follow: boolean,
    report: (error: unknown) => void,
): Promise<ConversationWatch> {
    const id = conversation.id;
    const record = await conversation.commit((tx) => tx.conversation(id), context);

    if (record === undefined) {
        throw new Error(`Conversation ${id} does not exist`);
    }

    let current: ConversationView = { conversation: record, entries: [], docs: {} };
    let commits: CommitObservation | undefined;
    let detachLive: (() => void) | undefined;
    let attachingLive = false;
    let recheckLive = false;
    let stopped = false;
    const seen = new Set<string>();
    const watch = new Watch(
        current,
        () => {
            stopped = true;
            commits?.detach();
            detachLive?.();
        },
        report,
    );

    const advance = (next: ConversationView) => {
        current = next;
        watch.advance(
            {
                kind: "value",
                value: next,
                ops: [["r", next as unknown as JsonValue]],
                retired: false,
            },
            context,
        );
    };

    const setDoc = (kind: string, value: JsonObject | undefined) => {
        const docs = { ...current.docs };

        if (value === undefined) {
            delete docs[kind];
        } else {
            docs[kind] = value;
        }

        advance({ ...current, docs });
    };

    const observeLive = async () => {
        if (stopped || detachLive !== undefined) {
            return;
        }

        if (attachingLive) {
            // The first pi.live was created while our initial acquisition was still in flight.
            recheckLive = true;

            return;
        }

        attachingLive = true;
        let advanced = false;

        try {
            const attached = await harness.observeDoc(
                LiveDoc,
                id,
                {
                    advance(call) {
                        if (call.kind === "value") {
                            advanced = true;
                            setDoc(liveKind, call.retired ? undefined : call.value);
                        }
                    },
                    end() {},
                },
                context,
            );

            if (stopped) {
                attached?.detach();
            } else if (attached !== undefined) {
                detachLive = attached.detach;

                if (!advanced) {
                    setDoc(liveKind, attached.value);
                }
            }
        } finally {
            attachingLive = false;
        }

        if (recheckLive) {
            recheckLive = false;
            await observeLive();
        }
    };

    const readDoc = async <T extends JsonObject>(doc: ConversationDocToken<T>) => {
        const value = await harness.snapshot(doc, id, context);
        const kind = doc.definition.kind;

        if ((!follow || !seen.has(kind)) && value !== undefined) {
            setDoc(kind, value);
        }
    };

    try {
        if (follow) {
            commits = harness.observeCommits({
                advance(publication) {
                    const added: EntryRecord[] = [];
                    let docs: Record<string, JsonObject> | undefined;

                    for (const change of publication.changes) {
                        if (change.type === "entry" && change.value.conversationId === id) {
                            added.push(forRoom(change.value));
                        } else if (
                            change.type === "document" &&
                            change.conversationId === id &&
                            change.record.key === undefined
                        ) {
                            const kind = change.record.kind;

                            if (
                                !coreKinds.has(kind) &&
                                (kind !== liveKind || detachLive !== undefined)
                            ) {
                                continue;
                            }

                            seen.add(kind);
                            docs ??= { ...current.docs };

                            if (change.kind === "retire") {
                                delete docs[kind];
                            } else {
                                docs[kind] = change.value;

                                if (kind === liveKind) {
                                    // A new session starts with no pi.live. Observe it once it exists to see
                                    // stream progress as Durable adopts it, not only when it writes to SQLite.
                                    queueMicrotask(() => void observeLive().catch(report));
                                }
                            }
                        }
                    }

                    if (docs !== undefined || added.length > 0) {
                        const entries =
                            added.length > 0 ? [...current.entries, ...added] : current.entries;
                        const drop = entries.length - WINDOW;

                        advance({
                            ...current,
                            docs: docs ?? current.docs,
                            entries: drop > 0 ? entries.slice(drop) : entries,
                            ...(drop > 0 ? { before: entries[drop - 1]!.id } : {}),
                        });
                    }
                },
                end(end) {
                    watch.end(end);
                },
            });
        }

        await Promise.all([
            readDoc(AgentDoc),
            readDoc(InboxDoc),
            readDoc(ProviderDoc),
            readDoc(UsageDoc),
            follow ? observeLive() : readDoc(LiveDoc),
        ]);

        // The caller also needs the latest values before it starts the watch, including snapshots loaded above.
        return {
            get value() {
                return current;
            },
            start: (listener) => watch.start(listener),
            stop: () => watch.stop(),
            closed: watch.closed,
        };
    } catch (error) {
        await watch.stop();

        throw error;
    }
}
