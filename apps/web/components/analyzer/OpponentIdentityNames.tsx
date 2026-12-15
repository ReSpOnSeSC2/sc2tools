import { History, Link2, UserRound } from "lucide-react";
import { formatDate, formatNumber } from "@/lib/i18n/format";
import { displayName, nameKey, observed } from "./opponentIdentityNameRecords";
import type {
  IdentityCandidate, IdentityMatchTarget, IdentityNameMatch, IdentityNameRecord,
} from "./OpponentIdentityCandidates.types";
import styles from "./OpponentIdentityCandidates.module.css";

const sources = {
  character: "This character",
  account: "Same Battle.net account",
  player: "Linked player profile",
} as const;
const previewCount = 4;
const disclosure = "min-h-11 cursor-pointer rounded-lg py-3 text-micro font-semibold text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent";

function matchKey({ name, source }: IdentityNameMatch) {
  return `${source}:${nameKey(name)}`;
}

function candidateMatches({ nameMatches }: IdentityCandidate) {
  const matches = new Map<string, IdentityNameMatch>();
  if (Array.isArray(nameMatches)) {
    for (const match of nameMatches) {
      const name = displayName(match?.name);
      if (name && Object.hasOwn(sources, match.source)) matches.set(matchKey(match), { name, source: match.source });
    }
  }
  return [...matches.values()];
}

/** These annotations come from the server after scoring. Numeric ranks
 * reference only the candidates shown in this comparison. */
function matchingRanks(candidates: IdentityCandidate[]) {
  const ranks = new Map<string, Set<number>>();
  for (const candidate of candidates.slice(0, 5)) {
    if (!Number.isSafeInteger(candidate.rank) || candidate.rank < 1 || candidate.rank > 5) continue;
    for (const match of candidateMatches(candidate)) {
      const key = matchKey(match);
      const group = ranks.get(key) ?? new Set<number>();
      ranks.set(key, group.add(candidate.rank));
    }
  }
  return ranks;
}

type Observation = IdentityNameMatch & {
  first: Date | null;
  last: Date | null;
  games: number;
  ranks: number[];
};

function historyRows(rows: IdentityNameRecord[] | undefined, ranks: ReturnType<typeof matchingRanks>, linked = false) {
  const result: Observation[] = [];
  if (!Array.isArray(rows)) return result;
  for (const row of rows) {
    const name = displayName(row?.name);
    if (!name || !Number.isSafeInteger(row.games) || row.games < 1) continue;
    const linkedSource = "source" in row && (row.source === "account" || row.source === "player") ? row.source : null;
    const source = linked ? linkedSource : "character";
    if (!source) continue;
    const key = matchKey({ name, source });
    result.push({
      name, source, games: row.games, ranks: [...(ranks.get(key) ?? [])].sort(),
      first: observed(row.firstSeen), last: observed(row.lastSeen),
    });
  }
  const byDate = (row: Observation) => (row.last ?? row.first)?.getTime() ?? -Infinity;
  return result.sort((a, b) => byDate(b) - byDate(a));
}

function DateObserved({ date }: { date: Date }) {
  return <time dateTime={date.toISOString()}>{formatDate(date, { dateStyle: "medium", timeZone: "UTC" })}</time>;
}

function ObservationDates({ first, last }: Observation) {
  if (first && last && first.toISOString().slice(0, 10) === last.toISOString().slice(0, 10)) {
    return <span>Seen <DateObserved date={last} /></span>;
  }
  if ((!first && !last) || (first && last && first > last)) return <span>Dates unavailable</span>;
  return (
    <>
      {first ? <span>First seen <DateObserved date={first} /></span> : null}
      {last ? <span>Last seen <DateObserved date={last} /></span> : null}
    </>
  );
}

function NameRows({ rows }: { rows: Observation[] }) {
  return (
    <ol className="divide-y divide-border">
      {rows.map((row, i) => (
        <li key={`${matchKey(row)}-${i}`} className="min-w-0 py-2 [overflow-wrap:anywhere]">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="min-w-0">
              <bdi className={row.ranks.length ? "font-bold text-accent-cyan" : "font-semibold text-text"}>{row.name}</bdi>{" "}
              <span className="text-micro text-text-muted">({formatNumber(row.games)} {row.games === 1 ? "game" : "games"})</span>
            </span>
            {row.ranks.length ? (
              <span className="rounded-md bg-accent-cyan/10 px-2 py-1 text-micro font-semibold text-accent-cyan">
                Name matches {row.ranks.map(rank => `#${rank}`).join(", ")}
              </span>
            ) : null}
          </div>
          {row.source !== "character" ? <p className="mt-0.5 text-micro text-text-muted">{sources[row.source]}</p> : null}
          <div className="mt-0.5 flex flex-wrap gap-x-3 text-micro tabular-nums leading-relaxed text-text-muted">
            <ObservationDates {...row} />
          </div>
        </li>
      ))}
    </ol>
  );
}

