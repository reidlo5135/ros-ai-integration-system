"""The rule of the TrustNode of ros-with-ai (trust_rule.py 0.2.0), written again from its definition.

Slow and simple, to compare rais::analytics with. Distances are measured to every wall instead of with a
distance transform, and rays are walked in small steps instead of large ones.
"""

import numpy as np

TOLERANCE = 0.10
NOTHING_NEAR = 2.0
PASSED = 0.20


class Map:
    def __init__(self, occupied: np.ndarray, resolution: float):
        self.occupied, self.resolution = occupied, resolution
        self.walls = np.stack(np.nonzero(occupied), axis=1)
        # The cells that are closer than the tolerance to a wall
        self.agrees = np.zeros_like(occupied)
        reach = int(TOLERANCE / resolution) + 1
        for rows in range(-reach, reach + 1):
            for columns in range(-reach, reach + 1):
                if round(np.hypot(rows, columns) * resolution, 9) < TOLERANCE:
                    self.agrees |= shifted(occupied, rows, columns)

    def cells(self, x, y):
        row, column = np.floor(y / self.resolution), np.floor(x / self.resolution)
        inside = (row >= 0) & (column >= 0)
        inside &= (row < self.occupied.shape[0]) & (column < self.occupied.shape[1])
        return np.where(inside, row, 0).astype(int), np.where(inside, column, 0).astype(int), inside

    def is_at(self, table, x, y):
        row, column, inside = self.cells(x, y)
        return table[row, column] & inside

    def distance(self, x, y):
        row, column, inside = self.cells(x, y)
        away = np.hypot(row[:, None] - self.walls[:, 0], column[:, None] - self.walls[:, 1])
        near = np.minimum(away.min(axis=1) * self.resolution, NOTHING_NEAR)
        return np.where(inside, near, NOTHING_NEAR)

    def cast(self, x, y, headings, range_min, range_max):
        """How far every ray gets, up to range_max. x and y can differ for each ray."""
        ways = np.arange(range_min, range_max, self.resolution * 0.7)
        hit = self.is_at(
            self.occupied,
            np.asarray(x).reshape(-1, 1) + np.outer(np.cos(headings), ways),
            np.asarray(y).reshape(-1, 1) + np.outer(np.sin(headings), ways),
        )
        return np.where(hit.any(axis=1), ways[hit.argmax(axis=1)], range_max)


def shifted(table, rows, columns):
    result = np.zeros_like(table)
    height, width = table.shape
    result[max(0, rows) : height + min(0, rows), max(0, columns) : width + min(0, columns)] = table[
        max(0, -rows) : height + min(0, -rows), max(0, -columns) : width + min(0, -columns)
    ]
    return result


def search(world: Map, ranges, angles, pose, radius):
    """The pose nearby that explains most beams: (x, y, yaw) as a shift from the given one."""
    best = (-1.0, 0.0, 0.0, 0.0)
    wide = (np.arange(-radius, radius + 1e-6, 0.10), np.radians(np.arange(-15, 16, 3)))
    close = (np.array([-0.05, 0.0, 0.05]), np.radians(np.arange(-1.5, 1.6, 0.5)))
    for shifts, turns in (wide, close, close, close, close):
        _, x, y, yaw = best
        dx, dy = (axis.ravel() for axis in np.meshgrid(x + shifts, y + shifts))
        for turn in yaw + turns:
            heading = angles + pose[2] + turn
            ends_x = pose[0] + dx[:, None] + ranges * np.cos(heading)
            ends_y = pose[1] + dy[:, None] + ranges * np.sin(heading)
            fit = world.is_at(world.agrees, ends_x, ends_y).mean(axis=1)
            # Among poses that are nearly as good, the one closest to the estimate
            score = fit - 0.02 * np.hypot(dx, dy) - 0.02 * abs(turn)
            k = int(score.argmax())
            if score[k] > best[0]:
                best = (float(score[k]), float(dx[k]), float(dy[k]), float(turn))
    return best[1:]


def judge(world: Map, scan, angles, pose, range_min, range_max, radius=1.5) -> dict:
    """scan has NaN where nothing came back."""
    back = ~np.isnan(scan)
    if back.mean() < 0.10:
        return {"level": "UNKNOWN", "score": -1.0, "residual": -1.0, "fit": 0.0}
    ranges, angles = scan[back], angles[back]

    def ends(x, y, yaw):
        return x + ranges * np.cos(angles + yaw), y + ranges * np.sin(angles + yaw)

    away = world.distance(*ends(*pose))
    fit = float((away < TOLERANCE - 1e-9).mean())
    shift = search(world, ranges, angles, pose, radius)
    x, y, yaw = (a + b for a, b in zip(pose, shift, strict=True))
    agrees = world.is_at(world.agrees, *ends(x, y, yaw))
    match_fit = float(agrees.mean())
    # Beams that went through a wall, also if the map is a little wrong to the side
    headings = angles + yaw
    farthest = np.max(
        [
            world.cast(
                x - aside * np.sin(headings), y + aside * np.cos(headings), headings, range_min, range_max
            )
            for aside in (0.0, -TOLERANCE, TOLERANCE)
        ],
        axis=0,
    )  # fmt: skip
    unexplained = float((~agrees | (ranges - farthest > PASSED)).mean())

    offset, turned, gain = float(np.hypot(*shift[:2])), abs(shift[2]), match_fit - fit
    result = {"residual": float(np.sqrt((away**2).mean())), "fit": fit}
    if (gain > 0.10 and (offset > 0.25 or turned > 0.0873)) or fit < 0.20:
        return {**result, "level": "LOST", "score": 0.0}
    pull = max(offset / 0.25, turned / 0.0873) if gain > 0.10 else 0.0
    score = float(np.clip(min(match_fit, 1 - 0.5 * pull), 0, 1))
    return {**result, "level": "DEGRADED" if unexplained > 0.08 else "OK", "score": score}
