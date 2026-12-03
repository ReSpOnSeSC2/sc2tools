/**
 * What Google Analytics is told a page is, on every event: page views,
 * custom events and gtag.js's own automatic ones (lib/analytics/gtag
 * keeps gtag's page state on these forms). The referrer follows the
 * same rules.
 *
 * Three rules keep the GA4 page reports readable and free of private
 * values:
 *
 *   1. Some surfaces are never reported at all — operator-only admin
 *      screens, the token-authenticated OBS overlay and Stream Dock (the
 *      token in their URL is a credential), and shared replay archives
 *      (a player's archive activity stays private).
 *   2. Per-record screens collapse to one page per screen type, so
 *      "/app/game/<id>" and "/app/opponents/<id>" report as a single page
 *      each instead of hundreds, and no game ids, opponent ids or player
 *      names reach GA.
 *   3. Only attribution parameters survive in the query string (utm_*,
 *      ad click ids and the PWA launch marker). Everything else — tabs,
 *      filters, opponent ids and names — is dropped, and so is the hash.
 *
 * Example:
 *   analyticsPageLocation("https://sc2tools.com", "/app/game/abc", "?tab=x&utm_source=reddit")
 *   // -> "https://sc2tools.com/app/game/:gameId?utm_source=reddit"
 */

import { PRACTICE_LINK_PATTERN, PRACTICE_LINK_ROUTE } from "../practice/practiceLinkPath";
import { isRoomObsPath, ROOM_ROUTE } from "../matchRoomRoute";
import { SITE_NAME } from "../siteTitle";
import { isBalanceToolPath } from "../balance/routes";

/** Paths that are never sent to Google Analytics. */
const UNTRACKED_ROUTE = /^\/(?:admin|overlay|dock|wrapped|career|status|play\/humdingers(?:\.html)?|(?:p|players)\/[^/]+\/(?:replays|live))(?:\/|$)/;

/** Per-record screens, collapsed to their route pattern. */
const DYNAMIC_ROUTES: ReadonlyArray<readonly [RegExp, string]> = [
  [/^\/app\/game\/[^/]+/, "/app/game/:gameId"],
  [/^\/app\/sessions\/[^/]+/, "/app/sessions/:sessionId"],
  [/^\/app\/streams\/[^/]+/, "/app/streams/:id"],
  [/^\/app\/reports\/weekly\/[^/]+/, "/app/reports/weekly/:week"],
  [/^\/app\/opponents\/[^/]+/, "/app/opponents/:pulseId"],
  [/^\/builds\/(?!(?:import|learn)(?:\/|$))[^/]+/, "/builds/:slug"],
  [/^\/community\/opponents\/[^/]+/, "/community/opponents/:pulseId"],
  [/^\/community\/authors\/[^/]+/, "/community/authors/:userId"],
  [/^\/players\/[^/]+\/streams\/[^/]+/, "/players/:player/streams/:id"],
  [/^\/players\/[^/]+/, "/players/:player"],
  [/^\/p\/[^/]+/, "/p/:handle"],
  [/^\/reviews\/(?!mine(?:\/|$))[^/]+/, "/reviews/:id"],
  [/^\/sign-in(?:\/|$)/, "/sign-in"],
  [/^\/sign-up(?:\/|$)/, "/sign-up"],
  [/^\/card(?:\/.*)?$/, "/card/:type/:class"],
  [PRACTICE_LINK_ROUTE, PRACTICE_LINK_PATTERN],
  // A share link's token is the page's credential.
  [/^\/g\/[^/]+/, "/g/:token"],
];

/** Decode unreserved characters for matching while keeping slashes within their segment. */
function pathnameForRouteMatch(pathname: string): string {
  return pathname.replace(/%[\da-f]{2}/gi, (encoded) => {
    const char = String.fromCharCode(Number.parseInt(encoded.slice(1), 16));
    return /[a-z\d._~-]/i.test(char) ? char : encoded;
  });
}

function routeTemplate(pathname: string): string | undefined {
  const routePath = pathnameForRouteMatch(pathname);
  return DYNAMIC_ROUTES.find(([pattern]) => pattern.test(routePath))?.[1];
}

