from dataclasses import dataclass
from math import acos, cos, degrees, hypot, sin

Vector = tuple[float, float, float]
Matrix = tuple[Vector, Vector, Vector]
IDENTITY: Matrix = ((1, 0, 0), (0, 1, 0), (0, 0, 1))
ZERO: Vector = (0, 0, 0)


def dot(a: Vector, b: Vector) -> float:
    return sum(x * y for x, y in zip(a, b))


def transpose(matrix: Matrix) -> Matrix:
    a, b, c = zip(*matrix)
    return a, b, c


def rotate(matrix: Matrix, vector: Vector) -> Vector:
    a, b, c = matrix
    return dot(a, vector), dot(b, vector), dot(c, vector)


def multiply(a: Matrix, b: Matrix) -> Matrix:
    return transpose(tuple(rotate(a, column) for column in transpose(b)))


def rpy(roll: float, pitch: float, yaw: float) -> Matrix:
    cr, cp, cy = cos(roll), cos(pitch), cos(yaw)
    sr, sp, sy = sin(roll), sin(pitch), sin(yaw)
    return (
        (cy * cp, cy * sp * sr - sy * cr, cy * sp * cr + sy * sr),
        (sy * cp, sy * sp * sr + cy * cr, sy * sp * cr - cy * sr),
        (-sp, cp * sr, cp * cr),
    )


def quaternion(x: float, y: float, z: float, w: float) -> Matrix:
    norm = hypot(x, y, z, w)
    x, y, z, w = x / norm, y / norm, z / norm, w / norm
    return (
        (1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)),
        (2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)),
        (2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)),
    )


def angle_degrees(cosine: float) -> float:
    return degrees(acos(max(-1.0, min(1.0, cosine))))


@dataclass(frozen=True)
class Pose:
    xyz: Vector = ZERO
    rotation: Matrix = IDENTITY

    def compose(self, local: "Pose") -> "Pose":
        x, y, z = rotate(self.rotation, local.xyz)
        a, b, c = self.xyz
        return Pose((a + x, b + y, c + z), multiply(self.rotation, local.rotation))

    def local_point(self, point: Vector) -> Vector:
        return rotate(transpose(self.rotation), tuple(a - b for a, b in zip(point, self.xyz)))
