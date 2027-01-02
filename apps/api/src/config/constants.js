"use strict";

/**
 * App-wide constants. Magic numbers/strings live here, never inline.
 */

const DEFAULTS = Object.freeze({
  PORT: 8080,
  LOG_LEVEL: "info",
  DB_NAME: "sc2tools_saas",
  // 600 (was 120): agent initial-import bursts tripped 429s at 120/min,
  // which also shrank the agent's adaptive upload batch size. The agent's
  // Retry-After handling still bounds worst-case load.
  RATE_LIMIT_PER_MINUTE: 600,
  // Per-process replay-ingest admission. One active batch is conservative on
  // Render Starter: excess requests receive a retryable 503 before their
  // multi-megabyte JSON bodies are parsed.
  REPLAY_INGEST_MAX_ACTIVE: 1,
  // Games per user per UTC day accepted from in-browser (Clerk-session)
  // ingest. Far above a real history import (~a few thousand replays), low
  // enough that a scripted browser session cannot flood the single ingest
  // lane indefinitely. Device-token (desktop agent) uploads are never capped.
  BROWSER_INGEST_DAILY_CAP: 5000,
  // Keep-alive heartbeat for Render's "starter" idle timeout (15min). 13min
  // gives a healthy safety margin and stays just below typical CDN cache
  // windows so the upstream actually sees the request.
  KEEPALIVE_INTERVAL_MS: 13 * 60 * 1000,
  // Browser replay backup: let the API add the PUT-only CORS rule browsers
  // need to the private R2 replay bucket (services/replayFilesCors.js).
  // R2_BROWSER_CORS_AUTO=0 keeps the verification probe but skips the write.
  R2_BROWSER_CORS_AUTO: true,
});

const SERVICE = Object.freeze({
  NAME: "sc2tools-api",
  ROUTE_PREFIX: "/v1",
});

