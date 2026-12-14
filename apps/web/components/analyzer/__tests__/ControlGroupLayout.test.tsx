import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ControlGroupLayout } from "../ControlGroupLayout";
import { OpponentFingerprintComparison } from "../OpponentFingerprintComparison";
import type { ArchivedGroupChanges, GroupLayout } from "../OpponentIdentityCandidates.types";
import { candidate, detailedCandidate } from "./opponentIdentityFixtures";

const harness = vi.hoisted(() => ({ useApi: vi.fn(), mutate: vi.fn() }));
vi.mock("@/lib/clientApi", () => ({ useApi: harness.useApi }));

const pair = { targetId: "target/a", candidateId: "candidate/a" };
const saved: GroupLayout = {
  targetSamples: 4, candidateSamples: 6,
  rows: [
    { unitType: "CommandCenter", slots: [
      { slot: 3, targetGames: 3, targetTimedGames: 2, targetFirstSec: 0, candidateGames: 0, candidateTimedGames: 0 },
      { slot: 0, targetGames: 4, targetTimedGames: 4, targetFirstSec: 3.078, candidateGames: 5, candidateTimedGames: 0 },
    ] },
    { unitType: "Banshee", slots: [
      { slot: 1, targetGames: 2, targetTimedGames: 2, targetFirstSec: 299.99,
        candidateGames: 1, candidateTimedGames: 1, candidateFirstSec: 322.73 },
    ] },
    ...["Zealot", "Marine", "Factory", "Starport"].map((unitType, i) => ({
      unitType,
      slots: [{ slot: i + 2, targetGames: 0, targetTimedGames: 0, candidateGames: 3, candidateTimedGames: 0 }],
    })),
  ],
};

const backups: ArchivedGroupChanges = {
  ...pair, status: "layout", targetSamples: 2, candidateSamples: 1, truncatedGames: 1, gaps: 1,
  changes: [
    { slot: 3, action: "set", before: [], after: ["CommandCenter"],
      targetGames: 2, targetFirstSec: 0, candidateGames: 0 },
    { slot: 1, action: "stealSet", before: ["Zealot"], after: ["Banshee"],
      targetGames: 2, targetFirstSec: 1086.11, candidateGames: 1, candidateFirstSec: 725.97 },
    { slot: 0, action: "removed", before: ["Banshee"], after: [],
      targetGames: 1, targetFirstSec: 1086.11, candidateGames: 0 },
    { slot: 2, action: "add", before: null, after: ["Marine", "Zealot"],
      targetGames: 0, candidateGames: 1, candidateFirstSec: 812.66 },
  ],
};

function respond(data?: ArchivedGroupChanges, options: { isValidating?: boolean; error?: { status: number } } = {}) {
  harness.useApi.mockImplementation((path: string | null) => path
    ? { data, mutate: harness.mutate, isValidating: false, ...options }
    : { isValidating: false });
}

const check = () => fireEvent.click(screen.getByRole("button", { name: "Check group changes" }));
const search = () => screen.getByRole("searchbox", { name: "Filter by unit or building" });
const group = () => screen.getByRole("combobox", { name: "Filter by control group" });
const assignments = () => screen.getByRole("table", { name: "Unit and building assignments by control group" });
const changes = () => screen.getByRole("table", { name: "Changes to control groups in replay backups" });

beforeEach(() => {
  vi.clearAllMocks();
  respond(backups);
});
afterEach(cleanup);

