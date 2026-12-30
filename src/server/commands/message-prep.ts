/**
 * A message to Pi made ready, and made back into a draft (`Commands` hands these on): its attachment lines, the files
 * it mentions with `@`, the session a passage for PiP came from, who is talking, the session's title from it, and an
 * error when Pi could not answer it. A queued or held message goes back to the message box only as it was written.
 */
import { statSync } from "node:fs";
import { extname, join, sep } from "node:path";
import { Readable } from "node:stream";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import type { ConversationId, UserInput } from "@earendil-works/pi-durable";
import type { PocketApp } from "../app.ts";
import type { SubmitRequest } from "../commands.ts";
import type { User } from "../config.ts";
import {
    ATTACHMENTS_HEADING,
    CONTEXT_BLOCK,
    FILE_BLOCK,
    FROM_PREFIX,
    splitAttachments,
} from "../entry-format.ts";
import { describe, HttpError } from "../errors.ts";
import { folders } from "../folders.ts";
import { attribute } from "../fence.ts";
import { fileHead, fileParts, mentionedPaths, viewFile } from "../files.ts";
import { forModel, MAX_INLINE_IMAGE, modelImage } from "../model-images.ts";
import { snippet } from "../projection.ts";
import { unwrapSkill } from "../prompts.ts";
import { userContent } from "../resend.ts";
import { wantsTitle, writeTitle } from "../titles.ts";
import { type ReadableFile, withUploadBytes } from "../upload-content.ts";
import { type Attachment, checkedUploads, uploadData, uploadRefs } from "../upload-references.ts";
import { modelImageOf } from "../model-images.ts";
import { Unreachable } from "../folder-access.ts";
import { copyUploads, uploadedThere, uploadsFolder } from "../remote-context.ts";
import { type FileView } from "../files.ts";

const context = BACKGROUND_CONTEXT;

export function attachmentLine(file: Attachment): string {
    return `- ${file.path} (${file.name}, ${file.mime || "unknown type"}, ${file.size} bytes)`;
}

/** Do not withdraw what the composer cannot represent, including images with no uploaded original. */
export async function editableInput(
    app: PocketApp,
    id: ConversationId,
    content: UserInput,
    entry: unknown,
) {
    const { text: body, images } = userContent({ content });
    const written = body.replace(FROM_PREFIX, "");
    const data = uploadData(entry);
    const refs = uploadRefs(entry);
    const unsafe = () =>
        new HttpError(
            409,
            "The attachment list cannot be verified. This message has not changed. Attach the files again in a new message.",
        );

    if (
        Array.isArray(content) &&
        content.some((part, index) => index > 0 && part.type === "text")
    ) {
        // An inline file or quoted session context has no attachment the composer can restore.
        throw unsafe();
    }

    if (data === undefined && images.length === 0 && splitAttachments(written)[1] === undefined) {
        return { text: written, attachments: [] };
    }

    if (!Array.isArray(data?.uploads) || refs.length === 0 || refs.length !== data.uploads.length) {
        throw unsafe();
    }

    const [text, files, heading] = splitAttachments(written, true);

    if (files === undefined) {
        throw unsafe();
    }

    const lines = files.split("\n");
    const attachments = await checkedUploads(app, id, { refs }).catch(() => {
        throw unsafe();
    });

    const runner = app.runnerOf(id);
    const system = runner === undefined ? undefined : app.runners.system(runner);
    // Old entries have verified server receipts but no stored placements. Use the known runner folder for those.
    const folder = system === undefined ? undefined : uploadsFolder(system, app.runnerScope(id).id);
    const placed = data.runnerPaths;
    const uploads = app.workspace.uploadDirectory(id);

    // The line as it was written: the path here, or the one it was placed at on the other computer.
    const named = (file: Attachment, index: number): boolean => {
        const remote = Array.isArray(placed)
            ? placed[index]
            : folder && uploadedThere(folder, file.path);
        const path = heading === ATTACHMENTS_HEADING ? file.path : remote;

        if (typeof path !== "string") {
            return false;
        }

        const line = attachmentLine({ ...file, path });

        return lines[index] === line || lines[index]!.startsWith(line + " [Image: ");
    };

    if (
        lines.length !== attachments.length ||
        !attachments.every((file, index) => {
            const line = lines[index]!;

            if (named(file, index)) {
                return true;
            }

            // A session on another computer names the copy there (`placeAttachments`): `attachedFile` takes it back to
            // the file here, which must be this one.
            const [here] = attachedFile(line, uploads);

            return (
                here !== undefined &&
                here.path === file.path &&
                here.name === file.name &&
                here.mime === file.mime &&
                here.size === file.size
            );
        })
    ) {
        throw unsafe();
    }

    if (images.length !== 0) {
        const originals = attachments.filter((file) => forModel(file.mime, file.size));
        const model = (await app.agentState(id))?.model;

        if (
            images.length !== originals.length ||
            model === undefined ||
            !app.models.getModel(model.provider, model.modelId)?.input.includes("image")
        ) {
            throw unsafe();
        }

        for (const [index, file] of originals.entries()) {
            const { image } = await modelImage(file.path, file.mime).catch(() => {
                throw unsafe();
            });

            if (image.mimeType !== images[index]!.mimeType || image.data !== images[index]!.data) {
                throw unsafe();
            }
        }
    }

    return { text, attachments };
}

