"use client";

import { useCallback, useMemo, useState } from "react";
import { Icon } from "@/components/ui/Icon";
import { Modal } from "@/components/ui/Modal";
import { getIconPath } from "@/lib/sc2-icons";
import {
  canonicalSpriteName,
  spriteIconScale,
  spriteIconUrl,
} from "@/lib/spriteSheets";
import { formatGameClock } from "@/lib/macro";
import { humanizeBuildName } from "@/lib/build-events";
import type { PatchEra } from "@/lib/meta";
import { getUnitCost, sortedArmyComposition } from "@/lib/sc2-units";
import type {
  ProductionBuildingRecord,
  UnitTimelineEntry,
} from "./MacroBreakdownPanel.types";
import { nearestPriorPoint, type SeriesPoint } from "./activeArmyLayout";
import { formatSupply } from "./timelineMetrics";
import {
  countUpgradesAt,
  deriveBuildingComposition,
  sortByCountDesc,
  upgradeDisplayBase,
  upgradeDisplayTier,
  type BuildEvent,
  type BuildingSource,
  type CompositionSource,
} from "./compositionAt";
import { formatNumber } from "@/lib/i18n/format";

/**
 * Build-order shape — matches the GET /v1/games/:id/build-order
 * route on the API (see apps/api/src/services/perGameCompute.js
 * #parseBuildLogLines for the canonical parser). The fetch itself
 * lives in ``MacroChartSection`` so the chart and the snapshot share a
 * single SWR call and stay consistent across re-renders.
 */
export interface BuildOrderResponse {
  ok?: boolean;
  events?: BuildEvent[];
  opp_events?: BuildEvent[];
}

export interface CompositionSnapshotProps {
  /** Compact, unscaled cards placed side by side on phones. */
  fitOverview?: boolean;
  /**
   * Pre-built per-tick series for the local player. Built once by the
   * parent (``MacroChartSection``) and threaded to both the chart and
   * this snapshot. Each SeriesPoint carries army value, worker count,
   * AND the alive unit composition — so this panel reads the SAME
   * numbers the chart's tooltip shows at the same hovered tick.
   */
  mySeries: SeriesPoint[];
  oppSeries: SeriesPoint[];
  /** Player unit composition timeline (post-downsample wire payload).
   *  Used only to drive the "snapshot time" header (the closest
   *  sample's game clock); the unit composition itself comes from
   *  ``mySeries`` / ``oppSeries`` so the chart and the roster cannot
   *  disagree. */
  unitTimeline?: UnitTimelineEntry[];
  /** Currently hovered game-time second. */
  hoveredTime?: number | null;
  /** Clicked or tapped time, held while the user scrolls. */
  locked?: boolean;
  /** Total game length, used for the "latest sample" fallback. */
  gameLengthSec?: number;
  myName?: string | null;
  oppName?: string | null;
  myRace?: string | null;
  oppRace?: string | null;
  /** Build-order payload, fetched and shared by the parent. */
  buildOrderData?: BuildOrderResponse;
  buildOrderLoading?: boolean;
  buildOrderError?: boolean;
  /**
   * Per-structure lifetimes (born/died plus lifecycle result) for each
   * side, from the macro breakdown payload. When present, both Buildings
   * rosters remove destroyed structures instead of showing the
   * cumulative-ever-built count.
   */
  myProductionBuildings?: ProductionBuildingRecord[];
  oppProductionBuildings?: ProductionBuildingRecord[];
  /** The game's patch era, which prices the roster order and the chip
   *  dialog's costs. Omitted, the live 12-worker game. */
  patchEra?: PatchEra | null;
}

/** Pixel size for unit/building chip icons. Bumped from the catalog
 * "sm" preset (16 px) so the chips remain legible at typical viewing
 * distances on dense rosters. The chip text scales with the icon. */
const CHIP_ICON_PX = 22;

/** Roster icon size: 34 px inside a phone tile, CHIP_ICON_PX from ``sm``. */
const TILE_ICON_CLASS = "h-[34px] w-[34px] sm:h-[22px] sm:w-[22px]";

/**
 * Icon size in the tap-to-enlarge detail dialog. Both the game icons
 * and the fallback renders use saved thumbnail assets.
 */
const CHIP_DETAIL_ICON_PX = 128;

/** What a chip stands for. Drives the icon source and the count wording. */
type ChipKind = "unit" | "building" | "upgrade";

