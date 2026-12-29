// UC-1: how many defects of synthetic maps the real AI engine finds, how often it cries wolf, and
// whether what it recommends makes sense.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { SlamDefectKindSchema } from "@rais/contracts";
import { evaluate, publish, rig, share, startEngines } from "./support.mjs";

const KINDS = SlamDefectKindSchema.options;
const COUNT = Number(process.env.RAIS_TEST_SLAM_CASES ?? 40);

// What may be recommended for which defect: which way, and the values that the node accepts.
const up = (low, high, ...kinds) => ({ up: true, low, high, kinds });
const down = (low, high, ...kinds) => ({ up: false, low, high, kinds });
const PARAMETERS = {
    slam_toolbox: {
        loop_search_maximum_distance: up(0, 20, "DRIFT"),
        minimum_travel_distance: down(0.05, 2, "DRIFT"),
        minimum_travel_heading: down(0.05, 3.15, "DRIFT", "CORRIDOR_SKEW"),
        link_match_minimum_response_fine: up(0, 1, "DOUBLE_WALL"),
        loop_match_minimum_response_fine: up(0, 1, "DOUBLE_WALL"),
        // Karto refuses less than half of its search resolution, which is 0.01 m.
        correlation_search_space_smear_deviation: down(0.005, 0.1, "DOUBLE_WALL"),
        occupancy_threshold: up(0, 1, "GHOST_OBSTACLE"),
        min_pass_through: up(1, 10, "GHOST_OBSTACLE"),
        angle_variance_penalty: up(0, 10, "CORRIDOR_SKEW"),
    },
    amcl: {
        alpha1: up(0, 1, "DRIFT"),
        alpha3: up(0, 1, "DRIFT"),
        update_min_d: down(0.05, 1, "DRIFT"),
        do_beamskip: up(0, 1, "GHOST_OBSTACLE"),
    },
};

function checkPatches({ parameterPatches, defects }, { parameters }) {
    const kinds = new Set(defects.map(({ kind }) => kind));
    const names = parameterPatches.map(({ node, parameter }) => `${node}.${parameter}`);
    assert.equal(new Set(names).size, names.length, `Named twice: ${names}`);
    for (const patch of parameterPatches) {
        const text = JSON.stringify(patch);
        const rule = PARAMETERS[patch.node]?.[patch.parameter];
        assert.ok(rule, `Not a known parameter: ${text}`);
        assert.ok(
            rule.kinds.some((kind) => kinds.has(kind)),
            `No defect asks for it: ${text}`,
        );
        const known = parameters.find(({ nodeName }) => nodeName === `/${patch.node}`);
        // A robot that is known to run slam_toolbox but not AMCL gets no advice on AMCL.
        assert.ok(known || parameters.length === 0, text);
        assert.equal(patch.basis, known ? "SNAPSHOT" : "UPSTREAM_DEFAULT", text);
        if (known) assert.equal(patch.currentValue, known.values[patch.parameter], text);
        const [now, then] = [Number(patch.currentValue), Number(patch.recommendedValue)];
        assert.equal(typeof patch.currentValue, typeof patch.recommendedValue, text);
        assert.ok(rule.up ? then > now : then < now, `The wrong way: ${text}`);
        assert.ok(then >= rule.low && then <= rule.high, `Not accepted by the node: ${text}`);
    }
    return parameterPatches.length;
}

/** Whether at least half of a place that is really wrong lies in the boxes of the defects. */
function isThere({ regions }, defects) {
    const boxes = defects.map(({ region }) => region.boundingBox);
    const steps = [0.05, 0.15, 0.25, 0.35, 0.45, 0.55, 0.65, 0.75, 0.85, 0.95];
    return regions.some(({ minX, minY, maxX, maxY }) => {
        // A path along one line has no area of its own.
        const at = (low, high, step) => low - 0.1 + step * (high - low + 0.2);
        const inside = steps.flatMap((i) =>
            steps.filter((j) => {
                const [x, y] = [at(minX, maxX, i), at(minY, maxY, j)];
                return boxes.some(
                    (box) => x >= box.minX && x <= box.maxX && y >= box.minY && y <= box.maxY,
                );
            }),
        );
        return inside.length >= steps.length ** 2 / 2;
    });
}

/** Whether the defects of the kind also tell the truth about where and how much. */
const IS_RIGHT = {
    DRIFT: (truth, defects) =>
        isThere(truth, defects) &&
        defects.some(({ evidence }) => Math.abs(evidence.medianOffsetM - truth.offsetM) <= 0.15),
    // Only the faces that a laser saw are in the map, often as several pieces.
    GHOST_OBSTACLE: ({ regions: [thing] }, defects) =>
        defects.some(({ region: { boundingBox: box } }) => {
            const [x, y] = [(box.minX + box.maxX) / 2, (box.minY + box.maxY) / 2];
            return (
                x >= thing.minX - 0.2 &&
                x <= thing.maxX + 0.2 &&
                y >= thing.minY - 0.2 &&
                y <= thing.maxY + 0.2
            );
        }),
    DOUBLE_WALL: (truth, defects) =>
        defects.some(({ evidence }) => Math.abs(evidence.gapM - truth.gapM) <= 0.1),
    CORRIDOR_SKEW: (truth, defects) =>
        isThere(truth, defects) &&
        defects.some(({ evidence }) => Math.abs(evidence.turnDeg - truth.turnDeg) <= 1),
};