/** Query parameters GA4 needs for traffic attribution. */
const ATTRIBUTION_PARAMS: ReadonlySet<string> = new Set([
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "utm_id",
  "utm_source_platform",
  "utm_creative_format",
  "utm_marketing_tactic",
  "gclid",
  "gbraid",
  "wbraid",
  "dclid",
]);

/**
 * Whether a path must never be reported to analytics.
 *
 * Example: `isUntrackedPath("/admin/users")` → true; `isUntrackedPath("/guides")` → false.
 */
export function isUntrackedPath(pathname: string | null | undefined): boolean {
  if (!pathname) return false;
  const routePath = pathnameForRouteMatch(pathname);
  return isBalanceToolPath(routePath) || UNTRACKED_ROUTE.test(routePath) || ROOM_ROUTE.test(routePath) || isRoomObsPath(routePath);
}

/**
 * Collapse a per-record path to its route pattern; other paths pass through.
 *
 * Example: `normalizePagePath("/app/opponents/1-S2-1-123")` → "/app/opponents/:pulseId".
 */
export function normalizePagePath(pathname: string): string {
  return routeTemplate(pathname) ?? pathname;
}

/**
 * A literal route template or the site name. A missing override sticks in
 * gtag, and clearing it can expose the browser title during a navigation.
 */
export function analyticsPageTitle(pathname: string): string {
  return routeTemplate(pathname) ?? SITE_NAME;
}

/**
 * Keep attribution and the PWA launch marker in a stable order.
 *
 * Example: `analyticsSearch("?tab=opponents&utm_source=reddit")` → "?utm_source=reddit".
 */
export function analyticsSearch(search: string | null | undefined): string {
  if (!search) return "";
  const kept = new URLSearchParams();
  new URLSearchParams(search).forEach((value, key) => {
    if (ATTRIBUTION_PARAMS.has(key) || (key === "source" && value === "pwa")) kept.append(key, value);
  });
  kept.sort();
  const query = kept.toString();
  return query ? `?${query}` : "";
}

/**
 * The page_location sent with a page_view: origin + normalized path +
 * attribution-only query, never a hash.
 *
 * Example: `analyticsPageLocation("https://sc2tools.com", "/", "?source=pwa")`
 * → "https://sc2tools.com/?source=pwa".
 */
export function analyticsPageLocation(
  origin: string,
  pathname: string,
  search?: string | null,
): string {
  return `${origin}${normalizePagePath(pathname)}${analyticsSearch(search)}`;
}

/**
 * The page_referrer sent with every event ("" when there is none).
 *
 * The browser's referrer is the previous page's full address whenever
 * that page was on this site: a link opened in a new tab, a reload, any
 * full page load. So it gets the same treatment as a page location, and
 * one from an untracked surface is cut down to the site root. Another
 * site's referrer is attribution data and passes through unchanged.
 *
 * Example:
 *   analyticsReferrer("https://sc2tools.com/app/opponents/1-S2-1-123?tab=games", "https://sc2tools.com")
 *   // -> "https://sc2tools.com/app/opponents/:pulseId"
 */
export function analyticsReferrer(
  referrer: string | null | undefined,
  origin: string,
): string {
  if (!referrer) return "";
  let url: URL;
  try {
    url = new URL(referrer);
  } catch {
    return "";
  }
  if (url.origin !== origin) return referrer;
  if (isUntrackedPath(url.pathname)) return `${origin}/`;
  return analyticsPageLocation(origin, url.pathname, url.search);
}

/** The normalized page state inherited by automatic gtag.js events. */
export function analyticsPageState(
  pathname: string = window.location.pathname,
  search: string = window.location.search,
): Record<string, string> {
  const origin = window.location.origin;
  const state: Record<string, string> = {
    page_location: analyticsPageLocation(origin, pathname, search),
    page_title: analyticsPageTitle(pathname),
  };
  const referrer = analyticsReferrer(document.referrer, origin);
  if (referrer) state.page_referrer = referrer;
  return state;
}
