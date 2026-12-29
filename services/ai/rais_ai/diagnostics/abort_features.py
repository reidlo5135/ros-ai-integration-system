"""The numbers that describe an abort. Rules and model see nothing else.

A feature is None where its input is missing. Changing the meaning of one needs a new schema version,
a new model and new thresholds.
"""

from math import cos, hypot, pi, sin

import numpy as np

from .parameters import node_values

FEATURE_SCHEMA_VERSION = "abort-features/1"
RECENT_S = 10.0  # before the abort. Earlier events belong to the drive, not to the failure.
MOTION_S = 6.0  # before the robot stopped: Nav2 gives up some time after that
TURNING = 0.1  # rad/s. Below this, the sign of the angular velocity is noise.
BLOCKED_RADIUS = 1.0
INSCRIBED = 99

# name: (unit, the largest value that the model tells apart)
FEATURES = {
    "localization-jump": ("m", 2.0),
    "localization-turn": ("deg", 45.0),
    "localization-correction": ("m", 3.0),
    "scan-gap": ("s", 5.0),
    "tf-gap": ("s", 5.0),
    "odometry-gap": ("s", 5.0),
    "scan-valid-ratio": (None, 1.0),
    "costmap-blocked-ratio": (None, 1.0),
    "costmap-cost-at-robot": (None, 1.0),
    "yaw-reversal-rate": ("1/s", 5.0),
    "progress-ratio": (None, 1.0),
    "stopped-ratio": (None, 1.0),
    "command-error": (None, 2.0),
    "limit-ratio": (None, 3.0),
}


def table(samples: list[dict], *names: str) -> np.ndarray:
    return np.array([[sample[name] for name in names] for sample in samples], float).reshape(
        -1, len(names)
    )


def before(rows: np.ndarray, seconds: float) -> np.ndarray:
    """The rows, with the offset in the first column, of so many seconds before the abort."""
    return rows[(rows[:, 0] >= -seconds) & (rows[:, 0] <= 0)]


def turn(angle):
    return (angle + pi) % (2 * pi) - pi


def localization(request: dict, result: dict):
    """How far corrections of the map -> odom transform moved the robot, not the frame."""
    odometry = table(request["odometry"], "offsetS", "x", "y")
    corrections = before(table(request["localization"], "offsetS", "x", "y", "yaw"), float("inf"))
    if len(odometry) == 0 or len(corrections) < 2:
        return
    x, y = (np.interp(corrections[:, 0], odometry[:, 0], odometry[:, i]) for i in (1, 2))

    def robot(i, k):  # with correction i, at the time of correction k
        c, s = np.cos(corrections[i, 3]), np.sin(corrections[i, 3])
        return np.stack(
            [corrections[i, 1] + c * x[k] - s * y[k], corrections[i, 2] + s * x[k] + c * y[k]]
        )

    late = np.arange(1, len(corrections))
    recent = corrections[late, 0] >= -RECENT_S
    if not recent.any():
        return
    late = late[recent]
    result["localization-jump"] = np.hypot(*(robot(late, late) - robot(late - 1, late))).max()
    turns = np.degrees(np.abs(turn(corrections[late, 3] - corrections[late - 1, 3])))
    result["localization-turn"] = turns.max()
    first, last = np.array([late[0] - 1]), np.array([late[-1]])
    result["localization-correction"] = np.hypot(*(robot(last, last) - robot(first, last)))[0]


def streams(request: dict, result: dict):
    for kind, name in (("scan", "scan-gap"), ("tf", "tf-gap"), ("odometry", "odometry-gap")):
        gaps = [
            stream["maxGapS"]
            for stream in request["streams"]
            if stream["kind"] == kind
            and stream["maxGapS"] is not None
            # Slow by design is not a gap.
            and not 0.2 < (stream["typicalGapS"] or 0) > stream["maxGapS"] / 3
        ]
        if gaps:
            result[name] = max(gaps)
    scans = before(table(request["scans"], "offsetS", "validRatio"), RECENT_S)
    if len(scans) > 0:
        # One second of bad scans counts, a single one does not.
        result["scan-valid-ratio"] = min(
            np.median(part[:, 1])
            for part in (scans[np.abs(scans[:, 0] - at) <= 0.5] for at in scans[:, 0])
        )


def costmap(request: dict, result: dict):
    grid = request["costmap"]
    if grid is None or grid["offsetS"] < -RECENT_S:
        return
    cells = np.array(grid["cells"]).reshape(int(grid["height"]), int(grid["width"]))
    dx, dy = (grid["robot"][key] - grid["origin"][key] for key in ("x", "y"))
    yaw = grid["origin"]["yaw"]
    x = (dx * cos(yaw) + dy * sin(yaw)) / grid["resolutionM"]
    y = (dy * cos(yaw) - dx * sin(yaw)) / grid["resolutionM"]
    rows, columns = np.indices(cells.shape) + 0.5
    away = np.hypot(columns - x, rows - y) * grid["resolutionM"]
    known = cells >= 0
    near = known & (away <= BLOCKED_RADIUS)
    here = known & (away <= max(0.1, grid["resolutionM"]))
    if near.any():
        result["costmap-blocked-ratio"] = (cells[near] >= INSCRIBED).mean()
    if here.any():
        result["costmap-cost-at-robot"] = cells[here].max() / 100


