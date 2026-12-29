import re
from collections import defaultdict, deque
from math import dist, hypot, isfinite
from xml.etree.ElementTree import ParseError

from . import kinematics
from .geometry import Pose, angle_degrees, dot, multiply, quaternion, transpose
from .model import Geometry, Model, Sensor, parse

LEVELS = {"INFO": 0, "WARNING": 1, "ERROR": 2, "CRITICAL": 3}
SENSOR_LINK = re.compile(
    r"(?:^|[_/])(lidar|laser|camera|imu|radar|sensor)(?:[0-9]*)(?:$|[_/])", re.IGNORECASE
)
EXTERNAL_ROOTS = {"map", "odom", "world"}
MAX_ISSUES = 500


class Report:
    def __init__(self):
        self.issues: list[dict] = []
        self.omitted = 0
        self.omitted_level = "INFO"

    def add(self, code, severity, frame, message, evidence, suggestion):
        if len(self.issues) < MAX_ISSUES:
            self.issues.append(
                {
                    "code": code,
                    "severity": severity,
                    "linkOrFrameId": frame,
                    "message": message,
                    "evidence": evidence,
                    "suggestion": suggestion,
                }
            )
        else:
            self.omitted += 1
            if LEVELS[severity] > LEVELS[self.omitted_level]:
                self.omitted_level = severity

    def result(self) -> dict:
        if self.omitted:
            self.issues.append(
                {
                    "code": "REPORT_TRUNCATED",
                    "severity": self.omitted_level,
                    "linkOrFrameId": None,
                    "message": "Additional findings were omitted",
                    "evidence": {"count": self.omitted},
                    "suggestion": None,
                }
            )
        errors = sum(LEVELS[issue["severity"]] >= 2 for issue in self.issues)
        warnings = sum(issue["severity"] == "WARNING" for issue in self.issues)
        return {
            "status": "FAIL" if errors else "WARN" if warnings else "PASS",
            "summary": f"{errors} error(s), {warnings} warning(s)",
            "issues": self.issues,
        }


def cycles(graph: dict[str, list[str]]):
    """Iterative DFS keeps very deep TF/URDF trees off the Python call stack."""
    done: set[str] = set()
    for root in sorted(graph):
        if root in done:
            continue
        stack = [(root, iter(graph[root]))]
        active = {root: 0}
        while stack:
            frame, children = stack[-1]
            child = next(children, None)
            if child is None:
                stack.pop()
                del active[frame]
                done.add(frame)
            elif child in active:
                yield [name for name, _ in stack[active[child] :]] + [child]
            elif child not in done:
                active[child] = len(stack)
                stack.append((child, iter(graph.get(child, []))))


def structure(model: Model, add) -> tuple[dict[str, Pose], dict[str, str]]:
    incoming = {}
    graph = defaultdict(list)
    for code, frame, message in model.problems:
        add(code, "ERROR", frame, message, {}, "Correct the corresponding URDF definition.")
    for joint in model.joints.values():
        missing = [name for name in (joint.parent, joint.child) if name not in model.links]
        if missing:
            add(
                "URDF_MISSING_LINK",
                "ERROR",
                joint.child or None,
                "Joint references an absent URDF link",
                {
                    "joint": joint.name,
                    "parent": joint.parent,
                    "child": joint.child,
                    "missingLinks": missing,
                },
                "Define the referenced links or correct the joint names.",
            )
            continue
        if joint.kind not in {"fixed", "revolute", "continuous", "prismatic"}:
            add(
                "URDF_JOINT_TYPE_UNSUPPORTED",
                "WARNING",
                joint.child,
                "Joint type is outside the supported kinematics",
                {"joint": joint.name, "type": joint.kind},
                None,
            )
        graph[joint.parent].append(joint.child)
        if joint.child in incoming:
            add(
                "URDF_MULTIPLE_PARENTS",
                "ERROR",
                joint.child,
                "URDF link has multiple inbound joints",
                {"joints": [incoming[joint.child].name, joint.name]},
                "Keep one parent joint for the child link.",
            )
        else:
            incoming[joint.child] = joint

    roots = sorted(model.links.keys() - incoming.keys())
    if len(roots) != 1:
        add(
            "URDF_ROOT_COUNT",
            "ERROR",
            None,
            "URDF must have exactly one root link",
            {"roots": roots, "count": len(roots)},
            "Connect the link tree to one root and remove cycles.",
        )
    for path in cycles(graph):
        add(
            "URDF_CYCLE",
            "ERROR",
            path[0],
            "URDF joint graph contains a cycle",
            {"path": path},
            "Break the cyclic joint relationship.",
        )

    poses = {root: Pose() for root in roots} if len(roots) == 1 else {}
    queue = deque(poses)
    while queue:
        parent = queue.popleft()
        for child in graph.get(parent, []):
            joint = incoming[child]
            if child not in poses and joint.parent == parent:
                poses[child] = poses[parent].compose(joint.pose)
                queue.append(child)
    return poses, {child: joint.parent for child, joint in incoming.items()}


