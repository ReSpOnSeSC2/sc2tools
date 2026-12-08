import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";
import { NextResponse, type MiddlewareConfig, type NextRequest, type NextFetchEvent } from "next/server";
import { lowercaseGuidePath } from "./lib/guides/canonicalPath";
import { isReportCardPath, isReportCardPreviewPath } from "./lib/instant/reportCardRoute";
import { isRoomObsPath, ROOM_OBS_PATH } from "./lib/matchRoomRoute";
import { isPublicReplayReference, legacyReplayArchivePath } from "./lib/replayRouteAccess";
import { isPublicStatusRequest, statusHostRedirect } from "./lib/publicStatusRoute";
import { isBalanceToolPath } from "./lib/balance/routes";
import { HUMDINGERS_BUILDS, HUMDINGERS_FILE, HUMDINGERS_PATH, isHumdingersBuildFile } from "./lib/humdingers";

const PERMANENT_REDIRECT = 308;
const SESSIONLESS_PAGES = new Set(["/wrapped", "/wrapped/opengraph-image", "/career"]);

/**
 * A mixed-case guide URL ("/guides/PvZ/Stargate-into-Glaives") → 308 to
 * its lowercase form, query kept. Done here, ahead of the ISR cache, so
 * the redirect is one hop with a single Location header.
 */
function guideCaseRedirect(req: NextRequest): NextResponse | null {
  const lowercase = lowercaseGuidePath(req.nextUrl.pathname);
  if (!lowercase) return null;
  const url = req.nextUrl.clone();
  url.pathname = lowercase;
  return NextResponse.redirect(url, PERMANENT_REDIRECT);
}

function matchRoomObsResponse(req: NextRequest): NextResponse {
  if (req.nextUrl.pathname === ROOM_OBS_PATH) return NextResponse.next();
  const canonical = req.nextUrl.clone();
  canonical.pathname = ROOM_OBS_PATH;
  return NextResponse.redirect(canonical, {
    status: PERMANENT_REDIRECT,
    headers: {
      "Cache-Control": "private, no-store",
      "Referrer-Policy": "no-referrer",
      "X-Robots-Tag": "noindex, nofollow",
    },
  });
}

/**
 * The game file runs only inside its host page, which keeps saves in the
 * player's account (ADR 0102). Opening the file itself goes to the host page.
 */
function humdingersHostRedirect(req: NextRequest): NextResponse {
  const host = req.nextUrl.clone();
  host.pathname = HUMDINGERS_PATH;
  return NextResponse.redirect(host);
}

const isProtected = createRouteMatcher([
  "/app(.*)",
  "/devices(.*)",
  "/streaming(.*)",
  "/builds/new(.*)",
  "/builds/(.*)/edit",
  // The private practice log reads only the signed-in owner's grades.
  "/practice(.*)",
  // The onboarding wizard mints real pairing codes (POST
  // /v1/device-pairings/start with a Clerk token), so it requires a
  // signed-in user — sign-up redirects here.
  "/welcome(.*)",
  // Both render per-user data; the APIs behind them already enforce
  // auth (and /admin enforces isAdmin server-side), but without the
  // matcher a signed-out visitor gets a broken shell instead of the
  // sign-in redirect.
  "/settings(.*)",
  "/notifications(.*)",
  "/admin(.*)",
  // Humdingers is for signed-in players: the host page syncs saves to the
  // account, and the prebuilt file stays behind it (ADR 0102), with the
  // copies of recent builds that admin replays load (ADR 0113).
  HUMDINGERS_PATH,
  HUMDINGERS_FILE,
  `${HUMDINGERS_BUILDS}(.*)`,
]);

const authenticatedMiddleware = clerkMiddleware(async (auth, req) => {
  const pathname = req.nextUrl.pathname;
  const legacyArchive = legacyReplayArchivePath(pathname);
  const legacyCompare = (pathname === "/app/compare" || pathname === "/app/compare/") && ["a", "b"].some(key =>
    req.nextUrl.searchParams.getAll(key).some(value => !isPublicReplayReference(value)));
  if ((legacyArchive || legacyCompare) && !(await auth()).userId) {
    // An old raw game ID can contain an opponent name. Never carry it
    // through Clerk's return URL. Already-signed-in legacy links resolve
    // to their replacement reference in the replay page.
    const signIn = req.nextUrl.clone();
    signIn.pathname = "/sign-in";
    signIn.search = "";
    signIn.searchParams.set("redirect_url", legacyArchive ?? "/app/compare");
    return NextResponse.redirect(signIn);
  }
  if (isProtected(req)) await auth.protect();
});

