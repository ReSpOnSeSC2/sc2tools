"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowLeft } from "lucide-react";
import { useApi, type ClientApiError } from "@/lib/clientApi";
import { Card, Skeleton } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { Select } from "@/components/ui/Select";
import { ResourcesOverTimeChart } from "@/components/analyzer/charts/ResourcesOverTimeChart";
import { ChronoAllocationChart } from "@/components/analyzer/charts/ChronoAllocationChart";
import { MacroChartSection } from "@/components/analyzer/macro/MacroChartSection";
import type { MacroBreakdownData } from "@/components/analyzer/macro/MacroBreakdownPanel.types";
import { readGameApm, type ApmCurveResponse } from "@/lib/apm";
import { computeEffectiveRace, selectLeaks } from "@/lib/macro";
import { patchEraForGame } from "@/lib/ladderPulse";
import { formatDateTime } from "@/lib/i18n/format";
import { ResultBadge } from "./ResultBadge";
import { AdminBuildOrders } from "./AdminBuildOrders";
import { comparisonTimeline, replayRoster, type AdminBuildResponse, type ReplayPlayer } from "./adminReplay";
import type { AdminGameVsOpponentRow } from "./adminTypes";

export type AdminGameDetailGame = AdminGameVsOpponentRow;

export function fmtDuration(sec: number | null): string {
  if (sec === null || !Number.isFinite(sec) || sec <= 0) return "—";
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function fmtDate(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return formatDateTime(d);
}

type DetailProps = {
  game: AdminGameDetailGame;
  onBack: () => void;
};

/** Both admin game browsers inspect the selected owner's replay. The same
 * game ID can occur under different owners, with different perspectives. */
export function AdminGameDetail({ userId, ...props }: DetailProps & { userId: string }) {
  const base = `/v1/admin/users/${encodeURIComponent(userId)}/games/${encodeURIComponent(props.game.gameId)}`;
  return <ReplayDetail key={base} base={base} {...props} />;
}

type Pair = { left: number; right: number; changed: "me" | "opp" };

function ReplayDetail({ base, game, onBack }: DetailProps & { base: string }) {
  const build = useApi<AdminBuildResponse>(`${base}/build-order`, { revalidateOnFocus: false });
  const macro = useApi<MacroBreakdownData>(`${base}/macro-breakdown`, { revalidateOnFocus: false });
  const data = build.error ? undefined : build.data;
  const analysis = macro.error || macro.data?.ok === false ? undefined : macro.data;
  const { me, opp, roster, legacy, multi, format } = useMemo(
    () => replayRoster(game, data, analysis), [game, data, analysis],
  );
  const [pair, setPair] = useState<Pair>();
  const left = roster.find(p => p.pid === pair?.left) ?? me;
  const right = roster.find(p => p.pid === pair?.right && p !== left) ?? (left === opp ? me : opp);
  const primary = left === me && right === opp;
  const timeline = useMemo(() => comparisonTimeline(left, right), [left, right]);
  const hasSamples = !!(left.samples.length || right.samples.length);
  const duration = analysis?.game_length_sec || game.durationSec;
  const date = game.date ?? data?.date ?? null;
  const score = analysis?.macro_score ?? game.macroScore;
  const apm = useApi<ApmCurveResponse>(hasSamples && primary && !legacy ? `${base}/apm-curve` : null, {
    revalidateOnFocus: false, shouldRetryOnError: false,
  });
  const pace = useMemo(() => {
    // A partial re-upload can leave a curve for the old teammate. Only plot
    // multiplayer APM when the two recorded slots match the selected pair.
    if (multi) {
      const curves = apm.data?.players;
      if (!Array.isArray(curves) || curves.find(p => p.is_me === true)?.pid !== left.pid
        || curves.find(p => p.is_me === false)?.pid !== right.pid) return null;
    }
    return readGameApm(apm.data);
  }, [apm.data, multi, left.pid, right.pid]);

  const container = useRef<HTMLDivElement>(null);
  const chart = useRef<HTMLElement>(null);
  const orders = useRef<HTMLElement>(null);
  const [compact, setCompact] = useState(false);
  // The sidebar and game list can leave a phone-sized pane on desktop too.
  useEffect(() => {
    if (!container.current || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => setCompact(entry.contentRect.width < 660));
    observer.observe(container.current);
    return () => observer.disconnect();
  }, []);

  const [selection, setSelection] = useState<{ time: number; fromStep: boolean }>();
  const pairKey = `${left.pid}-${right.pid}`;
  const changePair = (next: Pair) => {
    setPair(next);
    setSelection(undefined);
  };
  const seekStep = useCallback((time: number) => {
    setSelection({ time, fromStep: true });
    chart.current?.focus({ preventScroll: true });
    chart.current?.scrollIntoView?.({ block: "start" });
  }, []);
  const comparison = {
    events: left.events, opp_events: right.events,
    my_build: left.strategy, opp_strategy: right.strategy,
    my_status: left.status, opp_status: right.status,
  };
  const names = { myName: left.name, oppName: right.name };
  const races = { myRace: left.race, oppRace: right.race };
  const legacyMessage = legacy && data
    ? "This older replay combined the other players’ steps. Reprocess the original .SC2Replay with the updated agent to see individual builds."
    : undefined;

  return (
    <div ref={container} className="min-w-0 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button variant="ghost" size="sm" onClick={onBack} iconLeft={<ArrowLeft className="h-4 w-4" />}>
          Back to games
        </Button>
        {data && hasSamples ? (
          <Button variant="secondary" size="sm" iconRight={<ArrowDown className="h-4 w-4" />}
            onClick={() => {
              orders.current?.focus({ preventScroll: true });
              orders.current?.scrollIntoView?.({ block: "start" });
            }}>
            Build orders
          </Button>
        ) : null}
      </div>

      <Card>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-text-muted">
          <strong className="text-text">{game.map || data?.map || "Unknown map"}</strong>
          {format ? <span>{format}</span> : null}
          {duration ? <span className="tabular-nums">{fmtDuration(duration)}</span> : null}
          {date ? <span>{fmtDate(date)}</span> : null}
        </div>
        <ReplaySummary
          me={me} opp={opp} roster={roster} legacy={legacy}
          myMmr={game.myMmr ?? analysis?.player_stats?.me?.mmr}
          oppMmr={analysis?.player_stats?.opponent?.mmr ?? game.opponent.mmr}
          result={game.result ?? data?.result} score={score}
        />
        {roster.length > 2 ? (
          <fieldset className="mt-3 border-t border-border">
            <legend className="pr-2 text-caption font-semibold">Compare players</legend>
            <div className={compact ? "mt-2 space-y-2" : "mt-2 grid grid-cols-2 gap-3"}>
              <PlayerSelect first players={roster} value={left} exclude={right}
                onChange={pid => changePair({ left: pid, right: right.pid, changed: "me" })} />
              <PlayerSelect players={roster} value={right} exclude={left}
                onChange={pid => changePair({ left: left.pid, right: pid, changed: "opp" })} />
            </div>
          </fieldset>
        ) : null}
        {legacyMessage ? <p className="mt-3 text-caption text-text-muted">{legacyMessage}</p> : null}
      </Card>

      {macro.isLoading && !analysis ? <Card><Skeleton rows={5} /></Card>
        : macro.error && macro.error.code !== "macro_not_computed" ? (
          <DetailLoadError label="Macro breakdown" error={macro.error} retrying={macro.isValidating}
            onRetry={() => { void macro.mutate().catch(() => {}); }} />
        ) : !hasSamples ? (
          <Card>
            <p className="text-caption text-text-muted">
              The game summary is saved, but timeline samples are unavailable for these players.
              A saved macro score does not include the chart data. If the owner still has the
              .SC2Replay file, they can reprocess it with the desktop agent.
            </p>
          </Card>
        ) : (
          <section ref={chart} tabIndex={-1} aria-label="Macro breakdown"
            className="-mx-4 scroll-mt-20 rounded-xl border border-border bg-bg-surface py-3 focus-visible:ring-2 focus-visible:ring-accent sm:mx-0 sm:px-3">
            <MacroChartSection
              key={pairKey}
              gameId={game.gameId}
              compactInline={compact}
              buildOrderResult={{ data: data ? comparison : undefined, error: build.error, isLoading: build.isLoading }}
              samples={left.samples}
              oppSamples={right.samples}
              unitTimeline={timeline}
              myProductionBuildings={left.buildings}
              oppProductionBuildings={right.buildings}
              gameLengthSec={duration ?? undefined}
              supplyBlockWindows={left.blocks}
              oppSupplyBlockWindows={right.blocks}
              leaks={left === me ? selectLeaks(analysis) : []}
              casualtyEvents={analysis?.casualty_events}
              showCasualties={!multi}
              apm={primary ? pace : null}
              patchEra={patchEraForGame({
                gameVersion: game.gameVersion ?? data?.game_version,
                gameBuild: game.gameBuild ?? data?.game_build,
                date,
              })}
              inspectionTime={selection?.fromStep ? selection.time : undefined}
              onSeek={time => setSelection({ time, fromStep: false })}
              {...names}
              {...races}
            />
          </section>
        )}

      <section ref={orders} tabIndex={-1} aria-label="Build orders" className="scroll-mt-20 rounded-xl focus-visible:ring-2 focus-visible:ring-accent">
        {build.isLoading && !data ? <Card><Skeleton rows={4} /></Card>
          : build.error ? (
            <DetailLoadError label="Build order" error={build.error} retrying={build.isValidating}
              onRetry={() => { void build.mutate().catch(() => {}); }} />
          ) : data ? (
            <AdminBuildOrders
              key={pairKey}
              data={comparison}
              compact={compact}
              preferredSide={pair?.changed}
              myUnavailableReason={left.unavailableReason}
              oppUnavailableReason={legacyMessage || right.unavailableReason}
              currentTime={selection?.time}
              onSeek={hasSamples ? seekStep : undefined}
              {...names}
              {...races}
            />
          ) : null}
      </section>

      {hasSamples ? (
        <Card>
          <ResourcesOverTimeChart samples={left.samples} oppSamples={right.samples}
            gameLengthSec={duration ?? undefined} {...names} />
        </Card>
      ) : null}
      {analysis && left === me && computeEffectiveRace(me.race, analysis.raw) === "Protoss" ? (
        <Card>
          <ChronoAllocationChart targets={analysis.raw?.chrono_targets ?? []} />
        </Card>
      ) : null}
    </div>
  );
}

function ReplaySummary({ me, opp, roster, legacy, myMmr, oppMmr, result, score }: {
  me: ReplayPlayer; opp: ReplayPlayer; roster: ReplayPlayer[]; legacy: boolean;
  myMmr?: number | null; oppMmr?: number | null; result?: string | null; score?: number | null;
}) {
  const grouped = roster.length > 2 && me.teamId != null && opp.teamId != null
    && roster.every(player => player.teamId === me.teamId || player.teamId === opp.teamId);
  const outcome = <>
    <ResultBadge result={result} />
    {score != null ? <span>Macro {score}</span> : null}
  </>;
  if (grouped) {
    return (
      <div className="mt-3 space-y-3 border-t border-border pt-3 text-caption">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-text-muted">
          <span>Replay owner · <strong className="text-text [overflow-wrap:anywhere]">{me.name}</strong></span>
          {outcome}
        </div>
        <div className="grid grid-cols-2 gap-3">
          {[me.teamId, opp.teamId].map(teamId => (
            <div key={teamId}>
              <h3 className="mb-1 text-micro uppercase tracking-wider text-text-muted">Team {teamId}</h3>
              <ul className="space-y-1">
                {roster.filter(p => p.teamId === teamId).map(player => {
                  const mmr = player === me ? myMmr : player === opp ? oppMmr : null;
                  return (
                    <li key={player.pid} className="flex flex-wrap items-baseline gap-x-2">
                      <strong className="[overflow-wrap:anywhere]">{player.name}</strong>
                      <span className="text-text-muted">{player.race}{mmr != null ? ` · ${mmr} MMR` : ""}</span>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
      </div>
    );
  }
  return (
    <div className="mt-3 grid grid-cols-2 gap-3 border-t border-border pt-3 text-caption">
      {[me, opp].map(player => {
        const label = player === me ? "Replay owner" : legacy ? "Other player" : "Opponent";
        const mmr = player === me ? myMmr : oppMmr;
        return (
          <div key={player.pid} className="min-w-0 space-y-1">
            <span className="text-micro text-text-muted">{label}</span>
            {player.name !== label ? <p className="font-semibold [overflow-wrap:anywhere]">{player.name}</p> : null}
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-text-muted">
              {player.race ? <span>{player.race}</span> : null}
              {mmr != null ? <span>{mmr} MMR</span> : null}
              {player === me ? outcome : null}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function PlayerSelect({ first, players, value, exclude, onChange }: {
  first?: boolean; players: ReplayPlayer[]; value: ReplayPlayer; exclude: ReplayPlayer; onChange: (pid: number) => void;
}) {
  return (
    <label className="flex min-w-0 items-center gap-2">
      <span className="sr-only">{first ? "First player" : "Second player"}</span>
      <span aria-hidden className={`h-2.5 w-2.5 shrink-0 rounded-full ${first ? "bg-player-you" : "bg-player-opp"}`} />
      <Select className="min-h-11 min-w-0 truncate" value={value.pid} onChange={event => onChange(Number(event.target.value))}>
        {players.map(player => (
          <option key={player.pid} value={player.pid} disabled={player === exclude}>
            {player.teamId != null ? `Team ${player.teamId} · ` : ""}{player.name}{player.race ? ` · ${player.race}` : ""}
          </option>
        ))}
      </Select>
    </label>
  );
}

function DetailLoadError({
  label,
  error,
  retrying,
  onRetry,
}: {
  label: string;
  error: ClientApiError;
  retrying: boolean;
  onRetry: () => void;
}) {
  const missingGame = error.code === "game_not_found";
  return (
    <Card padded>
      <div role="alert" className="space-y-3">
        <p className="text-caption text-danger">
          {missingGame
            ? "This game could not be found. Return to the game list and refresh."
            : `${label} could not be loaded. ${error.message}`}
        </p>
        {!missingGame ? (
          <Button variant="secondary" size="sm" loading={retrying} onClick={onRetry}>
            Retry {label.toLowerCase()}
          </Button>
        ) : null}
      </div>
    </Card>
  );
}
