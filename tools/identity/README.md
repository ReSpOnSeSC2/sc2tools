# Replay fingerprint audits

The local replay audit runs the agent extractor, API validation, storage sanitizer,
ranking and lead assessment on local `.SC2Replay` files. It makes no uploads.
Keep the replay corpus and generated reports private. They contain behavioral
summaries and hashed account labels.

See the [database export](database.md) for a read-only audit of verified links across contributors and the [public roster audit](roster.md) for character mappings. These commands are offline evaluation tools. The application never loads their output.

## Run from the repository root

```powershell
& .venv/Scripts/python.exe tools/identity/extract_corpus.py calibration-replays --limit 1000 --output output/identity-corpus.json
node tools/identity/evaluate_corpus.cjs output/identity-corpus.json output/identity-one.json
node tools/identity/evaluate_corpus.cjs output/identity-corpus.json output/identity-three.json --target-games 3
node tools/identity/evaluate_corpus.cjs output/identity-corpus.json output/identity-three-temporal.json --target-games 3 --as-of-query
node tools/identity/evaluate_database.cjs output/identity-corpus.json
node --test tools/identity/evaluate_corpus.test.cjs
```

For the full barcode audit use the following commands with a private
roster snapshot and new output paths. This mode streams all eligible games
from both positions, including short replays. It ignores sampling limits.
The commands do not upload files or change any desktop sync state.

```powershell
& .venv/Scripts/python.exe tools/identity/extract_corpus.py calibration-replays --full-library --timelines --output output/games.json --index output/observations.json
node tools/identity/link_public_roster.cjs roster.json output/games.json output/observations.json output/linked
node tools/identity/evaluate_aliases.cjs output/linked/corpus.json output/linked/manifest.json --split all --full-pool --target-games available
node tools/identity/evaluate_observed_database.cjs roster.json output/games.json output/observations.json
```

For the default sample use `--limit 60`. Metadata scanning defaults to
5,000 files and supports `--max-files` up to 20,000. Only selected files
receive full event parsing. Extraction excludes nonhuman or non-1v1 games,
resumed games, games shorter than two minutes, missing account or race
metadata, duplicate files and matching account pairs at the same timestamp.
The extraction counters record exclusions and parse failures. The two-minute
cutoff preserves the earlier audit cohort. Production matching also accepts
short games with usable inputs.

The extractor removes the most common account if it occurs in at least
half the eligible metadata rows and at least three replays. It prioritizes
repeated accounts to make a holdout possible. Account handles become SHA-256
labels. Neither the handles nor labels enter the feature scorer. Re-extract
source replays to audit new fields. Existing v3 files can lack newer optional
pace, targeting, camera-jump and timing evidence. The report's `signalRows`
counts show which measurements were recorded, including observed zero counts.
For example, `camera` counts measured replays and `bookmarksSaved` counts
those with at least one observed save.

## How the holdout works

Each query uses the newest N games of an account playing a single race, with
at least one earlier game required. `--target-games` accepts 1 through 20
and defaults to one. All held-out hashes are removed from every profile,
including the other perspective of the same replay. The evaluator excludes
queries left without an independent reference and reports their count.
It collapses identical duplicate rows and rejects conflicting perspectives,
inconsistent timestamps and possible duplicate matches across files.

Each same-race profile contributes all available reference replays to the
first pass, then up to 24 recent games to detailed scoring. Build scoring
uses the latest target matchup. The default split retains all available
distractors for comparability with previous audits. Add `--as-of-query` to
restrict every reference profile to games strictly before the newest target
replay. This models which opponents could have been in the history at that
time. The pool can be much smaller for early queries. Separate runs can
share accounts and replays. Do not combine them as independent samples.

## Read the results

The evaluator prints aggregate JSON. Supply a report path for per-query
details including the true account's component scores and the best profile,
rank score, runner-up gap and lead assessment in each search. Production
ranking and the production display threshold apply. Anonymous labels break
exact ties in place of display names. The audit uses the full same-race pool
and does not simulate linked profiles, database search caps or truncation.

- **Top-1 and top-5** count retrieval of the same known account. A correct
  first rank still counts when the matcher declines to call a lead.
- **Screen recall** evaluates the compact first pass separately with every
  eligible reference game. The report shows the fraction whose
  true profile survives a shortlist of 1, 10 or 64 and how many pools have
  more than 64 comparable profiles. A missing vector counts as a miss.
  The full ranking metrics use the entire pool, including accounts with
  a single reference replay. This measures retrieval independently of
  shortlisting. The local corpus does not model combining both perspectives
  of uploads across many users, so database-wide end-to-end accuracy remains
  unmeasured here.
