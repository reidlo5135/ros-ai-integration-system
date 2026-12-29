"""Buildings, a robot that maps them, and the mistakes that SLAM makes. Nothing is drawn by hand: a
defect of a map comes from wrong poses or from things that moved while it was made."""

import zlib
from base64 import b64encode
from dataclasses import dataclass, field

import numpy as np

RESOLUTION = 0.05
BEAMS = 360
RANGE = 10.0


@dataclass
class World:
    width: float = 20.0
    depth: float = 12.0
    solids: list = field(default_factory=list)  # x, y, width, depth
    slanted: list = field(default_factory=list)  # x0, y0, x1, y1, thickness

    def solid(self, extra=()) -> np.ndarray:
        """Fine enough that rays do not see the cells."""
        step = RESOLUTION / 2
        y, x = np.mgrid[0 : self.depth : step, 0 : self.width : step] + step / 2
        full = np.zeros(x.shape, bool)
        for left, bottom, width, depth in [*self.solids, *extra]:
            full |= (x >= left) & (x < left + width) & (y >= bottom) & (y < bottom + depth)
        for x0, y0, x1, y1, thickness in self.slanted:
            length = np.hypot(x1 - x0, y1 - y0)
            ux, uy = (x1 - x0) / length, (y1 - y0) / length
            along, across = (x - x0) * ux + (y - y0) * uy, (y - y0) * ux - (x - x0) * uy
            full |= (along >= 0) & (along <= length) & (abs(across) <= thickness / 2)
        return full


def office(seed: int) -> World:
    """Rooms on both sides of a corridor, thick walls, doors and furniture."""
    rng = np.random.default_rng(seed)
    wall = rng.choice([0.1, 0.15, 0.2, 0.3])
    world = World()
    w, d = world.width, world.depth
    world.solids += [
        (0, 0, w, wall),
        (0, d - wall, w, wall),
        (0, 0, wall, d),
        (w - wall, 0, wall, d),
    ]
    corridor = (rng.uniform(4.6, 5.2), rng.uniform(6.8, 7.4))
    for side, y in enumerate((corridor[0] - wall, corridor[1])):
        doors = np.sort(rng.uniform(1.5, w - 2.5, 3))
        left = 0.0
        for door in doors:
            if door > left:
                world.solids.append((left, y, door - left, wall))
            left = max(left, door + rng.uniform(1.0, 1.4))
        world.solids.append((left, y, w - left, wall))
        bottom, top = (0.0, corridor[0]) if side == 0 else (corridor[1], d)
        for x in np.sort(rng.uniform(3, w - 3, 2)):
            if all(not door - 0.6 < x < door + 1.8 for door in doors):
                world.solids.append((x, bottom, wall, top - bottom))
    for _ in range(rng.integers(3, 9)):
        width, depth = rng.uniform(0.3, 1.6, 2)
        x, y = rng.uniform(0.5, w - 2), rng.choice([rng.uniform(0.5, 2.8), rng.uniform(8.4, 10)])
        world.solids.append((x, y, width, depth))
    return world


def ranges(solid: np.ndarray, pose, noise: float, rng) -> np.ndarray:
    """What a lidar sees all around. NaN where nothing is in range."""
    step = RESOLUTION / 2
    ways = np.arange(0.1, RANGE, step * 0.8)
    angles = pose[2] + np.arange(BEAMS) * 2 * np.pi / BEAMS - np.pi
    x = ((pose[0] + np.outer(np.cos(angles), ways)) / step).astype(int)
    y = ((pose[1] + np.outer(np.sin(angles), ways)) / step).astype(int)
    inside = (x >= 0) & (y >= 0) & (x < solid.shape[1]) & (y < solid.shape[0])
    hit = inside & solid[y.clip(0, solid.shape[0] - 1), x.clip(0, solid.shape[1] - 1)]
    found = ways[hit.argmax(axis=1)] + rng.normal(0, noise, BEAMS)
    return np.where(hit.any(axis=1), found, np.nan)


def compose(pose, error):
    c, s = np.cos(error[2]), np.sin(error[2])
    return (
        c * pose[0] - s * pose[1] + error[0],
        s * pose[0] + c * pose[1] + error[1],
        pose[2] + error[2],
    )


