"use client";

import { MapArtwork } from "@/components/maps/MapArtwork";
import { Icon } from "@/components/ui/Icon";
import { humanizeRuleEntity } from "@/lib/build-rule-entity";
import type {
  LiveGameEnvelope,
  LiveGameEnvelopeProfile,
  LiveGamePayload,
  PerGameScoutingEnvelope,
  ScoutingTechMilestone,
} from "../types";
import { Dim, RevealedTag, WidgetShell } from "../WidgetShell";
import { scoutingStartTriggerKey } from "../gameStartTrigger";
import { resolveLiveOpponent } from "../liveGameOpponentMmr";
import { ofLastGames, phaseLine } from "../scoutingCopy";
import { ScoutingRadarPanel } from "./ScoutingRadarPanel";
import { parseOpeningForecast, scoutingAliases } from "@/lib/openingForecast";

/**
 * Scouting Report card — visual rebuild matching the legacy SPA's
 * `scouting.html`. The card is the streamer's pre-game dossier on the
 * current opponent at match start and shows, in order:
 *
 *   1. Header: large opponent name + small W-L H2H record / win-rate.
 *   2. Familiar / Rival label (gold) — only when this is a repeat
 *      opponent (`rival` populated by the cloud).
 *   3. Replay-observed tendencies radar, with an explicit sample size.
 *   4. The stream-safe opponent note: only a note with "Show on stream"
 *      on (and no private tag) is ever sent to the overlay; it renders
 *      whether or not read-aloud is enabled for this opponent.
 *   5. "LAST GAMES" list — newest-first rows of (result-chip, length,
 *      map, YOU build, OPP build) for this matchup. Driven by the new
 *      cloud-derived `live.recentGames` field.
 *   6. Optional "YOUR BEST ANSWER", "CHEESE" and "GAMES USUALLY END"
 *      rows (kept compact for the bottom of the card so the LAST GAMES
 *      list dominates). The last one is the cloud's phase forecast
 *      (``opponentPhases``) in a single line: "Mid/Late game · Your army:
 *      Carrier, Tempest".
 *
 * Sized 600px wide on the bottom-center slot — matches the screenshot
 * the streamer uses on stream and leaves the top of the screen free for
 * the OBS scene's main UI.
 *
 * Three payload sources, in priority order:
 *
 *   1. ``live`` (post-game ``LiveGamePayload``) — full LAST GAMES list,
 *      best-answer, cheese probability, head-to-head. Authoritative
 *      whenever it's set.
 *   2. ``liveGame.streamerHistory`` (pre-game cloud-enriched) — same
 *      shape as the post-game payload, merged from the streamer's
 *      game history by ``OverlayLiveService.enrichEnvelope``. Lets
 *      the pre-game card render the SAME rich data (RIVAL tag, LAST
 *      GAMES, H2H, best-answer) that previously only landed
 *      post-game.
 *   3. ``liveGame`` without enrichment yet — a brief window between
 *      the agent's POST and the cloud's enrichment completing.
 *      Renders the thin pre-game placeholder so the panel reserves
 *      its slot without showing stale or blank content.
 */
