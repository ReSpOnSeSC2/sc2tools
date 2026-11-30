"use client";

import { Field } from "@/components/ui/Field";
import { Input } from "@/components/ui/Input";
import type { FightModel } from "@/lib/fights/model";
import { formatNumber } from "@/lib/i18n/format";

const MAX_MINUTES = 999;
const MAX_MMR = 10_000;

export type FightContextFields = { minutes: string; seconds: string; aMmr: string; bMmr: string };
export const EMPTY_FIGHT_CONTEXT: FightContextFields = { minutes: "", seconds: "", aMmr: "", bMmr: "" };

function readInteger(value: string | null, min: number, max: number) {
  if (value === null || !/^\d{1,5}$/.test(value)) return null;
  const number = Number(value);
  return number >= min && number <= max ? number : null;
}

export function readFightContext(query: URLSearchParams): FightContextFields {
  const elapsed = readInteger(query.get("t"), 0, MAX_MINUTES * 60 + 59);
  return {
    minutes: elapsed === null ? "" : String(Math.floor(elapsed / 60)),
    seconds: elapsed === null ? "" : String(elapsed % 60),
    aMmr: String(readInteger(query.get("ammr"), 1, MAX_MMR) ?? ""),
    bMmr: String(readInteger(query.get("bmmr"), 1, MAX_MMR) ?? ""),
  };
}

export function fightContextValues(fields: FightContextFields) {
  const minutes = readInteger(fields.minutes || "0", 0, MAX_MINUTES);
  const seconds = readInteger(fields.seconds || "0", 0, 59);
  return {
    elapsedSeconds: (fields.minutes || fields.seconds) && minutes !== null && seconds !== null ? minutes * 60 + seconds : null,
    aMmr: readInteger(fields.aMmr, 1, MAX_MMR),
    bMmr: readInteger(fields.bMmr, 1, MAX_MMR),
  };
}

export function FightContextInputs({ values, onChange }: {
  values: FightContextFields;
  onChange: (next: FightContextFields) => void;
}) {
  function field(key: keyof FightContextFields, label: string, min: number, max: number) {
    const value = values[key];
    const error = value !== "" && readInteger(value, min, max) === null ? `Enter ${min} through ${formatNumber(max)}.` : undefined;
    return (
      <Field label={label} className="min-w-0" htmlFor={`fight-context-${key}`} error={error}>
        <Input type="number" min={min} max={max} step={1} inputMode="numeric" className="min-h-11"
          value={value} onChange={(event) => onChange({ ...values, [key]: event.target.value })} />
      </Field>
    );
  }

  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <fieldset className="min-w-0">
        <legend className="mb-2 text-body-sm font-semibold text-text">Elapsed match time</legend>
        <div className="grid grid-cols-2 gap-2">
          {field("minutes", "Minutes", 0, MAX_MINUTES)}
          {field("seconds", "Seconds", 0, 59)}
        </div>
      </fieldset>
      <fieldset className="min-w-0">
        <legend className="mb-2 text-body-sm font-semibold text-text">Match ratings</legend>
        <div className="grid grid-cols-2 gap-2">
          {field("aMmr", "Army A MMR", 1, MAX_MMR)}
          {field("bMmr", "Army B MMR", 1, MAX_MMR)}
        </div>
      </fieldset>
    </div>
  );
}

const percent = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 2 });

function formatRate(rate: number | null) {
  return rate === null ? "Unavailable" : percent.format(rate);
}

export function FightConfidenceMethod({ evaluation }: {
  evaluation: NonNullable<FightModel["confidenceEvaluation"]>;
}) {
  return (
    <details className="border-t border-line pt-1">
      <summary className="min-h-11 cursor-pointer rounded py-3 text-caption font-semibold text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
        How confidence was measured
      </summary>
      <div className="space-y-2 pb-2 text-caption text-text-muted">
        <p>
          Measured on {formatNumber(evaluation.fights)} rated fights from one player’s replay collection.
          Duplicate replays were removed before the test split. In a close fight, the larger army’s
          starting mineral and gas value is at most 30% higher than the smaller army’s.
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          {(["close", "other"] as const).map((group) => {
            const values = evaluation[group];
            return (
              <div key={group} className="rounded-lg border border-line bg-bg-subtle/40 p-3">
                <p className="font-semibold text-text">{group === "close" ? "Close fights" : "Other fights"}</p>
                <dl className="mt-2 grid grid-cols-[1fr_auto] gap-x-2 gap-y-1 tabular-nums">
                  <dt>Accuracy when an estimate was shown</dt><dd>{formatRate(values.accuracy)}</dd>
                  <dt>Share of fights shown</dt><dd>{formatRate(values.coverage)}</dd>
                  <dt>Accuracy before filtering</dt><dd>{formatRate(values.overall)}</dd>
                </dl>
              </div>
            );
          })}
        </div>
      </div>
    </details>
  );
}
