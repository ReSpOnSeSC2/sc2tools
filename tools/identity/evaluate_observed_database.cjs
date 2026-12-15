"use strict";

// A full-pool product check, separate from the player-disjoint benchmark.
// The only server this command can connect to is its own loopback fixture.
process.env.MONGOMS_RUNTIME_DOWNLOAD = "false";
const fs = require("node:fs");
const { createRequire } = require("node:module");
const { parseArgs } = require("node:util");
const { combine } = require("./evaluate_public.cjs");
const api = createRequire(require.resolve("../../apps/api/package.json"));
const { MongoMemoryServer } = api("mongodb-memory-server");
const { connect } = api("./src/db/connect");
const { OpponentIdentityMatcherService } = api("./src/services/opponentIdentityMatcher");
const { isLowActivity } = api("./src/services/opponentFingerprintScreen");
const { perspectiveTag } = api("./src/services/archivedGroupLayout");
const { validGroupLayout, layoutEvidence } = api("./src/services/opponentGroupChanges");

function archived(row, handle) {
  if (!/^[0-9a-f]{64}$/.test(row.replayHash) || !validGroupLayout(row.timeline, 512)) {
    throw new Error("Invalid layout");
  }
  return { ...layoutEvidence(row.timeline, true), version: 1, sha256: row.replayHash,
    perspective: perspectiveTag(handle, row.race) };
}

function fixture({ corpus, manifest }) {
  const labels = [...new Set(corpus.rows.map(r => r.label))].sort();
  const handles = new Map(labels.map((id, i) => [id, "1-S2-1-" + (10000000 + i)]));
  const hidden = new Set(corpus.rows.filter(r => r.barcode).map(r => r.label));
  const name = label => hidden.has(label) ? "lIlIllIl" : "Player" + handles.get(label).slice(7);
  const queries = new Map(), files = new Map();
  for (const link of manifest.links) {
    if (!hidden.has(link.barcode) || hidden.has(link.known)) throw new Error("Expected observed aliases");
    if (!queries.has(link.barcode)) queries.set(link.barcode, new Set());
    queries.get(link.barcode).add(handles.get(link.known));
  }
  // Never feed the identity links, actual names or a Pulse resolver to the
  // matcher. Preserve both perspectives in a single game when available.
  for (const row of corpus.rows) {
    if (!files.has(row.replayHash)) files.set(row.replayHash, []);
    files.get(row.replayHash).push(row);
  }
  const games = [];
  for (const rows of files.values()) {
    const [opp, self] = rows;
    if (rows.length > 2 || (self && (self.race !== opp.facingRace || self.facingRace !== opp.race
      || self.timestamp !== opp.timestamp || self.durationSec !== opp.durationSec))) throw new Error("Inconsistent replay");
    games.push({
      gameId: "audit-game-" + games.length, date: new Date(opp.timestamp * 1000),
      durationSec: opp.durationSec, playerCount: 2, matchFormat: "1v1",
      ...(opp.timeline || self?.timeline ? { replayFile: { sha256: opp.replayHash } } : {}),
      ...(self?.timeline ? { myFullGroupLayout: archived(self, handles.get(self.label)) } : {}),
      userId: "audit-source-" + (self ? handles.get(self.label) : "local"),
      myRace: opp.facingRace, ...(self ? { myDisplayName: name(self.label),
        myPlaySignature: self.signature, myToonHandle: handles.get(self.label) } : {}),
      opponent: { pulseId: handles.get(opp.label), displayName: name(opp.label),
        ...(opp.timeline ? { fullGroupLayout: archived(opp, handles.get(opp.label)) } : {}),
        race: opp.race, playSignature: opp.signature },
    });
  }
  const cases = [];
  for (const [label, expected] of queries) {
    const references = corpus.rows.filter(r => expected.has(handles.get(r.label)));
    const races = new Set(references.map(r => r.race));
    const usable = new Set(references.filter(r => !isLowActivity(r.signature)).map(r => r.race));
    const targets = corpus.rows.filter(r => r.label === label && races.has(r.race))
      .sort((a, b) => b.timestamp - a.timestamp);
    // Still submit an all-sparse character so the audit checks the service's
    // abstention path and reports how many cases it skipped.
    const latest = targets.find(r => usable.has(r.race) && !isLowActivity(r.signature)) || targets[0];
    if (!latest) continue;
    cases.push({ pulseId: handles.get(label), expected, race: latest.race, facingRace: latest.facingRace });
  }
  if (!cases.length) throw new Error("No observed queries");
  return { games, cases };
}

