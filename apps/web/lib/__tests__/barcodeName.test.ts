import { describe, expect, it } from "vitest";
import fixture from "../../../../shared/fixtures/barcode-names.json";
import { barcodeKey, isBarcodeName } from "../barcodeName";
import { readablePlayerName } from "../readablePlayerName";
import { isBarcodeName as fromSc2Pulse } from "../sc2pulse";

describe("shared barcode-name fixture", () => {
  it("covers both outcomes", () => {
    expect(fixture.cases.filter(row => row.barcode).length).toBeGreaterThan(20);
    expect(fixture.cases.filter(row => !row.barcode).length).toBeGreaterThan(10);
    expect(fixture.cases.filter(row => typeof row.readable === "string").length).toBeGreaterThan(10);
    expect(fixture.cases.filter(row => !row.barcode && row.readable === null).length).toBeGreaterThan(10);
  });

  it.each(fixture.cases)("$why", ({ name, barcode, key, readable }) => {
    expect(isBarcodeName(name)).toBe(barcode);
    expect(barcodeKey(name)).toBe(key);
    expect(readablePlayerName(name)).toBe(readable);
  });

  it("gives a readable name the same key, keeps it readable and never calls it a barcode", () => {
    for (const { key, barcode, readable } of fixture.cases) {
      if (barcode) expect(readable).toBeNull();
      if (readable === null) continue;
      expect(isBarcodeName(readable)).toBe(false);
      expect(barcodeKey(readable)).toBe(key);
      expect(readablePlayerName(readable)).toBe(readable);
    }
  });

  it("is the detector every older import path reaches", () => {
    expect(fromSc2Pulse).toBe(isBarcodeName);
  });
});
