"use strict";
const { withEndedGameControl } = require("./liveGameEndedControl");
const { sanitizeLiveOpponent } = require("./liveOpponent");

const { buildScoutingBrief, overlayEnvelope, scoutingDeviceRoom } = require("./agentScouting");
const { ScoutingVoiceClaims, validScoutingVoiceGameKey } = require("./scoutingVoiceClaims");

/**
 * In-memory pub/sub for the Live Game Bridge — fans out the agent's
 * outbound ``LiveGameState`` envelopes (see ``POST /v1/agent/live``)
 * to two surfaces:
 *
 *   1. ``GET /v1/me/live`` Server-Sent Events subscribers (the user's
 *      ``/app`` dashboard tab).
 *   2. Socket.io ``overlay:<token>`` rooms (every active overlay token
 *      the user has minted — drives the OBS / Streamlabs Browser
 *      Source widgets at ``sc2tools.com/overlay/<token>/widget/<name>``).
 *
 * Keyed by ``userId`` so each user's web tabs only see their own
 * state. The agent's bearer token authenticates the POST and stamps
 * the userId on the envelope; the SSE endpoint authenticates the
 * subscriber via Clerk and forwards only matching envelopes.
 *
 * Why not Redis: this is a fan-out for a per-user real-time channel
 * that doesn't need to survive a process restart (the agent will
 * re-emit on its next 1 Hz tick). A single in-process broker is the
 * right shape for the cloud's current single-instance deployment;
 * if/when we shard the API across multiple Render instances, swap
 * this for a Redis-backed pub/sub without touching the routes.
 *
 * Memory bound: each subscriber receives the LATEST envelope on
 * subscribe (the broker keeps a single snapshot per user) and live
 * deltas thereafter. No history queue, no replay buffer — the
 * agent's polling cadence makes catch-up irrelevant.
 *
 * Overlay fan-out is per-token (not per-user-room) on purpose: a
 * streamer can mint multiple tokens (main scene / friend test) and
 * we may eventually filter the envelope per-token (enabledWidgets).
 * Today the same envelope goes to every active token, but the loop
 * is already shaped for per-token policy.
 *
 * **Events emitted to overlay rooms:**
 *
 *   * ``overlay:liveGame`` — primary fan-out of every published
 *     envelope. Carries the full ``LiveGameEnvelope`` shape
 *     (``phase`` / ``gameKey`` / ``opponent`` / optional
 *     ``streamerHistory``). Idempotent on ``gameKey`` — emitted at
 *     1 Hz cadence per the agent's poll loop.
 *   * ``overlay:liveGame`` (synthetic prelude) — emitted on overlay
 *     subscribe / resync when the latest cached envelope is past
 *     ``match_loading`` (i.e. ``match_started`` / ``match_in_progress``
 *     / ``match_ended``). Carries ``phase: "match_loading"``,
 *     ``synthetic: true``, and the cached envelope's ``gameKey``.
 *     Trigger condition: a fresh subscriber whose Browser Source
 *     either reconnected mid-match or refreshed the page after
 *     ``match_loading`` had already passed. Without it, the client's
 *     ``useClearStalePostGameOnGameKeyChange`` effect wouldn't see
 *     the new gameKey and might keep showing the previous opponent.
 *     Idempotent: emitted at most once per resync.
 */

/** @param {unknown} value @returns {string|null} */
function normalizeOpponentName(value) {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  return normalized || null;
}

/** @param {unknown} envelope @returns {string|null} */
function directOpponentName(envelope) {
  if (!envelope || typeof envelope !== "object") return null;
  const record = /** @type {Record<string, unknown>} */ (envelope);
  const opponent = record.opponent;
  if (!opponent || typeof opponent !== "object") return null;
  const opponentRecord = /** @type {Record<string, unknown>} */ (opponent);
  return normalizeOpponentName(opponentRecord.name);
}

