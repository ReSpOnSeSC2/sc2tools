"use client";

import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { BuildOrderRow } from "@/components/analyzer/charts/BuildOrderRow";
import type { GameBuildOrderResponse } from "@/components/analyzer/game/types";
import { Card } from "@/components/ui/Card";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { humanizeBuildName, normalizeBuildEvents, type BuildEventRow } from "@/lib/build-events";
import { coerceRace } from "@/lib/race";

type Props = {
  data: Partial<GameBuildOrderResponse>;
  myName: string;
  oppName: string;
  myRace: string | null;
  oppRace: string | null;
  compact: boolean;
  preferredSide?: "me" | "opp";
  myUnavailableReason?: string;
  oppUnavailableReason?: string;
  currentTime?: number;
  onSeek?: (time: number) => void;
};

type Player = {
  side: "me" | "opp";
  name: string;
  race: string | null;
  strategy?: string | null;
  status?: GameBuildOrderResponse["my_status"];
  unavailableReason?: string;
  rows: BuildEventRow[];
};

function buildRows(events: GameBuildOrderResponse["events"] | undefined) {
  const rows = normalizeBuildEvents(events);
  for (const row of rows) {
    if (row.displayName === row.rawName) row.displayName = humanizeBuildName(row.rawName);
  }
  return rows.sort((a, b) => a.time - b.time);
}

export function AdminBuildOrders({
  data, myName, oppName, myRace, oppRace, compact, preferredSide,
  myUnavailableReason, oppUnavailableReason, currentTime, onSeek,
}: Props) {
  // Never present a combined team log or a mismatched race as an individual's order.
  const myEvents = myUnavailableReason ? undefined : data.events;
  const oppEvents = oppUnavailableReason ? undefined : data.opp_events;
  const mine = useMemo(() => buildRows(myEvents), [myEvents]);
  const theirs = useMemo(() => buildRows(oppEvents), [oppEvents]);
  const [choice, setChoice] = useState(preferredSide);
  const players: Player[] = [
    {
      side: "me", name: myName, race: myRace, strategy: data.my_build,
      status: data.my_status, rows: mine, unavailableReason: myUnavailableReason,
    },
    {
      side: "opp", name: oppName, race: oppRace, strategy: data.opp_strategy,
      status: data.opp_status, rows: theirs, unavailableReason: oppUnavailableReason,
    },
  ];
  if (!mine.length && !theirs.length) {
    return (
      <Card title="Build steps unavailable">
        {players.map(({ side, name, unavailableReason }) => unavailableReason ? (
          <p key={side} className="mb-2 text-caption text-text-muted"><strong>{name}</strong> · {unavailableReason}</p>
        ) : null)}
        <p className="text-caption text-text-muted">
          No individual build steps are available for these players. If the owner still has the .SC2Replay file,
          they can reprocess it with the desktop agent.
        </p>
      </Card>
    );
  }

  // Only the initial choice depends on availability. A missing side has its own explanation.
  const selected = choice ?? (mine.length ? "me" : "opp");
  const visible = compact ? players.filter(player => player.side === selected) : players;
  return (
    <Card padded={false}>
      <header className="space-y-2 border-b border-border px-3 py-3">
        <h3 className="text-caption font-semibold uppercase tracking-wider text-text">Build orders</h3>
        {compact ? (
          <SegmentedControl
            label="Build order player"
            className="w-full [&>button]:flex-1"
            value={selected}
            onChange={setChoice}
            options={players.map(({ side, name }) => ({
              value: side,
              title: name,
              label: <span className="truncate">{name}</span>,
            }))}
          />
        ) : null}
      </header>
      <div className={compact ? "" : "grid grid-cols-2 divide-x divide-border"}>
        {visible.map(player => (
          <PlayerOrder key={player.side} player={player} currentTime={currentTime} onSeek={onSeek} />
        ))}
      </div>
    </Card>
  );
}

