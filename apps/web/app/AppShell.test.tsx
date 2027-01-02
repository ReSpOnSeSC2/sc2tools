import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const route = vi.hoisted(() => ({
  pathname: "/app" as string | null,
  signedIn: false,
  getToken: async () => null,
  clerkRenders: vi.fn(),
  router: { push: vi.fn() },
}));

vi.mock("next/navigation", () => ({
  usePathname: () => route.pathname,
  useRouter: () => route.router,
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({ isLoaded: true, isSignedIn: route.signedIn, userId: route.signedIn ? "test-user" : null, getToken: route.getToken }),
  SignedIn: ({ children }: { children: ReactNode }) => route.signedIn ? children : null,
  ClerkProvider: ({ children }: { children: ReactNode }) => {
    route.clerkRenders();
    return <div data-testid="clerk-provider">{children}</div>;
  },
}));

vi.mock("@/components/realtime/RealtimeProvider", () => ({
  RealtimeProvider: ({ children }: { children: ReactNode }) => <div data-testid="realtime-provider">{children}</div>,
}));

vi.mock("@/components/ui/Toast", () => ({
  ToastProvider: ({ children }: { children: ReactNode }) => (
    <div data-testid="toast-provider">{children}</div>
  ),
}));

vi.mock("@/components/chrome/Header", () => ({
  Header: () => <header data-testid="site-header" />,
}));

vi.mock("@/components/chrome/Footer", () => ({
  Footer: () => <footer data-testid="site-footer" />,
}));

vi.mock("@/components/chrome/SiteStats", () => ({
  SiteStats: ({ sameOrigin = false }: { sameOrigin?: boolean }) => <div data-testid="site-stats" data-same-origin={String(sameOrigin)} />,
}));

vi.mock("@/components/chrome/SitePresence", () => ({
  SitePresence: () => <div data-testid="site-presence" />,
}));

vi.mock("@/components/chrome/DeviceHistoryGuard", () => ({
  DeviceHistoryGuard: () => <div data-testid="device-history-guard" />,
}));

vi.mock("@/components/CookieBanner", () => ({
  CookieBanner: () => <div data-testid="cookie-banner" />,
}));

vi.mock("@/components/analytics/GoogleAnalytics", () => ({
  GoogleAnalytics: ({ accountSignals = true }: { accountSignals?: boolean }) => (
    <div data-testid="google-analytics" data-account-signals={String(accountSignals)} />
  ),
}));

vi.mock("@/components/pwa/ServiceWorkerRegister", () => ({
  ServiceWorkerRegister: () => <div data-testid="service-worker" />,
}));

vi.mock("@/components/chrome/CommandSearchProvider", () => ({
  CommandSearchProvider: ({ children }: { children: ReactNode }) => <div data-testid="command-search">{children}</div>,
}));
vi.mock("@/components/chrome/AppChrome", () => ({
  AppChrome: ({ children }: { children: ReactNode }) => (
    <main id="main-content" tabIndex={-1} data-testid="app-chrome">{children}</main>
  ),
}));
vi.mock("next/font/local", () => ({ default: () => ({ variable: "" }) }));
vi.mock("@/lib/matchRoomClient", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/matchRoomClient")>(),
  readRoom: vi.fn(),
}));

import { AppShell } from "./AppShell";
import RootLayout from "./layout";
import { MatchRoom } from "@/components/match/MatchRoom";
import { GA_MEASUREMENT_ID } from "@/lib/analytics/consent";
import { invitePath, type Room } from "@/lib/matchRoom";
import { readRoom } from "@/lib/matchRoomClient";

function renderAt(pathname: string | null, content: ReactNode = <div data-testid="route-content" />) {
  route.pathname = pathname;
  return render(<AppShell>{content}</AppShell>);
}

afterEach(() => {
  cleanup();
  route.pathname = "/app";
  route.signedIn = false;
  route.clerkRenders.mockClear();
  window.history.pushState({}, "", "/");
  window.localStorage.removeItem("sc2tools.analyticsConsent.v1");
  delete window.gtag;
  delete window[`ga-disable-${GA_MEASUREMENT_ID}`];
});

