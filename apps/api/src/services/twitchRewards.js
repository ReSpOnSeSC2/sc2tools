"use strict";

const { randomUUID } = require("node:crypto");
const { sha256 } = require("../util/hash");
const { claimUserDataLease } = require("../middleware/userDataWriteFence");
const { TWITCH_REWARD_SCOPE } = require("./platformOauthClients");
const { rewardError, safeText, rewardSettings, object } = require("./twitchRewardPolicy");
const { KICK_REWARD_SCOPES, kickRewardsEnabled } = require("./kickRewardPolicy");
const { KickRewardProvider } = require("./kickRewardProvider");

/** @typedef {import('./platformIntegrations').PlatformIntegrationsService} Integrations */
/** @typedef {import('./twitchRewardReceipts').TwitchRewardReceipts} Receipts */
/** @typedef {import('./twitchRewardProvider').TwitchRewardProvider} Provider */
/** @typedef {import('./twitchRewardActions').TwitchRewardActions} Actions */
/** @typedef {'twitch'|'kick'} Platform */
/** @typedef {Parameters<Provider['create']>[0]} RewardGrant */

/** @param {any} error */
const errorCode = error => typeof error?.code === "string" ? error.code : "";
/** @param {any} mapping @param {string|null} target @param {string|null} revision */
const mappingKey = (mapping, target, revision) => sha256(JSON.stringify([target, revision, mapping]));
/** @param {string} reason */
const refused = reason => ({ state: "skipped", reason });
/** @param {any} row @param {number} now */
const deadlinePassed = (row, now) => !(row.deadlineAt instanceof Date && row.deadlineAt.getTime() > now);

class TwitchRewardsService {
  /** @param {{users:import('mongodb').Collection<any>,integrations:Integrations,receipts:Receipts,provider:Provider,kickProvider?:KickRewardProvider,actions:Actions,now?:()=>number}} deps */
  constructor(deps) {
    this.deps = deps;
    this.kickProvider = deps.kickProvider ?? new KickRewardProvider();
    this.now = deps.now || Date.now;
    /** @type {ReturnType<typeof setInterval>|undefined} */ this.timer = undefined;
    /** @type {Promise<void>|null} */ this.sweepPending = null;
    /** @type {Promise<void>|null} */ this.scrubPending = null;
    /** @type {string|null} */ this.pendingOwner = null;
    /** @type {string|null} */ this.deferredOwner = null;
    this.deferredFirst = false;
    /** @type {Map<string,Promise<void>>} */ this.deviceChecks = new Map();
    this.stopping = false;
  }

  /** @param {string} userId @param {Platform} [platform] */
  async config(userId, platform = "twitch") {
    const key = `${platform}Rewards`;
    const row = await this.deps.users.findOne({ userId }, { projection: { [`preferences.${key}`]: 1 }, maxTimeMS: 1200 });
    return rewardSettings(row?.preferences?.[key]);
  }

  /** @param {Platform} platform */
  configured(platform) {
    return (platform === "twitch" || kickRewardsEnabled()) && this.deps.integrations.isConfigured(platform);
  }

  /** @param {string} userId @param {Platform} [platform] */
  async permissions(userId, platform = "twitch") {
    if (platform === "kick" && !kickRewardsEnabled()) return { available: false, permission: false };
    const result = await this.deps.integrations.statuses(userId);
    const connection = result.platforms.find(row => row.platform === platform);
    const required = platform === "kick" ? KICK_REWARD_SCOPES : [TWITCH_REWARD_SCOPE];
    return { available: connection?.configured === true && connection.streamingAvailable === true,
      permission: Boolean(connection?.connected && connection.rewardsConsent === true && required.every(scope => connection.scopes.includes(scope))) };
  }

