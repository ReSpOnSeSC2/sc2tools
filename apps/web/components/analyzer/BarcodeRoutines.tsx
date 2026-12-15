import { useId, useState } from "react";
import { ChevronDown } from "lucide-react";
import { Button } from "@/components/ui";
import { formatNumber } from "@/lib/i18n/format";
import type { BarcodeRoutine } from "./OpponentIdentityCandidates.types";
import { useFingerprintSubject } from "./FingerprintSubject";
import { formatGroupTime, formatUnitType } from "./opponentFingerprintMetrics";
import styles from "./OpponentFingerprintComparison.module.css";

const titles = {
  opening: "First distinct group assignments in minute one",
  shared: "Same unit in multiple groups",
  switch: "Group change",
  camera: "First distinct camera slots saved",
};

function composition({ type, types }: BarcodeRoutine["steps"][number]) {
  return types?.length ? types.map(formatUnitType).join(" + ") : formatUnitType(type);
}

function OpeningSteps({ steps }: Pick<BarcodeRoutine, "steps">) {
  return (
    <span className="flex flex-wrap gap-x-2 gap-y-1.5">
      {steps.map((step, i) => (
        <span key={i} className="inline-flex min-w-0 items-center gap-1.5">
          {i > 0 ? <span className="text-text-muted">→</span> : null}
          <span className="inline-flex h-6 min-w-6 items-center justify-center rounded-md border border-border-strong">
            <span className="sr-only">Group </span>{step.slot}
          </span>
          <span>{composition(step)}</span>
        </span>
      ))}
    </span>
  );
}

function RoutineSteps({ kind, steps, cameras, opening }: BarcodeRoutine) {
  if (kind === "camera") return <>Slots {cameras.join(" → ")}</>;
  if (kind === "shared") return <>
    {formatUnitType(steps[0].type)} in groups {steps.map(step => step.slot).join(" + ")} at once
  </>;
  if (kind === "switch") return <>
    {opening?.length ? <OpeningSteps steps={opening} /> : null}
    <span className="block">{opening?.length ? "Then group" : "Group"} {steps[0].slot} · {steps.map(composition).join(" → ")}</span>
  </>;
  return <OpeningSteps steps={steps} />;
}

function Routine({ routine }: { routine: BarcodeRoutine }) {
  const { label: targetLabel } = useFingerprintSubject();
  const { kind, cameras, profiles, compared } = routine;
  const title = useId();
  const label = kind === "switch" && routine.opening?.length ? titles.opening : titles[kind];
  return (
    <div className={styles.routine}>
      <div className="space-y-1">
        <h6 id={title} className="space-y-1">
          <span className="block text-micro font-medium text-text-muted">{label}</span>
          <span className="block space-y-1 font-semibold text-text"><RoutineSteps {...routine} /></span>
          {kind !== "camera" && cameras.length ? (
            <span className="block text-micro font-medium text-text">
              First distinct camera slots saved in the same game{" "}
              <span className="inline-block tabular-nums">{cameras.join(" → ")}</span>
            </span>
          ) : null}
        </h6>
        <p className="text-micro text-text-muted">
          {compared > 0 ? <>
            Seen in <strong className="text-text">{formatNumber(profiles)} of {formatNumber(compared)}</strong>{" "}
            measured same-race {compared === 1 ? "profile" : "profiles"}
          </> : "No comparable same-race profiles"}
        </p>
      </div>
      <table aria-labelledby={title} className="w-full table-fixed text-right">
        <thead className="text-micro leading-tight text-text-muted">
          <tr>
            <th scope="col" className="w-[32%] text-left"><span className="sr-only">Player</span></th>
            <th scope="col" className="w-[30%] pl-1">Games</th>
            <th scope="col" className="pl-1">
              {kind === "camera" ? "Median last save" : kind === "switch" ? "Median switch time" : "Median group time"}
            </th>
          </tr>
        </thead>
        <tbody>
          {(["target", "candidate"] as const).map(side => {
            const { games, samples, atSec } = routine[side];
            return (
              <tr key={side}>
                <th scope="row" className="pt-1 text-left">
                  {side === "target"
                    ? <span className="text-accent-cyan">{targetLabel}</span>
                    : <span className="text-editorial">Candidate</span>}
                </th>
                {samples ? <>
                  <td className="pl-1 pt-1" aria-label={`${formatNumber(games)} of ${formatNumber(samples)} ${samples === 1 ? "game" : "games"}`}>
                    {formatNumber(games)}/<wbr />{formatNumber(samples)}
                  </td>
                  <td className="pl-1 pt-1 font-semibold">
                    {games ? formatGroupTime(atSec) : <span className="font-normal text-text-muted">Not seen</span>}
                  </td>
                </> : <td colSpan={2} className="pl-1 pt-1 text-text-muted">No data</td>}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** Keep the barcode's order, including routines absent from this candidate's games. */
export function BarcodeRoutines({ routines, bonus }: { routines: BarcodeRoutine[]; bonus?: number }) {
  const { label } = useFingerprintSubject();
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();
  const measured = routines.filter(row => row.candidate.samples);
  const shared = measured.filter(row => row.candidate.games).length;
  if (!routines.length && !bonus) return null;
  return (
    <section aria-label={`${label} routines`} className="mt-4 min-w-0 space-y-3 border-t border-border pt-4 text-caption tabular-nums [overflow-wrap:anywhere]">
      <div className="space-y-1">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <h5 className="font-semibold text-text">{label} routines</h5>
          {bonus != null ? (
            <p className="text-micro text-text-muted">
              Full-history bonus{" "}
              <strong className="whitespace-nowrap text-text">
                +{formatNumber(100 * bonus, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} / 100
              </strong>
            </p>
          ) : null}
        </div>
        {routines.length ? <p className="text-micro leading-relaxed text-text-muted">
          Each game counts once per routine. Times mark the last group step or the last save
          for camera-only routines. A match can’t prove identity.
        </p> : null}
      </div>
      {routines.length ? <Routine routine={routines[0]} /> : null}
      {routines.length > 1 ? <>
        <div className="flex flex-wrap items-center justify-between gap-x-2">
          <p className="text-micro text-text-muted" aria-live="polite">
            {measured.length
              ? `Candidate used ${shared} of ${measured.length} measured ${measured.length === 1 ? "routine" : "routines"}`
              : "No candidate data for these routines"}
          </p>
          <Button size="sm" variant="ghost" className="min-h-11" aria-expanded={expanded} aria-controls={detailsId}
            onClick={() => setExpanded(!expanded)}
            iconRight={<ChevronDown aria-hidden className={`h-4 w-4 ${expanded ? "rotate-180" : ""}`} />}>
            {expanded ? "Show fewer routines" : `Show all ${routines.length} routines`}
          </Button>
        </div>
        <div hidden={!expanded} id={detailsId} className="space-y-3">
          {expanded ? routines.slice(1).map((routine, i) => (
            <div key={i} className="border-t border-border pt-3">
              <Routine routine={routine} />
            </div>
          )) : null}
        </div>
      </> : null}
    </section>
  );
}
