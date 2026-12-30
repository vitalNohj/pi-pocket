// The watch of the web app's files (`watchTree`): tabs reload for a real change, not for an event that leaves a file as
// it was. Windows reports reads and attribute changes to a watch too, and every tab reloaded for them.
import { cleanUp, root, until } from "./helpers.ts";
import { noDirectoryWatch } from "./directory-watch.ts";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import {
    chmodSync,
    type FSWatcher,
    mkdirSync,
    readFileSync,
    renameSync,
    rmSync,
    statSync,
    utimesSync,
    writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { watchTree } from "../src/server/reload.ts";

after(cleanUp);

const settle = () => new Promise((resolve) => setTimeout(resolve, 600));

test("a replacement directory watcher reports an error without throwing", async (t) => {
    if (process.platform !== "linux") {
        return t.skip("only Linux replaces a watcher after an inode change");
    }

    const directory = join(root, "replacement-watch");
    const file = join(directory, "module.js");

    mkdirSync(directory);
    writeFileSync(file, "before");
    const watchers: FSWatcher[] = [];
    const warnings: string[] = [];
    const stop = watchTree(
        directory,
        () => {},
        (message) => warnings.push(message),
        (_path, change) => {
            const watcher = Object.assign(new EventEmitter(), { close() {} }) as FSWatcher;

            watcher.on("change", change);
            watchers.push(watcher);

            return watcher;
        },
    );

    t.after(stop);
    writeFileSync(`${file}.tmp`, "after");
    renameSync(`${file}.tmp`, file);
    watchers[0]!.emit("change", "rename", "module.js");
    await until(() => watchers.length === 2, "the replacement watcher");
    assert.doesNotThrow(() => watchers[1]!.emit("error", new Error("watcher failed")));
    assert.match(warnings[0]!, /watcher failed/);
});

test("a watched tree tells of added, written, and removed files, and not of reads or new attributes", async (t) => {
    if (noDirectoryWatch) {
        return t.skip(noDirectoryWatch);
    }

    const directory = join(root, "watched-web");

    mkdirSync(join(directory, "fonts"), { recursive: true });
    writeFileSync(join(directory, "app.js"), "export const a = 1;\n");
    writeFileSync(join(directory, "fonts", "font.woff2"), "font");

    const changes: string[] = [];
    const stop = watchTree(directory, (file) => changes.push(file));

    try {
        const app = join(directory, "app.js");

        // A read and new permissions: the files hold what they held.
        readFileSync(app);
        chmodSync(app, 0o600);
        chmodSync(join(directory, "fonts", "font.woff2"), 0o600);
        await settle();
        assert.equal(changes.length, 0, "nothing is told");

        writeFileSync(app, "export const a = 2;\n");
        await until(() => changes.length === 1, "the edit is told");
        assert.equal(changes[0], "app.js");

        writeFileSync(join(directory, "fonts", "new.woff2"), "new");
        await until(() => changes.length === 2, "the new file is told");
        assert.equal(changes[1], join("fonts", "new.woff2"));

        // A save by rename, of the same size at the same time (a coarse clock): a new file all the same.
        const saved = join(directory, "app.js.tmp");
        const second = new Date(Math.floor(Date.now() / 1000) * 1000);

        utimesSync(app, second, second);
        await settle();
        const before = changes.length;

        writeFileSync(saved, "export const a = 3;\n");
        utimesSync(saved, second, second);
        assert.equal(statSync(saved).mtimeMs, statSync(app).mtimeMs);
        renameSync(saved, app);
        await until(() => changes.slice(before).includes("app.js"), "the rename is told");

        // Use a file that was not just replaced; watch backends need not follow a file across a rename.
        const deleted = join("fonts", "new.woff2");
        const told = changes.length;

        rmSync(join(directory, deleted));
        await until(() => changes.slice(told).includes(deleted), "the removal is told");
    } finally {
        stop();
    }
});
