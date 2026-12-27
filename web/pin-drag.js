// Dragging pinned sessions into place: a pinned row of the sidebar among the pins, and, in Appearance's Tabs mode, any
// tab of the strip (`session-tabs.js`), where a drop among the pinned tabs or right after them pins it there. A mouse
// drags at once; a finger rests ~300 ms first, so a scroll and a tap stay what they were. A line marks where it lands;
// Escape, or letting go elsewhere, puts nothing anywhere. Alt+Shift+←/→ moves the focused (or open) one a place
// (`stepPin`). Where it goes is `pin-order.js`'s; the change goes through `placePin`, so synced pins follow everywhere.
import { openId, store, workspaceOrder, workspaceShortcuts } from "./store.js";
import { isPinned, placePin, prefs } from "./theme.js";
import { rowDrop, rowStep, stripSeam, stripStep, tabDrop } from "./pin-order.js";
import { TAB_MAX, tabSessions } from "./tab-order.js";

/** How long a finger rests before it drags, and how far it may stray meanwhile (more is a scroll). */
const HOLD_MS = 300;
const HOLD_SLOP = 8;
/** How far a mouse moves with its button down before it drags: less is a click. */
const MOUSE_SLOP = 5;
/** Past the places' own box by this much a drop still counts; further, it is let go of. */
const ZONE_PAD = 28;
/** Near this close to the scroller's edge, it scrolls along. */
const EDGE = 32;

let drag = null;

/**
 * A finger's moves on what drags, as an element's own listener: a page with none there at the touch's start scrolls
 * without asking, and its moves could not then be held. Once the finger rested, they drag instead (`still`).
 */
export function pinTouchMove(event) {
    if (drag?.holds()) {
        event.preventDefault();
    }
}

/**
 * A press on something that can be dragged into place. `slots()` gives the places in order (elements with `data-id`,
 * the pressed one among them), along `axis` ("x" for the strip, "y" for the sidebar); `drop(ids, gap)` says where the
 * session goes among the pins when let go at `gap` (0: before the first), or null where that changes nothing.
 */
