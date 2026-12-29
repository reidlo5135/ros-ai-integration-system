import { Inject, Injectable, type OnModuleDestroy } from "@nestjs/common";
import {
    AbortReportSchema,
    MAX_AI_ABORT_HISTORY,
    MAX_AI_SAMPLES,
    RiskZoneSchema,
    SCHEMA_VERSION,
    toUnixNs,
    type AbortBlackboxBundle,
    type AbortCause,
    type AbortReport,
    type AiHttpRequestInput,
    type RiskZone,
    type RiskZoneCluster,
    type TimeRange,
} from "@rais/contracts";
import { AiClient } from "../ai-bridge/ai-client.js";
import { BlackboxService } from "../blackbox/blackbox.service.js";
import { ApiException } from "../common/errors.js";
import { newId, nowUnixNs } from "../common/ids.js";
import { SERVER_CONFIG, type ServerConfig } from "../config.js";
import { FeatureRegistry } from "../feature-registry/feature-registry.js";
import type { BagWindow } from "../replay/mcap-reader.js";
import { ReplayService } from "../replay/replay.service.js";
import { RobotService } from "../robot/robot.service.js";
import { Database, type Row } from "../storage/database.js";
import { requireSession } from "../storage/lookup.js";
import { SerialQueue } from "./serial-queue.js";

/** A recording has more than the bundle asked for, and causes can begin early. */
const MIN_BEFORE_NS = 20_000_000_000n;
const MIN_AFTER_NS = 1_000_000_000n;

/** Finds out why Nav2 gave up, and where that happens again and again. */
@Injectable()
export class AbortService implements OnModuleDestroy {
    /** The zones are made from all reports, so two analyses must not overlap. */
    readonly #queue = new SerialQueue(32);
    readonly #shutdown = new AbortController();

    constructor(
        private readonly ai: AiClient,
        private readonly blackbox: BlackboxService,
        private readonly features: FeatureRegistry,
        private readonly replay: ReplayService,
        private readonly robots: RobotService,
        private readonly db: Database,
        @Inject(SERVER_CONFIG) private readonly config: ServerConfig,
    ) {}

    onModuleDestroy(): void {
        this.#shutdown.abort();
    }

    analyze(bundleId: string): Promise<AbortReport> {
        const bundle = this.blackbox.get(bundleId);
        if (bundle.state === "CAPTURING") {
            throw new ApiException("CONFLICT", `Bundle ${bundleId} is still being captured`);
        }
        return this.#queue.run(() => this.#analyze(bundle));
    }

    get(id: string): AbortReport {
        const row = this.db.get("SELECT * FROM abort_reports WHERE id = ?", id);
        if (!row) throw new ApiException("NOT_FOUND", `No report ${id}`);
        return toAbortReport(row);
    }

    async #analyze(bundle: AbortBlackboxBundle): Promise<AbortReport> {
        const { sessionId } = bundle;
        const { eventId } = bundle.trigger;
        const robotId = requireSession(this.db, sessionId).robot_id as string;
        const { featureId } = this.robots.get(robotId);
        const feature = featureId === null ? undefined : this.features.get(featureId);
        const { recordingId, range, window } = await this.#observed(bundle, robotId);
        const trigger = BigInt(bundle.trigger.receivedUnixNs);
        const id = newId("abr");
        const { analysis, riskZones } = await this.ai.call(
            "analyzeAbort",
            {
                body: {
                    reportId: id,
                    window: {
                        fromS: seconds(BigInt(range.from) - trigger),
                        toS: seconds(BigInt(range.to) - trigger),
                    },
                    ...window,
                    parameters: bundle.parameterSnapshots.map(({ nodeName, values }) => ({
                        nodeName,
                        values,
                    })),
                    ...(feature && { kinematicsProfile: feature.kinematicsProfile }),
                    history: this.#history(robotId, eventId),
                },
            },
            { signal: this.#shutdown.signal, timeoutMs: this.config.ai.diagnosticsTimeoutMs },
        );
        const report = AbortReportSchema.parse({
            ...analysis,
            id,
            schemaVersion: SCHEMA_VERSION,
            bundleId: bundle.id,
            sessionId,
            robotId,
            recordingId,
            occurredAtUnixNs: bundle.trigger.receivedUnixNs,
            analyzedAtUnixNs: toUnixNs(nowUnixNs()),
            range,
        } satisfies AbortReport);
        this.db.write(() => {
            this.#insert(report, eventId);
            if (report.location !== null && riskZones !== null) {
                this.#replaceZones(robotId, report.location.frameId, riskZones);
            }
        });
        return report;
    }

