/**
 * Voice Call: talk with Pi by voice, hands free, in the session that the tab shows. A fast talker model answers you
 * aloud, and sends your requests to Pi as your own messages, or stops Pi's run, only while the call is open. Speech
 * runs in the browser: the browser's own dictation and voices, or engines that the owner downloads first (pinned and
 * checked by SHA-256, from cdn.jsdelivr.net and huggingface.co, into this module's data folder). See README.md.
 */
import { createHash } from "node:crypto";
import {
    createReadStream,
    createWriteStream,
    existsSync,
    mkdirSync,
    readFileSync,
    renameSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { defineExtension, GenerationTask, hook, LiveDoc } from "@earendil-works/pi-durable";
// A type import is gone when the module runs: in the drop-in folder, "./_pocket.d.ts" links to Pi Pocket's types.
import type { ConversationWebRequest, Host, Web, WebRequest } from "./_pocket.d.ts";

export const pocketApi = 1;

/** One file that a pack downloads: where from, where to in the pack's folder, and what it must be. */
interface PinnedFile {
    path: string;
    url: string;
    bytes: number;
    sha256: string;
}

/** A pack: files that are set up, and removed, together. `needs` are packs that must be there first. */
interface Pack {
    label: string;
    needs: string[];
    files: PinnedFile[];
}

/** What a call asks the talker: the call so far, the newest line the person's. */
interface TalkBody {
    messages?: unknown;
    working?: unknown;
}

const MANIFEST = JSON.parse(
    readFileSync(join(import.meta.dirname, "voice-call", "manifest.json"), "utf8"),
) as { packs: Record<string, Pack> };

/** A file's path in its pack: plain parts only, so it stays in the pack's folder. */
const SAFE_PATH = /^(?:[A-Za-z0-9_-][A-Za-z0-9._-]*\/)*[A-Za-z0-9_-][A-Za-z0-9._-]*$/;

for (const [id, pack] of Object.entries(MANIFEST.packs)) {
    for (const file of pack.files) {
        if (
            !SAFE_PATH.test(file.path) ||
            !file.url.startsWith("https://") ||
            !/^[0-9a-f]{64}$/.test(file.sha256) ||
            !Number.isSafeInteger(file.bytes)
        ) {
            throw new Error(`manifest.json: pack ${id} has a bad entry for ${file.path}`);
        }
    }
}

/** The talker's rules. The call adds only whether Pi works now. */
const TALKER = `You are the voice of a phone call between a person and Pi, a coding agent that works in a session. You \
hear the person's words through speech recognition, and your words are spoken aloud.

Speak briefly: one to three short sentences, the main point first. Never read out code, file paths, URLs, or Markdown; \
say what they are instead. When the words you hear are unclear, ask again.

You do not do the work: Pi does. When the person asks for work, or a change to the work, end your answer with one line \
that starts "SEND:" and holds the whole request for Pi, in the person's words, made clear. When the person wants Pi to \
stop, end with the line "STOP", and send nothing with it. Send only what the person asked for. Lines that start \
"[Pi]" tell you what Pi did or said: tell the person about it in a few words, when it matters to them. The person \
ends the call with a button.`;

export default function voiceCall(host: Host, web: Web) {
    const root = join(host.dataDir, "voice-call");
    const stop = new AbortController();
    let installing: { pack: string; done: number; total: number } | undefined;
    let failure: string | undefined;

    const readyFile = (id: string) => join(root, id, ".ready");
    /** The pinned hashes of a pack's files, as the ready mark keeps them: a change of the manifest is a new setup. */
    const stamp = (id: string) => MANIFEST.packs[id]!.files.map((file) => file.sha256).join("\n");
    const isReady = (id: string) =>
        existsSync(readyFile(id)) && readFileSync(readyFile(id), "utf8") === stamp(id);

    const status = () => ({
        packs: Object.fromEntries(
            Object.entries(MANIFEST.packs).map(([id, pack]) => [
                id,
                {
                    label: pack.label,
                    needs: pack.needs,
                    bytes: pack.files.reduce((sum, file) => sum + file.bytes, 0),
                    ready: isReady(id),
                },
            ]),
        ),
        installing: installing ?? null,
        failure: failure ?? null,
    });
    const changed = () => web.send("status", status());

    /** The pack and the packs it needs, each once, the needed first. */
    const withNeeds = (id: string, seen = new Set<string>()): string[] => {
        if (seen.has(id)) {
            return [];
        }

        seen.add(id);

        return [...MANIFEST.packs[id]!.needs.flatMap((need) => withNeeds(need, seen)), id];
    };

    async function download(file: PinnedFile, folder: string, got: (bytes: number) => void) {
        const response = await host.fetchPublic(file.url, {
            signal: stop.signal,
            maxBytes: file.bytes,
            maxRedirects: 5,
            timeoutMs: 30 * 60 * 1000,
        });

        if (!response.ok || response.body === null) {
            throw new Error(`${file.path}: the download answered ${response.status}`);
        }

        const target = join(folder, file.path);
        const hash = createHash("sha256");
        let size = 0;

        mkdirSync(dirname(target), { recursive: true });
        await pipeline(
            Readable.fromWeb(response.body as never),
            new Transform({
                transform(chunk: Buffer, _encoding, next) {
                    size += chunk.length;
                    hash.update(chunk);
                    got(chunk.length);
                    next(size > file.bytes ? new Error(`${file.path} is too large`) : null, chunk);
                },
            }),
            createWriteStream(target, { mode: 0o600 }),
            { signal: stop.signal },
        );

        if (size !== file.bytes || hash.digest("hex") !== file.sha256) {
            throw new Error(`${file.path} does not match its pinned SHA-256`);
        }
    }

    /** Downloads one pack into a folder beside its place, checks each file, then moves it in. */
    async function installPack(id: string) {
        const pack = MANIFEST.packs[id]!;
        const staging = join(root, `${id}.partial`);
        const total = pack.files.reduce((sum, file) => sum + file.bytes, 0);
        let done = 0;
        let told = 0;

        rmSync(staging, { recursive: true, force: true });
        mkdirSync(staging, { recursive: true, mode: 0o700 });
        installing = { pack: id, done, total };
        changed();

        try {
            for (const file of pack.files) {
                await download(file, staging, (bytes) => {
                    done += bytes;

                    if (Date.now() - told > 1000) {
                        told = Date.now();
                        installing = { pack: id, done, total };
                        changed();
                    }
                });
            }

            writeFileSync(join(staging, ".ready"), stamp(id), { mode: 0o600 });
            rmSync(join(root, id), { recursive: true, force: true });
            renameSync(staging, join(root, id));
        } finally {
            rmSync(staging, { recursive: true, force: true });
        }
    }

    async function setup(id: string) {
        failure = undefined;

        try {
            mkdirSync(root, { recursive: true, mode: 0o700 });

            for (const each of withNeeds(id)) {
                if (!isReady(each)) {
                    await installPack(each);
                }
            }
        } catch (error) {
            failure = stop.signal.aborted
                ? undefined
                : `Setting up ${MANIFEST.packs[id]!.label} failed: ${(error as Error).message}`;
        } finally {
            installing = undefined;
            changed();
        }
    }

    const packOf = (request: WebRequest, key: string) => {
        const id = String(request.body[key] ?? request.params[key] ?? "");

        if (!Object.hasOwn(MANIFEST.packs, id)) {
            throw web.error(404, `There is no engine pack "${id}".`);
        }

        return id;
    };

    web.settings([
        {
            name: "talkerModel",
            label: "Talker model",
            description:
                "The model that speaks in calls, as provider/model: the session's own model when empty. Another model must be on your list for subagents and linked sessions. A fast, small model answers soonest.",
            type: "text",
            default: "",
            placeholder: "The session's model",
        },
    ]);
    web.client("voice-call", { access: "steer" });
    web.route("GET", "status", () => status(), { access: "steer" });
    // Only the owner downloads, and only when they press Set up: nothing downloads while the module loads.
    web.route("POST", "setup", (request) => {
        const id = packOf(request, "pack");

        if (installing !== undefined) {
            throw web.error(409, "An engine is being set up. Wait until it is done.");
        }

        installing = { pack: id, done: 0, total: 0 };
        void setup(id);

        return status();
    });
    web.route("POST", "remove", (request) => {
        const id = packOf(request, "pack");

        if (installing !== undefined) {
            throw web.error(409, "An engine is being set up. Wait until it is done.");
        }

        const users = Object.entries(MANIFEST.packs).filter(
            ([other, pack]) => pack.needs.includes(id) && isReady(other),
        );

        if (users.length > 0) {
            throw web.error(
                409,
                `Remove ${users.map(([, pack]) => pack.label).join(", ")} first: it needs this.`,
            );
        }

        rmSync(join(root, id), { recursive: true, force: true });
        changed();

        return status();
    });
    // The pinned files, to the call's workers: only files of the manifest, only from a pack that is set up.
    web.route(
        "GET",
        "file/:pack/:index",
        (request) => {
            const id = packOf(request, "pack");
            const file = MANIFEST.packs[id]!.files[Number(request.params.index)];

            if (file === undefined || !/^\d+$/.test(request.params.index ?? "")) {
                throw web.error(404, "There is no such file.");
            }

            if (!isReady(id)) {
                throw web.error(409, `${MANIFEST.packs[id]!.label} is not set up.`);
            }

            return new Response(
                Readable.toWeb(createReadStream(join(root, id, file.path))) as ReadableStream,
                {
                    headers: {
                        "content-type": "application/octet-stream",
                        "x-sha256": file.sha256,
                    },
                },
            );
        },
        { access: "steer" },
    );
    web.conversationRoute(
        "GET",
        "run/:source",
        async (request: ConversationWebRequest) => {
            const live = await request.snapshot(LiveDoc, request.conversation.id, request.context);

            return { runId: live?.run === undefined ? null : Number(live.run.taskId) };
        },
        { conversation: "source", access: "steer" },
    );

    // The talker: one streamed model call for the person in the call, as theirs, with nothing in the transcript.
    web.conversationRoute(
        "POST",
        "talk/:source",
        async (request: ConversationWebRequest) => {
            const body = request.body as TalkBody;
            const model = String(web.setting("talkerModel") ?? "").trim();
            const system = `${TALKER}\n\n${
                body.working === true
                    ? "Pi works now."
                    : body.working === false
                      ? "Pi waits for the person now."
                      : "Whether Pi works now is not known yet."
            }`;
            const stream = await request.streamModel({
                system,
                messages: (Array.isArray(body.messages) ? body.messages : []) as never,
                ...(model === "" ? {} : { model }),
                maxTokens: 400,
            });
            const encoder = new TextEncoder();

            return new Response(
                new ReadableStream({
                    async start(controller) {
                        for await (const piece of stream) {
                            controller.enqueue(encoder.encode(piece.replaceAll("\u001e", "")));
                        }

                        const done = await stream.done;

                        // Last, one line (after a record separator, which a model does not write) says how the call
                        // ended. The browser acts on the answer only when it says `stop`: a cut-off SEND line is not
                        // a request.
                        controller.enqueue(
                            encoder.encode(
                                `\n\u001e${done.stopReason}${
                                    done.error === undefined
                                        ? ""
                                        : ` ${done.error.replace(/\s+/g, " ")}`
                                }`,
                            ),
                        );
                        controller.close();
                    },
                }),
                {
                    headers: {
                        "content-type": "text/plain; charset=utf-8",
                        "x-model": stream.model,
                    },
                },
            );
        },
        { conversation: "source", access: "steer" },
    );

    const offStarted = host.on("run.started", ({ conversationId, session, runId }) => {
        web.send("run", { conversationId, working: true, runId }, { session });
    });
    const offEnded = host.on("run.ended", ({ conversationId, session, outcome }) => {
        web.send("run", { conversationId, working: false, outcome }, { session });
    });

    web.onDispose(() => {
        stop.abort();
        offStarted();
        offEnded();
    });

    return defineExtension({
        name: "voice-call",
        hooks: [
            // What Pi says and which tools it calls, to the calls that watch its session, so the talker can tell.
            hook(GenerationTask, {
                afterResponse: (message, api) => {
                    const text = message.content
                        .flatMap((part) => (part.type === "text" ? [part.text] : []))
                        .join("\n")
                        .trim();
                    const tools = message.content.flatMap((part) =>
                        part.type === "toolCall" ? [part.name] : [],
                    );

                    if (text === "" && tools.length === 0) {
                        return;
                    }

                    web.send(
                        "pi",
                        {
                            conversationId: api.conversationId,
                            text: text.slice(0, 4000),
                            tools,
                            final: message.stopReason !== "toolUse",
                        },
                        { session: api.conversationId },
                    );
                },
            }),
        ],
    });
}
