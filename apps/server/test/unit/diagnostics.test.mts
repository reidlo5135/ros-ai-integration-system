import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import { inflateSync } from "node:zlib";
import type { AbortReport } from "@rais/contracts";
import type { ServerConfigInput } from "../../dist/config.js";
import { Database } from "../../dist/storage/database.js";
import { abortAnalysis, aiError, FakeAi, slamAnalysis, type Abort } from "../fixtures/fake-ai.mts";
import { fakeRecorder, fixture, ROBOT, startServer, until, type TestServer } from "../support.mts";

let ai: FakeAi;
let server: TestServer;
beforeEach(async () => {
    ai = new FakeAi();
    await ai.listen();
});
afterEach(async () => {
    await server.close();
    await ai.close();
});

async function start(input: ServerConfigInput = {}, reader = "ok"): Promise<void> {
    server = await startServer({
        recorder: { command: fakeRecorder("long") },
        replay: { readerCommand: [process.execPath, fixture("fake-reader.mjs"), reader] },
        blackbox: { controlTrigger: true, preWindowMs: 200, postWindowMs: 20 },
        ...input,
        ai: { url: ai.url, ...input.ai },
    });
}

const YAML = `image: maps/office.pgm
mode: trinary
resolution: 0.05
origin: [-1.5, 2.0, 0.5]
negate: 0
occupied_thresh: 0.65
free_thresh: 0.196
`;
const PGM = "P5\n2 2\n255\n\x00\x00\x00\x00";

/** A session with a recording and one abort. */
async function drive(options: { keepRunning?: boolean } = {}) {
    const session = await server.client.createSession();
    const { bundleId } = await abort(session.id);
    if (!options.keepRunning) await server.client.stopSession(session.id);
    return { session, bundleId };
}

async function abort(sessionId: string): Promise<{ bundleId: string }> {
    const sdk = server.sdks.at(-1)!;
    sdk.emit({ position: { x: 3, y: 4, z: 0 } });
    const response = await fetch(`${server.url}/internal/v1/sessions/${sessionId}/nav2-abort`, {
        method: "POST",
    });
    const { bundleIds } = (await response.json()) as { bundleIds: string[] };
    return { bundleId: bundleIds[0]! };
}

async function captured(bundleId: string): Promise<void> {
    await until("the bundle", async () => {
        const bundle = await server.client.call("getBlackbox", { params: { bundleId } });
        return bundle.state !== "CAPTURING";
    });
}

const analyzeAbort = (bundleId: string): Promise<AbortReport> =>
    server.client.call("analyzeAbort", { body: { bundleId } });
const analyzeMap = (body: object) => server.client.raw("analyzeSlamMap", { body });

test("a session lists its topics, but only where one session is asked for", async () => {
    await start();
    const { client } = server;
    const { session } = await drive();
    const detail = await client.call("getSession", { params: { sessionId: session.id } });
    assert.deepEqual(
        detail.topics.map(({ name, messageType }) => [name, messageType]),
        [["/odom", "nav_msgs/msg/Odometry"]],
    );
    assert.equal(detail.topics[0]!.id, await client.topicId(session.id, server.app.get(Database)));
    assert.ok(
        !("topics" in session) && !("topics" in (await client.call("listSessions")).items[0]!),
    );
});

