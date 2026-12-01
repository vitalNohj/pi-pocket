import { open } from "node:fs/promises";
import { isRecord, onlyKeys } from "../protocol/index.mjs";
import { boolean, effects, shortcut } from "../protocol/state.mjs";

// Read the previous native Window Options file. With apply, import it once, before the first app snapshot:
// only its explicit fields override desktop.json, and other sections are left alone. Without apply (a
// desktop.json that already imported it), only read it.
// Returns whether the person chose the title bar there: Setup wrote only titleBar and startHidden,
// and the old app's Window Options menu saved every field.
export async function importWindowPreferences(file, preferences, rules, { apply = true } = {}) {
    let old;

    try {
        const handle = await open(file, "r");

        try {
            if (!(await handle.stat()).isFile()) {
                return false;
            }

            const buffer = Buffer.alloc(4097);
            const { bytesRead } = await handle.read(buffer);

            if (bytesRead < buffer.length) {
                old = JSON.parse(
                    buffer
                        .subarray(0, bytesRead)
                        .toString("utf8")
                        .replace(/^\uFEFF/, ""),
                );
            }
        } finally {
            await handle.close();
        }
    } catch {
        return false; // The legacy file is optional. A bad file cannot prevent startup.
    }

    if (!isRecord(old)) {
        return false;
    }

    const fields = {
        window: {
            titleBar: old.titleBar,
            closeToTray: old.closeToTray,
            startHidden: old.startHidden,
            showMenuBar: old.showMenuBar,
            developerTools: old.developerTools,
            links: boolean(old.externalPages) ? (old.externalPages ? "browser" : "app") : undefined,
            shortcutEnabled: old.globalShortcut,
        },
        appearance: { transparent: old.seeThrough, opacity: old.opacity, material: old.material },
    };

    for (const [section, values] of Object.entries(fields)) {
        for (const [key, value] of Object.entries(values)) {
            if (apply && rules[section][key](value)) {
                preferences[section][key] = value;
            }
        }
    }

    return (
        rules.window.titleBar(old.titleBar) &&
        Object.keys(old).some((key) => !["titleBar", "startHidden"].includes(key))
    );
}

// Version 2 of desktop.json: the page reaches the top edge under the system buttons, unless the person
// chose the System title bar in the old Window Options menu.
export function migrateWindowPreferences(preferences, chosenTitleBar) {
    if (!chosenTitleBar && preferences.window.titleBar === "system") {
        preferences.window.titleBar = "seamless";
    }
}

export const loginSetting = (data) => onlyKeys(data, ["enabled"]) && boolean(data.enabled);
export const shortcutSetting = (data) =>
    onlyKeys(data, ["enabled", "shortcut"]) && boolean(data.enabled) && shortcut(data.shortcut);

export const validWindowStatus = (data) =>
    onlyKeys(data, ["effect", "shortcutActive"]) &&
    (data.effect === undefined || effects.includes(data.effect)) &&
    (data.shortcutActive === undefined || boolean(data.shortcutActive));
