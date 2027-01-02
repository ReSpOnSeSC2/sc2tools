"""The player's server comes from the handle in their newest known game."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from pathlib import Path
import threading
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from sc2tools_agent.player_server import last_known_toon_handle, note_live_upload
from sc2tools_agent.replay_pipeline import parse_replay_for_cloud_ex
from sc2tools_agent.state import _STATE_SAVE_LOCK, AgentState, load_state


REPLAY = Path(__file__).resolve().parents[2] / "replay-engine/tests/fixtures/replays/warpgate_adept_tracking.SC2Replay"
NA, EU, KR, PTR = "1-S2-1-111", "2-S2-1-222", "3-S2-1-333", "98-S2-1-444"
MONDAY, TUESDAY, WEDNESDAY = "2026-04-06T20:00:00", "2026-04-07T20:00:00", "2026-04-08T20:00:00"


def _id(date):
    return f"{date}|Opponent|Goldenaura LE|600"


def _index(*games):
    """Uploaded games as ``state.path_by_game_id`` keeps them."""
    folder = "C:/SC2/Accounts/1/{}/Replays/Multiplayer/{}.SC2Replay"
    return {_id(date): str(Path(folder.format(handle or "My replays", number)))
            for number, (date, handle) in enumerate(games)}


def _game(handle=EU, date=TUESDAY, *, resumed=False):
    return SimpleNamespace(my_toon_handle=handle, game_id=_id(date), is_resumed_from_replay=resumed)


def _far_future() -> str:
    return (datetime.now(timezone.utc) + timedelta(days=400)).strftime("%Y-%m-%dT%H:%M:%S")


# ------------------------------------------------------------ at start


# The third value is the handle that has to win.
@pytest.mark.parametrize("saved, games, expected", [
    pytest.param(None, [], None, id="nothing known"),
    pytest.param((EU, TUESDAY), [], EU, id="saved only"),
    pytest.param(None, [(TUESDAY, EU), (WEDNESDAY, KR), (MONDAY, NA)], KR, id="newest upload, not the last entry"),
    pytest.param((EU, TUESDAY), [(MONDAY, NA)], EU, id="saved game is newer"),
    pytest.param((EU, TUESDAY), [(TUESDAY, NA)], EU, id="same game"),
    pytest.param((EU, TUESDAY), [(WEDNESDAY, NA)], NA, id="uploaded later from the history"),
    pytest.param(None, [(MONDAY, EU), (TUESDAY, None)], EU, id="newest game is in a folder without a handle"),
    pytest.param(None, [(MONDAY, EU), ("2026-04-07", "7-S2-1-9")], EU, id="unknown server"),
    pytest.param(None, [(MONDAY, EU), ("unknown", NA)], EU, id="game without a date"),
    pytest.param(None, [(MONDAY, NA), (TUESDAY, PTR)], PTR, id="test realm"),
])
def test_start_uses_the_newest_known_game(saved, games, expected) -> None:
    handle, played = saved or (None, None)
    state = AgentState(
        last_known_toon_handle=handle, last_known_toon_handle_at=played, path_by_game_id=_index(*games),
    )
    assert last_known_toon_handle(state) == expected
    # Reading it again finds the same answer.
    assert last_known_toon_handle(state) == expected


def test_a_game_from_the_future_never_outranks_a_real_one() -> None:
    """A PC clock that once ran ahead must not pin its server for months."""
    state = AgentState(
        last_known_toon_handle=NA, last_known_toon_handle_at=_far_future(),
        path_by_game_id=_index((_far_future(), NA), (TUESDAY, EU)),
    )
    assert last_known_toon_handle(state) == EU


def test_a_live_upload_has_to_be_newer_than_the_game_found_at_start(tmp_path: Path) -> None:
    state = AgentState(path_by_game_id=_index((TUESDAY, NA)))
    assert last_known_toon_handle(state) == NA
    bridge = Mock()
    note_live_upload(state, tmp_path, _game(EU, MONDAY), bridge)
    bridge.set_user_toon_handle.assert_not_called()
    assert last_known_toon_handle(state) == NA


def test_games_uploaded_from_the_history_since_then_count_too(tmp_path: Path) -> None:
    """A first import runs while the player copies in an old replay."""
    state, bridge = AgentState(), Mock()
    assert last_known_toon_handle(state) is None
    state.path_by_game_id.update(_index((WEDNESDAY, EU)))
    note_live_upload(state, tmp_path, _game(NA, TUESDAY), bridge)
    bridge.set_user_toon_handle.assert_not_called()
    assert last_known_toon_handle(state) == EU


# ------------------------------------------------------------ live uploads


def _known(handle=NA, played=MONDAY) -> AgentState:
    return AgentState(last_known_toon_handle=handle, last_known_toon_handle_at=played)


def test_a_newer_live_upload_reaches_the_bridge_and_the_next_start(tmp_path: Path) -> None:
    state, bridge = _known(), Mock()
    note_live_upload(state, tmp_path, _game(), bridge)
    bridge.set_user_toon_handle.assert_called_once_with(EU)
    restarted = load_state(tmp_path)
    assert last_known_toon_handle(restarted) == EU
    # The date is kept with it, so an older game still counts for nothing.
    note_live_upload(restarted, tmp_path, _game(NA, MONDAY), bridge)
    assert last_known_toon_handle(restarted) == EU


@pytest.mark.parametrize("folder", [EU, NA, None])
def test_the_replay_counts_more_than_the_folder_it_is_in(tmp_path: Path, folder) -> None:
    """The queue has put the game into the index before it reports it."""
    state, bridge = _known(), Mock()
    state.path_by_game_id.update(_index((TUESDAY, folder)))
    note_live_upload(state, tmp_path, _game(EU, TUESDAY), bridge)
    bridge.set_user_toon_handle.assert_called_once_with(EU)
    assert last_known_toon_handle(load_state(tmp_path)) == EU


def test_a_real_replay_has_its_date_and_server_where_they_are_expected(tmp_path: Path) -> None:
    pytest.importorskip("sc2reader")
    game, reason = parse_replay_for_cloud_ex(REPLAY, player_handle="ReSpOnSe", resolve_pulse=False)
    assert game is not None, reason
    state, bridge = AgentState(path_by_game_id={game.game_id: str(REPLAY)}), Mock()
    note_live_upload(state, tmp_path, game, bridge)
    bridge.set_user_toon_handle.assert_called_once_with(game.my_toon_handle)
    assert state.last_known_toon_handle_at == game.date_iso.replace("Z", "+00:00")


@pytest.mark.parametrize("game", [
    pytest.param(_game(date="2026-04-05T20:00:00"), id="older"),
    pytest.param(_game(date="unknown"), id="no date"),
    pytest.param(_game(date=_far_future()), id="future date"),
    pytest.param(_game(None), id="no handle"),
    pytest.param(_game("Player#123"), id="not a handle"),
    pytest.param(_game("7-S2-1-9"), id="unknown server"),
    pytest.param(_game(resumed=True), id="resumed from a replay"),
    pytest.param("game", id="not a game"),
])
def test_other_live_uploads_change_nothing(tmp_path: Path, game) -> None:
    state, bridge, save = _known(), Mock(), Mock()
    note_live_upload(state, tmp_path, game, bridge, save=save)
    bridge.set_user_toon_handle.assert_not_called()
    save.assert_not_called()
    assert (state.last_known_toon_handle, state.last_known_toon_handle_at) == (NA, MONDAY)


def test_the_first_known_game_needs_no_earlier_one(tmp_path: Path) -> None:
    state, bridge = AgentState(), Mock()
    note_live_upload(state, tmp_path, _game(PTR), bridge)
    bridge.set_user_toon_handle.assert_called_once_with(PTR)


def test_another_game_on_the_same_server_is_not_saved_by_itself(tmp_path: Path) -> None:
    """Most games change only the date, which later games are compared with."""
    state, bridge, save = _known(), Mock(), Mock()
    note_live_upload(state, tmp_path, _game(NA, WEDNESDAY), bridge, save=save)
    save.assert_not_called()
    note_live_upload(state, tmp_path, _game(EU, TUESDAY), bridge, save=save)
    assert state.last_known_toon_handle == NA


def test_a_failed_save_still_tells_the_bridge(tmp_path: Path, caplog) -> None:
    state, bridge = _known(), Mock()
    note_live_upload(state, tmp_path, _game(), bridge, save=Mock(side_effect=OSError("disk full")))
    bridge.set_user_toon_handle.assert_called_once_with(EU)
    assert "last_known_toon_handle_save_failed" in caplog.text


def test_without_a_live_bridge_the_handle_is_still_remembered(tmp_path: Path) -> None:
    """``--no-live`` today, live view tomorrow."""
    note_live_upload(_known(), tmp_path, _game(), None)
    assert last_known_toon_handle(load_state(tmp_path)) == EU


def test_two_workers_cannot_reach_the_bridge_in_the_wrong_order(tmp_path: Path) -> None:
    """A second upload worker waits until the first one's game is passed on."""
    others = []

    def second_worker():
        free = _STATE_SAVE_LOCK.acquire(blocking=False)
        if free:
            _STATE_SAVE_LOCK.release()
        others.append(free)

    def hand_over(_handle):
        worker = threading.Thread(target=second_worker)
        worker.start()
        worker.join(5)

    note_live_upload(_known(), tmp_path, _game(), SimpleNamespace(set_user_toon_handle=hand_over))
    assert others == [False]
