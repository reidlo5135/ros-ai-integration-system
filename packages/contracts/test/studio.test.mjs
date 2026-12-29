import assert from "node:assert/strict";
import test from "node:test";
import {
    AI_HTTP_ROUTES,
    AiHealthSchema,
    AiStepToGltfRequestSchema,
    AiStepToGltfResponseSchema,
    AiUrdfTfRequestSchema,
    AssetKindSchema,
    DIAGNOSTICS_REST_ROUTES,
    REPLAY_WS_PATH,
    REST_API_PREFIX,
    REST_ROUTES,
    STUDIO_REST_ROUTES,
    ReplayControlSchema,
    ReplayServerMessageSchema,
    ReplaySubscribeSchema,
    UrdfTfReportSchema,
    UrdfTfValidateBodySchema,
} from "@rais/contracts";

const from = "1798500400123456789";
const to = "1798500400123457790";
const range = { from, to };
const sessionId = "session-1";
const recordingId = "recording-1";
const replayId = "replay-1";
const urdfAssetId = "robot-urdf";
const stepAssetId = "chassis-step";
const gltfAssetId = "chassis-gltf";

const zero = { x: 0, y: 0, z: 0 };
const orientation = { ...zero, w: 1 };
const sourceTime = { sec: 42, nanosec: 0 };
const transform = {
    parentFrameId: "odom",
    childFrameId: "base_link",
    translation: zero,
    rotation: orientation,
    sourceTime,
    isStatic: false,
};
const frame = {
    id: "frame-1",
    topicId: "odom-topic",
    recordedAtUnixNs: from,
    kind: "odometry",
    frameId: "odom",
    childFrameId: "base_link",
    sourceTime,
    sourceClock: "ros",
    position: { ...zero, y: null },
    orientation,
    linearVelocity: zero,
    angularVelocity: zero,
};
const tfFrame = {
    id: "frame-2",
    topicId: "tf-topic",
    recordedAtUnixNs: from,
    kind: "tf",
    transforms: [transform],
};
const playback = {
    sessionId,
    recordingId,
    state: "PAUSED",
    positionUnixNs: from,
    range,
    speed: 1,
    epoch: 0,
};
const run = { id: replayId, ...playback };
const info = {
    sessionId,
    recordings: [
        {
            recordingId,
            state: "READY",
            range,
            durationNs: "1001",
            messageCount: 2,
            topics: [
                {
                    topicId: frame.topicId,
                    name: "/odom",
                    messageType: "nav_msgs/msg/Odometry",
                    messageCount: 1,
                },
                {
                    topicId: tfFrame.topicId,
                    name: "/tf",
                    messageType: "tf2_msgs/msg/TFMessage",
                    messageCount: 1,
                },
            ],
        },
    ],
};

const stepFile = { fileName: "chassis.step", mediaType: "application/step", sizeBytes: 1024 };
const stepAsset = {
    id: stepAssetId,
    kind: "step",
    ...stepFile,
    createdAtUnixNs: from,
    sourceAssetId: null,
};
const job = {
    id: "cad-job-1",
    sessionId: null,
    kind: "CONVERSION",
    state: "QUEUED",
    createdAtUnixNs: from,
    startedAtUnixNs: null,
    endedAtUnixNs: null,
    progress: null,
    exitCode: null,
    lastError: null,
    inputRef: stepAssetId,
    outputAssetId: null,
};

const tfSnapshot = { capturedAtUnixNs: from, transforms: [transform] };
const tfLatencyStats = [
    {
        parentFrameId: "odom",
        childFrameId: "base_link",
        sampleCount: 20,
        p50Ms: 1,
        p95Ms: 2,
        maxMs: 3,
        frequencyHz: 30,
    },
];
const kinematicsProfile = {
    kind: "ackermann",
    parameters: [{ name: "wheelbase", type: "number", unit: "m", min: 0.5, max: 5 }],
};
const validationResult = {
    status: "WARN",
    summary: "One frame has high delay",
    issues: [
        {
            code: "TF_DELAY",
            severity: "WARNING",
            linkOrFrameId: "base_link",
            message: "Transform arrived late",
            evidence: { p95Ms: 2 },
            suggestion: null,
        },
    ],
};
const report = {
    id: "report-1",
    urdfAssetId,
    sessionId: null,
    checkedAtUnixNs: to,
    ...validationResult,
};

