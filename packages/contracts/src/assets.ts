import { z } from "zod";
import { PositiveCountSchema, ResourceIdSchema, UnixNsSchema } from "./common.js";

export const AssetKindSchema = z.enum([
    "urdf",
    "step",
    "gltf",
    "slam_map_yaml",
    "slam_map_image",
    "gazebo_sdf",
]);

const AssetFileNameSchema = z
    .string()
    .min(1)
    .max(255)
    .refine(
        (value) =>
            value.trim().length > 0 &&
            value !== "." &&
            value !== ".." &&
            ![...value].some(
                (char) =>
                    char === "/" ||
                    char === "\\" ||
                    char.charCodeAt(0) < 32 ||
                    char.charCodeAt(0) === 127,
            ),
        "Expected a display filename without path separators or control characters",
    );

const AssetMediaTypeSchema = z
    .string()
    .max(127)
    .regex(/^[a-z0-9][a-z0-9.+_-]*\/[a-z0-9][a-z0-9.+_-]*$/i);

export const AssetFileMetadataSchema = z.strictObject({
    fileName: AssetFileNameSchema,
    mediaType: AssetMediaTypeSchema,
    sizeBytes: PositiveCountSchema,
});

// This body is the projection of a parsed multipart file. Only the metadata is passed to Zod.
export const AssetUploadBodySchema = z.strictObject({
    kind: AssetKindSchema,
    file: AssetFileMetadataSchema,
});

export const AssetSchema = AssetFileMetadataSchema.extend({
    id: ResourceIdSchema,
    kind: AssetKindSchema,
    createdAtUnixNs: UnixNsSchema,
    sourceAssetId: ResourceIdSchema.nullable(),
}).refine(({ kind, sourceAssetId }) => sourceAssetId === null || kind === "gltf", {
    path: ["sourceAssetId"],
    message: "Only a converted glTF asset has a source asset ID",
});

// In the HTTP response these are headers. The entity itself is streamed as raw bytes.
export const AssetContentHeadersSchema = z.strictObject({
    "content-type": AssetMediaTypeSchema,
    "content-length": z
        .string()
        .regex(/^[1-9][0-9]{0,15}$/)
        .refine((value) => Number.isSafeInteger(Number(value))),
});

export const CadLengthUnitSchema = z.enum(["mm", "m"]);
export const CadConversionOptionsSchema = z.strictObject({
    sourceUnit: z.union([z.literal("auto"), CadLengthUnitSchema]).default("auto"),
    sourceUpAxis: z.enum(["y", "z"]).default("z"),
});

export const ConvertGltfBodySchema = z
    .strictObject({
        options: CadConversionOptionsSchema.prefault({}),
    })
    .prefault({});

export type AssetKind = z.infer<typeof AssetKindSchema>;
export type Asset = z.infer<typeof AssetSchema>;
export type AssetUploadBody = z.infer<typeof AssetUploadBodySchema>;
export type AssetContentHeaders = z.infer<typeof AssetContentHeadersSchema>;
export type CadConversionOptions = z.infer<typeof CadConversionOptionsSchema>;
