import { useState } from "react";
import { formatNumber } from "@/lib/i18n/format";
import { Select } from "@/components/ui/Select";
import { formatMeasuredShare } from "./opponentFingerprintMetrics";
import { linkedRegions } from "./opponentIdentityRegions";
import type { BehaviorMatchDimension, IdentityCandidate } from "./OpponentIdentityCandidates.types";
import { ControlGroupLayout } from "./ControlGroupLayout";
import { useFingerprintSubject } from "./FingerprintSubject";
import { BarcodeRoutines } from "./BarcodeRoutines";
import { AssignmentTimingComparison } from "./AssignmentTimingComparison";
import styles from "./OpponentFingerprintComparison.module.css";

type Metric = { label: string; measurement: BehaviorMatchDimension };
type Slot = { barcode: number | null; candidate: number | null };

const presets = [
  ["custom", "Custom"], ["default", "Default"], ["gridLeft", "Grid (left side)"], ["usDefault", "US Default"],
] as const;

function hotkeyRows({ evidence: { hotkeyProfiles } }: IdentityCandidate) {
  if (!hotkeyProfiles) return [];
  const count = (n: number) => Number.isSafeInteger(n) && n > 0 ? n : 0;
  return presets.map(([key, label]) => ({
    label, target: count(hotkeyProfiles.target[key]), candidate: count(hotkeyProfiles.candidate[key]),
  })).filter(row => row.target || row.candidate);
}

