import { Inject, Injectable, type OnApplicationBootstrap } from "@nestjs/common";
import {
    LIVE_WS_PATH,
    LiveSubscribeSchema,
    SCHEMA_VERSION,
    type ApiError,
    type LiveServerMessage,
} from "@rais/contracts";
import type { WebSocket } from "ws";
import { z } from "zod";
import { ApiException } from "../common/errors.js";
import { newId } from "../common/ids.js";
import { SERVER_CONFIG, type ServerConfig } from "../config.js";
import { SessionService } from "../session/session.service.js";
import { WsGateway, type WsHandler } from "../ws/ws-gateway.js";
import { LiveClient, toPublication } from "./live-client.js";

interface Connection {
    socket: WebSocket;
    client: LiveClient | null;
}

/** /ws/v1/live. The protocol is LiveSubscribe and LiveServerMessage of @rais/contracts. */
@Injectable()
export class StreamingService implements OnApplicationBootstrap {
    readonly #connections = new Set<Connection>();
    #droppedByClosed = 0;

    constructor(
        private readonly sessions: SessionService,
        gateway: WsGateway,
        @Inject(SERVER_CONFIG) private readonly config: ServerConfig,
    ) {
        gateway.register(LIVE_WS_PATH, (socket) => this.#connect(socket));
        gateway.beforeClosing(() => sessions.refuseNew());
    }

    onApplicationBootstrap(): void {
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

    #connect(socket: WebSocket): WsHandler {
        const connection: Connection = { socket, client: null };
        this.#connections.add(connection);
        return {
            get subscribed() {
                return connection.client !== null;
            },
            onClose: () => {
                this.#connections.delete(connection);
                this.#droppedByClosed += connection.client?.dropped ?? 0;
            },
            onMessage: (message, requestId) => {
                try {
                    this.#subscribe(connection, message);
                } catch (error) {
                    if (!(error instanceof ApiException)) throw error;
                    sendError(connection, { code: error.code, message: error.message, requestId });
                }
            },
        };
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
            this.config.streaming.highWaterBytes,
            newId("sub"),
            sessionId,
            requestId,
            topicIds,
        );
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
