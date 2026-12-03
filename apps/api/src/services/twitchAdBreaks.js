"use strict";

const { TWITCH_PURPOSE_SCOPE } = require("./twitchPurposes");
const { TwitchAutomationProvider } = require("./twitchAutomationProvider");
const { TwitchAdBreakProvider } = require("./twitchAdBreakProvider");
const { TwitchAdBreakNotices } = require("./twitchAdBreakNotice");
const { claimUserDataLease } = require("../middleware/userDataWriteFence");
const { LENGTHS, LIMITS, adError, adSettings, gameEnd, receiptView, failureOutcome } = require("./twitchAdBreakPolicy");

const ROOT = "preferences.twitchAds";
/** Twitch requests in flight across every streamer on this server. A break that finds it full waits and tries again. */
const MAX_IN_FLIGHT = 8;
const BUSY_RETRY_MS = 2000;
const BUSY_RETRIES = 3;
const MAX_TIMERS = 256;

/** @typedef {import('./twitchAutomationProvider').Grant} Grant */
/** @typedef {import('./twitchAdBreakPolicy').AdBreakState} AdBreakState */
/** What happened to one game's break. @typedef {{ state: AdBreakState, reason?: string, lengthSec?: number }} Outcome */
/** One receipt per game. @typedef {{ gameId: string, state: AdBreakState, at: number, reason?: string, lengthSec?: number }} AdBreakReceipt */
/** The part of a user document ad breaks read and write.
 * @typedef {{ userId?: string, preferences?: { twitchAds?: { enabled?: boolean, lengthSec?: number, minGapMin?: number, delaySec?: number, lastStartedAt?: number, last?: AdBreakReceipt } } }} UserAdDoc */
/** The fields of a platform connection status ad breaks read. @typedef {{
 *   platform: string, configured: boolean, connected: boolean, ready: boolean, scopes: string[], adsConsent?: boolean }} ConnectionStatus */
/** @typedef {{ users: import('mongodb').Collection<UserAdDoc>, provider: TwitchAdBreakProvider,
 *   integrations: import('./platformIntegrations').PlatformIntegrationsService, notices?: import('./twitchAdBreakNotice').TwitchAdBreakNotices,
 *   inGame?: (userId: string) => boolean, enabled?: boolean, now?: () => number }} Deps */

/** A break that Twitch started, or may have: it is on air as far as the streamer is concerned. @param {Outcome} outcome */
const onAir = outcome => (outcome.state === "started" || outcome.state === "unconfirmed") && typeof outcome.lengthSec === "number";

/**
 * Between-game ad breaks: when a game the streamer just played is ingested,
 * wait the streamer's chosen few seconds, then ask Twitch to start one break.
 * It follows the Twitch automation pattern: its own connect for the ad scope,
 * a server gate that starts off, the streamer's own switch that starts off, a
 * receipt written before Twitch is called, and no second request after an
 * answer that was not confirmed. The Stream Dock is told when a break is
 * coming and when it runs, so the streamer does not queue into it.
 */
class TwitchAdBreaksService {
  /** @param {Deps} deps */
  constructor(deps) {
    this.deps = deps;
    this.now = deps.now || Date.now;
    this.notices = deps.notices || null;
    this.active = 0;
    /** @type {Map<string, ReturnType<typeof setTimeout>>} */
    this.timers = new Map();
  }

  /** @param {string} userId */
  async stored(userId) {
    const row = await this.deps.users.findOne({ userId }, { projection: { [ROOT]: 1 }, maxTimeMS: 1200 });
    const raw = row?.preferences?.twitchAds;
    const startedAt = raw?.lastStartedAt;
    return { settings: adSettings(raw), last: raw?.last ?? null, lastStartedAt: typeof startedAt === "number" && Number.isFinite(startedAt) ? startedAt : 0 };
  }

  /** @param {string} userId */
  async connection(userId) {
    const rows = /** @type {ConnectionStatus[]} */ ((await this.deps.integrations.statuses(userId)).platforms);
    const twitch = rows.find(row => row.platform === "twitch");
    return {
      configured: twitch?.configured === true,
      connected: twitch?.connected === true,
      permission: Boolean(twitch?.connected && twitch.ready && twitch.adsConsent === true && twitch.scopes.includes(TWITCH_PURPOSE_SCOPE.ads)),
    };
  }

  /**
   * Why a break cannot be started for this channel, or null when it can.
   * @param {{ configured: boolean, connected: boolean, permission: boolean }} link
   */
  blocker(link) {
    if (this.deps.enabled !== true) return "server_not_enabled";
    if (!link.configured || !link.connected) return "connect_twitch";
    return link.permission ? null : "ad_permission_required";
  }

  /** The streamer's Settings view: gates, permission, options and the last game's receipt.
   * @param {string} userId */
  async settingsView(userId) {
    const [{ settings, last }, link] = await Promise.all([this.stored(userId), this.connection(userId)]);
    return { serverEnabled: this.deps.enabled === true, connected: link.connected, permission: link.permission, reason: this.blocker(link),
      settings, options: { lengths: [...LENGTHS], minGapMin: [...LIMITS.minGapMin], delaySec: [...LIMITS.delaySec] },
      last: receiptView(last, this.now()) };
  }

