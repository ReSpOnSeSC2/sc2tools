import { useState } from "react";
import { formatNumber } from "@/lib/i18n/format";
import { Select } from "@/components/ui/Select";
import type { BehaviorMatchDimension, IdentityCandidate } from "./OpponentIdentityCandidates.types";

type Rate = { label: string; measurement: BehaviorMatchDimension };
type Slot = { barcode: number | null; candidate: number | null };

function ratesFor({ evidence }: IdentityCandidate) {
  const rows = [...(evidence.actions?.dimensions ?? []), ...(evidence.controlGroups?.dimensions ?? [])];
  const rates: Rate[] = [];
  // Each row must compare the same time window and event definition. Legacy
  // early-game rates are separate observations, never substitutes for APM.
  const add = (key: string, label: string) => {
    const measurement = rows.find(row => row.key === key);
    if (measurement && (measurement.targetSamples || measurement.candidateSamples)) {
      rates.push({ label, measurement });
    }
    return Boolean(measurement && measurement.targetSamples && measurement.candidateSamples);
  };
  if (!add("apm", "Actions (APM)")) add("input_rate", "Early actions");
  if (!add("spm", "Selections (SPM)")) add("selection_rate", "Early selection changes");
  if (!add("target_rate", "Orders + retargets")) add("target_command_rate", "Point or unit orders");
  add("screen_rate", "Large camera jumps");
  add("event_rate", "Control groups");
  add("command_rate", "Commands");
  return rates;
}

