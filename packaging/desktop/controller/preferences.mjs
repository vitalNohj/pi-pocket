import { createHash, randomUUID } from "node:crypto";
import fs, { mkdir, open, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { isRecord, MAX_PACKET_BYTES, onlyKeys } from "../protocol/index.mjs";

export const WINDOW_THEME_LIMIT = 8;
// Eight palettes with every control color fit in about 4 KB.
const themeCacheBytes = 8192;
const replaceDelays = [30, 60, 120, 240];

async function replace(source, target) {
    // Windows readers and antivirus can briefly block replacement. Keep the old file
    // intact while retrying, and do not retry permanent format or path errors.
    for (const ms of replaceDelays) {
        try {
            await fs.rename(source, target);

            return;
        } catch (error) {
            if (!["EACCES", "EBUSY", "EPERM"].includes(error.code)) {
                throw error;
            }
        }

        await delay(ms);
    }

    await fs.rename(source, target);
}

async function readJson(file, maxBytes) {
    const handle = await open(file, "r");

    try {
        if (!(await handle.stat()).isFile()) {
            throw new Error("Not a settings file");
        }

        const buffer = Buffer.alloc(maxBytes + 1);
        const { bytesRead } = await handle.read(buffer);

        if (bytesRead === buffer.length) {
            throw new Error("Settings file too large");
        }

        return JSON.parse(buffer.subarray(0, bytesRead).toString("utf8"));
    } finally {
        await handle.close();
    }
}

export async function readPreferences(file, defaults, rules) {
    const preferences = structuredClone(defaults);
    const warnings = [];
    let stored;

    try {
        stored = await readJson(file, MAX_PACKET_BYTES);
    } catch (error) {
        if (error.code === "ENOENT") {
            return { preferences, warnings, missing: true, windowPreferencesVersion: 0 };
        }

        return {
            preferences,
            warnings: ["Desktop settings could not be read. Defaults are in use."],
            missing: false,
            windowPreferencesVersion: 0,
        };
    }

    if (!isRecord(stored) || stored.schemaVersion !== 1 || !isRecord(stored.preferences)) {
        return {
            preferences,
            warnings: ["Desktop settings have an unsupported format. Defaults are in use."],
            missing: false,
            windowPreferencesVersion: 0,
        };
    }

    for (const [section, fields] of Object.entries(rules)) {
        const values = stored.preferences[section];

        if (values === undefined) {
            continue;
        }

        if (!isRecord(values)) {
            warnings.push(`Desktop settings: ${section} uses defaults.`);
            continue;
        }

        for (const [key, valid] of Object.entries(fields)) {
            if (Object.hasOwn(values, key)) {
                if (valid(values[key])) {
                    preferences[section][key] = values[key];
                } else {
                    warnings.push(`Desktop settings: ${section}.${key} uses its default.`);
                }
            }
        }
    }

    return {
        preferences,
        warnings,
        missing: false,
        windowPreferencesVersion: Number.isInteger(stored.windowPreferencesVersion)
            ? stored.windowPreferencesVersion
            : 0,
    };
}

export function patchPreferences(previous, patch, rules) {
    if (!isRecord(patch)) {
        return null;
    }

    const next = structuredClone(previous);

    for (const [section, fields] of Object.entries(patch)) {
        if (!Object.hasOwn(rules, section) || !isRecord(fields)) {
            return null;
        }

        for (const [key, value] of Object.entries(fields)) {
            if (!Object.hasOwn(rules[section], key) || !rules[section][key](value)) {
                return null;
            }

            next[section][key] = value;
        }
    }

    return next;
}

export function windowThemeKey(mode, address) {
    // A base path can be private. The appearance cache does not need to store addresses.
    return `${mode}:${createHash("sha256").update(address).digest("hex")}`;
}

// The colors every palette has, then the control colors Desktop Settings also uses when a page
// sends them (`window/host.js`). A palette saved before them has only the first four.
export const WINDOW_THEME_COLORS = ["background", "panel", "text", "accent"];
export const WINDOW_THEME_CONTROLS = [
    "body",
    "muted",
    "card",
    "card2",
    "raised",
    "accentFill",
    "accentInk",
    "focusRing",
];

const hexColor = (color) =>
    typeof color === "string" && color.length === 7 && /^#[0-9a-f]{6}$/i.test(color);

export const validWindowTheme = (data) =>
    onlyKeys(data, ["dark", ...WINDOW_THEME_COLORS, ...WINDOW_THEME_CONTROLS]) &&
    typeof data.dark === "boolean" &&
    WINDOW_THEME_COLORS.every((key) => hexColor(data[key])) &&
    WINDOW_THEME_CONTROLS.every((key) => data[key] === undefined || hexColor(data[key]));

export async function readWindowThemes(file) {
    const stored = await readJson(file, themeCacheBytes).catch(() => null);

    if (
        stored?.version !== 1 ||
        !Array.isArray(stored.entries) ||
        stored.entries.length > WINDOW_THEME_LIMIT
    ) {
        return new Map();
    }

    return new Map(
        stored.entries.filter(
            (entry) =>
                Array.isArray(entry) &&
                entry.length === 2 &&
                typeof entry[0] === "string" &&
                /^(local|remote):[0-9a-f]{64}$/.test(entry[0]) &&
                validWindowTheme(entry[1]),
        ),
    );
}

export function saveWindowThemes(file, themes) {
    return saveJson(file, { version: 1, entries: [...themes] }, themeCacheBytes);
}

// 1: Window and Appearance moved into desktop.json. 2: the seamless title bar became the default for
// installs that kept the old upgrade default (see migrateWindowPreferences).
export const WINDOW_PREFERENCES_VERSION = 2;

export function savePreferences(file, preferences) {
    return saveJson(
        file,
        { schemaVersion: 1, windowPreferencesVersion: WINDOW_PREFERENCES_VERSION, preferences },
        MAX_PACKET_BYTES,
    );
}

async function saveJson(file, data, maxBytes) {
    const content = `${JSON.stringify(data, null, 4)}\n`;

    if (Buffer.byteLength(content) > maxBytes) {
        throw new Error("Settings file too large");
    }

    const temp = `${file}.${randomUUID()}.tmp`;

    await mkdir(dirname(file), { recursive: true, mode: 0o700 });

    try {
        await writeFile(temp, content, { flag: "wx", mode: 0o600 });
        await replace(temp, file);
    } finally {
        await rm(temp, { force: true }).catch(() => {});
    }
}
