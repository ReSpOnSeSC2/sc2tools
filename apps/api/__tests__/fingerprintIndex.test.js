"use strict";

const { FingerprintIndex, PackedProfile } = require("../src/services/fingerprintIndex");
const { newFingerprint, population } = require("../src/services/opponentRaceFingerprint");
const { crossMatch } = require("../src/services/opponentRaceComparison");
const { identifyRoutines, routineBonus } = require("../src/services/opponentRoutines");
const { CommunityFingerprints } = require("../src/services/communityFingerprints");

/** @param {number} slot */
function sample(slot) {
  const fp = newFingerprint();
  fp.games = 3;
  fp.measured = 3;
  fp.paceSamples.sc2 = [185.5];
  fp.vector[slot] = 0.83;
  fp.counts[0] = 3;
  fp.layout.set("Nexus", new Map([[slot, { games: 3, timed: 3, times: [2.1] }]]));
  fp.routines.samples.set("opening", 3);
  for (const other of [slot, 4]) {
    const steps = [{ slot: other, type: "Nexus" }, { slot: 2, type: "Probe" }];
    fp.routines.records.set(JSON.stringify({ kind: "opening", steps, cameras: [] }), { games: 3, times: [2.61] });
  }
  return fp;
}

/** @param {number} [slot] */
function profile(slot = 1) {
  const fp = sample(slot);
  return new PackedProfile({ pulseId: "1-S2-1-" + slot, vector: fp.vector, games: fp.games,
    named: true, fingerprint: fp, recent: [sample(slot), sample(slot + 1)], revision: "3/0/9/0" });
}

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

test("compact surveys preserve population, scores and routine matches without retaining unrelated keys", () => {
  const q = sample(1), p = sample(3);
  const packed = profile(3);
  const survey = packed.survey(q);
  expect(survey.routines.records.size).toBe(1);
  expect(packed.fingerprint.routines.records.size).toBe(2);
  expect(Array.from(packed.vector)).toEqual(Array.from(p.vector));
  expect(packed.paceSamples).toEqual(p.paceSamples);
  expect(population([survey])).toEqual(population([p]));
  const routines = identifyRoutines(q, [survey]);
  expect(routines).toEqual(identifyRoutines(q, [p]));
  expect(routineBonus(q, survey, routines)).toBe(routineBonus(q, p, routines));
  const result = packed.read(survey);
  expect(crossMatch(q, result.fingerprint, result.recent, population([survey])))
    .toBe(crossMatch(q, p, [sample(3), sample(4)], population([p])));
  expect(JSON.stringify(packed)).not.toMatch(/Nexus|Probe|routines|vector/);
});

test("concurrent races build one at a time and matching callers share the same work", async () => {
  const index = new FingerprintIndex();
  let active = 0, peak = 0;
  const build = jest.fn(async () => {
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
    return [profile()];
  });
  const first = index.getOrBuild("T", build);
  const next = index.getOrBuild("Z", build);
  expect(index.getOrBuild("T", build)).toBe(first);
  await Promise.all([first, next]);
  expect(peak).toBe(1);
  expect(build).toHaveBeenCalledTimes(2);
});

test("a cold search returns a warming signal and polling reuses the original build", async () => {
  jest.useFakeTimers();
  const db = /** @type {any} */ ({});
  const community = new CommunityFingerprints(db, () => false);
  const rows = [profile()];
  const build = jest.spyOn(community, "build").mockImplementation(async () => {
    await new Promise(resolve => setTimeout(resolve, 5000));
    return rows;
  });
  const first = expect(community.readyEntries(["T"])).rejects.toThrow("fingerprint_index_building");
  await jest.advanceTimersByTimeAsync(1000);
  await first;
  await jest.advanceTimersByTimeAsync(4000);
  await expect(community.readyEntries(["T"])).resolves.toBe(rows);
  expect(build).toHaveBeenCalledTimes(1);
});

test("expired results cannot leak into refreshed searches, including during failure backoff", async () => {
  const index = new FingerprintIndex();
  const time = jest.spyOn(Date, "now").mockReturnValue(0);
  const build = jest.fn(async () => [profile()]);
  const old = await index.getOrBuild("T", build);
  time.mockReturnValue(901_000);
  build.mockRejectedValueOnce(new Error("temporary"));
  await expect(index.getOrBuild("T", build)).rejects.toThrow("temporary");
  time.mockReturnValue(925_000);
  await expect(index.getOrBuild("T", build)).rejects.toThrow("temporary");
  expect(build).toHaveBeenCalledTimes(2);
  time.mockReturnValue(932_000);
  expect(await index.getOrBuild("T", build)).not.toBe(old);
  expect(build).toHaveBeenCalledTimes(3);
});

test("evicts complete races in least-recently-used order and keeps every player in a large race", async () => {
  const p = profile();
  const index = new FingerprintIndex(p.bytes * 2);
  const one = jest.fn(async () => [p]);
  for (const race of ["T", "Z", "T", "P", "T"]) await index.getOrBuild(race, one);
  expect(one).toHaveBeenCalledTimes(3);
  const rows = [profile(1), profile(2), profile(3)];
  await expect(index.getOrBuild("Z", async () => rows)).resolves.toBe(rows);
  expect([...index.races.keys()]).toEqual(["Z"]);
  await expect(index.getOrBuild("Z", one)).resolves.toBe(rows);
  expect(one).toHaveBeenCalledTimes(3);
});

test("refuses an over-capacity stream rather than publishing a partial index", async () => {
  const index = new FingerprintIndex();
  const build = jest.fn(async () => {
    index.reserve("P", 80 * 1024 * 1024);
    index.reserve("P", 17 * 1024 * 1024);
    return [profile()];
  });
  await expect(index.getOrBuild("P", build)).rejects.toThrow("fingerprint_index_capacity");
  expect(index.races.get("P")?.bytes).toBe(0);
  await expect(index.getOrBuild("P", build)).rejects.toThrow("fingerprint_index_capacity");
  expect(build).toHaveBeenCalledTimes(1);
});
