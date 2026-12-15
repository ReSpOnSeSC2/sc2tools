"""Read one archived replay from stdin and emit only the requested player's layout.

This optional analysis uses the Agent's replay decoder without running a normal
upload or changing the fingerprint scoring window. A null response means the
layout could not be verified or there were no observable assignment changes.
"""

from __future__ import annotations

import copy
import io
import json
import os
import re
import sys
from collections import deque
from contextlib import redirect_stdout
from pathlib import Path
from typing import Any

import sc2reader

# Docker copies the two pure signature modules alongside the analyzer. A
# checkout has both packages under apps/ and needs no desktop dependencies.
_APPS = Path(__file__).resolve().parents[2]
sys.path.insert(0, os.environ.get("SC2_PY_ANALYZER_DIR") or str(_APPS / "replay-engine"))
if (_APPS / "agent" / "sc2tools_agent").is_dir():
    sys.path.insert(0, str(_APPS / "agent"))

from sc2tools_agent.group_signature import _Membership, _MAX_TYPES, steal_housekeeping_event_ids
from sc2tools_agent.play_signature import _clock, _slot, control_group_action, event_pid, event_seconds

MAX_BYTES = 2 * 1024 * 1024
MAX_CHANGES = 96
ARCHIVE_CHANGES = 512
MAX_SHARED_GROUPS = 32
OPENING_LIMIT = 80
OPENING_FPS = 22.4
OPENING_LAST_FRAME = 1344
CAMERA_PAIR_BINS = 36
_GROUP_CODES = {"recall": 0, "set": 10, "add": 20, "stealSet": 30, "stealAdd": 40}
_RACES = {"t": "terran", "p": "protoss", "z": "zerg"}
_HOTKEY_PRESETS = {
    "<custom>": "custom", "0_Default": "default",
    "2_GridLeftSide": "gridLeft", "5_enUSDefault": "usDefault",
}


class _StartupComplete(Exception):
    """Stop the private game-event reader after frame zero."""


def _hotkey_presets(replay: Any) -> dict[int, str]:
    """Resolve the recorded preset category by player ID. Bindings are not in this event."""
    try:
        players = list(replay.players)
        participants = players + list(getattr(replay, "observers", ()))
        users = {}
        for player in players:
            uid, pid = getattr(player, "uid", None), getattr(player, "pid", None)
            if (type(uid) is int and 0 <= uid <= 15 and type(pid) is int and 1 <= pid <= 16
                    and sum(getattr(person, "uid", None) == uid for person in participants) == 1
                    and sum(getattr(person, "pid", None) == pid for person in players) == 1):
                users[uid] = pid
        if not users:
            return {}

        # sc2reader drops hotkey_profile when constructing UserOptionsEvent.
        # Use the replay's versioned parsers without changing its shared reader.
        reader = copy.copy(replay._get_reader("replay.game.events"))
        observed: dict[int, str | None] = {}
        count = 0

        def startup(frame: int, uid: int, data: Any) -> None:
            nonlocal count
            count += 1
            if type(frame) is not int or frame < 0 or count > 64:
                raise ValueError("Invalid replay startup")
            if frame > 0:
                raise _StartupComplete()

        def options(frame: int, uid: int, data: Any) -> None:
            startup(frame, uid, data)
            if type(uid) is not int or uid not in users:
                return
            value = data.get("hotkey_profile") if isinstance(data, dict) else None
            preset = _HOTKEY_PRESETS.get(value) if isinstance(value, str) else None
            # A later valid record cannot repair an ambiguous startup.
            observed[uid] = preset if observed.get(uid, preset) == preset else None

        reader.EVENT_DISPATCH = {
            code: (options if getattr(parser, "__name__", "") == "user_options_event" else startup, parser)
            for code, (_, parser) in reader.EVENT_DISPATCH.items()
        }
        if not any(factory is options for factory, _ in reader.EVENT_DISPATCH.values()):
            return {}
        context = copy.copy(replay)
        context.opt = {**replay.opt, "debug": False}
        try:
            reader(replay.archive.read_file("replay.game.events"), context)
        except _StartupComplete:
            pass
        return {users[uid]: preset for uid, preset in observed.items() if preset is not None}
    except Exception:
        # This optional metadata must never discard an otherwise usable layout.
        return {}


