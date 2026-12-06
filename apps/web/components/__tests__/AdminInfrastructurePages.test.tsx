import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { AdminDatabaseStorage } from "@/app/admin/components/AdminDatabaseStorage";
import AdminHealthPage from "@/app/admin/health/page";

const useApiMock = vi.fn();

vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({ userId: "admin-fixture" }),
}));

vi.mock("@/lib/clientApi", () => ({
  useApi: (...args: unknown[]) => useApiMock(...args),
}));

vi.mock("@/app/admin/components/useAdminEventsSocket", () => ({
  useAdminEventsSocket: () => undefined,
}));

vi.mock("@/app/admin/components/DonationLedgerCard", () => ({ DonationLedgerCard: () => null }));

vi.mock("@/app/admin/components/BackgroundJobs",()=>({BackgroundJobs:()=> <section><h2>Background jobs</h2></section>}));

afterEach(() => {
  cleanup();
  useApiMock.mockReset();
});

const HEALTH = {
  mongo: {
    ok: true,
    latencyMs: 12,
    error: null,
    storage: {
      logicalDataBytes: 3_000_000_000,
      allocatedDocumentBytes: 3_500_000_000,
      allocatedIndexBytes: 454_452_070,
      allocatedTotalBytes: 3_954_452_070,
      scope: "sc2tools_database_only",
      measuredAt: "2026-08-11T17:00:00.000Z",
    },
    pricing: {
      monthlyPlanningEstimateUsd: 56.94,
      includedInSiteFixedMonthlyEquivalent: true,
      estimate: true,
      basis: "repo_budget_assumption",
    },
    atlas: {
      configured: true,
      available: true,
      measuredAt: "2026-08-11T17:01:00.000Z",
      cluster: {
        tier: "M10",
        provider: "GCP",
        region: "WESTERN_US",
        provisionedDiskGb: 10,
        autoExpandStorage: true,
        diskUsedBytes: 3_954_452_070,
        diskCapacityBytes: 10_632_560_640,
        diskMeasuredAt: "2026-08-11T16:55:00.000Z",
        clusterName: "must-never-render",
        hostname: "hidden.example.test",
      },
      billing: {
        available: true,
        cycleStart: "2026-08-01T00:00:00.000Z",
        cycleEnd: "2026-09-01T00:00:00.000Z",
        postedThrough: "2026-08-10T00:00:00.000Z",
        postedCycleCents: 2_859,
        categoryCents: {
          compute: 2_500,
          storage: 300,
          transfer: 59,
          other: 0,
        },
        projectedMonthlyRunRateCents: 8_863,
        projectedMonthlyRunRateUsd: 88.63,
        clusterPostedGrossUsd: 30,
        clusterPostedDiscountUsd: 1.41,
        clusterPostedNetUsd: 28.59,
        lineItemCount: 8,
        currency: "USD",
        source: "atlas_pending_invoice",
        lagDaysApprox: 1,
        errorCode: null,
      },
      credential: {
        expiresAt: "2026-08-23T00:00:00.000Z",
        daysRemaining: 12,
        expiringSoon: true,
      },
      errorCode: null,
      projectId: "must-never-render-project",
    },
  },
  cloudflareAnalytics: {
    configured: true,
    available: true,
    stale: false,
    asOf: "2026-08-11T16:40:00.000Z",
    errorCode: null,
    accountId: "must-never-render-account",
  },
  uptime: {
    startedAt: "2026-08-11T12:00:00.000Z",
    uptimeSeconds: 18_000,
  },
  runtime: {
    nodeVersion: "v22.1.0",
    gameDetailsStore: "r2",
    replayFilesStore: "r2",
    infrastructureCostsConfigured: true,
  },
} as const;

