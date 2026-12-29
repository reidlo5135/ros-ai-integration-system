import {
    toMetricValue,
    toUnixNs,
    type FeatureManifest,
    type MetricObservation,
} from "@rais/contracts";
import type { OdometrySample } from "../sdk/sdk.module.js";

interface MetricMapping {
    metric: string;
    unit: string | null;
    fieldPath: string[];
}

const fields = (path: string[], names: string, unit: string | null): MetricMapping[] =>
    [...names].map((name) => ({
        metric: [...path, name].join("."),
        unit,
        fieldPath: [...path, name],
    }));

const ODOMETRY_METRICS = [
    ...fields(["position"], "xyz", "m"),
    ...fields(["orientation"], "xyzw", null),
    ...fields(["linearVelocity"], "xyz", "m/s"),
    ...fields(["angularVelocity"], "xyz", "rad/s"),
];

/** The fields of every odometry message, and the metrics the feature declares for the topic. */
export function odometryMetrics(
    topic: string,
    feature: FeatureManifest | undefined,
): MetricMapping[] {
    const metrics = new Map(ODOMETRY_METRICS.map((mapping) => [mapping.metric, mapping]));
    for (const { id, topicAdapterId, fieldPath, unit } of feature?.metricAdapters ?? []) {
        const adapter = feature!.topicAdapters.find((entry) => entry.id === topicAdapterId);
        if (adapter?.topic === topic && adapter.messageType === "nav_msgs/msg/Odometry") {
            metrics.set(id, { metric: id, unit, fieldPath });
        }
    }
    return [...metrics.values()];
}

export function toObservations(
    sample: OdometrySample,
    topicId: string,
    metrics: MetricMapping[],
): MetricObservation[] {
    // Feature manifests name fields as nav_msgs/Odometry does.
    const message = {
        ...sample,
        pose: { pose: { position: sample.position, orientation: sample.orientation } },
        twist: { twist: { linear: sample.linearVelocity, angular: sample.angularVelocity } },
    };
    const common = {
        topicId,
        receivedUnixNs: toUnixNs(sample.receivedUnixNs),
        sourceTime: sample.sourceTime,
        sourceClock: sample.sourceClock,
        native: { subscriptionId: sample.subscriptionId, sequence: sample.sequence },
    };
    return metrics.map(({ metric, unit, fieldPath }) => {
        const value = resolve(message, fieldPath);
        return {
            ...common,
            metric,
            unit,
            reading: toMetricValue(typeof value === "number" ? value : null),
        };
    });
}

function resolve(value: unknown, path: string[]): unknown {
    for (const name of path) {
        if (typeof value !== "object" || value === null || !Object.hasOwn(value, name)) return null;
        value = (value as Record<string, unknown>)[name];
    }
    return value;
}
