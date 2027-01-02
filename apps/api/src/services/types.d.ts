// Service interfaces consumed by route handlers. Pure type-only
// declarations — no runtime exports.

export interface UserProfile {
  sessionGapMinutes?: number | null;
  sessionPolicy?: { gapMinutes: number; source: "preference" | "auto-overlay" | "auto-player"; storedGapMinutes: number | null };
  battleTag?: string;
  pulseId?: string;
  // Canonical pulse-identity list; ``pulseId`` mirrors ``pulseIds[0]``
  // (see users.js getProfile / addPulseId).
  pulseIds?: string[];
  region?: string;
  preferredRace?: string;
  displayName?: string;
}

export interface UserSummary {
  userId: string;
  clerkUserId: string | null;
  email: string | null;
}

export interface ReplaySharingState {
  enabled: boolean;
  /** Stable, human-facing replaySharing.slug; never the internal user id. */
  handle: string | null;
}

export interface ReplayPublicIdentity {
  userId: string;
  profile: {
    /** Canonical slug even when the request used a legacy shareId alias. */
    handle: string;
    displayName: string;
    /** Present only for an explicitly public or named-build legacy profile. */
    profileHandle?: string;
  };
}

export interface UsersService {
  ensureFromClerk(clerkUserId: string): Promise<{ userId: string }>;
  touch(userId: string): Promise<void>;
  recordDownload(userId: string): Promise<void>;
  getProfile(userId: string): Promise<UserProfile>;
  updateProfile(
    userId: string,
    profile: Partial<Omit<UserProfile, "sessionPolicy">> | { [key: string]: unknown },
  ): Promise<UserProfile>;
  getSummary(userId: string): Promise<UserSummary>;
  getReplaySharing(userId: string): Promise<ReplaySharingState>;
  setReplaySharing(
    userId: string,
    enabled: boolean,
  ): Promise<ReplaySharingState>;
  resolveReplaySharing(handle: string): Promise<ReplayPublicIdentity | null>;
  setEmail(userId: string, email: string): Promise<void>;
  upsertFromWebhook(
    clerkUserId: string,
    email: string | null,
    opts?: { eventType?: "user.created" | "user.updated" },
  ): Promise<boolean>;
  grantAdmin(
    targetUserId: string,
    grantedByClerkId: string,
  ): Promise<{ userId: string; clerkUserId: string } | null>;
  listDbAdminClerkIds(): Promise<string[]>;
  setBattleTags(userId: string, tags: string[]): Promise<UserProfile>;
  addPulseId(userId: string, pulseId: string): Promise<boolean>;
  getPreferences(userId: string, type: string): Promise<Record<string, unknown>>;
  updatePreferences(
    userId: string,
    type: string,
    prefs: Record<string, unknown>,
  ): Promise<Record<string, unknown>>;
  patchLastKnownMmr(
    userId: string,
    update: {
      mmr: number;
      capturedAt?: string;
      region?: string;
      gameId?: string;
    },
  ): Promise<boolean>;
  repairLastKnownMmrAfterResumedReplay(userId: string): Promise<boolean>;
}

export interface ReplayLibraryItem {
  gameId: string | null;
  date: string | null;
  result: string | null;
  map: string | null;
  durationSec: number | null;
  playerCount: number | null;
  matchFormat: "1v1" | "team" | "ffa" | "other" | null;
  myRace: string | null;
  myMmr: number | null;
  myBuild: string | null;
  macroScore: number | null;
  opponent: {
    displayName: string | null;
    race: string | null;
    mmr: number | null;
    strategy: string | null;
  };
  matchup: string | null;
  replayAvailable: boolean;
  replaySizeBytes: number | null;
}

export interface ReplayLibraryService {
  list(
    userId: string,
    opts?: {
      filters?: Record<string, unknown>;
      result?: unknown;
      matchup?: unknown;
      search?: unknown;
      limit?: unknown;
      cursor?: unknown;
      sort?: unknown;
    },
  ): Promise<{
    items: ReplayLibraryItem[];
    nextCursor: string | null;
    hasMore: boolean;
    /** Private server-only inputs for GameVodLinksService. */
    sourceGames: Array<Record<string, unknown>>;
  }>;
  getDetail(
    userId: string,
    gameId: string,
  ): Promise<{
    game: ReplayLibraryItem;
    /** Private server-only input for GameVodLinksService. */
    sourceGame: Record<string, unknown>;
  } | null>;
}