export function ScoutingWidget({
  live,
  liveGame,
}: {
  live: LiveGamePayload | null;
  liveGame?: LiveGameEnvelope | null;
}) {
  // Loading snapshots can contain the previous roster, and reconnects
  // synthesize loading even for finished games. Wait for gameplay.
  if (!scoutingStartTriggerKey(live, liveGame ?? null)) return null;

  // Scouting is a PRE-GAME widget. Once the just-finished match's
  // post-game payload arrives (``live.result`` set), we suppress the
  // card entirely — the match-result / post-game / mmr-delta widgets
  // handle the just-finished match. Streamer feedback was that the
  // scouting card firing twice (once pre-game, once post-game)
  // pulled focus from the result widgets and felt redundant.
  //
  // Test fires (``live.isTest``) still render so the streamer can
  // preview the layout from Settings → Overlay → Test.
  const isRealPostGame = !!live && !!live.result && !live.isTest;
  if (isRealPostGame) {
    return null;
  }

  // Build the effective payload to render. Test fires pass through
  // ``live`` as the source; real pre-game flows use the cloud-
  // enriched ``liveGame.streamerHistory`` (same shape).
  const effective = chooseScoutingPayload(live, liveGame);
  if (!effective) {
    return <ScoutingPreGameCard liveGame={liveGame ?? null} />;
  }

  const wins = effective.headToHead?.wins ?? 0;
  const losses = effective.headToHead?.losses ?? 0;
  const totalH2H = wins + losses;
  const winRatePct =
    totalH2H > 0 ? Math.round((wins / totalH2H) * 100) : null;

  const rivalNote = formatRival(effective);
  const opponentNoteText = effective.opponentNotes?.text?.trim() || null;
  const recentGames = (effective.recentGames || []).slice(
    0,
    opponentNoteText ? 3 : 5,
  );
  const bestAnswer = effective.bestAnswer || null;
  const cheeseHigh =
    typeof effective.cheeseProbability === "number"
    && effective.cheeseProbability >= 0.4;
  const cheeseHistory = effective.cheeseHistory;
  const phases = effective.opponentPhases ? phaseLine(effective.opponentPhases) : null;
  const forecast = parseOpeningForecast(effective.openingForecast), aliases = scoutingAliases(effective.alsoPlaysAs);

  const hasAnyContent =
    Boolean(effective.oppName)
    || totalH2H > 0
    || recentGames.length > 0
    || bestAnswer != null
    || cheeseHigh
    || phases != null
    || rivalNote != null
    || opponentNoteText != null;
  if (!hasAnyContent) return null;

  return (
    <WidgetShell slot="bottom-center" accent="cyan" halo visible width={600}>
      {/* Header — large opponent name with the H2H record pinned right. */}
      <div
        style={{
          display: "flex",
          alignItems: "baseline",
          justifyContent: "space-between",
          gap: 16,
          marginBottom: 4,
        }}
      >
        <span
          style={{
            display: "inline-flex",
            alignItems: "baseline",
            gap: 10,
            minWidth: 0,
          }}
        >
          <span
            style={{
              fontSize: 36,
              fontWeight: 800,
              letterSpacing: "-0.02em",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              minWidth: 0,
            }}
          >
            {effective.oppName || "Unknown opponent"}
          </span>
          <RevealedTag name={effective.oppRevealedName} size={16} />
        </span>
        <span
          style={{
            fontSize: 14,
            opacity: 0.85,
            fontVariantNumeric: "tabular-nums",
            flexShrink: 0,
          }}
        >
          {!effective.playerCard && effective.oppRace ? `${formatRaceLong(effective.oppRace)} · ` : null}
          {!effective.playerCard && effective.oppMmr ? `${effective.oppMmr} MMR · ` : null}
          {totalH2H > 0
            ? `${wins}W-${losses}L${winRatePct !== null ? ` ${winRatePct}%` : ""}`
            : effective.headToHead ? "first meeting" : "Record unavailable"}
        </span>
      </div>

      {aliases.length ? <div style={{ fontSize: 13, opacity: .8, overflowWrap: "anywhere", marginTop: 6 }}>also: {aliases.slice(0, 3).join(", ")}{aliases.length > 3 ? ` +${aliases.length - 3} more` : ""}</div> : null}
      {forecast?.top[0] ? <div style={{ marginTop: 8, fontSize: 14, overflowWrap: "anywhere" }}><strong>Forecast: {forecast.top[0].name} · {Math.round(forecast.top[0].probability * 100)}%</strong><div style={{ opacity: .8, fontSize: 12 }}>{forecast.confidence} confidence · effective n={forecast.effectiveN.toFixed(1)} · {forecast.sampleSize} eligible observations</div></div> : null}
      {rivalNote ? (
        <div
          style={{
            fontSize: 22,
            fontWeight: 800,
            color: "#e6b450",
            letterSpacing: "0.02em",
            marginTop: 6,
            marginBottom: 10,
          }}
        >
          {rivalNote}
        </div>
      ) : null}

      <ScoutingRadarPanel payload={effective} />

      {opponentNoteText ? (
        <OpponentNotesCallout text={opponentNoteText} />
      ) : null}

      {recentGames.length > 0 ? (
        <div style={{ marginTop: rivalNote || opponentNoteText ? 0 : 10 }}>
          <div
            style={{
              fontSize: 12,
              fontWeight: 700,
              letterSpacing: 1.5,
              opacity: 0.55,
              marginBottom: 6,
            }}
          >
            LAST GAMES
          </div>
          <div
            style={{ display: "flex", flexDirection: "column", gap: 6 }}
          >
            {recentGames.map((g, i) => (
              <RecentGameRow key={`${g.date || ""}-${i}`} game={g} />
            ))}
          </div>
        </div>
      ) : null}

      {effective.last5GamesScouting?.[0] ? (
        <ScoutingTechTimeline game={effective.last5GamesScouting[0]} />
      ) : null}

      {bestAnswer ? (
        <FooterRow label="YOUR BEST ANSWER">
          <span
            style={{
              flex: 1,
              minWidth: 0,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {bestAnswer.build}
          </span>
          <span
            style={{
              fontVariantNumeric: "tabular-nums",
              fontWeight: 700,
              color: "#3ec07a",
              flexShrink: 0,
            }}
          >
            {Math.round((bestAnswer.winRate || 0) * 100)}%
          </span>
        </FooterRow>
      ) : null}

      {cheeseHigh ? (
        <FooterRow label="CHEESE">
          <span style={{ color: "#d16ba5", fontWeight: 700 }}>
            scout natural early —{" "}
            {Math.round((effective.cheeseProbability || 0) * 100)}% likely
          </span>
          {cheeseHistory && cheeseHistory.of > 0 ? (
            <Dim>
              <span style={{ whiteSpace: "nowrap" }}>
                {ofLastGames(cheeseHistory.samples, cheeseHistory.of)}
              </span>
            </Dim>
          ) : null}
        </FooterRow>
      ) : null}

      {phases ? (
        <FooterRow label="GAMES USUALLY END">
          <span
            data-testid="opponent-phase-line"
            style={{
              flex: 1,
              minWidth: 0,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {phases}
          </span>
        </FooterRow>
      ) : null}
    </WidgetShell>
  );
}

function ScoutingTechTimeline({ game }: { game: PerGameScoutingEnvelope }) {
  return (
    <section aria-label="Last game tech timeline" style={{ marginTop: 12 }}>
      <div style={{ fontSize: 11, fontWeight: 800, letterSpacing: 1.4, opacity: 0.65, marginBottom: 7 }}>
        LAST MEETING · TECH TIMELINE
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)", gap: 12 }}>
        <TechMilestoneSide label="YOU" build={game.myBuild} milestones={game.myTechMilestones} color="#3ec0c7" />
        <TechMilestoneSide label="OPP" build={game.oppStrategy || ""} milestones={game.oppTechMilestones} color="#e6b450" />
      </div>
    </section>
  );
}

function TechMilestoneSide({
  label,
  build,
  milestones,
  color,
}: {
  label: string;
  build: string;
  milestones?: ScoutingTechMilestone[];
  color: string;
}) {
  const rows = milestones || [];
  const visible = rows.length > 8 ? [...rows.slice(0, 5), ...rows.slice(-3)] : rows;
  return (
    <div aria-label={`${label} tech milestones`} style={{ minWidth: 0 }}>
      <BuildLine side={label} sideColor={color} build={build} />
      {rows.length === 0 ? (
        <div style={{ fontSize: 11, opacity: 0.5, marginTop: 7 }}>Tech timings unavailable</div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 4, marginTop: 7 }}>
          {visible.map((milestone, index) => (
            <div key={`${milestone.name}-${milestone.timeSec}-${index}`} style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
              <Icon name={milestone.name} kind={milestone.kind} size={22} decorative />
              <span style={{ color, fontSize: 11, fontWeight: 800, fontVariantNumeric: "tabular-nums", flexShrink: 0 }}>
                {Math.floor(milestone.timeSec / 60)}:{String(Math.floor(milestone.timeSec % 60)).padStart(2, "0")}
              </span>
              <span style={{ fontSize: 11, lineHeight: 1.15, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={humanizeRuleEntity(milestone.name)}>
                {humanizeRuleEntity(milestone.name)} <span style={{ opacity: 0.5 }}>{milestone.timing}</span>
              </span>
            </div>
          ))}
          {rows.length > visible.length ? (
            <span style={{ fontSize: 10, opacity: 0.5 }}>{rows.length - visible.length} intermediate steps omitted</span>
          ) : null}
        </div>
      )}
    </div>
  );
}

function OpponentNotesCallout({ text }: { text: string }) {
  return (
    <div
      data-testid="opponent-notes"
      style={{
        width: "100%",
        boxSizing: "border-box",
        marginTop: 0,
        marginBottom: 12,
        padding: "10px 12px 11px",
        border: "1px solid rgba(230,180,80,0.34)",
        borderLeft: "3px solid #e6b450",
        borderRadius: 8,
        background:
          "linear-gradient(135deg, rgba(230,180,80,0.13), rgba(92,200,255,0.055))",
        boxShadow: "inset 0 1px 0 rgba(255,255,255,0.04)",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 7,
          marginBottom: 5,
          color: "#e6b450",
          fontSize: 11,
          fontWeight: 800,
          letterSpacing: 1.35,
        }}
      >
        <span
          aria-hidden
          style={{
            width: 6,
            height: 6,
            borderRadius: "50%",
            background: "#e6b450",
            boxShadow: "0 0 8px rgba(230,180,80,0.7)",
            flexShrink: 0,
          }}
        />
        OPPONENT NOTES
      </div>
      <div
        style={{
          color: "rgba(246,248,255,0.94)",
          fontSize: 15,
          fontWeight: 500,
          lineHeight: 1.45,
          whiteSpace: "pre-wrap",
          overflowWrap: "anywhere",
        }}
      >
        {text}
      </div>
    </div>
  );
}

function RecentGameRow({
  game,
}: {
  game: NonNullable<LiveGamePayload["recentGames"]>[number];
}) {
  const isWin = game.result === "Win";
  const chipBg = isWin
    ? "#3ec07a"
    : game.result === "Loss"
      ? "#ff6b6b"
      : "rgba(255,255,255,0.18)";
  const chipFg = isWin ? "#06241B" : game.result === "Loss" ? "#2A0708" : "#e6e8ee";
  return (
    <div
      style={{
        background: "rgba(255,255,255,0.04)",
        boxShadow: "inset 0 0 0 1px rgba(255,255,255,0.06)",
        borderRadius: 6,
        padding: "6px 10px",
        display: "flex",
        flexDirection: "column",
        gap: 2,
        minWidth: 0,
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 10,
          fontSize: 13,
        }}
      >
        <span
          aria-label={game.result}
          style={{
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            minWidth: 22,
            padding: "1px 6px",
            borderRadius: 4,
            fontSize: 12,
            fontWeight: 800,
            background: chipBg,
            color: chipFg,
          }}
        >
          {game.result === "Win" ? "W" : game.result === "Loss" ? "L" : "T"}
        </span>
        <span
          style={{
            fontVariantNumeric: "tabular-nums",
            fontWeight: 700,
          }}
        >
          {game.lengthText || "—"}
        </span>
        {game.map ? (
          <span
            style={{
              marginLeft: "auto",
              display: "inline-flex",
              alignItems: "center",
              gap: 7,
              minWidth: 0,
              maxWidth: 250,
            }}
          >
            <MapArtwork mapName={game.map} size="xs" eager />
            <span
              style={{
                opacity: 0.75,
                fontSize: 12,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
                minWidth: 0,
              }}
            >
              {game.map}
            </span>
          </span>
        ) : null}
      </div>
      <BuildLine side="YOU" build={game.myBuild} sideColor="#3ec0c7" />
      <BuildLine side="OPP" build={game.oppBuild} sideColor="#e6b450" />
    </div>
  );
}

function BuildLine({
  side,
  sideColor,
  build,
}: {
  side: string;
  sideColor: string;
  build?: string;
}) {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "baseline",
        gap: 8,
        fontSize: 12.5,
        lineHeight: 1.35,
        minWidth: 0,
      }}
    >
      <span
        style={{
          flex: "0 0 28px",
          fontSize: 10,
          letterSpacing: 1.2,
          fontWeight: 800,
          color: sideColor,
          textTransform: "uppercase",
        }}
      >
        {side}
      </span>
      <span
        style={{
          flex: 1,
          minWidth: 0,
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
        }}
      >
        {build || "(unclassified)"}
      </span>
    </div>
  );
}

