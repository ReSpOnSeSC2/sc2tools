"use strict";

/**
 * The one definition of a "barcode" player name for the API.
 *
 * A barcode is a name in which every visible character is a vertical
 * stroke that cannot be told apart from its neighbours (``IIIIIIIIIIII``,
 * ``lIlIlIlI``). The same rule, with the same normalisation, is mirrored by
 * ``apps/web/lib/barcodeName.ts`` and
 * ``apps/agent/sc2tools_agent/opponent_identity.py``; all three are pinned
 * by ``shared/fixtures/barcode-names.json``.
 *
 * Normalisation, in order:
 *   1. NFKC (fullwidth forms, Roman numerals and maths letters fold to ASCII)
 *   2. drop format and control characters and the invisible filler letters
 *   3. drop one leading ``[TAG]`` / ``<TAG>`` clan tag when a name follows it
 *   4. drop a trailing ``#1234`` BattleTag discriminator
 *   5. drop whitespace
 * Accents are ignored when testing a character (``Í`` counts as ``I``).
 *
 * There is no minimum length: every surface must agree, and the 92 barcode
 * spellings in a 17,921-replay sample were all five characters or longer, so
 * a length rule would only add a second way for copies to drift.
 */

const MAX_NAME_LENGTH = 80;
const INVISIBLE_RE = /[\p{Cf}\p{Cc}\u115F\u1160\u3164\uFFA0]/gu;
const LEADING_TAG_RE = /^\s*(?:\[[^\]]{0,24}\]|<[^>]{0,24}>)\s*/u;
const DISCRIMINATOR_RE = /#[0-9]+$/u;
const WHITESPACE_RE = /\p{White_Space}+/gu;
const MARK_RE = /\p{M}/gu;

/**
 * Vertical-stroke glyphs after NFKC and accent removal: ASCII ``I l 1 i |``
 * and the broken bar, then exact look-alikes from other scripts (Greek iota,
 * Cyrillic i and palochka, Latin iota and dental click, dotless i, the
 * Hangul vowel I, the CJK vertical stroke) and bar-shaped symbols.
 */
const BAR_GLYPHS = "Il1i|\u00A6"
  + "\u0399\u03B9\u0406\u0456\u04C0\u04CF"
  + "\u0131\u0196\u0269\u026A\u01C0"
  + "\u1175\u3163\u4E28"
  + "\u2223\u23D0\u2502\u2503\u2758\u2759\u275A";
const escaped = (/** @type {string} */ glyphs) => glyphs.replace(/[|\\\]^-]/g, "\\$&");
const BARCODE_RE = new RegExp(`^[${escaped(BAR_GLYPHS)}]+$`, "u");

// What a caller that cannot normalise has to know besides the glyphs above:
// common forms NFKC folds into them, and every Latin, Greek and Cyrillic
// letter that is one of them with an accent (as character-class ranges).
const COMPATIBILITY_FORMS = "\u2160\u217C\uFF29\uFF4C\uFF49\uFF11\uFF5C";
const ACCENTED_BARS = "\u00CC-\u00CF\u00EC-\u00EF\u0128-\u0130\u013A\u013C\u013E\u01CF\u01D0\u0208-\u020B"
  + "\u038A\u0390\u03AA\u03AF\u03CA\u0407\u0457\u1E2C-\u1E2F\u1E37\u1E39\u1E3B\u1E3D\u1EC8-\u1ECB"
  + "\u1F30-\u1F3F\u1F76\u1F77\u1FBE\u1FD0-\u1FD3\u1FD6-\u1FDB";
const NOTHING = "\\s\\p{M}\\p{Cf}\\p{Cc}\\p{Z}\u115F\u1160\u3164\uFFA0";

/**
 * Blank or bar-only text, for a MongoDB filter that has to decide inside the
 * database: accents, invisible characters, one clan tag and a trailing
 * number are allowed for, as in ``barcodeKey``. It cannot normalise, so it
 * is only a first filter: the caller re-checks what comes back with
 * ``isBarcodeName``. It does not know the circled, raised, lowered and
 * mathematical letters, which the rule reads as strokes too.
 */
const BARCODE_OR_BLANK_RE = new RegExp(
  `^(?:[${NOTHING}]*(?:\\[[^\\]]{0,24}\\]|<[^>]{0,24}>))?`
  + `[${NOTHING}${escaped(BAR_GLYPHS + COMPATIBILITY_FORMS)}${ACCENTED_BARS}]*(?:#[0-9]+[${NOTHING}]*)?$`, "u",
);

