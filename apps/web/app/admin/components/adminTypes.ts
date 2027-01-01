export type AdminAttentionResp = {
  openReports: number;
  pendingIdentities: number;
  pendingChannels: number;
  unreadMessages: number;
  alerts: number;
  advisories: { level: "watch" | "upgrade" | null };
  generatedAt: string;
};

export type AdminDailyEvent = {
  date: string;
  user_signup: number;
  agent_download: number;
  agent_connected: number;
};

export type AdminDailyEventsResp = { days: AdminDailyEvent[] };
export type AdminStorageSummary = { dataBytes: number; indexBytes: number; collectionCount: number };

/**
 * Wire-shape types for the admin endpoints. Mirrors the response
 * payloads served by ``services/admin.js`` + ``routes/admin.js``.
 *
 * Kept as a single file so all admin tab modules can import from
 * one place; a change to the API response shape lights up every
 * call site at the type-checker level.
 */

import type { ReportContext, ReportType } from "@/lib/feedback/reportContext";
import type { Race } from "@/lib/race";

export type StorageStatsResp = {
  totalDocs: number;
  totalDataBytes: number;
  totalStorageBytes: number;
  totalIndexBytes: number;
  collections: Array<{
    name: string;
    count: number;
    avgObjSize: number;
    storageSize: number;
    totalSize: number;
    indexSize: number;
  }>;
  database: MongoDatabaseStorageStatus;
};

export type MongoAppStorage = {
  logicalDataBytes: number;
  allocatedDocumentBytes: number;
  allocatedIndexBytes: number;
  allocatedTotalBytes: number;
  scope: "sc2tools_database_only";
  measuredAt: string;
};

export type MongoPlanningPrice = {
  monthlyPlanningEstimateUsd: number;
  includedInSiteFixedMonthlyEquivalent: boolean;
  estimate: true;
  basis: "repo_budget_assumption";
};

export type MongoDatabaseStorageStatus = {
  available: boolean;
  appData: MongoAppStorage | null;
  pricing: MongoPlanningPrice | null;
  atlas: AtlasInfrastructureStatus;
};

export type UserListFilter = "all" | "with_games" | "no_games" | "with_agent" | "signed_up_7d" | "agent_inactive_14d" | "admins";

export type AdminUserRow = {
  userId: string;
  clerkUserId: string | null;
  email: string | null;
  mainRace1v1: Race | null;
  /** Latest verified replay rating for the most-played 1v1 race. */
  mmr1v1: number | null;
  gameCount: number;
  opponentCount: number;
  lastActivity: string | null;
  firstActivity: string | null;
  hasAgent: boolean;
  agentLastSeenAt: string | null;
  createdAt: string | null;
  isAdmin: boolean;
};

export type UsersListResp = {
  total: number;
  page: number;
  limit: number;
  hasMore: boolean;
  items: AdminUserRow[];
  nextBefore: string | null;
};

export type AdminUserDetail = {
  /** Existing wipe preview includes records already pending deletion. */
  wipeGameCount?: number;
  userId: string;
  clerkUserId: string | null;
  email: string | null;
  /** True when this user carries the DB-granted ``admin`` role. */
  isAdmin: boolean;
  createdAt: string | null;
  lastSeenAt: string | null;
  games: {
    total: number;
    wins: number;
    losses: number;
    firstActivity: string | null;
    lastActivity: string | null;
  };
  recentGames: Array<{ gameId: string; date: string | null; map: string | null; result: string | null; opponent: { name: string | null; pulseId: string | null } }>;
  opponents: {
    total: number;
    /** Five most recently seen opponents, newest first. */
    top: Array<{
      pulseId: string;
      displayNameSample: string;
      race: string;
      gameCount: number;
      wins: number;
      losses: number;
    }>;
  };
};

export type AdminOpponentRow = {
  pulseId: string;
  displayNameSample: string;
  race: string;
  gameCount: number;
  wins: number;
  losses: number;
  /** Fraction in [0, 1] — wins / gameCount, computed server-side. */
  winRate: number;
  firstSeen: string | null;
  lastSeen: string | null;
  mmr: number | null;
  leagueId: number | null;
};

export type OpponentSort =
  | "gameCount"
  | "wins"
  | "losses"
  | "winRate"
  | "lastSeen"
  | "firstSeen"
  | "mmr";

export type OpponentsListResp = {
  items: AdminOpponentRow[];
  total: number;
  page: number;
  limit: number;
  hasMore: boolean;
  /** Distinct races present across all of the user's opponents. */
  races: string[];
};

