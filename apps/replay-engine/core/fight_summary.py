"""Compact, perspective-relative combat observations from the replay tracker."""

from collections import Counter, defaultdict
from dataclasses import dataclass, field

from .event_extractor import _canonical_unit_name, _is_explicit_hallucination
from .timebase import event_seconds_precise

# Mineral + gas investment from the Round 3 fight study. Full morph costs
# include the precursor. Use the same investment scale in the offline fit.
ARMY_VALUE = {
    "Marine": 50, "Marauder": 125, "Reaper": 100, "Ghost": 275,
    "Hellion": 100, "Hellbat": 100, "WidowMine": 100, "Cyclone": 175,
    "SiegeTank": 275, "Thor": 500, "VikingFighter": 225, "Medivac": 200,
    "Liberator": 275, "Banshee": 250, "Raven": 250, "Battlecruiser": 700,
    "Zealot": 100, "Stalker": 175, "Sentry": 150, "Adept": 125,
    "HighTemplar": 200, "DarkTemplar": 250, "Archon": 400,
    "Immortal": 375, "Colossus": 500, "Disruptor": 300, "Phoenix": 250,
    "VoidRay": 400, "Oracle": 300, "Tempest": 425, "Carrier": 600,
    "Mothership": 800, "Zergling": 25, "Baneling": 75, "Roach": 100,
    "Ravager": 200, "Hydralisk": 150, "LurkerMP": 300, "Mutalisk": 200,
    "Corruptor": 250, "BroodLord": 550, "Infestor": 250, "SwarmHostMP": 175,
    "Viper": 300, "Ultralisk": 475, "Queen": 150,
}
_FORMS = {
    "Viking": "VikingFighter", "VikingAssault": "VikingFighter",
    "Lurker": "LurkerMP", "SwarmHost": "SwarmHostMP",
    "DisruptorPhased": "Disruptor", "HellionTank": "Hellbat",
}
_TOWN_HALLS = frozenset(("Nexus", "Hatchery", "Lair", "Hive", "CommandCenter",
                         "OrbitalCommand", "PlanetaryFortress"))
_WORKERS = frozenset(("SCV", "Drone", "Probe"))
_ARMY_LIMIT = 20
_MOMENT_LIMIT = 20


def _name(raw):
    if raw == "BroodLordCocoon":
        return raw
    name = _canonical_unit_name(raw or "") or ""
    if name.endswith("Burrowed"):
        name = name.removesuffix("Burrowed")
    return _FORMS.get(name, name)


def _position(event):
    x, y = getattr(event, "x", None), getattr(event, "y", None)
    return (x, y) if isinstance(x, (int, float)) and isinstance(y, (int, float)) else None


@dataclass
class _Unit:
    owner: int
    name: str
    ready: bool
    position: tuple | None

    @property
    def value(self):
        return ARMY_VALUE.get(self.name, 0) if self.ready else 0


@dataclass
class _Fight:
    start: float
    last: float
    sides: list
    bases: tuple
    losses: list = field(default_factory=lambda: [0, 0])
    positions: list = field(default_factory=list)

    def record(self, time, side, value, position):
        self.last = time
        self.losses[side] += value
        if position is not None:
            self.positions.append(position)

    def output(self):
        # Sum casualties relative to the starting army. Reinforcements and
        # morphs can increase losses above that value within a long fight.
        shares = [min(1, lost / side["value"]) if side["value"] else int(lost > 0)
                  for side, lost in zip(self.sides, self.losses)]
        decisive = max(shares) >= 0.5 and abs(shares[0] - shares[1]) >= 0.2
        in_base = False
        if self.positions:
            x, y = (sum(axis) / len(axis) for axis in zip(*self.positions))
            in_base = any((x - bx) ** 2 + (y - by) ** 2 < 16 ** 2 for bx, by in self.bases)
        for side, loss, share in zip(self.sides, self.losses, shares):
            side.update(valueLost=loss, lossShare=round(share, 3))
        return {"start": round(self.start, 3), "length": round(self.last - self.start, 3),
                "sides": self.sides, "inBase": in_base, "decisive": decisive}


