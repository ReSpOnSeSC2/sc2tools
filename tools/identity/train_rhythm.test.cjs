"use strict";

const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const test = require("node:test");
const { split, pairs, normalize, fit } = require("./train_rhythm.cjs");
const { rhythmKeys } = require("../../apps/api/src/services/opponentRhythm");

const hash = seed => createHash("sha256").update(seed).digest("hex");
function game(label, n, barcode = false) {
  return {
    label, barcode, race: "Protoss", facingRace: "Terran", replayHash: hash("game-" + n),
    timestamp: 1700000000 + n, durationSec: 180,
    signature: {
      version: 3, windowSec: 600,
      actions: { activeSeconds: 180, events: 100, commands: 90, cameraMoves: 10, selectionChanges: 0,
        queuedCommands: n, repeatCommands: 1, actionIntervals: [n, 1, 5, 2, 1, 1] },
    },
  };
}

test("training keeps public accounts, renamed barcodes, linked files and query files out of references", () => {
  const roster = [1, 2, 3].map(id => ({
    toonHandle: "1-S2-1-" + id, proId: id === 3 ? 2 : 1, accountHash: hash("account-" + id),
  }));
  const [bar, known, unrelated] = roster.map(r => hash(r.toonHandle));
  const label = n => "0000000" + n + "0".repeat(56);
  const rows = [
    game(bar, 1, true), game(known, 2), game(unrelated, 3), game(unrelated, 4),
    game(label(1), 2), game(label(1), 5), // the linked player's opponent in file 2
    game(label(2), 6), game(label(2), 7),
    game(label(3), 7), // opposite perspective of a training query
    game(label(4), 8), game(label(4), 9), // reserved independent test split
    game(label(5), 10, true), game(label(5), 11), game(label(5), 12),
  ];
  const data = split(roster, rows);
  assert.deepEqual(data.queries.map(q => q.key), [label(2) + ":Protoss"]);
  assert.deepEqual(data.references.map(r => r.key), [label(1) + ":Protoss", label(2) + ":Protoss"]);
  assert.deepEqual(split(roster, [...rows].reverse()), data);
  assert.equal(pairs(data)[0].length, 2);
});

test("fitting is deterministic and cannot reward dissimilarity", () => {
  const run = () => {
    const positive = new Float32Array(rhythmKeys.length).fill(0.01);
    const distractor = new Float32Array(rhythmKeys.length).fill(0.2);
    positive[0] = 0.9;
    const sets = [[positive, distractor]];
    normalize(sets);
    return fit(sets);
  };
  const w = run();
  assert.deepEqual(w, run());
  assert.equal(w[0], 0);
  assert.ok(Math.abs(w.reduce((a, b) => a + b) - 1) < 1e-6);
});
