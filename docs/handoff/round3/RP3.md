# RP3 Replay Librarian engine

Replay filenames use the website’s date, matchup, result, opponent, map, and game ID fields. Preview lists a deterministic set of moves and numbered collision suffixes. Season and short-game grouping are optional. Apply checks the file identities, SHA-256 digests and destinations from the preview. A changed, locked, online-only, or busy source is reported without overwriting another file.

A local SQLite journal records each attempted move before touching the replay. The Windows implementation holds an exclusive handle through the rename. The watcher and upload queue hold their admission locks while a move migrates both the upload cursor and the game ID’s local path. Active parse, upload, and private replay backup paths are skipped. If saving the cursor fails, the librarian rolls the move back. At startup, unfinished journal entries reconcile against the original file’s identity. [Windows handle rename API](https://learn.microsoft.com/en-us/windows/win32/api/fileapi/nf-fileapi-setfileinformationbyhandle)

Verification uses temporary folders. Tests exercise exact preview and apply, edits that preserve size and modification time, name conflicts, open Windows handles, recovery between file and journal updates, cursor rollback, and restart-safe undo.

Owner checks

- Preview a small replay folder, apply the plan, and undo it from the same desktop window.
- Confirm a moved, previously synced replay stays synced and **Show file** opens the new location.
- Check the skipped list with an open or online-only replay in the chosen folder.
