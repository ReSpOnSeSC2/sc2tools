import { opponentRace, opponentRegion } from "@/lib/opponentPresentation";
import type { IdentityCandidate, OpponentIdentityCandidatesResponse } from "./OpponentIdentityCandidates.types";
import { formatUnitType, hasAssignmentTiming } from "./opponentFingerprintMetrics";
import { displayName, nameKey } from "./opponentIdentityNameRecords";

function regionCode(value: unknown) {
  if (typeof value !== "string") return null;
  const region = value.trim().toUpperCase();
  return region === "SEA" ? region : opponentRegion({ region, pulseId: "" });
}

/** Only the roster can establish links. Keep the scoring region first even
 * when the dossier link points at another character within the same group. */
export function linkedRegions({ region, linkedRegions: regions }: IdentityCandidate) {
  if (!Array.isArray(regions) || regions.length < 2 || regions.length > 6) return null;
  const codes = regions.map(regionCode);
  if (!codes.every((code): code is string => !!code) || new Set(codes).size !== codes.length) return null;
  const shown = regionCode(region);
  return !shown || codes.includes(shown) ? codes : null;
}

function validGap(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}

function sharedAssignment(unitType: string, slots: number[]) {
  if (typeof unitType !== "string" || !/^[A-Za-z][A-Za-z0-9 ]{0,63}$/.test(unitType)
    || !Array.isArray(slots) || slots.length < 3 || slots.length > 10
    || !slots.every((slot, index) => Number.isInteger(slot) && slot >= 0 && slot <= 9
      && (!index || slot > slots[index - 1]))) return null;
  const first = slots[0], last = slots[slots.length - 1];
  const groups = last - first === slots.length - 1 ? `${first}–${last}` : slots.join(", ");
  return { unit: formatUnitType(unitType), groups };
}

/** A shared name alone changes only the wording. Never merge profiles or
 * issue a lead. Only the server can compare the two candidates directly. */
export function regionalComparison(data: OpponentIdentityCandidatesResponse, stale: boolean) {
  const { assessment, candidates, eligibility, scope } = data;
  if (stale || data.status !== "ready" || data.mode === "aliases" || !eligibility?.eligible || !eligibility.isBarcode
    || (assessment?.status !== "ambiguous" && assessment?.status !== "insufficient")
    || assessment.matchQuality === "unlikely") return null;
  const [first, second, third] = candidates ?? [];
  const name = displayName(first?.name);
  if (!name || first.rank !== 1 || second?.rank !== 2 || nameKey(name) !== nameKey(displayName(second.name))) return null;

  const pair = assessment.regionalPair;
  const pool = scope?.community;
  const sameName = { name, pair: null };
  if (!pair || first.routinePriority || first.linkedRegions?.length || second.linkedRegions?.length
    || pool?.status !== "searched" || !(pool.compared >= 2) || pool.openingSeconds != null
    || data.insufficiency?.code === "database_unavailable" || hasAssignmentTiming(candidates)) return sameName;
  const a = regionCode(first.region), b = regionCode(second.region);
  const race = opponentRace(data.target.race ?? data.target.raceCode);
  const assignment = sharedAssignment(pair.unitType, pair.slots);
  if (!a || !b || a === b || !assignment || (first.pulseId && first.pulseId === second.pulseId)
    || !race || race === "Random" || opponentRace(first.race) !== race || opponentRace(second.race) !== race) return sameName;

  const gap = validGap(assessment.gap) ? assessment.gap : null;
  const alternative = displayName(third?.name);
  const next = pair.nextRank === 3 && third?.rank === 3 && alternative && nameKey(alternative) !== nameKey(name)
    && validGap(pair.nextGap) && pair.nextGap >= (gap ?? 0)
    ? { name: alternative, gap: pair.nextGap } : null;
  return { name, pair: { ...assignment, firstRegion: a, secondRegion: b, gap, next } };
}
