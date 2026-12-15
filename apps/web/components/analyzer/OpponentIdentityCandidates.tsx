"use client";

import Link from "next/link";
import { useContext, useId, useState } from "react";
import { ArrowUpRight, ChevronDown, Fingerprint, Users, RefreshCw, ShieldQuestion } from "lucide-react";

import { Badge, Button, Card, Icon } from "@/components/ui";
import { IdentityRequestContext, useIdentityRequest, type IdentityRequest } from "./DossierIdentityRequest";
import { opponentRegion } from "@/lib/opponentPresentation";
import { useFilters } from "@/lib/filterContext";
import { coerceRace, raceIconName, raceTint } from "@/lib/race";
import { CandidateEvidenceDetails } from "./OpponentIdentityCandidateEvidence";
import { OpponentFingerprintComparison } from "./OpponentFingerprintComparison";
import { AliasRevision, useFingerprintSubject } from "./FingerprintSubject";
import { OpponentAliasResults } from "./OpponentAliasResults";
import { CandidateNames, IdentityNameHistory } from "./OpponentIdentityNames";
import { linkedRegions, regionalComparison } from "./opponentIdentityRegions";
import { CandidatesSkeleton, currentAssessment, databaseIncomplete, EmptyComparison, LoadError } from "./OpponentIdentitySearchStates";
import { apmGapLimit } from "./opponentFingerprintMetrics";
import { MethodologyDetails } from "./OpponentIdentityMethodology";
import { OpponentDatabaseSearchNotice } from "./OpponentDatabaseSearchNotice";
import { LinkedCharacterName, linkedCharacterName } from "./LinkedCharacterName";
import { formatNumber } from "@/lib/i18n/format";
import styles from "./OpponentIdentityCandidates.module.css";

import type { EvidenceMode, EvidenceConfidence, IdentityCandidate, OpponentIdentityCandidatesResponse, OpponentIdentityCandidatesProps } from "./OpponentIdentityCandidates.types";
export type { IdentityMatchEligibility, IdentityMatchTarget, BuildOrderMatchEvidence, BehaviorMatchDimension, ControlGroupMatchEvidence, ControlGroupOpeningStep, ActionMatchEvidence, IdentityCandidate, OpponentIdentityCandidatesResponse, OpponentIdentityCandidatesProps } from "./OpponentIdentityCandidates.types";
export type { IdentityNameSource, IdentityNameRecord, AssociatedIdentityName, IdentityNameMatch } from "./OpponentIdentityCandidates.types";

/**
 * Character records and gameplay comparisons for one opponent.
 *
 * The matcher is intentionally a separate request: ordinary opponent profiles
 * never pay for its database scan. Pooled comparisons show aggregates only.
 */
export function OpponentIdentityCandidates(props: OpponentIdentityCandidatesProps) {
  const request = useContext(IdentityRequestContext);
  return request ? <IdentityPanel {...props} request={request} /> : <StandaloneComparison {...props} />;
}

function StandaloneComparison(props: OpponentIdentityCandidatesProps) {
  const { dbRev } = useFilters();
  const request = useIdentityRequest(props.pulseId, !props.enabled ? null : props.aliases ? "aliases" : "barcode", dbRev);
  return <IdentityPanel {...props} request={request} />;
}

