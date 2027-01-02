// @ts-nocheck
"use strict";

/**
 * PulseGroupRequests — how SC2Pulse's group endpoint is asked.
 *
 * Invariants:
 *   - requests leave at least the pace apart, whoever asked
 *   - two callers asking the same thing share one request, whether it is
 *     on its way or still waits for its turn, and the one that shares pays
 *     nothing from its budget
 *   - a caller starts a bounded number of requests inside a bounded time
 *     and is refused, not queued, once either runs out; a request it has
 *     started is waited for
 *   - after a failed request nothing is sent for a while: a minute, then
 *     doubling up to fifteen, or as long as SC2Pulse asks up to that
 *   - a 404 that is not "nothing found", or a body that cannot be read, is
 *     let through until three arrive in a row with no answer between them:
 *     then the address or the format has changed
 *   - a batch SC2Pulse rejects with 400 is halved until it fits, going on in
 *     the next call where this one ran out of requests, and a lone value it
 *     cannot read is reported as such; values nobody has rejected go first
 *   - so is a batch whose answer has an entry that nobody can read: whom it
 *     is about is not known, so nobody is reported as unknown to SC2Pulse
 *   - when it rejects everything, requests pause as after a failure
 *   - a failed request reports nothing and never throws
 */

const {
  PulseGroupRequests, PACE_MS, DEADLINE_MS, COOLDOWN_MS, MAX_COOLDOWN_MS, STRAY_LIMIT, REJECTED_LIMIT, MAX_BATCH, MAX_HALVED,
} = require("../src/services/pulseGroupRequests");
const { entry, ok, fail, none, valuesOf } = require("./helpers/pulseCharacterRows");

const A = "2-S2-1-5550001";
const B = "1-S2-1-7301001";
const rowFor = (handle) => entry({ id: Number(handle.split("-")[3]), handle, accountId: 7 });

/** A door whose clock only moves when it sleeps. */
function door(fetchImpl, opts = {}) {
  const clock = { at: 1_000_000, slept: [] };
  const requests = new PulseGroupRequests({
    fetchImpl,
    now: () => clock.at,
    sleep: async (ms) => { clock.slept.push(ms); clock.at += ms; },
    ...opts,
  });
  return { requests, clock };
}

/** Collects what ``split`` reports. */
function collector() {
  const batches = [];
  return { batches, done: (batch, characters) => { batches.push([batch, characters && characters.map((c) => c.toonHandle)]); } };
}

test("asks in one request and reports the characters", async () => {
  const fetchImpl = jest.fn(async (url) => ok(valuesOf(url).map(rowFor)));
  const { requests, clock } = door(fetchImpl);
  const seen = collector();
  await requests.split("toonHandle", [A, B], requests.budget(), seen.done);
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  expect(fetchImpl.mock.calls[0][0]).toBe(`https://sc2pulse.nephest.com/sc2/api/group/character/full?toonHandle=${A},${B}`);
  expect(fetchImpl.mock.calls[0][1].headers["user-agent"]).toMatch(/barcode-account-lookup/);
  expect(seen.batches).toEqual([[[A, B], [A, B]]]);
  expect(clock.slept).toEqual([]);
});

test("makes no request for an empty list", async () => {
  const fetchImpl = jest.fn();
  const { requests } = door(fetchImpl);
  const seen = collector();
  await requests.split("accountId", [], requests.budget(), seen.done);
  expect(fetchImpl).not.toHaveBeenCalled();
  expect(seen.batches).toEqual([]);
});

test.each([
  ["toonHandle", MAX_BATCH.toonHandle, (i) => `1-S2-1-${1000 + i}`],
  ["accountId", MAX_BATCH.accountId, (i) => String(1000 + i)],
])("a %s request carries at most %i values, each asked for once", async (parameter, most, valueOf) => {
  const fetchImpl = jest.fn(async () => none());
  const { requests } = door(fetchImpl, { paceMs: 0 });
  const seen = collector();
  const values = Array.from({ length: most + 1 }, (_, i) => valueOf(i));
  await requests.split(parameter, [...values, values[0]], requests.budget(), seen.done);
  expect(seen.batches).toEqual([[values.slice(0, most), []], [values.slice(most), []]]);
});

