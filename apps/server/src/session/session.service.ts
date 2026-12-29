import { EventEmitter } from "node:events";
import {
    Inject,
    Injectable,
    Logger,
    type BeforeApplicationShutdown,
    type OnApplicationBootstrap,
    type OnModuleDestroy,
} from "@nestjs/common";
import {
    SCHEMA_VERSION,
    toUnixNs,
    type EventLog,
    type MetricObservation,
    type Session,
    type SessionDetail,
    type TopicRegistry,
} from "@rais/contracts";
import { BlackboxService } from "../blackbox/blackbox.service.js";
import { ApiException, errorMessage } from "../common/errors.js";
import { newId, nowUnixNs } from "../common/ids.js";
import { within } from "../common/within.js";
import { SERVER_CONFIG, type ServerConfig } from "../config.js";
import { FeatureRegistry } from "../feature-registry/feature-registry.js";
import { RecordingService } from "../recording/recording.service.js";
import { RobotService } from "../robot/robot.service.js";
import {
    RaisSdkError,
    SDK_FACTORY,
    type OdometrySample,
    type RaisSdk,
    type SdkDiagnostics,
    type SdkFactory,
} from "../sdk/sdk.module.js";
import { Database, type Row } from "../storage/database.js";
import { EventLogStore } from "../storage/event-log.js";
import { requireSession } from "../storage/lookup.js";
import { MetricWriter } from "../storage/metric-writer.js";
import { odometryMetrics, toObservations } from "./observations.js";
import { registerTopics } from "./topics.js";

interface ActiveSession {
    id: string;
    robotId: string;
    sdk: RaisSdk;
    topics: TopicRegistry[];
    lastSampleUnixNs: bigint | null;
    failure: string | null;
    sampleErrors: number;
    ended: Promise<void> | null;
}

export interface SessionEventMap {
    observations: [sessionId: string, observations: MetricObservation[]];
    ended: [sessionId: string];
}

const SDK_STOP_TIMEOUT_MS = 10_000;
const LOSS_INTERVAL_MS = 5_000;

