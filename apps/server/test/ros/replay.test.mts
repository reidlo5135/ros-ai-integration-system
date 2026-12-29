// Replays real MCAP recordings, and shows that nothing of a replay reaches the ROS domain.
// Run with "npm run test:ros".
import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import type { ReplayFrame } from "@rais/contracts";
import { DEFAULT_READER_COMMAND, McapReader } from "../../dist/replay/mcap-reader.js";
import { FakeAi } from "../fixtures/fake-ai.mts";
import { fixture, ReplayConnection, temporaryDirectory, until } from "../support.mts";
import { domainId, env, startProcess, type ServerProcess } from "./server-process.mts";

const START = 1_798_509_660_178_979_331n; // more digits than a number can hold

describe("mcap_reader.py", () => {
    const directory = temporaryDirectory();
    const bag = join(directory, "bag");
    execFileSync("python3", [fixture("make_bag.py"), bag, String(START)], { env });
    const reader = new McapReader(DEFAULT_READER_COMMAND, bag, 20_000);
    const at = (ns: number) => String(START + BigInt(ns));
    const read = async (query: object = {}) =>
        reader.frames({
            from: at(0),
            to: at(9_999),
            after: null,
            limit: 100,
            topics: null,
            ...query,
        });
    const keys = ({ frames }: Awaited<ReturnType<typeof read>>) =>
        frames.map(({ t, k, kind }) => [Number(BigInt(t) - START), k, kind]);

    test("numbers messages with the same time in the order of the file", async () => {
        const all = await read();
        const expected = [0, 1_000, 2_000].flatMap((t) => [
            [t, 0, "tf"],
            [t, 1, "odometry"],
            [t, 2, "tf"],
        ]);
        assert.deepEqual(keys(all), expected);
        assert.equal(all.done, true);
        // Page by page, backwards and with a filter the numbers are the same.
        const seen: unknown[] = [];
        let after: { t: string; k: number } | null = null;
        for (let done = false; !done;) {
            const page: Awaited<ReturnType<typeof read>> = await read({ after, limit: 2 });
            seen.push(...keys(page));
            const last = page.frames.at(-1)!;
            after = { t: last.t, k: last.k };
            done = page.done;
        }
        assert.deepEqual(seen, expected);
        assert.deepEqual(
            keys(await read({ topics: ["/odom"] })),
            expected.filter(([, , kind]) => kind === "odometry"),
        );
        assert.deepEqual(
            keys(await read({ from: at(1_000), to: at(2_000) })),
            expected.filter(([t]) => t === 1_000),
        );
        assert.deepEqual(await read({ topics: [] }), { frames: [], done: true });
    });

    test("gives numbers that are not finite as null, and leaves such transforms out", async () => {
        const { frames } = await read({ from: at(2_000) });
        const [first, odometry, second] = frames;
        assert.ok(odometry?.kind === "odometry");
        assert.deepEqual(odometry.position, { x: 2, y: null, z: null });
        const stamp = START + 2_000n;
        assert.deepEqual(odometry.sourceTime, {
            sec: Number(stamp / 1_000_000_000n),
            nanosec: Number(stamp % 1_000_000_000n),
        });
        assert.ok(first?.kind === "tf" && second?.kind === "tf");
        assert.deepEqual(
            first.transforms.map(({ childFrameId, translation }) => [childFrameId, translation.x]),
            [
                ["base_link", 2],
                ["sim", 0],
            ],
        );
        assert.deepEqual(second.transforms, []);
    });

    test("summarizes TF", async () => {
        const { capturedAt, transforms, latency } = await reader.tf();
        assert.equal(capturedAt, at(2_000));
        assert.deepEqual(
            transforms.map(({ childFrameId, translation }) => [childFrameId, translation.x]),
            [
                ["base_link", 2],
                ["sim", 0],
            ],
        );
        // "sim" has stamps of another clock.
        assert.deepEqual(latency, [
            {
                parentFrameId: "odom",
                childFrameId: "base_link",
                sampleCount: 3,
                p50Ms: 2,
                p95Ms: 3,
                maxMs: 3,
                frequencyHz: 1e6,
            },
        ]);
    });

    test("ends with its stdin", async () => {
        await reader.close();
        await assert.rejects(read(), /closed/);
    });
});

const helpers: ChildProcess[] = [];
let server: ServerProcess | undefined;
let ai: FakeAi | undefined;
afterEach(async () => {
    if (server && server.child.exitCode === null) {
        server.child.kill("SIGTERM");
        await server.exit;
    }
    server = undefined;
    await ai?.close();
    ai = undefined;
    await Promise.all(helpers.splice(0).map(stop));
});

