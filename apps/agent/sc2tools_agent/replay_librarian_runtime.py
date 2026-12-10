"""Coordinate local replay moves with the watcher and upload cursor."""
from __future__ import annotations

import logging
import os
import queue
import sqlite3
import threading
import time
from contextlib import contextmanager
from datetime import timezone
from pathlib import Path

from .player_handle import resolve as resolve_player_handle
from .recent_games import parse_time
from .replay_librarian import BUSY, TEMPORARY_SKIPS, ReplayLibrarian
from .replay_librarian_names import ReplayDetails
from .replay_pipeline import _toon_handle_from_path
from .state import _STATE_SAVE_LOCK, save_state
from .uploader.archive_journal import ReplayArchiveJournalError

log = logging.getLogger(__name__)
# A replay another program holds open (StarCraft II replaying it, a cloud
# client syncing it) is tried again with backoff instead of being dropped.
_RETRY_FIRST_SEC = 5.0
_RETRY_MAX_SEC = 60.0
_RETRY_WINDOW_SEC = 3600.0


class _Waiting:
    def __init__(self, summary):
        self.summary = summary
        self.since = None
        self.delay = 0.0
        self.not_before = 0.0

    def defer(self, now):
        """Schedule the next try; False once the retry window has passed."""
        if self.since is None:
            self.since = now
        elif now - self.since >= _RETRY_WINDOW_SEC:
            return False
        self.delay = min(_RETRY_MAX_SEC, self.delay * 2 or _RETRY_FIRST_SEC)
        self.not_before = now + self.delay
        return True


def _path_key(path):
    return os.path.normcase(os.path.normpath(str(path)))


def _matchup(own, opposing):
    return f"{own[0]}v{opposing[0]}" if own in ("Terran", "Zerg", "Protoss") and opposing in ("Terran", "Zerg", "Protoss") else ""


def _summary_details(row):
    races = row.get("races") or {}
    return ReplayDetails(
        date=parse_time(row.get("dateIso")), matchup=_matchup(races.get("own"), races.get("opponent")),
        result=row.get("result") or "", opponent=row.get("oppName") or "", map=row.get("map") or "",
        game_id=row.get("gameId") or "", duration=row.get("durationSec"),
    )


def _replay_details(path, state_dir):
    import sc2reader

    try:
        replay = sc2reader.load_replay(str(path), load_level=2, load_map=False)
    except OSError:
        raise
    except Exception as exc:
        raise ValueError("Replay metadata cannot be read") from exc
    players = [player for player in replay.players
               if not getattr(player, "is_observer", False) and not getattr(player, "is_referee", False)]
    toon = _toon_handle_from_path(path)
    matches = [player for player in players if toon and getattr(player, "toon_handle", None) == toon]
    if not matches:
        hint = (resolve_player_handle(state_dir) or "").casefold()
        matches = [player for player in players if hint and (getattr(player, "name", "") or "").casefold() == hint]
    me = matches[0] if len(matches) == 1 else None
    opponent = next((player for player in players if player is not me), None) if me and len(players) == 2 else None
    date = getattr(replay, "date", None)
    if date is not None:
        date = date.replace(tzinfo=timezone.utc) if date.tzinfo is None else date.astimezone(timezone.utc)
    length = getattr(replay, "game_length", None)
    duration = length.total_seconds() if length is not None else None
    map_name = getattr(replay, "map_name", "") or ""
    opponent_name = getattr(opponent, "name", "") or ""
    game_id = f"{date.isoformat()}|{opponent_name}|{map_name or 'unknown'}|{int(duration)}" if date and opponent_name and duration is not None else ""
    return ReplayDetails(
        date=date, matchup=_matchup(getattr(me, "play_race", None), getattr(opponent, "play_race", None)),
        result=getattr(me, "result", "") or "", opponent=opponent_name, map=map_name,
        game_id=game_id, duration=duration,
    )


