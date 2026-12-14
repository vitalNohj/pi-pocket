// Where a pinned session goes when someone drags it, or moves it with Alt+Shift+←/→ (`pin-drag.js`). The pin list is
// the order: the sidebar's Pinned group and the tab strip both draw it. No imports, so Node tests it.

/** `pinned` with `id` at `index`, counted among the other pins: pinned there if it was not. */
export function placedPin(pinned, id, index) {
    const others = pinned.filter((each) => each !== id);
    const at = Math.max(0, Math.min(others.length, index));

    return [...others.slice(0, at), id, ...others.slice(at)];
}

/** Whether putting `id` at `index` changes `pinned`: a new pin, or a pin in another place. */
export function pinMoves(pinned, id, index) {
    const next = placedPin(pinned, id, index);

    return next.length !== pinned.length || next.some((each, at) => each !== pinned[at]);
}

/**
 * Where `id` goes among the other pins when dropped at `gap` of `shown`: the pins on the screen, in order, `id` too
 * when it is one of them. Gap 0 is before the first, `shown.length` after the last. `pinned` may hold pins that do not
 * show (an archived session, a linked one): the new place is next to the shown pin it lands by.
 */
export function pinIndexAt(pinned, shown, id, gap) {
    const others = pinned.filter((each) => each !== id);
    const rest = shown.filter((each) => each !== id);
    const before = shown.slice(0, Math.max(0, gap)).filter((each) => each !== id).length;

    if (before < rest.length) {
        return others.indexOf(rest[before]);
    }

    if (rest.length === 0) {
        const own = pinned.indexOf(id);

        return own === -1 ? others.length : own;
    }

    return others.indexOf(rest.at(-1)) + 1;
}

/** A pinned row dropped at `gap` of the sidebar's pins (`shown`): its index among the other pins, or null for no change. */
export function rowDrop(shown, pinned, id, gap) {
    const from = shown.indexOf(id);

    // Let go where it was: nothing moved, not even past a pin that does not show (an archived one between).
    if (from !== -1 && (gap === from || gap === from + 1)) {
        return null;
    }

    const index = pinIndexAt(pinned, shown, id, gap);

    return pinMoves(pinned, id, index) ? index : null;
}

/**
 * Dropping the session `id` at `gap` of `tabs` (ids in the strip's order, gap 0 before the first): its index among the
 * other pins for `placePin`, or null when nothing changes. The first `fixed` tabs are shortcuts, which neither move nor
 * let anything in front of them; the pinned ones follow, then the rest by recency. A drop among the pins, or right after
 * the last, puts it there (and pins it, if it was not); a drop further on, where recency orders, does nothing.
 * From `seam` on, the strip skips sessions to show the open one last (`tabSessions`): a tab in front of it goes no
 * further than the seam, since past it its neighbours are not the ones the pins hold next.
 */
export function tabDrop(tabs, pinned, fixed, id, gap, seam = tabs.length) {
    const from = tabs.indexOf(id);

    if (from < fixed || gap < fixed) {
        return null;
    }

    if (from < seam && seam < tabs.length) {
        return gap > seam ? null : tabDrop(tabs.slice(0, seam), pinned, fixed, id, gap);
    }

    const pins = new Set(pinned);
    let count = 0;

    while (fixed + count < tabs.length && pins.has(tabs[fixed + count])) {
        count++;
    }

    // Let go where it was, before or after itself: nothing moved, so nothing changes, not even a pin.
    if (gap === from || gap === from + 1 || gap > fixed + count) {
        return null;
    }

    const index = pinIndexAt(pinned, tabs.slice(fixed, fixed + count), id, gap - fixed);

    return pinMoves(pinned, id, index) ? index : null;
}

/** Alt+Shift+← (`by` -1) or → (1) on the tab `id`: one place along, by the same rule as a drop. */
export function tabStep(tabs, pinned, fixed, id, by, seam = tabs.length) {
    const from = tabs.indexOf(id);

    return from === -1
        ? null
        : tabDrop(tabs, pinned, fixed, id, by < 0 ? from - 1 : from + 2, seam);
}

/** Alt+Shift+← (`by` -1) or → (1) on the pinned row `id` of the sidebar's pinned `shown`: one place along. */
export function rowStep(shown, pinned, id, by) {
    const from = shown.indexOf(id);
    const gap = by < 0 ? from - 1 : from + 2;

    return from === -1 || gap < 0 || gap > shown.length ? null : rowDrop(shown, pinned, id, gap);
}

/** Where `tabs` (the strip's ids) stops following `order` (the workspace's): the open session put last, or the end. */
export function stripSeam(tabs, order) {
    const at = tabs.findIndex((each, index) => order[index] !== each);

    return at === -1 ? tabs.length : at;
}

/**
 * Alt+Shift+←/→ on the tab `id` of the strip `tabs`, `order` being the whole workspace's ids. Before the seam, along
 * the strip; the open session put last past it moves along the workspace's order instead, one place among its real
 * neighbours, not past the ones the strip skips.
 */
export function stripStep(tabs, order, pinned, fixed, id, by) {
    const seam = stripSeam(tabs, order);
    const from = tabs.indexOf(id);

    return from >= seam && seam < tabs.length
        ? tabStep(order, pinned, fixed, id, by)
        : tabStep(tabs, pinned, fixed, id, by, seam);
}
