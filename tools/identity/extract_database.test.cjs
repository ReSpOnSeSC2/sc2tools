"use strict";

// Loopback-only, synthetic records. Never falls back to the app database
// or downloads a binary when the test environment has none cached.
process.env.MONGOMS_RUNTIME_DOWNLOAD = "false";
const { before, after, test } = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { createRequire } = require("node:module");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const api = createRequire(require.resolve("../../apps/api/package.json"));
const { MongoMemoryServer } = api("mongodb-memory-server");
const { MongoClient } = api("mongodb");
const { extractDatabase } = require("./extract_database.cjs");
const { evaluateAliases } = require("./evaluate_aliases.cjs");
const { perspectiveTag } = api("./src/services/archivedGroupLayout");

let server, client, dir, sequence = 0;
const queries = [];
before(async () => {
  server = await MongoMemoryServer.create({ instance: { ip: "127.0.0.1" } });
  client = await new MongoClient(server.getUri(), { monitorCommands: true }).connect();
  client.on("commandStarted", (entry) => queries.push(entry.commandName));
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "alias-extract-"));
});
after(async () => {
  await client?.close();
  await server?.stop();
  if (dir) await fs.rm(dir, { force: true, recursive: true });
});

const digest = (s) => createHash("sha256").update(s).digest("hex");
const handle = (n) => "1-S2-1-" + String(800000 + n);
const label = (n) => digest(handle(n));
const name = (n) => n % 2 ? "lIlIIlIl" : "FakeVisibleName" + n;
const cid = (n) => String(500000 + n);
const signature = (version = 3) => ({
  version, windowSec: 600,
  controlGroups: {
    activeSeconds: 600, events: 100,
    slots: [{ slot: 1, set: 1, add: 0, recall: 99, doubleTap: 3 }],
  },
});
function game(me, them, tick, overrides) {
  return {
    userId: "FakePrivateOwner", gameId: "FakePrivateGame" + tick, date: new Date((1700000000 + tick) * 1000),
    durationSec: 600, matchFormat: "1v1", playerCount: 2, playSignatureSha256: digest("fake-replay-" + tick),
    myToonHandle: handle(me), myDisplayName: name(me), myRace: "Terran", myPlaySignature: signature(2),
    opponent: { toonHandle: handle(them), pulseId: handle(them), displayName: name(them), race: "Terran",
      playSignature: signature(), notes: "FakePrivateNote" },
    ...overrides,
  };
}
const review = (a, b, active = true) => ({
  active, kind: "link", source: { toonHandle: handle(a) }, target: { toonHandle: handle(b) },
  sourceKeys: ["toon:" + handle(a)], targetKeys: ["toon:" + handle(b)], groupKey: "identity:toon:" + handle(b),
});
const pulse = (n, proId, accountId = cid(n)) => ({
  toonHandle: handle(n), pulseCharacterId: cid(n), accountId, proId, proNickname: "FakeVisibleName",
});

async function fixture(games, reviews = [], pulseLinks = [], pulseAccounts = [], reports = []) {
  const db = client.db("synthetic_" + ++sequence);
  for (const [collection, rows] of [
    ["games", games], ["player_identities", reviews], ["pulse_character_links", pulseLinks], ["pulse_accounts", pulseAccounts],
    ["community_reports", reports],
  ]) {
    if (rows.length) await db.collection(collection).insertMany(rows);
  }
  return { db, folder: path.join(dir, "out-" + sequence) };
}
async function output(folder) {
  const files = await fs.readdir(folder);
  assert.deepEqual(files.sort(), ["corpus.json", "links.json"]);
  const corpus = JSON.parse(await fs.readFile(path.join(folder, "corpus.json"), "utf8"));
  const manifest = JSON.parse(await fs.readFile(path.join(folder, "links.json"), "utf8"));
  assert.doesNotMatch(JSON.stringify({ corpus, manifest }), /Fake|1-S2-1-|lIlIIlIl|userId|gameId|toonHandle|notes/);
  assert.equal(corpus.source, "database_signatures");
  return { corpus, manifest };
}
async function run(...args) {
  const { db, folder } = await fixture(...args);
  queries.length = 0;
  const counts = await extractDatabase(db, folder);
  assert.ok(queries.every((query) => ["find", "getMore", "killCursors"].includes(query)), queries.join(","));
  assert.ok(queries.includes("find"));
  return { counts, ...await output(folder) };
}