// Words that stand in for a name.
const PLACEHOLDER = "(?:anonymous|anonymi[sz]ed|anon|player|opponent|unknown|computer|barcode|redacted|hidden|private)";
const PLACEHOLDER_RE = new RegExp(`^${PLACEHOLDER}[#_-]?\\d*$`, "i");
// In the database ``\s`` knows only the ASCII spaces, ``\p{Z}`` the others.
const SPACES = "[\\s\\p{Z}]*";
/** A MongoDB filter for labels that name nobody: no letter at all, or a stand-in such as "Player 2". */
const NO_NAME_RE = new RegExp(`^(?:\\P{L}*|${SPACES}${PLACEHOLDER}${SPACES}[#_-]?${SPACES}\\d*${SPACES})$`, "iu");
const HANDLE_RE = /^\d+-S2-\d+-\d+$/i;
// Hangul filler letters count as letters but draw as nothing.
const FILLER_RE = /[\u115F\u1160\u3164\uFFA0]/g;
// A BattleTag number, with its sign in any form that NFKC folds to "#".
const NUMBER_RE = /[#\uFE5F\uFF03]\p{N}+\s*$/u;

/**
 * The comparable form of a player name: normalised, without clan tag,
 * discriminator, invisible characters or whitespace. ``""`` for anything
 * that is not a usable name.
 *
 * Example: ``barcodeKey(" [oM] IIII\u200B#123 ")`` → ``"IIII"``.
 *
 * @param {unknown} value
 * @returns {string}
 */
function barcodeKey(value) {
  if (typeof value !== "string" || value.length > MAX_NAME_LENGTH * 2) return "";
  let text = value.normalize("NFKC").replace(INVISIBLE_RE, "");
  const untagged = text.replace(LEADING_TAG_RE, "");
  if (untagged.trim()) text = untagged;
  const key = text.trim().replace(DISCRIMINATOR_RE, "").replace(WHITESPACE_RE, "");
  return key.length > MAX_NAME_LENGTH ? "" : key;
}

/**
 * True when the name is made only of indistinguishable vertical strokes.
 *
 * Example: ``isBarcodeName("lIlIlIlI")`` → ``true``;
 * ``isBarcodeName("Illidan")`` → ``false``.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
function isBarcodeName(value) {
  const key = barcodeKey(value);
  if (!key) return false;
  return BARCODE_RE.test(key.normalize("NFD").replace(MARK_RE, ""));
}

/**
 * A name a person could recognise, without its clan tag, or ``null``.
 * Never a barcode, a placeholder word, a toon handle, text that draws as
 * nothing, or text carrying control, format or bracket characters.
 *
 * Example: ``readablePlayerName("[oM] Ember")`` → ``"Ember"``;
 * ``readablePlayerName("IIIIIIIIIIII")`` → ``null``.
 *
 * @param {unknown} value
 * @returns {string|null}
 */
function readablePlayerName(value) {
  if (typeof value !== "string" || value.length > MAX_NAME_LENGTH || /[\p{C}\uFFFD]/u.test(value)) return null;
  const name = value.trim().replace(/^\[[^\]]{1,24}\]\s*/, "");
  const key = name.normalize("NFKC").replace(/\s+/gu, "").replace(FILLER_RE, "");
  if (!/\p{L}/u.test(key) || isBarcodeName(name) || PLACEHOLDER_RE.test(key)
    || HANDLE_RE.test(key) || /[<>\[\]]/.test(key)) return null;
  return name;
}

/**
 * ``readablePlayerName`` for a name that is about to be shown as a fact
 * about someone's account: without its BattleTag number, or ``null`` when a
 * number sign is left. With its number a BattleTag finds the account, so the
 * number never leaves the server.
 *
 * Example: ``shownPlayerName("[oM] Ember#1234")`` → ``"Ember"``;
 * ``shownPlayerName("IIII#1234")`` → ``null``.
 *
 * @param {unknown} value
 * @returns {string|null}
 */
function shownPlayerName(value) {
  const name = typeof value === "string" ? readablePlayerName(value.replace(NUMBER_RE, "")) : null;
  return name && !name.normalize("NFKC").includes("#") ? name : null;
}

module.exports = {
  barcodeKey, isBarcodeName, readablePlayerName, shownPlayerName, BARCODE_OR_BLANK_RE, NO_NAME_RE,
};
