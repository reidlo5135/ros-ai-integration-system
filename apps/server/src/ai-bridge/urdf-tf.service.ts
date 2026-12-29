import { Injectable } from "@nestjs/common";
import {
    toUnixNs,
    UrdfTfReportSchema,
    type UrdfTfReport,
    type UrdfTfValidateBody,
} from "@rais/contracts";
import { AssetStore } from "../asset/asset-store.js";
import { ApiException } from "../common/errors.js";
import { newId, nowUnixNs } from "../common/ids.js";
import { FeatureRegistry } from "../feature-registry/feature-registry.js";
import { ReplayService } from "../replay/replay.service.js";
import { Database, type Row } from "../storage/database.js";
import { AiClient } from "./ai-client.js";

/** Collects what services/ai needs for a check, and keeps its findings. */
@Injectable()
export class UrdfTfService {
    constructor(
        private readonly ai: AiClient,
        private readonly assets: AssetStore,
        private readonly features: FeatureRegistry,
        private readonly replay: ReplayService,
        private readonly db: Database,
    ) {}

    async validate(body: UrdfTfValidateBody): Promise<UrdfTfReport> {
        const { urdfAssetId, sessionId, featureId, ...inline } = body;
        const urdfXml = await this.#urdf(urdfAssetId);
        const feature = featureId === undefined ? undefined : this.features.get(featureId);
        if (featureId !== undefined && !feature) {
            throw new ApiException("NOT_FOUND", `No feature ${featureId}`);
        }
        const result = await this.ai.call("validateUrdfTf", {
            body: {
                urdfXml,
                ...inline,
                ...(feature && { kinematicsProfile: feature.kinematicsProfile }),
                ...(sessionId !== undefined && (await this.#observed(sessionId))),
            },
        });
        const checkedAt = nowUnixNs();
        const report: UrdfTfReport = {
            id: newId("utr"),
            urdfAssetId,
            sessionId: sessionId ?? null,
            checkedAtUnixNs: toUnixNs(checkedAt),
            ...result,
        };
        this.db.write(() =>
            this.db.run(
                `INSERT INTO urdf_tf_reports (id, urdf_asset_id, session_id, status, summary,
                    checked_at_unix_ns, issues) VALUES (?, ?, ?, ?, ?, ?, ?)`,
                report.id,
                urdfAssetId,
                report.sessionId,
                report.status,
                report.summary,
                checkedAt,
                JSON.stringify(report.issues),
            ),
        );
        return report;
    }

    get(id: string): UrdfTfReport {
        const row = this.db.get("SELECT * FROM urdf_tf_reports WHERE id = ?", id);
        if (!row) throw new ApiException("NOT_FOUND", `No report ${id}`);
        return toReportDto(row);
    }

    async #urdf(assetId: string): Promise<string> {
        if (this.assets.get(assetId).kind !== "urdf") {
            throw new ApiException("INVALID_ARGUMENT", `Asset ${assetId} is not a URDF`);
        }
        const content = await this.assets.read(assetId);
        try {
            const text = new TextDecoder("utf-8", { fatal: true }).decode(content);
            if (text.trim() !== "") return text;
        } catch {
            // reported below
        }
        throw new ApiException("INVALID_ARGUMENT", `Asset ${assetId} is not UTF-8 text`);
    }

    async #observed(sessionId: string) {
        const { capturedAt, transforms, latency, recordedTo } = await this.replay.tf(sessionId);
        const capturedAtUnixNs = capturedAt ?? recordedTo;
        if (capturedAtUnixNs === null) {
            throw new ApiException("CONFLICT", `The recording of ${sessionId} is empty`);
        }
        // Without TF in the recording the snapshot is empty, and the engine reports what is missing.
        return { tfSnapshot: { capturedAtUnixNs, transforms }, tfLatencyStats: latency };
    }
}

export function toReportDto(row: Row): UrdfTfReport {
    return UrdfTfReportSchema.parse({
        id: row.id,
        urdfAssetId: row.urdf_asset_id,
        sessionId: row.session_id,
        status: row.status,
        summary: row.summary,
        checkedAtUnixNs: toUnixNs(row.checked_at_unix_ns as bigint),
        issues: JSON.parse(row.issues as string),
    });
}