function roundTrip(schema, value) {
    const validated = schema.parse(value);
    const encoded = JSON.stringify(validated);
    assert.deepEqual(
        schema.parse(encoded === undefined ? undefined : JSON.parse(encoded)),
        validated,
    );
    return validated;
}

const fixtures = {
    getReplayInfo: [
        "GET",
        "/sessions/{sessionId}/replay/info",
        200,
        { params: { sessionId } },
        info,
    ],
    createReplayRun: [
        "POST",
        "/sessions/{sessionId}/replay/runs",
        201,
        { params: { sessionId }, body: { recordingId } },
        run,
    ],
    controlReplay: [
        "POST",
        "/replay/{replayId}/control",
        200,
        { params: { replayId }, body: { action: "play" } },
        { ...run, state: "PLAYING" },
    ],
    deleteReplay: ["DELETE", "/replay/{replayId}", 204, { params: { replayId } }, undefined],
    listReplayFrames: [
        "GET",
        "/sessions/{sessionId}/replay/frames",
        200,
        { params: { sessionId }, query: { recordingId, ...range } },
        { items: [frame, tfFrame], nextCursor: null, recordingId, range },
    ],
    uploadAsset: ["POST", "/assets", 201, { body: { kind: "step", file: stepFile } }, stepAsset],
    listAssets: [
        "GET",
        "/assets",
        200,
        { query: { kind: "step", limit: "10" } },
        { items: [stepAsset], nextCursor: null },
    ],
    getAsset: ["GET", "/assets/{assetId}", 200, { params: { assetId: stepAssetId } }, stepAsset],
    getAssetContent: [
        "GET",
        "/assets/{assetId}/content",
        200,
        { params: { assetId: stepAssetId } },
        { "content-type": stepFile.mediaType, "content-length": String(stepFile.sizeBytes) },
    ],
    deleteAsset: [
        "DELETE",
        "/assets/{assetId}",
        204,
        { params: { assetId: stepAssetId } },
        undefined,
    ],
    convertAssetToGltf: [
        "POST",
        "/assets/{assetId}/convert-gltf",
        202,
        { params: { assetId: stepAssetId } },
        job,
    ],
    validateUrdfTf: [
        "POST",
        "/diagnostics/urdf-tf/validate",
        201,
        { body: { urdfAssetId, tfSnapshot, tfLatencyStats, kinematicsProfile } },
        report,
    ],
    listUrdfTfReports: [
        "GET",
        "/diagnostics/urdf-tf",
        200,
        { query: { urdfAssetId, status: "WARN" } },
        { items: [report], nextCursor: null },
    ],
    getUrdfTfReport: [
        "GET",
        "/diagnostics/urdf-tf/{reportId}",
        200,
        { params: { reportId: report.id } },
        report,
    ],
};

for (const [name, [method, path, status, request, response]] of Object.entries(fixtures)) {
    test(`round-trips Studio ${method} ${REST_API_PREFIX}${path}`, () => {
        const route = STUDIO_REST_ROUTES[name];
        assert.deepEqual([route.method, route.path, route.status], [method, path, status]);
        roundTrip(route.request, request);
        assert.deepEqual(roundTrip(route.response, response), response);
        assert.equal(route.request.safeParse({ ...request, unexpected: true }).success, false);
    });
}

