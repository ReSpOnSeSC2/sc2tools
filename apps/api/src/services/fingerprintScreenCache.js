"use strict";

const { PackedProfile } = require("./fingerprintIndex");
const { newFingerprint } = require("./opponentRaceFingerprint");

/** @typedef {ReturnType<typeof newFingerprint>} Fingerprint */
/** @typedef {import("./opponentRaceComparison").Profile} Profile */
/** @typedef {import("./fingerprintIndex").Entry} Entry */
/** @typedef {Pick<Fingerprint, "layout"|"routines"|"assignmentTiming">} Survey */
/** @typedef {{keys:string[], bytes:number}} Dictionary */
/** @typedef {{data:Uint32Array, dictionary:Dictionary}} Compiled */

const shape = newFingerprint();
const HISTOGRAMS = /** @type {const} */ (["first", "setup", "order", "saves", "swaps"]);
const BUDGET = 60 * 1024 * 1024;
const COMBINED_LIMIT = 112 * 1024 * 1024;
const TOO_LARGE = Symbol("profile too large");

// The database codec optimizes storage. For the inner loop we need just
// the fields consumed by crossMatch and the population/routine surveys.
// Compile those once in process. No persisted format, private replay
// samples, labels, approximate hashes or query-dependent scores.
class Writer {
  constructor() {
    // Reuse one bounded scratch page for all profiles in a warmup.
    this.words = new Uint32Array(65536);
    this.view = new DataView(this.words.buffer);
    this.offset = 0;
    this.ids = new Map();
    /** @type {Dictionary} */
    this.dictionary = { keys: [], bytes: 0 };
  }

  /** @param {number} value */
  word(value) {
    if (this.offset === this.words.length || value !== (value >>> 0)) throw TOO_LARGE;
    this.words[this.offset++] = value;
  }

  /** @param {number} value */
  number(value) {
    if (this.offset + 2 > this.words.length) throw TOO_LARGE;
    this.view.setFloat64(this.offset * 4, value, true);
    this.offset += 2;
  }

  /** @param {string} key */
  text(key) {
    let index = this.ids.get(key);
    if (index === undefined) {
      index = this.dictionary.keys.length;
      this.ids.set(key, index);
      this.dictionary.keys.push(key);
      this.dictionary.bytes += 48 + (/[\u0100-\uffff]/.test(key) ? 2 : 1) * key.length;
    }
    this.word(index);
  }

  /** Bit masks omit only literal zero words. Preserve the original bits
   * of every float (including negative zero) and every unsigned count.
   * @param {Float32Array|Uint32Array} array */
  channel(array) {
    const values = new Uint32Array(array.buffer, array.byteOffset, array.length);
    for (let i = 0; i < values.length; i += 32) {
      const at = this.offset;
      this.word(0);
      const end = Math.min(i + 32, values.length);
      for (let j = i; j < end; j++) {
        if (!values[j]) continue;
        this.words[at] |= 1 << (j - i);
        this.word(values[j]);
      }
    }
  }

  /** @param {Profile["layout"]} rows */
  layout(rows) {
    this.word(rows.size);
    for (const [name, slots] of rows) {
      this.text(name);
      this.word(slots.size);
      for (const [slot, row] of slots) {
        this.word(slot);
        this.word(row.games);
        this.word(row.timed === undefined ? 0 : row.timed + 1);
        this.numbers(row.times);
      }
    }
  }

  /** @param {number[]} values */
  numbers(values) {
    this.word(values.length);
    for (const value of values) this.number(value);
  }

  /** @param {Profile} p */
  profile(p) {
    this.word(p.games);
    this.word(p.measured);
    this.channel(p.vector);
    this.channel(p.counts);
    this.channel(p.rhythm);
    this.word(p.rates.size);
    for (const [key, values] of p.rates) {
      this.text(key);
      this.numbers(values);
    }
    for (const key of HISTOGRAMS) {
      this.word(p[key].size);
      for (const [label, weight] of p[key]) {
        this.text(label);
        this.number(weight);
      }
    }
  }

