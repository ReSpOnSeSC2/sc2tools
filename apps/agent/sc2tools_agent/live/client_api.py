"""``LiveClientPoller`` — talks to Blizzard's local SC2 client API.

Blizzard's SC2 client exposes an undocumented but stable HTTP server
on ``http://localhost:6119`` whenever the game is running. Two
endpoints we care about:

* ``GET /game`` → ``{"isReplay": bool, "displayTime": float,
  "players": [{"id": int, "name": str, "type": "user"|"computer",
  "race": str, "result": "Undecided"|"Victory"|"Defeat"|"Tie"}, ...]}``
* ``GET /ui`` → ``{"activeScreens": ["ScreenLoading", ...]}``

Both endpoints are unauthenticated and localhost-only by design. They
have been used by community OBS overlays for years (e.g. SC2-OBS-Player-
Names, NS Stats Overlay) without breakage. Documented at
``https://us.forums.blizzard.com/en/sc2/`` only as community knowledge,
which is why the prompt is the canonical-spec for our use of them.

This module:

* Polls both endpoints on a 1 Hz interval (default; configurable).
* Quietly back-offs when the SC2 client isn't running (connection
  refused → 5 s back-off so we don't spam ``ConnectionRefusedError``
  retries during the typical "user has SC2 closed for hours" case).
* Coalesces transitions into typed ``LiveLifecycleEvent`` records via
  a small state machine and emits them onto the event bus.
* Synthesises a stable ``game_key`` from sorted player names + the
  match-start timestamp so the cloud can stitch live updates to the
  post-game replay record.

It does NOT do enrichment — that's the bridge's job (Phase 2+).
"""

from __future__ import annotations

import logging
import threading
import time
from dataclasses import dataclass
from typing import Any, Dict, Iterable, List, Optional

import requests

from .event_bus import EventBus
from .metrics import METRICS
from .types import (
    _normalise_player_name,
    LiveGameState,
    LiveLifecycleEvent,
    LiveLifecyclePhase,
    LivePlayer,
    LiveUIState,
    live_mmr,
    live_toon,
    normalise_live_race,
)

_log = logging.getLogger("sc2tools_agent.live.client_api")

DEFAULT_BASE_URL = "http://localhost:6119"
DEFAULT_INTERVAL_SEC = 1.0
# Mid-transition we briefly speed up so the loading-screen → in-game
# flip isn't quantised by a 1 Hz poll. Once the bridge has emitted
# MATCH_STARTED we drop back to the default interval.
DEFAULT_FAST_INTERVAL_SEC = 0.25
# When the SC2 client is unreachable (connection refused), back off so
# the agent doesn't burn CPU on retry storms while the user is away
# from the game. The reachable-then-unreachable case (e.g. SC2 crashed
# mid-match) is covered by the same back-off because the next poll
# also raises ConnectionError.
DEFAULT_IDLE_BACKOFF_SEC = 5.0
# Per-request HTTP timeout. The local API responds in under 5 ms when
# healthy; 2 s leaves headroom for a hung client without blocking the
# poll loop indefinitely.
REQUEST_TIMEOUT_SEC = 2.0
# One lost localhost poll must not look like a second game start. Heavy
# replay imports can briefly starve SC2 or the polling thread; preserve
# an active match through two consecutive misses before clearing it.
ACTIVE_POLL_MISS_GRACE = 2
# Loading can start with an empty or ``?``-race roster. Re-emit
# MATCH_LOADING (same key) as names, races and any ratings fill in so consumers see
# the matchup before the game starts, but bound the emits per match so
# a flickering roster cannot flood the bus.
MAX_LOADING_EMITS_PER_MATCH = 4
_LoadingIdentity = tuple[tuple[str, str, int, str], ...]

_ACTIVE_PHASES = frozenset({
    LiveLifecyclePhase.MATCH_LOADING,
    LiveLifecyclePhase.MATCH_STARTED,
    LiveLifecyclePhase.MATCH_IN_PROGRESS,
})


@dataclass(frozen=True)
class PollerConfig:
    """Tunables for the poller. Defaults are production-ready; tests
    pass tighter values to keep iterations fast."""

    base_url: str = DEFAULT_BASE_URL
    interval_sec: float = DEFAULT_INTERVAL_SEC
    fast_interval_sec: float = DEFAULT_FAST_INTERVAL_SEC
    idle_backoff_sec: float = DEFAULT_IDLE_BACKOFF_SEC
    request_timeout_sec: float = REQUEST_TIMEOUT_SEC


