import "reflect-metadata";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import {
    LiveServerMessageSchema,
    REST_API_PREFIX,
    ReplayServerMessageSchema,
    STUDIO_REST_ROUTES,
    type Asset,
    type AssetKind,
    type LiveServerMessage,
    type ReplayServerMessage,
    type Session,
    type StudioRestResponse,
    type StudioRestRoute,
} from "@rais/contracts";
import { WebSocket } from "ws";
import { AppModule, configureApp } from "../dist/app.module.js";
import { parseConfig, type ServerConfig, type ServerConfigInput } from "../dist/config.js";
import {
    SDK_FACTORY,
    type OdometrySample,
    type RaisSdk,
    type SdkDiagnostics,
    type SdkFactory,
} from "../dist/sdk/sdk.module.js";

export const fixture = (name: string): string =>
    fileURLToPath(new URL(`fixtures/${name}`, import.meta.url));

export const fakeRecorder = (mode = "ok"): string[] => [
    process.execPath,
    fixture("fake-recorder.mjs"),
    mode,
];

export async function until(what: string, check: () => unknown, timeoutMs = 10_000): Promise<void> {
    const deadline = performance.now() + timeoutMs;
    while (!(await check())) {
        assert.ok(performance.now() < deadline, `timeout: ${what}`);
        await sleep(10);
    }
}

const directories: string[] = [];
process.once("exit", () => {
    for (const directory of directories) rmSync(directory, { recursive: true, force: true });
});

/** Removed at the latest when the test file ends. */
export function temporaryDirectory(): string {
    const directory = mkdtempSync(join(tmpdir(), "rais-server-"));
    directories.push(directory);
    return directory;
}

export class FakeSdk implements RaisSdk {
    stopped = false;
    failOnStop = false;
    received = 0;
    dropped = 0;
    matchedPublishers = 1;
    /** Runs while the SDK stops, when the real one delivers what is still queued. */
    beforeStop: () => void = () => {};
    #onSample: ((sample: OdometrySample) => void) | null = null;
    #onFailure: ((error: never) => void) | null = null;

    get state() {
        return this.stopped ? ("STOPPED" as const) : ("RUNNING" as const);
    }
    listTopics() {
        return [];
    }
    subscribeOdometry(_spec: unknown, onSample: (sample: OdometrySample) => void): number {
        this.#onSample = onSample;
        return 1;
    }
    unsubscribe(): void {
        this.#onSample = null;
    }
    diagnostics(): SdkDiagnostics {
        return {
            state: this.state,
            lastError: null,
            subscriptionId: 1,
            received: this.received,
            rejected: 0,
            dropped: this.dropped,
            queueSize: 0,
            queueCapacity: 1024,
            queueHighWaterMark: 1,
            matchedPublishers: this.matchedPublishers,
            incompatibleQos: 0,
        };
    }
    onFailure(listener: (error: never) => void): void {
        this.#onFailure = listener;
    }
    async stop(): Promise<void> {
        this.beforeStop();
        await sleep(5);
        this.stopped = true;
        if (this.failOnStop) throw new Error("stop failed");
    }

    emit(overrides: Partial<OdometrySample> = {}): OdometrySample {
        assert.ok(!this.stopped, "a stopped SDK sends nothing");
        this.received += 1;
        const sample: OdometrySample = {
            subscriptionId: 1,
            sequence: this.received,
            sourceTime: { sec: 10, nanosec: this.received },
            sourceClock: "ros",
            receivedUnixNs: BigInt(Date.now()) * 1_000_000n + 123n,
            receivedMonoNs: process.hrtime.bigint(),
            frameId: "odom",
            childFrameId: "base_link",
            position: { x: this.received, y: Number.NaN, z: Number.POSITIVE_INFINITY },
            orientation: { x: 0, y: 0, z: 0, w: 1 },
            linearVelocity: { x: 0.5, y: 0, z: 0 },
            angularVelocity: { x: 0, y: 0, z: 0.1 },
            ...overrides,
        };
        this.#onSample?.(sample);
        return sample;
    }
    fail(message: string): void {
        this.#onFailure?.(new Error(message) as never);
    }
}

