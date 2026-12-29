"""A robot whose faults can be switched on: faulty_robot.py <directory for the maps>.

It drives a circle in the room of apps/server/test/fixtures/diagnostic_robot.py and publishes what that
robot does. Every line on stdin is one of MODES and is answered on stdout. It ends when stdin closes.
The maps are room (as the room is), ghost, double and skew, each a .yaml with its .pgm.
"""

import math
import sys
import threading
from pathlib import Path

import numpy as np
import rclpy
from rclpy.executors import ExternalShutdownException

sys.path.insert(0, str(Path(__file__).parents[4] / "apps/server/test/fixtures"))
from diagnostic_robot import BEAMS, RESOLUTION, SPEED, Robot, cast, transform, write_map
from geometry_msgs.msg import Twist
from nav_msgs.msg import OccupancyGrid, Odometry
from sensor_msgs.msg import LaserScan
from tf2_msgs.msg import TFMessage

MODES = (
    "cruise",
    "slip",  # the wheels deliver a quarter of the command
    "oscillate",  # turns left and right and gets nowhere
    "tight",  # the costmap has no way out
    "silent",  # no scans
    "lost",  # localization jumps by 0.6 m, and stays there
)
STEP = 0.02


def write_maps(directory: str):
    write_map(directory)
    room = Path(directory, "room.pgm").read_bytes()
    parts = room.split(b"\n", 3)
    width, height = map(int, parts[1].split())
    header, pixels = b"\n".join(parts[:3]) + b"\n", np.frombuffer(parts[3], np.uint8)
    yaml = Path(directory, "room.yaml").read_text()
    y, x = (np.indices((height, width)) + 0.5) * RESOLUTION - 1.0

    def near_line(x0, y0, x1, y1):
        length = math.hypot(x1 - x0, y1 - y0)
        ux, uy = (x1 - x0) / length, (y1 - y0) / length
        along = (x - x0) * ux + (y - y0) * uy
        across = np.abs((y - y0) * ux - (x - x0) * uy)
        return (along >= 0) & (along <= length) & (across <= 0.5 * RESOLUTION + 1e-6)

    box = (abs(x - 7.0) < 0.3) & (abs(y - 3.8) < 0.3)
    drawn = {
        "ghost": box & ~((abs(x - 7.0) < 0.2) & (abs(y - 3.8) < 0.2)),
        "double": near_line(1.0, 5.7, 5.5, 5.7),
        "skew": near_line(1.0, 4.6, 6.0, 5.04),
    }
    for name, extra in drawn.items():
        image = pixels.reshape(height, width)[::-1].copy()
        image[extra] = 0
        Path(directory, f"{name}.pgm").write_bytes(header + image[::-1].tobytes())
        Path(directory, f"{name}.yaml").write_text(yaml.replace("room.pgm", f"{name}.pgm"))


class FaultyRobot(Robot):
    def __init__(self, node):
        self.mode, self.x, self.y, self.yaw = "cruise", 0.0, 0.0, 0.0
        super().__init__(node)

    def wanted(self):
        if self.mode == "oscillate":
            return 0.05, 1.2 * math.cos(2 * math.pi * self.count * STEP / 1.5)
        return SPEED, SPEED

    def tick(self):
        self.count += 1
        wanted = self.wanted()
        v, w = (value * (0.25 if self.mode == "slip" else 1.0) for value in wanted)
        self.x += v * math.cos(self.yaw) * STEP
        self.y += v * math.sin(self.yaw) * STEP
        self.yaw += w * STEP
        stamp = self.node.get_clock().now().to_msg()
        message = Odometry(child_frame_id="base_link")
        message.header.stamp, message.header.frame_id = stamp, "odom"
        message.pose.pose.position.x, message.pose.pose.position.y = self.x, self.y
        message.pose.pose.orientation.z = math.sin(self.yaw / 2)
        message.pose.pose.orientation.w = math.cos(self.yaw / 2)
        message.twist.twist.linear.x, message.twist.twist.angular.z = v, w
        self.odometry.publish(message)
        transforms = [transform(stamp, "odom", "base_link", self.x, self.y, self.yaw)]
        if self.count % 5 == 0:
            x, y = self.ORIGIN
            jump = 0.6 if self.mode == "lost" else 0.0
            transforms.append(transform(stamp, "map", "odom", x + jump, y, 0.0))
            command = Twist()
            command.linear.x, command.angular.z = wanted
            self.command.publish(command)
            if self.mode != "silent":
                self.scan.publish(self.look(stamp, x + self.x, y + self.y))
        self.tf.publish(TFMessage(transforms=transforms))
        if self.count % 25 == 0:
            self.costmap.publish(self.surroundings(stamp))

    def look(self, stamp, x, y):
        scan = LaserScan()
        scan.header.stamp, scan.header.frame_id = stamp, "laser"
        scan.angle_min, scan.angle_increment = -math.pi, 2 * math.pi / BEAMS
        scan.range_min, scan.range_max = 0.1, 20.0
        scan.ranges = cast(x, y, self.yaw).tolist()
        return scan

    def surroundings(self, stamp):
        costmap = OccupancyGrid()
        costmap.header.stamp, costmap.header.frame_id = stamp, "odom"
        costmap.info.width = costmap.info.height = 60
        costmap.info.resolution = 0.05
        costmap.info.origin.position.x = self.x - 1.5
        costmap.info.origin.position.y = self.y - 1.5
        costmap.info.origin.orientation.w = 1.0
        cost = np.zeros((60, 60), int)
        if self.mode == "tight":
            rows, columns = np.indices(cost.shape) + 0.5
            away = np.hypot(rows - 30, columns - 30) * 0.05
            cost[:] = np.where(away > 0.5, 100, np.where(away > 0.25, 99, 90))
        costmap.data = cost.ravel().tolist()
        return costmap


def read_modes(robot):
    for text in sys.stdin:
        if text.strip() not in MODES:
            print(f"unknown mode {text.strip()}", flush=True)
            continue
        robot.mode = text.strip()
        print(robot.mode, flush=True)
    rclpy.try_shutdown()


def main():
    write_maps(sys.argv[1])
    rclpy.init(args=[])
    robot = FaultyRobot(rclpy.create_node("faulty_robot"))
    threading.Thread(target=read_modes, args=[robot], daemon=True).start()
    print("ready", flush=True)
    try:
        rclpy.spin(robot.node)
    except (KeyboardInterrupt, ExternalShutdownException):
        pass


if __name__ == "__main__":
    main()
