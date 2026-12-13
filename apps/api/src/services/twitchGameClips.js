"use strict";

const { createHash } = require("crypto");
const { setTimeout: delay } = require("node:timers/promises");
const { scopesForPurpose } = require("./platformOauthClients");
const { livePlayerRejection } = require("./twitchAutomationPolicy");
const { streamerRace } = require("./buildIntentCommon");
const { normalizePlayerName } = require("../util/playerName");
const { TwitchClipProvider, validId } = require("./twitchClipProvider");
const { TwitchAutomationProvider } = require("./twitchAutomationProvider");

const WINDOW_MS = 15 * 60_000;
const CLIP_SCOPES = scopesForPurpose("twitch", "clips");
const CONFIRM_DELAYS = [5_000, 15_000, 40_000];
const DAYS = 24 * 60 * 60_000;
const WALL_LIMIT = 40;
const WALL_LIFETIME = 7 * DAYS;
const PREFS = "preferences.twitchGameClips";
const WALL_REVISION = `${PREFS}.wallRevision`;
const MOMENTS = ["burst", "fight", "win"];
const SKIP_REASONS = ["live_game_missing", "no_moment", "offline", "archive_missing", "outside_broadcast",
  "reconnect", "busy", "lookup_failed"];
/** @type {readonly (string|undefined)[]} */
const RACES = ["Protoss", "Terran", "Zerg"];

/** @typedef {(value: unknown) => value is number} NumberCheck */
/** @typedef {{enabled?: boolean, public?: boolean, duration?: number, moments?: string[]}} ClipSettingsInput */
/** @typedef {{gameKey: string, phase: string, receivedAt: number, displayTime?: number,
 * opponent: {name: string, race?: string}, user: {name: string, race: string}, players?: unknown}} LiveStart */
/** @typedef {{side: "me"|"opp", end: number, kills: number, time: number, unit: string}} FightMoment */
/** @typedef {{start: number, length: number, decisive: boolean, sides: {valueLost: number}[]}} Fight */
/** @typedef {{durationSec?: number, result: "Victory"|"Defeat"|"Tie",
 * macroBreakdown?: {fightSummary?: {moments: FightMoment[], fights: Fight[]}}}} MomentGame */
/** @typedef {{displayName?: string, name?: string, rawName?: string, race?: string, mmr?: number}} ReplayOpponent */
/** @typedef {MomentGame & {startedAt?: string, date: string, ingestSource?: string, isResumedFromReplay?: boolean,
 * isAiGame?: boolean, matchFormat?: string, playerCount?: number, opponent?: ReplayOpponent, myRace: string, gameId: string}} ReplayGame */
/** @typedef {{clipId?: string, gameKey: string, state: "pending"|"unconfirmed"|"failed"|"created",
 * title: string, channel: string, unit: string, kills: number, race: string, createdAt: Date, accountId: string}} ClipReceipt */
/** @typedef {import('mongodb').WithId<ClipReceipt>} StoredClipReceipt */
/** @typedef {import('./twitchAutomationProvider').Grant & {platformUserName:string}} ClipGrant */
/** @typedef {{userId:string,gameKey:string,clipId:string,accountId:string}} PendingCheck */

/** @param {unknown} error */
function retryableRead(error) {
  const { status, code } = /** @type {{status?: number,code?: string}} */ (error || {});
  return !needsReconnect(status, code) && (!status || status >= 500 || code === "streaming_account_busy");
}

/** @param {ClipSettingsInput|undefined} input */
function clipSettings(input) {
  const duration = input?.duration;
  return { enabled: input?.enabled === true, public: input?.public === true,
    duration: (/** @type {NumberCheck} */ (Number.isInteger))(duration) && duration >= 5 && duration <= 60 ? Number(duration) : 45,
    moments: Array.isArray(input?.moments)
      ? MOMENTS.filter(kind => (/** @type {string[]} */ (input.moments)).includes(kind)) : [...MOMENTS] };
}

