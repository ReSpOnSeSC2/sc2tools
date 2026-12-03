// @ts-nocheck
"use strict";

/**
 * AnalyticsService + analytics config parsing.
 *
 * The service is a pure adapter over the GA4 Data API, so we inject a
 * fake client (``clientFactory``) that returns canned ``runReport`` /
 * ``runRealtimeReport`` payloads shaped exactly like the real API
 * (``rows[].dimensionValues[].value`` / ``metricValues[].value``). That
 * lets us pin the row-shaping, headline totals, and delta math without
 * any network or credentials.
 */

const { AnalyticsService } = require("../src/services/analytics");
const { parseAnalyticsConfig } = require("../src/config/loader");

/** Build a GA-style report response from compact [dims, metrics] rows. */
function report(rows) {
  return [
    {
      rows: rows.map(([dims, metrics]) => ({
        dimensionValues: dims.map((value) => ({ value: String(value) })),
        metricValues: metrics.map((value) => ({ value: String(value) })),
      })),
    },
  ];
}

/**
 * Fake Data API client. ``runReport`` dispatches on which dimension
 * was requested so each of the service's parallel reports gets a
 * distinct, realistic payload.
 */
function fakeClient() {
  return {
    runReport: jest.fn(async (req) => {
      const dimName = (req.dimensions && req.dimensions[0] && req.dimensions[0].name) || null;
      if (dimName === "date") {
        // Two-day timeseries. Metric order matches CORE_METRICS:
        // activeUsers, newUsers, sessions, screenPageViews,
        // engagementRate, averageSessionDuration.
        return report([
          [["20260530"], [10, 4, 12, 30, 0.5, 60]],
          [["20260531"], [20, 6, 18, 50, 0.7, 80]],
        ]);
      }
      if (dimName === "pagePath") {
        return report([
          [["/", "Home"], [80, 25]],
          [["/app", "Analyzer"], [40, 15]],
        ]);
      }
      if (dimName === "sessionDefaultChannelGroup") {
        return report([[["Organic Search"], [20, 12]], [["Direct"], [10, 8]]]);
      }
      if (dimName === "sessionSource") {
        return report([
          [["google", "organic"], [17]],
          [["(direct)", "(none)"], [10]],
          [["reddit.com", "referral"], [2]],
          [["", ""], [1]],
        ]);
      }
      if (dimName === "deviceCategory") {
        return report([[["desktop"], [25, 22]], [["mobile"], [5, 8]]]);
      }
      if (dimName === "country") {
        return report([[["United States"], [18]], [["Germany"], [9]]]);
      }
      // Reports without dimensions return the provider's period totals.
      if (req.dateRanges[0].endDate === "today") {
        return report([[[], [24, 10, 30, 80, 0.62, 72]]]);
      }
      return report([[[], [12, 3, 14, 28, 0.4, 55]]]);
    }),
    runRealtimeReport: jest.fn(async (req) => {
      if (req.dimensions?.[0].name === "country") {
        return report([[["United States"], [3]], [["Canada"], [2]]]);
      }
      return report([[[], [7]]]);
    }),
  };
}

const ENABLED_CONFIG = {
  enabled: true,
  propertyId: "123456789",
  credentials: { client_email: "x@y.iam.gserviceaccount.com", private_key: "k" },
  keyFile: null,
};

describe("AnalyticsService.summary", () => {
  let svc;
  beforeEach(() => {
    svc = new AnalyticsService({
      config: ENABLED_CONFIG,
      clientFactory: fakeClient,
    });
  });

  it("uses provider totals for unique users and session-weighted rates", async () => {
    const out = await svc.summary({ days: 28 });
    expect(out.configured).toBe(true);
    expect(out.range.days).toBe(28);
    expect(out.timeseries.map(({ activeUsers }) => activeUsers)).toEqual([10, 20]);
    expect(out.totals).toEqual({
      activeUsers: 24,
      newUsers: 10,
      sessions: 30,
      screenPageViews: 80,
      engagementRate: 0.62,
      averageSessionDuration: 72,
    });
  });

  it("computes prior-period deltas as percentages", async () => {
    const out = await svc.summary({ days: 28 });
    expect(out.deltas.activeUsers).toBe(100);
    expect(out.previous.activeUsers).toBe(12);
  });

  it("shapes the breakdown tables", async () => {
    const out = await svc.summary({ days: 7 });
    expect(out.topPages[0]).toEqual({
      path: "/",
      title: "Home",
      views: 80,
      activeUsers: 25,
    });
    expect(out.channels[0]).toEqual({
      channel: "Organic Search",
      sessions: 20,
      activeUsers: 12,
    });
    expect(out.devices[0].device).toBe("desktop");
    expect(out.countries[0]).toEqual({
      country: "United States",
      activeUsers: 18,
    });
    expect(out.timeseries).toHaveLength(2);
    expect(out.timeseries[0].date).toBe("2026-05-30");
  });

  it("clamps the day window into [1, 365]", async () => {
    const tiny = await svc.summary({ days: 0 });
    expect(tiny.range.days).toBe(1);
    const huge = await svc.summary({ days: 9999 });
    expect(huge.range.days).toBe(365);
  });
});

