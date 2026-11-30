"""Fit and export the public StarCraft II fight model from local JSONL.

Run with Python, NumPy and scikit-learn. Keep the input corpus local. The
export contains fitted weights and aggregates, with no game IDs or players.
"""

import argparse
from collections import Counter
import json
import math
from pathlib import Path
import sys

import numpy as np
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import GroupKFold, GroupShuffleSplit
from threadpoolctl import threadpool_limits


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps/replay-engine"))
from core.fight_summary import ARMY_VALUE  # noqa: E402


UNITS = sorted(ARMY_VALUE)
UPGRADES = ("Weapons", "Armors", "Shields")
CONTEXT_THRESHOLDS = {"close": 0.785, "other": 0.765}


def army_features(army, upgrades):
    return [army.get(unit, 0) * ARMY_VALUE[unit] / 1000 for unit in UNITS] + [
        max((int(name[-1]) for name in upgrades if group in name and name[-1] in "123"), default=0)
        for group in UPGRADES
    ]


def features(a, b, a_upgrades, b_upgrades, context=None):
    a_vec, b_vec = army_features(a, a_upgrades), army_features(b, b_upgrades)
    a_units, b_units = a_vec[:len(UNITS)], b_vec[:len(UNITS)]
    a_total, b_total = sum(a_units), sum(b_units)
    vector = (
        a_vec + b_vec + [math.log(a_total / b_total)]
        + [left - right for left, right in zip(a_units, b_units)]
        + [value / a_total for value in a_units]
        + [value / b_total for value in b_units]
        + [a_total, b_total, sum(value > 0 for value in a_units), sum(value > 0 for value in b_units)]
        + [left - right for left, right in zip(a_vec[len(UNITS):], b_vec[len(UNITS):])]
    )
    if context is not None:
        seconds, a_mmr, b_mmr, a_race, b_race = context
        vector.extend((seconds, a_mmr, b_mmr, a_mmr - b_mmr,
                       *(a_race == race for race in "PTZ"), *(b_race == race for race in "PTZ")))
    return vector


def classifier():
    return HistGradientBoostingClassifier(max_iter=360, learning_rate=0.055, max_leaf_nodes=25,
                                          l2_regularization=1, early_stopping=False, random_state=7)


def finite_threshold(value):
    # A missing-value split can use infinity internally. Browser inputs
    # always define each feature, so the largest finite threshold is equivalent.
    return math.copysign(sys.float_info.max, value) if math.isinf(value) else float(value)


