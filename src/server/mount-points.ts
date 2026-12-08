import { readFileSync, realpathSync } from "node:fs";

/** A separate Linux mount, including a bind mount or a volume from the same device as its parent. */
export function listedMountPoint(mounts: string, path: string): boolean {
    return mounts.split("\n").some((line) => {
        const mount = line
            .split(" ")[4]
            ?.replace(/\\([0-7]{3})/g, (_match, octal: string) =>
                String.fromCharCode(Number.parseInt(octal, 8)),
            );

        return mount === path;
    });
}

/** Check the exact path, never a symlink to another mount. */
export function isMountPoint(path: string): boolean {
    if (process.platform !== "linux") {
        return false;
    }

    try {
        return (
            realpathSync(path) === path &&
            listedMountPoint(readFileSync("/proc/self/mountinfo", "utf8"), path)
        );
    } catch {
        return false;
    }
}