/** These catalog PNGs are placeholders, altered art, or the wrong entity.
 *  Keep the saved models for them, including aliases such as uprooted
 *  crawlers and parent-specific Terran add-ons. */
const MODEL_ONLY_ICONS: ReadonlySet<string> = new Set([
  "Reactor", "TechLab", "SpineCrawler", "SporeCrawler", "GreaterSpire",
  // The flat registry aliases the worm exit onto the network building.
  "NydusCanal",
]);

/** Units with no art of their own, drawn with the model of the unit
 *  that spawns them. Roster-only on purpose: in the shared alias table
 *  the map would paint a full Brood Lord at every Broodling. */
const STAND_IN_MODELS: Readonly<Record<string, string>> = {
  Broodling: "BroodLord",
};

/**
 * The chip the user tapped, frozen at the moment of the tap. Frozen
 * rather than live because the roster re-snaps as the pointer moves
 * over the chart above: without the freeze, opening a Roach chip and
 * then nudging the mouse would silently renumber the open dialog.
 */
interface ChipDetail {
  name: string;
  kind: ChipKind;
  count: number;
  side: "me" | "opp";
  playerName: string;
  /** Player race, used when the unit catalog has no race of its own. */
  playerRace: string;
  /** Game clock the roster was showing when the chip was tapped. */
  time: number;
  /** Row provenance, so the dialog can repeat the row's caveat. */
  source?: CompositionSource;
}

/**
 * Live unit + building composition strip beneath the chart. Mirrors
 * sc2replaystats's overview: two side-by-side cards (you / opponent)
 * each showing army value, supply, workers, the army roster (sorted by cost
 * desc), and the buildings count built so far. As the user hovers
 * the chart above, every count snaps to the matching tick.
 *
 * Data sources (see ``compositionAt.ts`` for the resolution order):
 *   - Unit roster: prefers ``unit_timeline`` (death-aware) when
 *     populated; falls back to a build-order-derived cumulative count
 *     with morph adjustments and timeline-derived death subtraction.
 *   - Worker count: ``stats_events.food_workers`` at the same tick.
 *   - Building count: per-game ``buildLog`` parsed by the API into
 *     ``events`` / ``opp_events`` — filtered on ``is_building`` and
 *     counted cumulatively (with morph collapse) up to the hovered
 *     time. The build-order endpoint is the same call that powers the
 *     unit fallback above, so both sources hit a single SWR cache.
 *
 * The build-order fetch is gated on ``gameId``; when null, the
 * roster falls back to whatever ``unit_timeline`` carries. We fetch
 * lazily so opening the panel doesn't pay for the buildings call
 * until the user actually looks at it.
 */
