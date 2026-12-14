"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { unverifiedNames } = require("./evaluate_public.cjs");
const { fixture } = require("./evaluate_observed_database.cjs");
const hash = x => createHash("sha256").update(x).digest("hex");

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
