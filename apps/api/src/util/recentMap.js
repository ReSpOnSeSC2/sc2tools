"use strict";

const DEFAULT_MAX = 5000;

/**
 * A bounded in-memory map whose entries expire: for answers that were
 * learned recently and can be learned again. When it is full the oldest
 * entry makes room. ``null`` is a value like any other, so "asked, and there
 * was nothing" can be told from "never asked".
 *
 * Example: ``const seen = new RecentMap({ ttlMs: 60000 }); seen.set("a", null)``
 * → ``seen.has("a") === true``, and a minute later ``false``.
 *
 * @template V
 */
class RecentMap {
  /** @param {{ttlMs: number, max?: number, now?: () => number}} opts */
  constructor({ ttlMs, max = DEFAULT_MAX, now = () => Date.now() }) {
    this.ttlMs = ttlMs;
    this.max = max;
    this.now = now;
    /** @type {Map<string, {value: V, at: number}>} oldest first */
    this.entries = new Map();
  }

  /** @param {string} key @returns {V|undefined} the value, or undefined when absent or expired */
  get(key) {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (this.now() - entry.at < this.ttlMs) return entry.value;
    this.entries.delete(key);
    return undefined;
  }

  /** @param {string} key @returns {boolean} */
  has(key) {
    return this.get(key) !== undefined;
  }

  /** @param {string} key @param {V} value anything but undefined */
  set(key, value) {
    this.entries.delete(key);
    this.entries.set(key, { value, at: this.now() });
    if (this.entries.size > this.max) this.entries.delete(/** @type {string} */ (this.entries.keys().next().value));
  }
}

module.exports = { RecentMap };
