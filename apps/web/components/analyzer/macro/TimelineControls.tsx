"use client";

/**
 * The Match timeline's controls and read-out: a metric switch (army,
 * workers, supply, income — each shown with your race's in-game icon —
 * plus APM when the game has it) above the chart, where any mix of
 * metrics can be on at once and "All" turns every one on or off, and a
 * "Game time | you | opponent" read-out below it that always shows the
 * inspected moment (or the game end). With one metric the read-out puts
 * the leader's margin beside their number; with several it becomes a
 * small table, one column per metric, with the leader's value
 * underlined in their colour.
 */

import type { FocusEvent } from "react";
import { Lock } from "lucide-react";
import { Icon } from "@/components/ui/Icon";
import { Button } from "@/components/ui/Button";
import { formatApm, type GamePace } from "@/lib/apm";
import { formatGameClock } from "@/lib/macro";
import type { SeriesPoint } from "./activeArmyLayout";
import {
  describeMetric,
  extraSupplyMetric,
  formatSigned,
  metricIcon,
  metricLead,
  TIMELINE_BANK_VIEWS,
  timelineMetricsFor,
  type TimelineBankView,
  type TimelineMetric,
  type TimelineMetricDef,
} from "./timelineMetrics";
import { formatNumber } from "@/lib/i18n/format";

/** Beyond this many segments ("All" included), phones show labels only. */
const PHONE_ICON_SEGMENTS = 4;
/** Wide enough for one full cycle of the longest line pattern. */
const KEY_PX = 22;

const SEGMENT =
  "relative flex min-h-11 min-w-max flex-1 items-center justify-center gap-1 rounded-full px-2 text-micro font-semibold transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent sm:min-h-9 sm:text-caption lg:gap-1.5";
const COMPACT_SEGMENT =
  "relative flex min-h-11 min-w-max flex-1 items-center justify-center rounded-lg px-0.5 text-xs font-semibold transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent min-[360px]:px-1";
const SEGMENT_ON = "bg-accent text-white shadow-sm";
const SEGMENT_OFF = "text-text-muted hover:bg-bg-elevated hover:text-text";

/**
 * A short sample of a metric's line (its dash pattern) in the current
 * text colour: the legend key on the switch, tooltip and read-out.
 */
export function LineKey({
  dash,
  width = KEY_PX,
  className = "",
}: {
  dash?: string;
  width?: number;
  className?: string;
}) {
  return (
    <svg
      aria-hidden
      width={width}
      height={4}
      viewBox={`0 0 ${width} 4`}
      className={`flex-shrink-0 overflow-visible ${className}`}
    >
      <line
        x1={1}
        y1={2}
        x2={width - 1}
        y2={2}
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeDasharray={dash}
      />
    </svg>
  );
}

/**
 * One rounded track of toggles, one per metric, then "All". Any mix can
 * be on; with two or more on, each lit segment also shows its line
 * pattern so the switch doubles as the chart's legend. The mobile modal can
 * request one scrollable row without changing other chart layouts.
 */
