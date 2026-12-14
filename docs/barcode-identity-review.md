# Barcode fingerprint matching · December 2026

The signed-in opponent dossier and Live scouting card use
`behavior_match_v4`. The scorer compares an unresolved barcode to named
characters who played the same race. It can suggest a player, withhold a
lead when the evidence conflicts, or report insufficient information.
A suggestion never creates an account link.

## Using the product

Open **Opponents**, select an unrevealed barcode and choose **Compare barcode
fingerprint**. Check how many profiles were searched, the sample counts and
the separation from the next candidate. **Compare evidence** expands the
game-level measurements behind a comparison. A pattern match is behavioral
similarity. The likelihood estimate allocates weight to an unknown player
as well as the candidates. Neither measure is a calibrated probability.

The owner's live card shows a name only for an eligible lead. Live comparisons
use **previously parsed games**. The current match can identify the race and
account to look up. Its new actions become available after the replay is
parsed. A first meeting can work if someone else already has replay evidence
for that character. The API verifies the active match and exact handle, or a
full-confidence SC2Pulse lookup with matching spelling, region, race and one
unique stored replay character. It marks the latter lookup as tentative.
An ambiguous name alone cannot identify an account.

## Which games enter the search

- All contributors' eligible 1v1 replay observations with usable
  signatures can contribute, including singletons and short games. Either
  player's perspective can supply the evidence. Contributions are grouped
  by replay character and actual race. The matcher skips team games,
  resumed games and games excluded, deleted or pending deletion. Removal decisions are
  checked before the database returns a result.
- The first pass streams both player positions into a per-race index.
  Every usable distinct game contributes one normalized observation to
  its character. The first pass uses the full eligible history on both
  sides. Only readable profiles can supply a name. It compares
  group slots, early use, per-slot rhythm, bookmarks, camera updates,
  targeting and action sequences. Missing channels have their own sample
  counts. The process caches vectors for 15 minutes and shares concurrent
  builds. A cold index can temporarily return only personal history. The
  UI retries automatically and withholds a lead on database failure.
- The closest 64 database profiles get detailed comparisons using up to 24
  recent games per character. The caller's own history is an additional
  source with bounds of 20 target games, 500 opponent records, 12,000 game
  rows and 24 games per candidate. Compatible Pulse links collapse aliases.
  Up to five candidates are shown. The API reports the initial database
  profile and observation counts separately from detailed comparisons.
  The same match can supply two different players' observations.
- Duplicate game IDs, replay hashes, or exact participant pairs with the
  same end time cannot count twice in a comparison. The same match cannot
  supply both the query and its competitor. A player who faced the barcode
  in its eligible replay history is excluded even in a mirror matchup.
  A richer reprocessed copy can supply missing evidence. Pooled results exclude individual replay examples,
  notes, contributor identities and private dossier corrections.

## How the scorer decides

The nominal weights are 55% control groups, 40% replay actions and 5%
matchup-specific openings. The ranking adjusts for available evidence,
measurement quality and agreement. It compares distributions across games
so that one long game cannot dominate. Missing measurements stay missing,
including phases cut short by the game ending. Shared build labels alone
are capped at 55% similarity. Timed milestones exclude frame-zero cosmetics,
workers and transient effects.

| Evidence | What contributes |
| --- | --- |
| Control groups | Slots 0–9, creation and first use, additions, steals, recall intervals, double taps, switches, shared units, assignment order, and commands following a recall |
| Camera | Bookmark save order, inferred returns, time between camera updates, large jumps and their rhythm |
| Orders and selection | Point and unit targeting, updates, rapid order spacing and distances, queued and repeated commands, ability mix, selection changes and transitions between input types |
| Pace | Whole-game APM and selections per minute (SPM) compared on compatible clocks, plus action mix and input rates during the first 2, 2–5 and 5–10 minutes |
| Matchup | Classification and opening milestones from up to eight games per side facing the same race |

A lead requires at least three reference samples for both control groups
and actions, with similarities of at least 0.72 and 0.82 respectively.
The minimum rank score is 0.79, rising to 0.82 for low-confidence samples.
Additional checks cover quality, conflicting habits, consistency and
search limits. A single rich barcode game can earn a provisional lead
against a repeated profile with at least two other alternatives. A gap below
0.05 (0.07 for low confidence) is ambiguous. A credible rival within 0.03
on groups or 0.01 on actions, or beating the first player on either, also
blocks a lead. This check covers all ranked profiles, including those below
the visible five.

## What replay data can establish

SC2 replay events expose logical game commands and group numbers. They do not
record the opponent's physical key presses, key bindings, keyboard layout, or
OS input. Selection and camera events can also be produced by the game, so the
UI calls them observations rather than keystrokes or effective APM. Command
names after recalls provide behavioral evidence. V3 reconstructs the units in
groups from selection deltas and time-specific unit types. Invalid masks or
unknown unit types stay unknown. Replay-local unit IDs verify simultaneous
membership in two groups but are never uploaded. Matching membership dimensions
requires at least 80% of assignments decoded. Observed absence of shared units
requires complete, error-free decoding. Raw known facts can still be displayed
when coverage is too low for scoring.