  /** @param {PackedProfile} entry @returns {Compiled|null} */
  compile(entry) {
    this.offset = 0;
    const { fingerprint, recent } = entry.read(entry.survey());
    const { routines, assignmentTiming } = fingerprint;
    try {
      this.layout(fingerprint.layout);
      this.word(assignmentTiming.measured);
      this.word(assignmentTiming.patterns.size);
      for (const [key, burst] of assignmentTiming.patterns) {
        this.text(key);
        this.text(burst.unitType);
        this.word(burst.games);
        this.numbers(burst.slots);
        this.numbers(burst.frames);
        this.numbers(burst.gapsMs);
        this.numbers(burst.cameraOrder);
      }
      this.word(routines.samples.size);
      for (const [key, n] of routines.samples) { this.text(key); this.number(n); }
      this.word(routines.records.size);
      for (const [key, observation] of routines.records) {
        this.text(key);
        const end = this.offset;
        this.word(0);
        this.word(observation.games);
        this.numbers(observation.times);
        this.word(observation.together ? observation.together.length + 1 : 0);
        for (const game of observation.together || []) this.word(game);
        this.words[end] = this.offset;
      }
      this.profile(fingerprint);
      this.word(recent.length);
      for (const p of recent) {
        this.layout(p.layout);
        this.profile(p);
      }
      return { data: this.words.slice(0, this.offset), dictionary: this.dictionary };
    } catch (err) {
      if (err !== TOO_LARGE) throw err;
      return null;
    }
  }
}

// The caller supplies one scratch profile per recent-game position.
// Keep the integer views with those buffers for just that comparison.
/** @type {WeakMap<Float32Array,Uint32Array>} */
const bitViews = new WeakMap();

class Reader {
  /** @param {Compiled} record */
  constructor({ data, dictionary }) {
    this.data = data;
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    this.keys = dictionary.keys;
    this.offset = 0;
  }

  word() { return this.data[this.offset++]; }
  text() { return this.keys[this.word()]; }
  number() {
    const value = this.view.getFloat64(this.offset * 4, true);
    this.offset += 2;
    return value;
  }

  /** @returns {number[]} */
  numbers() {
    const n = this.word();
    // Finalized assignment times and rates are single medians. A push
    // into [] allocates spare capacity for each of these tiny arrays.
    if (!n) return [];
    if (n === 1) return [this.number()];
    const values = new Array(n);
    for (let i = 0; i < n; i++) values[i] = this.number();
    return values;
  }

  /** @template {Float32Array|Uint32Array} T @param {T} array @returns {T} */
  channel(array) {
    let bits = array instanceof Uint32Array ? array : bitViews.get(array);
    if (!bits) {
      bits = new Uint32Array(array.buffer, array.byteOffset, array.length);
      bitViews.set(/** @type {Float32Array} */ (array), bits);
    }
    bits.fill(0);
    for (let i = 0; i < bits.length; i += 32) {
      let mask = this.word();
      while (mask) {
        bits[i + 31 - Math.clz32(mask & -mask)] = this.word();
        mask &= mask - 1;
      }
    }
    return array;
  }

  /** @returns {Profile["layout"]} */
  layout() {
    const layout = new Map();
    for (let i = this.word(); i; i--) {
      const name = this.text(), slots = new Map();
      for (let j = this.word(); j; j--) {
        const slot = this.word(), games = this.word(), timed = this.word();
        const times = this.numbers();
        slots.set(slot, timed ? { games, times, timed: timed - 1 } : { games, times });
      }
      layout.set(name, slots);
    }
    return layout;
  }

  /** @param {Map<string,number>} [map] */
  histogram(map = new Map()) {
    if (map.size) map.clear();
    for (let i = this.word(); i; i--) map.set(this.text(), this.number());
    return map;
  }

  /** @param {Fingerprint} query @returns {Survey} */
  survey(query) {
    const layout = this.layout();
    const measured = this.word(), patterns = new Map();
    for (let n = this.word(); n; n--) {
      patterns.set(this.text(), { unitType: this.text(), games: this.word(), slots: this.numbers(),
        frames: this.numbers(), gapsMs: this.numbers(), cameraOrder: this.numbers() });
    }
    const samples = this.histogram(), records = new Map();
    for (let n = this.word(); n; n--) {
      const key = this.text(), end = this.word();
      if (!query.routines.records.has(key)) { this.offset = end; continue; }
      const games = this.word(), times = this.numbers(), size = this.word();
      if (size) {
        const together = new Array(size - 1);
        for (let i = 0; i < together.length; i++) together[i] = this.word();
        records.set(key, { games, times, together });
      } else records.set(key, { games, times });
      this.offset = end;
    }
    return { layout, assignmentTiming: { measured, patterns }, routines: { samples, records } };
  }

