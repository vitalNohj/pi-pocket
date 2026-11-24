export class HttpError extends Error {
    readonly status: number;
    readonly code: string;

    constructor(status: number, code: string, message: string) {
        super(message);
        this.status = status;
        this.code = code;
    }
}

export function errorBody(error: HttpError) {
    return {
        error: {
            message: error.message,
            type: error.status < 500 ? "invalid_request_error" : "server_error",
            code: error.code,
        },
    };
}

export function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}
