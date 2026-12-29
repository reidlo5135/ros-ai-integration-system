import type { FeatureManifest, ReplayFrame } from "@rais/contracts";

export type OdometryFrame = Extract<ReplayFrame, { kind: "odometry" }>;
export type TfFrame = Extract<ReplayFrame, { kind: "tf" }>;

/** What the robot looks like at one moment. Only used when every number is there. */
export interface Pose {
    position: [number, number, number];
    orientation: [number, number, number, number];
}

export interface MetricInfo {
    metric: string;
    label: string;
    unit: string | null;
}

const AXIS_METRICS: MetricInfo[] = [
    ...[..."xyz"].map((axis) => ({ metric: `position.${axis}`, label: `위치 ${axis}`, unit: "m" })),
    ...[..."xyzw"].map((axis) => ({
        metric: `orientation.${axis}`,
        label: `자세 ${axis}`,
        unit: null,
    })),
    ...[..."xyz"].map((axis) => ({
        metric: `linearVelocity.${axis}`,
        label: `선속도 ${axis}`,
        unit: "m/s",
    })),
    ...[..."xyz"].map((axis) => ({
        metric: `angularVelocity.${axis}`,
        label: `각속도 ${axis}`,
        unit: "rad/s",
    })),
];

/** The metrics the server derives from odometry, in the order of the server. */
export function metricsOf(feature: FeatureManifest | null): MetricInfo[] {
    const adapters = feature?.metricAdapters ?? [];
    return [...AXIS_METRICS, ...adapters.map(({ id, unit }) => ({ metric: id, label: id, unit }))];
}

/** The same metrics from a frame of a replay. NaN where the recording has no finite value. */
export function metricsFromFrame(
    frame: OdometryFrame,
    topic: string | undefined,
    feature: FeatureManifest | null,
): [metric: string, value: number][] {
    const { position, orientation, linearVelocity, angularVelocity } = frame;
    const groups = { position, orientation, linearVelocity, angularVelocity };
    const result: [string, number][] = Object.entries(groups).flatMap(([name, group]) =>
        Object.entries(group).map(([axis, value]): [string, number] => [
            `${name}.${axis}`,
            value ?? NaN,
        ]),
    );
    if (!feature) return result;
    // Feature manifests name fields as nav_msgs/Odometry does.
    const message = {
        ...groups,
        pose: { pose: { position, orientation } },
        twist: { twist: { linear: linearVelocity, angular: angularVelocity } },
    };
    for (const { id, topicAdapterId, fieldPath } of feature.metricAdapters) {
        const adapter = feature.topicAdapters.find((entry) => entry.id === topicAdapterId);
        if (adapter?.topic !== topic || adapter?.messageType !== "nav_msgs/msg/Odometry") continue;
        const value = fieldPath.reduce<unknown>(
            (part, name) =>
                typeof part === "object" && part !== null && Object.hasOwn(part, name)
                    ? (part as Record<string, unknown>)[name]
                    : undefined,
            message,
        );
        result.push([id, typeof value === "number" ? value : NaN]);
    }
    return result;
}

export function toPose(value: (metric: string) => number): Pose | null {
    const position = [..."xyz"].map((axis) => value(`position.${axis}`));
    const orientation = [..."xyzw"].map((axis) => value(`orientation.${axis}`));
    // A planar robot often leaves z out. Without x or y there is nothing to show.
    if (!Number.isFinite(position[2])) position[2] = 0;
    if (!position.every(Number.isFinite)) return null;
    const usable = orientation.every(Number.isFinite) && Math.hypot(...orientation) > 0.1;
    return {
        position: position as Pose["position"],
        orientation: (usable ? orientation : [0, 0, 0, 1]) as Pose["orientation"],
    };
}
