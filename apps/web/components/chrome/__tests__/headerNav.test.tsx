import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { headerLinkCommands, headerNavLinks } from "../headerNav";

const harness = vi.hoisted(() => ({
  me: undefined as { isAdmin?: boolean } | undefined,
  signedIn: false,
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/guides/pvz",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@clerk/nextjs", () => ({
  SignedIn: ({ children }: { children: ReactNode }) => (harness.signedIn ? <>{children}</> : null),
  SignedOut: ({ children }: { children: ReactNode }) => (harness.signedIn ? null : <>{children}</>),
  UserButton: Object.assign(({ children }: { children: ReactNode }) => <div><button aria-label="Account fixture" />{children}</div>, {
    MenuItems: ({ children }: { children: ReactNode }) => <ul aria-label="Header account menu">{children}</ul>,
    Link: ({ label, href }: { label: string; href: string }) => <li><a href={href}>{label}</a></li>,
    Action: ({ label, onClick }: { label: string; onClick?: () => void }) => <li><button onClick={onClick}>{label}</button></li>,
  }),
}));
vi.mock("@/lib/clientApi", () => ({ useApi: () => ({ data: harness.me }) }));
vi.mock("@/components/ui/ThemeToggle", () => ({ ThemeToggle: () => null }));
vi.mock("../CoachingBookingAlert", () => ({ CoachingBookingAlert: () => null }));
vi.mock("@/components/notifications/NotificationBell", () => ({ NotificationBell: () => null }));
vi.mock("../MobileNav", () => ({ MobileNav: () => null }));

import { Header } from "../Header";

it("opens three appearance modes from the public-header avatar while preserving Clerk defaults", async () => {
  harness.signedIn = true; render(<Header />);
  const account = screen.getByRole("button", { name: "Account fixture" });
  fireEvent.click(screen.getByRole("button", { name: "Appearance" }));
  const dialog = screen.getByRole("dialog", { name: "Appearance" }); expect(within(dialog).getAllByRole("radio")).toHaveLength(3);
  expect(screen.getByRole("button", { name: "manageAccount" })).toBeTruthy(); expect(screen.getByRole("button", { name: "signOut" })).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("radio", { name: "System" })); fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull(); await waitFor(() => expect(document.activeElement).toBe(account));
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  harness.me = undefined;
  harness.signedIn = false;
});

type Options = Parameters<typeof headerNavLinks>[0];

/** The hrefs one audience sees, in order. */
function hrefsFor(options: Options, signedIn: boolean): string[] {
  return headerNavLinks(options)
    .filter((link) => link.auth === "any" || (signedIn ? link.auth !== "out" : link.auth === "out"))
    .map((link) => link.href);
}

describe("headerNavLinks", () => {
  it("gives signed-in players their own links and no Dashboard link", () => {
    expect(hrefsFor({ guides: true, reviews: false }, true)).toEqual([
      "/tools",
      "/builds",
      "/live",
      "/play/humdingers",
      "/guides",
      "/community",
      "/help",
    ]);
    expect(hrefsFor({ guides: true, reviews: true }, true)).not.toContain("/app");
  });

  it("gives visitors Analyze replays, Stream Studio and Download, never an account page", () => {
    expect(hrefsFor({ guides: true, reviews: true, tryPage: true }, false)).toEqual([
      "/try",
      "/tools",
      "/stream-studio",
      "/live",
      "/guides",
      "/community",
      "/reviews",
      "/help",
      "/download",
    ]);
    for (const href of hrefsFor({ guides: true, reviews: true, tryPage: true }, false)) {
      expect(["/app", "/builds", "/settings", "/devices", "/welcome"]).not.toContain(href);
    }
  });

  it("lists /try only while Instant Analysis is open to everyone", () => {
    expect(hrefsFor({ guides: false, reviews: false, tryPage: false }, false)).toEqual([
      "/tools",
      "/stream-studio",
      "/live",
      "/community",
      "/help",
      "/download",
    ]);
    const tryLink = headerNavLinks({ guides: false, reviews: false, tryPage: true })[0];
    expect(tryLink).toEqual({ href: "/try", label: "Analyze replays", auth: "out" });
  });

  it("keeps Reviews and Help after Community in the signed-in navigation", () => {
    expect(hrefsFor({ guides: true, reviews: true }, true)).toEqual([
      "/tools",
      "/builds",
      "/live",
      "/play/humdingers",
      "/guides",
      "/community",
      "/reviews",
      "/help",
    ]);
  });

  it("shows Help to everyone and holds Help and Download for the wide header", () => {
    const links = headerNavLinks({ guides: false, reviews: false });
    expect(links.find((link) => link.href === "/help")).toEqual({ href: "/help", label: "Help", auth: "any", wideOnly: true });
    expect(links.filter((link) => link.wideOnly).map((link) => link.href)).toEqual(["/help", "/download"]);
  });

  it("never links the retired /meta radar", () => {
    for (const guides of [true, false]) {
      expect(headerNavLinks({ guides, reviews: true, tryPage: true }).map((l) => l.href)).not.toContain("/meta");
    }
  });

  it("shows Guides to signed-out visitors", () => {
    const guides = headerNavLinks({ guides: true, reviews: false }).find(
      (link) => link.href === "/guides",
    );
    expect(guides).toEqual({ href: "/guides", label: "Guides", auth: "any" });
  });
});

describe("Header", () => {
  it("opens the Tools hub and shortcuts from the desktop navigation menu", async () => {
    render(<Header />);
    const button = within(screen.getByRole("navigation", { name: "Primary" })).getByRole("button", { name: "Tools" });
    fireEvent.click(button);
    const popup = await screen.findByRole("dialog", { name: "Tool shortcuts" });
    expect(within(popup).getByRole("link", { name: "All tools" }).getAttribute("href")).toBe("/tools");
    expect(within(popup).queryByRole("link", { name: "Fight Calculator" })).toBeNull();
    expect(within(popup).getByRole("link", { name: "Unit Tier Lists" }).getAttribute("href")).toBe("/unit-tier-lists");
    expect(within(popup).queryByRole("link", { name: /streams/i })).toBeNull();
    expect(within(popup).getByRole("link", { name: "Clip Wall" }).getAttribute("href")).toBe("/clip-wall");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Tool shortcuts" })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(button));
  });

  it("renders the Guides link (active on a guide page) when the flag is on", () => {
    vi.stubEnv("NEXT_PUBLIC_GUIDES_ENABLED", "on");
    render(<Header />);
    const nav = screen.getByRole("navigation", { name: "Primary" });
    const guides = within(nav).getByRole("link", { name: "Guides" });
    expect(guides.getAttribute("href")).toBe("/guides");
    // usePathname() is "/guides/pvz": a guide page marks Guides as current.
    expect(guides.getAttribute("aria-current")).toBe("page");
    expect(within(nav).getByRole("link", { name: "Community" }).getAttribute("aria-current")).toBeNull();
    expect(within(nav).queryByRole("link", { name: "Meta" })).toBeNull();
  });

  it("gives Humdingers its own link to signed-in players, a plain page load", () => {
    harness.signedIn = true;
    const { unmount } = render(<Header />);
    const primary = () => within(screen.getByRole("navigation", { name: "Primary" }));
    expect(primary().getByRole("link", { name: "Humdingers" }).getAttribute("href")).toBe("/play/humdingers");
    unmount();
    harness.signedIn = false;
    render(<Header />);
    expect(primary().queryByRole("link", { name: "Humdingers" })).toBeNull();
  });

  it("hides the Guides link when the flag is off", () => {
    vi.stubEnv("NEXT_PUBLIC_GUIDES_ENABLED", "");
    render(<Header />);
    const nav = screen.getByRole("navigation", { name: "Primary" });
    expect(within(nav).queryByRole("link", { name: "Guides" })).toBeNull();
    expect(within(nav).getByRole("link", { name: "Community" })).toBeTruthy();
    expect(within(nav).getByRole("link", { name: "Help" }).getAttribute("href")).toBe("/help");
  });

  it("shows visitors the public pages and sign-in CTAs, with no link into the app", () => {
    vi.stubEnv("NEXT_PUBLIC_INSTANT_IMPORT", "all");
    render(<Header />);
    const nav = screen.getByRole("navigation", { name: "Primary" });
    expect(within(nav).getByRole("link", { name: "Analyze replays" }).getAttribute("href")).toBe("/try");
    expect(within(nav).getByRole("link", { name: "Stream Studio" }).getAttribute("href")).toBe("/stream-studio");
    expect(within(nav).getByRole("link", { name: "Streams" }).getAttribute("href")).toBe("/live");
    const download = within(nav).getByRole("link", { name: "Download" });
    expect(download.getAttribute("href")).toBe("/download");
    // No room for it in the lg row: it joins the nav from xl.
    expect(download.className).toContain("hidden");
    expect(download.className).toContain("xl:inline-flex");
    expect(within(nav).queryByRole("link", { name: "Build library" })).toBeNull();
    expect(within(nav).queryByRole("link", { name: "Settings" })).toBeNull();
    expect(screen.getByRole("link", { name: "Sign in" }).getAttribute("href")).toBe("/sign-in?redirect_url=%2Fguides%2Fpvz");
    expect(screen.getByRole("link", { name: "Get started" }).getAttribute("href")).toBe("/sign-up?redirect_url=%2Fguides%2Fpvz");
    expect(screen.queryByRole("link", { name: "Open app" })).toBeNull();
    expect(document.querySelector('a[href="/app"]')).toBeNull();
  });

  it("hides Analyze replays until Instant Analysis is open to everyone", () => {
    vi.stubEnv("NEXT_PUBLIC_INSTANT_IMPORT", "admins");
    render(<Header />);
    expect(screen.queryByRole("link", { name: "Analyze replays" })).toBeNull();
  });

  it("gives signed-in players an Open app pill instead of a Dashboard link", () => {
    harness.signedIn = true;
    render(<Header />);
    const nav = screen.getByRole("navigation", { name: "Primary" });
    expect(within(nav).queryByRole("link", { name: "Dashboard" })).toBeNull();
    const buildLibrary = within(nav).getByRole("link", { name: "Build library" });
    expect(buildLibrary.getAttribute("href")).toBe("/builds");
    expect(buildLibrary.nextElementSibling).toBe(within(nav).getByRole("link", { name: "Streams" }));
    expect(within(nav).queryByRole("link", { name: "Stream Studio" })).toBeNull();
    expect(within(nav).queryByRole("link", { name: "Download" })).toBeNull();
    expect(screen.getByRole("link", { name: "Open app" }).getAttribute("href")).toBe("/app");
    expect(screen.queryByRole("link", { name: "Sign in" })).toBeNull();
  });

  it.each([false, true])("puts account links in the avatar menu (admin: %s)", (isAdmin) => {
    harness.signedIn = true;
    harness.me = { isAdmin };
    render(<Header />);
    const nav = within(screen.getByRole("navigation", { name: "Primary" }));
    expect(nav.queryByRole("link", { name: "Settings" })).toBeNull();
    expect(nav.queryByRole("link", { name: "Admin" })).toBeNull();
    const menu = within(screen.getByRole("list", { name: "Header account menu" }));
    expect(menu.getByRole("link", { name: "Settings" }).getAttribute("href")).toBe("/settings");
    expect(menu.queryByRole("link", { name: "Admin" })?.getAttribute("href")).toBe(isAdmin ? "/admin" : undefined);
  });
});

describe("headerLinkCommands", () => {
  const options = { guides: true, reviews: true, tryPage: true };
  it("keys each header link like the app's NAV_ENTRY for the same page", () => {
    const signedIn = headerLinkCommands(headerNavLinks(options), { signedIn: true });
    expect(signedIn.map((row) => [row.key, row.href])).toEqual([
      ["tools", "/tools"], ["unit-tier-lists", "/unit-tier-lists"],
      ["clip-wall", "/clip-wall"], ["builds-library", "/builds"], ["live", "/live"], ["humdingers", "/play/humdingers"],
      ["guides", "/guides"], ["community", "/community"], ["reviews", "/reviews"],
      ["help", "/help"],
    ]);
    const visitor = headerLinkCommands(headerNavLinks(options), { signedIn: false });
    expect(visitor.map((row) => row.key)).toEqual(["try", "tools", "unit-tier-lists", "clip-wall",
      "stream-studio-page", "live", "guides", "community", "reviews", "help", "download"]);
    expect(visitor.find((row) => row.key === "live")).toMatchObject({ label: "Streams", description: expect.stringContaining("Twitch and Kick") });
  });
});