- **Lead coverage** is the fraction of evaluated queries that produced a lead
  with the true profile present. **Lead precision** counts correct top-ranked
  profiles among those leads. An empty denominator gives `null`.
- **Unknown lead rate** removes the true profile, then reassesses the remaining
  candidates. It counts leads among queries with at least one other same-race
  profile. A search with no scores above the display threshold is an abstention.
  This challenges how often the product would offer a lead if the account were
  absent. Two accounts can belong to the same person.
- **By race** and **by reference games** separate sparse and deeper histories.
  Check these counts and `informativeQueries` before interpreting retrieval in
  a small pool.

The evaluator exits nonzero on invalid metadata, any signature that fails HTTP
validation or lossless storage, or a split with no independent queries.
A local development corpus cannot establish alternate-account identity,
population accuracy or calibrated probabilities. A disjoint holdout prevents
replay reuse within the run. An independent corpus would still be required
to validate changes informed by these results.

## Exercise the database search

`evaluate_database.cjs` runs the same single-replay holdout through
`OpponentIdentityMatcherService.findCandidates` and a temporary loopback
MongoDB instance. It requires the API's test dependencies and a cached
MongoDB test binary. Runtime downloads are disabled. The script accepts
only a corpus path and never reads a production database URI.

Each test caller owns one barcode dossier and has no named opponents.
Reference accounts receive stable pseudonymous character handles, shared
across their races. Each held-out query gets a separate barcode handle.
Alternating references in replay-hash order puts roughly half the signatures
in the uploader fields and half in the opponent fields. The original
timestamps, matchup, duration and behavior remain intact. The script
remaps file hashes and prints aggregates only. It checks that every query
searched the expected same-race pool, every candidate came from that pool
and the response omitted private record fields and uploader markers.

Sequential timings include the initial index build per race and subsequent
cached lookups. They exclude fixture setup, HTTP transport and shutdown.
Real production volumes, cross-user replay duplication and external
account linking can change both timing and ranking.

## Development results for behavior_match_v4

The December 2026 local audit scanned 734 files and retained 675 opponent
perspectives. Six games were nonhuman or outside 1v1, one was resumed and
52 were too short. All 675 passed both validations. The sample contains
271 account/race profiles. All faced the same local Protoss player.

The table compares two extractions of the same games using the same current
scorer. Both use the v3 storage format. The original extraction lacked the
optional pace, targeting, camera jump and action sequence fields, and had
no positive-time build milestones. All 675 refreshed signatures included
those fields and timed milestones. The camera recorded bookmark saves in
443 of them.

| Extraction | Target games | Queries | Top 1 | Leads with account present | Leads with account removed |
| --- | ---: | ---: | ---: | ---: | ---: |
| Refreshed | 1 | 128 | 122 | 25 | 3 |
| Refreshed | 3 | 52 | 48 | 17 | 2 |
| Refreshed | 5 | 24 | 24 | 11 | 2 |
| Original | 1 | 128 | 120 | 23 | 5 |
| Original | 3 | 52 | 49 | 16 | 3 |
| Original | 5 | 24 | 24 | 9 | 3 |

Restricting references to earlier games with `--as-of-query` gave these results.

| Extraction | Target games | Queries | Top 1 | Leads with account present | Leads with account removed |
| --- | ---: | ---: | ---: | ---: | ---: |
| Refreshed | 1 | 128 | 122 | 30 | 3 |
| Refreshed | 3 | 52 | 50 | 19 | 1 |
| Refreshed | 5 | 24 | 24 | 12 | 0 |
| Original | 1 | 128 | 122 | 30 | 5 |
| Original | 3 | 52 | 50 | 19 | 2 |
| Original | 5 | 24 | 24 | 10 | 0 |

In every run the correct account survived the 64-profile screen and ranked
in the top five of the independent full search. Every lead in a search
that contained the correct account ranked it first. The removal tests
show why this cannot predict precision when the account may be absent.
All default pools had more than 64 profiles. In the temporal runs only
53, 26 and 13 pools respectively exceeded that threshold.

The database audit used the 128 refreshed single-game queries and 547
reference observations, with 274 on the uploader side and 273 on the
opponent side. The service ranked the expected profile first 122 times
and in the top five all 128 times. It returned 25 leads, all correct with
the reference present. No searches failed the scope, pool or privacy checks.
One local run took 60.3 ms per query at the median and 85.3 ms at the 95th
percentile. The database run always includes the expected account.
The removal column above measures the separate absent-account challenge.

To reproduce, run the commands above with target depths 1, 3 and 5 with
and without `--as-of-query`. The comparison needs the original private
`output/barcode-v3-production-corpus.json` snapshot. The refreshed audit
used `output/identity-pace-flow-corpus.json`. Neither file is shipped.

