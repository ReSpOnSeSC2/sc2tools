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
    assert result[0]["sharedGroups"][:2] == [
        {"type": "Nexus", "slots": [3, 5], "atSec": 2.543},
        {"type": "Nexus", "slots": [0, 3, 5], "atSec": 3.078},
    ]
    assert result[1]["sharedGroups"] == []
    assert result[0]["opening"][:6] == [[4, 63], [5, 58], [5, 61], [7, 62], [18, 58], [20, 60]]
    assert result[1]["opening"][:6] == [[7, 63], [14, 58], [16, 58], [17, 61], [20, 58], [21, 60]]
    for side in result:
        assert side["hotkeyPreset"] == "custom"
        assert "<custom>" not in json.dumps(side)
        assert all(set(group) == {"type", "slots", "atSec"} for group in side["sharedGroups"])
        assert len(side["cameraPairs"]) == 36
        assert all(type(n) is int and n >= 0 for n in side["cameraPairs"])
        assert sum(side["cameraPairs"]) > 0
        opening = side["opening"]
        assert len(opening) == 80
        assert all(type(t) is int and type(c) is int and 0 <= t <= 1344 and (0 <= c < 50 or 58 <= c <= 65)
                   for t, c in opening)
        assert [t for t, _ in opening] == sorted(t for t, _ in opening)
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


def _extract(decoder, events, *, archive=False):
    replay = SimpleNamespace(length=SimpleNamespace(seconds=1200), frames=16 * 1200, events=events)
    return decoder.extract_layout(replay, 1, archive=archive)


def _rows(decoder, events):
    return [(r["atSec"], r["slot"], r["action"], r["types"])
            for r in _extract(decoder, events)["changes"]]


def _options_replay(records):
    def user_options_event():
        pass

    class Reader:
        EVENT_DISPATCH = {7: (None, user_options_event), 12: (None, None)}

        def __call__(self, stream, context):
            for code, frame, uid, data in stream:
                visited.append((code, frame, context.opt["debug"]))
                self.EVENT_DISPATCH[code][0](frame, uid, data)

    visited = []
    reader = Reader()
    events = [_select(0, _unit(12, "Nexus")), _group(1, 3),
              _select(2, _unit(13, "Probe")), _group(3, 5)]
    for event in events[2:]:
        event.player.pid = 2
    return SimpleNamespace(
        players=[SimpleNamespace(pid=1, uid=5), SimpleNamespace(pid=2, uid=0)],
        length=SimpleNamespace(seconds=1200), frames=16 * 1200, events=events, opt={"debug": True},
        archive=SimpleNamespace(read_file=lambda source: records), _get_reader=lambda source: reader,
        visited=visited,
    )


def test_hotkey_presets_use_uid_not_pid_and_read_only_startup_once(decoder, monkeypatch):
    replay = _options_replay([
        (7, 0, 0, {"hotkey_profile": "2_GridLeftSide"}),
        (7, 0, 5, {"hotkey_profile": "5_enUSDefault"}),
        (12, 1, 5, {}),
        (7, 2, 5, {"hotkey_profile": "0_Default"}),
    ])
    monkeypatch.setattr(decoder, "_verified", lambda *_: (replay, [2, 1]))
    result = decoder.decode_archive(b"x", "second", "P", "first", "P")
    assert [side["hotkeyPreset"] for side in result] == ["gridLeft", "usDefault"]
    assert replay.visited == [(7, 0, False), (7, 0, False), (12, 1, False)]
    assert replay.opt == {"debug": True}
    assert replay._get_reader("replay.game.events").EVENT_DISPATCH[7][0] is None
    assert "hotkeyPreset" not in decoder.extract_layout(replay, 1)
    replay.events = []
    assert "hotkeyPreset" not in decoder.extract_layout(replay, 1, archive=True)
    assert len(replay.visited) == 3


@pytest.mark.parametrize("value", [None, {}, [], 1, False, "", "custom", "<Custom>", " 0_Default", "private"])
def test_hotkey_presets_discard_unknowns_and_conflicts_per_user(decoder, value):
    records = [(7, 0, 0, {"hotkey_profile": "0_Default"}), (7, 0, 5, {"hotkey_profile": value})]
    replay = _options_replay(records)
    assert decoder._hotkey_presets(replay) == {2: "default"}
    result = decoder.extract_layout(replay, 1, archive=True)
    assert result["changes"] and "hotkeyPreset" not in result
    assert "private" not in json.dumps(result)
    records.append((7, 0, 5, {"hotkey_profile": "<custom>"}))
    assert decoder._hotkey_presets(replay) == {2: "default"}


