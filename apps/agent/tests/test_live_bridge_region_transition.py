"""Coverage for the live bridge's server / region transition handling.

Real-stream repro: a streamer switches SC2 servers (NA → EU) mid-
session. The local SC2 client's ``/game`` endpoint never exposes the
streamer's toon handle, so the bridge has to be told externally —
``runner.py`` calls ``set_user_toon_handle`` with the most recent
parsed ``myToonHandle`` from the upload pipeline.

The bridge must:

  1. Track the leading region byte across handle updates.
  2. On a real region transition (not the first observation), flag
     ``_pending_server_transition`` and clear ``_current`` so any
     in-flight Pulse callback for the prior server's match can't
     merge into a fresh context.
  3. On the next active-phase event, prepend a synthetic ``MENU`` +
     ``MATCH_LOADING`` pair so overlay clients clear stale state
     instead of jumping straight from a frozen previous game to a
     fresh ``MATCH_IN_PROGRESS``.

Without this, the Opponent / Scouting widgets keep the prior server's
opponent on the OBS scene until the streamer manually refreshes the
Browser Source.
"""

from __future__ import annotations

import threading
import time
from typing import Any, Dict, List, Optional

import pytest

from sc2tools_agent.live.bridge import LiveBridge
from sc2tools_agent.live.event_bus import EventBus
from sc2tools_agent.live.region import is_ladder_region, region_from_toon_handle
from sc2tools_agent.live.types import (
    LiveGameState,
    LiveLifecycleEvent,
    LiveLifecyclePhase,
    LivePlayer,
    LiveUIState,
    OpponentProfile,
)


class _StubPulseClient:
    def __init__(self, profile: Optional[OpponentProfile] = None) -> None:
        self.profile = profile

    def resolve(
        self,
        *,
        name: str,
        region: Optional[str] = None,
        race: Optional[str] = None,
    ) -> Optional[OpponentProfile]:
        return self.profile


def _loading_event(opp: str, game_key: str) -> LiveLifecycleEvent:
    return LiveLifecycleEvent(
        phase=LiveLifecyclePhase.MATCH_LOADING,
        ui_state=LiveUIState(active_screens=["ScreenLoading"]),
        game_state=LiveGameState(
            display_time=0.0,
            players=[
                LivePlayer(name="Streamer", type="user", race="Zerg",
                           result="Undecided"),
                LivePlayer(name=opp, type="user", race="Protoss",
                           result="Undecided"),
            ],
        ),
        game_key=game_key,
    )


def _in_progress_event(opp: str, game_key: str) -> LiveLifecycleEvent:
    return LiveLifecycleEvent(
        phase=LiveLifecyclePhase.MATCH_IN_PROGRESS,
        ui_state=LiveUIState(active_screens=[]),
        game_state=LiveGameState(
            display_time=10.0,
            players=[
                LivePlayer(name="Streamer", type="user", race="Zerg",
                           result="Undecided"),
                LivePlayer(name=opp, type="user", race="Protoss",
                           result="Undecided"),
            ],
        ),
        game_key=game_key,
    )


def test_region_helper_maps_leading_byte_to_label() -> None:
    """Sanity-check the helper since the bridge depends on it."""
    assert region_from_toon_handle("1-S2-1-12345") == "NA"
    assert region_from_toon_handle("2-S2-1-12345") == "EU"
    assert region_from_toon_handle("3-S2-1-12345") == "KR"
    assert region_from_toon_handle("5-S2-1-12345") == "CN"
    assert region_from_toon_handle("6-S2-1-12345") == "SEA"
    assert region_from_toon_handle("98-S2-1-30230") == "PTR"
    assert region_from_toon_handle("9-S2-1-12345") is None
    assert region_from_toon_handle(None) is None
    assert region_from_toon_handle("") is None


def test_ptr_is_not_a_ladder_region() -> None:
    """PTR is a server but has no SC2Pulse ladder to look players up on."""
    for label in ("NA", "EU", "KR", "CN", "SEA"):
        assert is_ladder_region(label) is True
    assert is_ladder_region("PTR") is False
    assert is_ladder_region("US") is False
    assert is_ladder_region(None) is False


def test_first_set_user_toon_handle_does_not_flag_transition() -> None:
    """The first observed handle is the baseline — there's nothing to
    transition from. The flag must remain False so the next match
    isn't surprised by a synthetic prelude."""
    lifecycle: EventBus[LiveLifecycleEvent] = EventBus()
    bridge = LiveBridge(
        lifecycle_bus=lifecycle, pulse=_StubPulseClient(),
    )
    bridge.set_user_toon_handle("1-S2-1-11111")
    assert bridge.current_user_region() == "NA"
    assert bridge._pending_server_transition is False


