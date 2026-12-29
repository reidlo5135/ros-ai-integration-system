"""UC-2: why Nav2 gave up. Rules with thresholds decide what counts as evidence, and a small model that
was trained on simulated aborts decides between causes that have some."""

import json
from functools import cache
from importlib.resources import files
from math import cos, sin
from typing import NamedTuple

import numpy as np

from .abort_features import FEATURE_SCHEMA_VERSION, FEATURES, extract, turn
from .causes import CAUSES
from .parameters import Patches, at_least, at_most, scaled
from .risk_zones import find_zones
from .safety import safe_patches

RULE_VERSION = "abort-rules/1.1.0"
MIN_MARGIN = 0.05
# To say that a robot knows where it is takes more than an indicator that has just not reached its limit.
SURE_SHARE = 0.5
MAP_FRAME = "map"


class Rule(NamedTuple):
    feature: str
    cause: str
    threshold: float
    strong: float  # as clear as it gets. Below the threshold if small values are the problem.
    message: str
    # Whether this alone is a reason to name the cause. Otherwise it only makes it more likely.
    is_decisive: bool = True


RULES = (
    Rule("scan-gap", "SENSOR_TF_FAULT", 0.6, 2.0, "Longest time without a scan"),
    Rule("tf-gap", "SENSOR_TF_FAULT", 0.6, 2.0, "Longest time without a transform"),
    Rule("odometry-gap", "SENSOR_TF_FAULT", 0.5, 2.0, "Longest time without odometry"),
    Rule("scan-valid-ratio", "SENSOR_TF_FAULT", 0.2, 0.05, "Beams that returned, in the worst second"),
    Rule("localization-jump", "LOCALIZATION_DRIFT", 0.25, 0.75, "Largest jump of the robot in the map"),
    Rule("localization-turn", "LOCALIZATION_DRIFT", 10, 25, "Largest turn of the robot in the map"),
    Rule("localization-correction", "LOCALIZATION_DRIFT", 0.5, 1.5, "How far localization moved the robot"),
    Rule("limit-ratio", "KINEMATICS_LIMIT", 1.05, 1.5, "Motion compared with the configured limits"),
    Rule("command-error", "KINEMATICS_LIMIT", 0.4, 0.8, "How much the robot missed its commands"),
    Rule("costmap-cost-at-robot", "COSTMAP_INFLATION", 0.7, 0.99, "Cost of the place of the robot"),
    Rule("costmap-blocked-ratio", "COSTMAP_INFLATION", 0.6, 0.85, "Blocked cells within 1 m"),
    Rule("yaw-reversal-rate", "PLANNER_OSCILLATION", 0.4, 1.2, "How often the robot changed its turn"),
    Rule("progress-ratio", "PLANNER_OSCILLATION", 0.6, 0.2, "Distance made good per distance driven", False),
)  # fmt: skip


def strength(rule: Rule, value: float | None) -> float:
    """0 up to the threshold, then from 0.4 to 1."""
    if value is None:
        return 0.0
    over = (value - rule.threshold) / (rule.strong - rule.threshold)
    return 0.4 + 0.6 * min(1.0, over) if over > 0 else 0.0


def apply_rules(features: dict) -> dict[str, float]:
    result = {}
    for cause in CAUSES:
        rules = [
            (rule, strength(rule, features[rule.feature])) for rule in RULES if rule.cause == cause
        ]
        decisive = max(value for rule, value in rules if rule.is_decisive)
        support = max((value for rule, value in rules if not rule.is_decisive), default=0.0)
        result[cause] = min(1.0, decisive + 0.2 * support) if decisive > 0 else 0.0
    # The costmap is only as good as the pose it was built at. A robot that is lost sees obstacles in
    # the wrong place, so a blocked costmap is then an effect and never the cause.
    if result["LOCALIZATION_DRIFT"] > 0:
        result["COSTMAP_INFLATION"] = 0.0
    return result


def knows_its_place(features: dict) -> bool | None:
    """Whether localization is clearly within its limits. None if it was not recorded."""
    rules = [rule for rule in RULES if rule.cause == "LOCALIZATION_DRIFT"]
    known = [rule for rule in rules if features[rule.feature] is not None]
    if not known:
        return None
    return all(features[rule.feature] <= SURE_SHARE * rule.threshold for rule in known)


