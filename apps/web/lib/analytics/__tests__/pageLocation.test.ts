import { describe, expect, it } from "vitest";

import {
  analyticsPageLocation,
  analyticsPageTitle,
  analyticsReferrer,
  analyticsSearch,
  isUntrackedPath,
  normalizePagePath,
} from "@/lib/analytics/pageLocation";

describe("isUntrackedPath", () => {
  it.each([
    "/admin",
    "/admin/users",
    "/admin/users/346d2a86/opponents",
    "/overlay/tok123",
    "/overlay/tok123/scene/between-games",
    "/overlay/match-room",
    "/%6Fverlay/match%2Droom",
    "/dock/tok123",
    "/%64ock/tok123",
    "/wrapped",
    "/career",
    "/status",
    "/%73tatus",
    "/play/humdingers",
    "/play/humdingers.html",
    "/balance",
    "/balance/claim",
    "/balance/verdict",
    "/permit",
    "/match/room",
    "/match/%72oom",
    "/players/reaver-7a6b/replays",
    "/players/reaver-7a6b/%72eplays",
    "/players/reaver-7a6b/replays/01J",
    "/p/legacy-share/replays",
    "/p/synthetic-handle-0123456789/live",
  ])("never reports %s", (path) => {
    expect(isUntrackedPath(path)).toBe(true);
  });

  it.each(["/", "/app", "/guides/pvz", "/match", "/administration", "/overlays", "/status-history", "/play/humdingers-guide", "/players/reaver/replays-archive"])(
    "reports %s",
    (path) => {
      expect(isUntrackedPath(path)).toBe(false);
    },
  );

  it("treats a missing pathname as trackable (nothing to hide)", () => {
    expect(isUntrackedPath(null)).toBe(false);
  });
});

describe("analyticsPageTitle", () => {
  it.each([
    ["/app/game/test-id", "/app/game/:gameId"],
    ["/app/sessions/test-id", "/app/sessions/:sessionId"],
    ["/app/streams/test-id", "/app/streams/:id"],
    ["/app/reports/weekly/2026-W45", "/app/reports/weekly/:week"],
    ["/app/opponents/test-id", "/app/opponents/:pulseId"],
    ["/builds/test-id", "/builds/:slug"],
    ["/community/opponents/test-id", "/community/opponents/:pulseId"],
    ["/community/authors/test-id", "/community/authors/:userId"],
    ["/players/private-name", "/players/:player"],
    ["/players/private-name/streams/private-stream", "/players/:player/streams/:id"],
    ["/p/old-handle", "/p/:handle"],
    ["/reviews/private-review", "/reviews/:id"],
    ["/sign-in/factor-one", "/sign-in"],
    ["/sign-up/verify-email-address", "/sign-up"],
    ["/card/report/summary", "/card/:type/:class"],
    ["/b/curated-opening", "/b/:alias"],
    ["/g/test-id", "/g/:token"],
  ])("uses a fixed title for %s", (path, title) => {
    expect(analyticsPageTitle(path)).toBe(title);
  });

  it("uses only the matched template even when the path has a suffix", () => {
    expect(analyticsPageTitle("/builds/test-id/private-suffix")).toBe("/builds/:slug");
  });

  it.each(["/pricing", "/builds/import", "/builds/learn", "/reviews/mine", "/community/builds/public-name"])(
    "uses the site name when %s has no route template",
    (path) => expect(analyticsPageTitle(path)).toBe("SC2 Tools"),
  );
});

describe("normalizePagePath", () => {
  it("collapses per-record screens to one page per screen type", () => {
    expect(normalizePagePath("/app/game/2026-07-20T13:15:04|WalmartWiFi|Lockdown LE|1056")).toBe(
      "/app/game/:gameId",
    );
    expect(normalizePagePath("/app/opponents/1-S2-1-20646762")).toBe("/app/opponents/:pulseId");
    expect(normalizePagePath("/builds/private-build-name")).toBe("/builds/:slug");
    expect(normalizePagePath("/community/opponents/2-S2-1-6910729")).toBe("/community/opponents/:pulseId");
    expect(normalizePagePath("/community/authors/user_2abc")).toBe("/community/authors/:userId");
    expect(normalizePagePath("/g/AbCdEfGhIjKlMnOp")).toBe("/g/:token");
    expect(normalizePagePath("/b/curated-opening")).toBe("/b/:alias");
  });

  it("leaves list pages and public content untouched", () => {
    expect(normalizePagePath("/app/opponents")).toBe("/app/opponents");
    expect(normalizePagePath("/guides/pvt/robo-first")).toBe("/guides/pvt/robo-first");
    expect(normalizePagePath("/community/builds/pvt-3-gate-e2d2dc")).toBe("/community/builds/pvt-3-gate-e2d2dc");
    expect(normalizePagePath("/help/install-the-desktop-agent")).toBe("/help/install-the-desktop-agent");
  });

  it.each([
    ["/app/%73treams/private-id", "/app/streams/:id"],
    ["/app/reports/weekly/2026-W45", "/app/reports/weekly/:week"],
    ["/players/private-name", "/players/:player"],
    ["/players/private%2Fname/streams/private-stream", "/players/:player/streams/:id"],
    ["/p/old-handle", "/p/:handle"],
    ["/reviews/private-review", "/reviews/:id"],
    ["/sign-in/factor-one/private-value", "/sign-in"],
    ["/sign-up/verify-email-address", "/sign-up"],
    ["/builds/private-id/private-suffix", "/builds/:slug"],
    ["/builds/import", "/builds/import"],
    ["/builds/learn", "/builds/learn"],
    ["/reviews/mine", "/reviews/mine"],
  ])("reports %s as %s", (path, expected) => {
    expect(normalizePagePath(path)).toBe(expected);
  });
});

