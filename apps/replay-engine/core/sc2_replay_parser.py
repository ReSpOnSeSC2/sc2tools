"""
Unified sc2reader replay parser.

This is the single entry point both the live overlay watcher and the
post-game analyzer use to load a replay. The depth argument controls
the load_level passed to sc2reader:

    depth="live"  -> load_level=2 (fast, ~150 ms; players + map + result)
    depth="deep"  -> load_level=4 (full, ~2-4 s; tracker events + stats)

The parser also normalizes the player-identification flow so the
"is me" check is the same everywhere: substring match against the
configured player handle (case-sensitive) so clan tags and small
display-name variations don't break detection.

Returned ReplayContext is a plain dict-like object. Callers that need
post-game classification additionally call extract_events / detector
classes via the supplied helpers.
"""

from __future__ import annotations

import os
import re
from collections.abc import Mapping
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Tuple

import sc2reader
from sc2reader.events.tracker import PlayerStatsEvent

try:
    from sc2reader.exceptions import CorruptTrackerFileError
except (ImportError, ModuleNotFoundError):
    # A few pure unit tests replace ``sc2reader`` with a minimal module stub
    # before importing this parser. The pinned sc2reader release
    # always provides the real exception; the fallback keeps those metadata-
    # only tests importable without weakening the runtime path.
    class CorruptTrackerFileError(Exception):
        pass

from .build_definitions import (
    BUILD_DEFINITIONS,
    is_eight_worker_game,
    name_for_game_version,
)
from .custom_builds import load_custom_builds
from .event_extractor import (
    build_log_lines, extract_events, primary_opponent, replay_participants, replay_team_id,
)
from .strategy_detector import OpponentStrategyDetector, UserBuildDetector
from .timebase import replay_timestamp_iso
from .preset_policy import policy_snapshot, classification_evidence

_OWNED_TOONS = ContextVar("owned_replay_toons", default=None)


@contextmanager
def owned_toon_scope(toons):
    """Optional native-owner identity. Browser/default parsing stays unchanged."""
    token = _OWNED_TOONS.set((toons,))
    try:
        yield
    finally:
        _OWNED_TOONS.reset(token)


# =========================================================
# Result dataclasses
# =========================================================
@dataclass
class PlayerInfo:
    pid: int
    name: str
    race: str  # 'Zerg' / 'Protoss' / 'Terran'
    result: str  # 'Win' / 'Loss' / 'Tie' / 'Unknown'
    handle: Optional[str] = None  # toon_handle if available
    mmr: Optional[int] = None
    league_id: Optional[int] = None  # 0=Bronze .. 6=Grandmaster
    is_human: bool = True
    is_observer: bool = False
    # Race selected in the ladder queue. For Random players this remains
    # ``"Random"`` while ``race`` is the concrete race that spawned.
    # Append optional metadata after the legacy positional fields.
    selected_race: Optional[str] = None
    team_id: Optional[int] = None


@dataclass
class ReplayContext:
    """Result of parse_replay(). Always populated; fields gated by depth."""
    file_path: str
    depth: str  # "live" or "deep"

    map_name: str = ""
    date_iso: str = "unknown"
    length_seconds: int = 0
    is_ai_game: bool = False
    # True when this file was created by taking control/resuming from an
    # existing replay. Its branch result is synthetic replay-session metadata,
    # so it must not be treated as a newly played match.
    is_resumed_from_replay: bool = False
    # Exact client provenance from the replay header. ``game_version``
    # keeps sc2reader's full release string (for example
    # ``5.0.16.97425``); ``game_build`` keeps the numeric client build.
    # Both are optional so corrupt/legacy replays still parse cleanly.
    game_version: Optional[str] = None
    game_build: Optional[int] = None

    me: Optional[PlayerInfo] = None
    opponent: Optional[PlayerInfo] = None
    all_players: List[PlayerInfo] = field(default_factory=list)

    # Deep-parse only:
    my_events: List[Dict] = field(default_factory=list)
    opp_events: List[Dict] = field(default_factory=list)
    extract_stats: Dict[str, int] = field(default_factory=dict)
    preset_evidence: Optional[Dict[str, Any]] = None
    my_build: Optional[str] = None
    opp_strategy: Optional[str] = None
    build_log: List[str] = field(default_factory=list)
    build_log_full: List[str] = field(default_factory=list)
    build_log_supply: List[Optional[float]] = field(default_factory=list)
    early_build_log: List[str] = field(default_factory=list)  # first 5 min, for !build
    graph_data: Optional[Dict[str, Any]] = None

    # The raw sc2reader.Replay object for callers that need to dig deeper.
    raw: Any = None

    # Computed game id (matches the analyzer's format).
    game_id: str = ""

    # Game-id-style cache key for cross-DB linking. Set when both DBs
    # need to reference the same match.
    pulse_id: Optional[str] = None

    # Exact UTC game start reported by sc2reader. Kept separate from
    # ``date_iso``, which is the replay's end time, so downstream VOD
    # deep links do not have to reconstruct the start from game length.
    started_at_iso: Optional[str] = None
    # Logs outside the primary pair, keyed by PID even for identical names.
    other_build_logs: Dict[int, List[str]] = field(default_factory=dict)


