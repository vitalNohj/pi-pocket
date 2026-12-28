// Work an agent starts apart from its session, for the person it works for: a subagent on another computer, or in
// another folder (`extensions/subagents.ts`, `computer` and `folder` of spawn), a linked session on another computer
// (`extensions/agent-teams.ts`, `computer` and `folder` of start; `linked-sessions.ts`), and a session PiP starts on
// another computer (`extensions/pip.ts`, `computer` of session_start; `pip.ts`). One place decides which
// computer a name means, whose rights the work has there, and what an agent is told of a computer. The rules are those
// of a new session by that person on that computer (`access.ts`): an agent gets no more than they have.
import { randomUUID } from "node:crypto";
import { statfs } from "node:fs/promises";
import { availableParallelism, freemem, loadavg } from "node:os";
import type { AgentState, ConversationId } from "@earendil-works/pi-durable";
import { THIS_SERVER } from "./access.ts";
import type { PocketApp } from "./app.ts";
import { UNNAMED_SERVER, type User } from "./config.ts";
import type { SubagentPlace } from "./docs.ts";
import { HttpError } from "./errors.ts";
import { INVISIBLE_CLASS } from "./fence.ts";
import { REMOTE_SUBAGENT_WITHOUT } from "./runners.ts";

/**
 * The switch of a session, for its subagents: its top conversation selects this extension (`extensions/subagents.ts`),
 * which adds `computer` and `folder` to the subagent tool. Only a person switches it on (`commands.ts`
 * `otherComputers`); no session has it by default, and no subagent ever does.
 */
export const OTHER_COMPUTERS_EXTENSION = "pocket-other-computers";
/**
 * The same switch, for its linked sessions: this extension (`extensions/agent-teams.ts`) adds `computer`, `folder`, and
 * the `computers` action to the team tool. Each module owns its own words; the harness skips the name of a module that
 * is off.
 */
export const OTHER_COMPUTERS_TEAM_EXTENSION = "pocket-other-computers-team";
/** What the one switch selects: on, a session has all of these; off, none. */
export const OTHER_COMPUTERS_EXTENSIONS: readonly string[] = [
    OTHER_COMPUTERS_EXTENSION,
    OTHER_COMPUTERS_TEAM_EXTENSION,
];

/**
 * A conversation's extension selection (`AgentState.extensions`) with the switch on or off, and nothing else of it
 * changed. A session on a linked computer has a list, which ends with the switch (`PocketApp` `#remoteListOf`); any
 * other session edits the default selection.
 */
export function switched(
    extensions: AgentState["extensions"],
    on: boolean,
): AgentState["extensions"] {
    const without = (names: readonly string[]) =>
        names.filter((name) => !OTHER_COMPUTERS_EXTENSIONS.includes(name));

    if (Array.isArray(extensions)) {
        return on ? [...without(extensions), ...OTHER_COMPUTERS_EXTENSIONS] : without(extensions);
    }

    const add = on
        ? [...without(extensions?.add ?? []), ...OTHER_COMPUTERS_EXTENSIONS]
        : without(extensions?.add ?? []);
    const { add: _was, ...rest } = extensions ?? {};
    const next = { ...rest, ...(add.length === 0 ? {} : { add }) };

    return Object.keys(next).length === 0 ? undefined : next;
}

const INVISIBLE = new RegExp(`[${INVISIBLE_CLASS}]`, "gu");

/** Text people typed (a computer's name, a path), on one line and without what cannot be seen. */
const plain = (text: string) => text.replace(INVISIBLE, "").replace(/\s+/gu, " ").trim();

/**
 * A start that names a computer it cannot go to: no computer of that name is the person's, it is not connected, or the
 * session is a sandbox. Its words say all there is: a tool adds no advice to them, and the agent decides from its list.
 */
export class ComputerRefusal extends HttpError {
    readonly computer = true;
}

/** One refusal for a name that is no computer and for a computer that is not theirs: it tells nobody that one exists. */
export const noComputer = (named: string) =>
    new ComputerRefusal(404, `No computer named "${plain(named).slice(0, 80)}".`);

/** Refuse a sandbox session's work on another computer: a sandbox keeps its work inside itself. */
export const noSandbox = () =>
    new ComputerRefusal(403, "A sandbox session cannot start work on another computer.");

/** Refuse work on a linked computer that is not connected, at once: nothing waits for it, and nothing goes elsewhere. */
export function requireOnline(app: PocketApp, computer: string): void {
    if (computer !== THIS_SERVER && !app.runners.link(computer).online) {
        throw new ComputerRefusal(
            409,
            `${plain(app.computerTitle(computer))} is offline. Nothing was started.`,
        );
    }
}