    async #observed(
        bundle: AbortBlackboxBundle,
        robotId: string,
    ): Promise<{ recordingId: string | null; range: TimeRange; window: BagWindow }> {
        const { requestedRange, sessionId, trigger } = bundle;
        const recordingId = this.db
            .all(
                "SELECT id FROM recordings WHERE session_id = ? AND state = 'READY' ORDER BY id DESC",
                sessionId,
            )
            .map((row) => row.id as string)
            .find((id) => bundle.recordingIds.includes(id));
        const at = BigInt(trigger.receivedUnixNs);
        const from = min(BigInt(requestedRange.from), at - MIN_BEFORE_NS);
        const to = -min(-BigInt(requestedRange.to), -(at + MIN_AFTER_NS));
        const range = { from: toUnixNs(from), to: toUnixNs(to) };
        if (recordingId === undefined) {
            return { recordingId: null, range, window: await this.#snapshot(bundle) };
        }
        const connection = this.robots.configuration(robotId)?.connection;
        const window = await this.replay.analyze(sessionId, recordingId, (reader) =>
            reader.window({
                ...range,
                trigger: trigger.receivedUnixNs,
                odometryTopic: connection?.odometry.topic ?? null,
                scanTopic: connection?.nav2?.scanTopic ?? null,
                costmapTopic: connection?.nav2?.costmapTopic ?? null,
            }),
        );
        return { recordingId, range, window };
    }

    /** Without a recording, or while it is still being written, only the odometry is known. */
    async #snapshot(bundle: AbortBlackboxBundle): Promise<BagWindow> {
        const trigger = BigInt(bundle.trigger.receivedUnixNs);
        const samples = await this.blackbox.odometry(bundle.id);
        const odometry = samples.flatMap(({ receivedUnixNs, sample }) => {
            const { position: p, orientation: q, linearVelocity: v, angularVelocity: w } = sample;
            const entry = {
                offsetS: seconds(BigInt(receivedUnixNs) - trigger),
                x: Number(p.x),
                y: Number(p.y),
                yaw: Math.atan2(
                    2 * (Number(q.w) * Number(q.z) + Number(q.x) * Number(q.y)),
                    1 - 2 * (Number(q.y) ** 2 + Number(q.z) ** 2),
                ),
                linearMps: Number(v.x),
                angularRps: Number(w.z),
            };
            return Object.values(entry).every(Number.isFinite) ? [entry] : [];
        });
        const before = samples
            .map(({ receivedUnixNs }) => seconds(BigInt(receivedUnixNs) - trigger))
            .filter((offset) => offset <= 0);
        const gaps = before.map((offset, i) => (before[i + 1] ?? 0) - offset).sort((a, b) => a - b);
        const stride = Math.max(1, Math.ceil(odometry.length / MAX_AI_SAMPLES));
        return {
            streams: [
                {
                    kind: "odometry",
                    name: "blackbox snapshot",
                    sampleCount: samples.length,
                    maxGapS: gaps.at(-1) ?? null,
                    typicalGapS: gaps[Math.floor(gaps.length / 2)] ?? null,
                },
            ],
            odometry: odometry.filter((_, i) => i % stride === 0),
            command: [],
            localization: [],
            scans: [],
            costmap: null,
            missing: [
                "a finished recording, so scans, TF, costmaps and commands",
                ...(odometry.length === 0 ? ["odometry"] : []),
            ],
        };
    }

    /** Where the other aborts of the robot were. Only the latest report of an abort counts. */
    #history(
        robotId: string,
        eventId: string,
    ): AiHttpRequestInput<"analyzeAbort">["body"]["history"] {
        return this.db
            .all(
                `SELECT id, x, y, uncertainty_m, root_cause FROM abort_reports
                 WHERE robot_id = ?1 AND event_id <> ?2 AND x IS NOT NULL AND id IN
                    (SELECT max(id) FROM abort_reports WHERE robot_id = ?1 GROUP BY event_id)
                 ORDER BY occurred_at_unix_ns DESC, id DESC LIMIT ?3`,
                robotId,
                eventId,
                MAX_AI_ABORT_HISTORY,
            )
            .map((row) => ({
                x: row.x as number,
                y: row.y as number,
                reportId: row.id as string,
                rootCause: row.root_cause as AbortCause | null,
                uncertaintyM: row.uncertainty_m as number,
            }));
    }

    #insert(report: AbortReport, eventId: string): void {
        this.db.run(
            `INSERT INTO abort_reports (id, bundle_id, event_id, session_id, robot_id, status,
                root_cause, occurred_at_unix_ns, analyzed_at_unix_ns, frame_id, x, y, uncertainty_m,
                report) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            report.id,
            report.bundleId,
            eventId,
            report.sessionId,
            report.robotId,
            report.status,
            report.rootCause,
            BigInt(report.occurredAtUnixNs),
            BigInt(report.analyzedAtUnixNs),
            report.location?.frameId ?? null,
            report.location?.x ?? null,
            report.location?.y ?? null,
            report.location?.uncertaintyM ?? null,
            JSON.stringify(report),
        );
    }

    #replaceZones(robotId: string, frameId: string, zones: RiskZoneCluster[]): void {
        this.db.run("DELETE FROM risk_zones WHERE robot_id = ? AND frame_id = ?", robotId, frameId);
        for (const zone of zones) {
            const members = this.db.all(
                `SELECT event_id, occurred_at_unix_ns FROM abort_reports
                 WHERE id IN (SELECT value FROM json_each(?)) ORDER BY occurred_at_unix_ns, event_id`,
                JSON.stringify(zone.reportIds),
            );
            const first = members[0];
            if (!first || members.length !== zone.abortCount) {
                throw new ApiException("UNAVAILABLE", "The AI engine named unknown reports");
            }
            this.db.run(
                `INSERT INTO risk_zones (id, robot_id, frame_id, center_x, center_y, radius_m,
                    risk_score, dominant_cause, causes, report_ids, first_seen_at_unix_ns,
                    last_seen_at_unix_ns) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                // Stays the same when aborts are added or analyzed again.
                `zone-${first.event_id as string}`,
                robotId,
                frameId,
                zone.center.x,
                zone.center.y,
                zone.radiusM,
                zone.riskScore,
                zone.dominantCause,
                JSON.stringify(zone.causes),
                JSON.stringify(zone.reportIds),
                first.occurred_at_unix_ns!,
                members.at(-1)!.occurred_at_unix_ns!,
            );
        }
    }
}

function seconds(ns: bigint): number {
    return Number(ns) / 1e9;
}

function min(a: bigint, b: bigint): bigint {
    return a < b ? a : b;
}

export function toAbortReport(row: Row): AbortReport {
    return AbortReportSchema.parse(JSON.parse(row.report as string));
}

export function toRiskZone(row: Row): RiskZone {
    const reportIds = JSON.parse(row.report_ids as string) as string[];
    return RiskZoneSchema.parse({
        id: row.id,
        robotId: row.robot_id,
        frameId: row.frame_id,
        center: { x: row.center_x, y: row.center_y },
        radiusM: row.radius_m,
        riskScore: row.risk_score,
        abortCount: reportIds.length,
        dominantCause: row.dominant_cause,
        causes: JSON.parse(row.causes as string),
        reportIds,
        firstSeenAtUnixNs: toUnixNs(row.first_seen_at_unix_ns as bigint),
        lastSeenAtUnixNs: toUnixNs(row.last_seen_at_unix_ns as bigint),
    });
}
