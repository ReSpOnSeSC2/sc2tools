import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MmrImpactLeaders, type MmrImpactLeader } from "../../OpponentMmrImpact";

// Every name and handle is made up.
const WON: MmrImpactLeader = { pulseId: "2-S2-1-7770001", toonHandle: null, name: "DemoQuill", displayName: null, netMmr: 42, pairs: 1 };
const HEADINGS = ["Most net MMR won from", "Most net MMR lost to"];
const onOpen = vi.fn();
const leaders = (props: Partial<Parameters<typeof MmrImpactLeaders>[0]> = {}) => (
  <MmrImpactLeaders mostWon={WON} mostLost={null} loading={false} unavailable={false} incomplete={false} onOpen={onOpen} {...props} />
);

afterEach(() => { cleanup(); onOpen.mockReset(); });

test("a leader opens its dossier, and a side without one says so under the same heading", () => {
  render(leaders());
  const won = screen.getByRole("button", { name: "Open DemoQuill, most net MMR won" });
  expect(won.textContent).toBe(`${HEADINGS[0]}DemoQuill1 verified pair+42`);
  fireEvent.click(won);
  expect(onOpen).toHaveBeenCalledWith(WON.pulseId);
  expect(screen.getByText("No net MMR losses in this range.").closest(".group")?.textContent).toBe(`${HEADINGS[1]}No net MMR losses in this range.`);
});

test("while more opponents are on their way the corner says so, in the place of the other line", () => {
  const view = render(leaders({ stillLoading: true }));
  const scope = screen.getByText("Respects global filters");
  expect(scope.parentElement?.contains(screen.getByText("Still loading…"))).toBe(true);
  expect(scope.className).toContain("invisible");
  view.rerender(leaders());
  expect(screen.queryByText("Still loading…")).toBeNull();
  expect(screen.getByText("Respects global filters").className).not.toContain("invisible");
});

test.each<[string, Parameters<typeof leaders>[0], RegExp]>([
  ["nothing was found", { mostWon: null }, /^No verified opponent MMR pairs/],
  ["the history is not whole", { incomplete: true }, /^Grouped MMR leaders need the complete/],
  ["there is no answer", { unavailable: true }, /is temporarily unavailable\.$/],
])("when %s the message lies over the outline of both cards, which nobody hears", (_when, props, message) => {
  render(leaders(props));
  const outline = screen.getByText(message).previousElementSibling as HTMLElement;
  expect(outline.getAttribute("aria-hidden")).toBe("true");
  for (const heading of HEADINGS) expect(within(outline).getByText(heading)).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
});
