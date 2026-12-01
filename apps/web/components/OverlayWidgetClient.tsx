"use client";
import dynamic from "next/dynamic";
import { useOverlaySeriesState } from "@/components/overlay/useOverlaySeriesState";
const LazySeriesWidget = dynamic(() => import("@/components/overlay/widgets/SeriesWidget").then(module => module.SeriesWidget), { ssr: false });

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type RefObject,
} from "react";
import { OverlayLocalPreviewFrame, localPreviewRandomizer } from "@/components/overlay/OverlayLocalPreviewFrame";
import { OverlayPreviewContext } from "@/lib/overlayPreviewContext";
import { useGameWidgetsPaused, isGameWidget } from "@/components/overlay/useGameWidgetsPaused";
import type { ChatAppearance } from "@/lib/multichat/appearance";
import { newerSession } from "@/lib/multichat/sessionSnapshot";
import { useOverlayTestLayer, type TestClear } from "@/components/overlay/useOverlayTestLayer";
import type { Socket } from "socket.io-client";
import type {
  LiveGameEnvelope,
  LiveGamePayload,
  RandomizerIntentGate,
  RandomizerSpinEvent,
} from "@/components/overlay/types";
import {
  extendStartWindow,
  payloadTargetsWidget,
  resolveWidgetDurationMs,
  type WidgetId,
} from "@/components/overlay/widgetLifecycle";
import type { RandomizerWindowAnchor } from "@/components/overlay/buildIntentGate";
import {
  useOverlayBuildIntents,
  useRandomizerCheckin,
} from "@/components/overlay/useRandomizerCheckin";
import {
  useVoiceReadout,
  type VoicePrefs,
} from "@/components/overlay/useVoiceReadout";
import { useClearStalePostGameOnGameKeyChange } from "@/components/overlay/useClearStalePostGameOnGameKeyChange";
import { useRandomizerTriggerKey, useScoutingStartTriggerKey } from "@/components/overlay/gameStartTrigger";
import { hasLiveIntel, isLiveIntelWidget, liveIntelPayload } from "@/components/overlay/liveIntelPayload";
import {
  mergeLiveGameStreamerHistory,
  type StickyStreamerHistory,
} from "@/components/overlay/mergeLiveGameStreamerHistory";
import {
  attachOverlayResilience,
  createOverlaySocket,
  hasActiveOverlayGame,
  type OverlayConnectionStatus,
} from "@/components/overlay/overlayResilience";
import { OverlayCheckBadge } from "@/components/overlay/OverlayCheckBadge";
import { OverlaySetupCard } from "@/components/overlay/OverlaySetupCard";
import { ReconnectDot } from "@/components/overlay/ReconnectDot";
import { VoiceGestureBanner } from "@/components/overlay/VoiceGestureBanner";
import { useScoutingVoiceClaim } from "@/components/overlay/useScoutingVoiceClaim";
import {
  OpponentWidget,
  MatchResultWidget,
  PostGameWidget,
  MmrDeltaWidget,
  StreakWidget,
  CheeseWidget,
  RematchWidget,
  RivalWidget,
  RankWidget,
  MetaWidget,
  TopBuildsWidget,
  FavOpeningWidget,
  BestAnswerWidget,
  ScoutingWidget,
  SessionWidget,
  RandomizerWidget,
  GhostBuildWidget,
  MultiChatWidget,
  ChatHighlightWidget,
  ChatPollWidget,
  ChatAlertsWidget,
  StreamGoalsWidget,
  ChatOracleWidget,
  ClipFlagWidget,
  LowerThirdWidget,
  StatsTickerWidget,
  CountdownTimerWidget,
  BuildProfileWidget,
  SessionRecapWidget,
  StreamSceneWidget,
  SupporterWallWidget,
  type SessionSummary,
} from "@/components/overlay/widgets/PrePostFlow";
import type { RandomizerConfig } from "@/lib/randomizer/types";
import { sanitizeRandomizerConfig } from "@/lib/randomizer/config";
import { useRevealAudioUnlock } from "@/components/randomizer/reveals/revealSound";
import { decodeOverlayTheme, themeToCssVars } from "@/lib/overlayTheme";
import { useOverlayProfile, type OverlayProfileConfig } from "@/lib/useOverlayProfile";
import type { OverlayProfile } from "@/lib/overlayProfile";
import {
  decodeGhostBuildConfig,
  decodeGhostTarget,
  readGhostBuildParamFromHash,
  type GhostBuildConfig,
} from "@/lib/ghostBuild";
import { normalizeGhostSnapshot } from "@/lib/ghostSyncModel";

/**
 * Per-widget Browser Source.
 *
 * Architecture mirrors the offline app: one URL per widget, transparent
 * background, sized for the widget's content. The streamer drops each
 * URL they care about into OBS as a separate Browser Source and
 * positions it independently.
 *
 * Each widget connects its own Socket.io subscription to the overlay
 * room. That's a few extra sockets per stream, but each is a long-lived
 * websocket pushing tiny JSON — cheap. Sharing a single socket would
 * require an in-process bus only OBS can't help us with: every Browser
 * Source is a separate Chromium instance.
 *
 * Visibility lifecycle is driven by `widgetLifecycle.ts`:
 *
 *  - Most widgets auto-hide after their natural per-widget duration
 *    (15s for match-result, 22s for scouting, etc.) so the streamer's
 *    scene clears between games.
 *  - `session` and `topbuilds` are persistent HUDs in production.
 *  - Test fires (`isTest: true` on the payload) cap every widget at
 *    `TEST_DURATION_MS` so the persistent panels don't sit on the
 *    scene forever after a Test click.
 */
