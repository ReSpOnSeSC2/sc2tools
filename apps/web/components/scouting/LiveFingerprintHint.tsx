"use client";

import Link from "next/link";
import { Fingerprint } from "lucide-react";
import { OpponentDatabaseSearchNotice } from "@/components/analyzer/OpponentDatabaseSearchNotice";
import { LinkedCharacterName, linkedCharacterName } from "@/components/analyzer/LinkedCharacterName";
import { hasAssignmentTiming } from "@/components/analyzer/opponentFingerprintMetrics";
import { displayName } from "@/components/analyzer/opponentIdentityNameRecords";
import { regionalComparison } from "@/components/analyzer/opponentIdentityRegions";
import type { IdentityCandidate, OpponentIdentityCandidatesResponse } from "@/components/analyzer/OpponentIdentityCandidates.types";
import type { LiveGameEnvelope } from "@/components/overlay/types";
import { useApi } from "@/lib/clientApi";
import { liveScoutingActive } from "@/lib/liveScouting";
import { isBarcodeName } from "@/lib/sc2pulse";
import { LiveNameHistory, liveNameHistory } from "./LiveNameHistory";

type LiveComparison = OpponentIdentityCandidatesResponse & {
  target: { livePulseCharacterId?: string };
};

function isToon(value: unknown): value is string {
  return typeof value === "string" && value.length <= 80 && /^\d+-S2-\d+-\d+$/.test(value);
}

function knownRace(value: unknown) {
  if (typeof value !== "string") return null;
  switch (value.trim().toLowerCase()) {
    case "p": case "protoss": return "Protoss";
    case "t": case "terran": return "Terran";
    case "z": case "zerg": return "Zerg";
    default: return null;
  }
}

/** Pulse is a tentative lookup even with full name, region and race agreement.
 * A tie lowers the agent's confidence. The server also verifies the active
 * game and requires a single matching account in the replay database. */
function pulseLookup(opponent: NonNullable<LiveGameEnvelope["opponent"]>) {
  const profile = opponent.profile;
  const id = profile?.pulse_character_id;
  if (profile?.confidence !== 1 || typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0
    || typeof profile.battle_tag !== "string" || profile.battle_tag.split("#", 1)[0] !== opponent.name?.trim()
    || (profile.top_race && knownRace(profile.top_race) !== knownRace(opponent.race))
    || typeof profile.region !== "string" || !/^(US|NA|EU|KR|CN)$/.test(profile.region)) return null;
  return String(id);
}

/** Only the owner card mounts this. Display-name history never supplies an id. */
export function LiveFingerprintHint({ live, dossierId, compact }: {
  live: LiveGameEnvelope & { isObserver?: boolean }; dossierId: string | null; compact: boolean;
}) {
  if (!liveScoutingActive(live) || live.synthetic || live.isObserver
    || typeof live.gameKey !== "string" || !live.gameKey.trim()
    || !Array.isArray(live.players) || live.players.length !== 2
    || !live.players.every(player => player?.type === "user")) return null;

  const opponent = live.opponent;
  const history = live.streamerHistory;
  const race = knownRace(opponent?.race);
  if (!opponent || !race || !isBarcodeName(opponent.name)) return null;
  const revealed = [opponent.revealedName, history?.oppRevealedName]
    .some(name => typeof name === "string" && name.trim() && !isBarcodeName(name));
  if (revealed || (history?.oppRace && knownRace(history.oppRace) !== race)) return null;

  const toon = opponent.toonHandle;
  if (toon != null && !isToon(toon)) return null;
  const cid = toon ? null : pulseLookup(opponent);
  if (!toon && !cid) return null;
  if (history?.oppPulseId && (!isToon(history.oppPulseId) || (toon && history.oppPulseId !== toon))) return null;
  // On legacy Pulse lookups the tentative account can only link to the
  // fingerprint comparison after its response confirms both IDs. It never
  // unlocks this opponent's notes, record or rating in the live brief.
  const reviewId = cid && history?.opponentNotesWritable && history.oppName === opponent.name
    && isToon(history.oppPulseId) && (!history.opponentPulseId || history.opponentPulseId === history.oppPulseId)
    ? history.oppPulseId : dossierId;
  if (history?.opponentNotesWritable && (!reviewId || history.opponentIdentityMatched !== true)) return null;
  const lookup = toon ?? `pulse-${cid}`;
  const expectedToon = toon ?? reviewId ?? (history?.opponentIdentityMatched ? history.oppPulseId : null);
  // The fragment scopes SWR to one game without sending gameKey or player names to the API.
  const path = `/v1/opponents/${lookup}/identity-candidates?live=1#${encodeURIComponent(live.gameKey)}`;
  return <PriorReplayMatch key={path} path={path} cid={cid} expectedToon={expectedToon}
    dossierId={reviewId} race={race} compact={compact} />;
}

