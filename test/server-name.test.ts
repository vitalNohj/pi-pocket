// This server's name (`config.ts` `StoredServer.name`): whoever is in charge of it names it, everyone signed in is
// told it, and no linked computer has the same name. Not named, it is "This server". A real App over HTTP.
import { type App, cleanUp, fakeTab, openApp, owner, scriptedModel, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, it } from "node:test";
import { THIS_SERVER } from "../src/server/access.ts";
import { cleanComputerName, COMPUTER_NAME_MAX, type User } from "../src/server/config.ts";
import { createHandler } from "../src/server/http.ts";
import { newIdentity } from "../src/server/runner-link/secure-link.ts";

let app: App;
let server: Server;
let address: string;
const tokens = new Map<string, string>();
/** Chosen for this server, and no more. */
let guest: User;
/** Chosen for this server, with Manage this computer there. */
let manager: User;
/** Signed in, and chosen for nothing. */
let stranger: User;
/** A linked computer's id, named Laptop. */
let laptop: string;

function person(name: string, role: User["role"]): User {
    const { user, token } = app.config.addUser(name, role);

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

const name = (by: User, value: unknown, computer = THIS_SERVER) =>
    call<{ name?: string; named?: string; error?: string }>(by, `runners/${computer}/settings`, {
        name: value,
    });
/** The name the hello tells `user`; undefined when it tells none. */
const told = async (user: User) => ((await app.hello(user)).server as { name?: string }).name;
/** This server's record as `config.json` holds it now. */
const saved = () =>
    (JSON.parse(readFileSync(app.config.file, "utf8")) as { server?: { name?: string } }).server;

before(async () => {
    app = await openApp(scriptedModel());
    server = createServer(
        createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }),
    );
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    guest = person("Guest", "guest");
    manager = person("Manager", "guest");
    stranger = person("Stranger", "guest");
    app.config.setUsers(THIS_SERVER, [guest.id, manager.id]);
    app.accessChanges.setRight(owner(app), {
        person: manager.id,
        right: "manages",
        on: true,
        computer: THIS_SERVER,
    });
    laptop = app.config.addRunner("Laptop", owner(app).id, newIdentity().publicKey).id;
    app.accessChanged();
});

beforeEach(() => {
    app.config.setServerName(null);
});

after(async () => {
    await app?.close();
    server?.closeAllConnections();
    await new Promise((resolve) => server?.close(resolve));
    cleanUp();
});

describe("a server nobody named", () => {
    it("is This server as a name and this server in a sentence, and the hello tells no name", async () => {
        assert.equal(app.computerTitle(THIS_SERVER), "This server");
        assert.equal(app.computerName(THIS_SERVER), "this server");
        assert.equal(app.thisServer(owner(app))?.name, "This server");
        assert.equal(app.thisServer(owner(app))?.named, undefined);
        assert.equal(await told(owner(app)), undefined);
        assert.equal(await told(guest), undefined);
        assert.equal(saved()?.name, undefined);
    });
});

describe("naming this server", () => {
    it("lets the owner name it: kept as one line, saved, and in its record", async () => {
        const answer = await name(owner(app), "  Opti \n  two  ");

        assert.equal(answer.status, 200);
        assert.equal(answer.body.name, "Opti two");
        assert.equal(answer.body.named, "Opti two");
        assert.equal(saved()?.name, "Opti two");
        assert.equal(app.computerTitle(THIS_SERVER), "Opti two");
        assert.equal(app.computerName(THIS_SERVER), "Opti two");
    });

    it("lets someone who manages this server name it", async () => {
        assert.equal((await name(manager, "Managed")).status, 200);
        assert.equal(app.config.serverName, "Managed");
    });

    it("refuses a chosen person who is not in charge, and someone nobody chose", async () => {
        for (const each of [guest, stranger]) {
            const answer = await name(each, "Theirs");

            assert.equal(answer.status, 403, each.name);
            // The app refuses by itself too, whatever route calls it.
            assert.throws(() => app.nameServer(each, "Theirs"), { status: 403 }, each.name);
        }

        assert.equal(app.config.serverName, undefined);
        assert.equal(saved()?.name, undefined);
    });

    it("keeps no more than a linked computer's name may have", async () => {
        const long = "n".repeat(COMPUTER_NAME_MAX + 20);

        assert.equal((await name(owner(app), long)).status, 200);
        assert.equal(app.config.serverName, "n".repeat(COMPUTER_NAME_MAX));
        assert.equal(cleanComputerName(long), "n".repeat(COMPUTER_NAME_MAX));
    });

    it("refuses a name that is no string, and a name for a linked computer", async () => {
        assert.equal((await name(owner(app), 7)).status, 400);
        assert.equal((await name(owner(app), "x".repeat(201))).status, 400);
        assert.equal(app.config.serverName, undefined);

        const linked = await name(owner(app), "Renamed", laptop);

        assert.equal(linked.status, 400);
        assert.equal(app.config.runnerById(laptop)?.name, "Laptop");
        assert.equal(app.config.serverName, undefined);
    });

    it("saves nothing of a request it refuses: not the name beside a bad folder, nor the folder beside a taken name", async () => {
        const settings = (body: unknown) => call(owner(app), "runners/this-server/settings", body);

        assert.equal((await settings({ name: "Half", downloads: "not/absolute" })).status, 400);
        assert.equal(app.config.serverName, undefined);

        assert.equal((await settings({ name: "Laptop", downloads: "/var/tmp" })).status, 409);
        assert.equal(app.config.serverName, undefined);
        assert.equal(app.config.serverDownloads, undefined);
    });
});

