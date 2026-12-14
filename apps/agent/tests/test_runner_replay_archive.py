"""Focused tests for the one-time original-replay backfill prompt."""

from __future__ import annotations

import logging
import threading
from types import SimpleNamespace
from typing import Any, Optional
from unittest.mock import Mock

import pytest

from sc2tools_agent import runner
from sc2tools_agent.health import HealthMonitor
from sc2tools_agent.runner import (
    _surface_replay_archive_prompt,
)
from sc2tools_agent.state import AgentState


class _Api:
    def __init__(self, payload: Optional[dict[str, Any]]) -> None:
        self.payload = payload

    def get_replay_archive_status(self) -> Optional[dict[str, Any]]:
        return self.payload


class _Ui:
    def __init__(self) -> None:
        self.calls: list[tuple[int, int]] = []

    def on_replay_archive_status(
        self,
        missing_games: int,
        total_games: int,
    ) -> None:
        self.calls.append((missing_games, total_games))


def test_surface_replay_archive_prompt_for_unacknowledged_history() -> None:
    ui = _Ui()
    _surface_replay_archive_prompt(
        _Api(
            {
                "enabled": True,
                "requiresResync": True,
                "missingGames": 7,
                "totalGames": 12,
            },
        ),
        ui,
        logging.getLogger("test"),
    )
    assert ui.calls == [(7, 12)]


def test_surface_replay_archive_prompt_ignores_disabled_or_acknowledged() -> None:
    for payload in (
        {
            "enabled": False,
            "requiresResync": False,
            "missingGames": 7,
            "totalGames": 12,
        },
        {
            "enabled": True,
            "requiresResync": False,
            # Missing can remain nonzero after a valid scan when the local
            # replay file was deleted. This must not become a permanent nag.
            "missingGames": 2,
            "totalGames": 12,
        },
        {
            "enabled": True,
            "requiresResync": True,
            "missingGames": 0,
            "totalGames": 0,
        },
    ):
        ui = _Ui()
        _surface_replay_archive_prompt(
            _Api(payload),
            ui,
            logging.getLogger("test"),
        )
        assert ui.calls == []


def test_archive_resync_without_live_queue_preserves_cursor(tmp_path):
    state = AgentState(device_token="device-token", uploaded={"old.SC2Replay": "game-1"})
    cfg = SimpleNamespace(state_dir=tmp_path, api_base="https://api.test")
    cell = runner._RuntimeCell()
    cell.ui = Mock()
    assert not runner._request_desktop_resync(cfg, state, cell)
    assert state.uploaded == {"old.SC2Replay": "game-1"}
    assert cell.ui.on_resync_status.call_args.args[0]["phase"] == "blocked"


def _cell_asking_for_resync(sink: Mock) -> Any:
    cell = runner._RuntimeCell()
    cell.ui = runner._Multiplexer(
        sink, health=HealthMonitor(schedule=lambda _delay, callback: callback()),
    )
    cell.ui.on_replay_archive_status(12, 300)
    return cell


def _archive_rows(cell: Any) -> list:
    return [row for row in cell.ui.health.snapshot().rows if row.id == "archive"]


def test_only_completed_resync_clears_the_health_archive_row(tmp_path):
    from sc2tools_agent.sync_retry import publish_local_hint
    cfg = SimpleNamespace(state_dir=tmp_path, api_base="https://api.test")
    state = AgentState(user_id="fixture", device_token="token")
    publish_local_hint(state, "fixture")
    cell = _cell_asking_for_resync(Mock())
    cell.upload, cell.watcher = Mock(), Mock()
    cell.upload.history_held.return_value = False
    cell.watcher.sync_inventory.return_value = []
    assert _archive_rows(cell)[0].sentence.startswith("12 of your 300 saved games")
    api = Mock()
    api.start_replay_sync.return_value = {"runId": "run", "mode": "incremental", "nextEligibleAt": "2099-01-01T00:00:00Z"}
    cell.replay_sync = runner.ReplaySyncController(cfg=cfg, state=state, cell=cell,
                                                   stop_event=threading.Event(), api_factory=lambda **kw: api)
    assert runner._request_desktop_resync(cfg, state, cell)
    cell.replay_sync._thread.join(5)
    api.finish_replay_sync.assert_called_once_with("run", "completed")
    api.mark_replay_archive_resync_started.assert_called_once()
    assert _archive_rows(cell) == []


@pytest.mark.parametrize("state,has_queue", [
    (AgentState(), False),
    (AgentState(sync_filter_preset="current_season"), True),
    (AgentState(sync_filter_preset="custom", sync_filter_since="2026-08-01"), True),
    (AgentState(paused=True), True),
])
def test_incomplete_resync_keeps_the_health_archive_row(tmp_path, state, has_queue) -> None:
    cfg = SimpleNamespace(state_dir=tmp_path, api_base="https://api.test")
    cell = _cell_asking_for_resync(Mock())
    cell.upload = Mock() if has_queue else None
    state.user_id, state.device_token = "owner", "token"
    cell.watcher = Mock()
    api = Mock()
    cell.replay_sync = runner.ReplaySyncController(cfg=cfg, state=state, cell=cell,
                                                   stop_event=threading.Event(), api_factory=lambda **kw: api)
    runner._request_desktop_resync(cfg, state, cell)
    cell.replay_sync._thread.join(2)
    api.start_replay_sync.assert_not_called()
    api.mark_replay_archive_resync_started.assert_not_called()
    assert cell.ui.health.facts().archive_missing == 12 and _archive_rows(cell)
