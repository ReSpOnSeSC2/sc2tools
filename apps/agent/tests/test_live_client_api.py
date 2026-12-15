"""Unit tests for ``sc2tools_agent.live.client_api``.

These tests stub ``requests.Session.get`` so we never hit a real
``localhost:6119`` endpoint. We drive ``_tick_once`` directly so each
test asserts on a single state-machine step — the background-thread
``start()/stop()`` path is covered by a separate smoke test that runs
the full loop with a stubbed session.
"""

from __future__ import annotations

import json
from itertools import count
from typing import Any, List, Optional
from unittest.mock import MagicMock

import pytest
import requests

from sc2tools_agent.live.client_api import (
    ACTIVE_POLL_MISS_GRACE,
    DEFAULT_FAST_INTERVAL_SEC,
    DEFAULT_IDLE_BACKOFF_SEC,
    LiveClientPoller,
    PollerConfig,
)
from sc2tools_agent.live.event_bus import EventBus
from sc2tools_agent.live.types import (
    LiveLifecycleEvent,
    LiveLifecyclePhase,
    envelope_for,
)


def _ok(body: Any) -> MagicMock:
    """Build a 200-OK MagicMock response with the given JSON body."""
    m = MagicMock()
    m.status_code = 200
    m.text = json.dumps(body)
    m.json.return_value = body
    return m


def _bad_status(status: int) -> MagicMock:
    m = MagicMock()
    m.status_code = status
    m.text = ""
    m.json.side_effect = ValueError("no body")
    return m


@pytest.mark.parametrize("flag", ["isObserver", "is_observer", "sourceObserver", "sourceIsObserver", "source_is_observer"])
def test_explicit_source_observer_flag_survives_parse_and_blocks_team_roster(flag):
    from sc2tools_agent.team_roster import roster_candidate
    from tests.test_team_roster import snapshot

    payload = snapshot()["liveGame"]
    payload[flag] = True
    session = _StubSession()
    session.queue("http://localhost:6119/game", _ok(payload))
    poller, _seen = _make_poller(session)
    state = poller._fetch_game()
    assert state.is_observer is True
    envelope = envelope_for(LiveLifecycleEvent(phase=LiveLifecyclePhase.MATCH_IN_PROGRESS, captured_at=1000,
                                              game_state=state, game_key="observer-team"))
    assert envelope["isObserver"] is True
    assert roster_candidate({"paired": True, "liveGame": envelope}, now=1000) is None


def test_absent_observer_metadata_leaves_legacy_envelope_unchanged_and_preserves_optional_team_id():
    from tests.test_team_roster import snapshot

    payload = snapshot()["liveGame"]
    payload["players"][0]["teamId"] = 1
    payload["players"][1]["team"] = True
    session = _StubSession()
    session.queue("http://localhost:6119/game", _ok(payload))
    poller, _seen = _make_poller(session)
    state = poller._fetch_game()
    assert state.is_observer is False
    assert state.players[0].team_id == 1
    assert state.players[1].team_id is None
    envelope = envelope_for(LiveLifecycleEvent(phase=LiveLifecyclePhase.MATCH_IN_PROGRESS, game_state=state))
    assert "isObserver" not in envelope
    assert envelope["players"][0]["team_id"] == 1
    assert "team_id" not in envelope["players"][1]


class _StubSession:
    """Minimal stand-in for ``requests.Session`` whose ``.get`` returns
    queued responses or raises a queued exception per URL.

    Each URL accumulates a queue of responses; calling ``.get`` pops
    the next one. This lets a test drive multiple poll iterations
    against the same session with deterministic per-URL state.
    """

    def __init__(self) -> None:
        self._responses: dict[str, list[Any]] = {}

    def queue(self, url: str, response_or_exc: Any) -> None:
        self._responses.setdefault(url, []).append(response_or_exc)

    def get(self, url: str, *, timeout: float) -> Any:
        queue = self._responses.get(url) or []
        if not queue:
            raise AssertionError(f"no stubbed response for {url}")
        item = queue.pop(0)
        if isinstance(item, Exception):
            raise item
        return item


def _make_poller(
    session: _StubSession,
    *,
    user_name_hint: Optional[str] = None,
) -> tuple[LiveClientPoller, List[LiveLifecycleEvent]]:
    bus: EventBus[LiveLifecycleEvent] = EventBus()
    seen: List[LiveLifecycleEvent] = []
    bus.subscribe(seen.append)
    poller = LiveClientPoller(
        bus=bus,
        config=PollerConfig(
            base_url="http://localhost:6119",
            interval_sec=0.01,
            fast_interval_sec=0.005,
            idle_backoff_sec=0.05,
        ),
        session=session,  # type: ignore[arg-type]
        user_name_hint=user_name_hint,
    )
    return poller, seen


def _live_game(
    opponent: str,
    *,
    display_time: float,
    opponent_race: str = "Protoss",
    is_replay: bool = False,
) -> dict[str, Any]:
    return {
        "isReplay": is_replay,
        "displayTime": display_time,
        "players": [
            {"id": 1, "name": "Streamer#1", "type": "user",
             "race": "Zerg", "result": "Undecided"},
            {"id": 2, "name": opponent, "type": "user",
             "race": opponent_race, "result": "Undecided"},
        ],
    }


# ---------------------------------------------------------------- happy path


def test_match_loading_then_started_then_ended() -> None:
    """End-to-end state machine: a typical 1v1 ladder match.

    1. Loading screen, both players present.
    2. In-game, displayTime > 0.
    3. Match decided.

    Each of those should produce exactly ONE event on transition into
    that phase. No spurious duplicates."""
    session = _StubSession()

    # Tick 1: MATCH_LOADING
    session.queue(
        "http://localhost:6119/ui",
        _ok({"activeScreens": ["ScreenLoading"]}),
    )
    session.queue(
        "http://localhost:6119/game",
        _ok({
            "isReplay": False,
            "displayTime": 0.0,
            "players": [
                {"id": 1, "name": "Streamer#42", "type": "user",
                 "race": "Zerg", "result": "Undecided"},
                {"id": 2, "name": "OppPlayer", "type": "user",
                 "race": "Protoss", "result": "Undecided"},
            ],
        }),
    )

    # Tick 2: MATCH_STARTED (in-game, displayTime > 0)
    session.queue(
        "http://localhost:6119/ui",
        _ok({"activeScreens": []}),
    )
    session.queue(
        "http://localhost:6119/game",
        _ok({
            "isReplay": False,
            "displayTime": 2.5,
            "players": [
                {"id": 1, "name": "Streamer#42", "type": "user",
                 "race": "Zerg", "result": "Undecided"},
                {"id": 2, "name": "OppPlayer", "type": "user",
                 "race": "Protoss", "result": "Undecided"},
            ],
        }),
    )

    # Tick 3: MATCH_ENDED
    session.queue(
        "http://localhost:6119/ui",
        _ok({"activeScreens": ["ScreenScore"]}),
    )
    session.queue(
        "http://localhost:6119/game",
        _ok({
            "isReplay": False,
            "displayTime": 600.0,
            "players": [
                {"id": 1, "name": "Streamer#42", "type": "user",
                 "race": "Zerg", "result": "Victory"},
                {"id": 2, "name": "OppPlayer", "type": "user",
                 "race": "Protoss", "result": "Defeat"},
            ],
        }),
    )

    poller, seen = _make_poller(session)

    poller._tick_once()
    poller._last_phase = LiveLifecyclePhase.MATCH_LOADING
    poller._tick_once()
    poller._last_phase = LiveLifecyclePhase.MATCH_STARTED
    poller._tick_once()

    phases = [e.phase for e in seen]
    assert phases == [
        LiveLifecyclePhase.MATCH_LOADING,
        LiveLifecyclePhase.MATCH_STARTED,
        LiveLifecyclePhase.MATCH_ENDED,
    ]
    # game_key persists across the three events for the same match.
    keys = {e.game_key for e in seen}
    assert len(keys) == 1
    only_key = next(iter(keys))
    assert only_key is not None
    # Sorted player names are part of the key so the cloud can
    # reconcile against the post-game replay record.
    assert "OppPlayer" in only_key
    assert "Streamer#42" in only_key

    # MATCH_LOADING returns the fast interval.
    assert seen[0].game_state is not None
    assert seen[0].ui_state is not None
    assert seen[0].ui_state.is_loading


