import { FeatureManifestSchema, type FeatureManifest } from "@rais/contracts";
import definition from "./manifest.json" with { type: "json" };

export const manifest: FeatureManifest = FeatureManifestSchema.parse(definition);
