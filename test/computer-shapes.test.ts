// A computer's shape (`web/computer-shapes.js`; `config.ts` `StoredRunner.shape`, `StoredServer.shape`): the shape its
// sessions' state marks are drawn in. Whoever is in charge of a computer chooses it; every session says its computer's
// shape to whoever sees the session; a newly linked computer takes a shape no computer has. A real App over HTTP.
import {
    type App,
    cleanUp,
    context,
    fakeTab,
    newSession,
    openApp,
    owner,
    root,
    scriptedModel,
    until,
} from "./helpers.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, beforeEach, describe, it, test } from "node:test";
import type { ConversationId } from "@earendil-works/pi-durable";
import { THIS_SERVER } from "../src/server/access.ts";
import { ConfigStore, type User } from "../src/server/config.ts";
import { SessionsDoc } from "../src/server/docs.ts";
import { createHandler } from "../src/server/http.ts";
import { newIdentity } from "../src/server/runner-link/secure-link.ts";
import {
    COMPUTER_SHAPES,
    defaultShape,
    freeShape,
    isShapeId,
    RUNNER_SHAPE,
    SERVER_SHAPE,
    SHAPE_IDS,
} from "../web/computer-shapes.js";

let app: App;
let server: Server;
let address: string;
const tokens = new Map<string, string>();
/** Chosen for this server and for the laptop, in charge of neither. */
let guest: User;
/** Chosen for this server, with Manage this computer there. */
let manager: User;
/** Invited to one session on the laptop: told of no computer. */
let invited: User;
/** A linked computer from before shapes: nothing is stored for it. */
let laptop: string;
/** A session on this server, and one on the laptop. */
let here: ConversationId;
let there: ConversationId;

function person(name: string, role: User["role"], sessions?: string[]): User {
    const { user, token } = app.config.addUser(name, role, sessions);

    tokens.set(user.id, token);

    return user;
}

async function call<T = Record<string, unknown>>(
    user: User,
    path: string,
    body?: unknown,
): Promise<{ status: number; body: T }> {
    const response = await fetch(`${address}/api/${path}`, {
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

    return { status: response.status, body: parsed as T };
}

const choose = (by: User, shape: unknown, computer = THIS_SERVER) =>
    call<{ shape?: string; error?: string }>(by, `runners/${computer}/settings`, { shape });
/** What the session list says of session `id` to `user`; undefined when it is not in their list. */
const item = (user: User, id: ConversationId) =>
    app.sessions(user).find((each) => each.id === Number(id)) as
        { id: number; runner?: string; computerShape?: string } | undefined;
/** `config.json` as it is now. */
const saved = () =>
    JSON.parse(readFileSync(app.config.file, "utf8")) as {
        server?: { shape?: string; stopAsking?: true };
        runners?: { id: string; shape?: string; stopAsking?: true }[];
    };

before(async () => {
    app = await openApp(scriptedModel());
    server = createServer(
        createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }),
    );
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    laptop = app.config.addRunner("Laptop", owner(app).id, newIdentity().publicKey).id;
    here = await newSession(app);
    there = await newSession(app);
    await app.harness.commit(async (tx) => {
        (await tx.doc(SessionsDoc)).items[String(there)]!.runner = laptop;
    }, context);
    guest = person("Guest", "guest");
    manager = person("Manager", "guest");
    invited = person("Invited", "guest", [String(there)]);
    app.config.setUsers(THIS_SERVER, [guest.id, manager.id]);
    app.config.setUsers(laptop, [guest.id]);
    app.accessChanges.setRight(owner(app), {
        person: manager.id,
        right: "manages",
        on: true,
        computer: THIS_SERVER,
    });
    await app.commands.shareSession(here, owner(app), [guest.id]);
    await app.commands.shareSession(there, owner(app), [guest.id]);
    app.accessChanged();
});

// Each test starts as a server from before shapes: nothing chosen, nothing stored.
beforeEach(() => {
    app.config.setComputerShape(THIS_SERVER, null);
    app.config.setComputerShape(laptop, null);
});

