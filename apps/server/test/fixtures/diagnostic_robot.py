"""A robot that maps nothing but believes in a map: diagnostic_robot.py <directory for the map>.

It drives a circle in a room and publishes /odom, /tf, /tf_static, /scan, /cmd_vel and
/local_costmap/costmap. A line on stdin makes its localization jump by 0.6 m. Prints "ready" and
"jumped", and ends when stdin closes. The map that it writes is room.yaml and room.pgm.
"""

import math
import sys
import threading
from pathlib import Path

import numpy as np
import rclpy
from geometry_msgs.msg import TransformStamped, Twist
from nav_msgs.msg import OccupancyGrid, Odometry
from rclpy.executors import ExternalShutdownException
from rclpy.qos import DurabilityPolicy, QoSProfile
from sensor_msgs.msg import LaserScan
from tf2_msgs.msg import TFMessage

SPEED, RADIUS, BEAMS, RESOLUTION = 0.4, 1.0, 180, 0.05
# x0, y0, x1, y1 of walls and of a cabinet, in the map
WALLS = np.array(
    [
        (0, 0, 9, 0), (9, 0, 9, 6), (9, 6, 0, 6), (0, 6, 0, 0),
        (6, 0, 6, 1.5), (6, 1.5, 7.5, 1.5), (7.5, 1.5, 7.5, 0),
    ],
    float,
)  # fmt: skip


def cast(x, y, yaw):
    angles = yaw - math.pi + np.arange(BEAMS) * 2 * math.pi / BEAMS
    dx, dy = np.cos(angles)[:, None], np.sin(angles)[:, None]
    x0, y0, x1, y1 = WALLS.T
    ex, ey = x1 - x0, y1 - y0
    cross = dx * ey - dy * ex
    with np.errstate(divide="ignore", invalid="ignore"):
        r = ((x0 - x) * ey - (y0 - y) * ex) / cross
        s = ((x0 - x) * dy - (y0 - y) * dx) / cross
    r[~((r > 0) & (s >= 0) & (s <= 1))] = np.inf
    return r.min(axis=1)


def write_map(directory):
    margin = 1.0
    size = (round((6 + 2 * margin) / RESOLUTION), round((9 + 2 * margin) / RESOLUTION))
    y, x = (np.indices(size) + 0.5) * RESOLUTION - margin
    image = np.full(size, 205, np.uint8)
    image[(x > 0) & (x < 9) & (y > 0) & (y < 6)] = 254
    image[(x > 6) & (x < 7.5) & (y < 1.5)] = 205
    for x0, y0, x1, y1 in WALLS:
        low_x, high_x, low_y, high_y = min(x0, x1), max(x0, x1), min(y0, y1), max(y0, y1)
        half = RESOLUTION / 2 + 1e-6
        near = (x >= low_x - half) & (x <= high_x + half)
        image[near & (y >= low_y - half) & (y <= high_y + half)] = 0
    header = b"P5\n%d %d\n255\n" % (size[1], size[0])
    Path(directory, "room.pgm").write_bytes(header + image[::-1].tobytes())
    Path(directory, "room.yaml").write_text(
        f"image: room.pgm\nmode: trinary\nresolution: {RESOLUTION}\n"
        f"origin: [{-margin}, {-margin}, 0]\nnegate: 0\n"
        "occupied_thresh: 0.65\nfree_thresh: 0.196\n"
    )


def transform(stamp, parent, child, x, y, yaw):
    message = TransformStamped(child_frame_id=child)
    message.header.stamp, message.header.frame_id = stamp, parent
    message.transform.translation.x, message.transform.translation.y = x, y
    message.transform.rotation.z = math.sin(yaw / 2)
    message.transform.rotation.w = math.cos(yaw / 2)
    return message


class Robot:
    # Where the frame odom really is in the map
    ORIGIN = (4.0, 3.0)

    def __init__(self, node):
        self.node, self.count, self.jump = node, 0, 0.0
        self.odometry = node.create_publisher(Odometry, "/odom", 10)
        self.tf = node.create_publisher(TFMessage, "/tf", 100)
        self.scan = node.create_publisher(LaserScan, "/scan", 10)
        self.command = node.create_publisher(Twist, "/cmd_vel", 10)
        self.costmap = node.create_publisher(OccupancyGrid, "/local_costmap/costmap", 10)
        latched = QoSProfile(depth=1, durability=DurabilityPolicy.TRANSIENT_LOCAL)
        self.static = node.create_publisher(TFMessage, "/tf_static", latched)
        stamp = node.get_clock().now().to_msg()
        self.static.publish(
            TFMessage(transforms=[transform(stamp, "base_link", "laser", 0.0, 0.0, 0.0)])
        )
        node.create_timer(0.02, self.tick)

    def tick(self):
        self.count += 1
        turned = self.count * 0.02 * SPEED / RADIUS
        x, y, yaw = RADIUS * math.sin(turned), RADIUS * (1 - math.cos(turned)), turned
        stamp = self.node.get_clock().now().to_msg()
        message = Odometry(child_frame_id="base_link")
        message.header.stamp, message.header.frame_id = stamp, "odom"
        message.pose.pose.position.x, message.pose.pose.position.y = x, y
        message.pose.pose.orientation.z = math.sin(yaw / 2)
        message.pose.pose.orientation.w = math.cos(yaw / 2)
        message.twist.twist.linear.x = SPEED
        message.twist.twist.angular.z = SPEED / RADIUS
        self.odometry.publish(message)
        transforms = [transform(stamp, "odom", "base_link", x, y, yaw)]
        if self.count % 5 == 0:
            believed = (self.ORIGIN[0] + self.jump, self.ORIGIN[1])
            transforms.append(transform(stamp, "map", "odom", *believed, 0.0))
            command = Twist()
            command.linear.x, command.angular.z = SPEED, SPEED / RADIUS
            self.command.publish(command)
            scan = LaserScan()
            scan.header.stamp, scan.header.frame_id = stamp, "laser"
            scan.angle_min, scan.angle_increment = -math.pi, 2 * math.pi / BEAMS
            scan.range_min, scan.range_max = 0.1, 20.0
            scan.ranges = cast(self.ORIGIN[0] + x, self.ORIGIN[1] + y, yaw).tolist()
            self.scan.publish(scan)
        self.tf.publish(TFMessage(transforms=transforms))
        if self.count % 25 == 0:
            costmap = OccupancyGrid()
            costmap.header.stamp, costmap.header.frame_id = stamp, "odom"
            costmap.info.width = costmap.info.height = 60
            costmap.info.resolution = 0.05
            costmap.info.origin.position.x = x - 1.5
            costmap.info.origin.position.y = y - 1.5
            costmap.info.origin.orientation.w = 1.0
            costmap.data = [0] * 3600
            self.costmap.publish(costmap)


def read_commands(robot):
    for _ in sys.stdin:
        robot.jump = 0.6
        print("jumped", flush=True)
    rclpy.try_shutdown()


def main():
    write_map(sys.argv[1])
    rclpy.init(args=[])
    robot = Robot(rclpy.create_node("diagnostic_robot"))
    threading.Thread(target=read_commands, args=[robot], daemon=True).start()
    print("ready", flush=True)
    try:
        rclpy.spin(robot.node)
    except (KeyboardInterrupt, ExternalShutdownException):
        pass


if __name__ == "__main__":
    main()