/** @param {unknown} envelope @returns {string|null} */
function historyOpponentName(envelope) {
  if (!envelope || typeof envelope !== "object") return null;
  const record = /** @type {Record<string, unknown>} */ (envelope);
  const history = record.streamerHistory;
  if (!history || typeof history !== "object") return null;
  const historyRecord = /** @type {Record<string, unknown>} */ (history);
  return normalizeOpponentName(historyRecord.oppName);
}

/** Team opponents are selected in the Companion from the live human roster.
 * This only allows a playback claim; it never infers enemy identity.
 * @param {Record<string, unknown>} envelope */
function hasHumanTeamRoster(envelope) {
  const players = envelope.players;
  return Array.isArray(players) && players.length >= 3 && players.length <= 16
    && players.every(player => player?.type === "user" && normalizeOpponentName(player.name));
}

class LiveGameBroker {
  /**
   * @param {{
   *   io?: import('socket.io').Server,
   *   overlayTokens?: import('./types').OverlayTokensService,
   *   logger?: import('pino').Logger,
   *   enrich?: (userId: string, envelope: object) => Promise<object>,
   * }} [deps]
   */
  constructor(deps = {}) {
    /** @type {Map<string, Set<(env: object) => void>>} */
    this._subs = new Map();
    /** @type {Map<string, {envelope: Record<string, unknown>, ts: number, fromDevice: boolean}>} */
    this._latest = new Map();
    // Per-user cache of the most recent ``overlay:live`` payload
    // (post-game derivation from ``OverlayLiveService.buildFromGame``).
    // The ingest path stamps it after fan-out so an
    // ``overlay:resync`` from a reconnected Browser Source can replay
    // it without a Mongo round-trip. Distinct from ``_latest`` (which
    // holds the agent's ``LiveGameEnvelope``) because the two events
    // use different shapes and different cadences.
    /** @type {Map<string, {payload: object, ts: number}>} */
    this._latestOverlayLive = new Map();
    // Per-user "current" gameKey. The publish path stamps it whenever
    // an envelope arrives carrying a gameKey; the enrich callback
    // checks against it before broadcasting the enriched envelope so
    // a slow Pulse / Mongo lookup from the PREVIOUS match can't
    // overwrite the new envelope's ``streamerHistory``. Real-stream
    // repro: streamer queues immediately after a loss, the previous
    // match's enrichment finishes 800 ms later and clobbers the new
    // opponent's freshly-derived ``recentGames`` list with rows from
    // the last opponent.
    /** @type {Map<string, string>} */
    this._currentGameKey = new Map();
    this._scoutingVoiceClaims = new ScoutingVoiceClaims();
    // Agent transports intentionally use more than one HTTP worker, so
    // request completion order is not guaranteed. Keep the newest real
    // source timestamp per user and reject an older envelope before it can
    // restore a finished game after a newer MENU/IDLE update.
    // Synthetic server-transition preludes are excluded: the bridge creates
    // them immediately before publishing the original event, giving them a
    // later wall-clock timestamp despite their intentionally earlier logical
    // position.
    /** @type {Map<string, {value: number, ts: number}>} */
    this._capturedAtWatermarks = new Map();
    // Monotonic per-user revision for asynchronous Socket.IO fan-out. Token
    // lookup is a Mongo round trip; without a revision check an older active
    // envelope's slow lookup can finish after a newer MENU lookup and emit in
    // reverse order even though broker/SSE state is correct.
    /** @type {Map<string, number>} */
    this._publishRevision = new Map();
    // Keep latest envelopes for at most 30 minutes — beyond that a
    // user is plainly not in a live game and a stale envelope on
    // a fresh page-load would mislead the widget.
    this._maxAgeMs = 30 * 60 * 1000;
    this._io = deps.io || null;
    this._overlayTokens = deps.overlayTokens || null;
    this._logger = deps.logger || null;
    this._enrich = typeof deps.enrich === "function" ? deps.enrich : null;
    // Telemetry counters surfaced in `/v1/agent/live` logs and (later)
    // a metrics endpoint. Per-process, not per-user — for a per-user
    // health signal we use the freshness of `_latest`.
    this.counters = {
      published: 0,
      sse_emit_ok: 0,
      sse_emit_failed: 0,
      overlay_emit_ok: 0,
      overlay_emit_failed: 0,
      overlay_stale_dropped: 0,
      enrich_ok: 0,
      enrich_failed: 0,
      enrich_stale_dropped: 0,
      envelope_stale_dropped: 0,
      synthetic_prelude_emitted: 0,
    };
  }

