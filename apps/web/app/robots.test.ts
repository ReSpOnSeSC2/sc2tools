import { describe, expect, it } from "vitest";
import robots from "./robots";

function isDisallowed(path: string): boolean {
  const { rules } = robots();
  const ruleSets = Array.isArray(rules) ? rules : [rules];
  return ruleSets.flatMap(({ disallow }) => disallow ?? []).some((pattern) => {
    const escaped = pattern.replace(/[.+?^{}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
    return new RegExp(`^${escaped}`).test(path);
  });
}

describe("robots crawl rules", () => {
  it.each([
    "/", "/community", "/community?offset=24", "/community/builds/stargate",
    "/reviews?matchup=PvZ", "/reviews?cursor=older", "/reviews/replay-123",
    "/guides/pvz", "/guides/pvz?utm_source=social", "/players/example", "/players/example/replays",
  ])("keeps %s crawlable", (path) => {
    expect(isDisallowed(path)).toBe(false);
  });

  it.each([
    "/api/site/stats", "/api/revalidate-guides", "/practice", "/community?q=fast",
    "/community?offset=24&sort=newest", "/reviews?matchup=PvZ&sort=new",
    "/guides/pvz?band=league:4", "/guides/videos?utm_source=social&matchup=pvz",
    "/search?q=12+pool", "/players/example/replays?map=Oceanborn", "/p/example/replays?range=7d",
  ])("skips %s", (path) => {
    expect(isDisallowed(path)).toBe(true);
  });
});
