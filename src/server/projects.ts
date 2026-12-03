/**
 * The projects on one computer, for the Access sheet's grid (`web/sheets/access-grid.js`): the git repositories its
 * sessions work in, each with the worktree folders those sessions use, and how Pi trusts each of those folders. Only for
 * who is in charge of that computer, who decides trust there; anyone else learns nothing of them (404).
 *
 * A project is found as the Memory sheet finds it (`memory.ts` `Memory.project`): its cache, and on a runner its git
 * there. A folder in no repository is in no project.
 *
 * Pi's trust is for a folder, a project or not. So the grid's other folder rows are told theirs too (`foldersWithTrust`),
 * each only when there is something to say or to decide there.
 */

import { inFolder } from "./access.ts";
import { mapLimit } from "./gallery/reach.ts";
import type { FolderTrust, SkillSources } from "./skills.ts";

/** How many folders are looked up at once: git runs once a folder, here or on a runner. */
const LOOKUPS_AT_ONCE = 4;

/** One project on a computer, as the Access sheet shows it. */
export type ProjectView = {
    /** Its repository's top folder there: a worktree counts for its main checkout. */
    root: string;
    name: string;
    /** Its folders the sessions there work in, the root's own first when one does. */
    folders: string[];
    /**
     * How Pi trusts its folders: `root` first, then each folder outside `root` (a worktree Pi Pocket keeps in its data
     * folder), then each folder inside `root` that has a decision of its own which one of `folders` goes by (someone
     * answered for a session in it): the root's decision does not reach those. Absent when the decisions cannot be read.
     */
    trust?: FolderTrust[];
};

/** How Pi trusts one folder that has a row in the grid: `folder` as the row names it, `trust` as the trust store does. */
export type FolderView = { folder: string; trust: FolderTrust };

export type ProjectsView = {
    /** Pi's `defaultProjectTrust` setting, which decides for a folder with no decision. */
    defaultProjectTrust: SkillSources["defaultProjectTrust"];
    projects: ProjectView[];
    /** The folders with a row in the grid that have a trust control of their own (`foldersWithTrust`). */
    folders: FolderView[];
};

/**
 * Of `folders` (the ones with a row in the grid: the home folder, the folders given, the folders of the sessions), those
 * whose row has a trust control, by path:
 * - one a decision holds for that no row above it says: saved for the folder itself, or for a folder above it with no
 *   row between the two (the row then says "through" that folder). A folder under a row the same decision holds for
 *   says nothing: that row says it once, for every folder in it.
 * - one nobody decided about whose own skills or model defaults wait for a decision (`waits`, asked only then), with
 *   no row above it that waits too: an answer on that row covers it.
 *
 * `trustOf` reads a folder's trust (undefined: unreadable, and the folder is left out). At most `LOOKUPS_AT_ONCE`
 * folders are asked at once: on a runner, `waits` reads the folder there.
 */
export async function foldersWithTrust(
    folders: readonly string[],
    trustOf: (folder: string) => FolderTrust | undefined,
    waits: (folder: string) => Promise<boolean>,
): Promise<FolderView[]> {
    const read = [...new Set(folders)].flatMap((folder) => {
        const trust = trustOf(folder);

        return trust === undefined ? [] : [{ folder, trust }];
    });
    const waiting = await mapLimit(read, LOOKUPS_AT_ONCE, async (each) =>
        each.trust.saved === null ? waits(each.folder).catch(() => false) : false,
    );
    /** Whether row `other` is above row `each`. */
    const above = (other: FolderView, each: FolderView): boolean =>
        other.trust.folder !== each.trust.folder && inFolder(each.trust.folder, other.trust.folder);

    return read
        .filter((each, index) => {
            const { saved } = each.trust;

            return saved === null
                ? waiting[index] === true &&
                      !read.some((other, at) => waiting[at] === true && above(other, each))
                : // A row above this one, at or under the folder the decision is saved for, says the decision.
                  !read.some(
                      (other) => above(other, each) && inFolder(other.trust.folder, saved.path),
                  );
        })
        .sort((a, b) => a.folder.localeCompare(b.folder));
}

/** A session there, as far as its project goes: its folder (a worktree's own folder for a session in one). */
export type ProjectSession = { id: number; cwd: string };

/**
 * The projects of `sessions` (on one computer, not archived): `projectOf` finds a folder's (a cached lookup), `trustOf`
 * reads a folder's trust (undefined: unreadable). At most `LOOKUPS_AT_ONCE` lookups run at once.
 */
export async function projectsOf(
    sessions: readonly ProjectSession[],
    projectOf: (session: ProjectSession) => Promise<{ root?: string; name: string } | undefined>,
    trustOf: (folder: string) => FolderTrust | undefined,
): Promise<ProjectView[]> {
    // One lookup for each folder: the first session working there stands for the others.
    const byFolder = new Map<string, ProjectSession>();

    for (const session of sessions) {
        if (!byFolder.has(session.cwd)) {
            byFolder.set(session.cwd, session);
        }
    }

    const found = await mapLimit([...byFolder], LOOKUPS_AT_ONCE, async ([folder, session]) => ({
        folder,
        project: await projectOf(session).catch(() => undefined),
    }));
    const projects = new Map<string, { name: string; folders: Set<string> }>();

    for (const { folder, project } of found) {
        if (project?.root === undefined) {
            continue;
        }

        const entry = projects.get(project.root) ?? { name: project.name, folders: new Set() };

        entry.folders.add(folder);
        projects.set(project.root, entry);
    }

    return [...projects]
        .map(([root, { name, folders }]) => {
            const sorted = [...folders].sort((a, b) => a.localeCompare(b));
            const outside = sorted.filter((folder) => !inFolder(folder, root));
            // A decision saved for a folder inside the root is what holds for the sessions under it, whatever the root's
            // says: the project's row must show it, and its choice must reach it.
            const inside = new Set<string>();

            for (const folder of sorted) {
                const saved = outside.includes(folder) ? null : trustOf(folder)?.saved;

                if (saved != null && saved.path !== root && inFolder(saved.path, root)) {
                    inside.add(saved.path);
                }
            }

            const trust = [root, ...outside, ...[...inside].sort((a, b) => a.localeCompare(b))].map(
                trustOf,
            );

            return {
                root,
                name,
                folders: sorted,
                ...(trust.every((each) => each !== undefined) ? { trust } : {}),
            };
        })
        .sort((a, b) => a.name.localeCompare(b.name) || a.root.localeCompare(b.root));
}
