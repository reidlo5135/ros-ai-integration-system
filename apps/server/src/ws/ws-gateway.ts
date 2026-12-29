import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import {
    Global,
    Inject,
    Injectable,
    Module,
    type OnApplicationBootstrap,
    type OnModuleDestroy,
} from "@nestjs/common";
import { HttpAdapterHost } from "@nestjs/core";
import { ResourceIdSchema } from "@rais/contracts";
import { WebSocketServer, type RawData, type WebSocket } from "ws";
import { isOriginAllowed } from "../common/http.js";
import { newId } from "../common/ids.js";
import { SERVER_CONFIG, type ServerConfig } from "../config.js";

const GOING_AWAY = 1001;
const POLICY_VIOLATION = 1008;
const CLOSE_TIMEOUT_MS = 1_000;
const MAX_MESSAGE_BYTES = 65_536;

/** What an endpoint does with one connection. */
export interface WsHandler {
    /** Null if the message is no JSON. The request ID is a new one if the message has none. */
    onMessage(message: unknown, requestId: string): void;
    onClose(): void;
    /** A connection that does not subscribe in time is closed. */
    readonly subscribed: boolean;
}

/** Accepts the connections of all WebSocket endpoints, and closes them when the server ends. */
@Injectable()
export class WsGateway implements OnApplicationBootstrap, OnModuleDestroy {
    readonly #server = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });
    readonly #endpoints = new Map<string, (socket: WebSocket) => WsHandler>();
    readonly #sockets = new Map<WebSocket, { alive: boolean }>();
    readonly #closers: (() => void)[] = [];
    #pings: NodeJS.Timeout | undefined;
    #closing = false;

    constructor(
        private readonly http: HttpAdapterHost,
        @Inject(SERVER_CONFIG) private readonly config: ServerConfig,
    ) {}

    register(path: string, connect: (socket: WebSocket) => WsHandler): void {
        this.#endpoints.set(path, connect);
    }

    /** Runs before the first client is closed. Nest gives no order within onModuleDestroy. */
    beforeClosing(work: () => void): void {
        this.#closers.push(work);
    }

    onApplicationBootstrap(): void {
        const server = this.http.httpAdapter.getHttpServer() as Server;
        server.on("upgrade", (request, socket, head) => this.#upgrade(request, socket, head));
        this.#pings = setInterval(() => this.#ping(), this.config.streaming.pingIntervalMs);
    }

    async onModuleDestroy(): Promise<void> {
        this.#closing = true;
        for (const work of this.#closers) work();
        clearInterval(this.#pings);
        await Promise.all([...this.#sockets.keys()].map(closeGoingAway));
    }

    #upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
        const reject = (status: string) =>
            socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
        socket.on("error", () => socket.destroy());
        const connect = this.#endpoints.get(request.url?.split("?")[0] ?? "");
        if (!connect) return void reject("404 Not Found");
        if (this.#closing) return void reject("503 Service Unavailable");
        if (!isOriginAllowed(request.headers.origin, this.config.allowedOrigins)) {
            return void reject("403 Forbidden");
        }
        this.#server.handleUpgrade(request, socket, head, (webSocket) =>
            this.#accept(webSocket, connect),
        );
    }

    #accept(socket: WebSocket, connect: (socket: WebSocket) => WsHandler): void {
        const state = { alive: true };
        this.#sockets.set(socket, state);
        const handler = connect(socket);
        const timer = setTimeout(
            () => socket.close(POLICY_VIOLATION, "No subscription in time"),
            this.config.streaming.subscribeTimeoutMs,
        );
        socket.on("pong", () => (state.alive = true));
        socket.on("error", () => socket.terminate());
        socket.on("close", () => {
            clearTimeout(timer);
            this.#sockets.delete(socket);
            handler.onClose();
        });
        socket.on("message", (data, isBinary) => {
            if (this.#closing) return;
            const message = isBinary ? null : parseJson(data);
            const id = ResourceIdSchema.safeParse(
                (message as { requestId?: unknown } | null)?.requestId,
            );
            handler.onMessage(message, id.success ? id.data : newId("req"));
            if (handler.subscribed) clearTimeout(timer);
        });
    }

    /** Finds connections that are gone without a word. */
    #ping(): void {
        for (const [socket, state] of this.#sockets) {
            if (!state.alive) {
                socket.terminate();
                continue;
            }
            state.alive = false;
            socket.ping();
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

@Global()
@Module({ providers: [WsGateway], exports: [WsGateway] })
export class WsModule {}
