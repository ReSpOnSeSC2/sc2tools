# FC2 Fight model

Run `python scripts/fit-fight-model.py <local-fights.jsonl>` with NumPy and
scikit-learn to regenerate the public artifact. The server serves a static
file. Refitting uses five grouped folds so both views of an engagement and
all other engagements from the same game stay in the same fold.

The fitted artifact represents 13,397 decisive fights with 85.3% accuracy
across the held-out folds and 78.0% on close armies. The JavaScript evaluator matches the Python
predictions and averages both orientations so swapping sides complements
the chance. The artifact publishes aggregate values, counts, tree weights
and per-matchup tier weights. It includes no game IDs or player names.

An additional grouped holdout kept 2,723 fights in 1,803 games unseen during
model selection. Composition shares, resource differences and unit diversity
improved the selected fit to 85.4% overall and 78.3% on close armies on that
holdout. A confidence cutoff of 65%, selected on validation games, gave
90.0% correctness at 85.2% coverage. The calculator flags estimates below
that cutoff. These are results from one player's corpus.

The artifact is labeled as early data from one player. There is no public
cross-account model. A future pooled artifact needs at least five distinct
consenting contributors before it may be published.

The optional high-confidence calculator uses the pre-fight clock, ratings
and races. Refit it with the same command plus `--context`. Its separate
evaluation contains 2,652 held-out fights with both ratings available.
With no cutoff, the model reached 80.6% on close fights and 93.4% on the rest.
On the subgroup meeting the confidence cutoff, it reached 93.3% at 55.1%
coverage for close fights and 96.6% at 88.5% coverage for the rest.
The UI leaves lower-confidence fights unrated in this mode.

## Owner checks

- Compare a few unfamiliar matches for each race. The model estimates which
  army loses a smaller share of its starting value in a decisive engagement.
