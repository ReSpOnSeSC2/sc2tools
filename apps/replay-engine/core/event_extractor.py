"""Event extraction from sc2reader replays.

`extract_events(replay, my_pid)` is the canonical pass over a replay's tracker
events. It flattens unit/building/upgrade events into plain dictionaries that
the detectors and analytics layers consume. The constants in this module
(KNOWN_BUILDINGS, MORPH_BUILDINGS, SKIP_UNITS, SKIP_BUILDINGS) act as the
filter that prevents noise (workers, larva, locusts, etc.) from polluting
downstream feature extraction.
"""

import math
import sys
from typing import Any, Dict, List, Optional, Set, Tuple

try:
    # Normal package import: the agent's process picks up
    # ``core.event_extractor`` through ``sys.path`` and the relative
    # import resolves against the loaded ``core`` package.
    from .timebase import event_seconds, event_seconds_precise, infer_fps
except ImportError:
    # ``_load_sc2ra_module`` (apps/agent/.../replay_pipeline.py) loads
    # this file via ``importlib.util.spec_from_file_location`` under a
    # synthetic ``_sc2ra_core_event_extractor`` name with no parent
    # package, which breaks relative imports. Fall back to the
    # absolute path — at that point ``sys.path`` already contains
    # ``apps/replay-engine`` so ``core.timebase`` resolves.
    from core.timebase import event_seconds, event_seconds_precise, infer_fps  # type: ignore

try:
    from .build_definitions import PROXY_ELIGIBLE_BUILDINGS
except ImportError:
    from core.build_definitions import PROXY_ELIGIBLE_BUILDINGS  # type: ignore

try:
    from sc2reader.events.tracker import (
        UnitBornEvent,
        UnitInitEvent,
        UnitDoneEvent,
        UpgradeCompleteEvent,
        UnitTypeChangeEvent,
        PlayerStatsEvent,  # re-exported for callers (graph extraction)
    )
    # CommandEvent is the parent of TargetUnit/TargetPoint/BasicCommandEvent
    # — used by the macro extractor to filter ``replay.events`` to actual
    # ability casts before checking for chained CommandManagerStateEvents.
    from sc2reader.events.game import CommandEvent  # type: ignore
    # UnitDiedEvent is the canonical "building/unit was destroyed" tracker event.
    # Some sc2reader builds spell it differently or omit it entirely; fall back
    # gracefully so the macro extractor can still run.
    try:
        from sc2reader.events.tracker import UnitDiedEvent  # type: ignore
    except ImportError:  # pragma: no cover
        UnitDiedEvent = None  # type: ignore
except ImportError:  # pragma: no cover - sc2reader is required
    # Defer the tkinter messagebox to the import-time error path so headless
    # tooling (CI, migrations, tests) can still import this module.
    try:
        import tkinter as _tk
        from tkinter import messagebox as _mb
        _root = _tk.Tk()
        _root.withdraw()
        _mb.showerror(
            "Missing Library",
            "Could not import 'sc2reader'.\nPlease install it using: pip install sc2reader",
        )
    except Exception:
        print("Missing library 'sc2reader'. Install with: pip install sc2reader", file=sys.stderr)
    sys.exit(1)


KNOWN_BUILDINGS: Set[str] = {
    "Nexus", "Pylon", "Assimilator", "Gateway", "Forge", "CyberneticsCore",
    "PhotonCannon", "ShieldBattery", "TwilightCouncil", "Stargate",
    "RoboticsFacility", "RoboticsBay", "TemplarArchive", "DarkShrine",
    "FleetBeacon", "WarpGate", "CommandCenter", "CommandCenterFlying",
    "OrbitalCommand", "OrbitalCommandFlying", "PlanetaryFortress", "SupplyDepot",
    "SupplyDepotLowered", "Refinery", "Barracks", "BarracksFlying", "Factory",
    "FactoryFlying", "Starport", "StarportFlying", "EngineeringBay", "Armory",
    "GhostAcademy", "FusionCore", "TechLab", "Reactor", "BarracksTechLab",
    "BarracksReactor", "FactoryTechLab", "FactoryReactor", "StarportTechLab",
    "StarportReactor", "MissileTurret", "SensorTower", "Bunker", "Hatchery",
    "Lair", "Hive", "SpawningPool", "EvolutionChamber", "Extractor", "RoachWarren",
    "BanelingNest", "SpineCrawler", "SporeCrawler", "HydraliskDen", "LurkerDen",
    "InfestationPit", "Spire", "GreaterSpire", "NydusNetwork", "NydusCanal",
    "UltraliskCavern", "CreepTumor", "CreepTumorBurrowed", "CreepTumorQueen",
}

MORPH_BUILDINGS: Set[str] = {
    "Lair", "Hive", "GreaterSpire", "OrbitalCommand", "PlanetaryFortress",
    "WarpGate", "LurkerDen",
}

# sc2reader's LotV unit tables keep Blizzard's multiplayer "MP" suffix on
# the Lurker line: the den's UnitInitEvent is typed "LurkerDenMP"
# ("LurkerDen" exists only as ``unit.name``). KNOWN_BUILDINGS, the
# tech-prerequisite tables, the build-duration tables, the built-in Lurker
# Contain rules and the cloud's timing catalog all say "LurkerDen", so
# ``extract_events`` maps the raw type to it. Until it did, the init was
# dropped as an unknown name and the UnitDoneEvent (which resolves to
# "LurkerDen" through ``unit.name``) was skipped as a known building: no
# replay ever recorded a Lurker Den.
EVENT_NAME_ALIASES: Dict[str, str] = {"LurkerDenMP": "LurkerDen"}

# Raw types of units that morph in place from another unit and so never
# fire a UnitBornEvent / UnitDoneEvent: the only tracker signal is a
# UnitTypeChangeEvent to that type (Hydralisk -> LurkerMPEgg -> LurkerMP,
# Roach -> RavagerCocoon -> Ravager, Corruptor -> BroodLordCocoon ->
# BroodLord, Overlord -> OverlordCocoon -> Overseer, Overlord ->
# TransportOverlordCocoon -> OverlordTransport, Zergling -> BanelingCocoon
# -> Baneling). ``extract_events`` emits one ``type: "unit"`` event, under
# the raw name like every other unit, the first time a unit takes the
# type -- the morph's FINISH. Later changes back to it (unburrowing:
# LurkerMPBurrowed -> LurkerMP, BanelingBurrowed -> Baneling; an Overseer
# leaving Oversight mode: OverseerSiegeMode -> Overseer) are the same unit
# and are not emitted again.
#
# Banelings are the one type the game has reported both ways: up to 5.0.5
# (build 82893) the Zergling's cocoon was replaced by a NEW unit, a
# UnitBornEvent typed "Baneling"; from 5.0.11 (build 90136) the cocoon
# changes type in place like the others. A born Baneling that later
# unburrows fires the same type change, so units emitted from a born /
# done event are remembered too and never emitted a second time.
UNIT_MORPH_COMPLETIONS: Set[str] = {
    "LurkerMP", "Baneling", "Ravager", "BroodLord", "Overseer",
    "OverlordTransport",
}

# Workers never enter the build log or the unit timeline, but the build
# classifiers count them (12 Pool vs 14 Pool, "2 Base Roach/Ravager All-in
# on < 40 Drones", "Standard Macro (CIA) on > 40 Probes", ...). They are
# emitted as ``type: "worker"`` events (see extract_events) so every
# consumer that walks the event list for display can skip them in one
# place while the detectors still see every worker born.
WORKER_UNITS: Set[str] = {"Probe", "SCV", "Drone"}

SKIP_UNITS: Set[str] = {
    "MULE", "Larva", "LocustMP", "Probe", "SCV", "Drone", "Egg", "BroodlingEscort",
    "Broodling", "Changeling", "ChangelingMarine", "ChangelingMarineShield",
    "ChangelingZergling", "ChangelingZealot", "InfestedTerran", "AutoTurret",
    "PointDefenseDrone", "Interceptor", "AdeptPhaseShift",
    "OverseerCocoon", "BanelingCocoon", "RavagerCocoon", "LurkerCocoon",
    "TransportOverlordCocoon",
    # Ability/projectile "units" sc2reader emits as UnitBornEvent on
    # cast — they own a player pid but they're not real army units and
    # would otherwise show up as broken-icon chips with 0 mineral
    # contribution in the macro-breakdown roster. Audit of 4 reference
    # replays (Adept warp-in PvZ + 2× PvT + ZvP) surfaced these as the
    # only owned-unit names that aren't in any cost-catalog entry that
    # makes sense:
    #   - KD8Charge       Reaper KD8 ability grenade
    #   - ForceField      Sentry's Force Field cast
    #   - OracleStasisTrap   Oracle's Stasis Ward placeable
    #   - DisruptorPhased    Disruptor's Purification Nova projectile
    "KD8Charge", "ForceField", "OracleStasisTrap", "DisruptorPhased",
}
# Note: Overlord and OverlordTransport are intentionally NOT in
# SKIP_UNITS. sc2reader's authoritative ``minerals_used_active_forces``
# / ``vespene_used_active_forces`` (which the SPA chart now binds to
# via the ``army_value`` field) DOES include Overlord supply cost in
# the army value, and sc2replaystats's Army Value chart matches that
# convention. Excluding them here would mean the roster's
# Σ(unit_cost × count) drifted ~100/Overlord below the chart's army
# number for every Zerg game — a stable but visible inconsistency.
# Tracking them keeps chart and roster in sync. The SPA can
# optionally surface a separate "supply" subgroup if the Overlord
# chips clutter the army roster too aggressively.

SKIP_BUILDINGS: Set[str] = {
    "SupplyDepot", "SupplyDepotLowered", "CreepTumor",
    "CreepTumorBurrowed", "CreepTumorQueen", "ShieldBattery",
}

# Creep tumor unit types. The initial type at construction start is
# the only place the origin is visible: a Queen's Build Creep Tumor
# cast inits a "CreepTumorQueen", a tumor spreading itself inits a
# "CreepTumor", and BOTH morph to "CreepTumorBurrowed" once burrowed
# (a UnitTypeChangeEvent that erases the distinction). Burrowed is in
# the set defensively in case a datapack ever inits it directly.
CREEP_TUMOR_TYPES: Set[str] = {
    "CreepTumor", "CreepTumorQueen", "CreepTumorBurrowed",
}

# Worker unit names — used to drive the cumulative ``workers_built``
# counter on the player_stats summary. Mirrors the lowercased set in
# ``apps/web/lib/sc2-units.ts``; MULEs are intentionally OUT because
# they're temporary calldown helpers and inflate "workers built" past
# the saturated worker line shown on the chart.
WORKER_NAMES: Set[str] = {"Drone", "Probe", "SCV"}


# Build / morph / research durations in seconds, used to convert a
# sc2reader event's "completion" timestamp back into a "construction
# start" timestamp. The tables live in ``build_durations`` (the Python
# port of the API's services/buildDurations.js) so the strategy detectors
# can rewind custom-rule events without importing sc2reader; they are
# re-exported here for existing callers.
try:
    from .build_durations import (
        STRUCTURE_MORPH_SECONDS,
        UNIT_BUILD_SECONDS,
        UPGRADE_BUILD_SECONDS,
    )
except ImportError:
    from core.build_durations import (  # type: ignore
        STRUCTURE_MORPH_SECONDS,
        UNIT_BUILD_SECONDS,
        UPGRADE_BUILD_SECONDS,
    )


def _start_time(name: str, recorded_sec: int, kind: str) -> int:
    """Return the construction-start timestamp for an event.

    The agent's ``extract_events`` deliberately does NOT call this on
    its own output, because the built-in ``opponent.py`` / ``user.py``
    detection rules and the per-game uploads consume recorded
    (mixed-semantic) times. Custom v3 rules are the exception: they are
    authored on the website's start-time timeline, so
    ``BaseStrategyDetector.check_custom_rules`` rewinds through
    ``build_durations.to_start_seconds`` (the port of the cloud's
    ``toStartSeconds``). Standalone tooling (CLI scripts that want a
    start-time view without going through the cloud) can call this
    directly.

    ``kind`` is one of ``"struct_init"`` (already a start),
    ``"struct_morph"`` (UnitTypeChangeEvent — completion), ``"unit"``
    (UnitBornEvent for non-structure units — completion), ``"upgrade"``
    (UpgradeCompleteEvent — completion). Names not found in any
    duration table fall through and return the recorded value
    unchanged.
    """
    if recorded_sec is None or recorded_sec < 0:
        return 0
    if kind == "struct_init":
        return int(recorded_sec)
    if kind == "struct_morph":
        delta = STRUCTURE_MORPH_SECONDS.get(name)
    elif kind == "unit":
        delta = UNIT_BUILD_SECONDS.get(name)
    elif kind == "upgrade":
        delta = UPGRADE_BUILD_SECONDS.get(name)
    else:
        delta = None
    if delta is None:
        return int(recorded_sec)
    start = int(recorded_sec) - int(delta)
    return 0 if start < 0 else start


