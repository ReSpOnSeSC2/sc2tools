"use strict";

const { signedRedemption } = require("./twitchRewardPolicy");
const { KICK_REWARD_SCOPES, kickRewardsEnabled } = require("./kickRewardPolicy");
const { dispatchKickWebhook } = require("./kickWebhookDispatch");
const { AsyncLocalStorage } = require("node:async_hooks");

const { PlatformCredentialVault } = require("./platformCredentialVault");
const { PlatformEventsService } = require("./platformEvents");
const oauthDefault = require("./platformOauthClients");
const { TWITCH_PURPOSE_SCOPE, TWITCH_PURPOSE_CONSENT } = require("./twitchPurposes");
const webhooksDefault = require("./platformWebhooks");
const { reconcileSubscriberGain } = require("./youtubeSubscriberGains");

/** @typedef {'twitch'|'kick'|'youtube'} Platform */
/** @type {readonly Platform[]} */
const PLATFORMS = Object.freeze(["twitch", "kick", "youtube"]);
const TWITCH_TOKEN_VALIDATION_INTERVAL_MS = 60 * 60 * 1000;
const YOUTUBE_GAME_VODS_RESOLVE_TIMEOUT_MS = 20_000;
const YOUTUBE_LIVE_POLL_MS = 30_000;
const YOUTUBE_CHAT_IDLE_MS = 90_000;
const STREAMING_OPERATION_MS = 120_000;

class PlatformIntegrationError extends Error {
  /** @param {number} status @param {string} code @param {string} message */
  constructor(status, code, message) {
    super(message);
    this.name = "PlatformIntegrationError";
    this.status = status;
    this.code = code;
  }
}

/** @param {Record<string,any>|null} row @param {{required:readonly string[],consents:string[]}} authorization */
function requireProviderGrant(row, authorization) {
  if (!row || authorization.consents.some(key => row.metadata?.[key] !== true)
    || authorization.required.some(scope => !row.scopes.includes(scope))) {
    throw integrationError(403, "streaming_consent_required", "Connect this account's stream controls on SC2Tools first.");
  }
  return row;
}

class PlatformIntegrationsService {
  /**
   * @param {{
   *   platformConnections: import('mongodb').Collection,
   *   platformOauthStates: import('mongodb').Collection,
   *   platformWebhookReceipts: import('mongodb').Collection,
   *   platformEvents: import('mongodb').Collection,
   * }} db
   * @param {{
   *   config: Record<string, any>,
   *   overlayTokens: {list: (userId: string) => Promise<Array<Record<string, any>>>},
   *   io?: import('socket.io').Server,
   *   logger?: import('pino').Logger,
   *   fetchImpl?: typeof fetch,
   *   now?: () => number,
   *   oauth?: typeof oauthDefault,
   *   webhooks?: typeof webhooksDefault,
   *   kickPublicKey?: string,
   * }} deps
   */
  constructor(db, deps) {
    this.config = deps.config || { enabled: false };
    this.logger = deps.logger || null;
    this.rawFetchImpl = deps.fetchImpl || fetch;
    /** @type {import('node:async_hooks').AsyncLocalStorage<any>} */
    this.connectionLeaseContext = new AsyncLocalStorage();
    this.fetchImpl = /** @type {typeof fetch} */ ((url, init = {}) => {
      const lease = this.connectionLeaseContext.getStore();
      if (!lease) return this.rawFetchImpl(url, init);
      return this.rawFetchImpl(url, { ...init, redirect: "error",
        signal: init.signal ? AbortSignal.any([init.signal, lease.signal]) : lease.signal });
    });
    this.now = deps.now || Date.now;
    this.oauth = deps.oauth || oauthDefault;
    this.webhooks = deps.webhooks || webhooksDefault;
    this.kickPublicKey = deps.kickPublicKey;
    this.vault = this.config.enabled
      ? new PlatformCredentialVault(db, {
        encryptionKey: this.config.encryptionKey,
        now: this.now,
        leaseContext: () => this.connectionLeaseContext.getStore(),
      })
      : null;
    this.events = new PlatformEventsService(db, {
      io: deps.io,
      overlayTokens: deps.overlayTokens,
      now: this.now,
      logger: this.logger || undefined,
    });
    /** @type {ReturnType<typeof setInterval>|null} */
    this.youtubeTimer = null;
    /** @type {Map<string, {lastChatMs:number, nextPollMs:number}>} */
    this.youtubeLiveChats = new Map();
    /** @type {Promise<{checked:number}>|null} */
    this.youtubePoll = null;
    /** @type {AbortController|null} */
    this.youtubePollAbort = null;
    /** @type {ReturnType<typeof setInterval>|null} */
    this.healthTimer = null;
    /** @type {Promise<{checked:number}>|null} */
    this.healthPoll = null;
    /** @type {AbortController|null} */
    this.healthPollAbort = null;
    /** @type {Map<string, Promise<void>>} */
    this.connectionLocks = new Map();
    // Twitch requires OAuth token validation at process startup and hourly.
    // Metadata provides the hourly clock; this process-local set forces the
    // first check after every deploy even if another instance wrote recently.
    /** @type {Set<string>} */
    this.twitchValidatedRevisions = new Set();
  }

  /** @param {Platform} platform */
  isConfigured(platform) {
    assertPlatform(platform);
    return Boolean(this.config.enabled && this.config[platform] && this.vault);
  }

  /** @param {string} userId */
  async statuses(userId) {
    const connected = this.vault ? await this.vault.statuses(userId) : [];
    const byPlatform = new Map(connected.map((row) => [row.platform, row]));
    return {
      platforms: PLATFORMS.map((platform) => ({
        platform,
        configured: this.isConfigured(platform),
        streamingAvailable: this.isConfigured(platform)
          && this.vault?.supportsStreamingLeases() === true,
        chatAvailable: this.isConfigured(platform)
          && this.vault?.supportsStreamingLeases() === true,
        connected: false,
        ready: false,
        platformUserId: "",
        platformUserName: "",
        scopes: [],
        streamingConsent: false,
        predictionsConsent: false,
        rewardsConsent: false, raidsConsent: false, clipsConsent: false, adsConsent: false,
        chatConsent: false,
        expiresAt: null,
        connectedAt: null,
        lastSyncedAt: null,
        lastError: null,
        ...(byPlatform.get(platform) || {}),
      })),
    };
  }

  /**
   * One opt-in provider operation. Credentials remain inside trusted server
   * services. Callback is invoked once; no write replay, 401 retry or grant
   * handoff occurs after callback entry. The distributed lease covers caller
   * journal/ledger commits as well as every bounded provider request.
   * @template T
   * @param {string} userId
   * @param {Platform} platform
   * @param {(grant: {accessToken:string,platformUserId:string,platformUserName:string,
   *   connectionRevision:string,fetchImpl:typeof fetch,boundedFetch:typeof fetch,
   *   assertCurrent:()=>Promise<void>})=>Promise<T>} callback
   * @returns {Promise<T>}
   */
  async withStreamingGrant(userId, platform, callback) {
    return this._withProviderGrant(userId, platform, callback,
      { required: oauthDefault.STREAMING_SCOPES[platform], consents: ["streamingConsent"] });
  }

  /** Credentials and provider writes stay inside the same distributed account
   * lease as stream controls. Chat requires its own completed OAuth purpose.
   * @template T
   * @param {string} userId @param {Platform} platform
   * @param {(grant:{accessToken:string,platformUserId:string,platformUserName:string,connectionRevision:string,fetchImpl:typeof fetch,boundedFetch:typeof fetch,assertCurrent:()=>Promise<void>})=>Promise<T>} callback */
  async withChatGrant(userId, platform, callback) {
    return this._withProviderGrant(userId, platform, callback,
      { required: oauthDefault.CHAT_SCOPES[platform], consents: ["chatConsent"] });
  }

  /** Same fenced provider grant for explicit Twitch automation purposes. Reads
   * request no new consent; prediction and marker writes require their own
   * completed grant. A callback is never retried after it starts.
   * @template T
   * @param {string} userId @param {{predictions?:boolean,markers?:boolean,rewards?:boolean,raids?:boolean,clips?:boolean,ads?:boolean}} permissions
   * @param {(grant:{accessToken:string,platformUserId:string,platformUserName:string,connectionRevision:string,fetchImpl:typeof fetch,boundedFetch:typeof fetch,assertCurrent:()=>Promise<void>})=>Promise<T>} callback */
  async withTwitchAutomationGrant(userId, permissions, callback) {
    if (!permissions || Object.keys(permissions).some(key => !["predictions", "markers", "rewards", "raids", "clips", "ads"].includes(key))
      || Object.values(permissions).some(value => typeof value !== "boolean")) {
      throw integrationError(400, "twitch_automation_permission_invalid", "Use supported Twitch automation permissions.");
    }
    return this._withProviderGrant(userId, "twitch", callback, {
      required: [...oauthDefault.TWITCH_SCOPES, ...(permissions.predictions ? ["channel:manage:predictions"] : []), ...(permissions.markers ? ["channel:manage:broadcast"] : []), ...(permissions.rewards ? [oauthDefault.TWITCH_REWARD_SCOPE] : []), ...(permissions.raids ? [TWITCH_PURPOSE_SCOPE.raids] : []), ...(permissions.clips ? [TWITCH_PURPOSE_SCOPE.clips] : []), ...(permissions.ads ? [TWITCH_PURPOSE_SCOPE.ads] : [])],
      consents: [...(permissions.predictions ? ["predictionsConsent"] : []), ...(permissions.markers ? ["streamingConsent"] : []), ...(permissions.rewards ? ["rewardsConsent"] : []), ...(permissions.raids ? ["raidsConsent"] : []), ...(permissions.clips ? ["clipsConsent"] : []), ...(permissions.ads ? ["adsConsent"] : [])],
    });
  }