## Blind cross-account evaluation

Use `evaluate_aliases.cjs` when an independent source has established
which distinct accounts belong to the same player. Keep both inputs private.
No account names, raw handles, replay hashes, alias links or individual
rankings appear in the aggregate report.

```powershell
node tools/identity/evaluate_aliases.cjs output/players.json output/links.json --split development
node tools/identity/evaluate_aliases.cjs output/players.json output/links.json output/alias-holdout.json --split holdout --target-games 1
node tools/identity/evaluate_aliases.cjs output/players.json output/links.json --split all
node tools/identity/evaluate_aliases.cjs output/players.json output/links.json --split all --full-pool --target-games available
node --test tools/identity/evaluate_aliases.test.cjs
```

Use the existing corpus row format with `source` set to `real_sc2_replays`,
`public_sc2_replays` or `database_signatures`. Include both perspectives
when available, with the same canonical `replayHash` and Unix timestamp.
Short games down to one second are accepted. The optional boolean
`row.barcode` identifies accounts whose displayed names are unreadable.
Any true flag excludes that account across races from named references.
Supply flags for unlinked barcodes because hashed labels alone cannot
identify them. Unmarked, unlinked accounts serve as competing profiles.

The manifest is a JSON object containing a `links` array. Each item has
four fields.

| Field | Value |
| --- | --- |
| `barcode` | Lowercase SHA-256 hex account label matching a barcode in the corpus |
| `known` | Lowercase SHA-256 hex label of a different, readable account |
| `player` | Stable lowercase SHA-256 hex group identifier shared by all accounts of this player |
| `source` | One of `reviewed`, `pulse_pro` or `pulse_account` |

Repeat a group identifier across as many confirmed account pairs as needed.
An account cannot belong to two groups or serve as both the barcode and a
known reference. Do not construct links from the scores being evaluated.

The split assigns entire player groups by a stable hash, approximately 80%
to development and 20% to holdout. Unlinked opponents are partitioned by
account. Each replay stays in one split. If a replay spans two splits,
the barcode query takes priority, then a linked account, then a stable
account order. All barcode query hashes are excluded from references.
Each player contributes one query from their most recent eligible barcode
account and race. The evaluator requires a known profile of that race
and the requested target depth on one account. `--target-games` defaults
to one and accepts 1 through 20. Use `available` to include the entire
usable history on the same barcode without excluding shorter histories.
Pass `--timelines` to `extract_corpus.py` for full-game control group
changes. Without that option the evaluator can still use saved assignments.

After freezing the scoring rules, `--full-pool` challenges each query
against eligible references from both splits. The query groups remain
separate. A query replay and all copies of it stay out of both reference
pools. Profiles are shared across splits in this mode, so use the default
player-disjoint mode for development. Compare first place, top five,
lead precision and coverage, and leads with the correct player removed.

The screen and scorer receive only replay behavior, matchup, timing and
opaque game IDs. The evaluator scores each eligible same-race profile
independently with the entire barcode fingerprint. It adds recent-game
reports for up to 64 profiles. It makes the lead decision before looking up
the answer or consolidating repeated players for the rank statistics.
The absent-player challenge removes every account in the true group and
every other perspective on their games before rerunning the screen.

The default split is `holdout`. Use development for tuning and reserve
holdout until the scoring choices are fixed. `--split all` exposes both
sets of results separately. Each metric reports a count, denominator,
rate and 95% Wilson interval. Empty denominators produce null estimates.
Known lead precision uses issued leads as its denominator. Known wrong-lead
rate uses all evaluated players. Unknown lead rate uses players with at
least one comparable profile after removal. Check the skipped counts,
`informativeQueries` and `evaluatedBySource` before drawing conclusions.
One player may have multiple sources. Intervals describe sampling uncertainty
and cannot account for missing links, incorrect labels or selection bias.

### Fitting input timing weights

Run `node tools/identity/train_rhythm.cjs roster.json observations.jsonl`
locally with the public roster and one JSON array of player observations per
replay line. The trainer excludes roster characters, barcode characters and
shared files. It learns channel weights from repeated observations of other
characters. It prints aggregate parameters for review. Freeze parameters
before evaluating separate players. Keep raw files and link manifests out of
source control. See the [evaluation report](../../docs/barcode-identity-review.md).

### Verifying the live matcher on the same games

With the local MongoDB test binary cached, run
`node tools/identity/evaluate_observed_database.cjs roster.json games.json observations.json`.
The third file is the replay-time index from `extract_corpus.py --index`.
Optional tournament packs can follow the index. The tool starts a local
temporary database, uses synthetic names and handles, and exercises the
live matchup with no personal history or link resolver. Each query uses
the latest race with a known reference. Full timelines are checked against
their file and perspective. The report includes the number of same-race
comparisons, the number of queries with a timeline and cold index retries.

