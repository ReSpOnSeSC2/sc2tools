"""Navigation map and saved navigation preferences of the agent window; Qt-free."""
from __future__ import annotations

from dataclasses import dataclass

# One title per page key; the sidebar, the Agent menu and the breadcrumb all read it.
PAGE_TITLES = {
    "companion": "Companion", "dashboard": "Dashboard", "recent": "Replays",
    "streams": "Streams", "settings": "Settings", "help": "Help", "log": "Activity log",
}
# Sidebar captions and the top-level pages under each.
NAV_GROUPS = (
    ("Play", ("companion",)),
    ("Sync and stream", ("dashboard", "recent", "streams")),
    ("Setup", ("settings", "help")),
)
# A page that the sidebar lists under another page instead of at the top level.
PAGE_PARENTS = {"log": "help"}
TOP_LEVEL_PAGES = tuple(page for _caption, pages in NAV_GROUPS for page in pages)
COMPANION_ROUTES = (
    ("scouting", "Scouting"), ("builds", "Build selectors"),
    ("randomizer", "Randomizer"), ("ghost", "Build Order Ghost"),
)
DEFAULT_OPEN = ("companion", "recent")
_MAX_TAB_NAME = 80

_PAGE_KEYWORDS = {
    "companion": "opponent scouting overlay in-game match dossier",
    "dashboard": "home status sync uploads pause folders today",
    "recent": "recent games uploads history skipped failed watch later",
    "streams": "twitch youtube kick obs stream title guardian live",
    "settings": "preferences options configuration",
    "help": "support troubleshooting system check bundle email",
    "log": "logs errors warnings debug",
}
_CHILD_KEYWORDS = {
    "Scouting": "opponent previous encounters last game build order dossier",
    "Build selectors": "pre-game post-game check-in plan pick",
    "Randomizer": "random build roll",
    "Build Order Ghost": "ghost reference replay target compare",
    "Opponent library": "opponents search players list",
    "Previous encounters": "history earlier games past matches",
    "Assistance": "voice overlay panels hotkey read aloud modes",
    "Recent games": "uploads synced skipped failed",
    "Replay Librarian": "rename organize sort folders files",
    "Pro replays": "tournament download watch later professional",
    "Replays": "folders sync range import history",
    "App": "startup autostart minimized notifications tray",
    "Updates": "auto update version",
    "Streaming & OBS": "obs websocket password overlay scenes",
    "Build check-in": "check-in card build tracking",
    "Map replay": "capture map observer",
    "Advanced": "api log level workers concurrency batch speed",
}


@dataclass(frozen=True)
class Destination:
    """One place the window can open: a page, or a tab, route or section inside it."""

    title: str
    page: str
    kind: str = "page"  # page | tab | route | section
    target: str = ""
    keywords: str = ""
    listed: bool = True  # False: found by search only, not shown as a sidebar child

    @property
    def path(self) -> str:
        parent = PAGE_TITLES[PAGE_PARENTS.get(self.page, self.page)]
        return parent if self.kind == "page" and self.page not in PAGE_PARENTS else parent + "  ›  " + self.title

    @property
    def key(self) -> str:
        return self.page + ":" + self.kind + ":" + self.target


def page_destination(page: str) -> Destination:
    return Destination(PAGE_TITLES[page], page, keywords=_PAGE_KEYWORDS.get(page, ""))


def children(page: str, *, replay_tabs=(), settings_sections=()) -> list:
    """Destinations inside ``page``, in the order the page shows them."""
    def child(title, kind, target, listed=True):
        return Destination(title, page, kind, target, _CHILD_KEYWORDS.get(title, ""), listed)

    if page == "companion":
        return [*(child(title, "route", route) for route, title in COMPANION_ROUTES),
                child("Opponent library", "route", "opponents", False),
                child("Previous encounters", "route", "history", False),
                child("Assistance", "route", "settings", False)]
    if page == "recent":
        tabs = [str(title) for title in replay_tabs]
        return [child(title, "tab", title) for title in tabs] if len(tabs) > 1 else []
    if page == "settings":
        # The Settings page shows its own section index; the sidebar does not repeat it.
        return [child(str(name), "section", str(name), False) for name in settings_sections]
    if page == "help":
        return [page_destination("log")]
    return []


def destinations(*, replay_tabs=(), settings_sections=()) -> list:
    """Every destination, top-level pages first within their group."""
    found = []
    for page in TOP_LEVEL_PAGES:
        found.append(page_destination(page))
        found.extend(children(page, replay_tabs=replay_tabs, settings_sections=settings_sections))
    return found


def _subsequence(needle: str, haystack: str) -> bool:
    position = 0
    for character in needle:
        position = haystack.find(character, position) + 1
        if not position:
            return False
    return True


def _score(token: str, title: str, path: str, keywords: str):
    if title.startswith(token):
        return 0
    if any(word.startswith(token) for word in title.split()):
        return 1
    if token in title:
        return 2
    if token in path:
        return 3
    if any(word.startswith(token) for word in keywords.split()):
        return 4
    if len(token) >= 3 and _subsequence(token, title):
        return 5
    return None


def search(query: str, items, limit: int = 8) -> list:
    """Rank ``items`` for ``query``; every word typed must match, best title match first."""
    tokens = str(query or "").lower().split()
    if not tokens:
        return list(items)[:limit]
    ranked = []
    for order, item in enumerate(items):
        title, path, keywords = item.title.lower(), item.path.lower(), item.keywords.lower()
        scores = [_score(token, title, path, keywords) for token in tokens]
        if None not in scores:
            ranked.append((sum(scores), order, item))
    ranked.sort(key=lambda row: row[:2])
    return [item for _score_sum, _order, item in ranked[:limit]]


def default_navigation() -> dict:
    return {"rail": False, "open": list(DEFAULT_OPEN), "tabs": {}}


def normalize_navigation(value) -> dict:
    """Return saved sidebar preferences with anything unknown or malformed dropped."""
    if not isinstance(value, dict):
        return default_navigation()
    opened = value.get("open")
    tabs = value.get("tabs")
    return {
        "rail": value.get("rail") is True,
        "open": ([page for page in TOP_LEVEL_PAGES if page in opened]
                 if isinstance(opened, (list, tuple)) and all(isinstance(page, str) for page in opened)
                 else list(DEFAULT_OPEN)),
        "tabs": ({page: name for page, name in tabs.items()
                  if page in PAGE_TITLES and isinstance(name, str) and 0 < len(name) <= _MAX_TAB_NAME}
                 if isinstance(tabs, dict) and all(isinstance(page, str) for page in tabs) else {}),
    }