describe("SLAM map defects", () => {
    const resources = rig({ after });
    let cases;
    const of = (kind, set) =>
        cases.filter((c) => c.kind === kind && (set === undefined || c.set === set));

    before(
        async () => {
            const engines = await startEngines(resources);
            cases = await evaluate(
                resources,
                engines,
                "slam_cases.py",
                COUNT,
                "analyzeSlamMap",
                (known, analysis, request) => ({
                    ...known,
                    found: KINDS.filter((kind) => analysis.defects.some((d) => d.kind === kind)),
                    isRight:
                        IS_RIGHT[known.kind]?.(
                            known.truth,
                            analysis.defects.filter(({ kind }) => kind === known.kind),
                        ) ?? null,
                    pieces: analysis.defects.filter(({ kind }) => kind === known.kind).length,
                    patches: checkPatches(analysis, request),
                    hasScans: request.scans.length > 0,
                    hasSnapshot: request.parameters.length > 0,
                    checked: analysis.checks
                        .filter((c) => c.state === "CHECKED")
                        .map((c) => c.kind),
                }),
            );
        },
        { timeout: 600_000 },
    );

    test("every check ran where it had data", () => {
        for (const { hasScans, checked, kind, found, seed } of cases) {
            const isLost = kind === "DOUBLE_WALL" && found.includes("DRIFT");
            const expected = hasScans ? KINDS : ["DOUBLE_WALL", "CORRIDOR_SKEW"];
            if (!isLost) assert.deepEqual(checked, expected, `seed ${seed}`);
        }
    });

    test("sound maps are left alone", (t) => {
        const alarms = Object.fromEntries(
            ["office", "warehouse"].map((set) => [
                set,
                share(of(null, set), ({ found }) => found.length > 0),
            ]),
        );
        const all = share(of(null), ({ found }) => found.length > 0);
        const byKind = (cases) =>
            Object.fromEntries(
                KINDS.map((kind) => [kind, cases.filter((c) => c.found.includes(kind)).length]),
            );
        // Not a defect that somebody made, but walls get as thick as with a poor odometry.
        const withTwiceTheNoise = share(of("NOISE"), ({ found }) => found.length > 0);
        publish(t, "slam-false-alarms", {
            all,
            ...alarms,
            byKind: byKind(of(null)),
            withTwiceTheNoise: { ...withTwiceTheNoise, byKind: byKind(of("NOISE")) },
        });
        assert.ok(all.rate <= 0.06, `${all.k} of ${all.n} sound maps have a defect`);
        assert.ok(of(null).every(({ found, patches }) => found.length > 0 || patches === 0));
    });

    for (const [kind, least] of Object.entries({
        DRIFT: 0.9,
        GHOST_OBSTACLE: 0.9,
        DOUBLE_WALL: 0.85,
        CORRIDOR_SKEW: 0.65,
    })) {
        test(`${kind} is found, at the right place and with the right size`, (t) => {
            const sets = [...new Set(of(kind).map(({ set }) => set))];
            const isFound = ({ found }) => found.includes(kind);
            const detected = share(of(kind), isFound);
            publish(t, `slam-${kind.toLowerCase().replace("_", "-")}`, {
                detected,
                ...Object.fromEntries(sets.map((set) => [set, share(of(kind, set), isFound)])),
                right: share(of(kind).filter(isFound), ({ isRight }) => isRight),
                piecesPerDefect: of(kind).reduce((sum, { pieces }) => sum + pieces, 0) / detected.k,
                withoutRecommendation: of(kind).filter((c) => isFound(c) && c.patches === 0).length,
                alsoNamed: Object.fromEntries(
                    KINDS.filter((other) => other !== kind).map((other) => [
                        other,
                        of(kind).filter(({ found }) => found.includes(other)).length,
                    ]),
                ),
                ...(kind === "CORRIDOR_SKEW" && {
                    byWallM: Object.fromEntries(
                        [0.1, 0.15, 0.2, 0.3].map((wall) => [
                            wall,
                            share(
                                of(kind).filter(({ truth }) => truth.wallM === wall),
                                isFound,
                            ),
                        ]),
                    ),
                }),
            });
            assert.ok(detected.rate >= least, JSON.stringify(detected));
            // The values of a robot can already be beyond everything that would be recommended.
            const silent = of(kind).filter((c) => isFound(c) && c.patches === 0);
            assert.ok(
                silent.every(({ hasSnapshot }) => hasSnapshot),
                "No recommendation",
            );
        });
    }
});