function FooterRow({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 10,
        marginTop: 8,
        fontSize: 13,
      }}
    >
      <Dim>
        <span style={{ minWidth: 130, display: "inline-block" }}>{label}</span>
      </Dim>
      <div
        style={{
          flex: 1,
          minWidth: 0,
          display: "flex",
          alignItems: "center",
          gap: 10,
        }}
      >
        {children}
      </div>
    </div>
  );
}

/**
 * Pick the highest-fidelity scouting payload available. Returns:
 *   - the post-game ``live`` payload when set (authoritative)
 *   - a synthesised payload from ``liveGame.streamerHistory`` when
 *     the cloud has enriched the envelope (renders the same rich
 *     card pre-game)
 *   - ``null`` when neither is available (caller falls through to the
 *     thin pre-game placeholder)
 *
 * The cloud-enriched ``streamerHistory`` already mirrors the
 * post-game payload's shape, so we just merge in the envelope's
 * opponent identity (which is the freshest signal — Pulse may have
 * resolved a more accurate display name) and pass it through the
 * same renderer.
 */
function chooseScoutingPayload(
  live: LiveGamePayload | null,
  liveGame: LiveGameEnvelope | null | undefined,
): LiveGamePayload | null {
  if (live) return live;
  if (!liveGame) return null;
  if (liveGame.phase === "idle" || liveGame.phase === "menu") return null;
  if (!liveGame.streamerHistory) return null;
  const { mmr, history } = resolveLiveOpponent(liveGame);
  // Envelope opponent identity overrides the cached history's name —
  // the agent's display name is the freshest signal during gameplay.
  const oppName = liveGame.opponent?.name?.trim() || history?.oppName;
  const oppRace = liveGame.opponent?.race?.trim() || history?.oppRace;
  // Reveal can arrive on either the agent envelope (rare) or the
  // cloud-enriched history (the usual source — it's stored on the
  // opponents row). Prefer the envelope's fresher value when present.
  const oppRevealedName =
    liveGame.opponent?.revealedName?.trim()
    || history?.oppRevealedName
    || null;
  return {
    ...history,
    oppName,
    oppRace,
    oppRevealedName,
    oppMmr: mmr ?? undefined,
  };
}

