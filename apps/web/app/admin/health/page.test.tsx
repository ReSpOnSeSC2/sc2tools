import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AdminHealthPage from "./page";
import type { OutboundBandwidth } from "../components/adminTypes";
import { StatusTile } from "../components/StatusTile";
const mocks = vi.hoisted(() => ({ healthRetry: vi.fn(), infrastructureRetry: vi.fn(),
  data: null as Record<string, unknown> | null,
  error: { status: 500, message: "Probe unavailable", requestId: "health-ref" } as { status: number; message: string; requestId: string } | null,
  requests: [] as { path: string; interval: number | undefined }[],
}));
vi.mock("@/lib/clientApi", () => ({ useApi: (path: string | null, options?: { refreshInterval?: number }) => {
  if (!path) return { data: undefined, error: null };
  mocks.requests.push({ path, interval: options?.refreshInterval });
  if (path.endsWith("/storage-summary")) return { data: { dataBytes: 1024, indexBytes: 512, collectionCount: 2 } };
  if (path.endsWith("/storage-stats")) return { data: storageStats() };
  return path.endsWith("/health")
    ? { error: mocks.error, data: mocks.data, mutate: mocks.healthRetry }
    : { error: null, data: { asOf: "2026-10-01" }, mutate: mocks.infrastructureRetry };
} }));
vi.mock("../components/InfrastructureOverview", () => ({ InfrastructureOverview: () => <div>Provider capacity still visible</div> }));
vi.mock("../components/BackgroundJobs", () => ({ BackgroundJobs: () => <div>Background jobs still visible</div> }));
vi.mock("../components/DonationLedgerCard", () => ({ DonationLedgerCard: () => null }));
vi.mock("../components/DatabaseBackupsCard", () => ({ DatabaseBackupsCard: () => <div>Database backups still visible</div> }));
beforeEach(() => {
  mocks.healthRetry.mockClear(); mocks.infrastructureRetry.mockClear(); mocks.requests.length = 0;
  mocks.data = null; mocks.error = { status: 500, message: "Probe unavailable", requestId: "health-ref" };
});
afterEach(cleanup);

function storageStats() {
  const row = (name: string, count: number, totalSize: number, indexSize: number) =>
    ({ name, count, totalSize, indexSize, avgObjSize: 5, storageSize: 50 });
  return { totalDocs: 7, totalDataBytes: 1024, totalStorageBytes: 100, totalIndexBytes: 512, database: { available: false },
    collections: [row("zeta", 2, 900, 100), row("alpha", 5, 124, 412)] };
}

function health(snapshot?: unknown) {
  return { personalChartCache: snapshot, mongo: { ok: true, latencyMs: 2, error: null },
    runtime: { replayFilesStore: "r2", gameDetailsStore: "mongo", nodeVersion: "fixture" },
    uptime: { uptimeSeconds: 60, startedAt: "2026-10-01T00:00:00Z" } };
}

const bandwidth: OutboundBandwidth = {
  startedAt: "2026-10-01T00:00:00Z", windowStart: "2026-10-01T01:00:00Z", measuredAt: "2026-10-01T02:00:00Z",
  sentBytes: 10_000_000, receivedBytes: 100_000_000,
  destinations: [
    { destination: "Cloudflare R2", sentBytes: 2_000_000, receivedBytes: 99_000_000, connections: 3, activeConnections: 0 },
    { destination: "MongoDB Atlas", sentBytes: 8_000_000, receivedBytes: 1_000_000, connections: 1, activeConnections: 1 },
  ],
};

describe("outbound bandwidth", () => {
  it("ranks destinations by sent bytes and separates received bytes in the same rolling window", () => {
    mocks.error = null; mocks.data = { ...health(), outboundBandwidth: bandwidth };
    render(<AdminHealthPage />);
    const panel = screen.getByRole("region", { name: "Outbound bandwidth" });
    expect(panel.textContent).toContain("Rolling hour");
    expect(Array.from(panel.querySelectorAll("time"), time => time.dateTime)).toEqual([bandwidth.windowStart, bandwidth.measuredAt]);
    expect(panel.textContent).toContain("10.0 MB sent · 100 MB received");
    const rows = within(panel).getByRole("table", { name: "Bandwidth by destination" }).querySelectorAll<HTMLTableRowElement>("tbody tr");
    expect(Array.from(rows, row => Array.from(row.cells, cell => cell.textContent))).toEqual([
      ["MongoDB Atlas", "8.00 MB", "80%", "1.00 MB"], ["Cloudflare R2", "2.00 MB", "20%", "99.0 MB"],
    ]);
    expect(within(rows[0]).getByTitle("8,000,000 bytes")).toBeTruthy();
    expect(panel.textContent).toContain("exclude replies to clients");
  });

  it("keeps small transfers visible beside a dominant destination", () => {
    mocks.error = null;
    mocks.data = { ...health(), outboundBandwidth: { ...bandwidth, destinations: [
      { ...bandwidth.destinations[0], destination: "Other", sentBytes: 1 },
      { ...bandwidth.destinations[1], sentBytes: bandwidth.sentBytes - 1 },
    ] } };
    render(<AdminHealthPage />);
    const table = within(screen.getByRole("table", { name: "Bandwidth by destination" }));
    expect(table.getByText("<0.1%")).toBeTruthy();
    expect(table.getByText(">99.9%")).toBeTruthy();
  });

  it("shows the shorter coverage after restart and handles inbound-only traffic", () => {
    mocks.error = null;
    mocks.data = { ...health(), outboundBandwidth: { ...bandwidth, startedAt: bandwidth.windowStart,
      measuredAt: "2026-10-01T01:01:00Z", sentBytes: 0, destinations: bandwidth.destinations.map(row => ({ ...row, sentBytes: 0 })) } };
    render(<AdminHealthPage />);
    const panel = screen.getByRole("region", { name: "Outbound bandwidth" });
    expect(panel.textContent).toContain("Since startup");
    expect(panel.textContent).toContain("0 B sent · 100 MB received");
    expect(panel.textContent).not.toMatch(/NaN|Infinity|%/);
  });

  it("distinguishes an idle window from an incomplete report", () => {
    mocks.error = null;
    mocks.data = { ...health(), outboundBandwidth: { ...bandwidth, destinations: [] } };
    const { rerender } = render(<AdminHealthPage />);
    expect(screen.getByText("Bandwidth measurements are unavailable.")).toBeTruthy();
    mocks.data = { ...health(), outboundBandwidth: { ...bandwidth, destinations: [], sentBytes: 0, receivedBytes: 0 } };
    rerender(<AdminHealthPage />);
    expect(screen.getByText("No traffic recorded in this window.")).toBeTruthy();
  });
});

