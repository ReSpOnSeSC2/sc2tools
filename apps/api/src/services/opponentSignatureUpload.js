"use strict";

// Keep this filter aligned with the agent's _build_milestone_signature.
// Older agents could fill all 18 slots with frame-zero cosmetics. Filtering
// on read also protects stored rows that have never been reprocessed.
const NOISE = new Set([
  "drone", "probe", "scv", "mule", "egg", "larva", "interceptor", "adeptphaseshift",
  "forcefield", "kd8charge", "disruptorphased", "autoturret", "pointdefensedrone",
]);
const STARTING_BASES = new Set([
  "hatchery", "lair", "hive", "nexus", "commandcenter", "orbitalcommand", "planetaryfortress",
]);

/** @param {unknown} name @param {number} atSec @returns {string} */
function canonicalBuildMilestone(name, atSec) {
  if (typeof name !== "string" || !Number.isFinite(atSec) || atSec <= 2.5 || atSec > 600) return "";
  const key = name.trim().replace(/^(?:Build|Train|Morph|Research)(?=[A-Z])/, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, "");
  if (!key || NOISE.has(key) || key.endsWith("cocoon") || (atSec <= 15 && STARTING_BASES.has(key))
    || /^(?:reward|beacon|spray|ghostalternate|changeling|broodling|locustmp)/.test(key)) return "";
  return key;
}

/** @param {unknown} lines @param {number} windowSec */
function buildFromLog(lines, windowSec) {
  if (!Array.isArray(lines) || lines.length > 5000) return null;
  const milestones = [];
  const counts = new Map();
  for (const line of lines) {
    if (typeof line !== "string" || line.length > 256) continue;
    const match = /^\[(\d{1,3}):([0-5]\d)\]\s+([A-Za-z][A-Za-z0-9_ ]{0,63})$/.exec(line.trim());
    if (!match) continue;
    const seconds = Number(match[1]) * 60 + Number(match[2]);
    const atSec = Math.round(seconds / 5) * 5;
    if (atSec > windowSec) continue;
    const name = match[3].replace(/\s+/g, " ");
    const key = canonicalBuildMilestone(name, seconds);
    const count = counts.get(key) || 0;
    if (!key || count >= 2) continue;
    counts.set(key, count + 1);
    milestones.push({ atSec, name });
    if (milestones.length === 18) break;
  }
  return milestones.length ? { milestones } : null;
}

/**
 * The v3 APM curve has an explicit source and player perspective. Use only
 * an unambiguous 1v1 pair. Weight each selection window by its duration,
 * matching the existing per-game timeline and the current agent.
 * @param {any} curve
 * @param {number} duration
 * @returns {{apm:number, source:string, spm?:number}|null}
 */
function paceFromCurve(curve, duration) {
  if (curve?.v !== 3 || curve.has_data !== true || !Array.isArray(curve.players)
    || curve.players.length !== 2) return null;
  const me = curve.players.find((/** @type {any} */ row) => row?.is_me === true);
  const opp = curve.players.find((/** @type {any} */ row) => row?.is_me === false);
  if (![me, opp].every((row) => Number.isInteger(row?.pid) && row.pid > 0 && row.pid <= 16)
    || me.pid === opp.pid || !["events", "sc2"].includes(opp.avg_apm_source)
    || !Number.isFinite(opp.avg_apm) || opp.avg_apm <= 0 || opp.avg_apm > 5000) return null;
  const pace = { apm: opp.avg_apm, source: opp.avg_apm_source };
  const samples = opp.samples;
  const width = curve.window_sec;
  if (!Number.isInteger(duration) || duration < 1 || duration > 86400 || width !== 30
    || !Array.isArray(samples) || !samples.length || samples.length > 2880) return pace;
  let actions = 0;
  let selections = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const sample = samples[i];
    if (sample?.t !== i * width || !Number.isFinite(sample.apm) || sample.apm < 0
      || !Number.isFinite(sample.spm) || sample.spm < 0) return pace;
    // A final window shorter than 15 seconds is folded into the previous one.
    const span = i === samples.length - 1 ? duration - sample.t : width;
    if (span <= 0 || span >= 1.5 * width || (i > 0 && span < width / 2)) return pace;
    actions += sample.apm * span;
    selections += sample.spm * span;
  }
  if (!Number.isFinite(actions) || actions <= 0) return pace;
  const spm = Math.round(10 * pace.apm * selections / actions) / 10;
  return Number.isFinite(spm) && spm <= 5000 ? { ...pace, spm } : pace;
}

/**
 * Fill gaps in the already sanitized v3 copy using this upload only. Never
 * request heavy blobs from history, infer the opponent from my APM, or
 * synthesize observations for targeting or camera movement.
 * @param {Record<string, any>} slim
 * @param {Record<string, any>} heavy
 */
function enrichUploadedPlaySignature(slim, heavy) {
  const signature = slim["opponent.playSignature"];
  if (signature?.version !== 3 || (slim.playerCount !== undefined && slim.playerCount !== 2)) return;
  if (signature.actions && !signature.actions.pace) {
    const pace = paceFromCurve(heavy.apmCurve, slim.durationSec);
    if (pace) signature.actions.pace = pace;
  }
  if (!signature.build?.milestones.some((/** @type {any} */ row) => canonicalBuildMilestone(row.name, row.atSec))) {
    const build = buildFromLog(heavy.oppBuildLog, signature.windowSec);
    if (build) signature.build = build;
  }
}

module.exports = { canonicalBuildMilestone, enrichUploadedPlaySignature };
