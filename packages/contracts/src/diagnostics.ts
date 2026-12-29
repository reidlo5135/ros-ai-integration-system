import { z } from "zod";
import {
    CountSchema,
    JsonObjectSchema,
    LabelSchema,
    PositiveCountSchema,
    ResourceIdSchema,
    SchemaVersionSchema,
    SeveritySchema,
    TimeRangeSchema,
    UnixNsSchema,
} from "./common.js";

const RatioSchema = z.number().min(0).max(1);

/** In m and rad, in the frame that the surrounding object names. */
export const Pose2dSchema = z.strictObject({ x: z.number(), y: z.number(), yaw: z.number() });
export const Point2dSchema = z.strictObject({ x: z.number(), y: z.number() });

const unique = <T>(values: T[]) => new Set(values).size === values.length;

// Localization trust. rais::analytics computes it; UNKNOWN means that nothing could be judged.

export const TrustLevelSchema = z.enum(["OK", "DEGRADED", "LOST", "UNKNOWN"]);
export const TrustEvidenceTagSchema = z.enum([
    "NO_MAP",
    "FEW_RETURNS",
    "BETTER_POSE_NEARBY",
    "FITS_NOWHERE",
    "MAP_CHANGED",
    "POSE_JUMP",
    "POSE_INVALID",
]);

export const LocalizationTrustSchema = z
    .strictObject({
        /** 1: trust the pose, 0: do not. */
        score: RatioSchema.nullable(),
        level: TrustLevelSchema,
        evidenceTags: z.array(TrustEvidenceTagSchema).refine(unique, "Duplicate evidence tag"),
        /** Root mean square distance from the scan to the nearest occupied cells of the map. */
        scanMatchResidualM: z.number().nonnegative().nullable(),
        summary: LabelSchema,
    })
    .refine(({ score, level }) => (score === null) === (level === "UNKNOWN"), {
        path: ["score"],
        message: "Expected a score unless the level is UNKNOWN",
    });

// Recommendations. No route applies them: a person decides, and changes the robot elsewhere.

export const ParameterPatchSchema = z
    .strictObject({
        node: LabelSchema,
        parameter: LabelSchema,
        currentValue: z.json(),
        /** UPSTREAM_DEFAULT: the robot was not asked, so this is only what the package ships. */
        basis: z.enum(["SNAPSHOT", "UPSTREAM_DEFAULT"]),
        recommendedValue: z.json(),
        unit: LabelSchema.nullable(),
        reason: LabelSchema,
    })
    .refine(
        ({ currentValue, recommendedValue }) =>
            JSON.stringify(currentValue) !== JSON.stringify(recommendedValue),
        { path: ["recommendedValue"], message: "Expected a change" },
    );

// UC-1: defects of a SLAM map

export const SlamDefectKindSchema = z.enum([
    "DRIFT",
    "GHOST_OBSTACLE",
    "DOUBLE_WALL",
    "CORRIDOR_SKEW",
]);

const BoundingBoxSchema = z
    .strictObject({ minX: z.number(), minY: z.number(), maxX: z.number(), maxY: z.number() })
    .refine(({ minX, minY, maxX, maxY }) => minX < maxX && minY < maxY, {
        message: "Expected a box with an area",
    });

export const SlamDefectSchema = z.strictObject({
    id: ResourceIdSchema,
    kind: SlamDefectKindSchema,
    severity: SeveritySchema,
    confidence: RatioSchema,
    region: z.strictObject({
        boundingBox: BoundingBoxSchema,
        polygon: z.array(Point2dSchema).min(3).max(64),
    }),
    message: LabelSchema,
    evidence: JsonObjectSchema,
    suggestion: LabelSchema.nullable(),
});

const SlamCheckSchema = z
    .strictObject({
        kind: SlamDefectKindSchema,
        state: z.enum(["CHECKED", "NO_DATA"]),
        /** What was missing. */
        reason: LabelSchema.nullable(),
    })
    .refine(({ state, reason }) => (state === "NO_DATA") === (reason !== null), {
        path: ["reason"],
        message: "Expected a reason only for NO_DATA",
    });

export const SlamMapStatusSchema = z.enum(["OK", "DEFECTS_FOUND", "NO_DATA"]);

