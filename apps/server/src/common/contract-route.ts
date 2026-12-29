import {
    applyDecorators,
    createParamDecorator,
    HttpCode,
    RequestMapping,
    RequestMethod,
    SetMetadata,
    type ExecutionContext,
} from "@nestjs/common";
import { REST_API_PREFIX, STUDIO_REST_ROUTES, type StudioRestRoute } from "@rais/contracts";
import type { Request } from "express";
import { z } from "zod";
import { ApiException } from "./errors.js";

export const CONTRACT_ROUTE = "rais:contract-route";

/** Maps a handler to a route of @rais/contracts, so that path, method and status come from there. */
export function ContractRoute(route: StudioRestRoute): MethodDecorator {
    const { method, path, status } = STUDIO_REST_ROUTES[route];
    return applyDecorators(
        RequestMapping({
            method: RequestMethod[method],
            path: REST_API_PREFIX + path.replaceAll(/\{(\w+)\}/g, ":$1"),
        }),
        HttpCode(status),
        SetMetadata(CONTRACT_ROUTE, route),
    );
}

/** The request, checked with the schema of the route. */
export const ContractRequest = createParamDecorator(
    (route: StudioRestRoute, context: ExecutionContext) => {
        const http = context.switchToHttp().getRequest<Request>();
        const schema: z.ZodObject = STUDIO_REST_ROUTES[route].request;
        const { file } = http;
        const parts: Record<string, unknown> = {
            params: { ...http.params },
            query: { ...http.query },
            // The contract describes an uploaded file by its metadata.
            body: file ? { ...http.body, file: describeFile(file) } : http.body,
            headers: { "idempotency-key": http.headers["idempotency-key"] },
        };
        const input = Object.fromEntries(
            Object.keys(schema.shape).map((part) => [part, parts[part]]),
        );
        const result = schema.safeParse(input);
        if (!result.success) {
            throw new ApiException("INVALID_ARGUMENT", z.prettifyError(result.error));
        }
        return result.data;
    },
);

function describeFile({ originalname, mimetype, size }: Express.Multer.File) {
    return { fileName: originalname, mediaType: mimetype, sizeBytes: size };
}