def context_evaluation(vectors, targets, groups, close):
    # This split was set before the comparison. Confidence cutoffs came
    # from a separate validation split inside dev, never from these games.
    dev, test = next(GroupShuffleSplit(n_splits=1, test_size=.20, random_state=44319).split(vectors, targets, groups))
    estimator = classifier().fit(vectors[dev], targets[dev])
    direct = estimator.predict_proba(vectors[test])[:, 1]
    reverse = estimator.predict_proba(vectors[test ^ 1])[:, 1]
    chance = (direct + 1 - reverse) / 2
    hits = np.where(chance == 0.5, 0.5, (chance > 0.5) == targets[test])
    confidence = np.maximum(chance, 1 - chance)
    with_ratings = np.isfinite(vectors[test, -9:-7]).all(axis=1)
    result = {"fights": int(with_ratings.sum()) // 2}
    for bucket, is_close in (("close", True), ("other", False)):
        mask = (close[test] == is_close) & with_ratings
        selected = mask & (confidence >= CONTEXT_THRESHOLDS[bucket])
        result[bucket] = {"accuracy": round(float(hits[selected].mean()), 4) if selected.any() else None,
                          "coverage": round(float(selected.sum() / mask.sum()), 4) if mask.any() else None,
                          "overall": round(float(hits[mask].mean()), 4) if mask.any() else None}
    return result


def rows_for(fights, use_context=False):
    for fight in fights:
        for indexes, sides in (((0, 1), ("a", "b")), ((1, 0), ("b", "a"))):
            left, right = sides
            context = None
            if use_context:
                first, second = indexes
                mmr = [float(value) if isinstance(value, (int, float)) and 0 < value < 20000
                       else np.nan for value in fight["mmr"]]
                # The source tracker used loops/16 on Faster. Expose the
                # modern replay clock, which uses 22.4 loops per second.
                context = (fight["t0"] / 1.4, mmr[first], mmr[second], fight["mu"][2 * first], fight["mu"][2 * second])
            yield (
                features(fight["c" + left], fight["c" + right], fight["u" + left], fight["u" + right], context),
                int(fight["f" + left] < fight["f" + right]),
                fight["f"],
            )


def tiers(fights):
    by_matchup = {}
    for matchup in ("TvT", "TvP", "TvZ", "PvP", "PvZ", "ZvZ"):
        matchups = {matchup, matchup[::-1]}
        rows = [fight for fight in fights if fight["mu"] in matchups]
        if len(rows) < 10:
            by_matchup[matchup] = []
            continue
        data, targets, _ = zip(*rows_for(rows))
        width = 2 * (len(UNITS) + len(UPGRADES)) + 1
        linear = LogisticRegression(C=0.5, max_iter=1000).fit(np.asarray(data)[:, :width], targets)
        weights = linear.coef_[0]
        counts = Counter(unit for row in rows for unit in (row["ca"].keys() | row["cb"].keys()))
        stride = len(UNITS) + len(UPGRADES)
        by_matchup[matchup] = [
            [unit, count, round(float((weights[i] - weights[i + stride]) / 2), 4)]
            for i, unit in enumerate(UNITS) if (count := counts[unit])
        ]
    return by_matchup


def fit(fights, use_context=False):
    vectors, targets, groups = (np.asarray(values) for values in zip(*rows_for(fights, use_context)))
    hits = np.empty(len(targets))
    ratio = np.exp(vectors[:, 2 * (len(UNITS) + len(UPGRADES))])
    close = (ratio >= 1 / 1.3) & (ratio <= 1.3)
    for train, test in GroupKFold(n_splits=5).split(vectors, targets, groups):
        estimator = classifier().fit(vectors[train], targets[train])
        direct = estimator.predict_proba(vectors[test])[:, 1]
        reverse = estimator.predict_proba(vectors[test ^ 1])[:, 1]
        chance = (direct + 1 - reverse) / 2
        hits[test] = np.where(chance == 0.5, 0.5, (chance > 0.5) == targets[test])
    model = classifier().fit(vectors, targets)
    trees = []
    for (tree,) in model._predictors:
        trees.append([
            [float(node["value"])] if node["is_leaf"] else
            [int(node["feature_idx"]), finite_threshold(node["num_threshold"]),
             int(node["left"]), int(node["right"])]
            for node in tree.nodes
        ])
    unit_fights = Counter(unit for row in fights for unit in (row["ca"].keys() | row["cb"].keys()))
    artifact = {
        "version": 2, "source": "Early data from one player", "fightCount": len(fights),
        "accuracy": round(float(hits.mean()), 4), "closeAccuracy": round(float(hits[close].mean()), 4),
        "otherAccuracy": round(float(hits[~close].mean()), 4),
        "confidenceThreshold": 0.65,
        "units": {unit: {"value": ARMY_VALUE[unit], "fights": unit_fights[unit]} for unit in UNITS},
        "tiers": tiers(fights), "intercept": float(model._baseline_prediction.item()), "trees": trees,
    }
    if use_context:
        artifact["requiredContext"] = True
        artifact["confidenceThresholds"] = CONTEXT_THRESHOLDS
        artifact["confidenceEvaluation"] = context_evaluation(vectors, targets, groups, close)
    return artifact, model


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path)
    parser.add_argument("--context", action="store_true", help="Fit the optional mode that uses clock, ratings and races")
    parser.add_argument("--output", type=Path)
    parser.add_argument("--fixture", type=Path)
    options = parser.parse_args()
    with options.input.open(encoding="utf-8") as source:
        fights = [json.loads(line) for line in source if line.strip()]
    with threadpool_limits(limits=2):
        artifact, model = fit(fights, options.context)
        samples = []
        fixture_armies = [
            ({"Marine": 18, "SiegeTank": 3}, {"Roach": 11, "Ravager": 3}, ["TerranInfantryWeaponsLevel2"], ["ZergGroundArmorsLevel1"]),
            ({"Stalker": 12, "Immortal": 3}, {"Marine": 24, "SiegeTank": 3, "Medivac": 3}, ["ProtossGroundWeaponsLevel1"], []),
            ({"Colossus": 1, "Zealot": 8}, {"Colossus": 1, "Zealot": 8}, [], []),
        ]
        contexts = [(330, 5500, 5400, "T", "Z"), (640, 6100, 5800, "P", "T"), (450, 4900, 4900, "P", "P")]
        for index, (a, b, a_upgrades, b_upgrades) in enumerate(fixture_armies):
            context = contexts[index] if options.context else None
            reversed_context = None if context is None else (context[0], context[2], context[1], context[4], context[3])
            left, right = model.predict_proba([
                features(a, b, a_upgrades, b_upgrades, context),
                features(b, a, b_upgrades, a_upgrades, reversed_context),
            ])[:, 1]
            sample = {"a": a, "b": b, "aUpgrades": a_upgrades, "bUpgrades": b_upgrades,
                      "chance": float((left + 1 - right) / 2)}
            if context is not None:
                sample["context"] = dict(zip(("elapsedSeconds", "aMmr", "bMmr", "aRace", "bRace"), context))
            samples.append(sample)
    suffix = "-context" if options.context else ""
    output = options.output or ROOT / f"apps/web/public/data/fight-model{suffix}.json"
    fixture = options.fixture or ROOT / f"apps/web/lib/fights/__fixtures__/predictions{suffix}.json"
    for path, document in ((output, artifact), (fixture, samples)):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(document, separators=(",", ":"), allow_nan=False) + "\n", encoding="utf-8")
    print(f"{artifact['fightCount']} fights, {artifact['accuracy']:.1%} held-out game accuracy, "
          f"{artifact['closeAccuracy']:.1%} for close fights")


if __name__ == "__main__":
    main()
