import {
    REST_API_PREFIX,
    STUDIO_REST_ROUTES,
    type AbortBlackboxBundle,
    type AbortReport,
    type Asset,
    type FeatureManifest,
    type ReplayFrame,
    type ReplayInfo,
    type ReplayPlayback,
    type ReplayRun,
    type RiskZone,
    type Session,
    type SessionDetail,
    type SlamDefect,
    type SlamMapReport,
    type StudioRestRoute,
    type TfTransform,
} from "@rais/contracts";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { vi } from "vitest";
import amr from "../../../packages/features/amr/manifest.json" with { type: "json" };

export const AMR = amr as unknown as FeatureManifest;
export const fixture = (name: string): Buffer<ArrayBuffer> =>
    readFileSync(join(import.meta.dirname, "../../../tests/integration/v0.3/fixtures", name));

export const T0 = 1_798_514_410_000; // ms
export const ns = (ms: number): string => `${T0 + ms}000000`;

export interface Call {
    route: StudioRestRoute;
    params: Record<string, string>;
    query: Record<string, string>;
    body: unknown;
    keepalive: boolean;
}
type Answer = unknown | ((call: Call) => unknown);

export class Refusal {
    constructor(
        readonly status: number,
        readonly code: string,
        readonly message: string,
    ) {}
}

const ROUTES = Object.entries(STUDIO_REST_ROUTES).map(([route, { method, path }]) => ({
    route: route as StudioRestRoute,
    method: method as string,
    pattern: new RegExp(`^${REST_API_PREFIX}${path.replaceAll(/\{(\w+)\}/g, "(?<$1>[^/]+)")}$`),
}));

/** Stands in for fetch. Requests that the contract does not know fail the test. */
export class FakeApi {
    readonly calls: Call[] = [];
    /** Mistakes of the client or the test. The client itself would take them for a lost server. */
    readonly mistakes: unknown[] = [];
    offline = false;

    constructor(readonly answers: Partial<Record<StudioRestRoute, Answer>>) {
        vi.stubGlobal("fetch", (url: string, init?: RequestInit) =>
            this.#fetch(url, init).catch((error: unknown) => {
                if (!this.offline && !init?.signal?.aborted) this.mistakes.push(error);
                throw error;
            }),
        );
    }

    of(route: StudioRestRoute): Call[] {
        return this.calls.filter((call) => call.route === route);
    }

    async #fetch(target: string, init: RequestInit = {}): Promise<Response> {
        const url = new URL(target, "http://studio.test");
        const method = init.method ?? "GET";
        const found = ROUTES.find((r) => r.method === method && r.pattern.test(url.pathname));
        if (!found) throw new Error(`Not in the contract: ${method} ${target}`);
        const { route } = found;
        const call: Call = {
            route,
            params: { ...found.pattern.exec(url.pathname)!.groups },
            query: Object.fromEntries(url.searchParams),
            body: typeof init.body === "string" ? JSON.parse(init.body) : init.body,
            keepalive: init.keepalive ?? false,
        };
        const { shape } = STUDIO_REST_ROUTES[route].request as unknown as {
            shape: Partial<Record<string, { parse(value: unknown): unknown }>>;
        };
        shape.query?.parse(call.query);
        const { "content-type": _, ...headers } = (init.headers ?? {}) as Record<string, string>;
        shape.headers?.parse(headers);
        if (typeof init.body === "string") shape.body?.parse(call.body);
        this.calls.push(call);
        await Promise.resolve();
        init.signal?.throwIfAborted();
        if (this.offline) throw new TypeError("Failed to fetch");
        if (!(route in this.answers)) throw new Error(`The test has no answer for ${route}`);
        const given = this.answers[route];
        const answer = await (typeof given === "function" ? given(call) : given);
        init.signal?.throwIfAborted();
        if (answer instanceof Refusal) {
            const { status, code, message } = answer;
            return Response.json({ code, message, requestId: "req-1" }, { status });
        }
        if (ArrayBuffer.isView(answer)) return new Response(answer as Uint8Array<ArrayBuffer>);
        return answer === undefined
            ? new Response(null, { status: 204 })
            : Response.json(answer as object);
    }
}

