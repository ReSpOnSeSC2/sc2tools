"""``LiveBridge`` — fuses ``LiveClientPoller`` (Source A) with
``PulseClient`` (Source B) into a stream of ``LiveGameState`` deltas
the transports broadcast.

Bridge contract:

* Subscribes to the lifecycle bus from ``LiveClientPoller``.
* On ``MATCH_LOADING`` / ``MATCH_STARTED``: emit IMMEDIATELY with the
  partial payload (name + race from /game), then kick a Pulse lookup
  in a worker thread. The Pulse lookup completes in ~150–500 ms cold
  / <10 ms warm; when it returns, we emit a second delta carrying
  the enriched profile. Each emit is a delta with the same
  ``game_key`` so the receiver can merge.
* On ``MATCH_IN_PROGRESS``: re-emit (lightweight — no Pulse refetch)
  so widgets that show in-game time tick.
* On ``MATCH_ENDED``: emit terminal state. Cloud reconciles with the
  replay-derived game on the same ``game_key``.

The bridge is the thing transports ultimately listen to. Phase 3
adds the transport layer (Socket.io to the local overlay backend +
HTTPS POST to the cloud) as additional subscribers on the bridge's
output bus — it does NOT touch the lifecycle bus directly.
"""

from __future__ import annotations

import dataclasses
import logging
import threading
import time
from collections import deque
from concurrent.futures import Future, ThreadPoolExecutor
from typing import Any, Callable, Dict, List, Optional

from ..opponent_identity import unambiguous_toon_handle
from .event_bus import EventBus
from .metrics import METRICS
from .pulse_lookup import PulseClient, is_barcode_name
from .region import is_ladder_region, region_from_toon_handle
from .types import (
    _normalise_player_name,
    LiveGameState,
    LiveLifecycleEvent,
    LiveLifecyclePhase,
    LiveUIState,
    OpponentProfile,
    envelope_for,
    live_mmr,
    live_toon,
    normalise_live_race,
    to_jsonable,
)

_log = logging.getLogger("sc2tools_agent.live.bridge")


def _merge_latched_race(
    current: Optional[str],
    observed: Optional[str],
) -> Optional[str]:
    """Merge one race observation while preserving selected Random.

    The SC2 client can reveal the concrete spawned race after initially
    reporting Random. Ghost needs the selected race, so once either side
    reports explicit Random it is immutable until a new game context.
    Unknown values (including ``?``) never create or clear a latch.
    """
    current_race = normalise_live_race(current)
    observed_race = normalise_live_race(observed)
    if current_race == "Random" or observed_race == "Random":
        return "Random"
    return observed_race or current_race


@dataclasses.dataclass
class _GameContext:
    """Mutable per-match state the bridge accumulates and re-emits.

    Kept off the public surface — callers consume the typed envelopes
    the bridge publishes, not this dict-of-loose-fields. We use a
    mutable dataclass so the Pulse-completion callback can patch in
    the profile without rebuilding the whole structure.
    """

    game_key: str
    started_at_ms: int
    opponent_name: Optional[str] = None
    opponent_race: Optional[str] = None
    opponent_mmr: Optional[int] = None
    opponent_toon: Optional[str] = None
    user_name: Optional[str] = None
    user_race: Optional[str] = None
    profile: Optional[OpponentProfile] = None
    lookup_token: Optional[object] = None
    last_lifecycle_phase: LiveLifecyclePhase = LiveLifecyclePhase.MATCH_LOADING
    last_emitted_at: float = 0.0

    def clear_opponent(self) -> None:
        self.opponent_name = None
        self.opponent_race = None
        self.opponent_mmr = None
        self.opponent_toon = None
        self.profile = None
        self.lookup_token = None


_NO_MATCH = (LiveLifecyclePhase.IDLE, LiveLifecyclePhase.MENU)
# The most a lookup without a server can score (``pulse_lookup.py``). Here
# and in the cloud, 1.0 stands for the exact opponent.
_BEST_GUESS_CONFIDENCE = 0.8

