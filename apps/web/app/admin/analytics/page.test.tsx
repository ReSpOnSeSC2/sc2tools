import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import AnalyticsPage from "./page";
import type { AnalyticsSummary } from "./components/analyticsTypes";

const useApi = vi.hoisted(() => vi.fn());
vi.mock("@/lib/clientApi", () => ({ useApi }));

const totals = {
  activeUsers: 1200, newUsers: 100, sessions: 1300, screenPageViews: 1800,
  engagementRate: 0.5, averageSessionDuration: 60,
};
const summary: AnalyticsSummary = {
  configured: true,
  range: { days: 28, startDate: "27daysAgo", endDate: "today" },
  totals, previous: totals, deltas: {}, timeseries: [], topPages: [], channels: [],
  devices: [], countries: [],
};

afterEach(() => {
  cleanup();
  useApi.mockReset();
});

it("keeps realtime failures visible and retryable", () => {
  const retry = vi.fn();
  useApi.mockImplementation((path: string) => ({
    error: path.endsWith("realtime") ? { status: 500, message: "Unavailable" } : null,
    mutate: retry,
  }));
  render(<AnalyticsPage />);
  expect(screen.getByText(/Realtime unavailable/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(retry).toHaveBeenCalledTimes(1);
});

it("shows session sources and mediums for the selected date range", () => {
  useApi.mockImplementation((path: string) => {
    if (path.endsWith("realtime")) return {};
    const trafficSources = path.endsWith("days=7")
      ? [{ source: "reddit.com", medium: "referral", sessions: 15 }]
      : [
        { source: "google", medium: "organic", sessions: 1234 },
        { source: "(direct)", medium: "(none)", sessions: 60 },
        { source: "(not set)", medium: "(not set)", sessions: 6 },
      ];
    return { data: { ...summary, trafficSources } };
  });
  render(<AnalyticsPage />);

  const table = () => within(screen.getByRole("table", { name: "Top traffic sources by sessions" }));
  expect(table().getByRole("row", { name: "google organic 1,234" })).toBeTruthy();
  expect(table().getByRole("row", { name: "Direct None 60" })).toBeTruthy();
  expect(table().getByRole("row", { name: "(not set) (not set) 6" })).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "7d" }));
  expect(table().getByRole("row", { name: "reddit.com referral 15" })).toBeTruthy();
  expect(table().queryByRole("rowheader", { name: "google" })).toBeNull();
});

it.each([
  { trafficSources: [], message: "No traffic sources for this date range." },
  { trafficSources: null, message: "Traffic source data is unavailable." },
])("distinguishes empty traffic source data from an unavailable report", ({ trafficSources, message }) => {
  useApi.mockImplementation((path: string) => path.endsWith("realtime")
    ? {}
    : { data: { ...summary, trafficSources } });
  render(<AnalyticsPage />);
  expect(screen.getByText(message)).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Traffic over time" })).toBeTruthy();
});
