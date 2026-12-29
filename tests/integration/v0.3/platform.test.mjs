import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { REPLAY_WS_PATH, ReplayServerMessageSchema } from "@rais/contracts";
import { FIXTURES, ROOT, request, rig, startAi, until } from "./support.mjs";

const domainId = Number(process.env.RAIS_TEST_DOMAIN_ID ?? 153);
assert.ok(Number.isInteger(domainId) && domainId >= 0 && domainId <= 232);
const rosEnv = {
    ...process.env,
    ROS_DOMAIN_ID: String(domainId),
    ROS_AUTOMATIC_DISCOVERY_RANGE: "LOCALHOST",
    ROS_STATIC_PEERS: "",
    FORCE_COLOR: "0",
    NO_COLOR: "1",
};
const fixturePython = join(FIXTURES, "ros_replay.py");
const robotId = "studio-fixture";

async function startPlatform(resources) {
    const dataDir = join(resources.directory, "data");
    const stagingDir = join(resources.directory, "staging");
    mkdirSync(stagingDir, { recursive: true });
    const ai = await startAi(resources, stagingDir);
    const configPath = join(resources.directory, "server.json");
    writeFileSync(
        configPath,
        JSON.stringify({
            host: "127.0.0.1",
            port: 0,
            dataDir,
            ai: { url: ai, stagingDir },
            features: [
                join(ROOT, "packages/features/amr/manifest.json"),
                join(ROOT, "packages/features/vehicle-ackermann/manifest.json"),
            ],
            robots: [
                {
                    id: robotId,
                    displayName: "Studio Fixture",
                    connection: {
                        id: "studio-e2e",
                        domainId,
                        odometry: { topic: "/odom", sourceClock: "system" },
                        recordTopics: ["/tf", "/tf_static"].map((name) => ({
                            name,
                            messageType: "tf2_msgs/msg/TFMessage",
                        })),
                    },
                },
            ],
        }),
    );
    const main = process.env.RAIS_TEST_SERVER_MAIN ?? join(ROOT, "apps/server/dist/main.js");
    const server = resources.launch(process.execPath, [main], {
        env: {
            ...rosEnv,
            RAIS_CONFIG: configPath,
            RAIS_HOST: "127.0.0.1",
            RAIS_PORT: "0",
            RAIS_DATA_DIR: dataDir,
            RAIS_AI_URL: ai,
            RAIS_AI_STAGING_DIR: stagingDir,
        },
    });
    const url = await server.ready(
        (out) => /Listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(out)?.[1],
        "NestJS Studio API",
    );
    return { url, dataDir };
}

async function verifyStudioBundle(resources, url) {
    const page = await fetch(url);
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-type"), /text\/html/);
    const script = /<script\b[^>]*\bsrc="([^"]+)"/i.exec(await page.text())?.[1];
    assert.ok(script, "the built Studio HTML must reference a JS bundle");
    const bundle = await fetch(new URL(script, url));
    assert.equal(bundle.status, 200);
    assert.match(bundle.headers.get("content-type"), /javascript/);
    assert.ok((await bundle.arrayBuffer()).byteLength > 0);
    const chromium = process.env.RAIS_TEST_CHROMIUM;
    if (chromium) {
        const browser = resources.launch(chromium, [
            "--headless",
            "--disable-dev-shm-usage",
            "--no-first-run",
            "--dump-dom",
            "--virtual-time-budget=7000",
            `--user-data-dir=${join(resources.directory, "chromium")}`,
            url,
        ]);
        await browser.eof();
        assert.match(browser.stdout(), /<h1>RAIS Studio<\/h1>/);
        assert.match(browser.stdout(), /<option\b[^>]*value="studio-fixture"[^>]*>Studio Fixture/);
    }
}

async function upload(url, kind, name, mediaType) {
    const file = readFileSync(join(FIXTURES, name));
    const body = new FormData();
    body.set("kind", kind);
    body.set("file", new Blob([file], { type: mediaType }), name);
    return request(url, "uploadAsset", { body });
}

async function download(url, asset) {
    return Buffer.from(await request(url, "getAssetContent", { params: { assetId: asset.id } }));
}

