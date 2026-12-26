// Folders that test processes make in the temporary folder, named with their process id, and removed by a later
// process once that one is gone: a process killed before it could clean up leaves them behind. No imports from src/,
// so the test runner can use it before anything else loads.
import { lstatSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

function processIsGone(pid: number): boolean {
    try {
        process.kill(pid, 0);
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === "ESRCH";
    }

    return false;
}

/**
 * Remove the folders in `base` whose names match `pattern` (its first group is the process id), are this user's, and
 * whose process is gone. Where Node cannot tell whose a folder is, nothing is removed. Never throws: a failed sweep must
 * not stop a test from starting.
 */
export function sweepFolders(base: string, pattern: RegExp): void {
    try {
        const uid = process.getuid?.();

        if (uid === undefined) {
            return;
        }

        for (const name of readdirSync(base)) {
            const match = pattern.exec(name);

            if (match === null) {
                continue;
            }

            const pid = Number(match[1]);
            const folder = join(base, name);

            try {
                const info = lstatSync(folder);

                if (
                    info.isDirectory() &&
                    info.uid === uid &&
                    pid > 0 &&
                    pid <= 0x7fff_ffff &&
                    processIsGone(pid)
                ) {
                    rmSync(folder, { recursive: true, force: true });
                }
            } catch {
                // Another process may have removed the folder already.
            }
        }
    } catch {
        // The temporary folder could not be read: nothing to sweep.
    }
}