describe("independent infrastructure states", () => {
  it("keeps the header, provider section and backups during a failed health probe", () => {
    render(<AdminHealthPage />);
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getByText("Provider capacity still visible")).toBeTruthy();
    expect(screen.getByText("Database backups still visible")).toBeTruthy();
    expect(screen.getByTitle("health-ref")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(mocks.healthRetry).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Refresh now" }));
    expect(mocks.infrastructureRetry).toHaveBeenCalledTimes(1);
  });
  it.each([["ok", "OK"], ["warning", "Warning"], ["error", "Error"], ["neutral", "Disabled"]] as const)("conveys %s without colour alone", (tone, label) => {
    render(<StatusTile tone={tone} label="Dependency" primary="Status" />);
    expect(screen.getByText(`Status: ${label}`)).toBeTruthy();
  });
  it("shows OFF from the existing health answer and retains only the existing refresh sources", () => {
    mocks.error = null; mocks.data = { ...health({ enabled: false, counters: null }), outboundBandwidth: bandwidth };
    render(<AdminHealthPage />);
    expect(screen.getByRole("region", { name: "Personal chart cache" }).textContent).toContain("Off");
    expect(screen.queryByText("Cache hits")).toBeNull();
    expect([...new Set(mocks.requests.map(row => `${row.path}:${row.interval}`))].sort()).toEqual([
      "/v1/admin/health:30000", "/v1/admin/infrastructure:300000", "/v1/admin/storage-summary:undefined",
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Refresh now" }));
    expect(mocks.healthRetry).toHaveBeenCalledTimes(1); expect(mocks.infrastructureRetry).toHaveBeenCalledTimes(1);
  });
  it("shows an older API answer as Not reported rather than Disabled", () => {
    mocks.error = null; mocks.data = health();
    render(<AdminHealthPage />);
    const cache = screen.getByRole("region", { name: "Personal chart cache" });
    expect(cache.textContent).toContain("Not reported"); expect(cache.textContent).not.toContain("Disabled");
    expect(screen.getByText("Bandwidth measurements are unavailable.")).toBeTruthy();
  });
  it.each([500, 403])("withholds stale cache and bandwidth data when health fails with %s", status => {
    mocks.data = { ...health({ enabled: true, counters: { hit: 3, miss: 4, entries: 2, bytes: 1000, reserved_bytes: 512 } }),
      outboundBandwidth: bandwidth };
    mocks.error = { status, message: "Probe unavailable", requestId: "health-ref" };
    render(<AdminHealthPage />);
    expect(screen.queryByRole("region", { name: "Personal chart cache" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Outbound bandwidth" })).toBeNull();
    expect(screen.queryByText("Cache hits")).toBeNull();
    if (status === 500) expect(screen.getByText("Provider capacity still visible")).toBeTruthy();
  });
});

it("loads the sortable collection table only after opening Database storage", () => {
  render(<AdminHealthPage />);
  const summary = screen.getByText("Database storage");
  const details = summary.closest("details")!;
  expect(details.open).toBe(false);
  expect(summary.textContent).toMatch(/Data .* · Indexes .* · 2 collections/);
  expect(screen.queryByRole("table", { name: "Database collections" })).toBeNull();
  expect(mocks.requests.some(({ path }) => path.endsWith("/storage-stats"))).toBe(false);
  details.open = true;
  fireEvent(details, new Event("toggle"));
  const table = within(screen.getByRole("table", { name: "Database collections" }));
  const firstCollection = () => within(table.getAllByRole("row")[1]).getAllByRole("cell")[0].textContent;
  expect(table.getByRole("columnheader", { name: "Data size" }).getAttribute("aria-sort")).toBe("descending");
  expect(firstCollection()).toBe("zeta");
  fireEvent.click(table.getByRole("button", { name: "Collection" }));
  expect(table.getByRole("columnheader", { name: "Collection" }).getAttribute("aria-sort")).toBe("ascending");
  expect(firstCollection()).toBe("alpha");
  fireEvent.click(table.getByRole("button", { name: "Collection" }));
  expect(firstCollection()).toBe("zeta");
  fireEvent.change(screen.getByLabelText("Sort by"), { target: { value: "indexSize" } });
  expect(firstCollection()).toBe("alpha");
});