class LiveClientPoller:
    """Background thread that polls the SC2 client API and emits typed
    lifecycle events.

    Lifecycle:

    1. ``IDLE`` — SC2 not running / localhost:6119 refused. The bridge
       and downstream transports stay quiet; nothing is broadcast.
    2. ``MENU`` — SC2 running but the user is in a menu / browsing
       replays / on the home screen. Widgets clear.
    3. ``MATCH_LOADING`` — ``activeScreens`` includes ``ScreenLoading``
       AND ``/game`` already lists the opponent (Blizzard publishes
       both player names a few hundred ms before the loading screen
       finishes). Widgets render skeletons + opponent name + race.
    4. ``MATCH_STARTED`` — first poll where ``displayTime > 0`` and no
       result is decided. Widgets render full data.
    5. ``MATCH_IN_PROGRESS`` — periodic ticks while the game is live.
    6. ``MATCH_ENDED`` — first poll where any user player has a
       non-Undecided result. After this the poller drops to MENU as
       soon as ``activeScreens`` reports a non-game screen.
    """

    def __init__(
        self,
        bus: EventBus[LiveLifecycleEvent],
        *,
        config: Optional[PollerConfig] = None,
        session: Optional[requests.Session] = None,
        user_name_hint: Optional[str] = None,
        on_contact=None,
    ) -> None:
        self._bus = bus
        self._cfg = config or PollerConfig()
        # Shared session so connection-pooling kicks in — the keep-alive
        # connection to localhost is essentially free.
        self._session = session or requests.Session()
        self._user_name_hint = user_name_hint
        self._on_contact = on_contact
        self._stop = threading.Event()
        self._thread: Optional[threading.Thread] = None
        # State carried across polls so the state machine can detect
        # transitions instead of just emitting current state.
        # ``None`` means "never observed" — the first poll ALWAYS emits
        # so operators see "live bridge alive" in agent.log even when
        # the user boots the agent with SC2 closed.
        self._last_phase: Optional[LiveLifecyclePhase] = None
        self._current_game_key: Optional[str] = None
        self._match_started_at_ms: Optional[int] = None
        # Anchor a complete roster only once gameplay supplies healthy
        # telemetry. Loading can initially have no players or partial names.
        self._current_player_roster: Optional[tuple[str, ...]] = None
        # The last MATCH_IN_PROGRESS displayTime we emitted, so we can
        # de-duplicate identical ticks (the client API sometimes
        # repeats the same value within sub-second polls).
        self._last_in_progress_display_time: float = -1.0
        self._active_poll_misses = 0
        # (name, race, optional rating and toon) of the humans as of the last
        # MATCH_LOADING emit. Deliberately separate from
        # ``_current_player_roster``, which only healthy gameplay anchors.
        self._loading_identity: Optional[_LoadingIdentity] = None
        self._loading_emits = 0

    # ------------------------------------------------------------ control
    def start(self) -> None:
        if self._thread is not None and self._thread.is_alive():
            return
        self._stop.clear()
        self._thread = threading.Thread(
            target=self._loop,
            name="sc2tools-live-poller",
            daemon=True,
        )
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        thr = self._thread
        if thr is not None:
            thr.join(timeout=2.0)

    def set_user_name_hint(self, name: Optional[str]) -> None:
        """Update the streamer's display name so opponent picking is
        more reliable in 1v1 matches where both players are reported
        as ``user``. Called by the bridge once the player_handle is
        resolved (cloud profile / cache / auto-detect)."""
        self._user_name_hint = name

    # ------------------------------------------------------------ loop
    def _loop(self) -> None:
        log = _log
        while not self._stop.is_set():
            try:
                phase, sleep_for = self._tick_once()
            except Exception:  # noqa: BLE001
                # Defensive — anything raising past _tick_once means a
                # bug, not a transient network blip. Log and idle so
                # the agent doesn't spin in a tight error loop.
                log.exception("live_poller_tick_failed")
                phase, sleep_for = (
                    LiveLifecyclePhase.IDLE,
                    self._cfg.idle_backoff_sec,
                )
            # ``_tick_once`` returns the *desired* sleep based on the
            # phase it just observed (idle/menu use the default, mid-
            # transition uses fast_interval). Block on the stop event
            # so ``stop()`` is responsive within the sleep window.
            if self._stop.wait(sleep_for):
                return
            # Track last_phase for the next tick's transition detection.
            self._last_phase = phase

    def _tick_once(self) -> tuple[LiveLifecyclePhase, float]:
        """Single poll iteration. Returns (observed phase, sleep duration)."""
        ui = self._fetch_ui()
        if ui is None:
            preserved = self._preserve_active_on_transient_miss()
            if preserved is not None:
                return preserved
            # Client unreachable. Emit IDLE only on the transition
            # away from a previously-active phase so the bus doesn't
            # see a heartbeat-style flood while SC2 is closed.
            if self._last_phase != LiveLifecyclePhase.IDLE:
                self._emit_simple(LiveLifecyclePhase.IDLE)
                # Also clear per-game state so a relaunch starts clean.
                self._reset_match_state()
            return LiveLifecyclePhase.IDLE, self._cfg.idle_backoff_sec

        game = self._fetch_game()
        if game is None:
            if ui.is_loading or ui.is_in_match:
                preserved = self._preserve_active_on_transient_miss()
                if preserved is not None:
                    return preserved
                if self._last_phase not in _ACTIVE_PHASES:
                    phase = self._last_phase or LiveLifecyclePhase.MENU
                    return phase, self._cfg.fast_interval_sec
            # Either the UI is definitely outside a match, or the
            # active-miss grace was exhausted. Clear the widgets and
            # retire this match identity before polling again.
            if self._last_phase != LiveLifecyclePhase.MENU:
                self._emit(
                    LiveLifecyclePhase.MENU,
                    ui_state=ui,
                    game_state=None,
                )
            self._reset_match_state()
            return LiveLifecyclePhase.MENU, self._cfg.interval_sec

        # Replay sessions: explicitly do NOT push to the bridge. The
        # streamer reviewing a vod doesn't want fake "scouting" widgets
        # appearing for the in-replay opponent.
        if game.is_replay or game.is_observer:
            if self._last_phase != LiveLifecyclePhase.MENU:
                self._emit(
                    LiveLifecyclePhase.MENU,
                    ui_state=ui,
                    game_state=game,
                )
            self._reset_match_state()
            return LiveLifecyclePhase.MENU, self._cfg.interval_sec

        # Match end takes priority over loading / in-progress: if any
        # user player has a decided result, that's the final state for
        # this match.
        if game.is_decided:
            # /game can retain the completed match after /ui leaves the
            # score screen. Once retired to MENU, wait for fresh undecided
            # telemetry instead of resurrecting that result during loading.
            if self._last_phase == LiveLifecyclePhase.MENU:
                return (
                    LiveLifecyclePhase.MENU,
                    self._cfg.fast_interval_sec if ui.is_loading else self._cfg.interval_sec,
                )
            if (
                self._last_phase == LiveLifecyclePhase.MATCH_ENDED
                and not ui.is_loading
                and not ui.is_in_match
                and not ui.is_score_screen
            ):
                self._emit(
                    LiveLifecyclePhase.MENU,
                    ui_state=ui,
                    game_state=None,
                )
                self._reset_match_state()
                return LiveLifecyclePhase.MENU, self._cfg.interval_sec
            if self._last_phase != LiveLifecyclePhase.MATCH_ENDED:
                self._emit(
                    LiveLifecyclePhase.MATCH_ENDED,
                    ui_state=ui,
                    game_state=game,
                )
                # Clear the per-match identity so the FOLLOWING match
                # synthesises a fresh ``game_key`` regardless of which
                # active-phase event fires first. Without this, a
                # streamer who queues back-to-back fast enough that
                # SC2's loading screen flips by inside one poll window
                # would land on ``MATCH_STARTED`` for game N+1 with
                # the just-finished game's key still set — the
                # ``MATCH_STARTED`` branch only synthesises a key
                # when ``_current_game_key is None``. The
                # consequence on the wire is that the cloud + the
                # overlay client both treat game N+1 as a continuation
                # of game N (same gameKey), so
                # ``useClearStalePostGameOnGameKeyChange`` never fires
                # and the streamer sees the previous opponent pinned
                # to the OBS scene through the whole next match (the
                # scouting widget then suppresses itself because
                # ``live.result`` is still set from game N's post-game
                # payload). Clearing here makes the synthesis branches
                # see a clean slate for any subsequent active-phase
                # event — MATCH_LOADING / MATCH_STARTED /
                # MATCH_IN_PROGRESS take the ``is None`` branch which
                # now flips back into "true" the moment a match ends.
                self._reset_match_state()
            return LiveLifecyclePhase.MATCH_ENDED, self._cfg.interval_sec

        if ui.is_loading:
            # Loading screen with at least the opponent on /game. The
            # earliest moment widgets can pre-populate. Use the fast
            # interval so we catch the loading→in-game flip within
            # ~250 ms of it happening.
            self._active_poll_misses = 0
            roster = _fully_known_player_roster(game.players)
            if (
                self._current_player_roster is not None
                and roster is not None
                and len(roster) == len(self._current_player_roster)
                and roster != self._current_player_roster
            ):
                # A changed complete roster recovers a real next match
                # even when every end/menu snapshot fell between polls.
                self._reset_match_state()
            new_identity = self._current_game_key is None
            if new_identity:
                # /ui and /game are separate snapshots, so loading can
                # briefly reappear without a new match. Retain the key
                # unless a boundary or a changed known roster retired it.
                self._match_started_at_ms = int(time.time() * 1000)
                self._current_game_key = _synthesise_game_key(
                    players=game.players,
                    started_at_ms=self._match_started_at_ms,
                )
                self._last_in_progress_display_time = -1.0
            loading_identity = _loading_identity(game.players)
            if new_identity or self._last_phase != LiveLifecyclePhase.MATCH_LOADING:
                self._emit_loading(ui, game, loading_identity)
            elif (
                self._loading_emits < MAX_LOADING_EMITS_PER_MATCH
                and _loading_identity_progressed(
                    self._loading_identity, loading_identity,
                )
            ):
                # Same match, more of the roster is known: re-announce it
                # under the unchanged key so the matchup reaches consumers
                # during loading instead of at MATCH_STARTED.
                self._emit_loading(ui, game, loading_identity)
            return LiveLifecyclePhase.MATCH_LOADING, self._cfg.fast_interval_sec

        if ui.is_in_match and game.display_time > 0:
            # First poll inside the match → MATCH_STARTED. Subsequent
            # polls → MATCH_IN_PROGRESS so consumers can distinguish
            # "just transitioned" from "still going".
            self._active_poll_misses = 0
            if self._current_player_roster is None:
                self._current_player_roster = _fully_known_player_roster(game.players)
            if self._last_phase != LiveLifecyclePhase.MATCH_STARTED \
                    and self._last_phase != LiveLifecyclePhase.MATCH_IN_PROGRESS:
                # We came from MENU/IDLE/LOADING — seed the game_key
                # if loading didn't already (rare race when the
                # poller starts mid-game).
                if self._current_game_key is None:
                    # First sight of a match already under way: stamp
                    # the key with when it started, not with this poll,
                    # so the uploaded replay still pairs with the live
                    # record (the cloud binds a key only to a replay
                    # that started at most a minute before its stamp).
                    self._match_started_at_ms = int(
                        time.time() * 1000
                        - max(0.0, float(game.display_time)) * 1000
                    )
                    self._current_game_key = _synthesise_game_key(
                        players=game.players,
                        started_at_ms=self._match_started_at_ms,
                    )
                self._emit(
                    LiveLifecyclePhase.MATCH_STARTED,
                    ui_state=ui,
                    game_state=game,
                )
                self._last_in_progress_display_time = game.display_time
                return (
                    LiveLifecyclePhase.MATCH_STARTED,
                    self._cfg.interval_sec,
                )
            # Still in the match — emit periodic IN_PROGRESS only when
            # displayTime advances by a full second so we don't flood
            # the bus with sub-second tick noise.
            if game.display_time - self._last_in_progress_display_time >= 1.0:
                self._emit(
                    LiveLifecyclePhase.MATCH_IN_PROGRESS,
                    ui_state=ui,
                    game_state=game,
                )
                self._last_in_progress_display_time = game.display_time
            return (
                LiveLifecyclePhase.MATCH_IN_PROGRESS,
                self._cfg.interval_sec,
            )

        if ui.is_in_match:
            # During a loading/UI flip the game endpoint can still have
            # its zero-clock snapshot. A healthy, unchanged roster from
            # known gameplay proves this is still the same match, even
            # when the clock stays at zero longer than the outage grace.
            # Keep its phase/key without emitting another activation.
            if (
                game.display_time == 0
                and self._last_phase in _ACTIVE_PHASES
                and self._current_game_key is not None
                and self._current_player_roster is not None
                and _fully_known_player_roster(game.players)
                == self._current_player_roster
            ):
                self._active_poll_misses = 0
                return self._last_phase, self._cfg.interval_sec
            # Missing or unrecognized identity still needs bounded grace
            # so genuinely incomplete telemetry can retire stale widgets.
            preserved = self._preserve_active_on_transient_miss()
            if preserved is not None:
                return preserved

        # Fall-through: SC2 running, on a menu screen.
        if self._last_phase != LiveLifecyclePhase.MENU:
            self._emit(
                LiveLifecyclePhase.MENU,
                ui_state=ui,
                game_state=game,
            )
            # Clear per-game state so the next match starts fresh.
            self._reset_match_state()
        return LiveLifecyclePhase.MENU, self._cfg.interval_sec

    def _preserve_active_on_transient_miss(
        self,
    ) -> Optional[tuple[LiveLifecyclePhase, float]]:
        phase = self._last_phase
        if phase not in _ACTIVE_PHASES:
            return None
        self._active_poll_misses += 1
        if self._active_poll_misses > ACTIVE_POLL_MISS_GRACE:
            METRICS.incr("client_api.active_poll_miss_exhausted")
            return None
        METRICS.incr("client_api.active_poll_miss_preserved")
        return phase, self._cfg.interval_sec

    def _reset_match_state(self) -> None:
        self._current_game_key = None
        self._match_started_at_ms = None
        self._current_player_roster = None
        self._last_in_progress_display_time = -1.0
        self._active_poll_misses = 0
        self._loading_identity = None
        self._loading_emits = 0

    def _emit_loading(
        self,
        ui: LiveUIState,
        game: LiveGameState,
        loading_identity: _LoadingIdentity,
    ) -> None:
        self._loading_identity = loading_identity
        self._loading_emits += 1
        self._emit(
            LiveLifecyclePhase.MATCH_LOADING,
            ui_state=ui,
            game_state=game,
        )

    # ------------------------------------------------------------ helpers
    def _contact(self):
        if getattr(self, "_on_contact", None):
            try:
                self._on_contact()
            except Exception:
                pass  # Advisory health must never interrupt the local poller.

    def _fetch_ui(self) -> Optional[LiveUIState]:
        started = time.monotonic()
        try:
            r = self._session.get(
                f"{self._cfg.base_url}/ui",
                timeout=self._cfg.request_timeout_sec,
            )
        except (requests.ConnectionError, requests.Timeout):
            METRICS.incr("client_api.ui.unreachable")
            return None
        except requests.RequestException:
            METRICS.incr("client_api.ui.error")
            return None
        METRICS.observe_ms(
            "client_api.ui.latency", (time.monotonic() - started) * 1000.0,
        )
        if r.status_code != 200:
            METRICS.incr("client_api.ui.bad_status")
            return None
        try:
            data: Dict[str, Any] = r.json() or {}
        except ValueError:
            METRICS.incr("client_api.ui.bad_json")
            return None
        screens = data.get("activeScreens") or []
        if not isinstance(screens, list):
            METRICS.incr("client_api.ui.bad_shape")
            return None
        METRICS.incr("client_api.ui.ok")
        self._contact()
        return LiveUIState(active_screens=[str(s) for s in screens])

    def _fetch_game(self) -> Optional[LiveGameState]:
        started = time.monotonic()
        try:
            r = self._session.get(
                f"{self._cfg.base_url}/game",
                timeout=self._cfg.request_timeout_sec,
            )
        except (requests.ConnectionError, requests.Timeout):
            METRICS.incr("client_api.game.unreachable")
            return None
        except requests.RequestException:
            METRICS.incr("client_api.game.error")
            return None
        METRICS.observe_ms(
            "client_api.game.latency", (time.monotonic() - started) * 1000.0,
        )
        if r.status_code != 200:
            METRICS.incr("client_api.game.bad_status")
            return None
        try:
            data: Dict[str, Any] = r.json() or {}
        except ValueError:
            METRICS.incr("client_api.game.bad_json")
            return None
        players_raw = data.get("players") or []
        if not isinstance(players_raw, list):
            METRICS.incr("client_api.game.bad_shape")
            return None
        players = [_player_from_dict(p) for p in players_raw if isinstance(p, dict)]
        try:
            display_time = float(data.get("displayTime") or 0.0)
        except (TypeError, ValueError):
            display_time = 0.0
        METRICS.incr("client_api.game.ok")
        self._contact()
        return LiveGameState(
            display_time=display_time,
            is_replay=bool(data.get("isReplay")),
            is_observer=any(data.get(key) is True for key in ("isObserver", "is_observer", "sourceObserver", "sourceIsObserver", "source_is_observer")),
            players=players,
        )

    def _emit_simple(self, phase: LiveLifecyclePhase) -> None:
        self._bus.publish(LiveLifecycleEvent(phase=phase))

    def _emit(
        self,
        phase: LiveLifecyclePhase,
        *,
        ui_state: Optional[LiveUIState],
        game_state: Optional[LiveGameState],
    ) -> None:
        self._bus.publish(
            LiveLifecycleEvent(
                phase=phase,
                ui_state=ui_state,
                game_state=game_state,
                game_key=self._current_game_key,
            )
        )


