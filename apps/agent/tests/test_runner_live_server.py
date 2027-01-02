"""Both start paths tell the live bridge which server the player is on.

The upload queue and the live bridge are the real ones. Everything around
them is inert: nothing polls StarCraft II, parses a replay or uses the network.
"""

from __future__ import annotations

from contextlib import contextmanager
from dataclasses import replace
import logging
import threading
from unittest.mock import Mock

import pytest

from sc2tools_agent import runner
from sc2tools_agent.live.types import LiveGameState, LiveLifecycleEvent, LiveLifecyclePhase, LivePlayer
from sc2tools_agent.state import AgentState, load_state
from tests.test_upload_queue import _cfg, _game, _StubApi, _wait_for


NA, EU, KR, PTR = "1-S2-1-111", "2-S2-1-222", "3-S2-1-333", "98-S2-1-444"

_INERT = (
    "BotLabController", "CloudTransport", "Heartbeat", "ImportController", "LiveClientPoller",
    "PeriodicMetricsLogger", "ReplaySyncController", "ReplayWatcher", "SocketClient", "Updater",
    "_Multiplexer", "_build_stream_service", "_ensure_player_handle", "_make_support_service",
    "_make_update_scheduler", "_push_feature_facts", "_start_desktop_history", "_start_pause_expiry",
    "_surface_replay_archive_prompt", "start_build_checkin",
)


class _Pulse:
    """Stands in for SC2Pulse and keeps the server every lookup asks for."""

    def __init__(self) -> None:
        self.asked = []

    def resolve(self, *, name, region=None, race=None):
        self.asked.append((name, region))
        return None


class _Agent:
    """The real parts of one started agent."""

    def __init__(self, tmp_path) -> None:
        self.tmp_path = tmp_path
        self.api, self.pulse = _StubApi(), _Pulse()
        self.upload = self.lifecycle = self.bridge = None

    def upload_game(self, handle, date, *, live=True) -> None:
        """Upload a game the way StarCraft II stores it, in the folder of its handle."""
        folder = self.tmp_path / handle / "Replays" / "Multiplayer"
        folder.mkdir(parents=True, exist_ok=True)
        job = _game(folder, f"{date[:10]}.SC2Replay", my_toon_handle=handle, date_iso=f"{date}Z")
        game = replace(job.game, game_id=f"{date}|Foo|Goldenaura|600")
        assert self.upload.submit(replace(job, game=game, priority=live))

    def play(self, game_key, opponent="SameName"):
        """Run one match and return the server asked for and what the overlays got."""
        seen, before = [], len(self.pulse.asked)
        unsubscribe = self.bridge.bus.subscribe(seen.append)
        self.lifecycle.publish(LiveLifecycleEvent(
            phase=LiveLifecyclePhase.MATCH_IN_PROGRESS, game_key=game_key,
            game_state=LiveGameState(display_time=5.0, players=[
                LivePlayer("Me", "user", "Zerg", "Undecided"),
                LivePlayer(opponent, "user", "Protoss", "Undecided"),
            ]),
        ))
        assert _wait_for(lambda: len(self.pulse.asked) > before)
        unsubscribe()
        assert self.pulse.asked[before:] == [(opponent, self.pulse.asked[-1][1])]
        return self.pulse.asked[-1][1], [(one["phase"], bool(one.get("synthetic"))) for one in seen]


