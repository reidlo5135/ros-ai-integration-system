"""Trains abort_model.json and compares it with the rules. Deterministic.

PYTHONPATH=services/ai python3 -m training.abort_train [--check]
"""

import json
import sys
from pathlib import Path

import numpy as np
from rais_ai.diagnostics import abort
from rais_ai.diagnostics.abort_features import FEATURE_SCHEMA_VERSION, FEATURES, extract
from rais_ai.diagnostics.causes import CAUSES

from .abort_data import TEST, TRAINING, dataset, make

PATH = Path(abort.__file__).with_name("abort_model.json")
VERSION = "abort-softmax/1.0.0"
TRAINING_COUNT, TRAINING_SEED = 400, 1
TEST_COUNT, TEST_SEED = 200, 3  # seed 2 was used to choose the thresholds
PENALTY = 0.01


def train(count: int = TRAINING_COUNT, seed: int = TRAINING_SEED) -> dict:
    features, causes = zip(*((extract(r), cause) for r, cause in dataset(count, seed, TRAINING)))
    known = np.array(
        [
            [np.nan if f[n] is None else min(f[n], FEATURES[n][1]) for n in FEATURES]
            for f in features
        ]
    )
    mean, deviation = np.nanmean(known, axis=0), np.maximum(np.nanstd(known, axis=0), 1e-3)
    mean, deviation = mean.round(6).tolist(), deviation.round(6).tolist()
    x = np.array([abort.to_vector(f, mean, deviation) for f in features])
    x = np.hstack([x, np.ones((len(x), 1))])
    y = np.array([[cause == name for name in CAUSES] for cause in causes], float)
    weights = np.zeros((len(CAUSES), x.shape[1]))
    for _ in range(3000):
        scores = x @ weights.T
        odds = np.exp(scores - scores.max(axis=1, keepdims=True))
        odds /= odds.sum(axis=1, keepdims=True)
        slope = (odds - y).T @ x / len(x)
        slope[:, :-1] += PENALTY * weights[:, :-1]
        weights -= 0.3 * slope
    return {
        "version": VERSION,
        "featureSchemaVersion": FEATURE_SCHEMA_VERSION,
        "trainedOn": f"{len(x)} simulated aborts (training/abort_data.py, seed {seed})",
        "features": list(FEATURES),
        "causes": list(CAUSES),
        "mean": mean,
        "deviation": deviation,
        "weights": weights[:, :-1].round(4).tolist(),
        "bias": weights[:, -1].round(4).tolist(),
    }


def evaluate(count: int = TEST_COUNT, seed: int = TEST_SEED) -> dict:
    """On other robots and weaker faults than in training."""
    results = [(abort.analyze(r)["analysis"], cause) for r, cause in dataset(count, seed, TEST)]
    rng = np.random.default_rng(seed)
    unknown = [abort.analyze(make(None, rng, TEST))["analysis"] for _ in range(count)]
    total = len(results)
    named = [(a, cause) for a, cause in results if a["status"] == "CLASSIFIED"]
    ruled = [(a, cause) for a, cause in results if a["ruleCause"] is not None]
    return {
        "aborts": total,
        "rules": sum(a["ruleCause"] == cause for a, cause in results) / total,
        "model": sum(a["modelCause"] == cause for a, cause in results) / total,
        "both": sum(a["rootCause"] == cause for a, cause in results) / total,
        "precision": sum(a["rootCause"] == cause for a, cause in named) / len(named),
        "rulePrecision": sum(a["ruleCause"] == cause for a, cause in ruled) / len(ruled),
        "inconclusive": 1 - len(named) / total,
        "recall": {
            name: sum(a["rootCause"] == cause for a, cause in results if cause == name) / count
            for name in CAUSES
        },
        "falseAlarms": sum(a["status"] == "CLASSIFIED" for a in unknown) / count,
        "confusion": {
            name: {
                other: n
                for other in (*CAUSES, None)
                if other != name
                and (n := sum(a["rootCause"] == other for a, cause in results if cause == name))
            }
            for name in CAUSES
        },
    }


def main():
    if "--check" not in sys.argv:
        PATH.write_text(json.dumps(train(), indent=1) + "\n", encoding="utf-8")
        abort.load_model.cache_clear()
    print(json.dumps(evaluate(), indent=2))


if __name__ == "__main__":
    main()
