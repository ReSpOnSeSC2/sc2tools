"""Chips for the previous games against one opponent; this module is Qt-free.

Each chip says how the game ended and what the opponent opened with, so a
player can see the pattern across games without opening each one.
"""
from __future__ import annotations

from datetime import datetime

_UNKNOWN_BUILD = "Unclassified build"
_MAX_DETAIL = 28


def _short_date(value) -> str:
    text = str(value or "")[:10]
    try:
        day = datetime.strptime(text, "%Y-%m-%d")
    except ValueError:
        return text
    return f"{day:%b} {day.day}"


def _clip(text: str) -> str:
    return text if len(text) <= _MAX_DETAIL else text[:_MAX_DETAIL - 1].rstrip() + "…"


def game_chips(games) -> list:
    """Return one chip per game, in the order given (the newest game is marked ``latest``)."""
    rows = [game for game in games or [] if isinstance(game, dict)]
    dates = [str(game.get("date") or "") for game in rows]
    newest = max(range(len(rows)), key=lambda index: (dates[index], -index)) if rows else -1
    chips = []
    for index, game in enumerate(rows):
        result = str(game.get("result") or "").strip().lower()
        tone = "win" if result in ("win", "victory") else "loss" if result in ("loss", "defeat") else ""
        outcome = "WIN" if tone == "win" else "LOSS" if tone == "loss" else (result.upper() or "GAME")
        date = _short_date(game.get("date"))
        theirs = str(game.get("oppStrategy") or game.get("oppBuild") or _UNKNOWN_BUILD)
        mine = str(game.get("myBuild") or _UNKNOWN_BUILD)
        latest = index == newest
        headline = " · ".join(part for part in (outcome, date, "last game" if latest else "") if part)
        chips.append({
            "id": game.get("gameId"),
            "tone": tone,
            "latest": latest,
            "title": headline,
            "detail": _clip(theirs),
            "tooltip": "\n".join((
                f"Game {index + 1} of {len(rows)} · {outcome}" + (f" · {game['map']}" if game.get("map") else ""),
                "Opponent: " + theirs,
                "You: " + mine,
            )),
        })
    return chips
