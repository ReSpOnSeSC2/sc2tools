"""Replay → cloud-game-record pipeline.

The actual parsing is delegated to the existing
``apps/replay-engine/core/event_extractor.py`` (sc2reader-based, with
the chrono fix at c728ab0). The agent imports those modules so we
never duplicate parsing logic. If the sibling package isn't on
``sys.path``, we add it on import.

This module is the boundary between the watcher (raw file paths) and
the uploader (validated cloud JSON). It NEVER mutates the replay file.
"""

from __future__ import annotations

import json
import logging
import math
import os
import re
import sys
import time
from collections.abc import Mapping
from contextlib import contextmanager, ExitStack
from contextvars import ContextVar
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

log = logging.getLogger(__name__)

_UNRESOLVED_SINK = ContextVar("replay_unresolved_candidates", default=None)
_OWNED_TOONS = ContextVar("native_owned_replay_toons", default=None)
_CACHE_PROMOTION_ALLOWED = ContextVar("replay_identity_cache_promotion", default=True)
_NATIVE_IDENTITY_SCOPE = ContextVar("native_replay_identity_scope", default=False)
_OWNED_HINT = ContextVar("native_replay_identity_hint", default=None)


@contextmanager
def owned_replay_identity(toons, hint=None):
    token = _OWNED_TOONS.set(toons)
    cache_token = _CACHE_PROMOTION_ALLOWED.set(False)
    scope_token = _NATIVE_IDENTITY_SCOPE.set(True)
    hint_token = _OWNED_HINT.set(hint)
    try:
        yield
    finally:
        _OWNED_HINT.reset(hint_token)
        _NATIVE_IDENTITY_SCOPE.reset(scope_token)
        _CACHE_PROMOTION_ALLOWED.reset(cache_token)
        _OWNED_TOONS.reset(token)


@contextmanager
def capture_unresolved_candidates():
    """Optional thread/task-local diagnostics; the parser's two-result API stays put."""
    candidates = []
    token = _UNRESOLVED_SINK.set(candidates)
    try:
        yield candidates
    finally:
        _UNRESOLVED_SINK.reset(token)


def _report_unresolved_candidates(players):
    sink = _UNRESOLVED_SINK.get()
    if sink is None:
        return
    try:
        sink.extend((str(player.name), str(player.handle)) for player in (players or ())
                    if getattr(player, "name", None) and getattr(player, "handle", None))
    except Exception:
        pass  # Optional diagnostics never change parse results or expose names in logs.


# Mirror the API's gameRecord schema caps in
# ``apps/api/src/validation/gameRecord.js``. The server enforces these
# with AJV's ``maxItems`` and rejects the whole game record with
# ``"/oppBuildLog must NOT have more than 5000 items"`` when exceeded.
# Long Zerg replays routinely produce 8k–14k opp_build_log entries
# because every Zergling/Drone/Overlord spawn is a separate event line,
# and the agent's queue used to retry the rejected payload forever (the
# 2 s sleep + re-enqueue in uploader.queue), filling the bounded
# upload queue and silently dropping every subsequent replay. Capping
# here is the minimal fix: chronological truncation preserves the
# early-/mid-game window the rules engine cares about (rules use
# ``time_lt`` cutoffs that almost always sit inside the first ~10 min,
# well within 5000 events even for a 30-minute Zerg macro game).
_BUILD_LOG_CAP = 5000
_EARLY_BUILD_LOG_CAP = 1000
# Mirrors ``apm: {maximum: 5000}`` in the same schema. An out-of-range
# value would reject the whole game, so the slim ``apm`` is omitted instead.
_APM_SCHEMA_MAX = 5000.0

# Behavioral identity signatures deliberately stay compact enough to live on
# the cloud's slim game row.  Ten minutes captures the hotkey layout and the
# opening milestones that are most repeatable between games, while avoiding
# late-game event volume and matchup-specific noise.
_PLAY_SIGNATURE_VERSION = 3
_PLAY_SIGNATURE_WINDOW_SEC = 10 * 60
_PLAY_SIGNATURE_BUILD_MILESTONES = 18
_PLAY_SIGNATURE_BUILD_LINE_RE = re.compile(
    r"^\[(?P<minutes>\d{1,3}):(?P<seconds>\d{1,2}(?:\.\d+)?)\]\s+(?P<name>.+?)\s*$",
)
_PLAY_SIGNATURE_NOISE = frozenset({
    "drone", "probe", "scv", "mule", "egg", "larva", "interceptor", "adeptphaseshift",
    "forcefield", "kd8charge", "disruptorphased", "autoturret", "pointdefensedrone",
})
_PLAY_SIGNATURE_STARTING_BASES = frozenset({
    "hatchery", "lair", "hive", "nexus", "commandcenter",
    "orbitalcommand", "planetaryfortress",
})


def _candidate_bases() -> list[Path]:
    """Yield every plausible base dir to probe for the analyzer roots.

    We're defensive here because PyInstaller's one-file mode has bitten
    us in the past: ``_MEIPASS`` is the canonical extract dir, but on
    some installer configurations the DATAS land next to the .exe
    instead, and on others both locations are valid (one-folder mode).
    Source layout adds yet another variant — Cowork plugins, editable
    installs, and repo-root invocations all resolve ``parents[3]``
    differently.

    Probing every reasonable base costs nothing (just a few stat
    calls) and catches every observed deployment without a special-
    case for each.
    """
    seen: set[str] = set()
    out: list[Path] = []

    def _add(p: Optional[Path]) -> None:
        if p is None:
            return
        try:
            key = str(p.resolve())
        except OSError:
            key = str(p)
        if key in seen:
            return
        seen.add(key)
        out.append(p)

    if getattr(sys, "frozen", False):
        meipass = getattr(sys, "_MEIPASS", None)
        if meipass:
            _add(Path(meipass))
        exe_dir = Path(sys.executable).resolve().parent
        _add(exe_dir)
        # One-folder PyInstaller layout sometimes nests the runtime in
        # a subdir next to the launcher (sc2tools-agent/ holds the
        # bundle). Probe both.
        _add(exe_dir.parent)
    else:
        here = Path(__file__).resolve()
        # apps/agent/sc2tools_agent/replay_pipeline.py -> parents[3] is
        # the repo root in the canonical layout. Probe a couple more
        # parents for editable / nested installs.
        for n in (3, 2, 4):
            try:
                _add(here.parents[n])
            except IndexError:
                pass
        # And the cwd, for "python -m sc2tools_agent" launched from
        # inside the repo root.
        _add(Path.cwd())
    return out


def _ensure_analyzer_on_path() -> None:
    """Add the replay engine source root to sys.path so we can ``import core.*``.

    The replay engine (``apps/replay-engine``) owns the entire parse
    surface the agent calls — ``core.sc2_replay_parser`` (parse_deep /
    parse_live), ``core.pulse_resolver``, ``core.event_extractor``,
    ``core.map_playback_data``, ``core.timebase``, the build-definition
    and strategy-detector modules, and ``analytics.macro_score``. It is
    bundled alongside the agent in the frozen exe and laid out under
    ``apps/replay-engine`` at the repo root in source mode.
    """
    bases = _candidate_bases()
    for sub in ("apps/replay-engine",):
        for base in bases:
            candidate = base / sub
            if candidate.exists() and str(candidate) not in sys.path:
                sys.path.insert(0, str(candidate))


_ensure_analyzer_on_path()


def bootstrap_analyzer_path() -> None:
    """Public, idempotent entry point for re-bootstrapping the analyzer roots.

    Identical behaviour to ``_ensure_analyzer_on_path`` — exposed under a
    public name so the watcher's ``ProcessPoolExecutor`` workers can call
    it as the FIRST thing they do on the child side.

    Why this matters in process-pool mode (added v0.5.8):

    On Windows, ``multiprocessing`` uses the ``spawn`` start method, which
    re-runs ``__main__.py`` from scratch in the child. The child's
    ``sys.path`` is NOT a copy of the parent's — it's whatever the
    interpreter assembles at startup, plus whatever each imported module
    appends. The parent's manual ``sys.path`` mutations (the
    ``_ensure_analyzer_on_path`` call below) live ONLY in the parent.

    Importing ``sc2tools_agent.replay_pipeline`` in the child re-runs the
    module-scope call to ``_ensure_analyzer_on_path`` and that DOES
    bootstrap the path inside the child. But that only works if the
    child happens to import this module before doing anything that needs
    the analyzer — and on PyInstaller's frozen exe, the import order is
    not always what you'd expect (sc2reader's data-file lookups, for
    instance, may run before the agent module load completes).

    Calling ``bootstrap_analyzer_path()`` explicitly at the very top of
    the worker function removes that ordering dependency. It's
    idempotent (every call is a no-op if the paths are already on
    ``sys.path``) and side-effect-only (mutates ``sys.path`` in place,
    returns nothing), so callers can invoke it freely without worrying
    about repeated work.
    """
    _ensure_analyzer_on_path()


def _load_sc2ra_package_module(submodule: str) -> Any:
    """Load ``core.<submodule>`` from apps/replay-engine AS A PACKAGE.

    ``_load_sc2ra_module`` loads single files in isolation, which
    breaks modules that use package-relative imports
    (``from .paths import APP_DIR``). This loader registers a private
    ``_sc2ra_pkg_core`` package whose ``__path__`` points at
    apps/replay-engine/core, then imports the submodule under it — so
    its relative imports resolve to the ENGINE's sibling files, never
    reveal's stale copies, without touching ``sys.path`` order.

    Test stub support mirrors ``_load_sc2ra_module``: a pre-seeded
    ``sys.modules['_sc2ra_pkg_core.<submodule>']`` entry wins.
    """
    import importlib
    import importlib.util

    pkg_name = "_sc2ra_pkg_core"
    mod_name = f"{pkg_name}.{submodule}"
    cached = sys.modules.get(mod_name)
    if cached is not None:
        return cached
    for base in _candidate_bases():
        core_dir = base / "apps" / "replay-engine" / "core"
        init_py = core_dir / "__init__.py"
        target = core_dir / f"{submodule}.py"
        if not init_py.exists() or not target.exists():
            continue
        if pkg_name not in sys.modules:
            pkg_spec = importlib.util.spec_from_file_location(
                pkg_name,
                str(init_py),
                submodule_search_locations=[str(core_dir)],
            )
            if pkg_spec is None or pkg_spec.loader is None:
                continue
            pkg = importlib.util.module_from_spec(pkg_spec)
            sys.modules[pkg_name] = pkg
            pkg_spec.loader.exec_module(pkg)
        mod = importlib.import_module(mod_name)
        return mod
    raise ImportError(
        f"replay-engine package module not found on disk: core.{submodule}",
    )


def _load_sc2ra_module(dotted_name: str) -> Any:
    """Load a module by dotted name explicitly from ``apps/replay-engine/``.

    Both ``apps/replay-engine/`` and ``reveal-sc2-opponent-main/`` ship
    a ``core/event_extractor.py`` and ``analytics/macro_score.py``.
    ``_ensure_analyzer_on_path`` puts reveal first on ``sys.path`` so
    ``core.sc2_replay_parser`` (which only exists in reveal) resolves —
    but that means ``from core.event_extractor import …`` and
    ``from analytics.macro_score import …`` get the OLDER reveal copies.

    The reveal copies pre-date the v0.5 macro-breakdown surface: they
    omit ``unit_timeline`` and ``opp_stats_events`` from the payload,
    have signature ``(replay, my_pid)`` with no ``opp_pid`` parameter
    so the agent's ``extract_macro_events(replay, me.pid, opp_pid)``
    call raises ``TypeError`` on the third positional argument, and
    read the wrong sc2reader attribute (``food_workers``, which
    doesn't exist on PlayerStatsEvent in sc2reader 1.8.x — the right
    name is ``workers_active_count``). A breakdown built against those
    is exactly what the user sees on the SPA: macro card empty
    ("Macro breakdown not available for this game yet").

    Loading apps/replay-engine's copy via ``importlib.util.spec_from_file_location``
    sidesteps the ``sys.path`` ordering without touching it (so other
    reveal-only modules like ``sc2_replay_parser`` keep resolving).
    Both target modules have no internal cross-package imports — only
    ``sc2reader`` and stdlib — so loading them in isolation is safe.

    Caching: once we load from disk we register the module under a
    private ``_sc2ra_*`` key in ``sys.modules`` and check that key
    FIRST on subsequent calls. This sidesteps the ``sys.modules``
    pollution that ``from core.sc2_replay_parser import parse_deep``
    causes — that import chain executes reveal's
    ``from .event_extractor import …`` and registers reveal's broken
    copy at ``sys.modules['core.event_extractor']`` BEFORE we ever
    get to compute the macro breakdown.

    Test stub support: tests still need a way to inject fake
    extractors without touching the real file. We honor a sys.modules
    entry at ``dotted_name`` when it has no ``__file__`` attribute or
    when its ``__file__`` points inside ``apps/replay-engine`` — both
    indicate the entry came from a deliberate inject (test stub or a
    prior call to this loader) rather than from Python's import
    machinery resolving reveal's relative import. A real reveal copy
    has ``__file__`` ending in ``reveal-sc2-opponent-main\\core\\…``
    and is rejected so disk-load takes over.
    """
    import importlib.util
    internal_name = f"_sc2ra_{dotted_name.replace('.', '_')}"
    cached = sys.modules.get(dotted_name)
    # Check sys.modules[dotted_name] FIRST, but only honor entries that
    # are "safe" (test stubs without __file__, or apps/replay-engine's
    # own loaded copy). The real reveal copy is rejected so disk load
    # runs even when reveal's relative import already populated this
    # key. Doing this check before the internal cache lookup means that
    # tests can monkeypatch.setitem(sys.modules, dotted_name, stub) and
    # have it take effect even after a previous call populated the
    # internal cache.
    if cached is not None and _is_safe_cached_module(cached):
        return cached
    cached_internal = sys.modules.get(internal_name)
    if cached_internal is not None:
        return cached_internal
    parts = dotted_name.split(".")
    rel = Path(*parts[:-1]) / f"{parts[-1]}.py"
    for base in _candidate_bases():
        candidate = base / "apps" / "replay-engine" / rel
        if not candidate.exists():
            continue
        spec = importlib.util.spec_from_file_location(
            internal_name, str(candidate),
        )
        if spec is None or spec.loader is None:
            continue
        mod = importlib.util.module_from_spec(spec)
        sys.modules[internal_name] = mod
        spec.loader.exec_module(mod)
        return mod
    raise ImportError(
        f"replay-engine module not found on disk: {dotted_name}",
    )


def _is_safe_cached_module(mod: Any) -> bool:
    """Return True iff ``mod`` is acceptable as a sc2ra module substitute.

    Real reveal-sc2-opponent-main copies have ``__file__`` containing
    that directory name and the wrong signature — those must be
    rejected so disk load takes over. SimpleNamespace / MagicMock /
    the replay engine's own copy are all fine.

    Compares against the directory name as a substring (case-insensitive
    on Windows-style paths) rather than a strict prefix so editable
    installs and PyInstaller's _MEIPASS extracts both match. The
    matching is done in lowercase to be robust to case-insensitive
    filesystem casing differences (Windows can return paths with
    inconsistent casing depending on how they were resolved).
    """
    file_attr = getattr(mod, "__file__", None)
    if not file_attr:
        # Test stubs (SimpleNamespace, MagicMock, plain classes)
        # don't have a __file__ — those are what we're trying to
        # support for testing.
        return True
    lowered = str(file_attr).lower()
    if "reveal-sc2-opponent-main" in lowered:
        return False
    return True


class AnalyzerImportError(RuntimeError):
    """Raised when the bundled analyzer package can't be loaded.

    Distinct from a per-replay parse failure — callers (the watcher)
    must not mark replays as permanently skipped on this error, because
    a future restart or rebuild may resolve it and the replays should
    be re-tried.
    """


def probe_analyzer() -> tuple[bool, Optional[str]]:
    """Try to import ``core.sc2_replay_parser`` once at startup.

    Returns ``(True, None)`` on success, ``(False, error_message)`` on
    failure. The runner calls this right after agent boot so a broken
    bundle is visible in the log immediately — without waiting for the
    first replay to arrive (which can be hours later).

    Catches ``Exception`` (not just ``ImportError``) on purpose: a
    badly-bundled frozen exe can fail with ``FileNotFoundError``
    inside sc2reader's data-file loader, ``AttributeError`` in a Qt
    plugin probe, etc. Any of those bubbling out of the boot worker
    would kill the whole agent — but we'd rather log a precise
    diagnostic and let the agent run in a degraded "GUI-only, no
    parsing" mode so the user can still see Settings, fix the
    underlying problem, and try again.
    """
    _ensure_analyzer_on_path()
    try:
        from core.sc2_replay_parser import parse_deep  # type: ignore # noqa: F401
        log.info(
            "analyzer_ready frozen=%s sys_path_head=%s",
            getattr(sys, "frozen", False),
            [p for p in sys.path[:4] if p],
        )
        return True, None
    except Exception as exc:  # noqa: BLE001
        bases = [str(b) for b in _candidate_bases()]
        # Synthesise a precise hint about whether the engine root we
        # need was actually found — that's almost always what the user
        # needs to fix.
        found_engine = any(
            (Path(b) / "apps" / "replay-engine" / "core" /
             "sc2_replay_parser.py").exists()
            for b in bases
        )
        msg = (
            f"analyzer_import_failed exc_type={type(exc).__name__} "
            f"exc={exc!r} "
            f"frozen={getattr(sys, 'frozen', False)} "
            f"engine_core_present={found_engine} "
            f"bases_probed={bases} "
            f"sys_path_head={sys.path[:6]}"
        )
        # log.exception captures the full traceback so the user can see
        # WHICH sub-import failed (sc2reader/data, a missing Qt plugin,
        # whatever) — that's exactly the diagnostic that was missing
        # before we surfaced the v0.3.5 sc2reader-data bug at boot.
        log.exception("analyzer_probe_failed %s", msg)
        return False, msg


