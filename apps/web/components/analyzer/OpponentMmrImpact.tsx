"use client";

import type { ReactNode } from "react";
import { TrendingDown, TrendingUp } from "lucide-react";
import type { NetMmrOpponentRow } from "@/lib/netMmrOpponents";
import { formatNumber } from "@/lib/i18n/format";
import type { AccountLabels, LabelledRow } from "@/lib/opponentAccountRecord";
import { BarcodeNameLine } from "./opponents/AccountLabelChip";

/**
 * The Opponents list's verified MMR-impact pieces: the two leader cards
 * above the table and the three per-row cells (Net MMR, MMR won, MMR
 * lost). Split out of OpponentsTab.tsx to keep that file readable.
 */

export type MmrImpactLeader = Pick<NetMmrOpponentRow,
  "pulseId" | "toonHandle" | "name" | "displayName" | "netMmr" | "pairs"
> & Pick<LabelledRow, "revealedName" | "globalIdentity" | "identities">;

/** Two cards side by side where both fit, by the room there is and not by the width of the window. */
const LEADER_GRID = "grid gap-2 grid-cols-[repeat(auto-fit,minmax(min(100%,17rem),1fr))]";
const LEADER_CARD = "group flex items-center gap-3 rounded-xl border border-line bg-bg-surface px-4 py-3 text-left shadow-hard";

/** The MMR-impact fields a table row carries. */
type MmrImpactRow = {
  netMmr?: number | null;
  mmrWon?: number;
  mmrLost?: number;
  mmrPairs?: number;
  mmrAvgDelta?: number | null;
};

export function MmrImpactLeaders({
  mostWon,
  mostLost,
  loading,
  unavailable,
  incomplete,
  stillLoading = false,
  labels,
  onOpen,
}: {
  mostWon: MmrImpactLeader | null | undefined;
  mostLost: MmrImpactLeader | null | undefined;
  loading: boolean;
  unavailable: boolean;
  incomplete: boolean;
  /** More opponents are on their way, so the leaders can still change. */
  stillLoading?: boolean;
  labels?: AccountLabels;
  onOpen: (pulseId: string) => void;
}) {
  return (
    <section aria-labelledby="opponent-mmr-impact-heading">
      <div className="mb-2 flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2
            id="opponent-mmr-impact-heading"
            className="text-sm font-semibold text-text"
          >
            Opponent MMR impact
          </h2>
          <p className="text-xs text-text-dim">
            Verified game-time MMR from consecutive ranked 1v1 replay pairs.
          </p>
        </div>
        {/* Both texts share one place, so the row keeps its size when the last page is in. */}
        <span className="grid text-micro uppercase tracking-wider text-text-dim">
          <span className={`col-start-1 row-start-1 ${stillLoading ? "invisible" : ""}`}>Respects global filters</span>
          {stillLoading ? <span className="col-start-1 row-start-1">Still loading…</span> : null}
        </span>
      </div>
      <div className={LEADER_GRID}>
        {loading ? (
          <LeaderPlaceholders />
        ) : unavailable ? (
          <LeaderNotice alert>The verified MMR impact is temporarily unavailable.</LeaderNotice>
        ) : incomplete ? (
          <LeaderNotice>Grouped MMR leaders need the complete opponent history. Narrow the global filters to see them.</LeaderNotice>
        ) : mostWon || mostLost ? (
          <>
            <MmrLeaderCard
              kind="won"
              opponent={mostWon}
              labels={labels}
              onOpen={onOpen}
            />
            <MmrLeaderCard
              kind="lost"
              opponent={mostLost}
              labels={labels}
              onOpen={onOpen}
            />
          </>
        ) : (
          <LeaderNotice>No verified opponent MMR pairs match the current filters yet.</LeaderNotice>
        )}
      </div>
    </section>
  );
}

type LeaderKind = "won" | "lost";

/**
 * What a leader's card is made of in every state: an icon, and a heading
 * over the content. The content has room for a name, the line under a
 * barcode's name and the pair count. So the heading always wraps the same,
 * and the list below stays put when the answer arrives. Where the column is
 * too narrow for a name's chip on one line, there is room for its second.
 */