describe("taking the name away", () => {
    it("with null or an empty name: This server again, and no name left in the file", async () => {
        for (const none of [null, "", "   "]) {
            await name(owner(app), "Named");
            assert.equal(saved()?.name, "Named");

            const answer = await name(owner(app), none);

            assert.equal(answer.status, 200, JSON.stringify(none));
            assert.equal(answer.body.name, "This server");
            assert.equal(answer.body.named, undefined);
            assert.equal(saved()?.name, undefined);
            assert.equal(await told(guest), undefined);
        }
    });
});

describe("who is told the name", () => {
    it("tells everyone signed in, in their hello: in charge, chosen, or chosen for nothing", async () => {
        await name(owner(app), "Opti two");

        for (const each of [owner(app), manager, guest, stranger]) {
            assert.equal(await told(each), "Opti two", each.name);
        }

        // Its record stays the business of who is in charge of it.
        assert.equal(app.thisServer(guest), undefined);
        assert.equal(app.thisServer(stranger), undefined);
        assert.equal(app.thisServer(manager)?.name, "Opti two");
    });

    it("tells every open tab at once, and sends its record again to who is in charge", async () => {
        const tabs = [owner(app), guest, stranger].map((each) => fakeTab(undefined, each));

        await Promise.all(tabs.map((tab) => app.attach(tab.client)));

        try {
            const [owners, guests, strangers] = tabs as [
                (typeof tabs)[number],
                (typeof tabs)[number],
                (typeof tabs)[number],
            ];

            await name(owner(app), "Opti two");

            for (const tab of tabs) {
                assert.deepEqual(tab.last("server-name"), { name: "Opti two" });
            }

            await until(
                () => owners.last("this-server")?.name === "Opti two",
                "this server's record, sent again to the owner",
            );
            assert.equal(guests.last("this-server"), undefined);
            assert.equal(strangers.last("this-server"), undefined);

            // The same name again changes nothing, and tells nobody.
            const sent = guests.events.filter((each) => each.event === "server-name").length;

            assert.equal((await name(owner(app), " Opti  two ")).status, 200);
            assert.equal(guests.events.filter((each) => each.event === "server-name").length, sent);

            await name(owner(app), null);

            for (const tab of tabs) {
                assert.deepEqual(tab.last("server-name"), { name: null });
            }
        } finally {
            for (const tab of tabs) {
                app.detach(tab.client);
            }
        }
    });

    it("names it in the sharing grid of this server", async () => {
        await name(owner(app), "Opti two");

        const sharing = await call<{ name: string }>(owner(app), "runners/this-server/sharing");

        assert.equal(sharing.status, 200);
        assert.equal(sharing.body.name, "Opti two");
    });
});

describe("no two computers of one name", () => {
    it("refuses a linked computer's name for this server", async () => {
        const answer = await name(owner(app), " Laptop ");

        assert.equal(answer.status, 409);
        assert.match(String(answer.body.error), /A computer named Laptop is already linked/);
        assert.equal(app.config.serverName, undefined);
    });

    it("refuses this server's name for a new linked computer, given or not", async () => {
        const unnamed = await call<{ error?: string }>(owner(app), "runners/code", {
            name: "This server",
        });

        assert.equal(unnamed.status, 409);
        assert.match(String(unnamed.body.error), /This server is named This server/);

        await name(owner(app), "Opti two");

        const taken = await call<{ error?: string }>(owner(app), "runners/code", {
            name: "Opti  two",
        });

        assert.equal(taken.status, 409);
        assert.match(String(taken.body.error), /This server is named Opti two/);

        // "This server" is free once the server has a name of its own, and any other name always is.
        assert.equal((await call(owner(app), "runners/code", { name: "This server" })).status, 200);
        assert.equal((await call(owner(app), "runners/code", { name: "Desktop" })).status, 200);
    });

    it("links a computer again under the name it has", async () => {
        await name(owner(app), "Opti two");
        assert.equal((await call(owner(app), "runners/code", { runner: laptop })).status, 200);
    });
});
