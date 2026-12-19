/**
 * The metrics behind the Match timeline switch: army value, workers,
 * supply, income and, for games with a trusted APM curve, APM. Pure
 * data and number formatting; ``activeArmyLayout`` plots whichever
 * metrics are selected and the chart parts render them. Several can be
 * on at once: each keeps its players' colours and gets its own line
 * pattern (``dash``) so the lines stay apart.
 *
 * The first five read tracker ``PlayerStatsEvent`` fields the agent
 * already uploads, so they work on existing games. APM comes from the
 * game's APM curve (lib/apm.ts) and is only offered when that curve is
 * trusted. Who leads, and by how much, is shown on every metric (shading
 * between the lines and a margin beside the leader) rather than as a
 * metric of its own.
 */

import { Keyboard, Wallet, type LucideIcon } from "lucide-react";
import type { SeriesPoint } from "./activeArmyLayout";
import { formatNumber } from "@/lib/i18n/format";

export type TimelineMetric = "army" | "workers" | "supply" | "income" | "bank" | "apm";
export type TimelineBankView = "total" | "minerals" | "gas";

export const TIMELINE_BANK_VIEWS = [
  { key: "total", label: "Total" },
  { key: "minerals", label: "Minerals" },
  { key: "gas", label: "Gas" },
] as const;

type RaceLetter = "P" | "T" | "Z";

export interface TimelineMetricDef {
  key: TimelineMetric;
  /** Switch label. */
  label: string;
  /** Full name for assistive tech and the chart description. */
  title: string;
  /** What the per-player number is, after the player's name. */
  caption: string;
  /** Per-player value at a sample; null when the payload lacks it. */
  read: (p: SeriesPoint) => number | null;
  /** Smallest axis maximum, so a quiet game still gets a sane scale. */
  floor: number;
  /** Per-player text for the tooltip and summary; defaults to ``read``. */
  describe?: (p: SeriesPoint) => string;
  /** The in-game icon that stands for this metric, per race. */
  icon?: Record<RaceLetter, string>;
  /** Generic glyph for a metric with no race-specific in-game icon. */
  glyph?: LucideIcon;
  /**
   * SVG ``stroke-dasharray`` (round caps) that tells this metric's lines
   * apart when several metrics share the plot; absent means solid.
   */
  dash?: string;
}

export const TIMELINE_METRICS: readonly TimelineMetricDef[] = [
  {
    key: "army",
    label: "Army",
    title: "Army value",
    caption: "army value",
    read: (p) => p.army,
    floor: 200,
    icon: { P: "Zealot", T: "Marine", Z: "Zergling" },
  },
  {
    key: "workers",
    label: "Workers",
    title: "Workers",
    caption: "workers",
    read: (p) => p.workers,
    floor: 12,
    icon: { P: "Probe", T: "SCV", Z: "Drone" },
    dash: "9 5.5",
  },
  {
    key: "supply",
    label: "Supply",
    title: "Supply used",
    caption: "supply",
    read: (p) => (typeof p.supply === "number" ? p.supply : null),
    floor: 20,
    describe: (p) => formatSupply(p) ?? "—",
    icon: { P: "Pylon", T: "SupplyDepot", Z: "Overlord" },
    dash: "0.1 5",
  },
  {
    key: "income",
    label: "Income",
    title: "Income (minerals and gas collected per minute)",
    caption: "income",
    read: (p) => (typeof p.income === "number" ? p.income : null),
    floor: 200,
    icon: { P: "Nexus", T: "CommandCenter", Z: "Hatchery" },
    dash: "9 5.5 0.1 5.5",
  },
  {
    key: "bank",
    label: "Bank",
    title: "Unspent minerals and gas",
    caption: "banked resources",
    read: (p) => p.bank ?? null,
    floor: 200,
    glyph: Wallet,
    dash: "12 4 3 4",
  },
  {
    key: "apm",
    label: "APM",
    title: "Actions per minute (every command, selection and control-group action)",
    caption: "APM",
    read: (p) => (typeof p.apm === "number" ? p.apm : null),
    floor: 100,
    glyph: Keyboard,
    dash: "3 5.5",
  },
];

/**
 * The metrics this game can show. APM needs a trusted APM curve, so it
 * is left out of the switch entirely rather than drawn empty.
 */
export function timelineMetricsFor({ apm }: { apm: boolean }): readonly TimelineMetricDef[] {
  return apm ? TIMELINE_METRICS : TIMELINE_METRICS.filter((m) => m.key !== "apm");
}

