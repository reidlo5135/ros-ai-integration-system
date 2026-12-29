import { Controller, Module } from "@nestjs/common";
import type {
    StepToGltfJob,
    StudioRestRequest,
    StudioRestResponse,
    UrdfTfReport,
} from "@rais/contracts";
import { AssetModule } from "../asset/asset.module.js";
import { ContractRequest, ContractRoute } from "../common/contract-route.js";
import { decodeCursor, toPage } from "../common/cursor.js";
import { JobModule } from "../job/job.module.js";
import { ReplayModule } from "../replay/replay.module.js";
import { Database } from "../storage/database.js";
import { AiClient } from "./ai-client.js";
import { ConversionService } from "./conversion.service.js";
import { toReportDto, UrdfTfService } from "./urdf-tf.service.js";

@Controller()
export class AiBridgeController {
    constructor(
        private readonly db: Database,
        private readonly conversions: ConversionService,
        private readonly urdfTf: UrdfTfService,
    ) {}

    @ContractRoute("convertAssetToGltf")
    convert(
        @ContractRequest("convertAssetToGltf")
        { params, body }: StudioRestRequest<"convertAssetToGltf">,
    ): StepToGltfJob {
        return this.conversions.start(params.assetId, body.options);
    }

    @ContractRoute("validateUrdfTf")
    validate(
        @ContractRequest("validateUrdfTf") { body }: StudioRestRequest<"validateUrdfTf">,
    ): Promise<UrdfTfReport> {
        return this.urdfTf.validate(body);
    }

    @ContractRoute("listUrdfTfReports")
    list(
        @ContractRequest("listUrdfTfReports") { query }: StudioRestRequest<"listUrdfTfReports">,
    ): StudioRestResponse<"listUrdfTfReports"> {
        const rows = this.db.all(
            `SELECT * FROM urdf_tf_reports WHERE id > ?1 AND (?2 IS NULL OR urdf_asset_id = ?2)
                AND (?3 IS NULL OR session_id = ?3) AND (?4 IS NULL OR status = ?4)
             ORDER BY id LIMIT ?5`,
            decodeCursor(query.cursor, "listUrdfTfReports", query, 1)?.[0] ?? "",
            query.urdfAssetId ?? null,
            query.sessionId ?? null,
            query.status ?? null,
            query.limit + 1,
        );
        const key = (row: (typeof rows)[number]) => [row.id as string];
        return toPage(rows, query.limit, "listUrdfTfReports", query, key, toReportDto);
    }

    @ContractRoute("getUrdfTfReport")
    get(
        @ContractRequest("getUrdfTfReport") { params }: StudioRestRequest<"getUrdfTfReport">,
    ): UrdfTfReport {
        return this.urdfTf.get(params.reportId);
    }
}

@Module({
    imports: [AssetModule, JobModule, ReplayModule],
    controllers: [AiBridgeController],
    providers: [AiClient, ConversionService, UrdfTfService],
    exports: [AiClient],
})
export class AiBridgeModule {}
