"""Checks requests against AI_HTTP_ROUTES of @rais/contracts."""

import json
from math import isfinite

from ..contracts import (
    array,
    enum,
    fields,
    finite,
    integer,
    kinematics_profile,
    label,
    require,
    resource_id,
)
from .causes import CAUSES

MAX_SCANS = 500
MAX_BEAMS = 1000
MAX_SAMPLES = 2000
MAX_COSTMAP_SIDE = 160
MAX_HISTORY = 2000
POSE = ("x", "y", "yaw")


def limited(value, path: str, longest: int, shortest: int = 0):
    array(value, path)
    require(shortest <= len(value) <= longest, path, f"expected {shortest} to {longest} entries")
    return value


def between(value, path: str, low: float, high: float = float("inf")):
    finite(value, path)
    require(low <= value <= high, path, f"expected a number from {low}")


def positive(value, path: str):
    finite(value, path)
    require(value > 0, path, "expected a positive number")


def numbers(value, path: str, required):
    for key, item in fields(value, path, required=required).items():
        finite(item, f"{path}.{key}")


def shared(value):
    for i, item in enumerate(array(value["missing"], "missing")):
        label(item, f"missing[{i}]")
    for i, node in enumerate(array(value["parameters"], "parameters")):
        path = f"parameters[{i}]"
        fields(node, path, required=("nodeName", "values"))
        label(node["nodeName"], f"{path}.nodeName")
        require(isinstance(node["values"], dict), f"{path}.values", "expected object")
        try:
            json.dumps(node["values"], allow_nan=False)
        except ValueError:
            require(False, f"{path}.values", "expected finite numbers")


def slam_map_request(value):
    fields(value, "body", required=("map", "scans", "missing", "parameters"))
    shared(value)
    grid = fields(
        value["map"],
        "map",
        required=(
            "resolutionM",
            "origin",
            "negate",
            "occupiedThreshold",
            "freeThreshold",
            "imageZlibBase64",
        ),
    )
    positive(grid["resolutionM"], "map.resolutionM")
    numbers(grid["origin"], "map.origin", POSE)
    require(type(grid["negate"]) is bool, "map.negate", "expected boolean")
    for key in ("occupiedThreshold", "freeThreshold"):
        between(grid[key], f"map.{key}", 0, 1)
    label(grid["imageZlibBase64"], "map.imageZlibBase64")
    for i, scan in enumerate(limited(value["scans"], "scans", MAX_SCANS)):
        path = f"scans[{i}]"
        fields(
            scan,
            path,
            required=("recordedAtS", "sensor", "angleMinRad", "angleIncrementRad", "rangesM"),
        )
        numbers(scan["sensor"], f"{path}.sensor", POSE)
        for key in ("recordedAtS", "angleMinRad", "angleIncrementRad"):
            finite(scan[key], f"{path}.{key}")
        ranges = limited(scan["rangesM"], f"{path}.rangesM", MAX_BEAMS, 1)
        require(
            all(r is None or (type(r) in (int, float) and r > 0 and isfinite(r)) for r in ranges),
            f"{path}.rangesM",
            "expected positive numbers or null",
        )
    return value


def abort_request(value):
    fields(
        value,
        "body",
        required=(
            "reportId",
            "window",
            "streams",
            "odometry",
            "command",
            "localization",
            "scans",
            "costmap",
            "missing",
            "parameters",
            "history",
        ),
        optional=("kinematicsProfile",),
    )
    shared(value)
    resource_id(value["reportId"], "reportId")
    window = value["window"]
    numbers(window, "window", ("fromS", "toS"))
    require(window["fromS"] < 0 < window["toS"], "window", "expected the abort inside")
    for i, stream in enumerate(array(value["streams"], "streams")):
        path = f"streams[{i}]"
        fields(stream, path, required=("kind", "name", "sampleCount", "maxGapS", "typicalGapS"))
        enum(stream["kind"], ("odometry", "scan", "tf", "costmap", "command"), f"{path}.kind")
        label(stream["name"], f"{path}.name")
        integer(stream["sampleCount"], f"{path}.sampleCount", 0, (1 << 53) - 1)
        for key in ("maxGapS", "typicalGapS"):
            if stream[key] is not None:
                between(stream[key], f"{path}.{key}", 0)
    twist = ("offsetS", "linearMps", "angularRps")
    for key, names in (
        ("odometry", (*POSE, *twist)),
        ("command", twist),
        ("localization", (*POSE, "offsetS")),
    ):
        for i, sample in enumerate(limited(value[key], key, MAX_SAMPLES)):
            numbers(sample, f"{key}[{i}]", names)
    for i, scan in enumerate(limited(value["scans"], "scans", MAX_SAMPLES)):
        path = f"scans[{i}]"
        fields(scan, path, required=("offsetS", "validRatio", "nearestM"))
        finite(scan["offsetS"], f"{path}.offsetS")
        between(scan["validRatio"], f"{path}.validRatio", 0, 1)
        if scan["nearestM"] is not None:
            between(scan["nearestM"], f"{path}.nearestM", 0)
    if value["costmap"] is not None:
        costmap(value["costmap"])
    if "kinematicsProfile" in value:
        kinematics_profile(value["kinematicsProfile"])
    for i, abort in enumerate(limited(value["history"], "history", MAX_HISTORY)):
        path = f"history[{i}]"
        fields(abort, path, required=("x", "y", "reportId", "rootCause", "uncertaintyM"))
        finite(abort["x"], f"{path}.x")
        finite(abort["y"], f"{path}.y")
        resource_id(abort["reportId"], f"{path}.reportId")
        if abort["rootCause"] is not None:
            enum(abort["rootCause"], CAUSES, f"{path}.rootCause")
        between(abort["uncertaintyM"], f"{path}.uncertaintyM", 0)
    return value


def costmap(value):
    fields(
        value,
        "costmap",
        required=("offsetS", "resolutionM", "origin", "robot", "width", "height", "cells"),
    )
    finite(value["offsetS"], "costmap.offsetS")
    positive(value["resolutionM"], "costmap.resolutionM")
    for key in ("origin", "robot"):
        numbers(value[key], f"costmap.{key}", POSE)
    for key in ("width", "height"):
        integer(value[key], f"costmap.{key}", 1, MAX_COSTMAP_SIDE)
    size = int(value["width"] * value["height"])
    for cell in limited(value["cells"], "costmap.cells", size, size):
        integer(cell, "costmap.cells", -1, 100)
