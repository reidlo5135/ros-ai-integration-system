import math
import re


class ApiError(Exception):
    def __init__(self, code: str, message: str, status: int = 400):
        super().__init__(message)
        self.code = code
        self.status = status


def require(condition: bool, path: str, message: str):
    if not condition:
        raise ApiError("INVALID_ARGUMENT", f"{path}: {message}")


def fields(value, path: str, required=(), optional=()):
    require(isinstance(value, dict), path, "expected object")
    missing = set(required) - value.keys()
    extra = value.keys() - set(required) - set(optional)
    require(not missing, path, f"missing field(s): {', '.join(sorted(missing))}")
    require(not extra, path, f"unknown field(s): {', '.join(sorted(extra))}")
    return value


def label(value, path: str):
    require(isinstance(value, str) and bool(value.strip()), path, "expected nonempty text")


def resource_id(value, path: str):
    require(
        isinstance(value, str) and bool(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}", value)),
        path,
        "expected a resource identifier",
    )


def finite(value, path: str):
    try:
        valid = type(value) in (int, float) and math.isfinite(value)
    except OverflowError:
        valid = False
    require(valid, path, "expected finite number")


def integer(value, path: str, minimum: int, maximum: int):
    finite(value, path)
    require(
        minimum <= value <= maximum and int(value) == value,
        path,
        f"expected integer from {minimum} through {maximum}",
    )


def enum(value, choices, path: str):
    require(value in choices, path, f"expected one of {', '.join(choices)}")


def array(value, path: str):
    require(isinstance(value, list), path, "expected array")
    return value


def unix_ns(value, path: str):
    require(
        isinstance(value, str) and bool(re.fullmatch(r"(?:0|-?[1-9][0-9]{0,18})", value)),
        path,
        "expected a canonical signed 64-bit decimal string",
    )
    require(-(1 << 63) <= int(value) < 1 << 63, path, "outside signed 64-bit range")


def vector(value, path: str, dims: str):
    for key, item in fields(value, path, required=dims).items():
        finite(item, f"{path}.{key}")


def tf_snapshot(value):
    path = "tfSnapshot"
    fields(value, path, required=("capturedAtUnixNs", "transforms"))
    unix_ns(value["capturedAtUnixNs"], f"{path}.capturedAtUnixNs")
    for i, transform in enumerate(array(value["transforms"], f"{path}.transforms")):
        item = f"{path}.transforms[{i}]"
        fields(
            transform,
            item,
            required=(
                "parentFrameId",
                "childFrameId",
                "translation",
                "rotation",
                "sourceTime",
                "isStatic",
            ),
        )
        label(transform["parentFrameId"], f"{item}.parentFrameId")
        label(transform["childFrameId"], f"{item}.childFrameId")
        vector(transform["translation"], f"{item}.translation", "xyz")
        vector(transform["rotation"], f"{item}.rotation", "xyzw")
        stamp = transform["sourceTime"]
        if stamp is not None:
            fields(stamp, f"{item}.sourceTime", required=("sec", "nanosec"))
            integer(stamp["sec"], f"{item}.sourceTime.sec", -(1 << 31), (1 << 31) - 1)
            integer(stamp["nanosec"], f"{item}.sourceTime.nanosec", 0, 999_999_999)
        require(type(transform["isStatic"]) is bool, f"{item}.isStatic", "expected boolean")


def latency_stats(value):
    for i, item in enumerate(array(value, "tfLatencyStats")):
        path = f"tfLatencyStats[{i}]"
        fields(
            item,
            path,
            required=("parentFrameId", "childFrameId", "sampleCount", "p50Ms", "p95Ms", "maxMs"),
            optional=("frequencyHz",),
        )
        label(item["parentFrameId"], f"{path}.parentFrameId")
        label(item["childFrameId"], f"{path}.childFrameId")
        integer(item["sampleCount"], f"{path}.sampleCount", 1, (1 << 53) - 1)
        for key in ("p50Ms", "p95Ms", "maxMs"):
            finite(item[key], f"{path}.{key}")
        require(
            item["p50Ms"] <= item["p95Ms"] <= item["maxMs"],
            path,
            "expected p50Ms <= p95Ms <= maxMs",
        )
        if "frequencyHz" in item:
            finite(item["frequencyHz"], f"{path}.frequencyHz")
            require(item["frequencyHz"] >= 0, f"{path}.frequencyHz", "expected a nonnegative value")


def kinematics_profile(value):
    path = "kinematicsProfile"
    fields(value, path, required=("kind", "parameters"))
    enum(
        value["kind"],
        ("diff_drive", "ackermann", "omnidirectional", "mecanum", "swerve", "rail_guided", "mixed"),
        f"{path}.kind",
    )
    for i, parameter in enumerate(array(value["parameters"], f"{path}.parameters")):
        item = f"{path}.parameters[{i}]"
        is_number = isinstance(parameter, dict) and parameter.get("type") == "number"
        fields(
            parameter,
            item,
            required=("name", "type"),
            optional=("unit", "min", "max") if is_number else (),
        )
        resource_id(parameter["name"], f"{item}.name")
        enum(parameter["type"], ("number", "boolean", "string"), f"{item}.type")
        if "unit" in parameter:
            label(parameter["unit"], f"{item}.unit")
        for key in ("min", "max"):
            if key in parameter:
                finite(parameter[key], f"{item}.{key}")
        if "min" in parameter and "max" in parameter:
            require(parameter["min"] <= parameter["max"], item, "expected min <= max")


def urdf_request(value):
    fields(
        value,
        "body",
        required=("urdfXml",),
        optional=("tfSnapshot", "tfLatencyStats", "kinematicsProfile"),
    )
    label(value["urdfXml"], "urdfXml")
    for key, guard in (
        ("tfSnapshot", tf_snapshot),
        ("tfLatencyStats", latency_stats),
        ("kinematicsProfile", kinematics_profile),
    ):
        if key in value:
            guard(value[key])
    return value


def cad_request(value):
    fields(value, "body", required=("inputKey", "outputKey"), optional=("options",))
    for key in ("inputKey", "outputKey"):
        item = value[key]
        require(
            isinstance(item, str)
            and len(item) <= 240
            and bool(
                re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*(?:/[A-Za-z0-9][A-Za-z0-9._-]*)*", item)
            ),
            key,
            "expected a relative staging key",
        )
    require(
        value["inputKey"].lower().endswith((".stp", ".step")), "inputKey", "expected STEP suffix"
    )
    require(value["outputKey"].endswith(".gltf"), "outputKey", "expected .gltf suffix")
    options = fields(value.get("options", {}), "options", optional=("sourceUnit", "sourceUpAxis"))
    source_unit, source_axis = options.get("sourceUnit", "auto"), options.get("sourceUpAxis", "z")
    enum(source_unit, ("auto", "mm", "m"), "options.sourceUnit")
    enum(source_axis, ("y", "z"), "options.sourceUpAxis")
    return value["inputKey"], value["outputKey"], source_unit, source_axis
