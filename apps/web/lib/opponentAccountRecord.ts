/**
 * Account records for barcode opponents, as the website reads them.
 *
 * Two private routes answer with what SC2Pulse lists for an opponent's exact
 * Battle.net handle (see docs/barcode-account-evidence.md):
 *
 *   GET /v1/opponents/account-labels            one name per barcode row
 *   GET /v1/opponents/<pulseId>/account-record  the full record
 *
 * These are facts about another person's account, so nothing is shown unless
 * an answer has exactly the expected shape. The guards below reject the whole
 * answer when any field is off. The list then shows no chip, and the card says
 * that account details are not available.
 *
 * A label is not the row's name. It is display only: search, sorting,
 * grouping, exports and channel links never read it.
 */

import { isBarcodeName } from "@/lib/barcodeName";
import { readablePlayerName } from "@/lib/readablePlayerName";

/** Where a label's name comes from. */
export type AccountLabelSource = "pro" | "current_name" | "character" | "seen_name" | "account";

/** The one name a list row has room for, with the source that supports it. */
export interface AccountLabel {
  name: string;
  source: AccountLabelSource;
}

/** Labels by opponent `pulseId`. */
export type AccountLabels = Readonly<Record<string, AccountLabel>>;

interface AccountLabelsResponse {
  labels: AccountLabels;
  /** True when asking again will label more rows. */
  partial: boolean;
}

type AccountRegion = "NA" | "EU" | "KR" | "CN";
export type AccountNameKind = "readable" | "barcode" | "placeholder" | "hidden" | "none";

/** Another character on the same Battle.net account. */
export interface AccountCharacter {
  name: string;
  region: AccountRegion | null;
  race: string | null;
  games: number | null;
  /** This season's rating. Null means not ranked this season. */
  rating: number | null;
  ratingMax: number | null;
  leagueMax: number | null;
  /** Present, with `yourGames`, only for a character the signed-in player has faced. */
  pulseId?: string;
  yourGames?: number;
}

/** A readable name the same character carried in an uploaded replay. */
export interface SeenName {
  name: string;
  games: number;
  lastSeen: string;
}

interface SeenNameHistory {
  seenNames: SeenName[];
  seenNamesIncomplete: boolean;
}

export interface ReadyAccountRecord extends SeenNameHistory {
  status: "ready";
  checkedAt: string;
  /** True when asking again soon can add something. */
  partial: boolean;
  label: AccountLabel | null;
  pro: string | null;
  currentName: string | null;
  account: { kind: AccountNameKind; name: string | null };
  /** False means the other characters are not known, which is not "there are none". */
  charactersListed: boolean;
  characters: AccountCharacter[];
  unnamedCharacters: number;
}

export interface UnresolvedAccountRecord extends SeenNameHistory {
  status: "unknown_character" | "unavailable";
  label: AccountLabel | null;
}

interface BareAccountRecord {
  status: "not_barcode" | "unsupported" | "withheld";
}

export type AccountRecord = BareAccountRecord | UnresolvedAccountRecord | ReadyAccountRecord;

export const ACCOUNT_LABELS_PATH = "/v1/opponents/account-labels";

/**
 * How both routes are asked: once per visit, with no retry of their own.
 * After an outage the app shell asks every failed request again.
 */
export const ACCOUNT_REQUEST = { revalidateOnFocus: false, revalidateOnReconnect: false, shouldRetryOnError: false } as const;
export const ACCOUNT_DEADLINE = { timeoutMs: 30_000 } as const;

/**
 * The request path of one opponent's account record.
 *
 * Example: `accountRecordPath("2-S2-1-7700001")` →
 * `"/v1/opponents/2-S2-1-7700001/account-record"`.
 */
export function accountRecordPath(pulseId: string): string {
  return `/v1/opponents/${encodeURIComponent(pulseId)}/account-record`;
}