export function MetricSwitch({
  selected,
  onChange,
  race,
  metrics = timelineMetricsFor({ apm: false }),
  singleRow = false,
}: {
  /** The metrics currently plotted. */
  selected: readonly TimelineMetric[];
  /** The next selection, always in switch order. */
  onChange: (next: TimelineMetric[]) => void;
  /** Your race, for the icons; they are left out when it is unknown. */
  race?: string | null;
  /** The metrics this game can show (APM only with a trusted curve). */
  metrics?: readonly TimelineMetricDef[];
  /** The fitted mobile modal keeps every choice on one scrollable row. */
  singleRow?: boolean;
}) {
  const on = new Set(selected);
  const allOn = metrics.every((m) => on.has(m.key));
  const keyed = metrics.filter((m) => on.has(m.key)).length > 1;
  const segment = singleRow ? COMPACT_SEGMENT : SEGMENT;
  // The labels need the room on phones once a fifth segment appears,
  // and on the narrowest phones always.
  const iconHide =
    metrics.length + 1 > PHONE_ICON_SEGMENTS ? "max-md:hidden" : "max-[359px]:hidden";
  const inOrder = (keys: Set<TimelineMetric>) =>
    metrics.filter((m) => keys.has(m.key)).map((m) => m.key);
  const toggle = (key: TimelineMetric) => {
    const next = new Set(on);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    onChange(inOrder(next));
  };
  return (
    <div
      role="group"
      aria-label="Chart metrics"
      onFocus={singleRow ? revealFocusedMetric : undefined}
      className={singleRow
        ? "flex max-w-full flex-nowrap gap-px overflow-x-auto rounded-xl border border-border bg-bg-subtle p-1"
        : "flex max-w-full flex-wrap gap-0.5 rounded-2xl border border-border bg-bg-subtle p-1 sm:rounded-full"}
    >
      {metrics.map((m) => {
        const pressed = on.has(m.key);
        const icon = metricIcon(m, race);
        const Glyph = icon ? null : m.glyph;
        return (
          <button
            key={m.key}
            type="button"
            aria-pressed={pressed}
            title={m.title}
            onClick={() => toggle(m.key)}
            className={`${segment} ${pressed ? SEGMENT_ON : SEGMENT_OFF}`}
          >
            {!singleRow && icon ? (
              <Icon
                name={icon}
                size={18}
                decorative
                className={`rounded-[3px] ${iconHide} ${pressed ? "" : "opacity-80"}`}
              />
            ) : !singleRow && Glyph ? (
              <Glyph aria-hidden className={`h-4 w-4 flex-shrink-0 ${iconHide}`} />
            ) : null}
            <span className="whitespace-nowrap">{m.label}</span>
            {pressed && keyed ? (
              // Keep the control widths stable on narrower charts.
              <LineKey
                dash={m.dash}
                className={singleRow ? "absolute bottom-[3px] left-1/2 -translate-x-1/2" : "absolute bottom-[3px] left-1/2 -translate-x-1/2 lg:static lg:translate-x-0"}
              />
            ) : null}
          </button>
        );
      })}
      <button
        type="button"
        aria-pressed={allOn}
        title={allOn ? "Clear every metric" : "Plot every metric"}
        onClick={() => onChange(allOn ? [] : metrics.map((m) => m.key))}
        className={`${segment} ml-0.5 ${singleRow ? "" : "sm:!flex-none sm:!px-5"} before:pointer-events-none before:absolute before:-left-[3px] before:inset-y-1.5 before:w-px before:bg-border before:content-[''] ${
          allOn ? SEGMENT_ON : SEGMENT_OFF
        }`}
      >
        All
      </button>
    </div>
  );
}

/** Reveal the complete focused choice using only this row's horizontal scroll. */
function revealFocusedMetric(event: FocusEvent<HTMLDivElement>) {
  const row = event.currentTarget;
  const button = event.target instanceof HTMLElement ? event.target.closest("button") : null;
  if (!button || !row.contains(button)) return;
  const bounds = row.getBoundingClientRect(), target = button.getBoundingClientRect();
  const left = bounds.left + row.clientLeft, right = left + row.clientWidth;
  if (target.left < left) row.scrollLeft -= left - target.left;
  else if (target.right > right) row.scrollLeft += target.right - right;
}

/** Bank stays one metric; choose which resource its two player lines compare. */
export function BankViewSwitch({ view, onChange }: {
  view: TimelineBankView;
  onChange: (next: TimelineBankView) => void;
}) {
  return <div role="group" aria-label="Bank resource" className="flex max-w-full flex-wrap items-center gap-1">
    <span className="mr-1 text-micro font-semibold text-text-muted">Bank</span>
    {TIMELINE_BANK_VIEWS.map((item) => <Button key={item.key} variant={view === item.key ? "primary" : "ghost"} aria-pressed={view === item.key}
      onClick={() => onChange(item.key)} className="shrink-0 rounded-full !px-2.5 text-caption">
      {item.label}
    </Button>)}
  </div>;
}