function IdentityPanel({
  pulseId,
  enabled,
  aliases = false,
  race,
  request,
}: OpponentIdentityCandidatesProps & { request: IdentityRequest }) {
  if (!enabled || request.pulseId !== pulseId || request.mode !== (aliases ? "aliases" : "barcode")) return null;
  const { path, dbRev, data: result, error, isLoading, isValidating, isPreviousData, mutate } = request;
  const inaccessible = error && [401, 403, 404, 410].includes(error.status);
  const currentMode = aliases
    ? result?.mode === "aliases" && result.eligibility?.isBarcode === false && result.status !== "linked_identity"
      && (result.eligibility.eligible || result.status === "not_eligible") && !error && !isValidating && !isLoading
    : result?.mode !== "aliases" && (result?.eligibility?.isBarcode !== false || result.status === "not_eligible");
  const busy = Boolean(isLoading || isValidating);
  const data = !inaccessible && !isPreviousData && currentMode && result?.target?.pulseId === pulseId
    ? result : undefined;

  if (data?.status === "not_eligible" && !aliases) return null;
  if (data?.status === "linked_identity" && !error) {
    const record = linkedCharacterName(data);
    return (
      <Card aria-label="Character name" data-testid="opponent-identity-candidates">
        {isLoading || isValidating ? <p role="status" className="text-caption text-text-muted">Checking character history…</p>
          : !record ? (
            <LoadError message="Couldn’t confirm the character record." onRetry={() => void mutate()} />
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <LinkedCharacterName record={record} />
              <Button variant="ghost" size="sm" className="min-h-11" onClick={() => void mutate()}>Refresh search</Button>
            </div>
          )}
      </Card>
    );
  }

  const displayRace = data ? data.target.race : race || null;
  const incomplete = data && databaseIncomplete(data);
  const previous = Boolean(data?.status === "ready" && data.candidates.length && !incomplete);

  return (
    <AliasRevision.Provider value={aliases ? dbRev : null}>
      <Card
        padded={false}
        className={styles.panel}
        aria-labelledby="identity-candidates-title"
        data-testid="opponent-identity-candidates"
      >
        <IdentityPanelHeader
          race={displayRace}
          opponentName={aliases ? data?.target.name : null}
          refreshing={Boolean(data && busy && !error && !incomplete)}
          onRefresh={data && !error && !incomplete ? () => void mutate() : undefined}
        />
        <Card.Body className="space-y-4">
          {data?.eligibility?.eligible && !busy && !error && data.status !== "not_eligible" ? (
            <IdentityNameHistory
              key={`history-${path}`}
              target={data.target}
              candidates={data.status === "ready" && !incomplete ? data.candidates : []}
            />
          ) : null}
          {error || incomplete ? (
            <OpponentDatabaseSearchNotice
              key={`notice-${path}`}
              autoRetry={!aliases}
              retry={mutate}
              refreshing={busy}
              error={error}
              previous={previous}
              reason={data?.scope.community?.reason}
              preparation={data?.scope.community?.preparation}
              race={displayRace}
              retryAfterMs={error ? error.retryAfterMs : data?.scope.community?.retryAfterMs}
            />
          ) : null}
          {incomplete || (error && !previous) ? null : aliases && data?.status === "not_eligible" ? (
            <p role="status" className="text-caption text-text-muted">Possible aliases are unavailable for this opponent.</p>
          ) : busy && data?.status !== "ready" ? (
            <CandidatesSkeleton />
          ) : !data && result ? (
            <LoadError message="The comparison did not match the current opponent." onRetry={() => void mutate()} />
          ) : data?.status === "ready" && data.candidates.length > 0 ? (
            <ReadyCandidates key={aliases ? path : pulseId} response={data} stale={Boolean(error || busy)} />
          ) : data ? (
            <UnavailableState response={data} />
          ) : (
            <CandidatesSkeleton />
          )}
        </Card.Body>
      </Card>
    </AliasRevision.Provider>
  );
}

function IdentityPanelHeader({
  race,
  opponentName,
  refreshing,
  onRefresh,
}: {
  race: string | null;
  opponentName?: string | null;
  refreshing: boolean;
  onRefresh?: () => void;
}) {
  const resolvedRace = race ? coerceRace(race) : null;
  const { aliases } = useFingerprintSubject();
  const tint = resolvedRace ? raceTint(resolvedRace) : null;
  return (
    <Card.Header className={`${styles.header} gap-3`}>
      <div className="flex min-w-0 items-start gap-3">
        <span className="flex h-10 w-10 flex-none items-center justify-center rounded-lg border border-accent-cyan/35 bg-accent-cyan/10 text-accent-cyan">
          <Fingerprint className="h-5 w-5" aria-hidden />
        </span>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3
              id="identity-candidates-title"
              className="text-body font-semibold text-text"
            >
              {aliases ? "Possible aliases" : "Possible identity matches"}
            </h3>
            <span className="inline-flex flex-wrap gap-2">
              <Badge variant="signal" size="sm">Experimental</Badge>
              <Badge variant="warning" size="sm">Unverified</Badge>
            </span>
          </div>
          <p className="mt-1 text-caption leading-relaxed text-text-muted">
            {opponentName ? <>Comparing <strong className="text-text [overflow-wrap:anywhere]"><bdi>{opponentName}</bdi></strong>.{" "}</> : null}
            {aliases ? "Scores measure gameplay similarity. They cannot prove who played. This search never links accounts."
              : "We compare same-race replay habits. A score cannot confirm who played."}
          </p>
        </div>
      </div>

      <div className={`${styles.refresh} flex flex-wrap items-center gap-2`}>
        {resolvedRace && tint ? (
          <span
            className={`inline-flex min-h-6 items-center gap-1.5 rounded-full border px-2 py-0.5 text-micro font-semibold ${tint.border} ${tint.bg} ${tint.text}`}
          >
            <Icon
              name={raceIconName(resolvedRace)}
              kind="race"
              decorative
              fallback={resolvedRace[0]}
              className="h-3.5 w-3.5"
            />
            {resolvedRace} only
          </span>
        ) : null}
        {refreshing ? (
          <span
            className="inline-flex items-center gap-1.5 text-micro text-text-dim"
            role="status"
            aria-live="polite"
          >
            <RefreshCw className="h-3.5 w-3.5 animate-spin" aria-hidden />
            Refreshing evidence…
          </span>
        ) : onRefresh ? (
          <Button variant="ghost" size="sm" className="min-h-11" iconLeft={<RefreshCw className="h-3.5 w-3.5" aria-hidden />} onClick={onRefresh}>
            Refresh search
          </Button>
        ) : null}
      </div>
    </Card.Header>
  );
}