  /**
   * Switching breaks on needs the server gate, the connection and the
   * permission. A streamer who is already on and lost one of them can still
   * change the options or switch off; no break runs until it is back.
   *
   * @param {string} userId @param {unknown} body
   */
  async saveSettings(userId, body) {
    const next = adSettings(body, true);
    if (next.enabled && !(await this.stored(userId)).settings.enabled) {
      const reason = this.blocker(await this.connection(userId));
      if (reason) throw adError("Connect Twitch ad breaks in Settings before switching them on.", 409, reason);
    }
    await this.deps.users.updateOne({ userId }, { $set: { [`${ROOT}.enabled`]: next.enabled, [`${ROOT}.lengthSec`]: next.lengthSec,
      [`${ROOT}.minGapMin`]: next.minGapMin, [`${ROOT}.delaySec`]: next.delaySec } });
    return this.settingsView(userId);
  }

  /** Background work joins the same erasure drain as HTTP writes.
   * @template T @param {string} userId @param {() => Promise<T>} callback */
  async withOwner(userId, callback) {
    const lease = await claimUserDataLease(/** @type {import('mongodb').Collection<any>} */ (this.deps.users), userId);
    try { await lease.assert(); return await callback(); } finally { await lease.release(); }
  }

  /**
   * One timer per streamer. It runs whichever receipt is pending when it
   * fires, so two games that arrive together share one break instead of
   * cancelling each other.
   *
   * @param {string} userId @param {number} delayMs @param {number} [attempt]
   */
  arm(userId, delayMs, attempt = 0) {
    clearTimeout(this.timers.get(userId));
    const timer = setTimeout(() => { this.timers.delete(userId); void this.run(userId, attempt).catch(() => {}); }, delayMs);
    timer.unref?.();
    this.timers.set(userId, timer);
  }

  /**
   * Called with the newly inserted game after a replay upload. Writes the
   * game's receipt, then either records why no break follows or schedules one
   * and tells the Dock it is coming. A second upload of the same game finds
   * the receipt and does nothing.
   *
   * @param {string} userId @param {unknown} game
   */
  async onGameIngested(userId, game) {
    if (this.deps.enabled !== true) return null;
    const now = this.now(), ended = gameEnd(game, now);
    if (!ended) return null;
    const { settings, lastStartedAt } = await this.stored(userId);
    if (!settings.enabled) return null;
    // Read before the receipt is claimed, so nothing is awaited between the claim and its timer.
    const blocked = this.blocker(await this.connection(userId));
    return this.withOwner(userId, async () => {
      const claim = await this.deps.users.updateOne({ userId, [`${ROOT}.enabled`]: true, [`${ROOT}.last.gameId`]: { $ne: ended.gameId } },
        { $set: { [`${ROOT}.last`]: { gameId: ended.gameId, state: "pending", at: now } } });
      if (!claim.modifiedCount) return null;
      const skip = now - lastStartedAt < settings.minGapMin * 60_000 ? "min_gap"
        : blocked || (this.timers.size >= MAX_TIMERS && !this.timers.has(userId) ? "busy" : null);
      if (skip) return this.settle(userId, ended.gameId, { state: "skipped", reason: skip });
      const delayMs = settings.delaySec * 1000;
      this.arm(userId, delayMs);
      this.notices?.starting(userId, delayMs);
      return { state: "pending", reason: null };
    });
  }

  /**
   * The scheduled break, after the wait. Everything is read again: the
   * streamer may have switched breaks off or started the next game meanwhile.
   * A server that is full waits a moment and tries again before giving up.
   *
   * @param {string} userId @param {number} [attempt]
   */
  async run(userId, attempt = 0) {
    if (this.deps.enabled !== true) return null;
    return this.withOwner(userId, async () => {
      const { settings, last, lastStartedAt } = await this.stored(userId);
      if (last?.state !== "pending") return null;
      const full = this.active >= MAX_IN_FLIGHT;
      const skip = !settings.enabled ? "switch_off"
        : this.deps.inGame?.(userId) === true ? "next_game_started"
          : this.now() - lastStartedAt < settings.minGapMin * 60_000 ? "min_gap"
            : full && attempt >= BUSY_RETRIES ? "busy" : null;
      if (skip) return this.settle(userId, last.gameId, { state: "skipped", reason: skip });
      if (full) { this.arm(userId, BUSY_RETRY_MS, attempt + 1); return { state: "pending", reason: null }; }
      return this.close(userId, last.gameId, await this.request(userId, settings.lengthSec));
    });
  }

