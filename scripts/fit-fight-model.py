"""Fit and export the public StarCraft II fight model from local JSONL.

Run with Python, NumPy and scikit-learn. Keep the input corpus local. The
export contains fitted weights and aggregates, with no game IDs or players.
"""

import argparse
from collections import Counter, defaultdict
import hashlib
import json
import math
from pathlib import Path
import re
import sys

import numpy as np
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import GroupShuffleSplit
from threadpoolctl import threadpool_limits


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps/replay-engine"))
from core.fight_summary import ARMY_VALUE  # noqa: E402


UNITS = sorted(ARMY_VALUE)
UPGRADES = ("Weapons", "Armors", "Shields")
CONTEXT_ACCURACY_TARGETS = {"close": .90, "other": .95}
MINIMUM_VALIDATION_FIGHTS = 100
REPLAY_DIGEST = re.compile(r"[0-9a-fA-F]{64}")


def _engagement_signature(fight):
    sides = tuple({
        field: fight[field + side] for field in ("c", "u", "v", "f")
    } for side in ("a", "b"))
    context = fight["t0"], fight["dur"], fight["in_base"]
    orientation = (fight["mu"], fight["mmr"], sides)
    reversed_orientation = (fight["mu"][::-1], fight["mmr"][::-1], sides[::-1])
    return min(json.dumps((context, view), sort_keys=True, separators=(",", ":"))
               for view in (orientation, reversed_orientation))


def deduplicate_fights(fights):
    """Keep one complete set per replay bytes ID or exact engagement multiset."""
    sources = defaultdict(list)
    for fight in fights:
        sources[fight["f"]].append(fight)
    # Union on either identity so partially duplicated sources cannot bridge a split.
    parents = {key: key for key in sources}

    def find(key):
        while parents[key] != key:
            parents[key] = parents[parents[key]]
            key = parents[key]
        return key

    linked, identities = {}, {}
    for key, rows in sorted(sources.items()):
        records = "\n".join(sorted(_engagement_signature(row) for row in rows))
        records_id = "records:" + hashlib.sha256(records.encode()).hexdigest()
        supplied = [row["replaySha256"] for row in rows if row.get("replaySha256") is not None]
        if any(not isinstance(digest, str) or not REPLAY_DIGEST.fullmatch(digest) for digest in supplied):
            raise ValueError("A source's replaySha256 must be one consistent SHA-256 hex digest")
        digests = {digest.lower() for digest in supplied}
        if len(digests) > 1:
            raise ValueError("A source's replaySha256 must be one consistent SHA-256 hex digest")
        replay_id = "replay:" + next(iter(digests)) if digests else None
        identities[key] = replay_id or records_id
        for evidence in (records_id, replay_id):
            if evidence is not None:
                parents[find(key)] = find(linked.setdefault(evidence, key))

    families = defaultdict(list)
    for key in sources:
        families[find(key)].append(key)
    result = []
    for family in families.values():
        key = min(family, key=lambda item: (-len(sources[item]), item))
        # Prefer the stable bytes identity for future collections, otherwise
        # use a content key independent of where the replay was copied.
        family_ids = [identities[item] for item in family]
        group = min([identity for identity in family_ids if identity.startswith("replay:")] or family_ids)
        result.extend({**row, "f": group} for row in sources[key])
    return sorted(result, key=lambda row: (row["f"], row["t0"]))


def close_armies(fight):
    totals = [sum(army.get(unit, 0) * value for unit, value in ARMY_VALUE.items())
              for army in (fight["ca"], fight["cb"])]
    return 10 * max(totals) <= 13 * min(totals)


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


def predictions(estimator, vectors, targets, selected):
    direct = estimator.predict_proba(vectors[selected])[:, 1]
    reverse = estimator.predict_proba(vectors[selected ^ 1])[:, 1]
    chance = (direct + 1 - reverse) / 2
    hits = np.where(chance == 0.5, 0.5, (chance > 0.5) == targets[selected])
    confidence = np.maximum(chance, 1 - chance)
    return hits, confidence


def select_threshold(hits, confidence, eligible, target):
    # Smallest cutoff meeting the target on at least 100 validation fights.
    for step in range(500, 991, 5):
        cutoff = step / 1000
        selected = eligible & (confidence >= cutoff)
        if selected.sum() >= MINIMUM_VALIDATION_FIGHTS and hits[selected].mean() >= target:
            return cutoff
    return None


def accuracy(hits, mask):
    return round(float(hits[mask].mean()), 4) if mask.any() else None


