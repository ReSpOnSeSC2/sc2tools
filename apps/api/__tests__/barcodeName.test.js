// @ts-nocheck
"use strict";

const fixture = require("../../../shared/fixtures/barcode-names.json");
const {
  barcodeKey, isBarcodeName, readablePlayerName, shownPlayerName, BARCODE_OR_BLANK_RE, NO_NAME_RE,
} = require("../src/util/barcodeName");
const { isLiveBarcode } = require("../src/util/playerName");
const matcher = require("../src/services/opponentIdentityMatcher");
const { readable } = require("../src/services/opponentPreviousName");

describe("shared barcode-name fixture", () => {
  test("covers both outcomes", () => {
    expect(fixture.cases.filter(row => row.barcode).length).toBeGreaterThan(20);
    expect(fixture.cases.filter(row => !row.barcode).length).toBeGreaterThan(10);
    expect(fixture.cases.filter(row => typeof row.readable === "string").length).toBeGreaterThan(10);
    expect(fixture.cases.filter(row => !row.barcode && row.readable === null).length).toBeGreaterThan(10);
  });

  test.each(fixture.cases)("$why", ({ name, barcode, key, readable: expected, shown = expected }) => {
    expect(isBarcodeName(name)).toBe(barcode);
    expect(barcodeKey(name)).toBe(key);
    expect(readablePlayerName(name)).toBe(expected);
    expect(shownPlayerName(name)).toBe(shown);
  });

  test("every API surface uses the one detector", () => {
    expect(isLiveBarcode).toBe(isBarcodeName);
    expect(matcher.isBarcodeLikeName).toBe(isBarcodeName);
    expect(readable).toBe(readablePlayerName);
  });
});

describe("readablePlayerName", () => {
  test("a barcode is never readable and a readable name is never a barcode", () => {
    for (const { name, barcode } of fixture.cases) {
      if (barcode) expect(readablePlayerName(name)).toBeNull();
      if (readablePlayerName(name) !== null) expect(isBarcodeName(name)).toBe(false);
    }
  });

  test("a readable fixture name keeps its key, stays readable and is never a barcode", () => {
    for (const { key, barcode, readable: expected } of fixture.cases) {
      if (barcode) expect(expected).toBeNull();
      if (expected === null) continue;
      expect(isBarcodeName(expected)).toBe(false);
      expect(barcodeKey(expected)).toBe(key);
      expect(readablePlayerName(expected)).toBe(expected);
    }
  });

  test("returns the name without its clan tag", () => {
    expect(readablePlayerName("[oM] Ember")).toBe("Ember");
    expect(readablePlayerName("  Quartz ")).toBe("Quartz");
    expect(readablePlayerName("\ud558\ub298\ubc14\ub78c")).toBe("\ud558\ub298\ubc14\ub78c");
  });

  test.each([
    "", "   ", "12345", "Player", "player_7", "Unknown", "anonymous", "Computer", "barcode",
    "1-S2-1-1234567", "<oM> Ember", "Em[b]er", "Ember\u200b", "x".repeat(81), null, 7,
    "\u0406\u0406\u0406\u0406", "IIII#1234",
  ])("rejects %p", (value) => {
    expect(readablePlayerName(value)).toBeNull();
  });
});

test.each(["Ember#12 x", "Em\uff03ber", "Ember\uff031 x", "Em\ufe5f7ber"])(
  "a name that still holds a number sign is not shown: %p", (name) => {
    expect(readablePlayerName(name)).toBe(name);
    expect(shownPlayerName(name)).toBeNull();
  });

test("NO_NAME_RE finds labels that name nobody, and leaves every name alone", () => {
  for (const label of [
    "", "  ", "???", "1234", "#12", "Player", "Player 2", "player_7", "OPPONENT#3", "\u3000Player\u30002\u3000", "Hidden-1",
  ]) expect([label, NO_NAME_RE.test(label)]).toEqual([label, true]);
  for (const name of ["Ember", "Ember 2", "Players", "Player 2x", "Unknown Soldier", "4Ember", "\ud558\ub298"]) {
    expect([name, NO_NAME_RE.test(name)]).toEqual([name, false]);
  }
});

describe("BARCODE_OR_BLANK_RE", () => {
  test("passes every barcode in the fixture but the mathematical letters", () => {
    const missed = fixture.cases.filter(({ name, barcode }) => barcode && !BARCODE_OR_BLANK_RE.test(name));
    expect(missed.map(({ why }) => why)).toEqual(["mathematical bold letters"]);
  });

  test("passes a barcode as the rule sees it: clan tag, number, accents and invisible characters", () => {
    for (const value of [
      "", "  ", "IIII", "lIl1i|", "\u2160\uff29\uff4c", " II II ", "[oM] lIlI", "<TaG>IIII", "IIII#1234", "II\u200bII",
      "I\u0301I\u0301", "\u00cd\u00ce\u00cf\u00cc", "\u0407\u0457\u0390", "\u3164\u3000", "[oM]",
    ]) expect(BARCODE_OR_BLANK_RE.test(value)).toBe(true);
    for (const value of ["Illidan", "IIIIa", "Ember", "[oM] Ember", "Ember#1", "IIII#12a", "[a][b]II"]) {
      expect(BARCODE_OR_BLANK_RE.test(value)).toBe(false);
    }
  });

  /** Every character, alone and inside a barcode, with and without the parts the rule strips. */
  const everyCharacter = function* () {
    for (let code = 1; code <= 0x10ffff; code += code === 0xd7ff ? 0x801 : 1) yield String.fromCodePoint(code);
  };

  test("never passes a name with a character that is neither a stroke nor nothing", () => {
    const readable = [];
    for (const character of everyCharacter()) {
      if (!BARCODE_OR_BLANK_RE.test(character)) continue;
      // Next to a stroke, so that a character the rule reads as nothing still makes a barcode.
      if (!isBarcodeName(`I${character}I`)) readable.push(character.codePointAt(0).toString(16));
    }
    expect(readable).toEqual([]);
  });

  test("knows every stroke a player name can hold", () => {
    const unknown = [];
    for (const character of everyCharacter()) {
      if (isBarcodeName(character) && !BARCODE_OR_BLANK_RE.test(character)) unknown.push(character);
    }
    // Raised, lowered, circled and mathematical letters, Roman numerals of two strokes and drawing signs.
    expect(unknown.filter((character) => /[\p{L}\p{N}]/u.test(character) && character.normalize("NFD") !== character)).toEqual([]);
    expect(unknown).toHaveLength(90);
  });

  test("a very long name is decided at once", () => {
    const started = Date.now();
    for (const value of [" ".repeat(50000) + "x", "I".repeat(50000) + "x", "[".repeat(50000), "<".repeat(50000) + ">"]) {
      expect(BARCODE_OR_BLANK_RE.test(value)).toBe(false);
    }
    expect(Date.now() - started).toBeLessThan(1000);
  });

  test("never hides a readable name", () => {
    for (const { name } of fixture.cases) {
      if (typeof name === "string" && readablePlayerName(name)) expect(BARCODE_OR_BLANK_RE.test(name)).toBe(false);
    }
  });
});
