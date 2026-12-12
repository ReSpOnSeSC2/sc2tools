"use strict";
const { OwnerRevisions } = require("../util/gameVisibility");

/** @type {WeakMap<Map<string,any>, OwnerRevisions>} */
const cacheRevisions = new WeakMap();
/** @param {Map<string,any>} cache */
function revisionsFor(cache) {
  let revisions = cacheRevisions.get(cache);
  if (!revisions) { revisions = new OwnerRevisions(); cacheRevisions.set(cache, revisions); }
  return revisions;
}

/** @param {Map<string,any>} cache @param {string} userId */
function invalidateEnrichmentForUser(cache, userId) {
  revisionsFor(cache).invalidate(userId);
  for (const key of cache.keys()) if (key.startsWith(`${userId}|`)) cache.delete(key);
}
/** @param {Map<string,any>} cache */
function invalidateAllEnrichment(cache) { revisionsFor(cache).clear(); cache.clear(); }

const { regionFromToonHandle } = require("../util/regionFromToonHandle");

/**
 * Cloud-side enrichment helpers for the overlay-live pipeline.
 *
 * Extracted from ``overlayLive.js`` to keep that file under the
 * project's 800-line ceiling. The ``OverlayLiveService`` class methods
 * remain the public API — they're thin delegators here.
 *
 * What lives in this module:
 *
 *   - ``pickStreamerRace`` — derive the streamer's race from the
 *     agent's direct ``user.race`` field or legacy ``players[]`` list.
 *   - ``pickEnvelopeRegion`` — derive the Blizzard region label from
 *     the opponent's toon_handle or the Pulse profile, with the
 *     ``US → NA`` canonicalisation the rest of the cloud uses.
 *   - ``buildEnrichmentKey`` — compose the cache key. The two-scheme
 *     split (pulse vs name+region) lives here so the writer and the
 *     invalidator share one source of truth on the prefix shape.
 *   - ``enrichEnvelope`` — merge ``streamerHistory`` onto a live
 *     envelope before fan-out, with a 5-minute (userId, opp) cache
 *     so the 1 Hz envelope cadence doesn't re-hit Mongo.
 *   - ``invalidateEnrichmentForOpponent`` — flush every cache entry
 *     for one (userId, opp) pair so a rematch within the cache
 *     window sees the freshly-uploaded encounter.
 *
 * Everything is exported as a plain function taking explicit
 * dependencies (the cache map, the service's
 * ``buildFromOpponentName`` method), so the module stays free of
 * hidden state and is straightforward to unit-test.
 */

/**
 * Minimal view of the agent's ``LiveGameState`` envelope — only the
 * fields the enrichment path reads. Everything else rides through
 * untouched, and every value is runtime-checked before use.
 *
 * @typedef {{
 *   gameKey?: unknown,
 *   players?: unknown,
 *   map?: unknown,
 *   user?: { name?: unknown, race?: unknown } | null,
 *   opponent?: {
 *     name?: unknown,
 *     race?: unknown,
 *     toonHandle?: unknown,
 *     profile?: Record<string, any> | null,
 *   } | null,
 * }} LiveEnvelopeLike
 */

/**
 * Strict aliases emitted by supported SC2 local-client variants.
 * @type {Readonly<Record<string, "Protoss"|"Terran"|"Zerg"|"Random">>}
 */
const LIVE_RACE_NAMES = Object.freeze({
  p: "Protoss",
  prot: "Protoss",
  protoss: "Protoss",
  t: "Terran",
  terr: "Terran",
  terran: "Terran",
  z: "Zerg",
  zerg: "Zerg",
  r: "Random",
  rand: "Random",
  random: "Random",
});

/**
 * @param {unknown} value
 * @returns {"Protoss"|"Terran"|"Zerg"|"Random"|null}
 */
function canonicalLiveRace(value) {
  if (typeof value !== "string") return null;
  return LIVE_RACE_NAMES[value.trim().toLowerCase()] || null;
}