  /** @param {string} userId @param {Platform} [platform] */
  async status(userId, platform = "twitch") {
    if (platform === "kick" && !this.configured("kick")) throw rewardError("kick_rewards_disabled", 503, "Kick reward actions are unavailable.");
    const [settings, permissions, targets, builds, activity] = await Promise.all([this.config(userId, platform), this.permissions(userId, platform),
      this.deps.actions.targets(userId), this.deps.actions.builds(userId), this.deps.receipts.recent(userId, platform)]);
    return { settings: { enabled: settings.enabled, target: settings.target, mappings: settings.mappings }, ...permissions, targets, builds, activity,
      ...(platform === "twitch" && this.configured("kick") ? { kickAvailable: true } : {}) };
  }

  /** @template T @param {string} userId @param {Platform} platform @param {(grant:RewardGrant)=>Promise<T>} callback */
  withGrant(userId, platform, callback) {
    return platform === "kick" ? this.deps.integrations.withKickRewardsGrant(userId, callback)
      : this.deps.integrations.withTwitchAutomationGrant(userId, { rewards: true }, callback);
  }

  /** @param {string} userId @param {Platform} [platform] */
  listRewards(userId, platform = "twitch") {
    return this.withGrant(userId, platform, grant => this.catalog(userId, platform, grant));
  }

  /** @param {string} userId @param {Platform} platform @param {RewardGrant} grant */
  async catalog(userId, platform, grant) {
    if (platform === "twitch") return this.deps.provider.list(grant);
    const row = await this.deps.users.findOne({ userId }, { projection: { "preferences.kickRewardIds": 1 }, maxTimeMS: 1200 });
    const entries = row?.preferences?.kickRewardIds;
    const managedIds = entries?.broadcasterId === grant.platformUserId && Array.isArray(entries.ids) ? entries.ids : [];
    return this.kickProvider.list(grant, managedIds);
  }

  /** @param {string} userId @param {unknown} raw @param {Platform} [platform] */
  createReward(userId, raw, platform = "twitch") {
    const input = object(raw);
    const title = typeof input.title === "string" ? safeText(input.title, platform === "kick" ? 50 : 45) : "";
    if (!title || title !== input.title.trim() || !Number.isSafeInteger(input.cost) || input.cost < 1 || input.cost > 1_000_000
      || typeof input.requiresInput !== "boolean" || Object.keys(input).some(key => !["title", "cost", "requiresInput"].includes(key))) {
      throw rewardError("reward_create_invalid", 400, "Enter a plain reward title, a whole point cost, and an input choice.");
    }
    const request = { title, cost: input.cost, requiresInput: input.requiresInput };
    return this.withGrant(userId, platform, async grant => {
      if (platform === "twitch") return this.deps.provider.create(grant, request);
      const lease = await claimUserDataLease(this.deps.users, userId);
      try {
        const row = await this.deps.users.findOne({ userId }, { projection: { "preferences.kickRewardIds": 1 }, maxTimeMS: 1200 });
        const previous = row?.preferences?.kickRewardIds;
        const ids = previous?.broadcasterId === grant.platformUserId && Array.isArray(previous.ids) ? previous.ids : [];
        await lease.assert();
        const reward = await this.kickProvider.create(grant, request);
        await lease.assert(); await grant.assertCurrent();
        const result = await this.deps.users.updateOne({ userId }, { $set: { "preferences.kickRewardIds": { broadcasterId: grant.platformUserId, ids: [reward.id, ...ids].slice(0, 50) } } });
        if (!result.matchedCount) throw rewardError("kick_reward_create_unconfirmed", 502, "Check the Kick rewards list before creating this reward again.");
        return reward;
      } finally { await lease.release(); }
    });
  }