export function CompositionSnapshot({
  mySeries,
  oppSeries,
  unitTimeline,
  hoveredTime,
  locked = false,
  gameLengthSec,
  myName,
  oppName,
  myRace,
  oppRace,
  buildOrderData,
  buildOrderLoading,
  buildOrderError,
  myProductionBuildings,
  oppProductionBuildings,
  patchEra,
  fitOverview = false,
}: CompositionSnapshotProps) {
  const hasMySeries = Array.isArray(mySeries) && mySeries.length > 0;
  const hasOppSeries = Array.isArray(oppSeries) && oppSeries.length > 0;
  const lastT = useMemo(() => {
    let m = Number(gameLengthSec) || 0;
    if (hasMySeries) m = Math.max(m, mySeries[mySeries.length - 1].t);
    if (hasOppSeries) m = Math.max(m, oppSeries[oppSeries.length - 1].t);
    return m;
  }, [hasMySeries, hasOppSeries, mySeries, oppSeries, gameLengthSec]);

  const targetT =
    typeof hoveredTime === "number" && Number.isFinite(hoveredTime)
      ? hoveredTime
      : lastT;

  // Single source of truth: the chart's mySeries / oppSeries already
  // resolved (army_value preferred, timeline / build-order fallback,
  // composition map baked in). Reading via ``nearestPriorPoint`` gives
  // us the SAME SeriesPoint the chart's tooltip reads, so the army
  // header, the worker count, AND the unit chips below cannot disagree
  // with what the tooltip shows at the hovered tick. Pre-fix, this
  // panel re-derived composition itself with a slightly different
  // time anchor (``hoveredTime`` raw vs the chart's nearest-sample
  // snap) and a different fallback path (no army_value gate, no cap),
  // which is how the 9 200-late-game spike ended up disagreeing with
  // the roster's smaller running count.
  const myPoint = useMemo(
    () => nearestPriorPoint(mySeries, targetT),
    [mySeries, targetT],
  );
  const oppPoint = useMemo(
    () => nearestPriorPoint(oppSeries, targetT),
    [oppSeries, targetT],
  );

  const myBuildingComp = useMemo(
    () =>
      deriveBuildingComposition({
        buildEvents: buildOrderData?.events ?? [],
        productionBuildings: myProductionBuildings,
        t: targetT,
      }),
    [buildOrderData, myProductionBuildings, targetT],
  );
  const oppBuildingComp = useMemo(
    () =>
      deriveBuildingComposition({
        buildEvents: buildOrderData?.opp_events ?? [],
        productionBuildings: oppProductionBuildings,
        t: targetT,
      }),
    [buildOrderData, oppProductionBuildings, targetT],
  );
  const myBuildings = myBuildingComp.buildings;
  const oppBuildings = oppBuildingComp.buildings;
  const myUpgrades = useMemo(
    () => countUpgradesAt(buildOrderData?.events ?? [], targetT),
    [buildOrderData, targetT],
  );
  const oppUpgrades = useMemo(
    () => countUpgradesAt(buildOrderData?.opp_events ?? [], targetT),
    [buildOrderData, targetT],
  );

  const hasTimeline = Array.isArray(unitTimeline) && unitTimeline.length > 0;
  // Header time: snap to whichever side has the later prior sample
  // (matches the chart tooltip's snap rule) so "Inspecting 16:30" reads
  // the same on both. Falls back to the unit_timeline entry when the
  // series is empty (slim payload that still has a timeline).
  const snapshotTime = useMemo(() => {
    const candidates: number[] = [];
    if (myPoint) candidates.push(myPoint.t);
    if (oppPoint) candidates.push(oppPoint.t);
    if (candidates.length > 0) {
      return candidates.reduce((best, cand) => (cand > best ? cand : best), 0);
    }
    if (!hasTimeline) return targetT;
    let best = unitTimeline![0].time || 0;
    let bestD = Math.abs(best - targetT);
    for (let i = 1; i < unitTimeline!.length; i++) {
      const time = unitTimeline![i].time || 0;
      const d = Math.abs(time - targetT);
      if (d < bestD) {
        best = time;
        bestD = d;
      }
    }
    return best;
  }, [myPoint, oppPoint, hasTimeline, unitTimeline, targetT]);

  const showHint =
    !hasTimeline &&
    Object.keys(myBuildings).length === 0 &&
    Object.keys(oppBuildings).length === 0 &&
    Object.keys(pointComposition(myPoint)).length === 0 &&
    Object.keys(pointComposition(oppPoint)).length === 0 &&
    Object.keys(myUpgrades).length === 0 &&
    Object.keys(oppUpgrades).length === 0 &&
    !buildOrderLoading;

  // One dialog for the whole panel rather than one per chip: only a
  // single chip can be open at a time, and hoisting it here keeps the
  // ~100 chips of a late-game roster from each carrying dialog state.
  const [detail, setDetail] = useState<ChipDetail | null>(null);
  const closeDetail = useCallback(() => setDetail(null), []);

  const buildOrderState: BuildOrderState = buildOrderLoading
    ? "loading"
    : buildOrderError
      ? "error"
      : buildOrderData
        ? "ok"
        : "absent";

  return (
    <div className="space-y-2">
      <div className={`flex flex-wrap items-baseline justify-between gap-2 text-text-muted ${fitOverview ? "text-xs leading-4" : "text-caption"}`}>
        <span className="font-semibold uppercase tracking-wider text-text">
          {fitOverview ? "Army comparison" : "Unit & building roster"}
        </span>
        <span className={`${fitOverview ? "text-xs leading-4" : "text-micro"} tabular-nums`}>
          {hoveredTime == null ? "Game end " : locked ? "Locked " : "Inspecting "}
          <span className="font-semibold text-text">{formatGameClock(snapshotTime)}</span>
        </span>
      </div>

      {showHint ? (
        <p className="text-caption text-text-muted">
          Per-tick composition becomes available after your agent
          re-uploads on the v0.5+ pipeline. The chart and worker line
          above don&apos;t require v0.5+ — they fill in as soon as
          any agent build syncs the game.
        </p>
      ) : null}

      <div className={fitOverview ? "grid grid-cols-2 gap-2" : "grid grid-cols-1 gap-3 sm:grid-cols-2"}>
        <PlayerStrip
          fitOverview={fitOverview}
          side="me"
          name={myName?.trim() || "You"}
          race={myRace || ""}
          point={myPoint}
          buildings={myBuildings}
          buildingSource={myBuildingComp.source}
          upgrades={myUpgrades}
          time={snapshotTime}
          buildOrderState={buildOrderState === "ok" && !buildOrderData?.events ? "absent" : buildOrderState}
          patchEra={patchEra}
          onSelect={setDetail}
        />
        <PlayerStrip
          fitOverview={fitOverview}
          side="opp"
          name={oppName?.trim() || "Opponent"}
          race={oppRace || ""}
          point={oppPoint}
          buildings={oppBuildings}
          buildingSource={oppBuildingComp.source}
          upgrades={oppUpgrades}
          time={snapshotTime}
          buildOrderState={buildOrderState === "ok" && !buildOrderData?.opp_events ? "absent" : buildOrderState}
          patchEra={patchEra}
          onSelect={setDetail}
        />
      </div>

      <ChipDetailDialog detail={detail} onClose={closeDetail} patchEra={patchEra} />
    </div>
  );
}