/** "Game time" with the lock badge once a tap or click has pinned it. */
function GameTimeLabel({ locked, compact = false }: { locked: boolean; compact?: boolean }) {
  return (
    <span className="flex items-center gap-1 whitespace-nowrap text-micro text-text-muted">
      <span className={compact ? "sr-only sm:not-sr-only" : undefined}>Game time</span>
      {locked ? (
        <span
          className="inline-flex items-center gap-0.5 text-accent-cyan"
          title="Locked while you scroll. Tap or click another spot on the chart to move it, or anywhere else to release it."
        >
          <Lock className="h-3 w-3" aria-hidden />
          <span className="sr-only sm:not-sr-only">locked</span>
        </span>
      ) : null}
    </span>
  );
}

export function TimelineSummary({
  metrics,
  time,
  locked,
  my,
  opp,
  myName,
  oppName,
  averages = null,
  compact = false,
  myBlocked = false,
  oppBlocked = false,
}: {
  /** The plotted metrics, in switch order (may be empty). */
  metrics: readonly TimelineMetricDef[];
  /** The clock the values belong to. */
  time: number;
  /** A tap or click has pinned this moment. */
  locked: boolean;
  my: SeriesPoint | null;
  opp: SeriesPoint | null;
  myName: string;
  oppName: string;
  /** Whole-game pace per player, shown as a second row (the APM view). */
  averages?: { my: GamePace | null; opp: GamePace | null } | null;
  /** Narrow modal readouts use one row per metric, preserving readable values. */
  compact?: boolean;
  myBlocked?: boolean;
  oppBlocked?: boolean;
}) {
  // On phones this readout replaces the floating card.
  const supply = compact ? extraSupplyMetric(metrics, my, opp) : null;
  if (compact && metrics.length > 1) {
    return <CompactMetricTable metrics={metrics} supply={supply} time={time} locked={locked}
      my={my} opp={opp} myName={myName} oppName={oppName} myBlocked={myBlocked} oppBlocked={oppBlocked} />;
  }
  if (metrics.length !== 1) {
    return (
      <MetricTable
        metrics={metrics}
        time={time}
        locked={locked}
        my={my}
        opp={opp}
        myName={myName}
        oppName={oppName}
      />
    );
  }
  const metric = metrics[0];
  const lead = metricLead(metric, my, opp) ?? 0;
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)_minmax(0,1fr)] border-y border-border">
      <div className="px-3 py-1.5">
        <dt>
          <GameTimeLabel locked={locked} />
        </dt>
        <dd className="text-h4 font-bold tabular-nums text-text">
          {formatGameClock(time)}
        </dd>
      </div>
      <PlayerCell
        name={myName}
        blocked={compact && myBlocked}
        caption={metric.caption}
        value={describeMetric(metric, my)}
        lead={lead > 0 ? lead : 0}
        tone="text-player-you"
      />
      <PlayerCell
        name={oppName}
        blocked={compact && oppBlocked}
        caption={metric.caption}
        value={describeMetric(metric, opp)}
        lead={lead < 0 ? -lead : 0}
        tone="text-player-opp"
      />
      {supply ? (
        <div className="col-span-full grid grid-cols-subgrid border-t border-border text-xs">
          <dt className="px-3 py-1 font-medium text-text-muted">{supply.label}</dt>
          <dd className="border-l border-border px-3 py-1 font-semibold tabular-nums"><span className="sr-only">{myName} </span>{describeMetric(supply, my)}</dd>
          <dd className="border-l border-border px-3 py-1 font-semibold tabular-nums"><span className="sr-only">{oppName} </span>{describeMetric(supply, opp)}</dd>
        </div>
      ) : null}
      {averages && metric.key === "apm" ? (
        <>
          <div className="border-t border-border px-3 py-1">
            <dt
              className="whitespace-nowrap text-micro text-text-muted"
              title="Actions and selections per minute over the time each player was in the game"
            >
              Game average
            </dt>
            <dd className="sr-only">APM and SPM over the whole game</dd>
          </div>
          <PaceCell name={myName} pace={averages.my} />
          <PaceCell name={oppName} pace={averages.opp} />
        </>
      ) : null}
    </dl>
  );
}