The optional report path must be new. The command exits nonzero if validation
fails or no selected split has an eligible query. The protocol tests use
constructed fixtures and provide no estimate of actual alias accuracy.

## Tournament and mixed-corpus checks

Extract each tournament separately. Use the same [roster snapshot and local
corpus/index pair](roster.md) throughout. For example, run these commands
with one folder per tournament under `events` and an empty output folder.

```powershell
$packs = foreach ($folder in Get-ChildItem events -Directory) {
    $out = Join-Path ../private-roster-audit ($folder.Name + '.json')
    & .venv/Scripts/python.exe tools/identity/extract_corpus.py $folder.FullName --public-tournament --limit 1000 --output $out | Out-Host
    if ($LASTEXITCODE) { throw 'Event extraction failed' }
    $out
}
$roster = '../private-roster-audit/roster.json'
$games = '../private-roster-audit/games.json'
$observations = '../private-roster-audit/observations.json'
node tools/identity/evaluate_events.cjs --roster $roster @packs
node tools/identity/evaluate_public.cjs $roster $games $observations @packs --split all
node tools/identity/evaluate_public.cjs $roster $games $observations @packs --split all --allow-same-account
node tools/identity/evaluate_observed_database.cjs $roster $games $observations @packs --allow-same-account
node tools/identity/evaluate_public.cjs $roster $games $observations @packs --split all --mask-named
```

The December 2026 evaluation used nine [SC2ReSet packs](https://zenodo.org/records/14963356)
from HomeStory Cup XXII, XXIV, XXV and XXVI, IEM Katowice 2023 and 2024,
ESL SC2 Masters Winter Finals 2023 and Spring Finals 2024, and EWC 2024.
Of 2,169 files, 2,150 eligible games yielded 4,300 player perspectives.
The mixed cohort adds the 675 local opponents for 4,975 observations.
The public snapshot mapped 5,206 characters to 1,161 pro IDs.

- **Observed barcode on a different account.** 112 perspectives had barcode
  names. Only one player qualified with a separate, readable account in the
  same race connected by a public pro ID. The correct player ranked first.
  The evidence did not justify issuing a lead. The holdout had no such player.
- **Genuine barcodes on separate characters.** Allowing a different character
  on the same Battle.net account added one other player. The two players had
  one and five barcode games respectively. Both ranked first in the blind
  single-game test. Only the same-account case received a lead. Removing
  the correct profiles yielded zero leads in these two searches.
- **Live first meeting simulation.** `evaluate_observed_database.cjs` uses
  all 2,825 games in a temporary local MongoDB with both player perspectives
  where available. It passes an active-game fixture with an exact handle to
  the product service, with no personal history, public links or real names.
  The one-game case ranked first among 169 same-race profiles and the
  five-game case ranked first among 175. Only the latter received a lead.
  This test uses all available reference dates. It measures the service's
  matching behavior after account lookup and does not assess how often the
  desktop app can resolve a live barcode.
- **Masked characters.** Allowing same-account characters and hiding names
  yielded 26 eligible one-game queries after partitioning. First rank was
  correct for 13/16 development players and 9/10 holdout players. The correct
  character was in the top five every time. All nine issued leads were correct
  with the player present. The removal test produced one lead in 26 trials.
  For all four misses and that removal lead, the first result was an unlinked
  tournament handle with the expected player's exact roster nickname. The
  `unverifiedEventNames` counts record this after ranking. Scores and
  correctness still use only independently linked handles.
- **Chronological tournament proxy.** The event-only test hides nicknames,
  keeps accounts separate when scoring and requires a different handle from
  an earlier event. It uses public pro links or an exact, unique roster name
  for the answer key. It consolidates duplicate players after ranking. A
  tournament nickname is weaker evidence than a verified cross-account link.
  The same players can occur at multiple depths or in the mixed cohort.

| Target games | Players | First rank correct | Correct leads / issued | Leads after removal |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 45 | 44 | 27 / 27 | 0 / 45 |
| 3 | 45 | 44 | 39 / 39 | 1 / 45 |
| 5 | 43 | 42 | 38 / 38 | 1 / 43 |

Only 11 of the 45 single-game tournament queries had public handle links
on both sides. The 95% Wilson interval for 44/45 is 88.4%–99.6%. These
overlapping experiments cannot establish 95% accuracy for real barcodes.
Use an independent [database snapshot](database.md) and report the number
of verified players, first-rank accuracy, lead precision, lead coverage
and absent-player lead rate separately.
