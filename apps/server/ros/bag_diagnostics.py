"""Takes from a bag what services/ai needs to judge a SLAM map or a Nav2 abort.

Like mcap_reader.py, which calls it, this only reads a file and never touches a ROS domain.
"""

import math

import numpy as np
from rclpy.serialization import deserialize_message
from rosbag2_py import StorageFilter
from rosidl_runtime_py.utilities import get_message

LASER, TF = "sensor_msgs/msg/LaserScan", "tf2_msgs/msg/TFMessage"
ODOMETRY, GRID = "nav_msgs/msg/Odometry", "nav_msgs/msg/OccupancyGrid"
TWISTS = ("geometry_msgs/msg/Twist", "geometry_msgs/msg/TwistStamped")
MAP = "map"
MAX_SAMPLES = 2000
MAX_COSTMAP_SIDE = 160
COSTMAP_REACH = 2.0  # m around the robot
MAX_TF_AGE = 0.5  # s. Further than this from its neighbours, a transform is not known.


class Transform:
    """Rotation and translation in 3D, because sensors may hang upside down."""

    def __init__(self, rotation, translation):
        self.rotation, self.translation = rotation, translation

    @classmethod
    def of(cls, q, t):
        """None for a quaternion or position that means nothing."""
        q = np.asarray(q, float)
        size = np.linalg.norm(q)
        if not np.isfinite([*q, *t]).all() or size < 1e-6:
            return None
        x, y, z, w = q / size
        rotation = np.array(
            [
                [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
                [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
                [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
            ]
        )
        return cls(rotation, np.asarray(t, float))

    def __matmul__(self, other):
        return Transform(
            self.rotation @ other.rotation, self.rotation @ other.translation + self.translation
        )

    def pose(self):
        yaw = math.atan2(self.rotation[1, 0], self.rotation[0, 0])
        return {"x": float(self.translation[0]), "y": float(self.translation[1]), "yaw": yaw}


class Edge:
    """All transforms from one parent to one child."""

    def __init__(self, parent):
        self.parent = parent
        self.stamps, self.times, self.values = [], [], []

    def add(self, stamp, t, value):
        self.stamps.append(stamp)
        self.times.append(t)
        self.values.append(value)

    def finish(self):
        self.times, self.values = np.array(self.times), np.array(self.values)
        self.by_stamp = np.argsort(self.stamps, kind="stable")
        self.stamps = np.array(self.stamps)[self.by_stamp]

    def transform(self, values):
        return Transform.of(values[3:], values[:3])

    def known_at(self, t):
        """What had been received by then."""
        i = np.searchsorted(self.times, t, side="right") - 1
        return self.transform(self.values[i]) if i >= 0 else None

    def at(self, stamp):
        i = int(np.searchsorted(self.stamps, stamp))
        low, high = max(0, i - 1), min(i, len(self.stamps) - 1)
        a, b = self.values[self.by_stamp[low]], self.values[self.by_stamp[high]].copy()
        before, after = (stamp - self.stamps[low]) / 1e9, (self.stamps[high] - stamp) / 1e9
        if min(abs(before), abs(after)) > MAX_TF_AGE:
            return None
        share = min(1.0, max(0.0, before / (before + after))) if before + after > 0 else 0.0
        if a[3:] @ b[3:] < 0:
            b[3:] *= -1
        return self.transform(a + share * (b - a))


def nanoseconds(stamp):
    return stamp.sec * 10**9 + stamp.nanosec


def frame(name):
    return name.strip().lstrip("/")


class Diagnostics:
    def __init__(self, reader):
        self.reader = reader
        self.types = {topic.name: topic.type for topic in reader.get_all_topics_and_types()}
        self.counts = {
            topic.topic_metadata.name: topic.message_count
            for topic in reader.get_metadata().topics_with_message_count
        }

    def pick(self, types, wanted=None, prefer=""):
        """The configured topic if it was recorded, else the one that looks most like it."""
        names = [
            name for name, kind in self.types.items() if kind in types and self.counts.get(name)
        ]
        if wanted in names:
            return wanted
        return min(names, key=lambda name: (prefer not in name, len(name), name), default=None)

    def read(self, topics, start=0, end=None):
        topics = [topic for topic in topics if topic]
        if not topics:
            return
        self.reader.set_filter(StorageFilter(topics=topics))
        self.reader.seek(start)
        while self.reader.has_next():
            topic, data, t = self.reader.read_next()
            if end is not None and t >= end:
                return
            yield topic, data, t

    def message(self, topic, data):
        return deserialize_message(data, get_message(self.types[topic]))

    def tf_topics(self):
        return [name for name, kind in self.types.items() if kind == TF]

    # A SLAM map

    def scans(self, request):
        """Some scans of the whole bag, with the pose of the sensor in the map."""
        topic = self.pick((LASER,), request["scanTopic"], "scan")
        if topic is None:
            return {"scans": [], "from": None, "to": None, "missing": ["laser scans"]}
        stride = math.ceil(self.counts[topic] / request["maxScans"])
        chosen, edges, count = [], {}, 0
        for name, data, t in self.read([topic, *self.tf_topics()]):
            if name == topic:
                if count % stride == 0:
                    chosen.append((t, self.message(name, data)))
                count += 1
                continue
            for entry in self.message(name, data).transforms:
                value, turn = entry.transform.translation, entry.transform.rotation
                child = frame(entry.child_frame_id)
                key = (child, name.endswith("_static"))
                parent = frame(entry.header.frame_id)
                if key not in edges or edges[key].parent != parent:
                    edges[key] = Edge(parent)
                edges[key].add(
                    nanoseconds(entry.header.stamp),
                    t,
                    (value.x, value.y, value.z, turn.x, turn.y, turn.z, turn.w),
                )
        for edge in edges.values():
            edge.finish()

        result, lost = [], 0
        for t, scan in chosen:
            pose = self.sensor(
                edges, frame(scan.header.frame_id), nanoseconds(scan.header.stamp), t
            )
            step = math.ceil(len(scan.ranges) / request["maxBeams"])
            if (
                pose is None
                or step == 0
                or not math.isfinite(scan.angle_min + scan.angle_increment)
            ):
                lost += 1
                continue
            sign = 1 if pose.rotation[2, 2] >= 0 else -1  # upside down, it turns the other way
            result.append(
                {
                    "t": t,
                    "sensor": pose.pose(),
                    "angleMinRad": sign * scan.angle_min,
                    "angleIncrementRad": sign * step * scan.angle_increment,
                    "rangesM": [
                        round(r, 3) if self.is_hit(scan, r) and round(r, 3) > 0 else None
                        for r in scan.ranges[::step]
                    ],
                }
            )
        missing = []
        if lost > 0:
            missing.append(f"pose in the frame {MAP} of {lost} of {len(chosen)} scans")
        times = [scan.pop("t") for scan in result]
        return {
            "scans": [
                {"recordedAtS": (t - times[0]) / 1e9, **scan}
                for t, scan in zip(times, result, strict=True)
            ],
            "from": str(times[0]) if times else None,
            "to": str(times[-1]) if times else None,
            "missing": missing,
        }

    @staticmethod
    def is_hit(scan, r):
        return math.isfinite(r) and scan.range_min <= r <= scan.range_max

    @staticmethod
    def sensor(edges, name, stamp, t):
        """From the frame of the sensor up to the map. None if there is no way."""
        result = Transform(np.eye(3), np.zeros(3))
        for _ in range(50):
            if name == MAP:
                return result
            moving, fixed = edges.get((name, False)), edges.get((name, True))
            edge = moving or fixed
            if edge is None:
                return None
            # Localization stamps its corrections ahead of time, so they count when they arrive.
            step = edge.at(stamp) if moving and edge.parent != MAP else edge.known_at(t)
            if step is None and fixed is not None and moving is None:
                step = edge.transform(edge.values[0])  # recorded late, but it was always so
            if step is None:
                return None
            result = step @ result
            name = edge.parent
        return None

    # A Nav2 abort

    def window(self, request):
        start, end, trigger = (int(request[key]) for key in ("from", "to", "trigger"))
        odometry = self.pick((ODOMETRY,), request["odometryTopic"], "odom")
        scan = self.pick((LASER,), request["scanTopic"], "scan")
        costmap = self.pick((GRID,), request["costmapTopic"], "local_costmap")
        if costmap != request["costmapTopic"] and "local_costmap" not in (costmap or ""):
            costmap = None  # a map of the building is no local costmap
        command = self.pick(TWISTS, "/cmd_vel", "cmd_vel")

        times = {name: [] for name in (odometry, scan, costmap, command) if name}
        edges = {}  # the times of every moving transform
        poses, commands, corrections, scans = [], [], [], []
        odometry_frame = None
        last_costmap = None
        for topic, data, t in self.read([*times, *self.tf_topics()], start, end):
            offset = (t - trigger) / 1e9
            if topic in times:
                times[topic].append(offset)
            if topic == costmap:
                if t <= trigger:
                    last_costmap = (offset, data)  # only the last one is worth reading
                continue
            message = self.message(topic, data)
            if topic == odometry:
                pose, twist = message.pose.pose, message.twist.twist
                here = Transform.of(
                    [getattr(pose.orientation, key) for key in "xyzw"],
                    [pose.position.x, pose.position.y, 0.0],
                )
                if here and math.isfinite(twist.linear.x) and math.isfinite(twist.angular.z):
                    motion = {"linearMps": twist.linear.x, "angularRps": twist.angular.z}
                    poses.append({"offsetS": offset, **here.pose(), **motion})
                    odometry_frame = frame(message.header.frame_id)
            elif topic == command:
                twist = getattr(message, "twist", message)
                if math.isfinite(twist.linear.x) and math.isfinite(twist.angular.z):
                    motion = {"linearMps": twist.linear.x, "angularRps": twist.angular.z}
                    commands.append({"offsetS": offset, **motion})
            elif topic == scan:
                scans.append({"offsetS": offset, **self.summary(message)})
            elif not topic.endswith("_static"):
                for entry in message.transforms:
                    parent, child = frame(entry.header.frame_id), frame(entry.child_frame_id)
                    edges.setdefault((parent, child), []).append(offset)
                    if parent != MAP:
                        continue
                    value, turn = entry.transform.translation, entry.transform.rotation
                    here = Transform.of(
                        (turn.x, turn.y, turn.z, turn.w), (value.x, value.y, value.z)
                    )
                    if here:
                        corrections.append((child, {"offsetS": offset, **here.pose()}))

        streams = [
            self.stream(kind, name, times[name], (start - trigger) / 1e9)
            for kind, name in (
                ("odometry", odometry),
                ("scan", scan),
                ("costmap", costmap),
                ("command", command),
            )
            if name
        ]
        streams += [
            self.stream("tf", f"{parent} -> {child}", offsets, None)
            for (parent, child), offsets in sorted(edges.items())
        ]
        # Robots without a filter publish map -> base_link. That is no correction of the odometry.
        localization = [pose for child, pose in corrections if child == odometry_frame]
        if not localization and odometry_frame:
            localization = self.fixed_map(odometry_frame, end, (start - trigger) / 1e9)
        grid = None
        if last_costmap and poses:
            offset, data = last_costmap
            grid = self.costmap(
                offset, self.message(costmap, data), poses, localization, odometry_frame
            )
        found = {
            "odometry": poses,
            "velocity commands": commands,
            f"corrections of the localization ({MAP} -> odometry)": localization,
            "laser scans": scans,
            "local costmap": grid,
        }
        return {
            "streams": streams,
            "odometry": thin(poses),
            "command": thin(commands),
            "localization": thin(localization),
            "scans": thin(scans),
            "costmap": grid,
            "missing": [name for name, values in found.items() if not values],
        }

    def fixed_map(self, child, end, offset):
        """A map -> odom that never changes is sent once, long before the abort."""
        found = []
        topics = [name for name in self.tf_topics() if name.endswith("_static")]
        for topic, data, _ in self.read(topics, 0, end):
            for entry in self.message(topic, data).transforms:
                value, turn = entry.transform.translation, entry.transform.rotation
                here = Transform.of((turn.x, turn.y, turn.z, turn.w), (value.x, value.y, value.z))
                names = (frame(entry.header.frame_id), frame(entry.child_frame_id))
                if here and names == (MAP, child):
                    found = [{"offsetS": offset, **here.pose()}]
        return found

    @staticmethod
    def stream(kind, name, offsets, start):
        past = [offset for offset in offsets if offset <= 0]
        gaps = np.diff([*past, 0.0])
        longest = float(gaps.max()) if past else -start if start is not None else None
        return {
            "kind": kind,
            "name": name,
            "sampleCount": len(offsets),
            "maxGapS": longest,
            "typicalGapS": float(np.median(gaps)) if past else None,
        }

    def summary(self, scan):
        ranges = np.array(scan.ranges, float)
        hits = ranges[np.isfinite(ranges) & (ranges >= scan.range_min) & (ranges <= scan.range_max)]
        return {
            "validRatio": len(hits) / len(ranges) if len(ranges) > 0 else 0.0,
            "nearestM": float(np.percentile(hits, 2)) if len(hits) > 0 else None,
        }

    @staticmethod
    def costmap(offset, message, poses, localization, odometry_frame):
        """The part around the robot. None if the robot cannot be found in it."""
        info = message.info
        origin = Transform.of(
            [getattr(info.origin.orientation, key) for key in "xyzw"],
            [info.origin.position.x, info.origin.position.y, 0.0],
        )
        robot = min(poses, key=lambda pose: abs(pose["offsetS"] - offset))
        x, y, yaw = robot["x"], robot["y"], robot["yaw"]
        name = frame(message.header.frame_id)
        if name == MAP and name != odometry_frame:
            if not localization:
                return None
            shift = min(localization, key=lambda pose: abs(pose["offsetS"] - offset))
            c, s = math.cos(shift["yaw"]), math.sin(shift["yaw"])
            x, y = shift["x"] + c * x - s * y, shift["y"] + s * x + c * y
            yaw += shift["yaw"]
        elif name != odometry_frame:
            return None
        if origin is None or info.resolution <= 0 or len(message.data) != info.width * info.height:
            return None
        column, row, _ = origin.rotation.T @ (np.array([x, y, 0.0]) - origin.translation)
        column, row = int(column // info.resolution), int(row // info.resolution)
        reach = min(MAX_COSTMAP_SIDE // 2 - 1, math.ceil(COSTMAP_REACH / info.resolution))
        left, right = max(0, column - reach), min(info.width, column + reach + 1)
        bottom, top = max(0, row - reach), min(info.height, row + reach + 1)
        if left >= right or bottom >= top:
            return None
        cells = np.array(message.data, int).reshape(info.height, info.width)
        corner = Transform(
            origin.rotation,
            origin.rotation @ (np.array([left, bottom, 0.0]) * info.resolution)
            + origin.translation,
        )
        return {
            "offsetS": offset,
            "resolutionM": info.resolution,
            "origin": corner.pose(),
            "robot": {"x": x, "y": y, "yaw": yaw},
            "width": right - left,
            "height": top - bottom,
            "cells": np.clip(cells[bottom:top, left:right], -1, 100).ravel().tolist(),
        }


def thin(samples):
    return samples[:: math.ceil(len(samples) / MAX_SAMPLES) or 1]
