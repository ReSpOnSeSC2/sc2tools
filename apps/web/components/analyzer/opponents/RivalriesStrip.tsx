"use client";
import { chooseRivalries, type RivalryRow } from "@/lib/opponentRivalries";
import { pct1 } from "@/lib/format";
import type { AccountLabels, LabelledRow } from "@/lib/opponentAccountRecord";
import { BarcodeNameLine } from "./AccountLabelChip";
import { OpponentLink } from "./OpponentTableRows";
import type { OpenOpponent } from "./types";

/**
 * Room for a name, the line under a barcode's name and the record, with or
 * without a barcode and before any row is in, so the page below stays put.
 * Two cards side by side on a phone are narrow: the label under a barcode's
 * name takes two lines there, so that the name in it is not cut. With larger
 * text two lines are not enough, so the cards stand one above the other then:
 * how many share a row goes by the strip's own width in letters.
 */
const ENTRY = "mt-1 block min-h-[4.25rem] [@container(max-width:13rem)]:min-h-[5.25rem]";
/** Wins and losses already say how many games there were, and a narrow card has one line for the record. */
const WIDE_ONLY = "[@container(max-width:13rem)]:hidden";

export function RivalriesStrip({ rows, onOpen, labels, incomplete, recentAvailable }: { rows: (RivalryRow & LabelledRow)[]; onOpen: OpenOpponent; labels?: AccountLabels; incomplete: boolean; recentAvailable: boolean }) {
  const selected = chooseRivalries(rows);
  return <section aria-label="Rivalries" className="[container-type:inline-size]"><p className="hud-label">Highlights</p><h2 className="mb-1 text-sm font-semibold">Rivalries</h2><p className="mb-2 text-caption text-text-dim">Current filters and grouping. Nemesis and favourite use 95% Wilson bounds on decided games.</p><div className="grid gap-2 max-xl:[@container(min-width:20.5rem)]:grid-cols-2 xl:grid-cols-4">{([
    ["nemesis", "Nemesis", "At least 4 decided games"], ["favourite", "Favourite opponent", "Highest Wilson lower bound"], ["most-played", "Most played", "Most meetings"], ["hot-rematch", "Hot rematch", "At least 2 meetings in 7 days"],
  ] as const).map(([kind, label, hint]) => {
    const row = selected[kind];
    const waiting = incomplete ? "Waiting for complete history"
      : kind === "hot-rematch" && !recentAvailable ? "Recent meeting counts unavailable"
        : row ? null : "No qualifying opponent";
    return <div key={kind} className="min-w-0 rounded-xl border border-line bg-bg-surface p-3 [container-type:inline-size]">
      <h3 className="text-micro uppercase tracking-wider text-text-dim">{label}</h3>
      {waiting || !row ? <p className={`${ENTRY} text-caption text-text-muted`}>{waiting}</p> : <OpponentLink opponent={row} onOpen={onOpen} className={`${ENTRY} min-w-0 rounded text-text hover:underline focus-visible:ring-2 focus-visible:ring-accent`}>
        <span className="block truncate font-semibold">{row.name || "unnamed"}</span>
        <BarcodeNameLine row={row} labels={labels} />
        <span className="block text-caption text-text-muted">{row.wins}–{row.losses} · {pct1(row.wins / Math.max(1, row.wins + row.losses))}<span className={WIDE_ONLY}> · {row.games} games</span></span>
      </OpponentLink>}
      <p className="mt-1 text-micro text-text-dim">{hint}</p>
    </div>;
  })}</div></section>;
}
