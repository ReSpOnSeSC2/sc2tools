"use client";

import { useId, useMemo } from "react";
import Link from "next/link";
import { ChevronDown } from "lucide-react";
import { Card } from "@/components/ui/Card";
import { isBarcodeName } from "@/lib/barcodeName";
import { useApi } from "@/lib/clientApi";
import { formatDate, formatNumber } from "@/lib/i18n/format";
import {
  ACCOUNT_DEADLINE,
  ACCOUNT_REQUEST,
  accountLabelCopy,
  accountRecordPath,
  isAccountRecord,
  type AccountCharacter,
  type AccountLabel,
  type AccountRecord,
  type ReadyAccountRecord,
  type SeenName,
  type UnresolvedAccountRecord,
} from "@/lib/opponentAccountRecord";
import { usePartialRefetch } from "@/lib/usePartialRefetch";
import { opponentDossierHref } from "../tabs";

const TITLE = "Account record from SC2Pulse";
const CHECKING = "Checking SC2Pulse…";
const FOOTNOTE = "These are account records, not proof of who played. Accounts can be shared and names change. Nothing here changes the gameplay comparison.";
const CHARACTERS_HEADING = "Other characters on this Battle.net account";
const SEEN_HEADING = "Also seen on this character";
const ACCOUNT_NOTES = {
  barcode: "This account's name is also a barcode.",
  unnamed: "SC2Pulse has no readable name for this account.",
  hidden: "SC2Pulse does not show this account.",
  unlisted: "SC2Pulse could not list this account's characters.",
  alone: "No other characters on this account.",
} as const;

/** What the closed card says: a name and where it comes from, or why there is none. */
interface Line {
  lead: string;
  name?: string;
  why?: string;
}
const STATUS_LINES: Readonly<Record<UnresolvedAccountRecord["status"] | "unsupported" | "not_barcode", Line>> = {
  unknown_character: { lead: "No account record", why: "SC2Pulse has no record of this character." },
  // Said when SC2Pulse failed, and also when the site had too much to ask it at once.
  unavailable: { lead: "No answer from SC2Pulse", why: "SC2Pulse may be down or busy. Try again later." },
  unsupported: { lead: "No account record", why: "SC2Pulse does not track this region." },
  // The newest game with this opponent has another name than the page, or none.
  not_barcode: { lead: "Last seen under another name" },
};
/** Where that name is to be seen. A dossier's heading is from the newest game on the accounts the player chose to see. */
const NEWEST_NAME = {
  game: "Open the opponent's page to see its newest name.",
  dossier: undefined,
  "filtered dossier": "Clear the Accounts filter to see its newest name.",
} as const;
// One sentence for everything else there is no record for. A profile that was
// removed after a report must read exactly like a request that failed.
const NO_RECORD: Line = { lead: "Account details are not available." };

// The same height in every state: one line of text over two small ones on a phone, over one where the card is wide enough.
const ROW = "flex min-h-[4.5rem] min-w-0 items-center gap-3 px-4 py-2 text-caption [@container(min-width:36rem)]:min-h-[3.75rem]";
const LINK = "inline-flex min-h-11 items-center text-caption text-accent underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent";
// One column on a phone. On a wide screen the blocks that exist share the row.
const BLOCKS = "grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(16rem,100%),1fr))] gap-x-8 gap-y-4 empty:hidden";

/** "1 game", "1,204 games". */
function counted(value: number, one: string, many: string): string {
  return `${formatNumber(value)} ${value === 1 ? one : many}`;
}

/** Ratings read as plain four-digit numbers everywhere in the app. */
function rating(value: number): string {
  return formatNumber(value, { useGrouping: false });
}