/** @param {MomentGame} game @param {string[]} allowed */
function chooseMoment(game, allowed) {
  const summary = game.macroBreakdown?.fightSummary;
  if (!Number.isFinite(game.durationSec)) return null;
  const duration = Number(game.durationSec);
  /** @param {number} time */
  const within = time => Number.isFinite(time) && time >= 0 && time <= duration + 2;
  const burst = summary && allowed.includes("burst") && summary.moments.filter(row => row.side === "me" && within(row.end))
    .sort((a, b) => b.kills - a.kills || a.time - b.time)[0];
  if (burst) return { time: burst.end, unit: String(burst.unit), kills: Number(burst.kills), label: `${burst.kills} kills · ${burst.unit.replace(/([a-z])([A-Z])/g, "$1 $2")}` };
  /** @param {{valueLost:number}[]} sides */
  const losses = sides => sides.reduce((total, row) => total + row.valueLost, 0);
  const fight = summary && allowed.includes("fight") && summary.fights.filter(row => row.decisive && within(row.start + row.length))
    .sort((a, b) => losses(b.sides) - losses(a.sides) || a.start - b.start)[0];
  if (fight) return { time: Math.min(fight.start + fight.length, duration), unit: "", kills: 0, label: "Decisive fight" };
  return allowed.includes("win") && game.result === "Victory"
    ? { time: duration, unit: "", kills: 0, label: "Game win" } : null;
}

/** @param {ClipReceipt} row */
function view(row) {
  const id = row.clipId || row.gameKey.slice(5);
  const state = row.state === "pending" && !row.clipId ? "unconfirmed" : row.state;
  return { id, state, title: row.title, url: state === "created" ? `https://clips.twitch.tv/${id}` : null,
    channel: row.channel, unit: row.unit, kills: row.kills, race: row.race, createdAt: row.createdAt.toISOString() };
}

/** @param {number} status @param {string} code */
const problem = (status, code) => Object.assign(new Error(code), { status, code });

/** @param {number|undefined} status @param {string|undefined} code */
function needsReconnect(status, code) {
  return status === 401 || status === 403 || (status === 400 && code === "twitch_token_refresh");
}

/** Accept only an identifier. Neither Twitch URLs nor titles, race or kill
 * counts from an authenticated browser are trusted provider data.
 * @param {unknown} input */
function requestedClipId(input) {
  if (!input || typeof input !== "object" || !("clipId" in input) || Object.keys(input).length !== 1
      || !validId(input.clipId)) throw problem(400, "invalid_clip_id");
  return input.clipId;
}

/** @param {ClipGrant} grant @param {{clipId:string,title:string}} clip @param {number} at
 * @returns {ClipReceipt} */
function wallClip(grant, clip, at) {
  return { clipId: clip.clipId, gameKey: `wall:${clip.clipId}`, accountId: grant.platformUserId,
    title: clip.title, channel: grant.platformUserName, unit: "", race: "", kills: 0, state: "created", createdAt: new Date(at) };
}

class TwitchGameClips {
  /** @param {{ users: import('mongodb').Collection, receipts: import('mongodb').Collection<ClipReceipt>,
   * integrations: import('./platformIntegrations').PlatformIntegrationsService,
   * provider: import('./twitchClipProvider').TwitchClipProvider, enabled:boolean, now?:()=>number,
   * waitForArchive?:()=>Promise<void> }} deps */
  constructor(deps) {
    this.deps = deps;
    this.enabled = deps.enabled;
    this.now = deps.now || Date.now;
    /** @type {Map<string,{time:number, key:string, opponent:string,race:string}[]>} */
    this.live = new Map();
    /** @type {Set<string>} */
    this.active = new Set();
    /** @type {Set<string>} */
    this.checking = new Set();
    /** @type {Set<string>} */
    this.scheduled = new Set();
  }