  /** @param {string} userId @param {unknown} raw @param {Platform} [platform] */
  async save(userId, raw, platform = "twitch") {
    const next = rewardSettings(raw, true);
    const channel = platform === "kick" ? "Kick" : "Twitch";
    const write = async (/** @type {string|null} */ broadcasterId) => {
      if (next.enabled && next.target && !await this.deps.actions.token(userId, next.target)) {
        throw rewardError("reward_target_unavailable", 409, "Choose an active overlay from this account.");
      }
      const result = await this.deps.users.updateOne({ userId }, { $set: { [`preferences.${platform}Rewards`]: { ...next, broadcasterId, revision: randomUUID() } } });
      if (!result.matchedCount) throw rewardError("reward_owner_unavailable", 404);
      return { enabled: next.enabled, target: next.target, mappings: next.mappings };
    };
    // Disabling never needs a usable provider credential. It still serializes
    // with an in-flight action when this owner has a reward grant.
    if (!next.enabled) return this.deps.integrations.withTwitchRewardSettings(userId, async () => write((await this.config(userId, platform)).broadcasterId), platform);
    return this.withGrant(userId, platform, async grant => {
      const list = new Map((await this.catalog(userId, platform, grant)).map(reward => [reward.id, reward]));
      for (const mapping of next.mappings) {
        if (!mapping.enabled) continue;
        const found = list.get(mapping.rewardId);
        if (!found) throw rewardError("reward_mapping_unavailable", 409, `Choose a reward from the connected ${channel} channel.`);
        if (mapping.settlement !== "none" && (!found.manageable || found.autoSkipsQueue)) {
          throw rewardError("reward_settlement_unavailable", 409, `Automatic settlement requires a reward created here with its ${channel} request queue enabled.`);
        }
        if (mapping.action === "buildVote" && !(await this.deps.actions.buildVote(userId, mapping.buildIds))) {
          throw rewardError("reward_builds_unavailable", 409, "Choose two or three available saved builds with different names.");
        }
      }
      await grant.assertCurrent();
      return write(grant.platformUserId);
    });
  }

  /** A signed notification is acknowledged after this local write; the
   * worker alone checks provider liveness or performs provider mutations.
   * @param {string} userId @param {NonNullable<ReturnType<import('./twitchRewardPolicy').signedRedemption>>} redemption @param {Platform} [platform] */
  async accept(userId, redemption, platform = "twitch") {
    const settings = await this.config(userId, platform);
    const mapping = settings.mappings.find(value => value.rewardId === redemption.rewardId && value.enabled);
    if (!settings.enabled || settings.broadcasterId !== redemption.broadcasterId || !mapping || !(await this.permissions(userId, platform)).permission) return false;
    const lease = await claimUserDataLease(this.deps.users, userId);
    try {
      // Only actions that use viewer text need it while awaiting dispatch.
      const data = ["pin", "tts"].includes(mapping.action) ? redemption : { ...redemption, input: "", login: "", name: "" };
      const refund = mapping.settlement === "refund" || mapping.settlement === "both";
      return await this.deps.receipts.accept(userId, data, mappingKey(mapping, settings.target, settings.revision), mapping.action, refund, platform);
    } finally { await lease.release(); }
  }

