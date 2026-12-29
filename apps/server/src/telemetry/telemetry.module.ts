import { Controller, Module } from "@nestjs/common";
import {
    toUnixNs,
    type MetricObservation,
    type MetricSample,
    type RestRequest,
    type RestResponse,
    type TimeRange,
} from "@rais/contracts";
import { ContractRequest, ContractRoute } from "../common/contract-route.js";
import { decodeCursor, toPage } from "../common/cursor.js";
import { nowUnixNs } from "../common/ids.js";
import { SessionModule } from "../session/session.module.js";
import { SessionService } from "../session/session.service.js";
import { Database, type Row } from "../storage/database.js";
import { toEventLog } from "../storage/event-log.js";

@Controller()
export class TelemetryController {
    constructor(
        private readonly db: Database,
        private readonly sessions: SessionService,
    ) {}

    @ContractRoute("listTelemetry")
    telemetry(
        @ContractRequest("listTelemetry") { params, query }: RestRequest<"listTelemetry">,
    ): RestResponse<"listTelemetry"> {
        const { loss } = this.sessions.get(params.sessionId);
        const filters = { ...query, ...params };
        const after = decodeCursor(query.cursor, "listTelemetry", filters, 2);
        const { sql, values } = timeSeriesFilter(params.sessionId, query, after, "metric");
        const rows = this.db.all(
            `SELECT * FROM metric_samples WHERE ${sql} ORDER BY received_unix_ns, id LIMIT ?`,
            ...values,
            query.limit + 1,
        );
        // Two queries, because SQLite uses the index only for a single min or max.
        const bound = (order: "min" | "max") =>
            this.db.get(
                `SELECT ${order}(received_unix_ns) AS t FROM metric_samples WHERE session_id = ?`,
                params.sessionId,
            )?.t as bigint | null;
        const from = bound("min");
        const to = bound("max");
        const coverage =
            from === null || to === null ? null : { from: toUnixNs(from), to: toUnixNs(to + 1n) };
        const page = toPage(
            rows,
            query.limit,
            "listTelemetry",
            filters,
            (row) => [String(row.received_unix_ns), String(row.id)],
            toMetricSample,
        );
        const lost = loss.nativeDropped + loss.nativeRejected + loss.writerDropped > 0;
        return { ...page, coverage, dataStatus: dataStatus(page.items, query, coverage, lost) };
    }

    @ContractRoute("listEvents")
    events(
        @ContractRequest("listEvents") { params, query }: RestRequest<"listEvents">,
    ): RestResponse<"listEvents"> {
        const session = this.sessions.get(params.sessionId);
        const filters = { ...query, ...params };
        const after = decodeCursor(query.cursor, "listEvents", filters, 2);
        const { sql, values } = timeSeriesFilter(params.sessionId, query, after, "kind");
        const rows = this.db.all(
            `SELECT * FROM event_logs WHERE ${sql} ORDER BY received_unix_ns, id LIMIT ?`,
            ...values,
            query.limit + 1,
        );
        // Events are rare, so their own times say nothing about how long somebody was watching.
        const coverage = {
            from: session.startedAtUnixNs,
            to: toUnixNs(BigInt(session.endedAtUnixNs ?? nowUnixNs()) + 1_000_000n),
        };
        const page = toPage(
            rows,
            query.limit,
            "listEvents",
            filters,
            (row) => [String(row.received_unix_ns), row.id as string],
            toEventLog,
        );
        return { ...page, coverage, dataStatus: dataStatus(page.items, query, coverage, false) };
    }
}

function timeSeriesFilter(
    sessionId: string,
    query: { from: string; to: string; topicId?: string; metric?: string; kind?: string },
    after: string[] | null,
    column: "metric" | "kind",
): { sql: string; values: (string | bigint)[] } {
    const conditions = ["session_id = ?", "received_unix_ns >= ?", "received_unix_ns < ?"];
    // A page starts at the time of the cursor, so that the index finds it directly.
    const values: (string | bigint)[] = [
        sessionId,
        BigInt(after?.[0] ?? query.from),
        BigInt(query.to),
    ];
    if (after) {
        conditions.push("(received_unix_ns, id) > (?, ?)");
        values.push(BigInt(after[0]!), column === "metric" ? BigInt(after[1]!) : after[1]!);
    }
    if (query.topicId !== undefined) {
        conditions.push("topic_id = ?");
        values.push(query.topicId);
    }
    const value = query[column];
    if (value !== undefined) {
        conditions.push(`${column} = ?`);
        values.push(value);
    }
    return { sql: conditions.join(" AND "), values };
}

function dataStatus(
    items: unknown[],
    query: TimeRange,
    coverage: TimeRange | null,
    lost: boolean,
): "AVAILABLE" | "PARTIAL" | "NO_DATA" {
    if (items.length === 0 || coverage === null) return "NO_DATA";
    const covered =
        BigInt(coverage.from) <= BigInt(query.from) && BigInt(query.to) <= BigInt(coverage.to);
    return covered && !lost ? "AVAILABLE" : "PARTIAL";
}

function toMetricSample(row: Row): MetricSample {
    return {
        // Padded, so that sorting the IDs as text gives the order of the pages.
        id: String(row.id).padStart(16, "0"),
        sessionId: row.session_id as string,
        topicId: row.topic_id as string,
        metric: row.metric as string,
        unit: row.unit as string | null,
        reading: { quality: row.quality, value: row.value } as MetricObservation["reading"],
        receivedUnixNs: toUnixNs(row.received_unix_ns as bigint),
        sourceTime:
            row.source_sec === null
                ? null
                : { sec: Number(row.source_sec), nanosec: Number(row.source_nanosec) },
        sourceClock: row.source_clock as MetricObservation["sourceClock"],
        native:
            row.native_sequence === null
                ? null
                : {
                      subscriptionId: Number(row.native_subscription_id),
                      sequence: Number(row.native_sequence),
                  },
    };
}

@Module({ imports: [SessionModule], controllers: [TelemetryController] })
export class TelemetryModule {}
