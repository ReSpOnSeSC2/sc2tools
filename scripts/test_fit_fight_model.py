"""Small no-fit checks for the offline fight model trainer."""

from pathlib import Path
import runpy
import unittest

import numpy as np


TRAINER = runpy.run_path(str(Path(__file__).with_name("fit-fight-model.py")))


def engagement():
    return {
        "f": "first-path", "mu": "TvZ", "mmr": [5400, 5300],
        "t0": 402, "dur": 10, "in_base": False,
        "ca": {"Marine": 26}, "cb": {"Zergling": 40},
        "ua": [], "ub": [], "va": 1300, "vb": 1000, "fa": .25, "fb": .75,
    }


class OfflineFightTrainerTests(unittest.TestCase):
    def test_deduplicates_mirrored_copies_and_digest_linked_partial_exports(self):
        source = engagement()
        mirror = {**source, "f": "copied-path", "mu": "ZvT", "mmr": source["mmr"][::-1]}
        for field in ("c", "u", "v", "f"):
            mirror[field + "a"], mirror[field + "b"] = source[field + "b"], source[field + "a"]
        digest = "a" * 64
        fights = [
            source, {**source, "t0": 490},
            {**mirror, "replaySha256": digest.upper()}, {**mirror, "t0": 490, "replaySha256": digest},
            {**source, "f": "shorter-export", "replaySha256": digest},
            {**source, "f": "unrelated-replay", "t0": 503},
        ]
        unique = TRAINER["deduplicate_fights"](fights)
        self.assertEqual(len(unique), 3)
        self.assertEqual(len({fight["f"] for fight in unique}), 2)
        self.assertEqual(sum(fight["f"] == "replay:" + digest for fight in unique), 2)

    def test_uses_exact_symmetric_close_boundary(self):
        source = engagement()
        self.assertTrue(TRAINER["close_armies"](source))
        self.assertTrue(TRAINER["close_armies"]({**source, "ca": source["cb"], "cb": source["ca"]}))
        self.assertFalse(TRAINER["close_armies"]({**source, "ca": {"Marine": 27}}))

    def test_abstaining_and_empty_buckets_have_distinct_denominators(self):
        metrics = TRAINER["evaluate_confidence"](
            np.array([1, 0]), np.array([.9, .8]), np.array([True, True]), np.array([True, True]),
            {"close": None, "other": None},
        )
        self.assertEqual(metrics["close"], {"accuracy": None, "coverage": 0, "overall": .5, "fights": 2, "shownFights": 0})
        self.assertEqual(metrics["other"], {"accuracy": None, "coverage": None, "overall": None, "fights": 0, "shownFights": 0})


if __name__ == "__main__":
    unittest.main()