/**
 * Pull the streamer's own race out of the agent's envelope. Agent
 * 0.14.0+ emits the authoritative, gameKey-latched value directly on
 * ``user.race``; older agents require deriving it from ``players[]``.
 * Every candidate is strictly validated so ``?`` or arbitrary strings
 * remain unknown instead of creating a false matchup/cache key.
 *
 * @param {LiveEnvelopeLike} envelope
 * @returns {string | null}
 */
function pickStreamerRace(envelope) {
  if (!envelope || typeof envelope !== "object") return null;
  const directRace = canonicalLiveRace(envelope.user && envelope.user.race);
  if (directRace) return directRace;

  const players = Array.isArray(envelope.players) ? envelope.players : [];
  if (players.length === 0) return null;
  const userName = envelope.user && typeof envelope.user.name === "string"
    ? envelope.user.name.trim().toLowerCase()
    : "";
  for (const p of players) {
    if (!p || typeof p !== "object") continue;
    if (p.type !== "user") continue;
    const pName = typeof p.name === "string" ? p.name.trim().toLowerCase() : "";
    if (userName && pName === userName) {
      return canonicalLiveRace(p.race);
    }
  }
  // Fallback: first ``user`` player. In a 1v1 ladder game with no
  // user_name hint set this is at best a 50/50; the matchup-scoped
  // queries it powers will simply yield nothing if the guess is
  // wrong, which is acceptable.
  for (const p of players) {
    if (p && p.type === "user") {
      return canonicalLiveRace(p.race);
    }
  }
  return null;
}

/**
 * Pick the canonical Blizzard-region label for an envelope's
 * opponent. Precedence: the agent's ``opponent.toonHandle`` leading
 * region byte (most reliable — Battle.net itself stamps that byte),
 * then ``profile.region`` from the Pulse lookup, then ``null``.
 *
 * Used as part of the enrichment cache key when no Pulse character id
 * is available, so two opponents with identical display names on
 * different servers don't collide and cross-pollinate scouting data.
 *
 * @param {Record<string, any>} opp
 * @param {Record<string, any>|null} profile
 * @returns {string|null}
 */
function pickEnvelopeRegion(opp, profile) {
  if (opp && typeof opp.toonHandle === "string") {
    const inferred = regionFromToonHandle(opp.toonHandle);
    if (inferred) return inferred;
  }
  if (profile && typeof profile.region === "string" && profile.region) {
    // SC2Pulse labels NA as ``US``; the rest of the cloud session-
    // widget pipeline canonicalises to ``NA``. Mirror that here so a
    // single opponent's region is consistent regardless of which
    // identity branch fired first (toonHandle inference vs. Pulse
    // profile) — without this an envelope that arrives toonHandle-
    // first would key under ``NA`` and a follow-up envelope that
    // arrives Pulse-first would key under ``US``, splitting the
    // cache and double-fetching the aggregation.
    const upper = profile.region.trim().toUpperCase();
    return upper === "US" ? "NA" : upper;
  }
  return null;
}

/**
 * Compose the enrichment cache key. The two-scheme split lives here
 * so the writer (``enrichEnvelope``) and the invalidator
 * (``invalidateEnrichmentForOpponent``) agree on the prefix shape:
 *
 *   * ``${userId}|pulse:<pulse_character_id>|<lcoppRace>|<myRace>`` —
 *     preferred, globally unique per Battle.net character.
 *   * ``${userId}|name:<lcname>|region:<NA|EU|...|?>|<lcoppRace>|<myRace>``
 *     — fallback when no Pulse id is available; region prevents a
 *     cross-server display-name collision (NA "Maru" vs EU "Maru").
 *
 * Both schemes carry both races: every scouting field (recent games,
 * favourite opening, predictions, cheese) is matchup-scoped, and one
 * Battle.net character can queue as any race. Without the opponent's
 * race in the pulse key, a Random opponent whose race resolves mid-
 * match, or a player who switches race between games, would be served
 * the other matchup's history from cache.
 *
 * The unknown-region sentinel ``?`` keeps the key length stable
 * across servers so the LRU eviction order stays sensible.
 *
 * @param {{
 *   userId: string,
 *   pulseCharacterId: number|null,
 *   name: string,
 *   race: string,
 *   region: string|null,
 *   myRace: string|null,
 * }} parts
 * @returns {string}
 */
