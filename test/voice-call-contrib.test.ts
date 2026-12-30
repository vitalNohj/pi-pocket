// The Voice Call drop-in in contrib/extensions/voice-call: its pinned downloads (only after the owner asks, each file
// checked), the files it serves back, its talker route, and the size limits of a gallery entry.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
    cpSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    rmSync,
    statSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { after, test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { fileProblem, LIMITS } from "../src/server/gallery/entry.ts";

const folder = fileURLToPath(new URL("../contrib/extensions/voice-call/", import.meta.url));
const manifest = JSON.parse(readFileSync(join(folder, "voice-call", "manifest.json"), "utf8")) as {
    packs: Record<
        string,
        { needs: string[]; files: { path: string; url: string; bytes: number; sha256: string }[] }
    >;
};
const data = mkdtempSync(join(tmpdir(), "voice-call-"));
/** Where each loaded copy keeps its downloads: a folder of its own, so the tests do not share them. */
let dataDirs = 0;

/** The copies of the package that the tests loaded. */
const copies: string[] = [];

after(() => {
    rmSync(data, { recursive: true, force: true });
    copies.forEach((copy) => rmSync(copy, { recursive: true, force: true }));
});

type Handler = (request: Record<string, unknown>) => unknown;

/**
 * A copy of the package with this test's manifest, loaded with a fake host and web: its routes by "METHOD path", what
 * it sent, and what it fetched.
 */
async function load(serve: (url: string) => Uint8Array | undefined) {
    // Beside the tests, so that its imports of Pi Pocket's packages resolve as a drop-in's do.
    const copy = mkdtempSync(fileURLToPath(new URL("./.voice-call-", import.meta.url)));

    copies.push(copy);

    cpSync(join(folder, "voice-call.ts"), join(copy, "voice-call.ts"));
    cpSync(join(folder, "voice-call"), join(copy, "voice-call"), { recursive: true });
    writeFileSync(join(copy, "voice-call", "manifest.json"), JSON.stringify(manifest));

    const routes = new Map<string, Handler>();
    const sent: { event: string; data: unknown }[] = [];
    const fetched: string[] = [];
    const disposers: (() => unknown)[] = [];
    const settings: Record<string, string> = { talkerModel: "" };
    const web = {
        settings: () => {},
        setting: (name: string) => settings[name],
        client: () => {},
        route: (method: string, path: string, handler: Handler) =>
            routes.set(`${method} ${path}`, handler),
        conversationRoute: (method: string, path: string, handler: Handler) =>
            routes.set(`${method} ${path}`, handler),
        send: (event: string, eventData: unknown) => sent.push({ event, data: eventData }),
        error: (status: number, message: string) => Object.assign(new Error(message), { status }),
        onDispose: (dispose: () => unknown) => disposers.push(dispose),
    };
    const dataDir = join(data, `data-${dataDirs++}`);
    const host = {
        dataDir,
        on: () => () => {},
        fetchPublic: async (url: string) => {
            fetched.push(url);

            const body = serve(url);

            return body === undefined
                ? new Response("gone", { status: 404 })
                : new Response(body as BodyInit);
        },
    };
    const module = (await import(join(copy, "voice-call.ts"))) as {
        default: (host: unknown, web: unknown) => { name: string };
    };
    const extension = module.default(host, web);

    return {
        extension,
        routes,
        sent,
        fetched,
        settings,
        dataDir,
        dispose: () => disposers.forEach((d) => d()),
    };
}

/** Bytes that match a pinned file's size, and the manifest's hash swapped for theirs, so a test can serve them. */
function fakeFiles(pack: string) {
    const bodies = new Map<string, Uint8Array>();

    for (const file of manifest.packs[pack]!.files) {
        const body = new Uint8Array(Math.min(file.bytes, 64)).fill(7);

        bodies.set(file.url, body);
        Object.assign(file, {
            bytes: body.length,
            sha256: createHash("sha256").update(body).digest("hex"),
        });
    }

    return bodies;
}

const status = async (routes: Map<string, Handler>) =>
    (await routes.get("GET status")!({ body: {}, params: {} })) as {
        packs: Record<string, { ready: boolean; bytes: number; needs: string[] }>;
        installing: unknown;
        failure: string | null;
    };

const settled = async (routes: Map<string, Handler>) => {
    for (let i = 0; i < 200; i++) {
        const now = await status(routes);

        if (now.installing === null) {
            return now;
        }

        await new Promise((resolve) => setTimeout(resolve, 10));
    }

    throw new Error("the setup did not end");
};

test("the call acts only on an answer that says it ended well, and reads SEND and STOP from it", async () => {
    const { readAnswer, splitEnd, isYes, isNo } = (await import(
        join(folder, "voice-call", "index.js")
    )) as {
        readAnswer: (text: string) => { say: string; send: string | null; stop: boolean };
        splitEnd: (text: string) => { words: string; ended: string | null; error: string };
        isYes: (text: string, kind: "send" | "stop") => boolean;
        isNo: (text: string) => boolean;
    };

    // Once Pi's words are in the call, an action waits for the person's own yes: the whole reply, a plain yes or the
    // words of that very action, never the other action's.
    for (const [text, kind] of [
        ["Yes", "send"],
        ["yes, send it.", "send"],
        ["OK!", "stop"],
        ["Go ahead", "send"],
        ["Stop it.", "stop"],
        ["Send", "send"],
    ] as const) {
        assert.equal(isYes(text, kind), true, `${text} for ${kind}`);
    }

    for (const [text, kind] of [
        ["Stop it", "send"],
        ["Send it", "stop"],
        ["yes, but not that", "send"],
        ["OK wait", "send"],
        ["Sure, please run the linter instead", "send"],
        ["Yes send it to staging", "send"],
        ["", "send"],
    ] as const) {
        assert.equal(isYes(text, kind), false, `${text} for ${kind}`);
    }

    assert.equal(isNo("No."), true);
    assert.equal(isNo("Never mind"), true);
    assert.equal(isNo("No, that's all."), true, "a no with a closing is only a no");
    assert.equal(isNo("No thanks"), true);
    assert.equal(isNo("No, no."), true);
    assert.equal(isNo("No, stop Pi."), false, "a no with a request goes on as the next turn");
    assert.equal(isNo("No, send it to staging instead"), false);
    assert.equal(isNo("Don't send it."), true, "a whole refusal of the action");
    assert.equal(isNo("Don't stop it"), true);
    assert.equal(isNo("Cancel that, thanks"), true);
    assert.equal(isNo("No, no thanks."), true);
    assert.equal(isNo("No, that's all, thanks."), true);
    assert.equal(isNo("No no no"), true);
    assert.equal(isNo("Cancel, that is all."), true, "every split is tried");
    assert.equal(isNo("Cancel that, that's it"), true);
    assert.equal(
        isNo(
            "No, no, don't send it. Cancel that. No, don't send it. Never mind, forget it. That's all, thank you.",
        ),
        true,
        "a long reply that is all refusals",
    );
    assert.equal(
        isNo(`${"no ".repeat(500)}run the linter`),
        false,
        "a long reply with a request in it",
    );
    assert.equal(isNo("No, never mind, don't send it."), true);
    assert.equal(isNo("No thanks, run the linter"), false, "a request after the closings");
    assert.equal(isNo("Nobody asked"), false, "a word that only starts like no");
    assert.equal(isNo("Yes"), false);

    assert.deepEqual(splitEnd("Okay.\nSEND: run the tests\n\u001estop"), {
        words: "Okay.\nSEND: run the tests",
        ended: "stop",
        error: "",
    });
    assert.deepEqual(splitEnd("Okay.\nSEND: run the te\n\u001elength").ended, "length");
    assert.deepEqual(splitEnd("Okay.\nSEND: run\n\u001eerror The model call failed"), {
        words: "Okay.\nSEND: run",
        ended: "error",
        error: "The model call failed",
    });
    assert.equal(splitEnd("Okay.\nSEND: run the te").ended, null, "cut off: no end line");
    assert.deepEqual(readAnswer("Okay, I will ask Pi.\nSEND: run the tests"), {
        say: "Okay, I will ask Pi.",
        send: "run the tests",
        stop: false,
    });
    assert.deepEqual(readAnswer("Stopping Pi.\nSEND: run the tests again\nSTOP"), {
        say: "Stopping Pi.",
        send: null,
        stop: true,
    });
    assert.deepEqual(readAnswer("Stopping Pi.\nSTOP"), {
        say: "Stopping Pi.",
        send: null,
        stop: true,
    });
});

test("the call binds Stop to its run and only accepts a current yes after a complete readback", async (t) => {
    type RunEvent = {
        conversationId: number;
        working?: boolean;
        runId?: number;
        final?: boolean;
        text?: string;
    };
    const workers = new Map<string, { heard: (text: string, at: number) => void }>();
    const events = new Map<string, (event: RunEvent) => void>();
    const stopped: number[] = [];
    const sent: string[] = [];
    const responses: Promise<Response>[] = [];
    let epoch = 0;
    let complete = true;
    let initialRun = Promise.withResolvers<{ runId: number | null }>();
    let panel: () => { templates: TemplateStringsArray; values: unknown[] };

    const globals = {
        localStorage: {
            "voice-call:choices": JSON.stringify({ hear: "moonshine", speak: "kokoro" }),
        },
        navigator: {
            language: "en",
            mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) },
        },
        MessageChannel: class {
            port1 = {};
            port2 = {};
        },
        AudioWorkletNode: class {
            port = {
                postMessage: (data: { epoch?: number }) => {
                    epoch = data.epoch ?? epoch;
                },
            };
        },
        AudioContext: class {
            currentTime = 0;
            destination = {};
            audioWorklet = { addModule: async () => {} };
            createMediaStreamSource() {
                return { connect() {} };
            }
            createBuffer() {
                return { duration: 0, copyToChannel() {} };
            }
            createBufferSource() {
                const source = {
                    onended: () => {},
                    connect() {},
                    start() {
                        queueMicrotask(() => source.onended());
                    },
                };

                return source;
            }
            async close() {}
        },
        Worker: class {
            onmessage: (event: { data: Record<string, unknown> }) => void = () => {};
            constructor(url: URL) {
                workers.set(url.pathname.split("/").at(-1)!, {
                    heard: (text, at) =>
                        this.onmessage({ data: { type: "heard", text, epoch: at } }),
                });
            }
            postMessage(data: { type: string; id?: number }) {
                queueMicrotask(() => {
                    if (data.type === "load") {
                        this.onmessage({ data: { type: "ready" } });
                    } else if (data.type === "say") {
                        this.onmessage({
                            data: {
                                type: "audio",
                                id: data.id,
                                complete,
                                audio: new Float32Array(1),
                                rate: 24_000,
                            },
                        });
                    }
                });
            }
        },
    };

    for (const [key, value] of Object.entries(globals)) {
        const previous = Object.getOwnPropertyDescriptor(globalThis, key);

        Object.defineProperty(globalThis, key, { value, configurable: true });
        t.after(() => {
            if (previous === undefined) {
                Reflect.deleteProperty(globalThis, key);
            } else {
                Object.defineProperty(globalThis, key, previous);
            }
        });
    }

    const talker = t.mock.method(
        globalThis,
        "fetch",
        () => responses.shift() ?? Promise.reject(new Error("Unexpected turn")),
    );
    const { default: setup } = await import(join(folder, "voice-call", "index.js"));

    setup({
        module: "voice-call",
        html: (templates: TemplateStringsArray, ...values: unknown[]) => ({ templates, values }),
        useState: (seed: unknown) => [typeof seed === "function" ? seed() : seed, () => {}],
        useEffect: () => {},
        on: (name: string, listener: (event: RunEvent) => void) => {
            events.set(name, listener);

            return () => events.delete(name);
        },
        panel: ({ component }: { component: typeof panel }) => {
            panel = component;
        },
        composerButton: () => {},
        style: () => {},
        onDispose: () => {},
        conversationId: () => 1,
        api: (path: string) => {
            assert.equal(path, "run/1");

            return initialRun.promise;
        },
        session: {
            grant: () => ({ ok: true, end: () => {} }),
            stop: async ({ runId }: { runId: number }) => {
                stopped.push(runId);

                return { ok: true };
            },
            send: async (text: string) => {
                sent.push(text);

                return { ok: true };
            },
        },
    });
    const start = panel!().values.find((value) => typeof value === "function") as () => void;

    start();
    initialRun.resolve({ runId: 9 });
    await setImmediate();
    const heard = (line: string, at: number) => workers.get("listen-worker.js")!.heard(line, at);
    const run = (runId: number) => events.get("run")!({ conversationId: 1, working: true, runId });
    const reply = (text: string) => Promise.resolve(new Response(`${text}\n\u001estop`));
    const delayed = Promise.withResolvers<Response>();

    responses.push(reply("STOP"));
    heard("stop", epoch);
    await setImmediate();
    assert.deepEqual(stopped, [9], "a call opened during a run can stop that run");

    run(1);
    responses.push(delayed.promise);
    heard("stop", epoch);
    run(2);
    delayed.resolve(await reply("STOP"));
    await setImmediate();
    assert.deepEqual(stopped, [9], "a delayed answer cannot stop the replacement run");
    responses.push(reply("STOP"));
    heard("stop", epoch);
    await setImmediate();
    assert.deepEqual(stopped, [9, 2]);

    responses.push(reply(""));
    events.get("pi")!({ conversationId: 1, final: true, text: "done" });
    await setImmediate();
    responses.push(reply("SEND: fixture note"));
    heard("send a note", epoch);
    await setImmediate();
    heard("yes", epoch - 1);
    assert.deepEqual(sent, [], "an earlier capture cannot confirm a new action");
    assert.equal(talker.mock.callCount(), 5);
    heard("yes", epoch);
    assert.deepEqual(sent, ["fixture note"]);

    complete = false;
    responses.push(reply("SEND: another fixture note"));
    heard("send another note", epoch);
    await setImmediate();
    heard("yes", epoch);
    assert.deepEqual(sent, ["fixture note"], "incomplete playback requires the button");
});

