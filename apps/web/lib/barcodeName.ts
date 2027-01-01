/**
 * The one definition of a "barcode" player name for the website: a name in
 * which every visible character is a vertical stroke that cannot be told
 * apart from its neighbours (`IIIIIIIIIIII`, `lIlIlIlI`).
 *
 * This mirrors `apps/api/src/util/barcodeName.js`, where the rule and its
 * normalisation steps are explained, and
 * `apps/agent/sc2tools_agent/opponent_identity.py`. All three are pinned by
 * `shared/fixtures/barcode-names.json`, so change them together.
 */

/** A longer text is not a player name. */
export const MAX_NAME_LENGTH = 80;
const INVISIBLE_RE = /[\p{Cf}\p{Cc}\u115F\u1160\u3164\uFFA0]/gu;
const LEADING_TAG_RE = /^\s*(?:\[[^\]]{0,24}\]|<[^>]{0,24}>)\s*/u;
const DISCRIMINATOR_RE = /#[0-9]+$/u;
const WHITESPACE_RE = /\p{White_Space}+/gu;
const MARK_RE = /\p{M}/gu;

// ASCII `I l 1 i |` and the broken bar, then exact look-alikes from other
// scripts and bar-shaped symbols. Compared after NFKC and accent removal.
const BAR_GLYPHS =
  "Il1i|\u00A6" +
  "\u0399\u03B9\u0406\u0456\u04C0\u04CF" +
  "\u0131\u0196\u0269\u026A\u01C0" +
  "\u1175\u3163\u4E28" +
  "\u2223\u23D0\u2502\u2503\u2758\u2759\u275A";
const BARCODE_RE = new RegExp(
  `^[${BAR_GLYPHS.replace(/[|\\\]^-]/g, "\\$&")}]+$`,
  "u",
);

/**
 * The comparable form of a player name: normalised, without clan tag,
 * discriminator, invisible characters or whitespace. `""` for anything that
 * is not a usable name.
 *
 * Example: `barcodeKey(" [oM] IIII#123 ")` → `"IIII"`.
 */
export function barcodeKey(value: unknown): string {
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
 * Example: `isBarcodeName("lIlIlIlI")` → `true`; `isBarcodeName("Illidan")`
 * → `false`.
 */
export function isBarcodeName(value: unknown): boolean {
  const key = barcodeKey(value);
  if (!key) return false;
  return BARCODE_RE.test(key.normalize("NFD").replace(MARK_RE, ""));
}
