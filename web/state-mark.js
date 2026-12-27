// A session's state mark: its computer's shape (computer-shapes.js), in its folder's color, drawn in the form of its
// state. One drawing for every computer: each state is made from the shape's outline by one rule, so a new shape needs
// only its outline.
//
// The mark is one element. Its color is its background, and a mask gives it the form: the masks, one per shape and
// state, are svg images made here once from the shapes' data and kept as CSS variables on `[data-computer-shape]`; the
// rules that use them are in style.css (`.state-mark`). A mask cuts a true hole, so an outline shows the row's own
// background, whatever it is.
import { COMPUTER_SHAPES, defaultShape, isShapeId, SERVER_SHAPE } from "./computer-shapes.js";
import { html } from "./ui.js";

/** The outline's width in the read and limit-wait states. */
const LINE = 1.5;
/** The layout box every mark keeps, whatever its shape's size: text beside it lines up from row to row. */
const BOX = 8;

const n = (value) => String(Math.round(value * 1000) / 1000);

/** An svg as a CSS image: what it paints is what the mark shows. */
function image(shape, content) {
    const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 ${shape.w} ${shape.h}'>${content}</svg>`;

    return `url("data:image/svg+xml,${svg.replace(/[%#<>]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)}")`;
}

/** The masks of one shape, by state. Each state is drawn round the shape's center of mass (`cx`, `cy`). */
function masks(shape) {
    const { w, h, d, cx, cy } = shape;
    const clip = `<clipPath id='c'><path d='${d}'/></clipPath>`;
    // A line of twice the width, cut by the shape: it lies inside the outline, and the middle stays a hole.
    const outline = `<path d='${d}' fill='none' stroke='#000' stroke-width='${n(LINE * 2)}' stroke-linejoin='round' clip-path='url(#c)'/>`;
    // The four quarters round the center, a pixel apart; each reaches past the box, and the shape cuts it.
    const quarters = [
        [-1, -1, cx - 0.5, cy - 0.5],
        [cx + 0.5, -1, w + 1, cy - 0.5],
        [cx + 0.5, cy + 0.5, w + 1, h + 1],
        [-1, cy + 0.5, cx - 0.5, h + 1],
    ]
        .map(
            ([x0, y0, x1, y1]) =>
                `<rect x='${n(x0)}' y='${n(y0)}' width='${n(Math.max(0, x1 - x0))}' height='${n(Math.max(0, y1 - y0))}'/>`,
        )
        .join("");
    // A cross of two 2px lines through the center, running out past the shape's sides.
    const cross = `M${n(cx - 20)} ${n(cy - 20)}L${n(cx + 20)} ${n(cy + 20)}M${n(cx - 20)} ${n(cy + 20)}L${n(cx + 20)} ${n(cy - 20)}`;

    return {
        fresh: image(shape, `<path d='${d}'/>`),
        seen: image(shape, `${clip}${outline}`),
        limited: image(shape, `${clip}${outline}<circle cx='${n(cx)}' cy='${n(cy)}' r='1.4'/>`),
        // A pause sign: two bars 3.5px wide, 2px apart.
        waiting: image(
            shape,
            `${clip}<g clip-path='url(#c)'><rect x='${n(cx - 4.5)}' y='-1' width='3.5' height='${h + 2}'/><rect x='${n(cx + 1)}' y='-1' width='3.5' height='${h + 2}'/></g>`,
        ),
        failed: image(
            shape,
            `<mask id='m' maskUnits='userSpaceOnUse' x='-4' y='-4' width='${w + 8}' height='${h + 8}'><rect x='-4' y='-4' width='${w + 8}' height='${h + 8}' fill='#fff'/><path d='${cross}' stroke='#000' stroke-width='2'/></mask><path d='${d}' mask='url(#m)'/>`,
        ),
        working: image(shape, `${clip}<g clip-path='url(#c)'>${quarters}</g>`),
    };
}

/**
 * One shape's CSS variables: its size, the margins that keep its layout box at `BOX` on whole pixels (a half pixel
 * blurs the cross and the bars), its center as a share of its box (where the working quarters meet), and its masks.
 */
function variables(shape) {
    const left = Math.floor((BOX - shape.w) / 2);
    const top = Math.floor((BOX - shape.h) / 2);
    const drawn = masks(shape);

    return [
        `--mark-w:${shape.w}px`,
        `--mark-h:${shape.h}px`,
        `--mark-margin:${top}px ${BOX - shape.w - left}px ${BOX - shape.h - top}px ${left}px`,
        `--mark-cx:${n((shape.cx / shape.w) * 100)}%`,
        `--mark-cy:${n((shape.cy / shape.h) * 100)}%`,
        ...Object.entries(drawn).map(([state, mask]) => `--mark-${state}:${mask}`),
    ].join(";");
}

/**
 * The style sheet of every shape, in the app's own layer, so a theme's rules still win. A mark without a shape (one an
 * extension or an older page drew) gets the one a computer has when nobody chose: this server's, the circle.
 */
export function shapeStyles() {
    return `@layer pocket{${COMPUTER_SHAPES.map(
        (shape) =>
            `${shape.id === SERVER_SHAPE ? ".state-mark," : ""}.state-mark[data-computer-shape="${shape.id}"]{${variables(shape)}}`,
    ).join("")}}`;
}

if (typeof document !== "undefined" && document.getElementById("computer-shapes") === null) {
    const style = document.createElement("style");

    style.id = "computer-shapes";
    style.textContent = shapeStyles();
    document.head.append(style);
}

/**
 * The shape of a session's mark, and whether it runs on a linked computer: the list says a computer's shape with each
 * of its sessions when it is not the default of its kind (`computerShape`; `src/server/app.ts`). A shape this page does
 * not know (a newer server's) falls back to the default too.
 */
export function markOf(session) {
    const remote = Boolean(session?.runner);
    const shape = session?.computerShape;

    return { shape: isShapeId(shape) ? shape : defaultShape(remote), remote };
}

/**
 * A state mark. `shape` and `remote` come from `markOf`; `state` is the form: fresh, seen, working, waiting, limited,
 * failed, or "failed seen". `color` is its folder's; `label` names the state to a screen reader, and without one the
 * mark is decoration. `big` draws it at twice its size with no margins, for a picker.
 */
export function StateMark({
    shape,
    remote = false,
    state,
    color,
    offline = false,
    big = false,
    part,
    label,
    title,
}) {
    return html`<span
        class=${`state-mark ${remote ? "remote " : ""}${offline ? "offline " : ""}${big ? "big " : ""}${state}`}
        data-computer-shape=${shape}
        data-part=${part}
        title=${title}
        style=${color === undefined ? undefined : `--folder:${color}`}
        role=${label ? "img" : undefined}
        aria-label=${label || undefined}
        aria-hidden=${label ? undefined : "true"}
    ></span>`;
}