def limits(request: dict) -> dict[str, float]:
    """What the robot was configured for. Empty if nobody knows."""

    def number(node: str, *names: str) -> float | None:
        values = node_values(request["parameters"], node) or {}
        for name in names:
            value = values.get(name)
            if type(value) in (int, float) and value > 0:
                return float(value)
        return None

    def largest(name: str, i: int) -> float | None:
        values = node_values(request["parameters"], "velocity_smoother") or {}
        value = values.get(name)
        if isinstance(value, list) and len(value) == 3 and type(value[i]) in (int, float):
            return float(value[i]) if value[i] > 0 else None
        return None

    ranges = {
        parameter["name"]: parameter
        for parameter in request.get("kinematicsProfile", {}).get("parameters", [])
    }
    names = (
        "FollowPath.vx_max",
        "FollowPath.max_vel_x",
        "FollowPath.desired_linear_vel",
    )
    found = {
        "linear": number("controller_server", *names) or largest("max_velocity", 0),
        "angular": number("controller_server", "FollowPath.wz_max", "FollowPath.max_vel_theta")
        or largest("max_velocity", 2),
        "radius": number(
            "controller_server",
            "FollowPath.AckermannConstraints.min_turning_r",
            "FollowPath.regulated_linear_scaling_min_radius",
        )
        if request.get("kinematicsProfile", {}).get("kind") == "ackermann"
        else None,
    }
    for key, name, edge in (
        ("linear", "max-linear-speed", "max"),
        ("angular", "max-yaw-rate", "max"),
        ("radius", "min-turning-radius", "min"),
    ):
        if found[key] is None and ranges.get(name, {}).get(edge, 0) > 0:
            found[key] = float(ranges[name][edge])
    return {key: value for key, value in found.items() if value is not None}


def last_motion(*series: np.ndarray) -> list[np.ndarray]:
    """The part of every series before the last time that one of them moved."""
    ends = [rows[(np.abs(rows[:, -2]) > 0.02) | (np.abs(rows[:, -1]) > 0.05), 0] for rows in series]
    end = max((times[-1] for times in ends if len(times) > 0), default=0.0)
    return [rows[(rows[:, 0] >= end - MOTION_S) & (rows[:, 0] <= end)] for rows in series]


def motion(request: dict, result: dict):
    names = ("linearMps", "angularRps")
    odometry = before(table(request["odometry"], "offsetS", "x", "y", *names), RECENT_S)
    if len(odometry) >= 5:
        still = (np.abs(odometry[:, 3]) < 0.02) & (np.abs(odometry[:, 4]) < 0.05)
        result["stopped-ratio"] = still.mean()
    odometry, command = last_motion(
        before(table(request["odometry"], "offsetS", "x", "y", *names), RECENT_S + MOTION_S),
        before(table(request["command"], "offsetS", *names), RECENT_S + MOTION_S),
    )
    driven = command if len(command) >= 5 else odometry[:, [0, 3, 4]]
    if len(driven) >= 5 and np.ptp(driven[:, 0]) >= 2:
        signs = np.sign(driven[np.abs(driven[:, 2]) > TURNING, 2])
        result["yaw-reversal-rate"] = np.count_nonzero(np.diff(signs)) / np.ptp(driven[:, 0])
        top = limits(request)
        # Not the largest value, because one message can be wrong.
        ratios = [
            np.percentile(np.abs(driven[:, i]), 95) / top[key]
            for i, key in ((1, "linear"), (2, "angular"))
            if key in top
        ]
        # A vehicle that hardly moves has no meaningful radius.
        moving = np.abs(driven[:, 1]) > 0.1
        if "radius" in top and moving.any():
            bend = np.abs(driven[moving, 2] / driven[moving, 1])
            ratios.append(np.percentile(bend, 95) * top["radius"])
        if ratios:
            result["limit-ratio"] = max(ratios)
    if len(odometry) >= 5:
        steps = np.hypot(*np.diff(odometry[:, 1:3], axis=0).T).sum()
        away = hypot(*(odometry[-1, 1:3] - odometry[0, 1:3]))
        # Standing still is no progress, but it is not driving back and forth either.
        result["progress-ratio"] = min(1.0, away / steps) if steps >= 0.2 else None
    if len(odometry) >= 5 and len(command) >= 5:
        errors = []
        for i, least in ((1, 0.1), (2, 0.2)):
            # A robot follows with a delay, so the best match within half a second counts.
            wanted = command[:, i]
            misses = [
                np.abs(
                    wanted - np.interp(command[:, 0] + delay, odometry[:, 0], odometry[:, i + 2])
                )
                for delay in (0, 0.1, 0.2, 0.3, 0.4, 0.5)
            ]
            size = np.percentile(np.abs(wanted), 90)
            if size > least:
                errors.append(min(miss.mean() for miss in misses) / size)
        if errors:
            result["command-error"] = max(errors)


def extract(request: dict) -> dict[str, float | None]:
    result: dict = dict.fromkeys(FEATURES)
    for part in (localization, streams, costmap, motion):
        part(request, result)
    return {
        name: None if value is None else round(float(value), 4) for name, value in result.items()
    }