  /** @template T @param {string} userId @param {(grant:{accessToken:string,platformUserId:string,boundedFetch:typeof fetch,assertCurrent:()=>Promise<void>})=>Promise<T>} callback */
  withKickRewardsGrant(userId, callback) {
    if (!kickRewardsEnabled()) throw integrationError(503, "kick_rewards_disabled", "Kick reward actions are unavailable.");
    return this._withProviderGrant(userId, "kick", callback, { required: [...oauthDefault.KICK_SCOPES, ...KICK_REWARD_SCOPES], consents: ["rewardsConsent"] });
  }

  /** Serialize reward settings with dispatch and disconnect. @template T @param {string} userId @param {()=>Promise<T>} callback @param {'twitch'|'kick'} [platform] */
  withTwitchRewardSettings(userId, callback, platform = "twitch") {
    return this._withConnectionLock(userId, platform, callback);
  }

  /** @template T
   * @param {string} userId @param {Platform} platform
   * @param {(grant:{accessToken:string,platformUserId:string,platformUserName:string,connectionRevision:string,fetchImpl:typeof fetch,boundedFetch:typeof fetch,assertCurrent:()=>Promise<void>})=>Promise<T>} callback
   * @param {{required:readonly string[],consents:string[]}} authorization */
  async _withProviderGrant(userId, platform, callback, authorization) {
    this._requireConfigured(platform);
    if (!userId || typeof callback !== "function") {
      throw integrationError(401, "auth_required", "A paired account is required.");
    }
    const vault = this._vault();
    if (!vault.supportsStreamingLeases()) {
      throw integrationError(503, "streaming_coordination_unavailable", "Stream control coordination is unavailable.");
    }
    return this._withConnectionLock(userId, platform, async () => {
      const found = requireProviderGrant(await vault.getConnection(userId, platform), authorization);
      const lease = this.connectionLeaseContext.getStore();
      const required = authorization.required;
      /** @type {Record<string,any>} */
      let row = found;
      if (!lease || lease.userId !== userId || lease.platform !== platform || lease.revision !== row.connectionRevision) {
        throw integrationError(503, "streaming_coordination_unavailable", "Stream control could not obtain its account lease.");
      }
      const assertCurrent = async () => {
        if (lease.signal.aborted || !await vault.streamingLeaseCurrent(userId, platform, row.connectionRevision, lease.owner)) {
          throw integrationError(409, "streaming_connection_changed", "The streaming connection changed or its operation expired. Check status before retrying.");
        }
      };
      const boundedFetch = /** @type {typeof fetch} */ (async (url, init = {}) => {
        let target;
        try { target = new URL(typeof url === "string" ? url : url instanceof URL ? url.href : url.url); }
        catch { throw integrationError(400, "streaming_endpoint_invalid", "Unsupported provider endpoint."); }
        const hosts = platform === "twitch" ? ["api.twitch.tv", "id.twitch.tv"]
          : platform === "kick" ? ["api.kick.com", "id.kick.com"]
            : ["www.googleapis.com", "oauth2.googleapis.com"];
        if (target.protocol !== "https:" || target.username || target.password || target.port
          || target.hash || !hosts.includes(target.hostname)) {
          throw integrationError(400, "streaming_endpoint_invalid", "Unsupported provider endpoint.");
        }
        await assertCurrent();
        return this.fetchImpl(url, { ...init, redirect: "error",
          signal: init.signal
            ? AbortSignal.any([init.signal, lease.signal, AbortSignal.timeout(12_000)])
            : AbortSignal.any([lease.signal, AbortSignal.timeout(12_000)]) });
      });
      if (row.expiresAt instanceof Date && row.expiresAt.getTime() <= this.now() + 60_000) {
        row = await this._refreshStreamingConnection(userId, platform, row, boundedFetch, required);
      }
      try {
        await this._validateStreamingIdentity(platform, row, boundedFetch, required);
      } catch (error) {
        // A rejected access token may be refreshed before callback entry.
        // Never retry caller work, especially broadcast insertion.
        if (!providerStatusIs(error, 401) || !row.refreshToken) throw error;
        row = await this._refreshStreamingConnection(userId, platform, row, boundedFetch, required);
        await this._validateStreamingIdentity(platform, row, boundedFetch, required);
      }
      await assertCurrent();
      const result = await callback({ accessToken: row.accessToken,
        platformUserId: row.platformUserId, platformUserName: row.platformUserName,
        connectionRevision: row.connectionRevision, fetchImpl: boundedFetch,
        boundedFetch, assertCurrent });
      await assertCurrent();
      return result;
    }, authorization.consents.length === 0);
  }

  /** @param {string} userId @param {Platform} platform @param {Record<string,any>} row @param {typeof fetch} fetchImpl @param {readonly string[]} [required] */
  async _refreshStreamingConnection(userId, platform, row, fetchImpl, required = oauthDefault.STREAMING_SCOPES[platform]) {
    if (!row.refreshToken) {
      throw integrationError(403, "streaming_reconnect_required", "Reconnect stream controls to renew authorization.");
    }
    const refresh = platform === "twitch" ? this.oauth.refreshTwitchToken
      : platform === "kick" ? this.oauth.refreshKickToken : this.oauth.refreshYoutubeToken;
    const tokens = await refresh(this.config[platform], row.refreshToken, fetchImpl);
    let scopes = Array.isArray(tokens.scopes) && tokens.scopes.length ? tokens.scopes : row.scopes;
    if (platform === "kick") {
      const info = await this.oauth.getKickTokenInfo(tokens.accessToken, fetchImpl);
      if (info.clientId !== this.config.kick.clientId) {
        throw integrationError(403, "streaming_client_mismatch", "Reconnect Kick stream controls using the SC2Tools app.");
      }
      scopes = info.scopes;
    }
    if (required.some((scope) => !scopes.includes(scope))) {
      throw integrationError(403, "streaming_scopes_missing", "Stream control permission is missing. Reconnect this account.");
    }
    const stored = await this._vault().updateTokens(userId, platform,
      { ...tokens, scopes }, row.connectionRevision);
    if (!stored) {
      throw integrationError(409, "streaming_connection_changed", "The streaming connection changed during authorization.");
    }
    return { ...row, ...tokens, scopes };
  }

  /** @param {Platform} platform @param {Record<string,any>} row @param {typeof fetch} fetchImpl @param {readonly string[]} [required] */
  async _validateStreamingIdentity(platform, row, fetchImpl, required = oauthDefault.STREAMING_SCOPES[platform]) {
    /** @type {{userId:string}} */
    let identity;
    if (platform === "twitch") {
      const twitchIdentity = await this.oauth.validateTwitchUserToken(row.accessToken, fetchImpl);
      identity = twitchIdentity;
      if (twitchIdentity.clientId !== this.config.twitch.clientId
        || required.some((scope) => !twitchIdentity.scopes.includes(scope))) {
        throw integrationError(403, "streaming_client_mismatch", "Reconnect Twitch stream controls using the SC2Tools app.");
      }
    } else if (platform === "kick") {
      const info = await this.oauth.getKickTokenInfo(row.accessToken, fetchImpl);
      if (info.clientId !== this.config.kick.clientId
        || required.some((scope) => !info.scopes.includes(scope))) {
        throw integrationError(403, "streaming_client_mismatch", "Reconnect Kick stream controls using the SC2Tools app.");
      }
      identity = await this.oauth.getKickCurrentUser(row.accessToken, fetchImpl);
    } else {
      identity = await this.oauth.getYoutubeCurrentChannel(row.accessToken, fetchImpl);
    }
    if (String(identity.userId || "") !== row.platformUserId) {
      throw integrationError(409, "streaming_identity_mismatch", "The streaming authorization belongs to a different account. Reconnect.");
    }
  }

  /**
   * Return only the opaque cache revision, never decrypted credentials.
   * @param {string} userId
   */
  async getYoutubeConnectionRevision(userId) {
    if (!userId || !this.isConfigured("youtube")) return "";
    return this._vault().getConnectionRevision(userId, "youtube");
  }

