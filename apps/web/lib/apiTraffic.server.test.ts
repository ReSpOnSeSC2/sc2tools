// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { after } from "next/server";
import { logApiTraffic } from "./apiTraffic.server";

vi.mock("next/server", () => ({ after: vi.fn() }));

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("API origin traffic logs", () => {
  const request = new Request("https://sc2tools.com/api/site/presence?private=query", {
    method: "POST",
    headers: {
      referer: "https://sc2tools.com/overlay/private?data=secret",
      authorization: "Bearer secret",
      cookie: "session=secret",
      "user-agent": "browser ".repeat(100),
    },
  });

  it("schedules a bounded, origin-only attribution record after the response", async () => {
    vi.stubEnv("VERCEL", "1");
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    logApiTraffic("/api/site/presence", request, 503, performance.now());
    expect(log).not.toHaveBeenCalled();
    const callback = vi.mocked(after).mock.calls[0]?.[0];
    if (typeof callback !== "function") throw new Error("Expected a deferred logging callback");
    await callback();
    const payload = log.mock.calls[0]?.[0];
    expect(JSON.parse(payload)).toEqual({
      event: "api_origin_request",
      route: "/api/site/presence",
      method: "POST",
      status: 503,
      durationMs: expect.any(Number),
      referrerOrigin: "https://sc2tools.com",
      userAgent: "browser ".repeat(25),
    });
    expect(payload).not.toMatch(/secret|private|session|authorization/i);
  });

  it("samples routine requests and skips local development", () => {
    vi.stubEnv("VERCEL", "0");
    logApiTraffic("/api/site/presence", request, 503, performance.now());
    vi.stubEnv("VERCEL", "1");
    vi.spyOn(Math, "random").mockReturnValueOnce(0.9).mockReturnValueOnce(0.01);
    logApiTraffic("/api/site/presence", request, 204, performance.now());
    expect(after).not.toHaveBeenCalled();
    logApiTraffic("/api/site/presence", request, 204, performance.now());
    expect(after).toHaveBeenCalledOnce();
  });
});