function UnavailableState({ response }: { response: OpponentIdentityCandidatesResponse }) {
  return (
    <div className="space-y-4">
      <EmptyComparison response={response} />
      <TargetEvidenceSummary response={response} />
      {response.insufficiency?.code === "target_signature_missing" ? <ReprocessHint /> : null}
      <MethodologyDetails response={response} />
    </div>
  );
}

function gapPoints(value: number) {
  return value > 0 && value < 0.001 ? "<0.1" : (value * 100).toFixed(1);
}

function RegionalAssessment({ name, pair }: NonNullable<ReturnType<typeof regionalComparison>>) {
  if (!pair) return null;
  const { firstRegion, secondRegion, groups, unit, gap, next } = pair;
  const nextPoints = next && gapPoints(next.gap);
  return (
    <section aria-label="Identity evidence assessment" className="rounded-lg border-l-4 border-warning bg-bg-elevated p-3 text-caption leading-relaxed text-text-muted [overflow-wrap:anywhere]">
      <h4 className="font-display text-body font-bold text-text">
        <bdi>{name}</bdi> · Possible same player
      </h4>
      <p className="mt-1">
        The {firstRegion} and {secondRegion} profiles both use groups <strong className="text-text">{groups}</strong> for {unit} assignments.
        {gap == null ? null : gap === 0 ? " Those profiles tie for first." : ` The ${gapPoints(gap)}-point gap is between those profiles.`}
      </p>
      {next ? (
        <p className="mt-2 tabular-nums">
          If both profiles belong to <bdi>{name}</bdi>, the next alternative is{" "}
          <strong className="text-text">#3 <bdi>{next.name}</bdi></strong>,{" "}
          {next.gap === 0 ? "tied with #1" : `${nextPoints} ${nextPoints === "1.0" ? "point" : "points"} behind #1`}.
        </p>
      ) : null}
      <p className="mt-2 text-micro">The profiles are ranked separately. The barcode match remains unverified.</p>
    </section>
  );
}

