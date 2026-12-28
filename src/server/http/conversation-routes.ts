/** `/api/c/:id`: one conversation's routes, for people the API has checked may see it. */
import { createHash, randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { basename, extname } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ConversationId, TaskId } from "@earendil-works/pi-durable";
import { THIS_SERVER } from "../access.ts";
import { artifactDownload } from "../artifact-download.ts";
import { readState, writeState } from "../artifact-state.ts";
import { deleteArtifact } from "../artifacts.ts";
import { outcome } from "../background.ts";
import { withDesignMirror } from "../design/mirror.ts";
import { readJobSupervision } from "../job-supervision.ts";
import { type Attachment, type SubmitRequest } from "../commands.ts";
import { HttpError } from "../errors.ts";
import { fileHead, fileParts } from "../files.ts";
import { FolderSilent } from "../folders.ts";
import type { CommandRequest } from "../extension-commands.ts";
import { requireLocalBrowser } from "../local-browser.ts";
import { realFolder } from "../runner-link/folders.ts";
import type { Room } from "../room.ts";
import { createUpload } from "../upload-references.ts";
import { prepareModelImage } from "../model-images.ts";
import { sharedEntry } from "../projection.ts";
import { actOnSurface } from "../surfaces/act.ts";
import { MAX_UPLOAD, type ReadableFile, withUploadBytes } from "../upload-content.ts";
import { serveImage, TYPES } from "./assets.ts";
import { keptPart } from "./events.ts";
import { type ApiRequest, json, readJson, send } from "./io.ts";

const ENTRY_IMAGE_TYPES = new Set([
    "image/png",
    "image/jpeg",
    "image/gif",
    "image/webp",
    "image/bmp",
]);

/**
 * Read from a session's shared view, for someone who may still see the session once the view is open: opening it waits,
 * and a share can end meanwhile. The check before the wait (`api.ts`) says who may ask; this one says who gets the answer.
 */
async function readRoom<T>(
    { app, user }: ApiRequest,
    id: ConversationId,
    read: (room: Room) => T,
): Promise<T> {
    const room = await app.room(id);

    try {
        app.requireSee(user, id);

        return read(room);
    } finally {
        app.releaseRoom(room);
    }
}

function safeName(name: string): string {
    const base = basename(name)
        .replace(/[^\w.\- ()]+/g, "_")
        .trim();

    return base === "" || base.startsWith(".") ? `upload${base}` : base.slice(0, 120);
}

/**
 * A local file as a download, including a remote design's bounded server mirror; an upload goes as its receipt binds
 * it (`upload-content.ts`). Never receives a computer's path.
 */
async function download(response: ServerResponse, file: ReadableFile): Promise<void> {
    // An ASCII fallback, then the whole name (RFC 6266): no quote or line break gets into the header.
    const name = basename(typeof file === "string" ? file : file.path);
    const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, "_");
    const headers = (size: number) => ({
        "content-type": "application/octet-stream",
        "content-length": size,
        "content-disposition": `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`,
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
    });

    if (typeof file !== "string") {
        return withUploadBytes(file, async (bytes) => {
            response.writeHead(200, headers(bytes.length));
            await pipeline(Readable.from([bytes]), response);
        });
    }

    const head = await fileHead(file, false).catch((error: unknown) => {
        throw error instanceof FolderSilent ? error : new HttpError(404, "File not found");
    });

    response.writeHead(200, headers(head.size));

    return pipeline(Readable.from(fileParts(file, head, false)), response);
}

/**
 * An upload's type: what the browser said, or the one its name gives when the browser said nothing
 * useful. A HEIC photo can arrive as `application/octet-stream` from a browser that does not know
 * it.
 */
export function uploadMime(name: string, header: string | undefined): string {
    const declared = String(header ?? "")
        .split(";")[0]!
        .trim();
    const mime =
        !/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i.test(declared) ||
        declared === "application/octet-stream"
            ? TYPES[extname(name).toLowerCase()]
            : declared;

    return (mime ?? "application/octet-stream").split(";")[0]!.trim();
}

