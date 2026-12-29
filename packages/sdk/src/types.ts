export type RuntimeState = "RUNNING" | "STOPPED" | "FAILED";

export interface SdkOptions {
    /** 0 to 232. The ROS_DOMAIN_ID variable is not used. */
    domainId: number;
    /** Samples that may wait for the JS thread. A full queue drops new samples. Default 1024. */
    queueCapacity?: number;
}

export interface TopicInfo {
    name: string;
    types: string[];
}

export interface QosProfile {
    /** Default "reliable". */
    reliability?: "reliable" | "best_effort";
    /** Default "volatile". */
    durability?: "volatile" | "transient_local";
    /** History depth of the DDS reader. Default 10. */
    depth?: number;
}

/** The clock that wrote header.stamp. ROS does not tell, so the caller has to know it. */
export type SourceClock = "unknown" | "ros" | "system";

export interface SubscriptionSpec {
    topic: string;
    qos: QosProfile;
    /** Default "unknown". */
    sourceClock?: SourceClock;
}

export interface Vector3 {
    x: number;
    y: number;
    z: number;
}

export interface Quaternion extends Vector3 {
    w: number;
}

export interface OdometrySample {
    subscriptionId: number;
    /** Per subscription, from 1. A gap means that samples were dropped or rejected. */
    sequence: number;
    /** header.stamp, or null when it is 0. */
    sourceTime: { sec: number; nanosec: number } | null;
    sourceClock: SourceClock;
    receivedUnixNs: bigint;
    /** Comparable with process.hrtime.bigint() on the same host. Do not store it. */
    receivedMonoNs: bigint;
    frameId: string;
    childFrameId: string;
    position: Vector3;
    orientation: Quaternion;
    linearVelocity: Vector3;
    angularVelocity: Vector3;
}

/** The subscription and queue values describe the latest subscription, also after it ended. */
export interface SdkDiagnostics {
    state: RuntimeState;
    lastError: string | null;
    /** 0 when nothing was subscribed yet. */
    subscriptionId: number;
    /** Messages that arrived from DDS. Equals the last sequence. */
    received: number;
    /** Messages refused because a frame name is too long. */
    rejected: number;
    /** Samples lost because the queue was full. */
    dropped: number;
    queueSize: number;
    queueCapacity: number;
    queueHighWaterMark: number;
    matchedPublishers: number;
    /** Publishers that were found but whose QoS does not fit the subscription. */
    incompatibleQos: number;
}
