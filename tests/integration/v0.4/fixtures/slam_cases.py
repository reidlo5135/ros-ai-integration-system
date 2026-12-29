"""SLAM maps with a known defect, as requests of POST /v1/slam-map/analyze.

slam_cases.py <cases per set> prints one JSON object per line: {"set", "kind", "seed", "truth", "request"}.

A building is drawn from what a robot saw, so a defect comes from wrong poses or from things that moved.
"office" is the building that the limits of the engine were chosen on, with other seeds. "warehouse" was
never used for that. The seeds start at 70000; the engine was built with seeds below 10000.
"""

import json
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parents[4] / "services/ai/tests"))
import slam_worlds as worlds

from parallel import run

FIRST_SEED = 70_000
BUILDINGS = ("office", "warehouse")


def warehouse(seed: int) -> worlds.World:
    """Rows of shelves and pillars that all look alike, with an aisle in the middle."""
    rng = np.random.default_rng(seed)
    world = worlds.World()
    w, d = world.width, world.depth
    world.solids += [(0, 0, w, 0.2), (0, d - 0.2, w, 0.2), (0, 0, 0.2, d), (w - 0.2, 0, 0.2, d)]
    length, gap, depth = rng.uniform(2.5, 4.5), rng.uniform(1.2, 2.0), rng.uniform(0.6, 1.1)
    for y in (rng.uniform(1.3, 1.8), rng.uniform(3.6, 4.0), rng.uniform(7.6, 8.0), 9.9):
        for x in np.arange(rng.uniform(1.0, 1.8), w - length - 1, length + gap):
            if rng.random() < 0.9:
                world.solids.append((x, y, length, depth))
    for x in np.arange(rng.uniform(3, 5), w - 1, rng.uniform(4, 6)):
        world.solids += [(x, 5.0, 0.3, 0.3), (x, 7.0, 0.3, 0.3)]
    return world


def snapshot(rng) -> list:
    """What the robot runs with. Empty if nobody asked it."""
    if rng.random() < 0.5:
        return []
    values = {
        "loop_search_maximum_distance": round(rng.uniform(2, 12), 2),
        "minimum_travel_distance": round(rng.uniform(0.1, 0.8), 2),
        "minimum_travel_heading": round(rng.uniform(0.1, 0.8), 2),
        "link_match_minimum_response_fine": round(rng.uniform(0.05, 0.3), 2),
        "loop_match_minimum_response_fine": round(rng.uniform(0.3, 0.7), 2),
        "correlation_search_space_smear_deviation": round(rng.uniform(0.02, 0.1), 3),
        "angle_variance_penalty": round(rng.uniform(0.5, 4), 2),
        "min_pass_through": int(rng.integers(1, 5)),
        "occupancy_threshold": round(rng.uniform(0.05, 0.4), 2),
    }
    return [{"nodeName": "/slam_toolbox", "values": values}]


def box_of(points) -> dict:
    x, y = np.array(points)[:, 0], np.array(points)[:, 1]
    return {"minX": x.min(), "minY": y.min(), "maxX": x.max(), "maxY": y.max()}


