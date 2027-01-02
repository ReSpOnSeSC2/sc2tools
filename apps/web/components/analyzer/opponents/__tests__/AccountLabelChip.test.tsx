import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import type { AccountLabels, AccountLabelSource, LabelledRow } from "@/lib/opponentAccountRecord";
import { RevealedChip } from "../../RevealedChip";
import { AccountLabelChip, BarcodeNameLine } from "../AccountLabelChip";

const CHIPS: readonly (readonly [AccountLabelSource, string, string])[] = [
  ["pro", "Pro profile: DemoNimbus", "From SC2Pulse's community player list."],
  ["current_name", "Now named DemoNimbus", "This character's current name on SC2Pulse."],
  ["character", "Same account: DemoNimbus", "Another character on the same Battle.net account."],
  ["seen_name", "Also seen as DemoNimbus", "This character's name in an uploaded replay."],
  ["account", "Account: DemoNimbus", "Battle.net account name, not proof of identity."],
];

afterEach(cleanup);

test.each(CHIPS)("a %s label reads as its source and the name", (source, text, title) => {
  const { container } = render(<AccountLabelChip label={{ name: "DemoNimbus", source }} />);
  const chip = container.firstElementChild;
  expect(container.children).toHaveLength(1);
  expect(chip?.textContent).toBe(text);
  expect(chip?.getAttribute("title")).toBe(title);
  expect(chip?.querySelector("bdi")?.textContent).toBe("DemoNimbus");
});

test.each([null, undefined])("no label (%s) renders nothing", (label) => {
  const { container } = render(<AccountLabelChip label={label} />);
  expect(container.innerHTML).toBe("");
});

test.each(CHIPS)("a %s label never borrows the wording of a revealed or confirmed identity", (source) => {
  const { container } = render(<AccountLabelChip label={{ name: "DemoNimbus", source }} />);
  expect(container.textContent).not.toMatch(/revealed|confirmed/i);
  expect(container.firstElementChild?.getAttribute("title")).not.toMatch(/Revealed on SC2Pulse|Confirmed by an admin/);
});

test("the identity chip keeps its own wording beside an account label", () => {
  const { container } = render(
    <>
      <RevealedChip name="SampleQuill" displayedName="IIIIIIIIIIII" />
      <RevealedChip name="SampleQuill" displayedName="IIIIIIIIIIII" confirmed />
      <AccountLabelChip label={{ name: "DemoNimbus", source: "account" }} />
    </>,
  );
  const [revealed, confirmed, account] = Array.from(container.children);
  expect(revealed.textContent).toBe("Revealed as SampleQuill");
  expect(revealed.getAttribute("title")).toBe("Revealed on SC2Pulse");
  expect(confirmed.textContent).toBe("Confirmed as SampleQuill");
  expect(confirmed.getAttribute("title")).toBe("Confirmed by an admin");
  expect(account.textContent).toBe("Account: DemoNimbus");
  expect(account.className).not.toBe(revealed.className);
});

const ROW = { pulseId: "2-S2-1-7700001", name: "IIIIIIIIIIII" };
const LABELS: AccountLabels = { [ROW.pulseId]: { name: "DemoNimbus", source: "pro" } };

test.each<[string, LabelledRow, AccountLabels | undefined, string]>([
  ["its account label", ROW, LABELS, "Pro profile: DemoNimbus"],
  ["the revealed name, and no label beside it", { ...ROW, revealedName: "SampleQuill" }, LABELS, "Revealed as SampleQuill"],
  ["the confirmed name, and no label beside it", { ...ROW, globalIdentity: { displayName: "SampleQuill" } }, LABELS, "Confirmed as SampleQuill"],
  ["nothing yet, on a line that is already there", ROW, undefined, ""],
])("the line under a barcode name holds %s", (_what, row, labels, text) => {
  const { container } = render(<BarcodeNameLine row={row} labels={labels} />);
  expect(container.children).toHaveLength(1);
  expect(container.textContent).toBe(text);
  expect(container.firstElementChild?.className).toContain("min-h-6");
});

test("a readable name has no such line", () => {
  const { container } = render(<BarcodeNameLine row={{ ...ROW, name: "SampleHeron", revealedName: "SampleQuill" }} labels={LABELS} />);
  expect(container.innerHTML).toBe("");
});
