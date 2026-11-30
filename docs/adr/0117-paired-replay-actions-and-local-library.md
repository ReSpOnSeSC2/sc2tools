# ADR 0117 — Keep replay opening and organization on the paired PC

**Status** Accepted

**Date** 2026-11-30

## Decision

The site sends a replay reference to the chosen paired PC. The agent
downloads through the existing owner or public archive rules, verifies
the resulting file, and opens it from a Watch later folder outside the
replay watcher. Tournament packs come from organizer-published URLs and
are unpacked with limits on file size and count.

Replay Librarian applies a reviewed local move plan. A journal records
intent before the file changes, and the watcher and upload queue reserve
affected paths until the existing sync cursor reflects the move. The
journal supports recovery after interruption and undo of the previous run.

## Consequences

Replay ownership stays with the archive. Watch later and organizer files
do not enter the user's match history. Organizing an already synced replay
does not require a second parse or upload.