def _clean_building_name(raw_name: str) -> str:
    """Strip a race prefix from a sc2reader unit-type emit name.

    Older sc2reader versions emitted names like ``"ProtossNexus"`` /
    ``"TerranBarracks"`` / ``"ZergHatchery"``; current versions (1.8.x)
    drop the prefix. We accept both forms by stripping a race prefix
    ONLY when the next character is uppercase — i.e. at a CamelCase
    boundary that signals the prefix was actually a separate token,
    not the start of an organic unit name.

    Pre-fix this used ``raw_name.replace(prefix, "")`` which is a
    global substring replace — that corrupted ``"Zergling"`` into
    ``"ling"`` (``Zerg`` is the literal first four characters of the
    unit) and ``"SprayZerg"`` into ``"Spray"``. The corrupted name
    fell out of every downstream lookup (KNOWN_BUILDINGS, SKIP_UNITS,
    the SPA's cost catalog, the icon registry), so the macro-
    breakdown roster showed ``"li"`` chips with zero army-value
    contribution for every Zergling the opponent built — visible in
    the ``20260508__PReSpOnSe_VS_ZSquirtuoz`` replay's bug report
    ("opponent unit count is way off"). The CamelCase-boundary
    check preserves ``"Zergling"`` and ``"SprayZerg"`` while still
    converting legacy ``"ZergHatchery"`` → ``"Hatchery"``.

    Stance suffixes (Burrowed / Sieged / Phasing / Lowered / etc.)
    are NOT stripped here — the matching variants are either
    enumerated in ``SKIP_BUILDINGS`` / ``SKIP_UNITS`` (so the
    extractor can drop them) or canonicalised on the SPA side via
    ``canonicalizeName`` in ``compositionAt.ts``. The pre-fix
    ``replace("Lower", "")`` likewise corrupted ``"SupplyDepotLowered"``
    into ``"SupplyDepoted"`` (which then missed the SKIP_BUILDINGS
    check), so the function is now strictly prefix-only.

    Examples:
        >>> _clean_building_name("ProtossNexus")
        'Nexus'
        >>> _clean_building_name("ZergHatchery")
        'Hatchery'
        >>> _clean_building_name("Zergling")
        'Zergling'
        >>> _clean_building_name("SprayZerg")
        'SprayZerg'
        >>> _clean_building_name("SupplyDepotLowered")
        'SupplyDepotLowered'
    """
    if not raw_name:
        return raw_name
    for prefix in ("Protoss", "Terran", "Zerg"):
        if (raw_name.startswith(prefix)
                and len(raw_name) > len(prefix)
                and raw_name[len(prefix)].isupper()):
            return raw_name[len(prefix):].strip()
    return raw_name.strip()


def _event_name(raw_name: str) -> str:
    """Name ``extract_events`` records for a raw tracker unit type.

    Example:
        >>> _event_name("LurkerDenMP")
        'LurkerDen'
        >>> _event_name("ZergHatchery")
        'Hatchery'
    """
    clean = _clean_building_name(raw_name)
    return EVENT_NAME_ALIASES.get(clean, clean)


def _get_owner_pid(event) -> Optional[int]:
    for attr in ('control_pid', 'pid'):
        pid = getattr(event, attr, None)
        if pid is not None and pid > 0:
            return pid
    unit = getattr(event, 'unit', None)
    if unit is not None:
        owner = getattr(unit, 'owner', None)
        if owner is not None and getattr(owner, 'pid', None) and owner.pid > 0:
            return owner.pid
    player = getattr(event, 'player', None)
    if player is not None and getattr(player, 'pid', None) and player.pid > 0:
        return player.pid
    return None


def _get_unit_type_name(event) -> Optional[str]:
    name = getattr(event, 'unit_type_name', None)
    if name:
        return name
    unit = getattr(event, 'unit', None)
    if unit is not None:
        return getattr(unit, 'name', None)
    return None


def _unit_position(unit) -> Tuple[float, float]:
    """Return a unit's ``(x, y)`` from its ``location`` (sc2reader keeps the
    birth / last-known position there) or its ``x`` / ``y`` attributes,
    ``(0, 0)`` when neither exists."""
    if unit is None:
        return 0, 0
    loc = getattr(unit, 'location', None)
    if isinstance(loc, (tuple, list)) and len(loc) >= 2:
        try:
            return float(loc[0]), float(loc[1])
        except (TypeError, ValueError):
            pass
    return getattr(unit, 'x', 0) or 0, getattr(unit, 'y', 0) or 0


def _is_explicit_hallucination(event) -> bool:
    """Return whether sc2reader positively identified ``event`` as an illusion.

    Tracker ``UnitBornEvent`` rows do not carry a separate hallucination bit,
    but sc2reader applies the selection flags it observes to the shared
    ``event.unit`` object while loading the replay. When bit 2 was observed,
    ``Unit.hallucinated`` is true. Not every hallucination is selected, so a
    false value means "unknown / ordinary" rather than proof the unit is real;
    the strategy detector's tech-prerequisite guard remains the fallback for
    those events.

    A direct event attribute is accepted as well for compatibility with
    alternate parsers and test fixtures that expose the same signal without a
    fully populated sc2reader Unit object.
    """
    if getattr(event, "hallucinated", False) is True:
        return True
    unit = getattr(event, "unit", None)
    return getattr(unit, "hallucinated", False) is True


def replay_participants(replay):
    return [p for p in getattr(replay, "players", ()) or ()
            if not getattr(p, "is_observer", False) and not getattr(p, "is_referee", False)]


def replay_team_id(player) -> Optional[int]:
    """sc2reader exposes the same one-based ID directly and on the Team."""
    for value in (getattr(player, "team_id", None), getattr(getattr(player, "team", None), "number", None)):
        if type(value) is int and 1 <= value <= 16:
            return value
    return None


def primary_opponent(players, me):
    """In multiplayer, keep slot order among opponents and skip teammates."""
    own_team = replay_team_id(me)
    others = [p for p in players if p is not me]
    if own_team is None or len(players) <= 2:
        return next(iter(others), None)
    for player in others:
        if replay_team_id(player) not in (None, own_team):
            return player
    return next((p for p in others if replay_team_id(p) is None), None)


def extract_events(
    replay, my_pid: int, *, own_supply_buildings: Optional[List[Dict]] = None, include_source_frames: bool = False,
    player_events: Optional[Dict[int, List[Dict]]] = None,
) -> Tuple[List[Dict], List[Dict], Dict]:
    """Walk a replay's tracker events and split them by player.

    Returns `(my_events, opp_events, stats)`. Each event is a dict with `type`
    in {"building", "unit", "upgrade", "worker"} plus a `time` (game seconds)
    and optional `x`/`y` for spatial events. Iteration is wrapped in try/except
    so a corrupt tracker stream still yields whatever it managed to read.
    In multiplayer the pair is always the owner and primary opponent.
    Pass an empty `player_events` mapping to retain each participant's
    own tracker stream in the same pass, keyed by replay PID.

    ``worker`` events (Probe / SCV / Drone births, the starting workers
    included) exist only for the build classifiers' worker counts. Until
    they were emitted, every ``count_units("Drone", t)`` in the Zerg and
    Protoss trees read 0 on real replays, so "12 Pool" fired on every
    sub-50 s Pool, every Spire by 7:00 was a "2 Base Muta Rush" and
    "Hatch First Macro" / "Standard Macro (CIA)" could never fire.
    ``build_log_lines`` and the playback / heatmap paths skip them.

    Names are sc2reader's raw unit types ("VikingFighter", "SwarmHostMP",
    "LurkerMP") except the Lurker Den, recorded as "LurkerDen": see
    ``EVENT_NAME_ALIASES``. Units that morph in place (Lurker, Baneling,
    Ravager, Brood Lord, Overseer, Transport Overlord) are read from
    type-change events: see ``UNIT_MORPH_COMPLETIONS``.
    """
    my_events: List[Dict] = []
    opp_events: List[Dict] = []
    players = replay_participants(replay)
    by_pid = player_events if player_events is not None else {}
    if len(players) > 2 or player_events is not None:
        me = next((p for p in players if p.pid == my_pid), None)
        opponent = primary_opponent(players, me) if me is not None else None
        by_pid.update({p.pid: [] for p in players})
        my_events = by_pid.get(my_pid, [])
        opp_events = by_pid.get(opponent.pid, []) if opponent else []

    def record(pid, row):
        if by_pid:
            if pid in by_pid:
                by_pid[pid].append(row)
        else:
            (my_events if pid == my_pid else opp_events).append(row)

    stats = {
        'total': 0,
        'pid_failed': 0,
        'processed': 0,
        'errors': 0,
        # Ground-truth hallucinations exposed by sc2reader's unit flags are
        # discarded at the extraction boundary. The detector also applies a
        # tech-prerequisite fallback for illusions whose flag was unavailable.
        'hallucinated_units': 0,
        # Completeness-specific failures for negative proxy assertions.
        # Generic pid_failed includes neutral resources and cannot gate v1.
        'proxy_errors': 0,
        # Worker births emitted as ``type: "worker"`` (not in ``processed``,
        # which counts build-log events).
        'workers': 0,
    }
    # (unit id, name) pairs already emitted for a UNIT_MORPH_COMPLETIONS
    # name, from a type change or from a born / done event. Keyed on the
    # name as well so a unit that takes two listed types in turn (an
    # Overlord made a Transport and later an Overseer) is logged as each.
    morphed_unit_ids: Set[Tuple[Any, str]] = set()
    flying_orbital_ids: Set[int] = set()
    event_source = getattr(replay, 'tracker_events', None) or replay.events

    def source_frame(event):
        return {"frame": event.frame} if include_source_frames and hasattr(event, "frame") else {}

    try:
        for event in event_source:
            stats['total'] += 1
            if isinstance(event, UnitInitEvent):
                pid = _get_owner_pid(event)
                raw = _get_unit_type_name(event)
                if raw is None:
                    stats['pid_failed'] += 1
                    stats['proxy_errors'] += 1
                    continue
                clean = _event_name(raw)
                if pid is None:
                    stats['pid_failed'] += 1
                    if clean in PROXY_ELIGIBLE_BUILDINGS:
                        stats['proxy_errors'] += 1
                    continue
                x = getattr(event, 'x', 0)
                y = getattr(event, 'y', 0)

                if clean in SKIP_BUILDINGS:
                    if own_supply_buildings is not None and pid == my_pid and clean == "SupplyDepot":
                        own_supply_buildings.append({"type": "building", "name": clean, "time": event_seconds(event, replay)})
                    continue
                if clean in KNOWN_BUILDINGS:
                    evt = {'type': 'building', 'subtype': 'init', 'name': clean, 'time': event_seconds(event, replay), **source_frame(event), 'x': x, 'y': y}
                    record(pid, evt)
                    stats['processed'] += 1

            elif isinstance(event, UnitBornEvent):
                pid = _get_owner_pid(event)
                raw = _get_unit_type_name(event)
                if raw is None:
                    stats['pid_failed'] += 1
                    stats['proxy_errors'] += 1
                    continue
                clean = _event_name(raw)
                if pid is None:
                    stats['pid_failed'] += 1
                    if clean in PROXY_ELIGIBLE_BUILDINGS:
                        stats['proxy_errors'] += 1
                    continue
                x = getattr(event, 'x', 0)
                y = getattr(event, 'y', 0)

                is_building = clean in KNOWN_BUILDINGS
                if is_building:
                    if clean in SKIP_BUILDINGS:
                        if (own_supply_buildings is not None and pid == my_pid
                                and clean == "SupplyDepot" and event_seconds(event, replay) == 0):
                            own_supply_buildings.append({"type": "building", "name": clean, "time": 0})
                        continue
                    evt = {'type': 'building', 'subtype': 'born', 'name': clean, 'time': event_seconds(event, replay), **source_frame(event), 'x': x, 'y': y}
                else:
                    if clean in WORKER_UNITS:
                        evt = {'type': 'worker', 'name': clean, 'time': event_seconds(event, replay), **source_frame(event), 'x': x, 'y': y}
                        record(pid, evt)
                        stats['workers'] += 1
                        continue
                    if clean in SKIP_UNITS:
                        continue
                    if _is_explicit_hallucination(event):
                        stats['hallucinated_units'] += 1
                        continue
                    # UnitBornEvent's ``second`` is the unit-emerges
                    # (FINISH) timestamp. Detection rules in
                    # ``opponent.py`` / ``user.py`` are calibrated against
                    # this value — see ``_start_time`` for the start-time
                    # mapping the cloud applies on display.
                    if clean in UNIT_MORPH_COMPLETIONS:
                        morphed_unit_ids.add((_resolve_unit_id(event), clean))
                    evt = {'type': 'unit', 'name': clean, 'time': event_seconds(event, replay), **source_frame(event), 'x': x, 'y': y}
                record(pid, evt)
                stats['processed'] += 1

            elif isinstance(event, UnitTypeChangeEvent):
                pid = _get_owner_pid(event)
                raw = _get_unit_type_name(event)
                if raw is None:
                    stats['proxy_errors'] += 1
                    continue
                clean = _event_name(raw)
                # Landing emits OrbitalCommand again for the same unit ID.
                # Only the upgrade from CommandCenter belongs in the build log.
                if clean in ("OrbitalCommandFlying", "OrbitalCommand"):
                    uid = _resolve_unit_id(event)
                    if uid is not None:
                        if clean == "OrbitalCommandFlying":
                            flying_orbital_ids.add(uid)
                        elif uid in flying_orbital_ids:
                            flying_orbital_ids.remove(uid)
                            continue
                if pid is None:
                    if clean in PROXY_ELIGIBLE_BUILDINGS:
                        stats['proxy_errors'] += 1
                    continue
                # UnitTypeChangeEvent carries no coordinates of its own;
                # the morphing structure's position is the unit's. Without
                # it every Lair / Orbital / Warp Gate sat at (0, 0) and so
                # read as "more than 50 units from the main" to any custom
                # proxy rule naming it.
                x, y = _unit_position(getattr(event, 'unit', None))

                if clean in KNOWN_BUILDINGS and clean in MORPH_BUILDINGS:
                    if clean in SKIP_BUILDINGS:
                        continue
                    evt = {'type': 'building', 'subtype': 'morph', 'name': clean, 'time': event_seconds(event, replay), **source_frame(event), 'x': x, 'y': y}
                    record(pid, evt)
                    stats['processed'] += 1
                elif clean in UNIT_MORPH_COMPLETIONS:
                    key = (_resolve_unit_id(event), clean)
                    if key in morphed_unit_ids:
                        continue
                    morphed_unit_ids.add(key)
                    # No position: the event has none and the shared
                    # Unit's location is wherever it was last seen, not
                    # where the morph finished.
                    evt = {'type': 'unit', 'name': clean, 'time': event_seconds(event, replay), **source_frame(event), 'x': 0, 'y': 0}
                    record(pid, evt)
                    stats['processed'] += 1

            elif isinstance(event, UnitDoneEvent):
                pid = _get_owner_pid(event)
                raw = _get_unit_type_name(event)
                if pid is None or raw is None:
                    continue
                clean = _event_name(raw)
                x = getattr(event.unit, 'x', 0) if getattr(event, 'unit', None) else 0
                y = getattr(event.unit, 'y', 0) if getattr(event, 'unit', None) else 0

                if clean in KNOWN_BUILDINGS:
                    pass
                elif clean not in SKIP_UNITS:
                    if _is_explicit_hallucination(event):
                        stats['hallucinated_units'] += 1
                        continue
                    if clean in UNIT_MORPH_COMPLETIONS:
                        morphed_unit_ids.add((_resolve_unit_id(event), clean))
                    evt = {'type': 'unit', 'name': clean, 'time': event_seconds(event, replay), **source_frame(event), 'x': x, 'y': y}
                    record(pid, evt)
                    stats['processed'] += 1

            elif isinstance(event, UpgradeCompleteEvent):
                pid = _get_owner_pid(event)
                name = getattr(event, 'upgrade_type_name', None)
                if pid is None or name is None:
                    stats['pid_failed'] += 1
                    continue
                evt = {'type': 'upgrade', 'name': name, 'time': event_seconds(event, replay), **source_frame(event)}
                record(pid, evt)
                stats['processed'] += 1
    except Exception:
        stats['errors'] += 1
        stats['proxy_errors'] += 1
        # Graceful exit from broken iterator
        pass

    return my_events, opp_events, stats


