import {
    Catch,
    HttpException,
    Logger,
    type ArgumentsHost,
    type CallHandler,
    type ExceptionFilter,
    type ExecutionContext,
    type NestInterceptor,
} from "@nestjs/common";
import { STUDIO_REST_ROUTES, type ApiError, type StudioRestRoute } from "@rais/contracts";
import type { NextFunction, Request, Response } from "express";
import { map, type Observable } from "rxjs";
import { CONTRACT_ROUTE } from "./contract-route.js";
import { ApiException } from "./errors.js";
import { newId } from "./ids.js";

const REQUEST_ID_HEADER = "x-request-id";

/** A web page on another site must not reach a server that has no authentication. */
export function isOriginAllowed(origin: string | undefined, allowed: string[]): boolean {
    if (origin === undefined) return true; // not a browser
    if (allowed.includes(origin)) return true;
    try {
        return ["localhost", "127.0.0.1", "[::1]"].includes(new URL(origin).hostname);
    } catch {
        return false;
    }
}

export function requestGuard(allowedOrigins: string[]) {
    return (request: Request, response: Response, next: NextFunction): void => {
        response.setHeader(REQUEST_ID_HEADER, newId("req"));
        next(
            isOriginAllowed(request.headers.origin, allowedOrigins)
                ? undefined
                : new ApiException("FORBIDDEN", "This origin is not allowed"),
        );
    };
}

function toApiException(error: unknown): ApiException {
    if (error instanceof ApiException) return error;
    // Unknown routes, and bodies that express cannot read.
    const status =
        error instanceof HttpException
            ? error.getStatus()
            : ((error as { status?: unknown } | null)?.status ?? 500);
    if (status === 404) return new ApiException("NOT_FOUND", "No such route");
    if (status === 413) return new ApiException("INVALID_ARGUMENT", "The request is too large");
    if (typeof status === "number" && status >= 400 && status < 500) {
        return new ApiException("INVALID_ARGUMENT", "The request could not be read");
    }
    return new ApiException("INTERNAL_ERROR", "Internal error", { cause: error });
}

@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
    readonly #logger = new Logger("Http");

    catch(error: unknown, host: ArgumentsHost): void {
        const http = host.switchToHttp();
        const response = http.getResponse<Response>();
        const exception = toApiException(error);
        const requestId = String(response.getHeader(REQUEST_ID_HEADER) ?? newId("req"));
        if (exception.status >= 500) {
            const { method, path } = http.getRequest<Request>();
            const cause = exception.cause ?? exception;
            this.#logger.error(
                `${requestId} ${method} ${path}`,
                cause instanceof Error ? cause.stack : cause,
            );
        }
        if (response.headersSent) {
            response.end();
            return;
        }
        const { code, message } = exception;
        response.status(exception.status).json({ code, message, requestId } satisfies ApiError);
    }
}

/** A response that breaks the contract is an error of the server, not something to send. */
export class ContractResponseInterceptor implements NestInterceptor {
    intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
        const route = Reflect.getMetadata(CONTRACT_ROUTE, context.getHandler()) as
            StudioRestRoute | undefined;
        // For binary routes the schema describes the headers, not a body.
        if (!route || "responseEncoding" in STUDIO_REST_ROUTES[route]) return next.handle();
        return next.handle().pipe(map((body) => STUDIO_REST_ROUTES[route].response.parse(body)));
    }
}