export interface OpponentsService {
  list(
    userId: string,
    opts?: { limit?: number; before?: Date; filters?: object; includeListDetails?: boolean },
  ): Promise<{ items: object[]; nextBefore: Date | null }>;
  get(
    userId: string,
    pulseId: string,
    opts?: {
      filters?: Record<string, unknown>;
      since?: Date;
      until?: Date;
      mergeLinked?: boolean;
    },
  ): Promise<object | null>;
  getAnalysis(
    userId: string,
    pulseId: string,
    opts?: {
      filters?: Record<string, unknown>;
      since?: Date;
      until?: Date;
      mergeLinked?: boolean;
      includeProfile?: boolean;
    },
  ): Promise<object | null>;
  getNote?(userId: string, pulseId: string): Promise<{ notes: string; notesReadAloud: boolean; note: Record<string, unknown> | null } | null>;
  updateNotes(
    userId: string,
    pulseId: string,
    input: { notes: string; tags?: string[]; visibility?: "stream" | "private"; scope?: "account" | "player"; pinned?: boolean }
      & ({ notesReadAloud: boolean; preserveReadAloud?: never } | { preserveReadAloud: true; notesReadAloud?: never }),
  ): Promise<{
    notes: string;
    notesReadAloud: boolean;
    note: Record<string, unknown> | null;
    opponentName: string;
    pulseCharacterId: string | null;
  } | null>;
  listGames(
    userId: string,
    pulseId: string,
    opts?: {
      filters?: Record<string, unknown>;
      mergeLinked?: boolean;
      limit?: number;
      cursor?: string;
      result?: unknown;
      analysisGameIds?: string[];
    },
  ): Promise<{
    items: object[];
    nextCursor: string | null;
    membership?: { scope: "analysis_sample"; requestedGameCount: number };
  } | null>;
  recordGame(
    userId: string,
    game: {
      pulseId: string;
      gameId?: string;
      toonHandle?: string;
      pulseCharacterId?: string;
      pulseLookupAttempted?: boolean;
      displayName: string;
      race: string;
      mmr?: number;
      leagueId?: number;
      result: "Victory" | "Defeat" | "Tie";
      opening?: string;
      playedAt: Date;
    },
    options?: { statsOwner?: import("./gameStatsWrites").GameStatsOwner },
  ): Promise<{
    upgraded: boolean;
    from: string | null;
    to: string | null;
    mmr: number | null;
    region: string | null;
  }>;
  refreshMetadata(
    userId: string,
    game: {
      pulseId: string;
      gameId?: string;
      toonHandle?: string;
      pulseCharacterId?: string;
      pulseLookupAttempted?: boolean;
      displayName?: string;
      race: string;
      mmr?: number;
      leagueId?: number;
      playedAt: Date;
    },
    options?: { statsOwner?: import("./gameStatsWrites").GameStatsOwner },
  ): Promise<{
    matched: number;
    modified: number;
    upgraded: boolean;
    mmr: number | null;
    region: string | null;
  }>;
  diagnoseIdentity(
    userId: string,
    pulseId: string,
  ): Promise<{
    pulseId: string;
    toonHandle: string | null;
    pulseCharacterId: string | null;
    displayNameSample: string | null;
    region: string | null;
    mmr: number | null;
    mmrFetchedAt: string | null;
    pulseResolveAttemptedAt: string | null;
    leagueId: number | null;
    gameCount: number;
    inReplayMmrCount: number;
    pulseIdStatus: "resolved" | "unresolved" | "none";
    mmrStatus: "present" | "missing";
    findings: Array<{ code: string; severity: string; message: string }>;
  } | null>;
  retryPulseResolution(
    userId: string,
    pulseId: string,
    options?: { statsOwner?: import("./gameStatsWrites").GameStatsOwner },
  ): Promise<{
    resolvedPulseCharacterId: boolean;
    pulseCharacterId: string | null;
    mmr: number | null;
    region: string | null;
    gamesRestamped: number;
    isUnavailable: boolean;
  } | null>;
  resolveLadderIdentity(userId: string, pulseId: string): Promise<{
    pulseCharacterId: string | null;
    toonHandle: string | null;
    displayName: string | null;
    region: string | null;
    confirmed: boolean;
    replayName: string | null;
  } | null>;
  getPulseRaceBreakdown(
    userId: string,
    pulseId: string,
  ): Promise<{
    resolved: boolean;
    races: Array<{
      race: string;
      mmr: number;
      games: number;
      league: string | null;
      region: string | null;
    }>;
    topRace: string | null;
    topMmr: number | null;
    ladderIdentity: {
      pulseCharacterId: string | null;
      toonHandle: string | null;
      displayName: string | null;
      region: string | null;
      confirmed: boolean;
      replayName: string | null;
    };
  } | null>;
  repairResumedReplayCountersForUser(userId: string): Promise<number>;
}

