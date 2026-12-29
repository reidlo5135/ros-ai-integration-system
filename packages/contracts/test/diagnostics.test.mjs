import assert from "node:assert/strict";
import test from "node:test";
import {
    AiAbortRequestSchema,
    AiSlamMapRequestSchema,
    AI_HTTP_ROUTES,
    DIAGNOSTICS_REST_ROUTES,
    LocalizationTrustSchema,
    ParameterPatchSchema,
    RiskZoneSchema,
    STUDIO_REST_ROUTES,
} from "@rais/contracts";

const from = "1798500400123456789";
const to = "1798500400123457790";
const range = { from, to };

const patch = {
    node: "slam_toolbox",
    parameter: "loop_search_maximum_distance",
    currentValue: 3,
    basis: "UPSTREAM_DEFAULT",
    recommendedValue: 4.5,
    unit: "m",
    reason: "The loop was closed too late",
};
const defect = {
    id: "defect-1",
    kind: "DRIFT",
    severity: "ERROR",
    confidence: 0.8,
    region: {
        boundingBox: { minX: 0, minY: 0, maxX: 2, maxY: 1 },
        polygon: [
            { x: 0, y: 0 },
            { x: 2, y: 0 },
            { x: 2, y: 1 },
        ],
    },
    message: "The scans fit 0.4 m to the side",
    evidence: { offsetM: 0.4 },
    suggestion: null,
};
const kinds = ["DRIFT", "GHOST_OBSTACLE", "DOUBLE_WALL", "CORRIDOR_SKEW"];
const checked = kinds.map((kind) => ({ kind, state: "CHECKED", reason: null }));
const unchecked = kinds.map((kind) => ({ kind, state: "NO_DATA", reason: "No scans" }));
const slamAnalysis = {
    status: "DEFECTS_FOUND",
    summary: "1 defect",
    checks: checked,
    defects: [defect],
    parameterPatches: [patch],
    scanMatch: {
        scanCount: 40,
        beamCount: 9000,
        residualP50M: 0.02,
        residualP95M: 0.3,
        inlierRatio: 0.8,
    },
    missing: [],
    engineVersion: "slam-map-rules/1",
};
const slamReport = {
    ...slamAnalysis,
    id: "smr-1",
    schemaVersion: 1,
    mapAssetId: "map-1",
    imageAssetId: "image-1",
    sessionId: "ses-1",
    recordingId: "rec-1",
    frameId: "map",
    observedRange: range,
    analyzedAtUnixNs: to,
};
const causes = [
    "LOCALIZATION_DRIFT",
    "COSTMAP_INFLATION",
    "PLANNER_OSCILLATION",
    "KINEMATICS_LIMIT",
    "SENSOR_TF_FAULT",
];
const candidates = causes.map((cause, i) => ({ cause, score: [0.8, 0.1, 0.05, 0.05, 0][i] }));
const abortAnalysis = {
    status: "CLASSIFIED",
    rootCause: "LOCALIZATION_DRIFT",
    confidence: 0.8,
    summary: "The localization jumped by 0.8 m",
    candidates,
    ruleCause: "LOCALIZATION_DRIFT",
    modelCause: "LOCALIZATION_DRIFT",
    evidence: [
        {
            feature: "localization_jump_m",
            value: 0.8,
            unit: "m",
            threshold: 0.25,
            exceeded: true,
            supports: "LOCALIZATION_DRIFT",
            message: "Largest step of the localization",
        },
    ],
    parameterPatches: [],
    location: { x: 1, y: 2, yaw: 0, frameId: "map", uncertaintyM: 0.8 },
    missing: ["command"],
    sampleCounts: { odometry: 500 },
    featureSchemaVersion: "abort-features/1",
    ruleVersion: "abort-rules/1",
    modelVersion: "abort-softmax/1",
};
const abortReport = {
    ...abortAnalysis,
    id: "abr-1",
    schemaVersion: 1,
    bundleId: "box-1",
    sessionId: "ses-1",
    robotId: "robot-1",
    recordingId: null,
    occurredAtUnixNs: from,
    analyzedAtUnixNs: to,
    range,
};
const cluster = {
    center: { x: 1, y: 2 },
    radiusM: 1,
    riskScore: 0.3,
    abortCount: 1,
    dominantCause: "LOCALIZATION_DRIFT",
    causes: [{ cause: "LOCALIZATION_DRIFT", count: 1 }],
    reportIds: ["abr-1"],
};
const zone = {
    ...cluster,
    id: "zone-1",
    robotId: "robot-1",
    frameId: "map",
    firstSeenAtUnixNs: from,
    lastSeenAtUnixNs: from,
};

