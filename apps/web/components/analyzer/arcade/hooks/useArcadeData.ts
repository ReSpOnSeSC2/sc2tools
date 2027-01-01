"use client";

import { useMemo } from "react";
import { isBarcodeName } from "@/lib/barcodeName";
import { useApi } from "@/lib/clientApi";
import { useSessionPolicy } from "@/lib/session-policy";
import { useCustomBuildCatalog } from "@/components/builds/useCustomBuildCatalog";
import {
  useAnalysisGames,
  type AnalysisApiGame,
} from "./useAnalysisGames";
import type {
  ArcadeBuild,
  ArcadeCommunityBuild,
  ArcadeCustomBuild,
  ArcadeDataset,
  ArcadeGame,
  ArcadeOpponent,
  ArcadeSummary,
  ArcadeUnitStats,
  ArcadeUnitStatsRead,
} from "../types";

interface ApiOpp {
  pulseId: string;
  /** Canonical sc2pulse numeric character id; populated post-ingest. */
  pulseCharacterId?: string | null;
  /** Resolved sc2pulse display name; overrides barcode `name`. */
  displayName?: string | null;
  /** The names the opponents list shows as "Revealed as" and "Confirmed as". */
  revealedName?: string | null;
  globalIdentity?: { displayName?: string | null } | null;
  name?: string;
  displayNameSample?: string;
  wins: number;
  losses: number;
  games?: number;
  gameCount?: number;
  winRate: number;
  lastPlayed?: string | null;
  lastSeen?: string | null;
}

/** /v1/opponents response — wrapped page with items[]. */
interface ApiOppPage {
  items: ApiOpp[];
  nextBefore?: string | null;
}

/**
 * The wire shape of /v1/games is a Mongo-document projection produced
 * by the agent — see apps/api/src/validation/gameRecord.js. The agent
 * canonicalised on camelCase (`durationSec`, `macroScore`) and nests
 * the opponent race under `opponent.race`, but historic SPA code
 * standardised on `duration` / `macro_score` / `oppRace` (the
 * ArcadeGame type). We normalise on read so the arcade modes don't
 * have to know about either naming.
 */
type ApiGame = AnalysisApiGame;

export function normaliseGame(g: ApiGame): ArcadeGame {
  const duration =
    typeof g.duration === "number" ? g.duration : g.durationSec;
  const macroScore =
    typeof g.macro_score === "number"
      ? g.macro_score
      : typeof g.macroScore === "number"
        ? g.macroScore
        : null;
  const oppRace = g.oppRace || g.opponent?.race || undefined;
  // The agent persists opponent strategy + pulseId nested under
  // `opponent.{strategy,pulseId}` (see apps/agent/.../replay_pipeline.py
  // line ~570-578). Historic SPA code reads them as top-level
  // `opp_strategy` / `oppPulseId` — Buildle's opponent-opener question
  // and every per-opponent lookup (timesPlayed, careerWR) need these.
  // Without the lift, oppOpener returns null for every game and the
  // case-file generator falls through to "couldn't build today".
  const oppStrategy =
    g.opp_strategy ??
    (g.opponent && typeof g.opponent === "object"
      ? ((g.opponent as { strategy?: string | null }).strategy ?? null)
      : null);
  const oppPulseId =
    g.oppPulseId ??
    (g.opponent && typeof g.opponent === "object"
      ? ((g.opponent as { pulseId?: string }).pulseId ?? undefined)
      : undefined);
  return {
    ...g,
    duration,
    macro_score: macroScore,
    oppRace,
    opp_strategy: oppStrategy,
    oppPulseId,
  };
}

interface ApiSummary {
  totals?: {
    wins?: number;
    losses?: number;
    total?: number;
    winRate?: number;
  };
}

interface ApiCommunityBuilds {
  items: Array<{
    slug: string;
    title: string;
    matchup?: string;
    votes: number;
    build?: { race?: string };
  }>;
}

interface ApiSeasons {
  mapPool?: string[];
}

interface ApiMap {
  name: string;
  wins: number;
  losses: number;
  total: number;
  winRate: number;
}

/**
 * One row of the opponents list as Arcade modes read it. A barcode takes the
 * readable name its row is confirmed or revealed as, where it has one. An
 * opponent with a readable name keeps that name.
 *
 * Example: a row named `IIIIIIII` and revealed as `DemoNimbus` gives
 * `{ name: "IIIIIIII", displayName: "DemoNimbus", … }`.
 */