class LibrarianRuntime:
    def __init__(self, state_dir, state, watcher, stopped):
        self.state_dir = state_dir
        self.state = state
        self.watcher = watcher
        self.stopped = stopped
        self.engine = ReplayLibrarian(state_dir, metadata=self._metadata, guard=self._guard, commit=self._commit)
        self._queue = queue.Queue(maxsize=100)
        self._automatic = False
        self._changes = {}

    def start(self):
        """Recover interrupted work before the watcher inventories its roots."""
        try:
            if self.engine.path.exists():
                self.engine.recover()
                self._automatic = self.engine.options().automatic
                self._changes.update(self.engine.redirects())
        except (OSError, ValueError, sqlite3.Error, ReplayArchiveJournalError):
            log.exception("replay_librarian_recovery_failed")
        self.watcher()._librarian_moved_source = self.moved_source
        threading.Thread(target=self._work, name="sc2tools-replay-librarian", daemon=True).start()

    def _metadata(self, path):
        return _replay_details(path, self.state_dir)

    @contextmanager
    def _guard(self):
        watcher = self.watcher()
        if watcher is None:
            raise ValueError("The replay watcher is still starting. Try again in a moment.")
        upload = watcher._upload
        with watcher._inflight_lock, upload._lock, _STATE_SAVE_LOCK:
            archive = upload._archive_journal
            with archive._lock:
                archive._require_healthy_locked()
                busy_paths = {_path_key(key) for key in watcher._inflight | upload._pending_paths}
                busy_paths.update(_path_key(item[0]) for item in archive._pending)
            cursor = {_path_key(key) for key in self.state.uploaded}
            yield lambda paths: (any(_path_key(path) in busy_paths for path in paths)
                                 or len(paths) > 1 and _path_key(paths[1]) in cursor)

    def _commit(self, moves):
        updated = {str(move.source): str(move.target) for move in moves}
        keyed = {_path_key(source): target for source, target in updated.items()}
        old_cursor, old_index = self.state.uploaded, self.state.path_by_game_id
        cursor = {keyed.get(_path_key(path), path): value for path, value in old_cursor.items()}
        index = {game_id: keyed.get(_path_key(path), path) for game_id, path in old_index.items()}
        if cursor != old_cursor or index != old_index:
            self.state.uploaded, self.state.path_by_game_id = cursor, index
            try:
                save_state(self.state_dir, self.state)
            except Exception:
                self.state.uploaded, self.state.path_by_game_id = old_cursor, old_index
                raise
        self._changes.update(updated)

    def current_path(self, path):
        origin = Path(path)
        current, seen = origin, set()
        while not current.is_file() and str(current) in self._changes and current not in seen:
            seen.add(current)
            current = Path(self._changes[str(current)])
        return current

    def moved_source(self, path):
        return str(path) in self._changes and not path.is_file()

    def save_options(self, options):
        self.engine.save_options(options)
        self._automatic = options.automatic

    def game_synced(self, path, summary):
        if self._automatic and not summary.get("isHistory") and not summary.get("isResumed"):
            try:
                self._queue.put_nowait((Path(path), summary))
            except queue.Full:
                log.warning("replay_librarian_auto_queue_full")

    def after_sync(self, deliver):
        def synced(path, summary, epoch):
            deliver(path, summary, epoch)
            self.game_synced(path, summary)

        return synced

    def _work(self):
        waiting = {}
        while not self.stopped.is_set():
            try:
                path, summary = self._queue.get(timeout=2)
                if path not in waiting and len(waiting) >= self._queue.maxsize:
                    waiting.pop(next(iter(waiting)))
                    log.warning("replay_librarian_auto_waitlist_full")
                waiting[path] = _Waiting(summary)
            except queue.Empty:
                pass
            if not self._automatic:
                waiting.clear()
                continue
            watcher = self.watcher()
            if not watcher or not waiting:
                continue
            for path, entry in tuple(waiting.items()):
                if self.stopped.is_set():
                    return
                if entry.not_before <= time.monotonic() and self._attempt(watcher, path, entry):
                    waiting.pop(path, None)

    def _attempt(self, watcher, path, entry):
        """Try one queued replay; True once it needs no further tries."""
        try:
            reason = self._tidy_one(watcher, path, entry.summary)
        except (OSError, ValueError, sqlite3.Error, ReplayArchiveJournalError):
            log.warning("replay_librarian_auto_failed file=%s", path.name, exc_info=True)
            return True
        if reason is None:
            return True
        if reason == BUSY:
            return False  # Parsing or the private backup finishes on its own; check every pass.
        if entry.defer(time.monotonic()):
            if entry.delay == _RETRY_FIRST_SEC:
                log.info("replay_librarian_auto_retry file=%s reason=%s", path.name, reason)
            return False
        log.warning("replay_librarian_auto_gave_up file=%s reason=%s", path.name, reason)
        return True

    def _tidy_one(self, watcher, path, summary):
        """Move one synced replay; return why to try again later, or None when finished."""
        if summary.get("_owner") != self.state.user_id or not path.is_file():
            return None
        with watcher._roots_lock:
            roots = tuple(root for root in watcher._roots if path.is_relative_to(root))
        if not roots:
            return None
        options = self.engine.options()
        if not options.automatic:
            return None
        plan = self.engine.preview(max(roots, key=lambda root: len(root.parts)), options,
                                   only=path, details=_summary_details(summary))
        result = self.engine.apply(plan)
        reasons = {reason for _, reason in result.skipped}
        if BUSY in reasons:
            return BUSY
        temporary = sorted(reasons & TEMPORARY_SKIPS)
        if temporary:
            return temporary[0]
        for reason in sorted(reasons):
            log.warning("replay_librarian_auto_skipped file=%s reason=%s", path.name, reason)
        return None
