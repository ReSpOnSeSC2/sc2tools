"use strict";

const express = require("express");
const { JobLedger } = require("./util/jobLedger");
const { AdminAuditService, adminAuditMiddleware } = require("./services/adminAudit");
const helmetModule = require("helmet");
const cors = require("cors");
const rateLimitModule = require("express-rate-limit");
const pinoHttpModule = require("pino-http");

const helmet = /** @type {any} */ (helmetModule).default || helmetModule;
const rateLimit =
  /** @type {any} */ (rateLimitModule).default || rateLimitModule;
const pinoHttp = /** @type {any} */ (pinoHttpModule).default || pinoHttpModule;

const { DEFAULTS, LIMITS, SERVICE } = require("./config/constants");
const { requestId } = require("./middleware/requestId");
const { buildErrorHandler } = require("./middleware/errorHandler");
const { buildAuth } = require("./middleware/auth");
const {
  buildReplayIngestAdmission,
} = require("./middleware/replayIngestAdmission");
const { captureSignedWebhookRawBody } = require("./middleware/jsonBody");
const { buildSyncActionJsonParser } = require("./middleware/syncActionJson");
const { sanitiseRequestForLog, sanitiseResponseForLog, isStreamViewerRequest } = require("./middleware/requestLogging");
const { isDiscordInteractionsRequest } = require("./config/discordInteractions");
const { privateSearchNoStore, buildPrivateSearchJsonParser,
  privateSearchErrorBoundary, isPrivateSearchRequest } = require("./middleware/privateSearchBoundary");
const { replayDownloadBatchNoStore, buildReplayDownloadBatchJsonParser,
  replayDownloadBatchErrorBoundary } = require("./middleware/replayDownloadBatchBoundary");
const { privateSearchRequestScope } = require("./util/sentry");
const { PrivateSearchService } = require("./services/privateSearchService");
const { buildPrivateSearchRouter } = require("./routes/privateSearchRoute");

const { UsersService } = require("./services/users");
const { ActivationService } = require("./services/activation");
const { buildClerkClient, noopClerkClient } = require("./services/clerkClient");
const { OpponentsService } = require("./services/opponents");
const { ScoutingIdentitiesService } = require("./services/scoutingIdentities");
const { ScoutingForecastService } = require("./services/scoutingForecast");
const { RivalsService } = require("./services/rivals");
const { RivalsPulseService } = require("./services/rivalsPulse");
const { buildRivalsRouter } = require("./routes/rivals");
const {
  OpponentIdentityMatcherService,
} = require("./services/opponentIdentityMatcher");
const { GamesService } = require("./services/games");
const { assertGameStatsContext } = require("./services/gameStatsWrites");
const { BrowserIngestQuotaService } = require("./services/browserIngestQuota");
const { ReplayLibraryService } = require("./services/replayLibrary");
const { GameVodsService } = require("./services/gameVods");
const { PublicYoutubeVodsService } = require("./services/publicYoutubeVods");
const { PulseMatchVodsService } = require("./services/pulseMatchVods");
const { GameVodLinksService } = require("./services/gameVodLinks");
const { GameDetailsService } = require("./services/gameDetails");
const { deletedGameIds } = require("./util/deletedGames");
const { GameControlsService } = require("./services/gameControls");
const { UserRevision } = require("./util/userRevision");
const { UserCache } = require("./middleware/userCache");
const { buildGameControlsRouter } = require("./routes/gameControls");
const { buildGameNotesRouter } = require("./routes/gameNotes");
const { GameContextService } = require("./services/gameContext");
const { BuildExecutionService } = require("./services/buildExecution");
const { buildStoreFromConfig } = require("./services/gameDetailsStore");
const { buildReplayFilesFromConfig } = require("./services/replayFiles");
const { ArchivedGroupLayout } = require("./services/archivedGroupLayout");
const { GroupLayoutBackfill } = require("./services/groupLayoutBackfill");
const {
  buildBrowserUploadCorsStatus,
} = require("./services/replayFilesCors");
const { PlaybackArtifactsService } = require("./services/playbackArtifacts");
const {
  InfrastructureUsageService,
} = require("./services/infrastructureUsage");
const { AtlasInfrastructureClient } = require("./services/atlasInfrastructure");
const { BackupStatusService } = require("./services/backupStatus");
const { CustomBuildsService } = require("./services/customBuilds");
const { PresetPoliciesService } = require("./services/presetPolicies");
const { AdminBuildStudioService } = require("./services/adminBuildStudio");
const { buildPresetPolicyRouter } = require("./routes/presetPolicy");
const { buildClassifierTrustRouter } = require("./routes/adminClassifier");
const { BuildIntentsService } = require("./services/buildIntents");
const { GhostExamplesService } = require("./services/ghostExamples");
const { GhostReferencesService } = require("./services/ghostReferences");
const { GhostConfigService } = require("./services/ghostConfig");
const { PracticeLogService } = require("./services/practiceLog");
const { DevicePairingsService } = require("./services/devicePairings");
const { OverlayTokensService } = require("./services/overlayTokens");
const { PlatformIntegrationsService } = require("./services/platformIntegrations");
const { StreamingTitlesService } = require("./services/streamingTitles");
const { TwitchRewardsService } = require("./services/twitchRewards");
const { TwitchRewardActions } = require("./services/twitchRewardActions");
const { TwitchRewardReceipts } = require("./services/twitchRewardReceipts");
const { TwitchRewardProvider } = require("./services/twitchRewardProvider");
const { buildTwitchRewardsRouter } = require("./routes/twitchRewards");
const { TwitchAutomationService } = require("./services/twitchAutomation");
const { TwitchAutomationProvider } = require("./services/twitchAutomationProvider");
const { TwitchAutomationReceipts } = require("./services/twitchAutomationReceipts");
const { TwitchAutomationStatus } = require("./services/twitchAutomationStatus");
const { buildTwitchAutomationRouter } = require("./routes/twitchAutomation");
const { createTwitchRaids } = require("./services/twitchRaids");
const { createTwitchAdBreaks } = require("./services/twitchAdBreaks");
const { createTwitchGameClips } = require("./services/twitchGameClips");
const { buildTwitchGameClipsRouter } = require("./routes/twitchGameClips");
const { buildAgentStreamingRouter } = require("./routes/agentStreaming");
const { YoutubeStreamingService } = require("./services/youtubeStreaming");
const { StreamChaptersService } = require("./services/streamChapters");
const { YoutubeChapterReceipts } = require("./services/youtubeChapterReceipts");
const { buildYoutubeCreateLedger } = require("./services/youtubeCreateOperationLedger");
const { buildYoutubeStreamingRouter } = require("./routes/youtubeStreaming");
const { TikTokChatRelay } = require("./services/tiktokChatRelay");
const { MultichatStudioService } = require("./services/multichatStudio");
const { MultichatSoundsService } = require("./services/multichatSounds");
const { MultichatEngagementService } = require("./services/multichatEngagement");
const { MultichatViewersService } = require("./services/multichatViewers");
const { TickerFactsService } = require("./services/tickerFacts");
const { ChatStatsService } = require("./services/chatStats");
const { ChatCommandService } = require("./services/chatCommandService");
const { mountChatCommandsOwnerRoutes } = require("./routes/chatCommandsOwner");
const { TwitchChatBotService } = require("./services/twitchChatBot");
const { buildChatBotSettingsRouter } = require("./routes/chatBotSettings");
const { buildMultichatRouter } = require("./routes/multichat");
const { buildAlertMediaStore } = require("./services/alertMediaStore");
const { OverlayLiveService } = require("./services/overlayLive");
const { LiveGameBroker } = require("./services/liveGameBroker");
const { OpponentChannelsCache } = require("./services/opponentChannels");
const { GameMomentsService } = require("./services/gameMoments");
const { GameDeskService } = require("./services/gameDesk");
const { StreamSeriesService } = require("./services/streamSeries");
const { StreamGuardianService } = require("./services/streamGuardian");
const { StreamingChannelService } = require("./services/streamingChannel");
const { AggregationsService } = require("./services/aggregations");
const { SessionPolicyService } = require("./services/sessionPolicy");
const { SessionHistoryService } = require("./services/sessionHistory");
const { buildSessionsRouter } = require("./routes/sessions");
const { MacroReportService } = require("./services/macroReport");
const { StreakService } = require("./services/streak");
const { BuildsService } = require("./services/builds");
const { MmrExpectationService } = require("./services/mmrExpectation");
const { StrategyPhasesService } = require("./services/strategyPhases");
const { BuildsMmrStatsService } = require("./services/buildsMmrStats");
const {
  PerGameComputeService,
  MacroBackfillService,
} = require("./services/perGameCompute");
const { ImportService } = require("./services/import");
const { SpatialService } = require("./services/spatial");
const { CatalogService } = require("./services/catalog");
const { BuildOrderExportService } = require("./services/buildOrderExport");
const { AgentVersionService, compareVersions } = require("./services/agentVersion");
const { GithubReleaseFeed } = require("./services/agentGithubReleases");
const { GdprService } = require("./services/gdpr");
const { UserBackupsService } = require("./services/userBackups");
const { buildUserBackupsStore } = require("./services/userBackupsStore");
const { DataRepairsService } = require("./services/dataRepairs");
const { IdentityDeletionsService } = require("./services/identityDeletions");
const { withUserDataWriteFence } = require("./middleware/userDataWriteFence");
const { GuideSamplesService } = require("./services/guideSamples");
const { buildGuideSamplesBackfillJob } = require("./jobs/guideSamplesBackfillJob");
const { GuideStatsService } = require("./services/guideStats");
const { buildGuideRevalidator } = require("./services/guideRevalidate");
const { GuideFreshnessService } = require("./services/guideFreshness");
const { createDiscordBuildCache } = require("./services/discordBuildCache");
const { buildDiscordInteractionsRouter } = require("./routes/discordInteractions");
const { buildCommunityRevalidator } = require("./services/communityRevalidate");
const { buildGuideStatsRecomputeJob } = require("./jobs/guideStatsRecomputeJob");
const { GuideVideosService } = require("./services/guideVideos");
const { buildGuideVideosSyncJob } = require("./jobs/guideVideosSyncJob");
const { GuideNotesService } = require("./services/guideNotes");
const { GuidesService } = require("./services/guides");
const { buildGuidesRouter } = require("./routes/guides");
const { CommunityService } = require("./services/community");
const { SeasonsService } = require("./services/seasons");
const { ArcadeService } = require("./services/arcade");
const { PulseMmrService } = require("./services/pulseMmr");
const {
  PulseOpponentIntelService,
} = require("./services/pulseOpponentIntel");
const {
  PulseCharacterLinkService,
} = require("./services/pulseCharacterLinks");
const {
  LeaguePercentilesService,
} = require("./services/leaguePercentiles");
const { buildBenchmarksRouter } = require("./routes/benchmarks");
const { PlayerGoalsService } = require("./services/playerGoals");
const { LeagueTimingPercentilesService } = require("./services/leagueTimingPercentiles");
const { LeagueTargetsService } = require("./services/leagueTargets");
const { buildGoalsRouter } = require("./routes/goals");
const { LadderMetaService } = require("./services/ladderMeta");
const { buildLadderMetaRouter } = require("./routes/ladderMeta");
const { LiveStreamsService } = require("./services/liveStreams");
const { mountLiveLadderRoutes, proBoardFromDeps } = require("./routes/liveLadderRoutes");
const { PublicProfileService } = require("./services/publicProfile");
const { buildPublicProfileRouter } = require("./routes/publicProfile");
const { PublicPlayerService } = require("./services/publicPlayer");
const { PublicPlayerPreferencesService } = require("./services/publicPlayerPreferences");
const { buildPublicPlayersRouter } = require("./routes/publicPlayers");
const { buildStreamViewerRouter } = require("./routes/streamViewer");
const { StreamViewerService } = require("./services/streamViewer");
const { buildPublicReplaysRouter } = require("./routes/publicReplays");
const { ChatbotService } = require("./services/chatbot");
const { buildChatbotRouter } = require("./routes/chatbot");
const {
  SkillFingerprintService,
} = require("./services/skillFingerprint");
const {
  FingerprintPopulationCalibrationService,
} = require("./services/fingerprintPopulationCalibration");
const { buildFingerprintRouter } = require("./routes/fingerprint");
const { AdminService } = require("./services/admin");
const { AdminGlobalService } = require("./services/adminGlobal");
const { ClassifierQualityService } = require("./services/classifierQuality");
const { AdminGlobalTrendsService } = require("./services/adminGlobalTrends");
const { AdminEventsService } = require("./services/adminEvents");
const { SiteStatsService } = require("./services/siteStats");
const { MatchRoomsService } = require("./services/matchRooms");
const { AnalyticsService } = require("./services/analytics");
const { buildPulseResolver } = require("./services/pulseResolver");
const { PulseDirectoryService } = require("./services/pulseDirectory");
const { PlayerChannelsService } = require("./services/playerChannels");
const { buildPlayerChannelsRouter } = require("./routes/playerChannels");
const { SupporterWallService } = require("./services/supporterWall");
const { buildSupporterWallRouter } = require("./routes/supporterWall");
const { PlayerIdentitiesService } = require("./services/playerIdentities");
const { buildPlayerIdentitiesRouter } = require("./routes/playerIdentities");
const { SupportMessagesService } = require("./services/supportMessages");
const { AnnouncementsService } = require("./services/announcements");
const { buildAnnouncementsRouter } = require("./routes/announcements");
const { HumdingersService } = require("./services/humdingers");
const { buildHumdingersRouter } = require("./routes/humdingers");
const { buildNotificationServices } = require("./services/deliveryServices");
const { mountNotificationRoutes } = require("./routes/deliveryRoutes");
const { ReviewerReputationService } = require("./services/reviewerReputation");
const { ReviewsService } = require("./services/reviews");
const { buildReviewsRouter } = require("./routes/reviews");
const { GameSharesService } = require("./services/gameShares");
const { buildGameSharesRouter } = require("./routes/gameShares");
const { loadAllMigrations } = require("./db/migrations");