type BuildOrderState = "ok" | "loading" | "error" | "absent";

function PlayerStrip({
  side,
  name,
  race,
  point,
  buildings,
  buildingSource,
  upgrades,
  time,
  buildOrderState,
  patchEra,
  onSelect,
  fitOverview,
}: {
  side: "me" | "opp";
  name: string;
  race: string;
  point: SeriesPoint | null;
  buildings: Record<string, number>;
  buildingSource: BuildingSource;
  upgrades: Record<string, number>;
  time: number;
  buildOrderState: BuildOrderState;
  patchEra?: PatchEra | null;
  /** Opens the enlarge dialog for a chip. */
  onSelect: (detail: ChipDetail) => void;
  fitOverview: boolean;
}) {
  const composition = pointComposition(point);
  const unitSource = point?.unitsSource ?? "empty";
  const workers = point?.workers ?? 0;
  const supply = formatSupply(point);
  const sortedUnits = useMemo(
    () => sortedArmyComposition(composition, patchEra),
    [composition, patchEra],
  );
  const sortedBuildings = useMemo(
    () => sortByCountDesc(buildings),
    [buildings],
  );
  const sortedUpgrades = useMemo(
    () => sortByCountDesc(upgrades),
    [upgrades],
  );
  const workerName = workerNameForRace(race);
  // Everything a chip needs to describe itself in the dialog but that
  // is constant across the whole strip. Bundled so each chip call site
  // stays about the chip.
  const chipContext: ChipContext = useMemo(
    () => ({ side, playerName: name, playerRace: race, time, onSelect, fitOverview }),
    [side, name, race, time, onSelect, fitOverview],
  );
  const accentClass =
    side === "me"
      ? "border-player-you/50 bg-player-you/[0.04]"
      : "border-player-opp/50 bg-player-opp/[0.04]";
  const statClass = fitOverview ? "flex flex-col" : "flex items-baseline gap-1 sm:max-lg:flex-col sm:max-lg:gap-0";
  const valueClass = fitOverview ? "font-bold text-text" : "text-body font-bold text-text";

  return (
    <section
      aria-label={`${name} composition at ${formatGameClock(time)}`}
      className={`min-w-0 rounded-md border ${accentClass} ${fitOverview ? "p-2" : "p-3"}`}
    >
      <header className={`mb-2 border-b border-border pb-2 ${fitOverview ? "space-y-1 text-xs leading-4" : "flex flex-wrap items-center justify-between gap-2 text-caption"}`}>
        <span className={`flex min-w-0 items-center ${fitOverview ? "gap-1.5" : "grow basis-20 gap-2"}`}>
          {race ? (
            <Icon
              name={race.charAt(0).toUpperCase()}
              kind="race"
              size="sm"
              className="h-5 w-4 object-contain"
              fallback={race.charAt(0).toUpperCase()}
              decorative
            />
          ) : null}
          <span className="truncate font-semibold text-text" title={name}>{name}</span>
        </span>
        <span className="flex flex-wrap items-baseline gap-x-3 text-xs uppercase tabular-nums text-text-muted">
          <span className={statClass}>
            <span>Army</span>
            <span className={valueClass}>
              {point ? formatNumber(Math.round(point.army)) : "—"}
            </span>
          </span>
          {supply != null ? (
            <span className={statClass} title="Supply used / supply cap">
              <span>Supply</span>
              <span className={valueClass}>{supply}</span>
            </span>
          ) : null}
        </span>
      </header>

      <div className="space-y-2">
        <RosterRow
          compact={fitOverview}
          label="Units"
          empty={point ? "No army units" : "Unit counts unavailable"}
          source={unitSource}
          chips={point ? [
            <UnitChip
              ctx={chipContext}
              key="__worker__"
              name={workerName}
              kind="unit"
              count={workers}
              fallback={workerName.slice(0, 1)}
              tone="neutral"
              source={unitSource}
            />,
            ...sortedUnits.map(({ name: unitName, count }) => (
              <UnitChip
                ctx={chipContext}
                key={unitName}
                name={unitName}
                kind="unit"
                count={count}
                fallback={unitName.slice(0, 2)}
                tone="neutral"
                source={unitSource}
              />
            )),
          ] : []}
        />
        <RosterRow
          compact={fitOverview}
          label="Buildings"
          // Map the building data source onto the shared badge: "alive"
          // is death-aware (destroyed structures already removed) so it
          // renders no badge, exactly like the unit "timeline" source;
          // "build_order" surfaces the same "deaths not tracked" warning
          // the units row uses.
          source={buildOrderState !== "ok" ? undefined : buildingSource === "alive" ? "timeline" : "build_order"}
          empty={
            buildOrderState === "loading"
              ? "Loading…"
              : buildOrderState === "error"
                ? "Couldn't load build order"
                : buildOrderState === "absent"
                  ? "Buildings unavailable for this game"
                  : buildingSource === "alive"
                    ? "No buildings on the field at this time"
                    : "No buildings yet"
          }
          chips={sortedBuildings.map(({ name: buildingName, count }) => (
            <UnitChip
              ctx={chipContext}
              key={buildingName}
              name={buildingName}
              kind="building"
              count={count}
              fallback={buildingName.slice(0, 2)}
              tone="building"
              source={buildingSource === "alive" ? "timeline" : "build_order"}
            />
          ))}
        />
        <RosterRow
          compact={fitOverview}
          label="Upgrades"
          empty={
            buildOrderState === "loading"
              ? "Loading…"
              : buildOrderState !== "ok" ? "Upgrades unavailable" : "No upgrades yet"
          }
          chips={sortedUpgrades.map(({ name: upgradeName, count }) => (
            <UnitChip
              ctx={chipContext}
              key={upgradeName}
              name={upgradeName}
              kind="upgrade"
              count={count}
              fallback={upgradeName.slice(0, 2)}
              tone="upgrade"
            />
          ))}
        />
      </div>
    </section>
  );
}