export const ROBOT = {
    id: "robot-1",
    displayName: "Robot 1",
    connection: {
        id: "profile-1",
        domainId: 77,
        odometry: { topic: "/odom", sourceClock: "ros" },
    },
} satisfies NonNullable<ServerConfigInput["robots"]>[number];

type RouteInput = {
    params?: Record<string, string>;
    query?: Record<string, string | number>;
    body?: unknown;
    headers?: Record<string, string>;
};

/** Calls the API over HTTP and checks every answer with the contract. */
export class Client {
    readonly url: string;
    constructor(url: string) {
        this.url = url;
    }

    async raw(
        route: StudioRestRoute,
        input: RouteInput = {},
    ): Promise<{ status: number; body: any }> {
        const { method, path } = STUDIO_REST_ROUTES[route];
        const filled = path.replaceAll(/\{(\w+)\}/g, (_, name: string) => input.params![name]!);
        const url = new URL(REST_API_PREFIX + filled, this.url);
        for (const [key, value] of Object.entries(input.query ?? {})) {
            url.searchParams.set(key, String(value));
        }
        const response = await fetch(url, {
            method,
            headers: { "content-type": "application/json", ...input.headers },
            ...(input.body === undefined ? {} : { body: JSON.stringify(input.body) }),
        });
        const text = await response.text();
        return { status: response.status, body: text === "" ? undefined : JSON.parse(text) };
    }

    async call<R extends StudioRestRoute>(
        route: R,
        input: RouteInput = {},
    ): Promise<StudioRestResponse<R>> {
        const { status, body } = await this.raw(route, input);
        assert.equal(status, STUDIO_REST_ROUTES[route].status, JSON.stringify(body));
        const parsed = STUDIO_REST_ROUTES[route].response.parse(body);
        assert.deepEqual(parsed, body);
        return body as StudioRestResponse<R>;
    }

    createSession(robotId = ROBOT.id, key: string = crypto.randomUUID()): Promise<Session> {
        return this.call("createSession", {
            body: { robotId },
            headers: { "idempotency-key": key },
        });
    }

    async upload(
        kind: AssetKind,
        fileName: string,
        content: string | Uint8Array<ArrayBuffer> = "content",
        type = "application/octet-stream",
    ): Promise<Asset> {
        const { status, body } = await this.uploadRaw({
            kind,
            file: new File([content], fileName, { type }),
        });
        assert.equal(status, 201, JSON.stringify(body));
        return STUDIO_REST_ROUTES.uploadAsset.response.parse(body);
    }

    async uploadRaw(
        parts: Record<string, string | File>,
        headers: Record<string, string> = {},
    ): Promise<{ status: number; body: any }> {
        const form = new FormData();
        for (const [name, value] of Object.entries(parts)) form.append(name, value);
        const url = new URL(`${REST_API_PREFIX}/assets`, this.url);
        const response = await fetch(url, { method: "POST", body: form, headers });
        return { status: response.status, body: await response.json() };
    }

    content(assetId: string): Promise<Response> {
        return fetch(new URL(`${REST_API_PREFIX}/assets/${assetId}/content`, this.url));
    }

    stopSession(sessionId: string): Promise<Session> {
        return this.call("stopSession", { params: { sessionId } });
    }

    async topicId(sessionId: string, database: { all(sql: string, id: string): any[] }) {
        return database.all(
            "SELECT id FROM topic_registry WHERE session_id = ? AND message_type = 'nav_msgs/msg/Odometry'",
            sessionId,
        )[0].id as string;
    }
}

export const EVERYTHING = { from: "0", to: "9000000000000000000" };

export class LiveConnection {
    readonly messages: LiveServerMessage[] = [];
    readonly texts: string[] = [];
    readonly closed: Promise<{ code: number; reason: string }>;
    readonly socket: WebSocket;
    private constructor(socket: WebSocket) {
        this.socket = socket;
        socket.on("message", (data) => {
            const text = String(data);
            this.texts.push(text);
            this.messages.push(LiveServerMessageSchema.parse(JSON.parse(text)));
        });
        this.closed = new Promise((resolve) =>
            socket.on("close", (code, reason) => resolve({ code, reason: String(reason) })),
        );
        socket.on("error", () => {});
    }

