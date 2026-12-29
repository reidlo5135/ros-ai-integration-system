"""Reads a bag with rosbag2 and prints the number of messages per topic as JSON."""

import json
import sys
from collections import Counter

from nav_msgs.msg import Odometry
from rclpy.serialization import deserialize_message
from rosbag2_py import ConverterOptions, SequentialReader, StorageOptions

reader = SequentialReader()
reader.open(StorageOptions(uri=sys.argv[1], storage_id="mcap"), ConverterOptions("", ""))
counts = Counter()
frames = set()
while reader.has_next():
    topic, data, _ = reader.read_next()
    counts[topic] += 1
    if topic.endswith("odom"):
        frames.add(deserialize_message(data, Odometry).child_frame_id)
print(json.dumps({"counts": counts, "frames": sorted(frames)}))