export interface GamesService {
  db: import("../db/connect").DbContext;
  gameStatsWrites?: Pick<import("./gameStatsWrites").GameStatsWrites, "capture">;
  neighbors: import("./games").GamesService["neighbors"];
  list(
    userId: string,
    opts?: { limit?: number; before?: Date; oppPulseId?: string },
  ): Promise<{ items: object[]; nextBefore: Date | null }>;
  listAnalysisCorpus(
    userId: string,
    opts?: { limit?: number; cursor?: string; signal?: AbortSignal },
  ): Promise<{ items: object[]; nextCursor: string | null }>;
  get(userId: string, gameId: string): Promise<object | null>;
  findMany(userId: string, gameIds: string[]): Promise<object[]>;
  /** Ids from ``gameIds`` with a stored row (quarantined rows included). */
  existingGameIds(userId: string, gameIds: string[]): Promise<string[]>;
  staleFingerprintIds?: import("./games").GamesService["staleFingerprintIds"];
  refreshFingerprints?: import("./games").GamesService["refreshFingerprints"];
  upsert(userId: string, game: object & { gameId: string }, admissionOwner?: import("./gameStatsWrites").GameStatsOwner, options?: { replaceAnalysis?: boolean }): Promise<boolean>;
  upsertWithRevision?(
    userId: string,
    game: object & { gameId: string },
    admissionOwner?: import("./gameStatsWrites").GameStatsOwner,
    options?: { replaceAnalysis?: boolean; replaySyncRun?: string; needsTag?: boolean; fingerprintBatch?: import("./fingerprintChanges").FingerprintChanges },
  ): Promise<{
    created: boolean;
    customBuildRevision: string;
    spatial?: Record<string, unknown>;
    excluded?: boolean;
  }>;
  quarantineResumedReplay(
    userId: string,
    game: object & {
      gameId: string;
      date: string | Date;
      resumedReplayGameIds?: string[];
    },
    admissionOwner?: import("./gameStatsWrites").GameStatsOwner,
  ): Promise<{
    created: boolean;
    newlyFlaggedExisting: number;
    gameIds: string[];
  }>;
  stats(userId: string): Promise<{ total: number; latest: Date | null }>;
  replayArchiveStatus(userId: string): Promise<{
    totalGames: number;
    archivedGames: number;
    missingGames: number;
    archiveComplete: boolean;
  }>;
  replayArchiveMarkers(
    userId: string,
    gameIds: string[],
  ): Promise<Map<string, {
    available: boolean;
    sizeBytes?: number;
    sha256?: string;
    storedAt?: Date | string;
  }>>;
  sessionPublicationGuard?(userId: string): (() => void) | null;
  todaySession(
    userId: string,
    timezone?: string,
    opts?: { refreshCurrentMmr?: boolean; reuseRecent?: boolean },
  ): Promise<{
    wins: number;
    losses: number;
    games: number;
    mmrStart?: number;
    mmrCurrent?: number;
    league?: string;
    region?: string;
    sessionStartedAt?: string;
    sessionGapMinutes?: number;
    sessionPolicySource?: "preference" | "auto-overlay" | "auto-player";
    storedSessionGapMinutes?: number | null;
    streak?: { kind: "win" | "loss"; count: number };
  }>;
  distinctMyToonHandles(userId: string, limit?: number): Promise<string[]>;
}

/**
 * Per-phase row shape returned by ``buildCompositions.computeCompositions``.
 * Mirrors the runtime contract so ``serverApi.ts`` on the web app can
 * type the /v1/custom-builds/:slug/compositions response without
 * duplicating the field list.
 */
export interface BuildUnitExample {
  gameId: string;
  count: number;
  timeSec: number;
}

export interface BuildUnitComparison {
  gameId: string;
  status: "observed" | "missing" | "not_reached" | "not_in_cohort";
  baselineGames: number;
  sampleTimeSec?: number;
  units: Array<{
    token: string;
    count: number;
    median: number | null;
    p25: number | null;
    p75: number | null;
    delta: number | null;
  }>;
}

export interface BuildUnitSummary {
  metric: "peak_alive" | "snapshot_alive";
  source: "unit_timeline";
  observedGames: number;
  missingGames: number;
  emptyArmyGames: number;
  comparison?: BuildUnitComparison;
  units: Array<{
    token: string;
    mean: number;
    median: number;
    p25: number;
    p75: number;
    min: number;
    max: number;
    gamesPresent: number;
    sampleGameIds: string[];
    whenPresent: { median: number; p25: number; p75: number };
    examples: { typical?: BuildUnitExample; high?: BuildUnitExample; absent?: BuildUnitExample };
  }>;
}

export interface BuildCheckpoint {
  timeSec: number;
  reachedGames: number;
  endedGames: number;
  unitSummary: BuildUnitSummary;
}

export interface BuildComparisonGame {
  gameId: string;
  date: string | null;
  map: string | null;
  result: string | null;
  myRace: string | null;
  oppRace: string | null;
  opponentName: string | null;
  durationSec: number;
}

export interface BuildPhaseRow {
  unitSummary?: BuildUnitSummary;
  window?: { medianStartSec: number | null; medianEndSec: number | null };
  signatures: Array<{
    key: string;
    units: Array<{ token: string; count: number }>;
    sampleCount: number;
    wins: number;
    losses: number;
    winRate: number;
    sampleGameIds: string[];
  }>;
  tech: Array<{
    token: string;
    sampleCount: number;
    medianFirstSeen: number;
    p25: number;
    p75: number;
  }>;
  upgrades: Array<{
    token: string;
    sampleCount: number;
    medianFirstSeen: number;
    p25: number;
    p75: number;
  }>;
}

/**
 * Phase-aware compositions payload for the scouting widget. Keys on
 * ``perPhase`` are ``"early" | "earlyMid" | "mid" | "midLate" | "late"``;
 * record-shape used here so the consumer can iterate without a fixed
 * union literal (server may add phases in future revisions of the
 * classifier).
 */
export interface BuildPhasePayload {
  slug: string;
  name: string;
  /** Which side of the game the phase trajectory was scored from.
   *  Echoed by the API so the client can render the panel header
   *  accurately ("What you typically do" vs "What they typically do")
   *  without re-deriving from the saved build's stored field. */
  perspective?: "you" | "opponent";
  sampleSize: Record<string, number>;
  perPhase: Record<string, BuildPhaseRow>;
  checkpoints?: BuildCheckpoint[];
  comparisonGames?: BuildComparisonGame[];
  finalPhaseDistribution: Record<string, number>;
  flags: string[];
}

/**
 * Sankey-shaped transitions payload for the BuildDetail transitions
 * tab. The ``transitions`` half of the unified bundle, split out so
 * the route can be requested independently of the heavier compositions
 * one.
 */