test("keeps the v0.2 server route registry stable while Studio adds all its endpoints", () => {
    const baseline = Object.keys(REST_ROUTES);
    assert.equal(baseline.length, 19);
    for (const name of baseline) assert.equal(STUDIO_REST_ROUTES[name], REST_ROUTES[name]);
    const added = Object.keys(STUDIO_REST_ROUTES).filter((name) => !baseline.includes(name));
    assert.deepEqual(
        added.filter((name) => !(name in DIAGNOSTICS_REST_ROUTES)),
        Object.keys(fixtures),
    );
});

test("uses exact Unix ns and half-open frame queries for READY recordings", () => {
    assert.equal(
        BigInt(info.recordings[0].range.to) - BigInt(info.recordings[0].range.from),
        1001n,
    );
    const { response } = STUDIO_REST_ROUTES.getReplayInfo;
    const [recording] = info.recordings;
    assert.equal(
        response.safeParse({ sessionId, recordings: [{ ...recording, state: "RECORDING" }] })
            .success,
        false,
    );
    assert.equal(
        response.safeParse({ sessionId, recordings: [{ ...recording, durationNs: "123" }] })
            .success,
        false,
    );
    roundTrip(response, {
        sessionId,
        recordings: [{ ...recording, range: null, topics: [], durationNs: "0", messageCount: 0 }],
    });
    for (const query of [
        { recordingId, from: to, to },
        { recordingId, from: "bad", to },
        { ...range },
    ])
        assert.equal(
            STUDIO_REST_ROUTES.listReplayFrames.request.safeParse({ params: { sessionId }, query })
                .success,
            false,
        );
});

test("bounds Replay controls, keeps seek precision, and excludes ROS publish settings", () => {
    for (const body of [
        { action: "play" },
        { action: "pause" },
        { action: "seek", unixNs: from },
        { action: "speed", speed: 0.25 },
        { action: "speed", speed: 8 },
    ])
        roundTrip(ReplayControlSchema, body);
    for (const body of [
        { action: "speed", speed: 0.249 },
        { action: "speed", speed: 8.01 },
        { action: "speed", speed: "1" },
        { action: "seek", unixNs: Number(from) },
        { action: "seek", unixNs: 1n },
        { action: "pause", speed: 1 },
        { action: "publish" },
    ]) {
        assert.equal(ReplayControlSchema.safeParse(body).success, false);
    }
    const { request } = STUDIO_REST_ROUTES.createReplayRun;
    assert.equal(request.parse({ params: { sessionId }, body: { recordingId } }).body.speed, 1);
    assert.equal(
        request.safeParse({ params: { sessionId }, body: { recordingId, domainId: 0 } }).success,
        false,
    );
    assert.equal(
        request.safeParse({ params: { sessionId }, body: { recordingId, publish: true } }).success,
        false,
    );
});

test("round-trips all Replay WebSocket variants across a seek epoch", () => {
    assert.equal(REPLAY_WS_PATH, "/ws/v1/replay");
    const context = { schemaVersion: 1, replayId };
    const requestId = "request-1";
    const seeked = { ...playback, epoch: 1, speed: 2 };
    roundTrip(ReplaySubscribeSchema, { ...context, type: "replay.subscribe", requestId });
    for (const message of [
        { ...context, type: "replay.ready", streamSequence: 0, requestId, playback },
        { ...context, type: "replay.state", streamSequence: 1, playback: seeked },
        { ...context, type: "replay.frame", streamSequence: 2, epoch: 1, frame: tfFrame },
        { ...context, type: "replay.frame", streamSequence: 3, epoch: 1, frame },
        {
            ...context,
            type: "replay.ended",
            streamSequence: 4,
            reason: "EOF",
            playback: { ...seeked, state: "ENDED", positionUnixNs: to },
        },
        {
            ...context,
            type: "error",
            code: "NOT_FOUND",
            message: "No run",
            requestId,
            replayId: null,
            streamSequence: null,
        },
    ])
        roundTrip(ReplayServerMessageSchema, message);
    const invalid = { ...context, type: "replay.frame", streamSequence: 0, epoch: 0, frame };
    assert.equal(ReplayServerMessageSchema.safeParse(invalid).success, false);
    assert.equal(
        ReplayServerMessageSchema.safeParse({
            ...invalid,
            streamSequence: 1,
            frame: { ...frame, receivedMonoNs: from },
        }).success,
        false,
    );
    assert.equal(
        ReplayServerMessageSchema.safeParse({
            ...context,
            type: "replay.ended",
            streamSequence: 1,
            reason: "EOF",
            playback,
        }).success,
        false,
    );
});

