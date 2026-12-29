"""Reads one MCAP bag for the RAIS server. Read-only, and invisible to ROS.

It uses rosbag2 as a file library. It never calls rclpy.init() and creates no context, node, publisher
or subscription, so nothing of a replay can reach a ROS domain.

Started with the bag directory as its argument. Reads one JSON request per line from stdin, answers
each with one JSON line, and ends when stdin closes, so that it never outlives the server. Times are
Unix ns as strings; "t" is the time of recording.

    {"id", "op": "frames", "from", "to", "after": {"t", "k"} or null, "limit", "topics" or null}
        -> {"id", "frames": [...], "done"}
    {"id", "op": "tf"}
        -> {"id", "capturedAt" or null, "transforms": [...], "latency": [...]}
    {"id", "op": "scans", "scanTopic" or null, "maxScans", "maxBeams"}
        -> {"id", "scans": [...], "from" or null, "to" or null, "missing": [...]}
    {"id", "op": "window", "from", "to", "trigger", "odometryTopic", "scanTopic", "costmapTopic"}
        -> {"id", "streams", "odometry", "command", "localization", "scans", "costmap", "missing"}
    Any failure -> {"id", "error"}

A frame is (t, k), where k numbers the odometry and TF messages with the same t in file order. It
does not depend on the request, so it identifies a message. The last two are the input of services/ai
as AI_HTTP_ROUTES of @rais/contracts describes it.
"""

import json
import math
import sys

from nav_msgs.msg import Odometry
from rclpy.serialization import deserialize_message
from rosbag2_py import ConverterOptions, SequentialReader, StorageFilter, StorageOptions
from tf2_msgs.msg import TFMessage

TYPES = {"nav_msgs/msg/Odometry": ("odometry", Odometry), "tf2_msgs/msg/TFMessage": ("tf", TFMessage)}
# Stamps this far from the time of recording come from another clock, such as simulated time.
MAX_LATENCY_NS = 3600 * 10**9


def finite(value):
    return value if math.isfinite(value) else None


def vector(value, names="xyz"):
    return {name: finite(getattr(value, name)) for name in names}


def source_time(stamp):
    if stamp.sec == 0 and stamp.nanosec == 0:
        return None
    return {"sec": stamp.sec, "nanosec": stamp.nanosec}


def transforms(message, topic):
    """Leaves out what the contract cannot express: numbers that are not finite and empty names."""
    result = []
    for entry in message.transforms:
        translation = vector(entry.transform.translation)
        rotation = vector(entry.transform.rotation, "xyzw")
        names = (entry.header.frame_id.strip(), entry.child_frame_id.strip())
        if None in translation.values() or None in rotation.values() or not all(names):
            continue
        result.append(
            {
                "parentFrameId": entry.header.frame_id,
                "childFrameId": entry.child_frame_id,
                "translation": translation,
                "rotation": rotation,
                "sourceTime": source_time(entry.header.stamp),
                "isStatic": topic.endswith("_static"),
            }
        )
    return result


def percentile(ordered, fraction):
    return ordered[min(len(ordered) - 1, math.ceil(fraction * len(ordered)) - 1)]


class Bag:
    def __init__(self, path):
        self.reader = SequentialReader()
        self.reader.open(StorageOptions(uri=path, storage_id="mcap"), ConverterOptions("", ""))
        self.types = {
            topic.name: TYPES[topic.type]
            for topic in self.reader.get_all_topics_and_types()
            if topic.type in TYPES
        }

    def messages(self, start, topics=None):
        """Yields (topic, data, t, k). k always counts all odometry and TF topics."""
        if not self.types or topics == []:
            return
        self.reader.set_filter(StorageFilter(topics=list(self.types)))
        self.reader.seek(start)
        last, k = None, 0
        while self.reader.has_next():
            topic, data, t = self.reader.read_next()
            k = k + 1 if t == last else 0
            last = t
            if topics is None or topic in topics:
                yield topic, data, t, k

    def frames(self, request):
        start, end, limit = int(request["from"]), int(request["to"]), request["limit"]
        after = request["after"] and (int(request["after"]["t"]), request["after"]["k"])
        frames = []
        for topic, data, t, k in self.messages(max(start, after[0]) if after else start, request["topics"]):
            if t >= end:
                break
            if after and (t, k) <= after:
                continue
            if len(frames) == limit:
                return {"frames": frames, "done": False}
            frames.append({"t": str(t), "k": k, "topic": topic, **self.content(topic, data)})
        return {"frames": frames, "done": True}

    def content(self, topic, data):
        kind, message_type = self.types[topic]
        message = deserialize_message(data, message_type)
        if kind == "tf":
            return {"kind": kind, "transforms": transforms(message, topic)}
        return {
            "kind": kind,
            "frameId": message.header.frame_id,
            "childFrameId": message.child_frame_id,
            "sourceTime": source_time(message.header.stamp),
            "position": vector(message.pose.pose.position),
            "orientation": vector(message.pose.pose.orientation, "xyzw"),
            "linearVelocity": vector(message.twist.twist.linear),
            "angularVelocity": vector(message.twist.twist.angular),
        }

    def tf(self, _request):
        """The last transform of every frame pair, and how old the moving ones were on arrival."""
        latest, seen, captured = {}, {}, None
        topics = [name for name, (kind, _) in self.types.items() if kind == "tf"]
        for topic, data, t, _ in self.messages(0, topics):
            captured = t
            for entry in transforms(deserialize_message(data, TFMessage), topic):
                pair = (entry["parentFrameId"], entry["childFrameId"])
                latest[(*pair, entry["isStatic"])] = entry
                if not entry["isStatic"]:
                    seen.setdefault(pair, []).append((t, entry["sourceTime"]))
        latency = []
        for (parent, child), samples in seen.items():
            ages = sorted(
                t - stamp["sec"] * 10**9 - stamp["nanosec"] for t, stamp in samples if stamp
            )
            if not ages or max(abs(ages[0]), abs(ages[-1])) > MAX_LATENCY_NS:
                continue
            span = samples[-1][0] - samples[0][0]
            latency.append(
                {
                    "parentFrameId": parent,
                    "childFrameId": child,
                    "sampleCount": len(ages),
                    "p50Ms": percentile(ages, 0.5) / 1e6,
                    "p95Ms": percentile(ages, 0.95) / 1e6,
                    "maxMs": ages[-1] / 1e6,
                    **({"frequencyHz": (len(samples) - 1) * 1e9 / span} if span > 0 else {}),
                }
            )
        return {
            "capturedAt": None if captured is None else str(captured),
            "transforms": list(latest.values()),
            "latency": latency,
        }


    def diagnostics(self, request):
        from bag_diagnostics import Diagnostics  # replays do not need it

        return getattr(Diagnostics(self.reader), request["op"])(request)


def main():
    bag = Bag(sys.argv[1])
    operations = {
        "frames": bag.frames,
        "tf": bag.tf,
        "scans": bag.diagnostics,
        "window": bag.diagnostics,
    }
    for line in sys.stdin:
        request = json.loads(line)
        try:
            answer = operations[request["op"]](request)
        except Exception as error:
            answer = {"error": str(error) or type(error).__name__}
        sys.stdout.write(json.dumps({"id": request["id"], **answer}, allow_nan=False) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