export async function conversationRoutes(
    api: ApiRequest,
    id: ConversationId,
    parts: string[],
): Promise<void> {
    const { app, request, response, url, user } = api;
    const method = request.method ?? "GET";
    const [, , third, fourth] = parts;

    if (third === "first-view" && fourth === undefined && method === "GET") {
        return json(
            response,
            200,
            await app.firstView(user, id, keptPart(url.searchParams.get("have"))),
        );
    }

    if (third === "extra-folders" && fourth === undefined) {
        if (method === "GET") {
            return json(response, 200, await app.commands.extraFolders(id, user));
        }

        if (method === "POST") {
            const add = await readJson(request);
            const controller = new AbortController();

            response.once("close", () => controller.abort());

            return json(
                response,
                200,
                await app.commands.extraFolders(id, user, { add }, controller.signal),
            );
        }

        if (method === "DELETE") {
            const remove = url.searchParams.get("path");

            if (!remove) {
                throw new HttpError(400, "Give the extra folder path to remove.");
            }

            return json(response, 200, await app.commands.extraFolders(id, user, { remove }));
        }
    }

    if (third === "submit" && method === "POST") {
        const body = await readJson<SubmitRequest>(request);

        if (typeof body.text !== "string" || typeof body.requestId !== "string") {
            throw new HttpError(400, "text and requestId are required");
        }

        if (body.attachments !== undefined && !Array.isArray(body.attachments)) {
            throw new HttpError(400, "attachments must be a list");
        }

        // A request id is each person's own, so a try that comes with another person's sign-in (they signed in on
        // that browser since the tab sent it) would not find the first one: it would be a second message, theirs.
        if (body.person !== undefined && body.person !== user.id) {
            throw new HttpError(
                409,
                "Someone else is signed in on this browser now. The message was not sent again.",
            );
        }

        return json(response, 200, await app.commands.submit(id, user, body));
    }

    if (third === "continue" && fourth === undefined && method === "POST") {
        const body = await readJson<{ requestId?: unknown } | null>(request);

        if (typeof body?.requestId !== "string") {
            throw new HttpError(400, "requestId is required");
        }

        return json(response, 200, await app.commands.continueTurn(id, user, body.requestId));
    }

    if (third === "extension-commands" && fourth === undefined && method === "POST") {
        const body = await readJson<CommandRequest>(request);
        const gone = new AbortController();

        // The browser stopped waiting: so does this request. The run goes on, and a retry finds it.
        response.on("close", () => gone.abort());

        return json(response, 200, await app.extensionCommands.run(id, user, body, gone.signal));
    }

    if (third === "extension-commands" && parts[4] === "stop" && method === "POST") {
        await app.extensionCommands.stop(id, user, Number(fourth));

        return json(response, 200, { ok: true });
    }

    if (parts[0] === "sessions" && third === "project-chat" && fourth === undefined) {
        if (method === "GET") {
            return json(response, 200, await app.projectChat.thread(user, id));
        }

        if (method === "POST") {
            const body = await readJson<{ text?: unknown; requestId?: unknown } | null>(request);

            return json(response, 200, await app.projectChat.post(user, id, body ?? {}));
        }
    }

    if (third === "chat" && method === "POST") {
        const body = await readJson<{
            text?: unknown;
            requestId?: unknown;
            quote?: { entryId?: unknown };
        }>(request);

        if (typeof body.text !== "string" || typeof body.requestId !== "string") {
            throw new HttpError(400, "text and requestId are required");
        }

        const quote =
            typeof body.quote === "object" && body.quote !== null
                ? { entryId: body.quote.entryId }
                : undefined;

        return json(
            response,
            200,
            await app.collab.postChat(id, user, {
                text: body.text,
                requestId: body.requestId,
                ...(quote === undefined ? {} : { quote }),
            }),
        );
    }

    if (third === "react" && method === "POST") {
        const body = await readJson<{ entryId?: unknown; emoji?: unknown }>(request);

        await app.collab.react(id, user, Number(body.entryId), String(body.emoji ?? ""));

        return json(response, 200, { ok: true });
    }

    if (third === "pin" && method === "POST") {
        return json(response, 200, await app.collab.pin(id, user, await readJson(request)));
    }

    if (third === "notes" && method === "POST") {
        const body = await readJson<{ text?: unknown; rev?: unknown }>(request);

        if (typeof body.text !== "string" || typeof body.rev !== "number") {
            throw new HttpError(400, "text and rev are required");
        }

        return json(response, 200, await app.collab.saveNotes(id, user, body.text, body.rev));
    }

    if (third === "turns" && method === "POST") {
        await app.collab.turns(id, user, await readJson(request));

        return json(response, 200, { ok: true });
    }

    if (third === "typing" && method === "POST") {
        const body = await readJson<{ where?: unknown }>(request);

        app.collab.setTyping(id, user, body.where);

        return json(response, 200, { ok: true });
    }

    if (third === "abort" && method === "POST") {
        const target = url.searchParams.get("run");
        const task = Number(target);

        if (target !== null && (!Number.isSafeInteger(task) || task < 1)) {
            throw new HttpError(400, "Invalid run ID.");
        }

        const result = await app.commands.abort(
            id,
            user,
            target === null ? undefined : { by: "person", task: task as unknown as TaskId },
        );

        if (result.stale) {
            throw new HttpError(409, "That run ended. Nothing was stopped.");
        }

        return json(response, 200, { ok: true });
    }

    // A run waiting for its provider's limit tries now, rather than at its time.
    if (third === "limit" && fourth === "retry" && method === "POST") {
        return json(response, 200, { ok: await app.commands.retryLimit(id, user) });
    }

    if (third === "limit" && fourth === "next-account" && method === "POST") {
        app.requireSteer(user, id);

        return json(response, 200, { ok: app.limits.useNextAccount(Number(id)) });
    }

    // A failed subagent dealt with: `at` says which failure the person saw.
    if (third === "dismiss" && method === "POST") {
        const body = await readJson<{ at?: unknown }>(request);

        return json(response, 200, await app.commands.dismissSubagent(id, user, body.at));
    }

    // A finished subagent hidden from its parent's bar, or shown again: `at` says what the person saw it do last.
    if (third === "hidden" && method === "POST") {
        const body = await readJson<{ hidden?: unknown; at?: unknown }>(request);

        return json(response, 200, await app.commands.hideSubagent(id, user, body.hidden, body.at));
    }

    if (third === "withdraw" && method === "POST") {
        const body = await readJson<{ submissionId?: number }>(request);

        return json(response, 200, {
            result: await app.commands.withdraw(id, user, Number(body.submissionId)),
        });
    }

    if (third === "edit-queued" && method === "POST") {
        const body = await readJson<{ submissionId?: number }>(request);

        return json(
            response,
            200,
            await app.commands.editQueued(id, user, Number(body.submissionId)),
        );
    }

    // What a Stop held: `send` them all, or `drop` or `edit` one, by its `key`.
    if (third === "held" && method === "POST") {
        const body = await readJson<{ action?: unknown; key?: unknown }>(request);
        const key = String(body.key ?? "");

        if (body.action === "send") {
            return json(response, 200, { sent: await app.commands.sendHeld(id, user) });
        }

        if (body.action === "drop") {
            await app.commands.dropHeld(id, user, key);

            return json(response, 200, { ok: true });
        }

        if (body.action === "edit") {
            return json(response, 200, await app.commands.editHeld(id, user, key));
        }

        throw new HttpError(400, "Say send, drop, or edit.");
    }

    if (third === "move" && method === "POST") {
        const body = await readJson<{ submissionId?: number; mode?: string }>(request);

        await app.commands.moveQueued(id, user, Number(body.submissionId), String(body.mode));

        return json(response, 200, { ok: true });
    }

    if (third === "configure" && method === "POST") {
        await app.commands.configure(id, user, await readJson(request));

        return json(response, 200, { ok: true });
    }

    if (third === "reset" && method === "POST") {
        const body = await readJson<{ note?: unknown }>(request);

        await app.commands.reset(id, user, body.note);

        return json(response, 200, { ok: true });
    }

    if (third === "instructions" && method === "POST") {
        const body = await readJson<{ text?: unknown }>(request);

        await app.commands.setInstructions(id, user, body.text);

        return json(response, 200, { ok: true });
    }

    // A session's switch for work on other computers (`commands.ts` `otherComputers`).
    if (third === "other-computers" && fourth === undefined && method === "POST") {
        const body = await readJson<{ on?: unknown }>(request);

        await app.commands.otherComputers(id, user, body.on);

        return json(response, 200, { ok: true });
    }

    if (third === "plan" && method === "GET") {
        return json(
            response,
            200,
            await app.commands.planDraft(id, user, Number(url.searchParams.get("rev"))),
        );
    }

    if (third === "plan" && method === "POST") {
        const body = await readJson<{
            on?: unknown;
            approve?: unknown;
            rev?: unknown;
            planAt?: unknown;
        }>(request);

        if (body.approve === true) {
            return json(
                response,
                200,
                await app.commands.approvePlan(id, user, body.rev, body.planAt),
            );
        }

        await app.commands.setPlan(id, user, body.on);

        return json(response, 200, { ok: true });
    }

    if (third === "schedules" && fourth === undefined && method === "POST") {
        return json(response, 200, await app.commands.schedule(id, user, await readJson(request)));
    }

    if (
        third === "schedules" &&
        fourth !== undefined &&
        parts[4] === undefined &&
        method === "PUT"
    ) {
        return json(
            response,
            200,
            await app.commands.updateSchedule(id, user, fourth, await readJson(request)),
        );
    }

    if (
        third === "schedules" &&
        fourth !== undefined &&
        parts[4] === "pause" &&
        method === "POST"
    ) {
        const body = await readJson<{ paused?: unknown }>(request);

        return json(response, 200, await app.commands.pauseSchedule(id, user, fourth, body.paused));
    }

    if (
        third === "schedules" &&
        fourth !== undefined &&
        parts[4] === "cancel" &&
        method === "POST"
    ) {
        await app.commands.cancelSchedule(id, user, fourth);

        return json(response, 200, { ok: true });
    }

    if (third === "watch" && method === "POST") {
        const body = await readJson<{ pr?: unknown; stop?: unknown }>(request);

        if (body.stop === true) {
            await app.commands.unwatchPr(id, user);

            return json(response, 200, { ok: true });
        }

        return json(response, 200, await app.commands.watchPr(id, user, body.pr));
    }

    // Memory normally applies here. The owner's pending queue reviews all projects, but never adds or edits: `Memory`
    // checks who may use it, and what it may do with a lesson.
    const pendingMemory = third === "memory" && url.searchParams.get("pending") === "all";

    if (third === "memory" && fourth === undefined) {
        if (method === "GET") {
            return json(response, 200, await app.memory.view(id, user, pendingMemory));
        }

        if (method === "POST") {
            // Saving takes no queue: it would save a lesson as usual.
            if (pendingMemory) {
                throw new HttpError(400, "The pending queue only approves or discards lessons.");
            }

            return json(
                response,
                200,
                await app.memory.remember(id, user, await readJson(request)),
            );
        }
    }

    if (third === "memory" && fourth !== undefined && method === "POST") {
        const action = parts[4];
        const change =
            action === "remove" || action === "approve" || action === "discard"
                ? action
                : action === undefined
                  ? { text: (await readJson<{ text?: unknown }>(request)).text }
                  : undefined;

        // An approval says what the person saw: it holds only if that is still what waits.
        if (change === "approve") {
            const seen = await readJson<{ text?: unknown; forget?: unknown }>(request);

            return json(
                response,
                200,
                await app.memory.edit(
                    id,
                    user,
                    fourth,
                    change,
                    {
                        text: typeof seen.text === "string" ? seen.text : undefined,
                        forget: seen.forget === true,
                    },
                    pendingMemory,
                ),
            );
        }

        if (change !== undefined) {
            return json(
                response,
                200,
                await app.memory.edit(id, user, fourth, change, undefined, pendingMemory),
            );
        }
    }

    if (third === "goal" && method === "POST") {
        const body = await readJson<{ command?: unknown; clear?: unknown }>(request);

        if (body.clear === true) {
            await app.commands.clearGoal(id, user);
        } else {
            await app.commands.setGoal(id, user, body.command);
        }

        return json(response, 200, { ok: true });
    }

    if (third === "worktree-preview" && fourth === undefined && method === "GET") {
        const gone = new AbortController();

        response.on("close", () => gone.abort());

        return json(
            response,
            200,
            await app.commands.previewConversationWorktree(id, user, gone.signal),
        );
    }

    if (third === "worktree" && method === "POST") {
        const body = await readJson<{ remove?: unknown; force?: unknown }>(request);

        if (body.remove !== true) {
            throw new HttpError(400, "Only removing a worktree is asked for here");
        }

        await app.commands.removeWorktree(id, user, body.force);

        return json(response, 200, { ok: true });
    }

    // Whether Pi trusts the session's project, which its own skills wait for. Who is in charge of its computer reads all
    // of it and answers; anyone else who sees the session learns only whether it waits, and for whom.
    if (third === "trust" && method === "GET") {
        return json(response, 200, await app.trustFor(id, user));
    }

    if (third === "trust" && method === "POST") {
        const body = await readJson<{ choice?: unknown; ask?: unknown }>(request);

        // Someone who prompts here and cannot answer: who is in charge hears, once for the project.
        if (body.ask === true) {
            return json(response, 200, await app.askProjectTrust(id, user));
        }

        if (
            body.choice !== "trust" &&
            body.choice !== "trust-parent" &&
            body.choice !== "distrust"
        ) {
            throw new HttpError(400, "choice must be trust, trust-parent, or distrust");
        }

        return json(response, 200, await app.setProjectTrust(id, user, body.choice));
    }

    if (third === "fork" && method === "POST") {
        const controller = new AbortController();

        response.on("close", () => {
            if (!response.writableEnded) {
                controller.abort();
            }
        });

        return json(
            response,
            200,
            await app.commands.fork(id, user, await readJson(request), controller.signal),
        );
    }

    // What the copy sheet starts from: the folder it suggests on a computer (`runner`: a computer's id, empty: this
    // server, absent: the session's own), or `cwd`, the one the person picked; whether a folder here is a git
    // repository (for a worktree); and the session's own computer, folder, model, and thinking level.
    if (third === "copy-place" && method === "GET") {
        const source = app.sessionMeta(id)?.runner ?? null;
        const asked = url.searchParams.get("runner");
        const runner = asked === null ? source : asked || null;
        const suggested = app.commands.copySuggestion(id, user, runner);
        const picked = url.searchParams.get("cwd");

        // A folder they picked here is asked about (is it a git repository) only when it is one they may work in: the
        // answer says something of the folder. By its real path, as a new session there is judged (`approveStart`).
        if (picked && runner === null) {
            app.policy.requireFolder(user, THIS_SERVER, await realFolder(picked));
        }

        const place = picked ? { cwd: picked, reason: "picked" } : suggested;
        const agent = await app.agentState(id);

        return json(response, 200, {
            ...place,
            runner,
            ...(runner === null ? { inRepository: app.workspace.inRepository(place.cwd) } : {}),
            from: {
                runner: source,
                cwd: app.cwdOf(id),
                ...(agent?.model === undefined ? {} : { model: agent.model }),
                ...(agent?.thinkingLevel === undefined
                    ? {}
                    : { thinkingLevel: agent.thinkingLevel }),
            },
        });
    }

    if (third === "undo" && fourth === undefined && method === "POST") {
        return json(response, 200, await app.commands.undo(id, user, await readJson(request)));
    }

    if (third === "resend" && method === "POST") {
        const controller = new AbortController();

        response.on("close", () => {
            if (!response.writableEnded) {
                controller.abort();
            }
        });

        return json(
            response,
            200,
            await app.commands.resend(id, user, await readJson(request), controller.signal),
        );
    }

    if (third === "compact" && method === "POST") {
        const body = await readJson<{ instructions?: unknown }>(request);

        if (
            body.instructions !== undefined &&
            body.instructions !== null &&
            typeof body.instructions !== "string"
        ) {
            throw new HttpError(400, "instructions must be text");
        }

        await app.commands.compact(
            id,
            user,
            (body.instructions as string | null | undefined)?.trim() || undefined,
        );

        return json(response, 200, { ok: true });
    }

    if (third === "image" && fourth !== undefined && method === "GET") {
        const image = await app.transcripts.entryImage(id, Number(fourth), Number(parts[4] ?? 0));

        if (image === undefined || !ENTRY_IMAGE_TYPES.has(image.mimeType)) {
            throw new HttpError(404, "No such image");
        }

        // Stored entries never change.
        return send(response, 200, image.data, image.mimeType, {
            "cache-control": "private, max-age=31536000, immutable",
        });
    }

    // Show a path in a file manager: this machine's, or a session's other computer's (`Workspace.reveal`).
    if (third === "reveal" && method === "POST") {
        app.requireSee(user, id);

        if (!app.policy.reachesMachine(user)) {
            throw new HttpError(403, "Only the owner opens a file manager");
        }

        // This machine's file manager is for a browser on it; a session on another computer shows it there.
        if (app.runnerOf(id) === undefined) {
            requireLocalBrowser(request);
        }

        const body = await readJson<{ path?: unknown }>(request);

        if (typeof body.path !== "string" || body.path.trim() === "") {
            throw new HttpError(400, "path is required");
        }

        await app.workspace.reveal(user, id, body.path);

        return json(response, 200, { ok: true });
    }

    if (third === "file" && method === "GET") {
        const requested = url.searchParams.get("path") ?? "";

        if (requested.trim() === "") {
            throw new HttpError(400, "path is required");
        }

        // Images from another computer are kept in uploads first, so the same URL also works offline.
        const { file } = await app.workspace.imageFile(
            user,
            id,
            requested,
            url.searchParams.get("source") === "upload",
        );

        return serveImage(request, response, file);
    }

    // A file of the session's folder as a download (a design's export): whom the file viewer lets read it, as it is.
    if (third === "download" && method === "GET") {
        const requested = url.searchParams.get("path") ?? "";

        if (requested.trim() === "") {
            throw new HttpError(400, "path is required");
        }

        // As the viewer's own route (`view`): reading a file whole takes the right to steer this session, not only to
        // see it.
        app.requireSteer(user, id);

        if (app.runnerOf(id) !== undefined) {
            // Whom the file viewer lets read it there (`Workspace.remoteFile`): the folder, never the computer's secrets.
            await app.workspace.remoteFile(user, id, requested);

            // Design's exports are rendered here, copied back, and downloaded from the bounded mirror. The copy uses
            // this session's existing runner permission; the requested path can never leave its folder.
            return withDesignMirror(
                app,
                id,
                app.cwdOf(id),
                BACKGROUND_CONTEXT,
                async (_cwd, path) => download(response, path(requested)),
                undefined,
                [requested],
            ).catch((error: unknown) => {
                if (error instanceof HttpError) {
                    throw error;
                }

                throw new HttpError(
                    400,
                    error instanceof Error ? error.message : "The design download failed.",
                );
            });
        }

        return download(response, await app.workspace.readableFile(user, id, requested));
    }

    if (third === "entry" && fourth !== undefined && method === "GET") {
        const entry = await app.transcripts.fullEntry(id, Number(fourth));

        if (entry === undefined) {
            throw new HttpError(404, "No such entry");
        }

        return json(response, 200, app.policy.isOwner(user) ? entry : sharedEntry(entry));
    }

    if (third === "export" && method === "GET") {
        const { filename, markdown } = await app.transcripts.exportMarkdown(id, user);

        return send(response, 200, markdown, "text/markdown; charset=utf-8", {
            "content-disposition": `attachment; filename="${filename}"`,
        });
    }

    if (third === "changes" && fourth === undefined && method === "GET") {
        return json(response, 200, await app.workspace.changes(id, user));
    }

    if (third === "changes" && fourth === "paths" && method === "POST") {
        return json(
            response,
            200,
            await app.workspace.changesForResults(id, user, await readJson(request)),
        );
    }

    if (third === "changes" && fourth === "diff" && method === "GET") {
        return send(
            response,
            200,
            await app.workspace.changeDiff(id, user, url.searchParams.get("path") ?? ""),
            "text/plain; charset=utf-8",
        );
    }

    // What an artifact's page saved for this person (`artifact-state.ts`): anyone who sees the session keeps their own.
    if (third === "artifact-state" && fourth !== undefined && parts.length === 4) {
        if (method === "GET") {
            return json(
                response,
                200,
                await readState(app, id, user, fourth, url.searchParams.get("schema")),
            );
        }

        if (method === "POST") {
            return json(
                response,
                200,
                await writeState(app, id, user, fourth, await readJson(request)),
            );
        }
    }

    // A person's action on a surface Pi showed (`surfaces/act.ts`): core, so that session-invited guests can act too.
    if (
        third === "surfaces" &&
        fourth !== undefined &&
        parts[4] === "act" &&
        parts.length === 5 &&
        method === "POST"
    ) {
        return json(
            response,
            200,
            await actOnSurface(app, id, user, fourth, await readJson(request)),
        );
    }

    // Downloading one artifact version locally (native file, or ZIP with bundled local assets): anyone who sees the session.
    if (
        third === "artifacts" &&
        fourth !== undefined &&
        parts[4] === "download" &&
        parts.length === 5 &&
        (method === "GET" || method === "HEAD")
    ) {
        const raw = url.searchParams.get("version");
        const version = raw === null || raw === "latest" ? undefined : Number(raw);

        if (
            version !== undefined &&
            (!/^[1-9][0-9]*$/.test(raw!) || !Number.isSafeInteger(version))
        ) {
            throw new HttpError(400, "Version must be a positive integer.");
        }

        const file = await artifactDownload(app, id, fourth, version);

        app.requireSee(user, id);

        return send(response, 200, file.bytes, file.contentType, {
            "content-disposition": file.disposition,
            "x-content-type-options": "nosniff",
            "cache-control": "no-store",
        });
    }

    // Deleting an artifact with all its versions (`artifacts.ts`): anyone who sees the session and steers.
    if (
        third === "artifacts" &&
        fourth !== undefined &&
        parts.length === 4 &&
        method === "DELETE"
    ) {
        return json(response, 200, await deleteArtifact(app, id, user, fourth));
    }

    // An artifact published to anyone with its address: the shares of this session, and ending one.
    if (third === "shares" && fourth === undefined && method === "GET") {
        // The address others reach this server by, as webhooks give it: a tunnel's, when one is up.
        return json(response, 200, {
            shares: await app.shares.list(id, user),
            base: app.access?.url ?? null,
        });
    }

    if (third === "shares" && fourth === undefined && method === "POST") {
        return json(response, 200, await app.shares.create(id, user, await readJson(request)));
    }

    if (third === "shares" && fourth !== undefined && method === "POST") {
        await app.shares.revoke(user, id, fourth);

        return json(response, 200, { ok: true });
    }

    // The folder's files for `@` mentions. A browser that has the newest list says so with `since` and gets only
    // that; a whole list goes compressed when the browser takes it so.
    if (third === "files" && method === "GET") {
        const listing = await app.workspace.fileList(id, user);

        if (url.searchParams.get("since") === listing.version) {
            return json(response, 200, { version: listing.version, same: true });
        }

        if (!/\bgzip\b/.test(String(request.headers["accept-encoding"] ?? ""))) {
            return send(response, 200, listing.json, "application/json");
        }

        return send(response, 200, await listing.gzipped(), "application/json", {
            "content-encoding": "gzip",
            vary: "accept-encoding",
        });
    }

    // Prompt templates and skills, for the message box's slash commands.
    if (third === "prompts" && method === "GET") {
        const [prompts, commands] = await Promise.all([
            app.promptTemplates(id),
            app.skillCommands(id),
        ]);
        const templates = prompts.map(({ name, description, argumentHint }) => ({
            name,
            description,
            ...(argumentHint === undefined ? {} : { argumentHint }),
        }));
        const skills = commands.map(({ name, description }) => ({
            name: `skill:${name}`,
            description,
            argumentHint: "[what to do]",
            skill: true,
        }));

        return json(response, 200, [...templates, ...skills]);
    }

    if (third === "view" && method === "GET") {
        const requested = url.searchParams.get("path") ?? "";

        if (requested.trim() === "") {
            throw new HttpError(400, "path is required");
        }

        // `find`: a path as a message has it, which may mean a file elsewhere (`find-file.ts`).
        return json(
            response,
            200,
            url.searchParams.get("find") === "1"
                ? await app.workspace.findFile(id, user, requested)
                : await app.workspace.viewFile(id, user, requested),
        );
    }

    if (third === "changes" && fourth === "revert" && method === "POST") {
        const body = await readJson<{ path?: unknown }>(request);

        if (typeof body.path !== "string" || body.path === "") {
            throw new HttpError(400, "path is required");
        }

        await app.workspace.revertChange(id, user, body.path);

        return json(response, 200, { ok: true });
    }

    if (third === "branches" && fourth === undefined && method === "GET") {
        return json(response, 200, await app.workspace.branches(id, user));
    }

    if (third === "branch" && fourth === undefined && method === "POST") {
        return json(
            response,
            200,
            await app.workspace.switchBranch(id, user, (await readJson(request)) ?? {}),
        );
    }

    if (third === "shell" && fourth === undefined && method === "POST") {
        return json(response, 200, await app.shell.start(id, user, await readJson(request)));
    }

    if (third === "shell" && fourth !== undefined && parts[4] === "stop" && method === "POST") {
        await app.shell.stop(id, user, Number(fourth));

        return json(response, 200, { ok: true });
    }

    // A session's background commands, newest first, and what one of them prints as it runs: anyone who may see the
    // session watches them, also one who only watches. A look moves nothing: what Pi reads next stays as it is.
    if (third === "background" && fourth === undefined && method === "GET") {
        app.requireSee(user, id);

        return json(response, 200, {
            tasks: (await app.background.list(id)).map((item) => ({
                id: item.id,
                taskId: item.taskId,
                command: app.hidden.replace(item.command, id),
                cwd: item.cwd,
                status: item.status,
                // A heavy task that waits for its turn among the heavy tasks of this machine.
                queued: item.queued === true,
                outcome: outcome(item),
                code: item.code ?? null,
                notify: item.notify,
                startedAt: item.startedAt,
                endedAt: item.endedAt ?? null,
                // The module that started it, from its key (`antigravity:…`): the app opens that module's own view.
                source: /^([a-z][a-z0-9-]*):/.exec(item.key ?? "")?.[1] ?? null,
            })),
        });
    }

    if (third === "background" && fourth === "jobs" && parts.length === 4 && method === "GET") {
        return json(
            response,
            200,
            await readJobSupervision(app, id, user, url.searchParams.get("after") ?? undefined),
        );
    }

    // What a background task printed, from a byte on: `from` is where the last look ended, and `to` where this one did.
    if (
        third === "background" &&
        fourth !== undefined &&
        parts[4] === "output" &&
        method === "GET"
    ) {
        app.requireSee(user, id);
        const from = Number(url.searchParams.get("from"));
        const chars = Number(url.searchParams.get("chars"));
        const read = await app.background.output(id, fourth, {
            ...(url.searchParams.has("from") && Number.isFinite(from) ? { from } : {}),
            ...(Number.isFinite(chars) && chars > 0 ? { chars } : {}),
        });

        if (read === undefined) {
            throw new HttpError(404, "No such background task here.");
        }

        return json(response, 200, {
            text: read.text,
            from: read.from,
            to: read.to,
            skipped: read.skipped,
            item: {
                id: read.item.id,
                status: read.item.status,
                outcome: outcome(read.item),
                code: read.item.code ?? null,
                startedAt: read.item.startedAt,
                endedAt: read.item.endedAt ?? null,
            },
        });
    }

    // Running now's Stop for a command Pi runs in the background: anyone who may steer the session.
    if (
        third === "background" &&
        fourth !== undefined &&
        parts[4] === "stop" &&
        method === "POST"
    ) {
        app.requireSteer(user, id);
        const item = await app.background.byTask(id, fourth);

        if (item === undefined) {
            throw new HttpError(404, "No such background task here.");
        }

        await app.background.stop(id, item.id, "person");

        return json(response, 200, { ok: true });
    }

    if (third === "history" && method === "GET") {
        const aroundRaw = url.searchParams.get("around");

        if (aroundRaw !== null) {
            const around = Number(aroundRaw);

            if (!Number.isSafeInteger(around) || around < 1) {
                throw new HttpError(400, "around must be a positive entry id");
            }

            const until = url.searchParams.get("until");

            const entries = await app.transcripts.historyAround(
                id,
                around,
                until === null ? undefined : Number(until),
            );

            app.requireSee(user, id);

            return json(
                response,
                200,
                app.policy.isOwner(user) ? entries : entries.map(sharedEntry),
            );
        }

        const entries = await app.transcripts.history(
            id,
            Number(url.searchParams.get("before") ?? Number.MAX_SAFE_INTEGER),
        );

        app.requireSee(user, id);

        return json(response, 200, app.policy.isOwner(user) ? entries : entries.map(sharedEntry));
    }

    // Earlier entries of the active context, for a tab that got only the newest with its view (protocol 4).
    if (third === "context" && method === "GET") {
        const number = (name: string) => {
            const value = url.searchParams.get(name);

            return value === null ? undefined : Number(value);
        };

        const before = number("before");
        const rows = number("rows");
        const from = number("from");

        if (
            before === undefined ||
            ![before, rows ?? 1, from ?? 1].every(
                (value) => Number.isSafeInteger(value) && value > 0,
            )
        ) {
            throw new HttpError(
                400,
                "before (an entry id), and rows or from, if given, must be positive whole numbers",
            );
        }

        return json(
            response,
            200,
            await readRoom(api, id, (room) => {
                const entries = room.entriesBefore(before, { rows, from });

                return app.policy.isOwner(user) ? entries : entries.map(sharedEntry);
            }),
        );
    }

    // The people's messages, a page at a time, for extensions' outlines (`pocket.messages`).
    if (third === "messages" && method === "GET") {
        const before = url.searchParams.get("before");
        const limit = Number(url.searchParams.get("limit") ?? 50);

        if (
            (before !== null && !(Number.isSafeInteger(Number(before)) && Number(before) > 0)) ||
            !(Number.isSafeInteger(limit) && limit > 0 && limit <= 200)
        ) {
            throw new HttpError(
                400,
                "before is an entry id, and limit a whole number from 1 to 200, if given",
            );
        }

        const page = await readRoom(api, id, (room) =>
            room.userMessages(before === null ? undefined : Number(before), limit),
        );

        if (page === null) {
            throw new HttpError(409, "That page is gone: the session's context changed.");
        }

        return json(response, 200, page);
    }

    // The whole of one waiting message, for its queue row's Show more: the view carries only its start.
    if (third === "queued" && fourth !== undefined && parts.length === 4 && method === "GET") {
        const submission = Number(fourth);

        if (!(Number.isSafeInteger(submission) && submission > 0)) {
            throw new HttpError(400, "A waiting message's id is a positive whole number");
        }

        const text = await readRoom(api, id, (room) => room.queuedFull(submission));

        if (text === undefined) {
            throw new HttpError(404, "That message no longer waits");
        }

        return json(response, 200, { text });
    }

    if (third === "upload" && method === "POST") {
        app.requireSteer(user, id);

        if (Number(request.headers["content-length"] ?? 0) > MAX_UPLOAD) {
            throw new HttpError(413, "Files can be up to 50 MB");
        }

        await app.conversation(id);
        // A remote session's machine cannot read a file stored on this one.
        app.workspace.requireLocal(id);
        const name = safeName(url.searchParams.get("name") ?? "upload");
        // Unique, and never written over: pasted images all arrive as image.png, often at once.
        const upload = await createUpload(
            app,
            id,
            `${Date.now().toString(36)}-${randomUUID()}-${name}`,
        );
        const received = createHash("sha256");
        let size = 0;
        let attachment: Attachment;
        let sha256: string;

        try {
            for await (const chunk of request) {
                size += chunk.length;

                if (size > MAX_UPLOAD) {
                    throw new HttpError(413, "Files can be up to 50 MB");
                }

                received.update(chunk);
                await upload.handle.writeFile(chunk);
            }

            sha256 = received.digest("hex");
            attachment = await upload.accept(
                user.id,
                { name, mime: uploadMime(name, request.headers["content-type"]), size },
                sha256,
            );
        } catch (error) {
            if (error instanceof HttpError || request.complete) {
                throw error;
            }

            throw new HttpError(400, "The upload stopped before it finished");
        } finally {
            await upload.close();
        }

        prepareModelImage({
            path: attachment.path,
            mime: attachment.mime,
            content: { size, sha256 },
        });

        return json(response, 200, attachment);
    }

    throw new HttpError(404, "Unknown API route");
}