export function startPinDrag(event, { id, axis, slots, scroller, drop }) {
    if (
        !event.isPrimary ||
        event.button !== 0 ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey
    ) {
        return;
    }

    drag?.end();
    speakerReady();

    const finger = event.pointerType !== "mouse";
    const { pointerId } = event;
    const start = { x: event.clientX, y: event.clientY };
    const source = slots().find((each) => Number(each.dataset.id) === id);
    const root = document.documentElement;
    let state = finger ? "waiting" : "armed";
    let point = start;
    let target = null;
    let frame = 0;

    if (source === undefined) {
        return;
    }

    const held = finger
        ? setTimeout(() => {
              state = "armed";
              source.classList.add("pin-held");
          }, HOLD_MS)
        : 0;

    /** Where it would land now. False when the places are gone (the strip left the screen): the drag is over. */
    const update = () => {
        const places = source.isConnected ? slots() : [];

        if (places.length === 0) {
            target = null;
            end();

            return false;
        }

        const ids = places.map((each) => Number(each.dataset.id));
        const boxes = places.map((each) => each.getBoundingClientRect());
        const zone = boxes.reduce(
            (all, box) => ({
                left: Math.min(all.left, box.left),
                top: Math.min(all.top, box.top),
                right: Math.max(all.right, box.right),
                bottom: Math.max(all.bottom, box.bottom),
            }),
            { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity },
        );
        const inside =
            boxes.length > 0 &&
            point.x >= zone.left - ZONE_PAD &&
            point.x <= zone.right + ZONE_PAD &&
            point.y >= zone.top - ZONE_PAD &&
            point.y <= zone.bottom + ZONE_PAD;
        const along = axis === "x" ? point.x : point.y;
        // Places scrolled out of their box are still there, but not under the pointer: a drop counts only on the box,
        // across it too (a tab let go of under the strip is let go of).
        const view = scroller?.getBoundingClientRect();
        const seen =
            view === undefined ||
            (point.x >= view.left &&
                point.x <= view.right &&
                point.y >= view.top &&
                point.y <= view.bottom);
        const gap = boxes.filter((box) =>
            axis === "x" ? box.left + box.width / 2 < along : box.top + box.height / 2 < along,
        ).length;
        const index = inside && seen ? drop(ids, gap) : null;

        target = index === null ? null : { index };
        showMarker(index === null ? null : { axis, boxes, gap, zone });

        return true;
    };

    const scroll = () => {
        if (!source.isConnected) {
            end();

            return;
        }

        const box = scroller?.getBoundingClientRect();

        if (box) {
            const along = axis === "x" ? point.x : point.y;
            const low = axis === "x" ? box.left : box.top;
            const high = axis === "x" ? box.right : box.bottom;
            const past =
                along < low + EDGE
                    ? along - low - EDGE
                    : along > high - EDGE
                      ? along - high + EDGE
                      : 0;

            if (past !== 0) {
                const by = Math.max(-16, Math.min(16, past / 2));

                if (axis === "x") {
                    scroller.scrollLeft += by;
                } else {
                    scroller.scrollTop += by;
                }

                if (!update()) {
                    return;
                }
            }
        }

        frame = requestAnimationFrame(scroll);
    };

    const begin = () => {
        state = "dragging";
        source.classList.remove("pin-held");
        source.classList.add("pin-drag-source");
        root.classList.add("pin-dragging");

        // Held past the long press: its actions rose under the finger. The finger drags instead.
        if (store.state.sheet?.type === "session" && store.state.sheet.id === id) {
            store.set({ sheet: null });
        }

        frame = requestAnimationFrame(scroll);
        update();
    };

    const move = (each) => {
        if (each.pointerId !== pointerId) {
            return;
        }

        point = { x: each.clientX, y: each.clientY };
        const far = Math.hypot(point.x - start.x, point.y - start.y);

        if (state === "waiting" && far >= HOLD_SLOP) {
            end();
        } else if (state === "armed" && far >= (finger ? HOLD_SLOP : MOUSE_SLOP)) {
            begin();
        } else if (state === "dragging") {
            update();
        }
    };

    const lift = (each) => {
        if (each.pointerId !== pointerId) {
            return;
        }

        if (state === "dragging") {
            point = { x: each.clientX, y: each.clientY };

            if (update()) {
                land();
            }
        } else if (state === "cancelled") {
            eatClick();
        }

        end();
    };

    const cancel = (each) => {
        if (each.pointerId === pointerId) {
            end();
        }
    };

    // Once a finger has rested, its moves drag: the page does not scroll, and the drawer under it does not close.
    const still = (each) => {
        if (state !== "waiting") {
            each.preventDefault();
            each.stopPropagation();
        }
    };

    const key = (each) => {
        // Let go of the drag, not of the pointer: its lift then lands nowhere.
        if (each.key === "Escape" && state === "dragging") {
            each.preventDefault();
            each.stopPropagation();
            state = "cancelled";
            target = null;
            cancelAnimationFrame(frame);
            showMarker(null);
            source.classList.remove("pin-drag-source");
            root.classList.remove("pin-dragging");
        }
    };

    const quiet = (each) => {
        if (state !== "waiting") {
            each.preventDefault();
        }
    };

    const land = () => {
        eatClick();

        if (target !== null) {
            const was = isPinned(id);

            placePin(id, target.index);
            announce(id, was);
        }
    };

    const end = () => {
        clearTimeout(held);
        cancelAnimationFrame(frame);
        showMarker(null);
        source.classList.remove("pin-held", "pin-drag-source");
        root.classList.remove("pin-dragging");
        removeEventListener("pointermove", move, true);
        removeEventListener("pointerup", lift, true);
        removeEventListener("pointercancel", cancel, true);
        removeEventListener("touchmove", still, true);
        removeEventListener("keydown", key, true);
        removeEventListener("selectstart", quiet, true);
        removeEventListener("contextmenu", quiet, true);

        if (drag?.end === end) {
            drag = null;
        }
    };

    drag = { end, holds: () => state !== "waiting" };
    addEventListener("pointermove", move, true);
    addEventListener("pointerup", lift, true);
    addEventListener("pointercancel", cancel, true);
    addEventListener("touchmove", still, { capture: true, passive: false });
    addEventListener("keydown", key, true);
    addEventListener("selectstart", quiet, true);
    addEventListener("contextmenu", quiet, true);
}

