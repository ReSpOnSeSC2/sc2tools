import { useState } from "react";
import { useApi } from "@/lib/clientApi";
import { Button, Select } from "@/components/ui";
import type { ArchivedGroupChanges, GroupLayout } from "./OpponentIdentityCandidates.types";

type Props = { layout?: GroupLayout; targetId?: string | null; candidateId: string };
type Side = "target" | "candidate";
const sideColor = { target: "text-accent-cyan", candidate: "text-editorial" };
const sides = ["target", "candidate"] as const;
const actions = {
  add: "Add", set: "Set", stealSet: "Set and steal", stealAdd: "Add and steal",
  clear: "Clear", removed: "Removed by steal",
};

function readable(name: string) {
  return name.replace(/([a-z])([A-Z])/g, "$1 $2");
}

function clock(seconds?: number) {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return "Time unknown";
  const ticks = Math.round(seconds * 10);
  return Math.floor(ticks / 600) + ":" + ((ticks % 600) / 10).toFixed(1).padStart(4, "0");
}

function Slot({ slot, side }: { slot: number; side?: Side }) {
  return (
    <span className={`inline-flex h-6 min-w-6 items-center justify-center rounded-md border font-display font-bold tabular-nums ${side ? sideColor[side] : "text-text"}`}>
      <span className="sr-only">Group </span>{slot}
    </span>
  );
}

function Usage({ slots, side, samples }: { slots: GroupLayout["rows"][number]["slots"]; side: Side; samples: number }) {
  const uses = slots.map(row => ({
    slot: row.slot, games: row[`${side}Games`], timed: row[`${side}TimedGames`], time: row[`${side}FirstSec`],
  })).filter(row => row.games).sort((a, b) => b.games - a.games || a.slot - b.slot);
  return (
    <td className="space-y-3 py-2.5 pl-2 align-top tabular-nums">
      {!uses.length ? <span aria-label={samples ? "No recorded assignment" : "Unavailable"}>—</span> : null}
      {uses.map(row => (
        <div key={row.slot}>
          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 font-semibold">
            <Slot slot={row.slot} side={side} />
            <span className="text-text">{clock(row.timed ? row.time : undefined)}</span>
          </div>
          <div className="mt-1 text-micro leading-snug text-text-muted">
            {row.games}/<wbr />{samples} {samples === 1 ? "game" : "games"}
            {row.timed < row.games && row.timed > 0 ? <span className="block">{row.timed} timed</span> : null}
          </div>
        </div>
      ))}
    </td>
  );
}

function Columns({ title }: { title: string }) {
  return (
    <thead className="border-b border-border text-micro">
      <tr>
        <th scope="col" className="w-[34%] py-2 text-text-muted">{title}</th>
        <th scope="col" className="py-2 pl-2 text-accent-cyan">Barcode</th>
        <th scope="col" className="py-2 pl-2 text-editorial">Candidate</th>
      </tr>
    </thead>
  );
}

