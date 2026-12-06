import { afterEach, expect, test, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

const getInfrastructureCostsMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/infrastructureCosts", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("@/lib/infrastructureCosts")
  >();
  return {
    ...actual,
    getInfrastructureCosts: (...args: unknown[]) =>
      getInfrastructureCostsMock(...args),
  };
});

import { monthlyCostSummary } from "@/lib/infrastructureCosts";
import DonatePage from "@/app/donate/page";

const COSTS = {
  asOf: "2026-08-11T16:30:00.000Z",
  stale: false,
  estimate: true,
  archive: {
    verifiedOriginalReplays: 12_345,
    r2StoredBytes: 12_340_000_000,
    r2ObjectCount: 24_700,
    includes: "originals_and_analysis",
  },
  r2: {
    cycleStart: "2026-08-01T00:00:00.000Z",
    classARequests: 42_000,
    classBRequests: 7_000,
    unknownRequests: 0,
    estimatedCostUsd: {
      storageRunRate: 0.045,
      classAThisCycle: 0,
      classBThisCycle: 0,
      currentMonthly: 0.045,
    },
  },
  mongo: {
    appData: {
      logicalDataBytes: 1_200_000_000,
      allocatedDocumentBytes: 520_000_000,
      allocatedIndexBytes: 80_000_000,
      allocatedTotalBytes: 600_000_000,
      measuredAt: "2026-08-11T16:29:00.000Z",
      scope: "sc2tools_database_only",
    },
    atlas: {
      available: true,
      cluster: {
        tier: "M10",
        provisionedDiskGb: 10,
        diskUsedBytes: 3_954_452_070,
        diskCapacityBytes: 10_632_560_640,
        diskMeasuredAt: "2026-08-11T16:25:00.000Z",
        autoExpandStorage: true,
      },
      billing: {
        available: true,
        cycleStart: "2026-08-01T00:00:00.000Z",
        cycleEnd: "2026-09-01T00:00:00.000Z",
        postedThrough: "2026-08-10T23:59:59.000Z",
        postedCycleCents: 2_000,
        categoryCents: {
          compute: 1_800,
          storage: 200,
          transfer: 0,
          other: 0,
        },
        projectedMonthlyRunRateUsd: 60,
      },
    },
    planning: { monthlyUsd: 8 },
  },
  site: {
    nonMongoFixedMonthlyUsd: 28.25,
    vercelFixedMonthlyUsd: 20,
    pricingMode: "atlas_projected",
    estimatedCurrentMonthlyTotalUsd: 88.295,
  },
} as const;

afterEach(() => {
  cleanup();
  getInfrastructureCostsMock.mockReset();
});

test("separates live usage, posted Atlas charges, and the projected run rate", async () => {
  getInfrastructureCostsMock.mockResolvedValue(COSTS);

  render(await DonatePage());

  expect(screen.getByText("Estimated monthly run rate")).toBeTruthy();
  expect(screen.getAllByText(/12\.3 GB stored/).length).toBeGreaterThan(0);
  expect(screen.getAllByText(/12,345 verified original replays/).length)
    .toBeGreaterThan(0);
  expect(screen.getByText(/\$28\.25 non-Mongo fixed \+ \$60\.00 projected Atlas \+ \$0\.05 R2 estimate/))
    .toBeTruthy();
  expect(screen.getAllByText(/\$88\.30/).length).toBeGreaterThan(0);
  expect(screen.getByText("Vercel Pro — Next.js website")).toBeTruthy();
  expect(screen.getByText("$20.00/mo")).toBeTruthy();
  expect(screen.getByText("$20 monthly usage credit included")).toBeTruthy();
  expect(screen.getByText(/usage beyond the included credit can incur additional charges, which are excluded from the estimate/i))
    .toBeTruthy();
  expect(screen.getByText("Atlas charges posted this cycle")).toBeTruthy();
  expect(screen.getAllByText(/\$20\.00/).length).toBeGreaterThan(0);
  expect(screen.getAllByText(/3\.68 GiB of 9\.90 GiB/).length)
    .toBeGreaterThan(0);
  expect(screen.getByText(/572 MiB allocated/)).toBeTruthy();
  expect(screen.getByText(/compute \$18\.00, storage and backups \$2\.00/))
    .toBeTruthy();
  expect(screen.queryByText(/not (?:a |an )?(?:full-month )?invoice/i))
    .toBeNull();
  expect(screen.queryByText(
    /1,000 members|10,000 replays|10 million|994 GB|\$130/i,
  ))
    .toBeNull();
  expect(screen.getByText(/dashboard and invoice remain authoritative/i))
    .toBeTruthy();
  // The row names the tier Atlas reports.
  expect(screen.getByText("MongoDB Atlas — M10")).toBeTruthy();
  expect(screen.queryByText("MongoDB Atlas — Flex")).toBeNull();
});

