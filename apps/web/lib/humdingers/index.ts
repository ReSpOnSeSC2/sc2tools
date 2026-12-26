/**
 * Humdingers, the site owner's browser RPG, ships as one prebuilt page in
 * public/play/ (docs/adr/0101-humdingers-static-game-page.md). Signed-in
 * players open it through a host page that keeps their saves in their
 * account (docs/adr/0102-humdingers-account-saves-and-play-stats.md).
 */

/** The prebuilt file. Middleware keeps it behind sign-in and inside its host page. */
export const HUMDINGERS_FILE = "/play/humdingers.html";

/** The host page that runs the game full screen, signed in only. */
export const HUMDINGERS_PATH = "/play/humdingers";

/** The game's own tab: the app's rail and phone bar, the site header and quick search. */
export const HUMDINGERS_NAV_LINK = {
  key: "humdingers", href: HUMDINGERS_PATH, label: "Humdingers", description: "The RPG I'm making, free in your browser",
} as const;

/**
 * Recent builds are also kept under their build id, so the admin page replays
 * a run tape on the build it was recorded on (ADR 0113). Signed in only, and
 * like the main file, never opened by itself.
 */
export const HUMDINGERS_BUILDS = "/play/builds/";
const BUILD_ID = /^[0-9a-f]{12}$/;

/** The kept copy of one build, or null for an id that cannot be one (a dev build, junk). */
export function humdingersBuildFile(build: string): string | null {
  return BUILD_ID.test(build) ? `${HUMDINGERS_BUILDS}${build}.html` : null;
}

/** Whether a path is one kept build (`/play/builds/<12 hex>.html`). */
export function isHumdingersBuildFile(pathname: string): boolean {
  return pathname.startsWith(HUMDINGERS_BUILDS) && BUILD_ID.test(pathname.slice(HUMDINGERS_BUILDS.length).replace(/\.html$/, ""))
    && pathname.endsWith(".html");
}

/** Rounded size of HUMDINGERS_FILE for link copy. The What's New entry repeats it. */
export const HUMDINGERS_SIZE = "about 10 MB";

/** The size of every picture of the game below: its HD art at 4x, so it scales smoothly like a photo. */
export const HUMDINGERS_SHOT_SIZE = { width: 1536, height: 864 } as const;

export const HUMDINGERS_TITLE_SHOT = { src: "/landing/humdingers-hd-title.png", alt: "Humdingers title screen" } as const;

/** Two moments from the game: a World 1 battle and its main street by day. */
export const HUMDINGERS_GAMEPLAY_SHOTS = [
  { src: "/landing/humdingers-hd-battle.png", alt: "A Humdingers battle: three hydra heads on a swirling green field, with Jay's HP and PP below" },
  { src: "/landing/humdingers-hd-street.png", alt: "Humdrum's main street in Humdingers, with shops, a hotel and passing cars" },
] as const;

/**
 * Pages under /play/ open with a full page load: the host page switches the
 * whole site shell off, and the game file must never be prefetched or
 * fetched as an RSC payload by Next's Link.
 */
export function isStaticPlayPath(href: string): boolean {
  return href.startsWith("/play/");
}

/** Opens a page from code the way its link would: /play/ with a full page load, the rest through the router. */
export function openPage(router: { push(href: string): void }, href: string): void {
  if (isStaticPlayPath(href)) window.location.assign(href);
  else router.push(href);
}
