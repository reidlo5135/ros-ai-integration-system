import { z } from "zod";
import { CadConversionOptionsSchema, CadLengthUnitSchema } from "./assets.js";
import { LabelSchema, PositiveCountSchema, SchemaVersionSchema } from "./common.js";
import { UrdfTfObservationSchema, UrdfTfValidationResultSchema } from "./urdf-tf.js";

const CadBackendSchema = z.discriminatedUnion("state", [
    z.strictObject({ state: z.literal("AVAILABLE"), name: LabelSchema }),
    z.strictObject({ state: z.literal("UNAVAILABLE"), reason: LabelSchema }),
]);

export const AiHealthSchema = z
    .strictObject({
        schemaVersion: SchemaVersionSchema,
        status: z.enum(["OK", "DEGRADED"]),
        capabilities: z
            .array(z.enum(["step-to-gltf", "urdf-tf"]))
            .refine((values) => new Set(values).size === values.length, "Duplicate capability"),
        cadBackend: CadBackendSchema,
    })
    .refine(
        ({ status, capabilities, cadBackend }) =>
            capabilities.includes("step-to-gltf") === (cadBackend.state === "AVAILABLE") &&
            (status === "OK") === (capabilities.length === 2),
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
export type AiHealth = z.infer<typeof AiHealthSchema>;
