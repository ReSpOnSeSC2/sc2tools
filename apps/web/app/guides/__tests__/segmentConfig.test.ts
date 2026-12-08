import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { GUIDE_REVALIDATE_SEC } from "@/lib/guides/api";

/**
 * Route segment config of the /guides pages, checked on the source so a
 * new guide page can't silently pick the wrong caching mode.
 *
 * - The pages with dynamic params and no query (build, counter list,
 *   counter, map) are ISR: `revalidate` equal to the API data window and
 *   an empty `generateStaticParams` (rendered on first request, never at
 *   `next build`). They must THROW on an API outage (GuideUnavailableError)
 *   rather than render the unavailable state, so an outage is never
 *   cached (the last good render keeps serving; else an uncached 5xx).
 * - /guides, /guides/maps, and /guides/videos wait for a request before
 *   contacting the API. The matchup and compare pages use request query
 *   parameters. Their successful guide reads still use the tagged data cache.
 */
const GUIDES_DIR = path.resolve(process.cwd(), "app/guides");

const ISR_PAGES = [
  "[matchup]/[build]/page.tsx",
  "[matchup]/counter/[strategy]/page.tsx",
  "[matchup]/counter/page.tsx",
  "maps/[map]/page.tsx",
];
const PER_REQUEST_PAGES = [
  ["[matchup]/compare/page.tsx", /^export const dynamic = "force-dynamic";$/m],
  ["[matchup]/page.tsx", /\[params, searchParams\]/],
  ["maps/page.tsx", /await connection\(\)/],
  ["videos/page.tsx", /await connection\(\)/],
  ["page.tsx", /await connection\(\)/],
] as const;

function pageFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) return entry === "__tests__" ? [] : pageFiles(full);
    return entry === "page.tsx" ? [full] : [];
  });
}

function source(relative: string): string {
  return readFileSync(path.join(GUIDES_DIR, relative), "utf8");
}

describe("guide route segment config", () => {
  it("classifies every guide page", () => {
    const pages = pageFiles(GUIDES_DIR)
      .map((file) => path.relative(GUIDES_DIR, file).split(path.sep).join("/"))
      .sort();
    expect(pages).toEqual([...ISR_PAGES, ...PER_REQUEST_PAGES.map(([page]) => page)].sort());
  });

  it.each(ISR_PAGES)("%s is ISR over the API data window and never caches an outage", (page) => {
    const text = source(page);
    const match = /^export const revalidate = (\d+);$/m.exec(text);
    expect(Number(match?.[1])).toBe(GUIDE_REVALIDATE_SEC);
    expect(text).not.toMatch(/^export const dynamic\b/m);
    expect(text).toMatch(/^export function generateStaticParams\(\)/m);
    expect(text).toMatch(/throw new GuideUnavailableError\(/);
    expect(text).not.toMatch(/<GuideUnavailable\b/);
    expect(text).not.toMatch(/searchParams/);
  });

  it.each(PER_REQUEST_PAGES)("%s renders per request and never exports an ISR window", (page, requestBoundary) => {
    const text = source(page);
    expect(text).not.toMatch(/^export const revalidate\b/m);
    expect(text).toMatch(requestBoundary);
  });
});
