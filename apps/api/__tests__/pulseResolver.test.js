// @ts-nocheck
"use strict";

/**
 * Unit tests for the cloud-side SC2Pulse resolver.
 *
 * The resolver mirrors the Python ``core.pulse_resolver`` algorithm
 * but runs server-side so the backfill cron can heal opponents
 * whose pulseCharacterId never landed at first ingest. Tests pin:
 *   * the exact lookup by Battle.net handle, tried first
 *   * an outage: nothing more is asked for a while, nothing is remembered
 *   * confirming handles: asked again in one request, past what both
 *     caches know, with the name SC2Pulse gives for each. One handle or
 *     one entry SC2Pulse or we cannot read costs no other its answer
 *   * the name-search fallback when the exact answer cannot be read:
 *     happy-path resolution against the real SC2Pulse JSON shape
 *   * 429 rate-limit retry honouring Retry-After
 *   * positive cache short-circuits the second call
 *   * negative cache TTL expiry — a miss is retried later
 *   * forceRefresh bypasses both caches
 */

const {
  buildPulseResolver, parseToonHandle, __internal: { MAX_NAMESAKES, OUTAGE_PAUSE_MS, REJECTED_LIMIT },
} = require("../src/services/pulseResolver");
const { MAX_BATCH } = require("../src/services/pulseGroupRequests");

function jsonResponse(body, init = {}) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
    ...init,
  });
}

const EXACT_PATH = "/group/character/full?toonHandle=";
/** An exact answer that cannot be read, which sends the resolver to the name search. */
const exactUnreadable = () => new Response("<html>Not Found</html>", { status: 404 });

/** Shape-accurate group/character/full row. */
function characterRow({ id, region = "US", realm = 1, battlenetId, name, hidden = null, ...pro }) {
  return {
    leagueMax: 5, ratingMax: 4800, totalGamesPlayed: 300,
    members: {
      character: { realm, name, id, accountId: 7000 + id, region, battlenetId },
      account: { battleTag: "Owner#1234", id: 7000 + id, hidden },
      raceGames: { ZERG: 300 }, ...pro,
    },
  };
}

/** One of a character's teams, which lists its team mates too. */
const teamOf = (...characters) => ({ members: characters.map((character) => ({ character: { realm: 1, region: "US", ...character } })) });

