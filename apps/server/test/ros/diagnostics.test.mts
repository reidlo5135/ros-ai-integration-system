// What is taken from real MCAP recordings, and the whole way from a robot over the real AI engine to
// a report. Run with "npm run test:ros".
import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { DEFAULT_READER_COMMAND, McapReader } from "../../dist/replay/mcap-reader.js";
import { fixture, temporaryDirectory, until } from "../support.mts";
import { domainId, env, startProcess } from "./server-process.mts";

const START = 1_798_509_660_178_979_331n;
const near = (actual: number, expected: number, by = 1e-6) =>
    assert.ok(Math.abs(actual - expected) <= by, `${actual} is not ${expected}`);

describe("bag_diagnostics.py", () => {
    const bag = join(temporaryDirectory(), "bag");
    execFileSync("python3", [fixture("make_diagnostic_bag.py"), bag, String(START)], { env });
    const reader = new McapReader(DEFAULT_READER_COMMAND, bag, 20_000);
    after(() => reader.close());
    const at = (s: number) => String(START + BigInt(Math.round(s * 1e9)));

    test("scans have the pose of the sensor in the map", async () => {
        const { scans, missing, from, to } = await reader.scans(null);
        assert.deepEqual([scans.length, missing, from, to], [40, [], at(0.1), at(9.9)]);
        const [first] = scans;
        // odom -> base_link is interpolated, and map -> odom is what had arrived.
        near(first!.sensor.x, 10);
        near(first!.sensor.y, 20 + 0.075 + 0.2);
        near(first!.sensor.yaw, Math.PI / 2);
        near(scans.at(-1)!.sensor.y, 20.5 + 9.875 + 0.2);
        near(scans.at(-1)!.recordedAtS, 9.8);
        // The laser hangs upside down.
        near(first!.angleMinRad, Math.PI / 2);
        near(first!.angleIncrementRad, -Math.PI / 4);
        assert.deepEqual(first!.rangesM, [1, 2, null, null, null]);
    });

    test("the window has everything around the abort", async () => {
        const window = await reader.window({
            from: at(0),
            to: at(10),
            trigger: at(9),
            odometryTopic: "/odom",
            scanTopic: "/not_recorded",
            costmapTopic: null,
        });
        assert.deepEqual(window.missing, []);
        const streams = Object.fromEntries(window.streams.map((entry) => [entry.name, entry]));
        assert.deepEqual(Object.keys(streams).sort(), [
            "/cmd_vel",
            "/local_costmap/costmap",
            "/odom",
            "/scan",
            "map -> odom",
            "odom -> base_link",
        ]);
        near(streams["/scan"]!.maxGapS!, 2.1);
        near(streams["/scan"]!.typicalGapS!, 0.2);
        near(streams["/odom"]!.maxGapS!, 0.05);
        assert.equal(window.odometry.length, 200);
        assert.deepEqual([window.odometry[0]!.linearMps, window.command[0]!.linearMps], [1, 1.1]);
        const jumped = window.localization.filter(({ y }) => y > 20.4);
        near(jumped[0]!.offsetS, -3);
        near(jumped[0]!.yaw, Math.PI / 2);
        assert.deepEqual(
            [window.scans[0]!.validRatio, Math.round(window.scans[0]!.nearestM! * 100)],
            [0.4, 102],
        );
        const { costmap } = window;
        assert.ok(costmap);
        near(costmap.offsetS, 0);
        near(costmap.robot.x, 9);
        assert.ok(costmap.width <= 42 && costmap.height === 40);
        const column = Math.floor((9.45 - costmap.origin.x) / costmap.resolutionM);
        assert.deepEqual(costmap.cells.slice(column - 1, column + 3), [0, 0, 100, 100]);
    });

    test("a topic that fell silent before the window has a gap as long as the window", async () => {
        const window = await reader.window({
            from: at(7),
            to: at(8.9),
            trigger: at(8.5),
            odometryTopic: "/odom",
            scanTopic: "/scan",
            costmapTopic: null,
        });
        const scan = window.streams.find(({ kind }) => kind === "scan");
        assert.deepEqual([scan!.sampleCount, scan!.maxGapS, scan!.typicalGapS], [0, 1.5, null]);
        assert.deepEqual(window.missing, ["laser scans"]);
    });
});

async function freePort(): Promise<number> {
    const probe = createServer();
    await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
    const { port } = probe.address() as AddressInfo;
    await new Promise((resolve) => probe.close(resolve));
    return port;
}