export type AdminGameVsOpponentRow = {
  gameId: string;
  matchFormat?: string | null;
  playerCount?: number | null;
  date: string | null;
  gameVersion?: string | null;
  gameBuild?: number | null;
  result: string | null;
  myRace: string | null;
  map: string | null;
  durationSec: number | null;
  myMmr: number | null;
  macroScore: number | null;
  opponent: {
    displayName: string;
    race: string;
    mmr: number | null;
  };
};

/** Win, loss, tie, or a result that was not recorded (Undecided, missing). */
export type AdminResultClass = "win" | "loss" | "tie" | "unknown";

/** Head-to-head over every game against one opponent (first page only). */
export type OpponentGamesSummary = {
  wins: number;
  losses: number;
  ties: number;
  unknown: number;
  avgDurationSec: number | null;
  /** Top five maps by games. */
  maps: Array<{ map: string; games: number; wins: number; losses: number; ties: number }>;
  /** Every map name (most played first), for the map filter. */
  mapOptions: string[];
  /** Most recent first. */
  last10: AdminResultClass[];
};

export type OpponentGamesResp = {
  items: AdminGameVsOpponentRow[];
  nextBefore: string | null;
  summary?: OpponentGamesSummary;
};

export type RebuildResp = {
  userId: string;
  droppedRows: number;
  // Returned alongside the rebuild after May-2026 — the admin
  // tool now chains a SC2Pulse character-id backfill so the
  // operator both rebuilds counters AND heals stuck-on-TOON
  // opponent rows in a single click. Null when the cron is
  // disabled or no rows needed healing; otherwise carries the
  // counters the SPA renders next to "dropped N rows".
  pulseBackfill?: {
    scanned: number;
    resolved: number;
    updated: number;
    skipped: number;
  } | null;
};

export type WipeResp = {
  games: number;
  opponents: number;
  macroJobs: number;
  range: { since: string | null; until: string | null };
};

export type PersonalChartCacheHealth =
  | { enabled: false; counters: null }
  | { enabled: true; counters: { hit: number; miss: number; entries: number; bytes: number; reserved_bytes: number } };

export type OutboundBandwidth = {
  startedAt: string;
  windowStart: string;
  measuredAt: string;
  sentBytes: number;
  receivedBytes: number;
  destinations: {
    destination: string;
    sentBytes: number;
    receivedBytes: number;
    connections: number;
    activeConnections: number;
  }[];
};

export type HealthResp = {
  /** Optional during API/web deployment skew; null means not reported. */
  personalChartCache?: PersonalChartCacheHealth | null;
  outboundBandwidth?: OutboundBandwidth | null;
  mongo: {
    ok: boolean;
    latencyMs: number | null;
    error: string | null;
    storage: MongoAppStorage | null;
    pricing: MongoPlanningPrice | null;
    atlas: AtlasInfrastructureStatus;
  };
  cloudflareAnalytics: {
    configured: boolean;
    available: boolean;
    stale: boolean;
    asOf: string | null;
    errorCode: string | null;
  };
  uptime: {
    startedAt: string;
    uptimeSeconds: number;
  };
  runtime: {
    nodeVersion: string;
    gameDetailsStore: string;
    replayFilesStore: string;
    infrastructureCostsConfigured: boolean;
  };
};

export type InfrastructureLevel = "healthy" | "watch" | "upgrade";

export type InfrastructurePercentStats = {
  averagePercent: number | null;
  peakPercent: number | null;
  latestPercent: number | null;
  sampleCount: number | null;
};

export type InfrastructureNumberStats = {
  average: number | null;
  peak: number | null;
  latest: number | null;
  sampleCount: number | null;
};

export type InfrastructureAdvisory = {
  provider: "cloudflare" | "mongo" | "render";
  level: InfrastructureLevel;
  code: string;
  title: string;
  message: string;
  action: string;
  metric: string | null;
  value: number | null;
  threshold: number | null;
};

