// Types for web/computer-shapes.js, which the server imports to check a computer's chosen shape and to give a newly
// linked computer a free one (src/server/config.ts).
export interface ComputerShape {
    id: string;
    name: string;
    w: number;
    h: number;
    cx: number;
    cy: number;
    d: string;
}
export declare const COMPUTER_SHAPES: readonly ComputerShape[];
export declare const SHAPE_IDS: readonly string[];
export declare const SERVER_SHAPE: "square";
export declare const RUNNER_SHAPE: "triangle";
export declare function isShapeId(value: unknown): value is string;
export declare function defaultShape(linked: boolean): string;
export declare function freeShape(used: Iterable<string>): string;