def test_incomplete_or_ambiguous_hotkey_evidence_does_not_discard_group_changes(decoder):
    first = (7, 0, 5, {"hotkey_profile": "0_Default"})
    replay = _options_replay([first, (7, 0, 5, {"hotkey_profile": "<custom>"})])
    assert decoder._hotkey_presets(replay) == {}
    for records in [[], [first, (99, 0, 5, None)], [first] * 65,
                    [(7, 0, False, {"hotkey_profile": "<custom>"})], [(7, 1, 5, first[3])]]:
        result = decoder.extract_layout(_options_replay(records), 1, archive=True)
        assert result["changes"] and "hotkeyPreset" not in result
    for field, value in [("pid", 1), ("uid", 5)]:
        replay = _options_replay([first])
        setattr(replay.players[1], field, value)
        assert decoder._hotkey_presets(replay) == {}
    replay = _options_replay([first])
    replay.observers = [SimpleNamespace(uid=5)]
    assert decoder._hotkey_presets(replay) == {}
    del replay.archive
    replay.observers = []
    result = decoder.extract_layout(replay, 1, archive=True)
    assert result["changes"] and "hotkeyPreset" not in result


def test_archive_opening_normalizes_frames_caps_runs_and_ignores_unobserved_inputs(decoder):
    def event(name, sec, pid=1, **fields):
        return type(name, (SimpleNamespace,), {})(frame=sec * 16, player=SimpleNamespace(pid=pid), **fields)

    events = [
        event("CameraEvent", -1), event("CameraEvent", 0), event("CameraEvent", 1),
        event("CameraSaveEvent", 2), event("CommandEvent", 2, pid=2), _select(2, slot=4),
        _select(3), _select(4), _select(5), event("TargetPointCommandEvent", 6, ability_type="TargetPoint"),
        event("TargetUnitCommandEvent", 7, ability_type="TargetUnit"),
        event("BasicCommandEvent", 8), event("CommandManagerStateEvent", 9),
        event("CameraEvent", 10), event("UpdateTargetPointCommandEvent", 11),
        event("CommandEvent", 12, ability_type="TargetPoint", flag={"queued": True}),
        _group(13, 0, 2), _group(14, 0, 2), _group(15, 0, 2), _group(16, 9),
        _group(17, 3, 1), _group(18, 4, 4), _group(19, 5, 5), _group(20, 9, 3),
        _group(60, 9, 2), _group(60.0625, 1, 2),
    ]
    result = _extract(decoder, events, archive=True)
    assert result["opening"] == [
        [0, 63], [67, 58], [90, 58], [134, 59], [157, 60], [179, 61], [202, 62], [224, 63],
        [246, 64], [269, 65], [291, 0], [314, 0], [358, 19], [381, 23], [403, 34], [426, 45], [1344, 9],
    ]
    assert "opening" not in _extract(decoder, [_group(61, 2, 2)], archive=True)
    assert _extract(decoder, [event("CameraEvent", 1)], archive=True)["opening"] == [[22, 63]]
    assert _extract(decoder, [event("CameraEvent", 1)]) is None


def test_opening_limit_keeps_later_assignments(decoder):
    unit = _unit(5, "CommandCenter")
    events = [_group(i / 16, i % 10, 2) for i in range(100)]
    events.extend([_select(700, unit), _group(701, 3)])
    result = _extract(decoder, events, archive=True)
    assert result["opening"] == [[round(i * 22.4 / 16), i % 10] for i in range(80)]
    assert result["changes"] == [{"atSec": 701, "slot": 3, "action": "set", "types": ["CommandCenter"]}]
    assert _extract(decoder, events) == {key: result[key] for key in ("activeSeconds", "truncated", "changes")}


def test_archive_counts_camera_frame_pairs_before_collapse_through_ten_minutes(decoder):
    class CameraEvent(SimpleNamespace):
        pass

    def camera(frame, pid=1):
        return CameraEvent(frame=frame, player=SimpleNamespace(pid=pid))

    # Frames 25 and 26 are respectively 35 and 36 normalized frames from zero.
    frames = [0, 0, 0, 1, 25, 26, 26, 27, 3000, 3001, 9598, 9599, 9600, 9601]
    events = [camera(f) for f in frames]
    events.insert(3, camera(0, 2))
    result = _extract(decoder, events, archive=True)
    expected = [0] * 36
    ticks = [round(f * 22.4 / 16) for f in frames if f <= 600 * 16]
    for i, first in enumerate(ticks):
        for second in ticks[i + 1:]:
            if second - first <= 35:
                expected[second - first] += 1
    assert result["opening"] == [[0, 63]]
    assert result["cameraPairs"] == expected
    assert expected[0] == 4 and expected[35] > 0
    assert "cameraPairs" not in _extract(decoder, [camera(0), camera(26)], archive=True)
    assert _extract(decoder, events) is None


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
    # The automatic clear, recall, selection, set and restore after the
    # steal are absent from both the layout and the opening sequence.
    assert _extract(decoder, events, archive=True)["opening"][-3:] == [[134, 58], [157, 42], [179, 32]]