/** Three stable columns keep every selected metric readable on a phone. */
function CompactMetricTable({ metrics, supply, time, locked, my, opp, myName, oppName, myBlocked, oppBlocked }: {
  metrics: readonly TimelineMetricDef[];
  supply: TimelineMetricDef | null;
  time: number;
  locked: boolean;
  my: SeriesPoint | null;
  opp: SeriesPoint | null;
  myName: string;
  oppName: string;
  myBlocked: boolean;
  oppBlocked: boolean;
}) {
  const rows = supply ? [...metrics, supply] : metrics;
  const players = [{ name: myName, point: my, blocked: myBlocked, tone: "bg-player-you", underline: "decoration-player-you" },
    { name: oppName, point: opp, blocked: oppBlocked, tone: "bg-player-opp", underline: "decoration-player-opp" }];
  return <table className="w-full table-fixed border-y border-border text-left text-xs leading-4">
    <caption className="sr-only">{`${rows.map((m) => m.title).join(", ")} for both players at ${formatGameClock(time)}`}</caption>
    <thead>
      <tr>
        <th scope="col" className="w-[38%] px-2 py-1 font-normal">
          <span className="flex items-center gap-1.5"><GameTimeLabel locked={locked} compact /><span className="font-semibold tabular-nums text-text">{formatGameClock(time)}</span></span>
        </th>
        {players.map((player, index) => <th key={index} scope="col" className="min-w-0 border-l border-border px-2 py-1 align-top font-semibold text-text">
          <span className="flex min-w-0 items-center gap-1"><span aria-hidden className={`h-1.5 w-1.5 shrink-0 rounded-full ${player.tone}`} /><span className="truncate">{player.name}</span></span>
          {player.blocked ? <SupplyBlockedLabel /> : null}
        </th>)}
      </tr>
    </thead>
    <tbody>
      {rows.map((metric) => {
        const lead = metricLead(metric, my, opp) ?? 0;
        return <tr key={metric.key} className="border-t border-border/50">
          <th scope="row" className="px-2 py-0.5 font-medium text-text-muted">
            <span className="flex items-center gap-1.5">
              {metric === supply ? <span aria-hidden className="w-4" /> : <LineKey dash={metric.dash} width={16} />}
              {metric.label}
            </span>
          </th>
          {players.map((player, index) => {
            const ahead = index === 0 ? lead > 0 : lead < 0;
            return <td key={index} className="whitespace-nowrap border-l border-border px-2 py-0.5 font-semibold tabular-nums text-text">
              <span className={ahead ? `underline decoration-2 underline-offset-[3px] ${player.underline}` : undefined}>{describeMetric(metric, player.point)}</span>
              {ahead ? <span className="sr-only"> (ahead)</span> : null}
            </td>;
          })}
        </tr>;
      })}
    </tbody>
  </table>;
}

/** One player's game-average APM and SPM; wraps onto two lines on a phone. */
function PaceCell({ name, pace }: { name: string; pace: GamePace | null }) {
  return (
    <div className="min-w-0 border-l border-t border-border px-3 py-1">
      <dt className="sr-only">{name}</dt>
      <dd className="flex flex-wrap items-baseline gap-x-2 text-caption tabular-nums text-text-muted">
        <span className="whitespace-nowrap">
          <span className="font-semibold text-text">{formatApm(pace?.apm)}</span> APM
        </span>
        <span className="whitespace-nowrap">
          <span className="font-semibold text-text">{formatApm(pace?.spm)}</span> SPM
        </span>
      </dd>
    </div>
  );
}

function SupplyBlockedLabel() {
  return <span className="block text-xs font-semibold text-warning"><span className="sr-only">Supply </span>Blocked</span>;
}

function PlayerCell({
  name,
  blocked,
  caption,
  value,
  lead,
  tone,
}: {
  name: string;
  blocked: boolean;
  caption: string;
  value: string;
  /** How far ahead this player is on the metric, else 0. */
  lead: number;
  tone: string;
}) {
  return (
    <div className="min-w-0 border-l border-border px-3 py-1.5">
      <dt className="relative truncate text-micro text-text-muted">
        <span className="font-semibold text-text">{name}</span>
        {/* The chosen metric is already on the switch on a phone. */}
        <span className="sr-only sm:not-sr-only sm:whitespace-nowrap"> {caption}</span>
      </dt>
      <dd className={`flex flex-wrap items-baseline gap-1.5 text-h4 font-bold tabular-nums ${tone}`}>
        <span className="truncate">{value}</span>
        {lead > 0 ? (
          <span
            className="text-micro font-semibold"
            title={`${name} leads by ${formatNumber(lead)}`}
          >
            {formatSigned(lead)}
          </span>
        ) : null}
      </dd>
      {blocked ? <dd><SupplyBlockedLabel /></dd> : null}
    </div>
  );
}


