import { readFile } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
import { FeatureManifestSchema, type FeatureManifest } from "@rais/contracts";
import { z } from "zod";

export class FeatureRegistry {
    readonly #manifests = new Map<string, FeatureManifest>();

    /** Reads every entry of the configuration. One bad manifest stops the server from starting. */
    static async load(entries: string[]): Promise<FeatureRegistry> {
        const registry = new FeatureRegistry();
        for (const entry of entries) registry.register(await readManifest(entry), entry);
        return registry;
    }

    register(input: unknown, origin = "manifest"): FeatureManifest {
        const result = FeatureManifestSchema.safeParse(input);
        if (!result.success) {
            throw new Error(`Invalid feature ${origin}:\n${z.prettifyError(result.error)}`);
        }
        if (this.#manifests.has(result.data.id)) {
            throw new Error(`Feature ${result.data.id} is registered twice (${origin})`);
        }
        this.#manifests.set(result.data.id, result.data);
        return result.data;
    }

    get(id: string): FeatureManifest | undefined {
        return this.#manifests.get(id);
    }

    list(): FeatureManifest[] {
        return [...this.#manifests.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
    }
}

async function readManifest(entry: string): Promise<unknown> {
    if (entry.endsWith(".json")) return JSON.parse(await readFile(entry, "utf8"));
    const module = (await import(isAbsolute(entry) ? pathToFileURL(entry).href : entry)) as Record<
        string,
        unknown
    >;
    return module.manifest ?? module.default;
}
