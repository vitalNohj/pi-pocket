/** The DevTools protocol over a pipe, and the Chromium process at the other end of it. */
import { type ChildProcess, spawn } from "node:child_process";
import {
    accessSync,
    constants,
    lstatSync,
    mkdirSync,
    readdirSync,
    readlinkSync,
    rmSync,
    statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { brandName } from "./identity.ts";

export class BrowserError extends Error {}

/** A DevTools protocol message: untyped JSON, read field by field where it arrives. */
export type Json = any;
type EventListener = (method: string, params: Json) => void;

/** Messages are JSON, each ended by a NUL byte: Chromium reads from fd 3 and writes to fd 4. */
export class Connection {
    readonly #out: Writable;
    #parts: string[] = [];
    #next = 0;
    readonly #pending = new Map<
        number,
        { resolve: (value: Json) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }
    >();
    readonly #sessions = new Map<string, EventListener>();
    #closed: string | undefined;
    /** Events without a session: the browser's own, such as targets appearing. */
    onEvent: EventListener | undefined;
    onClose: (() => void) | undefined;

    constructor(out: Writable, input: Readable) {
        this.#out = out;
        input.setEncoding("utf8");
        input.on("data", (chunk: string) => this.#receive(chunk));
        input.on("close", () => this.close("The browser closed."));
        input.on("error", () => this.close("The browser closed."));
        out.on("error", () => this.close("The browser closed."));
    }

    get closed(): boolean {
        return this.#closed !== undefined;
    }

    #receive(chunk: string): void {
        let start = 0;
        let end = chunk.indexOf("\0");

        while (end !== -1) {
            this.#parts.push(chunk.slice(start, end));
            const text = this.#parts.join("");

            this.#parts = [];
            this.#dispatch(text);
            start = end + 1;
            end = chunk.indexOf("\0", start);
        }

        if (start < chunk.length) {
            this.#parts.push(chunk.slice(start));
        }
    }

    #dispatch(text: string): void {
        let message: Json;

        try {
            message = JSON.parse(text);
        } catch {
            return;
        }

        if (typeof message.id === "number") {
            const pending = this.#pending.get(message.id);

            if (pending === undefined) {
                return;
            }

            this.#pending.delete(message.id);
            clearTimeout(pending.timer);

            if (message.error !== undefined) {
                pending.reject(new BrowserError(String(message.error.message ?? message.error)));
            } else {
                pending.resolve(message.result ?? {});
            }

            return;
        }

        if (typeof message.method !== "string") {
            return;
        }

        try {
            if (typeof message.sessionId === "string") {
                this.#sessions.get(message.sessionId)?.(message.method, message.params ?? {});
            } else {
                this.onEvent?.(message.method, message.params ?? {});
            }
        } catch {
            // A listener's mistake must not stop the connection.
        }
    }

    send(
        method: string,
        params: Record<string, unknown> = {},
        sessionId?: string,
        timeoutMs = 30_000,
    ): Promise<Json> {
        if (this.#closed !== undefined) {
            return Promise.reject(new BrowserError(this.#closed));
        }

        const id = ++this.#next;

        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.#pending.delete(id);
                reject(new BrowserError(`The browser did not answer ${method} in time.`));
            }, timeoutMs);

            timer.unref();
            this.#pending.set(id, { resolve, reject, timer });
            this.#out.write(
                `${JSON.stringify(sessionId === undefined ? { id, method, params } : { id, method, params, sessionId })}\0`,
            );
        });
    }

    listen(sessionId: string, listener: EventListener): void {
        this.#sessions.set(sessionId, listener);
    }

    unlisten(sessionId: string): void {
        this.#sessions.delete(sessionId);
    }

    close(reason: string): void {
        if (this.#closed !== undefined) {
            return;
        }

        this.#closed = reason;

        for (const pending of this.#pending.values()) {
            clearTimeout(pending.timer);
            pending.reject(new BrowserError(reason));
        }

        this.#pending.clear();
        this.#sessions.clear();
        this.onClose?.();
    }
}

