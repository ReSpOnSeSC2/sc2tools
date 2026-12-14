# Check barcode matches against the public SC2Pulse roster

This audit asks whether the matcher can retrieve a named character on a different account belonging to the same player. SC2Pulse supplies independent player links. Each replay supplies its own barcode status, so a later name change cannot relabel an old game.

## Keep the evidence private

Run from the repository root with Python 3.10+, curl, the desktop replay dependencies and the API's Node dependencies installed. Use a fresh private directory outside the repository. The roster contains public ladder handles, and the joined files contain pseudonymous gameplay records. Anyone who knows a handle can compute its digest. Keep these files local and share only aggregate evaluation results.

### 1. Save one public snapshot

```powershell
New-Item -ItemType Directory -Path ../private-roster-audit
python tools/identity/fetch_public_roster.py --output ../private-roster-audit/roster.json
```

Only the fetcher accesses the network. It reads [SC2Pulse's public player list](https://sc2pulse.nephest.com/sc2/api/revealed/players) and requests [ladder characters by public pro ID](https://sc2pulse.nephest.com/sc2/api/characters?proPlayerId=1,2,3,4). Each batch uses at most 50 IDs. The fetcher divides large batches when they hit the 500-character limit and backs off on rate limits and transient failures. It reads no replay files and sends no local labels.

The output is a JSON array. Each object has three fields.

| Field | Evidence |
| --- | --- |
| `toonHandle` | Region code, `S2`, realm and Battle.net character number, joined with hyphens |
| `proId` | Public SC2Pulse player ID, checked against both the requested batch and the nested player record |
| `accountHash` | SHA-256 of the decimal SC2Pulse account ID, after checking the character's account reference |

The fetcher omits hidden accounts, incomplete assignments, ambiguous characters and accounts assigned to multiple players. It prints aggregate counts and the snapshot's SHA-256 digest. A failed request stops the run before writing a snapshot. Use a new output path and retain the original snapshot, digest, collection date and code revision for reproducibility. [SC2Pulse editors maintain the links](https://sc2pulse.nephest.com/sc2/about). A link may change, be mistaken or describe an account that several people have used.

### 2. Extract the replay corpus and matching observations

Replace `calibration-replays` with the local replay folder. The extractor's [selection rules](README.md#run-from-the-repository-root) apply.

```powershell
& .venv/Scripts/python.exe tools/identity/extract_corpus.py calibration-replays --limit 1000 --output ../private-roster-audit/games.json --index ../private-roster-audit/observations.json
```

Use the index from that exact run. Its `inCorpus` observations pair a hashed character label with a replay hash, race, timestamp and the observed `isBarcode` flag. Each included perspective must have one matching observation. Conflicting fields, extra included observations and invalid signatures stop the join.

### 3. Run the observed barcode test offline

```powershell
node tools/identity/link_public_roster.cjs ../private-roster-audit/roster.json ../private-roster-audit/games.json ../private-roster-audit/observations.json ../private-roster-audit/observed
node tools/identity/evaluate_aliases.cjs ../private-roster-audit/observed/corpus.json ../private-roster-audit/observed/manifest.json ../private-roster-audit/observed/report.json --split all
```

The join hashes each public handle locally. It selects one eligible barcode character per player, preferring the most recent barcode observation. A readable reference needs the same public pro ID, a distinct account hash and at least one overlapping race for the player to qualify. Only barcode games contribute to a renamed query character. A character that ever used a barcode in this sample cannot serve as a named reference.

The join creates a new directory with `corpus.json` and `manifest.json`. The manifest marks this experiment as `observed_barcode_distinct_accounts`. The scorer receives behavioral signatures and game context. The evaluator uses pseudonymous links for partitioning and checking the answer. It also repeats the search with the linked identity removed.

Add `--allow-same-account` to the roster join with a new output directory
to test observed barcodes against any separate character, including one on
the same Battle.net account. This broader test still requires a real barcode
in the query replays and is labeled `observed_barcode_distinct_characters`.

### 4. Optionally run a masked-character comparison

```powershell
node tools/identity/link_public_roster.cjs ../private-roster-audit/roster.json ../private-roster-audit/games.json ../private-roster-audit/observations.json ../private-roster-audit/masked --mask-named
node tools/identity/evaluate_aliases.cjs ../private-roster-audit/masked/corpus.json ../private-roster-audit/masked/manifest.json ../private-roster-audit/masked/report.json --split all
```

This broader `masked_character_challenge` allows different characters on one account. It prefers an observed barcode when available. Otherwise it masks the eligible readable character with the fewest games. The original replay flags stay unchanged. `pulse_account` marks a shared account, while `pulse_pro` marks different accounts sharing the public player ID. The join prints separate observed and simulated query counts.

Report the experiments separately because they can include the same people and games. Keep each report beside its manifest to preserve the experiment label. A top-ranked character can fall short of the evidence needed for a lead. Check the query counts, lead coverage, wrong leads and absent-player results in each split. An empty split provides no estimate. The evaluator allows later reference games and measures retrospective retrieval. Run `--split development` while tuning, then use the holdout only after fixing the settings. See the [evaluation protocol](README.md#blind-cross-account-evaluation) for details.

## Verify without network access

```powershell
python -B -m unittest tools.identity.test_fetch_public_roster
node --test tools/identity/link_public_roster.test.cjs tools/identity/evaluate_aliases.test.cjs
```
