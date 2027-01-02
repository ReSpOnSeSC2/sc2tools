"""Opponent identity rules shared by the live bridge and Companion views.

The cloud keys every opponent row by its Battle.net toon handle and only
treats a live opponent as the same account when it can match that handle
or the SC2Pulse character id. A display-name match can belong to someone
else, and almost always does for barcode names such as ``IIIIIIIIIIII``.
"""
from __future__ import annotations

import re
import unicodedata
from typing import Any, Optional

# The barcode rule mirrors the cloud's ``apps/api/src/util/barcodeName.js``
# (where each step is explained) and the website's ``lib/barcodeName.ts``.
# All three are pinned by ``shared/fixtures/barcode-names.json``.
MAX_NAME_LENGTH = 80
_FILLERS = frozenset("\u115f\u1160\u3164\uffa0")
_LEADING_TAG = re.compile(r"^\s*(?:\[[^\]]{0,24}\]|<[^>]{0,24}>)\s*")
_DISCRIMINATOR = re.compile(r"#[0-9]+\Z")
# ASCII ``I l 1 i |`` and the broken bar, then exact look-alikes from other
# scripts and bar-shaped symbols. Compared after NFKC and accent removal.
_BAR_GLYPHS = frozenset(
    "Il1i|\u00a6"
    "\u0399\u03b9\u0406\u0456\u04c0\u04cf"
    "\u0131\u0196\u0269\u026a\u01c0"
    "\u1175\u3163\u4e28"
    "\u2223\u23d0\u2502\u2503\u2758\u2759\u275a"
)
_TOON = re.compile(r"[1-9][0-9]*-S2-[1-9][0-9]*-[1-9][0-9]*")


def _utf16_length(text: str) -> int:
    """Length as JavaScript counts it, so both runtimes cut at the same point."""
    return sum(2 if ord(ch) > 0xFFFF else 1 for ch in text)


def barcode_key(name: Any) -> str:
    """The comparable form of a player name, or ``""`` when it is not one.

    NFKC, then without invisible characters, one leading ``[TAG]`` or
    ``<TAG>`` clan tag, a trailing ``#1234`` discriminator and whitespace.

    Example: ``barcode_key(" [oM] IIII#123 ")`` returns ``"IIII"``.
    """
    if not isinstance(name, str) or _utf16_length(name) > MAX_NAME_LENGTH * 2:
        return ""
    text = "".join(
        ch for ch in unicodedata.normalize("NFKC", name)
        if ch not in _FILLERS and unicodedata.category(ch) not in ("Cf", "Cc")
    )
    untagged = _LEADING_TAG.sub("", text, count=1)
    if untagged.strip():
        text = untagged
    key = "".join(ch for ch in _DISCRIMINATOR.sub("", text.strip()) if not ch.isspace())
    return "" if _utf16_length(key) > MAX_NAME_LENGTH else key


def is_barcode_like_name(name: Any) -> bool:
    """Whether ``name`` is a barcode that many accounts share.

    True when every visible character is an indistinguishable vertical
    stroke: ``is_barcode_like_name("lIlIlIlI")`` is ``True`` and
    ``is_barcode_like_name("Illidan")`` is ``False``.
    """
    letters = [
        ch for ch in unicodedata.normalize("NFD", barcode_key(name))
        if not unicodedata.category(ch).startswith("M")
    ]
    return bool(letters) and all(ch in _BAR_GLYPHS for ch in letters)


def unambiguous_toon_handle(profile: Any, opponent_name: Any) -> Optional[str]:
    """The SC2Pulse-derived toon handle, only for an unambiguous match.

    Confidence 1.0 needs the exact name on the streamer's server with the
    hinted race, and no other account with that exact name on that server
    among all SC2Pulse hits. Barcodes are excluded even then, since many
    accounts share them.
    """
    toon = getattr(profile, "toon_handle", None)
    confidence = getattr(profile, "confidence", None)
    if not isinstance(toon, str) or _TOON.fullmatch(toon) is None:
        return None
    if type(confidence) not in (int, float) or confidence < 1.0:
        return None
    if is_barcode_like_name(opponent_name) or is_barcode_like_name(getattr(profile, "name", None)):
        return None
    return toon


__all__ = ["barcode_key", "is_barcode_like_name", "unambiguous_toon_handle"]