const COLLECTIONS = Object.freeze({
  USERS: "users",
  PROFILES: "profiles",
  OPPONENTS: "opponents",
  // User-authored scouting notes live separately from the derived
  // opponents aggregate. Admin rebuilds can safely drop/recreate the
  // aggregate without erasing notes the user wrote by hand.
  OPPONENT_NOTES: "opponent_notes",
  // One private notes system: opponent notes (one per exact account, with
  // tags, stream/private visibility and account/player scope) and
  // timestamped game notes. Legacy ``opponent_notes`` rows move here in
  // bounded per-user batches (services/notes.js ``ensureMigrated``).
  NOTES: "notes",
  GAMES: "games",
  FINGERPRINT_PROFILES: "fingerprint_profiles",
  FINGERPRINT_CHANGES: "fingerprint_changes",
  // Per-game heavy fields (build logs, macroBreakdown, apmCurve,
  // spatial). Split out of ``games`` in v0.4.3 so list-page queries
  // can scan slim metadata without dragging ~40 kB of detail data
  // into RAM per game. Keyed on the same ``{userId, gameId}`` tuple
  // as games. See ``services/gameDetails.js``.
  GAME_DETAILS: "game_details",
  CUSTOM_BUILDS: "custom_builds",
  CUSTOM_BUILD_JOBS: "custom_build_jobs",
  // Prior versions of each saved build (newest 20 per build), written on
  // every save; restored through the normal save path.
  CUSTOM_BUILD_REVISIONS: "custom_build_revisions",
  DEVICE_PAIRINGS: "device_pairings",
  DEVICE_TOKENS: "device_tokens",
  OVERLAY_TOKENS: "overlay_tokens",
  MULTICHAT_STUDIO: "multichat_studio",
  MULTICHAT_SOUNDS: "multichat_sounds",
  MULTICHAT_ENGAGEMENT_EVENTS: "multichat_engagement_events",
  MULTICHAT_VIEWERS: "multichat_viewers",
  MULTICHAT_PREDICTIONS: "multichat_predictions",
  MULTICHAT_CLIP_MOMENTS: "multichat_clip_moments",
  // Official OAuth connections live outside generic user preferences so
  // encrypted refresh/access tokens can never leak to an overlay response.
  PLATFORM_CONNECTIONS: "platform_connections",
  PUBLIC_YOUTUBE_ARCHIVES: "public_youtube_archives",
  PLATFORM_OAUTH_STATES: "platform_oauth_states",
  YOUTUBE_CREATE_OPERATIONS: "youtube_create_operations",
  PLATFORM_WEBHOOK_RECEIPTS: "platform_webhook_receipts",
  PLATFORM_EVENTS: "platform_events",
  TWITCH_AUTOMATION_RECEIPTS: "twitch_automation_receipts",
  TWITCH_REWARD_RECEIPTS: "twitch_reward_receipts",
  YOUTUBE_CHAPTER_RECEIPTS: "youtube_chapter_receipts",
  IMPORT_JOBS: "import_jobs",
  MACRO_JOBS: "macro_jobs",
  // Managed re-analysis runs (services/reanalysis.js): one active per owner,
  // a bounded current batch, never a history-sized id list.
  REANALYSIS_JOBS: "reanalysis_jobs",
  AGENT_RELEASES: "agent_releases",
  COMMUNITY_BUILDS: "community_builds",
  COMMUNITY_REPORTS: "community_reports",
  // One row per (community build, saver): the unique pair makes each
  // account's "Save to my library" count once toward ``saves``.
  COMMUNITY_SAVES: "community_saves",
  USER_BACKUPS: "user_backups",
  BACKUP_RESTORE_STAGING: "backup_restore_staging",
  PENDING_IDENTITY_DELETIONS: "pending_identity_deletions",
  ARCADE_LEADERBOARD: "arcade_leaderboard",
  // Admin notification feed — one row per signup/download event.
  // Drives the /admin Dashboard counters + /admin/notifications feed.
  ADMIN_EVENTS: "admin_events",
  SUPPORT_EMAIL_SYNC: "support_email_sync",
  SITE_PRESENCE: "site_presence",
  MATCH_ROOMS: "match_rooms",
  DAILY_TALLY: "daily_tally",
  SITE_CONFIG: "site_config",
  // Humdingers (ADR 0102): one row per account save slot, synced by the
  // /play/humdingers host page.
  HUMDINGERS_SAVES: "humdingers_saves",
  // Anonymous play totals, one row per UTC day; no user IDs.
  HUMDINGERS_PLAY_DAYS: "humdingers_play_days",
  // Peppered day+user hashes that count each player once a day (35-day TTL).
  HUMDINGERS_PLAY_PLAYERS: "humdingers_play_players",
  // One row per visit to the game page, kept with the account for 90 days
  // so admins can see who played and for how long (ADR 0103).
  HUMDINGERS_PLAY_SESSIONS: "humdingers_play_sessions",
  // Numbered chunks of a visit's run tape, keyed by its play session and
  // kept with the account for 90 days so admins can replay it (ADR 0113).
  HUMDINGERS_TAPE_CHUNKS: "humdingers_tape_chunks",
  GHOST_EXAMPLES: "ghost_examples",
  COACHING: "coaching_locker",
  // Global, cross-user SC2Pulse cache. One row per real SC2 account
  // (keyed by toon handle), shared by every platform user so the
  // expensive toon→characterId resolution and the current MMR / per-
  // race breakdown are pulled from sc2pulse.nephest.com ONCE and then
  // served to everyone who later runs into that opponent. NOT keyed by
  // userId — the per-user ``opponents`` rows stay private and read
  // their public Pulse fields from here. See ``services/pulseDirectory.js``.
  PULSE_ACCOUNTS: "pulse_accounts",
  // Global, cross-user SC2Pulse character → account/pro linkage cache.
  // One row per SC2Pulse character id, recording which Battle.net
  // account (``accountId``) and community-verified player identity
  // (``proId`` / ``proNickname``) SC2Pulse has unified it under. The
  // Opponents tab's "group by player" view reads this to merge
  // multiple opponent rows that are the same human. NOT keyed by
  // userId — the linkage is public SC2Pulse data, fetched once and
  // shared by everyone. See ``services/pulseCharacterLinks.js``.
  //
  // A row may also carry an optional ``identity`` sub-document: what
  // SC2Pulse lists for the character's exact Battle.net handle (names,
  // the account's name without its number, the account's other
  // characters). It is a separate, additive cache owned by
  // ``services/pulseIdentityStore.js``, which alone writes it. Only
  // ``services/accountStanding.js`` reads it as well, to apply a removal to
  // a whole account. It is never served after 30 days, and a row can hold
  // just ``pulseCharacterId`` and ``identity``. The names in it belong to
  // people who may not be SC2 Tools users, so it stays off every public
  // surface. See ``docs/barcode-account-evidence.md``.
  PULSE_CHARACTER_LINKS: "pulse_character_links",
  PLAYER_CHANNELS: "player_channels",
  // Opt-in, admin-approved public supporter wall on /donate.
  SUPPORTERS: "supporters",
  DONATION_MONTHS: "donation_months",
  PLAYER_IDENTITIES: "player_identities",
  PLAYER_IDENTITY_SUBMISSIONS: "player_identity_submissions",
  PLAYER_IDENTITY_DIRECTORY: "player_identity_directory",
  // Replay Review Exchange. Requests freeze a redacted snapshot of one of
  // the asker's games; comments pin a moment (and optionally a map point)
  // on that game's timeline. Karma is an append-only ledger whose unique
  // (commentId, kind, actorId) key makes every reward idempotent; blocks
  // are per-user mutes. See docs/reviews.md.
  REVIEW_REQUESTS: "review_requests",
  REVIEW_COMMENTS: "review_comments",
  REVIEW_KARMA_EVENTS: "review_karma_events",
  REVIEW_BLOCKS: "review_blocks",
  // Per-user in-app notifications (the header bell). Distinct from the
  // admin-only ``admin_events`` feed above.
  NOTIFICATIONS: "notifications",
  JOB_RUNS: "job_runs",
  PULSE_BALANCE_CURRENT: "pulse_balance_current",
  PULSE_BALANCE_DAILY: "pulse_balance_daily",
  PULSE_BALANCE_ARCHIVE: "pulse_balance_archive",
  // Nightly check-in correction aggregates for the admin classifier console
  // (services/classifierQuality.js). Counts only: no user or game ids.
  CLASSIFIER_QUALITY: "classifier_quality",
  ADMIN_AUDIT: "admin_audit",
  // Per-user, per-UTC-day counter of games accepted from browser ingest.
  // Short-lived (TTL) rows; see ``services/browserIngestQuota.js``.
  BROWSER_INGEST_DAILY: "browser_ingest_daily",
  REPLAY_SYNC_SESSIONS: "replay_sync_sessions",
  REPLAY_SYNC_AUDIT: "replay_sync_audit",
  // SC2 Tools Guides. ``guide_samples``: one compact, pseudonymous row per
  // eligible ladder game (build-log milestone times + army snapshots),
  // keyed by HMACs of userId/gameId — see services/guideSamples.js.
  // ``guide_stats``: the nightly cross-user aggregate (services/guideStats.js).
  // ``guide_notes``: admin-authored coach's notes per build page.
  GUIDE_SAMPLES: "guide_samples",
  GUIDE_STATS: "guide_stats",
  GUIDE_NOTES: "guide_notes",
  // ``guide_videos``: the site owner's YouTube build-order videos (channel
  // RSS + committed snapshot) shown on guide pages — services/guideVideos.js.
  GUIDE_VIDEOS: "guide_videos",
  // Build check-in: one short-lived row per live game key (registration,
  // pre-game declaration, randomizer roll, post-game answer) until the
  // uploaded replay binds it. TTL-reaped; see services/buildIntentLive.js.
  BUILD_INTENT_LIVE: "build_intent_live",
  // Personal goals with automatic progress (services/playerGoals.js): one
  // row per goal; at most 8 active per user via a unique {userId, slot}.
  PLAYER_GOALS: "player_goals",
  // Reports and delivery channels (docs/notifications.md).
  // ``stream_sessions``: one ≤5 kB post-stream report per ended stream,
  // capped at 100 per user. ``discord_hooks``: the user's own channel
  // webhooks (URL encrypted, last 4 shown). ``discord_outbox``: queued
  // posts with a 7-day TTL. ``push_subscriptions``: Web Push endpoints.
  STREAM_SESSIONS: "stream_sessions",
  DISCORD_HOOKS: "discord_hooks",
  DISCORD_OUTBOX: "discord_outbox",
  PUSH_SUBSCRIPTIONS: "push_subscriptions",
  // Revocable single-game share links: the ``_id`` is the unguessable
  // 16-character token in the public ``/g/<token>`` URL. At most
  // GAME_SHARES.MAX_ACTIVE live per user; see services/gameShares.js.
  GAME_SHARES: "game_shares",
});