function ReadyCandidates({
  response,
  stale,
}: {
  response: OpponentIdentityCandidatesResponse;
  stale: boolean;
}) {
  const candidates = response.candidates.slice(0, 5);
  const assessment = currentAssessment(response, stale);
  const regional = regionalComparison(response, stale);
  const sameName = regional && assessment?.status === "ambiguous";
  const unlikely = assessment?.matchQuality === "unlikely";
  const inconclusive = assessment?.matchQuality === "inconclusive";
  const lead = assessment?.status === "lead" && !inconclusive;
  const listTitle = unlikely ? "Low similarity · unlikely matches" : inconclusive ? "Inconclusive · closest profiles" : "";
  const aliases = response.mode === "aliases";
  const siteWide = response.scope.community?.status === "searched";
  const wholeHistory = siteWide && response.scope.community?.targetGames != null;
  // v9 can only award points on the target's own ladder. A candidate
  // card can link to a different character in the same grouped profile.
  const bonusRegion = response.methodologyVersion === "behavior_match_v9" && response.target.pulseId
    ? opponentRegion({ pulseId: response.target.pulseId }) : null;
  const fingerprint = (
    <OpponentFingerprintComparison
      key="fingerprint"
      candidates={candidates}
      wholeHistory={wholeHistory}
      archiveTarget={response.archiveLayoutsAvailable ? response.target.pulseId : undefined}
    />
  );
  const comparison = (
    <div className="space-y-4">
      {regional?.pair ? <RegionalAssessment {...regional} /> : assessment && !aliases ? (
        <section
          className={`rounded-lg border-l-4 bg-bg-elevated p-3 text-caption leading-relaxed text-text-muted ${lead ? "border-accent-cyan" : "border-warning"}`}
          aria-label="Identity evidence assessment"
        >
          <h4 className="font-display text-body font-bold text-text [overflow-wrap:anywhere]">
            {unlikely ? "No close match in the replay database"
              : inconclusive ? "The evidence is limited or mixed"
              : assessment.status === "insufficient"
              ? "Evidence is too limited to identify a player"
              : assessment.status === "ambiguous"
                ? sameName ? "Several profiles remain plausible" : "Several players remain plausible"
                : `${candidates[0].confidence === "low" ? "Provisional lead" : "Closest behavioral lead"} · ${candidates[0].name || "Unnamed opponent"}`}
          </h4>
          <p className="mt-1">{sameName
            ? "The two highest-ranked profiles share a name. Gameplay alone cannot distinguish them."
            : assessment.regionalPair ? "Review the individual gameplay comparisons below." : assessment.reason}</p>
          {!unlikely && typeof assessment.gap === "number" && Number.isFinite(assessment.gap) && candidates.length > 1 ? (
            <p className="mt-1 text-micro tabular-nums">
              The top two ranking scores are {(assessment.gap * 100).toFixed(1)} points apart on a 100-point scale.
            </p>
          ) : null}
        </section>
      ) : null}

      {!aliases ? <TargetEvidenceSummary response={response} /> : null}
      {!listTitle ? fingerprint : null}
      {listTitle ? <h4 className="text-caption font-semibold text-warning">{listTitle}</h4> : !aliases && siteWide ? <UnverifiedNotice /> : null}
      <ol className="space-y-3" aria-label={listTitle || (aliases ? "Alias evidence by candidate" : "Ranked possible identity matches")}>
        {candidates.map((candidate, index) => (
          <li key={`${candidate.source}-${candidate.pulseId}`}>
            <CandidateCard
              candidate={candidate}
              showNames={!stale && response.eligibility?.eligible}
              bonusRegion={bonusRegion}
              featured={index === 0 && lead}
              matchQuality={assessment?.matchQuality}
              wholeHistory={wholeHistory}
              databaseTargetGames={candidate.sample.databaseTargetGames ?? response.target.communityGames ?? 0}
              showReplayActions={(response.target.signatureVersion ?? 1) >= 2}
            />
          </li>
        ))}
      </ol>

      {listTitle ? fingerprint : !aliases && siteWide ? <ModelEstimates response={response} /> : null}
      <MethodologyDetails response={response} />
    </div>
  );
  return aliases ? (
    <div className="space-y-4">
      <TargetEvidenceSummary response={response} />
      <OpponentAliasResults response={response} assessment={assessment}>{comparison}</OpponentAliasResults>
    </div>
  ) : comparison;
}

function ReprocessHint() {
  return (
    <p className="text-caption leading-relaxed text-text-muted">
      To add missing measurements, update the desktop app and choose{" "}
      <strong className="text-text">Settings → Maintenance → Re-sync replay library</strong>.
      If you have the original files, you can also{" "}
      <Link className="text-accent underline" href="/help/browser-import">re-import them in your browser</Link>{" "}
      under Settings → Import to refresh eligible older games.{" "}
      <Link className="text-accent underline" href="/help/desktop-app-import">Replay import help</Link>
    </p>
  );
}

