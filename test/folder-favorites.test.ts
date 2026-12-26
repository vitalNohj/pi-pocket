// Favorite folders are each person's own: read, changed, and sent only to them, with no star lost to another one.
import {
    addPerson,
    type App,
    cleanUp,
    fakeTab,
    openApp,
    owner,
    root,
    scriptedModel,
} from "./helpers.ts";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { setImmediate } from "node:timers/promises";

let app: App;

before(async () => {
    app = await openApp(scriptedModel());
});

after(async () => {
    await app.close();
    cleanUp();
});

test("hello starts independent reads together, with favorites and pins still after the guard", async (t) => {
    const [models, guard] = await Promise.all([app.modelList(), app.guardStatus()]);
    const modelRead = Promise.withResolvers<void>();
    const guardRead = Promise.withResolvers<void>();
    const favoritesStarted = Promise.withResolvers<void>();
    const favorites = Promise.withResolvers<void>();
    const model = t.mock.method(app, "modelList", async () => {
        await modelRead.promise;

        return models;
    });
    const guardStatus = t.mock.method(app, "guardStatus", async () => {
        await guardRead.promise;

        return guard;
    });
    const local = t.mock.method(app.folderFavorites, "list", async () => {
        favoritesStarted.resolve();
        await favorites.promise;

        return [root];
    });
    const runners = t.mock.method(app.folderFavorites, "runners", async () => ({}));
    const pins = t.mock.method(app.pinnedSessions, "list", async () => [42]);
    const pending = app.hello(owner(app));

    try {
        assert.equal(model.mock.callCount(), 1);
        assert.equal(guardStatus.mock.callCount(), 1);
        modelRead.resolve();
        await setImmediate();
        assert.equal(local.mock.callCount(), 0);
        assert.equal(runners.mock.callCount(), 0);
        assert.equal(pins.mock.callCount(), 0);
        guardRead.resolve();
        // The guard can finish before hello's directory read. Wait for the favorites call itself.
        await Promise.race([favoritesStarted.promise, pending]);
        assert.equal(local.mock.callCount(), 1);
        assert.equal(runners.mock.callCount(), 1);
        assert.equal(pins.mock.callCount(), 1);
    } finally {
        modelRead.resolve();
        guardRead.resolve();
        favorites.resolve();
    }

    const hello = await pending;

    assert.deepEqual(hello.folderFavorites, [root]);
    assert.deepEqual(hello.pinnedSessions, [42]);

    const viewer = (await addPerson(app, "Pin viewer", "viewer")).user;

    try {
        assert.equal((await app.hello(viewer)).pinnedSessions, undefined);
        assert.equal(pins.mock.callCount(), 1);
    } finally {
        await app.accessChanges.removeUser(owner(app), viewer.id);
    }
});

test("each person reads, changes, and hears only their own favorites", async () => {
    const me = owner(app);
    const guest = (await addPerson(app, "Guest", "guest")).user;
    const mine = fakeTab(undefined, me);
    const theirs = fakeTab(undefined, guest);

    await app.attach(mine.client);
    await app.attach(theirs.client);

    try {
        const folder = join(root, "mine");

        await app.folderFavorites.set(me, { path: folder, starred: true });
        await app.folderFavorites.set(guest, { path: join(root, "theirs"), starred: true });
        assert.deepEqual(await app.folderFavorites.list(me), [folder]);
        assert.deepEqual(mine.last("folder-favorites"), [folder]);
        assert.deepEqual(theirs.last("folder-favorites"), [join(root, "theirs")]);
        assert.ok(!JSON.stringify(theirs.events).includes(folder), "no owner path reaches a guest");
    } finally {
        app.detach(mine.client);
        app.detach(theirs.client);
    }
});

test("stars at the same time keep one another", async () => {
    const me = owner(app);
    const before = await app.folderFavorites.list(me);
    const paths = Array.from({ length: 8 }, (_, i) => join(root, `at-once-${i}`));

    await Promise.all(paths.map((path) => app.folderFavorites.set(me, { path, starred: true })));
    assert.deepEqual(new Set(await app.folderFavorites.list(me)), new Set([...before, ...paths]));
});

test("only someone who may start sessions stars, and only a whole path", async () => {
    const viewer = (await addPerson(app, "Viewer", "viewer")).user;
    const scoped = app.config.addUser("Scoped", "guest", ["1"]).user;
    const star = { path: root, starred: true };

    await assert.rejects(app.folderFavorites.set(viewer, star), { status: 403 });
    await assert.rejects(app.folderFavorites.set(scoped, star), { status: 403 });
    await assert.rejects(app.folderFavorites.set(owner(app), { path: "relative", starred: true }), {
        status: 400,
    });
});

test("the folder list names this machine's top folders, and the root has no parent", async () => {
    const { createServer } = await import("node:http");
    const { createHandler } = await import("../src/server/http.ts");
    const server = createServer(
        createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }),
    );

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    const list = async (path: string) =>
        (await (
            await fetch(`http://127.0.0.1:${port}/api/fs?path=${encodeURIComponent(path)}`, {
                headers: { authorization: `Bearer ${app.config.ownerToken}` },
            })
        ).json()) as { path: string; parent: string | null; roots: string[] };

    try {
        const top = await list("/");

        assert.deepEqual(top.roots, process.platform === "win32" ? top.roots : ["/"]);
        assert.ok(top.roots.length > 0);
        assert.equal((await list(top.roots[0]!)).parent, null);
        assert.equal((await list(root)).parent, dirname(root));
    } finally {
        server.closeAllConnections();
        server.close();
    }
});
