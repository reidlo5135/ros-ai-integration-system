import { basename } from "node:path";
import { promisify } from "node:util";
import { deflate } from "node:zlib";
import { Inject, Injectable, type OnModuleDestroy } from "@nestjs/common";
import {
    SCHEMA_VERSION,
    SlamMapReportSchema,
    toUnixNs,
    type AnalyzeSlamMapBody,
    type AiHttpRequestInput,
    type SlamMapReport,
} from "@rais/contracts";
import { parse } from "yaml";
import { z } from "zod";
import { AiClient } from "../ai-bridge/ai-client.js";
import { AssetStore } from "../asset/asset-store.js";
import { ApiException, errorMessage } from "../common/errors.js";
import { newId, nowUnixNs } from "../common/ids.js";
import { SERVER_CONFIG, type ServerConfig } from "../config.js";
import { ReplayService } from "../replay/replay.service.js";
import { RobotService } from "../robot/robot.service.js";
import { Database, type Row } from "../storage/database.js";
import { requireSession } from "../storage/lookup.js";
import { SerialQueue } from "./serial-queue.js";

type MapRequest = AiHttpRequestInput<"analyzeSlamMap">["body"]["map"];
type MapFile = Omit<MapRequest, "imageZlibBase64"> & { image: string };

/** The frame that SLAM and nav2_map_server use by default, and the only one that is looked for. */
const MAP_FRAME = "map";
/** The engine accepts 8 MiB, and the scans need some of it. */
const MAX_IMAGE_CHARS = 6 * 1024 * 1024;
const SLAM_NODES = new Set(["slam_toolbox", "amcl"]);

const MapYamlSchema = z.object({
    image: z.string().min(1),
    mode: z.enum(["trinary", "scale"]).default("trinary"),
    resolution: z.number().positive(),
    origin: z.tuple([z.number(), z.number()]).rest(z.number()),
    negate: z.union([z.boolean(), z.literal([0, 1])]).default(false),
    occupied_thresh: z.number().min(0).max(1).default(0.65),
    free_thresh: z.number().min(0).max(1).default(0.196),
});

/** Compares a SLAM map with itself and with a recording, and keeps what was found. */
@Injectable()
export class SlamMapService implements OnModuleDestroy {
    readonly #queue = new SerialQueue(8);
    readonly #shutdown = new AbortController();

    constructor(
        private readonly ai: AiClient,
        private readonly assets: AssetStore,
        private readonly replay: ReplayService,
        private readonly robots: RobotService,
        private readonly db: Database,
        @Inject(SERVER_CONFIG) private readonly config: ServerConfig,
    ) {}

    onModuleDestroy(): void {
        this.#shutdown.abort();
    }

    analyze(body: AnalyzeSlamMapBody): Promise<SlamMapReport> {
        // What the caller can correct is checked before the queue.
        this.#yamlAsset(body.mapAssetId);
        const recordingId =
            body.sessionId === undefined
                ? null
                : (body.recordingId ?? this.replay.latest(body.sessionId));
        return this.#queue.run(() => this.#analyze(body, recordingId));
    }

    get(id: string): SlamMapReport {
        const row = this.db.get("SELECT * FROM slam_map_reports WHERE id = ?", id);
        if (!row) throw new ApiException("NOT_FOUND", `No report ${id}`);
        return toSlamMapReport(row);
    }

