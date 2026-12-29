import {
    Inject,
    Injectable,
    Logger,
    type OnApplicationBootstrap,
    type OnModuleDestroy,
} from "@nestjs/common";
import {
    REPLAY_WS_PATH,
    ReplaySubscribeSchema,
    SCHEMA_VERSION,
    toUnixNs,
    type ApiError,
    type ReplayControl,
    type ReplayFrame,
    type ReplayInfo,
    type ReplayRun,
    type ReplayServerMessage,
    type StudioRestRequest,
    type StudioRestResponse,
} from "@rais/contracts";
import type { WebSocket } from "ws";
import { z } from "zod";
import { decodeCursor, toPage } from "../common/cursor.js";
import { ApiException, errorMessage } from "../common/errors.js";
import { newId } from "../common/ids.js";
import { SERVER_CONFIG, type ServerConfig } from "../config.js";
import { inspectBag, type BagInfo } from "../recording/bag.js";
import { RecordingService } from "../recording/recording.service.js";
import { Database } from "../storage/database.js";
import { requireSession } from "../storage/lookup.js";
import { WsGateway, type WsHandler } from "../ws/ws-gateway.js";
import { DEFAULT_READER_COMMAND, McapReader, type BagFrame, type BagTf } from "./mcap-reader.js";
import { Playback } from "./playback.js";
import { ReplayClient, type Body } from "./replay-client.js";

interface Topic {
    id: string;
    name: string;
    messageType: string;
}

/** What is needed to turn the content of a bag into frames of the contract. */
interface Recording {
    id: string;
    sessionId: string;
    bagPath: string;
    bag: BagInfo;
    topics: Map<string, Topic>;
    sourceClock: Extract<ReplayFrame, { kind: "odometry" }>["sourceClock"];
}

interface Run {
    playback: Playback;
    reader: McapReader;
    clients: Set<ReplayClient>;
    /** performance.now() of the last request, or of the last client that left. */
    lastUseMs: number;
}

const KIND_BY_TYPE: Record<string, ReplayFrame["kind"]> = {
    "nav_msgs/msg/Odometry": "odometry",
    "tf2_msgs/msg/TFMessage": "tf",
};
const FRAMES_PER_READ = 1_000;
/** Readers for REST queries are kept this long, because a page is rarely the only one. */
const READER_IDLE_MS = 15_000;

/** Shows recordings again. Nothing here writes to a bag or to ROS. */
@Injectable()
export class ReplayService implements OnApplicationBootstrap, OnModuleDestroy {
    readonly #logger = new Logger(ReplayService.name);
    readonly #runs = new Map<string, Run>();
    readonly #analyses = new Set<McapReader>();
    readonly #readers = new Map<string, { reader: McapReader; timer: NodeJS.Timeout }>();
    #cleaner: NodeJS.Timeout | undefined;
    #closing = false;