  /**
   * Subscribe to ``userId``'s live envelopes. The callback receives
   * the latest cached envelope (if any AND fresh) on subscribe so a
   * mid-game web tab opens with widgets already populated.
   *
   * @param {string} userId
   * @param {(envelope: object) => void} cb
   * @returns {() => void} unsubscribe function
   */
  subscribe(userId, cb) {
    if (!userId || typeof cb !== "function") return () => {};
    let bucket = this._subs.get(userId);
    if (!bucket) {
      bucket = new Set();
      this._subs.set(userId, bucket);
    }
    bucket.add(cb);
    // Replay the latest snapshot if it's fresh enough. When the cached
    // envelope is past the loading screen, prepend a synthetic
    // ``match_loading`` carrying the same gameKey so a freshly-
    // connected client (which would otherwise have missed the original
    // loading event) can use the gameKey-change effect to clear stale
    // ``live`` state. Mirrors the overlay-socket connect-replay path
    // so the SSE-driven dashboard widget stays consistent with the
    // OBS Browser Source.
    const replay = this.replayLatestForOverlay(userId);
    if (replay.prelude) {
      this.counters.synthetic_prelude_emitted += 1;
      try {
        cb(replay.prelude);
      } catch {
        /* see envelope replay catch below */
      }
    }
    if (replay.envelope) {
      try {
        cb(replay.envelope);
      } catch {
        // Swallow — a buggy subscriber must not break others.
      }
    }
    return () => {
      const live = this._subs.get(userId);
      if (live) {
        live.delete(cb);
        if (live.size === 0) this._subs.delete(userId);
      }
    };
  }