# Type alias for the bridge's output bus.
BridgeListener = Callable[[Dict[str, Any]], None]


class LiveBridge:
    """Fuses lifecycle events + Pulse profiles into outbound payloads.

    Wiring:

    * Hand the bridge a reference to the lifecycle bus from
      ``LiveClientPoller``.
    * Hand it a ``PulseClient`` (constructed once, shared across runs).
    * Subscribe transports to ``bridge.bus`` — they receive ready-to-
      emit JSON-friendly dicts on the same channel the overlay
      Socket.io and the cloud HTTP POST consume.

    Threading: lifecycle events arrive on the poller's thread. The
    bridge does its lightweight fusion inline (it's all dict mutation
    + cache lookups) and dispatches the heavy Pulse lookup to a
    bounded thread pool so the poll loop never blocks on Pulse
    latency.
    """

    def __init__(
        self,
        *,
        lifecycle_bus: EventBus[LiveLifecycleEvent],
        pulse: PulseClient,
        user_name_hint: Optional[str] = None,
        user_toon_handle: Optional[str] = None,
        max_worker_threads: int = 2,
    ) -> None:
        self._lifecycle_bus = lifecycle_bus
        self._pulse = pulse
        self._user_name_hint = user_name_hint
        self._executor = ThreadPoolExecutor(
            max_workers=max_worker_threads,
            thread_name_prefix="sc2tools-bridge",
        )
        self._lock = threading.RLock()
        # Enqueue under the context lock, then deliver without it. A single
        # drain owner preserves lifecycle order even when a Pulse callback
        # and the poller publish concurrently; other producers never wait
        # for that owner's subscriber callbacks.
        self._pending_publications: deque[Dict[str, Any]] = deque()
        self._publishing = False
        self._current: Optional[_GameContext] = None
        # Streamer's own toon handle (``<region>-S2-<realm>-<bnid>``)
        # and the region byte derived from it. Used to detect server
        # transitions (NA → EU → KR) so the bridge can force a
        # synthetic MENU + MATCH_LOADING prelude on the next match
        # rather than emitting MATCH_IN_PROGRESS straight from a stale
        # context. Without this the overlay would carry the prior
        # server's opponent into the new match until the streamer
        # manually refreshed the Browser Source.
        self._user_toon_handle: Optional[str] = user_toon_handle
        self._user_region: Optional[str] = region_from_toon_handle(
            user_toon_handle,
        )
        self._pending_server_transition: bool = False
        # The match on screen when a switch was noticed. Replays can be
        # uploaded late, so it may already be on the new server.
        self._interrupted: Optional[_GameContext] = None
        # What the poller reported last, None before its first report.
        self._last_phase: Optional[LiveLifecyclePhase] = None
        # Whether a game uploaded since StarCraft II was started showed the
        # server. Until then it is only the last known one: the player may
        # have switched since.
        self._server_confirmed: bool = False
        # Output bus: transports subscribe here.
        self.bus: EventBus[Dict[str, Any]] = EventBus()
        self._unsubscribe_lifecycle: Optional[Callable[[], None]] = None

    # ------------------------------------------------------------------
    # Lifecycle wiring
    # ------------------------------------------------------------------

    def start(self) -> None:
        if self._unsubscribe_lifecycle is not None:
            return
        self._unsubscribe_lifecycle = self._lifecycle_bus.subscribe(
            self._on_lifecycle_event,
        )

    def stop(self) -> None:
        if self._unsubscribe_lifecycle is not None:
            self._unsubscribe_lifecycle()
            self._unsubscribe_lifecycle = None
        self._executor.shutdown(wait=False, cancel_futures=True)

    def set_user_name_hint(self, name: Optional[str]) -> None:
        with self._lock:
            if name == self._user_name_hint:
                return
            self._user_name_hint = name
            if self._current is not None:
                # A repaired replay cache or a settings edit can change
                # which roster row is ours. Reconcile on the next snapshot;
                # the previous identity and its in-flight lookup are stale.
                self._current.user_name = None
                self._current.user_race = None
                self._current.clear_opponent()

    def set_user_toon_handle(self, handle: Optional[str]) -> None:
        """Update the streamer's toon handle and react to a server /
        region transition.

        ``runner.py`` passes the handle of the newest known game to
        the constructor and calls this for each live upload of a newer
        one (``player_server.py``) — that's where a switch from NA to
        EU first surfaces in the agent's observable state, since the
        local SC2 ``/game`` API never exposes toon handles.

        Behaviour:

        * First call (no prior handle) → just record the handle and
          its region byte; nothing to transition from.
        * Subsequent call with the same region → record the new
          handle but otherwise idle.
        * Subsequent call where the region byte differs from the
          tracked one → flag ``_pending_server_transition``, drop
          ``_current`` so the prior server's per-match context can't
          bleed into the new server, and let the next active-phase
          event emit a synthetic ``MENU`` + ``MATCH_LOADING`` prelude
          before the inbound event. After a ``MENU`` or ``IDLE``
          there is nothing left to clear, so none follows. If the
          next event is the same match again, the match goes on
          instead: see ``_resume_interrupted_match``.

        ``handle=None`` clears the tracked handle without flagging
        a transition (a logout / replay-folder reset isn't a server
        switch).
        """
        with self._lock:
            self._user_toon_handle = handle or None
            new_region = region_from_toon_handle(handle)
            # With the game closed, the next start can be on any server.
            self._server_confirmed = (
                new_region is not None
                and self._last_phase not in (None, LiveLifecyclePhase.IDLE)
            )
            if (
                self._user_region is not None
                and new_region is not None
                and new_region != self._user_region
            ):
                # Real server transition. Drop the per-match context
                # so any in-flight Pulse callback from the prior
                # server's match can't merge into a fresh one.
                METRICS.incr("bridge.server_transition_detected")
                self._user_region = new_region
                self._pending_server_transition = (
                    self._last_phase not in _NO_MATCH
                )
                self._interrupted = self._current or self._interrupted
                self._current = None
            elif new_region is not None:
                self._user_region = new_region

    def current_user_region(self) -> Optional[str]:
        """Diagnostics — last-observed region byte. Test helper."""
        with self._lock:
            return self._user_region

    # ------------------------------------------------------------------
    # Lifecycle handler — runs on the poller's thread
    # ------------------------------------------------------------------

    def _on_lifecycle_event(self, event: LiveLifecycleEvent) -> None:
        try:
            self._handle(event)
        except Exception:  # noqa: BLE001
            _log.exception(
                "live_bridge_handler_failed phase=%s",
                event.phase.value,
            )

    def _handle(self, event: LiveLifecycleEvent) -> None:
        phase = event.phase

        # IDLE / MENU clear the per-match state and emit a "no game"
        # envelope so widgets can hide.
        if phase in _NO_MATCH:
            with self._lock:
                self._last_phase = phase
                if phase == LiveLifecyclePhase.IDLE:
                    self._server_confirmed = False
                self._current = None
                self._interrupted = None
                # IDLE / MENU is the natural transition boundary —
                # the streamer reached the main menu mid-server-
                # switch and the synthetic prelude isn't needed
                # because the real MENU already cleared the client.
                self._pending_server_transition = False
                self._pending_publications.append(envelope_for(event))
            self._drain_publications()
            return

        # MATCH_LOADING / MATCH_STARTED / MATCH_IN_PROGRESS share the
        # same fusion path: snapshot the current opponent and re-emit
        # with whatever profile we have so far. Phase distinguishes
        # what widgets should *do* (skeleton vs. full vs. tick).
        if phase in (
            LiveLifecyclePhase.MATCH_LOADING,
            LiveLifecyclePhase.MATCH_STARTED,
            LiveLifecyclePhase.MATCH_IN_PROGRESS,
        ):
            self._maybe_emit_server_transition_prelude(event)
            self._on_match_active(event)
            return

        if phase == LiveLifecyclePhase.MATCH_ENDED:
            self._on_match_ended(event)
            return

    def _resume_interrupted_match(self, event: LiveLifecycleEvent) -> None:
        """Keep a match going when its server was only learned midway.

        The replay that shows a server switch is usually uploaded
        between two matches. If it is late, the match on screen is
        already on the new server. A synthetic ``MENU`` would then end
        that match for the overlays and the build check-in. Only its
        opponent lookup used the wrong server, so only that starts
        over. The caller holds the lock.
        """
        ctx, self._interrupted = self._interrupted, None
        if ctx is not None and ctx.game_key == event.game_key:
            ctx.profile = None
            ctx.lookup_token = None
            self._current = ctx
        # Also true for a match that was set up just after the switch was
        # noticed: it is on the new server from its first event.
        if self._current is not None and self._current.game_key == event.game_key:
            self._pending_server_transition = False

    def _maybe_emit_server_transition_prelude(
        self,
        event: LiveLifecycleEvent,
    ) -> None:
        """When a server / region switch was just observed, prepend a
        synthetic ``MENU`` + ``MATCH_LOADING`` pair to the inbound
        active-phase event so the overlay clients (and the cloud
        broker's enrichment cache) treat this as a brand-new match.

        Idempotent — clears the flag after emitting once. The
        ``MATCH_LOADING`` prelude carries the inbound event's
        ``game_key`` so the client's gameKey-change effect fires
        against the correct identity.
        """
        with self._lock:
            self._last_phase = event.phase
            self._resume_interrupted_match(event)
            if not self._pending_server_transition:
                return
            self._pending_server_transition = False
            game_key = event.game_key
            # Synthetic MENU clears the prior server's live state before
            # the next match is delivered to subscribers.
            menu_event = LiveLifecycleEvent(
                phase=LiveLifecyclePhase.MENU,
                ui_state=LiveUIState(active_screens=["ScreenHome"]),
            )
            menu_payload = envelope_for(menu_event)
            menu_payload["synthetic"] = True
            self._pending_publications.append(menu_payload)
            if event.phase != LiveLifecyclePhase.MATCH_LOADING:
                # An inbound MATCH_LOADING already supplies this prelude.
                loading_event = LiveLifecycleEvent(
                    phase=LiveLifecyclePhase.MATCH_LOADING,
                    ui_state=LiveUIState(active_screens=["ScreenLoading"]),
                    game_state=event.game_state,
                    game_key=game_key,
                )
                loading_payload = envelope_for(loading_event)
                loading_payload["synthetic"] = True
                self._pending_publications.append(loading_payload)
        self._drain_publications()

    def _update_context_players(
        self,
        ctx: _GameContext,
        game_state: LiveGameState,
    ) -> None:
        """Fold the latest direct player data into one game context."""
        user = game_state.user_for(self._user_name_hint)
        opponent = game_state.opponent_for(self._user_name_hint)

        if user is not None:
            if (
                ctx.user_name
                and _normalise_player_name(ctx.user_name)
                != _normalise_player_name(user.name)
            ):
                ctx.user_race = None
            ctx.user_name = user.name or ctx.user_name
            ctx.user_race = _merge_latched_race(ctx.user_race, user.race)

        if opponent is not None and opponent.name.strip():
            toon = live_toon(opponent.toon_handle)
            changed_name = (
                ctx.opponent_name
                and _normalise_player_name(ctx.opponent_name) != _normalise_player_name(opponent.name)
            )
            if changed_name or (toon and ctx.opponent_toon and toon != ctx.opponent_toon):
                ctx.clear_opponent()
            ctx.opponent_name = opponent.name
            # Keep a direct rating through later sparse ticks and asynchronous
            # profile updates, only for this match and this opponent.
            ctx.opponent_mmr = live_mmr(opponent.mmr) or ctx.opponent_mmr
            ctx.opponent_toon = toon or ctx.opponent_toon
            race = _merge_latched_race(ctx.opponent_race, opponent.race)
            if ctx.opponent_toon or race != ctx.opponent_race:
                # A name lookup cannot override a directly observed toon
                # or select a team for an outdated race.
                ctx.profile = None
                ctx.lookup_token = None
            ctx.opponent_race = race

    def _on_match_active(self, event: LiveLifecycleEvent) -> None:
        if event.game_state is None or not event.game_key:
            return
        lookup: Optional[Dict[str, Any]] = None
        with self._lock:
            ctx = self._current
            if ctx is None or ctx.game_key != event.game_key:
                # New match (or first event of a recovered run). Build
                # a fresh context and kick the Pulse lookup async so
                # the FIRST emit lands within ~50 ms (poll latency)
                # instead of waiting for Pulse.
                ctx = _GameContext(
                    game_key=event.game_key,
                    started_at_ms=int(event.captured_at * 1000),
                    last_lifecycle_phase=event.phase,
                )
                self._update_context_players(ctx, event.game_state)
                self._current = ctx
            else:
                # Same match — just refresh per-event fields.
                ctx.last_lifecycle_phase = event.phase
                self._update_context_players(ctx, event.game_state)
            if (ctx.opponent_name and ctx.lookup_token is None
                    and not ctx.opponent_toon and not is_barcode_name(ctx.opponent_name)):
                # Loading telemetry may be incomplete, or the player hint
                # may be repaired mid-game. Never substitute a name search
                # for a shared barcode or a directly observed account ID.
                ctx.lookup_token = object()
                lookup = dict(
                    game_key=event.game_key,
                    name=ctx.opponent_name,
                    race=ctx.opponent_race,
                    region=(
                        self._user_region
                        if is_ladder_region(self._user_region)
                        else None
                    ),
                    lookup_token=ctx.lookup_token,
                )
            ctx.last_emitted_at = time.time()
            payload = self._envelope_with_profile(event, ctx)
            self._pending_publications.append(payload)
        # Submit outside the context lock: an already-completed Future can
        # call its callback inline, which must not deliver subscribers while
        # the outer active-event handler still holds that lock.
        if lookup is not None:
            self._dispatch_pulse_lookup(**lookup)
        self._drain_publications()

    def _on_match_ended(self, event: LiveLifecycleEvent) -> None:
        with self._lock:
            self._last_phase = event.phase
            self._resume_interrupted_match(event)
            ctx = self._current
            if ctx is not None and ctx.game_key != event.game_key:
                ctx = None
            if ctx is not None and event.game_state is not None:
                # Stamp the result for transports so the post-game
                # widget knows whether to render Victory / Defeat
                # without waiting for the replay parse.
                ctx.last_lifecycle_phase = event.phase
                self._update_context_players(ctx, event.game_state)
            payload = self._envelope_with_profile(event, ctx)
            self._pending_publications.append(payload)
        # Don't clear `_current` here — we may still need to fold in a
        # late Pulse response (e.g. if the lookup's still in flight at
        # game-end, the result envelope it produces is useful).
        # The next IDLE/MENU event will clear state.
        self._drain_publications()

    # ------------------------------------------------------------------
    # Pulse async lookup
    # ------------------------------------------------------------------

    def _dispatch_pulse_lookup(
        self,
        *,
        game_key: str,
        name: str,
        race: Optional[str],
        lookup_token: object,
        region: Optional[str] = None,
    ) -> Future:
        future = self._executor.submit(
            self._pulse.resolve, name=name, race=race, region=region,
        )
        future.add_done_callback(
            lambda f: self._on_pulse_done(
                game_key=game_key, lookup_token=lookup_token, future=f,
            ),
        )
        return future

    def _on_pulse_done(
        self,
        *,
        game_key: str,
        lookup_token: object,
        future: Future,
    ) -> None:
        try:
            profile = future.result()
        except Exception:  # noqa: BLE001
            _log.exception(
                "live_bridge_pulse_callback_failed game_key=%s", game_key,
            )
            return
        if profile is None:
            return
        with self._lock:
            ctx = self._current
            if (
                ctx is None
                or ctx.game_key != game_key
                or ctx.lookup_token is not lookup_token
            ):
                # The match ended (and a new one started) while Pulse
                # was in flight. Drop the late result rather than
                # poisoning a different game's payload.
                return
            ctx.profile = profile
            payload = self._envelope_with_profile(
                _synthetic_event_for_phase(ctx),
                ctx,
            )
            # The validity check, snapshot, and queue insertion are atomic
            # with MENU/IDLE clearing the context. A subsequent clear is
            # delivered after this callback, never overwritten by it.
            self._pending_publications.append(payload)
        self._drain_publications()

    # ------------------------------------------------------------------
    # Envelope assembly + publish
    # ------------------------------------------------------------------

    def _drain_publications(self) -> None:
        with self._lock:
            if self._publishing:
                return
            self._publishing = True
        while True:
            with self._lock:
                if not self._pending_publications:
                    # Release ownership atomically with the empty check so
                    # a concurrent enqueue cannot lose its wake-up.
                    self._publishing = False
                    return
                payload = self._pending_publications.popleft()
            try:
                self._publish(payload)
            except Exception:  # noqa: BLE001
                # Don't strand subsequent lifecycle envelopes if one
                # publication fails; subscriber callbacks are already
                # isolated by EventBus and run without the context lock.
                _log.exception(
                    "live_bridge_publish_failed phase=%s", payload.get("phase"),
                )

    def _envelope_with_profile(
        self,
        event: LiveLifecycleEvent,
        ctx: Optional[_GameContext],
    ) -> Dict[str, Any]:
        env = envelope_for(event)
        if ctx is None:
            return env
        env["opponent"] = {
            "name": ctx.opponent_name,
            "race": ctx.opponent_race,
        }
        if ctx.opponent_mmr is not None:
            env["opponent"]["mmr"] = ctx.opponent_mmr
        if ctx.opponent_toon is not None:
            env["opponent"]["toonHandle"] = ctx.opponent_toon
        if ctx.profile is not None:
            found = ctx.profile
            if not self._server_confirmed:
                found = dataclasses.replace(
                    found,
                    confidence=min(found.confidence, _BEST_GUESS_CONFIDENCE),
                )
            profile = to_jsonable(found)
            # The cloud reads ``opponent.toonHandle`` as the exact account,
            # so a guessed handle never rides along in the profile.
            profile.pop("toon_handle", None)
            env["opponent"]["profile"] = profile
            toon = unambiguous_toon_handle(found, ctx.opponent_name)
            if toon and not ctx.opponent_toon:
                # Lets the cloud match the opponent row by its toon key
                # when that row has no SC2Pulse character id yet.
                env["opponent"]["toonHandle"] = toon
        if ctx.user_name or ctx.user_race:
            env["user"] = {
                "name": ctx.user_name,
                "race": ctx.user_race,
            }
        return env

    def _publish(self, payload: Dict[str, Any]) -> None:
        phase = payload.get("phase") or "unknown"
        METRICS.incr(f"bridge.publish.{phase}")
        self.bus.publish(payload)

    # ------------------------------------------------------------------
    # Diagnostics
    # ------------------------------------------------------------------

    def current_game_key(self) -> Optional[str]:
        with self._lock:
            return self._current.game_key if self._current else None


def _synthetic_event_for_phase(ctx: _GameContext) -> LiveLifecycleEvent:
    """Reconstruct a thin lifecycle event for the late-Pulse re-emit.

    We don't have the real ``LiveGameState`` from the original event
    here (the poller has moved on), so we build a minimal envelope
    carrying the phase + game_key so widgets see "same match,
    enriched payload."
    """
    return LiveLifecycleEvent(
        phase=ctx.last_lifecycle_phase,
        game_key=ctx.game_key,
    )


__all__ = ["LiveBridge", "BridgeListener"]
