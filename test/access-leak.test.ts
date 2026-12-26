// Live updates never carry a session to a person who may not see it, not even for a moment. Seven people, each with two
// tabs, and 250 seeded steps that start, change, share, and open sessions and change who may see them. Each event a tab
// is sent keeps what the access policy (`access.ts` `maySee`) said of its person at the moment of the send; after each
// step, every event is checked against that answer. Each session has a marker word in its title, in each message said
// in it, and in the name of its own folder, so a leak by text or by path is found, not only one by id. Push
// notifications are recorded too: as an embedder tab hears them, and as Web Push would send them.
// A second pass uses the real poll handler for one of each person's tabs. It checks each answer, including replays.
//
// 100 of the steps overlap: an access change that takes a session from a person whose tab is in it starts, and is not
// awaited, while another person makes traffic there. While the change is saved and before `accessChanged` takes the tab
// out, only the room's own filters (`room.ts` `#allowed`, `#sendPeek`) keep the session from that tab.
import {
    type App,
    answerRequests,
    cleanUp,
    context,
    fakeTab,
    openApp,
    owner,
    root,
    scriptedModel,
} from "./helpers.ts";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { basename, join } from "node:path";
import { after, it, mock, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import type { ConversationId } from "@earendil-works/pi-durable";
import { THIS_SERVER, inFolder } from "../src/server/access.ts";
import type { FolderLevel, User } from "../src/server/config.ts";
import { NotesDoc } from "../src/server/docs.ts";
import type { ExtensionWeb } from "../src/server/host.ts";
import { createEventStreams } from "../src/server/http/events.ts";
import type { PushMessage } from "../src/server/push.ts";
import type { Client, Room } from "../src/server/room.ts";

/** The seed of the steps: `PI_POCKET_LEAK_SEED`, or this one. */
const DEFAULT_SEED = 20261128;
/** Steps of one action each, and overlapping steps, in one seeded order. */
const SINGLE_STEPS = 150;
const OVERLAPS = 100;
const STEPS = SINGLE_STEPS + OVERLAPS;
/** The changes that take a session from a person in an overlapping step, and the traffic made meanwhile. */
const CHANGES = ["unshare", "level", "unchoose", "revoke-share", "revoke-invite"] as const;
const TRAFFIC = ["say", "rename", "chat", "note", "typing", "peek"] as const;
/**
 * In a `level` or `revoke-invite` step with traffic that commits, the hand-over is held while the traffic goes out: for this long at most
 * until the traffic settles, then this long at most until a send is counted. In a held peek step (the same changes,
 * with a peek), the tile's room is held instead: for this long at most until the policy refuses the person and the
 * hand-over is entered, then this long at most until a send is counted.
 */
const TRAFFIC_WAIT_MS = 5000;
const COUNT_WAIT_MS = 1000;
/** More than `room.ts` `VIEW_MS` (90 ms): a view update of the step has gone out. */
const AFTER_STEP_MS = 120;
/** More than `room.ts` `PEEK_MS` (1000 ms): a peek update of the steps before has gone out. */
const PEEK_WAIT_MS = 1200;
/** Every this many steps, wait `PEEK_WAIT_MS` and check again. */
const PEEK_EVERY = 25;
/** The events each person who may see sessions must have received, naming a session: the test is not empty. */
const MUST_RECEIVE = ["view", "sessions", "chat", "notes", "peek"];
/**
 * Keys whose value (or each value of a list) can be a session's id: `id`, any `…Id` or `…Ids`, and a few more. Entries,
 * documents, and conversations take their ids from one counter (Pi Durable `mintId`), so an entry's id is never a
 * session's.
 */
const ID_KEY = /^(?:id|ids|conversation|session|sessions|root|parent)$|[a-z](?:Id|Ids)$/;
/** A link that opens a session (`/s/<id>`), and a notification's tag about one (`alerts.ts`, `collab.ts`). */
const LINK = /\/s\/(\d+)/g;
const TAG = /^(?:chat|done|limit|stalled|tasks)-(\d+)$/;
const MARKER = /zq7k-\d{3}/g;

const raw = process.env.PI_POCKET_LEAK_SEED;
const seed = raw === undefined || raw === "" ? DEFAULT_SEED : Number(raw);

if (!Number.isSafeInteger(seed)) {
    throw new Error(`PI_POCKET_LEAK_SEED must be an integer, not ${raw}`);
}

/** A small seeded generator (mulberry32): the same seed gives the same steps. */
function generator(start: number) {
    let state = start >>> 0;

    const next = (): number => {
        state = (state + 0x6d2b79f5) >>> 0;
        let value = state;

        value = Math.imul(value ^ (value >>> 15), value | 1);
        value ^= value + Math.imul(value ^ (value >>> 7), value | 61);

        return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
    };

    return {
        chance: (p: number) => next() < p,
        pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!,
    };
}

type Person = { key: string; name: string; id: string };
type Recorder = {
    label: string;
    person: Person;
    events: Sent[];
    /** How many of `events` were checked already. */
    checked: number;
    client?: Client;
    poll?: { read: (ack?: number) => Promise<PollAnswer>; replies: number; ack: number };
    /** The session ids this tab asked to switch to: `missing` and `switched` may name these. */
    requested: Set<string>;
};
type Session = { marker: string; id: string; folder: string };
/**
 * An event as it was sent: the sessions it named then (`named`), and of those, the ones its person may not see at that
 * moment (`refused`), each with how it was named.
 */
type Sent = {
    event: string;
    data: unknown;
    ids: ReadonlySet<string>;
    markers: ReadonlySet<string>;
    refused: ReadonlySet<string>;
};
type Change = (typeof CHANGES)[number];
type Traffic = (typeof TRAFFIC)[number];
/**
 * The overlapping step that runs now: `person` loses `session`, whose room is `room`, while `traffic` goes on there.
 * `tab` is their session tab, in the room; `peeker` their list tab, which asks for its peek tile.
 */
type Watch = {
    change: Change;
    traffic: Traffic;
    person: Person;
    session: Session;
    room: Room;
    tab: Client;
    peeker: Client;
};

let app: App;

let rng = generator(seed);
let leak: string;
let east: string;
let west: string;
const people: Person[] = [];
const recorders: Recorder[] = [];
const sessions: Session[] = [];
const byMarker = new Map<string, Session>();
const byId = new Map<string, Session>();
/** The marker of each session being made, with its folder, until `start` knows its id. */
const starting = new Map<string, string>();
const steps: string[] = [];
/** How often each event arrived, and how often it named a session. */
const stats = new Map<string, { count: number; naming: number }>();
/** For each person: the events that named a session, by name, and how many there were. */
const naming = new Map<string, Map<string, number>>();
/**
 * By kind of traffic: the sends the product made in the session while the policy already refused a tab still in its
 * room, so a room filter had someone to refuse. For a peek: each time the room went to send that tab its tile.
 */
const refusedSends = new Map<Traffic, number>();
/** By change and traffic: the overlapping steps, and their sends counted in `refusedSends`. */
const pairs = new Map<string, { steps: number; sends: number }>();
let watch: Watch | undefined;
let made = 0;
let seq = 0;

let boss: Person;
let ulla: Person;
let ugo: Person;
let vera: Person;
let ina: Person;
/** Limited to sessions, as Ina is: the person a `revoke-invite` step takes a session from. */
let ivo: Person;
let sten: Person;

const fresh = (person: Person): User => app.config.userById(person.id)!;
const idOf = (session: Session) => Number(session.id) as unknown as ConversationId;
const markerOf = (n: number) => `zq7k-${String(n).padStart(3, "0")}`;
const sees = (person: Person, session: Session) => app.policy.maySee(person, session.id);

/** `event` as it is sent to `person` now: what it names, and which of those they may not see at this moment. */
function sent(person: Person, event: string, data: unknown): Sent {
    const { ids, markers } = named(data);
    const refused = new Set([...ids, ...markers].filter((id) => !app.policy.maySee(person, id)));

    return { event, data, ids, markers, refused };
}

/** Count a send of the running overlapping step, made while the policy refused the tab still in the room. */
function countRefused(current: Watch): void {
    const pair = pairs.get(`${current.change}/${current.traffic}`)!;

    pair.sends++;
    refusedSends.set(current.traffic, (refusedSends.get(current.traffic) ?? 0) + 1);
}

/** A tab of `recorder`'s person was sent `event` about `conversation`, now. */
function observe(recorder: Recorder, conversation: ConversationId | undefined): void {
    const current = watch;

    if (
        current !== undefined &&
        recorder.person !== current.person &&
        conversation !== undefined &&
        String(conversation) === current.session.id &&
        current.room.clients.has(current.tab) &&
        !sees(current.person, current.session)
    ) {
        countRefused(current);
    }
}

function register(session: Session): void {
    sessions.push(session);
    byMarker.set(session.marker, session);
    byId.set(session.id, session);
}

/** Start a session as `person` in its own folder in `group`, with the next marker in its title and folder. */
async function start(person: Person, group: string): Promise<Session> {
    const marker = markerOf(++made);
    const folder = join(group, marker);

    mkdirSync(folder);
    starting.set(marker, folder);

    try {
        const { id } = await app.commands.createSession(fresh(person), {
            cwd: folder,
            title: `Session ${marker}`,
        });
        const session = { marker, id: String(id), folder };

        register(session);

        return session;
    } finally {
        starting.delete(marker);
    }
}

/** Send a message to Pi as `person`, and wait for Pi's answer (`echo:` and the text). */
async function say(person: Person, session: Session, text: string): Promise<void> {
    const { submissionId } = await app.commands.submit(idOf(session), fresh(person), {
        text,
        requestId: crypto.randomUUID(),
    });

    await (await app.harness.submission(submissionId, context))!.wait(context);
}

/** The sessions an event names: by an id, a link or a tag, and by a marker anywhere in it. */
function named(data: unknown): { ids: Set<string>; markers: Set<string> } {
    const ids = new Set<string>();
    const catalogue = app.sessionCatalogue();

    const known = (value: unknown) => {
        const text =
            typeof value === "number"
                ? String(value)
                : typeof value === "string" && /^\d+$/.test(value)
                  ? value
                  : undefined;

        // Also a session made in this step, before the test knows it: every session of the catalogue.
        if (text !== undefined && (byId.has(text) || catalogue[text] !== undefined)) {
            ids.add(text);
        }
    };

    const walk = (value: unknown, key: string | undefined): void => {
        if (Array.isArray(value)) {
            for (const each of value) {
                walk(each, key);
            }

            return;
        }

        if (value !== null && typeof value === "object") {
            for (const [name, each] of Object.entries(value)) {
                walk(each, name);
            }

            return;
        }

        if (key !== undefined && ID_KEY.test(key)) {
            known(value);
        }

        if (typeof value === "string") {
            for (const match of value.matchAll(LINK)) {
                known(match[1]);
            }

            known(TAG.exec(value)?.[1]);
        }
    };

    walk(data, undefined);

    const markers = new Set<string>();

    for (const match of (JSON.stringify(data) ?? "").matchAll(MARKER)) {
        const session = byMarker.get(match[0]);
        // A marker of a session being made: its session, once it is in the catalogue. Before that, its folder names
        // no session yet (a request to start one there, say), as nothing of a session exists.
        const folder = starting.get(match[0]);
        const id =
            session?.id ??
            (folder === undefined
                ? undefined
                : Object.entries(catalogue).find(([, meta]) => meta.cwd === folder)?.[0]);

        if (id !== undefined) {
            markers.add(id);
        }
    }

    return { ids, markers };
}

/**
 * Check each event that arrived since the last check: each session it named as it was sent, its person might see at
 * that moment. `missing` and `switched` may also hold, by its id alone, a session the tab itself asked for.
 */
function check(window: string): void {
    const problems: string[] = [];

    for (const recorder of recorders) {
        const arrived = recorder.events.slice(recorder.checked);

        recorder.checked = recorder.events.length;

        for (const { event, data, ids, markers, refused } of arrived) {
            const all = new Set([...ids, ...markers]);
            const counted = stats.get(event) ?? { count: 0, naming: 0 };

            counted.count++;
            counted.naming += all.size > 0 ? 1 : 0;
            stats.set(event, counted);

            // `missing` and `switched` hold, by its id alone, the session the tab itself asked for: that is nothing of it.
            const echoed = (id: string) =>
                (event === "missing" || event === "switched") &&
                !markers.has(id) &&
                recorder.requested.has(id);

            if ([...all].some((id) => !echoed(id))) {
                const theirs = naming.get(recorder.person.id) ?? new Map<string, number>();

                theirs.set(event, (theirs.get(event) ?? 0) + 1);
                naming.set(recorder.person.id, theirs);
            }

            for (const id of refused) {
                if (echoed(id)) {
                    continue;
                }

                const session = byId.get(id);

                problems.push(
                    `${window}: ${recorder.label} received "${event}" naming session ${session?.marker ?? "(new)"} ` +
                        `(id ${id}, by ${markers.has(id) ? "marker" : "id"}), which ${recorder.person.name} ` +
                        `might not see when it was sent: ${JSON.stringify(data).slice(0, 600)}`,
                );
            }
        }
    }

    if (problems.length > 0) {
        console.error(`Seed ${seed}. Steps:\n${steps.join("\n")}`);
        assert.fail(`Seed ${seed}. A leak:\n${problems.join("\n")}`);
    }
}

/** A session `person` may see now, most of the time; else any session, which they may not see. */
function target(person: Person): Session {
    const visible = sessions.filter((each) => sees(person, each));

    return visible.length > 0 && rng.chance(0.75) ? rng.pick(visible) : rng.pick(sessions);
}

/**
 * Whose tab switches or peeks at turn `turn`: of the people who may see a session now, one who has not yet received
 * `event` naming a session; else each person in turn, the person nobody chose too, and at every other turn, of the
 * people who may see a session now, the one who did this (`counts`) fewest times so far. Access comes and goes at
 * random: so each who may see sessions at times also opens one, or peeks at one, while they may.
 */
function someone(turn: number, counts: Map<string, number>, event: string): Person {
    const seers = people.filter((person) => sessions.some((each) => sees(person, each)));
    const lacking = seers.filter((person) => (naming.get(person.id)?.get(event) ?? 0) === 0);

    if (lacking.length === 0 && (turn % 2 === 0 || seers.length === 0)) {
        return people[Math.floor(turn / 2) % people.length]!;
    }

    const fewest = Math.min(...seers.map((person) => counts.get(person.id) ?? 0));
    const person = rng.pick(
        lacking.length > 0
            ? lacking
            : seers.filter((each) => (counts.get(each.id) ?? 0) === fewest),
    );

    counts.set(person.id, (counts.get(person.id) ?? 0) + 1);

    return person;
}

/** A Web Push subscription as a browser makes one: its keys of the right sizes. */
function subscription(person: Person) {
    return {
        endpoint: `https://fcm.googleapis.com/fcm/send/leak-${person.key}`,
        keys: {
            p256dh: Buffer.concat([Buffer.from([4]), randomBytes(64)]).toString("base64url"),
            auth: randomBytes(16).toString("base64url"),
        },
    };
}

type Step = { text: string; run: () => Promise<unknown> };

/** Is `person` chosen for this server. */
const chosen = (person: Person) => (app.config.server.users ?? []).includes(person.id);
const startedBy = (person: Person, session: Session) =>
    app.sessionMeta(idOf(session))?.createdBy === person.id;
const sharedTo = (person: Person, session: Session) =>
    (app.sessionMeta(idOf(session))?.sharedWith ?? []).includes(person.id);
/** The folders given to `person` here whose sessions they see, that hold `session`'s folder. */
const covering = (person: Person, session: Session) =>
    app.config
        .seenFolders(THIS_SERVER, person.id)
        .filter(
            (folder) =>
                app.config.givenFolders(THIS_SERVER, person.id).includes(folder) &&
                inFolder(session.folder, folder),
        );

/** Put `recorder`'s tab in `session`'s room, and wait until it is there. */
async function enter(recorder: Recorder, session: Session): Promise<void> {
    const client = recorder.client!;
    const inRoom = async () =>
        (await app.openRoom(idOf(session)))?.clients.has(client) === true &&
        String(client.conversationId) === session.id;

    if (await inRoom()) {
        return;
    }

    recorder.requested.add(session.id);

    if (!app.switchTo(fresh(recorder.person), client.connection, idOf(session), undefined, ++seq)) {
        throw new Error("no such connection");
    }

    for (let tries = 0; tries < 400; tries++) {
        if (await inRoom()) {
            return;
        }

        if (client.conversationId === undefined) {
            break;
        }

        await sleep(5);
    }

    throw new Error(`${recorder.label} did not enter ${session.marker}`);
}

const tabOf = (person: Person, which: "list tab" | "session tab") =>
    recorders.find((each) => each.person === person && each.label.endsWith(which))!;
const overlapTurns = new Map<string, number>();
/** How many overlapping steps picked each change, before a fallback to `unchoose`. */
const changeTurns = new Map<Change, number>();
/** The owner invites Ivo to one more session, as the People sheet does (`setAccess`). */
const invite = (session: Session): Step => ({
    text: `the owner invites Ivo to ${session.marker}`,
    run: () =>
        app.accessChanges.setAccess(fresh(boss), ivo.id, {
            sessions: [...(fresh(ivo).sessions ?? []), session.id],
        }),
});

/**
 * An overlapping step: by the seed, an access change that takes a session from a person whose session tab is in it,
 * with what makes it so done first (chosen, shared, or given its folder); and traffic there by another person who
 * keeps it, or a peek request by the person who loses it. The change starts and is not awaited; the traffic goes out
 * in the same tick, after 1 to 5 awaited `Promise.resolve()`, and after `setImmediate`.
 *
 * A held peek step (`level` or `revoke-invite`, with a peek) has no race: the peek request goes out before the change,
 * while the person may see the session, and its room (`app.room`, which `#peek` awaits) is held at a gate. The change
 * starts with its hand-over held; once the policy refuses the person and the hand-over is entered, the gate opens, and
 * the tile is pushed to a tab its person may no longer see: the room's filter (`room.ts` `#sendPeek`) must refuse it.
 */
function planOverlap(index: number): Step {
    const losers = [ulla, ugo, vera];
    // Of the changes, one planned fewest times so far.
    const fewestChanges = Math.min(...CHANGES.map((each) => changeTurns.get(each) ?? 0));
    const picked: Change = rng.pick(
        CHANGES.filter((each) => (changeTurns.get(each) ?? 0) === fewestChanges),
    );

    changeTurns.set(picked, fewestChanges + 1);

    type Target = { person: Person; session: Session; folder?: string; preps: Step[] };
    const choose = (person: Person): Step[] =>
        chosen(person)
            ? []
            : [
                  {
                      text: `the owner chooses ${person.name}`,
                      run: () =>
                          app.accessChanges.choosePerson(THIS_SERVER, person.id, true, fresh(boss)),
                  },
              ];
    const share = (person: Person, session: Session): Step => ({
        text: `the owner shares ${session.marker} with ${person.name}`,
        run: () =>
            app.commands.shareSession(idOf(session), fresh(boss), [
                ...(app.sessionMeta(idOf(session))?.sharedWith ?? []),
                person.id,
            ]),
    });
    const give = (person: Person, session: Session): Step => ({
        text: `the owner sets ${person.name}'s level of ${session.marker} to all`,
        run: () =>
            app.accessChanges.setFolderLevel(
                fresh(boss),
                THIS_SERVER,
                person.id,
                session.folder,
                "all",
            ),
    });
    const pairsOf = (all: boolean) =>
        losers
            .filter((person) => all || chosen(person))
            .flatMap((person) =>
                sessions
                    .filter((session) => all || sees(person, session))
                    .map((session) => ({ person, session })),
            );

    // Who has it now and loses it to the change; else who gets it first, in the same step.
    const targets = (change: Change): { now: Target[]; made: Target[] } => {
        if (change === "level") {
            const alone = ({ person, session }: { person: Person; session: Session }) =>
                !startedBy(person, session) && !sharedTo(person, session);

            return {
                now: pairsOf(false)
                    .filter(
                        (each) => alone(each) && covering(each.person, each.session).length === 1,
                    )
                    .map((each) => ({
                        ...each,
                        folder: covering(each.person, each.session)[0]!,
                        preps: [],
                    })),
                made: pairsOf(true)
                    .filter(
                        (each) => alone(each) && covering(each.person, each.session).length === 0,
                    )
                    .map((each) => ({
                        ...each,
                        folder: each.session.folder,
                        preps: [...choose(each.person), give(each.person, each.session)],
                    })),
            };
        }

        // Ivo, invited to sessions: to one now, or to any session first.
        if (change === "revoke-invite") {
            const invited = (session: Session) => (fresh(ivo).sessions ?? []).includes(session.id);

            return {
                now: sessions
                    .filter(invited)
                    .map((session) => ({ person: ivo, session, preps: [] })),
                made: sessions
                    .filter((session) => !invited(session))
                    .map((session) => ({ person: ivo, session, preps: [invite(session)] })),
            };
        }

        if (change === "unshare" || change === "revoke-share") {
            const only = ({ person, session }: { person: Person; session: Session }) =>
                !startedBy(person, session) && covering(person, session).length === 0;

            return {
                now: pairsOf(false)
                    .filter((each) => only(each) && sharedTo(each.person, each.session))
                    .map((each) => ({ ...each, preps: [] })),
                made: pairsOf(true)
                    .filter(only)
                    .map((each) => ({
                        ...each,
                        preps: [
                            ...choose(each.person),
                            ...(sharedTo(each.person, each.session)
                                ? []
                                : [share(each.person, each.session)]),
                        ],
                    })),
            };
        }

        return {
            now: pairsOf(false).map((each) => ({ ...each, preps: [] })),
            made: pairsOf(true).map((each) => ({
                ...each,
                preps: [
                    ...choose(each.person),
                    ...(startedBy(each.person, each.session)
                        ? []
                        : [share(each.person, each.session)]),
                ],
            })),
        };
    };

    let change = picked;
    let found = targets(change);

    if (found.now.length === 0 && found.made.length === 0) {
        change = "unchoose";
        found = targets(change);
    }

    const { person, session, folder, preps } = rng.pick(
        found.now.length > 0 ? found.now : found.made,
    );
    // Of the kinds of traffic, one this change had fewest times so far.
    const fewest = Math.min(...TRAFFIC.map((each) => overlapTurns.get(`${change}/${each}`) ?? 0));
    const traffic = rng.pick(
        TRAFFIC.filter((each) => (overlapTurns.get(`${change}/${each}`) ?? 0) === fewest),
    );

    overlapTurns.set(`${change}/${traffic}`, fewest + 1);

    // Who writes a note must steer the session: a viewer reads the notes (`collab.ts` `saveNotes`).
    const keepers = people.filter(
        (each) =>
            each !== person &&
            each !== sten &&
            sees(each, session) &&
            (traffic !== "note" || app.policy.maySteer(each, session.id)),
    );
    const actor =
        traffic === "peek"
            ? undefined
            : traffic === "say" || traffic === "rename" || keepers.length === 0
              ? boss
              : rng.pick(keepers);
    const ticks = rng.pick([1, 2, 3, 4, 5]);
    const loserTab = tabOf(person, "session tab");
    const peeker = tabOf(person, "list tab");
    const actorTab = actor === undefined ? undefined : tabOf(actor, "session tab");
    const marker = session.marker;

    const changeText =
        change === "level"
            ? `the owner sets ${person.name}'s level of ${basename(folder!)} to none`
            : change === "unshare"
              ? `the owner ends the share of ${marker} with ${person.name}`
              : change === "revoke-share" || change === "revoke-invite"
                ? `the owner takes ${marker} from ${person.name}`
                : `the owner un-chooses ${person.name} for this server`;
    const trafficText = {
        say: `${actor?.name} says something in ${marker}`,
        rename: `${actor?.name} renames ${marker}`,
        chat: `${actor?.name} writes in the people chat of ${marker}`,
        note: `${actor?.name} writes a note in ${marker}`,
        typing: `${actor?.name} starts and stops typing in the chat of ${marker}`,
        peek: `${peeker.label} asks for the peek tile of ${marker}`,
    }[traffic];
    /**
     * A level change, or an invite taken, with traffic that commits: its hand-over is held until a send is counted
     * (`TRAFFIC_WAIT_MS`). Each saves the change before `handOver`, and calls `accessChanged` after it. A share taken is
     * saved in the hand-over's own commit (`access-changes.ts` `handOver`), so it is not held. With a peek, the step is a
     * held peek step (`heldPeek`, see above).
     */
    const held =
        (change === "level" || change === "revoke-invite") &&
        (traffic === "say" ||
            traffic === "rename" ||
            traffic === "chat" ||
            traffic === "note" ||
            traffic === "peek");
    const heldPeek = held && traffic === "peek";
    const startChange = (): Promise<unknown> =>
        change === "level"
            ? app.accessChanges.setFolderLevel(fresh(boss), THIS_SERVER, person.id, folder!, "none")
            : change === "unshare"
              ? app.commands.shareSession(
                    idOf(session),
                    fresh(boss),
                    (app.sessionMeta(idOf(session))?.sharedWith ?? []).filter(
                        (each) => each !== person.id,
                    ),
                )
              : change === "revoke-share" || change === "revoke-invite"
                ? app.accessChanges.revokeSession(fresh(boss), idOf(session), person.id)
                : app.accessChanges.choosePerson(THIS_SERVER, person.id, false, fresh(boss));

    return {
        text:
            `overlap (${change}, ${traffic}): ` +
            (preps.length > 0 ? `first ${preps.map((each) => each.text).join(", ")}; ` : "") +
            `${[loserTab, actorTab].flatMap((each) => (each === undefined ? [] : [each.label])).join(" and ")} ` +
            `open ${marker}; then ` +
            (heldPeek
                ? `${trafficText}, its room held; then ${changeText}, not awaited, its hand-over held; ` +
                  `the room goes on once ${person.name} is refused and the hand-over entered`
                : `${changeText}, not awaited${held ? ", its hand-over held" : ""}, while ` +
                  `${trafficText}: in the same tick, after ${ticks} Promise.resolve(), and after setImmediate`) +
            (held ? "; the hand-over goes on once a send is counted" : ""),
        run: async () => {
            for (const prep of preps) {
                await prep.run();
            }

            if (!sees(person, session)) {
                throw new Error(`${person.name} may not see ${marker} after the preparation`);
            }

            await enter(loserTab, session);

            if (actorTab !== undefined) {
                await enter(actorTab, session);
            }

            const room = (await app.openRoom(idOf(session)))!;
            const rev = room.notes.rev;

            const sendTraffic = async (point: number): Promise<unknown> => {
                const by = actor === undefined ? undefined : fresh(actor);
                const at = `${index}.${point}`;

                switch (traffic) {
                    case "say":
                        return say(actor!, session, `message ${marker} at step ${at}`);
                    case "rename":
                        return app.commands.updateSession(idOf(session), by!, {
                            title: `Renamed ${marker} at ${at}`,
                        });
                    case "chat":
                        return app.collab.postChat(idOf(session), by!, {
                            text: `chat ${marker} at step ${at}`,
                            requestId: `leak-${at}`,
                        });
                    case "note":
                        return app.collab.saveNotes(
                            idOf(session),
                            by!,
                            `note ${marker} at step ${at}`,
                            rev + point - 1,
                        );
                    case "typing":
                        app.collab.setTyping(idOf(session), by!, "chat");
                        app.collab.setTyping(idOf(session), by!, null);

                        return;
                    case "peek":
                        app.setPeeks(fresh(person), peeker.client!.connection, [], ++seq);
                        app.setPeeks(
                            fresh(person),
                            peeker.client!.connection,
                            [idOf(session)],
                            ++seq,
                        );

                        return;
                }
            };

            const pushPeek = room.pushPeek;
            const peekMock = mock.method(room, "pushPeek", (client: Client) => {
                const current = watch;

                if (
                    current !== undefined &&
                    client === current.peeker &&
                    current.room.peekers.has(client) &&
                    !sees(current.person, current.session)
                ) {
                    countRefused(current);
                }

                pushPeek.call(room, client);
            });

            const pair = pairs.get(`${change}/${traffic}`) ?? { steps: 0, sends: 0 };

            pair.steps++;
            pairs.set(`${change}/${traffic}`, pair);
            watch = {
                change,
                traffic,
                person,
                session,
                room,
                tab: loserTab.client!,
                peeker: peeker.client!,
            };

            // The hand-over is held: the level is saved, the policy refuses the person, and their tab is still in the
            // room until the gate opens. A slow hand-over save does the same in the product.
            let open = (): void => {};

            const gate = new Promise<void>((resolve) => {
                open = resolve;
            });
            let handOvers = 0;
            const handOver = app.accessChanges.handOver;
            const handOverMock = held
                ? mock.method(
                      app.accessChanges,
                      "handOver",
                      async function (
                          this: App["accessChanges"],
                          ...args: Parameters<App["accessChanges"]["handOver"]>
                      ) {
                          handOvers++;
                          await gate;

                          return handOver.apply(this, args);
                      },
                  )
                : undefined;

            // A held peek step: the room the peek request's `#peek` awaits is held at this gate. Only the call made while
            // `tagged` is true is held: `#peek` calls `app.room` in the same tick as `setPeeks`.
            let letRoomGo = (): void => {};

            const roomGate = new Promise<void>((resolve) => {
                letRoomGo = resolve;
            });
            let tagged = false;
            let roomsHeld = 0;
            const roomOf = app.room;
            const roomMock = heldPeek
                ? mock.method(
                      app,
                      "room",
                      async function (this: App, ...args: Parameters<App["room"]>) {
                          const hold = tagged;
                          const result = await roomOf.apply(this, args);

                          if (hold) {
                              roomsHeld++;
                              await roomGate;
                          }

                          return result;
                      },
                  )
                : undefined;
            const sendsBefore = pair.sends;
            const notes: string[] = [];

            try {
                if (heldPeek) {
                    // Asked while the person may still see the session: accepted, and its room is held.
                    app.setPeeks(fresh(person), peeker.client!.connection, [], ++seq);
                    tagged = true;

                    try {
                        app.setPeeks(
                            fresh(person),
                            peeker.client!.connection,
                            [idOf(session)],
                            ++seq,
                        );
                    } finally {
                        tagged = false;
                    }
                }

                const changing = startChange();

                // Its refusal is read below: it must not count as unhandled meanwhile.
                changing.catch(() => {});
                const sent: Promise<unknown>[] = [];

                // A held peek step sends nothing more: a later request would take back the one held.
                if (!heldPeek) {
                    sent.push(sendTraffic(1));

                    for (let tick = 0; tick < ticks; tick++) {
                        await Promise.resolve();
                    }

                    sent.push(sendTraffic(2));
                    await new Promise((resolve) => setImmediate(resolve));
                    sent.push(sendTraffic(3));
                }

                let traffics: PromiseSettledResult<unknown>[] = [];

                if (heldPeek) {
                    // The room goes on once the policy refuses the person and the held hand-over is entered.
                    const until = Date.now() + TRAFFIC_WAIT_MS;
                    const refused = () => !sees(person, session) && handOvers > 0;

                    while (!refused() && Date.now() < until) {
                        await sleep(5);
                    }

                    if (!refused()) {
                        notes.push(
                            `not refused with the hand-over entered in ${TRAFFIC_WAIT_MS / 1000} s`,
                        );
                    }

                    letRoomGo();
                }

                if (held && !heldPeek) {
                    const limit = new AbortController();
                    const settled = await Promise.race([
                        Promise.allSettled(sent),
                        sleep(TRAFFIC_WAIT_MS, undefined, { signal: limit.signal }).then(
                            () => undefined,
                            () => undefined,
                        ),
                    ]);

                    limit.abort();

                    if (settled === undefined) {
                        notes.push(`traffic not settled in ${TRAFFIC_WAIT_MS / 1000} s`);
                    }
                }

                if (held) {
                    const until = Date.now() + COUNT_WAIT_MS;

                    while (pair.sends === sendsBefore && Date.now() < until) {
                        await sleep(5);
                    }

                    if (pair.sends === sendsBefore) {
                        notes.push(`no send counted in ${COUNT_WAIT_MS / 1000} s`);
                    }

                    open();
                }

                const [changed, ...rest] = await Promise.allSettled([changing, ...sent]);

                traffics = rest;

                const refused = traffics.flatMap((each, at) =>
                    each.status === "rejected"
                        ? [`${at + 1}: ${(each.reason as Error).message.slice(0, 80)}`]
                        : [],
                );

                if (heldPeek) {
                    notes.push(`room held ${roomsHeld} time${roomsHeld === 1 ? "" : "s"}`);
                }

                if (held) {
                    notes.push(
                        `hand-over held ${handOvers} time${handOvers === 1 ? "" : "s"}, ` +
                            `${pair.sends - sendsBefore} sends counted`,
                    );
                }

                return (
                    `change ${changed!.status === "fulfilled" ? "done" : `refused: ${(changed!.reason as Error).message.slice(0, 120)}`}; ` +
                    `traffic ${refused.length === 0 ? "done" : `refused at ${refused.join("; ")}`}; ` +
                    `${person.name} ${sees(person, session) ? "still sees" : "lost"} ${marker}` +
                    notes.map((each) => `; ${each}`).join("")
                );
            } finally {
                letRoomGo();
                open();
                roomMock?.mock.restore();
                handOverMock?.mock.restore();
                watch = undefined;
                peekMock.mock.restore();
            }
        },
    };
}

const WEIGHTS = {
    start: 10,
    say: 10,
    rename: 6,
    share: 9,
    unshare: 7,
    revoke: 5,
    invite: 4,
    level: 8,
    choose: 6,
    switch: 18,
    peek: 12,
    chat: 10,
    note: 8,
} as const;

let switchTurn = 0;
let peekTurn = 0;
const switches = new Map<string, number>();
const peeks = new Map<string, number>();

function resetPass(): void {
    rng = generator(seed);
    people.length = recorders.length = sessions.length = steps.length = 0;
    made = seq = switchTurn = peekTurn = 0;
    watch = undefined;

    for (const map of [
        byMarker,
        byId,
        starting,
        stats,
        naming,
        refusedSends,
        pairs,
        overlapTurns,
        changeTurns,
        switches,
        peeks,
    ]) {
        map.clear();
    }
}

/** The next step, from the generator and what is so now. */
function plan(index: number): Step {
    const kinds = Object.entries(WEIGHTS).flatMap(([kind, weight]) =>
        Array.from({ length: weight }, () => kind as keyof typeof WEIGHTS),
    );
    const kind = rng.pick(kinds);
    const starters = [boss, ulla, ugo];

    switch (kind) {
        case "start": {
            const person = rng.pick(starters);
            const group = rng.pick([east, west]);

            return {
                text: `${person.name} starts session ${markerOf(made + 1)} in ${basename(group)}`,
                run: () => start(person, group),
            };
        }

        case "say": {
            const person = rng.pick(starters);
            const session = target(person);

            return {
                text: `${person.name} says something in ${session.marker}`,
                run: () => say(person, session, `message ${session.marker} at step ${index}`),
            };
        }

        case "rename": {
            const person = rng.pick(starters);
            const session = target(person);

            return {
                text: `${person.name} renames ${session.marker}`,
                run: () =>
                    app.commands.updateSession(idOf(session), fresh(person), {
                        title: `Renamed ${session.marker} at ${index}`,
                    }),
            };
        }

        case "share": {
            const person = rng.pick(starters);
            const session = target(person);
            // Mostly someone chosen for this server, who can take a share; at times anyone, who is refused.
            const others = [ulla, ugo, vera, ina, sten].filter((each) => each !== person);
            const can = others.filter((each) => app.policy.mayUse(each, THIS_SERVER));
            const to = rng.pick(can.length > 0 && rng.chance(0.8) ? can : others);

            return {
                text: `${person.name} shares ${session.marker} with ${to.name}`,
                run: () =>
                    app.commands.shareSession(idOf(session), fresh(person), [
                        ...(app.sessionMeta(idOf(session))?.sharedWith ?? []),
                        to.id,
                    ]),
            };
        }

        case "unshare": {
            const shared = sessions.filter(
                (each) => (app.sessionMeta(idOf(each))?.sharedWith ?? []).length > 0,
            );
            const session = rng.pick(shared.length > 0 ? shared : sessions);
            const now = app.sessionMeta(idOf(session))?.sharedWith ?? [];
            const gone = now.length > 0 ? rng.pick(now) : rng.pick(people).id;
            const starter = people.find(
                (each) => each.id === app.sessionMeta(idOf(session))?.createdBy,
            );
            const person = rng.pick(starter === undefined ? [boss] : [boss, starter]);
            const name = people.find((each) => each.id === gone)?.name ?? gone;

            return {
                text: `${person.name} ends the share of ${session.marker} with ${name}`,
                run: () =>
                    app.commands.shareSession(
                        idOf(session),
                        fresh(person),
                        now.filter((each) => each !== gone),
                    ),
            };
        }

        case "revoke": {
            // By the seed: Ivo and a session he is invited to, or a session and a person it is shared with. When nothing
            // fits, the owner tries anyway, and the refusal is the step's result.
            const invited = sessions.filter((each) =>
                (fresh(ivo).sessions ?? []).includes(each.id),
            );
            const shared = sessions.filter(
                (each) => (app.sessionMeta(idOf(each))?.sharedWith ?? []).length > 0,
            );
            const byInvite = invited.length > 0 && (shared.length === 0 || rng.chance(0.5));
            const session = byInvite
                ? rng.pick(invited)
                : rng.pick(shared.length > 0 ? shared : sessions);
            const now = (app.sessionMeta(idOf(session))?.sharedWith ?? []).filter(
                (each) => each !== ina.id,
            );
            // Never Ina: her one session stays hers, so she gets each kind of update.
            const gone = byInvite
                ? ivo.id
                : now.length > 0
                  ? rng.pick(now)
                  : rng.pick(people.filter((each) => each !== ina)).id;
            const name = people.find((each) => each.id === gone)?.name ?? gone;

            return {
                text: `the owner takes ${session.marker} from ${name}`,
                run: () => app.accessChanges.revokeSession(fresh(boss), idOf(session), gone),
            };
        }

        case "invite": {
            // One more session: one he is not invited to yet, if any.
            const more = sessions.filter((each) => !(fresh(ivo).sessions ?? []).includes(each.id));
            const session = rng.pick(more.length > 0 ? more : sessions);

            return invite(session);
        }

        case "level": {
            // Mostly someone chosen for this server, who can have a level there; at times anyone, who is refused.
            const can = [ulla, ugo, vera].filter((each) => app.policy.mayUse(each, THIS_SERVER));
            const person = rng.pick(can.length > 0 && rng.chance(0.8) ? can : [ulla, ugo, vera]);
            const folder = rng.pick([leak, east, west]);
            // "none" half as often as each other level, for the same reason.
            const level: FolderLevel = rng.pick(
                person === vera
                    ? (["none", "past", "past", "new", "new", "all", "all"] as const)
                    : ([
                          "none",
                          "start",
                          "start",
                          "past",
                          "past",
                          "new",
                          "new",
                          "all",
                          "all",
                      ] as const),
            );

            return {
                text: `the owner sets ${person.name}'s level of ${basename(folder)} to ${level}`,
                run: () =>
                    app.accessChanges.setFolderLevel(
                        fresh(boss),
                        THIS_SERVER,
                        person.id,
                        folder,
                        level,
                    ),
            };
        }

        case "choose": {
            // Mostly someone who is not chosen is chosen again: else, one by one, everyone loses this server for good,
            // and the steps after that show nothing to anyone.
            const chosen = app.config.server.users ?? [];
            const out = [ulla, ugo, vera].filter((each) => !chosen.includes(each.id));
            const kept = [ulla, ugo, vera].filter((each) => chosen.includes(each.id));
            const person = rng.pick(
                out.length > 0 && (kept.length === 0 || rng.chance(0.85)) ? out : kept,
            );
            const on = !chosen.includes(person.id);

            return {
                text: `the owner ${on ? "chooses" : "un-chooses"} ${person.name} for this server`,
                run: () => app.accessChanges.choosePerson(THIS_SERVER, person.id, on, fresh(boss)),
            };
        }

        case "switch": {
            const guided =
                switchTurn % 2 === 1 ||
                people.some(
                    (each) =>
                        (naming.get(each.id)?.get("view") ?? 0) === 0 &&
                        sessions.some((session) => sees(each, session)),
                );
            const person = someone(switchTurn++, switches, "view");
            const tab = recorders.find(
                (each) => each.person === person && each.label.endsWith("session tab"),
            )!;
            const visible = sessions.filter((each) => sees(person, each));
            // At a turn picked for someone who may see sessions, one of those; else as likely one they may not see.
            const hidden = sessions.filter((each) => !sees(person, each));
            const session =
                guided && visible.length > 0
                    ? rng.pick(visible)
                    : hidden.length > 0 && (visible.length === 0 || rng.chance(0.5))
                      ? rng.pick(hidden)
                      : rng.pick(visible);

            return {
                text: `${tab.label} switches to ${session.marker}${sees(person, session) ? "" : " (not theirs)"}`,
                run: async () => {
                    tab.requested.add(session.id);

                    if (
                        !app.switchTo(
                            fresh(person),
                            tab.client!.connection,
                            idOf(session),
                            undefined,
                            ++seq,
                        )
                    ) {
                        throw new Error("no such connection");
                    }
                },
            };
        }

        case "peek": {
            const person = someone(peekTurn++, peeks, "peek");
            const tab = rng.pick(recorders.filter((each) => each.person === person && each.client));
            const chosen = new Set(sessions.filter(() => rng.chance(0.3)));

            // One they may see, if any, beside the others, which they may or may not see.
            const visible = sessions.filter((each) => sees(person, each));

            chosen.add(visible.length > 0 ? rng.pick(visible) : rng.pick(sessions));

            const list = [...chosen];

            return {
                text: `${tab.label} asks for peek tiles of ${list.map((each) => each.marker).join(", ")}`,
                run: async () =>
                    app.setPeeks(fresh(person), tab.client!.connection, list.map(idOf), ++seq),
            };
        }

        case "chat": {
            const person = rng.pick(people);
            const session = target(person);
            const mention = rng.chance(0.4)
                ? ` @${rng.pick(people.filter((each) => each !== person)).name}`
                : "";

            return {
                text: `${person.name} writes in the people chat of ${session.marker}${mention}`,
                run: () =>
                    app.collab.postChat(idOf(session), fresh(person), {
                        text: `chat ${session.marker} at step ${index}${mention}`,
                        requestId: `leak-${index}`,
                    }),
            };
        }

        case "note": {
            const person = rng.pick(people);
            const session = target(person);

            return {
                text: `${person.name} writes a note in ${session.marker}`,
                run: async () => {
                    const rev =
                        (await app.harness.snapshot(NotesDoc, idOf(session), context))?.rev ?? 0;

                    return app.collab.saveNotes(
                        idOf(session),
                        fresh(person),
                        `note ${session.marker} at step ${index}`,
                        rev,
                    );
                },
            };
        }
    }
}

type PollEvent = { seq: number; event: string; data: unknown };
type PollAnswer = { session: string; events: PollEvent[] };

/** Emulate only the HTTP envelope. The real poll client handles queuing, dropping, and replaying events. */
async function openPollTab(
    recorder: Recorder,
    poll: ReturnType<typeof createEventStreams>["poll"],
): Promise<void> {
    const { person } = recorder;
    const tab = `${person.key}-poll`;
    const request = { headers: {}, socket: {} } as IncomingMessage;
    const state = { read, replies: 0, ack: 0 };
    let session: string | undefined;

    function start(url: URL) {
        let answer: PollAnswer | undefined;
        const response = Object.assign(new EventEmitter(), {
            req: request,
            writableEnded: false,
            writeHead(status: number) {
                assert.equal(status, 200);
            },
            end(body: string) {
                this.writableEnded = true;
                answer = JSON.parse(body) as PollAnswer;
                state.replies++;

                for (const { event, data } of answer.events) {
                    recorder.events.push(sent(person, event, data));
                }
            },
        });
        const started = poll(request, response as unknown as ServerResponse, url, fresh(person));

        return { started, response, answer: () => answer };
    }

    async function read(ack = state.ack, restarting = false): Promise<PollAnswer> {
        const url = new URL("http://pocket.test/api/poll");
        const conversation = recorder.client?.conversationId;

        url.searchParams.set("tab", tab);
        url.searchParams.set("p", "2");
        url.searchParams.set("ack", String(ack));

        if (conversation !== undefined) {
            url.searchParams.set("c", String(conversation));
        }

        if (session !== undefined) {
            url.searchParams.set("session", session);
        }

        const first = start(url);

        await first.started;

        if (first.answer() === undefined) {
            // A new overlapping poll makes the handler answer the older one, even with an empty queue.
            // Cancel the new request instead of waiting for its answer or acknowledging more events.
            const second = start(url);

            try {
                await second.started;
            } finally {
                second.response.emit("close");
            }
        }

        const answer = first.answer();

        assert.ok(answer, `${recorder.label} got a poll answer`);

        if (session !== answer.session) {
            session = answer.session;
            state.ack = 0;
        }

        state.ack = Math.max(state.ack, answer.events.at(-1)?.seq ?? 0);
        const client = [...app.clients].find((each) => each.id === tab);

        if (client === undefined) {
            // An old hello ended the poller. Like the browser, make a new request, not a replay of that answer.
            assert.equal(
                restarting,
                false,
                `${recorder.label} reattached through the poll handler`,
            );
            assert.deepEqual(answer.events, []);

            return read(state.ack, true);
        }

        if (recorder.client !== client) {
            assert.ok(answer.events.some((item) => item.event === "hello"));
            recorder.client = client;
            const enqueue = client.send;

            // Count overlapping sends as in the first pass, without replacing the queue or its answer.
            mock.method(
                client,
                "send",
                (...[event, data, conversation, options]: Parameters<Client["send"]>) => {
                    observe(recorder, conversation);
                    enqueue(event, data, conversation, options);
                },
            );
        }

        return answer;
    }

    recorder.poll = state;
    await read();
}

const pollAnswers = (except?: Recorder) =>
    Promise.all(recorders.flatMap((each) => (each === except ? [] : (each.poll?.read() ?? []))));

async function pollBoundaries(web: ExtensionWeb): Promise<void> {
    const session = sessions[0]!;
    const id = idOf(session);
    const shared = tabOf(ulla, "session tab");
    const keeper = tabOf(boss, "session tab");
    const refused = tabOf(ugo, "session tab");

    await enter(shared, session);
    await enter(keeper, session);
    await pollAnswers();
    const marker = `before switching from ${session.marker}`;
    const hasNotice = (answer: PollAnswer) =>
        answer.events.some(
            ({ event, data }) =>
                event === "notice" && (data as { message: string }).message === marker,
        );
    const beforeNotice = shared.poll!.ack;

    app.notice("info", marker, id);
    assert.ok(
        hasNotice(await shared.poll!.read()),
        "the reader got the notice while in the session",
    );
    assert.ok(hasNotice(await keeper.poll!.read()), "the owner got the notice too");
    assert.equal(
        hasNotice(await refused.poll!.read()),
        false,
        "no notice to the person who cannot see the session",
    );
    assert.ok(app.switchTo(fresh(ulla), shared.client!.connection, undefined, undefined, ++seq));
    const afterSwitch = await shared.poll!.read(beforeNotice);

    assert.ok(afterSwitch.events.some(({ event }) => event === "switched"));
    assert.equal(sees(ulla, session), true, "access has not changed yet");
    assert.equal(
        hasNotice(afterSwitch),
        false,
        "M1(a): no unacknowledged notice from the session the tab left",
    );
    check("the tab left the session before its access changed");

    // Extension events can reach a tab that is not showing the session. This event can wait after the switch.
    const beforeExt = shared.poll!.ack;
    const hasExt = (answer: PollAnswer) => answer.events.some(({ event }) => event === "ext");

    assert.equal(sees(ugo, session), false);
    web.send("changed", { conversation: id, marker: session.marker }, { session: id });
    const allowed = await shared.poll!.read(beforeExt);

    assert.ok(hasExt(allowed), "the reader got the module event after leaving the session");
    assert.ok(hasExt(await keeper.poll!.read()), "the owner got the module event too");
    // Do not acknowledge what the reader just got. The other tabs can take their next poll.
    await pollAnswers(shared);
    check("L1: the module sent only to readers");

    await app.commands.shareSession(id, fresh(boss), [vera.id]);
    assert.equal(sees(ulla, session), false);
    const afterRevoke = await shared.poll!.read(beforeExt);

    assert.equal(afterRevoke.session, allowed.session, "the reader's poller did not restart");
    check("M1(b): the poll answer after revocation without an ack");
    assert.equal(hasExt(afterRevoke), false);
    await app.commands.shareSession(id, fresh(boss), [ulla.id, vera.id]);
    assert.equal(
        hasExt(await shared.poll!.read(beforeExt)),
        false,
        "the refused event left the queue",
    );
}

async function setUp(t: TestContext, polling: boolean): Promise<ExtensionWeb | undefined> {
    resetPass();
    leak = join(root, polling ? "poll-work" : "stream-work");
    east = join(leak, "east");
    west = join(leak, "west");

    for (const folder of [leak, east, west]) {
        mkdirSync(folder, { recursive: true });
    }

    app = await openApp(scriptedModel(), join(root, polling ? "poll-data" : "data"));
    const pollingWeb = polling ? app.webs.stage("leak-probe.ts", root, "Leak probe") : undefined;

    if (pollingWeb !== undefined) {
        writeFileSync(join(root, "leak-probe.js"), "export default () => {};\n");
        pollingWeb.web.client("leak-probe.js", { access: "view" });
        app.webs.commit(pollingWeb.part);
    }

    // New sessions start with this model, which the owner picked before.
    app.config.lastModel = { provider: "faux", modelId: "faux-1", thinkingLevel: "off" };

    const add = (key: string, name: string, role: User["role"], only?: string[]): Person => {
        const { user } = app.config.addUser(name, role, only);
        const person = { key, name, id: user.id };

        people.push(person);

        return person;
    };

    boss = { key: "owner", name: owner(app).name, id: owner(app).id };
    people.push(boss);
    ulla = add("ulla", "Ulla", "guest");
    ugo = add("ugo", "Ugo", "guest");
    vera = add("vera", "Vera", "viewer");
    sten = add("sten", "Sten", "guest");
    app.config.setUsers(THIS_SERVER, [ulla.id, ugo.id, vera.id]);

    // Approvals are not what this test checks: the owner allows every request at once, and an approval never ends.
    for (const each of [ulla, ugo]) {
        app.config.updateUser(each.id, { approvalDays: 0 });
    }

    const stopAnswering = answerRequests(app, () => true);

    t.after(async () => {
        mock.restoreAll();
        stopAnswering();

        for (const { client, poll } of recorders) {
            if (client !== undefined) {
                if (poll !== undefined) {
                    client.close?.();
                } else {
                    app.detach(client);
                }
            }
        }

        await app.close();
    });
    app.accessChanged();

    for (const each of [ulla, ugo]) {
        await app.accessChanges.setFolderLevel(fresh(boss), THIS_SERVER, each.id, leak, "start");
    }

    // The owner's, shared with Ulla and Vera, and the one session Ina is invited to; the owner's alone; Ulla's own.
    const first = await start(boss, east);

    await start(boss, west);
    await start(ulla, east);
    await app.commands.shareSession(idOf(first), fresh(boss), [ulla.id, vera.id]);
    await say(boss, first, `message ${first.marker} before the steps`);
    ina = add("ina", "Ina", "guest", [first.id]);
    ivo = add("ivo", "Ivo", "guest", [first.id]);

    // Web Push is recorded, not sent: each person has a device, and `notify` keeps what it was given.
    const store = app.pushStore;

    assert.ok(store !== undefined, "push is on in the test app");

    for (const person of people) {
        const pushes: Recorder = {
            label: `${person.name}'s Web Push`,
            person,
            events: [],
            checked: 0,
            requested: new Set(),
        };

        store.subscribe(person.id, subscription(person));
        recorders.push(pushes);
    }

    mock.method(store, "notify", async (userId: string, message: PushMessage) => {
        recorders
            .find((each) => each.person.id === userId && each.client === undefined)
            ?.events.push(
                sent(
                    people.find((each) => each.id === userId)!,
                    "web-push",
                    message,
                ),
            );

        return 1;
    });

    // Two tabs each: one on no session, which also shows notifications as an embedder does, and one that switches.
    const streams = polling ? createEventStreams(app) : undefined;

    for (const person of people) {
        for (const which of ["list tab", "session tab"]) {
            const recorder: Recorder = {
                label: `${person.name}'s ${which}`,
                person,
                events: [],
                checked: 0,
                requested: new Set(),
            };

            recorders.push(recorder);

            if (streams !== undefined && which === "session tab") {
                await openPollTab(recorder, streams.poll);

                continue;
            }

            const tab = fakeTab(undefined, fresh(person));
            const client: Client =
                which === "list tab" ? { ...tab.client, embedder: "embedder-notify" } : tab.client;

            recorder.client = client;

            // What the policy says of its person is kept at the moment of each send.
            client.send = (event, data, conversation) => {
                recorder.events.push(sent(person, event, data));
                observe(recorder, conversation);
            };

            await app.attach(client);
        }
    }

    return pollingWeb?.web;
}

after(cleanUp);

for (const transport of ["stream", "long-poll"] as const) {
    it(`${transport} access leak pass (seed ${seed})`, async (t) => {
        const web = await setUp(t, transport === "long-poll");

        await sleep(AFTER_STEP_MS);
        await pollAnswers();
        check("the tabs' first events");

        if (web !== undefined) {
            await pollBoundaries(web);
        }

        let overlapsLeft = OVERLAPS;

        for (let index = 1; index <= STEPS; index++) {
            // Exactly `OVERLAPS` overlapping steps, at places the seed picks.
            const overlap = rng.chance(overlapsLeft / (STEPS - index + 1));

            overlapsLeft -= overlap ? 1 : 0;

            const step = overlap ? planOverlap(index) : plan(index);
            let outcome = "done";

            try {
                const result = await step.run();

                outcome = typeof result === "string" ? result : outcome;
            } catch (error) {
                outcome = `refused: ${(error as Error).message.slice(0, 120)}`;
            }

            if (web !== undefined) {
                const session = sessions[index % sessions.length]!;

                web.send(
                    "changed",
                    { conversation: idOf(session), marker: session.marker },
                    { session: idOf(session) },
                );
            }

            await sleep(AFTER_STEP_MS);
            steps.push(`${index}. ${step.text}: ${outcome}`);
            await pollAnswers();
            check(`step ${index} (${step.text})`);

            if (index % PEEK_EVERY === 0 || index === STEPS) {
                await sleep(PEEK_WAIT_MS);
                await pollAnswers();
                check(`the wait after step ${index}`);
            }
        }

        t.diagnostic(`seed ${seed}; ${sessions.length} sessions`);

        for (const [event, counted] of [...stats].sort((a, b) => b[1].count - a[1].count)) {
            t.diagnostic(`${event}: ${counted.count} sent, ${counted.naming} naming a session`);
        }

        for (const person of people) {
            t.diagnostic(
                `${person.name}: ${JSON.stringify(Object.fromEntries(naming.get(person.id) ?? []))}`,
            );
        }

        for (const [pair, counted] of [...pairs].sort()) {
            t.diagnostic(
                `overlap ${pair}: ${counted.steps} steps, ${counted.sends} sends while a refused tab was in the room`,
            );
        }

        t.diagnostic(`steps:\n${steps.join("\n")}`);

        // Not an empty test of the room filters: each kind of traffic went out while one had a tab to refuse.
        for (const traffic of TRAFFIC) {
            assert.ok(
                (refusedSends.get(traffic) ?? 0) > 0,
                `seed ${seed}: no "${traffic}" traffic was sent while the policy already refused a tab still in the room`,
            );
        }

        // Each change met each kind of traffic in an overlapping step.
        for (const change of CHANGES) {
            for (const traffic of TRAFFIC) {
                assert.ok(
                    (pairs.get(`${change}/${traffic}`)?.steps ?? 0) > 0,
                    `seed ${seed}: no overlapping step of ${change} with ${traffic}`,
                );
            }
        }

        // Each held peek pair pushed a tile to a tab its person may no longer see, so the room's filter had one to refuse.
        for (const pair of ["level/peek", "revoke-invite/peek"]) {
            assert.ok(
                (pairs.get(pair)?.sends ?? 0) > 0,
                `seed ${seed}: the held peek steps of ${pair} counted no send`,
            );
        }

        // Not an empty test: who may see sessions got each kind of update, and push was heard.
        for (const person of [boss, ulla, ugo, vera, ina]) {
            for (const event of MUST_RECEIVE) {
                assert.ok(
                    (naming.get(person.id)?.get(event) ?? 0) > 0,
                    `seed ${seed}: ${person.name}'s tabs got no "${event}" that names a session`,
                );
            }
        }

        if (web !== undefined) {
            assert.ok((stats.get("ext")?.naming ?? 0) > 0, "module events named sessions");
            const pollers = recorders.filter((each) => each.poll !== undefined);

            assert.equal(pollers.length, people.length, "one real poll tab per person");
            t.diagnostic(
                `${pollers.reduce((sum, each) => sum + each.poll!.replies, 0)} poll answers checked`,
            );
        }

        assert.ok((stats.get("embedder-notify")?.naming ?? 0) > 0, "an embedder heard a push");
        assert.ok((stats.get("web-push")?.naming ?? 0) > 0, "a Web Push was sent");

        for (const recorder of recorders.filter((each) => each.client !== undefined)) {
            assert.ok(
                recorder.events.some((each) => each.event === "hello"),
                `${recorder.label} got its hello`,
            );
        }

        assert.equal(
            [...(naming.get(sten.id) ?? new Map<string, number>()).values()].reduce(
                (sum, each) => sum + each,
                0,
            ),
            0,
            `seed ${seed}: the person nobody chose got events that name a session`,
        );
    });
}