const { buildHealthRouter } = require("./routes/health");
const { buildMetricsRouter } = require("./routes/metrics");
const { buildMeRouter } = require("./routes/me");
const { buildCoachingRouter } = require("./routes/coaching");
const { buildCoachingService } = require("./services/coaching");
const { buildOpponentsRouter } = require("./routes/opponents");
const { buildOpponentAccountRecords } = require("./services/opponentAccountRecord");
const { withheldAccounts } = require("./services/accountStanding");
const { buildGamesRouter } = require("./routes/games");
const { buildBuildIntentsRouter } = require("./routes/buildIntents");
const { buildGhostBuildsRouter } = require("./routes/ghostBuilds");
const { buildReplaysRouter } = require("./routes/replays");
const { buildCompareGamesRouter } = require("./routes/compareGames");
const { buildReplayFilesRouter } = require("./routes/replayFiles");
const { buildPlaybackArtifactsRouter } = require("./routes/playbackArtifacts");
const { buildBotLabRouter } = require("./routes/botLab");
const { buildObsSourcesRouter } = require("./routes/obsSources");
const { buildSyncHealthActionsRouter } = require("./routes/syncHealthActions");
const { buildReanalysisRouter } = require("./routes/reanalysis");
const { buildReplaySyncRouter } = require("./routes/replaySync");
const { ReplaySyncPlanner } = require("./services/replaySyncPlanner");
const { buildReplayWatchRouter } = require("./routes/replayWatch");
const { ReanalysisService } = require("./services/reanalysis");
const {
  buildInfrastructureCostsRouter,
} = require("./routes/infrastructureCosts");
const { buildCustomBuildsRouter } = require("./routes/customBuilds");
const { buildDevicePairingsRouter } = require("./routes/devicePairings");
const { buildOverlayTokensRouter } = require("./routes/overlayTokens");
const { buildOverlayPresenceRouter } = require("./routes/overlayPresence");
const {
  buildPlatformIntegrationsRouter,
} = require("./routes/platformIntegrations");
const { buildAggregationsRouter } = require("./routes/aggregations");
const { buildBuildsRouter } = require("./routes/builds");
const { buildBuildsMmrStatsRouter } = require("./routes/buildsMmrStats");
const {
  buildPerGameRouter,
  buildMacroBackfillRouter,
} = require("./routes/perGame");
const { buildImportsRouter } = require("./routes/imports");
const { buildSpatialRouter } = require("./routes/spatial");
const { buildPracticeRouter } = require("./routes/practice");
const { buildCatalogRouter } = require("./routes/catalog");
const { buildBuildOrderExportRouter } = require("./routes/buildOrderExport");
const { buildMapImageRouter } = require("./routes/mapImage");
const { buildMlRouter } = require("./routes/ml");
const { buildAgentVersionRouter } = require("./routes/agentVersion");
const { buildSiteStatsRouter } = require("./routes/siteStats");
const { buildMatchRoomsRouter } = require("./routes/matchRooms");
const { buildDailyCrowdRouter } = require("./routes/dailyCrowd");
const { DailyCrowdService } = require("./services/dailyCrowd");
const { buildCommunityRouter } = require("./routes/community");
const { buildSeasonsRouter } = require("./routes/seasons");
const { buildPulseBalanceRouter } = require("./routes/pulseBalance");
const { PulseBalanceStore } = require("./services/pulseBalanceStore");
const { buildClerkWebhookRouter } = require("./routes/clerkWebhook");
const { buildAdminRouter } = require("./routes/admin");
const { buildMessagesRouter } = require("./routes/messages");
const { buildArcadeRouter } = require("./routes/arcade");
const {
  buildAgentLiveRouter,
  buildMeLiveRouter,
} = require("./routes/agentLive");
const { buildAgentScoutingRouter } = require("./routes/agentScouting");

const REPLAY_JSON_LIMIT = `${LIMITS.REQUEST_BODY_BYTES}b`;
const DEFAULT_JSON_LIMIT = "256kb";
// The Coaching Locker saves its whole state document in one
// authenticated PUT; embedded media (voice memos, annotated frames,
// small replays) ride along as base64 under the Locker's ~12MB budget.
const COACHING_JSON_LIMIT = "16mb";

/**
 * Large authenticated JSON writes share the replay admission lane. The sound
 * uploader needs ~400 KiB of base64 JSON for its documented 300 KiB file cap,
 * while agent detail writebacks can legitimately approach the replay limit.
 * Keeping this allowlist narrow avoids restoring a global unauthenticated
 * multi-megabyte parser.
 * @param {import('express').Request} req
 */
function isLargeAuthenticatedJson(req) {
  const path = String(req.originalUrl || req.url || "")
    .split("?", 1)[0]
    .replace(/\/+$/, "")
    .toLowerCase();
  if (req.method === "PUT" && /^\/(?:v1\/)?games\/[^/]+\/map-playback\/artifacts\/[a-f0-9]{64}\/segments\/\d+$/.test(path)) return true;
  if (req.method !== "POST") return false;
  if (path === "/v1/games" || path === "/games") return true;
  if (path === "/v1/me/multichat-sounds" || path === "/me/multichat-sounds") {
    return true;
  }
  return /^\/(?:v1\/)?games\/[^/]+\/(?:apm-curve|macro-breakdown|opp-build-order)$/.test(path);
}

/**
 * PUT /v1/coaching/state — the Coaching Locker's whole-state save.
 * Same pre-parse contract as replay ingestion: the credential is
 * verified before the multi-megabyte body is allowed to parse.
 *
 * @param {import('express').Request} req
 */
function isCoachingStateJson(req) {
  if (req.method !== "PUT") return false;
  const path = String(req.originalUrl || req.url || "")
    .split("?", 1)[0]
    .replace(/\/+$/, "")
    .toLowerCase();
  return path === "/v1/coaching/state" || path === "/coaching/state";
}

/**
 * ``maxUserMessagesPerWindow`` is a test-injected override for the
 * messages route's rate window (see __tests__/userMessages.test.js);
 * loadConfig never produces it, so production always uses the route's
 * built-in default. ``pulseMmr`` / ``pulseIntel`` are likewise
 * test-injected stand-ins (fetch disabled) so ingest suites never hit
 * live SC2Pulse; production builds the real services below.
 *
 * @typedef {{
 *   db: import('./db/connect').DbContext,
 *   logger: import('pino').Logger,
 *   config: ReturnType<typeof import('./config/loader').loadConfig>
 *     & { maxUserMessagesPerWindow?: number },
 *   io?: import('socket.io').Server,
 *   pulseMmr?: import('./services/pulseMmr').PulseMmrService,
 *   pulseIntel?: import('./services/pulseOpponentIntel').PulseOpponentIntelService,
 *   pulseLinks?: import('./services/pulseCharacterLinks').PulseCharacterLinkService, pulseIdentityCache?: Pick<import('./services/pulseIdentityCache').PulseIdentityCache, 'lookup'>,
 *   fingerprintPopulationCalibration?: import('./services/fingerprintPopulationCalibration').FingerprintPopulationCalibrationService,
 *   runtimeCapacityRegistry?: import('./services/runtimeCapacity').RuntimeCapacityRegistry,
 *   outboundBandwidth?: Pick<import('./services/outboundBandwidth').OutboundBandwidth, "snapshot">,
 *   reviewSeasonWindowStart?: () => Promise<Date>,
 *   guideVideos?: import('./services/guideVideos').GuideVideosService,
 *   userBackupsStore?: import('./services/userBackupsStore').UserBackupsStore,
 *   clerkClient?: import('./services/clerkClient').ClerkClient,
 * }} AppDeps
 */

/**
 * Build the Express app. Pure factory: no listen, no DB connect.
 *
 * The returned ``adminClerkIds`` set is LIVE: the REST ``isAdmin``
 * gate closes over it, so additions made after boot (e.g. the
 * founder-admin bootstrap in server.js) take effect immediately for
 * both REST and any caller sharing the set (the socket layer).
 *
 * @param {AppDeps} deps
 * @returns {{app: import('express').Express, services: ReturnType<typeof makeServices>, adminClerkIds: Set<string>}}
 */
function buildApp(deps) {
  // Register schema migrations BEFORE any service touches Mongo so
  // a v1 opponents doc loaded during boot already knows how to roll
  // forward. ``loadAllMigrations`` is idempotent — repeated boots
  // (or test harnesses calling buildApp many times in one process)
  // skip duplicate registrations.
  loadAllMigrations();
  const clerk = deps.clerkClient || (deps.config.clerkSecretKey
    ? buildClerkClient({
        secretKey: deps.config.clerkSecretKey,
        logger: deps.logger,
      })
    : noopClerkClient());
  const adminClerkIds = new Set(deps.config.adminUserIds || []);
  const services = makeServices(deps, clerk, adminClerkIds);
  registerRuntimeCapacityProviders(deps.runtimeCapacityRegistry, services);
  const app = express();
  app.set("trust proxy", 1);
  app.disable("x-powered-by");
  const auth = withUserDataWriteFence(buildAuth({
    secretKey: deps.config.clerkSecretKey,
    issuer: deps.config.clerkJwtIssuer,
    audience: deps.config.clerkJwtAudience,
    getDeviceToken: (hash) => services.pairings.findTokenByHash(hash),
    ensureUser: (clerkUserId) => services.users.ensureFromClerk(clerkUserId),
  }), deps.db.users);
  applyBaseMiddleware(app, deps, auth, services.siteStats, services.discordBuildCache);
  // Live admin allowlist — seeded from SC2TOOLS_ADMIN_USER_IDS and
  // mutated in place by the email-allowlist + admin-grant paths. The
  // REST ``isAdmin`` gate and the socket layer both read this live set;
  // the boot sequence also merges persisted DB admins into it.
  mountRoutes(app, deps, services, clerk, adminClerkIds, auth);
  app.use(replayDownloadBatchErrorBoundary, privateSearchErrorBoundary);
  app.use(buildErrorHandler(deps.logger));
  return { app, services, adminClerkIds };
}

/**
 * Personal goals (services/playerGoals.js) and the Targets card services:
 * the build-timing deciles per league band (guide_samples only, rebuilt by
 * the nightly league-percentiles job) and private timings from the player's
 * own recent ranked replays.
 *
 * @param {AppDeps} deps
 * @param {import('./services/notifications').NotificationsService} notifications
 * @param {import('./services/gameDetails').GameDetailsService} gameDetails
 */
function buildProgressServices(deps, notifications, gameDetails) {
  const playerGoals = new PlayerGoalsService(deps.db, { notifications, logger: deps.logger });
  const leagueTimingPercentiles = new LeagueTimingPercentilesService(deps.db, { logger: deps.logger });
  const leagueTargets = new LeagueTargetsService(deps.db, gameDetails);
  return { playerGoals, leagueTimingPercentiles, leagueTargets };
}

/** Build the admin's cross-user read services.
 * @param {AppDeps['db']} db
 * @param {import('./services/pulseDirectory').PulseDirectoryService} pulseDirectory
 * @param {import('./services/mmrExpectation').MmrExpectationService} mmrExpectation
 * @param {import('./services/gameDetails').GameDetailsService} gameDetails
 * @param {import('./services/presetPolicies').PresetPoliciesService} presetPolicies
 * @param {Buffer} rosterPepper
 */
function buildAdminInsightServices(db, pulseDirectory, mmrExpectation, gameDetails, presetPolicies, rosterPepper) {
  return {
    adminGlobal: new AdminGlobalService({ db, pulseDirectory }),
    adminGlobalTrends: new AdminGlobalTrendsService({ db, mmrExpectation, rosterPepper }),
    classifierQuality: new ClassifierQualityService({ db, gameDetails, presetPolicies }),
  };
}

/**
 * @param {AppDeps} deps
 * @param {import('./services/clerkClient').ClerkClient} clerk
 * @param {Set<string>} adminClerkIds
 */
