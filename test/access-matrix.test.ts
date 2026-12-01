// The route is the observation; AccessPolicy, asked independently, is the oracle.
import {
    type App,
    answerRequests,
    cleanUp,
    context,
    newSession,
    openApp,
    owner,
    root,
    scriptedModel,
    until,
    work,
} from "./helpers.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, it, type TestContext } from "node:test";
import { isDeepStrictEqual } from "node:util";
import { AgentDoc, type ConversationId } from "@earendil-works/pi-durable";
import { THIS_SERVER } from "../src/server/access.ts";
import { FOLDER_LEVELS, type User } from "../src/server/config.ts";
import {
    FolderFavoritesDoc,
    HooksDoc,
    ProjectChatDoc,
    SessionsDoc,
    SubagentsDoc,
} from "../src/server/docs.ts";
import { HttpError } from "../src/server/errors.ts";
import createArtifacts from "../src/server/extensions/artifacts.ts";
import type { PocketHost } from "../src/server/host.ts";
import { createHandler } from "../src/server/http.ts";

const seed = process.env.PI_POCKET_MATRIX_SEED ?? "pi-pocket-access-matrix-v1";
const yesNo = [true, false] as const;
const roles = ["guest", "viewer"] as const;
const workFolder = { label: "work", path: work };
const elsewhere = { label: "elsewhere", path: join(root, "elsewhere") };
const folders = [workFolder, elsewhere];
const child = "matrix-child";
const filename = "matrix.txt";
const artifactName = "matrix-page";

type Folder = (typeof folders)[number];
type Session = { label: string; id: ConversationId; folder: Folder };
type Target = { label: string };
type Pair<T extends Target = Session> = { person: User; target: T };
type Reply = { status: number; body: unknown };
type Decision = { allowed: boolean; status: number };
type Mismatch = { person: string; target: string; policy: string; route: string };

let app: App;
let server: Server;
let address: string;
let recipient: User;
let stopAnswering: (() => void) | undefined;
const people: User[] = [];
const sessions: Session[] = [];
const tokens = new Map<string, string>();
const labels = new Map<string, string>();
const chatKeys = new Map<Folder, string>();
const schedules: { session: ConversationId; id: string }[] = [];
const fileText = (folder: Folder) => `Matrix file in ${folder.label}.\n`;
const chatText = (folder: Folder) => `Matrix chat in ${folder.label}.`;
const artifactText = (session: Session) => `Matrix artifact for ${session.label}.`;
const word = (value: boolean) => (value ? "yes" : "no");

function person(name: string, role: User["role"], limitedTo?: ConversationId, label = name): User {
    const { user, token } = app.config.addUser(
        name,
        role,
        limitedTo === undefined ? undefined : [String(limitedTo)],
    );

    tokens.set(user.id, token);
    labels.set(user.id, label);
    people.push(user);

    return user;
}

