import type { MetadataRoute } from "next";
import { BALANCE_LEAGUES, BALANCE_MATCHUPS } from "@/lib/balance/bundle";
import { getJson } from "@/lib/serverApi";
import { getInstantImportMode } from "@/lib/instant/flag";
import { reviewsRollout } from "@/lib/reviews";
import { fetchGuideSitemap } from "@/lib/guides/api";
import { guidesEnabled } from "@/lib/guides/flags";
import { helpSitemapRows } from "@/lib/help/sitemap";
import { practiceLinkPath, practiceLinks } from "@/lib/practice/practiceLinks";
import type { CommunitySitemapPayload } from "@/lib/guides/types";
import {
  communitySitemapRows,
  finalizeSitemap,
  guideSitemapRows,
  sitemapDate,
  publicPlayerSitemapRows,
  type SitemapRows,
} from "@/lib/sitemapEntries";

const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL ?? "https://sc2tools.com").replace(/\/+$/, "");

type Route = {
  path: string;
  priority: number;
  changeFrequency: NonNullable<MetadataRoute.Sitemap[number]["changeFrequency"]>;
  /**
   * When the page's own content last changed meaningfully (YYYY-MM-DD).
   * Update it in the same commit as the edit. Listing pages whose content
   * comes from the API (/community) have none. Search engines only use
   * lastmod that tracks real changes, so this is never the request time.
   */
  lastModified?: string;
};

// Public, indexable routes only. Auth/token-gated routes (/app, /devices,
// /streaming, /overlay, /admin, /settings, /welcome) are intentionally
// excluded — crawlers just get bounced to sign-in there. (/meta and
// /optimizer are gone: they redirect to /guides.) /builds is left out
// too until its signed-out intro is server-rendered: today a crawler
// gets an empty client shell there.
const ROUTES: Route[] = [
  { path: "/changelog", priority: 0.6, changeFrequency: "weekly", lastModified: "2026-11-14" },
  { path: "/", priority: 1.0, changeFrequency: "weekly", lastModified: "2026-09-29" },
  { path: "/tools", priority: 0.8, changeFrequency: "weekly", lastModified: "2026-11-14" },
  { path: "/arcade", priority: 0.7, changeFrequency: "daily", lastModified: "2026-11-12" },
  { path: "/arcade/scout", priority: 0.7, changeFrequency: "daily", lastModified: "2026-11-13" },
  { path: "/balance", priority: 0.7, changeFrequency: "daily" },
  { path: "/balance/claim", priority: 0.7, changeFrequency: "daily" },
  { path: "/permit", priority: 0.7, changeFrequency: "daily" },
  { path: "/live", priority: 0.7, changeFrequency: "hourly" },
  { path: "/clip-wall", priority: 0.6, changeFrequency: "hourly" },
  { path: "/ladder-vods", priority: 0.6, changeFrequency: "hourly" },
  { path: "/pros-on-ladder", priority: 0.6, changeFrequency: "hourly" },
  { path: "/fight-calculator", priority: 0.7, changeFrequency: "monthly" },
  { path: "/unit-tier-lists", priority: 0.7, changeFrequency: "monthly" },
  ...BALANCE_MATCHUPS.map(matchup => ({ path: `/balance/${matchup.toLowerCase()}`, priority: 0.6, changeFrequency: "daily" as const })),
  ...BALANCE_LEAGUES.map(league => ({ path: `/balance/league/${league}`, priority: 0.6, changeFrequency: "daily" as const })),
  { path: "/match", priority: 0.6, changeFrequency: "monthly", lastModified: "2026-11-12" },
  { path: "/download", priority: 0.9, changeFrequency: "weekly", lastModified: "2026-09-29" },
  { path: "/stream-studio", priority: 0.9, changeFrequency: "monthly", lastModified: "2026-10-16" },
  { path: "/stream-studio/learn", priority: 0.8, changeFrequency: "monthly", lastModified: "2026-10-25" },
  { path: "/community", priority: 0.8, changeFrequency: "daily" },
  { path: "/definitions", priority: 0.5, changeFrequency: "monthly", lastModified: "2026-10-25" },
  { path: "/donate", priority: 0.4, changeFrequency: "monthly", lastModified: "2026-08-11" },
  { path: "/legal/privacy", priority: 0.2, changeFrequency: "yearly", lastModified: "2026-09-28" },
  { path: "/legal/terms", priority: 0.2, changeFrequency: "yearly", lastModified: "2026-08-11" },
  { path: "/legal/accessibility", priority: 0.2, changeFrequency: "yearly", lastModified: "2026-10-25" },
];