function makeServices(deps, clerk, adminClerkIds) {
  assertGameStatsContext(deps.db, deps.config.nodeEnv);
  // Admin notification stream — wired BEFORE UsersService so the
  // user-creation paths (ensureFromClerk first-touch, webhook upsert)
  // can fire signup events without a forward reference.
  const adminEvents = new AdminEventsService({
    db: deps.db,
    io: deps.io,
    logger: deps.logger,
    supportEmail: deps.config.supportEmail,
  });
  // The bell plus Web Push, reports, Discord, calendar feed and reminders.
  const { notifications, delivery, useSessionPolicy } = buildNotificationServices(deps);
  const supportMessages = new SupportMessagesService(deps.db, notifications, adminEvents);
  const announcements = new AnnouncementsService(deps.db, { notifications, io: deps.io, logger: deps.logger });
  const humdingers = new HumdingersService(deps.db, { secret: deps.config.serverPepper });
  const identityDeletions = new IdentityDeletionsService(deps.db, { clerk, secret: deps.config.serverPepper, logger: deps.logger });
  const privateSearch = new PrivateSearchService(deps.db, {
    identityKeyFor: id => identityDeletions.keyFor(id),
  });
  const userRevision = new UserRevision(deps.db.users, { enabled: deps.config.userCacheEnabled,
    isDeleted: (id) => identityDeletions.isDeleted(id), logger: deps.logger });
  const userCache = new UserCache(userRevision, { enabled: deps.config.userCacheEnabled });
  const users = new UsersService(deps.db, { adminEvents, identityDeletions });
  const activation = new ActivationService(deps.db);
  // Pluggable backend for the per-game heavy blob. Defaults to
  // ``MongoDetailsStore`` (in-database); flips to ``R2DetailsStore``
  // when ``GAME_DETAILS_STORE=r2`` is set with the R2 connection
  // block populated. See ``services/gameDetailsStore.js`` for the
  // selection logic. Built first because both ``opponents`` and
  // ``perGame`` consume it for the post-cutover read paths.
  const gameDetailsStore = buildStoreFromConfig({
    db: deps.db,
    config: {
      gameDetailsStore: deps.config.gameDetailsStore,
      r2: deps.config.r2,
    },
  });
  const gameDetails = new GameDetailsService(gameDetailsStore, { deletedGameIds: (userId, ids) => deletedGameIds(deps.db.games, userId, ids) });
  const replayFiles = buildReplayFilesFromConfig(deps.db, deps.config);
  // Verified R2 CORS status for browser replay backups; the first check is
  // started by server.js after listen (see services/replayFilesCors.js).
  const browserUploadCors = buildBrowserUploadCorsStatus({
    replayFiles, config: deps.config, logger: deps.logger,
  });
  // Per-user daily cap on browser (Clerk-session) ingest. Tests hand-build
  // config objects, so an absent cap falls back to the documented default.
  const browserIngestQuota = new BrowserIngestQuotaService(
    deps.db.browserIngestDaily,
    { cap: deps.config.browserIngestDailyCap ?? DEFAULTS.BROWSER_INGEST_DAILY_CAP },
  );
  const playbackArtifacts = replayFiles ? new PlaybackArtifactsService({
    client: replayFiles.client, bucket: replayFiles.bucket, games: deps.db.games,
    notifications, keySecret: deps.config.serverPepper,
  }) : null;
  // One read-only Atlas client (and OAuth token) shared by capacity
  // monitoring and backup health; null when the service account is unset.
  const atlasClient = deps.config.atlasAdmin
    ? new AtlasInfrastructureClient({ config: deps.config.atlasAdmin })
    : null;
  const infrastructureUsage = new InfrastructureUsageService({
    games: deps.db.games,
    mongoDb: deps.db.db,
    // Lets the admin Flex storage advisory total every database on the cluster.
    mongoClient: deps.db.client,
    cloudflareAnalytics: deps.config.cloudflareAnalytics || null,
    atlasAdmin: deps.config.atlasAdmin || null,
    atlasClient,
    renderAdmin: deps.config.renderAdmin || null,
  });
  // Cloud-side SC2Pulse resolver — drives the backfill cron's
  // recovery path for opponents whose pulseCharacterId never landed
  // on first ingest (typically because sc2pulse.nephest.com was
  // unreachable / rate-limited at that moment). Built once and
  // shared so the in-process LRU cache survives across requests.
  // Global, cross-user SC2Pulse cache. Built before the resolver +
  // OpponentsService so both can write through to (and read from) it:
  // the first user to encounter an opponent pays the SC2Pulse cost,
  // and every later user — across replicas and process restarts —
  // gets a fully-filled opponent profile from this shared collection.
  const pulseDirectory = new PulseDirectoryService(deps.db, {
    logger: deps.logger,
  });
  const pulseResolver = buildPulseResolver({
    logger: deps.logger,
    directory: pulseDirectory,
  });
  // PulseMmrService — shared across services. Originally added as the
  // Tier-3 MMR fallback for the session widget; OpponentsService also
  // uses it to populate ``opponent.mmr`` / ``opponent.region`` on the
  // opponents row at game ingest, since sc2reader almost never carries
  // those for ranked ladder replays. Constructed once so the in-process
  // 5-minute cache survives across requests. Tests inject their own
  // (with a disabled fetch) so ingest suites never hit live SC2Pulse —
  // a real fetch mid-test overwrites fixture MMRs with the actual
  // player's current ladder rating.
  const pulseMmr = deps.pulseMmr || new PulseMmrService();
  // SC2Pulse ladder-context intel for opponent dossiers (league,
  // percentile, MMR history, pro identity). Separate client from
  // PulseMmrService because it hits a different endpoint family with a
  // much longer cache TTL; also injectable for tests.
  const pulseIntel =
    deps.pulseIntel ||
    new PulseOpponentIntelService({ logger: deps.logger });
  // SC2Pulse character → account/pro linkage cache. Powers the
  // Opponents tab's "group by player" view (merging rows SC2Pulse
  // says are the same human). Shared, cross-user collection; the
  // batch fetch budget lives in the service. Injectable for tests so
  // route suites never hit live SC2Pulse.
  const pulseLinks = deps.pulseLinks
    || new PulseCharacterLinkService(deps.db.pulseCharacterLinks, { logger: deps.logger });
  // Account records behind barcode opponents (private dossier and list).
  const accountRecords = buildOpponentAccountRecords(deps.db, { identityCache: deps.pulseIdentityCache, logger: deps.logger });
  const playerChannels = new PlayerChannelsService(deps.db, { pulseLinks });
  const playerIdentities = new PlayerIdentitiesService(deps.db, { logger: deps.logger });
  playerChannels.playerIdentities = playerIdentities;
  // League-percentile benchmark tables — nightly aggregate over slim
  // game rows (jobs/leaguePercentilesRecomputeJob), served by
  // routes/benchmarks.js for the Macro tab's percentile framing.
  const leaguePercentiles = new LeaguePercentilesService(deps.db, { logger: deps.logger });
  const mmrExpectation = new MmrExpectationService(deps.db);
  const gameContext = new GameContextService(deps.db, { leaguePercentiles, gameDetails });
  // Ladder Meta Radar — effectiveness-weighted opener meta by league
  // band + matchup from the corpus (jobs/ladderMetaRecomputeJob),
  // served PUBLICLY by routes/ladderMeta.js for the analyzer's Ladder
  // Pulse (the old /meta page now redirects to the /guides pages).
  const ladderMeta = new LadderMetaService(deps.db, { logger: deps.logger });
  const liveStreams = new LiveStreamsService({ config: deps.config.platformIntegrations, db: deps.db,
    clipWallEnabled: deps.config.twitchClipsEnabled === true, log: deps.logger });
  const proBoard = proBoardFromDeps(deps, liveStreams);
  const scoutingIdentities = new ScoutingIdentitiesService(deps.db);
  const scoutingForecast = new ScoutingForecastService(ladderMeta);
  // Skill Fingerprint — replay-derived build, game-length, and matchup
  // tendencies plus a player-population-calibrated archetype for Trends.
  const fingerprintPopulationCalibration =
    deps.fingerprintPopulationCalibration ||
    new FingerprintPopulationCalibrationService(deps.db, {
      logger: deps.logger,
    });
  const skillFingerprint = new SkillFingerprintService(deps.db, {
    logger: deps.logger,
    populationCalibration: fingerprintPopulationCalibration,
  });
  const opponents = new OpponentsService(
    deps.db,
    deps.config.serverPepper,
    {
      userRevision,
      gameDetails,
      logger: deps.logger,
      pulseResolver,
      pulseMmr,
      pulseDirectory,
      pulseLinks,
      playerIdentities,
      scoutingIdentities,
      scoutingForecast,
    },
  );
  // Share race indexes across authenticated comparisons. Ordinary dossier
  // loads never have to wait for this search.
  const archivedLayout = replayFiles ? new ArchivedGroupLayout(deps.db.games, replayFiles) : null;
  const opponentIdentityMatcher = new OpponentIdentityMatcherService(deps.db, {
    archivedLayout,
    logger: deps.logger,
    pulseLinks,
    playerIdentities,
  });
  // GamesService persists heavy fields through GameDetailsService,
  // not directly to a collection — the indirection is what makes
  // the R2 swap a config change instead of a code change. It also
  // borrows UsersService so ``todaySession`` can stamp the streamer's
  // region onto the overlay's session widget, and PulseMmrService for
  // the SC2Pulse MMR fallback when no game carries `myMmr`. The pino
  // logger comes through too so todaySession can emit one structured
  // line per resolution attempt — without it, an operator can't tell
  // which of the five fallback tiers is failing for a streamer who
  // sees ``— MMR`` on the overlay.
  const games = new GamesService(deps.db, {
    userRevision,
    gameDetails,
    users,
    pulseMmr,
    logger: deps.logger,
  });
  const replayLibrary = new ReplayLibraryService(deps.db);
  const pairings = new DevicePairingsService(deps.db, { adminEvents, logger: deps.logger, notifications });
  const overlayTokens = new OverlayTokensService(deps.db, { onRotationStarted: token => {
    deps.io?.to(`overlay:${token}`).emit("overlay:config", { replacedBy: true });
    deps.io?.in(`overlay:${token}`).disconnectSockets(true);
  } });
  const platformIntegrations = new PlatformIntegrationsService(deps.db, {
    config: deps.config.platformIntegrations || { enabled: false },
    overlayTokens,
    io: deps.io,
    logger: deps.logger,
  });
  // Timestamped game archives combine the user's official YouTube uploads,
  // public configured-channel fallbacks, and SC2Pulse's participant-scoped
  // Twitch index. The composite preserves whichever source is healthy and
  // deduplicates them into at most one icon per platform/player perspective.
  const directGameVods = new GameVodsService({
    publicYoutube: new PublicYoutubeVodsService({ collection: deps.db.publicYoutubeArchives, platformIntegrations, log: deps.logger }),
    users,
    pulseIntel,
    playerChannels,
    withheldAccounts: (players) => withheldAccounts(deps.db, players),
    platformIntegrations,
    log: deps.logger,
  });
  const pulseMatchVods = new PulseMatchVodsService({
    logger: deps.logger,
    resolveTwitchArchive: (videoId) => directGameVods.resolveTwitchArchive(videoId),
  });
  const gameVods = new GameVodLinksService({
    archives: directGameVods,
    pulseMatches: pulseMatchVods,
    withheldAccounts: (players) => withheldAccounts(deps.db, players),
    log: deps.logger,
  });
  // TikTok chat relay for the multichat overlay widget — one upstream
  // TikTok connection per streamer username, fanned out to every OBS
  // Browser Source over SSE. Constructed once so the connection pool
  // and its caps are process-global.
  const tiktokChatRelay = new TikTokChatRelay({ log: deps.logger });
  // Stream-studio state (highlight / poll / goals / recap) shared by
  // the dock and the multichat widget family, broadcast per token.
  // Live viewer counts for the dock — TTL-cached per channel, and it
  // reads TikTok's count off the relay connection above rather than
  // opening a second one.
  const multichatViewers = new MultichatViewersService({
    tiktokRelay: tiktokChatRelay,
    log: deps.logger,
  });
  const rivals = new RivalsService(deps.db, { users, pulse: new RivalsPulseService(pulseIntel), channels: playerChannels, viewers: multichatViewers, identities: playerIdentities });
  const multichatStudio = new MultichatStudioService(deps.db, { io: deps.io, overlayTokens });
  const multichatSounds = new MultichatSoundsService(deps.db);
  // users + overlayTokens let the service resolve the streamer's own
  // channel identities, so the broadcaster never headlines their own
  // supporter wall or oracle board.
  const multichatEngagement = new MultichatEngagementService(deps.db, {
    io: deps.io,
    users,
    overlayTokens,
  });
  // OverlayLiveService has no per-user state; constructed once and
  // shared across requests. It pulls from the same ``games`` /
  // ``opponents`` collections every other read service touches.
  // The ``gameDetails`` handle is what powers the scouting card's
  // phase forecast — the per-game ``macroBreakdown`` blob lives in
  // the detail store post-v0.4.3 cutover, not on the slim games row.
  // ``pulseMmr`` gives the rank widget the streamer's REAL current
  // league + tier from SC2Pulse instead of an MMR-threshold guess.
  const overlayLive = new OverlayLiveService(deps.db, {
    // One notes system: every reader shares one NotesService and its migration.
    notes: opponents.notes, gameDetails,
    pulseMmr,
    rivals,
    scoutingIdentities,
    scoutingForecast,
  });
  playerIdentities.onChanged = () => overlayLive.clearEnrichmentCache();
  // LiveGameBroker — in-process pub/sub for the agent → web SSE
  // bridge AND the agent → OBS overlay Socket.io fan-out.
  // Constructed once at app boot so every agent POST shares the
  // subscriber set with the user's web tabs. The broker also fans
  // each envelope out to every ``overlay:<token>`` room belonging to
  // the publishing user as ``overlay:liveGame`` — that's how the
  // hosted Browser Source widgets (OverlayWidgetClient) see pre-game
  // state without the agent having a Socket.io client of its own.
  //
  // The ``enrich`` hook lets the cloud add ``streamerHistory`` (H2H
  // / RIVAL tag / recent games / best-answer) to the envelope before
  // fan-out — see ``OverlayLiveService.enrichEnvelope`` for the
  // per-(user, opponent) cache and the rest of the rationale.
  // Without enrichment the scouting widget pre-game can only show
  // the opponent's identity + Pulse MMR; with it, the pre-game card
  // matches the post-game one.
  const opponentChannels = new OpponentChannelsCache(playerChannels);
  const liveGameBroker = new LiveGameBroker({
    io: deps.io,
    overlayTokens,
    logger: deps.logger,
    enrich: async (userId, envelope) => {
      const [enriched, channels] = await Promise.all([
        overlayLive.enrichEnvelope(userId, envelope),
        opponentChannels.forMatch(userId, envelope),
      ]);
      return { ...enriched, opponentChannels: channels };
    },
  });
  // A separate server gate defaults false. Merely configuring Twitch or saving
  // a user preference cannot activate these hooks. No environment is changed.
  const twitchAutomation = deps.db.twitchAutomationReceipts ? new TwitchAutomationService({
    enabled: deps.config.twitchAutomationEnabled === true,
    users, usersCollection: deps.db.users, integrations: platformIntegrations,
    receipts: new TwitchAutomationReceipts({ collection: deps.db.twitchAutomationReceipts }),
    provider: new TwitchAutomationProvider({ clientId: deps.config.platformIntegrations?.twitch?.clientId || "" }),
    isCurrent: (userId, envelope) => {
      const latest = liveGameBroker.latest(userId);
      return liveGameBroker.currentGameKey(userId) === envelope.gameKey && Boolean(latest && ["match_loading", "match_started", "match_in_progress"].includes(String(latest.phase)));
    },
  }) : null;
  // Nightbot/StreamElements custom-API lines (!opponent/!mmr/!build) —
  // the overlay token in the URL path is the credential, same trust
  // model as the OBS Browser Source.
  const seasons = new SeasonsService();
  const pulseBalance = new PulseBalanceStore({
    current: deps.db.pulseBalanceCurrent, daily: deps.db.pulseBalanceDaily, archive: deps.db.pulseBalanceArchive,
  });
  const chatStats = new ChatStatsService(deps.db, { seasons });
  const chatbot = new ChatbotService(deps.db, {
    overlayTokens,
    liveGameBroker,
    games,
    chatStats,
    guidesEnabled: deps.config.guidesEnabled,
    engagement: multichatEngagement,
    studio: multichatStudio,
    logger: deps.logger,
  });
  const chatCommands = new ChatCommandService({ chatbot, users, overlayTokens });
  // The bot that talks back IN chat (Twitch IRC). Reuses the
  // ChatbotService line composers for !mmr/!opponent/!build and the
  // engagement service for !rank + vote/XP ingest. Engagement
  // broadcasts flow back through the onEvent hook below so the bot
  // can announce Crystal Ball opens/settles and level-ups.
  const twitchChatBot = new TwitchChatBotService({
    db: deps.db,
    users,
    overlayTokens,
    engagement: multichatEngagement,
    chatbot,
    chatCommands,
    logger: deps.logger,
  });
  overlayTokens.rotation.onCompleted = (userId, from, to) => twitchChatBot.replaceOverlayToken(userId, from, to);
  multichatEngagement.onEvent = (token, msg) => {
    void twitchChatBot.handleEngagementEvent(token, msg).catch(() => {});
  };
  const youtubeStreaming = new YoutubeStreamingService({
    integrations: platformIntegrations,
    ledger: deps.db.youtubeCreateOperations ? buildYoutubeCreateLedger({ collection: deps.db.youtubeCreateOperations }) : null,
  });
  const streamChapters = new StreamChaptersService({
    games: deps.db.games, youtube: youtubeStreaming, enabled: deps.config.youtubeChaptersEnabled === true,
    receipts: deps.db.youtubeChapterReceipts ? new YoutubeChapterReceipts({ collection: deps.db.youtubeChapterReceipts }) : null,
  });
  const gameDesk = new GameDeskService({ users: deps.db.users, studio: multichatStudio, chapters: streamChapters,
    engagement: multichatEngagement, games, broker: liveGameBroker, channels: opponentChannels,
    tokens: overlayTokens, bot: twitchChatBot, io: deps.io, onSessionReset: owner => sessionHistory.invalidateForReset(owner), streams: delivery.streamReports });
  twitchChatBot.shoutoutLine = userId => gameDesk.shoutoutLine(userId);
  const streamSeries = new StreamSeriesService({ studio: multichatStudio, games: deps.db.games,
    tokens: overlayTokens, io: deps.io, onCompleted: async (token, series) => {
      await multichatEngagement._recordMomentAdmitted(token, { kind: "game-event",
        reason: `Series ${series.score.you > series.score.opponent ? "won" : "lost"} — Bo${series.format} vs ${series.opponentName}: ${series.score.you}–${series.score.opponent}` });
    } });
  chatbot.series = streamSeries;
  const streamGuardian = new StreamGuardianService({ io: deps.io });
  // Reconnect every enabled bot on boot — best-effort, non-blocking.
  void twitchChatBot.restoreAll();
  const aggregations = new AggregationsService(deps.db, { mmrExpectation, details: gameDetails });
  const sessionPolicy = new SessionPolicyService(deps.db, { revisions: aggregations.trendsRequests.revisions });
  aggregations.sessionPolicy = sessionPolicy;
  games.sessionPolicy = sessionPolicy; useSessionPolicy(sessionPolicy);
  const sessionHistory = new SessionHistoryService(deps.db, { sessionPolicy });
  const macroReport = new MacroReportService(deps.db);
  const streak = new StreakService(deps.db);
  const builds = new BuildsService(deps.db, { mmrExpectation, gameDetails });
  const buildsMmrStats = new BuildsMmrStatsService(deps.db);
  const catalog = new CatalogService(deps.db);
  // Eager-load the JSON catalog so the first build-order /
  // macro-breakdown request after a cold start gets a populated
  // ``isBuilding`` flag. Without this, the lookup hits the lazy load
  // path and returns null for every name on the first request — every
  // building then misclassifies as a unit and the Buildings roster
  // reads empty. Failure is non-fatal: ``parseBuildLogLines`` falls
  // through to the local KNOWN_BUILDING_NAMES set.
  Promise.resolve(catalog.catalog()).catch(() => {});
  const perGame = new PerGameComputeService(deps.db, {
    userRevision,
    catalog: catalog.catalogLookup(),
    gameDetails,
    users: deps.db.users,
  });
  const presetPolicies = new PresetPoliciesService(deps.db);
  const customBuilds = new CustomBuildsService(deps.db, {
    userRevision,
    presetPolicies,
    perGame,
    logger: deps.logger,
    onReclassified: (userId, result) => {
      gameExecution.invalidateForUser(userId);
      if (!deps.io) return;
      const changed = Number(result?.tagged || 0) + Number(result?.cleared || 0);
      if (changed > 0) {
        deps.io.to(`user:${userId}`).emit("games:changed", { count: changed, inserted: 0, bulk: true, reason: "reclassify" });
      }
    },
  });
  const gameExecution = new BuildExecutionService(deps.db, { perGame, builds, customBuilds });
  gameDetails.onBuildLogsChanged = (userId) => gameExecution.invalidateForUser(userId);
  const communityRevalidator = buildCommunityRevalidator({ url: deps.config.communityRevalidateUrl,
    secret: deps.config.communityRevalidateSecret, logger: deps.logger });
  const buildStudio = new AdminBuildStudioService(deps.db, { customBuilds, policies: presetPolicies,
    onCommunityChanged: communityRevalidator.notify });
  // Opponent-log recomputes replace data consumed by opponent-perspective
  // custom rules. Coalesce a fresh all-build pass after the detail write so a
  // scan that overlapped the write cannot silently complete on old details.
  perGame.onOpponentBuildOrderWritten = async (userId) => {
    const hasCustomBuilds = await deps.db.customBuilds.findOne(
      { userId, deletedAt: { $exists: false } },
      { projection: { _id: 1 } },
    );
    if (hasCustomBuilds) {
      await customBuilds.enqueueReclassifyAll(userId, {
        clearUnmatched: true,
      });
    }
  };
  // Build check-in: live records, the randomizer hold, the ingest bind and
  // per-game check-ins. Reads the live broker (declare window, roll reports)
  // and the detail store (suggestions on a single-game read).
  const buildIntents = new BuildIntentsService(deps.db, {
    userRevision,
    io: deps.io,
    liveGameBroker,
    perGame,
    logger: deps.logger,
  });
  const twitchRewards = deps.db.twitchRewardReceipts ? new TwitchRewardsService({
    users: deps.db.users, integrations: platformIntegrations,
    receipts: new TwitchRewardReceipts(deps.db.twitchRewardReceipts),
    provider: new TwitchRewardProvider(new TwitchAutomationProvider({ clientId: deps.config.platformIntegrations?.twitch?.clientId || "" })),
    actions: new TwitchRewardActions({ users, tokens: overlayTokens, studio: multichatStudio, customBuilds, buildIntents, broker: liveGameBroker, io: deps.io }),
  }) : null;
  const twitchRaids = createTwitchRaids({ db: deps.db, config: deps.config, integrations: platformIntegrations, liveStreams }), twitchAdBreaks = createTwitchAdBreaks({ db: deps.db, config: deps.config, integrations: platformIntegrations, io: deps.io, broker: liveGameBroker });
  const twitchClips = createTwitchGameClips({ ...deps, integrations: platformIntegrations });
  // A changed build needs fresh options for the next check-in.
  customBuilds.onDefinitionsChanged = (userId) => {
    buildIntents.invalidateOptions(userId);
    gameExecution.invalidateForUser(userId);
  };
  // A check-in rewrites a game's effective build, which build goals count.
  buildIntents.notifier.onGamesChanged = (userId) => { gameExecution.invalidateForUser(userId); playerGoals.invalidateForUser(userId); };
  const strategyPhases = new StrategyPhasesService(deps.db, { perGame });
  const ghostExamples = new GhostExamplesService({ db: deps.db, gameDetails });
  const ghostReferences = new GhostReferencesService({ db: deps.db, gameDetails });
  const ghostConfig = new GhostConfigService({ db: deps.db, overlayTokens, io: deps.io });
  const practice = new PracticeLogService(deps.db, { gameDetails });
  const macroBackfill = new MacroBackfillService(deps.db, { io: deps.io });
  const reanalysis = new ReanalysisService({ db: deps.db, io: deps.io, pairings, notifications, logger: deps.logger });
  const replaySync = new ReplaySyncPlanner(deps.db, { pairings, replayFiles });
  const groupLayoutBackfill = archivedLayout ? new GroupLayoutBackfill({
    db: deps.db, reader: archivedLayout, logger: deps.logger, sync: replaySync,
  }) : null;
  const imports = new ImportService(deps.db, { io: deps.io, notifications, logger: deps.logger });
  const spatial = new SpatialService(deps.db);
  // The GitHub feed makes an `agent-v*` tag push a complete release:
  // the updater's /v1/agent/version poll then sees the newest GitHub
  // release even when nobody ran the manual POST /v1/agent/releases
  // publish. Repo defaults to this monorepo; override or disable via
  // env for forks / air-gapped deploys.
  const githubReleaseRepo =
    process.env.AGENT_RELEASE_GITHUB_REPO || "ReSpOnSeSC2/sc2tools";
  const [ghOwner, ghRepo] = githubReleaseRepo.split("/");
  // Off under jest (NODE_ENV=test) so route tests never fetch the live
  // GitHub API; AGENT_RELEASE_GITHUB_FALLBACK=on re-enables for a test
  // that wants the real feed, "off" force-disables it in production.
  const githubFallbackSetting = process.env.AGENT_RELEASE_GITHUB_FALLBACK || "";
  const githubFeedEnabled =
    githubFallbackSetting === "on" ||
    (githubFallbackSetting !== "off" && process.env.NODE_ENV !== "test");
  const githubFeed =
    !githubFeedEnabled || !ghOwner || !ghRepo
      ? null
      : new GithubReleaseFeed({
          owner: ghOwner,
          repo: ghRepo,
          token: process.env.GITHUB_TOKEN || null,
          logger: deps.logger,
        });
  const agentVersion = new AgentVersionService(deps.db, { githubFeed });
  pairings.onHeartbeat = async (userId, metadata) => {
    if (typeof metadata.version !== "string") return;
    const release = await agentVersion.latest({ platform: /mac/i.test(metadata.os) ? "macos" : /linux/i.test(metadata.os) ? "linux" : "windows" });
    if (!release?.minSupportedVersion || compareVersions(metadata.version, release.minSupportedVersion) >= 0) return;
    await notifications.notify(userId, { kind: "agent.update_required", title: `Update SC2 Tools Agent to ${release.minSupportedVersion}`,
      body: "Your desktop app needs an update to keep syncing.", href: "/download",
      groupKey: `agent-update:${release.minSupportedVersion}`, eventKey: `agent-update:${release.minSupportedVersion}` });
  };
  const jobLedger = new JobLedger({ db: deps.db, adminEvents });
  const adminAudit = new AdminAuditService({ db: deps.db });
  const siteStats = new SiteStatsService(deps.db, {
    secret: deps.config.serverPepper, logger: deps.logger,
    guidesEnabled: deps.config.guidesEnabled, reviewsEnabled: deps.config.reviewsEnabled === "on",
  });
  // Ingest captures pseudonymous guide inputs. Only an admin runs the backfill.
  const guideSamples = new GuideSamplesService(deps.db, {
    pepper: deps.config.serverPepper,
    logger: deps.logger,
  });
  // Personal goals and the Targets card's timing tables + personal side.
  const { playerGoals, leagueTimingPercentiles, leagueTargets } = buildProgressServices(deps, notifications, gameDetails);
  const guideSamplesBackfill = buildGuideSamplesBackfillJob({
    db: deps.db,
    guideSamples,
    gameDetails,
    logger: deps.logger,
  });
  // server.js schedules guide stats when enabled. Admins can also recompute them.
  const guideStats = new GuideStatsService(deps.db, { logger: deps.logger });
  const { guideFreshness, discordBuildCache, revalidateGuides } = makeGuideRefresh(deps);
  const guideStatsJob = buildGuideStatsRecomputeJob({
    jobLedger, enabled: deps.config.guidesEnabled,
    db: deps.db,
    guideStats,
    logger: deps.logger,
    revalidate: revalidateGuides,
  });
  // SC2 Tools Guides build-order videos from the site owner's YouTube
  // channel (committed snapshot + RSS sync). The sync job is built here
  // but only started by server.js (GUIDES_ENABLED + a channel id).
  const guideVideos = deps.guideVideos || new GuideVideosService(deps.db, {
    channelId: deps.config.guidesYoutubeChannelId || null,
    channelUrl: deps.config.guidesYoutubeChannelUrl || null,
    playlists: {
      twelveWorker: deps.config.guidesYoutubePlaylist12Worker || null,
      eightWorker: deps.config.guidesYoutubePlaylist8Worker || null,
    },
    logger: deps.logger,
  });
  const guideVideosJob = buildGuideVideosSyncJob({ guideVideos, revalidate: revalidateGuides, logger: deps.logger, jobLedger, enabled: deps.config.guidesEnabled });
  // SC2 Tools Guides read layer (public /v1/guides, routes/guides.js) and
  // the admin-edited coach's notes it shows (routes/adminGuides.js).
  const guideNotes = new GuideNotesService(deps.db);
  const guides = new GuidesService(deps.db, { guideNotes, guideVideos, logger: deps.logger });
  const gdpr = new GdprService(deps.db, {
    calendarFeed: delivery.calendarFeed,
    beginDeviceMutation: (userId) => pairings.beginLivenessMutation(userId),
    userRevision,
    siteStats,
    opponents,
    logger: deps.logger,
    // Store-aware heavy-blob deleter: without it, delete-account and
    // wipe-history leave R2 objects behind when GAME_DETAILS_STORE=r2.
    gameDetails,
    replayFiles,
    playbackArtifacts,
    customBuilds,
    guideSamples,
    identityDeletions,
    overlayTokens,
    io: deps.io,
  });
  identityDeletions.retryDataPurge = (userId, clerkUserId) => gdpr.deleteAll(userId, { clerkUserId });
  const community = new CommunityService(deps.db, {
    slugSecret: deps.config.serverPepper,
    notifications,
    onPublicChanged: communityRevalidator.notify,
  });
  gdpr.onCommunityChanged = userId => community.invalidateForUser(userId);
  gdpr.backups = new UserBackupsService(deps.db, { gdpr, userRevision, store: deps.userBackupsStore || buildUserBackupsStore(deps.config), logger: deps.logger });
  const dataRepairs = new DataRepairsService(deps.db, { gdpr, notifications, logger: deps.logger });
  // Canonical player profiles reuse existing aggregate services. Privacy
  // settings live on the user row (ordinary export/erasure, never restored
  // from snapshots); legacy named authors retain only their existing scope.
  const publicProfile = new PublicProfileService(deps.db, {
    community,
    aggregations,
    builds,
  });
  const publicPlayers = new PublicPlayerService(deps.db, { community, profile: publicProfile, aggregations, builds, replayLibrary, seasons });
  const publicPlayerPreferences = new PublicPlayerPreferencesService(deps.db, { community, onPublicChanged: communityRevalidator.notify, resolveLegacy: (userId) => publicPlayers.resolve(userId) });
  users.publicPlayerIdentity = (userId) => publicPlayers.identity(userId);
  const gameMoments = new GameMomentsService(deps.db, { users, tokens: overlayTokens, channels: opponentChannels,
    seasons, engagement: multichatEngagement, bot: twitchChatBot, notifications, io: deps.io, logger: deps.logger });
  const arcade = new ArcadeService(deps.db, { games, gameDetails });
  // Replay Review Exchange (docs/reviews.md). Built unconditionally —
  // REVIEWS_ENABLED only gates the routes — so GDPR export/deletion and
  // wipes always cover review data. ``reviewSeasonWindowStart`` is a
  // test-injected stand-in so suites never reach live SC2Pulse.

  // ``pulse`` reads each reviewer account's current-season league
  // (Grandmaster is a region's top 200, not an MMR line). Tests inject a
  // PulseMmrService with fetch disabled, or a stand-in.
  const reviewerReputation = new ReviewerReputationService(deps.db, {
    seasons,
    seasonWindowStart: deps.reviewSeasonWindowStart,
    pulse: pulseMmr,
    logger: deps.logger,
  });
  const reviews = new ReviewsService(deps.db, {
    replayLibrary,
    perGame,
    playbackArtifacts,
    reputation: reviewerReputation,
    notifications,
    community,
    replayFiles,
    logger: deps.logger,
  });
  gdpr.reviews = reviews;
  publicProfile.reviewerReputation = reviewerReputation;
  for (const [kind, handlers] of Object.entries(reviews.moderationTargets())) {
    community.registerReportTarget(kind, handlers);
  }
  // Stats-ticker fun-facts pool — career stats, records, and trivia
  // for the overlay's scrolling bottom line. Composes the fingerprint,
  // arcade unit trivia, and season catalog as best-effort extras; the
  // core pool only needs the games collection. TTL-cached per user.
  const tickerFacts = new TickerFactsService(deps.db, {
    skillFingerprint,
    arcade,
    seasons,
  });
  // AdminService composes db + gdpr; deliberately near the bottom so
  // its dependencies are already constructed.
  const admin = new AdminService({
    db: deps.db,
    adminIds: () => [...adminClerkIds],
    gdpr,
    infrastructureUsage,
    attentionQueues: { community, playerIdentities, playerChannels, adminEvents },
  });
  const adminInsights = buildAdminInsightServices(deps.db, pulseDirectory, mmrExpectation, gameDetails, presetPolicies, deps.config.serverPepper);
  const { adminGlobalTrends } = adminInsights;
  // Atlas Cloud Backup health + in-app snapshot counts for /admin/health;
  // server.js runs the hourly stale-backup alert against the same cache.
  const backupStatus = new BackupStatusService({
    db: deps.db,
    atlasClient,
    adminEvents,
    logger: deps.logger,
  });
  // Google Analytics 4 reader for the admin Analytics tab. Pure
  // adapter over the GA4 Data API; ``config.analytics.enabled`` is
  // false when GA isn't wired up, in which case the routes return a
  // "not configured" payload instead of calling Google.
  const analytics = new AnalyticsService({
    logger: deps.logger,
    config: deps.config.analytics || {
      enabled: false,
      propertyId: null,
      credentials: null,
      keyFile: null,
    },
  });
  const invalidatePrivateGameCaches = (/** @type {string} */ userId) => {
    games.invalidateForUser(userId);
    // Each owner-aware invalidator fences late in-flight cache completion.
    for (const service of [overlayLive, rivals, gameContext, gameExecution, tickerFacts, chatStats, aggregations.trendsRequests, streamSeries, playerGoals, spatial]) {
      service.invalidateForUser(userId);
    }
    adminGlobalTrends.queries.clear(); adminGlobalTrends.history.invalidate();
  };
  gdpr.onGamesChanged = invalidatePrivateGameCaches;
  const retireSessionPolicy = (/** @type {string} */ owner) => {
    sessionPolicy.invalidate(owner); games.invalidateSessionPolicy(owner);
    aggregations.trendsRequests.invalidateForUser(owner);
  };
  users.userRevision = userRevision; users.onSessionPolicyChanged = retireSessionPolicy;
  overlayTokens.userRevision = userRevision; overlayTokens.onSessionPolicyChanged = retireSessionPolicy;
  gdpr.onSessionPolicyChanged = retireSessionPolicy;
  if (userRevision.enabled) userRevision.addInvalidator((owner) => {
    if (owner !== null) retireSessionPolicy(owner);
    else {
      sessionPolicy.invalidateAll(); games.invalidateSessionPolicy(null);
      // A missing owner in an enrichment row cannot leave an old inner join.
      aggregations.trendsRequests.pending.clear(); aggregations.trendsRequests.completed.clear();
      aggregations.trendsRequests.revisions.clear();
    }
  });
  const gameControls = new GameControlsService(deps.db, { gdpr, onChanged: async (userId) => {
    invalidatePrivateGameCaches(userId); community.invalidateForUser(userId);
    deps.io?.to(`user:${userId}`).emit("games:changed", { count: 1, inserted: 0, bulk: false, reason: "game-control" });
  } });
  return withOwnerDataServices({
    gameStatsWrites: games.gameStatsWrites,
    userRevision, userCache, sessionPolicy, sessionHistory, jobLedger, adminAudit, gameControls, gameMoments, twitchAutomation, twitchRewards, twitchRaids, twitchAdBreaks, twitchClips, chatStats, chatCommands,
    privateSearch,
    users,
    activation, notes: /** @type {import('./services/notes').NotesService} */ (opponents.notes),
    opponents,
    opponentIdentityMatcher,
    rivals,
    games,
    browserIngestQuota,
    replayLibrary,
    gameVods,
    gameDetails,
    replayFiles,
    browserUploadCors,
    playbackArtifacts,
    infrastructureUsage,
    customBuilds,
    buildIntents,
    presetPolicies,
    buildStudio,
    ghostExamples,
    ghostReferences,
    ghostConfig, practice,
    pairings,
    overlayTokens,
    platformIntegrations,
    overlayLive,
    liveGameBroker,
    tiktokChatRelay,
    multichatStudio,
    gameDesk,
    youtubeStreaming,
    streamChapters,
    streamSeries,
    streamGuardian,
    multichatSounds,
    multichatEngagement,
    multichatViewers,
    aggregations,
    macroReport,
    streak,
    builds,
    strategyPhases,
    buildsMmrStats,
    catalog,
    perGame,
    macroBackfill,
    reanalysis,
    replaySync,
    groupLayoutBackfill,
    imports,
    spatial,
    agentVersion,
    siteStats,
    gdpr,
    identityDeletions,
    dataRepairs,
    community,
    seasons,
    pulseBalance,
    arcade,
    tickerFacts,
    twitchChatBot,
    admin,
    ...adminInsights,
    adminEvents,
    backupStatus,
    analytics,
    pulseMmr,
    pulseIntel,
    pulseLinks, accountRecords,
    leaguePercentiles,
    playerGoals, leagueTimingPercentiles, leagueTargets,
    mmrExpectation,
    gameContext,
    gameExecution,
    fingerprintPopulationCalibration,
    skillFingerprint,
    ladderMeta,
    liveStreams,
    proBoard,
    scoutingIdentities,
    scoutingForecast,
    guideSamples,
    guideSamplesBackfill,
    guideStats,
    guideStatsJob,
    discordBuildCache,
    revalidateGuides,
    guideFreshness,
    guideVideos,
    guideVideosJob,
    guideNotes,
    guides,
    publicProfile,
    publicPlayers,
    publicPlayerPreferences,
    streamViewer: new StreamViewerService(deps.db),
    chatbot,
    pulseDirectory,
    playerChannels,
    playerIdentities,
    notifications, ...delivery,
    supportMessages,
    announcements,
    humdingers,
    reviewerReputation,
    reviews, gameShares: new GameSharesService(deps.db, { replayLibrary, perGame, playbackArtifacts, leaguePercentiles, logger: deps.logger }),
  }, deps, gameDetails);
}

