import { monitorEventLoopDelay } from "node:perf_hooks";
import {
    Body,
    Controller,
    Get,
    HttpCode,
    Inject,
    Injectable,
    Module,
    Param,
    Post,
    type OnApplicationShutdown,
} from "@nestjs/common";
import { z } from "zod";
import { BlackboxModule } from "../blackbox/blackbox.module.js";
import { BlackboxService } from "../blackbox/blackbox.service.js";
import { ApiException } from "../common/errors.js";
import { nowUnixNs } from "../common/ids.js";
import { SERVER_CONFIG, type ServerConfig } from "../config.js";
import { ReplayModule } from "../replay/replay.module.js";
import { ReplayService } from "../replay/replay.service.js";
import { SessionModule } from "../session/session.module.js";
import { SessionService } from "../session/session.service.js";
import { Database } from "../storage/database.js";
import { requireSession } from "../storage/lookup.js";
import { MetricWriter } from "../storage/metric-writer.js";
import { StreamingModule } from "../streaming/streaming.module.js";
import { StreamingService } from "../streaming/streaming.service.js";

const RESOLUTION_MS = 10;

@Injectable()
export class EventLoopMonitor implements OnApplicationShutdown {
    readonly #histogram = monitorEventLoopDelay({ resolution: RESOLUTION_MS });

    constructor() {
        this.#histogram.enable();
    }

    onApplicationShutdown(): void {
        this.#histogram.disable();
    }

    /** How late timers run, since the start of the server or the last reset. */
    read(reset: boolean): Record<"meanMs" | "p50Ms" | "p99Ms" | "maxMs", number> {
        const h = this.#histogram;
        // The histogram measures the whole interval. Without data the mean is NaN.
        const ms = (ns: number) =>
            Math.max(0, (Number.isFinite(ns) ? ns / 1e6 : 0) - RESOLUTION_MS);
        const result = {
            meanMs: ms(h.mean),
            p50Ms: ms(h.percentile(50)),
            p99Ms: ms(h.percentile(99)),
            maxMs: ms(h.max),
        };
        if (reset) h.reset();
        return result;
    }
}

const AbortBodySchema = z.strictObject({ reason: z.string().trim().min(1).max(500).optional() });

/** For operation and tests. Not part of @rais/contracts, so clients must not depend on it. */
@Controller("internal/v1")
export class OpsController {
    constructor(
        private readonly db: Database,
        private readonly writer: MetricWriter,
        private readonly sessions: SessionService,
        private readonly streaming: StreamingService,
        private readonly blackbox: BlackboxService,
        private readonly replay: ReplayService,
        private readonly eventLoop: EventLoopMonitor,
        @Inject(SERVER_CONFIG) private readonly config: ServerConfig,
    ) {}

    @Get("diagnostics")
    diagnostics() {
        return {
            eventLoopDelay: this.eventLoop.read(false),
            writer: this.writer.diagnostics(),
            streaming: this.streaming.diagnostics(),
            replay: this.replay.diagnostics(),
            session: this.sessions.diagnostics(),
        };
    }

    /** Starts a new measurement of the event loop delay. */
    @Post("diagnostics/event-loop/reset")
    @HttpCode(200)
    reset() {
        return this.eventLoop.read(true);
    }

    /** Acts as if Nav2 had aborted a goal. It stores data and sends nothing to the robot. */
    @Post("sessions/:sessionId/nav2-abort")
    @HttpCode(202)
    abort(@Param("sessionId") sessionId: string, @Body() body: unknown) {
        if (!this.config.blackbox.controlTrigger) {
            throw new ApiException("FORBIDDEN", "blackbox.controlTrigger is off");
        }
        const result = AbortBodySchema.safeParse(body ?? {});
        if (!result.success) {
            throw new ApiException("INVALID_ARGUMENT", z.prettifyError(result.error));
        }
        requireSession(this.db, sessionId);
        return this.blackbox.trigger(sessionId, {
            receivedUnixNs: nowUnixNs(),
            source: "control",
            topicId: null,
            details: { reason: result.data.reason ?? "Controlled trigger" },
        });
    }
}

@Module({
    imports: [SessionModule, StreamingModule, BlackboxModule, ReplayModule],
    controllers: [OpsController],
    providers: [EventLoopMonitor],
})
export class OpsModule {}
