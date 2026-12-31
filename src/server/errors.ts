/** Errors the server reports to clients, and helpers for checking what clients send. */

/** An error with the HTTP status the client gets. Anything else becomes a 500. */
export class HttpError extends Error {
    readonly status: number;
    constructor(status: number, message: string) {
        super(message);
        this.status = status;
    }
}

/**
 * Why a fenced session (`app.ts` `fenced`, set by `linked-sessions.ts` `quiesce`) refuses new work: what every path
 * that would start some says, with status 409.
 */
export const FENCED =
    "Its lead stopped this session for good (fenced): nothing new starts here until the lead lifts the fence.";

/** A refusal whose fix is the agent's: choose a model from the owner's list that suits the work. */
export class ChooseModelError extends HttpError {
    readonly choose = true;
}

/** A request field that must be text when present: a wrong type is a 400 for the client, not a TypeError and a 500. */
export function optionalText(value: unknown, name: string): string | undefined {
    if (value === undefined || value === null) {
        return undefined;
    }

    if (typeof value !== "string") {
        throw new HttpError(400, `${name} must be text`);
    }

    return value;
}

export function optionalFlag(value: unknown, name: string): boolean | undefined {
    if (value === undefined || value === null) {
        return undefined;
    }

    if (typeof value !== "boolean") {
        throw new HttpError(400, `${name} must be true or false`);
    }

    return value;
}

/** The message of anything thrown. */
export function describe(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/** An error in words, from anything thrown: never a throw itself (an object's own `toString` may throw). */
export function safeDescribe(error: unknown): string {
    try {
        return String(describe(error));
    } catch {
        return "an error that cannot be shown";
    }
}
