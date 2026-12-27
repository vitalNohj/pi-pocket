// The canvas: a design's page in the artifact sandbox frame (the same frame and bridge as the artifact viewer), scaled to
// fit, with the page's side of Design mode (inspect, edit text, tweaks, pins, slides) spoken through the bridge.
import { useArtifactBridge } from "/artifact-bridge.js";
import { nextZoom, percent, scaleOf, stepZoom, zoomOf, zoomWord } from "./devices.js";
import { checkOptions, pinsOfReport } from "./check.js";
import { pinsOf } from "./comments.js";
import { addEdit } from "./edits.js";
import { checkKey } from "./system-data.js";
import { forPage, normalizeKnobs, usable } from "./tweaks.js";

/** As the artifact viewer's frame (`web/sheets/viewers.js`): scripts and forms run; the app and its cookies are out of reach. */
export const SANDBOX =
    "allow-scripts allow-forms allow-modals allow-popups allow-pointer-lock allow-downloads";
export const ALLOW = "fullscreen; clipboard-write; accelerometer; gyroscope";

export const frameUrl = (conversation, id, version) =>
    `/a/${conversation}/${encodeURIComponent(id)}/${version}`;

const MIN_CROP = 160;
const CROP_PAD = 24;

/** The height of a frame of `size` that shows no more than the page's content (`crop`: 0 when it is not known). */
const shownHeight = (size, crop) => (crop > 0 && crop < size.h ? Math.max(crop, MIN_CROP) : size.h);
const NO_KNOBS = [];
const NO_VALUES = {};
/** The bridge takes at most 100 values in one message. */
const BATCH = 100;
const num = (value) => typeof value === "number" && Number.isFinite(value);
/** `.dsn-scroll`'s padding round the stage: 16 on each side, and room for the zoom bar below. */
const PAD_X = 32;
const PAD_Y = 16 + 56;

/** Where Space is typed or presses something, not held to pan: a button of the canvas itself (the zoom bar) pans. */
const typing = (target, room) =>
    target instanceof Element &&
    (target.isContentEditable ||
        target.closest("input, textarea, select, [contenteditable]") !== null ||
        (target.closest("button, summary, a[href]") !== null && !room?.contains(target)));

