import re
from dataclasses import dataclass, field
from math import isfinite
from xml.etree import ElementTree as ET

from .geometry import Pose, Vector, rpy


def vec(text: str, length: int = 3) -> tuple[float, ...]:
    result = tuple(map(float, text.split()))
    if len(result) != length or not all(isfinite(value) and abs(value) <= 1e12 for value in result):
        raise ValueError(f"Expected {length} finite numeric values within ±1e12")
    return result


def origin(element: ET.Element | None) -> Pose:
    if element is None:
        return Pose()
    return Pose(vec(element.get("xyz", "0 0 0")), rpy(*vec(element.get("rpy", "0 0 0"))))


@dataclass(frozen=True)
class Geometry:
    kind: str
    pose: Pose
    dimensions: tuple[float, ...] = ()
    filename: str | None = None


@dataclass(frozen=True)
class Inertial:
    pose: Pose
    mass: float | None
    inertia: dict[str, float]


@dataclass(frozen=True)
class Link:
    name: str
    visual: tuple[Geometry, ...]
    collision: tuple[Geometry, ...]
    inertial: Inertial | None


@dataclass(frozen=True)
class Joint:
    name: str
    kind: str
    parent: str
    child: str
    pose: Pose
    axis: Vector
    limits: tuple[float, float] | None


@dataclass(frozen=True)
class Sensor:
    name: str
    frame: str
    parent: str
    kind: str
    pose: Pose


@dataclass
class Model:
    links: dict[str, Link] = field(default_factory=dict)
    joints: dict[str, Joint] = field(default_factory=dict)
    sensors: list[Sensor] = field(default_factory=list)
    problems: list[tuple[str, str | None, str]] = field(default_factory=list)


def number(value: str) -> float:
    return vec(value, 1)[0]


def parse_geometry(element: ET.Element) -> Geometry | None:
    shape = element.find("geometry")
    if shape is None or len(shape) == 0:
        return None
    primitive = shape[0]
    pose = origin(element.find("origin"))
    match primitive.tag:
        case "box":
            dimensions = vec(primitive.get("size", ""))
        case "cylinder":
            dimensions = (number(primitive.get("radius", "")), number(primitive.get("length", "")))
        case "sphere":
            dimensions = (number(primitive.get("radius", "")),)
        case "mesh":
            return Geometry(
                "mesh", pose, vec(primitive.get("scale", "1 1 1")), primitive.get("filename")
            )
        case _:
            return Geometry(primitive.tag, pose)
    if min(dimensions) <= 0:
        raise ValueError("Primitive dimensions must be positive")
    return Geometry(primitive.tag, pose, dimensions)


def parse_inertial(element: ET.Element | None) -> Inertial | None:
    if element is None:
        return None
    value = element.find("mass")
    mass = None if value is None else number(value.get("value", ""))
    tensor = element.find("inertia")
    inertia = (
        {}
        if tensor is None
        else {
            key: number(tensor.attrib[key])
            for key in ("ixx", "ixy", "ixz", "iyy", "iyz", "izz")
            if key in tensor.attrib
        }
    )
    return Inertial(origin(element.find("origin")), mass, inertia)


def parse_link(element: ET.Element, name: str) -> Link:
    visual = tuple(
        item for obj in element.findall("visual") if (item := parse_geometry(obj)) is not None
    )
    collision = tuple(
        item for obj in element.findall("collision") if (item := parse_geometry(obj)) is not None
    )
    return Link(name, visual, collision, parse_inertial(element.find("inertial")))


def parse_joint(element: ET.Element, name: str) -> Joint:
    limit = element.find("limit")
    limits = None
    if limit is not None and "lower" in limit.attrib and "upper" in limit.attrib:
        limits = number(limit.attrib["lower"]), number(limit.attrib["upper"])
        if limits[0] > limits[1]:
            raise ValueError("Joint lower limit exceeds upper limit")
    axis = element.find("axis")
    parent = element.find("parent")
    child = element.find("child")
    return Joint(
        name,
        element.get("type", ""),
        "" if parent is None else parent.get("link", "").strip(),
        "" if child is None else child.get("link", "").strip(),
        origin(element.find("origin")),
        vec("1 0 0" if axis is None else axis.get("xyz", "1 0 0")),
        limits,
    )


def parse_sensor(element: ET.Element, parent: str) -> Sensor:
    frame = (
        element.get("frame")
        or element.findtext("frame_name")
        or element.findtext("frameName")
        or element.findtext("frame_id")
        or parent
    )
    raw_pose = element.findtext("pose")
    if raw_pose is not None:
        x, y, z, roll, pitch, yaw = vec(raw_pose, 6)
        pose = Pose((x, y, z), rpy(roll, pitch, yaw))
    else:
        pose = origin(element.find("origin"))
    return Sensor(
        element.get("name", frame),
        frame.strip().lstrip("/"),
        parent,
        element.get("type", "sensor"),
        pose,
    )


def parse(xml: str) -> Model:
    if re.search(r"<!\s*(DOCTYPE|ENTITY)\b", xml, re.IGNORECASE):
        raise ValueError("URDF must not declare a DTD or entities")
    root = ET.fromstring(xml)
    if root.tag != "robot":
        raise ValueError("Expected a URDF robot element")
    model = Model()
    for tag, members, parse_member in (
        ("link", model.links, parse_link),
        ("joint", model.joints, parse_joint),
    ):
        for element in root.findall(tag):
            name = element.get("name", "").strip()
            if not name:
                model.problems.append(("URDF_NAME_MISSING", None, f"A {tag} has no name"))
            elif name in members:
                model.problems.append(("URDF_DUPLICATE_NAME", name, f"Duplicate {tag} {name}"))
            else:
                try:
                    members[name] = parse_member(element, name)
                except ValueError as error:
                    model.problems.append(("URDF_INVALID_GEOMETRY", name, str(error)))
    for parent in (*root.findall("link"), *root.findall("gazebo")):
        reference = parent.get("reference") if parent.tag == "gazebo" else parent.get("name")
        if not reference:
            continue
        for element in parent.findall("sensor"):
            try:
                model.sensors.append(parse_sensor(element, reference))
            except ValueError as error:
                model.problems.append(("URDF_INVALID_SENSOR", reference, str(error)))
    return model
