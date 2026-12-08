// Navigation messages are private to the viewer's existing first-document port. Never carry a URL.
const validHash = (value) =>
    typeof value === "string" &&
    value.length <= 2048 &&
    /^(?:#[\x21-\x7e]+)?$/.test(value) &&
    !value.includes(":~:");

const validVisit = (value) => Number.isSafeInteger(value) && value > 0;
const scrollPair = (value) =>
    Array.isArray(value) &&
    value.length === 2 &&
    Number.isFinite(value[0]) &&
    Number.isFinite(value[1]);
const inRange = ([x, y]) => Math.abs(x) <= 1e7 && Math.abs(y) <= 1e7;
const validScroll = (value) => scrollPair(value) && inRange(value);

const validAsset = (value) =>
    value === null ||
    (typeof value === "string" &&
        value.length <= 200 &&
        /\.html?$/i.test(value) &&
        value
            .split("/")
            .every((part) => /^[a-z0-9._-]+$/i.test(part) && part !== "." && part !== ".."));

export function viewerReport(data) {
    const { type, hash, scroll, from, asset, visit } = data;

    switch (type) {
        case "pocket-viewer-away":
            return { type };

        case "pocket-viewer-arrived":
            return validHash(hash) && validVisit(visit) ? { type, hash, visit } : null;

        case "pocket-viewer-position":
            return validHash(hash) && validScroll(scroll) ? { type, hash, scroll } : null;

        case "pocket-viewer-link":
            // A link can still be followed at an offset that is too large to save.
            return validAsset(asset) && validHash(from) && validHash(hash) && scrollPair(scroll)
                ? { type, asset, hash, from, scroll: inRange(scroll) ? scroll : null }
                : null;

        default:
            return null;
    }
}

export function viewerVisit(data) {
    const { type, hash, scroll, visit } = data;

    return validHash(hash) &&
        (scroll === null || validScroll(scroll)) &&
        (visit === undefined || validVisit(visit))
        ? { type, hash, scroll, visit }
        : null;
}
