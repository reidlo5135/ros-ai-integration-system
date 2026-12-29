"""UC-1: finds places where a SLAM map contradicts itself, or the scans that were taken in it.

Four checks, all of them rules on geometry. DOUBLE_WALL and CORRIDOR_SKEW need only the map. DRIFT and
GHOST_OBSTACLE compare it with scans and the poses that the robot believed in.
"""

from dataclasses import dataclass
from math import atan2, cos, degrees, hypot, pi, radians, sin

import numpy as np

from .grid import Grid, components, distances
from .parameters import Patches, at_least, at_most, scaled

ENGINE_VERSION = "slam-map-rules/1.0.0"
KINDS = ("DRIFT", "GHOST_OBSTACLE", "DOUBLE_WALL", "CORRIDOR_SKEW")
MAX_DEFECTS_PER_KIND = 50

# Scan matching, as in rais::analytics
SEARCH_RADIUS = 1.0
SEARCH_BEAMS = 90
MIN_VALID = 0.10
MIN_SCANS = 10
RESIDUAL_LIMIT = 1.0

# DRIFT
DRIFT_OFFSET = 0.20
DRIFT_YAW = radians(3)
DRIFT_GAIN = 0.10
DRIFT_RUN = 4

# GHOST_OBSTACLE
GHOST_SCANS = 4
GHOST_MEDIAN_SCANS = 5  # fewer are often beams that graze a wall
GHOST_HIT_SHARE = 0.1
GHOST_CELLS = 4

# DOUBLE_WALL
WALL_GAP = (0.08, 0.45)
WALL_LENGTH = 1.0
NARROW_GAP = 0.20  # below this, noise of the poses also splits the end of a wall
NARROW_LENGTH = 2.5
WALL_THICKNESS = 0.16

# CORRIDOR_SKEW
SKEW = (radians(2), radians(12))
SKEW_LENGTH = 3.0
SKEW_OFFSET = 0.15  # in m, between the two ends of the wall
GRID_SUPPORT = 0.5  # of the walls, by length: the building is what most of them agree on
GRID_LENGTH = 10.0

DIRECTIONS = np.arange(36) * pi / 36


@dataclass
class Scan:
    time: float
    sensor: np.ndarray  # x, y in cells of the grid
    yaw: float
    beams: np.ndarray  # the ends of the beams that hit something, in cells, in the sensor frame
    valid: float
    # Filled in by match()
    fit: float = 0.0
    shift: tuple[float, float, float] = (0.0, 0.0, 0.0)  # to the best pose nearby, in cells and rad
    best_fit: float = 0.0
    outside: float = 0.0  # share of the beams that end where the map knows nothing

    @property
    def is_mapped(self) -> bool:
        """Whether the map can be blamed: a room that was never mapped fits nowhere either."""
        return self.outside <= 0.4 or self.best_fit >= 0.8

    def ends(self, shift=(0.0, 0.0, 0.0)) -> np.ndarray:
        c, s = cos(self.yaw + shift[2]), sin(self.yaw + shift[2])
        return self.beams @ np.array([[c, s], [-s, c]]) + self.sensor + shift[:2]


def load_scans(grid: Grid, entries: list[dict]) -> list[Scan]:
    scans = []
    for entry in entries:
        ranges = np.array(entry["rangesM"], dtype=float)  # None becomes NaN
        angles = entry["angleMinRad"] + np.arange(len(ranges)) * entry["angleIncrementRad"]
        hit = np.isfinite(ranges)
        ends = np.stack([np.cos(angles), np.sin(angles)], axis=1)[hit] * ranges[hit, None]
        pose = entry["sensor"]
        scans.append(
            Scan(
                entry["recordedAtS"],
                grid.to_grid(np.array([pose["x"], pose["y"]])),
                pose["yaw"] - grid.origin[2],
                ends / grid.resolution,
                float(hit.mean()),
            )
        )
    return [scan for scan in scans if scan.valid >= MIN_VALID and len(scan.beams) > 0]