after(async () => {
    await app?.close();
    server?.closeAllConnections();
    await new Promise((resolve) => server?.close(resolve));
    cleanUp();
});

describe("the shapes", () => {
    it("are 20, each complete: a name, a whole-pixel box of 12 at most, an outline, and a center inside the box", () => {
        assert.equal(COMPUTER_SHAPES.length, 20);
        assert.equal(new Set(SHAPE_IDS).size, 20, "no id twice");
        assert.equal(new Set(COMPUTER_SHAPES.map((each) => each.name)).size, 20, "no name twice");
        assert.deepEqual(
            SHAPE_IDS,
            COMPUTER_SHAPES.map((each) => each.id),
        );

        for (const shape of COMPUTER_SHAPES) {
            assert.match(shape.id, /^[a-z]+(-[a-z]+)*$/, shape.id);
            assert.ok(shape.name.length > 0, shape.id);

            for (const side of [shape.w, shape.h]) {
                assert.ok(
                    Number.isInteger(side) && side >= 7 && side <= 12,
                    `${shape.id}: ${side}`,
                );
            }

            assert.ok(shape.cx > 0 && shape.cx < shape.w, `${shape.id}: cx`);
            assert.ok(shape.cy > 0 && shape.cy < shape.h, `${shape.id}: cy`);
            // One closed outline, and nothing that would end the svg attribute or the CSS string it is put in.
            assert.match(shape.d, /^M[-\d. A-Za-z]+Z$/, shape.id);
        }
    });

    it("start with the circle, this server's until someone chooses; a linked computer's is the triangle", () => {
        assert.deepEqual(SHAPE_IDS.slice(0, 3), ["circle", "square", "triangle"]);
        assert.equal(SERVER_SHAPE, "circle");
        assert.equal(RUNNER_SHAPE, "triangle");
        assert.equal(defaultShape(false), "circle");
        assert.equal(defaultShape(true), "triangle");
    });

    it("know their ids, and nothing else", () => {
        assert.equal(isShapeId("star"), true);

        for (const other of ["Star", "", "blob", 3, null, undefined, {}, "constructor"]) {
            assert.equal(isShapeId(other), false, JSON.stringify(other));
        }
    });

    it("give the first one nobody has, and the triangle when all are taken", () => {
        assert.equal(freeShape([]), "circle");
        assert.equal(freeShape(["circle"]), "square");
        assert.equal(freeShape(["square", "circle", "circle"]), "triangle");
        assert.equal(freeShape(["triangle", "circle"]), "square");
        assert.equal(freeShape(SHAPE_IDS.filter((id) => id !== "plus")), "plus");
        assert.equal(freeShape(SHAPE_IDS), "triangle");
    });
});

describe("a server from before shapes", () => {
    it("has the shapes of its kind: the circle here, the triangle on a linked computer, and nothing new is said or stored", () => {
        assert.equal(app.config.computerShape(THIS_SERVER), "circle");
        assert.equal(app.config.computerShape(laptop), "triangle");
        assert.equal(app.config.runnerById(laptop)?.shape, undefined);
        assert.equal(saved().server?.shape, undefined);
        assert.equal("shape" in app.thisServer(owner(app))!, false);
        assert.equal("shape" in app.runners.list(owner(app))[0]!, false);

        for (const id of [here, there]) {
            assert.ok(item(owner(app), id));
            assert.equal("computerShape" in item(owner(app), id)!, false);
        }
    });

    it("draws the default for a shape it does not know, and for a computer that is gone", async () => {
        // A newer version's shape, kept by a server that was since put back to this one.
        app.config.setComputerShape(laptop, "tesseract");
        assert.equal(app.config.computerShape(laptop), "triangle");
        assert.equal("computerShape" in item(owner(app), there)!, false);
        assert.equal("shape" in app.runners.list(owner(app))[0]!, false);

        assert.equal(app.config.computerShape("no-such-computer"), "triangle");
    });
});

