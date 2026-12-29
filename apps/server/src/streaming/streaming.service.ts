import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import {
    Inject,
    Injectable,
    type OnApplicationBootstrap,
    type OnModuleDestroy,
} from "@nestjs/common";
import { HttpAdapterHost } from "@nestjs/core";
import {
    LIVE_WS_PATH,
    LiveSubscribeSchema,
    ResourceIdSchema,
    SCHEMA_VERSION,
    type ApiError,
    type LiveServerMessage,
} from "@rais/contracts";
import { WebSocketServer, type RawData, type WebSocket } from "ws";
import { z } from "zod";
import { ApiException } from "../common/errors.js";
import { isOriginAllowed } from "../common/http.js";
import { newId } from "../common/ids.js";
import { SERVER_CONFIG, type ServerConfig } from "../config.js";
import { SessionService } from "../session/session.service.js";
import { Database } from "../storage/database.js";
import { LiveClient, toPublication } from "./live-client.js";

const GOING_AWAY = 1001;
const POLICY_VIOLATION = 1008;
const CLOSE_TIMEOUT_MS = 1_000;
const MAX_MESSAGE_BYTES = 65_536;

interface Connection {
    socket: WebSocket;
    client: LiveClient | null;
    alive: boolean;
}

/** /ws/v1/live. The protocol is LiveSubscribe and LiveServerMessage of @rais/contracts. */
@Injectable()
export class StreamingService implements OnApplicationBootstrap, OnModuleDestroy {
    readonly #server = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });
    readonly #connections = new Set<Connection>();
    readonly #config: ServerConfig;
    #pings: NodeJS.Timeout | undefined;
    #closing = false;
    #droppedByClosed = 0;

    constructor(
        private readonly db: Database,
        private readonly sessions: SessionService,
        private readonly http: HttpAdapterHost,
        @Inject(SERVER_CONFIG) config: ServerConfig,
    ) {
        this.#config = config;
    }

    onApplicationBootstrap(): void {
        const server = this.http.httpAdapter.getHttpServer() as Server;
        server.on("upgrade", (request, socket, head) => this.#upgrade(request, socket, head));
        this.sessions.events.on("observations", (sessionId, observations) => {
            const clients = this.#clientsOf(sessionId);
            if (clients.length === 0) return;
            for (const publication of observations.map(toPublication)) {
                for (const client of clients) client.publish(publication);
            }
        });
        this.sessions.events.on("ended", (sessionId) => {
            for (const { client, socket } of this.#connections) {
                if (client?.sessionId === sessionId) socket.close(1000, "The session ended");
            }
        });
        this.#pings = setInterval(() => this.#ping(), this.#config.streaming.pingIntervalMs);
    }

    async onModuleDestroy(): Promise<void> {
        this.#closing = true;
        // Nest gives no order within this phase, and closing the clients can take a second.
        this.sessions.refuseNew();
        clearInterval(this.#pings);
        await Promise.all([...this.#connections].map(({ socket }) => closeGoingAway(socket)));
    }

    diagnostics(): { connections: number; subscriptions: number; dropped: number } {
        const clients = [...this.#connections].flatMap(({ client }) => client ?? []);
        return {
            connections: this.#connections.size,
            subscriptions: clients.length,
            dropped: clients.reduce((sum, { dropped }) => sum + dropped, this.#droppedByClosed),
        };
    }

    #clientsOf(sessionId: string): LiveClient[] {
        return [...this.#connections].flatMap(({ client }) =>
            client?.sessionId === sessionId ? client : [],
        );
    }

    #upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
        const reject = (status: string) =>
            socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
        socket.on("error", () => socket.destroy());
        if (request.url?.split("?")[0] !== LIVE_WS_PATH) return void reject("404 Not Found");
        if (this.#closing) return void reject("503 Service Unavailable");
        if (!isOriginAllowed(request.headers.origin, this.#config.allowedOrigins)) {
            return void reject("403 Forbidden");
        }
        this.#server.handleUpgrade(request, socket, head, (webSocket) => this.#accept(webSocket));
    }

    #accept(socket: WebSocket): void {
        const connection: Connection = { socket, client: null, alive: true };
        this.#connections.add(connection);
        const timer = setTimeout(
            () => socket.close(POLICY_VIOLATION, "No subscription in time"),
            this.#config.streaming.subscribeTimeoutMs,
        );
        socket.on("pong", () => (connection.alive = true));
        socket.on("error", () => socket.terminate());
        socket.on("close", () => {
            clearTimeout(timer);
            this.#connections.delete(connection);
            this.#droppedByClosed += connection.client?.dropped ?? 0;
        });
        socket.on("message", (data, isBinary) => {
            this.#receive(connection, data, isBinary);
            if (connection.client) clearTimeout(timer);
        });
    }

    #receive(connection: Connection, data: RawData, isBinary: boolean): void {
        if (this.#closing) return;
        const message = isBinary ? null : parseJson(data);
        const id = ResourceIdSchema.safeParse(
            (message as { requestId?: unknown } | null)?.requestId,
        );
        const requestId = id.success ? id.data : newId("req");
        try {
            this.#subscribe(connection, message);
        } catch (error) {
            if (!(error instanceof ApiException)) throw error;
            sendError(connection, { code: error.code, message: error.message, requestId });
        }
    }

    #subscribe(connection: Connection, message: unknown): void {
        const result = LiveSubscribeSchema.safeParse(message);
        if (!result.success) {
            throw new ApiException("INVALID_ARGUMENT", z.prettifyError(result.error));
        }
        if (connection.client) {
            throw new ApiException("CONFLICT", "This connection already has a subscription");
        }
        const { sessionId, topicIds, requestId } = result.data;
        const topics = this.sessions.liveTopics(sessionId);
        if (!topics) {
            this.sessions.get(sessionId); // NOT_FOUND if there is none
            throw new ApiException("CONFLICT", `Session ${sessionId} is not running`);
        }
        const unknown = topicIds.filter((id) => !topics.some((topic) => topic.id === id));
        if (unknown.length > 0) {
            throw new ApiException(
                "NOT_FOUND",
                `Not a topic of the session: ${unknown.join(", ")}`,
            );
        }
        connection.client = new LiveClient(
            connection.socket,
            this.#config.streaming.highWaterBytes,
            newId("sub"),
            sessionId,
            requestId,
            topicIds,
        );
    }

    /** Finds connections that are gone without a word. */
    #ping(): void {
        for (const connection of this.#connections) {
            if (!connection.alive) {
                connection.socket.terminate();
                continue;
            }
            connection.alive = false;
            connection.socket.ping();
        }
    }
}

function parseJson(data: RawData): unknown {
    try {
        return JSON.parse((data as Buffer).toString("utf8"));
    } catch {
        return null;
    }
}

function sendError({ client, socket }: Connection, error: ApiError): void {
    if (client) return client.error(error);
    const none = { subscriptionId: null, sessionId: null, streamSequence: null };
    const message: LiveServerMessage = {
        schemaVersion: SCHEMA_VERSION,
        ...none,
        type: "error",
        ...error,
    };
    socket.send(JSON.stringify(message));
}

function closeGoingAway(socket: WebSocket): Promise<void> {
    return new Promise((resolve) => {
        const timer = setTimeout(() => socket.terminate(), CLOSE_TIMEOUT_MS);
        socket.once("close", () => {
            clearTimeout(timer);
            resolve();
        });
        socket.close(GOING_AWAY, "The server is shutting down");
    });
}