def _fully_known_player_roster(
    players: List[LivePlayer],
) -> Optional[tuple[str, ...]]:
    """Only complete, normalized names can prove a changed game roster."""
    if len(players) < 2 or any(not player.name.strip() for player in players):
        return None
    return tuple(sorted(_normalise_player_name(player.name) for player in players))


def _loading_identity(
    players: List[LivePlayer],
) -> _LoadingIdentity:
    """What loading telemetry currently reveals about the humans.

    An optional player rating can arrive after the names and races
    and disappear by the first in-game tick.
    """
    return tuple(sorted(
        (
            _normalise_player_name(player.name) if player.name.strip() else "",
            normalise_live_race(player.race) or "",
            player.mmr or 0,
            player.toon_handle or "",
        )
        for player in players
        if player.is_user
    ))


def _loading_identity_progressed(
    previous: Optional[_LoadingIdentity],
    current: _LoadingIdentity,
) -> bool:
    """True when ``current`` differs and reveals at least as much.

    A snapshot that momentarily loses a name or race is noise from the
    local API, not news, so it never spends one of the bounded emits.
    """
    if current == previous:
        return False

    def known(identity: Optional[_LoadingIdentity]) -> int:
        return sum(bool(field) for row in identity or () for field in row)

    return known(current) >= known(previous) and known(current) > 0


