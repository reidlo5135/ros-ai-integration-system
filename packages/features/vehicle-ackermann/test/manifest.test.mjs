import assert from "node:assert/strict";
import test from "node:test";
import { FeatureManifestSchema } from "@rais/contracts";
import { manifest } from "@rais/feature-vehicle-ackermann";
import definition from "@rais/feature-vehicle-ackermann/manifest.json" with { type: "json" };

test("exports the same valid Ackermann manifest as JSON and as a module", () => {
    assert.deepEqual(manifest, FeatureManifestSchema.parse(definition));
    assert.equal(manifest.id, "vehicle-ackermann");
    assert.equal(manifest.domain, "vehicle");
});

test("Ackermann profile declares positive wheelbase and turning radius and limits steering in radians", () => {
    const { kind, parameters } = manifest.kinematicsProfile;
    assert.equal(kind, "ackermann");
    for (const name of ["wheelbase", "min-turning-radius"]) {
        const parameter = parameters.find((entry) => entry.name === name);
        assert.equal(parameter.type, "number");
        assert.equal(parameter.unit, "m");
        assert.ok(parameter.min > 0);
    }
    const steering = parameters.find((entry) => entry.name === "max-steering-angle");
    assert.equal(steering.type, "number");
    assert.equal(steering.unit, "rad");
    assert.ok(0 < steering.min && steering.min < steering.max && steering.max < Math.PI / 2);
    const corrupt = structuredClone(definition);
    corrupt.kinematicsProfile.parameters.find(({ name }) => name === steering.name).max = 0;
    assert.equal(FeatureManifestSchema.safeParse(corrupt).success, false);
});

test("yaw-rate alarms observe both signs of Odometry angular velocity", () => {
    const yawRate = manifest.metricAdapters.find((adapter) => adapter.id === "ackermann-yaw-rate");
    assert.deepEqual(yawRate.fieldPath, ["twist", "twist", "angular", "z"]);
    assert.equal(yawRate.unit, "rad/s");
    assert.ok(manifest.alarmRules.every((rule) => rule.metricAdapterId === yawRate.id));
    assert.ok(manifest.alarmRules.some((rule) => rule.operator === "gt" && rule.threshold > 0));
    assert.ok(manifest.alarmRules.some((rule) => rule.operator === "lt" && rule.threshold < 0));
});