    constructor(
        private readonly db: Database,
        private readonly recordings: RecordingService,
        gateway: WsGateway,
        @Inject(SERVER_CONFIG) private readonly config: ServerConfig,
    ) {
        gateway.register(REPLAY_WS_PATH, (socket) => this.#connect(socket));
        gateway.beforeClosing(() => {
            this.#closing = true;
            // The clients are told by the close code that the server ends.
            for (const { playback } of this.#runs.values()) playback.dispose();
        });
    }

    onApplicationBootstrap(): void {
        const interval = Math.min(this.config.replay.idleTimeoutMs, 60_000);
        this.#cleaner = setInterval(() => this.#deleteIdleRuns(), interval);
    }

    async onModuleDestroy(): Promise<void> {
        this.#closing = true;
        clearInterval(this.#cleaner);
        const readers = [...this.#runs.values()].map(({ reader }) => reader);
        readers.push(...this.#analyses);
        for (const { reader, timer } of this.#readers.values()) {
            clearTimeout(timer);
            readers.push(reader);
        }
        for (const { playback } of this.#runs.values()) playback.dispose();
        this.#runs.clear();
        this.#readers.clear();
        await Promise.all(readers.map((reader) => reader.close()));
    }

    async info(sessionId: string): Promise<ReplayInfo> {
        requireSession(this.db, sessionId);
        const rows = this.db.all(
            "SELECT id FROM recordings WHERE session_id = ? AND state = 'READY' ORDER BY id",
            sessionId,
        );
        const recordings = await Promise.all(
            rows.map(async (row) => {
                const { id, bag, topics } = await this.#recording(row.id as string);
                const range = toRange(bag);
                return {
                    recordingId: id,
                    state: "READY" as const,
                    range,
                    topics: [...topics.values()].map(({ id: topicId, name, messageType }) => ({
                        topicId,
                        name,
                        messageType,
                        messageCount: Number(bag.messagesByTopic.get(name) ?? 0n),
                    })),
                    messageCount: Number(bag.messageCount),
                    durationNs: range
                        ? toUnixNs(BigInt(range.to) - BigInt(range.from))
                        : toUnixNs(0n),
                };
            }),
        );
        return { sessionId, recordings };
    }

    async create(
        sessionId: string,
        { recordingId, startAtUnixNs, speed }: StudioRestRequest<"createReplayRun">["body"],
    ): Promise<ReplayRun> {
        const recording = await this.#recordingOf(sessionId, recordingId);
        const range = toRange(recording.bag);
        if (!range) throw new ApiException("CONFLICT", `Recording ${recordingId} is empty`);
        if (this.#closing) throw new ApiException("UNAVAILABLE", "The server is shutting down");
        if (this.#runs.size >= this.config.replay.maxRuns) {
            throw new ApiException("RATE_LIMITED", "Too many replays; delete one first");
        }
        const id = newId("rpl");
        const reader = this.#open(recording);
        const clients = new Set<ReplayClient>();
        const send = (message: Body) => {
            for (const client of clients) client.send(message);
        };
        const to = BigInt(range.to);
        try {
            const playback = new Playback(
                { id, sessionId, recordingId, range },
                { position: BigInt(startAtUnixNs ?? range.from), speed },
                {
                    read: async (after, from) => {
                        const { frames, done } = await reader
                            .frames({
                                from: String(from),
                                to: String(to),
                                after,
                                limit: FRAMES_PER_READ,
                                topics: null,
                            })
                            .catch((error: unknown) => {
                                this.#logger.error(`Replay ${id}: ${errorMessage(error)}`);
                                throw error;
                            });
                        const last = frames.at(-1);
                        return {
                            frames: frames.map((frame) => toFrame(frame, recording)),
                            last: last ? { t: last.t, k: last.k } : null,
                            done,
                        };
                    },
                },
                {
                    onFrame: (frame, epoch) => send({ type: "replay.frame", epoch, frame }),
                    onState: (state) => send({ type: "replay.state", playback: state }),
                    onEnded: (state) =>
                        send({ type: "replay.ended", reason: "EOF", playback: state }),
                },
            );
            this.#runs.set(id, { playback, reader, clients, lastUseMs: performance.now() });
            return playback.toRun();
        } catch (error) {
            void reader.close();
            throw error;
        }
    }

    control(replayId: string, control: ReplayControl): ReplayRun {
        const run = this.#run(replayId);
        run.lastUseMs = performance.now();
        return run.playback.control(control);
    }

    async delete(replayId: string): Promise<void> {
        const run = this.#run(replayId);
        this.#runs.delete(replayId);
        const playback = run.playback.dispose();
        for (const client of run.clients) {
            client.send({ type: "replay.ended", reason: "DELETED", playback });
            client.close(1000, "The replay was deleted");
        }
        await run.reader.close();
    }

    async frames({
        params,
        query,
    }: StudioRestRequest<"listReplayFrames">): Promise<StudioRestResponse<"listReplayFrames">> {
        const recording = await this.#recordingOf(params.sessionId, query.recordingId);
        const filters = { ...query, ...params };
        const cursor = decodeCursor(query.cursor, "listReplayFrames", filters, 2);
        const topics = [...recording.topics.values()].filter(
            ({ id, messageType }) =>
                (query.topicId === undefined || id === query.topicId) &&
                (query.kind === undefined || KIND_BY_TYPE[messageType] === query.kind),
        );
        const { frames } =
            topics.length === 0
                ? { frames: [] }
                : await this.#use(recording, (reader) =>
                      reader.frames({
                          from: query.from,
                          to: query.to,
                          after: cursor && { t: cursor[0]!, k: Number(cursor[1]) },
                          limit: query.limit + 1,
                          topics: topics.map(({ name }) => name),
                      }),
                  );
        const page = toPage(
            frames,
            query.limit,
            "listReplayFrames",
            filters,
            ({ t, k }) => [t, String(k)],
            (frame) => toFrame(frame, recording),
        );
        const { from, to } = query;
        return { ...page, recordingId: recording.id, range: { from, to } };
    }

    /** TF of the latest recording of the session that is ready. */
    async tf(sessionId: string): Promise<BagTf & { recordedTo: string | null }> {
        const recording = await this.#recording(this.latest(sessionId));
        const tf = await this.#use(recording, (reader) => reader.tf());
        return { ...tf, recordedTo: toRange(recording.bag)?.to ?? null };
    }

    /** The latest recording of the session that is ready. */
    latest(sessionId: string): string {
        requireSession(this.db, sessionId);
        const row = this.db.get(
            `SELECT id FROM recordings WHERE session_id = ? AND state = 'READY'
             ORDER BY id DESC LIMIT 1`,
            sessionId,
        );
        if (!row) {
            throw new ApiException("CONFLICT", `Session ${sessionId} has no READY recording`);
        }
        return row.id as string;
    }

    /** Reads for a diagnosis, in a process of its own so that no replay has to wait for it. */
    async analyze<T>(
        sessionId: string,
        recordingId: string,
        work: (reader: McapReader) => Promise<T>,
    ): Promise<T> {
        const recording = await this.#recordingOf(sessionId, recordingId);
        if (this.#closing) throw new ApiException("UNAVAILABLE", "The server is shutting down");
        const reader = this.#open(recording, this.config.replay.analysisTimeoutMs);
        this.#analyses.add(reader);
        try {
            return await work(reader);
        } catch (error) {
            this.#logger.error(`Recording ${recordingId}: ${errorMessage(error)}`);
            throw new ApiException("UNAVAILABLE", "The recording cannot be read", { cause: error });
        } finally {
            this.#analyses.delete(reader);
            await reader.close();
        }
    }

    diagnostics(): { runs: number; clients: number; readers: number } {
        const runs = [...this.#runs.values()];
        return {
            runs: runs.length,
            clients: runs.reduce((sum, { clients }) => sum + clients.size, 0),
            readers: runs.length + this.#readers.size + this.#analyses.size,
        };
    }

    #run(replayId: string): Run {
        const run = this.#runs.get(replayId);
        if (!run) throw new ApiException("NOT_FOUND", `No replay ${replayId}`);
        return run;
    }

    async #recordingOf(sessionId: string, recordingId: string): Promise<Recording> {
        requireSession(this.db, sessionId);
        if (this.recordings.get(recordingId).sessionId !== sessionId) {
            throw new ApiException("NOT_FOUND", `No recording ${recordingId} in ${sessionId}`);
        }
        return this.#recording(recordingId);
    }

    async #recording(id: string): Promise<Recording> {
        const bagPath = this.recordings.bagPath(id);
        const { sessionId } = this.recordings.get(id);
        const bag = await inspectBag(bagPath).catch((error: unknown) => {
            throw new ApiException("UNAVAILABLE", `The bag of ${id} cannot be read`, {
                cause: error,
            });
        });
        const topics = this.db
            .all(
                "SELECT id, name, message_type FROM topic_registry WHERE session_id = ? ORDER BY name",
                sessionId,
            )
            .filter((row) => bag.messagesByTopic.has(row.name as string))
            .map((row) => ({
                id: row.id as string,
                name: row.name as string,
                messageType: row.message_type as string,
            }));
        // What the topic was configured with when it was recorded.
        const clock = this.db.get(
            "SELECT source_clock FROM metric_samples WHERE session_id = ? LIMIT 1",
            sessionId,
        )?.source_clock;
        return {
            id,
            sessionId,
            bagPath,
            bag,
            topics: new Map(topics.map((topic) => [topic.name, topic])),
            sourceClock: (clock as Recording["sourceClock"] | undefined) ?? "unknown",
        };
    }

    #open({ bagPath }: Recording, timeoutMs = this.config.replay.requestTimeoutMs): McapReader {
        const { readerCommand } = this.config.replay;
        return new McapReader(readerCommand ?? DEFAULT_READER_COMMAND, bagPath, timeoutMs);
    }

    async #use<T>(recording: Recording, work: (reader: McapReader) => Promise<T>): Promise<T> {
        if (this.#closing) throw new ApiException("UNAVAILABLE", "The server is shutting down");
        let entry = this.#readers.get(recording.id);
        if (!entry || entry.reader.failed) {
            clearTimeout(entry?.timer);
            const reader = this.#open(recording);
            const timer = setTimeout(() => {
                if (this.#readers.get(recording.id)?.reader === reader) {
                    this.#readers.delete(recording.id);
                }
                void reader.close();
            }, READER_IDLE_MS);
            entry = { reader, timer };
            this.#readers.set(recording.id, entry);
        }
        try {
            return await work(entry.reader);
        } catch (error) {
            throw new ApiException("UNAVAILABLE", `The recording cannot be read`, { cause: error });
        } finally {
            entry.timer.refresh();
        }
    }

    #deleteIdleRuns(): void {
        const oldest = performance.now() - this.config.replay.idleTimeoutMs;
        for (const [id, { clients, lastUseMs }] of this.#runs) {
            if (clients.size === 0 && lastUseMs < oldest) void this.delete(id);
        }
    }

    #connect(socket: WebSocket): WsHandler {
        let subscription: { run: Run; client: ReplayClient } | null = null;
        return {
            get subscribed() {
                return subscription !== null;
            },
            onClose: () => {
                if (!subscription) return;
                subscription.run.clients.delete(subscription.client);
                subscription.run.lastUseMs = performance.now();
            },
            onMessage: (message, requestId) => {
                try {
                    const result = ReplaySubscribeSchema.safeParse(message);
                    if (!result.success) {
                        throw new ApiException("INVALID_ARGUMENT", z.prettifyError(result.error));
                    }
                    if (subscription) {
                        throw new ApiException(
                            "CONFLICT",
                            "This connection already has a subscription",
                        );
                    }
                    const run = this.#run(result.data.replayId);
                    const client = new ReplayClient(
                        socket,
                        result.data.replayId,
                        this.config.replay.highWaterBytes,
                    );
                    subscription = { run, client };
                    client.ready(requestId, run.playback.playback());
                    run.clients.add(client);
                } catch (error) {
                    if (!(error instanceof ApiException)) throw error;
                    const body = { code: error.code, message: error.message, requestId };
                    if (subscription) subscription.client.send({ type: "error", ...body });
                    else sendError(socket, body);
                }
            },
        };
    }
}

function sendError(socket: WebSocket, error: ApiError): void {
    const message: ReplayServerMessage = {
        schemaVersion: SCHEMA_VERSION,
        replayId: null,
        streamSequence: null,
        type: "error",
        ...error,
    };
    socket.send(JSON.stringify(message));
}

function toRange({ coverage }: BagInfo): { from: string; to: string } | null {
    return coverage && { from: toUnixNs(coverage.from), to: toUnixNs(coverage.to) };
}

function toFrame({ t, k, topic, ...content }: BagFrame, recording: Recording): ReplayFrame {
    const common = {
        // Padded, so that IDs of the same time sort in the order of the file.
        id: `${t}-${String(k).padStart(6, "0")}`,
        topicId: recording.topics.get(topic)!.id,
        recordedAtUnixNs: t,
    };
    return content.kind === "tf"
        ? { ...common, ...content }
        : { ...common, ...content, sourceClock: recording.sourceClock };
}