test("reads both perspectives, safely dedupes reversed uploads, chooses richer signatures and runs the blind evaluator", async () => {
  const original = game(100, 1, 0);
  const reverse = game(1, 100, 0, { gameId: "OtherPerspective", playSignatureSha256: digest("different-export") });
  const legacy = game(100, 2, 2000);
  delete legacy.myPlaySignature;
  delete legacy.playSignatureSha256;
  legacy.opponent.playSignature = signature(1);
  const { counts, corpus, manifest } = await run([original, reverse, legacy], [review(1, 2)]);
  assert.equal(counts.rows, 3);
  assert.equal(counts.duplicatePerspectives, 2);
  const both = corpus.rows.filter((row) => row.timestamp === 1700000000);
  assert.equal(new Set(both.map((row) => row.replayHash)).size, 1);
  assert.deepEqual(both.map((row) => row.signature.version), [3, 3]);
  assert.ok(!both.some((row) => row.replayHash === original.playSignatureSha256));
  assert.equal(corpus.rows.find((row) => row.label === label(2)).signature.version, 1);
  assert.deepEqual(manifest.links, [{ barcode: label(1), known: label(2), player: digest(review(1, 2).groupKey), source: "reviewed" }]);
  const report = evaluateAliases(corpus, manifest, { split: "all" });
  assert.equal(report.validRows, 3);
  assert.equal(report.duplicateRows, 0);
});

function timeline(n, sha256, slot) {
  return {
    version: 1, sha256, perspective: perspectiveTag(handle(n), "Terran"), owner: "FakePrivateOwner",
    activeSeconds: 600, truncated: false,
    changes: [{ atSec: 5, slot, action: "set", types: ["CommandCenter"], notes: "FakePrivateNote" }],
  };
}

test("prefers verified layouts in either upload order without exporting file, character or extra metadata", async () => {
  for (const reverse of [false, true]) {
    const bare = game(100, 1, 20);
    const rich = game(1, 100, 20);
    const sha256 = rich.playSignatureSha256;
    rich.replayFile = { sha256 };
    rich.myFullGroupLayout = timeline(1, sha256, 4);
    rich.opponent.fullGroupLayout = timeline(100, sha256, 8);
    const timing = { opening: [[0, 1], [2, 65]], cameraPairs: Array(36).fill(3) };
    Object.assign(rich.myFullGroupLayout, timing);
    const { counts, corpus, manifest } = await run([...(reverse ? [rich, bare] : [bare, rich]), game(100, 2, 50)],
      [review(1, 2)]);
    assert.equal(counts.timelines, 2);
    assert.equal(counts.duplicatePerspectives, 2);
    assert.equal(counts.rows, 4);
    for (const [n, slot] of [[1, 4], [100, 8]]) {
      const row = corpus.rows.find(r => r.timestamp === 1700000020 && r.label === label(n));
      assert.deepEqual(row.timeline, { activeSeconds: 600, truncated: false, ...(n === 1 ? timing : {}),
        changes: [{ atSec: 5, slot, action: "set", types: ["CommandCenter"] }] });
      assert.ok(!JSON.stringify(corpus).includes(perspectiveTag(handle(n), "Terran")));
    }
    assert.ok(!JSON.stringify(corpus).includes(sha256));
    assert.equal(evaluateAliases(corpus, manifest, { split: "all", fullPool: true, targetGames: "available" }).validRows, 4);
  }
});

test("ignores stale, missing, malformed and wrong-side archive evidence while preserving usable signatures", async () => {
  const rows = [1, 2, 3, 4, 5].map(tick => {
    const g = game(100, 1, tick);
    const sha256 = g.playSignatureSha256;
    g.replayFile = { sha256 };
    g.myFullGroupLayout = timeline(100, sha256, 3);
    g.opponent.fullGroupLayout = timeline(1, sha256, 5);
    return g;
  });
  delete rows[0].replayFile;
  rows[1].myFullGroupLayout.sha256 = rows[1].opponent.fullGroupLayout.sha256 = digest("stale");
  rows[2].myFullGroupLayout.perspective = perspectiveTag(handle(1), "Terran");
  rows[2].opponent.fullGroupLayout.perspective = perspectiveTag(handle(1), "Zerg");
  rows[3].myFullGroupLayout.changes[0].slot = 10;
  rows[3].opponent.fullGroupLayout.changes[0].atSec = 601;
  rows[4].myFullGroupLayout.cameraPairs = Array(37).fill(3);
  rows[4].opponent.fullGroupLayout.opening = [[0, 51]];
  const { counts, corpus } = await run(rows);
  assert.equal(counts.timelines, 0);
  assert.equal(counts.rows, 10);
  assert.ok(corpus.rows.every(row => row.signature && !("timeline" in row)));
});

