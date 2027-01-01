import { expect, test } from "vitest";
import fixture from "../../../../shared/fixtures/barcode-names.json";
import {
  ACCOUNT_LABELS_PATH,
  accountLabelCopy,
  accountLabelForRow,
  accountRecordPath,
  isAccountLabelsResponse,
  isAccountRecord,
  takesAccountLabel,
  type AccountLabels,
} from "@/lib/opponentAccountRecord";
import {
  BARCODE,
  HANDLE,
  OTHER_HANDLE,
  bareReadyRecord,
  character,
  facedCharacter,
  readyRecord,
  seenName,
  unresolvedRecord,
} from "./opponentAccountRecord.fixture";

type Mutation = readonly [field: string, value: unknown];

/** A copy of `record` with one field replaced. */
function withField(record: object, field: string, value: unknown): Record<string, unknown> {
  return { ...record, [field]: value };
}

/** A copy of `record` with one field missing. */
function withoutField(record: object, field: string): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...record };
  delete copy[field];
  return copy;
}

test("the request paths are the two account record routes", () => {
  expect(ACCOUNT_LABELS_PATH).toBe("/v1/opponents/account-labels");
  expect(accountRecordPath(HANDLE)).toBe(`/v1/opponents/${HANDLE}/account-record`);
  expect(accountRecordPath("a/b c")).toBe("/v1/opponents/a%2Fb%20c/account-record");
});

test.each(["not_barcode", "unsupported", "withheld"])("a %s answer is an account record", (status) => {
  expect(isAccountRecord({ status })).toBe(true);
  expect(isAccountRecord({ status, extra: "ignored" })).toBe(true);
});

test.each(["unknown_character", "unavailable"] as const)("a %s answer is an account record", (status) => {
  expect(isAccountRecord(unresolvedRecord(status))).toBe(true);
  expect(isAccountRecord(unresolvedRecord(status, {
    label: { name: "TestHarbor", source: "seen_name" }, seenNames: [seenName()], seenNamesIncomplete: true,
  }))).toBe(true);
});

test("a ready answer is an account record, full or nearly empty", () => {
  expect(isAccountRecord(readyRecord())).toBe(true);
  expect(isAccountRecord(bareReadyRecord({ partial: true }))).toBe(true);
  expect(isAccountRecord(withField(readyRecord(), "futureField", { any: "thing" }))).toBe(true);
  expect(isAccountRecord(readyRecord({ characters: [facedCharacter({ yourGames: 0 })] }))).toBe(true);
  expect(isAccountRecord(readyRecord({ checkedAt: "2026-12-30T12:00:00Z" }))).toBe(true);
  expect(isAccountRecord(readyRecord({ checkedAt: "2026-12-30T13:00:00.123+01:00" }))).toBe(true);
});

test.each(["readable", "barcode", "placeholder", "hidden", "none"] as const)(
  "an account of kind %s is accepted without a name",
  (kind) => {
    expect(isAccountRecord(readyRecord({ account: { kind, name: null } }))).toBe(true);
  },
);

test.each(["NA", "EU", "KR", "CN", null] as const)("a character on region %s is accepted", (region) => {
  expect(isAccountRecord(readyRecord({ characters: [character({ region })] }))).toBe(true);
});

test.each(["Terran", "Protoss", "Zerg", "Random", null])("a character of race %s is accepted", (race) => {
  expect(isAccountRecord(readyRecord({ characters: [character({ race })] }))).toBe(true);
});

const FOREIGN: readonly unknown[] = [
  null, undefined, "ready", 7, true, [], [{ status: "ready" }], {},
  { links: {}, partial: false },
  { labels: {}, partial: false },
  { error: { code: "not_found" } },
  { status: "done" }, { status: 1 }, { status: null }, { status: ["ready"] },
  { pulseId: HANDLE, name: BARCODE, displayNameSample: BARCODE, games: [], totals: { wins: 1, losses: 0 } },
  { status: "ready" },
  { status: "unknown_character" },
  { status: "unavailable", label: null },
];

test.each(FOREIGN.map((value) => [value] as const))("another answer is not an account record: %j", (value) => {
  expect(isAccountRecord(value)).toBe(false);
});

