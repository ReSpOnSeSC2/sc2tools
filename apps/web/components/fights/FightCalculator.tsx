"use client";

import { useEffect, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import { formatNumber } from "@/lib/i18n/format";
import { Toggle } from "@/components/ui/Toggle";
import { armyValue, fightChance, RACES, THIN_SAMPLE, unitLabel, UPGRADES, ZERO_UPGRADES,
  type Army, type FightModel, type Race, type UpgradeLevels } from "@/lib/fights/model";
import { EMPTY_FIGHT_CONTEXT, FightConfidenceMethod, FightContextInputs, fightContextValues, readFightContext } from "./FightContextInputs";
import { fightPanel } from "./FightToolShell";
import { ShareFightTool } from "./ShareFightTool";
import { useFightModel } from "./useFightModel";

type Side = { race: Race; units: Army; upgrades: UpgradeLevels };
const DEFAULTS: [Side, Side] = [
  { race: "T", units: { Marine: 12 }, upgrades: ZERO_UPGRADES },
  { race: "Z", units: { Zergling: 24 }, upgrades: ZERO_UPGRADES },
];
const maxCount = 400;

function readSide(raw: string | null, fallback: Side): Side {
  if (!raw || raw.length > 1200) return fallback;
  const [race, levels, ...pairs] = raw.split(",");
  if (!Object.hasOwn(RACES, race) || !/^[0-3]{3}$/.test(levels ?? "")) return fallback;
  const selected = race as Race;
  const units = Object.fromEntries(pairs.flatMap((pair) => {
    const [name, quantity] = pair.split(":");
    const count = Number(quantity);
    return RACES[selected].units.includes(name) && Number.isInteger(count) && count > 0 && count <= maxCount
      ? [[name, count]] : [];
  }));
  const upgrades: UpgradeLevels = [Number(levels[0]), Number(levels[1]), Number(levels[2])];
  return { race: selected, units, upgrades };
}

function encodeSide(side: Side) {
  return [side.race, side.upgrades.join(""), ...Object.entries(side.units).map(([unit, count]) => `${unit}:${count}`)].join(",");
}

function ArmyEditor({ id, label, side, onChange, model }: {
  id: string; label: string; side: Side; onChange(value: Side): void; model: FightModel | null;
}) {
  const [unit, setUnit] = useState("");
  const available = RACES[side.race].units.filter((name) => !(name in side.units)).sort();
  const selected = available.includes(unit) ? unit : available[0];
  return (
    <section aria-labelledby={`${id}-heading`} className={`${fightPanel} min-w-0 space-y-4`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={`${id}-heading`} className="text-lg font-semibold text-text">{label}</h2>
        {model && <span className="text-caption tabular-nums text-text-muted">{formatNumber(armyValue(model, side.units))} resources</span>}
      </div>
      <Field label={`${label} race`} htmlFor={`${id}-race`}>
        <Select id={`${id}-race`} selectSize="lg" value={side.race}
          onChange={(event) => { setUnit(""); onChange({ race: event.target.value as Race, units: {}, upgrades: ZERO_UPGRADES }); }}>
          {Object.entries(RACES).map(([race, { label: name }]) => <option key={race} value={race}>{name}</option>)}
        </Select>
      </Field>
      <ul className="space-y-2">
        {Object.entries(side.units).map(([name, count]) => (
          <li key={name} className="grid grid-cols-[minmax(0,1fr)_5rem_2.75rem] items-center gap-2">
            <label htmlFor={`${id}-${name}`} className="text-body text-text">{unitLabel(name)}<span className="sr-only"> count for {label}</span></label>
            <Input id={`${id}-${name}`} className="min-h-11 px-2" type="number" min={1} max={maxCount}
              value={count} onChange={(event) => {
                const next = Math.min(maxCount, Math.max(0, Math.trunc(Number(event.target.value))));
                onChange({ ...side, units: { ...side.units, [name]: next } });
              }} />
            <Button variant="ghost" className="min-h-11 px-0" aria-label={`Remove ${unitLabel(name)} from ${label}`}
              onClick={() => {
                const units = { ...side.units };
                delete units[name];
                onChange({ ...side, units });
              }}><Trash2 aria-hidden className="size-4" /></Button>
          </li>
        ))}
      </ul>
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-2">
        <Field label="Add a unit" htmlFor={`${id}-add`}>
          <Select id={`${id}-add`} selectSize="lg" value={selected ?? ""} disabled={!selected}
            onChange={(event) => setUnit(event.target.value)}>
            {!selected && <option value="">All units added</option>}
            {available.map((name) => <option key={name} value={name}>{unitLabel(name)}</option>)}
          </Select>
        </Field>
        <Button variant="secondary" size="lg" disabled={!selected}
          onClick={() => { if (selected) onChange({ ...side, units: { ...side.units, [selected]: 1 } }); }}
          iconLeft={<Plus aria-hidden className="size-4" />}>Add</Button>
      </div>
      <fieldset className="grid grid-cols-3 gap-2">
        <legend className="mb-2 text-caption font-semibold text-text-muted">Upgrade levels</legend>
        {UPGRADES.map((name, index) => (
          <Field label={name} htmlFor={`${id}-up-${index}`} key={name}>
            <Select id={`${id}-up-${index}`} selectSize="lg" value={side.upgrades[index]}
              onChange={(event) => {
                const levels: [number, number, number] = [...side.upgrades];
                levels[index] = Number(event.target.value);
                onChange({ ...side, upgrades: levels });
              }}>
              {[0, 1, 2, 3].map((level) => <option key={level} value={level}>{level}</option>)}
            </Select>
          </Field>
        ))}
      </fieldset>
    </section>
  );
}

export function FightCalculator() {
  const [a, setA] = useState(DEFAULTS[0]);
  const [b, setB] = useState(DEFAULTS[1]);
  const [highConfidence, setHighConfidence] = useState(false);
  const [contextFields, setContextFields] = useState(EMPTY_FIGHT_CONTEXT);
  const { data, failed, retry } = useFightModel(highConfidence ? "/data/fight-model-context.json" : undefined);
  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    if (query.has("a")) setA(readSide(query.get("a"), DEFAULTS[0]));
    if (query.has("b")) setB(readSide(query.get("b"), DEFAULTS[1]));
    if (query.get("mode") === "high-confidence") {
      setHighConfidence(true);
      setContextFields(readFightContext(query));
    }
  }, []);
  const { elapsedSeconds, aMmr, bMmr } = fightContextValues(contextFields);
  const context = highConfidence && elapsedSeconds !== null && aMmr !== null && bMmr !== null
    ? { elapsedSeconds, aMmr, bMmr, aRace: a.race, bRace: b.race }
    : undefined;
  const chance = data && (!highConfidence || context)
    ? fightChance(data, a.units, b.units, a.upgrades, b.upgrades, context) : null;
  const confidence = chance === null ? null : Math.max(chance, 1 - chance);
  let withheld: string | null = null;
  if (highConfidence && data && confidence !== null) {
    const aValue = armyValue(data, a.units);
    const bValue = armyValue(data, b.units);
    const group = 10 * Math.max(aValue, bValue) <= 13 * Math.min(aValue, bValue) ? "close" : "other";
    const threshold = data.confidenceThresholds?.[group];
    if (!data.requiredContext || typeof threshold !== "number" || !Number.isFinite(threshold)) {
      withheld = "Estimate withheld. This fight group has insufficient high-confidence results in validation.";
    } else if (!Number.isFinite(confidence) || confidence < threshold) {
      withheld = "Estimate withheld. Model confidence falls below this mode’s threshold.";
    }
  }
  const thin = data ? [...new Set([...Object.keys(a.units), ...Object.keys(b.units)])]
    .filter((unit) => (a.units[unit] || b.units[unit]) && (data.units[unit]?.fights ?? 0) < THIN_SAMPLE) : [];
  const share: Record<string, string> = { a: encodeSide(a), b: encodeSide(b) };
  if (highConfidence) {
    share.mode = "high-confidence";
    if (elapsedSeconds !== null) share.t = String(elapsedSeconds);
    if (aMmr !== null) share.ammr = String(aMmr);
    if (bMmr !== null) share.bmmr = String(bMmr);
  }
  const left = Math.round((chance ?? 0) * 100);

  return (
    <div className="space-y-4">
      <div className={`${fightPanel} min-h-[10rem] space-y-3`}>
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <h2 className="text-lg font-semibold text-text">Estimated fight outcome</h2>
          <div className="flex min-h-11 items-center gap-2">
            <label id="fight-confidence-label" htmlFor="fight-confidence-mode"
              className="inline-flex min-h-11 cursor-pointer items-center text-caption font-medium text-text">High-confidence estimates</label>
            <Toggle id="fight-confidence-mode" aria-labelledby="fight-confidence-label"
              checked={highConfidence} onChange={setHighConfidence} />
          </div>
        </div>
        {highConfidence && <FightContextInputs values={contextFields} onChange={setContextFields} />}
        {failed && <div role="status"><p className="text-text-muted">The fight data could not be loaded.</p><Button variant="secondary" onClick={retry}>Retry</Button></div>}
        {!data && !failed && <div aria-label="Loading fight data" role="status" className="space-y-3"><div className="h-7 w-36 rounded bg-bg-subtle" /><div className="h-3 rounded bg-bg-subtle" /></div>}
        {data && (
          <div role="status" className="space-y-2">
            {highConfidence && !context ? (
              <p className="text-body text-text-muted">Enter the match time and both ratings as they stood before the fight.</p>
            ) : chance === null ? (
              <p className="text-body text-text-muted">Add at least one unit to each army to estimate a chance.</p>
            ) : withheld ? (
              <p className="text-body text-text-muted">{withheld}</p>
            ) : (
              <>
                <div className="flex flex-wrap justify-between gap-2 text-lg font-semibold tabular-nums text-text">
                  <span>Army A {left}%</span><span>Army B {100 - left}%</span>
                </div>
                <div className="flex h-3 overflow-hidden rounded-full bg-bg-subtle" aria-hidden>
                  <span className="bg-accent transition-[width] motion-reduce:transition-none" style={{ width: `${left}%` }} />
                </div>
              </>
            )}
            <p className="text-caption text-text-muted">{formatNumber(data.fightCount)} recorded fights · {data.source}</p>
            {!highConfidence && confidence !== null && confidence < data.confidenceThreshold &&
              <p className="text-caption text-text">Low confidence. Small differences in how this fight unfolds could change the result.</p>}
            {thin.length > 0 && <p className="text-caption text-text">Limited evidence for {thin.map(unitLabel).join(", ")}. Each appears in fewer than {THIN_SAMPLE} fights.</p>}
          </div>
        )}
        {highConfidence && data?.confidenceEvaluation && <FightConfidenceMethod evaluation={data.confidenceEvaluation} />}
      </div>
      <div className="grid min-w-0 gap-4 md:grid-cols-2">
        <ArmyEditor id="army-a" label="Army A" side={a} onChange={setA} model={data} />
        <ArmyEditor id="army-b" label="Army B" side={b} onChange={setB} model={data} />
      </div>
      <ShareFightTool values={share} />
    </div>
  );
}