@cache
def load_model() -> dict:
    model = json.loads(
        files("rais_ai").joinpath("diagnostics/abort_model.json").read_text(encoding="utf-8")
    )
    if model["featureSchemaVersion"] != FEATURE_SCHEMA_VERSION or model["features"] != list(
        FEATURES
    ):
        raise RuntimeError("abort_model.json was trained on other features")
    return model


def to_vector(features: dict, mean: list[float], deviation: list[float]) -> np.ndarray:
    """A missing feature has the mean, so it speaks for no cause."""
    values = [
        average if features[name] is None else min(features[name], largest)
        for (name, (_, largest)), average in zip(FEATURES.items(), mean, strict=True)
    ]
    return (np.array(values) - mean) / deviation


def predict(model: dict, features: dict) -> dict[str, float]:
    vector = to_vector(features, model["mean"], model["deviation"])
    scores = np.array(model["weights"]) @ vector + model["bias"]
    odds = np.exp(scores - scores.max())
    return dict(zip(model["causes"], (odds / odds.sum()).tolist(), strict=True))


def recommend(cause: str, features: dict, parameters: list[dict]) -> list[dict]:
    patches = Patches(parameters)

    def is_high(feature: str) -> bool:
        return any(
            strength(rule, features[feature]) > 0 for rule in RULES if rule.feature == feature
        )

    if cause == "LOCALIZATION_DRIFT":
        reason = "Correct the estimate after shorter ways"
        patches.add("amcl", "update_min_d", at_most(0.15), "m", reason)
        reason = "More particles can find a robot that has been lost"
        patches.add("amcl", "max_particles", scaled(2, 2000, 8000), None, reason)
        reason = "Add random particles when the scans stop fitting"
        patches.add("amcl", "recovery_alpha_slow", at_least(0.001), None, reason)
        patches.add("amcl", "recovery_alpha_fast", at_least(0.1), None, reason)
    elif cause == "COSTMAP_INFLATION":
        reason = "Costs that fall faster leave a way through narrow places"
        patches.add(
            "local_costmap", "inflation_layer.cost_scaling_factor", scaled(1.5, 3, 10), None, reason
        )
        reason = "Less inflation. It must stay larger than the inscribed radius of the robot"
        patches.add(
            "local_costmap", "inflation_layer.inflation_radius", scaled(0.8, 0.35, 2), "m", reason
        )
    elif cause == "PLANNER_OSCILLATION":
        reason = "Follow the direction of the path more strictly"
        patches.add(
            "controller_server", "FollowPath.PathAngleCritic.cost_weight", scaled(1.5, 2, 6), None, reason
        )  # fmt: skip
        reason = "Try fewer sharp turns"
        patches.add("controller_server", "FollowPath.wz_std", scaled(0.75, 0.2, 1), "rad/s", reason)
    elif cause == "KINEMATICS_LIMIT":
        reason = "Command what the robot can follow"
        patches.add("controller_server", "FollowPath.vx_max", scaled(0.8, 0.1, 10), "m/s", reason)
        patches.add("controller_server", "FollowPath.wz_max", scaled(0.8, 0.2, 10), "rad/s", reason)
        if is_high("command-error"):
            reason = "Accelerate as slowly as the robot does"
            patches.add(
                "velocity_smoother",
                "max_accel",
                lambda value: [round(0.7 * item, 4) for item in value],
                "m/s^2",
                reason,
            )
    elif cause == "SENSOR_TF_FAULT" and is_high("tf-gap"):
        reason = "Bridges short delays only. The source of the gap has to be repaired first"
        patches.add(
            "controller_server", "FollowPath.transform_tolerance", at_least(0.3), "s", reason
        )
    return patches.result()


def locate(request: dict, features: dict) -> dict | None:
    """Where the robot was at the abort, in the map."""
    odometry = [sample for sample in request["odometry"] if -5 <= sample["offsetS"] <= 0.5]
    corrections = [sample for sample in request["localization"] if sample["offsetS"] <= 0]
    if not odometry or not corrections:
        return None
    pose = min(odometry, key=lambda sample: abs(sample["offsetS"]))
    frame = max(corrections, key=lambda sample: sample["offsetS"])
    c, s = cos(frame["yaw"]), sin(frame["yaw"])
    return {
        "x": round(frame["x"] + c * pose["x"] - s * pose["y"], 3),
        "y": round(frame["y"] + s * pose["x"] + c * pose["y"], 3),
        "yaw": round(turn(frame["yaw"] + pose["yaw"]), 4),
        "frameId": MAP_FRAME,
        "uncertaintyM": features["localization-jump"] or 0.0,
    }


