import {
    cleanUp,
    context,
    fakeTab,
    newSession,
    openApp,
    owner,
    say,
    scriptedModel,
} from "./helpers.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai/providers/faux";
import { UserEntry, type EntryRecord } from "@earendil-works/pi-durable";

const idleState = Symbol.for("pi-durable.schedulerIdleState");
const image = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==",
    "base64",
);

after(cleanUp);

test("settled turns keep no idle model histories, even when many different sessions ran", async (t) => {
    const app = await openApp(scriptedModel());

    t.after(() => app.close());

    for (let i = 0; i < 8; i++) {
        const id = await newSession(app);

        await say(app, id, `Earlier message in session ${i}`);
    }

    await app.harness.waitForIdle(context);
    const counters = (app.harness as unknown as Record<symbol, { idleContexts: number }>)[
        idleState
    ];

    assert.equal(counters?.idleContexts, 0);
});

test("a released room reopens with scrollback and reads original image bytes only when needed", async (t) => {
    const got: string[][] = [];
    const app = await openApp(
        scriptedModel((request) => {
            got.push(
                request.messages.flatMap((message) =>
                    Array.isArray(message.content)
                        ? message.content.flatMap((part) =>
                              part.type === "image" ? [part.data] : [],
                          )
                        : [],
                ),
            );

            return fauxAssistantMessage([fauxText("Received")]);
        }),
        undefined,
        () => Date.now(),
    );

    t.after(() => app.close());
    const id = await newSession(app);

    await app.commands.configure(id, owner(app), {
        model: { provider: "faux", modelId: "faux-vision" },
    });
    const first = await app.harness.commit(async (tx) => {
        const entry = await tx.appendEntry(UserEntry, id, {
            model: [
                {
                    role: "user",
                    content: [
                        { type: "text", text: "Earliest message" },
                        {
                            type: "image",
                            mimeType: "image/png",
                            data: image.toString("base64"),
                        },
                    ],
                    timestamp: Date.now(),
                },
            ],
        });

        for (let i = 0; i < 210; i++) {
            await tx.appendEntry(UserEntry, id, {
                model: [{ role: "user", content: `Message ${i}`, timestamp: Date.now() }],
            });
        }

        return entry;
    }, context);
    const entryId = Number(first.id);
    const tab = fakeTab(id, owner(app), 7);
    const room = await app.room(id);
    const originalHistory = room.entriesBefore(Number(room.value!.entries.at(-1)!.id));

    // Expire only this room's close timer. The rest of the app keeps its real clock.
    t.mock.timers.enable({ apis: ["setTimeout"] });
    app.releaseRoom(room);
    t.mock.timers.tick(30_000);
    t.mock.timers.reset();
    assert.equal(app.openRoom(id), undefined);
    assert.equal(room.value, undefined);

    await app.attach(tab.client);

    try {
        const reopened = await app.room(id);
        const history = reopened.entriesBefore(Number(reopened.value!.entries.at(-1)!.id));
        const earliest = reopened.value!.entries.find(
            (entry: EntryRecord) => entry.id === first.id,
        );

        assert.deepEqual(history, originalHistory);
        const display = history.find((entry) => entry.id === entryId);

        assert.equal(display?.kind === "user" && display.images, 1);
        assert.ok(
            !JSON.stringify(earliest).includes(image.toString("base64")),
            "room holds no image bytes",
        );
        assert.deepEqual(await app.transcripts.entryImage(id, entryId, 0), {
            mimeType: "image/png",
            data: image,
        });

        await say(app, id, "Use the first image much later in the conversation");
        assert.ok(
            got.at(-1)?.includes(image.toString("base64")),
            "the cold model context still has the image",
        );
    } finally {
        app.detach(tab.client);
    }
});