/**
 * The click the lift of a drag may make is not a tap on what lies under it. Only that one: a browser may make none, so
 * the next press, or a click from the keyboard (`detail` 0), is someone's own and goes through.
 */
function eatClick() {
    const done = () => {
        removeEventListener("click", eat, true);
        removeEventListener("pointerdown", done, true);
        clearTimeout(timer);
    };

    const eat = (each) => {
        done();

        if (each.detail !== 0) {
            each.preventDefault();
            each.stopPropagation();
        }
    };

    const timer = setTimeout(done, 400);

    addEventListener("click", eat, true);
    addEventListener("pointerdown", done, true);
}

let marker = null;

/** The line where a drop lands, between two places or past the end; null hides it. */
function showMarker(at) {
    if (at === null) {
        marker?.remove();
        marker = null;

        return;
    }

    const { axis, boxes, gap, zone } = at;
    const start = (box) => (axis === "x" ? box.left : box.top);
    const end = (box) => (axis === "x" ? box.right : box.bottom);
    const edge =
        gap === 0
            ? start(boxes[0]) - 2
            : gap === boxes.length
              ? end(boxes.at(-1)) + 2
              : (end(boxes[gap - 1]) + start(boxes[gap])) / 2;

    if (marker === null) {
        marker = document.createElement("div");
        marker.className = "pin-drop-marker";
        marker.dataset.part = "pin-drop-marker";
        marker.setAttribute("aria-hidden", "true");
        document.body.append(marker);
    }

    marker.dataset.axis = axis;
    Object.assign(
        marker.style,
        axis === "x"
            ? {
                  left: `${Math.round(edge - 1)}px`,
                  top: `${Math.round(zone.top - 4)}px`,
                  width: "2px",
                  height: `${Math.round(zone.bottom - zone.top + 8)}px`,
              }
            : {
                  left: `${Math.round(zone.left)}px`,
                  top: `${Math.round(edge - 1)}px`,
                  width: `${Math.round(zone.right - zone.left)}px`,
                  height: "2px",
              },
    );
}

/** Where a move is said, for a screen reader: made as the first drag or key starts, and kept. */
let speaker = null;

function speakerReady() {
    if (speaker === null) {
        speaker = document.createElement("div");
        speaker.className = "pin-drag-sr";
        speaker.setAttribute("role", "status");
        speaker.setAttribute("aria-live", "polite");
        speaker.setAttribute("aria-atomic", "true");
        document.body.append(speaker);

        return false;
    }

    return true;
}

/** Say where the session went: a moment later when the region is new, as a reader hears only changes to one it knows. */
function announce(id, was) {
    const title = store.state.sessions.find((each) => each.id === id)?.title ?? "New session";
    const pins = store.state.pinned;
    const place = `place ${pins.indexOf(id) + 1} of ${pins.length} pinned`;

    const say = () => {
        speaker.textContent = was ? `Moved ${title} to ${place}.` : `Pinned ${title} at ${place}.`;
    };

    if (speakerReady()) {
        say();
    } else {
        setTimeout(say, 100);
    }
}

/** The nearest box around `element` that scrolls along `axis`, for the drag to scroll near its edges. */
export function scrollerOf(element, axis) {
    for (let node = element?.parentElement; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        const flow = axis === "x" ? style.overflowX : style.overflowY;
        const more =
            axis === "x"
                ? node.scrollWidth > node.clientWidth
                : node.scrollHeight > node.clientHeight;

        if (/(auto|scroll)/.test(flow) && more) {
            return node;
        }
    }

    return null;
}

