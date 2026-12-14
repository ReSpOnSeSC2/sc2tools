"""On-demand layout extraction. No installed desktop Agent or network needed."""

from __future__ import annotations

import importlib.util
import json
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

FIXTURES = Path(__file__).resolve().parent / "fixtures" / "replays"
SCRIPT = Path(__file__).resolve().parents[2] / "api" / "scripts" / "control_group_layout.py"
WARPGATE = "warpgate_adept_tracking.SC2Replay"
TOON = "1-S2-1-267727"


@pytest.fixture(scope="module")
def decoder():
    original = sys.path.copy()
    try:
        spec = importlib.util.spec_from_file_location("control_group_layout", SCRIPT)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        yield module
    finally:
        sys.path[:] = original


def _run(data, *args):
    process = subprocess.run([sys.executable, str(SCRIPT), *args], input=data,
                             check=True, timeout=20, capture_output=True)
    assert len(process.stdout.splitlines()) == 1
    return json.loads(process.stdout)


def test_cli_isolates_verified_human_and_never_returns_names_handles_or_tags():
    data = (FIXTURES / WARPGATE).read_bytes()
    result = _run(data, TOON, "Protoss")
    assert set(result) == {"activeSeconds", "truncated", "changes"}
    assert result["activeSeconds"] == 470 and result["truncated"] is False
    assert result["changes"][:3] == [
        {"atSec": 2.543, "slot": 3, "action": "set", "types": ["Nexus"]},
        {"atSec": 2.543, "slot": 5, "action": "set", "types": ["Nexus"]},
        {"atSec": 3.078, "slot": 0, "action": "set", "types": ["Nexus"]},
    ]
    assert all(set(row) == {"atSec", "slot", "action", "types"} for row in result["changes"])
    serialized = json.dumps(result)
    assert all(value not in serialized for value in [TOON, "ReSpOnSe", "Squirtuoz", "Overlord"])
    assert _run(data, "1-S2-1-5079063", "Z")["changes"][0]["types"] == ["Overlord"]
    assert _run(data, TOON, "Zerg") is None
    assert _run(data, "1-S2-1-99", "Protoss") is None
    assert _run((FIXTURES / "ladder_2v2_crimson_research_lab.SC2Replay").read_bytes(),
                "5-S2-1-11793152", "Terran") is None


def test_whole_game_clock_extends_past_the_fingerprint_window():
    data = (FIXTURES / "ladder_tvz_ever_dream_18min.SC2Replay").read_bytes()
    # Use the same isolated process as the archive reader. Other engine
    # tests can temporarily replace sc2reader in the Python module cache.
    result = _run(data, "2-S2-1-278321", "T")
    assert result["activeSeconds"] == 1111
    timeline = result["changes"]
    assert timeline[-1]["atSec"] > 1080
    assert timeline[0]["action"] == "stealSet"
    assert [row["atSec"] for row in timeline] == sorted(row["atSec"] for row in timeline)
    assert all(row["types"] == sorted(set(row["types"])) for row in timeline)


def test_one_archive_read_validates_both_positions_and_no_identifiers():
    data = (FIXTURES / WARPGATE).read_bytes()
    other = "1-S2-1-5079063"
    result = _run(data, "--archive", TOON, "Protoss", other, "Z")
    assert result[0]["changes"][0]["types"] == ["Nexus"]
    assert result[1]["changes"][0]["types"] == ["Overlord"]
    assert TOON not in json.dumps(result) and other not in json.dumps(result)
    assert _run(data, "--archive", TOON, "P", TOON, "P") is None
    assert _run(data, "--archive", TOON, "P", other, "T") is None


def test_bad_input_never_returns_partial_evidence(decoder, monkeypatch):
    assert _run(b"corrupt", TOON, "Protoss") is None
    assert _run(b"", TOON, "Protoss") is None
    assert _run(b"corrupt") is None
    visited = []
    monkeypatch.setattr(decoder, "sc2reader", SimpleNamespace(load_replay=lambda *a, **k: visited.append(True)))
    assert decoder.decode(bytes(decoder.MAX_BYTES + 1), TOON, "Protoss") is None
    assert decoder.decode(b"invalid", TOON, "Random") is None
    assert decoder.decode(b"invalid", "DisplayName", "Protoss") is None
    assert not visited


def test_rejects_resumed_ai_observer_or_ambiguous_perspectives(decoder, monkeypatch):
    def player(pid, handle):
        return SimpleNamespace(pid=pid, toon_handle=handle, play_race="Protoss",
                               is_observer=False, is_referee=False, is_human=True)

    replay = SimpleNamespace(players=[player(1, TOON), player(2, "2-S2-1-1")],
                             real_type="1v1", resume_from_replay=False)
    monkeypatch.setattr(decoder, "sc2reader", SimpleNamespace(load_replay=lambda *a, **k: replay))
    monkeypatch.setattr(decoder, "extract_layout", lambda game, pid: pid)
    assert decoder.decode(b"x", TOON, "P") == 1
    for target, attr, value in [
        (replay, "resume_from_replay", True), (replay.players[0], "is_referee", True),
        (replay.players[1], "is_human", False), (replay.players[1], "is_observer", True),
        (replay.players[1], "toon_handle", TOON), (replay.players[1], "pid", 1),
    ]:
        with monkeypatch.context() as context:
            context.setattr(target, attr, value)
            assert decoder.decode(b"x", TOON, "P") is None


class SelectionEvent(SimpleNamespace):
    pass


class ControlGroupEvent(SimpleNamespace):
    pass


def _unit(tag, name, died=None):
    return SimpleNamespace(id=tag, died_at=died, type_history={0: SimpleNamespace(name=name)})