test("validates multipart file metadata and binary response headers", () => {
    assert.deepEqual(AssetKindSchema.options, [
        "urdf",
        "step",
        "gltf",
        "slam_map_yaml",
        "slam_map_image",
        "gazebo_sdf",
    ]);
    assert.equal(STUDIO_REST_ROUTES.uploadAsset.requestEncoding, "multipart/form-data");
    assert.equal(STUDIO_REST_ROUTES.getAssetContent.responseEncoding, "binary");
    const { request } = STUDIO_REST_ROUTES.uploadAsset;
    for (const fileName of [
        "../robot.urdf",
        "/robot.urdf",
        "sub\\robot.urdf",
        ".",
        "bad\nrobot.urdf",
    ]) {
        assert.equal(
            request.safeParse({ body: { kind: "step", file: { ...stepFile, fileName } } }).success,
            false,
        );
    }
    assert.equal(
        request.safeParse({ body: { kind: "step", file: { ...stepFile, sizeBytes: 0 } } }).success,
        false,
    );
    assert.equal(
        STUDIO_REST_ROUTES.getAssetContent.response.safeParse({
            "content-type": "application/step\r\nOther: bad",
            "content-length": "1024",
        }).success,
        false,
    );
    assert.equal(STUDIO_REST_ROUTES.deleteAsset.response.safeParse(null).success, false);
});

test("links a successful conversion job to a glTF asset while preserving legacy Job responses", () => {
    const converted = { ...job, state: "SUCCEEDED", outputAssetId: gltfAssetId };
    const asset = {
        ...stepAsset,
        id: gltfAssetId,
        kind: "gltf",
        fileName: "chassis.gltf",
        sourceAssetId: stepAssetId,
    };
    roundTrip(STUDIO_REST_ROUTES.convertAssetToGltf.response, converted);
    roundTrip(REST_ROUTES.getJob.response, converted);
    roundTrip(STUDIO_REST_ROUTES.getAsset.response, asset);
    const { outputAssetId: _outputAssetId, ...legacy } = job;
    roundTrip(REST_ROUTES.getJob.response, legacy);
    assert.equal(
        STUDIO_REST_ROUTES.convertAssetToGltf.response.safeParse({
            ...converted,
            outputAssetId: null,
        }).success,
        false,
    );
    assert.equal(
        REST_ROUTES.getJob.response.safeParse({ ...job, outputAssetId: gltfAssetId }).success,
        false,
    );
    assert.equal(
        STUDIO_REST_ROUTES.getAsset.response.safeParse({ ...stepAsset, sourceAssetId: gltfAssetId })
            .success,
        false,
    );
});

test("validates URDF/TF input source exclusivity and report severity", () => {
    roundTrip(UrdfTfValidateBodySchema, { urdfAssetId });
    roundTrip(UrdfTfValidateBodySchema, { urdfAssetId, sessionId, featureId: "vehicle-ackermann" });
    roundTrip(UrdfTfValidateBodySchema, {
        urdfAssetId,
        tfSnapshot,
        tfLatencyStats,
        kinematicsProfile,
    });
    for (const input of [
        { sessionId, tfSnapshot },
        { sessionId, tfLatencyStats },
        { featureId: "vehicle-ackermann", kinematicsProfile },
        { tfLatencyStats: [{ ...tfLatencyStats[0], p95Ms: 0 }] },
    ])
        assert.equal(UrdfTfValidateBodySchema.safeParse({ urdfAssetId, ...input }).success, false);
    assert.equal(UrdfTfReportSchema.safeParse({ ...report, status: "PASS" }).success, false);
    roundTrip(UrdfTfReportSchema, {
        ...report,
        status: "FAIL",
        issues: [{ ...report.issues[0], severity: "ERROR" }],
    });
    roundTrip(UrdfTfReportSchema, { ...report, status: "PASS", issues: [] });
});