export function OverlayWidgetClient(props: Parameters<typeof ConnectedOverlayWidgetClient>[0] & { demo?: LiveGamePayload }) {
  if (props.demo) return <LocalWidgetPreview {...props} sample={props.demo} />;
  return <ConnectedOverlayWidgetClient key={`${props.token}:${props.widget}`} {...props} />;
}

function LocalWidgetPreview({ token, widget, themeParam, ghostParam, sample }: Parameters<typeof ConnectedOverlayWidgetClient>[0] & { sample: LiveGamePayload }) {
  const randomizer = useMemo(localPreviewRandomizer, []);
  const theme = useMemo(() => themeToCssVars(decodeOverlayTheme(themeParam || null)), [themeParam]);
  return <div className="overlay-widget-frame" style={{ position: "relative", minHeight: "100vh", ...theme }}>
    <style>{`.overlay-widget-frame .widget-shell { top: 0 !important; left: 0 !important; right: auto !important; bottom: auto !important; transform: none !important; }`}</style>
    <OverlayLocalPreviewFrame sample={sample}>{(live) => <WidgetRenderer widget={widget as WidgetId} token={token} live={live} liveGame={null}
      session={live.session as SessionSummary || null} randomizer={randomizer} randomizerIntent={null} onRandomizerSpin={() => {}} visible
      ghostParam={ghostParam || null} studioEvent={null} engagementEvent={null} voicePrefs={null} />}</OverlayLocalPreviewFrame>
  </div>;
}

