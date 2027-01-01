"use strict";

/**
 * Cloud-side SC2Pulse resolver.
 *
 * Recovers an opponent's canonical SC2Pulse character id from a
 * Battle.net toon handle, so the cloud's backfill cron and any
 * server-side enrichment work without the agent in the loop.
 *
 * The handle is asked for directly first: ``group/character/full
 * ?toonHandle=…`` answers with the exact character in one request,
 * whatever it is called. That matters most for barcodes, where a name
 * search returns hundreds of accounts sharing one spelling. Only when
 * SC2Pulse answers that request with something unreadable, and the name
 * is not a barcode, does the resolver fall back to the older flow ported
 * from ``reveal-sc2-opponent-main/core/pulse_resolver.py``: a name search
 * in the current season, then one ``/teams`` request per namesake until
 * the Battle.net id matches. A name with more than ``MAX_NAMESAKES``
 * namesakes is left alone.
 *
 * When SC2Pulse is down or busy it is left alone instead: nothing is
 * asked for a minute, or for as long as its ``Retry-After`` says, and the
 * misses of that time are not remembered.
 *
 * An id stored before handles were asked for directly can be another
 * player's. ``confirm`` asks again, past every cache, whose handles they are.
 *
 *   parseToonHandle("1-S2-1-7301001")  →  { region: 1, realm: 1, bnid: 7301001 }
 *   resolver.resolve({
 *     toonHandle: "1-S2-1-7301001",
 *     displayName: "Nimbus",
 *   })  →  Promise<string|null>
 *   resolver.confirm(["1-S2-1-7301001"])  →  Promise<Map<string, CharacterOfHandle>>
 *
 * Real outbound HTTP. No mocks, no stubs, no synthetic ids. The
 * external base URL is configurable for tests via
 * ``buildPulseResolver({ baseUrl })``; the production caller leaves
 * it on the SC2Pulse production endpoint.
 *
 * Caching policy mirrors the Python resolver but with explicit
 * TTLs:
 *   * Positive cache: 24 h (the canonical character id for a given
 *     toon doesn't change inside a season).
 *   * Negative cache: 30 m (so a player who appears on SC2Pulse a
 *     few minutes after their first ranked game gets retried
 *     instead of being permanently blackholed by an outage that
 *     happened to coincide with their first replay).
 *   * Per-region season-id cache: 6 h (seasons roll quarterly).
 *
 * Rate-limit handling: respects ``Retry-After`` on 429, falls back
 * to exponential backoff (2 s, 4 s) for one retry on any 5xx /
 * network failure. Hard per-call timeout via
 * ``SC2TOOLS_API_PULSE_TIMEOUT_SEC`` (default 8 s).
 */

const { fetchCharacterGroup, TOON_RE } = require("./pulseCharacterRecords");
const { MAX_BATCH } = require("./pulseGroupRequests");
const { isBarcodeName } = require("../util/barcodeName");

const PULSE_API_ROOT = "https://sc2pulse.nephest.com/sc2/api";
const QUEUE_1V1 = "LOTV_1V1";
/** @type {Readonly<Record<number, string>>} */
const REGION_CODE_TO_NAME = Object.freeze({
  1: "US", 2: "EU", 3: "KR", 5: "CN",
});
const USER_AGENT = "sc2tools-api-pulse-resolver/1";
const HARD_RETRIES = 2;
const BACKOFF_MS = [2000, 4000, 8000];
const POSITIVE_TTL_MS = 24 * 60 * 60 * 1000;
const NEGATIVE_TTL_MS = 30 * 60 * 1000;
const SEASON_TTL_MS = 6 * 60 * 60 * 1000;
const LRU_MAX_ENTRIES = 5000;
const DEFAULT_TIMEOUT_MS = 8000;
// The name search reads one roster per namesake. A name shared by more
// characters than this is left alone.
const MAX_NAMESAKES = 10;
// How long SC2Pulse is left alone after it failed or refused to answer.
const OUTAGE_PAUSE_MS = 60 * 1000;
const REFUSALS = new Set([401, 403, 408, 429]);
// Finding the one value a batch is rejected for takes a few requests, with
// answers between them. So many rejections in a row are a refusal.
const REJECTED_LIMIT = 6;