function TargetEvidenceSummary({
  response,
}: {
  response: OpponentIdentityCandidatesResponse;
}) {
  const { target, scope } = response;
  const { aliases, subject } = useFingerprintSubject();
  const pool = scope.community?.status === "searched" ? scope.community : undefined;
  const paceExcluded = ["behavior_match_v8", "behavior_match_v9"].includes(response.methodologyVersion)
    ? finiteCount(pool?.paceExcluded) : 0;
  const fullSearch = ["behavior_match_v6", "behavior_match_v7", "behavior_match_v8", "behavior_match_v9"].includes(response.methodologyVersion)
    || pool?.detailed !== undefined;
  const barcodeGames = fullSearch && pool?.targetGames != null
    ? finiteCount(pool.targetGames) : finiteCount(target.games) + finiteCount(target.communityGames);
  const needsUpdate = response.status === "ready" && ((target.signatureVersion ?? 1) < 3 || target.paceGames === 0);
  return (
    <section className="space-y-2" aria-label="Identity comparison scope">
      {pool ? (
        <h4 className="flex items-center gap-2 text-caption font-semibold text-text">
          <Users className="h-4 w-4 flex-none text-accent-cyan" aria-hidden />
          Site-wide search · All eligible same-race profiles
        </h4>
      ) : response.status !== "insufficient_data" ? (
        <p className="text-caption text-text-muted">Compared against your own replay history only.</p>
      ) : null}
      <div className={`${styles.coverage} grid gap-2`}>
        {pool ? (
          <dl aria-label="Site-wide replay totals" className="grid min-w-0 grid-cols-3 gap-2 text-center">
            <MiniStat label={aliases ? "Opponent games" : "Barcode games"} value={barcodeGames} />
            <MiniStat label="Profiles screened" value={pool.profiles} />
            <MiniStat label={fullSearch ? "Profiles compared" : "Detailed profiles"} value={pool.compared} />
          </dl>
        ) : (
          <dl aria-label="Personal replay totals" className="grid min-w-0 grid-cols-3 gap-2 text-center">
            <MiniStat label={aliases ? "Games vs opponent" : "Your barcode games"} value={target.games} />
            <MiniStat label="History profiles" value={scope.searchedOpponents} />
            <MiniStat label="History games" value={scope.searchedGames} />
          </dl>
        )}
        <details className="min-w-0 text-caption text-text-muted">
          <summary className="min-h-11 cursor-pointer rounded-lg py-2.5 font-semibold text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
            Evidence coverage{target.matchup ? ` · ${target.matchup} openings` : ""}
            {needsUpdate ? " · Re-sync help" : ""}
          </summary>
          {pool ? <div className="mb-2 space-y-1 text-micro leading-relaxed">
            <p>
              <strong className="text-text">SC2 Tools replay database</strong>
              {" · "}{formatNumber(finiteCount(pool.games))} game {pool.games === 1 ? "sample" : "samples"} screened across{" "}
              {formatNumber(finiteCount(pool.profiles))} same-race {pool.profiles === 1 ? "profile" : "profiles"}.
            </p>
            {fullSearch ? <>
              {paceExcluded > 0 ? (
                <p className="tabular-nums">
                  {formatNumber(paceExcluded)} {paceExcluded === 1 ? "profile" : "profiles"} excluded before comparison
                  for a median APM gap of at least {apmGapLimit(response.apmGapLimit)}.
                </p>
              ) : null}
              <p>
                <strong className="text-text">{formatNumber(finiteCount(pool.compared))}</strong>{" "}
                {pool.compared === 1 ? "profile compared" : "profiles compared"} by gameplay
                {pool.detailed != null ? ` · ${formatNumber(finiteCount(pool.detailed))} with additional replay details` : ""}.
              </p>
              {pool.targetGames != null ? <p className="tabular-nums">
                {gameCount(barcodeGames, `distinct ${subject}`)}
                {pool.fullTimelineGames != null ? ` · ${formatNumber(finiteCount(pool.fullTimelineGames))} with full-game group timelines` : ""}.
              </p> : null}
            </> : <p>
              {formatNumber(finiteCount(pool.compared))} compared in detail.
              {target.communityGames ? ` This comparison includes ${gameCount(target.communityGames, `additional ${subject}`)} from the database.` : ""}
            </p>}
            <p>
              <strong className="text-text">Your contributions to detailed comparisons</strong>
              {" · "}{gameCount(target.games, subject)} · {formatNumber(finiteCount(scope.searchedOpponents))}{" "}
              {scope.searchedOpponents === 1 ? "profile" : "profiles"} · {gameCount(scope.searchedGames)}.
              {scope.truncated ? " Only the personal history sample was limited. The site-wide search still covered all eligible profiles." : ""}
            </p>
          </div> : null}
          <div className="space-y-1 border-l-2 border-border pl-3 text-micro leading-relaxed">
            <p>{evidenceModeLabel(target.evidenceMode)}. Dashboard date and map filters do not affect this search.</p>
            {fullSearch && pool ? (
              <p>Additional replay details can cover fewer games. Check each measurement’s game counts.</p>
            ) : target.communityGames ? <p>These counts include your {subject} games and the additional games from the replay database.</p> : null}
            {(target.signatureVersion ?? 1) >= 2 ? <p>
              {gameCount(target.buildGames, "build-order")} ·{" "}
              {gameCount(target.controlGroupGames, "control-group")} ·{" "}
              {gameCount(target.advancedControlGroupGames, "detailed control-group")} ·{" "}
              {gameCount(target.actionGames, "replay-action")}.
            </p> : null}
            {(target.signatureVersion ?? 1) >= 3 ? (
              <p>
                Decoded group membership: {gameCount(target.membershipGames)} ·{" "}
                camera bookmark evidence: {gameCount(target.cameraGames)}.
              </p>
            ) : null}
            {typeof target.paceGames === "number" ? (
              <p>
                {gameCount(target.paceGames)} with pace data ·{" "}
                {finiteCount(target.targetingGames)} with targeting data ·{" "}
                {finiteCount(target.screenGames)} with camera movement data ·{" "}
                {finiteCount(target.flowGames)} with action sequences.
              </p>
            ) : null}
            {response.status === "ready" && (!fullSearch || needsUpdate) ? <ReprocessHint /> : null}
          </div>
        </details>
      </div>
      {pool?.openingSeconds != null ? <p className="text-micro leading-relaxed text-warning">
        Only {finiteCount(pool.openingSeconds)} seconds of play. The ranking also compares the order and timing of
        opening actions and camera movements. {aliases ? "This sample is too short for a firm conclusion." : "This sample is too short for a live lead."}
      </p> : null}
      {barcodeGames === 1 ? (
        <p className="mt-3 text-micro leading-relaxed text-warning">
          Only one target replay is available. More games are needed to distinguish
          consistent habits from a single game&apos;s strategy.
        </p>
      ) : null}
      {!pool && scope.truncated ? (
        <p className="mt-3 border-t border-border pt-3 text-micro text-warning">
          The search reached its limit in your own replay history. Some older games or profiles may be missing there.
        </p>
      ) : null}
    </section>
  );
}

