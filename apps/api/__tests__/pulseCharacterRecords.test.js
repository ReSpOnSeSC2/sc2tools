// @ts-nocheck
"use strict";

/**
 * Reading SC2Pulse ``group/character/full`` rows: what is kept of a
 * character and its Battle.net account, and what is deliberately not.
 *
 *   - a BattleTag's ``#1234`` number is never kept
 *   - a barcode or stand-in BattleTag is classified, never shown as a name
 *   - an account SC2Pulse marks hidden, or a player it flags with
 *     ``restrictions``, yields no account name, and says so
 *   - names come only from the ``name`` and ``battleTag`` strings (the
 *     separate ``tag`` / ``discriminator`` fields disagree with them)
 *   - a failed request is reported apart from an empty answer
 */

const {
  TOON_RE,
  parseCharacterEntry,
  classifyBattleTag,
  nameBeforeDiscriminator,
  fetchCharacterGroup,
} = require("../src/services/pulseCharacterRecords");

/** Shape-accurate group/character/full row (captured live 2026-12-31). */
function row(overrides = {}) {
  const { character = {}, account = {}, members = {}, ...top } = overrides;
  return {
    leagueMax: 6,
    ratingMax: 6123,
    totalGamesPlayed: 4321,
    previousStats: { rating: 6000, gamesPlayed: 80, rank: 12 },
    currentStats: { rating: 6100, gamesPlayed: 40, rank: 9 },
    ...top,
    members: {
      terranGamesPlayed: 21,
      zergGamesPlayed: 4300,
      character: {
        realm: 1, name: "IIIIIIIIIIII#733", id: 9001, accountId: 7001, region: "EU",
        battlenetId: 5550001, tag: "llllllllllll", discriminator: 733, ...character,
      },
      account: {
        battleTag: "Zephyr#40417", id: 7001, partition: "GLOBAL", hidden: null,
        tag: "Zephyr", discriminator: 40417, ...account,
      },
      raceGames: { ZERG: 4300, TERRAN: 21 },
      ...members,
    },
  };
}

describe("parseCharacterEntry", () => {
  test("keeps the character, its account name and its ladder record", () => {
    expect(parseCharacterEntry(row())).toEqual({
      pulseCharacterId: "9001",
      accountId: "7001",
      proNickname: null,
      toonHandle: "2-S2-1-5550001",
      name: "IIIIIIIIIIII",
      accountTag: "readable",
      accountName: "Zephyr",
      games: 4321,
      ratingMax: 6123,
      ratingNow: 6100,
      leagueMax: 6,
      race: "Zerg",
    });
  });

  test.each([
    [{ rating: null, gamesPlayed: null, rank: null }],
    [undefined],
    [{ rating: 0 }],
    [{ rating: "6100" }],
    [{ rating: 99999 }],
  ])("a character not ranked this season has no current rating (%j)", (currentStats) => {
    expect(parseCharacterEntry(row({ currentStats })).ratingNow).toBeNull();
  });

  test("never keeps the BattleTag number", () => {
    expect(JSON.stringify(parseCharacterEntry(row()))).not.toContain("40417");
  });

  test("reads names from the name and battleTag strings, not the tag fields", () => {
    const record = parseCharacterEntry(row({
      character: { name: "Quartz#515", tag: "SomethingElse" },
      account: { battleTag: "Nimbus#2001", tag: "Different" },
    }));
    expect(record.name).toBe("Quartz");
    expect(record.accountName).toBe("Nimbus");
  });

});

describe("parseCharacterEntry and the pro profile", () => {
  test.each([
    ["as it is", "Zephyr", "Zephyr"],
    ["without the spaces around it", "  Zephyr ", "Zephyr"],
    ["not when it is only spaces", "   ", null],
    ["not when it is far too long", "Z".repeat(81), null],
    ["not when it is no text", 42, null],
  ])("keeps its nickname %s, and never its id", (_label, proNickname, expected) => {
    const record = parseCharacterEntry(row({ members: { proId: 42, proNickname } }));
    expect(record.proNickname).toBe(expected);
    expect(record).not.toHaveProperty("proId");
  });
});