def _largest_moments(kills):
    moments = []
    for (_, unit, side), times in kills.items():
        # Keep the strongest three-second window for each individual killer.
        left = 0
        best = (0, 0, 0)
        for right, end in enumerate(times):
            while end - times[left] > 3:
                left += 1
            count = right - left + 1
            if count > best[0]:
                best = count, left, right
        count, first, last = best
        if count >= 5:
            moments.append({"time": round(times[first], 3), "end": round(times[last], 3),
                            "unit": unit, "kills": count, "side": side})
    moments.sort(key=lambda row: (-row["kills"], row["time"], row["unit"]))
    return moments[:_MOMENT_LIMIT]


def summarize_fights(replay, my_pid, opponent_pid):
    """Return None when the selected perspective is not a tracked 1v1."""
    players = getattr(replay, "players", ())
    tracker = getattr(replay, "tracker_events", None)
    if (not tracker or len(players) != 2 or not my_pid or not opponent_pid
            or {player.pid for player in players} != {my_pid, opponent_pid}
            or getattr(players[0], "team", None) is not None
            and players[0].team is getattr(players[1], "team", None)):
        return None

    indexes = {my_pid: 0, opponent_pid: 1}
    units, latest_units, halls = {}, {}, {}
    armies, upgrades = [Counter(), Counter()], [set(), set()]
    kills = defaultdict(list)
    fights = []
    fight = None

    def update(uid, before, after):
        if before and before.value:
            army = armies[indexes[before.owner]]
            army[before.name] -= 1
            if not army[before.name]:
                del army[before.name]
        if after is None:
            units.pop(uid, None)
            halls.pop(uid, None)
            return
        units[uid] = latest_units[uid] = after
        if after.value:
            armies[indexes[after.owner]][after.name] += 1
        if after.ready and after.position is not None and after.name in _TOWN_HALLS:
            halls[uid] = after.position
        else:
            halls.pop(uid, None)

    for event in tracker:
        kind = event.name
        uid = getattr(event, "unit_id", None)
        before = units.get(uid)
        if kind in ("UnitBornEvent", "UnitInitEvent") and uid is not None:
            owner = getattr(event, "control_pid", None)
            if owner in indexes and not before and not _is_explicit_hallucination(event):
                update(uid, None, _Unit(owner, _name(event.unit_type_name),
                                        kind == "UnitBornEvent", _position(event)))
        elif kind == "UnitDoneEvent" and before and not before.ready:
            update(uid, before, _Unit(before.owner, before.name, True, before.position))
        elif kind == "UnitTypeChangeEvent" and before:
            update(uid, before, _Unit(before.owner, _name(event.unit_type_name),
                                      before.ready, before.position))
        elif kind == "UpgradeCompleteEvent":
            owner = getattr(event, "pid", None)
            name = getattr(event, "upgrade_type_name", None)
            if (owner in indexes and name and len(name) <= 64 and name.isascii()
                    and name.isalnum() and getattr(event, "frame", 0) > 0):
                upgrades[indexes[owner]].add(name)
        elif kind == "UnitDiedEvent" and before:
            killer = getattr(event, "killing_player_id", None)
            if killer in indexes and killer != before.owner:
                time = event_seconds_precise(event, replay)
                if before.value:
                    if fight is None or time - fight.last > 10:
                        if fight is not None:
                            fights.append(fight.output())
                        sides = [{"army": dict(sorted(army.items())),
                                  "value": sum(ARMY_VALUE[name] * n for name, n in army.items()),
                                  "upgrades": sorted(ups)[:64]} for army, ups in zip(armies, upgrades)]
                        fight = _Fight(time, time, sides, tuple(halls.values()))
                    fight.record(time, indexes[before.owner], before.value, _position(event))
                if before.value or before.name in _WORKERS:
                    killer_id = getattr(event, "killing_unit_id", None)
                    source = latest_units.get(killer_id)
                    if (source and source.owner == killer and source.name
                            and len(source.name) <= 64 and source.name.isascii()
                            and source.name.isalnum() and source.name[0].isalpha()):
                        kills[killer_id, source.name, ("me", "opp")[indexes[killer]]].append(time)
            update(uid, before, None)

    if fight is not None:
        fights.append(fight.output())
    fights.sort(key=lambda row: (-sum(side["valueLost"] for side in row["sides"]), row["start"]))
    return {"fights": fights[:_ARMY_LIMIT], "moments": _largest_moments(kills)}