export const SlamMapAnalysisSchema = z
    .strictObject({
        status: SlamMapStatusSchema,
        summary: LabelSchema,
        checks: z.array(SlamCheckSchema).length(SlamDefectKindSchema.options.length),
        defects: z.array(SlamDefectSchema),
        parameterPatches: z.array(ParameterPatchSchema),
        scanMatch: z
            .strictObject({
                scanCount: PositiveCountSchema,
                beamCount: PositiveCountSchema,
                residualP50M: z.number().nonnegative(),
                residualP95M: z.number().nonnegative(),
                /** Beams that end at a wall of the map. */
                inlierRatio: RatioSchema,
            })
            .nullable(),
        missing: z.array(LabelSchema),
        engineVersion: LabelSchema,
    })
    .superRefine(({ status, checks, defects }, ctx) => {
        const issue = (path: string, message: string) =>
            ctx.addIssue({ code: "custom", path: [path], message });
        if (!unique(checks.map(({ kind }) => kind))) issue("checks", "Duplicate check");
        if (!unique(defects.map(({ id }) => id))) issue("defects", "Duplicate defect ID");
        const checked = new Set(
            checks.filter(({ state }) => state === "CHECKED").map(({ kind }) => kind),
        );
        if (defects.some(({ kind }) => !checked.has(kind))) {
            issue("defects", "A defect needs its check");
        }
        const expected = defects.length > 0 ? "DEFECTS_FOUND" : checked.size > 0 ? "OK" : "NO_DATA";
        if (status !== expected) issue("status", `Expected ${expected}`);
    });

export const AnalyzeSlamMapBodySchema = z
    .strictObject({
        /** An asset of the kind slam_map_yaml. */
        mapAssetId: ResourceIdSchema,
        /** Without it, the newest image with the name that the YAML has. */
        imageAssetId: ResourceIdSchema.optional(),
        /** Without a session only the map is checked, and DRIFT and GHOST_OBSTACLE have NO_DATA. */
        sessionId: ResourceIdSchema.optional(),
        recordingId: ResourceIdSchema.optional(),
    })
    .refine(({ sessionId, recordingId }) => recordingId === undefined || sessionId !== undefined, {
        path: ["recordingId"],
        message: "A recording needs its session",
    });

export const SlamMapReportSchema = SlamMapAnalysisSchema.safeExtend({
    id: ResourceIdSchema,
    schemaVersion: SchemaVersionSchema,
    mapAssetId: ResourceIdSchema,
    imageAssetId: ResourceIdSchema,
    sessionId: ResourceIdSchema.nullable(),
    recordingId: ResourceIdSchema.nullable(),
    /** The frame of all coordinates. */
    frameId: LabelSchema,
    /** When the scans were recorded. Null without scans. */
    observedRange: TimeRangeSchema.nullable(),
    analyzedAtUnixNs: UnixNsSchema,
});

// UC-2: causes of Nav2 aborts, and where they happen

export const AbortCauseSchema = z.enum([
    "LOCALIZATION_DRIFT",
    "COSTMAP_INFLATION",
    "PLANNER_OSCILLATION",
    "KINEMATICS_LIMIT",
    "SENSOR_TF_FAULT",
]);
export const AbortStatusSchema = z.enum(["CLASSIFIED", "INCONCLUSIVE", "NO_DATA"]);

const AbortEvidenceSchema = z.strictObject({
    feature: ResourceIdSchema,
    value: z.number(),
    unit: LabelSchema.nullable(),
    /** The rule compares the value with this. */
    threshold: z.number(),
    exceeded: z.boolean(),
    supports: AbortCauseSchema,
    message: LabelSchema,
});

