import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ getJson: vi.fn(), fetchGuideSitemap: vi.fn() }));

vi.mock("@/lib/serverApi", () => ({ getJson: mocks.getJson }));
vi.mock("@/lib/guides/api", () => ({ fetchGuideSitemap: mocks.fetchGuideSitemap }));

import sitemap, { dynamic, revalidate } from "@/app/sitemap";
import { communitySitemapRows, finalizeSitemap, guideSitemapRows, SITEMAP_MAX_URLS } from "@/lib/sitemapEntries";
import { FIXTURE_SITEMAP } from "@/lib/guides/__fixtures__";
import { ALL_HELP_ARTICLES } from "@/lib/help";

const SITE = "https://sc2tools.com";
const COMMUNITY = {
  builds: [
    { slug: "build-0123456789abcdef0123456789abcdef", lastModified: "2026-09-20T10:00:00.000Z" },
    { slug: "../../admin", lastModified: "2026-09-20T10:00:00.000Z" },
  ],
  profiles: [
    { handle: "fixture-author", lastModified: "2026-09-21T10:00:00.000Z" },
    { handle: "bad handle", lastModified: "2026-09-21T10:00:00.000Z" },
  ],
};

function apiRoutes(routes: Record<string, unknown>) {
  mocks.getJson.mockImplementation(async (path: string) => routes[path] ?? null);
}

async function urls(): Promise<string[]> {
  return (await sitemap()).map((row) => row.url);
}

beforeEach(() => {
  apiRoutes({ "/v1/community/sitemap": COMMUNITY, "/v1/public/players-sitemap": { items: [{ handle: "fixture-author-0123456789", lastModified: "2026-10-20T00:00:00Z" }] } });
  mocks.fetchGuideSitemap.mockResolvedValue({ kind: "ok", data: FIXTURE_SITEMAP });
});

afterEach(() => {
  vi.unstubAllEnvs();
  mocks.getJson.mockReset();
  mocks.fetchGuideSitemap.mockReset();
});