  /**
   * One Twitch request under the ad grant. It never throws: a refused grant
   * is an outcome too, and an answer Twitch already gave is kept when the
   * grant is lost afterwards.
   *
   * @param {string} userId @param {number} lengthSec @returns {Promise<Outcome>}
   */
  async request(userId, lengthSec) {
    /** @type {{ outcome: Outcome | null }} */
    const answer = { outcome: null };
    this.active++;
    try {
      await this.deps.integrations.withTwitchAutomationGrant(userId, { ads: true }, async grant => { answer.outcome = await this.ask(grant, lengthSec); });
    } catch (error) {
      const status = /** @type {{ status?: number }} */ (error)?.status;
      if (!answer.outcome) answer.outcome = { state: "failed", reason: status === 401 || status === 403 ? "reconnect_required" : "grant_unavailable" };
    } finally { this.active--; }
    return answer.outcome ?? { state: "failed", reason: "grant_unavailable" };
  }

  /**
   * Ask Twitch for one break. Writes nothing and never throws: what Twitch
   * said, or did not say, is the outcome to record.
   *
   * @param {Grant} grant @param {number} lengthSec @returns {Promise<Outcome>}
   */
  async ask(grant, lengthSec) {
    try {
      if (!await this.deps.provider.isLive(grant)) return { state: "skipped", reason: "channel_offline" };
    } catch (error) {
      return { state: "failed", reason: failureOutcome(error, false).reason };
    }
    try {
      const served = (await this.deps.provider.start(grant, lengthSec)).lengthSec;
      return served > 0 ? { state: "started", lengthSec: served } : { state: "skipped", reason: "twitch_no_ad" };
    } catch (error) {
      const outcome = failureOutcome(error, true);
      return outcome.state === "unconfirmed" ? { ...outcome, lengthSec } : outcome;
    }
  }

  /** Put an outcome on the Dock: the countdown for a break on air, or why an announced break did not run.
   * @param {string} userId @param {Outcome} outcome */
  announce(userId, outcome) {
    if (onAir(outcome)) this.notices?.running(userId, /** @type {number} */ (outcome.lengthSec), outcome.state === "started");
    else if (outcome.reason) this.notices?.skipped(userId, outcome.reason);
  }

  /**
   * Record what Twitch answered. A break on air reaches the Dock before the
   * database is asked, so the hold never depends on a write. A write that
   * fails is tried once more with the same outcome, never a different one.
   *
   * @param {string} userId @param {string} gameId @param {Outcome} outcome
   */
  async close(userId, gameId, outcome) {
    if (onAir(outcome)) this.announce(userId, outcome);
    for (let attempt = 0; attempt < 2; attempt++) {
      try { return await this.settle(userId, gameId, outcome); } catch { /* the same outcome is written once more */ }
    }
    if (!onAir(outcome)) this.announce(userId, outcome);
    return { state: outcome.state, reason: outcome.reason ?? null };
  }

  /**
   * Close the game's receipt, once: only a pending receipt moves. A break on
   * air also restarts the gap; an announced break that did not run tells the
   * Dock why.
   *
   * @param {string} userId @param {string} gameId @param {Outcome} outcome
   */
  async settle(userId, gameId, outcome) {
    const now = this.now(), ran = onAir(outcome);
    const result = await this.deps.users.updateOne({ userId, [`${ROOT}.last.gameId`]: gameId, [`${ROOT}.last.state`]: "pending" },
      { $set: { [`${ROOT}.last.state`]: outcome.state, [`${ROOT}.last.at`]: now, ...(outcome.reason ? { [`${ROOT}.last.reason`]: outcome.reason } : {}),
        ...(ran ? { [`${ROOT}.last.lengthSec`]: outcome.lengthSec, [`${ROOT}.lastStartedAt`]: now } : {}) } });
    if (!result.modifiedCount) return null;
    if (!ran) this.announce(userId, outcome);
    return { state: outcome.state, reason: outcome.reason ?? null };
  }

  /** Drop every scheduled break; their receipts read as expired. The timers never hold the process open, so shutdown does not need this. */
  stop() {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }
}

/**
 * @param {{ db: Pick<import('../db/connect').DbContext, 'users'>, config: { twitchAdsEnabled?: boolean, platformIntegrations?: { twitch?: { clientId?: string } | null } },
 *   integrations: import('./platformIntegrations').PlatformIntegrationsService, broker?: { latest: (userId: string) => Record<string, unknown> | null },
 *   io?: { to: (room: string) => { emit: (event: string, payload: unknown) => unknown } } }} deps
 */
function createTwitchAdBreaks({ db, config, integrations, broker, io }) {
  const transport = new TwitchAutomationProvider({ clientId: config.platformIntegrations?.twitch?.clientId || "" });
  // A break is held back once the next game is under way; loading and the menus still count as between games.
  const inGame = (/** @type {string} */ userId) => ["match_started", "match_in_progress"].includes(String(broker?.latest(userId)?.phase));
  return new TwitchAdBreaksService({ enabled: config.twitchAdsEnabled === true, users: /** @type {import('mongodb').Collection<UserAdDoc>} */ (db.users),
    integrations, inGame, provider: new TwitchAdBreakProvider(transport), notices: new TwitchAdBreakNotices({ io }) });
}

module.exports = { TwitchAdBreaksService, createTwitchAdBreaks };
