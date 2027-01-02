import { expect, test } from "vitest";
import fixture from "../../../../../shared/fixtures/barcode-names.json";
import { isBarcodeName } from "@/lib/barcodeName";
import { resolveLiveOpponent, resolveLiveOpponentMmr } from "../liveGameOpponentMmr";
import type { LiveGameEnvelope } from "../types";

const TOON = "1-S2-1-4242";
// A ladder profile found by name alone. For a barcode it can be anyone's.
const PROFILE = { mmr: 6100, league: "Master", confidence: 1 };
const NAMES = fixture.cases.flatMap(row => (typeof row.name === "string" ? [row.name] : []));
const DECORATED_BARCODES = [
  "IIIIIIIIIIII",
  "[xy] IIIIIIII",
  "[xy]lIlIlIlI",
  "<xy> IIIIIIII",
  "IIIIIIII#1234",
  " [xy] lIlIlIlI#77 ",
  "IIII\u200bIIII",
  "\uff29\uff29\uff29\uff29",
  "\u0406\u0406\u0456\u0456",
  "\u00cd\u00cc\u00ce\u00cf",
];

function envelope(extra: Partial<LiveGameEnvelope> = {}): LiveGameEnvelope {
  return { type: "liveGameState", phase: "match_loading", capturedAt: 1, ...extra };
}

test("calls a live name a barcode exactly when the shared detector does", () => {
  expect(NAMES.length).toBeGreaterThan(90);
  for (const name of NAMES) {
    const { barcode } = resolveLiveOpponent(envelope({ opponent: { name } }));
    expect(barcode, JSON.stringify(name)).toBe(isBarcodeName(name));
  }
});

test("judges the saved name the same way when the live name is missing", () => {
  for (const name of NAMES) {
    const result = resolveLiveOpponent(envelope({ streamerHistory: { oppName: name } }));
    expect(result.barcode, JSON.stringify(name)).toBe(isBarcodeName(name));
    expect(result.enriched).toBe(false);
    expect(result.history).toBeUndefined();
  }
});

test("judges the live name first when the saved name is a different one", () => {
  const readable = { name: "Mossback", profile: PROFILE };
  const stale = { oppName: "IIIIIIII", oppMmr: 4800 };
  expect(resolveLiveOpponent(envelope({ opponent: readable, streamerHistory: stale })))
    .toMatchObject({ barcode: false, enriched: false, mmr: 6100 });
  const barcode = { name: "IIIIIIII", profile: PROFILE };
  const other = { oppName: "Mossback", oppMmr: 4300 };
  expect(resolveLiveOpponent(envelope({ opponent: barcode, streamerHistory: other })))
    .toMatchObject({ barcode: true, enriched: false, mmr: null });
});

test("has no strip of its own, so odd shapes get the shared detector's answer", () => {
  // The hand-written regexes this file used to carry called all of these barcodes.
  const odd = ["[tag-that-is-far-too-long-to-be-a-clan] IIII", "[ab][cd] IIII", "IIII#12#34"];
  for (const name of [...odd, "[] IIII", "<ab> IIII#5", "[ab] <cd> IIII"]) {
    const { barcode } = resolveLiveOpponent(envelope({ opponent: { name } }));
    expect(barcode, name).toBe(isBarcodeName(name));
  }
  expect(odd.map(name => isBarcodeName(name))).toEqual([false, false, false]);
});

test("ignores a ladder profile found by name for every decorated barcode", () => {
  for (const name of DECORATED_BARCODES) {
    const result = resolveLiveOpponent(envelope({ opponent: { name, profile: PROFILE } }));
    expect(result, JSON.stringify(name)).toMatchObject({ barcode: true, mmr: null, league: "" });
  }
});

test("still shows a rating observed in the match itself for a barcode", () => {
  const opponent = { name: "[xy] IIIIIIII#1234", mmr: 5200, profile: PROFILE };
  expect(resolveLiveOpponent(envelope({ opponent }))).toMatchObject({ barcode: true, mmr: 5200, league: "" });
  expect(resolveLiveOpponentMmr(envelope({ opponent }))).toBe(5200);
});

test("keeps the ladder profile for readable names, tagged or not", () => {
  for (const name of ["Mossback", "[xy] Mossback", "Mossback#77", "lIlIlIlIx", "Illume"]) {
    const result = resolveLiveOpponent(envelope({ opponent: { name, profile: PROFILE } }));
    expect(result, name).toMatchObject({ barcode: false, mmr: 6100, league: "Master" });
  }
});

test("compares saved history with the full barcode name, decorations included", () => {
  const saved = { oppName: "[xy] IIIIIIII", oppPulseId: TOON, oppMmr: 4800 };
  const own = { name: "[xy] IIIIIIII", toonHandle: TOON };
  const same = resolveLiveOpponent(envelope({ opponent: own, streamerHistory: saved }));
  expect(same).toMatchObject({ barcode: true, enriched: true, mmr: 4800 });
  expect(same.history).toBe(saved);
  for (const name of ["IIIIIIII", "[ab] IIIIIIII", "[xy] IIIIIIII#12", "[xy] iiiiiiii"]) {
    const opponent = { name, toonHandle: TOON };
    const other = resolveLiveOpponent(envelope({ opponent, streamerHistory: saved }));
    expect(other, name).toMatchObject({ barcode: true, enriched: false, mmr: null });
    expect(other.history).toBeUndefined();
  }
});

test("needs the account handle before a barcode gets its saved history", () => {
  const saved = { oppName: "IIIIIIII#1234", oppMmr: 4800 };
  const opponent = { name: "IIIIIIII#1234" };
  const result = resolveLiveOpponent(envelope({ opponent, streamerHistory: saved }));
  expect(result).toMatchObject({ barcode: true, enriched: true, mmr: null });
  expect(result.history).toBeUndefined();
});

test("matches saved history for a readable name without regard to case", () => {
  const saved = { oppName: "mossback", oppMmr: 4300 };
  const result = resolveLiveOpponent(envelope({ opponent: { name: "Mossback" }, streamerHistory: saved }));
  expect(result).toMatchObject({ barcode: false, enriched: true, mmr: 4300 });
  expect(result.history).toBe(saved);
});

test("returns an empty answer when there is no live game", () => {
  for (const liveGame of [null, undefined, envelope()]) {
    expect(resolveLiveOpponent(liveGame)).toEqual({
      mmr: null, league: "", barcode: false, history: undefined, enriched: false,
    });
    expect(resolveLiveOpponentMmr(liveGame)).toBeNull();
  }
});
