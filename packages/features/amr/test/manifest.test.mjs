import assert from "node:assert/strict";
import test from "node:test";
import { FeatureManifestSchema } from "@rais/contracts";
import { manifest } from "@rais/feature-amr";
import definition from "@rais/feature-amr/manifest.json" with { type: "json" };

test("exports the same valid AMR manifest as JSON and as a module", () => {
    assert.deepEqual(manifest, FeatureManifestSchema.parse(definition));
    assert.equal(manifest.id, "amr");
    assert.equal(manifest.domain, "amr");
});

test("diff-drive dimensions are positive and speed limits are nonnegative", () => {
    const { kind, parameters } = manifest.kinematicsProfile;
    assert.equal(kind, "diff_drive");
    for (const name of ["wheel-radius", "track-width"]) {
        const parameter = parameters.find((entry) => entry.name === name);
        assert.equal(parameter.type, "number");
        assert.equal(parameter.unit, "m");
        assert.ok(parameter.min > 0);
    }
    for (const name of ["max-linear-speed", "max-yaw-rate"]) {
        assert.equal(parameters.find((entry) => entry.name === name).min, 0);
    }
    const corrupt = structuredClone(definition);
    corrupt.kinematicsProfile.parameters[0].max = 0;
    assert.equal(FeatureManifestSchema.safeParse(corrupt).success, false);
});

test("localization alarms reference Odometry and Nav2 Abort has a capture rule", () => {
    const position = manifest.metricAdapters.find((adapter) => adapter.id === "amr-odom-x");
    assert.deepEqual(position.fieldPath, ["pose", "pose", "position", "x"]);
    assert.equal(manifest.topicAdapters[0].messageType, "nav_msgs/msg/Odometry");
    assert.deepEqual(
        manifest.alarmRules.map(({ metricAdapterId, operator }) => [metricAdapterId, operator]),
        [
            [position.id, "gt"],
            [position.id, "lt"],
        ],
    );
    const [rule] = manifest.blackboxTriggerRules;
    assert.equal(rule.eventKind, "nav2.abort");
    assert.ok(rule.preWindowMs > 0 && rule.postWindowMs > 0 && rule.maxBufferBytes > 0);
});