# ---------------------------------------------------------------------------
# Macro-event extraction
# ---------------------------------------------------------------------------
# These sets describe production buildings and town-halls for the macro
# engine. Kept here rather than in `analytics.macro_score` so the extractor
# only walks the tracker stream once even if multiple analytics modules
# care about the same shapes.
_PRODUCTION_BUILDING_TYPES: Set[str] = {
    "Barracks", "Factory", "Starport",
    "Gateway", "WarpGate", "RoboticsFacility", "Stargate",
    "Hatchery", "Lair", "Hive",
}

_BASE_TYPES: Set[str] = {
    # Zerg town-halls (morph chain)
    "Hatchery", "Lair", "Hive",
    # Protoss town-halls
    "Nexus",
    # Terran town-halls (morph chain)
    "CommandCenter", "OrbitalCommand", "PlanetaryFortress",
}

_INTERESTING_ABILITIES: Set[str] = {
    # Zerg: queen inject. sc2reader has used both names across versions.
    "InjectLarva", "SpawnLarva", "QueenSpawnLarva",
    # Protoss: chrono boost. New (LotV) and old names.
    "ChronoBoostEnergyCost", "ChronoBoost",
    # Terran: MULE.
    "CalldownMULE",
}

# Substring buckets for the macro ability counter. Modern sc2reader
# replays sometimes report ability names like "Effect_ChronoBoost",
# "QueenMP_SpawnLarva" or other engine-internal variants depending on
# replay version. Substring matching is much more forgiving than the
# exact-name set above and keeps the macro engine working across the
# Wings/HotS/LotV/balance-test patch zoo. The exact set is still tried
# first as a fast path.
_INJECT_TOKENS: Tuple[str, ...] = ("inject", "spawnlarva")
_CHRONO_TOKENS: Tuple[str, ...] = ("chronoboost", "chrono",)
_MULE_TOKENS: Tuple[str, ...] = ("calldownmule", "mule",)


# ---------------------------------------------------------------------------
# Build-aware ability-link resolution.
# ---------------------------------------------------------------------------
# Starcraft II ships a fresh ability table with every game-data patch, and
# the link-id of an ability can shift when Blizzard inserts/removes entries.
# A replay can use a newer ability table than sc2reader's bundled datapack,
# so ``ability_name`` can be absent or resolve to a different command.
#
# We work around that by classifying the macro abilities directly on the
# numeric ``ability_link`` (which is a stable integer that Blizzard does
# expose), with a per-build mapping so we pick the right link for the
# replay's protocol generation.
#
# Cutoff `93272` was empirically derived from the user's replay library:
# every replay with build 92440 or earlier has chrono at link 722, every
# replay with build 93272 or later has chrono at link 723. (That's the
# 5.0.13 → 5.0.14 patch boundary, where Blizzard inserted a new ability
# in the table and shifted everything from 722 upward by one.) Inject
# (link 113) and MULE (link 92) appear unchanged across the same boundary.
_LINK_SHIFT_BUILD: int = 93272

_MACRO_LINKS_OLD = {
    722: "chrono",      # ChronoBoostEnergyCost (LotV pre-5.0.14)
    113: "inject",      # SpawnLarva
    92:  "mule",        # CalldownMULE
}
_MACRO_LINKS_NEW = {
    723: "chrono",      # ChronoBoostEnergyCost (5.0.14+, +1 shift)
    113: "inject",      # SpawnLarva (unchanged)
    92:  "mule",        # CalldownMULE (unchanged)
}


def _macro_link_table(build: int) -> Dict[int, str]:
    """Return the ``link_id -> bucket`` table appropriate for this build."""
    return _MACRO_LINKS_NEW if build >= _LINK_SHIFT_BUILD else _MACRO_LINKS_OLD


# Self-calibration guardrails for _detect_chrono_link. Chrono boost has
# lived at links 722/723 across every LotV data patch we've calibrated;
# table inserts/removals only nudge it a few slots, so any candidate far
# below that region is right-click / rally / return-cargo noise, never a
# shifted chrono. Three head casts is the floor for promoting a
# candidate — a Protoss game with real chronos has many, and one-off
# misreads (a stray targeted cast on a building) never reach it.
_CHRONO_LINK_FLOOR: int = 700
_CHRONO_CALIBRATION_MIN_HEADS: int = 3


def _detect_chrono_link(
    game_events,
    my_pid: int,
    link_table: Dict[int, str],
    building_name_by_uid: Dict[int, str],
) -> Optional[Tuple[int, int]]:
    """Empirically locate the chrono-boost link on an uncalibrated build.

    Every SC2 data patch can shift the ability table (722 → 723 across
    5.0.13 → 5.0.14 was the last one we hardcoded), and each shift used
    to zero the chrono counter until someone re-derived the link from a
    fresh replay ("0/N chronos" on every new-patch game). Instead of
    hardcoding a third cutoff, find the link structurally: chrono boost
    is the only Protoss ability repeatedly TARGETED at the caster's OWN
    buildings. Battery Overcharge — the one other own-building-targeted
    Nexus ability — can ONLY hit a Shield Battery, which chrono can
    never target (no production/research queue), so excluding
    ShieldBattery targets separates them exactly.

    Verified against the build-96883 reference replay
    (``warpgate_adept_tracking.SC2Replay``): the only my-side link with
    own-building targets across the whole game is chrono's, even before
    the ``_CHRONO_LINK_FLOOR`` guard is applied.

    Returns ``(link, head_cast_count)`` for the winning candidate, or
    None when nothing clears the guardrails (non-Protoss games, no
    chronos cast, corrupted events).
    """
    counts: Dict[int, int] = {}
    for event in game_events:
        try:
            if not isinstance(event, CommandEvent):
                continue
            if _resolve_command_pid(event) != my_pid:
                continue
            link = _ability_link(event)
            if not link or link < _CHRONO_LINK_FLOOR or link in link_table:
                continue
            target = _resolve_target_unit_id(event)
            if not target:
                continue
            name = building_name_by_uid.get(target)
            if not name or name == "ShieldBattery":
                continue
            counts[link] = counts.get(link, 0) + 1
        except Exception:
            continue
    if not counts:
        return None
    # Most casts wins; lower link breaks ties for determinism.
    link = min(counts, key=lambda k: (-counts[k], k))
    if counts[link] < _CHRONO_CALIBRATION_MIN_HEADS:
        return None
    return link, counts[link]


def _player_race(replay, pid: int) -> Optional[str]:
    """``play_race`` of the player at slot ``pid``, or None."""
    for p in getattr(replay, "players", None) or []:
        if getattr(p, "pid", None) == pid:
            race = getattr(p, "play_race", None)
            return str(race) if race else None
    return None


def _run_ability_pass(
    game_events,
    my_pid: int,
    link_table: Dict[int, str],
    replay,
) -> Tuple[List[Dict[str, Any]], Dict[str, int], int]:
    """One classification pass over the game events for ``my_pid``.

    Classifies macro casts by numeric ability_link via ``link_table``
    (robust to sc2reader's stale datapack names), falling back to
    ability-name classification, and folds in CommandManagerStateEvent
    re-executions of the preceding macro CommandEvent (chained casts —
    without them modern replays under-count by 70-80%).

    The third result counts fresh casts matched by the table's chrono link.
    Calibration compares this count with casts from the candidate link.
    Name matches and chained executions cannot obscure that comparison.

    Pulled out of ``extract_macro_events`` so the chrono link
    self-calibration can re-run the identical pass with a corrected
    table when the replay's build post-dates our hardcoded cutoffs.
    """
    ability_events: List[Dict[str, Any]] = []
    ability_counts: Dict[str, int] = {
        "inject": 0, "chrono": 0, "mule": 0, "other": 0,
    }
    chrono_link_heads = 0
    # last_bucket_per_pid: pid -> bucket name of the most recent macro
    # CommandEvent that player issued. Reset to None whenever they issue a
    # non-macro command so a chained state event doesn't get misattributed.
    last_bucket_per_pid: Dict[int, Optional[str]] = {}
    # last_chrono_target_per_pid runs in lock-step with
    # last_bucket_per_pid, exactly as the inject-target tracking
    # works in the missed-injects pattern: when the head
    # CommandEvent of a chrono chain has target_unit_id N, every
    # subsequent CommandManagerStateEvent re-execution attaches
    # to the same target. Cleared whenever the player issues a
    # non-chrono macro cast or any non-macro CommandEvent.
    last_chrono_target_per_pid: Dict[int, int] = {}
    try:
        for event in game_events:
            try:
                pid = _resolve_command_pid(event)
                if pid != my_pid:
                    continue
                cls_name = type(event).__name__
                # Re-execution of the previous CommandEvent. State 1 is
                # "executed" (the only state we count); state 2+ are
                # cancellations and we leave them out.
                if cls_name == "CommandManagerStateEvent":
                    if (getattr(event, "state", None) == 1
                            and last_bucket_per_pid.get(pid)):
                        bucket = last_bucket_per_pid[pid]
                        record = {
                            "ability_name": bucket,
                            "category": bucket,
                            "time": event_seconds(event, replay),
                            "via": "state_event",
                        }
                        if bucket == "chrono":
                            record["target_unit_id"] = (
                                last_chrono_target_per_pid.get(pid, 0))
                        ability_events.append(record)
                        ability_counts[bucket] += 1
                    continue
                # Anything that isn't a CommandEvent shouldn't reset the
                # chain (selection / camera / control-group events are
                # noise between casts).
                if not isinstance(event, CommandEvent):
                    continue
                # Classify by ability_link first (build-aware, robust to
                # stale datapack), then by name as a fallback.
                link = _ability_link(event)
                bucket = link_table.get(link) if link else None
                if bucket == "chrono":
                    chrono_link_heads += 1
                # Target updates inherit the name of an earlier command even
                # when the current input is a right-click or drag. They also
                # precede their own execution records, so clear the chain.
                if bucket is None and cls_name not in (
                    "UpdateTargetUnitCommandEvent", "UpdateTargetPointCommandEvent",
                ):
                    name = _normalize_ability_name(event)
                    bucket = _classify_macro_ability(name) if name else None
                if bucket is None:
                    # Non-macro CommandEvent: forget the previous macro
                    # chain so subsequent state events don't attach to it.
                    last_bucket_per_pid[pid] = None
                    last_chrono_target_per_pid.pop(pid, None)
                    continue
                last_bucket_per_pid[pid] = bucket
                record = {
                    "ability_name": _normalize_ability_name(event) or bucket,
                    "category": bucket,
                    "time": event_seconds(event, replay),
                }
                if bucket == "chrono":
                    target = _resolve_target_unit_id(event)
                    record["target_unit_id"] = target
                    if target:
                        last_chrono_target_per_pid[pid] = target
                    else:
                        last_chrono_target_per_pid.pop(pid, None)
                else:
                    last_chrono_target_per_pid.pop(pid, None)
                ability_events.append(record)
                ability_counts[bucket] += 1
            except Exception:
                continue
    except Exception:
        pass
    return ability_events, ability_counts, chrono_link_heads