@pytest.fixture(params=["desktop", "headless"])
def started(request, monkeypatch, tmp_path):
    """Start the agent the way the desktop window or ``--no-gui`` does."""
    agent = _Agent(tmp_path)
    build_queue, build_bridge = runner.UploadQueue, runner._build_live_bridge

    def linked_api(*, base_url, device_token):
        # The queue reports a game only for the account that is linked.
        agent.api.base_url, agent.api.device_token = base_url, device_token
        return agent.api

    def keep_queue(**options):
        agent.upload = build_queue(**options)
        return agent.upload

    def keep_bridge(**options):
        stack = build_bridge(**options)
        agent.lifecycle, agent.bridge = stack[0], stack[2]
        return stack

    for name in _INERT:
        monkeypatch.setattr(runner, name, Mock(name=name))
    monkeypatch.setattr(runner, "UploadQueue", keep_queue)
    monkeypatch.setattr(runner, "_build_live_bridge", keep_bridge)
    monkeypatch.setattr(runner, "ApiClient", linked_api)
    monkeypatch.setattr(runner, "PulseClient", lambda: agent.pulse)
    monkeypatch.setattr(runner, "_build_obs_switcher", lambda **_options: (None, None))
    monkeypatch.setattr(runner, "make_recompute_handlers", lambda **_options: (Mock(), Mock(), Mock()))
    monkeypatch.setattr(runner, "probe_analyzer", lambda: (True, ""))
    monkeypatch.setattr(runner, "_discover_replay_folders", lambda *_args: [])
    monkeypatch.setattr(runner, "resolve_player_handle", lambda *_args: "Me")
    monkeypatch.setattr(runner, "can_use_tray", lambda: False)

    @contextmanager
    def desktop(state):
        cell = runner._RuntimeCell()
        cell.gui = Mock(name="gui")
        runner._gui_boot_worker(
            cfg=_cfg(tmp_path), state=state, cell=cell, ui=Mock(name="ui"),
            stop_event=threading.Event(), log=logging.getLogger("test"), no_obs=True,
        )
        try:
            yield agent
        finally:
            agent.upload.stop()
            agent.bridge.stop()

    @contextmanager
    def headless(state):
        ready, leave = threading.Event(), threading.Event()
        console = Mock(name="console", wait_for_exit=lambda: (ready.set(), leave.wait(30)))
        monkeypatch.setattr(runner, "ConsoleUI", lambda: console)
        monkeypatch.setattr(runner, "load_state", lambda _folder: state)
        thread = threading.Thread(
            target=runner._run_headless, args=(_cfg(tmp_path), tmp_path), kwargs={"no_obs": True},
        )
        thread.start()
        try:
            assert ready.wait(10)
            yield agent
        finally:
            leave.set()
            thread.join(10)
            assert not thread.is_alive()

    return {"desktop": desktop, "headless": headless}[request.param]


def _state(handle=None, played=None, **values) -> AgentState:
    return AgentState(
        user_id="owner", device_token="token",
        last_known_toon_handle=handle, last_known_toon_handle_at=played, **values,
    )


@pytest.mark.parametrize("handle, server", [(EU, "EU"), (PTR, None), (None, None)])
def test_the_first_lookup_uses_the_last_known_server(started, handle, server) -> None:
    """The test realm has no ladder, so it gives no server to search on."""
    with started(_state(handle, handle and "2026-04-01T00:00:00")) as agent:
        asked, phases = agent.play("first-game")
    assert asked == server
    assert phases == [("match_in_progress", False)]


def test_the_first_start_after_the_update_uses_the_uploaded_games(started) -> None:
    """Nothing is saved yet, but the uploaded games' folders name the server."""
    games = {
        "2026-04-01T00:00:00|Foo|Goldenaura LE|600": rf"C:\SC2\Accounts\1\{EU}\Replays\Multiplayer\b.SC2Replay",
        "2026-03-01T00:00:00|Foo|Goldenaura LE|600": rf"C:\SC2\Accounts\1\{NA}\Replays\Multiplayer\a.SC2Replay",
    }
    with started(_state(path_by_game_id=games)) as agent:
        assert agent.play("first-game")[0] == "EU"


def test_a_newer_live_upload_moves_the_lookups_to_its_server(started, tmp_path) -> None:
    """The same opponent name exists on both servers."""
    with started(_state(NA, "2026-04-01T00:00:00")) as agent:
        assert agent.play("na-game")[0] == "NA"
        agent.upload_game(EU, "2026-04-02T00:00:00")
        assert _wait_for(lambda: agent.bridge.current_user_region() == "EU")
        asked, phases = agent.play("eu-game")
    assert asked == "EU"
    assert phases == [("menu", True), ("match_loading", True), ("match_in_progress", False)]
    assert load_state(tmp_path).last_known_toon_handle == EU


def test_older_and_history_uploads_leave_the_server_alone(started) -> None:
    with started(_state(NA, "2026-04-02T00:00:00")) as agent:
        # The worker starts a game only after it is done with the one before.
        for count, (handle, date, live) in enumerate([
            (EU, "2026-04-01T00:00:00", True),  # An old replay, copied in.
            (EU, "2026-04-05T00:00:00", False),  # From the history.
            (KR, "2026-04-03T00:00:00", True),  # Copied in, older than the history's newest.
            (NA, "2026-04-06T00:00:00", True),  # The game just played.
        ], 1):
            agent.upload_game(handle, date, live=live)
            assert _wait_for(lambda: len(agent.api.calls) == count)
        assert agent.play("next-game") == ("NA", [("match_in_progress", False)])