function buildEnrichmentKey(parts) {
  if (parts.pulseCharacterId !== null) {
    return `${parts.userId}|pulse:${parts.pulseCharacterId}|${parts.race.toLowerCase()}|${parts.myRace || ""}`;
  }
  const region = parts.region || "?";
  return `${parts.userId}|name:${parts.name.toLowerCase()}|region:${region}|${parts.race.toLowerCase()}|${parts.myRace || ""}`;
}

/**
 * Enrich an inbound ``LiveGameState`` envelope with
 * ``streamerHistory`` — the H2H, recent games, RIVAL/FAMILIAR tag
 * the post-game card carries. Called by the LiveGameBroker before
 * it fans the envelope out to overlay sockets and SSE.
 *
 * Cached for 5 minutes so the 1 Hz envelope cadence doesn't re-hit
 * Mongo for every tick of the same match. The first envelope of a
 * new opponent is a cache miss (~50 ms aggregation); every
 * subsequent tick is a cache hit (microseconds).
 *
 * When ``isFirstForGameKey`` is true the cache lookup is SKIPPED and
 * Mongo is queried directly — the result still gets cached for later
 * ticks of the same match. This is the post-2026-05-11 fix for the
 * "previous match's invalidate hadn't landed yet" race: the loading-
 * screen envelope for game N+1 used to hit a cache entry written
 * before game N was counted, and the voice readout spoke stale H2H
 * (e.g. "You're 2 and 0 against them" when the actual record was
 * already 1-6). Always-fresh on match start guarantees correctness.
 *
 * Returns the original envelope when there's nothing to enrich (no
 * opponent name / unknown opponent / no history).
 *
 * @param {{
 *   buildFromOpponentName: (
 *     userId: string,
 *     opponentName: string,
 *     opponentRace?: string,
 *     opponentPulseCharacterId?: string|number|null,
 *     myRace?: string,
 *     opponentToonHandle?: string|null,
 *     forecastContext?: {map?:unknown, region?:string}
 *   ) => Promise<object|null>,
 *   scoutingIdentities?: import('./scoutingIdentities').ScoutingIdentitiesService|null,
 * }} service the ``OverlayLiveService`` instance, used
 *   for its ``buildFromOpponentName`` method.
 * @param {Map<string, {payload: object|null, ts: number, gameKey?: string|null}>} cache
 *   The LRU cache map owned by the service.
 * @param {number} ttlMs
 * @param {number} maxSize
 * @param {string} userId
 * @param {LiveEnvelopeLike} envelope
 * @param {boolean} [isFirstForGameKey=false] when true, bypass the
 *   cache lookup and force a fresh Mongo query.
 * @param {LiveEnrichmentCoordinator|null} [coordinator]
 * @returns {Promise<object>}
 */