export class FakeSocket {
    static all: FakeSocket[] = [];
    readonly sent: Record<string, unknown>[] = [];
    closedWith: number | undefined;
    onopen: (() => void) | null = null;
    onmessage: ((event: { data: string }) => void) | null = null;
    onclose: ((event: { code: number; reason: string }) => void) | null = null;

    constructor(readonly url: string) {
        FakeSocket.all.push(this);
    }

    static install(): void {
        FakeSocket.all = [];
        vi.stubGlobal("WebSocket", FakeSocket);
    }

    static last(path: string): FakeSocket {
        const socket = FakeSocket.all.findLast(({ url }) => url.endsWith(path));
        if (!socket) throw new Error(`No connection to ${path}`);
        return socket;
    }

    send(data: string): void {
        this.sent.push(JSON.parse(data) as Record<string, unknown>);
    }

    close(code = 1005): void {
        this.closedWith = code;
    }

    receive(message: object): void {
        this.onmessage?.({ data: JSON.stringify(message) });
    }

    /** The other side, or the network, ends the connection. */
    drop(code: number, reason = ""): void {
        this.onclose?.({ code, reason });
    }
}

export const page = <T>(items: T[]) => ({ items, nextCursor: null });
export const windowPage = <T>(items: T[]) => ({
    ...page(items),
    coverage: null,
    dataStatus: "AVAILABLE",
});

export function session(id: string, state: Session["state"], startMs = 0): Session {
    const ended = state === "STOPPED" || state === "FAILED";
    return {
        id,
        robotId: "amr-1",
        schemaVersion: 1,
        state,
        startedAtUnixNs: ns(startMs),
        endedAtUnixNs: ended ? ns(startMs + 10_000) : null,
        lastError: state === "FAILED" ? "The SDK failed" : null,
        loss: { nativeDropped: 0, nativeRejected: 0, writerDropped: 0 },
    } as Session;
}

export const ODOM = "top-odom";
export const detail = (of: Session): SessionDetail => ({
    ...of,
    topics: [
        ["top-scan", "/scan", "sensor_msgs/msg/LaserScan"],
        [ODOM, "/odom", "nav_msgs/msg/Odometry"],
    ].map(([id, name, messageType]) => ({
        id: id!,
        name: name!,
        messageType: messageType!,
        qos: { reliability: "reliable", durability: "volatile", depth: 10 },
        unit: null,
    })),
});

export function asset(id: string, kind: Asset["kind"], fileName: string): Asset {
    return {
        id,
        kind,
        fileName,
        mediaType: "application/octet-stream",
        sizeBytes: 1_500,
        createdAtUnixNs: ns(0),
        sourceAssetId: null,
    } as Asset;
}

export const TF = "top-tf";
export const TF_STATIC = "top-tf-static";
export const recording: ReplayInfo["recordings"][number] = {
    recordingId: "rec-1",
    state: "READY",
    range: { from: ns(0), to: ns(10_000) },
    topics: [
        { topicId: ODOM, name: "/odom", messageType: "nav_msgs/msg/Odometry", messageCount: 100 },
        { topicId: TF, name: "/tf", messageType: "tf2_msgs/msg/TFMessage", messageCount: 100 },
        {
            topicId: TF_STATIC,
            name: "/tf_static",
            messageType: "tf2_msgs/msg/TFMessage",
            messageCount: 1,
        },
    ],
    messageCount: 201,
    durationNs: "10000000000",
};

export function playback(change: Partial<ReplayPlayback> = {}): ReplayPlayback {
    return {
        sessionId: "ses-1",
        recordingId: "rec-1",
        state: "PAUSED",
        positionUnixNs: ns(0),
        range: recording.range!,
        speed: 1,
        epoch: 0,
        ...change,
    };
}
export const run = (change: Partial<ReplayRun> = {}): ReplayRun => ({
    ...playback(change),
    id: "rpl-1",
    ...change,
});