def skewed_corridor(rng) -> tuple[np.ndarray, dict]:
    """A hall, and a corridor that was driven once and drawn with a wrong heading."""
    degrees = rng.uniform(3, 11) * rng.choice((-1, 1))
    hall, width, length = rng.uniform(5, 9), rng.uniform(1.6, 2.6), rng.uniform(6, 10)
    turn, wall = np.radians(degrees), rng.choice([0.1, 0.15, 0.2, 0.3])
    low, high = 6 - width / 2, 6 + width / 2
    world = worlds.World()
    world.solids = [
        (0, 0, hall, wall), (0, 0, wall, 12), (0, 12 - wall, hall, wall),
        (hall - wall, 0, wall, low), (hall - wall, high, wall, 12 - high),
    ]  # fmt: skip
    for y in (low, high):
        end = (hall + length * np.cos(turn), y + length * np.sin(turn))
        world.slanted.append((hall, y, *end, wall))
    solid = world.solid()
    poses = [(x, y, 0) for x in np.arange(1.5, hall - 1, 1.5) for y in (2, 4, 6, 8, 10)]
    poses += [
        (hall + r * np.cos(turn), 6 + r * np.sin(turn), turn) for r in np.arange(0, length - 1, 0.7)
    ]
    # The robot believes in a pose that is a little wrong each time, as with every other map here.
    scans = [
        (
            worlds.compose(pose, rng.normal(0, (0.015, 0.015, 0.004))),
            worlds.ranges(solid, pose, 0.01, rng),
        )
        for pose in poses
    ]
    # Either of the two walls shows where the corridor is.
    middles = [(x0 + (x1 - x0) / 2, y0 + (y1 - y0) / 2) for x0, y0, x1, y1, _ in world.slanted]
    return worlds.draw(scans), {
        "turnDeg": degrees,
        "wallM": float(wall),
        "regions": [box_of([middle]) for middle in middles],
    }


def make(job: tuple[str, str | None, int]) -> str:
    building, kind, seed = job
    rng = np.random.default_rng([seed, 4])
    world = worlds.office(seed) if building == "office" else warehouse(seed)
    truth: dict = {}
    if kind == "CORRIDOR_SKEW":
        image, truth = skewed_corridor(rng)
        scans: list = []
    else:
        survey, drive = {}, {}
        if kind == "DOUBLE_WALL":
            shift = rng.uniform(0.18, 0.40) * rng.choice((-1, 1))
            truth = {"gapM": abs(shift)}
            survey["believed"] = lambda i, n, pose: (
                worlds.compose(pose, (0, shift, 0)) if i >= n * 2 / 3 else pose
            )
        elif kind == "GHOST_OBSTACLE":
            # A pallet at the side of the aisle that was gone on the way back
            box = (rng.uniform(3, 16), 5.3, rng.uniform(0.4, 0.9), rng.uniform(0.3, 0.45))
            survey["only_early"] = [box]
            truth["regions"] = [box_of([box[:2], (box[0] + box[2], box[1] + box[3])])]
        elif kind == "DRIFT":
            size, way = rng.uniform(0.25, 0.8), rng.uniform(-np.pi, np.pi)
            turn, first = np.radians(rng.uniform(-6, 6)), int(rng.integers(3, 40))
            truth = {"offsetM": size}
            drive["believed"] = lambda i, n, pose: (
                (pose[0] + size * np.cos(way), pose[1] + size * np.sin(way), pose[2] + turn)
                if first <= i < first + 12
                else pose
            )
        elif kind == "NOISE":  # no defect, but twice the noise of the poses
            survey["jitter"] = 0.03
        image = worlds.survey(world, seed, **survey).image
        scans = worlds.drive(world, seed, **drive)
        if kind == "DRIFT":
            truth["regions"] = [box_of([pose for pose, _ in scans[first : first + 12]])]
    return json.dumps(
        {
            "set": building,
            "kind": kind,
            "seed": seed,
            "truth": truth,
            "request": worlds.request(image, scans, snapshot(rng)),
        }
    )


def main():
    count = int(sys.argv[1])
    kinds = ((None, 2), ("NOISE", 1), ("DRIFT", 1), ("GHOST_OBSTACLE", 1), ("DOUBLE_WALL", 1))
    jobs = [
        (building, kind, FIRST_SEED + 1000 * which + 200 * number + i)
        for which, building in enumerate(BUILDINGS)
        for number, (kind, times) in enumerate(kinds)
        for i in range(count * times)
    ]
    # Its building is a hall and a corridor, whatever the set is.
    jobs += [("hall", "CORRIDOR_SKEW", FIRST_SEED + 5000 + i) for i in range(2 * count)]
    for line in run(make, jobs):
        print(line, flush=True)


if __name__ == "__main__":
    main()
