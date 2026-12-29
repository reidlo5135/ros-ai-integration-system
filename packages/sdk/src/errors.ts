const CODES = [
    "INVALID_ARGUMENT",
    "INVALID_STATE",
    "NOT_FOUND",
    "NATIVE_LOAD_FAILED",
    "INTERNAL_ERROR",
] as const;

export type RaisSdkErrorCode = (typeof CODES)[number];

export class RaisSdkError extends Error {
    override readonly name = "RaisSdkError";

    constructor(
        readonly code: RaisSdkErrorCode,
        message: string,
        options?: ErrorOptions,
    ) {
        super(message, options);
    }

    /** The addon throws a plain Error with a code. */
    static from(error: unknown): RaisSdkError {
        const { code, message } = error as { code?: unknown; message?: unknown };
        const known = CODES.find((candidate) => candidate === code) ?? "INTERNAL_ERROR";
        return new RaisSdkError(known, String(message ?? error), { cause: error });
    }
}
