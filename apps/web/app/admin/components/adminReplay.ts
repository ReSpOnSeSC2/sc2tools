import type { GameBuildOrderEvent, GameBuildOrderResponse } from "@/components/analyzer/game/types";
import type {
  MacroBreakdownData, ProductionBuildingRecord, StatsEvent, SupplyBlockWindow, UnitTimelineEntry,
} from "@/components/analyzer/macro/MacroBreakdownPanel.types";
import { coerceRace } from "@/lib/race";
import { getUnitCost } from "@/lib/sc2-units";
import type { AdminGameVsOpponentRow } from "./adminTypes";

type Participant = {
  pid: number;
  teamId?: number | null;
  name: string;
  race: string;
  side: "me" | "opp" | "other";
  events?: GameBuildOrderEvent[];
  stats_events?: StatsEvent[];
  unit_timeline?: UnitTimelineEntry[];
  production_buildings?: ProductionBuildingRecord[];
};

export type AdminBuildResponse = Partial<GameBuildOrderResponse> & {
  my_name?: string | null;
  game_version?: string | null;
  game_build?: number | null;
  date?: string | null;
  match_format?: string | null;
  player_count?: number | null;
  players?: Participant[];
};

export type ReplayPlayer = {
  pid: number;
  teamId?: number | null;
  side: Participant["side"];
  name: string;
  race: string | null;
  strategy?: string | null;
  status?: GameBuildOrderResponse["my_status"];
  unavailableReason?: string;
  events?: GameBuildOrderEvent[];
  samples: StatsEvent[];
  timeline?: UnitTimelineEntry[];
  buildings?: ProductionBuildingRecord[];
  blocks?: SupplyBlockWindow[];
};

export function adminGameFormat(format?: string | null, count?: number | null) {
  if (format === "team") return count ? `Team game · ${count} players` : "Team game";
  if (format === "ffa") return count ? `Free-for-all · ${count} players` : "Free-for-all";
  if (format === "other") return count ? `Custom · ${count} players` : "Custom";
  if (count && count > 2) return `${count} players`;
  if (format === "1v1" || count === 2) return "1v1";
  return null;
}

/** A single matchup is misleading for teams and FFAs, even with two known races. */
export function adminMatchup(game: AdminGameVsOpponentRow) {
  const format = adminGameFormat(game.matchFormat, game.playerCount);
  if (format && format !== "1v1") return format;
  return `${(game.myRace || "?")[0]}v${(game.opponent.race || "?")[0]}`;
}

function raceOf(...values: (string | null | undefined)[]) {
  const races = values.filter((value) => value && /^[PTZR]/i.test(value)).map(value => coerceRace(value));
  return races.find(race => race !== "Random") ?? races[0] ?? null;
}

function playerName(...values: unknown[]) {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

/** Don't silently reassign events to a player by race. If every identifiable
 * step contradicts the recorded race, exclude that log from both views. */
function conflictsWithRace({ race, events }: ReplayPlayer) {
  if (!race || race === "Random" || !events?.length) return false;
  let known = false;
  for (const event of events) {
    const faction = raceOf(event.race, getUnitCost(event.name)?.race);
    if (!faction || faction === "Random") continue;
    if (faction === race) return false;
    known = true;
  }
  return known;
}

/** The pair has dedicated legacy fields. Additional players have independent
 * streams keyed by replay PID. Names and races can be identical across slots. */
export function replayRoster(game: AdminGameVsOpponentRow, build?: AdminBuildResponse, macro?: MacroBreakdownData) {
  const players = build?.players ?? [];
  const owner = players.find(p => p.side === "me");
  const other = players.find(p => p.side === "opp");
  const format = build?.match_format ?? game.matchFormat;
  const count = build?.player_count ?? game.playerCount ?? (players.length || null);
  const multi = format === "team" || format === "ffa" || (count ?? 0) > 2;
  const legacy = multi && !players.length;
  const stats = macro?.player_stats;
  const me: ReplayPlayer = {
    side: "me", pid: owner?.pid ?? 1, teamId: owner?.teamId,
    name: playerName(owner?.name, stats?.me?.name, build?.my_name) || "Replay owner",
    race: raceOf(owner?.race, build?.my_race, stats?.me?.race, macro?.race, game.myRace),
    strategy: build?.my_build, events: build?.events, status: build?.my_status,
    samples: macro?.stats_events ?? [], timeline: macro?.unit_timeline,
    buildings: macro?.production_buildings, blocks: macro?.raw?.supply_block_windows,
  };
  const opp: ReplayPlayer = {
    side: "opp", pid: other?.pid ?? 2, teamId: other?.teamId,
    name: playerName(other?.name, build?.opponent, stats?.opponent?.name, game.opponent.displayName)
      || (multi ? "Second player" : "Opponent"),
    race: raceOf(other?.race, build?.opp_race, stats?.opponent?.race, game.opponent.race),
    // Older agents merged all non-owner PIDs into this one log. The macro
    // samples were already PID-specific, so they can still be compared.
    strategy: legacy ? null : build?.opp_strategy, events: legacy ? undefined : build?.opp_events,
    status: legacy ? "not_extracted" : build?.opp_status,
    samples: macro?.opp_stats_events ?? [], timeline: macro?.unit_timeline,
    buildings: macro?.opp_production_buildings, blocks: macro?.raw?.opp_supply_block_windows,
  };
  const extras = players.filter(p => p.side === "other").map((p): ReplayPlayer => ({
    side: p.side, pid: p.pid, teamId: p.teamId, name: playerName(p.name) || `Player ${p.pid}`,
    race: raceOf(p.race), events: p.events, samples: p.stats_events ?? [],
    timeline: p.unit_timeline, buildings: p.production_buildings,
  }));
  const roster = [me, opp, ...extras];
  const names = roster.map(p => p.name);
  for (const player of roster) {
    if (names.indexOf(player.name) !== names.lastIndexOf(player.name)) player.name += ` (P${player.pid})`;
    if (player.status === "not_extracted" && !player.events?.length) player.events = undefined;
    if (conflictsWithRace(player)) {
      player.unavailableReason = `The saved steps don’t match ${player.name}’s recorded race (${player.race}). Reprocess the original replay to verify this build.`;
      player.events = undefined;
      player.strategy = null;
      player.status = "not_extracted";
    }
  }
  roster.sort((a, b) => (a.teamId ?? 0) - (b.teamId ?? 0) || a.pid - b.pid);
  return { me, opp, roster, legacy, multi, format: adminGameFormat(format, count) };
}

/** Remap both participants to the chart's left and right slots. Carry the
 * prior roster across staggered samples, never a future tick or another PID. */
export function comparisonTimeline(left: ReplayPlayer, right: ReplayPlayer) {
  if (left.side === "me" && right.side === "opp") return left.timeline;
  const ticks = new Map<number, UnitTimelineEntry>();
  for (const [slot, player] of [["my", left], ["opp", right]] as const) {
    for (const tick of player.timeline ?? []) {
      const entry = ticks.get(tick.time) ?? { time: tick.time };
      entry[slot] = player.side === "opp" ? tick.opp : tick.my;
      ticks.set(tick.time, entry);
    }
  }
  const timeline = [...ticks.values()].sort((a, b) => a.time - b.time);
  for (let i = 1; i < timeline.length; i++) {
    timeline[i].my ??= timeline[i - 1].my;
    timeline[i].opp ??= timeline[i - 1].opp;
  }
  return timeline;
}
