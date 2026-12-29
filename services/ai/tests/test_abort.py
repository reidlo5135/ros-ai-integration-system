import json
import math

import numpy as np
import pytest
from rais_ai.diagnostics import abort
from rais_ai.diagnostics.abort import CAUSES, RULES, analyze, load_model
from rais_ai.diagnostics.abort_features import FEATURES, extract
from rais_ai.diagnostics.requests import abort_request
from rais_ai.diagnostics.risk_zones import find_zones
from rais_ai.diagnostics.safety import reduces_clearance, safe_patches
from training.abort_data import TRAINING, make
from training.abort_train import evaluate, train


def quiet(**changes) -> dict:
    """10 s straight ahead with 0.4 m/s, then the robot stops at (0, 0) and Nav2 gives up."""
    offsets = np.arange(-15, 5, 0.1)
    x = np.where(offsets < -2, 0.4 * (offsets + 2), 0.0)
    speed = np.where(offsets < -2, 0.4, 0.0)
    return {
        "reportId": "abr-2",
        "window": {"fromS": -15.0, "toS": 5.0},
        "streams": [
            {
                "kind": kind,
                "name": f"/{kind}",
                "sampleCount": 200,
                "maxGapS": 0.11,
                "typicalGapS": 0.1,
            }
            for kind in ("odometry", "scan", "tf")
        ],
        "odometry": [
            {"offsetS": t, "x": a, "y": 0.0, "yaw": 0.0, "linearMps": v, "angularRps": 0.0}
            for t, a, v in zip(offsets.tolist(), x.tolist(), speed.tolist(), strict=True)
        ],
        "command": [
            {"offsetS": t, "linearMps": v, "angularRps": 0.0}
            for t, v in zip(offsets.tolist(), speed.tolist(), strict=True)
        ],
        "localization": [
            {"offsetS": t, "x": 5.0, "y": 3.0, "yaw": np.pi / 2} for t in offsets[::5].tolist()
        ],
        "scans": [
            {"offsetS": t, "validRatio": 0.8, "nearestM": 1.5} for t in offsets[::2].tolist()
        ],
        "costmap": costmap(np.zeros((40, 40), int)),
        "missing": [],
        "parameters": [
            {
                "nodeName": "/controller_server",
                "values": {"FollowPath.vx_max": 0.5, "FollowPath.transform_tolerance": 0.1},
            },
        ],
        "history": [],
        **changes,
    }


def costmap(cells: np.ndarray) -> dict:
    return {
        "offsetS": -0.2,
        "resolutionM": 0.05,
        "origin": {"x": -1.0, "y": -1.0, "yaw": 0.0},
        "robot": {"x": 0.0, "y": 0.0, "yaw": 0.0},
        "width": cells.shape[1],
        "height": cells.shape[0],
        "cells": cells.ravel().tolist(),
    }


def change(samples, when, **changes) -> list[dict]:
    return [
        {**sample, **{key: f(sample) for key, f in changes.items()}} if when(sample["offsetS"]) else sample
        for sample in samples
    ]  # fmt: skip


def analysis_of(**changes) -> dict:
    return analyze(abort_request(quiet(**changes)))["analysis"]


def test_an_abort_without_symptoms_has_no_cause():
    analysis = analysis_of()
    assert analysis["status"] == "INCONCLUSIVE" and analysis["rootCause"] is None
    assert analysis["confidence"] is None and analysis["parameterPatches"] == []
    assert len(analysis["candidates"]) == 5 and not any(e["exceeded"] for e in analysis["evidence"])
    assert analysis["ruleCause"] is None and analysis["modelCause"] in CAUSES


def test_no_data_is_not_a_cause():
    empty = {key: [] for key in ("streams", "odometry", "command", "localization", "scans")}
    result = analyze(quiet(**empty, costmap=None, missing=["recording"]))
    assert result["riskZones"] is None and result["analysis"]["status"] == "NO_DATA"
    assert result["analysis"]["candidates"] == [] and result["analysis"]["missing"] == ["recording"]