describe("parseCharacterEntry and the Battle.net handle", () => {
  test.each([
    ["US", "1"], ["EU", "2"], ["KR", "3"], ["CN", "5"], ["eu", "2"],
  ])("rebuilds the Battle.net handle for region %s", (region, code) => {
    expect(parseCharacterEntry(row({ character: { region } })).toonHandle).toBe(`${code}-S2-1-5550001`);
  });

  test.each([
    ["an unknown region", { region: "XX" }],
    ["a region SC2Pulse has no ladder for", { region: "SEA" }],
    ["a non-numeric realm", { realm: "one" }],
    ["a non-numeric Battle.net id", { battlenetId: "5x" }],
  ])("has no handle for %s", (_label, character) => {
    expect(parseCharacterEntry(row({ character })).toonHandle).toBeNull();
  });
});

describe("parseCharacterEntry on incomplete rows", () => {
  test.each([
    ["nothing", null],
    ["a row with no members", {}],
    ["a row with no character", { members: {} }],
    ["a character with no id", { members: { character: { name: "A#1" } } }],
  ])("returns null for %s", (_label, entry) => {
    expect(parseCharacterEntry(entry)).toBeNull();
  });

  test("the most played race wins and no games means no race", () => {
    expect(parseCharacterEntry(row({ members: { raceGames: { TERRAN: 5, PROTOSS: 9, ZERG: 2 } } })).race)
      .toBe("Protoss");
    expect(parseCharacterEntry(row({ members: { raceGames: { RANDOM: 3 } } })).race).toBe("Random");
    expect(parseCharacterEntry(row({ members: { raceGames: {} } })).race).toBeNull();
    expect(parseCharacterEntry(row({ members: { raceGames: null } })).race).toBeNull();
  });

  test("drops ladder numbers that are not plausible", () => {
    const record = parseCharacterEntry(row({ totalGamesPlayed: -1, ratingMax: 99999, leagueMax: 12 }));
    expect(record).toMatchObject({ games: null, ratingMax: null, leagueMax: null });
    expect(parseCharacterEntry(row({ ratingMax: 0 })).ratingMax).toBeNull();
    expect(parseCharacterEntry(row({ totalGamesPlayed: "4321" })).games).toBeNull();
  });

  test("a row without an account still describes the character", () => {
    const record = parseCharacterEntry(row({ members: { account: undefined } }));
    expect(record).toMatchObject({ accountId: null, accountTag: "none", accountName: null, name: "IIIIIIIIIIII" });
  });
});

describe("classifyBattleTag", () => {
  test.each([
    ["Zephyr#40417", "readable", "Zephyr"],
    ["하늘바람#3001", "readable", "하늘바람"],
    ["Li#99", "readable", "Li"],
    ["IIIIIIIIIIII#1234", "barcode", null],
    ["lIlIlIlI#5", "barcode", null],
    ["f#123456", "placeholder", null],
    ["Player#12", "placeholder", null],
    ["12345#12", "placeholder", null],
    ["<tag>Name#12", "placeholder", null],
  ])("%s is %s", (battleTag, accountTag, accountName) => {
    expect(classifyBattleTag({ battleTag })).toEqual({ accountTag, accountName });
  });

  test.each([
    ["no account", null],
    ["no BattleTag", {}],
    ["a BattleTag that is not a string", { battleTag: 12 }],
    ["a BattleTag with no number", { battleTag: "Zephyr" }],
    ["a BattleTag with no name", { battleTag: "#40417" }],
    ["a BattleTag with two # signs", { battleTag: "Zeph#yr#40417" }],
    ["a BattleTag that is far too long", { battleTag: `${"R".repeat(90)}#1` }],
  ])("%s is none", (_label, account) => {
    expect(classifyBattleTag(account)).toEqual({ accountTag: "none", accountName: null });
  });

  test("an account SC2Pulse marks hidden yields no name", () => {
    expect(classifyBattleTag({ battleTag: "Zephyr#40417", hidden: true }))
      .toEqual({ accountTag: "hidden", accountName: null });
    expect(classifyBattleTag({ battleTag: "Zephyr#40417", hidden: false }).accountName).toBe("Zephyr");
    expect(classifyBattleTag({ battleTag: "Zephyr#40417", hidden: null }).accountName).toBe("Zephyr");
  });
});

