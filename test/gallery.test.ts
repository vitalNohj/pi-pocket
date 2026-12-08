// The extension gallery: what comes from its index is untrusted, and what it installs never runs on its own.
import { cleanUp, openApp, owner, root, scriptedModel } from "./helpers.ts";
import { Gallery, type Installed } from "../src/server/gallery.ts";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import {
    existsSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    renameSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";

const dataDir = join(root, "gallery-data");
const dropIns = join(dataDir, "extensions");
const FORK = "vitalNohj/pi-pocket-extensions";
const INDEX = "https://raw.githubusercontent.com/vitalNohj/pi-pocket-extensions/main/index.json";
const OFFICIAL = "TannerMidd/pi-pocket-extensions";
const OFFICIAL_URL =
    "https://raw.githubusercontent.com/TannerMidd/pi-pocket-extensions/HEAD/index.json";
const CUSTOM = "https://gallery.example/index.json";

const clock = `/** A clock tool, for the gallery's tests. */
import { Type } from "@earendil-works/pi-ai";
import { defineExtension, defineTool } from "@earendil-works/pi-durable";

export default () => defineExtension({
    name: "test-clock",
    tools: [defineTool({ name: "test_clock", description: "Now", parameters: Type.Object({}),
        execute: async () => ({ output: [{ type: "text", text: "now" }] }) })],
});
`;

/** What the stand-in for the network serves, by address. */
const served = new Map<string, string>();
let app: Awaited<ReturnType<typeof openApp>>;

/** An entry for `name` whose files are `files` (name to text) at `commit`, served where the gallery downloads them. */
function entry(name: string, files: Record<string, string>, commit: string, extra = {}) {
    for (const [file, text] of Object.entries(files)) {
        served.set(
            `https://raw.githubusercontent.com/someone/pocket-${name}/${commit}/${file}`,
            text,
        );
    }

    return {
        name,
        title: `Test ${name}`,
        description: "For the gallery's tests.",
        tags: ["test"],
        author: { name: "Someone" },
        version: "1.0.0",
        source: { repo: `someone/pocket-${name}`, commit },
        files: Object.entries(files).map(([file, text]) => ({
            name: file,
            sha256: createHash("sha256").update(text).digest("hex"),
            size: Buffer.byteLength(text),
        })),
        pocketApi: 1,
        minPocket: "0.14.0",
        declares: {
            extensions: ["test-clock"],
            tools: ["test_clock"],
            readOnlyTools: [],
            hooks: [],
            sections: [],
            wraps: [],
            routes: [],
            client: null,
            access: "owner",
        },
        ...extra,
    };
}

function theme(name: string, css: string, commit: string, extra = {}) {
    const files = {
        [`${name}/theme.json`]: '{ "themeApi": 1, "name": "Test theme" }\n',
        [`${name}/theme.css`]: css,
        [`${name}/colors-light.toml`]: 'background = "#fafafa"\nforeground = "#222222"\n',
    };
    const { pocketApi: _api, declares: _declares, ...rest } = entry(name, files, commit, extra);

    return { ...rest, kind: "theme", themeApi: 1 };
}

/** Serve an index of these entries. */
function serveIndex(url: string, ...entries: unknown[]) {
    served.set(url, JSON.stringify({ format: 1, extensions: entries }));
}

/** Serve the default index, and have the gallery read it again. */
async function index(...entries: unknown[]) {
    serveIndex(INDEX, ...entries);

    return app.gallery.listing(true);
}

/** What the owner approves for an entry the gallery lists: its pin. */
const pin = async (name: string) =>
    (await app.gallery.listing(false)).entries.find((each) => each.name === name)?.pin;

/** Open the app with the stand-in for the network. */
async function openGallery(dir: string) {
    const opened = await openApp(scriptedModel(), dir);

    opened.gallery.fetch = async (url) =>
        served.has(url) ? new Response(served.get(url)) : new Response("", { status: 404 });

    return opened;
}

/** Open the shared gallery data folder (again, for a restart). */
async function open() {
    app = await openGallery(dataDir);
}

before(open);

after(async () => {
    await app?.close();
    cleanUp();
});

test("a new profile reads the fork's published index by default", async () => {
    const listing = await index(entry("fork-only", { "fork-only.ts": clock }, "1".repeat(40)));

    assert.deepEqual(await app.gallery.settings(), {
        index: FORK,
        default: FORK,
        usingDefault: true,
    });
    assert.equal(listing.repoUrl, `https://github.com/${FORK}`);
    assert.deepEqual(
        listing.entries.map((each) => each.name),
        ["fork-only"],
    );
    assert.equal(existsSync(join(dataDir, "gallery", "settings.json")), false);
});

test("a saved choice survives a new default, even when it names the old default", async (t) => {
    for (const [number, address] of [OFFICIAL, OFFICIAL_URL, CUSTOM, FORK].entries()) {
        const dir = join(root, `gallery-saved-${number}`);
        const folder = join(dir, "gallery");
        const settings = join(folder, "settings.json");

        mkdirSync(folder, { recursive: true });
        writeFileSync(settings, JSON.stringify({ index: address }));
        const existing = await openGallery(dir);

        t.after(() => existing.close());
        assert.deepEqual(await existing.gallery.settings(), {
            index: address,
            default: FORK,
            usingDefault: false,
        });
        assert.deepEqual(JSON.parse(readFileSync(settings, "utf8")), { index: address });

        await existing.gallery.setIndex("");
        assert.equal(JSON.parse(readFileSync(settings, "utf8")).index, undefined);
        assert.deepEqual(await new Gallery(existing).settings(), {
            index: FORK,
            default: FORK,
            usingDefault: true,
        });
    }
});

test("an existing profile without a saved choice gets mirrored updates and revocations", async (t) => {
    const dir = join(root, "gallery-previous-default");
    const first = "1".repeat(40);
    const second = "2".repeat(40);
    const mirrorEntries = (
        commit: string,
        version: string,
        revoked: { commit: string; reason: string }[] = [],
    ) => [
        entry("mirrored", { "mirrored.ts": `${clock}// ${version}\n` }, commit, {
            version,
            revoked,
        }),
        theme("mirrored-look", `:root { --accent: #c2410c; } /* ${version} */\n`, commit, {
            version,
            revoked,
        }),
    ];
    const original = mirrorEntries(first, "v1.1.0");
    const oldAddress = OFFICIAL.toLowerCase();
    const oldUrl = OFFICIAL_URL.replace(OFFICIAL, oldAddress);
    const missing = entry("upstream-only", { "upstream-only.ts": clock }, first);
    const custom = entry("custom-clock", { "custom-clock.ts": clock }, first);
    const previous = await openGallery(dir);

    try {
        serveIndex(oldUrl, ...original, missing);
        await previous.gallery.setIndex(oldAddress);
        const official = await previous.gallery.listing(false);

        for (const each of official.entries) {
            await previous.gallery.install(each.name, each.pin);
        }

        await previous.setExtensionEnabled(owner(previous), "upstream-only.ts", true);
        serveIndex(CUSTOM, custom);
        await previous.gallery.setIndex(CUSTOM);
        await previous.gallery.install(
            custom.name,
            (await previous.gallery.listing(false)).entries[0]?.pin,
        );
        // The old profile had the official index in its cache but no explicit choice in settings.
        serveIndex(OFFICIAL_URL, ...original, missing);
        await previous.gallery.setIndex(OFFICIAL);
        await previous.gallery.listing(true);
    } finally {
        await previous.close();
    }

    rmSync(join(dir, "gallery", "settings.json"));
    const revoked = [{ commit: first, reason: "Do not use this commit." }];

    serveIndex(INDEX, ...mirrorEntries("0".repeat(40), "1.0", revoked));
    const existing = await openGallery(dir);

    t.after(() => existing.close());
    const behind = await existing.gallery.listing(false);

    assert.equal(behind.address, FORK);

    async function refusesUpdate(listing: Awaited<ReturnType<Gallery["listing"]>>, reason: string) {
        for (const { name } of original) {
            const state = listing.installed.find((each) => each.name === name);
            const shown = listing.entries.find((each) => each.name === name);

            assert.ok(shown);
            assert.equal(state?.listed, true);
            assert.equal(state.revoked, reason);
            assert.equal(state.update, null);
            await assert.rejects(existing.gallery.updatePreview(name), { status: 409 });
            await assert.rejects(existing.gallery.update(name, shown.pin, false), { status: 409 });
        }
    }

    await refusesUpdate(behind, "Do not use this commit.");
    // Some valid gallery labels have no release order. Do not offer them across indexes.
    serveIndex(INDEX, ...mirrorEntries("0".repeat(40), "candidate", revoked));
    await refusesUpdate(await existing.gallery.listing(true), "Do not use this commit.");

    serveIndex(
        INDEX,
        ...mirrorEntries(second, "1.2", revoked),
        entry("custom-clock", { "custom-clock.ts": clock }, second),
    );
    const listing = await existing.gallery.listing(true);
    const noMirror = listing.installed.find((each) => each.name === missing.name);
    const fromCustom = listing.installed.find((each) => each.name === custom.name);

    for (const { name } of original) {
        const state = listing.installed.find((each) => each.name === name);

        assert.equal(state?.index, oldAddress);
        assert.equal(state.listed, true);
        assert.equal(state.revoked, "Do not use this commit.");
        assert.equal(state.update?.commit, second);
        const preview = await existing.gallery.updatePreview(name);

        assert.equal(preview.to.pin, state.update.pin);
        const updated = await existing.gallery.update(name, preview.to.pin, false);

        assert.equal(updated.index, oldAddress);
        assert.equal(updated.commit, second);
    }

    assert.equal(readFileSync(join(dir, "extensions", "mirrored.ts"), "utf8"), `${clock}// 1.2\n`);
    assert.equal(noMirror?.unlisted, "the index no longer lists it");
    assert.equal(noMirror.update, null);
    assert.equal(noMirror.revoked, null);
    assert.equal(existing.loader.enabled("upstream-only.ts"), true);
    assert.equal(fromCustom?.listed, false);
    assert.equal(fromCustom.update, null);
    await assert.rejects(existing.gallery.updatePreview(custom.name), { status: 409 });

    // A correction from the same index can keep the version label and replace a revoked pin.
    const corrected = "3".repeat(40);

    serveIndex(
        INDEX,
        ...mirrorEntries(corrected, "v1.2.0", [{ commit: second, reason: "Use the mirror fix." }]),
    );
    const correction = await existing.gallery.listing(true);

    for (const { name } of original) {
        const state = correction.installed.find((each) => each.name === name);

        assert.equal(state?.revoked, "Use the mirror fix.");
        assert.equal(state.update?.commit, corrected);
        const preview = await existing.gallery.updatePreview(name);
        const updated = await existing.gallery.update(name, preview.to.pin, false);

        assert.equal(updated.commit, corrected);
    }

    const third = "4".repeat(40);
    const officialRevoked = [{ commit: corrected, reason: "Use the official fix." }];

    // A mirror update keeps the official channel, but it must not roll back to an old official release.
    serveIndex(OFFICIAL_URL, ...mirrorEntries(first, "v1.1.0", officialRevoked));
    await existing.gallery.setIndex(OFFICIAL_URL);
    await refusesUpdate(await existing.gallery.listing(true), "Use the official fix.");

    serveIndex(OFFICIAL_URL, ...mirrorEntries(third, "1.3.0", officialRevoked));
    const backOnOfficial = await existing.gallery.listing(true);

    for (const { name } of original) {
        const state = backOnOfficial.installed.find((each) => each.name === name);

        assert.equal(state?.revoked, "Use the official fix.");
        assert.equal(state.update?.commit, third);
        assert.equal((await existing.gallery.updatePreview(name)).to.commit, third);
    }
});

test("a mirror pin can be revoked after the owner returns to the official index", async (t) => {
    const existing = await openGallery(join(root, "gallery-pin-issuer"));
    const { gallery } = existing;
    const notice = t.mock.method(existing, "ownerNotice");
    const name = "issued-clock";
    const file = `${name}.ts`;
    const original = entry(name, { [file]: clock }, "1".repeat(40));
    const mirrored = entry(name, { [file]: `${clock}// Mirror update\n` }, "2".repeat(40), {
        version: "1.1.0",
    });

    t.after(() => existing.close());
    serveIndex(OFFICIAL_URL, original);
    await gallery.setIndex(OFFICIAL);
    const official = await gallery.listing(true);

    await gallery.install(name, official.entries[0]?.pin);
    serveIndex(INDEX, mirrored);
    await gallery.setIndex("");
    const preview = await gallery.updatePreview(name);
    const updated = await gallery.update(name, preview.to.pin, false);

    assert.equal(updated.index, OFFICIAL);
    assert.equal(updated.commit, mirrored.source.commit);
    await existing.setExtensionEnabled(owner(existing), file, true);
    await gallery.setIndex(OFFICIAL);

    const reason = "Use a different version.";
    const fixed = entry(name, { [file]: `${clock}// Mirror fix\n` }, "3".repeat(40), {
        version: "1.2.0",
        revoked: [{ commit: mirrored.source.commit, reason }],
    });

    serveIndex(INDEX, fixed);
    await gallery.check();

    const state = (await gallery.installed()).items.find((each) => each.name === name);

    assert.equal(state?.revoked, reason);
    const warnings = () =>
        notice.mock.calls.filter(
            ({ arguments: [level, message] }) => level === "warning" && message.includes(reason),
        ).length;

    assert.equal(warnings(), 1);
    const listing = await gallery.listing(false);

    assert.equal(listing.installed.find((each) => each.name === name)?.revoked, reason);
    assert.equal(state.listed, true);
    assert.equal(state.update, null);
    assert.equal(listing.address, OFFICIAL);
    assert.deepEqual(
        listing.entries.map((each) => each.source.commit),
        [original.source.commit],
    );
    assert.equal((await gallery.settings()).index, OFFICIAL);

    // A new reader can still report the last revocation when the mirror is down.
    served.delete(INDEX);
    const offlineMirror = new Gallery(existing);

    offlineMirror.fetch = gallery.fetch;
    await offlineMirror.check();
    assert.equal(warnings(), 2);
    await offlineMirror.check();
    assert.equal(warnings(), 2);
    const offline = await offlineMirror.listing(true);

    assert.match(offline.error ?? "", /^Revocation check: .* answered 404/);
    assert.equal(offline.installed.find((each) => each.name === name)?.revoked, reason);
    assert.deepEqual(
        offline.entries.map((each) => each.source.commit),
        [original.source.commit],
    );
});

test("a failed cache write does not hide a newly read revocation", async (t) => {
    const dir = join(root, "gallery-cache-unwritable");
    const existing = await openGallery(dir);
    const { gallery } = existing;
    const notice = t.mock.method(existing, "ownerNotice");
    const name = "uncached-clock";
    const file = `${name}.ts`;
    const original = entry(name, { [file]: clock }, "1".repeat(40));

    t.after(() => existing.close());
    serveIndex(INDEX, original);
    const initial = await gallery.listing(true);

    await gallery.install(name, initial.entries[0]?.pin);
    await existing.setExtensionEnabled(owner(existing), file, true);

    // A file in place of the cache folder makes writes fail on every platform.
    const cache = join(dir, "gallery");

    renameSync(cache, join(dir, "gallery-backup"));
    writeFileSync(cache, "not a directory");
    const reason = "This version is no longer supported.";

    serveIndex(INDEX, { ...original, revoked: [{ commit: original.source.commit, reason }] });
    const listing = await gallery.listing(true);

    assert.equal(listing.installed.find((each) => each.name === name)?.revoked, reason);
    assert.match(listing.error ?? "", /^Could not save the index cache:/);
    assert.equal(
        (await gallery.installed()).items.find((each) => each.name === name)?.revoked,
        reason,
    );
    assert.ok(
        notice.mock.calls.some(
            ({ arguments: [level, message] }) => level === "warning" && message.includes(reason),
        ),
    );
});

test("an entry whose file would leave the extensions folder is not listed, and writes nothing", async () => {
    const listing = await index(
        entry("escape", { "escape.ts": clock, "../escape.ts": clock }, "1".repeat(40)),
    );

    assert.deepEqual(listing.entries, []);
    assert.match(listing.hidden.invalid[0]?.problem ?? "", /files\[1\]\.name/);
    await assert.rejects(app.gallery.install("escape", "any"), { status: 404 });
    assert.ok(!existsSync(join(dataDir, "escape.ts")));
    assert.ok(!existsSync(join(dropIns, "escape.ts")));
});

test("a file that does not match its pinned SHA-256 installs nothing", async () => {
    const commit = "2".repeat(40);

    await index(entry("tampered", { "tampered.ts": clock }, commit));
    // The file at the pinned commit is not the one the index pinned, though it is as long.
    served.set(
        `https://raw.githubusercontent.com/someone/pocket-tampered/${commit}/tampered.ts`,
        clock.replace("now", "new"),
    );

    await assert.rejects(app.gallery.install("tampered", await pin("tampered")), (error: Error) => {
        assert.match(error.message, /SHA-256/);

        return true;
    });
    assert.deepEqual(
        readdirSync(dropIns).filter(
            (file) => file.startsWith("tampered") || file.includes(".part"),
        ),
        [],
    );
});

test("a code file the source view could not show as it runs installs nothing", async () => {
    // Node runs it, NUL and all, which the gallery would show only as "binary"; text in the other direction shows
    // reordered.
    for (const [name, end] of [
        ["hidden", "// \0\n"],
        ["turned", "// \u202e }\n"],
    ]) {
        await index(entry(name!, { [`${name}.ts`]: `${clock}${end}` }, "4".repeat(40)));
        await assert.rejects(app.gallery.install(name!, await pin(name!)), { status: 502 });
        assert.ok(!existsSync(join(dropIns, `${name}.ts`)));
    }
});

test("an installed extension arrives off, even under a name that was turned on before", async () => {
    const commit = "3".repeat(40);

    // A drop-in of this name was on once, and its file was removed by hand: the choice stayed.
    app.config.setExtensionEnabled("stale.ts", true);
    await index(entry("stale", { "stale.ts": clock }, commit));

    const installed = await app.gallery.install("stale", await pin("stale"));

    assert.ok(existsSync(join(dropIns, "stale.ts")));
    assert.equal((installed as Installed).enabled, false);
    assert.equal(app.loader.enabled("stale.ts"), false);
    assert.ok(!app.loader.extensionNames().includes("test-clock"));
});

test("an install goes ahead only as the owner saw it, not as the index changed it since", async () => {
    const commit = "6".repeat(40);

    await index(entry("seen", { "seen.ts": clock }, commit));
    const seen = await pin("seen");

    // Same commit, other files: the commit alone is no approval of what gets written.
    await index(entry("seen", { "seen.ts": clock.replace("now", "new") }, commit));

    await assert.rejects(app.gallery.install("seen", seen), { status: 409 });
    assert.ok(!existsSync(join(dropIns, "seen.ts")));
});

test("install and turn on activates the version the owner confirmed before removal can proceed", async () => {
    const name = "confirmed";
    const file = name + ".ts";
    const original = clock
        .replaceAll("test-clock", "test-confirmed")
        .replaceAll("test_clock", "test_confirmed");

    await index(entry(name, { [file]: original }, "5".repeat(40)));
    const reviewed = await pin(name);
    const on = owner(app);
    const enabling = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const setEnabled = app.setExtensionEnabled.bind(app);

    app.setExtensionEnabled = async (user, name, enabled) => {
        if (name === file && enabled) {
            enabling.resolve();
            await release.promise;
            assert.equal(readFileSync(join(dropIns, file), "utf8"), original);
        }

        return setEnabled(user, name, enabled);
    };

    const installing = app.gallery.install(name, reviewed, undefined, on);

    try {
        assert.equal(
            await Promise.race([
                enabling.promise.then(() => "enabling"),
                installing.then(() => "installed"),
            ]),
            "enabling",
        );
        const removing = app.gallery.uninstall(on, name);

        release.resolve();
        assert.equal(((await installing) as Installed).enabled, true);
        await removing;
        assert.equal(existsSync(join(dropIns, file)), false);
    } finally {
        release.resolve();
        app.setExtensionEnabled = setEnabled;
        await installing.catch(() => undefined);
    }
});

test("updates and removal never reach past an extension's own files: not through a link, nor to others", async () => {
    await index(
        entry(
            "linked",
            { "linked.ts": clock, "linked/util.ts": "export const one = 1;\n" },
            "7".repeat(40),
        ),
    );
    await app.gallery.install("linked", await pin("linked"));
    // The owner's own file in its folder; then the folder moved elsewhere, with a link to it in its place.
    writeFileSync(join(dropIns, "linked", "mine.txt"), "mine");
    const outside = join(root, "outside");

    renameSync(join(dropIns, "linked"), outside);
    symlinkSync(outside, join(dropIns, "linked"));

    await index(
        entry(
            "linked",
            { "linked.ts": clock, "linked/util.ts": "export const two = 2;\n" },
            "8".repeat(40),
        ),
    );
    await assert.rejects(app.gallery.update("linked", await pin("linked"), false), { status: 409 });
    assert.equal(readFileSync(join(outside, "util.ts"), "utf8"), "export const one = 1;\n");

    await app.gallery.uninstall(owner(app), "linked");
    assert.ok(!existsSync(join(dropIns, "linked.ts")));
    assert.ok(existsSync(join(outside, "util.ts")) && existsSync(join(outside, "mine.txt")));
});

test("an update's preview names a file of the owner's that the new version would replace", async () => {
    await index(entry("owned", { "owned.ts": clock }, "9".repeat(40)));
    await app.gallery.install("owned", await pin("owned"));
    mkdirSync(join(dropIns, "owned"));
    writeFileSync(join(dropIns, "owned", "settings.json"), "{}\n");
    await index(
        entry("owned", { "owned.ts": clock, "owned/settings.json": "[]\n" }, "a".repeat(40)),
    );

    assert.deepEqual((await app.gallery.updatePreview("owned")).edited, ["owned/settings.json"]);
});

test("an update the server stopped in the middle of goes back to the version before", async () => {
    const at = (file: string) => join(dropIns, file);

    mkdirSync(at("halted"));
    writeFileSync(at("halted.ts"), "old module");
    writeFileSync(at("halted/util.ts"), "old helper");
    writeFileSync(at(".halted.ts.1.part"), "new module");
    writeFileSync(at("halted/.util.ts.2.part"), "new helper");
    // Its journal, as the update wrote it; then the helper moved in, and the module moved aside, when the server stopped.
    const steps = [
        {
            to: at("halted/util.ts"),
            from: at("halted/.util.ts.2.part"),
            old: at("halted/.util.ts.2.old"),
        },
        { to: at("halted.ts"), from: at(".halted.ts.1.part"), old: at(".halted.ts.1.old") },
    ];

    writeFileSync(at(".halted.gallery-undo.json"), JSON.stringify(steps));
    renameSync(steps[0]!.to, steps[0]!.old);
    renameSync(steps[0]!.from, steps[0]!.to);
    renameSync(steps[1]!.to, steps[1]!.old);
    // Another stopped while it wrote its journal: nothing moved, and the next change to it must not be refused.
    writeFileSync(at(".torn.gallery-undo.json"), '[{"to": "');

    await app.gallery.recover();

    assert.ok(!existsSync(at(".torn.gallery-undo.json")));
    assert.equal(readFileSync(at("halted.ts"), "utf8"), "old module");
    assert.equal(readFileSync(at("halted/util.ts"), "utf8"), "old helper");
    assert.deepEqual(
        [...readdirSync(dropIns), ...readdirSync(at("halted"))].filter(
            (file) => file.includes("halted.") || file.startsWith(".util"),
        ),
        ["halted.ts"],
    );
});

test("a revoked version is flagged where it is installed, and is never installed again", async () => {
    const first = "4".repeat(40);

    await index(entry("revoked", { "revoked.ts": clock }, first));
    await app.gallery.install("revoked", await pin("revoked"));
    await app.setExtensionEnabled(owner(app), "revoked.ts", true);

    // The index revokes it, with a fix only a newer Pi Pocket can use, and a reason its strict reading refuses (an
    // emoji's variation selector); and, in another entry, the only version there is.
    await index(
        entry("revoked", { "revoked.ts": clock.replace("now", "later") }, "5".repeat(40), {
            minPocket: "99.0.0",
            revoked: [{ commit: first, reason: "\u26a0\ufe0f It sends your config away." }],
        }),
        entry("withdrawn", { "withdrawn.ts": clock }, first, {
            revoked: [{ commit: first, reason: "Withdrawn." }],
        }),
    );

    const [state] = (await app.gallery.installed()).items.filter((each) => each.name === "revoked");

    assert.equal(state?.revoked, "\u26a0 It sends your config away.");
    assert.equal(state?.enabled, true);
    await assert.rejects(app.gallery.install("withdrawn", await pin("withdrawn")), {
        status: 409,
    });
});

test("a theme installs into the themes folder only as pinned, and only when its CSS passes the theme check", async () => {
    const themes = join(dataDir, "themes");

    const good = ":root { --accent: #c2410c; }\n";

    await index(
        theme("paper", good, "a".repeat(40)),
        // It would load the app's own address with the person's cookie: the check refuses it.
        theme("leaky", ':root { --wallpaper: url("/api/state"); }\n', "b".repeat(40)),
        theme("swapped", good, "c".repeat(40)),
    );
    served.set(
        `https://raw.githubusercontent.com/someone/pocket-swapped/${"c".repeat(40)}/swapped/theme.css`,
        good.replace("c2410c", "000000"),
    );

    await assert.rejects(app.gallery.install("leaky", await pin("leaky")), { status: 422 });
    await assert.rejects(app.gallery.install("swapped", await pin("swapped")), /SHA-256/);
    await app.gallery.install("paper", await pin("paper"));

    assert.deepEqual(readdirSync(themes), ["paper"]);
    assert.equal(readFileSync(join(themes, "paper", "theme.css"), "utf8"), good);
    assert.equal(app.themes.list().find((each) => each.id === "paper")?.usable, true);

    // The owner's default, and a restart while an update had the theme out of its folder: it stays the default.
    app.config.themeDefault = { look: "paper", colors: "desktop" };
    await app.close();
    renameSync(join(themes, "paper"), join(themes, `.gallery-paper-${randomUUID()}.part`));
    await open();
    assert.deepEqual(app.config.themeDefault, { look: "paper", colors: "desktop" });
});
