# Auditing real barcode links

Use this audit to test a hidden character against a separate named character linked by independently recorded evidence. A rename on one Battle.net character cannot establish that two accounts belong to the same person.

## Run privately

Use a consistent database snapshot when possible. Provide `MONGODB_URI` via the environment with read access to `games`, `player_identities`, `pulse_accounts`, `pulse_character_links` and `community_reports`. Set `MONGODB_DB` to select the database. Its default is the API default `sc2tools_saas`. The command reads process environment variables directly and never loads a dotenv file.

Choose a fresh directory under an existing, access-controlled parent outside the repository. The files contain sensitive, pseudonymous gameplay records. Anyone with a list of possible toon handles can recompute the hashes. Keep both files private and share only aggregate results.

```sh
node tools/identity/extract_database.cjs --output ../private-alias-audit
node tools/identity/evaluate_aliases.cjs ../private-alias-audit/corpus.json ../private-alias-audit/links.json --split development
```

Lock the scoring settings before running the holdout. Avoid tuning on holdout results.

```sh
node tools/identity/evaluate_aliases.cjs ../private-alias-audit/corpus.json ../private-alias-audit/links.json --split holdout
```

For the full search after freezing the model, add `--full-pool --target-games available`. This compares all usable games on each selected barcode against eligible same-race references from both splits. Keep results from this larger reference pool separate from the player-disjoint test.

The extractor uses MongoDB read cursors without the API startup routines. It creates no indexes, fetches no external identity records, and prints only counts. It writes a temporary file of validated perspectives in the output directory and removes it when the scan finishes. Reserve disk space for staging and the completed export. An interrupted run may leave an incomplete directory. Discard it and use a new directory on retry.

## What counts as evidence

- `corpus.json` includes both observed sides when available. It retains the full validated gameplay signature, including game tokens such as unit and ability names, race, matchup, duration, replay-end timestamp and barcode status. It omits player names, account handles, uploader IDs, raw replay IDs, file hashes, paths, notes and links. A profile's latest unambiguous recorded name determines its barcode status. Only observations with the matching role are retained, so a rename cannot turn earlier named games into barcode examples. Missing names cannot establish a named reference.
- The scan includes available v1, v2 and v3 signatures from eligible 1v1 games of positive duration. It skips excluded, deleted, resumed and invalid games. It honors the latest resolved removal decision for a character. Exact participant handles and races must be available. The CLI imposes no sample cap. Cursors stream the data while memory holds the identity and duplicate indexes.
- A SHA-256 digest of the timestamp and ordered pair of participants is the shared replay key. Repeated uploads contribute one copy per perspective, preferring a verified full-game timeline and then signature version and coverage. Conflicting file hashes across matches, races, durations and simultaneous appearances in different games disqualify affected matches.
- A timeline must match the archived replay digest, character and race. It exports only duration, truncation status and observed changes by time, slot, action and unit type. Missing or invalid timelines leave valid signatures available. The `timelines` count measures exported player perspectives with verified changes.
- `links.json` records direct evidence only. An active approved identity link takes priority, followed by a shared Battle.net account ID and then a shared SC2Pulse pro ID. Indirectly related characters without a direct link are removed from the comparison to avoid leaving the same player in the background. Cached character IDs bridge exact handles when the caches agree. The extractor rejects contradictory assignments and links between players who played against each other. It never uses name similarity, model predictions, notes or pending submissions as labels.

The sources differ in strength. Human reviews can be wrong or influenced by earlier guesses. A shared account can also have more than one operator. Inspect the source counts, player counts, coverage and uncertainty intervals when reporting results. An empty link file or a fold with zero usable queries provides no accuracy estimate.

## Local integration tests

With the API dependencies installed and a cached MongoDB test binary, run `node --test tools/identity/extract_database.test.cjs`. The tests create synthetic records on a temporary loopback server. They monitor the extractor's database commands, exercise both uploader perspectives, and check the exported files against the alias evaluator.
