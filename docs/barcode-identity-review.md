# Barcode fingerprint matching · December 2026

The signed-in opponent dossier and Live scouting card use
`behavior_match_v9`. The scorer compares an unresolved barcode to named
characters who played the same race. It can suggest a player, withhold a
lead when the evidence conflicts, or report insufficient information.
A suggestion never creates an account link.

What counts as a barcode, and the separate private card with what
SC2Pulse lists for its exact Battle.net character, are described in
[barcode-account-evidence.md](barcode-account-evidence.md).

## Replay name history

**Also seen on this character** lists readable replay names by the exact
character handle across contributors, races and both seats of eligible
1v1s. Each entry gives the distinct game count and first and last UTC
observations. They cannot establish the date of a rename or who played.
Copies that contradict one another for the same game are discarded.
Different names in different games are preserved, including observations
without a gameplay signature. Names on removed profiles are withheld.

**Names on linked characters** lists additional replay observations from
other characters linked by a cached Battle.net account, SC2Pulse player
profile or approved identity. A shared name alone cannot establish a link.
Partial reads are flagged. A known name never stops barcode comparison.
After ranking, the server checks the names of visible candidates and their
recorded aliases against the two lists. It ignores clan tags, case and
Unicode compatibility differences. These annotations cannot change scores,
ranks, confidence or the decision to withhold a lead.