const LAUNCH_ARGS = [
    "--headless=new",
    "--remote-debugging-pipe",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-default-apps",
    "--disable-extensions",
    "--disable-sync",
    "--disable-features=Translate,MediaRouter,OptimizationHints,AutofillServerCommunication",
    // Pages keep running while nobody watches: Pi tests them in the background.
    "--disable-background-timer-throttling",
    "--disable-backgrounding-occluded-windows",
    "--disable-renderer-backgrounding",
    "--mute-audio",
    "--password-store=basic",
    "--use-mock-keychain",
    "--force-color-profile=srgb",
];

// Unix socket path limits in bytes, not including the terminating NUL.
const SOCKET_PATH_LIMIT = { darwin: 103, other: 107 };
// The suffix Chromium adds to its temporary folder to get the singleton socket path.
const SINGLETON_SOCKET_TAIL = "/org.chromium.Chromium.XXXXXX/SingletonSocket".length;

function usableTmpdir(folder: string): boolean {
    try {
        accessSync(folder, constants.W_OK | constants.X_OK);

        return statSync(folder).isDirectory();
    } catch {
        return false;
    }
}

/**
 * The temporary folder to give the browser in place of `tmp`, or undefined to leave it be. Chromium makes its singleton
 * socket in a folder of its own under the temporary folder, and aborts as it starts when that path does not fit a Unix
 * socket address: on Linux, a temporary folder of 63 characters or more. `/tmp` then, when this process can use it.
 */
export function browserTmpdir(
    tmp: string,
    platform: NodeJS.Platform = process.platform,
    usable: (folder: string) => boolean = usableTmpdir,
): string | undefined {
    if (platform === "win32") {
        return undefined;
    }

    const limit = platform === "darwin" ? SOCKET_PATH_LIMIT.darwin : SOCKET_PATH_LIMIT.other;

    return Buffer.byteLength(tmp) + SINGLETON_SOCKET_TAIL > limit && usable("/tmp")
        ? "/tmp"
        : undefined;
}

function singletonFolder(profile: string): string | undefined {
    try {
        const socket = readlinkSync(join(profile, "SingletonSocket"));
        const target = isAbsolute(socket) ? socket : `${profile}/${socket}`;

        // A trailing slash would make lstat follow a link in the last path component.
        return dirname(target).replace(/\/+$/, "");
    } catch {
        return undefined;
    }
}

/** Chromium can leave its singleton socket folder behind after a signal. */
function removeSingletonFolder(folder: string | undefined): void {
    try {
        const uid = process.getuid?.();

        if (
            folder === undefined ||
            uid === undefined ||
            !/^org\.chromium\.Chromium\.[A-Za-z0-9]{6}$/.test(basename(folder))
        ) {
            return;
        }

        const info = lstatSync(folder);

        if (!info.isDirectory() || info.uid !== uid) {
            return;
        }

        if (readdirSync(folder).every((name) => name.startsWith("Singleton"))) {
            rmSync(folder, { recursive: true, force: true });
        }
    } catch {
        // The browser may already have removed the folder. Cleanup must not fail the session.
    }
}

/** One Chromium process. It exits on its own when the pipe closes, so a crashed server leaves none behind. */
export class Chromium {
    readonly connection: Connection;
    readonly #child: ChildProcess;
    readonly exited: Promise<void>;
    userAgent = "";
    /** The browser's name and full version, for its client hints. */
    brand = "Chromium";
    version = "";

    private constructor(child: ChildProcess, connection: Connection) {
        this.#child = child;
        this.connection = connection;
        this.exited = new Promise((done) => {
            if (child.exitCode !== null || child.signalCode !== null) {
                done();
            } else {
                child.once("exit", () => done());
            }
        });
    }