@dataclass
class CloudGame:
    """The shape we POST to /v1/games. Built from a parsed replay."""

    game_id: str
    date_iso: str
    result: str  # Victory | Defeat | Tie
    my_race: str
    my_build: Optional[str]
    map_name: str
    duration_sec: int
    macro_score: Optional[float]
    apm: Optional[float]
    spq: Optional[float]
    opponent: Optional[Dict[str, Any]]
    build_log: list
    early_build_log: list
    opp_early_build_log: list
    opp_build_log: list
    # The signed-in player's MMR at the time of the game. Optional —
    # sc2reader only fills this for ranked replays; non-ladder games
    # leave ``me.mmr`` as ``None`` and we forward that through. Defaults
    # to ``None`` so the dataclass stays backwards-compatible with test
    # fixtures that pre-date the field.
    my_mmr: Optional[int] = None
    my_league_id: Optional[int] = None
    # The signed-in player's raw sc2reader toon_handle (e.g.
    # ``"2-S2-1-267727"``). Surfaced so the cloud's session-widget MMR
    # fallback can resolve the streamer's CURRENT 1v1 ladder rating via
    # SC2Pulse without forcing them to paste their pulseId into Settings
    # → Profile manually. Optional — pre-cutover replays lack the
    # attribute, and the cloud Tier-3 fallback already handles its
    # absence.
    my_toon_handle: Optional[str] = None
    # Total players in the replay. Retained as display metadata and as a
    # safe legacy 1v1 fallback; counts above two can also describe FFA, so
    # authoritative team filtering uses ``match_format`` below. Optional
    # for backwards compatibility with older fixtures.
    player_count: Optional[int] = None
    # Authoritative ladder-vs-custom signal from the replay's matchmaking
    # category (sc2reader ``replay.category``/``amm``). True = ranked
    # ladder game, False = custom/unranked. The cloud prefers this over
    # the map-name proxy for the FilterBar's ladder / Custom filter, so a
    # custom game on a ladder map (or a ladder game on a since-retired
    # map) classifies correctly. ``None`` when the replay doesn't expose
    # enough evidence; strict cloud filters keep that unknown row out of
    # both explicit buckets rather than guessing from the map name.
    is_ladder_game: Optional[bool] = None
    # Exact SC2 client provenance read from the replay header by the
    # shared replay engine. ``game_version`` is the full sc2reader
    # release string (for example ``5.0.16.97425``); ``game_build`` is
    # the numeric client build. Optional for legacy/corrupt replays.
    game_version: Optional[str] = None
    game_build: Optional[int] = None
    # Optional structured outputs the cloud uses to render the Activity
    # tab's per-game charts and the macro-breakdown drilldown. Computing
    # these requires a deep parse + extra event walks; we attach them
    # whenever they're available so the SPA never falls back to its
    # "macro breakdown not available" empty state for new uploads.
    build_log_full: Optional[list] = None
    build_log_supply: Optional[list] = None
    macro_breakdown: Optional[Dict[str, Any]] = None
    apm_curve: Optional[Dict[str, Any]] = None
    # Per-replay spatial extracts for the Map Intel heatmaps.
    # Mirrors the SPA's `analytics.spatial.SpatialAggregator` cache:
    # each list is normalized {x, y, weight?, time?} and the cloud
    # rasterises them across N games per map.
    spatial: Optional[Dict[str, Any]] = None
    # Race selected in the ladder queue. This differs from ``my_race``
    # when the player queues Random: ``my_race`` remains the concrete
    # spawned race used for replay analysis, while this remains Random
    # for ladder-MMR series bucketing. Kept last for positional-call
    # compatibility with older CloudGame constructors.
    my_ladder_race: Optional[str] = None
    # Compact vespene-style playback payload for the cloud's map
    # replayer (unit tracks + buildings + battles over the map). Added
    # AFTER my_ladder_race to preserve positional-call compatibility.
    map_playback: Optional[Dict[str, Any]] = None
    # Local spool reference only; never included in ordinary game analytics.
    playback_artifact_path: Optional[str] = None
    # Exact replay start in RFC 3339 UTC. ``date_iso`` remains the replay
    # end time for backwards compatibility. Added last so positional
    # CloudGame constructors from older integrations keep their meaning.
    started_at: Optional[str] = None
    # Normalized observed replay format. Kept distinct from sc2reader's
    # lobby-selected ``game_type``: ``real_type`` reflects the teams that
    # actually loaded, and can distinguish an FFA from a team game even
    # though both have more than two players. Added last for positional
    # CloudGame constructor compatibility.
    match_format: Optional[str] = None
    # Take Command / Resume from Replay artifacts carry synthetic branch
    # result metadata. They still need to reach the cloud so a full
    # Re-sync can mark rows that an older agent uploaded as ordinary games,
    # but competitive consumers must exclude them. Kept last for positional
    # constructor compatibility.
    is_resumed_from_replay: bool = False
    # Older agent versions may have derived a different gameId for this same
    # local file. The upload queue augments this list from its persistent
    # path_by_game_id reverse index during a full Re-sync.
    resumed_replay_game_ids: Optional[List[str]] = None
    # Appended for positional constructor compatibility. Transient API evidence.
    preset_evidence: Optional[Dict[str, Any]] = None
    # Replay-observed player metadata and private behavior summaries. The
    # digest identifies the same replay even when the perspective changes.
    my_play_signature: Optional[Dict[str, Any]] = None
    my_display_name: Optional[str] = None
    play_signature_sha256: Optional[str] = None
    # Multiplayer-only detail. The primary pair uses the existing logs
    # and macro breakdown so those large streams are not stored twice.
    player_build_orders: Optional[List[Dict[str, Any]]] = None

    def to_payload(self) -> Dict[str, Any]:
        # ``earlyBuildLog`` / ``oppEarlyBuildLog`` are intentionally
        # NOT shipped: they are exactly ``buildLog`` / ``oppBuildLog``
        # filtered to ``time < 5:00`` and the server derives them on
        # read in the few services that need them (perGameCompute,
        # dnaTimings, ml). Dropping them off the wire saves ~6 kB per
        # game — about 12 % of the per-doc footprint. See the v0.4.3
        # CHANGELOG for the storage rationale.
        out: Dict[str, Any] = {
            "gameId": self.game_id,
            "date": self.date_iso,
            "result": self.result,
            "myRace": self.my_race,
            "map": self.map_name,
            "durationSec": int(self.duration_sec),
            "buildLog": self.build_log,
            "oppBuildLog": self.opp_build_log,
        }
        if self.preset_evidence is not None:
            out["presetEvidence"] = self.preset_evidence
        if self.my_build:
            out["myBuild"] = self.my_build
        if self.my_ladder_race:
            out["myLadderRace"] = str(self.my_ladder_race)
        if self.macro_score is not None:
            out["macroScore"] = round(float(self.macro_score), 2)
        if self.apm is not None:
            out["apm"] = round(float(self.apm), 2)
        if self.spq is not None:
            out["spq"] = round(float(self.spq), 2)
        if self.my_mmr is not None and not self.is_resumed_from_replay:
            out["myMmr"] = int(self.my_mmr)
            out["myMmrSource"] = "replay"
        elif not self.is_resumed_from_replay:
            # Explicit absence lets a resync repair legacy cloud rows
            # that were incorrectly filled with SC2Pulse's current MMR.
            out["myMmrSource"] = "unavailable"
        if (
            self.is_ladder_game is True and self.match_format == "1v1"
            and not self.is_resumed_from_replay
            and type(self.my_league_id) is int and 0 <= self.my_league_id <= 6
        ):
            out["myLeagueId"] = self.my_league_id
        if self.my_toon_handle:
            out["myToonHandle"] = str(self.my_toon_handle)
        if self.my_play_signature is not None:
            out["myPlaySignature"] = self.my_play_signature
        if self.my_display_name:
            out["myDisplayName"] = self.my_display_name
        if self.play_signature_sha256:
            out["playSignatureSha256"] = self.play_signature_sha256
        if self.player_count is not None:
            out["playerCount"] = int(self.player_count)
        if self.match_format:
            out["matchFormat"] = str(self.match_format)
        if self.player_build_orders:
            out["playerBuildOrders"] = self.player_build_orders
        if self.is_ladder_game is not None:
            out["isLadderGame"] = bool(self.is_ladder_game)
        if self.game_version:
            out["gameVersion"] = str(self.game_version)
        if self.game_build is not None:
            out["gameBuild"] = int(self.game_build)
        if self.opponent:
            out["opponent"] = self.opponent
        if self.build_log_supply and any(value is not None for value in self.build_log_supply):
            out["buildLogSupply"] = self.build_log_supply
        if self.build_log_full:
            out["buildLogFull"] = self.build_log_full
        if self.macro_breakdown is not None:
            out["macroBreakdown"] = self.macro_breakdown
            mechanics = self.macro_breakdown.get("myMechanics", {})
            if "groups" in mechanics:
                out["groupsUsed"] = sum(row["sets"] > 0 or row["recalls"] > 0 for row in mechanics["groups"])
            if "cameraReturnsPerMin" in mechanics:
                out["cameraReturnsPerMin"] = mechanics["cameraReturnsPerMin"]
        if self.apm_curve is not None:
            out["apmCurve"] = self.apm_curve
        if self.spatial is not None:
            out["spatial"] = self.spatial
        if self.map_playback is not None:
            out["mapPlayback"] = self.map_playback
        if self.started_at:
            out["startedAt"] = self.started_at
        if self.is_resumed_from_replay:
            out["isResumedFromReplay"] = True
            aliases = _sanitize_resumed_replay_game_ids(
                self.resumed_replay_game_ids,
                current_game_id=self.game_id,
            )
            if aliases:
                out["resumedReplayGameIds"] = aliases
        return out


def _sanitize_resumed_replay_game_ids(
    values: Any,
    *,
    current_game_id: str,
) -> List[str]:
    """Normalize bounded legacy aliases for a resumed-replay marker."""
    if not isinstance(values, (list, tuple, set)):
        return []
    current = str(current_game_id or "").strip()
    seen = {current} if current else set()
    aliases: List[str] = []
    for value in values:
        if not isinstance(value, str):
            continue
        game_id = value.strip()
        if not game_id or len(game_id) > 200 or game_id in seen:
            continue
        seen.add(game_id)
        aliases.append(game_id)
        if len(aliases) >= 50:
            break
    return aliases


def _player_count(ctx: Any) -> Optional[int]:
    """Total non-observer players in the replay.

    ``ctx.all_players`` is sc2reader's ``replay.players`` (humans + AI,
    excluding observers) mapped to PlayerInfo. AI games are dropped
    upstream, so on a real upload this is the human headcount: 2 for a
    1v1, or a larger number for teams/FFA. Returns ``None`` when the list
    is empty/absent so the cloud records "unknown" rather than a bogus 0.
    """
    players = getattr(ctx, "all_players", None) or []
    n = len(players)
    return n if n > 0 else None


def _format_from_replay_type(value: Any) -> Optional[str]:
    """Normalize a sc2reader ``real_type`` / ``game_type`` value.

    ``real_type`` normally looks like ``1v1``, ``2v2``, ``2v4``, or
    ``FFA``. Multi-sided all-solo forms (for example ``1v1v1``) are FFA;
    any numeric matchup with a side larger than one is a team game.
    A non-empty value outside those known shapes is preserved as the
    bounded ``other`` bucket instead of being guessed from player count.
    """
    if not isinstance(value, str) or not value.strip():
        return None
    compact = re.sub(r"\s+", "", value).lower()
    if compact == "1v1":
        return "1v1"
    if compact in {"ffa", "freeforall"}:
        return "ffa"
    if re.fullmatch(r"\d+(?:v\d+)+", compact):
        sides = [int(piece) for piece in compact.split("v")]
        if len(sides) > 2 and all(size == 1 for size in sides):
            return "ffa"
        if any(size > 1 for size in sides):
            return "team"
        return "other"
    return "other"


def _match_format(ctx: Any) -> Optional[str]:
    """Return ``1v1`` / ``team`` / ``ffa`` / ``other`` when known.

    Prefer sc2reader's observed ``real_type`` over the lobby-selected
    ``game_type``. Only a two-player count is a safe metadata fallback:
    more than two participants might be FFA, so count alone must never
    label such a replay as a team game.
    """
    raw = getattr(ctx, "raw", None)
    if raw is not None:
        for attr in ("real_type", "game_type"):
            normalized = _format_from_replay_type(getattr(raw, attr, None))
            if normalized is not None:
                return normalized
    return "1v1" if _player_count(ctx) == 2 else None


def _coerce_replay_flag(value: Any) -> Optional[bool]:
    """Coerce sc2reader's bool-like replay flags without guessing."""
    if isinstance(value, bool):
        return value
    # BitPackedDecoder exposes these flags as integer 0/1 in real
    # replays, despite sc2reader documenting them as booleans.
    if isinstance(value, (int, float)) and value in (0, 1):
        return bool(value)
    return None


def _is_ladder_game(ctx: Any) -> Optional[bool]:
    """Authoritative ranked-ladder vs custom/unranked replay signal.

    Prefer the explicit ranked/competitive flags when a replay version
    exposes either one. The category and AMM flag describe matchmaking
    more broadly and remain compatibility fallbacks. Every flag is
    tri-state: real sc2reader values are numeric 0/1, while missing or
    unfamiliar values stay ``None`` rather than becoming custom.
    """
    raw = getattr(ctx, "raw", None)
    if raw is None:
        return None
    for attr in ("ranked", "competitive"):
        flag = _coerce_replay_flag(getattr(raw, attr, None))
        if flag is not None:
            return flag
    category = getattr(raw, "category", None)
    if isinstance(category, str) and category.strip():
        normalized = category.strip().lower()
        if normalized == "ladder":
            return True
        if normalized in {"private", "public", "single player", "singleplayer"}:
            return False
    flag = _coerce_replay_flag(getattr(raw, "amm", None))
    if flag is not None:
        return flag
    return None


# Skip-reason codes for replays that parse to None. Shared contract
# with the cloud import-progress UI (apps/web ImportProgressCard maps
# each code to human copy), so changes here are wire-format changes.
SKIP_AI_GAME = "ai_game"
# Retained for state/import-progress compatibility with agents <= 0.15.16.
# New resumed artifacts upload a quarantine marker instead of taking this
# local-only skip path.
SKIP_RESUMED_REPLAY = "resumed_replay"
SKIP_PLAYER_UNRESOLVED = "player_unresolved"
SKIP_NO_RESULT = "no_result"
SKIP_PARSE_FAILED = "parse_failed"
# Terminal outcomes recorded by the watcher rather than returned here: an
# unexpected analysis error, and a file that never becomes readable.
SKIP_ANALYSIS_FAILED = "analysis_failed"
SKIP_FILE_UNSTABLE = "file_unstable"


def _build_resumed_cloud_game(ctx: Any, me: Any, opp: Any) -> CloudGame:
    """Build the shallow reconciliation marker for a replay-resume session.

    The replay branch's apparent result is retained only so an opt-in history
    view has useful context. ``is_resumed_from_replay`` is authoritative: the
    API excludes the row from competitive statistics and can use this upsert
    to quarantine a false result written by an older desktop agent.
    """
    branch_result = _result_str(getattr(me, "result", None)) or "Tie"
    opponent: Dict[str, Any] = {
        "displayName": _sanitize_name(str(getattr(opp, "name", "") or "")),
        "race": str(getattr(opp, "race", None) or "U"),
    }
    opp_handle = getattr(opp, "handle", None)
    if opp_handle:
        # Keep the stable replay identity, but deliberately do not make the
        # network SC2Pulse lookup used by real games.
        opponent["toonHandle"] = str(opp_handle)
        opponent["pulseId"] = str(opp_handle)
        opponent["pulseLookupAttempted"] = False

    raw_game_id = str(getattr(ctx, "game_id", "") or "")
    if not raw_game_id:
        raw_game_id = (
            f"{getattr(ctx, 'date_iso', 'unknown')}|"
            f"{getattr(opp, 'name', '')}|"
            f"{getattr(ctx, 'map_name', None) or 'unknown'}|"
            f"{int(getattr(ctx, 'length_seconds', 0) or 0)}"
        )

    my_race = str(getattr(me, "race", None) or "Unknown")
    my_ladder_race_raw = getattr(me, "selected_race", None) or my_race
    my_handle = getattr(me, "handle", None)
    started_at_raw = getattr(ctx, "started_at_iso", None)
    return CloudGame(
        game_id=raw_game_id,
        date_iso=_to_iso(getattr(ctx, "date_iso", None)),
        result=branch_result,
        my_race=my_race,
        my_ladder_race=str(my_ladder_race_raw) if my_ladder_race_raw else None,
        my_build=None,
        map_name=str(getattr(ctx, "map_name", None) or "unknown"),
        duration_sec=int(getattr(ctx, "length_seconds", 0) or 0),
        macro_score=None,
        apm=None,
        spq=None,
        my_mmr=None,
        my_toon_handle=str(my_handle) if my_handle else None,
        player_count=_player_count(ctx),
        match_format=_match_format(ctx),
        is_ladder_game=_is_ladder_game(ctx),
        game_version=getattr(ctx, "game_version", None),
        game_build=getattr(ctx, "game_build", None),
        opponent=opponent,
        build_log=[],
        early_build_log=[],
        opp_early_build_log=[],
        opp_build_log=[],
        started_at=(
            _to_iso(started_at_raw)
            if started_at_raw not in (None, "", "unknown")
            else None
        ),
        is_resumed_from_replay=True,
    )


def parse_replay_for_cloud(
    file_path: Path,
    *,
    player_handle: Optional[str] = None,
    state_dir: Optional[Path] = None,
    resolve_pulse: bool = True,
) -> Optional[CloudGame]:
    """Back-compat wrapper around :func:`parse_replay_for_cloud_ex`
    for callers that don't care WHY a replay was unusable."""
    game, _reason = parse_replay_for_cloud_ex(
        file_path,
        player_handle=player_handle,
        state_dir=state_dir,
        resolve_pulse=resolve_pulse,
    )
    return game


def _parse_with_preset_policy(parse_deep, file_path, handle, state_dir):
    if state_dir is None and not _NATIVE_IDENTITY_SCOPE.get():
        return parse_deep(str(file_path), handle)
    with ExitStack() as scopes:
        if _NATIVE_IDENTITY_SCOPE.get():
            from core.sc2_replay_parser import owned_toon_scope
            scopes.enter_context(owned_toon_scope(_OWNED_TOONS.get()))
        if state_dir is not None:
            from .preset_policy import load_cached_policy
            from core.preset_policy import policy_scope
            scopes.enter_context(policy_scope(load_cached_policy(state_dir)))
        return parse_deep(str(file_path), handle)


