"""Preview, apply and undo local replay moves with a restart-safe journal."""
from __future__ import annotations

import hashlib
import logging
import os
import re
import sqlite3
import stat
import threading
import time
from contextlib import contextmanager, nullcontext
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

from .replay_files import CLOUD_PLACEHOLDER_ATTRIBUTES, temporarily_unreadable, transient_os_error
from .replay_librarian_names import (
    DEFAULT_TEMPLATE, EXTENSION, ReplayDetails, file_stem, filename, name_key, validate_template,
)
from .sync_filter import ANCHOR_SEASON, ANCHOR_START, SEASON_LENGTH, current_season

log = logging.getLogger(__name__)
SHORT_FOLDER = "ZZZ - Short Games"
_LEGACY_SHORT_FOLDER = "Short games"
_SEASON_FOLDER = re.compile(r"(?:\d{3} - )?Season (-?\d+)", re.IGNORECASE)
_SHORT_FOLDER_DATE = datetime(2000, 1, 1, tzinfo=timezone.utc)
_WINDOWS_LOCK_ERRORS = (32, 33)
_MOVE_RETRY_DELAYS = (0.2, 0.5)
_NAME_SURROGATE = 0x20000000  # A Windows reparse tag that redirects the path.
BUSY = "Replay is still being processed or backed up"
LOCKED = "Open, locked or unavailable"
# Skips that clear up without the player doing anything: another program has
# the replay open (StarCraft II showing it, a cloud client syncing it), or it
# changed between the preview and the move. Automatic tidying retries these.
TEMPORARY_SKIPS = frozenset({
    LOCKED, "File changed while reading", "Source changed since preview",
    "Source content changed since preview", "Destination changed since preview",
})


@dataclass(frozen=True)
class LibrarianOptions:
    template: str = DEFAULT_TEMPLATE
    by_season: bool = False
    short_games: bool = False
    automatic: bool = False


@dataclass(frozen=True)
class Move:
    source: Path
    target: Path
    identity: tuple[int, int, int, int]
    sha256: str | None

    def reverse(self):
        return Move(self.target, self.source, self.identity, self.sha256)


@dataclass(frozen=True)
class Plan:
    root: Path
    moves: tuple[Move, ...]
    skipped: tuple[tuple[Path, str], ...]
    unchanged: int


@dataclass(frozen=True)
class MoveResult:
    changed: int
    skipped: tuple[tuple[Path, str], ...]


def _file_info(path: Path):
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode):
        raise OSError("Not a regular file")
    if getattr(info, "st_file_attributes", 0) & CLOUD_PLACEHOLDER_ATTRIBUTES:
        raise OSError("Available online only")
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns


def _read_file_id(value: int | str):
    if isinstance(value, str):
        return int(value[3:], 16) if value.startswith("id:") else int(value)
    if isinstance(value, int):
        return value
    raise ValueError("Replay identity could not be read")


def _check_path(root: Path, path: Path):
    """Validate every existing ancestor without following a linked directory."""
    relative = path.relative_to(root)
    if not relative.parts or ".." in relative.parts or path.suffix.lower() != EXTENSION.lower():
        raise OSError("Outside the replay folder")
    directory = root
    for part in ("", *relative.parts[:-1]):
        directory = directory / part
        try:
            info = directory.lstat()
        except FileNotFoundError:
            continue
        if not stat.S_ISDIR(info.st_mode) or getattr(info, "st_reparse_tag", 0) & _NAME_SURROGATE:
            raise OSError("Linked folders are skipped")


def _check_readable(path: Path):
    if os.name == "nt":
        from .replay_librarian_windows import check_readable

        check_readable(path)
    elif temporarily_unreadable(path):
        raise OSError(LOCKED)


def _skip_reason(exc):
    # One stable reason for "another program holds it" instead of a raw WinError.
    return LOCKED if transient_os_error(exc) else str(exc)


