from pathlib import Path

import pytest
from rais_ai.contracts import ApiError, urdf_request
from rais_ai.urdf_tf import validate
from rais_ai.urdf_tf.model import parse

FIXTURES = Path(__file__).resolve().parents[3] / "tests/integration/v0.3/fixtures"


def transform(parent, child, xyz=(0.0, 0.0, 0.0), static=False):
    return {
        "parentFrameId": parent,
        "childFrameId": child,
        "translation": dict(zip("xyz", xyz)),
        "rotation": {"x": 0.0, "y": 0.0, "z": 0.0, "w": 1.0},
        "sourceTime": {"sec": 1, "nanosec": 0},
        "isStatic": static,
    }


@pytest.fixture
def robot():
    return (FIXTURES / "robot.urdf").read_text()


@pytest.fixture
def snapshot():
    return {
        "capturedAtUnixNs": "1798500400123456789",
        "transforms": [
            transform("map", "odom"),
            transform("odom", "base_link"),
            transform("base_link", "left_wheel", (0, 0.3, -0.05)),
            transform("base_link", "right_wheel", (0, -0.3, -0.05)),
            transform("base_link", "lidar_link", (0.20, 0, 0.28), static=True),
            transform("base_link", "payload_link", (-0.1, 0, 0.25)),
        ],
    }


def profile(track=0.55, radius=0.09):
    return {
        "kind": "diff_drive",
        "parameters": [
            {"name": "track-width", "type": "number", "min": track, "max": 0.65},
            {"name": "wheel-radius", "type": "number", "min": radius, "max": 0.11},
        ],
    }


def report(xml, **other):
    return validate(urdf_request({"urdfXml": xml, **other}))


def by_code(result):
    return {issue["code"] for issue in result["issues"]}


def test_parser_extracts_geometry_inertial_and_joint_types(robot):
    parsed = parse(robot)
    assert not parsed.problems
    assert parsed.links["base_link"].collision[0].dimensions == (0.7, 0.48, 0.3)
    assert parsed.links["base_link"].inertial.mass == 10
    assert parsed.links["base_link"].inertial.inertia["izz"] == 0.3
    assert parsed.links["left_wheel"].visual[0].kind == "cylinder"
    assert {joint.kind for joint in parsed.joints.values()} == {
        "fixed",
        "revolute",
        "continuous",
        "prismatic",
    }
    assert parsed.sensors[0].frame == "lidar_link"


def test_normal_urdf_tf_latency_and_diff_drive_pass(robot, snapshot):
    stats = [
        {
            "parentFrameId": "odom",
            "childFrameId": "base_link",
            "sampleCount": 30,
            "p50Ms": 10,
            "p95Ms": 20,
            "maxMs": 40,
            "frequencyHz": 30,
        }
    ]
    result = report(robot, tfSnapshot=snapshot, tfLatencyStats=stats, kinematicsProfile=profile())
    assert result == {"status": "PASS", "summary": "0 error(s), 0 warning(s)", "issues": []}
    assert report(robot)["status"] == "PASS"


def test_graph_cycle_multiple_roots_and_absent_child():
    xml = (FIXTURES / "robot-invalid.urdf").read_text()
    result = report(xml)
    assert result["status"] == "FAIL"
    assert {"URDF_CYCLE", "URDF_ROOT_COUNT", "URDF_MISSING_LINK"} <= by_code(result)
    cycle = next(issue for issue in result["issues"] if issue["code"] == "URDF_CYCLE")
    assert cycle["evidence"]["path"][0] == cycle["evidence"]["path"][-1]


def test_missing_and_orphan_frames(robot, snapshot):
    snapshot["transforms"] = [
        tf for tf in snapshot["transforms"] if tf["childFrameId"] != "lidar_link"
    ]
    snapshot["transforms"].append(transform("base_link", "orphan_camera"))
    assert {("MISSING_TF_FRAME", "lidar_link"), ("ORPHAN_TF_FRAME", "orphan_camera")} <= {
        (issue["code"], issue["linkOrFrameId"])
        for issue in report(robot, tfSnapshot=snapshot)["issues"]
    }


def test_detects_sensor_collision_and_tilt(robot):
    xml = robot.replace('xyz="0.20 0 0.28" rpy="0 0 0"', 'xyz="0.05 0 0" rpy="0 1.05 0"')
    result = report(xml)
    assert {"SENSOR_EXTRINSIC_COLLISION", "SENSOR_EXTRINSIC_TILT"} <= by_code(result)
    for issue in result["issues"]:
        assert issue["linkOrFrameId"] == "lidar_link" and issue["evidence"] and issue["suggestion"]


def test_nested_sensor_mount_and_collision_origin_are_composed(robot):
    xml = robot.replace('xyz="0.20 0 0.28" rpy="0 0 0"', 'xyz="0 0 0.38" rpy="0 0 0"')
    xml = xml.replace(
        "<frame_name>lidar_link</frame_name>",
        "<frame_name>sensor_ray</frame_name><pose>0 0 -0.12 0 0 0</pose>",
    )
    xml = xml.replace(
        "<collision><geometry><box", '<collision><origin xyz="0 0 0.2"/><geometry><box', 1
    )
    result = report(xml)
    assert any(
        issue["code"] == "SENSOR_EXTRINSIC_COLLISION" and issue["linkOrFrameId"] == "sensor_ray"
        for issue in result["issues"]
    )