/** How many `@` mentioned files go along with a message, and how much of them. */
const MAX_MENTIONED = 10;
const MAX_MENTIONED_FILE = 100_000;
const MAX_MENTIONED_TOTAL = 300_000;
const IMAGE_MIME: Record<string, string> = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".heic": "image/heic",
    ".heif": "image/heif",
};

/** A mentioned file's text as it goes with a message, cut to `room` and `MAX_MENTIONED_FILE`; none without room. */
function fileBlock(
    file: string,
    view: { text: string; truncated: boolean },
    room: number,
): { part: TextContent; length: number } | undefined {
    if (room <= 0) {
        return undefined;
    }

    const most = Math.min(MAX_MENTIONED_FILE, room);
    const content = view.text.slice(0, most);
    const cut =
        view.truncated || view.text.length > most ? "\n… (the rest of the file is left out)" : "";

    return {
        part: { type: "text", text: `${FILE_BLOCK}${file}">\n${content}${cut}\n</file>` },
        length: content.length,
    };
}

/**
 * The copy here of a file a session on another computer got as `<temp>/pi-pocket-uploads/<conversation>/<name>` there
 * (`copyUploads`): the same name in the conversation's uploads, when it is still there.
 */
function uploadedCopy(path: string, uploads: string): string | undefined {
    // `<session>`: the session's permission id since 0.28.0, its number before.
    const stored = /[/\\]pi-pocket-uploads[/\\][A-Za-z0-9._-]+[/\\]([^/\\]+)$/.exec(path)?.[1];

    if (stored === undefined || stored === "." || stored === "..") {
        return undefined;
    }

    const copy = join(uploads, stored);

    try {
        return statSync(copy).isFile() ? copy : undefined;
    } catch {
        return undefined;
    }
}

// A name can hold " (", so the path is the part that ends with "-name". Exported for tests.
export function attachedFile(line: string, uploads: string): Attachment[] {
    const tail = /, ([^,]+), (\d+) bytes\)(?: \[Image: .*)?$/.exec(line);

    if (!line.startsWith("- ") || tail === null) {
        return [];
    }

    const head = line.slice(2, tail.index);

    for (let at = head.indexOf(" ("); at !== -1; at = head.indexOf(" (", at + 1)) {
        const path = head.slice(0, at);
        const name = head.slice(at + 2);

        if (!path.endsWith(`-${name}`)) {
            continue;
        }

        const here = path.startsWith(uploads + sep) ? path : uploadedCopy(path, uploads);

        if (here !== undefined) {
            const mime = tail[1] === "unknown type" ? "" : tail[1]!;

            return [{ path: here, name, mime, size: Number(tail[2]) }];
        }
    }

    return [];
}

export class MessagePrep {
    readonly #app: PocketApp;