const page = (item) => ({ items: [item], nextCursor: null });
const fixtures = {
    analyzeSlamMap: [
        "POST /diagnostics/slam-map/analyze",
        { body: { mapAssetId: "map-1", sessionId: "ses-1", recordingId: "rec-1" } },
        slamReport,
    ],
    listSlamMapReports: [
        "GET /diagnostics/slam-map",
        { query: { mapAssetId: "map-1", status: "OK" } },
        page(slamReport),
    ],
    getSlamMapReport: [
        "GET /diagnostics/slam-map/{reportId}",
        { params: { reportId: "smr-1" } },
        slamReport,
    ],
    analyzeAbort: ["POST /diagnostics/abort/analyze", { body: { bundleId: "box-1" } }, abortReport],
    listAbortReports: [
        "GET /diagnostics/abort",
        { query: { bundleId: "box-1", rootCause: "KINEMATICS_LIMIT" } },
        page(abortReport),
    ],
    getAbortReport: [
        "GET /diagnostics/abort/{reportId}",
        { params: { reportId: "abr-1" } },
        abortReport,
    ],
    listRiskZones: ["GET /diagnostics/risk-zones", { query: { robotId: "robot-1" } }, page(zone)],
};

function roundTrip(schema, value) {
    const parsed = schema.parse(value);
    assert.deepEqual(schema.parse(JSON.parse(JSON.stringify(parsed))), parsed);
    return parsed;
}
const accepts = (schema, value) => schema.safeParse(value).success;

test("the diagnostics routes are part of the Studio routes", () => {
    assert.deepEqual(Object.keys(DIAGNOSTICS_REST_ROUTES), Object.keys(fixtures));
    for (const [name, [route, request, response]] of Object.entries(fixtures)) {
        const { method, path } = STUDIO_REST_ROUTES[name];
        assert.equal(`${method} ${path}`, route);
        roundTrip(STUDIO_REST_ROUTES[name].request, request);
        assert.deepEqual(roundTrip(STUDIO_REST_ROUTES[name].response, response), response);
        assert.ok(!accepts(STUDIO_REST_ROUTES[name].request, { ...request, unexpected: 1 }));
    }
});

test("a session on its own tells its topics", () => {
    const session = {
        id: "ses-1",
        robotId: "robot-1",
        schemaVersion: 1,
        state: "RUNNING",
        startedAtUnixNs: from,
        endedAtUnixNs: null,
        lastError: null,
        loss: { nativeDropped: 0, nativeRejected: 0, writerDropped: 0 },
    };
    const qos = { reliability: "reliable", durability: "volatile", depth: 10 };
    const topic = {
        id: "top-1",
        name: "/odom",
        messageType: "nav_msgs/msg/Odometry",
        qos,
        unit: null,
    };
    const { getSession, listSessions } = STUDIO_REST_ROUTES;
    roundTrip(getSession.response, { ...session, topics: [topic] });
    assert.ok(!accepts(getSession.response, session));
    roundTrip(listSessions.response, page(session));
});

test("trust has a score unless it is unknown", () => {
    const trust = {
        score: 0.9,
        level: "OK",
        evidenceTags: [],
        scanMatchResidualM: 0.02,
        summary: "The scan fits the map",
    };
    const unknown = { ...trust, level: "UNKNOWN", score: null, evidenceTags: ["NO_MAP"] };
    roundTrip(LocalizationTrustSchema, trust);
    roundTrip(LocalizationTrustSchema, { ...unknown, scanMatchResidualM: null });
    for (const wrong of [
        { ...trust, score: null },
        { ...unknown, score: 0 },
        { ...trust, score: 1.1 },
        { ...trust, evidenceTags: ["POSE_JUMP", "POSE_JUMP"] },
        { ...trust, evidenceTags: ["fit=0.9"] },
    ]) {
        assert.ok(!accepts(LocalizationTrustSchema, wrong), JSON.stringify(wrong));
    }
});

test("a patch changes something and says what it starts from", () => {
    roundTrip(ParameterPatchSchema, { ...patch, currentValue: [0.5, 0, 2], recommendedValue: [1] });
    assert.ok(!accepts(ParameterPatchSchema, { ...patch, recommendedValue: 3 }));
    const { basis: _basis, ...unfounded } = patch;
    assert.ok(!accepts(ParameterPatchSchema, unfounded));
});