function ConnectedOverlayWidgetClient({
  token,
  widget,
  themeParam = null,
  ghostParam = null,
}: {
  token: string;
  widget: string;
  /**
   * Raw ``?theme=`` search param forwarded by the server page. Decoded
   * once (strict validation — hostile/malformed values fall back to the
   * stock look) and applied as ``--ov-*`` CSS custom properties on the
   * widget frame, where WidgetShell picks them up.
   */
  themeParam?: string | null;
  /**
   * Raw legacy ``?ghost=`` search param forwarded by the server page.
   * New v2 loadouts are read from ``#ghost=`` in this client so their
   * potentially large payload is never sent to the server. Both paths are
   * strict-validated; malformed values behave exactly like "not armed".
   */
  ghostParam?: string | null;
}) {
  const [live, setLive] = useState<LiveGamePayload | null>(null);
  const [chatAppearance, setChatAppearance] = useState<ChatAppearance>();
  const { themeVars, optionsRef, receiveProfile } = useOverlayProfile(token, themeParam);
  const testLayer = useOverlayTestLayer(token, optionsRef);
  const [liveGame, setLiveGame] = useState<LiveGameEnvelope | null>(null);
  const [session, setSession] = useState<SessionSummary | null>(null);
  const { series, receiveSeries } = useOverlaySeriesState(token);
  const receiveSession = useCallback((next: SessionSummary | null) => setSession(current => next ? newerSession(current, next) : null), []);
  const [enabled, setEnabled] = useState<boolean>(true);
  const [widgetConfig, setWidgetConfig] = useState<{ token: string; widget: string; enabled: boolean } | null>(null);
  const applyWidgetEnabled = useCallback((on: boolean) => {
    setEnabled(on);
    setWidgetConfig({ token, widget, enabled: on });
  }, [token, widget]);
  const [visible, setVisible] = useState<boolean>(false);
  const [voicePrefs, setVoicePrefs] = useState<VoicePrefs | null>(null);
  const [randomizer, setRandomizer] = useState<RandomizerConfig | null>(null);
  const [ghostSnapshot, setGhostSnapshot] = useState<{ token: string; config: GhostBuildConfig } | null>(null);
  const ghostConfig = ghostSnapshot?.token === token ? ghostSnapshot.config : undefined;
  const receiveGhost = useCallback((input: unknown) => {
    const config = normalizeGhostSnapshot(input);
    if (config) setGhostSnapshot(previous => previous?.token === token && (previous.config.revision ?? 0) > (config.revision ?? 0) ? previous : { token, config });
  }, [token]);
  // Latest raw ``overlay:multichat`` studio payload — validated by the
  // studio widgets themselves (useStudioState re-sanitizes it).
  const { gameWidgetsPaused, receivePause, resetPause } = useGameWidgetsPaused(token);
  const [studioEventSnapshot, setStudioEventSnapshot] = useState<{ token: string; payload: unknown } | null>(null);
  const studioEvent = studioEventSnapshot?.token === token ? studioEventSnapshot.payload : null;
  const setStudioEvent = useCallback((payload: unknown) => {
    receivePause(payload);
    setStudioEventSnapshot({ token, payload });
  }, [token, receivePause]);
  // Latest raw ``overlay:engagement`` payload — re-sanitized by the
  // engagement widgets themselves (useEngagementState).
  const [engagementEvent, setEngagementEvent] = useState<unknown>(null);
  const momentSourceRef = useRef({ token, widget });
  if (momentSourceRef.current.token !== token || momentSourceRef.current.widget !== widget) momentSourceRef.current = { token, widget };
  const momentSource = momentSourceRef.current;
  const [momentSnapshot, setMomentSnapshot] = useState<{ source: typeof momentSource; payloads: unknown[] } | null>(null);
  const momentEvent = momentSnapshot?.source === momentSource ? momentSnapshot.payloads : null;
  const receiveMoment = useCallback((payload: unknown) => {
    if (momentSourceRef.current !== momentSource) return;
    // Functional updates preserve a same-turn burst from one ingested replay.
    setMomentSnapshot(current => payload === null ? null : { source: momentSource, payloads: [...(current?.source === momentSource ? current.payloads : []), payload].slice(-18) });
  }, [momentSource]);
  const [fragmentGhostParam, setFragmentGhostParam] = useState<string | null>(
    null,
  );
  const [connectionStatus, setConnectionStatus] =
    useState<OverlayConnectionStatus>("connecting");
  // Build check-in state only matters to the randomizer source.
  const [buildIntents, onBuildIntent] = useOverlayBuildIntents(token);

  const { socketRef, rewardSocket } = useOverlayWidgetSocket(
    token,
    widget,
    setLive,
    setLiveGame,
    receiveSession,
    applyWidgetEnabled,
    setVoicePrefs,
    setRandomizer,
    receiveGhost,
    setStudioEvent,
    setEngagementEvent,
    setConnectionStatus,
    testLayer.receiveLive,
    testLayer.receiveSession,
    testLayer.clear,
    widget === "randomizer" ? onBuildIntent : null,
    receiveProfile,
    resetPause,
    receiveMoment,
    receiveSeries,
  );
  useClearStalePostGameOnGameKeyChange(liveGame, live, setLive);
  const showingTest = testLayer.targets(widget as WidgetId);
  const shownLive = showingTest ? testLayer.live : live;
  const shownGame = showingTest ? null : liveGame;
  const randomizerCheckin = useRandomizerCheckin(socketRef, live, liveGame, buildIntents);
  useWidgetVisibility(
    widget as WidgetId,
    live,
    liveGame,
    session,
    setVisible,
    randomizerCheckin.windowAnchor,
    optionsRef,
  );
  // Pre-warm the reveal AudioContext the moment the randomizer source
  // loads — well before a Test fire — so the streamer's first Test isn't
  // silent on a cold page (see useRevealAudioUnlock).
  useRevealAudioUnlock(widget === "randomizer");

  // URL fragments never reach Next/Vercel, so v2 Ghost loadouts must be read
  // after hydration. Keep listening for hash changes so replacing a Browser
  // Source URL in-place updates the coach without a server navigation.
  useEffect(() => {
    if (widget !== "ghost-build") return;
    const refresh = () => {
      setFragmentGhostParam(readGhostBuildParamFromHash(window.location.hash));
    };
    refresh();
    window.addEventListener("hashchange", refresh);
    return () => window.removeEventListener("hashchange", refresh);
  }, [widget]);

  // A valid v2 fragment wins when both forms exist. Falling back to the
  // server-forwarded query value keeps every previously copied ?ghost= URL
  // working, including legacy single-build links that show migration guidance.
  const effectiveGhostParam =
    widget === "ghost-build" ? fragmentGhostParam ?? ghostParam : ghostParam;

  // Ghost Build is a URL-armed persistent HUD: a valid Ghost URL value
  // IS the opt-in, so it bypasses two gates the other widgets
  // sit behind —
  //   * the payload-driven visibility timer (it must render its idle
  //     "armed" card between games, when no payload exists at all);
  //   * the server's enabledWidgets list (the cloud's widget registry
  //     predates this widget and, by design, needed zero server
  //     changes to ship it).
  // Without a valid target the widget follows the normal machinery
  // (a Test fire shows its placement hint for the standard window).
  const ghostArmed = useMemo(
    () =>
      widget === "ghost-build"
      && (
        (ghostConfig !== undefined ? Object.keys(ghostConfig.slots).length > 0 : decodeGhostBuildConfig(effectiveGhostParam) !== null
        || decodeGhostTarget(effectiveGhostParam) !== null
        )
      ),
    [widget, effectiveGhostParam, ghostConfig],
  );
  const effectiveEnabled = widget === "ghost-build" ? true
    : widget === "build-profile"
      ? widgetConfig?.token === token && widgetConfig.widget === widget && widgetConfig.enabled
      : enabled;

  // Multichat and the Stream Studio widgets are persistent, fully
  // self-driven HUDs: multichat opens its own chat connections
  // (Twitch IRC / Kick Pusher / cloud relays), and the studio widgets
  // gate themselves on the ``overlay:multichat`` studio state — none
  // consume game payloads, so the payload-driven visibility timer
  // must not gate them. The server's enabledWidgets toggle still
  // applies via ``effectiveEnabled``.
  const alwaysVisible = SELF_DRIVEN_WIDGETS.has(widget as WidgetId);

  // Voice readout is only run from the scouting widget when each
  // widget is its own Browser Source — otherwise every Source would
  // race to speak the same payload and the streamer would hear the
  // line two or three times. The all-in-one overlay (OverlayClient)
  // owns voice for that mode. Mirrors the legacy
  // `voice-readout.js` which was only included from scouting.html.
  const pausedHere = gameWidgetsPaused && isGameWidget(widget);
  const enableVoiceHere = widget === "scouting" && !pausedHere;
  const claimScoutingVoice = useScoutingVoiceClaim(socketRef);
  const voice = useVoiceReadout(
    enableVoiceHere ? shownLive : null,
    enableVoiceHere ? voicePrefs : null,
    // Pass the agent's pre-game envelope as a secondary trigger so the
    // scouting readout waits for confirmed gameplay and opponent identity —
    // before the post-game replay-derived ``LiveGamePayload`` would
    // have been able to fire it minutes later.
    enableVoiceHere ? liveGame : null,
    claimScoutingVoice,
  );

  // Hiding the randomizer must retain its consumed match identities and
  // running sequence through a brief loading/menu/reconnect transition.
  const retainRandomizer = widget === "randomizer";
  if ((connectionStatus === "invalid" || connectionStatus === "replaced")) return <><OverlaySetupCard reason={connectionStatus === "replaced" ? "replaced" : "invalid-token"} /><OverlayCheckBadge status={connectionStatus} /></>;
  if (pausedHere && !retainRandomizer || !effectiveEnabled || (!showingTest && !visible && !ghostArmed && !alwaysVisible && !retainRandomizer)) {
    return (
      <>
        <div style={{ background: "transparent" }} />
        <OverlayCheckBadge status={connectionStatus} live={hasActiveOverlayGame(liveGame)} />
        {connectionStatus === "reconnecting" ? <ReconnectDot /> : null}
        {voice.needsGesture ? (
          <VoiceGestureBanner onClick={voice.onUserGesture} />
        ) : null}
      </>
    );
  }

  // In solo mode, override the WidgetShell's slot positioning so the
  // widget hugs the top-left of its Browser Source frame. The streamer
  // positions the whole frame in OBS — they don't want our slot offsets
  // shifting it down 40px or centring it inside an invisible frame.
  return (
    <div
      style={
        {
          position: "relative",
          minHeight: "100vh",
          width: "100%",
          background: "transparent",
          display: pausedHere || retainRandomizer && !visible && !showingTest ? "none" : undefined,
          ...themeVars,
        } as CSSProperties
      }
      className="overlay-widget-frame"
    >
      <style>{`
        .overlay-widget-frame .widget-shell {
          top: 0 !important;
          left: 0 !important;
          right: auto !important;
          bottom: auto !important;
          transform: none !important;
        }
      `}</style>
      <OverlayCheckBadge status={connectionStatus} live={hasActiveOverlayGame(liveGame)} />
      <div data-overlay-layer="real" style={{ display: showingTest ? "none" : undefined }}>
      <WidgetRenderer
        widget={widget as WidgetId}
        token={token}
        live={live}
        liveGame={liveGame}
        session={session}
        randomizer={randomizer}
        randomizerIntent={randomizerCheckin.intent}
        onRandomizerSpin={randomizerCheckin.onSpin}
        visible={visible && !pausedHere}
        rewardSocket={showingTest ? undefined : rewardSocket}
        ghostParam={effectiveGhostParam}
        ghostConfig={ghostConfig}
        studioEvent={studioEvent}
        engagementEvent={engagementEvent}
        series={series}
        momentEvent={momentEvent}
        voicePrefs={voicePrefs}
        onChatAppearance={setChatAppearance}
      />
      </div>
      {showingTest ? <OverlayPreviewContext.Provider value={true}><div data-overlay-layer="test" className="absolute inset-0 z-10">
      <WidgetRenderer
        widget={widget as WidgetId}
        token={token}
        live={shownLive}
        liveGame={shownGame}
        session={widget === "session" ? testLayer.session : session}
        randomizer={randomizer}
        randomizerIntent={null}
        onRandomizerSpin={() => {}}
        visible={true}
        ghostParam={effectiveGhostParam}
        ghostConfig={ghostConfig}
        studioEvent={studioEvent}
        engagementEvent={engagementEvent}
        series={series}
        momentEvent={momentEvent}
        voicePrefs={voicePrefs}
        previewChatAppearance={chatAppearance}
      />
      </div></OverlayPreviewContext.Provider> : null}
      {/* Only mounted while widget content is on screen (this branch)
          — a transparent between-games scene stays fully transparent
          even when the socket is down. */}
      {widget !== "build-profile" && connectionStatus === "reconnecting" ? <ReconnectDot /> : null}
      {voice.needsGesture ? (
        <VoiceGestureBanner onClick={voice.onUserGesture} />
      ) : null}
    </div>
  );
}