  /**
   * Publish a fresh envelope for ``userId``. Non-blocking — every
   * subscriber callback is wrapped in try/catch so the agent's POST
   * response time isn't held hostage by a slow SSE writer.
   *
   * Fan-out order:
   *   1. SSE subscribers (synchronous — they're in-process callbacks)
   *   2. Socket.io ``overlay:<token>`` rooms (async — token list
   *      requires a Mongo round trip; fired-and-forgotten so the
   *      agent's POST returns within ms)
   *
   * Either fan-out failing must not crash the other.
   *
   * @param {string} userId
   * @param {Record<string, unknown>} envelope
   * @param {boolean} [fromDevice] verified by the live route; never read from the envelope
   * @returns {boolean} true when accepted, false when invalid or stale
   */
  publish(userId, envelope, fromDevice = false) {
    if (!userId || !envelope || typeof envelope !== "object") return false;
    // This field is cloud-reviewed enrichment, never an agent assertion.
    if ("opponentChannels" in envelope) { envelope = { ...envelope }; delete envelope.opponentChannels; }
    envelope = sanitizeLiveOpponent(envelope);
    this.counters.published += 1;
    const receivedAt = Date.now();
    const capturedAt = envelope.synthetic !== true
      && typeof envelope.capturedAt === "number"
      && Number.isFinite(envelope.capturedAt)
      ? envelope.capturedAt
      : null;
    if (capturedAt !== null) {
      let watermark = this._capturedAtWatermarks.get(userId) || null;
      if (watermark && receivedAt - watermark.ts > this._maxAgeMs) {
        this._capturedAtWatermarks.delete(userId);
        watermark = null;
      }
      if (watermark && capturedAt < watermark.value) {
        this.counters.envelope_stale_dropped += 1;
        if (this._logger && typeof this._logger.debug === "function") {
          this._logger.debug(
            {
              userId,
              capturedAt,
              currentCapturedAt: watermark.value,
              phase: envelope.phase,
            },
            "live_game_broker_envelope_stale_dropped",
          );
        }
        return false;
      }
      this._capturedAtWatermarks.set(userId, {
        value: capturedAt,
        ts: receivedAt,
      });
    }
    const publishRevision = (this._publishRevision.get(userId) || 0) + 1;
    this._publishRevision.set(userId, publishRevision);
    envelope = withEndedGameControl(envelope, this._latest.get(userId)?.envelope, receivedAt);
    // Stamp the publish-time gameKey BEFORE the partial broadcast so
    // the enrich callback (which fires on the same envelope) sees the
    // up-to-date "current" key. A new key implicitly invalidates any
    // pending enrichment promise still in flight for the previous
    // gameKey.
    const incomingKey = typeof envelope.gameKey === "string"
      ? envelope.gameKey
      : null;
    if (incomingKey) {
      this._currentGameKey.set(userId, incomingKey);
    } else if (envelope.phase === "idle" || envelope.phase === "menu") {
      // The agent reports keyless idle/menu envelopes at ~1 Hz between
      // games. Pre-fix, the previous match's gameKey lingered in this
      // map for as long as those ticks kept ``_latest`` fresh — so the
      // ``overlay:heartbeat`` responder kept advertising a finished
      // game's key for the agent's entire idle session, and any client
      // whose own key differed (e.g. a post-game payload stamped with
      // its gameId fallback) drifted into a resync-every-30s loop that
      // re-fired the cached post-game widgets on stream.
      this._currentGameKey.delete(userId);
    }
    // First fan-out: the partial envelope as-is. Streamers see the
    // basic opponent identity (name + race + Pulse MMR) within ms of
    // the agent's POST.
    this._broadcast(userId, envelope, publishRevision, fromDevice);
    // If an enricher is wired, run it asynchronously and fan out the
    // enriched envelope when ready. The first envelope of a new
    // opponent pays one Mongo aggregation (~50 ms cold); every
    // subsequent envelope of the same match hits the per-(userId,
    // oppName, oppRace) cache and resolves in microseconds. The
    // enriched re-emit follows the same shape — clients see two
    // updates in quick succession, the second carrying the
    // ``streamerHistory`` block. Mirrors the agent bridge's
    // partial-then-Pulse-enriched pattern.
    if (this._enrich) {
      const enrichmentForKey = incomingKey;
      const enrichmentForCapturedAt = capturedAt;
      const enrichmentForOpponent = directOpponentName(envelope);
      Promise.resolve(this._enrich(userId, envelope))
        .then((enriched) => {
          if (!enriched || enriched === envelope) return;
          if (typeof enriched !== "object") return;
          // GameKey staleness guard: if a NEW envelope landed for this
          // user mid-flight (different gameKey), or idle/menu cleared
          // the current key, drop the enriched payload rather than fan
          // stale ``streamerHistory`` back out after the match ended.
          const currentKey = this._currentGameKey.get(userId) || null;
          const currentEnvelope = this._latest.get(userId)?.envelope || null;
          const currentCapturedAt = this._capturedAtWatermarks.get(userId)?.value;
          const currentOpponent = directOpponentName(currentEnvelope);
          const enrichedOpponent = directOpponentName(enriched);
          const enrichedHistoryOpponent = historyOpponentName(enriched);
          let staleReason = null;
          if (this._publishRevision.get(userId) !== publishRevision) {
            staleReason = "publish_revision";
          } else if (enrichmentForKey && currentKey !== enrichmentForKey) {
            staleReason = "game_key";
          } else if (
            enrichmentForCapturedAt !== null
            && typeof currentCapturedAt === "number"
            && enrichmentForCapturedAt < currentCapturedAt
          ) {
            staleReason = "captured_at";
          } else if (
            enrichmentForOpponent
            && currentOpponent !== enrichmentForOpponent
          ) {
            // Key equality is insufficient for older agents that reused a
            // gameKey. Require the latest directly observed opponent to still
            // be the one this lookup was started for.
            staleReason = "opponent";
          } else if (
            currentOpponent
            && enrichedOpponent
            && enrichedOpponent !== currentOpponent
          ) {
            staleReason = "enriched_opponent";
          } else if (
            enrichedHistoryOpponent
            && enrichedHistoryOpponent !== currentOpponent
          ) {
            staleReason = "history_opponent";
          }
          if (staleReason) {
            this.counters.enrich_stale_dropped += 1;
            if (this._logger && typeof this._logger.debug === "function") {
              this._logger.debug(
                {
                  userId,
                  reason: staleReason,
                  droppedKey: enrichmentForKey,
                  currentKey,
                  droppedCapturedAt: enrichmentForCapturedAt,
                  currentCapturedAt,
                  droppedOpponent: enrichmentForOpponent,
                  currentOpponent,
                },
                "live_game_broker_enrich_stale_dropped",
              );
            }
            return;
          }
          this.counters.enrich_ok += 1;
          // The enrich hook's contract is intentionally opaque
          // (``object`` in, ``object`` out — see the constructor
          // typedef); re-view it as the JSON-shaped map the broker's
          // fan-out path reads.
          this._broadcast(
            userId,
            /** @type {Record<string, unknown>} */ (enriched),
            publishRevision,
            fromDevice,
          );
          this._emitScoutingBrief(userId, enriched);
        })
        .catch((err) => {
          this.counters.enrich_failed += 1;
          if (this._logger && typeof this._logger.warn === "function") {
            this._logger.warn(
              { err, userId },
              "live_game_broker_enrich_failed",
            );
          }
        });
    }
    return true;
  }