def _retry_sharing_errors(items, attempt, on_error):
    # Wait once per pass so even a large batch of locked files has a bounded delay.
    for delay in (*_MOVE_RETRY_DELAYS, None):
        retry = []
        for item in items:
            try:
                attempt(item)
            except (OSError, ValueError) as exc:
                if delay is not None and getattr(exc, "winerror", None) in _WINDOWS_LOCK_ERRORS:
                    retry.append(item)
                else:
                    on_error(item, _skip_reason(exc))
        if not retry:
            return
        time.sleep(delay)
        items = retry


def _season_folder_name(season):
    # A stable reverse key puts newer seasons first when sorting by name.
    return f"{999 - season:03d} - Season {season}"


def _sort_folder_date(name):
    if name_key(name) == name_key(SHORT_FOLDER):
        return _SHORT_FOLDER_DATE
    match = _SEASON_FOLDER.fullmatch(name)
    if match:
        season = int(match[1])
        if name_key(name) == name_key(_season_folder_name(season)):
            return ANCHOR_START + (season - ANCHOR_SEASON) * SEASON_LENGTH
    return None


def _safe_rename(source: Path, target: Path, identity, sha256):
    if os.name == "nt":
        from .replay_librarian_windows import rename

        rename(source, target, identity, sha256)
        return
    # Link on Unix to get the same no-overwrite behavior.
    if sha256 is not None and _file_sha256(source, identity) != sha256:
        raise OSError("Source content changed since preview")
    os.link(source, target, follow_symlinks=False)
    try:
        if not _matching_file(source, identity) or not _matching_file(target, identity):
            raise OSError("Source changed since preview")
        source.unlink()
    except OSError:
        if _matching_file(target, identity):
            target.unlink()
        raise


def _matching_file(path: Path, identity):
    try:
        return _file_info(path) == identity
    except OSError:
        return False


def _file_sha256(path: Path, identity):
    if os.name == "nt":
        from .replay_librarian_windows import file_sha256

        return file_sha256(path, identity)
    with path.open("rb") as stream:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
    if not _matching_file(path, identity):
        raise OSError("File changed while reading")
    return digest


