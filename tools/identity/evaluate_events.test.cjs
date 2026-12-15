"use strict";

const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const test = require("node:test");
const { evaluateEvents } = require("./evaluate_events.cjs");

const hash = value => createHash("sha256").update(value).digest("hex");
const directory = [{ displayName: "Fixture Player", proId: "101" }];
const handle = id => "1-S2-1-" + id;
const event = (...rows) => ({ source: "public_sc2_replays", rows });
const audit = (events, depth = 5) => evaluateEvents(events, depth, directory);

// Synthetic exact matches use slot 1. Rivals differ in both group use and
// action timing, so tests exercise the production scorer and its lead gate.
function row(id, index, slot = 1) {
  const group = { slot, set: 5, add: 5, recall: 100, stealSet: 1, stealAdd: 0, clear: 0 };
  const recallIntervals = [10, 20, 30, 20, 10, 9];
  return {
    label: hash(handle(id)), replayHash: hash("game-" + index), timestamp: 1_700_000_000 + index,
    nameHash: hash(id < 10 ? directory[0].displayName : "Opponent " + id), barcode: false,
    durationSec: 120, race: "Protoss", facingRace: "Protoss",
    signature: {
      version: 3, windowSec: 600,
      controlGroups: {
        activeSeconds: 120, events: 110, recallIntervals,
        slots: [{ ...group, doubleTap: 10, recallIntervals }],
        phases: [{ startSec: 0, endSec: 120, events: 110, slots: [group] }],
      },
      actions: {
        activeSeconds: 120, events: 500, cameraMoves: 100, commands: 200, selectionChanges: 90,
        repeatCommands: 0, queuedCommands: 10,
        actionIntervals: slot === 1 ? [100, 100, 100, 50, 30, 19] : [0, 0, 0, 0, 0, 399],
        phases: [{ startSec: 0, endSec: 120, cameraMoves: 100, commands: 200, selectionChanges: 90, controlGroups: 110 }],
      },
    },
  };
}
const games = (id, offset, slot) => Array.from({ length: 5 }, (_, i) => row(id, offset + i, slot));
const rivals = () => [2, 3, 4, 5].flatMap(slot => games(10 + slot, 10 * slot, slot));
const early = () => event(...games(1, 10), ...rivals());
const late = () => event(...games(2, 100));

test("an idle replay cannot complete an event query's requested depth", () => {
  const target = late();
  target.rows[0].signature = { version: 3, windowSec: 600, actions: {
    activeSeconds: 120, events: 25, commands: 5, selectionChanges: 1, cameraMoves: 19,
    repeatCommands: 0, queuedCommands: 0,
  } };
  assert.equal(audit([early(), target]).eligiblePlayers, 0);
  assert.equal(audit([early(), target], 4).eligiblePlayers, 1);
});

test("ranks once per person against earlier events, reporting people and profile counts separately", () => {
  const events = [late(), event(...games(3, 70)), early()];
  const result = audit(events);
  assert.equal(result.evaluation, "masked_tournament_name_proxy");
  assert.equal(result.calibrated, false);
  assert.equal(result.events, 3);
  assert.equal(result.rows, 35);
  assert.equal(result.eligiblePlayers, 1);
  assert.equal(result.linkedByHandle, 0);
  assert.deepEqual(result.sameRacePoolRange, [6, 6]);
  assert.deepEqual(result.sameRacePlayerRange, [5, 5]);
  assert.equal(result.top1.rate, 1);
  assert.equal(result.top5.rate, 1);
  assert.equal(result.leadCoverage.rate, 1);
  assert.equal(result.leadPrecision.rate, 1);
  assert.equal(result.absentLeadRate.rate, 0);
  assert.deepEqual(audit(events.reverse()), result);
  const json = JSON.stringify(result);
  for (const r of events.flatMap(e => e.rows)) {
    for (const value of [r.label, r.nameHash, r.replayHash, directory[0].displayName]) assert.ok(!json.includes(value));
  }
});

test("matches distinct public handles, rejects contradictory IDs, and treats ambiguous names conservatively", () => {
  const ids = [11, 16].map(id => ({ toonHandle: handle(id), proId: 101 }));
  const events = [event(...games(11, 10), ...rivals()), event(...games(16, 100))];
  assert.equal(audit(events).eligiblePlayers, 0);
  const result = evaluateEvents(events, 3, directory, ids);
  assert.equal(result.linkedByHandle, 1);
  assert.equal(result.top1.count, 1);
  assert.throws(() => evaluateEvents(events, 1, directory, [...ids, { ...ids[0], proId: 202 }]), /Contradictory/);
  assert.throws(() => evaluateEvents(events, 1, directory, [{ ...ids[0], toonHandle: "bad" }]), /Invalid public/);
  const conflict = [{ toonHandle: handle(1), proId: 202 }];
  assert.equal(evaluateEvents([early(), late()], 1, directory, conflict).eligiblePlayers, 0);
  const ambiguous = [...directory, { ...directory[0], proId: "202" }];
  assert.equal(evaluateEvents([early(), late()], 1, ambiguous).eligiblePlayers, 0);
  const repeated = [...directory, { ...directory[0], proId: 101 }];
  assert.equal(evaluateEvents([early(), late()], 1, repeated).eligiblePlayers, 1);
});

