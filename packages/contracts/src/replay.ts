import { z } from "zod";
import {
    ApiErrorSchema,
    CountSchema,
    LabelSchema,
    PositiveCountSchema,
    ResourceIdSchema,
    SchemaVersionSchema,
    SourceClockSchema,
    SourceTimeSchema,
    TimeRangeSchema,
    UnixNsSchema,
} from "./common.js";
import { TfTransformSchema } from "./geometry.js";

export const REPLAY_WS_PATH = "/ws/v1/replay";
export const ReplaySpeedSchema = z.number().min(0.25).max(8);

const ReplayTopicSchema = z.strictObject({
    topicId: ResourceIdSchema,
    name: LabelSchema,
    messageType: LabelSchema,
    messageCount: CountSchema,
});

export const ReplayRecordingInfoSchema = z
    .strictObject({
        recordingId: ResourceIdSchema,
        state: z.literal("READY"),
        range: TimeRangeSchema.nullable(),
        topics: z.array(ReplayTopicSchema),
        messageCount: CountSchema,
        durationNs: UnixNsSchema.refine(
            (value) => !value.startsWith("-"),
            "Expected a non-negative duration",
        ),
    })
    .refine(
        ({ range, durationNs, messageCount }) => {
            if (range === null) return messageCount === 0 && durationNs === "0";
            return messageCount > 0 && String(BigInt(range.to) - BigInt(range.from)) === durationNs;
        },
        {
            path: ["durationNs"],
            message: "Expected the length of the recording range or zero for an empty bag",
        },
    );

export const ReplayInfoSchema = z.strictObject({
    sessionId: ResourceIdSchema,
    recordings: z.array(ReplayRecordingInfoSchema),
});

export const CreateReplayRunBodySchema = z.strictObject({
    recordingId: ResourceIdSchema,
    startAtUnixNs: UnixNsSchema.optional(),
    speed: ReplaySpeedSchema.default(1),
});

export const ReplayControlSchema = z.discriminatedUnion("action", [
    z.strictObject({ action: z.literal("play") }),
    z.strictObject({ action: z.literal("pause") }),
    z.strictObject({ action: z.literal("seek"), unixNs: UnixNsSchema }),
    z.strictObject({ action: z.literal("speed"), speed: ReplaySpeedSchema }),
]);

export const ReplayPlaybackSchema = z
    .strictObject({
        sessionId: ResourceIdSchema,
        recordingId: ResourceIdSchema,
        state: z.enum(["PAUSED", "PLAYING", "ENDED", "FAILED"]),
        positionUnixNs: UnixNsSchema,
        range: TimeRangeSchema,
        speed: ReplaySpeedSchema,
        epoch: CountSchema,
    })
    .refine(
        ({ positionUnixNs, range }) => {
            const position = BigInt(positionUnixNs);
            return position >= BigInt(range.from) && position <= BigInt(range.to);
        },
        {
            path: ["positionUnixNs"],
            message: "Expected the playhead within the recording range or at its end",
        },
    );

export const ReplayRunSchema = ReplayPlaybackSchema.safeExtend({ id: ResourceIdSchema });

// A bag can contain non-finite Odometry components. Keep the other components available to Studio.
const ReplayVector3Schema = z.strictObject({
    x: z.number().nullable(),
    y: z.number().nullable(),
    z: z.number().nullable(),
});
const ReplayQuaternionSchema = ReplayVector3Schema.extend({ w: z.number().nullable() });
export const ReplayFrameKindSchema = z.enum(["odometry", "tf"]);
const frameFields = {
    id: ResourceIdSchema,
    topicId: ResourceIdSchema,
    recordedAtUnixNs: UnixNsSchema,
};

export const ReplayFrameSchema = z.discriminatedUnion("kind", [
    z.strictObject({
        ...frameFields,
        kind: z.literal("odometry"),
        frameId: z.string(),
        childFrameId: z.string(),
        sourceTime: SourceTimeSchema.nullable(),
        sourceClock: SourceClockSchema,
        position: ReplayVector3Schema,
        orientation: ReplayQuaternionSchema,
        linearVelocity: ReplayVector3Schema,
        angularVelocity: ReplayVector3Schema,
    }),
    z.strictObject({
        ...frameFields,
        kind: z.literal("tf"),
        transforms: z.array(TfTransformSchema),
    }),
]);

export const ReplaySubscribeSchema = z.strictObject({
    schemaVersion: SchemaVersionSchema,
    type: z.literal("replay.subscribe"),
    requestId: ResourceIdSchema,
    replayId: ResourceIdSchema,
});

const replayContext = { schemaVersion: SchemaVersionSchema, replayId: ResourceIdSchema };
const replayEventContext = { ...replayContext, streamSequence: PositiveCountSchema };

export const ReplayServerMessageSchema = z.discriminatedUnion("type", [
    z.strictObject({
        ...replayContext,
        type: z.literal("replay.ready"),
        streamSequence: z.literal(0),
        requestId: ResourceIdSchema,
        playback: ReplayPlaybackSchema,
    }),
    z.strictObject({
        ...replayEventContext,
        type: z.literal("replay.frame"),
        epoch: CountSchema,
        frame: ReplayFrameSchema,
    }),
    z.strictObject({
        ...replayEventContext,
        type: z.literal("replay.state"),
        playback: ReplayPlaybackSchema,
    }),
    z.strictObject({
        ...replayEventContext,
        type: z.literal("replay.ended"),
        reason: z.enum(["EOF", "DELETED"]),
        playback: ReplayPlaybackSchema.safeExtend({ state: z.literal("ENDED") }),
    }),
    z
        .strictObject({
            ...ApiErrorSchema.shape,
            schemaVersion: SchemaVersionSchema,
            type: z.literal("error"),
            replayId: ResourceIdSchema.nullable(),
            streamSequence: PositiveCountSchema.nullable(),
        })
        .refine(
            ({ replayId, streamSequence }) => (replayId === null) === (streamSequence === null),
            {
                message: "Expected both replay context fields or neither",
            },
        ),
]);

export type ReplayInfo = z.infer<typeof ReplayInfoSchema>;
export type ReplayRun = z.infer<typeof ReplayRunSchema>;
export type ReplayPlayback = z.infer<typeof ReplayPlaybackSchema>;
export type ReplayControl = z.infer<typeof ReplayControlSchema>;
export type ReplayFrame = z.infer<typeof ReplayFrameSchema>;
export type ReplaySubscribe = z.infer<typeof ReplaySubscribeSchema>;
export type ReplayServerMessage = z.infer<typeof ReplayServerMessageSchema>;
