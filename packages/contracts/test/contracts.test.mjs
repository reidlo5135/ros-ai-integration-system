import assert from "node:assert/strict";
import test from "node:test";
import {
    AbortBlackboxBundleSchema,
    ApiErrorSchema,
    CursorQuerySchema,
    EventLogSchema,
    FeatureManifestSchema,
    HTTP_STATUS_BY_ERROR,
    JobSchema,
    LIVE_WS_PATH,
    LiveServerMessageSchema,
    LiveSubscribeSchema,
    MetricSampleSchema,
    REST_API_PREFIX,
    REST_ROUTES,
    RecordingSchema,
    RobotSchema,
    SessionSchema,
    TimeRangeSchema,
    TopicRegistrySchema,
    UnixNsSchema,
    toMetricValue,
    toUnixNs,
} from "@rais/contracts";

const from = "1798500400123456789";
const to = "1798500400123456792";
const coverage = { from, to };
const params = { sessionId: "session-1" };
const qos = { reliability: "reliable", durability: "volatile", depth: 10 };
const robot = {
    id: "robot-1",
    displayName: "AMR 1",
    connectionProfileId: "local",
    featureId: "amr",
};
const robotDto = { id: robot.id, displayName: robot.displayName, featureId: robot.featureId };
const session = {
    id: params.sessionId,
    robotId: robot.id,
    schemaVersion: 1,
    state: "RUNNING",
    startedAtUnixNs: from,
    endedAtUnixNs: null,
    lastError: null,
    loss: { nativeDropped: 0, nativeRejected: 0, writerDropped: 0 },
};
const topic = {
    id: "topic-1",
    ...params,
    name: "/odom",
    messageType: "nav_msgs/msg/Odometry",
    qos,
    unit: null,
};
const { sessionId: _sessionId, ...sessionTopic } = topic;
const observation = {
    topicId: topic.id,
    metric: "linear-x",
    unit: "m/s",
    reading: toMetricValue(0.75),
    receivedUnixNs: from,
    sourceTime: { sec: 10, nanosec: 100 },
    sourceClock: "ros",
    native: { subscriptionId: 1, sequence: 73 },
};
const metric = { id: "metric-1", ...params, ...observation };
const event = {
    id: "event-1",
    ...params,
    topicId: null,
    receivedUnixNs: from,
    kind: "nav2.abort",
    severity: "ERROR",
    source: "nav2",
    details: { status: "ABORTED", goal: { id: "goal-1" } },
};
const job = {
    id: "job-1",
    ...params,
    kind: "RECORDING",
    state: "RUNNING",
    createdAtUnixNs: from,
    startedAtUnixNs: from,
    endedAtUnixNs: null,
    pid: 123,
    progress: null,
    exitCode: null,
    lastError: null,
    inputRef: null,
};
const { pid: _pid, ...jobDto } = job;
const recording = {
    id: "recording-1",
    ...params,
    jobId: job.id,
    format: "mcap",
    state: "READY",
    storageKey: "run-1/odom.mcap",
    createdAtUnixNs: from,
    coverage,
    topicIds: [topic.id],
    sizeBytes: 512,
    loss: { completeness: "COMPLETE", evidence: [] },
};
const { storageKey: _storageKey, ...recordingMetadata } = recording;
const recordingDto = { ...recordingMetadata, downloadRef: "ref-1" };
const blackbox = {
    id: "bundle-1",
    ...params,
    schemaVersion: 1,
    state: "PARTIAL",
    trigger: { kind: "nav2.abort", eventId: event.id, ruleId: "abort", receivedUnixNs: from },
    requestedRange: coverage,
    observedRange: coverage,
    recordingIds: [recording.id],
    sources: [
        { kind: "odom", topicId: topic.id, sampleCount: 1, coverage, completeness: "COMPLETE" },
        { kind: "scan", topicId: null, sampleCount: 0, coverage: null, completeness: "MISSING" },
    ],
    parameterSnapshots: [
        { nodeName: "/controller", capturedAtUnixNs: from, values: { frequency: 10 } },
    ],
    issues: ["scan unavailable"],
};
const feature = {
    schemaVersion: 1,
    id: "amr",
    name: "AMR",
    domain: "amr",
    kinematicsProfile: {
        kind: "diff_drive",
        parameters: [{ name: "wheel-radius", type: "number", unit: "m", min: 0 }],
    },
    topicAdapters: [{ id: "odom", topic: "/odom", messageType: topic.messageType, qos }],
    metricAdapters: [
        { id: "linear-x", topicAdapterId: "odom", fieldPath: ["linearVelocity", "x"], unit: "m/s" },
    ],
    alarmRules: [
        {
            id: "overspeed",
            metricAdapterId: "linear-x",
            operator: "gt",
            threshold: 2,
            severity: "WARNING",
        },
    ],
    blackboxTriggerRules: [
        {
            id: "abort",
            eventKind: "nav2.abort",
            preWindowMs: 20_000,
            postWindowMs: 5_000,
            maxBufferBytes: 1024,
        },
    ],
    studioWidgets: [
        { id: "speed-chart", kind: "chart", title: "Speed", metricAdapterIds: ["linear-x"] },
    ],
};

