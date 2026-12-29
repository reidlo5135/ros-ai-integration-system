"""Writes a small MCAP bag with rosbag2 itself: make_bag.py <directory> <start in Unix ns>.

At start + 0, 1000 and 2000 ns there is a scan, a TF, an odometry and another TF message, in that
order and with the same time of recording.
"""

import sys

from geometry_msgs.msg import TransformStamped
from nav_msgs.msg import Odometry
from rclpy.serialization import serialize_message
from rosbag2_py import ConverterOptions, SequentialWriter, StorageOptions, TopicMetadata
from sensor_msgs.msg import LaserScan
from tf2_msgs.msg import TFMessage

path, start = sys.argv[1], int(sys.argv[2])
writer = SequentialWriter()
writer.open(StorageOptions(uri=path, storage_id="mcap"), ConverterOptions("", ""))
for i, (name, message_type) in enumerate(
    {
        "/scan": "sensor_msgs/msg/LaserScan",
        "/tf": "tf2_msgs/msg/TFMessage",
        "/odom": "nav_msgs/msg/Odometry",
    }.items()
):
    writer.create_topic(TopicMetadata(i, name, message_type, "cdr"))


def tf(child, stamp_ns, x=0.0):
    entry = TransformStamped(child_frame_id=child)
    entry.header.frame_id = "odom"
    entry.header.stamp.sec, entry.header.stamp.nanosec = divmod(stamp_ns, 10**9)
    entry.transform.translation.x = x
    return entry


for step in range(3):
    t = start + step * 1000
    odometry = Odometry(child_frame_id="base_link")
    odometry.header.frame_id = "odom"
    odometry.header.stamp.sec, odometry.header.stamp.nanosec = divmod(t, 10**9)
    odometry.pose.pose.position.x = float(step)
    odometry.pose.pose.position.y = float("nan")
    odometry.pose.pose.position.z = float("inf")
    # The stamps of base_link are (step + 1) ms old; those of sim come from another clock.
    first = [tf("base_link", t - (step + 1) * 10**6, float(step)), tf("sim", 5 * 10**9)]
    second = [tf("base_link", t, float("nan")), tf(" ", t)]
    writer.write("/scan", serialize_message(LaserScan()), t)
    writer.write("/tf", serialize_message(TFMessage(transforms=first)), t)
    writer.write("/odom", serialize_message(odometry), t)
    writer.write("/tf", serialize_message(TFMessage(transforms=second)), t)
writer.close()
