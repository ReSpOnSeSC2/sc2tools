/**
 * AnalyzerFrame — the onboarding gate on /app: the agent checklist vs the
 * zero-games choice (desktop agent | browser import) and background
 * Folder Sync only when browser import is enabled. Router, sockets, the
 * analyzer provider, the filter bar and the Folder Sync runner are MOCKS.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ComponentProps, ReactNode } from "react";
import { OnboardingChecklist } from "@/components/onboarding/OnboardingChecklist";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ browserImport: false, pathname: "/app" }));

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }), usePathname: () => mocks.pathname }));
vi.mock("next/dynamic", () => ({
  default: (loader: unknown) => {
    const source = String(loader);
    if (source.includes("FilterBar")) return function FilterBarMock() { return <div data-testid="filter-editor" />; };
    if (source.includes("OnboardingChecklist")) {
      return function LoadedChecklist(props: ComponentProps<typeof OnboardingChecklist>) {
        return <OnboardingChecklist {...props} />;
      };
    }
    if (source.includes("FolderSyncAutoRunner")) return function FolderSyncAutoRunnerMock() {
      return <div data-testid="folder-sync-auto-runner" />;
    };
    return () => null;
  },
}));
vi.mock("@clerk/nextjs", () => ({ useAuth: () => ({ getToken: async () => "token" }) }));
vi.mock("@/lib/clientApi", () => ({ apiCall: vi.fn() }));
vi.mock("@/components/AnalyzerProvider", () => ({ AnalyzerProvider: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock("@/components/analyzer/DoctorBanner", () => ({ DoctorBanner: () => null }));
vi.mock("@/components/SyncStatus", () => ({ SyncStatus: () => <div data-testid="sync-status" /> }));
vi.mock("@/components/analyzer/FilterBar", () => ({ FilterBar: () => <div data-testid="filter-editor" /> }));
vi.mock("@/components/analyzer/ActiveFilterChips", () => ({
  ActiveFilterChips: () => <div data-testid="active-filter-chips" />,
}));
vi.mock("@/components/imports/useImportStatus", () => ({
  useImportStatus: () => ({ job: null, active: false, pct: 0, etaSeconds: null, isLoading: false, refresh: vi.fn() }),
}));
vi.mock("@/lib/instant/useInstantImport", () => ({
  useInstantImport: () => ({ enabled: mocks.browserImport, mode: mocks.browserImport ? "all" : "off", loading: false }),
}));
vi.mock("@/lib/useUserSocket", () => ({ useUserSocket: vi.fn() }));

import { AnalyzerFrame, onboardingView, type DashboardMe } from "../AnalyzerFrame";
import { TodayToolbar } from "../AnalyzerControls";

const NEW_USER: DashboardMe = { userId: "u1", source: "cloud", games: { total: 0, latest: null }, agentPaired: false };

beforeEach(() => {
  mocks.browserImport = false;
  mocks.pathname = "/app";
  window.localStorage.clear();
});

afterEach(cleanup);

describe("onboardingView", () => {
  it("shows both options to a new account that has not started the agent path", () => {
    expect(onboardingView(NEW_USER, true)).toEqual({ checklist: false, noGamesYet: true });
  });

  it("keeps the checklist for the agent path and when browser import is off", () => {
    expect(onboardingView(NEW_USER, false)).toEqual({ checklist: true, noGamesYet: false });
    expect(onboardingView({ ...NEW_USER, agentPaired: true }, true)).toEqual({ checklist: true, noGamesYet: false });
    const started = { ...NEW_USER, onboarding: { downloadStartedAt: "2026-09-01T00:00:00Z" } };
    expect(onboardingView(started, true)).toEqual({ checklist: true, noGamesYet: false });
  });

  it("gets out of the way once games exist", () => {
    const withGames: DashboardMe = { ...NEW_USER, games: { total: 3, latest: null } };
    expect(onboardingView(withGames, true)).toEqual({ checklist: false, noGamesYet: false });
  });
});

describe("AnalyzerFrame", () => {
  it("groups Today controls and remembers whether the filter editor is open", () => {
    const me = { ...NEW_USER, games: { total: 3, latest: null } };
    const view = render(<AnalyzerFrame me={me}><TodayToolbar suggestions={<button>You&apos;re all set</button>} /></AnalyzerFrame>);
    const toolbar = screen.getByRole("region", { name: "Today controls" });
    expect(toolbar.contains(screen.getByTestId("sync-status"))).toBe(true);
    expect(toolbar.contains(screen.getByRole("button", { name: "You're all set" }))).toBe(true);
    expect(screen.queryByTestId("filter-editor")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Filters/ }));
    expect(screen.getByText("Filters shape the analysis sections. Today shows your live session.")).toBeTruthy();
    expect(screen.getByTestId("active-filter-chips")).toBeTruthy();
    expect(screen.getByTestId("filter-editor")).toBeTruthy();
    view.unmount(); render(<AnalyzerFrame me={me}><TodayToolbar /></AnalyzerFrame>);
    expect(screen.getByTestId("filter-editor")).toBeTruthy();
  });
  it("does not show filter controls or scope chips on Arcade", () => {
    mocks.pathname = "/app/arcade";
    render(<AnalyzerFrame me={{ ...NEW_USER, games: { total: 3, latest: null } }}>PAGE</AnalyzerFrame>);
    expect(screen.queryByTestId("filter-editor")).toBeNull();
    expect(screen.queryByTestId("active-filter-chips")).toBeNull();
  });
  it("renders the side-by-side choice for a new browser-import account", () => {
    mocks.browserImport = true;
    render(<AnalyzerFrame me={NEW_USER}>PAGE</AnalyzerFrame>);
    expect(screen.getByRole("link", { name: "Install the desktop agent" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Import in your browser — no download" })).toBeTruthy();
    expect(screen.queryByTestId("onboarding-checklist")).toBeNull();
    expect(screen.queryByText("PAGE")).toBeNull();
    expect(screen.getByTestId("folder-sync-auto-runner")).toBeTruthy();
  });

  it("keeps the agent checklist, and no Folder Sync, with browser import off", () => {
    render(<AnalyzerFrame me={NEW_USER}>PAGE</AnalyzerFrame>);
    expect(screen.getByTestId("onboarding-checklist")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Import in your browser — no download" })).toBeNull();
    expect(screen.queryByTestId("folder-sync-auto-runner")).toBeNull();
  });

  it("renders the section once games exist", () => {
    render(<AnalyzerFrame me={{ ...NEW_USER, agentPaired: true, games: { total: 5, latest: null } }}>PAGE</AnalyzerFrame>);
    expect(screen.getByText("PAGE")).toBeTruthy();
  });

  it("shows the Active filters row under the filter bar on every analyzer route", () => {
    const me = { ...NEW_USER, agentPaired: true, games: { total: 5, latest: null } };
    for (const pathname of ["/app/opponents", "/app/opponents/123", "/app/strategies"]) {
      mocks.pathname = pathname;
      render(<AnalyzerFrame me={me}>PAGE</AnalyzerFrame>);
      expect(screen.getByTestId("active-filter-chips"), pathname).toBeTruthy();
      cleanup();
    }
  });

  it("marks the browser session on mount, so Today stops applying the default tab", () => {
    document.cookie = "sc2_app_session=; Max-Age=0; Path=/";
    expect(document.cookie).not.toContain("sc2_app_session=1");
    mocks.pathname = "/app/maps";
    render(<AnalyzerFrame me={{ ...NEW_USER, agentPaired: true, games: { total: 5, latest: null } }}>PAGE</AnalyzerFrame>);
    expect(document.cookie).toContain("sc2_app_session=1");
  });

  it("leaves the Active filters row off the single-game page", () => {
    mocks.pathname = "/app/game/abc";
    render(<AnalyzerFrame me={{ ...NEW_USER, agentPaired: true, games: { total: 5, latest: null } }}>PAGE</AnalyzerFrame>);
    expect(screen.getByText("PAGE")).toBeTruthy();
    expect(screen.queryByTestId("active-filter-chips")).toBeNull();
  });
});
