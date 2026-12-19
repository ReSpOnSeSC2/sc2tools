import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { MacroPenaltyBars } from "../MacroPenaltyBars";

afterEach(cleanup);

it("leaves zero penalties empty and scales the others to the largest loss", () => {
  const zero = { label: "Supply blocks", value: 0, tone: "success" } as const;
  const view = render(<MacroPenaltyBars rows={[zero]} />);
  const widths = () => screen.getAllByRole("listitem").map((row) =>
    row.querySelector<HTMLElement>('[aria-hidden="true"]')!.style.width,
  );
  expect(widths()).toEqual(["0%"]);
  view.rerender(<MacroPenaltyBars rows={[
    zero,
    { label: "Chrono", value: 2, tone: "danger" },
    { label: "Mineral float", value: 8, tone: "danger" },
  ]} />);
  expect(widths()).toEqual(["0%", "25%", "100%"]);
});