const INFRASTRUCTURE = {
  asOf: "2026-08-11T17:02:00.000Z",
  overallStatus: "watch",
  providers: {
    cloudflare: {
      configured: true,
      available: true,
      stale: false,
      status: "healthy",
      measuredAt: "2026-08-11T16:40:00.000Z",
      errorCode: null,
      usage: {
        verifiedOriginalReplays: 6_567,
        storedBytes: 626_577_971,
        objectCount: 13_134,
        includes: "originals_and_analysis",
        billingCycleStart: "2026-08-01T00:00:00.000Z",
        classARequests: 42_000,
        classBRequests: 107_000,
        unknownRequests: 0,
      },
      cost: {
        currency: "USD",
        estimate: true,
        storageMonthlyRunRateUsd: 0.04,
        classAThisCycleUsd: 0.01,
        classBThisCycleUsd: 0,
        estimatedCurrentMonthlyUsd: 0.05,
      },
    },
    mongo: {
      configured: true,
      available: true,
      monitoringAvailable: true,
      stale: false,
      status: "watch",
      measuredAt: "2026-08-11T17:01:00.000Z",
      errorCode: null,
      appData: {
        logicalDataBytes: 3_000_000_000,
        allocatedDocumentBytes: 3_500_000_000,
        allocatedIndexBytes: 454_452_070,
        allocatedTotalBytes: 3_954_452_070,
        scope: "sc2tools_database_only",
        measuredAt: "2026-08-11T17:00:00.000Z",
      },
      cluster: {
        tier: "m10",
        provisionedDiskGb: 10,
        diskUsedBytes: 3_954_452_070,
        diskCapacityBytes: 10_632_560_640,
        diskUtilizationPercent: 37.2,
        diskMeasuredAt: "2026-08-11T16:55:00.000Z",
        autoExpandStorage: true,
        performance: {
          scope: "cluster_electable_processes_worst_case",
          processCount: 2,
          expectedProcessCount: 3,
          complete: false,
          windowMinutes: 60,
          sustainedWindowMinutes: 15,
          measuredAt: "2026-08-11T16:55:00.000Z",
          cpu: {
            averagePercent: 22.5,
            peakPercent: 44.1,
            latestPercent: 20.2,
            sampleCount: 12,
          },
          cache: {
            averagePercent: 58.1,
            peakPercent: 70.4,
            latestPercent: 59.2,
            sampleCount: 12,
          },
          connections: {
            average: 12,
            peak: 18,
            latest: 14,
            sampleCount: 12,
          },
        },
      },
      credential: {
        expiresAt: "2026-08-23T00:00:00.000Z",
        daysRemaining: 12,
        expiringSoon: true,
      },
      cost: {
        currency: "USD",
        estimate: true,
        pricingMode: "atlas_projected",
        planningMonthlyUsd: 56.94,
        projectedMonthlyUsd: 88.63,
        postedCycleUsd: 28.59,
        postedThrough: "2026-08-10T00:00:00.000Z",
      },
    },
    render: {
      configured: true,
      available: true,
      stale: false,
      status: "healthy",
      measuredAt: "2026-08-11T16:58:00.000Z",
      errorCode: null,
      service: {
        plan: "starter",
        instanceCount: 1,
        suspended: false,
        autoscalingEnabled: false,
      },
      metrics: {
        windowMinutes: 60,
        resolutionSeconds: 300,
        measuredAt: "2026-08-11T16:58:00.000Z",
        cpu: {
          averagePercent: 18.2,
          peakPercent: 41.5,
          latestPercent: 17.9,
          sampleCount: 12,
        },
        memory: {
          averagePercent: 52.4,
          peakPercent: 61.8,
          latestPercent: 53.1,
          sampleCount: 12,
        },
      },
      cost: {
        currency: "USD",
        estimate: true,
        monthlyPlanningUsd: 7,
        basis: "operator_configured",
      },
    },
  },
  advisories: [
    {
      provider: "mongo",
      level: "watch",
      code: "atlas_credential_expiring",
      title: "Rotate the Atlas credential soon",
      message: "The Atlas service-account secret expires in 12 days.",
      action: "Create a replacement secret and update Render before monitoring stops.",
      metric: "credential_days_remaining",
      value: 12,
      threshold: 30,
    },
  ],
  thresholds: {
    mongo: {
      disk: { watch: 65, upgrade: 80 },
      cpuAverage: { watch: 60, upgrade: 75 },
      cpuPeak: { watch: 80, upgrade: 90 },
      cacheAverage: { watch: 75, upgrade: 90 },
      cachePeak: { watch: 90, upgrade: 95 },
    },
    render: {
      cpuAverage: { watch: 60, upgrade: 75 },
      cpuPeak: { watch: 80, upgrade: 90 },
      memoryAverage: { watch: 65, upgrade: 80 },
      memoryPeak: { watch: 85, upgrade: 95 },
    },
  },
} as const;