test("leaves the pace between requests, across callers", async () => {
  const fetchImpl = jest.fn(async (url) => ok(valuesOf(url).map(rowFor)));
  const { requests, clock } = door(fetchImpl);
  await requests.split("toonHandle", [A], requests.budget(), () => {});
  await requests.split("toonHandle", [B], requests.budget(), () => {});
  await requests.split("accountId", ["7"], requests.budget(), () => {});
  expect(clock.slept).toEqual([PACE_MS, PACE_MS]);
  clock.at += PACE_MS;
  await requests.split("accountId", ["8"], requests.budget(), () => {});
  expect(clock.slept).toEqual([PACE_MS, PACE_MS]);
});

test("two callers asking the same thing share one request, and the sharer pays nothing", async () => {
  let release;
  const fetchImpl = jest.fn(() => new Promise((resolve) => { release = () => resolve(ok([rowFor(A)])); }));
  const { requests } = door(fetchImpl);
  const first = collector();
  const second = collector();
  const budget = requests.budget();
  const spent = { left: 0, until: budget.until };
  const one = requests.split("toonHandle", [A], budget, first.done);
  const two = requests.split("toonHandle", [A], spent, second.done);
  await Promise.resolve();
  release();
  await Promise.all([one, two]);
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  expect(first.batches).toEqual([[[A], [A]]]);
  expect(second.batches).toEqual(first.batches);
  // Once it has landed, the same question is a new request.
  release = null;
  const again = requests.split("toonHandle", [A], requests.budget(), () => {});
  await new Promise((resolve) => { setImmediate(resolve); });
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  release();
  await again;
});

test("a question that still waits for its turn is shared as well", async () => {
  const wake = [];
  const fetchImpl = jest.fn(async (url) => ok(valuesOf(url).map(rowFor)));
  const requests = new PulseGroupRequests({
    fetchImpl, now: () => 1_000_000, sleep: () => new Promise((resolve) => { wake.push(resolve); }),
  });
  await requests.split("accountId", ["7"], requests.budget(), () => {});
  const first = collector();
  const second = collector();
  const budget = requests.budget();
  const one = requests.split("toonHandle", [A], requests.budget(), first.done);
  const two = requests.split("toonHandle", [A], budget, second.done);
  // Only the first of them took a turn.
  expect(wake).toHaveLength(1);
  wake[0]();
  await Promise.all([one, two]);
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  expect(second.batches).toEqual([[[A], [A]]]);
  expect(first.batches).toEqual(second.batches);
  expect(budget.left).toBe(4);
});

test("refuses a caller whose request budget is spent", async () => {
  const fetchImpl = jest.fn(async (url) => ok(valuesOf(url).map(rowFor)));
  const { requests } = door(fetchImpl, { maxBatchesPerCall: 2, paceMs: 0 });
  const budget = requests.budget();
  const seen = collector();
  for (const handle of [A, B, "3-S2-1-13"]) await requests.split("toonHandle", [handle], budget, seen.done);
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  expect(seen.batches.map(([batch]) => batch[0])).toEqual([A, B]);
  expect(budget.left).toBe(0);
});

test("refuses, without waiting, a turn that would come too late", async () => {
  const fetchImpl = jest.fn(async (url) => ok(valuesOf(url).map(rowFor)));
  // A clock that stands still: the turns ahead stay reserved while it is asked.
  const wake = [];
  const requests = new PulseGroupRequests({
    fetchImpl, now: () => 1_000_000, sleep: () => new Promise((resolve) => { wake.push(resolve); }),
  });
  const turns = Math.ceil(DEADLINE_MS / PACE_MS);
  const waiting = [];
  for (let i = 0; i < turns; i += 1) waiting.push(requests.split("accountId", [String(i + 1)], { left: 1, until: Infinity }, () => {}));
  const seen = collector();
  const budget = requests.budget();
  await requests.split("toonHandle", [A], budget, seen.done);
  expect(seen.batches).toEqual([]);
  expect(budget.left).toBe(4);
  expect(wake).toHaveLength(turns - 1);
  wake.forEach((resolve) => resolve());
  await Promise.all(waiting);
  expect(fetchImpl).toHaveBeenCalledTimes(turns);
  expect(fetchImpl.mock.calls.every(([url]) => !url.includes(A))).toBe(true);
});

test("a turn inside the caller's time is waited for", async () => {
  const fetchImpl = jest.fn(async (url) => ok(valuesOf(url).map(rowFor)));
  const { requests, clock } = door(fetchImpl);
  await requests.split("toonHandle", [A], requests.budget(), () => {});
  const seen = collector();
  const budget = requests.budget();
  await requests.split("toonHandle", [B], budget, seen.done);
  expect(clock.slept).toEqual([PACE_MS]);
  expect(seen.batches).toEqual([[[B], [B]]]);
  expect(budget.left).toBe(3);
});

