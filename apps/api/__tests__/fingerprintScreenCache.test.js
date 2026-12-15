"use strict";

const { FingerprintScreenCache } = require("../src/services/fingerprintScreenCache");
const { PackedProfile } = require("../src/services/fingerprintIndex");
const { CommunityFingerprints } = require("../src/services/communityFingerprints");
const { newFingerprint, population } = require("../src/services/opponentRaceFingerprint");
const { crossMatch } = require("../src/services/opponentRaceComparison");

const active = () => true;
const target = "1-S2-1-10000";

function community() {
  return new CommunityFingerprints(/** @type {any} */ ({}), () => false);
}

/** @param {number} slot @param {number} [games] */
function sample(slot, games = 4) {
  const fp = newFingerprint();
  fp.games = fp.measured = games;
  fp.paceSamples.sc2 = [210 + slot];
  fp.layout.set("Nexus", new Map([
    [slot, { games, timed: games, times: [2.000000000000003] }],
    [0, { games: 1, timed: 0, times: [] }],
  ]));
  fp.layout.set("Probe", new Map([[1, { games: 1, times: [] }]]));
  fp.assignmentTiming.measured = games;
  fp.assignmentTiming.patterns.set("burst" + slot, {
    games, unitType: slot === 3 ? "Nexus" : "Probe", slots: [slot, 5, 0],
    frames: [1, 2], gapsMs: [45, 89], cameraOrder: [0, 1, 3, 4, 6],
  });
  fp.routines.samples.set("opening", games);
  for (const id of [9, slot, 8]) {
    const key = JSON.stringify({ kind: "opening", steps: [{ slot: id, type: "Nexus" }], cameras: [] });
    fp.routines.records.set(key, { games, times: [Math.PI], ...(id === slot && { together: [1, games] }) });
  }
  fp.vector[slot] = 0.625;
  fp.vector[31] = 1 / 7;
  fp.vector[32] = -0;
  fp.vector[63] = -1;
  fp.vector[64] = 0.333;
  fp.vector[fp.vector.length - 1] = 0.25;
  fp.counts.fill(games);
  fp.counts[2] = 0xffff_ffff;
  fp.rhythm[0] = 1;
  fp.rhythm[slot] = 1;
  fp.rhythm[31] = -0;
  fp.rhythm[fp.rhythm.length - 1] = 1;
  fp.rates.set("save0", [Number.MIN_VALUE]);
  fp.rates.set("save1", [slot + 0.012345678912345]);
  fp.rates.set("queued", [0.31]);
  fp.rates.set("repeat", [-0]);
  for (const key of /** @type {const} */ (["first", "setup", "order", "saves", "swaps"])) {
    fp[key].set(key + slot, 1 / 3);
    fp[key].set(key + "_common", 2 / 3);
  }
  return fp;
}

/** @param {number} id @param {number} slot @param {{named?:boolean, recent?:boolean, apm?:number}} [options] */
function entry(id, slot, options = {}) {
  const fp = sample(slot);
  if (options.apm) fp.paceSamples.sc2 = [options.apm];
  return new PackedProfile({ pulseId: "1-S2-1-" + id, fingerprint: fp, vector: fp.vector, games: fp.games,
    recent: options.recent ? [sample(slot, 1), sample(2, 1), sample(1, 1)] : [],
    named: options.named ?? true, stamp: "v" + slot, revision: "4/0/12/0" });
}

/** @param {FingerprintScreenCache} cache @param {PackedProfile} row */
function requireReader(cache, row) {
  const reader = cache.reader(row);
  if (!reader) throw new Error("Expected a compiled profile");
  return reader;
}

/** The full decoder includes report-only data that the scoring projection deliberately omits.
 * @param {import("../src/services/opponentRaceComparison").Profile} p */
function scoringFields(p) {
  const { games, measured, layout, vector, counts, rates, rhythm, first, setup, order, saves, swaps } = p;
  return { games, measured, layout, vector, counts, rates, rhythm, first, setup, order, saves, swaps };
}