export interface BuildTransitionsPayload {
  slug: string;
  name: string;
  transitions: {
    nodes: Array<{
      id: string;
      label: string;
      column: 0 | 1 | 2 | 3;
      kind: "build" | "oppStrategy" | "finalPhase" | "lateComp" | "oppRace";
      games: number;
      wins: number;
      losses: number;
      iconTokens?: string[];
    }>;
    edges: Array<{
      from: string;
      to: string;
      games: number;
      wins: number;
      losses: number;
      winRate: number;
    }>;
    rare: { collapsedNodes: number; collapsedEdges: number };
  };
}

export interface CustomBuildRecord {
  slug?: string;
  name?: string;
  race?: string;
  vsRace?: string;
  perspective?: "you" | "opponent";
  rules?: object[];
  isPublic?: boolean;
  communityAuthorName?: string;
  publishAnonymously?: boolean;
  forkedFrom?: { communitySlug: string; version: string; savedAt?: string };
}

export interface ReclassifyQueueResult {
  status: string;
  generation: string | null;
  sequence?: number;
  requestedAt: Date;
}

export interface CustomBuildsService {
  list(userId: string): Promise<object[]>;
  listPage(userId: string, opts?: Record<string, unknown>): Promise<{
    items: object[];
    total: number;
    libraryTotal: number;
    limit: number;
    nextCursor: string | null;
    truncated: boolean;
  }>;
  libraryMeta(userId: string): Promise<{
    total: number;
    limit: number | null;
    truncated: boolean;
  }>;
  get(userId: string, slug: string): Promise<object | null>;
  upsert(userId: string, build: object & { slug: string }, options?: { recordLibraryHistory?: boolean }): Promise<void>;
  softDelete(userId: string, slug: string): Promise<void>;
  evaluateBuild(
    userId: string,
    slug: string,
    opts?: { signal?: AbortSignal },
  ): Promise<object | null>;
  evaluateBuildPhases(
    userId: string,
    slug: string,
    opts?: {
      includeTransitions?: boolean;
      compareGameId?: string;
      perspective?: "you" | "opponent";
      /**
       * Optional opponent-strategy axis. When set, the matched set is
       * further restricted to games where ``opponent.strategy`` equals
       * the requested value — the BuildVsStrategyComparison drill-down
       * passes it through so the left column describes the same cell
       * as the matrix the user clicked.
       */
      strategyName?: string | null;
      /**
       * Parsed global filter bar (see util/parseQuery.parseFilters);
       * restricts the game cohort the phases are computed over.
       */
      filters?: object;
      signal?: AbortSignal;
    },
  ): Promise<
    | null
    | (BuildPhasePayload & { transitions?: BuildTransitionsPayload["transitions"] })
  >;
  evaluateAllStats(userId: string, opts?: { signal?: AbortSignal; slugs?: string[] }): Promise<object[]>;
  latestGameDateMs(userId: string): Promise<number>;
  enqueueReclassify(
    userId: string,
    slug: string,
    opts?: {
      replace?: boolean;
      previousNames?: string[];
    },
  ): Promise<ReclassifyQueueResult>;
  enqueueReclassifyAll(
    userId: string,
    opts?: {
      clearUnmatched?: boolean;
      previousNamesBySlug?: Record<string, string[]>;
    },
  ): Promise<ReclassifyQueueResult & { builds: number }>;
  getReclassifyStatus(userId: string): Promise<{
    status: "idle" | "queued" | "running" | "retry" | "complete" | "failed";
    generation?: string;
    requestedAt?: Date;
    startedAt?: Date;
    completedAt?: Date;
    failedAt?: Date;
    retryAt?: Date;
    attempts?: number;
    progress: {
      builds: number;
      scanned: number;
      tagged: number;
      cleared: number;
      deferred: number;
    };
    error?: string;
  }>;
  recoverQueuedReclassifications(): Promise<void>;
  stopReclassifications(): Promise<void>;
  cancelUserReclassifications(userId: string): Promise<void>;
  reclassify(
    userId: string,
    slug: string,
    opts?: {
      replace?: boolean;
      previousName?: string;
      previousNames?: string[];
      signal?: AbortSignal;
      jobSequence?: number;
    },
  ): Promise<{
    slug: string;
    name: string;
    scanned: number;
    matched: number;
    tagged: number;
    cleared: number;
    ruleCount: number;
  } | null>;
  reclassifyAll(
    userId: string,
    opts?: {
      clearUnmatched?: boolean;
      signal?: AbortSignal;
      previousNamesBySlug?: Record<string, string[]>;
      assertLease?: () => Promise<void>;
      leaseAuthority?: import("./gameStatsCustomBuildEof").EofJobLease;
      owner?: import("./gameStatsWrites").GameStatsOwner | null;
      fenceId?: string;
      jobSequence?: number;
      onProgress?: (progress: {
        builds: number;
        scanned: number;
        tagged: number;
        cleared: number;
        deferred: number;
      }) => void | Promise<void>;
    },
  ): Promise<{
    builds: number;
    scanned: number;
    tagged: number;
    cleared: number;
    deferred: number;
    perBuild: Array<{ slug: string; name: string; matched: number; tagged: number }>;
    perBuildTruncated: boolean;
  }>;
  tagSingleGame(
    userId: string,
    game: {
      gameId?: string;
      myRace?: string | null;
      myBuild?: string | null;
      buildLog?: string[];
      oppBuildLog?: string[];
      spatial?: {
        buildings?: object[];
        my_proxies?: object[];
        opp_proxies?: object[];
        my_proxy_classification_v?: number;
        opp_proxy_classification_v?: number;
      };
      opponent?: { race?: string | null } | null;
    },
    opts?: { expectedRevision?: string | null; statsOwner?: import("./gameStatsWrites").GameStatsOwner },
  ): Promise<
    | null
    | {
        gameId: string;
        matched: number;
        chosen: string | null;
        chosenByPerspective?: {
          you: string | null;
          opponent: string | null;
        };
        ruleCount: number;
        /** The "you" definition slug the stored row now carries, null when none. */
        userSlug?: string | null;
      }
  >;
}