In the committed replay `warpgate_adept_tracking.SC2Replay`,
the same starting Nexus is assigned to group 3 at **2.543s**
and group 0 at **3.078s**. This differs from two separate Nexuses assigned to
those numbers. The opening sequence also retains recalls, while aggregate
interval histograms measure recurring rhythm rather than recording every event.

The replay protocol records saves to eight logical camera bookmark slots (0–7),
but a subsequent camera update does not identify the key that caused it.
Returns are inferred only when the camera moves to a uniquely saved exact
position. Duplicate saved positions are ambiguous and excluded. Saving a
bookmark or repeating an unchanged position does not count as a return. Zoom
updates without a target provide no position evidence. No map coordinates or
physical key bindings enter the uploaded camera signature. See Blizzard's
[camera event definitions](https://github.com/Blizzard/s2protocol/blob/master/s2protocol/versions/protocol97364.py).

Control update and command-repetition semantics were checked against the
installed sc2reader source and its [upstream implementation](https://github.com/ggtracker/sc2reader/blob/upstream/sc2reader/events/game.py).
The automatic steal transactions are also documented in
[sc2reader issue 183](https://github.com/ggtracker/sc2reader/issues/183).
During mixed-version re-sync, v2 games containing steals are excluded from
control/action comparisons involving v3 because their stored summaries cannot
separate automatic buffer transactions. Build evidence remains usable. The common index excludes v2 signatures with these artifacts. V2-only
personal comparisons retain their previous support.

The replay records point and unit commands as a proxy for click habits.
It cannot establish a physical click count. No keyboard or mouse hooks
are required.

## What the real-game tests found

The 675 games came from one local development collection of 734 files.
The matcher does not read a bundled replay list. A separate end-to-end
test loaded held-out queries and reference games into a temporary MongoDB
database. Each caller had a single barcode and no personal named opponents.
The expected profile ranked first 122/128 times and made the top five
128/128 times. All 25 issued leads were correct when the account was
present. A separate full-ranking test that removed the correct profile
still issued three leads in 128 queries.

The previous v3 ranking found 121/128 first and 126/128 in the top five.
The revised ranking favors mechanics over build labels. Checking for
competing group and action matches separately while adjusting the gap
thresholds increased the refreshed single-game test from 23 to 25 correct
leads and reduced leads for absent profiles from four to three. This is a
development comparison on overlapping games.

Adding 2,150 eligible games from nine [SC2ReSet tournaments](https://zenodo.org/records/14963356)
gave 4,975 player observations across 2,825 games. There were 112 observed
barcode appearances. Only **one** player qualified for the strict,
different-account test using [SC2Pulse public character links](https://sc2pulse.nephest.com/sc2/api/characters?proPlayerId=1,2,3,4).
The right profile ranked first. The matcher withheld a lead.

Another player used a barcode on a separate character of the same
Battle.net account. To test the product path, both genuine cases were
run as simulated first live encounters against the full 2,825-game
database. The service received an exact account handle and no personal
history or identity links. The single-game barcode ranked first among
169 same-race profiles. The five-game barcode ranked first among 175
and received a lead. In separate runs, removing the linked reference
characters and their games left 167 and 174 profiles respectively.
Neither run produced a lead. This checks matching against previous replays
once a character is available. It cannot measure live lookup success.

| Single-game challenge | First rank correct | Correct leads / issued | Leads with reference removed |
| --- | ---: | ---: | ---: |
| Local same-account replay | 122 / 128 | 25 / 25 | 3 / 128 |
| Different characters with public links, including masked names | 22 / 26 | 9 / 9 | 1 / 26 |
| Across tournaments using public links or exact unique roster names | 44 / 45 | 27 / 27 | 0 / 45 |

The chronological tournament test used 13–47 distinct candidate players.
Only 11 queries had public character links on both sides. Some results in
the different-character test may be unlinked event accounts. Exact
nickname matches are reported separately and never used to correct that
score. These tests overlap, and they cannot establish 95% reliability on
unknown ladder barcodes. An absent player and an unlinked alternate account
can be indistinguishable.

See the [audit instructions and complete results](../tools/identity/README.md)
and the [read-only database protocol](../tools/identity/database.md).
The latter can use approved identity links and cached SC2Pulse records on
an independent database snapshot. Track lead precision, coverage, rank
accuracy and leads with the player removed by sample depth. Keep a fresh
player-disjoint holdout for any subsequent calibration.

## Release checks

1. Release the API first. Confirm the two background fingerprint indexes
   finish and monitor cold scans, database timeouts, and warm latency on
   the actual corpus. The server must accept the additional fields before
   clients start sending them.
2. Release the web importer and desktop extractor. The existing v3 envelope
   has optional measurements. Older compatible signatures can contribute
   immediately with reduced evidence. Existing summaries cannot recover
   previously discarded events.
3. Run a full desktop **Re-sync** or reimport the original replay files
   through the browser to populate both sides and richer measurements.
   Check the evidence counts and the searched database scope in a dossier.
4. Validate on a new linked-player holdout before advertising an accuracy
   figure. The audit results here were obtained locally. No deployment or
   production database measurement is implied.