describe("SLAM maps", () => {
    test("are analyzed without a recording", async () => {
        await start();
        const { client } = server;
        const map = await client.upload("slam_map_yaml", "office.yaml", YAML);
        await client.upload("slam_map_image", "office.pgm", "older");
        const image = await client.upload("slam_map_image", "office.pgm", PGM);
        await client.upload("slam_map_image", "other.pgm", PGM);
        const report = await client.call("analyzeSlamMap", { body: { mapAssetId: map.id } });
        assert.deepEqual(
            [report.mapAssetId, report.imageAssetId, report.sessionId, report.observedRange],
            [map.id, image.id, null, null],
        );
        const { map: sent, scans, missing } = ai.requests[0]!.body;
        const { imageZlibBase64, ...rest } = sent;
        assert.equal(inflateSync(Buffer.from(imageZlibBase64, "base64")).toString("latin1"), PGM);
        assert.deepEqual(rest, {
            resolutionM: 0.05,
            origin: { x: -1.5, y: 2, yaw: 0.5 },
            negate: false,
            occupiedThreshold: 0.65,
            freeThreshold: 0.196,
        });
        assert.deepEqual([scans, missing.length], [[], 1]);
        const params = { reportId: report.id };
        assert.deepEqual(await client.call("getSlamMapReport", { params }), report);
        const { items } = await client.call("listSlamMapReports", {
            query: { mapAssetId: map.id, status: "OK" },
        });
        assert.deepEqual(items, [report]);
        const none = await client.call("listSlamMapReports", { query: { status: "NO_DATA" } });
        assert.deepEqual(none.items, []);
        assert.equal(
            (await client.raw("getSlamMapReport", { params: { reportId: "x" } })).status,
            404,
        );

        // A report stays when its map is deleted.
        await client.call("deleteAsset", { params: { assetId: map.id } });
        assert.deepEqual(await client.call("getSlamMapReport", { params }), report);
    });

    test("are compared with the scans of a session", async () => {
        await start();
        const { client } = server;
        const map = await client.upload("slam_map_yaml", "office.yaml", YAML);
        await client.upload("slam_map_image", "office.pgm", PGM);
        const running = await drive({ keepRunning: true });
        const body = { mapAssetId: map.id, sessionId: running.session.id };
        assert.equal((await analyzeMap(body)).status, 409, "the recording is not finished");
        await client.stopSession(running.session.id);
        server.app.get(Database).write(() =>
            server.app.get(Database).run(
                "UPDATE abort_blackbox_bundles SET parameter_snapshots = ?",
                JSON.stringify(
                    ["/robot/amcl", "/planner_server"].map((nodeName) => ({
                        nodeName,
                        capturedAtUnixNs: "1",
                        values: { alpha1: 0.4 },
                    })),
                ),
            ),
        );
        const report = await client.call("analyzeSlamMap", { body });
        assert.ok(report.recordingId && report.observedRange);
        assert.equal(
            BigInt(report.observedRange.to) - BigInt(report.observedRange.from),
            1990000001n,
        );
        const { body: sent } = ai.requests[0]!;
        assert.equal(sent.scans.length, 1);
        assert.deepEqual(sent.parameters, [{ nodeName: "/robot/amcl", values: { alpha1: 0.4 } }]);
        assert.deepEqual(JSON.parse(sent.missing[0]), {
            op: "scans",
            scanTopic: null,
            maxScans: 400,
            maxBeams: 360,
        });
        const query = { sessionId: running.session.id };
        assert.deepEqual((await client.call("listSlamMapReports", { query })).items, [report]);
    });

    test("have to be complete", async () => {
        await start();
        const { client } = server;
        const map = await client.upload("slam_map_yaml", "office.yaml", YAML);
        const image = await client.upload("slam_map_image", "elsewhere.pgm", PGM);
        const missing = await analyzeMap({ mapAssetId: map.id });
        assert.deepEqual([missing.status, /office\.pgm/.test(missing.body.message)], [400, true]);
        const named = await analyzeMap({ mapAssetId: map.id, imageAssetId: image.id });
        assert.equal(named.status, 201);
        const broken = await client.upload("slam_map_yaml", "a.yaml", "resolution: -1");
        for (const [body, status] of [
            [{ mapAssetId: image.id }, 400],
            [{ mapAssetId: map.id, imageAssetId: map.id }, 400],
            [{ mapAssetId: broken.id }, 400],
            [{ mapAssetId: "ast-none" }, 404],
            [{ mapAssetId: map.id, sessionId: "ses-none" }, 404],
            [{ mapAssetId: map.id, recordingId: "rec-1" }, 400],
        ] as const) {
            assert.equal((await analyzeMap(body)).status, status, JSON.stringify(body));
        }
        assert.equal(ai.requests.length, 1);
    });

    test("failures of the engine and of the reader leave no report", async () => {
        await start({}, "crash");
        const { client } = server;
        const map = await client.upload("slam_map_yaml", "office.yaml", YAML);
        await client.upload("slam_map_image", "office.pgm", PGM);
        const codes = [];
        for (const answer of [
            aiError(400, "INVALID_ARGUMENT", "The map image is damaged"),
            aiError(500, "INTERNAL_ERROR", "Oops"),
            { status: 200, body: slamAnalysis({ status: "DEFECTS_FOUND" }) },
        ]) {
            ai.slamMap = () => answer;
            const { status, body } = await analyzeMap({ mapAssetId: map.id });
            codes.push([status, body.code]);
        }
        assert.deepEqual(codes, [
            [400, "INVALID_ARGUMENT"],
            [503, "UNAVAILABLE"],
            [503, "UNAVAILABLE"],
        ]);
        assert.deepEqual((await client.call("listSlamMapReports")).items, []);
    });
});