/** @template {Record<string, any>} T
 * @param {T} services @param {AppDeps} deps
 * @param {import('./services/gameDetails').GameDetailsService} gameDetails
 */
function withOwnerDataServices(services, deps, gameDetails) {
  return {
    ...services,
    buildOrderExport: new BuildOrderExportService(deps.db, { gameDetails, pepper: deps.config.serverPepper }),
    supporterWall: new SupporterWallService(deps.db),
  };
}

/**
 * @param {import('express').Express} app
 * @param {AppDeps} deps
 * @param {import('express').RequestHandler} auth
 * @param {import('./services/siteStats').SiteStatsService} siteStats
 */
function mountLimitedPublicRoutes(app, deps, auth, siteStats) {
  // These routes own their admission limits and body parsers.
  app.use(SERVICE.ROUTE_PREFIX, buildSiteStatsRouter({ siteStats, auth }));
  app.use(SERVICE.ROUTE_PREFIX, buildMatchRoomsRouter(new MatchRoomsService(deps.db.matchRooms)));
  app.use(SERVICE.ROUTE_PREFIX, buildDailyCrowdRouter(new DailyCrowdService(deps.db.dailyTally)));
}

/**
 * @param {import('express').Express} app
 * @param {AppDeps} deps
 * @param {import('express').RequestHandler} auth
 * @param {import('./services/siteStats').SiteStatsService} siteStats
 * @param {ReturnType<typeof createDiscordBuildCache>} discordBuildCache
 */
