// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { MATCHUPS, measuredTiers, THIN_SAMPLE, type FightModel } from "./model";

const model = JSON.parse(readFileSync(new URL("../../public/data/fight-model.json", import.meta.url), "utf8")) as FightModel;

describe("measured tiers", () => {
  it("marks low-sample units for each matchup", () => {
    for (const matchup of MATCHUPS) {
      const tiers = measuredTiers(model, matchup);
      expect(new Set(tiers.map(row => row.unit)).size).toBe(tiers.length);
      expect(tiers.every(row => (row.count < THIN_SAMPLE) === (row.tier === "Unranked"))).toBe(true);
    }
  });
});