describe("Nav2 aborts", () => {
    const at = (x: number, y = 0) => ({ x, y, yaw: 0, frameId: "map", uncertaintyM: 0.1 });

    /** An engine that puts every abort into one zone. */
    function oneZone(place: () => ReturnType<typeof at>) {
        ai.abort = ({ reportId, history }: Abort) => {
            const location = place();
            const reportIds = [...history.map((entry) => entry.reportId), reportId];
            const zone = {
                center: { x: location.x, y: location.y },
                radiusM: 1,
                riskScore: 0.5,
                abortCount: reportIds.length,
                dominantCause: "LOCALIZATION_DRIFT",
                causes: [{ cause: "LOCALIZATION_DRIFT", count: reportIds.length }],
                reportIds,
            };
            return {
                status: 200,
                body: { analysis: abortAnalysis({ location }), riskZones: [zone] },
            };
        };
    }

    test("are analyzed with the recording", async () => {
        await start({
            robots: [
                {
                    ...ROBOT,
                    connection: {
                        ...ROBOT.connection,
                        recordTopics: [
                            { name: "/cmd_vel", messageType: "geometry_msgs/msg/Twist" },
                        ],
                    },
                },
            ],
        });
        const { client } = server;
        const { session, bundleId } = await drive();
        const report = await analyzeAbort(bundleId);
        assert.deepEqual(
            [report.bundleId, report.sessionId, report.robotId, report.rootCause],
            [bundleId, session.id, ROBOT.id, "LOCALIZATION_DRIFT"],
        );
        assert.ok(report.recordingId);
        const { body } = ai.requests[0]!;
        const trigger = BigInt(report.occurredAtUnixNs);
        // The recording knows more than the 0.2 s that were asked for.
        assert.deepEqual(body.window, { fromS: -20, toS: 1 });
        assert.equal(BigInt(report.range.from), trigger - 20_000_000_000n);
        assert.deepEqual(JSON.parse(body.missing[0]), {
            op: "window",
            ...report.range,
            trigger: String(trigger),
            odometryTopic: "/odom",
            scanTopic: null,
            costmapTopic: null,
        });
        assert.deepEqual([body.history, body.odometry.length], [[], 1]);
        const params = { reportId: report.id };
        assert.deepEqual(await client.call("getAbortReport", { params }), report);
        assert.equal(
            (await client.raw("getAbortReport", { params: { reportId: "x" } })).status,
            404,
        );
        for (const [query, count] of [
            [{ bundleId }, 1],
            [{ sessionId: session.id, rootCause: "LOCALIZATION_DRIFT" }, 1],
            [{ rootCause: "SENSOR_TF_FAULT" }, 0],
            [{ status: "NO_DATA" }, 0],
        ] as const) {
            assert.equal((await client.call("listAbortReports", { query })).items.length, count);
        }
        assert.deepEqual((await client.call("listRiskZones")).items, [], "no place, no zone");
    });

    test("of a running session have only the odometry of the bundle", async () => {
        await start();
        const { bundleId } = await drive({ keepRunning: true });
        const early = await server.client.raw("analyzeAbort", { body: { bundleId } });
        assert.equal(early.status, 409, "still capturing");
        await captured(bundleId);
        const report = await analyzeAbort(bundleId);
        assert.equal(report.recordingId, null);
        const { body } = ai.requests[0]! as { body: Abort };
        const [sample] = body.odometry;
        assert.deepEqual(
            [sample!.x, sample!.y, sample!.yaw, sample!.linearMps, sample!.angularRps],
            [3, 4, 0, 0.5, 0.1],
        );
        assert.ok(Math.abs(sample!.offsetS) < 1);
        assert.equal(body.streams[0]!.sampleCount, 1);
        assert.match(body.missing[0]!, /finished recording/);
    });

    test("make risk zones that are replaced as a whole", async () => {
        await start();
        const { client } = server;
        let x = 1;
        oneZone(() => at(x));
        const { session, bundleId } = await drive({ keepRunning: true });
        await captured(bundleId);
        const first = await analyzeAbort(bundleId);
        const zones = async (query = {}) => (await client.call("listRiskZones", { query })).items;
        const [zone] = await zones();
        assert.deepEqual(
            [zone!.reportIds, zone!.robotId, zone!.frameId, zone!.center],
            [[first.id], ROBOT.id, "map", { x: 1, y: 0 }],
        );

        const next = await abort(session.id);
        await captured(next.bundleId);
        x = 1.5;
        const second = await analyzeAbort(next.bundleId);
        const [grown, ...others] = await zones({ robotId: ROBOT.id });
        assert.deepEqual([grown!.id, grown!.abortCount, others], [zone!.id, 2, []]);
        assert.deepEqual(
            [grown!.firstSeenAtUnixNs, grown!.lastSeenAtUnixNs],
            [first.occurredAtUnixNs, second.occurredAtUnixNs],
        );

        // A second look at the same abort is no second abort.
        const again = await analyzeAbort(bundleId);
        const [same] = await zones();
        assert.deepEqual(same!.reportIds, [second.id, again.id]);
        assert.deepEqual([same!.id, same!.firstSeenAtUnixNs], [zone!.id, first.occurredAtUnixNs]);
        assert.deepEqual(await zones({ dominantCause: "SENSOR_TF_FAULT" }), []);
        assert.deepEqual(await zones({ robotId: "robot-2" }), []);
    });

    test("one after the other, however many are asked for at once", async () => {
        await start();
        const { session, bundleId } = await drive({ keepRunning: true });
        const bundles = [bundleId];
        for (let i = 0; i < 3; ++i) bundles.push((await abort(session.id)).bundleId);
        for (const id of bundles) await captured(id);
        let running = 0;
        oneZone(() => at(0));
        const answer = ai.abort;
        ai.abort = async (body) => {
            running += 1;
            assert.equal(running, 1);
            await new Promise((resolve) => setTimeout(resolve, 20));
            running -= 1;
            return answer(body);
        };
        await Promise.all(bundles.map(analyzeAbort));
        const [zone] = (await server.client.call("listRiskZones")).items;
        assert.equal(zone!.abortCount, 4);
    });

    test("an engine that names unknown reports changes nothing", async () => {
        await start();
        oneZone(() => at(0));
        const { bundleId } = await drive({ keepRunning: true });
        await captured(bundleId);
        const answer = ai.abort;
        ai.abort = async (body) => {
            const result: any = await answer(body);
            result.body.riskZones[0].reportIds = ["abr-unknown"];
            return result;
        };
        const { status, body } = await server.client.raw("analyzeAbort", { body: { bundleId } });
        assert.deepEqual([status, body.code], [503, "UNAVAILABLE"]);
        assert.deepEqual((await server.client.call("listAbortReports")).items, []);
        assert.deepEqual((await server.client.call("listRiskZones")).items, []);
    });

    test("a reader that fails is reported, and does not stay", async () => {
        await start({}, "dead");
        const { bundleId } = await drive();
        const { status, body } = await server.client.raw("analyzeAbort", { body: { bundleId } });
        assert.deepEqual([status, body.code], [503, "UNAVAILABLE"]);
        const answer = await fetch(`${server.url}/internal/v1/diagnostics`);
        const metrics = (await answer.json()) as { replay: { readers: number } };
        assert.equal(metrics.replay.readers, 0);
    });

    test("a shutdown does not wait for the engine", async () => {
        await start();
        ai.abort = () => new Promise(() => {});
        const { bundleId } = await drive();
        const pending = server.client.raw("analyzeAbort", { body: { bundleId } }).catch(() => null);
        await until("the request", () => ai.requests.length === 1);
        const begin = performance.now();
        await server.close();
        assert.ok(performance.now() - begin < 3_000);
        const answer = await pending;
        assert.ok(answer === null || answer.status === 503);
    });
});

test("reports survive a restart", async () => {
    await start();
    const { bundleId } = await drive();
    const report = await analyzeAbort(bundleId);
    const { dataDir } = server.config;
    await server.app.close();
    server = await startServer({ dataDir, ai: { url: ai.url } });
    const params = { reportId: report.id };
    assert.deepEqual(await server.client.call("getAbortReport", { params }), report);
});