/**
 * Widgets that bypass the payload-driven visibility timer entirely —
 * they render transparent on their own when there's nothing to show.
 */
const SELF_DRIVEN_WIDGETS: ReadonlySet<WidgetId> = new Set<WidgetId>([
  "multichat",
  "chat-highlight",
  "chat-poll",
  "chat-alerts",
  "stream-goals",
  "session-recap",
  "stream-scene",
  "chat-oracle",
  "supporter-wall",
  "clip-flag",
  "stats-ticker",
  "countdown-timer",
  "build-profile",
  "series",
]);

export function WidgetRenderer({
  widget,
  token,
  live,
  liveGame,
  session,
  randomizer,
  randomizerIntent,
  onRandomizerSpin,
  visible,
  ghostParam,
  ghostConfig,
  studioEvent,
  engagementEvent,
  momentEvent,
  voicePrefs,
  rewardSocket,
  series,
  onChatAppearance,
  previewChatAppearance,
}: {
  widget: WidgetId;
  token: string;
  live: LiveGamePayload | null;
  liveGame: LiveGameEnvelope | null;
  session: SessionSummary | null;
  randomizer: RandomizerConfig | null;
  randomizerIntent: RandomizerIntentGate | null;
  onRandomizerSpin: (spin: RandomizerSpinEvent) => void;
  visible: boolean;
  ghostParam: string | null;
  ghostConfig?: GhostBuildConfig;
  studioEvent: unknown;
  engagementEvent: unknown;
  momentEvent?: unknown;
  rewardSocket?: Socket | null;
  /** Socket-delivered voice prefs, so spoken widgets use the streamer's
   *  chosen voice instead of the engine default (Microsoft David on
   *  Windows). */
  voicePrefs: VoicePrefs | null;
  series?: unknown;
  onChatAppearance?: (appearance: ChatAppearance) => void;
  previewChatAppearance?: ChatAppearance;
}) {
  const intel = liveIntelPayload(live, liveGame);
  switch (widget) {
    case "opponent":
      // Opponent widget is the primary surface for the agent's pre-game
      // envelope — render it from ``liveGame`` when no post-game data
      // has landed yet, so the streamer's OBS scene shows the opponent
      // identity from the loading screen onward instead of staying blank
      // until the replay parses ~30 s after the match ends.
      return <OpponentWidget live={live} liveGame={liveGame} />;
    case "match-result":
      return <MatchResultWidget live={live} />;
    case "post-game":
      return <PostGameWidget live={live} />;
    case "mmr-delta":
      return <MmrDeltaWidget live={live} />;
    case "streak":
      return <StreakWidget live={intel} />;
    case "cheese":
      return <CheeseWidget live={intel} />;
    case "rematch":
      return <RematchWidget live={intel} />;
    case "rival":
      return <RivalWidget live={intel} />;
    case "rank":
      return <RankWidget live={live} />;
    case "meta":
      return <MetaWidget live={intel} />;
    case "topbuilds":
      return <TopBuildsWidget live={intel} />;
    case "fav-opening":
      return <FavOpeningWidget live={intel} />;
    case "best-answer":
      return <BestAnswerWidget live={intel} />;
    case "scouting":
      // Scouting widget — same priority rule as opponent: post-game
      // payload is authoritative, fall back to the agent's envelope.
      return <ScoutingWidget live={live} liveGame={liveGame} />;
    case "session":
      return <SessionWidget live={live} session={session} />;
    case "randomizer":
      return (
        <RandomizerWidget
          live={live}
          liveGame={liveGame}
          config={randomizer}
          visible={visible}
          intent={randomizerIntent}
          onSpin={onRandomizerSpin}
        />
      );
    case "ghost-build":
      // Practice coach — the target build rides in this Browser
      // Source's own validated Ghost URL value, not in any payload.
      return (
        <GhostBuildWidget
          live={live}
          liveGame={liveGame}
          ghostParam={ghostParam}
          socketConfig={ghostConfig}
          voicePrefs={voicePrefs}
        />
      );
    case "multichat":
      // Unified Twitch/Kick/YouTube/TikTok chat — self-driven; the
      // token is its auth for the cloud chat relays. ``live`` is read
      // only for the Settings Test-fire flag.
      return (
        <MultiChatWidget
          token={token}
          live={live}
          session={session}
          studioEvent={studioEvent}
          rewardSocket={rewardSocket}
          onChatAppearance={onChatAppearance}
          previewChatAppearance={previewChatAppearance}
        />
      );
    case "chat-highlight":
      // Stream Studio family — all gated on the studio state pushed
      // as ``overlay:multichat`` (and fetched at boot); each renders
      // transparent until the Stream Dock gives it content. ``live``
      // is read only for the Settings Test-fire flag.
      return (
        <ChatHighlightWidget token={token} studioEvent={studioEvent} live={live} />
      );
    case "chat-poll":
      return <ChatPollWidget token={token} studioEvent={studioEvent} live={live} />;
    case "chat-alerts":
      return (
        <ChatAlertsWidget token={token} studioEvent={studioEvent} live={live} momentEvent={momentEvent} />
      );
    case "stream-goals":
      return (
        <StreamGoalsWidget token={token} studioEvent={studioEvent} live={live} />
      );
    case "session-recap":
      return (
        <SessionRecapWidget
          token={token}
          studioEvent={studioEvent}
          session={session}
          live={live}
        />
      );
    case "stream-scene":
      // Full-screen BRB / Starting Soon scene — driven entirely by
      // the Stream Dock's Scenes panel via the studio state.
      return (
        <StreamSceneWidget token={token} studioEvent={studioEvent} live={live} />
      );
    case "chat-oracle":
      // Engagement family — gated on the ``overlay:engagement``
      // stream (and the boot summary); ``live`` is Test-fire only.
      return (
        <ChatOracleWidget token={token} engagementEvent={engagementEvent} live={live} />
      );
    case "supporter-wall":
      return (
        <SupporterWallWidget token={token} engagementEvent={engagementEvent} live={live} />
      );
    case "clip-flag":
      return (
        <ClipFlagWidget token={token} engagementEvent={engagementEvent} live={live} />
      );
    case "lower-third":
      // Broadcast-style post-game bar — payload-driven, standard
      // visibility timer slides it away between games.
      return <LowerThirdWidget live={live} />;
    case "build-profile":
      return <BuildProfileWidget token={token} studioEvent={studioEvent} />;
    case "series":
      return <LazySeriesWidget rawSeries={series} preview={live?.isTest === true} visible={visible} />;
    case "countdown-timer":
      // Standalone dock-set countdown — studio-driven, show anytime.
      return (
        <CountdownTimerWidget token={token} studioEvent={studioEvent} live={live} />
      );
    case "stats-ticker":
      // Persistent scrolling bottom line — self-driven, composes
      // session/result/goals/engagement/opponent-intel/career-facts
      // into an endless marquee. ``liveGame`` powers the in-game
      // opponent segments (H2H, cheese watch, scouted opener).
      return (
        <StatsTickerWidget
          token={token}
          studioEvent={studioEvent}
          engagementEvent={engagementEvent}
          live={live}
          liveGame={liveGame}
          session={session}
        />
      );
    default:
      return null;
  }
}

