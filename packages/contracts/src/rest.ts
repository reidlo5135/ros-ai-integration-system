import { z } from "zod";
import {
    AssetContentHeadersSchema,
    AssetKindSchema,
    AssetSchema,
    AssetUploadBodySchema,
    ConvertGltfBodySchema,
} from "./assets.js";
import { LabelSchema, ResourceIdSchema, TimeRangeSchema, UnixNsSchema } from "./common.js";
import {
    AbortCauseSchema,
    AbortReportSchema,
    AbortStatusSchema,
    AnalyzeAbortBodySchema,
    AnalyzeSlamMapBodySchema,
    RiskZoneSchema,
    SlamMapReportSchema,
    SlamMapStatusSchema,
} from "./diagnostics.js";
import { FeatureDomainSchema, FeatureManifestSchema } from "./features.js";
import {
    AbortBlackboxBundleSchema,
    BlackboxStateSchema,
    EventLogSchema,
    JobSchema,
    JobStateSchema,
    MetricSampleSchema,
    RecordingSchema,
    RecordingStateSchema,
    RobotSchema,
    SessionDetailSchema,
    SessionSchema,
    SessionStateSchema,
} from "./models.js";
import {
    CreateReplayRunBodySchema,
    ReplayControlSchema,
    ReplayFrameKindSchema,
    ReplayFrameSchema,
    ReplayInfoSchema,
    ReplayRunSchema,
} from "./replay.js";
import { UrdfTfReportSchema, UrdfTfStatusSchema, UrdfTfValidateBodySchema } from "./urdf-tf.js";

export const REST_API_PREFIX = "/api/v1";
export const DEFAULT_PAGE_LIMIT = 100;
export const MAX_PAGE_LIMIT = 500;

export const PageCursorSchema = LabelSchema.pipe(z.string().max(2048));
const PageLimitSchema = z.int().min(1).max(MAX_PAGE_LIMIT);

export const CursorQuerySchema = z.strictObject({
    cursor: PageCursorSchema.optional(),
    limit: z
        .union([
            PageLimitSchema,
            z
                .string()
                .regex(/^[1-9][0-9]{0,2}$/)
                .transform(Number)
                .pipe(PageLimitSchema),
        ])
        .default(DEFAULT_PAGE_LIMIT),
});

export type CursorQueryInput = z.input<typeof CursorQuerySchema>;
export type CursorQuery = z.infer<typeof CursorQuerySchema>;

export interface CursorPage<T> {
    items: T[];
    nextCursor: string | null;
}

export function cursorPageSchema<T extends z.ZodType>(item: T) {
    return z.strictObject({ items: z.array(item), nextCursor: PageCursorSchema.nullable() });
}

const dataStatusSchema = z.enum(["AVAILABLE", "PARTIAL", "NO_DATA"]);

function timeSeriesPageSchema<T extends z.ZodType>(item: T) {
    return cursorPageSchema(item)
        .extend({
            coverage: TimeRangeSchema.nullable(),
            dataStatus: dataStatusSchema,
        })
        .refine(
            (page) =>
                page.dataStatus !== "NO_DATA" ||
                (page.items.length === 0 && page.nextCursor === null),
            { message: "Expected an empty page and no cursor for NO_DATA" },
        );
}

const sessionParams = z.strictObject({ sessionId: ResourceIdSchema });
const windowQuery = TimeRangeSchema.safeExtend(CursorQuerySchema.shape);

export const TelemetryQuerySchema = windowQuery.safeExtend({
    topicId: ResourceIdSchema.optional(),
    metric: ResourceIdSchema.optional(),
});

export const EventsQuerySchema = windowQuery.safeExtend({
    topicId: ResourceIdSchema.optional(),
    kind: ResourceIdSchema.optional(),
});

export const RobotDtoSchema = RobotSchema.omit({ connectionProfileId: true });
const RobotDetailSchema = RobotDtoSchema.extend({
    connectionState: z.enum(["UNKNOWN", "ONLINE", "OFFLINE"]),
    observedAtUnixNs: UnixNsSchema.nullable(),
    lastError: LabelSchema.nullable(),
    supportedTopics: z.array(z.strictObject({ name: LabelSchema, messageType: LabelSchema })),
});

const SessionQuerySchema = CursorQuerySchema.extend({
    robotId: ResourceIdSchema.optional(),
    state: SessionStateSchema.optional(),
    from: UnixNsSchema.optional(),
    to: UnixNsSchema.optional(),
}).refine(
    ({ from, to }) => {
        if (from === undefined || to === undefined) return from === to;
        return BigInt(from) < BigInt(to);
    },
    { path: ["to"], message: "Expected both from and to in increasing order, or neither" },
);

