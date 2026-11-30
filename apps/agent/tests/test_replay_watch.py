from pathlib import Path
from types import SimpleNamespace

import pytest

from sc2tools_agent import replay_watch


JOB = {"id": "a" * 24, "gameId": "game-1", "handle": None}
FIXTURE = Path(__file__).resolve().parents[2] / "replay-engine" / "tests" / "fixtures" / "replays" / "ladder_tvt_tourmaline.SC2Replay"


@pytest.fixture
def scope(tmp_path, monkeypatch):
    own = tmp_path / "Sync"
    own.mkdir()
    monkeypatch.setattr(replay_watch, "watched_replay_folders", lambda **_: [own])
    config = SimpleNamespace(state_dir=tmp_path / "Agent", replay_folder=own, api_base="https://api.example")
    state = SimpleNamespace(device_token="current", replay_folders_override=[])
    return config, state


@pytest.mark.parametrize("executable", ["SC2_x64.exe", "SC2.exe", None])
def test_watch_later_has_verified_original_and_settles_idempotently(scope, monkeypatch, executable):
    opened = []
    config, state = scope
    build = replay_watch.inspect_replay(FIXTURE).base_build
    install = config.state_dir / "StarCraft II"
    version_folder = install / "Versions" / f"Base{build:05}"
    version_folder.mkdir(parents=True)
    if executable:
        (version_folder / executable).touch()
    monkeypatch.setattr(replay_watch, "_starcraft_installations", lambda: [install])
    watch = replay_watch.ReplayWatch(config, state, launcher=opened.append,
                                    transfer=lambda _url, out, _original: out.write(FIXTURE.read_bytes()))
    api = SimpleNamespace(
        get_replay_download=lambda game: {"url": "https://r2.example/object", "filename": "Tourmaline.SC2Replay"},
        next_replay_watch=lambda: JOB,
    )
    completed = []
    api.complete_replay_watch = lambda job, *, retry: completed.append((job, retry))
    monkeypatch.setattr(watch, "_api", lambda *_: api)

    expected = {"code": "opened"} if executable else {"code": "version_missing", "build": build}
    assert watch.open(JOB, "current") == expected
    watch.poll("current")
    assert completed == [(JOB["id"], False)]
    saved = list((config.state_dir / "Watch later").glob("*.SC2Replay"))
    assert len(saved) == 1 and saved[0].read_bytes() == FIXTURE.read_bytes()
    assert opened == ([str(saved[0])] if executable else [])
    assert list(config.replay_folder.iterdir()) == []


def test_missing_exact_build_does_not_launch(tmp_path):
    opened = []
    other_version = tmp_path / "Versions" / "Base12345"
    other_version.mkdir(parents=True)
    (other_version / "SC2_x64.exe").touch()
    assert replay_watch.launch_replay(tmp_path / "test.SC2Replay", 54321, launcher=opened.append,
                                     installations=[tmp_path]) == {"code": "version_missing", "build": 54321}
    assert not opened


def test_public_ticket_must_match_the_original_handle_and_reference(scope, monkeypatch):
    config, state = scope
    receipts = []
    watch = replay_watch.ReplayWatch(config, state, transfer=lambda *args: receipts.append(args))
    request = {**JOB, "gameId": "r-" + "a" * 24, "handle": "owner"}
    api = SimpleNamespace(get_public_replay_download=lambda _handle, ref: {
        "url": f"/v1/public/replays/another-owner/{ref}/file?token=" + "0" * 13 + "." + "z" * 43,
    })
    monkeypatch.setattr(watch, "_api", lambda *_: api)
    assert watch.open(request, "current") == {"code": "download_failed"}
    assert watch.open(request, "stale") == {"code": "owner_changed"}
    assert not receipts


def test_non_replay_mpq_is_not_saved_or_launched(scope, monkeypatch):
    opened = []
    config, state = scope
    watch = replay_watch.ReplayWatch(config, state, launcher=opened.append,
                                    transfer=lambda _url, out, _original: out.write(b"MPQ\x1b not a replay"))
    api = SimpleNamespace(get_replay_download=lambda _game: {"url": "https://r2.example/object"})
    monkeypatch.setattr(watch, "_api", lambda *_: api)
    assert watch.open(JOB, "current") == {"code": "invalid_original"}
    assert not opened
    assert list((config.state_dir / "Watch later").iterdir()) == []
