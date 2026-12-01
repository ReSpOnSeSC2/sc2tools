import { statSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { afterEach, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { getArticle, helpArticleAnchors } from "@/lib/help";
import { NEW_FEATURE_GROUPS } from "@/lib/landingNewFeatures";
import { ORPHAN_SPAN, PICTURE_SIZES, WhatsNewShowcase, isOrphan } from "../WhatsNewShowcase";

afterEach(cleanup);

const CARDS = NEW_FEATURE_GROUPS.flatMap((group) => group.cards);
const PUBLIC_DIR = path.join(__dirname, "../../../public");

it("groups the cards by task and leads with Unit Tier Lists", () => {
  render(<WhatsNewShowcase />);
  expect(screen.getByRole("heading", { level: 2, name: /^What.s new$/ })).toBeTruthy();
  expect(screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual([
    "Learn from fights", "Organize and watch replays", "Capture and share stream moments", "Randomizer", "Stream tools", "Live",
  ]);
  const first = screen.getAllByRole("article")[0];
  expect(within(first).getByRole("heading", { level: 4 }).textContent).toBe("Make a tier list for your matchup.");
  expect(screen.queryByRole("link", { name: "Open Fight Calculator" })).toBeNull();
});

it("gives every card one availability label, a picture with alt text and a help link", () => {
  render(<WhatsNewShowcase />);
  const articles = screen.getAllByRole("article");
  expect(articles).toHaveLength(CARDS.length);
  articles.forEach((article, index) => {
    const card = CARDS[index];
    const pictures = within(article).getAllByRole("img");
    expect(pictures).toHaveLength(card.image.dark ? 2 : 1);
    pictures.forEach((picture) => expect(picture.getAttribute("alt")).toBe(card.image.alt));
    expect(within(article).getByRole("link", { name: card.link.label }).getAttribute("href")).toBe(card.link.href);
    if (card.openLink) {
      expect(within(article).getByRole("link", { name: card.openLink.label }).getAttribute("href")).toBe(card.openLink.href);
    }
    expect(article.textContent).toMatch(/Live now|Desktop app \d+\.\d+\.\d+|Coming soon/);
  });
});

it("labels the live directory and distinguishes features that are still gated", () => {
  const chapters = CARDS.find((card) => card.id === "game-chapters");
  expect(chapters?.note).toMatch(/YouTube.*coming soon/);
  const { container } = render(<WhatsNewShowcase />);
  const liveCard = container.querySelector("#live-streams-title")!.closest("article")!;
  expect(liveCard.textContent).toContain("Live now");
  for (const id of ["twitch-game-clips", "clip-wall", "kick-reward-actions"]) {
    expect(CARDS.find((card) => card.id === id)?.availability).toBe("soon");
  }
  expect(CARDS.find((card) => card.id === "unit-tier-lists")?.availability).toBe("live");
});

it("marks every desktop-only card with the release that carries it", () => {
  const desktop = CARDS.filter((card) => card.availability === "desktop");
  const nextRelease = ["replay-librarian", "open-in-starcraft", "tournament-replays"];
  expect(desktop.map((card) => card.id)).toEqual([...nextRelease, "randomizer-loading-card", "stream-tags", "stream-guardian"]);
  const { container } = render(<WhatsNewShowcase />);
  for (const card of desktop) {
    const version = nextRelease.includes(card.id) ? "0.26.4" : "0.26.0";
    expect(container.querySelector(`#${card.id}-title`)!.closest("article")!.textContent).toContain(`Desktop app ${version}`);
  }
});

it("ships small pictures whose declared size is the file's real size", async () => {
  for (const { image } of CARDS) {
    for (const src of [image.src, image.dark].filter((file): file is string => Boolean(file))) {
      const file = path.join(PUBLIC_DIR, src);
      const metadata = await sharp(file).metadata();
      expect(metadata.width, src).toBe(image.width);
      expect(metadata.height, src).toBe(image.height);
      expect(statSync(file).size, src).toBeLessThan(200 * 1024);
    }
    expect(image.alt.length, image.src).toBeGreaterThan(30);
  }
});

it("gives the web pictures a light and a dark render and keeps native Qt pictures dark", () => {
  const darkOnly = CARDS.filter((card) => !card.image.dark).map((card) => card.id);
  expect(darkOnly).toEqual(["replay-librarian", "tournament-replays", "randomizer-loading-card", "stream-tags", "stream-guardian"]);
  const { container } = render(<WhatsNewShowcase />);
  for (const card of CARDS.filter((entry) => entry.image.dark)) {
    const images = container.querySelector(`#${card.id}-title`)!.closest("article")!.querySelectorAll("img");
    expect(images[0].className, card.id).toContain("hidden");
    expect(images[0].className, card.id).toContain("data-theme=light");
    expect(images[1].className, card.id).toContain("data-theme=light]_&]:hidden");
  }
});

it("tells next/image the slot each card's picture really fills", () => {
  const { container } = render(<WhatsNewShowcase />);
  for (const card of CARDS) {
    const img = container.querySelector(`#${card.id}-title`)!.closest("article")!.querySelector("img")!;
    expect(img.getAttribute("sizes"), card.id).toBe(PICTURE_SIZES[card.size]);
  }
  // The two-column feature and the full-width card each get their own slot, not a tile's.
  expect(PICTURE_SIZES.feature).toContain("352px");
  expect(PICTURE_SIZES.wide).toContain("640px");
  expect(PICTURE_SIZES.wide).not.toContain("50vw");
  expect(PICTURE_SIZES.feature).not.toContain("380px");
});

it("lets the last card of a three-column group take the tablet row, and nothing else", () => {
  const { container } = render(<WhatsNewShowcase />);
  const spanning = (id: string) => container.querySelector(`#${id}-title`)!.closest("li")!.className.includes(ORPHAN_SPAN);
  expect(CARDS.filter((card) => spanning(card.id)).map((card) => card.id)).toEqual(["tournament-replays", "kick-reward-actions", "game-chapters"]);
  const tools = NEW_FEATURE_GROUPS.find((group) => group.id === "stream-tools")!;
  expect(tools.cards.map((_, index) => isOrphan(tools, index))).toEqual([false, false, true]);
  const articleOf = (id: string) => container.querySelector(`#${id}-title`)!.closest("article")!;
  expect(articleOf("game-chapters").className).toContain("md:max-lg:grid-cols-2");
  expect(articleOf("stream-tags").className).not.toContain("md:max-lg:grid-cols-2");
});

it("points every help link at a real article and section, each card at its own", () => {
  const targets = new Set<string>();
  for (const { link } of CARDS) {
    const [pathname, anchor] = link.href.split("#");
    const article = getArticle(pathname.replace("/help/", ""));
    expect(article, link.href).toBeTruthy();
    if (anchor) expect(helpArticleAnchors(article!), link.href).toContain(anchor);
    targets.add(link.href);
  }
  expect(targets.size).toBe(CARDS.length);
  expect(CARDS.find((card) => card.id === "randomizer-loading-card")!.link.href).toBe("/help/randomizer#desktop-draw");
});

it("describes Stream Guardian's game warning as it fires, and the section as not all shipped", () => {
  const guardian = CARDS.find((card) => card.id === "stream-guardian")!;
  expect(guardian.text).toMatch(/neither streaming nor recording/);
  expect(guardian.text).not.toMatch(/OBS not streaming/);
  const { container } = render(<WhatsNewShowcase />);
  const section = container.querySelector("#whats-new")!;
  expect(section.textContent).not.toMatch(/Just shipped/);
  expect(section.querySelector("p")!.textContent).toBe("Latest releases");
  expect(section.textContent).toMatch(/Desktop cards show the Windows app version/);
});

it("sets its headings on the design system's type scale", () => {
  const { container } = render(<WhatsNewShowcase />);
  const headings = [...container.querySelectorAll("h3, h4")];
  expect(headings).toHaveLength(NEW_FEATURE_GROUPS.length + CARDS.length);
  for (const heading of headings) {
    expect(heading.className.split(" ")).toContain(heading.tagName === "H3" ? "text-h3" : "text-h4");
    expect(heading.className).not.toMatch(/text-(xl|2xl)/);
  }
});

it("reserves each picture's frame from its file size and fades only the cut-off one", () => {
  const { container } = render(<WhatsNewShowcase />);
  for (const card of CARDS) {
    const article = container.querySelector(`#${card.id}-title`)!.closest("article")!;
    const frame = article.querySelector("img")!.parentElement as HTMLElement;
    expect(frame.style.aspectRatio.replace(/\s/g, ""), card.id).toBe(`${card.image.width}/${card.image.height}`);
    const faded = [...article.querySelectorAll("img")].every((img) => img.className.includes("mask-image"));
    expect(faded, card.id).toBe(card.id === "randomizer-draws");
  }
});