describe("ControlGroupLayout", () => {
  it("aligns full-history slots, including late and untimed assignments, and highlights shared and differing uses", () => {
    const layout: GroupLayout = {
      ...saved, wholeHistory: true, targetTimelineGames: 1, candidateTimelineGames: 3, truncatedTimelines: 1,
      rows: [
        { unitType: "CommandCenter", slots: saved.rows[0].slots.map(slot => ({ ...slot, frequency: 0.8 })) },
        { unitType: "Banshee", slots: [
          { ...saved.rows[1].slots[0], targetFirstSec: 902.2, candidateFirstSec: 888, frequency: 0.032 },
        ] },
        { unitType: "ShrikeTurret", slots: [
          { slot: 5, targetGames: 3, targetTimedGames: 0, candidateGames: 0, candidateTimedGames: 0 },
          { slot: 6, targetGames: 0, targetTimedGames: 0, candidateGames: 2, candidateTimedGames: 0 },
        ] },
      ],
    };
    render(<ControlGroupLayout {...pair} layout={layout} />);
    expect(screen.getByText(/full history combines/)).toBeTruthy();
    expect(screen.getByText("Full-game timelines").parentElement?.textContent).toContain("1 barcode game · 3 candidate games");
    expect(screen.getByText(/1 timeline reached/)).toBeTruthy();
    expect(screen.getByText(/Both used group 1 for Banshee/).textContent).toContain("3.2% of profiles");
    expect(screen.getByText(/Shrike Turret appeared in group 5/).textContent).toContain("group 6 for the candidate");
    expect(screen.getByText(/among those that assigned the same unit/)).toBeTruthy();
    const row = within(assignments()).getByRole("row", { name: /Group 1.*3.2%/ });
    const cells = within(row).getAllByRole("cell");
    expect(cells[0].textContent).toContain("15:02.2");
    expect(cells[1].textContent).toContain("14:48.0");
    const unobserved = within(assignments()).getByRole("row", { name: /Group 6/ });
    expect(within(unobserved).getByLabelText("No recorded assignment")).toBeTruthy();
    expect(within(unobserved).getByText("Time unknown")).toBeTruthy();
    fireEvent.change(group(), { target: { value: "5" } });
    expect(screen.queryByText("Shared assignment")).toBeNull();
    expect(screen.queryByText("Different groups")).toBeNull();
    expect(screen.queryByText(/Percentages show/)).toBeNull();
    expect(screen.queryByText("Banshee")).toBeNull();
    expect(harness.useApi.mock.calls.every(([path]) => path === null)).toBe(true);
  });

  it("does not invent rarity, disagreement, coverage or truncation for missing measurements", () => {
    const layout = { ...saved, wholeHistory: true, truncatedTimelines: 0, rows: [
      { unitType: "Banshee", slots: [
        { slot: 1, targetGames: 1, targetTimedGames: 0, candidateGames: 0, candidateTimedGames: 0, frequency: -1 },
        { slot: 2, targetGames: 0, targetTimedGames: 0, candidateGames: 5, candidateTimedGames: 1, frequency: Number.NaN },
      ] },
      saved.rows[0],
    ] };
    render(<ControlGroupLayout {...pair} layout={layout} />);
    expect(screen.queryByText(/Shared assignment|Different groups|Percentages show|Full-game timelines|change limit/)).toBeNull();
    expect(assignments().textContent).not.toContain("%");
    expect(screen.getByText("Banshee")).toBeTruthy();
  });

  it("keeps the check optional during browsing, filtering and expansion", () => {
    render(<ControlGroupLayout {...pair} layout={saved} />);
    expect(screen.getByText(/up to two existing replay backups per player/).textContent)
      .toContain("uploads nothing and leaves the match score unchanged");
    expect(within(assignments()).queryByText("Starport")).toBeNull();
    const expand = screen.getByRole("button", { name: /Show all 6/ });
    fireEvent.click(expand);
    expect(expand.getAttribute("aria-expanded")).toBe("true");
    expect(within(assignments()).getByText("Starport")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show fewer assignments" }));
    fireEvent.change(search(), { target: { value: "COMMAND center" } });
    fireEvent.change(group(), { target: { value: "0" } });
    expect(within(assignments()).getAllByRole("rowheader")).toHaveLength(1);
    expect(within(assignments()).getByText("Command Center")).toBeTruthy();
    expect(within(assignments()).queryByText("0:00.0")).toBeNull();
    expect(harness.useApi.mock.calls.every(([path]) => path === null)).toBe(true);
    expect(harness.mutate).not.toHaveBeenCalled();
    check();
    expect(harness.useApi).toHaveBeenLastCalledWith(
      "/v1/opponents/target%2Fa/identity-layout?candidate=candidate%2Fa",
      { revalidateOnFocus: false, revalidateOnReconnect: false, keepPreviousData: false, shouldRetryOnError: false },
      { timeoutMs: 30000 },
    );
    expect(screen.getByText("No changes match these filters.")).toBeTruthy();
  });

  it("sorts group slots by game counts and keeps absent times distinct from zero and partial timing", () => {
    render(<ControlGroupLayout candidateId={pair.candidateId} layout={saved} />);
    expect(harness.useApi).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Check group changes" })).toBeNull();
    const command = within(assignments()).getByRole("row", { name: /Command Center/ });
    const [target, other] = within(command).getAllByRole("cell");
    expect(target.textContent).toMatch(/Group 0.*0:03\.1.*Group 3.*0:00\.0/);
    expect(target.textContent).toContain("3/4 games");
    expect(within(target).getByText("2 timed")).toBeTruthy();
    expect(other.textContent).toContain("5/6 games");
    expect(within(other).getByText("Time unknown")).toBeTruthy();
    expect(within(assignments()).getByText("5:00.0")).toBeTruthy();
    expect(within(assignments()).getByText("5:22.7")).toBeTruthy();
    expect(within(assignments()).getAllByLabelText("No recorded assignment").length).toBeGreaterThan(0);
  });

  it("shows full-game changes and filters both the previous and new contents by slot", () => {
    render(<ControlGroupLayout {...pair} layout={saved} />);
    check();
    expect(screen.getByRole("region", { name: "Replay change examples" }).tabIndex).toBe(0);
    expect(screen.getByText(/4 of 4 changes/).textContent).toContain("2 barcode games · 1 candidate game");
    expect(screen.getByText(/96-change limit/).textContent).toContain("Unknown marks a gap");
    expect(within(changes()).getAllByText("18:06.1")).toHaveLength(2);
    expect(within(changes()).getByText("12:06.0")).toBeTruthy();
    expect(within(changes()).getByText("0:00.0")).toBeTruthy();
    expect(within(changes()).getByText("Empty")).toBeTruthy();
    expect(within(changes()).getByRole("rowheader", { name: /Unknown → Marine \+ Zealot/ })).toBeTruthy();
    fireEvent.change(search(), { target: { value: "bansHEE" } });
    expect(within(changes()).getAllByRole("rowheader")).toHaveLength(2);
    expect(within(changes()).getByRole("rowheader", { name: /Removed by steal/ })).toBeTruthy();
    fireEvent.change(group(), { target: { value: "1" } });
    expect(within(changes()).getAllByRole("rowheader")).toHaveLength(1);
    expect(within(changes()).getByRole("rowheader", { name: /Zealot → Banshee/ })).toBeTruthy();
    expect(screen.getByText(/1 of 4 changes/)).toBeTruthy();
    fireEvent.change(search(), { target: { value: "Zealot" } });
    expect(screen.getByText("No saved assignments match these filters.")).toBeTruthy();
    expect(within(changes()).getByText("Banshee")).toBeTruthy();
    expect(harness.mutate).not.toHaveBeenCalled();
  });

  it("can check a pair with no saved assignments and reports missing backups without inventing observations", () => {
    respond({ ...backups, targetSamples: 0, candidateSamples: 0, changes: [] });
    render(<OpponentFingerprintComparison archiveTarget={pair.targetId} candidates={[candidate()]} />);
    expect(screen.getByText(/No reliable unit assignments/)).toBeTruthy();
    check();
    expect(screen.getByText(/No usable group changes/)).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("resets filters, expansion and requests for either a new candidate or a new target", () => {
    const first = detailedCandidate(1, 224), second = detailedCandidate(2, 311);
    first.evidence.controlGroups!.layoutHabits = saved;
    second.evidence.controlGroups!.layoutHabits = saved;
    const panel = (target: string) => <OpponentFingerprintComparison archiveTarget={target} candidates={[first, second]} />;
    const view = render(panel(pair.targetId));
    fireEvent.click(screen.getByRole("button", { name: /Show all 6/ }));
    fireEvent.change(search(), { target: { value: "Command Center" } });
    fireEvent.change(group(), { target: { value: "3" } });
    check();
    expect(within(changes()).getByText("Command Center")).toBeTruthy();
    fireEvent.change(screen.getByRole("combobox", { name: "Compare barcode with" }), { target: { value: second.pulseId } });
    expect(harness.useApi.mock.lastCall?.[0]).toBeNull();
    expect((search() as HTMLInputElement).value).toBe("");
    expect((group() as HTMLSelectElement).value).toBe("");
    expect(within(assignments()).queryByText("Starport")).toBeNull();
    expect(screen.queryByRole("region", { name: "Replay change examples" })).toBeNull();
    check();
    expect(screen.getByRole("alert").textContent).toContain("Refresh the search");
    expect(screen.queryByRole("region", { name: "Replay change examples" })).toBeNull();
    view.rerender(panel("new-target"));
    expect(harness.useApi.mock.lastCall?.[0]).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: "Check group changes" })).toBeTruthy();
  });

  it.each([404, 503])("disables duplicate checks, hides cached errors and retries only on demand after %i", status => {
    respond(undefined, { isValidating: true });
    const component = () => <ControlGroupLayout {...pair} layout={saved} />;
    const view = render(component());
    check();
    const pending = screen.getByRole("button", { name: "Checking backups…" }) as HTMLButtonElement;
    expect(pending.disabled).toBe(true);
    fireEvent.click(pending);
    expect(harness.mutate).not.toHaveBeenCalled();
    respond(backups, { error: { status } });
    view.rerender(component());
    expect(screen.queryByRole("region", { name: "Replay change examples" })).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain(status === 404 ? "Refresh the search" : "Try again");
    fireEvent.click(screen.getByRole("button", { name: "Retry group changes" }));
    expect(harness.mutate).toHaveBeenCalledOnce();
    respond(backups);
    view.rerender(component());
    expect(screen.queryByRole("alert")).toBeNull();
    expect(within(changes()).getByText("Empty")).toBeTruthy();
  });
});