  /**
   * Resolve recent livestream archives for this user's authenticated YouTube
   * channel without exposing the decrypted OAuth token to routes or callers.
   * The connection lock serializes local refreshes, while revision checks
   * discard work from a grant replaced on another API instance. One handoff
   * retry lets a concurrent reconnect supply the current grant instead.
   *
   * @param {string} userId
   * @param {{
   *   expectedHandle?:string,
   *   expectedChannelId?:string,
   *   expectedRevision?:string,
   * }} [opts]
   * @returns {Promise<null|{
   *   channelId:string,
   *   customUrl:string,
   *   handleLookupAttempted:boolean,
   *   handleChannelId:string,
   *   vods:Array<{
   *     platform:'youtube',videoId:string,startMs:number,endMs:number,
   *     orientation:'horizontal'|'portrait'|'unknown',ongoing:boolean,
   *   }>,
   *   uploadsScanned:number,
   *   pagesFetched:number,
   *   videoBatches:number,
   * }>}
   */
  async resolveYoutubeGameVods(userId, opts = {}) {
    const expectedHandle = typeof opts.expectedHandle === "string"
      && /^@[A-Za-z0-9._-]{2,60}$/.test(opts.expectedHandle)
      ? opts.expectedHandle.toLowerCase()
      : "";
    return this._withYoutubeReadGrant(userId, opts,
      (accessToken, requestFetch, nowMs) => this.oauth.listYoutubeGameVods(
        accessToken, requestFetch, {
          nowMs,
          ...(expectedHandle ? { expectedHandle } : {}),
          ...(typeof opts.expectedChannelId === "string"
            ? { expectedChannelId: opts.expectedChannelId } : {}),
        },
      ),
      (result, row) => {
        const sanitized = sanitizeYoutubeGameVodsResult(result);
        if (sanitized.channelId !== String(row.platformUserId || "")) {
          const error = new Error("The YouTube bearer identity no longer matches its connection");
          Object.assign(error, { code: "youtube_connection_identity_mismatch", status: 409 });
          throw error;
        }
        return sanitized;
      });
  }

  /**
   * Resolve only public timing metadata using this caller's existing grant.
   * These broadcasts may belong to other channels; no owned/private archive
   * data or credential fields are allowed to cross this service boundary.
   * @param {string} userId
   * @param {string[]} videoIds
   * @param {{signal?:AbortSignal}} [opts]
   */
  async resolvePublicYoutubeBroadcasts(userId, videoIds, opts = {}) {
    const ids = oauthDefault.normalizePublicYoutubeVideoIds(videoIds);
    if (!ids.length) return [];
    return this._withYoutubeReadGrant(userId, opts,
      (accessToken, requestFetch, nowMs) => this.oauth.listPublicYoutubeBroadcasts(
        accessToken, requestFetch, { videoIds: ids, nowMs },
      ),
      (result) => sanitizePublicYoutubeBroadcastsResult(result, ids, this.now()));
  }

  /**
   * Shared read-only grant lifecycle for owned archives and public metadata.
   * @template T
   * @param {string} userId
   * @param {{expectedRevision?:string,signal?:AbortSignal}} opts
   * @param {(accessToken:string,fetchImpl:typeof fetch,nowMs:number)=>Promise<unknown>} read
   * @param {(result:unknown,row:Record<string,any>)=>T} sanitize
   * @returns {Promise<T|null>}
   */
  async _withYoutubeReadGrant(userId, opts, read, sanitize) {
    if (!userId || !this.isConfigured("youtube") || opts.signal?.aborted) return null;
    return this._withConnectionLock(userId, "youtube", async () => {
      // A caller may time out while this task waits behind another lookup.
      // An abandoned queued task must not acquire/use its OAuth grant later.
      if (opts.signal?.aborted) return null;
      const vault = this._vault();
      // The lock intentionally covers provider I/O: a local reconnect or
      // disconnect must not overtake a refresh and let old-account results
      // escape. Bound the complete provider phase so that serialization can
      // delay another connection mutation by at most twenty seconds.
      const timeoutSignal = AbortSignal.timeout(
        YOUTUBE_GAME_VODS_RESOLVE_TIMEOUT_MS,
      );
      const deadlineSignal = opts.signal
        ? AbortSignal.any([opts.signal, timeoutSignal]) : timeoutSignal;
      /** @type {typeof fetch} */
      const requestFetch = (url, init = {}) => this.fetchImpl(url, {
        ...init,
        signal: init.signal
          ? AbortSignal.any([init.signal, deadlineSignal])
          : deadlineSignal,
      });
      let row = await vault.getConnection(userId, "youtube");
      for (let handoff = 0; row && handoff < 2; handoff += 1) {
        if (opts.signal?.aborted) return null;
        const revision = row.connectionRevision;
        if (
          Object.prototype.hasOwnProperty.call(opts, "expectedRevision")
          && revision !== String(opts.expectedRevision || "")
        ) {
          return null;
        }
        assertYoutubeReadScope(
          row.scopes,
          this.oauth.YOUTUBE_SCOPES || oauthDefault.YOUTUBE_SCOPES,
        );
        let accessToken = row.accessToken;
        let refreshed = false;
        if (
          row.expiresAt instanceof Date
          && row.expiresAt.getTime() <= this.now() + 60_000
        ) {
          let replacement;
          try {
            replacement = await this._refreshYoutubeConnection(
              userId,
              row,
              requestFetch,
            );
          } catch (err) {
            const current = await vault.getConnection(userId, "youtube");
            if (current?.connectionRevision !== revision) {
              row = current;
              continue;
            }
            throw err;
          }
          if (!replacement) {
            row = await vault.getConnection(userId, "youtube");
            continue;
          }
          accessToken = replacement.accessToken;
          refreshed = true;
        }

        let result;
        const readAtMs = this.now();
        if (opts.signal?.aborted) return null;
        try {
          result = await read(
            accessToken,
            requestFetch,
            readAtMs,
          );
        } catch (err) {
          if (opts.signal?.aborted) throw err;
          const current = await vault.getConnection(userId, "youtube");
          if (current?.connectionRevision !== revision) {
            row = current;
            continue;
          }
          if (!refreshed && row.refreshToken && providerStatusIs(err, 401)) {
            let replacement;
            try {
              replacement = await this._refreshYoutubeConnection(
                userId,
                row,
                requestFetch,
              );
            } catch (refreshErr) {
              const afterRefresh = await vault.getConnection(userId, "youtube");
              if (afterRefresh?.connectionRevision !== revision) {
                row = afterRefresh;
                continue;
              }
              throw refreshErr;
            }
            if (!replacement) {
              row = await vault.getConnection(userId, "youtube");
              continue;
            }
            if (opts.signal?.aborted) return null;
            try {
              result = await read(
                replacement.accessToken,
                requestFetch,
                readAtMs,
              );
            } catch (retryErr) {
              const afterRetry = await vault.getConnection(userId, "youtube");
              if (afterRetry?.connectionRevision !== revision) {
                row = afterRetry;
                continue;
              }
              throw retryErr;
            }
          } else {
            throw err;
          }
        }
        if (opts.signal?.aborted) return null;
        if (await vault.isConnectionCurrent(userId, "youtube", revision)) {
          return sanitize(result, row);
        }
        const current = await vault.getConnection(userId, "youtube");
        row = current?.connectionRevision !== revision ? current : null;
      }
      return null;
    });
  }

  /**
   * Refresh one exact YouTube connection revision. A false return means a
   * different grant won the cross-process compare-and-swap; callers must
   * discard the returned provider token and reload the connection.
   *
   * @param {string} userId
   * @param {Record<string,any>} row
   * @param {typeof fetch} [fetchImpl]
   * @returns {Promise<null|{accessToken:string}>}
   */
  async _refreshYoutubeConnection(userId, row, fetchImpl = this.fetchImpl) {
    if (!row?.refreshToken) {
      throw new Error("YouTube authorization expired; reconnect YouTube");
    }
    const refreshed = await this.oauth.refreshYoutubeToken(
      this.config.youtube,
      row.refreshToken,
      fetchImpl,
    );
    if (Array.isArray(refreshed.scopes) && refreshed.scopes.length > 0) {
      assertYoutubeReadScope(refreshed.scopes,
        this.oauth.YOUTUBE_SCOPES || oauthDefault.YOUTUBE_SCOPES);
    }
    const updated = await this._vault().updateTokens(
      userId,
      "youtube",
      refreshed,
      row.connectionRevision,
    );
    return updated ? { accessToken: refreshed.accessToken } : null;
  }