    static async open(url: string, options: { origin?: string } = {}): Promise<LiveConnection> {
        const socket = new WebSocket(`${url.replace("http", "ws")}/ws/v1/live`, options);
        const connection = new LiveConnection(socket);
        await new Promise<void>((resolve, reject) => {
            socket.once("open", resolve);
            socket.once("error", reject);
        });
        return connection;
    }

    async subscribe(sessionId: string, topicIds: string[], requestId = "sub-1") {
        this.socket.send(
            JSON.stringify({ schemaVersion: 1, type: "subscribe", requestId, sessionId, topicIds }),
        );
        const count = this.messages.length;
        await until("an answer to subscribe", () => this.messages.length > count);
        return this.messages[count]!;
    }

    of<T extends LiveServerMessage["type"]>(type: T) {
        return this.messages.filter(
            (message): message is Extract<LiveServerMessage, { type: T }> => message.type === type,
        );
    }
}

export class ReplayConnection {
    readonly messages: ReplayServerMessage[] = [];
    readonly closed: Promise<{ code: number; reason: string }>;
    readonly socket: WebSocket;
    private constructor(socket: WebSocket) {
        this.socket = socket;
        socket.on("message", (data) =>
            this.messages.push(ReplayServerMessageSchema.parse(JSON.parse(String(data)))),
        );
        this.closed = new Promise((resolve) =>
            socket.on("close", (code, reason) => resolve({ code, reason: String(reason) })),
        );
        socket.on("error", () => {});
    }

    static async open(url: string, options: { origin?: string } = {}): Promise<ReplayConnection> {
        const socket = new WebSocket(`${url.replace("http", "ws")}/ws/v1/replay`, options);
        const connection = new ReplayConnection(socket);
        await new Promise<void>((resolve, reject) => {
            socket.once("open", resolve);
            socket.once("error", reject);
        });
        return connection;
    }

    /** Returns the first answer. */
    async send(message: unknown): Promise<ReplayServerMessage> {
        const count = this.messages.length;
        this.socket.send(typeof message === "string" ? message : JSON.stringify(message));
        await until("an answer", () => this.messages.length > count);
        return this.messages[count]!;
    }

    subscribe(replayId: string): Promise<ReplayServerMessage> {
        return this.send({
            schemaVersion: 1,
            type: "replay.subscribe",
            requestId: "r-1",
            replayId,
        });
    }

    of<T extends ReplayServerMessage["type"]>(type: T) {
        return this.messages.filter(
            (message): message is Extract<ReplayServerMessage, { type: T }> =>
                message.type === type,
        );
    }
}

export interface TestServer {
    app: NestExpressApplication;
    client: Client;
    url: string;
    config: ServerConfig;
    /** All SDKs that were created, the latest last. */
    sdks: FakeSdk[];
    close(): Promise<void>;
}

export async function startServer(
    input: ServerConfigInput = {},
    options: { createSdk?: SdkFactory } = {},
): Promise<TestServer> {
    const own = input.dataDir === undefined;
    const config = parseConfig({
        port: 0,
        dataDir: input.dataDir ?? temporaryDirectory(),
        robots: [ROBOT],
        recorder: { enabled: false },
        writer: { flushIntervalMs: 5 },
        ...input,
    });
    const sdks: FakeSdk[] = [];
    const createFake: SdkFactory = () => {
        const sdk = new FakeSdk();
        sdks.push(sdk);
        return sdk;
    };
    const module = await Test.createTestingModule({ imports: [AppModule.register(config)] })
        .overrideProvider(SDK_FACTORY)
        .useValue(options.createSdk ?? createFake)
        .compile();
    const app = module.createNestApplication<NestExpressApplication>({ logger: false });
    configureApp(app, config);
    await app.listen(0, "127.0.0.1");
    const url = await app.getUrl();
    let closed: Promise<void> | undefined;
    return {
        app,
        client: new Client(url),
        url,
        config,
        sdks,
        close: () =>
            (closed ??= app.close().then(() => {
                if (own) rmSync(config.dataDir, { recursive: true, force: true });
            })),
    };
}
