import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "./route";

const snapshot = {
  agentDownloads: 42,
  activeAgents: 7,
  activeUsers: 3,
  generatedAt: "2026-09-21T12:00:00.000Z",
  activityWindowSeconds: 180,
};
const request = (headers?: HeadersInit) => new Request("https://sc2tools.test/api/site/stats", { headers });

describe("GET /api/site/stats", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("SC2TOOLS_API_BASE", "https://api.sc2tools.test/");
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

  it("publicly caches only validated aggregate data for the short edge window without identity", async () => {
    fetchMock.mockResolvedValue(Response.json({ ...snapshot, internalDetails: "private" }));
    const response = await GET(request());
    expect(await response.json()).toEqual(snapshot);
    expect(response.headers.get("cache-control")).toBe("public, max-age=0, must-revalidate");
    expect(response.headers.get("vercel-cdn-cache-control")).toBe("public, s-maxage=30, stale-while-revalidate=15");
    expect(response.headers.get("etag")).toMatch(/^W\/"[A-Za-z0-9_-]+"$/);
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(fetchMock).toHaveBeenCalledWith("https://api.sc2tools.test/v1/site/stats", {
      cache: "no-store", signal: expect.any(AbortSignal),
    });
  });

  it("supports weak/list validators and serves a new body after a change", async () => {
    fetchMock.mockImplementation(async () => Response.json(snapshot));
    const initial = await GET(request());
    const tag = initial.headers.get("etag")!;
    const conditional = request({ "if-none-match": `"other", ${tag.slice(2)}` });
    const unchanged = await GET(conditional);
    expect(unchanged.status).toBe(304);
    expect(await unchanged.text()).toBe("");
    expect(unchanged.headers.get("etag")).toBe(tag);
    expect((await GET(request({ "if-none-match": "*" }))).status).toBe(304);

    fetchMock.mockResolvedValueOnce(Response.json({ ...snapshot, activeUsers: 4 }));
    const changed = await GET(conditional);
    expect(changed.status).toBe(200);
    expect(changed.headers.get("etag")).not.toBe(tag);
    expect(await changed.json()).toEqual({ ...snapshot, activeUsers: 4 });
  });

  it("preserves unavailable metrics and real zero values", async () => {
    const partial = { ...snapshot, agentDownloads: null, activeAgents: 0 };
    fetchMock.mockResolvedValue(Response.json(partial));
    expect(await (await GET(request())).json()).toEqual(partial);
  });

  it.each([-1, 2.5, "123", undefined])("rejects invalid counts (%s) instead of inventing data", async (activeUsers) => {
    fetchMock.mockResolvedValue(Response.json({ ...snapshot, activeUsers }));
    const response = await GET(request({ "if-none-match": "*" }));
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("vercel-cdn-cache-control")).toBeNull();
    expect(response.headers.get("etag")).toBeNull();
    expect(await response.json()).toEqual({ error: "site_stats_unavailable" });
  });

  it("does not expose upstream failure details", async () => {
    fetchMock.mockRejectedValue(new Error("private upstream failure"));
    const response = await GET(request());
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("private upstream");
  });
});
