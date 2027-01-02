// @ts-nocheck
"use strict";

/** RecentMap — a bounded in-memory map whose entries expire. */

const { RecentMap } = require("../src/util/recentMap");

let clock;
beforeEach(() => { clock = 1_000_000; });
const build = (opts = {}) => new RecentMap({ ttlMs: 1000, now: () => clock, ...opts });

test("gives back what was set until it expires", () => {
  const map = build();
  map.set("a", "Zephyr");
  clock += 999;
  expect([map.get("a"), map.has("a"), map.has("b")]).toEqual(["Zephyr", true, false]);
  clock += 1;
  expect([map.get("a"), map.has("a")]).toEqual([undefined, false]);
  expect(map.entries.size).toBe(0);
});

test("tells \"there was nothing\" from \"never asked\"", () => {
  const map = build();
  map.set("a", null);
  expect([map.get("a"), map.has("a"), map.get("b")]).toEqual([null, true, undefined]);
});

test("setting a key again starts its time again", () => {
  const map = build();
  map.set("a", 1);
  clock += 900;
  map.set("a", 2);
  clock += 900;
  expect(map.get("a")).toBe(2);
});

test("when it is full the entry set longest ago makes room", () => {
  const map = build({ max: 2 });
  map.set("a", 1);
  map.set("b", 2);
  map.set("a", 3);
  map.set("c", 4);
  expect([...map.entries.keys()]).toEqual(["a", "c"]);
  expect([map.get("a"), map.has("b"), map.get("c")]).toEqual([3, false, 4]);
});

test("uses the wall clock and a bound of its own when given none", () => {
  const map = new RecentMap({ ttlMs: 60_000 });
  for (let i = 0; i <= 5000; i += 1) map.set(String(i), i);
  expect([map.has("0"), map.get("1"), map.get("5000")]).toEqual([false, 1, 5000]);
});