  /** Scratch maps and channels belong to one synchronous scoring pass.
   * A caller keeping a profile across rows must omit scratch.
   * @param {Profile["layout"]} layout @param {Profile} [scratch] @returns {Profile} */
  profile(layout, scratch) {
    const games = this.word(), measured = this.word();
    const vector = this.channel(scratch?.vector || new Float32Array(shape.vector.length));
    const counts = this.channel(scratch?.counts || new Uint32Array(shape.counts.length));
    const rhythm = this.channel(scratch?.rhythm || new Float32Array(shape.rhythm.length));
    const rates = scratch?.rates || new Map();
    rates.clear();
    for (let n = this.word(); n; n--) rates.set(this.text(), this.numbers());
    return { layout, games, measured, vector, counts, rhythm, rates,
      first: this.histogram(scratch?.first), setup: this.histogram(scratch?.setup), order: this.histogram(scratch?.order),
      saves: this.histogram(scratch?.saves), swaps: this.histogram(scratch?.swaps) };
  }

  /** @param {Survey} survey @param {Profile[]} [scratch] */
  read(survey, scratch) {
    const fingerprint = this.profile(survey.layout, scratch?.[0]);
    const recent = [];
    for (let n = this.word(); n; n--) recent.push(this.profile(this.layout(), scratch?.[recent.length + 1]));
    return { fingerprint, recent };
  }
}

/** Immutable packed entries are the cache keys. Replacing or evicting a
 * profile cannot retain an old result. Warmup is optional and cancellable.
 * Short opening queries and any misses use the original full decoder. */
class FingerprintScreenCache {
  /** @param {number} [budget] */
  constructor(budget = BUDGET) {
    this.budget = budget;
    this.bytes = 0;
    this.size = 0;
    /** @type {WeakMap<PackedProfile, Compiled>} */
    this.rows = new WeakMap();
    this.generation = 0;
    this.readers = 0;
    /** @type {Set<()=>void>} */
    this.waiting = new Set();
  }

  /** A cold comparison must not compete with background decoding for
   * the same CPU and memory. Hand priority back even on a failed read.
   * @template T @param {()=>Promise<T>} compare @returns {Promise<T>} */
  async foreground(compare) {
    this.readers++;
    try { return await compare(); }
    finally {
      if (--this.readers === 0) {
        for (const resume of this.waiting) resume();
        this.waiting.clear();
      }
    }
  }

  /** @param {PackedProfile} entry */
  reader(entry) {
    const row = this.rows.get(entry);
    return row && new Reader(row);
  }

  /** @param {Entry[]} entries @param {()=>boolean} active */
  async warm(entries, active) {
    if (!active()) return;
    // A larger resident race leaves proportionally less room for this
    // optional acceleration. Keep the complete compressed data first.
    const packed = entries.reduce((sum, row) => sum + (row instanceof PackedProfile ? row.bytes : 0), 0);
    const limit = Math.min(this.budget, COMBINED_LIMIT - packed);
    const generation = ++this.generation;
    const previous = this.rows;
    const compiled = new WeakMap();
    const dictionaries = new Set();
    this.rows = compiled;
    this.bytes = this.size = 0;
    const writer = new Writer();
    let added = 0;
    // Keep unchanged entries first. A replay upload only requires new
    // projections for the immutable profiles which actually changed.
    for (const reuse of [true, false]) {
      for (const entry of entries) {
        if (!(entry instanceof PackedProfile) || !entry.named) continue;
        const old = previous.get(entry);
        if (!!old !== reuse) continue;
        if (!old && added++ % 8 === 0) {
          if (added > 1) await new Promise(resolve => setImmediate(resolve));
          if (this.readers) await new Promise(resolve => this.waiting.add(() => resolve(undefined)));
          if (generation !== this.generation || !active()) return;
        }
        const prior = writer.dictionary.bytes;
        const length = writer.dictionary.keys.length;
        const row = old || writer.compile(entry);
        const keys = old ? (dictionaries.has(old.dictionary) ? 0 : old.dictionary.bytes)
          : writer.dictionary.bytes - prior;
        const cost = 256 + (row?.data.byteLength || 0) + keys;
        if (!row || this.bytes + cost > limit) {
          // Do not leave uncharged keys from a skipped profile attached
          // to the dictionary shared by all preceding profiles.
          while (writer.dictionary.keys.length > length) writer.ids.delete(writer.dictionary.keys.pop());
          writer.dictionary.bytes = prior;
          if (!row) continue;
          return;
        }
        dictionaries.add(row.dictionary);
        this.bytes += cost;
        this.size++;
        compiled.set(entry, row);
      }
    }
  }
}

module.exports = { FingerprintScreenCache };
