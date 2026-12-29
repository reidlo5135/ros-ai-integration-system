import { z } from "zod";

export const SCHEMA_VERSION = 1;
export const SchemaVersionSchema = z.literal(SCHEMA_VERSION);

export const ResourceIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/);
export const LabelSchema = z
    .string()
    .min(1)
    .refine((value) => value.trim().length > 0);
export const CountSchema = z.int().nonnegative();
export const PositiveCountSchema = z.int().positive();
export const JsonObjectSchema = z.record(z.string(), z.json());

const MIN_INT64 = -(1n << 63n);
const MAX_INT64 = (1n << 63n) - 1n;

export const UnixNsSchema = z.string().refine(
    (value) => {
        if (!/^(?:0|-?[1-9][0-9]{0,18})$/.test(value)) return false;
        const ns = BigInt(value);
        return ns >= MIN_INT64 && ns <= MAX_INT64;
    },
    { abort: true, message: "Expected a canonical signed 64-bit decimal string" },
);

export type UnixNs = z.infer<typeof UnixNsSchema>;

export function toUnixNs(value: bigint): UnixNs {
    return UnixNsSchema.parse(value.toString(10));
}

export const TimeRangeSchema = z
    .strictObject({ from: UnixNsSchema, to: UnixNsSchema })
    .refine(({ from, to }) => BigInt(from) < BigInt(to), {
        path: ["to"],
        message: "Expected to be later than from",
    });

export type TimeRange = z.infer<typeof TimeRangeSchema>;

export const SourceClockSchema = z.enum(["unknown", "ros", "system"]);
export const SourceTimeSchema = z.strictObject({
    sec: z.int32(),
    nanosec: z.int().min(0).max(999_999_999),
});

export const QosProfileSchema = z.strictObject({
    reliability: z.enum(["reliable", "best_effort"]),
    durability: z.enum(["volatile", "transient_local"]),
    depth: z.int().min(1).max(2_147_483_647),
});

export const SeveritySchema = z.enum(["INFO", "WARNING", "ERROR", "CRITICAL"]);

export const ApiErrorCodeSchema = z.enum([
    "INVALID_ARGUMENT",
    "UNAUTHENTICATED",
    "FORBIDDEN",
    "NOT_FOUND",
    "CONFLICT",
    "RATE_LIMITED",
    "UNAVAILABLE",
    "INTERNAL_ERROR",
]);

export const ApiErrorSchema = z.strictObject({
    code: ApiErrorCodeSchema,
    message: LabelSchema,
    requestId: ResourceIdSchema,
});

export type ApiError = z.infer<typeof ApiErrorSchema>;

export const HTTP_STATUS_BY_ERROR = {
    INVALID_ARGUMENT: 400,
    UNAUTHENTICATED: 401,
    FORBIDDEN: 403,
    NOT_FOUND: 404,
    CONFLICT: 409,
    RATE_LIMITED: 429,
    UNAVAILABLE: 503,
    INTERNAL_ERROR: 500,
} as const satisfies Record<ApiError["code"], number>;