def test_same_region_handle_change_does_not_flag_transition() -> None:
    """Two NA toon handles for the same streamer (e.g. multi-account)
    must NOT flag a transition. Only the region byte matters."""
    lifecycle: EventBus[LiveLifecycleEvent] = EventBus()
    bridge = LiveBridge(
        lifecycle_bus=lifecycle, pulse=_StubPulseClient(),
    )
    bridge.set_user_toon_handle("1-S2-1-11111")
    bridge.set_user_toon_handle("1-S2-2-22222")
    assert bridge.current_user_region() == "NA"
    assert bridge._pending_server_transition is False


def test_region_change_clears_current_and_flags_transition() -> None:
    """NA → EU. The bridge must drop _current AND flag the pending
    transition for the next active-phase event."""
    lifecycle: EventBus[LiveLifecycleEvent] = EventBus()
    bridge = LiveBridge(
        lifecycle_bus=lifecycle, pulse=_StubPulseClient(),
    )
    bridge.start()
    try:
        bridge.set_user_toon_handle("1-S2-1-11111")
        # Seed a match so _current is non-None.
        lifecycle.publish(_loading_event("PriorOpp", "na-game"))
        assert bridge.current_game_key() == "na-game"
        # Server switch.
        bridge.set_user_toon_handle("2-S2-1-22222")
        assert bridge.current_user_region() == "EU"
        assert bridge._pending_server_transition is True
        # _current must be reset so the prior NA match can't bleed
        # into anything.
        assert bridge._current is None
    finally:
        bridge.stop()


def test_switch_to_ptr_flags_transition() -> None:
    """NA → PTR is a server switch: the prior NA opponent must not carry
    over into the first PTR match."""
    lifecycle: EventBus[LiveLifecycleEvent] = EventBus()
    bridge = LiveBridge(
        lifecycle_bus=lifecycle, pulse=_StubPulseClient(),
    )
    bridge.start()
    try:
        bridge.set_user_toon_handle("1-S2-1-11111")
        lifecycle.publish(_loading_event("PriorOpp", "na-game"))
        bridge.set_user_toon_handle("98-S2-1-30230")
        assert bridge.current_user_region() == "PTR"
        assert bridge._pending_server_transition is True
        assert bridge._current is None
    finally:
        bridge.stop()


def test_synthetic_menu_and_match_loading_prelude_emitted_after_region_change() -> None:
    """After a region switch, the next active-phase event must be
    preceded by a synthetic MENU + MATCH_LOADING pair so the overlay
    clients drop stale state and the gameKey-change effect fires."""
    lifecycle: EventBus[LiveLifecycleEvent] = EventBus()
    bridge = LiveBridge(
        lifecycle_bus=lifecycle, pulse=_StubPulseClient(),
    )
    seen: List[Dict[str, Any]] = []
    bridge.bus.subscribe(seen.append)
    bridge.start()
    try:
        bridge.set_user_toon_handle("1-S2-1-11111")
        lifecycle.publish(_loading_event("NA-Opp", "na-game"))
        # Drop the NA-game emit + any in-flight Pulse re-emit so the
        # transition-related events can be inspected in isolation.
        seen.clear()
        # Server transition.
        bridge.set_user_toon_handle("2-S2-1-22222")
        # New EU match — first event the bridge sees is
        # MATCH_IN_PROGRESS (e.g. a fast loading screen we missed).
        lifecycle.publish(_in_progress_event("EU-Opp", "eu-game"))
        # Expect: synthetic MENU, synthetic MATCH_LOADING,
        # then the original MATCH_IN_PROGRESS.
        phases = [env.get("phase") for env in seen]
        assert "menu" in phases
        assert "match_loading" in phases
        assert "match_in_progress" in phases
        # Order matters: MENU comes first, then MATCH_LOADING, then
        # the inbound MATCH_IN_PROGRESS.
        menu_idx = phases.index("menu")
        loading_idx = phases.index("match_loading")
        in_progress_idx = phases.index("match_in_progress")
        assert menu_idx < loading_idx < in_progress_idx
        # Both prelude envelopes carry synthetic=True.
        synthetic_phases = {
            env.get("phase") for env in seen if env.get("synthetic")
        }
        assert synthetic_phases == {"menu", "match_loading"}
        # The synthetic MATCH_LOADING carries the new game's key so
        # the overlay client's gameKey-change effect fires correctly.
        loading_env = next(
            e for e in seen if e.get("phase") == "match_loading"
        )
        assert loading_env.get("gameKey") == "eu-game"
        # After the prelude fires, the flag clears so a subsequent
        # tick of the same match doesn't re-emit it.
        assert bridge._pending_server_transition is False
    finally:
        bridge.stop()


