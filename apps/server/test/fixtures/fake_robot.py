"""Publishes what a moving robot does: /odom, /tf (odom -> base_link) and /tf_static (laser).

At t seconds the robot is at (t, 2t) in both odometry and TF. Every tenth TF message also has a
transform with a NaN, which a replay cannot show. Prints "ready", and ends when stdin closes.
"""

import sys
import threading

import rclpy
from geometry_msgs.msg import TransformStamped
from nav_msgs.msg import Odometry
from rclpy.executors import ExternalShutdownException
from rclpy.qos import DurabilityPolicy, QoSProfile
from tf2_msgs.msg import TFMessage

PERIOD = 0.02


def transform(stamp, parent, child, x=0.0, y=0.0):
    message = TransformStamped()
    message.header.stamp = stamp
    message.header.frame_id = parent
    message.child_frame_id = child
    message.transform.translation.x = x
    message.transform.translation.y = y
    return message


def tick():
    global count
    count += 1
    x, y = count * PERIOD, 2 * count * PERIOD
    stamp = node.get_clock().now().to_msg()
    odometry = Odometry(child_frame_id="base_link")
    odometry.header.stamp = stamp
    odometry.header.frame_id = "odom"
    odometry.pose.pose.position.x = x
    odometry.pose.pose.position.y = y
    odometry.pose.pose.position.z = float("nan")
    odometry.twist.twist.linear.x = 1.0
    odom.publish(odometry)
    transforms = [transform(stamp, "odom", "base_link", x, y)]
    if count % 10 == 0:
        transforms.append(transform(stamp, "odom", "broken", float("nan")))
    tf.publish(TFMessage(transforms=transforms))


def until_stdin_closes():
    sys.stdin.read()
    rclpy.try_shutdown()


rclpy.init()
node = rclpy.create_node("fake_robot")
odom = node.create_publisher(Odometry, "/odom", 10)
tf = node.create_publisher(TFMessage, "/tf", 100)
latched = QoSProfile(depth=1, durability=DurabilityPolicy.TRANSIENT_LOCAL)
static = node.create_publisher(TFMessage, "/tf_static", latched)
static.publish(
    TFMessage(transforms=[transform(node.get_clock().now().to_msg(), "base_link", "laser", 0.3)])
)
count = 0
node.create_timer(PERIOD, tick)
threading.Thread(target=until_stdin_closes, daemon=True).start()
print("ready", flush=True)
try:
    rclpy.spin(node)
except (KeyboardInterrupt, ExternalShutdownException):
    pass