/** They end when stdin closes. */
function stop(child: ChildProcess): Promise<unknown> | undefined {
    const exit = new Promise((resolve) => child.once("exit", resolve));
    child.stdin!.end();
    return child.exitCode === null ? exit : undefined;
}

/** Starts a Python helper and returns a function that waits for its next line. */
async function helper(name: string) {
    const child = spawn("python3", [fixture(name)], { env, stdio: ["pipe", "pipe", "inherit"] });
    helpers.push(child);
    let output = "";
    let read = 0;
    child.stdout.on("data", (data) => (output += data));
    const line = async () => {
        await until(name, () => output.indexOf("\n", read) >= 0, 20_000);
        const end = output.indexOf("\n", read);
        const text = output.slice(read, end);
        read = end + 1;
        return text;
    };
    assert.equal(await line(), "ready");
    return { child, line };
}

/** DDS cannot work without UDP sockets, so a process without any is in no domain. */
function udpSockets(pid: number): number {
    const table = ["udp", "udp6"].flatMap((name) =>
        readFileSync(`/proc/${pid}/net/${name}`, "utf8").trim().split("\n").slice(1),
    );
    const inodes = new Set(table.map((entry) => entry.trim().split(/\s+/)[9]));
    return readdirSync(`/proc/${pid}/fd`).filter((fd) => {
        try {
            const inode = /^socket:\[(\d+)\]$/.exec(readlinkSync(`/proc/${pid}/fd/${fd}`))?.[1];
            return inode !== undefined && inodes.has(inode);
        } catch {
            return false; // closed in the meantime
        }
    }).length;
}

const childrenOf = (pid: number) =>
    readFileSync(`/proc/${pid}/task/${pid}/children`, "utf8").trim().split(/\s+/).filter(Boolean);

function hashes(directory: string): Record<string, string> {
    const files = readdirSync(directory).sort();
    const hash = (name: string) =>
        createHash("sha256")
            .update(readFileSync(join(directory, name)))
            .digest("hex");
    return Object.fromEntries(files.map((name) => [name, hash(name)]));
}