  /** @param {string} userId @param {Record<string, any>} envelope */
  _emitScoutingBrief(userId, envelope) {
    // Private notes never use the shared user room or OBS token fan-out.
    const brief = buildScoutingBrief(envelope);
    if (!brief || !this._io) return;
    try { this._io.to(scoutingDeviceRoom(userId)).emit("scouting:brief", brief); }
    catch { /* advisory; the device-auth cache fallback remains available */ }
  }

  /**
   * Internal: one fan-out pass. Updates the latest snapshot, fires
   * SSE callbacks, and kicks off Socket.io overlay emit. Called once
   * for the partial envelope and (optionally) again for the enriched
   * one.
   *
   * @param {string} userId
   * @param {Record<string, unknown>} envelope
   * @param {number} publishRevision
   * @param {boolean} fromDevice
   */
  _broadcast(userId, envelope, publishRevision, fromDevice) {
    this._latest.set(userId, { envelope, ts: Date.now(), fromDevice });
    const bucket = this._subs.get(userId);
    if (bucket) {
      for (const cb of bucket) {
        try {
          cb(envelope);
          this.counters.sse_emit_ok += 1;
        } catch {
          this.counters.sse_emit_failed += 1;
          // ignore — the SSE route's heartbeat will eventually detect
          // a dead writer and drop the subscription.
        }
      }
    }
    // Socket.io overlay fan-out runs after the SSE writes so the
    // dashboard tab and the OBS Browser Source see the envelope at
    // roughly the same wall-clock moment. We don't await — the agent
    // gets its 200 immediately; per-token emit failures are logged
    // by ``_fanOutToOverlayTokens`` itself.
    if (this._io && this._overlayTokens) {
      this._fanOutToOverlayTokens(
        userId,
        envelope,
        publishRevision,
      ).catch((err) => {
        if (this._logger && typeof this._logger.warn === "function") {
          this._logger.warn(
            { err, userId },
            "live_game_broker_overlay_fanout_failed",
          );
        }
      });
    }
  }