def _ability_link(event) -> Optional[int]:
    """Pull the integer ability_link off a CommandEvent, or None."""
    link = getattr(event, "ability_link", None)
    if link is None:
        ability = getattr(event, "ability", None)
        if ability is not None:
            link = getattr(ability, "id", None)
    return link if isinstance(link, int) and link > 0 else None


def _normalize_ability_name(event) -> Optional[str]:
    """Best-effort extraction of the canonical ability name.

    Tries (1) ``event.ability_name`` (sc2reader's parsed display name),
    (2) ``event.ability.name`` (the wrapped Ability object), and
    (3) ``event.ability_link``-keyed fallback by lowercasing whatever
    string-y attr we can find. Returns the name or None.
    """
    name = getattr(event, "ability_name", None)
    if name:
        return name
    ability = getattr(event, "ability", None)
    if ability is not None:
        n = getattr(ability, "name", None)
        if n:
            return n
        # Some sc2reader versions wrap as a dict-like with a build_name.
        n = getattr(ability, "build_name", None)
        if n:
            return n
    # Last resort: cast a couple of common alt attributes to string.
    for attr in ("ability_command_name", "ability_id"):
        v = getattr(event, attr, None)
        if v:
            return str(v)
    return None


def _classify_macro_ability(name: str) -> Optional[str]:
    """Bucket an ability name into 'inject' / 'chrono' / 'mule' or None.

    Exact-match against ``_INTERESTING_ABILITIES`` first (fast path),
    then a lowercased substring search against the token lists. This is
    the entry-point that lets us survive ability-name churn across SC2
    patches.
    """
    if not name:
        return None
    if name in _INTERESTING_ABILITIES:
        if "Inject" in name or "SpawnLarva" in name:
            return "inject"
        if "Chrono" in name:
            return "chrono"
        if "MULE" in name:
            return "mule"
    low = name.lower()
    if any(tok in low for tok in _INJECT_TOKENS):
        return "inject"
    if any(tok in low for tok in _CHRONO_TOKENS):
        return "chrono"
    if any(tok in low for tok in _MULE_TOKENS):
        return "mule"
    return None


def _resolve_unit_id(event) -> Optional[int]:
    """Return the most stable unit-id we can pull off a tracker event."""
    unit = getattr(event, "unit", None)
    if unit is not None:
        uid = getattr(unit, "id", None)
        if uid is not None:
            return uid
    return getattr(event, "unit_id", None)


def _resolve_target_unit_id(event) -> int:
    """Return the target unit id for a TargetUnitCommandEvent, else 0.

    Chrono Boost CommandEvents target a specific Protoss building.
    sc2reader exposes this as ``target_unit_id`` on
    TargetUnitCommandEvent. Returns 0 when the field is missing or
    the event type does not carry a target (TargetPointCommandEvent,
    BasicCommandEvent), so callers can use truthiness to detect
    "no attribution available".

    Example:
        >>> e = type("E", (), {"target_unit_id": 1234})()
        >>> _resolve_target_unit_id(e)
        1234
    """
    raw = getattr(event, "target_unit_id", None)
    if raw is None:
        return 0
    try:
        return int(raw)
    except (TypeError, ValueError):
        return 0


def _build_chrono_targets(
    ability_events: List[Dict[str, Any]],
    name_by_uid: Dict[int, str],
) -> List[Dict[str, Any]]:
    """Aggregate chrono casts into a [{building_name, count}] list.

    Walks every ability_event tagged ``category == "chrono"``, looks
    up its ``target_unit_id`` in ``name_by_uid`` (which maps every
    building seen for my_pid to its canonical name, including
    in-progress and morphed forms), and bins the count under that
    name. Targets that cannot be resolved bucket as ``"Unknown"`` —
    we never invent a name. The returned list is sorted by count
    desc, then name asc, so the SPA renders in a stable order.

    Example:
        >>> events = [
        ...     {"category": "chrono", "target_unit_id": 10},
        ...     {"category": "chrono", "target_unit_id": 10},
        ...     {"category": "chrono", "target_unit_id": 0},
        ...     {"category": "inject", "target_unit_id": 99},
        ... ]
        >>> _build_chrono_targets(events, {10: "Nexus"})
        [{'building_name': 'Nexus', 'count': 2}, {'building_name': 'Unknown', 'count': 1}]
    """
    counts: Dict[str, int] = {}
    for ev in ability_events:
        if ev.get("category") != "chrono":
            continue
        uid_raw = ev.get("target_unit_id")
        try:
            uid = int(uid_raw) if uid_raw is not None else 0
        except (TypeError, ValueError):
            uid = 0
        name = name_by_uid.get(uid) if uid else None
        if not name:
            name = "Unknown"
        counts[name] = counts.get(name, 0) + 1
    return [
        {"building_name": n, "count": c}
        for n, c in sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))
    ]


def _resolve_command_pid(event) -> Optional[int]:
    """Return the player slot id (1-indexed) that *issued* a game/command event.

    sc2reader's game-event ``event.pid`` is the *user_id* (0-indexed user
    position), which does NOT match ``replay.players[i].pid`` (1-indexed
    player slot). Comparing the two directly silently mis-attributes every
    cast — and on any replay where the user was player slot 2, every cast
    gets dropped (e.pid is 0 or 1, never 2), producing the long-standing
    "0 chronos / 0 injects / 0 MULEs" symptom.

    Resolution order, most → least authoritative:

      1. ``event.player.pid``   — sc2reader-resolved Player object slot.
      2. ``event.control_player_id`` — the player owning the unit being
         commanded; matches ``player.pid`` for normal play. Skip the
         ``0`` value, which means "no/unknown owner" (e.g. neutral or
         pre-game system events).
      3. ``event.upkeep_player_id`` — same idea, supply payer.

    Tracker events (``PlayerStatsEvent``, ``UnitBornEvent`` …) already
    expose the canonical player slot via ``event.pid`` and are handled by
    the existing ``_get_owner_pid`` helper — this function is specifically
    for command/ability events on ``replay.events``.
    """
    player = getattr(event, "player", None)
    pl_pid = getattr(player, "pid", None) if player is not None else None
    if pl_pid:
        return pl_pid
    for attr in ("control_player_id", "upkeep_player_id"):
        v = getattr(event, attr, None)
        if v:
            return v
    return None


def _skip_for_unit_timeline(clean: str) -> bool:
    """Return True for unit names that should NOT appear in the chart's
    army-composition roster.

    Beacon* names (BeaconArmy, BeaconDefend, BeaconAttack, ...) are
    click-action UI markers the SC2 client emits as UnitBornEvents at
    t=0 — they're not real army units. WidowMineBurrowed is the burrowed
    state of WidowMine; including it would double-count widow mines as
    a separate roster entry whenever the player burrows them.

    Example:
        >>> _skip_for_unit_timeline("BeaconArmy")
        True
        >>> _skip_for_unit_timeline("WidowMineBurrowed")
        True
        >>> _skip_for_unit_timeline("Stalker")
        False
    """
    if not clean:
        return True
    if clean.startswith("Beacon"):
        return True
    if clean == "WidowMineBurrowed":
        return True
    return False


def _unit_timeline_name(clean: str) -> Optional[str]:
    """Map a tracker form to a completed, roster-visible unit, if any.

    A cocoon is a construction state, not the completed unit it will
    become. Recording that empty interval also removes the parent form
    during a morph. Widow Mine burrow/unburrow is the same unit throughout.
    """
    if clean == "WidowMineBurrowed":
        return "WidowMine"
    if (clean in KNOWN_BUILDINGS or clean in SKIP_UNITS
            or _skip_for_unit_timeline(clean)
            or clean.endswith(("Cocoon", "Egg", "Uprooted", "Flying", "Lowered"))
            or clean.startswith(("Changeling", "LocustMP", "Broodling"))):
        return None
    return clean


def _casualty_building_name(raw: str) -> Optional[str]:
    """Resolve structure aliases and movement stances before unit classification."""
    name = _event_name(raw)
    for suffix in ("Uprooted", "Flying", "Lowered"):
        if name.endswith(suffix) and name[:-len(suffix)] in KNOWN_BUILDINGS:
            name = name[:-len(suffix)]
            break
    return name if name in KNOWN_BUILDINGS else None


def _unit_type_name_at_event(event) -> Optional[str]:
    """Resolve completion events against their frame, not the final form.

    UnitDoneEvent only holds a shared Unit object. Its ``name`` may already
    be a later morph after sc2reader has loaded the entire replay.
    """
    explicit = getattr(event, "unit_type_name", None)
    if explicit:
        return explicit
    unit = getattr(event, "unit", None)
    history = getattr(unit, "type_history", None)
    frame = getattr(event, "frame", None)
    if isinstance(history, dict) and frame is not None:
        prior_frames = [f for f in history if f <= frame]
        if prior_frames:
            name = getattr(history[max(prior_frames)], "name", None)
            if name:
                return name
    return _get_unit_type_name(event)


def _build_unit_timeline(
    unit_lifetimes: Dict[int, Dict],
    sample_times: List[int],
    my_pid: int,
    opp_pid: Optional[int],
    game_end_sec: int,
) -> List[Dict]:
    """Sample alive-unit counts per pid at each ``sample_times`` entry.

    A unit is considered alive at time ``t`` when ``born <= t`` and either
    it has no recorded death or ``t < died``. Counts are aggregated per
    unit name at the sample time. ``forms`` holds subsequent type changes;
    a null form marks an in-progress morph or another excluded state.
    Later morphs must never rewrite the identity at earlier samples.

    Returns a list of dicts, one per sample time:
        { "time": int, "my": {Name: int, ...}, "opp": {Name: int, ...} }

    Empty list when ``sample_times`` is empty. ``opp_pid`` may be ``None``
    in which case the ``opp`` map will always be empty.

    Example:
        >>> lifetimes = {1: {"pid": 1, "name": "Stalker", "born": 60, "died": 120}}
        >>> _build_unit_timeline(lifetimes, [60, 90, 120], my_pid=1,
        ...                       opp_pid=None, game_end_sec=300)
        [{'time': 60, 'my': {'Stalker': 1}, 'opp': {}},
         {'time': 90, 'my': {'Stalker': 1}, 'opp': {}},
         {'time': 120, 'my': {}, 'opp': {}}]
    """
    if not sample_times:
        return []
    timeline: List[Dict] = []
    for t in sample_times:
        my_counts: Dict[str, int] = {}
        opp_counts: Dict[str, int] = {}
        for info in unit_lifetimes.values():
            born = int(info.get("born") or 0)
            if born > t:
                continue
            died = info.get("died")
            if died is not None and int(died) <= t:
                continue
            pid = info.get("pid")
            target = (
                my_counts if pid == my_pid
                else opp_counts if (opp_pid is not None and pid == opp_pid)
                else None
            )
            if target is None:
                continue
            name = info.get("name")
            for form in info.get("forms", []):
                if form["time"] > t:
                    break
                name = form["name"]
            if not name:
                continue
            target[name] = target.get(name, 0) + 1
        timeline.append({"time": int(t), "my": my_counts, "opp": opp_counts})
    return timeline