const LIMITS = Object.freeze({
  REQUEST_BODY_BYTES: 5 * 1024 * 1024,
  // Original .SC2Replay uploads use direct-to-R2 signed URLs, but the API
  // still validates the declared and completed object size against this
  // ceiling. Matches the established public replay-preview limit.
  REPLAY_FILE_MAX_BYTES: 5 * 1024 * 1024,
  GAMES_PAGE_SIZE: 100,
  // General replay history is a single JSON response. Keep it bounded even
  // when a stale client asks for the old 20k Arcade payload; complete-history
  // analysis now uses the cursor-paged route below.
  GAMES_LIST_MAX: 2000,
  GAMES_LIST_DEFAULT: 2000,
  // The filtered /games-list aggregation already projects compact display
  // rows and powers a 5,000-row strategy drill-down. Keep its established
  // ceiling independent from the full-document /games route above.
  // Compact filtered replay rows used by the Strategies drill-down. The
  // largest production consumer requests 5,000; do not let a crafted query
  // materialise four times that many rows in one Mongo facet/JSON response.
  GAMES_FILTERED_LIST_MAX: 5000,
  // Dashboard Daily Pulse + Arcade need a complete (up to 20k) history,
  // but no single API response should materialise that whole corpus.  The
  // dedicated analysis-corpus route cursor-pages this many narrowly
  // projected rows at a time.
  GAMES_ANALYSIS_PAGE_SIZE: 2000,
  GAMES_ANALYSIS_PAGE_MAX: 2000,
  GAMES_ANALYSIS_CORPUS_MAX: 20000,
  OPPONENTS_PAGE_SIZE: 100,
  // The analyzer SPA can request up to this many opponents in one
  // call so users with thousands of replays don't have to flip
  // through pages just to see the full table. Cursor pagination
  // (`before`) still works above this; this is a per-request ceiling.
  OPPONENTS_LIST_MAX: 5000,
  // Opponent replay history is deliberately paged instead of accumulated in
  // the browser. AllGamesTable renders both desktop and mobile row trees, so
  // keeping each page at 200 bounds both Mongo response size and DOM cost even
  // for accounts with tens of thousands of replays.
  OPPONENT_GAMES_PAGE_SIZE: 200,
  OPPONENT_GAMES_LIST_MAX: 200,
  OPPONENT_NOTES_MAX_LENGTH: 500,
  // Unified notes (services/notesPolicy.js). Game notes are private and
  // capped per game; review tags are the small queue labels on a game row.
  NOTE_TEXT_MAX_LENGTH: 500,
  NOTE_TAGS_MAX: 8,
  NOTE_TAG_MAX_LENGTH: 24,
  GAME_NOTES_MAX: 200,
  REVIEW_TAGS_MAX: 5,
  PAIRING_CODE_TTL_SEC: 600,
  PAIRING_CODE_LEN: 6,
  CSV_EXPORT_MAX_ROWS: 50000,
  TIMESERIES_MAX_BUCKETS: 365,
  IMPORT_JOB_HISTORY: 50,
  MACRO_JOB_HISTORY: 50,
  // POST /v1/games/exists: ids per request. 500 ids x 200 ASCII chars is
  // ~100 kB, well inside the ordinary 256 kB JSON parser; real ids (date |
  // opponent | map | seconds) are far shorter even with non-Latin names.
  GAMES_EXISTS_MAX_IDS: 500,
  // Game ids are bounded to the same length everywhere they are accepted.
  GAME_ID_MAX_LENGTH: 200,
});

