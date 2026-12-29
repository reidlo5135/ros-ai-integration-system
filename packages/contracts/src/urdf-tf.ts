import { z } from "zod";
import {
    JsonObjectSchema,
    LabelSchema,
    PositiveCountSchema,
    ResourceIdSchema,
    SeveritySchema,
    UnixNsSchema,
} from "./common.js";
import { KinematicsProfileSchema } from "./features.js";
import { TfTransformSchema } from "./geometry.js";

export const TfSnapshotSchema = z.strictObject({
    capturedAtUnixNs: UnixNsSchema,
    transforms: z.array(TfTransformSchema),
});

export const TfLatencyStatsSchema = z
    .strictObject({
        parentFrameId: LabelSchema,
        childFrameId: LabelSchema,
        sampleCount: PositiveCountSchema,
        p50Ms: z.number(),
        p95Ms: z.number(),
        maxMs: z.number(),
        frequencyHz: z.number().nonnegative().optional(),
    })
    .refine(({ p50Ms, p95Ms, maxMs }) => p50Ms <= p95Ms && p95Ms <= maxMs, {
        path: ["p95Ms"],
        message: "Expected p50Ms <= p95Ms <= maxMs",
    });

export const UrdfTfObservationSchema = z.strictObject({
    tfSnapshot: TfSnapshotSchema.optional(),
    tfLatencyStats: z.array(TfLatencyStatsSchema).optional(),
    kinematicsProfile: KinematicsProfileSchema.optional(),
});

export const UrdfTfValidateBodySchema = UrdfTfObservationSchema.extend({
    urdfAssetId: ResourceIdSchema,
    sessionId: ResourceIdSchema.optional(),
    featureId: ResourceIdSchema.optional(),
})
    .refine(
        ({ sessionId, tfSnapshot, tfLatencyStats }) =>
            sessionId === undefined || (tfSnapshot === undefined && tfLatencyStats === undefined),
        { path: ["sessionId"], message: "Choose a session or inline TF observations" },
    )
    .refine(
        ({ featureId, kinematicsProfile }) =>
            featureId === undefined || kinematicsProfile === undefined,
        {
            path: ["featureId"],
            message: "Choose a feature or an inline kinematics profile",
        },
    );

export const UrdfTfStatusSchema = z.enum(["PASS", "WARN", "FAIL"]);
export const UrdfTfIssueSchema = z.strictObject({
    code: ResourceIdSchema,
    severity: SeveritySchema,
    linkOrFrameId: LabelSchema.nullable(),
    message: LabelSchema,
    evidence: JsonObjectSchema,
    suggestion: LabelSchema.nullable(),
});

export const UrdfTfValidationResultSchema = z
    .strictObject({
        status: UrdfTfStatusSchema,
        summary: LabelSchema,
        issues: z.array(UrdfTfIssueSchema),
    })
    .refine(
        ({ status, issues }) => {
            const hasError = issues.some(
                ({ severity }) => severity === "ERROR" || severity === "CRITICAL",
            );
            const hasWarning = issues.some(({ severity }) => severity === "WARNING");
            return status === (hasError ? "FAIL" : hasWarning ? "WARN" : "PASS");
        },
        { path: ["status"], message: "Expected status to match the highest issue severity" },
    );

export const UrdfTfReportSchema = UrdfTfValidationResultSchema.safeExtend({
    id: ResourceIdSchema,
    urdfAssetId: ResourceIdSchema,
    sessionId: ResourceIdSchema.nullable(),
    checkedAtUnixNs: UnixNsSchema,
});

export type TfSnapshot = z.infer<typeof TfSnapshotSchema>;
export type TfLatencyStats = z.infer<typeof TfLatencyStatsSchema>;
export type UrdfTfValidateBody = z.infer<typeof UrdfTfValidateBodySchema>;
export type UrdfTfIssue = z.infer<typeof UrdfTfIssueSchema>;
export type UrdfTfValidationResult = z.infer<typeof UrdfTfValidationResultSchema>;
export type UrdfTfReport = z.infer<typeof UrdfTfReportSchema>;