async function evaluate(db, { games, cases }) {
  for (let i = 0; i < games.length; i += 100) await db.games.insertMany(games.slice(i, i + 100));
  const matcher = new OpponentIdentityMatcherService(db);
  let top1 = 0, top5 = 0, leads = 0, wrongLeads = 0;
  const pools = [];
  const skipped = { insufficientActivity: 0 };
  let coldRetries = 0, profilesCompared = 0, withTimeline = 0;
  for (const { pulseId, expected, race, facingRace } of cases) {
    // Simulate an active first encounter with an exact character and no
    // local history. Only pooled replay measurements can produce a result.
    const live = { gameKey: "audit", phase: "match_in_progress",
      players: [{ type: "user" }, { type: "user" }], user: { race: facingRace },
      opponent: { name: "lIlIllIl", toonHandle: pulseId, race } };
    let result = await matcher.findCandidates("audit-caller", pulseId, { live });
    // A cold race index may be building. Retry the identical request,
    // never substitute a local-only search or discard a failed case.
    for (let n = 0; result?.scope?.community?.status === "unavailable" && n < 5; n++) {
      coldRetries++;
      await new Promise(resolve => setTimeout(resolve, 1300));
      result = await matcher.findCandidates("audit-caller", pulseId, { live });
    }
    const community = result?.scope?.community;
    if (!result || result.target.games || result.candidates.some(c => c.source !== "community")
      || JSON.stringify(result).includes("audit-")) throw new Error("Invalid live search");
    if (result.status === "insufficient_data" && result.insufficiency?.code === "insufficient_activity") {
      if (community?.status === "unavailable" || result.candidates.length) throw new Error("Invalid abstention");
      skipped.insufficientActivity++;
      continue;
    }
    if (community?.status !== "searched" || !result.target.communityGames) throw new Error("Invalid live search");
    pools.push(community.profiles);
    profilesCompared += community.compared;
    if (community.fullTimelineGames) withTimeline++;
    const first = expected.has(result.candidates[0]?.pulseId);
    if (first) top1++;
    if (result.candidates.some(c => expected.has(c.pulseId))) top5++;
    if (result.assessment?.status === "lead") {
      leads++;
      if (!first) wrongLeads++;
    }
  }
  return { games: games.length, queries: pools.length, skipped, top1, top5, leads, wrongLeads,
    sameRaceProfiles: pools.length ? [Math.min(...pools), Math.max(...pools)] : [],
    profilesCompared, withTimeline, coldRetries };
}

async function main() {
  const { positionals, values } = parseArgs({ options: { "allow-same-account": { type: "boolean" } }, allowPositionals: true });
  if (positionals.length < 3) throw new Error("Missing inputs");
  const [roster, ladder, index, ...events] = positionals.map(f => JSON.parse(fs.readFileSync(f, "utf8")));
  const input = combine(roster, ladder, index, events, { allowSameAccount: !!values["allow-same-account"] });
  const data = fixture(input);
  const server = await MongoMemoryServer.create({ instance: { ip: "127.0.0.1" } });
  try {
    const db = await connect({ uri: server.getUri(), dbName: "observed_audit", awaitBackgroundIndexes: true });
    try {
      const report = await evaluate(db, data);
      process.stdout.write(JSON.stringify({ ...input.summary, ...report }, null, 2) + "\n");
    } finally {
      await db.close();
    }
  } finally {
    await server.stop();
  }
}

if (require.main === module) main().catch(() => {
  process.stderr.write("Observed live audit failed. Check the roster, ladder, index, event extracts and local test MongoDB binary.\n");
  process.exitCode = 1;
});

module.exports = { fixture, evaluate };
