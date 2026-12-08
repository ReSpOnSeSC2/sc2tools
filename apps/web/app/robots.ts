import type { MetadataRoute } from "next";

const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL ?? "https://sc2tools.com";
const ARCHIVE_FILTERS = ["search", "result", "matchup", "map", "range", "build", "sort", "cursor", "page", "notice"];

/** Match a duplicate-view parameter in either the first or a later position. */
function duplicateQueries(path: string, keys: string[]): string[] {
  return keys.flatMap((key) => [`${path}?${key}=`, `${path}?*&${key}=`]);
}

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      disallow: [
        "/app", "/admin/", "/devices/", "/practice", "/settings", "/sign-in", "/sign-up", "/streaming/", "/overlay/", "/api$", "/api/",
        ...duplicateQueries("/community", ["race", "vs", "matchup", "skill", "sort", "q", "mine"]),
        ...duplicateQueries("/reviews", ["sort", "unanswered"]),
        ...duplicateQueries("/guides/*", ["band", "era", "matchup"]),
        ...duplicateQueries("/search", ["q"]),
        ...duplicateQueries("/players/*/replays", ARCHIVE_FILTERS),
        ...duplicateQueries("/p/*/replays", ARCHIVE_FILTERS),
      ],
    },
    sitemap: `${SITE_URL}/sitemap.xml`,
    host: SITE_URL,
  };
}