export type AdminInfrastructureResp = {
  asOf: string;
  overallStatus: InfrastructureLevel;
  providers: {
    cloudflare: {
      configured: boolean;
      available: boolean;
      stale: boolean;
      status: InfrastructureLevel;
      measuredAt: string | null;
      errorCode: string | null;
      usage: {
        verifiedOriginalReplays: number | null;
        storedBytes: number | null;
        objectCount: number | null;
        includes: "originals_and_analysis";
        billingCycleStart: string | null;
        classARequests: number | null;
        classBRequests: number | null;
        unknownRequests: number | null;
      } | null;
      cost: {
        currency: "USD";
        estimate: true;
        storageMonthlyRunRateUsd: number | null;
        classAThisCycleUsd: number | null;
        classBThisCycleUsd: number | null;
        estimatedCurrentMonthlyUsd: number | null;
      } | null;
    };
    mongo: {
      configured: boolean;
      available: boolean;
      monitoringAvailable: boolean;
      stale: boolean;
      status: InfrastructureLevel;
      measuredAt: string | null;
      errorCode: string | null;
      appData: {
        logicalDataBytes: number | null;
        allocatedDocumentBytes: number | null;
        allocatedIndexBytes: number | null;
        allocatedTotalBytes: number | null;
        measuredAt: string | null;
        scope: "sc2tools_database_only";
        /** Documents + indexes over every database the app's user can read. */
        allDatabases?: {
          logicalDataBytes: number;
          indexBytes: number;
          databaseCount: number;
          measuredAt: string | null;
        } | null;
        /** Why allDatabases is missing, when it is. */
        allDatabasesError?: string | null;
      } | null;
      cluster: {
        tier: string | null;
        /**
         * Present for Atlas Flex: its fixed data allowance against the whole
         * cluster ("all_databases") or, when that total could not be read,
         * the SC2 Tools database alone as a lower bound.
         */
        flexStorage?: {
          usedBytes: number | null;
          limitBytes: number | null;
          utilizationPercent: number | null;
          scope: "all_databases" | "sc2tools_database_only";
          databaseCount?: number | null;
          unmeasuredReason?: string | null;
        } | null;
        provisionedDiskGb: number | null;
        diskUsedBytes: number | null;
        diskCapacityBytes: number | null;
        diskUtilizationPercent: number | null;
        diskMeasuredAt: string | null;
        autoExpandStorage: boolean;
        performance: {
          scope: "cluster_electable_processes_worst_case" | "unknown";
          processCount: number | null;
          expectedProcessCount: number | null;
          complete: boolean;
          windowMinutes: number | null;
          sustainedWindowMinutes: number | null;
          measuredAt: string | null;
          cpu: InfrastructurePercentStats | null;
          cache: InfrastructurePercentStats | null;
          connections: InfrastructureNumberStats | null;
        } | null;
      } | null;
      credential: {
        expiresAt: string | null;
        daysRemaining: number | null;
        expiringSoon: boolean;
      };
      cost: {
        currency: "USD";
        estimate: true;
        pricingMode: "atlas_projected" | "planning_fallback";
        planningMonthlyUsd: number | null;
        projectedMonthlyUsd: number | null;
        postedCycleUsd: number | null;
        postedThrough: string | null;
      };
    };
    render: {
      configured: boolean;
      available: boolean;
      stale: boolean;
      status: InfrastructureLevel;
      measuredAt: string | null;
      errorCode: string | null;
      service: {
        plan: string | null;
        instanceCount: number | null;
        suspended: boolean;
        autoscalingEnabled: boolean;
      } | null;
      metrics: {
        windowMinutes: number | null;
        resolutionSeconds: number | null;
        measuredAt: string | null;
        cpu: InfrastructurePercentStats | null;
        memory: InfrastructurePercentStats | null;
      } | null;
      cost: {
        currency: "USD";
        estimate: true;
        monthlyPlanningUsd: number | null;
        basis: "not_configured" | "operator_configured";
      } | null;
    };
  };
  advisories: InfrastructureAdvisory[];
  thresholds: {
    mongo: Record<string, { watch: number; upgrade: number }>;
    render: Record<string, { watch: number; upgrade: number }>;
  };
};

export type AtlasInfrastructureStatus = {
  configured: boolean;
  available: boolean;
  measuredAt: string | null;
  cluster: {
    tier: string | null;
    provider: string | null;
    region: string | null;
    provisionedDiskGb: number | null;
    autoExpandStorage: boolean;
    diskUsedBytes: number | null;
    diskCapacityBytes: number | null;
    diskMeasuredAt: string | null;
  } | null;
  billing: {
    available: boolean;
    cycleStart: string | null;
    cycleEnd: string | null;
    postedThrough: string | null;
    postedCycleCents: number | null;
    categoryCents: {
      compute: number;
      storage: number;
      transfer: number;
      other: number;
    } | null;
    projectedMonthlyRunRateCents: number | null;
    projectedMonthlyRunRateUsd: number | null;
    clusterPostedGrossUsd: number | null;
    clusterPostedDiscountUsd: number | null;
    clusterPostedNetUsd: number | null;
    lineItemCount: number;
    currency: "USD";
    source: "atlas_pending_invoice";
    lagDaysApprox: number;
    errorCode: string | null;
  } | null;
  credential: {
    expiresAt: string | null;
    daysRemaining: number | null;
    expiringSoon: boolean;
  };
  errorCode: string | null;
};

