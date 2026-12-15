"use strict";

const { createHash } = require("node:crypto");
const { serialize, deserialize } = require("node:v8");
const { replayKeys } = require("./communityFingerprints");
const { opponentDetectorView } = require("./buildIntentShape");

/** @typedef {Record<string,any>} Row */
const MAX_BYTES = 4 * 1024 * 1024;
const MAX_PAIRS = 256;

/** Exact ordered inputs to the recent-game scorer, including the duplicate
 * keys, original detector output and fractional measurements. The hash is
 * computed after the current visibility, ownership and alias checks, using
 * the actual live samples. Identical timestamps or unchanged versions alone
 * never justify reuse. No game rows are retained.
 * @param {Row[]} games @param {string|null} [facing] */
function sampleKey(games, facing) {
  const inputs = games.map(game => [replayKeys(game), game.myRace, game.opponent?.race,
    game.opponent?.playSignature, game.opponent?.opening, opponentDetectorView(game).strategy]);
  return createHash("sha256").update(serialize([facing, inputs])).digest("base64url");
}

/** Store only an intermediate comparison for a pair of gameplay samples.
 * Always rescore the full field, reapply context, assemble evidence and
 * determine names and likelihoods in the caller. Never reuse a verdict.
 * Only samples with suppressed replay examples may use this cache. */
class OpponentSampleCache {
  /** @param {number} [budget] */
  constructor(budget = MAX_BYTES) {
    this.budget = budget;
    this.bytes = 0;
    /** @type {Map<string,Buffer>} */
    this.pairs = new Map();
  }

  /** @param {Row[]} target @param {string|null} facing
   * @param {(games:Row[])=>Row|null} calculate */
  scorer(target, facing, calculate) {
    let prefix = "";
    /** @param {Row[]} games @param {boolean} pooled @returns {Row|null} */
    return (games, pooled) => {
      if (!pooled) return calculate(games);
      let key;
      try {
        prefix ||= sampleKey(target, facing);
        key = prefix + sampleKey(games);
      } catch { return calculate(games); }
      const hit = this.pairs.get(key);
      if (hit) {
        this.pairs.delete(key);
        this.pairs.set(key, hit);
        return deserialize(hit);
      }
      const score = calculate(games);
      if (!score) return null;
      if (score.evidence?.controlGroups) delete score.evidence.controlGroups.openingExamples;
      // The caller mutates this score during ranking. Preserve a detached
      // copy before adding any identity, source or owner-specific fields.
      const bytes = serialize(score);
      if (bytes.length <= this.budget) {
        while (this.bytes + bytes.length > this.budget || this.pairs.size >= MAX_PAIRS) {
          const first = this.pairs.entries().next().value;
          if (!first) break;
          this.pairs.delete(first[0]);
          this.bytes -= first[1].length;
        }
        this.pairs.set(key, bytes);
        this.bytes += bytes.length;
      }
      return score;
    };
  }
}

module.exports = { OpponentSampleCache };