// Reported parse provenance, never an attestation or a current-version guess.
// Keep the existing bounded version syntax for forward compatibility; cohort
// comparison applies its own numeric/prerelease rules to these reported values.
const ANALYSIS_VERSION_PATTERN =
  "^[0-9]+\\.[0-9]+\\.[0-9]+(?:-[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?$";
const INGEST_PROVENANCE = Object.freeze({
  SOURCES: Object.freeze(["agent", "browser"]),
  SOURCE_AGENT: "agent",
  SOURCE_BROWSER: "browser",
  ENGINE_VERSION_MAX_LENGTH: 40,
  ENGINE_VERSION_PATTERN: ANALYSIS_VERSION_PATTERN,
  AGENT_VERSION_MAX_LENGTH: 40,
  AGENT_VERSION_PATTERN: ANALYSIS_VERSION_PATTERN,
});

// Replay Review Exchange (docs/reviews.md). Every threshold the feature
// enforces lives here so the playbook and the code cannot drift apart.
const REVIEWS = Object.freeze({
  QUESTION_MIN: 20,
  QUESTION_MAX: 500,
  COMMENT_MIN: 10,
  COMMENT_MAX: 2000,
  COMMENT_MAX_LINKS: 5,
  MAX_OPEN_REQUESTS: 3,
  MAX_NEW_REQUESTS_PER_DAY: 3,
  MAX_COMMENTS_PER_REQUEST: 500,
  COMMENTS_PER_HOUR: 30,
  COMMENTS_PER_DAY: 200,
  MIN_SYNCED_GAMES_TO_COMMENT: 20,
  EDIT_WINDOW_MS: 15 * 60 * 1000,
  MAX_RANGE_SEC: 300,
  AUTO_HIDE_DISTINCT_REPORTS: 3,
  KARMA_HELPFUL: 5,
  KARMA_BEST: 15,
  KARMA_UPVOTE: 1,
  KARMA_UPVOTE_CAP_PER_COMMENT: 10,
  KARMA_REMOVED: -20,
  // Verified reviewer band: ladder 1v1 games in the current or previous
  // season, per race. A band needs BAND_SUPPORT games at or above it and
  // the race needs MIN_GAMES in total, so one outlier never verifies.
  VERIFY_MIN_GAMES: 10,
  VERIFY_BAND_SUPPORT: 3,
  VERIFY_FALLBACK_WINDOW_DAYS: 180,
  VERIFY_TTL_MS: 12 * 60 * 60 * 1000,
  BOARD_PAGE_DEFAULT: 20,
  BOARD_PAGE_MAX: 40,
  LEADERBOARD_SIZE: 10,
});

