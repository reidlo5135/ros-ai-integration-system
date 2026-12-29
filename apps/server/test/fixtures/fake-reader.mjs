// Stands in for ros/mcap_reader.py. Usage: fake-reader.mjs <mode> <bag directory>
// The bag has 200 odometry messages 10 ms apart, each followed by a TF message of the same time.
// modes: ok, slow (120 ms per answer), crash (ends at the second request), dead (cannot start),
// silent (never answers), garbage (answers with no JSON), odd (breaks the protocol)
import { appendFileSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";

const [mode, bag] = process.argv.slice(2);
appendFileSync(join(dirname(bag), "readers.log"), `${process.pid}\n`);
if (mode === "dead") {
    console.error("no such bag");
    process.exit(1);
}
const start = BigInt(
    /nanoseconds_since_epoch: (\d+)/.exec(readFileSync(join(bag, "metadata.yaml"), "utf8"))[1],
);
const vector = (x) => ({ x, y: null, z: 0 });
const transform = (i, child, isStatic) => ({
    parentFrameId: "odom",
    childFrameId: child,
    translation: { x: i, y: 0, z: 0 },
    rotation: { x: 0, y: 0, z: 0, w: 1 },
    sourceTime: { sec: i, nanosec: 0 },
    isStatic,
});
const all = Array.from({ length: 400 }, (_, n) => {
    const i = Math.floor(n / 2);
    const common = { t: String(start + BigInt(i) * 10_000_000n), k: n % 2 };
    if (n % 2 === 1) {
        const transforms = [transform(i, "base_link", false)];
        return { ...common, topic: "/tf", kind: "tf", transforms };
    }
    return {
        ...common,
        topic: "/odom",
        kind: "odometry",
        frameId: "odom",
        childFrameId: "base_link",
        sourceTime: null,
        position: vector(i),
        orientation: { x: 0, y: 0, z: 0, w: 1 },
        linearVelocity: vector(0.5),
        angularVelocity: vector(0),
    };
});

const pose = { x: 1, y: 2, yaw: 0 };
const empty = { command: [], localization: [], scans: [], costmap: null, streams: [], missing: [] };

let requests = 0;
for await (const line of createInterface({ input: process.stdin })) {
    const { id, op, from, to, after, limit, topics, ...rest } = JSON.parse(line);
    requests += 1;
    if (mode === "silent") continue;
    if (mode === "slow") await sleep(120);
    if (mode === "crash" && requests > 1) {
        console.error("lost the disk");
        process.exit(4);
    }
    if (mode === "garbage") {
        console.log("Traceback");
        continue;
    }
    if (op === "scans" || op === "window") {
        // What was asked for is part of the answer, so that a test can see it.
        const missing = [JSON.stringify({ op, from, to, ...rest })];
        const scan = { recordedAtS: 0, sensor: pose, angleMinRad: 0, angleIncrementRad: 0.1 };
        const odometry = [{ ...pose, offsetS: -1, linearMps: 0.5, angularRps: 0 }];
        const answer =
            op === "scans"
                ? {
                      scans: [{ ...scan, rangesM: [1, null] }],
                      from: all[0].t,
                      to: all.at(-1).t,
                      missing,
                  }
                : { ...empty, odometry, missing };
        console.log(JSON.stringify({ id, ...answer }));
        continue;
    }
    if (op === "tf") {
        const transforms = [transform(199, "base_link", false), transform(0, "laser", true)];
        const latency = [
            {
                parentFrameId: "odom",
                childFrameId: "base_link",
                sampleCount: 200,
                p50Ms: 1,
                p95Ms: 2,
                maxMs: 3,
                frequencyHz: 100,
            },
        ];
        console.log(JSON.stringify({ id, capturedAt: all.at(-1).t, transforms, latency }));
        continue;
    }
    const isAfter = ({ t, k }) =>
        after === null || BigInt(t) > BigInt(after.t) || (t === after.t && k > after.k);
    const found = all.filter(
        (frame) =>
            BigInt(frame.t) >= BigInt(from) &&
            BigInt(frame.t) < BigInt(to) &&
            isAfter(frame) &&
            (topics === null || topics.includes(frame.topic)),
    );
    // Small chunks, so that a run needs many of them.
    const size = mode === "slow" ? 40 : limit;
    const frames = found.slice(0, Math.min(size, limit));
    if (mode === "odd") delete frames[0].position;
    console.log(JSON.stringify({ id, frames, done: found.length <= frames.length }));
}
