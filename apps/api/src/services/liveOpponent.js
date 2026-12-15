"use strict";

const { isLiveBarcode } = require("../util/playerName");

/** @param {unknown} value @returns {number|null} */
function liveMmr(value) {
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value < 10000 ? value : null;
}

/**
 * Older agents pick a Pulse profile from a name search. Even a top-scoring
 * match cannot identify a barcode. Discard that guess before the first live
 * broadcast and before history lookup, preserving the observed toon and MMR.
 * @param {Record<string, any>} envelope
 */
function sanitizeLiveOpponent(envelope) {
  const opponent = envelope.opponent;
  if (!opponent || typeof opponent !== "object") return envelope;
  const barcode = isLiveBarcode(opponent.name);
  const invalidMmr = "mmr" in opponent && liveMmr(opponent.mmr) === null;
  if (!invalidMmr && !(barcode && ("profile" in opponent || "streamerHistory" in envelope))) {
    return envelope;
  }
  /** @type {Record<string, any>} */
  const copy = { ...envelope, opponent: { ...opponent } };
  if (invalidMmr) delete copy.opponent.mmr;
  if (barcode) {
    delete copy.opponent.profile;
    delete copy.streamerHistory;
  }
  return copy;
}

module.exports = { liveMmr, sanitizeLiveOpponent };
