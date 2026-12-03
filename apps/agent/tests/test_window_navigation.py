"""The navigation map, quick-jump ranking and saved sidebar preferences (Qt-free)."""
from __future__ import annotations

from sc2tools_agent.ui.companion_game_strip import game_chips
from sc2tools_agent.window_navigation import (
    DEFAULT_OPEN, PAGE_TITLES, TOP_LEVEL_PAGES, children, destinations, normalize_navigation, search,
)

TABS = ("Recent games", "Replay Librarian", "Pro replays")
SECTIONS = ("Replays", "App", "Updates", "Advanced")


def _items():
    return destinations(replay_tabs=TABS, settings_sections=SECTIONS)


def _paths(query, limit=8):
    return [item.path for item in search(query, _items(), limit)]


def test_every_page_is_reachable_and_activity_log_sits_under_help():
    items = _items()
    assert {item.page for item in items} == set(PAGE_TITLES)
    assert "log" not in TOP_LEVEL_PAGES
    assert [item.path for item in children("help")] == ["Help  ›  Activity log"]
    assert len({item.key for item in items}) == len(items)
    assert PAGE_TITLES["recent"] == "Replays"


def test_sidebar_lists_tabs_and_routes_but_leaves_settings_sections_to_search():
    listed = {page: [item.title for item in children(page, replay_tabs=TABS, settings_sections=SECTIONS) if item.listed]
              for page in TOP_LEVEL_PAGES}
    assert listed["companion"] == ["Scouting", "Build selectors", "Randomizer", "Build Order Ghost"]
    assert listed["recent"] == list(TABS)
    assert listed["settings"] == []
    assert listed["help"] == ["Activity log"]
    assert listed["dashboard"] == listed["streams"] == []
    # A Replays page without the extra tabs has nothing to list.
    assert children("recent", replay_tabs=("Recent games",)) == []


def test_search_ranks_title_matches_before_keywords_and_needs_every_word():
    assert _paths("ghost")[0] == "Companion  ›  Build Order Ghost"
    assert _paths("pro")[0] == "Replays  ›  Pro replays"
    assert _paths("upd") == ["Settings  ›  Updates"]
    assert _paths("log")[0] == "Help  ›  Activity log"
    assert _paths("errors") == ["Help  ›  Activity log"]            # keyword only
    assert _paths("settings adv") == ["Settings  ›  Advanced"]      # both words must match
    assert _paths("replays")[0] == "Replays"                        # the page before its namesake section
    assert _paths("zzzz") == []
    assert _paths("lbrn") == ["Replays  ›  Replay Librarian"]       # letters in order
    assert len(_paths("", 5)) == 5 and _paths("", 1) == ["Companion"]
    assert len(_paths("s", 3)) == 3


def test_saved_navigation_drops_anything_malformed():
    assert normalize_navigation(None) == {"rail": False, "open": list(DEFAULT_OPEN), "tabs": {}}
    saved = normalize_navigation({
        "rail": True, "open": ["help", "settings", "nope", "log"],
        "tabs": {"recent": "Pro replays", "bogus": "x", "streams": "", "help": "y" * 81, "settings": 5},
    })
    assert saved == {"rail": True, "open": ["settings", "help"], "tabs": {"recent": "Pro replays"}}
    assert normalize_navigation({"rail": 1, "open": "companion", "tabs": []}) == {
        "rail": False, "open": list(DEFAULT_OPEN), "tabs": {}}
    assert normalize_navigation({"open": []})["open"] == []
    assert normalize_navigation({"open": [1]})["open"] == list(DEFAULT_OPEN)


def test_game_chips_show_result_date_and_the_opponents_opening():
    chips = game_chips([
        {"gameId": "a", "result": "Loss", "date": "2026-11-30T20:00:00Z", "map": "Ley Lines",
         "oppStrategy": "Zerg - 12 Pool", "oppBuild": "ignored", "myBuild": "2 Gate"},
        {"gameId": "b", "result": "Victory", "date": "2026-11-02", "oppBuild": "Zerg - Roach Ravager All-in With A Long Name"},
        {"gameId": "c", "result": None, "date": None},
        "not a game",
    ])
    assert [chip["id"] for chip in chips] == ["a", "b", "c"]
    assert [chip["tone"] for chip in chips] == ["loss", "win", ""]
    assert [chip["latest"] for chip in chips] == [True, False, False]
    assert chips[0]["title"] == "LOSS · Nov 30 · last game" and chips[0]["detail"] == "Zerg - 12 Pool"
    assert chips[0]["tooltip"] == "Game 1 of 3 · LOSS · Ley Lines\nOpponent: Zerg - 12 Pool\nYou: 2 Gate"
    assert chips[1]["title"] == "WIN · Nov 2" and chips[1]["detail"].endswith("…") and len(chips[1]["detail"]) == 28
    assert chips[2]["title"] == "GAME" and chips[2]["detail"] == "Unclassified build"
    assert game_chips(None) == []
    # The newest date is the last game even when the list arrives oldest first.
    reordered = game_chips([{"gameId": "old", "date": "2026-01-01"}, {"gameId": "new", "date": "2026-02-01"}])
    assert [chip["latest"] for chip in reordered] == [False, True]
    undated = game_chips([{"gameId": "x"}, {"gameId": "y"}])
    assert [chip["latest"] for chip in undated] == [True, False]