def test_idle_emitted_only_once_when_client_unreachable() -> None:
    """SC2 closed → connection refused → IDLE on the first tick, then
    silent on subsequent ticks until something changes."""
    session = _StubSession()
    # Three consecutive ticks of "client refuses connection".
    for _ in range(3):
        session.queue(
            "http://localhost:6119/ui",
            requests.ConnectionError("refused"),
        )
        # /game is never reached on those ticks because /ui short-
        # circuits the loop, but the stub queue is per-URL so we
        # don't need to enqueue /game responses here.

    poller, seen = _make_poller(session)
    phase, sleep_for = poller._tick_once()
    assert phase == LiveLifecyclePhase.IDLE
    # Sleep duration matches the configured idle back-off — for the
    # production default see ``DEFAULT_IDLE_BACKOFF_SEC`` (5 s, the
    # value the prompt calls for).
    assert sleep_for == pytest.approx(0.05, abs=1e-3)
    assert DEFAULT_IDLE_BACKOFF_SEC == pytest.approx(5.0)
    poller._last_phase = LiveLifecyclePhase.IDLE
    poller._tick_once()
    poller._tick_once()
    # Exactly ONE IDLE event despite three ticks — the rest were
    # suppressed because we were already in IDLE.
    assert [e.phase for e in seen] == [LiveLifecyclePhase.IDLE]


def test_in_progress_ticks_emitted_only_when_displaytime_advances() -> None:
    """The state machine emits IN_PROGRESS on every full-second
    advancement, not on every poll. Two consecutive polls at the same
    displayTime should produce a single IN_PROGRESS."""
    session = _StubSession()

    # Seed a MATCH_STARTED so subsequent ticks land on the
    # MATCH_IN_PROGRESS branch.
    session.queue(
        "http://localhost:6119/ui",
        _ok({"activeScreens": []}),
    )
    session.queue(
        "http://localhost:6119/game",
        _ok({
            "isReplay": False,
            "displayTime": 1.0,
            "players": [
                {"id": 1, "name": "Me", "type": "user", "race": "Zerg",
                 "result": "Undecided"},
                {"id": 2, "name": "Opp", "type": "user",
                 "race": "Terran", "result": "Undecided"},
            ],
        }),
    )

    # Tick 2: same displayTime → no IN_PROGRESS.
    session.queue(
        "http://localhost:6119/ui",
        _ok({"activeScreens": []}),
    )
    session.queue(
        "http://localhost:6119/game",
        _ok({
            "isReplay": False,
            "displayTime": 1.4,
            "players": [
                {"id": 1, "name": "Me", "type": "user", "race": "Zerg",
                 "result": "Undecided"},
                {"id": 2, "name": "Opp", "type": "user",
                 "race": "Terran", "result": "Undecided"},
            ],
        }),
    )

    # Tick 3: advanced > 1s → IN_PROGRESS emits.
    session.queue(
        "http://localhost:6119/ui",
        _ok({"activeScreens": []}),
    )
    session.queue(
        "http://localhost:6119/game",
        _ok({
            "isReplay": False,
            "displayTime": 5.0,
            "players": [
                {"id": 1, "name": "Me", "type": "user", "race": "Zerg",
                 "result": "Undecided"},
                {"id": 2, "name": "Opp", "type": "user",
                 "race": "Terran", "result": "Undecided"},
            ],
        }),
    )

    poller, seen = _make_poller(session)
    poller._tick_once()
    poller._last_phase = LiveLifecyclePhase.MATCH_STARTED
    poller._tick_once()
    poller._last_phase = LiveLifecyclePhase.MATCH_IN_PROGRESS
    poller._tick_once()

    phases = [e.phase for e in seen]
    assert phases == [
        LiveLifecyclePhase.MATCH_STARTED,
        LiveLifecyclePhase.MATCH_IN_PROGRESS,
    ]


def test_replay_session_emits_menu_not_match() -> None:
    """The streamer reviewing a vod must NOT trigger scouting widgets
    for the in-replay opponent."""
    session = _StubSession()
    session.queue(
        "http://localhost:6119/ui",
        _ok({"activeScreens": []}),
    )
    session.queue(
        "http://localhost:6119/game",
        _ok({
            "isReplay": True,
            "displayTime": 120.0,
            "players": [
                {"id": 1, "name": "PlayerA", "type": "user",
                 "race": "Zerg", "result": "Undecided"},
                {"id": 2, "name": "PlayerB", "type": "user",
                 "race": "Protoss", "result": "Undecided"},
            ],
        }),
    )
    poller, seen = _make_poller(session)
    poller._tick_once()
    assert [e.phase for e in seen] == [LiveLifecyclePhase.MENU]


def test_user_name_hint_picks_correct_opponent() -> None:
    """When the streamer's name is known, opponent_for picks the
    other ``user`` player instead of falling back to index ordering.

    The hint is the difference between the widget showing 'Streamer
    vs Streamer' (broken) and 'Streamer vs Opponent' (correct) when
    Blizzard happens to list the streamer second in /game."""
    from sc2tools_agent.live.types import LiveGameState, LivePlayer
    state = LiveGameState(
        players=[
            LivePlayer(name="OppPlayer", type="user", race="Zerg",
                       result="Undecided"),
            LivePlayer(name="Streamer", type="user", race="Protoss",
                       result="Undecided"),
        ],
    )
    user = state.user_for("Streamer")
    opp = state.opponent_for("Streamer")
    assert user is not None and user.name == "Streamer"
    assert user.race == "Protoss"
    assert opp is not None and opp.name == "OppPlayer"


