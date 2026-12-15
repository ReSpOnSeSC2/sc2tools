import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { OpponentFingerprintComparison } from "../OpponentFingerprintComparison";
import type { BarcodeRoutine } from "../OpponentIdentityCandidates.types";
import { candidate } from "./opponentIdentityFixtures";

vi.mock("@/lib/clientApi", () => ({ useApi: vi.fn() }));

const opening: BarcodeRoutine = {
  kind: "opening", steps: [{ type: "CommandCenter", slot: 4 }, { type: "SCV", slot: 0 }], cameras: [0, 3, 2],
  profiles: 2, compared: 1500, target: { games: 3, samples: 4, atSec: 0 },
  candidate: { games: 0, samples: 22, atSec: null },
};
const change: BarcodeRoutine = {
  ...opening, kind: "switch", steps: [{ type: "Reaper", slot: 7 }, { type: "Banshee", slot: 7 }],
  cameras: [], target: { games: 2, samples: 3, atSec: 659.97 }, candidate: { games: 3, samples: 5, atSec: 720.94 },
};
const shared: BarcodeRoutine = {
  ...opening, kind: "shared", steps: [{ type: "SCV", slot: 2 }, { type: "SCV", slot: 4 }],
  cameras: [3, 2], candidate: { games: 0, samples: 0, atSec: null },
};
const camera: BarcodeRoutine = {
  ...opening, kind: "camera", steps: [], cameras: [3, 0, 7],
  profiles: 0, compared: 0, candidate: { games: 1, samples: 5, atSec: null },
};

function player(rank: number, routines?: BarcodeRoutine[]) {
  const result = candidate(rank);
  result.evidence.controlGroups!.layoutHabits = {
    wholeHistory: true, targetSamples: 4, candidateSamples: 22, rows: [], routines,
  };
  return result;
}

const section = () => within(screen.getByRole("region", { name: "Barcode routines" }));
afterEach(cleanup);

describe("Replay hotkey presets", () => {
  const empty = { default: 0, custom: 0, gridLeft: 0, usDefault: 0 };
  const presetsOnly = (rank: number, target: typeof empty, other: typeof empty) =>
    candidate(rank, { evidence: { coverage: 1, hotkeyProfiles: { target, candidate: other } } });

  it("compares preset counts without claiming physical bindings or including unrecorded presets", () => {
    const first = presetsOnly(1, { ...empty, custom: 5, gridLeft: 1200 }, { ...empty, usDefault: 1 });
    render(<OpponentFingerprintComparison candidates={[first]} />);
    const table = within(screen.getByRole("table", { name: "Games by hotkey preset" }));
    expect(table.getByRole("columnheader", { name: /Barcode.*1,205 games/ })).toBeTruthy();
    expect(table.getByRole("columnheader", { name: /Candidate.*1 game/ })).toBeTruthy();
    expect(table.getByRole("row", { name: "Custom 5 0" })).toBeTruthy();
    expect(table.getByRole("row", { name: "Grid (left side) 1,200 0" })).toBeTruthy();
    expect(table.getByRole("row", { name: "US Default 0 1" })).toBeTruthy();
    expect(table.queryByText("Default")).toBeNull();
    expect(screen.getByText(/Z for Patrol, are unavailable/)).toBeTruthy();
  });

  it("distinguishes missing preset measurements on either side from a measured zero", () => {
    const defaults = { ...empty, default: 2 };
    const { rerender } = render(<OpponentFingerprintComparison
      candidates={[presetsOnly(1, empty, defaults), presetsOnly(2, defaults, empty)]} />);
    expect(screen.getByRole("row", { name: "Default No data 2" })).toBeTruthy();
    fireEvent.change(screen.getByRole("combobox", { name: "Compare barcode with" }), { target: { value: "candidate-2" } });
    expect(screen.getByRole("row", { name: "Default 2 No data" })).toBeTruthy();
    rerender(<OpponentFingerprintComparison candidates={[presetsOnly(1, empty, empty)]} />);
    expect(screen.queryByRole("region", { name: "Hotkey presets" })).toBeNull();
  });
});

