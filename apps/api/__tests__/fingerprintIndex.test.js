"use strict";

const { FingerprintIndex, PackedProfile, SINGLE_RACE_LIMIT } = require("../src/services/fingerprintIndex");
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

/** @param {number} [slot] @param {string} [stamp] */
function profile(slot = 1, stamp) {
  const fp = sample(slot);
  return new PackedProfile({ pulseId: "1-S2-1-" + slot, vector: fp.vector, games: fp.games,
    named: true, fingerprint: fp, recent: [sample(slot), sample(slot + 1)], revision: "3/0/9/0", stamp });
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

test("preparation returns independent snapshots as races queue, stream and finish", async () => {
  jest.useFakeTimers();
  const index = new FingerprintIndex();
  const p = profile(1, "one");
  const build = (/** @type {string} */ race) => async () => {
    index.reserve(race, p.bytes);
    await new Promise(resolve => setTimeout(resolve, 100));
    return [p];
  };
  expect(index.preparation("T")).toBeUndefined();
  const t = index.getOrBuild("T", build("T"));
  const z = index.getOrBuild("Z", build("Z"));
  const queued = index.preparation("Z");
  await jest.advanceTimersByTimeAsync(0);
  expect(queued).toEqual({ stage: "queued", profiles: 0 });
  const building = index.preparation("T");
  expect(building).toEqual({ stage: "building", profiles: 1 });
  if (building) building.profiles = 99;
  expect(index.preparation("T")?.profiles).toBe(1);
  await jest.advanceTimersByTimeAsync(100);
  expect(index.preparation("T")).toBeUndefined();
  expect(index.preparation("Z")).toEqual({ stage: "building", profiles: 1 });
  expect(queued).toEqual({ stage: "queued", profiles: 0 });
  await jest.advanceTimersByTimeAsync(100);
  await Promise.all([t, z]);
  expect(index.preparation("Z")).toBeUndefined();
});

test("refresh keeps only stamped profiles and charges retained, replaced and new bytes once", async () => {
  const index = new FingerprintIndex();
  const time = jest.spyOn(Date, "now").mockReturnValue(0);
  const kept = profile(1, "a"), changed = profile(2, "b"), removed = profile(3, "c");
  const replaced = profile(2, "b2"), added = profile(5, "e");
  const previousRows = [kept, changed, removed, profile(4)];
  await index.getOrBuild("P", async () => previousRows);
  time.mockReturnValue(900_000);
  const refresh = index.getOrBuild("P", async previous => {
    if (!previous) throw new Error("Expected recyclable bytes");
    expect([...previous.keys()]).toEqual([kept.pulseId, changed.pulseId, removed.pulseId]);
    expect(previous.get(kept.pulseId)).toBe(kept);
    expect(index.races.get("P")?.bytes).toBe(kept.bytes + changed.bytes + removed.bytes);
    previous.delete(changed.pulseId);
    previous.delete(removed.pulseId);
    index.retained("P", previous);
    expect(index.preparation("P")).toEqual({ stage: "building", profiles: 1 });
    expect(index.races.get("P")?.bytes).toBe(kept.bytes);
    index.reserve("P", replaced.bytes);
    index.reserve("P", added.bytes);
    index.retained("P", new Map()); // An unrelated callback must not reset the current progress.
    expect(index.preparation("P")?.profiles).toBe(3);
    expect(index.races.get("P")?.bytes).toBe(kept.bytes + replaced.bytes + added.bytes);
    return [...previous.values(), replaced, added];
  });
  expect(index.races.get("P")?.ready).toBeUndefined();
  expect(index.getOrBuild("P", async () => previousRows)).toBe(refresh);
  const rows = await refresh;
  expect(rows.map(row => row.stamp)).toEqual(["a", "b2", "e"]);
  expect(rows[0]).toBe(kept);
  expect(index.races.get("P")?.bytes).toBe(kept.bytes + replaced.bytes + added.bytes);
  expect(index.races.get("P")?.previous).toBeUndefined();
});

test("incremental refreshes never reset the six-hour reuse limit", async () => {
  const index = new FingerprintIndex();
  const time = jest.spyOn(Date, "now").mockReturnValue(0);
  const packed = profile(1, "constant");
  await index.getOrBuild("T", async () => [packed]);
  // The final refresh would normally be cached until minute 374.
  for (const minute of [15, 180, 359]) {
    time.mockReturnValue(minute * 60_000);
    const rows = await index.getOrBuild("T", async previous => {
      expect(previous?.get(packed.pulseId)).toBe(packed);
      return [packed];
    });
    expect(rows[0]).toBe(packed);
  }
  time.mockReturnValue(360 * 60_000);
  const renewed = profile(1, "constant");
  const rows = await index.getOrBuild("T", async previous => {
    expect(previous).toBeUndefined();
    expect(index.races.get("T")?.bytes).toBe(0);
    return [renewed];
  });
  expect(rows[0]).toBe(renewed);
});

test("a queued refresh discards profiles that reach six hours while waiting", async () => {
  const index = new FingerprintIndex();
  const time = jest.spyOn(Date, "now").mockReturnValue(0);
  const old = profile(1, "old"), renewed = profile(1, "new");
  await index.getOrBuild("T", async () => [old]);
  time.mockReturnValue(359 * 60_000);
  const active = index.getOrBuild("P", async () => {
    time.mockReturnValue(360 * 60_000);
    return [profile(2)];
  });
  const queued = index.getOrBuild("T", async previous => {
    expect(previous).toBeUndefined();
    expect(index.races.get("T")?.bytes).toBe(0);
    return [renewed];
  });
  expect(index.races.get("T")?.bytes).toBe(old.bytes);
  await active;
  expect((await queued)[0]).toBe(renewed);
  expect(index.getOrBuild("T", async () => [old])).toBe(queued);
});

test("LRU eviction frees a queued refresh's old bytes without losing its single build", async () => {
  jest.useFakeTimers({ now: 0 });
  const old = profile(1, "old"), replacement = profile(1, "new");
  const index = new FingerprintIndex(old.bytes);
  await index.getOrBuild("T", async () => [old]);
  jest.setSystemTime(900_000);
  const active = index.getOrBuild("P", async () => {
    index.reserve("P", old.bytes);
    await new Promise(resolve => setTimeout(resolve, 100));
    return [old];
  });
  const rebuild = jest.fn(async () => [replacement]);
  const queued = index.getOrBuild("T", rebuild);
  expect(index.races.get("T")?.bytes).toBe(old.bytes);
  await jest.advanceTimersByTimeAsync(0);
  expect(index.races.get("T")?.bytes).toBe(0);
  expect(index.preparation("T")).toEqual({ stage: "queued", profiles: 0 });
  expect(index.getOrBuild("T", rebuild)).toBe(queued);
  expect(rebuild).not.toHaveBeenCalled();
  await jest.advanceTimersByTimeAsync(100);
  await active;
  expect((await queued)[0]).toBe(replacement);
  expect(rebuild).toHaveBeenCalledTimes(1);
  expect(rebuild).toHaveBeenCalledWith(undefined);
  expect([...index.races.keys()]).toEqual(["T"]);
});

test("publishing another race cannot clear an active refresh's retained rows or reservations", async () => {
  const time = jest.spyOn(Date, "now").mockReturnValue(0);
  const kept = profile(1, "kept"), added = profile(2, "added");
  const old = profile(3, "old"), changed = profile(5, "new");
  const index = new FingerprintIndex(kept.bytes + added.bytes + old.bytes);
  await index.getOrBuild("T", async () => [kept]);
  time.mockReturnValue(900_000);
  const hot = await index.getOrBuild("P", async () => [old]);
  const active = index.getOrBuild("T", async previous => {
    if (!previous) throw new Error("Expected the previous Terran profile");
    index.retained("T", previous);
    index.reserve("T", added.bytes);
    index.publish("P", hot, new Map([[changed.pulseId, changed]]), Date.now());
    expect([...index.races.keys()]).toEqual(["T"]);
    expect(index.races.get("T")?.bytes).toBe(kept.bytes + added.bytes);
    expect(index.preparation("T")).toEqual({ stage: "building", profiles: 2 });
    expect(index.getOrBuild("T", async () => [])).toBe(active);
    return [...previous.values(), added];
  });
  expect(await active).toEqual([kept, added]);
  expect(hot).toEqual([old]);
  expect(index.preparation("T")).toBeUndefined();
});

test("a concurrent publication cannot reset the single-race byte ceiling of a cold stream", async () => {
  const active = profile(1), old = profile(2), added = profile(3);
  const index = new FingerprintIndex(old.bytes + active.bytes);
  const hot = await index.getOrBuild("P", async () => [old]);
  const building = index.getOrBuild("T", async () => {
    index.reserve("T", active.bytes);
    index.publish("P", hot, new Map([[added.pulseId, added]]), Date.now());
    index.reserve("T", SINGLE_RACE_LIMIT - active.bytes + 1);
    return [active];
  });
  await expect(building).rejects.toThrow("fingerprint_index_capacity");
  expect(index.races.get("T")?.bytes).toBe(0);
  expect(index.races.has("P")).toBe(false);
});

test("a background publication cannot evict a result reserved for a waiting poll", async () => {
  jest.useFakeTimers();
  const active = profile(1), old = profile(2), added = profile(3);
  const index = new FingerprintIndex(old.bytes + active.bytes);
  const hot = await index.getOrBuild("P", async () => [old]);
  const building = index.getOrBuild("T", async () => {
    index.reserve("T", active.bytes);
    await new Promise(resolve => setTimeout(resolve, 100));
    return [active];
  });
  const queued = index.getOrBuild("Z", async () => [added]);
  const waiting = expect(index.acquire("T", building, 50)).rejects.toThrow("fingerprint_index_building");
  await jest.advanceTimersByTimeAsync(100);
  await waiting;
  index.publish("P", hot, new Map([[added.pulseId, added]]), Date.now());
  expect(index.preparation("Z")?.stage).toBe("queued");
  expect(index.races.has("P")).toBe(false);
  expect(index.getOrBuild("T", async () => [])).toBe(building);
  await expect(index.acquire("T", building, 50)).resolves.toEqual([active]);
  await expect(queued).resolves.toEqual([added]);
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

// One race fills this cache. Starting another stream immediately evicts it.
function competingRaces() {
  jest.useFakeTimers({ now: 0 });
  const community = new CommunityFingerprints(/** @type {any} */ ({}), () => false);
  const terran = [profile(1)], protoss = [profile(2)];
  const index = new FingerprintIndex(terran[0].bytes);
  community.index = index;
  const build = jest.spyOn(community, "build").mockImplementation(async ([race]) => {
    const rows = race === "T" ? terran : protoss;
    index.reserve(race, rows[0].bytes);
    await new Promise(resolve => setTimeout(resolve, 5_000));
    return rows;
  });
  const poll = async (/** @type {string} */ race) => {
    const pending = expect(community.readyEntries([race])).rejects.toThrow("fingerprint_index_building");
    await jest.advanceTimersByTimeAsync(1_000);
    await pending;
  };
  return { community, index, build, terran, protoss, poll };
}

test("timed-out polls preserve a completed race until retrieval, then release its queued competitor immediately", async () => {
  const { community, index, build, terran, protoss, poll } = competingRaces();
  await poll("T");
  await poll("P");
  await poll("T");
  await jest.advanceTimersByTimeAsync(60_000);
  expect(index.preparation("T")).toBeUndefined();
  expect(index.preparation("P")?.stage).toBe("queued");
  expect(build).toHaveBeenCalledTimes(1);
  await expect(community.readyEntries(["T"])).resolves.toBe(terran);
  await jest.advanceTimersByTimeAsync(0);
  expect(index.preparation("P")?.stage).toBe("building");
  expect(index.races.has("T")).toBe(false);
  await jest.advanceTimersByTimeAsync(5_000);
  await expect(community.readyEntries(["P"])).resolves.toBe(protoss);
  expect(build).toHaveBeenCalledTimes(2);
});

test("an abandoned search releases the queue 65 seconds after completion despite repeated earlier polls", async () => {
  const { community, index, build, protoss, poll } = competingRaces();
  await poll("T");
  await poll("T");
  await poll("T");
  const queued = community.entries(["P"]);
  await jest.advanceTimersByTimeAsync(2_000); // T finishes at five seconds.
  expect(index.preparation("T")).toBeUndefined();
  await jest.advanceTimersByTimeAsync(64_999);
  expect(index.preparation("P")?.stage).toBe("queued");
  await jest.advanceTimersByTimeAsync(1);
  expect(index.preparation("P")?.stage).toBe("building");
  await jest.advanceTimersByTimeAsync(5_000);
  expect(await queued).toBe(protoss);
  expect(build).toHaveBeenCalledTimes(2);
});

test("direct index consumers without request deadlines never delay the next build", async () => {
  const { community, index, terran, protoss } = competingRaces();
  const first = community.entries(["T"]);
  const next = community.entries(["P"]);
  await jest.advanceTimersByTimeAsync(5_000);
  expect(await first).toBe(terran);
  expect(index.preparation("P")?.stage).toBe("building");
  await jest.advanceTimersByTimeAsync(5_000);
  expect(await next).toBe(protoss);
});

test("expired results cannot leak into refreshed searches, including during failure backoff", async () => {
  const index = new FingerprintIndex();
  const time = jest.spyOn(Date, "now").mockReturnValue(0);
  const build = jest.fn(async () => [profile(1, "stamped")]);
  const old = await index.getOrBuild("T", build);
  time.mockReturnValue(901_000);
  build.mockRejectedValueOnce(new Error("temporary"));
  await expect(index.getOrBuild("T", build)).rejects.toThrow("temporary");
  expect(index.preparation("T")).toBeUndefined();
  expect(index.races.get("T")?.bytes).toBe(0);
  expect(index.races.get("T")?.ready).toBeUndefined();
  expect(index.races.get("T")?.previous).toBeUndefined();
  time.mockReturnValue(925_000);
  await expect(index.getOrBuild("T", build)).rejects.toThrow("temporary");
  expect(build).toHaveBeenCalledTimes(2);
  time.mockReturnValue(932_000);
  expect(await index.getOrBuild("T", build)).not.toBe(old);
  expect(build).toHaveBeenLastCalledWith(undefined);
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
