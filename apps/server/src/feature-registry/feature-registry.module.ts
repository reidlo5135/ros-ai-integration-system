import { Controller, Global, Module } from "@nestjs/common";
import type { FeatureManifest, RestRequest, RestResponse } from "@rais/contracts";
import { ContractRequest, ContractRoute } from "../common/contract-route.js";
import { decodeCursor, toPage } from "../common/cursor.js";
import { ApiException } from "../common/errors.js";
import { SERVER_CONFIG, type ServerConfig } from "../config.js";
import { FeatureRegistry } from "./feature-registry.js";

@Controller()
export class FeatureController {
    constructor(private readonly registry: FeatureRegistry) {}

    @ContractRoute("listFeatures")
    list(
        @ContractRequest("listFeatures") { query }: RestRequest<"listFeatures">,
    ): RestResponse<"listFeatures"> {
        const after = decodeCursor(query.cursor, "listFeatures", query, 1)?.[0] ?? "";
        const manifests = this.registry
            .list()
            .filter(({ id, domain }) => id > after && domain === (query.domain ?? domain));
        return toPage(
            manifests,
            query.limit,
            "listFeatures",
            query,
            ({ id }) => [id],
            (manifest) => manifest,
        );
    }

    @ContractRoute("getFeature")
    get(@ContractRequest("getFeature") { params }: RestRequest<"getFeature">): FeatureManifest {
        const manifest = this.registry.get(params.featureId);
        if (!manifest) throw new ApiException("NOT_FOUND", `No feature ${params.featureId}`);
        return manifest;
    }
}

@Global()
@Module({
    controllers: [FeatureController],
    providers: [
        {
            provide: FeatureRegistry,
            inject: [SERVER_CONFIG],
            useFactory: ({ features }: ServerConfig) => FeatureRegistry.load(features),
        },
    ],
    exports: [FeatureRegistry],
})
export class FeatureRegistryModule {}
