// Stored keys use these sided names in this order, with at most one ordinary key last.
// The old presets remain valid so upgrades do not change a person's binding.
const modifiers = [
    "ControlLeft",
    "ControlRight",
    "AltLeft",
    "AltRight",
    "MetaLeft",
    "MetaRight",
    "ShiftLeft",
    "ShiftRight",
];
const presets = ["default", "none", "primary-shift-d"];
const family = (code) => code.replace(/Left$|Right$/, "");

export function dictationKeyProblem(value, platform) {
    if (presets.includes(value)) {
        return null;
    }

    const unsupported =
        "Use a modifier, a function key, or a letter, number or Space with a modifier.";

    if (typeof value !== "string" || value.length > 96) {
        return unsupported;
    }

    const windows = platform === "windows";
    const parts = value.split("+");
    const last = parts.at(-1);
    const key = modifiers.includes(last) ? null : parts.pop();
    const fn = key && /^F([1-9]|1[0-9]|2[0-4])$/.test(key);
    const families = [...new Set(parts.map(family))];
    const chord = families.join("+");

    if (key === "ContextMenu") {
        if (!windows) {
            return "The Menu (Apps) key is only supported on Windows.";
        }

        return parts.length ? "Use the Menu (Apps) key without modifiers." : null;
    }

    if (
        (key !== null && !(fn || /^(Key[A-Z]|Digit[0-9]|Space)$/.test(key))) ||
        (fn && !windows && Number(key.slice(1)) > 20) ||
        parts.some(
            (part, index) =>
                modifiers.indexOf(part) <= (index ? modifiers.indexOf(parts[index - 1]) : -1),
        )
    ) {
        return unsupported;
    }

    if (windows && parts.includes("AltRight")) {
        // Settings only learns this on layouts that deliver Right Alt as Alt, not AltGr.
        return value === "AltRight"
            ? null
            : "Use Right Alt on its own. For combinations, use Left Alt.";
    }

    if (chord === "Alt" && key === "KeyV") {
        return "Pi Pocket already uses Alt+V for dictation. Choose a different key.";
    }

    // Leave the OS, native menus and normal editing shortcuts alone. In particular,
    // do not offer the Windows logo key or Option-only text entry on macOS.
    if (
        (windows &&
            (families.includes("Meta") ||
                (!key && ["Alt", "Alt+Shift", "Control+Shift"].includes(chord)) ||
                ["F10", "F12"].includes(key) ||
                (key === "F4" && families.includes("Alt")) ||
                (key === "Space" &&
                    ["Alt", "Alt+Shift", "Control", "Control+Shift"].includes(chord)))) ||
        (!windows &&
            ((key === "Space" &&
                (chord === "Control" || chord === "Control+Alt" || families.includes("Meta"))) ||
                (key === "F5" && (families.includes("Meta") || chord === "Control")) ||
                (fn && families.includes("Control") && Number(key.slice(1)) <= 8) ||
                (key === "KeyQ" &&
                    ["Control+Meta", "Meta+Shift", "Alt+Meta+Shift"].includes(chord)) ||
                (/^Digit[3-6]$/.test(key) &&
                    families.includes("Meta") &&
                    families.includes("Shift")) ||
                (chord === "Alt+Meta" && key === "KeyD")))
    ) {
        return "The system uses this combination. Choose a different key.";
    }

    const primary = windows ? "Control" : "Meta";

    if (
        (chord === primary && /^(Key[ABCFHKMNQRVWXYZ]|Digit0)$/.test(key)) ||
        (chord === `${primary}+Shift` &&
            ["KeyN", "KeyV", "KeyZ", ...(windows ? ["KeyI"] : [])].includes(key)) ||
        (chord === "Alt+Meta" && ["KeyH", "KeyM"].includes(key)) ||
        (!windows && chord === "Control" && /^Key[ABDEFHKNOPTV]$/.test(key)) ||
        (chord === "Control+Meta" && key === "KeyF") ||
        (windows && !chord && ["F5", "F11"].includes(key)) ||
        (families.includes("Alt") &&
            !families.includes("Control") &&
            !families.includes("Meta") &&
            /^(Key[ABEFHNPTVW]|Digit[1-9])$/.test(key))
    ) {
        return "Pi Pocket already uses this combination. Choose a different key.";
    }

    if (
        key &&
        !fn &&
        !(
            families.includes("Control") ||
            families.includes("Meta") ||
            (windows && families.includes("Alt"))
        )
    ) {
        return windows
            ? "Add Ctrl or Left Alt to a key that types text."
            : "Add Control or Command to a key that types text.";
    }

    return null;
}

export function dictationKeyMatchesWindow(key, platform, window) {
    if (!window.shortcutEnabled || typeof key !== "string") {
        return false;
    }

    if (key === "primary-shift-d") {
        return window.shortcut === `${platform === "macos" ? "Meta" : "Ctrl"}+Shift+D`;
    }

    const parts = key.split("+");
    const last = /^(?:Key|Digit)([A-Z0-9])$/.exec(parts.pop());
    const mods = [...new Set(parts.map((part) => family(part).replace(/^Control$/, "Ctrl")))];

    return last !== null && [...mods, last[1]].join("+") === window.shortcut;
}