def parse_replay_for_cloud_ex(
    file_path: Path,
    *,
    player_handle: Optional[str] = None,
    state_dir: Optional[Path] = None,
    resolve_pulse: bool = True,
) -> tuple[Optional[CloudGame], Optional[str]]:
    """Parse one .SC2Replay and return ``(CloudGame, None)``, or
    ``(None, reason)`` when the replay is unusable — reason is one of
    the ``SKIP_*`` codes (AI game, unresolved player, no result, parse
    error) so the import-progress UI can tell the user something
    actionable instead of a bare failure count.

    ``player_handle`` is an optional explicit override (e.g. tests).
    Otherwise we resolve through ``state_dir``'s cached cloud value
    or the legacy env-var fallback. ``resolve_pulse=False`` is used by
    full-history workers: the stable toon handle still reaches the cloud,
    whose durable backfill resolves SC2Pulse identity later, without making
    every replay wait on an external network lookup. Fresh replay uploads
    keep the default ``True`` for immediate opponent enrichment.
    """
    try:
        # Lazy import: the analyzer package is only imported when we
        # actually need to parse — keeps startup fast and pairing-only
        # flows from pulling in sc2reader.
        from core.sc2_replay_parser import parse_deep  # type: ignore
    except Exception as exc:  # noqa: BLE001
        # Catch broader than ImportError on purpose. A frozen exe with
        # missing sc2reader data files raises FileNotFoundError; a Qt
        # plugin probe failing inside an analyzer transitive import
        # raises AttributeError. Both used to slip past an
        # ``except ImportError`` clause and bubble up as uncaught
        # exceptions inside the watcher's ThreadPoolExecutor — which
        # silently swallows them. probe_analyzer normalises every
        # failure mode to a single (ok, diag) signal we can act on.
        ok, diag = probe_analyzer()
        if not ok:
            # Raise instead of returning None so the watcher can tell
            # this apart from a per-replay parse failure and avoid
            # marking the file as permanently skipped. probe_analyzer
            # already logged the full diagnostic, so the message we
            # carry on the exception just needs to identify the cause.
            raise AnalyzerImportError(diag or str(exc)) from exc
        from core.sc2_replay_parser import parse_deep  # type: ignore

    handle = ((_OWNED_HINT.get() or "") if _NATIVE_IDENTITY_SCOPE.get() and _OWNED_TOONS.get() is None
              else player_handle or _read_player_handle(state_dir))
    try:
        ctx = _parse_with_preset_policy(parse_deep, file_path, handle or "", state_dir)
    except Exception as exc:  # noqa: BLE001
        log.warning("parse_deep_failed for %s: %s", file_path.name, exc)
        return None, SKIP_PARSE_FAILED

    # Capture this before identity recovery. A resumed artifact still needs
    # the same deterministic "who is me?" fallback as an ordinary replay so
    # we can produce the exact gameId an older agent used for this local file.
    is_resumed = bool(getattr(ctx, "is_resumed_from_replay", False)) or bool(
        getattr(getattr(ctx, "raw", None), "resume_from_replay", False)
    )

    if ctx.is_ai_game and not is_resumed:
        return None, SKIP_AI_GAME

    # The configured handle didn't substring-match any player name in
    # this replay. Before giving up, derive the player toon from the
    # file path (replays live in
    # ``Accounts/<account>/<toon>/Replays/Multiplayer/X.SC2Replay``)
    # and re-resolve "us" by toon_handle. This is the canonical
    # identity SC2 itself uses to write the replay, so it can never be
    # ambiguous the way a substring match against a clan-tagged display
    # name can be. Without this fallback, an unset/stale battleTag
    # silently turns every upload into a no-op — exactly the failure
    # mode that left ``state.uploaded`` empty in v0.3.4 even though the
    # analyzer import worked.
    if not _NATIVE_IDENTITY_SCOPE.get() and (not ctx.me or not ctx.opponent):
        toon = _toon_handle_from_path(file_path)
        if toon and getattr(ctx, "all_players", None):
            me_p, opp_p = _resolve_by_toon(ctx.all_players, toon)
            if me_p and opp_p and me_p.name:
                # Re-parse with the discovered name so the deep-parse
                # extras (build detector, opp_strategy, build_log) are
                # keyed off the right player. parse_deep is the only
                # path that fills those — calling _resolve_me_opp on
                # the existing ctx would skip them.
                try:
                    with ExitStack() as scopes:
                        # Keep the exact replay slot when a teammate shares
                        # this name or matches its substring.
                        if len(ctx.all_players) > 2:
                            scopes.enter_context(owned_replay_identity((toon,)))
                        ctx = _parse_with_preset_policy(parse_deep, file_path, me_p.name, state_dir)
                except Exception as exc:  # noqa: BLE001
                    log.warning(
                        "parse_deep_failed_after_toon_recovery for %s: %s",
                        file_path.name,
                        exc,
                    )
                    return None, SKIP_PARSE_FAILED
                # Promote the discovered name into the local cache so
                # the NEXT replay's first parse already picks up "us"
                # without needing the toon-fallback re-parse. Without
                # this, every replay in a backfill where the cloud
                # handle is wrong/stale costs two full parse_deep
                # calls (~2× slowdown). One promotion fixes the whole
                # backfill from that point on.
                if state_dir is not None and _CACHE_PROMOTION_ALLOWED.get():
                    cached = _read_player_handle(state_dir)
                    if cached != me_p.name:
                        try:
                            from .player_handle import write_cache
                            write_cache(state_dir, me_p.name)
                            log.info(
                                "player_handle_cache_repaired old=%r new=%r "
                                "reason=cloud_handle_did_not_match_replay",
                                cached,
                                me_p.name,
                            )
                        except OSError:
                            log.warning(
                                "player_handle_cache_repair_failed",
                            )

                # The second parse is normally identical apart from player
                # identity, but recompute defensively in case a parser version
                # only surfaces its direct hijack-event evidence on this pass.
                is_resumed = is_resumed or bool(
                    getattr(ctx, "is_resumed_from_replay", False)
                ) or bool(
                    getattr(getattr(ctx, "raw", None),
                            "resume_from_replay", False)
                )

    owned = _OWNED_TOONS.get()
    if (not ctx.me or not ctx.opponent or (owned is not None and
            (str(getattr(ctx.me, "handle", "")) not in owned
             or str(getattr(ctx.opponent, "handle", "")) in owned))):
        _report_unresolved_candidates(getattr(ctx, "all_players", ()))
        return None, SKIP_PLAYER_UNRESOLVED

    me = ctx.me
    opp = ctx.opponent
    if is_resumed:
        # Do not discard this locally. Older agents uploaded Resume/Take
        # Command artifacts as real wins/losses; Full Re-sync must send an
        # explicit marker for the same gameId so the cloud can quarantine the
        # already-stored row. Keep this payload deliberately shallow: no Pulse
        # lookup, MMR, macro, build, or spatial work is meaningful for a
        # synthetic replay branch.
        return _build_resumed_cloud_game(ctx, me, opp), None

    result = _result_str(me.result)
    if result is None:
        return None, SKIP_NO_RESULT

    macro_breakdown, derived_macro_score = _compute_macro_breakdown(ctx)
    from .camera_signature import extract_my_mechanics
    mechanics = extract_my_mechanics(getattr(ctx, "raw", None), getattr(me, "pid", None),
                                     getattr(ctx, "length_seconds", None))
    if mechanics:
        macro_breakdown = {**(macro_breakdown or {}), "myMechanics": mechanics}
    apm_curve = _compute_apm_curve(ctx)
    # Backfill per-player APM/SPM averages on the macro_breakdown's
    # player_stats so the SPA's Replay Player Unit Statistics table
    # can render APM/SPM for BOTH sides without merging two payloads
    # at render time. The slim-row apm/spm fields only carry my-side
    # values; opp's averages have to come from apm_curve.
    if macro_breakdown is not None and apm_curve is not None:
        _merge_apm_into_player_stats(macro_breakdown, apm_curve)
    # Per-replay spatial extracts (battle/death/proxy/building points
    # in world coords + map bounds). The cloud rasterises these across
    # N games per map for the Map Intel heatmaps; without the upload
    # the heatmaps stay empty no matter how many replays the user
    # syncs. Best-effort — failures fall back to None and the heatmap
    # tiles surface their "no spatial data" empty state.
    spatial = _compute_spatial_extract(ctx)
    # Compute playback after the other fields so its budget is the exact
    # remaining request capacity, not a fixed 0.75 MiB metadata reservation.
    map_playback = None

    is_ladder = _is_ladder_game(ctx)

    opponent = {
        "displayName": _sanitize_name(opp.name),
        "race": opp.race or "U",
    }
    if opp.mmr is not None:
        opponent["mmr"] = int(opp.mmr)
        opponent["mmrSource"] = "replay"
    else:
        # Explicit provenance keeps game-time comparisons separate from the
        # API's optional current-Pulse opponent rating enrichment.
        opponent["mmrSource"] = "unavailable"
    # League banding signal for the cloud's ladder-meta / benchmark
    # aggregations (both filter on ``opponent.leagueId``). The parser
    # normalizes the replay's initData enum to 0=Bronze..6=Grandmaster
    # (core.sc2_replay_parser._get_player_league_id). Ladder games only:
    # the cloud treats the opponent's league as a proxy for the bracket
    # the game was played in, which matchmaking guarantees on ladder but
    # a custom lobby doesn't. Unknown (None) is trusted like elsewhere
    # in this function — old parses shouldn't drop the field.
    if is_ladder is not False and getattr(opp, "league_id", None) is not None:
        try:
            opponent["leagueId"] = int(opp.league_id)
        except (TypeError, ValueError):
            pass
    # Identity: keep the in-replay toon_handle as the storage key
    # (`pulseId`) so the existing per-opponent record stays stable even
    # when SC2Pulse is offline or the lookup misses. Always emit the
    # raw toon under `toonHandle`. Fresh uploads attempt SC2Pulse here;
    # full-history workers defer it to the cloud's durable backfill. The
    # server remains authoritative on whether to overwrite a stored
    # pulseCharacterId. Emit ``pulseLookupAttempted`` so the API/cron can
    # distinguish "agent didn't try" from "agent tried and Pulse said no".
    if opp.handle:
        opponent["toonHandle"] = str(opp.handle)
        opponent["pulseId"] = str(opp.handle)
        if resolve_pulse:
            pulse_character_id = _resolve_pulse_character_id(
                opp,
                file_path=file_path,
            )
            opponent["pulseLookupAttempted"] = True
            if pulse_character_id is not None:
                opponent["pulseCharacterId"] = pulse_character_id
        else:
            opponent["pulseLookupAttempted"] = False
    else:
        opponent["pulseLookupAttempted"] = False
    if getattr(ctx, "opp_strategy", None):
        opponent["strategy"] = str(ctx.opp_strategy)

    macro_score_value = getattr(ctx, "macro_score", None)
    if macro_score_value is None and derived_macro_score is not None:
        macro_score_value = derived_macro_score

    # Derive the build logs from the parsed event streams. The legacy
    # parser only fills ctx.build_log / ctx.early_build_log for the
    # "us" perspective, so before we ship the upload we synthesize the
    # opponent equivalents from ctx.opp_events. Without this the cloud
    # received empty oppBuildLog arrays and the Save-as-new-build flow
    # for the opponent panel had nothing to capture.
    my_build_log = list(getattr(ctx, "build_log", []) or [])
    early_build_log = list(getattr(ctx, "early_build_log", []) or [])
    opp_build_log = list(getattr(ctx, "opp_build_log", []) or [])
    opp_early_build_log = list(getattr(ctx, "opp_early_build_log", []) or [])
    if not opp_build_log or not opp_early_build_log:
        derived_full, derived_early = _build_log_from_events(
            getattr(ctx, "opp_events", None),
        )
        if not opp_build_log and derived_full:
            opp_build_log = derived_full
        if not opp_early_build_log and derived_early:
            opp_early_build_log = derived_early

    # Cap each list at the server's schema maxItems. Lists are produced
    # by ``build_log_lines`` already sorted ascending by event time, so
    # ``[:N]`` keeps the earliest N events — which is exactly the window
    # the build-order timeline and rules engine read. We capture the
    # pre-cap sizes so the post-cap INFO line can flag truncation: silent
    # truncation would be confusing if a user later saw the build-order
    # timeline stop at the cap minute.
    my_build_log_pre = len(my_build_log)
    opp_build_log_pre = len(opp_build_log)
    my_build_log = my_build_log[:_BUILD_LOG_CAP]
    early_build_log = early_build_log[:_EARLY_BUILD_LOG_CAP]
    opp_build_log = opp_build_log[:_BUILD_LOG_CAP]
    opp_early_build_log = opp_early_build_log[:_EARLY_BUILD_LOG_CAP]
    if (
        my_build_log_pre > _BUILD_LOG_CAP
        or opp_build_log_pre > _BUILD_LOG_CAP
    ):
        log.info(
            "build_log_truncated file=%s build_log=%d->%d "
            "opp_build_log=%d->%d cap=%d",
            file_path.name,
            my_build_log_pre, len(my_build_log),
            opp_build_log_pre, len(opp_build_log),
            _BUILD_LOG_CAP,
        )

    # A compact, versioned behavioral signature powers the private
    # opponent-profile identity matcher.  It records logical control-group
    # habits (which numbered groups are set/recalled, transitions, double
    # taps) plus a bounded opening-milestone sequence.  This is intentionally
    # NOT described as a physical keyboard layout: replay files expose
    # control-group actions, not the player's key bindings.
    play_signature = _compute_opponent_play_signature(
        ctx,
        opponent_pid=getattr(opp, "pid", None),
        opp_build_log=opp_build_log,
        apm_curve=apm_curve,
    )
    if play_signature is not None:
        opponent["playSignature"] = play_signature
    # Index the player's replay character as well as their opponent. Share
    # the decoded camera stream and APM curve, but never the PIDs or logs.
    my_signature = None
    my_name = None
    my_pid = getattr(me, "pid", None)
    if (_match_format(ctx) in (None, "1v1") and _player_count(ctx) in (None, 2)
            and type(my_pid) is int and my_pid > 0 and my_pid != getattr(opp, "pid", None)
            and getattr(me, "handle", None)):
        my_signature = _compute_player_play_signature(
            ctx, player_pid=my_pid, build_log=my_build_log, apm_curve=apm_curve, is_me=True,
        )
        # Never use an account login, path or local alias as the ladder name.
        name = _sanitize_name(getattr(me, "name", "") or "")
        if name and len(name) <= 80 and not re.search(r"[\x00-\x1f\x7f]", name):
            my_name = name
    # sc2reader already hashes the original file during load. This is a
    # dedupe hint only, never a marker that a replay backup exists.
    replay_hash = getattr(getattr(ctx, "raw", None), "filehash", None)
    if not isinstance(replay_hash, str) or not re.fullmatch(r"[0-9a-f]{64}", replay_hash):
        replay_hash = None

    # One-line INFO summary of what we're about to ship. Lets the user
    # confirm at a glance whether the rich payload (macroBreakdown +
    # oppBuildLog + apmCurve + spatial) actually got produced for this
    # replay, or whether one of the fail-soft paths swallowed it. The
    # SPA shows "Macro breakdown not available" / "No opponent build
    # extracted yet" empty states whenever a field is missing, so a
    # post-mortem from the agent log to the dashboard becomes a single
    # grep against this line.
    log.info(
        "replay_payload_ready file=%s build_log=%d opp_build_log=%d "
        "macro_breakdown=%s apm_curve=%s spatial=%s",
        file_path.name,
        len(my_build_log),
        len(opp_build_log),
        "yes" if macro_breakdown is not None else "no",
        "yes" if apm_curve is not None else "no",
        "yes" if spatial is not None else "no",
    )

    # Resolve the streamer's MMR through a layered fallback so the
    # session widget's Tier-1/Tier-2 fallbacks in
    # ``apps/api/src/services/games.js`` actually have a number to
    # pin to. The v0.5.5 attempt (`getattr(me, "scaled_rating", None)`)
    # was a no-op — ``me`` is a ``PlayerInfo`` dataclass that only
    # surfaces ``mmr``, never ``scaled_rating`` — so it always fell
    # through to the original ``me.mmr`` path and the streamer kept
    # seeing ``— MMR`` on the overlay. The new helper walks
    # ``ctx.raw.players`` directly so every supported sc2reader player
    # shape is covered while deep parsing stays at load_level=4 for
    # definitive Resume-from-Replay detection. One
    # INFO line per parse documents the resolution path so a streamer
    # grepping their agent log can see exactly which source supplied
    # (or didn't supply) their MMR.
    my_mmr = _resolve_my_mmr(ctx, me, file_path=file_path)

    # Forward the raw toon_handle so the cloud session-widget MMR
    # fallback can resolve the streamer's current 1v1 ladder rating via
    # SC2Pulse even when no game in their history carries `myMmr` and
    # they haven't pasted a numeric pulseId into Settings → Profile.
    my_toon_handle_raw = getattr(me, "handle", None)
    my_toon_handle = (
        str(my_toon_handle_raw).strip()
        if my_toon_handle_raw not in (None, "")
        else None
    )

    # ``race`` is the concrete spawned race. Keep the queue selection
    # separately so Random's own ladder/MMR series is not attributed to
    # whichever race the replay happened to spawn.
    my_ladder_race_raw = (
        getattr(me, "selected_race", None)
        or getattr(me, "race", None)
    )
    started_at_raw = getattr(ctx, "started_at_iso", None)

    game = CloudGame(
        game_id=str(ctx.game_id),
        date_iso=_to_iso(ctx.date_iso),
        result=result,
        my_race=str(me.race),
        my_ladder_race=(
            str(my_ladder_race_raw) if my_ladder_race_raw else None
        ),
        my_build=getattr(ctx, "my_build", None),
        preset_evidence=getattr(ctx, "preset_evidence", None),
        map_name=str(ctx.map_name),
        duration_sec=int(ctx.length_seconds or 0),
        macro_score=macro_score_value,
        # PlayerInfo has no apm/spq fields; reading them off ``me`` sent
        # null on every game. Derive both from the payloads built above.
        apm=_my_average_apm(apm_curve, getattr(me, "pid", None)),
        spq=_my_spending_quotient(macro_breakdown),
        my_mmr=my_mmr,
        my_league_id=getattr(me, "league_id", None),
        my_toon_handle=my_toon_handle,
        my_play_signature=my_signature,
        my_display_name=my_name,
        play_signature_sha256=replay_hash,
        player_count=_player_count(ctx),
        match_format=_match_format(ctx),
        player_build_orders=_player_build_orders(ctx),
        is_ladder_game=is_ladder,
        game_version=getattr(ctx, "game_version", None),
        game_build=getattr(ctx, "game_build", None),
        opponent=opponent,
        build_log=my_build_log,
        build_log_full=(getattr(ctx, "build_log_full", None) or [])[:_BUILD_LOG_CAP],
        build_log_supply=(getattr(ctx, "build_log_supply", None) or [])[:_BUILD_LOG_CAP],
        early_build_log=early_build_log,
        opp_early_build_log=opp_early_build_log,
        opp_build_log=opp_build_log,
        macro_breakdown=macro_breakdown,
        apm_curve=apm_curve,
        spatial=spatial,
        map_playback=map_playback,
        started_at=(
            _to_iso(started_at_raw)
            if started_at_raw not in (None, "", "unknown")
            else None
        ),
    )
    from .upload_json import GAME_BODY_MAX_BYTES, compact_json_bytes, playback_byte_budget
    try:
        budget = playback_byte_budget(game.to_payload())
        while budget <= 0 and game.player_build_orders:
            _reduce_player_build_orders(game)
            budget = playback_byte_budget(game.to_payload())
        if budget <= 0:
            raise PlaybackBudgetExceeded("Game analysis alone exceeds the API request capacity")
        # Complete recordings use separate immutable R2 segments. Ordinary
        # analytics stay small and no long recording must be coarsened to fit
        # the game-details object or its request budget.
        try:
            raw = _raw_map_playback(ctx, _load_sc2ra_package_module("map_playback_data"))
        except Exception:  # noqa: BLE001 - the inline path below logs and degrades
            raw = None
        if state_dir is not None and raw and raw.get("fidelity", {}).get("positions") == "engine" and raw.get("fidelity", {}).get("complete") is True:
            game.playback_artifact_path = _build_segmented_playback(ctx, raw, Path(state_dir), file_path)
        else:
            game.map_playback = _compute_map_playback(ctx, max_bytes=budget)
        while len(compact_json_bytes({"games": [game.to_payload()]})) > GAME_BODY_MAX_BYTES:
            if not game.player_build_orders:
                raise PlaybackBudgetExceeded("Complete game analysis exceeds the API request capacity")
            _reduce_player_build_orders(game)
    except PlaybackBudgetExceeded as exc:
        log.warning("map_playback_budget_exceeded: %s", exc)
        return None, "playback_budget_exceeded"
    return game, None


def _build_segmented_playback(
    ctx: Any,
    raw: Dict[str, Any],
    state_dir: Path,
    file_path: Path,
) -> Optional[str]:
    """Spool a complete engine recording as bounded segments, or ``None``.

    Playback is additive and must never block the game analysis it
    accompanies. A recording that cannot be segmented (no matching native
    observation file, lifecycle data the viewer cannot hold, a local write
    failure) used to escape the parser: the replay was neither uploaded nor
    skipped, so every sweep re-parsed it and the import card stalled with
    files "remaining". The analysis now syncs without the recording, which
    leaves any playback already stored in the cloud untouched.
    ``PlaybackBudgetExceeded`` still propagates: that explicit capacity
    outcome is what an on-demand recording reports to the website.
    """
    from .playback_artifacts import build_bundle, source_artifact_digest

    try:
        source_sha = source_artifact_digest(Path(getattr(ctx, "file_path", None) or getattr(ctx, "replay_path", None)), raw)
        # Full identities live in every content-addressed manifest/chunk;
        # short directory shards avoid Windows MAX_PATH on deep state dirs.
        destination = state_dir / "playback-artifacts" / source_sha[:2] / source_sha[2:10]
        try:
            markers = _load_sc2ra_package_module("map_playback_data").detect_battle_markers(
                raw.get("my_stats") or [], raw.get("opp_stats") or [],
                raw.get("my_events") or [], raw.get("opp_events") or [], raw["game_length"])
        except Exception:  # noqa: BLE001 - markers are optional, as in the inline path
            markers = []
        return str(build_bundle(raw, destination, source_sha256=source_sha, battle_markers=markers))
    except PlaybackBudgetExceeded:
        raise
    except Exception as exc:  # noqa: BLE001
        log.warning(
            "map_playback_segments_unavailable file=%s error=%s: %s "
            "(game analysis still syncs without this recording)",
            file_path.name, type(exc).__name__, exc,
        )
        return None


def _reduce_player_build_orders(game: CloudGame) -> None:
    """Shed optional charts first, then logs, keeping the roster if possible."""
    for fields in (("stats_events", "unit_timeline", "production_buildings"), ("buildLog",)):
        removed = False
        for player in game.player_build_orders or []:
            for field in fields:
                if field in player:
                    del player[field]
                    removed = True
        if removed:
            return
    game.player_build_orders = None


def _player_build_orders(ctx: Any) -> Optional[List[Dict[str, Any]]]:
    """Retain one PID-scoped build and army timeline per multiplayer slot."""
    players = getattr(ctx, "all_players", None) or []
    if not 2 < len(players) <= 16 or _match_format(ctx) == "1v1":
        return None
    pids = [getattr(p, "pid", None) for p in players]
    if (any(type(pid) is not int or not 1 <= pid <= 16 for pid in pids)
            or len(set(pids)) != len(players)):
        return None
    me, opp = getattr(ctx.me, "pid", None), getattr(ctx.opponent, "pid", None)
    logs = getattr(ctx, "other_build_logs", None) or {}
    if me not in pids or opp not in pids or me == opp or set(logs) != set(pids) - {me, opp}:
        # Do not mark an old parser's merged opponent stream as isolated.
        return None

    rows = []
    for player in players:
        pid = player.pid
        row: Dict[str, Any] = {
            "pid": pid,
            "name": re.sub(r"[\x00-\x1f\x7f]", "", _sanitize_name(player.name))[:80].strip() or f"Player {pid}",
            "race": re.sub(r"[\x00-\x1f\x7f]", "", player.race or "")[:24].strip() or "Unknown",
            "side": "me" if pid == me else "opp" if pid == opp else "other",
        }
        team = getattr(player, "team_id", None)
        if type(team) is int and 1 <= team <= 16:
            row["teamId"] = team
        rows.append(row)
        if pid in (me, opp):
            continue
        row["buildLog"] = [line[:256] for line in logs[pid][:_BUILD_LOG_CAP]]
        try:
            # Only this player's perspective. Never relabel the original
            # pair's sampled army or building lifetimes for another PID.
            macro = _load_sc2ra_module("core.event_extractor").extract_macro_events(ctx.raw, pid)
            samples = _downsample_stats_events(macro.get("stats_events") or [])[:5000]
            timeline = _downsample_unit_timeline(
                macro.get("unit_timeline") or [],
                kept_times=[int(s["time"]) for s in samples],
            )
            row["stats_events"] = samples
            row["unit_timeline"] = [
                {"time": t["time"], "my": t["my"]} for t in timeline[:5000]
            ]
            buildings = macro.get("production_buildings")
            if isinstance(buildings, list) and len(buildings) <= 2000:
                row["production_buildings"] = buildings
        except Exception as exc:  # noqa: BLE001
            log.warning("multiplayer_macro_unavailable pid=%s: %s", pid, exc)
    return rows


def _build_log_from_events(
    events: Any,
) -> tuple[list, list]:
    """Format an event-stream list as build-log strings.

    Returns ``(full, early)`` where ``early`` is capped at the first
    five minutes (matching the SPA's ``early_build_log`` semantics).
    Empty lists on failure — never raises.

    Failure modes are logged at WARNING (not DEBUG): the SPA's dual
    build-order timeline renders an empty "No opponent build extracted
    yet" panel when these lists are empty, so a silent failure here is
    indistinguishable from a parse with no opp_events. WARNING makes
    the cause visible in standard agent logs without forcing the user
    to flip log_level=DEBUG to diagnose.
    """
    if not events:
        return [], []
    try:
        from core.event_extractor import build_log_lines  # type: ignore
    except Exception as exc:  # noqa: BLE001
        log.warning("build_log_lines_unavailable: %s", exc)
        return [], []
    try:
        full = list(build_log_lines(events, cutoff_seconds=None))
    except Exception as exc:  # noqa: BLE001
        log.warning("build_log_lines_full_failed: %s", exc)
        full = []
    try:
        early = list(build_log_lines(events, cutoff_seconds=300))
    except Exception as exc:  # noqa: BLE001
        log.warning("build_log_lines_early_failed: %s", exc)
        early = []
    return full, early


def _compute_opponent_play_signature(
    ctx: Any,
    *,
    opponent_pid: Any,
    opp_build_log: Any,
    apm_curve: Optional[Dict[str, Any]] = None,
) -> Optional[Dict[str, Any]]:
    """Compatibility entry point for the opponent and offline corpus audit."""
    return _compute_player_play_signature(
        ctx, player_pid=opponent_pid, build_log=opp_build_log, apm_curve=apm_curve, is_me=False,
    )


def _compute_player_play_signature(
    ctx: Any,
    *,
    player_pid: Any,
    build_log: Any,
    apm_curve: Optional[Dict[str, Any]],
    is_me: bool,
) -> Optional[Dict[str, Any]]:
    """Return a bounded player behavior signature for identity matching.

    Fixed-size group, timing and command aggregates accompany at most eighteen
    build milestones. Missing evidence families stay absent. Replay commands
    describe logical actions, not the player's physical keyboard bindings.
    """
    from .play_signature import extract_behavior_signature, _clock
    from .group_signature import extract_group_membership_signature
    from .camera_signature import extract_camera_signature

    try:
        behavior = extract_behavior_signature(
            getattr(ctx, "raw", None),
            opponent_pid=player_pid,
            game_length_sec=getattr(ctx, "length_seconds", None),
        )
    except Exception as exc:  # noqa: BLE001 - optional evidence must not lose a replay
        log.warning("play_signature_behavior_failed: %s", exc)
        behavior = {}
    replay = getattr(ctx, "raw", None)
    length = getattr(ctx, "length_seconds", None)
    if behavior.get("actions"):
        try:
            # Reuse the existing upload pass. Offline replay audits also call
            # this function directly and can build the same curve from ctx.
            curve = apm_curve if apm_curve is not None else _compute_apm_curve(ctx)
            pace = _signature_pace(curve, player_pid, length, is_me=is_me)
            if pace is not None:
                behavior["actions"]["pace"] = pace
        except Exception as exc:  # noqa: BLE001 - optional pace must not lose other evidence
            log.warning("play_signature_pace_failed: %s", exc)
    if behavior.get("controlGroups"):
        try:
            membership = extract_group_membership_signature(
                replay, opponent_pid=player_pid, game_length_sec=length,
            )
            if membership:
                behavior["controlGroups"].update(membership)
        except Exception as exc:  # noqa: BLE001 - independent optional channel
            log.warning("play_signature_membership_failed: %s", exc)
    if replay is not None:
        try:
            fps, active_seconds = _clock(replay, length)
            camera = extract_camera_signature(
                replay, opponent_pid=player_pid, fps=fps, active_seconds=active_seconds,
            )
            if camera is not None:
                behavior["camera"] = camera
        except Exception as exc:  # noqa: BLE001 - independent optional channel
            log.warning("play_signature_camera_failed: %s", exc)
    build = _build_milestone_signature(build_log)
    if not behavior and build is None:
        return None
    signature: Dict[str, Any] = {
        "version": _PLAY_SIGNATURE_VERSION,
        "windowSec": _PLAY_SIGNATURE_WINDOW_SEC,
        **behavior,
    }
    if build is not None:
        signature["build"] = build
    return signature