/**
 * The private account record of a barcode opponent, under the dossier
 * header: what SC2Pulse lists for the character's exact Battle.net handle.
 *
 * Closed, it is one row: the best name on record and where it comes from,
 * or why there is none. The row is there from the first paint and keeps its
 * height whatever the answer is, so nothing below it moves. A screen reader
 * is told when its text changes. The full record, each fact under its own
 * label, opens from it.
 *
 * It asks for the record itself, and only when `name` is a barcode: a
 * readable name renders nothing. While more of the record is on its way, or
 * SC2Pulse gave no answer, it asks again a few times and says that it is
 * checking. A withheld record, an unexpected answer and
 * a failed or refused request all read the same. A record already on screen
 * stays when a later re-request fails, unless the API then refuses it (403
 * or 404). `page` is where the card stands: a game's page, or the opponent's
 * own, with or without an Accounts filter.
 *
 * Example: `<OpponentAccountEvidence pulseId="2-S2-1-7700001" name="IIIIIIIIIIII" />`
 */
export function OpponentAccountEvidence({ pulseId, name, page = "game" }: { pulseId: string; name: string; page?: keyof typeof NEWEST_NAME }) {
  const barcode = isBarcodeName(name);
  const response = useApi<unknown>(barcode ? accountRecordPath(pulseId) : null, ACCOUNT_REQUEST, ACCOUNT_DEADLINE);
  const { data, error } = response;
  const refused = error?.status === 403 || error?.status === 404;
  // Only a well-formed answer for a barcode, which the API has not since refused, is a record.
  const record = useMemo(() => (barcode && !refused && isAccountRecord(data) ? data : null), [barcode, refused, data]);
  const incomplete = record?.status === "unavailable" || (record?.status === "ready" && record.partial);
  const checking = usePartialRefetch(incomplete, () => response.mutate(), pulseId);
  if (!barcode) return null;
  const waiting = !record && (response.isLoading === true || (data === undefined && !error));
  const closed = closedLine(record, waiting, checking);
  const line = record?.status === "not_barcode" ? { ...closed, why: NEWEST_NAME[page] } : closed;
  return (
    <Card padded={false} aria-label={TITLE} aria-busy={waiting || undefined} className="min-w-0 max-w-full [container-type:inline-size]">
      <Card.Header><h2 className="text-caption font-semibold text-text">{TITLE}</h2></Card.Header>
      {/* The row below is another element once it can be opened, and a new element is not announced. This one stays. */}
      <p role="status" className="sr-only">{line.name ? `${line.lead} ${line.name}` : line.lead}{line.why ? `. ${line.why}` : ""}</p>
      {hasMore(record, checking) ? (
        <details key={pulseId} className="group text-caption">
          <summary className={`${ROW} cursor-pointer list-none transition-colors hover:bg-bg-elevated focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent [&::-webkit-details-marker]:hidden`}>
            <LineText line={line} />
            <ChevronDown className="h-4 w-4 flex-none text-text-muted transition-transform group-open:rotate-180 motion-reduce:transition-none" aria-hidden />
          </summary>
          <RecordDetails record={record} checking={checking} />
        </details>
      ) : <div className={ROW}><LineText line={line} /></div>}
    </Card>
  );
}

/**
 * The best name on record: the answer's own pick or, where it has none, the
 * first other character. The answer leaves one out that has hardly played,
 * because a list row has no room to say so. This card has. An account SC2Pulse
 * hides keeps only a name from an uploaded replay.
 */
function bestName(record: AccountRecord): AccountLabel | null {
  if (!("label" in record)) return null;
  if (record.status === "ready" && record.account.kind === "hidden") return record.label?.source === "seen_name" ? record.label : null;
  if (record.label || record.status !== "ready" || !record.charactersListed || !record.characters.length) return record.label;
  return { name: record.characters[0].name, source: "character" };
}

/** The closed card's line for an answer, or for the wait before it. */
function closedLine(record: AccountRecord | null, waiting: boolean, checking: boolean): Line {
  if (!record) return waiting ? { lead: CHECKING } : NO_RECORD;
  const label = bestName(record);
  if (label) {
    const { lead, title } = accountLabelCopy(label.source);
    return { lead, name: label.name, why: title };
  }
  if (checking) return { lead: CHECKING };
  switch (record.status) {
    case "ready":
      return { lead: "No readable name", why: accountNotes(record, true)[0] };
    case "unknown_character":
    case "unavailable":
    case "unsupported":
    case "not_barcode":
      return STATUS_LINES[record.status];
    default:
      return NO_RECORD;
  }
}

