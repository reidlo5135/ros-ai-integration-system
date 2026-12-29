import { Injectable } from "@nestjs/common";
import { EventLogSchema, toUnixNs, type EventLog } from "@rais/contracts";
import { newId } from "../common/ids.js";
import { Database, type Row } from "./database.js";

@Injectable()
export class EventLogStore {
    constructor(private readonly db: Database) {}

    append(
        event: Omit<EventLog, "id" | "receivedUnixNs" | "topicId"> & {
            receivedUnixNs: bigint;
            topicId?: string | null;
        },
    ): EventLog {
        const log = EventLogSchema.parse({
            ...event,
            id: newId("evt"),
            topicId: event.topicId ?? null,
            receivedUnixNs: toUnixNs(event.receivedUnixNs),
        });
        this.db.write(() =>
            this.db.run(
                "INSERT INTO event_logs VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                log.id,
                log.sessionId,
                log.topicId,
                event.receivedUnixNs,
                log.kind,
                log.severity,
                log.source,
                JSON.stringify(log.details),
            ),
        );
        return log;
    }

    between(sessionId: string, from: bigint, to: bigint): EventLog[] {
        return this.db
            .all(
                `SELECT * FROM event_logs WHERE session_id = ? AND received_unix_ns >= ?
                    AND received_unix_ns < ? ORDER BY received_unix_ns, id`,
                sessionId,
                from,
                to,
            )
            .map(toEventLog);
    }
}

export function toEventLog(row: Row): EventLog {
    return {
        id: row.id as string,
        sessionId: row.session_id as string,
        topicId: row.topic_id as string | null,
        receivedUnixNs: toUnixNs(row.received_unix_ns as bigint),
        kind: row.kind as string,
        severity: row.severity as EventLog["severity"],
        source: row.source as string,
        details: JSON.parse(row.details as string) as EventLog["details"],
    };
}