    constructor(app: PocketApp) {
        this.#app = app;
    }

    /**
     * For a message to PiP that asks about a passage: which session it came from, for PiP alone (`CONTEXT_BLOCK`). Only
     * a session its person may see, and never another PiP; nothing for a message to anyone else.
     */
    aboutSession(
        id: ConversationId,
        user: User,
        about: SubmitRequest["about"],
    ): string | undefined {
        const app = this.#app;

        if (about === undefined) {
            return undefined;
        }

        const session = typeof about === "object" && about !== null ? about.session : undefined;

        if (app.pip.ownerOf(id) === undefined) {
            throw new HttpError(400, "Only a message to PiP says which session it is about");
        }

        if (typeof session !== "number" || !Number.isSafeInteger(session) || session <= 0) {
            throw new HttpError(400, "about.session must be a session's number");
        }

        const target = session as unknown as ConversationId;
        const meta = app.sessionMeta(target);

        if (meta === undefined || meta.pip !== undefined) {
            throw new HttpError(404, "There is no such session.");
        }

        app.requireSee(user, target);

        // Anyone in that session can name it: no invisible characters carry words past people to PiP.
        const plain = (text: string, max: number) =>
            attribute(snippet(text.replace(/\p{Cf}/gu, "").replace(/\p{Cc}/gu, " "), max));
        const title = plain(app.hidden.replace(meta.title ?? "untitled", target), 120);
        const folder = plain(meta.cwd, 300);

        return [
            `${CONTEXT_BLOCK} session="${session}" title="${title}" folder="${folder}">`,
            `The quoted passage at the start of this message comes from session ${session}.`,
            "Read that session with session_read for more context when the question needs it.",
            "</pocket-context>",
        ].join("\n");
    }

    /**
     * The files a message mentions with `@`, for Pi: text files as `<file>` blocks, as Pi's terminal app sends files
     * given on its command line, and images as images when the model takes them. Only files this person may load
     * through the session; anything else stays a mention, which Pi can read itself.
     */
    async mentionedFiles(
        id: ConversationId,
        user: User,
        text: string,
        images: boolean,
    ): Promise<(TextContent | ImageContent)[]> {
        const app = this.#app;
        const parts: (TextContent | ImageContent)[] = [];
        const cwd = app.cwdOf(id);
        let total = 0;

        // Its folder is on another computer: the files are read there. While it is offline, the message goes without
        // them, and Pi reads what it names there with its tools once it is back.
        const runner = app.runnerOf(id);

        if (runner !== undefined) {
            return app.runners.link(runner).online
                ? this.#mentionedThere(id, user, text, images)
                : parts;
        }

        for (const mention of mentionedPaths(text).slice(0, MAX_MENTIONED)) {
            let file: ReadableFile | undefined;

            for (const candidate of mention.candidates) {
                try {
                    const resolved = await app.workspace.readableFile(user, id, candidate);

                    if (
                        typeof resolved !== "string" ||
                        (await folders.read(cwd, "stat", resolved))?.kind === "file"
                    ) {
                        file = resolved;
                        break;
                    }
                } catch {
                    // Not there, or not this person's to load.
                }
            }

            if (file === undefined) {
                continue;
            }

            try {
                const path = typeof file === "string" ? file : file.path;
                const mime = IMAGE_MIME[extname(path).toLowerCase()];

                if (mime !== undefined) {
                    if (
                        images &&
                        (typeof file === "string"
                            ? ((await folders.read(cwd, "stat", file))?.size ?? Infinity)
                            : file.content.size) <= MAX_INLINE_IMAGE
                    ) {
                        parts.push(
                            (typeof file === "string"
                                ? await modelImage(
                                      Buffer.concat(
                                          await Readable.from(
                                              fileParts(file, await fileHead(file, true), true),
                                          ).toArray(),
                                      ),
                                      mime,
                                  )
                                : await withUploadBytes(file, (bytes) => modelImage(bytes, mime))
                            ).image,
                        );
                    }

                    continue;
                }

                const view = await viewFile(file);
                const part =
                    view.kind === "text"
                        ? fileBlock(path, view, MAX_MENTIONED_TOTAL - total)
                        : undefined;

                if (part !== undefined) {
                    total += part.length;
                    parts.push(part.part);
                }
            } catch (error) {
                app.notice("warning", `Could not send ${mention.written}: ${describe(error)}`, id);
            }
        }

        return parts;
    }