const ZERO = { x: 0, y: 0, z: 0 };
export function odometry(
    ms: number,
    x: number | null = ms / 1_000,
): Extract<ReplayFrame, { kind: "odometry" }> {
    return {
        id: `${ns(ms)}-000000`,
        topicId: ODOM,
        recordedAtUnixNs: ns(ms),
        kind: "odometry",
        frameId: "odom",
        childFrameId: "base_link",
        sourceTime: null,
        sourceClock: "system",
        position: { ...ZERO, x },
        orientation: { ...ZERO, w: 1 },
        linearVelocity: { x: 1, y: 0, z: 0 },
        angularVelocity: { ...ZERO, z: 0.5 },
    };
}

export function transform(
    parentFrameId: string,
    childFrameId: string,
    x = 0,
    y = 0,
    yaw = 0,
): TfTransform {
    return {
        parentFrameId,
        childFrameId,
        translation: { x, y, z: 0 },
        rotation: { ...ZERO, z: Math.sin(yaw / 2), w: Math.cos(yaw / 2) },
        sourceTime: null,
        isStatic: false,
    };
}
export const tfFrame = (
    ms: number,
    transforms: TfTransform[],
    topicId = TF,
): Extract<ReplayFrame, { kind: "tf" }> => ({
    id: `${ns(ms)}-000001`,
    topicId,
    recordedAtUnixNs: ns(ms),
    kind: "tf",
    transforms,
});

/** Answers like the server: [from, to), one kind, optionally one topic. */
export const framesOf =
    (frames: ReplayFrame[]) =>
    ({ query }: Call) => {
        const { from, to, kind, topicId, limit = "100", cursor = "0" } = query;
        const matching = frames.filter(
            (frame) =>
                BigInt(frame.recordedAtUnixNs) >= BigInt(from!) &&
                BigInt(frame.recordedAtUnixNs) < BigInt(to!) &&
                (kind === undefined || frame.kind === kind) &&
                (topicId === undefined || frame.topicId === topicId),
        );
        const end = Number(cursor) + Number(limit);
        return {
            recordingId: query.recordingId,
            range: { from, to },
            items: matching.slice(Number(cursor), end),
            nextCursor: end < matching.length ? String(end) : null,
        };
    };

export function observation(metric: string, ms: number, value: number | null, sequence: number) {
    return {
        topicId: ODOM,
        metric,
        unit: "m",
        reading:
            value === null ? { quality: "NON_FINITE", value: null } : { quality: "VALID", value },
        receivedUnixNs: ns(ms),
        sourceTime: null,
        sourceClock: "system",
        native: { subscriptionId: 1, sequence },
    };
}
export const abortBundle = {
    id: "box-1",
    sessionId: "ses-1",
    schemaVersion: 1,
    trigger: {
        kind: "nav2.abort",
        eventId: "evt-1",
        ruleId: "amr-nav2-abort",
        receivedUnixNs: ns(8_000),
    },
    state: "PARTIAL",
    requestedRange: { from: ns(3_000), to: ns(10_000) },
    observedRange: { from: ns(3_000), to: ns(10_000) },
    recordingIds: ["rec-1"],
    sources: [
        {
            kind: "odom",
            topicId: ODOM,
            sampleCount: 70,
            coverage: { from: ns(3_000), to: ns(10_000) },
            completeness: "COMPLETE",
        },
        ...(["scan", "tf", "costmap", "nav2_status"] as const).map((kind) => ({
            kind,
            topicId: null,
            sampleCount: 0,
            coverage: null,
            completeness: "MISSING" as const,
        })),
    ],
    parameterSnapshots: [],
    issues: ["scan is not observed"],
} as unknown as AbortBlackboxBundle;

