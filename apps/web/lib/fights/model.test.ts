// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import predictions from "./__fixtures__/predictions.json";
import { fightChance, MATCHUPS, measuredTiers, THIN_SAMPLE, type Army, type FightContext, type FightModel, type UpgradeLevels } from "./model";

const model = JSON.parse(readFileSync(new URL("../../public/data/fight-model.json", import.meta.url), "utf8")) as FightModel;
const upgradePatterns = ["Weapons", "Armors", "Shields"];

function levels(upgrades: string[]): UpgradeLevels {
  return [0, 1, 2].map(i => Math.max(0, ...upgrades
    .filter(name => name.includes(upgradePatterns[i]) && /[123]$/.test(name)).map(name => Number(name.at(-1))))) as unknown as UpgradeLevels;
}

function army(value: Record<string, number | undefined>): Army {
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, number] => entry[1] !== undefined));
}

describe("fight model", () => {
  it("matches the offline Python predictions and is invariant to side order", () => {
    for (const sample of predictions) {
      const a = army(sample.a);
      const b = army(sample.b);
      const aUp = levels(sample.aUpgrades);
      const bUp = levels(sample.bUpgrades);
      expect(fightChance(model, a, b, aUp, bUp)).toBeCloseTo(sample.chance, 12);
      expect(fightChance(model, b, a, bUp, aUp)).toBeCloseTo(1 - sample.chance, 12);
    }
  });
  it("marks low-sample units for each matchup", () => {
    for (const matchup of MATCHUPS) {
      const tiers = measuredTiers(model, matchup);
      expect(new Set(tiers.map(row => row.unit)).size).toBe(tiers.length);
      expect(tiers.every(row => (row.count < THIN_SAMPLE) === (row.tier === "Unranked"))).toBe(true);
    }
  });

  it("requires pre-fight context and matches the contextual Python evaluator", () => {
    const contextualModel = JSON.parse(readFileSync(new URL("../../public/data/fight-model-context.json", import.meta.url), "utf8")) as FightModel;
    const samples = JSON.parse(readFileSync(new URL("./__fixtures__/predictions-context.json", import.meta.url), "utf8")) as
      Array<{ a: Army; b: Army; aUpgrades: string[]; bUpgrades: string[]; context: FightContext; chance: number }>;
    expect(contextualModel.requiredContext).toBe(true);
    for (const group of ["close", "other"] as const) {
      expect(contextualModel.confidenceThresholds?.[group]).toBeGreaterThanOrEqual(0.5);
      expect(contextualModel.confidenceThresholds?.[group]).toBeLessThanOrEqual(1);
    }
    for (const { a, b, aUpgrades, bUpgrades, context, chance } of samples) {
      expect(fightChance(contextualModel, a, b, levels(aUpgrades), levels(bUpgrades))).toBeNull();
      expect(fightChance(contextualModel, a, b, levels(aUpgrades), levels(bUpgrades), context)).toBeCloseTo(chance, 12);
    }
  });
});
