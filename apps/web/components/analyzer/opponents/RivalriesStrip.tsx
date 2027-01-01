"use client";
import { chooseRivalries, type RivalryRow } from "@/lib/opponentRivalries";
import { pct1 } from "@/lib/format";
import type { AccountLabels, LabelledRow } from "@/lib/opponentAccountRecord";
import { BarcodeNameLine } from "./AccountLabelChip";
import { OpponentLink } from "./OpponentTableRows";
import type { OpenOpponent } from "./types";

/** Room for a name, the line under a barcode's name and the record, with or without a barcode and before any row is in, so the page below stays put. */
const ENTRY = "mt-1 block min-h-[4.5rem]";

export function RivalriesStrip({ rows, onOpen, labels, incomplete, recentAvailable }: { rows: (RivalryRow & LabelledRow)[]; onOpen: OpenOpponent; labels?: AccountLabels; incomplete: boolean; recentAvailable: boolean }) {
  const selected = chooseRivalries(rows);
  return <section aria-label="Rivalries"><p className="hud-label">Highlights</p><h2 className="mb-1 text-sm font-semibold">Rivalries</h2><p className="mb-2 text-caption text-text-dim">Current filters and grouping. Nemesis and favourite use 95% Wilson bounds on decided games.</p><div className="scroll-fade-x -mx-4 flex snap-x gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:grid sm:grid-cols-2 sm:overflow-visible sm:px-0 sm:pb-0 xl:grid-cols-4">{([
    ["nemesis", "Nemesis", "At least 4 decided games"], ["favourite", "Favourite opponent", "Highest Wilson lower bound"], ["most-played", "Most played", "Most meetings"], ["hot-rematch", "Hot rematch", "At least 2 meetings in 7 days"],
  ] as const).map(([kind, label, hint]) => {
    const row = selected[kind];
    return <div key={kind} className="min-w-0 shrink-0 basis-56 snap-start rounded-xl border border-line bg-bg-surface p-3 sm:basis-auto"><h3 className="text-micro uppercase tracking-wider text-text-dim">{label}</h3>{incomplete ? <p className={`${ENTRY} text-caption text-text-muted`}>Waiting for complete history</p> : kind === "hot-rematch" && !recentAvailable ? <p className={`${ENTRY} text-caption text-text-muted`}>Recent meeting counts unavailable</p> : row ? <OpponentLink opponent={row} onOpen={onOpen} className={`${ENTRY} min-w-0 rounded text-text hover:underline focus-visible:ring-2 focus-visible:ring-accent`}><span className="block truncate font-semibold">{row.name || "unnamed"}</span><BarcodeNameLine row={row} labels={labels} /><span className="text-caption text-text-muted">{row.wins}–{row.losses} · {pct1(row.wins / Math.max(1, row.wins + row.losses))} · {row.games} games</span></OpponentLink> : <p className={`${ENTRY} text-caption text-text-muted`}>No qualifying opponent</p>}<p className="mt-1 text-micro text-text-dim">{hint}</p></div>;
  })}</div></section>;
}