describe("admin infrastructure health", () => {
  it("shows safe R2, Mongo, Atlas billing, and credential diagnostics", () => {
    useApiMock.mockImplementation((path: string) => {
      return {
        data: path === "/v1/admin/infrastructure" ? INFRASTRUCTURE : HEALTH,
        error: null,
        isLoading: false,
      };
    });

    const { container } = render(<AdminHealthPage />);

    expect(useApiMock).toHaveBeenCalledWith("/v1/admin/health", {
      refreshInterval: 30_000,
    });
    expect(useApiMock).toHaveBeenCalledWith("/v1/admin/infrastructure", {
      refreshInterval: 5 * 60_000,
    });
    const replayStore = screen.getByText("Original replay store").closest("section");
    expect(replayStore).not.toBeNull();
    expect(within(replayStore!).getByText("Cloudflare R2")).toBeTruthy();
    const cloudflare = screen.getByRole("heading", { name: "Cloudflare R2" }).closest("section");
    expect(cloudflare).not.toBeNull();
    expect(within(cloudflare!).getByText("$0.05/mo")).toBeTruthy();
    expect(within(cloudflare!).getByText("627 MB")).toBeTruthy();
    expect(within(cloudflare!).getByText(/6,567 originals · 13,134 objects/)).toBeTruthy();

    const mongo = screen.getByRole("heading", { name: "MongoDB Atlas" }).closest("section");
    expect(mongo).not.toBeNull();
    expect(within(mongo!).getByText("M10")).toBeTruthy();
    expect(within(mongo!).getByText("37.2%")).toBeTruthy();
    expect(within(mongo!).getByText(/3.68 GiB \/ 9.90 GiB/)).toBeTruthy();
    expect(within(mongo!).getByText(/2\/3 nodes measured/)).toBeTruthy();
    expect(within(mongo!).getByText(/CPU and cache coverage is partial/)).toBeTruthy();
    expect(screen.getByText("$88.63/mo")).toBeTruthy();
    expect(within(mongo!).getByText(/\$28\.59 posted this cycle/)).toBeTruthy();

    const renderCard = screen.getByRole("heading", { name: "Render API" }).closest("section");
    expect(renderCard).not.toBeNull();
    expect(within(renderCard!).getByText("Starter")).toBeTruthy();
    expect(within(renderCard!).getByText("$7.00/mo")).toBeTruthy();

    expect(screen.getByText("Rotate the Atlas credential soon")).toBeTruthy();
    expect(screen.getByText(/12 days observed · 30 days watch line/)).toBeTruthy();
    expect(screen.getByText(/Provider usage costs are estimates/i)).toBeTruthy();

    const rendered = container.textContent || "";
    expect(rendered).not.toContain("must-never-render");
    expect(rendered).not.toContain("hidden.example.test");
  });

  it("shows Vercel Pro pricing independently of unavailable provider monitoring", () => {
    useApiMock.mockImplementation((path: string) =>
      path === "/v1/admin/infrastructure"
        ? { data: null, error: "Provider snapshot unavailable", isLoading: false }
        : { data: HEALTH, error: null, isLoading: false },
    );

    render(<AdminHealthPage />);

    expect(screen.getByText("Capacity monitoring is unavailable")).toBeTruthy();
    const vercelCard = within(
      screen.getByRole("heading", { name: "Vercel Pro" }).closest("section")!,
    );
    expect(vercelCard.getByText("Platform fee")).toBeTruthy();
    expect(vercelCard.getByText("Included usage credit")).toBeTruthy();
    expect(vercelCard.getAllByText("$20.00/mo")).toHaveLength(2);
    expect(vercelCard.getByText("Usage-based")).toBeTruthy();
  });

  it("labels stale and unavailable provider values instead of inventing them", () => {
    useApiMock.mockImplementation((path: string) => {
      if (path === "/v1/admin/infrastructure") {
        return {
          data: {
            ...INFRASTRUCTURE,
            providers: {
              cloudflare: {
                ...INFRASTRUCTURE.providers.cloudflare,
                stale: true,
              },
              mongo: {
                ...INFRASTRUCTURE.providers.mongo,
                monitoringAvailable: false,
                cluster: null,
                cost: {
                  ...INFRASTRUCTURE.providers.mongo.cost,
                  pricingMode: "planning_fallback",
                  projectedMonthlyUsd: null,
                  postedCycleUsd: null,
                  postedThrough: null,
                },
              },
              render: {
                ...INFRASTRUCTURE.providers.render,
                available: false,
                service: null,
                metrics: null,
                cost: null,
              },
            },
          },
          error: null,
          isLoading: false,
        };
      }
      return { data: HEALTH, error: null, isLoading: false };
    });

    render(<AdminHealthPage />);

    const cloudflare = screen.getByRole("heading", { name: "Cloudflare R2" }).closest("section");
    expect(cloudflare).not.toBeNull();
    expect(within(cloudflare!).getByText("Stale")).toBeTruthy();
    expect(within(cloudflare!).getByText(/Last-good snapshot/)).toBeTruthy();

    const mongo = screen.getByRole("heading", { name: "MongoDB Atlas" }).closest("section");
    expect(mongo).not.toBeNull();
    expect(within(mongo!).getByText("$56.94/mo")).toBeTruthy();
    expect(within(mongo!).getByText(/Atlas capacity monitoring unavailable/)).toBeTruthy();

    const renderCard = screen.getByRole("heading", { name: "Render API" }).closest("section");
    expect(renderCard).not.toBeNull();
    expect(within(renderCard!).getAllByText("Unavailable").length).toBeGreaterThan(0);
    expect(within(renderCard!).getByText("Live provider metrics unavailable")).toBeTruthy();
  });

  it("shows Atlas Flex storage against its allowance instead of missing disk and CPU metrics", () => {
    const flexMongo = {
      ...INFRASTRUCTURE.providers.mongo,
      status: "healthy",
      cluster: {
        tier: "flex",
        flexStorage: {
          usedBytes: 2_247_000_000,
          limitBytes: 5_000_000_000,
          utilizationPercent: 44.9,
          scope: "all_databases",
          databaseCount: 8,
        },
        provisionedDiskGb: 5,
        diskUsedBytes: null,
        diskCapacityBytes: null,
        diskUtilizationPercent: null,
        diskMeasuredAt: null,
        autoExpandStorage: false,
        performance: null,
      },
      cost: {
        ...INFRASTRUCTURE.providers.mongo.cost,
        pricingMode: "planning_fallback",
        planningMonthlyUsd: 8,
        projectedMonthlyUsd: null,
      },
    };
    useApiMock.mockImplementation((path: string) => ({
      data: path === "/v1/admin/infrastructure"
        ? { ...INFRASTRUCTURE, providers: { ...INFRASTRUCTURE.providers, mongo: flexMongo } }
        : HEALTH,
      error: null,
      isLoading: false,
    }));

    render(<AdminHealthPage />);

    const mongo = screen.getByRole("heading", { name: "MongoDB Atlas" }).closest("section");
    expect(mongo).not.toBeNull();
    expect(within(mongo!).getByText("FLEX")).toBeTruthy();
    expect(within(mongo!).getByText("Flex base price")).toBeTruthy();
    expect(within(mongo!).getByText("$8.00/mo")).toBeTruthy();
    expect(within(mongo!).getByText(/backups and data transfer included/)).toBeTruthy();
    expect(within(mongo!).getByText("Flex storage")).toBeTruthy();
    expect(within(mongo!).getByText("44.9%")).toBeTruthy();
    // Decimal units, like Atlas's "5 GB" Flex allowance.
    expect(within(mongo!).getByText(/2\.25 GB of 5\.00 GB · all 8 databases on the cluster \(documents \+ indexes\)/)).toBeTruthy();
    expect(within(mongo!).getByText(/does not report host CPU or cache metrics for Flex/)).toBeTruthy();
    expect(within(mongo!).queryByText("Provider disk metric unavailable")).toBeNull();
    expect(within(mongo!).queryByText(/storage auto-expand/)).toBeNull();
  });

  it("labels a Flex storage figure covering only the SC2 Tools database as a lower bound", () => {
    const mongoProvider = INFRASTRUCTURE.providers.mongo;
    const partialMongo = {
      ...mongoProvider,
      status: "watch",
      cluster: {
        tier: "flex",
        flexStorage: {
          usedBytes: 2_247_000_000,
          limitBytes: 5_000_000_000,
          utilizationPercent: 44.9,
          scope: "sc2tools_database_only",
          databaseCount: null,
        },
        provisionedDiskGb: 5,
        diskUsedBytes: null,
        diskCapacityBytes: null,
        diskUtilizationPercent: null,
        diskMeasuredAt: null,
        autoExpandStorage: false,
        performance: null,
      },
    };
    useApiMock.mockImplementation((path: string) => ({
      data: path === "/v1/admin/infrastructure"
        ? { ...INFRASTRUCTURE, providers: { ...INFRASTRUCTURE.providers, mongo: partialMongo } }
        : HEALTH,
      error: null,
      isLoading: false,
    }));

    render(<AdminHealthPage />);

    const mongo = screen.getByRole("heading", { name: "MongoDB Atlas" }).closest("section");
    expect(within(mongo!).getByText(/SC2 Tools database only \(documents \+ indexes\); other databases also count, so the cluster total may be higher/)).toBeTruthy();
  });
});

