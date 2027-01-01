import { afterEach, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import PrivacyPage from "../page";

afterEach(cleanup);

/** The three paragraphs under "Barcode opponents", as plain text with single spaces. */
function barcodeSection() {
  render(<PrivacyPage />);
  const heading = screen.getByRole("heading", { name: "Barcode opponents" });
  const paragraphs: Element[] = [];
  for (let node = heading.nextElementSibling; node?.tagName === "P"; node = node.nextElementSibling) paragraphs.push(node);
  const [shown, seenBy, removal] = paragraphs.map((node) => (node.textContent ?? "").replace(/\s+/g, " ").trim());
  return { heading, paragraphs, shown, seenBy, removal };
}

it("says what is shown for a barcode opponent, where it comes from and for how long", () => {
  const { heading, paragraphs, shown } = barcodeSection();
  expect(heading.id).toBe("barcode-account-records");
  expect(paragraphs).toHaveLength(3);
  expect(shown).toContain("we look up that exact Battle.net character on SC2Pulse");
  expect(shown).toContain("a linked pro profile, the character's current name, the account's name without its number, and the account's other ladder characters");
  expect(shown).toContain("We keep this answer for up to 30 days. Two parts are kept longer: which characters share an account, and a linked pro's nickname.");
  expect(shown).toContain("readable names that the same character carried in replays uploaded to SC2 Tools, for as long as we store those games");
});

it("says who sees it, what it is not, and the one name that can appear elsewhere", () => {
  const { seenBy } = barcodeSection();
  expect(seenBy).toContain("Only signed-in players see these details, for their own opponents and on private pages.");
  expect(seenBy).toContain("account records, not proof of who played");
  expect(seenBy).toContain("the nickname of a linked pro profile is shown as “Revealed as”, which can appear on overlays, in chat, in stream titles and in exports");
});

it("says what a removal covers, what it does not, and how to ask for one", () => {
  const { paragraphs, removal } = barcodeSection();
  expect(removal).toContain("we no longer show these details for it, or for other characters we know to be on the same account");
  expect(removal).toContain("A removal does not cover everything. A “Revealed as” nickname can still appear.");
  expect(removal).toContain("The gameplay comparison can still suggest another character of that player, and your own opponents list can still group that player's characters.");
  expect(removal).toContain("The “Ladder context” card can still show a linked pro profile and the account's other characters for an opponent with a readable name, or for a barcode whose identity our team has confirmed.");
  expect(paragraphs[2].querySelector('a[href^="mailto:"]')).not.toBeNull();
});
