"""Simulated aborts with a known cause, as requests of POST /v1/abort/analyze.

Each cause is a mechanism, not a pattern of features: the features come from the same code as for real
aborts. Causes also have the side effects that make them hard to tell apart, such as a jump of the
localization after the scans stopped.
"""

from dataclasses import dataclass

import numpy as np
from rais_ai.diagnostics.causes import CAUSES
from rais_ai.diagnostics.grid import distances


@dataclass(frozen=True)
class Domain:
    """How robots and faults differ. The test domain has other robots and weaker faults."""

    speed: tuple[float, float]
    turning: tuple[float, float]
    odometry_hz: tuple[float, float]
    severity: tuple[float, float]  # 0 is hardly a fault, 1 a clear one
    side_effects: float
    missing: float
    lag: tuple[float, float]


TRAINING = Domain((0.3, 1.0), (0.8, 2.0), (15, 50), (0.2, 1.0), 0.3, 0.15, (0.05, 0.25))
TEST = Domain((0.2, 2.0), (0.5, 3.0), (8, 100), (0.0, 0.9), 0.45, 0.3, (0.05, 0.4))
FROM, TO = -20.0, 5.0


def pick(rng, low_high) -> float:
    return float(rng.uniform(*low_high))


def make(cause: str | None, rng: np.random.Generator, domain: Domain) -> dict:
    """cause None is an abort for a reason that nothing here can show, such as a closed door."""
    severity = pick(rng, domain.severity)
    side = lambda: rng.random() < domain.side_effects
    vmax, wmax = pick(rng, domain.speed), pick(rng, domain.turning)
    radius = pick(rng, (0.4, 1.5)) if rng.random() < 0.3 else None  # an Ackermann vehicle
    step = 0.02
    t = np.arange(FROM, TO, step)
    # Nav2 gives up some time after the robot has got stuck.
    stuck = -pick(rng, (0.0, 6.0))
    begin = stuck - pick(rng, (3.0, 9.0))
    is_failing = (t >= begin) & (t < stuck)

    v = vmax * pick(rng, (0.5, 0.95)) * (1 + 0.1 * np.sin(t * pick(rng, (0.2, 1))))
    w = 0.3 * wmax * np.sin(t * pick(rng, (0.1, 0.5)) + pick(rng, (0, 6)))
    if radius is not None:
        w = np.clip(w, -0.8 * v / radius, 0.8 * v / radius)

    def swing(amount):
        nonlocal v, w
        rate = pick(rng, (0.35, 1.2)) * (0.6 + 0.8 * amount)  # reversals are twice as many
        wave = np.sin(2 * np.pi * rate * t) * wmax * pick(rng, (0.3, 0.9))
        w = np.where(is_failing, wave, w)
        back = np.sign(np.sin(2 * np.pi * rate * 0.5 * t + 1)) * vmax * pick(rng, (0.1, 0.5))
        v = np.where(is_failing, back + vmax * 0.15 * (1 - amount), v)
        if radius is not None:  # this vehicle cannot turn on the spot
            w = np.where(is_failing, np.clip(w, -abs(v) / radius, abs(v) / radius), w)

    slip = 0.0
    if cause == "PLANNER_OSCILLATION":
        swing(severity)
    elif cause == "KINEMATICS_LIMIT":
        kind = rng.integers(3)
        if kind == 0:  # more than the limits allow
            factor = 1.05 + 0.9 * severity
            v = np.where(is_failing, vmax * factor, v)
            w = np.where(is_failing, w * factor, w)
        elif kind == 1:  # curves that are too tight, or turns that are too fast
            tight = (1.05 + severity) * (v / radius if radius is not None else wmax)
            w = np.where(is_failing, np.sign(np.sin(0.4 * t)) * tight, w)
        else:  # the wheels do not deliver
            slip = 0.4 + 0.6 * severity
        if side():
            v = v * (1 + 0.1 * np.sin(8 * t))
    elif cause in ("COSTMAP_INFLATION", "LOCALIZATION_DRIFT") and side():
        swing(0.2 * severity)  # recovery behaviors
    is_stopped = (t >= stuck) | (t > 0)
    v, w = np.where(is_stopped, 0, v), np.where(is_stopped, 0, w)

    # What the robot makes of its commands
    lag = pick(rng, domain.lag)
    share = np.where(is_failing, 1 - slip, 1.0)
    driven = np.zeros((2, len(t)))
    response = step / lag * (1 - step / lag) ** np.arange(len(t))
    for i, (wanted, limit) in enumerate(((v * share, 1.1 * vmax), (w * share, 1.1 * wmax))):
        driven[i] = np.convolve(np.clip(wanted, -limit, limit), response)[: len(t)]
    yaw = np.cumsum(driven[1]) * step + pick(rng, (-3, 3))
    x = np.cumsum(driven[0] * np.cos(yaw)) * step + pick(rng, (-20, 20))
    y = np.cumsum(driven[0] * np.sin(yaw)) * step + pick(rng, (-20, 20))

    def times(rate, jitter=0.1):
        base = np.arange(FROM + rng.random() / rate, TO, 1 / rate)
        return np.sort(base + rng.normal(0, jitter / rate, len(base)))

    def without(at, start, length):
        return at[(at < start) | (at > start + length)]

    odometry_at = times(pick(rng, domain.odometry_hz))
    scan_at, tf_at = times(pick(rng, (5, 20))), times(pick(rng, (10, 50)))
    valid = np.clip(pick(rng, (0.5, 1.0)) + rng.normal(0, 0.03, len(scan_at)), 0, 1)
    jumps = []
    if cause == "SENSOR_TF_FAULT":
        length = 0.5 + 0.3 + 4 * severity
        start = -pick(rng, (length, length + 4))
        kind = rng.integers(4)
        if kind == 0:
            keep = np.isin(scan_at, without(scan_at, start, length))
            scan_at, valid = scan_at[keep], valid[keep]
        elif kind == 1:
            tf_at = without(tf_at, start, length)
        elif kind == 2:
            odometry_at = without(odometry_at, start, length)
        else:
            blind = scan_at >= start
            valid = np.where(blind, valid * (0.25 - 0.25 * severity), valid)
        if side():
            jumps.append((start + length * rng.random(), pick(rng, (0.2, 0.7))))
    elif cause == "LOCALIZATION_DRIFT":
        for _ in range(rng.integers(1, 4)):
            jumps.append(
                (begin + rng.random() * (stuck - begin), 0.25 + 1.5 * severity * rng.random())
            )
        jumps.append((-pick(rng, (0.2, 8)), 0.28 + 1.2 * severity))
    elif rng.random() < 0.1:
        jumps.append((-pick(rng, (0.2, 15)), pick(rng, (0.05, 0.25))))

    # map -> odom of a filter that corrects a little all the time
    corrected_at = times(pick(rng, (2, 10)))
    frame = np.zeros((len(corrected_at), 3)) + (
        pick(rng, (-5, 5)),
        pick(rng, (-5, 5)),
        pick(rng, (-3, 3)),
    )
    frame[:, :2] += np.cumsum(rng.normal(0, 0.006, (len(corrected_at), 2)), axis=0)
    frame[:, 2] += np.cumsum(rng.normal(0, 0.0015, len(corrected_at)))
    for at, size in jumps:
        k = np.searchsorted(corrected_at, at)
        if k == len(corrected_at):
            continue
        angle = pick(rng, (-np.pi, np.pi))
        old = frame[k:].copy()
        rotation = rng.normal(0, 0.15) * size
        here = np.array([np.interp(at, t, x), np.interp(at, t, y)])
        frame[k:, 2] += rotation
        # The robot, not the origin of the frame, moves by this size.
        c, s = np.cos(old[:, 2]), np.sin(old[:, 2])
        before = old[:, :2] + np.stack([c * here[0] - s * here[1], s * here[0] + c * here[1]], 1)
        c, s = np.cos(frame[k:, 2]), np.sin(frame[k:, 2])
        turned = np.stack([c * here[0] - s * here[1], s * here[0] + c * here[1]], 1)
        frame[k:, :2] = before - turned + size * np.array([np.cos(angle), np.sin(angle)])

    # The local costmap: things around the robot, blown up by the inflation layer
    side_cells, resolution = 60, 0.05
    middle = side_cells / 2
    rows, columns = np.indices((side_cells, side_cells)) + 0.5
    away = np.hypot(rows - middle, columns - middle) * resolution
    is_close = cause == "COSTMAP_INFLATION" or (cause == "LOCALIZATION_DRIFT" and side())
    inscribed = pick(rng, (0.18, 0.35))
    solid = np.zeros((side_cells, side_cells), bool)
    free = inscribed + (
        pick(rng, (0.0, 0.12)) * (1.4 - severity) if is_close else pick(rng, (0.25, 0.9))
    )
    for _ in range(rng.integers(2, 5) if is_close else rng.integers(0, 4)):
        angle = pick(rng, (0, 2 * np.pi))
        reach = (columns - middle) * np.cos(angle) + (rows - middle) * np.sin(angle)
        solid |= (reach * resolution > free) & (rng.random() < 0.9)
    solid &= away > free
    scaling = pick(rng, (1.5, 4)) if is_close else pick(rng, (3, 8))
    inflation = pick(rng, (0.6, 1.0)) if is_close else pick(rng, (0.4, 0.7))
    clear = distances(solid, 40) * resolution
    cost = np.where(clear <= inflation, 98 * np.exp(-scaling * (clear - inscribed)), 0)
    cost = np.where(clear <= inscribed, 99, np.minimum(cost, 98))
    cost = np.where(solid, 100, cost).astype(int)

    def series(at, *columns, **more):
        at = at[:: max(1, int(np.ceil(len(at) / 2000)))]
        rows = {
            "offsetS": at,
            **{name: np.interp(at, t, values) for name, values in columns},
            **more,
        }
        return [dict(zip(rows, map(float, row))) for row in zip(*rows.values())]

    def stream(kind, at):
        past = at[at <= 0]
        gaps = np.diff([*past, 0.0])
        return {
            "kind": kind,
            "name": f"/{kind}",
            "sampleCount": len(at),
            "maxGapS": float(gaps.max()),
            "typicalGapS": float(np.median(gaps)),
        }

    noise = lambda size: rng.normal(0, size, len(t))
    parameters = {"FollowPath.vx_max": vmax, "FollowPath.wz_max": wmax}
    if radius is not None:
        parameters["FollowPath.AckermannConstraints.min_turning_r"] = radius
    optional = ("command", "scan", "localization", "costmap", "parameters")
    gone = {name for name in optional if rng.random() < domain.missing}
    if cause == "COSTMAP_INFLATION":
        gone -= {"costmap"}
    if cause == "LOCALIZATION_DRIFT":
        gone -= {"localization"}
    if cause == "KINEMATICS_LIMIT":
        gone -= {"command", "parameters"}
    if cause == "SENSOR_TF_FAULT":
        gone -= {"scan"}
    command_at = times(20)
    streams = [stream("odometry", odometry_at), stream("tf", tf_at)]
    if "scan" not in gone:
        streams.append(stream("scan", scan_at))
    return {
        "reportId": "abr-this",
        "window": {"fromS": FROM, "toS": TO},
        "streams": streams,
        "odometry": series(
            odometry_at,
            ("x", x),
            ("y", y),
            ("yaw", yaw),
            ("linearMps", driven[0] + noise(0.01)),
            ("angularRps", driven[1] + noise(0.02)),
        ),
        "command": []
        if "command" in gone
        else series(command_at, ("linearMps", v), ("angularRps", w)),
        "localization": []
        if "localization" in gone
        else series(corrected_at, x=frame[:, 0], y=frame[:, 1], yaw=frame[:, 2]),
        "scans": []
        if "scan" in gone
        else series(scan_at, validRatio=valid, nearestM=np.full(len(scan_at), free)),
        "costmap": None
        if "costmap" in gone
        else {
            "offsetS": -pick(rng, (0.0, 1.0)),
            "resolutionM": resolution,
            "origin": {"x": -middle * resolution, "y": -middle * resolution, "yaw": 0.0},
            "robot": {"x": 0.0, "y": 0.0, "yaw": 0.0},
            "width": side_cells,
            "height": side_cells,
            "cells": cost.ravel().tolist(),
        },
        "missing": sorted(gone),
        "parameters": []
        if "parameters" in gone
        else [{"nodeName": "/controller_server", "values": parameters}],
        "kinematicsProfile": {
            "kind": "diff_drive" if radius is None else "ackermann",
            "parameters": [],
        },
        "history": [],
    }


def dataset(count: int, seed: int, domain: Domain):
    """count requests of every cause, with their causes."""
    rng = np.random.default_rng(seed)
    for _ in range(count):
        for cause in CAUSES:
            yield make(cause, rng, domain), cause