def test_user_name_hint_matches_clan_tagged_battletag_stem() -> None:
    """Clan tag and #digits do not hide a uniquely named local row."""
    from sc2tools_agent.live.types import LiveGameState, LivePlayer
    state = LiveGameState(
        players=[
            LivePlayer(name="OppPlayer", type="user", race="Zerg",
                       result="Undecided"),
            LivePlayer(name="[Clan] Streamer#1234", type="user", race="Terran",
                       result="Undecided"),
        ],
    )
    user = state.user_for("streamer")
    opp = state.opponent_for("streamer")
    assert user is not None and user.name == "[Clan] Streamer#1234"
    assert user.race == "Terran"
    assert opp is not None and opp.name == "OppPlayer"


def test_clan_tag_normalization_does_not_guess_ambiguous_team_player() -> None:
    from sc2tools_agent.live.types import LiveGameState, LivePlayer
    state = LiveGameState(
        players=[
            LivePlayer(name="[One] Streamer", type="user", race="Zerg",
                       result="Undecided"),
            LivePlayer(name="[Two] Streamer", type="user", race="Terran",
                       result="Undecided"),
            LivePlayer(name="Opponent", type="user", race="Protoss",
                       result="Undecided"),
        ],
    )
    assert state.user_for("Streamer") is None
    assert state.opponent_for("Streamer") is None


def test_match_end_takes_priority_over_loading() -> None:
    """The match-end branch fires even if /ui still shows ScreenLoading
    — this is a paranoia case for a Blizzard schema oddity where the
    score screen briefly co-exists with leftover loading state."""
    session = _StubSession()
    session.queue(
        "http://localhost:6119/ui",
        _ok({"activeScreens": ["ScreenLoading", "ScreenScore"]}),
    )
    session.queue(
        "http://localhost:6119/game",
        _ok({
            "isReplay": False,
            "displayTime": 600.0,
            "players": [
                {"id": 1, "name": "Me", "type": "user", "race": "Zerg",
                 "result": "Victory"},
                {"id": 2, "name": "Opp", "type": "user",
                 "race": "Protoss", "result": "Defeat"},
            ],
        }),
    )
    poller, seen = _make_poller(session)
    poller._tick_once()
    assert [e.phase for e in seen] == [LiveLifecyclePhase.MATCH_ENDED]


@pytest.mark.parametrize("menu_screen", ["ScreenHome", "ScreenMenu", "ScreenHome/ScreenHome", "ScreenMenu/ScreenMenu"])
def test_first_decided_snapshot_on_menu_emits_result_before_retiring(
    menu_screen: str,
) -> None:
    """Leaving the score screen before a poll must not lose the final result."""
    session = _StubSession()
    active = _live_game("Opponent", display_time=5.0)
    decided = _live_game("Opponent", display_time=600.0)
    decided["players"][0]["result"] = "Victory"
    decided["players"][1]["result"] = "Defeat"
    for screens, game in [([], active), ([menu_screen], decided), ([menu_screen], decided)]:
        session.queue("http://localhost:6119/ui", _ok({"activeScreens": screens}))
        session.queue("http://localhost:6119/game", _ok(game))

    poller, seen = _make_poller(session)
    for expected in (
        LiveLifecyclePhase.MATCH_STARTED,
        LiveLifecyclePhase.MATCH_ENDED,
        LiveLifecyclePhase.MENU,
    ):
        phase, _ = poller._tick_once()
        assert phase == expected
        poller._last_phase = phase
    assert [event.phase for event in seen] == [
        LiveLifecyclePhase.MATCH_STARTED,
        LiveLifecyclePhase.MATCH_ENDED,
        LiveLifecyclePhase.MENU,
    ]
    assert seen[1].game_state is not None and seen[1].game_state.is_decided


@pytest.mark.parametrize("menu_screen", ["ScreenHome", "ScreenMenu", "ScreenHome/ScreenHome", "ScreenMenu/ScreenMenu"])
def test_cached_decided_game_retires_on_menu_without_resurrecting_during_loading(
    menu_screen: str,
) -> None:
    """Preserve the score result, then trust a definite menu over cached /game."""
    session = _StubSession()
    first_game = _live_game("OldOpponent", display_time=4.0)
    decided_game = _live_game("OldOpponent", display_time=600.0)
    decided_game["players"][0]["result"] = "Victory"
    decided_game["players"][1]["result"] = "Defeat"
    next_game = _live_game("NewOpponent", display_time=0.0)
    score_screens = ([
        "ScreenBackgroundSC2/ScreenBackgroundSC2",
        "ScreenNavigationSC2/ScreenNavigationSC2",
        "ScreenForegroundSC2/ScreenForegroundSC2",
        "ScreenScore/ScreenScore",
    ] if "/" in menu_screen else ["ScreenScore"])
    loading_screen = "ScreenLoading/ScreenLoading" if "/" in menu_screen else "ScreenLoading"
    observations = [
        ([], first_game),
        (score_screens, decided_game),
        (score_screens, decided_game),
        ([menu_screen], decided_game),
        ([menu_screen], decided_game),
        # SC2's next loading/UI snapshots can precede fresh /game data.
        ([loading_screen], decided_game),
        ([], decided_game),
        ([loading_screen], next_game),
        ([], {**next_game, "displayTime": 2.0}),
    ]
    for screens, game in observations:
        session.queue("http://localhost:6119/ui", _ok({"activeScreens": screens}))
        session.queue("http://localhost:6119/game", _ok(game))

    poller, seen = _make_poller(session, user_name_hint="Streamer#1")
    expected_phases = [
        LiveLifecyclePhase.MATCH_STARTED,
        LiveLifecyclePhase.MATCH_ENDED,
        LiveLifecyclePhase.MATCH_ENDED,
        LiveLifecyclePhase.MENU,
        LiveLifecyclePhase.MENU,
        LiveLifecyclePhase.MENU,
        LiveLifecyclePhase.MENU,
        LiveLifecyclePhase.MATCH_LOADING,
        LiveLifecyclePhase.MATCH_STARTED,
    ]
    for index, expected in enumerate(expected_phases):
        phase, sleep_for = poller._tick_once()
        assert phase == expected
        if index in {3, 4, 5, 6}:
            assert poller._current_game_key is None
            assert poller._match_started_at_ms is None
        if index == 5:
            assert sleep_for == poller._cfg.fast_interval_sec
        poller._last_phase = phase

    assert [event.phase for event in seen] == [
        LiveLifecyclePhase.MATCH_STARTED,
        LiveLifecyclePhase.MATCH_ENDED,
        LiveLifecyclePhase.MENU,
        LiveLifecyclePhase.MATCH_LOADING,
        LiveLifecyclePhase.MATCH_STARTED,
    ]
    assert seen[1].game_state is not None and seen[1].game_state.is_decided
    assert seen[1].ui_state.active_screens == score_screens
    assert seen[2].game_state is None
    assert seen[3].game_key != seen[0].game_key
    assert seen[3].game_key == seen[4].game_key
    assert "NewOpponent" in seen[3].game_key