// /try (in-browser replay analysis) is public only once Instant Analysis
// is rolled out to everyone; in "admins"/"off" mode it is not listed.
const TRY_ROUTE: Route = { path: "/try", priority: 0.8, changeFrequency: "monthly", lastModified: "2026-09-29" };
const YEAR_RECAP_ROUTE: Route = { path: "/wrapped", priority: 0.7, changeFrequency: "monthly", lastModified: "2026-11-11" };
const CAREER_ROUTE: Route = { path: "/career", priority: 0.7, changeFrequency: "monthly", lastModified: "2026-11-12" };

function staticRoutes(): Route[] {
  return getInstantImportMode() === "all" ? [...ROUTES, TRY_ROUTE, YEAR_RECAP_ROUTE, CAREER_ROUTE] : ROUTES;
}

const REVIEW_ID_RE = /^[A-Za-z0-9_-]{16}$/;
const LIST_REVALIDATE_SEC = 3600;

// Player consent is checked for every sitemap request. Other bounded list
// contributions retain their existing data caches and guide purge behavior.
export const dynamic = "force-dynamic";
export const revalidate = 0;

function staticRows(): SitemapRows {
  return staticRoutes().map((route) => {
    const lastModified = sitemapDate(route.lastModified);
    return {
      url: `${SITE_URL}${route.path}`,
      ...(lastModified ? { lastModified } : {}),
      changeFrequency: route.changeFrequency,
      priority: route.priority,
    };
  });
}

/** The newest of the given dates, if any. */
function newest(dates: ReadonlyArray<Date | undefined>): Date | undefined {
  return dates.reduce<Date | undefined>((latest, date) => (date && (!latest || date > latest) ? date : latest), undefined);
}

/**
 * Once the Replay Review Exchange is live: the review board and every
 * review that passed the quality gate (the API's ``indexable`` flag).
 */
async function reviewRows(): Promise<SitemapRows> {
  if (reviewsRollout() !== "on") return [];
  const reviews = await getJson<{ items: Array<{ id: string; lastModified: string | null }> }>(
    "/v1/reviews/sitemap",
    { revalidateSec: LIST_REVALIDATE_SEC },
  );
  const items: SitemapRows = [];
  for (const item of reviews?.items ?? []) {
    if (!REVIEW_ID_RE.test(item.id)) continue;
    const lastModified = sitemapDate(item.lastModified);
    items.push({
      url: `${SITE_URL}/reviews/${item.id}`,
      ...(lastModified ? { lastModified } : {}),
      changeFrequency: "weekly",
      priority: 0.6,
    });
  }
  // The board changes when a review does: its lastmod is the newest one.
  const boardModified = newest(items.map((row) => (row.lastModified ? new Date(row.lastModified) : undefined)));
  return [
    {
      url: `${SITE_URL}/reviews`,
      ...(boardModified ? { lastModified: boardModified } : {}),
      changeFrequency: "hourly",
      priority: 0.7,
    },
    ...items,
  ];
}

/**
 * Published guide pages (flag on). Even "/guides" itself comes from the
 * API list, never a static route: the API lists the hub only while it is
 * indexable (a published build or a channel video), so the sitemap never
 * submits the hub's noindex "nothing published yet" state, and an API
 * outage lists no guide URL at all.
 */
async function guideRows(): Promise<SitemapRows> {
  if (!guidesEnabled()) return [];
  const result = await fetchGuideSitemap();
  return guideSitemapRows(SITE_URL, result.kind === "ok" ? result.data : null);
}

/** Published community builds; canonical player URLs have their own consent gate. */
async function communityRows(): Promise<SitemapRows> {
  const payload = await getJson<CommunitySitemapPayload>("/v1/community/sitemap", {
    revalidateSec: LIST_REVALIDATE_SEC,
  });
  // Legacy UUID profile URLs are no longer index targets. The independent
  // consent-aware player list below supplies canonical public addresses.
  return communitySitemapRows(SITE_URL, payload ? { ...payload, profiles: [] } : null);
}

async function playerRows(): Promise<SitemapRows> {
  const payload = await getJson<{ items: Array<{ handle: string; lastModified?: string | null }> }>("/v1/public/players-sitemap", { revalidateSec: 0 });
  return publicPlayerSitemapRows(SITE_URL, payload);
}

/**
 * Static marketing routes and the help center, then reviews, guides,
 * community builds and profiles (in that priority order, so the cap
 * trims profiles first). An unreachable API degrades to the static list,
 * never an error.
 */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const [reviews, guides, community, players] = await Promise.all([reviewRows(), guideRows(), communityRows(), playerRows()]);
  const practice: SitemapRows = practiceLinks.flatMap(link => {
    const build = community.find(row => row.url === `${SITE_URL}/community/builds/${link.communitySlug}`);
    return build ? [{ ...build, url: `${SITE_URL}${practiceLinkPath(link)}` }] : [];
  });
  return finalizeSitemap([...staticRows(), ...helpSitemapRows(SITE_URL), ...reviews, ...guides, ...community, ...practice, ...players]);
}
