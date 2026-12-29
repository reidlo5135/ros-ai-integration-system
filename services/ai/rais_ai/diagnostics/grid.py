"""Occupancy maps as nav2_map_server stores them, and the lookups that the checks need."""

import zlib
from base64 import b64decode
from dataclasses import dataclass
from math import ceil, cos, sin

import numpy as np

from ..contracts import ApiError

MAX_IMAGE_BYTES = 64 * 1024 * 1024
MAX_CELLS = 16_000_000
MARGIN = 4
UNKNOWN_VALUE = 205
SAVED_VALUES = (0, UNKNOWN_VALUE, 254)


def invalid(message: str) -> ApiError:
    return ApiError("INVALID_ARGUMENT", message)


def inflate(text: str) -> bytes:
    decoder = zlib.decompressobj()
    try:
        content = decoder.decompress(b64decode(text, validate=True), MAX_IMAGE_BYTES + 1)
    except (ValueError, zlib.error) as error:
        raise invalid("The map image is not zlib data in base64") from error
    if len(content) > MAX_IMAGE_BYTES:
        raise invalid("The map image is larger than 64 MiB")
    if not decoder.eof:
        raise invalid("The map image is incomplete")
    return content


def check_size(width: int, height: int):
    if width < 1 or height < 1 or width * height > MAX_CELLS:
        raise invalid(f"The map must have between 1 and {MAX_CELLS} cells")


def read_pgm(content: bytes) -> np.ndarray:
    values, position = [], 2
    while len(values) < 3:
        while content[position : position + 1].isspace():
            position += 1
        if content[position : position + 1] == b"#":
            position = content.index(b"\n", position)
            continue
        end = position
        while content[end : end + 1].isdigit():
            end += 1
        values.append(int(content[position:end]))
        position = end
    width, height, highest = values
    check_size(width, height)
    if not 0 < highest < 65536:
        raise ValueError("maximum value")
    count = width * height
    if content[:2] == b"P2":
        pixels = np.array(content[position:].split()[:count], dtype=np.float64)
    else:
        kind = ">u2" if highest > 255 else "u1"
        pixels = np.frombuffer(content, kind, count, position + 1).astype(np.float64)
    return pixels.reshape(height, width) * (255 / highest)


def unfilter(raw: np.ndarray, step: int) -> np.ndarray:
    """Undoes the filters of PNG. raw has one row per line, which starts with its filter."""
    result = np.zeros((raw.shape[0], raw.shape[1] - 1), np.uint8)
    above = np.zeros(raw.shape[1] - 1, np.uint8)
    for line, target in zip(raw, result):
        kind, data = line[0], line[1:]
        if kind == 0:
            target[:] = data
        elif kind == 1:
            by_channel = data.reshape(-1, step)
            target[:] = np.cumsum(by_channel, axis=0, dtype=np.uint8).ravel()
        elif kind == 2:
            target[:] = data + above
        elif kind in (3, 4):
            row, up = data.tolist(), above.tolist()
            for i in range(len(row)):
                a = row[i - step] if i >= step else 0
                b = up[i]
                if kind == 3:
                    guess = (a + b) // 2
                else:
                    c = up[i - step] if i >= step else 0
                    pa, pb, pc = abs(b - c), abs(a - c), abs(a + b - 2 * c)
                    guess = a if pa <= pb and pa <= pc else b if pb <= pc else c
                row[i] = (row[i] + guess) & 255
            target[:] = row
        else:
            raise ValueError("filter")
        above = target
    return result


def read_png(content: bytes) -> np.ndarray:
    position, data, header, palette = 8, b"", None, None
    while position < len(content):
        size = int.from_bytes(content[position : position + 4], "big")
        kind, chunk = (
            content[position + 4 : position + 8],
            content[position + 8 : position + 8 + size],
        )
        if kind == b"IHDR":
            header = chunk
        elif kind == b"PLTE":
            palette = np.frombuffer(chunk, np.uint8).reshape(-1, 3)
        elif kind == b"IDAT":
            data += chunk
        position += 12 + size
    width, height = int.from_bytes(header[:4], "big"), int.from_bytes(header[4:8], "big")
    depth, color, interlace = header[8], header[9], header[12]
    check_size(width, height)
    channels = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}[color]
    if depth != 8 or interlace != 0:
        raise invalid("Only PNG images with 8 bits per channel and no interlacing are supported")
    size = height * (1 + width * channels)
    raw = zlib.decompressobj().decompress(data, size)
    lines = np.frombuffer(raw, np.uint8, size).reshape(height, -1)
    pixels = unfilter(lines, channels).reshape(height, width, channels)
    if color == 3:
        pixels = palette[pixels[:, :, 0]]
    # Like nav2_map_server: the mean of the colors, without the alpha channel.
    colors = pixels[:, :, : channels - 1 if color in (4, 6) else pixels.shape[2]]
    return colors.mean(axis=2)


def read_image(content: bytes) -> np.ndarray:
    try:
        if content[:2] in (b"P5", b"P2"):
            return read_pgm(content)
        if content[:8] == b"\x89PNG\r\n\x1a\n":
            return read_png(content)
    except (ValueError, IndexError, KeyError, TypeError, OverflowError, zlib.error) as error:
        raise invalid("The map image is damaged") from error
    raise invalid("The map image is neither PGM nor PNG")


