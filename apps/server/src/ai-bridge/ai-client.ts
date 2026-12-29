import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { Inject, Injectable } from "@nestjs/common";
import {
    AI_HTTP_ROUTES,
    ApiErrorSchema,
    type AiHttpRequestInput,
    type AiHttpResponse,
    type AiHttpRoute,
} from "@rais/contracts";
import { ApiException, errorMessage } from "../common/errors.js";
import { SERVER_CONFIG, type ServerConfig } from "../config.js";

const MAX_RESPONSE_BYTES = 33_554_432;

/** The HTTP client of services/ai. Every failure is an ApiException. */
@Injectable()
export class AiClient {
    constructor(@Inject(SERVER_CONFIG) private readonly config: ServerConfig) {}

    async call<R extends AiHttpRoute>(
        route: R,
        input: AiHttpRequestInput<R>,
        { signal, timeoutMs }: { signal?: AbortSignal; timeoutMs?: number } = {},
    ): Promise<AiHttpResponse<R>> {
        const { method, path, status, response } = AI_HTTP_ROUTES[route];
        const timeout = AbortSignal.timeout(timeoutMs ?? this.config.ai.requestTimeoutMs);
        let answer: { status: number; body: unknown };
        try {
            answer = await send(
                `${this.config.ai.url.replace(/\/+$/, "")}${path}`,
                method,
                "body" in input ? JSON.stringify(input.body) : undefined,
                signal ? AbortSignal.any([signal, timeout]) : timeout,
            );
        } catch (error) {
            const reason = timeout.aborted ? "did not answer in time" : "cannot be reached";
            throw new ApiException("UNAVAILABLE", `The AI engine ${reason}`, { cause: error });
        }
        if (answer.status !== status) throw toException(answer);
        const result = response.safeParse(answer.body);
        if (!result.success) {
            throw new ApiException("UNAVAILABLE", "The answer of the AI engine is not valid", {
                cause: result.error,
            });
        }
        return result.data as AiHttpResponse<R>;
    }
}

/** What the caller can correct stays an INVALID_ARGUMENT. All else is a failure of the engine. */
function toException({ status, body }: { status: number; body: unknown }): ApiException {
    const error = ApiErrorSchema.safeParse(body);
    if (!error.success) return new ApiException("UNAVAILABLE", `The AI engine sent ${status}`);
    const { code, message, requestId } = error.data;
    return new ApiException(
        code === "INVALID_ARGUMENT" ? code : "UNAVAILABLE",
        `AI engine: ${message}`,
        { cause: `${code} (request ${requestId} of the AI engine)` },
    );
}

/** Not fetch(): it gives up when the headers take longer than five minutes. */
function send(
    url: string,
    method: string,
    body: string | undefined,
    signal: AbortSignal,
): Promise<{ status: number; body: unknown }> {
    return new Promise((resolve, reject) => {
        const request = (url.startsWith("https:") ? httpsRequest : httpRequest)(
            url,
            {
                method,
                signal,
                headers: {
                    accept: "application/json",
                    ...(body !== undefined && {
                        "content-type": "application/json",
                        "content-length": Buffer.byteLength(body),
                    }),
                },
            },
            (response) => {
                const chunks: Buffer[] = [];
                let size = 0;
                response.on("data", (chunk: Buffer) => {
                    chunks.push(chunk);
                    size += chunk.length;
                    if (size > MAX_RESPONSE_BYTES) response.destroy(new Error("Too large"));
                });
                response.on("error", reject);
                response.on("end", () => {
                    let parsed: unknown = null;
                    try {
                        parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
                    } catch (error) {
                        if (response.statusCode === 200) {
                            return reject(new Error(errorMessage(error), { cause: error }));
                        }
                    }
                    resolve({ status: response.statusCode ?? 0, body: parsed });
                });
            },
        );
        request.on("error", reject);
        request.end(body);
    });
}