test("uses only current authoritative Pulse IDs, including a separate toon directory and reviewed exact CID keys", async () => {
  const rows = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => game(100, n, n * 1000));
  const links = [pulse(1, "61"), { ...pulse(2, "61"), toonHandle: null },
    pulse(3, null, "75"), pulse(4, null, "75"), pulse(5, "88"), pulse(6, "88"),
    pulse(7, "99", "300"), pulse(8, "99", "300")];
  const reviewed = { ...review(5, 6), source: { pulseCharacterId: cid(5) }, sourceKeys: ["pulse:" + cid(5)] };
  const { manifest } = await run(rows, [reviewed], links, [{ toonHandle: handle(2), pulseCharacterId: cid(2) }]);
  const byTarget = new Map(manifest.links.map((link) => [link.barcode, link]));
  assert.equal(byTarget.size, 4);
  for (const [n, source] of [[1, "pulse_pro"], [3, "pulse_account"], [5, "reviewed"], [7, "pulse_account"]]) {
    assert.equal(byTarget.get(label(n)).known, label(n + 1));
    assert.equal(byTarget.get(label(n)).source, source);
  }
});

test("does not infer aliases from spelling, uploader metadata, inactive reviews or model outcomes", async () => {
  const rows = [1, 2, 3, 4].map((n) => game(100, n, n));
  for (const row of rows) {
    row.opponent.pulseCharacterId = cid(1);
    row.opponent.revealedName = "FakeVisibleName2";
    row.opponent.assessment = { status: "lead" };
  }
  rows[3].opponent.displayName = rows[1].opponent.displayName;
  const { manifest } = await run(rows, [review(1, 2, false), { ...review(3, 4), kind: "suggestion" }]);
  assert.deepEqual(manifest.links, []);
});

test("discards contradictions between the two caches, conflicting approvals, opposing players and different pro IDs", async () => {
  const rows = Array.from({ length: 10 }, (_, n) => game(100, n + 1, n + 1));
  rows.push(game(7, 8, 1100));
  const { manifest } = await run(rows, [review(3, 4), review(3, 6), review(7, 8), review(9, 10)],
    [pulse(1, "5"), pulse(2, "5"), pulse(9, "11"), pulse(10, "12")],
    [{ toonHandle: handle(2), pulseCharacterId: cid(111) }]);
  assert.deepEqual(manifest.links, []);
});

test("never reuses stale approval group IDs or merges disconnected groups under one key", async () => {
  const rows = [1, 2, 3, 4, 5, 6].map((n) => game(100, n, n));
  const { manifest } = await run(rows, [
    { ...review(1, 2), groupKey: "pro:50" },
    { ...review(3, 4), groupKey: "acct:999" },
    { ...review(5, 6), groupKey: "acct:999" },
  ], [pulse(2, "51")]);
  assert.deepEqual(manifest.links, []);
});

test("excludes unlabelled siblings of an approved pair from the background and the absent-player trial", async () => {
  const rows = [1, 2, 4, 6].map((n) => game(100, n, n));
  const { corpus, manifest, counts } = await run(rows, [review(1, 2)], [pulse(2, "89"), pulse(4, "89")]);
  assert.equal(counts.omittedSiblings, 1);
  assert.equal(manifest.links.length, 1);
  assert.ok(!corpus.rows.some((row) => row.label === label(4)));
  assert.ok(corpus.rows.some((row) => row.label === label(6)));
  assert.equal(evaluateAliases(corpus, manifest, { split: "all" }).validRows, 7);
});