/**
 * The build check-in surface the replay ingest route needs
 * (services/buildIntents.js ``BuildIntentsService``).
 */
export interface BuildIntentBinder {
  bindIngestedGame(
    userId: string,
    game: Record<string, any>,
    opts: { created: boolean; spatial?: unknown; statsOwner?: import('./gameStatsWrites').GameStatsOwner },
  ): Promise<{ bound: boolean; status: string } | null>;
}

export interface ParsedBuildLogEvent {
  time: number;
  name: string;
  race?: string;
  category?: string;
  is_building?: boolean;
  is_proxy?: boolean;
  proxy_classification_known?: boolean;
}

export interface PerGameComputeServiceListedGame {
  gameId: string;
  myBuild: string | null;
  /** Server-owned replay payload revision used to fence background writes. */
  customBuildRevision?: string | null;
  customBuildSlug?: string | null;
  /** Opponent-perspective custom-build provenance. Kept separate so the same
   * replay can carry both a user build and an opponent strategy match. */
  customOpponentStrategySlug?: string | null;
  /** Server-private opponent-detail writer lease, exposed only to internal
   * classifier pages so destructive work can defer until the blob is stable. */
  opponentBuildOrderWriteLease?: {
    id: string;
    leaseUntil: Date | null;
  } | null;
  myRace: string | null;
  oppRace: string | null;
  /** Embedded opponent block. ``strategy`` is what the StrategyPhases
   *  service filters on for the BuildVsStrategyComparison drill-down. */
  opponent: {
    displayName?: string | null;
    race?: string | null;
    strategy?: string | null;
  } | null;
  events: ParsedBuildLogEvent[];
  oppEvents: ParsedBuildLogEvent[];
  result: string | null;
  date: Date | null;
  map: string | null;
  /** Present only when `listForRulePreview` is called with
   *  `{ includeMacroBreakdown: true }`. The buildCompositions
   *  service is the primary consumer; rule preview / reclassify
   *  paths never request it. */
  macroBreakdown?: object | null;
  detailAvailableYou?: boolean;
  detailAvailableOpponent?: boolean;
  detailAvailable?: boolean;
}

/** A heartbeat's sanitized sync report (services/syncReport.js). Owner-only:
 * `unresolvedNames` holds other players' names and toon handles. */
export interface SyncReport {
  pending?: number;
  archivePending?: number;
  paused?: boolean;
  foldersWatched?: number;
  missingFolders?: number;
  lastUploadAt?: Date;
  lastErrorCode?: string;
  skipped?: Record<string, number>;
  /** Distinct still-skipped replay paths attempted in the last seven days of
   * the current agent runtime. Missing on older agents; skipped is inventory. */
  recentUnresolved?: number;
  rejected?: number;
  filtered?: number;
  unresolvedNames?: Array<{ name: string; toonHandle: string; count: number }>;
}

export interface DeviceListItem {
  deviceId: string;
  userId: string;
  createdAt: Date;
  lastSeenAt: Date | null;
  hostname?: string;
  label?: string;
  agentVersion?: string;
  agentOs?: string;
  agentOsRelease?: string;
  sync?: SyncReport;
  syncReportedAt?: Date;
}

export interface DevicePairingsService {
  start(metadata?: { hostname?: string; os?: string; version?: string }, ip?: string): Promise<{ code: string; expiresAt: Date }>;
  claim(userId: string, code: string, ip?: string): Promise<DevicePairingInfo>;
  preview(code: string, ip?: string): Promise<DevicePairingInfo>;
  setLabel(userId: string, deviceId: string, label: unknown): Promise<boolean>;
  poll(
    code: string,
  ): Promise<
    | { status: "pending" }
    | { status: "expired" }
    | { status: "ready"; deviceToken: string; userId: string }
  >;
  findTokenByHash(hash: string): Promise<{ userId: string; deviceId: string } | null>;
  listDevices(userId: string): Promise<DeviceListItem[]>;
  latestAgent(userId: string): Promise<{ paired: boolean; version: string | null; lastSeenAt: Date | null }>;
  revoke(userId: string, tokenHash: string): Promise<void>;
  revokeById(userId: string, deviceId: string): Promise<boolean>;
  recordHeartbeat(
    userId: string,
    tokenHash: string,
    body: {
      version?: string;
      os?: string;
      osRelease?: string;
      hostname?: string;
      sync?: unknown;
    },
  ): Promise<{ receivedAt: Date; syncAccepted?: boolean }>;
}

export interface DevicePairingInfo {
  sameNetwork: boolean;
  device: { deviceId: string; hostname: string; os: string; version: string };
}