function Changes({ data, matches }: { data: ArchivedGroupChanges; matches: (unit: string, slot: number) => boolean }) {
  const rows = data.changes.filter(row =>
    [...(row.before || []), ...row.after, ""].some(unit => matches(unit, row.slot)));
  if (!data.targetSamples && !data.candidateSamples) {
    return <p role="status">No usable group changes were found in the available backups for this pair.</p>;
  }
  return (
    <div className="space-y-2">
      <p>Times show the median first occurrence of each change. A group can hold several unit types.
        {data.truncatedGames ? " Some replays reached the 96-change limit." : ""}
        {data.gaps ? " Unknown marks a gap in the recorded group contents." : ""}</p>
      <p className="font-semibold text-text" role="status">
        {rows.length} of {data.changes.length} {data.changes.length === 1 ? "change" : "changes"} ·{" "}
        {data.targetSamples} barcode {data.targetSamples === 1 ? "game" : "games"} ·{" "}
        {data.candidateSamples} candidate {data.candidateSamples === 1 ? "game" : "games"}
      </p>
      {rows.length ? (
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- allow keyboard scrolling in long comparisons.
        <div tabIndex={0} role="region" aria-label="Replay change examples"
          className="max-h-[26rem] overflow-y-auto rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
          <table className="w-full table-fixed text-left text-caption [overflow-wrap:anywhere]">
            <caption className="sr-only">Changes to control groups in replay backups</caption>
            <Columns title="Group change" />
            <tbody className="divide-y divide-border">
              {rows.map((row, i) => (
                <tr key={i}>
                  <th scope="row" className="py-2 text-left align-top text-micro font-medium leading-relaxed">
                    <div className="mb-1 flex flex-wrap items-center gap-1"><Slot slot={row.slot} /> {actions[row.action]}</div>
                    {row.before === null ? "Unknown → " : row.before.length ? row.before.map(readable).join(" + ") + " → " : ""}
                    <strong className="text-text">{row.after.map(readable).join(" + ") || "Empty"}</strong>
                  </th>
                  {sides.map(side => (
                    <td key={side} className="py-2 pl-2 align-top tabular-nums">
                      {row[`${side}Games`] ? <>
                        <strong className={sideColor[side]}>{clock(row[`${side}FirstSec`])}</strong>
                        <span className="mt-1 block text-micro">
                          {row[`${side}Games`]}/{data[`${side}Samples`]} {data[`${side}Samples`] === 1 ? "game" : "games"}
                        </span>
                      </> : "—"}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <p>{data.changes.length ? "No changes match these filters." : "No confirmed changes in these backups."}</p>}
    </div>
  );
}

function BackupChanges({ targetId, candidateId, matches }: {
  targetId: string; candidateId: string; matches: (unit: string, slot: number) => boolean;
}) {
  const [requested, setRequested] = useState(false);
  const path = requested
    ? `/v1/opponents/${encodeURIComponent(targetId)}/identity-layout?candidate=${encodeURIComponent(candidateId)}` : null;
  const { data, error, isValidating, mutate } = useApi<ArchivedGroupChanges>(path, {
    revalidateOnFocus: false, revalidateOnReconnect: false, keepPreviousData: false, shouldRetryOnError: false,
  }, { timeoutMs: 30000 });
  const current = requested && !error && data?.status === "layout"
    && data.targetId === targetId && data.candidateId === candidateId ? data : undefined;
  const checking = requested && isValidating;
  return (
    <div className="mt-3 space-y-2 border-t border-border pt-3 text-micro leading-relaxed text-text-muted">
      <h6 className="text-caption font-semibold text-text">Group changes during play</h6>
      <p>This optional check uses up to two existing replay backups per player to show examples
        across the full game. It uploads nothing and leaves the match score unchanged.</p>
      {current ? <Changes data={current} matches={matches} /> : <>
        {requested && !checking && (data || error) ? <p role="alert">{error?.status === 404 || !error
          ? "This comparison is no longer available. Refresh the search."
          : "Couldn’t check the backups. Try again in a minute."}</p> : null}
        <Button size="sm" variant="secondary" className="min-h-11" disabled={checking}
          onClick={() => requested ? void mutate() : setRequested(true)}>
          {checking ? "Checking backups…" : requested ? "Retry group changes" : "Check group changes"}
        </Button>
      </>}
    </div>
  );
}

/** A new pair always starts with empty filters and the backup check turned off. */
export function ControlGroupLayout(props: Props) {
  return <PairLayout key={JSON.stringify([props.targetId, props.candidateId])} {...props} />;
}

function PairLayout({ layout, targetId, candidateId }: Props) {
  const [search, setSearch] = useState("");
  const [group, setGroup] = useState("");
  const [all, setAll] = useState(false);
  const query = search.toLowerCase().replace(/\s/g, "");
  const matches = (unit: string, slot: number) =>
    (!group || String(slot) === group) && unit.toLowerCase().replace(/\s/g, "").includes(query);
  const rows = (layout?.rows || []).map(row => ({
    ...row, slots: row.slots.filter(s => matches(row.unitType, s.slot)),
  })).filter(row => row.slots.length);
  return (
    <section aria-label="Control-group layout" className="mt-4 min-w-0 border-y border-border py-4">
      <h5 className="text-caption font-semibold text-text">Control-group layout</h5>
      <p className="mt-1 text-micro leading-relaxed text-text-muted">
        Each number is a control group. Times show the median first recorded assignment
        in the first 10 minutes. Game counts include assignments without a time.
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <input type="search" aria-label="Filter by unit or building" placeholder="Find a unit or building"
          className="min-h-11 min-w-0 flex-[2_1_10rem] rounded-lg border border-border-strong bg-bg-surface px-3 text-caption text-text placeholder:text-text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          value={search} onChange={e => setSearch(e.target.value)} />
        <div className="min-w-0 flex-[1_1_8rem]">
          <Select aria-label="Filter by control group" value={group} className="min-h-11"
            onChange={e => setGroup(e.target.value)}>
            <option value="">All groups</option>
            {Array.from({ length: 10 }, (_, slot) => <option key={slot} value={slot}>Group {slot}</option>)}
          </Select>
        </div>
      </div>
      {layout && rows.length ? <>
        <table className="mt-2 w-full table-fixed text-left text-caption [overflow-wrap:anywhere]">
          <caption className="sr-only">Unit and building assignments by control group</caption>
          <Columns title="Unit or building" />
          <tbody className="divide-y divide-border">
            {(all ? rows : rows.slice(0, 5)).map(row => (
              <tr key={row.unitType}>
                <th scope="row" className="py-3 pr-1 align-top font-medium">{readable(row.unitType)}</th>
                {sides.map(side => <Usage key={side} slots={row.slots} side={side} samples={layout[`${side}Samples`]} />)}
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length > 5 ? (
          <Button size="sm" variant="ghost" className="min-h-11" aria-expanded={all} onClick={() => setAll(!all)}>
            {all ? "Show fewer assignments" : `Show all ${rows.length} unit and building types`}
          </Button>
        ) : null}
      </> : (
        <p role="status" className="mt-3 text-micro text-text-muted">
          {layout?.rows.length ? "No saved assignments match these filters." : "No reliable unit assignments in the saved analysis."}
        </p>
      )}
      {targetId ? <BackupChanges targetId={targetId} candidateId={candidateId} matches={matches} /> : null}
    </section>
  );
}