/**
 * @typedef {{ id: string|null, revealedName: string }} CharacterOfHandle what SC2Pulse says of one handle:
 *   the character's id, or null when it has no character with the handle, and the nickname of the pro
 *   profile on the account: ``""`` when there is none, or SC2Pulse withholds the account
 */

/**
 * Ask SC2Pulse which characters have exactly these Battle.net handles.
 *
 * Each of the ``answers`` is final. A handle without one could not be
 * settled: the request failed, or an entry of the answer cannot be read
 * and may be about this handle. ``pauseMs`` says how long to leave
 * SC2Pulse alone, because it is down, busy or refuses; 0 means it did
 * answer, so the name search may still be tried. ``isRejected`` says that
 * it did not take the batch, or not all of its answer can be read, and a
 * smaller batch may do better.
 *
 * Example: ``resolveExact(client, ["1-S2-1-7301001"])`` →
 * ``{ answers: Map(1) {"1-S2-1-7301001" => {id: "640001", revealedName: ""}}, pauseMs: 0, isRejected: false }``.
 *
 * @param {{fetchImpl: typeof fetch, baseUrl: string, userAgent: string, logger: {info: Function, warn: Function}, timeoutMs: number}} client
 * @param {string[]} handles
 * @returns {Promise<{answers: Map<string, CharacterOfHandle>, pauseMs: number, isRejected: boolean}>}
 */
async function resolveExact(client, handles) {
  const answer = await fetchCharacterGroup(client, "toonHandle", handles);
  if (!answer.records) {
    const { status, retryAfterMs: asked = 0 } = answer;
    const isOutage = status === null || status >= 500 || REFUSALS.has(status);
    return { answers: new Map(), pauseMs: isOutage ? Math.max(OUTAGE_PAUSE_MS, asked) : 0, isRejected: status === 400 };
  }
  const known = new Map(answer.records.map((record) => [record.toonHandle, record]));
  const settled = handles.filter((handle) => answer.isWhole || known.has(handle));
  const answers = new Map(settled.map((handle) => {
    const record = known.get(handle);
    const name = record && record.accountTag !== "hidden" ? record.proNickname : null;
    return [handle, { id: record ? record.pulseCharacterId : null, revealedName: name || "" }];
  }));
  const found = handles.filter((handle) => known.has(handle)).length;
  // No handle or id here: these lines say how the lookup went, not for whom.
  if (found > 0) client.logger.info({ asked: handles.length, found }, "pulse_resolver_resolved_exact");
  if (!answer.isWhole) client.logger.warn({ asked: handles.length, found }, "pulse_resolver_unreadable_entry");
  return { answers, pauseMs: 0, isRejected: !answer.isWhole && handles.length > 1 };
}

/**
 * Build a resolver bound to the given fetch implementation. The
 * returned object carries its own LRU caches, so callers should
 * keep one shared instance for the lifetime of the process to
 * benefit from cross-request memoization.
 *
 * @param {{
 *   fetchImpl?: typeof fetch,
 *   logger?: import('pino').Logger,
 *   baseUrl?: string,
 *   timeoutMs?: number,
 *   directory?: import('./pulseDirectory').PulseDirectoryService | null,
 * }} [opts]
 */
