// The Artifact viewer's picker: the session's artifacts, newest first, variations together, one tap from one to the
// next. It looks and works like the Design canvas's picker (`src/server/extensions/design/picker.js`), whose module the
// app cannot import (an extension can be off), so it is drawn here with the app's own tokens.
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { BOTTOM_SHEETS, html, Icon, timeAgo } from "../ui.js";

/** The artifact types the viewer shows. */
const VIEWABLE = new Set(["html", "markdown", "svg"]);
/** Above this many, a search field heads the list (as Design's). */
const SEARCH_FROM = 8;
/** Design's mark for a group of variations. */
const LAYERS = "M12 3l9 5-9 5-9-5 9-5z M3 13l9 5 9-5 M3 17l9 5 9-5";

const newest = (artifact) => artifact.versions.at(-1)?.createdAt ?? 0;

/** The session's artifacts that the viewer can show, newest first. */
export function viewableArtifacts(artifacts) {
    return artifacts
        .filter((each) => VIEWABLE.has(each.type) && each.versions.length > 0)
        .sort((a, b) => newest(b) - newest(a));
}

/**
 * The list's rows for what is typed (`words`, lowercase): an artifact on its own where it comes, and each group under
 * its name where its newest member comes, as `{ header }` and then its members.
 */
export function pickerRows(artifacts, words) {
    const shown = artifacts.filter(
        (each) =>
            words === "" ||
            each.title.toLowerCase().includes(words) ||
            each.id.includes(words) ||
            (each.group ?? "").includes(words),
    );
    const rows = [];
    const grouped = new Set();

    for (const each of shown) {
        if (each.group && !grouped.has(each.group)) {
            grouped.add(each.group);
            rows.push({ header: each.group });
            rows.push(...shown.filter((other) => other.group === each.group));
        } else if (!each.group) {
            rows.push(each);
        }
    }

    return rows;
}

/** The button that opens the picker: what it is and how many there are; the title shows in the middle of the head. */
export function ArtifactPickerButton({ count, open, onOpen, buttonRef }) {
    return html`<button
        ref=${buttonRef}
        type="button"
        class="viewer-picker"
        aria-haspopup="dialog"
        aria-expanded=${open}
        aria-label=${`Artifacts in this session: ${count}. Choose one to show`}
        title="Choose an artifact"
        onClick=${onOpen}
    >
        <${Icon} name="artifact" size=${16} />
        <span class="viewer-picker-label">Artifacts</span>
        <span class="viewer-picker-count mono">${count}</span>
        <${Icon} name="down" size=${14} />
    </button>`;
}

/**
 * The picker's card over the viewer, with a scrim that closes it. Esc closes it too, Tab stays inside it, and focus comes
 * back to the button that opened it (`opener`, a ref: a click does not focus a button in every browser, Safari's for one).
 * On a phone it is a bottom sheet; otherwise it hangs under the button. Choosing an artifact opens its newest version.
 */