def distances(mask: np.ndarray, reach: int) -> np.ndarray:
    """In cells, to the nearest cell of the mask. What is farther than reach gets reach + 1."""
    far = reach + 1
    columns = np.arange(mask.shape[1])
    before = np.maximum.accumulate(np.where(mask, columns, -far), axis=1)
    after = np.minimum.accumulate(np.where(mask, columns, mask.shape[1] + far)[:, ::-1], axis=1)[
        :, ::-1
    ]
    line = np.minimum(np.minimum(columns - before, after - columns), far).astype(np.float32) ** 2
    result = line.copy()
    for shift in range(1, min(reach, mask.shape[0] - 1) + 1):
        np.minimum(result[shift:], line[:-shift] + shift**2, out=result[shift:])
        np.minimum(result[:-shift], line[shift:] + shift**2, out=result[:-shift])
    return np.minimum(np.sqrt(result), far)


def components(cells: np.ndarray, shape: tuple[int, int], reach: int = 1, alike=None) -> np.ndarray:
    """Numbers the groups of connected cells, given by flat indexes. alike(a, b) can keep two
    neighbours apart; it gets positions in cells."""
    count = len(cells)
    labels = np.arange(count)
    where = np.full(shape[0] * shape[1], -1, np.int32)
    where[cells] = labels
    rows, columns = np.divmod(cells, shape[1])
    pairs = []
    for dy in range(reach + 1):
        for dx in range(-reach, reach + 1):
            if dy == 0 and dx <= 0:
                continue
            y, x = rows + dy, columns + dx
            inside = np.flatnonzero((y < shape[0]) & (x >= 0) & (x < shape[1]))
            other = where[y[inside] * shape[1] + x[inside]]
            pairs.append(np.stack([inside[other >= 0], other[other >= 0]]))
    a, b = np.concatenate(pairs, axis=1) if pairs else np.zeros((2, 0), int)
    if alike is not None:
        same = alike(a, b)
        a, b = a[same], b[same]
    while True:
        lowest = np.minimum(labels[a], labels[b])
        new = labels.copy()
        np.minimum.at(new, a, lowest)
        np.minimum.at(new, b, lowest)
        new = new[new]
        if np.array_equal(new, labels):
            break
        labels = new
    return np.unique(labels, return_inverse=True)[1]


@dataclass
class Grid:
    """Row 0 is at the bottom, as in nav_msgs/OccupancyGrid. Points are in the frame of the grid,
    in cells, until to_map() turns them into m of the map frame."""

    occupied: np.ndarray
    free: np.ndarray
    resolution: float
    origin: tuple[float, float, float]
    corner: tuple[int, int] = (0, 0)  # x, y of the first cell, because unknown borders are cut off

    @classmethod
    def load(cls, request: dict) -> "Grid":
        pixels = read_image(inflate(request["imageZlibBase64"]))[::-1]
        share = pixels / 255 if request["negate"] else 1 - pixels / 255
        occupied = share >= request["occupiedThreshold"]
        free = share <= request["freeThreshold"]
        # map_saver writes 0, 205 and 254. Before Jazzy it stored a free_thresh of 0.25 as well, which
        # turns 205, its value for unknown cells, into free ones.
        if np.isin(pixels, SAVED_VALUES).all():
            free &= pixels != UNKNOWN_VALUE
        origin = tuple(request["origin"][key] for key in ("x", "y", "yaw"))
        return cls(occupied, free, request["resolutionM"], origin).cropped()

    def cropped(self) -> "Grid":
        known = self.occupied | self.free
        rows, columns = np.flatnonzero(known.any(axis=1)), np.flatnonzero(known.any(axis=0))
        if len(rows) == 0:
            return self
        top, bottom = max(0, rows[0] - MARGIN), rows[-1] + 1 + MARGIN
        left, right = max(0, columns[0] - MARGIN), columns[-1] + 1 + MARGIN
        part = np.s_[top:bottom, left:right]
        corner = (self.corner[0] + int(left), self.corner[1] + int(top))
        return Grid(self.occupied[part], self.free[part], self.resolution, self.origin, corner)

    @property
    def shape(self) -> tuple[int, int]:
        return self.occupied.shape

    @property
    def tolerance(self) -> float:
        """In m. A beam that ends this close to a wall agrees with it, as in rais::analytics."""
        return max(0.10, 1.5 * self.resolution)

    def cells(self, meters: float) -> int:
        return max(1, ceil(meters / self.resolution - 1e-9))

    def to_map(self, cells: np.ndarray) -> np.ndarray:
        """From x, y in cells to x, y in m of the map frame."""
        x, y, yaw = self.origin
        points = (np.asarray(cells, float) + self.corner) * self.resolution
        turn = np.array([[cos(yaw), sin(yaw)], [-sin(yaw), cos(yaw)]])
        return points @ turn + (x, y)

    def to_grid(self, points: np.ndarray) -> np.ndarray:
        x, y, yaw = self.origin
        turn = np.array([[cos(yaw), -sin(yaw)], [sin(yaw), cos(yaw)]])
        return (np.asarray(points, float) - (x, y)) @ turn / self.resolution - self.corner

    def lookup(self, table: np.ndarray, points: np.ndarray, outside):
        """The entries of the table at x, y in cells. Any number of leading axes."""
        cells = np.floor(points).astype(np.int64)
        x, y = cells[..., 0], cells[..., 1]
        inside = (x >= 0) & (y >= 0) & (x < self.shape[1]) & (y < self.shape[0])
        return np.where(
            inside, table[y.clip(0, self.shape[0] - 1), x.clip(0, self.shape[1] - 1)], outside
        )