describe("isolated broadcast and local recap routes", () => {
  it.each([
    "/overlay",
    "/overlay/public-token",
    "/overlay/public-token/scene/starting-soon",
    "/overlay/match-room",
    "/dock",
    "/dock/public-token",
    "/wrapped",
    "/career",
    "/balance",
    "/balance/claim",
    "/balance/verdict",
    "/permit",
  ])("renders %s without Clerk or normal site chrome", (pathname) => {
    renderAt(pathname);

    expect(screen.getByTestId("route-content")).toBeTruthy();
    expect(screen.getByTestId("toast-provider")).toBeTruthy();
    expect(screen.queryByTestId("clerk-provider")).toBeNull();
    expect(screen.queryByTestId("realtime-provider")).toBeNull();
    expect(route.clerkRenders).not.toHaveBeenCalled();
    expect(screen.queryByTestId("site-header")).toBeNull();
    expect(screen.queryByTestId("site-footer")).toBeNull();
    expect(screen.queryByTestId("cookie-banner")).toBeNull();
    expect(screen.queryByTestId("google-analytics")).toBeNull();
    expect(screen.queryByTestId("service-worker")).toBeNull();
    expect(screen.queryByTestId("site-stats")).toBeNull();
    expect(screen.queryByTestId("site-presence")).toBeNull();
    expect(screen.queryByTestId("device-history-guard")).toBeNull();
    expect(screen.queryByTestId("command-search")).toBeNull();
    expect(screen.getByTestId("route-content").closest("main")).toBeTruthy();
  });
});

it.each(["/card/report/summary", "/card/report/compare", "/card/r%65port/%73ummary"])(
  "mounts consent-aware analytics without account signals or site chrome on %s",
  (pathname) => {
    renderAt(pathname);

    expect(screen.getByTestId("route-content").closest("main")).toBeTruthy();
    expect(screen.getByTestId("google-analytics").getAttribute("data-account-signals")).toBe("false");
    expect(route.clerkRenders).not.toHaveBeenCalled();
    for (const id of ["site-header", "site-footer", "cookie-banner", "service-worker", "realtime-provider", "site-stats", "site-presence"]) {
      expect(screen.queryByTestId(id)).toBeNull();
    }
  },
);

it("runs Humdingers under Clerk for account saves with nothing drawn over the game", () => {
  renderAt("/play/humdingers");
  expect(screen.getByTestId("route-content")).toBeTruthy();
  expect(screen.getByTestId("clerk-provider")).toBeTruthy();
  for (const id of ["site-header", "site-footer", "app-chrome", "cookie-banner", "google-analytics", "service-worker", "site-stats", "site-presence", "realtime-provider"]) {
    expect(screen.queryByTestId(id)).toBeNull();
  }
});

it("renders status without auth, realtime, analytics, background traffic or site chrome", () => {
  renderAt("/status");
  expect(screen.getByTestId("route-content")).toBeTruthy();
  expect(route.clerkRenders).not.toHaveBeenCalled();
  for (const id of ["clerk-provider", "realtime-provider", "toast-provider", "site-header", "site-footer", "app-chrome", "cookie-banner", "google-analytics", "service-worker", "site-stats", "site-presence", "device-history-guard", "command-search"]) {
    expect(screen.queryByTestId(id)).toBeNull();
  }
});

it("keeps a single consent subscription across status and route changes", () => {
  const key = "sc2tools.analyticsConsent.v1";
  const gtag = vi.fn();
  window.gtag = gtag;
  window.history.pushState({}, "", "/status");
  const shell = renderAt("/status");
  const changeFromAnotherTab = (newValue: string) => {
    window.localStorage.setItem(key, newValue);
    window.dispatchEvent(new StorageEvent("storage", { key, newValue, storageArea: window.localStorage }));
  };

  changeFromAnotherTab("denied");
  expect(gtag.mock.calls).toEqual([["consent", "update", { analytics_storage: "denied" }]]);
  expect(window[`ga-disable-${GA_MEASUREMENT_ID}`]).toBe(true);

  route.pathname = "/overlay/test-token";
  window.history.pushState({}, "", route.pathname);
  shell.rerender(<AppShell><div /></AppShell>);
  changeFromAnotherTab("granted");
  expect(gtag.mock.calls).toEqual([
    ["consent", "update", { analytics_storage: "denied" }],
    ["consent", "update", { analytics_storage: "granted" }],
  ]);
  expect(window[`ga-disable-${GA_MEASUREMENT_ID}`]).toBe(true);

  shell.unmount();
  changeFromAnotherTab("denied");
  expect(gtag).toHaveBeenCalledTimes(2);
});