/**
 * Subscribe to the overlay socket scoped to one widget id. The
 * configured-widgets event is filtered down to a single boolean so
 * the caller can short-circuit rendering when the streamer disables
 * this specific panel. Returns the live socket so the randomizer can
 * report its roll on it.
 */
function useOverlayWidgetSocket(
  token: string,
  widget: string,
  setLive: (msg: LiveGamePayload | null) => void,
  setLiveGame: (msg: LiveGameEnvelope | null) => void,
  setSession: (msg: SessionSummary | null) => void,
  setEnabled: (on: boolean) => void,
  setVoicePrefs: (prefs: VoicePrefs | null) => void,
  setRandomizer: (cfg: RandomizerConfig | null) => void,
  receiveGhost: (input: unknown) => void,
  setStudioEvent: (msg: unknown) => void,
  setEngagementEvent: (msg: unknown) => void,
  setConnectionStatus: (status: OverlayConnectionStatus) => void,
  onTestLive: (msg: LiveGamePayload) => void,
  onTestSession: (msg: SessionSummary) => void,
  onClear: (msg: TestClear) => void,
  onBuildIntent: ((msg: unknown) => void) | null,
  receiveProfile: (msg: OverlayProfileConfig) => void,
  resetPause: () => void,
  receiveMoment: (payload: unknown) => void,
  receiveSeries: (payload: unknown) => void,
) {
  const socketRef = useRef<Socket | null>(null);
  const [rewardSocket, setRewardSocket] = useState<Socket | null>(null);
  // The latest gameKey we've observed in either ``live`` or
  // ``liveGame``. Used by the heartbeat reply handler to decide
  // whether the cloud's view has drifted from ours and a resync is
  // warranted. Living in a ref keeps the socket effect's dependency
  // list tiny — re-establishing the connection on every state tick
  // would defeat the resilience gains the resync flow provides.
  const gameKeyRef = useRef<string | null>(null);
  // Mirror the latest live envelope's gameKey for the
  // ``match_ended``-different-key clear branch. We can't read state
  // synchronously inside the socket handler so a ref is the simplest
  // way to get the previous value without re-binding the listener.
  const liveGameKeyRef = useRef<string | null>(null);
  // Sticky cache of the latest enriched ``streamerHistory`` keyed by
  // gameKey + normalized opponent name. The cloud's ``LiveGameBroker``
  // fans every 1 Hz envelope
  // tick out twice — first as a partial (no ``streamerHistory``) and
  // then enriched (with ``streamerHistory``). Without preserving the
  // enriched block across the partial tick, the scouting + opponent
  // widgets flicker between the rich card and the thin pre-game
  // placeholder once per second of the match. Clearing on a gameKey
  // change keeps the next match from inheriting the previous one's
  // history.
  const stickyHistoryRef = useRef<StickyStreamerHistory | null>(null);
  useEffect(() => {
    const connection = createOverlaySocket(token, { surface: "widget", widget, onStatus: setConnectionStatus });
    const socket = connection.socket;
    socketRef.current = socket;
    if (widget === "multichat") setRewardSocket(socket);
    socket.on("overlay:series", receiveSeries);
    socket.on("overlay:live", (msg: LiveGamePayload) => {
      // A token's Browser Sources all share this room. Per-widget Test
      // events carry their destination so neighbouring sources do not
      // light up (Ghost Build used to trigger the full layout here).
      if (!payloadTargetsWidget(msg, widget as WidgetId)) return;
      if (msg?.isTest) { onTestLive(msg); return; }
      setLive(msg);
      if (msg && typeof msg.gameKey === "string") {
        gameKeyRef.current = msg.gameKey;
      }
    });
    // Pre-game / in-game envelope from the desktop agent, fanned out
    // by the cloud's LiveGameBroker. Each envelope is a delta carrying
    // the same gameKey through MATCH_LOADING → MATCH_STARTED →
    // MATCH_IN_PROGRESS → MATCH_ENDED, with the opponent profile
    // sub-object filling in once Pulse responds.
    socket.on("overlay:liveGame", (msg: LiveGameEnvelope) => {
      if (!msg || typeof msg !== "object") return;
      // IDLE/MENU phases mean "no game" — clear the local cache so
      // widgets that had been showing pre-game data vanish on the
      // next render.
      if (msg.phase === "idle" || msg.phase === "menu") {
        setLiveGame(null);
        liveGameKeyRef.current = null;
        stickyHistoryRef.current = null;
        return;
      }
      // ``match_ended`` with a NEW gameKey means the previous match's
      // post-game ``live`` is stale — drop it so the next match's
      // post-game payload arrives onto a clean slate. The gameKey-
      // change effect handles the loading-screen path; this handles
      // the (rare but real) case of two ``match_ended`` events
      // arriving back-to-back without a ``match_loading`` between
      // them, e.g. a Browser Source that reconnected mid-score-screen
      // for the previous match and then immediately saw the new one.
      if (
        msg.phase === "match_ended"
        && typeof msg.gameKey === "string"
        && liveGameKeyRef.current
        && liveGameKeyRef.current !== msg.gameKey
      ) {
        setLive(null);
      }
      if (typeof msg.gameKey === "string") {
        liveGameKeyRef.current = msg.gameKey;
        gameKeyRef.current = msg.gameKey;
      }
      // Merge partial/enriched tick pairs only when both gameKey and
      // opponent identity agree. Older agents could reuse a key across
      // opponents, so key-only caching can attach the finished player's
      // history to the next match.
      const merged = mergeLiveGameStreamerHistory(
        msg,
        stickyHistoryRef.current,
      );
      stickyHistoryRef.current = merged.sticky;
      setLiveGame(merged.envelope);
    });
    socket.on(
      "overlay:config",
      (msg: {
        enabledWidgets?: string[];
        voicePrefs?: VoicePrefs;
        randomizer?: unknown;
        ghost?: unknown;
      } & OverlayProfileConfig) => {
        receiveProfile(msg);
        if (msg && Array.isArray(msg.enabledWidgets)) {
          setEnabled(msg.enabledWidgets.includes(widget));
        }
        if (msg && msg.voicePrefs && typeof msg.voicePrefs === "object") {
          setVoicePrefs(msg.voicePrefs);
        }
        if (msg && msg.randomizer && typeof msg.randomizer === "object") {
          setRandomizer(sanitizeRandomizerConfig(msg.randomizer));
        }
        if (socketRef.current === socket && msg && Object.prototype.hasOwnProperty.call(msg, "ghost")) receiveGhost(msg.ghost);
      },
    );
    socket.on("overlay:session", (msg: SessionSummary) => {
      // The chat score header keeps its real session while another
      // Browser Source tests the session card. Chat demos use their
      // own targeted live payload and timer.
      if (msg?.isTest) { if (widget === "session") onTestSession(msg); return; }
      if (msg && typeof msg === "object") setSession(msg);
    });
    // Stream Studio state (highlight / poll / goals / recap trigger) —
    // stored raw; the studio widgets defensively re-sanitize it via
    // useStudioState before rendering anything.
    // Retired socket callbacks fail closed even if their former source returns.
    const momentEpoch = { active: true };
    const onMoment = (payload: unknown) => { if (momentEpoch.active) receiveMoment(payload); };
    const clearScope = () => { if (momentEpoch.active) { resetPause(); receiveMoment(null); } };
    receiveMoment(null);
    socket.on("connect", clearScope); socket.on("disconnect", clearScope);
    const resetOnResync = (event: string) => { if (event === "overlay:resync") clearScope(); };
    socket.onAnyOutgoing?.(resetOnResync);
    socket.on("overlay:multichat", (msg: unknown) => {
      if (msg && typeof msg === "object") setStudioEvent(msg);
    });
    socket.on("overlay:engagement", (msg: unknown) => {
      if (msg && typeof msg === "object") setEngagementEvent(msg);
    });
    if (widget === "chat-alerts") socket.on("overlay:moment", onMoment);
    // Build check-in state (hold / suppress) for the randomizer's spin
    // gate; replayed by the cloud on connect and resync.
    if (onBuildIntent) socket.on("overlay:buildIntent", onBuildIntent);
    socket.on("overlay:clear", onClear);
    // Reconnect resync + heartbeat/drift detection + connection
    // status — shared with the all-in-one OverlayClient via
    // ``attachOverlayResilience`` (see that module for the rationale:
    // resync on every (re-)connect, 30 s heartbeat with gameKey drift
    // check for the Streamlabs backgrounded-page failure mode, and a
    // debounced status for the broadcast-safe reconnect dot).
    const detachResilience = attachOverlayResilience(socket, {
      latestGameKey: () => gameKeyRef.current,
    });
    return () => {
      momentEpoch.active = false;
      socket.offAnyOutgoing?.(resetOnResync);
      socket.off("connect", clearScope); socket.off("disconnect", clearScope);
      detachResilience();
      connection.dispose();
      if (socketRef.current === socket) socketRef.current = null;
      if (widget === "multichat") setRewardSocket(current => current === socket ? null : current);
    };
  }, [
    token,
    widget,
    setLive,
    setLiveGame,
    setSession,
    setEnabled,
    setVoicePrefs,
    setRandomizer,
    receiveGhost,
    setStudioEvent,
    setEngagementEvent,
    setConnectionStatus,
    onTestLive,
    onTestSession,
    onClear,
    onBuildIntent,
    receiveProfile,
    resetPause,
    receiveMoment,
    receiveSeries,
  ]);
  return { socketRef, rewardSocket };
}