describe("nameBeforeDiscriminator", () => {
  test("cuts the number off a BattleTag or character name", () => {
    expect(nameBeforeDiscriminator("Zephyr#40417")).toBe("Zephyr");
    expect(nameBeforeDiscriminator("IIIIIIIIIIII#733", false)).toBe("IIIIIIIIIIII");
    expect(nameBeforeDiscriminator("  Spaced#1  ".trim())).toBe("Spaced");
  });

  test("a number is required only where the caller says so", () => {
    expect(nameBeforeDiscriminator("Plain")).toBeNull();
    expect(nameBeforeDiscriminator("Plain", false)).toBe("Plain");
    expect(nameBeforeDiscriminator("Not#Number", false)).toBe("Not#Number");
  });

  test("a one-character stand-in is no name", () => {
    expect(nameBeforeDiscriminator("f#123456")).toBeNull();
    expect(nameBeforeDiscriminator("f#123456", false)).toBeNull();
    expect(nameBeforeDiscriminator("f", false)).toBeNull();
    expect(nameBeforeDiscriminator("😀#1", false)).toBeNull();
    expect(nameBeforeDiscriminator("ab#1")).toBe("ab");
  });

  test("rejects what is not a usable string", () => {
    expect(nameBeforeDiscriminator(null)).toBeNull();
    expect(nameBeforeDiscriminator(12)).toBeNull();
    expect(nameBeforeDiscriminator("#12")).toBeNull();
    expect(nameBeforeDiscriminator("   #12")).toBeNull();
    expect(nameBeforeDiscriminator("x".repeat(81))).toBeNull();
  });
});

describe("TOON_RE", () => {
  test.each(["1-S2-1-7301001", "2-S2-1-5550001", "3-S2-1-1", "5-S2-2-99999"])("accepts %s", (handle) => {
    expect(TOON_RE.test(handle)).toBe(true);
  });

  test.each([
    "6-S2-1-5", "98-S2-1-5", "1-S1-1-5", "1-S2-0-5", "1-S2-1-0", "1-S2-1-05", "1-S2-1-5 ", "1-S2-1-5,2-S2-1-6",
    "1-S2-1-5&characterId=1", "1-s2-1-5", "", "1-S2-123456-5", `1-S2-1-${"9".repeat(19)}`,
  ])("rejects %s", (handle) => {
    expect(TOON_RE.test(handle)).toBe(false);
  });
});

const logger = { warn: jest.fn() };
const client = (fetchImpl) => ({
  fetchImpl, baseUrl: "https://pulse.test/api", userAgent: "sc2tools-test", logger,
});
const answer = (body, status = 200) => ({
  ok: status >= 200 && status < 300, status, text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
});