export const CreateSessionBodySchema = z.strictObject({ robotId: ResourceIdSchema });

const RecordingQuerySchema = CursorQuerySchema.extend({ state: RecordingStateSchema.optional() });
export const RecordingDtoSchema = RecordingSchema.omit({ storageKey: true })
    .extend({
        downloadRef: ResourceIdSchema.nullable(),
    })
    .refine(({ state, downloadRef }) => state === "READY" || downloadRef === null, {
        path: ["downloadRef"],
        message: "Only a READY recording can have a download reference",
    });

const BlackboxQuerySchema = CursorQuerySchema.extend({ state: BlackboxStateSchema.optional() });
export const JobDtoSchema = JobSchema.omit({ pid: true }).refine(
    ({ kind, state, outputAssetId }) =>
        outputAssetId == null || (kind === "CONVERSION" && state === "SUCCEEDED"),
    {
        path: ["outputAssetId"],
        message: "Only a successful conversion job may link an output asset",
    },
);

export const StepToGltfJobSchema = JobDtoSchema.safeExtend({
    kind: z.literal("CONVERSION"),
    inputRef: ResourceIdSchema,
    outputAssetId: ResourceIdSchema.nullable(),
}).refine(({ state, outputAssetId }) => (state === "SUCCEEDED") === (outputAssetId !== null), {
    path: ["outputAssetId"],
    message: "Expected a glTF asset ID only after successful conversion",
});

export const ReplayFramesQuerySchema = windowQuery.safeExtend({
    recordingId: ResourceIdSchema,
    topicId: ResourceIdSchema.optional(),
    kind: ReplayFrameKindSchema.optional(),
});
const replayParams = z.strictObject({ replayId: ResourceIdSchema });
const assetParams = z.strictObject({ assetId: ResourceIdSchema });

// Paths are relative to REST_API_PREFIX. Parse the selected HTTP request parts with request.parse().
export const REST_ROUTES = {
    listRobots: {
        method: "GET",
        path: "/robots",
        status: 200,
        request: z.strictObject({ query: CursorQuerySchema }),
        response: cursorPageSchema(RobotDtoSchema),
    },
    getRobot: {
        method: "GET",
        path: "/robots/{robotId}",
        status: 200,
        request: z.strictObject({ params: z.strictObject({ robotId: ResourceIdSchema }) }),
        response: RobotDetailSchema,
    },
    listSessions: {
        method: "GET",
        path: "/sessions",
        status: 200,
        request: z.strictObject({ query: SessionQuerySchema }),
        response: cursorPageSchema(SessionSchema),
    },
    getSession: {
        method: "GET",
        path: "/sessions/{sessionId}",
        status: 200,
        request: z.strictObject({ params: sessionParams }),
        response: SessionDetailSchema,
    },
    createSession: {
        method: "POST",
        path: "/sessions",
        status: 201,
        request: z.strictObject({
            headers: z.strictObject({ "idempotency-key": ResourceIdSchema }),
            body: CreateSessionBodySchema,
        }),
        response: SessionSchema,
    },
    stopSession: {
        method: "POST",
        path: "/sessions/{sessionId}/stop",
        status: 200,
        request: z.strictObject({ params: sessionParams }),
        response: SessionSchema,
    },
    listTelemetry: {
        method: "GET",
        path: "/sessions/{sessionId}/telemetry",
        status: 200,
        request: z.strictObject({ params: sessionParams, query: TelemetryQuerySchema }),
        response: timeSeriesPageSchema(MetricSampleSchema),
    },
    listEvents: {
        method: "GET",
        path: "/sessions/{sessionId}/events",
        status: 200,
        request: z.strictObject({ params: sessionParams, query: EventsQuerySchema }),
        response: timeSeriesPageSchema(EventLogSchema),
    },
    listSessionRecordings: {
        method: "GET",
        path: "/sessions/{sessionId}/recordings",
        status: 200,
        request: z.strictObject({ params: sessionParams, query: RecordingQuerySchema }),
        response: cursorPageSchema(RecordingDtoSchema),
    },
    listRecordings: {
        method: "GET",
        path: "/recordings",
        status: 200,
        request: z.strictObject({
            query: RecordingQuerySchema.extend({ sessionId: ResourceIdSchema.optional() }),
        }),
        response: cursorPageSchema(RecordingDtoSchema),
    },
    getRecording: {
        method: "GET",
        path: "/recordings/{recordingId}",
        status: 200,
        request: z.strictObject({ params: z.strictObject({ recordingId: ResourceIdSchema }) }),
        response: RecordingDtoSchema,
    },
    listJobs: {
        method: "GET",
        path: "/jobs",
        status: 200,
        request: z.strictObject({
            query: CursorQuerySchema.extend({
                sessionId: ResourceIdSchema.optional(),
                state: JobStateSchema.optional(),
            }),
        }),
        response: cursorPageSchema(JobDtoSchema),
    },
    getJob: {
        method: "GET",
        path: "/jobs/{jobId}",
        status: 200,
        request: z.strictObject({ params: z.strictObject({ jobId: ResourceIdSchema }) }),
        response: JobDtoSchema,
    },
    cancelJob: {
        method: "POST",
        path: "/jobs/{jobId}/cancel",
        status: 200,
        request: z.strictObject({ params: z.strictObject({ jobId: ResourceIdSchema }) }),
        response: JobDtoSchema,
    },
    listSessionBlackbox: {
        method: "GET",
        path: "/sessions/{sessionId}/blackbox",
        status: 200,
        request: z.strictObject({ params: sessionParams, query: BlackboxQuerySchema }),
        response: cursorPageSchema(AbortBlackboxBundleSchema),
    },
    listBlackbox: {
        method: "GET",
        path: "/blackbox",
        status: 200,
        request: z.strictObject({
            query: BlackboxQuerySchema.extend({ sessionId: ResourceIdSchema.optional() }),
        }),
        response: cursorPageSchema(AbortBlackboxBundleSchema),
    },
    getBlackbox: {
        method: "GET",
        path: "/blackbox/{bundleId}",
        status: 200,
        request: z.strictObject({ params: z.strictObject({ bundleId: ResourceIdSchema }) }),
        response: AbortBlackboxBundleSchema,
    },
    listFeatures: {
        method: "GET",
        path: "/features",
        status: 200,
        request: z.strictObject({
            query: CursorQuerySchema.extend({ domain: FeatureDomainSchema.optional() }),
        }),
        response: cursorPageSchema(FeatureManifestSchema),
    },
    getFeature: {
        method: "GET",
        path: "/features/{featureId}",
        status: 200,
        request: z.strictObject({ params: z.strictObject({ featureId: ResourceIdSchema }) }),
        response: FeatureManifestSchema,
    },
} as const;