/** True when the record says more than the closed line does. While it is checked and names nobody yet, it does not. */
function hasMore(record: AccountRecord | null, checking: boolean): record is ReadyAccountRecord | UnresolvedAccountRecord {
  if (!record || !("seenNames" in record)) return false;
  if (checking) return bestName(record) !== null;
  return record.status === "ready" || record.seenNames.length > 0 || record.seenNamesIncomplete;
}

function LineText({ line }: { line: Line }) {
  return (
    <span className="min-w-0 flex-1">
      <span className="block truncate text-text">
        {line.lead}{line.name ? <> <bdi className="font-semibold">{line.name}</bdi></> : null}
      </span>
      {line.why ? <span className="mt-0.5 block text-micro text-text-muted">{line.why}</span> : null}
    </span>
  );
}

function RecordDetails({ record, checking }: { record: ReadyAccountRecord | UnresolvedAccountRecord; checking: boolean }) {
  return (
    <div className="min-w-0 space-y-4 border-t border-border p-4">
      {record.status === "ready" ? <ReadyRecord record={record} checking={checking} /> : (
        <>
          <p className="text-text-muted">{checking ? CHECKING : STATUS_LINES[record.status].why}</p>
          <SeenNames names={record.seenNames} incomplete={record.seenNamesIncomplete} />
        </>
      )}
      <p className="border-t border-border pt-3 text-micro leading-relaxed text-text-muted">{FOOTNOTE}</p>
    </div>
  );
}

function ReadyRecord({ record, checking }: { record: ReadyAccountRecord; checking: boolean }) {
  // Once the extra requests are used up, what is still missing is reported as missing.
  const notes = accountNotes(record, !record.partial || !checking);
  return (
    <>
      <p className="text-text-muted">
        {"Looked up by this character's exact Battle.net handle. Checked "}
        <time dateTime={record.checkedAt}>{formatDate(new Date(record.checkedAt), { dateStyle: "medium" })}</time>.
      </p>
      {checking ? <p className="text-text-muted">{CHECKING}</p> : null}
      <div className={BLOCKS}>
        <AccountFacts record={record} notes={notes} />
        <OtherCharacters record={record} />
        <SeenNames names={record.seenNames} incomplete={record.seenNamesIncomplete} />
      </div>
    </>
  );
}

/** The plain sentences that say what is not known about the account. */
function accountNotes(record: ReadyAccountRecord, settled: boolean): string[] {
  const { kind } = record.account;
  const listed = record.charactersListed && kind !== "hidden";
  const notes: string[] = [];
  if (kind === "barcode") notes.push(ACCOUNT_NOTES.barcode);
  if (listed && (kind === "placeholder" || kind === "none")) notes.push(ACCOUNT_NOTES.unnamed);
  if (kind === "hidden") notes.push(ACCOUNT_NOTES.hidden);
  if (!record.charactersListed && kind !== "hidden" && settled) notes.push(ACCOUNT_NOTES.unlisted);
  if (listed && record.characters.length === 0 && record.unnamedCharacters === 0) notes.push(ACCOUNT_NOTES.alone);
  return notes;
}