function jsonLines(output) {
    return output
        .trim()
        .split("\n")
        .filter((line) => line.startsWith("{") && line.endsWith("}"))
        .map((line) => JSON.parse(line));
}

async function verifyStudioFeed(url, sessionId, bag) {
    const { ReplayFeed } = await import("../../../apps/web/src/feeds/replay-feed.ts");
    const { nsToMs } = await import("../../../apps/web/src/data/time.ts");
    const fetch = globalThis.fetch;
    const location = Object.getOwnPropertyDescriptor(globalThis, "location");
    const feed = new ReplayFeed();
    Object.defineProperty(globalThis, "location", { configurable: true, value: new URL(url) });
    globalThis.fetch = (input, options) =>
        fetch(typeof input === "string" ? new URL(input, url) : input, options);
    try {
        await feed.open(sessionId, bag, null);
        await until("Studio ReplayFeed to connect", () => {
            assert.notEqual(feed.status, "failed", feed.lastError ?? "");
            return feed.status === "ready";
        });
        await feed.control({ action: "play" });
        await until(
            "Studio ReplayFeed to receive Odometry and TF",
            () => feed.store.pose && feed.tf.has("lidar_link"),
        );
        await feed.control({ action: "pause" });
        const position = feed.playback.positionUnixNs;
        await feed.seek(nsToMs(position));
        await until(
            "Studio ReplayFeed to rebuild TF after seek",
            () => feed.playback.epoch === 1 && feed.tf.relative("base_link", "lidar_link"),
        );
        assert.equal(feed.lastError, null);
    } finally {
        feed.close();
        globalThis.fetch = fetch;
        if (location) Object.defineProperty(globalThis, "location", location);
        else delete globalThis.location;
    }
}

test(
    "NestJS persists URDF diagnostics and publishes a real STEP conversion as a Studio asset",
    { timeout: 90_000 },
    async (t) => {
        const resources = rig(t);
        const { url } = await startPlatform(resources);
        if (process.env.RAIS_WEB_DIR) await verifyStudioBundle(resources, url);
        for (const [kind, name, mediaType] of [
            ["slam_map_yaml", "map.yaml", "application/yaml"],
            ["slam_map_image", "map.pgm", "image/x-portable-graymap"],
            ["gazebo_sdf", "world.sdf", "application/xml"],
            ["gltf", "plate.glb", "model/gltf-binary"],
        ]) {
            const asset = await upload(url, kind, name, mediaType);
            assert.deepEqual(await download(url, asset), readFileSync(join(FIXTURES, name)));
            assert.equal(
                (await request(url, "getAsset", { params: { assetId: asset.id } })).kind,
                kind,
            );
        }

        const bad = await upload(url, "urdf", "robot-invalid.urdf", "application/xml");
        const diagnostic = await request(url, "validateUrdfTf", { body: { urdfAssetId: bad.id } });
        assert.equal(diagnostic.status, "FAIL");
        assert.ok(diagnostic.issues.some(({ code }) => code === "URDF_CYCLE"));
        assert.deepEqual(
            await request(url, "getUrdfTfReport", { params: { reportId: diagnostic.id } }),
            diagnostic,
        );
        const reports = await request(url, "listUrdfTfReports", {
            query: { urdfAssetId: bad.id, status: "FAIL" },
        });
        assert.deepEqual(reports.items, [diagnostic]);

        const robot = await upload(url, "urdf", "robot.urdf", "application/xml");
        const verifyFeature = (featureId) =>
            request(url, "validateUrdfTf", { body: { urdfAssetId: robot.id, featureId } });
        assert.equal((await verifyFeature("amr")).status, "PASS");
        const wrongDrive = await verifyFeature("vehicle-ackermann");
        assert.equal(wrongDrive.status, "FAIL");
        assert.ok(wrongDrive.issues.some(({ code }) => code === "KINEMATICS_WHEEL_JOINTS"));

        const source = await upload(url, "step", "plate.step", "application/step");
        const job = await request(url, "convertAssetToGltf", { params: { assetId: source.id } });
        assert.equal(job.inputRef, source.id);
        const finished = await until(
            "STEP conversion result",
            async () => {
                const current = await request(url, "getJob", { params: { jobId: job.id } });
                return !["QUEUED", "RUNNING"].includes(current.state) && current;
            },
            70_000,
        );
        assert.equal(finished.state, "SUCCEEDED", finished.lastError ?? "");
        assert.ok(finished.outputAssetId);
        const gltf = await request(url, "getAsset", {
            params: { assetId: finished.outputAssetId },
        });
        assert.deepEqual([gltf.kind, gltf.sourceAssetId], ["gltf", source.id]);
        const json = JSON.parse(await download(url, gltf));
        assert.equal(json.asset.version, "2.0");
        assert.ok(json.accessors[1].count > 36);
        assert.equal(
            (
                await request(url, "listAssets", {
                    query: { kind: "gltf", sourceAssetId: source.id },
                })
            ).items[0].id,
            gltf.id,
        );
    },
);