/** A pinned row of the sidebar pressed: it drags among the rows of its Pinned group. */
export function startRowDrag(event, id) {
    const row = event.currentTarget.closest(".session-row");
    const group = row?.closest(".session-group");

    if (!group) {
        return;
    }

    startPinDrag(event, {
        id,
        axis: "y",
        slots: () => [...group.querySelectorAll(".session-row[data-pin]")],
        scroller: scrollerOf(group, "y"),
        drop: (ids, gap) => rowDropAt(ids, id, gap),
    });
}

/** The pressed tab can be dragged: not a shortcut, which keeps its place, nor an archived session shown as open. */
export function tabDrags(order, id) {
    const at = order.findIndex((each) => each.id === id);

    return at >= workspaceShortcuts() && at !== -1;
}

/** Where a tab dropped at `gap` of the strip's `ids` goes among the pins. */
export function tabDropAt(ids, id, gap) {
    const fixed = Math.min(workspaceShortcuts(), ids.length);
    const seam = stripSeam(
        ids,
        workspaceOrder().map((each) => each.id),
    );

    return tabDrop(ids, store.state.pinned, fixed, id, gap, seam);
}

/** The ids of the pinned rows `row` drags among: its own Pinned group's, as the screen shows them. */
function rowIds(row) {
    const group = row.closest(".session-group");

    return group
        ? [...group.querySelectorAll(".session-row[data-pin]")].map((each) =>
              Number(each.dataset.id),
          )
        : [];
}

/** Where a sidebar row dropped at `gap` of the pinned rows' `ids` goes among the pins. */
export function rowDropAt(ids, id, gap) {
    return rowDrop(ids, store.state.pinned, id, gap);
}

/**
 * Alt+Shift+← (`by` -1) or → (1): the focused tab or pinned row, one place along, by the rule a drop follows. With
 * nothing focused, the open session: its tab in Tabs mode, else its row among the pinned ones of the sidebar. False when
 * there is nothing here to move (another control has the focus, say), so the keys keep doing what they did.
 */
export function stepPin(focus, by) {
    const place = focus?.closest?.(".tabstrip-tab[data-id], .session-row[data-pin]") ?? null;
    const idle = focus === null || focus === undefined || focus === document.body;

    if (place === null && !idle) {
        return false;
    }

    const id = place ? Number(place.dataset.id) : openId();
    const tabs = place ? place.matches(".tabstrip-tab") : prefs().sessionTabs;
    let index = null;

    if (id === null) {
        return false;
    }

    if (tabs) {
        const order = workspaceOrder();

        if (!tabDrags(order, id)) {
            return false;
        }

        const ids = tabSessions(order, openId(), TAB_MAX, store.state.sessions).map(
            (each) => each.id,
        );

        if (!ids.includes(id)) {
            return false;
        }

        const fixed = Math.min(workspaceShortcuts(), ids.length);

        index = stripStep(
            ids,
            order.map((each) => each.id),
            store.state.pinned,
            fixed,
            id,
            by,
        );
    } else {
        const row =
            place ??
            document.querySelector(`.sidebar .session-row[data-pin][data-id="${id}"]`) ??
            document.querySelector(`.session-row[data-pin][data-id="${id}"]`);

        // No list on the screen (a phone's conversation): the pins in the order the list draws them.
        const shown =
            row === null
                ? workspaceOrder()
                      .slice(workspaceShortcuts())
                      .filter((each) => isPinned(each.id))
                      .map((each) => each.id)
                : rowIds(row);

        if (!shown.includes(id)) {
            return false;
        }

        index = rowStep(shown, store.state.pinned, id, by);
    }

    if (index !== null) {
        const was = isPinned(id);
        const focused = place !== null && place.contains(document.activeElement);

        placePin(id, index);
        announce(id, was);

        // A keyed list moves the element: the focus stays on it, wherever it went.
        if (focused) {
            requestAnimationFrame(() => {
                const again = document.querySelector(
                    place.matches(".tabstrip-tab")
                        ? `.tabstrip-tab[data-id="${id}"]`
                        : `.session-row[data-pin][data-id="${id}"] > .session`,
                );

                if (again && !again.contains(document.activeElement)) {
                    again.focus();
                }
            });
        }
    }

    return true;
}
