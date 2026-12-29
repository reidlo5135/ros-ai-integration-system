import { z } from "zod";
import {
    CountSchema,
    LabelSchema,
    PositiveCountSchema,
    QosProfileSchema,
    ResourceIdSchema,
    SchemaVersionSchema,
    SeveritySchema,
} from "./common.js";

export const FeatureDomainSchema = z.enum(["amr", "agv", "oht", "fleet", "vehicle"]);

const KinematicsParameterSchema = z
    .discriminatedUnion("type", [
        z.strictObject({
            name: ResourceIdSchema,
            type: z.literal("number"),
            unit: LabelSchema.optional(),
            min: z.number().optional(),
            max: z.number().optional(),
        }),
        z.strictObject({ name: ResourceIdSchema, type: z.literal("boolean") }),
        z.strictObject({ name: ResourceIdSchema, type: z.literal("string") }),
    ])
    .refine(
        (parameter) =>
            parameter.type !== "number" ||
            parameter.min === undefined ||
            parameter.max === undefined ||
            parameter.min <= parameter.max,
        { path: ["max"], message: "Expected max to be at least min" },
    );

export const KinematicsProfileSchema = z.strictObject({
    kind: z.enum([
        "diff_drive",
        "ackermann",
        "omnidirectional",
        "mecanum",
        "swerve",
        "rail_guided",
        "mixed",
    ]),
    parameters: z.array(KinematicsParameterSchema),
});

const TopicAdapterSchema = z.strictObject({
    id: ResourceIdSchema,
    topic: LabelSchema,
    messageType: LabelSchema,
    qos: QosProfileSchema.optional(),
});

const MetricAdapterSchema = z.strictObject({
    id: ResourceIdSchema,
    topicAdapterId: ResourceIdSchema,
    fieldPath: z.array(ResourceIdSchema).min(1),
    unit: LabelSchema.nullable(),
});

const AlarmRuleSchema = z.strictObject({
    id: ResourceIdSchema,
    metricAdapterId: ResourceIdSchema,
    operator: z.enum(["lt", "lte", "eq", "gte", "gt"]),
    threshold: z.number(),
    severity: SeveritySchema,
});

const BlackboxTriggerRuleSchema = z.strictObject({
    id: ResourceIdSchema,
    eventKind: z.literal("nav2.abort"),
    preWindowMs: CountSchema,
    postWindowMs: PositiveCountSchema,
    maxBufferBytes: PositiveCountSchema,
});

const StudioWidgetSchema = z.strictObject({
    id: ResourceIdSchema,
    kind: z.enum(["card", "chart", "overlay", "timeline"]),
    title: LabelSchema,
    metricAdapterIds: z.array(ResourceIdSchema),
});

export const FeatureManifestSchema = z
    .strictObject({
        schemaVersion: SchemaVersionSchema,
        id: ResourceIdSchema,
        name: LabelSchema,
        domain: FeatureDomainSchema,
        kinematicsProfile: KinematicsProfileSchema,
        topicAdapters: z.array(TopicAdapterSchema),
        metricAdapters: z.array(MetricAdapterSchema),
        alarmRules: z.array(AlarmRuleSchema),
        blackboxTriggerRules: z.array(BlackboxTriggerRuleSchema),
        studioWidgets: z.array(StudioWidgetSchema),
    })
    .superRefine((manifest, ctx) => {
        function uniqueIds(items: { id: string }[], path: string) {
            const ids = new Set<string>();
            for (const [i, { id }] of items.entries()) {
                if (ids.has(id)) {
                    ctx.addIssue({
                        code: "custom",
                        path: [path, i, "id"],
                        message: "Duplicate ID",
                    });
                }
                ids.add(id);
            }
            return ids;
        }

        const topicIds = uniqueIds(manifest.topicAdapters, "topicAdapters");
        const metricIds = uniqueIds(manifest.metricAdapters, "metricAdapters");
        uniqueIds(manifest.alarmRules, "alarmRules");
        uniqueIds(manifest.blackboxTriggerRules, "blackboxTriggerRules");
        uniqueIds(manifest.studioWidgets, "studioWidgets");

        const names = manifest.kinematicsProfile.parameters.map(({ name }) => name);
        if (new Set(names).size !== names.length) {
            ctx.addIssue({
                code: "custom",
                path: ["kinematicsProfile", "parameters"],
                message: "Duplicate parameter name",
            });
        }
        for (const [i, adapter] of manifest.metricAdapters.entries()) {
            if (!topicIds.has(adapter.topicAdapterId)) {
                ctx.addIssue({
                    code: "custom",
                    path: ["metricAdapters", i, "topicAdapterId"],
                    message: "Unknown topic adapter",
                });
            }
        }
        for (const [i, rule] of manifest.alarmRules.entries()) {
            if (!metricIds.has(rule.metricAdapterId)) {
                ctx.addIssue({
                    code: "custom",
                    path: ["alarmRules", i, "metricAdapterId"],
                    message: "Unknown metric adapter",
                });
            }
        }
        for (const [i, widget] of manifest.studioWidgets.entries()) {
            if (widget.metricAdapterIds.some((id) => !metricIds.has(id))) {
                ctx.addIssue({
                    code: "custom",
                    path: ["studioWidgets", i, "metricAdapterIds"],
                    message: "Unknown metric adapter",
                });
            }
        }
    });

export type FeatureDomain = z.infer<typeof FeatureDomainSchema>;
export type FeatureManifest = z.infer<typeof FeatureManifestSchema>;
export type KinematicsProfile = z.infer<typeof KinematicsProfileSchema>;