// ---- Global tracking (/admin/global) ----------------------------------

export type GlobalSummaryResp = {
  /** Distinct real players tracked across every user (merged by toon). */
  trackedPlayers: number;
  /** Raw per-user opponent rows (before the cross-user merge). */
  opponentRows: number;
  /** Distinct users who track at least one opponent. */
  usersTracking: number;
  totalGames: number;
  /** Shared SC2Pulse cache coverage. */
  cache: {
    total: number;
    resolved: number;
    mmrCached: number;
  };
  generatedAt: string;
};

export type GlobalPlayerRow = {
  pulseId: string;
  pulseCharacterId: string | null;
  displayNameSample: string;
  race: string;
  gameCount: number;
  wins: number;
  losses: number;
  /** Fraction in [0, 1], computed server-side. */
  winRate: number;
  /** How many distinct platform users track this player. */
  trackedByUsers: number;
  mmr: number | null;
  leagueId: number | null;
  firstSeen: string | null;
  lastSeen: string | null;
};

export type GlobalPlayerSort =
  | "gameCount"
  | "wins"
  | "losses"
  | "winRate"
  | "trackedByUsers"
  | "lastSeen"
  | "firstSeen"
  | "mmr";

export type GlobalPlayersResp = {
  items: GlobalPlayerRow[];
  total: number;
  page: number;
  limit: number;
  hasMore: boolean;
  races: string[];
};

export type GlobalBreakdownRow = {
  key: string;
  count: number;
  wins: number;
  /** Fraction in [0, 1] from the uploader's perspective. */
  winRate: number;
};

export type GlobalBreakdownsResp = {
  strategies: GlobalBreakdownRow[];
  builds: GlobalBreakdownRow[];
  maps: GlobalBreakdownRow[];
  generatedAt: string;
};

// ---- Global player profile (/admin/global/players/[pulseId]) ----------

/** One platform user's record against a single global player. */
export type GlobalPlayerProfilePerUser = {
  userId: string;
  email: string | null;
  displayNameSample: string;
  race: string;
  gameCount: number;
  wins: number;
  losses: number;
  /** Fraction in [0, 1], computed server-side. */
  winRate: number;
  mmr: number | null;
  firstSeen: string | null;
  lastSeen: string | null;
};

export type GlobalPlayerProfileResp = {
  pulseId: string;
  pulseCharacterId: string | null;
  displayNameSample: string;
  race: string;
  gameCount: number;
  wins: number;
  losses: number;
  /** Fraction in [0, 1], merged across every user. */
  winRate: number;
  trackedByUsers: number;
  mmr: number | null;
  leagueId: number | null;
  firstSeen: string | null;
  lastSeen: string | null;
  perUser: GlobalPlayerProfilePerUser[];
  /** The opponent's own strategies, across all users' games. */
  strategies: GlobalBreakdownRow[];
  /** Maps this opponent has been faced on, across all users' games. */
  maps: GlobalBreakdownRow[];
  generatedAt: string;
};

/** One game (owned by some user) played against a global player. */
export type GlobalPlayerGameRow = {
  gameId: string;
  matchFormat?: string | null;
  playerCount?: number | null;
  userId: string;
  userEmail: string | null;
  date: string | null;
  gameVersion?: string | null;
  gameBuild?: number | null;
  result: string | null;
  myRace: string | null;
  map: string | null;
  durationSec: number | null;
  myMmr: number | null;
  macroScore: number | null;
  opponent: {
    displayName: string;
    race: string;
    mmr: number | null;
    strategy: string | null;
  };
};

export type GlobalPlayerGamesResp = {
  items: GlobalPlayerGameRow[];
  nextBefore: string | null;
};

export type AdminEventType =
  | "user_signup"
  | "agent_download"
  | "agent_connected"
  | "user_message"
  | "backup_stale"
  | "job_overdue";

export type AdminEventSignupPayload = {
  clerkUserId: string | null;
  userId: string | null;
  email: string | null;
  source: string;
};

export type AdminEventUserMessagePayload = {
  userId: string | null;
  clerkUserId: string | null;
  email: string | null;
  subject: string;
  message: string;
  /** Sent from the in-app report form; absent on older reports and emails. */
  type?: ReportType;
  /** The diagnostics the sender chose to include (lib/feedback/reportContext.ts). */
  context?: ReportContext;
  source?: "email";
  mailbox?: string;
  gmailMessageId?: string;
  receivedAt?: string;
};

