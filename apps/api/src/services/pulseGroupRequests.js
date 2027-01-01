"use strict";

/**
 * PulseGroupRequests — the manners of asking SC2Pulse's
 * ``group/character/full`` endpoint on a person's behalf.
 *
 * SC2Pulse is a free, single-maintainer community service, so:
 *   - requests leave at least ``PACE_MS`` apart, whoever asked
 *   - two callers asking for the same thing share one request, from the
 *     moment the first of them has its turn reserved
 *   - one caller starts a bounded number of requests inside a bounded time,
 *     and is told "not now" rather than queued behind other callers
 *   - after a failed request nothing is sent for a while: a minute at
 *     first, doubling up to fifteen, or as long as SC2Pulse asks up to that.
 *     An answer that says nothing readable counts once several arrive in a row
 *   - a batch SC2Pulse rejects (HTTP 400: too many characters in the
 *     answer, or one value it cannot read) goes again in halves, and so
 *     does one whose answer has an entry nobody can read. What the
 *     caller's budget leaves over is asked for in halves next time, behind
 *     everything else, so one bad value never blocks the others
 */

const { PULSE_API_ROOT, fetchCharacterGroup } = require("./pulseCharacterRecords");

/**
 * The most values one request carries. Handles are longer than ids: 300
 * keep the request line near 5 kB. An answer holds at most 500 characters
 * and an account has a few, so 100 accounts fit.
 */
const MAX_BATCH = Object.freeze({ toonHandle: 300, accountId: 100 });
const MAX_REQUESTS_PER_CALL = 4;
// At most one request a second from this door, however many people ask.
const PACE_MS = 1100;
// How long one caller may go on starting requests. One it has started is
// waited for beyond that, until the request's own time limit.
const DEADLINE_MS = 6000;
const COOLDOWN_MS = 60 * 1000;
const MAX_COOLDOWN_MS = 15 * 60 * 1000;
// One 404 without an explanation, or one body that cannot be read, may be a
// hiccup. This many in a row mean the address or the format has changed.
const STRAY_LIMIT = 3;
// Finding one bad value takes a few rejections, with answers between them.
// This many with no answer at all mean SC2Pulse now rejects every request.
const REJECTED_LIMIT = 12;
// Values remembered from rejected batches. Forgetting them costs requests, nothing else.
const MAX_HALVED = 5000;
const NOOP_LOGGER = { warn: () => {} };

/**
 * @typedef {import("./pulseCharacterRecords").CharacterRecord} CharacterRecord
 * @typedef {import("./pulseCharacterRecords").GroupAnswer} GroupAnswer
 * @typedef {"toonHandle"|"accountId"} Parameter
 * @typedef {{left: number, until: number}} Budget the requests one caller may still start, and until when
 */

class PulseGroupRequests {
  /**
   * @param {{
   *   fetchImpl?: typeof fetch,
   *   now?: () => number,
   *   sleep?: (ms: number) => Promise<void>,
   *   logger?: { warn: Function },
   *   userAgent?: string,
   *   baseUrl?: string,
   *   paceMs?: number,
   *   deadlineMs?: number,
   *   maxBatchesPerCall?: number,
   * }} [opts]
   */
  constructor(opts = {}) {
    this.fetchImpl = opts.fetchImpl || globalThis.fetch;
    this.now = opts.now || (() => Date.now());
    this.sleep = opts.sleep || ((ms) => new Promise((resolve) => { setTimeout(resolve, ms); }));
    this.logger = opts.logger || NOOP_LOGGER;
    this.userAgent = opts.userAgent || "sc2tools.com barcode-account-lookup (+https://sc2tools.com)";
    this.baseUrl = (opts.baseUrl || PULSE_API_ROOT).replace(/\/+$/, "");
    this.paceMs = typeof opts.paceMs === "number" && opts.paceMs >= 0 ? opts.paceMs : PACE_MS;
    this.deadlineMs = typeof opts.deadlineMs === "number" && opts.deadlineMs > 0 ? opts.deadlineMs : DEADLINE_MS;
    this.maxPerCall = typeof opts.maxBatchesPerCall === "number" && opts.maxBatchesPerCall > 0
      ? opts.maxBatchesPerCall : MAX_REQUESTS_PER_CALL;
    this.nextCallAt = 0;
    this.pausedUntil = 0;
    this.failures = 0;
    this.strays = 0;
    this.rejected = 0;
    /** @type {Map<string, Promise<GroupAnswer|null>>} requests waiting or on their way, by what they ask */
    this.inflight = new Map();
    /** @type {Map<string, number>} values from rejected batches, and how many of them may go together next */
    this.halved = new Map();
  }

  /** @returns {Budget} what one caller may spend from now */
  budget() {
    return { left: this.maxPerCall, until: this.now() + this.deadlineMs };
  }