  /** @param {string} userId @param {Platform} platform @param {{purpose?:'alerts'|'streaming'|'predictions'|'chat'|'rewards'|'raids'|'clips'|'ads'}} [options] */
  async begin(userId, platform, options = {}) {
    this._requireConfigured(platform);
    const vault = this._vault();
    if (!userId) throw integrationError(401, "auth_required", "Sign in first");
    const purpose = options.purpose || "alerts";
    if (platform === "kick" && purpose === "rewards" && !kickRewardsEnabled()) throw integrationError(503, "kick_rewards_disabled", "Kick reward actions are unavailable.");
    const existing = (await vault.statuses(userId)).find(row => row.platform === platform);
    // Preserve only previously completed, explicit write purposes.
    const existingScopes = (existing?.scopes || []).filter(scope =>
      Object.entries(TWITCH_PURPOSE_SCOPE).every(([purpose, extra]) => scope !== extra || Reflect.get(existing || {}, TWITCH_PURPOSE_CONSENT[purpose]) === true)
      && (!KICK_REWARD_SCOPES.includes(scope) || existing?.rewardsConsent === true && kickRewardsEnabled())
      && (!["channel:manage:broadcast", "channel:write"].includes(scope) || existing?.streamingConsent === true)
      && (!["user:write:chat", "chat:write"].includes(scope) || existing?.chatConsent === true)
      && (scope !== "https://www.googleapis.com/auth/youtube.force-ssl" || existing?.streamingConsent === true || existing?.chatConsent === true));
    const requiredScopes = oauthDefault.scopesForPurpose(platform, purpose, existingScopes);
    if (["streaming", "predictions", "chat", "rewards", "raids", "clips", "ads"].includes(purpose) && !vault.supportsStreamingLeases()) {
      throw integrationError(503, "streaming_coordination_unavailable", "Stream control is unavailable until server coordination is ready.");
    }
    const provider = this.config[platform];
    let verifier = null;
    let challenge = null;
    if (platform === "kick") {
      const pair = this.oauth.createPkcePair();
      verifier = pair.verifier;
      challenge = pair.challenge;
    }
    const state = await vault.createOauthState({
      userId,
      platform,
      redirectUri: provider.redirectUri,
      codeVerifier: verifier,
      purpose,
      requiredScopes,
    });
    let authorizeUrl;
    if (platform === "twitch") {
      authorizeUrl = this.oauth.buildTwitchAuthorizeUrl(provider, state, purpose, existingScopes);
    } else if (platform === "kick") {
      authorizeUrl = this.oauth.buildKickAuthorizeUrl(provider, state, challenge || "", purpose, existingScopes);
    } else {
      authorizeUrl = this.oauth.buildYoutubeAuthorizeUrl(provider, state, purpose, existingScopes);
    }
    return { platform, authorizeUrl };
  }

  /**
   * Consume a provider-denied OAuth state without installing a connection.
   * ``consumeOauthState`` includes the provider in its atomic delete filter,
   * so an error callback for one platform cannot invalidate another
   * platform's pending authorization.
   * @param {Platform} platform
   * @param {unknown} value
   */
  async abandonOauth(platform, value) {
    this._requireConfigured(platform);
    const state = String(value || "");
    if (!state || state.length > 256) return false;
    return Boolean(await this._vault().consumeOauthState(state, platform));
  }

  /** @param {Platform} platform @param {{code?:unknown,state?:unknown}} input */
  async complete(platform, input) {
    this._requireConfigured(platform);
    const vault = this._vault();
    const code = String(input?.code || "");
    const state = String(input?.state || "");
    if (!code || code.length > 2_048 || !state || state.length > 256) {
      throw integrationError(400, "oauth_callback_invalid", "The authorization response was incomplete");
    }
    const pending = await vault.consumeOauthState(state, platform);
    if (!pending) {
      throw integrationError(400, "oauth_state_invalid", "This connection link expired or was already used");
    }
    if (platform === "kick" && pending.purpose === "rewards" && !kickRewardsEnabled()) throw integrationError(503, "kick_rewards_disabled", "Kick reward actions are unavailable.");
    const provider = this.config[platform];
    let token;
    /** @type {{userId:string,userName?:string,clientId?:string}} */
    let identity;
    if (platform === "twitch") {
      token = await this.oauth.exchangeTwitchCode(provider, code, this.fetchImpl);
      const twitchIdentity = await this.oauth.validateTwitchUserToken(token.accessToken, this.fetchImpl);
      identity = twitchIdentity;
      token.scopes = twitchIdentity.scopes;
    } else if (platform === "kick") {
      if (!pending.codeVerifier) {
        throw integrationError(400, "oauth_verifier_missing", "The Kick connection expired; try again");
      }
      token = await this.oauth.exchangeKickCode(
        provider,
        code,
        pending.codeVerifier,
        this.fetchImpl,
      );
      identity = await this.oauth.getKickCurrentUser(token.accessToken, this.fetchImpl);
      if (!token.scopes.length && pending.purpose === "alerts") token.scopes = [...this.oauth.KICK_SCOPES];
    } else {
      token = await this.oauth.exchangeYoutubeCode(provider, code, this.fetchImpl);
      identity = await this.oauth.getYoutubeCurrentChannel(token.accessToken, this.fetchImpl);
      if (!token.scopes.length && pending.purpose === "alerts") token.scopes = [...this.oauth.YOUTUBE_SCOPES];
    }

    if (["streaming", "predictions", "chat", "rewards", "raids", "clips", "ads"].includes(pending.purpose)) {
      const required = oauthDefault.scopesForPurpose(platform, pending.purpose);
      if (platform === "kick") {
        // Verify the active user grant and actual scopes even when the token
        // exchange does not report scopes. Introspection is authoritative.
        // Never substitute the requested scopes for permission evidence.
        const info = await this.oauth.getKickTokenInfo(token.accessToken, this.fetchImpl);
        if (info.clientId !== provider.clientId) {
          throw integrationError(403, "streaming_client_mismatch", "The authorization does not belong to the SC2Tools app.");
        }
        token.scopes = info.scopes;
      }
      if (!Array.isArray(pending.requiredScopes)
        || required.some((scope) => !pending.requiredScopes.includes(scope))
        || pending.requiredScopes.some((scope) => !token.scopes.includes(scope))) {
        throw integrationError(403, "streaming_scopes_missing", "Stream control permissions were not granted. Connect stream controls again.");
      }
      if (platform === "twitch" && identity.clientId !== provider.clientId) {
        throw integrationError(403, "streaming_client_mismatch", "The authorization does not belong to the SC2Tools app.");
      }
    }

    await this._withConnectionLock(pending.userId, platform, () =>
      this._installConnection({
        userId: pending.userId,
        platform,
        provider,
        token,
        identity,
        purpose: pending.purpose,
      }));
    return { userId: pending.userId, platform };
  }

  /**
   * Install one completed OAuth grant while holding the per-user/provider
   * lock. A different previously connected provider identity is revoked before
   * its encrypted row is replaced, so switching accounts cannot orphan a live
   * grant that SC2 Tools can no longer disconnect.
   * @param {{
   *   userId:string,
   *   platform:Platform,
   *   provider:{clientId:string,clientSecret:string,redirectUri:string,callbackUrl?:string,webhookSecret?:string},
   *   token:{accessToken:string,refreshToken?:string|null,expiresAt?:Date|null,scopes?:string[]},
   *   identity:{userId:string,userName?:string},
   *   purpose?:'alerts'|'streaming'|'predictions'|'chat'|'rewards'|'raids'|'clips'|'ads',
   * }} input
   */
  async _installConnection(input) {
    const vault = this._vault();
    const previous = await vault.getConnection(input.userId, input.platform);
    const sameIdentity = previous?.platformUserId === String(input.identity.userId);
    const grantedScopes = input.token.scopes || [];
    const streamingConsent = input.purpose === "streaming" || sameIdentity
      && previous?.metadata?.streamingConsent === true
      && oauthDefault.STREAMING_SCOPES[input.platform].every(scope => grantedScopes.includes(scope));
    const purposeConsents = Object.fromEntries(Object.entries(TWITCH_PURPOSE_CONSENT).map(([purpose, key]) => [key, (
      input.platform === "twitch" && grantedScopes.includes(TWITCH_PURPOSE_SCOPE[purpose])
      || input.platform === "kick" && purpose === "rewards" && KICK_REWARD_SCOPES.every(scope => grantedScopes.includes(scope)))
      && (input.purpose === purpose || sameIdentity && previous?.metadata?.[key] === true)]));
    const chatConsent = input.purpose === "chat" || sameIdentity
      && previous?.metadata?.chatConsent === true
      && oauthDefault.CHAT_SCOPES[input.platform].every(scope => grantedScopes.includes(scope));
    const changedIdentity = previous
      && previous.platformUserId !== String(input.identity.userId);
    const replacedRevocableToken = previous
      && input.platform !== "youtube"
      && previous.accessToken !== input.token.accessToken;
    // Twitch and Kick revoke individual tokens, so also retire a replaced
    // same-account token. Google revocation is grant-wide and would invalidate
    // the just-issued same-account token, so only revoke it on account switch.
    if (previous && (changedIdentity || replacedRevocableToken)) {
      try {
        await this._revokeConnection(input.platform, previous);
      } catch (err) {
        this._log(
          "warn",
          { platform: input.platform, err: safeMessage(err) },
          "previous official platform grant revocation failed during account switch",
        );
      }
    }

    await vault.saveConnection(input.userId, input.platform, {
      ...input.token,
      platformUserId: input.identity.userId,
      platformUserName: input.identity.userName,
      metadata: input.platform === "youtube"
        ? { youtubeInitialized: false, youtubeSeenIds: [], lastError: null,
          streamingConsent, chatConsent }
        : {
          subscriptionsReady: false,
          lastError: null,
          streamingConsent,
          ...purposeConsents,
          chatConsent,
          ...(input.platform === "twitch"
            ? { lastTokenValidatedAt: new Date(this.now()) }
            : {}),
        },
    });
    const installed = await vault.getConnection(input.userId, input.platform);
    if (!installed) throw new Error("The platform connection could not be stored");
    const revision = installed.connectionRevision;
    if (input.platform === "twitch") {
      this.twitchValidatedRevisions.add(revision);
    }

    try {
      if (input.platform === "twitch") {
        assertTwitchRequiredScopes(input.token.scopes, this.oauth.TWITCH_SCOPES);
        const appAccessToken = await this.oauth.getTwitchAppToken(
          input.provider,
          this.fetchImpl,
        );
        await this.oauth.reconcileTwitchEventSubscriptions({
          broadcasterUserId: input.identity.userId,
          appAccessToken,
          clientId: input.provider.clientId,
          callbackUrl: String(input.provider.callbackUrl || ""),
          webhookSecret: String(input.provider.webhookSecret || ""),
          fetchImpl: this.fetchImpl,
        });
        await vault.updateMetadata(input.userId, input.platform, {
          subscriptionsReady: true,
          lastError: null,
          lastSyncedAt: new Date(this.now()),
        }, revision);
      } else if (input.platform === "kick") {
        await this.oauth.subscribeKickEvents(installed.accessToken, this.fetchImpl);
        await vault.updateMetadata(input.userId, input.platform, {
          subscriptionsReady: true,
          lastError: null,
          lastSyncedAt: new Date(this.now()),
        }, revision);
      } else {
        // Seed the public-subscriber cursor immediately. Historical public
        // subscribers must not all fire as fresh alerts after first connect.
        await this._pollYoutubeConnection({ ...installed, userId: input.userId });
      }
    } catch (err) {
      const message = safeMessage(err);
      const stillCurrent = await vault.updateMetadata(input.userId, input.platform, {
        subscriptionsReady: false,
        lastError: message,
      }, revision);
      // A separate instance may have installed a newer connection while this
      // provider call was in flight. Never report or write the old result over
      // that newer grant.
      if (!stillCurrent) return;
      throw integrationError(
        Number(/** @type {any} */ (err)?.status) || 502,
        String(/** @type {any} */ (err)?.code || `${input.platform}_setup_failed`),
        `The ${platformLabel(input.platform)} account connected, but notification setup did not finish. Reconnect to retry.`,
      );
    }
  }