test(
    "reads an actual MCAP, validates recorded TF, and publishes nothing into the ROS domain during Replay",
    { timeout: 120_000 },
    async (t) => {
        const resources = rig(t);
        const { url, dataDir } = await startPlatform(resources);
        const robot = await upload(url, "urdf", "robot.urdf", "application/xml");
        const session = await request(url, "createSession", {
            body: { robotId },
            headers: { "idempotency-key": crypto.randomUUID() },
        });
        const params = { sessionId: session.id };
        const publisher = resources.launch("python3", [fixturePython, "publish"], { env: rosEnv });
        await publisher.ready((out) => jsonLines(out).find(({ ready }) => ready), "ROS publisher");
        const recording = await until("active recorder", async () => {
            const { items } = await request(url, "listSessionRecordings", { params });
            return items.find(({ state }) => state === "RECORDING");
        });
        const log = join(dataDir, "recordings", "logs", `${recording.id}.log`);
        await until(
            "recorder subscriptions to Odometry and both TF topics",
            () => {
                let lines;
                try {
                    lines = readFileSync(log, "utf8");
                } catch (error) {
                    if (error.code !== "ENOENT") throw error;
                    return false;
                }
                return ["/odom", "/tf", "/tf_static"].every((topic) =>
                    lines.includes(`Subscribed to topic '${topic}'`),
                );
            },
            40_000,
        );
        const liveProbe = resources.launch("python3", [fixturePython, "observe_live"], {
            env: rosEnv,
        });
        const liveBaseline = await liveProbe.ready(
            (out) => jsonLines(out).find(({ ready }) => ready),
            "positive control for the ROS observer",
        );
        assert.ok(liveBaseline.counts["/odom"] > 0 && liveBaseline.counts["/tf"] > 0);
        assert.ok(liveBaseline.watchedPublishers.some(([topic]) => topic === "/odom"));
        await liveProbe.eof();
        assert.equal((await request(url, "stopSession", { params })).state, "STOPPED");
        await publisher.eof();

        const observer = resources.launch("python3", [fixturePython, "observe"], { env: rosEnv });
        const baseline = await observer.ready(
            (out) => jsonLines(out).find(({ ready }) => ready),
            "isolated ROS graph baseline",
        );
        assert.deepEqual(
            baseline.watchedPublishers,
            [],
            "recording publishers must be gone before replay starts",
        );
        assert.deepEqual(baseline.counts, { "/odom": 0, "/tf": 0, "/tf_static": 0 });

        const info = await request(url, "getReplayInfo", { params });
        const bag = info.recordings.find(({ recordingId }) => recordingId === recording.id);
        assert.ok(bag?.range && bag.messageCount > 0 && BigInt(bag.durationNs) > 0n);
        assert.ok(
            bag.topics.some(({ name, messageCount }) => name === "/tf_static" && messageCount > 0),
        );
        const query = { recordingId: recording.id, ...bag.range };
        const page = await request(url, "listReplayFrames", {
            params,
            query: { ...query, limit: "5" },
        });
        assert.ok(page.nextCursor);
        const next = await request(url, "listReplayFrames", {
            params,
            query: { ...query, limit: "5", cursor: page.nextCursor },
        });
        assert.equal(
            next.items.some((frame) => page.items.some(({ id }) => id === frame.id)),
            false,
        );
        const odom = await request(url, "listReplayFrames", {
            params,
            query: { ...query, kind: "odometry", limit: "5" },
        });
        assert.equal(odom.items.length, 5);
        assert.ok(odom.items.every((frame) => frame.position.x > 0));
        const report = await request(url, "validateUrdfTf", {
            body: { urdfAssetId: robot.id, sessionId: session.id, featureId: "amr" },
        });
        if (report.status === "PASS") {
            assert.deepEqual(report.issues, []);
        } else {
            // DDS can deliver an older sample when the recorder first matches a publisher.
            assert.equal(report.status, "WARN", JSON.stringify(report.issues));
            assert.ok(report.issues.length > 0);
            for (const issue of report.issues) {
                assert.equal(issue.code, "TF_LATENCY_EXCEEDED", JSON.stringify(issue));
                assert.ok(issue.evidence.p95Ms <= 100 && issue.evidence.maxMs > 200);
            }
        }

        const run = await request(url, "createReplayRun", {
            params,
            body: { recordingId: recording.id },
        });
        assert.equal(run.state, "PAUSED");
        const control = (action) =>
            request(url, "controlReplay", { params: { replayId: run.id }, body: action });
        const socket = new WebSocket(url.replace("http:", "ws:") + REPLAY_WS_PATH);
        const messages = [];
        let socketFailure;
        let closed;
        socket.addEventListener("close", ({ code }) => {
            closed = code;
        });
        socket.addEventListener("error", () => {
            socketFailure ??= new Error("Replay WebSocket failed");
        });
        socket.addEventListener("message", ({ data }) => {
            try {
                messages.push(ReplayServerMessageSchema.parse(JSON.parse(data)));
            } catch (error) {
                socketFailure ??= error;
            }
        });
        t.after(() => socket.close());
        function findMessage(description, predicate) {
            return until(description, () => {
                if (socketFailure) throw socketFailure;
                return messages.find(predicate);
            });
        }
        await until("Replay WebSocket connection", () => socket.readyState === WebSocket.OPEN);
        socket.send(
            JSON.stringify({
                schemaVersion: 1,
                type: "replay.subscribe",
                requestId: "e2e",
                replayId: run.id,
            }),
        );
        await findMessage("Replay ready", (message) => message.type === "replay.ready");
        assert.equal((await control({ action: "play" })).state, "PLAYING");
        await findMessage("a live Replay frame", (message) => message.type === "replay.frame");
        assert.equal((await control({ action: "pause" })).state, "PAUSED");
        const seek = await control({ action: "seek", unixNs: bag.range.from });
        assert.equal(seek.epoch, 1);
        assert.equal((await control({ action: "speed", speed: 2 })).speed, 2);
        await control({ action: "play" });
        const later = await findMessage(
            "a frame in the new Replay epoch",
            (message) => message.type === "replay.frame" && message.epoch === 1,
        );
        assert.ok(BigInt(later.frame.recordedAtUnixNs) >= BigInt(bag.range.from));
        assert.deepEqual(
            messages.map(({ streamSequence }) => streamSequence),
            messages.map((_, index) => index),
        );
        await findMessage(
            "Replay EOF",
            (message) => message.type === "replay.ended" && message.reason === "EOF",
        );
        await request(url, "deleteReplay", { params: { replayId: run.id } });
        assert.equal(await until("Replay WebSocket close", () => closed), 1000);
        const studioFeed = process.env.RAIS_TEST_STUDIO_FEED === "1";
        if (studioFeed) await verifyStudioFeed(url, session.id, bag);
        await observer.eof();
        const observed = jsonLines(observer.stdout()).at(-1);
        assert.deepEqual(observed.counts, { "/odom": 0, "/tf": 0, "/tf_static": 0 });
        assert.deepEqual(observed.newPublishers, []);
        t.diagnostic(
            JSON.stringify({
                rmw: process.env.RMW_IMPLEMENTATION,
                domainId,
                replayFrames: messages.filter(({ type }) => type === "replay.frame").length,
                recordedTfStatus: report.status,
                recordedTfIssues: report.issues,
                studioFeed,
                ...observed,
            }),
        );
    },
);