describe("sitemap", () => {
  it("lists SC2 Daily without the retired Daily Scout route", async () => {
    const rows = await sitemap();
    expect(rows.find(row => row.url === `${SITE}/arcade`)?.changeFrequency).toBe("daily");
    expect(rows.find(row => row.url === `${SITE}/arcade/scout`)).toBeUndefined();
  });

  it("lists the public ladder balance page", async () => {
    const rows = await sitemap();
    expect(rows.find(row => row.url === `${SITE}/balance`)?.changeFrequency).toBe("daily");
    const list = rows.map(row => row.url);
    for (const path of ["/balance/claim", "/permit", "/live", "/ladder-vods", "/pros-on-ladder", "/balance/pvz", "/balance/league/diamond"]) expect(list).toContain(`${SITE}${path}`);
    expect(list).not.toContain(`${SITE}/balance/verdict`);
  });

  it("lists the public tool directory even with browser analysis off", async () => {
    vi.stubEnv("NEXT_PUBLIC_INSTANT_IMPORT", "off");
    const list = await urls();
    expect(list).toContain(`${SITE}/tools`);
    expect(list).not.toContain(`${SITE}/career`);
  });

  it("lists Unit Tier Lists and its help article without the retired calculator URLs", async () => {
    const list = await urls();
    expect(list).toContain(`${SITE}/unit-tier-lists`);
    expect(list).toContain(`${SITE}/help/unit-tier-lists`);
    expect(list).not.toContain(`${SITE}/fight-calculator`);
    expect(list).not.toContain(`${SITE}/help/fight-calculator`);
  });

  it("keeps the OBS watch source out of search", async () => {
    expect(await urls()).not.toContain(`${SITE}/overlay/match-room`);
  });

  it("checks player consent on every request and never lists the retired /meta", async () => {
    expect(dynamic).toBe("force-dynamic"); expect(revalidate).toBe(0);
    vi.stubEnv("NEXT_PUBLIC_GUIDES_ENABLED", "on");
    expect(await urls()).not.toContain(`${SITE}/meta`);
    expect(mocks.getJson).toHaveBeenCalledWith("/v1/public/players-sitemap", { revalidateSec: 0 });
  });

  it("leaves out /builds, whose signed-out intro is client-rendered", async () => {
    const list = await urls();
    expect(list.some((url) => url === `${SITE}/builds` || url.startsWith(`${SITE}/builds/`))).toBe(false);
    expect(list).toContain(`${SITE}/definitions`);
  });

  it("lists published guide pages (API paths, hub included) when guides are on", async () => {
    vi.stubEnv("NEXT_PUBLIC_GUIDES_ENABLED", "on");
    const rows = await sitemap();
    const list = rows.map((row) => row.url);
    for (const entry of FIXTURE_SITEMAP.entries) expect(list).toContain(`${SITE}${entry.path}`);
    expect(list.filter((url) => url === `${SITE}/guides`)).toHaveLength(1);
    expect(rows.find((row) => row.url === `${SITE}/guides`)?.priority).toBe(0.8);
    const build = rows.find((row) => row.url === `${SITE}/guides/pvz/stargate-into-glaives`);
    expect(build?.lastModified).toEqual(new Date(FIXTURE_SITEMAP.entries[2].lastModified));
    expect(new Set(list).size).toBe(list.length);
  });

  it("omits the hub while the API doesn't list it (noindex: nothing published yet)", async () => {
    vi.stubEnv("NEXT_PUBLIC_GUIDES_ENABLED", "on");
    mocks.fetchGuideSitemap.mockResolvedValue({ kind: "ok", data: { computedAt: null, entries: [] } });
    expect((await urls()).some((url) => url.includes("/guides"))).toBe(false);
  });

  it("lists no guide URL (and never asks the API) while guides are off", async () => {
    vi.stubEnv("NEXT_PUBLIC_GUIDES_ENABLED", "");
    expect((await urls()).some((url) => url.includes("/guides"))).toBe(false);
    expect(mocks.fetchGuideSitemap).not.toHaveBeenCalled();
  });

  it("lists community builds and author profiles, dropping malformed slugs and handles", async () => {
    const list = await urls();
    expect(list).toContain(`${SITE}/community/builds/build-0123456789abcdef0123456789abcdef`);
    expect(list).toContain(`${SITE}/players/fixture-author-0123456789`);
    expect(list).not.toContain(`${SITE}/p/fixture-author`);
    expect(list.some((url) => url.includes("admin") || url.includes("bad"))).toBe(false);
    expect(mocks.getJson).toHaveBeenCalledWith("/v1/community/sitemap", { revalidateSec: 3600 });
  });

  it("keeps the review board and indexable reviews while the exchange is on", async () => {
    vi.stubEnv("NEXT_PUBLIC_REVIEWS_ENABLED", "on");
    apiRoutes({
      "/v1/community/sitemap": COMMUNITY,
      "/v1/reviews/sitemap": { items: [{ id: "e2eReviewFixture", lastModified: null }, { id: "short", lastModified: null }] },
    });
    const list = await urls();
    expect(list).toContain(`${SITE}/reviews`);
    expect(list).toContain(`${SITE}/reviews/e2eReviewFixture`);
    expect(list).not.toContain(`${SITE}/reviews/short`);
  });

  it("lists the help center and every indexable help article, dated by the article", async () => {
    const rows = await sitemap();
    const list = rows.map((row) => row.url);
    expect(list).toContain(`${SITE}/help`);
    for (const article of ALL_HELP_ARTICLES) {
      const row = rows.find((entry) => entry.url === `${SITE}/help/${article.slug}`);
      if (article.noindex) expect(row, article.slug).toBeUndefined();
      else expect(row?.lastModified, article.slug).toEqual(new Date(article.updated));
    }
    // The invite-only coaching guide stays out of search engines.
    expect(list).not.toContain(`${SITE}/help/coaching`);
  });

  it("dates static pages by their last content change, never the request time", async () => {
    const rows = await sitemap();
    const home = rows.find((row) => row.url === `${SITE}/`);
    expect(home?.lastModified).toEqual(new Date("2026-12-01"));
    expect(rows.find((row) => row.url === `${SITE}/stream-studio`)?.lastModified).toEqual(new Date("2026-10-16"));
    expect(rows.find((row) => row.url === `${SITE}/stream-studio/learn`)?.lastModified).toEqual(new Date("2026-10-25"));
    // A listing fed by the API carries no invented date.
    const community = rows.find((row) => row.url === `${SITE}/community`);
    expect(community).toBeTruthy();
    expect(community && "lastModified" in community).toBe(false);
  });

  it("dates the review board by its newest review and leaves undated reviews undated", async () => {
    vi.stubEnv("NEXT_PUBLIC_REVIEWS_ENABLED", "on");
    apiRoutes({
      "/v1/community/sitemap": COMMUNITY,
      "/v1/reviews/sitemap": {
        items: [
          { id: "reviewAAAAAAAAAA", lastModified: "2026-09-10T00:00:00.000Z" },
          { id: "reviewBBBBBBBBBB", lastModified: "2026-09-12T00:00:00.000Z" },
          { id: "reviewCCCCCCCCCC", lastModified: null },
        ],
      },
    });
    const rows = await sitemap();
    expect(rows.find((row) => row.url === `${SITE}/reviews`)?.lastModified).toEqual(new Date("2026-09-12T00:00:00.000Z"));
    const undated = rows.find((row) => row.url === `${SITE}/reviews/reviewCCCCCCCCCC`);
    expect(undated && "lastModified" in undated).toBe(false);
  });

  it("degrades to the static routes when the API is down", async () => {
    vi.stubEnv("NEXT_PUBLIC_GUIDES_ENABLED", "1");
    vi.stubEnv("NEXT_PUBLIC_REVIEWS_ENABLED", "on");
    mocks.getJson.mockResolvedValue(null);
    mocks.fetchGuideSitemap.mockResolvedValue({ kind: "unavailable" });
    const list = await urls();
    expect(list).toContain(`${SITE}/`);
    expect(list).toContain(`${SITE}/reviews`);
    // No guide URL at all: the hub would render its noindex "unavailable" state.
    expect(list.some((url) => url.includes("/guides"))).toBe(false);
    expect(list.some((url) => url.includes("/community/builds/"))).toBe(false);
  });
});

