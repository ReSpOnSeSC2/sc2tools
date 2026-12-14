"""Exercise the admission, hash planning and real upload queue together."""
from __future__ import annotations

from dataclasses import replace
from datetime import datetime, timedelta, timezone
import hashlib
import json
from pathlib import Path
import sys
import threading
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import UUID

import pytest

from sc2tools_agent import api_client, replay_sync
from sc2tools_agent.analysis_provenance import ParsedGame, capture_provenance
from sc2tools_agent.api_client import ApiClient, ApiError
from sc2tools_agent.state import AgentState
from sc2tools_agent.sync_retry import publish_local_hint
from sc2tools_agent.uploader.queue import ReanalysisUpload, UploadQueue
from sc2tools_agent.watcher import ReplayWatcher
from tests.test_api_client import _mock_response
from tests.test_upload_queue import _cfg, _game, _wait_for


def _hash(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _error(code):
    return ApiError(429 if code == "replay_sync_cooldown" else 409, json.dumps({"error": {
        "code": code, "nextEligibleAt": "2099-02-01T10:00:00Z",
    }}))


class Harness:
    def __init__(self, base):
        self.base = base
        self.cfg = _cfg(base, upload_batch_size=5)
        self.state = AgentState(user_id="owner", device_token="secret-device",
                                uploaded={"keep.SC2Replay": "2024-05-01T00:00:00Z"})
        publish_local_hint(self.state, "fixture")
        self.status, self.actions, self.games, self.manifests, self.posts, self.parsed = [], {}, {}, [], [], []
        self.ui = Mock()
        self.ui.on_resync_status.side_effect = self.status.append
        self.api = Mock(device_token=self.state.device_token)
        self.api.start_replay_sync.return_value = self.lease()
        self.api.replay_sync_manifest.side_effect = self.manifest
        self.api.upload_games_batch.side_effect = self.upload
        self.queue = UploadQueue(cfg=self.cfg, state=self.state, api=self.api)
        self.watcher = Mock()
        self.watcher.sync_inventory.side_effect = lambda: [(p, p.stat().st_mtime) for p in self.games]
        self.watcher.sync_path_busy.return_value = False
        self.cell = SimpleNamespace(ui=self.ui, upload=self.queue, watcher=self.watcher, recent_history=None)
        self.restart()

    def restart(self):
        self.controller = replay_sync.ReplaySyncController(
            cfg=self.cfg, state=self.state, cell=self.cell, stop_event=threading.Event(),
            parse=self.parse, api_factory=lambda **kw: self.api,
        )

    @staticmethod
    def lease(run_id="run", mode="incremental"):
        return {"runId": run_id, "mode": mode,
                "nextEligibleAt": (datetime.now(timezone.utc) + timedelta(hours=24)).isoformat()}

    def replay(self, name, action):
        job = _game(self.base, name + ".SC2Replay")
        path = job.file_path
        path.write_bytes(b"MPQ\x1a" + name.encode())
        digest = _hash(path)
        self.games[path] = replace(job.game, play_signature_sha256=digest)
        self.actions[digest] = dict(sha256=digest, action=action)
        if action in ("archive", "current"):
            self.actions[digest]["gameId"] = job.game.game_id
        return path

    def manifest(self, run_id, hashes):
        self.manifests.append(list(hashes))
        return {"runId": run_id, "items": [self.actions[h] for h in reversed(hashes)]}

    def parse(self, path, ticket, state_dir):
        assert any(_hash(path) in hashes for hashes in self.manifests)
        assert ticket.owner == "owner" and ticket.hint == "fixture"
        self.parsed.append(path)
        return ParsedGame(self.games[path], capture_provenance()), None

    def upload(self, games, *, replay_sync_run_id=None):
        self.posts.append((replay_sync_run_id, games))
        return {"accepted": [{"gameId": g["gameId"]} for g in games]}

    def run(self, *, recover=False):
        assert self.controller.request(recover=recover)
        self.controller._thread.join(6)
        assert not self.controller._thread.is_alive()
        return self.status[-1] if self.status else None


@pytest.fixture
def harness(tmp_path):
    h = Harness(tmp_path)
    yield h
    h.controller.close()
    h.queue.stop()


@pytest.mark.parametrize("code", ["replay_sync_active", "replay_sync_cooldown"])
def test_refusal_before_disk_scan_is_actionable_and_never_resets_cursor(harness, code):
    h = harness
    h.api.start_replay_sync.side_effect = _error(code)
    old = h.state.uploaded.copy()
    result = h.run()
    assert result["phase"] == "blocked" and result["owner"] == "owner"
    assert ("24 hours" if code.endswith("cooldown") else "already running") in result["message"]
    assert result["nextAllowedAt"] == "2099-02-01T10:00:00Z"
    h.api.start_replay_sync.assert_called_once()
    h.watcher.sync_inventory.assert_not_called()
    h.api.finish_replay_sync.assert_not_called()
    h.api.mark_replay_archive_resync_started.assert_not_called()
    assert h.state.uploaded == old and not h.posts and not list(h.base.glob("replay-sync-*.json"))


def test_hash_batches_skip_current_archive_and_excluded_before_parse(harness):
    h = harness
    current = [h.replay(f"ready{i}", "current") for i in range(201)]
    archive = h.replay("missing-backup", "archive")
    excluded = h.replay("excluded", "excluded")
    stale = h.replay("old-engine", "parse")
    h.state.uploaded[str(current[0])] = "2024-01-01T00:00:00Z"
    h.state.path_by_game_id[h.games[current[0]].game_id] = str(h.base / "retired" / "old.SC2Replay")
    h.state.uploaded[str(stale)] = "2024-01-01T00:00:00Z"
    h.queue._start_ingest_workers_locked()
    result = h.run()
    assert result["phase"] == "completed" and result["total"] == result["checked"] == 204
    assert (result["uploaded"], result["current"], result["archived"], result["skipped"]) == (1, 201, 1, 1)
    assert list(map(len, h.manifests)) == [200, 4] and h.parsed == [stale]
    assert h.state.uploaded[str(current[0])] == "2024-01-01T00:00:00Z"
    assert h.state.path_by_game_id[h.games[current[0]].game_id] == str(current[0])
    assert h.state.uploaded[str(excluded)] == "skipped:excluded"
    assert h.state.path_by_game_id[h.games[archive].game_id] == str(archive)
    assert h.queue.archive_pending_count() == 2
    assert len(h.posts) == 1 and h.posts[0][0] == "run"
    posted = h.posts[0][1][0]
    assert posted["playSignatureSha256"] == _hash(stale)
    assert {k: posted[k] for k in ("engineVersion", "agentVersion")} == capture_provenance().payload_fields()
    h.api.finish_replay_sync.assert_called_once_with("run", "completed")
    h.api.mark_replay_archive_resync_started.assert_called_once()
    assert "keep.SC2Replay" in h.state.uploaded


def test_malformed_manifest_is_fail_closed_even_for_force(harness):
    h = harness
    h.replay("one", "parse")
    h.replay("two", "parse")
    h.api.start_replay_sync.return_value = h.lease(mode="force")
    h.api.replay_sync_manifest.side_effect = lambda run, hashes: h.manifest(run, [hashes[0], hashes[0]])
    result = h.run()
    assert result["phase"] == "failed" and result["mode"] == "force"
    assert not h.parsed and not h.posts
    h.api.finish_replay_sync.assert_called_once_with("run", "failed")


def test_file_changes_and_mismatched_parser_digest_never_upload(harness):
    h = harness
    changed = h.replay("moved", "parse")
    wrong = h.replay("wrong", "parse")
    h.games[wrong] = replace(h.games[wrong], play_signature_sha256="a" * 64)
    def mutate(run_id, hashes):
        changed.write_bytes(b"replaced contents")
        return h.manifest(run_id, hashes)
    h.api.replay_sync_manifest.side_effect = mutate
    result = h.run()
    assert result["failed"] == 2 and not h.posts and not h.queue.pending_count()
    h.api.finish_replay_sync.assert_called_once_with("run", "failed")


def test_resume_after_shutdown_rechecks_server_using_same_request_and_immutable_owner(harness):
    h = harness
    h.replay("one", "current")
    def interrupt(run_id, hashes):
        h.controller.stop.set()
        return h.manifest(run_id, hashes)
    h.api.replay_sync_manifest.side_effect = interrupt
    h.run()
    h.api.finish_replay_sync.assert_not_called()
    receipt, = h.base.glob("replay-sync-*.json")
    saved = receipt.read_text()
    assert "secret-device" not in saved and "owner" not in saved and ".SC2Replay" not in saved
    assert UUID(json.loads(saved)["requestId"])
    h.api.replay_sync_manifest.side_effect = h.manifest
    h.restart()
    h.state.user_id = "other"
    assert not h.controller.request(recover=True)
    h.state.user_id = "owner"
    h.api.start_replay_sync.return_value = h.lease("renewed")
    assert h.run(recover=True)["phase"] == "completed"
    first, second = h.api.start_replay_sync.call_args_list
    assert first.args[0] == second.args[0] and len(h.manifests) == 2 and not h.parsed
    h.api.finish_replay_sync.assert_called_once_with("renewed", "completed")
    assert not receipt.exists()


def test_lost_terminal_response_retries_only_completion(harness):
    h = harness
    h.replay("one", "current")
    h.api.finish_replay_sync.side_effect = OSError("offline")
    assert h.run()["phase"] == "failed"
    h.api.finish_replay_sync.side_effect = None
    h.restart()
    assert h.run(recover=True)["phase"] == "completed"
    h.api.start_replay_sync.assert_called_once()
    assert h.api.finish_replay_sync.call_count == 2 and len(h.manifests) == 1


@pytest.mark.parametrize("terminal", [None, "completed", "cancelled"])
def test_old_receipt_cannot_start_a_new_24h_window_even_after_recent_disk_write(harness, terminal):
    h = harness
    worker = replay_sync._SyncRun(h.controller)
    worker.run_id, worker.outcome = "expired", terminal
    worker.status["nextAllowedAt"] = (datetime.now(timezone.utc) - timedelta(seconds=1)).isoformat()
    worker._save()
    h.run(recover=True)
    h.api.start_replay_sync.assert_not_called()
    h.api.finish_replay_sync.assert_not_called()
    assert not worker.receipt.exists()


def test_completion_cannot_reauthorize_if_deadline_passes_while_waiting(harness):
    h = harness
    def stale(*args):
        h.controller._worker.status["nextAllowedAt"] = "2000-01-01T00:00:00Z"
        raise _error("replay_sync_inactive")
    h.api.finish_replay_sync.side_effect = stale
    assert h.run()["phase"] == "blocked"
    h.api.start_replay_sync.assert_called_once()


def test_owner_changes_mid_plan_do_not_affect_the_new_owner(harness):
    h = harness
    h.replay("one", "current")
    def sign_out(run_id, hashes):
        h.state.device_token = "changed"
        return h.manifest(run_id, hashes)
    h.api.replay_sync_manifest.side_effect = sign_out
    h.run()
    assert len(h.state.uploaded) == 1 and not h.posts and not h.parsed
    h.api.finish_replay_sync.assert_not_called()
    h.api.mark_replay_archive_resync_started.assert_not_called()


def test_cancel_drops_queued_jobs_without_touching_live_work(harness):
    h = harness
    old = h.replay("old", "parse")
    h.state.uploaded[str(old)] = "2024-01-01T01:01:01Z"
    assert h.controller.request()
    assert _wait_for(lambda: h.queue.is_pending(old))
    h.controller.cancel()
    h.controller._thread.join(3)
    assert h.status[-1]["phase"] == "cancelled"
    h.api.finish_replay_sync.assert_called_once_with("run", "cancelled")
    fresh = replace(_game(h.base, "new.SC2Replay"), priority=True)
    assert h.queue.submit(fresh)
    h.queue._start_ingest_workers_locked()
    assert _wait_for(lambda: not h.queue.pending_count())
    assert len(h.posts) == 1 and h.posts[0][0] is None and h.posts[0][1][0]["gameId"] == fresh.game.game_id
    assert h.state.uploaded[str(old)] == "2024-01-01T01:01:01Z"


@pytest.mark.parametrize("failure", ["inactive", "envelope", "per_game"])
def test_rejection_never_downgrades_to_unmanaged_or_overwrites_prior_success(harness, failure):
    h = harness
    path = h.replay("old", "parse")
    h.state.uploaded[str(path)] = "2024-01-01T00:00:00Z"
    def reject(games, *, replay_sync_run_id):
        assert replay_sync_run_id == "run"
        if failure == "inactive":
            raise _error("replay_sync_inactive")
        if failure == "envelope":
            raise ApiError(400, "invalid")
        return {"rejected": [{"gameId": games[0]["gameId"], "errors": ["invalid"]}]}
    h.api.upload_games_batch.side_effect = reject
    h.queue._start_ingest_workers_locked()
    status = h.run()
    assert status["phase"] == ("blocked" if failure == "inactive" else "failed")
    assert h.state.uploaded[str(path)] == "2024-01-01T00:00:00Z"
    h.api.upload_games_batch.assert_called_once()
    assert not h.queue.pending_count()


def test_queue_never_coalesces_live_ordinary_and_managed_runs(harness):
    h = harness
    jobs = [_game(h.base, f"{n}.SC2Replay") for n in range(4)]
    for i, run_id in enumerate(["run1", None, "run2", None]):
        repair = ReanalysisUpload(False, Mock(), run_id, lambda: True) if run_id else None
        assert h.queue.submit(replace(jobs[i], reanalysis=repair, priority=i == 3))
    h.queue._start_ingest_workers_locked()
    assert _wait_for(lambda: not h.queue.pending_count())
    assert [run for run, _ in h.posts] == [None, "run1", None, "run2"]
    assert all(len(games) == 1 for _, games in h.posts)
    assert h.posts[0][1][0]["gameId"] == jobs[3].game.game_id


def test_api_wire_shape_and_size_limited_splits_keep_the_same_run(monkeypatch):
    calls = []
    def request(method, url, **kwargs):
        assert method == "POST" and kwargs["headers"]["authorization"] == "Bearer device"
        body = json.loads(kwargs["data"]) if "data" in kwargs else kwargs["json"]
        calls.append((url.split("/v1/")[1], body))
        return _mock_response(200, {"accepted": [{"gameId": g["gameId"]} for g in body.get("games", [])]})
    monkeypatch.setattr("requests.request", request)
    api = ApiClient("https://api.test", "device")
    versions = capture_provenance()
    api.start_replay_sync("request", versions)
    api.replay_sync_manifest("run", ["a"*64])
    api.heartbeat_replay_sync("run")
    api.finish_replay_sync("run", "completed")
    assert calls == [
        ("replay-sync/start", {"requestId": "request", **versions.payload_fields()}),
        ("replay-sync/manifest", {"runId": "run", "items": [{"sha256": "a"*64}]}),
        ("replay-sync/heartbeat", {"runId": "run"}),
        ("replay-sync/finish", {"runId": "run", "outcome": "completed"}),
    ]
    one = {"games": [{"gameId": "a"}], "replaySyncRunId": "run"}
    monkeypatch.setattr(api_client, "GAME_BODY_MAX_BYTES", len(api_client.compact_json_bytes(one)))
    api.upload_games_batch([{"gameId": "a"}, {"gameId": "b"}], replay_sync_run_id="run")
    assert calls[-2:] == [("games", {"games": [{"gameId": gid}], "replaySyncRunId": "run"}) for gid in ("a", "b")]


def test_pause_keeps_heartbeat_and_renews_only_the_same_request(harness):
    h = harness
    h.replay("one", "current")
    h.api.start_replay_sync.side_effect = [h.lease(), h.lease("renewed")]
    h.api.heartbeat_replay_sync.side_effect = _error("replay_sync_inactive")
    h.queue.history_held = Mock(return_value=True)
    assert h.controller.request()
    assert _wait_for(lambda: h.status and h.status[-1]["phase"] == "paused")
    h.controller._worker.next_beat = 0
    h.queue.history_held.return_value = False
    h.controller._thread.join(4)
    h.api.heartbeat_replay_sync.assert_called_once_with("run")
    first, second = h.api.start_replay_sync.call_args_list
    assert first.args[0] == second.args[0]
    h.api.replay_sync_manifest.assert_called_once_with("renewed", list(h.actions))
    h.api.finish_replay_sync.assert_called_once_with("renewed", "completed")


def test_cancel_and_shutdown_while_parsing_only_retry_terminal_message(harness):
    h = harness
    h.replay("one", "parse")
    def cancel(*args):
        h.controller.cancel()
        h.controller.stop.set()
        return h.parse(*args)
    h.controller.parse = cancel
    h.run()
    h.api.finish_replay_sync.assert_not_called()
    h.restart()
    assert h.run(recover=True)["phase"] == "cancelled"
    h.api.finish_replay_sync.assert_called_once_with("run", "cancelled")
    assert len(h.parsed) == 1 and not h.posts


def test_managed_upload_saturation_does_not_consume_the_live_lane(harness):
    h = harness
    old = _game(h.base, "managed.SC2Replay")
    fresh = replace(_game(h.base, "live.SC2Replay"), priority=True)
    managed = ReanalysisUpload(False, Mock(), "run", lambda: True)
    with h.queue._sync_batch_lock:
        assert h.queue.submit(replace(old, reanalysis=managed))
        h.queue._start_ingest_workers_locked()
        assert h.queue.submit(fresh)
        assert _wait_for(lambda: not h.queue.is_pending(fresh.file_path))
        assert len(h.posts) == 1 and h.posts[0][0] is None and h.queue.is_pending(old.file_path)
    assert _wait_for(lambda: not h.queue.pending_count())
    assert h.posts[1][0] == "run"


def test_real_packaged_fixture_round_trip_with_frozen_engine_layout(harness, monkeypatch):
    from sc2tools_agent import __version__, support_fixture, replay_pipeline
    from sc2tools_agent.sync_retry import publish_owned_toons, replay_ticket

    h = harness
    root = Path(__file__).resolve().parents[3]
    engine = root / "apps" / "replay-engine"
    spec = (root / "apps/agent/packaging/sc2tools_agent.spec").read_text(encoding="utf-8")
    assert 'ANALYZER_DIR / "VERSION"' in spec and 'for sub in ("core",' in spec
    assert (engine / "core/atomic_io.py").is_file()
    source = support_fixture.resource_root()
    metadata = json.loads((source / "manifest.json").read_text())
    path = h.base / "diagnostic.SC2Replay"
    path.write_bytes(support_fixture.resource_bytes())
    h.games[path] = None
    h.actions[metadata["sha256"]] = {"sha256": metadata["sha256"], "action": "parse"}
    assert publish_owned_toons(h.state, {"pulseIds": [metadata["player_toon"]]}, replay_ticket(h.state))
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    monkeypatch.setattr(sys, "_MEIPASS", str(root), raising=False)
    monkeypatch.setattr(sys, "path", [p for p in sys.path if p != str(engine)])
    replay_pipeline.bootstrap_analyzer_path()
    assert sys.path[0] == str(engine)
    h.controller.parse = replay_sync._parse
    h.queue._start_ingest_workers_locked()
    assert h.run()["phase"] == "completed"
    assert h.manifests == [[metadata["sha256"]]]
    run_id, games = h.posts[0]
    game, = games
    assert run_id == "run" and game["playSignatureSha256"] == metadata["sha256"]
    assert game["engineVersion"] == (engine / "VERSION").read_text().strip()
    assert game["agentVersion"] == __version__
    assert game["myPlaySignature"]["version"] == game["opponent"]["playSignature"]["version"] == 3


def test_regular_watcher_lends_only_old_nonpending_paths_to_manifest(harness):
    h = harness
    path = h.replay("new", "parse")
    watcher = ReplayWatcher(cfg=h.cfg, state=h.state, upload=h.queue)
    try:
        watcher.set_sync_inventory(True)
        assert watcher.sync_path_busy(path, path.stat().st_mtime)
        assert not watcher.sync_path_busy(path, 0)
        watcher._history_backlog.append((path, 0))
        watcher._drain_history_inventory()
        assert list(watcher._history_backlog) == [(path, 0)]
    finally:
        watcher.stop()