export interface OverlayTokensService {
  rotate(userId:string, token:string):Promise<{pending:boolean,token?:string,unavailable?:boolean,revoked?:boolean}>;
  rename(userId:string, token:string, label:unknown):Promise<{label:string}>;
  isReplaced(token:string):Promise<boolean>;
  replacementReceipts(userId:string):Promise<Array<{from:string;to:string}>>;
  withWrite<T>(token:string,work:()=>Promise<T>):Promise<T>;
  create(userId: string, label: string): Promise<object>;
  list(userId: string): Promise<
    Array<{
      token: string;
      label: string;
      createdAt: Date;
      lastSeenAt?: Date | null;
      revokedAt?: Date | null;
      rotationPending?: boolean;
      replacedBy?: string;
      enabledWidgets: string[];
      profile?: { v: 1; theme: Record<string, unknown>; widgetOptions: Record<string, { durationSec: number | null }>; credit?: boolean; ghostVoice?: boolean };
      profileRevision?: number;
    }>
  >;
  resolve(token: string): Promise<
    | {
        userId: string;
        label: string;
        enabledWidgets: string[];
        profile?: { v: 1; theme: Record<string, unknown>; widgetOptions: Record<string, { durationSec: number | null }>; credit?: boolean; ghostVoice?: boolean };
        profileRevision?: number;
      }
    | null
  >;
  revoke(userId: string, token: string): Promise<boolean>;
  setWidgetEnabled(
    userId: string,
    token: string,
    widget: string,
    enabled: boolean,
  ): Promise<{ enabledWidgets: string[] }>;
  setEnabledWidgets(userId: string, token: string, enabled: unknown, expectedEnabled?: unknown): Promise<{ enabledWidgets: string[] }>;
  setProfile(userId: string, token: string, profile: unknown, expectedRevision: unknown): Promise<{ profile: { v: 1; theme: Record<string, unknown>; widgetOptions: Record<string, { durationSec: number | null }>; credit?: boolean; ghostVoice?: boolean }; profileRevision: number }>;
  tokenBelongsToUser(userId: string, token: string): Promise<boolean>;
  readOwnedProfile(userId: string, token: string): ReturnType<import("./overlayTokens").OverlayTokensService["readOwnedProfile"]>;
}

export interface AggregationsService {
  resolveMomentumPolicy(userId: string, override: unknown): Promise<{
    sessionGapMinutes: number; sessionPolicyGeneration: number;
    lease: ReturnType<import("./sessionPolicy").SessionPolicyService["lease"]> | null;
  }>;
  assertSessionPolicy(lease: ReturnType<import("./sessionPolicy").SessionPolicyService["lease"]> | null): void;
  explorer(userId: string, filters: Record<string, any>, opts: ReturnType<typeof import('./trendsExplorer').parseExplorerOptions>): Promise<any>;
  summary(userId: string, filters: object): Promise<object>;
  captureStrengthCurve?(): Promise<import('./strengthCurveSnapshots').CurveSnapshot|null>;
  matchups(userId: string, filters: object, snapshot?: import('./strengthCurveSnapshots').CurveSnapshot): Promise<object>;
  maps(userId: string, filters: object, snapshot?: import('./strengthCurveSnapshots').CurveSnapshot): Promise<object>;
  buildVsStrategy(userId: string, filters: object, snapshot?: import('./strengthCurveSnapshots').CurveSnapshot): Promise<object>;
  randomSummary(userId: string, filters: object, opts?: { memo?: boolean }): Promise<object>;
  timeseries(
    userId: string,
    opts: { interval?: "day" | "week" | "month"; tz?: string },
    filters: object,
  ): Promise<object>;
  gamesList(
    userId: string,
    filters: object,
    opts?: {
      search?: string;
      sort?: string;
      limit?: number;
      offset?: number;
      resultBucket?: "win" | "loss";
    },
  ): Promise<object>;
  distinctMaps(userId: string): Promise<
    Array<{
      map: string;
      count: number;
      firstSeen: Date | null;
      lastSeen: Date | null;
    }>
  >;
  mapMatchups(userId: string, filters: object, snapshot?: import('./strengthCurveSnapshots').CurveSnapshot): Promise<object>;
  unitTradePreview(userId: string, filters: object): Promise<object>;
  macroSummary(userId: string, filters: object): Promise<object>;
  matchupTimeseries(
    userId: string,
    opts: { interval?: "day" | "week" | "month"; tz?: string; groupByOwnRace?: boolean },
    filters: object, snapshot?: import('./strengthCurveSnapshots').CurveSnapshot,
  ): Promise<{
    interval: "day" | "week" | "month";
    points: Array<{
      bucket: Date;
      race: "P" | "T" | "Z" | "R" | "U";
      myRace?: "P" | "T" | "Z" | "R" | "U";
      matchup?: string;
      wins: number;
      losses: number;
      total: number;
      winRate: number;
    }>;
    ratingSeries?: Array<{
      myRace: string;
      race: string;
      matchup: string;
      totalGames: number;
      sampleGames: number;
      windowGames: number;
      ratedGames: number;
      excludedNoMmr: number;
      perfRating: number | null;
      points: Array<{ date: Date; games: number; ratedGames: number; excludedNoMmr: number; perfRating: number | null }>;
    }>;
  }>;
  dayHourHeatmap(userId: string, opts: object, filters: object): Promise<object>;
  lengthBuckets(userId: string, filters: object): Promise<{
    buckets: Array<{
      bucket: string;
      wins: number;
      losses: number;
      total: number;
      winRate: number;
      avgSec: number;
    }>;
    summary: {
      games: number;
      totalSec: number;
      avgSec: number | null;
      medianSec: number | null;
      longGameRate: number;
    };
    matchups: Array<{
      matchup: string;
      myRace: "P" | "T" | "Z" | "R" | "U";
      opponentRace: "P" | "T" | "Z" | "R" | "U";
      games: number;
      wins: number;
      losses: number;
      totalSec: number;
      avgSec: number | null;
      medianSec: number | null;
      avgWinSec: number | null;
      avgLossSec: number | null;
      longGameRate: number;
    }>;
  }>;
  activityCalendar(
    userId: string,
    opts: object,
    filters: object,
  ): Promise<object>;
  mmrProgression(userId: string, opts: object, filters: object): Promise<object>;
  momentum(userId: string, filters: object, opts?: object): Promise<object>;
  oppMmrBuckets(userId: string, filters: object, opts?: object): Promise<object>;
  oppMmrBucketGames(
    userId: string,
    filters: object,
    opts?: object,
  ): Promise<object>;
  myBuildMixOverTime(
    userId: string,
    opts: object,
    filters: object,
  ): Promise<object>;
  oppStrategyMixOverTime(
    userId: string,
    opts: object,
    filters: object,
  ): Promise<object>;
  mapTrend(userId: string, opts: object, filters: object): Promise<object>;
  netMmrByMatchup(
    userId: string,
    filters: object,
    opts?: { tz?: string; groupByOwnRace?: boolean },
  ): Promise<object>;
  netMmrByOpponent(
    userId: string,
    filters: object,
    opts?: {
      opponentRace?: "P" | "T" | "Z" | "R" | "U";
      myRace?: "P" | "T" | "Z" | "R" | "U";
      search?: string;
      minPairs?: number;
      sort?: string;
      order?: "asc" | "desc";
      limit?: number;
      offset?: number;
    },
  ): Promise<object>;
}