class ReplayLibrarian:
    def __init__(self, state_dir, *, metadata, guard=None, commit=None):
        self.path = Path(state_dir) / "replay-librarian.sqlite3"
        self.metadata = metadata
        self.guard = guard or (lambda: nullcontext(lambda _paths: False))
        self.commit = commit or (lambda _moves: None)
        self.lock = threading.RLock()

    @contextmanager
    def _db(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        connection = sqlite3.connect(self.path)
        try:
            with connection:
                connection.execute(
                    "CREATE TABLE IF NOT EXISTS moves (batch INTEGER, root TEXT, source TEXT, target TEXT, "
                    "device TEXT, inode TEXT, size INTEGER, mtime INTEGER, phase TEXT, error TEXT, sha256 TEXT)"
                )
                columns = {row[1] for row in connection.execute("PRAGMA table_info(moves)")}
                if "sha256" not in columns:
                    connection.execute("ALTER TABLE moves ADD COLUMN sha256 TEXT")
                connection.execute(
                    "CREATE TABLE IF NOT EXISTS options (id INTEGER PRIMARY KEY, template TEXT, "
                    "by_season INTEGER, short_games INTEGER, automatic INTEGER)"
                )
                yield connection
        finally:
            connection.close()

    def options(self):
        with self.lock, self._db() as db:
            row = db.execute("SELECT template, by_season, short_games, automatic FROM options WHERE id=1").fetchone()
        return LibrarianOptions(row[0], *(bool(value) for value in row[1:])) if row else LibrarianOptions()

    def save_options(self, options: LibrarianOptions):
        validate_template(options.template)
        with self.lock, self._db() as db:
            db.execute("INSERT OR REPLACE INTO options VALUES (1, ?, ?, ?, ?)",
                       (options.template, options.by_season, options.short_games, options.automatic))

    def preview(self, root, options: LibrarianOptions, *, only=None, details=None):
        validate_template(options.template)
        root = Path(root).absolute()
        if not root.is_dir():
            raise ValueError("Choose a replay folder that is available on this PC.")
        moves, skipped, directory_names = [], [], {}
        unchanged = 0
        # Copy admission state once so reading metadata does not block sync.
        with self.guard() as is_busy:
            busy = is_busy
        paths = [Path(only)] if only is not None else self._replays(root, skipped)

        def preview_file(source):
            nonlocal unchanged
            _check_path(root, source)
            if busy((source,)):
                raise OSError(BUSY)
            identity = _file_info(source)
            _check_readable(source)
            item = details if details is not None else self.metadata(source)
            if not _matching_file(source, identity):
                raise OSError("File changed while reading")
            folder = self._folder(root, source, item, options)
            _check_path(root, folder / source.name)
            if folder not in directory_names:
                directory_names[folder] = {name_key(p.name) for p in folder.iterdir()} if folder.exists() else set()
            stem = file_stem(options.template, item)
            target = self._target(source, folder, stem, directory_names[folder])
            if target == source:
                unchanged += 1
            elif busy((source, target)):
                skipped.append((source, BUSY))
            else:
                digest = _file_sha256(source, identity)
                directory_names[folder].add(name_key(target.name))
                moves.append(Move(source, target, identity, digest))

        _retry_sharing_errors(paths, preview_file, lambda source, error: skipped.append((source, error)))
        return Plan(root, tuple(moves), tuple(skipped), unchanged)

    @staticmethod
    def _replays(root, skipped):
        def walk_error(error):
            skipped.append((Path(error.filename or root), "Folder cannot be read"))

        for directory, folders, files in os.walk(root, onerror=walk_error):
            directory = Path(directory)
            folders.sort(key=name_key)
            for folder in folders[:]:
                try:
                    _check_path(root, directory / folder / ("placeholder" + EXTENSION))
                except (OSError, ValueError):
                    folders.remove(folder)
                    skipped.append((directory / folder, "Linked or inaccessible folder"))
            for name in sorted(files, key=name_key):
                path = directory / name
                if path.suffix.lower() == EXTENSION.lower():
                    yield path

    @staticmethod
    def _folder(root, source, details, options):
        if options.short_games and details.duration is not None and 0 <= details.duration < 60:
            return root / SHORT_FOLDER
        if options.by_season and details.date is not None:
            return root / _season_folder_name(current_season(now=details.date))
        return source.parent

    @staticmethod
    def _target(source, folder, stem, names):
        for index in range(1, 10_001):
            name = filename(stem, index)
            key = name_key(name)
            if folder == source.parent and key == name_key(source.name):
                return source
            if key not in names:
                return folder / name
        raise OSError("Too many files share this name")

    def apply(self, plan: Plan):
        with self.lock, self.guard() as busy:
            self._recover_locked()
            available, skipped = self._available(plan.root, plan.moves, busy, plan.skipped)
            if not available:
                return MoveResult(0, tuple(skipped))
            with self._db() as db:
                batch = db.execute("SELECT COALESCE(MAX(batch), 0) + 1 FROM moves").fetchone()[0]
                prepared = []
                for move in available:
                    device, inode, size, mtime = move.identity
                    row = db.execute(
                        "INSERT INTO moves (batch, root, source, target, device, inode, size, mtime, phase, sha256) "
                        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'moving', ?)",
                        # Keep opaque IDs lossless even on Windows and in legacy INTEGER columns.
                        (batch, str(plan.root), str(move.source), str(move.target),
                         f"id:{device:x}", f"id:{inode:x}", size, mtime, move.sha256),
                    )
                    prepared.append((row.lastrowid, move))
            return self._run(plan.root, prepared, skipped, undo=False)

    def can_undo(self):
        with self.lock, self._db() as db:
            return db.execute("SELECT 1 FROM moves WHERE phase IN ('applied','moving','undoing') LIMIT 1").fetchone() is not None

    def redirects(self):
        with self.lock, self._db() as db:
            rows = db.execute("SELECT source, target, phase FROM moves WHERE phase IN ('applied','undone') ORDER BY rowid")
            return {source if phase == "applied" else target: target if phase == "applied" else source
                    for source, target, phase in rows}

    def undo(self):
        with self.lock, self.guard() as busy:
            self._recover_locked()
            with self._db() as db:
                rows = db.execute(
                    "SELECT rowid, root, source, target, device, inode, size, mtime, sha256 FROM moves "
                    "WHERE phase='applied' AND batch=(SELECT MAX(batch) FROM moves WHERE phase='applied') "
                    "ORDER BY rowid DESC"
                ).fetchall()
            if not rows:
                return MoveResult(0, ())
            root = Path(rows[0][1])
            prepared, invalid = [], []
            for row in rows:
                try:
                    prepared.append((row[0], self._from_row(row).reverse()))
                except ValueError as exc:
                    invalid.append((Path(row[3]), str(exc)))
            available, skipped = self._available(root, (move for _, move in prepared), busy, invalid)
            selected = set(available)
            prepared = [(row_id, move) for row_id, move in prepared if move in selected]
            self._set_phase(((row_id, None) for row_id, _ in prepared), "undoing")
            return self._run(root, prepared, skipped, undo=True)

    @staticmethod
    def _from_row(row):
        _, _, source, target, device, inode, size, mtime, digest = row
        identity = _read_file_id(device), _read_file_id(inode), size, mtime
        return Move(Path(source), Path(target), identity, digest)

    @staticmethod
    def _available(root, moves, busy, skipped):
        available, skipped = [], list(skipped)
        directory_names = {}
        for move in moves:
            try:
                _check_path(root, move.source)
                _check_path(root, move.target)
                if busy((move.source, move.target)):
                    raise OSError(BUSY)
                if _file_info(move.source) != move.identity:
                    raise OSError("Source changed since preview")
                parent = move.target.parent
                if parent not in directory_names:
                    directory_names[parent] = {name_key(entry.name) for entry in parent.iterdir()} if parent.exists() else set()
                if name_key(move.target.name) in directory_names[parent]:
                    raise OSError("Destination changed since preview")
                available.append(move)
            except (OSError, ValueError) as exc:
                skipped.append((move.source, _skip_reason(exc)))
        return available, skipped

    def _run(self, root, prepared, skipped, *, undo):
        moves, failed = [], []

        def perform(entry):
            self._perform(root, entry[1])
            moves.append(entry)

        def record_failure(entry, error):
            row_id, move = entry
            skipped.append((move.source, error))
            failed.append((row_id, error))

        _retry_sharing_errors(prepared, perform, record_failure)
        reverted_phase = "applied" if undo else "failed"
        self._set_phase(failed, reverted_phase)
        if moves:
            try:
                self.commit(tuple(move for _, move in moves))
            except Exception:
                for row_id, move in reversed(moves):
                    try:
                        self._perform(root, move.reverse())
                    except OSError:
                        continue  # Leave the intent for recovery.
                    self._set_phase([(row_id, "Replay cursor could not be saved")], reverted_phase)
                raise
            self._set_phase(((row_id, None) for row_id, _ in moves), "undone" if undo else "applied")
            self._finish_sort_folders(root, (move for _, move in moves))
        return MoveResult(len(moves), tuple(skipped))

    def _finish_sort_folders(self, root, moves):
        sources, targets = set(), set()
        for move in moves:
            sources.add(move.source.parent)
            targets.add(move.target.parent)
        self._remove_empty_sort_folders(root, sources)
        # SC2's default Date view uses the directory's last modified timestamp.
        # Moving a replay into or out of it updates that timestamp on disk.
        for folder in sources | targets:
            if folder.parent != root:
                continue
            date = _sort_folder_date(folder.name)
            if date is None:
                continue
            try:
                _check_path(root, folder / ("placeholder" + EXTENSION))
                info = folder.lstat()
                mtime_ns = int(date.timestamp()) * 1_000_000_000
                if info.st_mtime_ns != mtime_ns:
                    if os.name == "nt":
                        from .replay_librarian_windows import set_folder_mtime

                        set_folder_mtime(folder, mtime_ns)
                    else:
                        os.utime(folder, ns=(info.st_atime_ns, mtime_ns), follow_symlinks=False)
            except FileNotFoundError:
                pass  # The folder was empty and removed.
            except OSError as exc:
                log.warning("replay_librarian_folder_date_failed folder=%s error=%s", folder, exc)

    @staticmethod
    def _remove_empty_sort_folders(root, folders):
        short_names = {name_key(SHORT_FOLDER), name_key(_LEGACY_SHORT_FOLDER)}
        for folder in set(folders):
            if folder.parent != root or not (_SEASON_FOLDER.fullmatch(folder.name) or name_key(folder.name) in short_names):
                continue
            try:
                _check_path(root, folder / ("placeholder" + EXTENSION))
                if os.name == "nt" and folder.lstat().st_file_attributes & stat.FILE_ATTRIBUTE_READONLY:
                    from .replay_librarian_windows import remove_empty_readonly_folder

                    remove_empty_readonly_folder(folder)
                else:
                    folder.rmdir()
            except OSError:
                pass  # A skipped replay or other file can still be there.

    @staticmethod
    def _perform(root, move):
        _check_path(root, move.source)
        _check_path(root, move.target)
        if _file_info(move.source) != move.identity:
            raise OSError("Source changed since preview")
        # On Windows the rename opens the source exclusively and reports the OS error.
        if os.name != "nt":
            _check_readable(move.source)
        move.target.parent.mkdir(parents=True, exist_ok=True)
        _check_path(root, move.target)
        _safe_rename(move.source, move.target, move.identity, move.sha256)

    def _set_phase(self, rows, phase):
        with self._db() as db:
            db.executemany("UPDATE moves SET phase=?, error=? WHERE rowid=?",
                           ((phase, error, index) for index, error in rows))

    def recover(self):
        if self.path.exists():
            with self.lock, self.guard():
                self._recover_locked()

    def _recover_locked(self):
        with self._db() as db:
            rows = db.execute(
                "SELECT rowid, root, source, target, device, inode, size, mtime, sha256, phase "
                "FROM moves WHERE phase IN ('moving', 'undoing')"
            ).fetchall()
        migrated, settled, folders_by_root = [], [], {}
        for row in rows:
            row_id, root = row[0], Path(row[1])
            undo = row[-1] == "undoing"
            try:
                move = self._from_row(row[:-1])
                if undo:
                    move = move.reverse()
                _check_path(root, move.source)
                _check_path(root, move.target)
                completed = _matching_file(move.target, move.identity)
                if completed and move.sha256 is not None:
                    completed = _file_sha256(move.target, move.identity) == move.sha256
                if completed and _matching_file(move.source, move.identity):
                    move.source.unlink()
                if completed:
                    migrated.append(move)
                    folders_by_root.setdefault(root, []).append(move)
                phase = ("undone" if undo else "applied") if completed else ("applied" if undo else "failed")
                settled.append((phase, row_id))
            except (OSError, ValueError):
                continue  # Preserve the intent so a later pass can recover it.
        if migrated:
            self.commit(tuple(migrated))
        if settled:
            with self._db() as db:
                db.executemany("UPDATE moves SET phase=? WHERE rowid=?", settled)
        for root, moves in folders_by_root.items():
            self._finish_sort_folders(root, moves)