describe("app chrome routes", () => {
  it.each([
    "/app",
    "/app/replays",
    "/app/opponents",
    "/app/game/g1",
    "/app/streams",
    "/app/streams/example-stream",
    "/app/macro",
    "/builds",
    "/builds/my-opener",
    "/community",
    "/community/builds/slug",
    "/devices",
    "/settings",
    "/coaching",
  ])(
    "keeps Clerk and site-wide concerns on %s without the marketing shell",
    (pathname) => {
      renderAt(pathname);

      expect(screen.getByTestId("clerk-provider")).toBeTruthy();
      expect(screen.getByTestId("realtime-provider")).toBeTruthy();
      expect(route.clerkRenders).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId("route-content")).toBeTruthy();
      expect(screen.getByTestId("cookie-banner")).toBeTruthy();
      expect(screen.getByTestId("google-analytics")).toBeTruthy();
      expect(screen.getByTestId("service-worker")).toBeTruthy();
      // AppChrome owns the rail, the context bar and <main>, so the
      // marketing header/footer never render alongside it.
      expect(screen.getByTestId("app-chrome")).toBeTruthy();
      expect(screen.getByTestId("site-presence")).toBeTruthy();
      expect(screen.getByTestId("device-history-guard")).toBeTruthy();
      expect(screen.getByTestId("command-search")).toBeTruthy();
      expect(screen.queryByTestId("site-header")).toBeNull();
      expect(screen.queryByTestId("site-footer")).toBeNull();
    },
  );
});

describe("admin routes", () => {
  it.each(["/admin", "/admin/users", "/admin/users/u1/opponents"])(
    "keeps the app chrome but never mounts analytics on %s",
    (pathname) => {
      renderAt(pathname);

      expect(screen.getByTestId("clerk-provider")).toBeTruthy();
      expect(screen.getByTestId("realtime-provider")).toBeTruthy();
      expect(screen.getByTestId("app-chrome")).toBeTruthy();
      expect(screen.getByTestId("route-content")).toBeTruthy();
      expect(screen.getByTestId("cookie-banner")).toBeTruthy();
      expect(screen.getByTestId("service-worker")).toBeTruthy();
      // Operator-only screens stay out of the GA reports entirely.
      expect(screen.queryByTestId("google-analytics")).toBeNull();
    },
  );
});

describe("normal and protected routes", () => {
  it.each([
    "/",
    "/download",
    "/donate",
    "/welcome",
    "/legal/privacy",
    "/definitions",
    "/overlay-tools",
    "/dockyard",
    "/apparel",
    "/unit-tier-lists",
    "/live",
    "/clip-wall",
    "/ladder-vods",
    "/pros-on-ladder",
    // Public build guides are search landing pages: marketing shell.
    "/guides",
    "/guides/pvz",
    "/guides/pvz/stargate-into-glaives",
    "/guides/maps/old-sun-temple",
  ])(
    "keeps signed-out site chrome on %s without starting activity requests",
    (pathname) => {
      renderAt(pathname);

      expect(screen.getByTestId("clerk-provider")).toBeTruthy();
      expect(screen.getByTestId("realtime-provider")).toBeTruthy();
      expect(route.clerkRenders).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId("site-header")).toBeTruthy();
      expect(screen.getByTestId("site-footer")).toBeTruthy();
      expect(screen.queryByTestId("site-stats")).toBeNull();
      expect(screen.queryByTestId("site-presence")).toBeNull();
      expect(screen.getByTestId("device-history-guard")).toBeTruthy();
      expect(screen.getByTestId("cookie-banner")).toBeTruthy();
      expect(screen.getByTestId("google-analytics")).toBeTruthy();
      expect(screen.getByTestId("service-worker")).toBeTruthy();
      expect(screen.getByTestId("route-content")).toBeTruthy();
    },
  );

  it("starts marketing activity on sign-in and removes it on sign-out", () => {
    const page = <AppShell><div data-testid="route-content" /></AppShell>;
    route.pathname = "/";
    const view = render(page);
    expect(screen.queryByTestId("site-stats")).toBeNull();
    expect(screen.queryByTestId("site-presence")).toBeNull();

    route.signedIn = true;
    view.rerender(<AppShell><div data-testid="route-content" /></AppShell>);
    expect(screen.getByTestId("site-stats")).toBeTruthy();
    expect(screen.getByTestId("site-presence")).toBeTruthy();

    route.signedIn = false;
    view.rerender(<AppShell><div data-testid="route-content" /></AppShell>);
    expect(screen.queryByTestId("site-stats")).toBeNull();
    expect(screen.queryByTestId("site-presence")).toBeNull();
    expect(screen.getByTestId("route-content")).toBeTruthy();
  });

  it("fails closed to Clerk when the pathname is temporarily unavailable", () => {
    renderAt(null);

    expect(screen.getByTestId("clerk-provider")).toBeTruthy();
      expect(screen.getByTestId("realtime-provider")).toBeTruthy();
    expect(route.clerkRenders).toHaveBeenCalledTimes(1);
  });
});