def test_localization_drift_is_measured_at_the_robot():
    base = quiet()
    jump = change(base["localization"], lambda t: t > -4, x=lambda s: s["x"] + 0.6)
    analysis = analysis_of(localization=jump)
    assert analysis["rootCause"] == "LOCALIZATION_DRIFT" and analysis["confidence"] > 0.6
    [evidence] = [e for e in analysis["evidence"] if e["feature"] == "localization-jump"]
    assert evidence["value"] == pytest.approx(0.6) and evidence["unit"] == "m"
    assert analysis["location"]["uncertaintyM"] == pytest.approx(0.6)
    assert {p["node"] for p in analysis["parameterPatches"]} == {"amcl"}
    # A turn of the frame around a robot that is far from its origin moves it as well.
    far = change(base["odometry"], lambda t: True, x=lambda s: s["x"] + 50)
    turned = change(base["localization"], lambda t: t > -4, yaw=lambda s: s["yaw"] + 0.02)
    assert extract(quiet(odometry=far, localization=turned))["localization-jump"] == pytest.approx(
        0.988, abs=0.01
    )


def test_costmap_inflation():
    cells = np.full((40, 40), 99)
    analysis = analysis_of(costmap=costmap(cells))
    assert analysis["rootCause"] == "COSTMAP_INFLATION"
    patches = {patch["parameter"]: patch for patch in analysis["parameterPatches"]}
    radius = patches["inflation_layer.inflation_radius"]
    assert (
        radius["basis"] == "UPSTREAM_DEFAULT"
        and radius["recommendedValue"] < radius["currentValue"]
    )
    # What the costmap does not know is not blocked.
    assert extract(quiet(costmap=costmap(np.full((40, 40), -1))))["costmap-blocked-ratio"] is None


LOST = {
    "jump": {"x": lambda s: s["x"] + 0.3},
    "turn": {"yaw": lambda s: s["yaw"] + math.radians(11)},
    "correction": {"x": lambda s: s["x"] + 0.12 * (s["offsetS"] + 9)},
}


@pytest.mark.parametrize("kind", LOST)
def test_a_lost_robot_is_never_told_to_keep_less_distance(kind):
    """DX-1: the localization is barely over its limit and the costmap is as blocked as it gets."""
    since = -9 if kind == "correction" else -4
    localization = change(quiet()["localization"], lambda t: t > since, **LOST[kind])
    parameters = [
        {
            "nodeName": "/local_costmap/local_costmap",
            "values": {
                "inflation_layer.inflation_radius": 0.7,
                "inflation_layer.cost_scaling_factor": 3.0,
            },
        }
    ]
    blocked = {"costmap": costmap(np.full((40, 40), 99)), "parameters": parameters}
    # Without the localization fault the same costmap is the cause.
    assert analysis_of(**blocked)["rootCause"] == "COSTMAP_INFLATION"
    analysis = analysis_of(localization=localization, **blocked)
    exceeded = {e["supports"] for e in analysis["evidence"] if e["exceeded"]}
    assert exceeded == {"LOCALIZATION_DRIFT", "COSTMAP_INFLATION"}
    assert analysis["rootCause"] in ("LOCALIZATION_DRIFT", None)
    assert analysis["ruleCause"] == "LOCALIZATION_DRIFT"
    assert not any(reduces_clearance(patch) for patch in analysis["parameterPatches"])


def test_just_below_the_limit_is_not_a_robot_that_knows_its_place():
    blocked = {"costmap": costmap(np.full((40, 40), 99))}

    def moved(by):
        jump = change(quiet()["localization"], lambda t: t > -4, x=lambda s: s["x"] + by)
        return analysis_of(localization=jump, **blocked)

    analysis = moved(0.249)
    assert not any(
        e["exceeded"] for e in analysis["evidence"] if e["supports"] == "LOCALIZATION_DRIFT"
    )
    assert analysis["status"] == "INCONCLUSIVE" and analysis["parameterPatches"] == []
    # The usual small corrections of AMCL do not hide a real inflation problem.
    assert moved(0.1)["rootCause"] == "COSTMAP_INFLATION" and moved(0.1)["parameterPatches"]


def test_without_localization_there_is_a_cause_but_no_advice_to_drive_closer():
    analysis = analysis_of(costmap=costmap(np.full((40, 40), 99)), localization=[])
    assert analysis["rootCause"] == "COSTMAP_INFLATION" and analysis["parameterPatches"] == []
    assert "not recommended" in analysis["summary"]