  /** @param {string} userId @param {LiveStart} env */
  observeStart(userId, env) {
    const recent = this.live.get(userId) || [];
    if (!this.enabled || recent.some(row => row.key === env.gameKey)) return;
    if (env.phase !== "match_started" && env.phase !== "match_in_progress" && env.phase !== "match_ended") return;
    if (livePlayerRejection(env, { source: "device", receivedAt: env.receivedAt }, this.now())) return;
    // A single start can be lost or arrive before the roster resolves. Recover
    // from the first complete live tick, anchoring it to the game's clock.
    // Very short games can jump from loading directly to the result.
    const elapsed = env.displayTime ?? (env.phase === "match_started" ? 0 : NaN);
    if (!Number.isFinite(elapsed) || elapsed < 0 || elapsed > 86400 || (env.phase !== "match_started" && !elapsed)) return;
    if (env.phase === "match_ended" && !(Array.isArray(env.players) &&
        env.players.some(player => ["Victory", "Defeat", "Tie"].includes(player.result)))) return;
    const race = streamerRace(env);
    const opponent = normalizePlayerName(env.opponent.name);
    if (!race || !RACES.includes(race) || !opponent) return;
    const time = env.receivedAt - elapsed * 1000;
    if (this.live.size >= 2048) {
      const oldest = this.live.keys().next().value;
      if (oldest) this.live.delete(oldest);
    }
    this.live.delete(userId);
    this.live.set(userId, [{ time, key: env.gameKey, opponent, race }, ...recent.slice(0, 3)]);
  }

  /** @param {string} userId @param {ReplayGame} game @param {number} started */
  matchesLive(userId, game, started) {
    if (!RACES.includes(game.opponent?.race)) return false;
    const names = [game.opponent?.displayName, game.opponent?.name, game.opponent?.rawName].map(normalizePlayerName);
    return this.live.get(userId)?.some(row => row.race === game.myRace &&
      names.includes(row.opponent) && Math.abs(row.time - started) <= 120_000) ?? false;
  }

  /** @param {string} userId */
  async stored(userId) {
    const row = await this.deps.users.findOne({ userId }, { projection: { [PREFS]: 1 }, maxTimeMS: 1200 });
    return row?.preferences?.twitchGameClips;
  }

  /** Keep one private explanation, independent of the journal that guards
   * Twitch writes. Never store names, provider responses or credentials.
   * @param {string} userId @param {number} at @param {string} reason */
  async skipped(userId, at, reason) {
    const key = `${PREFS}.lastSkip`;
    await this.deps.users.updateOne({
      userId, [`${PREFS}.enabled`]: true,
      $or: [{ [key]: { $exists: false } }, { [`${key}.at`]: { $lt: at } }],
    }, { $set: { [key]: { at, reason } } }, { maxTimeMS: 1200 });
  }

  /** @param {string} userId */
  async connection(userId) {
    const { platforms } = await this.deps.integrations.statuses(userId);
    const twitch = platforms.find(row => row.platform === "twitch");
    // EventSub readiness describes notifications. Clip operations use the
    // separately granted Helix scopes and the connection lease.
    return twitch?.connected && twitch.streamingAvailable && twitch.clipsConsent === true
      && CLIP_SCOPES.every(scope => twitch.scopes.includes(scope)) ? twitch.platformUserId : "";
  }

  /** @param {string} userId */
  async settingsView(userId) {
    const current = clipSettings(await this.stored(userId));
    if (!this.enabled) return { available: false, permission: false, ...current };
    return { available: true, permission: Boolean(await this.connection(userId)), ...current };
  }