def test_changed_source_appears_even_if_steal_destination_has_the_same_type(decoder):
    a, b = _unit(10, "Marine"), _unit(11, "Marine")
    events = [_select(0, a), _group(1, 1), _select(2, b), _group(3, 2), _group(4, 1, 4)]
    assert _rows(decoder, events)[2:] == [(4, 2, "removed", [])]


def test_archive_requires_one_identity_even_when_all_three_nexus_pairs_are_present(decoder):
    a, b, c = [_unit(i, "Nexus") for i in (101, 102, 103)]
    # Each pair has a distinct building. No single Nexus belongs to all three.
    events = [_select(0, a, b), _group(1, 3), _select(2, a, c), _group(3, 5),
              _select(4, b, c), _group(5, 0)]
    pairs = _extract(decoder, events, archive=True)
    assert pairs["sharedGroups"] == [
        {"type": "Nexus", "slots": [3, 5], "atSec": 3},
        {"type": "Nexus", "slots": [0, 3], "atSec": 5},
        {"type": "Nexus", "slots": [0, 5], "atSec": 5},
    ]
    # Adding a to slot 0 changes no type lists. A repeat and recall add no rows.
    events.extend([_select(6, a), _group(7, 0, 1), _group(8, 0, 1), _group(9, 0, 2)])
    triple = _extract(decoder, events, archive=True)
    assert triple["changes"] == pairs["changes"]
    assert triple["sharedGroups"] == [
        *pairs["sharedGroups"], {"type": "Nexus", "slots": [0, 3, 5], "atSec": 7},
    ]
    assert "sharedGroups" not in _extract(decoder, events)


@pytest.mark.parametrize("steal", [4, 5])
def test_archive_records_after_all_steal_removals_and_clear(decoder, steal):
    unit = _unit(6, "Banshee")
    events = [_select(0, unit), _group(1, 2), _group(1, 7), _group(2, 4),
              _group(3, 2, 3), _group(4, 1, steal), _group(5, 9)]
    assert _extract(decoder, events, archive=True)["sharedGroups"] == [
        {"type": "Banshee", "slots": [2, 7], "atSec": 1},
        {"type": "Banshee", "slots": [2, 4, 7], "atSec": 2},
        {"type": "Banshee", "slots": [4, 7], "atSec": 3},
        {"type": "Banshee", "slots": [1, 9], "atSec": 5},
    ]


def test_archive_suppresses_inexact_occupancy_and_uses_live_types(decoder):
    unit, dead = _unit(1, "CommandCenter"), _unit(2, "SCV", died=3 * 16)
    unit.type_history[6 * 16] = SimpleNamespace(name="OrbitalCommand")
    events = [_select(0, unit, dead), _group(1, 3),
              _select(2, slot=9, mode="OneIndices", mask=[99]), _group(3, 5),
              # Unknown group 9 could contain this unit until cleared.
              _group(4, 9, 3), _group(6, 0)]
    assert _extract(decoder, events, archive=True)["sharedGroups"] == [
        {"type": "CommandCenter", "slots": [3, 5], "atSec": 4},
        {"type": "OrbitalCommand", "slots": [0, 3, 5], "atSec": 6},
    ]


def test_archive_bounds_shared_groups_preferring_early_triples_over_pairs(decoder):
    events = []
    for i in range(35):
        events.extend([_select(i, _unit(i + 1, f"Type{i}")), _group(i, 1), _group(i, 2)])
    events.append(_group(35, 3))
    sampled = _extract(decoder, events, archive=True)
    assert sampled["truncated"] is False
    assert sampled["sharedGroups"] == [
        *[{"type": f"Type{i}", "slots": [1, 2], "atSec": i} for i in range(31)],
        {"type": "Type34", "slots": [1, 2, 3], "atSec": 35},
    ]
    for i in range(36, 70):
        events.extend([_select(i, _unit(i + 1, f"Type{i}")), _group(i, 1), _group(i, 2), _group(i, 3)])
    result = _extract(decoder, events, archive=True)
    assert [row["atSec"] for row in result["sharedGroups"]] == list(range(35, 67))
    assert result["changes"][-1]["atSec"] == 69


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
    camera = type("CameraEvent", (SimpleNamespace,), {})
    events.extend(camera(frame=550 * 16 + offset, pid=1) for offset in (0, 1))
    events.extend([_group(700, 3), _group(701, 5)])
    after_cap = decoder.extract_layout(replay, 1, archive=True)
    assert after_cap["cameraPairs"] == [0, 1] + [0] * 34
    assert after_cap["sharedGroups"] == [
        {"type": "Nexus", "slots": [0, 3], "atSec": 700},
        {"type": "Nexus", "slots": [0, 3, 5], "atSec": 701},
    ]
    assert after_cap["changes"] == full["changes"]
    replay.events = []
    assert decoder.extract_layout(replay, 1, archive=True) == {
        "activeSeconds": 1200, "truncated": False, "changes": [],
    }
