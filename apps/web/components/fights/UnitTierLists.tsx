"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { Select } from "@/components/ui/Select";
import {
  MATCHUPS, matchupUnits, measuredTiers, THIN_SAMPLE, TIER_NAMES, unitLabel,
  type Matchup, type TierName,
} from "@/lib/fights/model";
import { ShareFightTool } from "./ShareFightTool";
import { TierRow, UnitTile } from "./TierBoard";
import styles from "./TierBoard.module.css";
import { UnitRoster } from "./UnitRoster";
import { useFightModel } from "./useFightModel";
import { useTierDrag } from "./useTierDrag";

type Picks = Partial<Record<string, TierName>>;
const DEFAULT_MATCHUP: Matchup = "TvP";
const MATCHUP_LABELS: Record<Matchup, string> = {
  TvT: "Terran vs Terran",
  TvP: "Terran vs Protoss",
  TvZ: "Terran vs Zerg",
  PvP: "Protoss vs Protoss",
  PvZ: "Protoss vs Zerg",
  ZvZ: "Zerg vs Zerg",
};

function decodePicks(matchup: Matchup, raw: string | null): Picks {
  if (!raw || raw.length > 1200) return {};
  const allowed = new Set(matchupUnits(matchup));
  return Object.fromEntries(raw.split(",").flatMap((row) => {
    const [unit, tier] = row.split(":");
    return allowed.has(unit) && TIER_NAMES.includes(tier as TierName) && tier !== "Unranked" ? [[unit, tier as TierName]] : [];
  }));
}

export function UnitTierLists() {
  const [matchup, setMatchup] = useState(DEFAULT_MATCHUP);
  const [picks, setPicks] = useState<Picks>({});
  const [notice, setNotice] = useState("");
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState("");
  const { data, failed, retry } = useFightModel();
  const drag = useTierDrag(move);

  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    const given = query.get("matchup") as Matchup;
    const selected = MATCHUPS.includes(given) ? given : DEFAULT_MATCHUP;
    setMatchup(selected);
    setPicks(decodePicks(selected, query.get("list")));
  }, []);

  const units = matchupUnits(matchup);
  const rows = data ? measuredTiers(data, matchup) : [];
  const hasObservations = rows.some((row) => row.count > 0);
  const values = { matchup, list: Object.entries(picks).filter(([, tier]) => tier !== "Unranked")
    .map(([unit, tier]) => `${unit}:${tier}`).join(",") };

  function move(unit: string, tier: TierName) {
    if (!units.includes(unit)) return;
    setPicks((current) => ({ ...current, [unit]: tier }));
    setNotice(`${unitLabel(unit)} moved to ${tier === "Unranked" ? "Unranked" : `tier ${tier}`}`);
  }

  async function exportImage() {
    setExporting(true);
    setExportError("");
    try {
      const { downloadTierImage } = await import("./tierBoardImage");
      await downloadTierImage(matchup, picks);
    } catch {
      setExportError("Could not export the image. Try again.");
    } finally {
      setExporting(false);
    }
  }

  function editableTiles(tier: TierName) {
    return units.filter((unit) => (picks[unit] ?? "Unranked") === tier).map((unit) => (
      <UnitTile key={unit} unit={unit} editor={{
        tier,
        dragging: drag.active?.unit === unit,
        onMove(nextTier) {
          move(unit, nextTier);
          window.requestAnimationFrame(() => document.getElementById(`tier-for-${unit}`)?.focus());
        },
        onPointerDown(event) { drag.start(event, unit, tier); },
      }} />
    ));
  }

  return (
    <div className="space-y-4">
      <div className="grid gap-3 rounded-xl border border-line bg-bg-surface p-3 sm:grid-cols-[12rem_minmax(0,1fr)] sm:items-end sm:p-4">
        <Field label="Matchup" htmlFor="tier-matchup">
          <Select id="tier-matchup" selectSize="lg" value={matchup} onChange={(event) => {
            setMatchup(event.target.value as Matchup);
            setPicks({});
            drag.cancel();
            setNotice("");
          }}>
            {MATCHUPS.map((key) => <option key={key} value={key}>{MATCHUP_LABELS[key]}</option>)}
          </Select>
        </Field>
        <div className="min-w-0 sm:justify-self-end">
          <ShareFightTool values={values}>
            <Button variant="secondary" className="max-sm:px-3" onClick={() => void exportImage()} loading={exporting}
              iconLeft={<Download aria-hidden className="size-4" />}>{exporting ? "Exporting…" : "Export image"}</Button>
          </ShareFightTool>
          {exportError && <p className="mt-2 text-caption text-text-muted" role="status">{exportError}</p>}
        </div>
      </div>
      <section className={styles.editor} aria-labelledby="your-tiers" ref={drag.boardRef} {...drag.handlers}>
        <div className={styles.board} ref={drag.ranksRef}>
          <header className={styles.boardHeading}>
            <div className="flex flex-wrap items-center justify-between gap-x-3">
              <h2 id="your-tiers" className="text-lg font-semibold text-text">Your list</h2>
              <a href="#data-tiers" className="inline-flex min-h-11 items-center text-caption text-accent underline lg:hidden">View data tiers</a>
            </div>
            <p className="text-caption text-text-muted">Drag portraits into a tier or tap a unit’s name to move it.</p>
          </header>
          {TIER_NAMES.filter((tier) => tier !== "Unranked").map((tier) => (
            <TierRow key={tier} tier={tier} editable active={drag.active?.over === tier} emptyText="Drop units here">
              {editableTiles(tier)}
            </TierRow>
          ))}
        </div>
        <UnitRoster rosterRef={drag.rosterRef} active={drag.active?.over === "Unranked"}>
          {editableTiles("Unranked")}
        </UnitRoster>
      </section>
      <section className={styles.board} aria-labelledby="data-tiers" aria-busy={!data && !failed}>
        <header className={styles.boardHeading}>
          <h2 id="data-tiers" className="scroll-mt-20 text-lg font-semibold text-text">Data tiers</h2>
          <p className="text-caption text-text-muted">
            {data && !hasObservations ? "No recorded fights for this matchup." :
              `Fight performance relative to unit cost. Units need ${THIN_SAMPLE} appearances to rank.`}
          </p>
        </header>
        {failed ? (
          <div className="space-y-3 p-4" role="status">
            <p className="text-text-muted">The fight data could not be loaded.</p>
            <Button variant="secondary" onClick={retry}>Retry</Button>
          </div>
        ) : TIER_NAMES.map((tier) => (
          <TierRow key={tier} tier={tier} emptyText={data ? "No units" : tier === "S" ? "Loading fight data…" : undefined}>
            {rows.filter((row) => row.tier === tier).map(({ unit, count }) => <UnitTile key={unit} unit={unit} count={count} />)}
          </TierRow>
        ))}
        {data && <p className={`${styles.dataSource} text-caption text-text-muted`}>{data.source}. Counts are for the selected matchup.</p>}
      </section>
      <span role="status" className="sr-only">{notice}</span>
      {drag.active && createPortal(
        <div ref={drag.previewRef} className={`${styles.dragPreview} z-toast`} aria-hidden="true">
          <Icon name={unitLabel(drag.active.unit)} kind="unit" size={32} className={styles.unitIcon} decorative />
          <span className={styles.unitName}>{unitLabel(drag.active.unit)}</span>
        </div>,
        document.body,
      )}
    </div>
  );
}
