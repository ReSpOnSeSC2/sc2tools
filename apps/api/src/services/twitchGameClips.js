"use strict";

const { createHash } = require("crypto");
const { TWITCH_PURPOSE_SCOPE } = require("./twitchPurposes");
const { eligibility } = require("./twitchAutomationPolicy");
const { TwitchClipProvider, validId } = require("./twitchClipProvider");
const { TwitchAutomationProvider } = require("./twitchAutomationProvider");

const WINDOW_MS = 15 * 60_000;
const DAYS = 24 * 60 * 60_000;
const PREFS = "preferences.twitchGameClips";
const MOMENTS = ["burst", "fight", "win"];
/** @type {readonly (string|undefined)[]} */
const RACES = ["Protoss", "Terran", "Zerg"];

/** @typedef {(value: unknown) => value is number} NumberCheck */
/** @typedef {{enabled?: boolean, public?: boolean, duration?: number, moments?: string[]}} ClipSettingsInput */
/** @typedef {{gameKey: string, receivedAt: number, opponent: {name: string}, user: {race: string}}} LiveStart */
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
  if (!summary || !Number.isFinite(game.durationSec)) return null;
  const duration = Number(game.durationSec);
  /** @param {number} time */
  const within = time => Number.isFinite(time) && time >= 0 && time <= duration + 2;
  const burst = allowed.includes("burst") && [...summary.moments].filter(row => row.side === "me" && within(row.end))
    .sort((a, b) => b.kills - a.kills || a.time - b.time)[0];
  if (burst) return { time: burst.end, unit: String(burst.unit), kills: Number(burst.kills), label: `${burst.kills} kills · ${burst.unit.replace(/([a-z])([A-Z])/g, "$1 $2")}` };
  /** @param {{valueLost:number}[]} sides */
  const losses = sides => sides.reduce((total, row) => total + row.valueLost, 0);
  const fight = allowed.includes("fight") && [...summary.fights].filter(row => row.decisive && within(row.start + row.length))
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

/** @param {unknown} raw */
const name = raw => typeof raw === "string" ? raw.trim().toLocaleLowerCase("en-US") : "";

/** @param {number} status @param {string} code */
const problem = (status, code) => Object.assign(new Error(code), { status, code });

class TwitchGameClips {
  /** @param {{ users: import('mongodb').Collection, receipts: import('mongodb').Collection<ClipReceipt>,
   * integrations: import('./platformIntegrations').PlatformIntegrationsService,
   * provider: import('./twitchClipProvider').TwitchClipProvider, enabled:boolean, now?:()=>number }} deps */
  constructor(deps) {
    this.deps = deps;
    this.enabled = deps.enabled;
    this.now = deps.now || Date.now;
    /** @type {Map<string,{time:number, key:string, opponent:string,race:string}[]>} */
    this.live = new Map();
    /** @type {Set<string>} */
    this.active = new Set();
  }

  /** @param {string} userId @param {LiveStart} env */
  observeStart(userId, env) {
    const recent = this.live.get(userId) || [];
    if (!this.enabled || recent.some(row => row.key === env.gameKey)) return;
    if (!eligibility(env, { source: "device", receivedAt: env.receivedAt }, this.now()).marker) return;
    if (this.live.size >= 2048) {
      const oldest = this.live.keys().next().value;
      if (oldest) this.live.delete(oldest);
    }
    this.live.delete(userId);
    this.live.set(userId, [{ time: this.now(), key: env.gameKey, opponent: name(env.opponent.name), race: env.user.race }, ...recent.slice(0, 3)]);
  }

  /** @param {string} userId */
  async settings(userId) {
    const row = await this.deps.users.findOne({ userId }, { projection: { [PREFS]: 1 }, maxTimeMS: 1200 });
    return clipSettings(row?.preferences?.twitchGameClips);
  }

  /** @param {string} userId */
  async connection(userId) {
    const { platforms } = await this.deps.integrations.statuses(userId);
    const twitch = platforms.find(row => row.platform === "twitch");
    return twitch?.connected && twitch.ready && Reflect.get(twitch, "clipsConsent") === true
      && twitch.scopes?.includes(TWITCH_PURPOSE_SCOPE.clips) ? twitch.platformUserId : "";
  }

  /** @param {string} userId */
  async settingsView(userId) {
    const current = await this.settings(userId);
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
    await this.deps.users.updateOne({ userId }, { $set: Object.fromEntries(
      Object.entries({ ...input, ...consent }).map(([key, value]) => [`${PREFS}.${key}`, value]),
    ) });
    return this.settingsView(userId);
  }

