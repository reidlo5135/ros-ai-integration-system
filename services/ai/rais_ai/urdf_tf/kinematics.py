import re
from math import cos, hypot, pi, radians, tan

from .geometry import Pose, rotate, transpose
from .model import Model

WHEEL = re.compile(r"wheel|tire|tyre", re.IGNORECASE)
STEER = re.compile(r"steer|knuckle", re.IGNORECASE)


def check(model: Model, poses: dict[str, Pose], profile: dict, add) -> None:
    kind = profile["kind"]
    if kind not in {"diff_drive", "ackermann"}:
        add(
            "KINEMATICS_PROFILE_UNSUPPORTED",
            "INFO",
            None,
            "No geometric checks for this profile",
            {"kind": kind},
            None,
        )
        return
    joints = [
        joint
        for joint in model.joints.values()
        if joint.kind in {"continuous", "revolute"} and joint.child in poses
    ]
    wheels = [
        joint
        for joint in joints
        if WHEEL.search(joint.name + " " + joint.child)
        and not STEER.search(joint.name + " " + joint.child)
    ]
    body = poses.get("base_link") or next(iter(poses.values()), Pose())
    points = {joint.child: body.local_point(poses[joint.child].xyz) for joint in wheels}
    left = [joint for joint in wheels if points[joint.child][1] > 0.001]
    right = [joint for joint in wheels if points[joint.child][1] < -0.001]
    if not left or not right or len(wheels) < (2 if kind == "diff_drive" else 4):
        add(
            "KINEMATICS_WHEEL_JOINTS",
            "ERROR",
            None,
            "Wheel joints do not match the drive profile",
            {
                "kind": kind,
                "left": [joint.name for joint in left],
                "right": [joint.name for joint in right],
                "wheelJointCount": len(wheels),
            },
            "Check rolling joints, wheel link names and left/right wheel positions.",
        )

    observations: dict[str, list[tuple[str | None, float]]] = {}

    def observe(name: str, value: float, frame: str | None = None) -> None:
        observations.setdefault(name, []).append((frame, value))

    def check_axis(joint, index: int, code: str) -> None:
        axis = rotate(transpose(body.rotation), rotate(poses[joint.child].rotation, joint.axis))
        if (norm := hypot(*axis)) == 0 or abs(axis[index]) / norm < cos(radians(20)):
            add(
                code,
                "ERROR",
                joint.child,
                "Joint axis is not aligned with the vehicle frame",
                {
                    "joint": joint.name,
                    "axisInChassis": axis,
                    "expectedAxis": "xyz"[index],
                    "toleranceDeg": 20,
                },
                "Check the joint origin and axis in the chassis coordinate frame.",
            )

    if left and right:
        for wheel in left:
            x, y, _ = points[wheel.child]
            opposite = min(right, key=lambda joint: abs(x - points[joint.child][0]))
            ox, oy, _ = points[opposite.child]
            if abs(x - ox) <= 0.05:
                observe("track-width", y - oy, wheel.child)
    for wheel in wheels:
        check_axis(wheel, 1, "KINEMATICS_WHEEL_AXIS")
        link = model.links[wheel.child]
        geometry = next(
            (g for g in (*link.collision, *link.visual) if g.kind in {"cylinder", "sphere"}), None
        )
        if geometry is not None:
            observe("wheel-radius", geometry.dimensions[0], wheel.child)

    if kind == "ackermann":
        steering = [
            joint
            for joint in joints
            if joint.kind == "revolute" and STEER.search(joint.name + " " + joint.child)
        ]
        if not steering or any(joint.limits is None for joint in steering):
            add(
                "KINEMATICS_STEERING_JOINTS",
                "ERROR",
                None,
                "Ackermann steering needs bounded revolute joints",
                {"steeringJoints": [joint.name for joint in steering]},
                "Check the steering joints and their position limits.",
            )
        for joint in steering:
            check_axis(joint, 2, "KINEMATICS_STEERING_AXIS")
            if joint.limits is not None:
                observe("max-steering-angle", max(map(abs, joint.limits)), joint.child)
        if wheels:
            x_positions = [points[joint.child][0] for joint in wheels]
            wheelbase = max(x_positions) - min(x_positions)
            if wheelbase > 0.05:
                observe("wheelbase", wheelbase)
                angles = [
                    angle
                    for _, angle in observations.get("max-steering-angle", [])
                    if 0 < angle < pi / 2
                ]
                if angles:
                    observe("min-turning-radius", wheelbase / tan(min(angles)))

    for parameter in profile["parameters"]:
        name = parameter["name"].replace("_", "-")
        if parameter["type"] != "number" or name not in {
            "track-width",
            "wheel-radius",
            "wheelbase",
            "max-steering-angle",
            "min-turning-radius",
        }:
            continue
        lower, upper = parameter.get("min"), parameter.get("max")
        if lower is None and upper is None:
            continue
        values = observations.get(name, [])
        if not values:
            add(
                "KINEMATICS_GEOMETRY_UNAVAILABLE",
                "WARNING",
                None,
                "URDF geometry could not establish a profile dimension",
                {"parameter": name},
                "Supply primitive wheel geometry and joint dimensions in the URDF.",
            )
        for frame, measured in values:
            if (lower is not None and measured < lower - 1e-6) or (
                upper is not None and measured > upper + 1e-6
            ):
                add(
                    "KINEMATICS_DIMENSION_MISMATCH",
                    "ERROR",
                    frame,
                    "URDF dimension is outside the kinematics profile",
                    {
                        "parameter": name,
                        "measured": measured,
                        "min": lower,
                        "max": upper,
                        "unit": "rad" if name == "max-steering-angle" else "m",
                    },
                    "Check the URDF dimensions and the applicable vehicle profile.",
                )