function roundTrip(schema, value) {
    const checked = schema.parse(value);
    assert.deepEqual(schema.parse(JSON.parse(JSON.stringify(checked))), checked);
    return checked;
}

test("validates and losslessly serializes signed SQLite int64 nanoseconds", () => {
    for (const ns of [0n, BigInt(from), -(1n << 63n), (1n << 63n) - 1n]) {
        assert.equal(BigInt(roundTrip(UnixNsSchema, toUnixNs(ns))), ns);
    }
    for (const bad of [
        1n,
        1,
        "-0",
        "01",
        "1e2",
        "1.0",
        "+1",
        " 1",
        "1\n",
        "xyz",
        "9223372036854775808",
        "-9223372036854775809",
    ]) {
        assert.equal(UnixNsSchema.safeParse(bad).success, false);
    }
    assert.throws(() => toUnixNs(1n << 63n));
    assert.equal(TimeRangeSchema.safeParse({ from: "xyz", to }).success, false);
    assert.equal(TimeRangeSchema.safeParse({ from: to, to: from }).success, false);
    assert.deepEqual(roundTrip(TimeRangeSchema, { from: "9", to: "10" }), { from: "9", to: "10" });
});

test("parses URL page limits and rejects invalid limits and opaque cursors", () => {
    assert.deepEqual(CursorQuerySchema.parse({}), { limit: 100 });
    assert.deepEqual(CursorQuerySchema.parse({ limit: "500", cursor: "opaque-1" }), {
        limit: 500,
        cursor: "opaque-1",
    });
    for (const limit of [0, "0", "501", "01", "1e2", "4.5", " 2", "2\n", "", ["2"], true, null]) {
        assert.equal(CursorQuerySchema.safeParse({ limit }).success, false);
    }
    for (const cursor of ["", "  ", "a".repeat(2049), 2]) {
        assert.equal(CursorQuerySchema.safeParse({ cursor }).success, false);
    }
});

test("round-trips the eight SQLite domain models", () => {
    for (const [schema, value] of [
        [RobotSchema, robot],
        [SessionSchema, session],
        [TopicRegistrySchema, topic],
        [MetricSampleSchema, metric],
        [EventLogSchema, event],
        [JobSchema, job],
        [RecordingSchema, recording],
        [AbortBlackboxBundleSchema, blackbox],
    ]) {
        assert.deepEqual(roundTrip(schema, value), value);
        assert.equal(schema.safeParse({ ...value, receivedMonoNs: from }).success, false);
    }
});

test("keeps missing and non-finite metric values distinguishable and JSON-safe", () => {
    for (const value of [NaN, Infinity, -Infinity]) {
        assert.deepEqual(
            roundTrip(MetricSampleSchema, { ...metric, reading: toMetricValue(value) }).reading,
            { quality: "NON_FINITE", value: null },
        );
        assert.equal(
            MetricSampleSchema.safeParse({ ...metric, reading: { quality: "VALID", value } })
                .success,
            false,
        );
    }
    assert.deepEqual(toMetricValue(null), { quality: "MISSING", value: null });
    assert.equal(
        MetricSampleSchema.safeParse({ ...metric, reading: { quality: "NON_FINITE", value: 1 } })
            .success,
        false,
    );
    assert.equal(
        MetricSampleSchema.safeParse({ ...metric, sourceTime: { sec: 0, nanosec: 1_000_000_000 } })
            .success,
        false,
    );
    assert.equal(EventLogSchema.safeParse({ ...event, details: { counter: 1n } }).success, false);
});