test("round-trips Python health, CAD and URDF/TF HTTP contracts", () => {
    assert.deepEqual(
        Object.fromEntries(Object.entries(AI_HTTP_ROUTES).map(([key, value]) => [key, value.path])),
        {
            health: "/health",
            stepToGltf: "/v1/cad/step-to-gltf",
            validateUrdfTf: "/v1/urdf-tf/validate",
            analyzeSlamMap: "/v1/slam-map/analyze",
            analyzeAbort: "/v1/abort/analyze",
        },
    );
    roundTrip(AI_HTTP_ROUTES.health.request, {});
    roundTrip(AI_HTTP_ROUTES.health.response, {
        schemaVersion: 1,
        status: "OK",
        capabilities: ["step-to-gltf", "urdf-tf", "slam-map", "abort"],
        cadBackend: { state: "AVAILABLE", name: "OCP" },
    });
    roundTrip(AI_HTTP_ROUTES.health.response, {
        schemaVersion: 1,
        status: "DEGRADED",
        capabilities: ["urdf-tf"],
        cadBackend: { state: "UNAVAILABLE", reason: "Backend missing" },
    });
    const outputKey = "job-1/out/chassis.gltf";
    const cad = roundTrip(AI_HTTP_ROUTES.stepToGltf.request, {
        body: { inputKey: "job-1/in/chassis.stp", outputKey },
    });
    assert.deepEqual(cad.body.options, { sourceUnit: "auto", sourceUpAxis: "z" });
    roundTrip(AI_HTTP_ROUTES.stepToGltf.response, {
        outputKey,
        format: "gltf",
        sizeBytes: 8192,
        sourceUnit: "mm",
        unit: "m",
        upAxis: "y",
        warnings: [],
    });
    roundTrip(AI_HTTP_ROUTES.validateUrdfTf.request, {
        body: { urdfXml: '<robot name="test"/>', tfSnapshot, tfLatencyStats, kinematicsProfile },
    });
    assert.deepEqual(
        roundTrip(AI_HTTP_ROUTES.validateUrdfTf.response, validationResult),
        validationResult,
    );
});

test("rejects inconsistent capabilities and filesystem or session references at the Python boundary", () => {
    assert.equal(
        AiHealthSchema.safeParse({
            schemaVersion: 1,
            status: "OK",
            capabilities: ["step-to-gltf", "urdf-tf"],
            cadBackend: { state: "UNAVAILABLE", reason: "Missing" },
        }).success,
        false,
    );
    const keys = { inputKey: "task/in/part.step", outputKey: "task/out/part.gltf" };
    for (const inputKey of [
        "../part.step",
        "task/../part.step",
        "/part.step",
        "https://other/part.step",
        "task\\part.step",
        "task/part.urdf",
    ]) {
        assert.equal(AiStepToGltfRequestSchema.safeParse({ ...keys, inputKey }).success, false);
    }
    const converted = {
        outputKey: keys.outputKey,
        format: "gltf",
        sizeBytes: 64,
        sourceUnit: "mm",
        unit: "m",
        upAxis: "y",
        warnings: [],
    };
    assert.equal(AiStepToGltfResponseSchema.safeParse({ ...converted, unit: "mm" }).success, false);
    assert.equal(
        AiStepToGltfResponseSchema.safeParse({ ...converted, upAxis: "z" }).success,
        false,
    );
    assert.equal(
        AiUrdfTfRequestSchema.safeParse({ urdfXml: "<robot/>", sessionId }).success,
        false,
    );
    assert.equal(
        AiUrdfTfRequestSchema.safeParse({ urdfXml: "<robot/>", urdfAssetId }).success,
        false,
    );
});