    /**
     * `#mentionedFiles` for a session on another computer: each file read there, as the person may read it there
     * (`Workspace.remoteFile`), with the same limits. Every mention is looked up side by side, as each is a round trip.
     * The computer offline: one warning, and the message goes without them.
     */
    async #mentionedThere(
        id: ConversationId,
        user: User,
        text: string,
        images: boolean,
    ): Promise<(TextContent | ImageContent)[]> {
        const app = this.#app;
        let unreachable: unknown;

        type Found =
            | { mention: { written: string }; image: { bytes: Uint8Array; mime: string } }
            | { mention: { written: string }; file: string; view: FileView };
        const found = await Promise.all(
            mentionedPaths(text)
                .slice(0, MAX_MENTIONED)
                .map(async (mention): Promise<Found | undefined> => {
                    const mime = IMAGE_MIME[extname(mention.candidates[0]!).toLowerCase()];

                    // Not sent to a model without images: not read either.
                    if (mime !== undefined && !images) {
                        return undefined;
                    }

                    for (const candidate of mention.candidates) {
                        try {
                            const { access, file } = await app.workspace.remoteFile(
                                user,
                                id,
                                candidate,
                            );

                            if (mime !== undefined) {
                                const peek = await access.peek(file, MAX_INLINE_IMAGE);

                                if (peek.kind !== "file") {
                                    continue;
                                }

                                return peek.size <= MAX_INLINE_IMAGE
                                    ? { mention, image: { bytes: peek.bytes, mime } }
                                    : undefined;
                            }

                            const view = await viewFile(file, access);

                            if (view.kind !== "folder" && view.kind !== "other") {
                                return { mention, file, view };
                            }
                        } catch (error) {
                            // Not there, or not this person's to load; or the computer cannot be reached.
                            if (
                                error instanceof Unreachable ||
                                (error instanceof HttpError && error.status === 409)
                            ) {
                                unreachable = error;

                                return undefined;
                            }
                        }
                    }

                    return undefined;
                }),
        );

        if (unreachable !== undefined) {
            app.notice(
                "warning",
                `Could not send the files the message names: ${describe(unreachable)}`,
                id,
            );
        }

        const parts: (TextContent | ImageContent)[] = [];
        let total = 0;

        for (const each of found) {
            if (each === undefined) {
                continue;
            }

            try {
                if ("image" in each) {
                    parts.push((await modelImageOf(each.image.bytes, each.image.mime)).image);
                    continue;
                }

                const part =
                    each.view.kind === "text"
                        ? fileBlock(each.file, each.view, MAX_MENTIONED_TOTAL - total)
                        : undefined;

                if (part !== undefined) {
                    total += part.length;
                    parts.push(part.part);
                }
            } catch (error) {
                app.notice(
                    "warning",
                    `Could not send ${each.mention.written}: ${describe(error)}`,
                    id,
                );
            }
        }

        return parts;
    }

    /**
     * Where Pi finds the files a message brings: here, as uploaded. For a session on another computer, they go to its
     * temporary folder (`<temp>/pi-pocket-uploads/<conversation>/`, with the same names, which `attachedFile` takes back
     * to these), and archiving the session removes them. The message names those paths at once, also while the computer
     * is offline: the copy runs when it is back, and the session's next turn waits for it (`app.uploadsCopied`). A file
     * that could not be copied gets a warning.
     */
    placeAttachments(id: ConversationId, attachments: readonly Attachment[]): string[] {
        const app = this.#app;
        const runner = app.runnerOf(id);

        if (runner === undefined || attachments.length === 0) {
            return attachments.map((file) => file.path);
        }

        const system = app.runners.system(runner);

        // Not known before the computer first connected with a runner that tells its temporary folder: kept here.
        if (system === undefined) {
            app.notice(
                "warning",
                (reader) =>
                    `${app.computerFor(reader, runner, true)} has not said where its temporary folder is yet, so Pi cannot open the attached files there. Send them again once it is online.`,
                id,
            );

            return attachments.map((file) => file.path);
        }

        const folder = uploadsFolder(system, app.runnerScope(id).id);

        app.uploadsCopied(
            id,
            copyUploads(
                app.runners.env(runner, app.cwdOf(id), app.runnerScope(id)),
                folder,
                attachments,
            ).then((failed) => {
                if (failed.length > 0) {
                    app.notice(
                        "warning",
                        (reader) =>
                            `Could not copy ${failed.join(", ")} to ${app.computerFor(reader, runner)}: Pi cannot open ${failed.length === 1 ? "it" : "them"} there.`,
                        id,
                    );
                }
            }),
        );

        return attachments.map((file) => uploadedThere(folder, file.path));
    }

    /** A message to Pi as the model gets it: with more than one person on this server, it says who is talking. */
    messageText(user: Pick<User, "name">, text: string): string {
        return this.#app.config.users.length > 1
            ? `[from: ${user.name.replace(/[[\]]/g, "")}] ${text}`
            : text;
    }

    /**
     * A session just got a message: it moves up the list, and its first message names it. A long first message gets a
     * short title written for it afterwards (`titles.ts`), and so does a command (`/skill:name`, a prompt template),
     * whose name says little: written from the command and what it `expanded` to, which says what it asks (a skill's
     * instructions without the paths of its files, which would pull the title toward a folder's name). `by`: the person
     * whose own message it was, not a task's run or another agent's: they used the session now (`docs.ts`
     * `SessionMeta.usedBy`).
     */
    async touched(
        id: ConversationId,
        text: string,
        expanded?: string,
        throttle = false,
        by?: string,
    ): Promise<void> {
        const existing = this.#app.sessionMeta(id);

        if (existing === undefined) {
            return;
        }

        // Automated bursts (linked-session starts/reports) do not need to rewrite global `SessionsDoc` every few ms
        // once a session already has a title and a fresh timestamp.
        if (throttle && existing.title !== undefined) {
            const now = Date.now();

            if (now >= existing.updatedAt && now - existing.updatedAt < 1_000) {
                return;
            }
        }

        let provisional: string | undefined;

        await this.#app.commit(async (tx) => {
            const meta = (await this.#app.sessionsIn(tx)).items[String(id)];

            if (meta === undefined) {
                return;
            }

            const now = Date.now();

            // The first use kept leaves its starter the last activity before it as theirs (`app.ts` `usedAt`).
            if (by !== undefined && meta.pip === undefined) {
                const starter = this.#app.policy.starter(meta);

                meta.usedBy = {
                    ...(meta.usedBy ?? (starter === by ? {} : { [starter]: meta.updatedAt })),
                    [by]: now,
                };
            }

            meta.updatedAt = now;

            if (meta.title === undefined && text !== "") {
                meta.title = provisional = text.replace(/\s+/g, " ").slice(0, 80);
            }
        }, context);

        if (provisional !== undefined && (expanded !== undefined || wantsTitle(text))) {
            void writeTitle(
                this.#app,
                id,
                expanded === undefined ? text : `${text}\n\n${unwrapSkill(expanded)}`,
                provisional,
            );
        }
    }

    /** A message Pi could not answer, other than one someone stopped, shows as an error to the people there. */
    reportUnanswered(
        id: ConversationId,
        settled: Promise<{ status: string; reason?: string; detail?: unknown }>,
    ): void {
        const app = this.#app;

        void settled.then(
            (result) => {
                if (result.status === "unanswered" && result.reason !== "aborted") {
                    const detail =
                        result.detail === undefined
                            ? ""
                            : `: ${JSON.stringify(result.detail).slice(0, 400)}`;

                    app.notice("error", `No answer (${result.reason})${detail}`, id);
                }
            },
            (error: unknown) => {
                if (app.isClosingError(error)) {
                    return;
                }

                app.notice("error", describe(error), id);
            },
        );
    }
}