describe("choosing a computer's shape", () => {
    it("lets the owner choose this server's: saved, and in its record", async () => {
        const answer = await choose(owner(app), "hexagon");

        assert.equal(answer.status, 200);
        assert.equal(answer.body.shape, "hexagon");
        assert.equal(app.config.computerShape(THIS_SERVER), "hexagon");
        assert.equal(saved().server?.shape, "hexagon");
        assert.equal(app.thisServer(owner(app))?.shape, "hexagon");
    });

    it("lets someone who manages this server choose it", async () => {
        assert.equal((await choose(manager, "star")).status, 200);
        assert.equal(app.config.computerShape(THIS_SERVER), "star");
    });

    it("lets who is in charge of a linked computer choose its shape", async () => {
        const answer = await choose(owner(app), "diamond", laptop);

        assert.equal(answer.status, 200);
        assert.equal(answer.body.shape, "diamond");
        assert.equal(saved().runners?.find((each) => each.id === laptop)?.shape, "diamond");
    });

    it("refuses someone chosen for a computer who is not in charge of it, and someone told of no computer", async () => {
        for (const [by, computer] of [
            [guest, THIS_SERVER],
            [guest, laptop],
            [invited, THIS_SERVER],
            [manager, laptop],
        ] as const) {
            const answer = await choose(by, "star", computer);

            assert.ok([403, 404].includes(answer.status), `${by.name}: ${answer.status}`);
            assert.equal(answer.body.shape, undefined);
        }

        assert.equal(app.config.computerShape(THIS_SERVER), "circle");
        assert.equal(app.config.computerShape(laptop), "triangle");
        assert.equal(saved().server?.shape, undefined);
    });

    it("refuses what is no shape, and saves nothing of that request", async () => {
        for (const shape of ["blob", "Star", "", 3, true, ["star"], { id: "star" }]) {
            const answer = await call<{ error?: string }>(
                owner(app),
                "runners/this-server/settings",
                {
                    shape,
                    downloads: "/somewhere/else",
                },
            );

            assert.equal(answer.status, 400, JSON.stringify(shape));
            assert.equal(answer.body.error, "shape must be one of the computer shapes, or null.");
        }

        assert.equal(app.config.computerShape(THIS_SERVER), "circle");
        assert.equal(app.config.serverDownloads, undefined, "the folder beside it was not saved");
    });

    it("goes back to the default of its kind with null, and leaves nothing in the file", async () => {
        await choose(owner(app), "star");
        await choose(owner(app), "star", laptop);

        assert.equal((await choose(owner(app), null)).status, 200);
        assert.equal((await choose(owner(app), null, laptop)).status, 200);
        assert.equal(app.config.computerShape(THIS_SERVER), "circle");
        assert.equal(app.config.computerShape(laptop), "triangle");
        assert.equal(saved().server?.shape, undefined);
        assert.equal("shape" in saved().runners!.find((each) => each.id === laptop)!, false);
        assert.equal("shape" in app.thisServer(owner(app))!, false);
    });

    it("lets two computers have the same shape", async () => {
        assert.equal((await choose(owner(app), "drop")).status, 200);
        assert.equal((await choose(owner(app), "drop", laptop)).status, 200);
        assert.equal(app.config.computerShape(THIS_SERVER), "drop");
        assert.equal(app.config.computerShape(laptop), "drop");
    });

    it("leaves a computer's other settings as they are", async () => {
        await call(owner(app), "runners/this-server/settings", { name: "Opti two" });

        try {
            assert.equal((await choose(owner(app), "pill")).status, 200);
            assert.equal(app.config.serverName, "Opti two");

            // And a change of the others leaves the shape.
            await call(owner(app), "runners/this-server/settings", { name: "Opti three" });
            assert.equal(app.config.computerShape(THIS_SERVER), "pill");
        } finally {
            app.config.setServerName(null);
        }
    });
});