test("says when the Flex run rate is the base price rather than a projection", async () => {
  getInfrastructureCostsMock.mockResolvedValue({
    ...COSTS,
    mongo: {
      ...COSTS.mongo,
      atlas: {
        available: true,
        cluster: {
          tier: "FLEX",
          provisionedDiskGb: 5,
          diskUsedBytes: null,
          diskCapacityBytes: null,
          diskMeasuredAt: null,
          autoExpandStorage: false,
        },
        billing: {
          ...COSTS.mongo.atlas.billing,
          postedCycleCents: 36,
          categoryCents: { compute: 36, storage: 0, transfer: 0, other: 0 },
          projectedMonthlyRunRateUsd: 8.18,
          projectionBasis: "flex_base_price",
        },
      },
    },
  });

  render(await DonatePage());

  expect(screen.getByText(/\$8\.18 monthly Atlas run rate is Atlas Flex's minimum for this billing cycle, because the charges posted so far/))
    .toBeTruthy();
  expect(screen.queryByText(/run rate is a projection from posted charges/)).toBeNull();
});

test("adds live R2 to the planning baseline when Atlas billing is unavailable", async () => {
  getInfrastructureCostsMock.mockResolvedValue({
    ...COSTS,
    mongo: {
      ...COSTS.mongo,
      atlas: {
        available: false,
        cluster: null,
        billing: null,
      },
    },
    site: {
      ...COSTS.site,
      pricingMode: "planning_fallback",
      estimatedCurrentMonthlyTotalUsd: 36.295,
    },
  });

  render(await DonatePage());

  expect(screen.getByText(/planning fallback \+ live R2 estimate: \$36\.25 \+ \$0\.05 R2/))
    .toBeTruthy();
  expect(screen.getAllByText(/\$36\.30/).length).toBeGreaterThan(0);
  expect(screen.getByText(/instead of claiming a zero charge/i)).toBeTruthy();
  // No live tier: no tier is claimed.
  expect(screen.getByText("MongoDB Atlas")).toBeTruthy();
});

test("does not pair a dedicated tier with the Flex planning price", async () => {
  getInfrastructureCostsMock.mockResolvedValue({
    ...COSTS,
    mongo: {
      ...COSTS.mongo,
      atlas: {
        available: true,
        cluster: COSTS.mongo.atlas.cluster,
        billing: { ...COSTS.mongo.atlas.billing, available: false, projectedMonthlyRunRateUsd: null },
      },
    },
    site: { ...COSTS.site, pricingMode: "planning_fallback", estimatedCurrentMonthlyTotalUsd: 36.295 },
  });

  render(await DonatePage());

  expect(screen.getByText("MongoDB Atlas")).toBeTruthy();
  expect(screen.queryByText("MongoDB Atlas — M10")).toBeNull();
});

test("describes Atlas Flex pricing and storage without inventing disk telemetry", async () => {
  getInfrastructureCostsMock.mockResolvedValue({
    ...COSTS,
    mongo: {
      ...COSTS.mongo,
      atlas: {
        available: true,
        cluster: {
          tier: "FLEX",
          provisionedDiskGb: 5,
          diskUsedBytes: null,
          diskCapacityBytes: null,
          diskMeasuredAt: null,
          autoExpandStorage: false,
        },
        billing: {
          ...COSTS.mongo.atlas.billing,
          postedCycleCents: 60,
          categoryCents: { compute: 60, storage: 0, transfer: 0, other: 0 },
          projectedMonthlyRunRateUsd: 9.3,
        },
      },
    },
    site: {
      ...COSTS.site,
      estimatedCurrentMonthlyTotalUsd: 37.595,
    },
  });

  render(await DonatePage());

  expect(screen.getByText("MongoDB Atlas — Flex")).toBeTruthy();
  expect(screen.getAllByText(/Atlas Flex includes up to 5 GB of data and indexes/).length)
    .toBeGreaterThan(0);
  // The allowance counts uncompressed data plus indexes, in decimal GB.
  expect(screen.getAllByText(/SC2 Tools data and indexes: 1\.28 GB; Atlas Flex includes up to 5 GB/).length)
    .toBeGreaterThan(0);
  expect(screen.queryByText(/SC2 Tools database allocation/)).toBeNull();
  expect(screen.getByText(/runs on Atlas Flex, which includes up to\s+5 GB/)).toBeTruthy();
  expect(screen.getByText(/uncompressed data plus indexes come to\s+1\.28 GB/)).toBeTruthy();
  expect(screen.getByText(/\$28\.25 non-Mongo fixed \+ \$9\.30 projected Atlas \+ \$0\.05 R2 estimate/))
    .toBeTruthy();
  expect(screen.queryByText(/M10/)).toBeNull();
  expect(screen.queryByText(/disk telemetry is unavailable/i)).toBeNull();
});

test("shows an honest unavailable state instead of treating missing usage as zero", async () => {
  getInfrastructureCostsMock.mockResolvedValue(null);

  render(await DonatePage());

  expect(screen.getByText("Planning baseline")).toBeTruthy();
  expect(screen.getByRole("heading", { level: 1 }).textContent).toContain("$36.25 a month");
  expect(screen.getByText("No zero-cost assumption shown")).toBeTruthy();
  expect(screen.getByText(/no replay storage amount, R2 cost or live combined total has been invented/i))
    .toBeTruthy();
});

test.each([
  { snapshot: "current", site: COSTS.site },
  {
    snapshot: "legacy",
    site: {
      nonMongoFixedMonthlyUsd: 8.25,
      pricingMode: COSTS.site.pricingMode,
      estimatedCurrentMonthlyTotalUsd: 68.295,
    },
  },
])("uses the same sourced total with the $snapshot API snapshot", async ({ site }) => {
  const costs = { ...COSTS, site };
  getInfrastructureCostsMock.mockResolvedValue(costs);
  const { container } = render(await DonatePage());
  expect(screen.getByRole("heading", { level: 1 }).textContent).toContain("Running SC2 Tools costs about $88.30 a month. Every feature stays free.");
  expect(screen.getByText("Donations pay for the servers, database and storage.")).toBeTruthy();
  const bar = screen.getByRole("img", { name: /Estimated monthly costs/ });
  const sum = [...bar.querySelectorAll<HTMLElement>("[data-cost-usd]")].reduce((total, segment) => total + Number(segment.dataset.costUsd), 0);
  expect(sum).toBeCloseTo(monthlyCostSummary(costs).totalUsd, 12);
  for (const entry of [
    "Render $7.00", "Atlas $60.00", "Domain $1.25", "R2 $0.05", "Vercel $20.00", "Total $88.30",
  ]) {
    expect(bar.getAttribute("aria-label")).toContain(entry);
  }
  expect(container.querySelector("details")?.open).toBe(false);
  expect(screen.getByText("How these numbers are measured")).toBeTruthy();
});