test("a robot that loses its place: from the recording to the cause and the defect", async (t) => {
    const children: ChildProcess[] = [];
    t.after(() => children.forEach((child) => child.kill("SIGKILL")));

    const port = await freePort();
    const services = fileURLToPath(new URL("../../../../services/ai", import.meta.url));
    const engine = spawn("python3", ["-m", "rais_ai", "--port", String(port)], {
        cwd: temporaryDirectory(),
        env: {
            ...env,
            PYTHONPATH: `${services}:${process.env.PYTHONPATH ?? ""}`,
            RAIS_AI_STAGING_DIR: temporaryDirectory(),
        },
        stdio: ["ignore", "ignore", "inherit"],
    });
    children.push(engine);
    const url = `http://127.0.0.1:${port}`;
    await until("the AI engine", () =>
        fetch(`${url}/health`).then(
            (r) => r.ok,
            () => false,
        ),
    );

    const maps = temporaryDirectory();
    const robot = spawn("python3", [fixture("diagnostic_robot.py"), maps], {
        env,
        stdio: ["pipe", "pipe", "inherit"],
    });
    children.push(robot);
    let output = "";
    robot.stdout.on("data", (data) => (output += data));
    await until("the robot", () => output.includes("ready"), 20_000);

    const dataDir = temporaryDirectory();
    const topics = {
        "/tf": "tf2_msgs/msg/TFMessage",
        "/tf_static": "tf2_msgs/msg/TFMessage",
        "/scan": "sensor_msgs/msg/LaserScan",
        "/cmd_vel": "geometry_msgs/msg/Twist",
        "/local_costmap/costmap": "nav_msgs/msg/OccupancyGrid",
    };
    const server = await startProcess(dataDir, {
        ai: { url },
        blackbox: { controlTrigger: true, preWindowMs: 5_000, postWindowMs: 1_000 },
        robots: [
            {
                id: "robot-1",
                displayName: "Robot 1",
                connection: {
                    id: "profile-1",
                    domainId,
                    odometry: { topic: "/odom", sourceClock: "system" },
                    recordTopics: Object.entries(topics).map(([name, messageType]) => ({
                        name,
                        messageType,
                    })),
                },
            },
        ],
    });
    children.push(server.child);
    const { client } = server;
    const session = await client.createSession();
    const logs = join(dataDir, "recordings", "logs");
    await until(
        "the recorder to subscribe",
        () =>
            readdirSync(logs).some((name) => {
                const log = readFileSync(join(logs, name), "utf8");
                return ["/odom", ...Object.keys(topics)].every((topic) =>
                    log.includes(`Subscribed to topic '${topic}'`),
                );
            }),
        30_000,
    );
    await sleep(5_000);
    robot.stdin.write("\n");
    await until("the jump", () => output.includes("jumped"));
    await sleep(2_500);
    const trigger = await fetch(`${server.url}/internal/v1/sessions/${session.id}/nav2-abort`, {
        method: "POST",
    });
    const { bundleIds } = (await trigger.json()) as { bundleIds: [string] };
    await sleep(1_500);
    await client.stopSession(session.id);

    const report = await client.call("analyzeAbort", { body: { bundleId: bundleIds[0] } });
    assert.equal(report.rootCause, "LOCALIZATION_DRIFT", JSON.stringify(report));
    assert.ok(report.recordingId);
    const jump = report.evidence.find(({ feature }) => feature === "localization-jump")!;
    near(jump.value, 0.6, 0.02);
    // On a circle of 1 m around (4, 4), but 0.6 m off
    const { x, y } = report.location!;
    near(Math.hypot(x - 4.6, y - 4), 1, 0.05);
    const [zone] = (await client.call("listRiskZones")).items;
    assert.deepEqual([zone!.reportIds, zone!.dominantCause], [[report.id], "LOCALIZATION_DRIFT"]);

    const yaml = await client.upload(
        "slam_map_yaml",
        "room.yaml",
        readFileSync(join(maps, "room.yaml")),
    );
    await client.upload("slam_map_image", "room.pgm", readFileSync(join(maps, "room.pgm")));
    const alone = await client.call("analyzeSlamMap", { body: { mapAssetId: yaml.id } });
    assert.equal(alone.status, "OK", JSON.stringify(alone.defects));
    const compared = await client.call("analyzeSlamMap", {
        body: { mapAssetId: yaml.id, sessionId: session.id },
    });
    // The recorder subscribes to one topic after the other, so scans can come before the first TF.
    for (const entry of compared.missing) {
        const [, lost] = /^pose in the frame map of (\d+) of \d+ scans$/.exec(entry) ?? [];
        assert.ok(Number(lost) <= 5, entry);
    }
    assert.deepEqual(
        compared.defects.map(({ kind }) => kind),
        ["DRIFT"],
        JSON.stringify(compared),
    );
    near(compared.defects[0]!.evidence.medianOffsetM as number, 0.6, 0.08);

    server.child.kill("SIGTERM");
    assert.deepEqual(await server.exit, { code: 0, signal: null }, server.output());
});