  /** @param {string} userId @param {Platform} platform */
  async disconnect(userId, platform) {
    this._requireConfigured(platform);
    return this._withConnectionLock(userId, platform, async () => {
      const vault = this._vault();
      const connection = await vault.getConnection(userId, platform);
      if (connection) {
        try {
          await this._revokeConnection(platform, connection);
        } catch (err) {
          // Local disconnect must still succeed when a provider is unavailable
          // or the token was already revoked outside SC2 Tools.
          this._log(
            "warn",
            { platform, err: safeMessage(err) },
            "official platform token revocation failed",
          );
        }
      }
      if (platform === "twitch" && connection?.connectionRevision) {
        this.twitchValidatedRevisions.delete(connection.connectionRevision);
      }
      return vault.disconnect(userId, platform, connection?.connectionRevision || "");
    });
  }

  /** @param {Record<string,unknown>} headers @param {Buffer|string} rawBody
   * @param {import('./twitchRewards').TwitchRewardsService|null} [rewards] */
  async handleTwitchWebhook(headers, rawBody, rewards) {
    this._requireConfigured("twitch");
    const vault = this._vault();
    const verified = this.webhooks.verifyTwitchWebhook({
      headers,
      rawBody,
      secret: this.config.twitch.webhookSecret,
      nowMs: this.now(),
    });
    const payload = this.webhooks.parseWebhookJson(rawBody);
    if (verified.messageType === "webhook_callback_verification") {
      const challenge = String(payload.challenge || "");
      if (!challenge || challenge.length > 1_024) {
        throw integrationError(400, "twitch_challenge_invalid", "Invalid Twitch challenge");
      }
      return { status: 200, body: challenge, contentType: "text/plain" };
    }
    const platformUserId = twitchBroadcasterId(payload);
    const userId = await vault.findOwnerByPlatformIdentity("twitch", platformUserId);
    if (verified.messageType === "revocation") {
      if (userId) {
        await vault.updateMetadata(userId, "twitch", {
          subscriptionsReady: false,
          lastError: `Twitch stopped notifications: ${String(payload.subscription?.status || "revoked").slice(0, 120)}`,
        });
      }
      await vault.claimWebhookReceipt("twitch", verified.messageId);
      return { status: 204 };
    }
    let rewardAdmitted = false;
    if (userId) {
      const redemption = rewards ? signedRedemption(payload, verified, platformUserId, this.now()) : null;
      if (rewards && redemption) rewardAdmitted = await rewards.accept(userId, redemption);
      const event = this.webhooks.normalizeTwitchEvent(
        verified.subscriptionType || payload.subscription?.type,
        payload,
        verified.messageId,
      );
      if (event) await this.events.publish(userId, event);
    }
    // Claim after the durable event insert. A database failure before this
    // point remains retryable; concurrent retries are still suppressed by the
    // platformEvents unique index before any socket fan-out.
    await vault.claimWebhookReceipt("twitch", verified.messageId);
    return rewardAdmitted ? { status: 204, rewardAdmitted: true } : { status: 204 };
  }

  /** @param {Record<string,unknown>} headers @param {Buffer|string} rawBody @param {import('./twitchRewards').TwitchRewardsService|null} [rewards] */
  async handleKickWebhook(headers, rawBody, rewards) {
    this._requireConfigured("kick");
    return dispatchKickWebhook({ headers, rawBody, rewards, vault: this._vault(), webhooks: this.webhooks,
      events: this.events, publicKey: this.kickPublicKey, nowMs: this.now(), broadcasterId: kickBroadcasterId });
  }

  /** Activity only schedules a read of the saved account. Never accept
   * channel identity or subscriber data from a Browser Source.
   * @param {string} userId */
  noteYoutubeChatActive(userId) {
    if (!userId || !this.isConfigured("youtube")) return;
    const active = this.youtubeLiveChats.get(userId);
    if (active) active.lastChatMs = this.now();
    else if (this.youtubeLiveChats.size < 500) {
      this.youtubeLiveChats.set(userId, { lastChatMs: this.now(), nextPollMs: 0 });
    }
  }

  start() {
    if (this.isConfigured("youtube") && !this.youtubeTimer) {
      const interval = Math.max(60_000, Number(this.config.youtubePollIntervalMs) || 300_000);
      let nextBackgroundMs = 0;
      const tick = () => {
        if (this.youtubePoll) return;
        const liveOnly = this.now() < nextBackgroundMs;
        if (liveOnly && !this.youtubeLiveChats.size) return;
        if (!liveOnly) nextBackgroundMs = this.now() + interval;
        void this.pollYoutubeOnce(liveOnly).catch((err) => {
          this._log("warn", { err: safeMessage(err) }, "YouTube subscriber poll failed");
        });
      };
      // Notice chat startup promptly without polling idle accounts faster.
      this.youtubeTimer = setInterval(tick, 5_000);
      this.youtubeTimer.unref?.();
      tick();
    }
    if ((this.isConfigured("twitch") || this.isConfigured("kick")) && !this.healthTimer) {
      // The subscription repair interval is configurable, but Twitch's token
      // policy still requires validation no less frequently than hourly.
      const interval = Math.min(
        TWITCH_TOKEN_VALIDATION_INTERVAL_MS,
        Math.max(
          60_000,
          Number(this.config.providerHealthIntervalMs) || 5 * 60 * 1000,
        ),
      );
      const tick = () => void this.reconcileProviderHealthOnce().catch((err) => {
        this._log("warn", { err: safeMessage(err) }, "platform subscription health check failed");
      });
      this.healthTimer = setInterval(tick, interval);
      this.healthTimer.unref?.();
      tick();
    }
  }

  async stop() {
    if (this.youtubeTimer) clearInterval(this.youtubeTimer);
    this.youtubeTimer = null;
    this.youtubeLiveChats.clear();
    if (this.healthTimer) clearInterval(this.healthTimer);
    this.healthTimer = null;
    this.youtubePollAbort?.abort();
    this.healthPollAbort?.abort();
    if (this.youtubePoll) await this.youtubePoll.catch(() => {});
    if (this.healthPoll) await this.healthPoll.catch(() => {});
  }

  async pollYoutubeOnce(liveOnly = false) {
    if (!this.isConfigured("youtube")) return { checked: 0 };
    if (this.youtubePoll) return this.youtubePoll;
    const controller = new AbortController();
    this.youtubePollAbort = controller;
    /** @type {typeof fetch} */
    const pollFetch = (url, init = {}) => this.fetchImpl(url, {
      ...init,
      signal: AbortSignal.any([
        ...((init.signal ? [init.signal] : [])),
        controller.signal,
      ]),
    });
    this.youtubePoll = this._pollYoutubeAll(pollFetch, controller.signal, liveOnly);
    try {
      return await this.youtubePoll;
    } finally {
      this.youtubePoll = null;
      if (this.youtubePollAbort === controller) this.youtubePollAbort = null;
    }
  }