test("a warm reader preserves the exact survey, numeric channels and three recent games", async () => {
  const cache = new FingerprintScreenCache();
  const row = PackedProfile.fromStorage(entry(1, 3, { recent: true }).toStorage());
  const query = sample(3);
  const keys = [...query.routines.records.keys()];
  query.routines.records.delete(keys[0]);
  query.routines.records.delete(keys[2]);
  await cache.warm([row], active);
  const reader = requireReader(cache, row);
  const survey = reader.survey(query);
  expect(survey).toStrictEqual(row.survey(query));
  expect(survey.routines.records.size).toBe(1);
  const { fingerprint, recent } = reader.read(survey);
  expect(scoringFields(fingerprint)).toStrictEqual(scoringFields(row.fingerprint));
  expect(recent.map(scoringFields)).toStrictEqual(row.recent.map(scoringFields));
  expect(Object.is(fingerprint.vector[32], -0)).toBe(true);
  expect(Object.is(fingerprint.rhythm[31], -0)).toBe(true);
  expect(Object.is(fingerprint.rates.get("repeat")?.[0], -0)).toBe(true);
  const frequencies = population([query, survey]);
  const score = crossMatch(query, fingerprint, recent, frequencies);
  expect(score).toBe(crossMatch(query, row.fingerprint, row.recent, frequencies));
  expect(score).not.toBe(crossMatch(query, row.fingerprint, [], frequencies));
  // A skipped routine and a prior read cannot change the next reader's cursor.
  const nextQuery = sample(5);
  expect(requireReader(cache, row).survey(nextQuery)).toStrictEqual(row.survey(nextQuery));
});

test("all ranks, cutoffs and the unique assignment timing match the full decoder across dictionary batches", async () => {
  const service = community();
  const rows = Array.from({ length: 102 }, (_, i) => entry(i + 1, 1 + i % 2));
  const winner = entry(103, 3, { recent: true });
  const fast = entry(104, 3, { apm: 500 });
  const anonymous = entry(105, 3, { named: false });
  const faced = new Set([rows[0].pulseId]);
  rows.push(winner, fast, anonymous);
  const query = sample(3);
  const compare = () => service.compare(rows, query, target, faced, undefined);
  const baseline = await compare();
  expect(baseline.ranks.size).toBe(102);
  expect(baseline.paceExcluded).toEqual(new Set([fast.pulseId]));
  expect(baseline.matched?.id).toBe(winner.pulseId);
  expect(baseline.shortlist.length).toBe(64);
  await service.screenCache.warm(rows, active);
  expect(service.screenCache.reader(anonymous)).toBeUndefined();
  const decode = jest.spyOn(winner, "read");
  const warm = await compare();
  expect(decode).not.toHaveBeenCalled();
  expect(warm).toStrictEqual(baseline);
});

test("reusing scratch maps and channel buffers does not carry a previous player's evidence into a sparse profile", async () => {
  const cache = new FingerprintScreenCache();
  const dense = entry(1, 3, { recent: true });
  const fp = newFingerprint();
  fp.games = 1;
  fp.vector[2] = -0;
  fp.setup.set("Probe", 0.25);
  const sparse = new PackedProfile({ pulseId: "1-S2-1-2", fingerprint: fp, vector: fp.vector, games: 1,
    named: true, recent: [], revision: "1/0/3/0" });
  const scratch = Array.from({ length: 4 }, newFingerprint);
  await cache.warm([dense, sparse], active);
  for (const row of [dense, sparse, dense]) {
    const reader = requireReader(cache, row);
    const result = reader.read(reader.survey(sample(3)), scratch);
    expect(scoringFields(result.fingerprint)).toStrictEqual(scoringFields(row.fingerprint));
    expect(result.recent.map(scoringFields)).toStrictEqual(row.recent.map(scoringFields));
  }
});

test("a tiny memory budget falls back to the full decoder without excluding a candidate", async () => {
  const service = community();
  const rows = [entry(1, 3), entry(2, 4, { recent: true })];
  const compare = () => service.compare(rows, sample(4), target, new Set(), undefined);
  const baseline = await compare();
  service.screenCache = new FingerprintScreenCache(1);
  await service.screenCache.warm(rows, active);
  expect(service.screenCache.bytes).toBe(0);
  expect(service.screenCache.reader(rows[0])).toBeUndefined();
  expect(await compare()).toStrictEqual(baseline);
});

