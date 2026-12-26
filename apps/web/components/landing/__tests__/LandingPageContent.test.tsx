import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { STREAMS_MIN_AGENT_VERSION } from "@/lib/agentNotice";
import { LandingPageContent } from "../LandingPageContent";
const mocks = vi.hoisted(() => ({ mode: "all", signedIn: false as boolean | undefined }));
vi.mock("@clerk/nextjs", () => ({ useAuth: () => ({ isSignedIn: mocks.signedIn }) }));
vi.mock("@/lib/instant/flag", () => ({ getInstantImportMode: () => mocks.mode }));
vi.mock("@/components/landing/ReplayDemo", () => ({ ReplayDemo: () => <div>Build editor demo</div> }));
vi.mock("@/components/landing/GuidesStrip", () => ({ GuidesStrip: () => null }));
vi.mock("@/components/landing/LiveFromTheLadder", () => ({ LiveFromTheLadder: () => <div data-testid="landing-live-feed" /> }));
vi.mock("@/components/pwa/InstallPrompt", () => ({ InstallPrompt: () => null }));
vi.mock("@/components/landing/RealGameShowcase", () => ({ RealGameShowcase: () => <div>Real game</div> }));
afterEach(cleanup);
beforeEach(() => { mocks.signedIn = false; mocks.mode = "all"; });
it("puts the headline before product slides and gives the hero one browser try path", () => {
  const { container } = render(<LandingPageContent />);
  const heading = screen.getByRole("heading", { level: 1 });
  const carousel = screen.getByRole("region", { name: "SC2 Tools product highlights" });
  expect(heading.compareDocumentPosition(carousel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  const hero = heading.closest("section")!;
  expect(hero.querySelector('a[href="#replay-demo"]')).toBeNull();
  expect(container.querySelectorAll("#replay-demo")).toHaveLength(1);
  const practice = container.querySelector("#practice")!; const demo = container.querySelector("#replay-demo")!;
  expect(practice.compareDocumentPosition(demo) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(container.textContent).not.toMatch(/Coming with/);
  expect(container.textContent).toContain(`Included in the desktop app since ${STREAMS_MIN_AGENT_VERSION}`);
});

it("puts the public tool links in the hero without replacing the main or streaming actions", () => {
  render(<LandingPageContent />);
  const hero = screen.getByRole("heading", { level: 1 }).closest("section")!;
  const tools = within(hero).getByRole("navigation", { name: "More SC2 Tools" });
  expect(within(tools).getAllByRole("link").map(link => [link.textContent?.trim(), link.getAttribute("href")])).toEqual([
    ["Explore all tools", "/tools"],
    ["SC2 Daily", "/arcade"],
    ["Match Rooms", "/match"],
    ["Ladder Balance", "/balance"],
    ["Wrapped", "/wrapped"],
    ["Replay Career", "/career"],
    ["Release notes", "/changelog"],
  ]);
  const heroLinks = within(hero).getAllByRole("link");
  expect(heroLinks.slice(0, 2).map(link => link.getAttribute("href"))).toEqual(["/try", "/download"]);
  const stream = within(hero).getByRole("link", { name: /shared stream titles/ });
  expect(stream.getAttribute("href")).toBe("#stream-sessions");
  expect(tools.compareDocumentPosition(stream) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it("takes visitors from the hero to real barcode evidence and the opponent dossier", () => {
  render(<LandingPageContent />);
  const hero = within(screen.getByRole("heading", { level: 1 }).closest("section")!);
  const link = hero.getByRole("link", { name: /see how barcode matching works/i });
  const panel = screen.getByRole("region", { name: /who.s behind the barcode/i });
  expect(link.getAttribute("href")).toBe(`#${panel.id}`);
  const section = within(panel);
  expect(section.getByRole("link", { name: "Open Opponents" }).getAttribute("href")).toBe("/app/opponents");
  expect(section.getByRole("link", { name: "How matching works" }).getAttribute("href")).toBe("/help/opponent-dossier#barcode");
  const example = section.getByRole("table", { name: /control-group assignments/ });
  expect(within(example).getAllByRole("rowheader").map(row => row.textContent)).toEqual([
    "Nexus", "Probe", "Probe", "Pylon", "Gateway",
  ]);
  expect(within(example).getAllByRole("row").slice(1).map(row => within(row).getAllByRole("cell")[0].textContent))
    .toEqual(["5", "3", "1", "2", "2"]);
  expect(example.textContent).toContain("5 games");
  expect(example.textContent).toContain("7 games");
});

it("shows the full tournament-enriched test and distinguishes the two disputed exclusions", () => {
  render(<LandingPageContent />);
  const panel = screen.getByRole("region", { name: /who.s behind the barcode/i });
  const details = panel.querySelector("details")!;
  expect(details.open).toBe(false);
  expect(panel.querySelector("dl")?.textContent).toMatch(/In the top five92\.7%38 of 41.*Ranked first85\.4%35 of 41/);
  expect(panel.textContent).toContain("Each search included the expected account");
  expect(panel.textContent).toContain("never proof of identity");
  expect(details.textContent).toContain("37 of 41 searches (90.2%)");
  expect(details.textContent).toContain("Two disputed roster links stayed in the count");
  expect(details.textContent).toContain("38 of 39 in the top five (97.4%)");
  expect(details.textContent).toContain("35 of 39 in first place (89.7%)");
  expect(details.textContent).toContain("five searches still found");
  expect(panel.querySelector("dl")?.textContent).not.toContain("97.4%");
});

it.each(["admins", "off"])("keeps the always-public tool links when Wrapped access is %s", mode => {
  mocks.mode = mode;
  render(<LandingPageContent />);
  const tools = screen.getByRole("navigation", { name: "More SC2 Tools" });
  expect(within(tools).queryByRole("link", { name: "Wrapped" })).toBeNull();
  expect(within(tools).getAllByRole("link").map(link => link.getAttribute("href"))).toEqual([
    "/tools", "/arcade", "/match", "/balance", "/changelog",
  ]);
});

it("gives signed-in visitors dashboard and update paths in both CTA rows", () => {
  mocks.signedIn = true; const { container } = render(<LandingPageContent />);
  expect(screen.getAllByRole("link", { name: "Open your dashboard" })).toHaveLength(2);
  expect(screen.getAllByRole("link", { name: "What's new" })).toHaveLength(2);
  expect(screen.queryByRole("link", { name: "Download the free agent" })).toBeNull();
  expect(container.querySelector("header.border-y")).toBeNull();
});

it("puts the public browser analyzer first while Clerk loads", () => {
  mocks.signedIn = undefined;
  const { rerender } = render(<LandingPageContent />);
  const hero = within(screen.getByRole("heading", { level: 1 }).closest("section")!);
  const browser = hero.getByRole("link", { name: /No download/ });
  const download = hero.getByRole("link", { name: "Download the free agent" });
  expect(hero.getAllByRole("link").slice(0, 2)).toEqual([browser, download]);
  expect(browser.classList.contains("bg-accent")).toBe(true);
  expect(download.classList.contains("bg-bg-elevated")).toBe(true);
  expect(download.classList.contains("bg-accent")).toBe(false);

  mocks.signedIn = true;
  rerender(<LandingPageContent />);
  expect(hero.getByRole("link", { name: "Open your dashboard" }).getAttribute("href")).toBe("/app");
  expect(hero.queryByRole("link", { name: /No download/ })).toBeNull();
});

it.each(["admins", "off"])("keeps download first when browser access is %s", mode => {
  mocks.mode = mode;
  render(<LandingPageContent />);
  const hero = within(screen.getByRole("heading", { level: 1 }).closest("section")!);
  const [download, demo] = hero.getAllByRole("link");
  expect(download.getAttribute("href")).toBe("/download");
  expect(download.classList.contains("bg-accent")).toBe(true);
  expect(demo.getAttribute("href")).toBe("#replay-demo");
  expect(hero.queryByRole("link", { name: /No download/ })).toBeNull();
});

it("keeps visitor download choices and gates the Getting started browser option", () => {
  const { rerender } = render(<LandingPageContent />);
  expect(screen.getByRole("link", { name: "Download the free agent" })).toBeTruthy();
  const step = screen.getByRole("heading", { name: "Install the agent" }).parentElement!;
  expect(within(step).getByRole("link", { name: "Analyze replays in your browser" }).getAttribute("href")).toBe("/try");
  mocks.mode = "off"; rerender(<LandingPageContent />);
  expect(within(step).queryByText(/Mac or Chromebook/)).toBeNull();
});

it("keeps navigation anchors and decorative icon labels in shared landing actions", () => {
  render(<LandingPageContent />);
  const actions = [
    ["Download the free agent", "/download"],
    ["No download — analyze your replays in your browser", "/try"],
    ["Download the agent", "/download"],
    ["Browse community builds", "/community"],
    ["See costs or chip in", "/donate"],
  ];
  for (const [name, href] of actions) {
    const action = screen.getByRole("link", { name });
    expect(action.getAttribute("href")).toBe(href);
    expect(action.querySelector("a,button")).toBeNull();
    expect(action.hasAttribute("aria-disabled")).toBe(false);
    for (const icon of action.querySelectorAll("svg")) expect(icon.getAttribute("aria-hidden")).toBe("true");
  }
});

it("features What's new, then Humdingers, after Everything included with a full-page link to the static game", () => {
  const { container } = render(<LandingPageContent />);
  const included = screen.getByText("Everything included").closest("section")!;
  const card = screen.getByRole("heading", { level: 2, name: "Humdingers" }).closest("section")!;
  expect(screen.getByText("Real game").compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(included.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  const whatsNew = container.querySelector("#whats-new");
  expect(included.nextElementSibling).toBe(whatsNew);
  expect(whatsNew?.nextElementSibling).toBe(card);
  const play = within(card).getByRole("link", { name: "Play Humdingers (about 10 MB)" });
  expect(play.getAttribute("href")).toBe("/play/humdingers");
  expect(play.hasAttribute("target")).toBe(false);
  for (const icon of play.querySelectorAll("svg")) expect(icon.getAttribute("aria-hidden")).toBe("true");
  expect(within(card).getByRole("img", { name: "Humdingers title screen" }).getAttribute("src")).toContain(encodeURIComponent("/landing/humdingers-hd-title.png"));
  expect(within(card).getByRole("img", { name: /^A Humdingers battle/ }).getAttribute("src")).toContain(encodeURIComponent("/landing/humdingers-hd-battle.png"));
  expect(within(card).getByRole("img", { name: /^Humdrum's main street/ }).getAttribute("src")).toContain(encodeURIComponent("/landing/humdingers-hd-street.png"));
  expect(card.textContent).toContain("Besides StarCraft: Brood War and StarCraft II,");
  expect(card.textContent).toContain("Sign in with a free SC2 Tools account to play. Your saves, play time and a replay of each visit are kept with your account.");
  expect(card.textContent).toContain("Not affiliated with Nintendo.");
  expect(container.querySelector("iframe")).toBeNull();
});