# =========================================================
# Identity helpers
# =========================================================
_GAME_VERSION_RE = re.compile(r"^(\d+)\.(\d+)\.(\d+)\.(\d+)$")


def _normalise_game_version(value: Any) -> Optional[str]:
    """Return a canonical four-part SC2 release string.

    ``sc2reader.Replay.release_string`` is built from the replay header
    as ``major.minor.patch.build``. Treat the value as untrusted replay
    input: whitespace and leading zeroes are normalised, while malformed
    or non-string values are omitted instead of leaking arbitrary text to
    the cloud record.
    """
    if not isinstance(value, str):
        return None
    match = _GAME_VERSION_RE.fullmatch(value.strip())
    if not match:
        return None
    return ".".join(str(int(part)) for part in match.groups())


def _normalise_game_build(value: Any) -> Optional[int]:
    """Return a positive replay client build, or ``None`` when absent."""
    # bool is an int subclass, but never a valid SC2 client build.
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
        return None
    return value


def is_me(player_name: str, my_handle: str) -> bool:
    """
    Substring-match the configured player handle against a replay
    player name. This handles clan tags like "[CLAN]ReSpOnSe" without
    requiring an exact match.
    """
    if not player_name or not my_handle:
        return False
    return my_handle in player_name


def _safe_int(value, default: int = 0) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


_MIN_PLAUSIBLE_MMR = 500
_MAX_PLAUSIBLE_MMR = 9999


def _coerce_player_mmr(value: Any) -> Optional[int]:
    """Return a schema-safe ladder rating, or ``None``.

    Replay fields are untrusted input. In particular, ``bool`` is an
    ``int`` subclass and the old lower-bound-only check allowed values
    above the cloud schema's 9999 ceiling to reach the upload queue.
    """
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    if not (_MIN_PLAUSIBLE_MMR <= value <= _MAX_PLAUSIBLE_MMR):
        return None
    return int(value)


def _get_player_mmr(p) -> Optional[int]:
    """
    Return real MMR if sc2reader exposes it on the player, else None.

    SC2 replays do not reliably carry MMR for modern Battle.net. We
    only trust ``scaled_rating`` and ``mmr`` (both real ratings on the
    1000-7000 range when present). In pinned sc2reader 1.8.0,
    ``scaled_rating`` is decoded into ``Participant.init_data`` but is
    not copied onto the Participant as a top-level attribute. Probe
    that native shape as well as the top-level attributes used by
    patched/newer builds. ``highest_league`` is a small enum
    (Bronze..Grandmaster, plus a sentinel for Unranked) and was
    previously used as a fallback - that produced bogus values like
    7 in the live payload. When sc2reader has no rating, return None
    and let the SC2Pulse post-match fetch be the source of truth.

    Example:
        >>> class P: scaled_rating = 5187
        >>> _get_player_mmr(P())
        5187
    """
    init_data = getattr(p, "init_data", None)
    nested = init_data if isinstance(init_data, Mapping) else {}
    # Prefer scaled_rating over the less-specific mmr key regardless
    # of whether a particular sc2reader build exposes it at the top
    # level or only inside init_data.
    for val in (
        getattr(p, "scaled_rating", None),
        nested.get("scaled_rating"),
        getattr(p, "mmr", None),
        nested.get("mmr"),
    ):
        mmr = _coerce_player_mmr(val)
        if mmr is not None:
            return mmr
    return None