function AccountFacts({ record, notes }: { record: ReadyAccountRecord; notes: readonly string[] }) {
  // An account SC2Pulse hides shows nothing from SC2Pulse.
  const facts = record.account.kind === "hidden" ? [] : [
    { label: "SC2Pulse pro profile", value: record.pro, help: "From SC2Pulse's community player list." },
    { label: "Current name on SC2Pulse", value: record.currentName, help: null },
    {
      label: "Battle.net account name", value: record.account.name,
      help: "The account's name without its number. It may not be a name this player uses in games.",
    },
  ].filter((fact) => fact.value !== null);
  if (facts.length === 0 && notes.length === 0) return null;
  return (
    <div className="min-w-0 space-y-3">
      {facts.length > 0 ? (
        <dl className="space-y-3">
          {facts.map((fact) => (
            <div key={fact.label} className="min-w-0 [overflow-wrap:anywhere]">
              <dt className="inline text-text-muted">{fact.label}: </dt>
              <dd className="inline font-semibold text-text"><bdi>{fact.value}</bdi></dd>
              {fact.help ? <dd className="mt-0.5 text-micro leading-relaxed text-text-muted">{fact.help}</dd> : null}
            </div>
          ))}
        </dl>
      ) : null}
      {notes.map((note) => <p key={note} className="text-text-muted">{note}</p>)}
    </div>
  );
}

function OtherCharacters({ record }: { record: ReadyAccountRecord }) {
  const { characters, unnamedCharacters } = record;
  const listed = record.charactersListed && record.account.kind !== "hidden";
  if (!listed || (characters.length === 0 && unnamedCharacters === 0)) return null;
  return (
    <div className="min-w-0">
      <h3 className="font-semibold text-text">{CHARACTERS_HEADING}</h3>
      <ul className="mt-1 divide-y divide-border">
        {characters.map((character, index) => (
          <CharacterRow key={`${index}:${character.name}`} character={character} />
        ))}
        {unnamedCharacters > 0 ? (
          <li className="py-2 text-text-muted">and {formatNumber(unnamedCharacters)} more with no readable name</li>
        ) : null}
      </ul>
    </div>
  );
}

function CharacterRow({ character }: { character: AccountCharacter }) {
  const nameId = useId();
  const { pulseId, yourGames } = character;
  const summary = [
    character.region,
    character.ratingMax === null ? null : `peak ${rating(character.ratingMax)} MMR`,
  ].filter((part) => part !== null);
  const details = [
    character.rating === null ? "not ranked this season" : `${rating(character.rating)} MMR this season`,
    character.race,
    character.games === null ? null : counted(character.games, "game", "games"),
  ].filter((part) => part !== null);
  return (
    <li className="min-w-0 py-2 [overflow-wrap:anywhere]">
      <p className="tabular-nums">
        <bdi id={nameId} className="font-semibold text-text">{character.name}</bdi>
        <span className="text-text-muted">{summary.map((part) => ` · ${part}`).join("")}</span>
      </p>
      <p className="mt-0.5 text-micro tabular-nums leading-relaxed text-text-muted">{details.join(" · ")}</p>
      {pulseId !== undefined && yourGames !== undefined ? (
        // The same dossier route the opponents list opens.
        <Link href={opponentDossierHref(pulseId)} prefetch={false} aria-describedby={nameId} className={LINK}>
          You have played this character {counted(yourGames, "time", "times")}
        </Link>
      ) : null}
    </li>
  );
}

function SeenNames({ names, incomplete }: { names: readonly SeenName[]; incomplete: boolean }) {
  if (names.length === 0) {
    return incomplete ? <p className="text-text-muted">Names from older replays may be missing.</p> : null;
  }
  return (
    <div className="min-w-0">
      <h3 className="font-semibold text-text">{SEEN_HEADING}</h3>
      <ul className="mt-1 divide-y divide-border">
        {names.map((seen, index) => (
          <li key={`${index}:${seen.name}`} className="min-w-0 py-2 tabular-nums [overflow-wrap:anywhere]">
            <bdi className="font-semibold text-text">{seen.name}</bdi>
            <span className="text-text-muted">
              {` · ${counted(seen.games, "game", "games")} · last seen `}
              <time dateTime={seen.lastSeen}>{formatDate(new Date(seen.lastSeen), { dateStyle: "medium", timeZone: "UTC" })}</time>
            </span>
          </li>
        ))}
      </ul>
      {incomplete ? <p className="mt-1 text-micro leading-relaxed text-text-muted">Older names may be missing.</p> : null}
    </div>
  );
}
