import type { ReactNode } from "react";
import { formatNumber } from "@/lib/i18n/format";
import type { GroupLayout, IdentityMatchTarget, OpponentIdentityCandidatesResponse } from "./OpponentIdentityCandidates.types";
import { formatGroupTime, formatUnitType } from "./opponentFingerprintMetrics";

export function CharacterNames({ names }: { names: IdentityMatchTarget["otherNames"] }) {
  if (!names?.length) return null;
  return (
    <section aria-label="Also seen on this character" className="rounded-lg border border-line p-3 text-caption">
      <h4 className="font-semibold">Also seen on this character</h4>
      <ul className="my-1 flex flex-wrap gap-x-4 gap-y-1">
        {names.slice(0, 5).map(({ name, games }) => (
          <li key={name} className="min-w-0 [overflow-wrap:anywhere]">
            <bdi>{name}</bdi>{" "}
            <span className="text-text-muted">({formatNumber(games)} {games === 1 ? "game" : "games"})</span>
          </li>
        ))}
      </ul>
      <p className="text-micro text-text-muted">These names come from replays of this character. They add no points to the gameplay comparison.</p>
    </section>
  );
}

function SharedAssignment({ layout }: { layout?: GroupLayout }) {
  if (!layout) return null;
  const opening = layout.routines?.find(row => row.kind === "opening" && row.steps.length >= 2
    && row.target.games >= 2 && row.candidate.games >= 2);
  if (opening) {
    const { steps, cameras, target, candidate } = opening;
    const sequence = steps.map(step => {
      const units = step.types?.length ? step.types : [step.type];
      return units.map(formatUnitType).join(" + ") + " on " + step.slot;
    });
    return (
      <span className="w-full space-y-1 text-micro leading-relaxed text-text-muted [overflow-wrap:anywhere]">
        <strong className="block text-text">
          {sequence.join(" → ")}
          {cameras.length ? ` · Camera saves ${cameras.join(" → ")}` : ""}
        </strong>
        <span className="flex flex-wrap gap-x-4 gap-y-1 tabular-nums">
          <span>Opponent {formatNumber(target.games)}/{formatNumber(target.samples)} games</span>
          <span>Candidate {formatNumber(candidate.games)}/{formatNumber(candidate.samples)} games</span>
        </span>
        {target.atSec != null && candidate.atSec != null ? (
          <span className="block tabular-nums">
            Median last assignment · {formatGroupTime(target.atSec)} vs {formatGroupTime(candidate.atSec)}
          </span>
        ) : null}
      </span>
    );
  }
  for (const { unitType, slots } of layout.rows) {
    const match = slots.find(slot => slot.targetGames >= 2 && slot.candidateGames >= 2);
    if (match) return (
      <span className="w-full text-micro text-text-muted [overflow-wrap:anywhere]">
        <strong className="text-text">{formatUnitType(unitType)} on group {match.slot}</strong>
        {" · "}{formatNumber(match.targetGames)} opponent games · {formatNumber(match.candidateGames)} candidate games
      </span>
    );
  }
  return null;
}

export function OpponentAliasResults({ response, assessment, children }: {
  response: OpponentIdentityCandidatesResponse;
  assessment: Pick<NonNullable<OpponentIdentityCandidatesResponse["assessment"]>, "reason" | "status"> | undefined;
  children: ReactNode;
}) {
  const { candidates } = response;
  const strong = assessment?.status === "lead" && candidates[0].confidence !== "low" && response.scope.community?.status !== "unavailable";
  return (
    <section aria-label="Possible aliases by gameplay" className="space-y-3">
      <div className={`rounded-lg border-l-4 bg-bg-elevated p-3 text-caption ${strong ? "border-accent-cyan" : "border-warning"}`}>
        <h4 aria-live="polite" className="font-semibold">
          {strong ? "Close gameplay match" : assessment?.status === "ambiguous"
            ? "Several similar profiles · alias uncertain" : "Evidence is inconclusive"}
        </h4>
        <p className="mt-1 leading-relaxed text-text-muted">
          {assessment?.reason || "More replays may help distinguish these profiles."}
        </p>
      </div>
      <ol aria-label="Ranked possible aliases" className="divide-y divide-border text-caption">
        {candidates.slice(0, 5).map(({ name, pulseId, region, rank, rankScore, patternMatch, sample, evidence }) => (
          <li key={pulseId} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2">
            <span className="min-w-0 [overflow-wrap:anywhere]">
              <strong>#{rank} · <bdi>{name || "Unnamed opponent"}</bdi></strong>
              {region ? ` · ${region}` : ""}
            </span>
            <span className="flex flex-wrap gap-x-3 gap-y-1 text-micro tabular-nums text-text-muted">
              {typeof rankScore === "number" && Number.isFinite(rankScore) ? (
                <span>Ranking score <strong className="text-text">{(rankScore * 100).toFixed(1)} / 100</strong></span>
              ) : null}
              <span>{Math.round(patternMatch * 100)}% recent pattern match</span>
              <span>{formatNumber(sample.candidateGames)} candidate {sample.candidateGames === 1 ? "game" : "games"}</span>
            </span>
            <SharedAssignment layout={evidence.controlGroups?.layoutHabits} />
          </li>
        ))}
      </ol>
      <details className="rounded-lg border border-border px-3">
        <summary className="min-h-11 cursor-pointer rounded-lg py-3 text-caption font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
          Compare replay evidence
        </summary>
        <div className="space-y-4 pb-3">{children}</div>
      </details>
    </section>
  );
}