test("the package fits a gallery entry, and pins every download to a version or a commit by SHA-256", () => {
    const walk = (dir: string): string[] =>
        readdirSync(dir).flatMap((name) =>
            statSync(join(dir, name)).isDirectory() ? walk(join(dir, name)) : [join(dir, name)],
        );
    const files = [
        "voice-call.ts",
        ...walk(join(folder, "voice-call")).map((f) => relative(folder, f)),
    ];
    let total = 0;

    for (const file of files) {
        const size = statSync(join(folder, file)).size;

        total += size;
        assert.equal(fileProblem(file, "voice-call"), undefined, file);
        assert.ok(size <= LIMITS.file, `${file} is ${size} bytes`);
    }

    assert.ok(files.length <= LIMITS.files);
    assert.ok(total <= 2 * 1024 * 1024, `${total} bytes`);

    for (const pack of Object.values(manifest.packs)) {
        for (const file of pack.files) {
            assert.match(file.sha256, /^[0-9a-f]{64}$/);
            assert.match(
                file.url,
                /^https:\/\/(cdn\.jsdelivr\.net\/npm\/(@[^/]+\/)?[^/@]+@\d[^/]*\/|huggingface\.co\/[^/]+\/[^/]+\/resolve\/[0-9a-f]{40}\/)/,
                file.url,
            );
        }
    }
});

