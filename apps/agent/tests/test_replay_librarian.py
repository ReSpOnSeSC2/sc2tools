from contextlib import contextmanager
from datetime import datetime, timezone
import hashlib
import os
from pathlib import Path
from types import SimpleNamespace
import shutil
import sqlite3
import sys
import threading

import pytest

from sc2tools_agent import replay_librarian as librarian
from sc2tools_agent.replay_librarian import LibrarianOptions, ReplayLibrarian
from sc2tools_agent.replay_librarian_names import ReplayDetails, file_stem, filename
from sc2tools_agent.replay_librarian_runtime import LibrarianRuntime, _replay_details
from sc2tools_agent.sync_filter import current_season


DATE = datetime(2026, 10, 23, tzinfo=timezone.utc)


def _replay(folder, name, data=b"fixture"):
    folder.mkdir(exist_ok=True, parents=True)
    path = folder / (name + ".SC2Replay")
    path.write_bytes(data)
    return path


def _rewrite_preserving_identity(path, data):
    info = path.stat()
    before = librarian._file_info(path)
    assert len(data) == info.st_size
    path.write_bytes(data)
    os.utime(path, ns=(info.st_atime_ns, info.st_mtime_ns))
    assert librarian._file_info(path) == before


def test_preview_matches_apply_and_undo_across_restart(tmp_path):
    root, state_dir = tmp_path / "replays", tmp_path / "state"
    first = _replay(root, "Original A", b"long")
    second = _replay(root, "Original B", b"short")
    third = _replay(root, "Original C", b"duplicate")
    locker = _replay(root, "Locked")
    season = root / f"Season {current_season(now=DATE)}"
    occupied = _replay(season, "Map", b"untouched")

    @contextmanager
    def guard():
        yield lambda paths: locker in paths

    def metadata(path):
        return ReplayDetails(date=DATE, map="Map", duration=37 if path == second else 500)

    engine = ReplayLibrarian(state_dir, metadata=metadata, guard=guard)
    plan = engine.preview(root, LibrarianOptions("{map}", by_season=True, short_games=True))
    assert [(move.source, move.target) for move in plan.moves] == [
        (first, season / "Map (2).SC2Replay"), (second, root / "Short games" / "Map.SC2Replay"),
        (third, season / "Map (3).SC2Replay"),
    ]
    assert plan.skipped[0][0] == locker
    assert first.read_bytes() == b"long" and second.read_bytes() == b"short"
    assert engine.apply(plan).changed == 3
    assert occupied.read_bytes() == b"untouched"
    assert all(not move.source.exists() and move.target.exists() for move in plan.moves)

    restarted = ReplayLibrarian(state_dir, metadata=metadata)
    assert restarted.undo().changed == 3
    assert first.read_bytes() == b"long" and second.read_bytes() == b"short" and third.read_bytes() == b"duplicate"
    assert occupied.read_bytes() == b"untouched"
    assert not restarted.can_undo()


def test_apply_and_undo_never_overwrite_and_do_not_replan(tmp_path):
    root = tmp_path / "replays"
    source = _replay(root, "Original")
    engine = ReplayLibrarian(tmp_path / "state", metadata=lambda _path: ReplayDetails(map="Map"))
    options = LibrarianOptions("{map}")
    plan = engine.preview(root, options)
    competitor = _replay(root, "Map", b"new")
    assert engine.apply(plan).changed == 0
    assert source.exists() and competitor.read_bytes() == b"new"
    plan = engine.preview(root, options)
    assert plan.moves[0].target.name == "Map (2).SC2Replay"
    assert engine.apply(plan).changed == 1
    _replay(root, "Original", b"replacement")
    assert engine.undo().changed == 0
    assert source.read_bytes() == b"replacement" and plan.moves[0].target.read_bytes() == b"fixture"


