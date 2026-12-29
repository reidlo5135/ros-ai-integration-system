// The whole way: a robot with faults, the recorder, @rais/server, services/ai, and what a client of
// the REST API then sees. The accuracy is measured by the other tests here; this one shows that nothing
// gets lost between the parts.
import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { ApiErrorSchema } from "@rais/contracts";
import { FIXTURES, publish, PYTHON, request, rig, ROOT, until } from "./support.mjs";

const domainId = Number(process.env.RAIS_TEST_DOMAIN_ID ?? 173);
assert.ok(Number.isInteger(domainId) && domainId >= 0 && domainId <= 232);
const env = {
    ...process.env,
    ROS_DOMAIN_ID: String(domainId),
    ROS_AUTOMATIC_DISCOVERY_RANGE: "LOCALHOST",
    ROS_STATIC_PEERS: "",
    PYTHONUNBUFFERED: "1",
};
const TOPICS = {
    "/tf": "tf2_msgs/msg/TFMessage",
    "/tf_static": "tf2_msgs/msg/TFMessage",
    "/scan": "sensor_msgs/msg/LaserScan",
    "/cmd_vel": "geometry_msgs/msg/Twist",
    "/local_costmap/costmap": "nav_msgs/msg/OccupancyGrid",
};
const LISTENING = /Listening on (http:\/\/127\.0\.0\.1:(\d+))/;