def extract_macro_events(replay, my_pid: int, opp_pid: Optional[int] = None) -> Dict:
    """Walk the replay once and pull every event the macro engine needs.

    Returns a dict with the following keys:

      ``ability_events``       List[{ability_name, time}]
                               Filtered to InjectLarva / ChronoBoostEnergyCost
                               / CalldownMULE for ``my_pid``.

      ``stats_events``         List[{time, food_used, food_made,
                               minerals_current, vespene_current, food_workers,
                               minerals_collection_rate,
                               vespene_collection_rate}] for ``my_pid``.

      ``production_buildings`` List[{name, unit_id, born_time, died_time,
                               destroyed, started_time?}]
                               Production buildings (Barracks, Gateway, etc.)
                               and town-halls. ``died_time`` defaults to
                               game_length when no death event was seen;
                               ``destroyed`` explicitly distinguishes that
                               survivor sentinel from a real final death.
                               Also includes structures destroyed or
                               cancelled DURING construction (born_time =
                               construction start) so death-aware building
                               rosters can subtract them.
                               Supply Depots and Shield Batteries include
                               ``started_time`` when a UnitInitEvent was
                               observed, since classifier logs omit them.

      ``bases``                List of the same shape, filtered to town-halls
                               (Hatchery/Lair/Hive, Nexus, CC/OC/PF). Used by
                               inject / chrono / MULE expectations. Never
                               includes in-progress deaths — a town hall
                               that never finished can't be injected /
                               chrono'd / MULE'd.

      ``opp_production_buildings`` / ``opp_bases``
                               Opponent mirrors of the two lists above.
                               Death-aware Buildings rosters need the
                               opponent's structure lifetimes too —
                               without them the SPA's opponent panel falls
                               back to the cumulative build-order count
                               and destroyed spines / spores / cannons
                               never drop off. Empty when ``opp_pid`` is
                               None.

      ``unit_births``          List[{name, time, unit_id}] of every non-
                               building unit owned by ``my_pid``. Used for
                               idle-production heuristics.

      ``casualty_events``      Optional exact death ledger, with relative
                               owner/killer and disjoint units/buildings/
                               workers categories. Missing on incomplete or
                               unsupported trackers; [] means tracked zero.

      ``creep_tumor_events``   List[{time, kind, unit_id, died_time}] of
                               creep tumors ``my_pid`` started, in plant
                               order. ``kind`` is "queen" (Queen cast) or
                               "spread" (self-propagated from an existing
                               tumor), classified from the init-time unit
                               type before the burrow morph erases it.
                               ``died_time`` is None while the tumor
                               survived to game end. Empty for non-Zerg.

      ``game_length_sec``      Game length in seconds (for capping died_time).

    The function is wrapped in a broad try/except so corrupt tracker streams
    still return a partial bundle. Building type changes (Hatchery -> Lair ->
    Hive, CC -> OC -> PF) are followed by ``UnitTypeChangeEvent`` so the same
    `unit_id` records pick up the new ``name``.
    """
    out: Dict[str, list] = {
        "ability_events": [],
        "stats_events": [],
        # opp_stats_events mirrors stats_events but for opp_pid. Empty list
        # when no opp_pid was provided. Used by the SPA's Active Army &
        # Workers chart to render both players simultaneously.
        "opp_stats_events": [],
        "production_buildings": [],
        "bases": [],
        # Opponent mirrors — materialized from ``opp_lifetimes`` after
        # the tracker walk. Stay empty when no opp_pid was provided.
        "opp_production_buildings": [],
        "opp_bases": [],
        "unit_births": [],
        # Creep tumors my_pid planted — see the docstring. Populated
        # during the tracker walk via creep_tumors_by_uid.
        "creep_tumor_events": [],
        # unit_timeline is populated after the tracker walk below. Each
        # entry: { time, my: {UnitName: count, ...}, opp: {...} }. Only
        # non-building, non-SKIP_UNITS army units are counted.
        "unit_timeline": [],
    }
    # Per-player cumulative counters, populated during the tracker walk
    # and emitted on ``out["player_stats"]`` so the SPA's Replay Player
    # Unit Statistics table can render Units Produced / Killed / Lost /
    # Structures Killed / Workers Built without re-walking the events.
    # Keyed by pid; entries are zero-filled for both my_pid and opp_pid
    # (when present) so the SPA never has to handle missing keys.
    player_counters: Dict[int, Dict[str, int]] = {}
    counted_pids = [p for p in (my_pid, opp_pid) if p is not None]
    multiplayer = len(replay_participants(replay)) > 2

    def credited_killer(killer_pid, victim_pid):
        # A third player's kill must not be credited to the other side of
        # the selected pair. Keep the historic 1v1 fallback for old replays.
        if multiplayer or killer_pid in player_counters:
            return killer_pid
        return my_pid if victim_pid == opp_pid else opp_pid

    for _pid in counted_pids:
        player_counters[_pid] = {
            "units_produced": 0,
            "units_killed": 0,
            "units_lost": 0,
            "workers_built": 0,
            "structures_built": 0,
            "structures_killed": 0,
            "structures_lost": 0,
        }
    # Track non-building unit lifetimes for my_pid AND opp_pid by unit_id.
    # Distinct from the buildings ``lifetimes`` dict above so nothing
    # cross-contaminates the macro engine's bases/production_buildings.
    unit_lifetimes: Dict[int, Dict] = {}
    # The casualty ledger is separate from the army roster: workers are
    # deliberately excluded from unit_lifetimes, and alive-map differences
    # cannot distinguish combat from morphs or simultaneous production.
    casualty_identities: Dict[int, Dict] = {}
    casualty_deaths: Set[int] = set()
    casualty_events: List[Dict] = []
    casualty_complete = (UnitDiedEvent is not None
                         and getattr(replay, "tracker_events", None) is not None)

    def record_casualty(uid, event, killer_pid):
        if (uid in casualty_deaths or uid in hallucinated_uids
                or _is_explicit_hallucination(event)):
            return
        info = casualty_identities.get(uid)
        if not info or info["pid"] not in counted_pids:
            return
        casualty_deaths.add(uid)
        building = _casualty_building_name(info["name"])
        name = building or _canonical_unit_name(_event_name(info["name"]))
        if name == "DroneBurrowed":
            name = "Drone"
        owner_pid = info["pid"]
        enemy_pid = opp_pid if owner_pid == my_pid else my_pid
        # No attribution fallback: a self-kill or unattributed death must
        # never become an opponent kill. Tracker-only deaths of Drones and
        # Templars without a killer can represent construction / Archon merges.
        if killer_pid is None and name in {"Drone", "HighTemplar", "DarkTemplar"}:
            return
        if building:
            # Cancelling construction also fires UnitDied. Unfinished
            # structures require an explicit enemy kill; completed structures
            # can be genuinely lost to self-damage or an unattributed death.
            enemy_kill = enemy_pid is not None and killer_pid == enemy_pid
            if (building in CREEP_TUMOR_TYPES
                    or (not info.get("building_completed") and not enemy_kill)):
                return
            category, name = "buildings", building
        elif name in WORKER_NAMES:
            category = "workers"
        else:
            if (name.startswith(("Beacon", "Spray", "Reward"))
                    or _unit_timeline_name(name) is None):
                return
            category = "units"
        time = event_seconds_precise(event, replay)
        if not math.isfinite(time) or time < 0:
            return
        death = {
            "time": round(time, 3),
            "owner": "me" if owner_pid == my_pid else "opp",
            "killer": ("me" if killer_pid == my_pid else "opp")
            if killer_pid in counted_pids and killer_pid != owner_pid else None,
            "category": category,
            "name": name,
        }
        born_at = info.get("born_at")
        if isinstance(born_at, (int, float)) and 0 <= born_at <= time:
            death["bornAt"] = round(born_at, 3)
        if death["killer"] is not None:
            killer_id = getattr(event, "killing_unit_id", None)
            if killer_id is None:
                killer_id = getattr(getattr(event, "killing_unit", None), "id", None)
            killer = casualty_identities.get(killer_id)
            if killer and killer["pid"] == killer_pid:
                killer_unit = _casualty_building_name(killer["name"]) or _canonical_unit_name(killer["name"])
                if killer_unit:
                    death["killerUnit"] = killer_unit
        casualty_events.append(death)
    # Set of unit_ids whose first-completion event we've already
    # recorded. Needed because non-building units fire EITHER
    # UnitBornEvent (Gateway-trained, larva-morph) OR
    # UnitInitEvent → UnitDoneEvent (warp-in via WarpGate, Robotics
    # warp-prism rebuild) — never both — and we want to track BOTH
    # paths in unit_lifetimes / units_produced / unit_births. Without
    # the dedup set, on the rare chance sc2reader fires both for the
    # same uid we'd double-count or overwrite the born timestamp.
    # Pre-fix bug: ``unit_lifetimes`` only listened to UnitBornEvent,
    # so every Adept / Stalker / Sentry / Templar warped via WarpGate
    # was silently dropped from the unit_timeline AND from the SPA's
    # roster — visible in the bug report as "I built 9 Adepts and
    # they aren't showing up at all" (replay
    # 20260508__PReSpOnSe_VS_ZSquirtuoz.SC2Replay: 49 Adept
    # UnitInit/Done firings, 0 UnitBornEvent firings).
    completion_recorded_uids: Set[int] = set()
    hallucinated_uids: Set[int] = set()
    gl = getattr(replay, "game_length", None)
    game_end = gl.seconds if gl is not None and hasattr(gl, "seconds") else 0
    out["game_length_sec"] = game_end

    # Track building lifetimes by unit_id so morphs are followed naturally.
    lifetimes: Dict[int, Dict] = {}
    # Mirror ``lifetimes`` for the opponent — only the death events are
    # needed (so we can attribute "structures killed" to my_pid in 2-player
    # games), but we record births/morphs as well so morph chains
    # (Hatch→Lair→Hive, CC→OC→PF) resolve to the destroyed canonical
    # name. Empty dict when ``opp_pid is None``.
    opp_lifetimes: Dict[int, Dict] = {}
    # Structures that STARTED construction (UnitInitEvent), keyed by
    # uid, for both sides. A building destroyed or cancelled before its
    # UnitDoneEvent never joins lifetimes / opp_lifetimes — but the
    # build log DOES record its init event, so a death-aware Buildings
    # roster (build-log births minus production_buildings deaths) would
    # count it alive forever. Cannons / spines sniped while warping /
    # morphing are the common case. The death branch below turns these
    # into in-progress death records; completed buildings resolve via
    # lifetimes / opp_lifetimes first, so stale entries are harmless.
    started_buildings: Dict[int, Dict] = {}

    def building_record(uid, pid, info):
        born = int(info.get("born") or 0)
        died = info.get("died")
        record = {
            "unit_id": uid,
            "name": info.get("name", "?"),
            "born_time": born,
            "died_time": int(died) if died is not None else int(game_end or born),
            "destroyed": died is not None,
        }
        # Depots can change stance after completion. Resolve the original
        # construction event by unit ID and owner, never by build duration.
        init = started_buildings.get(uid)
        if (init and init["pid"] == pid
                and record["name"] in ("SupplyDepot", "SupplyDepotLowered", "ShieldBattery")):
            record["started_time"] = int(init["born"])
        return record

    # In-progress structure deaths, materialized straight into
    # production_buildings / opp_production_buildings at the end. Kept
    # OUT of bases / opp_bases: a town hall that never finished can't
    # be injected / chrono'd, so it must not widen the macro engine's
    # expectation windows.
    my_inprogress_deaths: List[Dict] = []
    opp_inprogress_deaths: List[Dict] = []
    # building_name_by_uid mirrors lifetimes for chrono target
    # naming: it captures the canonical name of EVERY building seen
    # for my_pid (including in-progress targets that have not fired
    # UnitDoneEvent yet, since chrono on a partially-built tech
    # structure is a common opener). Morphs (Lair, Hive, etc.) are
    # followed by overwriting on UnitTypeChangeEvent.
    building_name_by_uid: Dict[int, str] = {}
    # Creep tumors my_pid planted, keyed by uid so the death branch can
    # stamp died_time. Values are the same dicts appended to
    # out["creep_tumor_events"] — mutation is visible in the output.
    creep_tumors_by_uid: Dict[int, Dict] = {}

    tracker = getattr(replay, "tracker_events", None) or []
    try:
        for event in tracker:
            try:
                if isinstance(event, PlayerStatsEvent):
                    pid = getattr(event, "pid", None)
                    if pid is None:
                        player = getattr(event, "player", None)
                        pid = getattr(player, "pid", None) if player else None
                    if pid not in (my_pid, opp_pid):
                        continue
                    # Active-forces value: minerals + vespene tied up in
                    # currently-alive non-worker, non-building units. This is
                    # sc2reader's canonical "army value" — the same number SC2
                    # itself shows on the in-game Army graph and the one
                    # sc2replaystats's Army Value chart reads. Surfacing it
                    # here lets the SPA's Active Army chart bind directly to
                    # the authoritative per-tick value rather than trying to
                    # reconstruct it from unit_timeline + buildLog (a cascade
                    # that under-counts when the timeline is sparse and
                    # over-counts via cumulative build-order when the timeline
                    # is empty — the latter is what produced the late-game
                    # vertical spike to ~9 200 reported in the bug). Older
                    # sc2reader builds expose ``*_used_current_army`` instead,
                    # so we fall back to that name when the active-forces
                    # one isn't present.
                    army_minerals = getattr(
                        event, "minerals_used_active_forces",
                        getattr(event, "minerals_used_current_army", 0),
                    )
                    army_vespene = getattr(
                        event, "vespene_used_active_forces",
                        getattr(event, "vespene_used_current_army", 0),
                    )
                    army_value = int((army_minerals or 0) + (army_vespene or 0))
                    sample = {
                        "time": event_seconds(event, replay),
                        "food_used": getattr(event, "food_used", 0),
                        "food_made": getattr(event, "food_made", 0),
                        "minerals_current": getattr(event, "minerals_current", 0),
                        "vespene_current": getattr(event, "vespene_current", 0),
                        # sc2reader names this workers_active_count (food_workers
                        # does not exist on PlayerStatsEvent in 1.8.x). Keep the
                        # JSON key "food_workers" so the whole pipeline stays
                        # stable.
                        "food_workers": getattr(event, "workers_active_count", 0),
                        "minerals_collection_rate":
                            getattr(event, "minerals_collection_rate", 0),
                        "vespene_collection_rate":
                            getattr(event, "vespene_collection_rate", 0),
                        # Pre-summed by sc2reader from
                        # minerals_used_in_progress_{army,economy,technology}.
                        # Drives the "Used in progress" line on the Resources
                        # over time chart in the analyzer SPA.
                        "minerals_used_in_progress":
                            getattr(event, "minerals_used_in_progress", 0),
                        "vespene_used_in_progress":
                            getattr(event, "vespene_used_in_progress", 0),
                        # Σ minerals+gas of active (alive, non-worker)
                        # forces — the chart's primary army-value source.
                        "army_value": army_value,
                    }
                    if pid == my_pid:
                        out["stats_events"].append(sample)
                    elif pid == opp_pid:
                        out["opp_stats_events"].append(sample)
                    continue

                if isinstance(event, (UnitBornEvent, UnitInitEvent, UnitDoneEvent)):
                    pid = _get_owner_pid(event)
                    raw = _unit_type_name_at_event(event)
                    if not raw:
                        continue
                    clean = _clean_building_name(raw)
                    t = event_seconds(event, replay)
                    uid = _resolve_unit_id(event)
                    if _is_explicit_hallucination(event):
                        if uid is not None:
                            hallucinated_uids.add(uid)
                            casualty_identities.pop(uid, None)
                        continue
                    if uid in hallucinated_uids:
                        continue
                    if uid is not None and pid in counted_pids:
                        previous = casualty_identities.get(uid) or {}
                        building = _casualty_building_name(clean)
                        completed = bool(building and (
                            isinstance(event, (UnitBornEvent, UnitDoneEvent))
                            or previous.get("building_completed")))
                        casualty_identities[uid] = {
                            "pid": pid, "name": _event_name(clean),
                            "building_completed": completed,
                            "born_at": previous.get("born_at", event_seconds_precise(event, replay)),
                        }
                    timeline_name = _unit_timeline_name(clean)

                    # Track non-building, non-skip units for BOTH pids so
                    # the unit_timeline can render both armies. We accept
                    # EITHER UnitBornEvent (Gateway-trained units,
                    # larva-morph, terran trained units) OR UnitDoneEvent
                    # (warp-in completion via WarpGate — Adept, Stalker,
                    # Sentry, Zealot, Templar all use this path) as the
                    # canonical "alive" tick. Pre-fix this gate only
                    # listened to UnitBornEvent, which silently dropped
                    # every WarpGate-warped unit from the timeline (49
                    # Adepts → 0 alive on the reference replay). The
                    # completion_recorded_uids dedup ensures the rare
                    # case where sc2reader fires both events for the
                    # same uid doesn't overwrite the earlier birth
                    # timestamp or double-count units_produced.
                    is_unit_completion = (
                        isinstance(event, (UnitBornEvent, UnitDoneEvent))
                        and pid in (my_pid, opp_pid)
                        and pid is not None
                        and timeline_name is not None
                        and uid is not None
                        and uid not in completion_recorded_uids
                    )
                    if is_unit_completion:
                        completion_recorded_uids.add(uid)
                        unit_lifetimes[uid] = {
                            "pid": pid, "name": timeline_name,
                            "born": t, "died": None, "forms": [],
                        }
                        if pid in player_counters:
                            player_counters[pid]["units_produced"] += 1

                    # Creep tumors: record the plant at construction
                    # start, when the unit type still encodes the origin
                    # (CreepTumorQueen = Queen cast, CreepTumor =
                    # self-spread). Born accepted defensively alongside
                    # Init; the uid map dedups if both ever fire.
                    if (pid == my_pid
                            and clean in CREEP_TUMOR_TYPES
                            and isinstance(event, (UnitInitEvent, UnitBornEvent))
                            and uid is not None
                            and uid not in creep_tumors_by_uid):
                        tumor = {
                            "time": t,
                            "kind": ("queen" if clean == "CreepTumorQueen"
                                     else "spread"),
                            "unit_id": uid,
                            "died_time": None,
                        }
                        creep_tumors_by_uid[uid] = tumor
                        out["creep_tumor_events"].append(tumor)

                    # Remember construction STARTS for both sides so the
                    # death branch can emit a record for structures that
                    # die (or get cancelled) before completing.
                    if (isinstance(event, UnitInitEvent)
                            and pid in (my_pid, opp_pid)
                            and pid is not None
                            and clean in KNOWN_BUILDINGS
                            and uid is not None
                            and uid not in started_buildings):
                        started_buildings[uid] = {
                            "pid": pid, "name": clean, "born": t,
                        }

                    # Workers (Probe/SCV/Drone) are produced via Nexus /
                    # CommandCenter / Larva-morph and ALWAYS fire
                    # UnitBornEvent — there's no warp-in path for them,
                    # so we don't broaden this gate. Keeping the strict
                    # check avoids the edge case where a Nexus rebuild
                    # could double-count a probe via UnitDoneEvent.
                    if (pid in player_counters
                            and isinstance(event, UnitBornEvent)
                            and clean in WORKER_NAMES):
                        player_counters[pid]["workers_built"] += 1

                    # Mirror the building lifetime tracker for opp_pid so
                    # we can attribute "structures killed" to a player on
                    # UnitDiedEvent. Without this, every opp building
                    # death is silently ignored — symptom: the SPA's
                    # stats table always reads "0 structures killed".
                    if (opp_pid is not None
                            and pid == opp_pid
                            and clean in KNOWN_BUILDINGS
                            and uid is not None):
                        is_completion = (
                            isinstance(event, UnitDoneEvent)
                            or (isinstance(event, UnitBornEvent)
                                and clean in _BASE_TYPES)
                        )
                        if is_completion:
                            entry = opp_lifetimes.get(uid)
                            if entry is None:
                                opp_lifetimes[uid] = {
                                    "name": clean, "born": t, "died": None,
                                }
                            else:
                                entry["born"] = min(entry.get("born", t), t)
                                entry["name"] = clean

                    # Increment ``structures_built`` for whichever pid
                    # this is. UnitDoneEvent fires on completion for
                    # P/T; for Z, drone-morph buildings complete on
                    # UnitBornEvent. Match the same gate the my_pid
                    # branch below uses so we're consistent across sides.
                    if (pid in player_counters
                            and clean in KNOWN_BUILDINGS
                            and clean not in SKIP_BUILDINGS
                            and uid is not None):
                        is_completion = (
                            isinstance(event, UnitDoneEvent)
                            or (isinstance(event, UnitBornEvent)
                                and clean in _BASE_TYPES)
                        )
                        if is_completion:
                            player_counters[pid]["structures_built"] += 1

                    if pid != my_pid:
                        continue
                    if clean in KNOWN_BUILDINGS:
                        # Always remember the name → unit_id mapping,
                        # even on Init/Born events that precede
                        # completion. Powers chrono target lookup.
                        if uid is not None:
                            building_name_by_uid[uid] = clean
                        # For Zerg, UnitBornEvent IS completion (drone morph).
                        # For Protoss/Terran, UnitDoneEvent is completion.
                        # We accept whichever fires first as the operational
                        # timestamp.
                        is_completion = (
                            isinstance(event, UnitDoneEvent)
                            or (isinstance(event, UnitBornEvent)
                                and clean in _BASE_TYPES)
                        )
                        if is_completion and uid is not None:
                            entry = lifetimes.get(uid)
                            if entry is None:
                                lifetimes[uid] = {
                                    "name": clean, "born": t, "died": None,
                                }
                            else:
                                entry["born"] = min(entry.get("born", t), t)
                                entry["name"] = clean
                    else:
                        # ``unit_births`` powers the idle-production
                        # heuristics. We only append when we ALSO
                        # recorded the lifetime (``is_unit_completion``
                        # above) so the two stay in lock-step — that
                        # gate already handles the UnitBornEvent /
                        # UnitDoneEvent split for warp-ins and dedups
                        # via completion_recorded_uids.
                        if is_unit_completion:
                            out["unit_births"].append({
                                "name": clean, "time": t, "unit_id": uid,
                            })
                    continue

                if isinstance(event, UnitTypeChangeEvent):
                    pid = _get_owner_pid(event)
                    raw = _get_unit_type_name(event)
                    if not raw:
                        continue
                    clean = _clean_building_name(raw)
                    uid = _resolve_unit_id(event)
                    if uid in hallucinated_uids or _is_explicit_hallucination(event):
                        if uid is not None:
                            hallucinated_uids.add(uid)
                            casualty_identities.pop(uid, None)
                        continue
                    # A cocoon is still the parent investment until the
                    # completed morph appears. Stance and structure changes
                    # update the same identity; Drone -> building consumes no
                    # worker casualty.
                    identity = casualty_identities.get(uid)
                    if uid is not None and (pid in counted_pids or identity):
                        if not clean.endswith(("Cocoon", "Egg")):
                            casualty_identities[uid] = {
                                "pid": identity["pid"] if identity else pid,
                                "name": _event_name(clean),
                                "born_at": identity.get("born_at") if identity else None,
                                # Drone -> building starts construction;
                                # an existing structure's morph or movement
                                # stance preserves its completion evidence.
                                "building_completed": bool(
                                    identity and identity.get("building_completed")
                                    and _casualty_building_name(clean)),
                            }
                    # Buildings: only follow morphs for my_pid (existing
                    # behavior — the macro engine only cares about my
                    # bases / production buildings).
                    if (pid == my_pid and uid in lifetimes
                            and clean in KNOWN_BUILDINGS):
                        lifetimes[uid]["name"] = clean
                    # Mirror morph names for opp buildings so structure
                    # kill attribution lands on the destroyed canonical
                    # form (Hatch→Lair→Hive arrives as a sequence of
                    # UnitTypeChangeEvents on the same uid).
                    if (opp_pid is not None and pid == opp_pid
                            and uid in opp_lifetimes
                            and clean in KNOWN_BUILDINGS):
                        opp_lifetimes[uid]["name"] = clean
                    # Mirror name into the chrono lookup so a
                    # chrono on (e.g.) a Hatchery-becoming-Lair
                    # records under "Lair" once the morph fires.
                    if (pid == my_pid and clean in KNOWN_BUILDINGS
                            and uid is not None):
                        building_name_by_uid[uid] = clean
                    # Preserve the original form and timestamp every
                    # transition. Rewriting ``name`` relabels ALL earlier
                    # samples with the replay-end form. Null forms record
                    # cocoon intervals without counting either completed
                    # parent or target, and one uid remains one unit.
                    timeline_name = _unit_timeline_name(clean)
                    if uid in unit_lifetimes:
                        unit_lifetimes[uid]["forms"].append({
                            "time": event_seconds(event, replay),
                            "name": timeline_name,
                        })
                    # Morph-only birth: when the parent uid was never
                    # added to unit_lifetimes (because the parent's name
                    # was in SKIP_UNITS) but the morph target IS army-
                    # relevant, ADD the morphed unit as a fresh entry.
                    # Defended against:
                    #   1. uid was a building (already in ``lifetimes`` /
                    #      ``opp_lifetimes``).
                    #   2. The morphed name ends in a known building-
                    #      stance suffix — ``SporeCrawlerUprooted`` /
                    #      ``SpineCrawlerUprooted`` / ``BarracksFlying`` /
                    #      ``CommandCenterFlying`` etc. aren't in
                    #      KNOWN_BUILDINGS but they ARE the airborne
                    #      form of a building and shouldn't show up as
                    #      a unit chip.
                    #   3. uid was already counted via the
                    #      UnitBorn/UnitDone path (completion_recorded_uids).
                    # We use the TypeChange's ``second`` as the born time
                    # (the morph completion); the original parent's birth
                    # time isn't really meaningful for the morphed unit.
                    elif (uid is not None
                            and uid not in unit_lifetimes
                            and uid not in lifetimes
                            and uid not in opp_lifetimes
                            and uid not in completion_recorded_uids
                            and pid in (my_pid, opp_pid)
                            and pid is not None
                            and timeline_name is not None):
                        completion_recorded_uids.add(uid)
                        morph_t = event_seconds(event, replay)
                        unit_lifetimes[uid] = {
                            "pid": pid, "name": timeline_name, "born": morph_t,
                            "died": None, "forms": [],
                        }
                    continue

                if UnitDiedEvent is not None and isinstance(event, UnitDiedEvent):
                    uid = _resolve_unit_id(event)
                    died_t = event_seconds(event, replay)
                    # Resolve who got the kill credit. sc2reader exposes
                    # ``killing_player_id`` on UnitDiedEvent as of 1.7.x;
                    # ``killer_pid`` is the deprecated alias and a useful
                    # fallback. Both are 0 / None when the engine
                    # couldn't attribute (self-destruct, neutral, etc.).
                    killer_pid = (
                        getattr(event, "killing_player_id", None)
                        or getattr(event, "killer_pid", None)
                    )
                    if isinstance(killer_pid, int) and killer_pid == 0:
                        killer_pid = None
                    record_casualty(uid, event, killer_pid)
                    if uid in creep_tumors_by_uid:
                        creep_tumors_by_uid[uid]["died_time"] = int(died_t)
                    if uid in lifetimes:
                        lifetimes[uid]["died"] = died_t
                        # The victim is a my_pid building. Credit the
                        # opponent's "structures_killed" (or the
                        # explicit killer if known) and increment
                        # my_pid's "structures_lost".
                        if my_pid in player_counters:
                            player_counters[my_pid]["structures_lost"] += 1
                        cred = credited_killer(killer_pid, my_pid)
                        if cred in player_counters and cred != my_pid:
                            player_counters[cred]["structures_killed"] += 1
                    if uid in opp_lifetimes:
                        opp_lifetimes[uid]["died"] = died_t
                        if opp_pid in player_counters:
                            player_counters[opp_pid]["structures_lost"] += 1
                        cred = credited_killer(killer_pid, opp_pid)
                        if cred in player_counters and cred != opp_pid:
                            player_counters[cred]["structures_killed"] += 1
                    # Structure died while still under construction
                    # (never fired UnitDoneEvent, so it's in neither
                    # lifetimes dict). Record it so the Buildings
                    # roster — which counts births off the build log's
                    # init events — can subtract it. Player counters
                    # stay untouched: structures_built/lost only track
                    # completed structures.
                    if (uid not in lifetimes
                            and uid not in opp_lifetimes
                            and uid in started_buildings):
                        info = started_buildings[uid]
                        record = building_record(uid, info["pid"], {**info, "died": died_t})
                        del started_buildings[uid]
                        if info.get("pid") == my_pid:
                            my_inprogress_deaths.append(record)
                        else:
                            opp_inprogress_deaths.append(record)
                    if uid in unit_lifetimes:
                        unit_lifetimes[uid]["died"] = died_t
                        victim_pid = unit_lifetimes[uid].get("pid")
                        if victim_pid in player_counters:
                            player_counters[victim_pid]["units_lost"] += 1
                        cred = credited_killer(killer_pid, victim_pid)
                        if cred in player_counters and cred != victim_pid:
                            player_counters[cred]["units_killed"] += 1
                    continue
            except Exception:
                # Swallow per-event errors and keep walking.
                casualty_complete = False
                continue
    except Exception:
        # Iterator gave up - return whatever we collected.
        casualty_complete = False
        pass

    # Absence means unavailable, while [] means tracked with no casualties.
    # A failed tracker walk must never claim an authoritative zero count.
    if casualty_complete:
        out["casualty_events"] = sorted(casualty_events, key=lambda row: row["time"])

    # Game-event pass for ability uses (inject / chrono / MULE).
    #
    # Two layers of robustness, in order:
    #
    #   1. Classify by numeric ability_link via a build-aware lookup table.
    #      ``_macro_link_table(build)`` returns {722→chrono, 113→inject,
    #      92→mule} for builds ≤ 92440, or {723→chrono, 113→inject,
    #      92→mule} for builds ≥ 93272 (the 5.0.14+ shift). This is the
    #      authoritative path because the link integer is stable in the
    #      replay format even when sc2reader's bundled datapack labels it
    #      with a stale name.
    #
    #   2. Fall back to ability-name classification for ancient builds and
    #      for replays where the numeric link is missing — covers older
    #      WoL/HotS replays where the Inject/Chrono/MULE name surfaces
    #      directly.
    #
    # We also fold in ``CommandManagerStateEvent`` re-executions: when a
    # player queues N chronos / injects / MULEs in succession the FIRST is
    # a fresh CommandEvent and the next N-1 surface as
    # CommandManagerStateEvent(state=1) referencing the same sequence.
    # Counting only the head event under-reports macro casts by 70-80% in
    # modern (5.0.14+) replays — that's the main reason "0/N chronos"
    # appeared even after the link issue was understood.
    build = int(getattr(replay, "build", 0) or 0)
    link_table = _macro_link_table(build)
    game_events = getattr(replay, "events", None) or []
    ability_events, ability_counts, chrono_link_heads = _run_ability_pass(
        game_events, my_pid, link_table, replay)

    # Self-calibrating chrono link. When the game's data patch is newer
    # than the last hardcoded cutoff, the table can classify the wrong
    # link as chrono (or nothing at all) and the whole pass reports
    # 0/N chronos. Detect the real link structurally and re-run the
    # pass with the recalibrated table. Two triggers:
    #   * zero chronos in a Protoss game — the plain "table missed"
    #     case;
    #   * a candidate link with ≥3× the head casts of whatever the
    #     table called chrono — the sneakier "table hit a shifted
    #     neighbor" case (e.g. mass recall inheriting chrono's old
    #     slot), where a handful of misclassified casts would
    #     otherwise mask the miss.
    if _player_race(replay, my_pid) == "Protoss":
        candidate = _detect_chrono_link(
            game_events, my_pid, link_table, building_name_by_uid)
        if candidate is not None and (
            ability_counts.get("chrono", 0) == 0
            or candidate[1] >= 3 * max(1, chrono_link_heads)
        ):
            recalibrated = {
                k: v for k, v in link_table.items() if v != "chrono"
            }
            recalibrated[candidate[0]] = "chrono"
            ability_events, ability_counts, _ = _run_ability_pass(
                game_events, my_pid, recalibrated, replay)

    out["ability_events"].extend(ability_events)
    out.setdefault("ability_counts",
                   {"inject": 0, "chrono": 0, "mule": 0, "other": 0})
    for bucket, n in ability_counts.items():
        out["ability_counts"][bucket] = out["ability_counts"].get(bucket, 0) + n

    # Aggregate chrono casts by target building. Empty list on
    # non-Protoss replays (no chrono casts → nothing to bucket);
    # the SPA gates the donut on race + non-empty list.
    out["chrono_targets"] = _build_chrono_targets(
        out["ability_events"], building_name_by_uid)

    # Materialize lifetime records. Keep the historical game-end
    # ``died_time`` sentinel for compatibility, and also emit an explicit
    # ``destroyed`` bit so a complete structure wipe remains distinguishable
    # from a game where the final structure survived to that timestamp.
    for uid, info in lifetimes.items():
        record = building_record(uid, my_pid, info)
        out["production_buildings"].append(record)
        if record["name"] in _BASE_TYPES:
            out["bases"].append(record)
    out["production_buildings"].extend(my_inprogress_deaths)

    # Opponent mirror — same materialization, sourced from
    # opp_lifetimes. Without this the SPA's opponent Buildings roster
    # has no death data at all and falls back to the cumulative
    # build-order count (destroyed spines / spores / cannons never
    # drop off — the "43 Spine Crawlers" symptom).
    for uid, info in opp_lifetimes.items():
        record = building_record(uid, opp_pid, info)
        out["opp_production_buildings"].append(record)
        if record["name"] in _BASE_TYPES:
            out["opp_bases"].append(record)
    out["opp_production_buildings"].extend(opp_inprogress_deaths)

    # Sample the unit timeline at each my-stats sample time so the chart
    # x-axis aligns 1:1 with the resource curves. Each entry counts alive
    # non-building, non-SKIP_UNITS units per pid by canonical name.
    sample_times = [int(s.get("time", 0)) for s in out["stats_events"]]
    out["unit_timeline"] = _build_unit_timeline(
        unit_lifetimes, sample_times, my_pid, opp_pid, int(game_end or 0))

    # Per-player cumulative summary. The SPA's Replay Player Unit
    # Statistics table reads this directly. Keys mirror the field
    # names sc2replaystats uses for the equivalent table — the SPA
    # types (PlayerStats in MacroBreakdownPanel.types.ts) define the
    # canonical wire schema. Empty dict when no counted pids.
    out["player_stats"] = {
        str(pid): dict(stats) for pid, stats in player_counters.items()
    }

    return out