describe("Barcode routines", () => {
  it("displays ranking points separately from recent similarity and routine priority", () => {
    const first = { ...player(1, [change]), routineBonus: 0.0268, routinePriority: true };
    const second = { ...player(2, [change]), routineBonus: 0.06 };
    const old = player(3, [change]);
    render(<OpponentFingerprintComparison candidates={[first, second, old]} />);
    expect(screen.getByText(/91% recent pattern match/)).toBeTruthy();
    expect(screen.getByText("Ranked first by routine")).toBeTruthy();
    expect(section().getByText("+2.7 / 100").parentElement?.textContent).toContain("Full-history bonus");
    const selector = screen.getByRole("combobox", { name: "Compare barcode with" });
    fireEvent.change(selector, { target: { value: "candidate-2" } });
    expect(section().getByText("+6.0 / 100")).toBeTruthy();
    expect(screen.queryByText("Ranked first by routine")).toBeNull();
    fireEvent.change(selector, { target: { value: "candidate-3" } });
    expect(section().queryByText(/Full-history bonus/)).toBeNull();
  });

  it("shows an explicit zero and suppresses out-of-range bonuses", () => {
    const renderBonus = (routineBonus: number) => (
      <OpponentFingerprintComparison candidates={[{ ...player(1, [change]), routineBonus }]} />
    );
    const view = render(renderBonus(0));
    expect(section().getByText("+0.0 / 100")).toBeTruthy();
    for (const bonus of [-0.1, 0.061, Number.NaN]) {
      view.rerender(renderBonus(bonus));
      expect(section().queryByText(/Full-history bonus/)).toBeNull();
    }
  });

  it("explains a routine taking priority over the overall score only for that candidate", () => {
    const first = { ...player(1, [change]), routinePriority: true, rankScore: 0.72 };
    const second = { ...player(2, [change]), rankScore: 0.8 };
    render(<OpponentFingerprintComparison candidates={[first, second]} />);
    const note = screen.getByText("Ranked first by routine").parentElement;
    expect(note?.textContent).toContain("repeated opening and two later control-group changes");
    expect(note?.textContent).toContain("higher overall score");
    expect(note?.textContent).toContain("identity remains uncertain");
    fireEvent.change(screen.getByRole("combobox", { name: "Compare barcode with" }), { target: { value: "candidate-2" } });
    expect(screen.queryByText("Ranked first by routine")).toBeNull();
  });

  it("preserves the barcode’s first routine even if only later routines match the candidate", () => {
    render(<OpponentFingerprintComparison candidates={[player(1, [opening, change, shared, camera])]} />);
    const first = section().getByRole("table", { name: /First distinct group assignments in minute one.*Group 4.*Command Center.*Group 0.*SCV/ });
    expect(section().getByText(/First distinct camera slots saved in the same game/).textContent).toContain("0 → 3 → 2");
    expect(section().getByText(/Seen in/).textContent).toContain("2 of 1,500 measured same-race profiles");
    expect(within(first).getByRole("row", { name: /Barcode.*3 of 4 games.*0:00\.0/ })).toBeTruthy();
    expect(within(first).getByRole("row", { name: /Candidate.*0 of 22 games.*Not seen/ })).toBeTruthy();
    expect(section().getByText("Candidate used 2 of 3 measured routines")).toBeTruthy();
    expect(section().queryByText("Group change")).toBeNull();
    const toggle = section().getByRole("button", { name: "Show all 4 routines" });
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const switched = section().getByRole("table", { name: /Group 7 · Reaper → Banshee/ });
    expect(within(switched).getByText("11:00.0")).toBeTruthy();
    expect(within(switched).getByText("12:00.9")).toBeTruthy();
    const same = section().getByRole("table", { name: /SCV in groups 2 \+ 4 at once.*3 → 2/ });
    expect(within(same).getByText("No data")).toBeTruthy();
    expect(within(same).queryByText("Not seen")).toBeNull();
    expect(section().getByText("No comparable same-race profiles")).toBeTruthy();
    fireEvent.click(section().getByRole("button", { name: "Show fewer routines" }));
    expect(section().getAllByRole("table")).toHaveLength(1);
  });

  it("shows a camera-only result without any group or rate rows and resets expansion on changes", () => {
    const cameraOnly = candidate(2, { evidence: { coverage: 1, controlGroups: null, routines: [camera] } });
    render(<OpponentFingerprintComparison candidates={[player(1, [opening, change]), cameraOnly]} />);
    fireEvent.click(section().getByRole("button", { name: "Show all 2 routines" }));
    const selection = screen.getByRole("combobox", { name: "Compare barcode with" });
    fireEvent.change(selection, { target: { value: "candidate-2" } });
    const saves = section().getByRole("table", { name: /First distinct camera slots saved.*Slots 3 → 0 → 7/ });
    expect(within(saves).getByRole("columnheader", { name: "Median last save" })).toBeTruthy();
    expect(within(saves).getByText("Time unknown")).toBeTruthy();
    expect(section().queryByRole("button")).toBeNull();
    expect(screen.queryByRole("region", { name: "Control-group layout" })).toBeNull();
    fireEvent.change(selection, { target: { value: "candidate/a" } });
    expect(section().getAllByRole("table")).toHaveLength(1);
    expect(section().queryByText("Time unknown")).toBeNull();
  });

  it("shows opening assignments before a mixed group change and times the switch", () => {
    const mixed: BarcodeRoutine = {
      ...change, opening: opening.steps,
      steps: [{ slot: 3, type: "Marine", types: ["Marine", "Marauder"] }, { slot: 3, type: "Marine" }],
    };
    render(<OpponentFingerprintComparison candidates={[player(1, [mixed])]} />);
    const table = section().getByRole("table", { name: /Group 4.*Command Center.*Group 0.*SCV.*Then group 3 · Marine \+ Marauder → Marine/ });
    expect(within(table).getByRole("columnheader", { name: "Median switch time" })).toBeTruthy();
    expect(within(table).getByText("12:00.9")).toBeTruthy();
  });

  it("omits unavailable routines and keeps the routine above the group layout", () => {
    const old = player(1);
    old.evidence.routines = [camera]; // Only used when the control group component is missing.
    old.evidence.controlGroups!.layoutHabits!.rows = [{ unitType: "SCV", slots: [] }];
    const { rerender } = render(<OpponentFingerprintComparison candidates={[old, player(2, [])]} />);
    expect(screen.queryByRole("region", { name: "Barcode routines" })).toBeNull();
    old.evidence.controlGroups!.layoutHabits!.routines = [opening];
    rerender(<OpponentFingerprintComparison candidates={[old]} />);
    const headings = screen.getAllByRole("heading", { level: 5 }).map(h => h.textContent);
    expect(headings).toEqual(["Barcode routines", "Control-group layout"]);
  });
});