def draw(scans) -> np.ndarray:
    """The map of (pose, ranges), as slam_toolbox decides: a cell is a wall if at least 10 % of the
    beams that came there ended there. 0 occupied, 205 unknown, 254 free; row 0 at the bottom."""
    margin = 2.0
    size = (int((12 + 2 * margin) / RESOLUTION), int((20 + 2 * margin) / RESOLUTION))
    passed, hit = np.zeros(size[0] * size[1]), np.zeros(size[0] * size[1])
    for pose, seen in scans:
        angles = pose[2] + np.arange(BEAMS) * 2 * np.pi / BEAMS - np.pi
        length = np.nan_to_num(seen, nan=RANGE)
        ways = np.arange(0, RANGE, RESOLUTION * 0.7)
        beam, step = np.nonzero(ways[None] < length[:, None] - RESOLUTION / 2)
        for into, r, angle in (
            (passed, ways[step], angles[beam]),
            (hit, seen[~np.isnan(seen)], angles[~np.isnan(seen)]),
        ):
            x = ((pose[0] + r * np.cos(angle) + margin) / RESOLUTION).astype(int)
            y = ((pose[1] + r * np.sin(angle) + margin) / RESOLUTION).astype(int)
            ok = (x >= 0) & (y >= 0) & (x < size[1]) & (y < size[0])
            into += np.bincount(y[ok] * size[1] + x[ok], minlength=len(into))
    total = passed + hit
    image = np.full(len(total), 205, np.uint8)
    image[total >= 2] = 254
    image[(total >= 2) & (hit >= 0.1 * total)] = 0
    return image.reshape(size)


def pgm(image: np.ndarray) -> bytes:
    return b"P5\n%d %d\n255\n" % image.shape[::-1] + image[::-1].tobytes()


def map_request(content: bytes, **changes) -> dict:
    return {
        "resolutionM": RESOLUTION,
        "origin": {"x": -2.0, "y": -2.0, "yaw": 0.0},
        "negate": False,
        "occupiedThreshold": 0.65,
        "freeThreshold": 0.196,
        "imageZlibBase64": b64encode(zlib.compress(content)).decode(),
        **changes,
    }


def request(image: np.ndarray | bytes, scans=(), parameters=(), **changes) -> dict:
    content = image if isinstance(image, bytes) else pgm(image)
    return {
        "map": map_request(content, **changes),
        "scans": [
            {
                "recordedAtS": float(i),
                "sensor": dict(zip(("x", "y", "yaw"), map(float, pose))),
                "angleMinRad": -np.pi,
                "angleIncrementRad": 2 * np.pi / BEAMS,
                "rangesM": [None if np.isnan(r) else round(float(r), 3) for r in seen],
            }
            for i, (pose, seen) in enumerate(scans)
        ],
        "missing": [],
        "parameters": list(parameters),
    }


def route(world: World, rng, count: int = 60) -> list:
    """Along the corridor and back, with looks into the rooms where there is space."""
    solid = world.solid()
    there = [(x, 6.0 + 0.3 * np.sin(x), 0.1 * np.cos(x)) for x in np.linspace(1, 19, count // 3)]
    back = [(x, y, yaw + np.pi) for x, y, yaw in there[::-1]]
    rooms: list = []
    while len(rooms) < count - 2 * len(there):
        x, y = rng.uniform(1, 19), rng.uniform(1, 11)
        r, c, a = int(y / 0.025), int(x / 0.025), 14
        if not solid[r - a : r + a, c - a : c + a].any():
            rooms.append((x, y, rng.uniform(-np.pi, np.pi)))
    return there + rooms + back


@dataclass
class Mapped:
    image: np.ndarray
    scans: list  # what the robot recorded: (believed pose, ranges)


def survey(
    world: World, seed: int, believed=lambda i, n, pose: pose, only_early=(), jitter: float = 0.015
) -> Mapped:
    """The robot maps the world with the poses it believes in. only_early are solids that leave after
    the first half of the drive."""
    rng = np.random.default_rng(seed)
    path = route(world, rng)
    early, late = world.solid(only_early), world.solid()
    scans = []
    for i, pose in enumerate(path):
        seen = ranges(early if i < len(path) / 2 else late, pose, 0.01, rng)
        noise = rng.normal(0, (jitter, jitter, jitter / 4))
        scans.append((compose(believed(i, len(path), pose), noise * (1, 1, 1)), seen))
    return Mapped(draw(scans), scans)


def drive(world: World, seed: int, believed=lambda i, n, pose: pose, count: int = 60) -> list:
    """Scans of another drive through the world, with the poses that the robot believed in."""
    rng = np.random.default_rng(seed + 1000)
    solid = world.solid()
    path = route(world, rng, count)
    return [
        (
            compose(believed(i, len(path), pose), rng.normal(0, (0.02, 0.02, 0.005))),
            ranges(solid, pose, 0.01, rng),
        )
        for i, pose in enumerate(path)
    ]