  /** @param {typeof fetch} [fetchImpl] @param {AbortSignal|null} [signal] @param {boolean} [liveOnly] */
  async _pollYoutubeAll(fetchImpl = this.fetchImpl, signal = null, liveOnly = false) {
    const vault = this._vault();
    const now = this.now();
    for (const [userId, chat] of this.youtubeLiveChats) {
      if (now - chat.lastChatMs > YOUTUBE_CHAT_IDLE_MS) this.youtubeLiveChats.delete(userId);
    }
    const rows = liveOnly
      ? Array.from(this.youtubeLiveChats.keys(), userId => ({ userId, connectionRevision: "" }))
      : await vault.listConnections("youtube");
    let checked = 0;
    for (const row of rows) {
      if (signal?.aborted) break;
      const active = this.youtubeLiveChats.get(row.userId);
      if (active && now < active.nextPollMs) continue;
      if (active) active.nextPollMs = now + YOUTUBE_LIVE_POLL_MS;
      checked += 1;
      let revision = row.connectionRevision;
      try {
        await this._withConnectionLock(row.userId, "youtube", async () => {
          const current = await vault.getConnection(row.userId, "youtube");
          if (!current || (revision && current.connectionRevision !== revision)) return;
          revision = current.connectionRevision;
          await this._pollYoutubeConnection({ ...current, userId: row.userId }, fetchImpl, !!active);
        }, vault.supportsStreamingLeases());
      } catch (err) {
        if (signal?.aborted) break;
        // A simultaneous stream-control operation or another polling replica
        // owns this account temporarily. Its notification grant is still good.
        if (err instanceof PlatformIntegrationError && err.code === "streaming_account_busy") continue;
        if (active && providerStatusIs(err, 403, 429)) {
          active.nextPollMs = this.now() + Math.max(60_000, Number(this.config.youtubePollIntervalMs) || 300_000);
        }
        if (revision) await vault.updateMetadata(row.userId, "youtube", {
          lastError: safeMessage(err),
        }, revision);
        this._log("warn", { platform: "youtube", err: safeMessage(err) }, "YouTube connection poll failed");
      }
    }
    return { checked };
  }

  /** Retry an unexpectedly expired grant once, before any event is published.
   * @param {Record<string, any>} row @param {typeof fetch} fetchImpl */
  async _readYoutubeSubscribers(row, fetchImpl) {
    let accessToken = row.accessToken;
    const expiring = row.expiresAt instanceof Date && row.expiresAt.getTime() <= this.now() + 60_000;
    if (expiring) {
      const refreshed = await this._refreshYoutubeConnection(row.userId, row, fetchImpl);
      if (!refreshed) return;
      accessToken = refreshed.accessToken;
    }
    let subscribers;
    try {
      subscribers = await this.oauth.listYoutubeRecentSubscribers(accessToken, fetchImpl);
    } catch (err) {
      if (expiring || !providerStatusIs(err, 401) || !row.refreshToken) throw err;
      const refreshed = await this._refreshYoutubeConnection(row.userId, row, fetchImpl);
      if (!refreshed) return;
      accessToken = refreshed.accessToken;
      subscribers = await this.oauth.listYoutubeRecentSubscribers(accessToken, fetchImpl);
    }
    return { accessToken, subscribers };
  }

  /** @param {Record<string, any>} row @param {typeof fetch} [fetchImpl] @param {boolean} [live] */
  async _pollYoutubeConnection(row, fetchImpl = this.fetchImpl, live = false) {
    if (!row?.userId || !row?.accessToken || !row?.connectionRevision) return;
    const vault = this._vault();
    const revision = row.connectionRevision;
    const metadata = row.metadata && typeof row.metadata === "object" ? row.metadata : {};
    // Concurrent API instances can see the same user's portrait/landscape
    // traffic. Recheck the persisted clock inside the connection lock.
    const startedMs = this.now();
    const elapsed = startedMs - metadata.youtubeLivePollAtMs;
    if (elapsed >= 0 && elapsed < YOUTUBE_LIVE_POLL_MS - 2_000) return;
    const result = await this._readYoutubeSubscribers(row, fetchImpl);
    if (!result || !await vault.isConnectionCurrent(row.userId, "youtube", revision)) return;
    const { accessToken, subscribers } = result;
    const initialized = metadata.youtubeInitialized === true;
    const items = new Map();
    for (const item of subscribers) {
      const channelId = item?.snippet?.resourceId?.channelId;
      if (channelId && channelId !== row.platformUserId) continue;
      const event = this.webhooks.normalizeYoutubeSubscriber(item);
      if (event) items.set(String(item.id), event);
    }
    const seen = new Set(
      Array.isArray(metadata.youtubeSeenIds)
        ? metadata.youtubeSeenIds.map(String)
        : [],
    );
    const cursor = Number(metadata.youtubeCursorAtMs) || 0;
    const normalized = !initialized ? [] : [...items]
      .filter(([id]) => !seen.has(id))
      .map(([, event]) => event)
      .sort((a, b) => a.atMs - b.atMs);
    for (const event of normalized) {
      if (!await vault.isConnectionCurrent(row.userId, "youtube", revision)) return;
      await this.events.publish(row.userId, event);
    }
    const now = this.now();
    let liveMetadata = {};
    if (live && now >= (metadata.youtubeCountRetryAtMs ?? 0)) {
      const { count, retryAt } = await this._youtubeCount(accessToken, row.platformUserId, fetchImpl);
      if (!await vault.isConnectionCurrent(row.userId, "youtube", revision)) return;
      const gain = reconcileSubscriberGain(initialized ? metadata.youtubeCountSample : null,
        count, normalized.length, now);
      if (gain.event) await this.events.publish(row.userId, gain.event);
      liveMetadata = { youtubeCountSample: gain.sample, youtubeCountRetryAtMs: retryAt };
    }
    await vault.updateMetadata(row.userId, "youtube", {
      ...liveMetadata,
      ...(live ? { youtubeLivePollAtMs: startedMs } : {}),
      youtubeInitialized: true,
      youtubeSeenIds: Array.from(new Set([...items.keys(), ...seen])).slice(0, 200),
      youtubeCursorAtMs: Math.max(cursor, now),
      lastSyncedAt: new Date(now),
      lastError: null,
    }, revision);
  }

  /** An unavailable total must not disable named alerts or lose their cursor.
   * @param {string} accessToken @param {string} channelId @param {typeof fetch} fetchImpl */
  async _youtubeCount(accessToken, channelId, fetchImpl) {
    const cooldown = this.now() + 15 * 60_000;
    try {
      const count = await this.oauth.getYoutubeSubscriberCount(accessToken, channelId, fetchImpl);
      // Rounded or hidden totals are unlikely to become exact next poll.
      return { count, retryAt: count === null ? cooldown : 0 };
    } catch (err) {
      this._log("warn", { err: safeMessage(err) }, "YouTube subscriber count unavailable");
      return { count: undefined, retryAt: providerStatusIs(err, 403, 429) ? cooldown : 0 };
    }
  }

  /** Reconcile provider-managed webhook subscriptions and expiring Kick grants. */
  async reconcileProviderHealthOnce() {
    if (!this.isConfigured("twitch") && !this.isConfigured("kick")) {
      return { checked: 0 };
    }
    if (this.healthPoll) return this.healthPoll;
    const controller = new AbortController();
    this.healthPollAbort = controller;
    /** @type {typeof fetch} */
    const healthFetch = (url, init = {}) => this.fetchImpl(url, {
      ...init,
      signal: AbortSignal.any([
        ...((init.signal ? [init.signal] : [])),
        controller.signal,
      ]),
    });
    this.healthPoll = this._reconcileProviderHealthAll(
      healthFetch,
      controller.signal,
    );
    try {
      return await this.healthPoll;
    } finally {
      this.healthPoll = null;
      if (this.healthPollAbort === controller) this.healthPollAbort = null;
    }
  }

