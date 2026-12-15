import { formatNumber } from "@/lib/i18n/format";
import type { AssignmentTiming } from "./OpponentIdentityCandidates.types";
import { useFingerprintSubject } from "./FingerprintSubject";
import { formatUnitType } from "./opponentFingerprintMetrics";
import styles from "./OpponentFingerprintComparison.module.css";

function sameOrder(a: number[], b: number[]) {
  return a.length === b.length && a.every((step, i) => step === b[i]);
}

function cameraDifference(a: number[], b: number[]) {
  if (!a.length || !b.length) return "Camera order unavailable.";
  if (sameOrder(a, b)) return "Camera order matches.";
  const index = a.findIndex((slot, i) => slot !== b[i]);
  if (a.length !== b.length || !sameOrder(a.slice(index + 1), b.slice(index + 1))) return "Camera order differs.";
  return `Only camera save ${index + 1} differs (slot ${a[index]} vs ${b[index]}).`;
}

function Example({ side, data }: { side: "Barcode" | "Opponent" | "Candidate"; data: AssignmentTiming["target"] }) {
  const { games, slots, gapsMs, cameraOrder } = data;
  return (
    <div role="group" aria-label={side} className="space-y-2 rounded-lg bg-bg-elevated p-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-2">
        <h6 className={side === "Candidate" ? "text-editorial" : "text-accent-cyan"}>{side}</h6>
        <span className="text-micro text-text-muted">
          {formatNumber(games)} matching {games === 1 ? "game" : "games"}
        </span>
      </div>
      <div>
        <p className="text-micro text-text-muted">Control group order and time gaps</p>
        <ol className="mt-1 flex flex-wrap items-center gap-1" aria-label="Group assignments">
          {slots.map((slot, i) => (
            <li key={i} className="inline-flex items-center gap-1">
              {i > 0 ? (
                <span className="whitespace-nowrap text-micro">
                  <span className="sr-only">After </span>{formatNumber(gapsMs[i - 1])} ms
                  <span aria-hidden> →</span>
                </span>
              ) : null}
              <span className="inline-flex h-6 min-w-6 items-center justify-center rounded-md border border-border-strong bg-bg-surface font-bold">
                <span className="sr-only">Group </span>{slot}
              </span>
            </li>
          ))}
        </ol>
      </div>
      <p className="flex flex-wrap items-baseline gap-x-2 text-micro">
        <span className="text-text-muted">First camera saves</span>
        <span className="font-semibold">{cameraOrder.join(" → ") || "Unavailable"}</span>
      </p>
    </div>
  );
}

/** Show one observed sequence per side. The counts describe matching games, never averaged gaps. */
export function AssignmentTimingComparison({ timing, promoted }: { timing: AssignmentTiming; promoted?: boolean }) {
  const { target, candidate, unitType, profiles, compared } = timing;
  const { aliases, label } = useFingerprintSubject();
  return (
    <section aria-label="Opening assignment timing"
      className="mt-4 min-w-0 space-y-2 border-t border-border pt-4 text-caption tabular-nums [overflow-wrap:anywhere]">
      <h5 className="font-semibold text-text">{promoted ? "Ranked first by assignment timing" : "Opening assignment timing"}</h5>
      <p className="text-micro leading-relaxed text-text-muted">
        Each player assigned one <strong className="text-text">{formatUnitType(unitType)}</strong> to several groups
        in the opening. Similar timing and camera saves appeared in{" "}
        <strong className="text-text">{formatNumber(profiles)} of {formatNumber(compared)}</strong>{" "}
        measured same-race {compared === 1 ? "profile" : "profiles"}. Each example comes from one game.
      </p>
      <div className={styles.assignmentExamples}>
        <Example side={label} data={target} />
        <Example side="Candidate" data={candidate} />
      </div>
      <p className="text-micro font-semibold leading-relaxed">
        {sameOrder(target.gapsMs, candidate.gapsMs) ? "Assignment gaps match." : "Assignment gaps differ."}{" "}
        {sameOrder(target.slots, candidate.slots) ? "Group order matches." : "Group order differs."}{" "}
        {cameraDifference(target.cameraOrder, candidate.cameraOrder)}
      </p>
      <p className="border-l-2 border-warning pl-2 text-micro leading-relaxed text-text-muted">
        {promoted ? "The pattern score stays the same. " : ""}
        The player’s identity remains uncertain.{aliases ? "" : " Live withholds a lead."}
      </p>
    </section>
  );
}
