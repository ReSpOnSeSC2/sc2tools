"use strict";

// Exercise the real database matcher offline. This command never accepts a
// database URI and deliberately refuses to fetch a MongoDB binary.
process.env.MONGOMS_RUNTIME_DOWNLOAD = "false";
const fs = require("node:fs");
const { createHash } = require("node:crypto");
const { createRequire } = require("node:module");
const api = createRequire(require.resolve("../../apps/api/package.json"));
const { MongoMemoryServer } = api("mongodb-memory-server");
const { connect } = api("./src/db/connect");
const { OpponentIdentityMatcherService } = api("./src/services/opponentIdentityMatcher");
const { vectorFor } = api("./src/services/communityFingerprints");
const { prepareGroups, partition } = require("./evaluate_corpus.cjs");

const BARCODE = "lIlIllIl";
const MARKER = "private-audit-";
const toon = (id) => "1-S2-1-" + id;

function dataset(corpus) {
  if (corpus.source !== "real_sc2_replays" || !Array.isArray(corpus.rows)) throw new Error();
  const { groups, validRows, invalidSignatures } = prepareGroups(corpus.rows);
  if (invalidSignatures) throw new Error();
  const { queries, references, heldout } = partition(groups, 1);
  const labels = [...new Set(corpus.rows.map((row) => row.label))].sort();
  const accounts = new Map(labels.map((label, i) => [label, 60000000 + i]));
  const games = [];
  const opponents = [];
  const cases = [];
  const files = new Map();
  const pools = new Map();

  // Remap file fingerprints as well as account handles. Two perspectives
  // of one game retain a common duplicate key without storing the real hash.
  function record(hash, date, durationSec) {
    if (!files.has(hash)) files.set(hash, createHash("sha256").update("file-" + files.size).digest("hex"));
    return {
      gameId: MARKER + "game-" + games.length, date, durationSec,
      playSignatureSha256: files.get(hash), playerCount: 2, matchFormat: "1v1",
    };
  }

  // Alternate in replay-hash order so player labels cannot select which
  // perspective supplies the observation. Race switches keep the same toon.
  const history = [...references].flatMap(([key, rows]) =>
    rows.map((game) => ({ account: accounts.get(key.split(":")[0]), game })));
  history.sort((a, b) => a.game.gameId.localeCompare(b.game.gameId));
  let selfSamples = 0;
  for (const { account, game } of history) {
    const { race, playSignature } = game.opponent;
    const pulseId = toon(account);
    const displayName = "Player" + account;
    const base = record(game.gameId, game.date, game.durationSec);
    if (games.length % 2 === 0) {
      selfSamples++;
      games.push({ ...base, userId: MARKER + account, myToonHandle: pulseId, myRace: race,
        myDisplayName: displayName, myPlaySignature: playSignature, opponent: { race: game.myRace } });
    } else {
      games.push({ ...base, userId: MARKER + "observer", myRace: game.myRace,
        opponent: { pulseId, displayName, race, playSignature } });
    }
    if (vectorFor(playSignature)) {
      if (!pools.has(race)) pools.set(race, { toons: new Set(), games: 0 });
      const pool = pools.get(race);
      pool.toons.add(pulseId);
      pool.games++;
    }
  }
  for (const { label, targets: [row] } of queries) {
    if (!references.has(label)) continue;
    const pulseId = toon(80000000 + cases.length);
    const userId = MARKER + "caller-" + cases.length;
    // The caller has no named opponents. A hit must come from the database.
    opponents.push({ userId, pulseId, displayNameSample: BARCODE, race: row.race, gameCount: 1 });
    games.push({
      ...record(row.replayHash, new Date(row.timestamp * 1000), row.durationSec),
      userId, myRace: row.facingRace,
      opponent: { pulseId, race: row.race, displayName: BARCODE, playSignature: row.signature },
    });
    cases.push({ userId, pulseId, expected: toon(accounts.get(row.label)), race: row.race });
  }
  if (!cases.length) throw new Error();
  return { games, opponents, cases, pools, counts: {
    validRows, heldoutFiles: heldout.size, referenceProfiles: references.size,
    selfSamples, opponentSamples: history.length - selfSamples, queriesWithoutReference: queries.length - cases.length,
  } };
}

async function evaluate(db, data) {
  await db.opponents.insertMany(data.opponents);
  await db.games.insertMany(data.games);
  const matcher = new OpponentIdentityMatcherService(db);
  const times = [];
  const report = {
    ...data.counts, queries: data.cases.length, top1: 0, top5: 0, leads: 0, wrongLeads: 0,
    failedScopes: 0, mismatchedPools: 0, nonDatabaseCandidates: 0, privateRecordLeaks: 0,
  };
  for (const { userId, pulseId, expected, race } of data.cases) {
    const start = performance.now();
    const result = await matcher.findCandidates(userId, pulseId);
    times.push(performance.now() - start);
    const scope = result?.scope;
    if (scope?.source !== "replay_history_and_community" || scope.community?.status !== "searched") {
      report.failedScopes++;
    }
    const pool = data.pools.get(race);
    if (scope?.community?.profiles !== pool?.toons.size || scope?.community?.games !== pool?.games) {
      report.mismatchedPools++;
    }
    const candidates = result?.candidates || [];
    const first = candidates[0]?.pulseId === expected;
    if (first) report.top1++;
    if (candidates.slice(0, 5).some((c) => c.pulseId === expected)) report.top5++;
    if (result?.assessment?.status === "lead") {
      report.leads++;
      if (!first) report.wrongLeads++;
    }
    if (candidates.some((c) => c.source !== "community" || !pool?.toons.has(c.pulseId))) report.nonDatabaseCandidates++;
    const wire = JSON.stringify(result);
    if (wire.includes(MARKER) || /"(?:userId|gameId|playSignature|myPlaySignature|playSignatureSha256|replayFile|openingExamples|notes)":/.test(wire)) {
      report.privateRecordLeaks++;
    }
  }
  times.sort((a, b) => a - b);
  const percentile = (p) => Math.round(times[Math.ceil(times.length * p) - 1] * 10) / 10;
  return { ...report, queryMs: { median: percentile(0.5), p95: percentile(0.95), maximum: percentile(1) } };
}

async function main() {
  if (process.argv.length !== 3) {
    process.stderr.write("Usage: node tools/identity/evaluate_database.cjs corpus.json\n");
    process.exitCode = 1;
    return;
  }
  const data = dataset(JSON.parse(fs.readFileSync(process.argv[2], "utf8")));
  const server = await MongoMemoryServer.create({ instance: { ip: "127.0.0.1" } });
  try {
    const db = await connect({ uri: server.getUri(), dbName: "identity_audit", awaitBackgroundIndexes: true });
    try {
      const report = await evaluate(db, data);
      process.stdout.write(JSON.stringify(report, null, 2) + "\n");
      if (report.failedScopes || report.mismatchedPools || report.nonDatabaseCandidates || report.privateRecordLeaks) {
        process.exitCode = 1;
      }
    } finally {
      await db.close();
    }
  } finally {
    await server.stop();
  }
}

main().catch((error) => {
  // Mongo errors can contain raw document fragments. Never print their text.
  process.stderr.write("Offline fingerprint audit failed (" + error.name + "). Check the corpus and the local MongoDB test binary.\n");
  process.exitCode = 1;
});
