import type {
  IdentityCandidate, IdentityMatchTarget, IdentityNameRecord, IdentityNameSource,
} from "@/components/analyzer/OpponentIdentityCandidates.types";
import { formatDate, formatNumber } from "@/lib/i18n/format";
import { displayName, nameKey, observed } from "@/components/analyzer/opponentIdentityNameRecords";

const sources = { character: "This character", account: "Same Battle.net account", player: "Linked player profile" };
const disclosure = "min-h-11 cursor-pointer rounded py-3 font-semibold text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent";
type Observation = IdentityNameRecord & { source: IdentityNameSource; shared: boolean };

/** Only an independently eligible gameplay lead can contribute an overlap or additional names. */
export function liveNameHistory(target: IdentityMatchTarget, lead?: IdentityCandidate) {
  const records: Observation[] = [];
  const matched = new Set<string>();
  const matches = Array.isArray(lead?.nameMatches) ? lead.nameMatches : [];
  for (const match of matches) {
    const name = displayName(match?.name);
    if (name) matched.add(`${match.source}:${nameKey(name)}`);
  }
  const seen = new Set([nameKey(displayName(lead?.name))]);
  function add(row: IdentityNameRecord, source: IdentityNameSource) {
    const name = displayName(row?.name);
    if (!name || !Number.isSafeInteger(row.games) || row.games < 0) return;
    const shared = matched.has(`${source}:${nameKey(name)}`);
    if (shared) seen.add(nameKey(name));
    records.push({ ...row, name, source, shared });
  }
  if (Array.isArray(target.otherNames)) {
    for (const row of target.otherNames) add(row, "character");
  }
  if (Array.isArray(target.associatedNames)) {
    for (const row of target.associatedNames) {
      if (row?.source === "account" || row?.source === "player") add(row, row.source);
    }
  }
  const additional: string[] = [];
  if (Array.isArray(lead?.associatedNames)) {
    for (const value of lead.associatedNames) {
      const name = displayName(value);
      if (!name || seen.has(nameKey(name))) continue;
      seen.add(nameKey(name));
      additional.push(name);
    }
  }
  const incomplete = target.nameHistoryIncomplete === true;
  return records.length || additional.length || incomplete ? { records, additional, incomplete } : null;
}

function observedDates({ firstSeen, lastSeen }: IdentityNameRecord) {
  const first = observed(firstSeen), last = observed(lastSeen);
  const date = (value: Date) => formatDate(value, { dateStyle: "medium", timeZone: "UTC" });
  if (first && last && first <= last) {
    return date(first) === date(last) ? date(first) : `${date(first)} – ${date(last)}`;
  }
  if (first && !last) return `First seen ${date(first)}`;
  if (last && !first) return `Last seen ${date(last)}`;
  return "Dates unavailable";
}

function Names({ rows }: { rows: Observation[] }) {
  return <ul className="space-y-1">
    {rows.map((row, index) => (
      <li key={`${row.source}-${row.name}-${index}`} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <span>{sources[row.source]}</span>
        <strong className="min-w-0 text-caption text-text"><bdi>{row.name}</bdi></strong>
        {row.shared ? <strong className="rounded bg-accent-cyan/10 px-1 text-accent-cyan">Name matches gameplay lead</strong> : null}
        <span className="tabular-nums">
          {observedDates(row)} · {formatNumber(row.games)} {row.games === 1 ? "game" : "games"}
        </span>
      </li>
    ))}
  </ul>;
}

export function LiveNameHistory({ history, compact, tentative }: {
  history: NonNullable<ReturnType<typeof liveNameHistory>>; compact: boolean; tentative: boolean;
}) {
  const { records, additional, incomplete } = history;
  const limit = compact ? 1 : 3;
  const extra = records.slice(limit);
  const tags = additional.map(name => <bdi key={name} className="rounded border border-line px-1.5 py-0.5">{name}</bdi>);
  return (
    <section aria-label="Replay name history"
      className="w-full min-w-0 space-y-1 border-t border-border py-2 text-micro text-text-muted [overflow-wrap:anywhere]">
      <h3 className="font-semibold text-text">Replay name history</h3>
      {tentative ? <p className="text-warning">Tentative SC2Pulse lookup. The live opponent may be a different character.</p> : null}
      {records.length ? <Names rows={records.slice(0, limit)} /> : null}
      {extra.length ? <details>
        <summary className={disclosure}>
          {formatNumber(extra.length)} more {extra.length === 1 ? "name" : "names"}
          {extra.some(row => row.shared) ? " · Includes a name matching the gameplay lead" : ""}
        </summary>
        <Names rows={extra} />
      </details> : null}
      {tags.length ? <div className="flex flex-wrap items-center gap-1">
        <strong className="text-text">Other names for the possible match</strong>
        {tags.slice(0, limit)}
        {tags.length > limit ? <details className="w-full">
          <summary className={disclosure}>
            {formatNumber(tags.length - limit)} more {tags.length - limit === 1 ? "profile name" : "profile names"}
          </summary>
          <div className="flex flex-wrap gap-1">{tags.slice(limit)}</div>
        </details> : null}
      </div> : null}
      {incomplete ? <p className="text-warning">Replay name history may be incomplete.</p> : null}
      {records.length ? <p>Dates show replay observations in UTC. Names add no points to gameplay ranking and cannot confirm identity.</p> : null}
    </section>
  );
}
