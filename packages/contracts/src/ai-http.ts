import { z } from "zod";
import { CadConversionOptionsSchema, CadLengthUnitSchema } from "./assets.js";
import {
    CountSchema,
    JsonObjectSchema,
    LabelSchema,
    PositiveCountSchema,
    ResourceIdSchema,
    SchemaVersionSchema,
} from "./common.js";
import {
    AbortAnalysisSchema,
    AbortCauseSchema,
    Point2dSchema,
    Pose2dSchema,
    RiskZoneClusterSchema,
    SlamMapAnalysisSchema,
} from "./diagnostics.js";
import { KinematicsProfileSchema } from "./features.js";
import { UrdfTfObservationSchema, UrdfTfValidationResultSchema } from "./urdf-tf.js";

const CadBackendSchema = z.discriminatedUnion("state", [
    z.strictObject({ state: z.literal("AVAILABLE"), name: LabelSchema }),
    z.strictObject({ state: z.literal("UNAVAILABLE"), reason: LabelSchema }),
]);

export const AiCapabilitySchema = z.enum(["step-to-gltf", "urdf-tf", "slam-map", "abort"]);

export const AiHealthSchema = z
    .strictObject({
        schemaVersion: SchemaVersionSchema,
        status: z.enum(["OK", "DEGRADED"]),
        capabilities: z
            .array(AiCapabilitySchema)
            .refine((values) => new Set(values).size === values.length, "Duplicate capability"),
        cadBackend: CadBackendSchema,
    })
    .refine(
        ({ status, capabilities, cadBackend }) =>
            capabilities.includes("step-to-gltf") === (cadBackend.state === "AVAILABLE") &&
            (status === "OK") === (capabilities.length === AiCapabilitySchema.options.length),
        {
            path: ["capabilities"],
            message: "Expected capabilities and readiness to match the backend state",
        },
    );

const StagedFileKeySchema = z
    .string()
    .max(240)
    .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)*$/);
const GltfOutputKeySchema = StagedFileKeySchema.refine(
    (key) => key.endsWith(".gltf"),
    "Expected a .gltf output key",
);

export const AiStepToGltfRequestSchema = z.strictObject({
    inputKey: StagedFileKeySchema.refine(
        (key) => /\.(stp|step)$/i.test(key),
        "Expected a STEP input key",
    ),
    outputKey: GltfOutputKeySchema,
    options: CadConversionOptionsSchema.prefault({}),
});

export const AiStepToGltfResponseSchema = z.strictObject({
    outputKey: GltfOutputKeySchema,
    format: z.literal("gltf"),
    sizeBytes: PositiveCountSchema,
    sourceUnit: CadLengthUnitSchema,
    unit: z.literal("m"),
    upAxis: z.literal("y"),
    warnings: z.array(LabelSchema),
});

export const AiUrdfTfRequestSchema = UrdfTfObservationSchema.extend({ urdfXml: LabelSchema });

const NodeParametersSchema = z.strictObject({ nodeName: LabelSchema, values: JsonObjectSchema });
export const MAX_AI_SCANS = 500;
export const MAX_AI_BEAMS = 1_000;
export const MAX_AI_SAMPLES = 2_000;
export const MAX_AI_COSTMAP_SIDE = 160;
export const MAX_AI_ABORT_HISTORY = 2_000;

export const AiSlamMapRequestSchema = z.strictObject({
    map: z.strictObject({
        resolutionM: z.number().positive(),
        /** The lower left corner of the image in the map frame. */
        origin: Pose2dSchema,
        negate: z.boolean(),
        occupiedThreshold: z.number().min(0).max(1),
        freeThreshold: z.number().min(0).max(1),
        /** The PGM or PNG file as it was uploaded, deflated by zlib and in base64. */
        imageZlibBase64: z.base64().min(1),
    }),
    /** In the order of recording. Empty if there is no recording to compare the map with. */
    scans: z
        .array(
            z.strictObject({
                recordedAtS: z.number(),
                /** The pose of the sensor in the map frame, as the robot believed it. */
                sensor: Pose2dSchema,
                angleMinRad: z.number(),
                /** Negative for a sensor that is mounted upside down. */
                angleIncrementRad: z.number(),
                /** Null where nothing came back. */
                rangesM: z.array(z.number().positive().nullable()).min(1).max(MAX_AI_BEAMS),
            }),
        )
        .max(MAX_AI_SCANS),
    /** What the server could not get, to be named in the result. */
    missing: z.array(LabelSchema),
    parameters: z.array(NodeParametersSchema),
});

/** Seconds from the abort; earlier is negative. */
const at = { offsetS: z.number() };
const samples = <T extends z.ZodType>(sample: T) => z.array(sample).max(MAX_AI_SAMPLES);

