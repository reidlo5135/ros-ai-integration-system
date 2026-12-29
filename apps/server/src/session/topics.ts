import type { TopicRegistry } from "@rais/contracts";
import { newId } from "../common/ids.js";
import type { ConnectionProfile } from "../config.js";
import { OBSERVED_SOURCES } from "../blackbox/nav2-monitor.js";

type TopicSpec = Pick<TopicRegistry, "name" | "messageType" | "qos">;

const SENSOR_QOS = { reliability: "best_effort", durability: "volatile", depth: 50 } as const;
const LATCHED_QOS = { reliability: "reliable", durability: "transient_local", depth: 10 } as const;

/** Every topic a session reads or records. The odometry topic is the first one. */
export function topicsOf({ odometry, nav2, recordTopics }: ConnectionProfile): TopicSpec[] {
    const topics: TopicSpec[] = [
        { name: odometry.topic, messageType: "nav_msgs/msg/Odometry", qos: odometry.qos },
    ];
    for (const name of nav2?.actionStatusTopics ?? []) {
        topics.push({ name, messageType: "action_msgs/msg/GoalStatusArray", qos: LATCHED_QOS });
    }
    for (const { setting, messageType } of Object.values(OBSERVED_SOURCES)) {
        const name = nav2?.[setting];
        if (name !== undefined) topics.push({ name, messageType, qos: SENSOR_QOS });
    }
    if (nav2?.tfTopic !== undefined) {
        const name = `${nav2.tfTopic}_static`;
        topics.push({ name, messageType: "tf2_msgs/msg/TFMessage", qos: LATCHED_QOS });
    }
    for (const topic of recordTopics) topics.push({ ...topic, qos: SENSOR_QOS });
    return topics.filter(({ name }, i) => topics.findIndex((topic) => topic.name === name) === i);
}

export function registerTopics(sessionId: string, profile: ConnectionProfile): TopicRegistry[] {
    return topicsOf(profile).map((topic) => ({
        ...topic,
        id: newId("top"),
        sessionId,
        unit: null,
    }));
}