def _signature_pace(curve: Any, player_pid: Any, length: Any, *, is_me: bool = False) -> Optional[Dict[str, Any]]:
    """Whole-game actions and selections per minute, matching web/lib/apm.ts.

    Match the canonical player slot and perspective flag together. The uploader's
    slim-row APM is never the opponent's. Duration weighting handles a partial
    last window and SC2's average keeps SPM on the player's own clock.
    """
    if not curve or curve.get("v") != APM_CURVE_VERSION or type(player_pid) is not int:
        return None
    matches = [row for row in curve.get("players", []) if row.get("pid") == player_pid]
    if len(matches) != 1 or matches[0].get("is_me") is not is_me:
        return None
    row = matches[0]
    apm, source = row.get("avg_apm"), row.get("avg_apm_source")
    if source not in (APM_SOURCE_SC2, APM_SOURCE_EVENTS) or type(apm) not in (int, float) or not 0 < apm <= _APM_SCHEMA_MAX:
        return None
    pace = {"apm": apm, "source": source}
    samples = row.get("samples") or []
    actions = selections = 0.0
    for i, sample in enumerate(samples):
        rates = (sample.get("apm"), sample.get("spm"))
        if not all(type(n) in (int, float) and math.isfinite(n) and n >= 0 for n in rates):
            return pace
        end = samples[i + 1]["t"] if i + 1 < len(samples) else int(length)
        span = end - sample["t"]
        if span <= 0:
            return pace
        actions += rates[0] * span
        selections += rates[1] * span
    if actions > 0:
        spm = round(apm * selections / actions, 1)
        if 0 <= spm <= _APM_SCHEMA_MAX:
            pace["spm"] = spm
    return pace


def _control_group_signature(
    replay: Any,
    *,
    opponent_pid: Any,
    game_length_sec: Any,
) -> Optional[Dict[str, Any]]:
    """Compatibility entry point for the versioned replay behavior extractor."""
    from .play_signature import extract_behavior_signature

    return extract_behavior_signature(
        replay, opponent_pid=opponent_pid, game_length_sec=game_length_sec,
    ).get("controlGroups")


def _control_group_action(event: Any) -> Optional[str]:
    from .play_signature import control_group_action

    return control_group_action(event)


def _play_signature_event_pid(event: Any) -> Optional[int]:
    from .play_signature import event_pid

    return event_pid(event)


def _play_signature_event_seconds(event: Any, fps: float) -> Optional[float]:
    from .play_signature import event_seconds

    return event_seconds(event, fps)


def _build_milestone_signature(lines: Any) -> Optional[Dict[str, Any]]:
    """Compact a verbose opponent build log into discriminative milestones."""
    if not isinstance(lines, (list, tuple)):
        return None
    milestones: List[Dict[str, Any]] = []
    occurrences: Dict[str, int] = {}
    for raw in lines:
        if not isinstance(raw, str):
            continue
        match = _PLAY_SIGNATURE_BUILD_LINE_RE.match(raw.strip())
        if not match:
            continue
        try:
            at_sec = (
                int(match.group("minutes")) * 60
                + float(match.group("seconds"))
            )
        except (TypeError, ValueError):
            continue
        # At game start tracker events describe the starting state, UI
        # beacons and cosmetic rewards. These alone can exhaust the budget.
        if at_sec <= 2.5 or at_sec > _PLAY_SIGNATURE_WINDOW_SEC or float(match.group("seconds")) >= 60:
            continue
        name = re.sub(r"\s+", " ", match.group("name")).strip()[:64]
        key = re.sub(r"[^a-z0-9]+", "", name.lower())
        if (not key or key in _PLAY_SIGNATURE_NOISE or key.endswith("cocoon")
                or key.startswith(("beacon", "reward", "spray", "changeling", "broodling", "locustmp"))):
            continue
        # Every replay starts with the main structure.  Its t=0 entry carries
        # no identity information, but later expansions of the same token do.
        if key in _PLAY_SIGNATURE_STARTING_BASES and at_sec <= 15:
            continue
        count = occurrences.get(key, 0)
        if count >= 2:
            continue
        occurrences[key] = count + 1
        milestones.append({
            "atSec": int(round(at_sec / 5.0) * 5),
            "name": name,
        })
        if len(milestones) >= _PLAY_SIGNATURE_BUILD_MILESTONES:
            break
    return {"milestones": milestones} if milestones else None


_RAW_MAP_PLAYBACK_CACHE_ATTR = "_sc2tools_raw_map_playback_cache"


def _raw_map_playback(ctx: Any, playback_mod: Any) -> Optional[Dict[str, Any]]:
    """Build the perspective-aware playback once for both cloud extracts.

    Spatial extraction and the interactive map payload are produced in the
    same upload pass. The replay walk is expensive, so cache its raw result on
    that parse context (including ``None`` failures) and let both consumers
    reuse it. The cache key includes the selected player because that name is
    what the engine uses to assign my_events versus opp_events.
    """
    me = getattr(ctx, "me", None)
    replay_path = getattr(ctx, "file_path", None) or getattr(ctx, "replay_path", None)
    player_name = getattr(me, "name", None) if me is not None else None
    if not replay_path or not player_name:
        return None
    player_pid = getattr(me, "pid", None) if (_player_count(ctx) or 0) > 2 else None
    key = (str(replay_path), str(player_name), player_pid)
    cached = getattr(ctx, _RAW_MAP_PLAYBACK_CACHE_ATTR, None)
    if (
        isinstance(cached, tuple)
        and len(cached) == 2
        and cached[0] == key
    ):
        return cached[1]
    try:
        # Identical names in a team game need the PID to disambiguate.
        identity = {"player_pid": player_pid} if player_pid is not None else {}
        playback = playback_mod.build_playback_data(*key[:2], **identity)
    except Exception as exc:  # noqa: BLE001
        log.debug("map_playback_build_failed: %s", exc)
        playback = None
    try:
        setattr(ctx, _RAW_MAP_PLAYBACK_CACHE_ATTR, (key, playback))
    except Exception:  # noqa: BLE001
        # A slots-only third-party context remains supported; it merely loses
        # the optimization and both additive outputs still fail independently.
        pass
    return playback


# Half-width of the window around a battle marker used to measure who lost
# more army value. PlayerStatsEvents arrive every ~10 s, so a narrower
# window can miss the sample that records the fight's losses.
_DEATH_ZONE_WINDOW_SEC = 10.0
# A unit's death position is trusted only when its final observed waypoint
# is stamped at the death itself (morph "deaths" carry no position).
_DEATH_POSITION_TOLERANCE_SEC = 0.05


def _army_value_lost(
    stats: List[Dict[str, Any]], t0: float, t1: float, interp: Any,
) -> Optional[float]:
    """Army value (minerals + gas) one side lost between ``t0`` and ``t1``.

    Reads the cumulative ``lost`` counter the playback stats carry.
    Returns ``None`` when the stats predate that counter.

    Example:
        >>> stats = [{"time": 0.0, "lost": 0}, {"time": 20.0, "lost": 400}]
        >>> _army_value_lost(stats, 0.0, 20.0, interp)
        400.0
    """
    if not stats or any("lost" not in s for s in stats):
        return None
    return max(0.0, float(interp(stats, t1, "lost")) - float(interp(stats, t0, "lost")))


def _unit_death_position(unit: Dict[str, Any]) -> Optional[Tuple[float, float]]:
    """Return the (x, y) where a unit died, if it was observed there.

    Waypoints are ``[t, x, y, t, x, y, …]`` (compact playback) or a list of
    ``(t, x, y)`` rows (raw tracks); both are accepted.

    Example:
        >>> _unit_death_position({"died": 5.0, "waypoints": [1.0, 2.0, 3.0, 5.0, 8.0, 9.0]})
        (8.0, 9.0)
    """
    died = unit.get("died")
    waypoints = unit.get("waypoints") or []
    if not isinstance(died, (int, float)) or not waypoints:
        return None
    last = waypoints[-1] if isinstance(waypoints[0], (list, tuple)) else waypoints[-3:]
    if len(last) < 3 or not all(isinstance(v, (int, float)) for v in last[:3]):
        return None
    if abs(float(last[0]) - float(died)) > _DEATH_POSITION_TOLERANCE_SEC:
        return None
    return float(last[1]), float(last[2])


def _army_death_centroid(
    units: List[Dict[str, Any]], t0: float, t1: float,
) -> Optional[Tuple[float, float]]:
    """Centroid of the non-worker unit deaths observed in ``[t0, t1]``.

    Example:
        >>> _army_death_centroid([{"died": 5.0, "waypoints": [5.0, 10.0, 20.0]}], 0.0, 9.0)
        (10.0, 20.0)
    """
    points = []
    for unit in units or []:
        died = unit.get("died")
        if unit.get("is_worker") or not isinstance(died, (int, float)):
            continue
        if t0 <= float(died) <= t1:
            position = _unit_death_position(unit)
            if position is not None:
                points.append(position)
    if not points:
        return None
    return (
        sum(p[0] for p in points) / len(points),
        sum(p[1] for p in points) / len(points),
    )


def _battle_loss_windows(
    battles: List[Dict[str, Any]],
) -> List[Optional[Tuple[float, float]]]:
    """Per-battle ``(t0, t1)`` windows for measuring army losses.

    Each window spans ±``_DEATH_ZONE_WINDOW_SEC`` around the battle but is
    clipped at the midpoint to a neighbouring battle, so two nearby
    fights never count the same losses. Battles without a time get
    ``None``.

    Example:
        >>> _battle_loss_windows([{"time": 100.0}, {"time": 112.0}])
        [(90.0, 106.0), (106.0, 122.0)]
    """
    times = [b.get("time") if isinstance(b.get("time"), (int, float)) else None
             for b in battles]
    known = sorted(float(t) for t in times if t is not None)
    windows: List[Optional[Tuple[float, float]]] = []
    for t in times:
        if t is None:
            windows.append(None)
            continue
        t0, t1 = float(t) - _DEATH_ZONE_WINDOW_SEC, float(t) + _DEATH_ZONE_WINDOW_SEC
        earlier = [o for o in known if o < t]
        later = [o for o in known if o > t]
        if earlier:
            t0 = max(t0, (earlier[-1] + t) / 2.0)
        if later:
            t1 = min(t1, (t + later[0]) / 2.0)
        windows.append((t0, t1))
    return windows


def _death_zone_sample(
    battle: Dict[str, Any],
    window: Optional[Tuple[float, float]],
    playback: Dict[str, Any],
    playback_mod: Any,
) -> Optional[Dict[str, Any]]:
    """Turn one battle into a death-zone point when the user lost it.

    ``detect_battle_markers`` only reports ``{time, x, y, side}``, so the
    losses are measured here: army value each side lost within the
    battle's ``window``. A point is emitted only when the user lost more
    than the opponent, weighted by the net loss and placed at the
    centroid of the user's army deaths in that window (falling back to
    the battle marker). This is the Map Intel "where my army died" layer;
    before this, the list was always empty.
    """
    interp = getattr(playback_mod, "interp", None)
    if window is None or interp is None:
        return None
    t0, t1 = window
    my_lost = _army_value_lost(playback.get("my_stats") or [], t0, t1, interp)
    opp_lost = _army_value_lost(playback.get("opp_stats") or [], t0, t1, interp)
    if my_lost is None or opp_lost is None or my_lost <= opp_lost:
        return None
    position = _army_death_centroid(playback.get("my_units") or [], t0, t1)
    x, y = position if position is not None else (battle["x"], battle["y"])
    return {
        "x": round(float(x), 2),
        "y": round(float(y), 2),
        "weight": round(float(my_lost - opp_lost), 1),
        "time": float(battle["time"]),
    }


# Version of the geometry behind ``spatial.{my,opp}_proxy_classification_v``.
# 1 (from agent 0.16.0) tested every structure at a flat 50 units, which
# counted a standard third base (and its gas / crawlers) as a proxy. 2 is
# the engine's per-structure radius (``_is_canonical_proxy``). The cloud
# reads the version to decide whether a stored row needs the wide-radius
# structures re-tested (apps/api/src/services/proxyClassification.js).
PROXY_CLASSIFICATION_VERSION = 2


def _compute_spatial_extract(ctx: Any) -> Optional[Dict[str, Any]]:
    """Extract per-replay spatial events for the cloud Map Intel heatmaps.

    Mirrors the field names the cloud's SpatialService reads from each
    game document:

      - ``map_bounds``     {minX, minY, maxX, maxY} world rectangle
      - ``my_proxies``     [{x, y}] forward bases / proxies (us)
      - ``opp_proxies``    [{x, y}] forward bases / proxies (opp)
      - ``buildings``      [{x, y}] every building we placed
      - ``battles``        [{x, y, weight}] engagement centroids
      - ``deaths``         [{x, y, weight}] places where our army died

    The legacy SPA owns the canonical extraction in
    ``analytics/spatial.SpatialAggregator`` which reads through
    ``core.map_playback_data.build_playback_data``. We piggyback on
    the same parser so the lists mean exactly what the offline app
    means by them.

    Returns ``None`` (not an empty dict) when nothing is available so
    the upload path simply omits the field instead of forcing the
    cloud to store noise.
    """
    me = getattr(ctx, "me", None)
    opp = getattr(ctx, "opponent", None)
    if me is None or opp is None:
        return None
    try:
        playback_mod = _load_sc2ra_package_module("map_playback_data")
    except Exception as exc:  # noqa: BLE001
        log.debug("spatial_imports_unavailable: %s", exc)
        return None
    try:
        detector_mod = _load_sc2ra_package_module("strategy_detector_base")
        BaseStrategyDetector = detector_mod.BaseStrategyDetector
        proxy_eligible_buildings = set(
            detector_mod.PROXY_ELIGIBLE_BUILDINGS,
        )
    except Exception:
        BaseStrategyDetector = None  # type: ignore
        proxy_eligible_buildings = set()
    replay_path = getattr(ctx, "file_path", None) or getattr(ctx, "replay_path", None)
    player_name = getattr(me, "name", None)
    if not replay_path or not player_name:
        # parse_deep populates ctx.raw but build_playback_data wants a
        # filesystem path. If neither is available we skip rather than
        # raise — the rest of the upload still goes through.
        return None
    playback = _raw_map_playback(ctx, playback_mod)
    if not playback:
        return None
    extract_stats = playback.get("extract_stats")
    extraction_complete = bool(
        isinstance(extract_stats, dict)
        and extract_stats.get("errors") == 0
        and extract_stats.get("proxy_errors") == 0
    )

    map_bounds = None
    try:
        # build_playback_data already resolved authoritative bounds via the
        # production bounds_for(map_name, events, replay) call. Reuse the
        # result; calling bounds_for with the playback dict is the wrong
        # signature and used to silently drop map_bounds.
        b = playback.get("bounds") or playback_mod.DEFAULT_BOUNDS
        if isinstance(b, dict):
            map_bounds = {
                "minX": float(b.get("x_min", 0.0)),
                "minY": float(b.get("y_min", 0.0)),
                "maxX": float(b.get("x_max", 200.0)),
                "maxY": float(b.get("y_max", 200.0)),
            }
    except Exception as exc:  # noqa: BLE001
        log.debug("bounds_for_failed: %s", exc)

    out: Dict[str, Any] = {}
    if map_bounds:
        out["map_bounds"] = map_bounds

    my_pid = getattr(me, "pid", None)
    opp_pid = getattr(opp, "pid", None)

    my_buildings, opp_buildings = _spatial_building_sides(
        playback,
        my_pid,
        opp_pid,
    )
    my_proxy_source_complete = _proxy_event_side_complete(
        playback,
        "my_events",
        proxy_eligible_buildings,
        extraction_complete,
    )
    opp_proxy_source_complete = _proxy_event_side_complete(
        playback,
        "opp_events",
        proxy_eligible_buildings,
        extraction_complete,
    )

    if my_buildings:
        out["buildings"] = my_buildings

    # These rows come from my_events / opp_events, not the lifecycle lists.
    # They are the exact events that produced buildLog, so name/time pairs
    # still correlate after lifecycle morph renames such as CC -> Orbital.
    # Proxy detection deliberately calls the replay engine's canonical
    # BaseStrategyDetector helper, so the desktop's custom-build rules and
    # the cloud evaluator (which trusts this list) share one meaning: a
    # structure is proxied when it stands farther from its owner's first
    # town hall than its radius -- 80 world units for town halls, gas and
    # Spine / Spore Crawlers, 50 for everything else.
    if BaseStrategyDetector is not None and (my_buildings or opp_buildings):
        detector = BaseStrategyDetector(custom_builds=[])
        for prefix, rows, source_complete in (
            ("my", my_buildings, my_proxy_source_complete),
            ("opp", opp_buildings, opp_proxy_source_complete),
        ):
            if not rows or not source_complete:
                continue
            try:
                main_xy = detector._get_main_base_loc(rows)
                if main_xy == (0.0, 0.0):
                    continue
                proxies = [
                    row
                    for row in rows
                    if row.get("name") in proxy_eligible_buildings
                    if detector._is_canonical_proxy(row, main_xy)
                ]
                # The stamp is emitted only after every source building event
                # had finite x/y/time and a canonical name. It therefore means
                # complete classifiability for this side, not merely that one
                # positive proxy was found.
                out[f"{prefix}_proxy_classification_v"] = (
                    PROXY_CLASSIFICATION_VERSION
                )
                if proxies:
                    out[f"{prefix}_proxies"] = proxies
            except Exception as exc:  # noqa: BLE001
                log.debug("%s_proxy_classification_failed: %s", prefix, exc)

    # Battle + death-zone markers — same _detect_battle_markers helper
    # the SPA uses, normalised to {x, y, weight} so the cloud's
    # gridder can drop them straight into the heatmap.
    try:
        markers = playback_mod.detect_battle_markers(
            playback.get("my_stats") or [],
            playback.get("opp_stats") or [],
            playback.get("my_events") or [],
            playback.get("opp_events") or [],
            float(playback.get("game_length") or 0.0),
        ) or []
    except Exception as exc:  # noqa: BLE001
        log.debug("detect_battle_markers_failed: %s", exc)
        markers = []
    battles: list = []
    deaths: list = []
    for m in markers:
        if not isinstance(m, dict):
            continue
        x = m.get("cx", m.get("x"))
        y = m.get("cy", m.get("y"))
        if not isinstance(x, (int, float)) or not isinstance(y, (int, float)):
            continue
        sample = {"x": float(x), "y": float(y)}
        weight = m.get("weight") or m.get("count")
        if isinstance(weight, (int, float)) and weight > 0:
            sample["weight"] = float(weight)
        t = m.get("t") or m.get("time")
        if isinstance(t, (int, float)):
            sample["time"] = float(t)
        battles.append(sample)
    for battle, window in zip(battles, _battle_loss_windows(battles)):
        death_sample = _death_zone_sample(battle, window, playback, playback_mod)
        if death_sample is not None:
            deaths.append(death_sample)
    if battles:
        out["battles"] = battles
    if deaths:
        out["deaths"] = deaths

    return out or None


def _spatial_building_sample(entry: Any) -> Optional[Dict[str, Any]]:
    """Normalize one replay-engine building lifecycle row for spatial use."""
    if not isinstance(entry, dict):
        return None
    x = entry.get("x")
    y = entry.get("y")
    if not isinstance(x, (int, float)) or not isinstance(y, (int, float)):
        return None
    sample: Dict[str, Any] = {"x": float(x), "y": float(y)}
    born = entry.get(
        "time",
        entry.get("born", entry.get("born_t", entry.get("t"))),
    )
    if isinstance(born, (int, float)):
        sample["time"] = float(born)
    unit_name = entry.get("name") or entry.get("unit_type")
    if unit_name:
        sample["name"] = str(unit_name)
    subtype = entry.get("subtype")
    if isinstance(subtype, str) and subtype:
        sample["subtype"] = subtype
    return sample


def _proxy_event_side_complete(
    playback: Dict[str, Any],
    key: str,
    proxy_eligible_buildings: set,
    extraction_complete: bool,
) -> bool:
    """Whether one playback side can safely carry the proxy-classifier stamp.

    The stamp is a completeness assertion used by negative and count-zero
    custom rules. It is deliberately stricter than the heatmap normalizer:
    every canonical building event must retain name, time and finite geometry.
    Lifecycle fallbacks are not stamped because morph renames no longer
    correlate exactly to the build log.
    """
    if not extraction_complete:
        return False
    events = playback.get(key)
    if not isinstance(events, list):
        return False
    found = False
    for entry in events:
        if not isinstance(entry, dict) or entry.get("type") != "building":
            continue
        raw_name = entry.get("name") or entry.get("unit_type")
        if raw_name not in proxy_eligible_buildings:
            # event_extractor deliberately removes these from buildLog, so
            # they cannot participate in a custom proxy rule or correlation.
            continue
        found = True
        sample = _spatial_building_sample(entry)
        if sample is None:
            return False
        raw_time = entry.get(
            "time",
            entry.get("born", entry.get("born_t", entry.get("t"))),
        )
        if not all(
            isinstance(entry.get(axis), (int, float))
            and not isinstance(entry.get(axis), bool)
            and math.isfinite(float(entry[axis]))
            and float(entry[axis]) != 0.0
            for axis in ("x", "y")
        ):
            return False
        name = sample.get("name")
        if not isinstance(name, str) or not name.strip():
            return False
        if (
            not isinstance(raw_time, (int, float))
            or isinstance(raw_time, bool)
            or not math.isfinite(float(raw_time))
        ):
            return False
    return found