/**
 * Pre-game scouting card — fed by the desktop agent's
 * ``LiveGameEnvelope`` (Socket.io ``overlay:liveGame``). Carries less
 * data than the post-game card (no recent games, no best-answer; the
 * cloud's ``OverlayLiveService`` doesn't run pre-game) but enough that
 * the streamer's OBS scene shows the opponent's identity and Pulse
 * info when gameplay starts.
 *
 * Rendering rules:
 *   * Loading, ended, replay, or unidentified opponent → render nothing.
 *   * Envelope with name, no profile yet → name + race only.
 *   * Envelope with profile → name + race + MMR + league (when set).
 */
function ScoutingPreGameCard({
  liveGame,
}: {
  liveGame: LiveGameEnvelope | null;
}) {
  if (!liveGame) return null;
  if (liveGame.phase === "idle" || liveGame.phase === "menu") return null;
  const oppName = liveGame.opponent?.name || null;
  const oppRace = liveGame.opponent?.race || null;
  const { mmr, league, barcode } = resolveLiveOpponent(liveGame);
  const profile = barcode ? null : liveGame.opponent?.profile;

  const headlineRight =
    mmr !== null
      ? `${mmr} MMR${league ? ` · ${league}` : ""}`
      : barcode || profile || liveGame.opponent?.toonHandle
        ? "Profile lookup unavailable"
        : "Looking up opponent…";

  return (
    <WidgetShell slot="bottom-center" accent="cyan" halo visible width={600}>
      <div
        style={{
          display: "flex",
          alignItems: "baseline",
          justifyContent: "space-between",
          gap: 16,
          marginBottom: 4,
        }}
      >
        <span
          style={{
            fontSize: 36,
            fontWeight: 800,
            letterSpacing: "-0.02em",
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            minWidth: 0,
          }}
        >
          {oppName || "Opponent loading…"}
        </span>
        <span
          style={{
            fontSize: 14,
            opacity: 0.85,
            fontVariantNumeric: "tabular-nums",
            flexShrink: 0,
          }}
        >
          {headlineRight}
        </span>
      </div>
      <div
        style={{
          fontSize: 13,
          opacity: 0.7,
          marginTop: 4,
        }}
      >
        <Dim>
          {liveGame.phase === "match_ended"
            ? "match over — replay parsing"
            : oppRace
              ? `live · ${formatRaceLong(oppRace)}`
              : "live"}
        </Dim>
      </div>
      {showBestGuessHint(profile) ? (
        <div style={{ marginTop: 6, fontSize: 12, opacity: 0.55 }}>
          best guess
          {meaningfulAlternatives(profile).length > 0
            ? ` — also: ${meaningfulAlternatives(profile)
                .slice(0, 3)
                .join(", ")}`
            : null}
        </div>
      ) : null}
    </WidgetShell>
  );
}