def _get_player_league_id(p) -> Optional[int]:
    """
    Return the player's current-season 1v1 league on the ladder enum
    (0=Bronze .. 6=Grandmaster), or None when the replay carries no
    ranking for them.

    sc2reader exposes ``highest_league`` from the replay's initData
    block on a DIFFERENT enum: 1=Bronze .. 7=Grandmaster, with 0 and 8
    both meaning "no current-season 1v1 ranking". Everything downstream
    (the cloud's ``opponent.leagueId`` banding in ladderMeta /
    leaguePercentiles, and SC2Pulse) uses the 0-based enum, so shift by
    one here — at the only point where the replay-file value enters the
    system.

    Example:
        >>> class P: highest_league = 7  # Grandmaster in the replay
        >>> _get_player_league_id(P())
        6
    """
    val = getattr(p, "highest_league", None)
    if isinstance(val, bool) or not isinstance(val, (int, float)):
        return None
    n = int(val)
    return n - 1 if 1 <= n <= 7 else None


def _player_to_info(p) -> PlayerInfo:
    play_race = getattr(p, "play_race", "") or ""
    return PlayerInfo(
        pid=getattr(p, "pid", 0) or 0,
        name=getattr(p, "name", "") or "",
        race=play_race,
        result=getattr(p, "result", "Unknown") or "Unknown",
        selected_race=getattr(p, "pick_race", None) or play_race or None,
        handle=getattr(p, "toon_handle", None),
        mmr=_get_player_mmr(p),
        league_id=_get_player_league_id(p),
        is_human=getattr(p, "is_human", True),
        is_observer=getattr(p, "is_observer", False),
        team_id=replay_team_id(p),
    )


# =========================================================
# sc2reader load with graceful fallback
# =========================================================
def _load_replay(file_path: str, load_level: int):
    """
    Load a replay without losing resume-from-replay evidence.

    A requested deep parse must stay at level 4 because the definitive
    ``HijackReplayGameEvent`` is absent at levels 3/2. Generic deep-parse
    failures therefore fail closed instead of returning a lower-level object
    that could upload a synthetic branch result as a real match. The one
    supported compatibility retry is the known legacy resumed-replay tracker
    corruption: retry level 4 with tracker events disabled, preserving game
    events and their hijack marker.
    """
    last_exc = None
    for lvl in (load_level, 3, 2):
        try:
            return sc2reader.load_replay(file_path, load_level=lvl)
        except CorruptTrackerFileError as exc:
            # sc2reader raises this only for old (base build <= 26490)
            # resumed replays when tracker events are enabled. Falling
            # straight back to level 3/2 drops the game event that marks
            # the file as resumed, so retry the full parse without tracker
            # events and retain the definitive resume flag.
            last_exc = exc
            if lvl >= 4:
                try:
                    return sc2reader.load_replay(
                        file_path,
                        load_level=lvl,
                        do_tracker_events=False,
                    )
                except Exception as retry_exc:
                    # The first exception is itself definitive evidence of
                    # a resumed replay. Never fall through to level 3/2:
                    # those levels omit game events, lose the resume marker,
                    # and could let the synthetic result upload as a match.
                    raise retry_exc from exc
            continue
        except Exception as exc:
            if load_level >= 4:
                raise
            last_exc = exc
            continue
    raise last_exc if last_exc else RuntimeError("sc2reader load failed")


def _is_resumed_replay(replay: Any) -> bool:
    """Return whether SC2 created ``replay`` via Take Command/Resume.

    sc2reader normally promotes ``HijackReplayGameEvent`` to its
    ``resume_from_replay`` convenience flag through ``ContextLoader``. Treat
    the event stream as the source of truth as well: a plugin/configuration
    regression must not let synthetic result metadata through as a newly played
    match merely because that convenience assignment did not run.

    ``game_events`` is canonical at load level 4. ``events`` is included as
    a defensive compatibility source for small sc2reader substitutes and
    versions that expose only their merged event stream.
    """
    if bool(getattr(replay, "resume_from_replay", False)):
        return True

    seen_streams: set[int] = set()
    for stream_name in ("game_events", "events"):
        events = getattr(replay, stream_name, None)
        if not events or id(events) in seen_streams:
            continue
        seen_streams.add(id(events))
        for event in events:
            event_name = getattr(event, "name", None)
            class_name = getattr(
                getattr(event, "__class__", None), "__name__", None
            )
            if (
                event_name == "HijackReplayGameEvent"
                or class_name == "HijackReplayGameEvent"
            ):
                return True
    return False


