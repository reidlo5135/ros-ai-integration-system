"""What must never be recommended, whichever way led to it. Every list of parameter changes passes
through here on its way out."""

# Parameters that let the robot drive closer to obstacles: when the value falls, or when it rises.
CLOSER_WHEN_SMALLER = ("inflation_radius", "robot_radius", "footprint_padding")
CLOSER_WHEN_LARGER = ("cost_scaling_factor",)


def reduces_clearance(patch: dict) -> bool:
    name = patch["parameter"].rsplit(".", 1)[-1]
    now, then = patch["currentValue"], patch["recommendedValue"]
    if name not in CLOSER_WHEN_SMALLER + CLOSER_WHEN_LARGER:
        return False
    if type(now) not in (int, float) or type(then) not in (int, float):
        return True  # nobody can tell, so it counts as dangerous
    return then < now if name in CLOSER_WHEN_SMALLER else then > now


def safe_patches(patches: list[dict], knows_its_place: bool) -> list[dict]:
    """A robot that may not know where it is needs all of its distance to obstacles."""
    return [patch for patch in patches if knows_its_place or not reduces_clearance(patch)]