@pytest.mark.parametrize("loading_screen", ["ScreenLoading", "ScreenLoading/ScreenLoading"])
def test_loading_phase_returns_fast_interval(loading_screen: str) -> None:
    """During MATCH_LOADING we want the next poll to fire ~250 ms later
    so we catch the loading→in-game transition quickly."""
    session = _StubSession()
    session.queue(
        "http://localhost:6119/ui",
        _ok({"activeScreens": [loading_screen]}),
    )
    session.queue(
        "http://localhost:6119/game",
        _ok({
            "isReplay": False,
            "displayTime": 0.0,
            "players": [
                {"id": 1, "name": "Me", "type": "user", "race": "Zerg",
                 "result": "Undecided"},
                {"id": 2, "name": "Opp", "type": "user",
                 "race": "Protoss", "result": "Undecided"},
            ],
        }),
    )
    poller, _seen = _make_poller(session)
    phase, sleep_for = poller._tick_once()
    assert phase == LiveLifecyclePhase.MATCH_LOADING
    # The configured fast interval in our test poller is 0.005;
    # we just check the value comes from the fast interval, not the
    # default.
    assert sleep_for == pytest.approx(0.005, abs=1e-4)
    # And the production default (in DEFAULT_FAST_INTERVAL_SEC) is the
    # 250 ms the prompt calls for.
    assert DEFAULT_FAST_INTERVAL_SEC == pytest.approx(0.25)


def test_qualified_loading_starts_new_match_after_cached_replay_data() -> None:
    """The observed qualified loading panel must prepopulate at displayTime zero."""
    session = _StubSession()
    old_game = _live_game("PreviousReplayOpponent", display_time=600.0, is_replay=True)
    old_game["players"][0]["result"] = "Victory"
    old_game["players"][1]["result"] = "Defeat"
    new_game = _live_game("NextLiveOpponent", display_time=0.0)
    score_screens = [
        "ScreenBackgroundSC2/ScreenBackgroundSC2",
        "ScreenNavigationSC2/ScreenNavigationSC2",
        "ScreenForegroundSC2/ScreenForegroundSC2",
        "ScreenScore/ScreenScore",
    ]
    observations = [
        (score_screens, old_game),
        (["ScreenLoading/ScreenLoading"], old_game),
        (["ScreenLoading/ScreenLoading"], new_game),
        ([], {**new_game, "displayTime": 3.0}),
    ]
    for screens, game in observations:
        session.queue("http://localhost:6119/ui", _ok({"activeScreens": screens}))
        session.queue("http://localhost:6119/game", _ok(game))
    poller, seen = _make_poller(session)
    for expected in (LiveLifecyclePhase.MENU, LiveLifecyclePhase.MENU,
                     LiveLifecyclePhase.MATCH_LOADING, LiveLifecyclePhase.MATCH_STARTED):
        phase, _ = poller._tick_once()
        assert phase == expected
        poller._last_phase = phase
    assert [event.phase for event in seen] == [
        LiveLifecyclePhase.MENU,
        LiveLifecyclePhase.MATCH_LOADING,
        LiveLifecyclePhase.MATCH_STARTED,
    ]
    assert seen[1].game_state.display_time == 0.0
    assert seen[1].ui_state.active_screens == ["ScreenLoading/ScreenLoading"]
    assert "NextLiveOpponent" in seen[1].game_key
    assert "PreviousReplayOpponent" not in seen[1].game_key


def test_malformed_json_treated_as_unreachable() -> None:
    """A garbled response from /ui should NOT crash the poller — it's
    indistinguishable from the client being mid-restart."""
    session = _StubSession()
    bad = MagicMock()
    bad.status_code = 200
    bad.text = "not json"
    bad.json.side_effect = ValueError("bad json")
    session.queue("http://localhost:6119/ui", bad)
    poller, seen = _make_poller(session)
    phase, _sleep = poller._tick_once()
    assert phase == LiveLifecyclePhase.IDLE
    assert [e.phase for e in seen] == [LiveLifecyclePhase.IDLE]


def test_set_user_name_hint_updates_field() -> None:
    """Public setter exists so ``runner.py`` can update the hint after
    the player_handle resolves."""
    poller, _seen = _make_poller(_StubSession())
    assert poller._user_name_hint is None
    poller.set_user_name_hint("MyHandle")
    assert poller._user_name_hint == "MyHandle"


def test_fast_back_to_back_match_synthesises_fresh_game_key() -> None:
    """Streamer regression: queueing the next ladder game immediately
    after a loss can put SC2 on the loading screen for less than one
    poll window (1 s default). The agent then jumps
    ``MATCH_ENDED → MATCH_STARTED`` directly — the loading screen was
    never observed. Pre-fix, the ``MATCH_STARTED`` branch's
    ``if _current_game_key is None`` guard kept the just-finished
    match's gameKey on the next match's envelope, the cloud +
    overlay treated game N+1 as a continuation of game N, and the
    streamer's OBS scene pinned the previous opponent through the
    entire next match. The fix clears the per-match identity when
    ``MATCH_ENDED`` first fires so every active-phase event for the
    NEXT match starts from a clean slate.
    """
    session = _StubSession()

    # Tick 1: Game N — loading screen, players seated.
    session.queue(
        "http://localhost:6119/ui",
        _ok({"activeScreens": ["ScreenLoading"]}),
    )
    session.queue(
        "http://localhost:6119/game",
        _ok({
            "isReplay": False,
            "displayTime": 0.0,
            "players": [
                {"id": 1, "name": "Streamer#1", "type": "user",
                 "race": "Zerg", "result": "Undecided"},
                {"id": 2, "name": "OppPlayerA", "type": "user",
                 "race": "Protoss", "result": "Undecided"},
            ],
        }),
    )

    # Tick 2: Game N — match ended (Defeat).
    session.queue(
        "http://localhost:6119/ui",
        _ok({"activeScreens": ["ScreenScore"]}),
    )
    session.queue(
        "http://localhost:6119/game",
        _ok({
            "isReplay": False,
            "displayTime": 420.0,
            "players": [
                {"id": 1, "name": "Streamer#1", "type": "user",
                 "race": "Zerg", "result": "Defeat"},
                {"id": 2, "name": "OppPlayerA", "type": "user",
                 "race": "Protoss", "result": "Victory"},
            ],
        }),
    )

    # Tick 3: Game N+1 — SC2 is already in the match before the agent
    # observes the loading screen. ``/ui`` no longer carries
    # ScreenLoading, the new opponent is on ``/game`` with
    # ``displayTime > 0`` and undecided result. This is the fast-
    # loading-screen path the pre-fix agent botched.
    session.queue(
        "http://localhost:6119/ui",
        _ok({"activeScreens": []}),
    )
    session.queue(
        "http://localhost:6119/game",
        _ok({
            "isReplay": False,
            "displayTime": 4.0,
            "players": [
                {"id": 1, "name": "Streamer#1", "type": "user",
                 "race": "Zerg", "result": "Undecided"},
                # DIFFERENT opponent for the new match — the cloud's
                # gameKey check downstream gets to see two distinct
                # ``sorted_names|started_at_ms`` values.
                {"id": 3, "name": "OppPlayerB", "type": "user",
                 "race": "Terran", "result": "Undecided"},
            ],
        }),
    )

    poller, seen = _make_poller(session, user_name_hint="Streamer#1")
    poller._tick_once()
    poller._last_phase = LiveLifecyclePhase.MATCH_LOADING
    poller._tick_once()
    poller._last_phase = LiveLifecyclePhase.MATCH_ENDED
    poller._tick_once()

    phases = [e.phase for e in seen]
    assert phases == [
        LiveLifecyclePhase.MATCH_LOADING,
        LiveLifecyclePhase.MATCH_ENDED,
        LiveLifecyclePhase.MATCH_STARTED,
    ]
    # Game N's MATCH_LOADING + MATCH_ENDED share a gameKey (same match).
    assert seen[0].game_key is not None
    assert seen[0].game_key == seen[1].game_key
    # Game N+1's MATCH_STARTED MUST carry a FRESH gameKey — this is
    # the regression. The pre-fix code emitted the same key as game N.
    assert seen[2].game_key is not None
    assert seen[2].game_key != seen[0].game_key
    # And the new key must derive from the new opponent's name so
    # the cloud's ``pickGameKey`` opp-name match path can correlate
    # the broker envelope with the post-game ingest.
    assert "OppPlayerB" in seen[2].game_key