export interface StreakService {
  current(
    userId: string,
    filters?: object,
  ): Promise<{
    kind: "win" | "loss" | null;
    count: number;
    lastGameAt: string | null;
  }>;
}

export interface BuildsService {
  list(userId: string, filters: object): Promise<object[]>;
  detail(
    userId: string,
    name: string,
    filters: object,
  ): Promise<object | null>;
  oppStrategies(userId: string, filters: object): Promise<object[]>;
}

export interface StrategyPhasesService {
  evaluate(
    userId: string,
    strategyName: string,
    opts?: {
      perspective?: "you" | "opponent";
      compareGameId?: string;
      /**
       * Optional user-build axis. When set, the matched set is further
       * restricted to games where ``myBuild`` equals the requested
       * value — the BuildVsStrategyComparison drill-down passes it
       * through so the right column describes the same cell as the
       * matrix the user clicked, not the strategy's full marginal
       * across every build the user plays.
       */
      buildName?: string | null;
      /**
       * Parsed global filter bar (see util/parseQuery.parseFilters);
       * restricts the game cohort the phases are computed over.
       */
      filters?: object;
      signal?: AbortSignal;
    },
  ): Promise<null | {
    name: string;
    total: number;
    perspective: "you" | "opponent";
    sampleSize: Record<string, number>;
    perPhase: Record<string, object>;
    finalPhaseDistribution: Record<string, number>;
    medianCrossings: {
      earlyMidAt: number | null;
      midAt: number | null;
      midLateAt: number | null;
      lateAt: number | null;
    };
    durationP95Sec: number;
    flags: string[];
    sampleLimit: number;
    sampleTruncated: boolean;
    checkpoints?: BuildCheckpoint[];
    comparisonGames?: BuildComparisonGame[];
  }>;
  evaluateByBuildName(
    userId: string,
    buildName: string,
    opts?: {
      perspective?: "you" | "opponent";
      compareGameId?: string;
      /**
       * Optional opponent-strategy axis. When set, the matched set is
       * further restricted to games where ``opponent.strategy`` equals
       * the requested value — the drill-down passes it through so the
       * left column describes the build × strategy cell.
       */
      strategyName?: string | null;
      /**
       * Parsed global filter bar (see util/parseQuery.parseFilters);
       * restricts the game cohort the phases are computed over.
       */
      filters?: object;
      signal?: AbortSignal;
    },
  ): Promise<null | {
    name: string;
    total: number;
    perspective: "you" | "opponent";
    sampleSize: Record<string, number>;
    perPhase: Record<string, object>;
    finalPhaseDistribution: Record<string, number>;
    medianCrossings: {
      earlyMidAt: number | null;
      midAt: number | null;
      midLateAt: number | null;
      lateAt: number | null;
    };
    durationP95Sec: number;
    flags: string[];
    sampleLimit: number;
    sampleTruncated: boolean;
    checkpoints?: BuildCheckpoint[];
    comparisonGames?: BuildComparisonGame[];
  }>;
  latestGameDateMs(userId: string): Promise<number>;
}