  /**
   * Per-token Socket.io emit. Iterates the user's active overlay
   * tokens and emits ``overlay:liveGame`` to each ``overlay:<token>``
   * room. A single token's emit failure (Socket.io throws) doesn't
   * stop the loop — the next active token still gets the envelope.
   *
   * @param {string} userId
   * @param {object} envelope
   * @param {number} publishRevision
   */
  async _fanOutToOverlayTokens(userId, envelope, publishRevision) {
    if (!this._io || !this._overlayTokens || !userId) return;
    let tokens;
    try {
      tokens = await this._overlayTokens.list(userId);
    } catch (err) {
      this.counters.overlay_emit_failed += 1;
      if (this._logger && typeof this._logger.warn === "function") {
        this._logger.warn(
          { err, userId },
          "live_game_broker_token_list_failed",
        );
      }
      return;
    }
    if (this._publishRevision.get(userId) !== publishRevision) {
      this.counters.overlay_stale_dropped += 1;
      if (this._logger && typeof this._logger.debug === "function") {
        this._logger.debug(
          { userId, droppedRevision: publishRevision },
          "live_game_broker_overlay_stale_dropped",
        );
      }
      return;
    }
    if (!Array.isArray(tokens) || tokens.length === 0) return;
    const shared = overlayEnvelope(envelope);
    for (const t of tokens) {
      if (!t || !t.token) continue;
      // Mirror the post-game ``emitOverlayLive`` filter in
      // routes/games.js — a leaked-then-revoked token must not still
      // receive live data after revocation.
      if (t.revokedAt || t.rotationPending) continue;
      try {
        this._io
          .to(`overlay:${t.token}`)
          .emit("overlay:liveGame", shared);
        this.counters.overlay_emit_ok += 1;
      } catch (err) {
        this.counters.overlay_emit_failed += 1;
        if (this._logger && typeof this._logger.warn === "function") {
          this._logger.warn(
            { err, userId, token: t.token.slice(0, 6) + "…" },
            "live_game_broker_overlay_emit_failed",
          );
        }
      }
    }
  }

  /**
   * @param {string} userId
   * @returns {Record<string, unknown>|null} the latest cached envelope or null.
   */
  latest(userId) {
    const hit = this._latest.get(userId);
    if (!hit) return null;
    if (Date.now() - hit.ts > this._maxAgeMs) {
      this._latest.delete(userId);
      this._currentGameKey.delete(userId);
      this._capturedAtWatermarks.delete(userId);
      this._publishRevision.delete(userId);
      return null;
    }
    return hit.envelope;
  }

  /**
   * Return the gameKey the broker considers "current" for ``userId``.
   * Tracks the latest publish that carried a gameKey so the heartbeat
   * responder and the enrichment staleness guard share one source of
   * truth.
   *
   * @param {string} userId
   * @returns {string|null}
   */
  currentGameKey(userId) {
    if (!userId) return null;
    const latest = this.latest(userId);
    if (!latest) return null;
    return this._currentGameKey.get(userId) || null;
  }

  /** Server-owned transport provenance for live operations.
   * @param {string} userId @param {string} gameKey */
  isTrustedDeviceGame(userId, gameKey) {
    return this.latest(userId)?.gameKey === gameKey && this._latest.get(userId)?.fromDevice === true;
  }