def test_transient_game_failure_during_match_preserves_identity() -> None:
    """A one-poll ``/game`` outage must not clear live widgets.

    ``/ui`` remains authoritative enough to tell us gameplay is still
    visible. Preserve both the active phase and game key so recovery is
    emitted as the same match instead of a second MATCH_STARTED event.
    """
    session = _StubSession()
    game = _live_game(
        "OppPlayer",
        display_time=2.0,
        opponent_race="Terran",
    )

    session.queue("http://localhost:6119/ui", _ok({"activeScreens": []}))
    session.queue("http://localhost:6119/game", _ok(game))
    session.queue("http://localhost:6119/ui", _ok({"activeScreens": []}))
    session.queue(
        "http://localhost:6119/game",
        requests.Timeout("transient timeout"),
    )
    session.queue("http://localhost:6119/ui", _ok({"activeScreens": []}))
    session.queue(
        "http://localhost:6119/game",
        _ok({**game, "displayTime": 5.0}),
    )

    poller, seen = _make_poller(session, user_name_hint="Streamer#1")
    first_phase, _ = poller._tick_once()
    first_key = seen[0].game_key
    assert first_key is not None
    poller._last_phase = first_phase

    outage_phase, _ = poller._tick_once()
    assert outage_phase == LiveLifecyclePhase.MATCH_STARTED
    assert poller._current_game_key == first_key
    assert [event.phase for event in seen] == [
        LiveLifecyclePhase.MATCH_STARTED,
    ]
    poller._last_phase = outage_phase

    recovery_phase, _ = poller._tick_once()
    assert recovery_phase == LiveLifecyclePhase.MATCH_IN_PROGRESS
    assert [event.phase for event in seen] == [
        LiveLifecyclePhase.MATCH_STARTED,
        LiveLifecyclePhase.MATCH_IN_PROGRESS,
    ]
    assert seen[-1].game_key == first_key
    assert LiveLifecyclePhase.MENU not in [event.phase for event in seen]


@pytest.mark.parametrize("loading_screen", ["ScreenLoading", "ScreenLoading/ScreenLoading"])
def test_loading_screen_reappearing_during_match_keeps_game_key(
    monkeypatch, loading_screen: str,
) -> None:
    """Out-of-sync UI snapshots must not turn one game into several starts."""
    from sc2tools_agent.live import client_api

    # Force different timestamps if the poller incorrectly reseeds the key.
    timestamps = count(10.0, 10.0)
    monkeypatch.setattr(client_api.time, "time", lambda: next(timestamps))
    session = _StubSession()
    observations = [
        ([loading_screen], 0.0),
        ([], 2.0),
        ([], 3.0),
        ([loading_screen], 3.0),
        ([], 4.0),
        ([loading_screen], 0.0),
        ([], 5.0),
    ]
    for screens, display_time in observations:
        session.queue("http://localhost:6119/ui", _ok({"activeScreens": screens}))
        session.queue("http://localhost:6119/game", _ok(_live_game(
            "Opponent", display_time=display_time,
        )))
    poller, seen = _make_poller(session)
    for _ in observations:
        phase, _ = poller._tick_once()
        poller._last_phase = phase

    assert len({event.game_key for event in seen}) == 1
    assert seen[0].game_key is not None
    assert all(event.phase != LiveLifecyclePhase.MENU for event in seen)


@pytest.mark.parametrize("stale_loading_seen", [False, True])
def test_new_roster_loading_recovers_missed_match_boundary(
    stale_loading_seen: bool,
) -> None:
    """A different fully known opponent proves loading belongs to a new game."""
    previous = _live_game("OldOpponent", display_time=10.0)
    next_game = _live_game("NewOpponent", display_time=0.0)
    observations = [
        ([], previous),
        ([], {**previous, "displayTime": 11.0}),
        *([(["ScreenLoading"], previous)] if stale_loading_seen else []),
        (["ScreenLoading"], next_game),
        ([], {**next_game, "displayTime": 2.0}),
    ]
    session = _StubSession()
    for screens, game in observations:
        session.queue("http://localhost:6119/ui", _ok({"activeScreens": screens}))
        session.queue("http://localhost:6119/game", _ok(game))
    poller, seen = _make_poller(session)
    for _ in observations:
        phase, _ = poller._tick_once()
        poller._last_phase = phase

    assert seen[1].phase == LiveLifecyclePhase.MATCH_IN_PROGRESS
    assert seen[-2].phase == LiveLifecyclePhase.MATCH_LOADING
    assert seen[-2].game_state.opponent_for("Streamer#1").name == "NewOpponent"
    assert seen[-2].game_key != seen[0].game_key
    assert seen[-1].game_key == seen[-2].game_key
    assert "NewOpponent" in seen[-1].game_key