def _opening_code(event: Any) -> int | None:
    """Encode logical replay events only. Codes 50–57 are reserved for camera saves."""
    name = type(event).__name__.lower()
    if "controlgroup" in name:
        slot = _slot(event)
        base = _GROUP_CODES.get(control_group_action(event))
        return base + slot if base is not None and slot is not None else None
    if name == "selectionevent" and getattr(event, "control_group", None) == 10:
        return 58
    if name == "cameraevent":
        return 63
    if name == "commandmanagerstateevent":
        return 62
    if name.startswith("updatetarget"):
        return 64
    if name.endswith("commandevent"):
        flags = getattr(event, "flag", None)
        if isinstance(flags, dict) and flags.get("queued"):
            return 65
        return {"TargetPoint": 59, "TargetUnit": 60}.get(getattr(event, "ability_type", None), 61)
    return None


def _append_opening(opening: list[list[int]], event: Any, frame: int) -> None:
    code = _opening_code(event)
    if code is None:
        return
    # Keep one event per continuous camera movement, at most two per
    # other repeated input. The replay event stream preserves same-frame order.
    if opening and code == opening[-1][1] and (code == 63 or len(opening) > 1 and code == opening[-2][1]):
        return
    opening.append([frame, code])


def _record_camera(recent: deque[tuple[int, int]], pairs: list[int], frame: int) -> None:
    """Count all earlier camera observations within 35 normalized frames, including ties."""
    while recent and frame - recent[0][0] >= CAMERA_PAIR_BINS:
        recent.popleft()
    for prior, count in recent:
        pairs[frame - prior] += count
    # One counter per occupied frame, even in a burst of simultaneous events.
    repeats = recent.pop()[1] if recent and recent[-1][0] == frame else 0
    recent.append((frame, repeats + 1))


class _Layout(_Membership):
    """Track assigned type sets, without retaining unit IDs in the result."""

    def __init__(self, replay: Any, archive: bool = False):
        super().__init__(replay)
        self.limit = ARCHIVE_CHANGES if archive else MAX_CHANGES
        self.archive = archive
        self.shared_groups: dict[tuple[str, int], float] = {}
        self.pairs: list[tuple[str, int]] = []
        # A known empty group differs from an unknown group after a bad delta.
        self.types: list[tuple[str, ...] | None] = [()] * 10
        self.changes: list[dict] = []
        self.truncated = False

    def _record_shared(self, sec: float, frame: float) -> None:
        """Sample exact simultaneous slot sets, never unions of pairwise observations."""
        if len(self.shared_groups) == MAX_SHARED_GROUPS and not self.pairs:
            return
        # A clear or replacement can also leave a smaller combination behind.
        # Check the final buffers once per operation, including all steal removals.
        masks: dict[int, int] = {}
        for slot in range(10):
            buffer = self.buffers[slot]
            if buffer is None:
                # An unknown group could contain any of these units.
                return
            for tag in buffer:
                masks[tag] = masks.get(tag, 0) | (1 << slot)
        shared = [tag for tag, mask in masks.items() if mask.bit_count() >= 2]
        for tag in self._living(shared, frame):
            mask = masks[tag]
            name = self._unit_name(tag, frame)
            if not name or (name, mask) in self.shared_groups:
                continue
            pair = mask.bit_count() == 2
            if len(self.shared_groups) == MAX_SHARED_GROUPS:
                if not self.pairs:
                    return
                if pair:
                    continue
                # Keep the earliest observations, preferring 3+ slots over pairs.
                del self.shared_groups[self.pairs.pop()]
            self.shared_groups[name, mask] = round(sec, 3)
            if pair:
                self.pairs.append((name, mask))

    def _observe(self, slot: int, action: str, sec: float, frame: float) -> None:
        # Reuse the selection buffers and steal handling, but replace the
        # Agent's opening/assignment counts with actual changes over time.
        if action == "recall" or self.truncated:
            return
        composition = self._composition(self.buffers[slot], frame)
        names = None
        if composition is not None and len(composition[0]) <= _MAX_TYPES:
            names = tuple(sorted(composition[0]))
        if names == self.types[slot]:
            return
        if len(self.changes) == self.limit:
            self.truncated = True
            return
        self.types[slot] = names
        self.changes.append({
            "atSec": round(sec, 3), "slot": slot,
            "action": action if names is not None else "unknown", "types": list(names or ()),
        })

    def apply(self, event: Any, sec: float, frame: float) -> None:
        action, slot = control_group_action(event), _slot(event)
        # The decoder replaces affected lists rather than mutating them.
        previous = self.buffers.copy() if action in ("stealSet", "stealAdd") else None
        super().consume(event, sec=sec, frame=frame, action=action, slot=slot)
        if slot is None:
            return
        # A different unit of the same type can replace the original without
        # changing the type timeline. Track identities independently of that cap.
        if self.archive and action is not None and action != "recall":
            self._record_shared(sec, frame)
        if previous is not None:
            # Record the destination first, then any other groups actually
            # changed by removing those units, all at the same timestamp.
            for other in range(10):
                if other != slot and previous[other] != self.buffers[other]:
                    self._observe(other, "removed", sec, frame)
        elif action == "clear":
            self._observe(slot, action, sec, frame)
        elif action is None:
            # The shared decoder invalidates all buffers on an unsupported
            # group update and one buffer on a malformed selection mask.
            # Never carry a known assignment beyond that gap in evidence.
            for other, types in enumerate(self.types):
                if types and self.buffers[other] is None:
                    self._observe(other, "unknown", sec, frame)