const FIVE_MINUTES_MS = 5 * 60_000;

/** Render Admin Health with `runtime.replayFilesBrowserUpload` set; the backup card or null. */
function renderWithBrowserUpload(browserUpload: unknown): HTMLElement | null {
  const health = { ...HEALTH, runtime: { ...HEALTH.runtime, replayFilesBrowserUpload: browserUpload } };
  useApiMock.mockImplementation((path: string) => ({
    data: path === "/v1/admin/infrastructure" ? INFRASTRUCTURE : health,
    error: null,
    isLoading: false,
  }));
  render(<AdminHealthPage />);
  return screen.queryByText("Browser replay backup")?.closest("section") ?? null;
}

function dotClass(card: HTMLElement): string {
  return card.querySelector("span[aria-hidden]")?.className ?? "";
}

describe("admin browser replay backup card: ready and needs setup", () => {
  it("shows a verified rule as ready (green) with when it was checked", () => {
    const checkedAt = new Date(Date.now() - FIVE_MINUTES_MS).toISOString();
    const card = renderWithBrowserUpload({ status: "ready", checkedAt, configuredAt: checkedAt });
    expect(card).not.toBeNull();
    expect(within(card!).getByText("Ready")).toBeTruthy();
    expect(within(card!).getByText("Browsers can back up original replays to R2")).toBeTruthy();
    expect(within(card!).getByText("checked 5m ago")).toBeTruthy();
    expect(dotClass(card!)).toContain("bg-success");
    const replayStore = screen.getByText("Original replay store").closest("section");
    expect(replayStore?.nextElementSibling).toBe(card);
  });

  it("explains a key without bucket permissions in plain words (amber)", () => {
    const card = renderWithBrowserUpload({
      status: "no_permission",
      checkedAt: new Date().toISOString(),
      detail: "The R2 key can't change bucket settings",
    });
    expect(within(card!).getByText("Needs setup")).toBeTruthy();
    expect(within(card!).getByText(
      'The R2 key can\'t change bucket settings. Add the upload rule in Cloudflare — see docs/instant-analysis.md, "Browser replay backup"',
    )).toBeTruthy();
    expect(dotClass(card!)).toContain("bg-warning");
  });

  it("shows a missing rule as needing setup, with the server's reason", () => {
    const card = renderWithBrowserUpload({
      status: "missing_cors",
      checkedAt: new Date().toISOString(),
      detail: "Automatic setup is off (R2_BROWSER_CORS_AUTO)",
    });
    expect(within(card!).getByText("Needs setup")).toBeTruthy();
    expect(within(card!).getByText(/R2 refused the browser check from this site/)).toBeTruthy();
    expect(within(card!).getByText("Automatic setup is off (R2_BROWSER_CORS_AUTO)")).toBeTruthy();
    expect(dotClass(card!)).toContain("bg-warning");
  });
});