    async #analyze(body: AnalyzeSlamMapBody, recordingId: string | null): Promise<SlamMapReport> {
        const { mapAssetId, sessionId = null } = body;
        const { image, ...map } = readMapYaml(await this.assets.read(mapAssetId), mapAssetId);
        const imageAssetId = this.#imageAsset(body.imageAssetId, image);
        const compressed = await promisify(deflate)(await this.assets.read(imageAssetId));
        const imageZlibBase64 = compressed.toString("base64");
        if (imageZlibBase64.length > MAX_IMAGE_CHARS) {
            throw new ApiException("INVALID_ARGUMENT", `The map image ${image} is too large`);
        }
        const observed =
            sessionId === null || recordingId === null
                ? null
                : await this.replay.analyze(sessionId, recordingId, (reader) =>
                      reader.scans(this.#scanTopic(sessionId)),
                  );
        const analysis = await this.ai.call(
            "analyzeSlamMap",
            {
                body: {
                    map: { ...map, imageZlibBase64 },
                    scans: observed?.scans ?? [],
                    missing: observed?.missing ?? ["a recording of a drive in the map"],
                    parameters: sessionId === null ? [] : this.#parameters(sessionId),
                },
            },
            { signal: this.#shutdown.signal, timeoutMs: this.config.ai.diagnosticsTimeoutMs },
        );
        const analyzedAt = nowUnixNs();
        const report = SlamMapReportSchema.parse({
            ...analysis,
            id: newId("smr"),
            schemaVersion: SCHEMA_VERSION,
            mapAssetId,
            imageAssetId,
            sessionId,
            recordingId,
            frameId: MAP_FRAME,
            observedRange:
                observed?.from && observed.to
                    ? { from: observed.from, to: toUnixNs(BigInt(observed.to) + 1n) }
                    : null,
            analyzedAtUnixNs: toUnixNs(analyzedAt),
        } satisfies SlamMapReport);
        this.db.write(() =>
            this.db.run(
                `INSERT INTO slam_map_reports (id, map_asset_id, session_id, status,
                    analyzed_at_unix_ns, report) VALUES (?, ?, ?, ?, ?, ?)`,
                report.id,
                mapAssetId,
                sessionId,
                report.status,
                analyzedAt,
                JSON.stringify(report),
            ),
        );
        return report;
    }

    #yamlAsset(id: string): void {
        if (this.assets.get(id).kind !== "slam_map_yaml") {
            throw new ApiException("INVALID_ARGUMENT", `Asset ${id} is not the YAML file of a map`);
        }
    }

    #imageAsset(wanted: string | undefined, image: string): string {
        if (wanted !== undefined) {
            if (this.assets.get(wanted).kind === "slam_map_image") return wanted;
            throw new ApiException("INVALID_ARGUMENT", `Asset ${wanted} is not a map image`);
        }
        const name = basename(image);
        const row = this.db.get(
            `SELECT id FROM assets WHERE kind = 'slam_map_image' AND file_name = ?
             ORDER BY id DESC LIMIT 1`,
            name,
        );
        if (row) return row.id as string;
        throw new ApiException("INVALID_ARGUMENT", `The map needs its image ${name} as an asset`);
    }

    #scanTopic(sessionId: string): string | null {
        const robotId = requireSession(this.db, sessionId).robot_id as string;
        return this.robots.configuration(robotId)?.connection.nav2?.scanTopic ?? null;
    }

    /** What the nodes were running with when an abort of this session was captured. */
    #parameters(sessionId: string): { nodeName: string; values: Record<string, never> }[] {
        const row = this.db.get(
            `SELECT parameter_snapshots FROM abort_blackbox_bundles
             WHERE session_id = ? AND parameter_snapshots <> '[]' ORDER BY id DESC LIMIT 1`,
            sessionId,
        );
        const snapshots = JSON.parse((row?.parameter_snapshots as string | undefined) ?? "[]") as {
            nodeName: string;
            values: Record<string, never>;
        }[];
        return snapshots
            .filter(({ nodeName }) => SLAM_NODES.has(nodeName.split("/").at(-1)!))
            .map(({ nodeName, values }) => ({ nodeName, values }));
    }
}

function readMapYaml(content: Buffer, assetId: string): MapFile {
    let input: unknown;
    try {
        input = parse(new TextDecoder("utf-8", { fatal: true }).decode(content));
    } catch (error) {
        throw new ApiException(
            "INVALID_ARGUMENT",
            `Asset ${assetId} is not a YAML file: ${errorMessage(error)}`,
        );
    }
    const result = MapYamlSchema.safeParse(input);
    if (!result.success) {
        throw new ApiException(
            "INVALID_ARGUMENT",
            `Asset ${assetId} does not describe a map:\n${z.prettifyError(result.error)}`,
        );
    }
    const { image, resolution, origin, negate, occupied_thresh, free_thresh } = result.data;
    return {
        image,
        resolutionM: resolution,
        origin: { x: origin[0], y: origin[1], yaw: origin[2] ?? 0 },
        negate: Boolean(negate),
        occupiedThreshold: occupied_thresh,
        freeThreshold: free_thresh,
    };
}

export function toSlamMapReport(row: Row): SlamMapReport {
    return SlamMapReportSchema.parse(JSON.parse(row.report as string));
}
