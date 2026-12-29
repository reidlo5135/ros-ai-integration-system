import { z } from "zod";
import {
    CountSchema,
    JsonObjectSchema,
    LabelSchema,
    PositiveCountSchema,
    QosProfileSchema,
    ResourceIdSchema,
    SchemaVersionSchema,
    SeveritySchema,
    SourceClockSchema,
    SourceTimeSchema,
    TimeRangeSchema,
    UnixNsSchema,
} from "./common.js";

export const RobotSchema = z.strictObject({
    id: ResourceIdSchema,
    displayName: LabelSchema,
    connectionProfileId: ResourceIdSchema,
    featureId: ResourceIdSchema.nullable(),
});

export const SessionStateSchema = z.enum(["STARTING", "RUNNING", "STOPPING", "STOPPED", "FAILED"]);
export const SessionLossSchema = z.strictObject({
    nativeDropped: CountSchema,
    nativeRejected: CountSchema,
    writerDropped: CountSchema,
});

export const SessionSchema = z.strictObject({
    id: ResourceIdSchema,
    robotId: ResourceIdSchema,
    schemaVersion: SchemaVersionSchema,
    state: SessionStateSchema,
    startedAtUnixNs: UnixNsSchema,
    endedAtUnixNs: UnixNsSchema.nullable(),
    lastError: LabelSchema.nullable(),
    loss: SessionLossSchema,
});

export const TopicRegistrySchema = z.strictObject({
    id: ResourceIdSchema,
    sessionId: ResourceIdSchema,
    name: LabelSchema,
    messageType: LabelSchema,
    qos: QosProfileSchema,
    unit: LabelSchema.nullable(),
});

const MetricValueSchema = z.discriminatedUnion("quality", [
    z.strictObject({ quality: z.literal("VALID"), value: z.number() }),
    z.strictObject({ quality: z.literal("NON_FINITE"), value: z.null() }),
    z.strictObject({ quality: z.literal("MISSING"), value: z.null() }),
]);

export function toMetricValue(value: number | null): z.infer<typeof MetricValueSchema> {
    if (value === null) return { quality: "MISSING", value };
    if (!Number.isFinite(value)) return { quality: "NON_FINITE", value: null };
    return { quality: "VALID", value };
}

export const MetricObservationSchema = z.strictObject({
    topicId: ResourceIdSchema,
    metric: ResourceIdSchema,
    unit: LabelSchema.nullable(),
    reading: MetricValueSchema,
    receivedUnixNs: UnixNsSchema,
    sourceTime: SourceTimeSchema.nullable(),
    sourceClock: SourceClockSchema,
    native: z
        .strictObject({ subscriptionId: PositiveCountSchema, sequence: PositiveCountSchema })
        .nullable(),
});

export const MetricSampleSchema = MetricObservationSchema.extend({
    id: ResourceIdSchema,
    sessionId: ResourceIdSchema,
});

export const EventLogSchema = z.strictObject({
    id: ResourceIdSchema,
    sessionId: ResourceIdSchema,
    topicId: ResourceIdSchema.nullable(),
    receivedUnixNs: UnixNsSchema,
    kind: ResourceIdSchema,
    severity: SeveritySchema,
    source: LabelSchema,
    details: JsonObjectSchema,
});

export const JobKindSchema = z.enum(["RECORDING", "REPLAY", "CONVERSION", "TRAINING", "ANALYSIS"]);
export const JobStateSchema = z.enum(["QUEUED", "RUNNING", "SUCCEEDED", "FAILED", "CANCELLED"]);

export const JobSchema = z.strictObject({
    id: ResourceIdSchema,
    sessionId: ResourceIdSchema.nullable(),
    kind: JobKindSchema,
    state: JobStateSchema,
    createdAtUnixNs: UnixNsSchema,
    startedAtUnixNs: UnixNsSchema.nullable(),
    endedAtUnixNs: UnixNsSchema.nullable(),
    pid: PositiveCountSchema.nullable(),
    progress: z.number().min(0).max(1).nullable(),
    exitCode: z.int().nullable(),
    lastError: LabelSchema.nullable(),
    inputRef: ResourceIdSchema.nullable(),
    outputAssetId: ResourceIdSchema.nullable().optional(),
});

/** One session on its own also tells what it reads and records. */
export const SessionDetailSchema = SessionSchema.extend({
    topics: z.array(TopicRegistrySchema.omit({ sessionId: true })),
});

export const RecordingStateSchema = z.enum(["RECORDING", "FINALIZING", "READY", "FAILED"]);

export const RecordingSchema = z.strictObject({
    id: ResourceIdSchema,
    sessionId: ResourceIdSchema,
    jobId: ResourceIdSchema,
    format: z.literal("mcap"),
    state: RecordingStateSchema,
    storageKey: LabelSchema,
    createdAtUnixNs: UnixNsSchema,
    coverage: TimeRangeSchema.nullable(),
    topicIds: z.array(ResourceIdSchema),
    sizeBytes: CountSchema.nullable(),
    loss: z.strictObject({
        completeness: z.enum(["COMPLETE", "PARTIAL", "UNKNOWN"]),
        evidence: z.array(LabelSchema),
    }),
});

export const BlackboxStateSchema = z.enum(["CAPTURING", "READY", "PARTIAL", "FAILED"]);

const BlackboxSourceSchema = z.strictObject({
    kind: z.enum(["odom", "scan", "tf", "costmap", "nav2_status"]),
    topicId: ResourceIdSchema.nullable(),
    sampleCount: CountSchema,
    coverage: TimeRangeSchema.nullable(),
    completeness: z.enum(["COMPLETE", "PARTIAL", "MISSING"]),
});

export const AbortBlackboxBundleSchema = z
    .strictObject({
        id: ResourceIdSchema,
        sessionId: ResourceIdSchema,
        schemaVersion: SchemaVersionSchema,
        trigger: z.strictObject({
            kind: z.literal("nav2.abort"),
            eventId: ResourceIdSchema,
            ruleId: ResourceIdSchema,
            receivedUnixNs: UnixNsSchema,
        }),
        state: BlackboxStateSchema,
        requestedRange: TimeRangeSchema,
        observedRange: TimeRangeSchema.nullable(),
        recordingIds: z.array(ResourceIdSchema),
        sources: z.array(BlackboxSourceSchema),
        parameterSnapshots: z.array(
            z.strictObject({
                nodeName: LabelSchema,
                capturedAtUnixNs: UnixNsSchema,
                values: JsonObjectSchema,
            }),
        ),
        issues: z.array(LabelSchema),
    })
    .refine(
        ({ trigger, requestedRange }) => {
            const time = BigInt(trigger.receivedUnixNs);
            return BigInt(requestedRange.from) <= time && time < BigInt(requestedRange.to);
        },
        {
            path: ["trigger", "receivedUnixNs"],
            message: "Expected the trigger inside the requested range",
        },
    );

export type Robot = z.infer<typeof RobotSchema>;
export type Session = z.infer<typeof SessionSchema>;
export type SessionDetail = z.infer<typeof SessionDetailSchema>;
export type TopicRegistry = z.infer<typeof TopicRegistrySchema>;
export type MetricObservation = z.infer<typeof MetricObservationSchema>;
export type MetricSample = z.infer<typeof MetricSampleSchema>;
export type EventLog = z.infer<typeof EventLogSchema>;
export type Job = z.infer<typeof JobSchema>;
export type Recording = z.infer<typeof RecordingSchema>;
export type AbortBlackboxBundle = z.infer<typeof AbortBlackboxBundleSchema>;