function RosterRow({
  label,
  chips,
  empty,
  source,
  compact = false,
}: {
  label: string;
  chips: React.ReactNode[];
  empty: string;
  compact?: boolean;
  /**
   * When provided, surfaces a small badge next to the row label that
   * tells the user how the data was derived. ``hybrid`` and
   * ``build_order`` mean we filled in from the build order — the chip
   * count may include units whose deaths the timeline didn't capture.
   */
  source?: CompositionSource;
}) {
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
        <span className={`font-semibold uppercase text-text-muted ${compact ? "text-xs leading-4" : "text-micro tracking-wider"}`}>
          {label}
        </span>
        {source && source !== "timeline" && source !== "empty" ? (
          <SourceBadge source={source} compact={compact} />
        ) : null}
      </div>
      <ul className={compact && chips.length ? "grid grid-cols-[repeat(auto-fill,minmax(32px,1fr))] gap-1" : "flex flex-wrap items-center gap-1.5"}>
        {chips.length === 0 ? (
          <li className={`${compact ? "text-xs leading-4" : "text-caption"} text-text-muted`}>{empty}</li>
        ) : (
          chips.map((chip, idx) => <li key={idx}>{chip}</li>)
        )}
      </ul>
    </div>
  );
}

function SourceBadge({ source, compact = false }: { source: CompositionSource; compact?: boolean }) {
  const sizing = compact ? "max-w-full text-xs leading-4 tracking-normal" : "text-micro tracking-wider";
  if (source === "hybrid") {
    return (
      <span
        className={`rounded bg-bg-elevated px-1.5 py-0.5 uppercase text-text-muted ${sizing}`}
        title="Counts come from the build order; deaths are derived from the unit timeline. Most accurate when the v0.5+ agent has uploaded both."
      >
        build order + deaths
      </span>
    );
  }
  if (source === "build_order") {
    return (
      <span
        className={`rounded bg-bg-elevated px-1.5 py-0.5 uppercase text-warning ${sizing}`}
        title="Counts come from the build order. Per-tick deaths aren't tracked for this game — re-upload via your v0.5+ agent for death-aware accuracy."
      >
        build order
      </span>
    );
  }
  return null;
}

