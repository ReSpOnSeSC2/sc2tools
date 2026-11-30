"""Local replay templates, using the same fields as the website's replay packs."""
from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass
from datetime import datetime

EXTENSION = ".SC2Replay"
MAX_NAME_BYTES = 240
PRESETS = {
    "Descriptive": "{date} {matchup} {result} vs {opponent} on {map}",
    "Date, opponent, map": "{date}_{opponent}_{map}",
    "Date, matchup, map": "{date}_{matchup}_{map}",
    "Game ID": "{gameId}",
}
DEFAULT_TEMPLATE = PRESETS["Descriptive"]
TOKENS = ("date", "matchup", "result", "opponent", "map", "gameId")
_TOKEN = re.compile(r"\{([^{}]*)\}")
_BAD_CHARS = re.compile(r'[<>:"/\\|?*\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]+')
_DEVICE = re.compile(r"^(?:con|prn|aux|nul|com[1-9]|lpt[1-9]|conin\$|conout\$)(?:\.|$)", re.I)


@dataclass(frozen=True)
class ReplayDetails:
    date: datetime | None = None
    matchup: str = ""
    result: str = ""
    opponent: str = ""
    map: str = ""
    game_id: str = ""
    duration: float | None = None


def validate_template(template: str) -> None:
    if not template.strip() or len(template) > 400:
        raise ValueError("Use a filename template between 1 and 400 characters.")
    extra = _TOKEN.sub("", template)
    if "{" in extra or "}" in extra or any(token not in TOKENS for token in _TOKEN.findall(template)):
        raise ValueError("Use the tokens shown below the template.")


def file_stem(template: str, details: ReplayDetails) -> str:
    validate_template(template)
    result = {"win": "Win", "victory": "Win", "loss": "Loss", "defeat": "Loss",
              "draw": "Tie", "tie": "Tie"}.get(details.result.lower(), "Unknown")
    values = {
        "date": details.date.strftime("%Y-%m-%d") if details.date else "replay",
        "matchup": details.matchup or "Unknown matchup",
        "result": result,
        "opponent": details.opponent or "Unknown opponent",
        "map": details.map or "Unknown map",
        "gameId": details.game_id or "Unknown game",
    }
    clean = unicodedata.normalize("NFKC", _TOKEN.sub(lambda match: values[match[1]], template))
    clean = re.sub(r"\s+", " ", _BAD_CHARS.sub(" ", clean)).strip(" .")
    if clean.lower().endswith(EXTENSION.lower()):
        clean = clean[:-len(EXTENSION)].rstrip(" .")
    clean = clean or "replay"
    return f"_{clean}" if _DEVICE.match(clean) else clean


def filename(stem: str, index: int = 1) -> str:
    suffix = EXTENSION if index == 1 else f" ({index}){EXTENSION}"
    stem = stem.encode("utf-8", errors="replace")[:MAX_NAME_BYTES - len(suffix)].decode("utf-8", errors="ignore")
    return stem.rstrip(" .") + suffix


def name_key(name: str) -> str:
    return unicodedata.normalize("NFKC", name).casefold()