async function enrichEnvelope(
  service,
  cache,
  ttlMs,
  maxSize,
  userId,
  envelope,
  isFirstForGameKey = false,
  coordinator = null,
) {
  if (!userId || !envelope || typeof envelope !== "object") return envelope;
  const revisions = revisionsFor(cache), revision = revisions.get(userId);
  const opp = envelope.opponent;
  if (!opp || typeof opp !== "object") return envelope;
  const name = typeof opp.name === "string" ? opp.name.trim() : "";
  if (!name) return envelope;
  const race = typeof opp.race === "string" ? opp.race.trim() : "";
  const profile = opp.profile && typeof opp.profile === "object" ? opp.profile : null;
  // Guard against ``Number(null) === 0`` collapsing every
  // missing-id envelope into the same cache slot. Only treat the
  // Pulse id as present when the field was non-null AND the
  // numeric coercion produced a finite value.
  // The agent includes its best guess even when several namesakes tied.
  // Only a confident id (or a legacy profile without a confidence field)
  // may select an exact record, notes or the Pulse cache entry.
  const rawPcid = profile && (profile.confidence === undefined || profile.confidence === 1)
    ? profile.pulse_character_id : null;
  const pulseCharacterId =
    rawPcid !== null && rawPcid !== undefined
      && Number.isSafeInteger(Number(rawPcid)) && Number(rawPcid) > 0
      ? Number(rawPcid)
      : null;
  // Pull the raw toon_handle off the envelope so ``buildFromOpponentName``
  // can use it as the Tier B fallback when no Pulse character id was
  // resolved (or the opponents row has the toon_handle but no
  // ``pulseCharacterId`` yet). The agent stamps ``opp.toonHandle`` in
  // ``replay_pipeline._build_opponent``.
  const toonHandle =
    opp && typeof opp.toonHandle === "string" && opp.toonHandle.length > 0
      ? opp.toonHandle
      : null;
  // Agent 0.14.0+ carries the authoritative race on ``user.race``;
  // legacy envelopes fall back to the matching ``players[]`` row.
  // The streamer's race is what ``buildFromOppName`` needs for
  // matchup-scoped queries.
  const myRace = pickStreamerRace(envelope);
  const region = pickEnvelopeRegion(opp, profile);

  const gameKey = typeof envelope.gameKey === "string" ? envelope.gameKey : null;
  const baseKey = buildEnrichmentKey({
    userId,
    pulseCharacterId,
    name,
    race,
    region,
    myRace,
  }) + (toonHandle && pulseCharacterId === null ? `|toon:${toonHandle}` : "");
  const map = typeof envelope.map === "string" ? envelope.map.trim().slice(0, 200) : "";
  const mapKey = map ? `|map:${JSON.stringify(map)}` : "";
  const currentKey = () => baseKey + mapKey + (service.scoutingIdentities
    ? `|group:${JSON.stringify(service.scoutingIdentities.cacheKey(userId, pulseCharacterId === null ? null : String(pulseCharacterId), toonHandle))}` : "");
  const key = currentKey();
  const now = Date.now();
  // Loading may populate only the name key. A later resolved profile
  // must not reuse the previous game's Pulse entry or pending lookup.
  const hit = isFirstForGameKey ? null : cache.get(key);
  if (hit && hit.gameKey === gameKey && now - hit.ts < ttlMs) {
    // LRU touch.
    cache.delete(key);
    cache.set(key, hit);
    if (!hit.payload) return envelope;
    return { ...envelope, streamerHistory: hit.payload };
  }

  const compute = async () => {
    try {
      return await service.buildFromOpponentName(
        userId,
        name,
        race || undefined,
        pulseCharacterId,
        myRace || undefined,
        toonHandle,
        { map, ...(region ? { region } : {}) },
      );
    } catch {
      // Best-effort enrichment — never block the broker on a Mongo blip.
      return null;
    }
  };
  const coordinated = coordinator
    ? await coordinator.run(`${baseKey}${mapKey}|game:${JSON.stringify(gameKey)}|visibility:${revision.id}`, compute)
    : { admitted: true, value: await compute() };
  // Capacity shedding is deliberately not cached. A later 1 Hz tick can
  // retry after one of the bounded lanes becomes available.
  if (!coordinated.admitted) return envelope;
  if (!revisions.current(userId, revision)) return envelope;
  const history = coordinated.value;
  // Cache even null results so a Pulse-miss / unknown-opponent case
  // doesn't repeatedly hit the aggregation.
  cache.set(currentKey(), { payload: history || null, ts: now, gameKey });
  if (cache.size > maxSize) {
    // Drop the oldest entry (Map iteration order is insertion order).
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  if (!history) return envelope;
  return { ...envelope, streamerHistory: history };
}

/**
 * Identical-key single-flight plus a small process-wide admission lane for
 * live opponent enrichment. Without this, a slow first lookup spawned a new
 * history/detail aggregation on every 1 Hz agent envelope.
 */
class LiveEnrichmentCoordinator {
  /**
   * @param {{maxActive?: number, maxWaiters?: number, maxSubscribers?: number}} [opts]
   */
  constructor(opts = {}) {
    this.maxActive = Math.max(1, Number(opts.maxActive) || 2);
    this.maxWaiters = Math.max(0, Number(opts.maxWaiters) || 8);
    this.maxSubscribers = Math.max(1, Number(opts.maxSubscribers) || 32);
    this.active = 0;
    /** @type {Array<any>} */
    this.waiters = [];
    /** @type {Map<string, any>} */
    this.flights = new Map();
  }

  /** @param {string} key @param {() => Promise<any>} task */
  run(key, task) {
    const existing = this.flights.get(key);
    if (existing) {
      if (existing.subscribers >= this.maxSubscribers) {
        return Promise.resolve({ admitted: false, value: null });
      }
      existing.subscribers += 1;
      return existing.promise.finally(() => {
        existing.subscribers = Math.max(0, existing.subscribers - 1);
      });
    }
    if (this.active >= this.maxActive && this.waiters.length >= this.maxWaiters) {
      return Promise.resolve({ admitted: false, value: null });
    }
    /** @type {(value: {admitted: boolean, value: any}) => void} */
    let settle = () => {};
    const promise = new Promise((resolve) => { settle = resolve; });
    const flight = { key, task, settle, promise, subscribers: 1 };
    this.flights.set(key, flight);
    if (this.active < this.maxActive) this._start(flight);
    else this.waiters.push(flight);
    return promise.finally(() => {
      flight.subscribers = Math.max(0, flight.subscribers - 1);
    });
  }

  /** @param {any} flight */
  _start(flight) {
    this.active += 1;
    Promise.resolve()
      .then(flight.task)
      .then(
        (value) => flight.settle({ admitted: true, value }),
        () => flight.settle({ admitted: true, value: null }),
      )
      .finally(() => {
        if (this.flights.get(flight.key) === flight) {
          this.flights.delete(flight.key);
        }
        this.active = Math.max(0, this.active - 1);
        const next = this.waiters.shift();
        if (next) this._start(next);
      });
  }

  capacitySnapshot() {
    return {
      active: this.active,
      queued: this.waiters.length,
      flights: this.flights.size,
      maxActive: this.maxActive,
      maxWaiters: this.maxWaiters,
      maxSubscribers: this.maxSubscribers,
    };
  }
}

/**
 * Drop cached enrichment for one (userId, opponent) pair so the
 * NEXT pre-game scouting card includes the freshly-uploaded game
 * in its LAST GAMES list. Called from the games ingest path right
 * after a successful upsert — without this, a rematch against the
 * same opponent within the 5-minute cache window would render
 * scouting data missing the most recent encounter.
 *
 * Drops every entry that matches the (userId, name) prefix under
 * the region-keyed scheme AND any entry under the pulse-id scheme
 * when ``pulseCharacterId`` is supplied — so a server-switch
 * rematch against the same opponent flushes both schemes.
 *
 * @param {Map<string, any>} cache
 * @param {string} userId
 * @param {string} opponentName
 * @param {string|number|null} [pulseCharacterId]
 */
function invalidateEnrichmentForOpponent(cache, userId, opponentName, pulseCharacterId) {
  if (!userId || !opponentName) return;
  revisionsFor(cache).invalidate(userId);
  const namePrefix = `${userId}|name:${opponentName.toLowerCase()}|`;
  const pcid =
    pulseCharacterId !== undefined
      && pulseCharacterId !== null
      && Number.isFinite(Number(pulseCharacterId))
      ? Number(pulseCharacterId)
      : null;
  const pulsePrefix = pcid !== null ? `${userId}|pulse:${pcid}|` : null;
  for (const key of Array.from(cache.keys())) {
    if (key.startsWith(namePrefix)) {
      cache.delete(key);
      continue;
    }
    if (pulsePrefix !== null && key.startsWith(pulsePrefix)) {
      cache.delete(key);
    }
  }
}

module.exports = {
  canonicalLiveRace,
  pickStreamerRace,
  pickEnvelopeRegion,
  buildEnrichmentKey,
  enrichEnvelope,
  LiveEnrichmentCoordinator,
  invalidateEnrichmentForOpponent,
  invalidateEnrichmentForUser,
  invalidateAllEnrichment,
};