const READY_MUTATIONS: readonly Mutation[] = [
  ["checkedAt", "yesterday"], ["checkedAt", "2026-12-30"], ["checkedAt", "2026-12-30 12:00:00"],
  ["checkedAt", "2026-13-45T99:00:00Z"], ["checkedAt", 1798632000000], ["checkedAt", null],
  ["partial", "false"], ["partial", 0], ["partial", null],
  ["label", undefined], ["label", "DemoNimbus"], ["label", []], ["label", { name: "DemoNimbus" }],
  ["label", { name: "DemoNimbus", source: "guess" }], ["label", { name: "", source: "pro" }],
  ["label", { name: BARCODE, source: "account" }],
  ["pro", undefined], ["pro", 7], ["pro", ""], ["pro", "Demo#1234"], ["pro", BARCODE],
  ["currentName", undefined], ["currentName", {}], ["currentName", "lIlIlIlI"], ["currentName", " "],
  ["account", null], ["account", "DemoAccount"], ["account", []], ["account", { kind: "readable" }],
  ["account", { kind: "shared", name: null }], ["account", { name: null }],
  ["account", { kind: "barcode", name: "DemoAccount" }], ["account", { kind: "hidden", name: "DemoAccount" }],
  ["account", { kind: "readable", name: "Demo#1234" }], ["account", { kind: "readable", name: 5 }],
  ["charactersListed", "yes"], ["charactersListed", 1], ["charactersListed", null],
  ["characters", null], ["characters", {}], ["characters", "none"], ["characters", [null]], ["characters", ["DemoTalon"]],
  ["unnamedCharacters", -1], ["unnamedCharacters", 1.5], ["unnamedCharacters", "2"], ["unnamedCharacters", null],
  ["seenNames", null], ["seenNames", {}], ["seenNames", [[]]],
  ["seenNamesIncomplete", "no"], ["seenNamesIncomplete", null],
];

test.each(READY_MUTATIONS)("a ready answer with a wrong %s is refused: %j", (field, value) => {
  expect(isAccountRecord(withField(readyRecord(), field, value))).toBe(false);
});

test.each(Object.keys(readyRecord()))("a ready answer without %s is refused", (field) => {
  expect(isAccountRecord(withoutField(readyRecord(), field))).toBe(false);
});

const CHARACTER_MUTATIONS: readonly Mutation[] = [
  ["name", ""], ["name", "   "], ["name", 12], ["name", null], ["name", "Demo#77"], ["name", "IIII"],
  ["name", "x".repeat(81)], ["name", "Demo\u200bTalon"], ["name", "Demo\nTalon"], ["name", "Demo\uFFFDTalon"],
  ["region", "SEA"], ["region", "eu"], ["region", 2], ["region", undefined],
  ["race", "zerg!"], ["race", ""], ["race", 3], ["race", undefined], ["race", "A".repeat(17)],
  ["games", -1], ["games", 2.5], ["games", "12"], ["games", undefined],
  ["rating", -5], ["rating", "5104"], ["rating", undefined], ["rating", Number.NaN],
  ["ratingMax", 5210.5], ["ratingMax", undefined], ["ratingMax", Number.POSITIVE_INFINITY],
  ["leagueMax", "5"], ["leagueMax", undefined], ["leagueMax", -1],
  ["pulseId", OTHER_HANDLE], ["yourGames", 3],
];

test.each(CHARACTER_MUTATIONS)("a character with a wrong %s is refused: %j", (field, value) => {
  const characters = [character(), withField(character(), field, value)];
  expect(isAccountRecord(withField(readyRecord(), "characters", characters))).toBe(false);
});

const FACED_MUTATIONS: readonly Mutation[] = [
  ["pulseId", "not-a-handle"], ["pulseId", 7700002], ["pulseId", null], ["pulseId", `${OTHER_HANDLE}#1`],
  ["yourGames", -1], ["yourGames", 1.5], ["yourGames", "3"], ["yourGames", null],
];

test.each(FACED_MUTATIONS)("a faced character with a wrong %s is refused: %j", (field, value) => {
  const characters = [withField(facedCharacter(), field, value)];
  expect(isAccountRecord(withField(readyRecord(), "characters", characters))).toBe(false);
});

const SEEN_MUTATIONS: readonly Mutation[] = [
  ["name", ""], ["name", BARCODE], ["name", "Test#9"], ["name", 4], ["name", undefined],
  ["games", 0], ["games", -2], ["games", 1.5], ["games", "3"], ["games", null],
  ["lastSeen", "2026-11-02"], ["lastSeen", "soon"], ["lastSeen", 0], ["lastSeen", null],
];