function applyBaseMiddleware(app, deps, auth, siteStats, discordBuildCache) {
  app.use(replayDownloadBatchNoStore, privateSearchNoStore, privateSearchRequestScope);
  app.use((req, res, next) => {
    if (isStreamViewerRequest(req.originalUrl)) res.set("Cache-Control", "private, no-store");
    next();
  });
  app.use(helmet());
  app.use(
    cors({
      origin: pickCorsOrigin(deps.config.corsAllowedOrigins),
      maxAge: 600,
      credentials: false,
      // Cross-origin JS can only read CORS-safelisted response headers
      // unless they are exposed. The browser importer honours Retry-After
      // on 503 replay_ingest_busy / 408 / 429 instead of guessing a backoff.
      exposedHeaders: ["Retry-After", "X-Export-Truncated", "Content-Disposition", "ETag", "X-Export-Has-More", "X-Export-Continuation-Token"],
    }),
  );
  app.use(buildAccessLogger(deps.logger));
  // Discord verifies the original bytes before parsing and has a dedicated
  // admission bucket. No browser or account context is needed here.
  app.use(SERVICE.ROUTE_PREFIX, buildDiscordInteractionsRouter(deps.config.discordInteractions, discordBuildCache));
  app.use(requestId);
  mountLimitedPublicRoutes(app, deps, auth, siteStats);
  const isSignedProviderWebhook = (/** @type {import('express').Request} */ req) =>
    req.method === "POST"
    && (
      req.path === `${SERVICE.ROUTE_PREFIX}/webhooks/twitch/eventsub`
      || req.path === `${SERVICE.ROUTE_PREFIX}/webhooks/kick/events`
    );
  // Twitch and Kick delivery hosts are shared by many broadcasters. Give
  // signed, body-bounded webhook paths their own generous admission bucket so
  // a legitimate provider burst cannot consume the generic browser/API limit.
  app.use(
    rateLimit({
      windowMs: 60 * 1000,
      max: 3_000,
      standardHeaders: true,
      legacyHeaders: false,
      skip: (/** @type {import('express').Request} */ req) =>
        !isSignedProviderWebhook(req),
    }),
  );
  // Reject request-rate bursts before allocating/parsing JSON bodies. The
  // replay-specific gate below separately bounds expensive in-flight work.
  app.use(
    rateLimit({
      windowMs: 60 * 1000,
      max: deps.config.rateLimitPerMinute,
      standardHeaders: true,
      legacyHeaders: false,
      skip: isSignedProviderWebhook,
    }),
  );
  // Verify the real credential before a replay body can occupy the sole
  // pre-parser admission slot. A fake Bearer can no longer slow-stream for
  // the body timeout and deny every paired agent. The games router verifies
  // again after parsing, keeping this early gate independent of route state.
  app.use((req, res, next) => {
    if (!isLargeAuthenticatedJson(req) && !isCoachingStateJson(req)) {
      next();
      return;
    }
    auth(req, res, next);
  });
  // Admit memory-heavy replay ingestion BEFORE parsing its multi-megabyte
  // JSON body. Excess batches get a retryable 503 and are durably requeued by
  // the agent instead of waiting here with parsed payloads retained in RAM.
  app.use(
    buildReplayIngestAdmission({
      maxActive: deps.config.replayIngestMaxActive,
      maxBodyBytes: LIMITS.REQUEST_BODY_BYTES,
      matchRequest: isLargeAuthenticatedJson,
      logger: deps.logger,
    }),
  );
  // Only the authenticated, one-at-a-time replay route may parse a 5 MiB
  // body. Every ordinary endpoint gets a much smaller ceiling; otherwise an
  // unauthenticated client could open many parallel 5 MiB JSON requests to an
  // unrelated route and fill the V8 heap before route auth ever ran.
  const replayJson = express.json({ limit: REPLAY_JSON_LIMIT, verify: (req, _res, body) => {
    if (req.method === "PUT" && /\/map-playback\/artifacts\//.test(req.url || "")) {
      /** @type {import("http").IncomingMessage & {playbackRawBody?: Buffer}} */ (req).playbackRawBody = body;
    }
  } });
  const coachingJson = express.json({ limit: COACHING_JSON_LIMIT });
  const ordinaryJson = express.json({ limit: DEFAULT_JSON_LIMIT, verify: captureSignedWebhookRawBody });
  app.use(buildReplayDownloadBatchJsonParser(), buildPrivateSearchJsonParser(), buildSyncActionJsonParser());
  app.use((req, res, next) => {
    if (isPrivateSearchRequest(req) && req.method !== "POST") { next(); return; }
    const parser = isLargeAuthenticatedJson(req)
      ? replayJson
      : isCoachingStateJson(req)
        ? coachingJson
        : ordinaryJson;
    parser(req, res, next);
  });
}