describe("local replay demo statistics traffic", () => {
  it.each([null, "/", "/try", "/try/", "/try/resume"])("keeps statistics same-origin on %s", pathname => {
    route.signedIn = true;
    renderAt(pathname);
    expect(screen.getByTestId("site-stats").getAttribute("data-same-origin")).toBe("true");
  });

  it.each(["/download", "/guides", "/try-other", "/trying", "/definitions"])("uses direct public API statistics on %s", pathname => {
    route.signedIn = true;
    renderAt(pathname);
    expect(screen.getByTestId("site-stats").getAttribute("data-same-origin")).toBe("false");
  });
});

describe("shared player replay routes", () => {
  it.each([
    "/players/reaver-7a6b5c4d3e/replays",
    "/players/reaver-7a6b5c4d3e/replays/01JREPLAY",
    "/p/legacy-opaque-share-id/replays",
  ])("does not mount analytics on %s", (pathname) => {
    renderAt(pathname);

    expect(screen.getByTestId("route-content")).toBeTruthy();
    expect(screen.getByTestId("clerk-provider")).toBeTruthy();
      expect(screen.getByTestId("realtime-provider")).toBeTruthy();
    expect(screen.getByTestId("site-header")).toBeTruthy();
    expect(screen.getByTestId("site-footer")).toBeTruthy();
    expect(screen.getByTestId("cookie-banner")).toBeTruthy();
    expect(screen.queryByTestId("google-analytics")).toBeNull();
    expect(screen.getByTestId("service-worker")).toBeTruthy();
  });

  it.each(["/", "/app/replays", "/players/reaver/replays-archive"])(
    "keeps analytics mounted outside shared replay paths at %s",
    (pathname) => {
      renderAt(pathname);

      expect(screen.getByTestId("google-analytics")).toBeTruthy();
    },
  );
});

describe("analytics on excluded surfaces", () => {
  it.each([
    "/status",
    "/play/humdingers",
    "/admin/users",
    "/wrapped",
    "/career",
    "/overlay/secret-token",
    "/dock/secret-token",
    "/players/reaver-7a6b5c4d3e/replays",
  ])("silences a previously loaded Google tag on navigation to %s", (pathname) => {
    const disableFlag = `ga-disable-${GA_MEASUREMENT_ID}` as const;
    window.localStorage.setItem("sc2tools.analyticsConsent.v1", "granted");
    window.history.pushState({}, "", "/app");
    window[disableFlag] = false;

    const view = renderAt("/app");
    expect(screen.getByTestId("google-analytics").getAttribute("data-account-signals")).toBe("true");
    expect(window[disableFlag]).toBe(false);

    window.history.pushState({}, "", `${pathname}?tab=games`);
    route.pathname = pathname;
    view.rerender(
      <AppShell>
        <div data-testid="route-content" />
      </AppShell>,
    );

    expect(screen.queryByTestId("google-analytics")).toBeNull();
    expect(window[disableFlag]).toBe(true);
  });
});