  /** @param {any} row @param {Record<string,any>|null} envelope */
  async process(row, envelope = null) {
    const { receipts, users, actions } = this.deps;
    const platform = row.platform === "kick" ? "kick" : "twitch";
    const provider = platform === "kick" ? this.kickProvider : this.deps.provider;
    const expired = () => deadlinePassed(row, this.now());
    const lease = await claimUserDataLease(users, row.userId);
    try {
      await this.withGrant(row.userId, platform, async grant => {
        const settings = await this.config(row.userId, platform);
        const mapping = settings.mappings.find(value => value.rewardId === row.rewardId && value.enabled);
        if (!settings.enabled || !mapping || settings.broadcasterId !== row.broadcasterId || grant.platformUserId !== row.broadcasterId
          || mappingKey(mapping, settings.target, settings.revision) !== row.settingsKey) {
          if (await receipts.claim(row)) await receipts.finish(row, "skipped", "mapping_changed");
          return;
        }
        const token = row.unavailable !== true && !expired() && settings.target ? await actions.token(row.userId, settings.target) : null;
        const live = !expired() && token ? await provider.isLive(grant) : false;
        if (platform === "kick" && live && !expired()) {
          const current = await this.kickProvider.redemption(grant, row.rewardId, row.redemptionId);
          if (!current) throw rewardError("kick_redemption_unavailable", 502);
          if (current.status === "rejected") {
            if (await receipts.claim(row)) await receipts.finish(row, "skipped", "provider_refunded", "already_settled");
            return;
          }
        }
        if (!await receipts.claim(row)) {
          if (expired()) await this.scrub();
          return;
        }
        await lease.assert(); await grant.assertCurrent();
        const outcome = await this.execute(row, envelope, mapping, token, expired(), live);
        if (outcome.state === "awaiting_game") return;
        const status = row.providerStatus === "unfulfilled" ? settlementStatus(outcome.state, mapping.settlement) : null;
        let settlement = "none";
        if (status) {
          try { settlement = await provider.settle(grant, row.rewardId, row.redemptionId, status); }
          catch { settlement = "unconfirmed"; }
        }
        await receipts.finish(row, outcome.state, outcome.reason, settlement);
      });
    } catch (error) {
      // An unavailable/changed grant can never authorize a refund or write.
      // Leave transient provider reads pending until their finite deadline.
      const code = errorCode(error);
      if (["streaming_consent_required", "streaming_reconnect_required", "platform_disabled", "streaming_connection_changed", "kick_rewards_disabled"].includes(code)
          || expired()) {
        if (await receipts.claim(row)) await receipts.finish(row, "skipped", "connection_unavailable");
      }
    } finally { await lease.release(); }
  }

  /** @param {any} row @param {Record<string,any>|null} envelope @param {{buildIds:string[],cooldownSec:number}} mapping @param {string|null} token @param {boolean} expired @param {boolean} live */
  async execute(row, envelope, mapping, token, expired, live) {
    const { actions, receipts } = this.deps;
    if (row.unavailable === true) return refused(row.reason === "queue_full" ? "queue_full" : "redemption_expired");
    const expiryReason = row.state === "awaiting_game" ? "next_game_unavailable" : "redemption_expired";
    if (expired) return refused(expiryReason);
    const assertDispatch = () => {
      if (deadlinePassed(row, this.now())) throw rewardError("reward_" + expiryReason, 409);
    };
    if (!token) return refused("overlay_unavailable");
    if (!live) return refused("channel_offline");
    if (row.state === "pending" && !await receipts.admitViewer(row, mapping.cooldownSec)) return refused("viewer_cooldown");
    try {
      assertDispatch();
      if (row.action === "randomizer" && row.state === "pending") {
        const ready = await actions.canQueueNextGame(row.userId, token);
        if (!ready) return refused("randomizer_unavailable");
        if (await receipts.waiting(row.userId)) return refused("next_game_already_queued");
        assertDispatch();
        await receipts.waitForGame(row, ready.gameKey);
        return { state: "awaiting_game", reason: "next_game_queued" };
      }
      await actions.run(row.userId, token, { ...row, assertDispatch }, mapping, envelope);
      return { state: "applied", reason: "action_dispatched" };
    } catch (error) {
      const code = errorCode(error);
      if (code === "reward_action_unconfirmed") return { state: "unknown", reason: "dispatch_unconfirmed" };
      if ((code === "reward_hold_active" || code === "reward_desktop_roll_local") && row.state === "awaiting_game") {
        const skippedGame = code === "reward_desktop_roll_local" ? envelope?.gameKey : null;
        await receipts.waitForGame(row, skippedGame || row.gameKey);
        return { state: "awaiting_game", reason: "next_game_queued" };
      }
      if (code.startsWith("reward_") || ["overlay_rotation_pending", "invalid_overlay_token"].includes(code)) return refused(code.replace(/^reward_/, ""));
      return { state: "unknown", reason: "dispatch_unconfirmed" };
    }
  }

