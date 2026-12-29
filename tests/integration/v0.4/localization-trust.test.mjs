// rais::analytics against the rule baseline of ros-with-ai on the same scans, and what it says about
// robots that lose their place. Needs "npm run build:native" and ROS for the CMake packages.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { join } from "node:path";
import { countBy, FIXTURES, publish, PYTHON, rig, ROOT, share } from "./support.mjs";

const WORLDS = Number(process.env.RAIS_TEST_TRUST_WORLDS ?? 40);
const EVENT_STEPS = Array.from({ length: 20 }, (_, i) => i);

function percentile(values, p) {
    const sorted = values.toSorted((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)];
}

describe("Localization Trust", () => {
    const resources = rig({ after });
    let scans;
    let drives;

    before(
        async () => {
            const build = join(resources.directory, "build");
            for (const args of [
                [
                    ...["-S", FIXTURES, "-B", build, "-DCMAKE_BUILD_TYPE=Release"],
                    `-Drais_DIR=${join(ROOT, "install/rais/share/rais/cmake")}`,
                ],
                ["--build", build],
            ]) {
                const cmake = resources.launch("cmake", args);
                await new Promise((resolve) => cmake.child.on("close", resolve));
                assert.equal(cmake.child.exitCode, 0, cmake.output());
            }
            const compare = resources.launch(PYTHON, [
                join(FIXTURES, "trust_cases.py"),
                join(build, "trust_eval"),
                String(WORLDS),
            ]);
            let output = "";
            compare.child.stdout.on("data", (data) => (output += data));
            await new Promise((resolve) => compare.child.on("close", resolve));
            assert.equal(compare.child.exitCode, 0, compare.output());
            const results = output.trimEnd().split("\n").map(JSON.parse);
            scans = results.filter(({ type }) => type === "scan");
            drives = Map.groupBy(
                results.filter(({ type }) => type === "drive"),
                ({ drive }) => drive,
            );
        },
        { timeout: 600_000 },
    );

    test("level, score and residual are those of the rule baseline", (t) => {
        const same = share(scans, (scan) => scan.native.level === scan.baseline.level);
        const difference = (key) =>
            Math.max(...scans.map(({ native, baseline }) => Math.abs(native[key] - baseline[key])));
        const largest = {
            score: difference("score"),
            residualM: difference("residual"),
            fit: difference("fit"),
        };
        const us = scans.map(({ native }) => native.us);
        publish(t, "trust-baseline", {
            same,
            largestDifference: largest,
            us: { p50: percentile(us, 0.5), p95: percentile(us, 0.95), max: Math.max(...us) },
        });
        assert.ok(same.rate >= 0.995, JSON.stringify(same));
        assert.ok(largest.residualM <= 0.005 && largest.fit <= 0.02, JSON.stringify(largest));
        // A tie between two poses may be broken the other way.
        const close = share(
            scans,
            ({ native, baseline }) => Math.abs(native.score - baseline.score) <= 0.01,
        );
        assert.ok(close.rate >= 0.99, JSON.stringify(close));
    });

    test("a wrong estimate is LOST and a right one is not", (t) => {
        const table = {};
        for (const error of new Set(scans.map((scan) => scan.error))) {
            for (const changed of new Set(scans.map((scan) => scan.changed))) {
                const some = scans.filter((s) => s.error === error && s.changed === changed);
                table[`${error}, ${100 * changed} % moved`] = {
                    n: some.length,
                    native: countBy(some, ({ native }) => native.level),
                    baseline: countBy(some, ({ baseline }) => baseline.level),
                };
            }
        }
        publish(t, "trust-levels", table);
        const isLost = ({ native }) => native.level === "LOST";
        const right = scans.filter(({ error }) => error === "right");
        assert.ok(share(right, isLost).rate <= 0.01);
        const sound = share(
            right.filter(({ changed }) => changed === 0),
            ({ native }) => native.level === "OK",
        );
        assert.ok(sound.rate >= 0.98, JSON.stringify(sound));
        const wrong = share(
            scans.filter(({ error }) => error !== "right"),
            isLost,
        );
        assert.ok(wrong.rate >= 0.97, JSON.stringify(wrong));
    });

    test("a robot that is followed is reported for the right reason, and soon", (t) => {
        const found = {};
        const worldsOf = (name) => [
            ...Map.groupBy(drives.get(name), ({ world }) => world)
                .values()
                .map((steps) => new Map(steps.map((step) => [step.step, step]))),
        ];
        const levelsBefore = countBy(
            // The first scans have no agreement yet.
            [...drives.values()].flat().filter(({ step }) => step >= -17 && step < 0),
            ({ level }) => level,
        );
        for (const [name, level, tag, least, latest] of [
            ["jump", "LOST", "BETTER_POSE_NEARBY", 0.95, 3],
            ["jump without odometry", "LOST", "BETTER_POSE_NEARBY", 0.95, 3],
            ["furniture moved", "DEGRADED", "MAP_CHANGED", 0.6, 19],
            ["laser covered", "UNKNOWN", "FEW_RETURNS", 1, 3],
        ]) {
            const worlds = worldsOf(name);
            const delays = worlds.map((steps) =>
                EVENT_STEPS.find(
                    (i) => steps.get(i).level === level && steps.get(i).tags.includes(tag),
                ),
            );
            const inTime = share(delays, (delay) => delay !== undefined && delay <= latest);
            found[name] = {
                level,
                tag,
                inTime,
                scansUntilThen: countBy(delays, (d) => d ?? "never"),
            };
            assert.ok(inTime.rate >= least, `${name}: ${JSON.stringify(found[name])}`);
        }
        const jumps = (name) => share(worldsOf(name), (s) => s.get(0).tags.includes("POSE_JUMP"));
        const jumpSeenAtOnce = jumps("jump");
        publish(t, "trust-drives", { levelsBefore, ...found, jumpSeenAtOnce });
        assert.deepEqual(Object.keys(levelsBefore), ["OK"]);
        assert.ok(jumpSeenAtOnce.rate >= 0.95);
        // Only the odometry can tell a jump from a robot that has been lost for long.
        assert.equal(jumps("jump without odometry").k, 0);
        const steady = drives.get("steady").filter(({ step }) => step >= -17);
        assert.ok(steady.every(({ level, tags }) => level === "OK" && tags[0] === "-"));
    });
});