def _player_from_dict(raw: Dict[str, Any]) -> LivePlayer:
    """Defensive parse — the localhost API is stable but we still
    coerce every field through ``str`` / ``int`` to immunise against
    a future Blizzard schema tweak that injects a non-string value."""
    pid: Optional[int]
    try:
        pid = int(raw.get("id")) if raw.get("id") is not None else None
    except (TypeError, ValueError):
        pid = None
    return LivePlayer(
        name=str(raw.get("name") or ""),
        type=str(raw.get("type") or ""),
        race=str(raw.get("race") or ""),
        result=str(raw.get("result") or "Undecided"),
        player_id=pid,
        team_id=next((value for value in (raw.get("teamId"), raw.get("team"))
                      if type(value) is int and 0 <= value <= 16), None),
        # Standard /game snapshots omit MMR. Use only explicit per-player
        # ratings when supplied, never a slot, league, score or other stat.
        mmr=(live_mmr(raw.get("scaledRating")) or live_mmr(raw.get("scaled_rating"))
             or live_mmr(raw.get("mmr"))),
        toon_handle=live_toon(raw.get("toonHandle")),
    )


def _synthesise_game_key(
    *,
    players: Iterable[LivePlayer],
    started_at_ms: int,
) -> str:
    """Produce a stable id derived from sorted player names + the
    match-start ms timestamp.

    Why not just timestamp: the post-game replay parser doesn't have
    access to our wall-clock match-start (it computes its own gameId
    from the replay header). Including the sorted player names makes
    it possible to reconcile the two: the cloud gives a fresh replay's
    result this key when the opponent's name is the same and the replay
    ended after this start (``liveGameKeyBinding.js`` in the API).

    Why not pulseId: at MATCH_LOADING time we may not have resolved
    the opponent's pulse profile yet (Pulse lookup runs in parallel).
    The names are immediately available from /game.
    """
    names = sorted(
        (p.name for p in players if p.name),
        key=str.casefold,
    )
    name_part = "|".join(names) or "unknown"
    return f"{name_part}|{started_at_ms}"


__all__ = [
    "DEFAULT_BASE_URL",
    "DEFAULT_FAST_INTERVAL_SEC",
    "DEFAULT_IDLE_BACKOFF_SEC",
    "DEFAULT_INTERVAL_SEC",
    "LiveClientPoller",
    "MAX_LOADING_EMITS_PER_MATCH",
    "PollerConfig",
    "REQUEST_TIMEOUT_SEC",
]