A visible candidate that those link records tie to the barcode is marked
**Same account** or **Same player record**, an annotation like the names.
See [The link mark](barcode-account-evidence.md#the-link-mark).

## Possible aliases on named opponents

On a named opponent without a revealed or approved identity, choose
**Possible aliases**. **Also seen on this character** shows all
other readable names with distinct replay counts from that exact character.
Conflicting copies are discarded. Current and recorded names are excluded
from suggestions. **Compare replay evidence** opens the gameplay comparison.
It does not change the opponent's name or mark anyone as a smurf.

The named search uses the same two passes and 200 APM rule as barcode
matching. It applies an additional display filter after scoring the field.
Both control groups and actions need at least two opponent games and four
candidate games. At least one unit or building type must share the same
slot in two or more games per side. Minimum scores are 0.60 for the full
ranking, 0.80 for pattern match, 0.75 for groups and 0.85 for actions.
These are experimental similarity thresholds. Sparse or conflicting
evidence, incomplete mechanics, a short opening alone or an override from
assignment timing or a routine cannot qualify. The list starts with the
top result and stops at the first failure or a gap over 0.05 from the top.
If the winner fails, the comparison returns no suggestions. Other candidates
still count when assessing ambiguity.

The dossier requests `identity-candidates?aliases=1` only on demand. It
requires the caller's own opponent record and checks the full database.
The same mode is required to inspect archived group changes for a visible
candidate. Neither endpoint accepts live alias searches. No desktop update,
new replay upload or full library re-sync is required.

## Using the product

Open **Opponents**, select an unrevealed barcode and choose **Compare barcode
fingerprint**. Check how many profiles were searched, the sample counts and
the separation from the next candidate. **Compare evidence** expands the
game-level measurements behind a comparison. A pattern match is behavioral
similarity. The likelihood estimate allocates weight to an unknown player
as well as the candidates. Neither measure is a calibrated probability.

**Barcode routines** shows up to five habits selected from the barcode.
The same habits stay visible when switching candidates. An opening can
combine the first distinct assignments in minute one with the first
distinct camera saves in the same game. A group change shows the group’s
previous and next unit types. An archived replay can also verify the same
living unit was in several groups at once. Seeing three matching pairs at
different times cannot establish simultaneous membership in three groups.
The table shows games with that routine out of games with that measurement,
and the median completion time in matching games. Camera-only times use
the last listed slot's first save. Combined rows time the group steps.

In **Control-group layout**, filter by unit type, building or group number.
A type counts once per slot per game with reliable membership data. Each
time is the median of the first recorded assignments of that type to that
slot. Existing v3 summaries include the first assignment for each group,
up to 24 opening snapshots in the first minute, and type counts over the
first ten minutes. Counts without matching assignment times stay untimed.
Recalls supply no assignment times.

The [archive worker](barcode-backfill.md) automatically recovers full-game
changes from existing backups. Only a timeline matching its file digest,
character and race can enter the fingerprint. Truncated timelines stop
at the last recovered change. The service uses existing summaries while
the worker progresses. A replay with no usable signature still needs analysis.

For individual examples, **Check group changes** reads up to two recent eligible replay backups
per side, only for a current candidate in the dossier. It shows how a
group's unit types changed during play, including additions and steals.
It combines identical changes within a game, reports their first observed
times and stops after 96 changes per game. A quantity change alone does
not create a row. Missing backups, unreadable events and truncated games
can leave gaps. The API reads at most 2 MiB per file and runs one decoder
at a time per process. These examples never enter ranking, trigger a
re-sync or write replay records.

The owner's live card shows replay name history even when there is no
gameplay lead. It names a gameplay candidate only for an eligible lead. Live comparisons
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
- For v3 signatures with a recorded command count, the matcher ignores
  a player observation with fewer than ten commands and selection changes
  combined, no group events and no camera saves. This applies independently
  to each player. A replay remains in the library and can still supply name
  history. Camera motion alone cannot rescue an otherwise idle observation.
  When all measured games are this sparse, the matcher waits for more play.
- The first pass streams both player positions into a per-race index.
  Every usable distinct game contributes one normalized observation to
  its character. The first pass uses the full eligible history on both
  sides. Only readable profiles can supply a name. It compares
  group slots, early use, per-slot rhythm, bookmarks, camera updates,
  targeting and action sequences. Missing channels have their own sample
  counts. A background job stores compressed fingerprints for all three
  races. It updates the affected characters when replays change.
  The matcher checks the barcode’s entire history on both sides against
  the saved fingerprint before reusing it, including older games outside
  the recent sample. A new barcode game can affect the next search even
  while the job is still processing its other participant.
- Both player positions use indexed reads for each spelling of a race.
  MongoDB merges the results in character order. If it rejects the sort
  before the first row, the API merges the ordered streams itself. A failed
  partial scan cannot publish a new fingerprint. Both paths keep the same
  eligibility rules, full histories and scoring thresholds.
- The catalog writes changed profiles before publishing their references
  in a single version-checked update. Duplicate queue work can be acknowledged
  without rewriting the catalog. An unchanged verification sweep updates
  metadata only. Initial builds, repairs and large changes can still publish
  a full catalog. Check `fingerprint_catalog_ready` in the API logs for
  `published`, `verified` or `unchanged` by race. Repeated sort failures
  log `fingerprint_catalog_deferred` with the race and retry delay. They
  leave pending work queued and preserve the original expiry.
- Repeat searches can reuse gameplay scores only for the same race
  snapshot, barcode, source measurements and set of direct opponents.
  Recent reports, visibility, moderation, names, account links and the
  viewer's own evidence are checked again for every comparison.
- One race builds at a time. A search gives the catalog up to three
  seconds before showing preparation progress. Each poll joins the same
  work. When a request times out, the next race waits
  for the completed index to be picked up or for 65 seconds, whichever
  comes first. This prevents an immediate eviction under memory pressure.
  One HTTP comparison at a time can load detailed evidence. Concurrent
  requests receive a retry delay. The barcode page checks progress for
  about ten minutes while visible and online. Named alias checks remain
  manual. Failed and incomplete searches cannot issue a ranking.
- Before ranking, compare the median APM for each player on the same
  measurement source. Use only positive APM in v3 observations with at
  least 120 seconds of action tracking. SC2 APM and estimates from events
  are different clocks. If both have data for the same source and every
  shared source differs by at least 200 APM, exclude that profile before
  calculating rarity and selecting routines. Short or missing samples
  cannot cause this exclusion. The threshold is a scouting choice and
  does not prove that two accounts belong to different people.
- Every remaining same-race profile gets a gameplay rank before any cutoff.
  The closest 64 database profiles get additional reports using up to 24
  recent games per character. The caller's games enter the same index
  as all other contributions. Up to 20 recent personal games also supply
  target context. After ranking, only the finalists need a dossier lookup.
  Personal counts refer to the detailed sample. Compatible Pulse account,
  player and approved identity links give each linked group one place.
  The best full-history character supplies its own recent comparison,
  layout and rating context. An owned sibling can still supply the dossier link.
  Up to five candidates are shown. The API reports the initial database
  profile and observation counts separately from detailed comparisons.
  The same match can supply two different players' observations.
- Duplicate game IDs, replay hashes, or exact participant pairs with the
  same end time cannot count twice in a comparison. The same match cannot
  supply both the query and its competitor. A character that faced the
  barcode on any race is excluded, and so are the caller's own, within the
  limits under [The gameplay comparison](barcode-account-evidence.md#the-gameplay-comparison).
  A richer reprocessed copy can supply missing evidence. Pooled results exclude individual replay examples,
  notes, contributor identities and private dossier corrections.

## How the scorer decides

### Regional profiles

Two characters can share a name without a verified link. If the top two
profiles share a readable name across regions and the result is ambiguous,
the matcher compares their gameplay directly. It checks control-group timing,
action rhythm, opening assignments and a recurring layout with at least
three shared slots for one unit type and a second shared assignment.
Conflicting player identities or a recorded game against one another rule
out the suggestion. An unavailable head-to-head check also withholds it.

The comparison explains the gap between the two regional profiles and shows
how far behind the next differently named candidate is when available at
rank three. This comparison cannot merge accounts, add points, or turn an
ambiguous result into a Live lead.

### Mechanics first, then builds and play style

The first pass uses opening assignments and changes in group membership,
camera bookmarks and movement, targeting, action rhythm, APM, selections
per minute and screen jumps per minute. The database selects up to 64
characters for detailed comparison. The second pass compares only players whose original
ranking scores are within two points of each other on a 100-point scale.
It cannot bring back an excluded player.

- **Opening build** compares games against the same opposing race. In
  the first six minutes it uses up to 18 milestones, with at least four
  timed steps. The first and second Gateway are different steps. Timing
  contributes 65% and consecutive step pairs contribute 35%. A shared
  matchup's weight is the geometric mean of its two game counts.
- **Play style** compares how players divide their actions among commands,
  selections, camera moves and control groups. Compare minutes 2–5 and
  5–10 separately. Each shared phase needs 30 seconds and 30 actions per
  observation. Histograms of the four shares preserve game-to-game variation.
- **Command mix** compares the relative use of recorded abilities across
  games, with square-root weighting to limit repeated commands. Builds,
  phase shares and command mix require at least two minutes of action
  tracking. **Hotkey preset** compares recorded categories where available.
  Two custom presets may have entirely different physical bindings.

For each signal, subtract the mean among nearby players with that measurement.
The weights on a 100-point scale are 10 for play style, 2 for builds and
1 each for commands and presets. Cap the combined adjustment at one point
up or down. Missing, solitary or uniform measurements have no effect.
Short-opening searches skip this pass. A Live lead still requires separation
on the original mechanics and agreement with recent evidence. The displayed
similarities describe individual signals, not identity probabilities.

### Replay dates and ladder MMR

Version 9 uses replay context only to separate nearby barcode candidates.
It keeps the site-wide gameplay search, the 64 selected reports and the
named alias checks independent of ratings. Both replay positions count.
During the existing index scan, keep monthly medians of date and MMR
for deduplicated, active 1v1 ladder games with an explicit replay source
and a valid rating (500–9,999). Store only the monthly summaries in the
compressed profile. Current, estimated and unverified MMR supply no bonus.

For each UTC month of rated barcode games, compare the nearest candidate
month by median replay date in the same ladder region. Choose by date
before looking at ratings. Multiply two factors, each at most one.
Date similarity is one through 30 days and falls linearly to zero at
365 days. MMR similarity is one through 100 MMR and falls linearly to
zero at 500. Average the products weighted by the number of barcode games
in each month. A single rated barcode game gets half weight. This compares
the players in the same period even when both last played years ago.

Both gameplay rankings must be at least 50/100 and within two points
of a neighbor after the build and style adjustments. Add up to one point
per qualifying candidate, capped at 100. Missing dates, incomparable
regions and missing ratings give zero bonus. Short openings, distinctive
timing decisions and a unique winning routine keep their priority.
The API reports the bonus without other uploaders’ dates or ratings.
The recent pattern match, strength threshold, mechanics separation check
and model estimates use gameplay alone. **Compare evidence** shows the
bonus and the play style definition. **Hide evidence** hides these
details and the behavioral contrasts together.

### Timing across different control groups

Version 8 checks the whole same-race pool for an opening in which one
unit went into three different groups in rapid succession. The slot
numbers can change. The two gaps between assignments must each agree
within one normalized replay frame. The same games must also have
equal-length first-save orders with at least five identical camera slots
in the same positions and at most one difference.

The first qualifying sequence per game must occur in the first minute
and span at most 1.2 seconds. The upload must show three consecutive
single-unit sets. The archived changes and opening inputs must agree,
with the same unit present simultaneously in the first two groups at
step two and all three at step three. This requires verified archive
evidence. A count of recalls or three pairs collected at different times
cannot establish it. No physical key is inferred.

The matcher requires at least 100 measured profiles covering at least
half the pool. A qualifying example must recur in at least half of the
measured games on each side. Each matching profile counts once. Another
matching profile cancels priority. A unique result can take the last
of 64 detailed comparison slots and move to first place. It cannot
override a short-opening comparison or a competing routine promotion.
The original scores are preserved and Live withholds an automatic lead.

### Recurring routines

Version 7 also checks for a distinctive opening followed by later changes.
Each routine counts at most once per game. Among the barcode's recurring
habits, the report favors combinations observed in few measured same-race
profiles. Each eligible character has one vote even with thousands of games.
It considers up to four distinct opening assignments, the first four camera
bookmark slots saved and the first twelve distinct group changes per game.
It skips changes across unknown membership, clears or automatic removals.

Every eligible candidate can earn up to six points on the 100-point
full-history scale before shortlisting. A routine's strength combines
the geometric mean of its two game shares (with one extra game in each
denominator), its rarity among measured profiles, and the agreement of
its median times. Timing contributes up to one quarter of that strength.
The strongest routine alone adds at most two points. Further credit
requires a pair of routines from different measurements, with at least
one repeated in two games on either side. A group-and-camera observation
cannot earn pair credit again for the same opening or camera prefix.
Short opening comparisons skip this adjustment. A lead still needs a
clear winner when the routine points are removed.

One narrow rule can reorder the five highest-ranked profiles. After the
same two single-type opening assignments, two distinct group changes must
each be unique to the same profile among at least 100 measured references
covering at least half the pool. Both changes must occur together in at
least half the measured games on both sides and in at least two reference
games. The rule allows a switch and reversal as one routine. If two profiles
qualify, neither gets priority. A promoted candidate retains the original
score, is marked **Ranked first by routine** and blocks a live lead.

The base full-history score gives 60% weight to measured habits and 40% to
a learned comparison of input distributions. It checks unit and building
assignments by slot, first assignment times, opening sequences, later
changes, camera bookmarks, group use and action timing. A rare assignment
counts more when both players use it. Rarity is measured among same-race
profiles observed assigning that unit. Missing unit types do not count
as mismatches. Each game votes once for a type on a slot. Recalling a
group cannot establish membership. Input distribution weights were fitted
on 914 separate repeated-character queries and 2,039 reference profiles
outside the roster and barcode evaluation.

Each candidate's full-history score and the average score of up to three
recent individual games count equally. Both comparisons use the barcode's
entire usable history. A singleton contributes its own score once. A
public account link to the barcode cannot add points or eliminate a
different character. Names, opponent identities and outcomes have no
weight. Dates select the recent sample. The optional date and ladder MMR
tie-break applies only after gameplay ranking.

The separate recent pattern match uses nominal weights of 55% control
groups, 40% replay actions and 5% matchup-specific openings. It adjusts for available evidence,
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
| Pace | Whole-game APM and selections per minute compared on compatible clocks, plus action mix and input rates during the first 2, 2–5 and 5–10 minutes |
| Matchup | Classification and opening milestones from up to eight games per side facing the same race |

### How to read the five closest profiles

The distance between the top two scores measures separation. Two poor
matches can be as close to each other as two strong matches. The dossier
keeps up to five eligible candidates visible after a completed comparison.
The following checks apply to gameplay matches for barcodes.

- A close match needs at least 60/100 on the full ranking, 75% recent
  similarity, 65% control-group similarity and 80% action similarity.
  The result may still be a tie. Identifying a lead requires further checks.
- The matcher reports a likely missing account only if every full ranking
  score stays below 50/100, including before the play-style adjustment,
  and every detailed recent similarity is below 75%. A distinctive
  matching routine or assignment timing prevents this verdict.
- Both judgments require control-group and action measurements from at
  least two active barcode games and comparable reference evidence.
  Sparse measurements, short openings, conflicting promotions and the
  middle range leave the result inconclusive. A previous name recorded on
  the same character remains a separate result.
- A finalist that fails a live check (removed, hidden, without a readable
  name or no longer verifiable) is not a rival: it is not listed, does not
  count as compared and cannot prevent the missing-account verdict.

These thresholds are scouting heuristics. In a local development replay
check, 35 of 41 masked queries returned a linked profile first and 37
returned one in the first five. None triggered the missing-account label.
Only 19 queries had enough repeated gameplay for the omission check.
With linked references removed, the conservative rule detected five of
those 19. These examples were used in development and cannot establish
accuracy on unseen players.

### When a close comparison earns a lead

The recent comparison requires at least three reference samples for both control groups
and actions, with similarities of at least 0.72 and 0.82 respectively.
The minimum rank score is 0.79, rising to 0.82 for low-confidence samples.
Additional checks cover quality, conflicting habits, consistency and
search limits. A single barcode game can still supply a ranked list. A gap below
0.05 (0.07 for low confidence) is ambiguous. A credible rival within 0.03
on groups or 0.01 on actions, or beating the first player on either, also
blocks a lead. This check covers all ranked profiles, including those below
the visible five.

The recent comparison also applies the version 5 adjustment for first assignments,
slot and unit sequences, camera saves, timing and input rhythm. It computes
overlap of normalized patterns per game and discounts differences in
observed timing more heavily near the start. A single reference game
cannot establish a repeated setup. The adjustment leaves the displayed
pattern match unchanged. A lead requires the same winner before and after
the adjustment, and agreement with the full-history ranking.

If only one verified replay lasting 10–59 seconds is available, the
matcher can also compare the first 80 logical inputs. It preserves order,
allows extra inputs on either side and discounts differences in timing.
It scores both the reference opening and the part within the query's
duration. A close match in the spacing of camera updates can help when
at least 100 profiles have that measurement. Missing archive observations
receive no adjustment. The opening weight falls linearly toward zero at
one minute. These short-opening comparisons cannot issue a live lead.

**Screens per minute** counts consecutive positioned camera updates at
least 10 map units apart, divided by observed minutes in the first ten.
It estimates screen switches. Selections per minute is a separate
whole-game measure. A local check against independently decoded events
matched the position and jump counts for 224 player observations in 112
replays. Fourteen other files had unsupported protocol versions. This
checks event counts, not the player's visible viewport. **Queued command
share** is the median of per-game queued commands divided by all commands
including repeats, excluding retargets and skipping games with no commands.

## What replay data can establish

The comparison shows **Custom**, **Default**, **Grid (left side)** or
**US default** where the replay's startup options provide that category.
The category is shown separately and does not contribute points. Of 27,735
recognized player preset records in this test, 26,924 said only
`<custom>`. The protocol distinguishes command events, camera saves and
control group operations from optional trigger events. Only 12 of the
13,873 test files contained any key-pressed triggers, all from 2018–2019.
None contained a separate bindings file. This check does not establish
how a particular client renders its replay interface or handles Take Command.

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

### Version 9, replay context on close scores

The 13,873-file comparison was repeated with original replay dates, regions
and ladder ratings restored to anonymized accounts. The control reproduced
all 205 top-five scores before the adjustment. Giving one rated barcode game
full weight moved one correct first result to second. Halving the adjustment
for a single rated barcode observation restored that case. The final run
changed scores in nine searches and reordered two runners-up in one search.
First place held at 35/41 (85.4%) and the top five held at 37/41 (90.2%).
One nearly inactive query remained unranked. This development sample was
used to choose the rule. It shows no aggregate accuracy gain.

### Version 8, two-pass search at 200 APM

The local MongoDB test used 13,873 replays and the same 42 linked cases
for both versions. The separate-account run withheld readable games on
the barcode character, used different accounts for the reference and
graded with roster links after scoring. One nearly idle case supplied too
little activity for a ranking. The 25 never-named characters are a subset
of the 41 ranked cases. Public roster links may be disputed.

| Test | Mechanics first | Two passes first | Mechanics top five | Two passes top five |
| --- | ---: | ---: | ---: | ---: |
| Separate accounts | 33/41 | 35/41 (85.4%) | 37/41 | 37/41 (90.2%) |
| Never named in this library | 19/25 | 21/25 (84%) | 23/25 | 23/25 (92%) |
| Full library after 7 direct name results | 27/35 | 29/35 (82.9%) | 32/35 | 32/35 (91.4%) |
| Masked non-barcode accounts | 62/75 | 62/75 (82.7%) | 69/75 | 69/75 (92%) |
| Exact character after a name change | 61/133 | 61/133 (45.9%) | 113/133 | 113/133 (85%) |

The separate-account search screened 48,677 candidate comparisons, excluded
3,558 on pace and ranked 45,119. Across all 42 attempts it found 35 first
and 37 in the top five. Only three qualified for a Live lead. Two agreed
with the roster. The full-library search screened 43,439 comparisons and
ranked 40,375. It counted any linked character for the same player as a hit.
The seven direct results are actual names on a character, scored separately
from the gameplay ranking. Games can postdate the barcode replay.

With the same second pass, a 100 APM cutoff found 34/41 first and 36/41
top five. It eliminated a matching four-step Zerg opening with a 102.5
APM gap and an unrelated-looking Protoss reference with a 105 APM gap.
At 200 APM they ranked first and 996th respectively. Removing the cutoff
entirely also found 35 first and 37 top five. The masked controls still
lost one linked reference to the 200 APM cutoff.

In the 100 APM trials, comparing later action shares accounted for the
two first-place gains. Build order alone did not improve first-place
retrieval. A wider adjustment lost one first-place match in the 75 masked
controls. Restricting refinement to near ties preserved both gains and
removed that loss. The last two tests used anonymized gameplay with no
query replay shared with the references. The exact-character test requires
the very same character even when the player has other accounts. It
includes 15 characters from the 42-case sample. These retrospective
checks informed development. They cannot establish 95% reliability on
new players or on a different database.

### Version 8, median APM cutoff before the second pass

The current cutoff is **200 APM**, inclusive in both directions. A gap
of 199.9 still passes. The API returns the applied cutoff in `apmGapLimit`.
Earlier v8 responses without this field used 200. The cutoff requires
two minutes of tracked play. An active short game can still contribute
to the fingerprint. The previous-name check is independent of pace.

The same 13,873 local replays and 42 roster-linked cases were tested at
three cutoffs. Each cell counts the first linked character in the ranking.
Excluding a linked character does not remove a test case from the sample.

| APM gap | Full history, first | Full history, top five | Separate accounts, first | Separate accounts, top five |
| --- | ---: | ---: | ---: | ---: |
| 200 | 27/35 | 32/35 | 33/41 | 37/41 |
| 100 | 27/35 | 32/35 | 32/41 | 36/41 |
| 85 | 26/35 | 31/35 | 29/41 | 33/41 |

With full history, seven characters returned a previous name directly.
At 85 APM, the service ruled out 17,775 of 43,439 comparisons and ranked
25,664. Among the 25 characters with no readable name in the library,
18 ranked first and 22 reached the top five. One linked reference dropped
from first place when the threshold moved from 100 to 85. Its two games
had 344 and 365 APM against 261 on the barcode. All three games lasted
over 11 minutes. The stricter cutoff reduced retrieval on this sample.

The separate-account test withheld readable games on the same character
and restricted the reference accounts. It skipped one nearly idle case.
Public roster links are grading labels and can be disputed. These are
retrospective tests on the same players, not independent estimates.

### Version 8, assignment timing at the original 200 APM cutoff

The same 42-player local evaluation returned 41 rankings and one
insufficient-activity result. Among the 41, 33 ranked first (80.5%)
and 37 reached the top five (90.2%). Across all 42 attempts that is
78.6% first and 88.1% top five. The subset of 25 barcode characters with
no readable name in the collection ranked 19 first and 23 in the top five.
The local MongoDB service screened 48,677 profile comparisons across
those searches. The APM rule excluded 3,558 before detailed scoring and
left 45,119 for ranking. It ruled out an incorrect 201 APM suggestion
for a 401 APM barcode without changing the number of correct first or
top-five results. Two of three live suggestions were correct. Removing the
known player still yielded a lead in one of 41 trials.

The omitted player had one 61-second replay with five commands, one
selection change, no group events and no camera saves. The activity
check preserved every correct first and top-five result. An exploratory
one-minute cutoff instead lost a correct 11-second opening and kept the
idle game. Ignoring an observation does not turn it into a correct match.

The additional match was a previously inspected miss. Both replays
showed a single Probe assigned to three groups with gaps of four and
three frames. The groups differed and the last five camera slots agreed.
This case informed the rule, including the choice of signals. All 42
players have now been evaluated during development. Random identifiers
and grading after scoring prevent direct answer lookup but cannot
establish performance on new players. There is no verified 95% accuracy.

### Version 7, observed ladder barcodes

The local corpus contained 13,873 usable 1v1 replays. Independent public
SC2Pulse character links identified 42 players with a real barcode and a
readable character on a different account. One query per player used
all available games on one barcode. The scorer never saw the answer
key. The full-pool run screened the same race among 3,588 eligible
character/race profiles across races. Both sides of every query replay
were excluded from references. Each absent test removed the linked
player and their games before screening. This audit uses local gameplay
signatures, without the live site's personal history or account resolver.

| Full reference pool | v4 first | v5 first | v6 first | v7 first | v7 top five | Correct leads / issued | Leads with player removed |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Development | 19/31 | 21/31 | 25/31 | 26/31 | 27/31 | 1/1 | 0/31 |
| Previously evaluated holdout | 6/11 | 6/11 | 6/11 | 6/11 | 9/11 | 1/2 | 1/11 |
| Combined | 25/42 | 27/42 | 31/42 | 32/42 | 36/42 | 2/3 | 1/42 |

An end-to-end check loaded the same games into a temporary local MongoDB
and ran the live service with synthetic handles, no prior history for the
caller and no roster resolver. All 42 searches together scored 50,130
profiles, ranging from 1,121 to 1,262 per race-specific search. The service
reproduced the 32 first-place and 36 top-five results and all three lead
decisions. The offline evaluator makes its lead decision before using any
answer-key links to consolidate results. Otherwise two very similar
characters could appear to be a single uncontested lead.

Of these 42 queries, 25 used characters never observed under a readable
name in this collection. Of those, 18 ranked first and 22 ranked in the
top five. Two earned a lead and one was correct. This subset overlaps
the other rows. With the available summaries alone, v6 ranked 28/42
first. Including 26,814 recovered player timelines raised this to 30/42.
Short-opening timing added one more correct match, an 11-second game.
Only ten players had at least three barcode games. Using three games per
query gave six first-place matches and eight top-five matches.

The v7 change recovered one development case from third place. The two
changes were the addition and subsequent removal of a unit type, so the
evidence is correlated. This change had no effect on the 11 other players.
The combined first-place rate of 76.2% includes development players.
The 11 other players were evaluated on previous versions. No 95%
accuracy claim is supported. A fresh player-disjoint evaluation is
needed, including trials with the true player missing from the pool.

In a separate test, we hid the names of 75 other players' readable
characters. We excluded all 42 observed-barcode players from the query
set and required a readable reference on a different account. Among
3,436 character/race profiles, the correct player ranked first 61 times
and in the top five 68 times. The routine points improved first-place
matches from 59 to 61 on this exploratory test and had no effect on
the 42 observed barcode rankings. All 10 issued leads were correct when
the player was present. Two of 75 searches issued a lead after the
player was removed. This test measures masked names and cannot establish
the success rate on real barcodes.

### Earlier benchmarks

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

## Fingerprint storage and refresh

The API starts one background job after it begins serving requests.
The first pass builds each race from existing game analyses. A visitor
can join a build in progress. Later starts load the saved race snapshots
that fit the in-memory budget. Other races load on demand. Losing the
cache leaves the replay library intact.

- `fingerprint_profiles` holds one compressed record per character and
  race plus a versioned list of the records for each race. It contains
  gameplay summaries, monthly replay rating aggregates and change markers.
  It excludes display names, owner IDs, raw files and identity verdicts.
  Each race publishes in one step after its new records are written.
  The loader verifies the list and the checksum of every record before
  making the race available. An interrupted write leaves the preceding
  list usable. The next sweep cleans up abandoned records.
- `fingerprint_changes` combines repeat updates to each character and
  race. Uploads, reanalysis, visibility changes, restores, removals and
  archived assignment updates enqueue work. The worker waits for 20
  quiet seconds, then processes up to 64 characters of one race per
  turn, rotating among races. It waits ten seconds between successful
  turns. A new change during an update keeps its place in the queue.
  Large imports and long individual histories can take longer.
- A writer lease prevents competing jobs during deployments. About every
  12 minutes the worker checks the change markers for both replay seats
  to catch missed writes. A race older than 15 minutes without verification
  requires a fresh eligibility check. Compressed snapshots have a 64 MiB
  budget across races, allowing one large race up to 96 MiB. A race must
  fit in full.
- The worker also prepares a compact copy of the exact inputs to the
  population, routine and full-history comparisons. Unchanged profiles
  can reuse this copy after an upload. Its budget is 60 MiB or the
  balance of 112 MiB after compressed snapshots, whichever is smaller.
  These budgets cover cached data. The Node runtime, queries and temporary
  allocations use additional memory. No extra database collection or
  desktop reanalysis is needed.
- A short opening comparison, an oversized character or a profile that
  has yet to be prepared uses the full decoder. The same scorer compares
  every eligible character in either case. The server still checks the
  latest sample, moderation, ownership and links before returning results.
  The first search following an eviction or restart may take longer.
- A direct Identity link and an explicit barcode selection can begin the
  authorized comparison while the dossier loads. The panel shares that
  request and checks the selected character and current revision before
  showing results. Named alias searches still require an explicit click.
  Other dossier panels load independently. If the browser disconnects,
  only an identical request from the same user for that character, mode
  and result limit can rejoin pending work. This excludes live games.
- Each search prepares the target's recent gameplay once. For comparisons
  that already suppress replay examples, a process can also reuse up to
  256 intermediate pair scores within a 4 MiB serialized data budget.
  Reuse requires identical ordered scoring inputs from freshly selected
  games. Names, context, eligibility and the final ranking are checked
  again for each request.
- For completed comparisons, inspect `opponent_fingerprint_timing` for
  server-side `totalMs` and individual stages. Some stages overlap.
  `community.screenMs` measures ranking and `community.sampleMs` includes
  moderation and reading the latest eligible games. When `reused` is 1,
  the full-history screen was available from memory. Otherwise `compiled`
  and `decoded` count prepared profiles and profiles read through the
  full decoder, respectively. Browser startup,
  authentication middleware, transport and rendering are outside this timer.
- Monitor `fingerprint_catalog_ready` for counts and duration and
  `fingerprint_catalog_deferred` or `fingerprint_restore_deferred` for
  failures. Check Atlas storage before the initial population. Allow
  room for new records alongside the previous generation. Set
  `SC2TOOLS_FINGERPRINT_CATALOG_DISABLED=1` and restart the API to use
  the on-demand search without background writes. After a change to
  eligibility, stored fields or scoring inputs, bump the storage namespace
  and codec version together. Retire obsolete namespaces only once all
  processes using them have stopped.

## Release checks

1. Deploy the API and web app. Existing v3 signatures work without an
   Agent release, a database rewrite or a library re-sync.
2. Check database coverage and sample counts in a dossier. Monitor cold
   scans, database timeouts and warm latency on the actual corpus.
3. Check one candidate with and without replay backups. Ordinary searches
   must never fetch replay objects. Older summaries may have fewer measurements.
4. Validate on a new linked-player holdout before advertising an accuracy
   figure. The audit results here were obtained locally. No deployment or
   production database measurement is implied.