def test_fixed_tf_extrinsic_and_static_dynamic_conflict(robot, snapshot):
    lidar = next(tf for tf in snapshot["transforms"] if tf["childFrameId"] == "lidar_link")
    lidar["translation"]["z"] += 0.12
    snapshot["transforms"].append(dict(lidar, isStatic=False))
    assert {"TF_FIXED_EXTRINSIC_MISMATCH", "TF_STATIC_DYNAMIC_CONFLICT"} <= by_code(
        report(robot, tfSnapshot=snapshot)
    )


def test_tf_latency_and_frequency_drop_only_on_dynamic_edges(robot, snapshot):
    stats = [
        {
            "parentFrameId": parent,
            "childFrameId": child,
            "sampleCount": 12,
            "p50Ms": 40,
            "p95Ms": 130,
            "maxMs": 260,
            "frequencyHz": 2,
        }
        for parent, child in (("odom", "base_link"), ("base_link", "lidar_link"))
    ]
    result = report(robot, tfSnapshot=snapshot, tfLatencyStats=stats)
    assert result["status"] == "WARN"
    assert {(issue["code"], issue["linkOrFrameId"]) for issue in result["issues"]} == {
        ("TF_LATENCY_EXCEEDED", "base_link"),
        ("TF_FREQUENCY_DROP", "base_link"),
    }


def test_diff_drive_track_radius_and_wheel_joint_failures(robot):
    wrong = profile(track=0.61, radius=0.105)
    result = report(robot, kinematicsProfile=wrong)
    assert result["status"] == "FAIL"
    assert {
        issue["evidence"]["parameter"]
        for issue in result["issues"]
        if issue["code"] == "KINEMATICS_DIMENSION_MISMATCH"
    } == {"wheel-radius", "track-width"}
    fixed = robot.replace(
        'name="left_wheel_joint" type="continuous"', 'name="left_wheel_joint" type="fixed"'
    )
    assert "KINEMATICS_WHEEL_JOINTS" in by_code(report(fixed, kinematicsProfile=profile()))


def test_kinematics_checks_axes_in_the_chassis_frame(robot):
    tilted = robot.replace(
        "</robot>",
        '<link name="root"/><joint name="chassis_mount" type="fixed">'
        '<parent link="root"/><child link="base_link"/>'
        '<origin xyz="3 2 1" rpy="0 0 1.57"/></joint></robot>',
    )
    assert report(tilted, kinematicsProfile=profile())["status"] == "PASS"
    bad_axis = tilted.replace('<axis xyz="0 1 0"/>', '<axis xyz="0 0 1"/>', 1)
    assert "KINEMATICS_WHEEL_AXIS" in by_code(report(bad_axis, kinematicsProfile=profile()))


def test_ackermann_steering_wheelbase_and_turn_radius(robot):
    front = []
    for side, y in [("left", 0.3), ("right", -0.3)]:
        front.append(f'''<link name="{side}_knuckle"/><link name="front_{side}_wheel"><collision>
            <geometry><cylinder radius="0.1" length="0.07"/></geometry></collision></link>
            <joint name="{side}_steering" type="revolute"><parent link="base_link"/><child link="{side}_knuckle"/>
              <origin xyz="1.2 {y} 0"/><axis xyz="0 0 1"/><limit lower="-0.5" upper="0.5"/>
            </joint><joint name="front_{side}_wheel_joint" type="continuous"><parent link="{side}_knuckle"/>
              <child link="front_{side}_wheel"/><axis xyz="0 1 0"/>
            </joint>''')
    xml = robot.replace("</robot>", "".join(front) + "</robot>")
    parameters = [
        {"name": name, "type": "number", "min": minimum, "max": maximum}
        for name, minimum, maximum in [
            ("wheelbase", 1.1, 1.3),
            ("max-steering-angle", 0.45, 0.55),
            ("min-turning-radius", 2, 3),
        ]
    ]
    assert (
        report(xml, kinematicsProfile={"kind": "ackermann", "parameters": parameters})["status"]
        == "PASS"
    )
    parameters[2]["min"] = 2.9
    result = report(xml, kinematicsProfile={"kind": "ackermann", "parameters": parameters})
    assert any(
        issue["code"] == "KINEMATICS_DIMENSION_MISMATCH"
        and issue["evidence"]["parameter"] == "min-turning-radius"
        for issue in result["issues"]
    )


@pytest.mark.parametrize(
    "xml", ["<xml/>", "<robot>", '<!DOCTYPE robot SYSTEM "file:///unknown"> <robot/>']
)
def test_invalid_xml_is_a_failed_diagnostic(xml):
    assert by_code(report(xml)) == {"URDF_INVALID_XML"}


def test_request_validation_rejects_unknown_fields_and_numeric_nan(robot, snapshot):
    with pytest.raises(ApiError, match="unknown field"):
        report(robot, sessionId="server-side-only")
    snapshot["transforms"][0]["rotation"]["x"] = float("nan")
    with pytest.raises(ApiError, match="finite number"):
        report(robot, tfSnapshot=snapshot)