def evaluate_confidence(hits, confidence, eligible, close, thresholds):
    result = {"fights": int(eligible.sum())}
    for bucket, is_close in (("close", True), ("other", False)):
        mask = (close == is_close) & eligible
        threshold = thresholds[bucket]
        selected = mask & (confidence >= threshold) if threshold is not None else np.zeros_like(mask)
        result[bucket] = {"accuracy": accuracy(hits, selected),
                          "coverage": round(float(selected.sum() / mask.sum()), 4) if mask.any() else None,
                          "overall": accuracy(hits, mask), "fights": int(mask.sum()),
                          "shownFights": int(selected.sum())}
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
    original_count = len(fights)
    fights = deduplicate_fights(fights)
    vectors, targets, groups = (np.asarray(values) for values in zip(*rows_for(fights, use_context)))
    close = np.repeat([close_armies(fight) for fight in fights], 2)
    with_ratings = np.isfinite(vectors[:, -9:-7]).all(axis=1) if use_context else np.ones(len(targets), dtype=bool)
    dev, test = next(GroupShuffleSplit(n_splits=1, test_size=.20, random_state=44319).split(vectors, targets, groups))
    train, valid = next(GroupShuffleSplit(n_splits=1, test_size=.25, random_state=1003)
                        .split(vectors[dev], targets[dev], groups[dev]))
    train, valid = dev[train], dev[valid]
    # Train on both perspectives, but score each fight exactly once.
    valid, test = valid[valid % 2 == 0], test[test % 2 == 0]
    selector = classifier().fit(vectors[train], targets[train])
    valid_hits, valid_confidence = predictions(selector, vectors, targets, valid)
    base_threshold = None
    if use_context:
        thresholds = {
            bucket: select_threshold(valid_hits, valid_confidence, with_ratings[valid] & (close[valid] == (bucket == "close")), target)
            for bucket, target in CONTEXT_ACCURACY_TARGETS.items()
        }
    else:
        base_threshold = select_threshold(valid_hits, valid_confidence, with_ratings[valid], .90)
    # Freeze the cutoffs first. The exported estimator trains on development
    # games only and is evaluated on test games it never fits.
    model = classifier().fit(vectors[dev], targets[dev])
    hits, confidence = predictions(model, vectors, targets, test)
    test_eligible = with_ratings[test]
    training_groups = set(groups[dev])
    training_fights = [fight for fight in fights if fight["f"] in training_groups]
    trees = []
    for (tree,) in model._predictors:
        trees.append([
            [float(node["value"])] if node["is_leaf"] else
            [int(node["feature_idx"]), finite_threshold(node["num_threshold"]),
             int(node["left"]), int(node["right"])]
            for node in tree.nodes
        ])
    unit_fights = Counter(unit for row in training_fights for unit in (row["ca"].keys() | row["cb"].keys()))
    artifact = {
        "version": 2, "source": "Early data from one player", "fightCount": len(fights),
        "sourceFightCount": original_count, "trainingFightCount": len(training_fights),
        "heldOutGameCount": len(set(groups[test])), "heldOutFightCount": int(test_eligible.sum()),
        "accuracy": accuracy(hits, test_eligible), "closeAccuracy": accuracy(hits, test_eligible & close[test]),
        "otherAccuracy": accuracy(hits, test_eligible & ~close[test]),
        "confidenceThreshold": .65 if use_context or base_threshold is None else base_threshold,
        "units": {unit: {"value": ARMY_VALUE[unit], "fights": unit_fights[unit]} for unit in UNITS},
        "tiers": tiers(training_fights), "intercept": float(model._baseline_prediction.item()), "trees": trees,
    }
    if use_context:
        artifact["requiredContext"] = True
        artifact["confidenceThresholds"] = thresholds
        artifact["confidenceEvaluation"] = evaluate_confidence(hits, confidence, test_eligible, close[test], thresholds)
    else:
        artifact["confidenceEvaluation"] = evaluate_confidence(
            hits, confidence, test_eligible, close[test], {"close": base_threshold, "other": base_threshold},
        )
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
    offline_outputs = ROOT / "tmp/fight-model"
    default_output = (
        offline_outputs / "fight-model-context.json" if options.context
        else ROOT / "apps/web/public/data/fight-model.json"
    )
    output = options.output or default_output
    fixture = options.fixture or offline_outputs / f"predictions{suffix}.json"
    output_document = artifact
    if not options.context and options.output is None:
        output_document = {key: artifact[key] for key in ("version", "source", "fightCount", "tiers")}
    for path, document in ((output, output_document), (fixture, samples)):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(document, separators=(",", ":"), allow_nan=False) + "\n", encoding="utf-8")
    metrics = {key: artifact[key] for key in ("sourceFightCount", "fightCount", "trainingFightCount",
                                             "heldOutGameCount", "heldOutFightCount", "accuracy", "closeAccuracy",
                                             "otherAccuracy", "confidenceEvaluation")}
    print(json.dumps(metrics, indent=2))


if __name__ == "__main__":
    main()
