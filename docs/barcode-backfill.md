# Replay archive enrichment

The API can recover control-group changes from existing StarCraft II replay backups. The job starts automatically when `REPLAY_FILES_STORE=r2` is configured and the API is running. It needs the same Python replay decoder as the manual backup check. It never requests a desktop scan, creates a backup, or modifies the original play signatures.

## Administrator settings

Set these environment variables consistently on all API replicas, then restart the API.

| Variable | Default | Effect |
| --- | --- | --- |
| `SC2TOOLS_GROUP_LAYOUT_BACKFILL_DISABLED` | unset | Set to `1` to stop automatic processing. Existing results and manual checks remain available. |
| `SC2TOOLS_GROUP_LAYOUT_DAILY_LIMIT` | `2400` | Shared limit of 1–5,000 attempted archive jobs per UTC day. The job reserves a slot before reading a backup, so failures and cache hits count too. |
| `SC2TOOLS_GROUP_LAYOUT_INTERVAL_SECONDS` | `15` | Minimum delay of 5–600 seconds between completed steps. A step handles at most one backup or skips a page of completed records. |

Values outside the numeric ranges are clamped. Invalid numbers use the defaults. Lower the daily limit to control total work, or increase the interval to spread that work out. A library of 14,507 eligible, uncached backups alone would need at least seven daily allowances at the default limit. The allowance is shared across the database.

## Progress and load

The first step runs one minute after startup. A MongoDB lease permits one worker across replicas. The existing `replay_file_stored_at` index supplies pages of at most 32 rows, newest backup first. The worker records its position, next run time and daily budget in one `jobLocks` checkpoint with key `archiveGroupLayout:v1:cursor`. Restarts resume that pass. After reaching the end, it waits six hours and begins another pass for new, replaced or previously unavailable backups.

The worker yields while the local sync planner is busy or the selected owner has a live sync lease. It never consumes a user’s manual sync allowance. It skips completed perspectives, rejects removed or ineligible contributions, and rechecks the record and moderation decisions before saving. Failed reads leave no game changes. A later pass can retry them.

Each job reads at most 2 MiB from one private backup. The reader verifies its size and SHA-256 before one Python invocation for the missing player positions. The object read has a three-second deadline and the parser has five seconds. The parser verifies a human 1v1, the exact requested characters and played races, then follows assignments, additions, steals and clears over the entire replay clock. An unavailable backup contributes no evidence.

## Stored observations

The server tracks each living unit across the ten group buffers after each
group change. A verified combination needs known buffers and a shared unit
ID at that moment. The ID stays in the decoder. Up to 32 type and slot sets
are stored with their first observation time, favoring three or more groups.
An empty list means no combination was recorded. Older layouts without a
list still supply opening and switch data. The worker marks upgraded
perspectives with `routineVersion: 1`, including verified empty results.
An older perspective can be upgraded on the next pass within the same
lease, daily budget and delay. No additional replay file is created.

The archive reader checks startup options once for both players and
matches unique replay user IDs to player IDs. For nonempty layouts it
can store one of four normalized hotkey preset categories. An unknown
value, conflicting record, ambiguous player or unreadable startup
leaves the category missing. Raw strings and physical keys are never
stored. Older timelines without this field can still be compared.

Each game can have a single `opponent.fullGroupLayout` and `myFullGroupLayout`. Each holds version 1, the replay digest, a character-and-race digest, observed duration, truncation flag and timed changes. The worker stores up to 512 changes and 128 KiB per perspective, retaining the earliest events when a limit is reached. It stores no player names, unit IDs, file paths or additional replay copies. A verified empty timeline prevents repeat decoding and provides no comparison evidence. A changed digest, character or race invalidates the old perspective.

The separate historical-name lookup reads indexed, eligible observations of the exact character across races. Opponent names can come from older records. Uploader names require a record covered by the existing player signature index. Conflicting names, a moderator removal, an unavailable index or more than 1,024 candidate rows in either position suppress the result. Historical names describe that game account. A name alone cannot establish who was playing.

For short-game comparisons, a nonempty timeline can also contain up to
80 logical input codes and their times from the first minute, plus a
36-bin histogram of the spacing between nearby camera updates in the
first ten minutes. Repeated camera events collapse to one in the input
sequence. Other repeated events are capped at two consecutive entries.
The histogram uses the original updates. Neither field includes map
coordinates. These measurements stay out of comparison responses and
dashboard syncs. Earlier timelines still work without them.

## Operational checks

The API emits `archive_layout_backfill_pass_complete` at the end of a pass. Its `used` count covers attempts for the current UTC day. `archive_layout_backfill_deferred` signals a failed worker step, and `archive_layout_backfill_skipped` signals a failed archive operation. These events omit replay identifiers and names. If failures persist, disable the worker while checking the archive index, object store and Python dependencies.