export const AiAbortRequestSchema = z.strictObject({
    reportId: ResourceIdSchema,
    /** How much of the time before and after the abort was observed. */
    window: z
        .strictObject({ fromS: z.number(), toS: z.number() })
        .refine(({ fromS, toS }) => fromS < 0 && toS > 0, "Expected the abort inside the window"),
    /** Measured before the series below were thinned out. */
    streams: z.array(
        z.strictObject({
            kind: z.enum(["odometry", "scan", "tf", "costmap", "command"]),
            name: LabelSchema,
            sampleCount: CountSchema,
            /**
             * The longest time without a message, from the first message to the abort. All the time
             * before the abort if messages came only earlier.
             */
            maxGapS: z.number().nonnegative().nullable(),
            /** The median. Some streams are slow by design. */
            typicalGapS: z.number().nonnegative().nullable(),
        }),
    ),
    odometry: samples(
        Pose2dSchema.extend({ ...at, linearMps: z.number(), angularRps: z.number() }),
    ),
    command: samples(z.strictObject({ ...at, linearMps: z.number(), angularRps: z.number() })),
    /** The transform from the map to the odometry frame, which is what localization corrects. */
    localization: samples(Pose2dSchema.extend(at)),
    scans: samples(
        z.strictObject({
            ...at,
            validRatio: z.number().min(0).max(1),
            /** The 2nd percentile, so that one stray beam does not count. */
            nearestM: z.number().nonnegative().nullable(),
        }),
    ),
    /** The part around the robot of the last costmap before the abort. */
    costmap: z
        .strictObject({
            ...at,
            resolutionM: z.number().positive(),
            /** The lower left corner, in the frame of the costmap. */
            origin: Pose2dSchema,
            /** The robot in the same frame. */
            robot: Pose2dSchema,
            width: z.int().min(1).max(MAX_AI_COSTMAP_SIDE),
            height: z.int().min(1).max(MAX_AI_COSTMAP_SIDE),
            /** Row by row from the origin: -1 unknown, 0 free, 99 inscribed, 100 lethal. */
            cells: z.array(z.int().min(-1).max(100)).max(MAX_AI_COSTMAP_SIDE * MAX_AI_COSTMAP_SIDE),
        })
        .refine(({ width, height, cells }) => cells.length === width * height, {
            path: ["cells"],
            message: "Expected width * height cells",
        })
        .nullable(),
    missing: z.array(LabelSchema),
    parameters: z.array(NodeParametersSchema),
    kinematicsProfile: KinematicsProfileSchema.optional(),
    /** Earlier aborts of the robot, one per bundle, for the risk zones. */
    history: z
        .array(
            Point2dSchema.extend({
                reportId: ResourceIdSchema,
                rootCause: AbortCauseSchema.nullable(),
                uncertaintyM: z.number().nonnegative(),
            }),
        )
        .max(MAX_AI_ABORT_HISTORY),
});

export const AiAbortResponseSchema = z.strictObject({
    analysis: AbortAnalysisSchema,
    /** All zones of the history and of this abort. Null without a location of this abort. */
    riskZones: z.array(RiskZoneClusterSchema).nullable(),
});

// Mounted by services/ai on its internal listener, independently of the public /api/v1.
export const AI_HTTP_ROUTES = {
    health: {
        method: "GET",
        path: "/health",
        status: 200,
        request: z.strictObject({}),
        response: AiHealthSchema,
    },
    stepToGltf: {
        method: "POST",
        path: "/v1/cad/step-to-gltf",
        status: 200,
        request: z.strictObject({ body: AiStepToGltfRequestSchema }),
        response: AiStepToGltfResponseSchema,
    },
    validateUrdfTf: {
        method: "POST",
        path: "/v1/urdf-tf/validate",
        status: 200,
        request: z.strictObject({ body: AiUrdfTfRequestSchema }),
        response: UrdfTfValidationResultSchema,
    },
    analyzeSlamMap: {
        method: "POST",
        path: "/v1/slam-map/analyze",
        status: 200,
        request: z.strictObject({ body: AiSlamMapRequestSchema }),
        response: SlamMapAnalysisSchema,
    },
    analyzeAbort: {
        method: "POST",
        path: "/v1/abort/analyze",
        status: 200,
        request: z.strictObject({ body: AiAbortRequestSchema }),
        response: AiAbortResponseSchema,
    },
} as const;

export type AiHttpRoute = keyof typeof AI_HTTP_ROUTES;
export type AiHttpRequestInput<Route extends AiHttpRoute> = z.input<
    (typeof AI_HTTP_ROUTES)[Route]["request"]
>;
export type AiHttpRequest<Route extends AiHttpRoute> = z.infer<
    (typeof AI_HTTP_ROUTES)[Route]["request"]
>;
export type AiHttpResponse<Route extends AiHttpRoute> = z.infer<
    (typeof AI_HTTP_ROUTES)[Route]["response"]
>;
export type AiSlamMapRequest = z.infer<typeof AiSlamMapRequestSchema>;
export type AiAbortRequest = z.infer<typeof AiAbortRequestSchema>;
export type AiHealth = z.infer<typeof AiHealthSchema>;