def test_large_file_ids_survive_legacy_integer_affinity_and_restart(tmp_path, monkeypatch):
    root, state_dir = tmp_path / "replays", tmp_path / "state"
    replay = b"fixture" * 50_000
    source = _replay(root, "Original", replay)
    metadata = lambda _path: ReplayDetails(map="Map")
    engine = ReplayLibrarian(state_dir, metadata=metadata)
    state_dir.mkdir()
    with sqlite3.connect(engine.path) as connection:
        connection.execute(
            "CREATE TABLE moves (batch INTEGER, root TEXT, source TEXT, target TEXT, "
            "device INTEGER, inode INTEGER, size INTEGER, mtime INTEGER, phase TEXT, error TEXT)"
        )

    device, inode = (1 << 63) + 19, (1 << 124) + 37
    original_lstat = Path.lstat

    class LargeIdentity:
        st_dev = device
        st_ino = inode

        def __init__(self, info):
            self.info = info

        def __getattr__(self, key):
            return getattr(self.info, key)

    def lstat(path):
        info = original_lstat(path)
        return LargeIdentity(info) if path.parent == root and path.suffix == ".SC2Replay" else info

    monkeypatch.setattr(Path, "lstat", lstat)
    plan = engine.preview(root, LibrarianOptions("{map}"))
    assert plan.moves[0].identity[:2] == (device, inode)
    assert engine.apply(plan).changed == 1
    with sqlite3.connect(engine.path) as connection:
        row = connection.execute("SELECT device, inode, typeof(device), typeof(inode), sha256 FROM moves").fetchone()
    assert row == (f"id:{device:x}", f"id:{inode:x}", "text", "text", hashlib.sha256(replay).hexdigest())
    restarted = ReplayLibrarian(state_dir, metadata=metadata)
    assert restarted.undo().changed == 1
    assert source.read_bytes() == replay


def test_reads_legacy_integer_device_and_decimal_inode():
    inode = (1 << 124) + 37
    move = ReplayLibrarian._from_row((1, "root", "before", "after", 100, str(inode), 42, 1000, None))
    assert move.identity == (100, inode, 42, 1000)


def test_locked_and_changed_files_are_skipped(tmp_path, monkeypatch):
    root = tmp_path / "replays"
    source, locked = _replay(root, "Original"), _replay(root, "Locked")
    monkeypatch.setattr(librarian, "_file_is_open", lambda path: path == locked)
    engine = ReplayLibrarian(tmp_path / "state", metadata=lambda _path: ReplayDetails(map="Map"))
    plan = engine.preview(root, LibrarianOptions("{map}"))
    assert [path for path, _ in plan.skipped] == [locked]
    _rewrite_preserving_identity(source, b"changed")
    result = engine.apply(plan)
    assert result.changed == 0
    assert (source, "Source content changed since preview") in result.skipped
    assert all(path.exists() for path in (source, locked))
    assert source.read_bytes() == b"changed"


def test_undo_retains_a_replay_with_same_size_and_mtime_but_changed_bytes(tmp_path):
    source = _replay(tmp_path / "replays", "Original")
    state_dir = tmp_path / "state"
    metadata = lambda _path: ReplayDetails(map="Map")
    engine = ReplayLibrarian(state_dir, metadata=metadata)
    plan = engine.preview(source.parent, LibrarianOptions("{map}"))
    assert engine.apply(plan).changed == 1
    target = plan.moves[0].target
    _rewrite_preserving_identity(target, b"changed")
    restarted = ReplayLibrarian(state_dir, metadata=metadata)
    result = restarted.undo()
    assert result.changed == 0
    assert result.skipped == ((target, "Source content changed since preview"),)
    assert not source.exists() and target.read_bytes() == b"changed"


@pytest.mark.skipif(sys.platform != "win32", reason="Windows file sharing modes")
def test_windows_open_handle_blocks_preview_and_apply(tmp_path):
    source = _replay(tmp_path / "replays", "Original")
    engine = ReplayLibrarian(tmp_path / "state", metadata=lambda _path: ReplayDetails(map="Map"))
    options = LibrarianOptions("{map}")
    plan = engine.preview(source.parent, options)
    assert len(plan.moves) == 1
    with source.open("rb"):
        assert len(engine.preview(source.parent, options).skipped) == 1
        assert len(engine.apply(plan).skipped) == 1
    assert engine.apply(plan).changed == 1


def test_cursor_commit_failure_rolls_back_disk_and_state(tmp_path):
    root = tmp_path / "replays"
    source = _replay(root, "Original")

    def fail(_moves):
        raise OSError("state could not be saved")

    engine = ReplayLibrarian(tmp_path / "state", metadata=lambda _path: ReplayDetails(map="Map"), commit=fail)
    plan = engine.preview(root, LibrarianOptions("{map}"))
    with pytest.raises(OSError, match="state could not be saved"):
        engine.apply(plan)
    assert source.exists() and not plan.moves[0].target.exists()
    assert not engine.can_undo()