def _spatial_building_sides(
    playback: Dict[str, Any],
    my_pid: Any,
    opp_pid: Any,
) -> tuple[list, list]:
    """Return normalized (mine, opponent) building rows.

    Current replay-engine payloads expose the canonical build-log source as
    side-specific event lists. Lifecycle rows are only a compatibility
    fallback because morphs rename them without updating their born time.
    """
    my_events = playback.get("my_events")
    opp_events = playback.get("opp_events")
    if isinstance(my_events, list) or isinstance(opp_events, list):
        mine = [
            sample
            for entry in (my_events if isinstance(my_events, list) else [])
            if isinstance(entry, dict) and entry.get("type") == "building"
            if (sample := _spatial_building_sample(entry)) is not None
        ]
        theirs = [
            sample
            for entry in (opp_events if isinstance(opp_events, list) else [])
            if isinstance(entry, dict) and entry.get("type") == "building"
            if (sample := _spatial_building_sample(entry)) is not None
        ]
        return mine, theirs

    my_source = playback.get("my_buildings")
    opp_source = playback.get("opp_buildings")
    if isinstance(my_source, list) or isinstance(opp_source, list):
        mine = [
            sample
            for entry in (my_source if isinstance(my_source, list) else [])
            if (sample := _spatial_building_sample(entry)) is not None
        ]
        theirs = [
            sample
            for entry in (opp_source if isinstance(opp_source, list) else [])
            if (sample := _spatial_building_sample(entry)) is not None
        ]
        return mine, theirs

    mine: list = []
    theirs: list = []
    for entry in playback.get("buildings") or []:
        sample = _spatial_building_sample(entry)
        if sample is None or not isinstance(entry, dict):
            continue
        owner = entry.get("owner_pid", entry.get("pid", entry.get("owner")))
        if owner == my_pid or owner == "me":
            mine.append(sample)
        elif owner == opp_pid or owner == "opp":
            theirs.append(sample)
    return mine, theirs


# ── Map playback (the cloud's vespene-style replayer) ────────────────
#
# ``core.map_playback_data.build_playback_data`` walks the replay once
# and produces the full playback payload the offline map viewer uses:
# per-unit movement tracks (flat [t, x, y, …] waypoints), building
# events, per-side stats series, playable bounds, spawn locations and
# battle markers. ``_compact_map_playback`` reduces that to a bounded
# upload the cloud stores in the per-game detail blob and the web
# replayer renders. Caps below keep a worst-case 60-minute game to
# roughly a megabyte of JSON.

_PLAYBACK_MAX_UNITS_PER_SIDE = 500
_PLAYBACK_MAX_WAYPOINTS_PER_UNIT = 240
_PLAYBACK_MAX_BUILDINGS_PER_SIDE = 400
_PLAYBACK_STATS_STEP_SEC = 10.0
_PLAYBACK_MAX_BATTLES = 80
_PLAYBACK_MAX_RESOURCES = 600
_PLAYBACK_MAX_BUILDING_MOVES = 20
_PLAYBACK_MAX_CASTS = 400

# Observed v6 tracks keep every timestamp, including stationary anchors.
# This budget stays within the API's 5 MiB request limit for normal games.
_PLAYBACK_OBSERVED_MAX_UNITS_PER_SIDE = 2000
_PLAYBACK_OBSERVED_MAX_POINTS_PER_UNIT = 16384
_PLAYBACK_OBSERVED_MAX_TOTAL_POINTS = 200000
_PLAYBACK_OBSERVED_MAX_CASTS = 2000
_PLAYBACK_OBSERVED_MAX_BYTES = int(4.25 * 1024 * 1024)
_PLAYBACK_ENGINE_POSITION_ERROR = 0.15
_PLAYBACK_ENGINE_MAX_POSITION_ERROR = 0.5
_PLAYBACK_OBSERVED_MAX_ATTACKS_PER_UNIT = 16384
_PLAYBACK_OBSERVED_MAX_TOTAL_ATTACKS = 200000


class PlaybackBudgetExceeded(RuntimeError):
    """The observed replay cannot fit without losing protected evidence."""

# Ability casts ranked for the 400-cast budget. Tier 0 decides fights
# and must survive truncation; tier 2 is the high-frequency macro /
# micro chatter a viewer can lose without losing the story. Anything
# the engine adds later that isn't listed lands in the middle tier, so
# a new spell is never silently the first thing thrown away.
_PLAYBACK_CAST_PRIORITY: Dict[str, int] = {
    # — tier 0: game-deciding AoE and snipes
    "PsiStorm": 0, "EMP": 0, "FungalGrowth": 0, "CorrosiveBile": 0,
    "PurificationNova": 0, "Nuke": 0, "BlindingCloud": 0,
    "ParasiticBomb": 0, "Yamato": 0, "TimeWarp": 0, "ForceField": 0,
    "StasisWard": 0, "Abduct": 0, "NeuralParasite": 0, "Feedback": 0,
    "Snipe": 0, "WidowMineDetonate": 0, "MassRecall": 0,
    "TacticalJump": 0,
    # — tier 1: meaningful, but frequent enough to thin
    "GuardianShield": 1, "Revelation": 1, "Contaminate": 1,
    "InterferenceMatrix": 1, "AntiArmorMissile": 1, "CausticSpray": 1,
    "GravitonBeam": 1, "ScannerSweep": 1, "SpawnChangeling": 1,
    "InfestedTerran": 1, "PulsarBeam": 1, "Salvage": 1, "Lockdown": 1,
    "SupplyDrop": 1, "CalldownMULE": 1,
    # — tier 2: macro / micro spam (a 20-minute PvP is ~200 chronos)
    "ChronoBoost": 2, "Stim": 2, "Blink": 2, "Charge": 2,
    "Burrow": 2, "Unburrow": 2,
}
_PLAYBACK_CAST_DEFAULT_PRIORITY = 1

# Compatibility compression for pre-v6 engines. These old tracks mixed
# command targets with observations and cannot promise route accuracy.
# v6 tracker points bypass this spatial-only simplifier entirely; dense
# engine observations use a time-aware error bound and heartbeat below.
_PLAYBACK_WAYPOINT_EPSILON = 3.0
# When the simplified track still busts the per-unit cap, epsilon grows
# by this factor until it fits, then bisects back down to the tightest
# tolerance that still fits. Coarser-but-whole beats truncation:
# cutting the tail off a track amputates the end of the unit's path, so
# it stops mid-map and never reaches where it actually died. Growing
# alone overshoots badly (one 1.6x step can take a pathological
# zig-zag from over the cap straight down to its two endpoints), so the
# bisection is what keeps an over-cap track as detailed as its budget
# allows. The growth budget is generous enough (1.6**14 ~ 1400 cells,
# wider than any map) that a track always fits before it runs out.
_PLAYBACK_WAYPOINT_EPSILON_GROWTH = 1.6
_PLAYBACK_WAYPOINT_EPSILON_MAX_PASSES = 14
_PLAYBACK_WAYPOINT_EPSILON_BISECT_PASSES = 12


def _rdp_keep_indices(
    points: List[Tuple[float, float, float]],
    epsilon: float,
) -> List[int]:
    """Ramer-Douglas-Peucker over the (x, y) path -> kept indices.

    Iterative on purpose. The textbook form recurses once per split and
    a real 20-minute track is thousands of samples, so a path that is
    all corners walks straight into Python's recursion limit on live
    data; an explicit stack has no such ceiling.

    Distance is measured to the chord SEGMENT, not to its infinite
    line. A worker shuttling out to a mineral patch and back gives a
    chord whose endpoints nearly coincide, and against the infinite
    line the far turn sits at ~zero perpendicular distance -- the whole
    round trip would simplify away to a unit that never moved.
    """
    n = len(points)
    if n <= 2:
        return list(range(n))
    keep = [False] * n
    keep[0] = keep[n - 1] = True
    eps_sq = epsilon * epsilon
    stack = [(0, n - 1)]
    while stack:
        lo, hi = stack.pop()
        if hi <= lo + 1:
            continue
        _, x0, y0 = points[lo]
        _, x1, y1 = points[hi]
        dx, dy = x1 - x0, y1 - y0
        chord_sq = dx * dx + dy * dy
        far_i, far_sq = -1, -1.0
        for i in range(lo + 1, hi):
            _, px, py = points[i]
            ax, ay = px - x0, py - y0
            if chord_sq <= 0.0:
                # Degenerate chord (the unit came back to where it
                # started): distance from the shared endpoint.
                d_sq = ax * ax + ay * ay
            else:
                u = (ax * dx + ay * dy) / chord_sq
                if u <= 0.0:
                    d_sq = ax * ax + ay * ay
                elif u >= 1.0:
                    bx, by = px - x1, py - y1
                    d_sq = bx * bx + by * by
                else:
                    cx, cy = ax - u * dx, ay - u * dy
                    d_sq = cx * cx + cy * cy
            if d_sq > far_sq:
                far_sq, far_i = d_sq, i
        if far_i >= 0 and far_sq > eps_sq:
            keep[far_i] = True
            stack.append((lo, far_i))
            stack.append((far_i, hi))
    return [i for i, k in enumerate(keep) if k]


def _simplify_track(
    points: List[Tuple[float, float, float]],
    epsilon: float,
    max_points: int,
) -> List[Tuple[float, float, float]]:
    """Corner-preserving decimation of one unit's ``[(t, x, y), …]``.

    Returns a SUBSEQUENCE of the input: every surviving sample keeps
    its own real timestamp (nothing is resampled onto a grid) and the
    first and last samples always survive, so ``born`` / ``died`` still
    line up with the ends of the track.
    """
    if len(points) <= 2:
        return list(points)
    keep = _rdp_keep_indices(points, epsilon)
    if len(keep) <= max_points:
        return [points[i] for i in keep]
    # Over the cap. Grow the tolerance until the track fits …
    lo = hi = epsilon
    for _ in range(_PLAYBACK_WAYPOINT_EPSILON_MAX_PASSES):
        lo, hi = hi, hi * _PLAYBACK_WAYPOINT_EPSILON_GROWTH
        keep = _rdp_keep_indices(points, hi)
        if len(keep) <= max_points:
            break
    else:
        # Unreachable for any real track (a tolerance wider than the map
        # keeps only the endpoints), but never fall through to a
        # truncation — the ends are the part that must not be lost.
        return [points[0], points[-1]]
    # … then bisect back toward ``lo`` (known too tight) for the most
    # detail the cap will hold. Every candidate is length-checked before
    # it is accepted, so this never depends on the point count being
    # perfectly monotonic in epsilon.
    for _ in range(_PLAYBACK_WAYPOINT_EPSILON_BISECT_PASSES):
        mid = (lo + hi) / 2.0
        candidate = _rdp_keep_indices(points, mid)
        if len(candidate) <= max_points:
            hi, keep = mid, candidate
        else:
            lo = mid
    return [points[i] for i in keep]


def _compute_map_playback(ctx: Any, *, max_bytes: Optional[int] = None) -> Optional[Dict[str, Any]]:
    """Best-effort compact playback payload, or ``None``.

    Loads the ENGINE's ``core.map_playback_data`` via the package
    loader (its ``from .paths import …`` relative imports rule out the
    single-file loader), calls it with the documented
    ``(file_path, player_name)`` signature, and compacts the result.
    Every failure degrades to ``None`` — playback is additive and must
    never block an upload.
    """
    me = getattr(ctx, "me", None)
    replay_path = getattr(ctx, "file_path", None) or getattr(ctx, "replay_path", None)
    player_name = getattr(me, "name", None) if me is not None else None
    if not replay_path or not player_name:
        return None
    try:
        mod = _load_sc2ra_package_module("map_playback_data")
    except Exception as exc:  # noqa: BLE001
        log.warning("map_playback_imports_unavailable: %s", exc)
        return None
    playback = _raw_map_playback(ctx, mod)
    if not playback:
        return None
    try:
        markers = []
        try:
            markers = mod.detect_battle_markers(
                playback.get("my_stats") or [],
                playback.get("opp_stats") or [],
                playback.get("my_events") or [],
                playback.get("opp_events") or [],
                float(playback.get("game_length") or 0.0),
            )
        except Exception:  # noqa: BLE001
            markers = []
        return _compact_map_playback(playback, markers, max_bytes=max_bytes)
    except PlaybackBudgetExceeded:
        raise
    except Exception as exc:  # noqa: BLE001
        log.debug("map_playback_compact_failed: %s", exc)
        return None


def _engine_wire_track(points):
    """Keep millisecond timestamps; centicell coordinates cost <0.008 cells."""
    flat = []
    for point in points:
        for index, value in enumerate(point):
            rounded = round(value, 3 if index == 0 else 2)
            flat.append(int(rounded) if rounded == int(rounded) else rounded)
    # Rounding must not turn a walk into a browser-held teleport (or the
    # reverse). Restore original coordinate precision on either endpoint of
    # a changed guard and revisit adjacent pairs. Each point restores once.
    pending = list(range(len(points) - 1))
    restored = set()
    while pending:
        i = pending.pop()
        dt = flat[(i + 1) * 3] - flat[i * 3]
        if not 0 < dt <= 2:
            continue
        a, b = points[i], points[i + 1]
        original_guard = math.hypot(b[1] - a[1], b[2] - a[2]) <= 14 * dt + 2
        wire_guard = math.hypot(flat[(i + 1) * 3 + 1] - flat[i * 3 + 1],
                                flat[(i + 1) * 3 + 2] - flat[i * 3 + 2]) <= 14 * dt + 2
        if original_guard == wire_guard:
            continue
        for j in (i, i + 1):
            if j in restored:
                continue
            restored.add(j)
            flat[j * 3 + 1:j * 3 + 3] = points[j][1:3]
            pending.extend(k for k in (j - 1, j) if 0 <= k < len(points) - 1)
    return flat


def _compress_engine_track(
    points: List[Tuple[float, float, float]],
    position_error: Optional[float] = None,
    boundaries: Optional[list] = None,
) -> List[Tuple[float, float, float]]:
    """Bound time-aligned error while protecting visibility and form changes.

    Unlike spatial RDP this preserves stops and changes of speed. Only dense
    SC2 observations use this compression; sparse tracker evidence is kept
    untouched. Every emitted point remains an actual observation.
    """
    if len(points) <= 2:
        return points
    from bisect import bisect_left

    tolerance = _PLAYBACK_ENGINE_POSITION_ERROR if position_error is None else position_error
    keep = {0, len(points) - 1}
    times = [point[0] for point in points]
    for boundary in boundaries or []:
        if not isinstance(boundary, (int, float)) or not math.isfinite(boundary):
            continue
        i = bisect_left(times, round(boundary, 3))
        # Both sides are essential: becoming visible must never resurrect
        # a unit at its last location before entering a transport.
        keep.update(j for j in (i - 1, i) if 0 <= j < len(points))
    for i in range(1, len(points)):
        a, b = points[i - 1], points[i]
        dt = b[0] - a[0]
        if dt > 2 or math.hypot(b[1] - a[1], b[2] - a[2]) > 14 * dt + 2:
            keep.update((i - 1, i))
    anchors = sorted(keep)
    protected = set(keep)
    stack = list(zip(anchors, anchors[1:]))
    while stack:
        lo, hi = stack.pop()
        if hi <= lo + 1:
            continue
        t0, x0, y0 = points[lo]
        t1, x1, y1 = points[hi]
        span = t1 - t0
        # Reserve more than sqrt(2) * .005 cells for centicell rounding.
        far, error = -1, max(0, tolerance - 0.008) ** 2
        for i in range(lo + 1, hi):
            t, x, y = points[i]
            frac = (t - t0) / span if span > 0 else 0
            distance = (x - x0 - frac * (x1 - x0)) ** 2 + (y - y0 - frac * (y1 - y0)) ** 2
            if distance > error:
                far, error = i, distance
        if far < 0 and (span > 2 or math.hypot(x1 - x0, y1 - y0) > 14 * span + 2):
            # The browser holds the earlier point across gaps over two
            # seconds. A fully observed stationary interval therefore needs
            # only its endpoints. Check that *held* position against every
            # source observation; line interpolation alone cannot justify it.
            held_error = max((x - x0) ** 2 + (y - y0) ** 2
                             for _t, x, y in points[lo + 1:hi + 1])
            if held_error > max(0, tolerance - 0.008) ** 2:
                far = (lo + hi) // 2
        if far >= 0:
            keep.add(far)
            stack.extend(((lo, far), (far, hi)))
    # RDP can leave redundant subdivision points after a nearby error peak
    # introduces a shorter segment. Remove one only after checking all of
    # its original observations against the browser's actual interpolation.
    compact = []
    for index in sorted(keep):
        compact.append(index)
        while len(compact) >= 3 and compact[-2] not in protected:
            lo, hi = compact[-3], compact[-1]
            t0, x0, y0 = points[lo]
            t1, x1, y1 = points[hi]
            span = t1 - t0
            if span <= 0:
                break
            if span <= 2 and math.hypot(x1 - x0, y1 - y0) > 14 * span + 2:
                break
            allowed = max(0, tolerance - 0.008) ** 2
            can_remove = True
            for t, x, y in points[lo + 1:hi + 1]:
                fraction = (t - t0) / span if span <= 2 else 0
                if (x - x0 - fraction * (x1 - x0)) ** 2 + (y - y0 - fraction * (y1 - y0)) ** 2 > allowed:
                    can_remove = False
                    break
            if not can_remove:
                break
            compact.pop(-2)
    return [points[i] for i in compact]


def _compact_camera_tracks(value, game_length):
    if not isinstance(value, Mapping):
        return {}
    tracks = {}
    for side in ("me", "opp"):
        raw = value.get(side)
        if not isinstance(raw, (list, tuple)) or not raw or len(raw) % 3 or len(raw) > 43_200:
            continue
        track = []
        last = -1.0
        for i in range(0, len(raw), 3):
            t, x, y = raw[i:i + 3]
            if any(isinstance(v, bool) or not isinstance(v, (int, float))
                   or not math.isfinite(v) for v in (t, x, y)):
                break
            if not last < t <= game_length or t < 0 or abs(x) > 4096 or abs(y) > 4096:
                break
            track.extend((t, x, y))
            last = t
        else:
            tracks[side] = track
    return tracks