describe("AnalyticsService traffic sources", () => {
  let svc;
  let client;
  beforeEach(() => {
    client = fakeClient();
    svc = new AnalyticsService({ config: ENABLED_CONFIG, clientFactory: () => client });
  });

  it("reports the top session sources and mediums for the selected window", async () => {
    const out = await svc.summary({ days: 7 });

    expect(client.runReport).toHaveBeenCalledWith({
      property: "properties/123456789",
      dateRanges: [{ startDate: "6daysAgo", endDate: "today" }],
      dimensions: [{ name: "sessionSource" }, { name: "sessionMedium" }],
      metrics: [{ name: "sessions" }],
      orderBys: [{ metric: { metricName: "sessions" }, desc: true }],
      limit: 10,
    });
    expect(out.trafficSources).toEqual([
      { source: "google", medium: "organic", sessions: 17 },
      { source: "(direct)", medium: "(none)", sessions: 10 },
      { source: "reddit.com", medium: "referral", sessions: 2 },
      { source: "(not set)", medium: "(not set)", sessions: 1 },
    ]);
  });

  it("keeps the other breakdowns available if the traffic sources report fails", async () => {
    const runReport = client.runReport.getMockImplementation();
    client.runReport.mockImplementation(async (request) => {
      if (request.dimensions?.[0].name === "sessionSource") {
        throw new Error("Provider unavailable");
      }
      return runReport(request);
    });

    const out = await svc.summary();

    expect(out.trafficSources).toBeNull();
    expect(out.channels[0].channel).toBe("Organic Search");
  });
});

describe("AnalyticsService.realtime", () => {
  it("uses the global total and returns the top country rows separately", async () => {
    const client = fakeClient();
    const svc = new AnalyticsService({
      config: ENABLED_CONFIG,
      clientFactory: () => client,
    });
    expect(await svc.realtime()).toEqual({
      configured: true,
      activeUsers: 7,
      byCountry: [
        { country: "United States", activeUsers: 3 },
        { country: "Canada", activeUsers: 2 },
      ],
    });
    expect(client.runRealtimeReport).toHaveBeenCalledWith({
      property: "properties/123456789",
      metrics: [{ name: "activeUsers" }],
      dimensions: [{ name: "country" }],
      orderBys: [{ metric: { metricName: "activeUsers" }, desc: true }],
      limit: 8,
    });
  });
});

describe("AnalyticsService.isEnabled", () => {
  it("reflects the config flag", () => {
    expect(new AnalyticsService({ config: ENABLED_CONFIG }).isEnabled()).toBe(true);
    expect(
      new AnalyticsService({
        config: { enabled: false, propertyId: null, credentials: null, keyFile: null },
      }).isEnabled(),
    ).toBe(false);
  });
});

describe("parseAnalyticsConfig", () => {
  it("is disabled with no property id", () => {
    expect(parseAnalyticsConfig({}).enabled).toBe(false);
  });

  it("is disabled with a property id but no credential source", () => {
    expect(parseAnalyticsConfig({ GA4_PROPERTY_ID: "123" }).enabled).toBe(false);
  });

  it("enables via a base64 service-account key", () => {
    const key = { client_email: "a@b.iam.gserviceaccount.com", private_key: "pk" };
    const b64 = Buffer.from(JSON.stringify(key)).toString("base64");
    const cfg = parseAnalyticsConfig({
      GA4_PROPERTY_ID: "123",
      GA_SERVICE_ACCOUNT_KEY_B64: b64,
    });
    expect(cfg.enabled).toBe(true);
    expect(cfg.credentials.client_email).toBe(key.client_email);
  });

  it("enables via a key file path (ADC)", () => {
    const cfg = parseAnalyticsConfig({
      GA4_PROPERTY_ID: "123",
      GOOGLE_APPLICATION_CREDENTIALS: "/secrets/ga.json",
    });
    expect(cfg.enabled).toBe(true);
    expect(cfg.credentials).toBeNull();
    expect(cfg.keyFile).toBe("/secrets/ga.json");
  });

  it("throws on malformed base64 JSON", () => {
    expect(() =>
      parseAnalyticsConfig({
        GA4_PROPERTY_ID: "123",
        GA_SERVICE_ACCOUNT_KEY_B64: Buffer.from("not json").toString("base64"),
      }),
    ).toThrow(/valid JSON/);
  });

  it("throws when the decoded key lacks client_email / private_key", () => {
    const b64 = Buffer.from(JSON.stringify({ foo: "bar" })).toString("base64");
    expect(() =>
      parseAnalyticsConfig({ GA4_PROPERTY_ID: "123", GA_SERVICE_ACCOUNT_KEY_B64: b64 }),
    ).toThrow(/client_email/);
  });
});