test.each(SEEN_MUTATIONS)("a seen name with a wrong %s is refused: %j", (field, value) => {
  const seenNames = [seenName(), withField(seenName(), field, value)];
  expect(isAccountRecord(withField(readyRecord(), "seenNames", seenNames))).toBe(false);
  expect(isAccountRecord(withField(unresolvedRecord("unavailable"), "seenNames", seenNames))).toBe(false);
});

const UNRESOLVED_MUTATIONS: readonly Mutation[] = [
  ["label", undefined], ["label", "TestHarbor"], ["label", { name: "TestHarbor", source: "replay" }],
  ["seenNames", undefined], ["seenNames", "none"],
  ["seenNamesIncomplete", undefined], ["seenNamesIncomplete", "yes"],
];

test.each(UNRESOLVED_MUTATIONS)("an unresolved answer with a wrong %s is refused: %j", (field, value) => {
  expect(isAccountRecord(withField(unresolvedRecord("unknown_character"), field, value))).toBe(false);
  expect(isAccountRecord(withField(unresolvedRecord("unavailable"), field, value))).toBe(false);
});

test.each(fixture.cases)("only a name the API would show is accepted: $why", ({ name, readable, shown = readable }) => {
  const accepts = (value: unknown) =>
    isAccountLabelsResponse({ labels: { [HANDLE]: { name: value, source: "pro" } }, partial: false });
  if (shown !== null) expect(accepts(shown)).toBe(true);
  expect(accepts(name)).toBe(shown !== null && name === shown);
});

test("a list far longer than the API sends is refused", () => {
  const characters = Array.from({ length: 201 }, () => character());
  const seenNames = Array.from({ length: 201 }, () => seenName());
  expect(isAccountRecord(readyRecord({ characters: characters.slice(0, 200) }))).toBe(true);
  expect(isAccountRecord(readyRecord({ characters }))).toBe(false);
  expect(isAccountRecord(readyRecord({ seenNames }))).toBe(false);
});

test("a labels answer is accepted with any of the five sources", () => {
  expect(isAccountLabelsResponse({ labels: {}, partial: false })).toBe(true);
  expect(isAccountLabelsResponse({
    partial: true,
    labels: {
      "2-S2-1-7700001": { name: "DemoNimbus", source: "pro" },
      "2-S2-1-7700002": { name: "SampleQuill", source: "current_name" },
      "2-S2-1-7700003": { name: "DemoTalon", source: "character" },
      "2-S2-1-7700004": { name: "TestHarbor", source: "seen_name" },
      "2-S2-1-7700005": { name: "DemoAccount", source: "account", extra: true },
    },
  })).toBe(true);
});

const FOREIGN_LABELS: readonly unknown[] = [
  null, undefined, "labels", [], {},
  { links: {}, partial: false },
  { labels: {} }, { labels: {}, partial: "false" }, { labels: {}, partial: null },
  { partial: false }, { labels: null, partial: false }, { labels: [], partial: false }, { labels: "none", partial: false },
  { status: "ready", partial: false },
  { labels: { [HANDLE]: null }, partial: false },
  { labels: { [HANDLE]: "DemoNimbus" }, partial: false },
  { labels: { [HANDLE]: { name: "DemoNimbus" } }, partial: false },
  { labels: { [HANDLE]: { name: "DemoNimbus", source: "revealed" } }, partial: false },
  { labels: { [HANDLE]: { name: "Demo#1234", source: "account" } }, partial: false },
  { labels: { [HANDLE]: { name: BARCODE, source: "current_name" } }, partial: false },
  { labels: { [HANDLE]: { name: "", source: "pro" } }, partial: false },
  { labels: { [HANDLE]: { name: "DemoNimbus", source: "pro" }, [OTHER_HANDLE]: { name: 3, source: "pro" } }, partial: false },
];

test.each(FOREIGN_LABELS.map((value) => [value] as const))("another answer is not a labels answer: %j", (value) => {
  expect(isAccountLabelsResponse(value)).toBe(false);
});