/** @param {AppDeps} deps */
function makeGuideRefresh(deps) {
  const guideFreshness = new GuideFreshnessService(deps.db);
  const discordBuildCache = createDiscordBuildCache(deps.config, deps.db.guideStats, deps.logger);
  const revalidateGuidePages = buildGuideRevalidator({
    url: deps.config.guidesRevalidateUrl || null,
    secret: deps.config.guidesRevalidateSecret || null,
    logger: deps.logger,
  });
  const revalidateGuides = async () => {
    discordBuildCache?.invalidate();
    const result = await revalidateGuidePages();
    if (result.ok) {
      try {
        await guideFreshness.markChanged();
      } catch {
        deps.logger.warn("guide_revision_write_failed");
      }
    }
    return result;
  };
  return { guideFreshness, discordBuildCache, revalidateGuides };
}

/** @param {import("pino").Logger} logger */
function buildAccessLogger(logger) {
  return pinoHttp({
    logger,
    customProps: () => ({ service: SERVICE.NAME }),
    // Keep credentials and path-carried tokens out of operational logs.
    wrapSerializers: false,
    serializers: { req: sanitiseRequestForLog, res: sanitiseResponseForLog },
    autoLogging: { ignore: (/** @type {import("http").IncomingMessage} */ req) => {
      const { res, originalUrl } = /** @type {import("express").Request} */ (req);
      if (isDiscordInteractionsRequest(originalUrl || req.url)) return true;
      return req.method === "GET" && res?.statusCode === 204
        && /^\/v1\/match-rooms\//iu.test(originalUrl || "");
    } },
  });
}

/**
 * Register only synchronous, identifier-free occupancy readers. Keeping the
 * adapters here lets services use gate-specific method names without widening
 * their public response contracts.
 *
 * @param {import('./services/runtimeCapacity').RuntimeCapacityRegistry | undefined} registry
 * @param {Record<string, any>} services
 */
function registerRuntimeCapacityProviders(registry, services) {
  if (!registry) return;
  const providers = {
    privateSearch: services.privateSearch?.capacity
      ? () => services.privateSearch.capacity.capacitySnapshot()
      : null,
    pulse: services.pulseMmr?.capacitySnapshot
      ? () => services.pulseMmr.capacitySnapshot()
      : null,
    session: services.games?.capacitySnapshot
      ? () => services.games.capacitySnapshot()
      : null,
    customReclassification: services.customBuilds?.capacitySnapshot
      ? () => services.customBuilds.capacitySnapshot()
      : null,
    overlayTokens: services.overlayTokens?.capacitySnapshot
      ? () => services.overlayTokens.capacitySnapshot()
      : null,
    multichatViewers: services.multichatViewers?.capacitySnapshot
      ? () => services.multichatViewers.capacitySnapshot()
      : null,
    opponentProfiles: services.opponents?.profileAnalysisCapacitySnapshot
      ? () => services.opponents.profileAnalysisCapacitySnapshot()
      : null,
    overlayEnrichment: services.overlayLive?.enrichmentCapacitySnapshot
      ? () => services.overlayLive.enrichmentCapacitySnapshot()
      : null,
    gameDetailsHeavyIo: services.gameDetails?.bulkReadCapacitySnapshot
      ? () => services.gameDetails.bulkReadCapacitySnapshot()
      : null,
  };
  for (const [name, provider] of Object.entries(providers)) {
    if (provider) registry.register(name, provider);
  }
}

/**
 * Public-bundle routers whose reads are scoped grants to one game.
 *
 * - Replay Review Exchange: public review pages, the board and the scoped
 *   per-game analysis grant are unauthenticated by design (the asker opted
 *   in); writes apply auth per route.
 * - Game share links: public reads by token (no account), owner
 *   management with per-route auth.
 *
 * @param {import('express').Express} app
 * @param {ReturnType<typeof makeServices>} services
 * @param {{auth: import('express').RequestHandler, isAdmin: (req: import('express').Request) => boolean, rollout: "off" | "admins" | "on"}} opts
 */
function mountScopedGrants(app, services, { auth, isAdmin, rollout }) {
  app.use(SERVICE.ROUTE_PREFIX, buildReviewsRouter({ reviews: services.reviews, reputation: services.reviewerReputation, auth, isAdmin, rollout }));
  app.use(SERVICE.ROUTE_PREFIX, buildGameSharesRouter({ gameShares: services.gameShares, auth }));
}

/** @param {import('express').Express} app
 * @param {AppDeps} deps @param {ReturnType<typeof makeServices>} services
 * @param {Set<string>} adminClerkIds @param {import('express').RequestHandler} auth
 * @param {(req: import('express').Request) => boolean} isAdmin */
function mountAdminRoutes(app, deps, services, adminClerkIds, auth, isAdmin) {
  // Public, k-floored /definitions trust lines; before any router that
  // applies auth to every /v1 path it sees.
  app.use(SERVICE.ROUTE_PREFIX, buildClassifierTrustRouter(services.classifierQuality));
  // Operational admin router — gated on isAdmin(req) inside the
  // router. Mounted alongside the rest of the v1 prefix so
  // /v1/admin/* shares CORS, rate-limit, and JSON parsing config.
  app.use(
    SERVICE.ROUTE_PREFIX,
    buildAdminRouter({
      replaySync: services.replaySync,
      buildStudio: { studio: services.buildStudio, policies: services.presetPolicies },
      classifierQuality: services.classifierQuality,
      announcements: services.announcements,
      humdingers: services.humdingers,
      supportMessages: services.supportMessages,
      jobLedger: services.jobLedger, adminAudit: services.adminAudit,
      protectedAdminIds: deps.config.adminUserIds || [],
      protectedAdminEmails: deps.config.adminEmails || [],
      onAdminRevoked: (clerkId) => { adminClerkIds.delete(clerkId); },
      pairings: services.pairings, agentVersion: services.agentVersion,
      userCache: services.userCache,
      outboundBandwidth: deps.outboundBandwidth,
      replayArchiveEnabled: deps.config.replayFilesStore === "r2",
      admin: services.admin,
      adminGlobal: services.adminGlobal,
      adminGlobalTrends: services.adminGlobalTrends,
      adminEvents: services.adminEvents,
      backupStatus: services.backupStatus,
      analytics: services.analytics,
      gdpr: services.gdpr,
      games: services.games,
      opponents: services.opponents,
      perGame: services.perGame,
      users: services.users,
      auth,
      isAdmin,
      // Push freshly-granted admins into the live allowlist so their
      // next request is authorized without waiting for a restart.
      onAdminGranted: (clerkUserId) => {
        if (clerkUserId) adminClerkIds.add(clerkUserId);
      },
      gameDetailsStoreKind: deps.config.gameDetailsStore,
      replayFilesStoreKind: deps.config.replayFilesStore,
      browserUploadCors: services.browserUploadCors,
      guideNotes: services.guideNotes,
      guides: services.guides,
      guideStats: services.guideStats,
      guideStatsJob: services.guideStatsJob,
      revalidateGuides: services.revalidateGuides,
      guideSamplesBackfill: services.guideSamplesBackfill,
      guideVideos: services.guideVideos,
    }),
  );
}

