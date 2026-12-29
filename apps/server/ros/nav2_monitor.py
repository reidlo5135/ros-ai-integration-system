"""Watches Nav2 for the RAIS server. It only reads: it publishes nothing and sets no parameter.

Started with one JSON argument:
    {"statusTopics": [...], "sources": [{"kind", "topic", "type"}, ...]}

Writes one JSON object per line to stdout. Times are Unix ns as strings.
    {"type": "ready"}
    {"type": "status", "topic", "t", "aborted": [goal IDs that were aborted just now]}
    {"type": "observed", "counts": [{"kind", "t": [...]}]}
    {"type": "parameters", "id", "nodes": [{"name", "t", "values"} or {"name", "error"}]}

Reads one JSON object per line from stdin and ends when stdin closes, so that it never outlives
the server.
    {"type": "parameters", "id", "nodes": [...], "timeoutMs"}
"""

import json
import math
import sys
import threading
import time

import rclpy
from action_msgs.msg import GoalStatus, GoalStatusArray
from rcl_interfaces.srv import GetParameters, ListParameters
from rclpy.executors import ExternalShutdownException
from rclpy.parameter import parameter_value_to_python
from rclpy.qos import DurabilityPolicy, QoSProfile, ReliabilityPolicy
from rosidl_runtime_py.utilities import get_message

STATUS_QOS = QoSProfile(
    depth=10,
    reliability=ReliabilityPolicy.RELIABLE,
    durability=DurabilityPolicy.TRANSIENT_LOCAL,
)
# Best effort and volatile can receive from every publisher.
SOURCE_QOS = QoSProfile(depth=50, reliability=ReliabilityPolicy.BEST_EFFORT)
MAX_SAFE_INTEGER = 2**53 - 1

output_lock = threading.Lock()


def emit(message):
    with output_lock:
        sys.stdout.write(json.dumps(message, allow_nan=False) + "\n")
        sys.stdout.flush()


def to_json(value):
    """Converts a parameter value. JSON has no NaN, and JS cannot hold every 64-bit integer."""
    if isinstance(value, bool) or value is None or isinstance(value, str):
        return value
    if isinstance(value, int):
        return value if abs(value) <= MAX_SAFE_INTEGER else str(value)
    if isinstance(value, float):
        return value if math.isfinite(value) else str(value)
    if isinstance(value, bytes):
        return value[0] if len(value) == 1 else list(value)
    return [to_json(item) for item in value]


class Monitor:
    def __init__(self, node, config):
        self.node = node
        self.started_ns = time.time_ns()
        self.aborted = {}
        self.observed = {}
        self.requests = []
        self.requests_lock = threading.Lock()
        self.subscriptions = [self.watch_status(topic) for topic in config["statusTopics"]]
        for source in config["sources"]:
            self.subscriptions.append(self.watch_source(**source))
        node.create_timer(0.1, self.flush_observed)
        node.create_timer(0.05, self.start_requests)

    def watch_status(self, topic):
        self.aborted[topic] = None

        def on_status(message, info):
            now = time.time_ns()
            aborted = {
                bytes(status.goal_info.goal_id.uuid).hex()
                for status in message.status_list
                if status.status == GoalStatus.STATUS_ABORTED
            }
            known = self.aborted[topic]
            # Goals leave the list after a while, so their IDs need not be kept longer.
            self.aborted[topic] = aborted
            if known is None:
                # Only the first message can be the latched one, which tells about earlier goals.
                # Later ones always count, because the clock of the robot may be behind.
                known = aborted if 0 < info["source_timestamp"] < self.started_ns else set()
            new = aborted - known
            emit({"type": "status", "topic": topic, "t": str(now), "aborted": sorted(new)})

        return self.node.create_subscription(GoalStatusArray, topic, on_status, STATUS_QOS)

    def watch_source(self, kind, topic, type):
        self.observed[kind] = []

        def on_message(_message):
            self.observed[kind].append(str(time.time_ns()))

        # Raw: the content is not needed here.
        return self.node.create_subscription(
            get_message(type), topic, on_message, SOURCE_QOS, raw=True
        )

    def flush_observed(self):
        counts = [{"kind": kind, "t": times} for kind, times in self.observed.items() if times]
        if counts:
            emit({"type": "observed", "counts": counts})
            self.observed = {kind: [] for kind in self.observed}

    def request_parameters(self, request):
        with self.requests_lock:
            self.requests.append(request)

    def start_requests(self):
        with self.requests_lock:
            requests, self.requests = self.requests, []
        for request in requests:
            ParameterSnapshot(self.node, request)


class ParameterSnapshot:
    """Reads all parameters of some nodes and emits them once, at the latest at the timeout."""

    def __init__(self, node, request):
        self.node = node
        self.id = request["id"]
        self.names = request["nodes"]
        self.results = {}
        self.clients = []
        self.deadline = time.monotonic() + request["timeoutMs"] / 1000
        self.waiting = {}
        for name in self.names:
            client = node.create_client(ListParameters, f"{name}/list_parameters")
            self.clients.append(client)
            self.waiting[name] = client
        self.timer = node.create_timer(0.05, self.poll)

    def poll(self):
        for name, client in list(self.waiting.items()):
            if client.service_is_ready():
                del self.waiting[name]
                future = client.call_async(ListParameters.Request())
                future.add_done_callback(lambda done, name=name: self.on_names(name, done))
        if len(self.results) == len(self.names) or time.monotonic() > self.deadline:
            self.finish()

    def on_names(self, name, future):
        try:
            names = future.result().result.names
            client = self.node.create_client(GetParameters, f"{name}/get_parameters")
            self.clients.append(client)
            if not client.wait_for_service(timeout_sec=0.0):
                raise RuntimeError("get_parameters is not available")
            values = client.call_async(GetParameters.Request(names=names))
            values.add_done_callback(lambda done: self.on_values(name, names, done))
        except Exception as error:
            self.results[name] = {"name": name, "error": str(error)}

    def on_values(self, name, names, future):
        try:
            values = future.result().values
            self.results[name] = {
                "name": name,
                "t": str(time.time_ns()),
                "values": {
                    key: to_json(parameter_value_to_python(value))
                    for key, value in zip(names, values)
                },
            }
        except Exception as error:
            self.results[name] = {"name": name, "error": str(error)}

    def finish(self):
        self.node.destroy_timer(self.timer)
        for client in self.clients:
            self.node.destroy_client(client)
        missing = {"error": "no answer in time"}
        emit(
            {
                "type": "parameters",
                "id": self.id,
                "nodes": [self.results.get(name, {"name": name, **missing}) for name in self.names],
            }
        )


def read_requests(monitor):
    for line in sys.stdin:
        monitor.request_parameters(json.loads(line))
    rclpy.try_shutdown()


def main():
    rclpy.init(args=[])
    node = rclpy.create_node("rais_nav2_monitor", enable_rosout=False)
    monitor = Monitor(node, json.loads(sys.argv[1]))
    threading.Thread(target=read_requests, args=[monitor], daemon=True).start()
    emit({"type": "ready"})
    try:
        rclpy.spin(node)
    except (KeyboardInterrupt, ExternalShutdownException):
        pass


if __name__ == "__main__":
    main()