test("halves a batch SC2Pulse rejects, and reports the value it cannot read", async () => {
  const handles = Array.from({ length: 8 }, (_, i) => `1-S2-1-${1000 + i}`);
  const bad = handles[5];
  const fetchImpl = jest.fn(async (url) => (valuesOf(url).includes(bad) ? fail(400) : ok(valuesOf(url).map(rowFor))));
  const { requests } = door(fetchImpl, { maxBatchesPerCall: 20, paceMs: 0 });
  const seen = collector();
  await requests.split("toonHandle", handles, requests.budget(), seen.done);
  expect(seen.batches).toEqual([
    [handles.slice(0, 4), handles.slice(0, 4)],
    [handles.slice(6), handles.slice(6)],
    [handles.slice(4, 5), handles.slice(4, 5)],
    [[bad], null],
  ]);
  // 8 → 4 ok, 4 → 2, 2 ok → 1 ok, 1 unreadable: seven requests.
  expect(fetchImpl).toHaveBeenCalledTimes(7);
});

test("an entry nobody can read costs only the value it is about its answer", async () => {
  const handles = Array.from({ length: 4 }, (_, i) => `1-S2-1-${1000 + i}`);
  const [, odd, unknown] = handles;
  const entryOf = (handle) => (handle === odd ? { members: { character: { name: "no id" } } } : rowFor(handle));
  const fetchImpl = jest.fn(async (url) => {
    const rows = valuesOf(url).filter((handle) => handle !== unknown).map(entryOf);
    return rows.length ? ok(rows) : none();
  });
  const { requests } = door(fetchImpl, { maxBatchesPerCall: 20, paceMs: 0 });
  const seen = collector();
  await requests.split("toonHandle", handles, requests.budget(), seen.done);
  expect(new Map(seen.batches.map(([batch, characters]) => [batch.join(), characters]))).toEqual(new Map([
    [handles.slice(2).join(), [handles[3]]], [handles[0], [handles[0]]], [odd, null],
  ]));
  expect(fetchImpl).toHaveBeenCalledTimes(5);
});

test("when every answer has one, requests pause as after a failure", async () => {
  const fetchImpl = jest.fn(async () => ok([{}]));
  const { requests, clock } = door(fetchImpl, { paceMs: 0, maxBatchesPerCall: 1 });
  for (let i = 1; i <= REJECTED_LIMIT; i += 1) {
    expect(requests.pausedUntil).toBe(0);
    await requests.split("toonHandle", [`1-S2-1-${i}`], requests.budget(), () => {});
  }
  expect(requests.pausedUntil - clock.at).toBe(COOLDOWN_MS);
});

/** Calls ``split`` for ``values`` not yet settled until all are, and returns what each call did. */
async function callUntilSettled(requests, fetchImpl, values) {
  const settled = new Map();
  const calls = [];
  while (settled.size < values.length && calls.length < 50) {
    const before = fetchImpl.mock.calls.length;
    await requests.split("toonHandle", values.filter((value) => !settled.has(value)), requests.budget(), (batch, characters) => {
      for (const value of batch) settled.set(value, characters !== null);
    });
    calls.push(fetchImpl.mock.calls.length - before);
  }
  return { settled, calls };
}

test("halving goes on in the next call, so one bad value among a full batch is found", async () => {
  const handles = Array.from({ length: MAX_BATCH.toonHandle }, (_, i) => `1-S2-1-${1000 + i}`);
  const bad = handles[137];
  const fetchImpl = jest.fn(async (url) => (valuesOf(url).includes(bad) ? fail(400) : ok(valuesOf(url).map(rowFor))));
  const { requests } = door(fetchImpl, { paceMs: 0 });
  const { settled, calls } = await callUntilSettled(requests, fetchImpl, handles);
  expect([...settled].filter(([, readable]) => !readable)).toEqual([[bad, false]]);
  // Each halving costs two requests, and no call starts more than four.
  expect(calls).toEqual([4, 4, 4, 4, 1]);
  expect(requests.pausedUntil).toBe(0);
  // Nothing is remembered about values that have been answered.
  expect(requests.halved.size).toBe(0);
});