test(
    "faults of a robot reach the reports, the risk zones and the map diagnosis",
    { timeout: 240_000 },
    async (t) => {
        const resources = rig(t);
        const [maps, staging, dataDir] = ["maps", "staging", "data"].map((name) => {
            const directory = join(resources.directory, name);
            mkdirSync(directory);
            return directory;
        });
        const startEngine = async (port) => {
            const engine = resources.launch(
                PYTHON,
                ["-m", "rais_ai", "--port", String(port), "--staging-root", staging],
                { cwd: join(ROOT, "services/ai"), env },
            );
            const [, url, actual] = await engine.ready((out) => LISTENING.exec(out), "AI engine");
            return { engine, url, port: actual };
        };
        const ai = await startEngine(0);
        const config = join(resources.directory, "server.json");
        const robotId = "faulty";
        writeFileSync(
            config,
            JSON.stringify({
                host: "127.0.0.1",
                port: 0,
                dataDir,
                ai: { url: ai.url, stagingDir: staging },
                blackbox: { controlTrigger: true, preWindowMs: 5_000, postWindowMs: 1_000 },
                robots: [
                    {
                        id: robotId,
                        displayName: "Faulty robot",
                        connection: {
                            id: "faulty-profile",
                            domainId,
                            odometry: { topic: "/odom", sourceClock: "system" },
                            recordTopics: Object.entries(TOPICS).map(([name, messageType]) => ({
                                name,
                                messageType,
                            })),
                        },
                    },
                ],
            }),
        );
        const server = resources.launch(
            process.execPath,
            [join(ROOT, "apps/server/dist/main.js")],
            {
                env: { ...env, RAIS_CONFIG: config },
            },
        );
        const [, url] = await server.ready((out) => LISTENING.exec(out), "server");
        const robot = resources.launch("python3", [join(FIXTURES, "faulty_robot.py"), maps], {
            env,
        });
        await robot.ready((out) => out.includes("ready"), "robot");

        async function mode(name, seconds) {
            robot.child.stdin.write(`${name}\n`);
            await until(`mode ${name}`, () => robot.stdout().trimEnd().endsWith(name));
            await sleep(seconds * 1000);
        }
        async function record(drive) {
            const session = await request(url, "createSession", {
                body: { robotId },
                headers: { "idempotency-key": crypto.randomUUID() },
            });
            const params = { sessionId: session.id };
            const recording = await until("recording", async () =>
                (await request(url, "listSessionRecordings", { params })).items.find(
                    ({ state }) => state === "RECORDING",
                ),
            );
            const logs = join(dataDir, "recordings", "logs");
            await until(
                "the recorder to subscribe to every topic",
                () => {
                    if (!readdirSync(logs).includes(`${recording.id}.log`)) return false;
                    const log = readFileSync(join(logs, `${recording.id}.log`), "utf8");
                    return ["/odom", ...Object.keys(TOPICS)].every((topic) =>
                        log.includes(`Subscribed to topic '${topic}'`),
                    );
                },
                40_000,
            );
            const bundles = [];
            await drive(async (expected) => {
                const response = await fetch(
                    `${url}/internal/v1/sessions/${session.id}/nav2-abort`,
                    { method: "POST" },
                );
                const { bundleIds } = await response.json();
                assert.equal(bundleIds.length, 1);
                bundles.push({ bundleId: bundleIds[0], expected });
                await sleep(1_300); // until the time after the abort is captured
            });
            assert.equal((await request(url, "stopSession", { params })).state, "STOPPED");
            return { sessionId: session.id, bundles };
        }

        // Every fault lasts longer than the 6 s of motion that the engine looks at, and the one that
        // leaves a gap in the recording comes last.
        const faulty = await record(async (abort) => {
            await mode("cruise", 5);
            await abort(null);
            await mode("slip", 6);
            await abort("KINEMATICS_LIMIT");
            await mode("oscillate", 6);
            await abort("PLANNER_OSCILLATION");
            await mode("cruise", 5);
            await mode("tight", 1);
            await abort("COSTMAP_INFLATION");
            await mode("cruise", 1);
            await mode("silent", 2);
            await abort("SENSOR_TF_FAULT");
        });
        await mode("cruise", 0);
        const lost = await record(async (abort) => {
            await mode("cruise", 3);
            await mode("lost", 2);
            await abort("LOCALIZATION_DRIFT");
            await abort("LOCALIZATION_DRIFT");
        });

        const reports = [];
        for (const { bundleId, expected } of [...faulty.bundles, ...lost.bundles]) {
            const report = await request(url, "analyzeAbort", { body: { bundleId } });
            assert.equal(report.rootCause, expected, JSON.stringify(report));
            assert.equal(report.status, expected === null ? "INCONCLUSIVE" : "CLASSIFIED");
            assert.ok(report.recordingId && report.location, JSON.stringify(report.missing));
            assert.equal(
                report.parameterPatches.length > 0,
                expected !== null && expected !== "SENSOR_TF_FAULT",
            );
            reports.push(report);
            // The zones grow with every report, and no abort is lost or counted twice.
            const { items } = await request(url, "listRiskZones", { query: { robotId } });
            assert.deepEqual(
                items.flatMap(({ reportIds }) => reportIds).sort(),
                reports.map(({ id }) => id).sort(),
            );
            for (const { riskScore, abortCount } of items) {
                assert.ok(Math.abs(riskScore - (1 - Math.exp(-abortCount / 3))) < 1e-3);
            }
        }
        const zones = (await request(url, "listRiskZones", { query: { robotId } })).items;
        const lostIds = reports.slice(-2).map(({ id }) => id);
        assert.ok(
            zones.some(({ reportIds }) => lostIds.every((id) => reportIds.includes(id))),
            "Two aborts 0.5 m apart are one place",
        );
        // An abort that is analyzed again replaces its report in the zones.
        const again = await request(url, "analyzeAbort", {
            body: { bundleId: faulty.bundles[0].bundleId },
        });
        const { items: after } = await request(url, "listRiskZones", { query: { robotId } });
        const counted = after.flatMap(({ reportIds }) => reportIds);
        assert.equal(counted.length, reports.length);
        assert.ok(counted.includes(again.id) && !counted.includes(reports[0].id));

        async function upload(kind, name) {
            const body = new FormData();
            body.set("kind", kind);
            body.set("file", new File([readFileSync(join(maps, name))], name));
            return request(url, "uploadAsset", {
                body,
                headers: { "idempotency-key": crypto.randomUUID() },
            });
        }
        const found = {};
        for (const [name, sessionId, expected] of [
            ["room", faulty.sessionId, []],
            ["ghost", faulty.sessionId, ["GHOST_OBSTACLE"]],
            ["double", undefined, ["DOUBLE_WALL"]],
            ["skew", undefined, ["CORRIDOR_SKEW"]],
            ["room", lost.sessionId, ["DRIFT"]],
        ]) {
            await upload("slam_map_image", `${name}.pgm`);
            const { id: mapAssetId } = await upload("slam_map_yaml", `${name}.yaml`);
            const report = await request(url, "analyzeSlamMap", {
                body: { mapAssetId, ...(sessionId && { sessionId }) },
            });
            const kinds = [...new Set(report.defects.map(({ kind }) => kind))];
            assert.deepEqual(kinds, expected, `${name}: ${JSON.stringify(report)}`);
            assert.equal(report.parameterPatches.length > 0, expected.length > 0);
            const stored = await request(url, "getSlamMapReport", {
                params: { reportId: report.id },
            });
            assert.deepEqual(stored, report);
            found[`${name}${sessionId === lost.sessionId ? " of the lost robot" : ""}`] = kinds;
        }

        // Without the engine a request fails, and the next one after its return works.
        await ai.engine.close();
        const refused = await fetch(`${url}/api/v1/diagnostics/abort/analyze`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ bundleId: faulty.bundles[1].bundleId }),
        });
        assert.equal(refused.status, 503);
        assert.equal(ApiErrorSchema.parse(await refused.json()).code, "UNAVAILABLE");
        await startEngine(ai.port);
        const back = await request(url, "analyzeAbort", {
            body: { bundleId: faulty.bundles[1].bundleId },
        });
        assert.equal(back.rootCause, "KINEMATICS_LIMIT");

        publish(t, `platform-${process.env.RMW_IMPLEMENTATION ?? "default"}`, {
            domainId,
            aborts: reports.map(({ rootCause, confidence, summary }) => ({
                rootCause,
                confidence,
                summary,
            })),
            maps: found,
            zones: after.map(({ abortCount, riskScore }) => ({ abortCount, riskScore })),
        });
        await robot.eof();
        server.child.kill("SIGTERM");
        await until("the server to stop", () => server.child.exitCode !== null);
        assert.equal(server.child.exitCode, 0, server.output());
    },
);