test("requires a distinct readable same-race reference in a strictly earlier event", () => {
  const offRace = games(1, 10).map(g => ({ ...g, race: "Zerg" }));
  const hidden = games(1, 10).map(g => ({ ...g, barcode: true }));
  for (const ref of [games(2, 10), offRace, hidden, [...games(1, 10), row(20, 105)]]) {
    const report = audit([event(...ref, ...rivals()), late()]);
    assert.equal(report.eligiblePlayers, 0);
    assert.deepEqual(report.sameRacePlayerRange, []);
    assert.equal(report.top1.rate, null);
    assert.equal(report.absentLeadRate.wilson95, null);
  }
});

test("cannot manufacture a five-person pool or target depth from repeated profiles and duplicate rows", () => {
  const aliases = event(...[1, 3, 4, 5, 6].flatMap(id => games(id, id * 10)));
  assert.equal(audit([aliases, late()]).eligiblePlayers, 0);
  const only = row(2, 100);
  const repeated = event(only, { ...only }, { ...only });
  assert.equal(audit([early(), repeated], 3).eligiblePlayers, 0);
  assert.equal(audit([early(), repeated], 1).eligiblePlayers, 1);
});

test("discards a handle with conflicting names even when one event is internally mixed", () => {
  const changed = { ...row(1, 60), nameHash: hash("Changed name") };
  assert.equal(audit([early(), event(changed), late()]).eligiblePlayers, 0);
  assert.equal(audit([early(), event(changed, row(1, 61)), late()]).eligiblePlayers, 0);
});

test("absent trials remove paired perspectives from every alias, including hidden and same-account games", () => {
  const refs = [];
  for (const id of [1, 2, 3, 4]) {
    const offset = 10 * id;
    refs.push(...games(id, offset).map(g => ({ ...g, barcode: id === 3 })), ...games(10 + id, offset, id + 1));
  }
  const report = audit([event(...refs), late()]);
  assert.equal(report.top1.count, 1);
  assert.deepEqual(report.sameRacePoolRange, [6, 6]);
  assert.deepEqual(report.sameRacePlayerRange, [5, 5]);
  assert.equal(report.absentLeadRate.total, 0);
  assert.equal(report.absentLeadRate.rate, null);
});

test("ranking follows gameplay when an impostor matches the query better than the linked profile", () => {
  const events = [event(...games(1, 10, 8), ...games(11, 60), ...rivals()), late()];
  const result = audit(events);
  assert.equal(result.top1.count, 0);
  assert.equal(result.top5.count, 1);
  assert.equal(result.leadCoverage.rate, 1);
  assert.equal(result.leadPrecision.rate, 0);
  assert.equal(result.absentLeadRate.rate, 1);
});

test("rejects invalid inputs and cross-event replay reuse even with missing name metadata", () => {
  assert.throws(() => audit([early(), late()], 0), /Invalid depth/);
  assert.throws(() => audit([early(), { ...late(), source: "database_signatures" }]), /public event/);
  assert.throws(() => audit([early(), event({ ...row(2, 100), signature: {} })]), /Invalid event signatures/);
  assert.throws(() => audit([early(), event({ ...row(2, 100), barcode: "false" })]), /barcode/);
  const unnamed = { ...row(20, 10), nameHash: undefined };
  assert.throws(() => audit([early(), event(unnamed, ...late().rows)]), /Shared replay/);
});

test("CLI audits all three depths and never prints the roster or invalid input contents", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const { spawnSync } = require("node:child_process");
  const dir = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "sc2-event-test-"));
  const [first, second, mapping] = ["first", "second", "roster"].map(name => path.join(dir, name + ".json"));
  const run = () => spawnSync(process.execPath, [
    require.resolve("./evaluate_events.cjs"), "--roster", mapping, first, second,
  ], { encoding: "utf8" });
  try {
    const publicToons = [11, 16].map(id => ({ toonHandle: handle(id), proId: 101 }));
    fs.writeFileSync(first, JSON.stringify(event(...games(11, 10), ...rivals())));
    fs.writeFileSync(second, JSON.stringify(event(...games(16, 100))));
    fs.writeFileSync(mapping, JSON.stringify(publicToons));
    const valid = run();
    assert.equal(valid.status, 0);
    const reports = JSON.parse(valid.stdout);
    assert.deepEqual(reports.map(r => r.targetGames), [1, 3, 5]);
    assert.ok(reports.every(r => r.linkedByHandle === 1 && r.top1.count === 1));
    assert.doesNotMatch(valid.stdout + valid.stderr, /1-S2-|[a-f0-9]{64}/);
    fs.writeFileSync(mapping, "private-marker");
    const bad = run();
    assert.equal(bad.status, 1);
    assert.equal(bad.stdout, "");
    assert.doesNotMatch(bad.stderr, /private-marker|sc2-event-test-/);
  } finally {
    for (const file of [first, second, mapping]) if (fs.existsSync(file)) fs.unlinkSync(file);
    fs.rmdirSync(dir);
  }
});
