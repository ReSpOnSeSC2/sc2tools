"""Preview, apply and undo local replay moves with a restart-safe journal."""
from __future__ import annotations

import hashlib
import os
import sqlite3
import stat
import threading
from contextlib import contextmanager, nullcontext
from dataclasses import dataclass
from pathlib import Path

from .replay_files import CLOUD_PLACEHOLDER_ATTRIBUTES, temporarily_unreadable
from .replay_librarian_names import (
    DEFAULT_TEMPLATE, EXTENSION, ReplayDetails, file_stem, filename, name_key, validate_template,
)
from .sync_filter import current_season

SHORT_FOLDER = "Short games"
_NAME_SURROGATE = 0x20000000  # A Windows reparse tag that redirects the path.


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


def _file_is_open(path: Path):
    if os.name == "nt":
        from .replay_librarian_windows import is_open

        return is_open(path)
    return temporarily_unreadable(path)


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
        for source in paths:
            try:
                _check_path(root, source)
                if busy((source,)):
                    raise OSError("Replay is still being processed or backed up")
                identity = _file_info(source)
                if _file_is_open(source):
                    raise OSError("Open, locked or unavailable")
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
                    skipped.append((source, "Replay is still being processed or backed up"))
                else:
                    digest = _file_sha256(source, identity)
                    directory_names[folder].add(name_key(target.name))
                    moves.append(Move(source, target, identity, digest))
            except (OSError, ValueError) as exc:
                skipped.append((source, str(exc)))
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
            return root / f"Season {current_season(now=details.date)}"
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
                    raise OSError("Replay is still being processed or backed up")
                if not _matching_file(move.source, move.identity):
                    raise OSError("Source changed since preview")
                parent = move.target.parent
                if parent not in directory_names:
                    directory_names[parent] = {name_key(entry.name) for entry in parent.iterdir()} if parent.exists() else set()
                if name_key(move.target.name) in directory_names[parent]:
                    raise OSError("Destination changed since preview")
                available.append(move)
            except (OSError, ValueError) as exc:
                skipped.append((move.source, str(exc)))
        return available, skipped

    def _run(self, root, prepared, skipped, *, undo):
        moves, failed = [], []
        for row_id, move in prepared:
            try:
                self._perform(root, move)
                moves.append((row_id, move))
            except (OSError, ValueError) as exc:
                skipped.append((move.source, str(exc)))
                failed.append((row_id, str(exc)))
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
        return MoveResult(len(moves), tuple(skipped))

    @staticmethod
    def _perform(root, move):
        _check_path(root, move.source)
        _check_path(root, move.target)
        if not _matching_file(move.source, move.identity) or _file_is_open(move.source):
            raise OSError("Source changed, is open, or is no longer available")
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
        migrated, settled = [], []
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
                phase = ("undone" if undo else "applied") if completed else ("applied" if undo else "failed")
                settled.append((phase, row_id))
            except (OSError, ValueError):
                continue  # Preserve the intent so a later pass can recover it.
        if migrated:
            self.commit(tuple(migrated))
        if settled:
            with self._db() as db:
                db.executemany("UPDATE moves SET phase=? WHERE rowid=?", settled)