export function normaliseOpponent(o: ApiOpp): ArcadeOpponent {
  const total = o.wins + o.losses;
  const userWr = o.winRate ?? (total > 0 ? o.wins / total : 0);
  const name = o.name || o.displayNameSample || "(unknown)";
  const known = isBarcodeName(name) ? o.globalIdentity?.displayName?.trim() || o.revealedName?.trim() : null;
  return {
    pulseId: o.pulseId,
    pulseCharacterId: o.pulseCharacterId ?? null,
    name,
    displayName: o.displayName || known || null,
    wins: o.wins,
    losses: o.losses,
    games: o.games ?? o.gameCount ?? total,
    userWinRate: userWr,
    opponentWinRate: total > 0 ? 1 - userWr : 0,
    lastPlayed: o.lastPlayed || o.lastSeen || null,
  };
}

/** /v1/maps groups by map under `name`; Arcade modes consume `map`. */
export function normaliseMap(row: ApiMap): ArcadeDataset["maps"][number] {
  return {
    map: row.name,
    wins: row.wins,
    losses: row.losses,
    total: row.total,
    winRate: row.winRate,
  };
}

/**
 * useArcadeData — fans out the bundle of GETs every Arcade surface
 * needs and folds them into a single ArcadeDataset. Ordinary API reads
 * remain memoised, while the analyzer-scoped replay provider keeps exactly
 * one current flattened snapshot for Daily Pulse and Arcade.
 *
 * Every consumer of an array-shaped field is guarded by
 * `Array.isArray()`: the analyzer SPA spans many API versions and a
 * future shape change should NOT crash the whole Arcade tab. Empty
 * dataset surfaces empty-state cards in each mode; that's the
 * intended graceful-degradation path.
 */
