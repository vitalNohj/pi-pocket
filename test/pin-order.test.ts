// Where a dragged pinned session lands (`web/pin-order.js`): the sidebar's pinned rows, and the tab strip, where an
// unpinned tab dropped among or right after the pins is pinned there, a drop further on changes nothing, and linked
// shortcuts in front stay put.
import assert from "node:assert/strict";
import { test } from "node:test";
// @ts-expect-error: browser module without declarations.
import * as order from "../web/pin-order.js";

const { placedPin, pinMoves, pinIndexAt, rowDrop, tabDrop, tabStep } = order as {
    placedPin: (pinned: number[], id: number, index: number) => number[];
    pinMoves: (pinned: number[], id: number, index: number) => boolean;
    pinIndexAt: (pinned: number[], shown: number[], id: number, gap: number) => number;
    rowDrop: (shown: number[], pinned: number[], id: number, gap: number) => number | null;
    tabDrop: (
        tabs: number[],
        pinned: number[],
        fixed: number,
        id: number,
        gap: number,
    ) => number | null;
    tabStep: (
        tabs: number[],
        pinned: number[],
        fixed: number,
        id: number,
        by: number,
    ) => number | null;
};

/** The pins after dropping `id` at `gap` of the strip, or the same list when the drop changes nothing. */
const dropTab = (tabs: number[], pinned: number[], fixed: number, id: number, gap: number) => {
    const index = tabDrop(tabs, pinned, fixed, id, gap);

    return index === null ? pinned : placedPin(pinned, id, index);
};

test("placedPin puts a pin at its index among the others, and pins one that was not", () => {
    assert.deepEqual(placedPin([1, 2, 3], 3, 0), [3, 1, 2]);
    assert.deepEqual(placedPin([1, 2, 3], 1, 2), [2, 3, 1]);
    assert.deepEqual(placedPin([1, 2, 3], 2, 1), [1, 2, 3]);
    assert.deepEqual(placedPin([1, 2, 3], 4, 1), [1, 4, 2, 3]);
    // Out of range: to the nearest end.
    assert.deepEqual(placedPin([1, 2, 3], 2, 99), [1, 3, 2]);
    assert.deepEqual(placedPin([1, 2, 3], 2, -4), [2, 1, 3]);
    assert.deepEqual(placedPin([], 7, 0), [7]);
    assert.equal(pinMoves([1, 2, 3], 2, 1), false);
    assert.equal(pinMoves([1, 2, 3], 2, 0), true);
    assert.equal(pinMoves([1, 2, 3], 4, 3), true, "a new pin is a change, at the end too");
});

test("a drop among the shown pins lands next to the pin it falls by, past pins that do not show", () => {
    // 9 is pinned but does not show (archived, or a linked shortcut): it keeps its place among the others.
    const pinned = [1, 9, 2, 3];

    assert.equal(pinIndexAt(pinned, [1, 2, 3], 3, 0), 0);
    assert.deepEqual(placedPin(pinned, 3, pinIndexAt(pinned, [1, 2, 3], 3, 1)), [1, 9, 3, 2]);
    assert.deepEqual(placedPin(pinned, 1, pinIndexAt(pinned, [1, 2, 3], 1, 3)), [9, 2, 3, 1]);
    // A session that is not shown among them yet, after the last.
    assert.deepEqual(placedPin(pinned, 5, pinIndexAt(pinned, [1, 2, 3], 5, 3)), [1, 9, 2, 3, 5]);
    // Alone: it stays where it is.
    assert.equal(pinIndexAt([9, 1], [1], 1, 0), 1);
});

test("sidebar rows: a pinned row moves among the pins, and a drop where it is changes nothing", () => {
    const pinned = [1, 2, 3];

    assert.equal(rowDrop([1, 2, 3], pinned, 3, 0), 0);
    assert.equal(rowDrop([1, 2, 3], pinned, 1, 3), 2);
    assert.equal(rowDrop([1, 2, 3], pinned, 1, 2), 1);
    assert.equal(rowDrop([1, 2, 3], pinned, 2, 1), null, "just before itself");
    assert.equal(rowDrop([1, 2, 3], pinned, 2, 2), null, "just after itself");
});