describe("fetchCharacterGroup", () => {
  test.each(["characterId", "toonHandle", "accountId"])("asks by %s in one request", async (parameter) => {
    const fetchImpl = jest.fn(async () => answer([row()]));
    const result = await fetchCharacterGroup(client(fetchImpl), parameter, ["a", "b"]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0][0]).toBe(`https://pulse.test/api/group/character/full?${parameter}=a,b`);
    expect(fetchImpl.mock.calls[0][1].headers).toEqual({ accept: "application/json", "user-agent": "sc2tools-test" });
    expect(result.records).toHaveLength(1);
    expect(result.records[0].pulseCharacterId).toBe("9001");
  });

  test("an empty list is an empty answer, and an empty body is one that cannot be read", async () => {
    expect(await fetchCharacterGroup(client(async () => answer([])), "toonHandle", ["x"])).toEqual({ records: [], isWhole: true });
    expect(await fetchCharacterGroup(client(async () => answer("")), "toonHandle", ["x"])).toEqual({ records: null, status: 200 });
  });

  test("an answer with an entry that names no character gives the others, and says that it is not whole", async () => {
    const asked = (body, parameter = "characterId") => fetchCharacterGroup(client(async () => answer(body)), parameter, ["1"]);
    expect(await asked([row()])).toMatchObject({ records: [{ pulseCharacterId: "9001" }], isWhole: true });
    for (const odd of [null, {}, "text", { members: { character: {} } }]) {
      expect(await asked([odd, row()])).toMatchObject({ records: [{ pulseCharacterId: "9001" }], isWhole: false });
    }
  });

  test.each([
    ["toonHandle", "no handle", { character: { realm: null } }],
    ["toonHandle", "a region nobody knows", { character: { region: "MOON" } }],
    ["accountId", "no account", { account: null, character: { accountId: null } }],
  ])("asked by %s, an entry with %s may be about anybody asked for", async (parameter, _what, odd) => {
    const members = { ...row().members, ...odd, character: { ...row().members.character, ...odd.character } };
    const body = [{ ...row(), members }];
    expect((await fetchCharacterGroup(client(async () => answer(body)), parameter, ["1"])).isWhole).toBe(false);
    // It does name its character.
    expect(await fetchCharacterGroup(client(async () => answer(body)), "characterId", ["1"])).toMatchObject({ records: [{ pulseCharacterId: "9001" }], isWhole: true });
  });

  test("no fetch implementation is a failure, not a crash", async () => {
    expect(await fetchCharacterGroup(client(undefined), "accountId", ["1"])).toEqual({ records: null, status: null });
  });
});

describe("fetchCharacterGroup: an answer that cannot be read", () => {
  test.each([400, 404, 429, 500, 503])("HTTP %i is a failure that carries its status", async (status) => {
    expect(await fetchCharacterGroup(client(async () => answer("no", status)), "accountId", ["1"]))
      .toEqual({ records: null, status });
  });

  test("a network error and a broken body are failures with no status / the status", async () => {
    const boom = async () => { throw new Error("ECONNRESET"); };
    expect(await fetchCharacterGroup(client(boom), "accountId", ["1"])).toEqual({ records: null, status: null });
    expect(await fetchCharacterGroup(client(async () => answer("{not json")), "accountId", ["1"]))
      .toEqual({ records: null, status: 200 });
  });

  test("an answer that breaks off is one that never came: SC2Pulse is not up, whatever status it sent first", async () => {
    const cutOff = async () => ({ ...answer(""), text: async () => { throw new Error("terminated"); } });
    expect(await fetchCharacterGroup(client(cutOff), "accountId", ["1"])).toEqual({ records: null, status: null });
  });

  test.each([
    ["an object", { error: "maintenance" }],
    ["a string", "ok"],
    ["null", null],
  ])("a 200 whose body is %s is a failure, never \"none known\"", async (_name, body) => {
    expect(await fetchCharacterGroup(client(async () => answer(JSON.stringify(body))), "toonHandle", ["2-S2-1-5"]))
      .toEqual({ records: null, status: 200 });
  });

  test("a request that never answers is aborted", async () => {
    const hang = (_url, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(new Error("aborted")));
    });
    const result = await fetchCharacterGroup({ ...client(hang), timeoutMs: 20 }, "toonHandle", ["1-S2-1-5"]);
    expect(result).toEqual({ records: null, status: null });
  });
});

