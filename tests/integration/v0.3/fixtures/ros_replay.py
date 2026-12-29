"""Publish a synthetic /odom + TF stream, or independently observe the isolated domain."""

import json
import select
import sys
import time

import rclpy
from geometry_msgs.msg import TransformStamped
from nav_msgs.msg import Odometry
from rclpy.qos import DurabilityPolicy, QoSProfile, ReliabilityPolicy
from tf2_msgs.msg import TFMessage

TOPICS = {"/odom": Odometry, "/tf": TFMessage, "/tf_static": TFMessage}


def alive():
    ready, _, _ = select.select([sys.stdin], [], [], 0)
    return not ready or bool(sys.stdin.read(1))


def edge(stamp, parent, child, xyz):
    value = TransformStamped()
    value.header.stamp = stamp
    value.header.frame_id = parent
    value.child_frame_id = child
    value.transform.translation.x, value.transform.translation.y, value.transform.translation.z = (
        xyz
    )
    value.transform.rotation.w = 1.0
    return value


def publish(node):
    odom = node.create_publisher(Odometry, "/odom", 10)
    tf = node.create_publisher(TFMessage, "/tf", 10)
    latched = QoSProfile(depth=10, durability=DurabilityPolicy.TRANSIENT_LOCAL)
    static = node.create_publisher(TFMessage, "/tf_static", latched)
    now = node.get_clock().now().to_msg()
    static.publish(TFMessage(transforms=[edge(now, "base_link", "lidar_link", (0.2, 0.0, 0.28))]))
    print(json.dumps({"ready": True}), flush=True)
    tick = 0
    while alive():
        tick += 1
        now = node.get_clock().now().to_msg()
        message = Odometry()
        message.header.stamp = now
        message.header.frame_id = "odom"
        message.child_frame_id = "base_link"
        message.pose.pose.orientation.w = 1.0
        message.pose.pose.position.x = tick * 0.01
        odom.publish(message)
        tf.publish(
            TFMessage(
                transforms=[
                    edge(now, "map", "odom", (0.0, 0.0, 0.0)),
                    edge(now, "odom", "base_link", (message.pose.pose.position.x, 0.0, 0.0)),
                    edge(now, "base_link", "left_wheel", (0.0, 0.3, -0.05)),
                    edge(now, "base_link", "right_wheel", (0.0, -0.3, -0.05)),
                    edge(now, "base_link", "payload_link", (-0.1, 0.0, 0.25)),
                ]
            )
        )
        time.sleep(0.025)


def observe(node, wait_for_live):
    counts = dict.fromkeys(TOPICS, 0)
    qos = QoSProfile(depth=50, reliability=ReliabilityPolicy.BEST_EFFORT)

    def add(topic):
        def count(_message):
            counts[topic] += 1

        return count

    subs = [node.create_subscription(msg, topic, add(topic), qos) for topic, msg in TOPICS.items()]

    def publishers():
        return {
            (name, item.node_name, bytes(item.endpoint_gid).hex())
            for name, _ in node.get_topic_names_and_types()
            for item in node.get_publishers_info_by_topic(name)
        }

    baseline = set()
    cutoff = time.monotonic() + (12 if wait_for_live else 3)
    while time.monotonic() < cutoff:
        rclpy.spin_once(node, timeout_sec=0.04)
        baseline |= publishers()
        if wait_for_live and counts["/odom"] and counts["/tf"]:
            break
    assert len(subs) == len(TOPICS)
    new = set()
    print(
        json.dumps(
            {
                "ready": True,
                "counts": counts,
                "watchedPublishers": [row for row in baseline if row[0] in TOPICS],
            }
        ),
        flush=True,
    )
    while alive():
        rclpy.spin_once(node, timeout_sec=0.04)
        new |= publishers() - baseline
    print(json.dumps({"counts": counts, "newPublishers": sorted(new)}), flush=True)


def main():
    rclpy.init(args=[])
    mode = sys.argv[1]
    node = rclpy.create_node(f"rais_studio_fixture_{mode}")
    try:
        if mode == "publish":
            publish(node)
        else:
            observe(node, wait_for_live=mode == "observe_live")
    finally:
        node.destroy_node()
        rclpy.shutdown()


if __name__ == "__main__":
    main()
