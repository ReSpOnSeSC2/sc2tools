import { isBarcodeName, MAX_NAME_LENGTH } from "./barcodeName";

const PLACEHOLDER_RE =
  /^(?:anonymous|anonymi[sz]ed|anon|player|opponent|unknown|computer|barcode|redacted|hidden|private)[#_-]?\d*$/i;
const HANDLE_RE = /^\d+-S2-\d+-\d+$/i;
// Hangul filler letters count as letters but draw as nothing.
const FILLER_RE = /[\u115F\u1160\u3164\uFFA0]/g;

/**
 * A name a person could recognise, without its clan tag, or `null`. Never a
 * barcode, a placeholder word, a toon handle, text that draws as nothing, or
 * text carrying control, format or bracket characters. Mirrors
 * `readablePlayerName` in `apps/api/src/util/barcodeName.js`.
 *
 * Example: `readablePlayerName("[xy] Mossback")` → `"Mossback"`;
 * `readablePlayerName("IIIIIIIIIIII")` → `null`.
 */
export function readablePlayerName(value: unknown): string | null {
  if (typeof value !== "string" || value.length > MAX_NAME_LENGTH || /[\p{C}\uFFFD]/u.test(value)) {
    return null;
  }
  const name = value.trim().replace(/^\[[^\]]{1,24}\]\s*/, "");
  const key = name.normalize("NFKC").replace(/\s+/gu, "").replace(FILLER_RE, "");
  if (
    !/\p{L}/u.test(key) || isBarcodeName(name) || PLACEHOLDER_RE.test(key) ||
    HANDLE_RE.test(key) || /[<>[\]]/.test(key)
  ) {
    return null;
  }
  return name;
}