// Build check-in (docs/adr/0025-build-check-in-attribution.md). Windows,
// TTLs and limits for the live record, the ingest bind and the routes.
/** Build library safety and organisation (routes/customBuildLibrary.js). */
const CUSTOM_BUILD_LIBRARY = Object.freeze({
  REVISIONS_PER_BUILD: 20,
  TRASH_RETENTION_MS: 30 * 24 * 60 * 60 * 1000,
  TRASH_LIST_MAX: 100,
  IMPORT_BATCH_MAX: 100,
  LIBRARY_MAX: 500,
  TAGS_MAX: 8,
  TAG_MAX_LENGTH: 24,
  AVAILABLE_TAGS_MAX: 50,
  PURGE_BATCH: 200,
});

const BUILD_INTENT = Object.freeze({
  // A bare registration lives 12 h; one carrying a declaration, roll or
  // post-game answer lives a week so a late replay upload still binds it.
  LIVE_TTL_MS: 12 * 60 * 60 * 1000,
  LIVE_ANSWERED_TTL_MS: 7 * 24 * 60 * 60 * 1000,
  // The OBS randomizer waits this long for a loading-screen pick.
  HOLD_MS: 6000,
  // A pre-game declaration is refused once the live game is past 2:00.
  DECLARE_WINDOW_SEC: 120,
  GAME_KEY_MAX_LENGTH: 400,
  OPP_NAME_MAX_LENGTH: 80,
  // Bind candidates: live keys from 10 min before the replay's start up to
  // 60 s after it (and never at or after the replay's end).
  BIND_LOOKBACK_MS: 10 * 60 * 1000,
  BIND_LOOKAHEAD_MS: 60 * 1000,
  BIND_MAX_CANDIDATES: 5,
  // Games without a live record become pending only when this fresh.
  FRESH_PENDING_MS: 24 * 60 * 60 * 1000,
  PENDING_WINDOW_MS: 72 * 60 * 60 * 1000,
  PENDING_LIMIT_DEFAULT: 10,
  PENDING_LIMIT_MAX: 25,
  DISMISS_MAX: 500,
  OPTIONS_CACHE_MS: 60 * 1000,
  OPTIONS_CACHE_MAX_ENTRIES: 512,
  USUAL_WINDOW_MS: 30 * 24 * 60 * 60 * 1000,
  USUAL_MIN_GAMES: 2,
  // Accepted randomizer roll reports per user and live game.
  ROLL_MAX_WRITES: 3,
  ROLL_TRACKER_MAX_ENTRIES: 2048,
  REGISTRATION_CACHE_MAX_ENTRIES: 2048,
  // Per-user request limits (per minute).
  RATE_WINDOW_MS: 60 * 1000,
  RATE_WRITES: 60,
  RATE_LIVE_WRITES: 30,
  RATE_READS: 120,
  RATE_LIMITER_MAX_KEYS: 4096,
});

const TIMEOUTS = Object.freeze({
  MONGO_CONNECT_MS: 5000,
  MONGO_SOCKET_MS: 30000,
  PYTHON_SPAWN_MS: 5 * 60 * 1000,
  PYTHON_LONG_SPAWN_MS: 30 * 60 * 1000,
});

const PYTHON = Object.freeze({
  ANALYZER_DIR_ENV: "SC2_PY_ANALYZER_DIR",
  PYTHON_EXE_ENV: "SC2_PY_PYTHON",
  DEFAULT_DIR: "/opt/sc2-analyzer",
  DEFAULT_EXE: "python3",
});

module.exports = {
  DEFAULTS,
  SERVICE,
  COLLECTIONS,
  LIMITS,
  REVIEWS,
  BUILD_INTENT,
  CUSTOM_BUILD_LIBRARY,
  TIMEOUTS,
  PYTHON,
  INGEST_PROVENANCE,
};