function buildPulseResolver(opts = {}) {
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    throw new Error("buildPulseResolver: fetch implementation required");
  }
  const logger = opts.logger || NOOP_LOGGER;
  // Global, cross-user resolution cache. When supplied, a toon already
  // resolved by ANY user (or a prior boot of this process) is served
  // from the shared ``pulse_accounts`` collection instead of re-running
  // the SC2Pulse search — that's what makes the second user's opponent
  // profile fill instantly. Optional so the unit suite (which builds
  // the resolver with just a fetch stub) keeps working unchanged.
  const directory = opts.directory || null;
  const baseUrl = (opts.baseUrl || PULSE_API_ROOT).replace(/\/+$/, "");
  const timeoutMs = clampTimeoutMs(opts.timeoutMs);
  const lookupCache = new LruCache(LRU_MAX_ENTRIES);
  const seasonCache = new LruCache(8); // one entry per region, max
  // Singleflight: collapse concurrent lookups of the same toon onto
  // one outbound resolver invocation. Without this a backfill batch
  // that hits the same toon twice (e.g. a user with two clan-tag
  // variants of the same opponent) would double-call SC2Pulse.
  /** @type {Map<string, Promise<string|null>>} */
  const inFlight = new Map();
  let pausedUntil = 0;
  let rejectedInARow = 0;

  /**
   * Resolve a toon → pulseCharacterId. ``forceRefresh: true`` skips
   * both caches so the backfill cron can recover from a stale miss.
   * Never throws — a transient error is logged and surfaced as
   * ``null`` so the caller's row keeps the toon-only fallback.
   *
   * @param {{
   *   toonHandle: string,
   *   displayName?: string,
   *   forceRefresh?: boolean,
   * }} args
   * @returns {Promise<string|null>}
   */
  async function resolve(args) {
    const toonHandle = typeof args.toonHandle === "string"
      ? args.toonHandle.trim()
      : "";
    const displayName = typeof args.displayName === "string"
      ? args.displayName.trim()
      : "";
    if (!toonHandle) return null;
    const parsed = parseToonHandle(toonHandle);
    if (!parsed) return null;
    if (!args.forceRefresh) {
      const cached = lookupCache.get(toonHandle);
      if (cached) {
        if (cached.expiresAt > Date.now()) {
          return cached.value;
        }
        lookupCache.delete(toonHandle);
      }
    }
    const key = `${toonHandle}|${displayName.toLowerCase()}|${args.forceRefresh ? "f" : "c"}`;
    const existing = inFlight.get(key);
    if (existing) return existing;
    const promise = (async () => {
      try {
        // Shared cross-user cache: a positive resolution from any user
        // (or a previous process) short-circuits the SC2Pulse search.
        // Consulted even on ``forceRefresh`` — that flag exists to
        // bypass THIS process's negative LRU after a stuck miss, not to
        // re-pull work another user already completed. The directory
        // only serves positive hits, so a genuine miss still falls
        // through to the live resolve below.
        if (directory) {
          const shared = await safeDirectoryGet(directory, toonHandle, logger);
          if (shared) {
            lookupCache.set(toonHandle, {
              value: shared,
              expiresAt: Date.now() + POSITIVE_TTL_MS,
            });
            return shared;
          }
        }
        const result = await doResolve(parsed, displayName);
        // Nothing was learned: the next call gets another shot.
        if (result === undefined) return null;
        rememberHere(toonHandle, result);
        // Write-through so the NEXT user who faces this opponent reuses
        // the resolution instead of re-hitting SC2Pulse. Best-effort.
        if (directory && result !== null) {
          await safeDirectoryPut(directory, {
            toonHandle,
            pulseCharacterId: result,
            displayName,
          }, logger);
        }
        return result;
      } finally {
        inFlight.delete(key);
      }
    })();
    inFlight.set(key, promise);
    return promise;
  }

  /** @param {string} toonHandle @param {string|null} id keep an answer for this process */
  function rememberHere(toonHandle, id) {
    lookupCache.set(toonHandle, { value: id, expiresAt: Date.now() + (id === null ? NEGATIVE_TTL_MS : POSITIVE_TTL_MS) });
  }

  /**
   * Ask SC2Pulse now which characters have these handles, whatever is
   * remembered about them, and put the answers in place of what is. A batch
   * it rejects goes again in halves, so that one handle it does not take
   * costs no other its answer. So do the handles left open by an answer with
   * an entry nobody can read.
   *
   * @param {string[]} toonHandles
   * @returns {Promise<Map<string, CharacterOfHandle>>} by handle. One that SC2Pulse could not be asked
   *   about, or gave no readable answer for, is left out: nothing was learned about it
   */
  async function confirm(toonHandles) {
    /** @type {Map<string, CharacterOfHandle>} */
    const confirmed = new Map();
    // One handle SC2Pulse cannot read would spoil the answer for all the others.
    const askable = [...new Set(toonHandles)].filter((handle) => TOON_RE.test(handle));
    /** @type {string[][]} */
    const batches = [];
    for (let i = 0; i < askable.length; i += MAX_BATCH.toonHandle) batches.push(askable.slice(i, i + MAX_BATCH.toonHandle));
    for (const batch of batches) {
      const { answers, isRejected } = await ask(batch);
      if (isRejected && batch.length > 1) {
        const open = batch.filter((handle) => !answers.has(handle)), half = Math.ceil(open.length / 2);
        batches.push(...[open.slice(0, half), open.slice(half)].filter((part) => part.length > 0));
      }
      for (const [toonHandle, answer] of answers) {
        confirmed.set(toonHandle, answer);
        rememberHere(toonHandle, answer.id);
        if (!directory) continue;
        if (answer.id === null) await directory.forgetResolution(toonHandle);
        else await safeDirectoryPut(directory, { toonHandle, pulseCharacterId: answer.id }, logger);
      }
    }
    return confirmed;
  }

  /** @returns {boolean} whether SC2Pulse is being left alone after an outage, so that nothing is asked */
  function isPaused() {
    return Date.now() < pausedUntil;
  }

  /**
   * One request for the handles, unless SC2Pulse is being left alone.
   *
   * @param {string[]} handles
   * @returns {Promise<{answers: Map<string, CharacterOfHandle>, isRejected: boolean}>}
   */
  async function ask(handles) {
    if (isPaused()) return { answers: new Map(), isRejected: false };
    const client = { fetchImpl, baseUrl, userAgent: USER_AGENT, logger, timeoutMs };
    const { answers, pauseMs, isRejected } = await resolveExact(client, handles);
    rejectedInARow = isRejected ? rejectedInARow + 1 : 0;
    const pause = rejectedInARow >= REJECTED_LIMIT ? OUTAGE_PAUSE_MS : pauseMs;
    // Another request's answer may have asked for a longer pause.
    if (pause > 0) pausedUntil = Math.max(pausedUntil, Date.now() + pause);
    return { answers, isRejected };
  }

  /**
   * The id, null for a miss worth remembering, or undefined when SC2Pulse
   * could not be asked and nothing was learned.
   *
   * @param {{ region: number, realm: number, bnid: number }} parsed
   * @param {string} displayName
   * @returns {Promise<string|null|undefined>}
   */
  async function doResolve(parsed, displayName) {
    const { region, realm, bnid } = parsed;
    const handle = `${region}-S2-${realm}-${bnid}`;
    const exact = (await ask([handle])).answers.get(handle);
    if (exact) return exact.id;
    if (isPaused()) return undefined;
    // A barcode spelling is shared by hundreds of accounts: searching for
    // it costs a request per namesake and can settle on the wrong one.
    if (isBarcodeName(displayName)) return null;
    const seasonId = await getLatestSeason(region);
    if (seasonId === null) {
      // Transient outage during the season lookup — surface a miss
      // but DON'T cache it; the next call gets another shot.
      return undefined;
    }
    if (!displayName) {
      // The advanced search endpoint requires a name term. Empty
      // display names happen for opponents whose row only had a
      // toon. Without something to search for we can't produce a
      // candidate list; treat as a cacheable miss.
      return null;
    }
    const candidates = await searchCandidates({ region, seasonId, name: displayName });
    if (!Array.isArray(candidates) || candidates.length === 0 || candidates.length > MAX_NAMESAKES) return null;
    for (const cid of candidates) {
      const cidInt = Number.parseInt(String(cid), 10);
      if (!Number.isFinite(cidInt) || cidInt <= 0) continue;
      if (await isCharacter(cidInt, parsed)) {
        const resolvedId = String(cidInt);
        logger.info(
          { region, pulseCharacterId: resolvedId },
          "pulse_resolver_resolved",
        );
        return resolvedId;
      }
    }
    return null;
  }

  /**
   * @param {number} region
   * @returns {Promise<number|null>}
   */
  async function getLatestSeason(region) {
    const cached = seasonCache.get(region);
    if (cached && cached.expiresAt > Date.now()) return cached.value;
    const body = await fetchJson(`${baseUrl}/season/list/all`);
    const regionName = REGION_CODE_TO_NAME[region];
    if (!Array.isArray(body) || !regionName) return null;
    let best = null;
    for (const entry of body) {
      if (!entry || typeof entry !== "object") continue;
      const r = typeof entry.region === "string" ? entry.region.toUpperCase() : "";
      if (r !== regionName.toUpperCase()) continue;
      const bnid = entry.battlenetId;
      if (typeof bnid === "number" && (best === null || bnid > best)) {
        best = bnid;
      }
    }
    if (best !== null) {
      seasonCache.set(region, {
        value: best,
        expiresAt: Date.now() + SEASON_TTL_MS,
      });
    }
    return best;
  }

  /**
   * @param {{ region: number, seasonId: number, name: string }} args
   * @returns {Promise<unknown[]>}
   */
  async function searchCandidates({ region, seasonId, name }) {
    const regionName = REGION_CODE_TO_NAME[region];
    if (!regionName) return [];
    const url =
      `${baseUrl}/character/search/advanced`
      + `?season=${encodeURIComponent(String(seasonId))}`
      + `&region=${encodeURIComponent(regionName)}`
      + `&queue=${encodeURIComponent(QUEUE_1V1)}`
      + `&name=${encodeURIComponent(name)}`
      + `&caseSensitive=true`;
    const body = await fetchJson(url);
    return Array.isArray(body) ? body : [];
  }

  /**
   * Whether a namesake is the character with this handle. The search gives
   * bare ids, so its teams are read. They hold its team mates too, and a
   * team mate with the handle is not the namesake.
   *
   * @param {number} candidateId
   * @param {{ region: number, realm: number, bnid: number }} parsed
   * @returns {Promise<boolean>}
   */
  async function isCharacter(candidateId, { region, realm, bnid }) {
    const body = await fetchJson(
      `${baseUrl}/character/${encodeURIComponent(String(candidateId))}/teams`,
    );
    if (!Array.isArray(body)) return false;
    return body.flatMap((team) => (Array.isArray(team?.members) ? team.members : [])).some((member) => {
      const ch = member?.character || {};
      return ch.id === candidateId && ch.battlenetId === bnid && ch.realm === realm
        && String(ch.region).toUpperCase() === REGION_CODE_TO_NAME[region];
    });
  }

  /**
   * GET ``url`` and return parsed JSON, or null on any failure.
   * Retries network errors / 5xx / 429 with exponential backoff;
   * 4xx (other than 408 / 429) are permanent and short-circuit.
   *
   * @param {string} url
   * @returns {Promise<any|null>}
   */
  async function fetchJson(url) {
    let lastErr = null;
    for (let attempt = 0; attempt < HARD_RETRIES; attempt += 1) {
      const ctl = new AbortController();
      const timeoutHandle = setTimeout(() => ctl.abort(), timeoutMs);
      try {
        logger.debug({ url, attempt }, "pulse_resolver_fetch");
        const res = await fetchImpl(url, {
          method: "GET",
          headers: {
            accept: "application/json",
            "user-agent": USER_AGENT,
          },
          signal: ctl.signal,
        });
        if (res.status === 429) {
          const wait = retryAfterMs(res, attempt);
          logger.debug({ url, status: 429, wait }, "pulse_resolver_rate_limited");
          await sleep(wait);
          continue;
        }
        if (res.status >= 500) {
          await sleep(BACKOFF_MS[attempt] || 8000);
          continue;
        }
        if (res.status >= 400) {
          // Non-retriable client error (404 on a removed character,
          // 400 on a malformed query). Surface as null so the
          // caller treats it as a miss.
          logger.debug({ url, status: res.status }, "pulse_resolver_client_error");
          return null;
        }
        const text = await res.text();
        if (!text) return null;
        try {
          return JSON.parse(text);
        } catch (err) {
          logger.warn({ url, err }, "pulse_resolver_parse_failed");
          return null;
        }
      } catch (err) {
        lastErr = err;
        const isLast = attempt === HARD_RETRIES - 1;
        if (isLast) break;
        await sleep(BACKOFF_MS[attempt] || 8000);
      } finally {
        clearTimeout(timeoutHandle);
      }
    }
    logger.warn(
      { url, err: lastErr && /** @type {{ message?: unknown }} */ (lastErr).message },
      "pulse_resolver_fetch_failed",
    );
    return null;
  }

  return {
    resolve,
    confirm,
    isPaused,
    parseToonHandle,
    /** @internal — exposed for tests */
    _internal: { lookupCache, seasonCache },
  };
}