async function call(user: User, path: string, body?: unknown): Promise<Reply> {
    const response = await fetch(`${address}${path}`, {
        method: body === undefined ? "GET" : "POST",
        signal: AbortSignal.timeout(20_000),
        headers: {
            authorization: `Bearer ${tokens.get(user.id) ?? app.config.ownerToken}`,
            "X-Pocket": "1",
            "content-type": "application/json",
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    let parsed: unknown;

    try {
        parsed = JSON.parse(text);
    } catch {
        parsed = text;
    }

    return { status: response.status, body: parsed };
}

/** The combination stays in the matrix even if the owner's setter refuses one of its settings. */
async function trySetting<T>(set: () => T | Promise<T>): Promise<T | undefined> {
    try {
        return await set();
    } catch (error) {
        if (!(error instanceof HttpError) || (error.status !== 400 && error.status !== 403)) {
            throw error;
        }
    }
}

async function addSession(label: string, folder: Folder): Promise<Session> {
    const session = { label, folder, id: await newSession(app, folder.path) };

    sessions.push(session);

    return session;
}

/** At most two independent reads at once; preserve matrix order in the diagnostics. */
async function inTwos<T, R>(items: readonly T[], read: (item: T) => Promise<R>): Promise<R[]> {
    const results: R[] = [];

    for (let i = 0; i < items.length; i += 2) {
        results.push(...(await Promise.all(items.slice(i, i + 2).map(read))));
    }

    return results;
}

async function seedLists(session: Session): Promise<void> {
    const { id, folder } = session;

    await createArtifacts({} as PocketHost).tools![0]!.execute(
        {
            id: artifactName,
            title: "Matrix page",
            content: `<p>${artifactText(session)}</p>`,
        } as never,
        {
            conversationId: id,
            taskId: 4321,
            callId: `matrix-artifact-${session.label}`,
            agent: async () => ({ cwd: folder.path }),
            snapshot: app.harness.snapshot.bind(app.harness),
            commit: app.harness.commit.bind(app.harness),
        } as never,
        context,
    );
    await app.harness.commit(async (tx) => {
        const agent = await tx.createConversation({ ownership: { kind: "ownerless" } });

        (await tx.doc(AgentDoc, agent.id)).cwd = folder.path;
        (await tx.doc(SubagentsDoc, id)).agents["matrix-helper"] = {
            conversationId: agent.id,
            reported: [],
        };
    }, context);
    // The running list includes pending schedules. No model or shell process needs to be kept busy.
    const schedule = await app.commands.schedule(id, owner(app), {
        when: "in 2h matrix fixture",
        zone: "UTC",
    });

    schedules.push({ session: id, id: schedule.id });
}

before(async () => {
    for (const folder of folders) {
        mkdirSync(join(folder.path, child), { recursive: true });
        writeFileSync(join(folder.path, filename), fileText(folder));
    }

    app = await openApp(scriptedModel());
    stopAnswering = answerRequests(app, () => true);
    server = createServer(
        createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }),
    );
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const a = await addSession("A", workFolder);
    const b = await addSession("B", workFolder);
    const admin = owner(app);
    let starter: User | undefined;
    let shared: string[] = [];

    // Folder cutoffs and session creation must not land in the same millisecond.
    await until(() => app.now() > app.sessionMeta(b.id)!.createdAt, "a tick after A and B");

    // These setters change the same computer and share records. Apply the requested changes in order.
    for (const role of roles) {
        for (const chosen of yesNo) {
            for (const limited of [false, true]) {
                for (const level of FOLDER_LEVELS) {
                    for (const direct of yesNo) {
                        const name = `${role === "guest" ? "user" : role}, ${word(chosen)}, ${word(limited)}, ${level}, ${word(direct)}`;
                        const user = person(name, role, limited ? a.id : undefined);

                        app.setApprovalDays(admin, user.id, 0);

                        if (chosen) {
                            await trySetting(() =>
                                app.accessChanges.choosePerson(THIS_SERVER, user.id, true, admin),
                            );
                        }

                        await trySetting(() =>
                            app.accessChanges.setFolderLevel(
                                admin,
                                THIS_SERVER,
                                user.id,
                                work,
                                level,
                            ),
                        );

                        if (role === "guest" && chosen && level === "all") {
                            await trySetting(() =>
                                app.accessChanges.setRight(admin, {
                                    person: user.id,
                                    right: "reshares",
                                    on: true,
                                    computer: THIS_SERVER,
                                }),
                            );
                        }

                        if (direct) {
                            shared =
                                (await trySetting(() =>
                                    app.commands.shareSession(a.id, admin, [...shared, user.id]),
                                )) ?? shared;
                        }

                        if (chosen && !limited && !direct) {
                            if (role === "guest" && level === "start") {
                                starter = user;
                            } else if (role === "viewer" && level === "none") {
                                recipient = user;
                            }
                        }
                    }
                }
            }
        }
    }

    assert.equal(people.length, 80);

    for (const right of ["managesServer", "manages"] as const) {
        const serverManager = right === "managesServer";
        const level = serverManager ? "all" : "none";

        for (const index of [1, 2]) {
            const name = `Manage ${serverManager ? "Pi Pocket" : "this computer"} ${index}`;
            const user = person(name, "guest", undefined, `${name}: user, yes, no, ${level}, no`);

            app.setApprovalDays(admin, user.id, 0);
            await trySetting(() =>
                app.accessChanges.choosePerson(THIS_SERVER, user.id, true, admin),
            );
            await trySetting(() =>
                app.accessChanges.setRight(admin, {
                    person: user.id,
                    right,
                    on: true,
                    ...(serverManager ? {} : { computer: THIS_SERVER }),
                }),
            );

            // Manage Pi Pocket does not grant visibility. Give these managers work but not elsewhere,
            // so the budget route exercises both allowed and hidden sessions after its management check.
            if (serverManager) {
                await trySetting(() =>
                    app.accessChanges.setFolderLevel(admin, THIS_SERVER, user.id, work, level),
                );
            }
        }
    }

    const levelsSet = app.now();

    await until(() => Date.now() > levelsSet, "a tick after setting the levels");
    await addSession("C", workFolder);
    const d = await addSession("D", elsewhere);
    const e = await addSession("E", elsewhere);

    await app.commands.shareSession(e.id, admin, shared);
    assert.ok(starter);
    assert.ok(recipient);
    const { id } = await app.commands.createSession(starter, { cwd: work });

    sessions.push({ label: "F", id, folder: workFolder });
    assert.equal(people.length, 84);
    assert.equal(new Set(people.map((user) => user.name)).size, 84);
    assert.equal(sessions.length, 6);

    for (const session of sessions) {
        await seedLists(session);
    }

    for (const session of [a, d]) {
        await app.projectChat.post(admin, session.id, {
            text: chatText(session.folder),
            requestId: `matrix-fixture-${session.label}`,
        });
        chatKeys.set(session.folder, (await app.projectChat.thread(admin, session.id)).key);
    }
});

after(async () => {
    try {
        for (const schedule of schedules) {
            await app.commands.cancelSchedule(schedule.session, owner(app), schedule.id);
        }
    } finally {
        stopAnswering?.();
        server?.closeAllConnections();

        try {
            await Promise.all([
                app?.close(),
                server && new Promise<void>((resolve) => server.close(() => resolve())),
            ]);
        } finally {
            cleanUp();
        }
    }
});

function pairs<T extends Target>(targets: readonly T[]): Pair<T>[] {
    return people.flatMap((person) => targets.map((target) => ({ person, target })));
}

function fields(body: unknown): Record<string, unknown> {
    return typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
}

function array(body: unknown): unknown[] {
    assert.ok(Array.isArray(body), "expected an array in the HTTP reply");

    return body;
}

function sessionIds(body: unknown, key: string): Set<string> {
    return new Set(
        array(body).map((row) => {
            const id = fields(row)[key];

            assert.equal(typeof id, "number", `expected a numeric session id in ${key}`);

            return String(id);
        }),
    );
}

function describeReply({ status, body }: Reply): string {
    const error = fields(body).error ?? body;

    return `HTTP ${status}${status >= 400 && typeof error === "string" ? `: ${error.trim()}` : ""}`;
}

function mismatch({ person, target }: Pair<Target>, policy: string, route: string): Mismatch {
    const reshares = word(app.policy.reshares(person, THIS_SERVER));

    return {
        person: `${labels.get(person.id)!}, ${reshares}`,
        target: target.label,
        policy,
        route,
    };
}

function finish(
    test: TestContext,
    allowed: number,
    refused: number,
    exercisedAllowed: number,
    requests: number,
    failures: Mismatch[],
): void {
    test.diagnostic(
        `pairs: ${allowed + refused} (${allowed} allowed, ${refused} refused); exercised: ${exercisedAllowed} allowed, ${refused} refused; HTTP requests: ${requests}`,
    );
    const lines = [`PI_POCKET_MATRIX_SEED=${JSON.stringify(seed)}`];

    if (exercisedAllowed < 3 || refused < 3) {
        lines.push(
            `Coverage: need at least 3 of each outcome; exercised ${exercisedAllowed} allowed and ${refused} refused.`,
        );
    }

    if (failures.length > 0) {
        const cell = (value: string) => value.replaceAll("|", "\\|").replace(/\s+/g, " ");

        lines.push(
            `${failures.length} mismatches:`,
            "| Person (role, chosen, limited, level, direct share, can reshare) | Session / folder | Policy | Route |",
            "| --- | --- | --- | --- |",
            ...failures.map(
                (row) =>
                    `| ${[row.person, row.target, row.policy, row.route].map(cell).join(" | ")} |`,
            ),
        );
    }

    if (lines.length > 1) {
        assert.fail(lines.join("\n"));
    }
}

const see = ({ person, target }: Pair) => app.policy.maySee(person, String(target.id));
const steer = ({ person, target }: Pair) => app.policy.maySteer(person, String(target.id));
const share = ({ person, target }: Pair) => app.policy.mayShare(person, String(target.id));
const browse = (person: User) => app.policy.mayBrowse(person, THIS_SERVER);
const useFolder = (person: User, path: string) =>
    app.policy.mayUseFolder(person, THIS_SERVER, path);
const allow = (allowed: boolean, refusal: number): Decision => ({
    allowed,
    status: allowed ? 200 : refusal,
});
// Project chat gives the same 404 for missing session and folder access (project-chat.ts #place).
const projectChat = (pair: Pair) =>
    allow(
        see(pair) && app.policy.mayChatIn(pair.person, THIS_SERVER, pair.target.folder.path),
        404,
    );
// For actions that first require session visibility, even a person refused the action gets 404 if it is hidden.
const visibleThen =
    (action: (pair: Pair) => boolean) =>
    (pair: Pair): Decision =>
        see(pair) ? allow(action(pair), 403) : allow(false, 404);
const expected = ({ allowed, status }: Decision) =>
    `${allowed ? "allow" : "refuse"} (HTTP ${status})`;

/** One HTTP request per person decides all six membership pairs. Also report ids outside the fixture. */
function list(path: string, ids: (body: unknown) => Set<string>): void {
    it(`GET ${path}`, async (test) => {
        const results = await inTwos(people, async (person) => {
            const cases = sessions.map((target) => ({ person, target }));
            const visible = new Set(cases.filter(see).map(({ target }) => String(target.id)));
            const failures: Mismatch[] = [];
            let list: Set<string>;

            try {
                const answer = await call(person, path);

                assert.equal(answer.status, 200, describeReply(answer));
                list = ids(answer.body);
            } catch (error) {
                return {
                    allowed: visible.size,
                    failures: cases.map((pair) =>
                        mismatch(
                            pair,
                            visible.has(String(pair.target.id)) ? "included" : "omitted",
                            String(error),
                        ),
                    ),
                };
            }

            for (const pair of cases) {
                const id = String(pair.target.id);
                const includes = list.delete(id);

                if (visible.has(id) !== includes) {
                    failures.push(
                        mismatch(
                            pair,
                            includes ? "omitted" : "included",
                            includes ? "HTTP 200, included" : "HTTP 200, omitted",
                        ),
                    );
                }
            }

            for (const id of list) {
                failures.push(
                    mismatch(
                        { person, target: { label: `unexpected id ${id}` } },
                        "not in expected set",
                        "HTTP 200, included",
                    ),
                );
            }

            return { allowed: visible.size, failures };
        });
        const allowed = results.reduce((sum, row) => sum + row.allowed, 0);

        finish(
            test,
            allowed,
            people.length * sessions.length - allowed,
            allowed,
            people.length,
            results.flatMap((row) => row.failures),
        );
    });
}

type ReadCheck = {
    ask(pair: Pair): Promise<Reply>;
    policy(pair: Pair): Decision;
    inspect?(pair: Pair, reply: Reply, decision: Decision): string | undefined;
};

function read(name: string, check: ReadCheck): void {
    it(name, async (test) => {
        const cases = pairs(sessions).map((pair) => ({ pair, decision: check.policy(pair) }));
        const failures = await inTwos(cases, async ({ pair, decision }) => {
            try {
                const reply = await check.ask(pair);
                const problem =
                    reply.status === decision.status
                        ? check.inspect?.(pair, reply, decision)
                        : undefined;

                return reply.status === decision.status && problem === undefined
                    ? []
                    : [
                          mismatch(
                              pair,
                              expected(decision),
                              `${describeReply(reply)}${problem === undefined ? "" : `; ${problem}`}`,
                          ),
                      ];
            } catch (error) {
                return [mismatch(pair, expected(decision), String(error))];
            }
        });
        const allowed = cases.filter(({ decision }) => decision.allowed).length;

        finish(test, allowed, cases.length - allowed, allowed, cases.length, failures.flat());
    });
}

/** A partial Fisher–Yates shuffle, with an independent, reproducible stream for each route. */
function sample<T>(name: string, allowed: T[]): T[] {
    let state =
        createHash("sha256").update(seed).update("\0").update(name).digest().readUInt32LE() || 1;
    const count = Math.min(5, allowed.length);

    for (let i = 0; i < count; i++) {
        state ^= state << 13;
        state ^= state >>> 17;
        state ^= state << 5;
        const j = i + ((state >>> 0) % (allowed.length - i));

        [allowed[i], allowed[j]] = [allowed[j]!, allowed[i]!];
    }

    return allowed.slice(0, count);
}

type ChangeCheck<T extends Target, State> = {
    ask(pair: Pair<T>, before: State): Promise<Reply>;
    policy(pair: Pair<T>): Decision;
    state(pair: Pair<T>): State | Promise<State>;
    changed(pair: Pair<T>, before: State, after: State, reply: Reply): boolean | Promise<boolean>;
    restore?(pair: Pair<T>, before: State): Promise<unknown>;
};

function change<T extends Target, State>(
    name: string,
    targets: readonly T[],
    check: ChangeCheck<T, State>,
): void {
    it(name, async (test) => {
        const cases = pairs(targets).map((pair) => ({ pair, decision: check.policy(pair) }));
        const refused = cases.filter(({ decision }) => !decision.allowed);
        const allowed = cases.filter(({ decision }) => decision.allowed);
        const picked = sample(name, allowed);
        const failures: Mismatch[] = [];

        // Serial: a snapshot and its comparison must bracket only this request.
        for (const { pair, decision } of [...refused, ...picked]) {
            const before = await check.state(pair);
            let reply: Reply | undefined;
            let answer: string;

            try {
                reply = await check.ask(pair, before);
                answer = describeReply(reply);
            } catch (error) {
                answer = String(error);
            }

            const after = await check.state(pair);
            const touched = !isDeepStrictEqual(before, after);
            let effect: string | undefined;

            try {
                if (!decision.allowed && touched) {
                    effect = "state changed despite policy refusal";
                } else if (
                    decision.allowed &&
                    reply?.status === 200 &&
                    !(await check.changed(pair, before, after, reply))
                ) {
                    effect = "expected state change missing or wrong";
                }
            } finally {
                // Moves and shares change who can see the source. Keep the fixture for the next pair.
                if (touched) {
                    await check.restore?.(pair, before);
                }
            }

            if (reply?.status !== decision.status || effect !== undefined) {
                failures.push(
                    mismatch(
                        pair,
                        expected(decision),
                        effect === undefined ? answer : `${answer}; ${effect}`,
                    ),
                );
            }
        }

        finish(
            test,
            allowed.length,
            refused.length,
            picked.length,
            refused.length + picked.length,
            failures,
        );
    });
}

list("/api/sessions", (body) => sessionIds(body, "id"));
list("/api/subagents", (body) => sessionIds(body, "id"));
list("/api/artifacts", (body) => sessionIds(body, "session"));
list("/api/spend", (body) => sessionIds(fields(body).sessions, "id"));
list("/api/running", (body) => sessionIds(body, "id"));

read("GET /api/sessions/:id/share", {
    ask: ({ person, target }) => call(person, `/api/sessions/${target.id}/share`),
    policy: visibleThen(share),
    inspect: (_pair, { body }, { allowed }) =>
        allowed &&
        (!Array.isArray(fields(body).sharedWith) ||
            !array(fields(body).people).some((row) => fields(row).id === recipient.id))
            ? "the share list or its eligible recipient is missing"
            : undefined,
});

read("GET /api/c/:id/files", {
    ask: ({ person, target }) => call(person, `/api/c/${target.id}/files`),
    policy: visibleThen(steer),
    inspect: (_pair, { body }, { allowed }) =>
        allowed && !array(fields(body).files).includes(filename)
            ? "the fixture file is missing"
            : undefined,
});

read("GET /api/c/:id/download", {
    ask: ({ person, target }) =>
        call(
            person,
            `/api/c/${target.id}/download?path=${encodeURIComponent(join(target.folder.path, filename))}`,
        ),
    policy: visibleThen(steer),
    inspect: ({ target }, { body }, { allowed }) =>
        allowed && body !== fileText(target.folder) ? "wrong file contents" : undefined,
});

read("GET /a/:id/:artifact", {
    ask: ({ person, target }) => call(person, `/a/${target.id}/${artifactName}`),
    policy: (pair) => allow(see(pair), 404),
    inspect: ({ target }, { body }, { allowed }) =>
        allowed && (typeof body !== "string" || !body.includes(artifactText(target)))
            ? "the fixture artifact is missing"
            : undefined,
});

read("GET /api/fs", {
    ask: ({ person, target }) =>
        call(person, `/api/fs?path=${encodeURIComponent(target.folder.path)}`),
    // A browser that may browse the computer gets a 200 picker of its given folders if it cannot enter this one.
    policy: ({ person, target }) =>
        allow(browse(person) && useFolder(person, target.folder.path), browse(person) ? 200 : 403),
    inspect: ({ person, target }, { status, body }, { allowed }) => {
        if (status !== 200) {
            return;
        }

        const listing = fields(body);
        const opened = listing.path === target.folder.path;
        const dirs = array(listing.dirs).map((row) => fields(row).path);
        const fixtureChild = join(target.folder.path, child);

        if (allowed && (!opened || !dirs.includes(fixtureChild))) {
            return "did not list the requested folder and its child";
        }

        if (!allowed && (listing.path !== "" || opened || dirs.includes(fixtureChild))) {
            return "opened the requested folder instead of falling back to given folders";
        }

        if (
            [...dirs, ...array(listing.recent)].some(
                (path) => typeof path !== "string" || !useFolder(person, path),
            )
        ) {
            return "listed a path not allowed by mayUseFolder";
        }
    },
});

read("GET /api/sessions/:id/project-chat", {
    ask: ({ person, target }) => call(person, `/api/sessions/${target.id}/project-chat`),
    policy: projectChat,
    inspect: ({ target }, { body }, { allowed }) =>
        allowed &&
        !array(fields(body).messages).some((row) => fields(row).text === chatText(target.folder))
            ? "the fixture chat message is missing"
            : undefined,
});

const sessionState = () => app.harness.snapshot(SessionsDoc, context);
const sessionRecord = async ({ target }: Pair) => (await sessionState())?.items[String(target.id)];

function createdSession(
    person: User,
    folder: Folder,
    before: Awaited<ReturnType<typeof sessionState>>,
    after: Awaited<ReturnType<typeof sessionState>>,
    reply: Reply,
): boolean {
    const id = String(fields(reply.body).id);
    const created = after?.items[id];

    return (
        before?.items[id] === undefined &&
        created?.createdBy === person.id &&
        created.cwd === folder.path &&
        Object.keys(after?.items ?? {}).length === Object.keys(before?.items ?? {}).length + 1
    );
}

change("POST /api/sessions", folders, {
    ask: ({ person, target }) => call(person, "/api/sessions", { cwd: target.path }),
    policy: ({ person, target }) =>
        allow(app.policy.mayStart(person, THIS_SERVER) && useFolder(person, target.path), 403),
    state: sessionState,
    changed: ({ person, target }, before, after, reply) =>
        createdSession(person, target, before, after, reply),
});

const mayPlace = (pair: Pair, folder: string) =>
    steer(pair) &&
    app.policy.mayStartThere(pair.person, String(pair.target.id)) &&
    useFolder(pair.person, folder);

change("POST /api/c/:id/fork", sessions, {
    ask: ({ person, target }) => call(person, `/api/c/${target.id}/fork`, {}),
    policy: visibleThen((pair) => mayPlace(pair, pair.target.folder.path)),
    state: sessionState,
    changed: ({ person, target }, before, after, reply) =>
        createdSession(person, target.folder, before, after, reply),
});

// Include a destination inside the granted folder and an ungranted destination. Every request is a real move.
const destination = (session: Session) =>
    join(session.label === "B" || session.label === "F" ? elsewhere.path : work, child);

change("POST /api/c/:id/configure (cwd)", sessions, {
    ask: ({ person, target }) =>
        call(person, `/api/c/${target.id}/configure`, { cwd: destination(target) }),
    policy: visibleThen((pair) => mayPlace(pair, destination(pair.target))),
    state: async (pair) => {
        const [record, agent] = await Promise.all([
            sessionRecord(pair),
            app.harness.snapshot(AgentDoc, pair.target.id, context),
        ]);

        return { record: record?.cwd, agent: agent?.cwd };
    },
    changed: ({ target }, _before, after) =>
        after.record === destination(target) && after.agent === destination(target),
    restore: ({ target }) =>
        app.commands.configure(target.id, owner(app), { cwd: target.folder.path }),
});

change("POST /api/sessions/:id/share", sessions, {
    state: async (pair) => {
        const meta = await sessionRecord(pair);

        return { with: [...(meta?.sharedWith ?? [])], by: { ...meta?.sharedBy } };
    },
    ask: ({ person, target }, before) =>
        call(person, `/api/sessions/${target.id}/share`, {
            people: [...before.with, recipient.id],
        }),
    policy: visibleThen(share),
    changed: ({ person }, before, after) =>
        isDeepStrictEqual(after.with, [...before.with, recipient.id]) &&
        after.by[recipient.id] === person.id,
    restore: ({ target }, before) => app.commands.shareSession(target.id, owner(app), before.with),
});

const newFolder = ({ person, target }: Pair<Folder>) => join(target.path, `made-by-${person.id}`);

change("POST /api/fs", folders, {
    ask: (pair) => call(pair.person, "/api/fs", { path: newFolder(pair) }),
    policy: (pair) => allow(browse(pair.person) && useFolder(pair.person, newFolder(pair)), 403),
    state: (pair) => existsSync(newFolder(pair)),
    changed: (_pair, before, after) => !before && after,
});

change("POST /api/folder-favorites", folders, {
    ask: ({ person, target }) =>
        call(person, "/api/folder-favorites", { path: target.path, starred: true }),
    policy: ({ person }) => allow(browse(person), 403),
    state: async ({ person }) =>
        (await app.harness.snapshot(FolderFavoritesDoc, context))?.users[person.id] ?? [],
    changed: ({ target }, before, after) => isDeepStrictEqual(after, [...before, target.path]),
});

change("POST /api/spend (session budget)", sessions, {
    state: async (pair) => (await sessionRecord(pair))?.budget,
    ask: ({ person, target }, before) =>
        call(person, "/api/spend", { session: target.id, budget: (before ?? 0) + 1 }),
    // The session budget checks server management before session visibility (spend.ts).
    policy: (pair) =>
        app.policy.managesServer(pair.person) ? allow(see(pair), 404) : allow(false, 403),
    changed: (_pair, before, after) => after === (before ?? 0) + 1,
});

const hookName = ({ person, target }: Pair) => `Matrix ${target.label}: ${person.name}`;

change("POST /api/hooks", sessions, {
    ask: (pair) =>
        call(pair.person, "/api/hooks", { target: Number(pair.target.id), name: hookName(pair) }),
    policy: visibleThen(steer),
    state: async () => (await app.harness.snapshot(HooksDoc, context))?.items ?? {},
    changed: (pair, before, after, reply) => {
        const id = String(fields(reply.body).id);
        const row = after[id];

        return (
            before[id] === undefined &&
            Object.keys(after).length === Object.keys(before).length + 1 &&
            row?.by === pair.person.id &&
            row.target === Number(pair.target.id) &&
            row.name === hookName(pair)
        );
    },
});

change("POST /api/sessions/:id/project-chat", sessions, {
    ask: ({ person, target }) =>
        call(person, `/api/sessions/${target.id}/project-chat`, {
            text: `Matrix message for ${target.label}.`,
            requestId: `matrix-${target.label}-${person.id}`,
        }),
    policy: projectChat,
    state: async ({ target }) =>
        (await app.harness.snapshot(ProjectChatDoc, chatKeys.get(target.folder)!, context))
            ?.messages ?? [],
    changed: ({ person }, before, after, reply) =>
        after.length === before.length + 1 &&
        after.some(
            (row) =>
                row.id === fields(reply.body).id &&
                row.userId === person.id &&
                !before.some((earlier) => earlier.id === row.id),
        ),
});