  /**
   * Ask for ``values`` in as few requests as SC2Pulse takes them in.
   * ``done`` receives every answered batch with its characters, and a value
   * that is rejected or unreadable on its own with ``null``. What could not
   * be asked for (no budget, no time, an outage) is skipped and left for a
   * later call.
   *
   * It always ends: each round settles a batch, halves it, or stops.
   *
   * Example: ``split("toonHandle", ["2-S2-1-5550001"], requests.budget(), done)``.
   *
   * @param {Parameter} parameter
   * @param {string[]} values
   * @param {Budget} budget
   * @param {(batch: string[], characters: CharacterRecord[]|null) => void|Promise<void>} done
   * @returns {Promise<void>}
   */
  async split(parameter, values, budget, done) {
    const sizeOf = (/** @type {string} */ value) => this.halved.get(`${parameter}:${value}`) || MAX_BATCH[parameter];
    let waiting = [...new Set(values)];
    while (waiting.length > 0) {
      // In the order given, except that values from a rejected batch come last.
      const size = Math.max(...waiting.map(sizeOf));
      const batch = waiting.filter((value) => sizeOf(value) === size).slice(0, size);
      const answer = await this._ask(parameter, batch, budget);
      if (!answer || (!answer.records && answer.status !== 400)) return;
      const characters = answer.records && answer.isWhole ? answer.records : null;
      if (!characters && batch.length > 1) {
        this._halve(parameter, batch);
        continue;
      }
      const settled = new Set(batch);
      for (const value of batch) this.halved.delete(`${parameter}:${value}`);
      waiting = waiting.filter((value) => !settled.has(value));
      await done(batch, characters);
    }
  }

  /** @private @param {Parameter} parameter @param {string[]} batch one SC2Pulse rejected */
  _halve(parameter, batch) {
    if (this.halved.size + batch.length > MAX_HALVED) this.halved.clear();
    for (const value of batch) this.halved.set(`${parameter}:${value}`, Math.ceil(batch.length / 2));
  }

  /**
   * One request under the shared pace, or ``null`` when this caller may
   * not start it: its request budget is spent, its turn would come after
   * its time is up, or requests are paused after a failure. An identical
   * request already waiting or on its way is shared and costs nothing.
   *
   * @private
   * @param {Parameter} parameter
   * @param {string[]} values
   * @param {Budget} budget
   * @returns {Promise<GroupAnswer|null>}
   */
  async _ask(parameter, values, budget) {
    const key = `${parameter}=${[...values].sort().join(",")}`;
    const shared = this.inflight.get(key);
    if (shared) return shared;
    const now = this.now();
    const slot = Math.max(now, this.nextCallAt);
    if (budget.left <= 0 || now < this.pausedUntil || slot > budget.until) return null;
    budget.left -= 1;
    this.nextCallAt = slot + this.paceMs;
    const request = this._send(parameter, values, slot - now).finally(() => { this.inflight.delete(key); });
    this.inflight.set(key, request);
    return request;
  }

  /**
   * Wait for the reserved turn, then send. A failure while this one
   * waited pauses it too: it is dropped, not sent late.
   *
   * @private
   * @param {Parameter} parameter
   * @param {string[]} values
   * @param {number} waitMs
   * @returns {Promise<GroupAnswer|null>}
   */
  async _send(parameter, values, waitMs) {
    if (waitMs > 0) await this.sleep(waitMs);
    if (this.now() < this.pausedUntil) return null;
    const client = { fetchImpl: this.fetchImpl, baseUrl: this.baseUrl, userAgent: this.userAgent, logger: this.logger };
    return this._settle(await fetchCharacterGroup(client, parameter, values));
  }

  /**
   * Pause all requests after one that failed; clear the counts after one
   * that was answered. A rejection (400), a 404 without an explanation and
   * a body that cannot be read are let through until too many arrive with
   * no answer between them. A rejection also shows the address still works,
   * so it starts the count of the other two again. A list with an entry
   * that cannot be read counts like a rejection.
   *
   * @private
   * @param {GroupAnswer} answer
   * @returns {GroupAnswer}
   */
  _settle(answer) {
    if (answer.records && answer.isWhole) {
      this.failures = 0;
      this.strays = 0;
      this.rejected = 0;
      return answer;
    }
    const { status, retryAfterMs = 0 } = answer.records ? { status: 400 } : answer;
    if (status === 400) {
      this.strays = 0;
      this.rejected += 1;
      if (this.rejected < REJECTED_LIMIT) return answer;
    } else if (status === 404 || (status !== null && status < 300)) {
      this.strays += 1;
      if (this.strays < STRAY_LIMIT) return answer;
    }
    this.failures += 1;
    const backoff = Math.min(MAX_COOLDOWN_MS, COOLDOWN_MS * 2 ** (this.failures - 1));
    this.pausedUntil = this.now() + Math.max(backoff, retryAfterMs);
    return answer;
  }
}

module.exports = {
  PulseGroupRequests, PACE_MS, DEADLINE_MS, COOLDOWN_MS, MAX_COOLDOWN_MS, STRAY_LIMIT, REJECTED_LIMIT, MAX_BATCH, MAX_HALVED,
};
