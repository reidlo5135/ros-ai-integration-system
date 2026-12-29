"""Compares rais::analytics with the rule baseline on the same scans, and follows robots with it.

trust_cases.py <trust_eval> <worlds> prints one JSON object per line: {"type": "scan" | "drive", ...}.
The seeds start at 80000 and were not used while the library was written.
"""

import json
import subprocess
import sys

import numpy as np

import trust_baseline as baseline
from parallel import run

FIRST_SEED = 80_000
SIZE, RESOLUTION = (18.0, 14.0), 0.05
BEAMS, RANGE_MIN, RANGE_MAX, NOISE = 120, 0.15, 8.0, 0.02
ANGLES = -np.pi + np.arange(BEAMS) * 2 * np.pi / BEAMS
# name: how far the estimate is off in m, and turned in degrees
ERRORS = {
    "right": ((0.0, 0.10), (0, 2)),
    "off 0.3-0.6 m": ((0.3, 0.6), (0, 5)),
    "off 0.6-1.4 m": ((0.6, 1.4), (0, 10)),
    "off 2-4 m": ((2.0, 4.0), (0, 20)),
    "turned 8-15 deg": ((0.0, 0.05), (8, 15)),
}
CHANGED = (0.0, 0.3)  # share of the furniture that was moved since the map was made
SCANS, EVENT = 40, 20
DRIVES = ("steady", "jump", "jump without odometry", "furniture moved", "laser covered")


def furniture(seed: int, rng) -> list:
    if seed % 2:  # shelves that all look alike
        pitch, length = rng.uniform(2.4, 3.2), rng.uniform(3, 5)
        return [
            (x, y, length, 0.8)
            for x in np.arange(1.8, SIZE[0] - length - 1, length + 1.8)
            for y in np.arange(1.8, SIZE[1] - 2, pitch)
        ]
    return [
        (*rng.uniform(0.5, (SIZE[0] - 3, SIZE[1] - 3)), *rng.uniform(0.4, 2.6, 2))
        for _ in range(rng.integers(8, 16))
    ]


def rearranged(boxes: list, share: float, rng) -> list:
    count = round(share * len(boxes))
    gone = set(rng.choice(len(boxes), count, replace=False).tolist())
    new = [
        (*rng.uniform(0.5, (SIZE[0] - 2, SIZE[1] - 2)), *rng.uniform(0.3, 1.2, 2))
        for _ in range(2 * count)
    ]
    return [box for i, box in enumerate(boxes) if i not in gone] + new


def draw(boxes: list) -> baseline.Map:
    y, x = (
        np.indices((round(SIZE[1] / RESOLUTION), round(SIZE[0] / RESOLUTION))) + 0.5
    ) * RESOLUTION
    occupied = (x < 0.1) | (y < 0.1) | (x > SIZE[0] - 0.1) | (y > SIZE[1] - 0.1)
    for left, bottom, width, depth in boxes:
        occupied |= (x > left) & (x < left + width) & (y > bottom) & (y < bottom + depth)
    return baseline.Map(occupied, RESOLUTION)


def is_free(worlds: list, x: float, y: float) -> bool:
    reach = 7  # cells, so 0.35 m
    row, column = int(y / RESOLUTION), int(x / RESOLUTION)
    return all(
        reach <= row < world.occupied.shape[0] - reach
        and reach <= column < world.occupied.shape[1] - reach
        and not world.occupied[
            row - reach : row + reach + 1, column - reach : column + reach + 1
        ].any()
        for world in worlds
    )


def free_pose(worlds: list, rng) -> np.ndarray:
    while True:
        pose = np.array([*rng.uniform((0.5, 0.5), SIZE), rng.uniform(-np.pi, np.pi)])
        if is_free(worlds, *pose[:2]):
            return pose


def look(world: baseline.Map, pose, rng) -> np.ndarray:
    ranges = world.cast(pose[0], pose[1], ANGLES + pose[2], RANGE_MIN, RANGE_MAX)
    ranges = np.where(ranges < RANGE_MAX, ranges + rng.normal(0, NOISE, BEAMS), np.nan)
    return np.where((ranges >= RANGE_MIN) & (ranges < RANGE_MAX), ranges, np.nan)