/**
 * Split ``"1-S2-1-267727"`` into ``{ region, realm, bnid }`` or
 * return null on a malformed / unsupported handle. Matches the
 * Python resolver's behaviour exactly so server- and agent-side
 * resolvers accept the same inputs.
 *
 * @param {string|null|undefined} toon
 * @returns {{ region: number, realm: number, bnid: number } | null}
 */
function parseToonHandle(toon) {
  if (typeof toon !== "string") return null;
  const parts = toon.trim().split("-");
  if (parts.length !== 4 || parts[1].toUpperCase() !== "S2") return null;
  const region = Number.parseInt(parts[0], 10);
  const realm = Number.parseInt(parts[2], 10);
  const bnid = Number.parseInt(parts[3], 10);
  if (!Number.isFinite(region) || !Number.isFinite(realm) || !Number.isFinite(bnid)) {
    return null;
  }
  if (!REGION_CODE_TO_NAME[region] || bnid <= 0) return null;
  return { region, realm, bnid };
}

/**
 * @param {number} [raw]
 * @returns {number}
 */
function clampTimeoutMs(raw) {
  const envRaw = (process.env.SC2TOOLS_API_PULSE_TIMEOUT_SEC || "").trim();
  if (envRaw) {
    const n = Number.parseFloat(envRaw);
    if (Number.isFinite(n) && n > 0) return Math.floor(n * 1000);
  }
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return Math.floor(raw);
  }
  return DEFAULT_TIMEOUT_MS;
}

