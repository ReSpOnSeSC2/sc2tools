import type { MobileNavLink } from "./MobileNav";
import type { CommandNavigation } from "./CommandSearchContext";
import { HUMDINGERS_NAV_LINK } from "@/lib/humdingers";
import { PUBLIC_TOOL_SHORTCUTS, STREAMS_NAV_LINK, TOOLS_PATH, TOOLS_SEARCH_DESCRIPTION } from "@/lib/tools/navigation";

/**
 * The marketing header's link list (desktop nav + MobileNav drawer),
 * kept pure so the order and the flag gating are unit-testable without
 * rendering Clerk.
 *
 * Signed out, the list leads with what a visitor can use without an
 * account: Analyze replays (/try, only while Instant Analysis is open to
 * everyone), Tools, Stream Studio, Streams, Guides, Community, Reviews,
 * Help and Download. Signed in, it is Tools, Build library, Streams,
 * Humdingers, Guides, Community, Reviews and Help. Account links live in the avatar menu.
 * The header's "Open app" pill opens /app, labeled "Today" inside the app.
 */

export const TRY_NAV_LINK: MobileNavLink = { href: "/try", label: "Analyze replays", auth: "out" };
type HeaderNavLink = MobileNavLink & { key?: string; description?: string };
const TOOLS_NAV_LINK: HeaderNavLink = { href: TOOLS_PATH, label: "Tools", auth: "any", description: TOOLS_SEARCH_DESCRIPTION };
const STREAM_STUDIO_NAV_LINK: MobileNavLink = { href: "/stream-studio", label: "Stream Studio", auth: "out" };
const BUILDS_NAV_LINK: MobileNavLink = { href: "/builds", label: "Build library", auth: "in" };
const STREAMS_LINK: HeaderNavLink = { ...STREAMS_NAV_LINK, auth: "any" };
// Signed in only, like the game. Visitors meet it on the home page, and their
// row (Sign in, Get started) has no room for another link.
const HUMDINGERS_LINK: HeaderNavLink = { ...HUMDINGERS_NAV_LINK, auth: "in" };
export const GUIDES_NAV_LINK: MobileNavLink = { href: "/guides", label: "Guides", auth: "any" };
const COMMUNITY_LINK: MobileNavLink = { href: "/community", label: "Community", auth: "any" };
const REVIEWS_NAV_LINK: MobileNavLink = { href: "/reviews", label: "Reviews", auth: "any" };
// Help and Download wait for the xl header: at lg the signed-out row
// (four flagged links plus Sign in and Get started) would not fit.
export const HELP_NAV_LINK: MobileNavLink = { href: "/help", label: "Help", auth: "any", wideOnly: true };
const DOWNLOAD_NAV_LINK: MobileNavLink = { href: "/download", label: "Download", auth: "out", wideOnly: true };

export interface HeaderNavOptions {
  /** guidesEnabled() — the build guides flag. */
  guides: boolean;
  /** reviewsVisible(isAdmin) — the Replay Review Exchange rollout. */
  reviews: boolean;
  /** getInstantImportMode() === "all" — /try is open to everyone. */
  tryPage?: boolean;
}

/**
 * Header links for one viewer. Signed-in-only and signed-out-only links
 * are both in the list; the header and drawer render each one inside
 * the matching Clerk gate.
 *
 * Example: `headerNavLinks({ guides: true, reviews: false })`
 * → Tools, Stream Studio, Build library, Streams, Humdingers, Guides, Community, Help, Download.
 */
export function headerNavLinks(options: HeaderNavOptions): readonly HeaderNavLink[] {
  return [
    ...(options.tryPage ? [TRY_NAV_LINK] : []),
    TOOLS_NAV_LINK,
    STREAM_STUDIO_NAV_LINK,
    BUILDS_NAV_LINK,
    STREAMS_LINK,
    HUMDINGERS_LINK,
    ...(options.guides ? [GUIDES_NAV_LINK] : []),
    COMMUNITY_LINK,
    ...(options.reviews ? [REVIEWS_NAV_LINK] : []),
    HELP_NAV_LINK,
    DOWNLOAD_NAV_LINK,
  ];
}

// The app's NAV_ENTRY key for the same page; the app's "stream-studio"
// opens the Overlay settings, not the public Stream Studio page.
const COMMAND_KEYS: Readonly<Record<string, string>> = { "/builds": "builds-library", "/stream-studio": "stream-studio-page" };

/**
 * Quick-search destinations for the header links this viewer sees, keyed
 * like the app's NAV_ENTRIES so a key names the same page everywhere.
 *
 * Example: `headerLinkCommands(headerNavLinks(options), { signedIn: true })`
 * keys Build library as "builds-library".
 */
export function headerLinkCommands(links: readonly HeaderNavLink[], viewer: { signedIn: boolean }): CommandNavigation[] {
  return links.filter((link) => link.auth === "any" || link.auth === (viewer.signedIn ? "in" : "out"))
    .flatMap((link) => [{ key: link.key ?? COMMAND_KEYS[link.href] ?? link.href.slice(1), href: link.href, label: link.label,
      ...(link.description ? { description: link.description } : {}),
    }, ...(link.href === TOOLS_PATH ? PUBLIC_TOOL_SHORTCUTS : [])]);
}
