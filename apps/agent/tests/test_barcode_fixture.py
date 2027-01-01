"""The agent's barcode rule must agree with the cloud and the website.

``shared/fixtures/barcode-names.json`` is read by the API (jest), the website
(vitest) and this test, so a change to one copy of the rule fails the others.
"""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from sc2tools_agent.live.pulse_lookup import is_barcode_name
from sc2tools_agent.opponent_identity import barcode_key, is_barcode_like_name

FIXTURE = Path(__file__).resolve().parents[3] / "shared" / "fixtures" / "barcode-names.json"
CASES = json.loads(FIXTURE.read_text(encoding="utf-8"))["cases"]
# ``readable`` is the name the cloud and the website would show, or ``None``.
READABLE = [case for case in CASES if case.get("readable") is not None]


def test_fixture_covers_both_outcomes() -> None:
    assert sum(1 for case in CASES if case["barcode"]) > 20
    assert sum(1 for case in CASES if not case["barcode"]) > 10


@pytest.mark.parametrize("case", CASES, ids=[case["why"] for case in CASES])
def test_barcode_rule_matches_the_shared_fixture(case: dict) -> None:
    assert is_barcode_like_name(case["name"]) is case["barcode"]
    assert barcode_key(case["name"]) == case["key"]
    assert is_barcode_name(case["name"]) is case["barcode"]


def test_fixture_states_a_readable_expectation_for_every_row() -> None:
    for case in CASES:
        assert "readable" in case, case["why"]
        assert case["readable"] is None or isinstance(case["readable"], str), case["why"]
        assert not (case["barcode"] and case["readable"] is not None), case["why"]
    assert len(READABLE) > 10
    assert sum(1 for case in CASES if not case["barcode"] and case["readable"] is None) > 10


@pytest.mark.parametrize("case", READABLE, ids=[case["why"] for case in READABLE])
def test_agent_never_calls_a_readable_name_a_barcode(case: dict) -> None:
    """The agent has no readable rule of its own, so it must not contradict
    the shared one: a readable name is not a barcode, with or without its
    clan tag, and removing the tag does not change the comparable key."""
    for name in (case["name"], case["readable"]):
        assert is_barcode_like_name(name) is False
        assert is_barcode_name(name) is False
    assert barcode_key(case["readable"]) == case["key"]