def test_no_prelude_when_no_region_change() -> None:
    """The prelude path must be inert when the streamer stays on the
    same server. A normal MATCH_LOADING → MATCH_IN_PROGRESS sequence
    inside one match must not emit synthetic envelopes."""
    lifecycle: EventBus[LiveLifecycleEvent] = EventBus()
    bridge = LiveBridge(
        lifecycle_bus=lifecycle, pulse=_StubPulseClient(),
    )
    seen: List[Dict[str, Any]] = []
    bridge.bus.subscribe(seen.append)
    bridge.start()
    try:
        bridge.set_user_toon_handle("1-S2-1-11111")
        lifecycle.publish(_loading_event("Opp", "g1"))
        lifecycle.publish(_in_progress_event("Opp", "g1"))
        synthetic = [env for env in seen if env.get("synthetic")]
        assert synthetic == []
    finally:
        bridge.stop()


def test_inbound_match_loading_after_region_change_does_not_double_loading() -> None:
    """If the inbound event is ALREADY MATCH_LOADING, the prelude
    must skip the duplicate MATCH_LOADING — only the MENU prelude
    fires."""
    lifecycle: EventBus[LiveLifecycleEvent] = EventBus()
    bridge = LiveBridge(
        lifecycle_bus=lifecycle, pulse=_StubPulseClient(),
    )
    seen: List[Dict[str, Any]] = []
    bridge.bus.subscribe(seen.append)
    bridge.start()
    try:
        bridge.set_user_toon_handle("1-S2-1-11111")
        lifecycle.publish(_loading_event("NAOpp", "na-game"))
        seen.clear()
        bridge.set_user_toon_handle("2-S2-1-22222")
        lifecycle.publish(_loading_event("EUOpp", "eu-game"))
        phases = [env.get("phase") for env in seen]
        # Synthetic MENU + the inbound MATCH_LOADING (NOT a synthetic
        # second MATCH_LOADING).
        assert phases.count("match_loading") == 1
        # The MENU is synthetic.
        menu_envs = [e for e in seen if e.get("phase") == "menu"]
        assert menu_envs and menu_envs[0].get("synthetic") is True
    finally:
        bridge.stop()


def test_idle_or_menu_clears_pending_transition_flag() -> None:
    """A real MENU envelope (the streamer reached the main menu
    naturally) is the cleanest server-switch boundary. The bridge
    should drop the pending-transition flag so the next match isn't
    surprised by a redundant prelude on top of a real MENU."""
    lifecycle: EventBus[LiveLifecycleEvent] = EventBus()
    bridge = LiveBridge(
        lifecycle_bus=lifecycle, pulse=_StubPulseClient(),
    )
    bridge.start()
    try:
        bridge.set_user_toon_handle("1-S2-1-11111")
        bridge.set_user_toon_handle("2-S2-1-22222")
        assert bridge._pending_server_transition is True
        lifecycle.publish(LiveLifecycleEvent(phase=LiveLifecyclePhase.MENU))
        assert bridge._pending_server_transition is False
    finally:
        bridge.stop()


def test_clearing_handle_to_none_does_not_flag_transition() -> None:
    """A logout / replay-folder reset that clears the cached handle
    (handle=None) is NOT a server switch. The flag must stay False."""
    lifecycle: EventBus[LiveLifecycleEvent] = EventBus()
    bridge = LiveBridge(
        lifecycle_bus=lifecycle, pulse=_StubPulseClient(),
    )
    bridge.set_user_toon_handle("1-S2-1-11111")
    bridge.set_user_toon_handle(None)
    assert bridge._pending_server_transition is False


class _RecordingPulse(_StubPulseClient):
    """Keeps the server of every lookup."""

    def __init__(self) -> None:
        super().__init__()
        self.regions: List[Optional[str]] = []

    def resolve(
        self,
        *,
        name: str,
        region: Optional[str] = None,
        race: Optional[str] = None,
    ) -> Optional[OpponentProfile]:
        self.regions.append(region)
        if region == "NA":
            return OpponentProfile(name=name, region="NA", mmr=3000)
        return None