def _select(sec, *units, slot=10, mode="ZeroIndices", mask=()):
    return SelectionEvent(frame=sec * 16, player=SimpleNamespace(pid=1), control_group=slot,
                          new_unit_ids=[unit.id for unit in units], new_units=units, mask_type=mode, mask_data=mask)


def _group(sec, slot, action=0, mode="None", mask=()):
    return ControlGroupEvent(frame=sec * 16, player=SimpleNamespace(pid=1), control_group=slot,
                             update_type=action, mask_type=mode, mask_data=mask)


def _extract(decoder, events):
    replay = SimpleNamespace(length=SimpleNamespace(seconds=1200), frames=16 * 1200, events=events)
    return decoder.extract_layout(replay, 1)


def _rows(decoder, events):
    return [(r["atSec"], r["slot"], r["action"], r["types"])
            for r in _extract(decoder, events)["changes"]]


def test_repeats_recalls_and_same_type_reinforcements_do_not_change_layout(decoder):
    a, b, c = _unit(10, "Marine"), _unit(11, "Marine"), _unit(12, "Medivac")
    assert _extract(decoder, [_select(0, a), _group(1, 1, 2)]) is None
    events = [_select(0, a), _group(1, 1), _group(2, 1), _group(3, 1, 2),
              _select(4, b), _group(5, 1, 1), _select(6, c), _group(7, 1, 1),
              _group(8, 1), _group(9, 1, 3), _group(10, 1, 3), _group(1201, 5)]
    assert _rows(decoder, events) == [
        (1, 1, "set", ["Marine"]), (7, 1, "add", ["Marine", "Medivac"]),
        (8, 1, "set", ["Medivac"]), (9, 1, "clear", []),
    ]


def test_steals_change_only_affected_groups_and_replay_restore_is_ignored(decoder):
    a, b, c = _unit(10, "Nexus"), _unit(11, "Probe"), _unit(12, "Zealot")
    events = [_select(0, a, b), _group(1, 3), _select(2, a), _group(3, 0),
              _select(4, c), _group(5, 2), _group(5, 4), _select(6, a), _group(7, 2, 5),
              _group(7, 0, 3), _group(7, 3, 2), _select(7, mode="OneIndices", mask=[0]),
              _group(7, 3), _select(7, a), _group(8, 2, 4)]
    assert _rows(decoder, events)[4:] == [
        (7, 2, "stealAdd", ["Nexus", "Zealot"]), (7, 0, "removed", []),
        (7, 3, "removed", ["Probe"]), (8, 2, "stealSet", ["Nexus"]),
    ]


def test_changed_source_appears_even_if_steal_destination_has_the_same_type(decoder):
    a, b = _unit(10, "Marine"), _unit(11, "Marine")
    events = [_select(0, a), _group(1, 1), _select(2, b), _group(3, 2), _group(4, 1, 4)]
    assert _rows(decoder, events)[2:] == [(4, 2, "removed", [])]


def test_unknown_types_bad_masks_and_overfull_groups_break_instead_of_faking_empty(decoder):
    units = [_unit(i + 1, f"Type{i}") for i in range(9)]
    unknown = _unit(20, None)
    events = [_select(0, *units[:8]), _group(1, 3), _select(2, units[8]), _group(3, 3, 1),
              _select(4, units[1]), _group(5, 3), _select(6, unknown), _group(7, 3),
              _group(8, 3, 3), _select(9, units[1]), _group(10, 3),
              _select(11, slot=3, mode="OneIndices", mask=[99]), _group(12, 3)]
    assert _rows(decoder, events) == [
        (1, 3, "set", [f"Type{i}" for i in range(8)]), (3, 3, "unknown", []),
        (5, 3, "set", ["Type1"]), (7, 3, "unknown", []), (8, 3, "clear", []),
        (10, 3, "set", ["Type1"]), (11, 3, "unknown", []), (12, 3, "set", ["Type1"]),
    ]


def test_frames_resolve_live_types_and_late_recall_feeds_the_next_assignment(decoder):
    building, marine = _unit(10, "CommandCenter"), _unit(11, "Marine", died=610 * 16)
    building.type_history[605 * 16] = SimpleNamespace(name="OrbitalCommand")
    events = [_select(0, building, marine), _group(1, 4), _select(2), _group(601, 4, 2),
              _group(620, 4), _select(630), _group(640, 4)]
    assert _rows(decoder, events) == [
        (1, 4, "set", ["CommandCenter", "Marine"]),
        (620, 4, "set", ["OrbitalCommand"]), (640, 4, "set", []),
    ]


def test_cap_requires_an_actual_omitted_change_and_preserves_prefix(decoder):
    units = [_unit(10, "Nexus"), _unit(11, "Probe")]
    events = []
    for i in range(96):
        events.extend([_select(i, units[i % 2]), _group(i, 0)])
    result = _extract(decoder, [*events, _group(99, 0)])
    assert len(result["changes"]) == 96 and result["truncated"] is False
    bounded = _extract(decoder, [*events, _group(100, 0, 3)])
    assert bounded == {**result, "truncated": True}
    for i in range(96, 513):
        events.extend([_select(i, units[i % 2]), _group(i, 0)])
    replay = SimpleNamespace(length=SimpleNamespace(seconds=1200), frames=16 * 1200, events=events)
    full = decoder.extract_layout(replay, 1, archive=True)
    assert full["truncated"] is True and len(full["changes"]) == 512
    assert full["changes"][:96] == result["changes"]
    replay.events = []
    assert decoder.extract_layout(replay, 1, archive=True)["changes"] == []