function PriorReplayMatch({ path, cid, expectedToon, dossierId, race, compact }: {
  path: string; cid: string | null; expectedToon?: string | null; dossierId: string | null; race: string; compact: boolean;
}) {
  const { data, error, isLoading, isValidating, isPreviousData, mutate } =
    useApi<LiveComparison>(path, {
      keepPreviousData: false, revalidateOnFocus: false, revalidateOnReconnect: false,
      refreshInterval: 0, dedupingInterval: 30_000, shouldRetryOnError: false,
    }, { timeoutMs: 15_000 });
  if (isPreviousData || data?.mode === "aliases" || data?.status === "not_eligible") return null;
  if (data && (!isToon(data.target?.pulseId) || (expectedToon && data.target.pulseId !== expectedToon)
    || (cid && data.target.livePulseCharacterId !== cid) || data.eligibility?.eligible !== true
    || data.eligibility.isBarcode !== true)) return null;
  const busy = isLoading || isValidating;
  const matchingRace = knownRace(data?.target.race ?? data?.target.raceCode) === race
    && (!data?.target.raceCode || knownRace(data.target.raceCode) === race);
  if (!busy && !error && data?.status === "linked_identity") {
    const record = linkedCharacterName(data);
    if (!matchingRace || !record) return null;
    return <div className="mt-2 min-w-0 rounded-lg border border-accent-cyan/30 bg-accent-cyan/5 px-3 py-2">
      <LinkedCharacterName record={record} tentative={Boolean(cid)} />
    </div>;
  }
  const community = data?.scope?.community;
  const missing = error?.status === 404;
  const incomplete = community?.status === "unavailable" || data?.insufficiency?.code === "database_unavailable"
    || ((data?.status === "ready" || data?.status === "no_candidates") && community?.status !== "searched");
  const first = data?.candidates?.[0];
  const timing = hasAssignmentTiming(data?.candidates);
  // Personal history alone cannot establish either a lead or an absent account.
  const complete = !busy && !error && !incomplete && matchingRace && data?.status === "ready"
    && community?.status === "searched" && community.compared > 0 && community.openingSeconds == null && !timing;
  const assessment = data?.assessment;
  const regional = complete ? regionalComparison(data, false) : null;
  const unlikely = complete && (community.targetGames ?? 0) >= 2 && assessment?.status === "insufficient"
    && assessment.matchQuality === "unlikely";
  const lead = complete && assessment?.status === "lead" && first?.rank === 1
    && (assessment.matchQuality === undefined || assessment.matchQuality === "close")
    && knownRace(first.race) === race ? displayName(first.name) : "";
  // Dated observations survive missing gameplay evidence, never stale or failed requests.
  const history = !busy && !error && matchingRace && data
    && (data.status === "ready" || data.status === "insufficient_data" || data.status === "no_candidates")
    ? liveNameHistory(data.target, lead ? first : undefined) : null;
  const names = history ? <LiveNameHistory history={history} compact={compact} tentative={Boolean(cid)} /> : null;
  if (error ? !missing : incomplete) {
    const preparing = !error && community?.reason === "index_building";
    return <div className={`mt-2 space-y-2 rounded-lg border px-3 py-2 ${preparing ? "border-line" : "border-warning/30"}`}>
      <OpponentDatabaseSearchNotice live retry={mutate} refreshing={busy} error={error}
        preparation={community?.preparation} race={race}
        reason={community?.reason} retryAfterMs={error ? error.retryAfterMs : community?.retryAfterMs} />
      {names}
    </div>;
  }
  if (compact && !lead && !unlikely && !history && !regional?.pair) return null;

  let message = "Prior replays don’t show a clear match.";
  if (busy) message = "Comparing prior replays…";
  else if (missing || !matchingRace || data?.status === "insufficient_data") message = `Too little prior ${race} replay data.`;
  else if (timing) message = "Opening assignment timing needs review.";
  else if (unlikely) message = history ? "No close gameplay match in the replay database."
    : "No close match. This player likely has no other recognizable account in the replay database.";
  else if (regional?.pair) message = "The top two regional profiles may belong to one player.";
  else if (assessment?.status === "ambiguous") message = regional
    ? "Several profiles have similar replay patterns." : "Several players have similar replay patterns.";

  return (
    <div className="mt-2 flex min-w-0 flex-wrap items-center gap-x-3 rounded-lg border border-accent-cyan/30 bg-accent-cyan/5 px-3 text-caption">
      <div role="status" className="flex min-w-0 flex-[1_1_13rem] items-center gap-2 py-2">
        <Fingerprint aria-hidden className="h-5 w-5 shrink-0 text-accent-cyan" />
        <span className="min-w-0 text-text-muted [overflow-wrap:anywhere]">
          {lead ? <>
            <strong className="font-semibold text-text">
              {first?.confidence === "low" ? "Provisional match" : "Possible match"} · <bdi>{lead}</bdi>
            </strong>
            {" · "}{cid ? "Tentative SC2Pulse lookup, based on prior replays" : "Unverified, based on prior replays"}
            {first && !dossierId ? <FitSummary candidate={first} recent={data?.scope?.community?.targetGames != null} /> : null}
          </> : message}
        </span>
      </div>
      {!busy && !missing && dossierId && data?.target?.pulseId === dossierId ? (
        <Link href={`/app/opponents/${encodeURIComponent(dossierId)}#dossier-identity`} prefetch={false}
          className="inline-flex min-h-11 items-center font-semibold text-accent underline">
          Review fingerprint
        </Link>
      ) : null}
      {names}
    </div>
  );
}

/** First meetings have no writable dossier. Show the size of both samples
 * and identify similarity explicitly so nobody reads it as a probability. */
function FitSummary({ candidate, recent }: { candidate: IdentityCandidate; recent: boolean }) {
  const { targetEvidenceGames: barcode, candidateEvidenceGames: match } = candidate.sample ?? {};
  const fit = candidate.patternMatch;
  if (!Number.isFinite(fit) || fit < 0 || fit > 1 || !(barcode > 0) || !(match > 0)) return null;
  return <span className="mt-1 block tabular-nums">
    {Math.round(fit * 100)}% {recent ? "recent pattern similarity" : "pattern similarity"} · {barcode} barcode {barcode === 1 ? "game" : "games"}
    {" · "}{match} candidate {match === 1 ? "game" : "games"}
    {barcode === 1 || match === 1 ? " · Limited evidence" : ""}
  </span>;
}
