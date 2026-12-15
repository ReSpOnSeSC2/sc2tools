import { useState } from "react";
import { useApi } from "@/lib/clientApi";
import { formatNumber, formatPercent } from "@/lib/i18n/format";
import { Button, Select } from "@/components/ui";
import type { ArchivedGroupChanges, GroupLayout } from "./OpponentIdentityCandidates.types";
import { useFingerprintSubject } from "./FingerprintSubject";
import { formatGroupTime as clock, formatUnitType as readable } from "./opponentFingerprintMetrics";

type Props = { layout?: GroupLayout; targetId?: string | null; candidateId: string };
type Side = "target" | "candidate";
type Assignment = GroupLayout["rows"][number];
const sideColor = { target: "text-accent-cyan", candidate: "text-editorial" };
const sides = ["target", "candidate"] as const;
const actions = {
  add: "Add", set: "Set", stealSet: "Set and steal", stealAdd: "Add and steal",
  clear: "Clear", removed: "Removed by steal",
};

function Slot({ slot, side }: { slot: number; side?: Side }) {
  return (
    <span className={`inline-flex h-6 min-w-6 items-center justify-center rounded-md border font-display font-bold tabular-nums ${side ? sideColor[side] : "text-text"}`}>
      <span className="sr-only">Group </span>{slot}
    </span>
  );
}

function Usage({ slots, side, samples, aligned }: { slots: Assignment["slots"]; side: Side; samples: number; aligned?: boolean }) {
  const uses = slots.map(row => ({
    slot: row.slot, games: row[`${side}Games`], timed: row[`${side}TimedGames`], time: row[`${side}FirstSec`],
  })).filter(row => row.games).sort((a, b) => b.games - a.games || a.slot - b.slot);
  return (
    <td className="space-y-3 py-2.5 pl-1 align-top tabular-nums">
      {!uses.length ? <span aria-label={samples ? "No recorded assignment" : "Unavailable"}>—</span> : null}
      {uses.map(row => (
        <div key={row.slot}>
          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 font-semibold">
            {aligned ? null : <Slot slot={row.slot} side={side} />}
            <span className="text-text">{clock(row.timed ? row.time : undefined)}</span>
          </div>
          <div className="mt-1 text-micro leading-snug text-text-muted">
            {formatNumber(row.games)}/<wbr />{formatNumber(samples)} {samples === 1 ? "game" : "games"}
            {row.timed < row.games && row.timed > 0 ? <span className="block">{formatNumber(row.timed)} timed</span> : null}
          </div>
        </div>
      ))}
    </td>
  );
}

function observedFrequency(value?: number) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) return null;
  if (value > 0 && value < 0.001) return "<0.1%";
  if (value < 1 && value > 0.999) return ">99.9%";
  return formatPercent(value, { maximumFractionDigits: 1 });
}

/** Absence on one side may just mean this type wasn't produced. A contrast
 * requires repeated assignments by both players with no shared group. */
function AssignmentHighlights({ rows }: { rows: Assignment[] }) {
  const { subject } = useFingerprintSubject();
  const shared = rows.flatMap(({ unitType, slots }) => slots
    .filter(s => s.targetGames && s.candidateGames && observedFrequency(s.frequency) !== null)
    .map(s => ({ unitType, ...s })))
    .sort((a, b) => Number(a.frequency) - Number(b.frequency)
      || Math.min(b.targetGames, b.candidateGames) - Math.min(a.targetGames, a.candidateGames))[0];
  const differences = rows.flatMap(({ unitType, slots }) => {
    if (slots.some(s => s.targetGames && s.candidateGames)) return [];
    const target = slots.reduce((a, b) => a.targetGames >= b.targetGames ? a : b);
    const candidate = slots.reduce((a, b) => a.candidateGames >= b.candidateGames ? a : b);
    const repeated = Math.min(target.targetGames, candidate.candidateGames);
    return repeated >= 2 ? [{ unitType, target, candidate, repeated }] : [];
  });
  const split = differences.sort((a, b) => b.repeated - a.repeated)[0];
  if (!shared && !split) return null;
  return (
    <div className="mt-3 space-y-1.5 rounded-lg bg-bg-elevated px-3 py-2 text-micro leading-relaxed text-text-muted [overflow-wrap:anywhere]">
      {shared ? <p><strong className="text-text">Shared assignment</strong>{" · "}
        Both used group {shared.slot} for {readable(shared.unitType)} ({observedFrequency(shared.frequency)} of profiles).
      </p> : null}
      {split ? <p><strong className="text-text">Different groups</strong>{" · "}
        {readable(split.unitType)} appeared in group {split.target.slot} for the {subject} and group {split.candidate.slot} for the candidate.
      </p> : null}
    </div>
  );
}

