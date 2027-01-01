import type {
  AccountCharacter,
  ReadyAccountRecord,
  SeenName,
  UnresolvedAccountRecord,
} from "@/lib/opponentAccountRecord";

// Every name and handle in this file is made up for the tests.
export const HANDLE = "2-S2-1-7700001";
export const OTHER_HANDLE = "2-S2-1-7700002";
export const BARCODE = "IIIIIIIIIIII";

/**
 * A character on the account that the signed-in player has not faced.
 *
 * Example: `character({ region: "KR" })` is DemoTalon on the Korean server.
 */
export function character(overrides: Partial<AccountCharacter> = {}): AccountCharacter {
  return {
    name: "DemoTalon", region: "EU", race: "Zerg", games: 1204,
    rating: 5104, ratingMax: 5210, leagueMax: 5, ...overrides,
  };
}

/**
 * A character the signed-in player has an opponent row for, with nothing else known.
 *
 * Example: `facedCharacter({ yourGames: 1 })` is DemoWren, played once.
 */
export function facedCharacter(overrides: Partial<AccountCharacter> = {}): AccountCharacter {
  return character({
    name: "DemoWren", region: "NA", race: null, games: null, rating: null, ratingMax: null,
    leagueMax: null, pulseId: OTHER_HANDLE, yourGames: 3, ...overrides,
  });
}

/**
 * A readable name the character carried in uploaded replays.
 *
 * Example: `seenName({ games: 1 })` is TestHarbor, seen in one game.
 */
export function seenName(overrides: Partial<SeenName> = {}): SeenName {
  return { name: "TestHarbor", games: 3, lastSeen: "2026-11-02T18:30:00.000Z", ...overrides };
}

/**
 * A ready record with every fact present.
 *
 * Example: `readyRecord({ pro: null })` is the full record without a pro profile.
 */
export function readyRecord(overrides: Partial<ReadyAccountRecord> = {}): ReadyAccountRecord {
  return {
    status: "ready",
    checkedAt: "2026-12-30T12:00:00.000Z",
    partial: false,
    label: { name: "DemoNimbus", source: "pro" },
    pro: "DemoNimbus",
    currentName: "SampleQuill",
    account: { kind: "readable", name: "DemoAccount" },
    charactersListed: true,
    characters: [character(), facedCharacter()],
    unnamedCharacters: 0,
    seenNames: [seenName()],
    seenNamesIncomplete: false,
    ...overrides,
  };
}

/**
 * A ready record in which SC2Pulse knows the character and nothing else.
 *
 * Example: `bareReadyRecord({ partial: true })` is that record while more is on its way.
 */
export function bareReadyRecord(overrides: Partial<ReadyAccountRecord> = {}): ReadyAccountRecord {
  return readyRecord({
    label: null, pro: null, currentName: null, account: { kind: "none", name: null },
    charactersListed: false, characters: [], seenNames: [], ...overrides,
  });
}

/**
 * An answer for a character SC2Pulse does not know or could not be asked about.
 *
 * Example: `unresolvedRecord("unavailable")` has no label and no seen names.
 */
export function unresolvedRecord(
  status: UnresolvedAccountRecord["status"],
  overrides: Partial<UnresolvedAccountRecord> = {},
): UnresolvedAccountRecord {
  return { status, label: null, seenNames: [], seenNamesIncomplete: false, ...overrides };
}
