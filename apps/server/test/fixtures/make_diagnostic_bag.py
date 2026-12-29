"""Writes an MCAP bag with exact values: make_diagnostic_bag.py <directory> <start in Unix ns>.

For 10 s a robot drives along x of the frame odom with 1 m/s. odom lies at (10, 20) in the map, turned
by 90 degrees; from second 6 on it is 0.5 m further along y, which is 0.5 m further for the robot.
The laser hangs upside down, 0.2 m in front of base_link. Localization stamps its transforms 1 s
ahead, as AMCL does. No scan arrives between second 7 and 9.
"""

import math
import sys

from geometry_msgs.msg import TransformStamped, TwistStamped
from nav_msgs.msg import OccupancyGrid, Odometry
from rclpy.serialization import serialize_message
from rosbag2_py import ConverterOptions, SequentialWriter, StorageOptions, TopicMetadata
from sensor_msgs.msg import LaserScan
from tf2_msgs.msg import TFMessage

path, start = sys.argv[1], int(sys.argv[2])
writer = SequentialWriter()
writer.open(StorageOptions(uri=path, storage_id="mcap"), ConverterOptions("", ""))
for i, (name, message_type) in enumerate(
    {
        "/tf_static": "tf2_msgs/msg/TFMessage",
        "/tf": "tf2_msgs/msg/TFMessage",
        "/odom": "nav_msgs/msg/Odometry",
        "/scan": "sensor_msgs/msg/LaserScan",
        "/cmd_vel": "geometry_msgs/msg/TwistStamped",
        "/map": "nav_msgs/msg/OccupancyGrid",
        "/local_costmap/costmap": "nav_msgs/msg/OccupancyGrid",
    }.items()
):
    writer.create_topic(TopicMetadata(i, name, message_type, "cdr"))


def stamped(message, frame, t):
    message.header.frame_id = frame
    message.header.stamp.sec, message.header.stamp.nanosec = divmod(t, 10**9)
    return message


def transform(parent, child, t, x, y, yaw=0.0, roll=0.0):
    entry = stamped(TransformStamped(child_frame_id=child), parent, t)
    entry.transform.translation.x, entry.transform.translation.y = x, y
    rotation = entry.transform.rotation
    rotation.x = math.sin(roll / 2)
    rotation.z = math.sin(yaw / 2)
    rotation.w = math.cos(yaw / 2) * math.cos(roll / 2)
    return entry


def write(topic, message, t):
    writer.write(topic, serialize_message(message), t)


# Leading slashes are an old custom that some drivers still have.
mount = transform("/base_link", "/laser", start, 0.2, 0.0, roll=math.pi)
write("/tf_static", TFMessage(transforms=[mount]), start)
building = stamped(OccupancyGrid(), "map", start)
building.info.width = building.info.height = 1
building.info.resolution = 1.0
building.data = [0]
write("/map", building, start)

for step in range(201):
    t = start + step * 50_000_000
    x = step * 0.05
    pose = transform("odom", "base_link", t, x, 0.0)
    write("/tf", TFMessage(transforms=[pose]), t)
    odometry = stamped(Odometry(child_frame_id="base_link"), "odom", t)
    odometry.pose.pose.position.x = x
    odometry.pose.pose.orientation.w = 1.0
    odometry.twist.twist.linear.x = 1.0
    write("/odom", odometry, t)
    if step % 2 == 0:
        shift = 0.5 if step >= 120 else 0.0
        ahead = transform("map", "odom", t + 10**9, 10.0, 20.0 + shift, yaw=math.pi / 2)
        write("/tf", TFMessage(transforms=[ahead]), t)
        command = stamped(TwistStamped(), "base_link", t)
        command.twist.linear.x = 1.1
        write("/cmd_vel", command, t)
    if step % 4 == 2 and not 140 <= step < 180:
        # Between two transforms of odom -> base_link
        scan = stamped(LaserScan(), "laser", t - 25_000_000)
        scan.angle_min, scan.angle_increment = -math.pi / 2, math.pi / 4
        scan.range_min, scan.range_max = 0.1, 10.0
        scan.ranges = [1.0, 2.0, float("inf"), float("nan"), 0.05]
        write("/scan", scan, t)
    if step % 10 == 0:
        costmap = stamped(OccupancyGrid(), "odom", t)
        costmap.info.width, costmap.info.height = 60, 40
        costmap.info.resolution = 0.1
        costmap.info.origin.position.x, costmap.info.origin.position.y = x - 3.0, -2.0
        costmap.info.origin.orientation.w = 1.0
        # Lethal in front of the robot, from 0.5 m on
        costmap.data = [100 if column >= 35 else 0 for _ in range(40) for column in range(60)]
        write("/local_costmap/costmap", costmap, t)
writer.close()