def analyze(request: dict) -> dict:
    features = extract(request)
    model = load_model()
    location = locate(request, features)
    evidence = [
        {
            "feature": rule.feature,
            "value": features[rule.feature],
            "unit": FEATURES[rule.feature][0],
            "threshold": rule.threshold,
            "exceeded": strength(rule, features[rule.feature]) > 0,
            "supports": rule.cause,
            "message": rule.message,
        }
        for rule in RULES
        if features[rule.feature] is not None
    ]
    analysis = {
        "status": "NO_DATA",
        "rootCause": None,
        "confidence": None,
        "summary": "Nothing was recorded that could tell the cause",
        "candidates": [],
        "ruleCause": None,
        "modelCause": None,
        "evidence": evidence,
        "parameterPatches": [],
        "location": location,
        "missing": request["missing"],
        "sampleCounts": {
            "odometry": len(request["odometry"]),
            "command": len(request["command"]),
            "localization": len(request["localization"]),
            "scans": len(request["scans"]),
            "costmaps": int(request["costmap"] is not None),
        },
        "featureSchemaVersion": FEATURE_SCHEMA_VERSION,
        "ruleVersion": RULE_VERSION,
        "modelVersion": model["version"],
    }
    if evidence:
        rules, odds = apply_rules(features), predict(model, features)
        # The model alone cannot name a cause: it only knows simulated aborts.
        scores = {
            cause: (rules[cause] + odds[cause]) / 2 if rules[cause] > 0 else odds[cause] / 4
            for cause in CAUSES
        }
        ranking = sorted(CAUSES, key=lambda cause: -scores[cause])
        best, second = ranking[:2]
        analysis["candidates"] = [
            {"cause": cause, "score": round(scores[cause], 4)} for cause in ranking
        ]
        strongest = max(CAUSES, key=lambda cause: rules[cause])
        analysis["ruleCause"] = strongest if rules[strongest] > 0 else None
        analysis["modelCause"] = max(CAUSES, key=lambda cause: odds[cause])
        if rules[best] == 0:
            analysis["status"] = "INCONCLUSIVE"
            analysis["summary"] = f"None of the {len(evidence)} indicators is out of its limits"
            if rules[strongest] > 0:
                analysis["summary"] = "The indicators and the model point to different causes"
        elif scores[best] - scores[second] < MIN_MARGIN:
            analysis["status"] = "INCONCLUSIVE"
            analysis["summary"] = f"{best} and {second} are equally likely"
        elif best == "COSTMAP_INFLATION" and knows_its_place(features) is False:
            analysis["status"] = "INCONCLUSIVE"
            analysis["summary"] = (
                "The place of the robot is blocked in the costmap, but localization is too close to "
                "its limits to rule out that the robot is somewhere else"
            )
        else:
            reasons = [
                f"{item['message'].lower()} {item['value']:g}{' ' + item['unit'] if item['unit'] else ''}"
                for item in evidence
                if item["exceeded"] and item["supports"] == best
            ]
            analysis |= {
                "status": "CLASSIFIED",
                "rootCause": best,
                "confidence": round(scores[best], 4),
                "summary": f"{best}: {', '.join(reasons)}",
                "parameterPatches": recommend(best, features, request["parameters"]),
            }
    patches = safe_patches(analysis["parameterPatches"], knows_its_place(features) is True)
    if len(patches) < len(analysis["parameterPatches"]):
        analysis["parameterPatches"] = patches
        analysis["summary"] += (
            ". Less distance to obstacles is not recommended, because nothing shows that the robot "
            "knew where it was"
        )
    zones = None
    if location is not None:
        this = {
            **{key: location[key] for key in ("x", "y", "uncertaintyM")},
            "reportId": request["reportId"],
            "rootCause": analysis["rootCause"],
        }
        earlier = [item for item in request["history"] if item["reportId"] != this["reportId"]]
        zones = find_zones([*earlier, this])
    return {"analysis": analysis, "riskZones": zones}
