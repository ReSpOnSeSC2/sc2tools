"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { unverifiedNames } = require("./evaluate_public.cjs");
const { fixture, evaluate } = require("./evaluate_observed_database.cjs");
const { OpponentIdentityMatcherService } = require("../../apps/api/src/services/opponentIdentityMatcher");
const { currentFullGroupLayout } = require("../../apps/api/src/services/archivedGroupLayout");
const hash = x => createHash("sha256").update(x).digest("hex");

test("live audit reports low activity separately without hiding other insufficient-data errors", async t => {
  const data = { games: [], cases: [{ pulseId: "target", race: "Protoss", facingRace: "Zerg", expected: new Set() }] };
  const response = { status: "insufficient_data", insufficiency: { code: "insufficient_activity" },
    target: { games: 0 }, candidates: [] };
  t.mock.method(OpponentIdentityMatcherService.prototype, "findCandidates", async () => response);
  const report = await evaluate({}, data);
  assert.equal(report.queries, 0);
  assert.equal(report.skipped.insufficientActivity, 1);
  assert.deepEqual(report.sameRaceProfiles, []);
  response.insufficiency.code = "target_signature_missing";
  await assert.rejects(evaluate({}, data), /Invalid live search/);
});

test("only unique, unlinked, consistent public event names get a post-ranking annotation", () => {
  const entries = ["A", "B", "B", "C"].map((displayName, i) => ({ displayName, proId: String(i + 1) }));
  const row = (label, name) => ({ label: hash(label), nameHash: hash(name), barcode: false });
  const event = { source: "public_sc2_replays", rows: [
    row("a", "A"), row("a", "A"), row("b", "B"), row("unknown", "U"),
    row("changed", "A"), row("changed", "C"), row("changed", "A"),
    row("verified", "A"), { ...row("bars", "A"), barcode: true },
  ] };
  assert.deepEqual([...unverifiedNames([event], [{ toonHandle: "verified" }], entries)],
    [["background:" + hash("a"), hash("sc2pulse:pro:1")]]);
  assert.throws(() => unverifiedNames([{ ...event, source: "real_sc2_replays" }], [], entries));
});

test("a full-pool fixture hides identity links and puts both perspectives in one game", () => {
  const row = (id, file, barcode = false) => ({
    label: hash(id), replayHash: hash(file), barcode, timestamp: 1700000000,
    race: "Zerg", facingRace: "Zerg", signature: { version: 3 }, durationSec: 240,
  });
  const rows = [row("a", "one", true), row("b", "one"), row("c", "two")];
  const manifest = { links: [{ barcode: hash("a"), known: hash("c") }] };
  const input = { corpus: { rows }, manifest };
  const { games, cases } = fixture(input);
  assert.equal(games.length, 2);
  assert.equal(games[0].myPlaySignature, rows[1].signature);
  assert.equal(games[0].opponent.pulseId, cases[0].pulseId);
  assert.ok(cases[0].expected.has(games[1].opponent.pulseId));
  assert.equal(JSON.stringify(games).includes(hash("c")), false);
  rows[1].race = "Protoss";
  assert.throws(() => fixture(input), /Inconsistent/);
  rows[0].barcode = false;
  assert.throws(() => fixture(input), /observed/);
});

test("live audit keeps both verified layouts and uses the latest race with a reference", () => {
  const row = (label, file, timestamp, race, facingRace, barcode = false) => ({
    label: hash(label), replayHash: hash(file), barcode, timestamp, race, facingRace,
    signature: { version: 3 }, durationSec: 1200,
    timeline: { activeSeconds: 1200, truncated: false, changes: [
      { slot: 5, atSec: 789, types: ["Zealot"], action: "set" },
    ] },
  });
  const rows = [
    row("a", "later", 1700001000, "Terran", "Protoss", true),
    row("a", "earlier", 1700000000, "Protoss", "Zerg", true),
    row("b", "earlier", 1700000000, "Zerg", "Protoss"),
    row("c", "main", 1699999000, "Protoss", "Terran"),
  ];
  const input = { corpus: { rows }, manifest: { links: [{ barcode: hash("a"), known: hash("c") }] } };
  rows[1].timeline.opening = [[0, 63], [2, 31]];
  rows[1].timeline.rawEvents = ["private"];
  rows[1].timeline.changes[0].privateNote = "private";
  rows[2].timeline.cameraPairs = Array(36).fill(15);
  const { games, cases } = fixture(input);
  assert.equal(cases.length, 1);
  assert.equal(cases[0].race, "Protoss");
  assert.equal(cases[0].facingRace, "Zerg");
  const { myFullGroupLayout, myToonHandle, opponent, replayFile } = games[1];
  assert.deepEqual(opponent.fullGroupLayout.opening, rows[1].timeline.opening);
  assert.deepEqual(myFullGroupLayout.cameraPairs, rows[2].timeline.cameraPairs);
  assert.ok(!JSON.stringify(games).includes("private"));
  assert.ok(currentFullGroupLayout(opponent.fullGroupLayout, replayFile.sha256, cases[0].pulseId, "Protoss"));
  assert.ok(currentFullGroupLayout(myFullGroupLayout, replayFile.sha256, myToonHandle, "Zerg"));
  assert.ok(!currentFullGroupLayout(myFullGroupLayout, replayFile.sha256, cases[0].pulseId, "Protoss"));
  rows[1].timeline.changes[0].slot = 10;
  assert.throws(() => fixture(input), /Invalid layout/);
});