/**
 * @param {import('express').Express} app
 * @param {AppDeps} deps
 * @param {ReturnType<typeof makeServices>} services
 * @param {import('./services/clerkClient').ClerkClient} clerk
 * @param {Set<string>} adminClerkIds live admin set — see buildApp docs.
 * @param {import('express').RequestHandler} auth
 */
function mountRoutes(app, deps, services, clerk, adminClerkIds, auth) {
  app.use(SERVICE.ROUTE_PREFIX, buildPrivateSearchRouter({ privateSearch: services.privateSearch, auth }));
  app.use(SERVICE.ROUTE_PREFIX, buildAnnouncementsRouter({ announcements: services.announcements }));
  app.use(SERVICE.ROUTE_PREFIX, buildHumdingersRouter({ humdingers: services.humdingers, auth }));

  // Public routers (no `router.use(auth)` — public endpoints OR per-route
  // auth) MUST mount before any auth-using router. Express runs every
  // mounted router in order, and each auth-using router's top-level
  // `router.use(auth)` fires for ANY request entering /v1 — including
  // ones the auth-using router won't even handle. Mounting public routes
  // first short-circuits before those auth-eager middlewares get a turn.
  app.use(SERVICE.ROUTE_PREFIX, buildHealthRouter({ db: deps.db }));
  app.use(SERVICE.ROUTE_PREFIX, adminAuditMiddleware(services.adminAudit, (req) => isAdmin(req)));
  app.use(
    SERVICE.ROUTE_PREFIX,
    buildInfrastructureCostsRouter({
      infrastructureUsage: services.infrastructureUsage,
    }),
  );
  // Prometheus scrape endpoint. Mounted only when METRICS_TOKEN is
  // configured (the route enforces the bearer token itself).
  if (deps.config.metricsToken) {
    app.use(
      SERVICE.ROUTE_PREFIX,
      buildMetricsRouter({
        token: deps.config.metricsToken,
        liveGameBroker: services.liveGameBroker,
        guideSamples: services.guideSamples,
        userCache: services.userCache,
      }),
    );
  }
  app.use(SERVICE.ROUTE_PREFIX, buildSeasonsRouter({ seasons: services.seasons }));
  app.use(SERVICE.ROUTE_PREFIX, buildPulseBalanceRouter({ pulseBalance: services.pulseBalance }));
  // Public, corpus-wide, k-anonymous meta report (no user data) — read
  // by the web's Ladder Pulse without a token; mounts with the public
  // routers.
  app.use(
    SERVICE.ROUTE_PREFIX,
    buildLadderMetaRouter({ ladderMeta: services.ladderMeta }),
  );
  // Live streams, the ladder VOD finder and the pros board: public, server-cached, gates off by default.
  mountLiveLadderRoutes(app, SERVICE.ROUTE_PREFIX, { deps, services });
  // SC2 Tools Guides — public, SEO-facing build guides over the nightly
  // guide_stats aggregate. No router-level auth (only /guides/me/* applies
  // it per route); every /guides path 404s while GUIDES_ENABLED is off.
  app.use(
    SERVICE.ROUTE_PREFIX,
    buildGuidesRouter({
      guides: services.guides,
      guideFreshness: services.guideFreshness,
      guideSamples: services.guideSamples,
      auth,
      enabled: Boolean(deps.config.guidesEnabled),
    }),
  );
  // Chat-bot lines — PUBLIC bundle (Nightbot's urlfetch can't send
  // headers; the overlay token in the path is the credential).
  app.use(
    SERVICE.ROUTE_PREFIX,
    buildChatbotRouter({ chatbot: services.chatbot, commands: services.chatCommands, logger: deps.logger }),
  );
  const platformChat = mountChatCommandsOwnerRoutes(app, SERVICE.ROUTE_PREFIX, auth, services);
  app.use(
    SERVICE.ROUTE_PREFIX,
    buildChatBotSettingsRouter({
      auth,
      users: services.users,
      twitchChatBot: services.twitchChatBot,
    }),
  );
  // Map minimaps (used by <img src> in the SPA). MUST sit with the
  // public routers — bearer tokens can't be attached to image
  // requests. See routes/mapImage.js for details.
  app.use(
    SERVICE.ROUTE_PREFIX,
    buildMapImageRouter({ catalog: services.catalog }),
  );
  app.use(
    SERVICE.ROUTE_PREFIX,
    buildAgentVersionRouter({
      adminAudit: services.adminAudit,
      announcements: services.announcements,
      agentVersion: services.agentVersion,
      adminToken: deps.config.agentReleaseAdminToken,
      adminEvents: services.adminEvents,
    }),
  );
  // devicePairings has unauth /start and /:code (the agent has no token
  // yet) plus auth-required /claim and /devices. Per-route auth inside
  // the router handles both — it just needs to mount with the public
  // routers so the unauth'd endpoints aren't intercepted upstream.
  app.use(
    SERVICE.ROUTE_PREFIX,
    buildDevicePairingsRouter({ pairings: services.pairings, overlayTokens: services.overlayTokens, auth }),
  );
  // Official OAuth callbacks + signed platform webhooks must remain in the
  // public bundle. Account management paths apply Clerk auth per route.
  app.use(
    SERVICE.ROUTE_PREFIX,
    buildPlatformIntegrationsRouter({
      integrations: services.platformIntegrations,
      rewards: services.twitchRewards,
      auth,
      logger: deps.logger,
      returnUrl: deps.config.platformIntegrations?.returnUrl,
    }),
  );
  app.use(SERVICE.ROUTE_PREFIX, buildAgentStreamingRouter({
    auth,
    integrations: services.platformIntegrations,
    streamingTitles: new StreamingTitlesService({ integrations: services.platformIntegrations }),
    streamingChannel: new StreamingChannelService({ integrations: services.platformIntegrations }),
    streamGuardian: services.streamGuardian, engagement: services.multichatEngagement, overlayTokens: services.overlayTokens,
    titleSession: (userId, gameId) => require("./services/streamTitleSession").streamTitleSession(
      deps.db, services.games, userId, () => services.liveGameBroker.latest(userId), gameId, services.scoutingIdentities,
      {
        hasActiveSeries: (owner) => services.streamSeries.hasActive(owner),
        ladderMaps: async () => {
          const pool = await services.seasons?.ladderMapPool?.get();
          return pool ? [...pool.maps, ...pool.teamMaps] : [];
        },
      },
    ),
  }));
  if (services.twitchRewards) app.use(SERVICE.ROUTE_PREFIX, buildTwitchRewardsRouter({ auth, rewards: services.twitchRewards }));
  if (services.twitchAutomation) app.use(SERVICE.ROUTE_PREFIX, buildTwitchAutomationRouter({
    auth, automation: services.twitchAutomation, tokens: services.overlayTokens, raids: services.twitchRaids, ads: services.twitchAdBreaks,
    status: new TwitchAutomationStatus({ automation: services.twitchAutomation, broker: services.liveGameBroker }),
  }));
  if (services.twitchClips) app.use(SERVICE.ROUTE_PREFIX, buildTwitchGameClipsRouter({ auth, clips: services.twitchClips, tokens: services.overlayTokens }));
  app.use(SERVICE.ROUTE_PREFIX, buildYoutubeStreamingRouter({
    auth,
    youtubeStreaming: services.youtubeStreaming,
  }));
  // SC2TOOLS_ADMIN_USER_IDS is a CSV of *Clerk* user IDs (the
  // `user_xxx` strings from the Clerk dashboard), so the gate compares
  // against `req.auth.clerkUserId`. Device-auth requests don't carry
  // a Clerk ID and therefore can never be admins, which is what we
  // want — moderation is a web-only surface.
  // Seeded from SC2TOOLS_ADMIN_USER_IDS in buildApp; the founder-admin
  // bootstrap in server.js adds DB-granted admins after boot. The gate
  // reads the live set, so those grants apply without a restart.
  const adminIds = adminClerkIds || new Set(deps.config.adminUserIds || []);
  /** @param {import('express').Request} req */
  const isAdmin = (req) =>
    Boolean(req.auth && req.auth.clerkUserId && adminIds.has(req.auth.clerkUserId));
  app.use("/v1/bot-lab", buildBotLabRouter({ auth, io: deps.io, isAdmin,
    enabled: process.env.BOT_LAB_ENABLED === "true" }));
  app.use("/v1/devices/obs", buildObsSourcesRouter({ auth, io: deps.io }));
  app.use("/v1/me/sync-health", buildSyncHealthActionsRouter({ auth, users: deps.db.users, pairings: services.pairings, io: deps.io }));
  app.use("/v1/me/reanalysis", buildReanalysisRouter({ auth, reanalysis: services.reanalysis }));
  app.use("/v1/replay-sync", buildReplaySyncRouter({ auth, planner: services.replaySync }));
  app.use("/v1/me/replay-watch", buildReplayWatchRouter({ auth, io: deps.io, deviceTokens: deps.db.deviceTokens, pairings: services.pairings }));
  app.use(SERVICE.ROUTE_PREFIX, buildPlaybackArtifactsRouter({ playbackArtifacts: services.playbackArtifacts, auth }));
  app.use(SERVICE.ROUTE_PREFIX, buildSessionsRouter({ sessionHistory: services.sessionHistory, auth }));
  // Email allowlist — the deterministic admin path. Lower-cased at load;
  // an empty set disables it. ``isAdminEmail`` is what the /v1/me route
  // consults to promote a matching user on sight; ``onAdminGranted``
  // merges the freshly-granted Clerk id into the live allowlist so the
  // /v1/admin gate + socket layer pick it up without a restart.
  const adminEmails = new Set(deps.config.adminEmails || []);
  /** @param {string} email */
  const isAdminEmail = (email) =>
    typeof email === "string" && adminEmails.has(email.toLowerCase());
  /** @param {string} clerkUserId */
  const onAdminGranted = (clerkUserId) => {
    if (clerkUserId) adminIds.add(clerkUserId);
  };
  mountPlayerDirectoryRoutes(app, services, auth, isAdmin);
  // Coaching Locker — quiet, role-gated; see routes/coaching.js.
  app.use(
    SERVICE.ROUTE_PREFIX,
    buildCoachingRouter({
      auth,
      isAdmin,
      users: services.users,
      aggregations: services.aggregations,
      coaching: buildCoachingService({
        db: deps.db,
        notifications: services.notifications,
        io: deps.io,
        logger: deps.logger,
      }),
      replayFiles: services.replayFiles,
      logger: deps.logger,
    }),
  );
  app.use(
    SERVICE.ROUTE_PREFIX,
    buildMeRouter({
      sessionPolicy: services.sessionPolicy,
      announcements: services.announcements,
      users: services.users,
      activation: services.activation,
      games: services.games,
      gdpr: services.gdpr,
      backupStatus: services.backupStatus,
      dataRepairs: services.dataRepairs,
      pairings: services.pairings, agentVersion: services.agentVersion,
      imports: services.imports,
      multichatSounds: services.multichatSounds,
      replayArchiveEnabled: Boolean(services.replayFiles),
      browserUploadCors: services.browserUploadCors,
      clerk,
      pulseMmr: services.pulseMmr,
      auth,
      isAdmin,
      isAdminEmail,
      onAdminGranted,
      buildIntents: services.buildIntents,
      ghostConfig: services.ghostConfig,
      onRivalsChanged: (userId) => { services.overlayLive.invalidateForUser(userId); services.rivals.invalidateForUser(userId); },
      onScoutingChanged: (userId) => services.overlayLive.invalidateForUser(userId),
      logger: deps.logger,
    }),
  );
  // Clerk webhook receiver. Mounted with the public bundle because
  // it carries no Authorization header — its identity comes from the
  // Svix signature verified inside the router.
  app.use(
    SERVICE.ROUTE_PREFIX,
    buildClerkWebhookRouter({
      users: services.users,
      gdpr: services.gdpr,
      secret: deps.config.clerkWebhookSecret,
      logger: deps.logger,
    }),
  );
  // Community is partly public (build directory + author profiles +
  // k-anon opponent profiles) and partly authed (publish, vote,
  // report). Per-route auth inside the router handles both — but the
  // router MUST mount with the public bundle so no later
  // `router.use(auth)` intercepts the unauthed GETs.
  app.use(
    SERVICE.ROUTE_PREFIX,
    buildCommunityRouter({
      community: services.community,
      publicPlayers: services.publicPlayers,
      auth,
      isAdmin,
    }),
  );
  // Opt-in public player pages — unauth GET /v1/public/profile/:handle,
  // rate-limited in the router. Public bundle (before authed routers).
  app.use(
    SERVICE.ROUTE_PREFIX,
    buildPublicProfileRouter({ publicProfile: services.publicProfile, players: services.publicPlayers }),
  );
  app.use(SERVICE.ROUTE_PREFIX, buildPublicPlayersRouter({ players: services.publicPlayers, preferences: services.publicPlayerPreferences, auth }));
  app.use(SERVICE.ROUTE_PREFIX, buildStreamViewerRouter({ viewer: services.streamViewer, auth }));
  // Separate default-off publication surface for replay rows, per-game
  // analysis, matched stream POVs and short-lived original-replay downloads.
  // It must mount in the public bundle before auth-eager routers.
  app.use(
    SERVICE.ROUTE_PREFIX,
    buildPublicReplaysRouter({
      replayLibrary: services.replayLibrary,
      users: services.users,
      gameVods: services.gameVods,
      perGame: services.perGame,
      replayFiles: services.replayFiles,
      auth, downloadSecret: deps.config.serverPepper,
    }),
  );
  mountScopedGrants(app, services, { auth, isAdmin, rollout: deps.config.reviewsEnabled || "off" });
  // The bell, push devices, calendar feed, reports and Discord settings.
  mountNotificationRoutes(app, SERVICE.ROUTE_PREFIX, services, auth);
  // Multichat overlay relays — overlay-token auth (path segment), no
  // Clerk session, so it mounts with the public bundle.
  app.use(
    SERVICE.ROUTE_PREFIX,
    buildMultichatRouter({
      dataUsers: deps.db.users,
      overlayTokens: services.overlayTokens,
      users: services.users,
      auth,
      isAdmin,
      // Null when R2_ALERT_MEDIA_BUCKET is unset: the 3D presets then answer
      // 503 and the widget renders its static fallback. Every other preset is
      // code-native, so the feature degrades instead of failing to boot.
      alertMedia: buildAlertMediaStore(deps.config.r2),
      tiktokRelay: services.tiktokChatRelay,
      studio: services.multichatStudio,
      commands: services.chatCommands,
      gameDesk: services.gameDesk,
      chapters: services.streamChapters,
      series: services.streamSeries,
      sounds: services.multichatSounds,
      engagement: services.multichatEngagement,
      viewers: services.multichatViewers,
      onYoutubeChatActive: (userId) => services.platformIntegrations.noteYoutubeChatActive(userId),
      platformChat,
      twitchChatBot: services.twitchChatBot,
      customBuilds: services.customBuilds,
      buildsList: (userId) => services.builds.list(userId, {}),
      tickerFacts: services.tickerFacts,
      runtimeCapacityRegistry: deps.runtimeCapacityRegistry,
    }),
  );
  app.use(SERVICE.ROUTE_PREFIX, buildPresetPolicyRouter(services.presetPolicies));
  mountAdminRoutes(app, deps, services, adminClerkIds, auth, isAdmin);
  // User → admin messaging (bug reports). Auth-gated per-path inside
  // the router; persists each message as a ``user_message`` admin
  // event so it shares the /admin/notifications inbox.
  app.use(
    SERVICE.ROUTE_PREFIX,
    buildMessagesRouter({
      supportMessages: services.supportMessages,
      adminEvents: services.adminEvents,
      users: services.users,
      auth,
      maxPerWindow: deps.config.maxUserMessagesPerWindow,
    }),
  );
  app.use(SERVICE.ROUTE_PREFIX, buildGoalsRouter({ goals: services.playerGoals, auth }));
  app.use(SERVICE.ROUTE_PREFIX, buildBenchmarksRouter({ leaguePercentiles: services.leaguePercentiles,
    leagueTimings: services.leagueTimingPercentiles, leagueTargets: services.leagueTargets, auth }));
  app.use(
    SERVICE.ROUTE_PREFIX,
    buildFingerprintRouter({
      skillFingerprint: services.skillFingerprint,
      auth,
    }),
  );
  app.use(SERVICE.ROUTE_PREFIX, buildCompareGamesRouter({ db: deps.db, games: services.games, perGame: services.perGame, auth }));
  // Authenticated replay-library reads and the owner's default-off sharing
  // switch. Every path in this router applies auth per route.
  app.use(
    SERVICE.ROUTE_PREFIX,
    buildReplaysRouter({
      replayLibrary: services.replayLibrary,
      users: services.users,
      gameVods: services.gameVods,
      auth,
    }),
  );
  app.use(
    SERVICE.ROUTE_PREFIX,
    buildRivalsRouter({ rivals: services.rivals, auth }),
  );
  app.use(
    SERVICE.ROUTE_PREFIX,
    buildOpponentsRouter({
      opponents: services.opponents,
      identityMatcher: services.opponentIdentityMatcher,
      liveGameBroker: services.liveGameBroker,
      overlayLive: services.overlayLive,
      community: services.community,
      auth,
      pulseIntel: services.pulseIntel,
      pulseLinks: services.pulseLinks, accountRecords: services.accountRecords,
      // Distinct resolved character ids across the caller's opponent
      // rows — the id set the grouping endpoint asks SC2Pulse about.
      listPulseCharacterIds: async (userId) => {
        const ids = await deps.db.opponents.distinct("pulseCharacterId", {
          userId,
          pulseCharacterId: { $type: "string", $ne: "" },
        });
        return ids.filter((id) => typeof id === "string" && id.length > 0);
      },
      // Lean ownership + identity lookup for the pulse-intel route: null =
      // not the caller's opponent (404); no ``pulseCharacterId`` = theirs but
      // the SC2Pulse character id hasn't resolved yet (card hidden).
      resolveLadderIdentity: (userId, pulseId) => services.opponents.resolveLadderIdentity(userId, pulseId),
    }),
  );
  app.use(
    SERVICE.ROUTE_PREFIX,
    buildReplayFilesRouter({
      replayFiles: services.replayFiles,
      auth,
    }),
  );
  app.use(SERVICE.ROUTE_PREFIX, buildGameControlsRouter({ auth, controls: services.gameControls }));
  app.use(SERVICE.ROUTE_PREFIX, buildGameNotesRouter({ auth, notes: services.notes })); // Before /games/:gameId.
  app.use(
    SERVICE.ROUTE_PREFIX,
    buildGamesRouter({
      replaySync: services.replaySync,
      games: services.games,
      gameContext: services.gameContext,
      gameExecution: services.gameExecution,
      spatial: services.spatial, practice: services.practice,
      gameVods: services.gameVods,
      opponents: services.opponents,
      users: services.users,
      customBuilds: services.customBuilds,
      buildIntents: services.buildIntents,
      overlayLive: services.overlayLive,
      overlayTokens: services.overlayTokens,
      liveGameBroker: services.liveGameBroker,
      engagement: services.multichatEngagement,
      ladderMapPool: services.seasons ? services.seasons.ladderMapPool : undefined,
      series: services.streamSeries,
      gameMoments: services.gameMoments,
      twitchAutomation: services.twitchAutomation || undefined, twitchAdBreaks: services.twitchAdBreaks, twitchClips: services.twitchClips, discord: services.discordWebhooks,
      replayFiles: services.replayFiles || undefined,
      io: deps.io,
      guideSamples: services.guideSamples,
      auth,
      browserIngestQuota: services.browserIngestQuota,
      runtimeCapacityRegistry: deps.runtimeCapacityRegistry,
      weeklyBackup: async (userId) => { await services.gdpr.backups?.weekly(userId); },
      goals: services.playerGoals,
    }),
  );
  // Build check-in routes (per-route auth; /games/:gameId/build-intent does
  // not collide with the games router's exact /games/:gameId match).
  app.use(
    SERVICE.ROUTE_PREFIX,
    buildBuildIntentsRouter({ buildIntents: services.buildIntents, auth }),
  );
  app.use(
    SERVICE.ROUTE_PREFIX,
    buildGhostBuildsRouter({ auth, isAdmin, examples: services.ghostExamples, references: services.ghostReferences }),
  );
  app.use(
    SERVICE.ROUTE_PREFIX,
    buildCustomBuildsRouter({
      customBuilds: services.customBuilds,
      perGame: services.perGame,
      community: services.community,
      // Live or soft-deleted: a create-only save never revives a deleted build.
      slugTaken: async (userId, slug) => Boolean(await deps.db.customBuilds.findOne(
        { userId, slug },
        { projection: { _id: 1 } },
      )),
      auth,
    }),
  );
  app.use(
    SERVICE.ROUTE_PREFIX,
    buildOverlayTokensRouter({
      overlayTokens: services.overlayTokens,
      overlayLive: services.overlayLive,
      liveGameBroker: services.liveGameBroker,
      auth,
      io: deps.io,
    }),
  );
  app.use(SERVICE.ROUTE_PREFIX, buildOverlayPresenceRouter({ overlayTokens: services.overlayTokens, liveGameBroker: services.liveGameBroker, auth, io: deps.io }));
  app.use(
    SERVICE.ROUTE_PREFIX,
    buildAggregationsRouter({
      userCache: services.userCache,
      aggregations: services.aggregations,
      macroReport: services.macroReport,
      streak: services.streak,
      auth,
    }),
  );
  app.use(
    SERVICE.ROUTE_PREFIX,
    buildBuildsRouter({
      builds: services.builds,
      strategyPhases: services.strategyPhases,
      auth,
    }),
  );
  app.use(
    SERVICE.ROUTE_PREFIX,
    buildBuildsMmrStatsRouter({
      buildsMmrStats: services.buildsMmrStats,
      auth,
    }),
  );
  app.use(
    SERVICE.ROUTE_PREFIX,
    buildPerGameRouter({ perGame: services.perGame, auth, io: deps.io, replaySync: services.replaySync }),
  );
  app.use(
    SERVICE.ROUTE_PREFIX,
    buildMacroBackfillRouter({
      replaySync: services.replaySync,
      macroBackfill: services.macroBackfill,
      auth,
    }),
  );
  app.use(
    SERVICE.ROUTE_PREFIX,
    buildImportsRouter({ imports: services.imports, auth, replaySync: services.replaySync }),
  );
  app.use(
    SERVICE.ROUTE_PREFIX,
    buildSpatialRouter({ spatial: services.spatial, opponents: services.opponents, auth }),
  );
  app.use(SERVICE.ROUTE_PREFIX, buildPracticeRouter({ practice: services.practice, auth }));
  mountCatalogAndExport(app, services, auth);
  app.use(
    SERVICE.ROUTE_PREFIX,
    buildMlRouter({ auth }),
  );
  app.use(
    SERVICE.ROUTE_PREFIX,
    buildArcadeRouter({ arcade: services.arcade, auth }),
  );
  // Live Game Bridge — agent POST + per-user SSE.
  // Mounted late so the public/auth-flexible routers above keep
  // their precedence; both endpoints here use the standard auth
  // middleware (device tokens for the agent push, Clerk session
  // for the web subscriber).
  app.use(
    SERVICE.ROUTE_PREFIX,
    buildAgentScoutingRouter({
      broker: services.liveGameBroker,
      auth,
      opponents: services.opponents,
      overlayLive: services.overlayLive,
    }),
  );
  app.use(
    SERVICE.ROUTE_PREFIX,
    buildAgentLiveRouter({
      broker: services.liveGameBroker,
      auth,
      engagement: services.multichatEngagement,
      overlayTokens: services.overlayTokens,
      buildIntents: services.buildIntents,
      twitchRewards: services.twitchRewards || undefined,
      twitchAutomation: services.twitchAutomation || undefined,
      twitchClips: services.twitchClips,
      logger: deps.logger,
    }),
  );
  app.use(
    SERVICE.ROUTE_PREFIX,
    buildMeLiveRouter({
      broker: services.liveGameBroker,
      auth,
      logger: deps.logger,
    }),
  );
}