function AlignedAssignments({ row, layout }: { row: Assignment; layout: GroupLayout }) {
  return (
    <tbody className="divide-y divide-border">
      <tr><th scope="rowgroup" colSpan={3} className="bg-bg-elevated/50 px-1 py-2 text-left font-semibold">{readable(row.unitType)}</th></tr>
      {row.slots.map(slot => (
        <tr key={slot.slot}>
          <th scope="row" className="py-2.5 pr-1 align-top font-normal">
            <div className="flex flex-wrap items-center gap-1.5 text-micro tabular-nums text-text-muted">
              <Slot slot={slot.slot} />{observedFrequency(slot.frequency)}
            </div>
          </th>
          {sides.map(side => <Usage key={side} slots={[slot]} side={side} samples={layout[`${side}Samples`]} aligned />)}
        </tr>
      ))}
    </tbody>
  );
}

function TimelineCoverage({ layout }: { layout: GroupLayout }) {
  const { subject } = useFingerprintSubject();
  const { targetTimelineGames, candidateTimelineGames, truncatedTimelines } = layout;
  if (targetTimelineGames == null || candidateTimelineGames == null) return null;
  return (
    <p className="mt-1 text-micro leading-relaxed text-text-muted tabular-nums">
      <strong className="text-text">Full-game timelines</strong>{" · "}
      {formatNumber(targetTimelineGames)} {subject} {targetTimelineGames === 1 ? "game" : "games"} ·{" "}
      {formatNumber(candidateTimelineGames)} candidate {candidateTimelineGames === 1 ? "game" : "games"}
      {truncatedTimelines && truncatedTimelines > 0 ? <span className="block text-warning">
        {formatNumber(truncatedTimelines)} {truncatedTimelines === 1 ? "timeline reached" : "timelines reached"} the change limit. Later assignments may be missing.
      </span> : null}
    </p>
  );
}

function Columns({ title }: { title: string }) {
  const { label } = useFingerprintSubject();
  return (
    <thead className="border-b border-border text-micro">
      <tr>
        <th scope="col" className="w-[31%] py-2 text-text-muted">{title}</th>
        <th scope="col" className="py-2 pl-1 text-accent-cyan">{label}</th>
        <th scope="col" className="w-[36%] py-2 pl-1 text-editorial">Candidate</th>
      </tr>
    </thead>
  );
}

function Changes({ data, matches }: { data: ArchivedGroupChanges; matches: (unit: string, slot: number) => boolean }) {
  const { subject } = useFingerprintSubject();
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
        {data.targetSamples} {subject} {data.targetSamples === 1 ? "game" : "games"} ·{" "}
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
                    <td key={side} className="py-2 pl-1 align-top tabular-nums">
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
  const { aliases, revision } = useFingerprintSubject();
  const candidate = `candidate=${encodeURIComponent(candidateId)}`;
  const path = requested
    ? `/v1/opponents/${encodeURIComponent(targetId)}/identity-layout?${aliases ? `aliases=1&${candidate}#${revision}` : candidate}` : null;
  const { data, error, isValidating, isPreviousData, mutate } = useApi<ArchivedGroupChanges>(path, {
    revalidateOnFocus: false, revalidateOnReconnect: false, keepPreviousData: false, shouldRetryOnError: false,
  }, { timeoutMs: 30000 });
  const current = requested && !error && !isPreviousData && !isValidating && data?.status === "layout"
    && (data.mode === "aliases") === aliases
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
  const visible = all ? rows : rows.slice(0, 5);
  const frequency = rows.some(row => row.slots.some(slot => observedFrequency(slot.frequency) !== null));
  return (
    <section aria-label="Control-group layout" className="mt-4 min-w-0 border-y border-border py-4">
      <h5 className="text-caption font-semibold text-text">Control-group layout</h5>
      {layout?.wholeHistory ? <>
        <p className="mt-1 text-micro leading-relaxed text-text-muted">
          The full history combines assignments from the first 10 minutes with full-game
          replay timelines where available. Times show the median first recorded assignment.
          Counts include untimed assignments. A dash means no assignment was observed.
        </p>
        <TimelineCoverage layout={layout} />
      </> : <p className="mt-1 text-micro leading-relaxed text-text-muted">
        Each number is a control group. Times show the median first recorded assignment
        in the first 10 minutes. Game counts include assignments without a time.
      </p>}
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
        {layout.wholeHistory ? <>
          <AssignmentHighlights rows={rows} />
          {frequency ? <p className="mt-2 text-micro leading-relaxed text-text-muted">
            Percentages show how many same-race profiles used that group among those that assigned the same unit or building.
          </p> : null}
        </> : null}
        <table className="mt-2 w-full table-fixed text-left text-caption [overflow-wrap:anywhere]">
          <caption className="sr-only">Unit and building assignments by control group</caption>
          <Columns title={layout.wholeHistory ? "Group" : "Unit or building"} />
          {layout.wholeHistory ? visible.map(row => (
            <AlignedAssignments key={row.unitType} row={row} layout={layout} />
          )) : <tbody className="divide-y divide-border">
            {visible.map(row => (
              <tr key={row.unitType}>
                <th scope="row" className="py-3 pr-1 align-top font-medium">{readable(row.unitType)}</th>
                {sides.map(side => <Usage key={side} slots={row.slots} side={side} samples={layout[`${side}Samples`]} />)}
              </tr>
            ))}
          </tbody>}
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