  /** @param {typeof fetch} fetchImpl @param {AbortSignal|null} signal */
  async _reconcileProviderHealthAll(fetchImpl, signal = null) {
    const vault = this._vault();
    let checked = 0;

    if (this.isConfigured("twitch") && !signal?.aborted) {
      const rows = await vault.listConnections("twitch");
      let appAccessToken = "";
      let appTokenError = null;
      if (rows.length > 0) {
        try {
          appAccessToken = await this.oauth.getTwitchAppToken(
            this.config.twitch,
            fetchImpl,
          );
        } catch (err) {
          appTokenError = err;
        }
      }
      for (const row of rows) {
        if (signal?.aborted) break;
        checked += 1;
        try {
          await this._withConnectionLock(row.userId, "twitch", async () => {
            const current = await vault.getConnection(row.userId, "twitch");
            if (!current || current.connectionRevision !== row.connectionRevision) return;
            const authorized = await this._ensureTwitchUserAuthorization(
              { ...current, userId: row.userId },
              fetchImpl,
            );
            if (!authorized) return;
            if (appTokenError) throw appTokenError;
            await this.oauth.reconcileTwitchEventSubscriptions({
              broadcasterUserId: authorized.platformUserId,
              appAccessToken,
              clientId: this.config.twitch.clientId,
              callbackUrl: this.config.twitch.callbackUrl,
              webhookSecret: this.config.twitch.webhookSecret,
              fetchImpl,
            });
            await vault.updateMetadata(row.userId, "twitch", {
              subscriptionsReady: true,
              lastError: null,
              lastSyncedAt: new Date(this.now()),
            }, row.connectionRevision);
          });
        } catch (err) {
          if (signal?.aborted) break;
          if (/** @type {any} */ (err)?.discardConnection === true) {
            this.twitchValidatedRevisions.delete(row.connectionRevision);
            await vault.disconnect(row.userId, "twitch", row.connectionRevision);
            this._log(
              "warn",
              { platform: "twitch", err: safeMessage(err) },
              "Twitch authorization became invalid and was disconnected",
            );
            continue;
          }
          await vault.updateMetadata(row.userId, "twitch", {
            subscriptionsReady: false,
            lastError: safeMessage(err),
          }, row.connectionRevision);
          this._log("warn", { platform: "twitch", err: safeMessage(err) }, "Twitch subscription reconcile failed");
        }
      }
    }

    if (this.isConfigured("kick") && !signal?.aborted) {
      const rows = await vault.listConnections("kick");
      for (const row of rows) {
        if (signal?.aborted) break;
        checked += 1;
        try {
          await this._withConnectionLock(row.userId, "kick", async () => {
            const current = await vault.getConnection(row.userId, "kick");
            if (!current || current.connectionRevision !== row.connectionRevision) return;
            let accessToken = current.accessToken;
            if (current.expiresAt instanceof Date
              && current.expiresAt.getTime() <= this.now() + 60_000) {
              if (!current.refreshToken) {
                throw new Error("Kick authorization expired; reconnect Kick");
              }
              const hasWriteConsent = ["streamingConsent", "chatConsent", "rewardsConsent"].some(key => current.metadata?.[key] === true);
              const required = [...new Set([...oauthDefault.KICK_SCOPES,
                ...(current.metadata?.streamingConsent === true ? oauthDefault.STREAMING_SCOPES.kick : []),
                ...(current.metadata?.chatConsent === true ? oauthDefault.CHAT_SCOPES.kick : []),
                ...(current.metadata?.rewardsConsent === true && kickRewardsEnabled() ? KICK_REWARD_SCOPES : [])])];
              const refreshed = hasWriteConsent
                ? await this._refreshStreamingConnection(row.userId, "kick", current, fetchImpl, required)
                : await this.oauth.refreshKickToken(this.config.kick, current.refreshToken, fetchImpl);
              if (!hasWriteConsent) {
                const updated = await vault.updateTokens(
                  row.userId, "kick", refreshed, row.connectionRevision,
                );
                if (!updated) return;
              }
              accessToken = refreshed.accessToken;
            }
            await this.oauth.subscribeKickEvents(accessToken, fetchImpl);
            await vault.updateMetadata(row.userId, "kick", {
              subscriptionsReady: true,
              lastError: null,
              lastSyncedAt: new Date(this.now()),
            }, row.connectionRevision);
          });
        } catch (err) {
          if (signal?.aborted) break;
          await vault.updateMetadata(row.userId, "kick", {
            subscriptionsReady: false,
            lastError: safeMessage(err),
          }, row.connectionRevision);
          this._log("warn", { platform: "kick", err: safeMessage(err) }, "Kick subscription reconcile failed");
        }
      }
    }
    return { checked };
  }

  /**
   * Validate one stored Twitch user token at startup/hourly. A 401 receives
   * one reactive refresh; definitive invalid-grant/identity failures discard
   * only the matching connection revision so a concurrent reconnect is safe.
   * @param {Record<string, any>} row
   * @param {typeof fetch} fetchImpl
   */
  async _ensureTwitchUserAuthorization(row, fetchImpl) {
    const vault = this._vault();
    const revision = String(row.connectionRevision || "");
    const metadata = row.metadata && typeof row.metadata === "object"
      ? row.metadata
      : {};
    const lastValidatedAt = metadata.lastTokenValidatedAt instanceof Date
      ? metadata.lastTokenValidatedAt.getTime()
      : Date.parse(String(metadata.lastTokenValidatedAt || ""));
    const mustValidate = !this.twitchValidatedRevisions.has(revision)
      || !Number.isFinite(lastValidatedAt)
      || lastValidatedAt <= this.now() - TWITCH_TOKEN_VALIDATION_INTERVAL_MS;

    if (!mustValidate) {
      assertTwitchRequiredScopes(row.scopes, this.oauth.TWITCH_SCOPES);
      return row;
    }

    let accessToken = row.accessToken;
    let refreshToken = row.refreshToken;
    let expiresAt = row.expiresAt;
    let identity;
    try {
      identity = await this.oauth.validateTwitchUserToken(accessToken, fetchImpl);
    } catch (err) {
      if (!providerStatusIs(err, 401)) throw err;
      if (!refreshToken) {
        throw twitchReconnectRequired("Twitch authorization expired. Reconnect Twitch to restore notifications.");
      }
      let refreshed;
      try {
        refreshed = await this.oauth.refreshTwitchToken(
          this.config.twitch,
          refreshToken,
          fetchImpl,
        );
      } catch (refreshErr) {
        if (providerStatusIs(refreshErr, 400, 401)) {
          throw twitchReconnectRequired("Twitch authorization expired. Reconnect Twitch to restore notifications.");
        }
        throw refreshErr;
      }
      accessToken = refreshed.accessToken;
      refreshToken = refreshed.refreshToken || refreshToken;
      expiresAt = refreshed.expiresAt;
      const stored = await vault.updateTokens(row.userId, "twitch", {
        ...refreshed,
        refreshToken,
      }, revision);
      if (!stored) return null;
      try {
        identity = await this.oauth.validateTwitchUserToken(accessToken, fetchImpl);
      } catch (validateErr) {
        if (providerStatusIs(validateErr, 401)) {
          throw twitchReconnectRequired("Twitch rejected the refreshed authorization. Reconnect Twitch.");
        }
        throw validateErr;
      }
    }

    if (String(identity.userId || "") !== String(row.platformUserId || "")) {
      throw twitchReconnectRequired("Twitch authorization no longer belongs to the connected channel. Reconnect Twitch.");
    }
    const scopes = Array.isArray(identity.scopes) ? identity.scopes.map(String) : [];
    if (Number.isFinite(Number(identity.expiresInSeconds))) {
      expiresAt = new Date(this.now() + Number(identity.expiresInSeconds) * 1000);
    }
    // Persist the authoritative validation response under the same revision.
    // This also keeps old grants' scope lists accurate after a token refresh.
    const tokensCurrent = await vault.updateTokens(row.userId, "twitch", {
      accessToken,
      refreshToken,
      expiresAt,
      scopes,
    }, revision);
    if (!tokensCurrent) return null;
    const metadataCurrent = await vault.updateMetadata(row.userId, "twitch", {
      lastTokenValidatedAt: new Date(this.now()),
    }, revision);
    if (!metadataCurrent) return null;
    this.twitchValidatedRevisions.add(revision);
    assertTwitchRequiredScopes(scopes, this.oauth.TWITCH_SCOPES);
    return {
      ...row,
      accessToken,
      refreshToken,
      expiresAt,
      scopes,
      metadata: {
        ...metadata,
        lastTokenValidatedAt: new Date(this.now()),
      },
    };
  }

  /** @param {string} userId */
  recentEvents(userId) {
    return this.config.enabled
      ? this.events.recentForUser(userId)
      : Promise.resolve([]);
  }

  /** @param {Platform} platform @param {Record<string, any>} connection */
  async _revokeConnection(platform, connection) {
    if (platform === "twitch") {
      await this.oauth.revokeTwitchToken(
        this.config.twitch,
        connection.accessToken,
        this.fetchImpl,
      );
      return;
    }
    if (platform === "kick") {
      const tokens = Array.from(new Set([
        connection.accessToken,
        connection.refreshToken,
      ].filter(Boolean)));
      const results = await Promise.allSettled(
        tokens.map((token) => this.oauth.revokeKickToken(token, this.fetchImpl)),
      );
      const failed = results.find((result) => result.status === "rejected");
      if (failed?.status === "rejected") throw failed.reason;
      return;
    }
    await this.oauth.revokeYoutubeToken(
      connection.refreshToken || connection.accessToken,
      this.fetchImpl,
    );
  }

  /** @param {Platform} platform */
  _requireConfigured(platform) {
    assertPlatform(platform);
    if (!this.isConfigured(platform)) {
      throw integrationError(503, "platform_not_configured", `${platformLabel(platform)} connections are not configured yet`);
    }
  }

  /** @returns {PlatformCredentialVault} */
  _vault() {
    if (!this.vault) {
      throw integrationError(503, "platform_not_configured", "Official platform connections are not configured yet");
    }
    return this.vault;
  }