const reportParams = z.strictObject({ reportId: ResourceIdSchema });

export const DIAGNOSTICS_REST_ROUTES = {
    analyzeSlamMap: {
        method: "POST",
        path: "/diagnostics/slam-map/analyze",
        status: 201,
        request: z.strictObject({ body: AnalyzeSlamMapBodySchema }),
        response: SlamMapReportSchema,
    },
    listSlamMapReports: {
        method: "GET",
        path: "/diagnostics/slam-map",
        status: 200,
        request: z.strictObject({
            query: CursorQuerySchema.extend({
                mapAssetId: ResourceIdSchema.optional(),
                sessionId: ResourceIdSchema.optional(),
                status: SlamMapStatusSchema.optional(),
            }),
        }),
        response: cursorPageSchema(SlamMapReportSchema),
    },
    getSlamMapReport: {
        method: "GET",
        path: "/diagnostics/slam-map/{reportId}",
        status: 200,
        request: z.strictObject({ params: reportParams }),
        response: SlamMapReportSchema,
    },
    analyzeAbort: {
        method: "POST",
        path: "/diagnostics/abort/analyze",
        status: 201,
        request: z.strictObject({ body: AnalyzeAbortBodySchema }),
        response: AbortReportSchema,
    },
    listAbortReports: {
        method: "GET",
        path: "/diagnostics/abort",
        status: 200,
        request: z.strictObject({
            query: CursorQuerySchema.extend({
                sessionId: ResourceIdSchema.optional(),
                bundleId: ResourceIdSchema.optional(),
                rootCause: AbortCauseSchema.optional(),
                status: AbortStatusSchema.optional(),
            }),
        }),
        response: cursorPageSchema(AbortReportSchema),
    },
    getAbortReport: {
        method: "GET",
        path: "/diagnostics/abort/{reportId}",
        status: 200,
        request: z.strictObject({ params: reportParams }),
        response: AbortReportSchema,
    },
    listRiskZones: {
        method: "GET",
        path: "/diagnostics/risk-zones",
        status: 200,
        request: z.strictObject({
            query: CursorQuerySchema.extend({
                robotId: ResourceIdSchema.optional(),
                dominantCause: AbortCauseSchema.optional(),
            }),
        }),
        response: cursorPageSchema(RiskZoneSchema),
    },
} as const;

