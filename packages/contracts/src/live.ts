import { z } from "zod";
import {
    ApiErrorSchema,
    PositiveCountSchema,
    ResourceIdSchema,
    SchemaVersionSchema,
} from "./common.js";
import { MetricObservationSchema } from "./models.js";

export const LIVE_WS_PATH = "/ws/v1/live";

export const LiveSubscribeSchema = z.strictObject({
    schemaVersion: SchemaVersionSchema,
    type: z.literal("subscribe"),
    requestId: ResourceIdSchema,
    sessionId: ResourceIdSchema,
    topicIds: z
        .array(ResourceIdSchema)
        .min(1)
        .refine((ids) => new Set(ids).size === ids.length, "Duplicate topic ID"),
});

const liveContext = {
    schemaVersion: SchemaVersionSchema,
    subscriptionId: ResourceIdSchema,
    sessionId: ResourceIdSchema,
};

const SubscribedSchema = z.strictObject({
    ...liveContext,
    type: z.literal("subscribed"),
    streamSequence: z.literal(0),
    requestId: ResourceIdSchema,
    topicIds: LiveSubscribeSchema.shape.topicIds,
});

const TelemetrySchema = z.strictObject({
    ...liveContext,
    type: z.literal("telemetry"),
    streamSequence: PositiveCountSchema,
    sample: MetricObservationSchema,
});

const GapSchema = z.strictObject({
    ...liveContext,
    type: z.literal("gap"),
    streamSequence: PositiveCountSchema,
    reason: z.literal("BACKPRESSURE"),
    dropped: PositiveCountSchema,
});

const LiveErrorSchema = z
    .strictObject({
        ...ApiErrorSchema.shape,
        schemaVersion: SchemaVersionSchema,
        type: z.literal("error"),
        subscriptionId: ResourceIdSchema.nullable(),
        sessionId: ResourceIdSchema.nullable(),
        streamSequence: PositiveCountSchema.nullable(),
    })
    .refine(
        ({ subscriptionId, sessionId, streamSequence }) =>
            (subscriptionId === null && sessionId === null && streamSequence === null) ||
            (subscriptionId !== null && sessionId !== null && streamSequence !== null),
        { message: "Expected a complete subscription context or all nulls" },
    );

export const LiveServerMessageSchema = z.discriminatedUnion("type", [
    SubscribedSchema,
    TelemetrySchema,
    GapSchema,
    LiveErrorSchema,
]);

export type LiveSubscribe = z.infer<typeof LiveSubscribeSchema>;
export type LiveServerMessage = z.infer<typeof LiveServerMessageSchema>;