def frame_id(name: str) -> str:
    return name.strip().lstrip("/")


def tf_structure(
    model: Model, expected: set[str], parents: dict[str, str], snapshot: dict, add
) -> set[tuple[str, str]]:
    graph = defaultdict(list)
    incoming = defaultdict(set)
    flags = defaultdict(set)
    observed = set()
    fixed = {
        (joint.parent, joint.child): joint
        for joint in model.joints.values()
        if joint.kind == "fixed"
    }
    for entry in snapshot["transforms"]:
        parent, child = (frame_id(entry[key]) for key in ("parentFrameId", "childFrameId"))
        if not parent or not child:
            add(
                "TF_EMPTY_FRAME",
                "ERROR",
                None,
                "A transform has an empty frame ID after normalization",
                {},
                "Use a named frame.",
            )
            continue
        observed.update((parent, child))
        incoming[child].add(parent)
        edge = parent, child
        if not flags[edge]:
            graph[parent].append(child)
        flags[edge].add(entry["isStatic"])
        expected_parent = parents.get(child)
        if expected_parent is not None and parent != expected_parent:
            add(
                "TF_PARENT_MISMATCH",
                "ERROR",
                child,
                "TF parent is inconsistent with the URDF tree",
                {"expectedParent": expected_parent, "actualParent": parent},
                "Check the TF publisher and the URDF joint parent.",
            )
        rotation = tuple(entry["rotation"][axis] for axis in "xyzw")
        norm = hypot(*rotation)
        if abs(norm - 1.0) > 0.01:
            add(
                "TF_INVALID_QUATERNION",
                "ERROR",
                child,
                "Transform quaternion is not normalized",
                {"parentFrameId": parent, "norm": norm if norm != float("inf") else None},
                "Publish a unit quaternion.",
            )
            continue
        if edge in fixed:
            pose = fixed[edge].pose
            translation = tuple(entry["translation"][axis] for axis in "xyz")
            offset = dist(translation, pose.xyz)
            delta = multiply(transpose(pose.rotation), quaternion(*rotation))
            turn = angle_degrees((sum(delta[i][i] for i in range(3)) - 1) / 2)
            if offset > 0.05 or turn > 15:
                add(
                    "TF_FIXED_EXTRINSIC_MISMATCH",
                    "WARNING",
                    child,
                    "Fixed TF differs from its URDF joint origin",
                    {
                        "parentFrameId": parent,
                        "translationErrorM": offset if isfinite(offset) else None,
                        "rotationErrorDeg": turn,
                        "thresholdM": 0.05,
                        "thresholdDeg": 15,
                    },
                    "Verify the fixed transform and sensor calibration.",
                )

    for child, candidates in sorted(incoming.items()):
        if len(candidates) > 1:
            add(
                "TF_MULTIPLE_PARENTS",
                "ERROR",
                child,
                "A TF frame has multiple parents",
                {"parents": sorted(candidates)},
                "Keep one parent and one authority for the TF frame.",
            )
    for (parent, child), kinds in sorted(flags.items()):
        if len(kinds) > 1:
            add(
                "TF_STATIC_DYNAMIC_CONFLICT",
                "ERROR",
                child,
                "The same edge is published as static and dynamic",
                {"parentFrameId": parent},
                "Publish the edge through one TF channel.",
            )
    for path in cycles(graph):
        add(
            "TF_CYCLE",
            "ERROR",
            path[0],
            "TF graph contains a cycle",
            {"path": path},
            "Correct TF parent assignments.",
        )

    robot_ancestry = set(observed & expected)
    queue = deque(robot_ancestry)
    while queue:
        for parent in incoming[queue.popleft()]:
            if parent not in robot_ancestry:
                robot_ancestry.add(parent)
                queue.append(parent)
    for frame in sorted(expected - observed - {""}):
        add(
            "MISSING_TF_FRAME",
            "ERROR",
            frame,
            "URDF link or sensor frame is missing from the TF snapshot",
            {},
            "Inspect robot_state_publisher and the sensor's configured frame ID.",
        )
    for frame in sorted(observed - expected - (EXTERNAL_ROOTS & robot_ancestry)):
        add(
            "ORPHAN_TF_FRAME",
            "WARNING",
            frame,
            "Observed TF frame has no corresponding URDF frame",
            {},
            "Check the URDF and TF frame names, or the source of the extra frame.",
        )
    return {edge for edge, kinds in flags.items() if kinds == {True}}