describe("analyticsSearch", () => {
  it("keeps attribution parameters and drops everything else", () => {
    expect(analyticsSearch("?tab=opponents&opponent=2-S2-1-1&utm_source=reddit&utm_medium=social")).toBe(
      "?utm_medium=social&utm_source=reddit",
    );
    expect(analyticsSearch("?gclid=abc&opponentName=TcUltimate")).toBe("?gclid=abc");
  });

  it("keeps the PWA launch marker", () => {
    expect(analyticsSearch("?source=pwa")).toBe("?source=pwa");
    expect(analyticsSearch("?source=private-channel&source=pwa")).toBe("?source=pwa");
    expect(analyticsSearch("?source=private-channel")).toBe("");
  });

  it("serializes attribution keys in the same order across navigations", () => {
    expect(analyticsSearch("?utm_source=reddit&gclid=one")).toBe(analyticsSearch("?gclid=one&utm_source=reddit"));
  });

  it("returns an empty string when nothing is left", () => {
    expect(analyticsSearch("?tab=macro")).toBe("");
    expect(analyticsSearch("")).toBe("");
    expect(analyticsSearch(null)).toBe("");
  });
});

describe("analyticsPageLocation", () => {
  it("drops both opponent filter keys from the normalized page location and referrer", () => {
    const origin = "https://sc2tools.com";
    const search = "?opponentFilter=Fixture+Opponent&q=Legacy+Opponent&utm_source=fixture";
    const safe = `${origin}/app/opponents?utm_source=fixture`;
    expect(analyticsPageLocation(origin, "/app/opponents", search)).toBe(safe);
    expect(analyticsReferrer(`${origin}/app/opponents${search}`, origin)).toBe(safe);
  });

  it("builds a normalized absolute location without a hash or private params", () => {
    expect(
      analyticsPageLocation("https://sc2tools.com", "/app/game/g1", "?opponent=2-S2-1-1&utm_campaign=launch"),
    ).toBe("https://sc2tools.com/app/game/:gameId?utm_campaign=launch");
  });

  it("never repeats the query string", () => {
    expect(analyticsPageLocation("https://sc2tools.com", "/", "?source=pwa")).toBe("https://sc2tools.com/?source=pwa");
  });

  it("collapses card paths and discards their fragments from the referrer", () => {
    const origin = "https://sc2tools.com";
    expect(analyticsPageLocation(origin, "/card/report/summary", "?value=PrivateName")).toBe(`${origin}/card/:type/:class`);
    expect(analyticsPageLocation(origin, "/card/r%65port/c%6Fmpare", "?value=PrivateName")).toBe(`${origin}/card/:type/:class`);
    expect(analyticsReferrer(`${origin}/card/forged/private-name#PrivateValue`, origin)).toBe(`${origin}/card/:type/:class`);
  });
});

describe("analyticsReferrer", () => {
  const SITE = "https://sc2tools.com";

  it("normalizes a previous page on this site like a page location", () => {
    expect(analyticsReferrer(`${SITE}/app/opponents/1-S2-1-20646762?tab=games&q=SecretFoe#notes`, SITE)).toBe(
      `${SITE}/app/opponents/:pulseId`,
    );
    expect(analyticsReferrer(`${SITE}/app/game/g1?opponent=2-S2-1-1&utm_source=discord`, SITE)).toBe(
      `${SITE}/app/game/:gameId?utm_source=discord`,
    );
    expect(analyticsReferrer(`${SITE}/guides`, SITE)).toBe(`${SITE}/guides`);
  });

  it.each(["/admin/users/346d2a86", "/overlay/secret-token", "/dock/secret-token?mode=live", "/players/abc/replays", "/status", "/play/humdingers"])(
    "cuts an untracked page on this site down to the site root (%s)",
    (path) => {
      expect(analyticsReferrer(`${SITE}${path}`, SITE)).toBe(`${SITE}/`);
    },
  );

  it("passes another site through unchanged", () => {
    expect(analyticsReferrer("https://www.reddit.com/r/starcraft/", SITE)).toBe("https://www.reddit.com/r/starcraft/");
    expect(analyticsReferrer("android-app://com.google.android.gm/", SITE)).toBe("android-app://com.google.android.gm/");
    // A different origin is another site, even when the path looks like ours.
    expect(analyticsReferrer("https://example.org/app/game/g1", SITE)).toBe("https://example.org/app/game/g1");
  });

  it.each(["", null, undefined, "not a url"])("is empty when there is no usable referrer (%j)", (referrer) => {
    expect(analyticsReferrer(referrer, SITE)).toBe("");
  });
});