def _wait(predicate) -> bool:
    deadline = time.monotonic() + 3.0
    while time.monotonic() < deadline and not predicate():
        time.sleep(0.01)
    return predicate()


def test_switch_learned_during_a_match_keeps_that_match_going() -> None:
    """The previous game's replay can be uploaded late, when the match on
    screen is already on the new server. A synthetic MENU would end that
    match for the overlays; only its opponent lookup has to start over."""
    lifecycle: EventBus[LiveLifecycleEvent] = EventBus()
    pulse = _RecordingPulse()
    bridge = LiveBridge(
        lifecycle_bus=lifecycle, pulse=pulse,
        user_name_hint="Streamer", user_toon_handle="1-S2-1-11111",
    )
    seen: List[Dict[str, Any]] = []
    bridge.bus.subscribe(seen.append)
    bridge.start()
    try:
        lifecycle.publish(_loading_event("Opp", "g1"))
        assert _wait(lambda: any(
            (env.get("opponent") or {}).get("profile") for env in seen
        ))
        seen.clear()
        # Two late games in a row, each on another server.
        bridge.set_user_toon_handle("3-S2-1-33333")
        bridge.set_user_toon_handle("2-S2-1-22222")
        lifecycle.publish(_in_progress_event("Opp", "g1"))
        assert _wait(lambda: len(pulse.regions) == 2)
        lifecycle.publish(_in_progress_event("Opp", "g1"))
        assert pulse.regions == ["NA", "EU"]
        assert {env["phase"] for env in seen} == {"match_in_progress"}
        # The profile found on the old server is gone.
        assert [env["opponent"]["name"] for env in seen] == ["Opp"] * len(seen)
        assert not any(env["opponent"].get("profile") for env in seen)
    finally:
        bridge.stop()


def test_switch_learned_during_a_match_still_ends_it_with_its_opponent() -> None:
    lifecycle: EventBus[LiveLifecycleEvent] = EventBus()
    bridge = LiveBridge(
        lifecycle_bus=lifecycle, pulse=_StubPulseClient(),
        user_name_hint="Streamer", user_toon_handle="1-S2-1-11111",
    )
    seen: List[Dict[str, Any]] = []
    bridge.bus.subscribe(seen.append)
    bridge.start()
    try:
        lifecycle.publish(_loading_event("Opp", "g1"))
        seen.clear()
        bridge.set_user_toon_handle("2-S2-1-22222")
        lifecycle.publish(LiveLifecycleEvent(
            phase=LiveLifecyclePhase.MATCH_ENDED, game_key="g1",
        ))
        assert [env["phase"] for env in seen] == ["match_ended"]
        assert seen[0]["opponent"]["name"] == "Opp"
    finally:
        bridge.stop()


def test_switch_learned_while_a_match_is_being_set_up_does_not_interrupt_it() -> None:
    """The upload worker can report the switch between the prelude check
    and the match setup. The match then starts on the new server already,
    so its next update must not be preceded by a MENU."""
    lifecycle: EventBus[LiveLifecycleEvent] = EventBus()
    bridge = LiveBridge(
        lifecycle_bus=lifecycle, pulse=_StubPulseClient(),
        user_name_hint="Streamer", user_toon_handle="1-S2-1-11111",
    )
    seen: List[Dict[str, Any]] = []
    bridge.bus.subscribe(seen.append)
    bridge.start()
    try:
        check = bridge._maybe_emit_server_transition_prelude

        def check_then_switch(event: LiveLifecycleEvent) -> None:
            check(event)
            bridge.set_user_toon_handle("2-S2-1-22222")

        bridge._maybe_emit_server_transition_prelude = check_then_switch
        lifecycle.publish(_loading_event("EUOpp", "eu-game"))
        bridge._maybe_emit_server_transition_prelude = check
        lifecycle.publish(_in_progress_event("EUOpp", "eu-game"))
        assert bridge.current_user_region() == "EU"
        assert [env for env in seen if env.get("synthetic")] == []
    finally:
        bridge.stop()