export type AdminEventDownloadPayload = {
  platform: "windows" | "macos" | "linux" | "unknown";
  version: string | null;
  channel: string;
  ip: string | null;
  userAgent: string | null;
  referer: string | null;
  country: string | null;
};

export type AdminEventAgentConnectedPayload = {
  userId: string | null;
  clerkUserId: string | null;
  email: string | null;
  deviceId: string | null;
  platform: "windows" | "macos" | "linux" | "unknown";
  version: string | null;
  source: "heartbeat";
};

/** System alert: the newest Atlas Cloud Backup snapshot is overdue or missing. */
export type AdminEventBackupStalePayload = {
  reason: "stale" | "missing";
  lastSnapshotAt: string | null;
  ageHours: number | null;
  latestStatus: AtlasSnapshotStatus | null;
};

export type AdminEventJobOverduePayload = { job:string; intervalMs:number };

export type AdminEvent = {
  report?: { status: "new" | "looking" | "fixed" | "wontfix"; revision: number; updates: Array<{ id: string; reply: string; createdAt: string }> };
  eventId: string;
  type: AdminEventType;
  payload:
    | AdminEventSignupPayload
    | AdminEventDownloadPayload
    | AdminEventAgentConnectedPayload
    | AdminEventUserMessagePayload
    | AdminEventBackupStalePayload
    | AdminEventJobOverduePayload;
  createdAt: string;
  readAt: string | null;
  anonymizedAt?: string;
};

export type AdminEventsListResp = {
  items: AdminEvent[];
  nextBefore: string | null;
};

/** POST /v1/admin/events/:eventId/read | /unread. */
export type AdminEventReadResp = { event: AdminEvent };

export type AdminEventCountsResp = {
  totalUsers: number;
  signupsToday: number;
  signupsThisWeek: number;
  totalSignupsTracked: number;
  totalDownloads: number;
  downloadsToday: number;
  downloadsThisWeek: number;
  downloadsByPlatform: {
    windows: number;
    macos: number;
    linux: number;
  };
  unreadCount: number;
  /** Unread rows per type, for the Notifications filter chips. */
  unreadByType?: Partial<Record<AdminEventType, number>>;
  supportEmail?: {
    configured: boolean;
    labelName?: string | null;
    lastSuccessAt: string | null;
    lastAttemptAt: string | null;
    errorCode: string | null;
  };
  /** Connected-agent counters from the deviceTokens collection. */
  agents: {
    total: number;
    active24h: number;
    active7d: number;
  };
  generatedAt: string;
};

/** State of an Atlas Cloud Backup snapshot, as Atlas reports it. */
export type AtlasSnapshotStatus =
  | "queued"
  | "inProgress"
  | "completed"
  | "failed"
  | "unknown";

/**
 * Age band of the newest completed Atlas snapshot: fresh under 26 h,
 * aging under 50 h, stale from 50 h (raises the admin alert), missing
 * when there is none, unknown when Atlas couldn't be read.
 */
export type BackupFreshness = "fresh" | "aging" | "stale" | "missing" | "unknown";

export type BackupRetentionItem = {
  frequency: "hourly" | "daily" | "weekly" | "monthly" | "yearly";
  /** Hours between snapshots; set for hourly items only. */
  everyHours: number | null;
  keep: number;
  unit: "days" | "weeks" | "months" | "years";
};

export type AtlasBackupStatus = {
  configured: boolean;
  available: boolean;
  /** True when this is the last good result and the latest check failed. */
  stale: boolean;
  checkedAt: string | null;
  errorCode:
    | "not_configured"
    | "atlas_backup_forbidden"
    | "atlas_backup_auth_failed"
    | "atlas_backup_unavailable"
    | null;
  freshness: BackupFreshness;
  ageHours: number | null;
  lastSnapshotAt: string | null;
  latestStatus: AtlasSnapshotStatus | null;
  completedSnapshotCount: number;
  nextSnapshotAt: string | null;
  retention: BackupRetentionItem[];
  cloudBackupEnabled: boolean | null;
  pointInTime: { enabled: boolean | null; windowDays: number | null };
};

/** Snapshots people take in Settings → Backups (`user_backups`). */
export type InAppSnapshotCounts = {
  snapshotCount: number;
  userCount: number;
  newestAt: string | null;
  storageBytes: number | null;
};

/** GET /v1/admin/backups */
export type AdminBackupsResp = {
  asOf: string;
  thresholds: { freshMaxHours: number; agingMaxHours: number };
  atlas: AtlasBackupStatus;
  /** Null when the counts couldn't be read this time. */
  inApp: InAppSnapshotCounts | null;
};