@pytest.mark.parametrize("changed", (False, True))
def test_recovery_checks_content_before_restoring_an_interrupted_journal(tmp_path, monkeypatch, changed):
    root = tmp_path / "replays"
    source = _replay(root, "Original")
    state_dir = tmp_path / "state"
    metadata = lambda _path: ReplayDetails(map="Map")
    engine = ReplayLibrarian(state_dir, metadata=metadata)
    original_phase = engine._set_phase

    def interrupt(rows, phase):
        if phase == "applied":
            raise OSError("interrupted")
        original_phase(rows, phase)

    monkeypatch.setattr(engine, "_set_phase", interrupt)
    plan = engine.preview(root, LibrarianOptions("{map}"))
    with pytest.raises(OSError, match="interrupted"):
        engine.apply(plan)
    target = plan.moves[0].target
    if changed:
        _rewrite_preserving_identity(target, b"changed")
    restored = []
    recovered = ReplayLibrarian(state_dir, metadata=metadata, commit=lambda moves: restored.extend(moves))
    recovered.recover()
    if changed:
        assert not restored and not recovered.can_undo()
        assert not source.exists() and target.read_bytes() == b"changed"
    else:
        assert restored == list(plan.moves)
        assert recovered.can_undo()
        assert recovered.undo().changed == 1 and source.exists()


def test_runtime_updates_upload_cursor_and_reverse_index(tmp_path, monkeypatch):
    from sc2tools_agent import replay_librarian_runtime as runtime

    source = _replay(tmp_path / "replays", "Original")
    archive = SimpleNamespace(_require_healthy_locked=lambda: None, _pending={}, _lock=threading.RLock())
    upload = SimpleNamespace(_lock=threading.Lock(), _pending_paths=set(), _archive_journal=archive)
    watcher = SimpleNamespace(_inflight_lock=threading.Lock(), _inflight=set(), _upload=upload)
    state = SimpleNamespace(uploaded={str(source): "uploaded"}, path_by_game_id={"game": str(source)})
    saved = []
    monkeypatch.setattr(runtime, "save_state", lambda *_args: saved.append(dict(state.uploaded)))
    service = LibrarianRuntime(tmp_path / "state", state, lambda: watcher, threading.Event())
    service.engine.metadata = lambda _path: ReplayDetails(map="Map")
    plan = service.engine.preview(source.parent, LibrarianOptions("{map}"))
    assert service.engine.apply(plan).changed == 1
    target = plan.moves[0].target
    assert state.uploaded == {str(target): "uploaded"}
    assert state.path_by_game_id == {"game": str(target)}
    assert saved == [{str(target): "uploaded"}]
    assert service.current_path(source) == target
    assert service.engine.undo().changed == 1
    assert state.path_by_game_id == {"game": str(source)}


def test_automatic_tidy_waits_for_private_backup(tmp_path, monkeypatch):
    from sc2tools_agent import replay_librarian_runtime as runtime

    root = tmp_path / "replays"
    source = _replay(root, "Original")
    archive = SimpleNamespace(_require_healthy_locked=lambda: None,
                              _pending={(str(source), "game"): (0, 0)}, _lock=threading.RLock())
    upload = SimpleNamespace(_lock=threading.Lock(), _pending_paths=set(), _archive_journal=archive)
    watcher = SimpleNamespace(_inflight_lock=threading.Lock(), _inflight=set(), _upload=upload,
                              _roots_lock=threading.Lock(), _roots=[root])
    state = SimpleNamespace(user_id="owner", uploaded={str(source): "uploaded"}, path_by_game_id={"game": str(source)})
    monkeypatch.setattr(runtime, "save_state", lambda *_args: None)
    service = LibrarianRuntime(tmp_path / "state", state, lambda: watcher, threading.Event())
    assert not service.engine.options().automatic
    service.save_options(LibrarianOptions("{map}", short_games=True, automatic=True))
    summary = {"_owner": "owner", "map": "Map", "durationSec": 37}
    assert not service._tidy_one(watcher, source, summary)
    assert source.is_file()
    archive._pending.clear()
    assert service._tidy_one(watcher, source, summary)
    target = root / "Short games" / "Map.SC2Replay"
    assert target.is_file() and not source.exists()
    assert state.uploaded == {str(target): "uploaded"}


def test_fixture_metadata_is_read_in_a_temporary_folder(tmp_path):
    fixture_root = Path(__file__).resolve().parents[2] / "replay-engine" / "tests" / "fixtures" / "replays"
    original = next(fixture_root.rglob("ladder_tvz_ever_dream_18min.SC2Replay"))
    path = tmp_path / original.name
    shutil.copyfile(original, path)
    data = _replay_details(path, tmp_path)
    assert data.date and data.duration > 60 and data.map


def test_templates_sanitize_windows_names_and_fit_utf8_suffix():
    assert filename(file_stem("{map}", ReplayDetails(map="COM¹"))) == "_COM1.SC2Replay"
    assert filename(file_stem("{map}", ReplayDetails(map="../Test: Map?"))) == "Test Map.SC2Replay"
    assert len(filename(file_stem("{map}", ReplayDetails(map="界" * 300)), 2).encode()) <= 240
    with pytest.raises(ValueError):
        file_stem("{invalid}", ReplayDetails())
