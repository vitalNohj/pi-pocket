// The list of computers as an agent reads it: one line a computer, the same for Pi's `team computers` and PiP's
// `computers` tool. Pure: what is in the list, and who may read it, is decided where the list is made
// (`agent-computers.ts` `computersFor`).
import type { LinkedComputer } from "./host.ts";

/** Text from a person made one quoted line for an agent to read (`fence.ts` `quoted`). */
type Quoted = (text: string, max?: number) => string;

/** A computer's folders for the person, in words. Paths are what people typed: data, in quotes. */
function foldersOf(each: LinkedComputer, quoted: Quoted): string {
    if (each.folders === undefined) {
        return "not everyone in this session may use it, so its folders are not listed";
    }

    if (each.folders === "any") {
        return "folders: any";
    }

    const shown = each.folders.map((folder) => quoted(folder, 300));
    const hidden = each.hiddenFolders ?? 0;

    if (hidden === 0) {
        return `folders: ${shown.length === 0 ? "none" : shown.join(", ")}`;
    }

    return shown.length === 0
        ? `folders: ${String(hidden)}, not listed: not everyone in this session holds them`
        : `folders: ${shown.join(", ")}, and ${String(hidden)} more that not everyone in this session holds`;
}

/**
 * One line for each computer that has a name in `found`, and one line that counts the ones without (not everyone who
 * reads the list may know of those). `here` says which computer a start goes to when it names none.
 */
export function computerLines(
    found: readonly LinkedComputer[],
    quoted: Quoted,
    here: string,
): string[] {
    const named = found.filter((each) => each.name !== undefined);
    const unnamed = found.length - named.length;

    return [
        ...named.map((each) =>
            [
                quoted(each.name!),
                each.here ? here : undefined,
                each.online ? "online" : "offline",
                each.os,
                each.home === undefined ? undefined : `home ${quoted(each.home, 300)}`,
                foldersOf(each, quoted),
            ]
                .filter((part) => part !== undefined)
                .join(" · "),
        ),
        ...(unnamed === 0
            ? []
            : [
                  `… and ${String(unnamed)} more that not everyone in this session may know of: the person can name ${unnamed === 1 ? "it" : "one"}.`,
              ]),
    ];
}