/**
 * Strip placeholder entries (empty strings, `?`, `? (?)`) the agent's
 * Pulse stub surfaces when a name search returned nothing useful.
 * Live tests with a casual ladder opponent yielded
 * `alternatives: ["? (?)", "? (?)"]` which rendered as ugly noise on
 * the scouting card; filtering keeps the card honest about "no
 * disambiguation available" without showing literal question marks.
 */
function meaningfulAlternatives(
  profile: LiveGameEnvelopeProfile | null | undefined,
): string[] {
  if (!profile || !Array.isArray(profile.alternatives)) return [];
  return profile.alternatives
    .map((s) => (typeof s === "string" ? s.trim() : ""))
    .filter((s) => {
      if (!s) return false;
      if (s === "?") return false;
      // Drop the agent's empty "? (?)" placeholder shape — that's a
      // stub the bridge emits when Pulse returned no candidates with
      // resolvable identity, not a real disambiguation hint.
      if (/^\?\s*\(\s*\??\s*\)$/.test(s)) return false;
      return true;
    });
}

/**
 * The "best guess" hint only adds value when (a) the bridge actually
 * has lower-than-1 confidence in its primary pick, AND (b) there are
 * meaningful alternatives the streamer could compare against. A
 * confidence-only signal with no real alternatives is just noise.
 */