/**
 * @param {Response} res
 * @param {number} attempt
 * @returns {number}
 */
function retryAfterMs(res, attempt) {
  const header = res.headers && typeof res.headers.get === "function"
    ? res.headers.get("retry-after")
    : null;
  if (header) {
    const seconds = Number.parseFloat(header);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.min(60_000, Math.floor(seconds * 1000));
    }
    const date = Date.parse(header);
    if (Number.isFinite(date)) {
      return Math.max(0, Math.min(60_000, date - Date.now()));
    }
  }
  return BACKOFF_MS[attempt] || 8000;
}

/** @param {number} ms @returns {Promise<void>} */
function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Read a positive shared resolution without ever letting a directory
 * fault escape into the resolve path — a cache miss and a cache error
 * are indistinguishable to the caller (both fall through to the live
 * SC2Pulse resolve).
 *
 * @param {import('./pulseDirectory').PulseDirectoryService} directory
 * @param {string} toonHandle
 * @param {{ warn: Function }} logger
 * @returns {Promise<string|null>}
 */
async function safeDirectoryGet(directory, toonHandle, logger) {
  try {
    return await directory.getFreshResolution(toonHandle);
  } catch (err) {
    logger.warn({ err, toonHandle }, "pulse_resolver_directory_get_failed");
    return null;
  }
}

