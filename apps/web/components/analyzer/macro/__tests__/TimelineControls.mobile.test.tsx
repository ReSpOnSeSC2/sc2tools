import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { TimelineSummary } from "../TimelineControls";
import { TIMELINE_METRICS } from "../timelineMetrics";
import type { SeriesPoint } from "../activeArmyLayout";

afterEach(cleanup);

const my: SeriesPoint = { t: 300, army: 8025, workers: 65, supply: 120, supplyCap: 130, income: 2410, bank: 1525, apm: 180, armySource: "stats", units: {}, unitsSource: "timeline" };
const opp: SeriesPoint = { ...my, army: 7000, supply: 110, workers: 70 };
const props = { metrics: TIMELINE_METRICS, time: 300, locked: true, my, opp, myName: "You", oppName: "Opponent" };

describe("compact timeline readout", () => {
  it("keeps all six metrics in three columns with complete values for both players", () => {
    render(<TimelineSummary {...props} compact />);
    const table = screen.getByRole("table", { name: /for both players at 5:00/ });
    expect(within(table).getAllByRole("columnheader")).toHaveLength(3);
    expect(within(table).getAllByRole("row")).toHaveLength(7);
    const supply = within(table).getByRole("row", { name: /Supply 120\/130.*110\/130/ });
    expect(within(supply).getAllByRole("cell")).toHaveLength(2);
    const army = within(table).getByRole("row", { name: /Army 8,025.*7,000/ });
    expect(within(army).getAllByText("(ahead)")).toHaveLength(1);
    expect(within(table).getByRole("columnheader", { name: "You" })).toBeTruthy();
    expect(within(table).getByRole("columnheader", { name: "Opponent" })).toBeTruthy();
  });

  it("retains the wide comparison and single-metric views outside the compact multi-metric case", () => {
    const view = render(<TimelineSummary {...props} />);
    expect(screen.getAllByRole("columnheader")).toHaveLength(7);
    view.rerender(<TimelineSummary {...props} metrics={[TIMELINE_METRICS[0]]} compact />);
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getByText("8,025")).toBeTruthy();
    expect(screen.getByText("7,000")).toBeTruthy();
  });
});