test("round-trips a Nav2 Abort bundle and validates the trigger time and raw references", () => {
    assert.deepEqual(roundTrip(AbortBlackboxBundleSchema, blackbox), blackbox);
    for (const receivedUnixNs of [to, "no timestamp"]) {
        assert.equal(
            AbortBlackboxBundleSchema.safeParse({
                ...blackbox,
                trigger: { ...blackbox.trigger, receivedUnixNs },
            }).success,
            false,
        );
    }
    assert.equal(
        AbortBlackboxBundleSchema.safeParse({ ...blackbox, recordingIds: ["/private/odom.mcap"] })
            .success,
        false,
    );
});

test("validates Feature domains, parameter ranges, adapter references and duplicate IDs", () => {
    for (const domain of ["amr", "agv", "oht", "fleet", "vehicle"]) {
        roundTrip(FeatureManifestSchema, { ...feature, domain });
    }
    for (const changes of [
        { schemaVersion: 2 },
        { domain: "drone" },
        { topicAdapters: [] },
        { metricAdapters: [] },
        { metricAdapters: [...feature.metricAdapters, ...feature.metricAdapters] },
        { studioWidgets: [{ ...feature.studioWidgets[0], metricAdapterIds: ["unknown"] }] },
        {
            kinematicsProfile: {
                ...feature.kinematicsProfile,
                parameters: [{ name: "radius", type: "number", min: 3, max: 1 }],
            },
        },
        { blackboxTriggerRules: [{ ...feature.blackboxTriggerRules[0], maxBufferBytes: 0 }] },
    ]) {
        assert.equal(FeatureManifestSchema.safeParse({ ...feature, ...changes }).success, false);
    }
});

const page = (item) => ({ items: [item], nextCursor: "cursor-1" });
const series = (item) => ({ ...page(item), coverage, dataStatus: "AVAILABLE" });
const withQuery = { query: {} };
const withSessionQuery = { params, ...withQuery };
const withRange = { params, query: { ...coverage, limit: "20" } };

const fixtures = {
    listRobots: [withQuery, page(robotDto)],
    getRobot: [
        { params: { robotId: robot.id } },
        {
            ...robotDto,
            connectionState: "ONLINE",
            observedAtUnixNs: from,
            lastError: null,
            supportedTopics: [{ name: topic.name, messageType: topic.messageType }],
        },
    ],
    listSessions: [{ query: { ...coverage, robotId: robot.id } }, page(session)],
    getSession: [{ params }, { ...session, topics: [sessionTopic] }],
    createSession: [
        { body: { robotId: robot.id }, headers: { "idempotency-key": "client-1" } },
        session,
    ],
    stopSession: [{ params }, { ...session, state: "STOPPING" }],
    listTelemetry: [withRange, series(metric)],
    listEvents: [withRange, series(event)],
    listSessionRecordings: [withSessionQuery, page(recordingDto)],
    listRecordings: [withQuery, page(recordingDto)],
    getRecording: [{ params: { recordingId: recording.id } }, recordingDto],
    listJobs: [withQuery, page(jobDto)],
    getJob: [{ params: { jobId: job.id } }, jobDto],
    cancelJob: [
        { params: { jobId: job.id } },
        { ...jobDto, state: "CANCELLED", endedAtUnixNs: to },
    ],
    listSessionBlackbox: [withSessionQuery, page(blackbox)],
    listBlackbox: [withQuery, page(blackbox)],
    getBlackbox: [{ params: { bundleId: blackbox.id } }, blackbox],
    listFeatures: [{ query: { domain: "amr" } }, page(feature)],
    getFeature: [{ params: { featureId: feature.id } }, feature],
};

for (const [name, route] of Object.entries(REST_ROUTES)) {
    test(`round-trips REST ${route.method} ${REST_API_PREFIX}${route.path}`, () => {
        const [request, response] = fixtures[name];
        roundTrip(route.request, request);
        assert.deepEqual(roundTrip(route.response, response), response);
        assert.equal(route.request.safeParse({ ...request, unexpected: true }).success, false);
    });
}