export function createCanvas(env) {
    const { pocket, store, data, parts } = env;
    const { html, useEffect, useRef, useState } = pocket;
    const { Ico, useSize } = parts;

    /** A page at its own size, scaled by `scale`: the box takes the scaled room, the frame inside the full one. */
    function Stage({ size, scale, children, label, crop }) {
        const shown = shownHeight(size, crop);

        return html`<div
            class="dsn-stage"
            style=${`width:${Math.round(size.w * scale)}px;height:${Math.round(shown * scale)}px`}
            title=${label}
        >
            <div
                class="dsn-stage-in"
                style=${`width:${size.w}px;height:${size.h}px;transform:scale(${scale})`}
            >
                ${children}
            </div>
        </div>`;
    }

    /** A frame that only shows (compare, thumbnails, the deck's present mode before it is wired): no bridge. */
    function Still({ src, title, interactive = true, lazy = false }) {
        return html`<iframe
            class="dsn-frame"
            src=${src}
            sandbox=${SANDBOX}
            allow=${ALLOW}
            title=${title}
            loading=${lazy ? "lazy" : "eager"}
            style=${interactive ? "" : "pointer-events:none"}
            tabindex=${interactive ? undefined : "-1"}
        ></iframe>`;
    }

    /** The zoom, the size, and the backdrop: a small bar over the canvas. */
    function ZoomBar({ s, size, scale }) {
        const dark = s.backdrop === "dark" || (s.backdrop === "auto" && env.darkTheme());
        const narrow = env.sizeClass(s) === "narrow";
        const zoom = zoomOf(s.zoom, narrow);
        const following = zoom === "width" || zoom === "fit";

        return html`<div class="dsn-zoom" role="group" aria-label="Zoom">
            <button
                type="button"
                title="Zoom out"
                aria-label="Zoom out"
                onClick=${() => env.setZoom(stepZoom(scale, -1))}
            >
                <${Ico} name="minus" size=${14} />
            </button>
            <button
                type="button"
                class="dsn-zoom-value"
                title=${
                    zoom === "width"
                        ? "Fit width (tap for fit page)"
                        : zoom === "fit"
                          ? "Fit page (tap for 100%)"
                          : "Tap to fit"
                }
                onClick=${() => env.setZoom(nextZoom(following ? zoom : 1, narrow))}
            >
                ${zoomWord(zoom)}${percent(scale)}
            </button>
            <button
                type="button"
                title="Zoom in"
                aria-label="Zoom in"
                onClick=${() => env.setZoom(stepZoom(scale, 1))}
            >
                <${Ico} name="plus" size=${14} />
            </button>
            <span class="dsn-zoom-size mono">${size.w}×${size.h}</span>
            <button
                type="button"
                title=${dark ? "Light backdrop" : "Dark backdrop"}
                aria-label=${dark ? "Light backdrop" : "Dark backdrop"}
                onClick=${() => env.setBackdrop(dark ? "light" : "dark")}
            >
                <${Ico} name=${dark ? "sun" : "moon"} size=${14} />
            </button>
        </div>`;
    }

    /**
     * Moving round a page that is bigger than the room, in Preview: a drag on the canvas round it, or with Space held or
     * the middle button anywhere. Over the frame, a layer takes the drag while Space is held or a drag goes on, so the
     * page's own links and buttons keep their clicks. `pan` says the page is bigger than the room, in Preview.
     */
    function usePan(room, pan) {
        const [space, setSpace] = useState(false);
        const [drag, setDrag] = useState(false);
        const held = useRef(null);
        const live = useRef(pan);
        const spaced = useRef(false);

        live.current = pan;

        const box = () => room.current?.querySelector(".dsn-scroll");

        const begin = (event) => {
            const target = event.currentTarget;

            event.preventDefault();
            held.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
            target.setPointerCapture?.(event.pointerId);
            setDrag(true);
        };

        const move = (event) => {
            const at = held.current;

            if (at === null || event.pointerId !== at.id) {
                return;
            }

            box()?.scrollBy(at.x - event.clientX, at.y - event.clientY);
            at.x = event.clientX;
            at.y = event.clientY;
        };

        const end = (event) => {
            if (held.current !== null && event.pointerId === held.current.id) {
                held.current = null;
                setDrag(false);
            }
        };

        // On the canvas round the page (not its scrollbars): a left or middle drag, with a mouse or a pen.
        const onBoxDown = (event) => {
            const scroller = event.currentTarget;
            const edge = scroller.getBoundingClientRect();
            const inside =
                event.clientX - edge.left - scroller.clientLeft < scroller.clientWidth &&
                event.clientY - edge.top - scroller.clientTop < scroller.clientHeight;

            if (
                live.current &&
                event.pointerType !== "touch" &&
                (event.button === 1 || (event.button === 0 && event.target === scroller && inside))
            ) {
                begin(event);
            }
        };

        // Space from this window: when the canvas is under the pointer and nothing takes the key as text.
        useEffect(() => {
            const down = (event) => {
                if (
                    event.key === " " &&
                    live.current &&
                    !event.ctrlKey &&
                    !event.metaKey &&
                    !event.altKey &&
                    !typing(event.target, room.current) &&
                    room.current?.matches(":hover")
                ) {
                    event.preventDefault();
                    spaced.current = true;
                    setSpace(true);
                }
            };

            const up = (event) => {
                if (event.key === " ") {
                    // A button that Space went down on is not pressed when it comes up.
                    if (spaced.current) {
                        event.preventDefault();
                    }

                    spaced.current = false;
                    setSpace(false);
                }
            };

            const lost = () => {
                spaced.current = false;
                setSpace(false);
            };

            window.addEventListener("keydown", down);
            window.addEventListener("keyup", up);
            window.addEventListener("blur", lost);

            return () => {
                window.removeEventListener("keydown", down);
                window.removeEventListener("keyup", up);
                window.removeEventListener("blur", lost);
            };
        }, []);

        useEffect(() => {
            if (!pan) {
                setSpace(false);
            }
        }, [pan]);

        const state = drag ? "drag" : pan && space ? "space" : pan ? "ready" : null;

        return {
            state,
            setSpace,
            onBoxDown,
            // No middle-button autoscroll while the middle button pans.
            onBoxMouseDown: (event) => event.button === 1 && live.current && event.preventDefault(),
            layer:
                state === "drag" || state === "space"
                    ? html`<div
                          class="dsn-pan"
                          aria-hidden="true"
                          onPointerDown=${(event) =>
                              event.pointerType !== "touch" &&
                              (event.button === 0 || event.button === 1) &&
                              begin(event)}
                          onPointerMove=${move}
                          onPointerUp=${end}
                          onPointerCancel=${end}
                          onMouseDown=${(event) => event.preventDefault()}
                      ></div>`
                    : null,
            move,
            end,
        };
    }

    /** The design's page, in the frame with the bridge, scaled to the room. */
    function CanvasView({ s, design, version, size, readOnly }) {
        const room = useRef(null);
        const frame = useRef(null);
        const roomSize = useSize(room);
        const [ready, setReady] = useState(0);
        const [loaded, setLoaded] = useState(false);
        const [content, setContent] = useState(0);
        const sent = useRef({ at: "", values: {} });
        // The slide to go back to once a page that loads again says it is a deck (`pocket-deck`).
        const pendingSlide = useRef(0);
        // The zoom bar floats over the bottom of the room: the page fits above it.
        const zoom = zoomOf(s.zoom, env.sizeClass(s) === "narrow");
        const checking = s.dock === "check";
        const crop = checking && content > 0 ? content + CROP_PAD : 0;
        const scale = scaleOf(
            zoom,
            { w: size.w, h: shownHeight(size, crop) },
            { w: roomSize.w, h: roomSize.h - 40 },
        );
        // Bigger than the room: across (a sideways wheel the page cannot use comes to the canvas), or either way (Preview pans).
        const wide = roomSize.w > 0 && Math.round(size.w * scale) + PAD_X > roomSize.w;
        const big =
            wide ||
            (roomSize.h > 0 && Math.round(shownHeight(size, crop) * scale) + PAD_Y > roomSize.h);
        const pan = usePan(room, big && s.mode === "view" && s.dock === null);
        const src = frameUrl(s.conversation, design.id, version);
        const key = `${src}#${s.reload}`;
        const notes = s.notes[design.id];
        const comments = notes?.comments ?? [];
        const check = checkOptions(s, env.canvasDark(s));
        const pins = s.mode === "comment" || s.dock === "comments" ? pinsOf(comments, version) : [];
        const targets = checking
            ? pinsOfReport(
                  s.checks[checkKey(design.id, version, check.mode, check.size)]?.report,
                  s.checkFocus,
              )
            : pins.map((comment, index) => ({
                  ...(comment.target.pid ? { pid: comment.target.pid } : {}),
                  selector: comment.target.selector,
                  label: index + 1,
              }));
        // The knobs are this frame's: a page that was just replaced has none until it says so.
        const knobs = s.knobsKey === key ? s.knobs : NO_KNOBS;
        const values = s.tweaks[design.id] ?? NO_VALUES;

        // What the page says: the module's own handlers, current at every call (the bridge keeps the latest ones).
        const hear = useRef(null);

        hear.current = (message) => {
            if (!message || typeof message !== "object") {
                return;
            }

            const state = store.get();

            if (message.type === "pocket-picked" && state.mode === "comment" && !readOnly) {
                store.set({
                    draft: { artifact: design.id, version, target: message.target },
                    dock: "comments",
                });
            } else if (
                message.type === "pocket-text-edited" &&
                state.mode === "edit" &&
                !readOnly &&
                message.target &&
                typeof message.before === "string" &&
                typeof message.after === "string"
            ) {
                const at = `${design.id}@${version}`;

                store.set((now) => ({
                    edits: {
                        ...now.edits,
                        [at]: addEdit(now.edits[at] ?? [], {
                            target: message.target,
                            before: message.before,
                            after: message.after,
                        }),
                    },
                }));
            } else if (message.type === "pocket-size") {
                setContent(message.height);
            } else if (message.type === "pocket-pin") {
                if (message.tap === true) {
                    const number = Number(message.label);

                    if (state.dock === "check" && Number.isInteger(number)) {
                        store.set({
                            checkFocus: { number, at: Date.now() },
                            checkSheet: Math.max(1, state.checkSheet),
                        });
                    }
                } else if (message.rect) {
                    // The room can be smaller than the frame: scroll it to the pin too.
                    const box = room.current?.querySelector(".dsn-scroll");
                    const stage = box?.querySelector(".dsn-stage");

                    if (box && stage) {
                        box.scrollTo({
                            top: Math.max(
                                0,
                                stage.offsetTop +
                                    (message.rect.y + message.rect.height / 2) * scale -
                                    box.clientHeight / 2,
                            ),
                            left: Math.max(
                                0,
                                stage.offsetLeft +
                                    (message.rect.x + message.rect.width / 2) * scale -
                                    box.clientWidth / 2,
                            ),
                            behavior: "smooth",
                        });
                    }
                }
            } else if (message.type === "pocket-scroll") {
                room.current?.querySelector(".dsn-scroll")?.scrollBy(message.dx, message.dy);
            } else if (message.type === "pocket-space") {
                pan.setSpace(message.down);
            } else if (message.type === "pocket-tweaks") {
                store.set({ knobs: normalizeKnobs(message.knobs), knobsKey: key });
            } else if (
                message.type === "pocket-deck" &&
                num(message.slides) &&
                message.slides > 0 &&
                num(message.current)
            ) {
                const slides = Math.min(500, Math.round(message.slides));
                const want = pendingSlide.current;
                let current = Math.max(0, Math.round(message.current));

                // A page that loaded again starts on its first slide: go back to the one the person was on, once.
                pendingSlide.current = 0;

                if (
                    want > 0 &&
                    want < slides &&
                    current !== want &&
                    send({ type: "pocket-goto", slide: want })
                ) {
                    current = want;
                }

                store.set({ deck: { slides, current }, slide: current });
            }
        };

        const bridge = useArtifactBridge(frame, {
            artifact: design.id,
            source: `the design “${design.title}”`,
            enabled: true,
            onMessage: (message) => hear.current(message),
            onReady: () => setReady((count) => count + 1),
        });
        const supported = typeof bridge?.send === "function";
        const send = (message) => (supported ? bridge.send(message) === true : false);

        // For other parts of the workspace (the slide strip, the dock): a way to talk to this frame.
        env.frame.current = {
            send,
            supported,
            goto: (slide) => send({ type: "pocket-goto", slide }),
        };

        useEffect(() => () => (env.frame.current = null), []);
        useEffect(() => void store.set({ bridge: supported }), [supported]);

        // A new page: what it said about itself is gone until it says it again.
        useEffect(() => {
            setLoaded(false);
            setContent(0);
            pendingSlide.current = store.get().slide;
            store.set({ knobs: [], deck: null });
        }, [key]);

        // The mode: the page's inspector for a comment, contenteditable text for an edit.
        useEffect(() => {
            send({ type: "pocket-inspect", on: s.mode === "comment" && !readOnly });
            send({ type: "pocket-edit-text", on: s.mode === "edit" && !readOnly });
        }, [ready, s.mode, readOnly]);

        // What the page passes on to the canvas: a sideways wheel it cannot use, and Space and the middle button to pan.
        const panDrag = pan.state !== null;

        useEffect(() => {
            send({ type: "pocket-pan", wheel: wide, drag: panDrag });
        }, [ready, wide, panDrag]);

        // Numbered pins on the elements that have open comments on this version.
        // (a tap on a finding again asks again: the key has the moment of it)
        const pinKey = `${checking ? (s.checkFocus?.at ?? "") : ""}\n${targets
            .map((target) => `${target.label}${target.selector}${target.reveal ? "!" : ""}`)
            .join("\n")}`;

        useEffect(() => {
            send({ type: "pocket-highlight", targets: targets.slice(0, 100) });
        }, [ready, pinKey]);

        // The saved tweaks, once the page has said what its knobs are and the server what was saved.
        useEffect(() => {
            if (knobs.length > 0 && notes?.loaded && s.tweaks[design.id] === undefined) {
                store.set((now) => ({
                    tweaks: { ...now.tweaks, [design.id]: usable(knobs, notes.tweaks) },
                }));
            }
        }, [knobs, notes?.loaded]);

        // Tweaks to the page: only what differs from what it was last told (a fresh page has been told nothing).
        useEffect(() => {
            if (sent.current.at !== `${key}:${ready}`) {
                sent.current = { at: `${key}:${ready}`, values: {} };
            }

            const out = {};
            const next = { ...sent.current.values };

            for (const knob of knobs) {
                const own = Object.hasOwn(values, knob.name);
                const want = own ? forPage(knob, values[knob.name]) : undefined;

                if (want !== sent.current.values[knob.name]) {
                    out[knob.name] = want === undefined ? forPage(knob, knob.value) : want;
                    next[knob.name] = want;
                }
            }

            if (Object.keys(out).length > 0 && send({ type: "pocket-tweak-set", values: out })) {
                sent.current.values = next;
            }
        }, [key, ready, knobs, values]);

        // Send only what differs from the last send; null removes a property.
        const sentVars = useRef({ at: "", vars: {} });
        const wanted = s.previewVars;

        useEffect(() => {
            if (sentVars.current.at !== `${key}:${ready}`) {
                sentVars.current = { at: `${key}:${ready}`, vars: {} };
            }

            const have = sentVars.current.vars;
            const out = {};

            for (const [name, css] of Object.entries(wanted)) {
                if (have[name] !== css) {
                    out[name] = css;
                }
            }

            for (const name of Object.keys(have)) {
                if (!Object.hasOwn(wanted, name)) {
                    out[name] = null;
                }
            }

            const names = Object.keys(out);

            if (names.length === 0) {
                return;
            }

            let all = true;

            for (let at = 0; at < names.length; at += BATCH) {
                const part = Object.fromEntries(
                    names.slice(at, at + BATCH).map((name) => [name, out[name]]),
                );

                all = send({ type: "pocket-tweak-set", values: part }) && all;
            }

            if (all) {
                sentVars.current.vars = { ...wanted };
            }
        }, [key, ready, wanted]);

        return html`<div
            class="dsn-canvas has-zoom"
            ref=${room}
            data-backdrop=${s.backdrop}
            data-mode=${s.mode}
            data-pan=${pan.state ?? undefined}
        >
            <div
                class="dsn-scroll"
                data-no-swipe
                onPointerDown=${pan.onBoxDown}
                onMouseDown=${pan.onBoxMouseDown}
                onPointerMove=${pan.move}
                onPointerUp=${pan.end}
                onPointerCancel=${pan.end}
            >
                <${Stage} size=${size} scale=${scale} label=${design.title} crop=${crop}>
                    <iframe
                        ref=${frame}
                        key=${key}
                        class=${`dsn-frame wait ${loaded ? "loaded" : ""}`}
                        src=${src}
                        style=${s.backdrop === "auto" ? undefined : `color-scheme:${s.backdrop}`}
                        sandbox=${SANDBOX}
                        allow=${ALLOW}
                        title=${design.title}
                        onLoad=${() => setLoaded(true)}
                    ></iframe>
                <//>
            </div>
            ${pan.layer}
            ${!loaded && html`<div class="dsn-loading"><${pocket.Spinner} label="Loading the design" /></div>`}
            ${
                s.mode === "comment" &&
                !s.draft &&
                html`<div class="dsn-hint" key=${s.mode}>
                    ${
                        supported
                            ? "Tap an element to comment"
                            : "Pointing needs the frame's inspector"
                    }
                </div>`
            }
            ${
                s.mode === "edit" &&
                html`<div class="dsn-hint" key=${s.mode}>
                    ${supported ? "Tap text to change it" : "Editing needs the frame's inspector"}
                </div>`
            }
            ${
                (roomSize.h === 0 || roomSize.h >= (s.dock === null ? 200 : 360)) &&
                html`<${ZoomBar} s=${s} size=${size} scale=${scale} />`
            }
        </div>`;
    }

    return { Stage, Still, CanvasView, ZoomBar };
}