function showBestGuessHint(
  profile: LiveGameEnvelopeProfile | null | undefined,
): boolean {
  if (!profile) return false;
  if (profile.confidence === undefined || profile.confidence <= 0 || profile.confidence >= 1) return false;
  return meaningfulAlternatives(profile).length > 0;
}

function formatRaceLong(race: string): string {
  const r = race.trim().toLowerCase();
  if (r === "terran") return "Terran";
  if (r === "zerg") return "Zerg";
  if (r === "protoss") return "Protoss";
  if (r === "random") return "Random";
  return race;
}

function formatRival(live: LiveGamePayload): string | null {
  if (!live.rival) return null;
  const wins = live.rival.headToHead?.wins ?? 0;
  const losses = live.rival.headToHead?.losses ?? 0;
  const total = wins + losses;
  // Pre-screenshot: SPA showed "FAMILIAR - Last: <result>". We don't
  // carry per-rival "lastResult" through the cloud payload, so fall
  // back to the most recent result in `recentGames` when one exists.
  const lastFromRecent =
    live.recentGames && live.recentGames[0] ? live.recentGames[0].result : null;
  const tier = total >= 6 ? "RIVAL" : "FAMILIAR";
  if (lastFromRecent) return `${tier} - Last: ${lastFromRecent === "Win" ? "Victory" : lastFromRecent === "Loss" ? "Defeat" : "Tie"}`;
  return total > 0 ? tier : null;
}