test("a replay shows the recording and nothing of it reaches the ROS domain", async () => {
    ai = new FakeAi();
    await ai.listen();
    const watch = await helper("graph_watch.py");
    const observed = async () => {
        watch.child.stdin!.write("\n");
        return JSON.parse(await watch.line()) as {
            nodes: string[];
            publishers: Record<string, number>;
            messages: number;
        };
    };
    const dataDir = temporaryDirectory();
    server = await startProcess(dataDir, {
        ai: { url: ai.url },
        robots: [
            {
                id: "robot-1",
                displayName: "Robot 1",
                connection: {
                    id: "profile-1",
                    domainId,
                    odometry: { topic: "/odom", sourceClock: "system" },
                    recordTopics: ["/tf", "/tf_static"].map((name) => ({
                        name,
                        messageType: "tf2_msgs/msg/TFMessage",
                    })),
                },
            },
        ],
    });
    const { client, url, child } = server;
    const serverPid = child.pid!;

    // Record. The watcher sees the robot, the server and the recorder, so it would see a replay.
    const robot = await helper("fake_robot.py");
    const session = await client.createSession();
    const logs = join(dataDir, "recordings", "logs");
    await until(
        "the recorder to subscribe",
        () =>
            readdirSync(logs).some((name) => {
                const log = readFileSync(join(logs, name), "utf8");
                return ["/odom", "/tf", "/tf_static"].every((topic) =>
                    log.includes(`Subscribed to topic '${topic}'`),
                );
            }),
        20_000,
    );
    // With Fast DDS the watcher can need seconds to find the robot.
    let live = await observed();
    await until(
        "the watcher to receive messages",
        async () => {
            await sleep(3_000);
            live = await observed();
            return live.messages > 100;
        },
        30_000,
    );
    assert.ok(live.nodes.includes("fake_robot"), JSON.stringify(live));
    assert.ok(live.nodes.length >= 3, `the server and the recorder too: ${live.nodes.join()}`);
    assert.ok(live.publishers["/odom"] === 1 && live.publishers["/tf"] === 1);
    assert.ok(udpSockets(serverPid) > 0);
    await client.stopSession(session.id);
    await stop(helpers.pop()!);
    assert.equal(robot.child.exitCode, 0);
    await until(
        "the domain to be empty",
        async () => {
            await sleep(300);
            const { nodes, publishers, messages } = await observed();
            return nodes.length === 0 && Object.keys(publishers).length === 0 && messages === 0;
        },
        60_000,
    );
    assert.equal(udpSockets(serverPid), 0, "the session has left the domain");

    // Replay: play, seek, REST queries and the TF summary, all while the watcher looks.
    const params = { sessionId: session.id };
    const [recording] = (await client.call("getReplayInfo", { params })).recordings;
    assert.ok(recording?.range, "there is a READY recording");
    const { recordingId, range } = recording;
    const bag = join(dataDir, "recordings", recordingId);
    const before = hashes(bag);
    const run = await client.call("createReplayRun", {
        params,
        body: { recordingId, speed: 1 },
    });
    const connection = await ReplayConnection.open(url);
    await connection.subscribe(run.id);
    const control = (body: object) =>
        client.call("controlReplay", { params: { replayId: run.id }, body });
    await control({ action: "play" });
    await sleep(1_500);
    const readers = childrenOf(serverPid);
    assert.equal(readers.length, 1);
    assert.equal(udpSockets(Number(readers[0])), 0, "the reader has no DDS participant");
    assert.equal(udpSockets(serverPid), 0, "neither has the server");
    await control({ action: "seek", unixNs: range.from });
    await control({ action: "speed", speed: 4 });
    await until("the end", () => connection.of("replay.ended").length > 0, 20_000);

    const frames: ReplayFrame[] = [];
    let cursor: string | null = null;
    do {
        const query: Record<string, string | number> = { recordingId, ...range, limit: 500 };
        if (cursor !== null) query.cursor = cursor;
        const page: { items: ReplayFrame[]; nextCursor: string | null } = await client.call(
            "listReplayFrames",
            { params, query },
        );
        frames.push(...page.items);
        cursor = page.nextCursor;
    } while (cursor !== null);
    // What was played after the seek is what the bag has.
    const played = connection.of("replay.frame").filter(({ epoch }) => epoch === 1);
    assert.deepEqual(
        played.map(({ frame }) => frame),
        frames,
    );
    const counts = Object.fromEntries(
        recording.topics.map(({ name, messageCount }) => [name, messageCount]),
    );
    assert.equal(frames.length, counts["/odom"]! + counts["/tf"]! + counts["/tf_static"]!);
    const odometry = frames.filter((frame) => frame.kind === "odometry");
    assert.ok(odometry.length > 100, String(odometry.length));
    for (const { position, sourceClock } of odometry) {
        assert.ok(Math.abs(position.y! - 2 * position.x!) < 1e-9);
        assert.deepEqual([position.z, sourceClock], [null, "system"]);
    }
    const names = new Set(
        frames.flatMap((frame) =>
            frame.kind === "tf" ? frame.transforms.map(({ childFrameId }) => childFrameId) : [],
        ),
    );
    assert.deepEqual([...names].sort(), ["base_link", "laser"]);

    const urdf = await client.upload("urdf", "r.urdf", '<robot name="r"/>');
    await client.call("validateUrdfTf", { body: { urdfAssetId: urdf.id, sessionId: session.id } });
    const { tfSnapshot, tfLatencyStats } = ai.requests[0]!.body;
    assert.deepEqual(
        tfSnapshot.transforms.map((entry: any) => [entry.childFrameId, entry.isStatic]).sort(),
        [
            ["base_link", false],
            ["laser", true],
        ],
    );
    const [stats] = tfLatencyStats;
    assert.equal(tfLatencyStats.length, 1);
    assert.ok(stats.frequencyHz > 40 && stats.frequencyHz < 60, JSON.stringify(stats));
    assert.ok(stats.p50Ms > 0 && stats.p50Ms < 100, JSON.stringify(stats));

    await sleep(500);
    assert.deepEqual(await observed(), { nodes: [], publishers: {}, messages: 0 });
    await client.call("deleteReplay", { params: { replayId: run.id } });
    assert.deepEqual(hashes(bag), before, "the bag is as it was");

    // A server that ends takes its readers along, however it ends.
    await client.call("createReplayRun", { params, body: { recordingId } });
    const left = childrenOf(serverPid);
    assert.ok(left.length >= 1);
    child.kill("SIGKILL");
    await server.exit;
    await until("the readers to end", () => left.every((pid) => !existsSync(`/proc/${pid}`)));
    console.log(
        `${process.env.RMW_IMPLEMENTATION ?? "default RMW"}, domain ${domainId}: ` +
            `${frames.length} frames; while live ${JSON.stringify(live)}; during the replay none`,
    );
});

test("an AI engine that is off does not affect the server", async () => {
    server = await startProcess(temporaryDirectory(), { ai: { url: "http://127.0.0.1:9" } });
    const { client } = server;
    const urdf = await client.upload("urdf", "r.urdf", '<robot name="r"/>');
    const response = await client.raw("validateUrdfTf", { body: { urdfAssetId: urdf.id } });
    assert.equal(response.status, 503);
    assert.equal(response.body.code, "UNAVAILABLE");
    server.child.kill("SIGTERM");
    assert.deepEqual(await server.exit, { code: 0, signal: null }, server.output());
});