test("values from a rejected batch wait behind values nobody has rejected", async () => {
  const bad = ["1-S2-1-1", "1-S2-1-2"];
  const fetchImpl = jest.fn(async (url) => (valuesOf(url).some((value) => bad.includes(value)) ? fail(400) : ok(valuesOf(url).map(rowFor))));
  const { requests } = door(fetchImpl, { paceMs: 0, maxBatchesPerCall: 1 });
  await requests.split("toonHandle", bad, requests.budget(), () => {});
  const seen = collector();
  await requests.split("toonHandle", [...bad, A, B], requests.budget(), seen.done);
  expect(seen.batches).toEqual([[[A, B], [A, B]]]);
  // The same number as an account id is another value: nothing is known about it.
  await requests.split("accountId", bad, requests.budget(), () => {});
  expect(valuesOf(fetchImpl.mock.calls[2][0])).toEqual(bad);
});

test("what is remembered about rejected batches is bounded", async () => {
  const { requests } = door(jest.fn(async () => fail(400)), { paceMs: 0, maxBatchesPerCall: 1 });
  for (let round = 0; requests.halved.size < MAX_HALVED - MAX_BATCH.toonHandle; round += 1) {
    requests.rejected = 0;
    const batch = Array.from({ length: MAX_BATCH.toonHandle }, (_, i) => `1-S2-1-${1 + round * 1000 + i}`);
    await requests.split("toonHandle", batch, requests.budget(), () => {});
  }
  const before = requests.halved.size;
  requests.rejected = 0;
  await requests.split("toonHandle", Array.from({ length: 300 }, (_, i) => `2-S2-1-${1 + i}`), requests.budget(), () => {});
  requests.rejected = 0;
  await requests.split("toonHandle", Array.from({ length: 300 }, (_, i) => `3-S2-1-${1 + i}`), requests.budget(), () => {});
  expect(before).toBeGreaterThan(4000);
  expect(requests.halved.size).toBeLessThanOrEqual(MAX_HALVED);
  expect(requests.halved.get("toonHandle:3-S2-1-1")).toBe(150);
});

test("when SC2Pulse rejects everything, requests pause as after a failure", async () => {
  const fetchImpl = jest.fn(async () => fail(400));
  const { requests, clock } = door(fetchImpl, { paceMs: 0, maxBatchesPerCall: 1 });
  for (let i = 1; i < REJECTED_LIMIT; i += 1) {
    await requests.split("toonHandle", [`1-S2-1-${i}`], requests.budget(), () => {});
    expect(requests.pausedUntil).toBe(0);
  }
  await requests.split("toonHandle", [A], requests.budget(), () => {});
  expect(requests.pausedUntil - clock.at).toBe(COOLDOWN_MS);
});

test("an answer between rejections starts their count again", async () => {
  const bad = (i) => `1-S2-1-${i}`;
  const fetchImpl = jest.fn(async (url) => (valuesOf(url).includes(A) ? ok([rowFor(A)]) : fail(400)));
  const { requests } = door(fetchImpl, { paceMs: 0, maxBatchesPerCall: 1 });
  for (let i = 1; i < REJECTED_LIMIT; i += 1) await requests.split("toonHandle", [bad(i)], requests.budget(), () => {});
  await requests.split("toonHandle", [A], requests.budget(), () => {});
  for (let i = 1; i < REJECTED_LIMIT; i += 1) await requests.split("toonHandle", [bad(i)], requests.budget(), () => {});
  expect(requests.pausedUntil).toBe(0);
});

test.each([[500], [503], [429]])("a %i answer reports nothing and is not halved", async (status) => {
  const fetchImpl = jest.fn(async () => fail(status));
  const { requests } = door(fetchImpl, { paceMs: 0 });
  const seen = collector();
  await requests.split("toonHandle", [A, B], requests.budget(), seen.done);
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  expect(seen.batches).toEqual([]);
});

test("never throws when the network fails or the body is not JSON", async () => {
  const warn = jest.fn();
  for (const fetchImpl of [async () => { throw new Error("offline"); }, async () => ({ ok: true, status: 200, text: async () => "<html>" })]) {
    const { requests } = door(fetchImpl, { paceMs: 0, logger: { warn } });
    const seen = collector();
    await expect(requests.split("toonHandle", [A], requests.budget(), seen.done)).resolves.toBeUndefined();
    expect(seen.batches).toEqual([]);
  }
  expect(warn).toHaveBeenCalledTimes(2);
  // Counts only: no handle is written to the log.
  expect(JSON.stringify(warn.mock.calls)).not.toContain(A);
});