function MiniStat({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex min-w-0 flex-col justify-between rounded-lg border border-border bg-bg-surface px-2 py-2">
      <dt className="text-micro leading-tight text-text-muted [overflow-wrap:anywhere]">
        {label}
      </dt>
      <dd className="mt-0.5 font-display text-caption font-bold tabular-nums text-text">
        {formatNumber(finiteCount(value))}
      </dd>
    </div>
  );
}

function CandidateCard({
  candidate,
  showNames,
  bonusRegion,
  featured,
  matchQuality,
  wholeHistory,
  databaseTargetGames,
  showReplayActions,
}: {
  candidate: IdentityCandidate;
  showNames: boolean;
  bonusRegion: string | null;
  featured: boolean;
  matchQuality?: NonNullable<OpponentIdentityCandidatesResponse["assessment"]>["matchQuality"];
  wholeHistory: boolean;
  databaseTargetGames: number;
  showReplayActions: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const baseId = useId();
  const detailId = `${baseId}-evidence`;
  const candidateRace = candidate.race ? coerceRace(candidate.race) : null;
  const tint = candidateRace ? raceTint(candidateRace) : null;
  const displayRank = Number.isFinite(candidate.rank)
    ? Math.max(1, Math.round(candidate.rank))
    : 1;
  const databaseOnly = candidate.source === "community";
  const regions = linkedRegions(candidate);
  const canOpen = !databaseOnly || candidate.communityProfileAvailable === true;
  const href = `${databaseOnly ? "/community" : "/app"}/opponents/${encodeURIComponent(candidate.pulseId)}`;

  return (
    <article
      data-testid="identity-candidate-row"
      className={[
        `${styles.candidate} relative min-w-0 overflow-hidden rounded-xl border p-4`,
        featured
          ? "border-accent/55 bg-gradient-to-br from-accent/10 via-bg-surface to-bg-elevated/40"
          : "border-border bg-bg-surface",
      ].join(" ")}
    >
      {featured ? (
        <span
          className="absolute inset-y-0 left-0 w-1 bg-accent-cyan"
          aria-hidden
        />
      ) : null}

      <div className={`${styles.summary} grid min-w-0 gap-3`}>
        <div className={`${styles.profile} flex min-w-0 items-start gap-3`}>
          <span
            className={[
              "flex h-8 w-8 flex-none items-center justify-center rounded-full border font-display text-caption font-bold tabular-nums",
              featured
                ? "border-accent-cyan/50 bg-accent-cyan/15 text-accent-cyan"
                : "border-border bg-bg-elevated text-text-muted",
            ].join(" ")}
            aria-label={`Rank ${displayRank}`}
          >
            {displayRank}
          </span>
          <div className="min-w-0">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <h4
                id={baseId}
                className="max-w-full truncate font-display text-body font-bold text-text"
                title={candidate.name}
              >
                {candidate.name || "Unnamed opponent"}
              </h4>
              {matchQuality === "unlikely" || matchQuality === "inconclusive" ? (
                <Badge variant="neutral" size="sm">{matchQuality === "unlikely" ? "Unlikely match" : "Inconclusive"}</Badge>
              ) : <EvidenceBadge confidence={candidate.confidence} />}
              <Badge variant={databaseOnly ? "accent" : "neutral"} size="sm">
                {databaseOnly ? "Replay database" : candidate.sample.databaseGames ? "History + database" : "Your history"}
              </Badge>
            </div>
            <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-micro text-text-muted">
              {candidateRace && tint ? (
                <span className={`inline-flex items-center gap-1 ${tint.text}`}>
                  <Icon
                    name={raceIconName(candidateRace)}
                    kind="race"
                    decorative
                    fallback={candidateRace[0]}
                    className="h-3.5 w-3.5"
                  />
                  {candidateRace}
                </span>
              ) : null}
              {candidate.region ? <span>{candidate.region}</span> : null}
              {!databaseOnly && validPositive(candidate.mmr) ? (
                <span className="tabular-nums">
                  {formatNumber(Math.round(candidate.mmr as number))} MMR
                </span>
              ) : null}
              <span className="tabular-nums">{gameCount(candidate.sample.candidateGames, "candidate")}</span>
            </p>
            {regions ? (
              <p className="mt-1 text-micro leading-relaxed text-text-muted">
                Linked profiles · {regions.join(", ")}. Scores from {regions[0]}.
              </p>
            ) : null}
            {showNames ? <CandidateNames candidate={candidate} /> : null}
          </div>
        </div>

        <div className={`${styles.score} min-w-0 text-caption tabular-nums`}>
          <p className="flex flex-wrap items-center gap-2 font-semibold">
            <span>{wholeHistory ? "Recent pattern match" : "Pattern match"}</span>
            <span className="font-display text-h4 font-bold">{formatPercent(candidate.patternMatch)}</span>
          </p>
          <p className="text-micro text-text-muted">
            {typeof candidate.rankScore === "number" && Number.isFinite(candidate.rankScore)
              ? `${wholeHistory ? "Full-history score" : "Ranking score"} ${(candidate.rankScore * 100).toFixed(1)} / 100`
              : `${gameCount(candidate.sample.targetEvidenceGames, "target")} · ${gameCount(candidate.sample.candidateEvidenceGames, "candidate")}`}
          </p>
        </div>

        <div className={`${styles.evidence} flex min-w-0 flex-wrap gap-2`}>
          <EvidenceBar
            label="Control-group habits"
            score={candidate.evidence.controlGroups?.score}
            targetSamples={candidate.evidence.controlGroups?.targetSamples}
            candidateSamples={candidate.evidence.controlGroups?.candidateSamples}
          />
          {showReplayActions || candidate.evidence.actions ? (
            <EvidenceBar
              label="Replay-action habits"
              score={candidate.evidence.actions?.score}
              targetSamples={candidate.evidence.actions?.targetSamples}
              candidateSamples={candidate.evidence.actions?.candidateSamples}
            />
          ) : null}
          <EvidenceBar
            label="Build-order pattern"
            score={candidate.evidence.buildOrders?.score}
            targetSamples={candidate.evidence.buildOrders?.targetSamples}
            candidateSamples={candidate.evidence.buildOrders?.candidateSamples}
            detail={candidate.evidence.buildOrders?.detailLevel === "labels_only"
              ? "Build labels only · no comparable opening timings"
              : undefined}
          />
        </div>

        <div className={`${styles.actions} flex flex-wrap items-center gap-2`}>
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={detailId}
            aria-describedby={baseId}
            onClick={() => setExpanded((current) => !current)}
            className="inline-flex min-h-[44px] flex-auto items-center justify-center gap-1.5 rounded-full border border-line bg-bg-surface px-4 text-center font-display text-caption font-bold text-text shadow-hard transition-colors hover:bg-bg-elevated focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            {expanded ? "Hide evidence" : "Compare evidence"}
            <ChevronDown
              className={`h-4 w-4 shrink-0 transition-transform ${expanded ? "rotate-180" : ""}`}
              aria-hidden
            />
          </button>
          {canOpen ? <Link
            href={href}
            aria-label={`Open ${candidate.name || "candidate"} ${databaseOnly ? "community profile" : "opponent dossier"}`}
            className="inline-flex min-h-[44px] flex-auto items-center justify-center gap-1.5 rounded-full border border-transparent px-4 text-center font-display text-caption font-bold text-accent transition-colors hover:bg-accent/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            {databaseOnly ? "Community profile" : "Open dossier"}
            <ArrowUpRight className="h-4 w-4 shrink-0" aria-hidden />
          </Link> : null}
        </div>
      </div>

      <div id={detailId} hidden={!expanded}>
        {expanded ? (
          <CandidateEvidenceDetails candidate={candidate} bonusRegion={bonusRegion} databaseTargetGames={databaseTargetGames} showReplayActions={showReplayActions} />
        ) : null}
      </div>
    </article>
  );
}

function EvidenceBadge({ confidence }: { confidence: EvidenceConfidence }) {
  const variant =
    confidence === "high"
      ? "cyan"
      : confidence === "medium"
        ? "accent"
        : "warning";
  return (
    <Badge variant={variant} size="sm">
      {confidence === "high"
        ? "High evidence"
        : confidence === "medium"
          ? "Medium evidence"
          : "Low evidence"}
    </Badge>
  );
}

function EvidenceBar({
  label,
  score,
  targetSamples,
  candidateSamples,
  detail,
}: {
  label: string;
  score: number | undefined;
  targetSamples: number | undefined;
  candidateSamples: number | undefined;
  detail?: string;
}) {
  const available = Number.isFinite(score);
  const percentage = toPercentage(score);
  return (
    <div className="min-w-0 rounded-lg border border-border bg-bg-elevated/25 p-2.5">
      <div className="flex items-start justify-between gap-2 text-micro">
        <span className="min-w-0 font-semibold text-text-muted">{label}</span>
        <span className="flex-none font-bold tabular-nums text-text">
          {available ? formatPercent(score as number) : "—"}
        </span>
      </div>
      {available ? (
        <div
          role="progressbar"
          aria-label={`${label} ${formatPercent(score as number)}`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percentage}
          className="mt-2 h-1.5 overflow-hidden rounded-full bg-bg-subtle"
        >
          <div
            className="h-full rounded-full bg-accent-cyan"
            style={{ width: `${percentage}%` }}
          />
        </div>
      ) : (
        <div className="mt-2 h-1.5 rounded-full bg-bg-subtle" aria-hidden />
      )}
      <p className="mt-1.5 text-micro leading-relaxed text-text-dim">
        {available
          ? `${gameCount(targetSamples, "target")} · ${gameCount(candidateSamples, "candidate")}`
          : "Not enough comparable evidence"}
      </p>
      {detail ? <p className="mt-1 text-micro leading-relaxed text-warning">{detail}</p> : null}
    </div>
  );
}

function ModelEstimates({ response }: { response: OpponentIdentityCandidatesResponse }) {
  const { unknownLikelihood, otherLikelihood } = response;
  return (
    <details className="rounded-xl border border-border text-caption">
      <summary className="min-h-11 cursor-pointer rounded-xl px-3 py-3 font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
        Model estimates · uncalibrated
      </summary>
      <div className="space-y-3 border-t border-border p-3 text-text-muted">
        <p>
          The model divides its weight between known profiles and a possible unknown player.
          These shares change with the search pool and replay coverage. They do not measure the chance of a correct identification.
        </p>
        <table className="w-full text-left">
          <thead><tr><th scope="col">Profile</th><th scope="col" className="text-right">Estimated likelihood</th></tr></thead>
          <tbody className="divide-y divide-border">
            {response.candidates.slice(0, 5).map(candidate => (
              <tr key={`${candidate.source}-${candidate.pulseId}`}>
                <th scope="row" className="py-2 font-normal [overflow-wrap:anywhere]">#{candidate.rank} · {candidate.name || "Unnamed opponent"}</th>
                <td className="text-right tabular-nums">{formatPercent(candidate.likelihood)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot aria-label="Unlisted identity likelihoods" className="border-t border-border">
            <tr>
              <th scope="row" className="py-2 font-normal">Unknown player</th>
              <td className="text-right tabular-nums">{formatPercent(unknownLikelihood)}</td>
            </tr>
            <tr>
              <th scope="row" className="font-normal">Outside top five</th>
              <td className="text-right tabular-nums" aria-label={`${formatPercent(otherLikelihood)} likelihood across known candidates outside the top five`}>
                {formatPercent(otherLikelihood)}
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
    </details>
  );
}

function UnverifiedNotice() {
  return (
    <div className="flex items-start gap-2 text-caption leading-relaxed text-text-muted">
      <ShieldQuestion className="mt-0.5 h-4 w-4 flex-none text-warning" aria-hidden />
      <p>
        <strong className="text-text">Treat these as scouting leads.</strong>{" "}
        Pattern match measures similarity. Estimated likelihood is uncalibrated
        and accounts for a possible unknown player. Neither proves identity, and no profile is linked automatically.
      </p>
    </div>
  );
}

function evidenceModeLabel(mode: EvidenceMode | undefined): string {
  switch (mode) {
    case "build_and_control_groups":
      return "Build-order patterns and control-group habits are available";
    case "control_groups_only":
      return "This comparison currently uses control-group habits only";
    case "build_only":
      return "This comparison currently uses build-order patterns only";
    case "actions_only":
      return "This comparison currently uses recorded replay-action habits only";
    case "behavioral":
      return "Build-order, control-group, and replay-action evidence is compared where available";
    default:
      return "Replay behavior evidence is still forming";
  }
}

function validPositive(value: number | null | undefined): boolean {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function finiteCount(value: number | null | undefined): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, Math.round(value))
    : 0;
}

function gameCount(value: number | undefined, qualifier = ""): string {
  const count = finiteCount(value);
  return `${formatNumber(count)} ${qualifier ? qualifier + " " : ""}${count === 1 ? "game" : "games"}`;
}

function clamp01(value: number | null | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function toPercentage(value: number | null | undefined): number {
  return Math.round(clamp01(value) * 100);
}

function formatPercent(value: number | null | undefined): string {
  const bounded = clamp01(value);
  if (bounded > 0 && bounded < 0.005) return "<1%";
  return `${Math.round(bounded * 100)}%`;
}
