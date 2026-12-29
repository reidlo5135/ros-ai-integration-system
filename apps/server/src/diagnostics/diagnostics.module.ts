import { Controller, Module } from "@nestjs/common";
import type {
    AbortReport,
    SlamMapReport,
    StudioRestRequest,
    StudioRestResponse,
} from "@rais/contracts";
import { AiBridgeModule } from "../ai-bridge/ai-bridge.module.js";
import { AssetModule } from "../asset/asset.module.js";
import { BlackboxModule } from "../blackbox/blackbox.module.js";
import { ContractRequest, ContractRoute } from "../common/contract-route.js";
import { decodeCursor, toPage } from "../common/cursor.js";
import { ReplayModule } from "../replay/replay.module.js";
import { SessionModule } from "../session/session.module.js";
import { Database, type Row } from "../storage/database.js";
import { AbortService, toAbortReport, toRiskZone } from "./abort.service.js";
import { SlamMapService, toSlamMapReport } from "./slam-map.service.js";

const byId = (row: Row) => [row.id as string];

/** Diagnoses only read, and what they recommend is for people. No route applies a parameter. */
@Controller()
export class DiagnosticsController {
    constructor(
        private readonly db: Database,
        private readonly slamMaps: SlamMapService,
        private readonly aborts: AbortService,
    ) {}

    @ContractRoute("analyzeSlamMap")
    analyzeSlamMap(
        @ContractRequest("analyzeSlamMap") { body }: StudioRestRequest<"analyzeSlamMap">,
    ): Promise<SlamMapReport> {
        return this.slamMaps.analyze(body);
    }

    @ContractRoute("listSlamMapReports")
    listSlamMapReports(
        @ContractRequest("listSlamMapReports") { query }: StudioRestRequest<"listSlamMapReports">,
    ): StudioRestResponse<"listSlamMapReports"> {
        const rows = this.db.all(
            `SELECT * FROM slam_map_reports WHERE id > ?1 AND (?2 IS NULL OR map_asset_id = ?2)
                AND (?3 IS NULL OR session_id = ?3) AND (?4 IS NULL OR status = ?4)
             ORDER BY id LIMIT ?5`,
            decodeCursor(query.cursor, "listSlamMapReports", query, 1)?.[0] ?? "",
            query.mapAssetId ?? null,
            query.sessionId ?? null,
            query.status ?? null,
            query.limit + 1,
        );
        return toPage(rows, query.limit, "listSlamMapReports", query, byId, toSlamMapReport);
    }

    @ContractRoute("getSlamMapReport")
    getSlamMapReport(
        @ContractRequest("getSlamMapReport") { params }: StudioRestRequest<"getSlamMapReport">,
    ): SlamMapReport {
        return this.slamMaps.get(params.reportId);
    }

    @ContractRoute("analyzeAbort")
    analyzeAbort(
        @ContractRequest("analyzeAbort") { body }: StudioRestRequest<"analyzeAbort">,
    ): Promise<AbortReport> {
        return this.aborts.analyze(body.bundleId);
    }

    @ContractRoute("listAbortReports")
    listAbortReports(
        @ContractRequest("listAbortReports") { query }: StudioRestRequest<"listAbortReports">,
    ): StudioRestResponse<"listAbortReports"> {
        const rows = this.db.all(
            `SELECT * FROM abort_reports WHERE id > ?1 AND (?2 IS NULL OR session_id = ?2)
                AND (?3 IS NULL OR bundle_id = ?3) AND (?4 IS NULL OR root_cause = ?4)
                AND (?5 IS NULL OR status = ?5) ORDER BY id LIMIT ?6`,
            decodeCursor(query.cursor, "listAbortReports", query, 1)?.[0] ?? "",
            query.sessionId ?? null,
            query.bundleId ?? null,
            query.rootCause ?? null,
            query.status ?? null,
            query.limit + 1,
        );
        return toPage(rows, query.limit, "listAbortReports", query, byId, toAbortReport);
    }

    @ContractRoute("getAbortReport")
    getAbortReport(
        @ContractRequest("getAbortReport") { params }: StudioRestRequest<"getAbortReport">,
    ): AbortReport {
        return this.aborts.get(params.reportId);
    }

    @ContractRoute("listRiskZones")
    listRiskZones(
        @ContractRequest("listRiskZones") { query }: StudioRestRequest<"listRiskZones">,
    ): StudioRestResponse<"listRiskZones"> {
        const rows = this.db.all(
            `SELECT * FROM risk_zones WHERE id > ?1 AND (?2 IS NULL OR robot_id = ?2)
                AND (?3 IS NULL OR dominant_cause = ?3) ORDER BY id LIMIT ?4`,
            decodeCursor(query.cursor, "listRiskZones", query, 1)?.[0] ?? "",
            query.robotId ?? null,
            query.dominantCause ?? null,
            query.limit + 1,
        );
        return toPage(rows, query.limit, "listRiskZones", query, byId, toRiskZone);
    }
}

@Module({
    imports: [AiBridgeModule, AssetModule, BlackboxModule, ReplayModule, SessionModule],
    controllers: [DiagnosticsController],
    providers: [SlamMapService, AbortService],
})
export class DiagnosticsModule {}