@pytest.mark.parametrize("cause", CAUSES)
def test_the_guard_holds_whatever_was_decided(monkeypatch, cause):
    """A later version of the rules, the model or the advice may be wrong."""
    strongest = dict.fromkeys(CAUSES, 0.0) | {cause: 1.0}
    dangerous = abort.recommend("COSTMAP_INFLATION", {}, [])
    monkeypatch.setattr(abort, "apply_rules", lambda features: strongest)
    monkeypatch.setattr(abort, "predict", lambda model, features: strongest)
    monkeypatch.setattr(abort, "recommend", lambda *_: dangerous)
    assert len(dangerous) == 2 and all(map(reduces_clearance, dangerous))
    jump = change(quiet()["localization"], lambda t: t > -4, x=lambda s: s["x"] + 0.6)
    assert analysis_of(localization=jump)["parameterPatches"] == []
    assert analysis_of(localization=[])["parameterPatches"] == []
    sure = analysis_of()
    assert sure["rootCause"] == cause and sure["parameterPatches"] == dangerous


def test_what_brings_a_robot_closer_to_obstacles():
    def patch(parameter, now, then):
        return {"parameter": parameter, "currentValue": now, "recommendedValue": then}

    closer = [
        patch("inflation_layer.inflation_radius", 0.7, 0.56),
        patch("any_other_name.inflation_radius", 0.7, 0.69),
        patch("inflation_layer.cost_scaling_factor", 3.0, 4.5),
        patch("robot_radius", 0.3, 0.2),
        patch("inflation_layer.inflation_radius", None, 0.7),
    ]
    others = [
        patch("inflation_layer.inflation_radius", 0.7, 0.9),
        patch("inflation_layer.cost_scaling_factor", 3.0, 2.0),
        patch("update_min_d", 0.25, 0.15),
    ]
    assert safe_patches([*closer, *others], False) == others
    assert safe_patches(closer, True) == closer


def test_planner_oscillation():
    def swing(sample):
        return 0.8 * math.sin(2 * math.pi * 0.7 * sample["offsetS"])

    base = quiet()
    analysis = analysis_of(
        **{
            key: change(base[key], lambda t: -8 < t < -2, angularRps=swing)
            for key in ("odometry", "command")
        }
    )
    assert analysis["rootCause"] == "PLANNER_OSCILLATION"
    [rate] = [e["value"] for e in analysis["evidence"] if e["feature"] == "yaw-reversal-rate"]
    assert rate == pytest.approx(1.4, abs=0.2)


def test_kinematics_limit():
    base = quiet()
    fast = change(base["command"], lambda t: t < -2, linearMps=lambda s: 0.8)
    analysis = analysis_of(command=fast)
    assert analysis["rootCause"] == "KINEMATICS_LIMIT"
    [patch] = [p for p in analysis["parameterPatches"] if p["parameter"] == "FollowPath.vx_max"]
    assert (patch["basis"], patch["currentValue"], patch["recommendedValue"]) == (
        "SNAPSHOT",
        0.5,
        0.4,
    )
    # A curve that is tighter than the vehicle can drive
    profile = {
        "kind": "ackermann",
        "parameters": [{"name": "min-turning-radius", "type": "number", "unit": "m", "min": 1.0}],
    }
    tight = change(base["command"], lambda t: t < -2, angularRps=lambda s: 0.6)
    assert extract(quiet(command=tight, kinematicsProfile=profile))["limit-ratio"] == pytest.approx(
        1.5
    )
    assert extract(quiet(command=tight, parameters=[]))["limit-ratio"] is None  # nobody knows


@pytest.mark.parametrize("kind", ["scan", "tf", "odometry"])
def test_sensor_and_tf_faults(kind):
    streams = [
        {**stream, "maxGapS": 3.0 if stream["kind"] == kind else 0.1}
        for stream in quiet()["streams"]
    ]
    analysis = analysis_of(streams=streams)
    assert analysis["rootCause"] == "SENSOR_TF_FAULT"
    assert bool(analysis["parameterPatches"]) == (kind == "tf")