export default function middleware(req: NextRequest, event: NextFetchEvent) {
  const statusRedirect = statusHostRedirect(req.url);
  if (statusRedirect) return NextResponse.redirect(statusRedirect, PERMANENT_REDIRECT);
  const guideRedirect = guideCaseRedirect(req);
  if (guideRedirect) return guideRedirect;
  const pathname = req.nextUrl.pathname;
  if ((pathname === HUMDINGERS_FILE || isHumdingersBuildFile(pathname)) && req.headers.get("sec-fetch-dest") === "document") {
    return humdingersHostRedirect(req);
  }
  if (isRoomObsPath(pathname)) return matchRoomObsResponse(req);
  // Static replay views work without a Clerk handshake.
  if (isPublicStatusRequest(pathname) || isBalanceToolPath(pathname) || SESSIONLESS_PAGES.has(pathname)
    || isReportCardPath(pathname) || isReportCardPreviewPath(pathname)) {
    return NextResponse.next();
  }
  return authenticatedMiddleware(req, event);
}

export const config = {
  matcher: [
    // The public review board uses Clerk's server-rendered SignedIn/SignedOut CTAs.
    "/reviews",
    "/app/:path*",
    "/devices/:path*",
    "/streaming/:path*",
    "/builds/new/:path*",
    "/builds/:path*/edit",
    "/practice/:path*",
    "/play/humdingers",
    "/play/humdingers.html",
    "/play/builds/:path*",
    "/welcome/:path*",
    "/settings/:path*",
    "/notifications/:path*",
    "/admin/:path*",
    "/bot-lab",
    "/sign-in/:path*",
    "/sign-up/:path*",
    "/api/download/agent",
    // Public opaque previews call auth() and raw IDs need clean return URLs.
    "/:family(players|p)/:player/replays/:gameId((?!opengraph-image(?:/|$))[^/]+)",
    // Match Room OBS canonicalizes case and percent-encoded letters.
    "/:surface((?:[Oo]|%[46][Ff])(?:[Vv]|%[57]6)(?:[Ee]|%[46]5)(?:[Rr]|%[57]2)(?:[Ll]|%[46][Cc])(?:[Aa]|%[46]1)(?:[Yy]|%[57]9))/:room((?:[Mm]|%[46][Dd])(?:[Aa]|%[46]1)(?:[Tt]|%[57]4)(?:[Cc]|%[46]3)(?:[Hh]|%[46]8)(?:-|%2[Dd])(?:[Rr]|%[57]2)(?:[Oo]|%[46][Ff])(?:[Oo]|%[46][Ff])(?:[Mm]|%[46][Dd]))",
    "/guides/:path((?=[A-Za-z0-9/-]*[A-Z])(?:[PTZptz][Vv][PTZptz]|[Mm][Aa][Pp][Ss])(?:/[A-Za-z0-9-]+)*)",
    // Only the status hostname needs the site-wide redirect and query stripping.
    {
      source: "/((?!_next/|.*\\.).*)",
      has: [{ type: "host", value: "status\\.sc2tools\\.com" }],
    },
    // Public pages use ClerkJS. Keep the server handshake for returning sessions
    // and Clerk redirects without involving it for anonymous browsing or API reads.
    {
      source: "/((?!_next/|api(?:/|$)|status(?:/|$)|overlay(?:/|$)|dock(?:/|$)|balance(?:/|$)|permit(?:/|$)|wrapped(?:/|$)|career(?:/|$)|card(?:/|$)|.*\\.).*)",
      has: [{ type: "header", key: "cookie", value: ".*(?:__session(?:_[\\w-]+)?=|__client_uat(?:_[\\w-]+)?=[1-9]\\d*|__clerk_handshake(?:_nonce)?=).*" }],
    },
    {
      source: "/((?!_next/|api(?:/|$)|status(?:/|$)|overlay(?:/|$)|dock(?:/|$)|balance(?:/|$)|permit(?:/|$)|wrapped(?:/|$)|career(?:/|$)|card(?:/|$)|.*\\.).*)",
      has: [{ type: "query", key: "__clerk_handshake" }],
    },
    {
      source: "/((?!_next/|api(?:/|$)|status(?:/|$)|overlay(?:/|$)|dock(?:/|$)|balance(?:/|$)|permit(?:/|$)|wrapped(?:/|$)|career(?:/|$)|card(?:/|$)|.*\\.).*)",
      has: [{ type: "query", key: "__clerk_handshake_nonce" }],
    },
    {
      source: "/((?!_next/|api(?:/|$)|status(?:/|$)|overlay(?:/|$)|dock(?:/|$)|balance(?:/|$)|permit(?:/|$)|wrapped(?:/|$)|career(?:/|$)|card(?:/|$)|.*\\.).*)",
      has: [{ type: "query", key: "__clerk_db_jwt" }],
    },
    {
      source: "/((?!_next/|api(?:/|$)|status(?:/|$)|overlay(?:/|$)|dock(?:/|$)|balance(?:/|$)|permit(?:/|$)|wrapped(?:/|$)|career(?:/|$)|card(?:/|$)|.*\\.).*)",
      has: [{ type: "query", key: "__clerk_redirect_url" }],
    },
  ],
} satisfies MiddlewareConfig;
