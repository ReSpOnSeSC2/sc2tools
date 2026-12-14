"""Read one archived replay from stdin and emit only the requested player's layout.

This optional analysis uses the Agent's replay decoder without running a normal
upload or changing the fingerprint scoring window. A null response means the
layout could not be verified or there were no observable assignment changes.
"""

from __future__ import annotations

import io
import json
import os
import re
import sys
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
_RACES = {"t": "terran", "p": "protoss", "z": "zerg"}


class _Layout(_Membership):
    """Track assigned type sets, without retaining unit IDs in the result."""

    def __init__(self, replay: Any, archive: bool = False):
        super().__init__(replay)
        self.limit = ARCHIVE_CHANGES if archive else MAX_CHANGES
        # A known empty group differs from an unknown group after a bad delta.
        self.types: list[tuple[str, ...] | None] = [()] * 10
        self.changes: list[dict] = []
        self.truncated = False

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


def extract_layout(replay: Any, pid: int, *, archive: bool = False) -> dict | None:
    """Use the complete replay clock. Only a changed assignment creates a row."""
    fps, seconds = _clock(replay, replay.length.seconds, whole_game=True)
    tracker = _Layout(replay, archive)
    hidden = steal_housekeeping_event_ids(replay.events, opponent_pid=pid)
    for event in replay.events:
        if id(event) in hidden or event_pid(event) != pid:
            continue
        sec = event_seconds(event, fps)
        if sec is None or not 0 <= sec <= seconds:
            continue
        raw = getattr(event, "frame", None)
        tracker.apply(event, sec, float(raw) if raw is not None else sec * fps)
        if tracker.truncated:
            break
    if not tracker.changes and not archive:
        return None
    return {"activeSeconds": seconds, "truncated": tracker.truncated, "changes": tracker.changes}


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
    return [extract_layout(replay, pid, archive=True) for pid in pids]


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
