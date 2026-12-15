"use strict";

const { candidateLinkKeys } = require("../src/services/opponentCandidateLinks");

const EU = "2-S2-1-123";
const PTR = "98-S2-1-123";
const NA = "1-S2-1-123";
const KR = "3-S2-1-456";
/** @param {string} pulseId @param {string|null} [pulseCharacterId] */
const doc = (pulseId, pulseCharacterId = null) => ({ pulseId, pulseCharacterId, name: "SameName" });

test("batches each actual toon once, including profiles seen only on the uploader side", async () => {
  const expandedKeys = jest.fn().mockResolvedValue([
    ["toon:" + EU, "pulse:1", "acct:70", "pro:90"],
    ["toon:" + NA, "pulse:2", "acct:70"],
    ["toon:" + KR, "pulse:3", "acct:72", "pro:90"],
    ["toon:" + PTR],
  ]);
  const resolveMany = jest.fn().mockResolvedValue([null, null, null, null]);
  const docs = [doc(EU), doc(NA), doc(EU, "1"), doc(KR), doc(PTR)];
  const groups = await candidateLinkKeys({ expandedKeys, resolveMany }, docs, new Map());
  expect(groups).toEqual(new Map([[EU, "pro:90"], [NA, "pro:90"], [KR, "pro:90"]]));
  expect(groups.has(PTR)).toBe(false);
  for (const read of [expandedKeys, resolveMany]) {
    expect(read).toHaveBeenCalledTimes(1);
    expect(read.mock.calls[0][0]).toEqual([EU, NA, KR, PTR].map(toon => ({
      pulseId: toon, toonHandle: toon, pulseCharacterId: toon === EU ? "1" : null,
    })));
  }
});

test("groups directly reviewed PTR and ladder characters without propagating through sibling accounts", async () => {
  const groupKey = "identity:toon:" + EU;
  const resolveMany = jest.fn().mockResolvedValue([{ groupKey }, { groupKey }, null]);
  const links = new Map([["1", { accountId: "71" }], ["2", { accountId: "71" }]]);
  const groups = await candidateLinkKeys({ resolveMany }, [doc(EU, "1"), doc(PTR), doc(NA, "2")], links);
  expect(groups).toEqual(new Map([[EU, groupKey], [PTR, groupKey], [NA, "acct:71"]]));
});

test("retains legacy links, skips legacy non-toon IDs and never uses shared names or numeric suffixes", async () => {
  const links = new Map([["1", { proId: "b", accountId: "a" }], ["2", { accountId: "a" }]]);
  const groups = await candidateLinkKeys(null, [doc(NA, "2"), doc(EU, "1"), doc(PTR), doc("legacy", "2")], links);
  expect(groups).toEqual(new Map([[NA, "pro:b"], [EU, "pro:b"]]));
});

test("quarantines contradictory replay CIDs in both directions even with no directory", async () => {
  const docs = [doc(EU, "1"), doc(EU, "2"), doc(NA, "1"), doc(PTR, "1"), doc(KR, "3")];
  const links = new Map([["1", { proId: "9" }], ["2", { proId: "9" }], ["3", { accountId: "7" }]]);
  for (const order of [docs, [...docs].reverse()]) {
    const groups = await candidateLinkKeys(undefined, order, links);
    for (const id of [EU, NA, PTR]) expect(groups.get(id)).toBe("pulse:" + id);
    expect(groups.get(KR)).toBe("acct:7");
  }
});

test("never treats a conflicting expanded identity as a fallback link or account bridge", async () => {
  const expandedKeys = jest.fn().mockResolvedValue([
    [], ["toon:" + NA, "pulse:2", "acct:71"], ["toon:" + KR, "pulse:3", "pro:90"],
    ["toon:" + PTR, "pulse:2", "acct:71"],
  ]);
  const resolveMany = jest.fn().mockResolvedValue([{ groupKey: "pro:90" }]);
  const groups = await candidateLinkKeys({ expandedKeys, resolveMany }, [doc(EU, "1"), doc(NA), doc(KR), doc(PTR)],
    new Map([["1", { proId: "90", accountId: "71" }]]));
  for (const id of [EU, NA, PTR]) expect(groups.get(id)).toBe("pulse:" + id);
  expect(groups.get(KR)).toBe("pro:90");
});

test("checks sample IDs behind a profile's modal ID, ignoring the other participant", async () => {
  const docs = [
    { ...doc(EU, "1"), games: [{ opponent: doc(EU, "1") }, { opponent: doc(EU, "3") }] },
    { ...doc(NA, "2"), games: [{ opponent: doc(EU, "1") }, { opponent: doc(NA) }] },
  ];
  const groups = await candidateLinkKeys(null, docs, new Map([["1", { proId: "9" }], ["2", { proId: "9" }]]));
  expect(groups).toEqual(new Map([[EU, "pulse:" + EU], [NA, "pro:9"]]));
});

test("a disputed account cannot bridge two pros through a shared account-only character", async () => {
  const links = new Map([["1", { proId: "90", accountId: "71" }], ["2", { accountId: "71" }],
    ["3", { proId: "99", accountId: "71" }]]);
  const groups = await candidateLinkKeys(null, [doc(EU, "1"), doc(NA, "2"), doc(KR, "3")], links);
  for (const id of [EU, NA, KR]) expect(groups.get(id)).toBe("pulse:" + id);
});

test("an inconsistent approval cannot confer pro status on a neighboring account", async () => {
  const resolveMany = jest.fn().mockResolvedValue([{ groupKey: "pro:99" }, null, { groupKey: "name:SameName" }]);
  const links = new Map([["1", { proId: "90", accountId: "71" }], ["2", { accountId: "71" }]]);
  const groups = await candidateLinkKeys({ resolveMany }, [doc(EU, "1"), doc(NA, "2"), doc(PTR)], links);
  expect(groups).toEqual(new Map([[EU, "pulse:" + EU], [NA, "acct:71"], [PTR, "pulse:" + PTR]]));
});

test("lookup failures retain ordinary links and leave missing evidence unresolved", async () => {
  const expandedKeys = jest.fn().mockRejectedValue(new Error("offline"));
  const resolveMany = jest.fn().mockRejectedValue(new Error("offline"));
  const groups = await candidateLinkKeys({ expandedKeys, resolveMany }, [doc(KR, "3"), doc(PTR)],
    new Map([["3", { proId: "9" }]]));
  expect(groups).toEqual(new Map([[KR, "pro:9"]]));
});

test("isolates invalid and contradictory identifiers but allows unrelated cached keys", async () => {
  const expandedKeys = jest.fn().mockResolvedValue([
    ["toon:" + EU, "pulse:1", "acct:71"], ["toon:" + KR, "pulse:3", "acct:71"],
  ]);
  const resolveMany = jest.fn().mockRejectedValue(new Error("offline"));
  const groups = await candidateLinkKeys({ expandedKeys, resolveMany }, [
    doc(EU, "1"), doc(NA, "invalid"), { ...doc(PTR), toonHandle: EU }, doc(KR),
  ], new Map([["1", { accountId: "74" }]]));
  for (const id of [EU, NA, PTR]) expect(groups.get(id)).toBe("pulse:" + id);
  expect(groups.get(KR)).toBe("acct:71");
});