def _resolve_me_opp(replay, my_handle: str) -> Tuple[Optional[Any], Optional[Any]]:
    """
    Return (me_player, opp_player) by substring-matching my_handle.
    Prefer a member of an opposing team in a multiplayer replay.
    """
    scope = _OWNED_TOONS.get()
    players = replay_participants(replay)
    if scope is not None:
        owned = scope[0]
        matches = [p for p in players if (str(getattr(p, "toon_handle", "")) in owned if owned is not None
                   else is_me(getattr(p, "name", ""), my_handle))]
        if len(matches) != 1:
            return None, None
        me = matches[0]
    else:
        me = next((p for p in players if is_me(getattr(p, "name", ""), my_handle)), None)
    return me, primary_opponent(players, me)


# =========================================================
# Graph data (deep-parse only)
# =========================================================
def _extract_graph_data(replay, me, opp) -> Optional[Dict[str, Any]]:
    if not me or not opp:
        return None
    try:
        data: Dict[str, Any] = {
            "me_name": me.name,
            "opp_name": opp.name,
            "p1_series": [],
            "p2_series": [],
        }
        stats_events = sorted(
            [e for e in replay.tracker_events if isinstance(e, PlayerStatsEvent)],
            key=lambda x: x.second,
        )
        p1_data, p2_data = [], []
        for e in stats_events:
            p_id = getattr(e, "pid", getattr(getattr(e, "player", None), "pid", None))
            if p_id is None:
                continue
            row = {
                "time": e.second / 60.0,
                "supply": getattr(e, "food_used", 0),
                "cap": getattr(e, "food_made", 0),
                "min_rate": getattr(e, "minerals_collection_rate", 0),
                "gas_rate": getattr(e, "vespene_collection_rate", 0),
                "army_val": getattr(
                    e,
                    "minerals_used_active_forces",
                    getattr(e, "minerals_used_current_army", 0),
                )
                + getattr(
                    e,
                    "vespene_used_active_forces",
                    getattr(e, "vespene_used_current_army", 0),
                ),
            }
            if p_id == me.pid:
                p1_data.append(row)
            elif p_id == opp.pid:
                p2_data.append(row)
        data["p1_series"] = p1_data
        data["p2_series"] = p2_data
        return data
    except Exception:
        return None