describe("fetchCharacterGroup: what a 404 and a Retry-After mean", () => {
  // Live 2026-12-31: a request whose values are all unknown answers 404 with this body.
  const emptyGroup = {
    type: "about:blank", title: "Not Found", status: 404,
    detail: "Flattened character group is empty", instance: "/sc2/api/group/character/full",
  };

  test.each(["characterId", "toonHandle", "accountId"])("the 404 that says none of the %s values exist is an empty answer", async (parameter) => {
    const logged = logger.warn.mock.calls.length;
    expect(await fetchCharacterGroup(client(async () => answer(emptyGroup, 404)), parameter, ["1"])).toEqual({ records: [], isWhole: true });
    expect(logger.warn).toHaveBeenCalledTimes(logged);
  });

  test.each([
    ["another problem", { status: 404, detail: "No static resource sc2/api/group/character/full." }],
    ["no detail", { status: 404 }],
    ["a page", "<html>Not Found</html>"],
    ["nothing", ""],
  ])("a 404 with %s is a failure: the path may have moved", async (_name, body) => {
    expect(await fetchCharacterGroup(client(async () => answer(body, 404)), "toonHandle", ["1-S2-1-5"]))
      .toEqual({ records: null, status: 404 });
  });

  test("a failure carries how long SC2Pulse asked callers to stay away", async () => {
    const limited = (value) => async () => ({ ...answer("", 429), headers: { get: (name) => (name === "retry-after" ? value : null) } });
    expect(await fetchCharacterGroup(client(limited("120")), "toonHandle", ["x"])).toEqual({ records: null, status: 429, retryAfterMs: 120000 });
    // Never longer than a quarter of an hour.
    expect(await fetchCharacterGroup(client(limited("86400")), "toonHandle", ["x"])).toEqual({ records: null, status: 429, retryAfterMs: 900000 });
    for (const nothing of ["0", "soon", "", new Date(Date.now() - 60_000).toUTCString()]) {
      expect(await fetchCharacterGroup(client(limited(nothing)), "toonHandle", ["x"])).toEqual({ records: null, status: 429 });
    }
  });

  test("the time to stay away can be a date", async () => {
    const until = (ms) => async () => ({ ...answer("", 503), headers: { get: () => new Date(Date.now() + ms).toUTCString() } });
    const { retryAfterMs } = await fetchCharacterGroup(client(until(300_000)), "toonHandle", ["x"]);
    // A date has no fractions of a second.
    expect(retryAfterMs).toBeGreaterThan(290_000);
    expect(retryAfterMs).toBeLessThanOrEqual(300_000);
    expect(await fetchCharacterGroup(client(until(86_400_000)), "toonHandle", ["x"])).toEqual({ records: null, status: 503, retryAfterMs: 900_000 });
  });
});

describe("accounts SC2Pulse withholds", () => {
  test.each([
    ["an account marked hidden", { account: { hidden: true } }],
    ["a player flagged with restrictions", { members: { restrictions: true } }],
  ])("%s has no account name, and says whose character it is", (_label, overrides) => {
    const record = parseCharacterEntry(row(overrides));
    expect(record).toMatchObject({
      pulseCharacterId: "9001", toonHandle: "2-S2-1-5550001", accountId: "7001", accountTag: "hidden", accountName: null,
    });
    expect(JSON.stringify(record)).not.toContain("Zephyr");
  });

  test.each([false, null, undefined, "true", 1])("restrictions %p is not a flag", (restrictions) => {
    expect(parseCharacterEntry(row({ members: { restrictions } }))).toMatchObject({
      accountId: "7001", accountTag: "readable", accountName: "Zephyr",
    });
  });

  test("the restrictions flag itself is never kept", () => {
    expect(Object.keys(parseCharacterEntry(row({ members: { restrictions: true } })))).not.toContain("restrictions");
  });
});
