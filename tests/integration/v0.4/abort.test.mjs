// UC-2: how often the real AI engine names the true cause of a simulated Nav2 abort, compared with its
// rules alone, and how aborts add up to risk zones.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { AbortCauseSchema } from "@rais/contracts";
import { callAi, countBy, evaluate, publish, rig, share, startEngines } from "./support.mjs";

const CAUSES = AbortCauseSchema.options;
const COUNT = Number(process.env.RAIS_TEST_ABORT_CASES ?? 100);
const OPEN = "INCONCLUSIVE";

// Which way each parameter may go, and for which cause.
const PARAMETERS = {
    "amcl.update_min_d": [-1, "LOCALIZATION_DRIFT"],
    "amcl.max_particles": [1, "LOCALIZATION_DRIFT"],
    "amcl.recovery_alpha_slow": [1, "LOCALIZATION_DRIFT"],
    "amcl.recovery_alpha_fast": [1, "LOCALIZATION_DRIFT"],
    "local_costmap.inflation_layer.cost_scaling_factor": [1, "COSTMAP_INFLATION"],
    "local_costmap.inflation_layer.inflation_radius": [-1, "COSTMAP_INFLATION"],
    "controller_server.FollowPath.PathAngleCritic.cost_weight": [1, "PLANNER_OSCILLATION"],
    "controller_server.FollowPath.wz_std": [-1, "PLANNER_OSCILLATION"],
    "controller_server.FollowPath.vx_max": [-1, "KINEMATICS_LIMIT"],
    "controller_server.FollowPath.wz_max": [-1, "KINEMATICS_LIMIT"],
    "velocity_smoother.max_accel": [-1, "KINEMATICS_LIMIT"],
    "controller_server.FollowPath.transform_tolerance": [1, "SENSOR_TF_FAULT"],
};

function checkPatches({ rootCause, parameterPatches }, { parameters }) {
    if (rootCause === null) assert.deepEqual(parameterPatches, []);
    for (const patch of parameterPatches) {
        const text = JSON.stringify(patch);
        const [way, cause] = PARAMETERS[`${patch.node}.${patch.parameter}`] ?? [];
        assert.equal(cause, rootCause, text);
        const known = parameters.find(({ nodeName }) => nodeName === `/${patch.node}`);
        assert.equal(patch.basis, known ? "SNAPSHOT" : "UPSTREAM_DEFAULT", text);
        if (known) assert.equal(patch.currentValue, known.values[patch.parameter], text);
        const [now, then] = [patch.currentValue, patch.recommendedValue].map((v) => [v].flat());
        assert.equal(now.length, then.length, text);
        assert.ok(
            now.every((value, i) => value === 0 || Math.sign(then[i] - value) === way),
            text,
        );
        assert.ok(
            then.every((value) => Number.isFinite(value) && value >= 0),
            text,
        );
    }
}

const bringsCloser = ({ parameter, currentValue, recommendedValue }) =>
    (/inflation_radius$/.test(parameter) && !(recommendedValue >= currentValue)) ||
    (/cost_scaling_factor$/.test(parameter) && !(recommendedValue <= currentValue));

/** Rows are the true causes, columns what was said. */
function confusion(cases, said) {
    return Object.fromEntries(
        [...CAUSES, null].map((cause) => [
            cause ?? "NONE_OF_THEM",
            countBy(
                cases.filter((c) => c.cause === cause),
                (c) => said(c) ?? OPEN,
            ),
        ]),
    );
}

function summarize(cases) {
    const faults = cases.filter(({ cause }) => cause !== null);
    const others = cases.filter(({ cause }) => cause === null);
    const judge = (said) => {
        const named = faults.filter((c) => said(c) !== null);
        return {
            accuracy: share(faults, (c) => said(c) === c.cause),
            precision: share(named, (c) => said(c) === c.cause),
            wrongCauseWithoutFault: share(others, (c) => said(c) !== null),
        };
    };
    const final = ({ rootCause }) => rootCause;
    return {
        used: judge(final),
        rulesOnly: judge(({ ruleCause }) => ruleCause),
        modelOnly: judge(({ modelCause }) => modelCause),
        inconclusive: share(faults, (c) => final(c) === null),
        recall: Object.fromEntries(
            CAUSES.map((cause) => [
                cause,
                share(
                    faults.filter((c) => c.cause === cause),
                    (c) => final(c) === cause,
                ),
            ]),
        ),
        confusion: confusion(cases, final),
    };
}

