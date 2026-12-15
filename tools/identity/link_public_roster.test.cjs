"use strict";

const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const test = require("node:test");
const { evaluateAliases } = require("./evaluate_aliases.cjs");
const { linkPublicRoster } = require("./link_public_roster.cjs");

const hash = value => createHash("sha256").update(value).digest("hex");
const toon = id => "1-S2-1-" + id;
const account = (id, proId, group = id) => ({
  toonHandle: toon(id), proId, accountHash: hash("account-" + group),
});

function fixture() {
  const roster = [account(11, 87149), account(12, 87149), account(13, 87150, 50), account(14, 87150, 50)];
  const corpus = { source: "real_sc2_replays", privateMetadata: "private", rows: [] };
  const index = [{ inCorpus: false }];
  function add(id, isBarcode, race = "Terran") {
    const i = corpus.rows.length;
    const meta = { label: hash(toon(id)), replayHash: hash("file-" + i), timestamp: 1700000000 + i, race };
    index.push({ ...meta, inCorpus: true, isBarcode, nameHash: hash("name-" + id) });
    const slot = { slot: 2, set: 1, add: 1, recall: 100, stealSet: 0, stealAdd: 0, clear: 0 };
    const intervals = [5, 15, 30, 20, 20, 9];
    corpus.rows.push({
      ...meta, durationSec: 120, facingRace: "Zerg", privateName: "private",
      signature: {
        version: 3, windowSec: 600,
        controlGroups: {
          activeSeconds: 120, events: 102, recallIntervals: intervals,
          slots: [{ ...slot, doubleTap: 5, recallIntervals: intervals }],
          phases: [{ startSec: 0, endSec: 120, events: 102, slots: [slot] }],
        },
      },
    });
  }
  add(11, true);
  add(12, false);
  add(13, false);
  add(13, false);
  add(14, false);
  add(99, true);
  return { roster, corpus, index, add };
}

test("requires historical barcode and distinct public accounts, preserving all unrelated barcode flags", () => {
  const { roster, corpus, index } = fixture();
  const result = linkPublicRoster(roster, corpus, index);
  assert.equal(result.summary.experiment, "observed_barcode_distinct_accounts");
  assert.equal(result.summary.observedQueries, 1);
  assert.equal(result.summary.maskedQueries, 0);
  assert.equal(result.summary.barcodeRows, 2);
  assert.equal(result.manifest.links.length, 1);
  const [link] = result.manifest.links;
  assert.equal(link.barcode, hash(toon(11)));
  assert.equal(link.known, hash(toon(12)));
  assert.equal(link.source, "pulse_pro");
  assert.match(link.player, /^[0-9a-f]{64}$/);
  assert.equal(result.corpus.rows.find(r => r.label === hash(toon(99))).barcode, true);
  assert.equal(result.corpus.rows.find(r => r.label === link.known).barcode, false);
  const serialized = JSON.stringify(result);
  for (const value of ["private", "proId", "accountHash", "nameHash", index[1].nameHash, roster[0].accountHash, toon(11)]) {
    assert.equal(serialized.includes(value), false);
  }
  const report = evaluateAliases(result.corpus, result.manifest, { split: "all" });
  assert.equal(report.results.development.queries + report.results.holdout.queries, 1);
});

test("retains the validated timing fields and strips other decoder output", () => {
  const { roster, corpus, index } = fixture();
  const clean = { activeSeconds: 120, truncated: false, opening: [[0, 58], [80, 14], [1344, 49]],
    cameraPairs: Array(36).fill(2), changes: [{ atSec: 2, slot: 4, action: "set", types: ["CommandCenter"] }] };
  const row = corpus.rows[0];
  row.timeline = { ...clean, rawEvents: ["private"], changes: [{ ...clean.changes[0], note: "private" }] };
  const joined = linkPublicRoster(roster, corpus, index);
  assert.deepEqual(joined.corpus.rows.find(r => r.label === row.label).timeline, clean);
  row.timeline.opening[1] = [81, 54];
  assert.throws(() => linkPublicRoster(roster, corpus, index), /Invalid layout/);
});