function LeaderLayout({ kind, tone, icon, children }: { kind: LeaderKind; tone: string; icon?: ReactNode; children: ReactNode }) {
  return (
    <>
      <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg ${tone}`}>{icon}</span>
      <span className="min-w-0 flex-1 [container-type:inline-size]">
        <span className="block text-micro uppercase tracking-wider text-text-dim">
          {kind === "won" ? "Most net MMR won from" : "Most net MMR lost to"}
        </span>
        <span className="flex min-h-16 flex-col justify-center [@container(max-width:13rem)]:min-h-20">{children}</span>
      </span>
    </>
  );
}

/** Both cards while the answer is on its way. */
function LeaderPlaceholders() {
  return (
    <>
      <LeaderPlaceholder kind="won" />
      <LeaderPlaceholder kind="lost" />
    </>
  );
}

/** One message in place of both cards. It lies over their outline, so it takes the same room at every width and text size. */
function LeaderNotice({ alert = false, children }: { alert?: boolean; children: ReactNode }) {
  const tone = alert ? "border-warning/40 bg-warning/10 text-warning ring-1 ring-warning/40" : "border-line bg-bg-surface text-text-muted";
  return (
    <div className="col-span-full grid">
      <div aria-hidden className={`invisible col-start-1 row-start-1 ${LEADER_GRID}`}><LeaderPlaceholders /></div>
      <p role={alert ? "alert" : undefined} className={`col-start-1 row-start-1 flex items-center rounded-xl border px-4 py-3 text-sm ${tone}`}>{children}</p>
    </div>
  );
}

/** A leader's card while the answer is on its way. */
function LeaderPlaceholder({ kind }: { kind: LeaderKind }) {
  return (
    <div aria-hidden className={`${LEADER_CARD} animate-pulse`}>
      <LeaderLayout kind={kind} tone="bg-bg-elevated"><span className="h-4 w-2/3 rounded bg-bg-elevated" /></LeaderLayout>
    </div>
  );
}

function MmrLeaderCard({
  kind,
  opponent,
  labels,
  onOpen,
}: {
  kind: LeaderKind;
  opponent: MmrImpactLeader | null | undefined;
  labels?: AccountLabels;
  onOpen: (pulseId: string) => void;
}) {
  const won = kind === "won";
  const value = opponent?.netMmr || 0;
  const Icon = won ? TrendingUp : TrendingDown;
  const icon = <Icon className="h-5 w-5" aria-hidden />;
  if (!opponent) {
    return (
      <div className={LEADER_CARD}>
        <LeaderLayout kind={kind} tone="bg-bg-elevated text-text-dim" icon={icon}>
          <span className="text-sm text-text-dim">No net MMR {won ? "gains" : "losses"} in this range.</span>
        </LeaderLayout>
      </div>
    );
  }
  const name = opponent.name || opponent.displayName || "unnamed opponent";
  const openId = opponent.pulseId || opponent.toonHandle || null;
  const content = (
    <LeaderLayout kind={kind} tone={won ? "bg-success/15 text-success" : "bg-danger/15 text-danger"} icon={icon}>
      <span className="flex items-center gap-3">
        <span className="min-w-0 flex-1 truncate font-semibold text-text group-hover:text-accent">{name}</span>
        <span className={`shrink-0 text-lg font-bold leading-6 tabular-nums ${won ? "text-success" : "text-danger"}`}>{formatSignedMmr(value)}</span>
      </span>
      {/* Under the value as well, so that a chip has the whole width of the column. */}
      <BarcodeNameLine row={{ ...opponent, name, pulseId: openId ?? "" }} labels={labels} />
      <span className="block truncate text-xs tabular-nums text-text-dim">
        {opponent.pairs} {opponent.pairs === 1 ? "pair" : "pairs"}
      </span>
    </LeaderLayout>
  );
  if (!openId) return <div className={LEADER_CARD}>{content}</div>;
  return (
    <button
      type="button"
      onClick={() => onOpen(openId)}
      className={`${LEADER_CARD} transition hover:-translate-y-0.5 hover:border-accent/60 hover:bg-accent/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent`}
      aria-label={`Open ${name}, ${won ? "most net MMR won" : "most net MMR lost"}`}
    >
      {content}
    </button>
  );
}

export function MmrImpactCells({ opponent, columns = { netMmr: true, mmrWon: true, mmrLost: true } }: { opponent: MmrImpactRow; columns?: { netMmr: boolean; mmrWon: boolean; mmrLost: boolean } }) {
  const pairs = opponent.mmrPairs || 0;
  const tracked = pairs > 0 && typeof opponent.netMmr === "number";
  if (!tracked) {
    return (
      <>
        {columns.netMmr ? <td className="px-2 py-1 text-right text-text-dim">{"—"}</td> : null}
        {columns.mmrWon ? <td className="px-2 py-1 text-right text-text-dim">{"—"}</td> : null}
        {columns.mmrLost ? <td className="px-2 py-1 text-right text-text-dim">{"—"}</td> : null}
      </>
    );
  }
  const net = opponent.netMmr || 0;
  return (
    <>
      {columns.netMmr ? <td
        className={`px-2 py-1 text-right leading-tight tabular-nums ${
          net > 0 ? "text-success" : net < 0 ? "text-danger" : "text-text-muted"
        }`}
        title={`${pairs} verified ${pairs === 1 ? "pair" : "pairs"}; average ${formatSignedDecimal(opponent.mmrAvgDelta)} MMR per pair; MMR won +${Math.round(opponent.mmrWon || 0)}; MMR lost -${Math.round(opponent.mmrLost || 0)}`}
      >
        <span className="font-semibold">{formatSignedMmr(net)}</span>
        <span className="block text-micro font-normal leading-tight text-text-dim">
          {formatNumber(pairs)} {pairs === 1 ? "pair" : "pairs"}
        </span>
      </td> : null}
      {columns.mmrWon ? <td className="px-2 py-1 text-right font-medium tabular-nums text-success">
        +{formatNumber(Math.round(opponent.mmrWon || 0))}
      </td> : null}
      {columns.mmrLost ? <td className="px-2 py-1 text-right font-medium tabular-nums text-danger">
        -{formatNumber(Math.round(opponent.mmrLost || 0))}
      </td> : null}
    </>
  );
}

function formatSignedMmr(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  const rounded = Math.round(value);
  return `${rounded > 0 ? "+" : ""}${formatNumber(rounded)}`;
}

function formatSignedDecimal(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return `${value > 0 ? "+" : ""}${value.toFixed(1)}`;
}