# =========================================================
# Public API
# =========================================================
def parse_replay(file_path: str, my_handle: str, depth: str = "live") -> ReplayContext:
    """
    Parse a replay and return a ReplayContext.

    depth="live" -> only sc2reader load_level=2 metadata (fast).
    depth="deep" -> load_level=4 + tracker-event extraction + strategy
                    detection + 5-min build log + graph data series.
    """
    if depth not in ("live", "deep"):
        raise ValueError(f"Invalid depth: {depth!r}")

    load_level = 2 if depth == "live" else 4
    replay = _load_replay(file_path, load_level)

    ctx = ReplayContext(file_path=os.path.abspath(file_path), depth=depth, raw=replay)
    ctx.is_resumed_from_replay = _is_resumed_replay(replay)
    ctx.map_name = getattr(replay, "map_name", "") or ""
    ctx.date_iso = replay_timestamp_iso(replay.date) if getattr(replay, "date", None) else "unknown"
    start_time = getattr(replay, "start_time", None)
    ctx.started_at_iso = start_time.isoformat() if start_time else None
    ctx.game_version = _normalise_game_version(
        getattr(replay, "release_string", None)
    )
    ctx.game_build = _normalise_game_build(getattr(replay, "build", None))
    gl = getattr(replay, "game_length", None)
    ctx.length_seconds = gl.seconds if gl else 0

    players = replay_participants(replay)
    ctx.all_players = [_player_to_info(p) for p in players]

    # AI/computer-game detection: any non-human main slot disqualifies the replay.
    ctx.is_ai_game = any(
        not getattr(p, "is_human", True)
        and not getattr(p, "is_observer", False)
        for p in getattr(replay, "players", [])
    )

    me, opp = _resolve_me_opp(replay, my_handle)
    ctx.me = _player_to_info(me) if me else None
    ctx.opponent = _player_to_info(opp) if opp else None

    if ctx.me and ctx.opponent:
        # Existing uploads used the first other slot in the key, even if
        # that slot was a teammate. A resync must update the original row.
        key_player = next(p for p in players if p is not me)
        ctx.game_id = (
            f"{ctx.date_iso}|{getattr(key_player, 'name', '') or ''}|"
            f"{ctx.map_name or 'unknown'}|{ctx.length_seconds}"
        )

    # Live depth stops here. Resumed files also stop before deep analysis:
    # the importer only needs shallow identity/date metadata to upload a
    # quarantine marker for the synthetic replay-branch result.
    if depth == "live" or ctx.is_resumed_from_replay:
        return ctx

    # Deep depth: events, strategy detection, build log, graph data.
    if not ctx.me or not ctx.opponent:
        return ctx  # caller already gets enough metadata to skip cleanly

    own_supply_buildings: List[Dict] = []
    player_events: Optional[Dict[int, List[Dict]]] = {} if len(players) > 2 else None
    my_events, opp_events, ext_stats = extract_events(
        replay, me.pid, own_supply_buildings=own_supply_buildings, include_source_frames=True,
        player_events=player_events,
    )
    if player_events is not None:
        ctx.other_build_logs = {
            pid: build_log_lines(events)
            for pid, events in player_events.items() if pid not in (me.pid, opp.pid)
        }
    ctx.my_events = my_events
    ctx.opp_events = opp_events
    ctx.extract_stats = ext_stats

    # Legacy builds are split by `target`; v3 builds are split by their saved
    # `perspective`. The loader defaults older v3 entries to the user side but
    # never lets an explicit opponent build enter the user's detector.
    custom = load_custom_builds()
    preset_policy = policy_snapshot()
    opp_detector = OpponentStrategyDetector(custom["Opponent"], preset_policy=preset_policy)
    my_detector = UserBuildDetector(custom["Self"], preset_policy=preset_policy)

    matchup = f"vs {ctx.opponent.race}"
    # Custom v3 rules rewind finish-time events by the replay's own patch
    # balance (8-worker 5.0.16 or the 12-worker game), as the cloud does.
    eight_worker = is_eight_worker_game(ctx.game_version, ctx.game_build)
    # Pass the parsed game length so both detectors can short-circuit
    # to the matchup-prefixed "<X>vY - Game Too Short" bucket on
    # replays that ended before any build order developed (< 30 s).
    # ``my_race`` is needed on the opponent side so the bucket uses the
    # user-perspective matchup (e.g. "TvP - Game Too Short") rather
    # than a race-prefixed variant.
    ctx.opp_strategy = opp_detector.get_strategy_name(
        ctx.opponent.race,
        opp_events,
        matchup,
        game_length_seconds=ctx.length_seconds,
        my_race=ctx.me.race,
        eight_worker=eight_worker,
    )
    ctx.my_build = my_detector.detect_my_build(
        matchup,
        my_events,
        ctx.me.race,
        game_length_seconds=ctx.length_seconds,
        eight_worker=eight_worker,
    )
    ctx.preset_evidence = classification_evidence(preset_policy, my_detector, opp_detector, my_events, opp_events)
    # "8 Pool" on the 8-worker patch 5.0.16, "12 Pool" on every other patch.
    ctx.opp_strategy = name_for_game_version(ctx.opp_strategy, ctx.game_version)
    ctx.my_build = name_for_game_version(ctx.my_build, ctx.game_version)

    supply = {
        event.frame: event.food_used for event in getattr(replay, "tracker_events", ())
        if isinstance(event, PlayerStatsEvent) and event.pid == me.pid
        and isinstance(event.food_used, (int, float)) and 0 <= event.food_used <= 2000
    }
    ctx.build_log = build_log_lines(my_events, cutoff_seconds=None,
                                    supply_by_frame=supply, supply_output=ctx.build_log_supply)
    ctx.early_build_log = build_log_lines(my_events, cutoff_seconds=300)
    for events in (my_events, opp_events):
        for event in events:
            event.pop("frame", None)
    if depth == "deep":
        ctx.build_log_full = build_log_lines([*my_events, *own_supply_buildings], include_workers=True)[:5000]

    ctx.graph_data = _extract_graph_data(replay, me, opp)

    return ctx


def describe_strategy(name: Optional[str]) -> str:
    """Look up the human-readable description of a build/strategy name."""
    if not name:
        return ""
    return BUILD_DEFINITIONS.get(name, "")


# =========================================================
# Convenience entry for the live overlay watcher
# =========================================================
def parse_live(file_path: str, my_handle: str) -> ReplayContext:
    return parse_replay(file_path, my_handle, depth="live")


def parse_deep(file_path: str, my_handle: str) -> ReplayContext:
    return parse_replay(file_path, my_handle, depth="deep")
