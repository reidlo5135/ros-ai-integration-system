"""Places where aborts happen again and again."""

from collections import Counter
from math import exp

import numpy as np

from .causes import CAUSES

REACH = 1.0  # in m
MIN_RADIUS = 0.5
MAX_UNCERTAINTY = 1.0


def find_zones(aborts: list[dict]) -> list[dict]:
    """The place with the most aborts within REACH becomes a zone and takes them, then the next one.
    Unlike chains of neighbours, zones cannot grow along a corridor. The order of the aborts does not
    matter."""
    aborts = sorted(aborts, key=lambda abort: abort["reportId"])
    points = np.array([(abort["x"], abort["y"]) for abort in aborts])
    near = np.hypot(*(points[:, None] - points[None]).transpose(2, 0, 1)) <= REACH
    counts = near.sum(axis=1)
    left = np.ones(len(aborts), bool)
    zones = []
    while left.any():
        members = near[int(np.argmax(np.where(left, counts, -1)))] & left
        left &= ~members
        counts -= near[:, members].sum(axis=1)
        chosen = [aborts[i] for i in np.flatnonzero(members)]
        center = points[members].mean(axis=0)
        spread = np.hypot(*(points[members] - center).T).max()
        doubt = min(MAX_UNCERTAINTY, float(np.median([a["uncertaintyM"] for a in chosen])))
        causes = Counter(a["rootCause"] for a in chosen if a["rootCause"] is not None)
        ranking = sorted(causes, key=lambda cause: (-causes[cause], CAUSES.index(cause)))
        zones.append(
            {
                "center": {"x": round(float(center[0]), 3), "y": round(float(center[1]), 3)},
                "radiusM": round(max(MIN_RADIUS, float(spread) + 0.25) + doubt, 3),
                "riskScore": round(1 - exp(-len(chosen) / 3), 4),
                "abortCount": len(chosen),
                "dominantCause": ranking[0] if ranking else None,
                "causes": [{"cause": cause, "count": causes[cause]} for cause in ranking],
                "reportIds": [a["reportId"] for a in chosen],
            }
        )
    return sorted(zones, key=lambda zone: (-zone["abortCount"], zone["reportIds"][0]))