# ---------------------------------------------------------------------------
# Unit movement tracks (for the playback viewer)
# ---------------------------------------------------------------------------
# Birth, tracker position and death events contain observed positions.
# Command targets describe intent, NOT the unit's position when clicked.
# Replays do not contain a simulation of every unit's route or mining cycle;
# never mix destinations into the observation stream to invent one.

try:
    from sc2reader.events.tracker import UnitPositionsEvent as _UnitPositionsEvent
except Exception:
    _UnitPositionsEvent = None


# Map sc2reader unit-type variants to a single canonical name so the
# frontend can find one PNG per unit type instead of failing on a dozen
# variants per unit (sieged tank, burrowed roach, "MP" suffix, etc.).
_UNIT_NAME_ALIASES = {
    "GhostAlternate": "Ghost",        "GhostNova": "Ghost",
    "SiegeTank": "SiegeTank",          "SiegeTankSieged": "SiegeTank",
    "VikingFighter": "Viking",         "VikingAssault": "Viking",
    "HellionTank": "Hellbat",          "Hellion": "Hellion",
    "ThorAP": "Thor",                  "ThorAA": "Thor",
    "WidowMineBurrowed": "WidowMine",
    "LiberatorAG": "Liberator",        "Liberator": "Liberator",
    "WarpPrismPhasing": "WarpPrism",   "WarpPrism": "WarpPrism",
    "ZealotWarp": "Zealot",            "StalkerWarp": "Stalker",
    "SentryWarp": "Sentry",            "AdeptWarp": "Adept",
    "DarkTemplarWarp": "DarkTemplar",  "HighTemplarWarp": "HighTemplar",
    "ImmortalWarp": "Immortal",        "ColossusWarp": "Colossus",
    "ObserverSiegeMode": "Observer",
    "BanelingMP": "Baneling",          "BanelingBurrowed": "Baneling",
    "RoachBurrowed": "Roach",          "RoachMP": "Roach",
    "ZerglingBurrowed": "Zergling",
    "HydraliskBurrowed": "Hydralisk",
    "InfestorBurrowed": "Infestor",
    "LurkerMP": "Lurker",              "LurkerMPBurrowed": "Lurker",
    "Lurker": "Lurker",                "LurkerBurrowed": "Lurker",
    "RavagerBurrowed": "Ravager",
    "SwarmHostMP": "SwarmHost",        "SwarmHostMPBurrowed": "SwarmHost",
    "QueenBurrowed": "Queen",
    "BroodLordCocoon": "BroodLord",
    "OverseerSiegeMode": "Overseer",   "OverlordTransport": "Overlord",
    "OverlordTransportCocoon": "Overlord",
    "BroodLord": "BroodLord",
}