/** A subagent's place, checked and ready to save: what `placeFor` gives a spawn. */
export type Placed = {
    place: SubagentPlace;
    /** Its folder there, as a real path. */
    cwd: string;
    /**
     * The extensions it runs with: a list of names on a linked computer; "defaults", this server's own, when its
     * session runs on a linked one. Absent: the rule of its session's computer, as for any subagent.
     */
    extensions?: readonly string[] | "defaults";
    /** Refuse where the spawn is saved, when a right was taken back while an approval waited. */
    check: () => void;
};

/** The computers `user` may start sessions on: this server first, then the linked ones in their stored order. */
export function startable(app: PocketApp, user: Pick<User, "id">): string[] {
    return [THIS_SERVER, ...app.config.runners.map((each) => each.id)].filter((id) =>
        app.policy.mayStart(user, id),
    );
}

/**
 * The computer `named` means, for `user`: one of those they may start sessions on, by its name as it stands in a list,
 * or by its id. "This server" names this server also once it has a name of its own.
 */
export function computerNamed(app: PocketApp, user: Pick<User, "id">, named: string): string {
    const open = startable(app, user);
    const fold = (text: string) => plain(text).toLowerCase();

    if (open.includes(named)) {
        return named;
    }

    // Prefer an exact title over a folded one, but never pick the first of several matches.
    const exact = open.filter((id) => app.computerTitle(id) === named);
    const alike =
        exact.length > 0 ? exact : open.filter((id) => fold(app.computerTitle(id)) === fold(named));
    const found =
        alike.length === 1
            ? alike[0]
            : alike.length === 0 &&
                fold(named) === fold(UNNAMED_SERVER.name) &&
                open.includes(THIS_SERVER)
              ? THIS_SERVER
              : undefined;

    if (found === undefined) {
        throw noComputer(named);
    }

    return found;
}

/**
 * The computer work an agent starts for `user` goes to: the one `named` means for them (`computerNamed`), or `own`, the
 * computer of the session it comes from, when none is named. The one order of the checks for each such start (a
 * subagent, a linked session, a session PiP starts) on another computer: a name that is none of theirs, then a sandbox
 * (`sandboxed`), which keeps its work inside itself, then a computer that is not connected. Then each asks for the
 * folder there and its approval as a new session of theirs there would (`PocketApp.approveStart`).
 */
export function startTarget(
    app: PocketApp,
    user: Pick<User, "id">,
    own: string,
    named: string | undefined,
    sandboxed: () => boolean,
): string {
    const target = named === undefined ? own : computerNamed(app, user, named);

    if (target !== own) {
        if (sandboxed()) {
            throw noSandbox();
        }

        requireOnline(app, target);
    }

    return target;
}

/**
 * Where the subagent that conversation `source` spawns runs, when the spawn names a computer or a folder; undefined
 * when it names neither, or names its session's own, and it runs as every subagent does. `requester` is the person Pi
 * works for there. With the session's switch off (`PocketApp.otherComputers`) the tool has neither parameter: a
 * computer named anyway is no computer, and a folder is not read.
 *
 * It asks what a new session of theirs there would ask: the computer is one they may start on and is connected, the
 * folder is one given to them, and whoever is not in charge of the computer gives their code or gets the Allow of who
 * is (`signal`, Stop, ends that wait). The session's starter needs the same rights: the work is saved in their session.
 */
export async function placeFor(
    app: PocketApp,
    source: ConversationId,
    requester: string | undefined,
    request: { computer?: unknown; folder?: unknown },
    signal?: AbortSignal,
): Promise<Placed | undefined> {
    const text = (value: unknown) =>
        typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
    const named = text(request.computer);
    const folder = text(request.folder);

    if (named === undefined && folder === undefined) {
        return undefined;
    }

    if (!app.otherComputers(source)) {
        if (named !== undefined) {
            throw noComputer(named);
        }

        return undefined;
    }

    const user = requester === undefined ? undefined : app.config.userById(requester);

    if (user === undefined) {
        throw new HttpError(403, "A subagent needs someone who can steer here.");
    }

    const own = app.runnerOf(source) ?? THIS_SERVER;
    const sandboxed = () => app.isIsolatedConversation(source);
    const target = startTarget(app, user, own, named, sandboxed);

    if (target === own) {
        if (folder === undefined) {
            return undefined;
        }

        // A sandbox keeps its work inside itself: a folder outside it is on the computer, not in the sandbox.
        if (sandboxed()) {
            throw noSandbox();
        }

        // Its folder is read there.
        requireOnline(app, target);
    }

    // No folder named on another computer: where a new session starts there.
    const cwd =
        target === THIS_SERVER
            ? await app.workspace.checkDirectory(folder ?? app.defaultCwd)
            : await app.runners.checkFolder(target, folder ?? "~");

    if (target === own && cwd === app.cwdOf(source)) {
        return undefined;
    }

    const approved = await app.approveStart(user, cwd, signal, target);
    const starter = app.starterOf(source);

    const check = () => {
        approved.check();

        if (starter !== user.id && !app.policy.mayWorkIn({ id: starter }, target, cwd)) {
            // Their session cannot hold work there: said as the person's own refusal would be.
            if (named !== undefined) {
                throw noComputer(named);
            }

            app.policy.requireFolder({ id: starter }, target, cwd);
        }
    };

    check();

    return {
        place: {
            computer: target,
            ...(target === THIS_SERVER ? {} : { permission: randomUUID() }),
        },
        cwd,
        ...(target !== THIS_SERVER
            ? { extensions: placedExtensions(app) }
            : own !== THIS_SERVER
              ? { extensions: "defaults" as const }
              : {}),
        check,
    };
}