/**
 * Write-through a resolution to the shared cache, swallowing errors.
 *
 * @param {import('./pulseDirectory').PulseDirectoryService} directory
 * @param {{ toonHandle: string, pulseCharacterId: string, displayName?: string }} args
 * @param {{ warn: Function }} logger
 * @returns {Promise<void>}
 */
async function safeDirectoryPut(directory, args, logger) {
  try {
    await directory.recordResolution(args);
  } catch (err) {
    logger.warn({ err, toonHandle: args.toonHandle }, "pulse_resolver_directory_put_failed");
  }
}

/**
 * Tiny LRU bounded by entry count. Suitable for in-process
 * memoization where the working set is small and we don't want a
 * dedicated dependency.
 */
class LruCache {
  /** @param {number} max */
  constructor(max) {
    this.max = Math.max(1, max | 0);
    /** @type {Map<any, any>} */
    this.map = new Map();
  }
  /** @param {any} key @returns {any} */
  get(key) {
    if (!this.map.has(key)) return undefined;
    const v = this.map.get(key);
    this.map.delete(key);
    this.map.set(key, v);
    return v;
  }
  /** @param {any} key @param {any} value */
  set(key, value) {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, value);
    if (this.map.size > this.max) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
    }
  }
  /** @param {any} key */
  delete(key) {
    this.map.delete(key);
  }
  clear() {
    this.map.clear();
  }
}

const NOOP_LOGGER = {
  info: () => {},
  warn: () => {},
  error: () => {},
  debug: () => {},
  trace: () => {},
  fatal: () => {},
  child: () => NOOP_LOGGER,
};

module.exports = {
  buildPulseResolver,
  parseToonHandle,
  // Exported for tests.
  __internal: { LruCache, retryAfterMs, clampTimeoutMs, MAX_NAMESAKES, OUTAGE_PAUSE_MS, REJECTED_LIMIT },
};