def _compact_map_playback(
    playback: Mapping[str, Any],
    battle_markers: Optional[list] = None,
    *, max_bytes: Optional[int] = None, terminal_attack_inclusive: bool = False,
) -> Optional[Dict[str, Any]]:
    """Reduce a full playback dict to the bounded cloud upload shape.

    Pure function (no replay/file access) so tests can feed synthetic
    payloads. Output shape (camelCase, ready for the web replayer):

      {
        v: 5, mapName, gameLength,
        bounds: {minX, minY, maxX, maxY},
        spawns: [{owner: 'me'|'opp', x, y}],
        battles: [{t, x, y}],
        buildings: [{owner, name, t, x, y, moves?, died?}],
        units: [{owner, name, born, died|null, sd?, wp: [t,x,y,…]}],
        resources: [{kind, x, y, died?}],
        casts: [{o: 0|1, a: '<slug>', t, x?, y?}],
        stats: {me: [[t, army, workers, supply]…], opp: […]}
      }

    ``sd`` (spent death, v4) is True when the unit's death event had no
    killer — a Drone morphing into a structure, Templar merging into an
    Archon, a MULE expiring — so the web's loss ledger can tell
    resources SPENT from resources LOST exactly instead of pairing
    deaths with building starts heuristically.

    ``casts`` (v5) are ability / spell casts — Psi Storm, EMP, Fungal
    Growth, Stim, Chrono Boost … — with ``o`` 0 for me and 1 for the
    opponent and ``a`` a stable slug from the engine's
    ``core.ability_casts.ABILITY_SLUGS``. ``x`` / ``y`` are OMITTED
    (not null) when the cast has no map location the engine could
    resolve — a self-cast Stim whose caster wasn't in the tracked
    selection — and the replayer pins those to the casting unit
    instead. Older payloads simply have no ``casts`` key.
    """
    byte_budget = _PLAYBACK_OBSERVED_MAX_BYTES if max_bytes is None else max_bytes
    if not isinstance(byte_budget, int) or isinstance(byte_budget, bool) or byte_budget <= 0:
        raise PlaybackBudgetExceeded("Playback request capacity must be a positive byte count")
    bounds_in = playback.get("bounds")
    if not isinstance(bounds_in, Mapping):
        return None
    try:
        bounds = {
            "minX": float(bounds_in.get("x_min", 0.0)),
            "minY": float(bounds_in.get("y_min", 0.0)),
            "maxX": float(bounds_in.get("x_max", 200.0)),
            "maxY": float(bounds_in.get("y_max", 200.0)),
        }
    except (TypeError, ValueError):
        return None
    if bounds["maxX"] <= bounds["minX"] or bounds["maxY"] <= bounds["minY"]:
        return None

    # v4 promises killer attribution on unit deaths (the ``sd`` flag
    # below). Only claim it when the engine actually provided the
    # ``killer_pid`` key — the web trusts v4 payloads exactly and skips
    # its heuristic morph detection, so a v4 payload WITHOUT attribution
    # would count every morphed drone as a combat loss.
    has_attribution = any(
        isinstance(u, Mapping) and "killer_pid" in u
        for key in ("my_units", "opp_units")
        for u in (playback.get(key) or [])
    )
    # v5 promises the ``casts`` array. Claim it only when the bundled
    # engine actually produced the key — a game with no spells at all
    # still emits ``ability_casts: []``, so presence of the KEY (not of
    # any cast) is what separates "engine can do this" from "engine is
    # too old to know". An older engine keeps producing v4 / v3 exactly
    # as before.
    has_casts = "ability_casts" in playback
    out: Dict[str, Any] = {
        # v5: ``casts`` (ability/spell casts); v4: units carry ``sd``
        # (killer-less death = spent, not lost); v3 added building
        # lift/land ``moves`` + ``died``; v2 added ``resources``
        # (neutral mineral/gas/rock/tower nodes).
        "v": (5 if has_casts else 4) if has_attribution else 3,
        "mapName": str(playback.get("map_name") or ""),
        "gameLength": float(playback.get("game_length") or 0.0),
        "bounds": bounds,
    }
    camera = _compact_camera_tracks(playback.get("camera"), out["gameLength"])
    if camera:
        out["camera"] = camera
    fidelity = playback.get("fidelity")
    replay_sha256 = playback.get("replaySha256")
    if isinstance(replay_sha256, str) and re.fullmatch(r"[a-f0-9]{64}", replay_sha256):
        out["replaySha256"] = replay_sha256
    observed = isinstance(fidelity, Mapping) and fidelity.get("positions") in ("tracker", "engine")
    engine = observed and fidelity["positions"] == "engine"
    engine_tracks: list = []
    precision = 3 if observed else 1
    if observed:
        out["v"] = 6
        if terminal_attack_inclusive:
            out["v"] = 7
            out["terminalAttackInclusive"] = True
        out["fidelity"] = {
            "positions": fidelity["positions"], "paths": "observed",
            "creep": "observed" if fidelity.get("creep") == "observed" else "estimated",
            "complete": fidelity.get("complete") is True,
        }
        if fidelity["positions"] == "engine":
            out["fidelity"]["positionError"] = _PLAYBACK_ENGINE_POSITION_ERROR
            if fidelity.get("effects") in ("observed", "unavailable"):
                out["fidelity"]["effects"] = fidelity["effects"]
            if fidelity.get("attacks") in ("observed", "unavailable"):
                out["fidelity"]["attacks"] = fidelity["attacks"]
            sample_seconds = fidelity.get("sampleSeconds")
            if isinstance(sample_seconds, (int, float)) and math.isfinite(sample_seconds) and sample_seconds > 0:
                out["fidelity"]["sampleSeconds"] = round(sample_seconds, 4)

    def mark_incomplete():
        if observed:
            out["fidelity"]["complete"] = False

    def track_boundaries(source):
        return [*(source.get("hidden") or []),
                *(form.get("t") for form in source.get("forms") or [] if isinstance(form, Mapping))]

    def copy_identity(source, target):
        uid = source.get("id")
        if (isinstance(uid, int) and not isinstance(uid, bool) and uid > 0) or (isinstance(uid, str) and uid.isdecimal() and len(uid) <= 20):
            target["id"] = uid
        forms = []
        for form in source.get("forms") or []:
            if not isinstance(form, Mapping):
                continue
            t, name = form.get("t"), form.get("name")
            if isinstance(t, (float, int)) and math.isfinite(t) and isinstance(name, str) and name:
                forms.append({"t": round(float(t), precision), "name": name})
        if forms:
            target["forms"] = forms
        hidden = source.get("hidden")
        if isinstance(hidden, (list, tuple)):
            intervals = []
            for i in range(0, len(hidden) - 1, 2):
                a, b = hidden[i:i + 2]
                if all(isinstance(v, (int, float)) and math.isfinite(v) for v in (a, b)) and 0 <= a <= b:
                    intervals.extend((round(a, precision), round(b, precision)))
            if intervals:
                target["hidden"] = intervals
        if observed and fidelity["positions"] == "engine" and fidelity.get("attacks") == "observed":
            raw_attacks = source.get("attacks")
            if isinstance(raw_attacks, (list, tuple)):
                born, died = source.get("born", 0), source.get("died")
                attacks = []
                for t in raw_attacks:
                    if (isinstance(t, bool) or not isinstance(t, (int, float)) or not math.isfinite(t)
                            or t < 0 or (isinstance(born, (int, float)) and t < born)
                            # Native overlay lifetimes can already be rounded
                            # to milliseconds while shots retain four places.
                            # v7 compares the declared wire precision so a
                            # same-tick terminal shot is preserved exactly there.
                            or (isinstance(died, (int, float)) and
                                (round(t, precision) > round(died, precision)
                                 if terminal_attack_inclusive else t >= died))):
                        mark_incomplete()
                        continue
                    attacks.append(round(float(t), precision))
                attacks = sorted(set(attacks))
                if len(attacks) > _PLAYBACK_OBSERVED_MAX_ATTACKS_PER_UNIT:
                    raise PlaybackBudgetExceeded("A unit has more weapon events than the supported playback limit.")
                if attacks:
                    target["attacks"] = attacks
                    shot_times = set(attacks)
                    raw_aim = source.get("aim")
                    if isinstance(raw_aim, (list, tuple)):
                        aim = {}
                        for i in range(0, len(raw_aim) - 2, 3):
                            t, x, y = raw_aim[i:i + 3]
                            if not all(not isinstance(v, bool) and isinstance(v, (int, float)) and math.isfinite(v) for v in (t, x, y)):
                                mark_incomplete()
                                continue
                            t = round(float(t), precision)
                            if t in shot_times:
                                aim[t] = (round(float(x), precision), round(float(y), precision))
                        if aim:
                            target["aim"] = [v for t in sorted(aim) for v in (t, *aim[t])]

    def keep_attacks(record, count):
        """Keep event endpoints throughout the game and their matching aim rows."""
        attacks = record.get("attacks") or []
        if len(attacks) <= count:
            return
        kept = ([attacks[round(i * (len(attacks) - 1) / (count - 1))] for i in range(count)]
                if count > 1 else attacks[:max(0, count)])
        record["attacks"] = kept
        times = set(kept)
        aim = record.get("aim") or []
        if aim:
            record["aim"] = [v for i in range(0, len(aim), 3) if aim[i] in times for v in aim[i:i + 3]]

    spawns = []
    for s in playback.get("spawn_locations") or []:
        if not isinstance(s, Mapping):
            continue
        owner = s.get("owner")
        x, y = s.get("x"), s.get("y")
        if owner in ("me", "opp") and isinstance(x, (int, float)) and isinstance(y, (int, float)):
            spawns.append({"owner": owner, "x": round(float(x), 1), "y": round(float(y), 1)})
    out["spawns"] = spawns[:8]

    battles = []
    for m in battle_markers or []:
        if not isinstance(m, Mapping):
            continue
        t, x, y = m.get("time"), m.get("x"), m.get("y")
        if all(isinstance(v, (int, float)) for v in (t, x, y)):
            battles.append({
                "t": round(float(t), 1),
                "x": round(float(x), 1),
                "y": round(float(y), 1),
            })
    out["battles"] = battles[:_PLAYBACK_MAX_BATTLES]

    resources: list = []
    for r in playback.get("resources") or []:
        if not isinstance(r, Mapping):
            continue
        kind = r.get("kind")
        x, y = r.get("x"), r.get("y")
        if kind not in ("minerals", "gold", "gas", "rocks", "tower"):
            continue
        if not isinstance(x, (int, float)) or not isinstance(y, (int, float)):
            continue
        node: Dict[str, Any] = {
            "kind": kind,
            "x": round(float(x), 1),
            "y": round(float(y), 1),
        }
        died = r.get("died")
        if isinstance(died, (int, float)):
            node["died"] = round(float(died), 1)
        resources.append(node)
        if len(resources) >= _PLAYBACK_MAX_RESOURCES:
            break
    if resources:
        out["resources"] = resources

    # Ability / spell casts (v5). Kept deliberately terse — this rides
    # in every upload alongside the unit tracks.
    #
    # Truncation rule when a game blows past the cap: whole priority
    # tiers survive in order (see _PLAYBACK_CAST_PRIORITY), and the one
    # tier that overflows is thinned by EVEN TIME SPACING rather than
    # truncated. Slicing [:400] chronologically would drop every spell
    # after roughly the 12-minute mark of a long game — exactly the
    # part a viewer scrubs to.
    casts: list = []
    for c in playback.get("ability_casts") or []:
        if not isinstance(c, Mapping):
            continue
        ability = c.get("ability")
        owner = c.get("owner")
        t = c.get("t")
        if not ability or owner not in ("me", "opp"):
            continue
        if not isinstance(t, (int, float)):
            continue
        entry: Dict[str, Any] = {
            "o": 0 if owner == "me" else 1,
            "a": str(ability),
            "t": round(float(t), precision),
        }
        x, y = c.get("x"), c.get("y")
        # Omit rather than send nulls: a self-cast the engine could not
        # place is smaller as an absent key, and the web treats
        # "no coordinates" and "null coordinates" identically.
        if isinstance(x, (int, float)) and isinstance(y, (int, float)):
            entry["x"] = round(float(x), precision)
            entry["y"] = round(float(y), precision)
        for key in ("casterUnitId", "targetUnitId"):
            uid = c.get(key)
            if ((isinstance(uid, int) and not isinstance(uid, bool) and uid > 0)
                    or (isinstance(uid, str) and uid.isdecimal() and len(uid) <= 20)):
                entry[key] = uid
        caster_ids = c.get("casterUnitIds")
        if isinstance(caster_ids, (tuple, list)):
            ids = list(dict.fromkeys(uid for uid in caster_ids if
                       (isinstance(uid, int) and not isinstance(uid, bool) and uid > 0)
                       or (isinstance(uid, str) and uid.isdecimal() and len(uid) <= 20)))
            if ids:
                entry["casterUnitIds"] = ids
        if c.get("source") in ("command", "engine"):
            entry["source"] = c["source"]
        casts.append(entry)
    cast_limit = _PLAYBACK_OBSERVED_MAX_CASTS if observed else _PLAYBACK_MAX_CASTS
    if len(casts) > cast_limit:
        if engine:
            raise PlaybackBudgetExceeded("The replay has more spell events than the supported playback limit.")
        mark_incomplete()
        def _tier(entry: Mapping[str, Any]) -> int:
            return _PLAYBACK_CAST_PRIORITY.get(
                entry.get("a"), _PLAYBACK_CAST_DEFAULT_PRIORITY,
            )
        kept: list = []
        for tier in sorted({_tier(c) for c in casts}):
            room = cast_limit - len(kept)
            if room <= 0:
                break
            tier_casts = [c for c in casts if _tier(c) == tier]
            if len(tier_casts) > room:
                step = len(tier_casts) / float(room)
                tier_casts = [tier_casts[int(i * step)] for i in range(room)]
            kept.extend(tier_casts)
        kept.sort(key=lambda c: c["t"])
        casts = kept
    if casts or observed:
        out["casts"] = casts

    buildings: list = []
    per_side_counts = {"me": 0, "opp": 0}
    # Prefer the tracker-derived lifecycle lists (exact born/died plus
    # lift-off landing points); fall back to the legacy build-event
    # scan for payloads produced by an older engine.
    has_lifecycle = bool(
        playback.get("my_buildings") or playback.get("opp_buildings"),
    )
    if has_lifecycle:
        for owner, key in (("me", "my_buildings"), ("opp", "opp_buildings")):
            for e in playback.get(key) or []:
                if not isinstance(e, Mapping):
                    continue
                x, y = e.get("x"), e.get("y")
                if not isinstance(x, (int, float)) or not isinstance(y, (int, float)):
                    continue
                if per_side_counts[owner] >= _PLAYBACK_MAX_BUILDINGS_PER_SIDE:
                    if engine:
                        raise PlaybackBudgetExceeded("The replay has more structures than the supported playback limit.")
                    mark_incomplete()
                    continue
                per_side_counts[owner] += 1
                entry: Dict[str, Any] = {
                    "owner": owner,
                    "name": str(e.get("name") or ""),
                    "t": round(float(e.get("born") or 0.0), precision),
                    "x": round(float(x), precision),
                    "y": round(float(y), precision),
                }
                copy_identity(e, entry)
                moves = e.get("moves")
                if isinstance(moves, (list, tuple)) and moves:
                    if engine:
                        track = []
                        for i in range(0, len(moves) - 2, 3):
                            t, mx, my = moves[i:i + 3]
                            if all(isinstance(v, (int, float)) and math.isfinite(v) for v in (t, mx, my)):
                                point = (round(t, precision), float(mx), float(my))
                                if not track or point[0] > track[-1][0]:
                                    track.append(point)
                        boundaries = track_boundaries(e)
                        engine_tracks.append((entry, "moves", track, boundaries))
                        entry["moves"] = _engine_wire_track(_compress_engine_track(track, boundaries=boundaries))
                    else:
                        move_limit = _PLAYBACK_OBSERVED_MAX_POINTS_PER_UNIT if observed else _PLAYBACK_MAX_BUILDING_MOVES
                        if len(moves) > move_limit * 3:
                            mark_incomplete()
                        flat = [
                            round(float(v), precision)
                            for v in moves[:move_limit * 3]
                            if isinstance(v, (int, float))
                        ]
                        if flat and len(flat) % 3 == 0:
                            entry["moves"] = flat
                died = e.get("died")
                if isinstance(died, (int, float)):
                    entry["died"] = round(float(died), precision)
                buildings.append(entry)
    else:
        for owner, key in (("me", "my_events"), ("opp", "opp_events")):
            for e in playback.get(key) or []:
                if not isinstance(e, Mapping) or e.get("type") != "building":
                    continue
                x, y = e.get("x"), e.get("y")
                if not isinstance(x, (int, float)) or not isinstance(y, (int, float)):
                    continue
                if per_side_counts[owner] >= _PLAYBACK_MAX_BUILDINGS_PER_SIDE:
                    continue
                per_side_counts[owner] += 1
                buildings.append({
                    "owner": owner,
                    "name": str(e.get("name") or e.get("unit_type") or ""),
                    "t": round(float(e.get("time") or 0.0), 1),
                    "x": round(float(x), 1),
                    "y": round(float(y), 1),
                })
    out["buildings"] = buildings

    units: list = []
    for owner, key in (("me", "my_units"), ("opp", "opp_units")):
        side = [u for u in (playback.get(key) or []) if isinstance(u, Mapping)]
        # When over the cap, keep the longest-lived units — they carry
        # the story; blips (canceled eggs, one-shot units) go first.
        unit_limit = _PLAYBACK_OBSERVED_MAX_UNITS_PER_SIDE if observed else _PLAYBACK_MAX_UNITS_PER_SIDE
        if len(side) > unit_limit:
            if engine:
                raise PlaybackBudgetExceeded("The replay has more units than the supported playback limit.")
            mark_incomplete()
            def _lifespan(u: Mapping[str, Any]) -> float:
                born = u.get("born") or 0.0
                died = u.get("died")
                end = died if isinstance(died, (int, float)) else float("inf")
                try:
                    return float(end) - float(born)
                except (TypeError, ValueError):
                    return 0.0
            side = sorted(side, key=_lifespan, reverse=True)[:unit_limit]
        for u in side:
            wp_in = u.get("waypoints") or []
            track: List[Tuple[float, float, float]] = []
            last_t = None
            # Waypoints arrive as [(t, x, y), …] tuples or a flat list.
            triples = (
                [wp_in[i : i + 3] for i in range(0, len(wp_in) - 2, 3)]
                if wp_in and isinstance(wp_in[0], (int, float))
                else wp_in
            )
            for tri in triples:
                try:
                    t, x, y = float(tri[0]), float(tri[1]), float(tri[2])
                except (TypeError, ValueError, IndexError):
                    mark_incomplete()
                    continue
                if not all(math.isfinite(v) for v in (t, x, y)):
                    mark_incomplete()
                    continue
                # Time has to stay strictly monotonic: the web walks the
                # array forward and lerps on (t1 - t0), so a repeated or
                # backwards stamp renders as a teleport. The old 2s gap
                # rule dropped those as a side effect; say it out loud.
                #
                # Compare at the resolution that SHIPS (0.1s), not the
                # raw one. The engine stamps waypoints to 0.01s and its
                # own compaction enforces no minimum gap: a worker's 1Hz
                # bucketing keys on int(t), so 5.99 and 6.01 both
                # survive, and a unit under micro turns twice inside a
                # tick. Two raw stamps that differ can therefore still
                # collide once rounded — the zero-length lerp this guard
                # exists to prevent. Rounding here is free for the
                # simplifier, which only ever looks at x/y.
                t = round(t, precision)
                if last_t is not None and t <= last_t:
                    continue
                last_t = t
                track.append((t, x, y))
            # Corner-preserving simplification instead of a fixed time
            # step: keep the samples where the unit actually turned, drop
            # the ones a straight line already explains. A unit that
            # walked around a cliff keeps its corner, so the curve the
            # web draws follows the ground it walked on.
            wp: list = []
            raw_track = track
            boundaries = track_boundaries(u) if engine else []
            if observed:
                # Spatial RDP ignores time: it can erase a 10-minute stop
                # on a straight line and draw movement throughout that stop.
                # Preserve all observations unless the declared budget fills.
                if engine:
                    track = _compress_engine_track(track, boundaries=boundaries)
                limit = _PLAYBACK_OBSERVED_MAX_POINTS_PER_UNIT
                if len(track) > limit and not engine:
                    mark_incomplete()
                    track = ([track[round(i * (len(track) - 1) / (limit - 1))] for i in range(limit)]
                             if limit > 1 else track[:max(0, limit)])
                kept_track = track
            else:
                kept_track = _simplify_track(track, _PLAYBACK_WAYPOINT_EPSILON,
                                             _PLAYBACK_MAX_WAYPOINTS_PER_UNIT)
            for t, x, y in kept_track:
                wp.extend((round(t, precision), round(x, precision), round(y, precision)))
            if engine:
                wp = _engine_wire_track(kept_track)
            if not wp:
                continue
            born = u.get("born")
            died = u.get("died")
            entry: Dict[str, Any] = {
                "owner": owner,
                "name": str(u.get("name") or ""),
                "born": round(float(born), precision) if isinstance(born, (int, float)) else round(wp[0], precision),
                "died": round(float(died), precision) if isinstance(died, (int, float)) else None,
                "wp": wp,
            }
            copy_identity(u, entry)
            if engine:
                engine_tracks.append((entry, "wp", raw_track, boundaries))
            # Spent death: the engine attributed this death and found no
            # killer (drone→structure morph, templar→archon merge, MULE
            # timeout). Only emitted when the engine provided the key —
            # older bundled engines can't tell, and absence must stay
            # distinguishable from "killed by the opponent".
            if entry["died"] is not None and "killer_pid" in u and u.get("killer_pid") is None:
                entry["sd"] = True
            units.append(entry)
    if observed and not engine:
        # Allocate a total budget across BOTH players. Never spend all the
        # points on early units and silently remove the opponent/late game.
        counts = [len(u["wp"]) // 3 for u in units]
        if sum(counts) > _PLAYBACK_OBSERVED_MAX_TOTAL_POINTS:
            mark_incomplete()
            minimum = [min(n, 2) for n in counts]
            remaining = max(0, _PLAYBACK_OBSERVED_MAX_TOTAL_POINTS - sum(minimum))
            weights = sum(n - base for n, base in zip(counts, minimum))
            for u, n, base in zip(units, counts, minimum):
                limit = base + int(remaining * (n - base) / max(1, weights))
                if n > limit and limit > 1:
                    wp = u["wp"]
                    u["wp"] = [value for i in range(limit)
                               for value in wp[round(i * (n - 1) / (limit - 1)) * 3:round(i * (n - 1) / (limit - 1)) * 3 + 3]]
    out["units"] = units
    if observed:
        attackers = [record for record in [*units, *buildings] if record.get("attacks")]
        counts = [len(record["attacks"]) for record in attackers]
        if sum(counts) > _PLAYBACK_OBSERVED_MAX_TOTAL_ATTACKS:
            if engine:
                raise PlaybackBudgetExceeded("The replay has more weapon events than the supported playback limit.")
            mark_incomplete()
            minimum = [min(n, 2) for n in counts]
            remaining = max(0, _PLAYBACK_OBSERVED_MAX_TOTAL_ATTACKS - sum(minimum))
            weight = sum(n - base for n, base in zip(counts, minimum))
            for record, n, base in zip(attackers, counts, minimum):
                keep_attacks(record, base + int(remaining * (n - base) / max(1, weight)))

    stats_out: Dict[str, list] = {}
    for owner, key in (("me", "my_stats"), ("opp", "opp_stats")):
        rows: list = []
        last_t = -1e9
        for s in playback.get(key) or []:
            if not isinstance(s, Mapping):
                continue
            t = s.get("time")
            if not isinstance(t, (int, float)):
                continue
            if float(t) - last_t < _PLAYBACK_STATS_STEP_SEC:
                continue
            last_t = float(t)
            rows.append([
                round(float(t), 1),
                int(s.get("army_val") or 0),
                int(s.get("workers") or 0),
                int(s.get("food_used") or 0),
            ])
        stats_out[owner] = rows
    out["stats"] = stats_out

    if observed and fidelity["positions"] == "engine":
        creep = playback.get("creep")
        if isinstance(creep, Mapping) and creep.get("encoding") == "rle":
            width, height = creep.get("width"), creep.get("height")
            if all(isinstance(v, int) and 0 < v <= 512 for v in (width, height)):
                frames = []
                for frame in creep.get("frames") or []:
                    if not isinstance(frame, Mapping):
                        mark_incomplete()
                        continue
                    t, runs = frame.get("t"), frame.get("runs")
                    if (not isinstance(t, (int, float)) or not math.isfinite(t)
                            or not isinstance(runs, (list, tuple)) or len(runs) % 2
                            or len(runs) > width * height * 2):
                        mark_incomplete()
                        continue
                    end = 0
                    valid = True
                    for i in range(0, len(runs), 2):
                        start, length = runs[i:i + 2]
                        if (not isinstance(start, int) or not isinstance(length, int)
                                or start < end or length <= 0 or start + length > width * height):
                            valid = False
                            break
                        end = start + length
                    if valid:
                        frames.append({"t": round(float(t), 3), "runs": list(runs)})
                    else:
                        mark_incomplete()
                out["creep"] = {"width": width, "height": height, "encoding": "rle", "frames": frames}
        effects = []
        for effect in playback.get("effects") or []:
            if not isinstance(effect, Mapping) or effect.get("owner") not in ("me", "opp", "neutral"):
                mark_incomplete()
                continue
            if not all(isinstance(effect.get(k), (int, float)) and math.isfinite(effect[k]) for k in ("id", "t", "end", "x", "y", "radius")):
                mark_incomplete()
                continue
            if effect["end"] < effect["t"] or effect["radius"] < 0:
                mark_incomplete()
                continue
            effects.append({"id": int(effect["id"]), "name": str(effect.get("name") or "")[:80],
                            "owner": effect["owner"], **{k: round(float(effect[k]), 3) for k in ("t", "end", "x", "y", "radius")}})
        out["effects"] = effects

    if engine:
        def within_engine_budget():
            from .upload_json import compact_json_bytes
            sizes = [len(entry[field]) // 3 for entry, field, _track, _boundaries in engine_tracks]
            return (sum(sizes) <= _PLAYBACK_OBSERVED_MAX_TOTAL_POINTS
                    and all(size <= _PLAYBACK_OBSERVED_MAX_POINTS_PER_UNIT for size in sizes)
                    and len(compact_json_bytes(out)) <= byte_budget)

        # Recompress the original observations with a declared error bound.
        # Uniform thinning can delete a cargo exit or a corner while retaining
        # its timestamps, making units appear in the wrong place. Never apply
        # it to engine data, and never sacrifice lives, spells, creep or shots.
        tolerance = _PLAYBACK_ENGINE_POSITION_ERROR
        while not within_engine_budget():
            tolerance = round(tolerance + 0.05, 2)
            if tolerance > _PLAYBACK_ENGINE_MAX_POSITION_ERROR:
                raise PlaybackBudgetExceeded(
                    "The recorded replay exceeds upload capacity at 0.5-cell accuracy. "
                    "Its observation artifact and existing playback were preserved. "
                    "A higher-capacity playback format is required before this replay can be uploaded.")
            for entry, field, track, boundaries in engine_tracks:
                entry[field] = _engine_wire_track(_compress_engine_track(track, tolerance, boundaries))
            out["fidelity"]["positionError"] = tolerance

    if observed and not engine:
        def thinner(rows, ratio):
            if len(rows) <= 2:
                return rows
            count = max(2, min(len(rows) - 1, int(len(rows) * ratio)))
            return [rows[round(i * (len(rows) - 1) / (count - 1))] for i in range(count)]

        # The entire upload also carries build logs and macro analytics.
        # Reserve 0.75 MiB for those. If thinning is necessary, distribute it
        # over the whole game and explicitly expose the fidelity reduction.
        while True:
            from .upload_json import compact_json_bytes
            payload_size = len(compact_json_bytes(out))
            if payload_size <= byte_budget:
                break
            mark_incomplete()
            # A few kilobytes over budget should not halve an entire game.
            ratio = min(0.98, 0.98 * byte_budget / payload_size)
            changed = False
            for unit in units:
                wp = unit["wp"]
                if len(wp) > 6:
                    unit["wp"] = [v for row in thinner([wp[i:i + 3] for i in range(0, len(wp), 3)], ratio) for v in row]
                    changed = True
            for building in buildings:
                moves = building.get("moves") or []
                if len(moves) > 6:
                    building["moves"] = [v for row in thinner([moves[i:i + 3] for i in range(0, len(moves), 3)], ratio) for v in row]
                    changed = True
            if changed:
                continue
            for record in [*units, *buildings]:
                attacks = record.get("attacks") or []
                if len(attacks) > 2:
                    keep_attacks(record, max(2, int(len(attacks) * ratio)))
                    changed = True
            if changed:
                continue
            creep_frames = out.get("creep", {}).get("frames", [])
            if len(creep_frames) > 2:
                out["creep"]["frames"] = thinner(creep_frames, ratio)
                changed = True
            for key in ("effects", "casts"):
                if len(out.get(key, [])) > 2:
                    out[key] = thinner(out[key], ratio)
                    changed = True
            if not changed:
                log.warning("map_playback_exceeds_upload_budget")
                return None

    if not units and not buildings:
        return None
    return out


def _compute_macro_breakdown(
    ctx: Any,
) -> tuple[Optional[Dict[str, Any]], Optional[float]]:
    """Build the macroBreakdown payload the cloud stores alongside the game.

    Returns ``(payload, score)`` where ``payload`` is the dict spread into
    the game document's ``macroBreakdown`` field (matching the shape the
    web app's ``MacroBreakdownData`` type expects) and ``score`` is the
    macro_score the engine derived (used as a fallback when the parser
    didn't surface one). Either may be ``None`` on failure — the upload
    path treats that as "no breakdown available, fall back to the slim
    record" rather than failing the whole game ingest.
    """
    me = getattr(ctx, "me", None)
    opp = getattr(ctx, "opponent", None)
    replay = getattr(ctx, "raw", None)
    if me is None or replay is None:
        return None, None
    try:
        # Pin to apps/replay-engine's copies — see _load_sc2ra_module
        # for why ``from core.event_extractor import …`` would
        # otherwise serve the older reveal copy that omits
        # unit_timeline / opp_stats_events and reads the wrong
        # workers attribute.
        extract_macro_events = _load_sc2ra_module(
            "core.event_extractor",
        ).extract_macro_events
        compute_macro_score = _load_sc2ra_module(
            "analytics.macro_score",
        ).compute_macro_score
    except Exception as exc:  # noqa: BLE001
        # WARNING (not DEBUG) so a missing-DATAS frozen-exe regression
        # doesn't silently turn every replay's macro card into the
        # "Macro breakdown not available" empty state. See the v0.4.0
        # CHANGELOG entry — fail-soft is the right policy, but the
        # cause has to be visible in standard agent logs.
        log.warning("macro_breakdown_imports_unavailable: %s", exc)
        return None, None
    try:
        # Pass opp_pid so unit_timeline includes both sides — the
        # SPA's composition snapshot reads ``entry.opp`` for the
        # opponent column, and without opp_pid that map stays empty.
        opp_pid = getattr(opp, "pid", None) if opp is not None else None
        my_macro = extract_macro_events(replay, me.pid, opp_pid)
    except Exception as exc:  # noqa: BLE001
        log.warning("extract_macro_events_my_failed: %s", exc)
        return None, None
    opp_stats: list = []
    if opp is not None and getattr(opp, "pid", None) is not None:
        # When extract_macro_events ran with both pids above we
        # already have the opp samples on ``my_macro`` — the new
        # apps/replay-engine extractor returns them under
        # ``opp_stats_events``. Fall back to a separate call against
        # the old extractor signature for safety.
        opp_stats = list(my_macro.get("opp_stats_events") or [])
        if not opp_stats:
            try:
                opp_macro = extract_macro_events(replay, opp.pid)
                opp_stats = list(opp_macro.get("stats_events") or [])
            except Exception as exc:  # noqa: BLE001
                log.warning("extract_macro_events_opp_failed: %s", exc)
                opp_stats = []
    game_length = (
        int(my_macro.get("game_length_sec") or 0)
        or int(getattr(ctx, "length_seconds", 0) or 0)
    )
    score: Dict[str, Any] = {}
    try:
        # Score on the FULL stats_events stream so leaks/SQ/penalty
        # accuracy is unaffected by the wire-level downsample below.
        score = compute_macro_score(my_macro, me.race, game_length)
    except Exception as exc:  # noqa: BLE001
        # Don't bail here — the chart side of the breakdown only needs
        # stats_events + unit_timeline, which we already extracted
        # successfully. Returning None at this point would empty the
        # entire macro card (chart, roster, leaks list) for any replay
        # where the score engine hits an edge case (new race-specific
        # leak rule, divide-by-zero on a 30 s sub-game, etc.). Log
        # loudly so the cause stays grep-able and ship the partial
        # payload — score and leaks default to "no data" gracefully on
        # the SPA side.
        log.warning("compute_macro_score_failed: %s", exc)
        score = {}
    macro_score_val = score.get("macro_score") if isinstance(score, dict) else None
    # sc2reader's PlayerStatsEvent fires every ~10 s. We bucket at the
    # same cadence so the chart hover snaps to every native sample —
    # users scrubbing the Active Army timeline get a reading every 10 s
    # of game time instead of every 30 s. Each sample is ~24 bytes on
    # the wire, so a 30 min game adds ~4 kB per side vs. the old 30 s
    # cadence — well within the 5000-entry maxItems cap (≥13 h of
    # game time). The macro_score above already ran against the full
    # stream so nothing scoring-side is affected.
    my_stats_full = list(my_macro.get("stats_events") or [])
    my_stats_ds = _downsample_stats_events(my_stats_full)
    opp_stats_ds = _downsample_stats_events(opp_stats)
    # Match unit_timeline against the downsampled my-stats sample times
    # so the SPA's chart hover and unit-composition snapshot land on
    # the SAME ticks as the army/worker lines.
    unit_timeline = _downsample_unit_timeline(
        list(my_macro.get("unit_timeline") or []),
        kept_times=[int(s.get("time", 0)) for s in my_stats_ds],
    )
    score_raw = score.get("raw", {}) if isinstance(score, dict) else {}
    score_all_leaks = score.get("all_leaks", []) if isinstance(score, dict) else []
    score_top_leaks = score.get("top_3_leaks", []) if isinstance(score, dict) else []
    payload: Dict[str, Any] = {
        "raw": score_raw or {},
        "all_leaks": score_all_leaks or [],
        "top_3_leaks": score_top_leaks or [],
        "stats_events": my_stats_ds,
        "opp_stats_events": opp_stats_ds,
        "unit_timeline": unit_timeline,
        # Exact tracker deaths are not sampled: keeping every event makes
        # selected-time killed/lost counts reliable between stats ticks.
        # Older bundled engines omit the field, which remains unavailable.
        **({"casualty_events": list(my_macro["casualty_events"])}
           if isinstance(my_macro.get("casualty_events"), list) else {}),
        # Both building lifetimes and their town-hall subset serve roster and phase views.
        "production_buildings": list(
            my_macro.get("production_buildings") or []),
        "opp_production_buildings": list(
            my_macro.get("opp_production_buildings") or []),
        "bases": list(my_macro.get("bases") or []),
        "opp_bases": list(my_macro.get("opp_bases") or []),
        "player_stats": _build_player_stats_summary(
            ctx, my_macro, score_raw or {},
        ),
    }
    derived: Optional[float] = None
    if isinstance(macro_score_val, (int, float)):
        derived = float(macro_score_val)
    if _match_format(ctx) == "1v1" and not getattr(ctx, "is_resumed_from_replay", False):
        try:
            summary = _load_sc2ra_package_module("fight_summary").summarize_fights(replay, me.pid, opp_pid)
            if summary is not None:
                payload["fightSummary"] = summary
        except (ImportError, AttributeError, TypeError, ValueError) as exc:
            log.warning("fight_summary_unavailable: %s", type(exc).__name__)
    return payload, derived


# How wide each ``stats_events`` retention bucket is, in game-time
# seconds. 10 s matches sc2reader's native PlayerStatsEvent cadence so
# the chart hover snaps to every emitted sample. The constant is
# module-level so tests can import + assert against it.
_STATS_EVENTS_BUCKET_SEC = 10


def _downsample_stats_events(events: list) -> list:
    """Keep one ``stats_events`` entry per ``_STATS_EVENTS_BUCKET_SEC``
    game-time bucket.

    Input is sc2reader's ~10 s-cadence ``PlayerStatsEvent`` rows;
    output is the FIRST event in each bucket. We keep the first rather
    than averaging because each row is already a snapshot of cumulative
    state (food_used, minerals_current, etc.) — averaging would smooth
    meaningful spikes (a temporary mineral float, a burst of unspent
    gas) that the user cares about. Empty input returns an empty list;
    a None input is also handled.
    """
    if not events:
        return []
    seen_buckets: set[int] = set()
    out: list = []
    for ev in events:
        try:
            t = int(ev.get("time", 0))
        except (TypeError, ValueError):
            continue
        bucket = t // _STATS_EVENTS_BUCKET_SEC
        if bucket in seen_buckets:
            continue
        seen_buckets.add(bucket)
        out.append(ev)
    return out


def _downsample_unit_timeline(
    timeline: list, *, kept_times: List[int],
) -> list:
    """Keep only unit_timeline entries that align with kept_times.

    The extractor builds unit_timeline at PlayerStatsEvent cadence
    (~10 s); when we downsample stats_events to 30 s buckets the chart
    hover would otherwise show unit composition at times that don't
    correspond to any rendered army-line tick. Filtering to the SAME
    sample times keeps the wire payload small AND keeps the hover
    tooltip's time always landing on a rendered chart sample.

    ``kept_times`` is the list of times surviving stats_events
    downsampling. Empty input returns an empty list; entries whose
    ``time`` is not in kept_times are dropped.
    """
    if not timeline or not kept_times:
        return []
    keep = set(int(t) for t in kept_times)
    out: list = []
    for entry in timeline:
        try:
            t = int(entry.get("time", 0))
        except (TypeError, ValueError):
            continue
        if t in keep:
            out.append(entry)
    return out


def _active_rate_averages(
    samples: List[Dict[str, Any]],
) -> Optional[Dict[str, float]]:
    """Average APM/SPM over the apm_curve windows that have any activity.

    Idle windows (both rates zero, e.g. a long wait at game end) are
    excluded so they don't drag the headline number down. Returns
    ``None`` when no window had activity.

    Example:
        >>> _active_rate_averages([{"apm": 60, "spm": 10}, {"apm": 0, "spm": 0}])
        {'apm': 60.0, 'spm': 10.0}
    """
    active = [
        s for s in samples
        if (s.get("apm") or 0) > 0 or (s.get("spm") or 0) > 0
    ]
    if not active:
        return None
    avg_apm = sum(float(s.get("apm") or 0) for s in active) / len(active)
    avg_spm = sum(float(s.get("spm") or 0) for s in active) / len(active)
    return {"apm": round(avg_apm, 1), "spm": round(avg_spm, 2)}


def _my_average_apm(
    apm_curve: Optional[Dict[str, Any]], me_pid: Optional[int],
) -> Optional[float]:
    """Return the uploading player's average APM for the slim game row.

    This is the curve's ``avg_apm`` (StarCraft II's own APM when the
    replay records it, else the event count), the same number
    ``player_stats.me.apm`` carries.
    ``None`` when the curve is missing, the player had no actions, or the
    value falls outside what the API schema accepts.

    Example:
        >>> _my_average_apm({"players": [{"pid": 1, "avg_apm": 212.4}]}, 1)
        212.4
    """
    if not apm_curve or me_pid is None:
        return None
    for player in apm_curve.get("players") or []:
        if player.get("pid") != me_pid:
            continue
        apm = player.get("avg_apm")
        if isinstance(apm, bool) or not isinstance(apm, (int, float)):
            return None
        return float(apm) if 0 < apm <= _APM_SCHEMA_MAX else None
    return None


def _my_spending_quotient(
    macro_breakdown: Optional[Dict[str, Any]],
) -> Optional[float]:
    """Return the engine's spending quotient (``raw.sq``) for the slim row.

    The macro card already reads ``raw.sq``; mirroring it onto the slim
    ``spq`` field feeds the game list, battle card and league benchmarks.
    Negative or non-finite values are omitted rather than clamped: the
    API schema requires ``spq >= 0`` and a rejected field would drop the
    whole game from the upload batch.

    Example:
        >>> _my_spending_quotient({"raw": {"sq": 81.4}})
        81.4
    """
    raw = (macro_breakdown or {}).get("raw")
    sq = raw.get("sq") if isinstance(raw, dict) else None
    if isinstance(sq, bool) or not isinstance(sq, (int, float)):
        return None
    if not math.isfinite(float(sq)) or sq < 0:
        return None
    return float(sq)


def _merge_apm_into_player_stats(
    macro_breakdown: Dict[str, Any], apm_curve: Dict[str, Any],
) -> None:
    """Copy each side's APM (the curve's whole-game ``avg_apm``) and SPM
    (active-window average) onto ``macro_breakdown["player_stats"]``.

    SPM averages only windows with any activity so a long idle stretch
    at game end doesn't suppress it. Mutates ``macro_breakdown`` in
    place. Safe to call when player_stats is missing — short-circuits
    cleanly.
    """
    stats = macro_breakdown.get("player_stats")
    if not isinstance(stats, dict):
        return
    by_pid: Dict[int, Dict[str, float]] = {}
    for player in apm_curve.get("players") or []:
        averages = _active_rate_averages(player.get("samples") or [])
        if averages is None:
            continue
        # APM is the curve's whole-game average (SC2's own figure when
        # the replay has it); SPM stays the active-window average of
        # selections.
        if isinstance(player.get("avg_apm"), (int, float)):
            averages["apm"] = float(player["avg_apm"])
        by_pid[int(player.get("pid"))] = averages
    for key in ("me", "opponent"):
        rec = stats.get(key)
        if not isinstance(rec, dict):
            continue
        pid = rec.get("pid")
        if pid is None:
            continue
        merged = by_pid.get(int(pid))
        if not merged:
            continue
        # Only fill values the parser did not supply. PlayerInfo carries
        # no APM/SPM today, so the corrected curve is the source for both.
        if rec.get("apm") is None:
            rec["apm"] = merged["apm"]
        if rec.get("spm") is None:
            rec["spm"] = merged["spm"]


def _build_player_stats_summary(
    ctx: Any, my_macro: Dict[str, Any], raw: Dict[str, Any],
) -> Dict[str, Any]:
    """Compose the per-player stats summary for the SPA stats table.

    Merges three sources:
      * ``my_macro["player_stats"]`` — cumulative born/died counters
        the event extractor populated during its tracker walk.
      * ``ctx.me`` / ``ctx.opponent`` — name, race, MMR (opp only),
        APM/SPM (me only).
      * ``raw`` — supply_blocked_seconds for me. Opp's supply-block
        seconds are not currently scored (the macro engine only runs
        on my_pid), so opp's value is left as ``None`` and the SPA
        renders an em-dash rather than a misleading zero.

    Returns a dict with two well-known top-level keys, ``me`` and
    ``opponent`` — flat key-value records the SPA can spread directly
    into the table row. Always returns the dict (never None) so the
    schema validator sees a stable shape.
    """
    me = getattr(ctx, "me", None)
    opp = getattr(ctx, "opponent", None)
    me_pid = getattr(me, "pid", None) if me is not None else None
    opp_pid = getattr(opp, "pid", None) if opp is not None else None
    extractor = my_macro.get("player_stats") or {}

    def _counters_for(pid: Optional[int]) -> Dict[str, int]:
        if pid is None:
            return {}
        # extractor keys are stringified pids (JSON-friendly)
        return dict(extractor.get(str(pid)) or {})

    def _player_record(
        player: Any, *, is_me: bool,
    ) -> Optional[Dict[str, Any]]:
        if player is None:
            return None
        pid = getattr(player, "pid", None)
        record: Dict[str, Any] = {
            "pid": pid,
            "name": _sanitize_name(getattr(player, "name", "") or ""),
            "race": getattr(player, "race", None) or None,
            "is_me": bool(is_me),
            "mmr": None,
            "apm": None,
            "spm": None,
            "supply_blocked_seconds": None,
        }
        for src_attr, dst_key in (
            ("mmr", "mmr"),
            ("scaled_rating", "mmr"),
            ("apm", "apm"),
            ("spm", "spm"),
            ("spq", "spq"),
        ):
            val = getattr(player, src_attr, None)
            if val is None:
                continue
            try:
                record[dst_key] = int(val) if dst_key == "mmr" else float(val)
            except (TypeError, ValueError):
                pass
        if is_me:
            sb = raw.get("supply_blocked_seconds")
            if isinstance(sb, (int, float)):
                record["supply_blocked_seconds"] = float(sb)
        record.update(_counters_for(pid))
        return record

    return {
        "me": _player_record(me, is_me=True),
        "opponent": _player_record(opp, is_me=False),
    }


def _game_event_player_slot(ev: Any) -> Optional[int]:
    """Return the 1-indexed player slot that issued a game event.

    sc2reader's game-event ``ev.pid`` is the 0-indexed *user* id since
    HotS, not the ``player.pid`` slot that ``ctx.me`` / ``ctx.opponent``
    carry. Comparing them directly credited slot 1 with the actions of
    user 1 (normally slot 2) and left slot 2 at zero. Mirrors the
    replay engine's ``event_extractor._resolve_command_pid``: prefer the
    sc2reader-resolved ``ev.player.pid``, then the commanded unit's
    owner. Observers resolve to ``None`` because they carry no slot.

    Example:
        >>> _game_event_player_slot(SimpleNamespace(pid=0, player=SimpleNamespace(pid=1)))
        1
    """
    player = getattr(ev, "player", None)
    slot = getattr(player, "pid", None) if player is not None else None
    if slot:
        return int(slot)
    for attr in ("control_player_id", "upkeep_player_id"):
        value = getattr(ev, attr, None)
        if value:
            return int(value)
    return None


# apmCurve payload version.
#   v2 (agent 0.17.2): actions are credited to the issuing player slot and
#     counted as commands, selections and control-group actions. Earlier
#     curves counted commands only and mis-attributed them, so the website
#     only displays curves at v2 or later.
#   v3 (agent 0.17.3): each player's ``avg_apm`` is the APM StarCraft II
#     itself wrote into the replay (``replay.gamemetadata.json``) and the
#     windows are scaled to it. Counting replay events can't reproduce
#     SC2's number: across 774 ladder player-games v2 read a median 14%
#     low (e.g. 196 against SC2's 221). SC2 most likely counts inputs,
#     and a hotkey plus a target click is one replay event but two inputs.
APM_CURVE_VERSION = 3
_APM_WINDOW_SEC = 30
# Where a player's ``avg_apm`` came from: StarCraft II's own figure, or
# the replay-event estimate for replays without it (older game builds).
APM_SOURCE_SC2 = "sc2"
APM_SOURCE_EVENTS = "events"


def _game_event_real_second(ev: Any, fps: float) -> Optional[int]:
    """Real-time second of a game event.

    sc2reader 1.8's ``event.second`` is ``frame // 16`` (the HotS 16 fps
    scale), 1.4x too high on a LotV replay, so frames are converted with
    the replay's real frame rate; frame-less events are rescaled.
    """
    frame = getattr(ev, "frame", None)
    try:
        if frame is not None:
            return int(round(int(frame) / fps))
        sec_attr = getattr(ev, "second", None)
        if sec_attr is None:
            return None
        return int(round(float(sec_attr) * 16.0 / fps))
    except (TypeError, ValueError):
        return None


def _count_player_actions(
    events: Any, pids: tuple, fps: float, window_sec: int,
) -> Dict[int, Dict[str, Any]]:
    """Per player slot: actions and selections per window, plus the total.

    An action is any command, selection or control-group event, plus a
    command repeated on its own (a ``CommandManagerStateEvent``: each
    further press of the same hotkey, e.g. queueing a second and third
    Probe). Camera moves are not actions. A repeat written in the same
    game loop as a target update (right-click spam writes both) belongs
    to that update's click, so it is not counted again. Each event counts
    once: sc2reader's APMTracker counts control-group clear and steal
    events (the base ``ControlGroupEvent``) twice, because its engine
    dispatches ``handleControlGroupEvent`` both by type and by name.
    """
    try:
        from sc2reader.events.game import (  # type: ignore
            CommandEvent,
            CommandManagerStateEvent,
            ControlGroupEvent,
            SelectionEvent,
            UpdateTargetPointCommandEvent,
            UpdateTargetUnitCommandEvent,
        )
    except Exception:  # noqa: BLE001
        return {}
    action_types = (CommandEvent, SelectionEvent, ControlGroupEvent, CommandManagerStateEvent)
    updates = (UpdateTargetPointCommandEvent, UpdateTargetUnitCommandEvent)
    counts: Dict[int, Dict[str, Any]] = {
        pid: {"actions": {}, "selections": {}, "total": 0} for pid in pids
    }
    # Per slot: the game loop of a target update that is still the
    # player's latest action; a repeat in that same loop is its click.
    open_update: Dict[int, Any] = {}
    for ev in events:
        if not isinstance(ev, action_types):
            continue
        pid = _game_event_player_slot(ev)
        sec = _game_event_real_second(ev, fps)
        if pid not in counts or sec is None or sec < 0:
            continue
        frame = getattr(ev, "frame", None)
        if isinstance(ev, CommandManagerStateEvent):
            if frame is not None and open_update.pop(pid, None) == frame:
                continue
        elif isinstance(ev, updates):
            open_update[pid] = frame
        else:
            open_update.pop(pid, None)
        bucket = sec // window_sec
        side = counts[pid]
        side["actions"][bucket] = side["actions"].get(bucket, 0) + 1
        side["total"] += 1
        if isinstance(ev, SelectionEvent):
            side["selections"][bucket] = side["selections"].get(bucket, 0) + 1
    return counts


def _player_leave_seconds(
    events: Any, pids: tuple, fps: float,
) -> Dict[int, float]:
    """Real-time second each player left the game, from their first
    ``PlayerLeaveEvent``. Players who never leave are absent."""
    try:
        from sc2reader.events.game import PlayerLeaveEvent  # type: ignore
    except Exception:  # noqa: BLE001
        return {}
    left: Dict[int, float] = {}
    for ev in events:
        if not isinstance(ev, PlayerLeaveEvent):
            continue
        pid = _game_event_player_slot(ev)
        frame = getattr(ev, "frame", None)
        if pid in pids and pid not in left and frame is not None:
            left[pid] = int(frame) / fps
    return left


def _window_starts(game_length: int, window_sec: int) -> list:
    """Start second of each sample window.

    A final window shorter than half a window is folded into the one
    before it: a game that runs a second past a boundary would otherwise
    end on a one-second window reading as a spike or a drop to zero,
    which is where the website's read-out sits by default.
    """
    starts = list(range(0, game_length, window_sec))
    if len(starts) > 1 and game_length - starts[-1] < window_sec / 2:
        starts.pop()
    return starts


def _rate_samples(
    side: Dict[str, Any], game_length: int, window_sec: int, apm_scale: float = 1.0,
) -> list:
    """Per-window ``{t, apm, spm}`` rates, each divided by the window's
    real length (the last window runs to the end of the game).

    ``apm_scale`` multiplies every window's APM (not SPM), so a curve
    counted from replay events can be put on StarCraft II's own scale.
    """
    starts = _window_starts(game_length, window_sec)
    samples = []
    for i, t_sec in enumerate(starts):
        last = i == len(starts) - 1
        end = game_length if last else starts[i + 1]
        lo, hi = t_sec // window_sec, end // window_sec
        actions = sum(
            n for b, n in side["actions"].items() if b >= lo and (last or b < hi)
        )
        selections = sum(
            n for b, n in side["selections"].items() if b >= lo and (last or b < hi)
        )
        span = max(end - t_sec, 1)
        samples.append({
            "t": t_sec,
            "apm": round(actions * 60.0 / span * apm_scale, 1),
            "spm": round(selections * 60.0 / span, 1),
        })
    return samples


def _sc2_reported_apm(replay: Any) -> Dict[int, float]:
    """Per player slot, the APM StarCraft II wrote into the replay.

    SC2 stores each player's APM in ``replay.gamemetadata.json`` (the
    figure behind its score screen), keyed by the same 1-based slot as
    ``player.pid``. Returns ``{}`` when the replay has no metadata (older
    game builds) or it can't be read. Zero, negative, non-numeric and
    out-of-range values are dropped, so those players fall back to the
    event count.

    Example:
        >>> _sc2_reported_apm(replay)  # "Players": [{"PlayerID": 2, "APM": 221.0}]
        {2: 221.0}
    """
    try:
        raw = replay.archive.read_file("replay.gamemetadata.json")
        meta = json.loads(raw) if raw else None
    except Exception:  # noqa: BLE001
        return {}
    players = meta.get("Players") if isinstance(meta, dict) else None
    reported: Dict[int, float] = {}
    for entry in players if isinstance(players, list) else []:
        if not isinstance(entry, dict):
            continue
        pid, apm = entry.get("PlayerID"), entry.get("APM")
        if isinstance(pid, bool) or not isinstance(pid, int):
            continue
        if isinstance(apm, bool) or not isinstance(apm, (int, float)):
            continue
        if math.isfinite(apm) and 0 < apm <= _APM_SCHEMA_MAX:
            reported[pid] = float(apm)
    return reported


def _average_apm(
    counted: Optional[float], sc2_apm: Optional[float]
) -> Tuple[Optional[float], Optional[str], float]:
    """One player's ``(avg_apm, avg_apm_source, window scale)``.

    StarCraft II's recorded APM wins when the replay has it, and the
    counted 30-second windows are scaled by ``sc2_apm / counted`` so the
    timeline agrees with it. Otherwise the event count is the average
    and the windows keep their counted values. A player with neither has
    no average.

    Example:
        >>> _average_apm(200.0, 221.0)
        (221.0, 'sc2', 1.105)
        >>> _average_apm(196.0, None)
        (196.0, 'events', 1.0)
    """
    if sc2_apm is not None:
        return round(sc2_apm, 1), APM_SOURCE_SC2, (sc2_apm / counted if counted else 1.0)
    if counted:
        return round(counted, 1), APM_SOURCE_EVENTS, 1.0
    return None, None, 1.0


def _compute_apm_curve(ctx: Any) -> Optional[Dict[str, Any]]:
    """Build the apmCurve payload: windowed APM/SPM samples per player.

    Each player carries ``avg_apm``, the whole-game APM, and its
    ``avg_apm_source`` (``_average_apm``): SC2's own figure when the
    replay has it, else replay events (``_count_player_actions``) counted
    over the time the player was in the game (until they left, else the
    game's length). ``samples`` hold 30-second windows of APM and SPM
    (selections per minute) counted from events, with the APM windows
    scaled to agree with the average. Returns None when the replay has
    no players or length.
    """
    me: Any = getattr(ctx, "me", None)
    opp: Any = getattr(ctx, "opponent", None)
    replay = getattr(ctx, "raw", None)
    game_length = int(getattr(ctx, "length_seconds", 0) or 0)
    if me is None or replay is None or game_length <= 0:
        return None
    try:
        from core.timebase import infer_fps  # type: ignore
        fps = infer_fps(replay)
    except Exception:  # noqa: BLE001
        fps = 22.4
    try:
        events = getattr(replay, "events", None) or []
    except Exception:  # noqa: BLE001
        events = []
    sides = [(p, p is me) for p in (me, opp) if getattr(p, "pid", None) is not None]
    pids = tuple(getattr(p, "pid") for p, _ in sides)
    counts = _count_player_actions(events, pids, fps, _APM_WINDOW_SEC)
    left = _player_leave_seconds(events, pids, fps)
    reported = _sc2_reported_apm(replay)
    players = []
    for player, is_me in sides:
        side = counts.get(player.pid) or {"actions": {}, "selections": {}, "total": 0}
        played = left.get(player.pid, 0.0)
        if not 0 < played < game_length:
            played = float(game_length)
        counted = side["total"] * 60.0 / played if side["total"] else None
        avg_apm, source, scale = _average_apm(counted, reported.get(player.pid))
        entry: Dict[str, Any] = {
            "pid": player.pid,
            "name": getattr(player, "name", "") or "",
            "race": getattr(player, "race", "") or "",
            "is_me": is_me,
            "avg_apm": avg_apm,
        }
        if source is not None:
            entry["avg_apm_source"] = source
        entry["samples"] = _rate_samples(side, game_length, _APM_WINDOW_SEC, apm_scale=scale)
        players.append(entry)
    return {
        "v": APM_CURVE_VERSION,
        "window_sec": _APM_WINDOW_SEC,
        "has_data": any(p["avg_apm"] for p in players),
        "players": players,
    }


def _resolve_pulse_character_id(
    opp: Any, *, file_path: Optional[Path] = None,
) -> Optional[str]:
    """Best-effort toon_handle → SC2Pulse character ID lookup.

    Delegates to the resolver in ``reveal-sc2-opponent-main`` (added to
    sys.path by ``_ensure_analyzer_on_path``). Returns ``None`` when the
    sibling repo isn't present, the resolver is offline, the toon is
    malformed, or no candidate matches the bnid. Never raises — a
    failed lookup is identical in outcome to the resolver returning
    ``None`` and must not break the upload path.

    Tiered wall-clock timeout (added v0.3.10):

      * **Live games** (replay mtime within 30 minutes of now) get
        the full pulse_resolver budget — typically 30 s with
        retries — because the user is staring at the dashboard
        right after the match and wants the opponent's pulse
        profile link to populate.
      * **Backfill** (older replays) get a hard 4 s cap. sc2pulse's
        public API rate-limits aggressively (we measured 0.25 s
        for the first ~3 calls then 25-70 s for subsequent ones)
        and a single 70 s sc2pulse hang against 12 worker threads
        cascades through the whole queue. 4 s is generous against
        warm cache hits; misses fall through to ``None`` and the
        replay uploads with toonHandle/pulseId still set, just
        without ``pulseCharacterId``. The dashboard's view-on-
        sc2pulse link is the only feature that needs the field,
        and it's not worth a 90-second-per-replay backfill stall.

    Override either tier with ``SC2TOOLS_PULSE_TIMEOUT_SEC`` (single
    value applied to both live and backfill; useful for tests). Set
    to ``0`` to disable the lookup entirely (offline / CI builds).

    The same toon is cached process-wide inside the resolver, so a
    catch-up scan of N replays against the same opponent only hits
    SC2Pulse once.
    """
    handle = getattr(opp, "handle", None)
    if not handle:
        return None
    try:
        from core.pulse_resolver import resolve_pulse_id_by_toon  # type: ignore
    except ImportError:
        return None
    name = getattr(opp, "name", "") or ""
    clean = name.split("]", 1)[1].strip() if "]" in name else name.strip()

    timeout_sec = _pulse_timeout_for(file_path)
    if timeout_sec <= 0:
        return None
    if timeout_sec >= 30:
        # Live game (or test override). No need for the parent-side
        # timeout wrapper — let the resolver's own 30 s × 3-retry
        # logic apply. Saves a thread spawn per call.
        try:
            return resolve_pulse_id_by_toon(str(handle), clean) or None
        except Exception as exc:  # noqa: BLE001
            log.info("pulse_character_id_resolve_failed: %s", exc)
            return None

    # Backfill path: hard wall-clock cap so a slow sc2pulse can't
    # serialise the parse queue. We use a bare daemon thread + a
    # ``threading.Event`` — emphatically NOT a
    # ``concurrent.futures.ThreadPoolExecutor`` inside a ``with``
    # block, which was the v0.3.10 mistake. ``with``-block exit
    # calls ``shutdown(wait=True)`` and that waits for the running
    # call to finish even after we got TimeoutError, defeating the
    # whole point of the timeout. A daemon thread gets abandoned
    # cleanly: it keeps running in the background until the resolver
    # responds (warming the resolver's module-level cache so the
    # NEXT replay against this opponent is instant), but it never
    # blocks the calling parse thread or process exit.
    import threading

    result: list = [None]
    error: list = [None]
    done = threading.Event()

    def _runner() -> None:
        try:
            result[0] = resolve_pulse_id_by_toon(str(handle), clean)
        except Exception as exc:  # noqa: BLE001
            error[0] = exc
        finally:
            done.set()

    t = threading.Thread(
        target=_runner, name="pulse-lookup", daemon=True,
    )
    t.start()
    if not done.wait(timeout=timeout_sec):
        # Timeout — abandon the thread. It will complete eventually
        # and update the resolver's in-memory cache; subsequent
        # replays against the same opponent benefit.
        return None
    if error[0] is not None:
        log.info("pulse_character_id_resolve_failed: %s", error[0])
        return None
    return result[0] or None


def _pulse_timeout_for(file_path: Optional[Path]) -> float:
    """Return the wall-clock cap to apply to one sc2pulse call.

    Logic:
      * env override ``SC2TOOLS_PULSE_TIMEOUT_SEC`` (single value
        applied to BOTH live and backfill) wins when set
      * else, if the replay is recent (mtime within 30 min), 30 s
        — full live-game budget
      * else either ``SC2TOOLS_PULSE_BACKFILL_TIMEOUT_SEC`` (env
        override for the older-replay branch) or the default
        backfill cap (10 s).

    The backfill default was bumped from 4 s to 10 s in May 2026:
    the previous 4 s cap was tight enough that a legitimate-but-slow
    SC2Pulse response (the API regularly takes 6–8 s under load)
    registered as a miss on every catch-up scan, which together with
    the in-process negative cache meant opponents never got their
    pulseCharacterId resolved even when the player WAS resolvable.

    Negative / non-numeric env values fall through to the tiered
    behaviour. ``0`` disables lookups entirely.
    """
    raw = os.environ.get("SC2TOOLS_PULSE_TIMEOUT_SEC", "").strip()
    if raw:
        try:
            n = float(raw)
            if n >= 0:
                return n
        except ValueError:
            pass
    if file_path is not None:
        try:
            age = time.time() - file_path.stat().st_mtime
            if age < 30 * 60:
                return 30.0
        except OSError:
            pass
    backfill_raw = os.environ.get("SC2TOOLS_PULSE_BACKFILL_TIMEOUT_SEC", "").strip()
    if backfill_raw:
        try:
            n = float(backfill_raw)
            if n >= 0:
                return n
        except ValueError:
            pass
    return 10.0


def _read_player_handle(state_dir: Optional[Path] = None) -> Optional[str]:
    """Resolve the player handle without touching the network.

    Order: cloud disk cache (refreshed at agent start-up) > legacy
    SC2TOOLS_PLAYER_CONFIG JSON > SC2TOOLS_PLAYER_HANDLE env var.

    See ``player_handle.refresh_from_cloud`` for the cache-write side.
    """
    from .player_handle import resolve

    return resolve(state_dir)


_TOON_HANDLE_RE = re.compile(r"^\d+-S2-\d+-\d+$")


def _toon_handle_from_path(path: Path) -> Optional[str]:
    """Extract the SC2 toon handle from a replay's full path.

    SC2 writes replays to
    ``Documents/StarCraft II/Accounts/<accountId>/<toonHandle>/Replays/Multiplayer/``.
    The toon-handle component is structured as ``<region>-S2-<realm>-<bnid>``
    (e.g. ``1-S2-1-267727``). Return that token if present; otherwise
    None. Used as a deterministic fallback for "who is me?" when the
    user-supplied ``my_handle`` substring match fails.
    """
    for part in path.parts:
        if _TOON_HANDLE_RE.match(part):
            return part
    return None


def _resolve_by_toon(
    all_players: list, toon: str,
) -> tuple[Optional[Any], Optional[Any]]:
    """Pick (me, opp) from ``ctx.all_players`` by exact toon match.

    The ``handle`` attribute on a parsed player is the same
    ``<region>-S2-<realm>-<bnid>`` string SC2 stores in the replay
    payload, so an exact compare against the path-derived toon is
    unambiguous — no clan-tag or rename collisions like the substring
    match against display names suffers.
    """
    players = [p for p in all_players if not getattr(p, "is_observer", False)
               and not getattr(p, "is_referee", False)]
    me = None
    for p in players:
        handle = getattr(p, "handle", None)
        if handle and str(handle) == toon:
            me = p
            break
    if me is not None and len(players) > 2:
        opp = _load_sc2ra_module("core.event_extractor").primary_opponent(players, me)
    else:
        opp = next((p for p in players if p is not me), None)
    return me, opp


# Bounds used to reject league enums (Bronze=0..Grandmaster=7) and
# obviously-bad reads. The upper limit matches the API game schema so
# a corrupt replay cannot leave an otherwise valid upload retrying a
# permanently rejected payload.
_MIN_PLAUSIBLE_MMR = 500
_MAX_PLAUSIBLE_MMR = 9999


def _coerce_plausible_mmr(value: Any) -> Optional[int]:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    if not (_MIN_PLAUSIBLE_MMR <= value <= _MAX_PLAUSIBLE_MMR):
        return None
    return int(value)


def _resolve_my_mmr(
    ctx: Any, me: Any, *, file_path: Path,
) -> Optional[int]:
    """Return the streamer's MMR for the cloud upload, or None.

    Layered fallback so a single missing source doesn't blank the
    session widget for a whole sync window:

      1. ``PlayerInfo.mmr`` — already prefers ``scaled_rating`` then
         ``mmr`` via ``core.sc2_replay_parser._get_player_mmr``. Cleanest
         path; fires for every replay sc2reader parsed at load_level=4
         where the local player carries the tracker-event MMR.
      2. Raw sc2reader player object on ``ctx.raw.players``. Pinned
         sc2reader 1.8.0 stores the decoded value at
         ``player.init_data["scaled_rating"]`` without promoting it to
         ``player.scaled_rating``; patched/newer builds may expose a
         top-level attribute, so both shapes are supported. Probe both
         attributes directly rather than depending on wrapper promotion.
         Deep parsing remains at level 4 so the game-event stream cannot
         lose its definitive Resume-from-Replay marker.

    A single INFO log line documents which layer hit (or that none did)
    so a streamer grepping their agent log can see exactly why the
    overlay says ``—`` without flipping log_level=DEBUG.
    """
    # Layer 1: PlayerInfo wrapper.
    cached = getattr(me, "mmr", None)
    cached_mmr = _coerce_plausible_mmr(cached)
    if cached_mmr is not None:
        log.info(
            "my_mmr_resolved file=%s source=PlayerInfo value=%d",
            file_path.name, cached_mmr,
        )
        return cached_mmr

    # Layer 2: raw sc2reader player. Match by toon_handle (worldwide
    # unique) first, falling back to pid (unique within a single replay)
    # if the wrapper somehow lost the handle field.
    raw_replay = getattr(ctx, "raw", None)
    if raw_replay is None:
        log.info(
            "my_mmr_unresolved file=%s reason=no_raw_replay "
            "playerinfo_mmr=%r",
            file_path.name, cached,
        )
        return None
    raw_match = _find_raw_player(
        raw_replay,
        handle=getattr(me, "handle", None),
        pid=getattr(me, "pid", None),
    )
    if raw_match is None:
        log.info(
            "my_mmr_unresolved file=%s reason=raw_player_not_found "
            "handle=%r pid=%r playerinfo_mmr=%r",
            file_path.name,
            getattr(me, "handle", None),
            getattr(me, "pid", None),
            cached,
        )
        return None
    init_data = getattr(raw_match, "init_data", None)
    nested = init_data if isinstance(init_data, Mapping) else {}
    for source, val in (
        ("raw_player.scaled_rating", getattr(raw_match, "scaled_rating", None)),
        ("raw_player.init_data.scaled_rating", nested.get("scaled_rating")),
        ("raw_player.mmr", getattr(raw_match, "mmr", None)),
        ("raw_player.init_data.mmr", nested.get("mmr")),
    ):
        mmr = _coerce_plausible_mmr(val)
        if mmr is not None:
            log.info(
                "my_mmr_resolved file=%s source=%s value=%d",
                file_path.name, source, mmr,
            )
            return mmr
    log.info(
        "my_mmr_unresolved file=%s reason=raw_attrs_unset "
        "scaled_rating=%r init_scaled_rating=%r raw_mmr=%r "
        "init_mmr=%r playerinfo_mmr=%r",
        file_path.name,
        getattr(raw_match, "scaled_rating", None),
        nested.get("scaled_rating"),
        getattr(raw_match, "mmr", None),
        nested.get("mmr"),
        cached,
    )
    return None


def _find_raw_player(
    raw_replay: Any,
    *,
    handle: Optional[str],
    pid: Optional[int],
) -> Optional[Any]:
    """Find the raw sc2reader player matching a PlayerInfo's identity.

    Prefer ``toon_handle`` (worldwide-unique Battle.net character id)
    over ``pid`` (unique within a single replay only). Returns the first
    match, or None when ``raw_replay.players`` carries no player matching
    either identifier.
    """
    players = getattr(raw_replay, "players", None) or []
    if handle:
        handle_str = str(handle)
        for raw_player in players:
            if str(getattr(raw_player, "toon_handle", "") or "") == handle_str:
                return raw_player
    if pid is not None:
        for raw_player in players:
            if getattr(raw_player, "pid", None) == pid:
                return raw_player
    return None


def _result_str(player_result: Optional[str]) -> Optional[str]:
    if player_result == "Win":
        return "Victory"
    if player_result == "Loss":
        return "Defeat"
    if player_result == "Tie":
        return "Tie"
    return None


def _sanitize_name(name: str) -> str:
    """Strip clan tag prefix [TAG]Name → Name."""
    if not name:
        return ""
    if "]" in name:
        return name.split("]", 1)[1].strip()
    return name.strip()


def _to_iso(date: Any) -> str:
    """Return an RFC 3339 / JSON-Schema 'date-time' string in UTC.

    The server's request schema requires a full date-time including a
    timezone designator. The replay engine represents UTC internally
    without a timezone suffix to keep game IDs stable across parser
    versions. Normalize to UTC with a 'Z' suffix for the server.
    """
    dt: Optional[datetime] = None
    if isinstance(date, datetime):
        dt = date
    elif isinstance(date, str) and date:
        s = date if "T" in date else date.replace(" ", "T")
        # Python's fromisoformat doesn't handle trailing 'Z' until 3.11.
        # Normalise it to '+00:00' which fromisoformat accepts everywhere.
        try:
            dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
        except ValueError:
            dt = None
    if dt is None:
        dt = datetime.now(timezone.utc)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    # Output in UTC with explicit 'Z' designator.
    return dt.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")
