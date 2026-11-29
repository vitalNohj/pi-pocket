import { appendFile, mkdir, rename, stat, unlink } from "node:fs/promises";
import { join } from "node:path";

export const DIAGNOSTICS_LIMIT = 1024 * 1024;
export const UI_STALL_MS = 3000;
const CHECK_MS = 250;
const OBSERVER_GAP_MS = 1500;
const uiActions = [
    "none",
    "ui.start",
    "settings.open",
    "settings.back",
    "window.open",
    "window.newSession",
    "window.newWindow",
    "window.reload",
    "window.fullScreen",
    "local.open",
    "local.stop",
    "local.restart",
    "logs.open",
    "local.log",
];
const probeCodes = [
    "certificate",
    "dns",
    "identity",
    "network",
    "not-pocket",
    "origin",
    "redirect",
    "refused",
    "timeout",
];
const viewEvents = ["exit", "hung", "reload", "recreate", "failed"];
const serverEvents = ["restarting", "restarted", "retrying", "rollback", "rollback-failed"];
const codes = new Map([
    ["controller.start", ["ok"]],
    ["home.start", [...probeCodes, "local", "host-timeout", "error"]],
    ["home.probe", probeCodes],
    ["home.health", probeCodes],
    ["local.start", ["failed"]],
    ["local.exit", ["unexpected"]],
    ["preferences.save", ["error"]],
    ["server.lifecycle", serverEvents],
    ["ui.stalled", uiActions],
    ["ui.recovered", uiActions],
    [
        "notifications.approval",
        [
            "suppressed",
            "silent.allow-deny",
            "silent.deny",
            "silent.no-actions",
            "sound.allow-deny",
            "sound.deny",
            "sound.no-actions",
        ],
    ],
    ...viewEvents.map((event) => [`view.${event}`, ["main", "extra", "settings"]]),
]);

async function size(file) {
    try {
        return (await stat(file)).size;
    } catch (error) {
        if (error.code !== "ENOENT") {
            throw error;
        }

        return 0;
    }
}

// One writer per profile. Rotate before the write, including when the next line crosses the limit.
// Only fixed names and values can reach disk. Never append arbitrary errors, page data or child output.
export function diagnostics(folder) {
    const file = join(folder, "diagnostics.log");
    const old = join(folder, "diagnostics.old.log");
    let pending = Promise.resolve();
    let queued = 0;

    function write(event, code = "ok", elapsed) {
        const allowed = codes.get(event);
        const timed = event === "ui.stalled" || event === "ui.recovered";

        if (
            !allowed ||
            (timed && (!Number.isSafeInteger(elapsed) || elapsed < 0)) ||
            queued >= 128
        ) {
            return;
        }

        const detail = allowed.includes(code) ? code : allowed.includes("error") ? "error" : null;

        if (!detail) {
            return;
        }

        const duration = timed ? ` (${elapsed} ms without a heartbeat)` : "";
        const line = `${new Date().toISOString()} ${event}: ${detail}${duration}\n`;

        queued++;
        pending = pending
            .then(async () => {
                await mkdir(folder, { recursive: true, mode: 0o700 });
                const bytes = await size(file);

                if (bytes > DIAGNOSTICS_LIMIT) {
                    // Older versions could cross the limit. Do not keep an oversized rotation.
                    await unlink(file);
                } else if (bytes + Buffer.byteLength(line) > DIAGNOSTICS_LIMIT) {
                    await rename(file, old);
                }

                await appendFile(file, line, { mode: 0o600 });
            })
            .catch(() => {})
            .finally(() => {
                queued--;
            });
    }

    return { write, flush: () => pending };
}

// The controller is a separate process. It can record a stall while the native UI cannot run.
// A gap in the observer's own clock (sleep, clock change, or controller pause) is not a UI stall.
export function uiWatchdog(write, now = Date.now) {
    let lastCheck = now();
    let lastBeat;
    let action = "none";
    let stalledAction;

    function checkGap(time) {
        if (time < lastCheck || time - lastCheck > OBSERVER_GAP_MS) {
            lastBeat = undefined;
            stalledAction = undefined;
        }
    }

    return {
        action(name) {
            if (uiActions.includes(name)) {
                action = name;
            }
        },
        beat(active) {
            const time = now();

            checkGap(time);

            if (active && stalledAction !== undefined) {
                write("ui.recovered", stalledAction, time - lastBeat);
            }

            lastBeat = active ? time : undefined;
            stalledAction = undefined;
        },
        check() {
            const time = now();

            checkGap(time);
            lastCheck = time;

            if (
                lastBeat !== undefined &&
                stalledAction === undefined &&
                time - lastBeat > UI_STALL_MS
            ) {
                stalledAction = action;
                write("ui.stalled", stalledAction, time - lastBeat);
            }
        },
    };
}

// These are private host reports, not Settings or server-page actions. No report changes app state.
export function observeDiagnostics(desktop, write) {
    const ui = uiWatchdog(write);
    const timer = setInterval(ui.check, CHECK_MS).unref();

    desktop.registerHostReport("diagnostics.beat", (data) => typeof data === "boolean", ui.beat);
    desktop.registerHostReport("diagnostics.action", (data) => uiActions.includes(data), ui.action);
    desktop.registerHostReport(
        "diagnostics.view",
        (data) =>
            Array.isArray(data) &&
            data.length === 2 &&
            viewEvents.includes(data[0]) &&
            ["main", "extra", "settings"].includes(data[1]),
        ([event, role]) => write(`view.${event}`, role),
    );
    desktop.registerHostReport(
        "diagnostics.server",
        (data) => serverEvents.includes(data),
        (event) => write("server.lifecycle", event),
    );

    return () => clearInterval(timer);
}