  /**
   * Serialize mutations for one user's provider connection within this
   * process. Database revision checks provide the matching cross-process CAS.
   * @template T
   * @param {string} userId
   * @param {Platform} platform
   * @param {() => Promise<T>} task
   * @param {boolean} [forceLease]
   * @returns {Promise<T>}
   */
  async _withConnectionLock(userId, platform, task, forceLease = false) {
    const key = `${userId}:${platform}`;
    const previous = this.connectionLocks.get(key) || Promise.resolve();
    const run = previous.catch(() => {}).then(async () => {
      const vault = this.vault;
      const info = vault?.getStreamingLeaseInfo
        ? await vault.getStreamingLeaseInfo(userId, platform) : null;
      if (!info || !info.streamingConsent && !info.predictionsConsent && !info.rewardsConsent && !info.raidsConsent && !info.clipsConsent && !info.adsConsent && !info.chatConsent && !forceLease) return task();
      if (!vault || !vault.supportsStreamingLeases()) {
        throw integrationError(503, "streaming_coordination_unavailable", "Stream control coordination is unavailable.");
      }
      const owner = await vault.acquireStreamingLease(userId, platform, info.revision);
      if (!owner) {
        throw integrationError(409, "streaming_account_busy", "Another stream control operation is using this account. Check status shortly.");
      }
      try {
        return await this.connectionLeaseContext.run({ userId, platform,
          revision: info.revision, owner, signal: AbortSignal.timeout(STREAMING_OPERATION_MS) }, task);
      } finally {
        // A failed release leaves an expiring lease; never fall back to an
        // uncoordinated request or steal another worker's lock.
        await vault.releaseStreamingLease(userId, platform, owner);
      }
    });
    const settled = run.then(() => {}, () => {});
    this.connectionLocks.set(key, settled);
    try {
      return await run;
    } finally {
      if (this.connectionLocks.get(key) === settled) {
        this.connectionLocks.delete(key);
      }
    }
  }

  /** @param {'warn'|'info'|'error'} level @param {Record<string,any>} fields @param {string} message */
  _log(level, fields, message) {
    try {
      this.logger?.[level]?.(fields, message);
    } catch {
      /* logging is non-critical */
    }
  }
}

/** @param {any} payload */
function twitchBroadcasterId(payload) {
  const condition = payload?.subscription?.condition || {};
  return String(
    condition.broadcaster_user_id
      || condition.to_broadcaster_user_id
      || payload?.event?.broadcaster_user_id
      || payload?.event?.to_broadcaster_user_id
      || "",
  );
}

/** @param {any} payload */
function kickBroadcasterId(payload) {
  return String(
    payload?.broadcaster?.user_id
      || payload?.broadcaster?.id
      || payload?.broadcaster_user_id
      || payload?.channel?.broadcaster_user_id
      || payload?.channel?.user_id
      || "",
  );
}

/** @param {Platform} platform */
function assertPlatform(platform) {
  if (!PLATFORMS.includes(platform)) {
    throw integrationError(404, "platform_not_supported", "Unsupported platform");
  }
}

/** @param {number} status @param {string} code @param {string} message */
function integrationError(status, code, message) {
  return new PlatformIntegrationError(status, code, message);
}

/** @param {Platform} platform */
function platformLabel(platform) {
  return platform === "youtube" ? "YouTube" : `${platform[0].toUpperCase()}${platform.slice(1)}`;
}

/** @param {unknown} err */
function safeMessage(err) {
  return err instanceof Error
    ? String(err.message || err.name).slice(0, 240)
    : "Notification setup failed";
}

/** @param {unknown} granted @param {unknown} required */
function assertTwitchRequiredScopes(granted, required) {
  const available = new Set(Array.isArray(granted) ? granted.map(String) : []);
  const missing = (Array.isArray(required) ? required : [])
    .map(String)
    .filter((scope) => !available.has(scope));
  if (missing.length === 0) return;
  const error = new Error(
    `Reconnect Twitch to grant notification permissions: ${missing.join(", ")}`,
  );
  Object.assign(error, { code: "twitch_scopes_missing", status: 403 });
  throw error;
}

/** @param {unknown} granted @param {unknown} required */
function assertYoutubeReadScope(granted, required) {
  const available = new Set(Array.isArray(granted) ? granted.map(String) : []);
  const needed = Array.isArray(required) ? required.map(String) : [];
  // Google's force-ssl grant includes these existing catalog/channel reads.
  // Recognize a previously approved broader grant without requesting it on
  // the default read-only connection flow.
  if (needed.every((scope) => available.has(scope)
    || scope === "https://www.googleapis.com/auth/youtube.readonly"
      && (available.has("https://www.googleapis.com/auth/youtube.force-ssl")
        || available.has("https://www.googleapis.com/auth/youtube")))) return;
  const error = new Error("Reconnect YouTube to grant channel read access");
  Object.assign(error, { code: "youtube_scopes_missing", status: 403 });
  throw error;
}

/**
 * @param {unknown} raw
 * @param {string[]} videoIds
 * @param {number} nowMs
 * @returns {Array<{platform:'youtube',videoId:string,channelId:string,startMs:number,endMs:number,ongoing:boolean,orientation:'horizontal'|'portrait'|'unknown'}>}
 */
function sanitizePublicYoutubeBroadcastsResult(raw, videoIds, nowMs) {
  const requested = new Set(videoIds);
  const seen = new Set();
  /** @type {Array<{platform:'youtube',videoId:string,channelId:string,startMs:number,endMs:number,ongoing:boolean,orientation:'horizontal'|'portrait'|'unknown'}>} */
  const result = [];
  for (const item of Array.isArray(raw) ? raw.slice(0, 50) : []) {
    const videoId = String(item?.videoId || "");
    const channelId = String(item?.channelId || "");
    const startMs = Number(item?.startMs);
    const endMs = Number(item?.endMs);
    if (!requested.has(videoId) || seen.has(videoId)
      || !/^UC[A-Za-z0-9_-]{22}$/.test(channelId)
      || !Number.isFinite(startMs) || startMs <= 0
      || !Number.isFinite(endMs) || endMs <= startMs || endMs > nowMs) continue;
    seen.add(videoId);
    result.push({
      platform: "youtube", videoId, channelId, startMs, endMs,
      ongoing: item?.ongoing === true,
      orientation: item?.orientation === "horizontal" || item?.orientation === "portrait"
        ? item.orientation : "unknown",
    });
  }
  return result;
}

/**
 * Keep the token-bearing provider boundary one-way: only the channel identity,
 * bounded diagnostics, and normalized archive fields may leave this service.
 * @param {unknown} raw
 * @returns {{
 *   channelId:string,
 *   customUrl:string,
 *   handleLookupAttempted:boolean,
 *   handleChannelId:string,
 *   vods:Array<{
 *     platform:'youtube',videoId:string,startMs:number,endMs:number,
 *     orientation:'horizontal'|'portrait'|'unknown',ongoing:boolean,
 *   }>,
 *   uploadsScanned:number,
 *   pagesFetched:number,
 *   videoBatches:number,
 * }}
 */
function sanitizeYoutubeGameVodsResult(raw) {
  const result = raw && typeof raw === "object"
    ? /** @type {Record<string,any>} */ (raw)
    : {};
  /** @type {Array<{
   *   platform:'youtube',videoId:string,startMs:number,endMs:number,
   *   orientation:'horizontal'|'portrait'|'unknown',ongoing:boolean,
   * }>} */
  const vods = [];
  for (const item of Array.isArray(result.vods) ? result.vods.slice(0, 300) : []) {
    vods.push({
      platform: "youtube",
      videoId: String(item?.videoId || ""),
      startMs: Number(item?.startMs),
      endMs: Number(item?.endMs),
      orientation: item?.orientation === "horizontal"
        || item?.orientation === "portrait"
        ? item.orientation
        : "unknown",
      ongoing: item?.ongoing === true,
    });
  }
  return {
    channelId: String(result.channelId || ""),
    customUrl: String(result.customUrl || ""),
    handleLookupAttempted: result.handleLookupAttempted === true,
    handleChannelId: String(result.handleChannelId || ""),
    vods,
    uploadsScanned: diagnosticCount(result.uploadsScanned),
    pagesFetched: diagnosticCount(result.pagesFetched),
    videoBatches: diagnosticCount(result.videoBatches),
  };
}

/** @param {unknown} value */
function diagnosticCount(value) {
  const count = Math.floor(Number(value));
  return Number.isFinite(count) ? Math.max(0, Math.min(10_000, count)) : 0;
}

/** @param {unknown} err @param {...number} statuses */
function providerStatusIs(err, ...statuses) {
  return statuses.includes(Number(/** @type {any} */ (err)?.status));
}

/** @param {string} message */
function twitchReconnectRequired(message) {
  const error = new Error(message);
  Object.assign(error, {
    code: "twitch_reconnect_required",
    status: 401,
    discardConnection: true,
  });
  return error;
}

module.exports = {
  PlatformIntegrationsService,
  PlatformIntegrationError,
  PLATFORMS,
  TWITCH_TOKEN_VALIDATION_INTERVAL_MS,
  twitchBroadcasterId,
  kickBroadcasterId,
};