export const DEFAULT_TIMELINE_METRIC: TimelineMetric = "army";

export function timelineMetric(key: TimelineMetric, bankView: TimelineBankView = "total"): TimelineMetricDef {
  const metric = TIMELINE_METRICS.find((m) => m.key === key) ?? TIMELINE_METRICS[0];
  if (key !== "bank" || bankView === "total") return metric;
  return bankView === "minerals"
    ? { ...metric, label: "Bank: minerals", title: "Unspent minerals", caption: "banked minerals", read: (p) => p.bankMinerals ?? null }
    : { ...metric, label: "Bank: gas", title: "Unspent gas", caption: "banked gas", read: (p) => p.bankGas ?? null };
}

/**
 * The chosen metrics this game can show, in switch order. Choosing
 * nothing is allowed (the chart then says to pick one); a choice the
 * game cannot show at all, like APM on an older upload, falls back to
 * the default instead of drawing an empty chart.
 */
export function selectedMetrics(
  chosen: readonly TimelineMetric[],
  available: readonly TimelineMetricDef[],
): TimelineMetricDef[] {
  const shown = available.filter((m) => chosen.includes(m.key));
  if (shown.length > 0 || chosen.length === 0) return shown;
  return available.filter((m) => m.key === DEFAULT_TIMELINE_METRIC);
}

/** The metric's icon for a race ("Protoss", "P", …); null when unknown. */
export function metricIcon(
  metric: TimelineMetricDef,
  race: string | null | undefined,
): string | null {
  const letter = (race || "").charAt(0).toUpperCase();
  return metric.icon && (letter === "P" || letter === "T" || letter === "Z")
    ? metric.icon[letter]
    : null;
}

/** Full-precision number for the tooltip and summary: "8,025". */
export function formatMetricValue(v: number | null | undefined): string {
  if (typeof v !== "number" || !Number.isFinite(v)) return "—";
  return formatNumber(Math.round(v));
}

/** Supply used / current cap. Older replays may have only one counter. */
export function formatSupply(point: SeriesPoint | null): string | null {
  if (point?.supply == null && point?.supplyCap == null) return null;
  const used = formatMetricValue(point.supply);
  return point.supplyCap == null ? used : `${used}/${formatMetricValue(point.supplyCap)}`;
}

/** Supply is useful context even when its line is switched off. */
export function extraSupplyMetric(
  metrics: readonly TimelineMetricDef[],
  my: SeriesPoint | null,
  opp: SeriesPoint | null,
): TimelineMetricDef | null {
  if (!metrics.length || metrics.some((m) => m.key === "supply")) return null;
  return [my, opp].some((p) => p?.supply != null || p?.supplyCap != null) ? timelineMetric("supply") : null;
}

/** One player's number for ``metric``, "—" when the sample lacks it. */
export function describeMetric(
  metric: TimelineMetricDef,
  p: SeriesPoint | null | undefined,
): string {
  if (!p) return "—";
  if (metric.describe) return metric.describe(p);
  return formatMetricValue(metric.read(p));
}

/**
 * Your value minus the opponent's (positive while you lead), rounded;
 * null when either side has no value.
 */
export function metricLead(
  metric: TimelineMetricDef,
  my: SeriesPoint | null | undefined,
  opp: SeriesPoint | null | undefined,
): number | null {
  const mine = my ? metric.read(my) : null;
  const theirs = opp ? metric.read(opp) : null;
  if (mine == null || theirs == null) return null;
  return Math.round(mine - theirs);
}

/**
 * Compact axis label: 750, 2.5k, 5.0k, 10k. One decimal below ten
 * thousand keeps quarter ticks distinct.
 */
export function formatAxisValue(v: number): string {
  if (!Number.isFinite(v)) return "";
  const sign = v < 0 ? "-" : "";
  const abs = Math.abs(v);
  if (abs >= 10_000) return `${sign}${Math.round(abs / 1000)}k`;
  if (abs >= 1000) return `${sign}${(abs / 1000).toFixed(1)}k`;
  return `${sign}${Math.round(abs)}`;
}

/** Signed margin: "+350", "-120", "0". */
export function formatSigned(v: number): string {
  const r = Math.round(v);
  if (r === 0) return "0";
  return `${r > 0 ? "+" : "-"}${formatNumber(Math.abs(r))}`;
}
