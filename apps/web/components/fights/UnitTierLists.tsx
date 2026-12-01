"use client";

import { useEffect, useState } from "react";
import { Download, GripVertical } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { Select } from "@/components/ui/Select";
import { formatNumber } from "@/lib/i18n/format";
import { MATCHUPS, matchupUnits, measuredTiers, THIN_SAMPLE, TIER_NAMES, unitLabel,
  type Matchup, type TierName } from "@/lib/fights/model";
import { ShareFightTool } from "./ShareFightTool";
import { useFightModel } from "./useFightModel";

type Picks = Partial<Record<string, TierName>>;
const DEFAULT_MATCHUP: Matchup = "TvZ";
const PANEL = "rounded-xl border border-line bg-bg-surface p-4 sm:p-5";

function decodePicks(matchup: Matchup, raw: string | null): Picks {
  if (!raw || raw.length > 1200) return {};
  const allowed = new Set(matchupUnits(matchup));
  return Object.fromEntries(raw.split(",").flatMap((row) => {
    const [unit, tier] = row.split(":");
    return allowed.has(unit) && TIER_NAMES.includes(tier as TierName) && tier !== "Unranked" ? [[unit, tier as TierName]] : [];
  }));
}

function downloadTierImage(matchup: Matchup, picks: Picks) {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const width = 840;
  ctx.font = "21px system-ui";
  const rows = TIER_NAMES.map((tier) => {
    const names = matchupUnits(matchup).filter((unit) => (picks[unit] ?? "Unranked") === tier).map(unitLabel);
    const lines = [""];
    for (const name of names) {
      const last = lines.at(-1) ?? "";
      const combined = last ? `${last} · ${name}` : name;
      if (ctx.measureText(combined).width > width - 220) lines.push(name);
      else lines[lines.length - 1] = combined;
    }
    return { tier, lines };
  });
  canvas.width = width * 2;
  canvas.height = (125 + rows.reduce((height, row) => height + 36 + row.lines.length * 30, 0)) * 2;
  ctx.scale(2, 2);
  const theme = getComputedStyle(document.body);
  const bg = theme.backgroundColor;
  const fg = theme.color;
  ctx.fillStyle = bg === "rgba(0, 0, 0, 0)" ? "white" : bg;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = fg;
  ctx.font = "bold 35px system-ui";
  ctx.fillText(`SC2 Tools · ${matchup} unit tiers`, 28, 60);
  ctx.font = "19px system-ui";
  ctx.fillText("Personal tier list", 28, 94);
  let y = 146;
  for (const { tier, lines } of rows) {
    ctx.font = "bold 21px system-ui";
    ctx.fillText(tier, 28, y);
    ctx.font = "21px system-ui";
    for (const line of lines) {
      ctx.fillText(line || "—", 162, y);
      y += 30;
    }
    y += 36;
  }
  canvas.toBlob((blob) => {
    if (!blob) return;
    const link = document.createElement("a");
    const url = URL.createObjectURL(blob);
    link.href = url;
    link.download = `sc2-tools-${matchup}-tiers.png`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
}

export function UnitTierLists() {
  const [matchup, setMatchup] = useState(DEFAULT_MATCHUP);
  const [picks, setPicks] = useState<Picks>({});
  const [dragged, setDragged] = useState("");
  const [notice, setNotice] = useState("");
  const { data, failed, retry } = useFightModel();
  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    const given = query.get("matchup") as Matchup;
    const selected = MATCHUPS.includes(given) ? given : DEFAULT_MATCHUP;
    setMatchup(selected);
    setPicks(decodePicks(selected, query.get("list")));
  }, []);
  const units = matchupUnits(matchup);
  const rows = data ? measuredTiers(data, matchup) : [];
  const values = { matchup, list: Object.entries(picks).filter(([, tier]) => tier !== "Unranked")
    .map(([unit, tier]) => `${unit}:${tier}`).join(",") };

  function move(unit: string, tier: TierName) {
    if (!units.includes(unit)) return;
    setPicks((current) => ({ ...current, [unit]: tier }));
    setNotice(`${unitLabel(unit)} moved to ${tier === "Unranked" ? "Unranked" : `tier ${tier}`}`);
  }

  return (
    <div className="space-y-4">
      <div className={`${PANEL} grid items-end gap-4 sm:grid-cols-[12rem_1fr]`}>
        <Field label="Matchup" htmlFor="tier-matchup">
          <Select id="tier-matchup" selectSize="lg" value={matchup} onChange={(event) => {
            setMatchup(event.target.value as Matchup); setPicks({}); setNotice("");
          }}>
            {MATCHUPS.map((key) => <option key={key} value={key}>{key}</option>)}
          </Select>
        </Field>
        <p className="text-caption text-text-muted">
          Data tiers estimate how units performed relative to their cost in fights. Units with fewer than {THIN_SAMPLE} appearances are unranked.
          {data && <> {data.source}.</>}
        </p>
      </div>
      <div className="grid min-w-0 gap-4 md:grid-cols-2">
        <section className={`${PANEL} min-w-0 space-y-3`} aria-labelledby="your-tiers">
          <h2 id="your-tiers" className="text-lg font-semibold text-text">Your list</h2>
          <p className="text-caption text-text-muted">Drag a unit to a tier or move it from its menu.</p>
          {TIER_NAMES.map((tier) => (
            <div key={tier} className="min-w-0 space-y-2 rounded-lg border border-line p-3"
              onDragOver={(event) => { if (dragged) event.preventDefault(); }}
              onDrop={(event) => { event.preventDefault(); move(dragged, tier); setDragged(""); }}>
              <h3 className="text-body font-semibold text-text">{tier === "Unranked" ? tier : `Tier ${tier}`}</h3>
              {units.filter((unit) => (picks[unit] ?? "Unranked") === tier).map((unit) => (
                <div key={unit} className="grid min-w-0 grid-cols-[minmax(0,1fr)_6rem] items-center gap-2">
                  <span className="flex items-center gap-1 text-caption text-text" draggable
                    onDragStart={(event) => { event.dataTransfer.setData("text/plain", unit); setDragged(unit); }}
                    onDragEnd={() => setDragged("")}><GripVertical aria-hidden className="size-4 shrink-0 text-text-muted" />{unitLabel(unit)}</span>
                  <Select aria-label={`Tier for ${unitLabel(unit)}`} className="min-h-11" value={tier}
                    onChange={(event) => {
                      move(unit, event.target.value as TierName);
                      window.requestAnimationFrame(() => document.getElementById(`tier-for-${unit}`)?.focus());
                    }} id={`tier-for-${unit}`}>
                    {TIER_NAMES.map((name) => <option key={name} value={name}>{name === "Unranked" ? "Unset" : name}</option>)}
                  </Select>
                </div>
              ))}
            </div>
          ))}
          <span role="status" className="sr-only">{notice}</span>
        </section>
        <section className={`${PANEL} min-w-0 space-y-3`} aria-labelledby="data-tiers" aria-busy={!data && !failed}>
          <h2 id="data-tiers" className="text-lg font-semibold text-text">Data tiers</h2>
          <p className="text-caption text-text-muted">Sample counts are for {matchup} fights.</p>
          {failed && <div role="status"><p className="text-text-muted">The fight data could not be loaded.</p><Button variant="secondary" onClick={retry}>Retry</Button></div>}
          {!data && !failed && <div role="status" aria-label="Loading tiers" className="space-y-2">
            {TIER_NAMES.map((tier) => <div key={tier} className="h-14 rounded-lg bg-bg-subtle" />)}
          </div>}
          {data && TIER_NAMES.map((tier) => {
            const entries = rows.filter((row) => row.tier === tier);
            return (
              <div key={tier} className="space-y-2 rounded-lg border border-line p-3">
                <h3 className="text-body font-semibold text-text">{tier === "Unranked" ? tier : `Tier ${tier}`}</h3>
                {entries.length ? <ul className="space-y-1">
                  {entries.map(({ unit, count }) => (
                    <li key={unit} className="flex flex-wrap items-baseline justify-between gap-x-2 text-caption">
                      <span className="text-text">{unitLabel(unit)}</span>
                      <span className="tabular-nums text-text-muted">{formatNumber(count)} fights</span>
                    </li>
                  ))}
                </ul> : <p className="text-caption text-text-muted">No units</p>}
              </div>
            );
          })}
        </section>
      </div>
      <ShareFightTool values={values}>
        <Button variant="secondary" size="lg" onClick={() => downloadTierImage(matchup, picks)}
          iconLeft={<Download aria-hidden className="size-4" />}>Export image</Button>
      </ShareFightTool>
    </div>
  );
}