function NameTimeline({ rows, linked = false }: { rows: Observation[]; linked?: boolean }) {
  if (!rows.length) return null;
  const title = linked ? "Names on linked characters" : "Also seen on this character";
  const Icon = linked ? Link2 : UserRound;
  const extra = rows.slice(previewCount);
  const ranks = [...new Set(extra.flatMap(row => row.ranks))].sort();
  return (
    <section aria-label={title} className="min-w-0">
      <h5 className="flex items-center gap-2 font-semibold text-text">
        <Icon aria-hidden className="h-4 w-4 shrink-0 text-text-muted" />
        {title}
      </h5>
      <NameRows rows={rows.slice(0, previewCount)} />
      {extra.length ? (
        <details className="border-t border-border">
          <summary className={disclosure}>
            {formatNumber(extra.length)} more {linked ? "linked" : "character"} {extra.length === 1 ? "name" : "names"}
            {ranks.length ? ` · matches ${ranks.map(rank => `#${rank}`).join(", ")}` : ""}
          </summary>
          <NameRows rows={extra} />
        </details>
      ) : null}
    </section>
  );
}

export function IdentityNameHistory({ target, candidates }: { target: IdentityMatchTarget; candidates: IdentityCandidate[] }) {
  const ranks = matchingRanks(candidates);
  const exact = historyRows(target.otherNames, ranks);
  const linked = historyRows(target.associatedNames, ranks, true);
  if (!exact.length && !linked.length && !target.nameHistoryIncomplete) return null;
  return (
    <section aria-label="Replay name history" className="min-w-0 rounded-xl border border-line bg-bg-elevated/25 p-3 text-caption">
      <header className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <h4 className="flex items-center gap-2 font-display text-body font-bold text-text">
          <History aria-hidden className="h-4 w-4 shrink-0 text-accent-cyan" />Replay name history
        </h4>
        {exact.length || linked.length ? <span className="text-micro text-text-muted">Most recently seen first · UTC</span> : null}
      </header>
      {target.nameHistoryIncomplete ? (
        <p className="mt-2 text-micro leading-relaxed text-warning" role="status">
          Some name records couldn’t be checked. The history may be incomplete.
        </p>
      ) : null}
      {exact.length || linked.length ? (
        <>
          <div className={`${styles.nameColumns} mt-3 grid gap-x-5 gap-y-3 border-t border-border pt-3`}>
            <NameTimeline rows={exact} />
            <NameTimeline rows={linked} linked />
          </div>
          <p className="border-t border-border pt-2 text-micro leading-relaxed text-text-muted">
            {ranks.size ? "Numbers refer to gameplay ranks below. " : ""}
            Players can share a name. Names add no points to the gameplay ranking and cannot confirm who played.
          </p>
        </>
      ) : null}
    </section>
  );
}

export function CandidateNames({ candidate }: { candidate: IdentityCandidate }) {
  const matches = candidateMatches(candidate);
  const seen = new Set(matches.map(match => nameKey(match.name)));
  seen.add(nameKey(displayName(candidate.name)));
  const others = Array.isArray(candidate.associatedNames) ? candidate.associatedNames.map(displayName).filter(name => {
    if (!name || seen.has(nameKey(name))) return false;
    seen.add(nameKey(name));
    return true;
  }) : [];
  if (!matches.length && !others.length) return null;
  const highlights = matches.map(match => (
    <p key={matchKey(match)} className="rounded-md bg-accent-cyan/10 px-2 py-1 text-accent-cyan">
      Name match · <bdi className="font-bold">{match.name}</bdi>
      <span className="block text-text-muted">{sources[match.source]}</span>
    </p>
  ));
  const tags = others.map(name => <bdi key={name} className="rounded-md border border-line px-1.5 py-0.5">{name}</bdi>);
  const extraMatches = highlights.length - previewCount;
  const extraNames = tags.length - previewCount;
  return (
    <div className="mt-2 w-full min-w-0 space-y-1.5 text-micro leading-relaxed [overflow-wrap:anywhere]">
      {highlights.slice(0, previewCount)}
      {extraMatches > 0 ? (
        <details className="space-y-1.5">
          <summary className={disclosure}>{formatNumber(extraMatches)} more name {extraMatches === 1 ? "match" : "matches"}</summary>
          {highlights.slice(previewCount)}
        </details>
      ) : null}
      {others.length ? (
        <div className="text-text-muted">
          <p className="font-semibold">Other names on this profile</p>
          <div className="mt-1 flex flex-wrap gap-1">{tags.slice(0, previewCount)}</div>
          {extraNames > 0 ? (
            <details>
              <summary className={disclosure}>{formatNumber(extraNames)} more profile {extraNames === 1 ? "name" : "names"}</summary>
              <div className="flex flex-wrap gap-1">{tags.slice(previewCount)}</div>
            </details>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
