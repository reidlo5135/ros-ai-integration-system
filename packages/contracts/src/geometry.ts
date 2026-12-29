import { z } from "zod";
import { LabelSchema, SourceTimeSchema } from "./common.js";

export const Vector3Schema = z.strictObject({ x: z.number(), y: z.number(), z: z.number() });
export const QuaternionSchema = Vector3Schema.extend({ w: z.number() });

export const TfTransformSchema = z.strictObject({
    parentFrameId: LabelSchema,
    childFrameId: LabelSchema,
    translation: Vector3Schema,
    rotation: QuaternionSchema,
    sourceTime: SourceTimeSchema.nullable(),
    isStatic: z.boolean(),
});

export type TfTransform = z.infer<typeof TfTransformSchema>;