/** What a subagent on a linked computer runs with: that computer's list, less what no subagent there has. */
export function placedExtensions(app: PocketApp): string[] {
    return app.remoteExtensions().filter((name) => !REMOTE_SUBAGENT_WITHOUT.includes(name));
}

/**
 * Refuse work of a placed subagent, at each use of its computer: it runs there only while the session's starter, and
 * the person it works for now, may each still work in its folder on that computer. A session shared with someone who
 * was never chosen for that computer gives them nothing there, whether they write to the subagent or to its session.
 */
export function requirePlaced(
    app: PocketApp,
    conversation: ConversationId,
    place: SubagentPlace,
    folder: string,
): void {
    const starter = app.starterOf(conversation);
    const requester = app.attribution.requesterOf(conversation);

    app.requireRun(
        place.computer,
        [...new Set([starter, ...(requester === undefined ? [] : [requester])])],
        folder,
    );
}

/** This server's system, in the word a linked computer's has (`runners.ts`). */
const OWN_SYSTEM =
    process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux";

/**
 * The `Computers:` line of conversation `id`'s system prompt: the names and systems of the computers its session's
 * starter may start sessions on, with "this one" at the session's own. While the switch is off, a regular session
 * that could use it gets one line about the switch instead. PiP and subagents get neither here.
 *
 * It holds nothing that changes often (connected or not, load): each change would rewrite the prompt cache. For the
 * same reason it is the starter's list, not that of whoever sent the last message; a start still asks the rights of
 * the person Pi works for then (`computerNamed`). Everyone who sees the session can read its prompt's effects, so a
 * computer is there only when each of them is told of it, and its system only when each of them may use it
 * (`computerLines` has the same rule). Nothing says what was left out.
 */
export function computersLine(app: PocketApp, id: ConversationId): string | undefined {
    const meta = app.sessionMeta(id);

    if (meta === undefined || meta.pip !== undefined) {
        return undefined;
    }

    const starter = app.config.userById(app.policy.starter(meta));

    if (starter === undefined) {
        return undefined;
    }

    const audience = app.config.users.filter((each) => app.canSee(each, id));

    if (app.otherComputers(id)) {
        return lineOf(app, starter, app.runnerOf(id) ?? THIS_SERVER, audience);
    }

    if (
        meta.linkedFrom !== undefined ||
        !app.policy.mayStartThere(starter, String(id)) ||
        !app.loader.extensionNames().some((name) => OTHER_COMPUTERS_EXTENSIONS.includes(name)) ||
        shownComputers(app, starter, audience).length < 2
    ) {
        return undefined;
    }

    return "Pi Pocket cannot start subagents or linked teammates on another computer from this session. If asked to start one there, say it is unavailable; do not start it here instead. This setting does not change the normal shell or approval rules for SSH.";
}

function shownComputers(app: PocketApp, user: User, audience: readonly Pick<User, "id">[]) {
    return startable(app, user).filter((id) => audience.every((who) => app.policy.lists(who, id)));
}

/** The `Computers:` line for `user`, whose work starts on `own` when it names no computer; `audience` reads it. */
export function lineOf(
    app: PocketApp,
    user: User,
    own: string,
    audience: readonly Pick<User, "id">[],
): string | undefined {
    const shown = shownComputers(app, user, audience);

    if (shown.length < 2) {
        return undefined;
    }

    const linked = new Map(app.runners.list(user).map((each) => [each.id, each]));

    return `Computers: ${shown
        .map((each) => {
            const system = !audience.every((who) => app.policy.mayUse(who, each))
                ? undefined
                : each === THIS_SERVER
                  ? OWN_SYSTEM
                  : linked.get(each)?.os;
            const notes = [
                ...(system === undefined ? [] : [plain(system)]),
                ...(each === own ? ["this one"] : []),
            ];

            return `${plain(app.computerTitle(each))}${notes.length === 0 ? "" : ` (${notes.join(", ")})`}`;
        })
        .join(", ")}`;
}