test("a request that was started is waited for, even past the caller's time", async () => {
  const clock = { at: 1_000_000 };
  let release;
  const fetchImpl = jest.fn(() => new Promise((resolve) => { release = () => resolve(ok([rowFor(A)])); }));
  const requests = new PulseGroupRequests({ fetchImpl, now: () => clock.at, paceMs: 0 });
  const seen = collector();
  const budget = requests.budget();
  const asking = requests.split("toonHandle", [A], budget, seen.done);
  await Promise.resolve();
  clock.at += DEADLINE_MS + 1;
  release();
  await asking;
  // The answer that took too long is still used, and nothing new is started.
  expect(seen.batches).toEqual([[[A], [A]]]);
  await requests.split("toonHandle", [B], budget, seen.done);
  expect(fetchImpl).toHaveBeenCalledTimes(1);
});

test.each([[500], [503], [429], [408]])("after a %i answer nothing is sent for a minute", async (status) => {
  let up = false;
  const fetchImpl = jest.fn(async (url) => (up ? ok(valuesOf(url).map(rowFor)) : fail(status)));
  const { requests, clock } = door(fetchImpl, { paceMs: 0 });
  await requests.split("toonHandle", [A], requests.budget(), () => {});
  up = true;
  const seen = collector();
  clock.at += COOLDOWN_MS - 1;
  await requests.split("toonHandle", [A], requests.budget(), seen.done);
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  expect(seen.batches).toEqual([]);
  clock.at += 1;
  await requests.split("toonHandle", [A], requests.budget(), seen.done);
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  expect(seen.batches).toEqual([[[A], [A]]]);
});

test("a network failure pauses requests too, and the pause doubles up to a quarter of an hour", async () => {
  const fetchImpl = jest.fn(async () => { throw new Error("ECONNRESET"); });
  const { requests, clock } = door(fetchImpl, { paceMs: 0 });
  const pauses = [];
  for (let i = 0; i < 6; i += 1) {
    await requests.split("toonHandle", [A], requests.budget(), () => {});
    pauses.push(requests.pausedUntil - clock.at);
    clock.at = requests.pausedUntil;
  }
  expect(fetchImpl).toHaveBeenCalledTimes(6);
  expect(pauses).toEqual([COOLDOWN_MS, 2 * COOLDOWN_MS, 4 * COOLDOWN_MS, 8 * COOLDOWN_MS, MAX_COOLDOWN_MS, MAX_COOLDOWN_MS]);
});

test("an answer ends the doubling", async () => {
  let up = false;
  const fetchImpl = jest.fn(async (url) => (up ? ok(valuesOf(url).map(rowFor)) : fail(500)));
  const { requests, clock } = door(fetchImpl, { paceMs: 0 });
  for (let i = 0; i < 3; i += 1) {
    await requests.split("toonHandle", [A], requests.budget(), () => {});
    clock.at = requests.pausedUntil;
  }
  up = true;
  await requests.split("toonHandle", [A], requests.budget(), () => {});
  up = false;
  await requests.split("toonHandle", [B], requests.budget(), () => {});
  expect(requests.pausedUntil - clock.at).toBe(COOLDOWN_MS);
});

test.each([
  ["as long as SC2Pulse asks, when that is longer", 300, 300 * 1000],
  ["never longer than a quarter of an hour, whatever it asks", 86_400, MAX_COOLDOWN_MS],
])("the pause is %s", async (_what, seconds, pause) => {
  const fetchImpl = jest.fn(async () => fail(429, seconds));
  const { requests, clock } = door(fetchImpl, { paceMs: 0 });
  await requests.split("toonHandle", [A], requests.budget(), () => {});
  expect(requests.pausedUntil - clock.at).toBe(pause);
});

const page = () => ({ ok: true, status: 200, text: async () => "<html>moved</html>" });
/** Answers that say nothing: one may be a hiccup, several mean something has changed. */
const STRAYS = [
  ["unexplained 404s", () => fail(404)],
  ["bodies that are not JSON", page],
  ["empty bodies", () => ok("")],
  ["bodies that are not a list", () => ok({ members: {} })],
];

test.each([
  ["too large (400)", () => fail(400)],
  ["none of these exist (404)", () => none()],
  ["a 404 it does not recognise", () => fail(404)],
  ["a page", page],
])("an answer of %s does not pause requests", async (_name, answer) => {
  const fetchImpl = jest.fn(async () => answer());
  const { requests } = door(fetchImpl, { paceMs: 0 });
  await requests.split("toonHandle", [A], requests.budget(), () => {});
  expect(requests.pausedUntil).toBe(0);
});

