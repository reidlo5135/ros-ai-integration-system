import { Controller, Module } from "@nestjs/common";
import { toUnixNs, type RestRequest, type RestResponse } from "@rais/contracts";
import { BlackboxModule } from "../blackbox/blackbox.module.js";
import { ContractRequest, ContractRoute } from "../common/contract-route.js";
import { decodeCursor, toPage } from "../common/cursor.js";
import { RecordingModule } from "../recording/recording.module.js";
import { RobotService, toRobot, toRobotDto } from "../robot/robot.service.js";
import { Database } from "../storage/database.js";
import { SessionService } from "./session.service.js";
import { topicsOf } from "./topics.js";

@Controller()
export class SessionController {
    constructor(
        private readonly db: Database,
        private readonly sessions: SessionService,
    ) {}

    @ContractRoute("listSessions")
    list(
        @ContractRequest("listSessions") { query }: RestRequest<"listSessions">,
    ): RestResponse<"listSessions"> {
        const after = decodeCursor(query.cursor, "listSessions", query, 2);
        const rows = this.db.all(
            `SELECT * FROM sessions WHERE (?1 IS NULL OR (started_at_unix_ns, id) > (?1, ?2))
                AND (?3 IS NULL OR robot_id = ?3) AND (?4 IS NULL OR state = ?4)
                AND (?5 IS NULL OR started_at_unix_ns >= ?5)
                AND (?6 IS NULL OR started_at_unix_ns < ?6)
             ORDER BY started_at_unix_ns, id LIMIT ?7`,
            after && BigInt(after[0]!),
            after && after[1]!,
            query.robotId ?? null,
            query.state ?? null,
            query.from === undefined ? null : BigInt(query.from),
            query.to === undefined ? null : BigInt(query.to),
            query.limit + 1,
        );
        return toPage(
            rows,
            query.limit,
            "listSessions",
            query,
            (row) => [String(row.started_at_unix_ns), row.id as string],
            (row) => this.sessions.toSession(row),
        );
    }

    @ContractRoute("getSession")
    get(
        @ContractRequest("getSession") { params }: RestRequest<"getSession">,
    ): RestResponse<"getSession"> {
        return this.sessions.detail(params.sessionId);
    }

    @ContractRoute("createSession")
    create(
        @ContractRequest("createSession") { headers, body }: RestRequest<"createSession">,
    ): RestResponse<"createSession"> {
        return this.sessions.create(body.robotId, headers["idempotency-key"]);
    }

    @ContractRoute("stopSession")
    stop(
        @ContractRequest("stopSession") { params }: RestRequest<"stopSession">,
    ): Promise<RestResponse<"stopSession">> {
        return this.sessions.stop(params.sessionId);
    }
}

/** Here and not in a module of its own, because the connection state comes from the session. */
@Controller()
export class RobotController {
    constructor(
        private readonly db: Database,
        private readonly robots: RobotService,
        private readonly sessions: SessionService,
    ) {}

    @ContractRoute("listRobots")
    list(
        @ContractRequest("listRobots") { query }: RestRequest<"listRobots">,
    ): RestResponse<"listRobots"> {
        const after = decodeCursor(query.cursor, "listRobots", query, 1)?.[0] ?? "";
        const rows = this.db.all(
            "SELECT * FROM robots WHERE id > ? ORDER BY id LIMIT ?",
            after,
            query.limit + 1,
        );
        return toPage(
            rows,
            query.limit,
            "listRobots",
            query,
            (row) => [row.id as string],
            (row) => toRobotDto(toRobot(row)),
        );
    }

    @ContractRoute("getRobot")
    get(
        @ContractRequest("getRobot") { params }: RestRequest<"getRobot">,
    ): RestResponse<"getRobot"> {
        const robot = this.robots.get(params.robotId);
        const status = this.sessions.robotStatus(robot.id);
        const last = this.db.get(
            `SELECT last_error, (SELECT max(received_unix_ns) FROM metric_samples
                WHERE session_id = sessions.id) AS observed
             FROM sessions WHERE robot_id = ? ORDER BY started_at_unix_ns DESC, id DESC LIMIT 1`,
            robot.id,
        );
        const observed = status?.lastSampleUnixNs ?? (last?.observed as bigint | null | undefined);
        const profile = this.robots.configuration(robot.id)?.connection;
        return {
            ...toRobotDto(robot),
            // Without a session nobody looks, so the robot may well be there.
            connectionState: !status
                ? "UNKNOWN"
                : status.diagnostics.matchedPublishers > 0
                  ? "ONLINE"
                  : "OFFLINE",
            observedAtUnixNs: observed == null ? null : toUnixNs(observed),
            lastError: (last?.last_error as string | null | undefined) ?? null,
            supportedTopics: profile
                ? topicsOf(profile).map(({ name, messageType }) => ({ name, messageType }))
                : [],
        };
    }
}

@Module({
    imports: [RecordingModule, BlackboxModule],
    controllers: [SessionController, RobotController],
    providers: [RobotService, SessionService],
    exports: [RobotService, SessionService],
})
export class SessionModule {}