export interface PerGameComputeService {
  hasGame(userId: string, gameId: string): Promise<boolean>;
  buildOrder(userId: string, gameId: string, opts?: { admin?: boolean }): Promise<object | null>;
  macroBreakdown(userId: string, gameId: string): Promise<object | null>;
  mapPlayback(userId: string, gameId: string): Promise<object | null>;
  apmCurve(userId: string, gameId: string): Promise<object | null>;
  writeMacroBreakdown(
    userId: string,
    gameId: string,
    payload: { macroScore: number; top3Leaks?: object[]; breakdown: object },
  ): Promise<void>;
  writeApmCurve(userId: string, gameId: string, curve: object): Promise<void>;
  writeOpponentBuildOrder(
    userId: string,
    gameId: string,
    payload: { oppBuildLog: string[]; oppEarlyBuildLog?: string[] },
    opts?: { signal?: AbortSignal },
  ): Promise<void>;
  listForRulePreview(
    userId: string,
    opts?: {
      limit?: number;
      includeMacroBreakdown?: boolean;
      perspective?: "you" | "opponent" | "both";
      /**
       * Optional Mongo-level filter merged into the find query under
       * the user scope. Callers that already know the matchup (e.g.
       * the StrategiesTab build × strategy drill-down passing
       * ``{myBuild, "opponent.strategy"}``) push the predicate down
       * so the ``limit`` cap applies to matching games and the
       * analysis cohort doesn't get silently truncated by recency.
       */
      match?: Record<string, unknown>;
      /**
       * Parsed global filter bar (see util/parseQuery.parseFilters);
       * translated to a Mongo predicate via gamesMatchStage.
       */
      filters?: object;
    },
  ): Promise<PerGameComputeServiceListedGame[]>;
  iterateRulePreviewPages(
    userId: string,
    opts?: {
      limit?: number;
      pageSize?: number;
      perspective?: "you" | "opponent" | "both";
      includeMacroBreakdown?: boolean;
      filters?: object;
      signal?: AbortSignal;
      match?: Record<string, unknown>;
      metadataFilter?: (game: {
        gameId?: string;
        myBuild?: string | null;
        myRace?: string | null;
        opponent?: {
          displayName?: string | null;
          race?: string | null;
          strategy?: string | null;
        } | null;
      }) => boolean;
      strictDetails?: boolean;
      tolerateCorruptDetails?: boolean;
    },
  ): AsyncGenerator<{
    games: PerGameComputeServiceListedGame[];
    candidates: number;
    hasMore: boolean;
  }>;
}

export interface MacroBackfillService {
  start(
    userId: string,
    opts?: { limit?: number; force?: boolean; reason?: string },
  ): Promise<{ jobId: string; total: number; status: string }>;
  reportProgress(
    userId: string,
    jobId: string,
    payload: { gameId: string; ok: boolean; message?: string },
  ): Promise<void>;
  status(userId: string, jobId: string): Promise<object | null>;
  latest(userId: string): Promise<object[]>;
}

export interface ImportService {
  scan(
    userId: string,
    body: { folder?: string; since_iso?: string; until_iso?: string },
  ): Promise<{ jobId: string; status: string }>;
  start(
    userId: string,
    body: {
      folder: string;
      workers?: number;
      since_iso?: string;
      until_iso?: string;
      force?: boolean;
    },
  ): Promise<{ jobId: string; status: string; workers: number }>;
  cancel(userId: string): Promise<{ ok: boolean; cancelled: number; jobId?: string }>;
  status(userId: string): Promise<object>;
  list(userId: string): Promise<object>;
  reportProgress(
    userId: string,
    jobId: string,
    payload: object,
  ): Promise<object>;
  cores(userId: string): Promise<object>;
  setHostInfo(
    userId: string,
    payload: { cores?: number; replayFolders?: string[] },
  ): Promise<object>;
  extractIdentities(userId: string, body: { folder?: string }): Promise<object>;
  pickFolder(userId: string): Promise<object>;
  agentStart(
    userId: string,
    body: { total?: number; folder?: string },
  ): Promise<{ ok: boolean; jobId: string; existing: boolean }>;
}

export interface SpatialHeatmapOptions {
  grid?: number;
  /** Owner-scoped opponent identity clause (OpponentsService.identityClause). */
  opponent?: Record<string, any> | null;
}

export interface SpatialService {
  maps(userId: string, filters: object): Promise<object[]>;
  buildings(userId: string, map: string, filters: object, opts?: SpatialHeatmapOptions): Promise<object>;
  proxy(userId: string, map: string, filters: object, opts?: SpatialHeatmapOptions): Promise<object>;
  battle(userId: string, map: string, filters: object, opts?: SpatialHeatmapOptions): Promise<object>;
  deathZone(userId: string, map: string, filters: object, opts?: SpatialHeatmapOptions): Promise<object>;
  opponentProxies(userId: string, map: string, filters: object, opts?: SpatialHeatmapOptions): Promise<object>;
  invalidateForUser(userId: string): void;
}

export interface CatalogService {
  catalog(): Promise<object>;
  catalogLookup(): { lookup: (rawName: string) => object | null };
  definitions(): Promise<object>;
  exportCsv(userId: string, filters: object): AsyncGenerator<string, void, void>;
  prepareCsv(userId: string, filters: object, opts?: {search?: unknown; result?: unknown; matchup?: unknown; sort?: unknown; signal?: AbortSignal}): Promise<{truncated: boolean; stream: AsyncGenerator<string, void, void>}>;
  mapImagePath(
    name: string,
    opts?: { variant?: "layout" },
  ): {
    path: string;
    contentType: string;
    etag?: string;
  } | null;
  playbackInfo(): object;
}

export interface AgentVersionService {
  latest(opts?: { channel?: string; platform?: string }): Promise<object | null>;
  publish(payload: object): Promise<{ channel: string; version: string }>;
  history(opts?: { channel?: string }): Promise<object[]>;
}

/** Private bounded history service. DTOs never expose policy publication leases. */
export type SessionHistoryService = import("./sessionHistory").SessionHistoryService;
export type { HistorySummary, HistoryList, HistoryCurrent, HistoryDetail, HistoryGame } from "./sessionHistoryTypes";
