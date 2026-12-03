import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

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
    <div data-testid="app-chrome">{children}</div>
  ),
}));

import { AppShell } from "./AppShell";
import { GA_MEASUREMENT_ID } from "@/lib/analytics/consent";

function renderAt(pathname: string | null) {
  route.pathname = pathname;
  return render(
    <AppShell>
      <div data-testid="route-content" />
    </AppShell>,
  );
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