const GB = 1024 ** 3;
/** Free space in a line: whole gigabytes, and one decimal under ten. */
const gigabytes = (bytes: number) =>
    bytes / GB >= 10 ? String(Math.round(bytes / GB)) : (bytes / GB).toFixed(1);

/** This server's load, memory, and disk, as a linked computer reports its own (`runners.ts` `stats`). */
async function ownStats(app: PocketApp) {
    const disk = await statfs(app.home).then(
        (found) => found.bavail * found.bsize,
        () => undefined,
    );

    return {
        // Windows has no load.
        ...(process.platform === "win32" ? {} : { load: loadavg()[0] }),
        cores: availableParallelism(),
        memoryFree: freemem(),
        ...(disk === undefined ? {} : { diskFree: disk }),
    };
}

/**
 * One line per computer the person Pi works for in `source` may start sessions on, for the end of the subagent tool's
 * status: its name, whether it is connected, its system, how many sessions work there now, its load, free memory and
 * disk, its home folder, and their folders there when they have only some. Nothing when the session's switch is off, or
 * when they have one computer.
 *
 * A tool result is read by everyone who sees its session, so a line says of a computer only what all of them may know:
 * it is there when each of them is told of that computer (`AccessPolicy.lists`); what the computer is, and their
 * folders, when each of them may use it, and of those folders only the ones each of them holds too. Nothing says what
 * was left out.
 */
export async function computerLines(app: PocketApp, source: ConversationId): Promise<string[]> {
    if (!app.otherComputers(source)) {
        return [];
    }

    const requester = app.attribution.requesterOf(source);
    const user = requester === undefined ? undefined : app.config.userById(requester);

    if (user === undefined) {
        return [];
    }

    return linesOf(
        app,
        user,
        app.runnerOf(source) ?? THIS_SERVER,
        app.config.users.filter((each) => app.canSee(each, source)),
    );
}

/**
 * The computer lines for `user`, whose work starts on `own` when it names no computer; `audience` reads them
 * (`computerLines` has the rule of what a line says). Nothing when they have one computer.
 */
export async function linesOf(
    app: PocketApp,
    user: User,
    own: string,
    audience: readonly Pick<User, "id">[],
): Promise<string[]> {
    const open = startable(app, user);

    if (open.length < 2) {
        return [];
    }

    const linked = new Map(app.runners.list(user).map((each) => [each.id, each]));
    const working = app.workingOn();
    const shown = open.filter((id) => audience.every((each) => app.policy.lists(each, id)));
    const online = (id: string) => id === THIS_SERVER || linked.get(id)?.online === true;
    const used = (id: string) => audience.every((each) => app.policy.mayUse(each, id));
    // Asked of all at once: a computer that does not answer costs its own two seconds, not the next one's.
    const stats = await Promise.all(
        shown.map((id) =>
            !used(id) || !online(id)
                ? undefined
                : id === THIS_SERVER
                  ? ownStats(app)
                  : app.runners
                        .link(id)
                        .stats()
                        .catch(() => undefined),
        ),
    );

    return shown.map((id, index) => {
        const parts = [plain(app.computerTitle(id))];

        if (id === own) {
            parts.push("this one");
        }

        parts.push(online(id) ? "online" : "offline");

        if (!used(id)) {
            return parts.join(" · ");
        }

        const os = id === THIS_SERVER ? OWN_SYSTEM : linked.get(id)?.os;
        const home = id === THIS_SERVER ? app.home : linked.get(id)?.home;
        const found = stats[index];
        const given = app.policy.givenFolders(user, id);
        const folders = (given ?? []).filter((folder) =>
            audience.every((each) => app.policy.holdsFolder(each, id, folder)),
        );

        if (os !== undefined) {
            parts.push(os);
        }

        if (online(id)) {
            parts.push(`${String(working.get(id) ?? 0)} working`);
        }

        if (found !== undefined) {
            if (found.load !== undefined) {
                parts.push(`load ${found.load.toFixed(1)} of ${String(found.cores)}`);
            }

            parts.push(`${gigabytes(found.memoryFree)} GB memory free`);

            if (found.diskFree !== undefined) {
                parts.push(`${gigabytes(found.diskFree)} GB disk free`);
            }
        }

        if (home !== undefined) {
            parts.push(`home ${plain(home)}`);
        }

        if (folders.length > 0) {
            parts.push(`folders ${folders.map(plain).join(", ")}`);
        }

        return parts.join(" · ");
    });
}