// Far above what the API sends (24 characters, 8 names): a bound on rendering.
const MAX_ROWS = 200;
const TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
const HANDLE_RE = /^\d{1,3}-S2-\d{1,5}-\d{1,18}$/;
const RACE_RE = /^[A-Za-z]{1,16}$/;
const SOURCES: readonly unknown[] = ["pro", "current_name", "character", "seen_name", "account"];
const REGIONS: readonly unknown[] = ["NA", "EU", "KR", "CN"];
const NAME_KINDS: readonly unknown[] = ["readable", "barcode", "placeholder", "hidden", "none"];

type Fields = Record<string, unknown>;

function isFields(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isCountOrNull(value: unknown): value is number | null {
  return value === null || isCount(value);
}

/**
 * A name just as the API gives it (`shownPlayerName` in
 * apps/api/src/util/barcodeName.js): one a person could recognise, without
 * its clan tag and with no number sign in any form. A BattleTag number never
 * reaches the browser.
 */
function isShownName(value: unknown): value is string {
  return typeof value === "string" && readablePlayerName(value) === value
    && !value.normalize("NFKC").includes("#");
}

function isShownNameOrNull(value: unknown): value is string | null {
  return value === null || isShownName(value);
}

function isTimestamp(value: unknown): value is string {
  return typeof value === "string" && TIMESTAMP_RE.test(value) && Number.isFinite(Date.parse(value));
}

function isRows<T>(value: unknown, isRow: (row: unknown) => row is T): value is T[] {
  return Array.isArray(value) && value.length <= MAX_ROWS && value.every((row) => isRow(row));
}

function isLabel(value: unknown): value is AccountLabel {
  return isFields(value) && isShownName(value.name) && SOURCES.includes(value.source);
}

function isLabelOrNull(value: unknown): value is AccountLabel | null {
  return value === null || isLabel(value);
}

function isSeenName(value: unknown): value is SeenName {
  return isFields(value) && isShownName(value.name) && isCount(value.games) && value.games > 0
    && isTimestamp(value.lastSeen);
}

function hasSeenNames(value: Fields): boolean {
  return isRows(value.seenNames, isSeenName) && typeof value.seenNamesIncomplete === "boolean";
}

function isCharacter(value: unknown): value is AccountCharacter {
  if (!isFields(value) || !isShownName(value.name)) return false;
  // The handle and the count come together or not at all.
  const faced = value.pulseId !== undefined || value.yourGames !== undefined;
  return (value.region === null || REGIONS.includes(value.region))
    && (value.race === null || (typeof value.race === "string" && RACE_RE.test(value.race)))
    && isCountOrNull(value.games) && isCountOrNull(value.rating)
    && isCountOrNull(value.ratingMax) && isCountOrNull(value.leagueMax)
    && (!faced || (typeof value.pulseId === "string" && HANDLE_RE.test(value.pulseId) && isCount(value.yourGames)));
}

function isAccountName(value: unknown): value is ReadyAccountRecord["account"] {
  if (!isFields(value) || !NAME_KINDS.includes(value.kind)) return false;
  // Only a readable account name is ever given.
  return value.name === null || (value.kind === "readable" && isShownName(value.name));
}

function isReadyRecord(value: Fields): boolean {
  return isTimestamp(value.checkedAt) && typeof value.partial === "boolean"
    && isLabelOrNull(value.label) && isShownNameOrNull(value.pro) && isShownNameOrNull(value.currentName)
    && isAccountName(value.account) && typeof value.charactersListed === "boolean"
    && isRows(value.characters, isCharacter) && isCount(value.unnamedCharacters) && hasSeenNames(value);
}

/**
 * True when `value` is an account record exactly as the API sends it. Any
 * other answer (another route's payload, an error body, one wrong field)
 * is refused whole.
 *
 * Example: `isAccountRecord({ status: "withheld" })` → `true`;
 * `isAccountRecord({ links: {}, partial: false })` → `false`.
 */
export function isAccountRecord(value: unknown): value is AccountRecord {
  if (!isFields(value)) return false;
  switch (value.status) {
    case "not_barcode":
    case "unsupported":
    case "withheld":
      return true;
    case "unknown_character":
    case "unavailable":
      return isLabelOrNull(value.label) && hasSeenNames(value);
    case "ready":
      return isReadyRecord(value);
    default:
      return false;
  }
}

/**
 * True when `value` is the labels answer exactly as the API sends it.
 *
 * Example: `isAccountLabelsResponse({ labels: {}, partial: false })` → `true`;
 * `isAccountLabelsResponse({ links: {}, partial: false })` → `false`.
 */
export function isAccountLabelsResponse(value: unknown): value is AccountLabelsResponse {
  return isFields(value) && typeof value.partial === "boolean" && isFields(value.labels)
    && Object.values(value.labels).every((label) => isLabel(label));
}

const LABEL_COPY: Readonly<Record<AccountLabelSource, { lead: string; title: string }>> = {
  pro: { lead: "Pro profile:", title: "From SC2Pulse's community player list." },
  current_name: { lead: "Now named", title: "This character's current name on SC2Pulse." },
  character: { lead: "Same account:", title: "Another character on the same Battle.net account." },
  seen_name: { lead: "Also seen as", title: "This character's name in an uploaded replay." },
  account: { lead: "Account:", title: "Battle.net account name, not proof of identity." },
};

/**
 * The words a label puts before the name, and where the name comes from in
 * full: the chip's hover text, and the second line of the dossier's card.
 *
 * Example: `accountLabelCopy("current_name")` →
 * `{ lead: "Now named", title: "This character's current name on SC2Pulse." }`.
 */
export function accountLabelCopy(source: AccountLabelSource): { lead: string; title: string } {
  return LABEL_COPY[source];
}

/** The fields of a list row that decide which label, if any, sits under its name. */
export interface LabelledRow {
  pulseId: string;
  name?: string;
  revealedName?: string | null;
  globalIdentity?: { displayName?: string | null } | null;
  /** The accounts folded into a grouped row, when it is one. */
  identities?: readonly { pulseId: string; name?: string }[];
}

/**
 * True for a row that can carry an account label: one shown under a barcode
 * name that does not already say who the player is ("Revealed as",
 * "Confirmed as"). It is known before any label arrives, so a list can hold
 * the label's line from the start.
 *
 * Example: `takesAccountLabel({ pulseId: "2-S2-1-7700001", name: "IIIIIIII" })` → `true`.
 */
export function takesAccountLabel(row: LabelledRow): boolean {
  const revealed = row.globalIdentity?.displayName || row.revealedName;
  return isBarcodeName(row.name) && (!revealed || isBarcodeName(revealed));
}

/**
 * The label to show under a list row's name, or `null`.
 *
 * Only a row that `takesAccountLabel` gets one. A grouped row takes the
 * label of an account that carries the shown name, most recently played
 * first.
 *
 * Example: `accountLabelForRow({ "2-S2-1-7700001": { name: "DemoNimbus",
 * source: "pro" } }, { pulseId: "2-S2-1-7700001", name: "IIIIIIII" })` →
 * `{ name: "DemoNimbus", source: "pro" }`.
 */
export function accountLabelForRow(
  labels: AccountLabels | null | undefined,
  row: LabelledRow,
): AccountLabel | null {
  if (!labels || !takesAccountLabel(row)) return null;
  const shown = (row.name ?? "").trim();
  const carriers = row.identities?.length
    ? row.identities.filter((identity) => (identity.name ?? "").trim() === shown)
    : [row];
  for (const carrier of carriers) {
    const label = Object.hasOwn(labels, carrier.pulseId) ? labels[carrier.pulseId] : undefined;
    if (label) return label;
  }
  return null;
}