test("computer settings recheck management rights after reading the request", async (t) => {
    const requireManage = app.policy.requireManage.bind(app.policy);
    const shape = app.config.computerShape(THIS_SERVER);
    const next = shape === "pill" ? "hexagon" : "pill";
    let reads = 0;

    t.mock.method(app.policy, "requireManage", (user: User, computer: string) => {
        requireManage(++reads === 1 ? user : guest, computer);
    });

    try {
        assert.equal((await choose(manager, next)).status, 403);
        assert.equal(app.config.computerShape(THIS_SERVER), shape);
    } finally {
        app.config.setComputerShape(THIS_SERVER, shape ?? null);
    }
});

describe("Stop asking shares the shape setting's access check", () => {
    it("saves it per computer for managers, refuses guests, and omits it when off", async () => {
        const here = "runners/this-server/settings";
        const there = `runners/${laptop}/settings`;
        const set = (by: User, path: string, stopAsking: unknown) =>
            call<{ stopAsking?: true; error?: string }>(by, path, { stopAsking });

        try {
            assert.equal((await set(guest, here, true)).status, 403);
            assert.equal((await set(guest, there, true)).status, 403);
            assert.equal((await set(manager, there, true)).status, 403);
            assert.equal(saved().server?.stopAsking, undefined);
            assert.equal(app.config.computer(laptop)?.stopAsking, undefined);
            assert.deepEqual(await set(manager, here, "true"), {
                status: 400,
                body: { error: "stopAsking must be true or false." },
            });
            assert.equal(saved().server?.stopAsking, undefined);

            const enabled = await set(manager, here, true);

            assert.equal(enabled.status, 200);
            assert.equal(enabled.body.stopAsking, true);
            assert.equal(saved().server?.stopAsking, true);
            assert.equal(app.config.computer(laptop)?.stopAsking, undefined);

            const remote = await set(owner(app), there, true);

            assert.equal(remote.status, 200);
            assert.equal(remote.body.stopAsking, true);
            assert.equal(saved().runners!.find((each) => each.id === laptop)?.stopAsking, true);
            assert.equal(app.runners.list(guest)[0]?.stopAsking, undefined);

            for (const path of [here, there]) {
                const disabled = await set(owner(app), path, false);

                assert.equal(disabled.status, 200);
                assert.equal("stopAsking" in disabled.body, false);
            }

            assert.equal(saved().server?.stopAsking, undefined);
            assert.equal(
                saved().runners!.find((each) => each.id === laptop)?.stopAsking,
                undefined,
            );
        } finally {
            app.config.setStopAsking(THIS_SERVER, false);
            app.config.setStopAsking(laptop, false);
        }
    });
});

