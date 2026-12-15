"use strict";

const { deflateSync } = require("node:zlib");
const { PackedProfile } = require("../src/services/fingerprintIndex");
const { unpack } = require("../src/services/fingerprintCodec");
const { newFingerprint } = require("../src/services/opponentRaceFingerprint");

function example() {
  const fp = newFingerprint();
  fp.games = 3;
  fp.paceSamples.events = [199.000000000001];
  fp.cameraMass = Math.PI;
  fp.vector[7] = 1 / 7;
  fp.counts[2] = 0xffff_ffff;
  fp.rhythm[4] = -0;
  fp.order.set("Marine>Bunker", 0.12345678901234567);
  fp.rates.set("screens", [Number.MIN_VALUE, -0]);
  fp.layout.set("CommandCenter", new Map([
    [3, { games: 2, times: [1.123456789012345], timed: 2 }],
    [0, { games: 1, times: [] }],
  ]));
  fp.routines.records.set("shared", { games: 2, times: [4.2], together: [1, 3] });
  fp.assignmentTiming.patterns.set("triple", {
    unitType: "Nexus", games: 1, slots: [3, 5, 0], frames: [2, 3], gapsMs: [89, 134], cameraOrder: [2, 1],
  });
  fp.style.matchups.set("P", { buildGames: 1, steps: new Map([["Nexus", 1]]), times: new Map(), pairs: new Map() });
  fp.style.phases.set(120, { games: 2, shares: [new Map([[14, 2]]), new Map(), new Map(), new Map()] });
  const recent = newFingerprint();
  recent.games = 1;
  recent.opening = { seconds: 3.14, events: new Float32Array([42, 3, 4, 0.2, 42]).subarray(1, 4) };
  return {
    pulseId: "1-S2-1-111", vector: fp.vector, games: fp.games, named: true, revision: "3/0/9/0", stamp: "test",
    fingerprint: fp, recent: [recent], periods: [{ day: 123.456, mmr: 4278.5, games: 3 }],
  };
}

test("portable storage restores exact maps, numbers, channels, optional fields and recent examples", () => {
  const row = example();
  const packed = new PackedProfile(row);
  const saved = packed.toStorage();
  const restored = PackedProfile.fromStorage(saved);
  expect(Buffer.isBuffer(saved)).toBe(true);
  expect(restored).toEqual(packed);
  expect(restored.bytes).toBe(packed.bytes);
  expect(restored.read(restored.survey())).toStrictEqual({
    fingerprint: row.fingerprint, recent: row.recent, periods: row.periods,
  });
  expect(restored.fingerprint.layout.get("CommandCenter")?.get(0)?.games).toBe(1);
  expect(Object.is(restored.fingerprint.rhythm[4], -0)).toBe(true);
  expect(restored.toStorage()).toEqual(saved);
  expect(JSON.stringify(restored)).not.toMatch(/Nexus|CommandCenter|vector|routines/);
});

test("transport buffers never alias the cached bytes and every decode is independent", () => {
  const packed = new PackedProfile(example());
  const wire = packed.toStorage();
  const restored = PackedProfile.fromStorage(wire);
  wire.fill(0);
  const fp = restored.fingerprint;
  fp.layout.clear();
  fp.vector.fill(-1);
  expect(restored.fingerprint).toEqual(packed.fingerprint);
  expect(restored.toStorage()).toEqual(packed.toStorage());
});

test("serializes only gameplay fields even when the caller supplies extra properties", () => {
  const row = example();
  const expected = new PackedProfile(row).toStorage();
  Object.assign(row, { userId: "owner", displayName: "player" });
  Object.assign(row.fingerprint, { replayFile: "raw", notes: "not gameplay" });
  Object.assign(row.recent[0], { opponent: { userId: "other" } });
  expect(new PackedProfile(row).toStorage()).toEqual(expected);
});

test("rejects unsupported, oversized, incomplete and inconsistent envelopes before using metadata", () => {
  const bytes = new PackedProfile(example()).toStorage();
  const version = Buffer.from(bytes), length = Buffer.from(bytes), metadata = Buffer.from(bytes);
  version[3] ^= 1;
  length.writeUInt32BE(0xffffffff, 8);
  metadata[16] = 0;
  for (const bad of [version, length, metadata, bytes.subarray(0, 10), bytes.subarray(0, -1),
    Buffer.concat([bytes, Buffer.alloc(1)]), Buffer.alloc(8 * 1024 * 1024 + 1)]) {
    expect(() => PackedProfile.fromStorage(bad)).toThrow("fingerprint_profile_invalid");
  }
});

test("lazy reading rejects corrupt detail without unpacking it during the survey", () => {
  const bytes = new PackedProfile(example()).toStorage();
  bytes[bytes.length - 1] ^= 1;
  const restored = PackedProfile.fromStorage(bytes);
  expect(restored.survey().layout.size).toBe(1);
  expect(() => restored.fingerprint).toThrow("fingerprint_profile_invalid");
});

test("rejects invalid schema tuples, duplicate map keys and unclaimed numeric channels", () => {
  const valid = [[], [[], []], [0, []]];
  const prefix = Buffer.alloc(4);
  for (const payload of [{}, [], [["unit", [], "unit", []], [[], []], [0, []]], [[], [[], []], [-1, []]]]) {
    const bad = deflateSync(Buffer.concat([prefix, Buffer.from(JSON.stringify(payload))]));
    expect(() => unpack("survey", bad)).toThrow("fingerprint_profile_invalid");
  }
  prefix.writeUInt32BE(4);
  const extra = deflateSync(Buffer.concat([prefix, Buffer.alloc(4), Buffer.from(JSON.stringify(valid))]));
  expect(() => unpack("survey", extra)).toThrow("fingerprint_profile_invalid");
});