@pytest.mark.parametrize("initial_roster", [[], ["Streamer#1"], ["Streamer#1", ""]])
def test_loading_roster_filling_in_keeps_initial_identity(
    initial_roster: list[str],
) -> None:
    """Discovering missing player names is enrichment of the first match."""
    complete = _live_game("Opponent", display_time=0.0)
    incomplete = {
        **complete,
        "players": [
            {**complete["players"][index], "name": name}
            for index, name in enumerate(initial_roster)
        ],
    }
    observations = [
        (["ScreenLoading"], incomplete),
        (["ScreenLoading"], complete),
        ([], {**complete, "displayTime": 2.0}),
    ]
    session = _StubSession()
    for screens, game in observations:
        session.queue("http://localhost:6119/ui", _ok({"activeScreens": screens}))
        session.queue("http://localhost:6119/game", _ok(game))
    poller, seen = _make_poller(session)
    for _ in observations:
        phase, _ = poller._tick_once()
        poller._last_phase = phase

    assert len({event.game_key for event in seen}) == 1
    assert seen[-1].game_state.opponent_for("Streamer#1").name == "Opponent"


def test_loading_roster_normalizes_clan_case_and_order() -> None:
    """Cosmetic name changes cannot establish a new opponent or new match."""
    original = _live_game("[Clan] Opponent", display_time=10.0)
    cosmetic = {
        **original,
        "players": [
            {**original["players"][1], "name": "  opponent  "},
            {**original["players"][0], "name": "[OtherClan] STREAMER#1"},
        ],
    }
    observations = [
        ([], original),
        (["ScreenLoading"], cosmetic),
        ([], {**cosmetic, "displayTime": 11.0}),
    ]
    session = _StubSession()
    for screens, game in observations:
        session.queue("http://localhost:6119/ui", _ok({"activeScreens": screens}))
        session.queue("http://localhost:6119/game", _ok(game))
    poller, seen = _make_poller(session)
    for _ in observations:
        phase, _ = poller._tick_once()
        poller._last_phase = phase

    assert len({event.game_key for event in seen}) == 1


@pytest.mark.parametrize("screens", [[], ["ForegroundScreen"], ["ScreenUnknown/ScreenUnknown"]])
@pytest.mark.parametrize("started", [False, True])
def test_transient_zero_clock_preserves_active_match(
    screens: list[str], started: bool,
) -> None:
    """A loading/UI flip can arrive before /game has a usable clock."""
    session = _StubSession()
    observations = [
        (["ScreenLoading"], 0.0),
        *([([], 2.0)] if started else []),
        *[(screens, 0.0)] * ACTIVE_POLL_MISS_GRACE,
        ([], 4.0),
    ]
    for active_screens, display_time in observations:
        session.queue("http://localhost:6119/ui", _ok({"activeScreens": active_screens}))
        session.queue("http://localhost:6119/game", _ok(_live_game(
            "Opponent", display_time=display_time,
        )))
    poller, seen = _make_poller(session)
    phases = []
    for _ in observations:
        phase, _ = poller._tick_once()
        phases.append(phase)
        poller._last_phase = phase

    assert LiveLifecyclePhase.MENU not in phases
    assert len({event.game_key for event in seen}) == 1
    assert seen[0].game_key is not None
    assert seen[-1].game_state.display_time == 4.0
    assert poller._active_poll_misses == 0


@pytest.mark.parametrize("screens", [[], ["ForegroundScreen"], ["ScreenUnknown/ScreenUnknown"]])
def test_prolonged_zero_clock_with_known_roster_keeps_match_identity(
    monkeypatch, screens: list[str],
) -> None:
    """A healthy same-roster clock reset cannot activate one match twice."""
    from sc2tools_agent.live import client_api

    timestamps = count(10.0, 10.0)
    monkeypatch.setattr(client_api.time, "time", lambda: next(timestamps))
    session = _StubSession()
    observations = [
        (["ScreenLoading"], 0.0),
        ([], 2.0),
        *[(screens, 0.0)] * (ACTIVE_POLL_MISS_GRACE + 3),
        ([], 4.0),
    ]
    for active_screens, display_time in observations:
        session.queue("http://localhost:6119/ui", _ok({"activeScreens": active_screens}))
        session.queue("http://localhost:6119/game", _ok(_live_game(
            "Opponent", display_time=display_time,
        )))
    poller, seen = _make_poller(session)
    for _ in observations:
        phase, _ = poller._tick_once()
        poller._last_phase = phase

    assert [event.phase for event in seen] == [
        LiveLifecyclePhase.MATCH_LOADING,
        LiveLifecyclePhase.MATCH_STARTED,
        LiveLifecyclePhase.MATCH_IN_PROGRESS,
    ]
    assert len({event.game_key for event in seen}) == 1
    assert seen[0].game_key is not None
    assert poller._current_game_key == seen[0].game_key
    assert poller._active_poll_misses == 0


@pytest.mark.parametrize("zero_roster", [
    [], ["Streamer#1"], ["Streamer#1", ""], ["Streamer#1", "OtherOpponent"],
])
def test_zero_clock_without_known_roster_grace_remains_bounded(
    zero_roster: list[str],
) -> None:
    """Missing or changed player identity cannot indefinitely preserve a match."""
    session = _StubSession()
    complete = _live_game("Opponent", display_time=2.0)
    zero_clock = {
        **complete,
        "displayTime": 0.0,
        "players": [
            {**complete["players"][index], "name": name}
            for index, name in enumerate(zero_roster)
        ],
    }
    observations = [
        complete,
        *[zero_clock] * (ACTIVE_POLL_MISS_GRACE + 1),
    ]
    for game in observations:
        session.queue("http://localhost:6119/ui", _ok({"activeScreens": []}))
        session.queue("http://localhost:6119/game", _ok(game))
    poller, seen = _make_poller(session)
    phases = []
    for _ in observations:
        phase, _ = poller._tick_once()
        phases.append(phase)
        poller._last_phase = phase

    assert phases == [LiveLifecyclePhase.MATCH_STARTED] * (
        ACTIVE_POLL_MISS_GRACE + 1
    ) + [LiveLifecyclePhase.MENU]
    assert [event.phase for event in seen] == [
        LiveLifecyclePhase.MATCH_STARTED,
        LiveLifecyclePhase.MENU,
    ]
    assert poller._current_game_key is None


def test_zero_clock_before_healthy_gameplay_grace_remains_bounded() -> None:
    """A loading-only roster has not yet established healthy gameplay."""
    session = _StubSession()
    observations = [
        ["ScreenLoading"],
        *[[]] * (ACTIVE_POLL_MISS_GRACE + 1),
    ]
    for screens in observations:
        session.queue("http://localhost:6119/ui", _ok({"activeScreens": screens}))
        session.queue("http://localhost:6119/game", _ok(_live_game(
            "Opponent", display_time=0.0,
        )))
    poller, seen = _make_poller(session)
    for _ in observations:
        phase, _ = poller._tick_once()
        poller._last_phase = phase

    assert [event.phase for event in seen] == [
        LiveLifecyclePhase.MATCH_LOADING,
        LiveLifecyclePhase.MENU,
    ]
    assert poller._current_game_key is None


