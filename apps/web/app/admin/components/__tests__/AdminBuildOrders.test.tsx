import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import * as buildRow from "@/components/analyzer/charts/BuildOrderRow";
import { AdminBuildOrders } from "../AdminBuildOrders";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const data = {
  my_build: "Terran - Standard play",
  opp_strategy: "Hatch first",
  events: [
    { time: 392, name: "SiegeTank", display: "Siege Tank", supply: 84 },
    { time: 10, name: "SCV", supply: 12 },
  ],
  opp_events: [
    { time: 47, name: "Hatchery", supply: 16, supplyApprox: true },
    { time: 73, name: "SpawningPool", display: "SpawningPool" },
    { time: 73, name: "Drone" },
  ],
  early_events: [{ time: 2, name: "WrongEarlyStep" }],
};
const props = { data, myName: "Alpha", oppName: "Rival", myRace: "T", oppRace: "Z", compact: false };

it("keeps both classifications, chronological steps, workers and supply with their own players", () => {
  render(<AdminBuildOrders {...props} />);
  const mine = within(screen.getByRole("region", { name: "Alpha build order" }));
  const theirs = within(screen.getByRole("region", { name: "Rival build order" }));
  expect(mine.getByText("Terran")).toBeTruthy();
  expect(mine.getByText(data.my_build)).toBeTruthy();
  expect(mine.getByText("2 steps")).toBeTruthy();
  expect(mine.getAllByRole("listitem").map(step => step.textContent)).toEqual([
    expect.stringContaining("SCV"), expect.stringContaining("Siege Tank"),
  ]);
  expect(mine.getByText("84")).toBeTruthy();
  expect(theirs.getByText("Zerg")).toBeTruthy();
  expect(theirs.getByText(data.opp_strategy)).toBeTruthy();
  expect(theirs.getByText("3 steps")).toBeTruthy();
  expect(theirs.getByText("≈16")).toBeTruthy();
  expect(theirs.getByText("Spawning Pool")).toBeTruthy();
  expect(theirs.getByText("Drone")).toBeTruthy();
  expect(screen.queryByText("WrongEarlyStep")).toBeNull();
  expect(screen.queryByRole("button")).toBeNull();
});

it("switches the entire compact build with the keyboard, including the classification and step count", () => {
  render(<AdminBuildOrders {...props} compact />);
  fireEvent.keyDown(screen.getByRole("radio", { name: "Alpha", checked: true }), { key: "ArrowRight" });
  expect(screen.getByRole("radio", { name: "Rival", checked: true })).toBeTruthy();
  expect(screen.getByText(data.opp_strategy)).toBeTruthy();
  expect(screen.getByText("3 steps")).toBeTruthy();
  expect(screen.getByText("Spawning Pool")).toBeTruthy();
  expect(screen.queryByText(data.my_build)).toBeNull();
  expect(screen.queryByText("Siege Tank")).toBeNull();
});

it("opens an opponent-only order and respects a deliberate switch to a missing owner log", () => {
  render(<AdminBuildOrders {...props} compact data={{ ...data, events: [], my_status: "not_extracted" }} />);
  expect(screen.getByRole("radio", { name: "Rival", checked: true })).toBeTruthy();
  fireEvent.click(screen.getByRole("radio", { name: "Alpha" }));
  expect(screen.getByText("0 steps")).toBeTruthy();
  expect(screen.getByText(/hasn’t extracted/)).toBeTruthy();
  expect(screen.queryByText("Hatchery")).toBeNull();
});

it("does not substitute the owner’s steps or label for a missing opponent build", () => {
  render(<AdminBuildOrders {...props} compact data={{ ...data, opp_events: [], opp_strategy: null, opp_status: "empty" }} />);
  fireEvent.click(screen.getByRole("radio", { name: "Rival" }));
  expect(screen.getByText("Unclassified")).toBeTruthy();
  expect(screen.getByText(/No build steps were recorded/)).toBeTruthy();
  expect(screen.queryByText(data.my_build)).toBeNull();
  expect(screen.queryByRole("list")).toBeNull();
});

it("offers reprocessing advice if both logs are unavailable", () => {
  render(<AdminBuildOrders {...props} data={{}} />);
  expect(screen.getByText("Build steps unavailable")).toBeTruthy();
  expect(screen.getByText(/reprocess it with the desktop agent/)).toBeTruthy();
});

it("starts with the selected team member and keeps combined team logs out of individual orders", () => {
  const reason = "This replay combines multiple players’ steps.";
  render(<AdminBuildOrders {...props} compact preferredSide="opp" oppUnavailableReason={reason} />);
  expect(screen.getByRole("radio", { name: "Rival", checked: true })).toBeTruthy();
  expect(screen.getByText(reason)).toBeTruthy();
  expect(screen.queryByText("Hatchery")).toBeNull();
  expect(screen.queryByText(data.opp_strategy)).toBeNull();
  fireEvent.click(screen.getByRole("radio", { name: "Alpha" }));
  expect(screen.getByText("Siege Tank")).toBeTruthy();
});

it("keeps the other player's log usable when the first log belongs to the wrong race", () => {
  const reason = "This log does not match the player's race.";
  render(<AdminBuildOrders {...props} myUnavailableReason={reason} />);
  expect(screen.getByText(reason)).toBeTruthy();
  expect(screen.queryByText("Siege Tank")).toBeNull();
  expect(screen.queryByText(data.my_build)).toBeNull();
  expect(screen.getByText("Hatchery")).toBeTruthy();
});

it("seeks from a step and follows the latest step at the chart time within each list", () => {
  const onSeek = vi.fn();
  const { rerender } = render(<AdminBuildOrders {...props} onSeek={onSeek} />);
  fireEvent.click(screen.getByRole("button", { name: /Siege Tank/ }));
  expect(onSeek).toHaveBeenCalledWith(392);
  const [mine, theirs] = screen.getAllByRole("list");
  Object.defineProperty(mine, "clientHeight", { value: 80 });
  Object.defineProperties(mine.children[1], { offsetTop: { value: 64 }, offsetHeight: { value: 44 } });
  rerender(<AdminBuildOrders {...props} onSeek={onSeek} currentTime={392} />);
  expect(within(mine).getByRole("listitem", { current: "step" }).textContent).toContain("Siege Tank");
  expect(within(theirs).getByRole("listitem", { current: "step" }).textContent).toContain("Drone");
  expect(mine.scrollTop).toBeGreaterThan(0);
  expect(theirs.scrollTop).toBe(0);
});

it("moves the current marker while scrubbing without rerendering every build row", () => {
  const rows = vi.spyOn(buildRow, "BuildOrderRow");
  const { rerender } = render(<AdminBuildOrders {...props} currentTime={21} />);
  expect(rows).toHaveBeenCalled();
  rows.mockClear();
  rerender(<AdminBuildOrders {...props} currentTime={401} />);
  expect(screen.getAllByRole("listitem", { current: "step" })).toHaveLength(2);
  rerender(<AdminBuildOrders {...props} currentTime={0} />);
  expect(screen.queryByRole("listitem", { current: "step" })).toBeNull();
  expect(rows).not.toHaveBeenCalled();
});