export function useArcadeData(): {
  data: ArcadeDataset | null;
  /** Stable while only session policy metadata changes. */
  baseData: ArcadeDataset | null;
  loading: boolean;
  error: string | null;
  retrySessionPolicy: () => Promise<unknown>;
  /** Optional only for older narrow fixtures; the real hook always supplies it. */
  unitStatsRead?: ArcadeUnitStatsRead;
} {
  // /v1/opponents returns { items, nextBefore }, not a bare array.
  const opp = useApi<ApiOppPage>("/v1/opponents?limit=500");
  // Arcade modes aggregate histograms over the user's complete history, up
  // to the established 20k ceiling. The shared hook obtains it as narrowly
  // projected cursor pages instead of one enormous general-games response.
  const gamesA = useAnalysisGames();
  const session = useSessionPolicy();
  // /v1/builds, /v1/matchups, /v1/maps return bare arrays.
  const builds = useApi<ArcadeBuild[]>("/v1/builds");
  // /v1/matchups returns rows of shape `{ name: "vs P", wins, losses,
  // total }` (see apps/api/src/services/aggregations.js matchupFacet).
  // The SPA's `ArcadeDataset.matchups` type uses `name` + `oppRace`;
  // we normalise the wire rows on read.
  const matchups = useApi<
    Array<{ name: string; wins: number; losses: number; total: number; winRate?: number }>
  >("/v1/matchups");
  const maps = useApi<ApiMap[]>("/v1/maps");
  // /v1/summary returns { totals: { wins, losses, total, winRate }, ... }.
  const summary = useApi<ApiSummary>("/v1/summary");
  const custom = useCustomBuildCatalog();
  // Arcade-universe endpoint: balanced top-N-per-matchup so the Stock
  // Market spans every matchup (PvP/PvT/PvZ/TvP/TvT/TvZ/ZvP/ZvT/ZvZ +
  // unclassified). The default `?sort=top` over /v1/community/builds
  // collapses to whichever race dominates vote counts — Protoss-heavy
  // communities would crowd Zerg/Terran builds out of the top 100
  // entirely, hiding the entire ZvX/TvX side of the market.
  const community = useApi<ApiCommunityBuilds>(
    "/v1/community/arcade-universe?perMatchup=12",
  );
  const seasons = useApi<ApiSeasons>("/v1/seasons");
  // /v1/arcade/unit-stats — bounded aggregate over the user's recent
  // game_details. Keep its readiness separate so other modes remain usable;
  // pending/failed detail reads must not become Unit Profile's data gate.
  const unitStats = useApi<ArcadeUnitStats>("/v1/arcade/unit-stats");
  const unitStatsLoading = (!unitStats.data && !unitStats.error)
    || Boolean(unitStats.isValidating && unitStats.error);

  const loading =
    opp.isLoading ||
    gamesA.isLoading ||
    builds.isLoading ||
    matchups.isLoading ||
    maps.isLoading ||
    summary.isLoading ||
    custom.isLoading ||
    community.isLoading ||
    seasons.isLoading;

  const error =
    opp.error?.message ||
    gamesA.error?.message ||
    builds.error?.message ||
    matchups.error?.message ||
    maps.error?.message ||
    summary.error?.message ||
    custom.error?.message ||
    community.error?.message ||
    seasons.error?.message ||
    null;

  const baseData = useMemo<ArcadeDataset | null>(() => {
    if (loading || error) return null;
    const oppRaw = Array.isArray(opp.data?.items) ? opp.data!.items : [];
    const opps: ArcadeOpponent[] = oppRaw.map(normaliseOpponent);
    const buildsList: ArcadeBuild[] = Array.isArray(builds.data)
      ? builds.data
      : [];
    const summaryOut: ArcadeSummary | null = summary.data?.totals
      ? {
          totalGames: summary.data.totals.total ?? 0,
          wins: summary.data.totals.wins ?? 0,
          losses: summary.data.totals.losses ?? 0,
          winRate: summary.data.totals.winRate ?? 0,
        }
      : null;
    const customList: ArcadeCustomBuild[] = Array.isArray(custom.data?.items)
      ? custom.data!.items.map((c) => ({
          slug: c.slug,
          name: c.name,
          race: c.race,
          vsRace: c.vsRace,
        }))
      : [];
    const communityList: ArcadeCommunityBuild[] = Array.isArray(
      community.data?.items,
    )
      ? community.data!.items.map((c) => ({
          slug: c.slug,
          title: c.title,
          matchup: c.matchup,
          votes: c.votes,
          race: c.build?.race,
        }))
      : [];
    return {
      games: Array.isArray(gamesA.items)
        ? gamesA.items.map(normaliseGame)
        : [],
      opponents: opps,
      builds: buildsList,
      customBuilds: customList,
      communityBuilds: communityList,
      matchups: Array.isArray(matchups.data)
        ? matchups.data.map((m) => {
            // API names are "vs P" / "vs T" / "vs Z" / "vs Unknown".
            // Pull the race letter off position 3 ("vs <X>") and only
            // tag P/T/Z; everything else is null (e.g. "vs Unknown",
            // legacy "Random" payloads).
            const letter = m.name?.startsWith("vs ")
              ? m.name.charAt(3).toUpperCase()
              : "";
            const oppRace =
              letter === "P" || letter === "T" || letter === "Z"
                ? (letter as "P" | "T" | "Z")
                : null;
            return {
              name: m.name,
              oppRace,
              wins: m.wins ?? 0,
              losses: m.losses ?? 0,
              total: m.total ?? 0,
              winRate:
                typeof m.winRate === "number"
                  ? m.winRate
                  : m.total
                    ? (m.wins ?? 0) / m.total
                    : 0,
            };
          })
        : [],
      maps: Array.isArray(maps.data) ? maps.data.map(normaliseMap) : [],
      summary: summaryOut,
      mapPool: Array.isArray(seasons.data?.mapPool) ? seasons.data!.mapPool : [],
      unitStats:
        unitStats.data && typeof unitStats.data === "object"
          ? {
              scannedGames: Number(unitStats.data.scannedGames) || 0,
              builtByUnit:
                unitStats.data.builtByUnit &&
                typeof unitStats.data.builtByUnit === "object"
                  ? unitStats.data.builtByUnit
                  : {},
              totalUnitsLost: Number(unitStats.data.totalUnitsLost) || 0,
              lostGames: Number(unitStats.data.lostGames) || 0,
            }
          : null,
    };
  }, [
    loading,
    error,
    opp.data,
    gamesA.items,
    builds.data,
    matchups.data,
    maps.data,
    summary.data,
    custom.data,
    community.data,
    seasons.data,
    unitStats.data,
  ]);

  // Keep unrelated rounds independent of policy arrival/retry. The base
  // mapping is stable until actual corpus/aggregate input changes.
  const data = useMemo<ArcadeDataset | null>(() => baseData ? {
    ...baseData, sessionPolicy: session.policy,
    sessionPolicyError: session.loading ? "Loading session settings. Try this quiz again shortly." : session.error,
  } : null, [baseData, session.policy, session.error, session.loading]);
  return { data, baseData, loading, error, retrySessionPolicy: () => session.retry(),
    unitStatsRead: { loading: unitStatsLoading,
      error: unitStatsLoading || !unitStats.error ? null
        : unitStats.error.message || "Your unit history couldn't load. Try again.",
      // SWR retains a failed retry in error. Handle the action's rejection so
      // it remains a retryable UI state, not an unhandled event promise.
      retry: async () => { try { return await unitStats.mutate(); } catch { return undefined; } },
    } };
}