test("same-account observed mode still requires a genuine barcode on a second character", () => {
  const { roster, corpus, index, add } = fixture();
  const options = { allowSameAccount: true };
  assert.equal(linkPublicRoster(roster, corpus, index, options).summary.observedQueries, 1);
  add(14, true);
  const { summary, manifest, corpus: filtered } = linkPublicRoster(roster, corpus, index, options);
  assert.equal(summary.experiment, "observed_barcode_distinct_characters");
  assert.equal(summary.observedQueries, 2);
  assert.equal(summary.maskedQueries, 0);
  assert.equal(manifest.links.find(l => l.source === "pulse_account").barcode, hash(toon(14)));
  assert.deepEqual(filtered.rows.filter(r => r.label === hash(toon(14))).map(r => r.barcode), [true]);
});

test("masked character challenge explicitly includes named queries without relabeling any replay", () => {
  const { roster, corpus, index } = fixture();
  const result = linkPublicRoster(roster, corpus, index, { maskNamed: true });
  assert.equal(result.manifest.experiment, "masked_character_challenge");
  assert.equal(result.summary.maskedQueries, 1);
  assert.equal(result.summary.observedQueries, 1);
  const link = result.manifest.links.find(l => l.source === "pulse_account");
  assert.equal(link.barcode, hash(toon(14)));
  assert.equal(link.known, hash(toon(13)));
  assert.equal(result.corpus.rows.find(r => r.label === link.barcode).barcode, false);
  const report = evaluateAliases(result.corpus, result.manifest, { split: "all" });
  assert.equal(report.results.development.queries + report.results.holdout.queries, 2);
  const shuffled = linkPublicRoster(roster.reverse(), { ...corpus, rows: corpus.rows.reverse() },
    index.reverse(), { maskNamed: true });
  assert.deepEqual(shuffled, result);
});

test("excludes a query's readable games and unlinked sibling characters from all folds", () => {
  const { roster, corpus, index, add } = fixture();
  add(11, false);
  roster.push(account(15, 87149, 11));
  add(15, false);
  const result = linkPublicRoster(roster, corpus, index);
  assert.equal(result.summary.omittedRows, 2);
  assert.equal(result.corpus.rows.some(r => r.label === hash(toon(15))), false);
  assert.deepEqual(result.corpus.rows.filter(r => r.label === hash(toon(11))).map(r => r.barcode), [true]);
});

test("never uses a same-account character, mixed-name main or unrelated race for a real challenge", () => {
  const { roster, corpus, index, add } = fixture();
  assert.throws(() => linkPublicRoster([account(11, 87149, 12), ...roster.slice(1)], corpus, index), /No eligible/);
  corpus.rows[1].race = index[2].race = "Protoss";
  assert.throws(() => linkPublicRoster(roster, corpus, index), /No eligible/);
  add(12, false);
  add(12, true);
  assert.throws(() => linkPublicRoster(roster, corpus, index), /No eligible/);
});

test("rejects ambiguous identities, malformed roster IDs and incomplete or contradictory observations", () => {
  const { roster, corpus, index } = fixture();
  for (const invalid of [account(11, 87149, 77), account(20, 999, 50), account(20, -1),
    { ...roster[0], toonHandle: "private" }, { ...roster[0], accountHash: "unknown" }]) {
    assert.throws(() => linkPublicRoster([...roster, invalid], corpus, index));
  }
  for (const observation of [{ race: "Protoss" }, { timestamp: 1 }, { isBarcode: 1 }, { inCorpus: false }]) {
    assert.throws(() => linkPublicRoster(roster, corpus, [{ ...index[1], ...observation }, ...index.slice(2)]));
  }
  assert.throws(() => linkPublicRoster(roster, corpus, [...index, index[1]]), /Duplicate/);
  assert.throws(() => linkPublicRoster(roster, corpus, [...index, { ...index[1], label: hash("extra") }]), /coverage/);
  corpus.rows[0].barcode = false;
  assert.throws(() => linkPublicRoster(roster, corpus, index), /mismatch/);
  delete corpus.rows[0].barcode;
  corpus.rows[0].signature.private = "hidden";
  assert.throws(() => linkPublicRoster(roster, corpus, index), /coverage/);
});