test("each source has its own lead-in and hover text", () => {
  expect(accountLabelCopy("pro")).toEqual({
    lead: "Pro profile:", title: "From SC2Pulse's community player list.",
  });
  expect(accountLabelCopy("current_name")).toEqual({
    lead: "Now named", title: "This character's current name on SC2Pulse.",
  });
  expect(accountLabelCopy("character")).toEqual({
    lead: "Same account:", title: "Another character on the same Battle.net account.",
  });
  expect(accountLabelCopy("seen_name")).toEqual({
    lead: "Also seen as", title: "This character's name in an uploaded replay.",
  });
  expect(accountLabelCopy("account")).toEqual({
    lead: "Account:", title: "Battle.net account name, not proof of identity.",
  });
});

const LABELS: AccountLabels = {
  [HANDLE]: { name: "DemoNimbus", source: "pro" },
  [OTHER_HANDLE]: { name: "DemoTalon", source: "character" },
};

test("only a row shown under a barcode name gets a label", () => {
  expect(accountLabelForRow(LABELS, { pulseId: HANDLE, name: BARCODE })).toEqual({ name: "DemoNimbus", source: "pro" });
  expect(accountLabelForRow(LABELS, { pulseId: HANDLE, name: ` ${BARCODE} ` })).toEqual(LABELS[HANDLE]);
  expect(accountLabelForRow(LABELS, { pulseId: HANDLE, name: "SampleQuill" })).toBeNull();
  expect(accountLabelForRow(LABELS, { pulseId: HANDLE, name: "" })).toBeNull();
  expect(accountLabelForRow(LABELS, { pulseId: HANDLE })).toBeNull();
  expect(accountLabelForRow(LABELS, { pulseId: "2-S2-1-7709999", name: BARCODE })).toBeNull();
  expect(accountLabelForRow(undefined, { pulseId: HANDLE, name: BARCODE })).toBeNull();
  expect(accountLabelForRow(null, { pulseId: HANDLE, name: BARCODE })).toBeNull();
});

test("a row that already says who the player is gets no label", () => {
  const row = { pulseId: HANDLE, name: BARCODE };
  expect(accountLabelForRow(LABELS, { ...row, revealedName: "SampleQuill" })).toBeNull();
  expect(accountLabelForRow(LABELS, { ...row, globalIdentity: { displayName: "SampleQuill" } })).toBeNull();
  // A "revealed" name that is itself a barcode says nothing.
  expect(accountLabelForRow(LABELS, { ...row, revealedName: "lIlIlIlI" })).toEqual(LABELS[HANDLE]);
  expect(accountLabelForRow(LABELS, { ...row, revealedName: null, globalIdentity: null })).toEqual(LABELS[HANDLE]);
});

test("a list knows before any label arrives which rows can carry one", () => {
  const row = { pulseId: HANDLE, name: BARCODE };
  expect(takesAccountLabel(row)).toBe(true);
  expect(takesAccountLabel({ ...row, name: ` ${BARCODE} ` })).toBe(true);
  expect(takesAccountLabel({ ...row, revealedName: "lIlIlIlI", globalIdentity: null })).toBe(true);
  expect(takesAccountLabel({ ...row, revealedName: "SampleQuill" })).toBe(false);
  expect(takesAccountLabel({ ...row, globalIdentity: { displayName: "SampleQuill" } })).toBe(false);
  for (const name of ["SampleQuill", "", undefined]) expect(takesAccountLabel({ ...row, name })).toBe(false);
});

test("a grouped row takes the label of an account that carries the shown name", () => {
  const group = {
    pulseId: "2-S2-1-7700009", name: BARCODE,
    identities: [
      { pulseId: "2-S2-1-7700009", name: BARCODE },
      { pulseId: HANDLE, name: "lIlIlIlI" },
      { pulseId: OTHER_HANDLE, name: BARCODE },
    ],
  };
  expect(accountLabelForRow(LABELS, group)).toEqual(LABELS[OTHER_HANDLE]);
  expect(accountLabelForRow(LABELS, { ...group, name: "SampleQuill" })).toBeNull();
  expect(accountLabelForRow(LABELS, { ...group, identities: [] })).toBeNull();
  expect(accountLabelForRow(LABELS, { pulseId: HANDLE, name: BARCODE, identities: [] })).toEqual(LABELS[HANDLE]);
});

test("a row id is never read from the labels object's own prototype", () => {
  for (const pulseId of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
    expect(accountLabelForRow(LABELS, { pulseId, name: BARCODE })).toBeNull();
    expect(accountLabelForRow({}, { pulseId, name: BARCODE })).toBeNull();
  }
});