function PlayerOrder({ player, currentTime, onSeek }: Pick<Props, "currentTime" | "onSeek"> & { player: Player }) {
  const { name, race, strategy, rows, status, side, unavailableReason } = player;
  const first = side === "me";

  return (
    <section aria-label={`${name} build order`} className="row-span-2 grid min-w-0 grid-rows-subgrid">
      <header className={`space-y-1 border-b border-border px-3 py-2 text-caption ${first ? "bg-player-you/5" : "bg-player-opp/5"}`}>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span aria-hidden className={`h-2 w-2 shrink-0 rounded-full ${first ? "bg-player-you" : "bg-player-opp"}`} />
          <h4 className="min-w-0 font-semibold text-text [overflow-wrap:anywhere]">{name}</h4>
          {race && /^[ptzr]/i.test(race) ? <span className="text-text-muted">{coerceRace(race)}</span> : null}
          <span className="ml-auto text-micro tabular-nums text-text-muted">{rows.length} {rows.length === 1 ? "step" : "steps"}</span>
        </div>
        {!unavailableReason ? <p className="text-text-muted [overflow-wrap:anywhere]">{strategy?.trim() || "Unclassified"}</p> : null}
      </header>
      {rows.length ? (
        <StepList rows={rows} side={side} currentTime={currentTime} onSeek={onSeek} />
      ) : (
        <p className="px-3 py-4 text-caption text-text-muted">
          {unavailableReason || (status === "not_extracted"
            ? "The agent hasn’t extracted this player’s build order."
            : "No build steps were recorded for this player.")}
        </p>
      )}
    </section>
  );
}

function StepList({ rows, side, currentTime, onSeek }: Pick<Player, "rows" | "side"> & Pick<Props, "currentTime" | "onSeek">) {
  const list = useRef<HTMLOListElement>(null);
  const active = currentTime == null ? -1 : rows.findLastIndex(row => row.time <= currentTime);

  // A drag can update the clock many times a second. Keep thousands of rendered
  // steps stable and move only the current marker and the local scroll position.
  const content = useMemo(() => {
    const seek = onSeek ? (step: BuildEventRow) => onSeek(step.time) : undefined;
    const hasSupply = rows.some(row => row.supply != null);
    const highlight = side === "me" ? "aria-[current=step]:bg-player-you/15" : "aria-[current=step]:bg-player-opp/15";
    return (
      <div className="min-w-0">
        <div aria-hidden className="flex gap-2 border-b border-border px-3 py-1 text-micro text-text-muted sm:gap-3 sm:pr-4">
          <span className="w-12">Time</span>
          <span className="flex-1">Step</span>
          <span>{hasSupply ? "Supply" : "Type"}</span>
        </div>
        <ol ref={list} className="relative max-h-[min(52vh,30rem)] divide-y divide-border overflow-y-auto">
          {rows.map(row => (
            <li key={row.key} className={highlight}>
              <BuildOrderRow row={row} showSupply={hasSupply} onClick={seek} />
            </li>
          ))}
        </ol>
        {rows.some(row => row.supplyApprox) ? (
          <p className="border-t border-border px-3 py-2 text-micro text-text-muted">≈ Estimate from the latest supply sample at or before the step.</p>
        ) : null}
      </div>
    );
  }, [rows, onSeek, side]);

  useLayoutEffect(() => {
    const container = list.current;
    const step = container?.children[active];
    if (!container || !(step instanceof HTMLLIElement)) return;
    step.setAttribute("aria-current", "step");
    if (step.offsetTop < container.scrollTop ||
        step.offsetTop + step.offsetHeight > container.scrollTop + container.clientHeight) {
      container.scrollTop = Math.max(0, step.offsetTop - (container.clientHeight - step.offsetHeight) / 2);
    }
    return () => step.removeAttribute("aria-current");
  }, [active, content]);

  return content;
}
