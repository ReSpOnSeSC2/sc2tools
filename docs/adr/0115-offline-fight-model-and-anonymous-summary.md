# ADR 0115 — Fit the fight model offline

**Status** Accepted

**Date** 2026-11-30

## Decision

The desktop and browser engines derive the same bounded 1v1 fight summary
from tracker events. The payload contains army costs, counts, upgrades and
relative sides, plus relative times. Unit tags and player names stay out of
the summary. The paired desktop persists it with the existing per-game detail.
Browser-only analysis keeps it local unless the user explicitly uploads.

The public Fight Calculator runs a versioned offline fit in the browser.
Trees, aggregate sample counts and tier weights are the only learned data
published. Duplicate replays are removed before splitting, and all fights
and both viewpoints from a game stay in the same fold. The first fit comes
from one player's corpus, and a pooled fit requires five consenting accounts.

## Consequences

Signed-out traffic does not incur replay parsing or model inference on the
server. Sparse units and low-confidence results are visible. The results cover
recorded decisive fights and available input features, so they do not predict
terrain, micro or fights from independent players with a measured accuracy.