# Exclude UI artifacts and spell actors; spell visuals have their own layer.
# Workers are included, but only where the tracker actually observed them.
_SKIP_FOR_TRACKING = {
    "Larva", "Egg",
    # Selection beacons (army/idle/scout/...) are sc2reader artifacts,
    # not real units. Always filter them.
    "BeaconArmy", "BeaconDefend", "BeaconAttack", "BeaconHarass",
    "BeaconIdle", "BeaconAuto", "BeaconDetect", "BeaconScout",
    "BeaconRally", "BeaconCustom1", "BeaconCustom2", "BeaconCustom3",
    "BeaconCustom4",
    "Broodling", "BroodlingEscort",
    "Changeling", "ChangelingMarine", "ChangelingMarineShield",
    "ChangelingZergling", "ChangelingZealot",
    "InfestedTerran",
    "AutoTurret", "PointDefenseDrone", "Interceptor", "AdeptPhaseShift",
    "OverseerCocoon", "BanelingCocoon", "RavagerCocoon", "LurkerCocoon",
    "TransportOverlordCocoon", "BroodLordCocoon",
    "LocustMP", "LocustMPFlying",
    "Spray", "SprayProtoss", "SprayTerran", "SprayZerg",
    "BanelingNestCocoon", "GreaterSpireCocoon",
    "KD8Charge", "ForceField", "OracleStasisTrap", "DisruptorPhased",
}