    static async launch(
        executable: string,
        profile: string,
        extra: readonly string[],
    ): Promise<Chromium> {
        mkdirSync(profile, { recursive: true, mode: 0o700 });
        const short = browserTmpdir(tmpdir());
        const child = spawn(
            executable,
            [...LAUNCH_ARGS, `--user-data-dir=${profile}`, ...extra, "about:blank"],
            {
                stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"],
                // Chromium needs a short path for its singleton socket. Override TMPDIR only for
                // the browser so the server and other processes keep their own temporary folders.
                ...(short === undefined ? {} : { env: { ...process.env, TMPDIR: short } }),
            },
        );
        let stderr = "";
        /** The browser's own word on why it gave up: a stack trace follows it, and would push it out of the last lines. */
        let fatal: string | undefined;
        let unfinished = "";
        let socketFolder: string | undefined;

        // Run before callers waiting for exited can remove the profile.
        child.once("exit", () => removeSingletonFolder(socketFolder ?? singletonFolder(profile)));
        child.stderr?.setEncoding("utf8");
        child.stderr?.on("data", (chunk: string) => {
            stderr = (stderr + chunk).slice(-4000);

            if (fatal === undefined) {
                const lines = (unfinished + chunk).split("\n");

                // The last part has no line end yet: the next chunk finishes it. Bounded, should no line end come.
                unfinished = lines.pop()!.slice(-2000);
                fatal = lines
                    .find((line) => line.includes(":FATAL:"))
                    ?.trim()
                    .slice(0, 1000);
            }
        });

        const earlyExit = (code: number | null, signal: NodeJS.Signals | null): string => {
            const why =
                fatal ??
                (unfinished.includes(":FATAL:")
                    ? unfinished.trim().slice(0, 1000)
                    : stderr.trim().split("\n").slice(-6).join("\n"));

            return `The browser exited as it started (${signal ?? `code ${code}`}).${why === "" ? "" : `\n${why}`}`;
        };

        const failed = new Promise<never>((_, reject) => {
            // Every error: one after the start (a failed kill) would otherwise be unhandled and stop the server.
            child.on("error", (error) =>
                reject(new BrowserError(`Could not start ${executable}: ${error.message}`)),
            );
            child.once("exit", (code, signal) => reject(new BrowserError(earlyExit(code, signal))));
        });

        failed.catch(() => {});

        if (child.stdio[3] == null || child.stdio[4] == null) {
            child.kill("SIGKILL");

            throw new BrowserError(`Could not start ${executable}.`);
        }

        const connection = new Connection(child.stdio[3] as Writable, child.stdio[4] as Readable);
        const chromium = new Chromium(child, connection);

        child.once("exit", () => {
            connection.close("The browser stopped.");

            // A process the browser started can outlive it and hold its pipes open. They are of no use now: left
            // open, each would cost the server a descriptor, and would keep a process that is done from ending.
            for (const stream of child.stdio) {
                stream?.destroy();
            }
        });

        try {
            const version = await Promise.race([
                connection.send("Browser.getVersion", {}, undefined, 20_000),
                failed,
            ]);

            // The browser is up, and the link may be gone by the time it exits.
            socketFolder = singletonFolder(profile);
            chromium.userAgent = String(version.userAgent ?? "").replace(
                "HeadlessChrome/",
                "Chrome/",
            );
            chromium.brand = brandName(String(version.product ?? ""), executable);
            chromium.version = /\/([\d.]+)/.exec(String(version.product ?? ""))?.[1] ?? "";
            await connection.send("Target.setDiscoverTargets", { discover: true });
        } catch (error) {
            // Its pipe closed before this stops it: the browser went by itself. The pipe closes before the exit event, so
            // the error caught here is then only "The browser closed.", and what it said as it went is the reason.
            const gone = connection.closed;

            chromium.kill();

            // A failed spawn has no pid or exit event. Otherwise let cleanup read the profile before callers remove it.
            if (child.pid !== undefined) {
                await chromium.exited;

                if (gone) {
                    throw new BrowserError(earlyExit(child.exitCode, child.signalCode));
                }
            }

            throw error;
        }

        return chromium;
    }

    kill(): void {
        this.connection.close("The browser stopped.");

        // A helper process can hold the other ends open after the browser exits, which would keep this process alive.
        for (const pipe of this.#child.stdio) {
            pipe?.destroy();
        }

        if (this.#child.exitCode !== null || this.#child.signalCode !== null) {
            return;
        }

        this.#child.kill("SIGTERM");
        const force = setTimeout(() => this.#child.kill("SIGKILL"), 3000);

        force.unref();
        this.#child.once("exit", () => clearTimeout(force));
    }
}