def test_definite_menu_after_zero_clock_gives_same_opponent_rematch_a_fresh_key(
    monkeypatch,
) -> None:
    """Known zero-clock data must not mask an explicit menu boundary."""
    from sc2tools_agent.live import client_api

    timestamps = count(10.0, 10.0)
    monkeypatch.setattr(client_api.time, "time", lambda: next(timestamps))
    session = _StubSession()
    observations = [
        ([], 2.0),
        *[([], 0.0)] * (ACTIVE_POLL_MISS_GRACE + 3),
        (["ScreenMenu"], 0.0),
        ([], 2.0),
    ]
    for screens, display_time in observations:
        session.queue("http://localhost:6119/ui", _ok({"activeScreens": screens}))
        session.queue("http://localhost:6119/game", _ok(_live_game(
            "Opponent", display_time=display_time,
        )))
    poller, seen = _make_poller(session)
    for _ in observations:
        phase, _ = poller._tick_once()
        poller._last_phase = phase

    assert [event.phase for event in seen] == [
        LiveLifecyclePhase.MATCH_STARTED,
        LiveLifecyclePhase.MENU,
        LiveLifecyclePhase.MATCH_STARTED,
    ]
    assert seen[0].game_key is not None
    assert seen[1].game_key == seen[0].game_key
    assert seen[2].game_key != seen[0].game_key


@pytest.mark.parametrize("loading_seen", [False, True])
def test_confirmed_end_gives_fast_same_opponent_rematch_a_fresh_key(
    monkeypatch, loading_seen: bool,
) -> None:
    """A real end boundary rotates identity even when both names repeat."""
    from sc2tools_agent.live import client_api

    timestamps = count(10.0, 10.0)
    monkeypatch.setattr(client_api.time, "time", lambda: next(timestamps))
    decided = _live_game("Opponent", display_time=600.0)
    decided["players"][0]["result"] = "Victory"
    decided["players"][1]["result"] = "Defeat"
    observations = [
        ([], _live_game("Opponent", display_time=2.0)),
        *[([], _live_game("Opponent", display_time=0.0))]
        * (ACTIVE_POLL_MISS_GRACE + 3),
        (["ScreenScore"], decided),
        *([(["ScreenLoading"], _live_game("Opponent", display_time=0.0))]
          if loading_seen else []),
        ([], _live_game("Opponent", display_time=2.0)),
    ]
    session = _StubSession()
    for screens, game in observations:
        session.queue("http://localhost:6119/ui", _ok({"activeScreens": screens}))
        session.queue("http://localhost:6119/game", _ok(game))
    poller, seen = _make_poller(session)
    for _ in observations:
        phase, _ = poller._tick_once()
        poller._last_phase = phase

    assert seen[1].phase == LiveLifecyclePhase.MATCH_ENDED
    assert seen[1].game_key == seen[0].game_key
    assert seen[-1].phase == LiveLifecyclePhase.MATCH_STARTED
    assert seen[-1].game_key != seen[0].game_key
    if loading_seen:
        assert seen[-2].game_key == seen[-1].game_key


@pytest.mark.parametrize("menu_screen", ["ScreenScore", "ScreenMenu"])
def test_missing_game_on_definite_menu_clears_match_identity(
    menu_screen: str,
) -> None:
    """A definite non-game UI can safely clear a stale match identity."""
    session = _StubSession()
    first_game = _live_game("OppPlayerA", display_time=4.0)
    next_game = _live_game(
        "OppPlayerB",
        display_time=3.0,
        opponent_race="Terran",
    )

    session.queue("http://localhost:6119/ui", _ok({"activeScreens": []}))
    session.queue("http://localhost:6119/game", _ok(first_game))
    session.queue(
        "http://localhost:6119/ui",
        _ok({"activeScreens": [menu_screen]}),
    )
    session.queue("http://localhost:6119/game", _bad_status(503))
    session.queue("http://localhost:6119/ui", _ok({"activeScreens": []}))
    session.queue("http://localhost:6119/game", _ok(next_game))

    poller, seen = _make_poller(session, user_name_hint="Streamer#1")
    first_phase, _ = poller._tick_once()
    first_key = seen[0].game_key
    assert first_key is not None
    poller._last_phase = first_phase

    menu_phase, _ = poller._tick_once()
    assert menu_phase == LiveLifecyclePhase.MENU
    assert seen[-1].phase == LiveLifecyclePhase.MENU
    assert poller._current_game_key is None
    assert poller._match_started_at_ms is None
    poller._last_phase = menu_phase

    next_phase, _ = poller._tick_once()
    assert next_phase == LiveLifecyclePhase.MATCH_STARTED
    assert seen[-1].game_key is not None
    assert seen[-1].game_key != first_key
    assert "OppPlayerB" in seen[-1].game_key


def test_replay_menu_transition_clears_match_identity() -> None:
    """Opening a replay after a match must retire the live match key."""
    session = _StubSession()
    session.queue("http://localhost:6119/ui", _ok({"activeScreens": []}))
    session.queue(
        "http://localhost:6119/game",
        _ok(_live_game("OppPlayer", display_time=2.0)),
    )
    session.queue("http://localhost:6119/ui", _ok({"activeScreens": []}))
    session.queue(
        "http://localhost:6119/game",
        _ok(_live_game(
            "ReplayPlayer",
            display_time=100.0,
            is_replay=True,
        )),
    )

    poller, seen = _make_poller(session, user_name_hint="Streamer#1")
    first_phase, _ = poller._tick_once()
    assert poller._current_game_key is not None
    poller._last_phase = first_phase

    replay_phase, _ = poller._tick_once()
    assert replay_phase == LiveLifecyclePhase.MENU
    assert [event.phase for event in seen] == [
        LiveLifecyclePhase.MATCH_STARTED,
        LiveLifecyclePhase.MENU,
    ]
    assert poller._current_game_key is None
    assert poller._match_started_at_ms is None
    assert poller._last_in_progress_display_time == -1.0


# ------------------------------------------------- loading roster re-emits


def _drive(observations: list) -> tuple[LiveClientPoller, List[LiveLifecycleEvent]]:
    session = _StubSession()
    for screens, game in observations:
        session.queue("http://localhost:6119/ui", _ok({"activeScreens": screens}))
        session.queue("http://localhost:6119/game", _ok(game))
    poller, seen = _make_poller(session)
    for _ in observations:
        phase, _ = poller._tick_once()
        poller._last_phase = phase
    return poller, seen


def _with_roster(game: dict[str, Any], rows: list[tuple[str, str]]) -> dict[str, Any]:
    return {
        **game,
        "players": [
            {**game["players"][index], "name": name, "race": race}
            for index, (name, race) in enumerate(rows)
        ],
    }