export function defect(id: string, kind: SlamDefect["kind"], x: number, y: number): SlamDefect {
    const [minX, minY, maxX, maxY] = [x - 1, y - 0.5, x + 1, y + 0.5];
    return {
        id,
        kind,
        severity: "WARNING",
        confidence: 0.8,
        region: {
            boundingBox: { minX, minY, maxX, maxY },
            polygon: [
                { x: minX, y: minY },
                { x: maxX, y: minY },
                { x: maxX, y: maxY },
                { x: minX, y: maxY },
            ],
        },
        message: `A defect at ${x}`,
        evidence: { gapM: 0.2 },
        suggestion: "Map this part again",
    };
}

export function slamReport(id: string, defects: SlamDefect[]): SlamMapReport {
    return {
        id,
        schemaVersion: 1,
        mapAssetId: "ast-map",
        imageAssetId: "ast-image",
        sessionId: null,
        recordingId: null,
        frameId: "map",
        observedRange: null,
        analyzedAtUnixNs: ns(0),
        status: defects.length > 0 ? "DEFECTS_FOUND" : "OK",
        summary: `${defects.length} defect(s)`,
        checks: (["DRIFT", "GHOST_OBSTACLE", "DOUBLE_WALL", "CORRIDOR_SKEW"] as const).map(
            (kind, i) => ({
                kind,
                state: i < 2 ? "NO_DATA" : "CHECKED",
                reason: i < 2 ? "no scans" : null,
            }),
        ),
        defects,
        parameterPatches:
            defects.length > 0
                ? [
                      {
                          node: "slam_toolbox",
                          parameter: "loop_search_maximum_distance",
                          currentValue: 3,
                          basis: "UPSTREAM_DEFAULT",
                          recommendedValue: 5,
                          unit: "m",
                          reason: "Close loops from further away",
                      },
                  ]
                : [],
        scanMatch: null,
        missing: [],
        engineVersion: "slam-map-rules/1.0.0",
    };
}

export function abortReport(id: string, change: Partial<AbortReport> = {}): AbortReport {
    const causes = [
        "SENSOR_TF_FAULT",
        "LOCALIZATION_DRIFT",
        "COSTMAP_INFLATION",
        "PLANNER_OSCILLATION",
        "KINEMATICS_LIMIT",
    ] as const;
    return {
        id,
        schemaVersion: 1,
        bundleId: "box-1",
        sessionId: "ses-1",
        robotId: "amr-1",
        recordingId: "rec-1",
        occurredAtUnixNs: ns(8_000),
        analyzedAtUnixNs: ns(20_000),
        range: { from: ns(0), to: ns(10_000) },
        status: "CLASSIFIED",
        rootCause: causes[0],
        confidence: 0.8,
        summary: "The laser fell silent",
        candidates: causes.map((cause, i) => ({ cause, score: i === 0 ? 0.8 : 0.05 })),
        ruleCause: causes[0],
        modelCause: causes[1],
        evidence: [
            {
                feature: "scan-gap",
                value: 2.1,
                unit: "s",
                threshold: 0.5,
                exceeded: true,
                supports: causes[0],
                message: "Longest gap between scans",
            },
            {
                feature: "localization-jump",
                value: 0.01,
                unit: "m",
                threshold: 0.3,
                exceeded: false,
                supports: causes[1],
                message: "Largest jump of the pose",
            },
        ],
        parameterPatches: [],
        location: { x: 2, y: 1, yaw: 0, frameId: "map", uncertaintyM: 0.05 },
        missing: ["costmap"],
        sampleCounts: { scan: 12 },
        featureSchemaVersion: "abort-features/1",
        ruleVersion: "abort-rules/1.1.0",
        modelVersion: "abort-softmax/1.0.0",
        ...change,
    };
}

export const riskZone: RiskZone = {
    id: "zone-1",
    robotId: "amr-1",
    frameId: "map",
    center: { x: 2, y: 1 },
    radiusM: 0.5,
    riskScore: 0.49,
    abortCount: 2,
    dominantCause: "SENSOR_TF_FAULT",
    causes: [{ cause: "SENSOR_TF_FAULT", count: 2 }],
    reportIds: ["abr-1", "abr-2"],
    firstSeenAtUnixNs: ns(0),
    lastSeenAtUnixNs: ns(8_000),
};
