export const MATCHUPS = ["TvT", "TvP", "TvZ", "PvP", "PvZ", "ZvZ"] as const;
export type Matchup = (typeof MATCHUPS)[number];
type TierRow = [unit: string, fights: number, score: number];

export type FightModel = {
  version: 2;
  source: string;
  fightCount: number;
  tiers: Record<Matchup, TierRow[]>;
};

const RACE_UNITS = {
  T: "Marine Marauder Reaper Ghost Hellion Hellbat WidowMine Cyclone SiegeTank Thor VikingFighter Medivac Liberator Banshee Raven Battlecruiser".split(" "),
  P: "Zealot Stalker Sentry Adept HighTemplar DarkTemplar Archon Immortal Colossus Disruptor Phoenix VoidRay Oracle Tempest Carrier Mothership".split(" "),
  Z: "Zergling Baneling Roach Ravager Hydralisk LurkerMP Mutalisk Corruptor BroodLord Infestor SwarmHostMP Viper Ultralisk Queen".split(" "),
};
type Race = keyof typeof RACE_UNITS;
export const TIER_NAMES = ["S", "A", "B", "C", "D", "Unranked"] as const;
export type TierName = (typeof TIER_NAMES)[number];
export const THIN_SAMPLE = 100;

const FRIENDLY_NAMES: Record<string, string> = { VikingFighter: "Viking", LurkerMP: "Lurker", SwarmHostMP: "Swarm Host" };

export function unitLabel(unit: string) {
  return FRIENDLY_NAMES[unit] ?? unit.replace(/([a-z])([A-Z])/g, "$1 $2");
}

export function matchupUnits(matchup: Matchup) {
  return [...new Set([...RACE_UNITS[matchup[0] as Race], ...RACE_UNITS[matchup[2] as Race]])].sort();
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
