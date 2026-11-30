# FC2 Fight model

Run `python scripts/fit-fight-model.py <local-fights.jsonl>` with NumPy and
scikit-learn to regenerate the default artifact. Add `--context` for the
model that uses the pre-fight clock, both ratings, and both races. The
artifacts contain static model weights, per-unit counts, and matchup tier
weights. The raw corpus and replay identifiers stay local.

The source contained 13,397 scored engagements across 9,011 path-based
groups. Exact duplicate engagement sets crossed the old splits and
affected 959 contextual holdout fights and 971 default holdout fights.
The corrected trainer keeps one complete set per replay. It prefers a
local input's `replaySha256` of the original replay bytes and also groups
identical full engagement multisets, regardless of side orientation.
This corpus has no replay-byte digests or match dates, so the correction
uses exact engagement sets. Separate patch and chronological validation
remain open.

The corrected corpus contains 10,504 decisive fights across 7,043 replay
groups. The initial training, validation, and test partitions contain
4,225, 1,409, and 1,409 disjoint replay groups respectively. Validation
chooses confidence cutoffs using at least 100 fights in the applicable
group. The published estimators train on the combined development
partition of 8,330 fights and never fit the test partition. Training uses
both perspectives. Evaluation averages the two predictions and counts
each fight once, with half credit for a model tie.

Close means the larger starting army's mineral-plus-gas value is at most
1.3 times the smaller. The default model scores 83.69% across all 2,174
test fights. The contextual model scores 84.63% across the 2,147 test
fights with both ratings. The table separates scoring every eligible
fight from scoring only fights that passed the contextual cutoff.

| Test group | Default accuracy | Contextual accuracy | High-confidence accuracy | High-confidence coverage |
| --- | --- | --- | --- | --- |
| Close | 75.97% of 1,009 | 77.52% of 992 | 94.57% of 368 | 37.10% |
| Other | 90.39% of 1,165 | 90.74% of 1,155 | 94.81% of 983 | 85.11% |

The current evaluation covers decisive 1v1 fights from one player's replay
collection. Counting every fight would require evaluation on small,
indecisive, and reinforcement-heavy engagements that this corpus excluded.
The target is which army loses a smaller share of its starting value.
The evaluation measures accuracy and coverage. Probability calibration
would require a separate study. A future pooled artifact needs at least
five distinct consenting contributors before publication.

Trainer regressions run with
`python -m unittest discover -s scripts -p test_fit_fight_model.py`.

## Owner checks

- Compare a few unfamiliar matches for each race. The model estimates which
  army loses a smaller share of its starting value in a decisive engagement.