describe("Skip to content", () => {
  const seatA = { id: "r".repeat(32), role: "a", key: "a".repeat(64) } as const;
  const otherRoom = { id: "o".repeat(32), role: "watch" } as const;
  const scrollIntoView = Element.prototype.scrollIntoView;
  const skipLink = () => screen.getByRole("link", { name: "Skip to content" });
  /** jsdom follows a link in one timer and reports the new hash in a second one. */
  async function linkFollowed() {
    for (let timer = 0; timer < 2; timer++) await act(() => new Promise<void>(resolve => { setTimeout(resolve, 0); }));
  }

  function namedRoom(name: string): Room {
    return {
      config: { format: 1, preset: "standard", maps: ["Alpha", "Bravo"], practice: false },
      rev: 1, expiresAt: 90_000, serverTime: 1, phase: "lobby", names: { a: name, b: "" }, ready: { a: false, b: false },
      score: { a: 0, b: 0 }, first: "a", turn: null, deadline: null, moves: [], order: [], winners: [],
    };
  }

  beforeAll(() => {
    Element.prototype.scrollIntoView = vi.fn();
    // A page runs the inline script of the root layout before React.
    const page = new DOMParser().parseFromString(renderToStaticMarkup(<RootLayout>{null}</RootLayout>), "text/html");
    page.head.querySelectorAll("script").forEach(script => Function(script.textContent ?? "")());
  });
  afterAll(() => { Element.prototype.scrollIntoView = scrollIntoView; });

  it.each(["/settings", "/match/room"])("moves to the content of %s and leaves the address alone", async pathname => {
    window.history.replaceState(null, "", pathname + "#data");
    renderAt(pathname);
    const main = screen.getByRole("main"), entries = window.history.length;
    const scroll = vi.spyOn(main, "scrollIntoView"), focus = vi.spyOn(main, "focus");
    fireEvent.click(skipLink());
    await linkFollowed();
    expect(window.location.pathname + window.location.hash).toBe(pathname + "#data");
    expect(window.history.length).toBe(entries);
    expect(document.activeElement).toBe(main);
    // The top of the content, where the browser goes. A plain focus() may stop elsewhere.
    expect(scroll).toHaveBeenCalledWith();
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    // Without JavaScript the same link still works as an ordinary anchor.
    expect(skipLink().getAttribute("href")).toBe("#" + main.id);
  });

  it("keeps a match room open, and a room link still switches to its room", async () => {
    vi.mocked(readRoom).mockImplementation(async id => namedRoom(id === seatA.id ? "First room" : "Second room"));
    window.history.replaceState(null, "", invitePath(seatA));
    renderAt("/match/room", <MatchRoom />);
    await screen.findByText("First room");
    fireEvent.click(skipLink());
    await linkFollowed();
    expect(screen.queryByRole("heading", { name: "Open a room link" })).toBeNull();
    expect(screen.getByText("First room")).toBeTruthy();
    expect(window.location.pathname + window.location.hash).toBe(invitePath(seatA));
    expect(document.activeElement).toBe(screen.getByRole("main"));

    window.location.hash = new URL(invitePath(otherRoom), window.location.origin).hash;
    expect(await screen.findByText("Second room")).toBeTruthy();
    expect(screen.queryByText("First room")).toBeNull();
  });

  // fireEvent returns false once a listener has kept the browser from acting on the click.
  it.each(["ctrlKey", "metaKey", "shiftKey", "altKey"])("leaves a click with %s to the browser", key => {
    renderAt("/match/room");
    expect(fireEvent.click(skipLink(), { [key]: true })).toBe(true);
  });

  it("leaves the click to the browser while the content has not arrived", () => {
    renderAt("/match/room");
    screen.getByRole("main").removeAttribute("id");
    expect(fireEvent.click(skipLink())).toBe(true);
  });

  it("leaves every other click alone", () => {
    renderAt("/match/room");
    expect(fireEvent.click(screen.getByTestId("route-content"))).toBe(true);
    expect(fireEvent.click(document)).toBe(true);
  });
});