test("a very long career uses exact fallback without retaining skipped strings or blocking later rows", async () => {
  const service = community();
  const first = entry(1, 1), last = entry(3, 3);
  const fp = sample(2, 70_000);
  const key = JSON.stringify({ kind: "shared", steps: [{ slot: 2, type: "Zealot" }], cameras: [] });
  fp.routines.records.set(key, {
    games: fp.games, times: [12.5], together: Array.from({ length: fp.games }, (_, i) => i + 1),
  });
  const large = new PackedProfile({ pulseId: "1-S2-1-2", fingerprint: fp, vector: fp.vector, games: fp.games,
    named: true, recent: [], revision: "70000/0/210000/0" });
  const rows = [first, large, last];
  const compare = () => service.compare(rows, sample(2), target, new Set(), undefined);
  const baseline = await compare();
  const cache = service.screenCache;
  await cache.warm(rows, active);
  expect(cache.reader(large)).toBeUndefined();
  expect(cache.reader(first)).toBeDefined();
  expect(cache.reader(last)).toBeDefined();
  expect(baseline.ranks.has(large.pulseId)).toBe(true);
  expect(await compare()).toStrictEqual(baseline);
  const charged = cache.bytes;
  await cache.warm([first, last], active);
  expect(cache.bytes).toBe(charged);
});

test("a replacement with the same character ID cannot reuse the previous ranking or reader", async () => {
  const service = community();
  const stable = entry(1, 1), old = entry(2, 2), changed = entry(2, 3);
  const before = [stable, old], after = [stable, changed];
  const query = sample(3);
  const compare = (/** @type {PackedProfile[]} */ rows) => service.compare(rows, query, target, new Set(), "same-target");
  await service.screenCache.warm(before, active);
  const previous = await compare(before);
  const oldScore = previous.ranks.get(old.pulseId);
  previous.ranks.delete(old.pulseId);
  expect((await compare(before)).ranks.get(old.pulseId)).toBe(oldScore);
  const oldReader = requireReader(service.screenCache, old);
  const stableRead = jest.spyOn(stable, "read");
  expect(service.screenCache.reader(changed)).toBeUndefined();
  await service.screenCache.warm(after, active);
  expect(stableRead).not.toHaveBeenCalled();
  const updated = await compare(after);
  expect(updated.ranks.get(old.pulseId)).not.toBe(oldScore);
  expect(updated).toStrictEqual(await community().compare(after, query, target, new Set(), undefined));
  expect(oldReader.survey(query)).toStrictEqual(old.survey(query));
  expect(requireReader(service.screenCache, changed).survey(query)).toStrictEqual(changed.survey(query));
});

test("short games still compare original replay openings even when the candidates are warm", async () => {
  const service = community();
  function opener(/** @type {number} */ slot) {
    const fp = sample(slot, 1);
    fp.opening = { seconds: 32, events: new Float32Array([1, slot, 1, 2, 3, 1, 3, 6, 1, 4, 8, 1, 5, 10, 1]) };
    return fp;
  }
  const rows = [1, 3].map(slot => {
    const fp = opener(slot);
    return new PackedProfile({ pulseId: "1-S2-1-" + slot, fingerprint: fp, vector: fp.vector, games: 1,
      named: true, recent: [], revision: "1/0/3/0" });
  });
  const compare = () => service.compare(rows, opener(3), target, new Set(), undefined);
  const baseline = await compare();
  expect(baseline.context).not.toBeNull();
  await service.screenCache.warm(rows, active);
  expect(service.screenCache.reader(rows[0])).toBeDefined();
  const read = jest.spyOn(rows[0], "read");
  expect(await compare()).toStrictEqual(baseline);
  expect(read).toHaveBeenCalled();
});

test("a background fill yields to a first search and resumes even if that search fails", async () => {
  const cache = new FingerprintScreenCache();
  const row = entry(1, 3);
  const read = jest.spyOn(row, "read");
  let resume = () => {};
  const gate = new Promise(resolve => { resume = () => resolve(undefined); });
  const visitor = cache.foreground(async () => {
    await gate;
    throw new Error("interrupted");
  });
  const warming = cache.warm([row], active);
  await new Promise(resolve => setImmediate(resolve));
  expect(read).not.toHaveBeenCalled();
  resume();
  await expect(visitor).rejects.toThrow("interrupted");
  await warming;
  expect(read).toHaveBeenCalledTimes(1);
  expect(cache.reader(row)).toBeDefined();
});

test("a superseded warmup cannot write into the next generation", async () => {
  const cache = new FingerprintScreenCache();
  const initial = Array.from({ length: 80 }, (_, i) => entry(i + 1, 1));
  const latest = entry(300, 3);
  const first = cache.warm(initial, active);
  await cache.warm([latest], active);
  await first;
  expect(requireReader(cache, latest).survey(sample(3))).toStrictEqual(latest.survey(sample(3)));
  expect(cache.reader(initial[79])).toBeUndefined();
});