export function ArtifactPicker({ artifacts, current, onChoose, onClose, opener }) {
    const card = useRef(null);
    /** What last had focus in the card, and where it was among the stops: a live update can take it away. */
    const focused = useRef({ element: null, at: 0 });
    const [query, setQuery] = useState("");
    const searchable = artifacts.length >= SEARCH_FROM;
    // What was typed counts only while the search shows: one gone (fewer artifacts now) filters nothing out of sight.
    const words = searchable ? query.trim().toLowerCase() : "";
    const rows = pickerRows(artifacts, words);
    const sheet = BOTTOM_SHEETS.matches;
    const anchor = sheet ? null : opener?.current?.getBoundingClientRect();

    // Before the first paint, so that an Esc right after the tap that opened it already closes it.
    useLayoutEffect(() => {
        const element = card.current;
        const button = opener?.current;

        const onKey = (event) => {
            if (event.key === "Escape" && !event.isComposing) {
                event.preventDefault();
                event.stopPropagation();
                onClose();
            } else if (event.key === "Tab" && !element.contains(document.activeElement)) {
                // Focus is out of the card (nothing should put it there): Tab brings it back, never past the scrim.
                event.preventDefault();
                refocus();
            }
        };

        document.addEventListener("keydown", onKey, true);

        // Focus goes in: to the search, except on a touch screen, where it would pop up the keyboard; else to the artifact
        // shown, which then scrolls into view. The search sits above the list in the same scroller: with focus there, the
        // list stays at its top, so the field the keys go to stays in view.
        const search = element?.querySelector(".viewer-pick-search");
        const shown = element?.querySelector('.viewer-pick-item[aria-current="true"]');
        const touch = matchMedia("(pointer: coarse)").matches;
        const target = search && !touch ? search : (shown ?? element);

        target?.focus({ preventScroll: true });

        if (target === shown) {
            shown.scrollIntoView({ block: "nearest" });
        }

        return () => {
            document.removeEventListener("keydown", onKey, true);

            if (button instanceof HTMLElement && button.isConnected) {
                button.focus({ preventScroll: true });
            }
        };
    }, []);

    const stopsOf = () => [
        ...card.current.querySelectorAll(".viewer-pick-search, .viewer-pick-item"),
    ];

    // Focus back into the card, where it was: the stop now at the same place, else the card itself.
    const refocus = () => {
        const stops = stopsOf();
        const target = stops[Math.min(focused.current.at, stops.length - 1)] ?? card.current;

        target?.focus({ preventScroll: true });

        if (target && target !== card.current) {
            reveal(target);
        }
    };

    // Scroll the card, and only the card, so that `element` shows whole in it: the page around it stays where it is.
    const reveal = (element) => {
        const box = card.current.getBoundingClientRect();
        const at = element.getBoundingClientRect();
        const pad = parseFloat(getComputedStyle(card.current).paddingTop) || 0;

        if (at.top < box.top + pad) {
            card.current.scrollTop -= box.top + pad - at.top;
        } else if (at.bottom > box.bottom - pad) {
            card.current.scrollTop += at.bottom - (box.bottom - pad);
        }
    };

    const onFocusIn = (event) => {
        focused.current = {
            element: event.target,
            at: Math.max(0, stopsOf().indexOf(event.target)),
        };
    };

    // After each draw: when the list changed under it (an artifact deleted, the search gone below eight) and took the
    // focused control away, focus goes back into the card. A control that is still there keeps it.
    useLayoutEffect(() => {
        const { element } = focused.current;

        if (element && !element.isConnected && !card.current?.contains(document.activeElement)) {
            refocus();
        }
    });

    // Up and Down move between the search and the rows; Home and End go to the first and the last row. Tab and Shift+Tab
    // go round them and never out of the card: what is under the scrim (the head's buttons, the artifact's frame, where Esc
    // would not reach the picker) stays out of reach while it is open.
    const onKeyDown = (event) => {
        const stops = stopsOf();
        const at = stops.indexOf(document.activeElement);

        if (event.key === "Tab" && !event.altKey && !event.ctrlKey && !event.metaKey) {
            event.preventDefault();

            if (stops.length === 0) {
                card.current.focus({ preventScroll: true });
            } else if (at === -1) {
                stops[event.shiftKey ? stops.length - 1 : 0].focus();
            } else {
                stops[(at + (event.shiftKey ? -1 : 1) + stops.length) % stops.length].focus();
            }

            return;
        }

        if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
            return;
        }

        const inSearch = document.activeElement?.classList.contains("viewer-pick-search");

        if (stops.length === 0 || (inSearch && (event.key === "Home" || event.key === "End"))) {
            return;
        }

        const next =
            event.key === "Home"
                ? 0
                : event.key === "End"
                  ? stops.length - 1
                  : Math.max(
                        0,
                        Math.min(stops.length - 1, at + (event.key === "ArrowDown" ? 1 : -1)),
                    );

        event.preventDefault();
        stops[next].focus();
    };

    const style = anchor
        ? `top:${Math.round(anchor.bottom + 6)}px;left:${Math.round(Math.max(8, anchor.left))}px`
        : undefined;

    return html`<div class="viewer-pick-layer" data-sheet=${sheet}>
        <div class="viewer-pick-scrim" onClick=${onClose}></div>
        <div
            class="viewer-pick"
            data-sheet=${sheet}
            style=${style}
            role="dialog"
            aria-label="Artifacts"
            tabindex="-1"
            ref=${card}
            onFocusIn=${onFocusIn}
            onKeyDown=${onKeyDown}
        >
            ${
                searchable &&
                html`<input
                    class="viewer-pick-search"
                    type="search"
                    placeholder="Find an artifact"
                    aria-label="Find an artifact"
                    value=${query}
                    onInput=${(event) => setQuery(event.currentTarget.value)}
                />`
            }
            <ul class="viewer-pick-list" aria-label="Artifacts">
                ${rows.map((row) =>
                    row.header
                        ? html`<li class="viewer-pick-head" key=${`g:${row.header}`}>
                              <${Icon} path=${LAYERS} size=${13} /> ${row.header}
                          </li>`
                        : html`<li key=${row.id}>
                              <button
                                  type="button"
                                  aria-current=${row.id === current}
                                  class=${`viewer-pick-item ${row.id === current ? "on" : ""} ${row.group ? "in-group" : ""}`}
                                  onClick=${() => (row.id === current ? onClose() : onChoose(row.id))}
                              >
                                  <span class="viewer-pick-main">
                                      <strong>${row.title}</strong>
                                      <span class="muted small mono"
                                          >${row.id} · v${row.versions.at(-1).version} ·
                                          ${timeAgo(newest(row))}</span
                                      >
                                  </span>
                                  ${row.type !== "html" && html`<span class="viewer-pick-chip">${row.type}</span>`}
                                  ${row.kind === "deck" && html`<span class="viewer-pick-chip">deck</span>`}
                                  ${row.id === current && html`<${Icon} name="check" size=${15} />`}
                              </button>
                          </li>`,
                )}
                ${
                    rows.length === 0 &&
                    html`<li class="muted small viewer-pick-empty">
                        ${words === "" ? "No artifacts in this session." : "Nothing by that name."}
                    </li>`
                }
            </ul>
        </div>
    </div>`;
}