  /** @param {string} userId @param {ClipSettingsInput} input */
  async saveSettings(userId, input) {
    if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some(key => !["enabled", "public", "duration", "moments"].includes(key))
        || ("enabled" in input && typeof input.enabled !== "boolean") || ("public" in input && typeof input.public !== "boolean")
        || ("duration" in input && (!(/** @type {NumberCheck} */ (Number.isInteger))(input.duration)
          || input.duration < 5 || input.duration > 60))
        || ("moments" in input && (!Array.isArray(input.moments) || input.moments.length > 3 || input.moments.some(kind => !MOMENTS.includes(kind))))) {
      throw problem(400, "invalid_twitch_clip_settings");
    }
    const connection = (input.enabled === true || input.public === true) && this.enabled ? await this.connection(userId) : "";
    if ((input.enabled === true || input.public === true) && !connection) throw problem(409, "clips_permission_required");
    const consent = "public" in input ? { publicAccountId: input.public ? connection : "" } : {};
    const update = { $set: Object.fromEntries(
      Object.entries({ ...input, ...consent }).map(([key, value]) => [`${PREFS}.${key}`, value]),
    ), ...("enabled" in input ? { $unset: { [`${PREFS}.lastSkip`]: "" } } : {}) };
    if (input.public === false) {
      // Revoke manual shares in the same user write that revokes automatic
      // sharing. A slow Twitch lookup cannot restore them after this point.
      const owner = await this.deps.users.findOneAndUpdate({ userId }, { ...update, $inc: { [WALL_REVISION]: 1 } },
        { projection: { [WALL_REVISION]: 1 }, returnDocument: "after", maxTimeMS: 1500 });
      if (owner) await this.deps.receipts.deleteMany({ userId, kind: "wallClip",
        wallRevision: { $lt: owner.preferences.twitchGameClips.wallRevision } }, { maxTimeMS: 1500 });
    } else {
      await this.deps.users.updateOne({ userId }, update);
    }
    return this.settingsView(userId);
  }

  /** @template T @param {string} userId @param {(grant:ClipGrant)=>Promise<T>} work */
  async withWallGrant(userId, work) {
    if (!this.enabled) throw problem(409, "clip_wall_closed");
    try {
      return await this.deps.integrations.withTwitchAutomationGrant(userId, { clips: true }, work);
    } catch (error) {
      const { status, code } = /** @type {{status?:number,code?:string}} */ (error || {});
      if (needsReconnect(status, code) || code === "platform_not_configured") throw problem(409, "clips_permission_required");
      throw error;
    }
  }

  /** @param {string} userId */
  async recent(userId) {
    return this.withWallGrant(userId, async grant => {
      const to = this.now();
      const recent = await this.deps.provider.wallClips(grant, { from: to - 30 * DAYS, to });
      const clips = recent.length ? recent : await this.deps.provider.wallClips(grant, null);
      return { available: true, popular: !recent.length && !!clips.length,
        clips: clips.map(clip => view(wallClip(grant, clip, clip.at))) };
    });
  }

  /** @param {string} userId */
  async wallOwner(userId) {
    const owner = await this.deps.users.findOne({ userId, _gdprMutation: { $exists: false } },
      { projection: { [PREFS]: 1 }, maxTimeMS: 1200 });
    if (!owner) throw problem(409, "clip_wall_changed");
    const settings = owner.preferences?.twitchGameClips;
    return { revision: Number(settings?.wallRevision ?? 0), settings };
  }

  /** @param {string} userId @param {number} wallRevision */
  activeShares(userId, wallRevision) {
    return this.deps.receipts.find({ userId, kind: "wallClip", state: "created", wallRevision, expiresAt: { $gt: new Date(this.now()) } },
      { maxTimeMS: 1500 }).sort({ createdAt: -1, _id: 1 }).limit(WALL_LIMIT).toArray();
  }

  /** Managing an existing share does not require an active Twitch grant.
   * @param {string} userId */
  async ownerWall(userId) {
    const [{ revision, settings }, connection] = await Promise.all([this.wallOwner(userId), this.enabled && this.connection(userId)]);
    const rows = await this.activeShares(userId, revision);
    const wall = { available: this.enabled, permission: Boolean(connection), clips: rows.map(view) };
    const prefs = clipSettings(settings);
    if (!connection || !prefs.enabled) return wall;
    const last = settings?.lastSkip;
    // A successful or pending attempt supersedes an older skip. Keep this
    // diagnostic private, and don't make a Twitch call to display it.
    const skipped = last?.at > this.now() - WALL_LIFETIME && SKIP_REASONS.includes(last.reason)
      && !(await this.deps.receipts.findOne({ userId, kind: "gameClip", createdAt: { $gte: new Date(last.at) } },
        { projection: { _id: 1 }, maxTimeMS: 1200 }));
    return { ...wall, automatic: {
      sharing: prefs.public && settings.publicAccountId === connection && prefs.moments.includes("burst"),
      reason: skipped ? last.reason : null,
    } };
  }

  /** @param {string} userId @param {unknown} input */
  async share(userId, input) {
    const clipId = requestedClipId(input);
    const { revision: wallRevision } = await this.wallOwner(userId);
    return this.withWallGrant(userId, async grant => {
      const [clip] = await this.deps.provider.wallClips(grant, clipId);
      if (!clip) throw problem(404, "clip_unavailable");
      // The grant lease serializes shares across workers. A duplicate never
      // bumps the share time, and a pending TTL deletion need not block reuse.
      const [rows, { revision }] = await Promise.all([this.activeShares(userId, wallRevision), this.wallOwner(userId)]);
      if (revision !== wallRevision) throw problem(409, "clip_wall_changed");
      const existing = rows.find(row => row.clipId === clipId);
      if (existing) return { clip: view(existing), added: false };
      if (rows.length >= WALL_LIMIT) throw problem(409, "clip_wall_limit");
      const at = this.now();
      const row = wallClip(grant, clip, at);
      await this.deps.receipts.updateOne({ userId, gameKey: row.gameKey, kind: "wallClip" },
        { $set: { ...row, wallRevision, expiresAt: new Date(at + WALL_LIFETIME) } }, { upsert: true, maxTimeMS: 1500 });
      return { clip: view(row), added: true };
    });
  }

  /** @param {string} userId @param {unknown} input */
  async unshare(userId, input) {
    const clipId = requestedClipId(input);
    const result = await this.deps.receipts.deleteOne({ userId, kind: "wallClip", gameKey: `wall:${clipId}` }, { maxTimeMS: 1500 });
    return { removed: result.deletedCount > 0 };
  }

  /** Twitch may list the live stream before the archive. Release the grant
   * before waiting, then check the same connection, broadcast and opt-in.
   * Only a missing archive can cause a second lookup, never a clip POST.
   * @param {string} userId @param {number} started @param {number} now
   * @param {ReturnType<typeof clipSettings>} settings
   * @param {(grant: import('./twitchAutomationProvider').Grant & {platformUserName:string},
   *   broadcast:{started:number,vodId:string})=>Promise<void>} create */
  async withArchive(userId, started, now, settings, create) {
    /** @param {{revision:string, started:number}} [retry] */
    const lookup = retry => this.deps.integrations.withTwitchAutomationGrant(userId, { clips: true }, async grant => {
      if (retry && retry.revision !== grant.connectionRevision) return this.skipped(userId, now, "reconnect");
      const broadcast = await this.deps.provider.currentBroadcast(grant);
      if (!broadcast) return this.skipped(userId, now, "offline");
      if (started < broadcast.started || (retry && retry.started !== broadcast.started)) {
        return this.skipped(userId, now, "outside_broadcast");
      }
      if (broadcast.vodId) return create(grant, { started: broadcast.started, vodId: broadcast.vodId });
      if (retry) return this.skipped(userId, now, "archive_missing");
      return { revision: grant.connectionRevision, started: broadcast.started };
    });
    const missing = await lookup();
    if (!missing) return;
    await (this.deps.waitForArchive?.() ?? delay(10_000, undefined, { ref: false }));
    const current = clipSettings(await this.stored(userId));
    if (current.enabled && current.duration === settings.duration && current.moments.join() === settings.moments.join()) {
      await lookup(missing);
    }
  }

  /** @param {string} userId @param {ReplayGame} game */
  async onReplay(userId, game) {
    // Missing timestamps on older replays parse to NaN and fail the time check.
    const started = (/** @type {(date: string|undefined) => number} */ (Date.parse))(game.startedAt), ended = Date.parse(game.date), now = this.now();
    if (!this.enabled || game.ingestSource !== "agent" || game.isResumedFromReplay || game.isAiGame
        || game.matchFormat !== "1v1" || game.playerCount !== 2
        || !(ended >= started && ended <= now + 20_000 && now - ended < WINDOW_MS)) return;
    const settings = clipSettings(await this.stored(userId));
    if (!settings.enabled) return;
    if (!this.matchesLive(userId, game, started)) return this.skipped(userId, now, "live_game_missing");
    const moment = chooseMoment(game, settings.moments);
    if (!moment) return this.skipped(userId, now, "no_moment");
    // A Dock readback must not consume this game's only chance to create a
    // clip. The integration serializes provider operations per account.
    const full = this.active.size + this.checking.size >= 8 && !this.checking.has(userId);
    if (this.active.has(userId) || full) return this.skipped(userId, now, "busy");
    this.active.add(userId);
    let reserved = false;
    /** @type {PendingCheck|undefined} */
    let pending;
    try {
      await this.withArchive(userId, started, now, settings, async (grant, broadcast) => {
        const pad = Math.min(10, Math.floor(settings.duration / 3));
        const end = Math.round(Math.min(now - broadcast.started, (started - broadcast.started) + 1000 * (moment.time + pad)) / 1000);
        if (end < settings.duration) return this.skipped(userId, now, "outside_broadcast");
        const mmr = (/** @type {ReplayOpponent} */ (game.opponent)).mmr;
        const rating = (/** @type {NumberCheck} */ (Number.isFinite))(mmr) && mmr > 0 && mmr < 15000 ? ` · ${Math.round(mmr / 100) * 100} MMR` : "";
        const title = `${moment.label} · ${game.myRace[0]}v${(/** @type {{race: string}} */ (game.opponent)).race[0]}${rating}`.slice(0, 95);
        const gameKey = "clip:" + createHash("sha256").update(String(game.gameId)).digest("hex");
        const filter = { userId, gameKey, kind: "gameClip" };
        // Unique owner+game receipt is durable before POST. A lost response
        // never makes the same archive clip eligible for another create.
        let receipt;
        try {
          receipt = await this.deps.receipts.updateOne(filter, { $setOnInsert: {
            ...filter, accountId: grant.platformUserId, channel: grant.platformUserName, title,
            state: "pending", unit: moment.unit, race: game.myRace, kills: moment.kills, offset: end,
            gameAt: new Date(ended), createdAt: new Date(now), expiresAt: new Date(now + 30 * DAYS),
          } }, { upsert: true, maxTimeMS: 1500 });
        } catch (error) {
          if (/** @type {{code?: number}} */ (error)?.code === 11000) return;
          throw error;
        }
        reserved = true;
        if (!receipt.upsertedCount) return;
        pending = await this.createClip(grant, filter, { vodId: broadcast.vodId, title, duration: settings.duration, end });
      });
    } catch (error) {
      if (reserved) throw error;
      const { status, code } = /** @type {{status?: number, code?: string}} */ (error || {});
      const reason = needsReconnect(status, code) ? "reconnect"
        : code === "streaming_account_busy" ? "busy" : "lookup_failed";
      await this.skipped(userId, now, reason);
    } finally {
      this.active.delete(userId);
      if (pending) void this.confirmLater(pending);
    }
  }

  /** @param {ClipGrant} grant @param {{userId:string,gameKey:string,kind:string}} filter
   * @param {Parameters<TwitchClipProvider["create"]>[1]} input */
  async createClip(grant, filter, input) {
    const { provider, receipts } = this.deps;
    let clipId;
    try {
      clipId = await provider.create(grant, input);
      await receipts.updateOne(filter, { $set: { clipId } });
    } catch (error) {
      const state = /** @type {{uncertain?: boolean}} */ (error)?.uncertain === false ? "failed" : "unconfirmed";
      await receipts.updateOne({ ...filter, clipId: { $exists: false } }, { $set: { state } });
      return;
    }
    const pending = { ...filter, clipId, accountId: grant.platformUserId };
    try {
      if (await provider.confirmed(grant, clipId)) {
        await receipts.updateOne({ ...pending, state: "pending" }, { $set: { state: "created" } });
        return;
      }
    } catch (error) {
      if (!retryableRead(error)) return;
    }
    return pending;
  }

  /** No lease or replay is held between checks. The Dock and reports can
   * still reconcile pending receipts after a restart or a busy period.
   * @param {PendingCheck} check */
  async confirmLater(check) {
    if (this.scheduled.size >= 128 || this.scheduled.has(check.clipId)) return;
    this.scheduled.add(check.clipId);
    try {
      for (const ms of CONFIRM_DELAYS) {
        await new Promise(resolve => setTimeout(resolve, ms).unref());
        if (!this.enabled) return;
        const row = await this.deps.receipts.findOne({ ...check, kind: "gameClip", state: "pending",
          expiresAt: { $gt: new Date(this.now()) } }, { maxTimeMS: 1500 });
        if (!row || (await this.stored(check.userId))?.enabled !== true) return;
        if (!await this.reconcilePending(check.userId, [row])) return;
      }
    } catch { /* A failed read leaves the receipt for the Dock. */ }
    finally { this.scheduled.delete(check.clipId); }
  }

  /** @param {string} userId */
  async list(userId) {
    if (!this.enabled) return { available: false, clips: [] };
    const [settings, rows] = await Promise.all([this.stored(userId),
      this.deps.receipts.find({ userId, kind: "gameClip" }, { maxTimeMS: 1500 })
        .sort({ createdAt: -1 }).limit(40).toArray()]);
    await this.reconcilePending(userId, rows);
    const last = settings?.lastSkip;
    const reason = settings?.enabled !== true ? "disabled" :
      last?.at > (rows[0]?.createdAt.getTime() ?? 0) && SKIP_REASONS.includes(last.reason) ? last.reason : null;
    return { available: true, clips: rows.map(view), reason };
  }

  /** Returns true only if a later check might still be needed.
   * @param {string} userId @param {StoredClipReceipt[]} rows */
  async reconcilePending(userId, rows) {
    const pending = rows.filter(/** @returns {row is StoredClipReceipt & {clipId: string}} */ row =>
      row.state === "pending" && validId(row.clipId)).slice(0, 3);
    if (!pending.length) return false;
    if (this.active.has(userId) || this.checking.has(userId) || this.checking.size + this.active.size >= 8) return true;
    this.checking.add(userId);
    try {
      return await this.deps.integrations.withTwitchAutomationGrant(userId, { clips: true }, async grant => {
        let retry = false;
        for (const row of pending) {
          if (row.accountId !== grant.platformUserId) continue;
          const state = await this.deps.provider.confirmed(grant, row.clipId) ? "created" :
            this.now() - row.createdAt.getTime() >= 60_000 ? "unconfirmed" : "pending";
          if (state === "pending") { retry = true; continue; }
          await this.deps.receipts.updateOne({ _id: row._id, userId, state: "pending" }, { $set: { state } });
          row.state = state;
        }
        return retry;
      });
    } catch (error) { return retryableRead(error); }
    finally { this.checking.delete(userId); }
  }

  /** @param {string} userId @param {string} clipId */
  async downloads(userId, clipId) {
    if (!this.enabled || !validId(clipId)) throw problem(404, "clip_unavailable");
    const row = await this.deps.receipts.findOne({ userId, clipId, kind: "gameClip", state: "created" });
    if (!row) throw problem(404, "clip_unavailable");
    return this.deps.integrations.withTwitchAutomationGrant(userId, { clips: true }, grant => {
      if (row.accountId !== grant.platformUserId) throw problem(404, "clip_unavailable");
      return this.deps.provider.downloads(grant, clipId);
    });
  }

  /** @param {string} userId @param {number} fromMs @param {number} toMs */
  async confirmedForSession(userId, fromMs, toMs) {
    if (!this.enabled || !userId || !Number.isFinite(fromMs) || !Number.isFinite(toMs) || fromMs > toMs) return [];
    const rows = await this.deps.receipts.find({ userId, kind: "gameClip", state: { $in: ["created", "pending"] },
      gameAt: { $gte: new Date(fromMs), $lte: new Date(toMs) } }, { maxTimeMS: 1500 })
      .sort({ gameAt: -1, _id: -1 }).limit(40).toArray();
    await this.reconcilePending(userId, rows);
    return rows.filter(row => row.state === "created" && validId(row.clipId)).map(view);
  }

  /** Check consent at read time. A manual share grants access to that clip
   * alone, independently of the automatic listing for a Twitch account.
   * @param {"gameClip"|"wallClip"} kind */
  publicRows(kind) {
    const manual = kind === "wallClip";
    const consent = manual
      ? { $expr: { $eq: [{ $ifNull: [`$${WALL_REVISION}`, 0] }, "$$revision"] } }
      : { [`${PREFS}.public`]: true, $expr: { $eq: [`$${PREFS}.publicAccountId`, "$$account"] } };
    return /** @type {Promise<ClipReceipt[]>} */ (this.deps.receipts.aggregate([
      { $match: { kind, state: "created", ...(manual ? { expiresAt: { $gt: new Date(this.now()) } }
        : { kills: { $gte: 5 }, createdAt: { $gte: new Date(this.now() - WALL_LIFETIME) } }) } },
      { $sort: { ...(manual ? {} : { kills: -1 }), createdAt: -1, _id: 1 } },
      { $lookup: { from: this.deps.users.collectionName, localField: "userId", foreignField: "userId",
        let: { account: "$accountId", revision: "$wallRevision" },
        pipeline: [{ $match: { _gdprMutation: { $exists: false }, ...consent } },
          { $project: { _id: 1 } }], as: "consented" } },
      { $match: { "consented.0": { $exists: true } } },
      { $limit: WALL_LIMIT },
    ], { maxTimeMS: 2000 }).toArray());
  }

  async publicList() {
    if (!this.enabled) return { available: false, clips: [] };
    const rows = await Promise.all([this.publicRows("gameClip"), this.publicRows("wallClip")]);
    const seen = new Set();
    const clips = rows.flat().filter(row => {
      if (!validId(row.clipId) || seen.has(row.clipId)) return false;
      seen.add(row.clipId);
      return true;
    });
    return { available: true, clips: clips.map(view) };
  }
}

/** @param {{db: import('../db/connect').DbContext, config: ReturnType<typeof import('../config/loader').loadConfig>,
 * integrations: import('./platformIntegrations').PlatformIntegrationsService}} deps */
function createTwitchGameClips({ db, config, integrations }) {
  if (!db.twitchAutomationReceipts) return undefined;
  const transport = new TwitchAutomationProvider({ clientId: config.platformIntegrations?.twitch?.clientId || "" });
  return new TwitchGameClips({ users: db.users, receipts: db.twitchAutomationReceipts, integrations,
    provider: new TwitchClipProvider(transport), enabled: config.twitchClipsEnabled === true });
}

module.exports = { TwitchGameClips, chooseMoment, createTwitchGameClips };
