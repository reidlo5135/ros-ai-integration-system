"""Tells what happens in a ROS domain. Prints "ready", then one JSON line for each line on stdin:

    {"nodes": [...], "publishers": {topic: count}, "messages": count}

with everything seen since the last line. Its own node and the publishers of that are left out.
"messages" counts /odom, /tf and /tf_static. Ends when stdin closes.
"""

import json
import sys
import threading

import rclpy
from nav_msgs.msg import Odometry
from rclpy.executors import ExternalShutdownException
from rclpy.qos import DurabilityPolicy, QoSProfile, ReliabilityPolicy
from tf2_msgs.msg import TFMessage

NAME = "graph_watch"
lock = threading.Lock()
nodes, publishers, messages = set(), {}, 0


def look():
    with lock:
        nodes.update(name for name in node.get_node_names() if name != NAME)
        for topic, _ in node.get_topic_names_and_types():
            found = [i for i in node.get_publishers_info_by_topic(topic) if i.node_name != NAME]
            if found:
                publishers[topic] = max(publishers.get(topic, 0), len(found))


def on_message(_):
    global messages
    with lock:
        messages += 1


def commands():
    global messages
    for _ in sys.stdin:
        with lock:
            print(
                json.dumps(
                    {"nodes": sorted(nodes), "publishers": publishers, "messages": messages}
                ),
                flush=True,
            )
            nodes.clear()
            publishers.clear()
            messages = 0
    rclpy.try_shutdown()


rclpy.init()
node = rclpy.create_node(NAME)
volatile = QoSProfile(depth=100, reliability=ReliabilityPolicy.BEST_EFFORT)
latched = QoSProfile(depth=10, durability=DurabilityPolicy.TRANSIENT_LOCAL)
subscriptions = [
    node.create_subscription(Odometry, "/odom", on_message, volatile),
    node.create_subscription(TFMessage, "/tf", on_message, volatile),
    node.create_subscription(TFMessage, "/tf_static", on_message, latched),
]
node.create_timer(0.02, look)
threading.Thread(target=commands, daemon=True).start()
print("ready", flush=True)
try:
    rclpy.spin(node)
except (KeyboardInterrupt, ExternalShutdownException):
    pass