/** @param {import('express').Express} app
 * @param {Pick<ReturnType<typeof makeServices>, 'catalog'|'opponents'|'buildOrderExport'>} services
 * @param {import('express').RequestHandler} auth
 */
function mountCatalogAndExport(app, services, auth) {
  app.use(SERVICE.ROUTE_PREFIX, buildCatalogRouter({ catalog: services.catalog, opponents: services.opponents, auth }));
  app.use(SERVICE.ROUTE_PREFIX, buildBuildOrderExportRouter({ buildOrderExport: services.buildOrderExport, auth }));
}

/**
 * @param {string[]|undefined} allowed
 * @returns {true | ((origin: string|undefined, cb: (err: Error|null, allow?: boolean) => void) => void)}
 */
function pickCorsOrigin(allowed) {
  if (!allowed || allowed.length === 0) return true;
  return (origin, callback) => {
    if (!origin || allowed.includes(origin)) {
      callback(null, true);
      return;
    }
    callback(new Error("cors_rejected"));
  };
}

module.exports = {
  buildApp,
  // Focused middleware tests only; production callers use buildApp.
  _internals: { isLargeAuthenticatedJson, registerRuntimeCapacityProviders },
};

/**
 * @param {import("express").Express} app
 * @param {Pick<ReturnType<typeof makeServices>, "playerChannels" | "supporterWall" | "playerIdentities">} services
 * @param {import("express").RequestHandler} auth
 * @param {(req: import("express").Request) => boolean} isAdmin
 */
function mountPlayerDirectoryRoutes(app, services, auth, isAdmin) {
  app.use(SERVICE.ROUTE_PREFIX, buildPlayerChannelsRouter({ playerChannels: services.playerChannels, auth, isAdmin }));
  app.use(SERVICE.ROUTE_PREFIX, buildSupporterWallRouter({ supporterWall: services.supporterWall, auth, isAdmin }));
  app.use(SERVICE.ROUTE_PREFIX, buildPlayerIdentitiesRouter({ playerIdentities: services.playerIdentities, auth, isAdmin }));
}