test("rejects malformed REST windows, missing idempotency keys and private storage fields", () => {
    for (const query of [
        {},
        { from },
        { from: to, to },
        { from: "abc", to },
        { from, to: "xyz" },
    ]) {
        assert.equal(REST_ROUTES.listTelemetry.request.safeParse({ params, query }).success, false);
    }
    assert.equal(REST_ROUTES.listSessions.request.safeParse({ query: { from } }).success, false);
    assert.equal(
        REST_ROUTES.createSession.request.safeParse({ body: { robotId: robot.id } }).success,
        false,
    );
    assert.equal(REST_ROUTES.getRecording.response.safeParse(recording).success, false);
    assert.equal(
        REST_ROUTES.getRecording.response.safeParse({ ...recordingDto, state: "FAILED" }).success,
        false,
    );
    assert.equal(
        REST_ROUTES.getRecording.response.safeParse({
            ...recordingDto,
            downloadRef: "/private/odom.mcap",
        }).success,
        false,
    );
    assert.equal(REST_ROUTES.getJob.response.safeParse(job).success, false);
    assert.equal(REST_ROUTES.listRobots.response.safeParse(page(robot)).success, false);
});

test("returns a structured error or an empty successful data page", () => {
    const response = { code: "INVALID_ARGUMENT", message: "Invalid interval", requestId: "req-1" };
    assert.deepEqual(roundTrip(ApiErrorSchema, response), response);
    assert.equal(HTTP_STATUS_BY_ERROR[response.code], 400);
    assert.equal(
        ApiErrorSchema.safeParse({ code: "NOT_FOUND", message: "missing" }).success,
        false,
    );
    const empty = { items: [], nextCursor: null, dataStatus: "NO_DATA", coverage: null };
    assert.deepEqual(roundTrip(REST_ROUTES.listTelemetry.response, empty), empty);
    assert.equal(
        REST_ROUTES.listTelemetry.response.safeParse({ ...empty, nextCursor: "bad" }).success,
        false,
    );
});

const context = { schemaVersion: 1, ...params, subscriptionId: "stream-1" };
const subscribe = {
    schemaVersion: 1,
    ...params,
    type: "subscribe",
    requestId: "req-1",
    topicIds: [topic.id],
};
const liveError = {
    schemaVersion: 1,
    type: "error",
    code: "NOT_FOUND",
    message: "Topic not found",
    requestId: "req-1",
};
const telemetry = { ...context, type: "telemetry", streamSequence: 1, sample: observation };

test("round-trips subscribe and all WebSocket server message variants", () => {
    assert.equal(LIVE_WS_PATH, "/ws/v1/live");
    roundTrip(LiveSubscribeSchema, subscribe);
    for (const message of [
        {
            ...context,
            type: "subscribed",
            streamSequence: 0,
            requestId: "req-1",
            topicIds: [topic.id],
        },
        telemetry,
        { ...context, type: "gap", streamSequence: 2, reason: "BACKPRESSURE", dropped: 10 },
        { ...liveError, sessionId: null, subscriptionId: null, streamSequence: null },
        { ...liveError, ...context, streamSequence: 3 },
    ])
        roundTrip(LiveServerMessageSchema, message);
});

test("rejects monotonic timestamps, raw bigint, malformed gap and partial subscription context", () => {
    for (const message of [
        { ...telemetry, receivedMonoNs: from },
        { ...telemetry, schemaVersion: 2 },
        { ...telemetry, sample: { ...observation, receivedMonoNs: 42n } },
        { ...telemetry, sample: { ...observation, receivedUnixNs: BigInt(from) } },
        { ...telemetry, streamSequence: 0 },
        { ...context, type: "gap", streamSequence: 2, reason: "BACKPRESSURE", dropped: 0 },
        { ...liveError, ...context, streamSequence: null },
    ])
        assert.equal(LiveServerMessageSchema.safeParse(message).success, false);
    assert.equal(
        LiveSubscribeSchema.safeParse({ ...subscribe, topicIds: [topic.id, topic.id] }).success,
        false,
    );
});