/**
 * The chip's icon. Prefer the saved game command-card icons, matching
 * the upgrades row. Units and buildings without a game icon keep their
 * Blender-rendered cutout, as do entries whose catalog art is incorrect.
 * Failed images end in a text label if no usable asset can load.
 *
 * Deliberately local to this file: the app-wide ``Icon`` is shared with
 * the randomizer, fingerprint card and race chips, so
 * swapping it there would be a far wider blast radius than the army
 * roster the change is actually for.
 */
function ChipIcon({
  name,
  kind,
  side,
  fallback,
  px = CHIP_ICON_PX,
  tile = false,
  fitOverview = false,
}: {
  name: string;
  kind: ChipKind;
  side: "me" | "opp";
  fallback: string;
  /** Rendered box size for the roster chip or the enlarged detail. */
  px?: number;
  /**
   * Roster tile sizing: a large icon on phones (sc2replaystats' icon
   * grid) and ``px`` from ``sm`` up. CSS classes size it, because an
   * inline size cannot change with the screen.
   */
  tile?: boolean;
  fitOverview?: boolean;
}) {
  const [failedUrls, setFailedUrls] = useState<string[]>([]);
  const tileSize = tile ? (fitOverview ? "h-6 w-6" : TILE_ICON_CLASS) : undefined;
  if (kind === "upgrade") {
    return (
      <Icon
        name={name}
        kind={kind}
        size={px}
        fallback={fallback}
        className={tileSize}
        decorative
      />
    );
  }
  const standIn = STAND_IN_MODELS[name];
  const sprite = canonicalSpriteName(name) ?? (standIn ? canonicalSpriteName(standIn) : null);
  // Resolve aliases before applying the audited artwork exceptions. A
  // stand-in keeps to the 3D model, never the other unit's flat icon.
  const useModelOnly = sprite !== null && (MODEL_ONLY_ICONS.has(sprite) || standIn !== undefined);
  // Tracker state names (e.g. SiegeTankSieged) share their base icon.
  const gameIcon = useModelOnly
    ? null
    : getIconPath(name, kind) ?? (sprite ? getIconPath(sprite, kind) : null);
  const spriteIcon = sprite ? spriteIconUrl(sprite, side === "me" ? "blue" : "red") : null;
  const url = [gameIcon, spriteIcon].find((src) => src && !failedUrls.includes(src));
  if (url) {
    // The bake framed structures with a wide transparent margin and
    // units edge-to-edge, so a Nexus drew about two thirds the pixels
    // of the Marine beside it. ``spriteIconScale`` scales the margin
    // away. It is a transform, NOT a width bump: the element keeps its
    // ``px`` layout box, so a denser roster does not reflow and only
    // the (transparent) frame edge spills out.
    // Game icons are already cropped; only fallback renders need this.
    const scale = url === spriteIcon ? spriteIconScale(sprite) : 1;
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={url}
        alt=""
        aria-hidden
        width={px}
        height={px}
        loading="lazy"
        decoding="async"
        onError={() => setFailedUrls((urls) => [...urls, url])}
        style={{
          width: tile ? undefined : px,
          height: tile ? undefined : px,
          transform: scale === 1 ? undefined : `scale(${scale})`,
        }}
        className={`shrink-0 object-contain ${tileSize ?? ""}`}
      />
    );
  }
  return (
    <span
      aria-hidden
      style={tile ? undefined : { height: px, lineHeight: `${px}px` }}
      className={`inline-flex items-center justify-center rounded bg-bg-elevated px-1 text-micro font-medium uppercase tracking-wide text-text-dim ${tileSize ?? ""}`}
    >
      {fallback}
    </span>
  );
}