test("tabs: a pinned tab moves among the pins; an unpinned one dropped among or right after them is pinned", () => {
    // Tabs: shortcut 50, pins 1 2 3, then 7 8 by recency.
    const tabs = [50, 1, 2, 3, 7, 8];
    const pinned = [50, 1, 2, 3];

    assert.deepEqual(dropTab(tabs, pinned, 1, 3, 1), [50, 3, 1, 2], "to the front of the pins");
    assert.deepEqual(dropTab(tabs, pinned, 1, 1, 4), [50, 2, 3, 1], "right after the last pin");
    assert.deepEqual(dropTab(tabs, pinned, 1, 2, 2), pinned, "where it is");
    assert.deepEqual(dropTab(tabs, pinned, 1, 2, 3), pinned, "just after itself");
    assert.deepEqual(dropTab(tabs, pinned, 1, 8, 2), [50, 1, 8, 2, 3], "unpinned, among the pins");
    assert.deepEqual(dropTab(tabs, pinned, 1, 8, 4), [50, 1, 2, 3, 8], "unpinned, right after");
    assert.deepEqual(
        dropTab(tabs, pinned, 1, 7, 3),
        [50, 1, 2, 7, 3],
        "unpinned, before the last pin",
    );
    assert.equal(
        tabDrop(tabs, pinned, 1, 7, 4),
        null,
        "let go where it was, next to the pins: not pinned",
    );
});

test("tabs: a drop in the unpinned part does nothing, and the shortcuts in front stay put", () => {
    const tabs = [50, 1, 2, 7, 8, 9];
    const pinned = [50, 1, 2];

    assert.equal(tabDrop(tabs, pinned, 1, 9, 4), null, "unpinned, among the unpinned");
    assert.equal(tabDrop(tabs, pinned, 1, 9, 6), null, "unpinned, at the end");
    assert.equal(
        tabDrop(tabs, pinned, 1, 1, 5),
        null,
        "a pin dropped among the unpinned stays pinned where it was",
    );
    assert.equal(tabDrop(tabs, pinned, 1, 50, 3), null, "a shortcut does not move");
    assert.equal(tabDrop(tabs, pinned, 1, 2, 0), null, "nothing goes before a shortcut");
    assert.equal(tabDrop(tabs, pinned, 1, 8, 0), null, "nor an unpinned one");
    // With no pins at all, only the place right after the shortcuts pins.
    assert.equal(tabDrop([50, 7, 8], [50], 1, 8, 1), 1);
    assert.equal(tabDrop([50, 7, 8], [50], 1, 8, 2), null);
    // No shortcuts: the pins start the strip.
    assert.deepEqual(dropTab([1, 2, 7], [1, 2], 0, 7, 0), [7, 1, 2]);
});

test("Alt+Shift+←/→ moves a tab a place by the same rule", () => {
    const tabs = [50, 1, 2, 3, 7, 8];
    const pinned = [50, 1, 2, 3];

    const step = (id: number, by: number) => {
        const index = tabStep(tabs, pinned, 1, id, by);

        return index === null ? null : placedPin(pinned, id, index);
    };

    assert.deepEqual(step(2, -1), [50, 2, 1, 3]);
    assert.deepEqual(step(2, 1), [50, 1, 3, 2]);
    assert.equal(step(1, -1), null, "not past the shortcut");
    assert.equal(step(3, 1), null, "the last pin does not go among the unpinned");
    assert.deepEqual(
        step(7, -1),
        [50, 1, 2, 7, 3],
        "the first unpinned one is pinned before the last pin",
    );
    assert.deepEqual(
        step(8, -1),
        [50, 1, 2, 3, 8],
        "one place left of the first unpinned: right after the pins",
    );
    assert.equal(step(7, 1), null, "further on, recency orders");
    assert.equal(step(50, 1), null, "a shortcut does not move");
    // The sidebar's pinned rows, with no shortcuts and nothing after them.
    assert.deepEqual(
        placedPin([1, 2, 3], 1, tabStep([1, 2, 3], [1, 2, 3], 0, 1, 1) as number),
        [2, 1, 3],
    );
    assert.equal(tabStep([1, 2, 3], [1, 2, 3], 0, 1, -1), null);
});
