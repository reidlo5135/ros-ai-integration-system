import { HTTP_STATUS_BY_ERROR, type ApiError } from "@rais/contracts";

export class ApiException extends Error {
    constructor(
        readonly code: ApiError["code"],
        message: string,
        options?: ErrorOptions,
    ) {
        super(message, options);
    }

    get status(): number {
        return HTTP_STATUS_BY_ERROR[this.code];
    }
}

export function errorMessage(error: unknown): string {
    const message = error instanceof Error ? error.message : String(error);
    return message.trim() || "Unknown error";
}