test("nothing downloads until the owner sets an engine up; then each file is checked and served back", async () => {
    const bodies = new Map([...fakeFiles("runtime"), ...fakeFiles("kitten")]);
    const { routes, fetched, extension, dispose } = await load((url) => bodies.get(url));

    assert.equal(extension.name, "voice-call");
    assert.deepEqual(fetched, [], "nothing at load");
    assert.equal((await status(routes)).packs.kitten!.ready, false);
    await assert.rejects(
        async () =>
            routes.get("GET file/:pack/:index")!({
                body: {},
                params: { pack: "kitten", index: "0" },
            }),
        /not set up/,
    );

    await routes.get("POST setup")!({ body: { pack: "kitten" }, params: {} });

    const after = await settled(routes);

    assert.equal(after.failure, null);
    assert.equal(after.packs.runtime!.ready, true, "the pack it needs came first");
    assert.equal(after.packs.kitten!.ready, true);
    assert.equal(after.packs.kokoro!.ready, false);
    assert.equal(fetched.length, bodies.size);

    const response = (await routes.get("GET file/:pack/:index")!({
        body: {},
        params: { pack: "kitten", index: "1" },
    })) as Response;

    assert.deepEqual(
        new Uint8Array(await response.arrayBuffer()),
        bodies.get(manifest.packs.kitten!.files[1]!.url),
    );
    assert.equal(response.headers.get("x-sha256"), manifest.packs.kitten!.files[1]!.sha256);
    await assert.rejects(
        async () =>
            routes.get("GET file/:pack/:index")!({
                body: {},
                params: { pack: "kitten", index: "9" },
            }),
        /no such file/,
    );
    await assert.rejects(
        async () =>
            routes.get("GET file/:pack/:index")!({
                body: {},
                params: { pack: "../x", index: "0" },
            }),
        /no engine pack/,
    );

    // A pack that another one needs stays until that one goes.
    await assert.rejects(
        async () => routes.get("POST remove")!({ body: { pack: "runtime" }, params: {} }),
        /first/,
    );
    await routes.get("POST remove")!({ body: { pack: "kitten" }, params: {} });
    assert.equal((await status(routes)).packs.kitten!.ready, false);
    dispose();
});