  /** @param {string} userId @param {ReplayGame} game */
  async onReplay(userId, game) {
    // Missing timestamps on older replays parse to NaN and fail the time check.
    const started = (/** @type {(date: string|undefined) => number} */ (Date.parse))(game.startedAt), ended = Date.parse(game.date), now = this.now();
    if (!this.enabled || game.ingestSource !== "agent" || game.isResumedFromReplay || game.isAiGame
        || game.matchFormat !== "1v1" || game.playerCount !== 2
        || !(ended >= started && ended <= now + 20_000 && now - ended < WINDOW_MS)
        || this.active.has(userId) || this.active.size >= 8) return;
    const names = [game.opponent?.displayName, game.opponent?.name, game.opponent?.rawName].map(name);
    const live = (this.live.get(userId) || []).filter(row => row.opponent && names.includes(row.opponent) && name(row.race) === name(game.myRace))
      .sort((a, b) => Math.abs(a.time - started) - Math.abs(b.time - started))[0];
    if (!live || Math.abs(live.time - started) > 120_000) return;
    this.active.add(userId);
    try {
      const settings = await this.settings(userId);
      const moment = chooseMoment(game, settings.moments);
      // A matching opponent name was required to find the live start.
      if (!settings.enabled || !moment || !RACES.includes(game.myRace)
          || !RACES.includes((/** @type {ReplayOpponent} */ (game.opponent)).race)) return;
      await this.deps.integrations.withTwitchAutomationGrant(userId, { clips: true }, async grant => {
        const broadcast = await this.deps.provider.currentBroadcast(grant);
        if (!broadcast || started < broadcast.started) return;
        const pad = Math.min(10, Math.floor(settings.duration / 3));
        const end = Math.round(Math.min(now - broadcast.started, (started - broadcast.started) + 1000 * (moment.time + pad)) / 1000);
        if (end < settings.duration) return;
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
        if (!receipt.upsertedCount) return;
        try {
          const clipId = await this.deps.provider.create(grant, { vodId: broadcast.vodId, title, duration: settings.duration, end });
          await this.deps.receipts.updateOne(filter, { $set: { clipId } });
          if (await this.deps.provider.confirmed(grant, clipId)) await this.deps.receipts.updateOne(filter, { $set: { state: "created" } });
        } catch (error) {
          const state = /** @type {{uncertain?: boolean}} */ (error)?.uncertain === false ? "failed" : "unconfirmed";
          await this.deps.receipts.updateOne({ ...filter, clipId: { $exists: false } }, { $set: { state } });
        }
      });
    } finally {
      this.active.delete(userId);
    }
  }

  /** @param {string} userId */
  async list(userId) {
    if (!this.enabled) return { available: false, clips: [] };
    const rows = await this.deps.receipts.find({ userId, kind: "gameClip" }, { maxTimeMS: 1500 })
      .sort({ createdAt: -1 }).limit(40).toArray();
    await this.reconcilePending(userId, rows);
    return { available: true, clips: rows.map(view) };
  }

  /** @param {string} userId @param {StoredClipReceipt[]} rows */
  async reconcilePending(userId, rows) {
    const pending = rows.filter(/** @returns {row is StoredClipReceipt & {clipId: string}} */ row =>
      row.state === "pending" && validId(row.clipId)).slice(0, 3);
    if (pending.length && !this.active.has(userId) && this.active.size < 8) {
      this.active.add(userId);
      try {
        await this.deps.integrations.withTwitchAutomationGrant(userId, { clips: true }, async grant => {
          for (const row of pending) {
            if (row.accountId !== grant.platformUserId) continue;
            const state = await this.deps.provider.confirmed(grant, row.clipId) ? "created" :
              this.now() - row.createdAt.getTime() > 60_000 ? "unconfirmed" : "pending";
            if (state === "pending") continue;
            await this.deps.receipts.updateOne({ _id: row._id, userId, state: "pending" }, { $set: { state } });
            row.state = state;
          }
        });
      } catch { /* Readback never replays the create. */ }
      finally { this.active.delete(userId); }
    }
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

  async publicList() {
    if (!this.enabled) return { available: false, clips: [] };
    // Check consent at read time. Switching the wall off and account removal
    // take effect before the next response, even on an old clip.
    const rows = /** @type {ClipReceipt[]} */ (await this.deps.receipts.aggregate([
      { $match: { kind: "gameClip", state: "created", kills: { $gte: 5 }, createdAt: { $gte: new Date(this.now() - 7 * DAYS) } } },
      { $sort: { kills: -1, createdAt: -1, _id: 1 } },
      { $lookup: { from: this.deps.users.collectionName, localField: "userId", foreignField: "userId", let: { account: "$accountId" },
        pipeline: [{ $match: { [`${PREFS}.public`]: true, $expr: { $eq: [`$${PREFS}.publicAccountId`, "$$account"] } } },
          { $project: { _id: 1 } }], as: "consented" } },
      { $match: { "consented.0": { $exists: true } } },
      { $limit: 40 },
    ], { maxTimeMS: 2000 }).toArray());
    return { available: true, clips: rows.map(view) };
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