// The v0.3 server can switch to this registry when it implements the Studio endpoints.
export const STUDIO_REST_ROUTES = {
    ...REST_ROUTES,
    getReplayInfo: {
        method: "GET",
        path: "/sessions/{sessionId}/replay/info",
        status: 200,
        request: z.strictObject({ params: sessionParams }),
        response: ReplayInfoSchema,
    },
    createReplayRun: {
        method: "POST",
        path: "/sessions/{sessionId}/replay/runs",
        status: 201,
        request: z.strictObject({ params: sessionParams, body: CreateReplayRunBodySchema }),
        response: ReplayRunSchema,
    },
    controlReplay: {
        method: "POST",
        path: "/replay/{replayId}/control",
        status: 200,
        request: z.strictObject({ params: replayParams, body: ReplayControlSchema }),
        response: ReplayRunSchema,
    },
    deleteReplay: {
        method: "DELETE",
        path: "/replay/{replayId}",
        status: 204,
        request: z.strictObject({ params: replayParams }),
        response: z.undefined(),
    },
    listReplayFrames: {
        method: "GET",
        path: "/sessions/{sessionId}/replay/frames",
        status: 200,
        request: z.strictObject({ params: sessionParams, query: ReplayFramesQuerySchema }),
        response: cursorPageSchema(ReplayFrameSchema).extend({
            recordingId: ResourceIdSchema,
            range: TimeRangeSchema,
        }),
    },
    uploadAsset: {
        method: "POST",
        path: "/assets",
        status: 201,
        requestEncoding: "multipart/form-data",
        request: z.strictObject({ body: AssetUploadBodySchema }),
        response: AssetSchema,
    },
    listAssets: {
        method: "GET",
        path: "/assets",
        status: 200,
        request: z.strictObject({
            query: CursorQuerySchema.extend({
                kind: AssetKindSchema.optional(),
                sourceAssetId: ResourceIdSchema.optional(),
            }),
        }),
        response: cursorPageSchema(AssetSchema),
    },
    getAsset: {
        method: "GET",
        path: "/assets/{assetId}",
        status: 200,
        request: z.strictObject({ params: assetParams }),
        response: AssetSchema,
    },
    getAssetContent: {
        method: "GET",
        path: "/assets/{assetId}/content",
        status: 200,
        responseEncoding: "binary",
        request: z.strictObject({ params: assetParams }),
        response: AssetContentHeadersSchema,
    },
    deleteAsset: {
        method: "DELETE",
        path: "/assets/{assetId}",
        status: 204,
        request: z.strictObject({ params: assetParams }),
        response: z.undefined(),
    },
    convertAssetToGltf: {
        method: "POST",
        path: "/assets/{assetId}/convert-gltf",
        status: 202,
        request: z.strictObject({ params: assetParams, body: ConvertGltfBodySchema }),
        response: StepToGltfJobSchema,
    },
    validateUrdfTf: {
        method: "POST",
        path: "/diagnostics/urdf-tf/validate",
        status: 201,
        request: z.strictObject({ body: UrdfTfValidateBodySchema }),
        response: UrdfTfReportSchema,
    },
    listUrdfTfReports: {
        method: "GET",
        path: "/diagnostics/urdf-tf",
        status: 200,
        request: z.strictObject({
            query: CursorQuerySchema.extend({
                urdfAssetId: ResourceIdSchema.optional(),
                sessionId: ResourceIdSchema.optional(),
                status: UrdfTfStatusSchema.optional(),
            }),
        }),
        response: cursorPageSchema(UrdfTfReportSchema),
    },
    getUrdfTfReport: {
        method: "GET",
        path: "/diagnostics/urdf-tf/{reportId}",
        status: 200,
        request: z.strictObject({ params: reportParams }),
        response: UrdfTfReportSchema,
    },
    ...DIAGNOSTICS_REST_ROUTES,
} as const;

export type RestRoute = keyof typeof REST_ROUTES;
export type RestRequestInput<Route extends RestRoute> = z.input<
    (typeof REST_ROUTES)[Route]["request"]
>;
export type RestRequest<Route extends RestRoute> = z.infer<(typeof REST_ROUTES)[Route]["request"]>;
export type RestResponse<Route extends RestRoute> = z.infer<
    (typeof REST_ROUTES)[Route]["response"]
>;
export type StudioRestRoute = keyof typeof STUDIO_REST_ROUTES;
export type StudioRestRequestInput<Route extends StudioRestRoute> = z.input<
    (typeof STUDIO_REST_ROUTES)[Route]["request"]
>;
export type StudioRestRequest<Route extends StudioRestRoute> = z.infer<
    (typeof STUDIO_REST_ROUTES)[Route]["request"]
>;
export type StudioRestResponse<Route extends StudioRestRoute> = z.infer<
    (typeof STUDIO_REST_ROUTES)[Route]["response"]
>;
export type StepToGltfJob = z.infer<typeof StepToGltfJobSchema>;