describe("who is told a computer's shape", () => {
    it("says it with each of its sessions, to everyone who sees the session", async () => {
        await choose(owner(app), "hexagon");
        await choose(owner(app), "diamond", laptop);

        for (const reader of [owner(app), guest]) {
            assert.equal(item(reader, here)?.computerShape, "hexagon", reader.name);
            assert.equal(item(reader, there)?.computerShape, "diamond", reader.name);
        }

        // Invited to the one session, and told of no computer: its mark is still drawn right.
        assert.deepEqual(app.runners.list(invited), []);
        assert.equal(app.thisServer(invited), undefined);
        assert.equal(item(invited, there)?.computerShape, "diamond");
        assert.equal(item(invited, here), undefined, "a session that is not theirs says nothing");
    });

    it("names it on the computer for everyone it is listed for, in charge or not", async () => {
        await choose(owner(app), "diamond", laptop);
        await choose(owner(app), "hexagon");

        assert.equal(app.runners.list(owner(app))[0]?.shape, "diamond");
        assert.equal(app.runners.list(guest)[0]?.shape, "diamond");
        assert.equal(app.thisServer(manager)?.shape, "hexagon");
        // This server's record is for who is in charge of it: its sessions tell the others.
        assert.equal(app.thisServer(guest), undefined);
    });

    it("sends every open tab its session list again at once, and the computers again", async () => {
        const tabs = [owner(app), guest, invited].map((each) => fakeTab(undefined, each));

        await Promise.all(tabs.map((tab) => app.attach(tab.client)));

        try {
            const [owners, guests, inviteds] = tabs as [
                (typeof tabs)[number],
                (typeof tabs)[number],
                (typeof tabs)[number],
            ];
            const shapeIn = (tab: (typeof tabs)[number], id: ConversationId) =>
                (
                    tab.last("sessions") as unknown as
                        { id: number; computerShape?: string }[] | undefined
                )?.find((each) => each.id === Number(id))?.computerShape;

            await choose(owner(app), "star", laptop);

            for (const tab of tabs) {
                await until(() => shapeIn(tab, there) === "star", `${tab.client.user.name}'s list`);
            }

            await until(
                () =>
                    (guests.last("runners") as unknown as { shape?: string }[] | undefined)?.[0]
                        ?.shape === "star",
                "the guest's computers, sent again",
            );
            assert.deepEqual(inviteds.last("runners") ?? [], []);

            await choose(owner(app), "plus");
            await until(() => shapeIn(owners, here) === "plus", "the owner's list");
            await until(() => shapeIn(guests, here) === "plus", "the guest's list");
            await until(
                () => owners.last("this-server")?.shape === "plus",
                "this server's record, sent again to the owner",
            );
            assert.equal(guests.last("this-server"), undefined);

            // Back to the default: the lists leave it out again.
            await choose(owner(app), null, laptop);

            for (const tab of tabs) {
                await until(
                    () => tab.last("sessions") !== undefined && shapeIn(tab, there) === undefined,
                    `${tab.client.user.name}'s list, without the shape`,
                );
            }
        } finally {
            for (const tab of tabs) {
                app.detach(tab.client);
            }
        }
    });
});

describe("a newly linked computer", () => {
    it("takes the first shape no computer has, and keeps it", async () => {
        // This server has the circle, the laptop the triangle.
        const first = app.config.addRunner("Desk", owner(app).id, newIdentity().publicKey);

        try {
            assert.equal(first.shape, "square");
            assert.equal(saved().runners?.find((each) => each.id === first.id)?.shape, "square");

            // A shape someone chose counts as taken too.
            await choose(owner(app), "diamond");

            const second = app.config.addRunner("Tower", owner(app).id, newIdentity().publicKey);

            try {
                // The circle is free again, since this server left it.
                assert.equal(second.shape, "circle");
                // What an older computer took does not move when a shape frees up.
                assert.equal(app.config.computerShape(first.id), "square");
            } finally {
                app.config.removeRunner(second.id);
            }
        } finally {
            app.config.removeRunner(first.id);
        }
    });

    it("takes the square on a server that has no linked computer yet, and each next one another shape", () => {
        // A server of its own: no computer linked, nothing chosen.
        const config = new ConfigStore(join(root, "shapes-alone"));
        const boss = config.linkerOf(THIS_SERVER)!;
        const add = (name: string) => config.addRunner(name, boss, newIdentity().publicKey);

        // This server has the circle, the first shape.
        assert.equal(config.computerShape(THIS_SERVER), "circle");
        assert.equal(add("First").shape, "square");
        assert.equal(add("Second").shape, "triangle");
        assert.equal(add("Third").shape, "diamond");

        // Read again from its file, each keeps its shape.
        assert.deepEqual(
            new ConfigStore(join(root, "shapes-alone")).runners.map((each) => each.shape),
            ["square", "triangle", "diamond"],
        );

        // More computers than shapes: the rest share the triangle.
        for (let count = 3; count < SHAPE_IDS.length - 1; count += 1) {
            add(`More ${count}`);
        }

        assert.equal(new Set(config.runners.map((each) => each.shape)).size, SHAPE_IDS.length - 1);
        assert.equal(add("One too many").shape, "triangle");
    });
});