def match(grid: Grid, agrees: np.ndarray, known: np.ndarray, scan: Scan):
    """Looks for a pose nearby that fits better. A scan that fits well cannot gain enough to count."""
    scan.outside = 1 - float(grid.lookup(known, scan.ends(), False).mean())
    scan.fit = scan.best_fit = float(grid.lookup(agrees, scan.ends(), False).mean())
    if scan.fit > 1 - DRIFT_GAIN:
        return
    beams = scan.beams[:: max(1, len(scan.beams) // SEARCH_BEAMS)]
    unit = 0.1 / grid.resolution
    reach = round(SEARCH_RADIUS / 0.1)
    best = (-1.0, 0.0, 0.0, 0.0)
    coarse = (np.arange(-reach, reach + 1) * unit, np.radians(np.arange(-15, 16, 3)))
    fine = (np.array([-0.5, 0, 0.5]) * unit, np.radians(np.arange(-1.5, 1.6, 0.5)))
    for shifts, turns in (coarse, fine, fine, fine, fine):
        _, x, y, yaw = best
        grid_x, grid_y = (axis.ravel() for axis in np.meshgrid(x + shifts, y + shifts))
        moves = np.stack([grid_x, grid_y], axis=1)
        previous = best
        for turn in yaw + turns:
            c, s = cos(scan.yaw + turn), sin(scan.yaw + turn)
            ends = beams @ np.array([[c, s], [-s, c]]) + scan.sensor
            fit = grid.lookup(agrees, moves[:, None] + ends, False).mean(axis=1)
            # Among near ties the pose closest to the estimate wins, so a corridor is no offset.
            away = np.hypot(grid_x, grid_y) * grid.resolution
            score = fit - 0.02 * away - 0.02 * abs(turn)
            k = int(score.argmax())
            if score[k] > best[0]:
                best = (float(score[k]), float(grid_x[k]), float(grid_y[k]), float(turn))
        if best == previous:
            break
    scan.shift = best[1:]
    scan.best_fit = float(grid.lookup(agrees, scan.ends(scan.shift), False).mean())


# Regions


def hull(points: np.ndarray) -> np.ndarray:
    """The convex hull of x, y points, counterclockwise (Andrew's monotone chain)."""
    points = np.unique(points, axis=0)
    chains = []
    for ordered in (points, points[::-1]):
        chain: list = []
        for p in ordered:
            while len(chain) >= 2:
                a, b = chain[-2], chain[-1]
                if (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) > 1e-12:
                    break
                chain.pop()
            chain.append(p)
        chains += chain[:-1]
    return np.array(chains)


def region(grid: Grid, cells: np.ndarray, margin: float) -> dict:
    """cells are x, y in cells of the grid. The margin in m keeps the area from being empty."""
    around = (
        margin
        / grid.resolution
        * np.array([(cos(angle), sin(angle)) for angle in np.arange(8) * pi / 4 + pi / 8])
    )
    outline = hull(np.concatenate([hull(cells) + step for step in around]))
    while len(outline) > 64:
        outline = outline[::2]
    points = grid.to_map(outline)
    low, high = points.min(axis=0), points.max(axis=0)
    return {
        "boundingBox": {
            "minX": round(float(low[0]), 3),
            "minY": round(float(low[1]), 3),
            "maxX": round(float(high[0]), 3),
            "maxY": round(float(high[1]), 3),
        },
        "polygon": [{"x": round(float(x), 3), "y": round(float(y), 3)} for x, y in points],
    }


def rounded(**values) -> dict:
    return {
        key: round(float(value), 3) if isinstance(value, (float, np.floating)) else value
        for key, value in values.items()
    }


# Checks. Each one returns defects without their IDs.


def find_drift(grid: Grid, scans: list[Scan]) -> tuple[list[dict], bool]:
    """The second result tells that most of the scans disagree with the map."""

    def kind(scan: Scan) -> str | None:
        away = hypot(*scan.shift[:2]) * grid.resolution
        gain = scan.best_fit - scan.fit
        if gain > DRIFT_GAIN and (away > DRIFT_OFFSET or abs(scan.shift[2]) > DRIFT_YAW):
            return "shifted"
        return "nowhere" if scan.best_fit < 0.35 else None

    runs: list[list[int]] = []
    last = -10
    for i, scan in enumerate(scans):
        if kind(scan) is None:
            continue
        if i - last <= 2:  # one good scan in between does not end a run
            runs[-1].append(i)
        else:
            runs.append([i])
        last = i
    is_everywhere = sum(map(len, runs)) > 0.5 * len(scans)
    defects = []
    for run in runs:
        if len(run) < DRIFT_RUN:
            continue
        part = [scans[i] for i in run]
        shifted = [scan for scan in part if kind(scan) == "shifted"]
        offsets = [hypot(*scan.shift[:2]) * grid.resolution for scan in shifted]
        turns = [abs(degrees(scan.shift[2])) for scan in shifted]
        offset, turn = (float(np.median(v)) if v else 0.0 for v in (offsets, turns))
        gain = float(np.median([scan.best_fit - scan.fit for scan in shifted])) if shifted else 0.0
        if len(shifted) >= 0.5 * len(part):
            message = (
                f"{len(part)} scans in a row fit the map {offset:.2f} m and {turn:.1f} degrees away"
                " from where the robot believed to be"
            )
            severity = (
                "CRITICAL" if offset > 0.6 else "ERROR" if offset > 0.25 or turn > 5 else "WARNING"
            )
            confidence = min(0.95, 0.4 + 0.05 * len(part) + gain)
        else:
            message = f"{len(part)} scans in a row fit the map nowhere within {SEARCH_RADIUS:.0f} m"
            severity, confidence = "ERROR", 0.5
        path = np.array([scan.sensor for scan in part])
        defects.append(
            {
                "kind": "DRIFT",
                "severity": severity,
                "confidence": round(confidence, 3),
                "region": region(grid, path, 0.5),
                "message": message,
                "evidence": rounded(
                    scans=len(part),
                    scansTotal=len(scans),
                    medianOffsetM=offset,
                    maxOffsetM=max(offsets, default=0.0),
                    medianTurnDeg=turn,
                    medianFit=float(np.median([scan.fit for scan in part])),
                    medianBestFit=float(np.median([scan.best_fit for scan in part])),
                    scope="global" if is_everywhere else "local",
                    fromS=part[0].time,
                    toS=part[-1].time,
                ),
                "suggestion": (
                    "Most of the drive disagrees with the map: check that the map belongs to this"
                    " recording, then map again with loop closure"
                    if is_everywhere
                    else "Drive this part again, or close the loop here, before the map is saved"
                ),
            }
        )
    return defects, is_everywhere


def count_beams(grid: Grid, scans: list[Scan]) -> tuple[np.ndarray, np.ndarray]:
    """In how many scans a cell was passed by a beam, and in how many one ended close to it."""
    size = grid.shape[0] * grid.shape[1]
    passed, hit = np.zeros(size, np.int32), np.zeros(size, np.int32)
    before_end = 0.3 / grid.resolution
    near = [(x, y) for x in (-1, 0, 1) for y in (-1, 0, 1)]

    def count(points: np.ndarray, into: np.ndarray):
        cells = np.floor(points).astype(np.int64)
        x, y = cells[:, 0], cells[:, 1]
        inside = (x >= 0) & (y >= 0) & (x < grid.shape[1]) & (y < grid.shape[0])
        found = np.zeros(size, bool)
        found[y[inside] * grid.shape[1] + x[inside]] = True
        np.add(into, found, out=into, casting="unsafe")

    for scan in scans:
        if scan.best_fit < 0.6:
            continue  # its pose is not known well enough
        sensor = scan.sensor + scan.shift[:2]
        ends = scan.ends(scan.shift)
        length = np.hypot(*(ends - sensor).T)
        direction = (ends - sensor) / length[:, None]
        steps = np.arange(0.2 / grid.resolution, length.max(), 0.8)
        ways = np.broadcast_to(steps, (len(ends), len(steps)))
        beam, step = np.nonzero(ways < length[:, None] - before_end)
        count(sensor + direction[beam] * steps[step][:, None], passed)
        count((ends[:, None] + np.array(near)).reshape(-1, 2), hit)
    return passed.reshape(grid.shape), hit.reshape(grid.shape)


def find_ghosts(grid: Grid, scans: list[Scan], doubled: np.ndarray) -> list[dict]:
    passed, hit = count_beams(grid, scans)
    ghosts = grid.occupied & (passed >= GHOST_SCANS) & (hit <= GHOST_HIT_SHARE * passed)
    # Noise makes walls one or two cells too thick. That is not an obstacle of its own.
    walls = grid.occupied & (hit >= 2) & (hit > GHOST_HIT_SHARE * passed)
    ghosts &= distances(walls, grid.cells(grid.tolerance)) > grid.cells(grid.tolerance)
    cells = np.flatnonzero(ghosts)
    if len(cells) == 0:
        return []
    groups = components(cells, grid.shape, 2)
    defects = []
    for group in np.unique(groups):
        part = cells[groups == group]
        rows, columns = np.divmod(part, grid.shape[1])
        extent = max(np.ptp(rows), np.ptp(columns)) + 1
        scans_through = float(np.median(passed[rows, columns]))
        if len(part) < GHOST_CELLS or scans_through < GHOST_MEDIAN_SCANS:
            continue
        if doubled[rows, columns].mean() > 0.5:
            continue  # reported as DOUBLE_WALL
        defects.append(
            {
                "kind": "GHOST_OBSTACLE",
                "severity": "ERROR" if extent * grid.resolution > 0.5 else "WARNING",
                "confidence": round(min(0.95, 0.5 + 0.03 * scans_through), 3),
                "region": region(grid, np.stack([columns, rows], axis=1) + 0.5, 0.1),
                "message": (
                    f"The map has an obstacle of {extent * grid.resolution:.2f} m that the beams of"
                    f" {scans_through:.0f} scans went through"
                ),
                "evidence": rounded(
                    cells=len(part),
                    sizeM=float(extent * grid.resolution),
                    medianScansThrough=scans_through,
                    medianScansThatHit=float(np.median(hit[rows, columns])),
                ),
                "suggestion": "Erase this area in the map if nothing stands there now",
            }
        )
    return defects


@dataclass
class Walls:
    """The occupied cells next to free ones, and which way the wall runs there."""

    cells: np.ndarray  # flat indexes
    angles: np.ndarray  # in the frame of the grid, from 0 to pi; NaN where no line is seen

    @property
    def is_line(self) -> np.ndarray:
        return np.isfinite(self.angles)


def turn_between(a, b):
    """Between two directions of lines, from 0 to a right angle."""
    return np.abs((a - b + pi / 2) % pi - pi / 2)


def find_walls(grid: Grid) -> Walls:
    free = np.pad(grid.free, 1)
    beside_free = free[:-2, 1:-1] | free[2:, 1:-1] | free[1:-1, :-2] | free[1:-1, 2:]
    cells = np.flatnonzero(grid.occupied & beside_free)
    centers = np.stack([cells % grid.shape[1], cells // grid.shape[1]], axis=1) + 0.5
    reach = grid.cells(0.5)
    ways = np.concatenate([np.arange(-reach, 0), np.arange(1, reach + 1)])
    support = np.zeros((len(DIRECTIONS), len(cells)), np.float32)
    for i, angle in enumerate(DIRECTIONS):
        for way in ways:
            step = (way * cos(angle), way * sin(angle))
            support[i] += grid.lookup(grid.occupied, centers + step, False)
    support /= len(ways)
    best = support.max(axis=0) if len(cells) else np.zeros(0)
    # The middle of all directions that are nearly as good, because walls are several cells thick.
    weight = np.where(support >= best - 0.05, support, 0)
    doubled = np.arctan2(
        (weight * np.sin(2 * DIRECTIONS)[:, None]).sum(axis=0),
        (weight * np.cos(2 * DIRECTIONS)[:, None]).sum(axis=0),
    )
    # Inside of a filled area every direction is as good, so none is.
    spread = (weight > 0).mean(axis=0)
    angles = np.where((best >= 0.5) & (spread < 0.4), (doubled / 2) % pi, np.nan)
    return Walls(cells, angles)


def find_double_walls(grid: Grid, walls: Walls) -> tuple[list[dict], np.ndarray]:
    """Two walls side by side with free space between them. The near one must be thin with free space
    in front as well: the faces of a thick wall have unknown space between them, and so has a box."""
    marked = np.zeros(grid.shape, bool)
    lines = walls.is_line
    cells, angles = walls.cells[lines], walls.angles[lines]
    if len(cells) == 0:
        return [], marked
    angle_at = np.full(grid.shape[0] * grid.shape[1], np.nan, np.float32)
    angle_at[cells] = angles
    angle_at = angle_at.reshape(grid.shape)
    centers = np.stack([cells % grid.shape[1], cells // grid.shape[1]], axis=1) + 0.5
    thickness = grid.cells(WALL_THICKNESS)
    farthest = grid.cells(WALL_GAP[1] + WALL_THICKNESS)
    links = []
    for side in (1, -1):
        normal = side * np.stack([-np.sin(angles), np.cos(angles)], axis=1)
        steps = np.arange(farthest + 1)
        points = centers[:, None] + normal[:, None] * steps[None, :, None]
        occupied = grid.lookup(grid.occupied, points, False)
        free = grid.lookup(grid.free, points, False)
        front = centers[:, None] - normal[:, None] * np.arange(1, thickness + 3)[None, :, None]
        is_open = grid.lookup(grid.free, front, False).any(axis=1)
        for i in np.flatnonzero(is_open):
            line = occupied[i]
            start = int(np.argmin(line))  # the first cell behind this wall
            if line.all() or start > thickness:
                continue
            behind = np.flatnonzero(line[start:])
            if len(behind) == 0:
                continue
            end = start + int(behind[0])
            gap = (end - start) * grid.resolution
            if not WALL_GAP[0] <= gap <= WALL_GAP[1] or free[i, start:end].mean() < 0.6:
                continue
            x, y = np.floor(points[i, end]).astype(int)
            around = angle_at[max(0, y - 1) : y + 2, max(0, x - 1) : x + 2]
            if np.any(turn_between(around, angles[i]) < radians(12)):
                links.append((i, gap, points[i, : end + 1]))
    if not links:
        return [], marked
    for _, _, points in links:
        x, y = np.floor(points).astype(int).T
        marked[y, x] = True
    area = np.flatnonzero(marked)
    groups = np.full(marked.size, -1)
    groups[area] = components(area, grid.shape, 2)
    by_group: dict[int, list] = {}
    for link in links:
        x, y = np.floor(link[2][0]).astype(int)
        by_group.setdefault(int(groups[y * grid.shape[1] + x]), []).append(link)
    defects = []
    for members in by_group.values():
        points = np.concatenate([points for _, _, points in members])
        index = [i for i, _, _ in members]
        angle = atan2(np.sin(2 * angles[index]).sum(), np.cos(2 * angles[index]).sum()) / 2
        along = centers[index] @ (cos(angle), sin(angle))
        covered = len(np.unique(np.floor(along))) * grid.resolution
        gap = float(np.median([gap for _, gap, _ in members]))
        if covered < (WALL_LENGTH if gap > NARROW_GAP - 1e-6 else NARROW_LENGTH):
            x, y = np.floor(points).astype(int).T
            marked[y, x] = False
            continue
        defects.append(
            {
                "kind": "DOUBLE_WALL",
                "severity": "ERROR" if gap >= 0.15 or covered >= 3 else "WARNING",
                "confidence": round(min(0.95, 0.5 + 0.1 * covered), 3),
                "region": region(grid, points, 0.1),
                "message": f"A wall is there twice, {gap:.2f} m apart, over {covered:.1f} m",
                "evidence": rounded(gapM=gap, lengthM=float(covered), angleDeg=degrees(angle)),
                "suggestion": (
                    "Erase the wall that the current scans do not confirm, or map this area again"
                ),
            }
        )
    return defects, marked


def find_skew(grid: Grid, walls: Walls) -> tuple[list[dict], str | None]:
    """Long walls that nearly, but not quite, follow the two main directions of the building."""
    lines = walls.is_line
    cells, angles = walls.cells[lines], walls.angles[lines]
    segments = []
    if len(cells) > 0:
        near = radians(8)
        groups = components(
            cells, grid.shape, 2, lambda a, b: turn_between(angles[a], angles[b]) < near
        )
        order = np.argsort(groups, kind="stable")
        borders = np.flatnonzero(np.diff(groups[order])) + 1
        for part in np.split(order, borders):
            if len(part) * grid.resolution < 0.5:
                continue
            points = np.stack([cells[part] % grid.shape[1], cells[part] // grid.shape[1]], axis=1)
            middle = points.mean(axis=0)
            values, vectors = np.linalg.eigh(np.cov((points - middle).T))
            along = (points - middle) @ vectors[:, 1]
            length = np.ptp(along) * grid.resolution
            if length < 1.0 or np.sqrt(max(0.0, values[0])) > max(2.0, 0.08 / grid.resolution):
                continue
            angle = atan2(vectors[1, 1], vectors[0, 1]) % pi
            # Two faces of a thick wall, one seen on each half, look like a slanted wall that is wide.
            is_thin = values[0] < 0.75**2
            segments.append((angle, length, points + 0.5, is_thin))
    total = sum(length for _, length, _, _ in segments)
    if total < GRID_LENGTH:
        return [], f"Only {total:.0f} m of straight walls; {GRID_LENGTH:.0f} m are needed"

    def off(angle, axis):
        return (angle - axis + pi / 4) % (pi / 2) - pi / 4

    # The direction, modulo a right angle, that most of the walls agree on.
    candidates = np.radians(np.arange(0, 90, 0.25))
    lengths = np.array([length for _, length, _, _ in segments])
    directions = np.array([angle for angle, _, _, _ in segments])
    support = [lengths[np.abs(off(directions, axis)) < radians(1.5)].sum() for axis in candidates]
    axis = candidates[int(np.argmax(support))]
    agree = np.abs(off(directions, axis)) < radians(1.5)
    axis += float(np.average(off(directions[agree], axis), weights=lengths[agree]))
    share = float(lengths[np.abs(off(directions, axis)) < radians(1.5)].sum() / total)
    if share < GRID_SUPPORT:
        return [], f"The walls have no common direction: {100 * share:.0f} % agree on one"

    skewed = [
        (off(angle, axis), length, points)
        for angle, length, points, is_thin in segments
        if is_thin
        and length >= SKEW_LENGTH
        and SKEW[0] <= abs(off(angle, axis)) <= SKEW[1]
        and length * sin(abs(off(angle, axis))) >= SKEW_OFFSET
    ]
    # The walls of one corridor belong together.
    clusters: list[list] = []
    for wall in skewed:
        close = [
            cluster
            for cluster in clusters
            if any(
                abs(wall[0] - other[0]) < radians(1.5)
                and np.hypot(*(wall[2][::5, None] - other[2][None, ::5]).T).min()
                < 4 / grid.resolution
                for other in cluster
            )
        ]
        clusters = [cluster for cluster in clusters if not any(cluster is c for c in close)]
        clusters.append([wall, *(other for cluster in close for other in cluster)])
    defects = []
    for cluster in clusters:
        angle = degrees(np.average([wall[0] for wall in cluster], weights=[w[1] for w in cluster]))
        length = float(max(wall[1] for wall in cluster))
        defects.append(
            {
                "kind": "CORRIDOR_SKEW",
                "severity": "ERROR" if abs(angle) >= 5 else "WARNING",
                "confidence": round(min(0.9, share * (0.6 + 0.1 * len(cluster))), 3),
                "region": region(grid, np.concatenate([wall[2] for wall in cluster]), 0.1),
                "message": (
                    f"{len(cluster)} wall faces of up to {length:.1f} m are turned by {angle:+.1f}"
                    " degrees against the rest of the building"
                ),
                "evidence": rounded(
                    turnDeg=float(angle),
                    wallFaces=len(cluster),
                    longestWallM=length,
                    buildingDirectionDeg=degrees(axis + grid.origin[2]) % 90,
                    shareOfWallsThatAgree=share,
                ),
                "suggestion": (
                    "Compare with the floor plan. If the walls are straight there, the heading"
                    " drifted on the way: map this corridor again with more overlap"
                ),
            }
        )
    return defects, None


def recommend(defects: list[dict], parameters: list[dict]) -> list[dict]:
    patches = Patches(parameters)
    kinds = {defect["kind"] for defect in defects}
    # If only one of the two is known to run, the other one has nothing to do with the recording.
    maps = patches.observed("slam_toolbox") or not patches.observed("amcl")
    localizes = patches.observed("amcl") or not patches.observed("slam_toolbox")
    if "DRIFT" in kinds and maps:
        reason = "Scans and map disagree: a loop has to be found although the drift is larger"
        patches.add("slam_toolbox", "loop_search_maximum_distance", scaled(1.5, 3, 10), "m", reason)
        reason = "More scans per metre leave less room for drift between them"
        patches.add("slam_toolbox", "minimum_travel_distance", scaled(0.6, 0.2, 0.5), "m", reason)
        patches.add("slam_toolbox", "minimum_travel_heading", scaled(0.6, 0.2, 0.5), "rad", reason)
    if "DRIFT" in kinds and localizes:
        reason = "The estimate lags behind the scans: allow for more error of the odometry"
        patches.add("amcl", "alpha1", scaled(1.5, 0.2, 0.5), None, reason)
        patches.add("amcl", "alpha3", scaled(1.5, 0.2, 0.5), None, reason)
        reason = "Correct the estimate more often"
        patches.add("amcl", "update_min_d", at_most(0.15), "m", reason)
    if "DOUBLE_WALL" in kinds and maps:
        reason = "A wall was drawn at two places: only accept links between scans that fit well"
        patches.add("slam_toolbox", "link_match_minimum_response_fine", at_least(0.2), None, reason)
        patches.add(
            "slam_toolbox", "loop_match_minimum_response_fine", at_least(0.55), None, reason
        )
        reason = "A narrower response tells two walls that are close to each other apart"
        patches.add(
            "slam_toolbox",
            "correlation_search_space_smear_deviation",
            scaled(0.5, 0.03, 0.1),
            "m",
            reason,
        )
    if "GHOST_OBSTACLE" in kinds and maps:
        reason = "Obstacles that were only there for a while stayed in the map"
        patches.add("slam_toolbox", "occupancy_threshold", at_least(0.25), None, reason)
        patches.add("slam_toolbox", "min_pass_through", at_least(3), None, reason)
    if "GHOST_OBSTACLE" in kinds and localizes:
        reason = "Leave out beams that disagree with the map, until the map is repaired"
        patches.add("amcl", "do_beamskip", lambda value: True, None, reason)
    if "CORRIDOR_SKEW" in kinds and maps:
        reason = "The heading drifted along a corridor: match scans after smaller turns"
        patches.add("slam_toolbox", "minimum_travel_heading", scaled(0.6, 0.2, 0.5), "rad", reason)
        reason = "Trust the heading of the odometry more where the scans leave it open"
        patches.add("slam_toolbox", "angle_variance_penalty", scaled(1.5, 1, 3), None, reason)
    return patches.result()


SEVERITIES = ("CRITICAL", "ERROR", "WARNING", "INFO")


def analyze(request: dict) -> dict:
    grid = Grid.load(request["map"])
    missing = list(request["missing"])
    states: dict[str, str | None] = dict.fromkeys(KINDS)  # the reason why a check has no data
    defects: list[dict] = []
    scan_match = None
    if not grid.occupied.any() or not grid.free.any():
        states = dict.fromkeys(KINDS, "The map has no walls next to free space")
        missing.append("walls in the map")
        scans = []
    else:
        scans = load_scans(grid, request["scans"])
        walls = find_walls(grid)
        double_walls, doubled = find_double_walls(grid, walls)
        skew, states["CORRIDOR_SKEW"] = find_skew(grid, walls)
        defects += double_walls + skew
        if len(scans) < MIN_SCANS:
            reason = f"{len(scans)} usable scans with a pose in the map; {MIN_SCANS} are needed"
            states["DRIFT"] = states["GHOST_OBSTACLE"] = reason
            missing.append("scans with a pose in the map")
        else:
            away = distances(grid.occupied, grid.cells(RESIDUAL_LIMIT)) * grid.resolution
            agrees = away < grid.tolerance
            known = agrees | grid.free
            for scan in scans:
                match(grid, agrees, known, scan)
            taken, scans = len(scans), [scan for scan in scans if scan.is_mapped]
            if len(scans) < taken:
                missing.append(f"map around {taken - len(scans)} of {taken} scans")
        if states["DRIFT"] is None and len(scans) < MIN_SCANS:
            reason = (
                f"Only {len(scans)} scans were taken in the mapped area; {MIN_SCANS} are needed"
            )
            states["DRIFT"] = states["GHOST_OBSTACLE"] = reason
        if states["DRIFT"] is None:
            drift, is_everywhere = find_drift(grid, scans)
            defects += drift
            if is_everywhere:
                states["GHOST_OBSTACLE"] = "Most of the scans do not fit the map"
            else:
                defects += find_ghosts(grid, scans, doubled)
            residuals = np.concatenate(
                [grid.lookup(away, scan.ends(), RESIDUAL_LIMIT) for scan in scans]
            ).clip(0, RESIDUAL_LIMIT)
            scan_match = {
                "scanCount": len(scans),
                "beamCount": len(residuals),
                "residualP50M": round(float(np.percentile(residuals, 50)), 4),
                "residualP95M": round(float(np.percentile(residuals, 95)), 4),
                "inlierRatio": round(float((residuals < grid.tolerance).mean()), 4),
            }
    checks = [
        {"kind": kind, "state": "CHECKED" if reason is None else "NO_DATA", "reason": reason}
        for kind, reason in states.items()
    ]
    defects.sort(key=lambda d: (SEVERITIES.index(d["severity"]), -d["confidence"]))
    kept, omitted, seen = [], 0, dict.fromkeys(KINDS, 0)
    for defect in defects:
        seen[defect["kind"]] += 1
        if seen[defect["kind"]] > MAX_DEFECTS_PER_KIND:
            omitted += 1
        else:
            kept.append({"id": f"defect-{len(kept) + 1}", **defect})
    done = sum(reason is None for reason in states.values())
    status = "DEFECTS_FOUND" if kept else "OK" if done else "NO_DATA"
    summary = f"{len(kept)} defect(s) found by {done} of {len(KINDS)} checks"
    if omitted:
        summary += f"; {omitted} more were left out"
    return {
        "status": status,
        "summary": summary,
        "checks": checks,
        "defects": kept,
        "parameterPatches": recommend(kept, request["parameters"]),
        "scanMatch": scan_match,
        "missing": missing,
        "engineVersion": ENGINE_VERSION,
    }