def line(is_first: bool, in_map, in_odom, scan) -> str:
    odometry = [0, 0, 0, 0] if in_odom is None else [1, *in_odom]
    values = [int(is_first), *in_map, *odometry, *np.nan_to_num(scan)]
    return " ".join(f"{value:.6f}" if isinstance(value, float) else str(value) for value in values)


def path(worlds: list, rng) -> list:
    pose = free_pose(worlds, rng)
    result = []
    while len(result) < SCANS:
        result.append(pose)
        step = pose + [0.08 * np.cos(pose[2]), 0.08 * np.sin(pose[2]), rng.normal(0, 0.02)]
        pose = step if is_free(worlds, *step[:2]) else pose + [0, 0, 0.15]
    return result


def check_world(job: tuple[str, int]) -> list[dict]:
    program, seed = job
    rng = np.random.default_rng([seed, 4])
    boxes = furniture(seed, rng)
    known = draw(boxes)
    changed = {share: draw(rearranged(boxes, share, rng)) for share in CHANGED}
    rows = ["".join("01"[cell] for cell in row) for row in known.occupied.astype(int)]
    shape = known.occupied.shape
    lines = [f"{shape[1]} {shape[0]} {RESOLUTION}", *rows]
    lines.append(f"{BEAMS} {-np.pi} {2 * np.pi / BEAMS} {RANGE_MIN} {RANGE_MAX}")
    results = []
    for share, actual in changed.items():
        for error, (distance, turn) in ERRORS.items():
            for _ in range(3):
                truth = free_pose([known, actual], rng)
                scan = look(actual, truth, rng)
                way = rng.uniform(-np.pi, np.pi)
                off = rng.uniform(*distance) * np.array([np.cos(way), np.sin(way)])
                pose = truth + [*off, np.radians(rng.uniform(*turn)) * rng.choice((-1, 1))]
                verdict = baseline.judge(known, scan, ANGLES, pose, RANGE_MIN, RANGE_MAX)
                results.append(
                    {"type": "scan", "error": error, "changed": share, "baseline": verdict}
                )
                lines.append(line(True, pose, None, scan))
    for name in DRIVES:
        actual = changed[CHANGED[1]] if name == "furniture moved" else known
        route = path([known, actual], rng)
        way, size = rng.uniform(-np.pi, np.pi), rng.uniform(0.5, 1.2)
        jump = np.array([size * np.cos(way), size * np.sin(way), 0.0])
        start = route[0]
        for i, truth in enumerate(route):
            has_happened = i >= EVENT
            scan = look(actual if has_happened else known, truth, rng)
            if name == "laser covered" and has_happened:
                scan[:] = np.nan
            in_map = truth + rng.normal(0, (0.015, 0.015, 0.005))
            if name.startswith("jump") and has_happened:
                in_map = in_map + jump
            in_odom = None if name == "jump without odometry" else truth - [*start[:2], 0.0]
            results.append({"type": "drive", "drive": name, "world": seed, "step": i - EVENT})
            lines.append(line(i == 0, in_map, in_odom, scan))
    output = subprocess.run(
        [program], input="\n".join(lines), capture_output=True, text=True, check=True
    ).stdout.splitlines()
    names = ("residual", "valid", "fit", "matchFit", "offset", "yaw", "unexplained", "us")
    for result, answer in zip(results, output, strict=True):
        level, score, *numbers, followed, followed_score, tags = answer.split()
        if result["type"] == "scan":
            result["native"] = {"level": level, "score": float(score)}
            result["native"] |= dict(zip(names, map(float, numbers), strict=True))
        else:
            result |= {"level": followed, "score": float(followed_score), "tags": tags.split(",")}
    return results


def main():
    program, count = sys.argv[1], int(sys.argv[2])
    for results in run(check_world, [(program, FIRST_SEED + i) for i in range(count)]):
        for result in results:
            print(json.dumps(result), flush=True)


if __name__ == "__main__":
    main()