function recallSlots({ evidence }: IdentityCandidate): Slot[] {
  const habits = evidence.controlGroups?.slotHabits;
  if (!habits?.length) return [];
  const hasTarget = habits.some(row => Number.isFinite(row.targetRecallShare));
  const hasCandidate = habits.some(row => Number.isFinite(row.candidateRecallShare));
  if (!hasTarget && !hasCandidate) return [];
  return Array.from({ length: 10 }, (_, index) => {
    const row = habits.find(item => item.slot === index);
    return {
      barcode: row ? row.targetRecallShare : hasTarget ? 0 : null,
      candidate: row ? row.candidateRecallShare : hasCandidate ? 0 : null,
    };
  });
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
export function OpponentFingerprintComparison({ candidates }: { candidates: IdentityCandidate[] }) {
  const [selected, setSelected] = useState("");
  const profiles = candidates.map(player => ({
    player,
    rates: ratesFor(player),
    groups: recallSlots(player),
    cameras: cameraSlots(player),
  })).filter(profile => profile.rates.length || profile.groups.length || profile.cameras.length);
  const current = profiles.find(profile => profile.player.pulseId === selected) ?? profiles[0];
  if (!current) return null;
  const { player, rates, groups, cameras } = current;
  const hasSlots = Boolean(groups.length || cameras.length);
  return (
    <section aria-label="Replay fingerprint" className="rounded-xl border border-border bg-bg-surface p-3 sm:p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h4 className="font-display text-body font-bold">Replay fingerprint</h4>
        {profiles.length > 1 ? (
          <div className="w-full min-w-0 sm:w-64">
            <Select
              aria-label="Compare barcode with"
              className="min-h-11 truncate"
              value={player.pulseId}
              onChange={event => setSelected(event.target.value)}
            >
              {profiles.map(({ player: option }) => (
                <option key={option.pulseId} value={option.pulseId}>
                  #{option.rank} · {option.name || "Unnamed opponent"}{option.region ? " · " + option.region : ""}
                </option>
              ))}
            </Select>
          </div>
        ) : null}
      </div>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-caption font-semibold" aria-live="polite">
        <span className="inline-flex items-center gap-1.5 text-accent-cyan">
          <span className="h-3 w-3 rounded-sm bg-accent-cyan" aria-hidden />Barcode
        </span>
        <span className="inline-flex min-w-0 items-center gap-1.5 text-editorial">
          <span className="h-3 w-3 flex-none rounded-full bg-editorial" aria-hidden />
          <span className="[overflow-wrap:anywhere]">Candidate #{player.rank} · {player.name || "Unnamed opponent"}</span>
        </span>
        <span className="text-text-muted">
          {Math.round(player.patternMatch * 100)}% pattern match · {player.source === "community" ? "Replay database" : player.sample.databaseGames ? "History + database" : "Your history"}
        </span>
      </div>
      <div className={`mt-3 grid min-w-0 gap-5 ${hasSlots && rates.length ? "lg:grid-cols-2" : ""}`}>
        {rates.length ? <PaceTable rates={rates} /> : null}
        {hasSlots ? (
          <div className="min-w-0 space-y-4">
            {groups.length ? <SlotChart title="Share of group recalls" slots={groups} /> : null}
            {cameras.length && cameras.some(slot => slot.barcode || slot.candidate) ? (
              <SlotChart title="Games with a camera save" slots={cameras} />
            ) : cameras.length ? (
              <p className="rounded-lg border border-dashed border-border p-3 text-micro text-text-muted">
                No camera saves in the available recordings.
                {cameras[0].barcode === null ? " Barcode camera data unavailable." : ""}
                {cameras[0].candidate === null ? " Candidate camera data unavailable." : ""}
              </p>
            ) : null}
          </div>
        ) : null}
      </div>
      <p className="mt-3 border-t border-border pt-3 text-micro leading-relaxed text-text-muted">
        {rates.length ? "Rates are medians. APM and SPM cover the whole game. Other rates cover up to the first 10 minutes. Point and unit orders approximate clicks. " : ""}
        A dash means no measurement was available.
      </p>
    </section>
  );
}

function PaceTable({ rates }: { rates: Rate[] }) {
  return (
    <table className="w-full table-fixed text-right text-caption">
      <caption className="sr-only">Median events per minute</caption>
      <thead className="text-micro">
        <tr>
          <th scope="col" className="w-[38%] pb-2 text-left text-text-muted sm:w-[44%]">Per minute</th>
          <th scope="col" className="pb-2 text-accent-cyan">Barcode</th>
          <th scope="col" className="pb-2 text-editorial">Candidate</th>
        </tr>
      </thead>
      <tbody>
        {rates.map(({ label, measurement }) => (
          <tr key={measurement.key} className="border-t border-border">
            <th scope="row" className="py-1.5 pr-1 text-left font-medium leading-snug text-text-muted">{label}</th>
            <PaceValue value={measurement.targetValue} samples={measurement.targetSamples} />
            <PaceValue value={measurement.candidateValue} samples={measurement.candidateSamples} />
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function PaceValue({ value, samples }: { value?: number; samples: number }) {
  if (!samples || typeof value !== "number" || !Number.isFinite(value)) {
    return <td aria-label="No measurement">—</td>;
  }
  return (
    <td className="py-1.5 tabular-nums">
      <span className="font-display font-bold">{formatNumber(value, { maximumFractionDigits: 1 })}</span>
      <span className="block text-micro text-text-dim sm:ml-1.5 sm:inline-block">
        {samples} {samples === 1 ? "game" : "games"}
      </span>
    </td>
  );
}

function slotPercent(value: number | null) {
  if (value === null) return "—";
  if (value > 0 && value < 0.005) return "<1";
  return String(Math.round(value * 100));
}

function SlotChart({ title, slots }: { title: string; slots: Slot[] }) {
  return (
    <table className="w-full table-fixed text-center text-micro tabular-nums">
      <caption className="mb-1 text-left font-semibold text-text">
        {title} <span className="font-normal text-text-muted">(% by slot)</span>
      </caption>
      <thead>
        <tr>
          <th scope="col" className="w-8 sm:w-[4.5rem]"><span className="sr-only">Player</span></th>
          {slots.map(({ barcode, candidate }, index) => (
            <th key={index} scope="col" className="text-text-muted">
              <span className="sr-only">Slot </span>{index}
              <span className="my-1 flex h-12 items-end justify-center gap-px border-b border-border bg-bg-elevated/60" aria-hidden>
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
            <th scope="row" className="text-left">
              <span className="sr-only sm:not-sr-only">{side === "barcode" ? "Barcode" : "Candidate"}</span>
              <span className={`block h-3 w-3 sm:hidden ${side === "barcode" ? "rounded-sm bg-accent-cyan" : "rounded-full bg-editorial"}`} aria-hidden />
            </th>
            {slots.map((slot, index) => (
              <td key={index} className="px-0 font-semibold">
                {slotPercent(slot[side])}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