export const AbortAnalysisSchema = z
    .strictObject({
        status: AbortStatusSchema,
        rootCause: AbortCauseSchema.nullable(),
        confidence: RatioSchema.nullable(),
        summary: LabelSchema,
        /** All causes, the most likely first. Empty for NO_DATA. */
        candidates: z.array(z.strictObject({ cause: AbortCauseSchema, score: RatioSchema })),
        /** The two opinions behind the scores, so that they can be compared. */
        ruleCause: AbortCauseSchema.nullable(),
        modelCause: AbortCauseSchema.nullable(),
        evidence: z.array(AbortEvidenceSchema),
        parameterPatches: z.array(ParameterPatchSchema),
        /** Where the robot was at the abort. Null if that is not known in the map frame. */
        location: Pose2dSchema.extend({
            frameId: LabelSchema,
            uncertaintyM: z.number().nonnegative(),
        }).nullable(),
        missing: z.array(LabelSchema),
        sampleCounts: z.record(ResourceIdSchema, CountSchema),
        featureSchemaVersion: LabelSchema,
        ruleVersion: LabelSchema,
        modelVersion: LabelSchema,
    })
    .superRefine((analysis, ctx) => {
        const { status, rootCause, confidence, candidates } = analysis;
        const issue = (path: string, message: string) =>
            ctx.addIssue({ code: "custom", path: [path], message });
        const isClassified = status === "CLASSIFIED";
        if ((rootCause !== null) !== isClassified) issue("rootCause", "Only for CLASSIFIED");
        if ((confidence !== null) !== isClassified) issue("confidence", "Only for CLASSIFIED");
        const count = status === "NO_DATA" ? 0 : AbortCauseSchema.options.length;
        if (candidates.length !== count || !unique(candidates.map(({ cause }) => cause))) {
            issue("candidates", `Expected ${count} different causes`);
        }
        if (candidates.some(({ score }, i) => i > 0 && score > candidates[i - 1]!.score)) {
            issue("candidates", "Expected the highest score first");
        }
        if (isClassified && candidates[0]?.cause !== rootCause) {
            issue("rootCause", "Expected the first candidate");
        }
    });

export const AnalyzeAbortBodySchema = z.strictObject({ bundleId: ResourceIdSchema });

export const AbortReportSchema = AbortAnalysisSchema.safeExtend({
    id: ResourceIdSchema,
    schemaVersion: SchemaVersionSchema,
    bundleId: ResourceIdSchema,
    sessionId: ResourceIdSchema,
    robotId: ResourceIdSchema,
    recordingId: ResourceIdSchema.nullable(),
    occurredAtUnixNs: UnixNsSchema,
    analyzedAtUnixNs: UnixNsSchema,
    /** The time that was looked at. */
    range: TimeRangeSchema,
});

const riskZoneFields = {
    center: Point2dSchema,
    radiusM: z.number().positive(),
    /** Grows with the number of aborts. It ranks zones and is not a probability. */
    riskScore: RatioSchema,
    abortCount: PositiveCountSchema,
    dominantCause: AbortCauseSchema.nullable(),
    causes: z.array(z.strictObject({ cause: AbortCauseSchema, count: PositiveCountSchema })),
    /** One report per abort. */
    reportIds: z.array(ResourceIdSchema).min(1),
};
const countsReports = ({ abortCount, reportIds }: { abortCount: number; reportIds: string[] }) =>
    abortCount === reportIds.length;

export const RiskZoneClusterSchema = z
    .strictObject(riskZoneFields)
    .refine(countsReports, { path: ["abortCount"], message: "Expected one report per abort" });

export const RiskZoneSchema = z
    .strictObject({
        id: ResourceIdSchema,
        robotId: ResourceIdSchema,
        frameId: LabelSchema,
        ...riskZoneFields,
        firstSeenAtUnixNs: UnixNsSchema,
        lastSeenAtUnixNs: UnixNsSchema,
    })
    .refine(countsReports, { path: ["abortCount"], message: "Expected one report per abort" });

export type Pose2d = z.infer<typeof Pose2dSchema>;
export type LocalizationTrust = z.infer<typeof LocalizationTrustSchema>;
export type ParameterPatch = z.infer<typeof ParameterPatchSchema>;
export type SlamDefectKind = z.infer<typeof SlamDefectKindSchema>;
export type SlamDefect = z.infer<typeof SlamDefectSchema>;
export type SlamMapAnalysis = z.infer<typeof SlamMapAnalysisSchema>;
export type AnalyzeSlamMapBody = z.infer<typeof AnalyzeSlamMapBodySchema>;
export type SlamMapReport = z.infer<typeof SlamMapReportSchema>;
export type AbortCause = z.infer<typeof AbortCauseSchema>;
export type AbortAnalysis = z.infer<typeof AbortAnalysisSchema>;
export type AbortReport = z.infer<typeof AbortReportSchema>;
export type RiskZoneCluster = z.infer<typeof RiskZoneClusterSchema>;
export type RiskZone = z.infer<typeof RiskZoneSchema>;
