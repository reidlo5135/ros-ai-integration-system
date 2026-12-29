"""Recommended parameter changes. They are only text for a person: nothing here reaches a robot."""

import json

# What the packages ship for ROS 2 Jazzy: slam_toolbox/config/mapper_params_online_async.yaml and
# nav2_bringup/params/nav2_params.yaml. Used when no snapshot of the robot's own values exists.
UPSTREAM = {
    "slam_toolbox": {
        "minimum_travel_distance": 0.5,
        "minimum_travel_heading": 0.5,
        "link_match_minimum_response_fine": 0.1,
        "loop_search_maximum_distance": 3.0,
        "loop_match_minimum_response_fine": 0.45,
        "correlation_search_space_smear_deviation": 0.1,
        "angle_variance_penalty": 1.0,
        "min_pass_through": 2,
        "occupancy_threshold": 0.1,
    },
    "amcl": {
        "alpha1": 0.2,
        "alpha3": 0.2,
        "update_min_d": 0.25,
        "max_particles": 2000,
        "recovery_alpha_slow": 0.0,
        "recovery_alpha_fast": 0.0,
        "do_beamskip": False,
    },
    "local_costmap": {
        "inflation_layer.inflation_radius": 0.70,
        "inflation_layer.cost_scaling_factor": 3.0,
    },
    "controller_server": {
        "FollowPath.vx_max": 0.5,
        "FollowPath.wz_max": 1.9,
        "FollowPath.wz_std": 0.4,
        "FollowPath.transform_tolerance": 0.1,
        "FollowPath.PathAngleCritic.cost_weight": 2.0,
    },
    "velocity_smoother": {"max_accel": [2.5, 0.0, 3.2]},
}


def node_values(parameters: list[dict], node: str) -> dict | None:
    """The snapshot of a node, whatever its namespace is. local_costmap is /local_costmap/local_costmap."""
    for entry in parameters:
        if entry["nodeName"].rstrip("/").rsplit("/", 1)[-1] == node:
            return entry["values"]
    return None


class Patches:
    def __init__(self, parameters: list[dict]):
        self.parameters = parameters
        self.items: dict[tuple[str, str], dict] = {}

    def observed(self, node: str) -> bool:
        return node_values(self.parameters, node) is not None

    def add(self, node: str, parameter: str, change, unit: str | None, reason: str):
        """change() gets the current value. The first recommendation for a parameter wins."""
        values = node_values(self.parameters, node)
        current, basis = UPSTREAM[node].get(parameter), "UPSTREAM_DEFAULT"
        if values is not None:
            if parameter not in values:
                return  # this robot runs another plugin
            current, basis = values[parameter], "SNAPSHOT"
        try:
            recommended = change(current)
        except TypeError:
            return  # not the type that the package documents
        if json.dumps(recommended) == json.dumps(current) or (node, parameter) in self.items:
            return
        self.items[node, parameter] = {
            "node": node,
            "parameter": parameter,
            "currentValue": current,
            "basis": basis,
            "recommendedValue": recommended,
            "unit": unit,
            "reason": reason,
        }

    def result(self) -> list[dict]:
        return list(self.items.values())


def at_least(limit):
    return lambda value: max(value, limit)


def at_most(limit):
    return lambda value: min(value, limit)


def scaled(factor: float, lowest: float, highest: float):
    """Stays where it is if it is already beyond the limit on the side it would move to."""

    def change(value):
        target = min(max(value * factor, lowest), highest)
        return round(max(value, target) if factor > 1 else min(value, target), 4)

    return change