/** Owns the SDK. The addon allows one per process, so there is at most one running session. */
@Injectable()
export class SessionService
    implements OnApplicationBootstrap, OnModuleDestroy, BeforeApplicationShutdown
{
    readonly events = new EventEmitter<SessionEventMap>();
    readonly #logger = new Logger(SessionService.name);
    #active: ActiveSession | null = null;
    #closing = false;
    /** What a session that did not start still has to release. */
    #startCleanup: Promise<unknown> = Promise.resolve();
    #lossTimer: NodeJS.Timeout | undefined;

    constructor(
        private readonly db: Database,
        private readonly writer: MetricWriter,
        private readonly log: EventLogStore,
        private readonly robots: RobotService,
        private readonly features: FeatureRegistry,
        private readonly recordings: RecordingService,
        private readonly blackbox: BlackboxService,
        @Inject(SDK_FACTORY) private readonly createSdk: SdkFactory,
        @Inject(SERVER_CONFIG) private readonly config: ServerConfig,
    ) {}

    /** Repairs what an earlier server left behind, before the first request is served. */
    async onApplicationBootstrap(): Promise<void> {
        await this.recordings.recover();
        this.blackbox.recover();
        const reason = "The server ended without a shutdown";
        this.db.write(() => {
            const open = this.db.all(
                `SELECT s.id, s.started_at_unix_ns, (SELECT max(m.received_unix_ns)
                    FROM metric_samples m WHERE m.session_id = s.id) AS last_sample
                 FROM sessions s WHERE s.state IN ('STARTING', 'RUNNING', 'STOPPING')`,
            );
            for (const row of open) {
                this.db.run(
                    `UPDATE sessions SET state = 'FAILED', ended_at_unix_ns = ?, last_error = ?
                     WHERE id = ?`,
                    (row.last_sample ?? row.started_at_unix_ns) as bigint,
                    reason,
                    row.id as string,
                );
                this.#event(row.id as string, "session.recovered", "WARNING", { reason });
            }
        });
    }

    onModuleDestroy(): void {
        this.refuseNew();
    }

    refuseNew(): void {
        this.#closing = true;
    }

    /** The order matters: SDK, recorder, then the storage that both of them feed. */
    async beforeApplicationShutdown(): Promise<void> {
        clearInterval(this.#lossTimer);
        await this.#startCleanup;
        if (this.#active) await this.#end(this.#active);
        await this.writer.flush();
    }

    create(robotId: string, idempotencyKey: string): Session {
        if (this.#closing) throw new ApiException("UNAVAILABLE", "The server is shutting down");
        const known = this.db.get(
            "SELECT * FROM session_keys WHERE idempotency_key = ?",
            idempotencyKey,
        );
        const request = JSON.stringify({ robotId });
        if (known) {
            if (known.request === request) return this.get(known.session_id as string);
            throw new ApiException("CONFLICT", "The idempotency key was used for another request");
        }
        this.robots.get(robotId);
        const robot = this.robots.configuration(robotId);
        if (!robot) throw new ApiException("CONFLICT", `Robot ${robotId} is not configured`);
        if (this.#active) {
            throw new ApiException("CONFLICT", `Session ${this.#active.id} is still running`);
        }

        const id = newId("ses");
        const profile = robot.connection;
        const topics = registerTopics(id, profile);
        this.db.write(() => {
            this.db.run(
                `INSERT INTO sessions (id, robot_id, schema_version, state, started_at_unix_ns)
                 VALUES (?, ?, ?, 'STARTING', ?)`,
                id,
                robotId,
                SCHEMA_VERSION,
                nowUnixNs(),
            );
            this.db.run("INSERT INTO session_keys VALUES (?, ?, ?)", idempotencyKey, request, id);
            for (const { id: topicId, name, messageType, qos, unit } of topics) {
                this.db.run(
                    "INSERT INTO topic_registry VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                    topicId,
                    id,
                    name,
                    messageType,
                    qos.reliability,
                    qos.durability,
                    qos.depth,
                    unit,
                );
            }
        });

        let sdk: RaisSdk | undefined;
        let session: ActiveSession;
        try {
            sdk = this.createSdk({
                domainId: profile.domainId,
                queueCapacity: this.config.sdk.queueCapacity,
            });
            session = {
                id,
                robotId,
                sdk,
                topics,
                lastSampleUnixNs: null,
                failure: null,
                sampleErrors: 0,
                ended: null,
            };
            const feature =
                robot.featureId === null ? undefined : this.features.get(robot.featureId);
            const metrics = odometryMetrics(profile.odometry.topic, feature);
            sdk.subscribeOdometry(profile.odometry, (sample) =>
                this.#onSample(session, sample, metrics),
            );
            this.blackbox.begin({ sessionId: id, profile, feature, topics });
        } catch (error) {
            this.#startFailed(id, sdk, error);
        }
        this.#active = session;
        this.#setState(id, "RUNNING");
        this.#event(id, "session.started", "INFO", { robotId });
        this.recordings.start(id, profile.domainId, topics);
        this.#lossTimer = setInterval(() => this.#saveLoss(session), LOSS_INTERVAL_MS);
        sdk.onFailure((error) => this.#onSdkFailure(session, error));
        return this.get(id);
    }

    /** Resolves when everything of the session is stored. Repeated calls wait for the same end. */
    async stop(id: string): Promise<Session> {
        requireSession(this.db, id);
        if (this.#active?.id === id) await this.#end(this.#active);
        return this.get(id);
    }

    get(id: string): Session {
        return this.toSession(requireSession(this.db, id));
    }

    detail(id: string): SessionDetail {
        const topics = this.db.all(
            "SELECT * FROM topic_registry WHERE session_id = ? ORDER BY name, message_type",
            id,
        );
        return {
            ...this.get(id),
            topics: topics.map((row) => ({
                id: row.id as string,
                name: row.name as string,
                messageType: row.message_type as string,
                qos: {
                    reliability: row.qos_reliability,
                    durability: row.qos_durability,
                    depth: Number(row.qos_depth),
                } as TopicRegistry["qos"],
                unit: row.unit as string | null,
            })),
        };
    }

    toSession(row: Row): Session {
        const id = row.id as string;
        const active = this.#active?.id === id ? this.#active : null;
        return {
            id,
            robotId: row.robot_id as string,
            schemaVersion: SCHEMA_VERSION,
            state: row.state as Session["state"],
            startedAtUnixNs: toUnixNs(row.started_at_unix_ns as bigint),
            endedAtUnixNs:
                row.ended_at_unix_ns === null ? null : toUnixNs(row.ended_at_unix_ns as bigint),
            lastError: row.last_error as string | null,
            loss: active
                ? this.#loss(active)
                : {
                      nativeDropped: Number(row.native_dropped),
                      nativeRejected: Number(row.native_rejected),
                      writerDropped: Number(row.writer_dropped),
                  },
        };
    }

    /** Null unless the session is receiving samples. */
    liveTopics(id: string): TopicRegistry[] | null {
        return this.#active?.id === id && this.#active.ended === null ? this.#active.topics : null;
    }

    robotStatus(
        robotId: string,
    ): { diagnostics: SdkDiagnostics; lastSampleUnixNs: bigint | null } | null {
        if (this.#active?.robotId !== robotId) return null;
        return {
            diagnostics: this.#active.sdk.diagnostics(),
            lastSampleUnixNs: this.#active.lastSampleUnixNs,
        };
    }

    diagnostics(): { sessionId: string; sampleErrors: number; sdk: SdkDiagnostics } | null {
        if (!this.#active) return null;
        const { id, sampleErrors, sdk } = this.#active;
        return { sessionId: id, sampleErrors, sdk: sdk.diagnostics() };
    }

    #startFailed(id: string, sdk: RaisSdk | undefined, error: unknown): never {
        this.#startCleanup = Promise.all([
            this.blackbox.stopMonitor(id).then(() => this.blackbox.end(id)),
            sdk?.stop(),
        ]).catch((cause: unknown) => this.#logger.error(`Cleanup: ${errorMessage(cause)}`));
        const message = errorMessage(error);
        this.db.write(() => {
            this.#setState(id, "FAILED", message);
            // The same key may be used to try again.
            this.db.run("DELETE FROM session_keys WHERE session_id = ?", id);
            this.#event(id, "session.failed", "ERROR", { error: message });
        });
        // INVALID_STATE: the SDK of the session before is still stopping.
        const code =
            error instanceof RaisSdkError && error.code === "INVALID_STATE"
                ? "CONFLICT"
                : "UNAVAILABLE";
        throw new ApiException(code, `The session did not start: ${message}`, { cause: error });
    }

    /** Runs for every message. An exception here would end the process, so none may get out. */
    #onSample(
        session: ActiveSession,
        sample: OdometrySample,
        metrics: ReturnType<typeof odometryMetrics>,
    ): void {
        try {
            session.lastSampleUnixNs = sample.receivedUnixNs;
            const observations = toObservations(sample, session.topics[0]!.id, metrics);
            this.writer.enqueue(session.id, observations);
            this.blackbox.recordOdometry(session.id, sample);
            this.events.emit("observations", session.id, observations);
        } catch (error) {
            session.sampleErrors += 1;
            if (session.sampleErrors === 1) this.#logger.error(`Sample: ${errorMessage(error)}`);
        }
    }

    #onSdkFailure(session: ActiveSession, error: Error): void {
        session.failure = errorMessage(error);
        this.#logger.error(`SDK failed in ${session.id}: ${session.failure}`);
        void this.#end(session);
    }

    #end(session: ActiveSession): Promise<void> {
        session.ended ??= this.#shutDown(session).catch((error: unknown) => {
            this.#logger.error(`Session ${session.id} did not end well: ${errorMessage(error)}`);
            this.#active = null;
            this.events.emit("ended", session.id);
        });
        return session.ended;
    }

    async #shutDown(session: ActiveSession): Promise<void> {
        const { id, sdk } = session;
        clearInterval(this.#lossTimer);
        const problems = session.failure === null ? [] : [session.failure];
        const step = async (name: string, work: () => void | Promise<void>) => {
            try {
                await work();
            } catch (error) {
                problems.push(`${name}: ${errorMessage(error)}`);
            }
        };
        // Each step runs even if one before it failed: a recorder must not be left running.
        await step("State", () => this.#setState(id, "STOPPING"));
        await step("SDK", () =>
            within(sdk.stop(), SDK_STOP_TIMEOUT_MS, () => {
                throw new Error("The SDK did not stop in time");
            }),
        );
        await step("Nav2 monitor", () => this.blackbox.stopMonitor(id));
        await step("Recorder", () => this.recordings.stop(id));
        await step("Blackbox", () => this.blackbox.end(id));
        await step("Storage", () => this.writer.flush());

        const lastError = problems.length > 0 ? problems.join("; ") : null;
        this.db.write(() => {
            this.#saveLoss(session);
            this.#setState(id, lastError === null ? "STOPPED" : "FAILED", lastError);
            this.#event(
                id,
                lastError === null ? "session.stopped" : "session.failed",
                lastError === null ? "INFO" : "ERROR",
                lastError === null ? {} : { error: lastError },
            );
        });
        this.#active = null;
        this.events.emit("ended", id);
    }

    #loss({ id, sdk }: ActiveSession): Session["loss"] {
        const { dropped, rejected } = sdk.diagnostics();
        return {
            nativeDropped: dropped,
            nativeRejected: rejected,
            writerDropped: this.writer.dropped(id),
        };
    }

    #saveLoss(session: ActiveSession): void {
        const { nativeDropped, nativeRejected, writerDropped } = this.#loss(session);
        try {
            this.db.write(() =>
                this.db.run(
                    `UPDATE sessions SET native_dropped = ?, native_rejected = ?, writer_dropped = ?
                     WHERE id = ?`,
                    nativeDropped,
                    nativeRejected,
                    writerDropped,
                    session.id,
                ),
            );
        } catch (error) {
            this.#logger.error(`Loss counters: ${errorMessage(error)}`);
        }
    }

    #setState(id: string, state: Session["state"], lastError: string | null = null): void {
        const ended = state === "STOPPED" || state === "FAILED" ? nowUnixNs() : null;
        this.db.write(() =>
            this.db.run(
                "UPDATE sessions SET state = ?, last_error = ?, ended_at_unix_ns = ? WHERE id = ?",
                state,
                lastError,
                ended,
                id,
            ),
        );
    }

    #event(
        sessionId: string,
        kind: string,
        severity: EventLog["severity"],
        details: Record<string, string>,
    ): void {
        this.log.append({
            sessionId,
            kind,
            severity,
            source: "session",
            details,
            receivedUnixNs: nowUnixNs(),
        });
    }
}