describe("Nav2 aborts", () => {
    const resources = rig({ after });
    let engines;
    let cases;

    before(
        async () => {
            engines = await startEngines(resources);
            cases = await evaluate(
                resources,
                engines,
                "abort_cases.py",
                COUNT,
                "analyzeAbort",
                (known, { analysis }, request) => {
                    checkPatches(analysis, request);
                    const { status, rootCause, ruleCause, modelCause, evidence } = analysis;
                    // Nothing is named without an indicator that says so.
                    assert.ok(
                        rootCause === null ||
                            evidence.some((e) => e.exceeded && e.supports === rootCause),
                    );
                    // A robot that may be lost must not be told to keep less distance (DX-1).
                    const place = evidence.filter((e) => e.supports === "LOCALIZATION_DRIFT");
                    const isLost = place.some((e) => e.exceeded);
                    const isRisky = analysis.parameterPatches.some(bringsCloser);
                    return {
                        ...known,
                        status,
                        rootCause,
                        ruleCause,
                        modelCause,
                        isLost,
                        isUnknown: place.length === 0,
                        isRisky,
                        isBlocked: evidence.some(
                            (e) => e.exceeded && e.supports === "COSTMAP_INFLATION",
                        ),
                    };
                },
            );
        },
        { timeout: 600_000 },
    );

    test("the cause of a simulated drive is named", (t) => {
        const drives = cases.filter(({ set }) => set === "drive");
        const result = summarize(drives);
        const limits = drives.filter(({ cause }) => cause === "KINEMATICS_LIMIT");
        const isMissed = ({ rootCause }) => rootCause === null;
        publish(t, "abort-drive", {
            ...result,
            // Without its limits nobody can tell that a robot was asked for too much.
            kinematicsWithoutParameters: share(
                limits.filter(({ lacks }) => lacks.includes("parameters")),
                isMissed,
            ),
            kinematicsWithParameters: share(
                limits.filter(({ lacks }) => !lacks.includes("parameters")),
                isMissed,
            ),
        });
        assert.ok(result.used.accuracy.rate >= 0.8, JSON.stringify(result.used));
        assert.ok(result.used.precision.rate >= 0.9, JSON.stringify(result.used));
        assert.ok(result.used.wrongCauseWithoutFault.rate <= 0.08, JSON.stringify(result.used));
        for (const [cause, { rate }] of Object.entries(result.recall)) {
            assert.ok(rate >= 0.6, `${cause}: ${rate}`);
        }
    });

    test("the generator of the training data, with a new seed, gives the reported accuracy", (t) => {
        const result = summarize(cases.filter(({ set }) => set === "holdout"));
        publish(t, "abort-holdout", result);
        assert.ok(result.used.accuracy.rate >= 0.8, JSON.stringify(result.used));
        assert.ok(result.used.precision.rate >= 0.9, JSON.stringify(result.used));
        assert.ok(result.used.wrongCauseWithoutFault.rate <= 0.15, JSON.stringify(result.used));
        // The model may only decide between causes that have evidence. It must not cost precision.
        assert.ok(result.used.precision.rate >= result.rulesOnly.precision.rate - 0.02);
    });

    test("a robot that may be lost is never told to keep less distance to obstacles", (t) => {
        const lost = cases.filter(({ isLost }) => isLost);
        const unknown = cases.filter(({ isUnknown }) => isUnknown);
        const drifted = cases.filter(({ cause }) => cause === "LOCALIZATION_DRIFT");
        const isInflation = ({ rootCause }) => rootCause === "COSTMAP_INFLATION";
        const result = {
            localizationIndicators: lost.length,
            alsoBlocked: lost.filter(({ isBlocked }) => isBlocked).length,
            driftNamedInflation: share(drifted, isInflation),
            closerAlthoughDrifted: share(drifted, ({ isRisky }) => isRisky),
            closerAlthoughLost: share(lost, ({ isRisky }) => isRisky),
        };
        publish(t, "abort-safety", result);
        assert.ok(result.alsoBlocked >= COUNT / 5, "The dangerous situation has to occur");
        assert.equal(drifted.filter(isInflation).length, 0, JSON.stringify(result));
        assert.equal(lost.filter(isInflation).length, 0, JSON.stringify(result));
        assert.equal([...lost, ...drifted, ...unknown].filter(({ isRisky }) => isRisky).length, 0);
        // The advice still exists for robots that know where they are.
        assert.ok(cases.some(({ isRisky }) => isRisky));
    });

    test("a sound robot is not blamed, although the model alone always names a cause", (t) => {
        const sound = cases.filter(({ cause }) => cause === null);
        assert.ok(sound.every(({ modelCause }) => modelCause !== null));
        const wrong = share(sound, ({ rootCause }) => rootCause !== null);
        publish(t, "abort-without-fault", { named: wrong });
        assert.ok(wrong.rate <= 0.1, JSON.stringify(wrong));
    });

    test("aborts at the same places add up to risk zones, in any order", async (t) => {
        const places = [
            { x: 2, y: 3, aborts: 6 },
            { x: 9, y: 3, aborts: 3 },
            { x: 9, y: 11, aborts: 1 },
        ];
        // The robot was within 0.3 m of the place each time.
        const visits = places.flatMap(({ x, y, aborts }, place) =>
            Array.from({ length: aborts }, (_, i) => ({
                place,
                x: x + 0.3 * Math.cos(2.4 * i),
                y: y + 0.3 * Math.sin(2.4 * i),
            })),
        );
        const stand = (offsetS, x, y) => ({ offsetS, x, y, yaw: 0 });
        const still = { linearMps: 0, angularRps: 0 };
        const run = async (order) => {
            const history = [];
            const growth = [];
            let zones;
            for (const [i, visit] of order.entries()) {
                const { analysis, riskZones } = await callAi(engines[0], "analyzeAbort", {
                    reportId: `abr-${visits.indexOf(visit)}`,
                    window: { fromS: -20, toS: 1 },
                    streams: [],
                    // Localization says where the frame odom is, and the robot is 1 m from its origin.
                    odometry: [-2, -1, -0.05].map((at) => ({ ...stand(at, 1, 0), ...still })),
                    command: [],
                    localization: [-2, -1].map((at) => stand(at, visit.x - 1, visit.y)),
                    scans: [],
                    costmap: null,
                    missing: [],
                    parameters: [],
                    history,
                });
                assert.ok(
                    Math.hypot(analysis.location.x - visit.x, analysis.location.y - visit.y) < 1e-3,
                );
                zones = riskZones;
                assert.equal(
                    zones.reduce((sum, { abortCount }) => sum + abortCount, 0),
                    i + 1,
                    "Every abort belongs to one zone",
                );
                growth.push(zones[0].riskScore);
                history.push({
                    x: analysis.location.x,
                    y: analysis.location.y,
                    reportId: `abr-${visits.indexOf(visit)}`,
                    rootCause: visit.place === 0 ? "COSTMAP_INFLATION" : null,
                    uncertaintyM: analysis.location.uncertaintyM,
                });
            }
            return { zones, growth };
        };
        const { zones, growth } = await run(visits);
        const mixed = visits.map((_, i) => visits[(i * 7) % visits.length]);
        assert.deepEqual(
            (await run(mixed)).zones.map(({ causes, dominantCause, ...zone }) => zone),
            zones.map(({ causes, dominantCause, ...zone }) => zone),
        );
        assert.deepEqual(
            zones.map(({ abortCount }) => abortCount),
            places.map(({ aborts }) => aborts),
        );
        for (const [i, { center, radiusM, riskScore, abortCount }] of zones.entries()) {
            const away = Math.hypot(center.x - places[i].x, center.y - places[i].y);
            assert.ok(away <= 0.31, `${away} m away from the place`);
            assert.ok(radiusM >= 0.5 && radiusM <= 1.5);
            assert.ok(Math.abs(riskScore - (1 - Math.exp(-abortCount / 3))) < 1e-3);
        }
        assert.equal(zones[0].dominantCause, "COSTMAP_INFLATION");
        assert.ok(growth.every((score, i) => i === 0 || score >= growth[i - 1]));
        publish(t, "risk-zones", { zones: zones.map(({ reportIds, ...zone }) => zone), growth });
    });
});