/**
 * The read-out with several metrics on (or none): the moment, then one
 * column per metric with both players' values. The leader's value is
 * underlined in their colour; the tooltip carries the exact margin.
 */
function MetricTable({
  metrics,
  time,
  locked,
  my,
  opp,
  myName,
  oppName,
}: {
  metrics: readonly TimelineMetricDef[];
  time: number;
  locked: boolean;
  my: SeriesPoint | null;
  opp: SeriesPoint | null;
  myName: string;
  oppName: string;
}) {
  if (metrics.length === 0) {
    return (
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-center border-y border-border">
        <div className="px-3 py-1.5">
          <dt>
            <GameTimeLabel locked={locked} />
          </dt>
          <dd className="text-h4 font-bold tabular-nums text-text">{formatGameClock(time)}</dd>
        </div>
        <dd className="border-l border-border px-3 py-3 text-caption text-text-muted">
          No metric selected
        </dd>
      </dl>
    );
  }
  // Five columns on a phone need the smaller numbers to fit "120/130".
  const valueSize = metrics.length > 3 ? "text-micro sm:text-caption" : "text-caption lg:text-body";
  const leads = metrics.map((m) => metricLead(m, my, opp) ?? 0);
  return (
    <table className="w-full table-fixed border-y border-border text-left">
      <caption className="sr-only">
        {`${metrics.map((m) => m.title).join(", ")} for both players at ${formatGameClock(time)}`}
      </caption>
      <thead>
        <tr>
          <th
            scope="col"
            className={`${metrics.length > 3 ? "w-16 sm:w-28" : "w-24 sm:w-40"} px-3 pb-0.5 pt-1.5 align-bottom font-normal lg:w-52`}
          >
            <span className="flex flex-wrap items-center gap-x-2">
              <GameTimeLabel locked={locked} compact />
              <span className="text-caption font-bold tabular-nums text-text">
                {formatGameClock(time)}
              </span>
            </span>
          </th>
          {metrics.map((m) => (
            <th
              key={m.key}
              scope="col"
              title={m.title}
              className="border-l border-border px-1 pb-0.5 pt-1.5 align-bottom text-micro font-semibold text-text-muted sm:px-3"
            >
              <span className={`flex min-w-0 items-center gap-1.5 ${metrics.length > 3 ? "sm:max-lg:-mx-2" : ""}`}>
                <LineKey
                  dash={m.dash}
                  className={metrics.length > 3 ? "max-lg:hidden" : "max-[389px]:hidden"}
                />
                <span className="truncate">{m.label}</span>
              </span>
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {(["my", "opp"] as const).map((side) => (
          <tr key={side} className={side === "my" ? "bg-player-you/[0.04]" : "bg-player-opp/[0.04]"}>
            <th scope="row" className="min-w-0 px-3 py-0.5 text-micro font-semibold text-text">
              <span className="flex min-w-0 items-center gap-1.5">
                <span
                  aria-hidden
                  className={`h-2 w-2 flex-shrink-0 rounded-full ${side === "my" ? "bg-player-you" : "bg-player-opp"}`}
                />
                <span className="truncate">{side === "my" ? myName : oppName}</span>
              </span>
            </th>
            {metrics.map((m, i) => {
              const value = describeMetric(m, side === "my" ? my : opp);
              const ahead = side === "my" ? leads[i] > 0 : leads[i] < 0;
              return (
                <td
                  key={m.key}
                  className={`truncate border-l border-border px-1 py-0.5 font-bold tabular-nums text-text lg:px-3 ${metrics.length <= 3 ? "sm:px-3" : ""} ${valueSize}`}
                  title={value}
                >
                  <span
                    className={
                      ahead
                        ? `underline decoration-2 underline-offset-[3px] ${side === "my" ? "decoration-player-you" : "decoration-player-opp"}`
                        : undefined
                    }
                  >
                    {value}
                  </span>
                  {ahead ? <span className="sr-only"> (ahead)</span> : null}
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