  /** One automatic scouting reader across Companion and every Browser Source.
   * Claim synchronously after authorization, immediately before playback.
   * @param {string} userId @param {unknown} gameKey @returns {boolean} */
  claimScoutingVoice(userId, gameKey) {
    if (!userId || !validScoutingVoiceGameKey(gameKey)) return false;
    const envelope = this.latest(userId);
    if (!envelope || envelope.gameKey !== gameKey || envelope.isReplay || envelope.synthetic === true
      || !["match_started", "match_in_progress"].includes(String(envelope.phase))
      || (!directOpponentName(envelope) && !hasHumanTeamRoster(envelope))) return false;
    return this._scoutingVoiceClaims.claim(userId, gameKey);
  }

  /**
   * Return the snapshot the overlay socket should replay on connect /
   * resync. When the latest cached envelope is past ``match_loading``
   * (i.e. ``match_started`` / ``match_in_progress`` / ``match_ended``),
   * a synthetic ``match_loading`` prelude carrying the same gameKey is
   * emitted FIRST so the client's gameKey-change effect always fires —
   * even if the original ``match_loading`` event was lost to the
   * disconnect or to a Streamlabs page refresh after the loading
   * screen had already passed.
   *
   * The prelude carries ``synthetic: true`` so client-side telemetry
   * can distinguish it from a real loading event without affecting
   * widget rendering (the prelude exists purely to clear stale
   * ``live`` state on the client).
   *
   * @param {string} userId
   * @returns {{
   *   prelude: object|null,
   *   envelope: object|null,
   * }}
   */
  replayLatestForOverlay(userId) {
    const envelope = overlayEnvelope(this.latest(userId));
    if (!envelope) return { prelude: null, envelope: null };
    const phase = typeof envelope.phase === "string" ? envelope.phase : null;
    const gameKey = typeof envelope.gameKey === "string" ? envelope.gameKey : null;
    const needsPrelude =
      gameKey
      && (phase === "match_started"
        || phase === "match_in_progress"
        || phase === "match_ended");
    if (!needsPrelude) {
      return { prelude: null, envelope };
    }
    const prelude = {
      type: "liveGameState",
      phase: "match_loading",
      capturedAt: envelope.capturedAt || Date.now() / 1000,
      gameKey,
      synthetic: true,
    };
    return { prelude, envelope };
  }

  /**
   * Cache the most recent ``overlay:live`` payload (the post-game
   * derivation from ``OverlayLiveService.buildFromGame``) so an
   * ``overlay:resync`` request can replay it without re-running the
   * full Mongo aggregation. Called from the games ingest path right
   * after the per-token broadcast.
   *
   * The payload shape mirrors ``LiveGamePayload`` exactly — we don't
   * normalise here, the renderer already handles partials.
   *
   * @param {string} userId
   * @param {object} payload
   */
  setLatestOverlayLive(userId, payload) {
    if (!userId || !payload || typeof payload !== "object") return;
    this._latestOverlayLive.set(userId, { payload, ts: Date.now() });
  }

  /**
   * @param {string} userId
   * @returns {object|null}
   */
  latestOverlayLive(userId) {
    const hit = this._latestOverlayLive.get(userId);
    if (!hit) return null;
    if (Date.now() - hit.ts > this._maxAgeMs) {
      this._latestOverlayLive.delete(userId);
      return null;
    }
    return hit.payload;
  }

  /** Recent real overlay publication time from the existing bounded cache.
   * Restarts/expiry return unknown rather than inventing a historical update.
   * @param {string} userId @returns {number|null} */
  latestOverlayLiveAt(userId) {
    const hit = this._latestOverlayLive.get(userId);
    return hit && Date.now() - hit.ts <= this._maxAgeMs ? hit.ts : null;
  }

  /** @param {string} userId @returns {number} */
  subscriberCount(userId) {
    return this._subs.get(userId)?.size || 0;
  }

  /** Test helper. */
  clear() {
    this._subs.clear();
    this._latest.clear();
    this._latestOverlayLive.clear();
    this._currentGameKey.clear();
    this._scoutingVoiceClaims.clear();
    this._capturedAtWatermarks.clear();
    this._publishRevision.clear();
  }
}

module.exports = { LiveGameBroker };
