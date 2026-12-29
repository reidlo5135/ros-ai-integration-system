"""Aborts with a known cause, as requests of POST /v1/abort/analyze.

abort_cases.py <cases per cause> prints one JSON object per line: {"set", "cause", "seed", "request"}.

"drive" is a robot that is simulated step by step, with the habits of Nav2: it gives up only after it has
been stuck or blind for a while, and it often spins, backs up or waits before that. It shares no code with
services/ai/training, which made the data of the model. "holdout" comes from that generator, with a seed
that neither the training nor the choice of the thresholds has seen. The cause null is a goal that was
given up although nothing was wrong with the robot, for example because a door was closed.
"""

import json
import sys
from pathlib import Path

import numpy as np

from parallel import run

sys.path.insert(0, str(Path(__file__).parents[4] / "services/ai"))

CAUSES = (
    "LOCALIZATION_DRIFT", "COSTMAP_INFLATION", "PLANNER_OSCILLATION", "KINEMATICS_LIMIT",
    "SENSOR_TF_FAULT", None,
)  # fmt: skip
FIRST_SEED = 91_000
HOLDOUT_SEED = 41
STEP = 0.02
BEFORE, AFTER = 20.0, 5.0
SIDE, CELL = 60, 0.05  # of the local costmap


class Drive:
    """One run of BEFORE + AFTER seconds. The abort is at time 0."""

    def __init__(self, cause: str | None, rng: np.random.Generator):
        self.cause, self.rng = cause, rng
        self.top = (rng.uniform(0.3, 1.5), rng.uniform(0.8, 2.5))  # m/s and rad/s
        self.is_ackermann = rng.random() < 0.25
        self.radius = rng.uniform(0.5, 1.5)
        self.t = np.arange(-BEFORE, AFTER, STEP)
        self.command = np.zeros((len(self.t), 2))
        self.grip = np.ones(len(self.t))  # share of the command that the wheels deliver
        self.silent: dict[str, tuple[float, float]] = {}
        self.blind_from, self.blind_ratio = 99.0, 1.0
        self.jumps: list[tuple[float, float]] = []  # time, size in m
        self.jumps_to = rng.uniform(-np.pi, np.pi)
        self.passage = None  # half the width of the free space around the robot when it stops
        self.cruise()
        getattr(self, (cause or "nothing").lower())()
        self.command[self.t >= 0] = 0

    def between(self, start, end):
        return (self.t >= start) & (self.t < end)

    def cruise(self):
        """Follows a winding path within its limits."""
        rng, t = self.rng, self.t
        speed = self.top[0] * rng.uniform(0.5, 0.95)
        bends = sum(
            np.sin(2 * np.pi * t / rng.uniform(8, 25) + rng.uniform(0, 6)) for _ in range(2)
        )
        turning = bends / 2 * self.top[1] * rng.uniform(0.1, 0.5)
        if self.is_ackermann:
            turning = np.clip(turning, -0.8 * speed / self.radius, 0.8 * speed / self.radius)
        self.command[:] = np.stack([np.full(len(t), speed), turning], axis=1)

    def stop(self, start):
        self.command[self.t >= start] = 0

    def recover(self, start):
        """Nav2 stops, and in half of the cases tries its recovery behaviors before it gives up."""
        rng = self.rng
        self.stop(start)
        if rng.random() < 0.5:
            return
        at = start + rng.uniform(0.3, 1)
        for behavior in rng.permutation(["spin", "back up", "wait"]):
            if behavior == "spin" and not self.is_ackermann:
                rate = min(1.0, self.top[1]) * rng.choice((-1, 1))
                self.command[self.between(at, min(0, at + 1.57 / abs(rate))), 1] = rate
                at += 1.57 / abs(rate)
            elif behavior == "back up":
                self.command[self.between(at, min(0, at + 2)), 0] = -0.15
                at += 2
            else:
                at += rng.uniform(1, 3)

    # What goes wrong

    def nothing(self):
        self.recover(-self.rng.uniform(1, 10))

    def sensor_tf_fault(self):
        rng = self.rng
        lasts = rng.uniform(0.8, 5)
        kind = rng.choice(["scan", "tf", "odometry", "blind"])
        start = -lasts - rng.uniform(0, 1.5)
        if kind == "blind":  # covered, or looking into the sun
            self.blind_from, self.blind_ratio = start, rng.uniform(0.0, 0.15)
        else:
            self.silent[kind] = (start, start + lasts)
        self.stop(start + rng.uniform(0.3, 0.8))  # the controller refuses to drive on old data

    def localization_drift(self):
        rng = self.rng
        stuck = -rng.uniform(0.5, 6)
        if rng.random() < 0.7:
            self.jumps.append((stuck - rng.uniform(0, 3), rng.uniform(0.3, 1.5)))
        else:  # wanders off with every update
            total, count = rng.uniform(0.6, 2.0), int(rng.integers(5, 10))
            start = stuck - rng.uniform(2, 4)
            self.jumps += [(at, total / count) for at in np.linspace(start, stuck, count)]
        if rng.random() < 0.4:  # what is around the robot is not where the map says
            self.passage = rng.uniform(0.0, 0.3)
        self.recover(stuck)

    def costmap_inflation(self):
        self.passage = self.rng.uniform(0.0, 0.12)
        self.recover(-self.rng.uniform(1, 10))

    def planner_oscillation(self):
        rng = self.rng
        lasts, period = rng.uniform(6, 14), rng.uniform(1.0, 4.0)
        part = self.between(-lasts, 0)
        wave = np.sin(2 * np.pi * self.t[part] / period + rng.uniform(0, 6))
        self.command[part, 1] = np.clip(1.5 * wave, -1, 1) * self.top[1] * rng.uniform(0.3, 0.9)
        # A vehicle that cannot turn on the spot has to drive to change its heading.
        share = rng.uniform(0.3, 0.6) if self.is_ackermann else rng.uniform(0.0, 0.25)
        back_and_forth = np.sign(np.sin(2 * np.pi * self.t[part] / (2.7 * period)))
        self.command[part, 0] = self.top[0] * share * back_and_forth
        if self.is_ackermann:
            limit = np.abs(self.command[part, 0]) / self.radius
            self.command[part, 1] = np.clip(self.command[part, 1], -limit, limit)

    def kinematics_limit(self):
        rng = self.rng
        stuck = -rng.uniform(0, 5)
        part = self.between(stuck - rng.uniform(3, 8), stuck)
        kind = rng.choice(["wheels", "speed", "bend"])
        if kind == "wheels":  # a slope, a heavy load or a wet floor
            self.grip[part] = 1 - rng.uniform(0.45, 0.95)
        elif kind == "speed":  # the planner is configured for a faster robot
            self.command[part] *= rng.uniform(1.15, 2.0) * self.top[0] / self.command[part, :1]
        else:
            tight = self.command[part, 0] / self.radius if self.is_ackermann else self.top[1]
            self.command[part, 1] = tight * rng.uniform(1.15, 2.0) * rng.choice((-1, 1))
        self.recover(stuck)

    # What was recorded of it

    def motion(self):
        """The robot follows with a delay and cannot do more than it can."""
        rng = self.rng
        lag = rng.uniform(0.08, 0.35)
        speed, now = np.zeros_like(self.command), self.command[0].copy()
        for i, wanted in enumerate(self.command * self.grip[:, None]):
            now += STEP / lag * (np.clip(wanted, -np.array(self.top), self.top) - now)
            speed[i] = now
        yaw = rng.uniform(-3, 3) + np.cumsum(speed[:, 1]) * STEP
        x = np.cumsum(speed[:, 0] * np.cos(yaw)) * STEP + rng.uniform(-30, 30)
        y = np.cumsum(speed[:, 0] * np.sin(yaw)) * STEP + rng.uniform(-30, 30)
        return speed, np.stack([x, y, yaw], axis=1)

    def times(self, name, rate):
        at = np.arange(-BEFORE + self.rng.uniform(0, 1 / rate), AFTER, 1 / rate)
        at = np.sort(at + self.rng.normal(0, 0.08 / rate, len(at)))
        start, end = self.silent.get(name, (99, 99))
        return at[(at < start) | (at >= end)]

    def corrections(self, pose, at):
        """map -> odom. The filter only updates after the robot has moved, but is sent all the time."""
        rng = self.rng
        frame = np.array([rng.uniform(-9, 9), rng.uniform(-9, 9), rng.uniform(-3, 3)])
        rows, last, jumps = [], pose[0], sorted(self.jumps)
        for t in at:
            here = np.array([np.interp(t, self.t, pose[:, i]) for i in range(3)])
            size = 0.0
            while jumps and jumps[0][0] <= t:
                size += jumps.pop(0)[1]
            has_moved = np.hypot(*(here - last)[:2]) > 0.2 or abs(here[2] - last[2]) > 0.2
            if size > 0 or has_moved:
                way, last = self.jumps_to + rng.normal(0, 0.3), here
                error = np.array([np.cos(way), np.sin(way)]) * size + rng.normal(0, 0.012, 2)
                turn = rng.normal(0, 0.004 + 0.12 * size)
                # Moves the robot by the error, wherever the frame odom has its origin.
                robot = frame[:2] + rotate(frame[2], here[:2]) + error
                frame = np.array([*(robot - rotate(frame[2] + turn, here[:2])), frame[2] + turn])
            rows.append(frame)
        return np.array(rows)

    def costmap(self):
        """Obstacles around the robot, with the inflation layer of Nav2."""
        rng = self.rng
        inscribed = rng.uniform(0.18, 0.35)
        rows, columns = np.indices((SIDE, SIDE)) + 0.5
        x, y = (columns - SIDE / 2) * CELL, (rows - SIDE / 2) * CELL
        solid = np.zeros((SIDE, SIDE), bool)
        way = rng.uniform(0, np.pi)
        across, along = -x * np.sin(way) + y * np.cos(way), x * np.cos(way) + y * np.sin(way)
        if self.passage is not None:
            clear = inscribed + self.passage
            solid |= (across > clear) | (across < -clear - rng.uniform(0, 0.1))
            if rng.random() < 0.5:  # a dead end
                solid |= along > clear + rng.uniform(0, 0.4)
            scaling, inflation = rng.uniform(1.5, 4), rng.uniform(0.6, 1.0)
        else:
            if rng.random() < 0.6:  # a wall at the side
                solid |= across > inscribed + rng.uniform(0.3, 1.0)
            for _ in range(rng.integers(0, 4)):
                angle, away = rng.uniform(0, 2 * np.pi), inscribed + rng.uniform(0.35, 1.2)
                size = rng.uniform(0.1, 0.3)
                middle = (away + size) * np.array([np.cos(angle), np.sin(angle)])
                solid |= np.hypot(x - middle[0], y - middle[1]) < size
            scaling, inflation = rng.uniform(3, 8), rng.uniform(0.4, 0.7)
        cost = np.zeros((SIDE, SIDE))
        if solid.any():
            walls = np.stack([x[solid], y[solid]], axis=1)
            points = np.stack([x.ravel(), y.ravel()], axis=1)
            nearest = np.array([np.hypot(*(walls - point).T).min() for point in points])
            nearest = nearest.reshape(cost.shape)
            cost = np.where(nearest <= inflation, 98 * np.exp(-scaling * (nearest - inscribed)), 0)
            cost = np.where(nearest <= inscribed, 99, np.minimum(cost, 98))
            cost[solid] = 100
        return cost.astype(int).ravel().tolist()

    def request(self) -> dict:
        rng = self.rng
        speed, pose = self.motion()
        rates = {
            "odometry": rng.uniform(10, 60),
            "scan": rng.uniform(6, 20),
            "tf": rng.uniform(10, 50),
        }
        at = {name: self.times(name, rate) for name, rate in rates.items()}
        at["command"] = self.times("command", rng.uniform(10, 20))
        valid = np.clip(rng.uniform(0.45, 1.0) + rng.normal(0, 0.03, len(at["scan"])), 0, 1)
        valid[at["scan"] >= self.blind_from] *= self.blind_ratio
        frames_at = self.times("localization", rng.uniform(5, 20))
        frames = self.corrections(pose, frames_at)

        def series(times, **columns):
            return [
                {
                    "offsetS": float(t),
                    **{name: round(float(values[i]), 5) for name, values in columns.items()},
                }
                for i, t in enumerate(times)
            ]

        def at_times(times, values):
            return np.interp(times, self.t, values) + rng.normal(0, 0.01, len(times))

        parameters = {"FollowPath.vx_max": self.top[0], "FollowPath.wz_max": self.top[1]}
        if self.is_ackermann:
            parameters["FollowPath.AckermannConstraints.min_turning_r"] = self.radius
        request = {
            "reportId": "abr-this",
            "window": {"fromS": -BEFORE, "toS": AFTER},
            "streams": [self.stream(name, at[name]) for name in at],
            "odometry": series(
                at["odometry"],
                **{name: np.interp(at["odometry"], self.t, pose[:, i]) for i, name in enumerate(("x", "y", "yaw"))},
                linearMps=at_times(at["odometry"], speed[:, 0]),
                angularRps=at_times(at["odometry"], speed[:, 1]),
            ),
            "command": series(
                at["command"],
                linearMps=self.command[np.searchsorted(self.t, at["command"]).clip(0, len(self.t) - 1), 0],
                angularRps=self.command[np.searchsorted(self.t, at["command"]).clip(0, len(self.t) - 1), 1],
            ),
            "localization": series(frames_at, x=frames[:, 0], y=frames[:, 1], yaw=frames[:, 2]),
            "scans": [
                {"offsetS": float(t), "validRatio": float(share), "nearestM": 0.5}
                for t, share in zip(at["scan"], valid, strict=True)
            ],
            "costmap": {
                "offsetS": -rng.uniform(0, 0.5),
                "resolutionM": CELL,
                "origin": {"x": -SIDE * CELL / 2, "y": -SIDE * CELL / 2, "yaw": 0.0},
                "robot": {"x": 0.0, "y": 0.0, "yaw": 0.0},
                "width": SIDE,
                "height": SIDE,
                "cells": self.costmap(),
            },
            "missing": [],
            "parameters": [{"nodeName": "/controller_server", "values": parameters}],
            "kinematicsProfile": {
                "kind": "ackermann" if self.is_ackermann else "diff_drive",
                "parameters": [],
            },
            "history": [],
        }  # fmt: skip
        if rng.random() < 0.2:  # nobody asked for the parameters
            request["parameters"] = []
        return request

    @staticmethod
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


def rotate(angle, point):
    c, s = np.cos(angle), np.sin(angle)
    return np.array([c * point[0] - s * point[1], s * point[0] + c * point[1]])


def make(job: tuple[str, int, int]) -> str:
    source, which, i = job
    cause = CAUSES[which]
    if source == "drive":
        rng = np.random.default_rng([FIRST_SEED + i, which])
        request = Drive(cause, rng).request()
    else:
        from training.abort_data import TEST
        from training.abort_data import make as simulate

        request = simulate(cause, np.random.default_rng([HOLDOUT_SEED, which, i]), TEST)
    # Without a command or a limit to compare with, nobody can see that a robot was asked for too much.
    lacks = [
        name
        for name in ("command", "costmap", "localization", "scans", "parameters")
        if not request[name]
    ]
    return json.dumps(
        {"set": source, "cause": cause, "seed": i, "lacks": lacks, "request": request}
    )


def main():
    count = int(sys.argv[1])
    jobs = [
        (source, which, i)
        for source in ("drive", "holdout")
        for which in range(len(CAUSES))
        for i in range(count)
    ]
    for line in run(make, jobs, chunksize=4):
        print(line, flush=True)


if __name__ == "__main__":
    main()