@pytest.mark.parametrize(
    "phase", [LiveLifecyclePhase.MENU, LiveLifecyclePhase.IDLE],
)
def test_prelude_only_when_overlays_did_not_see_a_menu(
    phase: LiveLifecyclePhase,
) -> None:
    """Usually the player is back in the menu before the upload is done.
    A second MENU right before the next match has nothing to clear, and
    the cloud could receive it after the match's own loading screen."""
    lifecycle: EventBus[LiveLifecycleEvent] = EventBus()
    bridge = LiveBridge(
        lifecycle_bus=lifecycle, pulse=_StubPulseClient(),
        user_toon_handle="1-S2-1-11111",
    )
    seen: List[Dict[str, Any]] = []
    bridge.bus.subscribe(seen.append)
    bridge.start()
    try:
        lifecycle.publish(_loading_event("NAOpp", "na-game"))
        lifecycle.publish(LiveLifecycleEvent(phase=phase))
        bridge.set_user_toon_handle("2-S2-1-22222")
        lifecycle.publish(_loading_event("EUOpp", "eu-game"))
        assert [env["phase"] for env in seen] == [
            "match_loading", phase.value, "match_loading",
        ]
        assert not any(env.get("synthetic") for env in seen)
        # This time the next match starts without a menu in between.
        seen.clear()
        bridge.set_user_toon_handle("1-S2-1-11111")
        lifecycle.publish(_loading_event("NAOpp", "na-game-2"))
        assert [(env["phase"], env.get("synthetic")) for env in seen] == [
            ("menu", True), ("match_loading", None),
        ]
    finally:
        bridge.stop()


# ------------------------------------------- how sure the server is


def _shown(
    bridge: LiveBridge,
    lifecycle: EventBus[LiveLifecycleEvent],
    game_key: str,
) -> tuple:
    """Confidence and account of the opponent in the next envelopes."""
    seen: List[Dict[str, Any]] = []
    unsubscribe = bridge.bus.subscribe(seen.append)
    try:
        lifecycle.publish(_in_progress_event("Opp", game_key))
        assert _wait(lambda: any(env["opponent"].get("profile") for env in seen))
    finally:
        unsubscribe()
    opponent = [
        env["opponent"] for env in seen if env["opponent"].get("profile")
    ][-1]
    return opponent["profile"]["confidence"], opponent.get("toonHandle")


@pytest.mark.parametrize(("found", "guess", "exact"), [
    (1.0, (0.8, None), (1.0, "2-S2-1-777")),
    # A weaker match never counts as exact, and is not made stronger.
    (0.53, (0.53, None), (0.53, None)),
])
def test_only_a_game_of_this_session_makes_a_match_exact(
    found: float, guess: tuple, exact: tuple,
) -> None:
    """Confidence 1 and a handle make the cloud use that account's record,
    notes and channels. The player can have switched servers since the last
    known game, and someone else can have this name on the old one."""
    lifecycle: EventBus[LiveLifecycleEvent] = EventBus()
    bridge = LiveBridge(
        lifecycle_bus=lifecycle,
        pulse=_StubPulseClient(OpponentProfile(
            name="Opp", region="EU", mmr=4000, toon_handle="2-S2-1-777",
            confidence=found,
        )),
        user_name_hint="Streamer", user_toon_handle="2-S2-1-22222",
    )

    def report(phase: LiveLifecyclePhase) -> None:
        lifecycle.publish(LiveLifecycleEvent(phase=phase))

    def upload() -> None:
        bridge.set_user_toon_handle("2-S2-1-22222")

    bridge.start()
    try:
        # Uploaded before the poller reported anything about the game.
        upload()
        report(LiveLifecyclePhase.MENU)
        assert _shown(bridge, lifecycle, "first") == guess
        # The game before this one is uploaded while this one runs.
        upload()
        assert _shown(bridge, lifecycle, "first") == exact
        report(LiveLifecyclePhase.MENU)
        assert _shown(bridge, lifecycle, "second") == exact
        # StarCraft II is closed, and the last upload finishes after that.
        report(LiveLifecyclePhase.IDLE)
        assert _shown(bridge, lifecycle, "third") == guess
        report(LiveLifecyclePhase.IDLE)
        upload()
        assert _shown(bridge, lifecycle, "fourth") == guess
        # The score screen is the first thing the poller sees.
        report(LiveLifecyclePhase.IDLE)
        report(LiveLifecyclePhase.MATCH_ENDED)
        upload()
        assert _shown(bridge, lifecycle, "fifth") == exact
        # Without a handle there is no known server.
        bridge.set_user_toon_handle(None)
        assert _shown(bridge, lifecycle, "fifth") == guess
    finally:
        bridge.stop()
