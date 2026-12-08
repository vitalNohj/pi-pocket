import { once } from "node:events";
import { mkdtempSync, rmSync, watch, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** libuv reports EMFILE when the Darwin sandbox denies the FSEvents stream, also after fs.watch returns. */
async function unavailable(): Promise<false | string> {
    if (process.platform !== "darwin" || !process.env.NIX_BUILD_TOP) {
        return false;
    }

    const dir = mkdtempSync(join(tmpdir(), "pocket-watch-"));

    try {
        const watcher = watch(dir);
        const change = setInterval(() => writeFileSync(join(dir, "probe"), "x"), 100);

        try {
            await once(watcher, "change", { signal: AbortSignal.timeout(5000) });
        } finally {
            clearInterval(change);
            watcher.close();
        }
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EMFILE") {
            throw error;
        }

        return "the Darwin Nix builder cannot start a directory watch";
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }

    return false;
}

export const noDirectoryWatch = await unavailable();

/**
 * Wait until the watches on `dir` hear a change, before a test makes the change it waits for. On macOS a watch starts a
 * moment after `fs.watch` returns: libuv runs every watch of the process on one FSEvents stream, which it makes anew,
 * from now on, after each watch starts or stops, so a change before that is lost to all of them. This watch hears a
 * probe written until it comes through; the stream that carries it carries the app's watches, as they started first.
 * Close what it returns only after the change was heard: closing it makes the stream anew, for a moment deaf again.
 * The probe's name starts with `_`, which the extension loader passes over.
 */
export async function watchStarted(dir: string): Promise<() => void> {
    const probe = join(dir, "_watch-probe");
    const watcher = watch(dir);
    const heard = once(watcher, "change", { signal: AbortSignal.timeout(10_000) });
    const write = setInterval(() => writeFileSync(probe, String(Date.now())), 100);

    writeFileSync(probe, "x");

    try {
        await heard;
    } catch (error) {
        watcher.close();

        throw error;
    } finally {
        clearInterval(write);
    }

    return () => {
        watcher.close();
        rmSync(probe, { force: true });
    };
}