test.each(STRAYS)("%s in a row report nothing and then pause requests: something has changed", async (_name, stray) => {
  const fetchImpl = jest.fn(async () => stray());
  const { requests, clock } = door(fetchImpl, { paceMs: 0 });
  const seen = collector();
  for (let i = 1; i < STRAY_LIMIT; i += 1) {
    await requests.split("toonHandle", [A], requests.budget(), seen.done);
    expect(requests.pausedUntil).toBe(0);
  }
  await requests.split("toonHandle", [A], requests.budget(), seen.done);
  expect(requests.pausedUntil - clock.at).toBe(COOLDOWN_MS);
  await requests.split("toonHandle", [B], requests.budget(), seen.done);
  expect(fetchImpl).toHaveBeenCalledTimes(STRAY_LIMIT);
  // Never "none of these exist": that would delete what is stored about them.
  expect(seen.batches).toEqual([]);
});

test("unexplained answers of different kinds count together", async () => {
  const replies = [() => fail(404), page, () => ok("")];
  const { requests, clock } = door(jest.fn(async () => replies.shift()()), { paceMs: 0 });
  for (let i = 0; i < STRAY_LIMIT; i += 1) await requests.split("toonHandle", [A], requests.budget(), () => {});
  expect(requests.pausedUntil - clock.at).toBe(COOLDOWN_MS);
});

test.each([
  ["a list", (url) => ok(valuesOf(url).map(rowFor))],
  ["nothing found", () => none()],
  ["too large", () => fail(400)],
])("an answer of %s between unexplained 404s starts the count again", async (_name, answer) => {
  const replies = [...Array(STRAY_LIMIT - 1).fill(() => fail(404)), answer, ...Array(STRAY_LIMIT - 1).fill(() => fail(404))];
  const asked = replies.length;
  const fetchImpl = jest.fn(async (url) => replies.shift()(url));
  const { requests } = door(fetchImpl, { paceMs: 0 });
  for (let i = 0; i < asked; i += 1) await requests.split("toonHandle", [A], requests.budget(), () => {});
  expect(requests.pausedUntil).toBe(0);
  expect(fetchImpl).toHaveBeenCalledTimes(asked);
});

test("a caller refused during a pause spends none of its budget and takes no turn", async () => {
  let up = false;
  const fetchImpl = jest.fn(async (url) => (up ? ok(valuesOf(url).map(rowFor)) : fail(503)));
  const { requests, clock } = door(fetchImpl);
  await requests.split("toonHandle", [A], requests.budget(), () => {});
  expect(requests.pausedUntil).toBeGreaterThan(clock.at);
  const budget = requests.budget();
  const before = budget.left;
  for (let i = 0; i < 5; i += 1) await requests.split("toonHandle", [B], budget, () => {});
  expect(budget.left).toBe(before);
  expect(clock.slept).toEqual([]);
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  // The pause over, the next request starts at once: nothing was queued behind it.
  up = true;
  clock.at = requests.pausedUntil;
  const seen = collector();
  await requests.split("toonHandle", [B], requests.budget(), seen.done);
  expect(seen.batches).toEqual([[[B], [B]]]);
  expect(clock.slept).toEqual([]);
});

test("a request that waited for its turn is dropped when a failure paused them meanwhile", async () => {
  const wake = [];
  let calls = 0;
  const fetchImpl = jest.fn(async () => { calls += 1; return fail(503); });
  const requests = new PulseGroupRequests({
    fetchImpl, now: () => 1_000_000, sleep: () => new Promise((resolve) => { wake.push(resolve); }),
  });
  const first = requests.split("toonHandle", [A], requests.budget(), () => {});
  const second = requests.split("toonHandle", [B], requests.budget(), () => {});
  await first;
  wake.forEach((resolve) => resolve());
  await second;
  expect(calls).toBe(1);
});

test("the same values in another order share one request", async () => {
  let release;
  const fetchImpl = jest.fn(() => new Promise((resolve) => { release = () => resolve(ok([rowFor(A), rowFor(B)])); }));
  const { requests } = door(fetchImpl, { paceMs: 0 });
  const one = requests.split("toonHandle", [A, B], requests.budget(), () => {});
  const two = requests.split("toonHandle", [B, A], requests.budget(), () => {});
  await Promise.resolve();
  release();
  await Promise.all([one, two]);
  expect(fetchImpl).toHaveBeenCalledTimes(1);
});
