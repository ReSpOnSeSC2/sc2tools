export const MATCHUPS = ["TvT", "TvP", "TvZ", "PvP", "PvZ", "ZvZ"] as const;
export type Matchup = (typeof MATCHUPS)[number];
export type Army = Record<string, number>;
export type UpgradeLevels = readonly [number, number, number];
export type FightContext = { elapsedSeconds: number; aMmr: number; bMmr: number; aRace: Race; bRace: Race };
type ConfidenceEvaluation = { accuracy: number | null; coverage: number | null; overall: number | null };
type TreeNode = [score: number] | [feature: number, threshold: number, left: number, right: number];
type TierRow = [unit: string, fights: number, score: number];

export type FightModel = {
  version: 2;
  source: string;
  fightCount: number;
  accuracy: number;
  closeAccuracy: number;
  otherAccuracy?: number;
  confidenceThreshold: number;
  requiredContext?: boolean;
  confidenceThresholds?: { close: number | null; other: number | null };
  confidenceEvaluation?: { close: ConfidenceEvaluation; other: ConfidenceEvaluation; fights: number };
  units: Record<string, { value: number; fights: number }>;
  tiers: Record<Matchup, TierRow[]>;
  intercept: number;
  trees: TreeNode[][];
};

export const RACES = {
  T: { label: "Terran", units: "Marine Marauder Reaper Ghost Hellion Hellbat WidowMine Cyclone SiegeTank Thor VikingFighter Medivac Liberator Banshee Raven Battlecruiser".split(" ") },
  P: { label: "Protoss", units: "Zealot Stalker Sentry Adept HighTemplar DarkTemplar Archon Immortal Colossus Disruptor Phoenix VoidRay Oracle Tempest Carrier Mothership".split(" ") },
  Z: { label: "Zerg", units: "Zergling Baneling Roach Ravager Hydralisk LurkerMP Mutalisk Corruptor BroodLord Infestor SwarmHostMP Viper Ultralisk Queen".split(" ") },
};
export type Race = keyof typeof RACES;
export const TIER_NAMES = ["S", "A", "B", "C", "D", "Unranked"] as const;
export type TierName = (typeof TIER_NAMES)[number];
export const THIN_SAMPLE = 100;
export const UPGRADES = ["Weapons", "Armor", "Shields"] as const;
export const ZERO_UPGRADES: UpgradeLevels = [0, 0, 0];

const FRIENDLY_NAMES: Record<string, string> = { VikingFighter: "Viking", LurkerMP: "Lurker", SwarmHostMP: "Swarm Host" };

export function unitLabel(unit: string) {
  return FRIENDLY_NAMES[unit] ?? unit.replace(/([a-z])([A-Z])/g, "$1 $2");
}

export function armyValue(model: FightModel, army: Army) {
  return Object.keys(model.units).reduce((total, unit) => total + (army[unit] ?? 0) * model.units[unit].value, 0);
}

function estimate(model: FightModel, a: Army, b: Army, aUpgrades: UpgradeLevels, bUpgrades: UpgradeLevels, ratio: number, context?: FightContext) {
  const units = Object.keys(model.units).sort();
  const left = units.map((unit) => (a[unit] ?? 0) * model.units[unit].value / 1000);
  const right = units.map((unit) => (b[unit] ?? 0) * model.units[unit].value / 1000);
  const total = (values: number[]) => values.reduce((sum, value) => sum + value, 0);
  const aTotal = total(left);
  const bTotal = total(right);
  const vector = [
    ...left, ...aUpgrades, ...right, ...bUpgrades, ratio,
    ...left.map((value, index) => value - right[index]),
    ...left.map((value) => value / aTotal), ...right.map((value) => value / bTotal),
    aTotal, bTotal, left.filter(Boolean).length, right.filter(Boolean).length,
    ...aUpgrades.map((value, index) => value - bUpgrades[index]),
  ];
  if (model.requiredContext && context) {
    vector.push(context.elapsedSeconds, context.aMmr, context.bMmr, context.aMmr - context.bMmr,
      ...Array.from("PTZ", (race) => Number(context.aRace === race)),
      ...Array.from("PTZ", (race) => Number(context.bRace === race)));
  }
  let logOdds = model.intercept;
  for (const tree of model.trees) {
    let node = tree[0];
    while (node.length === 4) {
      node = tree[vector[node[0]] <= node[1] ? node[2] : node[3]];
    }
    logOdds += node[0];
  }
  return 1 / (1 + Math.exp(-logOdds));
}

export function fightChance(model: FightModel, a: Army, b: Army, aUpgrades: UpgradeLevels, bUpgrades: UpgradeLevels, context?: FightContext) {
  const aValue = armyValue(model, a);
  const bValue = armyValue(model, b);
  if (!aValue || !bValue || (model.requiredContext &&
    (!context || ![context.elapsedSeconds, context.aMmr, context.bMmr].every(Number.isFinite)))) return null;
  const ratio = Math.log(aValue / bValue);
  const mirrored = context && { elapsedSeconds: context.elapsedSeconds, aMmr: context.bMmr,
    bMmr: context.aMmr, aRace: context.bRace, bRace: context.aRace };
  return (estimate(model, a, b, aUpgrades, bUpgrades, ratio, context)
    + 1 - estimate(model, b, a, bUpgrades, aUpgrades, -ratio, mirrored)) / 2;
}

export function matchupUnits(matchup: Matchup) {
  return [...new Set([...RACES[matchup[0] as Race].units, ...RACES[matchup[2] as Race].units])].sort();
}

export function measuredTiers(model: FightModel, matchup: Matchup) {
  const rows = new Map(model.tiers[matchup].map(([unit, count, score]) => [unit, { count, score }]));
  return matchupUnits(matchup).map((unit) => {
    const { score, count } = rows.get(unit) ?? { score: 0, count: 0 };
    const tier: TierName = count < THIN_SAMPLE ? "Unranked" :
      score >= 1 ? "S" : score >= 0.35 ? "A" : score > -0.35 ? "B" : score > -1 ? "C" : "D";
    return { unit, tier, score, count };
  }).sort((a, b) => b.score - a.score || a.unit.localeCompare(b.unit));
}
