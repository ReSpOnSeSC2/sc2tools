"use strict";

// Offline audit. Replay/account labels are used solely for splitting, tie
// breaking, and ground truth. No account identifiers enter the feature scorer.
const fs = require("node:fs");
const path = require("node:path");
const { isDeepStrictEqual, parseArgs } = require("node:util");
const {
  scoreCandidate, assessCandidates, candidateSort, MIN_CREDIBLE_PATTERN_MATCH,
} = require("../../apps/api/src/services/opponentIdentityMatcher");
const { centerVectors, screenDistance, isLowActivity } = require("../../apps/api/src/services/opponentFingerprintScreen");
const { vectorFor } = require("../../apps/api/src/services/communityFingerprints");
const { sanitizePlaySignature } = require("../../apps/api/src/validation/playSignature");
const { validateGameRecord } = require("../../apps/api/src/validation/gameRecord");

const RACES = ["Protoss", "Terran", "Zerg"];
const DIGEST = /^[0-9a-f]{64}$/;

function game(row) {
  return {
    gameId: row.replayHash, date: new Date(row.timestamp * 1000),
    myRace: row.facingRace, durationSec: row.durationSec,
    opponent: { race: row.race, playSignature: row.signature },
  };
}

function prepareGroups(rows, minimumDuration = 120) {
  const groups = new Map();
  const perspectives = new Map();
  const accountTimes = new Set();
  const replayTimes = new Map();
  let invalidSignatures = 0;
  let duplicateRows = 0;
  for (const row of rows) {
    if (typeof row?.label !== "string" || !DIGEST.test(row.label)
      || typeof row.replayHash !== "string" || !DIGEST.test(row.replayHash)
      || !RACES.includes(row.race) || !RACES.includes(row.facingRace)
      || !Number.isSafeInteger(row.timestamp) || row.timestamp <= 0
      || !Number.isFinite(new Date(row.timestamp * 1000).valueOf())
      || !Number.isFinite(row.durationSec) || row.durationSec < minimumDuration) {
      throw new Error("Invalid replay metadata. Re-extract the corpus before evaluation.");
    }
    // Only the signature and game metadata are validated here. Placeholder
    // envelope fields satisfy the HTTP schema and never enter the matcher.
    const record = game(row);
    const upload = { ...record, date: record.date.toISOString(), map: "Audit", result: "Tie" };
    const clean = sanitizePlaySignature(row.signature);
    if (!clean || !isDeepStrictEqual(clean, row.signature) || !validateGameRecord(upload).valid) {
      invalidSignatures += 1;
      continue;
    }
    const perspective = row.label + ":" + row.replayHash;
    const accountTime = row.label + ":" + row.timestamp;
    if (perspectives.has(perspective)) {
      if (!isDeepStrictEqual(perspectives.get(perspective), row)) {
        throw new Error("Conflicting rows for one replay perspective");
      }
      duplicateRows += 1;
      continue;
    }
    if (accountTimes.has(accountTime)) {
      throw new Error("Possible duplicate match: one account at the same timestamp in different files");
    }
    if (replayTimes.has(row.replayHash) && replayTimes.get(row.replayHash) !== row.timestamp) {
      throw new Error("Conflicting timestamps for one replay");
    }
    perspectives.set(perspective, row);
    accountTimes.add(accountTime);
    replayTimes.set(row.replayHash, row.timestamp);
    const key = row.label + ":" + row.race;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  for (const games of groups.values()) {
    games.sort((left, right) => right.timestamp - left.timestamp || left.replayHash.localeCompare(right.replayHash));
  }
  const signatures = [...perspectives.values()].map((row) => row.signature);
  const count = (hasSignal) => signatures.filter(hasSignal).length;
  const signalRows = {
    controls: count((s) => s.controlGroups),
    assignedUnits: count((s) => s.controlGroups?.membershipCoverage?.decodedAssignments > 0),
    camera: count((s) => s.camera),
    bookmarksSaved: count((s) => s.camera?.saves > 0),
    screenJumps: count((s) => Number.isFinite(s.camera?.screenJumps)),
    targeting: count((s) => s.actions?.targeting),
    actionFlow: count((s) => s.actions?.flow),
    rapidIntervals: count((s) => s.actions?.rapidIntervals),
    apm: count((s) => Number.isFinite(s.actions?.pace?.apm)),
    spm: count((s) => Number.isFinite(s.actions?.pace?.spm)),
    timedMilestones: count((s) => s.build?.milestones.some((m) => m.atSec > 0)),
  };
  return { groups, invalidSignatures, duplicateRows, validRows: perspectives.size, signalRows };
}

function partition(groups, targetGames) {
  const queries = [];
  const heldout = new Set();
  const usable = new Map();
  for (const [label, history] of groups) {
    const rows = history.filter(row => !isLowActivity(row.signature));
    usable.set(label, rows);
    if (rows.length <= targetGames) continue;
    const targets = rows.slice(0, targetGames);
    queries.push({ label, targets });
    for (const row of targets) heldout.add(row.replayHash);
  }
  // Exclude the other perspective of every held-out game from every profile.
  const references = new Map();
  for (const [label, rows] of usable) {
    const training = rows.filter((row) => !heldout.has(row.replayHash));
    if (training.length) references.set(label, training.map(game));
  }
  return { queries, heldout, references };
}

function describe(candidate) {
  if (!candidate) return null;
  const components = {};
  for (const [key, value] of Object.entries(candidate.evidence)) {
    if (Number.isFinite(value?.score)) components[key] = value.score;
  }
  return {
    rankScore: candidate.rankScore, patternMatch: candidate.patternMatch,
    evidenceQuality: candidate.evidenceQuality, confidence: candidate.confidence,
    referenceGames: candidate.sample.candidateGames, components,
  };
}

function evaluatePool(pool) {
  if (!pool.length) return { status: "no_candidates", best: null, gap: null };
  // Production assessment adjusts confidence and caveats. The known-account
  // search must have no side effects on the separate unknown-account search.
  const candidates = pool.map((row) => ({ ...row, caveats: [...row.caveats] }));
  const { status, gap } = assessCandidates(candidates, false);
  return { status, best: describe(candidates[0]), gap };
}

function screenCenter(games) {
  return centerVectors(games.map((item) => vectorFor(item.opponent.playSignature)).filter(Boolean));
}

function evaluateQuery({ label, targets }, references, asOfQuery) {
  const target = targets.map(game);
  const { race, facingRace } = targets[0];
  const ranked = [];
  const screened = [];
  const queryVector = screenCenter(target);
  let sameRaceProfiles = 0;
  let referenceGames = 0;
  for (const [name, history] of references) {
    if (history[0].opponent.race !== race) continue;
    // Cap after applying the cutoff, since a long profile can otherwise lose
    // earlier eligible games to rows that happened after this target replay.
    const eligible = asOfQuery ? history.filter((item) => item.date < target[0].date) : history;
    if (!eligible.length) continue;
    sameRaceProfiles += 1;
    // Test first-stage recall independently. The full scorer still sees all
    // same-race profiles to measure errors that shortlisting might conceal.
    const vector = queryVector && screenCenter(eligible);
    if (vector) {
      const distance = screenDistance(queryVector, vector);
      if (Number.isFinite(distance)) screened.push({ name, distance });
    }
    const games = eligible.slice(0, 24);
    if (name === label) referenceGames = games.length;
    const score = scoreCandidate(target, games, facingRace[0]);
    if (score && score.patternMatch >= MIN_CREDIBLE_PATTERN_MATCH) ranked.push({ name, ...score });
  }
  ranked.sort(candidateSort);
  screened.sort((a, b) => a.distance - b.distance || a.name.localeCompare(b.name));
  const raw = [...ranked].sort((a, b) => b.patternMatch - a.patternMatch || a.name.localeCompare(b.name));
  const rank = (list) => list.findIndex((candidate) => candidate.name === label) + 1 || null;
  const actual = ranked.find((candidate) => candidate.name === label);
  const bestFalse = raw.find((candidate) => candidate.name !== label);
  return {
    label, race, facingRace, referenceGames, sameRaceProfiles,
    screenRank: rank(screened), screenedProfiles: screened.length,
    candidateCount: ranked.length, rank: rank(ranked), rawPatternRank: rank(raw),
    truePatternMatch: actual?.patternMatch ?? null, trueRankScore: actual?.rankScore ?? null,
    trueEvidenceQuality: actual?.evidenceQuality ?? null, trueConfidence: actual?.confidence ?? null,
    trueComponents: describe(actual)?.components ?? null,
    highestOtherAccountPatternMatch: bestFalse?.patternMatch ?? null,
    otherAccountOverDisplayThreshold: Boolean(bestFalse),
    known: evaluatePool(ranked),
    unknown: sameRaceProfiles > 1 ? evaluatePool(ranked.filter((row) => row.name !== label)) : null,
  };
}

const fraction = (count, total) => total ? count / total : null;

function summarize(results) {
  const leads = results.filter((row) => row.known.status === "lead");
  const unknown = results.filter((row) => row.unknown);
  const otherLeads = unknown.filter((row) => row.unknown.status === "lead").length;
  const correctLeads = leads.filter((row) => row.rank === 1).length;
  const top1 = results.filter((row) => row.rank === 1).length;
  const top5 = results.filter((row) => row.rank && row.rank <= 5).length;
  const screenHits = (k) => results.filter((row) => row.screenRank && row.screenRank <= k).length;
  return {
    evaluatedQueries: results.length, top1, top5,
    screenRecallAt1: fraction(screenHits(1), results.length),
    screenRecallAt10: fraction(screenHits(10), results.length),
    screenRecallAt64: fraction(screenHits(64), results.length),
    poolsOver64: results.filter((row) => row.screenedProfiles > 64).length,
    top1RetrievalRate: fraction(top1, results.length), top5RetrievalRate: fraction(top5, results.length),
    knownLeads: leads.length, correctLeads, wrongLeads: leads.length - correctLeads,
    leadPrecision: fraction(correctLeads, leads.length), leadCoverage: fraction(leads.length, results.length),
    unknownQueries: unknown.length, unknownLeads: otherLeads, unknownLeadRate: fraction(otherLeads, unknown.length),
  };
}

function evaluateCorpus(corpus, targetGames = 1, asOfQuery = false) {
  if (corpus?.source !== "real_sc2_replays" || !Array.isArray(corpus.rows)) throw new Error("Unsupported corpus");
  if (!Number.isInteger(targetGames) || targetGames < 1 || targetGames > 20) {
    throw new Error("--target-games must be an integer from 1 through 20");
  }
  const { groups, ...validation } = prepareGroups(corpus.rows);
  const { queries, references, heldout } = partition(groups, targetGames);
  const results = queries.filter(({ label }) => references.has(label))
    .map((query) => evaluateQuery(query, references, asOfQuery));
  const informative = results.filter((row) => row.candidateCount >= 2);
  const rate = (predicate) => fraction(results.filter(predicate).length, results.length);
  return {
    formatVersion: 2, calibrated: false, source: corpus.source,
    signatureVersions: [...new Set(corpus.rows.map((row) => row.signature?.version).filter(Number.isInteger))].sort((a, b) => a - b),
    evaluation: "disjoint_replay_same_account_retrieval", selection: corpus.selection, targetGames, asOfQuery,
    ranking: "production_rankScore_then_patternMatch", minimumPatternMatch: MIN_CREDIBLE_PATTERN_MATCH,
    limitations: [
      "Same-account replay retrieval cannot establish alternate-account identity.",
      "A local development corpus cannot measure population accuracy or calibrate identity probabilities.",
      "Removing the true account simulates an unknown player. Another account may belong to the same person.",
      "This audit uses full same-race pools and does not simulate search truncation or account linking.",
      "Screen recall uses all eligible references. This corpus cannot model both perspectives of uploads from many users.",
    ],
    extraction: corpus.counters, dominantAccountExcluded: corpus.dominantAccountExcluded, ...validation,
    referenceAccounts: references.size, heldoutReplayCount: heldout.size,
    queriesWithoutDisjointReference: queries.length - results.length,
    ...summarize(results),
    rawPatternTop1RetrievalRate: rate((row) => row.rawPatternRank === 1),
    informativeQueries: informative.length,
    informativeTop1RetrievalRate: fraction(informative.filter((row) => row.rank === 1).length, informative.length),
    otherAccountSimilarityOverDisplayThresholdRate: rate((row) => row.otherAccountOverDisplayThreshold),
    byRace: Object.fromEntries(RACES.map((race) => [race, summarize(results.filter((row) => row.race === race))])),
    byReferenceGames: {
      one: summarize(results.filter((row) => row.referenceGames === 1)),
      two: summarize(results.filter((row) => row.referenceGames === 2)),
      threeOrMore: summarize(results.filter((row) => row.referenceGames >= 3)),
    },
    results,
  };
}

if (require.main === module) {
  const { values, positionals } = parseArgs({
    options: { "target-games": { type: "string" }, "as-of-query": { type: "boolean" } },
    allowPositionals: true,
  });
  const [input, output] = positionals;
  if (!input || positionals.length > 2) {
    throw new Error("Usage: node tools/identity/evaluate_corpus.cjs corpus.json [report.json] [--target-games 1] [--as-of-query]");
  }
  if (output && path.resolve(input) === path.resolve(output)) throw new Error("Report cannot overwrite the corpus");
  const report = evaluateCorpus(JSON.parse(fs.readFileSync(input, "utf8")),
    Number(values["target-games"] ?? 1), values["as-of-query"]);
  if (output) fs.writeFileSync(output, JSON.stringify(report, null, 2) + "\n");
  process.stdout.write(JSON.stringify({ ...report, results: undefined }, null, 2) + "\n");
  if (report.invalidSignatures || !report.evaluatedQueries) process.exitCode = 1;
}

module.exports = { evaluateCorpus, partition, prepareGroups, summarize };
