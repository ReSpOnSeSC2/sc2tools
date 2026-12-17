"use strict";

/**
 * The public names and exact total can arrive a poll apart in either order.
 * Announce names immediately, then give an unexplained gain one more sample
 * to settle before thanking the group. Never infer a private identity.
 *
 * @typedef {{total:number, atMs:number, pending:number, namedAhead:number}} CountSample
 * @param {CountSample|null|undefined} previous
 * @param {number|null|undefined} total Null for hidden/rounded, undefined for temporary failure.
 * @param {number} named Number of new public subscription IDs this poll.
 * @param {number} now
 */
function reconcileSubscriberGain(previous, total, named, now) {
  if (total === null) return { sample: null, event: null };
  if (total === undefined) {
    // A failed read cannot confirm a gain. Keep the time of the last
    // successful sample and account for any names published in the meantime.
    const sample = previous && now - previous.atMs <= 90_000 ? {
      ...previous,
      pending: Math.max(0, previous.pending - named),
      namedAhead: previous.namedAhead + Math.max(0, named - previous.pending),
    } : null;
    return { sample, event: null };
  }
  const sample = { total, atMs: now, pending: 0, namedAhead: 0 };
  // First observation, restart after a gap or invalid clock: establish a
  // baseline. Offline growth must never appear as a new live notification.
  if (!previous || now <= previous.atMs || now - previous.atMs > 90_000) {
    return { sample, event: null };
  }

  const change = total - previous.total;
  const held = Math.max(0, previous.pending + Math.min(0, change));
  const confirmed = Math.max(0, held - named);
  const remainingNames = Math.max(0, named - held);
  const newGain = Math.max(0, change - previous.namedAhead);
  sample.pending = Math.max(0, newGain - remainingNames);
  sample.namedAhead = Math.max(0, remainingNames - newGain);

  return {
    sample,
    event: confirmed ? {
      platform: "youtube",
      // Retry of the same stored sample must hit the event unique index.
      id: `subscriber-count:${previous.atMs}:${previous.total}`,
      kind: "follow",
      user: `+${confirmed} subscriber${confirmed === 1 ? "" : "s"}`,
      detail: "Thanks for subscribing on YouTube!",
      atMs: now,
      official: true,
    } : null,
  };
}

module.exports = { reconcileSubscriberGain };