describe("sitemap helpers", () => {
  it("accepts only well-formed guide paths, with no made-up lastmod for a bad date", () => {
    const rows = guideSitemapRows(SITE, {
      computedAt: null,
      entries: [
        { path: "/guides/pvz/counter/12-pool", lastModified: "garbage" },
        { path: "https://evil.example/guides", lastModified: "2026-09-27T00:00:00.000Z" },
        { path: "/guides/../admin", lastModified: "2026-09-27T00:00:00.000Z" },
        { path: "/guides/pvz/a/b/c", lastModified: "2026-09-27T00:00:00.000Z" },
      ],
    });
    expect(rows).toEqual([{ url: `${SITE}/guides/pvz/counter/12-pool`, changeFrequency: "daily", priority: 0.6 }]);
    expect("lastModified" in rows[0]).toBe(false);
  });

  it("lists community builds before profiles (so a cap trims profiles) and tolerates no payload", () => {
    expect(communitySitemapRows(SITE, COMMUNITY).map((row) => [row.url, row.priority])).toEqual([
      [`${SITE}/community/builds/build-0123456789abcdef0123456789abcdef`, 0.5],
      [`${SITE}/p/fixture-author`, 0.4],
    ]);
    expect(communitySitemapRows(SITE, COMMUNITY)[0].lastModified).toEqual(new Date("2026-09-20T10:00:00.000Z"));
    expect(communitySitemapRows(SITE, null)).toEqual([]);
  });

  it("caps the list at 45,000 URLs with a warning (counts only)", () => {
    expect(SITEMAP_MAX_URLS).toBe(45_000);
    const warn = vi.fn();
    const rows = Array.from({ length: 5 }, (_, index) => ({ url: `${SITE}/p/${index}` }));
    expect(finalizeSitemap([...rows, rows[0]], 3, warn).map((row) => row.url)).toEqual([
      `${SITE}/p/0`,
      `${SITE}/p/1`,
      `${SITE}/p/2`,
    ]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toMatch(/5 URLs exceed the 3 cap; the last 2 were dropped/);
    expect(finalizeSitemap(rows, 10, warn)).toHaveLength(5);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