def test_a_stream_that_is_slow_by_design_has_no_gap():
    slow = {
        "kind": "tf",
        "name": "map -> odom",
        "sampleCount": 25,
        "maxGapS": 1.1,
        "typicalGapS": 1.0,
    }
    assert extract(quiet(streams=[slow]))["tf-gap"] is None
    assert extract(quiet(streams=[{**slow, "maxGapS": 4.0}]))["tf-gap"] == 4.0


def test_blind_scanner_but_not_a_single_bad_scan():
    scans = quiet()["scans"]
    blind = change(scans, lambda t: t > -3, validRatio=lambda s: 0.02)
    assert analysis_of(scans=blind)["rootCause"] == "SENSOR_TF_FAULT"
    one = [{**scan, "validRatio": 0.0} if i == 60 else scan for i, scan in enumerate(scans)]
    assert analysis_of(scans=one)["status"] == "INCONCLUSIVE"


def test_the_cause_comes_before_its_effect():
    """The localization jumps because the scans were gone."""
    base = quiet()
    streams = [{**s, "maxGapS": 3.0 if s["kind"] == "scan" else 0.1} for s in base["streams"]]
    jump = change(base["localization"], lambda t: t > -4, x=lambda s: s["x"] + 0.5)
    analysis = analysis_of(streams=streams, localization=jump)
    assert analysis["rootCause"] in ("SENSOR_TF_FAULT", None)
    assert {c["cause"] for c in analysis["candidates"][:2]} == {
        "SENSOR_TF_FAULT",
        "LOCALIZATION_DRIFT",
    }


def test_location_in_the_map_and_zones():
    history = [
        {"x": 5.3, "y": 3.2, "reportId": "abr-1", "rootCause": "COSTMAP_INFLATION", "uncertaintyM": 0.0},
        {"x": 20.0, "y": 0.0, "reportId": "abr-0", "rootCause": None, "uncertaintyM": 0.0},
        {"x": 99.0, "y": 0.0, "reportId": "abr-2", "rootCause": None, "uncertaintyM": 0.0},
    ]  # fmt: skip
    result = analyze(abort_request(quiet(history=history)))
    location = result["analysis"]["location"]
    assert (location["x"], location["y"]) == pytest.approx((5.0, 3.0)) and location[
        "frameId"
    ] == "map"
    # abr-2 is this report. An older place of it does not count.
    assert [zone["reportIds"] for zone in result["riskZones"]] == [["abr-1", "abr-2"], ["abr-0"]]
    assert result["riskZones"][0]["dominantCause"] == "COSTMAP_INFLATION"


def test_zones_do_not_depend_on_the_order_and_do_not_grow_along_a_corridor():
    aborts = [
        {"x": 0.5 * i, "y": 0.0, "reportId": f"r{i:02}", "rootCause": CAUSES[i % 2], "uncertaintyM": 0.1}
        for i in range(20)
    ]  # fmt: skip
    zones = find_zones(aborts)
    assert zones == find_zones(aborts[::-1])
    assert all(zone["radiusM"] <= 1.4 for zone in zones) and len(zones) >= 4
    assert sorted(r for zone in zones for r in zone["reportIds"]) == [a["reportId"] for a in aborts]
    scores = [(zone["abortCount"], zone["riskScore"]) for zone in zones]
    assert scores == sorted(scores, reverse=True)


def test_model_belongs_to_the_features_and_can_be_made_again():
    model = load_model()
    assert model["features"] == list(FEATURES) and model["causes"] == list(CAUSES)
    assert {rule.feature for rule in RULES} <= set(FEATURES)
    small = [train(count=20) for _ in range(2)]
    assert json.dumps(small[0]) == json.dumps(small[1])


def test_quality_on_simulated_aborts_of_other_robots():
    result = evaluate(count=40, seed=11)
    assert result["precision"] >= 0.9 and result["both"] >= 0.8 and result["falseAlarms"] <= 0.12
    assert min(result["recall"].values()) >= 0.6
    assert "COSTMAP_INFLATION" not in result["confusion"]["LOCALIZATION_DRIFT"]


def test_simulated_requests_follow_the_contract():
    rng = np.random.default_rng(0)
    for cause in (*CAUSES, None):
        abort_request(json.loads(json.dumps(make(cause, rng, TRAINING), allow_nan=False)))