describe("buildPulseResolver — exact lookup by Battle.net handle", () => {
  test("resolves in one request with no name search", async () => {
    const fetchImpl = jest.fn(async () => jsonResponse([
      characterRow({ id: 640001, battlenetId: 7301001, name: "Nimbus#11" }),
    ]));
    const resolver = buildPulseResolver({ fetchImpl });
    const out = await resolver.resolve({ toonHandle: "1-S2-1-7301001", displayName: "Nimbus" });
    expect(out).toBe("640001");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0][0]).toContain(`${EXACT_PATH}1-S2-1-7301001`);
  });

  test("resolves a barcode, which a name search cannot tell apart", async () => {
    const fetchImpl = jest.fn(async () => jsonResponse([
      characterRow({ id: 9001, region: "EU", battlenetId: 5550001, name: "IIIIIIIIIIII#733" }),
    ]));
    const resolver = buildPulseResolver({ fetchImpl });
    const out = await resolver.resolve({ toonHandle: "2-S2-1-5550001", displayName: "IIIIIIIIIIII" });
    expect(out).toBe("9001");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  test("needs no display name", async () => {
    const fetchImpl = jest.fn(async () => jsonResponse([
      characterRow({ id: 640001, battlenetId: 7301001, name: "Nimbus#11" }),
    ]));
    const resolver = buildPulseResolver({ fetchImpl });
    expect(await resolver.resolve({ toonHandle: "1-S2-1-7301001" })).toBe("640001");
  });

  test("an empty list is a miss and is not searched by name", async () => {
    const fetchImpl = jest.fn(async () => jsonResponse([]));
    const resolver = buildPulseResolver({ fetchImpl });
    const out = await resolver.resolve({ toonHandle: "1-S2-1-7301001", displayName: "Nimbus" });
    expect(out).toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  test.each([
    ["another realm", { realm: 2, battlenetId: 7301001 }],
    ["another region", { region: "EU", battlenetId: 7301001 }],
    ["another id", { battlenetId: 7301002 }],
  ])("ignores a character on %s", async (_label, character) => {
    const fetchImpl = jest.fn(async () => jsonResponse([
      characterRow({ id: 640001, name: "Nimbus#11", ...character }),
    ]));
    const resolver = buildPulseResolver({ fetchImpl });
    expect(await resolver.resolve({ toonHandle: "1-S2-1-7301001", displayName: "Nimbus" })).toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  test("logs how the lookup went and not for whom", async () => {
    const logger = { info: jest.fn(), warn: jest.fn() };
    const fetchImpl = jest.fn(async () => jsonResponse([
      characterRow({ id: 640001, battlenetId: 7301001, name: "Nimbus#11" }),
    ]));
    await buildPulseResolver({ fetchImpl, logger }).resolve({ toonHandle: "1-S2-1-7301001", displayName: "Nimbus" });
    expect(logger.info.mock.calls).toEqual([[{ asked: 1, found: 1 }, "pulse_resolver_resolved_exact"]]);
  });
});

/** A fetch whose exact lookup cannot be read and whose name search lists ``candidates``. */
function nameSearchFetch({ candidates, exact = exactUnreadable, seasons = [{ region: "US", battlenetId: 60 }], teams = {} }) {
  return jest.fn(async (url) => {
    if (url.includes(EXACT_PATH)) return exact();
    if (url.includes("/season/list/all")) return jsonResponse(seasons);
    if (url.includes("/character/search/advanced")) return jsonResponse(candidates);
    const id = Number(/\/character\/(\d+)\/teams$/.exec(url)[1]);
    return jsonResponse(teams[id] || [teamOf({ id, battlenetId: id === 640001 ? 7301001 : 999999 })]);
  });
}
const asked = (fetchImpl, part) => fetchImpl.mock.calls.filter(([url]) => url.includes(part)).length;
const PLAYER = { toonHandle: "1-S2-1-7301001", displayName: "Nimbus" };

let clock;
const startClock = () => {
  clock = Date.parse("2027-01-01T00:00:00Z");
  jest.spyOn(Date, "now").mockImplementation(() => clock);
};

describe("buildPulseResolver — SC2Pulse is down or busy", () => {
  beforeEach(startClock);
  afterEach(() => jest.restoreAllMocks());

  test.each([
    ["500", () => new Response("", { status: 500 })],
    ["503 with a page", () => new Response("<html>busy</html>", { status: 503 })],
    ["429", () => new Response("", { status: 429 })],
    ["408", () => new Response("", { status: 408 })],
    ["401", () => new Response("", { status: 401 })],
    ["403", () => new Response("", { status: 403 })],
    ["no connection", () => { throw new Error("ECONNRESET"); }],
  ])("%s: one request, no name search, nothing for a minute, and no miss is remembered", async (_label, outage) => {
    let exact = outage;
    const fetchImpl = nameSearchFetch({ candidates: [640001], exact: () => exact() });
    const resolver = buildPulseResolver({ fetchImpl });
    expect(resolver.isPaused()).toBe(false);
    expect(await resolver.resolve(PLAYER)).toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    exact = () => jsonResponse([characterRow({ id: 640001, battlenetId: 7301001, name: "Nimbus#11" })]);
    clock += OUTAGE_PAUSE_MS - 1;
    expect(resolver.isPaused()).toBe(true);
    expect(await resolver.resolve(PLAYER)).toBeNull();
    expect(await resolver.resolve({ toonHandle: "1-S2-1-7301002", displayName: "Other", forceRefresh: true })).toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    clock += 1;
    expect(resolver.isPaused()).toBe(false);
    expect(await resolver.resolve(PLAYER)).toBe("640001");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  test.each([
    ["a longer Retry-After is waited out", "300", 300_000],
    ["a shorter one still waits a minute", "5", OUTAGE_PAUSE_MS],
  ])("%s", async (_label, retryAfter, pauseMs) => {
    const fetchImpl = jest.fn(async () => new Response("", { status: 429, headers: { "retry-after": retryAfter } }));
    const resolver = buildPulseResolver({ fetchImpl });
    await resolver.resolve(PLAYER);
    clock += pauseMs - 1;
    expect(resolver.isPaused()).toBe(true);
    clock += 1;
    expect(resolver.isPaused()).toBe(false);
  });

  test("the longer of two pauses holds, whichever request ends last", async () => {
    const waiting = [];
    const resolver = buildPulseResolver({ fetchImpl: jest.fn(() => new Promise((resolve) => { waiting.push(resolve); })) });
    const both = [resolver.resolve(PLAYER), resolver.resolve({ toonHandle: "1-S2-1-7301002", displayName: "Other" })];
    while (waiting.length < 2) await new Promise((resolve) => { setImmediate(resolve); });
    waiting[0](new Response("", { status: 429, headers: { "retry-after": "300" } }));
    await both[0];
    waiting[1](new Response("", { status: 503 }));
    await both[1];
    clock += 300_000 - 1;
    expect(resolver.isPaused()).toBe(true);
    clock += 1;
    expect(resolver.isPaused()).toBe(false);
  });
});

describe("buildPulseResolver — leaving SC2Pulse alone", () => {
  beforeEach(startClock);
  afterEach(() => jest.restoreAllMocks());

  test("an id that is already known is still given out", async () => {
    let exact = () => jsonResponse([characterRow({ id: 640001, battlenetId: 7301001, name: "Nimbus#11" })]);
    const resolver = buildPulseResolver({ fetchImpl: jest.fn(async () => exact()) });
    expect(await resolver.resolve(PLAYER)).toBe("640001");
    exact = () => new Response("", { status: 503 });
    await resolver.resolve({ toonHandle: "1-S2-1-7301002", displayName: "Other" });
    expect(resolver.isPaused()).toBe(true);
    expect(await resolver.resolve(PLAYER)).toBe("640001");
  });

  test("so many rejections in a row are a refusal, and an answer between them starts their count again", async () => {
    const rejected = () => new Response("", { status: 400 });
    let answer = rejected;
    const fetchImpl = jest.fn(async () => answer());
    const resolver = buildPulseResolver({ fetchImpl });
    const handles = Array.from({ length: 2 * REJECTED_LIMIT }, (_, i) => `2-S2-1-${5550001 + i}`);
    const next = () => resolver.resolve({ toonHandle: handles.pop(), displayName: "IIIIIIIIIIII" });
    for (let i = 1; i < REJECTED_LIMIT; i += 1) await next();
    answer = () => jsonResponse([]);
    await next();
    answer = rejected;
    for (let i = 1; i < REJECTED_LIMIT; i += 1) await next();
    expect(resolver.isPaused()).toBe(false);
    await next();
    expect(resolver.isPaused()).toBe(true);
    const asked = fetchImpl.mock.calls.length;
    clock += OUTAGE_PAUSE_MS;
    // Still refused: one request a minute is enough to find out.
    handles.push("2-S2-1-7", "2-S2-1-8");
    await next();
    await next();
    expect(fetchImpl).toHaveBeenCalledTimes(asked + 1);
  });
});

describe("buildPulseResolver — when the name search runs, and how far it goes", () => {
  test.each([
    ["another 404", exactUnreadable],
    ["a 400", () => new Response("", { status: 400 })],
    ["a page", () => new Response("<html>moved</html>", { status: 200 })],
    ["an empty body", () => new Response("", { status: 200 })],
  ])("an answer that cannot be read (%s) falls back to it and pauses nothing", async (_label, exact) => {
    const fetchImpl = nameSearchFetch({ candidates: [640001], exact });
    const resolver = buildPulseResolver({ fetchImpl });
    expect(await resolver.resolve(PLAYER)).toBe("640001");
    expect(fetchImpl.mock.calls[0][0]).toContain(EXACT_PATH);
    expect(asked(fetchImpl, "/character/search/advanced")).toBe(1);
    expect(resolver.isPaused()).toBe(false);
  });

  test("reads every namesake up to the limit", async () => {
    const candidates = [...Array.from({ length: MAX_NAMESAKES - 1 }, (_, i) => i + 1), 640001];
    const fetchImpl = nameSearchFetch({ candidates });
    expect(await buildPulseResolver({ fetchImpl }).resolve(PLAYER)).toBe("640001");
    expect(asked(fetchImpl, "/teams")).toBe(MAX_NAMESAKES);
  });

  test("reads none of a name shared by more, and remembers the miss", async () => {
    const candidates = [640001, ...Array.from({ length: MAX_NAMESAKES }, (_, i) => i + 1)];
    const fetchImpl = nameSearchFetch({ candidates });
    const resolver = buildPulseResolver({ fetchImpl });
    expect(await resolver.resolve(PLAYER)).toBeNull();
    expect(asked(fetchImpl, "/teams")).toBe(0);
    const requests = fetchImpl.mock.calls.length;
    expect(await resolver.resolve(PLAYER)).toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(requests);
  });

  test.each([
    ["a team mate of the namesake has the handle", [teamOf({ id: 111, battlenetId: 999999 }, { id: 640001, battlenetId: 7301001 })]],
    ["the namesake plays on another realm", [teamOf({ id: 111, realm: 2, battlenetId: 7301001 })]],
    ["the namesake plays in another region", [teamOf({ id: 111, region: "EU", battlenetId: 7301001 })]],
  ])("takes no namesake when %s", async (_label, teams) => {
    const fetchImpl = nameSearchFetch({ candidates: [111], teams: { 111: teams } });
    expect(await buildPulseResolver({ fetchImpl }).resolve(PLAYER)).toBeNull();
    expect(asked(fetchImpl, "/teams")).toBe(1);
  });

  test("a season list that cannot be read is not remembered as a miss", async () => {
    const fetchImpl = nameSearchFetch({ candidates: [640001], seasons: [] });
    const resolver = buildPulseResolver({ fetchImpl });
    expect(await resolver.resolve(PLAYER)).toBeNull();
    expect(await resolver.resolve(PLAYER)).toBeNull();
    expect(asked(fetchImpl, EXACT_PATH)).toBe(2);
  });
});

describe("buildPulseResolver — what the exact lookup settles", () => {
  /** How SC2Pulse says it has no character with that handle (live 2026-12-31). */
  const noneKnown = () => new Response(JSON.stringify({
    type: "about:blank", title: "Not Found", status: 404,
    detail: "Flattened character group is empty", instance: "/sc2/api/group/character/full",
  }), { status: 404, headers: { "content-type": "application/problem+json" } });

  test("SC2Pulse's 404 for an unknown handle is a miss and is not searched by name", async () => {
    const fetchImpl = jest.fn(async () => noneKnown());
    const resolver = buildPulseResolver({ fetchImpl });
    expect(await resolver.resolve({ toonHandle: "1-S2-1-7301001", displayName: "Nimbus" })).toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  test.each(["IIIIIIIIIIII", "lIlIlIlIlIlI", "llllllllllll#123"])("a barcode (%s) is never searched by name, even when the exact answer cannot be read", async (displayName) => {
    const fetchImpl = jest.fn(async () => exactUnreadable());
    const resolver = buildPulseResolver({ fetchImpl });
    expect(await resolver.resolve({ toonHandle: "2-S2-1-5550001", displayName })).toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0][0]).toContain(EXACT_PATH);
  });
});

const HANDLE = PLAYER.toonHandle;
const owner = (id) => () => jsonResponse([characterRow({ id, battlenetId: 7301001, name: "IIIIIIIIIIII#4" })]);
const nobody = () => new Response(JSON.stringify({ status: 404, detail: "Flattened character group is empty" }), { status: 404 });
/** The shared cache, holding the id of another player. */
const directoryWith = (stored) => ({
  getFreshResolution: jest.fn(async () => stored), recordResolution: jest.fn(async () => true), forgetResolution: jest.fn(async () => {}),
});

describe("buildPulseResolver — confirming whose handle it is", () => {
  test("asks SC2Pulse although both caches know an id, and replaces it in both", async () => {
    let answer = owner(111);
    const directory = directoryWith(null);
    const resolver = buildPulseResolver({ fetchImpl: jest.fn(async () => answer()), directory });
    expect(await resolver.resolve({ toonHandle: HANDLE })).toBe("111");
    directory.getFreshResolution.mockResolvedValue("111");

    answer = owner(640001);
    expect(await resolver.confirm([HANDLE])).toEqual(new Map([[HANDLE, { id: "640001", revealedName: "" }]]));
    expect(directory.recordResolution).toHaveBeenLastCalledWith({ toonHandle: HANDLE, pulseCharacterId: "640001" });
    expect(await resolver.resolve({ toonHandle: HANDLE })).toBe("640001");
  });

  test("says when SC2Pulse has nobody with the handle, and the shared cache forgets its id", async () => {
    const directory = directoryWith("111");
    expect(await buildPulseResolver({ fetchImpl: async () => nobody(), directory }).confirm([HANDLE]))
      .toEqual(new Map([[HANDLE, { id: null, revealedName: "" }]]));
    expect(directory.forgetResolution).toHaveBeenCalledWith(HANDLE);
    expect(directory.recordResolution).not.toHaveBeenCalled();
  });

  test("asks for many handles in as few requests as SC2Pulse allows, each handle once", async () => {
    const handles = Array.from({ length: MAX_BATCH.toonHandle + 1 }, (_, i) => `2-S2-1-${5550001 + i}`);
    const fetchImpl = jest.fn(async (url) => jsonResponse(new URL(url).searchParams.get("toonHandle").split(",").map((handle) => {
      const battlenetId = Number(handle.slice(7));
      return characterRow({ id: battlenetId + 1000, region: "EU", battlenetId, name: "IIIIIIIIIIII#4" });
    })));
    const logger = { info: jest.fn(), warn: jest.fn() };
    const answers = await buildPulseResolver({ fetchImpl, logger }).confirm([...handles, ...handles]);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect([...answers.keys()]).toEqual(handles);
    expect(answers.get(handles[1])).toEqual({ id: "5551002", revealedName: "" });
    expect(logger.info.mock.calls.map(([counts]) => counts)).toEqual([{ asked: handles.length - 1, found: handles.length - 1 }, { asked: 1, found: 1 }]);
  });

  test("gives the nickname of the pro profile, unless SC2Pulse withholds the account", async () => {
    const players = [
      { battlenetId: 5550001, proId: 1, proNickname: "Emberfall" }, { battlenetId: 5550002, proId: 2, proNickname: "Talonveil", hidden: true },
      { battlenetId: 5550003, proId: 3, proNickname: "Talonveil", restrictions: true }, { battlenetId: 5550004 },
    ];
    const resolver = buildPulseResolver({
      fetchImpl: async () => jsonResponse(players.map((player) => characterRow({ id: player.battlenetId, region: "EU", name: "IIIIIIIIIIII#4", ...player }))),
    });
    const answers = await resolver.confirm([...players.map(({ battlenetId }) => `2-S2-1-${battlenetId}`), "2-S2-1-5550005"]);
    expect([...answers.values()]).toEqual([
      { id: "5550001", revealedName: "Emberfall" }, { id: "5550002", revealedName: "" }, { id: "5550003", revealedName: "" },
      { id: "5550004", revealedName: "" }, { id: null, revealedName: "" },
    ]);
  });
});

describe("buildPulseResolver — confirming a handle it learns nothing about", () => {
  test.each([
    ["it is down", () => new Response("", { status: 503 }), true],
    ["its answer cannot be read", exactUnreadable, false],
  ])("learns nothing when %s", async (_label, answer, isPaused) => {
    const directory = directoryWith("111");
    const fetchImpl = jest.fn(async () => answer());
    const resolver = buildPulseResolver({ fetchImpl, directory });
    expect(await resolver.confirm([HANDLE])).toEqual(new Map());
    expect(resolver.isPaused()).toBe(isPaused);
    expect(await resolver.confirm([HANDLE])).toEqual(new Map());
    // While it is down nothing more is asked.
    expect(fetchImpl).toHaveBeenCalledTimes(isPaused ? 1 : 2);
    expect(directory.recordResolution).not.toHaveBeenCalled();
    expect(directory.forgetResolution).not.toHaveBeenCalled();
    expect(resolver._internal.lookupCache.get(HANDLE)).toBeUndefined();
  });

  test("leaves out what is no ladder handle, which would spoil the answer for the others", async () => {
    const unaskable = ["", "garbage", "98-S2-1-7301001", undefined];
    const fetchImpl = jest.fn(async () => owner(640001)());
    const resolver = buildPulseResolver({ fetchImpl });
    expect(await resolver.confirm(unaskable)).toEqual(new Map());
    expect(fetchImpl).not.toHaveBeenCalled();
    expect([...(await resolver.confirm([...unaskable, HANDLE])).keys()]).toEqual([HANDLE]);
    expect(new URL(fetchImpl.mock.calls[0][0]).searchParams.get("toonHandle")).toBe(HANDLE);
  });
});

describe("buildPulseResolver — confirming many handles of which one is odd", () => {
  const handles = Array.from({ length: 40 }, (_, i) => `2-S2-1-${5550001 + i}`);
  const odd = handles[13];
  const asked = (url) => new URL(url).searchParams.get("toonHandle").split(",");
  const rowOf = (handle) => characterRow({ id: Number(handle.slice(7)), region: "EU", battlenetId: Number(handle.slice(7)), name: "IIIIIIIIIIII#4" });

  test("one that SC2Pulse rejects is found by halving, and all others get their answer", async () => {
    const fetchImpl = jest.fn(async (url) => (asked(url).includes(odd) ? new Response("", { status: 400 }) : jsonResponse(asked(url).map(rowOf))));
    const resolver = buildPulseResolver({ fetchImpl });
    const answers = await resolver.confirm(handles);
    expect(answers.size).toBe(39);
    expect(answers.has(odd)).toBe(false);
    for (const [handle, answer] of answers) expect(answer).toEqual({ id: handle.slice(7), revealedName: "" });
    expect(resolver.isPaused()).toBe(false);
    expect(fetchImpl.mock.calls.length).toBeLessThan(handles.length / 2);
  });

  test("when it rejects every batch, little is asked and the rest waits", async () => {
    const fetchImpl = jest.fn(async () => new Response("", { status: 400 }));
    const resolver = buildPulseResolver({ fetchImpl });
    expect(await resolver.confirm(handles)).toEqual(new Map());
    expect(fetchImpl).toHaveBeenCalledTimes(REJECTED_LIMIT);
    expect(resolver.isPaused()).toBe(true);
  });

  test("with an entry that names nobody, a handle without a character is not settled, and its id is kept", async () => {
    const directory = { getFreshResolution: jest.fn(async () => null), recordResolution: jest.fn(async () => true), forgetResolution: jest.fn(async () => {}) };
    const logger = { info: jest.fn(), warn: jest.fn() };
    const fetchImpl = jest.fn(async () => jsonResponse([rowOf(handles[0]), { members: { character: { name: "no id" } } }]));
    const resolver = buildPulseResolver({ fetchImpl, directory, logger });
    expect([...(await resolver.confirm(handles.slice(0, 3))).keys()]).toEqual([handles[0]]);
    expect(directory.forgetResolution).not.toHaveBeenCalled();
    // The two left open were asked again, each on its own.
    expect(logger.warn.mock.calls.map(([counts]) => counts)).toEqual([{ asked: 3, found: 1 }, { asked: 1, found: 0 }, { asked: 1, found: 0 }]);
    expect(resolver._internal.lookupCache.get(handles[1])).toBeUndefined();
    expect(resolver.isPaused()).toBe(false);
  });

  test("an entry nobody can read costs only its own handle the answer", async () => {
    const readable = (handle) => (handle === odd ? { members: { character: { name: "no id" } } } : rowOf(handle));
    const fetchImpl = jest.fn(async (url) => jsonResponse(asked(url).map(readable)));
    const answers = await buildPulseResolver({ fetchImpl }).confirm(handles);
    expect([...answers.keys()].sort()).toEqual(handles.filter((handle) => handle !== odd));
    // Without a character for some of them, each half says so itself.
    const known = new Set(handles.slice(0, 20));
    fetchImpl.mockClear().mockImplementation(async (url) => jsonResponse(asked(url).filter((handle) => known.has(handle)).map(readable)));
    const resolver = buildPulseResolver({ fetchImpl });
    expect((await resolver.confirm(handles)).size).toBe(39);
    expect(resolver.isPaused()).toBe(false);
    expect(fetchImpl.mock.calls.length).toBeLessThan(handles.length / 2);
  });

  test("when no answer can be read in full, little is asked and the rest waits", async () => {
    const fetchImpl = jest.fn(async () => jsonResponse([{ members: {} }]));
    const resolver = buildPulseResolver({ fetchImpl });
    expect(await resolver.confirm(handles)).toEqual(new Map());
    expect(fetchImpl).toHaveBeenCalledTimes(REJECTED_LIMIT);
    expect(resolver.isPaused()).toBe(true);
  });
});

describe("parseToonHandle", () => {
  test("canonical handles parse", () => {
    expect(parseToonHandle("1-S2-1-267727")).toEqual({
      region: 1, realm: 1, bnid: 267727,
    });
    expect(parseToonHandle("2-S2-1-9876543")).toEqual({
      region: 2, realm: 1, bnid: 9876543,
    });
  });
  test("rejects malformed / legacy / unknown", () => {
    expect(parseToonHandle("")).toBeNull();
    expect(parseToonHandle(null)).toBeNull();
    expect(parseToonHandle("garbage")).toBeNull();
    expect(parseToonHandle("1-S1-1-267727")).toBeNull(); // legacy S1
    expect(parseToonHandle("9-S2-1-267727")).toBeNull(); // unknown region
    expect(parseToonHandle("1-S2-x-267727")).toBeNull(); // non-numeric
  });
});

describe("buildPulseResolver — name-search fallback", () => {
  test("resolves a toon to the candidate matching the bnid", async () => {
    const fetchImpl = jest.fn(async (url) => {
      if (url.includes(EXACT_PATH)) return exactUnreadable();
      if (url.includes("/season/list/all")) {
        return jsonResponse([{ region: "US", battlenetId: 60 }]);
      }
      if (url.includes("/character/search/advanced")) {
        return jsonResponse([111111, 452727]);
      }
      if (url.includes("/character/111111/teams")) {
        return jsonResponse([
          teamOf({ id: 111111, battlenetId: 999999 }),
        ]);
      }
      if (url.includes("/character/452727/teams")) {
        return jsonResponse([
          teamOf({ id: 452727, battlenetId: 267727 }),
        ]);
      }
      throw new Error(`unexpected url: ${url}`);
    });
    const resolver = buildPulseResolver({ fetchImpl });
    const out = await resolver.resolve({
      toonHandle: "1-S2-1-267727",
      displayName: "ReSpOnSe",
    });
    expect(out).toBe("452727");
  });

  test("positive cache short-circuits a repeat call", async () => {
    let callCount = 0;
    const fetchImpl = jest.fn(async (url) => {
      callCount += 1;
      if (url.includes(EXACT_PATH)) return exactUnreadable();
      if (url.includes("/season/list/all")) {
        return jsonResponse([{ region: "US", battlenetId: 60 }]);
      }
      if (url.includes("/character/search/advanced")) {
        return jsonResponse([452727]);
      }
      return jsonResponse([
        teamOf({ id: 452727, battlenetId: 267727 }),
      ]);
    });
    const resolver = buildPulseResolver({ fetchImpl });
    const a = await resolver.resolve({
      toonHandle: "1-S2-1-267727", displayName: "ReSpOnSe",
    });
    const callsAfterFirst = callCount;
    const b = await resolver.resolve({
      toonHandle: "1-S2-1-267727", displayName: "ReSpOnSe",
    });
    expect(a).toBe("452727");
    expect(b).toBe("452727");
    expect(callCount).toBe(callsAfterFirst);
  });
});

describe("buildPulseResolver — name-search fallback, cache expiry", () => {
  test("forceRefresh bypasses the cache and re-probes", async () => {
    let probes = 0;
    const fetchImpl = jest.fn(async (url) => {
      if (url.includes(EXACT_PATH)) return exactUnreadable();
      if (url.includes("/season/list/all")) {
        return jsonResponse([{ region: "US", battlenetId: 60 }]);
      }
      if (url.includes("/character/search/advanced")) {
        probes += 1;
        return jsonResponse([452727]);
      }
      return jsonResponse([
        teamOf({ id: 452727, battlenetId: 267727 }),
      ]);
    });
    const resolver = buildPulseResolver({ fetchImpl });
    await resolver.resolve({ toonHandle: "1-S2-1-267727", displayName: "X" });
    expect(probes).toBe(1);
    await resolver.resolve({
      toonHandle: "1-S2-1-267727", displayName: "X", forceRefresh: true,
    });
    expect(probes).toBe(2);
  });

  test("negative cache TTL expires so a miss is retried", async () => {
    // Empty candidate list ⇒ miss. We poke the LRU expiry directly
    // to simulate the TTL elapsing without sleeping in the test.
    let probes = 0;
    const fetchImpl = jest.fn(async (url) => {
      if (url.includes(EXACT_PATH)) return exactUnreadable();
      if (url.includes("/season/list/all")) {
        return jsonResponse([{ region: "US", battlenetId: 60 }]);
      }
      probes += 1;
      return jsonResponse([]);
    });
    const resolver = buildPulseResolver({ fetchImpl });
    const first = await resolver.resolve({
      toonHandle: "1-S2-1-267727", displayName: "Ghost",
    });
    expect(first).toBeNull();
    expect(probes).toBe(1);
    // Second call inside the window — cache short-circuits.
    await resolver.resolve({
      toonHandle: "1-S2-1-267727", displayName: "Ghost",
    });
    expect(probes).toBe(1);
    // Manually expire the cache entry — equivalent to advancing the
    // wall clock past the negative TTL.
    const cache = resolver._internal.lookupCache;
    const entry = cache.get("1-S2-1-267727");
    cache.set("1-S2-1-267727", { ...entry, expiresAt: 0 });
    const third = await resolver.resolve({
      toonHandle: "1-S2-1-267727", displayName: "Ghost",
    });
    expect(third).toBeNull();
    expect(probes).toBe(2);
  });
});

describe("buildPulseResolver — error paths", () => {
  test("retries on 429 and honours Retry-After", async () => {
    let calls = 0;
    const fetchImpl = jest.fn(async (url) => {
      if (url.includes(EXACT_PATH)) return exactUnreadable();
      calls += 1;
      if (calls === 1) {
        return new Response("rate limited", {
          status: 429,
          headers: { "retry-after": "0" },
        });
      }
      if (url.includes("/season/list/all")) {
        return jsonResponse([{ region: "US", battlenetId: 60 }]);
      }
      if (url.includes("/character/search/advanced")) {
        return jsonResponse([452727]);
      }
      return jsonResponse([
        teamOf({ id: 452727, battlenetId: 267727 }),
      ]);
    });
    const resolver = buildPulseResolver({ fetchImpl });
    const out = await resolver.resolve({
      toonHandle: "1-S2-1-267727", displayName: "ReSpOnSe",
    });
    expect(out).toBe("452727");
    expect(calls).toBeGreaterThanOrEqual(4); // at least 1 retry + 3 happy
  });

  test("network error returns null without throwing", async () => {
    const fetchImpl = jest.fn(async () => {
      throw new Error("ECONNRESET");
    });
    const resolver = buildPulseResolver({ fetchImpl });
    const out = await resolver.resolve({
      toonHandle: "1-S2-1-267727", displayName: "X",
    });
    expect(out).toBeNull();
  });

  test("malformed toon never hits the network", async () => {
    const fetchImpl = jest.fn(async () => jsonResponse([]));
    const resolver = buildPulseResolver({ fetchImpl });
    const out = await resolver.resolve({
      toonHandle: "garbage", displayName: "X",
    });
    expect(out).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