_WORKER_NAMES = {"Drone", "Probe", "SCV", "MULE"}


def _playback_building_name(raw):
    name = _clean_building_name(raw or "")
    if name in KNOWN_BUILDINGS:
        return name
    for suffix in ("Uprooted", "Flying"):
        if name.endswith(suffix) and name[:-len(suffix)] in KNOWN_BUILDINGS:
            return name[:-len(suffix)]
    return None


def _trackable_unit_name(raw):
    raw = _clean_building_name(raw or "")
    if (not raw or raw.startswith(("Beacon", "Spray"))
            or raw in _SKIP_FOR_TRACKING or _playback_building_name(raw)):
        return None
    return _canonical_unit_name(raw)


def _playback_position(event):
    """Only event-local coordinates are safe; event.unit.location is final state."""
    x, y = getattr(event, "x", None), getattr(event, "y", None)
    if not isinstance(x, (float, int)) or not isinstance(y, (float, int)):
        return None
    if not math.isfinite(x) or not math.isfinite(y):
        return None
    return float(x), float(y)


def _canonical_unit_name(raw):
    """Map a raw sc2reader unit_type_name to its canonical playback name."""
    if not raw:
        return raw
    name = _clean_building_name(raw)
    return _UNIT_NAME_ALIASES.get(name, name)


def extract_unit_tracks(replay, my_pid, *, opp_pid=None):
    """Observed positions and lifetimes, with time-local unit forms.

    Commands are destinations, never observations. Shared sc2reader Units
    contain final state, so only event-local coordinates and names are safe.
    """
    units, active_index, identities = {}, {}, {}
    complete = True

    def add_position(rec, t, xy):
        if xy is not None:
            row = (t, xy[0], xy[1])
            if rec["waypoints"] and rec["waypoints"][-1][0] == t:
                rec["waypoints"][-1] = row
            else:
                rec["waypoints"].append(row)

    def start_unit(uid, identity, t, name):
        rec = {"name": name, "owner_pid": identity["pid"], "born": t,
               "died": None, "killer_pid": None, "waypoints": [], "forms": []}
        # Morph events have no location. Keep the previous observation's
        # original timestamp instead of pretending it is a new measurement.
        if identity.get("position") is not None:
            rec["waypoints"].append(identity["position"])
        units[uid] = rec
        return rec

    try:
        for ev in (getattr(replay, "tracker_events", None) or []):
            try:
                t = event_seconds_precise(ev, replay)
                if not math.isfinite(t) or t < 0:
                    complete = False
                    continue
                uid = _resolve_unit_id(ev)
                if isinstance(ev, (UnitBornEvent, UnitInitEvent)):
                    if uid is None:
                        continue
                    idx = getattr(ev, "unit_id_index", None)
                    if idx is not None:
                        active_index[idx] = uid
                    pid = getattr(ev, "control_pid", None)
                    if pid is None:
                        pid = _get_owner_pid(ev)
                    raw = _get_unit_type_name(ev)
                    xy = _playback_position(ev)
                    identity = identities.setdefault(uid, {"pid": pid, "raw": raw})
                    identity.update(pid=pid, raw=raw)
                    if xy is not None:
                        identity["position"] = (t, *xy)
                    name = _trackable_unit_name(raw)
                    if not isinstance(pid, int) or pid <= 0 or not name:
                        continue
                    rec = units.get(uid)
                    if rec is None:
                        start_unit(uid, identity, t, name)
                    else:
                        add_position(rec, t, xy)
                elif _UnitPositionsEvent is not None and isinstance(ev, _UnitPositionsEvent):
                    for unit_index, (x, y) in (getattr(ev, "positions", []) or []):
                        if not all(isinstance(v, (int, float)) and math.isfinite(v) for v in (x, y)):
                            complete = False
                            continue
                        uid = active_index.get(unit_index)
                        identity = identities.get(uid)
                        if identity is not None:
                            identity["position"] = (t, float(x), float(y))
                        rec = units.get(uid)
                        if rec is not None and rec["died"] is None:
                            add_position(rec, t, (float(x), float(y)))
                elif UnitDiedEvent is not None and isinstance(ev, UnitDiedEvent):
                    idx = getattr(ev, "unit_id_index", None)
                    if idx is not None and active_index.get(idx) == uid:
                        active_index.pop(idx, None)
                    rec = units.get(uid)
                    if rec is not None and rec["died"] is None:
                        rec["died"] = t
                        rec["killer_pid"] = (getattr(ev, "killing_player_id", None)
                                             or getattr(ev, "killer_pid", None))
                        add_position(rec, t, _playback_position(ev))
                elif isinstance(ev, UnitTypeChangeEvent):
                    identity = identities.get(uid)
                    raw = getattr(ev, "unit_type_name", None)
                    if identity is None or not raw:
                        continue
                    identity["raw"] = raw
                    rec = units.get(uid)
                    name = _trackable_unit_name(raw)
                    if _playback_building_name(raw):
                        if rec is not None and rec["died"] is None:
                            rec["died"] = t
                            rec["killer_pid"] = None
                    elif rec is not None and rec["died"] is None:
                        form = name or _clean_building_name(raw)
                        previous = rec["forms"][-1]["name"] if rec["forms"] else rec["name"]
                        if form != previous:
                            rec["forms"].append({"t": round(t, 3), "name": form})
                    elif name and isinstance(identity.get("pid"), int) and identity["pid"] > 0:
                        start_unit(uid, identity, t, name)
            except Exception:
                complete = False
    except Exception:
        complete = False

    my_units, opp_units = [], []
    for uid, rec in units.items():
        if opp_pid is not None and rec["owner_pid"] not in (my_pid, opp_pid):
            continue
        if not rec["waypoints"]:
            continue
        flat = []
        # Stationary observations prove the unit had not moved yet. Do not
        # decimate them or a later move starts retroactively at its birth.
        for t, x, y in rec["waypoints"]:
            flat.extend((round(t, 3), round(x, 3), round(y, 3)))
        out = {
            "id": uid, "name": rec["name"],
            "is_worker": rec["name"] in _WORKER_NAMES,
            "born": round(rec["born"], 3),
            "died": round(rec["died"], 3) if rec["died"] is not None else None,
            "killer_pid": rec.get("killer_pid"), "waypoints": flat,
        }
        if rec["forms"]:
            out["forms"] = rec["forms"]
        (my_units if rec["owner_pid"] == my_pid else opp_units).append(out)
    return {"my_units": my_units, "opp_units": opp_units, "complete": complete}


def extract_building_lifecycle(replay):
    """Building lifetimes and positions observed by the replay tracker.

    Landing commands can fail or be cancelled. They are never proof that a
    building moved. Initial construction, tracker snapshots and death
    coordinates are the only location sources used here.
    """
    buildings, active_index = {}, {}
    for ev in (getattr(replay, "tracker_events", None) or []):
        try:
            uid = _resolve_unit_id(ev)
            t = event_seconds_precise(ev, replay)
            if isinstance(ev, (UnitBornEvent, UnitInitEvent)):
                idx = getattr(ev, "unit_id_index", None)
                if idx is not None:
                    active_index[idx] = uid
                pid = getattr(ev, "control_pid", None)
                if pid is None:
                    pid = _get_owner_pid(ev)
                raw = _get_unit_type_name(ev)
                name = _playback_building_name(raw)
                xy = _playback_position(ev)
                if uid is None or not pid or not name or xy is None:
                    continue
                if uid not in buildings:
                    buildings[uid] = {
                        "id": uid, "pid": pid, "name": name,
                        "born": round(t, 3), "x": xy[0], "y": xy[1],
                        "moves": [], "died": None, "forms": [],
                    }
            elif _UnitPositionsEvent is not None and isinstance(ev, _UnitPositionsEvent):
                for idx, (x, y) in (getattr(ev, "positions", []) or []):
                    rec = buildings.get(active_index.get(idx))
                    if rec is not None and rec["died"] is None and all(math.isfinite(v) for v in (x, y)):
                        rec["moves"].extend((round(t, 3), float(x), float(y)))
            elif isinstance(ev, UnitTypeChangeEvent):
                rec = buildings.get(uid)
                raw = getattr(ev, "unit_type_name", None)
                if rec is not None and raw:
                    name = _clean_building_name(raw)
                    previous = rec["forms"][-1]["name"] if rec["forms"] else rec["name"]
                    if name != previous:
                        rec["forms"].append({"t": round(t, 3), "name": name})
            elif UnitDiedEvent is not None and isinstance(ev, UnitDiedEvent):
                idx = getattr(ev, "unit_id_index", None)
                if idx is not None and active_index.get(idx) == uid:
                    active_index.pop(idx, None)
                rec = buildings.get(uid)
                if rec is not None:
                    rec["died"] = round(t, 3)
                    xy = _playback_position(ev)
                    if xy is not None:
                        rec["moves"].extend((round(t, 3), *xy))
        except Exception:
            continue
    out = {}
    for rec in buildings.values():
        pid = rec.pop("pid")
        if not rec["forms"]:
            rec.pop("forms")
        out.setdefault(pid, []).append(rec)
    return out


def classify_resource_name(raw):
    """Map a neutral unit_type_name to a playback resource kind.

    The replay records every mineral patch, vespene geyser,
    destructible rock, and Xel'Naga tower as a neutral unit with an
    exact position — the terrain furniture the viewer needs to draw
    bases and place mining workers on real patches. Names vary by
    tileset (PurifierMineralField, ShakurasVespeneGeyser,
    DestructibleCityDebris…) so classification is by substring.
    """
    if not raw:
        return None
    if "MineralField" in raw:
        return "gold" if "Rich" in raw else "minerals"
    if "Geyser" in raw:
        return "gas"
    if "Destructible" in raw or "Collapsible" in raw:
        return "rocks"
    if "XelNaga" in raw and "Tower" in raw:
        return "tower"
    return None


def extract_resource_nodes(replay):
    """Neutral resource/obstacle nodes: [{kind, x, y, died}].

    ``died`` is the game-second the node left play (patch mined out,
    rocks broken, tower never) or ``None`` while it lasted the whole
    game — the viewer uses it to clear mined-out lines and opened
    rock paths at the right moment. Resolution is by ``unit_id``
    straight off the death event; no index bookkeeping needed.
    """
    nodes = {}
    tracker = getattr(replay, "tracker_events", None) or []
    for ev in tracker:
        try:
            if isinstance(ev, (UnitBornEvent, UnitInitEvent)):
                # Neutral units only — player-owned units never
                # classify, but the pid gate keeps lookalikes out.
                if getattr(ev, "control_pid", 0) or getattr(ev, "upkeep_pid", 0):
                    continue
                kind = classify_resource_name(_get_unit_type_name(ev))
                if kind is None:
                    continue
                uid = getattr(ev, "unit_id", None)
                if uid is None:
                    continue
                x = float(getattr(ev, "x", 0) or 0)
                y = float(getattr(ev, "y", 0) or 0)
                if not (x or y):
                    continue
                nodes[uid] = {"kind": kind, "x": x, "y": y, "died": None}
            elif UnitDiedEvent is not None and isinstance(ev, UnitDiedEvent):
                uid = getattr(ev, "unit_id", None)
                rec = nodes.get(uid)
                if rec is not None:
                    rec["died"] = float(event_seconds(ev, replay))
        except Exception:
            continue
    return list(nodes.values())


def build_log_lines(
    my_events: List[Dict],
    cutoff_seconds: Optional[int] = None,
    dedupe_units: bool = False,
    *,
    include_workers: bool = False,
    supply_by_frame: Optional[Dict[int, float]] = None,
    supply_output: Optional[List[Optional[float]]] = None,
) -> List[str]:
    """Format a list of events as build-order log lines.

    Each line is "[m:ss] Name". If cutoff_seconds is given, only events
    at or before that game-time are included.

    dedupe_units (default False) trims duplicate unit lines so a clean
    build-order display shows only the FIRST time each unit type appears
    (so we don't get 50 zergling lines). Buildings and upgrades are NOT
    deduplicated -- each building is a meaningful tech step.
    """
    lines: List[str] = []
    seen_units: set = set()
    for e in sorted(my_events, key=lambda x: x.get("time", 0)):
        if e.get("type") == "worker" and not include_workers:
            # Workers appear only in the separate full build log.
            continue
        t = e.get("time", 0)
        if cutoff_seconds is not None and t > cutoff_seconds:
            break
        if dedupe_units and e.get("type") == "unit":
            uname = e.get("name", "")
            if uname in seen_units:
                continue
            seen_units.add(uname)
        m = int(t // 60)
        s = int(t % 60)
        lines.append(f"[{m}:{s:02d}] {e.get('name', '?')}")
        if supply_output is not None:
            # PlayerStats is authoritative at its own frame. Used supply
            # includes reserved production which births alone cannot recover.
            supply_output.append((supply_by_frame or {}).get(e.get("frame")))
    return lines