test("the status of a map follows from its checks and defects", () => {
    const { response } = STUDIO_REST_ROUTES.getSlamMapReport;
    const clean = { ...slamReport, status: "OK", defects: [], parameterPatches: [] };
    roundTrip(response, clean);
    const nothing = { ...clean, status: "NO_DATA", checks: unchecked, scanMatch: null };
    roundTrip(response, { ...nothing, sessionId: null, recordingId: null, observedRange: null });
    for (const wrong of [
        { ...slamReport, status: "OK" },
        { ...clean, status: "NO_DATA" },
        { ...nothing, status: "OK" },
        { ...slamReport, checks: [unchecked[0], ...checked.slice(1)] },
        { ...slamReport, checks: checked.slice(1) },
        { ...slamReport, checks: [checked[1], ...checked.slice(1)] },
        { ...slamReport, defects: [defect, defect] },
        { ...slamReport, defects: [{ ...defect, kind: "SCRATCH" }] },
    ]) {
        assert.ok(!accepts(response, wrong));
    }
    const { request } = STUDIO_REST_ROUTES.analyzeSlamMap;
    assert.ok(!accepts(request, { body: { mapAssetId: "m", recordingId: "r" } }));
});

test("a cause is only named when the analysis is conclusive", () => {
    const { response } = STUDIO_REST_ROUTES.getAbortReport;
    const open = { ...abortReport, status: "INCONCLUSIVE", rootCause: null, confidence: null };
    roundTrip(response, open);
    roundTrip(response, { ...open, status: "NO_DATA", candidates: [], location: null });
    for (const wrong of [
        { ...abortReport, rootCause: null },
        { ...abortReport, confidence: null },
        { ...abortReport, rootCause: "SENSOR_TF_FAULT" },
        { ...open, rootCause: "LOCALIZATION_DRIFT" },
        { ...open, status: "NO_DATA" },
        { ...open, candidates: [] },
        { ...open, candidates: candidates.toReversed() },
        { ...open, candidates: [candidates[0], ...candidates.slice(0, 4)] },
    ]) {
        assert.ok(!accepts(response, wrong));
    }
    assert.ok(!accepts(RiskZoneSchema, { ...zone, abortCount: 2 }));
    assert.ok(!accepts(RiskZoneSchema, { ...zone, reportIds: [], abortCount: 0 }));
});

test("round-trips what the server sends to the AI engine", () => {
    const pose = { x: 0, y: 0, yaw: 0 };
    const slam = {
        map: {
            resolutionM: 0.05,
            origin: pose,
            negate: false,
            occupiedThreshold: 0.65,
            freeThreshold: 0.25,
            imageZlibBase64: "eJwDAAAAAAE=",
        },
        scans: [
            {
                recordedAtS: 1,
                sensor: pose,
                angleMinRad: 0,
                angleIncrementRad: 0.1,
                rangesM: [1, null],
            },
        ],
        missing: [],
        parameters: [{ nodeName: "/slam_toolbox", values: { resolution: 0.05 } }],
    };
    roundTrip(AI_HTTP_ROUTES.analyzeSlamMap.request, { body: slam });
    roundTrip(AI_HTTP_ROUTES.analyzeSlamMap.response, slamAnalysis);
    assert.ok(!accepts(AiSlamMapRequestSchema, { ...slam, sessionId: "ses-1" }));
    const costmap = {
        offsetS: -0.1,
        resolutionM: 0.05,
        origin: pose,
        robot: pose,
        width: 2,
        height: 1,
        cells: [-1, 100],
    };
    const abort = {
        reportId: "abr-1",
        window: { fromS: -20, toS: 5 },
        streams: [{ kind: "scan", name: "/scan", sampleCount: 5, typicalGapS: 0.1, maxGapS: 0.1 }],
        odometry: [{ ...pose, offsetS: -1, linearMps: 0.2, angularRps: 0 }],
        command: [{ offsetS: -1, linearMps: 0.2, angularRps: 0 }],
        localization: [{ ...pose, offsetS: -1 }],
        scans: [{ offsetS: -1, validRatio: 0.9, nearestM: null }],
        costmap,
        missing: [],
        parameters: [],
        history: [{ reportId: "abr-0", x: 0, y: 0, rootCause: null, uncertaintyM: 0 }],
    };
    roundTrip(AI_HTTP_ROUTES.analyzeAbort.request, { body: abort });
    const { response } = AI_HTTP_ROUTES.analyzeAbort;
    roundTrip(response, { analysis: abortAnalysis, riskZones: [cluster] });
    roundTrip(response, { analysis: abortAnalysis, riskZones: null });
    for (const wrong of [
        { ...abort, window: { fromS: 1, toS: 5 } },
        { ...abort, costmap: { ...costmap, cells: [0] } },
        { ...abort, bundleId: "box-1" },
    ]) {
        assert.ok(!accepts(AiAbortRequestSchema, wrong));
    }
});