/**
 * One roster chip. A BUTTON, not a span: the icon is 22 px and the name
 * lives only in the ``title``, which touch devices never show — so on a
 * phone the chip was an unidentifiable thumbnail. Tapping (or pressing
 * Enter / Space) opens the detail dialog, which names it.
 */
function UnitChip({
  ctx,
  name,
  kind,
  count,
  fallback,
  tone,
  source,
}: {
  ctx: ChipContext;
  name: string;
  kind: ChipKind;
  count: number;
  fallback: string;
  tone: "neutral" | "building" | "upgrade";
  /** Row provenance, repeated in the dialog. */
  source?: CompositionSource;
}) {
  const toneClass =
    tone === "building"
      ? "bg-bg-elevated/80 ring-1 ring-accent-cyan/30"
      : tone === "upgrade"
        ? "bg-bg-elevated/80 ring-1 ring-accent/30"
        : "bg-bg-elevated";
  const label = chipLabel(name, kind, count);
  // Upgrades show their level (1, 2 or 3) as the number, one chip per
  // upgrade line; a one-off research (Charge, Blink) has no level to show.
  const countText = kind === "upgrade" ? upgradeDisplayTier(name) : count;
  return (
    <button
      type="button"
      // Keep the count clear of the artwork, even in the two-column phone overview.
      className={`flex touch-manipulation flex-col items-center justify-center rounded-md ${toneClass} tabular-nums text-text transition-colors hover:bg-bg-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${ctx.fitOverview ? "h-11 w-full" : "h-14 w-11 sm:h-8 sm:w-auto sm:min-w-[52px] sm:flex-row sm:gap-1.5 sm:px-1.5"}`}
      title={label}
      aria-label={label}
      aria-haspopup="dialog"
      onClick={() =>
        ctx.onSelect({
          name,
          kind,
          count,
          side: ctx.side,
          playerName: ctx.playerName,
          playerRace: ctx.playerRace,
          time: ctx.time,
          source,
        })
      }
    >
      <ChipIcon name={name} kind={kind} side={ctx.side} fallback={fallback} tile fitOverview={ctx.fitOverview} />
      {countText != null ? (
        <span className={ctx.fitOverview ? "text-xs font-bold" : "text-caption font-semibold"}>
          {countText}
        </span>
      ) : null}
    </button>
  );
}

/** Strip-wide context every chip in a strip shares. */
interface ChipContext {
  fitOverview: boolean;
  side: "me" | "opp";
  playerName: string;
  playerRace: string;
  time: number;
  onSelect: (detail: ChipDetail) => void;
}

/**
 * Tap-to-enlarge dialog. Answers the two things a 22 px chip cannot:
 * WHAT it is and what its number means.
 *
 * Rendered once for the whole panel, from state the chip froze on tap.
 */
function ChipDetailDialog({
  detail,
  onClose,
  patchEra,
}: {
  detail: ChipDetail | null;
  onClose: () => void;
  patchEra?: PatchEra | null;
}) {
  if (!detail) return null;
  const { name, kind, count, side, playerName, playerRace, time } = detail;
  // Upgrades are not in the unit catalog and have no cost row.
  const cost = kind === "upgrade" ? null : getUnitCost(name, patchEra);
  const race = raceLabel(cost?.race ?? playerRace);
  const displayName = chipDisplayName(name, kind);
  const subtitle = [playerName, KIND_WORD[kind], race, formatGameClock(time)]
    .filter(Boolean)
    .join(" · ");
  const totalCost =
    cost && count > 1
      ? { m: cost.m * count, g: cost.g * count, s: cost.s * count }
      : null;
  const caveat = SOURCE_CAVEAT[detail.source ?? "timeline"];

  return (
    <Modal
      open
      onClose={onClose}
      title={displayName}
      description={subtitle}
      size="sm"
      mobileLayout="center"
    >
      <div className="flex flex-col items-center gap-4 sm:flex-row sm:items-start sm:gap-5">
        <div
          className={`flex h-40 w-40 shrink-0 items-center justify-center rounded-lg border ${
            side === "me" ? "border-player-you/40" : "border-player-opp/40"
          } bg-bg-elevated`}
        >
          <ChipIcon
            name={name}
            kind={kind}
            side={side}
            fallback={name.slice(0, 2)}
            px={CHIP_DETAIL_ICON_PX}
          />
        </div>
        <dl className="w-full min-w-0 space-y-2 text-caption">
          <DetailRow
            label={kind === "upgrade" ? "Status" : "Count"}
            value={chipCountLabel(name, kind, count)}
          />
          {cost ? (
            <DetailRow label="Cost each" value={costLine(cost.m, cost.g, cost.s)} />
          ) : null}
          {totalCost ? (
            <DetailRow
              label="Total"
              value={costLine(totalCost.m, totalCost.g, totalCost.s)}
            />
          ) : null}
          {caveat ? (
            <p className="pt-1 text-micro text-text-muted">{caveat}</p>
          ) : null}
        </dl>
      </div>
    </Modal>
  );
}

function DetailRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 border-b border-border/60 pb-1.5 last:border-0">
      <dt className="text-micro uppercase tracking-wider text-text-dim">
        {label}
      </dt>
      <dd className="tabular-nums text-text">{value}</dd>
    </div>
  );
}

const KIND_WORD: Record<ChipKind, string> = {
  unit: "Unit",
  building: "Structure",
  upgrade: "Upgrade",
};

/** Repeats the row's SourceBadge warning, which has no hover on touch. */
const SOURCE_CAVEAT: Record<CompositionSource, string> = {
  timeline: "",
  empty: "",
  hybrid:
    "Counted from the build order, with deaths taken from the unit timeline.",
  build_order:
    "Counted from the build order — per-tick deaths aren't tracked for this game, so losses may not be subtracted.",
};

/**
 * Chip name for humans: ``CyberneticsCore`` → ``Cybernetics Core``.
 * Tiered upgrades drop the level suffix, because the level is reported
 * separately rather than as part of the name.
 */
function chipDisplayName(name: string, kind: ChipKind): string {
  const base = kind === "upgrade" ? upgradeDisplayBase(name) : name;
  return humanizeBuildName(base) || base;
}

/**
 * What the number on the chip MEANS. For units and structures it is a
 * quantity; for a tiered upgrade ``countUpgradesAt`` reuses the slot to
 * carry the level, so "3" there means +3, not three of them.
 */
function chipCountLabel(name: string, kind: ChipKind, count: number): string {
  if (kind === "upgrade") {
    const tier = upgradeDisplayTier(name);
    return tier ? `Level ${tier}` : "Researched";
  }
  return `${formatNumber(count)} on the field`;
}

/** Chip tooltip / accessible name: "Roach — 23 on the field". */
function chipLabel(name: string, kind: ChipKind, count: number): string {
  return `${chipDisplayName(name, kind)} — ${chipCountLabel(name, kind, count)}`;
}

/** "75 minerals · 25 gas · 2 supply", dropping whatever is zero. */
function costLine(minerals: number, gas: number, supply: number): string {
  const parts: string[] = [];
  if (minerals > 0) parts.push(`${formatNumber(Math.round(minerals))} minerals`);
  if (gas > 0) parts.push(`${formatNumber(Math.round(gas))} gas`);
  // Zerglings and Banelings cost half supply, so a count multiple can
  // land on a half — round to one decimal rather than lying with an int.
  if (supply > 0) parts.push(`${Math.round(supply * 10) / 10} supply`);
  return parts.length > 0 ? parts.join(" · ") : "Free";
}

/** Race letter or full name → full name; "" for Random / unknown. */
function raceLabel(race: string): string {
  const initial = (race || "").charAt(0).toUpperCase();
  if (initial === "Z") return "Zerg";
  if (initial === "T") return "Terran";
  if (initial === "P") return "Protoss";
  return "";
}

function workerNameForRace(race: string): string {
  const r = (race || "").charAt(0).toUpperCase();
  if (r === "Z") return "Drone";
  if (r === "T") return "SCV";
  return "Probe";
}

/**
 * Read the alive unit composition out of a SeriesPoint, returning a
 * fresh empty object when the point is null. Returning an empty
 * object (rather than null) keeps the downstream renderers
 * branch-free.
 */
function pointComposition(
  point: SeriesPoint | null,
): Record<string, number> {
  if (!point || !point.units) return {};
  return point.units;
}