describe("admin browser replay backup card: failed, neutral and unreported", () => {
  it("shows a failed check with its detail (amber)", () => {
    const card = renderWithBrowserUpload({
      status: "error",
      checkedAt: new Date().toISOString(),
      detail: "The browser check timed out after 5 s",
    });
    expect(within(card!).getByText("Check failed")).toBeTruthy();
    expect(within(card!).getByText("The browser check timed out after 5 s")).toBeTruthy();
    expect(dotClass(card!)).toContain("bg-warning");
  });

  it.each([
    ["disabled", "Off"],
    ["unknown", "Checking…"],
    ["checking", "Checking…"],
  ])("shows %s as a neutral %s without a check time", (status, primary) => {
    const card = renderWithBrowserUpload({ status, checkedAt: null });
    expect(within(card!).getByText(primary)).toBeTruthy();
    expect(within(card!).queryByText(/^checked /)).toBeNull();
    expect(dotClass(card!)).toContain("bg-text-dim");
  });

  it("hides itself when the API does not report the status", () => {
    expect(renderWithBrowserUpload(undefined)).toBeNull();
    cleanup();
    expect(renderWithBrowserUpload({ status: "sideways" })).toBeNull();
  });
});

describe("admin database backups card", () => {
  it("sits between provider costs and operational health", () => {
    const backups = {
      asOf: new Date().toISOString(),
      thresholds: { freshMaxHours: 26, agingMaxHours: 50 },
      atlas: {
        configured: true,
        available: true,
        stale: false,
        checkedAt: new Date().toISOString(),
        errorCode: null,
        freshness: "fresh",
        ageHours: 4,
        lastSnapshotAt: new Date(Date.now() - 4 * 60 * 60_000).toISOString(),
        latestStatus: "completed",
        completedSnapshotCount: 30,
        nextSnapshotAt: null,
        retention: [],
        cloudBackupEnabled: true,
        pointInTime: { enabled: false, windowDays: null },
        clusterName: "must-never-render",
      },
      inApp: { snapshotCount: 3, userCount: 2, newestAt: null, storageBytes: 0 },
    };
    useApiMock.mockImplementation((path: string) => ({
      data: path === "/v1/admin/infrastructure"
        ? INFRASTRUCTURE
        : path === "/v1/admin/backups" ? backups : HEALTH,
      error: null,
      isLoading: false,
      mutate: vi.fn(),
    }));

    const { container } = render(<AdminHealthPage />);

    expect(useApiMock).toHaveBeenCalledWith("/v1/admin/backups", {
      refreshInterval: 5 * 60_000,
    });
    const providers = screen.getByRole("heading", { name: "Provider costs & capacity" });
    const backupsHeading = screen.getByRole("heading", { name: "Database backups" });
    const operational = screen.getByRole("heading", { name: "Operational health" });
    expect(providers.compareDocumentPosition(backupsHeading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(backupsHeading.compareDocumentPosition(operational) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText("4 h ago")).toBeTruthy();
    expect(screen.getByText("Off")).toBeTruthy();
    expect(container.textContent || "").not.toContain("must-never-render");
  });
});

describe("admin database storage", () => {
  it("separates whole app dbStats and the planning estimate from collections", () => {
    useApiMock.mockImplementation((path: string | null) => {
      if (path === "/v1/admin/storage-summary") return { data: { dataBytes: 5_500_000, indexBytes: 500_000, collectionCount: 1 } };
      if (path !== "/v1/admin/storage-stats") return { data: undefined };
      return {
        data: {
          totalDocs: 10,
          totalDataBytes: 4_000_000,
          totalStorageBytes: 3_000_000,
          totalIndexBytes: 500_000,
          collections: [
            {
              name: "games",
              count: 10,
              avgObjSize: 400_000,
              storageSize: 3_000_000,
              totalSize: 4_000_000,
              indexSize: 500_000,
            },
          ],
          database: {
            available: true,
            appData: {
              logicalDataBytes: 5_500_000,
              allocatedDocumentBytes: 4_000_000,
              allocatedIndexBytes: 500_000,
              allocatedTotalBytes: 4_500_000,
              scope: "sc2tools_database_only",
              measuredAt: "2026-08-11T17:00:00.000Z",
            },
            pricing: {
              monthlyPlanningEstimateUsd: 56.94,
              includedInSiteFixedMonthlyEquivalent: true,
              estimate: true,
              basis: "repo_budget_assumption",
            },
          },
        },
        error: null,
        isLoading: false,
      };
    });

    render(<AdminDatabaseStorage />);
    const details = screen.getByText("Database storage").closest("details")!;
    details.open = true;
    fireEvent(details, new Event("toggle"));

    expect(screen.getByText("Application database footprint")).toBeTruthy();
    expect(screen.getByText("5.50 MB")).toBeTruthy();
    expect(screen.getByText("4.50 MB")).toBeTruthy();
    expect(screen.getByText("$56.94/mo")).toBeTruthy();
    expect(screen.getByText(/repository planning estimate/i)).toBeTruthy();
    expect(screen.getByText(/not Atlas disk capacity/i)).toBeTruthy();
    expect(screen.getByText("Tracked collection totals")).toBeTruthy();
  });
});