test("a file that does not match its pinned SHA-256 fails the setup, and leaves nothing ready", async () => {
    const bodies = new Map([...fakeFiles("runtime"), ...fakeFiles("vad")]);
    const [first] = manifest.packs.vad!.files;

    bodies.set(first!.url, new Uint8Array(first!.bytes).fill(9));

    const { routes, dataDir, dispose } = await load((url) => bodies.get(url));

    await routes.get("POST setup")!({ body: { pack: "vad" }, params: {} });

    const after = await settled(routes);

    assert.match(after.failure ?? "", /does not match its pinned SHA-256/);
    assert.equal(after.packs.vad!.ready, false);
    assert.deepEqual(
        readdirSync(join(dataDir, "voice-call")).filter((name) => name.startsWith("vad")),
        [],
        "no part of the pack is left",
    );
    dispose();
});

test("the talker streams one model call for the person, with the call's lines and the owner's talker model", async () => {
    const { routes, settings, dispose } = await load(() => undefined);
    let asked: Record<string, unknown> | undefined;
    const request = (body: Record<string, unknown>) => ({
        body,
        params: {},
        conversation: { id: 3, title: "Shop", cwd: "/w", thinkingLevel: "off" },
        streamModel: async (given: Record<string, unknown>) => {
            asked = given;

            return Object.assign(
                (async function* () {
                    yield "Okay. ";
                    yield "I will ask Pi.\nSEND: run the tests";
                })(),
                {
                    model: "faux/faux-1",
                    done: Promise.resolve({ text: "", model: "faux/faux-1", stopReason: "stop" }),
                },
            );
        },
    });
    const response = (await routes.get("POST talk/:source")!(
        request({ messages: [{ role: "user", text: "run the tests" }], working: true }),
    )) as Response;

    assert.equal(
        await response.text(),
        "Okay. I will ask Pi.\nSEND: run the tests\n\u001estop",
        "the last line says how the call ended",
    );
    assert.equal(response.headers.get("x-model"), "faux/faux-1");
    assert.deepEqual(asked!.messages, [{ role: "user", text: "run the tests" }]);
    assert.match(String(asked!.system), /SEND:/);
    assert.match(String(asked!.system), /Pi works now\./);
    assert.doesNotMatch(String(asked!.system), /Shop/);
    assert.equal(asked!.model, undefined, "the session's model by default");

    settings.talkerModel = "faux/faux-2";
    await routes.get("POST talk/:source")!(request({ messages: [{ role: "user", text: "hi" }] }));
    assert.equal(asked!.model, "faux/faux-2");
    dispose();
});