  start() {
    if (this.timer) return;
    this.stopping = false;
    this.timer = setInterval(() => this.tick(), 15_000);
    this.timer.unref();
    this.tick();
  }

  tick() {
    // Do not wait for a slow provider batch or a usable provider grant.
    const privacy = this.scrub().catch(() => {});
    this.wake();
    return privacy;
  }

  wake() {
    if (this.timer && !this.stopping && (this.configured("twitch") || this.configured("kick"))) {
      setImmediate(() => { if (!this.stopping) void this.sweep().catch(() => {}); });
    }
  }

  async stop() {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await Promise.allSettled([this.scrubPending, this.sweepPending, ...this.deviceChecks.values()]);
  }

  scrub() {
    const { receipts } = this.deps;
    if (!this.scrubPending) {
      this.scrubPending = Promise.all([receipts.redactExpiredPending(), receipts.recoverUnknown()])
        .then(() => {})
        .finally(() => { this.scrubPending = null; });
    }
    return this.scrubPending;
  }

  sweep() {
    if (!this.sweepPending) this.sweepPending = this.sweepOnce().finally(() => { this.sweepPending = null; });
    return this.sweepPending;
  }

  async sweepOnce() {
    await this.scrub();
    const waiting = await this.deps.receipts.expiredWaiting();
    /** @type {Map<string,any>} */ const selected = new Map();
    if (waiting[0]) selected.set(waiting[0].userId, waiting[0]);
    this.deferredFirst = !this.deferredFirst;
    // Reserve a turn for either lane even if the same owner continuously
    // has both live work and redacted, optional refund receipts.
    if (this.deferredFirst) await this.pickPending(selected, true, 1);
    await this.pickPending(selected, false, Math.min(4, 6 - selected.size));
    await this.pickPending(selected, true, 6 - selected.size);
    await this.pickPending(selected, false, 6 - selected.size);
    for (const row of waiting) {
      if (selected.size === 6) break;
      if (!selected.has(row.userId)) selected.set(row.userId, row);
    }
    await Promise.allSettled([...selected.values()].map(row => this.process(row)));
  }

  /** @param {Map<string,any>} selected @param {boolean} deferred @param {number} limit */
  async pickPending(selected, deferred, limit) {
    if (limit <= 0) return;
    const cursor = deferred ? this.deferredOwner : this.pendingOwner;
    for (const row of await this.deps.receipts.pending(cursor, limit, deferred, [...selected.keys()])) {
      selected.set(row.userId, row);
      if (deferred) this.deferredOwner = row.userId;
      else this.pendingOwner = row.userId;
    }
  }

  /** Called only for server-accepted, paired-device phases.
   * @param {string} userId @param {Record<string,any>} envelope */
  async onDeviceGame(userId, envelope) {
    if (this.stopping || !this.configured("twitch") && !this.configured("kick") || this.deviceChecks.has(userId) || this.deviceChecks.size >= 12
      || typeof envelope.gameKey !== "string" || !envelope.gameKey || envelope.gameKey.length > 120 || /[\p{Cc}]/u.test(envelope.gameKey)) return;
    if (!this.deps.actions.isDeviceMatch(userId, envelope)) return;
    const work = (async () => {
      const row = await this.deps.receipts.waiting(userId);
      if (row && row.gameKey !== envelope.gameKey) await this.process(row, envelope);
    })().finally(() => this.deviceChecks.delete(userId));
    this.deviceChecks.set(userId, work);
    await work;
  }
}

/** @param {string} state @param {string} setting @returns {'FULFILLED'|'CANCELED'|null} */
function settlementStatus(state, setting) {
  if (state === "applied" && ["fulfill", "both"].includes(setting)) return "FULFILLED";
  if (state === "skipped" && ["refund", "both"].includes(setting)) return "CANCELED";
  return null;
}

module.exports = { TwitchRewardsService };
