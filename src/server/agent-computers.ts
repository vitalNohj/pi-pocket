// The computers an agent may start a session on, for the person it works for: Pi's linked sessions
// (`linked-sessions.ts`, the `team` tool) and PiP's sessions (`pip.ts`, `session_start`). One list and one way to name a
// computer for both, so both ask the access policy the same questions.
import { THIS_SERVER } from "./access.ts";
import type { PocketApp } from "./app.ts";
import { UNNAMED_SERVER, type User } from "./config.ts";
import { HttpError } from "./errors.ts";
import { INVISIBLE_CLASS, quoted } from "./fence.ts";
import type { LinkedComputer } from "./host.ts";

const INVISIBLE = new RegExp(`[${INVISIBLE_CLASS}]`, "gu");

/**
 * A computer's name as an agent reads it in a list (`fence.ts` `quoted`: one line, no invisible characters, no tag),
 * without its quotes and in one case: whatever way the agent copies the name it read, it matches.
 */
const asRead = (name: string) => quoted(name, 200).slice(1, -1).toLowerCase();

/**
 * A start that names a computer it cannot go to: `unknown`, no computer of that name is the person's to start on;
 * `offline`, it is theirs and not connected. The agent's tool reads `computer` to say what to do next.
 */
export class ComputerRefusal extends HttpError {
    readonly computer: "unknown" | "offline";

    constructor(status: number, message: string, computer: "unknown" | "offline") {
        super(status, message);
        this.computer = computer;
    }
}

/** The computers `user` may start sessions on: this server first, then the linked ones in their stored order. */
export function startable(app: PocketApp, user: User): string[] {
    return [THIS_SERVER, ...app.config.runners.map((each) => each.id)].filter((id) =>
        app.policy.mayStart(user, id),
    );
}

/**
 * The computers `user` may start sessions on, for an agent to name one in a start; `own` is where a start that names
 * none goes. `audience` is everyone who reads the list (a tool result is read by all who see its session), so it says
 * of a computer only what all of them may know: its name when each of them is told of it (`AccessPolicy.lists`); its
 * system, home folder, and the person's folders there when each of them may use it, and of those folders only the ones
 * each of them holds too.
 */
export function computersFor(
    app: PocketApp,
    user: User,
    own: string,
    audience: readonly User[],
): LinkedComputer[] {
    const linked = new Map(app.runners.list(user).map((each) => [each.id, each]));

    return startable(app, user).map((id) => {
        const told = audience.every((each) => app.policy.lists(each, id));
        const used = told && audience.every((each) => app.policy.mayUse(each, id));
        const given = app.policy.givenFolders(user, id);
        const shown = (given ?? []).filter((folder) =>
            audience.every((each) => app.policy.holdsFolder(each, id, folder)),
        );
        // A linked computer names its system as pi-env's hello does; this server's is named the same way.
        const system =
            id === THIS_SERVER
                ? {
                      os:
                          process.platform === "darwin"
                              ? "macos"
                              : process.platform === "win32"
                                ? "windows"
                                : "linux",
                      // The home the app itself reads (`PocketApp.home`), as its folder picker shows it.
                      home: app.home,
                  }
                : { os: linked.get(id)?.os, home: linked.get(id)?.home };

        return {
            here: id === own,
            online: id === THIS_SERVER || linked.get(id)?.online === true,
            ...(told ? { name: app.computerTitle(id) } : {}),
            ...(used
                ? {
                      ...(system.os === undefined ? {} : { os: system.os }),
                      ...(system.home === undefined ? {} : { home: system.home }),
                      folders: given === undefined ? ("any" as const) : shown,
                      ...(given === undefined || shown.length === given.length
                          ? {}
                          : { hiddenFolders: given.length - shown.length }),
                  }
                : {}),
        };
    });
}

/**
 * The computer a start names, for `user`: one of those they may start sessions on (`startable`), by the name the list
 * of computers gives it (`computersFor`) or by its id; "This server" names this server also once it has a name of its
 * own. Not named: `own`. One refusal for a name that is no computer and for a computer that is not theirs, so a refusal
 * tells nobody that a computer exists.
 */
export function computerNamed(app: PocketApp, user: User, own: string, named: unknown): string {
    if (named === undefined || named === null) {
        return own;
    }

    if (typeof named !== "string") {
        throw new HttpError(400, "The computer must be a name.");
    }

    // The list shows a name in quotes: a name copied with them is that name.
    const wanted = named
        .trim()
        .replace(/^[“"](.*)[”"]$/su, "$1")
        .trim();

    if (wanted === "") {
        return own;
    }

    const open = startable(app, user);
    // Two computers can have names that read alike (they differ only in case, or in what a list does not show): then
    // only the exact name finds one.
    const alike = open.filter((id) => asRead(app.computerTitle(id)) === asRead(wanted));
    const found =
        open.find((id) => id === wanted || app.computerTitle(id) === wanted) ??
        (alike.length === 1 ? alike[0] : undefined) ??
        (asRead(wanted) === asRead(UNNAMED_SERVER.name) && open.includes(THIS_SERVER)
            ? THIS_SERVER
            : undefined);

    if (found === undefined) {
        throw new ComputerRefusal(
            404,
            `No computer named "${wanted.replace(INVISIBLE, "").slice(0, 80)}" is one this person can start sessions on.`,
            "unknown",
        );
    }

    return found;
}

/**
 * Refuse a start on a linked computer that is not connected, at once: nothing waits for it, and nothing goes to
 * another computer instead. Said for a start: the link's own words are for work that goes on when the computer is back.
 */
export function requireOnline(app: PocketApp, id: string): void {
    if (id !== THIS_SERVER && !app.runners.link(id).online) {
        throw new ComputerRefusal(
            409,
            `${app.computerTitle(id)} is offline, so nothing was started there. Start it on another computer, or try again when it is back.`,
            "offline",
        );
    }
}