def test_loading_roster_completion_re_emits_loading_under_the_same_key() -> None:
    """An empty loading roster that fills in announces the matchup once more."""
    complete = _live_game("Opponent", display_time=0.0)
    _poller, seen = _drive([
        (["ScreenLoading"], {**complete, "players": []}),
        (["ScreenLoading"], {**complete, "players": []}),
        (["ScreenLoading"], complete),
        (["ScreenLoading"], complete),
    ])

    assert [event.phase for event in seen] == [
        LiveLifecyclePhase.MATCH_LOADING,
        LiveLifecyclePhase.MATCH_LOADING,
    ]
    assert len({event.game_key for event in seen}) == 1
    assert seen[0].game_key.startswith("unknown|")
    assert seen[-1].game_state.opponent_for("Streamer#1").name == "Opponent"


def test_loading_races_becoming_concrete_re_emits_loading() -> None:
    """Complete names with ``?`` races are not yet a known matchup."""
    complete = _live_game("Opponent", display_time=0.0)
    unknown_races = _with_roster(complete, [("Streamer#1", "?"), ("Opponent", "?")])
    _poller, seen = _drive([
        (["ScreenLoading"], unknown_races),
        (["ScreenLoading"], unknown_races),
        (["ScreenLoading"], complete),
        ([], {**complete, "displayTime": 2.0}),
    ])

    assert [event.phase for event in seen] == [
        LiveLifecyclePhase.MATCH_LOADING,
        LiveLifecyclePhase.MATCH_LOADING,
        LiveLifecyclePhase.MATCH_STARTED,
    ]
    assert len({event.game_key for event in seen}) == 1
    assert [p.race for p in seen[1].game_state.players] == ["Zerg", "Protoss"]


@pytest.mark.parametrize("field", ["scaledRating", "scaled_rating", "mmr"])
def test_loading_rating_is_bound_to_opponent_and_never_shared_in_roster(field) -> None:
    game = _live_game("llllllllllll", display_time=0.0)
    rated = {**game, "players": [
        {**game["players"][1], field: 5223, "toonHandle": "2-S2-1-456"},
        {**game["players"][0], field: 5271, "toonHandle": "2-S2-1-123"},
    ]}
    _, events = _drive([
        (["ScreenLoading"], {**game, "players": []}),
        (["ScreenLoading"], _with_roster(game, [("Streamer#1", "?"), ("llllllllllll", "?")])),
        (["ScreenLoading"], game),
        (["ScreenLoading"], rated),
        (["ScreenLoading"], rated),
    ])
    assert len(events) == 4
    assert len({event.game_key for event in events}) == 1
    opponent = events[-1].game_state.opponent_for("Streamer#1")
    assert opponent.mmr == 5223
    assert opponent.toon_handle == "2-S2-1-456"
    for row in envelope_for(events[-1])["players"]:
        assert "mmr" not in row and "toon_handle" not in row


@pytest.mark.parametrize("value", [None, True, False, 0, -1, 10000, 5100.1, "6560", {}])
def test_loading_never_derives_mmr_or_identity_from_unrelated_fields(value) -> None:
    game = _live_game("llllllllllll", display_time=0.0)
    game["players"][1].update(mmr=value, toonHandle="456", rating=6560, highestLeague=7)
    _, events = _drive([(["ScreenLoading"], game)])
    opponent = events[0].game_state.opponent_for("Streamer#1")
    assert opponent.mmr is None and opponent.toon_handle is None


def test_loading_roster_complete_from_first_poll_emits_loading_once() -> None:
    complete = _live_game("Opponent", display_time=0.0)
    poller, seen = _drive([
        (["ScreenLoading"], complete),
        (["ScreenLoading"], complete),
        (["ScreenLoading"], _with_roster(complete, [
            ("[Clan] STREAMER#1", "zerg"), ("  opponent ", "Prot"),
        ])),
    ])

    assert [event.phase for event in seen] == [LiveLifecyclePhase.MATCH_LOADING]
    # The poller never anchors gameplay identity from loading telemetry.
    assert poller._current_player_roster is None


def test_loading_roster_regression_does_not_re_emit() -> None:
    """A snapshot that momentarily loses a race is noise, not news."""
    complete = _live_game("Opponent", display_time=0.0)
    _poller, seen = _drive([
        (["ScreenLoading"], complete),
        (["ScreenLoading"], _with_roster(complete, [
            ("Streamer#1", "?"), ("Opponent", "Protoss"),
        ])),
        (["ScreenLoading"], complete),
    ])

    assert [event.phase for event in seen] == [LiveLifecyclePhase.MATCH_LOADING]


def test_loading_re_emits_are_capped_per_match() -> None:
    from sc2tools_agent.live.client_api import MAX_LOADING_EMITS_PER_MATCH

    complete = _live_game("Opponent", display_time=0.0)
    steps = [
        {**complete, "players": []},
        _with_roster(complete, [("Streamer#1", "?")]),
        _with_roster(complete, [("Streamer#1", "Zerg")]),
        _with_roster(complete, [("Streamer#1", "Zerg"), ("Opponent", "?")]),
        complete,
    ]
    poller, seen = _drive([(["ScreenLoading"], game) for game in steps])

    assert len(seen) == MAX_LOADING_EMITS_PER_MATCH
    assert len({event.game_key for event in seen}) == 1

    # The cap is per match: the next game announces its roster again.
    poller._reset_match_state()
    assert poller._loading_identity is None
    assert poller._loading_emits == 0


# ------------------------------------------------ key stamp of a late start


def test_first_sight_mid_match_backdates_the_key_to_the_match_start(monkeypatch) -> None:
    """Agent started (or loading missed) 3 minutes into a game: the key's
    stamp is the match start, so the replay still pairs with it."""
    from sc2tools_agent.live import client_api

    monkeypatch.setattr(client_api.time, "time", lambda: 1_790_000_500.0)
    poller, seen = _drive([([], _live_game("Opponent", display_time=180.0))])

    assert [event.phase for event in seen] == [LiveLifecyclePhase.MATCH_STARTED]
    stamp = int(seen[0].game_key.rsplit("|", 1)[1])
    assert stamp == 1_790_000_500_000 - 180_000
    assert poller._match_started_at_ms == stamp


def test_loading_seen_keeps_the_loading_stamp(monkeypatch) -> None:
    from sc2tools_agent.live import client_api

    monkeypatch.setattr(client_api.time, "time", lambda: 1_790_000_000.0)
    complete = _live_game("Opponent", display_time=0.0)
    _poller, seen = _drive([
        (["ScreenLoading"], complete),
        ([], {**complete, "displayTime": 2.0}),
    ])

    assert len({event.game_key for event in seen}) == 1
    assert seen[0].game_key.endswith("|1790000000000")


def test_first_sight_with_a_bogus_clock_never_stamps_the_future(monkeypatch) -> None:
    from sc2tools_agent.live import client_api

    monkeypatch.setattr(client_api.time, "time", lambda: 1_790_000_500.0)
    poller = _drive([([], _live_game("Opponent", display_time=0.5))])[0]
    assert poller._match_started_at_ms == 1_790_000_499_500