function HotkeyPresets({ rows }: { rows: ReturnType<typeof hotkeyRows> }) {
  const { label } = useFingerprintSubject();
  const target = rows.reduce((sum, row) => sum + row.target, 0);
  const candidate = rows.reduce((sum, row) => sum + row.candidate, 0);
  return (
    <section aria-label="Hotkey presets" className="mt-4 border-t border-border pt-4">
      <h5 className="text-caption font-semibold text-text">Hotkey presets</h5>
      <p className="mt-1 text-micro leading-relaxed text-text-muted">
        Counts show games with each preset recorded at the start of play. Individual key bindings,
        such as Z for Patrol, are unavailable.
      </p>
      <table className={`${styles.metrics} mt-3 w-full table-fixed text-right text-caption tabular-nums [overflow-wrap:anywhere]`}>
        <caption className="sr-only">Games by hotkey preset</caption>
        <thead className="border-b border-border text-micro">
          <tr className="align-top">
            <th scope="col" className="pb-2 text-left text-text-muted">Preset</th>
            <th scope="col" className="pb-2 pl-1 text-accent-cyan">
              {label}{target ? <SampleCount count={target} /> : null}
            </th>
            <th scope="col" className="pb-2 pl-1 text-editorial">
              Candidate{candidate ? <SampleCount count={candidate} /> : null}
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {rows.map(row => (
            <tr key={row.label}>
              <th scope="row" className="py-1.5 text-left font-medium">{row.label}</th>
              <td className="py-1.5 pl-1">{target ? formatNumber(row.target) : "No data"}</td>
              <td className="py-1.5 pl-1">{candidate ? formatNumber(row.candidate) : "No data"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function measurementsFor({ evidence }: IdentityCandidate) {
  const rows = [...(evidence.actions?.dimensions ?? []), ...(evidence.controlGroups?.dimensions ?? [])];
  const metrics: Metric[] = [];
  // Each row must compare the same time window and event definition. Legacy
  // early-game rates are separate observations, never substitutes for APM.
  const add = (key: string, label: string) => {
    const measurement = rows.find(row => row.key === key);
    if (measurement && (measurement.targetSamples || measurement.candidateSamples)) {
      metrics.push({ label, measurement });
    }
    return Boolean(measurement && measurement.targetSamples && measurement.candidateSamples);
  };
  const apm = add("apm", "Actions (APM)");
  // The legacy wire key "spm" means selections, never screen switches.
  const selections = add("spm", "Selections");
  add("screen_rate", "Screens per minute");
  if (!apm) add("input_rate", "Early actions");
  if (!selections) add("selection_rate", "Early selection changes");
  if (!add("target_rate", "Orders + retargets")) add("target_command_rate", "Point or unit orders");
  add("event_rate", "Control-group actions");
  add("command_rate", "Commands");
  add("queued_commands", "Queued command share");
  return metrics;
}

function cameraSlots({ evidence }: IdentityCandidate): Slot[] {
  const habits = evidence.actions?.cameraHabits;
  if (!habits || (!habits.targetSamples && !habits.candidateSamples)) return [];
  return Array.from({ length: 8 }, (_, index) => {
    const row = habits.slots.find(item => item.slot === index);
    return {
      barcode: habits.targetSamples ? (row?.targetGames ?? 0) / habits.targetSamples : null,
      candidate: habits.candidateSamples ? (row?.candidateGames ?? 0) / habits.candidateSamples : null,
    };
  });
}

/** Switch between results without another search. A refresh may reorder or remove a player. */
export function OpponentFingerprintComparison({ candidates, archiveTarget, wholeHistory }: {
  candidates: IdentityCandidate[]; archiveTarget?: string | null; wholeHistory?: boolean;
}) {
  const [selected, setSelected] = useState("");
  const { label, subject } = useFingerprintSubject();
  const profiles = candidates.map(player => ({
    player,
    regions: linkedRegions(player),
    metrics: measurementsFor(player),
    presets: hotkeyRows(player),
    bonus: typeof player.routineBonus === "number" && player.routineBonus >= 0 && player.routineBonus <= 0.06
      ? player.routineBonus : undefined,
    layout: player.evidence.controlGroups?.layoutHabits,
    routines: player.evidence.controlGroups
      ? player.evidence.controlGroups.layoutHabits?.routines : player.evidence.routines,
    cameras: cameraSlots(player),
  })).filter(profile => archiveTarget || profile.metrics.length || profile.layout?.rows.length
    || profile.routines?.length || profile.cameras.length || profile.presets.length || profile.bonus
    || profile.player.evidence.assignmentTiming);
  const current = profiles.find(profile => profile.player.pulseId === selected) ?? profiles[0];
  if (!current) return null;
  const { player, metrics, layout, routines, cameras } = current;
  const fullComparison = wholeHistory || layout?.wholeHistory || current.bonus != null || !!player.evidence.assignmentTiming;
  const hasSlots = Boolean(cameras.length);

  return (
    <section aria-label="Replay fingerprint" className={`${styles.panel} min-w-0 rounded-xl border border-border bg-bg-surface p-3 sm:p-4`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h4 className="font-display text-body font-bold">Replay fingerprint</h4>
        {profiles.length > 1 ? (
          <div className={`${styles.chooser} min-w-0`}>
            <Select
              aria-label={`Compare ${subject} with`}
              className="min-h-11 truncate"
              value={player.pulseId}
              onChange={event => setSelected(event.target.value)}
            >
              {profiles.map(({ player: option, regions }) => (
                <option key={option.pulseId} value={option.pulseId}>
                  #{option.rank} · {option.name || "Unnamed opponent"}{regions
                    ? ` · ${regions.join(" + ")} (linked)` : option.region ? " · " + option.region : ""}
                </option>
              ))}
            </Select>
          </div>
        ) : null}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-caption font-semibold" aria-live="polite">
        <span className="inline-flex items-center gap-1.5 text-accent-cyan">
          <span className="h-3 w-3 rounded-sm bg-accent-cyan" aria-hidden />{label}
        </span>
        <span className="inline-flex min-w-0 items-center gap-1.5 text-editorial">
          <span className="h-3 w-3 flex-none rounded-full bg-editorial" aria-hidden />
          <span className="[overflow-wrap:anywhere]">
            Candidate #{player.rank} · {player.name || "Unnamed opponent"}
            {current.regions ? ` · Linked profiles ${current.regions.join(" + ")}` : null}
          </span>
        </span>
        <span className="text-text-muted">
          {Math.round(player.patternMatch * 100)}% {fullComparison ? "recent pattern match" : "pattern match"} · {player.source === "community" ? "Replay database" : player.sample.databaseGames ? "History + database" : "Your history"}
        </span>
      </div>
      {fullComparison ? <p className="mt-2 text-micro leading-relaxed text-text-muted">
        The ranking uses the full available history. Rates and camera charts below use the recent replay sample.
      </p> : null}
      {player.evidence.assignmentTiming ? (
        <AssignmentTimingComparison timing={player.evidence.assignmentTiming} promoted={player.assignmentTimingPriority} />
      ) : null}
      {current.presets.length ? <HotkeyPresets rows={current.presets} /> : null}
      {player.routinePriority && !player.assignmentTimingPriority ? (
        <p className="mt-3 border-l-2 border-accent-cyan pl-3 text-caption leading-relaxed text-text-muted">
          <strong className="text-text">Ranked first by routine</strong>{" · "}
          A repeated opening and two later control-group changes outweighed another candidate’s higher
          overall score. The player’s identity remains uncertain.
        </p>
      ) : null}
      {routines?.length || current.bonus ? (
        <BarcodeRoutines key={player.pulseId} routines={routines ?? []} bonus={current.bonus} />
      ) : null}
      {layout?.rows.length || archiveTarget ? (
        <ControlGroupLayout layout={layout} targetId={archiveTarget} candidateId={player.pulseId} />
      ) : null}
      <div className={`${styles.comparison} mt-4 grid min-w-0 items-start gap-6 ${hasSlots && metrics.length ? styles.split : ""}`}>
        {metrics.length ? <MeasurementTable metrics={metrics} /> : null}
        {hasSlots ? (
          <div className="min-w-0 space-y-6">
            {cameras.length && cameras.some(slot => slot.barcode || slot.candidate) ? (
              <div>
                <SlotChart title="Games with a camera hotkey save" slots={cameras} samples={player.evidence.actions?.cameraHabits} />
                <p className="mt-2 text-micro leading-relaxed text-text-muted">
                  100% means a save in that slot in every measured game. Slots 0–7 don’t identify
                  the physical keys or prove a hotkey recall.
                </p>
              </div>
            ) : cameras.length ? (
              <p className="rounded-lg border border-dashed border-border p-3 text-micro text-text-muted">
                No camera hotkey saves in the available recordings.
                {cameras[0].barcode === null ? ` ${label} camera data unavailable.` : ""}
                {cameras[0].candidate === null ? " Candidate camera data unavailable." : ""}
              </p>
            ) : null}
          </div>
        ) : null}
      </div>
      <details className="mt-4 border-t border-border text-micro leading-relaxed text-text-muted">
        <summary className="cursor-pointer rounded-md py-3 font-semibold text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
          How these measurements work
        </summary>
        <div className="space-y-2">
          <p>Pattern match measures similarity. It does not predict the chance of a correct identification.
            A dash means a measurement is missing. Zero means the replay recorded none.</p>
          <p><strong className="text-text">Screens per minute</strong> estimates screen switches from camera jumps
            of at least 10 map units between consecutive positions. We divide the count by the minutes observed,
            up to the first 10 minutes. No camera bookmark is required.</p>
          <p><strong className="text-text">Control-group habits</strong> compare assignments, recalls, double taps,
            switching between groups, unit membership and commands after recalls. The action rate excludes clears.
            For each game with recalls, we divide each slot’s recalls by all recalls, then average each slot’s
            share across games. See Compare evidence for the recall breakdown.</p>
          <p><strong className="text-text">Queued command share</strong> is the median across games of commands
            flagged as queued divided by all commands. The total includes recorded repeats and excludes
            retargets. Games with no commands are skipped. For example, 12 queued commands out of 80 give 15% for that game.</p>
          <p><strong className="text-text">Camera hotkeys</strong> are saved camera positions.
            The chart counts each slot once per game, even if the player saves it several times.
            The similarity score uses the share of all saves in each slot, averaged across games.
            Games without saves form a separate category. Point and unit orders approximate clicks.</p>
        </div>
      </details>
    </section>
  );
}

function sharedSamples(metrics: Metric[], key: "targetSamples" | "candidateSamples") {
  const samples = new Set(metrics.map(row => row.measurement[key]).filter(count => count > 0));
  return samples.size === 1 ? [...samples][0] : null;
}

function SampleCount({ count }: { count: number }) {
  return (
    <span className="mt-0.5 block text-micro font-normal tabular-nums text-text-muted">
      {formatNumber(count)} {count === 1 ? "game" : "games"}
    </span>
  );
}

function MeasurementTable({ metrics }: { metrics: Metric[] }) {
  const { label } = useFingerprintSubject();
  const target = sharedSamples(metrics, "targetSamples");
  const candidate = sharedSamples(metrics, "candidateSamples");
  const wholeGame = metrics.filter(({ measurement: { key } }) => key === "apm" || key === "spm");
  const opening = metrics.filter(row => !wholeGame.includes(row));
  const hasScreens = opening.some(({ measurement }) => measurement.key === "screen_rate");
  return (
    <div className="min-w-0">
      <table className={`${styles.metrics} w-full table-fixed text-right text-caption [overflow-wrap:anywhere]`}>
        <caption className="sr-only">Median replay measurements</caption>
        <thead className="text-micro">
          <tr className="align-top">
            <th scope="col" className="pb-2 text-left text-text-muted">Median per game</th>
            <th scope="col" className="pb-2 pl-1 text-accent-cyan">
              {label}{target ? <SampleCount count={target} /> : null}
            </th>
            <th scope="col" className="pb-2 pl-1 text-editorial">
              Candidate{candidate ? <SampleCount count={candidate} /> : null}
            </th>
          </tr>
        </thead>
        {[wholeGame, opening].map(rows => rows.length ? (
          <tbody key={rows === wholeGame ? "whole" : "opening"}>
            <tr className="border-y border-border bg-bg-elevated/50">
              <th scope="rowgroup" colSpan={3} className="px-2 py-1.5 text-left text-micro font-semibold text-text-muted">
                {rows === wholeGame ? "Whole game" : "First 10 minutes or less"}
              </th>
            </tr>
            {rows.map(({ label, measurement: m }) => {
              const share = m.key === "queued_commands";
              return (
                <tr key={m.key} className="border-b border-border last:border-b-0">
                  <th scope="row" className="py-2 pr-1 text-left font-medium leading-snug text-text-muted">
                    <span>{label}</span>
                    {m.key === "screen_rate" ? (
                      <span className="block text-micro font-normal">Jumps ≥10 map units</span>
                    ) : !share && m.key !== "apm" ? <span className="whitespace-nowrap text-micro font-normal"> / min</span> : null}
                  </th>
                  <MetricValue value={m.targetValue} samples={m.targetSamples} showSamples={!target} share={share} />
                  <MetricValue value={m.candidateValue} samples={m.candidateSamples} showSamples={!candidate} share={share} />
                </tr>
              );
            })}
          </tbody>
        ) : null)}
      </table>
      {!hasScreens ? (
        <p className="mt-2 text-micro leading-relaxed text-text-muted">
          Screens per minute unavailable. Re-sync older replays to check for camera movement data.
        </p>
      ) : null}
    </div>
  );
}

function MetricValue({ value, samples, showSamples, share }: {
  value?: number; samples: number; showSamples: boolean; share: boolean;
}) {
  if (!samples || typeof value !== "number" || !Number.isFinite(value)) {
    return <td aria-label="No measurement">—</td>;
  }
  return (
    <td className="py-2 pl-1 tabular-nums">
      <span className="font-display font-bold">
        {share ? formatMeasuredShare(value) : formatNumber(value, { maximumFractionDigits: 1 })}
      </span>
      {showSamples ? <SampleCount count={samples} /> : null}
    </td>
  );
}

function slotPercent(value: number | null) {
  if (value === null) return "—";
  if (value > 0 && value < 0.005) return "<1";
  if (value < 1 && value >= 0.995) return ">99";
  return String(Math.round(value * 100));
}

function SlotChart({ title, slots, samples }: {
  title: string;
  slots: Slot[];
  samples?: Pick<BehaviorMatchDimension, "targetSamples" | "candidateSamples">;
}) {
  const half = slots.length / 2;
  const { subject } = useFingerprintSubject();
  return (
    <div className={styles.chart} role="group" aria-label={title}>
      <h5 className="text-caption font-semibold text-text">
        {title} <span className="text-micro font-normal text-text-muted">(% by slot)</span>
      </h5>
      {samples ? (
        <p className="mt-1 text-micro leading-relaxed text-text-muted">
          {samples.targetSamples} {subject} {samples.targetSamples === 1 ? "game" : "games"} ·{" "}
          {samples.candidateSamples} candidate {samples.candidateSamples === 1 ? "game" : "games"}
        </p>
      ) : null}
      <div className={`${styles.halves} mt-2`}>
        <SlotTable title={title} slots={slots.slice(0, half)} start={0} />
        <SlotTable title={title} slots={slots.slice(half)} start={half} />
      </div>
    </div>
  );
}

function SlotTable({ title, slots, start }: { title: string; slots: Slot[]; start: number }) {
  const { label } = useFingerprintSubject();
  return (
    <table className="w-full table-fixed text-center text-micro tabular-nums">
      <caption className="sr-only">{title} · percent by slot {start}–{start + slots.length - 1}</caption>
      <thead>
        <tr>
          <th scope="col" className={styles.player}><span className="sr-only">Player</span></th>
          {slots.map(({ barcode, candidate }, index) => (
            <th key={index} scope="col" className="px-0.5 text-text-muted">
              <span className="sr-only">Slot </span>{start + index}
              <span className="mb-1.5 mt-1 flex h-14 items-end justify-center gap-0.5 border-b border-border bg-bg-elevated/60" aria-hidden>
                <span className="w-1/3 max-w-3 bg-accent-cyan" style={{ height: `${(barcode ?? 0) * 100}%` }} />
                <span className="w-1/3 max-w-3 rounded-t-full bg-editorial" style={{ height: `${(candidate ?? 0) * 100}%` }} />
              </span>
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {(["barcode", "candidate"] as const).map(side => (
          <tr key={side} className={side === "barcode" ? "text-accent-cyan" : "text-editorial"}>
            <th scope="row" className={`${styles.player} text-left`}>
              <span>{side === "barcode" ? label : "Candidate"}</span>
            </th>
            {slots.map((slot, index) => (
              <td key={index} className="py-0.5 font-semibold">
                {slotPercent(slot[side])}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
