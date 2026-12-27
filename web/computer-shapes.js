// The shapes a computer's sessions are marked with, in the session list and wherever a session's state mark is drawn.
// Data only, kept like an icon's path: the page draws from it (state-mark.js), and the server reads the ids to check a
// chosen shape and to give a new computer a free one (src/server/config.ts).
//
// Each shape is at its true size: a box of `w` × `h` CSS pixels (12 at most), its outline `d` inside that box, and its
// center of mass (`cx`, `cy`), which the states are drawn around. All are filled to about the same area (70 px²; the
// square is 9 × 9), so no computer's mark looks a size larger than another's.
//
// The order is the picker's order, and the order a newly linked computer takes a free shape in. The circle is first:
// it is this server's until someone chooses another (`SERVER_SHAPE`). The look-alikes (heptagon, octagon: close to a
// circle at this size) come last.

/** @typedef {{ id: string, name: string, w: number, h: number, cx: number, cy: number, d: string }} ComputerShape */

/** @type {readonly ComputerShape[]} */
export const COMPUTER_SHAPES = Object.freeze([
    {
        id: "circle",
        name: "Circle",
        w: 10,
        h: 10,
        cx: 5,
        cy: 5,
        d: "M9.722 5A4.722 4.722 0 0 1 0.278 5A4.722 4.722 0 0 1 9.722 5Z",
    },
    {
        id: "square",
        name: "Square",
        w: 9,
        h: 9,
        cx: 4.5,
        cy: 4.5,
        d: "M1.25 0L7.75 0Q9 0 9 1.25L9 7.75Q9 9 7.75 9L1.25 9Q0 9 0 7.75L0 1.25Q0 0 1.25 0Z",
    },
    {
        id: "triangle",
        name: "Triangle",
        w: 12,
        h: 11,
        cx: 6,
        cy: 6.912,
        d: "M7.093 1.279L11.297 8.847Q12.329 10.704 10.204 10.704L1.796 10.704Q-0.329 10.704 0.703 8.847L4.907 1.279Q6 -0.688 7.093 1.279Z",
    },
    {
        id: "diamond",
        name: "Diamond",
        w: 12,
        h: 12,
        cx: 6,
        cy: 6,
        d: "M6.884 0.923L11.077 5.116Q11.961 6 11.077 6.884L6.884 11.077Q6 11.961 5.116 11.077L0.923 6.884Q0.039 6 0.923 5.116L5.116 0.923Q6 0.039 6.884 0.923Z",
    },
    {
        id: "hexagon",
        name: "Hexagon",
        w: 10,
        h: 11,
        cx: 5,
        cy: 5.5,
        d: "M5.625 0.653L8.885 2.535Q9.51 2.896 9.51 3.618L9.51 7.382Q9.51 8.104 8.885 8.465L5.625 10.347Q5 10.708 4.375 10.347L1.115 8.465Q0.49 8.104 0.49 7.382L0.49 3.618Q0.49 2.896 1.115 2.535L4.375 0.653Q5 0.292 5.625 0.653Z",
    },
    {
        id: "star",
        name: "Star",
        w: 12,
        h: 11,
        cx: 6,
        cy: 6.025,
        d: "M7.039 1.06L7.787 2.576Q8.078 3.165 8.728 3.259L10.401 3.503Q12.724 3.84 11.043 5.479L9.833 6.659Q9.362 7.117 9.473 7.765L9.759 9.431Q10.156 11.745 8.078 10.652L6.582 9.866Q6 9.56 5.418 9.866L3.922 10.652Q1.844 11.745 2.241 9.431L2.527 7.765Q2.638 7.117 2.167 6.659L0.957 5.479Q-0.724 3.84 1.599 3.503L3.272 3.259Q3.922 3.165 4.213 2.576L4.961 1.06Q6 -1.045 7.039 1.06Z",
    },
    {
        id: "plus",
        name: "Plus",
        w: 11,
        h: 11,
        cx: 5.5,
        cy: 5.5,
        d: "M4.708 0.127L6.292 0.127Q7.542 0.127 7.542 1.377L7.542 2.208Q7.542 3.458 8.792 3.458L9.623 3.458Q10.873 3.458 10.873 4.708L10.873 6.292Q10.873 7.542 9.623 7.542L8.792 7.542Q7.542 7.542 7.542 8.792L7.542 9.623Q7.542 10.873 6.292 10.873L4.708 10.873Q3.458 10.873 3.458 9.623L3.458 8.792Q3.458 7.542 2.208 7.542L1.377 7.542Q0.127 7.542 0.127 6.292L0.127 4.708Q0.127 3.458 1.377 3.458L2.208 3.458Q3.458 3.458 3.458 2.208L3.458 1.377Q3.458 0.127 4.708 0.127Z",
    },
    {
        id: "pentagon",
        name: "Pentagon",
        w: 10,
        h: 10,
        cx: 5,
        cy: 5.387,
        d: "M5.735 0.469L9.45 3.169Q10.185 3.702 9.905 4.566L8.485 8.934Q8.205 9.798 7.296 9.798L2.704 9.798Q1.795 9.798 1.515 8.934L0.095 4.566Q-0.185 3.702 0.55 3.169L4.265 0.469Q5 -0.065 5.735 0.469Z",
    },
    {
        id: "trapezoid",
        name: "Trapezoid",
        w: 12,
        h: 8,
        cx: 6,
        cy: 4.324,
        d: "M3.484 0.237L8.516 0.237Q9.399 0.237 9.694 1.069L11.478 6.095Q12.07 7.763 10.3 7.763L1.7 7.763Q-0.07 7.763 0.522 6.095L2.306 1.069Q2.601 0.237 3.484 0.237Z",
    },
    {
        id: "triangle-down",
        name: "Triangle down",
        w: 12,
        h: 11,
        cx: 6,
        cy: 4.088,
        d: "M1.796 0.296L10.204 0.296Q12.329 0.296 11.297 2.153L7.093 9.721Q6 11.688 4.907 9.721L0.703 2.153Q-0.329 0.296 1.796 0.296Z",
    },
    {
        id: "shield",
        name: "Shield",
        w: 9,
        h: 11,
        cx: 4.5,
        cy: 4.693,
        d: "M1.354 0.462L7.646 0.462Q8.896 0.462 8.896 1.712L8.896 3.099A8.791 8.791 0 0 1 5.109 10.327Q4.5 10.749 3.891 10.327A8.791 8.791 0 0 1 0.104 3.099L0.104 1.712Q0.104 0.462 1.354 0.462Z",
    },
    {
        id: "drop",
        name: "Drop",
        w: 9,
        h: 12,
        cx: 4.5,
        cy: 6.701,
        d: "M5.552 1.002L8.176 5.087A4.37 4.37 0 1 1 0.824 5.087L3.448 1.002Q4.5 -0.635 5.552 1.002Z",
    },
    {
        id: "pill",
        name: "Pill",
        w: 12,
        h: 7,
        cx: 6,
        cy: 3.5,
        d: "M3.377 0.162L8.623 0.162A3.338 3.338 0 0 1 8.623 6.838L3.377 6.838A3.338 3.338 0 0 1 3.377 0.162Z",
    },
    {
        id: "dome",
        name: "Dome",
        w: 12,
        h: 8,
        cx: 6,
        cy: 4.465,
        d: "M0.361 5.916A5.639 5.639 0 0 1 11.639 5.916L11.639 6.818Q11.639 7.721 10.737 7.721L1.263 7.721Q0.361 7.721 0.361 6.818L0.361 5.916Z",
    },
    {
        id: "hourglass",
        name: "Hourglass",
        w: 9,
        h: 12,
        cx: 4.5,
        cy: 6,
        d: "M1.791 0.194L7.209 0.194Q9.493 0.194 8.262 2.117L6.209 5.326Q5.777 6 6.209 6.674L8.262 9.883Q9.493 11.806 7.209 11.806L1.791 11.806Q-0.493 11.806 0.738 9.883L2.791 6.674Q3.223 6 2.791 5.326L0.738 2.117Q-0.493 0.194 1.791 0.194Z",
    },
    {
        id: "chevron",
        name: "Chevron",
        w: 12,
        h: 11,
        cx: 6,
        cy: 5.708,
        d: "M6.884 0.924L11.634 5.674Q12 6.04 12 6.558L12 9.06Q12 11.56 10.232 9.792L6.884 6.444Q6 5.56 5.116 6.444L1.768 9.792Q0 11.56 0 9.06L0 6.558Q0 6.04 0.366 5.674L5.116 0.924Q6 0.04 6.884 0.924Z",
    },
    {
        id: "parallelogram",
        name: "Parallelogram",
        w: 12,
        h: 8,
        cx: 6,
        cy: 4,
        d: "M4.164 0.087L10.499 0.087Q12.521 0.087 11.617 1.896L8.954 7.222Q8.608 7.913 7.836 7.913L1.501 7.913Q-0.521 7.913 0.383 6.104L3.046 0.778Q3.392 0.087 4.164 0.087Z",
    },
    {
        id: "crescent",
        name: "Crescent",
        w: 11,
        h: 12,
        cx: 4.274,
        cy: 6.995,
        d: "M10.239 10.484A6.055 6.055 0 1 1 4.674 0.095Q6.65 -0.43 5.417 1.724A4.844 4.844 0 0 0 9.295 8.963Q11.772 9.13 10.239 10.484Z",
    },
    {
        id: "heptagon",
        name: "Heptagon",
        w: 10,
        h: 10,
        cx: 5,
        cy: 5.186,
        d: "M5.542 0.377L8.422 1.763Q8.964 2.025 9.098 2.611L9.809 5.727Q9.943 6.314 9.568 6.785L7.575 9.283Q7.2 9.754 6.598 9.754L3.402 9.754Q2.8 9.754 2.425 9.283L0.432 6.785Q0.057 6.314 0.191 5.727L0.902 2.611Q1.036 2.025 1.578 1.763L4.458 0.377Q5 0.116 5.542 0.377Z",
    },
    {
        id: "octagon",
        name: "Octagon",
        w: 10,
        h: 10,
        cx: 5,
        cy: 5,
        d: "M7.273 0.761L9.239 2.727Q9.605 3.093 9.605 3.61L9.605 6.39Q9.605 6.907 9.239 7.273L7.273 9.239Q6.907 9.605 6.39 9.605L3.61 9.605Q3.093 9.605 2.727 9.239L0.761 7.273Q0.395 6.907 0.395 6.39L0.395 3.61Q0.395 3.093 0.761 2.727L2.727 0.761Q3.093 0.395 3.61 0.395L6.39 0.395Q6.907 0.395 7.273 0.761Z",
    },
]);

/** Every shape's id, in the picker's order. */
export const SHAPE_IDS = Object.freeze(COMPUTER_SHAPES.map((shape) => shape.id));

/** The shape of this server's sessions until someone chooses another. */
export const SERVER_SHAPE = "circle";

/** The shape of a linked computer's sessions until someone chooses another. */
export const RUNNER_SHAPE = "triangle";

/** Whether `value` is a shape's id. */
export function isShapeId(value) {
    return typeof value === "string" && SHAPE_IDS.includes(value);
}

/** The shape a computer has when none is stored for it: the server's circle, a linked computer's triangle. */
export function defaultShape(linked) {
    return linked ? RUNNER_SHAPE : SERVER_SHAPE;
}

/**
 * The shape for a newly linked computer: the first that no computer has (`used`: the shapes of all of them, this
 * server's too). All taken: the linked computers' default, since two computers may share a shape.
 */
export function freeShape(used) {
    const taken = new Set(used);

    return SHAPE_IDS.find((id) => !taken.has(id)) ?? RUNNER_SHAPE;
}