def inside(geometry: Geometry, body: Pose, position) -> bool:
    x, y, z = body.compose(geometry.pose).local_point(position)
    d = geometry.dimensions
    margin = 0.001
    if geometry.kind == "box":
        return all(abs(value) < length / 2 - margin for value, length in zip((x, y, z), d))
    if geometry.kind == "cylinder":
        return hypot(x, y) < d[0] - margin and abs(z) < d[1] / 2 - margin
    if geometry.kind == "sphere":
        return hypot(x, y, z) < d[0] - margin
    return False


def check_sensors(model: Model, poses: dict[str, Pose], sensors: list[Sensor], add) -> None:
    if not poses:
        return
    root = next(iter(poses))
    body_name = "base_link" if "base_link" in poses else root
    body = poses[body_name]
    collision = model.links[body_name].collision
    for sensor in sensors:
        if sensor.parent not in poses:
            continue
        pose = poses[sensor.parent].compose(sensor.pose)
        frame = sensor.frame or sensor.parent
        if any(inside(shape, body, pose.xyz) for shape in collision):
            add(
                "SENSOR_EXTRINSIC_COLLISION",
                "ERROR",
                frame,
                "Sensor origin is inside a chassis collision primitive",
                {
                    "sensor": sensor.name,
                    "bodyLink": body_name,
                    "originInBodyM": body.local_point(pose.xyz),
                },
                "Verify the calibrated mount and the chassis collision shape.",
            )
        label = f"{sensor.kind} {sensor.name} {frame}".lower()
        if any(word in label for word in ("lidar", "laser", "ray")) and "optical" not in label:
            body_up = transpose(body.rotation)[2]
            up = transpose(pose.rotation)[2]
            tilt = angle_degrees(dot(body_up, up))
            if tilt > 45:
                add(
                    "SENSOR_EXTRINSIC_TILT",
                    "WARNING",
                    frame,
                    "Scanning sensor has excessive tilt relative to the chassis",
                    {"sensor": sensor.name, "tiltDeg": tilt, "thresholdDeg": 45},
                    "Verify the mount orientation against the calibrated sensor pose.",
                )


def check_latency(stats: list[dict], static: set[tuple[str, str]], add) -> None:
    for sample in stats:
        parent, child = (frame_id(sample[key]) for key in ("parentFrameId", "childFrameId"))
        if (parent, child) in static:
            continue
        if sample["p95Ms"] > 100 or sample["maxMs"] > 200:
            add(
                "TF_LATENCY_EXCEEDED",
                "WARNING",
                child or None,
                "TF delay exceeds the extrapolation warning threshold",
                {
                    "parentFrameId": parent,
                    "p95Ms": sample["p95Ms"],
                    "maxMs": sample["maxMs"],
                    "p95ThresholdMs": 100,
                    "maxThresholdMs": 200,
                    "sampleCount": sample["sampleCount"],
                },
                "Verify source clock alignment, TF publishing cadence and processing delay.",
            )
        if sample.get("frequencyHz", 5) < 5:
            add(
                "TF_FREQUENCY_DROP",
                "WARNING",
                child or None,
                "Dynamic TF publishing rate is below the baseline",
                {"parentFrameId": parent, "frequencyHz": sample["frequencyHz"], "minimumHz": 5},
                "Check the TF publisher's rate and any missing messages.",
            )


def validate(payload: dict) -> dict:
    report = Report()
    try:
        model = parse(payload["urdfXml"])
    except (ValueError, ParseError) as error:
        report.add(
            "URDF_INVALID_XML",
            "ERROR",
            None,
            "Could not parse the URDF",
            {"reason": str(error)},
            "Supply well-formed URDF XML with a robot root.",
        )
        return report.result()

    poses, parents = structure(model, report.add)
    sensors = list(model.sensors)
    declared = {sensor.parent for sensor in sensors}
    for link in model.links:
        if link not in declared and SENSOR_LINK.search(link) and "optical" not in link.lower():
            sensors.append(Sensor(link, link, link, "inferred", Pose()))
    for sensor in model.sensors:
        if sensor.parent not in model.links:
            report.add(
                "URDF_MISSING_SENSOR_PARENT",
                "ERROR",
                sensor.frame or None,
                "Sensor parent link is not declared",
                {"parentLink": sensor.parent},
                "Correct the sensor's link reference.",
            )

    check_sensors(model, poses, sensors, report.add)
    static = set()
    if "tfSnapshot" in payload:
        expected = {frame_id(name) for name in model.links} | {sensor.frame for sensor in sensors}
        for sensor in model.sensors:
            if sensor.frame and sensor.frame not in model.links:
                parents.setdefault(sensor.frame, sensor.parent)
        static = tf_structure(model, expected, parents, payload["tfSnapshot"], report.add)
    check_latency(payload.get("tfLatencyStats", []), static, report.add)
    if "kinematicsProfile" in payload:
        kinematics.check(model, poses, payload["kinematicsProfile"], report.add)
    return report.result()