def extract_layout(replay: Any, pid: int, *, archive: bool = False,
                   presets: dict[int, str] | None = None) -> dict | None:
    """Use the complete replay clock. Only a changed assignment creates a row."""
    fps, seconds = _clock(replay, replay.length.seconds, whole_game=True)
    tracker = _Layout(replay, archive)
    opening: list[list[int]] = []
    recent: deque[tuple[int, int]] = deque(maxlen=CAMERA_PAIR_BINS)
    camera_pairs = [0] * CAMERA_PAIR_BINS
    hidden = steal_housekeeping_event_ids(replay.events, opponent_pid=pid)
    for event in replay.events:
        if id(event) in hidden or event_pid(event) != pid:
            continue
        sec = event_seconds(event, fps)
        if sec is None or not 0 <= sec <= seconds:
            continue
        raw = getattr(event, "frame", None)
        frame = float(raw) if raw is not None else sec * fps
        if archive and raw is not None and frame <= 600 * fps:
            normalized = round(frame * OPENING_FPS / fps)
            if type(event).__name__.lower() == "cameraevent":
                _record_camera(recent, camera_pairs, normalized)
            if normalized <= OPENING_LAST_FRAME and len(opening) < OPENING_LIMIT:
                _append_opening(opening, event, normalized)
        tracker.apply(event, sec, frame)
        if tracker.truncated and not archive:
            break
    if not tracker.changes and not archive:
        return None
    result = {"activeSeconds": seconds, "truncated": tracker.truncated, "changes": tracker.changes}
    if archive and tracker.changes:
        preset = (presets if presets is not None else _hotkey_presets(replay)).get(pid)
        if type(pid) is int and preset in _HOTKEY_PRESETS.values():
            result["hotkeyPreset"] = preset
        result["sharedGroups"] = [
            {"type": name, "slots": [slot for slot in range(10) if mask & (1 << slot)], "atSec": at}
            for (name, mask), at in tracker.shared_groups.items()
        ]
    if opening:
        result["opening"] = opening
    if any(camera_pairs):
        result["cameraPairs"] = camera_pairs
    return result


def _verified(data: bytes, requests: list[tuple[str, str]]) -> tuple | None:
    if not 0 < len(data) <= MAX_BYTES or len({p[0] for p in requests}) != len(requests):
        return None
    if any(_RACES.get(race.lower(), race.lower()) not in _RACES.values()
           or not re.fullmatch(r"\d+-S2-\d+-\d+", toon) for toon, race in requests):
        return None
    replay = sc2reader.load_replay(io.BytesIO(data), load_level=4)
    players = replay.players
    if (replay.resume_from_replay or replay.real_type != "1v1" or len(players) != 2
            or not all(p.is_human and not p.is_observer and not p.is_referee for p in players)
            or players[0].pid == players[1].pid):
        return None
    pids = []
    for toon, race in requests:
        matches = [p for p in players if p.toon_handle == toon]
        if len(matches) != 1 or matches[0].play_race.lower() != _RACES.get(race.lower(), race.lower()):
            return None
        pids.append(matches[0].pid)
    return replay, pids


def decode(data: bytes, toon: str, race: str) -> dict | None:
    verified = _verified(data, [(toon, race)])
    return extract_layout(verified[0], verified[1][0]) if verified else None


def decode_archive(data: bytes, *args: str) -> list | None:
    """Decode both requested sides with one parse. Never emit identity fields."""
    if len(args) not in (2, 4):
        return None
    verified = _verified(data, list(zip(args[::2], args[1::2])))
    if not verified:
        return None
    replay, pids = verified
    presets = _hotkey_presets(replay)
    return [extract_layout(replay, pid, archive=True, presets=presets) for pid in pids]


if __name__ == "__main__":
    try:
        with redirect_stdout(None):
            raw = sys.stdin.buffer.read(MAX_BYTES + 1)
            result = decode_archive(raw, *sys.argv[2:]) if sys.argv[1:2] == ["--archive"] else decode(raw, *sys.argv[1:])
    except Exception:
        # A corrupt archive or unsupported replay is not evidence. Keep
        # parser diagnostics and replay metadata off the JSON output stream.
        result = None
    print(json.dumps(result, separators=(",", ":"), allow_nan=False))