test("excludes the latest resolved removals and ignores unresolved or superseded ones", async () => {
  const rows = [1, 2, 3, 4].map((n) => game(100, n, n));
  const decision = (n, tick, resolution) => ({
    targetType: "opponent", targetId: handle(n), resolvedAt: tick ? new Date(tick) : null, resolution,
  });
  const reports = [decision(1, 20, "remove"), decision(1, 10, "dismiss"),
    decision(2, null, "remove"), decision(3, 20, "dismiss"), decision(3, 10, "remove")];
  const { corpus, manifest, counts } = await run(rows, [review(1, 2), review(3, 4)], [], [], reports);
  assert.equal(counts.removedProfiles, 1);
  assert.ok(!corpus.rows.some((row) => row.label === label(1)));
  assert.ok(corpus.rows.some((row) => row.label === label(2)));
  assert.deepEqual(manifest.links.map((row) => row.barcode), [label(3)]);
});

test("rejects replay identity collisions, hidden, resumed and invalid records while retaining independent valid evidence", async () => {
  const conflict = game(102, 11, 22);
  const anonymous = game(100, 2, 42, { myPlaySignature: null });
  delete anonymous.opponent.displayName;
  const { corpus, counts } = await run([
    game(100, 1, 10), game(100, 2, 10),
    conflict, game(103, 12, 24, { replayFile: { sha256: conflict.playSignatureSha256 }, playSignatureSha256: undefined }),
    game(100, 2, 31, { excluded: true }), game(100, 2, 32, { _deleted: true }),
    game(100, 2, 33, { _deletionPending: true }), game(100, 2, 34, { isResumedFromReplay: true }),
    game(100, 2, 35, { matchFormat: "team" }), game(100, 2, 36, { playerCount: 4 }),
    game(100, 2, 37, { myRace: "Unknown" }), anonymous,
    game(100, 4, 43, { myPlaySignature: { ...signature(), privateData: "FakePrivateNote" } }),
  ]);
  assert.equal(counts.conflictingMatches, 4);
  assert.equal(counts.invalidMetadata, 1);
  assert.equal(counts.invalidSignatures, 1);
  assert.equal(counts.unknownRole, 1);
  assert.deepEqual(corpus.rows.map((row) => row.label), [label(4)]);
});

test("uses one current role for renamed accounts and iterates all cursor batches", async () => {
  const rows = Array.from({ length: 180 }, (_, i) => game(100, 1, i + 1000));
  rows.at(-1).opponent.displayName = "FakeVisibleName2";
  const { counts, corpus } = await run(rows);
  assert.equal(counts.rows, 181);
  assert.equal(counts.roleChanges, 179);
  assert.equal(counts.barcodeRows, 0);
  assert.ok(corpus.rows.every((row) => !row.barcode));
  assert.ok(queries.includes("getMore"));
});

test("keeps only genuine observed barcode games when a public character changes its name", async () => {
  const past = game(100, 1, 20);
  past.opponent.displayName = name(4);
  const ambiguous = game(100, 1, 22);
  const copy = game(100, 1, 22);
  copy.opponent.displayName = name(4);
  const masked = game(100, 1, 25, { myRace: "t" });
  masked.opponent.race = "TERRAN";
  const { corpus, manifest, counts } = await run([masked, past, ambiguous, copy, game(100, 2, 10)], [review(1, 2)]);
  assert.equal(counts.roleChanges, 1);
  assert.equal(counts.barcodeRows, 1);
  const observed = corpus.rows.filter((row) => row.label === label(1));
  assert.equal(observed.length, 1);
  assert.equal(observed[0].timestamp, 1700000025);
  assert.equal(observed[0].race, "Terran");
  assert.equal(observed[0].facingRace, "Terran");
  assert.equal(manifest.links.length, 1);
});

test("the CLI uses only the supplied loopback database, requires a fresh folder and never prints raw errors", async () => {
  const { db, folder } = await fixture([game(100, 1, 100), game(100, 2, 200)], [review(1, 2)]);
  const cmd = (args, uri = server.getUri()) => spawnSync(process.execPath, [require.resolve("./extract_database.cjs"), ...args], {
    encoding: "utf8", env: { ...process.env, MONGODB_URI: uri, MONGODB_DB: db.databaseName },
  });
  const result = cmd(["--output", folder]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).links, 1);
  const beforeExport = await output(folder);
  for (const failed of [cmd(["--output", folder]), cmd(["--output", folder], ""),
    cmd(["--output", folder], "invalidFakeSecret"), cmd(["--uri", "FakeSecret"])]) {
    assert.notEqual(failed.status, 0);
    assert.doesNotMatch(failed.stdout + failed.stderr, /Fake|mongodb:\/\//);
  }
  assert.deepEqual(await output(folder), beforeExport);
});
