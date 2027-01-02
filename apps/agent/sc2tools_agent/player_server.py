"""Which Battle.net server the player is on, learned from their own games.

The running game never says which server it is connected to. The player's own
handle in a replay does: ``2-S2-1-267727`` starts with a 2, so Europe. The
live bridge starts with the handle of the newest game this PC knows and then
gets the handle of each newer live upload.

The display name is never used for this, because a player can have the same
name on several servers. Nothing shows a switch before the first game on the
new server is uploaded, so the live view still has the old server during
that game.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
import logging
from pathlib import Path
from typing import TYPE_CHECKING, Any, Callable, Optional

from .recent_games import parse_time
from .regions import region_from_toon_handle
from .replay_pipeline import _toon_handle_from_path
from .state import _STATE_SAVE_LOCK, AgentState, save_state

if TYPE_CHECKING:
    from .live import LiveBridge

log = logging.getLogger(__name__)


def _played_at(text: object) -> Optional[datetime]:
    """The date a game id starts with (or a saved one), if it can be used.

    A PC clock that once ran ahead must not outrank every later game.
    """
    played = parse_time(text.split("|", 1)[0]) if isinstance(text, str) else None
    return played if played and played <= datetime.now(timezone.utc) + timedelta(days=1) else None


def last_known_toon_handle(state: AgentState) -> Optional[str]:
    """The player's own handle in the newest game this PC knows, if any.

    Live uploads save it. The upload index adds the games from before that and
    the ones uploaded later from the history, because StarCraft II names a
    replay's folder after the handle. The answer is kept in ``state``.
    """
    with _STATE_SAVE_LOCK:
        newest = _played_at(state.last_known_toon_handle_at)
        games = [(_played_at(game_id), path) for game_id, path in state.path_by_game_id.items()]
        for played, path in sorted((game for game in games if game[0]), reverse=True):
            if newest and played <= newest:
                break
            handle = _toon_handle_from_path(Path(path))
            if region_from_toon_handle(handle):
                state.last_known_toon_handle = handle
                state.last_known_toon_handle_at = played.isoformat()
                break
        return state.last_known_toon_handle


def note_live_upload(
    state: AgentState,
    state_dir: Path,
    game: Any,
    bridge: Optional["LiveBridge"],
    *,
    save: Callable[[Path, AgentState], None] = save_state,
) -> None:
    """Give the live bridge the player's handle from a newer live upload.

    Runs on an upload worker. Only the newest known game counts: an old replay
    copied into the folder is a live upload too. A game resumed from a replay
    is not a newly played match, so it is left out as it is for the rating.
    """
    handle = getattr(game, "my_toon_handle", None)
    played = _played_at(getattr(game, "game_id", None))
    if (not region_from_toon_handle(handle) or not played
            or getattr(game, "is_resumed_from_replay", False) is True):
        return
    # Two workers can finish together. Compare, record and pass on as one
    # step, or the older game could reach the bridge last.
    with _STATE_SAVE_LOCK:
        before = state.last_known_toon_handle
        last_known_toon_handle(state)  # Counts what the history uploaded since.
        newest = _played_at(state.last_known_toon_handle_at)
        # This game is in the index by now, so its own date is no reason to
        # stop. The replay knows its handle better than the folder it is in.
        if newest and played < newest:
            return
        state.last_known_toon_handle = handle
        state.last_known_toon_handle_at = played.isoformat()
        if bridge is not None:
            bridge.set_user_toon_handle(handle)
        if handle == before:
            return  # A later date alone can wait for the next save.
        try:
            save(state_dir, state)
        except Exception:  # noqa: BLE001
            # The upload itself is done, and the next save carries this too.
            log.warning("last_known_toon_handle_save_failed", exc_info=True)


__all__ = ["last_known_toon_handle", "note_live_upload"]