// Re-export the shared stale-clear hook so existing test imports from
// this module keep working after the move. Two overlay clients consume
// it now (this file's per-widget client and the all-in-one
// ``OverlayClient``), and pulling the definition into a sibling module
// kept this file under 600 lines.
export { useClearStalePostGameOnGameKeyChange } from "@/components/overlay/useClearStalePostGameOnGameKeyChange";

/**
 * Scouting and randomizer get one visibility window per match or Test nonce.
 * Their original deadlines survive phase gaps and reconnect snapshots.
 * Opponent stays pinned through active gameplay; other widgets use their
 * payload's normal production or Test duration. A held randomizer reveal
 * gets its full window from ``randomizerAnchor`` (spin start or hold end).
 */
export function useWidgetVisibility(
  widget: WidgetId,
  live: LiveGamePayload | null,
  liveGame: LiveGameEnvelope | null,
  session: SessionSummary | null,
  setVisible: (visible: boolean) => void,
  randomizerAnchor: RandomizerWindowAnchor | null = null,
  optionsRef?: RefObject<OverlayProfile["widgetOptions"]>,
) {
  const timerRef = useRef<number | null>(null);
  // Keep the original deadline after a transient idle/menu tick unmounts
  // the widget. Recovering the same match can resume that window, but
  // must never restart a reveal or show an already-expired scouting card.
  const startDeadlines = useRef(new Map<string, number>());
  const randomizerStartKey = useRandomizerTriggerKey(live, liveGame);
  const scoutingStartKey = useScoutingStartTriggerKey(live, liveGame);
  const intel = liveIntelPayload(live, liveGame);
  const usesLiveIntel = isLiveIntelWidget(widget);
  const intelStart = usesLiveIntel && !!scoutingStartKey && !live?.isTest && !intel?.result;
  const startOnly = widget === "scouting" || widget === "randomizer" || intelStart;
  const startKey = intelStart ? (hasLiveIntel(widget, intel) ? scoutingStartKey : null)
    : widget === "scouting" ? scoutingStartKey : randomizerStartKey;

  const consumesLiveGame = widget === "opponent";
  // Active match phases — used to count the live envelope as a
  // render source. ``match_ended`` deliberately drops out so the
  // widget falls through to the post-game ``live`` payload (or hides
  // naturally if neither is set).
  const isActivePhase =
    !!liveGame
    && (liveGame.phase === "match_loading"
      || liveGame.phase === "match_started"
      || liveGame.phase === "match_in_progress");
  const liveGameActive = consumesLiveGame && isActivePhase;
  // Pin only the OPPONENT widget through gameplay so viewers see who
  // their streamer's playing for the whole match. Scouting deliberately
  // is NOT pinned — it's a giant intel dossier meant for the first
  // 15s of the match; pinning it for 15 minutes of
  // gameplay would dominate the OBS scene. Streamer feedback after the
  // first ladder test: "scouting stays on the screen way too long."
  const pinThroughMatch = widget === "opponent" && isActivePhase;

  const sourceForWidget = widget === "session" ? session : usesLiveIntel ? intel : live;
  const isTest = Boolean(
    widget === "session" ? session?.isTest : live?.isTest,
  );
  const hasAnySource =
    Boolean(sourceForWidget) || liveGameActive;
  // A new match still re-arms the payload-driven widgets even if a source
  // remained present between games. Start-only widgets use startKey below.
  const currentGameKey = liveGame?.gameKey ?? live?.gameKey ?? null;
  const anchorAtMs = widget === "randomizer" && !isTest && randomizerAnchor?.key === startKey
    ? randomizerAnchor.atMs
    : null;

  useEffect(() => {
    if (startOnly) {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      if (startKey === null) {
        setVisible(false);
        return;
      }
      const identity = `${widget}:${startKey}`;
      const duration = resolveWidgetDurationMs(widget, isTest, optionsRef?.current);
      let deadline = startDeadlines.current.get(identity);
      if (deadline === undefined) {
        deadline = duration === null ? Infinity : Date.now() + duration;
        startDeadlines.current.set(identity, deadline);
      }
      if (anchorAtMs !== null && duration !== null) {
        deadline = extendStartWindow(deadline, anchorAtMs, duration, Date.now());
        startDeadlines.current.set(identity, deadline);
      }
      const remaining = deadline - Date.now();
      setVisible(remaining > 0);
      if (remaining > 0 && Number.isFinite(remaining)) {
        timerRef.current = window.setTimeout(() => {
          setVisible(false);
          timerRef.current = null;
        }, remaining);
      }
      return;
    }
    // No source at all (e.g. after the streamer cancelled a Test fire
    // AND the bridge has cleared back to idle) — hide immediately and
    // drop the pending visibility timer so a stale tick can't flip the
    // widget back on.
    if (!hasAnySource) {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      setVisible(false);
      return;
    }
    setVisible(true);
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    // Pin the opponent widget through active gameplay so viewers see
    // who their streamer is playing for the whole match — scouting
    // deliberately does NOT get this pin (see comment on
    // ``pinThroughMatch``). The natural timer fires for everything
    // else, including the scouting card during gameplay.
    if (pinThroughMatch) return;
    const duration = resolveWidgetDurationMs(widget, isTest, optionsRef?.current);
    if (duration === null) return;
    timerRef.current = window.setTimeout(() => {
      setVisible(false);
      timerRef.current = null;
    }, duration);
  }, [
    widget,
    hasAnySource,
    pinThroughMatch,
    isTest,
    currentGameKey,
    startOnly,
    startKey,
    anchorAtMs,
    setVisible,
    optionsRef,
  ]);

  useEffect(
    () => () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    },
    [],
  );
}
